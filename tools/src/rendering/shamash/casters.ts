import { Scene } from "@babylonjs/core/scene";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Observer } from "@babylonjs/core/Misc/observable";
import { Constants } from "@babylonjs/core/Engines/constants";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Material } from "@babylonjs/core/Materials/material";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";

import { isShamashShadowCaster } from "./types";

/**
 * Defines the number of frames a mesh must stay as it is to be considered as something that doesn't move.
 */
const settleFramesCount = 30;

/**
 * Defines the number of frames needed to check all the meshes for what is not notified: visibility, materials, geometry, etc.
 */
const checkFramesCount = 8;

/**
 * Defines the number of meshes that must appear in the same frame to be considered as the loading of a scene. Under this, the new
 * meshes are supposed to move (projectiles, debris, etc.) until they prove otherwise.
 */
const loadingMeshesCount = 64;

/**
 * Defines the maximum number of thin instances a mesh can have to cast shadows. Over this, following them costs too much.
 */
const maxThinInstancesCount = 4096;

/**
 * Defines the values used in place of a fingerprint for the meshes that have nothing to draw.
 */
const uncheckedFingerprint = -2;
const loadingFingerprint = -1;
const emptyFingerprint = 0;

/**
 * Defines the default cutoff of the alpha test, for the materials that don't provide any.
 */
const defaultAlphaCutOff = 0.4;

/**
 * Defines a list of triangles drawn all together, for all the meshes that share them.
 */
export interface IShamashCasterGroup {
	geometry: Geometry;
	/**
	 * Defines the first index of the triangles, or the first vertex if the geometry has no index.
	 */
	start: number;
	count: number;
	isIndexed: boolean;

	/**
	 * Defines the reference to the texture that cuts out the triangles, null if they are opaque.
	 */
	alphaTexture: BaseTexture | null;
	alphaCutOff: number;

	/**
	 * Defines the reference to the mesh that deforms the triangles: skeleton, morph targets or baked vertex animations.
	 * Null in case the triangles are not deformed.
	 */
	deformedMesh: AbstractMesh | null;
}

/**
 * Defines a mesh that casts shadows.
 */
export interface IShamashCaster {
	mesh: AbstractMesh;
	groups: IShamashCasterGroup[];

	/**
	 * Defines the number of copies of the mesh: its thin instances, else 1.
	 */
	count: number;
	/**
	 * Defines where each copy is: the first three rows of its world matrix.
	 */
	worlds: Float32Array;
	/**
	 * Defines the sphere that surrounds each copy, in world space: its center and its radius.
	 */
	spheres: Float32Array;

	/**
	 * Defines wether or not the mesh is considered as something that doesn't move, so it is drawn only once.
	 */
	isStill: boolean;
	/**
	 * Defines wether or not the mesh has emitted light at least once: bulbs, screens, etc.
	 */
	isGlowing: boolean;
}

interface IShamashCasterState extends IShamashCaster {
	/**
	 * Sums up all that can change how the mesh is drawn. Positive in case it casts shadows.
	 */
	fingerprint: number;

	updateFlag: number;
	lastMoveFrame: number;
	/**
	 * Defines wether or not the mesh has been followed at least once. Before this, its world matrix may not be up to date.
	 */
	isFollowed: boolean;

	isDeformed: boolean;
	/**
	 * Defines the last values of what deforms the mesh, to know when it moves.
	 */
	deformation: Float32Array | null;
	/**
	 * Defines, for a mesh deformed by a skeleton, how far from the bones its vertices can be.
	 */
	margin: number;

	thinInstances: Float32Array | null;
}

/**
 * Defines the function called each time something that doesn't move appears, changes or disappears somewhere in the scene.
 */
export type ShamashCasterChangeCallback = (x: number, y: number, z: number, radius: number) => void;

/**
 * Defines the function that tells if something must be loaded to have the shadows right, whatever the camera sees.
 */
export type ShamashCasterNeededCallback = (x: number, y: number, z: number, radius: number) => boolean;

/**
 * Follows the meshes of a scene that cast shadows for the lights of the clustered light container: all the visible opaque meshes do
 * by default. The registry finds by itself those that move and those that don't, and tells where something has changed.
 */
export class ShamashCasters {
	/**
	 * Defines the function that tells if a mesh can cast shadows, when the scene hides meshes for its own needs (occlusion
	 * culling for example). When null, a mesh casts shadows if it is enabled and visible.
	 */
	public predicate: ((mesh: AbstractMesh) => boolean) | null = null;

