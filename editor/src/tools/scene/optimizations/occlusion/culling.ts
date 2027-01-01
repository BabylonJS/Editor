import {
	AbstractMesh,
	BoundingInfo,
	Camera,
	DataBuffer,
	Geometry,
	InstancedMesh,
	ISmartArrayLike,
	IVector2Like,
	Matrix,
	Mesh,
	Node,
	RenderTargetTexture,
	Scene,
	TmpVectors,
	VertexBuffer,
} from "babylonjs";

import { OcclusionBuffer } from "./buffer";
import { getCheckedPoints, getPixelPoints, getTemporalOffset } from "./points";
import { createOccluder, IOccluder } from "./occluder";
import { boundingVolumesVersion, extendEngine, stabilizeRenderingOrder, trackBoundingInfo } from "./engine";
import { canSceneHaveOccluders, getFacing, isHideableDrawnMesh, isHideableMesh, isOccluderMesh, isOccluderSubMesh } from "./visibility";

/**
 * Defines the minimum number of meshes in the frustum of the camera to look for the hidden ones.
 */
const minMeshesCount = 32;

/**
 * Defines the maximum width and height of the occlusion buffer, which has the size of the screen. On bigger screens, each of its pixels checks another pixel of
 * the screen each frame and meshes are hidden only once all of them have been checked: something visible through a gap of a single pixel is not missed.
 */
const maxBufferSize = 1920;

/**
 * Defines the maximum number of points to check in each pixel of the screen, one per frame, before hiding a mesh. The antialiasing doesn't have more of them. The
 * temporal anti-aliasing does: what can be seen between these ones is too thin to be noticed until the result is kept, which needs all of them.
 */
const maxPointsCount = 4;

/**
 * Defines the maximum number of occluders and triangles drawn in the occlusion buffer each frame, which takes less than 2 ms, then the part of it that can be used in
 * addition to look for new ones: they are tried one after the other.
 */
const maxOccluders = 256;
const maxTriangles = 12000;
const explorationRatio = 0.3;

/**
 * Defines the minimum part of the screen an occluder must cover to be worth being tried.
 */
const minCoverage = 1e-3;

/**
 * Defines the minimum score of an occluder to be drawn then how fast it changes. @see ICameraState.scores
 */
const minScore = 1;
const scoreRate = 0.2;

/**
 * Defines how many tiles can be covered in the occlusion buffer in the time needed to draw a triangle.
 */
const tilesPerTriangle = 3;

/**
 * Defines the number of frames after which a mesh is tried again as an occluder: when it was not useful then when it can't be used, which can only be because its
 * shaders are not ready yet.
 */
const retryLength = 64;
const unusableRetryLength = 8;

/**
 * Defines how many frames to wait before checking again if a visible mesh is hidden.
 */
const visibleCheckLength = 4;

/**
 * Defines the number of frames without any change of the point of view after which the result is kept as it is, instead of being computed again each frame, then
 * for how many frames: something else may have become possible to hide. What is hidden must have been hidden by the same occluders in all the last frames before
 * that: the temporal anti-aliasing checks another point of the pixels each frame, 16 in total (@see createTAARenderingPipeline). Occluders that moved recently are
 * not used: the result can't be kept when they move again. The result is kept longer and longer, until the maximum, as long as nothing moves.
 */
const stableLength = 64;
const recordedLength = 16;
const keptLength = 300;
const maxKeptLength = 4800;
const movingLength = 16;

/**
 * Defines the time, in milliseconds, that can be spent each frame creating the occluders that are needed for the first time.
 */
const creationTime = 1;

/**
 * Defines the time, in milliseconds, needed by the GPU to draw a triangle.
 */
const gpuTriangleTime = 4e-6;

/**
 * Defines the time, in milliseconds, the CPU has to wait each frame to consider that the GPU starts to slow down the scene then that nothing else does. It also waits
 * for the next refresh of the screen: up to 17 ms, the half of it on average.
 */
const minIdleTime = 8;
const maxIdleTime = 17;

/**
 * Defines how many frames are needed to know if looking for the hidden meshes is worth it, then how many frames to wait before trying again when it is not: longer
 * and longer, until the maximum while the point of view changes.
 */
const trialLength = 32;
const minPauseLength = 60;
const maxPauseLength = 240;

/**
 * Defines the change of the number of meshes in the frustum that makes the pauses as short as possible, as the camera probably sees something very different, then the
 * number of frames without any change of the point of view after which it is considered as still: the result is about to be kept, which costs almost nothing.
 */
const maxPauseChange = 0.25;
const minStillLength = 16;

/**
 * Defines the part of the meshes in the frustum of the camera from which selecting them before the engine is not worth it.
 */
const maxInFrustumRatio = 0.6;

/**
 * Defines what is known from the previous frames of a camera. Values are saved for each mesh, at its position in the list of meshes: when the list changes, some
 * of them are the ones of another mesh for a few frames, which has no impact on the result as they are only used to save time.
 */
interface ICameraState {
	frame: number;
	/**
	 * Defines the frame, among the ones of all the cameras, in which the camera was rendered for the last time: other ones can have been rendered since then.
	 */
	lastFrame: number;
	/**
	 * Defines what is only known once the scene is drawn, from the last time it was: the number of samples of what it is drawn in and whether the offset of the
	 * temporal anti-aliasing was the expected one. It changes before or after drawing the scene according to the other post-processes.
	 */
	samples: number;
	isOffsetKnown: boolean;
	/**
	 * Defines the expected offset of the image, in clip space, for the temporal anti-aliasing.
	 */
	offsetX: number;
	offsetY: number;
	/**
	 * Defines the number of pixels of the screen, on each axis, for a pixel of the occlusion buffer then the points checked by the GPU in each pixel of the screen.
	 */
	pixelSize: number;
	pixelPoints: IVector2Like[];
	/**
	 * Defines all the points to check in each pixel of the occlusion buffer, another one each frame, then the number of them needed to hide a mesh.
	 */
	points: IVector2Like[];
	minHiddenCount: number;
	/**
	 * Defines the number of successive frames, up to 255, in which each mesh was hidden.
	 */
	hiddenCounts: Uint8Array;
	/**
	 * Defines the last frame in which each mesh was in the frustum.
	 */
	checkedFrames: Int32Array;

	/**
	 * Defines the point of view of the previous frame then the number of successive frames in which it was the same.
	 */
	view: Float64Array;
	stillCount: number;
	/**
	 * Defines the number of successive frames in which the result was computed, then kept, for the same point of view and the same scene. Then for how many frames
	 * it can be kept.
	 */
	stableCount: number;
	keptLength: number;
	/**
	 * Defines the occluders at the origin of the result that is kept, at the position of their mesh in the list of meshes.
	 */
	occluders: Map<number, { mesh: AbstractMesh; parts: IOccluderPart[] }>;

