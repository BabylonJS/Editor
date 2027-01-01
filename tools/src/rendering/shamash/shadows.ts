import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Observer } from "@babylonjs/core/Misc/observable";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Light } from "@babylonjs/core/Lights/light";
import { ShadowLight } from "@babylonjs/core/Lights/shadowLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer";
import { Effect } from "@babylonjs/core/Materials/effect";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";

import { rebindMaterials } from "./rebind";
import { ShamashAtlas, IShamashTile } from "./atlas";
import { IShamashCaster, IShamashCasterGroup, ShamashCasters } from "./casters";
import { ShamashDepthRenderer } from "./depth-renderer";
import { IShamashShadowsSource, ShamashShadowGenerator } from "./generator";
import { shamashValuesPerRow } from "./lamps-texture";
import { IShamashShadowsWriter, ShamashLamps } from "./lamps";
import { shamashRowsPerLight } from "./shadow-functions";
import {
	IShamashConfiguration,
	IShamashLightConfiguration,
	maxShamashResolution,
	minShamashResolution,
	normalizeShamashLightConfiguration,
	ShamashFilteringQuality,
	shamashMetadataKey,
} from "./types";
import {
	findShamashCubeSides,
	getShamashCubeView,
	getShamashGuard,
	getShamashInnerShare,
	getShamashSpotView,
	getShamashVisibility,
	IShamashView,
	packShamashTile,
	shamashDarknessShare,
	shamashFilterRadius,
	ShamashLayerPacker,
	shamashLayerSize,
	shamashMaxSingleTileAngle,
	shamashSoftnessSteps,
	shamashTileUnit,
	ShamashVisibility,
} from "./views";

/**
 * Defines the least share of the light received by a mesh that moves a light must give for the shadow of this mesh to be drawn. Under
 * this nobody sees it.
 */
const minLightShare = 0.05;

/**
 * Defines the number of lights that always draw the shadow of a mesh that moves, whatever their share: those that light it the most.
 */
const mainLightsCount = 2;

/**
 * Defines how much more a light counts when it was already chosen for the previous frame, so the last ones don't come and go.
 */
const keptLightFactor = 1.3;

/**
 * Defines the length, in number of times the size of what casts it, over which the shadow of a mesh that moves is not looked for.
 */
const maxShadowLength = 12;

/**
 * Defines how much bigger the sphere of a deformed mesh is considered to be until it is brought up to date: it is the one of another pose.
 */
const roughSphereScale = 1.5;

/**
 * Defines the number of frames to wait for the shaders and the textures of the meshes before drawing the ones that are ready.
 */
const maxWaitFramesCount = 300;

/**
 * Defines the number of frames between two updates of the list of the meshes that cast shadows, which nothing draws.
 */
const listFramesCount = 16;

/**
 * Defines the number of frames between two tries to give room to the lights that have none.
 */
const roomCheckFramesCount = 30;

/**
 * Defines the size of the tiles, and the range of the lights in number of times the distance under which nothing casts shadows, over which
 * 16 bits per texel are not enough: the lights would go through the foot of the walls that are far from them.
 */
const maxLowPrecisionTileSize = 512;
const maxLowPrecisionRange = 1000;

/**
 * Defines the number of texels drawn around each texel of the shadows by the hardware filtering, whatever the filtering quality.
 */
const hardwareFilterReach = 0.85;

/**
 * Defines what must be known of a light to draw its shadows and to use them.
 */
interface IShamashLightState {
	light: ShadowLight;
	/**
	 * Defines wether or not the light was found in the container, and generates shadows, in the current frame.
	 */
	isUsed: boolean;
	/**
	 * Defines the last values of its configuration, and what they mean once normalized.
	 */
	data: Partial<IShamashLightConfiguration> | null;
	configuration: IShamashLightConfiguration | null;
	/**
	 * Defines the index, among the lights of the container, at which its shadows were last written. -1 if they never were.
	 */
	index: number;

	/**
	 * Defines wether or not the light is a spot light drawn in a single tile, instead of six.
	 */
	isSingle: boolean;
	size: number;
	near: number;
	reach: number;
	softness: number;
	innerShare: number;
	darkness: number;

	x: number;
	y: number;
	z: number;
	directionX: number;
	directionY: number;
	directionZ: number;
	angle: number;

	views: IShamashView[];
	/**
	 * Defines the tiles that contain what doesn't move. Empty if there is no room for the light.
	 */
	tiles: IShamashTile[];
	/**
	 * Defines the tiles that must be drawn again: one bit for each.
	 */
	stale: number;
	/**
	 * Defines wether or not all the tiles are wrong because the light itself isn't where it was.
	 */
	hasMoved: boolean;
	/**
	 * Defines wether or not all the tiles have been drawn at least once.
	 */
	isDrawn: boolean;
	lastDrawnFrame: number;
	waitedFrames: number;

	/**
	 * Defines the addresses of the tiles that contain what moves, -1 for the sides through which nothing that moves is seen.
	 */
	movingTiles: number[];
	/**
	 * Defines the size of these tiles, which is smaller than the size of the others when there isn't enough room.
	 */
	movingSize: number;
	/**
	 * Defines the sides through which something that moves is seen: one bit for each.
	 */
	movingSides: number;
	/**
	 * Defines how much the shadows of what moves are expected to be seen.
	 */
	movingWorth: number;
	wasMoving: boolean;
	/**
	 * Defines what moves and whose shadows are drawn: the casters and, for each of them, the index of its copy and the sides through which it
	 * is seen.
	 */
	movers: IShamashCaster[];
	moverCopies: number[];
	moverSides: number[];

	/**
	 * Defines how much light it gives.
	 */
	strength: number;
	distanceToCamera: number;

	/**
	 * Defines the meshes that emit light and that are around the light, and the frame at which they were looked for.
	 */
	bulbs: IShamashCaster[];
	bulbsFrame: number;
}