	private _scene: Scene;
	private _onChange: ShamashCasterChangeCallback;
	private _isNeeded: ShamashCasterNeededCallback;

	private _states: IShamashCasterState[] = [];
	private _statesByMesh: Map<AbstractMesh, IShamashCasterState> = new Map();
	private _groups: Map<string, { group: IShamashCasterGroup; uses: number }> = new Map();
	private _groupKeys: Map<IShamashCasterGroup, string> = new Map();

	private _moving: IShamashCaster[] = [];
	private _glowing: IShamashCaster[] = [];
	private _meshes: AbstractMesh[] = [];
	private _meshesChanged: boolean = true;

	private _frame: number = 0;
	private _addedCount: number = 0;
	private _isLoading: boolean = true;

	private _onNewMeshObserver: Observer<AbstractMesh> | null;
	private _onMeshRemovedObserver: Observer<AbstractMesh> | null;

	/**
	 * Constructor.
	 * @param scene defines the reference to the scene to follow.
	 * @param onChange defines the function called each time something that doesn't move changes somewhere in the scene.
	 * @param isNeeded defines the function that tells if something must be loaded to have the shadows right.
	 */
	public constructor(scene: Scene, onChange: ShamashCasterChangeCallback, isNeeded: ShamashCasterNeededCallback) {
		this._scene = scene;
		this._onChange = onChange;
		this._isNeeded = isNeeded;

		scene.meshes.forEach((mesh) => this._add(mesh));

		this._onNewMeshObserver = scene.onNewMeshAddedObservable.add((mesh) => this._add(mesh));
		this._onMeshRemovedObserver = scene.onMeshRemovedObservable.add((mesh) => this._remove(mesh));
	}

	/**
	 * Gets the list of all the meshes that currently cast shadows. A new array is created each time the list changes.
	 */
	public get meshes(): AbstractMesh[] {
		if (this._meshesChanged) {
			this._meshesChanged = false;
			this._meshes = this._states.filter((state) => state.groups.length > 0).map((state) => state.mesh);
		}

		return this._meshes;
	}

	/**
	 * Gets the list of all the casters, including those that have nothing to draw.
	 */
	public get all(): readonly IShamashCaster[] {
		return this._states;
	}

	/**
	 * Gets the list of the casters that move.
	 */
	public get moving(): readonly IShamashCaster[] {
		return this._moving;
	}

	/**
	 * Gets the list of the casters that have emitted light at least once.
	 */
	public get glowing(): readonly IShamashCaster[] {
		return this._glowing;
	}

	/**
	 * Follows what has changed in the scene since the last call. To be called once per frame, once the world matrices are up to date.
	 */
	public update(): void {
		this._isLoading = this._frame === 0 || this._addedCount >= loadingMeshesCount;
		this._addedCount = 0;
		this._moving = [];
		++this._frame;

		const states = this._states;
		const turn = this._frame % checkFramesCount;

		for (let i = 0, length = states.length; i < length; ++i) {
			const state = states[i];

			// What isn't ready to be drawn (geometry being loaded, etc.) is checked each frame.
			if (state.fingerprint < 0 || i % checkFramesCount === turn) {
				this._check(state);
			}

			if (state.groups.length > 0) {
				this._follow(state);
			}
		}
	}

	/**
	 * Checks all the meshes right now, whatever the frame.
	 * @returns true in case nothing that is needed is being loaded.
	 */
	public checkAll(): boolean {
		let areLoaded = true;
		for (const state of this._states) {
			this._check(state);
			areLoaded &&= state.fingerprint !== loadingFingerprint || !this._isLoadNeeded(state.mesh);
		}

		return areLoaded;
	}

	/**
	 * Disposes the registry.
	 */
	public dispose(): void {
		this._scene.onNewMeshAddedObservable.remove(this._onNewMeshObserver);
		this._scene.onMeshRemovedObservable.remove(this._onMeshRemovedObserver);

		this._states = [];
		this._moving = [];
		this._glowing = [];
		this._meshes = [];
		this._groups.clear();
		this._groupKeys.clear();
		this._statesByMesh.clear();
	}

