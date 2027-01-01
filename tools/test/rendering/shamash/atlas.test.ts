import { describe, expect, test, vi } from "vitest";

import { ShamashAtlas, IShamashTile } from "../../../src/rendering/shamash/atlas";

const megabyte = 1024 * 1024;

function createEngine() {
	const createRenderTargetTexture = vi.fn().mockImplementation(() => ({
		createDepthStencilTexture: vi.fn(),
		dispose: vi.fn(),
	}));

	return { isWebGPU: true, createRenderTargetTexture } as any;
}

function expectNoOverlap(tiles: IShamashTile[]) {
	for (let i = 0; i < tiles.length; ++i) {
		for (let j = i + 1; j < tiles.length; ++j) {
			const a = tiles[i];
			const b = tiles[j];
			const areApart = a.layer !== b.layer || a.x + a.size <= b.x || b.x + b.size <= a.x || a.y + a.size <= b.y || b.y + b.size <= a.y;
			expect(areApart).toBe(true);
		}
	}
}

describe("rendering/shamash/atlas", () => {
	test("should give tiles that never overlap and keep the first layer for what moves", () => {
		const atlas = new ShamashAtlas(createEngine());
		const tiles = [256, 512, 64, 256, 1024, 64].flatMap((size) => atlas.allocate(size, 6, 1024 * megabyte)!);

		expect(tiles.length).toBe(36);
		expect(tiles.every(({ layer }) => layer > 0)).toBe(true);
		expectNoOverlap(tiles);
	});

	test("should use again the tiles that are freed", () => {
		const atlas = new ShamashAtlas(createEngine());
		const first = atlas.allocate(1024, 4, 1024 * megabyte)!;
		const second = atlas.allocate(256, 6, 1024 * megabyte)!;
		atlas.free(first);

		const third = atlas.allocate(256, 100, 1024 * megabyte)!;
		expectNoOverlap([...second, ...third]);
		expect(Math.max(...third.map(({ layer }) => layer))).toBe(2);
	});

	test("should give nothing once the memory limit is reached", () => {
		const atlas = new ShamashAtlas(createEngine());

		// 8 MB per layer of 16 bits, one of them being kept for what moves: 64 tiles of 256 texels per layer.
		expect(atlas.allocate(256, 128, 24 * megabyte)).not.toBeNull();
		expect(atlas.allocate(256, 1, 24 * megabyte)).toBeNull();
		expect(atlas.allocate(256, 1, 32 * megabyte)).not.toBeNull();
	});

	test("should free what was already given when all the tiles don't fit", () => {
		const atlas = new ShamashAtlas(createEngine());

		expect(atlas.allocate(256, 65, 16 * megabyte)).toBeNull();
		expect(atlas.allocate(256, 64, 16 * megabyte)).not.toBeNull();
	});

	test("should create the texture again only when needed", () => {
		const engine = createEngine();
		const atlas = new ShamashAtlas(engine);
		expect(atlas.renderTarget).toBeNull();

		atlas.allocate(256, 6, 1024 * megabyte);
		expect(atlas.prepare()).toBe(true);
		expect(atlas.prepare()).toBe(false);
		expect(atlas.isHighPrecision).toBe(false);
		expect(atlas.memorySize).toBe(16 * megabyte);

		// Still fits in the same layer.
		atlas.allocate(256, 6, 1024 * megabyte);
		expect(atlas.prepare()).toBe(false);

		// Twice as much memory is needed for more precision.
		atlas.needsHighPrecision = true;
		const big = atlas.allocate(1024, 6, 1024 * megabyte)!;
		expect(atlas.prepare()).toBe(true);
		expect(atlas.isHighPrecision).toBe(true);
		expect(atlas.memorySize).toBe(4 * 16 * megabyte);

		expect(atlas.exceeds(64 * megabyte)).toBe(false);
		expect(atlas.exceeds(63 * megabyte)).toBe(true);

		atlas.free(big);
		atlas.needsHighPrecision = false;
		expect(atlas.prepare()).toBe(true);
		expect(atlas.memorySize).toBe(16 * megabyte);

		expect(engine.createRenderTargetTexture).toHaveBeenCalledTimes(3);

		atlas.dispose();
		expect(atlas.renderTarget).toBeNull();
		expect(atlas.memorySize).toBe(0);
	});
});