	/**
	 * Defines the time saved thanks to each occluder divided by the time needed to draw it. 0 when it is not known or too low to be useful.
	 */
	scores: Float32Array;
	/**
	 * Defines the number of triangles that were drawn for each mesh.
	 */
	trianglesCounts: Int32Array;
	/**
	 * Defines the frame from which each mesh can be tried again as an occluder after having been useless.
	 */
	retryFrames: Int32Array;

	/**
	 * Defines the time, in milliseconds, saved each frame thanks to the hidden meshes, negative when looking for them costs more, then the number of frames to wait
	 * before relying on it.
	 */
	balance: number;
	trial: number;
	/**
	 * Defines the remaining number of frames of the current pause, its length, 0 when it was useful to stop it, then the number of meshes in the frustum when it started.
	 */
	pause: number;
	pauseLength: number;
	pauseMeshesCount: number;
	/**
	 * Defines the part of the meshes that were in the frustum of the camera.
	 */
	inFrustumRatio: number;
}

/**
 * Defines what is drawn in the occlusion buffer for a sub mesh.
 */
interface IOccluderPart {
	occluder: IOccluder;
	facing: number;
}

interface IOccluderCandidate {
	/**
	 * Defines the position of the mesh in the list of meshes.
	 */
	index: number;
	drawnMesh: Mesh;
	/**
	 * Defines whether the mesh was useful in the previous frame. If not, next values are only estimated.
	 */
	isKnown: boolean;
	score: number;
	triangles: number;
	squaredDistance: number;
}

/**
 * Defines the occluders created from the sub meshes of a geometry. They are valid as long as its buffers are the same.
 */
interface IGeometryOccluders {
	positions: VertexBuffer;
	indices: DataBuffer;
	occluders: { indexStart: number; indexCount: number; occluder: IOccluder | null }[];
}

/**
 * Defines what is needed from the nodes and is private in the engine.
 */
interface INodeInternals {
	_isDirty: boolean;
	/**
	 * Defines the version of the world matrix of the parent the last time the one of the node was computed.
	 */
	_parentUpdateId: number;
}

/**
 * Finds which meshes of a scene are visible before the engine evaluates them. @see enableOcclusionCulling
 */
export class OcclusionCulling {
	private _buffer: OcclusionBuffer = new OcclusionBuffer();
	private _states: WeakMap<Camera, ICameraState> = new WeakMap<Camera, ICameraState>();
	private _geometries: WeakMap<Geometry, IGeometryOccluders> = new WeakMap<Geometry, IGeometryOccluders>();
	private _areOccludersMissing: boolean = false;

	private _result: ISmartArrayLike<AbstractMesh> = { data: [], length: 0 };

	/**
	 * Number of frames. Each camera that is rendered counts for one: meshes can move between two of them.
	 */
	private _frame: number = 0;
	private _lastMovedFrame: number = 0;

	/**
	 * Values saved for each mesh, at its position in the list of meshes, to not have to read them from their objects each frame: for big scenes, reading the
	 * memory takes a lot more time than testing the meshes. They are updated when the mesh moves.
	 */
	private _meshes: AbstractMesh[] = [];
	private _areInstances: Uint8Array = new Uint8Array(0);
	private _boundingInfos: BoundingInfo[] = [];
	private _flags: Float64Array = new Float64Array(0);
	private _vertices: Float64Array = new Float64Array(0);
	private _spheres: Float32Array = new Float32Array(0);
	private _boxes: Float32Array = new Float32Array(0);
	private _movedFrames: Int32Array = new Int32Array(0);
	/**
	 * Bounding volumes of the last geometry known to be in the box of each mesh. @see _isInBox
	 */
	private _extends: (Geometry["extend"] | null | undefined)[] = [];
	private _boundsVersion: number = -1;

	/**
	 * Parents of the meshes, null being the first one, the position of the one of each mesh and the version of their world matrix, which is "NaN" when it is not up to
	 * date. The engine goes up to the root of the scene for each mesh, each frame, whereas a lot of them have the same parents.
	 */
	private _parents: (Node | null)[] = [null];
	private _parentIndices: Int32Array = new Int32Array(0);
	private _parentVersions: Float64Array = new Float64Array(0);
	private _areParentsOutdated: boolean = true;

	/**
	 * Position, in the list of meshes, of the ones that are in the frustum of the camera.
	 */
	private _inFrustum: Int32Array = new Int32Array(0);
	private _inFrustumCount: number = 0;

	/**
	 * Number of hidden meshes behind each occluder, at the position given by its identifier in the occlusion buffer, average time saved by hiding one of them and
	 * number of draws that are not needed anymore.
	 */
	private _meshesBehind: Int32Array = new Int32Array(maxOccluders);
	private _hiddenMeshTime: number = 0;
	private _hiddenDrawsCount: number = 0;
	private _coverages: Float64Array = new Float64Array(maxOccluders);

	/**
	 * Values saved, in each frame, for the meshes drawn by the engine: whether they can be hidden then their position in "_result".
	 */
	private _drawnHideable: Map<Mesh, boolean> = new Map<Mesh, boolean>();
	private _drawnPositions: Map<Mesh, number> = new Map<Mesh, number>();

	/**
	 * Average times, in milliseconds. What is worth doing depends on the machine, the materials, the number of instances, etc.
	 * - time spent by the engine to evaluate a mesh
	 * - time spent by the engine to draw something: a mesh or all the instances of a mesh
	 * - time needed to draw a triangle in the occlusion buffer
	 * - time during which the CPU has nothing to do: it waits for the GPU or for the screen
	 */
	private _meshTime: number = 0;
	private _drawTime: number = 0;
	private _triangleTime: number = 1.5e-4;
	private _idleTime: number = 0;

	/**
	 * Number of draws there would be without hiding anything.
	 */
	private _drawsCount: number = 0;

	private _evaluationStartTime: number = 0;
	private _evaluatedCount: number = 0;
	private _isRendering: boolean = false;

	/**
	 * Constructor.
	 * @param _scene defines the reference to the scene to find its visible meshes.
	 */
	public constructor(private _scene: Scene) {
		extendEngine();
		stabilizeRenderingOrder(_scene);
		this._observeRendering();
	}

	/**
	 * Returns the meshes the engine has to evaluate for the active camera among the given ones. Their order doesn't change.
	 * @param candidates defines the meshes that would be evaluated by the engine.
	 */
	public getVisibleMeshes(candidates: ISmartArrayLike<AbstractMesh>): ISmartArrayLike<AbstractMesh> {
		this._hiddenDrawsCount = 0;

		const result = this._selectVisibleMeshes(candidates);

		this._evaluatedCount = result.length;
		this._evaluationStartTime = performance.now();

		return result;
	}

