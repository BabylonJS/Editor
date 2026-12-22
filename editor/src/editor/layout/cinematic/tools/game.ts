import { Scene } from "babylonjs";
import {
	CinematicScriptInstanceGetter,
	ICinematic,
	setDefaultRenderingPipelineRef,
	setMotionBlurPostProcessRef,
	setSSAO2RenderingPipelineRef,
	setSSRRenderingPipelineRef,
	setVLSPostProcessRef,
} from "babylonjs-editor-tools";

import { Editor } from "../../../main";

import { waitUntil } from "../../../../tools/tools";
import { setUndoRedoEnabled } from "../../../../tools/undoredo";

import { parseCinematic } from "../serialization/parse";
import { serializeCinematic } from "../serialization/serialize";

/**
 * The preview of a cinematic with the code of the game: the scene is played, as the Play button does (exported, its
 * scripts compiled and loaded in a scene of its own), and the cinematic is played in the played scene, where the scripts
 * played by its script tracks are the instances the game made. The edited scene is never touched by the game.
 */
export class CinematicEditorGamePreview {
	private _enabled: boolean = false;
	private _cinematic: ICinematic | null = null;

	/** Whether the graph refreshed the played scene every second before the preview started, while it plays (see `start`). */
	private _graphAutoRefresh: boolean | null = null;

	public constructor(private _editor: Editor) {}

	/**
	 * Gets wether or not the cinematic is previewed in the played scene: enabled, and the scene playing.
	 */
	public get active(): boolean {
		const play = this._editor.layout.preview.play;
		return this._enabled && !!play?.canPlayScene && !!play.scene && !play.scene.isDisposed;
	}

	/**
	 * Gets the reference to the played scene.
	 */
	public get scene(): Scene | null {
		return this._editor.layout.preview.play?.scene ?? null;
	}

	/**
	 * Plays the scene, if not playing yet, and previews the cinematic in it. Resolves with wether or not the scene plays.
	 */
	public async start(): Promise<boolean> {
		const play = this._editor.layout.preview.play;

		this._enabled = true;
		this._cinematic = null;

		if (!play.state.playing) {
			await play.play();
		}

		await waitUntil(() => play.canPlayScene || !play.state.playing);

		if (!play.canPlayScene) {
			this._enabled = false;
			return false;
		}

		// The cinematic is edited while the game plays: what is undone is the edition of the cinematic.
		setUndoRedoEnabled(true);

		// The graph lists the whole played scene again every second, on the main thread: with the bodies the game makes for a
		// cinematic - thousands of bones - that takes longer than the second, and the preview no longer plays. Back on stop.
		const graph = this._editor.layout.graph;
		if (this._graphAutoRefresh === null) {
			this._graphAutoRefresh = graph.state.autoRefreshPlayScene;
			graph.setState({ autoRefreshPlayScene: false });
		}

		return true;
	}

	/**
	 * Stops previewing the cinematic in the played scene and stops playing the scene.
	 */
	public stop(): void {
		this._enabled = false;
		this._cinematic = null;

		if (this._graphAutoRefresh !== null) {
			this._editor.layout.graph.setState({ autoRefreshPlayScene: this._graphAutoRefresh });
			this._graphAutoRefresh = null;
		}

		const play = this._editor.layout.preview.play;
		if (play.state.playing) {
			play.stop();
		}
	}

	/**
	 * Returns the cinematic as it plays in the played scene: parsed again from the edited one, its nodes, animation
	 * groups and sounds being found by id and name in the played scene. Kept until `resetCinematic` is called.
	 * @param cinematic defines the reference to the edited cinematic.
	 */
	public getCinematic(cinematic: ICinematic): ICinematic {
		return (this._cinematic ??= parseCinematic(serializeCinematic(cinematic), this.scene!));
	}

	/**
	 * Forgets the cinematic parsed in the played scene: it is parsed again, with the last edits, next time.
	 */
	public resetCinematic(): void {
		this._cinematic = null;
	}

	/**
	 * Returns the instance of the script, attached to the given node of the played scene, that the game made.
	 */
	public getScriptInstance: CinematicScriptInstanceGetter = (node, scriptKey): any => {
		const scripts = this._editor.layout.preview.play.compiledScriptExports?.scriptsDictionary?.get(node) as { key: string; instance: any }[] | undefined;
		return scripts?.find((script) => script.key === scriptKey)?.instance ?? null;
	};

	/**
	 * Makes the post-processes animated by the cinematic the ones of the played scene, as the Play button does.
	 */
	public setPostProcessReferences(): void {
		const exports = this._editor.layout.preview.play.compiledScriptExports;

		setDefaultRenderingPipelineRef(exports?.getDefaultRenderingPipeline?.() ?? null);
		setSSAO2RenderingPipelineRef(exports?.getSSAO2RenderingPipeline?.() ?? null);
		setSSRRenderingPipelineRef(exports?.getSSRRenderingPipeline?.() ?? null);
		setMotionBlurPostProcessRef(exports?.getMotionBlurPostProcess?.() ?? null);
		setVLSPostProcessRef(exports?.getVLSPostProcess?.() ?? null);
	}
}
