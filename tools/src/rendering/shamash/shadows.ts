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
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";

import { rebindMaterials } from "./rebind";
import { ShamashAtlas, IShamashTile } from "./atlas";
import { IShamashCaster, IShamashCasterGroup, ShamashCasters } from "./casters";
import { ShamashDepthRenderer } from "./depth-renderer";
import { IShamashShadowsSource, ShamashShadowGenerator } from "./generator";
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
	isShamashUpright,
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
 * Defines the number of frames to wait for the shaders and the textures of the meshes before drawing the ones that are ready.
 */
const maxWaitFramesCount = 300;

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

	distanceToCamera: number;
}

interface IShamashCopy {
	caster: IShamashCaster;
	copy: number;
}

interface IShamashMover extends IShamashCopy {
	state: IShamashLightState;
	sides: number;
}

/**
 * Draws and stores the shadows of the lights of a clustered light container.
 *
 * What is seen from each light is drawn once in an atlas, then only drawn again where something has changed. The meshes that move are
 * drawn each frame in tiles of their own, for the few lights whose shadows of them can be seen. The materials use the darkest of both.
 */
export class ShamashShadows implements IShamashShadowsSource {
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
	 * Defines the reference to the texture that contains the lights, followed by their shadows. Null until it has room for them.
	 */
	public lightsTexture: BaseTexture | null = null;
	/**
	 * Defines the index, in the texture that contains the lights, of the first row that contains their shadows.
	 */
	public firstRow: number = 0;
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
	private _configuration: IShamashConfiguration;

	private _atlas: ShamashAtlas;
	private _renderer: ShamashDepthRenderer;
	private _shadowMap: RenderTargetTexture;
	private _packer: ShamashLayerPacker = new ShamashLayerPacker();

	private _states: Map<Light, IShamashLightState> = new Map();
	private _refusedLights: Set<Light> = new Set();
	private _unavailableGroups: WeakSet<IShamashCasterGroup> = new WeakSet();

	private _listedMeshes: AbstractMesh[] = [];

	private _frame: number = 0;
	private _lastSceneFrame: number = -1;
	private _hasDrawn: boolean = false;
	private _roomMayExist: boolean = true;

	private _memoryLimit: number;
	private _lightBodyRadius: number;

	private _onContextRestoredObserver: Observer<AbstractEngine> | null;

