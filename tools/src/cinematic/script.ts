import { Scene } from "@babylonjs/core/scene";
import { Observer } from "@babylonjs/core/Misc/observable";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Animation } from "@babylonjs/core/Animations/animation";

import { getNodeById } from "../tools/scene";
import { scriptsDictionary } from "../loading/script/apply";

import { Cinematic } from "./cinematic";
import { ICinematicScriptClip, ICinematicTrack } from "./typings";

/**
 * Defines the rate at which the frames of a cinematic are played: the animations of a generated cinematic run at 60 frames per second.
 */
export const cinematicFramesPerSecond = 60;

/**
 * Defines the types of the parameters a script can declare for the clips of its script tracks.
 */
export type CinematicScriptClipParameterType = "number" | "boolean" | "string" | "list" | "entity" | "vector3" | "color3";

/**
 * A parameter of the clips of a script track, as the script declares it: shown in the inspector of the Cinematic Editor
 * and given to the script with the value of each clip.
 */
export interface ICinematicScriptClipParameter {
	/**
	 * Defines the type of the parameter. An "entity" is a node of the scene, given to the script as the node.
	 */
	type: CinematicScriptClipParameterType;
	/**
	 * Defines the label of the parameter in the inspector. Defaults to its name.
	 */
	label?: string;
	/**
	 * Defines the description of the parameter, shown as a tooltip in the inspector.
	 */
	description?: string;
	/**
	 * Defines the default value of the parameter. Vectors and colors are given as arrays.
	 */
	value?: any;
	/**
	 * Defines the minimum value of a "number" parameter.
	 */
	min?: number;
	/**
	 * Defines the maximum value of a "number" parameter.
	 */
	max?: number;
	/**
	 * Defines the step of a "number" parameter.
	 */
	step?: number;
	/**
	 * Defines the values a "list" parameter can take.
	 */
	items?: string[];
}

/**
 * Defines what the clips of the script tracks playing a script are, declared by the script as a static member named
 * `cinematicClip` of its class.
 * @example
 * export default class HordeComponent implements ICinematicScript {
 * 	public static cinematicClip: ICinematicScriptClipDefinition = {
 * 		name: "Wave",
 * 		duration: 300,
 * 		parameters: {
 * 			count: { type: "number", value: 16, min: 1, step: 1 },
 * 			target: { type: "entity", label: "Walk Towards" },
 * 		},
 * 	};
 * }
 */
export interface ICinematicScriptClipDefinition {
	/**
	 * Defines the name of the clips created in the Cinematic Editor.
	 */
	name?: string;
	/**
	 * Defines the duration, in frames, of the clips created in the Cinematic Editor.
	 */
	duration?: number;
	/**
	 * Defines the parameters of the clips, by name.
	 */
	parameters?: Record<string, ICinematicScriptClipParameter>;
}

/**
 * A clip of a script track as the script receives it: its frames are frames of the whole cinematic, its sequences being
 * played one after the other, and its parameters have their values, the default ones included.
 */
export interface ICinematicScriptClipState {
	/**
	 * Defines the name of the clip.
	 */
	name: string;
	/**
	 * Defines the frame of the cinematic where the clip starts.
	 */
	frame: number;
	/**
	 * Defines the number of frames the clip lasts.
	 */
	duration: number;
	/**
	 * Defines the frame of the cinematic where the clip ends.
	 */
	endFrame: number;
	/**
	 * Defines the values of the parameters of the clip, by name: nodes for the "entity" parameters, `Vector3` and `Color3`
	 * for the "vector3" and "color3" ones.
	 */
	data: Record<string, any>;
	/**
	 * Defines the reference to the clip as saved in the cinematic.
	 */
	clip: ICinematicScriptClip;
}

/**
 * What a script played by a script track is given with each call.
 */
export interface ICinematicScriptContext {
	/**
	 * Defines the reference to the cinematic being played.
	 */
	cinematic: Cinematic;
	/**
	 * Defines the reference to the scene where the cinematic is played.
	 */
	scene: Scene;
	/**
	 * Defines the number of frames of the cinematic played in a second: a frame `f` is `f / framesPerSecond` seconds.
	 */
	framesPerSecond: number;
	/**
	 * Defines the clips of the track, sorted by frame.
	 */
	clips: ICinematicScriptClipState[];
}