/**
 * Draws and stores the shadows of the lights of a clustered light container.
 *
 * What is seen from each light is drawn once in an atlas, then only drawn again where something has changed. The meshes that move are
 * drawn each frame in tiles of their own, for the few lights whose shadows of them can be seen. The materials use the darkest of both.
 */
export class ShamashShadows implements IShamashShadowsSource, IShamashShadowsWriter {
	/**
	 * Defines the reference to the clustered light container.
	 */
	public readonly container: ClusteredLightContainer;
	/**
	 * Defines the reference to the shadow generator given to the materials.
	 */
	public readonly generator: ShamashShadowGenerator;
	/**
	 * Defines the reference to the registry of the meshes that cast shadows.
	 */
	public readonly casters: ShamashCasters;

	/**
	 * Defines wether or not the materials must not be compiled with the shadows anymore. Those that are read them as they were in the meantime.
	 */
	public areStopped: boolean = false;
	/**
	 * Defines the scale applied to the resolution of all the shadows.
	 */
	public resolutionScale: number = 1;

	/**
	 * Gets the statistics of the last frame.
	 */
	public readonly statistics = {
		/**
		 * Defines the number of lights that generate shadows.
		 */
		lights: 0,
		/**
		 * Defines the number of lights that should generate shadows but that have no room for them.
		 */
		refusedLights: 0,
		/**
		 * Defines the number of tiles drawn in the last frame for what doesn't move.
		 */
		tiles: 0,
		/**
		 * Defines the number of tiles drawn in the last frame for what moves.
		 */
		movingTiles: 0,
		/**
		 * Defines the number of draw calls of the last frame.
		 */
		drawCalls: 0,
		/**
		 * Defines the amount of memory, in bytes, used on the GPU.
		 */
		memorySize: 0,
	};

	private _scene: Scene;
	private _engine: AbstractEngine;
	private _lamps: ShamashLamps;
	private _configuration: IShamashConfiguration;

	private _atlas: ShamashAtlas;
	private _renderer: ShamashDepthRenderer;
	private _shadowMap: RenderTargetTexture;
	private _packer: ShamashLayerPacker = new ShamashLayerPacker();

	private _states: IShamashLightState[] = [];
	private _statesByLight: Map<Light, IShamashLightState> = new Map();
	private _refusedLights: Set<Light> = new Set();
	private _unavailableGroups: WeakSet<IShamashCasterGroup> = new WeakSet();

	private _listedMeshes: AbstractMesh[] = [];
	private _listFrame: number = -listFramesCount;

	/**
	 * Defines what doesn't move and is seen from the light being drawn, by its place among all that doesn't move, and how it is seen: how it is
	 * seen through its tile for a light that has a single one, else the sides through which it is.
	 */
	private _foundCopies: number[] = [];
	private _foundVisibilities: number[] = [];

	/**
	 * Defines the lights that can draw what moves: position, reach and strength of each, one after the other.
	 */
	private _movingLights: IShamashLightState[] = [];
	private _movingLightsData: Float64Array = new Float64Array(0);
	private _receivedLights: number[] = [];
	private _receivedStrengths: number[] = [];

	private _frame: number = 0;
	private _lastSceneFrame: number = -1;
	/**
	 * Defines the number of times all that is needed to draw the shadows was asked for: once per frame, or each time it is waited for.
	 */
	private _readinessCheck: number = 0;
	private _hasDrawn: boolean = false;
	private _hasMovers: boolean = false;
	private _roomMayExist: boolean = true;

	private _memoryLimit: number;
	private _lightBodyRadius: number;

	private _onContextRestoredObserver: Observer<AbstractEngine> | null;

	/**
	 * Constructor.
	 * @param container defines the reference to the clustered light container.
	 * @param lamps defines the reference to what writes the lights of the container.
	 * @param configuration defines the reference to the configuration of the shadows. Its modifications are applied on the next frame.
	 */
	public constructor(container: ClusteredLightContainer, lamps: ShamashLamps, configuration: IShamashConfiguration) {
		const scene = container.getScene();

		this.container = container;

		this._scene = scene;
		this._engine = scene.getEngine();
		this._lamps = lamps;
		this._configuration = configuration;

		this._memoryLimit = configuration.memoryLimit;
		this._lightBodyRadius = configuration.lightBodyRadius;

		this._atlas = new ShamashAtlas(this._engine);
		this._renderer = new ShamashDepthRenderer(scene);
		this._shadowMap = this._createShadowMap();

		this.generator = new ShamashShadowGenerator(this);
		this.casters = new ShamashCasters(
			scene,
			(x, y, z, radius) => {
				for (const state of this._states) {
					state.stale |= getSides(state, x, y, z, radius);
				}
			},
			(x, y, z, radius) => this._states.some((state) => getSides(state, x, y, z, radius) !== 0)
		);

		this._onContextRestoredObserver = this._engine.onContextRestoredObservable.add(() => this._atlas.release());
	}

	/**
	 * Gets the reference to the texture that contains what is seen from the lights. Its render list contains the meshes that cast shadows.
	 */
	public get shadowMap(): RenderTargetTexture {
		return this._shadowMap;
	}

	/**
	 * Gets the quality of the filtering applied on the edges of the shadows.
	 */
	public get filteringQuality(): ShamashFilteringQuality {
		return this._configuration.filteringQuality;
	}

	/**
	 * Gets what is removed from the depths before comparing them, for the precision of the texture.
	 */
	public get depthPrecision(): number {
		return this._atlas.isHighPrecision ? 1e-6 : 2.5e-5;
	}

	/**
	 * Has all that is seen from the lights drawn again. To be called when the vertices of a mesh that doesn't move were modified in place,
	 * which can't be known otherwise.
	 */
	public refresh(): void {
		this._states.forEach((state) => (state.stale = getAllSides(state)));
	}

