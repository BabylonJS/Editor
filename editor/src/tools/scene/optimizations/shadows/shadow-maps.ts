import { AbstractMesh, Camera, Light, Observer, RenderTargetTexture, Scene, ShadowGenerator } from "babylonjs";

import { isCascadedShadowGenerator, isShadowGenerator } from "../../../guards/shadows";

import { ShadowLayer } from "./layer";
import { RecordedState } from "./state";
import { IShadowSettings, ShadowCasters } from "./casters";

/**
 * Defines the last time the engine computed the world matrices of the meshes of a scene.
 */
interface IEvaluation {
	frameId: number;
	renderId: number;
}

/**
 * Renders a shadow map of the engine: only what changed since the last time, and without all that the engine prepares each time to draw a caster.
 */
class ShadowMapRenderer {
	private _scene: Scene;
	private _generator: ShadowGenerator;
	private _shadowMap: RenderTargetTexture;
	private _evaluation: IEvaluation;

	private _casters: ShadowCasters;
	private _layers: ShadowLayer[] = [];

	private _settings: IShadowSettings;
	private _shadersState: RecordedState = new RecordedState();
	private _layersState: RecordedState = new RecordedState();

	/**
	 * Defines whether the engine renders the shadow map by itself.
	 */
	private _isBypassed: boolean = true;
	private _hasFailed: boolean = false;
	/**
	 * Defines whether something that can't be known takes part in what is drawn.
	 */
	private _isVolatile: boolean = false;

	/**
	 * Defines the layer that is being drawn and whether everything was ready to be drawn in it so far.
	 */
	private _currentLayer: ShadowLayer | null = null;
	private _isComplete: boolean = true;

	public constructor(generator: ShadowGenerator, shadowMap: RenderTargetTexture, evaluation: IEvaluation) {
		this._scene = generator.getLight().getScene();
		this._generator = generator;
		this._shadowMap = shadowMap;
		this._evaluation = evaluation;

		this._casters = new ShadowCasters(this._scene);
		this._settings = { generator, shadowMap, canDraw: false, shadersVersion: 0 };

		this._extendShadowMap();
	}

	private _extendShadowMap(): void {
		const shadowMap = this._shadowMap;
		const engine = this._scene.getEngine();

		shadowMap.getCustomRenderList = this._getCustomRenderList;

		// The generator, which was the first to observe them, has just computed the matrices of the cascades then cleared the layer.
		shadowMap.onBeforeBindObservable.add(() => this._update());
		shadowMap.onClearObservable.add(() => this._draw());

		const internals = shadowMap as any;
		const renderToTarget = internals._renderToTarget as (faceIndex: number, useCameraPostProcess: boolean, dumpForDebug: boolean, layer?: number) => void;

		internals._renderToTarget = (faceIndex: number, useCameraPostProcess: boolean, dumpForDebug: boolean, layer = 0) => {
			this._currentLayer = this._isBypassed ? null : (this._layers[faceIndex + layer] ?? null);

			// It has already been drawn and nothing changed since then.
			if (this._currentLayer?.mustBeDrawn === false && !this._isVolatile && !dumpForDebug) {
				return;
			}

			this._isComplete = true;
			renderToTarget.call(shadowMap, faceIndex, useCameraPostProcess, dumpForDebug, layer);
			this._currentLayer?.onDrawn(this._isComplete);
			this._currentLayer = null;
		};

		// Called each time something is not ready to be drawn, for the shadow maps that are not rendered each frame.
		const resetRefreshCounter = shadowMap.resetRefreshCounter;
		shadowMap.resetRefreshCounter = () => {
			this._isComplete = false;
			resetRefreshCounter.call(shadowMap);
		};

		const restoredObserver = engine.onContextRestoredObservable.add(() => {
			this._disposeLayers();
			++this._settings.shadersVersion;
		});

		shadowMap.onDisposeObservable.addOnce(() => {
			this._disposeLayers();
			engine.onContextRestoredObservable.remove(restoredObserver);
		});
	}

