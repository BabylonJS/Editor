import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { SerializationHelper } from "@babylonjs/core/Misc/decorators.serialization";

import { registerTextureParser } from "../../src/loading/texture";
import { setUseKtx2CompressedTextures } from "../../src/tools/texture";

function createMockScene(options?: { quality?: "high" | "medium" | "low" | "very-low"; excludedCompressedTextures?: string[] }): any {
	return {
		loadingTexturesQuality: options?.quality ?? "high",
		getEngine: () => ({
			_excludedCompressedTextures: options?.excludedCompressedTextures,
		}),
	};
}

describe("loading/texture", () => {
	const originalTextureParser = SerializationHelper._TextureParser;
	const baseParser = vi.fn((sourceProperty: any) => ({ name: sourceProperty.name, url: sourceProperty.url }) as any);

	beforeAll(() => {
		SerializationHelper._TextureParser = baseParser;
		registerTextureParser();
	});

	afterAll(() => {
		setUseKtx2CompressedTextures(false);
		SerializationHelper._TextureParser = originalTextureParser;
	});

	beforeEach(() => {
		baseParser.mockClear();
		setUseKtx2CompressedTextures(true);
	});

	describe("registerTextureParser", () => {
		test("should convert supported 2D image extensions to .ktx2 when KTX2 is enabled", () => {
			const scene = createMockScene();

			for (const ext of [".png", ".PNG", ".jpg", ".jpeg", ".bmp"]) {
				const source = {
					name: `assets/albedo${ext}`,
					url: `assets/albedo${ext}`,
					isCube: false,
				};

				const texture = SerializationHelper._TextureParser(source, scene, "/scene/");

				expect(source.name).toBe("assets/albedo.ktx2");
				expect(source.url).toBe("assets/albedo.ktx2");
				expect(texture?.name).toBe("assets/albedo.ktx2");
			}
		});

		test("should preserve query strings when converting to .ktx2", () => {
			const scene = createMockScene();
			const source = {
				name: "assets/albedo.png?v=1.2",
				url: "assets/albedo.png?v=1.2",
			};

			SerializationHelper._TextureParser(source, scene, "/scene/");

			expect(source.name).toBe("assets/albedo.ktx2?v=1.2");
			expect(source.url).toBe("assets/albedo.ktx2?v=1.2");
		});

		test("should not convert .env skybox reflection cube texture to .ktx2", () => {
			const scene = createMockScene();
			const source = {
				name: "assets/skybox.env",
				url: "assets/skybox.env",
				isCube: true,
				coordinatesMode: 5,
			};

			const texture = SerializationHelper._TextureParser(source, scene, "/scene/");

			expect(source.name).toBe("assets/skybox.env");
			expect(source.url).toBe("assets/skybox.env");
			expect(texture?.name).toBe("assets/skybox.env");
		});

		test("should not convert .hdr skybox reflection texture to .ktx2", () => {
			const scene = createMockScene();
			const source = {
				name: "assets/skybox.hdr",
				url: "assets/skybox.hdr",
				isCube: true,
				customType: "BABYLON.HDRCubeTexture",
				coordinatesMode: 5,
			};

			const texture = SerializationHelper._TextureParser(source, scene, "/scene/");

			expect(source.name).toBe("assets/skybox.hdr");
			expect(source.url).toBe("assets/skybox.hdr");
			expect(texture?.name).toBe("assets/skybox.hdr");
		});

		test("should not convert unsupported texture extensions to .ktx2", () => {
			const scene = createMockScene();

			for (const path of ["assets/sky.env", "assets/sky.hdr", "assets/sky.dds", "assets/sky.exr", "assets/photo.webp", "assets/lut.3dl", "assets/already.ktx2"]) {
				const source = {
					name: path,
					url: path,
				};

				SerializationHelper._TextureParser(source, scene, "/scene/");

				expect(source.name).toBe(path);
				expect(source.url).toBe(path);
			}
		});

		test("should not convert cube, render target, video, custom, base64, data/blob, or extensionless textures to .ktx2", () => {
			const scene = createMockScene();
			const cases = [
				{ name: "assets/sky.png", url: "assets/sky.png", isCube: true },
				{ name: "assets/mirror", url: "assets/mirror", isRenderTarget: true },
				{ name: "assets/v1.0/mirror", url: "assets/v1.0/mirror" },
				{ name: "assets/movie.png", url: "assets/movie.png", isVideo: true },
				{ name: "assets/custom.png", url: "assets/custom.png", customType: "BABYLON.EquiRectangularCubeTexture" },
				{ name: "assets/baked.png", base64String: "data:image/png;base64,AAAA" },
				{ name: "data:image/png;base64,AAAA", url: "data:image/png;base64,AAAA" },
				{ name: "blob:https://example.com/1234.png", url: "blob:https://example.com/1234.png" },
			];

			for (const entry of cases) {
				const source = { ...entry };
				SerializationHelper._TextureParser(source, scene, "/scene/");

				expect(source.name).toBe(entry.name);
				expect(source.url).toBe(entry.url);
			}
		});

		test("should respect engine excluded compressed textures", () => {
			const scene = createMockScene({
				excludedCompressedTextures: ["assets/excluded.png", "/scene/assets/excluded-full.jpg", ".bmp"],
			});

			const excludedByRelative = { name: "assets/excluded.png", url: "assets/excluded.png" };
			const excludedByFull = { name: "assets/excluded-full.jpg", url: "assets/excluded-full.jpg" };
			const excludedByExt = { name: "assets/excluded-ext.bmp", url: "assets/excluded-ext.bmp" };
			const allowed = { name: "assets/allowed.png", url: "assets/allowed.png" };

			SerializationHelper._TextureParser(excludedByRelative, scene, "/scene/");
			SerializationHelper._TextureParser(excludedByFull, scene, "/scene/");
			SerializationHelper._TextureParser(excludedByExt, scene, "/scene/");
			SerializationHelper._TextureParser(allowed, scene, "/scene/");

			expect(excludedByRelative.name).toBe("assets/excluded.png");
			expect(excludedByFull.name).toBe("assets/excluded-full.jpg");
			expect(excludedByExt.name).toBe("assets/excluded-ext.bmp");
			expect(allowed.name).toBe("assets/allowed.ktx2");
		});

		test("should not convert textures when KTX2 is disabled", () => {
			setUseKtx2CompressedTextures(false);

			const scene = createMockScene();
			const source = { name: "assets/albedo.png", url: "assets/albedo.png" };

			SerializationHelper._TextureParser(source, scene, "/scene/");

			expect(source.name).toBe("assets/albedo.png");
			expect(source.url).toBe("assets/albedo.png");
		});

		test("should apply quality suffix alongside .ktx2 conversion and restore texture name", () => {
			const scene = createMockScene({ quality: "medium" });
			const source = {
				name: "assets/albedo.png",
				url: "assets/albedo.png",
				metadata: {
					baseSize: { width: 1024, height: 1024 },
				},
			};

			const texture = SerializationHelper._TextureParser(source, scene, "/scene/");

			expect(baseParser).toHaveBeenCalledWith(expect.objectContaining({ name: "assets/albedo_512_512.ktx2", url: "assets/albedo.ktx2" }), scene, "/scene/");
			expect(texture?.name).toBe("assets/albedo.ktx2");
		});
	});
});
