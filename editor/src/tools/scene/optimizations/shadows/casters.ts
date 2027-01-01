import {
	AbstractMesh,
	BaseTexture,
	BoundingInfo,
	Camera,
	Effect,
	Geometry,
	InstancedMesh,
	Material,
	Matrix,
	Mesh,
	MultiMaterial,
	Nullable,
	RenderTargetTexture,
	Scene,
	ShadowGenerator,
	SubMesh,
	VertexBuffer,
} from "babylonjs";

import { boundingVolumesVersion, extendEngine, trackBoundingInfo } from "../occlusion/engine";

import { copyValues, RecordedState } from "./state";

/**
 * Defines the number of values saved for the bounds of each caster: center then half size of its world bounding box.
 */
export const boundsStride = 6;

/**
 * Defines the number of groups whose shaders are asked again to the engine each frame, one after the other, in case they depend on something that is not known here.
 */
const checkedGroupsCount = 2;

/**
 * Defines the buffers of a geometry that can be read to draw a shadow map.
 */
const bufferKinds = [VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.UVKind, VertexBuffer.UV2Kind];

/**
 * Defines what is common to all that is drawn in a shadow map.
 */
export interface IShadowSettings {
	generator: ShadowGenerator;
	shadowMap: RenderTargetTexture;
	/**
	 * Defines whether casters can be drawn without the help of the engine.
	 */
	canDraw: boolean;
	/**
	 * Defines a number that changes each time the shaders that draw the casters can be different.
	 */
	shadersVersion: number;
}

/**
 * Defines a sub mesh drawn in a shadow map.
 */
export interface IShadowPart {
	subMesh: SubMesh;
	/**
	 * Defines all that the way it is drawn depends on.
	 */
	state: RecordedState;
	/**
	 * Defines whether it casts a shadow. When it is transparent, it is only the case if the light is configured for that.
	 */
	isDrawn: boolean;
	isTransparent: boolean;
	/**
	 * Defines which side of the triangles is not drawn.
	 */
	isCulled: boolean;
	isReversed: boolean;
	material: Nullable<Material>;
	opacityTexture: Nullable<BaseTexture>;
	/**
	 * Defines the shader made by the engine to draw it, null until it is compiled, and whether it is known to be the right one.
	 */
	effect: Nullable<Effect>;
	isEffectChecked: boolean;
}

/**
 * Defines casters that are drawn together: a mesh, or one of its levels of detail, and its instances.
 */
export interface IShadowGroup {
	index: number;
	mesh: Mesh;
	parts: IShadowPart[];
	/**
	 * Defines whether the mesh is a level of detail: it is then drawn at the place of the mesh it comes from.
	 */
	isLevelOfDetail: boolean;
	/**
	 * Defines whether the casters are drawn at once. Same rule as the engine, which draws a mesh that doesn't have any instance with another shader: depths could be
	 * different, even if it is only by their last bit.
	 */
	isInstanced: boolean;
	/**
	 * Defines whether the world matrices of the casters turn the triangles inside out.
	 */
	isMirrored: boolean;
	/**
	 * Defines whether only the engine knows how to draw it.
	 */
	isDrawnByEngine: boolean;
	/**
	 * Defines whether what is drawn can change without anything telling it: it is then considered as always changing.
	 */
	isVolatile: boolean;
	/**
	 * Defines the number of casters of the group, wherever they are.
	 */
	castersCount: number;
	/**
	 * Defines where its casters are in the slots of the layers. @see ShadowLayer
	 */
	firstSlot: number;
	slotsCount: number;
	/**
	 * Defines all that the buffers then the way it is drawn depend on, with the version in which they changed for the last time. @see ShadowCasters.version
	 */
	buffersState: RecordedState;
	buffersVersion: number;
	state: RecordedState;
	version: number;
	/**
	 * Defines what the mesh was deformed by the last time, matrices of its skeleton then influences of its morph targets, and the number of times it changed.
	 */
	bones: Nullable<Float32Array>;
	influences: Nullable<Float32Array>;
	posesCount: number;
}

