import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { Scene } from "@babylonjs/core/scene";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";

import { IClusteredLightContainerInternals, ShamashLamps } from "../../../src/rendering/shamash/lamps";
import { shamashMirrorLimit, shamashSlicePacking } from "../../../src/rendering/shamash/shadow-functions";
import { getShamashReach, shamashValuesPerRow, writeShamashLamps } from "../../../src/rendering/shamash/lamps-texture";

const batchSize = 4;
const maxRange = 5000;

describe("rendering/shamash/lamps", () => {
	let engine: NullEngine;
	let scene: Scene;

	beforeEach(() => {
		engine = new NullEngine();
		scene = new Scene(engine);
	});

	afterEach(() => {
		scene.dispose();
		engine.dispose();
	});

	const createLight = (intensity: number, range: number): PointLight => {
		const light = new PointLight("light", Vector3.Zero(), scene);
		light.intensity = intensity;
		light.diffuse = new Color3(0.5, 1, 0.25);
		light.range = range;
		return light;
	};

	describe("getShamashReach", () => {
		test("should return the distance from which the light gives less than the cutoff", () => {
			const light = createLight(900, 50);

			expect(getShamashReach(light, 0.01, false)).toBeCloseTo(300);
			expect(getShamashReach(light, 0.01, true)).toBeCloseTo(300 * Math.sqrt(shamashMirrorLimit));
		});

		test("should return 0 for a light that lights nothing", () => {
			expect(getShamashReach(createLight(0, 50), 0.01, true)).toBe(0);
			expect(getShamashReach(createLight(-10, 50), 0.01, true)).toBe(0);
		});
	});

	describe("writeShamashLamps", () => {
		const firstRow = 2;

		// What Babylon.js writes of a light: position, color multiplied by the intensity, range, radius, direction and angle, falloff.
		const write = (cutoff: number, angle: number) => {
			const light = createLight(900, 8000);
			const data = new Float32Array((firstRow + 2) * shamashValuesPerRow).fill(7);
			data.set([1, 2, 3, 0, 450, 900, 225, 123456, 0, 0, 0, 15, 0, -1, 0, angle, 123456, 0, 0, 0]);

			writeShamashLamps(data, firstRow, [light], maxRange, cutoff);

			const own = data.subarray(firstRow * shamashValuesPerRow);
			return { data, own, isSpot: (new Int32Array(own.buffer, own.byteOffset + 12, 1)[0] & 1) === 1 };
		};

		test("should write what the materials read of a light", () => {
			const { own, isSpot } = write(0.01, -1);

			expect([...own.subarray(0, 3)]).toEqual([1, 2, 3]);
			expect(own[3]).toBeCloseTo(-300, 3);
			expect(isSpot).toBe(false);
			expect([...own.subarray(4, 8)]).toEqual([450, 900, 225, 15]);
			expect(own[8]).toBe(0);
		});

		test("should tell the spot lights", () => {
			const { own, isSpot } = write(0.01, 0.5);

			expect(own[3]).toBeCloseTo(-300, 3);
			expect(isSpot).toBe(true);
		});

		test("should have the lights light to infinity when there is no cutoff", () => {
			expect(write(0, -1).own[3]).toBeLessThan(-1e14);
		});

		test("should give its range back to the light", () => {
			const { data } = write(0.01, -1);
			expect([data[7], data[16]]).toEqual([maxRange, maxRange]);
		});
	});

	describe("ShamashLamps", () => {
		/**
		 * Returns what the container of Babylon.js has with the given lights, and what does as it would: the slices tell the last light.
		 */
		const createContainer = (lights: PointLight[]) => {
			const seen: number[][] = [];
			const internals = {
				name: "container",
				maxRange,
				_lights: lights,
				_batchSize: batchSize,
				_tileMaskBatches: -1,
				_proxyMesh: {},
				_proxyMaterial: { setTexture: () => {} },
				_maxRange: maxRange,
				_camera: null,
				_sortedLights: [...lights],
				_sliceRanges: new Float32Array(4),
				_lightDataBuffer: new Float32Array(0),
				_lightDataTexture: { dispose: () => {}, update: () => {} },
				_lightDataRenderId: -1,
				_updateLightData: () => {},
			};

			const updateBatches = () => {
				internals._tileMaskBatches = Math.ceil(internals._sortedLights.length / batchSize);
				return null as any;
			};
			const updateLightData = () => {
				seen.push(lights.map((light) => light.range));
				internals._sliceRanges.set([0, seen.length, 0, lights.length - 1]);
			};

			return { internals, seen, updateBatches, updateLightData };
		};

		const createLamps = (internals: unknown) => new ShamashLamps(scene, internals as IClusteredLightContainerInternals);

		test("should put the lights in the tiles by their range when there is no cutoff", () => {
			const lights = [createLight(900, 50), createLight(100, 80)];
			const { internals, seen, updateBatches, updateLightData } = createContainer(lights);

			const lamps = createLamps(internals);
			lamps.updateTiles(updateBatches, 0);
			lamps.update(updateLightData, 0, false);

			expect(lamps.nearBatch).toBe(0);
			expect(internals._tileMaskBatches).toBe(1);
			expect(seen).toEqual([[50, 80]]);
			expect(internals._lightDataTexture).toBe(lamps.texture);

			lamps.dispose();
		});

		test("should put the lights in the tiles by how far they light, then by how far they are mirrored", () => {
			const lights = Array.from({ length: 5 }, () => createLight(900, 50));
			const { internals, seen, updateBatches, updateLightData } = createContainer(lights);

			const lamps = createLamps(internals);
			lamps.updateTiles(updateBatches, 0.01);
			lamps.update(updateLightData, 0.01, false);

			// The five lights need two batches, and as many for the second time.
			expect(lamps.nearBatch).toBe(2);
			expect(internals._tileMaskBatches).toBe(4);
			expect(internals._sortedLights.length).toBe(5);

			expect(seen.map(([range]) => Math.round(range))).toEqual([300, 600]);
			expect(lights.every((light) => light.range === 50)).toBe(true);
			expect(internals._maxRange).toBe(maxRange);
			expect(internals._lightDataTexture).toBe(lamps.texture);

			// Both are told by the same values: 2 and 4, then 1 and 4.
			expect([...internals._sliceRanges]).toEqual([0, 2 + 1 / shamashSlicePacking, 0, 4 + 4 / shamashSlicePacking]);

			lamps.dispose();
		});

		test("should write the lights a second time on WebGPU, where the second tiles have them read from", () => {
			Object.assign(engine, { _isWebGPU: true, _storageBuffers: [], createStorageBuffer: () => ({}), updateStorageBuffer: () => {} });

			const lights = [createLight(900, 50), createLight(100, 80)];
			const { internals, updateBatches, updateLightData } = createContainer(lights);

			const lamps = createLamps(internals);
			lamps.updateTiles(updateBatches, 0.01);
			lamps.update(
				() => {
					updateLightData();
					lights.forEach((_, index) => internals._lightDataBuffer.set([index + 1, 2, 3], index * shamashValuesPerRow));
				},
				0.01,
				false
			);

			const getRows = (from: number, count: number) => [...internals._lightDataBuffer.subarray(from * shamashValuesPerRow, (from + count) * shamashValuesPerRow)];

			expect(lamps.nearBatch).toBe(1);
			expect(getRows(0, 1).slice(0, 3)).toEqual([1, 2, 3]);
			expect(getRows(batchSize, lights.length)).toEqual(getRows(0, lights.length));
			expect(getRows(lamps.firstRow + batchSize * 2, lights.length * 2)).toEqual(getRows(lamps.firstRow, lights.length * 2));

			lamps.dispose();
		});

		test("should never put a light in the tiles by less than the range the materials use", () => {
			const lights = [createLight(900, 5000)];
			const { internals, seen, updateBatches, updateLightData } = createContainer(lights);

			const lamps = createLamps(internals);
			lamps.updateTiles(updateBatches, 0.01);
			lamps.update(updateLightData, 0.01, true);

			expect(seen.map(([range]) => Math.round(range))).toEqual([300, 5000]);

			lamps.dispose();
		});

		test("should keep the tiles the materials read once the cutoff is removed", () => {
			const lights = [createLight(900, 50)];
			const { internals, seen, updateBatches, updateLightData } = createContainer(lights);

			const lamps = createLamps(internals);
			lamps.updateTiles(updateBatches, 0.01);
			lamps.update(updateLightData, 0.01, false);

			seen.length = 0;
			lamps.updateTiles(updateBatches, 0);
			lamps.update(updateLightData, 0, false);

			expect(lamps.nearBatch).toBe(1);
			expect(seen).toEqual([[50], [50]]);

			lamps.dispose();
		});
	});
});
