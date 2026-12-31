import { Scene } from "@babylonjs/core/scene";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Light } from "@babylonjs/core/Lights/light";
import { IShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";

import { rebindMaterials } from "./rebind";
import { ShamashShadows } from "./shadows";
import { ShamashShadowGenerator } from "./generator";
import { installShamashLightShaders } from "./light-shaders";
import { getDefaultShamashConfiguration, IShamashConfiguration, shamashMetadataKey } from "./types";

/**
 * Defines what the clustered light container of Babylon.js keeps for itself.
 */
interface IClusteredLightContainerInternals {
	_camera: Camera | null;
	_batchSize: number;
	_sortedLights: Light[];
	_tileMaskBatches: number;
	_proxyMaterial: ShaderMaterial;
	_lightDataBuffer: Float32Array;
	_lightDataTexture: RawTexture;
	_lightDataRenderId: number;
	_updateLightData(): void;
}

/**
 * Defines the texture that contains the lights. The second half of its rows contains the shadows of the lights of the first half.
 */
class ShamashLightDataTexture extends RawTexture {
	private _onBeforeUpdate: () => void;

	public constructor(data: Float32Array, rowsCount: number, scene: Scene, onBeforeUpdate: () => void) {
		super(data, 5, rowsCount, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);

		this._onBeforeUpdate = onBeforeUpdate;
	}

	public override update(data: ArrayBufferView): void {
		this._onBeforeUpdate();
		super.update(data);
	}
}

/**
 * Defines the clustered light container of Babylon.js whose point and spot lights can generate shadows.
 *
 * It is used exactly as the container it extends. A light generates shadows once told so using `setShamashLightConfiguration`, and the
 * meshes receive them as the shadows of any other light: only if `mesh.receiveShadows` is true. As long as none of the lights generates
 * shadows, nothing is different from the container of Babylon.js.
 *
 * @example
 * const container = new Shamash("lights", [pointLight, spotLight], scene);
 * setShamashLightConfiguration(pointLight, { generateShadows: true });
 */
export class Shamash extends ClusteredLightContainer {
	/**
	 * Defines the configuration of the shadows. All its values can be modified at any time: they are applied on the next frame.
	 */
	public readonly shadowsConfiguration: IShamashConfiguration = getDefaultShamashConfiguration();

	private _shadows: ShamashShadows | null = null;
	private _shadowsPromise: Promise<void> | null = null;
	private _shadowsAreAvailable: boolean = true;
	private _shadowsResolutionScale: number = 1;

	private _shadowsDataTexture: ShamashLightDataTexture | null = null;
	private _lastFilteringQuality: number | null = null;

	/**
	 * Constructor.
	 * @param name defines the name of the container.
	 * @param lights defines the list of lights to add to the container.
	 * @param scene defines the reference to the scene the container belongs to.
	 */
	public constructor(name: string, lights: Light[] = [], scene?: Scene) {
		super(name, [], scene);

		// Private in the container of Babylon.js, and called right before the lights are used by anything.
		const internals = this._getInternals();
		const updateLightData = internals._updateLightData.bind(this);
		internals._updateLightData = () => {
			this._updateShadows();
			updateLightData();
		};

		lights.forEach((light) => this.addLight(light));
	}

	/**
	 * Gets the reference to the shadows. Null as long as none of the lights generates shadows.
	 */
	public get shadows(): ShamashShadows | null {
		return this._shadows;
	}

	/**
	 * Gets the reference to the shadows if they must stop the volumetric lighting too, else null.
	 */
	public get volumetricShadows(): ShamashShadows | null {
		const areEnabled = this.shadowsConfiguration.volumetricShadows && this.shadowEnabled && this.getScene().shadowsEnabled;
		return areEnabled && this._shadows?.lightsTexture && this._needsShadows() ? this._shadows : null;
	}

	/**
	 * Gets or sets the scale applied to the resolution of all the shadows, for the quality settings of a game for example.
	 */
	public get shadowsResolutionScale(): number {
		return this._shadowsResolutionScale;
	}

	public set shadowsResolutionScale(scale: number) {
		this._shadowsResolutionScale = scale;

		if (this._shadows) {
			this._shadows.resolutionScale = scale;
		}
	}

	/**
	 * Waits until the shadows can be drawn, so they all are on the next frame. Does nothing if none of the lights generates shadows.
	 * To be called before showing the scene, else the shadows appear once they are ready.
	 */
	public async whenShadowsReadyAsync(): Promise<void> {
		if (this._needsShadows()) {
			await this._startShadows();
			await this._shadows?.whenReadyAsync();
		}
	}

	/**
	 * Has all the shadows drawn again on the next frame. What moves, appears or disappears is followed automatically: this is only needed
	 * when the vertices of a mesh that doesn't move are modified in place.
	 */
	public refreshShadows(): void {
		this._shadows?.refresh();
	}

	/**
	 * Returns the shadow generator used by the materials for the lights of the container. It can't be configured: @see shadowsConfiguration
	 */
	public override getShadowGenerator(camera?: Camera | null): IShadowGenerator | null {
		return this._shadows?.generator ?? super.getShadowGenerator(camera);
	}

	/**
	 * Returns the string "Shamash".
	 */
	public override getClassName(): string {
		return "Shamash";
	}

	/**
	 * Prepares the defines of a material lit by the container.
	 * @param defines defines the reference to the defines of the material.
	 * @param lightIndex defines the index of the container in the lights of the material.
	 */
	public override prepareLightSpecificDefines(defines: MaterialDefines, lightIndex: number): void {
		super.prepareLightSpecificDefines(defines, lightIndex);
		ShamashShadowGenerator.ResetDefines(defines, lightIndex);
	}

	/**
	 * Disposes the container, its lights and their shadows.
	 */
	public override dispose(doNotRecurse?: boolean, disposeMaterialAndTextures?: boolean): void {
		this._shadows?.dispose();
		this._shadows = null;
		this._shadowsAreAvailable = false;

		super.dispose(doNotRecurse, disposeMaterialAndTextures);
	}

	/**
	 * @internal
	 */
	public override _updateBatches(camera: Camera | null = null): RenderTargetTexture {
		const tileMaskTexture = super._updateBatches(camera);

		// Called by the constructor of the container of Babylon.js, before anything of this class exists.
		if (this._shadows) {
			this._extendLightDataTexture(this._shadows);
		}

		return tileMaskTexture;
	}

	private _getInternals(): IClusteredLightContainerInternals {
		return this as unknown as IClusteredLightContainerInternals;
	}

	private _needsShadows(): boolean {
		return (
			this.isSupported && this._shadowsAreAvailable && this.shadowsConfiguration.enabled && this.lights.some((light) => light.metadata?.[shamashMetadataKey]?.generateShadows)
		);
	}

	private _startShadows(): Promise<void> {
		this._shadowsPromise ??= installShamashLightShaders(this.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL).then((isAvailable) => {
			this._shadowsPromise = null;
			this._shadowsAreAvailable &&= isAvailable;

			if (!this._shadows && this._needsShadows()) {
				this._shadows = new ShamashShadows(this, this.shadowsConfiguration);
				this._shadows.resolutionScale = this._shadowsResolutionScale;
				this._markMeshesAsLightDirty();
			}
		});

		return this._shadowsPromise;
	}

	private _stopShadows(): void {
		this._shadows?.dispose();
		this._shadows = null;
		this._markMeshesAsLightDirty();
	}

	/**
	 * Called for each camera that renders the scene, right before the lights are sorted and written.
	 */
	private _updateShadows(): void {
		const scene = this.getScene();
		const internals = this._getInternals();
		const camera = internals._camera ?? scene.activeCamera;

		if (!camera || internals._lightDataRenderId === scene.getRenderId() || this.getEngine().snapshotRendering) {
			return;
		}

		if (!this._needsShadows()) {
			if (this._shadows) {
				this._stopShadows();
			}
			return;
		}

		if (!this._shadows) {
			this._startShadows();
			return;
		}

		const { filteringQuality } = this.shadowsConfiguration;
		if (this._lastFilteringQuality !== filteringQuality) {
			this._lastFilteringQuality = filteringQuality;
			this._markMeshesAsLightDirty();
		}

		if (scene.shadowsEnabled && this.shadowEnabled) {
			this._shadows.update(camera);
		}
	}

	/**
	 * Replaces the texture that contains the lights by one that can also contain their shadows.
	 */
	private _extendLightDataTexture(shadows: ShamashShadows): void {
		const internals = this._getInternals();
		const maxLights = internals._tileMaskBatches * internals._batchSize;

		// Already done for the previous shadows in case they were stopped then started again.
		shadows.firstRow = maxLights;
		shadows.lightsTexture = this._shadowsDataTexture;
		if (internals._lightDataTexture === this._shadowsDataTexture) {
			return;
		}

		const data = new Float32Array(maxLights * 2 * 20);

		internals._lightDataTexture.dispose();
		internals._lightDataBuffer = data;
		internals._lightDataTexture = this._shadowsDataTexture = new ShamashLightDataTexture(data, maxLights * 2, this.getScene(), () => {
			this._shadows?.writeLights(data, internals._sortedLights);
		});
		internals._lightDataTexture.name = `LightDataTexture_clustered_${this.name}`;
		shadows.lightsTexture = internals._lightDataTexture;
		internals._proxyMaterial.setTexture("lightDataTexture", internals._lightDataTexture);

		rebindMaterials(this.getScene());
	}
}
