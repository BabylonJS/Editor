import type { DracoDecoder } from "@babylonjs/core/Meshes/Compression/dracoDecoder";

import { LoadFile } from "@babylonjs/core/Misc/fileTools";

/**
 * Defines the urls, relative or absolute, of the files of the Draco decoder.
 * These files are available in the "assets/Draco" folder of the "@babylonjs/core" package.
 */
export interface IDracoDecoderUrls {
	/**
	 * Defines the url of the JavaScript file. Typically "/libs/draco_wasm_wrapper_gltf.js".
	 */
	jsUrl: string;
	/**
	 * Defines the url of the WebAssembly file. Typically "/libs/draco_decoder_gltf.wasm".
	 */
	wasmUrl: string;
}

let source: DracoDecoder | IDracoDecoderUrls | null = null;
let decoderPromise: Promise<DracoDecoder> | null = null;

/**
 * Setups the Draco decoder used to decode the geometries compressed by the CLI using the "--draco" option.
 * Must be called before loading the scenes. If never called, the default decoder of Babylon.js (DracoDecoder.Default) is used.
 * @param decoderOrUrls defines the instance of decoder to use or the urls, relative or absolute, of the files of the decoder.
 * @example
 * setupDracoDecoder({
 * 	jsUrl: "/libs/draco_wasm_wrapper_gltf.js",
 * 	wasmUrl: "/libs/draco_decoder_gltf.wasm",
 * });
 */
export function setupDracoDecoder(decoderOrUrls: DracoDecoder | IDracoDecoderUrls): void {
	source = decoderOrUrls;
	decoderPromise = null;
}

/**
 * The file is not loaded using the scene on purpose: the decoder is shared and must not be impacted when the scene, that aborts all its requests, is disposed.
 */
function loadDecoderFile(url: string): Promise<ArrayBuffer> {
	return new Promise<ArrayBuffer>((resolve, reject) => {
		LoadFile(
			url,
			(data) => resolve(data as ArrayBuffer),
			undefined,
			null, // Explicitly null, otherwise Babylon.js uses the offline provider of the last created scene.
			true,
			(_, exception) => reject(exception ?? new Error(`Failed to load the Draco decoder located at "${url}".`))
		);
	});
}

async function createDecoder(): Promise<DracoDecoder> {
	if (source && !("jsUrl" in source)) {
		return source;
	}

	const urls = source;

	// Draco is imported only if needed to not have any impact on the projects that don't use it.
	const { DracoDecoder } = await import("@babylonjs/core/Meshes/Compression/dracoDecoder");

	if (!urls) {
		return DracoDecoder.Default;
	}

	const [script, wasmBinary] = await Promise.all([loadDecoderFile(urls.jsUrl), loadDecoderFile(urls.wasmUrl)]);

	// Using a blob, workers can import the script whatever its origin or the MIME type returned by the server.
	// The url must not be revoked as the pool of workers can create new workers at any time.
	const scriptUrl = URL.createObjectURL(new Blob([script], { type: "application/javascript" }));

	// In Babylon.js, "wasmUrl" is the url of the JavaScript file.
	return new DracoDecoder({
		wasmBinary,
		wasmUrl: scriptUrl,
		wasmBinaryUrl: urls.wasmUrl,
	});
}

/**
 * @internal
 */
export function _getDracoDecoder(): Promise<DracoDecoder> {
	if (!decoderPromise) {
		const promise = createDecoder();
		decoderPromise = promise;

		// Let next geometries retry.
		promise.catch(() => {
			if (decoderPromise === promise) {
				decoderPromise = null;
			}
		});
	}

	return decoderPromise;
}
