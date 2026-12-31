import { describe, expect, test, vi } from "vitest";

import { applyShadowsQuality, configureShadowMapRenderListPredicate } from "../../src/tools/light";

describe("tools/light", () => {
	const createClusteredLightContainer = () => {
		const shadowMap = { renderListPredicate: undefined, resize: vi.fn(), getSize: () => ({ width: 2048 }) };

		return {
			shadowMap,
			shadowsResolutionScale: 1,
			getClassName: () => "Shamash",
			getShadowGenerator: () => ({ getShadowMap: () => shadowMap }),
		};
	};

	describe("configureShadowMapRenderListPredicate", () => {
		test("should leave the shadows of the clustered light container as they are", () => {
			const container = createClusteredLightContainer();
			configureShadowMapRenderListPredicate({ lights: [container] } as any);

			expect(container.shadowMap.renderListPredicate).toBeUndefined();
		});
	});

	describe("applyShadowsQuality", () => {
		test("should scale the resolution of the shadows of the clustered light container", () => {
			const container = createClusteredLightContainer();
			const scene = { lights: [container], executeWhenReady: vi.fn() } as any;

			for (const [quality, scale] of [
				["very-low", 0.125],
				["low", 0.25],
				["medium", 0.5],
				["high", 1],
			] as const) {
				applyShadowsQuality(quality, scene);
				expect(container.shadowsResolutionScale).toBe(scale);
			}

			expect(container.shadowMap.resize).not.toHaveBeenCalled();
		});
	});
});
