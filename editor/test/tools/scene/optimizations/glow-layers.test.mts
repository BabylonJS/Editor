import { beforeEach, describe, expect, test } from "vitest";

import { Color3, CreateBox, FreeCamera, GlowLayer, NullEngine, Scene, StandardMaterial, Vector3 } from "babylonjs";

import { enableGlowLayersCulling } from "../../../../src/tools/scene/optimizations/layers/glow";

describe("tools/scene/optimizations/layers/glow", () => {
	let scene: Scene;
	let layer: GlowLayer;
	let material: StandardMaterial;

	beforeEach(() => {
		scene = new Scene(new NullEngine());

		const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
		camera.setTarget(Vector3.Zero());

		material = new StandardMaterial("material", scene);
		CreateBox("box", { size: 1 }, scene).material = material;

		layer = new GlowLayer("layer", scene);
		enableGlowLayersCulling(scene);
	});

	/**
	 * Returns wether or not the layer is rendered in the next frame. Not in the first one, for its texture to have the size of the screen.
	 */
	function isRendered(): boolean {
		scene.render();
		scene.render();

		return layer.shouldRender();
	}

	test("should only be rendered when something glows", () => {
		expect(isRendered()).toBe(false);

		material.emissiveColor = Color3.Red();
		expect(isRendered()).toBe(true);

		material.emissiveColor = Color3.Black();
		expect(isRendered()).toBe(false);
	});

	test("should not be rendered when what glows is not on screen or excluded", () => {
		const box = scene.getMeshByName("box")!;
		material.emissiveColor = Color3.Red();

		box.position.z = -100;
		expect(isRendered()).toBe(false);

		box.position.z = 0;
		expect(isRendered()).toBe(true);

		layer.addExcludedMesh(box as any);
		expect(isRendered()).toBe(false);
	});

	test("should be rendered when it does something else than adding light", () => {
		layer.customEmissiveColorSelector = (_mesh, _subMesh, _material, result) => result.set(1, 0, 0, 1);
		expect(isRendered()).toBe(true);
	});
});
