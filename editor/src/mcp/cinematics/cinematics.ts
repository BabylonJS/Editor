import { ensureDir, writeJSON } from "fs-extra";
import { join } from "path/posix";

import { Scene } from "babylonjs";
import { ICinematic, ICinematicSequence } from "babylonjs-editor-tools";

import { showConfirm } from "../../ui/dialog";

import { findAvailableFilename } from "../../tools/fs";
import { getProjectRelativePath } from "../../tools/assets/reload";

import { getOpenedCinematics, IOpenedCinematic, loadCinematic, openCinematic as openCinematicInEditor } from "../../editor/layout/cinematic/open";

import { IMCPActionOptions } from "../action";
import { assertNotPlaying } from "../nodes/nodes";

import { roundNumber } from "./keys";
import { parseSequenceName } from "./sequences";
import { cinematicFramesPerSecond, describeCinematic, describeMissingTracks, describeTrack, describeView } from "./describe";
import { getProjectDirectory, resolveCinematic, resolveCinematicPath, resolveSequence, showSequence, waitForState } from "./tools";

function describeOpenedCinematic(opened: IOpenedCinematic): any {
	const cinematic = opened.cinematicEditor.cinematic;

	return {
		...describeCinematic(cinematic, opened.absolutePath),
		view: describeView(opened),
		...describeMissingTracks(opened.missingTracksCount),
	};
}

/**
 * Creates a `.cinematic` asset, like the "Add > Cinematic" action of the assets browser, and opens it in the Cinematic Editor.
 */
