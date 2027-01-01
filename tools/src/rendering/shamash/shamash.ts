import { Scene } from "@babylonjs/core/scene";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Light } from "@babylonjs/core/Lights/light";
import { IShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer";
import { Effect } from "@babylonjs/core/Materials/effect";
import { Material } from "@babylonjs/core/Materials/material";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";

import { recheckMaterials, releaseMaterials } from "./rebind";
import { ShamashShadows } from "./shadows";
import { ShamashShadowGenerator } from "./generator";
import { IClusteredLightContainerInternals, ShamashLamps } from "./lamps";
import { installShamashLightShaders, needsShamashBoundedLoops } from "./light-shaders";
import { shamashBoundedLoopsDefine, shamashCutoffDefine, shamashLampsBlockDefine, shamashLampsDefine, shamashSlicePacking, shamashTransparencyDefine } from "./shadow-functions";
import { getDefaultShamashConfiguration, IShamashConfiguration, shamashMetadataKey } from "./types";

/**
 * Defines the number of frames between two looks at the materials that still read shadows that are stopped.
 */
const releaseFramesCount = 4;

/**
 * Defines the number of frames between two looks at what the materials need, while their number doesn't change.
 */
const checkMaterialsFramesCount = 16;

/**
 * Defines the materials that no light lights.
 */
const unlitMaterials: readonly string[] = ["ShaderMaterial", "SkyMaterial", "GridMaterial"];

/**
 * Defines the ways of blending a material that keep nothing of its color where it is transparent.
 */
const transparentAlphaModes: readonly number[] = [Constants.ALPHA_COMBINE, Constants.ALPHA_ADD];

/**
 * Returns wether or not a material considers the range of the lights. The physical falloff, which most of the materials use, never ends.
 */
function isUsingRange(material: Material): boolean {
	const { _lightFalloff, disableLighting } = material as unknown as { _lightFalloff?: number; disableLighting?: boolean };
	return _lightFalloff !== 0 && !disableLighting;
}

/**
 * Sets a define of a material that may not have it yet.
 */
function setDefine(defines: MaterialDefines, name: string, value: boolean): void {
	if (!!defines[name] === value) {
		return;
	}

	const isNew = defines[name] === undefined;

	defines[name] = value;
	if (isNew) {
		defines.rebuild();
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

	/**
	 * Defines the light, as computed by the materials, under which a light is considered not to light anything anymore. 0 to never consider it.
	 *
	 * Required for the container to have more than one tile or slice without any visible edge: the lights are put in them by their range, past which
	 * they still light all the materials that use the physical falloff, which most of them do. With this, they are by how far they really light and
	 * they fade out before the end.
	 */
	public lightCutoff: number = 0;

	private _lamps: ShamashLamps | null = null;
	private _lampsPromise: Promise<void> | null = null;

	private _shadows: ShamashShadows | null = null;
	private _shadowsPromise: Promise<void> | null = null;
	private _shadowsAreAvailable: boolean = true;
	private _shadowsStoppedFrames: number = 0;
	private _shadowsPredicate: ((mesh: AbstractMesh) => boolean) | null = null;
	private _shadowsResolutionScale: number = 1;

	/**
	 * Defines what the materials need, and when it was last looked for.
	 */
	private _isRangeUsed: boolean = true;
	private _canSkipTransparency: boolean = false;
	private _checkedMaterialsCount: number = -1;
	private _checkedMaterialsFrames: number = 0;

	/**
	 * Defines what the shaders of the materials depend on.
	 */
	private _areLoopsBounded: boolean = false;
	private _isTransparencySkipped: boolean = false;
	private _isBlockUsed: boolean = false;
	private _isCutoffUsed: boolean = false;
	private _filteringQuality: number | null = null;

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
		internals._updateLightData = () => this._update(updateLightData);

		lights.forEach((light) => this.addLight(light));

		if (this._needsLamps()) {
			this._startLamps();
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
		return areEnabled && this._lamps?.texture && this._needsShadows() ? this._shadows : null;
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
		if (this._needsLamps()) {
			await this._startLamps();
		}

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

		if (!this._lamps) {
			return;
		}

		if (!this.getEngine().isWebGPU) {
			setDefine(defines, shamashLampsDefine, true);
			setDefine(defines, `${shamashLampsDefine}${lightIndex}`, true);
		}

		setDefine(defines, shamashBoundedLoopsDefine, this._areLoopsBounded);
		setDefine(defines, shamashTransparencyDefine, this._isTransparencySkipped);
		setDefine(defines, shamashLampsBlockDefine, this._isBlockUsed);
		setDefine(defines, shamashCutoffDefine, this._isCutoffUsed);
		setDefine(defines, `${shamashCutoffDefine}${lightIndex}`, this._getCutoff() > 0);
	}

	/**
	 * Gives to a material all that is the same for all the lights.
	 * @param effect defines the reference to the effect of the material.
	 * @param lightIndex defines the index of the container in the lights of the material.
	 */
	public override transferToEffect(effect: Effect, lightIndex: string): Light {
		super.transferToEffect(effect, lightIndex);

		if (this._lamps) {
			this._uniformBuffer.updateFloat4("shadowsInfo", this._lamps.firstRow, this._shadows?.depthPrecision ?? 0, this._lamps.nearBatch, 0, lightIndex);
		}

		return this;
	}

	/**
	 * Gives the lights to a material.
	 * @param effect defines the reference to the effect of the material.
	 * @param lightIndex defines the index of the container in the lights of the material.
	 */
	public override transferTexturesToEffect(effect: Effect, lightIndex: string): Light {
		super.transferTexturesToEffect(effect, lightIndex);
		this._lamps?.bind(effect, lightIndex);

		return this;
	}

	/**
	 * Disposes the container, its lights and their shadows.
	 */
	public override dispose(doNotRecurse?: boolean, disposeMaterialAndTextures?: boolean): void {
		this._shadows?.dispose();
		this._shadows = null;
		this._shadowsAreAvailable = false;

		this._lamps?.dispose();
		this._lamps = null;

		super.dispose(doNotRecurse, disposeMaterialAndTextures);
	}

	/**
	 * @internal
	 */
	public override _updateBatches(camera: Camera | null = null): RenderTargetTexture {
		const updateBatches = () => super._updateBatches(camera);

		// Called by the constructor of the container of Babylon.js, before anything of this class exists.
		return this._lamps ? this._lamps.updateTiles(updateBatches, this._getCutoff()) : updateBatches();
	}

	private _getInternals(): IClusteredLightContainerInternals {
		return this as unknown as IClusteredLightContainerInternals;
	}

	private _getShaderLanguage(): ShaderLanguage {
		return this.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
	}

	private _needsShadows(): boolean {
		return (
			this.isSupported && this._shadowsAreAvailable && this.shadowsConfiguration.enabled && this.lights.some((light) => light.metadata?.[shamashMetadataKey]?.generateShadows)
		);
	}

	/**
	 * Returns wether or not the materials must read the lights as Shamash writes them. On WebGL they always do, as it is faster: on WebGPU most of
	 * the difference comes from what only is for the lights that generate shadows.
	 */
	private _needsLamps(): boolean {
		return this.isSupported && (!this.getEngine().isWebGPU || this.lightCutoff > 0 || this._needsShadows());
	}

	/**
	 * Returns the cutoff to use: there can't be more lights than what the slices can tell.
	 */
	private _getCutoff(): number {
		return this.lights.length < shamashSlicePacking ? this.lightCutoff : 0;
	}

	private _startLamps(): Promise<void> {
		this._lampsPromise ??= installShamashLightShaders(this._getShaderLanguage(), true).then((isAvailable) => {
			if (isAvailable && !this.isDisposed()) {
				this._areLoopsBounded = needsShamashBoundedLoops(this.getEngine());
				this._lamps = new ShamashLamps(this.getScene(), this._getInternals());

				this._checkShaders(this._lamps);
				this._updateMaterials();
			}
		});

		return this._lampsPromise;
	}

	private _startShadows(): Promise<void> {
		this._shadowsPromise ??= this._createShadows().finally(() => (this._shadowsPromise = null));
		return this._shadowsPromise;
	}

	private async _createShadows(): Promise<void> {
		// Says why in case they are not available.
		const isAvailable = await installShamashLightShaders(this._getShaderLanguage());
		this._shadowsAreAvailable &&= isAvailable;

		await this._startLamps();

		if (this._lamps && !this._shadows && this._needsShadows()) {
			this._shadows = new ShamashShadows(this, this._lamps, this.shadowsConfiguration);
			this._shadows.resolutionScale = this._shadowsResolutionScale;
			this._shadows.casters.predicate = this._shadowsPredicate;

			this._lamps.shadows = this._shadows;
			this._checkShaders(this._lamps);
			this._updateMaterials();
		}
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

			if (this._lamps) {
				this._lamps.shadows = null;
			}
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
	 * Called for each camera that renders the scene, to have the lights sorted and written right before anything reads them.
	 * @param updateLightData defines the function of Babylon.js that does it.
	 */
	private _update(updateLightData: () => void): void {
		const scene = this.getScene();
		const internals = this._getInternals();
		const camera = internals._camera ?? scene.activeCamera;

		if (!camera || internals._lightDataRenderId === scene.getRenderId()) {
			return;
		}

		// All is drawn as it was recorded while the snapshot rendering is enabled.
		if (!this.getEngine().snapshotRendering) {
			this._updateShadows(camera);

			if (this._lamps) {
				this._checkShaders(this._lamps);
			} else if (this._needsLamps()) {
				this._startLamps();
			}
		}

		if (this._lamps) {
			this._lamps.update(updateLightData, this._getCutoff(), this._isRangeUsed);
		} else {
			updateLightData();
		}
	}

	private _updateShadows(camera: Camera): void {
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

		if (this.getScene().shadowsEnabled && this.shadowEnabled) {
			this._shadows.update(camera);
		}
	}

	/**
	 * Has the materials compiled again in case what their shaders depend on has changed.
	 */
	private _checkShaders(lamps: ShamashLamps): void {
		const { filteringQuality } = this.shadowsConfiguration;

		// Most of the functions of the shaders are the same for all the containers they read, and they have a single block.
		const containers = this.getScene().lights.filter((light): light is Shamash => light instanceof Shamash);
		const isBlockUsed = lamps.canUseBlock && containers.length === 1;
		const isCutoffUsed = containers.some((container) => container._getCutoff() > 0);

		this._checkMaterials();

		if (isBlockUsed) {
			lamps.createBlock();
		}

		if (
			this._isTransparencySkipped !== this._canSkipTransparency ||
			this._isBlockUsed !== isBlockUsed ||
			this._isCutoffUsed !== isCutoffUsed ||
			(this._shadows && this._filteringQuality !== filteringQuality)
		) {
			this._isTransparencySkipped = this._canSkipTransparency;
			this._isBlockUsed = isBlockUsed;
			this._isCutoffUsed = isCutoffUsed;
			this._filteringQuality = filteringQuality;
			this._updateMaterials();
		}
	}

	/**
	 * Looks for what the materials need: as soon as there are more or less of them, else from time to time as a scene may have hundreds of them.
	 */
	private _checkMaterials(): void {
		const { materials } = this.getScene();

		if (this._checkedMaterialsCount === materials.length && ++this._checkedMaterialsFrames % checkMaterialsFramesCount !== 0) {
			return;
		}

		this._checkedMaterialsCount = materials.length;
		this._isRangeUsed = false;
		this._canSkipTransparency = true;

		for (const material of materials) {
			if (!unlitMaterials.includes(material.getClassName())) {
				this._isRangeUsed ||= isUsingRange(material);
				this._canSkipTransparency &&= transparentAlphaModes.includes(material.alphaMode);
			}
		}
	}
}
