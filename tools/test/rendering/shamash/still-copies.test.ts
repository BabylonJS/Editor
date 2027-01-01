import { describe, expect, test } from "vitest";

import { IShamashCaster, IShamashCasterGroup } from "../../../src/rendering/shamash/casters";
import { ShamashStillCopies } from "../../../src/rendering/shamash/still-copies";
import {
	findShamashCubeSides,
	getShamashCubeView,
	getShamashInnerShare,
	getShamashSpotView,
	getShamashVisibility,
	IShamashEye,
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

const groups = Array.from({ length: 6 }, (_, index) => ({ start: index }) as unknown as IShamashCasterGroup);

function createCaster(random: () => number, size: number): IShamashCaster {
	const count = random() < 0.1 ? Math.ceil(random() * 40) : 1;
	const caster = {
		count,
		groups: groups.slice(0, random() < 0.2 ? 1 + Math.floor(random() * 3) : 1),
		spheres: new Float32Array(count * 4),
		worlds: new Float32Array(count * 12),
	};

	return place(caster as unknown as IShamashCaster, random, size);
}

function place(caster: IShamashCaster, random: () => number, size: number): IShamashCaster {
	for (let i = 0; i < caster.count; ++i) {
		caster.spheres.set([(random() - 0.5) * size, (random() - 0.5) * size * 0.2, (random() - 0.5) * size, random() ** 4 * 300], i * 4);
		caster.worlds.fill(random(), i * 12, (i + 1) * 12);
	}

	return caster;
}

describe("rendering/shamash/still-copies", () => {
	const size = 8000;

	/**
	 * Returns what is found and what must be, each copy told by its caster, its index, its triangles and where it is.
	 */
	const createChecks = (still: ShamashStillCopies, all: Set<IShamashCaster>) => {
		const names = new Map<IShamashCaster, number>();
		const getName = (caster: IShamashCaster) => {
			if (!names.has(caster)) {
				names.set(caster, names.size);
			}
			return names.get(caster);
		};

		const describeCopy = (caster: IShamashCaster, copy: number, group: IShamashCasterGroup, world: Float32Array, seen: number) =>
			[getName(caster), copy, group.start, world[0], world[11], seen].join(" ");

		const getFound = (places: number[], seen: number[]) =>
			places.map((at, index) => describeCopy(still.casters[at], still.copies[at], still.groups[at], still.worlds.subarray(at * 12, at * 12 + 12), seen[index])).sort();

		const getExpected = (getSeen: (sphere: Float32Array) => number) => {
			const expected: string[] = [];
			all.forEach((caster) => {
				for (let copy = 0; copy < caster.count; ++copy) {
					const seen = getSeen(caster.spheres.subarray(copy * 4, copy * 4 + 4));
					if (seen) {
						caster.groups.forEach((group) => expected.push(describeCopy(caster, copy, group, caster.worlds.subarray(copy * 12, copy * 12 + 12), seen)));
					}
				}
			});
			return expected.sort();
		};

		return { getFound, getExpected };
	};

	const createEye = (random: () => number): IShamashEye => ({
		x: (random() - 0.5) * size,
		y: (random() - 0.5) * 400,
		z: (random() - 0.5) * size,
		innerShare: getShamashInnerShare(512, 2),
		near: 5,
		reach: 200 + random() * 3000,
	});

	test("should find what the lights see, whatever has changed", () => {
		const random = createRandom(7);
		const still = new ShamashStillCopies();
		const all = new Set<IShamashCaster>();
		const { getFound, getExpected } = createChecks(still, all);

		let foundCount = 0;
		for (let step = 0; step < 60; ++step) {
			// A scene that is loaded, then things that come, go and are moved, few of them or a lot of them at once.
			const changesCount = step === 0 ? 700 : Math.ceil(random() ** 3 * 300);
			for (let i = 0; i < changesCount; ++i) {
				const casters = Array.from(all);
				const caster = casters[Math.floor(random() * casters.length)];
				const what = step === 0 ? 0 : random();

				if (what < 0.35) {
					const added = createCaster(random, size);
					all.add(added);
					still.set(added);
				} else if (caster && what < 0.7) {
					all.delete(caster);
					still.delete(caster);
				} else if (caster) {
					still.set(place(caster, random, size));
				}
			}

			const eye = createEye(random);
			const views = [...[0, 1, 2, 3, 4, 5].map((side) => getShamashCubeView(eye, side)), getShamashSpotView(eye, { x: 0.3, y: -0.9, z: 0.31623 }, 1.2)];

			for (const view of views) {
				const places: number[] = [];
				const visibilities: ShamashVisibility[] = [];
				still.findInView(view, places, visibilities);

				foundCount += places.length;
				expect(getFound(places, visibilities)).toEqual(getExpected(([x, y, z, radius]) => getShamashVisibility(view, x, y, z, radius)));
			}

			const sides = Math.floor(random() * 63) + 1;
			const places: number[] = [];
			const seenSides: number[] = [];
			still.findInCube(eye, sides, places, seenSides);

			expect(getFound(places, seenSides)).toEqual(
				getExpected(([x, y, z, radius]) =>
					Math.hypot(x - eye.x, y - eye.y, z - eye.z) <= eye.reach + radius ? findShamashCubeSides(x - eye.x, y - eye.y, z - eye.z, radius, eye.innerShare) & sides : 0
				)
			);
		}

		expect(foundCount).toBeGreaterThan(1000);
	});

	test("should only leave aside what is nowhere", () => {
		const random = createRandom(3);
		const still = new ShamashStillCopies();

		const near = Array.from({ length: 200 }, () => createCaster(random, 100));
		const lost = createCaster(random, 100);
		near.concat(lost).forEach((caster) => still.set(caster));

		const eye = { x: 0, y: 0, z: 0, innerShare: getShamashInnerShare(512, 2), near: 1, reach: 5000 };
		const count = () => {
			const places: number[] = [];
			still.findInCube(eye, 63, places, []);
			return places.length;
		};

		const all = count();
		expect(all).toBe(near.concat(lost).reduce((sum, caster) => sum + caster.count * caster.groups.length, 0));

		lost.spheres.fill(NaN);
		still.set(lost);
		expect(count()).toBe(all - lost.count * lost.groups.length);

		place(lost, random, 100);
		still.set(lost);
		expect(count()).toBe(all);
	});
});