export async function createCinematic(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	assertNotPlaying(options.editor, "working on a cinematic");

	const name = String(data.name ?? "")
		.trim()
		.replace(/\.cinematic$/i, "");
	if (!name || /[\\/]/.test(name)) {
		throw new Error("The `name` of the cinematic is required, use `folder` to choose where the asset is created.");
	}

	const sequences: ICinematicSequence[] = [];
	(data.sequences?.length ? data.sequences : ["Sequence 1"]).forEach((sequence: string) => {
		sequences.push({ name: parseSequenceName(sequence, sequences), tracks: [] });
	});

	const assetsDirectory = join(getProjectDirectory(), "assets");
	const directory = join(
		assetsDirectory,
		String(data.folder ?? "")
			.replace(/\\/g, "/")
			.replace(/^\/*(assets(\/|$))?/, "")
	);
	if (!join(directory, "/").startsWith(join(assetsDirectory, "/"))) {
		throw new Error("The `folder` must be located in the assets folder of the project.");
	}

	await ensureDir(directory);

	const absolutePath = join(directory, await findAvailableFilename(directory, name, ".cinematic"));
	const cinematic: ICinematic = {
		name,
		sequences,
		framesPerSecond: cinematicFramesPerSecond,
		outputFramesPerSecond: data.outputFramesPerSecond ?? cinematicFramesPerSecond,
	};

	await writeJSON(absolutePath, cinematic, {
		spaces: "\t",
		encoding: "utf-8",
	});

	options.editor.layout.assets.refresh();

	return describeOpenedCinematic(await openCinematicInEditor(options.editor, absolutePath));
}

/**
 * Shows a cinematic in the Cinematic Editor.
 */
export async function openCinematic(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	return describeOpenedCinematic(await resolveCinematic(data, options));
}

/**
 * Describes a cinematic: the one open in the Cinematic Editor as it is edited, or the content of the file.
 */
export async function getCinematic(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const openedCinematics = getOpenedCinematics(options.editor);

	const absolutePath = data.path ? await resolveCinematicPath(data.path) : openedCinematics[openedCinematics.length - 1]?.absolutePath;
	if (!absolutePath) {
		throw new Error('No cinematic is open in the Cinematic Editor: give the `path` of a `.cinematic` asset, `list_assets` (type "cinematic") lists them.');
	}

	const opened = openedCinematics.find((o) => o.absolutePath === absolutePath);
	const { cinematic, missingTracksCount } = opened
		? { cinematic: opened.cinematicEditor.cinematic, missingTracksCount: opened.missingTracksCount }
		: await loadCinematic(scene, absolutePath);

	const result = {
		...describeCinematic(cinematic, absolutePath),
		view: opened ? describeView(opened) : null,
		...describeMissingTracks(missingTracksCount),
	};

	// The keys are only listed for the asked sequence: a cinematic can have hundreds of them.
	const detailedSequence = data.sequence === undefined ? null : resolveSequence(cinematic, data.sequence);

	result.sequences.forEach((description: any, index: number) => {
		const sequence = cinematic.sequences[index];
		if (!detailedSequence || detailedSequence === sequence) {
			description.tracks = sequence.tracks.map((track) => describeTrack(sequence, track, !detailedSequence));
		}
	});

	return result;
}

/**
 * Saves a cinematic to its file, like "File > Save" in the Cinematic Editor, once the user confirms it.
 */
export async function saveCinematic(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const opened = await resolveCinematic(data, options);
	const { cinematicEditor, missingTracksCount } = opened;

	const path = getProjectRelativePath(opened.absolutePath);

	// Users prefer to review, and maybe tweak, what an agent did before keeping it: only they decide to save.
	const confirmed = await showConfirm(
		"Save the cinematic?",
		`The AI assistant asks to save "${path}". Review its changes in the Cinematic Editor first if you want: you can also keep editing and save later yourself.` +
			(missingTracksCount ? ` ${missingTracksCount} track(s) could not be loaded in this scene and will be removed from the file.` : ""),
		{
			confirmText: "Save",
			cancelText: "Not now",
		}
	);

	if (!confirmed) {
		return {
			saved: false,
			message:
				'The user chose not to save now: they review the changes and save the cinematic themselves ("File > Save" in the Cinematic Editor). Don\'t save again unless they ask.',
		};
	}

	await cinematicEditor.save();
	opened.missingTracksCount = 0;

	return { saved: true, path };
}

/**
 * Moves the tracker of the Cinematic Editor to the given frame: the scene shows the cinematic at this time.
 */
export async function setCinematicTime(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const opened = await resolveCinematic(data, options);
	const { cinematicEditor } = opened;

	const sequence = data.sequence === undefined ? null : resolveSequence(cinematicEditor.cinematic, data.sequence);
	await showSequence(cinematicEditor, sequence);

	const frame = Math.min(Math.max(Number(data.frame) || 0, 0), cinematicEditor.getMaxFrame());

	// Generates the animations again, with the last changes.
	cinematicEditor.disposeTemporaryAnimationGroup();
	cinematicEditor.setCurrentTime(frame);
	cinematicEditor.disposeTemporaryAnimationGroup();

	await waitForState(cinematicEditor);

	return {
		path: getProjectRelativePath(opened.absolutePath),
		view: describeView(opened),
		seconds: roundNumber(frame / cinematicFramesPerSecond),
		activeCamera: scene.activeCamera?.name ?? null,
	};
}

/**
 * Plays a cinematic, or one of its sequences, from the start in the preview of the editor.
 */
export async function playCinematic(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const opened = await resolveCinematic(data, options);
	const { cinematicEditor } = opened;

	const sequence = data.sequence === undefined ? null : resolveSequence(cinematicEditor.cinematic, data.sequence);
	await showSequence(cinematicEditor, sequence);

	const framesCount = cinematicEditor.getMaxFrame();
	if (!framesCount) {
		throw new Error("There is nothing to play: add tracks with keys first.");
	}

	cinematicEditor.setCurrentTime(0);
	cinematicEditor.disposeTemporaryAnimationGroup();

	// The playback starts at the time of the state.
	await waitForState(cinematicEditor);
	cinematicEditor.play();

	return {
		playing: true,
		path: getProjectRelativePath(opened.absolutePath),
		sequence: sequence?.name ?? null,
		durationSeconds: roundNumber(framesCount / cinematicFramesPerSecond),
		activeCamera: scene.activeCamera?.name ?? null,
	};
}

/**
 * Stops the cinematics playing in the preview of the editor: the scene goes back to how it was before they played.
 */
export function stopCinematic(_scene: Scene, _data: any, options: IMCPActionOptions): any {
	getOpenedCinematics(options.editor).forEach((opened) => opened.cinematicEditor.stop());

	return { playing: false };
}