	/**
	 * Makes sure the texture that contains what is seen from the lights exists, even if nothing is drawn in it yet: the materials can't be
	 * drawn without it.
	 */
	public prepareShadowMap(): void {
		if (!this._atlas.renderTarget && this._atlas.prepare()) {
			this._onAtlasCreated();
		}
	}

	/**
	 * Waits until all that is needed to draw the shadows is ready, so all of them are drawn on the next frame.
	 */
	public async whenReadyAsync(): Promise<void> {
		for (let i = 0; i < maxWaitFramesCount && !this._scene.isDisposed; ++i) {
			// What is loaded depends on where the lights are.
			this._updateLights(this._scene.activeCamera);
			++this._readinessCheck;

			if (this.casters.checkAll() && this._areReady(this.casters.all)) {
				break;
			}

			await new Promise<void>((resolve) => setTimeout(resolve, 16));
		}

		this._updateRenderList();
	}

	/**
	 * Draws the shadows. To be called for each camera that renders the scene, before anything reads the shadows.
	 * @param camera defines the reference to the camera.
	 */
	public update(camera: Camera): void {
		this._renderer.clear();

		// What doesn't move doesn't depend on the camera: it is done once per frame.
		const sceneFrame = this._scene.getFrameId();
		if (sceneFrame !== this._lastSceneFrame) {
			this._lastSceneFrame = sceneFrame;
			++this._frame;
			++this._readinessCheck;

			this._applyConfiguration();
			this._updateLights(camera);
			this.casters.update();
			this._updateRenderList();

			if (this._atlas.prepare()) {
				this._onAtlasCreated();
			}

			this.statistics.tiles = this._drawStillCasters();
		}

		if (this._atlas.renderTarget) {
			this.statistics.movingTiles = this._drawMovingCasters(camera);
			this._renderer.render(this._atlas.renderTarget);
		}

		this.statistics.lights = this._states.length;
		this.statistics.refusedLights = this._refusedLights.size;
		this.statistics.drawCalls = this._renderer.statistics.drawCalls;
		this.statistics.memorySize = this._atlas.memorySize;
	}

	/**
	 * Writes what the materials need to know about the shadows of the lights that generate some. What it is is explained where it is read:
	 * @see shamashFunctions
	 * @param data defines the reference to the data of the texture that contains the lights, which are already in it.
	 * @param lights defines the list of lights, in the order they are stored in the texture.
	 */
	public writeLights(data: Float32Array, lights: readonly Light[]): void {
		for (let i = 0, length = lights.length; i < length; ++i) {
			const state = this._statesByLight.get(lights[i]);
			if (!state?.isDrawn) {
				continue;
			}

			const at = (this._lamps.firstRow + i * shamashRowsPerLight) * shamashValuesPerRow;

			state.index = i;
			data[at + 3] = Math.abs(data[at + 3]);
			this._writeShadows(data, at + 8, state);
		}
	}

	private _writeShadows(data: Float32Array, at: number, state: IShamashLightState): void {
		const { size, movingSize, isSingle, tiles, movingTiles, innerShare } = state;
		const { spread, right, up, ahead } = state.views[0];

		// The sides of what is seen from a light drawn in a single tile are already as long as they must be.
		const scale = (isSingle ? 0.5 : 0.5 * innerShare) / shamashLayerSize;
		const darkness = state.darkness * shamashDarknessShare;

		data[at] = isSingle ? -scale * size : scale * size;
		data[at + 1] = state.near * (1 + this._configuration.depthBias);
		data[at + 2] = state.softness / shamashLayerSize;
		data[at + 3] = (this._getNormalOffset(state.softness) * 2) / (Math.min(size, movingSize) * spread);

		for (let side = 0, to = at + 4; side < tiles.length; ++side, to += 4) {
			const { x, y, layer } = tiles[side];

			data[to] = (x + size / 2) / shamashLayerSize;
			data[to + 1] = (y + size / 2) / shamashLayerSize;
			data[to + 2] = layer + darkness;
			data[to + 3] = movingTiles[side];
		}

		if (isSingle) {
			for (let axis = 0; axis < 3; ++axis) {
				data[at + 8 + axis] = right[axis] * spread;
				data[at + 12 + axis] = up[axis] * spread;
				data[at + 16 + axis] = ahead[axis];
			}
		}

		data[at + 28] = scale * movingSize;
		data[at + 29] = movingSize / 2 / shamashLayerSize;
	}

	/**
	 * Returns wether or not the given light generates shadows. They may not be drawn yet, or there may be no room for them.
	 * @param light defines the reference to the light.
	 */
	public hasLight(light: Light): boolean {
		return this._statesByLight.has(light);
	}

	/**
	 * Returns the index to give to `getShamashLight` to read the shadows of a light, or -1 if there are none to read. It is only valid
	 * for the current frame: the lights are sorted for each camera.
	 * @param light defines the reference to the light.
	 */
	public getLightIndex(light: Light): number {
		const state = this._lamps.texture ? this._statesByLight.get(light) : undefined;
		return state?.isDrawn ? state.index : -1;
	}

	/**
	 * Gives the shadows to an effect that isn't the one of a material and that calls `getShamashLight` by itself.
	 * @param effect defines the reference to the effect.
	 * @param names defines the names, in the effect, of the texture of the lights, of the texture of the shadows and of their information.
	 */
	public bindToEffect(effect: Effect, names: { lights: string; atlas: string; info: string }): void {
		this.prepareShadowMap();

		effect.setTexture(names.lights, this._lamps.texture);
		effect.setDepthStencilTexture(names.atlas, this._shadowMap);
		effect.setFloat4(names.info, this._lamps.firstRow, this.depthPrecision, 0, 0);
	}

	/**
	 * Disposes the shadows.
	 */
	public dispose(): void {
		this._engine.onContextRestoredObservable.remove(this._onContextRestoredObserver);

		this.casters.dispose();
		this._renderer.dispose();

		this._setRenderTarget(null);
		this._shadowMap.dispose();
		this._atlas.dispose();

		this._states = [];
		this._statesByLight.clear();
		this._refusedLights.clear();
	}