	/**
	 * Constructor.
	 * @param container defines the reference to the clustered light container.
	 * @param configuration defines the reference to the configuration of the shadows. Its modifications are applied on the next frame.
	 */
	public constructor(container: ClusteredLightContainer, configuration: IShamashConfiguration) {
		const scene = container.getScene();

		this.container = container;

		this._scene = scene;
		this._engine = scene.getEngine();
		this._configuration = configuration;

		this._memoryLimit = configuration.memoryLimit;
		this._lightBodyRadius = configuration.lightBodyRadius;

		this._atlas = new ShamashAtlas(this._engine);
		this._renderer = new ShamashDepthRenderer(scene);
		this._shadowMap = this._createShadowMap();

		this.generator = new ShamashShadowGenerator(this);
		this.casters = new ShamashCasters(
			scene,
			(x, y, z, radius) => this._states.forEach((state) => (state.stale |= getSides(state, x, y, z, radius))),
			(x, y, z, radius) => Array.from(this._states.values()).some((state) => getSides(state, x, y, z, radius) !== 0)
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

		this.statistics.lights = this._states.size;
		this.statistics.refusedLights = this._refusedLights.size;
		this.statistics.drawCalls = this._renderer.statistics.drawCalls;
		this.statistics.memorySize = this._atlas.memorySize;
	}

	/**
	 * Writes what the materials need to know about the shadows of the lights: 5 texels per light, in the same order as the lights.
	 * @param data defines the reference to the data of the texture that contains the lights.
	 * @param lights defines the list of lights, in the order they are stored in the texture.
	 */
	public writeLights(data: Float32Array, lights: readonly Light[]): void {
		for (let i = 0, length = lights.length; i < length; ++i) {
			const state = this._states.get(lights[i]);
			const at = (this.firstRow + i) * 20;

			if (!state?.isDrawn) {
				data[at] = 0;
				continue;
			}

			state.index = i;

			const { size, isSingle, tiles, movingTiles } = state;
			const { spread } = state.views[0];

			data[at] = isSingle ? -size : size;
			data[at + 1] = state.near * (1 + this._configuration.depthBias);
			data[at + 2] = state.softness * shamashSoftnessSteps + state.darkness * shamashDarknessShare;
			data[at + 3] = (this._getNormalOffset(state.softness) * 2) / (Math.min(size, state.movingSize) * spread);

			for (let side = 0; side < tiles.length; ++side) {
				data[at + 4 + side * 2] = packTile(tiles[side]);
				data[at + 5 + side * 2] = movingTiles[side];
			}

			if (isSingle) {
				data[at + 6] = spread;
				data[at + 7] = isShamashUpright(state.directionY) ? 1 : 0;
			}
		}
	}

	/**
	 * Returns wether or not the given light generates shadows. They may not be drawn yet, or there may be no room for them.
	 * @param light defines the reference to the light.
	 */
	public hasLight(light: Light): boolean {
		return this._states.has(light);
	}

	/**
	 * Returns the index to give to `getShamashLight` to read the shadows of a light, or -1 if there are none to read. It is only valid
	 * for the current frame: the lights are sorted for each camera.
	 * @param light defines the reference to the light.
	 */
	public getLightIndex(light: Light): number {
		const state = this.lightsTexture ? this._states.get(light) : undefined;
		return state?.isDrawn ? state.index : -1;
	}

	/**
	 * Gives the shadows to an effect that isn't the one of a material and that calls `getShamashLight` by itself.
	 * @param effect defines the reference to the effect.
	 * @param names defines the names, in the effect, of the texture of the lights, of the texture of the shadows and of their information.
	 */
	public bindToEffect(effect: Effect, names: { lights: string; atlas: string; info: string }): void {
		this.prepareShadowMap();

		effect.setTexture(names.lights, this.lightsTexture);
		effect.setDepthStencilTexture(names.atlas, this._shadowMap);
		effect.setFloat4(names.info, this.firstRow, this.depthPrecision, 0, 0);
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

		this._states.clear();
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
		const { meshes } = this.casters;
		if (this._listedMeshes === meshes) {
			return;
		}

		const hadMeshes = this._listedMeshes.length > 0;
		this._listedMeshes = meshes;

		// A copy: this list is often modified directly for the shadow maps of the other lights.
		this._shadowMap.renderList = meshes.slice();

		// The materials don't read the shadows of a light that has nothing to draw.
		if (hadMeshes !== meshes.length > 0) {
			this.container._markMeshesAsLightDirty();
		}
	}

	/**
	 * The texture has just been created: it contains nothing. All is drawn at once, else the lights would cross the walls meanwhile.
	 */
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
		const removed = new Set(this._states.keys());
		const waiting: IShamashLightState[] = [];

		for (const light of this.container.lights) {
			const data = light.metadata?.[shamashMetadataKey] as Partial<IShamashLightConfiguration> | undefined;
			if (!data?.generateShadows) {
				continue;
			}

			removed.delete(light);

			let state = this._states.get(light);
			if (!state) {
				state = createLightState(light as ShadowLight);
				this._states.set(light, state);
			}

			this._updateLight(state, normalizeShamashLightConfiguration(data), camera);

			if (!state.tiles.length) {
				waiting.push(state);
			}
		}

		for (const light of removed) {
			this._freeTiles(this._states.get(light)!);
			this._states.delete(light);
			this._refusedLights.delete(light);
		}

		const states = Array.from(this._states.values());
		this._atlas.needsHighPrecision = states.some((state) => this._needsHighPrecision(state));

		if (this._atlas.exceeds(this._memoryLimit * 1024 * 1024)) {
			this._refusedLights.clear();
			states.forEach((state) => this._freeTiles(state));
			this._giveTiles(states);
			this._atlas.release();
		} else if (waiting.length && (this._roomMayExist || this._frame % roomCheckFramesCount === 0)) {
			this._giveTiles(waiting);
		}
	}

