import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
	AbstractMesh,
	Camera,
	FreeCamera,
	Material,
	MeshBuilder,
	NodeMaterial,
	NullEngine,
	Scene,
	SelectionOutlineLayer,
	StandardMaterial,
	TransformNode,
	Vector3,
} from "babylonjs";

import { normalizeNodeMaterialUniqueIds, warmUpAllSceneMaterials } from "../../../src/tools/material/material";

describe("tools/material/material", () => {
	let engine: NullEngine;
	let scene: Scene;

	beforeEach(() => {
		engine = new NullEngine();
		scene = new Scene(engine);
	});

	afterEach(() => {
		scene.dispose();
		engine.dispose();
	});

	test("normalizes block uniqueIds and editorData without collisions when IDs overlap", () => {
		const source = new NodeMaterial("testNodeMaterial", scene);
		source.setToDefault();
		source.build(false);

		const saved = source.serialize();
		// Force saved block IDs to sequential values that will overlap with freshly parsed UniqueIdGenerator values.
		const blockCount = saved.blocks.length;
		const firstSavedId = saved.blocks[0].id;
		const remappedIds = new Map<number, number>();
		saved.blocks.forEach((block: any, index: number) => {
			const shiftedId = firstSavedId + blockCount + index;
			remappedIds.set(block.id, shiftedId);
			block.id = shiftedId;
		});
		saved.blocks.forEach((block: any) => {
			block.inputs?.forEach((input: any) => {
				if (remappedIds.has(input.targetBlockId)) {
					input.targetBlockId = remappedIds.get(input.targetBlockId);
				}
			});
		});
		saved.outputNodes = saved.outputNodes.map((id: number) => remappedIds.get(id) ?? id);
		saved.editorData = {
			locations: saved.blocks.map((block: any, index: number) => ({
				blockId: block.id,
				x: index * 100,
				y: index * 50,
			})),
			map: Object.fromEntries(saved.blocks.map((block: any) => [String(block.id), block.id])),
		};

		// Simulate loadMeshes: ImportMeshAsync parses one copy of JSON while meshes.ts passes an untouched readJSON copy.
		const parsedCopy = JSON.parse(JSON.stringify(saved));
		const untouchedCopy = JSON.parse(JSON.stringify(saved));

		const reloaded = NodeMaterial.Parse(parsedCopy, scene);
		normalizeNodeMaterialUniqueIds(reloaded, untouchedCopy);

		const resaved = reloaded.serialize();

		expect(resaved.blocks.map((b: any) => b.id)).toEqual(saved.blocks.map((b: any) => b.id));
		expect(resaved.outputNodes).toEqual(saved.outputNodes);
		expect(resaved.editorData.locations).toEqual(saved.editorData.locations);
		expect(resaved.editorData.map).toEqual(saved.editorData.map);

		// Verify idempotence (calling normalize twice keeps everything identical).
		normalizeNodeMaterialUniqueIds(reloaded, untouchedCopy);
		const resavedAgain = reloaded.serialize();
		expect(resavedAgain.editorData.locations).toEqual(saved.editorData.locations);
		expect(resavedAgain.editorData.map).toEqual(saved.editorData.map);
	});

	test("handles in-place parseSerializedObject mutation (reloadNodeMaterial path) without colliding", () => {
		const source = new NodeMaterial("testNodeMaterial2", scene);
		source.setToDefault();
		source.build(false);

		const saved = source.serialize();
		saved.editorData = {
			locations: saved.blocks.map((block: any, index: number) => ({
				blockId: block.id,
				x: index * 120,
				y: index * 40,
			})),
			map: Object.fromEntries(saved.blocks.map((block: any) => [String(block.id), block.id])),
		};

		const target = new NodeMaterial("reloaded", scene);
		const dataPassedDirectly = JSON.parse(JSON.stringify(saved));
		target.parseSerializedObject(dataPassedDirectly);
		normalizeNodeMaterialUniqueIds(target, dataPassedDirectly);

		const resaved = target.serialize();

		expect(resaved.blocks.map((b: any) => b.id)).toEqual(saved.blocks.map((b: any) => b.id));
		expect(resaved.editorData.locations).toEqual(saved.editorData.locations);
		expect(resaved.editorData.map).toEqual(saved.editorData.map);
	});

	describe("warmUpAllSceneMaterials", () => {
		let camera: FreeCamera;
		let material: StandardMaterial;
		let drawn: Set<string>;

		/**
		 * Adds to the given set what is drawn using the given material: by which camera, which mesh and with or without its instances.
		 */
		function recordDraws(material: Material, draws: Set<string>): void {
			material.onBindObservable.add((mesh: AbstractMesh) => {
				const instanced = material.getEffect()?.defines.includes("#define INSTANCES");
				draws.add(`${scene.activeCamera?.name}: ${mesh.name}${instanced ? " (instanced)" : ""}`);
			});
		}

		function createBox(name: string, boxMaterial: Material = material) {
			const mesh = MeshBuilder.CreateBox(name, { size: 1 }, scene);
			mesh.material = boxMaterial;
			return mesh;
		}

		beforeEach(() => {
			vi.useFakeTimers();

			engine.getCaps().instancedArrays = true;

			camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
			material = new StandardMaterial("material", scene);

			drawn = new Set<string>();
			recordDraws(material, drawn);
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		/**
		 * Warms up the scene and returns all the values of the progress.
		 */
		async function warmUp(): Promise<number[]> {
			const progress: number[] = [];

			let done = false;
			const promise = warmUpAllSceneMaterials(scene, (value) => progress.push(value)).then(() => (done = true));

			for (let i = 0; i < 1000 && !done; ++i) {
				await vi.advanceTimersByTimeAsync(50);
			}

			expect(done).toBe(true);
			await promise;

			return progress;
		}

		test("draws all the meshes, even the ones that are not visible", async () => {
			createBox("visible");
			createBox("behind").position.z = -1000;
			createBox("hidden").isVisible = false;
			createBox("disabled").setEnabled(false);

			const disabledParent = new TransformNode("parent", scene);
			disabledParent.setEnabled(false);
			createBox("child").parent = disabledParent;

			await warmUp();

			expect(Array.from(drawn).sort()).toEqual(["camera: behind", "camera: child", "camera: disabled", "camera: hidden", "camera: visible"]);
		});

		test("draws all the levels of detail, with and without their instances", async () => {
			const mesh = createBox("mesh");
			mesh.addLODLevel(100, createBox("mesh lod"));
			mesh.addLODLevel(200, null);

			const source = createBox("source");
			source.addLODLevel(100, createBox("source lod"));
			source.createInstance("instance");
			source.createInstance("mirrored instance").scaling.x = -1;

			await warmUp();

			// A mirrored instance is always drawn alone, without using the levels of detail.
			expect(Array.from(drawn).sort()).toEqual(["camera: mesh", "camera: mesh lod", "camera: source", "camera: source (instanced)", "camera: source lod (instanced)"]);
		});

		test("draws using one camera per kind of camera", async () => {
			createBox("box");

			new FreeCamera("same kind", Vector3.Zero(), scene);
			new FreeCamera("orthographic", Vector3.Zero(), scene).mode = Camera.ORTHOGRAPHIC_CAMERA;

			await warmUp();

			expect(Array.from(drawn).sort()).toEqual(["camera: box", "orthographic: box"]);
		});

		test("draws the meshes in the outline of the selection, then clears the selection", async () => {
			const layer = new SelectionOutlineLayer("outline", scene);
			const addSelection = vi.spyOn(layer, "addSelection");

			const mesh = createBox("mesh");
			const source = createBox("source");
			const instance = source.createInstance("instance");

			await warmUp();

			const selectedMeshes = new Set(addSelection.mock.calls.flatMap(([meshes]) => meshes));
			expect(selectedMeshes).toEqual(new Set([mesh, source, instance]));
			expect(layer.shouldRender()).toBe(false);
		});

		test("has a progress that never goes back and that ends at 1", async () => {
			// Drawing takes time so the meshes are drawn by small groups.
			let time = 0;
			vi.spyOn(performance, "now").mockImplementation(() => (time += 50));

			for (let i = 0; i < 100; ++i) {
				createBox(`box ${i}`);
			}

			const progress = await warmUp();

			expect(progress.length).toBeGreaterThan(10);
			expect(progress).toEqual(progress.slice().sort((a, b) => a - b));
			expect(progress[0]).toBeGreaterThan(0);
			expect(progress.at(-1)).toBe(1);
		});

		test("lets the scene as it was, including each time the hand is given back", async () => {
			const hidden = createBox("hidden");
			hidden.isVisible = false;

			const disabled = createBox("disabled");
			disabled.setEnabled(false);

			createBox("source").createInstance("instance");
			new FreeCamera("orthographic", Vector3.Zero(), scene).mode = Camera.ORTHOGRAPHIC_CAMERA;

			const { getActiveMeshCandidates } = scene;

			const checkScene = () => {
				expect(scene.activeCamera).toBe(camera);
				expect(hidden.isVisible).toBe(false);
				expect(disabled.isEnabled()).toBe(false);
			};

			const onActiveCameraChanged = vi.fn();
			scene.onActiveCameraChanged.add(onActiveCameraChanged);

			let checksCount = 0;
			const promise = warmUpAllSceneMaterials(scene, () => {
				checkScene();
				++checksCount;
			});

			await vi.advanceTimersByTimeAsync(5000);
			await promise;

			checkScene();
			expect(checksCount).toBeGreaterThan(1);

			expect(onActiveCameraChanged).not.toHaveBeenCalled();
			expect(scene.skipFrustumClipping).toBe(false);
			expect(scene.getActiveMeshCandidates).toBe(getActiveMeshCandidates);
			scene.meshes.forEach((mesh) => {
				expect(Object.hasOwn(mesh, "getLOD")).toBe(false);
				expect(Object.hasOwn(mesh, "isEnabled")).toBe(false);
			});
		});

		test("has a progress that ends at 1 even when there is nothing to draw", async () => {
			expect(await warmUp()).toEqual([1]);
		});

		test("draws again the meshes that were not ready", async () => {
			const lateMaterial = new StandardMaterial("late", scene);
			recordDraws(lateMaterial, drawn);

			// Like a texture that starts being loaded the first time its material is used, then a second one that is only asked once the first one is loaded.
			let loadedCount = 0;
			let loading = false;
			vi.spyOn(lateMaterial, "isReadyForSubMesh").mockImplementation((...args) => {
				if (loadedCount < 2 && !loading) {
					loading = true;
					scene.addPendingData(lateMaterial);

					setTimeout(() => {
						++loadedCount;
						loading = false;
						scene.removePendingData(lateMaterial);
					}, 3000);
				}

				return loadedCount === 2 && StandardMaterial.prototype.isReadyForSubMesh.apply(lateMaterial, args);
			});

			createBox("late", lateMaterial);

			await warmUp();

			expect(Array.from(drawn)).toEqual(["camera: late"]);
		});

		test("doesn't wait forever for what is never loaded", async () => {
			scene.addPendingData({});
			createBox("box");

			const progress = await warmUp();

			expect(Array.from(drawn)).toEqual(["camera: box"]);
			expect(progress.at(-1)).toBe(1);
		});

		test("continues when something can't be drawn", async () => {
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

			const brokenMaterial = new StandardMaterial("broken", scene);
			vi.spyOn(brokenMaterial, "bindForSubMesh").mockImplementation(() => {
				throw new Error("broken");
			});

			createBox("broken", brokenMaterial).isVisible = false;

			for (let i = 0; i < 50; ++i) {
				createBox(`box ${i}`).isVisible = false;
			}

			const progress = await warmUp();

			expect(consoleError).toHaveBeenCalled();
			expect(drawn).toContain("camera: box 49");
			expect(progress.at(-1)).toBe(1);

			expect(scene.activeCamera).toBe(camera);
			expect(scene.meshes.some((mesh) => mesh.isVisible)).toBe(false);
		});

		test("does nothing when the scene has no camera", async () => {
			createBox("box");
			camera.dispose();
			scene.activeCamera = null;

			expect(await warmUp()).toEqual([]);
			expect(drawn.size).toBe(0);
		});
	});
});
