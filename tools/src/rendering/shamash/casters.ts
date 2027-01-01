import { Scene } from "@babylonjs/core/scene";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Observer } from "@babylonjs/core/Misc/observable";
import { Constants } from "@babylonjs/core/Engines/constants";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Material } from "@babylonjs/core/Materials/material";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";

import { isShamashShadowCaster } from "./types";
import type { IShamashDraw } from "./depth-renderer";
import type { IShamashDirectRecipe } from "./direct-draws";
import { ShamashStillCopies } from "./still-copies";
import { copyIfDifferent, IShamashPose, ShamashPoses } from "./poses";

/**
 * Defines the number of frames a mesh must stay as it is to be considered as something that doesn't move.
 */
const settleFramesCount = 30;

/**
 * Defines the number of frames needed to check all the meshes for what is not notified: visibility, materials, geometry, etc.
 */
const checkFramesCount = 8;

/**
 * Defines the maximum number of meshes checked in a frame for what is not notified. The biggest scenes need more frames to check all of
 * them: what it costs doesn't depend on their size.
 */
const maxChecksPerFrame = 128;

/**
 * Defines the number of frames between two looks at what deforms a mesh that doesn't move, to know when it does.
 */
const restFramesCount = 4;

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

const noMaterialLook: IShamashMaterialLook = { frame: 0, castsNothing: false, alphaTexture: null, alphaCutOff: 0 };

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

	/**
	 * Defines the last time all that is needed to draw the triangles was asked for, and wether or not it was ready. Many meshes share the
	 * same triangles: it is asked for only once for all of them.
	 */
	readinessCheck: number;
	isReady: boolean;
	/**
	 * Defines how the triangles are drawn without the effects of Babylon.js, if they can be. The triangles that are not deformed remain ready
	 * once they are: the format of the texture they are ready to be drawn in, null as long as it must be asked for.
	 */
	recipe: IShamashDirectRecipe | null;
	readyFor: string | null;

	/**
	 * Defines the last draw calls the triangles were added to: nearly always the ones they are added to next. The first one is for the meshes
	 * that are entirely in a tile, the second one for those a part of which may be out of it.
	 */
	insideDraw: IShamashDraw | null;
	clippedDraw: IShamashDraw | null;
}

/**
 * Defines what matters of a material, for all the meshes that use it.
 */
interface IShamashMaterialLook {
	frame: number;
	castsNothing: boolean;
	alphaTexture: BaseTexture | null;
	alphaCutOff: number;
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
	 * Defines wether or not the mesh is deformed: skeleton, morph targets or baked vertex animations. If it moves, its spheres are only
	 * right once it is refined. @see ShamashCasters.refine
	 */
	isDeformed: boolean;
	/**
	 * Defines wether or not the mesh has emitted light at least once: bulbs, screens, etc.
	 */
	isGlowing: boolean;
}

interface IShamashCasterState extends IShamashCaster {
	/**
	 * Defines the index in the list of all the states. -1 once the mesh is not in the scene anymore.
	 */
	index: number;
	/**
	 * Defines the index in the list of the states that are followed each frame: those that move or that are deformed. -1 for the others,
	 * which are only followed once told that their world matrix was computed again.
	 */
	activeIndex: number;

	/**
	 * Sums up all that can change how the mesh is drawn. Positive in case it casts shadows.
	 */
	fingerprint: number;
	/**
	 * Defines wether or not the mesh was enabled and visible the last time it was checked, whatever the predicate.
	 */
	isShown: boolean;
	/**
	 * Defines wether or not the mesh is checked each frame until it has all it needs to be drawn.
	 */
	isPending: boolean;

	onWorldMatrixUpdatedObserver: Observer<TransformNode> | null;
	/**
	 * Defines wether or not the world matrix was computed again since the last time the mesh was followed.
	 */
	isTold: boolean;
	/**
	 * Defines wether or not something has changed in what the mesh is as something that doesn't move, since it was last gathered.
	 */
	isStillChanged: boolean;
	updateFlag: number;
	/**
	 * Defines the frame at which the mesh has started to cast shadows. Until the next one, its world matrix may not be up to date.
	 */
	firstFrame: number;
	lastMoveFrame: number;

