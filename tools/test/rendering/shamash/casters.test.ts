import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Scene } from "@babylonjs/core/scene";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateLines } from "@babylonjs/core/Meshes/Builders/linesBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";

import "@babylonjs/core/Meshes/instancedMesh";
import "@babylonjs/core/Meshes/thinInstanceMesh";

import { setShamashShadowCaster } from "../../../src/rendering/shamash/types";
import { ShamashCasters } from "../../../src/rendering/shamash/casters";

describe("rendering/shamash/casters", () => {
	let engine: NullEngine;
	let scene: Scene;

	const onChange = vi.fn();

	// The scene tells about its new meshes once the current task is over.
	const waitNewMeshes = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

	const update = (casters: ShamashCasters, framesCount: number) => {
		for (let i = 0; i < framesCount; ++i) {
			scene.incrementRenderId();
			scene.meshes.forEach((mesh) => mesh.computeWorldMatrix(true));
			casters.update();
		}
	};

	beforeEach(() => {
		engine = new NullEngine();
		engine.getCaps().instancedArrays = true;

		scene = new Scene(engine);
		onChange.mockReset();
	});

	afterEach(() => {
		scene.dispose();
		engine.dispose();
	});

	test("should contain the visible opaque meshes only", () => {
		const opaque = CreateBox("opaque", { size: 10 }, scene);
		const hidden = CreateBox("hidden", { size: 10 }, scene);
		const disabled = CreateBox("disabled", { size: 10 }, scene);
		const optedOut = CreateBox("optedOut", { size: 10 }, scene);
		const seeThrough = CreateBox("seeThrough", { size: 10 }, scene);
		const lines = CreateLines("lines", { points: [opaque.position, hidden.position] }, scene);

		hidden.isVisible = false;
		disabled.setEnabled(false);
		setShamashShadowCaster(optedOut, false);
		seeThrough.material = new StandardMaterial("glass", scene);
		seeThrough.material.alpha = 0.5;

		const casters = new ShamashCasters(scene, onChange, () => true);
		update(casters, 10);

		expect(casters.meshes).toEqual([opaque]);
		expect(casters.moving.length).toBe(0);
		expect(lines.isEnabled()).toBe(true);

		casters.dispose();
	});

	test("should load what is needed, and consider that it was always there", () => {
		const needed = CreateBox("needed", { size: 10 }, scene);
		const farAway = CreateBox("farAway", { size: 10 }, scene);
		farAway.position.x = 1000;

		// As the scenes do for the geometries that are in files of their own.
		const load = vi.fn();
		for (const mesh of [needed, farAway]) {
			mesh.delayLoadState = Constants.DELAYLOADSTATE_NOTLOADED;
			mesh._checkDelayState = () => {
				if (mesh.delayLoadState === Constants.DELAYLOADSTATE_NOTLOADED) {
					mesh.delayLoadState = Constants.DELAYLOADSTATE_LOADING;
					load(mesh.name);
				}
				return mesh;
			};
		}

		const casters = new ShamashCasters(scene, onChange, (x) => x < 100);
		update(casters, 40);

		expect(load.mock.calls).toEqual([["needed"]]);
		expect(casters.checkAll()).toBe(false);
		expect(casters.meshes).toEqual([]);

		onChange.mockReset();
		needed.delayLoadState = Constants.DELAYLOADSTATE_LOADED;

		expect(casters.checkAll()).toBe(true);
		update(casters, 1);

		expect(casters.meshes).toEqual([needed]);
		expect(casters.moving.length).toBe(0);
		expect(onChange).toHaveBeenCalled();

		casters.dispose();
	});

	test("should follow what changes in the scene", () => {
		const mesh = CreateBox("mesh", { size: 10 }, scene);
		const material = new StandardMaterial("material", scene);
		mesh.material = material;

		const casters = new ShamashCasters(scene, onChange, () => true);
		update(casters, 10);

		const states: [string, () => void, boolean][] = [
			["hidden", () => (mesh.isVisible = false), false],
			["shown", () => (mesh.isVisible = true), true],
			["see-through", () => (material.alpha = 0.5), false],
			["opaque", () => (material.alpha = 1), true],
			["disabled", () => mesh.setEnabled(false), false],
			["enabled", () => mesh.setEnabled(true), true],
			["opted out", () => setShamashShadowCaster(mesh, false), false],
			["opted in", () => setShamashShadowCaster(mesh, true), true],
		];

		for (const [name, change, casts] of states) {
			change();
			update(casters, 40);
			expect(casters.meshes, name).toEqual(casts ? [mesh] : []);
		}

		mesh.dispose();
		expect(casters.meshes).toEqual([]);
		expect(casters.all).toEqual([]);

		casters.dispose();
	});

	test("should notice the change of a material, whatever the mesh", async () => {
		// What sums up how a mesh is drawn is different for each of them.
		const casters = new ShamashCasters(scene, onChange, () => true);

		for (let i = 1; i < 24; ++i) {
			const mesh = CreateBox(`mesh-${i}`, { size: i }, scene);
			const material = new StandardMaterial(`material-${i}`, scene);
			mesh.material = material;

			await waitNewMeshes();
			update(casters, 40);
			expect(casters.meshes).toContain(mesh);

			material.alpha = 0.5;
			update(casters, 10);
			expect(casters.meshes, `mesh-${i}`).not.toContain(mesh);
		}

		casters.dispose();
	});

	test("should ignore the meshes that are not in the scene anymore when it tells about them", async () => {
		const casters = new ShamashCasters(scene, onChange, () => true);

		const removed = CreateBox("removed", { size: 10 }, scene);
		scene.removeMesh(removed);
		CreateBox("disposed", { size: 10 }, scene).dispose();
		const kept = CreateBox("kept", { size: 10 }, scene);

		await waitNewMeshes();
		update(casters, 10);
		expect(casters.meshes).toEqual([kept]);

		scene.removeMesh(kept);
		update(casters, 10);
		expect(casters.meshes).toEqual([]);

		scene.addMesh(kept);
		await waitNewMeshes();
		update(casters, 10);
		expect(casters.meshes).toEqual([kept]);

		casters.dispose();
	});

	test("should tell where something has changed", () => {
		const mesh = CreateBox("mesh", { size: 10 }, scene);
		mesh.position.set(100, 0, 0);

		const casters = new ShamashCasters(scene, onChange, () => true);
		update(casters, 10);
		onChange.mockReset();

		update(casters, 100);
		expect(onChange).not.toHaveBeenCalled();

		mesh.isVisible = false;
		update(casters, 10);
		expect(onChange).toHaveBeenCalled();

		const [x, y, z, radius] = onChange.mock.calls[0];
		expect([x, y, z]).toEqual([100, 0, 0]);
		expect(radius).toBeCloseTo(Math.hypot(5, 5, 5), 3);

		casters.dispose();
	});

	test("should draw apart what moves, until it stops", () => {
		const mesh = CreateBox("mesh", { size: 10 }, scene);
		const other = CreateBox("other", { size: 10 }, scene);

		const casters = new ShamashCasters(scene, onChange, () => true);
		update(casters, 10);
		expect(casters.moving.length).toBe(0);
		onChange.mockReset();

		mesh.position.x += 5;
		update(casters, 1);
		expect(casters.moving.map((caster) => caster.mesh)).toEqual([mesh]);

		// Erased from where it was only.
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange.mock.calls[0][0]).toBe(0);

		for (let i = 0; i < 100; ++i) {
			mesh.position.x += 1;
			update(casters, 1);
		}
		expect(casters.moving.map((caster) => caster.mesh)).toEqual([mesh]);
		expect(onChange).toHaveBeenCalledTimes(1);

		update(casters, 40);
		expect(casters.moving.length).toBe(0);
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange.mock.calls[1][0]).toBe(105);
		expect(casters.meshes).toEqual([mesh, other]);

		casters.dispose();
	});

	test("should remember the meshes that emit light", () => {
		const bulb = CreateBox("bulb", { size: 10 }, scene);
		const material = new StandardMaterial("bulb", scene);
		material.emissiveColor = Color3.White();
		bulb.material = material;
		CreateBox("other", { size: 10 }, scene);

		const casters = new ShamashCasters(scene, onChange, () => true);
		update(casters, 10);
		expect(casters.glowing.map((caster) => caster.mesh)).toEqual([bulb]);

		material.emissiveColor = Color3.Black();
		update(casters, 10);
		expect(casters.glowing.map((caster) => caster.mesh)).toEqual([bulb]);

		bulb.dispose();
		expect(casters.glowing).toEqual([]);

		casters.dispose();
	});

	test("should follow each instance and each thin instance", () => {
		const mesh = CreateBox("mesh", { size: 10 }, scene);
		const instance = mesh.createInstance("instance");
		instance.position.x = 50;

		const casters = new ShamashCasters(scene, onChange, () => true);
		update(casters, 10);

		expect(casters.meshes).toEqual([mesh, instance]);

		// Drawn with the same triangles.
		const [first, second] = casters.all;
		expect(first.groups.length).toBe(1);
		expect(first.groups[0]).toBe(second.groups[0]);
		expect(Array.from(second.spheres.slice(0, 3))).toEqual([50, 0, 0]);

		casters.dispose();

		const thin = CreateBox("thin", { size: 10 }, scene);
		thin.position.y = 7;
		thin.thinInstanceAdd([Matrix.Translation(10, 0, 0), Matrix.Translation(0, 20, 0), Matrix.Translation(0, 0, 30)]);

		const otherCasters = new ShamashCasters(scene, onChange, () => true);
		update(otherCasters, 10);

		const { count, spheres } = otherCasters.all[2];
		expect(count).toBe(3);
		expect(Array.from(spheres).filter((_, index) => index % 4 !== 3)).toEqual([10, 7, 0, 0, 27, 0, 0, 7, 30]);

		otherCasters.dispose();
	});
});