/**
 * Defines a mesh and its instances. They follow each other in the list of casters.
 */
interface ICasterFamily {
	source: Mesh;
	firstCaster: number;
	castersCount: number;
	/**
	 * Defines the group of the mesh followed by the ones of its levels of detail.
	 */
	groups: IShadowGroup[];
	/**
	 * Defines the group of the instances that are mirrored compared to their source, which are drawn one by one and don't have levels of detail.
	 */
	mirroredGroup: Nullable<IShadowGroup>;
}

/**
 * Defines what is needed from the meshes and is private in the engine.
 */
interface IMeshInternals {
	_worldMatrix: Matrix;
	_currentRenderId: number;
	_boundingInfo: Nullable<BoundingInfo>;
	_internalAbstractMeshDataInfo: { _currentLOD: Map<Camera, [Nullable<AbstractMesh>, number]> };
	_internalMeshDataInfo?: { _onBeforeDrawObservable?: Nullable<{ hasObservers(): boolean }> };
	_instanceDataStorage?: { isFrozen?: boolean; manualUpdate?: boolean; overridenInstanceCount?: number };
	_thinInstanceDataStorage?: { instancesCount: number; matrixBuffer?: Nullable<Pick<VertexBuffer, "isUpdatable" | "getBuffer">> };
}

/**
 * Knows all that casts shadows in a shadow map: where it is, how it is drawn and when anything of it changes.
 */
export class ShadowCasters {
	/**
	 * Defines the number of casters then, for each of them: its mesh, the group that draws it (-1 when it is not drawn), its world matrix as read by the GPU, the
	 * version in which it moved for the last time and its bounds. @see boundsStride
	 */
	public count: number = 0;
	public meshes: AbstractMesh[] = [];
	public groupIndices: Int32Array = new Int32Array(0);
	public matrices: Float32Array = new Float32Array(0);
	public matrixVersions: Float64Array = new Float64Array(0);
	public bounds: Float64Array = new Float64Array(0);

	/**
	 * Defines the groups then the number of slots they need in each layer.
	 */
	public groups: IShadowGroup[] = [];
	public slotsCount: number = 0;

	/**
	 * Defines a number that changes each time anything does then its value the last time casters or groups were added, removed or moved in the lists.
	 */
	public version: number = 0;
	public layoutVersion: number = 0;

	private _scene: Scene;

	private _renderList: AbstractMesh[] = [];
	private _families: ICasterFamily[] = [];

	private _matrixFlags: Float64Array = new Float64Array(0);
	private _boundingInfos: Nullable<BoundingInfo>[] = [];
	private _boundingVolumesVersion: number = -1;

	private _normalBias: number = 0;
	private _shadersVersion: number = -1;
	private _checkedGroupIndex: number = 0;

	public constructor(scene: Scene) {
		this._scene = scene;

		// To be told when bounding boxes change without their mesh being moved.
		extendEngine();
	}

	/**
	 * Updates all that is known of the casters. What the engine knows of the current pass must be what it is when rendering the shadow map.
	 * @param renderList defines the list of the meshes that cast shadows.
	 * @param settings defines what is common to all of them.
	 * @param evaluationId defines the render id since which the world matrices that have been computed are known to be up to date.
	 */
	public update(renderList: readonly AbstractMesh[], settings: IShadowSettings, evaluationId: number): void {
		if (this._isListOutdated(renderList)) {
			this._createFamilies(renderList);
		}

		// The group of the instances that are mirrored is only created once there are some.
		if (!this._updateFamilies(settings, evaluationId)) {
			this._createFamilies(renderList);
			this._updateFamilies(settings, evaluationId);
		}

		const areShadersOutdated = this._shadersVersion !== settings.shadersVersion;
		this._shadersVersion = settings.shadersVersion;

		for (const group of this.groups) {
			if (group.castersCount > 0) {
				this._updateGroup(group, settings, areShadersOutdated);
			}
		}

		for (let i = Math.min(checkedGroupsCount, this.groups.length); i > 0; --i) {
			this._checkedGroupIndex = (this._checkedGroupIndex + 1) % this.groups.length;
			this.groups[this._checkedGroupIndex].parts.forEach((part) => (part.isEffectChecked = false));
		}

		for (const group of this.groups) {
			if (group.castersCount > 0 && !group.isDrawnByEngine) {
				this._updateEffects(group, settings.generator);
			}
		}
	}

