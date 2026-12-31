import { describe, expect, test } from "vitest";

import {
	findShamashCubeSides,
	getShamashCubeView,
	getShamashGuard,
	getShamashInnerShare,
	getShamashSpotView,
	getShamashTilePosition,
	getShamashVisibility,
	IShamashView,
	packShamashTile,
	ShamashLayerPacker,
	shamashCubeSides,
	shamashLayerSize,
	ShamashVisibility,
} from "../../../src/rendering/shamash/views";

/**
 * A generator that always gives the same numbers, so a test that fails fails again.
 */
function createRandom(seed: number): () => number {
	return () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
		return (seed >>> 0) / 4294967296;
	};
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Returns wether or not a point is seen through a tile, as the shader that draws it does.
 */
function isSeen(view: IShamashView, x: number, y: number, z: number): boolean {
	const way = [x - view.x, y - view.y, z - view.z];
	const along = dot(way, view.ahead);

	return along > view.near && Math.max(Math.abs(dot(way, view.right)), Math.abs(dot(way, view.up))) * view.spread <= along;
}

function getPointInSphere(random: () => number, radius: number): [number, number, number] {
	for (;;) {
		const point = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1] as [number, number, number];
		if (Math.hypot(...point) <= 1) {
			return point.map((value) => value * radius) as [number, number, number];
		}
	}
}