	private _add(mesh: AbstractMesh): void {
		// The scene tells about its new meshes a bit later: they may already be gone. They are looked for from the end, where they are.
		if (this._statesByMesh.has(mesh) || this._scene.meshes.lastIndexOf(mesh) === -1) {
			return;
		}

		const state: IShamashCasterState = {
			mesh,
			groups: [],
			count: 0,
			worlds: new Float32Array(0),
			spheres: new Float32Array(0),
			isStill: true,
			isGlowing: false,
			fingerprint: uncheckedFingerprint,
			updateFlag: -1,
			lastMoveFrame: 0,
			isFollowed: false,
			isDeformed: false,
			deformation: null,
			margin: 0,
			thinInstances: null,
		};

		++this._addedCount;
		this._states.push(state);
		this._statesByMesh.set(mesh, state);
	}

	private _remove(mesh: AbstractMesh): void {
		const state = this._statesByMesh.get(mesh);
		if (!state) {
			return;
		}

		this._notifyIfStill(state);
		this._setGroups(state, []);

		this._statesByMesh.delete(mesh);
		this._states.splice(this._states.indexOf(state), 1);

		if (state.isGlowing) {
			this._glowing.splice(this._glowing.indexOf(state), 1);
		}
	}

	/**
	 * Finds again how a mesh is drawn in case anything that has an impact on it has changed.
	 */
	private _check(state: IShamashCasterState): void {
		const { mesh } = state;

		const thinInstancesChanged = this._updateThinInstances(state);
		const fingerprint = this._isCaster(mesh) ? getFingerprint(mesh) : emptyFingerprint;

		// The geometries loaded on demand are only loaded by Babylon.js for what the camera sees.
		if (fingerprint === loadingFingerprint && this._isLoadNeeded(mesh)) {
			getSource(mesh)._checkDelayState();
		}

		if (!state.isGlowing && isGlowing(mesh)) {
			// Remembered for good: a lamp that flickers remains a lamp.
			state.isGlowing = true;
			this._glowing.push(state);
			this._notifyIfStill(state);
		}

		if (fingerprint === state.fingerprint && !thinInstancesChanged) {
			return;
		}

		const wasDrawn = state.groups.length > 0;
		const wasLoading = state.fingerprint === loadingFingerprint;

		this._notifyIfStill(state);
		this._setGroups(state, fingerprint > 0 ? getGroups(mesh) : []);

		state.fingerprint = fingerprint;
		state.isDeformed = isDeformed(mesh);
		state.deformation = null;
		state.margin = mesh.skeleton ? mesh.getBoundingInfo().boundingSphere.radius * 0.35 : 0;

		if (state.groups.length > 0) {
			this._place(state);

			if (!wasDrawn) {
				state.isStill = this._isLoading || wasLoading;
				state.lastMoveFrame = this._frame;
			}

			this._notifyIfStill(state);
		}
	}

	private _isCaster(mesh: AbstractMesh): boolean {
		// The meshes used as levels of detail are drawn in place of the mesh they belong to, which is the one that casts.
		if (mesh._masterMesh || mesh.infiniteDistance || !isShamashShadowCaster(mesh)) {
			return false;
		}

		return this.predicate ? this.predicate(mesh) : mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0;
	}

	private _isLoadNeeded(mesh: AbstractMesh): boolean {
		const { centerWorld, radiusWorld } = mesh.getBoundingInfo().boundingSphere;
		return this._isNeeded(centerWorld.x, centerWorld.y, centerWorld.z, radiusWorld);
	}

	private _updateThinInstances(state: IShamashCasterState): boolean {
		const thinInstances = getThinInstances(state.mesh);

		if (!thinInstances) {
			const hadThinInstances = state.thinInstances !== null;
			state.thinInstances = null;
			return hadThinInstances;
		}

		// The matrices may have been updated in place.
		if (state.thinInstances?.length === thinInstances.length) {
			return copyIfDifferent(thinInstances, state.thinInstances, 0);
		}

		state.thinInstances = thinInstances.slice();
		return true;
	}

	/**
	 * Has the meshes that are drawn with the same triangles share the same group.
	 */
	private _setGroups(state: IShamashCasterState, groups: IShamashCasterGroup[]): void {
		const previous = state.groups;

		state.groups = groups.map((group) => {
			const key = getGroupKey(group);
			const shared = this._groups.get(key) ?? { group, uses: 0 };

			++shared.uses;
			this._groups.set(key, shared);
			this._groupKeys.set(shared.group, key);

			return shared.group;
		});

		for (const group of previous) {
			const key = this._groupKeys.get(group)!;
			const shared = this._groups.get(key);

			if (shared && --shared.uses === 0) {
				this._groups.delete(key);
				this._groupKeys.delete(group);
			}
		}

		if (previous.length > 0 !== state.groups.length > 0) {
			this._meshesChanged = true;
		}
	}

