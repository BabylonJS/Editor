import { AbstractEngine, AbstractMesh, Camera, Effect, Engine, Material, Mesh, NodeMaterial, Scene, SelectionOutlineLayer, WebGPUEngine } from "babylonjs";

import { wait } from "../tools";

import { ShamashContainer } from "../light/shamash";

import { isClusteredLightContainer, isInstancedMesh } from "../guards/nodes";
import { isNodeMaterial, isPBRMaterial, isStandardMaterial } from "../guards/material";

/**
 * Defines the time in milliseconds the warm-up of the materials draws for before giving the hand back, so its progress can be shown.
 */
const warmUpDrawTime = 50;

/**
 * Defines the time in milliseconds after which the warm-up of the materials stops waiting for what is still not ready (missing file, etc.).
 */
const warmUpTimeout = 10000;

/**
 * Defines the maximum number of times the warm-up of the materials draws the same meshes when some of their shaders are missing.
 */
const warmUpMaxAttempts = 5;

/**
 * Configures the given material to receive up to 32 lights simultaneously.
 * @param material defines the reference to the material to configure.
 */
export function configureSimultaneousLightsForMaterial(material: Material) {
	if (isPBRMaterial(material) || isStandardMaterial(material) || isNodeMaterial(material)) {
		material.maxSimultaneousLights = 8;
	}
}

/**
 * Force compile all materials of the given scene.
 * This is useful to ensure that all materials are compiled and ready to use to avoid lag in the editor.
 * @param scene The scene to force compile all materials
 */
export function forceCompileAllSceneMaterials(scene: Scene) {
	return Promise.all(
		scene.materials.map(async (material) => {
			const meshes = material.getBindedMeshes();

			await Promise.all(
				meshes.map(async (mesh) => {
					if (isInstancedMesh(mesh)) {
						return;
					}

					try {
						await material.forceCompilationAsync(mesh, {
							clipPlane: !!scene.clipPlane,
							useInstances: mesh.hasInstances,
						});
					} catch (e) {
						console.error(`Failed to force compile material ${material.name} for mesh ${mesh.name}:`, e);
					}
				})
			);
		})
	);
}

/**
 * Defines meshes that are drawn the same way during the warm-up of the materials.
 */
interface IWarmUpGroup {
	camera: Camera;
	meshes: AbstractMesh[];
	/**
	 * Defines the level of detail the meshes are drawn with.
	 */
	level: number;
	/**
	 * Defines whether or not the meshes are drawn without their instances.
	 */
	alone: boolean;
}

/**
 * Compiles all the shaders needed to draw the given scene, so that none is left to compile (which freezes the editor) once it is being used.
 *
 * Forcing the compilation of the materials (@see forceCompileAllSceneMaterials) is not enough as shaders also depend on how the meshes are drawn: by a
 * camera with or without post-processes, with or without instances, in shadow maps, in the outline of the selection, etc. Moreover, the GPU only finishes
 * its part of the compilation the first time a shader is used. That's why all the meshes are really drawn here, in all these ways, without being shown.
 *
 * The scene must not be rendered by someone else in the meantime.
 * @param scene defines the reference to the scene to warm up.
 * @param onProgress defines the optional callback called each time the progress changes, from 0 to 1.
 */
