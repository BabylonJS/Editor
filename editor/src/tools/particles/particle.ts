import { NodeParticleSystemSet } from "babylonjs";

/**
 * Normalizes the unique IDs of the nodes in the given Node Particle System Set based on the provided node particle system set data.
 * This allows to get ids not modified after reloading the node particle system set to be git-compliant.
 */
export function normalizeNodeParticleSystemSetUniqueIds(nodeParticleSystem: NodeParticleSystemSet, nodeParticleSystemSetData: any) {
	if (!nodeParticleSystemSetData?.blocks) {
		return;
	}

	const savedIdByCurrentUniqueId = new Map<number, number>();
	if (nodeParticleSystem.editorData?.map) {
		for (const key in nodeParticleSystem.editorData.map) {
			if (!Object.prototype.hasOwnProperty.call(nodeParticleSystem.editorData.map, key)) {
				continue;
			}

			const savedId = Number(key);
			const currentUniqueId = nodeParticleSystem.editorData.map[key];
			if (!Number.isNaN(savedId) && typeof currentUniqueId === "number") {
				savedIdByCurrentUniqueId.set(currentUniqueId, savedId);
			}
		}
	}

	const oldToNew = new Map<number, number>();
	nodeParticleSystem.attachedBlocks.forEach((block, index) => {
		const newUniqueId = savedIdByCurrentUniqueId.get(block.uniqueId) ?? nodeParticleSystemSetData.blocks[index]?.id;
		if (newUniqueId !== undefined) {
			oldToNew.set(block.uniqueId, newUniqueId);
			block.uniqueId = newUniqueId;
		}
	});

	if (nodeParticleSystem.editorData) {
		nodeParticleSystem.editorData.locations?.forEach((location: any) => {
			const mappedId = oldToNew.get(location.blockId);
			if (mappedId !== undefined) {
				location.blockId = mappedId;
			}
		});

		if (nodeParticleSystem.editorData.map) {
			for (const key in nodeParticleSystem.editorData.map) {
				if (!Object.prototype.hasOwnProperty.call(nodeParticleSystem.editorData.map, key)) {
					continue;
				}

				const mappedId = oldToNew.get(nodeParticleSystem.editorData.map[key]);
				if (mappedId !== undefined) {
					nodeParticleSystem.editorData.map[key] = mappedId;
				}
			}
		}
	} else if (nodeParticleSystemSetData.editorData) {
		nodeParticleSystem.editorData = nodeParticleSystemSetData.editorData;
	}
}