	private _selectVisibleMeshes(candidates: ISmartArrayLike<AbstractMesh>): ISmartArrayLike<AbstractMesh> {
		const scene = this._scene;
		const camera = scene.activeCamera;

		// The active meshes are also evaluated once, before rendering anything, when they are about to be frozen: they must contain all the meshes.
		if (!this._isRendering || !camera || scene.skipFrustumClipping || candidates.data !== scene.meshes) {
			return candidates;
		}

		const state = this._getState(camera, candidates.length);
		++state.frame;
		++this._frame;

		this._updateView(camera, state);

		// The result is about to be kept, which costs almost nothing: it is worth trying again now, except when it was useless several times in a row.
		if (state.stillCount === minStillLength && state.pauseLength < maxPauseLength) {
			state.pause = 0;
			state.trial = trialLength;
		}

		// Nothing to hide and almost all the meshes are in the frustum: there is nothing to save, until it changes.
		const canHide = --state.pause < 0 && this._isCameraSupported(camera);
		if (!canHide && state.inFrustumRatio > maxInFrustumRatio && state.frame % minPauseLength !== 0) {
			state.stableCount = 0;
			state.occluders.clear();
			return candidates;
		}

		let startTime = performance.now();

		this._selectMeshesInFrustum(candidates);
		state.inFrustumRatio = this._inFrustumCount / Math.max(1, candidates.length);

		if (state.pause > 0 && Math.abs(this._inFrustumCount - state.pauseMeshesCount) > state.pauseMeshesCount * maxPauseChange) {
			state.pause = Math.max(0, state.pause + minPauseLength - state.pauseLength);
		}

		// It is only worth it for itself when a lot of meshes are out of the frustum.
		if (state.inFrustumRatio <= maxInFrustumRatio) {
			startTime = performance.now();
		}

		const isCulled = canHide && this._inFrustumCount >= minMeshesCount;

		if (isCulled && state.stillCount > 1 && this._canBeKept(camera, state)) {
			++state.stableCount;
		} else {
			state.stableCount = isCulled ? 1 : 0;
			state.occluders.clear();
		}

		// What it costs is completely different from now on.
		if (state.stableCount === stableLength + 1) {
			state.trial = trialLength;
		}

		const isKept = state.stableCount > stableLength;
		const occluders = isCulled && !isKept ? this._drawOccluders(camera, state) : [];

		const savedTime = this._fillResult(camera, state, isCulled, isKept);
		this._updateScores(state, occluders);

		if (isCulled) {
			this._updateBalance(state, savedTime, performance.now() - startTime);
		}

		state.lastFrame = this._frame;

		return this._result;
	}

	private _observeRendering(): void {
		const scene = this._scene;

		scene.onBeforeCameraRenderObservable.add(() => {
			this._isRendering = true;
		});

		scene.onAfterCameraRenderObservable.add(() => {
			this._isRendering = false;
		});

		// Updated once the visible meshes are known.
		scene.onBeforeActiveMeshesEvaluationObservable.add(() => {
			this._evaluationStartTime = performance.now();
		});

		// Called before the other observers: what they do must not be measured.
		const onAfterEvaluation = (): void => {
			if (this._evaluatedCount >= minMeshesCount) {
				this._meshTime = getAverage(this._meshTime, (performance.now() - this._evaluationStartTime) / this._evaluatedCount);
			}
		};

		scene.onAfterActiveMeshesEvaluationObservable.add(onAfterEvaluation, undefined, true);

		const drawCalls = scene.getEngine()._drawCalls;
		let startTime = 0;
		let startCount = 0;

		scene.onBeforeDrawPhaseObservable.add(() => {
			this._saveDrawing();

			startCount = drawCalls.current;
			startTime = performance.now();
		});

		const onAfterDraw = (): void => {
			const count = drawCalls.current - startCount;
			if (count > 0) {
				this._drawTime = getAverage(this._drawTime, (performance.now() - startTime) / count);
				this._drawsCount = count + this._hiddenDrawsCount;
			}
		};

		scene.onAfterDrawPhaseObservable.add(onAfterDraw, undefined, true);

		const engine = scene.getEngine();
		let frameStartTime = 0;

		const beginObserver = engine.onBeginFrameObservable.add(() => {
			frameStartTime = performance.now();
		});

		const endObserver = engine.onEndFrameObservable.add(() => {
			this._idleTime = getAverage(this._idleTime, Math.max(0, engine.getDeltaTime() - (performance.now() - frameStartTime)));
		});

		scene.onDisposeObservable.addOnce(() => {
			engine.onBeginFrameObservable.remove(beginObserver);
			engine.onEndFrameObservable.remove(endObserver);
		});
	}

	/**
	 * Saves what is only known once what the scene is drawn in, the canvas or a texture that depends on the post-processes, is bound.
	 */
	private _saveDrawing(): void {
		const engine = this._scene.getEngine();
		const camera = this._scene.activeCamera;
		const state = camera && this._states.get(camera);

		if (state) {
			const offset = getTemporalOffset(camera);
			state.isOffsetKnown = (offset?.x ?? 0) === state.offsetX && (offset?.y ?? 0) === state.offsetY;
			state.samples = engine._currentRenderTarget ? engine._currentRenderTarget.samples : engine.getCreationOptions().antialias ? 4 : 1;
		}
	}

	private _getState(camera: Camera, count: number): ICameraState {
		let state = this._states.get(camera);
		if (!state || state.hiddenCounts.length < count) {
			const size = Math.ceil(count * 1.5);
			state = {
				frame: 0,
				lastFrame: -1,
				samples: 1,
				isOffsetKnown: false,
				offsetX: 0,
				offsetY: 0,
				pixelSize: 0,
				pixelPoints: [],
				points: [],
				minHiddenCount: 0,
				hiddenCounts: new Uint8Array(size),
				checkedFrames: new Int32Array(size),
				view: new Float64Array(22),
				stillCount: 0,
				stableCount: 0,
				keptLength,
				occluders: new Map<number, { mesh: AbstractMesh; parts: IOccluderPart[] }>(),
				scores: new Float32Array(size),
				trianglesCounts: new Int32Array(size),
				retryFrames: new Int32Array(size),
				balance: 0,
				trial: trialLength,
				pause: 0,
				pauseLength: 0,
				pauseMeshesCount: 0,
				inFrustumRatio: 0,
			};
			this._states.set(camera, state);
		}

		return state;
	}

