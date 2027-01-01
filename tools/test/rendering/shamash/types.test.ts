import { describe, expect, test } from "vitest";

import {
	getDefaultShamashConfiguration,
	getDefaultShamashLightConfiguration,
	getShamashLightConfiguration,
	getShamashResolutionScale,
	isShamashShadowCaster,
	normalizeShamashConfiguration,
	normalizeShamashLightConfiguration,
	setShamashLightConfiguration,
	setShamashShadowCaster,
	ShamashFilteringQuality,
} from "../../../src/rendering/shamash/types";

describe("rendering/shamash/types", () => {
	describe("normalizeShamashConfiguration", () => {
		test("should return the default configuration when nothing is provided", () => {
			expect(normalizeShamashConfiguration()).toEqual(getDefaultShamashConfiguration());
			expect(normalizeShamashConfiguration(null)).toEqual(getDefaultShamashConfiguration());
			expect(normalizeShamashConfiguration({})).toEqual(getDefaultShamashConfiguration());
		});

		test("should keep the values that are valid", () => {
			const configuration = {
				...getDefaultShamashConfiguration(),
				enabled: false,
				resolution: 1024,
				filteringQuality: ShamashFilteringQuality.High,
				softness: 2.5,
				darkness: 0.25,
				movingShadows: false,
				memoryLimit: 128,
				volumetricShadows: false,
			};

			expect(normalizeShamashConfiguration(configuration)).toEqual(configuration);
			expect(normalizeShamashConfiguration(JSON.parse(JSON.stringify(configuration)))).toEqual(configuration);
		});

		test("should clamp the numbers and ignore what is invalid or unknown", () => {
			const configuration = normalizeShamashConfiguration({
				resolution: 300,
				softness: -1,
				darkness: 12,
				depthBias: NaN,
				memoryLimit: 1,
				filteringQuality: 42,
				enabled: "yes",
				unknown: true,
			} as any);

			expect(configuration.resolution).toBe(256);
			expect(configuration.softness).toBe(0);
			expect(configuration.darkness).toBe(1);
			expect(configuration.depthBias).toBe(getDefaultShamashConfiguration().depthBias);
			expect(configuration.memoryLimit).toBe(16);
			expect(configuration.filteringQuality).toBe(ShamashFilteringQuality.High);
			expect(configuration.enabled).toBe(true);
			expect(configuration).not.toHaveProperty("unknown");
		});

		test("should only return resolutions that are powers of two", () => {
			for (let resolution = 1; resolution < 5000; resolution += 7) {
				const normalized = normalizeShamashConfiguration({ resolution }).resolution;

				expect(Math.log2(normalized) % 1).toBe(0);
				expect(normalized).toBeGreaterThanOrEqual(64);
				expect(normalized).toBeLessThanOrEqual(1024);
			}
		});
	});

	describe("normalizeShamashLightConfiguration", () => {
		test("should return the default configuration when nothing is provided", () => {
			expect(normalizeShamashLightConfiguration()).toEqual(getDefaultShamashLightConfiguration());
			expect(normalizeShamashLightConfiguration(null)).toEqual(getDefaultShamashLightConfiguration());
		});

		test("should keep 0 as resolution, which means the resolution of the container", () => {
			expect(normalizeShamashLightConfiguration({ resolution: 0 }).resolution).toBe(0);
			expect(normalizeShamashLightConfiguration({ resolution: 500 }).resolution).toBe(512);
			expect(normalizeShamashLightConfiguration({ resolution: 1 }).resolution).toBe(64);
		});
	});

	describe("setShamashLightConfiguration", () => {
		test("should store the configuration in the metadata of the light", () => {
			const light = {} as any;
			expect(getShamashLightConfiguration(light)).toBeNull();

			setShamashLightConfiguration(light, { generateShadows: true });
			expect(getShamashLightConfiguration(light)).toEqual({ ...getDefaultShamashLightConfiguration(), generateShadows: true });
			expect(JSON.parse(JSON.stringify(light.metadata)).shamash.generateShadows).toBe(true);
		});

		test("should keep the values that are not provided and the other metadata", () => {
			const light = { metadata: { other: 1 } } as any;

			setShamashLightConfiguration(light, { generateShadows: true, resolution: 512 });
			setShamashLightConfiguration(light, { darkness: 0.5 });

			expect(getShamashLightConfiguration(light)).toEqual({ ...getDefaultShamashLightConfiguration(), generateShadows: true, resolution: 512, darkness: 0.5 });
			expect(light.metadata.other).toBe(1);
		});

		test("should remove the configuration when null", () => {
			const light = { metadata: { other: 1 } } as any;

			setShamashLightConfiguration(light, { generateShadows: true });
			setShamashLightConfiguration(light, null);

			expect(getShamashLightConfiguration(light)).toBeNull();
			expect(light.metadata).toEqual({ other: 1 });
		});
	});

	describe("setShamashShadowCaster", () => {
		test("should have the meshes cast shadows by default", () => {
			expect(isShamashShadowCaster({} as any)).toBe(true);
			expect(isShamashShadowCaster({ metadata: null } as any)).toBe(true);
			expect(isShamashShadowCaster({ metadata: { shamash: {} } } as any)).toBe(true);
		});

		test("should only store something in the metadata of the meshes that cast no shadow", () => {
			const mesh = { metadata: { other: 1 } } as any;

			setShamashShadowCaster(mesh, true);
			expect(mesh.metadata).toEqual({ other: 1 });

			setShamashShadowCaster(mesh, false);
			expect(isShamashShadowCaster(mesh)).toBe(false);
			expect(mesh.metadata).toEqual({ other: 1, shamash: { castShadows: false } });

			setShamashShadowCaster(mesh, true);
			expect(isShamashShadowCaster(mesh)).toBe(true);
			expect(mesh.metadata).toEqual({ other: 1 });
		});

		test("should work with a mesh that has no metadata", () => {
			const mesh = {} as any;

			setShamashShadowCaster(mesh, true);
			expect(mesh).toEqual({});

			setShamashShadowCaster(mesh, false);
			expect(isShamashShadowCaster(mesh)).toBe(false);
		});
	});

	describe("getShamashResolutionScale", () => {
		test("should return the scale of the given quality", () => {
			expect(getShamashResolutionScale()).toBe(1);
			expect(getShamashResolutionScale("high")).toBe(1);
			expect(getShamashResolutionScale("medium")).toBe(0.5);
			expect(getShamashResolutionScale("low")).toBe(0.25);
			expect(getShamashResolutionScale("very-low")).toBe(0.125);
		});
	});
});
