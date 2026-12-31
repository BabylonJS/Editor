import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { NodeMaterial, NullEngine, Scene } from "babylonjs";

import { normalizeNodeMaterialUniqueIds } from "../../../src/tools/material/material";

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
});