	/**
	 * The materials know the shadows as render target textures. This one is never rendered by itself: it only gives them the atlas.
	 */
	private _createShadowMap(): RenderTargetTexture {
		const shadowMap = new RenderTargetTexture("ShamashShadowMap", { width: shamashLayerSize, height: shamashLayerSize }, this._scene, {
			delayAllocation: true,
			generateDepthBuffer: false,
		});

		shadowMap.wrapU = Texture.CLAMP_ADDRESSMODE;
		shadowMap.wrapV = Texture.CLAMP_ADDRESSMODE;
		shadowMap.anisotropicFilteringLevel = 1;
		shadowMap.renderList = [];

		return shadowMap;
	}

	private _setRenderTarget(renderTarget: RenderTargetWrapper | null): void {
		(this._shadowMap as unknown as { _renderTarget: RenderTargetWrapper | null })._renderTarget = renderTarget;
	}

	/**
	 * Applies the modifications of the configuration that have an impact on what is already drawn.
	 */
	private _applyConfiguration(): void {
		const { memoryLimit, lightBodyRadius } = this._configuration;

		if (this._memoryLimit !== memoryLimit) {
			this._memoryLimit = memoryLimit;

			this._refusedLights.clear();
			this._roomMayExist = true;
		}

		if (this._lightBodyRadius !== lightBodyRadius) {
			this._lightBodyRadius = lightBodyRadius;
			this.refresh();
		}
	}

	private _updateRenderList(): void {
		const hadMeshes = this._listedMeshes.length > 0;
		const hasMeshes = this.casters.meshesCount > 0;

		// Meshes that come and go must not have the list made again each frame: only wether or not it is empty matters right now.
		if (hadMeshes === hasMeshes && this._frame - this._listFrame < listFramesCount) {
			return;
		}

		this._listFrame = this._frame;

		const { meshes } = this.casters;
		if (this._listedMeshes === meshes) {
			return;
		}

		this._listedMeshes = meshes;

		// A copy: this list is often modified directly for the shadow maps of the other lights.
		this._shadowMap.renderList = meshes.slice();

		// The materials don't read the shadows of a light that has nothing to draw.
		if (hadMeshes !== hasMeshes) {
			this.container._markMeshesAsLightDirty();
		}
	}

	private _onAtlasCreated(): void {
		this._setRenderTarget(this._atlas.renderTarget);
		rebindMaterials(this._scene);

		this._hasDrawn = false;
		this._states.forEach((state) => {
			state.stale = getAllSides(state);
			state.isDrawn = false;
		});
	}

	/**
	 * Returns how far off its surface a point is moved before being tested, in texels: what the filter reads around it is the surface
	 * itself, a bit closer to the light, which would shade itself otherwise.
	 */
	private _getNormalOffset(softness: number): number {
		const { normalBias, filteringQuality } = this._configuration;
		const reach = filteringQuality === ShamashFilteringQuality.Low ? 0 : filteringQuality === ShamashFilteringQuality.Medium ? shamashFilterRadius : 1;

		return normalBias * (hardwareFilterReach + reach * softness);
	}

	/**
	 * Follows the lights: those that start or stop generating shadows, those that move and those that are modified.
	 */
	private _updateLights(camera: Camera | null): void {
		let count = 0;
		let areWaiting = false;

		for (const light of this.container.lights) {
			const data = light.metadata?.[shamashMetadataKey] as Partial<IShamashLightConfiguration> | undefined;
			if (!data?.generateShadows) {
				continue;
			}

			let state = this._statesByLight.get(light);
			if (!state) {
				state = createLightState(light as ShadowLight);
				this._states.push(state);
				this._statesByLight.set(light, state);
			}

			state.isUsed = true;
			this._updateLight(state, data, camera);

			++count;
			areWaiting ||= !state.tiles.length;
		}

		const states = this._states;
		if (states.length !== count) {
			this._removeUnusedLights();
		}

		let needsHighPrecision = false;
		for (const state of this._states) {
			state.isUsed = false;
			needsHighPrecision ||= this._needsHighPrecision(state);
		}
		this._atlas.needsHighPrecision = needsHighPrecision;
		this._renderer.isHighPrecision = needsHighPrecision;

		if (this._atlas.exceeds(this._memoryLimit * 1024 * 1024)) {
			this._refusedLights.clear();
			this._states.forEach((state) => this._freeTiles(state));
			this._giveTiles(this._states.slice());
			this._atlas.release();
		} else if (areWaiting && (this._roomMayExist || this._frame % roomCheckFramesCount === 0)) {
			this._giveTiles(this._states.filter((state) => !state.tiles.length));
		}
	}

	private _removeUnusedLights(): void {
		this._states = this._states.filter((state) => {
			if (!state.isUsed) {
				this._freeTiles(state);
				this._statesByLight.delete(state.light);
				this._refusedLights.delete(state.light);
			}

			return state.isUsed;
		});
	}

	private _needsHighPrecision({ light, size, near }: IShamashLightState): boolean {
		// What is lit that far by the lights whose range is not limited is not seen.
		const range = light.range < this.container.maxRange ? light.range : 0;
		return size > maxLowPrecisionTileSize || range > near * maxLowPrecisionRange;
	}