	private _disposeLayers(): void {
		this._layers.forEach((layer) => layer.dispose());
		this._layers = [];
	}

	private _getCustomRenderList = (): AbstractMesh[] | null => {
		return this._currentLayer?.engineCasters ?? null;
	};

	/**
	 * Finds what changed since the shadow map was rendered for the last time.
	 */
	private _update(): void {
		const scene = this._scene;
		const engine = scene.getEngine();
		const shadowMap = this._shadowMap;

		this._isBypassed =
			this._hasFailed ||
			!shadowMap.renderList ||
			!!scene.customLODSelector ||
			engine.snapshotRendering ||
			// Someone else took control of what is drawn.
			shadowMap.getCustomRenderList !== this._getCustomRenderList;

		if (this._isBypassed) {
			this._layers.forEach((layer) => layer.invalidate());
			return;
		}

		// Materials and shaders are saved for each pass.
		const passId = engine.currentRenderPassId;
		engine.currentRenderPassId = shadowMap.renderPassIds[0];

		try {
			this._updateSettings();
			this._casters.update(shadowMap.renderList!, this._settings, this._evaluation.frameId === scene.getFrameId() ? this._evaluation.renderId : Infinity);
			this._updateLayers();
		} catch (e) {
			this._onError(e);
		} finally {
			engine.currentRenderPassId = passId;
		}
	}

	/**
	 * Shadows matter more than how fast they are drawn: the engine takes over in case of a problem.
	 */
	private _onError(error: unknown): void {
		console.error("Failed to optimize a shadow map, which is now rendered by the engine only.", error);

		this._hasFailed = this._isBypassed = true;
		this._currentLayer = null;
		this._disposeLayers();
	}

	private _updateSettings(): void {
		const scene = this._scene;
		const engine = scene.getEngine();
		const generator = this._generator;
		const light = generator.getLight();

		const isObserved =
			generator.onBeforeShadowMapRenderObservable.hasObservers() ||
			generator.onAfterShadowMapRenderObservable.hasObservers() ||
			generator.onBeforeShadowMapRenderMeshObservable.hasObservers() ||
			generator.onAfterShadowMapRenderMeshObservable.hasObservers();

		const hasClipPlane = scene.clipPlane || scene.clipPlane2 || scene.clipPlane3 || scene.clipPlane4 || scene.clipPlane5 || scene.clipPlane6;

		this._isVolatile = isObserved || !!hasClipPlane || !!generator.customShaderOptions || !!generator.customAllowRendering || scene.floatingOriginMode;

		const { instancedArrays, vertexArrayObject } = engine.getCaps();
		this._settings.canDraw = !this._isVolatile && !scene.forceWireframe && !scene.forcePointsCloud && instancedArrays && vertexArrayObject;

		// All that the shaders depend on. @see ShadowGenerator.isReady
		const shaders = this._shadersState;
		shaders.begin();
		shaders.add(this._settings.canDraw ? 1 : 0);
		shaders.add(scene.forceWireframe ? 1 : 0);
		shaders.add(scene.forcePointsCloud ? 1 : 0);
		shaders.add(scene.useRightHandedSystem ? 1 : 0);
		shaders.add(light.getTypeID());
		shaders.add(light.needCube() ? 1 : 0);
		shaders.add(generator.filter);
		shaders.add(generator.normalBias !== 0 ? 1 : 0);
		shaders.add(generator.transparencyShadow ? 1 : 0);
		shaders.add(generator.enableSoftTransparentShadow ? 1 : 0);
		shaders.add(generator.useOpacityTextureForTransparentShadow ? 1 : 0);
		shaders.add(isCascadedShadowGenerator(generator) && generator.depthClamp ? 1 : 0);

		if (shaders.end()) {
			++this._settings.shadersVersion;
		}

		// All that is given to them, whatever the caster. @see ShadowLayer.draw
		const camera = (generator as any)._getCamera();
		const position = light.transformedPosition ?? light.position;

		const layers = this._layersState;
		layers.begin();
		layers.add(this._shadowMap.getInternalTexture()?.uniqueId ?? -1);
		layers.add(generator.bias);
		layers.add(generator.normalBias);
		layers.add(generator.depthScale);
		layers.add(generator.forceBackFacesOnly ? 1 : 0);
		layers.add(light.getDepthMinZ(camera));
		layers.add(light.getDepthMaxZ(camera));

		if (light.getTypeID() !== Light.LIGHTTYPEID_DIRECTIONALLIGHT) {
			layers.add(position.x);
			layers.add(position.y);
			layers.add(position.z);
		}

		if (layers.end()) {
			this._layers.forEach((layer) => layer.invalidate());
		}
	}

