import { join } from "path/posix";
import { readJSON } from "fs-extra";

import { Scene, Skeleton } from "babylonjs";

import { Editor } from "../../../editor/main";

import { ISceneLoaderPluginOptions } from "../scene";

export async function loadSkeletons(editor: Editor, skeletonFiles: string[], scene: Scene, options: ISceneLoaderPluginOptions) {
	const loadedSkeletons = await Promise.all(
		skeletonFiles.map(async (file) => {
			if (file.startsWith(".")) {
				return;
			}

			try {
				const data = await readJSON(join(options.scenePath, "skeletons", file), "utf-8");
				const skeleton = Skeleton.Parse(data, scene);

				if ((data.uniqueId ?? null) !== null) {
					skeleton["_uniqueId"] = data.uniqueId;
				}

				skeleton.bones.forEach((bone, index) => {
					const parsedBone = data.bones?.[index];
					if ((parsedBone?.uniqueId ?? null) !== null) {
						bone.uniqueId = parsedBone.uniqueId;
					}

					if ((parsedBone?.linkedTransformNodeUniqueId ?? null) !== null) {
						const linkedTransformNode = scene.getTransformNodeByUniqueId(parsedBone.linkedTransformNodeUniqueId);
						if (linkedTransformNode) {
							bone.linkTransformNode(linkedTransformNode);
							bone._waitingTransformNodeId = null;
							bone._waitingTransformNodeUniqueId = null;
						}
					}
				});

				if (skeleton._hasWaitingData && skeleton.bones.every((bone) => bone._waitingTransformNodeId === null && bone._waitingTransformNodeUniqueId === null)) {
					skeleton._hasWaitingData = null;
				}

				return skeleton;
			} catch (e) {
				editor.layout.console.error(`Failed to load skeleton file "${file}": ${(e as Error).message}`);
			} finally {
				options.progress?.step(options.progressStep);
			}
		})
	);

	// Re-add skeletons to keep correct order
	loadedSkeletons.forEach((skeleton) => {
		if (skeleton) {
			scene.removeSkeleton(skeleton);
			scene.addSkeleton(skeleton);
		}
	});
}