/**
 * Implemented by the scripts played by the script tracks of a cinematic. The script of a track is the one attached to the
 * node of the track, and the same instance plays in the game and, in the Cinematic Editor, with the code of the game.
 *
 * The state of what the script does is to be worked out from the frame it is given, not from the frames it was given
 * before: the Cinematic Editor gives the frames in any order when the time of the cinematic is moved back and forth.
 */
export interface ICinematicScript {
	/**
	 * Called before the first frame of a cinematic that plays the script: the script takes over what the game does with what
	 * it plays (the inputs, the AI, the camera...).
	 */
	onCinematicEnter?(context: ICinematicScriptContext): void;
	/**
	 * Called on each frame of the cinematic, after its animations were applied, and when the time of the cinematic is moved.
	 * @param frame defines the frame of the whole cinematic, which need not be whole.
	 * @param context defines the cinematic being played and the clips of the track.
	 */
	onCinematicFrame?(frame: number, context: ICinematicScriptContext): void;
	/**
	 * Called when a cinematic that played the script ends or is stopped while playing: the script gives back to the game
	 * what it took over in `onCinematicEnter`.
	 */
	onCinematicExit?(context: ICinematicScriptContext): void;
}

/**
 * Defines the function that returns the instance of the script, attached to the given node, played by a script track.
 */
export type CinematicScriptInstanceGetter = (node: any, scriptKey: string) => any;

/**
 * Returns the instance of the script, attached to the given node when the scene was loaded, whose key is the given one.
 * @param node defines the reference to the node the script is attached to.
 * @param scriptKey defines the key of the script: its path in the "src" folder of the project.
 */
export function getCinematicScriptInstance(node: any, scriptKey: string): any {
	return scriptsDictionary.get(node)?.find((script) => script.key === scriptKey)?.instance ?? null;
}

/**
 * Returns the clips of the given context that the given frame is in.
 * @param context defines the context given to the script by the cinematic.
 * @param frame defines the frame of the cinematic.
 */
export function getActiveCinematicScriptClips(context: ICinematicScriptContext, frame: number): ICinematicScriptClipState[] {
	return context.clips.filter((clip) => frame >= clip.frame && frame <= clip.endFrame);
}

/**
 * The scripts in a cinematic: entered and not exited yet. A script stays entered while the Cinematic Editor makes the
 * animation group of the cinematic again, as it does each time the time of the cinematic is moved.
 */
const enteredScripts = new WeakSet<object>();

/**
 * Adds to the given cinematic what plays the script of the given track: each frame of the cinematic is given to the script.
 * @param cinematic defines the reference to the animation group of the cinematic being generated.
 * @param track defines the reference to the script track, with the frames of the whole cinematic.
 * @param scene defines the reference to the scene where the cinematic is played.
 * @param framesCount defines the number of frames of the whole cinematic.
 * @param getScriptInstance defines the function used to get the instance of the script of the track.
 */
