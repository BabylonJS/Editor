import { Scene, Vector3, Animation } from "babylonjs";
import {
	ICinematic,
	ICinematicKey,
	ICinematicKeyCut,
	ICinematicTrack,
	parseCinematicKeyValue,
	getAnimationTypeForObject,
	getCinematicSequences,
	isCinematicKeyCut,
} from "babylonjs-editor-tools";

import { getInspectorPropertyValue } from "../../../../tools/property";

import { getVLSPostProcess } from "../../../rendering/vls";
import { getDefaultRenderingPipeline } from "../../../rendering/default-pipeline";

import { SoundNode } from "../../../nodes/sound";

/**
 * Parses the given cinematic data. The tracks of the cinematics saved before sequences existed are moved to a single sequence.
 */
export function parseCinematic(data: ICinematic, scene: Scene) {
	return {
		name: data.name,
		framesPerSecond: data.framesPerSecond,
		sequences: getCinematicSequences(data).map((sequence) => ({
			name: sequence.name,
			tracks: sequence.tracks.map((track) => parseCinematicTrack(track, scene)).filter((track) => track !== null),
		})),
		outputFramesPerSecond: data.outputFramesPerSecond,
	} as ICinematic;
}

export function parseCinematicTrack(track: ICinematicTrack, scene: Scene) {
	let node: any = null;
	let animationType: number | null = null;

	if (track.node) {
		node = scene.getNodeById(track.node);
		if (!node) {
			node = scene.particleSystems?.find((ps) => ps.id === track.node) ?? null;
		}
	} else if (track.defaultRenderingPipeline) {
		node = getDefaultRenderingPipeline();
	} else if (track.volumetricLightScattering) {
		node = getVLSPostProcess();
	}

	if (track.propertyPath) {
		const isPostProcess = track.defaultRenderingPipeline || track.volumetricLightScattering;
		if (!node && !isPostProcess) {
			return null;
		}

		// The active camera may not have the animated post-process. Its track is kept anyway, with the type of its saved
		// keys: otherwise, it would be lost when the cinematic is saved.
		const value = isPostProcess ? null : getInspectorPropertyValue(node, track.propertyPath);
		animationType = getAnimationTypeForObject(value) ?? getSavedAnimationType(track);

		if (animationType === null) {
			return null;
		}
	}

	let sound: SoundNode | null = null;
	if (track.sound) {
		sound = scene.getNodeById(track.sound) as SoundNode;
	}

	return {
		node,
		sound,
		propertyPath: track.propertyPath,
		defaultRenderingPipeline: track.defaultRenderingPipeline,
		volumetricLightScattering: track.volumetricLightScattering,

		animationGroup: track.animationGroup ? scene.getAnimationGroupByName(track.animationGroup) : null,
		animationGroups: track.animationGroups,
		animationGroupWeight: parseKeyFrameAnimations(track.animationGroupWeight ?? [], Animation.ANIMATIONTYPE_FLOAT),

		sounds: track.sounds,
		soundVolume: parseKeyFrameAnimations(track.soundVolume ?? [], Animation.ANIMATIONTYPE_FLOAT),

		keyFrameEvents: track.keyFrameEvents?.map((event) => {
			const result = {
				...event,
			};

			switch (event.data?.type) {
				case "set-enabled":
					result.data = {
						type: "set-enabled",
						value: event.data.value,
						node: scene.getNodeById(event.data.node),
					};
					break;

				case "apply-impulse":
					result.data = {
						type: "apply-impulse",
						radius: event.data.radius,
						mesh: scene.getMeshById(event.data.mesh),
						force: Vector3.FromArray(event.data.force),
						contactPoint: Vector3.FromArray(event.data.contactPoint),
					};
					break;
			}

			return result;
		}),

		script: track.script,
		scriptClips: track.scriptClips,

		// A track whose animated property isn't chosen yet has no keys. A script track has a node and no property.
		keyFrameAnimations: animationType !== null ? parseKeyFrameAnimations(track.keyFrameAnimations ?? [], animationType) : node && !track.scriptClips ? [] : null,
	};
}

/**
 * Returns the type of the animation of the given track from its saved keys, or null if it has none. Colors of 3 components
 * are saved like vectors: they are read as vectors, and saved back the same way.
 */
function getSavedAnimationType(track: ICinematicTrack): number | null {
	const key = track.keyFrameAnimations?.[0];
	if (!key) {
		return null;
	}

	const value = isCinematicKeyCut(key) ? key.key1.value : key.value;

	switch (Array.isArray(value) ? value.length : 1) {
		case 1:
			return Animation.ANIMATIONTYPE_FLOAT;
		case 2:
			return Animation.ANIMATIONTYPE_VECTOR2;
		case 3:
			return Animation.ANIMATIONTYPE_VECTOR3;
		case 4:
			return Animation.ANIMATIONTYPE_COLOR4;
		default:
			return null;
	}
}

export function parseKeyFrameAnimations(keyFrameAnimations: (ICinematicKey | ICinematicKeyCut)[], animationType: number) {
	return keyFrameAnimations?.map((keyFrame) => {
		const animationKey = keyFrame.type === "key" ? (keyFrame as ICinematicKey) : null;
		if (animationKey) {
			return {
				...animationKey,
				value: parseCinematicKeyValue(animationKey.value, animationType),
				inTangent: parseCinematicKeyValue(animationKey.inTangent, animationType),
				outTangent: parseCinematicKeyValue(animationKey.outTangent, animationType),
			} as ICinematicKey;
		}

		const animationKeyCut = keyFrame.type === "cut" ? (keyFrame as ICinematicKeyCut) : null;
		if (animationKeyCut) {
			return {
				...animationKeyCut,
				key1: {
					...animationKeyCut.key1,
					value: parseCinematicKeyValue(animationKeyCut.key1.value, animationType),
					inTangent: parseCinematicKeyValue(animationKeyCut.key1.inTangent, animationType),
					outTangent: parseCinematicKeyValue(animationKeyCut.key1.outTangent, animationType),
				} as ICinematicKey,
				key2: {
					...animationKeyCut.key2,
					value: parseCinematicKeyValue(animationKeyCut.key2.value, animationType),
					inTangent: parseCinematicKeyValue(animationKeyCut.key2.inTangent, animationType),
					outTangent: parseCinematicKeyValue(animationKeyCut.key2.outTangent, animationType),
				},
			} as ICinematicKeyCut;
		}

		throw new Error(`Unknown key frame type: ${keyFrame.type}`);
	});
}
