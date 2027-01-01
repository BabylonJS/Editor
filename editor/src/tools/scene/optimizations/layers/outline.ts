import { AbstractMesh, Camera, Constants, DepthRenderer, InstancedMesh, Matrix, Mesh, Nullable, Scene, SelectionOutlineLayer, Texture } from "babylonjs";

import { getDrawnMesh, isDrawnAlone } from "./drawn-mesh";

/**
 * Defines the part of the size of a bounding box added on each side: the levels of detail share the one of their mesh but can go slightly out of it.
 */
const boxMargin = 0.02;

/**
 * Defines the place covered by something on the screen, from -1 to 1 on both axes.
 */
interface IScreenBox {
	left: number;
	right: number;
	bottom: number;
	top: number;
}

/**
 * Defines what is needed from the layer and is private in the engine.
 */
interface ISelectionOutlineLayerInternals {
	_enableDepthRenderer(): DepthRenderer;
	_thinEffectLayer: { _selection: Nullable<AbstractMesh[]> };
}

/**
 * Defines the depth renderers of a scene, at the unique identifier of their camera for the ones created by the engine.
 */
type SceneDepthRenderers = { _depthRenderer?: Record<string, DepthRenderer> };

/**
 * Draws the depth of the scene for the outline of the selected meshes, only where it is read.
 */
class SelectionOutlineDepth {
	private _depthRenderers: Map<Camera, DepthRenderer> = new Map();

	private _meshes: AbstractMesh[] = [];
	private _frameId: number = -1;

	public constructor(
		private _scene: Scene,
		private _layer: SelectionOutlineLayer
	) {
		this._internals._enableDepthRenderer = () => this._getDepthRenderer(_scene.activeCamera!);

		const beforeRenderObserver = _scene.onBeforeRenderObservable.add(() => this._updateDepthRenderers());
		const evaluationObserver = _scene.onAfterActiveMeshesEvaluationObservable.add(() => this._updateMeshes());

		_layer.onDisposeObservable.addOnce(() => {
			_scene.onBeforeRenderObservable.remove(beforeRenderObserver);
			_scene.onAfterActiveMeshesEvaluationObservable.remove(evaluationObserver);

			this._depthRenderers.forEach((depthRenderer) => depthRenderer.dispose());
			this._depthRenderers.clear();
		});
	}

	private get _internals(): ISelectionOutlineLayerInternals {
		return this._layer as unknown as ISelectionOutlineLayerInternals;
	}

	private get _isDepthNeeded(): boolean {
		return this._layer.shouldRender() && this._layer.useDepthOcclusion && this._layer.occlusionStrength > 0;
	}

	/**
	 * Returns the depth renderer of the given camera. The one created by the engine is always complete, as anything can use it, and never stops.
	 */
	private _getDepthRenderer(camera: Camera): DepthRenderer {
		const existingDepthRenderer = this._depthRenderers.get(camera);
		if (existingDepthRenderer) {
			return existingDepthRenderer;
		}

		// Same as the "enableDepthRenderer" method of the scene.
		const { textureHalfFloatRender, textureFloatRender } = this._scene.getEngine().getCaps();
		const type = textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : textureFloatRender ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE;

		const depthRenderer = new DepthRenderer(this._scene, type, camera, false, Texture.TRILINEAR_SAMPLINGMODE, false, "SelectionOutlineDepth");
		depthRenderer.getDepthMap().getCustomRenderList = () => (this._frameId === this._scene.getFrameId() ? this._meshes : null);

		const depthRenderers = ((this._scene as unknown as SceneDepthRenderers)._depthRenderer ??= {});
		depthRenderers[`selectionOutline-${camera.uniqueId}`] = depthRenderer;

		this._depthRenderers.set(camera, depthRenderer);
		camera.onDisposeObservable.addOnce(() => {
			this._depthRenderers.delete(camera);
			depthRenderer.dispose();
		});

		return depthRenderer;
	}

	private _updateDepthRenderers(): void {
		const { activeCamera, activeCameras } = this._scene;

		this._depthRenderers.forEach((depthRenderer, camera) => {
			depthRenderer.enabled = this._isDepthNeeded && (activeCameras?.length ? activeCameras.includes(camera) : activeCamera === camera);
		});
	}

