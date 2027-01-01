import { Scene } from "babylonjs";
import { ICinematicSequence } from "babylonjs-editor-tools";

import { registerUndoRedo } from "../../tools/undoredo";

import { CinematicEditor } from "../../editor/layout/cinematic/editor";

import { IMCPActionOptions } from "../action";

import { describeCinematic } from "./describe";
import { resolveCinematic, resolveSequence, showSequence, waitForState } from "./tools";

/**
 * Returns the name given to a sequence. The tools find the sequences by name: a name is only used once.
 */
export function parseSequenceName(name: unknown, otherSequences: ICinematicSequence[]): string {
	if (typeof name !== "string" || !name.trim()) {
		throw new Error("The `name` of the sequence is required.");
	}

	if (otherSequences.some((sequence) => sequence.name === name.trim())) {
		throw new Error(`The cinematic already has a sequence named "${name.trim()}".`);
	}

	return name.trim();
}

/**
 * Returns the given sequences with another one at the given index, or at the end by default.
 */
function insertSequence(sequences: ICinematicSequence[], sequence: ICinematicSequence, index: unknown): ICinematicSequence[] {
	const result = sequences.slice();
	result.splice(typeof index === "number" ? Math.max(0, index) : result.length, 0, sequence);

	return result;
}

/**
 * Changes the sequences of the cinematic, and the name of one of them, as a single undo/redo step.
 */
async function setSequences(cinematicEditor: CinematicEditor, newSequences: ICinematicSequence[], sequence: ICinematicSequence, newName: string): Promise<void> {
	const sequences = cinematicEditor.cinematic.sequences;

	const oldName = sequence.name;
	const oldSequences = sequences.slice();

	registerUndoRedo({
		executeRedo: true,
		undo: () => {
			sequence.name = oldName;
			sequences.splice(0, sequences.length, ...oldSequences);
		},
		redo: () => {
			sequence.name = newName;
			sequences.splice(0, sequences.length, ...newSequences);
		},
	});

	cinematicEditor.sequences?.setState({ selectedSequence: sequences.includes(sequence) ? sequence : null });
	cinematicEditor.forceUpdate();

	await waitForState(cinematicEditor);
}

/**
 * Adds an empty sequence to a cinematic.
 */
export async function createCinematicSequence(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { absolutePath, cinematicEditor } = await resolveCinematic(data, options);
	await showSequence(cinematicEditor, null);

	const cinematic = cinematicEditor.cinematic;
	const sequence: ICinematicSequence = { name: parseSequenceName(data.name, cinematic.sequences), tracks: [] };

	await setSequences(cinematicEditor, insertSequence(cinematic.sequences, sequence, data.index), sequence, sequence.name);

	return describeCinematic(cinematic, absolutePath);
}

/**
 * Renames a sequence of a cinematic and/or moves it among the other sequences, so it plays earlier or later.
 */
export async function updateCinematicSequence(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { absolutePath, cinematicEditor } = await resolveCinematic(data, options);

	const cinematic = cinematicEditor.cinematic;
	const sequence = resolveSequence(cinematic, data.sequence);

	await showSequence(cinematicEditor, null);

	const otherSequences = cinematic.sequences.filter((s) => s !== sequence);
	const name = data.name === undefined ? sequence.name : parseSequenceName(data.name, otherSequences);
	const index = data.index ?? cinematic.sequences.indexOf(sequence);

	await setSequences(cinematicEditor, insertSequence(otherSequences, sequence, index), sequence, name);

	return describeCinematic(cinematic, absolutePath);
}

/**
 * Removes a sequence and its tracks from a cinematic.
 */
export async function deleteCinematicSequence(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { absolutePath, cinematicEditor } = await resolveCinematic(data, options);

	const cinematic = cinematicEditor.cinematic;
	const sequence = resolveSequence(cinematic, data.sequence);

	await showSequence(cinematicEditor, null);

	await setSequences(
		cinematicEditor,
		cinematic.sequences.filter((s) => s !== sequence),
		sequence,
		sequence.name
	);

	return describeCinematic(cinematic, absolutePath);
}
