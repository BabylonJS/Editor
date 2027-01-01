import fs, { pathExists } from "fs-extra";
import { basename, extname, join } from "node:path/posix";

import ora from "ora";
import chalk from "chalk";
import cliSpinners from "cli-spinners";

import { CancellationToken } from "../tools/cancel.mjs";
import { getProjectDir, normalizedGlob } from "../tools/fs.mjs";
import { locatePVRTexTool, setPVRTexToolAbsolutePath } from "../tools/ktx.mjs";
import { ensureSceneDirectories, readSceneDirectories } from "../tools/scene.mjs";

import { createBabylonScene } from "./scene.mjs";
import { createScriptsFile } from "./scripts.mjs";
import { createAssets } from "./assets/assets.mjs";
import { createGeometryFiles } from "./geometry.mjs";
import { createDracoEncoder } from "./draco/draco.mjs";

export type PackStepType = "assets" | "scenes" | "scripts" | "upload";

export interface IPackStepDetails {
	message?: string;
	success?: boolean;
}

export interface IPackOptions {
	optimize: boolean;
	pvrTexToolAbsolutePath?: string;
	cancellationToken?: CancellationToken;

	mergeDecals?: boolean;
	mergeGeometries?: boolean;

	draco?: boolean;
	dracoPositionBits?: number;

	onProgress?: (progress: number) => void;
	onStepChanged?: (step: PackStepType, detail?: IPackStepDetails) => void;
}

