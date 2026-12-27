import { promisify } from "node:util";
import { basename, extname, join } from "node:path/posix";
import { brotliCompress, constants, gzip } from "node:zlib";

import fs from "fs-extra";
import dotEnv from "dotenv";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import ora from "ora";
import chalk from "chalk";
import cliSpinners from "cli-spinners";

import { pack, IPackOptions } from "../pack/pack.mjs";
import { supportedJsonExtensions } from "../pack/assets/process.mjs";

import { executeSimpleWorker } from "../tools/worker.mjs";
import { getProjectDir, normalizedGlob } from "../tools/fs.mjs";

export type S3Compression = "gzip" | "brotli";

export interface IS3Options extends Partial<IPackOptions> {
	noPack?: boolean;

	maxConnections?: number;

	region?: string;
	endpoint?: string;

	accessKeyId?: string;
	secretAccessKey?: string;

	rootKey?: string;

	compression?: S3Compression;
}

const compressedExtensions = [".babylon", ".babylonbinarymeshdata", ".bin", ".wav", ".wave", ".3dl", ".ktx", ...supportedJsonExtensions];
const contentHashedGeometryRegex = /^[0-9a-f]{32}\.babylonbinarymeshdata$/i;

const gzipAsync = promisify(gzip);
const brotliCompressAsync = promisify(brotliCompress);

export const contentEncoding: Record<S3Compression, string> = {
	gzip: "gzip",
	brotli: "br",
};

/**
 * Returns the Cache-Control header to set on S3 for the given file.
 * Content-hashed geometry files are immutable; mutable scene, manifest and index files must revalidate
 * so clients never pair a newly deployed scene with a stale CDN-cached geometry or vice versa.
 */
export function getCacheControl(relativeFilePath: string, extension: string): string | undefined {
	if (extension === ".babylonbinarymeshdata") {
		if (contentHashedGeometryRegex.test(basename(relativeFilePath))) {
			return "public, max-age=31536000, immutable";
		}

		return "no-cache";
	}

	if (extension === ".babylon" || extension === ".manifest" || relativeFilePath === "scenes-used-files.json" || relativeFilePath === "assets-list.json") {
		return "no-cache";
	}

	return undefined;
}

/**
 * Groups files into sequential upload phases so dependencies are always live on S3 before the files
 * that reference them:
 * 0. Assets & geometries (.babylonbinarymeshdata, textures, sounds, materials...)
 * 1. Scene files (.babylon)
 * 2. Scene index files (scenes-used-files.json, assets-list.json)
 * 3. Manifest files (.babylon.manifest) — published last as the atomic version switch
 */
export function getUploadPhase(relativeFilePath: string, extension: string): number {
	if (extension === ".manifest") {
		return 3;
	}

	if (relativeFilePath === "scenes-used-files.json" || relativeFilePath === "assets-list.json") {
		return 2;
	}

	if (extension === ".babylon") {
		return 1;
	}

	return 0;
}

export function compress(content: Buffer, compression: S3Compression): Promise<Buffer> {
	if (compression === "gzip") {
		return gzipAsync(content, {
			level: constants.Z_BEST_COMPRESSION,
		});
	}

	return brotliCompressAsync(content, {
		params: {
			[constants.BROTLI_PARAM_QUALITY]: 9,
			[constants.BROTLI_PARAM_SIZE_HINT]: content.length,
		},
	});
}

