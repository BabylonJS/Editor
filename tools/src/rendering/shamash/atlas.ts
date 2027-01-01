import { Constants } from "@babylonjs/core/Engines/constants";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "@babylonjs/core/Materials/Textures/internalTexture";

import { getShamashTilePosition, shamashLayerSize } from "./views";

/**
 * Defines a square region of the atlas that contains what is seen from a light in a direction.
 */
export interface IShamashTile {
	x: number;
	y: number;
	layer: number;
	size: number;
}

interface IShamashAtlasLayer {
	/**
	 * Defines the size, in texels, of all the tiles of the layer. 0 if the layer contains nothing.
	 */
	size: number;
	/**
	 * Defines wether or not each tile of the layer is used.
	 */
	slots: boolean[];
	/**
	 * Defines the number of tiles that are used.
	 */
	used: number;
}

/**
 * Defines the maximum number of layers of the atlas, whatever the amount of memory it can use. All the devices support that many.
 */
const maxLayersCount = 256;

/**
 * Stores, in the layers of a unique depth texture, what is seen from all the lights that generate shadows.
 * The first layer is reserved for the meshes that move: it is drawn again each frame. The others contain tiles that are drawn once.
 */
export class ShamashAtlas {
	/**
	 * Defines wether or not the texture must store 32 bits per texel instead of 16. To be set before giving the tiles, as it uses twice as
	 * much memory, and applied by the next call to "prepare".
	 */
	public needsHighPrecision: boolean = false;

	private _engine: AbstractEngine;

	private _layers: IShamashAtlasLayer[] = [];
	private _renderTarget: RenderTargetWrapper | null = null;

	private _allocatedLayers: number = 0;
	private _allocatedHighPrecision: boolean = false;

	/**
	 * Constructor.
	 * @param engine defines the reference to the engine used to create the texture.
	 */
	public constructor(engine: AbstractEngine) {
		this._engine = engine;
	}

	/**
	 * Gets the reference to the render target that contains the depth texture. Null until something needs to be stored.
	 */
	public get renderTarget(): RenderTargetWrapper | null {
		return this._renderTarget;
	}

	/**
	 * Gets wether or not the texture currently stores 32 bits per texel instead of 16.
	 */
	public get isHighPrecision(): boolean {
		return this._allocatedHighPrecision;
	}

	/**
	 * Gets the amount of memory, in bytes, used by the texture on the GPU.
	 */
	public get memorySize(): number {
		return this._allocatedLayers * this._getLayerMemorySize(this._allocatedHighPrecision);
	}

	/**
	 * Gives tiles to a light.
	 * @param size defines the size, in texels, of the tiles.
	 * @param count defines the number of tiles.
	 * @param memoryLimit defines the maximum amount of memory, in bytes, the texture can use.
	 * @returns the tiles or null in case the limit is reached. In that case nothing is given.
	 */
	public allocate(size: number, count: number, memoryLimit: number): IShamashTile[] | null {
		const slotsCount = (shamashLayerSize / size) ** 2;
		const maxLayers = this._getMaxLayersCount(memoryLimit) - 1;

		const tiles: IShamashTile[] = [];
		while (tiles.length < count) {
			let index = this._layers.findIndex((layer) => layer.size === size && layer.used < slotsCount);
			if (index === -1) {
				index = this._layers.findIndex((layer) => layer.used === 0);
			}

			if (index === -1) {
				index = this._layers.length;
				this._layers.push({ size: 0, slots: [], used: 0 });
			}

			if (index >= maxLayers) {
				this.free(tiles);
				return null;
			}

			const layer = this._layers[index];
			if (layer.used === 0) {
				layer.size = size;
				layer.slots = new Array(slotsCount).fill(false);
			}

			const slot = layer.slots.indexOf(false);
			layer.slots[slot] = true;
			++layer.used;

			tiles.push({ ...getShamashTilePosition(slot, size), layer: index + 1, size });
		}

		return tiles;
	}

	/**
	 * Gives back the tiles of a light.
	 * @param tiles defines the list of tiles to free.
	 */
	public free(tiles: readonly IShamashTile[]): void {
		for (const tile of tiles) {
			const layer = this._layers[tile.layer - 1];
			const slot = (tile.y / tile.size) * (shamashLayerSize / tile.size) + tile.x / tile.size;

			if (layer?.size === tile.size && layer.slots[slot]) {
				layer.slots[slot] = false;
				--layer.used;
			}
		}

		while (this._layers.length && this._layers[this._layers.length - 1].used === 0) {
			this._layers.pop();
		}
	}

	/**
	 * Returns wether or not the tiles that were given need more memory than the given limit, once this limit or the precision has changed.
	 * @param memoryLimit defines the maximum amount of memory, in bytes, the texture can use.
	 */
	public exceeds(memoryLimit: number): boolean {
		return this._layers.length > 0 && this._layers.length + 1 > this._getMaxLayersCount(memoryLimit);
	}

	/**
	 * Makes sure the texture is big enough to contain all the tiles that were given.
	 * @returns true in case the texture has just been created, which means that all the tiles must be drawn.
	 */
	public prepare(): boolean {
		const layers = this._layers.length + 1;
		const highPrecision = this.needsHighPrecision;

		// The texture is not reduced as soon as a layer isn't used anymore, so that lights that come and go don't have everything
		// drawn again.
		const isBigEnough = this._allocatedLayers >= layers && (this._allocatedHighPrecision || !highPrecision);
		const isTooBig = this._allocatedLayers > layers * 2 || (this._allocatedHighPrecision && !highPrecision);

		if (this._renderTarget && isBigEnough && !isTooBig) {
			return false;
		}

		this._releaseTexture();
		this._createTexture(layers, highPrecision);

		return true;
	}

	/**
	 * Releases the texture. All the tiles remain given: the next call to "prepare" creates the texture again.
	 */
	public release(): void {
		this._releaseTexture();
	}

	/**
	 * Disposes the atlas.
	 */
	public dispose(): void {
		this._layers = [];
		this._releaseTexture();
	}

	private _getMaxLayersCount(memoryLimit: number): number {
		return Math.min(maxLayersCount, Math.floor(memoryLimit / this._getLayerMemorySize(this.needsHighPrecision)));
	}

	private _getLayerMemorySize(highPrecision: boolean): number {
		return shamashLayerSize * shamashLayerSize * (highPrecision ? 4 : 2);
	}

	private _createTexture(layers: number, highPrecision: boolean): void {
		const label = "ShamashAtlas";

		const renderTarget = this._engine.createRenderTargetTexture(
			{ width: shamashLayerSize, height: shamashLayerSize, layers },
			{
				label,
				generateMipMaps: false,
				generateDepthBuffer: false,
				generateStencilBuffer: false,
				noColorAttachment: true,
			}
		);

		renderTarget.createDepthStencilTexture(Constants.LEQUAL, true, false, 1, highPrecision ? Constants.TEXTUREFORMAT_DEPTH32_FLOAT : Constants.TEXTUREFORMAT_DEPTH16, label);

		if (!this._engine.isWebGPU) {
			// The WebGL engine reads the color texture of the render targets made of layers, which doesn't exist here: only the
			// depth is needed. This one is never allocated.
			renderTarget.setTextures(new InternalTexture(this._engine, InternalTextureSource.Unknown, true));
		}

		this._renderTarget = renderTarget;
		this._allocatedLayers = layers;
		this._allocatedHighPrecision = highPrecision;
	}

	private _releaseTexture(): void {
		this._renderTarget?.dispose();
		this._renderTarget = null;
		this._allocatedLayers = 0;
		this._allocatedHighPrecision = false;
	}
}