	/**
	 * Defines the last frame at which what deforms the mesh was up to date.
	 */
	refinedFrame: number;
	pose: IShamashPose | null;
	poseVersion: number;
	/**
	 * Defines the last values of what else deforms the mesh, to know when it moves.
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
	private _poses: ShamashPoses = new ShamashPoses();
	/**
	 * Defines what is known of the materials: first for the meshes that are opaque by themselves, then for those that are not.
	 */
	private _looks: [WeakMap<Material, IShamashMaterialLook>, WeakMap<Material, IShamashMaterialLook>] = [new WeakMap(), new WeakMap()];

	/**
	 * Defines the states that are followed each frame, those that are checked each frame, and those whose world matrix was computed again.
	 */
	private _active: IShamashCasterState[] = [];
	private _pending: IShamashCasterState[] = [];
	private _told: IShamashCasterState[] = [];
	private _nextCheckedIndex: number = 0;

	private _moving: IShamashCaster[] = [];
	private _glowing: IShamashCaster[] = [];
	private _meshes: AbstractMesh[] = [];
	private _meshesCount: number = 0;
	private _meshesChanged: boolean = true;

	private _still: ShamashStillCopies = new ShamashStillCopies();
	private _stillChanges: IShamashCasterState[] = [];

	private _frame: number = 0;
	private _addedCount: number = 0;
	private _isLoading: boolean = true;

	/**
	 * Defines the render id of the scene at the beginning of the frame: what has a greater one is already up to date.
	 */
	private _firstRenderId: number = Infinity;

	private _onBeforeRenderObserver: Observer<Scene> | null;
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

		this._onBeforeRenderObserver = scene.onBeforeRenderObservable.add(() => (this._firstRenderId = scene.getRenderId()));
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
	 * Gets the number of meshes that currently cast shadows.
	 */
	public get meshesCount(): number {
		return this._meshesCount;
	}

	/**
	 * Gets the list of all the casters, including those that have nothing to draw.
	 */
	public get all(): readonly IShamashCaster[] {
		return this._states;
	}

	/**
	 * Gets all that doesn't move and casts shadows, as it was the last time the registry was updated.
	 */
	public get still(): ShamashStillCopies {
		return this._still;
	}

	/**
	 * Gets the list of the casters that move. The array is the same for all the frames.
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
	 *
	 * Almost nothing moves in a scene, whatever its size: the meshes that don't are not even read, except a few of them each frame for what
	 * they can't tell.
	 */
	public update(): void {
		this._isLoading = this._frame === 0 || this._addedCount >= loadingMeshesCount;
		this._addedCount = 0;
		++this._frame;

		this._checkPending();
		this._checkNext();

		this._moving.length = 0;
		this._followActive();
		this._followTold();

		this._gatherStill();
	}

	/**
	 * Brings up to date a mesh that moves and that is deformed: the skeletons are prepared by the scene only for the meshes the camera sees.
	 * This costs too much to be done for all of them: to be called before drawing it, or before using its exact spheres.
	 * @param caster defines the reference to the mesh to bring up to date. Nothing is done the second time in the same frame.
	 */
	public refine(caster: IShamashCaster): void {
		const state = caster as IShamashCasterState;
		if (!state.isDeformed || state.refinedFrame === this._frame) {
			return;
		}

		if (this._updateDeformation(state)) {
			state.lastMoveFrame = this._frame;
			this._place(state);
		}
	}

	/**
	 * Checks all the meshes right now, whatever the frame.
	 * @returns true in case nothing that is needed is being loaded.
	 */
	public checkAll(): boolean {
		this._looks = [new WeakMap(), new WeakMap()];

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
		this._scene.onBeforeRenderObservable.remove(this._onBeforeRenderObserver);
		this._scene.onNewMeshAddedObservable.remove(this._onNewMeshObserver);
		this._scene.onMeshRemovedObservable.remove(this._onMeshRemovedObserver);

		this._states.forEach((state) => state.mesh.onAfterWorldMatrixUpdateObservable.remove(state.onWorldMatrixUpdatedObserver));

		this._states = [];
		this._active = [];
		this._pending = [];
		this._told = [];
		this._moving = [];
		this._glowing = [];
		this._meshes = [];
		this._still = new ShamashStillCopies();
		this._stillChanges = [];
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
			isDeformed: false,
			isGlowing: false,
			index: this._states.length,
			activeIndex: -1,
			fingerprint: uncheckedFingerprint,
			isShown: false,
			isPending: true,
			onWorldMatrixUpdatedObserver: null,
			isTold: false,
			isStillChanged: false,
			updateFlag: -1,
			firstFrame: 0,
			lastMoveFrame: 0,
			refinedFrame: -1,
			pose: null,
			poseVersion: -1,
			deformation: null,
			margin: 0,
			thinInstances: null,
		};