	/**
	 * Returns whether what is hidden can be computed for the given camera: its depth must be the distance along its forward axis, which is the case of the
	 * perspectives but not of the orthographic, the right-handed or the tilted projections.
	 */
	private _isCameraSupported(camera: Camera): boolean {
		const projection = camera.getProjectionMatrix().m;
		if (projection[3] !== 0 || projection[7] !== 0 || projection[11] !== 1 || projection[15] !== 0) {
			return false;
		}

		if (camera.isRigCamera || camera.cameraRigMode !== Camera.RIG_MODE_NONE || this._scene.floatingOriginMode) {
			return false;
		}

		return canSceneHaveOccluders(this._scene) && !this._areActiveMeshesSeenFromElsewhere(camera);
	}

	/**
	 * Render targets that don't have a list of meshes to draw use the active meshes of the camera.
	 */
	private _areActiveMeshesSeenFromElsewhere(camera: Camera): boolean {
		const usesActiveMeshes = this._scene.textures.some((texture) => {
			const renderTarget = texture as RenderTargetTexture;
			return texture.isRenderTarget && renderTarget.renderList === null && (texture.isCube || (renderTarget.activeCamera ?? camera) !== camera);
		});

		return (
			usesActiveMeshes ||
			this._scene.lights.some((light) => {
				const generators = light.getShadowGenerators();
				return generators && Array.from(generators.values()).some((generator) => generator.getShadowMap()?.renderList === null);
			})
		);
	}

	/**
	 * Computes the world matrix of the given meshes, as done by the engine, and saves in "_inFrustum" the position of the ones that can be on screen.
	 */
	private _selectMeshesInFrustum(candidates: ISmartArrayLike<AbstractMesh>): void {
		const { data, length } = candidates;

		if (this._flags.length < length) {
			const size = Math.ceil(length * 1.5);
			this._meshes = [];
			this._areInstances = new Uint8Array(size);
			this._flags = new Float64Array(size);
			this._vertices = new Float64Array(size);
			this._spheres = new Float32Array(size * 4);
			this._boxes = new Float32Array(size * 12);
			this._movedFrames = new Int32Array(size);
			this._parentIndices = new Int32Array(size);
			this._inFrustum = new Int32Array(size);
		}

		this._updateParents(candidates);

		const haveBoundsChanged = this._boundsVersion !== boundingVolumesVersion;
		this._boundsVersion = boundingVolumesVersion;

		const renderId = this._scene.getRenderId();
		const planes = this._scene.frustumPlanes.flatMap((plane) => [plane.normal.x, plane.normal.y, plane.normal.z, plane.d]);
		const meshes = this._meshes;
		const areInstances = this._areInstances;
		const boundingInfos = this._boundingInfos;
		const flags = this._flags;
		const spheres = this._spheres;
		const inFrustum = this._inFrustum;

		let count = 0;
		let skippedVertices = 0;

		for (let i = 0; i < length; ++i) {
			const mesh = data[i];

			if (meshes[i] !== mesh) {
				meshes[i] = mesh;
				areInstances[i] = mesh.isAnInstance ? 1 : 0;
				flags[i] = -1;
				this._vertices[i] = mesh.getTotalVertices();
				this._boxes.fill(NaN, i * 12, i * 12 + 12);
			}

			if (!areInstances[i]) {
				// The engine does it for all the meshes it evaluates: it resets their list of visible instances.
				mesh._preActivate();

				// Levels of detail are evaluated with the mesh they belong to.
				if (mesh.isBlocked) {
					continue;
				}
			}

			if (!mesh.isEnabled()) {
				skippedVertices += this._vertices[i];
				continue;
			}

			this._computeWorldMatrix(mesh, i, renderId);

			const world = mesh.worldMatrixFromCache;
			if (world.updateFlag !== flags[i] || haveBoundsChanged || (mesh as any)._boundingInfo !== boundingInfos[i]) {
				flags[i] = world.updateFlag;

				// World matrices can be computed again without any change, typically when the transforms are set each frame by the physics engine.
				if (this._saveMesh(mesh, i, world)) {
					this._movedFrames[i] = this._lastMovedFrame = this._frame;
				}
			}

			const x = spheres[i * 4];
			const y = spheres[i * 4 + 1];
			const z = spheres[i * 4 + 2];
			const radius = spheres[i * 4 + 3];

			let isInside = true;
			for (let j = 0; j < planes.length && isInside; j += 4) {
				isInside = x * planes[j] + y * planes[j + 1] + z * planes[j + 2] + planes[j + 3] > -radius;
			}

			if (isInside || mesh.alwaysSelectAsActiveMesh || mesh.actionManager) {
				inFrustum[count++] = i;
			} else {
				skippedVertices += this._vertices[i];
			}
		}

		meshes.length = boundingInfos.length = this._extends.length = length;
		this._inFrustumCount = count;

		// Only for statistics: the engine counts the vertices of all the meshes.
		this._scene.totalVerticesPerfCounter.addCount(skippedVertices, false);
	}

	/**
	 * Finds the parents of the given meshes, when some of them have changed, and whether their world matrix is up to date.
	 */
	private _updateParents({ data, length }: ISmartArrayLike<AbstractMesh>): void {
		if (this._areParentsOutdated) {
			this._areParentsOutdated = false;
			this._parents = [null];

			const indices = new Map<Node | null, number>([[null, 0]]);
			for (let i = 0; i < length; ++i) {
				const parent = data[i].parent;

				let index = indices.get(parent);
				if (index === undefined) {
					index = this._parents.push(parent) - 1;
					indices.set(parent, index);
				}

				this._parentIndices[i] = index;
			}

			this._parentVersions = new Float64Array(this._parents.length);
		}

		for (let i = 1; i < this._parents.length; ++i) {
			const parent = this._parents[i]!;
			this._parentVersions[i] = (parent as unknown as INodeInternals)._isDirty || !parent.isSynchronized() ? NaN : parent._childUpdateId;
		}
	}

	/**
	 * Same as the "computeWorldMatrix" method of the engine, except that the parents have already been checked.
	 */
	private _computeWorldMatrix(mesh: AbstractMesh, index: number, renderId: number): void {
		const { _isDirty, _parentUpdateId } = mesh as unknown as INodeInternals;
		const parentIndex = this._parentIndices[index];

		if (mesh.parent !== this._parents[parentIndex]) {
			this._areParentsOutdated = true;
			mesh.computeWorldMatrix();
			return;
		}

		if (mesh.isWorldMatrixFrozen && !_isDirty) {
			return;
		}

		if (!_isDirty && (parentIndex === 0 || _parentUpdateId === this._parentVersions[parentIndex]) && mesh._isSynchronized()) {
			mesh._currentRenderId = renderId;
		} else {
			mesh.computeWorldMatrix();
		}
	}

