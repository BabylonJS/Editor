import { beforeEach, describe, expect, test } from "vitest";

import { AbstractMesh, CreateBox, DirectionalLight, FreeCamera, Mesh, NullEngine, Scene, ShadowGenerator, StandardMaterial, Vector3 } from "babylonjs";

import { IShadowSettings, ShadowCasters } from "../../../../src/tools/scene/optimizations/shadows/casters";

describe("tools/scene/optimizations/shadows/casters", () => {
	let scene: Scene;
	let camera: FreeCamera;
	let settings: IShadowSettings;

	let casters: ShadowCasters;
	let renderList: AbstractMesh[];

	beforeEach(() => {
		scene = new Scene(new NullEngine());
		camera = new FreeCamera("camera", Vector3.Zero(), scene);

		const generator = new ShadowGenerator(512, new DirectionalLight("light", Vector3.Down(), scene));
		settings = { generator, shadowMap: generator.getShadowMap()!, canDraw: false, shadersVersion: 0 };

		casters = new ShadowCasters(scene);
		renderList = [];
	});

	function createBox(name: string): Mesh {
		const box = CreateBox(name, { size: 1 }, scene);
		box.material = new StandardMaterial(name, scene);

		renderList.push(box);
		return box;
	}

	/**
	 * Returns wether or not something has changed since the last time.
	 */
	function update(): boolean {
		const { version } = casters;

		scene.incrementRenderId();
		camera.getViewMatrix(true);
		casters.update(renderList, settings, scene.getRenderId());

		return casters.version !== version;
	}

	test("should not tell that something has changed when nothing has", () => {
		createBox("box").createInstance("instance");

		expect(update()).toBe(true);

		update();
		expect(update()).toBe(false);
		expect(update()).toBe(false);
	});

	test("should tell when a caster is moved, even by a parent", () => {
		const parent = createBox("parent");
		const box = createBox("box");
		box.parent = parent;
		update();
		update();

		const before = casters.matrixVersions[1];

		parent.position.x += 1;
		expect(update()).toBe(true);
		expect(casters.matrixVersions[1]).toBeGreaterThan(before);
		expect(casters.matrices[16 + 12]).toBe(1);
		expect(casters.bounds[6]).toBeCloseTo(1);

		expect(update()).toBe(false);
	});

	test("should not tell that a caster has moved when its matrix is only computed again", () => {
		const box = createBox("box");
		update();
		update();

		box.computeWorldMatrix(true);
		expect(update()).toBe(false);
	});

	test("should tell when a caster is hidden, and no longer draw it", () => {
		const box = createBox("box");
		update();
		update();
		expect(casters.groupIndices[0]).toBe(0);

		box.isVisible = false;
		expect(update()).toBe(true);
		expect(casters.groupIndices[0]).toBe(-1);

		box.isVisible = true;
		expect(update()).toBe(true);
		expect(casters.groupIndices[0]).toBe(0);

		box.setEnabled(false);
		expect(update()).toBe(true);
		expect(casters.groupIndices[0]).toBe(-1);
	});

	test("should tell when what draws a caster is changed", () => {
		const box = createBox("box");
		update();
		update();

		box.material!.backFaceCulling = false;
		expect(update()).toBe(true);
		expect(update()).toBe(false);

		box.material = new StandardMaterial("other", scene);
		expect(update()).toBe(true);
	});

	test("should tell when casters are added or removed", () => {
		createBox("box");
		update();
		update();

		const { layoutVersion } = casters;

		createBox("other");
		expect(update()).toBe(true);
		expect(casters.count).toBe(2);
		expect(casters.layoutVersion).toBeGreaterThan(layoutVersion);

		renderList.pop();
		expect(update()).toBe(true);
		expect(casters.count).toBe(1);
	});

	test("should draw a mesh and its instances together, except the mirrored ones", () => {
		const box = createBox("box");
		const instance = box.createInstance("instance");
		const mirrored = box.createInstance("mirrored");
		renderList.push(instance, mirrored);

		update();
		expect(casters.groups).toHaveLength(1);
		expect(casters.groups[0].castersCount).toBe(3);
		expect(casters.groups[0].isInstanced).toBe(true);

		mirrored.scaling.x = -1;
		update();
		expect(casters.groups).toHaveLength(2);
		expect(casters.groups.map((group) => [group.castersCount, group.isMirrored])).toEqual([
			[2, false],
			[1, true],
		]);
	});

	test("should draw the level of detail that is on screen", () => {
		const box = createBox("box");
		const level = CreateBox("level", { size: 1 }, scene);
		box.addLODLevel(10, level);

		const getDrawn = () => casters.groups[casters.groupIndices[0]]?.mesh.name;

		update();
		expect(getDrawn()).toBe("box");

		camera.position.z = -50;
		expect(update()).toBe(true);
		expect(getDrawn()).toBe("level");
	});
});
