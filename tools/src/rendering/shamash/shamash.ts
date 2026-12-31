import { Scene } from "@babylonjs/core/scene";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { StorageBuffer } from "@babylonjs/core/Buffers/storageBuffer";
import { Constants } from "@babylonjs/core/Engines/constants";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { Light } from "@babylonjs/core/Lights/light";
import { IShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer";
import { Effect } from "@babylonjs/core/Materials/effect";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";

import { rebindMaterials, recheckMaterials, releaseMaterials } from "./rebind";
import { ShamashShadows } from "./shadows";
import { ShamashShadowGenerator } from "./generator";
import { shamashBoundedLoopsDefine, shamashLampsBufferName } from "./shadow-functions";
import { installShamashLightShaders, needsShamashBoundedLoops } from "./light-shaders";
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
 * Defines the number of frames between two looks at the materials that still read shadows that are stopped.
 */
const releaseFramesCount = 4;

/**
 * Defines the texture that contains the lights. The second half of its rows contains the shadows of the lights of the first half.
 */
class ShamashLightDataTexture extends RawTexture {
	/**
	 * Defines the buffer that contains the same thing, for the materials that read the shadows on WebGPU. Null on WebGL.
	 */
	public readonly buffer: StorageBuffer | null = null;

	private _onBeforeUpdate: () => void;

	public constructor(data: Float32Array, rowsCount: number, scene: Scene, onBeforeUpdate: () => void) {
		super(data, 5, rowsCount, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);

		this._onBeforeUpdate = onBeforeUpdate;

		const engine = scene.getEngine();
		if (engine.isWebGPU) {
			this.buffer = new StorageBuffer(engine as WebGPUEngine, data.byteLength, Constants.BUFFER_CREATIONFLAG_WRITE, "ShamashLamps");
			this.buffer.update(data);
		}
	}

	public override update(data: ArrayBufferView): void {
		this._onBeforeUpdate();

		super.update(data);
		this.buffer?.update(data as Float32Array);
	}

	public override dispose(): void {
		this.buffer?.dispose();
		super.dispose();
	}
}

/**
 * Defines the clustered light container of Babylon.js whose point and spot lights can generate shadows.
 *
 * It is used exactly as the container it extends. A light generates shadows once told so using `setShamashLightConfiguration`, and the
 * meshes receive them as the shadows of any other light: only if `mesh.receiveShadows` is true. As long as none of the lights generates
 * shadows, nothing that is seen is different from the container of Babylon.js.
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
	private _shadowsStoppedFrames: number = 0;
	private _shadowsPredicate: ((mesh: AbstractMesh) => boolean) | null = null;

	private _boundedLoopsPromise: Promise<void> | null = null;
	private _areLoopsBounded: boolean = false;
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

		// With or without shadows.
		if (this.isSupported && needsShamashBoundedLoops(this.getEngine())) {
			this._boundedLoopsPromise = this._boundLoops();
		}
	}

	/**
	 * Gets the reference to the shadows. Null as long as none of the lights generates shadows.
	 */
	public get shadows(): ShamashShadows | null {
		return this._shadows?.areStopped ? null : this._shadows;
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
		// Else the materials would be compiled twice.
		await this._boundedLoopsPromise;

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

		if (this._areLoopsBounded && !defines[shamashBoundedLoopsDefine]) {
			const isNew = defines[shamashBoundedLoopsDefine] === undefined;

			defines[shamashBoundedLoopsDefine] = true;
			if (isNew) {
				defines.rebuild();
			}
		}
	}

	/**
	 * Gives the lights to a material.
	 * @param effect defines the reference to the effect of the material.
	 * @param lightIndex defines the index of the container in the lights of the material.
	 */
	public override transferTexturesToEffect(effect: Effect, lightIndex: string): Light {
		super.transferTexturesToEffect(effect, lightIndex);

		if (this._shadowsDataTexture?.buffer) {
			(this.getEngine() as WebGPUEngine).setStorageBuffer(`${shamashLampsBufferName}${lightIndex}`, this._shadowsDataTexture.buffer);
		}

		return this;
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

	/**
	 * Has the materials compute the lights with loops whose number of iterations is known.
	 */
	private async _boundLoops(): Promise<void> {
		this._areLoopsBounded = await installShamashLightShaders(ShaderLanguage.GLSL, true);
		if (this._areLoopsBounded && !this.isDisposed()) {
			this._updateMaterials();
		}
	}

	private _startShadows(): Promise<void> {
		this._shadowsPromise ??= installShamashLightShaders(this.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL).then((isAvailable) => {
			this._shadowsPromise = null;
			this._shadowsAreAvailable &&= isAvailable;

			if (!this._shadows && this._needsShadows()) {
				this._shadows = new ShamashShadows(this, this.shadowsConfiguration);
				this._shadows.resolutionScale = this._shadowsResolutionScale;
				this._shadows.casters.predicate = this._shadowsPredicate;

				// The materials that are compiled with the shadows must have them to read, whenever they are drawn. Done once the texture is made
				// in case it has never been, or must be again: that's the case when the number of tiles has just been set.
				if (this._getInternals()._tileMaskBatches > 0) {
					this._extendLightDataTexture(this._shadows);
				}
				this._updateMaterials();
			}
		});

		return this._shadowsPromise;
	}

	/**
	 * Called each frame from the moment none of the lights generates shadows: the materials read the shadows until they are compiled again.
	 */
	private _stopShadows(shadows: ShamashShadows): void {
		if (!shadows.areStopped) {
			shadows.areStopped = true;
			this._shadowsStoppedFrames = 0;
			this._updateMaterials();
			return;
		}

		// Looking for those that still do has a cost.
		if (++this._shadowsStoppedFrames % releaseFramesCount === 0 && releaseMaterials(this.getScene(), this)) {
			// What casts shadows is chosen once for all, by those that do.
			this._shadowsPredicate = shadows.casters.predicate;

			shadows.dispose();
			this._shadows = null;
		}
	}

	/**
	 * Has the materials compiled again: with or without the shadows, or with another filtering.
	 */
	private _updateMaterials(): void {
		this._markMeshesAsLightDirty();
		recheckMaterials(this.getScene());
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
				this._stopShadows(this._shadows);
			}
			return;
		}

		if (!this._shadows) {
			this._startShadows();
			return;
		}

		if (this._shadows.areStopped) {
			this._shadows.areStopped = false;
			this._updateMaterials();
		}

		const { filteringQuality } = this.shadowsConfiguration;
		if (this._lastFilteringQuality !== filteringQuality) {
			this._lastFilteringQuality = filteringQuality;
			this._updateMaterials();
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
		shadows.lightsTexture = this._shadowsDataTexture;
		internals._proxyMaterial.setTexture("lightDataTexture", internals._lightDataTexture);

		rebindMaterials(this.getScene());
	}
}