export async function pack(projectDir: string, options: IPackOptions) {
	projectDir = getProjectDir(projectDir);

	const buildTime = Date.now();

	// Load project configuration
	const projectFiles = await fs.readdir(projectDir);
	const projectConfigurationFile = projectFiles.find((file) => extname(file).toLowerCase() === ".bjseditor");

	let projectConfiguration = {
		compressedTexturesEnabled: false,
	};

	if (projectConfigurationFile) {
		projectConfiguration = await fs.readJSON(join(projectDir, projectConfigurationFile));
	}

	// Locate PVRTexToolCLI
	if (projectConfiguration.compressedTexturesEnabled) {
		if (options.pvrTexToolAbsolutePath) {
			setPVRTexToolAbsolutePath(options.pvrTexToolAbsolutePath);
		} else {
			await locatePVRTexTool();
		}
	}

	const assetsDirectory = join(projectDir, "assets");
	const publicDir = join(projectDir, "public/scene");

	await fs.ensureDir(publicDir);

	const baseAssetsDir = join(projectDir, "assets");
	const outputAssetsDir = join(publicDir, "assets");

	await fs.ensureDir(outputAssetsDir);

	const exportedAssets: string[] = [];

	let cache: Record<string, string> = {};
	try {
		cache = await fs.readJSON(join(projectDir, "assets/.export-cache.json"));
	} catch (e) {
		// Catch silently.
	}

	// Pack assets
	const assetsLog = ora("Packing assets...");
	assetsLog.spinner = cliSpinners.dots14;
	assetsLog.start();

	options.onStepChanged?.("assets", {
		message: "Packing assets...",
	});

	await createAssets({
		...options,
		...projectConfiguration,
		cache,
		projectDir,
		publicDir,
		baseAssetsDir,
		outputAssetsDir,
		exportedAssets,
		onProgress: (progress) => {
			assetsLog.text = `Packing assets... ${progress.toFixed(2)}%`;
			options.onProgress?.(progress);
		},
	});

	assetsLog.succeed("Packed assets");
	options.onStepChanged?.("assets", {
		success: true,
		message: "Packed assets",
	});

	// Get babylonjs-editor-tools version
	let babylonjsEditorToolsVersion = "5.0.0";
	try {
		const pkg = await fs.readJSON(join(projectDir, "node_modules/babylonjs-editor-tools/package.json"));
		babylonjsEditorToolsVersion = pkg.version;
	} catch (e) {
		// Catch silently.
	}

	// Create geometries encoder
	const dracoEncoder = options.draco ? await createDracoEncoder(options.dracoPositionBits) : null;

	// Pack scenes
	let totalReusedGeometriesCount = 0;
	let totalCompressedGeometriesCount = 0;

	const scenesUsedFiles: Record<string, string[]> = {};

	const sceneFiles = await normalizedGlob(`${assetsDirectory}/**/*`, {
		nodir: false,
		ignore: {
			ignored: (p) => !p.isDirectory() || extname(p.name).toLocaleLowerCase() !== ".scene",
		},
	});

	for (const sceneFile of sceneFiles) {
		if (options.cancellationToken?.isCanceled) {
			break;
		}

		const sceneFilename = basename(sceneFile);
		const sceneName = basename(sceneFile, extname(sceneFile));

		const sceneLog = ora(`Packing ${sceneFilename}...`);
		sceneLog.spinner = cliSpinners.dots14;
		sceneLog.start();

		await ensureSceneDirectories(sceneFile);

		const directories = await readSceneDirectories(sceneFile);

		// Config
		const sceneConfigPath = join(sceneFile, "config.json");
		if (!(await pathExists(sceneConfigPath))) {
			sceneLog.warn(`Scene ${sceneFilename} does not have a config.json file. Skipping...`);
			continue;
		}

		const config = await fs.readJSON(sceneConfigPath);

		// Attributes
		const attributesPath = join(sceneFile, "attributes.json");
		if (await pathExists(attributesPath)) {
			const attributes = await fs.readJSON(attributesPath);
			if (attributes.doNotExport) {
				sceneLog.info(`Skipped scene ${sceneFilename} because scene is marked as doNotExport.`);
				continue;
			}
		}

		options.onStepChanged?.("scenes", {
			message: `Packing scene ${sceneName}...`,
		});

		const sceneFiles = await createBabylonScene({
			...options,
			...projectConfiguration,
			config,
			directories,
			publicDir,
			sceneFile,
			sceneName,
			buildTime,
			dracoEncoder,
			exportedAssets,
			babylonjsEditorToolsVersion,
		});

		totalReusedGeometriesCount += sceneFiles.reusedGeometriesCount;
		totalCompressedGeometriesCount += sceneFiles.compressedGeometriesCount;

		scenesUsedFiles[`${sceneName}.scene`] = sceneFiles.usedFiles.map((asset) => asset.replace(publicDir + "/", ""));

		options.onStepChanged?.("scenes", {
			message: `Packing scene ${sceneName} geometries...`,
		});

		// Copy geometry files
		await createGeometryFiles({
			...options,
			...sceneFiles,
			directories,
			publicDir,
			sceneFile,
			sceneName,
			exportedAssets,
			babylonjsEditorToolsVersion,
		});

		sceneLog.succeed(`Packed ${sceneFilename}`);
	}

	options.onStepChanged?.("scenes", {
		success: true,
		message: "Packed scenes",
	});

	if (!options.cancellationToken?.isCanceled) {
		// Save cache
		await fs.writeJSON(join(projectDir, "assets/.export-cache.json"), cache, {
			spaces: "\t",
			encoding: "utf-8",
		});

		// Configure scripts
		const scriptsLog = ora("Collecting scripts...");
		scriptsLog.spinner = cliSpinners.dots14;
		scriptsLog.start();

		options.onStepChanged?.("scripts", {
			message: "Collecting scripts...",
		});

		await createScriptsFile(projectDir);

		scriptsLog.succeed("Collected scripts");

		options.onStepChanged?.("scripts", {
			success: true,
			message: "Collected scripts",
		});

		// Write lists of exported assets
		const assetsListPath = join(publicDir, "assets-list.json");
		await fs.writeJSON(
			assetsListPath,
			exportedAssets.map((asset) => asset.replace(publicDir + "/", "")),
			{
				spaces: "\t",
				// encoding: "utf-8",
			}
		);

		exportedAssets.push(assetsListPath);

		const scenesUsedFilesPath = join(publicDir, "scenes-used-files.json");
		await fs.writeJSON(scenesUsedFilesPath, scenesUsedFiles, {
			spaces: "\t",
			// encoding: "utf-8",
		});

		exportedAssets.push(scenesUsedFilesPath);

		// Clean
		if (options.optimize) {
			const publicFiles = await normalizedGlob(join(publicDir, "**/*"), {
				nodir: true,
			});

			const exportedAssetsSet = new Set(exportedAssets);

			await Promise.all(
				publicFiles.map(async (file) => {
					if (!exportedAssetsSet.has(file.toString())) {
						await fs.remove(file);
					}
				})
			);
		}

		// Performance
		if (totalReusedGeometriesCount > 0) {
			console.log(chalk.green(`Total reused geometries: ${totalReusedGeometriesCount}`));
		}

		if (totalCompressedGeometriesCount > 0) {
			console.log(chalk.green(`Total geometries compressed using Draco: ${totalCompressedGeometriesCount}`));
		}
	}
}
