export const installing = `
# Using npm
npm install --save-dev babylonjs-editor-cli

# Using yarn
yarn add -D babylonjs-editor-cli

# Using pnpm
pnpm add -D babylonjs-editor-cli

# Using bun
bun add -d babylonjs-editor-cli
`;

export const packageJson = `
{
  "scripts": {
    ...
    "generate": "babylonjs-editor-cli pack"
    ...
  }
}
`;

export const pack = `
babylonjs-editor-cli pack
`;

export const draco = `
babylonjs-editor-cli pack --draco
`;

export const setupDracoDecoderUrls = `
import { loadScene, setupDracoDecoder } from "babylonjs-editor-tools";

setupDracoDecoder({
	jsUrl: "/libs/draco_wasm_wrapper_gltf.js",
	wasmUrl: "/libs/draco_decoder_gltf.wasm",
});

await loadScene("/scene/", "example.babylon", scene, scriptsMap);
`;

export const setupDracoDecoderInstance = `
import { DracoDecoder } from "@babylonjs/core/Meshes/Compression/dracoDecoder";

import { setupDracoDecoder } from "babylonjs-editor-tools";

setupDracoDecoder(
	new DracoDecoder({
		wasmUrl: "/libs/draco_wasm_wrapper_gltf.js",
		wasmBinaryUrl: "/libs/draco_decoder_gltf.wasm",
		numWorkers: 2,
	})
);
`;

export const dracoPositionBits = `
babylonjs-editor-cli pack --draco --draco-position-bits 16
`;

export const ciExample = `
# Clone the repository
git clone ...

# Do custom things

cd path/to/your/project

# Do custom things

npm i

# Equivalent to babylonjs-editor-cli pack
# It is important to run this command before running \`npm run build\`
npm run generate

npm run build

...
`;