	private _isListOutdated(renderList: readonly AbstractMesh[]): boolean {
		const known = this._renderList;
		if (known.length !== renderList.length) {
			return true;
		}

		for (let i = 0; i < known.length; ++i) {
			if (known[i] !== renderList[i]) {
				return true;
			}
		}

		for (const { source, groups } of this._families) {
			if (groups.length > 1 || source.getLODLevels().length > 0) {
				const levels = getLevels(source);
				if (levels.length !== groups.length || levels.some((mesh, index) => mesh !== groups[index].mesh)) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * Gathers the meshes of the given list with their instances and gives slots to their groups.
	 */
	private _createFamilies(renderList: readonly AbstractMesh[]): void {
		this.layoutVersion = ++this.version;
		this._renderList = renderList.slice();

		const casters = new Map<Mesh, Set<AbstractMesh>>();
		for (const mesh of renderList) {
			const source = ((mesh as InstancedMesh)?.sourceMesh ?? mesh) as Mesh;

			// Not everything in the list of meshes of a scene is a mesh with a geometry.
			if (typeof source?.getLODLevels === "function") {
				casters.set(source, (casters.get(source) ?? new Set()).add(mesh));
			}
		}

		const known = new Map(this._families.map((family) => [family.source, family]));

		this.meshes = [];
		this.groups = [];
		this.slotsCount = 0;

		this._families = Array.from(casters, ([source, set]) => {
			const firstCaster = this.meshes.length;
			set.forEach((mesh) => this.meshes.push(mesh));

			// With some room left, the slots of the other groups don't move each time an instance is created.
			const slotsCount = set.size > 1 ? Math.ceil(set.size / 8) * 8 : 1;
			const previous = known.get(source);

			const groups = getLevels(source).map((mesh) => {
				return this._addGroup(previous?.groups.find((group) => group.mesh === mesh) ?? createGroup(mesh, mesh !== source), slotsCount);
			});

			let mirroredGroup: Nullable<IShadowGroup> = null;
			if (this.meshes.some((mesh, index) => index >= firstCaster && isMirroredInstance(mesh, source))) {
				mirroredGroup = this._addGroup(previous?.mirroredGroup ?? createGroup(source, false), slotsCount);
			}

			return { source, firstCaster, castersCount: set.size, groups, mirroredGroup };
		});

		this.count = this.meshes.length;
		this.groupIndices = new Int32Array(this.count).fill(-1);
		this.matrices = new Float32Array(this.count * 16);
		this.matrixVersions = new Float64Array(this.count);
		this.bounds = new Float64Array(this.count * boundsStride);

		this._matrixFlags = new Float64Array(this.count).fill(NaN);
		this._boundingInfos = new Array(this.count).fill(null);
	}

	private _addGroup(group: IShadowGroup, slotsCount: number): IShadowGroup {
		group.index = this.groups.length;
		group.firstSlot = this.slotsCount;
		group.slotsCount = slotsCount;

		this.groups.push(group);
		this.slotsCount += slotsCount;

		return group;
	}

	/**
	 * Updates where the casters are and what draws them. Returns false when the group of a mirrored instance is missing.
	 */
	private _updateFamilies(settings: IShadowSettings, evaluationId: number): boolean {
		const { shadowMap, generator } = settings;

		const activeCamera = this._scene.activeCamera;
		const camera = shadowMap.cameraForLOD ?? shadowMap.activeCamera ?? activeCamera;
		const layerMask = shadowMap.forceLayerMaskCheck && activeCamera ? activeCamera.layerMask : null;

		const areBoundsOutdated = this._boundingVolumesVersion !== boundingVolumesVersion || this._normalBias !== generator.normalBias;
		this._boundingVolumesVersion = boundingVolumesVersion;
		this._normalBias = generator.normalBias;

		const { meshes, groupIndices, _boundingInfos } = this;

		for (const { source, firstCaster, castersCount, groups, mirroredGroup } of this._families) {
			const isSourceMirrored = source._getWorldMatrixDeterminant() < 0;

			for (const group of groups) {
				group.castersCount = 0;
				group.isInstanced = false;
				group.isMirrored = isSourceMirrored;
			}

			if (mirroredGroup) {
				mirroredGroup.castersCount = 0;
				mirroredGroup.isMirrored = !isSourceMirrored;
			}

			for (let i = firstCaster; i < firstCaster + castersCount; ++i) {
				const mesh = meshes[i];
				let group: Nullable<IShadowGroup> = null;

				if (mesh.isEnabled() && mesh.isVisible && mesh.subMeshes?.length && !mesh.isBlocked && (layerMask === null || (mesh.layerMask & layerMask) !== 0)) {
					const internals = mesh as unknown as IMeshInternals;

					// Shadows are drawn using the world matrix of the current frame, even for the meshes that are not active.
					if (internals._currentRenderId < evaluationId) {
						mesh.computeWorldMatrix();
					}

					if (this._updateMatrix(i, internals._worldMatrix) || areBoundsOutdated || _boundingInfos[i] !== internals._boundingInfo) {
						this._updateBounds(i, mesh);
					}

					if (isMirroredInstance(mesh, source)) {
						if (!mirroredGroup) {
							return false;
						}

						group = mirroredGroup;
					} else {
						group = groups.length > 1 ? getLevelGroup(groups, mesh, camera) : groups[0];

						if (group && mesh !== source) {
							group.isInstanced = true;
						}
					}
				}

				if (group) {
					++group.castersCount;
				}

				const groupIndex = group ? group.index : -1;
				if (groupIndices[i] !== groupIndex) {
					groupIndices[i] = groupIndex;
					++this.version;
				}
			}
		}

		return true;
	}

	/**
	 * Saves the world matrix of the given caster. Returns whether it has moved.
	 */
	private _updateMatrix(index: number, matrix: Matrix): boolean {
		if (this._matrixFlags[index] === matrix.updateFlag) {
			return false;
		}

		this._matrixFlags[index] = matrix.updateFlag;

		const { matrices } = this;
		const values = matrix.asArray();
		const offset = index * 16;

		// Matrices can be computed again without anything being moved.
		let hasMoved = false;
		for (let i = 0; i < 16; ++i) {
			const value = Math.fround(values[i]);
			if (matrices[offset + i] !== value) {
				matrices[offset + i] = value;
				hasMoved = true;
			}
		}

		if (hasMoved) {
			this.matrixVersions[index] = ++this.version;
		}

		return hasMoved;
	}

	private _updateBounds(index: number, mesh: AbstractMesh): void {
		const boundingInfo = mesh.getBoundingInfo();

		if (this._boundingInfos[index] !== boundingInfo) {
			this._boundingInfos[index] = boundingInfo;
			trackBoundingInfo(boundingInfo);
		}

		const { centerWorld, extendSizeWorld } = boundingInfo.boundingBox;

		// The levels of detail share the bounding box of their mesh but can go slightly out of it.
		const margin = isDrawnInsideBoundingBox(mesh) ? Math.max(extendSizeWorld.x, extendSizeWorld.y, extendSizeWorld.z) * 0.02 + this._normalBias : Infinity;

		const { bounds } = this;
		const offset = index * boundsStride;

		bounds[offset] = centerWorld.x;
		bounds[offset + 1] = centerWorld.y;
		bounds[offset + 2] = centerWorld.z;
		bounds[offset + 3] = extendSizeWorld.x + margin;
		bounds[offset + 4] = extendSizeWorld.y + margin;
		bounds[offset + 5] = extendSizeWorld.z + margin;

		++this.version;
	}

	/**
	 * Updates how the given group is drawn.
	 */
	private _updateGroup(group: IShadowGroup, settings: IShadowSettings, areShadersOutdated: boolean): void {
		const { mesh, state, buffersState } = group;
		const { generator, canDraw } = settings;
		const { geometry } = mesh;

		const subMeshes = mesh.subMeshes ?? [];
		if (group.parts.length !== subMeshes.length || group.parts.some((part, index) => part.subMesh !== subMeshes[index])) {
			group.parts = subMeshes.map(createPart);
		}

		buffersState.begin();
		for (const kind of bufferKinds) {
			buffersState.add(geometry?.getVertexBuffer(kind)?.getBuffer()?.uniqueId ?? -1);
		}
		buffersState.add(geometry?.getIndexBuffer()?.uniqueId ?? -1);

		const haveBuffersChanged = buffersState.end();

		group.isDrawnByEngine = !canDraw || !canDrawMesh(mesh);
		group.isVolatile = !geometry || isUpdatable(geometry, VertexBuffer.PositionKind) || (generator.normalBias !== 0 && isUpdatable(geometry, VertexBuffer.NormalKind));

		if (group.isLevelOfDetail && mesh.billboardMode) {
			group.isDrawnByEngine = group.isVolatile = true;
		}

		state.begin();
		state.add(group.isInstanced ? 1 : 0);
		state.add(group.isMirrored ? 1 : 0);
		state.add(mesh.isUnIndexed ? 1 : 0);
		state.add(mesh.nonUniformScaling ? 1 : 0);

		if (!this._recordPose(group)) {
			group.isVolatile = true;
		}

		let hasChanged = areShadersOutdated || haveBuffersChanged;

		for (const part of group.parts) {
			part.state.begin();
			recordPart(part, group, generator);

			if (part.state.end()) {
				hasChanged = true;
			}
		}

		// Only known now: the materials are what matters the most.
		state.add(group.isDrawnByEngine ? 1 : 0);

		if (state.end() || hasChanged) {
			group.version = ++this.version;
			group.parts.forEach((part) => (part.isEffectChecked = false));

			if (haveBuffersChanged) {
				group.buffersVersion = group.version;
			}

			// The mesh may not be drawn inside its bounding box anymore.
			for (let i = 0; i < this.count; ++i) {
				if (this.groupIndices[i] === group.index) {
					this._updateBounds(i, this.meshes[i]);
				}
			}
		}
	}

	/**
	 * Records what deforms the mesh of the given group. Returns false when there is no way to know whether it changes.
	 */
	private _recordPose(group: IShadowGroup): boolean {
		const { mesh, state } = group;
		const { skeleton, morphTargetManager } = mesh;

		if (mesh.bakedVertexAnimationManager) {
			return false;
		}

		if (mesh.hasThinInstances) {
			const { instancesCount, matrixBuffer } = (mesh as unknown as IMeshInternals)._thinInstanceDataStorage ?? {};
			if (!matrixBuffer || matrixBuffer.isUpdatable()) {
				return false;
			}

			state.add(matrixBuffer.getBuffer()?.uniqueId ?? -1);
			state.add(instancesCount ?? 0);
			state.add(mesh.forcedInstanceCount);
		}

		if (skeleton) {
			// The engine only does it for the meshes that are drawn on screen.
			(this._scene as any)._prepareSkeleton(mesh);

			const { copy, hasChanged } = copyValues(skeleton.getTransformMatrices(mesh), group.bones);
			group.bones = copy;
			group.posesCount += hasChanged ? 1 : 0;
		}

		if (morphTargetManager) {
			const { copy, hasChanged } = copyValues(morphTargetManager.influences, group.influences);
			group.influences = copy;
			group.posesCount += hasChanged ? 1 : 0;

			state.add(morphTargetManager.uniqueId);
			state.add(morphTargetManager.numInfluencers);
			state.add((morphTargetManager as any)._targetStoreTexture?.uniqueId ?? -1);
		}

		state.add(group.posesCount);

		return true;
	}

	/**
	 * Asks the engine for the shaders of the given group that are not known to be the right ones.
	 */
	private _updateEffects(group: IShadowGroup, generator: ShadowGenerator): void {
		for (const part of group.parts) {
			if (!part.isDrawn || part.isEffectChecked) {
				continue;
			}

			part.isEffectChecked = generator.isReady(part.subMesh, group.isInstanced, part.isTransparent);

			const effect = part.isEffectChecked ? part.subMesh.effect : null;
			if (part.effect !== effect) {
				part.effect = effect;
				group.version = ++this.version;
			}
		}
	}
}

function createPart(subMesh: SubMesh): IShadowPart {
	return {
		subMesh,
		state: new RecordedState(),
		isDrawn: false,
		isTransparent: false,
		isCulled: true,
		isReversed: false,
		material: null,
		opacityTexture: null,
		effect: null,
		isEffectChecked: false,
	};
}

function createGroup(mesh: Mesh, isLevelOfDetail: boolean): IShadowGroup {
	return {
		index: -1,
		mesh,
		parts: [],
		isLevelOfDetail,
		isInstanced: false,
		isMirrored: false,
		isDrawnByEngine: true,
		isVolatile: false,
		castersCount: 0,
		firstSlot: 0,
		slotsCount: 0,
		buffersState: new RecordedState(),
		buffersVersion: 0,
		state: new RecordedState(),
		version: 0,
		bones: null,
		influences: null,
		posesCount: 0,
	};
}

/**
 * Returns the meshes that can be drawn in place of the given one: itself then its levels of detail.
 */
function getLevels(source: Mesh): Mesh[] {
	return [source, ...source.getLODLevels().map((level) => level.mesh)].filter((mesh, index, meshes) => mesh && meshes.indexOf(mesh) === index) as Mesh[];
}

/**
 * Returns the group of the level of detail selected for the given caster. Returns null when nothing is drawn at this distance.
 */
function getLevelGroup(groups: IShadowGroup[], mesh: AbstractMesh, camera: Nullable<Camera>): Nullable<IShadowGroup> {
	if (!camera) {
		return groups[0];
	}

	// It is selected once per frame.
	const selected = (mesh as unknown as IMeshInternals)._internalAbstractMeshDataInfo._currentLOD.get(camera);
	const level = selected?.[1] === mesh.getScene().getFrameId() ? selected[0] : mesh.getLOD(camera);

	for (const group of groups) {
		if (group.mesh === level) {
			return group;
		}
	}

	return null;
}

/**
 * Returns whether the triangles of the given instance, and not the ones of its source, are turned inside out by its world matrix or the opposite. The engine doesn't
 * draw it with the other instances.
 */
function isMirroredInstance(mesh: AbstractMesh, source: Mesh): boolean {
	return mesh !== source && mesh._getWorldMatrixDeterminant() >= 0 !== source._getWorldMatrixDeterminant() >= 0;
}

/**
 * Returns whether the given mesh is drawn inside its bounding box. It is not the case of the meshes deformed on the GPU
 * (skeletons, morph targets, etc.) and of the ones which bounding box is not kept up to date.
 */
function isDrawnInsideBoundingBox(mesh: AbstractMesh): boolean {
	const source = (mesh as InstancedMesh).sourceMesh ?? mesh;
	if (source.skeleton || source.morphTargetManager || source.bakedVertexAnimationManager || source.hasThinInstances) {
		return false;
	}

	if (mesh.doNotSyncBoundingInfo || mesh.alwaysSelectAsActiveMesh) {
		return false;
	}

	const material = mesh.material;
	return !material?.shadowDepthWrapper && !(material as MultiMaterial | null)?.subMaterials?.some((subMaterial) => subMaterial?.shadowDepthWrapper);
}

/**
 * Returns whether the given mesh is drawn as it is: its triangles, at the places given by the world matrices.
 */
function canDrawMesh(mesh: Mesh): boolean {
	if (mesh.skeleton || mesh.morphTargetManager || mesh.bakedVertexAnimationManager || mesh.hasThinInstances) {
		return false;
	}

	const { _internalMeshDataInfo, _instanceDataStorage } = mesh as unknown as IMeshInternals;
	if (_internalMeshDataInfo?._onBeforeDrawObservable?.hasObservers()) {
		return false;
	}

	if (_instanceDataStorage?.isFrozen || _instanceDataStorage?.manualUpdate || _instanceDataStorage?.overridenInstanceCount) {
		return false;
	}

	// Some classes, typically the ones that draw lines, do it in their own way.
	const { _bind, _draw, _processRendering } = Mesh.prototype;
	if (mesh._bind !== _bind || mesh._draw !== _draw || mesh._processRendering !== _processRendering) {
		return false;
	}

	return !!mesh.geometry?.getVertexBuffer(VertexBuffer.PositionKind);
}

/**
 * Returns whether the content of a buffer can be changed. There is no way to know when it is.
 */
function isUpdatable(geometry: Geometry, kind: string): boolean {
	return !!geometry.getVertexBuffer(kind)?.isUpdatable() || !!(geometry as any)._indexBufferIsUpdatable;
}

function hasClipPlane(object: Scene | Material): boolean {
	return !!(object.clipPlane || object.clipPlane2 || object.clipPlane3 || object.clipPlane4 || object.clipPlane5 || object.clipPlane6);
}

/**
 * Updates the way the given part is drawn and records all that it depends on.
 */
function recordPart(part: IShadowPart, group: IShadowGroup, generator: ShadowGenerator): void {
	const { subMesh, state } = part;
	const { mesh } = group;

	const material = subMesh.getMaterial();
	part.material = material;
	part.opacityTexture = null;

	if (!material || subMesh.verticesCount === 0) {
		part.isDrawn = false;
		return;
	}

	part.isTransparent = material.needAlphaBlendingForMesh(mesh);
	part.isDrawn = !part.isTransparent || generator.transparencyShadow;

	if (!part.isDrawn) {
		return;
	}

	const fillMode = mesh.overrideRenderingFillMode ?? material.fillMode;
	const isTested = material.needAlphaTestingForMesh(mesh);

	if (fillMode !== Material.TriangleFillMode) {
		group.isDrawnByEngine = true;
	}

	if (material.shadowDepthWrapper || hasClipPlane(material)) {
		group.isDrawnByEngine = group.isVolatile = true;
	}

	// The lights always see the scene in the same left handed system.
	const isInverted = group.isMirrored !== mesh.getScene().useRightHandedSystem;
	const isClockwise = material._getEffectiveOrientation(mesh) === Material.ClockWiseSideOrientation;

	part.isCulled = generator.forceBackFacesOnly || material.backFaceCulling;
	part.isReversed = generator.forceBackFacesOnly || isClockwise !== isInverted;

	state.add(material.uniqueId);
	state.add(fillMode);
	state.add(subMesh.indexStart);
	state.add(subMesh.indexCount);
	state.add(subMesh.verticesStart);
	state.add(subMesh.verticesCount);
	state.add((part.isCulled ? 1 : 0) | (part.isReversed ? 2 : 0) | (material.cullBackFaces ? 4 : 0) | (part.isTransparent ? 8 : 0) | (isTested ? 16 : 0));

	if (part.isTransparent) {
		state.add(mesh.visibility * material.alpha);
	}

	if (part.isTransparent || isTested) {
		const texture = generator.useOpacityTextureForTransparentShadow ? ((material as any).opacityTexture as Nullable<BaseTexture>) : material.getAlphaTestTexture();
		if (!texture) {
			return;
		}

		// The content of the other textures can change: videos, views of the scene, etc.
		if (texture.getClassName() !== "Texture" || isUpdatable(mesh.geometry!, texture.coordinatesIndex === 1 ? VertexBuffer.UV2Kind : VertexBuffer.UVKind)) {
			group.isVolatile = true;
		}

		part.opacityTexture = texture;

		state.add(texture.uniqueId);
		state.add(texture.getInternalTexture()?.uniqueId ?? -1);
		state.add(texture.getTextureMatrix()?.updateFlag ?? -1);
		state.add(texture.coordinatesIndex);
		state.add(texture.getAlphaFromRGB ? 1 : 0);
		state.add((material as any).alphaCutOff ?? -1);
	}
}