export function addCinematicScriptTrack(
	cinematic: Cinematic,
	track: ICinematicTrack,
	scene: Scene,
	framesCount: number,
	getScriptInstance: CinematicScriptInstanceGetter = getCinematicScriptInstance
): void {
	if (!track.node || !track.script || !track.scriptClips?.length || framesCount <= 0) {
		return;
	}

	const script = getScriptInstance(track.node, track.script) as ICinematicScript | null;
	if (!script || (!script.onCinematicEnter && !script.onCinematicFrame && !script.onCinematicExit)) {
		return;
	}

	const definition = (script.constructor as any)?.cinematicClip as ICinematicScriptClipDefinition | undefined;

	const context: ICinematicScriptContext = {
		cinematic,
		scene,
		framesPerSecond: cinematicFramesPerSecond,
		clips: track.scriptClips.map((clip) => getCinematicScriptClipState(clip, definition, scene)).sort((a, b) => a.frame - b.frame),
	};

	let frame = 0;
	let playing = false;
	let afterAnimationsObserver: Observer<Scene> | null = null;

	const callScript = (method: "onCinematicEnter" | "onCinematicFrame" | "onCinematicExit") => {
		try {
			if (method === "onCinematicFrame") {
				script.onCinematicFrame?.(frame, context);
			} else {
				script[method]?.(context);
			}
		} catch (e) {
			// An exception escaping the render loop would stop the game (or the preview of the Cinematic Editor).
			console.error(`Failed to call "${method}" of the script "${track.script}" played by the cinematic "${cinematic.name}".`, e);
		}
	};

	const playFrame = () => {
		if (!enteredScripts.has(script)) {
			enteredScripts.add(script);
			callScript("onCinematicEnter");
		}

		callScript("onCinematicFrame");
	};

	// The frame of the cinematic, animated from the first frame of the cinematic to the last: what sets it is the animation
	// of the cinematic, while it plays and when its time is moved (goToFrame).
	const frameTarget = {
		get frame() {
			return frame;
		},
		set frame(value: number) {
			frame = value;

			// While the cinematic plays, the frame is given after all the animations of the frame were applied.
			if (!playing) {
				playFrame();
			}
		},
	};

	const frameAnimation = new Animation(`${track.script}-frames`, "frame", cinematicFramesPerSecond, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE, false);
	frameAnimation.setKeys([
		{ frame: 0, value: 0 },
		{ frame: framesCount, value: framesCount },
	]);

	cinematic.addTargetedAnimation(frameAnimation, frameTarget);

	const stopListeningFrames = () => {
		if (afterAnimationsObserver) {
			scene.onAfterAnimationsObservable.remove(afterAnimationsObserver);
			afterAnimationsObserver = null;
		}
	};

	cinematic.onAnimationGroupPlayObservable.add(() => {
		playing = true;

		stopListeningFrames();
		afterAnimationsObserver = scene.onAfterAnimationsObservable.add(() => playFrame());
	});

	cinematic.onAnimationGroupPauseObservable.add(() => {
		playing = false;

		stopListeningFrames();
		playFrame();
	});

	cinematic.onAnimationGroupEndObservable.add(() => {
		const wasPlaying = playing;
		playing = false;

		stopListeningFrames();

		// A paused cinematic that is disposed is stopped too: the Cinematic Editor does it each time the time is moved.
		if (wasPlaying && enteredScripts.has(script)) {
			playFrame();

			enteredScripts.delete(script);
			callScript("onCinematicExit");
		}
	});
}

/**
 * Returns the given clip as a script receives it: the values of its parameters with the default ones, nodes found in
 * the scene and vectors and colors parsed.
 * @param clip defines the reference to the clip, as saved in the cinematic.
 * @param definition defines the clips of the script, as declared by the script.
 * @param scene defines the reference to the scene where to find the nodes.
 */
export function getCinematicScriptClipState(clip: ICinematicScriptClip, definition: ICinematicScriptClipDefinition | undefined, scene: Scene): ICinematicScriptClipState {
	const data: Record<string, any> = { ...clip.data };
	const parameters = definition?.parameters ?? {};

	Object.keys(parameters).forEach((key) => {
		data[key] = parseCinematicScriptClipValue(parameters[key], clip.data?.[key] ?? parameters[key].value, scene);
	});

	return {
		clip,
		data,
		frame: clip.frame,
		duration: clip.duration,
		endFrame: clip.frame + clip.duration,
		name: clip.name ?? definition?.name ?? "",
	};
}

function parseCinematicScriptClipValue(parameter: ICinematicScriptClipParameter, value: any, scene: Scene): any {
	switch (parameter.type) {
		case "entity":
			return value ? (getNodeById(value, scene) ?? null) : null;
		case "vector3":
			return Array.isArray(value) ? Vector3.FromArray(value) : Vector3.Zero();
		case "color3":
			return Array.isArray(value) ? Color3.FromArray(value) : Color3.White();
		default:
			return value ?? null;
	}
}