	/**
	 * Follows where a mesh is and how it is deformed.
	 */
	private _follow(state: IShamashCasterState): void {
		const isDeforming = state.isDeformed && updateDeformation(state);

		if (isDeforming || state.mesh.worldMatrixFromCache.updateFlag !== state.updateFlag) {
			const previousSpheres = state.isStill ? state.spheres.slice() : null;

			if (this._place(state) || isDeforming) {
				state.lastMoveFrame = this._frame;

				if (previousSpheres) {
					this._notify(previousSpheres);

					if (state.isFollowed) {
						state.isStill = false;
					} else {
						this._notify(state.spheres);
					}
				}
			}
		}

		state.isFollowed = true;
		if (state.isStill) {
			return;
		}

		if (this._frame - state.lastMoveFrame > settleFramesCount) {
			state.isStill = true;
			this._notify(state.spheres);
		} else {
			this._moving.push(state);
		}
	}

	/**
	 * Computes where a mesh is.
	 * @returns true if it isn't where it was.
	 */
	private _place(state: IShamashCasterState): boolean {
		const { mesh, thinInstances } = state;

		const world = mesh.computeWorldMatrix();
		state.updateFlag = world.updateFlag;

		const count = thinInstances ? thinInstances.length / 16 : 1;
		if (state.count !== count) {
			state.count = count;
			state.worlds = new Float32Array(count * 12);
			state.spheres = new Float32Array(count * 4);
		}

		// The bounding box of the meshes made of thin instances contains all of them.
		const { center, radius } = mesh.rawBoundingInfo?.boundingSphere ?? mesh.getBoundingInfo().boundingSphere;

		let moved = false;
		for (let i = 0; i < count; ++i) {
			moved = writeWorld(world.m, thinInstances, i * 16, state.worlds, i * 12) || moved;

			if (!mesh.skeleton || !writeSkeletonSphere(state)) {
				writeSphere(state.worlds, i * 12, center, radius, state.spheres, i * 4);
			}
		}

		return moved;
	}

	private _notifyIfStill(state: IShamashCasterState): void {
		if (state.isStill && state.groups.length > 0) {
			this._notify(state.spheres);
		}
	}

	private _notify(spheres: Float32Array): void {
		for (let i = 0; i < spheres.length; i += 4) {
			this._onChange(spheres[i], spheres[i + 1], spheres[i + 2], spheres[i + 3]);
		}
	}
}

/**
 * Returns the mesh that holds the geometry of the given one, which may be an instance.
 */
function getSource(mesh: AbstractMesh): Mesh {
	return ((mesh as InstancedMesh).sourceMesh ?? mesh) as Mesh;
}

/**
 * Returns wether or not the given mesh, or geometry, is loaded on demand and isn't there yet.
 */
function isLoading({ delayLoadState }: { delayLoadState: number }): boolean {
	return delayLoadState === Constants.DELAYLOADSTATE_NOTLOADED || delayLoadState === Constants.DELAYLOADSTATE_LOADING;
}

/**
 * Returns a number that changes when something that has an impact on how the mesh is drawn does.
 */
function getFingerprint(mesh: AbstractMesh): number {
	const source = getSource(mesh);
	const geometry = source.geometry;

	if (isLoading(source) || (geometry && isLoading(geometry))) {
		return loadingFingerprint;
	}

	const positions = geometry?.getVertexBuffer(VertexBuffer.PositionKind);
	if (!positions || !source.subMeshes || source.getClassName() === "LinesMesh") {
		return emptyFingerprint;
	}

	let fingerprint = 17;
	const add = (value: number) => {
		fingerprint = (Math.imul(fingerprint, 31) + (value | 0)) | 0;
	};

	add(positions.uniqueId);
	add(source.isUnIndexed ? 1 : 0);
	add(isDeformed(mesh) ? 1 : 0);
	add((source.rawBoundingInfo?.boundingSphere.radius ?? 0) * 1000);

	for (const subMesh of source.subMeshes) {
		const material = subMesh.getMaterial(false);

		add(subMesh.indexStart);
		add(subMesh.indexCount);
		add(subMesh.verticesCount);
		add(castsNothing(material, mesh) ? -1 : 0);

		const texture = getAlphaTestTexture(material, mesh);
		if (texture) {
			add(texture.uniqueId);
			add(getAlphaCutOff(material) * 1000);
		}
	}

	// Positive, so it can't be confused with the other states. No bit is lost: a single one may be all that has changed.
	return (fingerprint >>> 0) + 1;
}

