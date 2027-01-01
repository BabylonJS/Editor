import { Scene } from "@babylonjs/core/scene";
import { Light } from "@babylonjs/core/Lights/light";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { ThinEngine } from "@babylonjs/core/Engines/thinEngine";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";

import { rebindMaterials } from "./rebind";
import { ShamashLampsBlock } from "./lamps-block";
import { shamashLampsBlockSize, shamashLampsBufferName, shamashRowsPerLight, shamashSlicePacking } from "./shadow-functions";
import { createShamashTilesTexture, getShamashReach, ShamashLampsTexture, shamashValuesPerRow, writeShamashLamps } from "./lamps-texture";

/**
 * Defines what the clustered light container of Babylon.js keeps for itself.
 */
export interface IClusteredLightContainerInternals {
	readonly name: string;
	readonly maxRange: number;
	readonly _lights: readonly Light[];
	readonly _batchSize: number;
	readonly _tileMaskBatches: number;
	readonly _proxyMesh: Mesh;
	readonly _proxyMaterial: ShaderMaterial;
	_maxRange: number;
	_camera: Camera | null;
	_sortedLights: Light[];
	_sliceRanges: Float32Array;
	_lightDataBuffer: Float32Array;
	_lightDataTexture: RawTexture;
	_lightDataRenderId: number;
	_updateLightData(): void;
}

/**
 * Defines what writes the shadows of the lights that generate some, once the lights themselves are written.
 */
export interface IShamashShadowsWriter {
	writeLights(data: Float32Array, lights: readonly Light[]): void;
}

/**
 * Defines what Babylon.js writes the lights in while they are only put in the tiles.
 */
const noTexture = { update: () => {} } as unknown as RawTexture;

function copyRows(data: Float32Array, from: number, to: number, count: number): void {
	data.copyWithin(to * shamashValuesPerRow, from * shamashValuesPerRow, (from + count) * shamashValuesPerRow);
}

/**
 * Writes all that the materials read of the lights of a clustered light container: what Babylon.js writes of them, followed by what Shamash must
 * know of each. What the shaders do with it costs for each light of each pixel, so nothing is left to them that can be worked out here.
 *
 * Babylon.js puts the lights in the tiles and in the slices by their range, past which they still light all the materials that use the physical
 * falloff. With a cutoff they are by how far they can be seen, twice: by how far they are seen mirrored, for the surfaces that mirror them and for the
 * materials that use the range, then only by how far they light, for all the others.
 */
export class ShamashLamps {
	/**
	 * Defines the reference to the shadows of the lights. Null if there are none.
	 */
	public shadows: IShamashShadowsWriter | null = null;
	/**
	 * Defines the index, in the texture, of the first row that contains what Shamash must know of the lights.
	 */
	public firstRow: number = 0;
	/**
	 * Defines the index, in the tiles, of the first batch of lights that are only there by how far they light. 0 if there are none.
	 */
	public nearBatch: number = 0;
	/**
	 * Defines the reference to the texture that contains the lights. Null until Babylon.js has created its own, which it replaces.
	 */
	public texture: ShamashLampsTexture | null = null;

	private _scene: Scene;
	private _internals: IClusteredLightContainerInternals;

	private _block: ShamashLampsBlock | null = null;

	private _cutoff: number = 0;
	private _hasNearTiles: boolean = false;
	private _ranges: number[] = [];
	private _nearSlices: Float32Array = new Float32Array(0);

	/**
	 * Defines the texture from which the lights are put in the tiles in case they are not by their range, the only one the materials know.
	 */
	private _tilesTexture: RawTexture | null = null;
	private _tilesData: Float32Array = new Float32Array(0);

