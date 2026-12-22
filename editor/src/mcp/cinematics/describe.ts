import {
	getCinematicFramesCount,
	getCinematicSequenceFramesCount,
	getCinematicSequenceStartFrame,
	ICinematic,
	ICinematicKeyEvent,
	ICinematicSequence,
	ICinematicTrack,
} from "babylonjs-editor-tools";

import { getProjectRelativePath } from "../../tools/assets/reload";

import { IOpenedCinematic } from "../../editor/layout/cinematic/open";

import { describeKeys, roundNumber } from "./keys";

/**
 * Number of frames per second of the timelines of the cinematics: animations are always generated at this rate.
 */
export const cinematicFramesPerSecond = 60;

function describeDuration(framesCount: number): any {
	return {
		durationFrames: roundNumber(framesCount),
		durationSeconds: roundNumber(framesCount / cinematicFramesPerSecond),
	};
}

function describeEvent(event: ICinematicKeyEvent): any {
	const data = event.data;
	const node = data?.type === "apply-impulse" ? data.mesh : data?.node;

	return {
		frame: roundNumber(event.frame),
		type: data?.type ?? null,
		eventName: data?.eventName,
		nodeId: node?.id,
		nodeName: node?.name,
		enabled: data?.value,
		force: data?.force?.asArray(),
		contactPoint: data?.contactPoint?.asArray(),
		radius: data?.radius,
	};
}

/**
 * Describes the given track: what it animates and, unless it is a summary, its keys, clips or events the way the tools take them.
 * @param sequence defines the reference to the sequence that contains the track.
 * @param track defines the reference to the track to describe.
 * @param summary defines wether or not to only count the elements of the track.
 */
export function describeTrack(sequence: ICinematicSequence, track: ICinematicTrack, summary: boolean): any {
	const index = sequence.tracks.indexOf(track);

	if (track.animationGroups) {
		const weightKeys = describeKeys(track.animationGroupWeight ?? []);

		return {
			index,
			type: "animation-group",
			animationGroup: track.animationGroup?.name ?? null,
			...(summary
				? { clipCount: track.animationGroups.length }
				: { clips: track.animationGroups.map(({ type: _, ...clip }) => clip), weightKeys: weightKeys.length ? weightKeys : undefined }),
		};
	}

	if (track.sounds) {
		const volumeKeys = describeKeys(track.soundVolume ?? []);

		return {
			index,
			type: "sound",
			nodeId: track.sound?.id ?? null,
			nodeName: track.sound?.name ?? null,
			...(summary
				? { clipCount: track.sounds.length }
				: {
						clips: track.sounds.map(({ frame, startFrame, endFrame }) => ({ frame, startFrame, endFrame })),
						volumeKeys: volumeKeys.length ? volumeKeys : undefined,
					}),
		};
	}

	if (track.keyFrameEvents) {
		return {
			index,
			type: "event",
			...(summary ? { eventCount: track.keyFrameEvents.length } : { events: track.keyFrameEvents.map((event) => describeEvent(event)) }),
		};
	}

	const keys = track.keyFrameAnimations || [];
	const postProcess = track.defaultRenderingPipeline ? "default" : track.volumetricLightScattering ? "vls" : undefined;

	return {
		index,
		type: "property",
		...(postProcess ? { postProcess } : { nodeId: track.node?.id ?? null, nodeName: track.node?.name ?? null }),
		property: track.propertyPath ?? null,
		...(summary ? { keyCount: keys.length } : { keys: describeKeys(keys) }),
	};
}

/**
 * Describes the given sequence without its tracks: its place in the cinematic and its duration.
 */
export function describeSequence(cinematic: ICinematic, sequence: ICinematicSequence): any {
	return {
		index: cinematic.sequences.indexOf(sequence),
		name: sequence.name,
		startFrame: roundNumber(getCinematicSequenceStartFrame(cinematic, sequence)),
		...describeDuration(getCinematicSequenceFramesCount(sequence)),
		trackCount: sequence.tracks.length,
	};
}

/**
 * Describes the given cinematic and its sequences, without their tracks.
 */
export function describeCinematic(cinematic: ICinematic, absolutePath: string): any {
	return {
		path: getProjectRelativePath(absolutePath),
		name: cinematic.name,
		outputFramesPerSecond: cinematic.outputFramesPerSecond,
		...describeDuration(getCinematicFramesCount(cinematic)),
		sequences: cinematic.sequences.map((sequence) => describeSequence(cinematic, sequence)),
	};
}

/**
 * Describes what the user sees in the Cinematic Editor: the sequence they edit, or null when the sequences are listed,
 * the frame of the tracker, relative to the start of this sequence, and the selected track.
 */
export function describeView(opened: IOpenedCinematic): any {
	const { sequence, currentTime, selectedTrack } = opened.cinematicEditor.state;
	const selectedTrackIndex = sequence && selectedTrack ? sequence.tracks.indexOf(selectedTrack) : -1;

	return {
		sequence: sequence?.name ?? null,
		frame: roundNumber(currentTime),
		selectedTrack: selectedTrackIndex === -1 ? null : selectedTrackIndex,
	};
}

/**
 * Describes the tracks of the file which are not in the opened cinematic, if any: saving it would lose them.
 */
export function describeMissingTracks(missingTracksCount: number): any {
	if (!missingTracksCount) {
		return {};
	}

	return {
		missingTrackCount: missingTracksCount,
		warning:
			`${missingTracksCount} track(s) of the file were not loaded, as the current scene doesn't contain what they animate. ` +
			"Saving the cinematic would remove them from the file: tell the user before changing it.",
	};
}
