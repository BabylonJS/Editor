import { join } from "path/posix";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { ensureDir, readJSON, remove } from "fs-extra";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { CreateBox, NullEngine, Scene, StandardMaterial, TransformNode } from "babylonjs";

vi.mock("babylonjs-editor-tools", () => ({}));

import { Editor } from "../../src/editor/main";
import { saveMergedDecals } from "../../src/project/save/decals";

describe("project/save/decals", () => {
	let engine: NullEngine;
	let tempDir: string;

	beforeEach(async () => {
		engine = new NullEngine();
		tempDir = mkdtempSync(join(tmpdir(), "bjs-editor-decals-"));
		await ensureDir(join(tempDir, "geometries"));
	});

	afterEach(async () => {
		engine.dispose();
		await remove(tempDir);
	});

	function createDecalScene(): { scene: Scene; editor: Editor } {
		const scene = new Scene(engine);

		const staticGroup = new TransformNode("staticGroup", scene);
		staticGroup.metadata = { isStaticGroup: true };

		const material = new StandardMaterial("decalMat", scene);
		material.id = "decal-mat-uuid";
		material.uniqueId = 500001;

		const decal1 = CreateBox("decal1", { size: 1 }, scene);
		decal1.id = "decal-1-uuid";
		decal1.uniqueId = 500002;
		decal1.parent = staticGroup;
		decal1.material = material;
		decal1.metadata = { decal: {} };

		const decal2 = CreateBox("decal2", { size: 1 }, scene);
		decal2.id = "decal-2-uuid";
		decal2.uniqueId = 500003;
		decal2.parent = staticGroup;
		decal2.material = material;
		decal2.metadata = { decal: {} };

		const editor = {
			layout: {
				preview: { scene },
				console: {
					warn: vi.fn(),
					error: vi.fn(),
				},
			},
		} as unknown as Editor;

		return { scene, editor };
	}

	test("preserves merged decal id, uniqueId, geometryId and geometryUniqueId across saves", async () => {
		const first = createDecalScene();
		await saveMergedDecals(first.editor, {
			scenePath: tempDir,
			relativeScenePath: "scene",
			savedFiles: [],
		});
		first.scene.dispose();

		const firstSaved = await readJSON(join(tempDir, "decals.json"));
		expect(firstSaved).toHaveLength(1);
		expect(firstSaved[0].id).toBeDefined();
		expect(firstSaved[0].uniqueId).toBeDefined();
		expect(firstSaved[0].geometryId).toBeDefined();
		expect(firstSaved[0].geometryUniqueId).toBeDefined();

		// Re-open in a brand-new scene and save again without modifying anything.
		const second = createDecalScene();
		await saveMergedDecals(second.editor, {
			scenePath: tempDir,
			relativeScenePath: "scene",
			savedFiles: [],
		});
		second.scene.dispose();

		const secondSaved = await readJSON(join(tempDir, "decals.json"));
		expect(secondSaved).toHaveLength(1);
		expect(secondSaved[0].id).toBe(firstSaved[0].id);
		expect(secondSaved[0].uniqueId).toBe(firstSaved[0].uniqueId);
		expect(secondSaved[0].geometryId).toBe(firstSaved[0].geometryId);
		expect(secondSaved[0].geometryUniqueId).toBe(firstSaved[0].geometryUniqueId);
	});
});