export async function s3(projectDir: string, options: IS3Options) {
	projectDir = getProjectDir(projectDir);

	dotEnv.config({
		override: true,
		path: join(projectDir, ".env"),
	});

	const region = options.region ?? process.env.SPACE_REGION;
	if (!region) {
		throw new Error("SPACE_REGION is not defined in environment variables.");
	}

	const endpoint = options.endpoint ?? process.env.SPACE_END_POINT;
	if (!endpoint) {
		throw new Error("SPACE_END_POINT is not defined in environment variables.");
	}

	const accessKeyId = options.accessKeyId ?? process.env.SPACE_KEY;
	if (!accessKeyId) {
		throw new Error("SPACE_KEY is not defined in environment variables.");
	}

	const secretAccessKey = options.secretAccessKey ?? process.env.SPACE_SECRET;
	if (!secretAccessKey) {
		throw new Error("SPACE_SECRET is not defined in environment variables.");
	}

	const rootKey = options.rootKey ?? process.env.SPACE_ROOT_KEY;
	if (!rootKey) {
		throw new Error("SPACE_ROOT_KEY is not defined in environment variables and no rootKey option was provided.");
	}

	if (!options.noPack) {
		await pack(projectDir, {
			...options,
			optimize: options.optimize ?? false,
		});
	}

	const client = new S3Client({
		region,
		endpoint,
		credentials: {
			accessKeyId,
			secretAccessKey,
		},
	});

	const sceneFolder = join(projectDir, "public/scene");
	const files = await normalizedGlob(`${sceneFolder}/**/*.*`, {
		nodir: true,
	});

	const promises: Promise<void>[] = [];
	const maxConnections = options.maxConnections ?? 10;

	const assetsLog = ora("Uploading assets...");
	assetsLog.spinner = cliSpinners.dots14;
	assetsLog.start();

	options.onStepChanged?.("upload", {
		message: "Checking assets...",
	});

	const step = 100 / Math.max(files.length, 1);

	let currentStep = 0;
	let errorsCount = 0;
	const failedFiles = new Set<string>();

	let cache: Record<string, string> = {};
	try {
		cache = await fs.readJSON(join(projectDir, "assets/.s3-cache.json"));
	} catch (e) {
		// Catch silently.
	}

	function notifyStep() {
		currentStep += step;

		options.onProgress?.(currentStep);
		assetsLog.text = `Uploading assets... ${currentStep.toFixed(2)}%`;
	}

	const phases: string[][] = [[], [], [], []];
	for (const file of files) {
		const relativeFilePath = file.replace(`${sceneFolder}/`, "");
		const extension = extname(relativeFilePath).toLowerCase();
		phases[getUploadPhase(relativeFilePath, extension)].push(file);
	}

	for (const phaseFiles of phases) {
		if (options.cancellationToken?.isCanceled) {
			break;
		}

		for (const file of phaseFiles) {
			if (promises.length >= maxConnections) {
				await Promise.all(promises);
				promises.splice(0, promises.length);
			}

			if (options.cancellationToken?.isCanceled) {
				break;
			}

			const relativeFilePath = file.replace(`${sceneFolder}/`, "");
			const s3Key = join(rootKey, relativeFilePath);

			// Upload
			promises.push(
				new Promise<void>(async (resolve) => {
					const extension = extname(relativeFilePath).toLowerCase();

					// Do not publish a new manifest if its scene or any file in its scene folder failed to upload.
					if (relativeFilePath.endsWith(".babylon.manifest")) {
						const sceneName = relativeFilePath.slice(0, -".babylon.manifest".length);
						const hasSceneFailure = failedFiles.has(`${sceneName}.babylon`) || [...failedFiles].some((failed) => failed.startsWith(`${sceneName}/`));

						if (hasSceneFailure) {
							errorsCount++;
							failedFiles.add(relativeFilePath);
							console.error(`${chalk.red("Skipped")} ${s3Key} because one or more files for scene "${sceneName}" failed to upload.`);
							notifyStep();
							return resolve();
						}
					}

					const compression = compressedExtensions.includes(extension) ? options.compression : undefined;
					const cacheControl = getCacheControl(relativeFilePath, extension);

					// Check if already uploaded.
					const hashPrefix = `${compression ? `${compression}:` : ""}${cacheControl ? `${cacheControl}:` : ""}`;
					const fileStat = await fs.stat(file);

					let hash = `${hashPrefix}${fileStat.mtimeMs}`;
					if (cache[relativeFilePath] && cache[relativeFilePath] === hash) {
						notifyStep();
						return resolve();
					}

					const fileContent = await fs.readFile(file);

					if (extension === ".babylonbinarymeshdata" || extension === ".babylon") {
						hash = `${hashPrefix}${await executeSimpleWorker<string>("workers/md5.mjs", fileContent)}`;
						if (cache[relativeFilePath] && cache[relativeFilePath] === hash) {
							notifyStep();
							return resolve();
						}
					}

					try {
						const body = compression ? await compress(fileContent, compression) : fileContent;

						await client.send(
							new PutObjectCommand({
								Key: s3Key,
								Body: body,
								ACL: "public-read",
								Bucket: "babylonjs-editor",
								ContentType: "application/octet-stream",
								ContentEncoding: compression ? contentEncoding[compression] : undefined,
								CacheControl: cacheControl,
							})
						);

						options.onStepChanged?.("upload", {
							message: `Successfully uploaded ${basename(file)}.`,
						});

						const compressionLog = compression ? ` (${compression}: ${Math.round((body.length / Math.max(fileContent.length, 1)) * 100)}% of its size)` : "";
						console.log(`${chalk.green("Successfully")} uploaded ${s3Key}${compressionLog}.`);
						cache[relativeFilePath] = hash;
					} catch (e) {
						errorsCount++;
						failedFiles.add(relativeFilePath);
						console.error(`${chalk.red("Failed")} to upload ${s3Key} to S3 bucket`);
						console.error(e);
					}

					notifyStep();
					resolve();
				})
			);
		}

		await Promise.all(promises);
		promises.splice(0, promises.length);
	}

	if (errorsCount > 0) {
		assetsLog.fail(`Uploaded assets with ${errorsCount} errors.`);
	} else {
		assetsLog.succeed("Uploaded all assets successfully.");
	}

	options.onStepChanged?.("upload", {
		success: true,
		message: "Uploaded all assets successfully.",
	});

	// Save cache
	await fs.writeJSON(join(projectDir, "assets/.s3-cache.json"), cache, {
		encoding: "utf-8",
		spaces: "\t",
	});
}