export async function warmUpAllSceneMaterials(scene: Scene, onProgress?: (progress: number) => void): Promise<void> {
	const activeCamera = scene.activeCamera;
	if (!activeCamera) {
		return;
	}

	const engine = scene.getEngine();
	const { skipFrustumClipping, getActiveMeshCandidates } = scene;

	const views = (engine.views ?? []).filter((view) => view.enabled);
	const outlineLayers = scene.effectLayers.filter((layer) => layer instanceof SelectionOutlineLayer && !layer.shouldRender()) as SelectionOutlineLayer[];

	const levels = getWarmUpLevels(scene);
	const groups = getWarmUpGroups(scene, activeCamera, levels);

	const meshesCount = groups.reduce((count, group) => count + group.meshes.length, 0);

	let drawnCamera = activeCamera;
	let drawnGroup: IWarmUpGroup | null = null;
	let drawnMeshes: AbstractMesh[] = [];

	const draw = (camera: Camera) => {
		if (drawnCamera !== camera) {
			drawnCamera = camera;
			scene.prePassRenderer?.markAsDirty();
		}

		// Everything is restored right after as the scene can be saved at any moment. Nobody has to know that the camera changes, that's why the
		// private field is used.
		const hiddenMeshes = new Map(drawnMeshes.filter((mesh) => !mesh.isVisible || !mesh.isEnabled()).map((mesh) => [mesh, mesh.isVisible]));

		try {
			scene._activeCamera = camera;

			hiddenMeshes.forEach((_, mesh) => {
				mesh.isVisible = true;
				mesh.isEnabled = () => true;
			});

			outlineLayers.forEach((layer) => layer.addSelection(drawnMeshes));

			engine.beginFrame();
			scene.render();
		} catch (e) {
			console.error("Failed to draw the scene while warming up materials:", e);
		} finally {
			engine.endFrame();

			outlineLayers.forEach((layer) => layer.clearSelection());

			hiddenMeshes.forEach((isVisible, mesh) => {
				mesh.isVisible = isVisible;
				delete (mesh as Partial<AbstractMesh>).isEnabled;
			});

			scene._activeCamera = activeCamera;
		}
	};

	const knownEffects = new Set<Effect>();

	// What never gets ready is waited only once.
	let ignoredCount = 0;

	const getLoadingCount = () => {
		const effects = Object.values(engine["_compiledEffects"]);
		return scene.getWaitingItemsCount() + effects.filter((effect) => !effect.isReady() && !effect.allFallbacksProcessed()).length;
	};

	// Returns whether or not everything was ready the last time the scene has been drawn.
	const isReady = () => {
		const knownCount = knownEffects.size;
		Object.values(engine["_compiledEffects"]).forEach((effect) => knownEffects.add(effect));
		return knownEffects.size === knownCount && getLoadingCount() <= ignoredCount;
	};

	const waitUntilLoaded = async () => {
		let lowestCount = Infinity;
		let lowestCountTime = 0;

		for (let count = getLoadingCount(); count > ignoredCount && !scene.isDisposed; count = getLoadingCount()) {
			if (count < lowestCount) {
				lowestCount = count;
				lowestCountTime = performance.now();
			} else if (performance.now() - lowestCountTime > warmUpTimeout) {
				ignoredCount = count;
			}

			await waitForNextTask();
		}
	};

	try {
		views.forEach((view) => (view.enabled = false));

		scene.skipFrustumClipping = true;
		scene.getActiveMeshCandidates = () => ({ data: drawnMeshes, length: drawnMeshes.length });

		levels.forEach((lods, mesh) => {
			mesh.getLOD = (_, boundingSphere) => {
				// The bounding sphere is only given for the instances. As shadow maps draw them all, they use another level to let the mesh be alone.
				const level = (drawnGroup?.level ?? 0) + (boundingSphere && drawnGroup?.alone ? 1 : 0);
				return lods[level % lods.length];
			};
		});

		// Start with what changes how the materials are compiled: clustered lights, shadow maps, post-processes, etc.
		await (scene.lights.find((light) => isClusteredLightContainer(light)) as ShamashContainer | undefined)?.whenShadowsReadyAsync?.();

		for (let i = 0, readyCount = 0; i < 20 && readyCount < 3 && !scene.isDisposed; ++i) {
			draw(activeCamera);
			await waitUntilLoaded();
			readyCount = isReady() ? readyCount + 1 : 0;
		}

		// A first pass asks for all the shaders, a second one uses them. WebGL compiles them in parallel as long as nobody waits for the GPU, WebGPU
		// compiles them when they are asked.
		const firstPassRatio = engine.isWebGPU ? 0.8 : 0.6;

		let batchSize = 20;

		for (const isLastPass of [false, true]) {
			let drawnCount = 0;

			// Start with the last used camera: changing it is slow.
			groups.sort((a, b) => Number(b.camera === drawnCamera) - Number(a.camera === drawnCamera));

			for (const group of groups) {
				drawnGroup = group;

				for (let i = 0; i < group.meshes.length && !scene.isDisposed; i += drawnMeshes.length) {
					const startTime = performance.now();

					drawnMeshes = group.meshes.slice(i, i + batchSize);
					draw(group.camera);

					await (isLastPass || engine.isWebGPU ? waitForGpu(engine) : waitForNextTask());

					// Draw again until all the shaders were ready: some are asked late, when a texture took time to load for example.
					const maxAttempts = isLastPass ? warmUpMaxAttempts : 1;
					for (let attempt = 1; attempt < maxAttempts && !isReady(); ++attempt) {
						await waitUntilLoaded();
						draw(group.camera);
						await waitForGpu(engine);
					}

					drawnCount += drawnMeshes.length;

					const passProgress = drawnCount / meshesCount;
					onProgress?.(isLastPass ? firstPassRatio + passProgress * (1 - firstPassRatio) : passProgress * firstPassRatio);

					batchSize = Math.max(Math.round(batchSize * Math.min(warmUpDrawTime / (performance.now() - startTime), 2)), 1);
				}
			}

			await waitUntilLoaded();
		}
	} catch (e) {
		console.error("Failed to warm up materials:", e);
	} finally {
		views.forEach((view) => (view.enabled = true));

		scene.skipFrustumClipping = skipFrustumClipping;
		scene.getActiveMeshCandidates = getActiveMeshCandidates;

		levels.forEach((_, mesh) => delete (mesh as Partial<Mesh>).getLOD);

		if (drawnCamera !== activeCamera) {
			scene.prePassRenderer?.markAsDirty();
		}
	}

	onProgress?.(1);
}

/**
 * Returns the levels of detail, starting with the mesh itself, of all the meshes of the given scene that are not instances.
 */