	/**
	 * Saves the bounding volumes of the given mesh.
	 * @returns whether its bounding box is not at the same place than before.
	 */
	private _saveMesh(mesh: AbstractMesh, index: number, world: Matrix): boolean {
		const boundingInfo = mesh.getBoundingInfo();
		if (this._boundingInfos[index] !== boundingInfo) {
			this._boundingInfos[index] = boundingInfo;
			trackBoundingInfo(boundingInfo);
		}

		const { boundingSphere, boundingBox } = boundingInfo;

		const center = boundingSphere.centerWorld;
		const sphere = index * 4;
		this._spheres[sphere] = center.x;
		this._spheres[sphere + 1] = center.y;
		this._spheres[sphere + 2] = center.z;
		// Slightly bigger: values are saved with less precision.
		this._spheres[sphere + 3] = boundingSphere.radiusWorld * 1.0001 + (Math.abs(center.x) + Math.abs(center.y) + Math.abs(center.z)) * 1e-6 + 1e-3;

		this._vertices[index] = mesh.getTotalVertices();

		// What is drawn can go out of the bounding box of the mesh, typically when it is one of its levels of detail.
		const minimum = TmpVectors.Vector3[0].copyFrom(boundingBox.minimum);
		const maximum = TmpVectors.Vector3[1].copyFrom(boundingBox.maximum);

		const source = ((mesh as InstancedMesh).sourceMesh ?? mesh) as Mesh;
		const levels = source.getLODLevels?.() ?? [];

		for (let i = -1; i < levels.length; ++i) {
			const extend = (i < 0 ? source : levels[i].mesh)?.geometry?.extend;
			if (extend) {
				minimum.minimizeInPlace(extend.minimum);
				maximum.maximizeInPlace(extend.maximum);
			}
		}

		this._extends[index] = levels.length ? null : source.geometry?.extend;

		// Center of the box and its 3 half axes.
		const m = world.m;
		const local = minimum.addToRef(maximum, TmpVectors.Vector3[2]).scaleInPlace(0.5);
		const size = maximum.subtractToRef(minimum, TmpVectors.Vector3[3]).scaleInPlace(0.5);

		let hasMoved = false;
		for (let axis = 0; axis < 3; ++axis) {
			for (let i = 0; i < 4; ++i) {
				const value = Math.fround(
					i === 0
						? local.x * m[axis] + local.y * m[axis + 4] + local.z * m[axis + 8] + m[axis + 12]
						: (i === 1 ? size.x : i === 2 ? size.y : size.z) * m[axis + i * 4 - 4]
				);

				const position = index * 12 + i * 3 + axis;
				hasMoved ||= this._boxes[position] !== value;
				this._boxes[position] = value;
			}
		}

		return hasMoved;
	}

	/**
	 * Saves the point of view of the given camera and counts the number of successive frames in which it is the same.
	 */
	private _updateView(camera: Camera, state: ICameraState): void {
		const engine = this._scene.getEngine();
		const width = Math.max(1, engine.getRenderWidth() * camera.viewport.width);
		const height = Math.max(1, engine.getRenderHeight() * camera.viewport.height);

		const projection = camera.getProjectionMatrix().m;
		const values = [...camera.getViewMatrix().m, width, height, projection[0], projection[5]];
		const pixelPoints = getPixelPoints(camera, state.samples, state.isOffsetKnown);

		const offset = getTemporalOffset(camera);
		state.offsetX = offset?.x ?? 0;
		state.offsetY = offset?.y ?? 0;

		// The temporal anti-aliasing can move the projection by less than a pixel each frame.
		const isStill =
			pixelPoints === state.pixelPoints &&
			values.every((value, index) => value === state.view[index]) &&
			Math.abs(projection[8] - state.view[20]) < 3 / width &&
			Math.abs(projection[9] - state.view[21]) < 3 / height;

		if (isStill) {
			++state.stillCount;
			return;
		}

		const pixelSize = Math.ceil(Math.max(width, height) / maxBufferSize);
		if (state.pixelSize !== pixelSize || state.pixelPoints !== pixelPoints) {
			state.pixelSize = pixelSize;
			state.pixelPoints = pixelPoints;
			state.points = getCheckedPoints(pixelSize, pixelPoints);
			state.minHiddenCount = pixelSize * pixelSize * Math.min(maxPointsCount, pixelPoints.length);
			state.hiddenCounts.fill(0);
		}

		state.stillCount = 1;
		state.keptLength = keptLength;
		state.pause = Math.min(state.pause, maxPauseLength);
		state.pauseLength = Math.min(state.pauseLength, maxPauseLength);
		state.view.set(values);
		state.view[20] = projection[8];
		state.view[21] = projection[9];
	}

	/**
	 * Returns whether the result of the previous frames, for the same point of view, is still valid.
	 */
	private _canBeKept(camera: Camera, state: ICameraState): boolean {
		const isComplete = state.stableCount >= stableLength;
		if (isComplete && state.occluders.size === 0) {
			return false;
		}

		if (state.stableCount >= stableLength + state.keptLength) {
			const hasMoved = this._frame - this._lastMovedFrame < state.stableCount;
			state.keptLength = hasMoved ? keptLength : Math.min(state.keptLength * 2, maxKeptLength);
			state.trial = trialLength;
			return false;
		}

		return this._areOccludersUnchanged(camera, state);
	}

