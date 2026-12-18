import { isAbsolute } from "path";
import { pathExists } from "fs-extra";
import { dirname, extname, join } from "path/posix";

import { ICinematic, ICinematicSequence } from "babylonjs-editor-tools";

import { projectConfiguration } from "../../project/configuration";

import { CinematicEditor } from "../../editor/layout/cinematic/editor";
import { getOpenedCinematics, IOpenedCinematic, openCinematic } from "../../editor/layout/cinematic/open";

import { IMCPActionOptions } from "../action";
import { assertNotPlaying } from "../nodes/nodes";

/**
 * Returns the absolute path of the project directory.
 */
export function getProjectDirectory(): string {
	if (!projectConfiguration.path) {
		throw new Error("No project is currently open.");
	}

	return dirname(projectConfiguration.path.replace(/\\/g, "/"));
}

/**
 * Resolves the absolute path of a `.cinematic` asset from its project-relative or absolute path.
 */
export async function resolveCinematicPath(path: string): Promise<string> {
	const posixPath = path.replace(/\\/g, "/");
	const absolutePath = isAbsolute(path) ? join(posixPath) : join(getProjectDirectory(), posixPath);

	if (extname(absolutePath).toLowerCase() !== ".cinematic") {
		throw new Error(`"${path}" is not a ".cinematic" asset.`);
	}

	if (!(await pathExists(absolutePath))) {
		throw new Error(`Cinematic not found: ${path}. List the cinematics of the project with \`list_assets\` (type "cinematic"), or create one with \`create_cinematic\`.`);
	}

	return absolutePath;
}

/**
 * Returns the cinematic a tool works on, shown in the Cinematic Editor so the user sees what changes: the one of the given
 * path, opened if needed, or the last opened one.
 */
export async function resolveCinematic(data: any, options: IMCPActionOptions): Promise<IOpenedCinematic> {
	assertNotPlaying(options.editor, "working on a cinematic");

	const lastOpened = getOpenedCinematics(options.editor).pop();
	const absolutePath = data.path ? await resolveCinematicPath(data.path) : lastOpened?.absolutePath;

	if (!absolutePath) {
		throw new Error("No cinematic is open in the Cinematic Editor: give the `path` of a `.cinematic` asset, or create one with `create_cinematic`.");
	}

	return openCinematic(options.editor, absolutePath);
}

/**
 * Resolves a sequence of the given cinematic from its name, or from its index when several sequences have the same name.
 */
export function resolveSequence(cinematic: ICinematic, value: unknown): ICinematicSequence {
	const namedSequences = cinematic.sequences.filter((sequence) => sequence.name === value);
	if (namedSequences.length > 1) {
		throw new Error(`${namedSequences.length} sequences are named "${value}": give the index of the sequence instead.`);
	}

	const index = typeof value === "string" && /^\d+$/.test(value) ? parseInt(value) : value;
	const sequence = namedSequences[0] ?? (typeof index === "number" ? cinematic.sequences[index] : null);
	if (!sequence) {
		throw new Error(`Sequence not found: ${value}. Sequences: ${cinematic.sequences.map((s, i) => `${i} "${s.name}"`).join(", ") || "none"}.`);
	}

	return sequence;
}

/**
 * Shows the tracks of the given sequence in the Cinematic Editor, or the list of the sequences when null, so the user
 * sees what changes.
 */
export async function showSequence(cinematicEditor: CinematicEditor, sequence: ICinematicSequence | null): Promise<void> {
	if (sequence && cinematicEditor.state.sequence !== sequence) {
		cinematicEditor.editSequence(sequence);
	} else if (!sequence) {
		cinematicEditor.closeSequence();
	}

	await waitForState(cinematicEditor);
}

/**
 * Waits until the pending changes of the state of the Cinematic Editor are applied.
 */
export function waitForState(cinematicEditor: CinematicEditor): Promise<void> {
	return new Promise<void>((resolve) => cinematicEditor.setState({}, () => resolve()));
}
