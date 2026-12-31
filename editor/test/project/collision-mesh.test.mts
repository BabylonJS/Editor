import { join } from "path/posix";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { ensureDir, writeJSON, remove } from "fs-extra";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Color3, CreateBox, MeshDebugMode, NullEngine, Scene, SceneLoader, SceneSerializer } from "babylonjs";

vi.mock("babylonjs-editor-tools", () => ({}));

import { Editor } from "../../src/editor/main";
import { CollisionMesh } from "../../src/editor/nodes/collision";
import { loadMeshes } from "../../src/project/load/plugins/meshes";
import { ISceneLoaderPluginOptions } from "../../src/project/load/scene";

describe("project/load/plugins/meshes (CollisionMesh)", () => {
	let engine: NullEngine;
	let scene: Scene;
	let tempDir: string;

	const editor = {
		layout: {
			console: {
				error: vi.fn(),
			},
		},
	} as unknown as Editor;

	beforeEach(async () => {
		engine = new NullEngine();
		scene = new Scene(engine);
		tempDir = mkdtempSync(join(tmpdir(), "bjs-editor-collision-"));
		await ensureDir(join(tempDir, "meshes"));
		(CollisionMesh as any)._debugMaterial = null;
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		(CollisionMesh as any)._debugMaterial = null;
		scene.dispose();
		engine.dispose();
		await remove(tempDir);
	});

	test("restores geometry id and uniqueId for collision meshes despite deferred geometry attachment", async () => {
		// Create a serialized collision mesh JSON matching what saveScene writes.
		const sourceScene = new Scene(engine);
		const box = CreateBox("collider", { size: 1 }, sourceScene);
		box.id = "collision-mesh-uuid";
		box.uniqueId = 1767000000200;
		box.geometry!.id = "collision-geom-uuid";
		box.geometry!.uniqueId = 1767000000201;

		const serialized = SceneSerializer.SerializeMesh(box, false, false);
		serialized.isCollisionMesh = true;
		serialized.collisionMeshType = "cube";
		serialized.meshes.forEach((meshData: any) => {
			meshData.type = "Mesh";
			delete meshData.materialId;
			delete meshData.materialUniqueId;
		});
		delete serialized.materials;
		sourceScene.dispose();

		const filename = "collision-mesh-uuid.json";
		await writeJSON(join(tempDir, "meshes", filename), serialized);

		// SceneLoader.ImportMeshAsync uses XHR in browser; mock it to parse the box directly into the target scene.
		vi.spyOn(SceneLoader, "ImportMeshAsync").mockImplementation(async () => {
			const parsedBox = CreateBox("collider", { size: 1 }, scene);
			parsedBox.id = "collision-mesh-uuid";
			return {
				meshes: [parsedBox],
				particleSystems: [],
				skeletons: [],
				animationGroups: [],
				transformNodes: [],
				geometries: [parsedBox.geometry!],
				lights: [],
				spriteManagers: [],
			};
		});

		const options: ISceneLoaderPluginOptions = {
			scenePath: tempDir,
			relativeScenePath: "",
			projectPath: tempDir,
			loadResult: {
				lights: [],
				cameras: [],
				meshes: [],
				sceneLinks: [],
				transformNodes: [],
				animationGroups: [],
				particleSystems: [],
				soundNodes: [],
				spriteMaps: [],
				spriteManagers: [],
			},
			progress: { step: vi.fn() } as any,
			progressStep: 1,
			assetsCache: {},
		};

		// Provide global BABYLON namespace used by CollisionMesh._createMaterial().
		(globalThis as any).BABYLON = { Color3, MeshDebugMode };

		await loadMeshes(editor, [filename], scene, options);

		// Wait for the setTimeout(..., 0) inside CollisionMesh.CreateFromSourceMesh to re-attach the geometry.
		await new Promise((resolve) => setTimeout(resolve, 10));

		const loaded = options.loadResult.meshes[0] as CollisionMesh;
		expect(loaded).toBeInstanceOf(CollisionMesh);
		expect(loaded.id).toBe("collision-mesh-uuid");
		expect(loaded.uniqueId).toBe(1767000000200);
		expect(loaded.geometry?.id).toBe("collision-geom-uuid");
		expect(loaded.geometry?.uniqueId).toBe(1767000000201);
	});
});