	/**
	 * Returns whether the occluders at the origin of the result are exactly the same. If not, it has to be computed again.
	 */
	private _areOccludersUnchanged(camera: Camera, state: ICameraState): boolean {
		for (const [index, { mesh, parts }] of state.occluders) {
			if (this._meshes[index] !== mesh || this._movedFrames[index] > state.lastFrame) {
				return false;
			}

			const drawnMesh = this._getOccluderMesh(mesh, camera);
			const newParts = drawnMesh && this._getOccluderParts(mesh, drawnMesh, 0);

			if (newParts?.length !== parts.length || parts.some((part, i) => part.occluder !== newParts[i].occluder || part.facing !== newParts[i].facing)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Draws the meshes that are the most likely to hide other ones: they are visible and cover a lot of pixels for a few triangles.
	 * @returns the meshes that have been drawn. Their position in the array is their identifier in the occlusion buffer.
	 */
	private _drawOccluders(camera: Camera, state: ICameraState): IOccluderCandidate[] {
		const width = state.view[16];
		const height = state.view[17];
		const { x, y } = state.points[state.frame % state.points.length];

		// When the image is about to be moved, the checked point is on the other side.
		const offsetX = state.isOffsetKnown ? (state.offsetX * width) / 2 : 0;
		const offsetY = state.isOffsetKnown ? (state.offsetY * height) / 2 : 0;

		this._buffer.clear(this._scene.getTransformMatrix(), camera.minZ, width, height, state.pixelSize, { x: x - offsetX, y: y - offsetY });

		// Do not spend more than the half of the time that could be saved.
		const maximum = Math.min(maxTriangles, (this._getSavableTime() * 0.5) / this._triangleTime);

		// The occluders drawn just before keeping the result must not change for it to be valid: they are saved to be checked each frame. New ones are not tried
		// anymore: what is behind them would not have been hidden long enough.
		const isRecorded = state.stableCount > stableLength - visibleCheckLength - Math.max(recordedLength, state.minHiddenCount);

		let count = 0;
		let total = 0;
		let newTotal = 0;

		const candidates = this._getOccluderCandidates(camera, state, isRecorded).filter(({ isKnown, triangles }) => {
			if (isKnown) {
				const isAccepted = total + triangles <= maximum;
				total += isAccepted ? triangles : 0;
				return isAccepted;
			}

			const isAccepted = total + newTotal + triangles <= maximum * (1 + explorationRatio) && (!newTotal || newTotal + triangles <= maximum * explorationRatio);
			newTotal += isAccepted ? triangles : 0;
			return isAccepted;
		});

		// The closest ones first: what is behind them is skipped faster.
		candidates.length = Math.min(candidates.length, maxOccluders);
		candidates.sort((a, b) => a.squaredDistance - b.squaredDistance);

		const startTime = performance.now();

		this._areOccludersMissing = false;
		total = 0;

		const occluders = candidates.filter((candidate) => {
			const mesh = this._meshes[candidate.index];
			const parts = this._getOccluderParts(mesh, candidate.drawnMesh, startTime + creationTime);
			if (!parts) {
				return false;
			}

			if (isRecorded) {
				state.occluders.set(candidate.index, { mesh, parts });
			}

			candidate.triangles = parts.reduce((triangles, part) => triangles + this._buffer.draw(part.occluder, mesh.getWorldMatrix(), part.facing, count), 0);
			total += candidate.triangles;
			++count;

			return true;
		});

		if (total > 500) {
			const time = (performance.now() - startTime) / (total + this._buffer.tilesCount / tilesPerTriangle);
			this._triangleTime += (time - this._triangleTime) * 0.05;
		}

		return occluders;
	}

	/**
	 * Returns the time that could be saved, in milliseconds, if the whole screen was covered: suppose that it would hide the half of the meshes and that the CPU would
	 * not have to wait for the GPU anymore.
	 */
	private _getSavableTime(): number {
		return (this._inFrustumCount * this._meshTime + this._drawsCount * this._drawTime) * 0.5 + this._idleTime * this._getGpuRatio();
	}

	/**
	 * Returns how much the GPU slows down the scene, from 0 to 1.
	 */
	private _getGpuRatio(): number {
		return Math.min(1, Math.max(0, this._idleTime - minIdleTime) / (maxIdleTime - minIdleTime));
	}

	/**
	 * Remembers which occluders are useful, the first ones to draw in the next frame, according to what they cover then to what they really hide.
	 */
	private _updateScores(state: ICameraState, occluders: IOccluderCandidate[]): void {
		if (!occluders.length) {
			return;
		}

		this._coverages.fill(0);
		this._buffer.getCoverages(this._coverages);

		// What is behind a new occluder is not hidden immediately: start from a score that is too low only once it should be the case.
		const initialScore = minScore / Math.pow(1 - scoreRate, state.minHiddenCount + visibleCheckLength + 2);

		occluders.forEach(({ index, isKnown, triangles }, i) => {
			const coverage = this._coverages[i];
			const drawTime = this._getDrawTime(state, triangles, coverage);

			let score = 0;
			if (coverage >= minCoverage && isKnown) {
				score = state.scores[index] + ((this._meshesBehind[i] * this._hiddenMeshTime) / drawTime - state.scores[index]) * scoreRate;
			} else if (coverage >= minCoverage && coverage * this._getSavableTime() >= drawTime * minScore) {
				score = initialScore;
			}

			if (score >= minScore) {
				state.scores[index] = score;
				state.trianglesCounts[index] = triangles;
			} else {
				this._retryLater(state, index, retryLength);
			}
		});
	}

	/**
	 * Returns the time needed, in milliseconds, to draw the given number of triangles covering the given part of the screen.
	 */
	private _getDrawTime(state: ICameraState, triangles: number, coverage: number): number {
		return (triangles + (coverage * this._buffer.tilesCount) / tilesPerTriangle) * this._triangleTime * this._getCostRatio(state);
	}

	/**
	 * Returns the part of the time spent by the CPU that slows down the scene: what is done while it would be waiting for the GPU is almost free.
	 */
	private _getCostRatio(state: ICameraState): number {
		// Once the point of view is still, the result is computed for a few frames then kept most of the time.
		const framesRatio = state.stillCount > minStillLength && state.stableCount <= stableLength ? stableLength / (stableLength + keptLength) : 1;
		return (1 - this._getGpuRatio() * 0.75) * framesRatio;
	}

	/**
	 * Meshes are not tried again all in the same frame.
	 */
	private _retryLater(state: ICameraState, index: number, length: number): void {
		state.scores[index] = 0;
		state.retryFrames[index] = state.frame + length + (index % length);
	}

	/**
	 * Returns the meshes that can hide other ones from the best to the worst: first the ones that were useful then the ones that can be.
	 */
	private _getOccluderCandidates(camera: Camera, state: ICameraState, isRecorded: boolean): IOccluderCandidate[] {
		const candidates: IOccluderCandidate[] = [];
		const savableTime = this._getSavableTime();

		for (let i = 0; i < this._inFrustumCount; ++i) {
			const index = this._inFrustum[i];
			if (state.hiddenCounts[index] >= state.minHiddenCount) {
				continue;
			}

			const isKnown = state.scores[index] > 0;
			if (!isKnown && (isRecorded || state.frame < state.retryFrames[index])) {
				continue;
			}

			if (isRecorded && this._frame - this._movedFrames[index] < movingLength) {
				continue;
			}

			const squaredDistance = this._getSquaredDistance(camera, index);
			const coverage = isKnown ? 1 : this._estimateCoverage(camera, index, squaredDistance);
			const drawnMesh = coverage >= minCoverage ? this._getOccluderMesh(this._meshes[index], camera) : null;

			// Usually, half of the triangles are not facing the camera.
			const triangles = isKnown ? state.trianglesCounts[index] : (drawnMesh?.getTotalIndices() ?? 0) / 6;
			const score = isKnown ? state.scores[index] : (coverage * savableTime) / this._getDrawTime(state, triangles, coverage);

			if (drawnMesh && score >= minScore && triangles < maxTriangles) {
				candidates.push({ index, drawnMesh, isKnown, score, triangles, squaredDistance });
			} else {
				this._retryLater(state, index, coverage >= minCoverage && !drawnMesh ? unusableRetryLength : retryLength);
			}
		}

		return candidates.sort((a, b) => (a.isKnown === b.isKnown ? b.score - a.score : a.isKnown ? -1 : 1));
	}

	/**
	 * Returns the size, on the given axis of the world, of the half of the box of the given mesh.
	 */
	private _getBoxSize(index: number, axis: number): number {
		const box = index * 12 + axis;
		return Math.abs(this._boxes[box + 3]) + Math.abs(this._boxes[box + 6]) + Math.abs(this._boxes[box + 9]);
	}

	private _getSquaredDistance(camera: Camera, index: number): number {
		const eye = camera.globalPosition;
		const x = Math.max(Math.abs(this._boxes[index * 12] - eye.x) - this._getBoxSize(index, 0), 0);
		const y = Math.max(Math.abs(this._boxes[index * 12 + 1] - eye.y) - this._getBoxSize(index, 1), 0);
		const z = Math.max(Math.abs(this._boxes[index * 12 + 2] - eye.z) - this._getBoxSize(index, 2), 0);

		return x * x + y * y + z * z;
	}

	/**
	 * Returns the part of the screen that would be covered by the given mesh if its biggest side was entirely visible.
	 */
	private _estimateCoverage(camera: Camera, index: number, squaredDistance: number): number {
		const projection = camera.getProjectionMatrix().m;
		const x = this._getBoxSize(index, 0);
		const y = this._getBoxSize(index, 1);
		const z = this._getBoxSize(index, 2);

		return Math.min(1, (Math.max(x * y, y * z, z * x) * Math.abs(projection[0] * projection[5])) / Math.max(squaredDistance, 1e-6));
	}

	private _getOccluderMesh(mesh: AbstractMesh, camera: Camera): Mesh | null {
		const drawnMesh = isOccluderMesh(mesh, camera) ? (mesh.getLOD(camera) as Mesh | null) : null;
		return drawnMesh?.subMeshes?.some((subMesh) => isOccluderSubMesh(subMesh, drawnMesh)) ? drawnMesh : null;
	}

	/**
	 * Returns what must be drawn in the occlusion buffer for the given mesh or null if it can't be created in this frame.
	 */
	private _getOccluderParts(mesh: AbstractMesh, drawnMesh: Mesh, creationEndTime: number): IOccluderPart[] | null {
		const parts: IOccluderPart[] = [];

		for (const subMesh of drawnMesh.subMeshes) {
			if (!isOccluderSubMesh(subMesh, drawnMesh)) {
				continue;
			}

			const occluder = this._getOccluder(drawnMesh.geometry!, subMesh.indexStart, subMesh.indexCount, creationEndTime);
			if (occluder === undefined) {
				return null;
			}

			if (occluder) {
				parts.push({ occluder, facing: getFacing(subMesh.getMaterial()!, drawnMesh, mesh) });
			}
		}

		return parts;
	}

	/**
	 * Returns the occluder made of the given triangles, null if they can't be used as an occluder or undefined if it can't be created in this frame.
	 */
	private _getOccluder(geometry: Geometry, indexStart: number, indexCount: number, creationEndTime: number): IOccluder | null | undefined {
		const positions = geometry.getVertexBuffer(VertexBuffer.PositionKind);
		const indices = geometry.getIndexBuffer();

		// There is no way to know when buffers made to be updated change. Positions have already been checked.
		if (!positions || !indices || (geometry as any)._indexBufferIsUpdatable) {
			return null;
		}

		let entry = this._geometries.get(geometry);
		if (entry?.positions !== positions || entry.indices !== indices) {
			entry = { positions, indices, occluders: [] };
			this._geometries.set(geometry, entry);
		}

		for (const item of entry.occluders) {
			if (item.indexStart === indexStart && item.indexCount === indexCount) {
				return item.occluder;
			}
		}

		if (performance.now() > creationEndTime) {
			this._areOccludersMissing = true;
			return undefined;
		}

		const positionsData = geometry.getVerticesData(VertexBuffer.PositionKind);
		const indicesData = geometry.getIndices();
		const occluder = positionsData && indicesData ? createOccluder(positionsData, indicesData, indexStart, indexCount) : null;

		entry.occluders.push({ indexStart, indexCount, occluder });

		return occluder;
	}

	/**
	 * Saves in "_result" the meshes that are visible.
	 * @returns the time, in milliseconds, saved by not drawing the hidden ones.
	 */
	private _fillResult(camera: Camera, state: ICameraState, isCulled: boolean, isKept: boolean): number {
		const result = this._result;
		const data = result.data as (AbstractMesh | null)[];
		const positions = this._drawnPositions;
		const buffer = this._buffer;
		const boxes = this._boxes;
		const { hiddenCounts, checkedFrames } = state;
		const minHiddenCount = isKept ? Math.max(recordedLength, state.minHiddenCount) : state.minHiddenCount;

		let count = 0;
		let hiddenCount = 0;
		let hiddenDraws = 0;
		let hiddenTriangles = 0;
		let hiddenVertices = 0;

		this._meshesBehind.fill(0);
		this._drawnHideable.clear();
		this._drawnPositions.clear();

		for (let i = 0; i < this._inFrustumCount; ++i) {
			const index = this._inFrustum[i];
			const mesh = this._meshes[index];

			// The result can't be kept for the meshes that were not there in the previous frame, typically because they were disabled.
			const isNew = isKept && checkedFrames[index] !== state.frame - 1;
			checkedFrames[index] = state.frame;

			// Meshes that are moving are always drawn: effects based on their velocity need to know where they were in the previous frame.
			// The ones that are visible are only checked from time to time.
			if (!isCulled || isNew || this._movedFrames[index] > state.lastFrame) {
				hiddenCounts[index] = 0;
			} else if (!isKept && (hiddenCounts[index] > 0 || (state.frame + index) % visibleCheckLength === 0)) {
				hiddenCounts[index] = buffer.isHidden(boxes, index * 12) ? Math.min(255, hiddenCounts[index] + 1) : 0;
			}

			if (hiddenCounts[index] >= minHiddenCount && isHideableMesh(mesh)) {
				const drawnMesh = this._getDrawnMesh(mesh, index, camera);

				if (drawnMesh && !this._isInBox(mesh, index, drawnMesh)) {
					hiddenCounts[index] = 0;
				} else if (drawnMesh && this._isHideable(drawnMesh)) {
					if (!isKept) {
						buffer.countOccluders(this._meshesBehind);
					}

					++hiddenCount;
					hiddenTriangles += drawnMesh.getTotalIndices() / 3;
					hiddenVertices += this._vertices[index];

					if (!mesh.isAnInstance && !mesh.hasInstances) {
						++hiddenDraws;
					} else if (!positions.has(drawnMesh)) {
						positions.set(drawnMesh, count);
						data[count++] = null;
					}

					continue;
				}
			}

			// Instances are drawn with the first one of them: when it is hidden, the next one takes its place. The order in which surfaces that are exactly at the
			// same place are drawn, which decides the one that is visible, must not change.
			if (isCulled && (mesh.isAnInstance || mesh.hasInstances)) {
				const drawnMesh = this._getDrawnMesh(mesh, index, camera);
				const position = drawnMesh ? positions.get(drawnMesh) : undefined;

				if (position !== undefined && data[position] === null) {
					data[position] = mesh;
					continue;
				}

				if (drawnMesh && position === undefined) {
					positions.set(drawnMesh, count);
				}
			}

			data[count++] = mesh;
		}

		// Remove the places that have not been taken: all the instances are hidden.
		result.length = 0;
		for (let i = 0; i < count; ++i) {
			if (data[i]) {
				result.data[result.length++] = data[i]!;
			}
		}

		data.length = result.length;
		this._scene.totalVerticesPerfCounter.addCount(hiddenVertices, false);

		this._hiddenDrawsCount = hiddenDraws + count - result.length;

		const savedTime = hiddenCount * this._meshTime + this._hiddenDrawsCount * this._drawTime + hiddenTriangles * gpuTriangleTime * this._getGpuRatio();
		this._hiddenMeshTime = hiddenCount ? savedTime / hiddenCount : 0;

		return savedTime;
	}

	/**
	 * Returns whether what is drawn for the given mesh is in the box that has been tested. Boxes are saved when the meshes move but their geometry and their levels
	 * of detail can also change. If not, the box is updated and is the one of a mesh that has just moved.
	 */
	private _isInBox(mesh: AbstractMesh, index: number, drawnMesh: Mesh): boolean {
		const extend = drawnMesh.geometry?.extend;
		if (this._extends[index] === extend) {
			return true;
		}

		const hasChanged = this._saveMesh(mesh, index, mesh.getWorldMatrix());
		this._extends[index] = extend;

		if (hasChanged) {
			this._movedFrames[index] = this._frame;
		}

		return !hasChanged;
	}

	/**
	 * Same as "isHideableDrawnMesh", computed once per frame whatever the number of instances.
	 */
	private _isHideable(drawnMesh: Mesh): boolean {
		let isHideable = this._drawnHideable.get(drawnMesh);
		if (isHideable === undefined) {
			isHideable = isHideableDrawnMesh(drawnMesh);
			this._drawnHideable.set(drawnMesh, isHideable);
		}

		return isHideable;
	}

	/**
	 * Returns the mesh drawn by the engine for the given one: itself, the source of the instance or one of their levels of detail. Same as "getLOD" but a lot
	 * faster: it is needed for all the hidden meshes.
	 */
	private _getDrawnMesh(mesh: AbstractMesh, index: number, camera: Camera): Mesh | null {
		const source = (mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : mesh) as Mesh;
		const levels = source.getLODLevels?.();
		if (!levels?.length) {
			return source;
		}

		if (source.useLODScreenCoverage) {
			return mesh.getLOD(camera) as Mesh | null;
		}

		const eye = camera.globalPosition;
		const x = this._spheres[index * 4] - eye.x;
		const y = this._spheres[index * 4 + 1] - eye.y;
		const z = this._spheres[index * 4 + 2] - eye.z;
		const distance = Math.sqrt(x * x + y * y + z * z);

		// Sorted by the engine from the farthest to the closest.
		for (const level of levels) {
			if (level.distanceOrScreenCoverage < distance) {
				return level.mesh;
			}
		}

		return source;
	}

	/**
	 * Stops looking for the hidden meshes for a while when it costs more than what it saves, longer and longer.
	 */
	private _updateBalance(state: ICameraState, savedTime: number, spentTime: number): void {
		const change = savedTime - spentTime * this._getCostRatio(state) - state.balance;

		// Something unusual, typically a garbage collection, must not have an impact.
		state.balance += state.trial === trialLength ? change : Math.max(-1, Math.min(1, change)) * 0.2;

		if (this._areOccludersMissing || --state.trial > 0) {
			return;
		}

		state.trial = 0;

		// The result is about to be kept, which costs a lot less: wait to know if it is worth it.
		const isKept = state.stableCount > stableLength;
		if (!isKept && state.stableCount >= trialLength) {
			return;
		}

		if (state.balance >= 0) {
			state.pauseLength = 0;
			return;
		}

		const maximumLength = state.stillCount > minStillLength ? maxKeptLength : maxPauseLength;

		state.trial = trialLength;
		state.pauseLength = Math.min(Math.max(state.pauseLength * 2, minPauseLength), maximumLength);
		state.pause = state.pauseLength;
		state.pauseMeshesCount = this._inFrustumCount;
	}
}

/**
 * Returns the new average of something measured each frame.
 */
function getAverage(average: number, value: number): number {
	return average ? average + (value - average) * 0.1 : value;
}

const scenes = new WeakMap<Scene, OcclusionCulling>();

/**
 * Doesn't draw the meshes of the given scene that are entirely hidden behind other ones, typically the ones of the other rooms of a building.
 *
 * Babylon.js evaluates all the meshes each frame then draws the ones that are in the frustum of the camera, whatever is in front of them. With this function:
 * - only the meshes that can be in the frustum are evaluated by the engine, which is a lot faster for scenes having thousands of meshes.
 * - the visible meshes covering the biggest part of the screen are drawn in a depth buffer by the CPU, as the GPU can't answer in time with WebGL2, to find the
 * meshes which bounding box is entirely hidden. What is on screen doesn't change and nothing is hidden from the shadows or from the other render targets.
 *
 * There is nothing to configure. It stops by itself when it costs more than what it saves, according to the times that are measured: views where nothing is
 * hidden, scenes having only a few meshes, etc. The meshes having something special (deformed on the GPU, transparent, custom materials, etc.) don't hide
 * anything and, if needed, are always drawn. Calling this function multiple times for the same scene has no effect.
 * @param scene defines the reference to the scene in which to not draw the hidden meshes.
 */
export function enableOcclusionCulling(scene: Scene): void {
	if (scenes.has(scene)) {
		return;
	}

	const culling = new OcclusionCulling(scene);
	const getActiveMeshCandidates = scene.getActiveMeshCandidates;

	scene.getActiveMeshCandidates = () => {
		try {
			return culling.getVisibleMeshes(getActiveMeshCandidates());
		} catch (e) {
			// It must never prevent the scene from being rendered.
			console.error("Failed to find the hidden meshes of the scene, all the meshes are drawn.", e);
			scene.getActiveMeshCandidates = getActiveMeshCandidates;
			return getActiveMeshCandidates();
		}
	};

	scenes.set(scene, culling);
}
