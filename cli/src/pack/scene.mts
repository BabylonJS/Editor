import { createHash } from "node:crypto";
import { join, basename, dirname, extname } from "node:path/posix";
import { setImmediate } from "node:timers/promises";

import fs, { pathExists } from "fs-extra";

import { isSameArray } from "../tools/array.mjs";
import { readSceneDirectories } from "../tools/scene.mjs";

import { compressFileToKtx } from "./assets/ktx.mjs";
import { collectUsedAssetsForScene } from "./assets/collect.mjs";
import { extractNodeMaterialTextures } from "./assets/material.mjs";
import { getExtractedTextureOutputPath } from "./assets/texture.mjs";
import { extractNodeParticleSystemSetTextures, extractParticleSystemTextures } from "./assets/particle-system.mjs";

import { configureMeshBinaryInfo } from "./geometry.mjs";
import { compressGeometry, createGeometryFile, createRawGeometry, getDracoCompressionMode, IDracoEncoder, IPackedGeometry, isCompressedGeometry } from "./draco/draco.mjs";

export interface ICreateBabylonSceneOptions {
	buildTime: number;
	sceneFile: string;
	sceneName: string;
	publicDir: string;
	babylonjsEditorToolsVersion: string;
	exportedAssets: string[];
	optimize: boolean;
	compressedTexturesEnabled: boolean;

	mergeDecals?: boolean;
	mergeGeometries?: boolean;

	/**
	 * Defines the reference to the encoder used to compress the geometries. Geometries are not compressed if null.
	 */
	dracoEncoder: IDracoEncoder | null;

	config: any;
	directories: Awaited<ReturnType<typeof readSceneDirectories>>;
}