function getWarmUpLevels(scene: Scene): Map<Mesh, Mesh[]> {
	const meshes = scene.meshes.filter((mesh) => !mesh.isAnInstance && !mesh.isBlocked && mesh.subMeshes?.length) as Mesh[];

	return new Map(
		meshes.map((mesh) => {
			const lods = mesh.getLODLevels().map((level) => level.mesh);
			return [mesh, [mesh, ...(lods.filter((lod) => lod) as Mesh[])]];
		})
	);
}

/**
 * Returns all the ways the meshes of the given scene can be drawn.
 */
function getWarmUpGroups(scene: Scene, activeCamera: Camera, levels: Map<Mesh, Mesh[]>): IWarmUpGroup[] {
	const instanced: AbstractMesh[][] = [];
	const alone: AbstractMesh[][] = [];

	levels.forEach((lods, mesh) => {
		lods.forEach((lod, level) => {
			// Mirrored instances are not drawn together with the other ones.
			const sign = lod.getWorldMatrix().determinant() < 0 ? -1 : 1;
			const instance = mesh.instances.find((instance) => instance.getWorldMatrix().determinant() * sign > 0);
			const mirroredInstance = mesh.instances.find((instance) => instance.getWorldMatrix().determinant() * sign < 0);

			(instanced[level] ??= []).push(...(instance ? [instance] : []));
			(alone[level] ??= []).push(mesh, ...(mirroredInstance ? [mirroredInstance] : []));
		});
	});

	// The cameras that have the same kind of projection and that have (or not) post-processes need the same shaders.
	const cameras = new Map<string, Camera>();
	[activeCamera, ...scene.cameras].forEach((camera) => {
		const key = `${camera.mode}-${camera._postProcesses.some((postProcess) => postProcess)}`;
		if (!cameras.has(key)) {
			cameras.set(key, camera);
		}
	});

	// Instances first: once drawn, their source mesh keeps using the same shaders even when it is alone.
	return Array.from(cameras.values()).flatMap((camera) => [
		...instanced.map((meshes, level) => ({ camera, meshes, level, alone: false })),
		...alone.map((meshes, level) => ({ camera, meshes, level, alone: true })),
	]);
}

/**
 * Waits until the GPU is done with all it has been asked to draw.
 */
async function waitForGpu(engine: AbstractEngine): Promise<void> {
	if (engine.isWebGPU) {
		return (engine as WebGPUEngine)._device.queue.onSubmittedWorkDone();
	}

	const gl = (engine as Engine)._gl;
	const sync = gl?.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
	if (!sync) {
		return waitForNextTask();
	}

	gl.flush();

	do {
		await waitForNextTask();
	} while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED);

	gl.deleteSync(sync);
}

/**
 * Gives the hand back for a short time. When the window is hidden, timers are not used as they are slowed down to one per second.
 */
function waitForNextTask(): Promise<void> {
	if (!globalThis.document?.hidden) {
		return wait(0);
	}

	return new Promise<void>((resolve) => {
		const channel = new MessageChannel();
		channel.port1.onmessage = () => {
			channel.port1.close();
			resolve();
		};
		channel.port2.postMessage(null);
	});
}

/**
 * Normalizes the unique IDs of the nodes in the given Node Material based on the provided material data.
 * This allows to get ids not modified after reloading the material to be git-compliant.
 */
export function normalizeNodeMaterialUniqueIds(material: NodeMaterial, materialData: any) {
	if (!materialData?.blocks) {
		return;
	}

	const savedIdByCurrentUniqueId = new Map<number, number>();
	if (material.editorData?.map) {
		for (const key in material.editorData.map) {
			if (!Object.prototype.hasOwnProperty.call(material.editorData.map, key)) {
				continue;
			}

			const savedId = Number(key);
			const currentUniqueId = material.editorData.map[key];
			if (!Number.isNaN(savedId) && typeof currentUniqueId === "number") {
				savedIdByCurrentUniqueId.set(currentUniqueId, savedId);
			}
		}
	}

	const oldToNew = new Map<number, number>();
	material.attachedBlocks.forEach((block, index) => {
		const newUniqueId = savedIdByCurrentUniqueId.get(block.uniqueId) ?? materialData.blocks[index]?.id;
		if (newUniqueId !== undefined) {
			oldToNew.set(block.uniqueId, newUniqueId);
			block.uniqueId = newUniqueId;
		}
	});

	if (material.editorData) {
		material.editorData.locations?.forEach((location: any) => {
			const mappedId = oldToNew.get(location.blockId);
			if (mappedId !== undefined) {
				location.blockId = mappedId;
			}
		});

		if (material.editorData.map) {
			for (const key in material.editorData.map) {
				if (!Object.prototype.hasOwnProperty.call(material.editorData.map, key)) {
					continue;
				}

				const mappedId = oldToNew.get(material.editorData.map[key]);
				if (mappedId !== undefined) {
					material.editorData.map[key] = mappedId;
				}
			}
		}
	} else if (materialData.editorData) {
		material.editorData = materialData.editorData;
	}
}
