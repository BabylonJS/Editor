/**
 * Played scenes run with the editor's own build of Babylon.js: every import of "@babylonjs/core" of the scripts is replaced
 * by "babylonjs" when they are compiled (see `compileScript`). That build exports what the public API of the engine is,
 * and not all of its internals that the modules of "@babylonjs/core" export: a script that imports one of those from its
 * own path gets `undefined` when played, and fails the first time it calls it (the scene stops playing).
 *
 * This gives the build of the editor the internals that scripts are known to import, as the engine implements them.
 */
export function provideBabylonInternals(): void {
	// The module itself, which the played scripts get (see `overrides.ts`): what is given to it here is what they import.
	const babylon = require("babylonjs");

	// "@babylonjs/core/AudioV2/abstractAudio/subNodes/spatialAudioSubNode": the spatial node of a sound, for scripts that
	// drive the panner of a sound themselves.
	babylon._GetSpatialAudioSubNode ??= (subGraph: { getSubNode(name: string): unknown }) => subGraph.getSubNode("Spatial");
}