	/**
	 * Constructor.
	 * @param scene defines the reference to the scene the container belongs to.
	 * @param internals defines the reference to the container.
	 */
	public constructor(scene: Scene, internals: IClusteredLightContainerInternals) {
		this._scene = scene;
		this._internals = internals;

		// What is drawn in the tiles for each light has no use for where it was the frame before, which Babylon.js writes each frame when it's not told.
		internals._proxyMesh.thinInstanceSetBuffer?.("previousMatrix", new Float32Array(16));

		this._extendTexture();
	}

	/**
	 * Gets wether or not there is room for all the lights in the uniform buffer, which is faster to read than the texture on WebGL.
	 */
	public get canUseBlock(): boolean {
		return !this._scene.getEngine().isWebGPU && this._internals._lights.length <= shamashLampsBlockSize;
	}

	/**
	 * Has the lights also written in the uniform buffer, from the next time they are. It must be before anything reads it.
	 */
	public createBlock(): void {
		this._block ??= new ShamashLampsBlock(this._scene.getEngine() as ThinEngine);
	}

	/**
	 * Makes sure there are enough tiles for the lights.
	 * @param updateBatches defines the function of Babylon.js that does it.
	 * @param cutoff defines the light under which nothing is considered to be lit. 0 to have the lights put in the tiles by their range.
	 */
	public updateTiles(updateBatches: () => RenderTargetTexture, cutoff: number): RenderTargetTexture {
		const internals = this._internals;
		const { _sortedLights: lights, _batchSize: batchSize } = internals;

		// Never removed: the materials read them until they are compiled again, if they ever are.
		this._hasNearTiles ||= cutoff > 0;
		this.nearBatch = this._hasNearTiles ? Math.ceil(lights.length / batchSize) : 0;

		// Only the number of lights is read, for as many more tiles.
		if (this.nearBatch > 0) {
			internals._sortedLights = { length: this.nearBatch * batchSize + lights.length } as Light[];
		}

		const tileMaskTexture = updateBatches();
		internals._sortedLights = lights;

		this._extendTexture();

		return tileMaskTexture;
	}

	/**
	 * Has the lights sorted, put in the tiles and written.
	 * @param updateLightData defines the function of Babylon.js that does it.
	 * @param cutoff defines the light under which nothing is considered to be lit. 0 to have the lights put in the tiles by their range.
	 * @param isRangeUsed defines wether or not some of the materials light nothing past the range of a light, and all that is under it.
	 */
	public update(updateLightData: () => void, cutoff: number, isRangeUsed: boolean): void {
		const internals = this._internals;
		const { _lights: lights, _batchSize: batchSize, _maxRange: maxRange } = internals;

		this._cutoff = cutoff;

		if (!this.texture || (cutoff <= 0 && this.nearBatch === 0)) {
			if (this._tilesTexture) {
				this._setTilesTexture(null);
			}
			updateLightData();
			return;
		}

		if (!this._tilesTexture) {
			this._tilesData = new Float32Array(internals._tileMaskBatches * batchSize * shamashValuesPerRow);
			this._setTilesTexture(createShamashTilesTexture(this._tilesData, "ShamashTilesTexture", this._scene));
		}

		for (let i = 0, length = lights.length; i < length; ++i) {
			this._ranges[i] = lights[i].range;
		}

		internals._lightDataTexture = noTexture;
		if (cutoff > 0) {
			// It is about the range of the lights, not about how far they light.
			internals._maxRange = Infinity;
		}

		if (this.nearBatch > 0) {
			this._putInTiles(updateLightData, this.nearBatch * batchSize, (light, range) => (cutoff > 0 ? getShamashReach(light, cutoff, false) : range));

			if (this._nearSlices.length !== internals._sliceRanges.length) {
				this._nearSlices = new Float32Array(internals._sliceRanges.length);
			}
			this._nearSlices.set(internals._sliceRanges);
		}

		this._putInTiles(updateLightData, 0, (light, range) => {
			const reach = cutoff > 0 ? getShamashReach(light, cutoff, true) : range;
			return isRangeUsed ? Math.max(range, reach) : reach;
		});

		internals._lightDataTexture = this.texture;
		internals._maxRange = maxRange;

		for (let i = 0, length = lights.length; i < length; ++i) {
			lights[i]["_range"] = this._ranges[i];
		}

		// The other materials only read what is before the decimals.
		if (this.nearBatch > 0) {
			for (let i = 0, length = this._nearSlices.length; i < length; ++i) {
				internals._sliceRanges[i] += this._nearSlices[i] / shamashSlicePacking;
			}
		}

		this._tilesTexture!.update(this._tilesData);
		this.texture.update(internals._lightDataBuffer);
	}

