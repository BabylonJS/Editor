import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NodeParticleSystemSet, NullEngine, Scene } from "babylonjs";

vi.mock("babylonjs-editor-tools", () => ({}));

import { NodeParticleSystemSetMesh } from "../../../src/editor/nodes/node-particle-system";
import { normalizeNodeParticleSystemSetUniqueIds } from "../../../src/tools/particles/particle";

describe("tools/particles/particle", () => {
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

	test("normalizes block uniqueIds and editorData without collisions on reload", () => {
		const source = NodeParticleSystemSet.CreateDefault("testParticles");
		const saved = source.serialize();
		saved.editorData = {
			locations: saved.blocks.map((block: any, index: number) => ({
				blockId: block.id,
				x: index * 100,
				y: index * 50,
			})),
			map: Object.fromEntries(saved.blocks.map((block: any) => [String(block.id), block.id])),
		};

		const parsedCopy = JSON.parse(JSON.stringify(saved));
		const untouchedCopy = JSON.parse(JSON.stringify(saved));

		const reloaded = NodeParticleSystemSet.Parse(parsedCopy);
		normalizeNodeParticleSystemSetUniqueIds(reloaded, untouchedCopy);

		const resaved = reloaded.serialize();

		expect(resaved.blocks.map((b: any) => b.id)).toEqual(saved.blocks.map((b: any) => b.id));
		expect(resaved.editorData.locations).toEqual(saved.editorData.locations);
		expect(resaved.editorData.map).toEqual(saved.editorData.map);
	});

	test("NodeParticleSystemSetMesh.Parse preserves block IDs and does not mutate input data", async () => {
		const sourceSet = NodeParticleSystemSet.CreateDefault("meshParticles");
		const savedSet = {
			...sourceSet.serialize(),
			id: "npss-uuid-1",
			uniqueId: 1767000000100,
		};
		savedSet.editorData = {
			locations: savedSet.blocks.map((block: any, index: number) => ({
				blockId: block.id,
				x: index * 80,
				y: index * 40,
			})),
			map: Object.fromEntries(savedSet.blocks.map((block: any) => [String(block.id), block.id])),
		};

		const sourceMesh = new NodeParticleSystemSetMesh("particlesMesh", scene);
		sourceMesh.id = "mesh-npss-1";
		sourceMesh.uniqueId = 1767000000101;
		sourceMesh.nodeParticleSystemSet = sourceSet;
		sourceMesh.nodeParticleSystemSet.id = savedSet.id;
		sourceMesh.nodeParticleSystemSet.uniqueId = savedSet.uniqueId;
		sourceMesh.nodeParticleSystemSet.editorData = JSON.parse(JSON.stringify(savedSet.editorData));

		const serializedMesh = sourceMesh.serialize();
		const snapshotBeforeParse = JSON.stringify(serializedMesh);

		// Avoid actually executing GPU/image texture loading inside buildAsync during this unit test.
		vi.spyOn(NodeParticleSystemSet.prototype, "buildAsync").mockResolvedValue({
			emitterNode: null,
			systems: [],
			start: vi.fn(),
			dispose: vi.fn(),
		} as any);

		const reloadedMesh = NodeParticleSystemSetMesh.Parse(serializedMesh, scene, "");
		reloadedMesh.uniqueId = serializedMesh.uniqueId;

		// Input object was not mutated in-place.
		expect(JSON.stringify(serializedMesh)).toBe(snapshotBeforeParse);

		const resavedMesh = reloadedMesh.serialize();
		expect(resavedMesh.nodeParticleSystemSet.id).toBe(serializedMesh.nodeParticleSystemSet.id);
		expect(resavedMesh.nodeParticleSystemSet.uniqueId).toBe(serializedMesh.nodeParticleSystemSet.uniqueId);
		expect(resavedMesh.nodeParticleSystemSet.blocks.map((b: any) => b.id)).toEqual(serializedMesh.nodeParticleSystemSet.blocks.map((b: any) => b.id));
		expect(resavedMesh.nodeParticleSystemSet.editorData.locations).toEqual(serializedMesh.nodeParticleSystemSet.editorData.locations);
		expect(resavedMesh.nodeParticleSystemSet.editorData.map).toEqual(serializedMesh.nodeParticleSystemSet.editorData.map);

		vi.restoreAllMocks();
	});
});