describe("rendering/shamash/views", () => {
	describe("packShamashTile", () => {
		test("should return an address the shaders can read", () => {
			for (const [x, y, layer] of [
				[0, 0, 0],
				[64, 0, 1],
				[1984, 1984, 255],
				[512, 1024, 7],
			]) {
				const address = packShamashTile(x, y, layer);
				expect(Math.fround(address)).toBe(address);

				const high = Math.floor(address / 4096);
				const low = address - high * 4096;
				const row = Math.floor(low / 64);
				expect([(low - row * 64) * 64, row * 64, high]).toEqual([x, y, layer]);
			}
		});
	});

	describe("getShamashTilePosition", () => {
		test("should return a different position for each tile of a layer", () => {
			for (const size of [64, 256, 1024]) {
				const count = (shamashLayerSize / size) ** 2;
				const positions = Array.from({ length: count }, (_, index) => getShamashTilePosition(index, size));

				expect(new Set(positions.map(({ x, y }) => `${x},${y}`)).size).toBe(count);
				expect(positions.every(({ x, y }) => x % size === 0 && y % size === 0 && x < shamashLayerSize && y < shamashLayerSize)).toBe(true);
			}
		});
	});

	describe("getShamashInnerShare", () => {
		test("should keep room around the tiles for the filter", () => {
			expect(getShamashGuard(0)).toBe(2);
			expect(getShamashGuard(8)).toBeGreaterThanOrEqual(8 * 0.66);

			expect(getShamashInnerShare(256, 2)).toBeCloseTo(1 - 4 / 256);
			expect(getShamashInnerShare(64, 1000)).toBe(0.25);
		});
	});

	describe("findShamashCubeSides", () => {
		test.each([
			[64, 2],
			[512, 2],
			[64, 9],
		])("should never forget a side through which a part of the sphere is seen, for a tile of %i texels with %i of them around", (size, guard) => {
			const random = createRandom(1);
			const innerShare = getShamashInnerShare(size, guard);
			const views = shamashCubeSides.map((_, side) => getShamashCubeView({ x: 0, y: 0, z: 0, innerShare, near: 0.001, reach: 1e6 }, side));

			for (let i = 0; i < 400; ++i) {
				const radius = 5 + random() * 200;
				const [x, y, z] = getPointInSphere(random, 600);
				const sides = findShamashCubeSides(x, y, z, radius, innerShare);

				for (let j = 0; j < 40; ++j) {
					const [offX, offY, offZ] = getPointInSphere(random, radius);
					views.forEach((view, side) => {
						if (isSeen(view, x + offX, y + offY, z + offZ)) {
							expect(sides & (1 << side)).not.toBe(0);
						}
					});
				}
			}
		});

		test("should not return the sides that are far from the sphere", () => {
			expect(findShamashCubeSides(500, 0, 0, 10, 0.95)).toBe(0b000001);
			expect(findShamashCubeSides(-500, 0, 0, 10, 0.95)).toBe(0b000010);
			expect(findShamashCubeSides(0, 500, 0, 10, 0.95)).toBe(0b000100);
			expect(findShamashCubeSides(0, 0, -500, 10, 0.95)).toBe(0b100000);
			expect(findShamashCubeSides(0, 0, 0, 10, 0.95)).toBe(0b111111);
		});
	});

	describe("getShamashSpotView", () => {
		const eye = { x: 0, y: 0, z: 0, innerShare: 0.98, near: 10, reach: 1000 };

		test("should return a frame that is square and never mirrored, whatever the direction", () => {
			const random = createRandom(2);
			const directions = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, -1], [0.001, -1, 0], ...Array.from({ length: 200 }, () => getPointInSphere(random, 1))];

			for (const [x, y, z] of directions) {
				const length = Math.hypot(x, y, z);
				const { right, up, ahead } = getShamashSpotView(eye, { x: x / length, y: y / length, z: z / length }, 1);

				expect(Math.hypot(...right)).toBeCloseTo(1, 6);
				expect(Math.hypot(...up)).toBeCloseTo(1, 6);
				expect(dot(right, up)).toBeCloseTo(0, 6);
				expect(dot(right, ahead)).toBeCloseTo(0, 6);
				expect(dot(up, ahead)).toBeCloseTo(0, 6);

				// The shaders find the direction from the two others.
				const found = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
				expect(dot(found, ahead)).toBeCloseTo(1, 6);
			}
		});

		test("should contain all the cone of the light", () => {
			for (const angle of [0.1, 0.8, 1.5, 2]) {
				const view = getShamashSpotView(eye, { x: 0, y: 0, z: 1 }, angle);

				for (let turn = 0; turn < Math.PI * 2; turn += 0.1) {
					const aside = Math.tan(angle / 2) * 0.999;
					expect(isSeen(view, Math.cos(turn) * aside * 100, Math.sin(turn) * aside * 100, 100)).toBe(true);
				}
			}
		});
	});

	describe("getShamashVisibility", () => {
		test("should be right about all the points of the sphere", () => {
			const random = createRandom(3);
			const eye = { x: 10, y: -20, z: 30, innerShare: getShamashInnerShare(256, 2), near: 10, reach: 900 };
			const views = [
				...shamashCubeSides.map((_, side) => getShamashCubeView(eye, side)),
				getShamashSpotView(eye, { x: 0.6, y: -0.8, z: 0 }, 0.7),
				getShamashSpotView(eye, { x: 0, y: 0, z: 1 }, 1.9),
			];

			const counts = { [ShamashVisibility.Outside]: 0, [ShamashVisibility.Crossing]: 0, [ShamashVisibility.Inside]: 0 };

			for (let i = 0; i < 600; ++i) {
				const radius = 2 + random() * 120;
				const [x, y, z] = getPointInSphere(random, 1000);

				for (const view of views) {
					const visibility = getShamashVisibility(view, x, y, z, radius);
					++counts[visibility];

					for (let j = 0; j < 12; ++j) {
						const [offX, offY, offZ] = getPointInSphere(random, radius);
						const seen = isSeen(view, x + offX, y + offY, z + offZ);
						const isReached = Math.hypot(x + offX - view.x, y + offY - view.y, z + offZ - view.z) <= view.reach;

						if (visibility === ShamashVisibility.Outside) {
							expect(seen && isReached).toBe(false);
						} else if (visibility === ShamashVisibility.Inside) {
							expect(seen).toBe(true);
						}
					}
				}
			}

			expect(Object.values(counts).every((count) => count > 50)).toBe(true);
		});
	});

	describe("ShamashLayerPacker", () => {
		test("should never give the same place twice and should fill the layer", () => {
			const packer = new ShamashLayerPacker();
			const random = createRandom(4);

			for (let round = 0; round < 20; ++round) {
				const sizes = Array.from({ length: 80 }, () => 64 * 2 ** Math.floor(random() * 5)).sort((a, b) => b - a);
				const taken = new Set<number>();
				let area = 0;

				packer.reset();
				for (const size of sizes) {
					const place = packer.add(size);
					if (!place) {
						// There is really no room left.
						expect(area + size * size).toBeGreaterThan(shamashLayerSize ** 2);
						continue;
					}

					area += size * size;
					expect(place.x + size).toBeLessThanOrEqual(shamashLayerSize);
					expect(place.y + size).toBeLessThanOrEqual(shamashLayerSize);

					for (let x = place.x; x < place.x + size; x += 64) {
						for (let y = place.y; y < place.y + size; y += 64) {
							const unit = x + y * shamashLayerSize;
							expect(taken.has(unit)).toBe(false);
							taken.add(unit);
						}
					}
				}
			}
		});
	});
});
