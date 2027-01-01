import { Scene } from "@babylonjs/core/scene";
import { Light } from "@babylonjs/core/Lights/light";
import { Constants } from "@babylonjs/core/Engines/constants";
import { StorageBuffer } from "@babylonjs/core/Buffers/storageBuffer";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";

import { shamashMirrorLimit, shamashRowsPerLight } from "./shadow-functions";

/**
 * Defines the number of values in a row of the textures that contain the lights: five texels.
 */
export const shamashValuesPerRow = 20;

/**
 * Creates a texture that can contain the lights.
 * @param data defines the reference to the data of the texture.
 * @param name defines the name of the texture.
 * @param scene defines the reference to the scene the container of the lights belongs to.
 */
export function createShamashTilesTexture(data: Float32Array, name: string, scene: Scene): RawTexture {
	const texture = new RawTexture(data, ...getTextureOptions(data, scene));
	texture.name = name;

	return texture;
}

function getTextureOptions(data: Float32Array, scene: Scene) {
	return [5, data.length / shamashValuesPerRow, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT] as const;
}

/**
 * Defines the texture that contains the lights, as Babylon.js writes them, followed by what Shamash must know of each of them.
 */
export class ShamashLampsTexture extends RawTexture {
	/**
	 * Defines the buffer that contains the same thing, for the materials that read the shadows on WebGPU. Null on WebGL.
	 */
	public readonly buffer: StorageBuffer | null = null;

	private _onBeforeUpdate: () => void;

	/**
	 * Constructor.
	 * @param data defines the reference to the data of the texture.
	 * @param name defines the name of the texture.
	 * @param scene defines the reference to the scene the container of the lights belongs to.
	 * @param onBeforeUpdate defines the function called each time Babylon.js has written the lights, right before they are given to the GPU.
	 */
	public constructor(data: Float32Array, name: string, scene: Scene, onBeforeUpdate: () => void) {
		super(data, ...getTextureOptions(data, scene));

		this.name = name;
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
 * Defines the least reach of a light, whose sign also tells something, and the one of the lights that are considered to light to infinity.
 */
const leastReach = 1e-10;
const endlessReach = 1e15;

/**
 * Writes what the materials read of all the lights: the first two parts of what Shamash must know of each of them. None generates shadows until
 * their own parts are written. What they are is explained where they are read: @see shamashFunctions
 * @param data defines the reference to the data of the texture, in which Babylon.js has just written the lights.
 * @param firstRow defines the index of the first row that contains what Shamash must know of the lights.
 * @param lights defines the list of lights, in the order they are stored in the texture. Their own range is given back to the materials.
 * @param maxRange defines the maximum range of the lights of the container.
 * @param cutoff defines the light under which nothing is considered to be lit. 0 for the lights to light to infinity.
 */
export function writeShamashLamps(data: Float32Array, firstRow: number, lights: readonly Light[], maxRange: number, cutoff: number): void {
	const bits = new Int32Array(data.buffer, data.byteOffset, data.length);

	for (let i = 0, length = lights.length; i < length; ++i) {
		const from = i * shamashValuesPerRow;
		const to = (firstRow + i * shamashRowsPerLight) * shamashValuesPerRow;

		data[to] = data[from];
		data[to + 1] = data[from + 1];
		data[to + 2] = data[from + 2];
		// What Babylon.js has written is already multiplied by the intensity of the light.
		const strength = Math.max(data[from + 4], data[from + 5], data[from + 6], 0);
		data[to + 3] = -(cutoff > 0 ? Math.max(Math.sqrt(strength / cutoff), leastReach) : endlessReach);

		// The cosine of the angle of the spot lights, -1 for the others.
		const isSpot = data[from + 15] >= 0;
		bits[to + 3] = (bits[to + 3] & ~1) | (isSpot ? 1 : 0);

		data[to + 4] = data[from + 4];
		data[to + 5] = data[from + 5];
		data[to + 6] = data[from + 6];
		data[to + 7] = data[from + 11];

		data[to + 8] = 0;

		data[from + 7] = data[from + 16] = Math.min(lights[i].range, maxRange);
	}
}

/**
 * Returns the distance from which a light gives less than the given light to what it lights.
 * @param light defines the reference to the light.
 * @param cutoff defines the light under which nothing is considered to be lit.
 * @param isMirrored defines wether or not the light must not be seen mirrored either.
 */
export function getShamashReach(light: Light, cutoff: number, isMirrored: boolean): number {
	const { r, g, b } = light.diffuse;
	const strength = Math.max(r, g, b, 0) * Math.max(light.getScaledIntensity(), 0);

	return Math.sqrt((strength * (isMirrored ? shamashMirrorLimit : 1)) / cutoff);
}
