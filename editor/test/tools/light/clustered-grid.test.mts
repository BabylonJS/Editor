import { describe, expect, test } from "vitest";

import { computeClusteredLightGrid, IClusteredLightView } from "../../../src/tools/light/clustered-grid";

function getView(view?: Partial<IClusteredLightView>): IClusteredLightView {
	return { lightsCount: 40, width: 1920, height: 1080, near: 1, far: 20_000, exposure: 1, isToneMapped: true, ...view };
}

describe("tools/light/clustered-grid", () => {
	test("should split the screen in almost square tiles", () => {
		expect(computeClusteredLightGrid(getView())).toMatchObject({ horizontalTiles: 32, verticalTiles: 16 });
		expect(computeClusteredLightGrid(getView({ width: 1716, height: 532 }))).toMatchObject({ horizontalTiles: 48, verticalTiles: 16 });
		expect(computeClusteredLightGrid(getView({ width: 1080, height: 1920 }))).toMatchObject({ horizontalTiles: 8, verticalTiles: 16 });
	});

	test("should have more slices the further the camera sees", () => {
		expect(computeClusteredLightGrid(getView()).depthSlices).toBe(24);
		expect(computeClusteredLightGrid(getView({ far: 1_500_000 })).depthSlices).toBe(32);
		expect(computeClusteredLightGrid(getView({ near: 0.1, far: 1 })).depthSlices).toBe(8);
	});

	test("should never let out what can be seen of a light", () => {
		expect(computeClusteredLightGrid(getView()).lightCutoff).toBe(0.01);
		expect(computeClusteredLightGrid(getView({ exposure: 2.4 })).lightCutoff).toBe(0.0042);
		expect(computeClusteredLightGrid(getView({ isToneMapped: false })).lightCutoff).toBe(0.002);
		expect(computeClusteredLightGrid(getView({ exposure: 1000 })).lightCutoff).toBeGreaterThan(0);
	});

	test("should compute all the lights when there are only a few of them", () => {
		const all = { horizontalTiles: 1, verticalTiles: 1, depthSlices: 1, lightCutoff: 0 };

		expect(computeClusteredLightGrid(getView({ lightsCount: 0 }))).toEqual(all);
		expect(computeClusteredLightGrid(getView({ lightsCount: 5 }))).toEqual(all);
		expect(computeClusteredLightGrid(getView({ lightsCount: 6 }))).not.toEqual(all);
	});

	test("should always return valid values", () => {
		for (const view of [getView({ near: 0 }), getView({ far: 0 }), getView({ far: Infinity }), getView({ width: 0 }), getView({ height: 0 }), getView({ exposure: 0 })]) {
			for (const value of Object.values(computeClusteredLightGrid(view))) {
				expect(Number.isFinite(value)).toBe(true);
				expect(value).toBeGreaterThan(0);
			}
		}
	});
});
