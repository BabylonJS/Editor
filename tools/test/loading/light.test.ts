import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Light } from "@babylonjs/core/Lights/light";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer";

import { configureLights } from "../../src/loading/light";
import { isClusteredLightContainer, isShamash } from "../../src/tools/guards";
import { getDefaultShamashConfiguration, setShamashLightConfiguration, ShamashFilteringQuality } from "../../src/rendering/shamash/types";

describe("loading/light", () => {
	let engine: NullEngine;
	let scene: Scene;

	const createLight = (id: string): Light => {
		const light = new PointLight(id, Vector3.Zero(), scene);
		light.id = id;
		return light;
	};

	const clusteredLight = {
		horizontalTiles: 32,
		verticalTiles: 16,
		depthSlices: 12,
		maxRange: 5000,
		lights: ["a", "b"],
	};

	beforeEach(() => {
		engine = new NullEngine();
		scene = new Scene(engine);
	});

	afterEach(() => {
		scene.dispose();
		engine.dispose();
	});

	test("should return a container that is the one of Babylon.js", () => {
		const container = configureLights(scene);

		expect(container).toBeInstanceOf(ClusteredLightContainer);
		expect(isShamash(container)).toBe(true);
		expect(isClusteredLightContainer(container)).toBe(true);
		expect(container.lights.length).toBe(0);
		expect(container.shadowsConfiguration).toEqual(getDefaultShamashConfiguration());
	});

	test("should use the container that already exists", () => {
		const container = configureLights(scene);
		expect(configureLights(scene, container)).toBe(container);
	});

	test("should configure the container of a scene saved before its lights were able to generate shadows", () => {
		createLight("a");
		createLight("b");
		scene.metadata = { clusteredLight };

		const container = configureLights(scene);

		expect(container.horizontalTiles).toBe(32);
		expect(container.verticalTiles).toBe(16);
		expect(container.depthSlices).toBe(12);
		expect(container.maxRange).toBe(5000);
		expect(container.lightCutoff).toBe(0);
		expect(container.shadowsConfiguration).toEqual(getDefaultShamashConfiguration());
	});

	test("should configure the light under which nothing is considered to be lit", () => {
		createLight("a");
		scene.metadata = { clusteredLight: { ...clusteredLight, lightCutoff: 0.002 } };

		expect(configureLights(scene).lightCutoff).toBe(0.002);
	});

	test("should configure the shadows of the container", () => {
		setShamashLightConfiguration(createLight("a"), { generateShadows: true });
		createLight("b");
		scene.metadata = { clusteredLight: { ...clusteredLight, shadows: { resolution: 512, filteringQuality: ShamashFilteringQuality.High, darkness: 5 } } };

		const { shadowsConfiguration } = configureLights(scene);

		expect(shadowsConfiguration).toEqual({ ...getDefaultShamashConfiguration(), resolution: 512, filteringQuality: ShamashFilteringQuality.High, darkness: 1 });
	});

	test("should lower the resolution of the shadows as asked for the scene", () => {
		scene.loadingShadowsQuality = "low";
		expect(configureLights(scene).shadowsResolutionScale).toBe(0.25);
	});

	test("should not wait for the shadows when they can't be generated", async () => {
		// The clustered lights are not supported by this engine.
		setShamashLightConfiguration(createLight("a"), { generateShadows: true });
		scene.metadata = { clusteredLight };

		const container = configureLights(scene);
		await container.whenShadowsReadyAsync();

		expect(container.shadows).toBeNull();
		expect(container.getShadowGenerator()).toBeNull();
		expect(() => container.refreshShadows()).not.toThrow();
	});
});
