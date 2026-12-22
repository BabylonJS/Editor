import { stat } from "fs-extra";
import { basename, dirname, join } from "path/posix";

import { Node, Scene } from "babylonjs";
import { ICinematicScriptClip, ICinematicScriptClipDefinition, ICinematicTrack } from "babylonjs-editor-tools";

import { executeSimpleWorker } from "../../../../tools/worker";
import { ensureTemporaryDirectoryExists } from "../../../../tools/project";

import { projectConfiguration } from "../../../../project/configuration";

export interface ICinematicScriptTarget {
	node: Node;
	scriptKey: string;
}

/**
 * Returns the scripts attached to the nodes of the given scene, that a script track can play.
 * @param scene defines the reference to the edited scene.
 */
export function getCinematicScriptTargets(scene: Scene): ICinematicScriptTarget[] {
	const nodes: Node[] = [...scene.transformNodes, ...scene.meshes, ...scene.lights, ...scene.cameras];

	return nodes.flatMap((node) => {
		const scripts = (node.metadata?.scripts ?? []) as { key: string; enabled?: boolean }[];
		return scripts.map((script) => ({ node, scriptKey: script.key }));
	});
}

/**
 * Returns the name of the script played by the given track, to be displayed: the name of its file.
 * @param track defines the reference to the script track.
 */
export function getCinematicScriptName(track: ICinematicTrack): string {
	return track.script ? basename(track.script).replace(/\.tsx?$/, "") : "";
}

const definitions: Record<string, { time: number; definition: ICinematicScriptClipDefinition | null }> = {};

/**
 * Returns what the clips of the given script are, as last loaded (see `loadCinematicScriptClipDefinition`).
 * @param scriptKey defines the key of the script: its path in the "src" folder of the project.
 */
export function getCachedCinematicScriptClipDefinition(scriptKey: string): ICinematicScriptClipDefinition | null {
	return definitions[scriptKey]?.definition ?? null;
}

/**
 * Compiles the given script to read what its clips are: the static "cinematicClip" member of its class. The result is
 * cached until the file of the script changes.
 * @param scriptKey defines the key of the script: its path in the "src" folder of the project.
 */
export async function loadCinematicScriptClipDefinition(scriptKey: string): Promise<ICinematicScriptClipDefinition | null> {
	if (!projectConfiguration.path) {
		return null;
	}

	const srcAbsolutePath = join(dirname(projectConfiguration.path), "src", scriptKey);
	const fileStat = await stat(srcAbsolutePath);

	const cached = definitions[scriptKey];
	if (cached?.time === fileStat.mtimeMs) {
		return cached.definition;
	}

	const temporaryDirectory = await ensureTemporaryDirectoryExists(projectConfiguration.path);
	const outputAbsolutePath = join(temporaryDirectory, "scripts", `${scriptKey.replace(/\//g, "_")}.cinematic.cjs`);

	const compilation = await executeSimpleWorker<{ success: boolean; error?: string }>("workers/script.js", {
		action: "compile",
		srcAbsolutePath,
		outputAbsolutePath,
	});

	if (!compilation.success) {
		throw new Error(compilation.error);
	}

	const definition = await executeSimpleWorker<ICinematicScriptClipDefinition | null>("workers/script.js", {
		action: "extract-cinematic-clip",
		outputAbsolutePath,
	});

	definitions[scriptKey] = {
		definition,
		time: fileStat.mtimeMs,
	};

	return definition;
}

/**
 * Creates a new clip for the given script at the given frame, with the default values the script declares.
 * @param frame defines the frame where the clip starts.
 * @param definition defines what the clips of the script are, if known.
 */
export function createCinematicScriptClip(frame: number, definition: ICinematicScriptClipDefinition | null): ICinematicScriptClip {
	const data: Record<string, any> = {};

	Object.entries(definition?.parameters ?? {}).forEach(([key, parameter]) => {
		data[key] = parameter.value ?? (parameter.type === "entity" ? null : parameter.type === "list" ? (parameter.items?.[0] ?? null) : null);
	});

	return {
		frame,
		data,
		type: "script",
		name: definition?.name ?? "Clip",
		duration: definition?.duration ?? 120,
	};
}
