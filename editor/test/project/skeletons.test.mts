import { join } from "path/posix";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { ensureDir, remove, writeJSON } from "fs-extra";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Animation, AnimationGroup, Bone, Matrix, Mesh, NullEngine, Scene, Skeleton, TransformNode, Vector3 } from "babylonjs";

vi.mock("babylonjs-editor-tools", () => ({}));

import { Editor } from "../../src/editor/main";
import { loadSkeletons } from "../../src/project/load/plugins/skeletons";
import { ISceneLoaderPluginOptions } from "../../src/project/load/scene";

describe("project/load/plugins/skeletons", () => {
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
		tempDir = mkdtempSync(join(tmpdir(), "bjs-editor-skeletons-"));
		await ensureDir(join(tempDir, "skeletons"));
	});

	afterEach(async () => {
		scene.dispose();
		engine.dispose();
		await remove(tempDir);
	});

	function createOptions(): ISceneLoaderPluginOptions {
		return {
			scenePath: tempDir,
			relativeScenePath: "scene",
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
	}

	test("preserves skeleton uniqueId, bone uniqueIds, linked transform node and dependent serializations across reload", async () => {
		// Build a source scene with a skeleton, two bones (one linked to a TransformNode), a skinned mesh and an animation group.
		const sourceScene = new Scene(engine);

		const jointNode = new TransformNode("hipsJoint", sourceScene);
		jointNode.id = "joint-node-id";
		jointNode.uniqueId = 900001;

		const sourceSkeleton = new Skeleton("characterSkeleton", "skeleton-uuid-1", sourceScene);
		sourceSkeleton["_uniqueId"] = 1767000000001;

		const rootBone = new Bone("hips", sourceSkeleton, null, Matrix.Identity(), Matrix.Identity());
		rootBone.id = "bone-uuid-hips";
		rootBone.uniqueId = 1767000000002;
		rootBone.linkTransformNode(jointNode);

		const childBone = new Bone("spine", sourceSkeleton, rootBone, Matrix.Translation(0, 10, 0), Matrix.Translation(0, 10, 0));
		childBone.id = "bone-uuid-spine";
		childBone.uniqueId = 1767000000003;

		const sourceMesh = new Mesh("skinnedMesh", sourceScene);
		sourceMesh.id = "mesh-uuid-1";
		sourceMesh.uniqueId = 1767000000004;
		sourceMesh.skeleton = sourceSkeleton;

		const anim = new Animation("spineAnim", "position", 30, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CYCLE);
		anim.setKeys([
			{ frame: 0, value: new Vector3(0, 10, 0) },
			{ frame: 30, value: new Vector3(0, 12, 0) },
		]);
		const sourceAnimGroup = new AnimationGroup("idle", sourceScene);
		sourceAnimGroup.addTargetedAnimation(anim, childBone);

		const savedSkeleton = sourceSkeleton.serialize();
		const savedMesh = sourceMesh.serialize();
		const savedAnimGroup = sourceAnimGroup.serialize();

		sourceScene.dispose();

		await writeJSON(join(tempDir, "skeletons", `${savedSkeleton.id}.json`), savedSkeleton);

		// Simulate a freshly opened project scene where unrelated entities have already advanced scene.getUniqueId().
		const loadedJointNode = new TransformNode("hipsJoint", scene);
		loadedJointNode.id = "joint-node-id";
		loadedJointNode.uniqueId = 900001;

		new TransformNode("unrelated1", scene);
		new TransformNode("unrelated2", scene);

		await loadSkeletons(editor, [`${savedSkeleton.id}.json`], scene, createOptions());

		expect(scene.skeletons).toHaveLength(1);
		const reloadedSkeleton = scene.skeletons[0];
		expect(reloadedSkeleton.id).toBe(savedSkeleton.id);
		expect(reloadedSkeleton.uniqueId).toBe(savedSkeleton.uniqueId);
		expect(reloadedSkeleton.bones[0].id).toBe("bone-uuid-hips");
		expect(reloadedSkeleton.bones[0].uniqueId).toBe(1767000000002);
		expect(reloadedSkeleton.bones[0].getTransformNode()).toBe(loadedJointNode);
		expect(reloadedSkeleton.bones[1].id).toBe("bone-uuid-spine");
		expect(reloadedSkeleton.bones[1].uniqueId).toBe(1767000000003);

		// Re-serializing the skeleton must match the saved JSON with no ID/uniqueId drift.
		expect(reloadedSkeleton.serialize()).toEqual(savedSkeleton);

		// Re-serializing a skinned mesh bound to this skeleton must keep skeletonUniqueId stable.
		const reloadedMesh = new Mesh("skinnedMesh", scene);
		reloadedMesh.id = "mesh-uuid-1";
		reloadedMesh.uniqueId = 1767000000004;
		reloadedMesh.skeleton = reloadedSkeleton;
		expect(reloadedMesh.serialize().skeletonId).toBe(savedMesh.skeletonId);
		expect(reloadedMesh.serialize().skeletonUniqueId).toBe(savedMesh.skeletonUniqueId);

		// Re-parsing and re-serializing an animation group targeting a bone must keep targetUniqueId stable.
		const reloadedAnimGroup = AnimationGroup.Parse(savedAnimGroup, scene);
		expect(reloadedAnimGroup.serialize().targetedAnimations[0].targetId).toBe(savedAnimGroup.targetedAnimations[0].targetId);
		expect(reloadedAnimGroup.serialize().targetedAnimations[0].targetUniqueId).toBe(savedAnimGroup.targetedAnimations[0].targetUniqueId);
	});

	test("handles legacy skeleton files without uniqueId gracefully", async () => {
		const sourceScene = new Scene(engine);
		const sourceSkeleton = new Skeleton("legacySkeleton", "legacy-id", sourceScene);
		new Bone("root", sourceSkeleton, null, Matrix.Identity(), Matrix.Identity());

		const savedSkeleton = sourceSkeleton.serialize();
		delete savedSkeleton.uniqueId;
		delete savedSkeleton.bones[0].uniqueId;
		sourceScene.dispose();

		await writeJSON(join(tempDir, "skeletons", "legacy-id.json"), savedSkeleton);

		await loadSkeletons(editor, ["legacy-id.json"], scene, createOptions());

		expect(scene.skeletons).toHaveLength(1);
		expect(scene.skeletons[0].id).toBe("legacy-id");
		expect(typeof scene.skeletons[0].uniqueId).toBe("number");
		expect(typeof scene.skeletons[0].bones[0].uniqueId).toBe("number");
	});
});