	private _updateLayers(): void {
		const generator = this._generator;
		const count = this._shadowMap.isCube ? 6 : isCascadedShadowGenerator(generator) ? generator.numCascades : 1;

		while (this._layers.length < count) {
			this._layers.push(new ShadowLayer(this._scene.getEngine()));
		}

		for (let i = 0; i < count; ++i) {
			if (isCascadedShadowGenerator(generator)) {
				this._layers[i].update(this._casters, generator.getCascadeTransformMatrix(i)!.asArray());
			} else {
				(generator as any)._currentFaceIndex = i;
				this._layers[i].update(this._casters, generator.getTransformMatrix().asArray());
			}
		}
	}

	private _draw(): void {
		if (!this._currentLayer) {
			return;
		}

		try {
			if (!this._currentLayer.draw(this._casters, this._settings)) {
				this._shadowMap.resetRefreshCounter();
			}
		} catch (e) {
			this._onError(e);
		}
	}
}

const sceneObservers = new WeakMap<Scene, Observer<Camera>>();

/**
 * Renders the shadow maps of the given scene, cascaded or not, much faster than the engine does. Shadows are exactly the same.
 *
 * Babylon.js draws all the casters of a light in all the cascades, or in all the faces, each time the shadow map is refreshed: by default, each frame. For each of
 * them, everything is prepared and sent to the GPU as if it was the first time. Here:
 * - a cascade is not drawn again as long as neither what it covers nor what it contains changes. It is always the case when nothing moves in front of a still camera.
 * - otherwise, only the casters that can cast a shadow in it are drawn, and only what changed is sent to the GPU.
 *
 * Shadow maps are checked each time a camera is about to render as Babylon.js creates a new one when the size, the filter or the number of cascades changes. Shadow
 * maps having their own "getCustomRenderList" are left untouched. Calling this function multiple times for the same scene has no effect.
 * @param scene defines the reference to the scene to configure its shadow maps.
 */
export function enableShadowMapsOptimization(scene: Scene): void {
	if (sceneObservers.has(scene)) {
		return;
	}

	const evaluation: IEvaluation = { frameId: -1, renderId: -1 };

	scene.onAfterActiveMeshesEvaluationObservable.add(() => {
		evaluation.frameId = scene.getFrameId();
		evaluation.renderId = scene.getRenderId();
	});

	const observer = scene.onBeforeCameraRenderObservable.add(() => {
		scene.lights.forEach((light) => {
			light.getShadowGenerators()?.forEach((generator) => {
				if (!isCascadedShadowGenerator(generator) && !isShadowGenerator(generator)) {
					return;
				}

				const shadowMap = generator.getShadowMap();
				if (shadowMap && !shadowMap.getCustomRenderList) {
					new ShadowMapRenderer(generator, shadowMap, evaluation);
				}
			});
		});
	});

	sceneObservers.set(scene, observer);

	scene.onDisposeObservable.addOnce(() => sceneObservers.delete(scene));
}