		++this._addedCount;
		this._states.push(state);
		this._pending.push(state);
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

		// The last one takes its place: nothing depends on the order.
		const last = this._states.pop()!;
		if (last !== state) {
			this._states[state.index] = last;
			last.index = state.index;
		}
		state.index = -1;

		if (state.isGlowing) {
			this._glowing.splice(this._glowing.indexOf(state), 1);
		}
	}

	/**
	 * Checks the new meshes, and those that are being loaded.
	 */
	private _checkPending(): void {
		const pending = this._pending;
		if (!pending.length) {
			return;
		}

		this._pending = [];

		for (const state of pending) {
			state.isPending = false;
			if (state.index !== -1) {
				this._check(state);
			}
		}
	}

	/**
	 * Checks some of the meshes for what they don't tell: visibility, materials, geometry, etc. All of them are after a few frames.
	 */
	private _checkNext(): void {
		const states = this._states;
		const count = Math.min(Math.ceil(states.length / checkFramesCount), maxChecksPerFrame);

		for (let i = 0; i < count; ++i) {
			this._nextCheckedIndex = this._nextCheckedIndex >= states.length - 1 ? 0 : this._nextCheckedIndex + 1;

			const state = states[this._nextCheckedIndex];
			this._check(state);

			// Not told for the matrices given to the meshes that are frozen, nor for the meshes the scene has stopped to follow.
			if (state.groups.length > 0 && this._getWorldMatrix(state.mesh).updateFlag !== state.updateFlag) {
				this._tell(state);
			}
		}

		// What is shown or hidden is what is seen the most, and costs far less to look at: it must not be late in the biggest scenes.
		if (!this.predicate && states.length > count * checkFramesCount) {
			for (let i = this._frame % checkFramesCount, length = states.length; i < length; i += checkFramesCount) {
				const { mesh, isShown } = states[i];
				if (isShown !== (mesh.isEnabled() && mesh.isVisible)) {
					this._check(states[i]);
				}
			}
		}
	}

	/**
	 * Follows the meshes that move and those that are deformed.
	 */
	private _followActive(): void {
		const active = this._active;

		for (let i = active.length - 1; i >= 0; --i) {
			const state = active[i];

			// Hidden, a mesh that moves must not be drawn anymore.
			if ((this._frame + state.index) % checkFramesCount === 0 || !this._isCaster(state.mesh)) {
				this._check(state);
			}

			if (state.activeIndex !== -1) {
				this._follow(state);
			}
		}
	}

	/**
	 * Follows the meshes that didn't move until now, and whose world matrix was computed again.
	 */
	private _followTold(): void {
		for (const state of this._told) {
			if (state.activeIndex === -1 && state.groups.length > 0) {
				this._follow(state);
			}

			state.isTold = false;
		}

		this._told.length = 0;
	}

	private _tell(state: IShamashCasterState): void {
		if (!state.isTold) {
			state.isTold = true;
			this._told.push(state);
		}
	}

	/**
	 * Finds again how a mesh is drawn in case anything that has an impact on it has changed.
	 */
	private _check(state: IShamashCasterState): void {
		const { mesh } = state;

		state.isShown = mesh.isEnabled() && mesh.isVisible;

		const fingerprint = this._isCaster(mesh) ? this._getFingerprint(mesh) : emptyFingerprint;

		// The geometries loaded on demand are only loaded by Babylon.js for what the camera sees.
		if (fingerprint === loadingFingerprint && this._isLoadNeeded(mesh)) {
			getSource(mesh)._checkDelayState();

			if (!state.isPending) {
				state.isPending = true;
				this._pending.push(state);
			}
		}

		if (!state.isGlowing && isGlowing(mesh)) {
			// Remembered for good: a lamp that flickers remains a lamp.
			state.isGlowing = true;
			this._glowing.push(state);
			this._notifyIfStill(state);
		}

		if (fingerprint === state.fingerprint) {
			if (state.groups.length > 0 && this._updateThinInstances(state)) {
				this._move(state, true);
			}

			return;
		}

		const wasDrawn = state.groups.length > 0;
		const wasLoading = state.fingerprint === loadingFingerprint;

		this._notifyIfStill(state);
		this._setGroups(state, fingerprint > 0 ? this._getGroups(mesh) : []);

		state.fingerprint = fingerprint;

		if (state.groups.length > 0) {
			state.isDeformed = isDeformed(mesh);
			state.deformation = null;
			state.pose = null;
			state.margin = mesh.skeleton ? mesh.getBoundingInfo().boundingSphere.radius * 0.35 : 0;

			this._updateThinInstances(state);
			this._updateDeformation(state);
			this._place(state);

			if (!wasDrawn) {
				state.isStill = this._isLoading || wasLoading;
				state.firstFrame = this._frame;
				state.lastMoveFrame = this._frame;
			}

			this._notifyIfStill(state);
			this._setActive(state, !state.isStill || state.isDeformed);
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
			return copyIfDifferent(thinInstances, state.thinInstances);
		}

		state.thinInstances = thinInstances.slice();
		return true;
	}

	/**
	 * Checks if what deforms a mesh (skeleton, morph targets or baked vertex animations) has changed since the last call.
	 */
	private _updateDeformation(state: IShamashCasterState): boolean {
		state.refinedFrame = this._frame;

		const { mesh } = state;
		const source = getSource(mesh);

		let changed = false;

		if (source.skeleton) {
			const isNew = !state.pose;

			state.pose = this._poses.update(source, source.skeleton, this._frame, this._firstRenderId);
			if (state.pose && state.pose.version !== state.poseVersion) {
				state.poseVersion = state.pose.version;
				changed = !isNew;
			}
		}

		if (source.morphTargetManager || mesh.bakedVertexAnimationManager?.isEnabled) {
			const deformation = getDeformation(mesh, source);

			if (state.deformation?.length === deformation.length) {
				changed = copyIfDifferent(deformation, state.deformation) || changed;
			} else {
				state.deformation = deformation;
			}
		}

		return changed;
	}

	/**
	 * Returns a number that changes when something that has an impact on how the mesh is drawn does.
	 */
	private _getFingerprint(mesh: AbstractMesh): number {
		const source = getSource(mesh);
		const geometry = source.geometry;

		if (isLoading(source) || (geometry && isLoading(geometry))) {
			return loadingFingerprint;
		}

		const positions = geometry?.getVertexBuffer(VertexBuffer.PositionKind);
		if (!positions || !source.subMeshes || source.getClassName() === "LinesMesh") {
			return emptyFingerprint;
		}

		let fingerprint = mix(17, positions.uniqueId);
		fingerprint = mix(fingerprint, (source.isUnIndexed ? 1 : 0) + (isDeformed(mesh) ? 2 : 0) + (hasTooManyInstances(mesh) ? 4 : 0));
		fingerprint = mix(fingerprint, (source.rawBoundingInfo?.boundingSphere.radius ?? 0) * 1000);

		for (const subMesh of source.subMeshes) {
			const { castsNothing, alphaTexture, alphaCutOff } = this._getLook(subMesh.getMaterial(false), mesh);

			fingerprint = mix(fingerprint, subMesh.indexStart);
			fingerprint = mix(fingerprint, subMesh.indexCount);
			fingerprint = mix(fingerprint, subMesh.verticesCount);
			fingerprint = mix(fingerprint, castsNothing ? -1 : 0);

			if (alphaTexture) {
				fingerprint = mix(fingerprint, alphaTexture.uniqueId);
				fingerprint = mix(fingerprint, alphaCutOff * 1000);
			}
		}

		// Positive, so it can't be confused with the other states. No bit is lost: a single one may be all that has changed.
		return (fingerprint >>> 0) + 1;
	}

	/**
	 * Returns all the lists of triangles of the given mesh that cast shadows.
	 */
	private _getGroups(mesh: AbstractMesh): IShamashCasterGroup[] {
		const source = getSource(mesh);
		const geometry = source.geometry!;

		if (hasTooManyInstances(mesh)) {
			return [];
		}

		const isIndexed = geometry.getTotalIndices() > 0 && !source.isUnIndexed;

		const groups: IShamashCasterGroup[] = [];
		for (const subMesh of source.subMeshes) {
			const start = isIndexed ? subMesh.indexStart : subMesh.verticesStart;
			const count = isIndexed ? subMesh.indexCount : subMesh.verticesCount;

			const { castsNothing, alphaTexture, alphaCutOff } = this._getLook(subMesh.getMaterial(false), mesh);
			if (count === 0 || castsNothing) {
				continue;
			}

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
				alphaCutOff: alphaTexture ? alphaCutOff : 0,
				deformedMesh: getDeformedMesh(mesh),
				readinessCheck: -1,
				isReady: false,
				recipe: null,
				readyFor: null,
				insideDraw: null,
				clippedDraw: null,
			});
		}

		return groups;
	}

	/**
	 * Returns what matters of the given material. Many meshes share the same one: it is read only once per frame for all of them.
	 */
	private _getLook(material: Material | null, mesh: AbstractMesh): IShamashMaterialLook {
		if (!material) {
			return noMaterialLook;
		}

		const looks = this._looks[mesh.visibility < 1 ? 1 : 0];

		let look = looks.get(material);
		if (look?.frame === this._frame && material.needAlphaBlendingForMesh === Material.prototype.needAlphaBlendingForMesh) {
			return look;
		}

		if (!look) {
			look = { frame: 0, castsNothing: false, alphaTexture: null, alphaCutOff: 0 };
			looks.set(material, look);
		}

		const isAlphaTested = material.needAlphaTestingForMesh(mesh);

		look.frame = this._frame;
		look.castsNothing = material.fillMode !== Material.TriangleFillMode || material.disableDepthWrite || (!isAlphaTested && material.needAlphaBlendingForMesh(mesh));
		look.alphaTexture = isAlphaTested ? material.getAlphaTestTexture() : null;
		look.alphaCutOff = (material as Material & { alphaCutOff?: number }).alphaCutOff ?? defaultAlphaCutOff;

		return look;
	}

	/**
	 * Has the meshes that are drawn with the same triangles share the same group.
	 */
	private _setGroups(state: IShamashCasterState, groups: IShamashCasterGroup[]): void {
		const { mesh, groups: previous } = state;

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

		if (previous.length > 0 === state.groups.length > 0) {
			return;
		}

		this._meshesChanged = true;
		this._meshesCount += state.groups.length > 0 ? 1 : -1;

		if (state.groups.length > 0) {
			state.onWorldMatrixUpdatedObserver = mesh.onAfterWorldMatrixUpdateObservable.add(() => this._tell(state));
		} else {
			mesh.onAfterWorldMatrixUpdateObservable.remove(state.onWorldMatrixUpdatedObserver);
			state.onWorldMatrixUpdatedObserver = null;
			this._setActive(state, false);
		}
	}

	private _setActive(state: IShamashCasterState, isActive: boolean): void {
		if (isActive === (state.activeIndex !== -1)) {
			return;
		}

		if (isActive) {
			state.activeIndex = this._active.push(state) - 1;
			return;
		}

		const last = this._active.pop()!;
		if (last !== state) {
			this._active[state.activeIndex] = last;
			last.activeIndex = state.activeIndex;
		}
		state.activeIndex = -1;
	}

	/**
	 * Follows where a mesh is and how it is deformed.
	 */
	private _follow(state: IShamashCasterState): void {
		const { updateFlag } = this._getWorldMatrix(state.mesh);

		// The meshes that move and whose shadows may be seen are refined each frame. The others are looked at less often: they may have stopped.
		const isLookedAt = state.isDeformed && (this._frame + state.index) % (state.isStill ? restFramesCount : checkFramesCount) === 0;
		const isDeforming = isLookedAt && this._updateDeformation(state);
		const areInstancesMoving = !state.isStill && state.thinInstances !== null && this._updateThinInstances(state);

		if (isDeforming || areInstancesMoving || updateFlag !== state.updateFlag) {
			this._move(state, isDeforming);
		}

		if (!state.isStill) {
			if (this._frame - state.lastMoveFrame > settleFramesCount) {
				state.isStill = true;
				this._notify(state, state.spheres);
			} else {
				this._moving.push(state);
			}
		}

		this._setActive(state, !state.isStill || state.isDeformed);
	}

	/**
	 * Computes again where a mesh is, and has it drawn apart if it has moved.
	 */
	private _move(state: IShamashCasterState, isDeforming: boolean): void {
		const previousSpheres = state.isStill ? state.spheres.slice() : null;

		if (!this._place(state) && !isDeforming) {
			return;
		}

		state.lastMoveFrame = this._frame;

		if (previousSpheres) {
			this._notify(state, previousSpheres);

			if (this._frame > state.firstFrame + 1) {
				state.isStill = false;
				this._setActive(state, true);
			} else {
				this._notify(state, state.spheres);
			}
		}
	}

	/**
	 * Computes where a mesh is.
	 * @returns true if it isn't where it was.
	 */
	private _place(state: IShamashCasterState): boolean {
		const { mesh, thinInstances, pose, margin } = state;

		const world = this._getWorldMatrix(mesh);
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

			if (pose) {
				writeSphere(state, i, pose, pose.radius + margin);
			} else {
				writeSphere(state, i, center, radius);
			}
		}

		return moved;
	}

	/**
	 * Returns the world matrix of a mesh, once up to date. The scene has already computed the ones of most of them.
	 */
	private _getWorldMatrix(mesh: AbstractMesh): Matrix {
		return mesh._currentRenderId > this._firstRenderId ? mesh.worldMatrixFromCache : mesh.computeWorldMatrix();
	}

	/**
	 * Gathers what doesn't move, once all that has changed in the frame is known.
	 */
	private _gatherStill(): void {
		for (const state of this._stillChanges) {
			state.isStillChanged = false;

			if (state.isStill && state.groups.length > 0) {
				this._still.set(state);
			} else {
				this._still.delete(state);
			}
		}

		this._stillChanges.length = 0;
	}

	private _notifyIfStill(state: IShamashCasterState): void {
		if (state.isStill && state.groups.length > 0) {
			this._notify(state, state.spheres);
		}
	}

	/**
	 * Tells that something that doesn't move has changed where the given spheres are.
	 */
	private _notify(state: IShamashCasterState, spheres: Float32Array): void {
		if (!state.isStillChanged) {
			state.isStillChanged = true;
			this._stillChanges.push(state);
		}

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

function mix(fingerprint: number, value: number): number {
	return (Math.imul(fingerprint, 31) + (value | 0)) | 0;
}

function getGroupKey(group: IShamashCasterGroup): string {
	const positions = group.geometry.getVertexBuffer(VertexBuffer.PositionKind);
	return [positions?.uniqueId, group.start, group.count, group.isIndexed, group.alphaTexture?.uniqueId, group.alphaCutOff, group.deformedMesh?.uniqueId].join("/");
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
	if (!matrixData || instancesCount === 0) {
		return null;
	}

	return matrixData.length === instancesCount * 16 ? matrixData : matrixData.subarray(0, instancesCount * 16);
}

function hasTooManyInstances(mesh: AbstractMesh): boolean {
	return mesh.hasThinInstances && (mesh as Mesh)._thinInstanceDataStorage.instancesCount > maxThinInstancesCount;
}

/**
 * Returns the values of what deforms a mesh besides its skeleton: morph targets and baked vertex animations.
 */
function getDeformation(mesh: AbstractMesh, source: Mesh): Float32Array {
	const influences = source.morphTargetManager?.influences;
	const deformation = new Float32Array((influences?.length ?? 0) + 1);

	if (influences) {
		deformation.set(influences, 1);
	}

	deformation[0] = mesh.bakedVertexAnimationManager?.isEnabled ? mesh.bakedVertexAnimationManager.time : 0;

	return deformation;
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
 * Writes the sphere that surrounds a copy of a caster: the given one, relative to the mesh, once placed by the world matrix of the copy.
 */
function writeSphere({ worlds, spheres }: IShamashCaster, copy: number, { x, y, z }: { x: number; y: number; z: number }, radius: number): void {
	const at = copy * 12;
	const offset = copy * 4;

	for (let row = 0; row < 3; ++row) {
		const first = at + row * 4;
		spheres[offset + row] = worlds[first] * x + worlds[first + 1] * y + worlds[first + 2] * z + worlds[first + 3];
	}

	let scale = 0;
	for (let column = at; column < at + 3; ++column) {
		scale = Math.max(scale, worlds[column] ** 2 + worlds[column + 4] ** 2 + worlds[column + 8] ** 2);
	}

	spheres[offset + 3] = radius * Math.sqrt(scale);
}