	/**
	 * Finds the meshes that are, on the screen, where the outline is going to be. Whether they are in front of the selected ones or not doesn't matter: the outline also
	 * depends on what is behind it.
	 */
	private _updateMeshes(): void {
		if (!this._isDepthNeeded) {
			return;
		}

		this._frameId = this._scene.getFrameId();
		this._meshes.length = 0;

		const engine = this._scene.getEngine();
		const camera = this._scene.activeCamera!;
		const viewProjection = this._scene.getTransformMatrix();

		// The depth is read on each side of the pixels of the outline, which is itself around the meshes.
		const reach = 2 * this._layer.outlineThickness + 4;
		const reachX = (reach * 2) / engine.getRenderWidth();
		const reachY = (reach * 2) / engine.getRenderHeight();

		const places = (this._internals._thinEffectLayer._selection ?? []).map((mesh) => {
			const { left, right, bottom, top } = getScreenBox(mesh, ((mesh as InstancedMesh).sourceMesh ?? mesh) as Mesh, viewProjection);
			return { left: left - reachX, right: right + reachX, bottom: bottom - reachY, top: top + reachY };
		});

		// A mesh is drawn with all its instances or not at all: the matrices already sent to the GPU to draw all of them are then used.
		const { data, length } = this._scene.getActiveMeshes();
		const getBatch = (mesh: AbstractMesh) => (isDrawnAlone(mesh) ? mesh : getDrawnMesh(mesh, camera));

		const batches = new Set<AbstractMesh>();
		for (let i = 0; i < length; ++i) {
			const batch = getBatch(data[i]);
			if (!batches.has(batch)) {
				const box = getScreenBox(data[i], getDrawnMesh(data[i], camera), viewProjection);
				if (places.some((place) => areOverlapping(place, box))) {
					batches.add(batch);
				}
			}
		}

		for (let i = 0; i < length; ++i) {
			if (batches.has(getBatch(data[i]))) {
				this._meshes.push(data[i]);
			}
		}
	}
}

/**
 * Makes the given layer draw the depth of the scene, needed to know which parts of the outlines are hidden, only while there are outlines and around them. What is on
 * screen doesn't change.
 *
 * Babylon.js creates a depth renderer for the scene the first time something is selected: from then on, all the visible meshes are drawn a second time each frame,
 * even when nothing is selected anymore.
 * @param scene defines the reference to the scene having the layer.
 * @param layer defines the reference to the layer that draws the outlines.
 */
export function enableSelectionOutlineCulling(scene: Scene, layer: SelectionOutlineLayer): void {
	new SelectionOutlineDepth(scene, layer);
}

function areOverlapping(a: IScreenBox, b: IScreenBox): boolean {
	return a.left <= b.right && a.right >= b.left && a.bottom <= b.top && a.top >= b.bottom;
}

/**
 * Returns whether the given mesh is drawn inside its bounding box, at the place given by its world matrix.
 */
function isInBoundingBox(mesh: AbstractMesh, drawnMesh: Mesh): boolean {
	return !(
		drawnMesh.skeleton ||
		drawnMesh.morphTargetManager ||
		drawnMesh.bakedVertexAnimationManager ||
		drawnMesh.hasThinInstances ||
		drawnMesh.billboardMode ||
		mesh.doNotSyncBoundingInfo ||
		mesh.alwaysSelectAsActiveMesh ||
		mesh.infiniteDistance
	);
}

/**
 * Returns the place covered by the given mesh on the screen. It can be slightly bigger, never smaller, and is unlimited when there is no way to know it.
 * @param mesh defines the reference to the mesh.
 * @param drawnMesh defines the reference to the mesh having the geometry that is drawn.
 * @param viewProjection defines the matrix used to draw it.
 */
function getScreenBox(mesh: AbstractMesh, drawnMesh: Mesh, viewProjection: Matrix): IScreenBox {
	const everywhere: IScreenBox = { left: -Infinity, right: Infinity, bottom: -Infinity, top: Infinity };
	if (!isInBoundingBox(mesh, drawnMesh)) {
		return everywhere;
	}

	const { centerWorld, extendSizeWorld } = mesh.getBoundingInfo().boundingBox;
	const { x, y, z } = centerWorld;

	const margin = Math.max(extendSizeWorld.x, extendSizeWorld.y, extendSizeWorld.z) * boxMargin;
	const sizeX = extendSizeWorld.x + margin;
	const sizeY = extendSizeWorld.y + margin;
	const sizeZ = extendSizeWorld.z + margin;

	const m = viewProjection.m;

	const w = x * m[3] + y * m[7] + z * m[11] + m[15];
	const wSize = sizeX * Math.abs(m[3]) + sizeY * Math.abs(m[7]) + sizeZ * Math.abs(m[11]);
	const minimum = w - wSize;
	const maximum = w + wSize;

	// It goes behind the camera.
	if (!(minimum > 0)) {
		return everywhere;
	}

	const centerX = x * m[0] + y * m[4] + z * m[8] + m[12];
	const halfWidth = sizeX * Math.abs(m[0]) + sizeY * Math.abs(m[4]) + sizeZ * Math.abs(m[8]);
	const centerY = x * m[1] + y * m[5] + z * m[9] + m[13];
	const halfHeight = sizeX * Math.abs(m[1]) + sizeY * Math.abs(m[5]) + sizeZ * Math.abs(m[9]);

	const left = centerX - halfWidth;
	const right = centerX + halfWidth;
	const bottom = centerY - halfHeight;
	const top = centerY + halfHeight;

	return {
		left: left / (left < 0 ? minimum : maximum),
		right: right / (right > 0 ? minimum : maximum),
		bottom: bottom / (bottom < 0 ? minimum : maximum),
		top: top / (top > 0 ? minimum : maximum),
	};
}