	/**
	 * Gives the lights to a material.
	 * @param effect defines the reference to the effect of the material.
	 * @param lightIndex defines the index of the container in the lights of the material.
	 */
	public bind(effect: Effect, lightIndex: string): void {
		if (this.texture?.buffer) {
			(this._scene.getEngine() as WebGPUEngine).setStorageBuffer(`${shamashLampsBufferName}${lightIndex}`, this.texture.buffer);
		}
		this._block?.bind(effect);
	}

	/**
	 * Releases all that the container doesn't release by itself. To be called before it is disposed: it does for the texture.
	 */
	public dispose(): void {
		this._tilesTexture?.dispose();
		this._tilesTexture = null;

		this._block?.dispose();
		this._block = null;
	}

	/**
	 * Replaces the texture created by Babylon.js by one that can also contain what Shamash must know of the lights, each time it does.
	 */
	private _extendTexture(): void {
		const internals = this._internals;

		// It has no texture until its first frame, and when its number of tiles has just been set.
		if (internals._tileMaskBatches <= 0 || internals._lightDataTexture === this.texture) {
			return;
		}

		const lightsCount = internals._tileMaskBatches * internals._batchSize;
		const data = new Float32Array(lightsCount * (1 + shamashRowsPerLight) * shamashValuesPerRow);

		this.firstRow = lightsCount;
		this.texture = new ShamashLampsTexture(data, `LightDataTexture_clustered_${internals.name}`, this._scene, () => this._write());

		internals._lightDataTexture.dispose();
		internals._lightDataBuffer = data;
		internals._lightDataTexture = this.texture;

		this._setTilesTexture(null);
		rebindMaterials(this._scene);
	}

	/**
	 * Has the lights sorted and put in the tiles and in the slices by the given range.
	 */
	private _putInTiles(updateLightData: () => void, firstRow: number, getRange: (light: Light, range: number) => number): void {
		const internals = this._internals;
		const lights = internals._lights;

		for (let i = 0, length = lights.length; i < length; ++i) {
			lights[i]["_range"] = getRange(lights[i], this._ranges[i]);
		}

		internals._lightDataRenderId = -1;
		updateLightData();

		this._tilesData.set(internals._lightDataBuffer.subarray(0, lights.length * shamashValuesPerRow), firstRow * shamashValuesPerRow);
	}

	private _write(): void {
		const { _lightDataBuffer: data, _sortedLights: lights, maxRange } = this._internals;

		writeShamashLamps(data, this.firstRow, lights, maxRange, this._cutoff);
		this.shadows?.writeLights(data, lights);

		if (this._scene.getEngine().isWebGPU && this.nearBatch > 0) {
			// The second time they are in the tiles, they are read from there.
			const offset = this.nearBatch * this._internals._batchSize;
			copyRows(data, 0, offset, lights.length);
			copyRows(data, this.firstRow, this.firstRow + offset * shamashRowsPerLight, lights.length * shamashRowsPerLight);
		}

		this._block?.update(data, this.firstRow, lights.length);
	}

	/**
	 * Sets the texture from which the lights are put in the tiles. Null for the one of the materials.
	 */
	private _setTilesTexture(texture: RawTexture | null): void {
		this._tilesTexture?.dispose();
		this._tilesTexture = texture;

		this._internals._proxyMaterial.setTexture("lightDataTexture", texture ?? this._internals._lightDataTexture);
	}
}