	private _needsHighPrecision({ light, size, near }: IShamashLightState): boolean {
		// What is lit that far by the lights whose range is not limited is not seen.
		const range = light.range < this.container.maxRange ? light.range : 0;
		return size > maxLowPrecisionTileSize || range > near * maxLowPrecisionRange;
	}

	private _updateLight(state: IShamashLightState, lightConfiguration: IShamashLightConfiguration, camera: Camera | null): void {
		const { light } = state;
		const configuration = this._configuration;

		const isTransformed = light.computeTransformedInformation();
		const { x, y, z } = isTransformed ? light.transformedPosition : light.position;

		const isSpot = light.getTypeID() === Light.LIGHTTYPEID_SPOTLIGHT;
		const angle = isSpot ? (light as SpotLight).angle : 0;
		const isSingle = isSpot && angle <= shamashMaxSingleTileAngle;

		// The direction of a light drawn all around it doesn't matter. The point lights have none.
		const direction = isSingle ? (isTransformed ? light.transformedDirection : light.direction) : Vector3.ZeroReadOnly;
		const length = Math.hypot(direction.x, direction.y, direction.z) || 1;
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
		state.distanceToCamera = Math.hypot(x - eye.x, y - eye.y, z - eye.z);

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

		for (const state of this._states.values()) {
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
		const stale = Array.from(this._states.values()).filter((state) => state.stale && state.tiles.length);
		if (!stale.length) {
			return 0;
		}

		stale.sort((a, b) => this._getUrgency(b) - this._getUrgency(a));

		const budget = this._hasDrawn ? this._configuration.maxUpdatesPerFrame : Infinity;
		const drawnTiles: Set<IShamashTile> = new Set();
		let isComplete = true;

		for (const state of stale) {
			if (drawnTiles.size > 0 && drawnTiles.size >= budget) {
				break;
			}

			const copies = this._findStillCopies(state);
			if (!this._areReady(copies.map(({ caster }) => caster))) {
				if (++state.waitedFrames < maxWaitFramesCount) {
					isComplete = false;
					continue;
				}

				this._ignoreUnavailableGroups(copies);
			}

			// The shadows of a light that has moved would be torn if its tiles weren't drawn all together.
			const isWhole = state.hasMoved || !state.isDrawn;

			for (let side = 0; side < state.tiles.length; ++side) {
				if (!(state.stale & (1 << side)) || (!isWhole && drawnTiles.size > 0 && drawnTiles.size >= budget)) {
					continue;
				}

				const index = this._renderer.addTile(state.tiles[side], state.views[side]);
				copies.forEach(({ caster, copy }) => this._renderer.addCaster(index, caster, copy));

				state.stale &= ~(1 << side);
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

	private _findStillCopies(state: IShamashLightState): IShamashCopy[] {
		const copies: IShamashCopy[] = [];
		const lamps = this._getLamps();

		for (const caster of this.casters.all) {
			if (!caster.isStill || !caster.groups.length) {
				continue;
			}

			for (let copy = 0; copy < caster.count; ++copy) {
				if (isInReach(state, caster, copy) && !this._isBody(state, caster, copy, lamps)) {
					copies.push({ caster, copy });
				}
			}
		}

		return copies;
	}

	/**
	 * Asks for all that is needed to draw the given casters, and returns wether or not it is ready.
	 */
	private _areReady(casters: readonly IShamashCaster[]): boolean {
		let areReady = true;
		for (const { groups } of casters) {
			for (const group of groups) {
				areReady = this._renderer.isReady(group) || this._unavailableGroups.has(group) ? areReady : false;
			}
		}

		return areReady;
	}

	/**
	 * What isn't ready after all this time (a texture that can't be loaded, etc.) is not waited for anymore.
	 */
	private _ignoreUnavailableGroups(copies: readonly IShamashCopy[]): void {
		for (const { caster } of copies) {
			for (const group of caster.groups) {
				if (!this._renderer.isReady(group)) {
					this._unavailableGroups.add(group);
				}
			}
		}
	}

	/**
	 * Returns the meshes that emit light, by the place of their origin.
	 */
	private _getLamps(): Map<number, IShamashCaster[]> {
		const lamps: Map<number, IShamashCaster[]> = new Map();

		if (this._lightBodyRadius > 0) {
			for (const caster of this.casters.glowing) {
				if (caster.count > 0) {
					const key = getPlaceKey(caster);
					lamps.set(key, [...(lamps.get(key) ?? []), caster]);
				}
			}
		}

		return lamps;
	}

	/**
	 * Returns wether or not a mesh is a part of a lamp: the light is inside its bulb, or against it, and would be hidden by it. When the
	 * bulb emits light, the small meshes that share its origin are the other parts of the same lamp.
	 */
	private _isBody(state: IShamashLightState, caster: IShamashCaster, copy: number, lamps: Map<number, IShamashCaster[]>): boolean {
		const bodyRadius = this._lightBodyRadius;
		if (caster.spheres[copy * 4 + 3] > bodyRadius * 2) {
			return false;
		}

		if (isAround(state, caster, copy, bodyRadius)) {
			return true;
		}

		const bulbs = lamps.size ? lamps.get(getPlaceKey(caster)) : undefined;
		return bulbs?.some((bulb) => bulb !== caster && isAround(state, bulb, 0, bodyRadius)) ?? false;
	}

	/**
	 * Draws the meshes that move, for the lights whose shadows of them can be seen by the camera.
	 * @returns the number of tiles that are drawn.
	 */
	private _drawMovingCasters(camera: Camera): number {
		const movers = this._findMovers(camera);
		const states: IShamashLightState[] = [];

		this._states.forEach((state) => {
			state.wasMoving = state.movingWorth > 0;
			state.movingTiles.fill(-1);
			state.movingSize = state.size;

			if (state.movingWorth > 0) {
				states.push(state);
			}
		});

		if (!states.length) {
			return 0;
		}

		const tiles = this._placeMovingTiles(states);
		this._renderer.clearLayer(0);

		for (const { caster, copy, state, sides } of movers) {
			tiles.get(state)?.forEach((index, side) => {
				if (index !== -1 && sides & (1 << side)) {
					this._renderer.addCaster(index, caster, copy);
				}
			});
		}

		return Array.from(tiles.values()).reduce((count, indices) => count + indices.filter((index) => index !== -1).length, 0);
	}

	private _findMovers(camera: Camera): IShamashMover[] {
		const movers: IShamashMover[] = [];
		const lights: { state: IShamashLightState; strength: number }[] = [];

		this._states.forEach((state) => {
			state.movingWorth = 0;
			state.movingSides = 0;

			const strength = getLightStrength(state.light);
			if (state.isDrawn && strength > 0) {
				lights.push({ state, strength });
			}
		});

		if (!this._configuration.movingShadows || !this.casters.moving.length || !lights.length) {
			return movers;
		}

		const lamps = this._getLamps();
		const eye = camera.globalPosition;
		const maxDistance = this._configuration.movingShadowsDistance || Infinity;

		for (const caster of this.casters.moving) {
			// Asked for here, and drawn as soon as it is ready.
			this._areReady([caster]);

			for (let copy = 0; copy < caster.count; ++copy) {
				const x = caster.spheres[copy * 4];
				const y = caster.spheres[copy * 4 + 1];
				const z = caster.spheres[copy * 4 + 2];
				const radius = caster.spheres[copy * 4 + 3];

				const distance = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
				if (distance - radius > maxDistance) {
					continue;
				}

				const found: { state: IShamashLightState; received: number }[] = [];
				let total = 0;

				for (const { state, strength } of lights) {
					if (isInReach(state, caster, copy)) {
						const received = strength / ((x - state.x) ** 2 + (y - state.y) ** 2 + (z - state.z) ** 2 + radius * radius + 1);
						found.push({ state, received });
						total += received;
					}
				}

				found.sort((a, b) => b.received - a.received);

				for (let i = 0; i < found.length; ++i) {
					const { state, received } = found[i];
					const share = received / total;

					if (i >= mainLightsCount && share < minLightShare) {
						break;
					}

					const sides = getSides(state, x, y, z, radius);
					if (!sides || this._isBody(state, caster, copy, lamps) || !this._isShadowInView(state, x, y, z, radius)) {
						continue;
					}

					state.movingSides |= sides;
					state.movingWorth += (share * (state.wasMoving ? keptLightFactor : 1)) / (1 + distance / 500);

					movers.push({ caster, copy, state, sides });
				}
			}
		}

		return movers;
	}

	/**
	 * Returns wether or not what is behind something, for a light, can be in the view of the camera.
	 */
	private _isShadowInView(state: IShamashLightState, x: number, y: number, z: number, radius: number): boolean {
		const wayX = x - state.x;
		const wayY = y - state.y;
		const wayZ = z - state.z;

		const distance = Math.max(1e-3, Math.hypot(wayX, wayY, wayZ));
		const length = Math.max(0, Math.min(state.reach - distance, radius * maxShadowLength));

		// The sphere that surrounds what casts the shadow and the shadow itself, which widens with the distance.
		const middle = length / 2 / distance;
		const middleX = x + wayX * middle;
		const middleY = y + wayY * middle;
		const middleZ = z + wayZ * middle;
		const around = length / 2 + radius * Math.min(3, 1 + length / distance);

		return !this._scene.frustumPlanes.some(({ normal, d }) => normal.x * middleX + normal.y * middleY + normal.z * middleZ + d < -around);
	}

	/**
	 * Shares the layer that is drawn each frame between the lights that see something that moves. When there isn't enough room, those whose
	 * shadows are the least seen are drawn twice as small, then not at all.
	 * @returns the indices of the tiles of each light, -1 for the sides that are not drawn.
	 */
	private _placeMovingTiles(states: IShamashLightState[]): Map<IShamashLightState, number[]> {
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

		const placed: Map<IShamashLightState, number[]> = new Map();

		this._packer.reset();
		states.sort((a, b) => b.movingSize - a.movingSize);

		for (const state of states) {
			const size = state.movingSize;

			placed.set(
				state,
				state.views.map((view, side) => {
					const place = state.movingSides & (1 << side) ? this._packer.add(size) : null;
					if (!place) {
						return -1;
					}

					// All of them are in the first layer: the size is given in its place.
					state.movingTiles[side] = packShamashTile(place.x, place.y, Math.log2(size / shamashTileUnit));

					return this._renderer.addTile({ ...place, layer: 0, size }, view);
				})
			);
		}

		return placed;
	}
}

function createLightState(light: ShadowLight): IShamashLightState {
	return {
		light,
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
		distanceToCamera: 0,
	};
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

	return findShamashCubeSides(wayX, wayY, wayZ, radius);
}

function isInReach(state: IShamashLightState, { spheres }: IShamashCaster, copy: number): boolean {
	const x = spheres[copy * 4] - state.x;
	const y = spheres[copy * 4 + 1] - state.y;
	const z = spheres[copy * 4 + 2] - state.z;
	const reach = state.reach + spheres[copy * 4 + 3];

	return x * x + y * y + z * z < reach * reach;
}

/**
 * Returns wether or not a light is inside a small mesh, or against it.
 */
function isAround(state: IShamashLightState, { spheres }: IShamashCaster, copy: number, bodyRadius: number): boolean {
	const radius = spheres[copy * 4 + 3];
	if (radius >= bodyRadius) {
		return false;
	}

	const x = spheres[copy * 4] - state.x;
	const y = spheres[copy * 4 + 1] - state.y;
	const z = spheres[copy * 4 + 2] - state.z;
	const reach = radius + bodyRadius / 4;

	return x * x + y * y + z * z < reach * reach;
}

/**
 * Returns a number that is the same for the meshes whose origins are at the same place.
 */
function getPlaceKey({ worlds }: IShamashCaster): number {
	return (Math.imul(Math.round(worlds[3] * 10), 73856093) ^ Math.imul(Math.round(worlds[7] * 10), 19349663) ^ Math.imul(Math.round(worlds[11] * 10), 83492791)) | 0;
}

function packTile({ x, y, layer }: IShamashTile): number {
	return packShamashTile(x, y, layer);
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
