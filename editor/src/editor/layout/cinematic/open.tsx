import { readJSON } from "fs-extra";

import { Scene, Tools } from "babylonjs";
import { ICinematic, ICinematicSequence, getCinematicSequences } from "babylonjs-editor-tools";

import { Editor } from "../../main";

import { CinematicEditor } from "./editor";

import { parseCinematic } from "./serialization/parse";

export interface ILoadedCinematic {
	cinematic: ICinematic;
	/**
	 * Defines the number of tracks of the file that are not in the cinematic, as the scene doesn't contain what they
	 * animate. They are lost when the cinematic is saved.
	 */
	missingTracksCount: number;
}

/**
 * Defines a cinematic open in a tab of the layout.
 */
export interface IOpenedCinematic {
	tabId: string;
	/**
	 * Defines the absolute path of the edited `.cinematic` file.
	 */
	absolutePath: string;
	/**
	 * Defines the scene that contains the objects animated by the cinematic.
	 */
	scene: Scene;
	/**
	 * Defines the number of tracks of the file that were not loaded, see `ILoadedCinematic`.
	 */
	missingTracksCount: number;
	/**
	 * Defines the reference to the Cinematic Editor of the tab.
	 */
	cinematicEditor: CinematicEditor;
}

const openedCinematics: IOpenedCinematic[] = [];
const openingCinematics: Map<string, Promise<IOpenedCinematic>> = new Map();

/**
 * Loads the given cinematic.
 * @param scene defines the reference to the scene that contains the objects animated by the cinematic.
 * @param absolutePath defines the absolute path of the `.cinematic` file to load.
 */
export async function loadCinematic(scene: Scene, absolutePath: string): Promise<ILoadedCinematic> {
	const data = await readJSON(absolutePath);
	const cinematic = parseCinematic(data, scene);

	return {
		cinematic,
		missingTracksCount: getTracksCount(getCinematicSequences(data)) - getTracksCount(cinematic.sequences),
	};
}

/**
 * Returns the cinematics of the current scene open in the Cinematic Editor, from the first to the last opened.
 * @param editor defines the reference to the editor.
 */
export function getOpenedCinematics(editor: Editor): IOpenedCinematic[] {
	return openedCinematics.filter((opened) => opened.scene === editor.layout.preview.scene);
}

/**
 * Opens the given cinematic in the Cinematic Editor. If it is already open, its tab is selected: a second editor of the
 * same file would not have the changes made in the first one, and would overwrite them when saved.
 * @param editor defines the reference to the editor.
 * @param absolutePath defines the absolute path of the `.cinematic` file to open.
 */
export async function openCinematic(editor: Editor, absolutePath: string): Promise<IOpenedCinematic> {
	const opened = getOpenedCinematics(editor).find((cinematic) => cinematic.absolutePath === absolutePath);
	if (opened) {
		openedCinematics.push(...openedCinematics.splice(openedCinematics.indexOf(opened), 1));
		editor.layout.selectTab(opened.tabId);

		return opened;
	}

	let opening = openingCinematics.get(absolutePath);
	if (!opening) {
		opening = addCinematicTab(editor, absolutePath).finally(() => openingCinematics.delete(absolutePath));
		openingCinematics.set(absolutePath, opening);
	}

	return opening;
}

async function addCinematicTab(editor: Editor, absolutePath: string): Promise<IOpenedCinematic> {
	const tabId = Tools.RandomId();

	const scene = editor.layout.preview.scene;
	const { cinematic, missingTracksCount } = await loadCinematic(scene, absolutePath);

	return new Promise<IOpenedCinematic>((resolve) => {
		const handleRef = (cinematicEditor: CinematicEditor | null): void => {
			const index = openedCinematics.findIndex((opened) => opened.tabId === tabId);
			if (index !== -1) {
				openedCinematics.splice(index, 1);
			}

			if (cinematicEditor) {
				const opened = { tabId, absolutePath, scene, missingTracksCount, cinematicEditor };
				openedCinematics.push(opened);
				resolve(opened);
			}
		};

		editor.layout.addLayoutTab(<CinematicEditor cinematic={cinematic} editor={editor} absolutePath={absolutePath} ref={handleRef} />, {
			id: tabId,
			setAsActiveTab: true,
			title: "Cinematic Editor",
			neighborId: "assets-browser",
		});
	});
}

function getTracksCount(sequences: ICinematicSequence[]): number {
	return sequences.reduce((count, sequence) => count + sequence.tracks.length, 0);
}