export async function createBabylonScene(options: ICreateBabylonSceneOptions) {
	const lights: any[] = [];
	const meshes: any[] = [];
	const cameras: any[] = [];
	const materials: any[] = [];
	const skeletons: any[] = [];
	const multiMaterials: any[] = [];
	const transformNodes: any[] = [];
	const particleSystems: any[] = [];
	const shadowGenerators: any[] = [];
	const morphTargetManagers: any[] = [];

	let geometriesOffset = 0;
	let geometriesPath: string | null = null;

	interface _ICollectedGeometry {
		mesh: any;
		buffer: Buffer;
	}

	const collectedGeometries: _ICollectedGeometry[] = [];

	// Merged decals
	let mergedDecalsIds: any[] = [];

	const mergedDecalsPath = join(options.sceneFile, "decals.json");
	if (options.mergeDecals && (await pathExists(mergedDecalsPath))) {
		const mergedDecals = await fs.readJSON(mergedDecalsPath, {
			encoding: "utf-8",
		});

		const mergedDecalsResult = await Promise.all(
			mergedDecals.map(async (mesh) => {
				let buffer: Buffer | null = null;

				if (mesh.delayLoadingFile) {
					buffer = await fs.readFile(join(options.sceneFile, "geometries", basename(mesh.delayLoadingFile)));

					if (!options.mergeGeometries) {
						mesh.delayLoadingFile = join(options.sceneName, basename(mesh.delayLoadingFile));
					}
				}

				return {
					mesh,
					buffer,
				};
			})
		);

		mergedDecalsResult.forEach(({ mesh, buffer }) => {
			if (buffer) {
				collectedGeometries.push({ mesh, buffer });
			}

			meshes.push(mesh);
		});

		mergedDecalsIds = mergedDecals.map((m) => m.metadata?.mergedMeshesIds ?? []).flat();
	}

	// Meshes
	const meshesResult = await Promise.all(
		options.directories.meshesFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "meshes", file));

			if (data.type === "GaussianSplattingMesh") {
				data.splatDataPath = join(options.sceneName, basename(data.splatDataPath));

				data.shDataPaths?.forEach((shDataPath: string, index: number) => {
					data.shDataPaths[index] = join(options.sceneName, basename(shDataPath));
				});

				const splatDataDestination = join(options.publicDir, data.splatDataPath);
				const shDataDestinations = data.shDataPaths?.map((shDataPath: string) => join(options.publicDir, shDataPath));

				const promises = [fs.copyFile(join(options.sceneFile, "splats", basename(data.splatDataPath)), splatDataDestination)];
				shDataDestinations?.forEach((shDataDestination: string, index: number) => {
					promises.push(fs.copyFile(join(options.sceneFile, "splats", basename(data.shDataPaths[index])), shDataDestination));
				});

				await Promise.all(promises);

				options.exportedAssets.push(splatDataDestination);
				shDataDestinations?.forEach((shDataDestination: string) => {
					options.exportedAssets.push(shDataDestination);
				});

				return {
					mesh: data,
					lodMeshes: [],
					effectiveMaterials: [],
					effectiveMultiMaterials: [],
				};
			}

			const mesh = data.meshes[0];

			if (mesh.metadata?.doNotSerialize) {
				return null;
			}

			const isDecal = mesh.metadata?.decal && options.mergeDecals && mergedDecalsIds.includes(mesh.id);

			let meshGeometryBuffer: Buffer | null = null;

			if (mesh.delayLoadingFile) {
				if (!isDecal) {
					meshGeometryBuffer = await fs.readFile(join(options.sceneFile, "geometries", basename(mesh.delayLoadingFile)));
				}

				if (!options.mergeGeometries) {
					mesh.delayLoadingFile = join(options.sceneName, basename(mesh.delayLoadingFile));
				}
			}

			if (mesh.metadata?.parentId) {
				mesh.parentId = mesh.metadata.parentId;
			}

			mesh.instances?.forEach((instance) => {
				if (instance.metadata?.parentId) {
					instance.parentId = instance.metadata.parentId;
				}
			});

			mesh.instances = mesh.instances?.filter((instance) => {
				if (instance.metadata?.doNotSerialize) {
					return null;
				}

				return instance;
			});

			if (data.basePoseMatrix) {
				mesh.basePoseMatrix = data.basePoseMatrix;
			}

			const effectiveMaterials: any[] = [];

			data.materials?.forEach((material) => {
				if (!effectiveMaterials.some((m) => m.id === material.id)) {
					effectiveMaterials.push(material);
				}
			});

			const effectiveMultiMaterials: any[] = [];

			data.multiMaterials?.forEach((multiMaterial) => {
				delete multiMaterial.materialsUniqueIds;

				if (!effectiveMultiMaterials.some((mm) => mm.id === multiMaterial.id)) {
					effectiveMultiMaterials.push(multiMaterial);
				}
			});

			// LODs
			const lodMeshes: { lodMesh: any; lodGeometryBuffer: Buffer | null }[] = [];
			if (data.lods) {
				mesh.lodMeshIds = [];
				mesh.lodDistances = [];

				const lodsResult = await Promise.all(
					data.lods?.map(async (lodFile) => {
						const lodData = await fs.readJSON(join(options.sceneFile, "lods", lodFile));
						const lodMesh = lodData.meshes[0];

						if (lodMesh.metadata?.doNotSerialize) {
							return null;
						}

						let lodGeometryBuffer: Buffer | null = null;

						if (lodMesh.delayLoadingFile) {
							lodGeometryBuffer = await fs.readFile(join(options.sceneFile, "geometries", basename(lodMesh.delayLoadingFile)));

							if (!options.mergeGeometries) {
								lodMesh.delayLoadingFile = join(options.sceneName, basename(lodMesh.delayLoadingFile));
							}
						}

						if (data.basePoseMatrix) {
							lodMesh.basePoseMatrix = data.basePoseMatrix;
						}

						return {
							lodMesh,
							lodGeometryBuffer,
							distanceOrScreenCoverage: lodData.distanceOrScreenCoverage,
						};
					})
				);

				lodsResult.forEach((lodData) => {
					if (lodData) {
						lodMeshes.push({
							lodMesh: lodData.lodMesh,
							lodGeometryBuffer: lodData.lodGeometryBuffer,
						});

						mesh.lodMeshIds.push(lodData.lodMesh.id);
						mesh.lodDistances.push(lodData.distanceOrScreenCoverage);
					}
				});
			}

			if (isDecal) {
				return {
					lodMeshes,
					effectiveMaterials,
					effectiveMultiMaterials,
				};
			}

			return {
				mesh,
				meshGeometryBuffer,
				lodMeshes,
				effectiveMaterials,
				effectiveMultiMaterials,
			};
		})
	);

	const seenMaterialIds = new Set<string>();
	const seenMultiMaterialIds = new Set<string>();

	meshesResult.forEach((result) => {
		if (result?.mesh) {
			meshes.push(result.mesh);

			if (result.meshGeometryBuffer) {
				collectedGeometries.push({
					mesh: result.mesh,
					buffer: result.meshGeometryBuffer,
				});
			}
		}

		result?.lodMeshes.forEach(({ lodMesh, lodGeometryBuffer }) => {
			meshes.push(lodMesh);

			if (lodGeometryBuffer) {
				collectedGeometries.push({
					mesh: lodMesh,
					buffer: lodGeometryBuffer,
				});
			}
		});

		result?.effectiveMaterials.forEach((material) => {
			if (!material.id || !seenMaterialIds.has(material.id)) {
				if (material.id) {
					seenMaterialIds.add(material.id);
				}
				materials.push(material);
			}
		});

		result?.effectiveMultiMaterials.forEach((multiMaterial) => {
			if (!multiMaterial.id || !seenMultiMaterialIds.has(multiMaterial.id)) {
				if (multiMaterial.id) {
					seenMultiMaterialIds.add(multiMaterial.id);
				}
				multiMaterials.push(multiMaterial);
			}
		});
	});

	// Morph targets
	const morphTargetResult = await Promise.all(
		options.directories.morphTargetManagerFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "morphTargetManagers", file));

			if (options.babylonjsEditorToolsVersion >= "5.2.6") {
				data.targets.forEach((target) => {
					if (target.delayLoadingFile) {
						target.delayLoadingFile = join(options.sceneName, "morphTargets", basename(target.delayLoadingFile));
					}
				});
			} else {
				await Promise.all(
					data.targets.map(async (target) => {
						const binaryFileData = join(options.sceneFile, "morphTargets", basename(target.delayLoadingFile));
						const buffer = (await fs.readFile(binaryFileData)).buffer;

						if (target.positionsCount) {
							target.positions = Array.prototype.slice.call(new Float32Array(buffer, target.positionsOffset, target.positionsCount));
						}

						if (target.normalsCount) {
							target.normals = Array.prototype.slice.call(new Float32Array(buffer, target.normalsOffset, target.normalsCount));
						}

						if (target.tangentsCount) {
							target.tangents = Array.prototype.slice.call(new Float32Array(buffer, target.tangentsOffset, target.tangentsCount));
						}

						if (target.uvsCount) {
							target.uvs = Array.prototype.slice.call(new Float32Array(buffer, target.uvsOffset, target.uvsCount));
						}

						if (target.uv2sCount) {
							target.uv2s = Array.prototype.slice.call(new Float32Array(buffer, target.uv2sOffset, target.uv2sCount));
						}

						delete target.delayLoadingFile;

						delete target.positionsCount;
						delete target.normalsCount;
						delete target.tangentsCount;
						delete target.uvsCount;
						delete target.uv2sCount;

						delete target.positionsOffset;
						delete target.normalsOffset;
						delete target.tangentsOffset;
						delete target.uvsOffset;
						delete target.uv2sOffset;
					})
				);
			}

			return data;
		})
	);

	morphTargetManagers.push(...morphTargetResult);

	// Transform nodes
	const transformNodesResult = await Promise.all(
		options.directories.nodesFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "nodes", file));
			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			return data;
		})
	);

	transformNodes.push(
		...transformNodesResult.filter((transformNode) => {
			return transformNode !== null;
		})
	);

	// Sprite managers
	const spriteManagersResult = await Promise.all(
		options.directories.spriteManagerFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "sprite-managers", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			return data;
		})
	);

	transformNodes.push(
		...spriteManagersResult.filter((spriteManager) => {
			return spriteManager !== null;
		})
	);

	// Sprite maps
	const spriteMapsResult = await Promise.all(
		options.directories.spriteMapFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "sprite-maps", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			return data;
		})
	);

	transformNodes.push(
		...spriteMapsResult.filter((spriteMap) => {
			return spriteMap !== null;
		})
	);

	// Sound nodes
	const soundNodesResults = await Promise.all(
		options.directories.soundNodeFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "soundNodes", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			return data;
		})
	);

	transformNodes.push(
		...soundNodesResults.filter((soundNode) => {
			return soundNode !== null;
		})
	);

	// Lights
	const lightsResult = await Promise.all(
		options.directories.lightsFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "lights", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			return data;
		})
	);

	lights.push(
		...lightsResult.filter((light) => {
			return light !== null;
		})
	);

	// Cameras
	const camerasResult = await Promise.all(
		options.directories.cameraFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "cameras", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			return data;
		})
	);

	cameras.push(
		...camerasResult.filter((camera) => {
			return camera !== null;
		})
	);

	// Extract materials
	const extractedTexturesOutputPath = getExtractedTextureOutputPath(options.publicDir);
	await fs.ensureDir(extractedTexturesOutputPath);

	await Promise.all(
		materials.map(async (material) => {
			if (material.customType === "BABYLON.NodeMaterial") {
				const result = await extractNodeMaterialTextures(material, {
					extractedTexturesOutputPath,
				});

				await Promise.all(
					result.map(async (relativePath) => {
						const finalPath = join(options.publicDir, relativePath);
						options.exportedAssets.push(finalPath);

						if (options.optimize && options.compressedTexturesEnabled) {
							await compressFileToKtx(finalPath, {
								...options,
								force: false,
								exportedAssets: options.exportedAssets,
							});
						}
					})
				);
			}
		})
	);

	// Extract particle systems
	const particleSystemsResult = await Promise.all(
		options.directories.particleSystemFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "particleSystems", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			const result = await extractParticleSystemTextures(data, {
				extractedTexturesOutputPath,
			});

			if (result) {
				const finalPath = join(options.publicDir, result);
				options.exportedAssets.push(finalPath);

				if (options.optimize && options.compressedTexturesEnabled) {
					await compressFileToKtx(finalPath, {
						...options,
						force: false,
						exportedAssets: options.exportedAssets,
					});
				}
			}

			return data;
		})
	);

	particleSystems.push(
		...particleSystemsResult.filter((ps) => {
			return ps !== null;
		})
	);

	// Extract node particle system sets
	const nodeParticleSystemSetsResult = await Promise.all(
		options.directories.nodeParticleSystemSetFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "nodeParticleSystemSets", file));

			if (data.metadata?.doNotSerialize) {
				return null;
			}

			if (data.metadata?.parentId) {
				data.parentId = data.metadata.parentId;
			}

			if (data.nodeParticleSystemSet) {
				const result = await extractNodeParticleSystemSetTextures(data.nodeParticleSystemSet, {
					extractedTexturesOutputPath,
				});

				await Promise.all(
					result.map(async (relativePath) => {
						const finalPath = join(options.publicDir, relativePath);
						options.exportedAssets.push(finalPath);

						if (options.optimize && options.compressedTexturesEnabled) {
							await compressFileToKtx(finalPath, {
								...options,
								force: false,
								exportedAssets: options.exportedAssets,
							});
						}
					})
				);
			}

			return data;
		})
	);

	meshes.push(
		...nodeParticleSystemSetsResult.filter((node) => {
			return node !== null;
		})
	);

	// Shadow generators
	const shadowGeneratorsResult = await Promise.all(
		options.directories.shadowGeneratorFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "shadowGenerators", file));

			const light = lights.find((l) => l.id === data.lightId);
			if (!light) {
				return null;
			}

			return data;
		})
	);

	shadowGenerators.push(
		...shadowGeneratorsResult.filter((sg) => {
			return sg !== null;
		})
	);

	// Skeletons
	const skeletonsResult = await Promise.all(
		options.directories.skeletonFiles.map(async (file) => {
			const data = await fs.readJSON(join(options.sceneFile, "skeletons", file));
			const mesh = meshes.find((m) => m.skeletonId === data.id);
			if (!mesh) {
				return null;
			}

			return data;
		})
	);

	skeletons.push(
		...skeletonsResult.filter((skeleton) => {
			return skeleton !== null;
		})
	);

	// Animation groups
	let animationGroups = await Promise.all(
		options.directories.animationGroupFiles.map(async (file) => {
			return fs.readJSON(join(options.sceneFile, "animationGroups", file));
		})
	);

	animationGroups = animationGroups.filter((animationGroup) => !animationGroup.doNotSerialize);

	const scene = {
		autoClear: true,
		clearColor: options.config.clearColor,
		ambientColor: options.config.ambientColor,

		gravity: options.config.gravity ?? [0, -9.81, 0],

		collisionsEnabled: true,
		useRightHandedSystem: false,

		fogMode: options.config.fog.fogMode,
		fogColor: options.config.fog.fogColor,
		fogStart: options.config.fog.fogStart,
		fogEnd: options.config.fog.fogEnd,
		fogDensity: options.config.fog.fogDensity,

		physicsEnabled: true,
		physicsGravity: options.config.physics.gravity,
		physicsEngine: "HavokPlugin",

		metadata: {
			...options.config.metadata,
			rendering: options.config.rendering,
			clusteredLight: options.config.clusteredLight,
		},

		morphTargetManagers,
		lights,
		cameras,

		animations: options.config.animations,
		materials,
		multiMaterials,

		environmentTexture: options.config.environment.environmentTexture,
		environmentIntensity: options.config.environment.environmentIntensity,
		iblIntensity: options.config.environment.iblIntensity ?? 1,

		skeletons,
		transformNodes,

		geometries: {
			boxes: [],
			spheres: [],
			cylinders: [],
			toruses: [],
			grounds: [],
			planes: [],
			torusKnots: [],
			vertexData: [],
		},

		meshes,
		particleSystems,

		sounds: await Promise.all(
			options.directories.soundFiles.map(async (file) => {
				return fs.readJSON(join(options.sceneFile, "sounds", file));
			})
		),

		shadowGenerators,
		animationGroups,

		postProcesses: [],
		spriteManagers: [],
		reflectionProbes: [],
	} as any;

	// Remove debug-only scripts for scene
	if (scene.metadata?.scripts?.length) {
		scene.metadata.scripts = scene.metadata.scripts.filter((script) => !script.debugOnly);
	}

	const allNodes = [...scene.meshes, ...scene.cameras, ...scene.lights, ...scene.transformNodes, ...scene.meshes.map((m) => m.instances ?? []).flat()];

	allNodes.forEach((node) => {
		// Resolve parenting for mesh instances.
		if (node.parentId !== undefined && node.parentInstanceIndex !== undefined) {
			const effectiveMesh = scene.meshes.find((mesh) => {
				return mesh.instances?.find((instance) => instance.uniqueId === node.parentId);
			});

			if (effectiveMesh) {
				node.parentId = effectiveMesh.uniqueId;
			}
		}

		// Remove debug-only scripts
		if (node.metadata?.scripts?.length) {
			node.metadata.scripts = node.metadata.scripts.filter((script) => !script.debugOnly);
		}
	});

	// Configue ennviornment texture
	if (scene.environmentTexture?.name && scene.environmentTexture.customType === "BABYLON.HDRCubeTexture") {
		scene.environmentTextureSize = 512;
		scene.environmentTextureType = "BABYLON.HDRCubeTexture";
		scene.environmentTextureRotationY = scene.environmentTexture.rotationY;
		scene.environmentTexture = scene.environmentTexture.name;
	}

	// Group meshes sharing the same geometry
	const geometryGroups: { buffer: Buffer; meshes: any[] }[] = [];

	for (const { buffer, mesh } of collectedGeometries) {
		const existingGroup = geometryGroups.find((group) => isSameArray<ArrayBufferLike>(group.buffer, buffer));
		if (existingGroup) {
			existingGroup.meshes.push(mesh);
		} else {
			geometryGroups.push({ buffer, meshes: [mesh] });
		}
	}

	// Pack geometries
	const mergedGeometries: IPackedGeometry[] = [];
	const compressedGeometryFiles = new Map<string, Buffer>();

	const morphedMeshIds = new Set<string>(morphTargetManagers.map((manager) => manager.meshId));

	let reusedGeometriesCount = 0;
	let compressedGeometriesCount = 0;

	for (const { buffer, meshes } of geometryGroups) {
		const mesh = meshes[0];

		let geometry = createRawGeometry(buffer, mesh._binaryInfo);

		if (options.dracoEncoder) {
			geometry = compressGeometry(options.dracoEncoder, buffer, mesh._binaryInfo, getDracoCompressionMode(meshes, morphedMeshIds));

			// Compressing is synchronous, let the spinner or UI be updated.
			await setImmediate();
		}

		mesh._binaryInfo = geometry.binaryInfo;

		const isCompressed = isCompressedGeometry(geometry);
		if (isCompressed) {
			++compressedGeometriesCount;
		}

		if (options.mergeGeometries) {
			configureMeshBinaryInfo(mesh, geometriesOffset);
			geometriesOffset += geometry.byteLength;

			mergedGeometries.push(geometry);
		} else if (isCompressed) {
			const compressedBuffer = createGeometryFile([geometry]);
			const hash = createHash("md5").update(compressedBuffer).digest("hex");
			const filename = `${hash}.babylonbinarymeshdata`;

			mesh.delayLoadingFile = join(options.sceneName, filename);
			compressedGeometryFiles.set(filename, compressedBuffer);
		}

		if (meshes.length > 1) {
			reusedGeometriesCount += meshes.length;

			for (let i = 1, len = meshes.length; i < len; ++i) {
				meshes[i]._binaryInfo = mesh._binaryInfo;
				meshes[i].delayLoadingFile = mesh.delayLoadingFile;
			}
		}
	}

	// Build final merged geometry buffer and assign a content-hashed filename so every binary layout has an immutable URL.
	let mergedGeometryBuffer: Buffer | null = null;
	if (options.mergeGeometries && mergedGeometries.length > 0) {
		mergedGeometryBuffer = createGeometryFile(mergedGeometries);

		const hash = createHash("md5").update(mergedGeometryBuffer).digest("hex");
		geometriesPath = join(options.sceneName, `${hash}.babylonbinarymeshdata`);

		for (const { meshes } of geometryGroups) {
			for (const mesh of meshes) {
				mesh.delayLoadingFile = geometriesPath;
			}
		}
	}

	// Manage usedfiles. Must be done once geometries have been grouped to not export the geometry files that are not used anymore.
	const usedFiles = await collectUsedAssetsForScene(scene, options.publicDir);
	usedFiles.push(`${options.sceneName}.babylon`);

	// Morph targets share the same extension but are located in their own folder.
	const geometryFiles = usedFiles
		.filter((file) => extname(file).toLowerCase() === ".babylonbinarymeshdata" && basename(dirname(file)) !== "morphTargets")
		.map((file) => basename(file));

	// Write final scene file.
	const sceneDestination = join(options.publicDir, `${options.sceneName}.babylon`);
	await fs.writeJSON(sceneDestination, scene, {
		encoding: "utf-8",
		// spaces: "\t", // Useful for debug
	});

	options.exportedAssets.push(sceneDestination);

	// Write final geometry file
	if (geometriesPath && mergedGeometryBuffer) {
		const geometriesFolder = join(options.publicDir, options.sceneName);
		await fs.ensureDir(geometriesFolder);

		const geometriesDestination = join(geometriesFolder, basename(geometriesPath));
		await fs.writeFile(geometriesDestination, mergedGeometryBuffer);

		options.exportedAssets.push(geometriesDestination);
	}

	// Write manifest
	if (options.optimize) {
		const manifestDestination = join(options.publicDir, `${options.sceneName}.babylon.manifest`);

		let manifest = {
			version: options.buildTime,
			enableSceneOffline: true,
			enableTexturesOffline: true,
		};

		if (await fs.pathExists(manifestDestination)) {
			manifest = await fs.readJSON(manifestDestination);
			manifest.version = options.buildTime;
		}

		await fs.writeJSON(manifestDestination, manifest, {
			encoding: "utf-8",
			// spaces: "\t", // Useful for debug
		});

		options.exportedAssets.push(manifestDestination);
	}

	return {
		usedFiles,
		geometryFiles,
		reusedGeometriesCount,
		compressedGeometryFiles,
		compressedGeometriesCount,
	};
}
