import { join } from "path/posix";

import { DracoDecoder } from "babylonjs";

/**
 * Makes the Draco decoder load its files from the assets of "@babylonjs/core" instead of Babylon's CDN: the
 * Content-Security-Policy of the editor doesn't allow scripts from the CDN, which the workers of the decoder import.
 * Geometries compressed with Draco (packed with the CLI's `--draco` option) can then be decoded while a game is played.
 * @param appPath defines the absolute path to the application of the editor.
 */
export function initializeDracoDecoder(appPath: string) {
	const nodeModules = process.env.DEBUG ? "../node_modules" : "node_modules";

	DracoDecoder.DefaultConfiguration = {
		...DracoDecoder.DefaultConfiguration,
		wasmUrl: join(appPath, nodeModules, "@babylonjs/core/assets/Draco/draco_wasm_wrapper_gltf.js"),
		wasmBinaryUrl: join(appPath, nodeModules, "@babylonjs/core/assets/Draco/draco_decoder_gltf.wasm"),
		fallbackUrl: join(appPath, nodeModules, "@babylonjs/core/assets/Draco/draco_decoder_gltf.js"),
	};
}