/**
 * Returns all the lists of triangles of the given mesh that cast shadows.
 */
function getGroups(mesh: AbstractMesh): IShamashCasterGroup[] {
	const source = getSource(mesh);
	const geometry = source.geometry!;

	if ((getThinInstances(mesh)?.length ?? 0) / 16 > maxThinInstancesCount) {
		return [];
	}

	const isIndexed = geometry.getTotalIndices() > 0 && !source.isUnIndexed;

	const groups: IShamashCasterGroup[] = [];
	for (const subMesh of source.subMeshes) {
		const start = isIndexed ? subMesh.indexStart : subMesh.verticesStart;
		const count = isIndexed ? subMesh.indexCount : subMesh.verticesCount;

		const material = subMesh.getMaterial(false);
		if (count === 0 || castsNothing(material, mesh)) {
			continue;
		}

		const alphaTexture = getAlphaTestTexture(material, mesh);

		// The opaque triangles that follow each other are drawn at once, whatever their materials.
		const last = groups[groups.length - 1];
		if (last && !last.alphaTexture && !alphaTexture && last.start + last.count === start) {
			last.count += count;
			continue;
		}

		groups.push({
			geometry,
			start,
			count,
			isIndexed,
			alphaTexture,
			alphaCutOff: alphaTexture ? getAlphaCutOff(material) : 0,
			deformedMesh: getDeformedMesh(mesh),
		});
	}

	return groups;
}

function getGroupKey(group: IShamashCasterGroup): string {
	const positions = group.geometry.getVertexBuffer(VertexBuffer.PositionKind);
	return [positions?.uniqueId, group.start, group.count, group.isIndexed, group.alphaTexture?.uniqueId, group.alphaCutOff, group.deformedMesh?.uniqueId].join("/");
}

function castsNothing(material: Material | null, mesh: AbstractMesh): boolean {
	if (!material) {
		return false;
	}

	return material.fillMode !== Material.TriangleFillMode || material.disableDepthWrite || (material.needAlphaBlendingForMesh(mesh) && !material.needAlphaTestingForMesh(mesh));
}

function getAlphaTestTexture(material: Material | null, mesh: AbstractMesh): BaseTexture | null {
	return material?.needAlphaTestingForMesh(mesh) ? material.getAlphaTestTexture() : null;
}

function getAlphaCutOff(material: Material | null): number {
	return (material as (Material & { alphaCutOff?: number }) | null)?.alphaCutOff ?? defaultAlphaCutOff;
}

function isGlowing(mesh: AbstractMesh): boolean {
	const { emissiveColor, emissiveIntensity = 1 } = (mesh.material ?? {}) as { emissiveColor?: Color3; emissiveIntensity?: number };
	return Boolean(emissiveColor) && emissiveIntensity * Math.max(emissiveColor!.r, emissiveColor!.g, emissiveColor!.b) > 0;
}

function isDeformed(mesh: AbstractMesh): boolean {
	return Boolean(mesh.skeleton || mesh.morphTargetManager || mesh.bakedVertexAnimationManager?.isEnabled);
}

/**
 * Returns the mesh that holds what deforms the given one. The instances are deformed as their source is, except by the baked vertex
 * animations.
 */
function getDeformedMesh(mesh: AbstractMesh): AbstractMesh | null {
	if (!isDeformed(mesh)) {
		return null;
	}

	return mesh.bakedVertexAnimationManager?.isEnabled ? mesh : getSource(mesh);
}

/**
 * Returns the matrices of the thin instances of the given mesh, relative to the mesh. Null in case it has none.
 */
function getThinInstances(mesh: AbstractMesh): Float32Array | null {
	if (!mesh.hasThinInstances) {
		return null;
	}

	const { matrixData, instancesCount } = (mesh as Mesh)._thinInstanceDataStorage;
	return matrixData && instancesCount > 0 ? matrixData.subarray(0, instancesCount * 16) : null;
}

/**
 * Checks if what deforms a mesh (skeleton, morph targets or baked vertex animations) has changed since the last call.
 */