	private _updateLight(state: IShamashLightState, data: Partial<IShamashLightConfiguration>, camera: Camera | null): void {
		const { light } = state;
		const configuration = this._configuration;
		const lightConfiguration = getLightConfiguration(state, data);

		const isTransformed = light.computeTransformedInformation();
		const { x, y, z } = isTransformed ? light.transformedPosition : light.position;

		const isSpot = light.getTypeID() === Light.LIGHTTYPEID_SPOTLIGHT;
		const angle = isSpot ? (light as SpotLight).angle : 0;
		const isSingle = isSpot && angle <= shamashMaxSingleTileAngle;

		// The direction of a light drawn all around it doesn't matter. The point lights have none.
		const direction = isSingle ? (isTransformed ? light.transformedDirection : light.direction) : Vector3.ZeroReadOnly;
		const length = Math.sqrt(direction.x * direction.x + direction.y * direction.y + direction.z * direction.z) || 1;
		const directionX = direction.x / length;
		const directionY = direction.y / length;
		const directionZ = direction.z / length;

		const size = this._getTileSize(lightConfiguration.resolution || configuration.resolution);
		const near = lightConfiguration.nearDistance || configuration.nearDistance;
		const range = Math.min(light.range, this.container.maxRange);
		const reach = configuration.maxDistance > 0 ? Math.min(range, configuration.maxDistance) : range;

		state.softness = Math.round(configuration.softness * lightConfiguration.softness * shamashSoftnessSteps) / shamashSoftnessSteps;
		state.darkness = 1 - (1 - configuration.darkness) * (1 - lightConfiguration.darkness);

		// What moves is drawn through the same views in tiles that can be twice as small.
		const innerShare = getShamashInnerShare(size / 2, getShamashGuard(state.softness));

		const eye = camera?.globalPosition ?? Vector3.ZeroReadOnly;
		state.distanceToCamera = Math.sqrt((x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2);

		if (state.size !== size || state.isSingle !== isSingle) {
			this._freeTiles(state);
		} else if (
			state.x === x &&
			state.y === y &&
			state.z === z &&
			state.directionX === directionX &&
			state.directionY === directionY &&
			state.directionZ === directionZ &&
			state.angle === angle &&
			state.near === near &&
			state.reach === reach &&
			state.innerShare === innerShare
		) {
			return;
		}

		Object.assign(state, { size, isSingle, x, y, z, directionX, directionY, directionZ, angle, near, reach, innerShare });

		state.views = isSingle
			? [getShamashSpotView(state, { x: directionX, y: directionY, z: directionZ }, angle)]
			: Array.from({ length: 6 }, (_, side) => getShamashCubeView(state, side));

		state.stale = getAllSides(state);
		state.hasMoved = true;
		state.waitedFrames = 0;
	}

	private _getTileSize(resolution: number): number {
		const size = 2 ** Math.round(Math.log2(Math.max(1, resolution * this.resolutionScale)));
		return Math.min(maxShamashResolution, Math.max(minShamashResolution, size));
	}

	private _freeTiles(state: IShamashLightState): void {
		this._atlas.free(state.tiles);
		this._roomMayExist = true;

		state.tiles = [];
		state.isDrawn = false;
	}

	/**
	 * Gives tiles to the lights that have none. Once the memory limit is reached, the lights that are the closest to the camera take the
	 * place of the others.
	 */
	private _giveTiles(waiting: IShamashLightState[]): void {
		const memoryLimit = this._memoryLimit * 1024 * 1024;

		waiting.sort((a, b) => a.distanceToCamera - b.distanceToCamera);

		for (const state of waiting) {
			const count = state.isSingle ? 1 : 6;

			let tiles = this._atlas.allocate(state.size, count, memoryLimit);
			while (!tiles) {
				const furthest = this._findFurthestLight(state.distanceToCamera * keptLightFactor);
				if (!furthest) {
					break;
				}

				this._freeTiles(furthest);
				this._refuse(furthest.light);

				tiles = this._atlas.allocate(state.size, count, memoryLimit);
			}

			if (!tiles) {
				this._refuse(state.light);
				continue;
			}

			this._refusedLights.delete(state.light);

			state.tiles = tiles;
			state.stale = getAllSides(state);
			state.waitedFrames = 0;
			state.movingTiles = new Array(count).fill(-1);
			state.movingSize = state.size;
		}

		// The room that was freed to make some is already taken.
		this._roomMayExist = false;
	}

	private _findFurthestLight(minDistance: number): IShamashLightState | null {
		let furthest: IShamashLightState | null = null;

		for (const state of this._states) {
			if (state.tiles.length && state.distanceToCamera > (furthest?.distanceToCamera ?? minDistance)) {
				furthest = state;
			}
		}

		return furthest;
	}

	private _refuse(light: Light): void {
		if (!this._refusedLights.size) {
			console.warn(`Shamash: the shadows of all the lights don't fit in ${this._memoryLimit} MB. The lights that are the furthest from the camera generate none.`);
		}

		this._refusedLights.add(light);
	}

	/**
	 * Draws again the tiles where something that doesn't move has changed, within the budget of the frame.
	 * @returns the number of tiles that are drawn.
	 */
	private _drawStillCasters(): number {
		if (!this._states.some((state) => state.stale && state.tiles.length)) {
			return 0;
		}

		const stale = this._states.filter((state) => state.stale && state.tiles.length);
		stale.sort((a, b) => this._getUrgency(b) - this._getUrgency(a));

		const budget = this._hasDrawn ? this._configuration.maxUpdatesPerFrame : Infinity;
		const drawnTiles: Set<IShamashTile> = new Set();
		let isComplete = true;

		for (const state of stale) {
			if (drawnTiles.size > 0 && drawnTiles.size >= budget) {
				break;
			}

			this._findStillCopies(state);
			if (!this._areFoundCopiesReady()) {
				if (++state.waitedFrames < maxWaitFramesCount) {
					isComplete = false;
					continue;
				}

				this._ignoreUnavailableGroups();
			}

			// The shadows of a light that has moved would be torn if its tiles weren't drawn all together.
			const isWhole = state.hasMoved || !state.isDrawn;

			for (let side = 0; side < state.tiles.length; ++side) {
				const bit = 1 << side;
				if (!(state.stale & bit) || (!isWhole && drawnTiles.size > 0 && drawnTiles.size >= budget)) {
					continue;
				}

				this._addFoundCopies(state, side);

				state.stale &= ~bit;
				drawnTiles.add(state.tiles[side]);
			}

			state.isDrawn = true;
			state.lastDrawnFrame = this._frame;

			if (!state.stale) {
				state.hasMoved = false;
				state.waitedFrames = 0;
			}
		}

		this._hasDrawn ||= isComplete;
		this._clearWholeLayers(drawnTiles);

		return drawnTiles.size;
	}

	/**
	 * First the lights whose shadows are wrong everywhere, the closest to the camera or those that have been waiting for long.
	 */
	private _getUrgency(state: IShamashLightState): number {
		const worth = (this._frame - state.lastDrawnFrame) / (1 + state.distanceToCamera / 1000);
		return state.hasMoved || !state.isDrawn ? worth + 1e6 : worth;
	}

	/**
	 * Clearing a layer costs less than clearing its tiles one by one: done when none of the others must be kept.
	 */
	private _clearWholeLayers(drawnTiles: Set<IShamashTile>): void {
		const keptLayers: Set<number> = new Set();
		this._states.forEach(({ tiles, isDrawn }) => {
			tiles.forEach((tile) => {
				if (isDrawn && !drawnTiles.has(tile)) {
					keptLayers.add(tile.layer);
				}
			});
		});

		drawnTiles.forEach(({ layer }) => {
			if (!keptLayers.has(layer)) {
				this._renderer.clearLayer(layer);
			}
		});
	}

	/**
	 * Finds what doesn't move and is seen from a light that must be drawn again.
	 */
	private _findStillCopies(state: IShamashLightState): void {
		const { still } = this.casters;

		const found = this._foundCopies;
		const visibilities = this._foundVisibilities;
		found.length = 0;
		visibilities.length = 0;

		if (state.isSingle) {
			still.findInView(state.views[0], found, visibilities);
		} else {
			still.findInCube(state, state.stale, found, visibilities);
		}

		// What is a part of the lamp itself doesn't hide its light.
		const hasBulbs = this._getBulbs(state).length > 0;

		let kept = 0;
		for (let i = 0; i < found.length; ++i) {
			const index = found[i];
			if (!(hasBulbs ? this._isBody(state, still.casters[index], still.copies[index]) : isAround(state, still.spheres, index, this._lightBodyRadius))) {
				found[kept] = index;
				visibilities[kept] = visibilities[i];
				++kept;
			}
		}

		found.length = kept;
		visibilities.length = kept;
	}

	/**
	 * Draws, in a tile of a light, what was found that is seen through it.
	 */
	private _addFoundCopies(state: IShamashLightState, side: number): void {
		const { spheres, worlds, groups } = this.casters.still;

		const view = state.views[side];
		const tileIndex = this._renderer.addTile(state.tiles[side], view);

		for (let i = 0, length = this._foundCopies.length; i < length; ++i) {
			const index = this._foundCopies[i];

			let visibility: ShamashVisibility = this._foundVisibilities[i];
			if (!state.isSingle) {
				const at = index * 4;
				visibility = visibility & (1 << side) ? getShamashVisibility(view, spheres[at], spheres[at + 1], spheres[at + 2], spheres[at + 3]) : ShamashVisibility.Outside;
			}

			if (visibility !== ShamashVisibility.Outside) {
				this._renderer.addTriangles(tileIndex, groups[index], visibility, spheres, worlds, index);
			}
		}
	}

	private _areFoundCopiesReady(): boolean {
		const { groups } = this.casters.still;

		let areReady = true;
		for (const index of this._foundCopies) {
			areReady = this._isGroupReady(groups[index]) && areReady;
		}

		return areReady;
	}

	/**
	 * Asks for all that is needed to draw the given casters, and returns wether or not it is ready.
	 */
	private _areReady(casters: readonly IShamashCaster[]): boolean {
		let areReady = true;
		for (const caster of casters) {
			areReady = this._isReady(caster) && areReady;
		}

		return areReady;
	}

	private _isReady({ groups }: IShamashCaster): boolean {
		let isReady = true;
		for (const group of groups) {
			isReady = this._isGroupReady(group) && isReady;
		}

		return isReady;
	}

	private _isGroupReady(group: IShamashCasterGroup): boolean {
		if (group.readinessCheck !== this._readinessCheck && (group.readyFor !== this._renderer.directFormat || group.deformedMesh)) {
			group.readinessCheck = this._readinessCheck;
			group.isReady = this._renderer.isReady(group) || this._unavailableGroups.has(group);
		}

		return group.isReady;
	}

	/**
	 * What isn't ready after all this time (a texture that can't be loaded, etc.) is not waited for anymore.
	 */
	private _ignoreUnavailableGroups(): void {
		const { groups } = this.casters.still;

		for (const index of this._foundCopies) {
			if (!this._renderer.isReady(groups[index])) {
				this._unavailableGroups.add(groups[index]);
			}
		}
	}

	/**
	 * Returns wether or not a mesh is a part of a lamp: the light is inside its bulb, or against it, and would be hidden by it. When the
	 * bulb emits light, the small meshes that share its origin are the other parts of the same lamp.
	 */
	private _isBody(state: IShamashLightState, caster: IShamashCaster, copy: number): boolean {
		const bodyRadius = this._lightBodyRadius;
		if (caster.spheres[copy * 4 + 3] > bodyRadius * 2) {
			return false;
		}

		if (isAround(state, caster.spheres, copy, bodyRadius)) {
			return true;
		}

		for (const bulb of this._getBulbs(state)) {
			if (bulb !== caster && isAtSamePlace(bulb, caster)) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Returns the meshes that emit light and that are around a light. Most of the lights have one at most.
	 */
	private _getBulbs(state: IShamashLightState): readonly IShamashCaster[] {
		if (state.bulbsFrame !== this._frame) {
			state.bulbsFrame = this._frame;
			state.bulbs.length = 0;

			for (const caster of this.casters.glowing) {
				if (caster.count > 0 && isAround(state, caster.spheres, 0, this._lightBodyRadius)) {
					state.bulbs.push(caster);
				}
			}
		}

		return state.bulbs;
	}

	/**
	 * Draws the meshes that move, for the lights whose shadows of them can be seen by the camera.
	 * @returns the number of tiles that are drawn.
	 */
	private _drawMovingCasters(camera: Camera): number {
		// Nothing moves most of the time.
		const hadMovers = this._hasMovers;
		this._hasMovers = this._configuration.movingShadows && this.casters.moving.length > 0;
		if (!this._hasMovers && !hadMovers) {
			return 0;
		}

		this._findMovers(camera);

		const states: IShamashLightState[] = [];
		for (const state of this._states) {
			state.wasMoving = state.movingWorth > 0;
			state.movingTiles.fill(-1);
			state.movingSize = state.size;

			if (state.wasMoving) {
				states.push(state);
			}
		}

		if (!states.length) {
			return 0;
		}

		const tilesCount = this._placeMovingTiles(states);
		this._renderer.clearLayer(0);

		return tilesCount;
	}

	private _findMovers(camera: Camera): void {
		const lights = this._movingLights;
		lights.length = 0;

		for (const state of this._states) {
			state.movingWorth = 0;
			state.movingSides = 0;
			state.movers.length = 0;
			state.moverCopies.length = 0;
			state.moverSides.length = 0;

			state.strength = state.isDrawn ? getLightStrength(state.light) : 0;
			if (state.strength > 0) {
				lights.push(state);
			}
		}

		if (!this._hasMovers || !lights.length) {
			return;
		}

		if (this._movingLightsData.length < lights.length * 5) {
			this._movingLightsData = new Float64Array(lights.length * 10);
		}

		lights.forEach(({ x, y, z, reach, strength }, index) => {
			this._movingLightsData[index * 5] = x;
			this._movingLightsData[index * 5 + 1] = y;
			this._movingLightsData[index * 5 + 2] = z;
			this._movingLightsData[index * 5 + 3] = reach;
			this._movingLightsData[index * 5 + 4] = strength;
		});

		const eye = camera.globalPosition;
		const maxDistance = this._configuration.movingShadowsDistance || Infinity;

		for (const caster of this.casters.moving) {
			// Asked for here, and drawn as soon as it is ready.
			this._isReady(caster);

			for (let copy = 0; copy < caster.count; ++copy) {
				if (caster.isDeformed) {
					if (!this._isMoverSeen(caster, copy, eye, maxDistance)) {
						continue;
					}

					this.casters.refine(caster);
				}

				this._findMoverLights(caster, copy, eye, maxDistance);
			}
		}
	}

	/**
	 * Returns wether or not a shadow of a deformed mesh may be seen. Its sphere isn't up to date: bringing it so is what must be avoided.
	 */
	private _isMoverSeen({ spheres }: IShamashCaster, copy: number, eye: Vector3, maxDistance: number): boolean {
		const x = spheres[copy * 4];
		const y = spheres[copy * 4 + 1];
		const z = spheres[copy * 4 + 2];
		const radius = spheres[copy * 4 + 3] * roughSphereScale;

		const maxReach = maxDistance + radius;
		if ((x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2 > maxReach * maxReach) {
			return false;
		}

		return this._movingLights.some((state) => {
			const reach = state.reach + radius;
			return (x - state.x) ** 2 + (y - state.y) ** 2 + (z - state.z) ** 2 < reach * reach && this._isShadowInView(state, x, y, z, radius);
		});
	}

	/**
	 * Finds the lights whose shadow of a mesh that moves must be drawn: those that light it the most, if this shadow can be seen.
	 */
	private _findMoverLights(caster: IShamashCaster, copy: number, eye: Vector3, maxDistance: number): void {
		const x = caster.spheres[copy * 4];
		const y = caster.spheres[copy * 4 + 1];
		const z = caster.spheres[copy * 4 + 2];
		const radius = caster.spheres[copy * 4 + 3];

		const distance = Math.sqrt((x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2);
		if (distance - radius > maxDistance) {
			return;
		}

		const data = this._movingLightsData;
		const received = this._receivedLights;
		const strengths = this._receivedStrengths;

		let count = 0;
		let total = 0;

		for (let i = 0, at = 0, length = this._movingLights.length; i < length; ++i, at += 5) {
			const wayX = x - data[at];
			const wayY = y - data[at + 1];
			const wayZ = z - data[at + 2];
			const reach = data[at + 3] + radius;

			const squaredDistance = wayX * wayX + wayY * wayY + wayZ * wayZ;
			if (squaredDistance >= reach * reach) {
				continue;
			}

			const strength = data[at + 4] / (squaredDistance + radius * radius + 1);
			total += strength;

			// From the strongest to the weakest.
			let place = count++;
			for (; place > 0 && strengths[place - 1] < strength; --place) {
				strengths[place] = strengths[place - 1];
				received[place] = received[place - 1];
			}

			strengths[place] = strength;
			received[place] = i;
		}

		for (let i = 0; i < count; ++i) {
			const share = strengths[i] / total;
			if (i >= mainLightsCount && share < minLightShare) {
				break;
			}

			const state = this._movingLights[received[i]];

			const sides = getSides(state, x, y, z, radius);
			if (!sides || this._isBody(state, caster, copy) || !this._isShadowInView(state, x, y, z, radius)) {
				continue;
			}

			state.movingSides |= sides;
			state.movingWorth += (share * (state.wasMoving ? keptLightFactor : 1)) / (1 + distance / 500);

			state.movers.push(caster);
			state.moverCopies.push(copy);
			state.moverSides.push(sides);
		}
	}

	/**
	 * Returns wether or not what is behind something, for a light, can be in the view of the camera.
	 */
	private _isShadowInView(state: IShamashLightState, x: number, y: number, z: number, radius: number): boolean {
		const wayX = x - state.x;
		const wayY = y - state.y;
		const wayZ = z - state.z;

		const distance = Math.max(1e-3, Math.sqrt(wayX * wayX + wayY * wayY + wayZ * wayZ));
		const length = Math.max(0, Math.min(state.reach - distance, radius * maxShadowLength));

		// The sphere that surrounds what casts the shadow and the shadow itself, which widens with the distance.
		const middle = length / 2 / distance;
		const middleX = x + wayX * middle;
		const middleY = y + wayY * middle;
		const middleZ = z + wayZ * middle;
		const around = length / 2 + radius * Math.min(3, 1 + length / distance);

		for (const { normal, d } of this._scene.frustumPlanes) {
			if (normal.x * middleX + normal.y * middleY + normal.z * middleZ + d < -around) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Shares the layer that is drawn each frame between the lights that see something that moves. When there isn't enough room, those whose
	 * shadows are the least seen are drawn twice as small, then not at all.
	 * @returns the number of tiles that are drawn.
	 */
	private _placeMovingTiles(states: IShamashLightState[]): number {
		states.sort((a, b) => b.movingWorth - a.movingWorth);

		const getArea = (state: IShamashLightState) => countBits(state.movingSides) * state.movingSize ** 2;
		let excess = states.reduce((area, state) => area + getArea(state), 0) - shamashLayerSize ** 2;

		for (let i = states.length - 1; i >= 0 && excess > 0; --i) {
			if (states[i].movingSize > shamashTileUnit) {
				states[i].movingSize /= 2;
				excess -= getArea(states[i]) * 3;
			}
		}

		while (excess > 0) {
			excess -= getArea(states.pop()!);
		}

		this._packer.reset();
		states.sort((a, b) => b.movingSize - a.movingSize);

		let tilesCount = 0;
		for (const state of states) {
			const size = state.movingSize;

			for (let side = 0; side < state.views.length; ++side) {
				const bit = 1 << side;
				const place = state.movingSides & bit ? this._packer.add(size) : null;
				if (!place) {
					continue;
				}

				// All of them are in the first layer.
				state.movingTiles[side] = packShamashTile(place.x, place.y);
				++tilesCount;

				const index = this._renderer.addTile({ ...place, layer: 0, size }, state.views[side]);
				for (let i = 0; i < state.movers.length; ++i) {
					if (state.moverSides[i] & bit) {
						this._renderer.addCaster(index, state.movers[i], state.moverCopies[i]);
					}
				}
			}
		}

		return tilesCount;
	}
}

function createLightState(light: ShadowLight): IShamashLightState {
	return {
		light,
		isUsed: true,
		data: null,
		configuration: null,
		index: -1,
		isSingle: false,
		size: 0,
		near: 0,
		reach: 0,
		softness: 1,
		innerShare: 1,
		darkness: 0,
		x: 0,
		y: 0,
		z: 0,
		directionX: 0,
		directionY: 0,
		directionZ: 0,
		angle: 0,
		views: [],
		tiles: [],
		stale: 0,
		hasMoved: true,
		isDrawn: false,
		lastDrawnFrame: 0,
		waitedFrames: 0,
		movingTiles: [],
		movingSize: 0,
		movingSides: 0,
		movingWorth: 0,
		wasMoving: false,
		movers: [],
		moverCopies: [],
		moverSides: [],
		strength: 0,
		distanceToCamera: 0,
		bulbs: [],
		bulbsFrame: -1,
	};
}

/**
 * Returns the configuration of a light. Read again only once something in it has changed.
 */
function getLightConfiguration(state: IShamashLightState, data: Partial<IShamashLightConfiguration>): IShamashLightConfiguration {
	const { data: last } = state;

	if (
		!last ||
		last.resolution !== data.resolution ||
		last.softness !== data.softness ||
		last.darkness !== data.darkness ||
		last.nearDistance !== data.nearDistance ||
		last.generateShadows !== data.generateShadows
	) {
		state.data = { ...data };
		state.configuration = normalizeShamashLightConfiguration(data);
	}

	return state.configuration!;
}

function getAllSides(state: IShamashLightState): number {
	return state.isSingle ? 1 : 0b111111;
}

/**
 * Returns the tiles of a light through which a sphere is seen: one bit for each.
 */
function getSides(state: IShamashLightState, x: number, y: number, z: number, radius: number): number {
	const wayX = x - state.x;
	const wayY = y - state.y;
	const wayZ = z - state.z;
	const reach = state.reach + radius;

	if (!state.views.length || wayX * wayX + wayY * wayY + wayZ * wayZ > reach * reach) {
		return 0;
	}

	if (state.isSingle) {
		return getShamashVisibility(state.views[0], x, y, z, radius) === ShamashVisibility.Outside ? 0 : 1;
	}

	return findShamashCubeSides(wayX, wayY, wayZ, radius, state.innerShare);
}

/**
 * Returns wether or not a light is inside a small mesh, or against it.
 */
function isAround(state: IShamashLightState, spheres: Float32Array, index: number, bodyRadius: number): boolean {
	const radius = spheres[index * 4 + 3];
	if (radius >= bodyRadius) {
		return false;
	}

	const x = spheres[index * 4] - state.x;
	const y = spheres[index * 4 + 1] - state.y;
	const z = spheres[index * 4 + 2] - state.z;
	const reach = radius + bodyRadius / 4;

	return x * x + y * y + z * z < reach * reach;
}

/**
 * Returns wether or not the origins of two meshes are at the same place, to within a tenth of a unit.
 */
function isAtSamePlace({ worlds: a }: IShamashCaster, { worlds: b }: IShamashCaster): boolean {
	return Math.round(a[3] * 10) === Math.round(b[3] * 10) && Math.round(a[7] * 10) === Math.round(b[7] * 10) && Math.round(a[11] * 10) === Math.round(b[11] * 10);
}

function getLightStrength(light: Light): number {
	const { r, g, b } = light.diffuse;
	return light.getScaledIntensity() * Math.max(r, g, b);
}

function countBits(bits: number): number {
	let count = 0;
	for (let left = bits; left; left &= left - 1) {
		++count;
	}

	return count;
}