function updateDeformation(state: IShamashCasterState): boolean {
	const { mesh } = state;
	const source = getSource(mesh);

	// The skeletons are prepared by the scene only for the meshes the camera sees.
	source.skeleton?.prepare();

	const matrices = source.skeleton?.getTransformMatrices(source) as Float32Array | undefined;
	const influences = source.morphTargetManager?.influences;
	const time = mesh.bakedVertexAnimationManager?.isEnabled ? mesh.bakedVertexAnimationManager.time : 0;

	const matricesLength = matrices?.length ?? 0;
	const length = matricesLength + (influences?.length ?? 0) + 1;

	const isNew = state.deformation?.length !== length;
	const deformation = isNew ? new Float32Array(length) : state.deformation!;
	state.deformation = deformation;

	let changed = copyIfDifferent(matrices, deformation, 0);
	changed = copyIfDifferent(influences, deformation, matricesLength) || changed;

	if (deformation[length - 1] !== Math.fround(time)) {
		deformation[length - 1] = time;
		changed = true;
	}

	return changed && !isNew;
}

/**
 * Copies the given values, and returns wether or not at least one of them was different.
 */
function copyIfDifferent(source: ArrayLike<number> | null | undefined, target: Float32Array, offset: number): boolean {
	if (!source) {
		return false;
	}

	let changed = false;
	for (let i = 0, length = source.length; i < length; ++i) {
		const value = Math.fround(source[i]);
		if (target[offset + i] !== value) {
			target[offset + i] = value;
			changed = true;
		}
	}

	return changed;
}

/**
 * Writes the first three rows of a world matrix, multiplied by the matrix of a thin instance if any.
 * @returns true in case at least one of the values was different.
 */
function writeWorld(world: ArrayLike<number>, instances: Float32Array | null, instanceOffset: number, target: Float32Array, offset: number): boolean {
	let changed = false;

	for (let row = 0; row < 3; ++row) {
		for (let column = 0; column < 4; ++column) {
			let value = world[column * 4 + row];
			if (instances) {
				const at = instanceOffset + column * 4;
				value = instances[at] * world[row] + instances[at + 1] * world[4 + row] + instances[at + 2] * world[8 + row] + instances[at + 3] * world[12 + row];
			}

			value = Math.fround(value);

			const index = offset + row * 4 + column;
			if (target[index] !== value) {
				target[index] = value;
				changed = true;
			}
		}
	}

	return changed;
}

/**
 * Writes the sphere that surrounds a mesh once placed by the given rows of its world matrix.
 */
function writeSphere(worlds: Float32Array, at: number, center: { x: number; y: number; z: number }, radius: number, target: Float32Array, offset: number): void {
	for (let row = 0; row < 3; ++row) {
		const first = at + row * 4;
		target[offset + row] = worlds[first] * center.x + worlds[first + 1] * center.y + worlds[first + 2] * center.z + worlds[first + 3];
	}

	target[offset + 3] = radius * getScale(worlds, at);
}

function getScale(worlds: Float32Array, at: number): number {
	let scale = 0;
	for (let column = at; column < at + 3; ++column) {
		scale = Math.max(scale, Math.hypot(worlds[column], worlds[column + 4], worlds[column + 8]));
	}

	return scale;
}

/**
 * Writes the sphere that surrounds the bones of a mesh, wherever its animations have taken them: the bounding box of a mesh deformed
 * by a skeleton is the one of its bind pose.
 * @returns false in case the skeleton has no bone.
 */
function writeSkeletonSphere(state: IShamashCasterState): boolean {
	const { worlds, spheres, margin } = state;
	const bones = state.mesh.skeleton!.bones;

	if (!bones.length) {
		return false;
	}

	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let maxZ = -Infinity;

	for (const bone of bones) {
		const m = bone.getFinalMatrix().m;

		const x = worlds[0] * m[12] + worlds[1] * m[13] + worlds[2] * m[14] + worlds[3];
		const y = worlds[4] * m[12] + worlds[5] * m[13] + worlds[6] * m[14] + worlds[7];
		const z = worlds[8] * m[12] + worlds[9] * m[13] + worlds[10] * m[14] + worlds[11];

		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		minZ = Math.min(minZ, z);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
		maxZ = Math.max(maxZ, z);
	}

	spheres[0] = (minX + maxX) / 2;
	spheres[1] = (minY + maxY) / 2;
	spheres[2] = (minZ + maxZ) / 2;
	spheres[3] = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + margin * getScale(worlds, 0);

	return true;
}
