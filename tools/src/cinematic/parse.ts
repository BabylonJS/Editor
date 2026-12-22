import { Scene } from "@babylonjs/core/scene";
import { Animation } from "@babylonjs/core/Animations/animation";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector2, Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";

import { getVLSPostProcess } from "../rendering/vls";
import { getDefaultRenderingPipeline } from "../rendering/default-pipeline";

import { SoundNode } from "../tools/sound";
import { getNodeById } from "../tools/scene";
import { getAnimationTypeForObject } from "../tools/animation";

import { getPropertyValue } from "./tools";
import { getCinematicSequences } from "./sequences";
import { ICinematic, ICinematicKey, ICinematicKeyCut, ICinematicTrack } from "./typings";

/**
 * Parses the given JSON data and returns a new cinematic object.
 * The tracks of the cinematics saved before sequences existed are moved to a single sequence.
 * @param data defines the JSON data of the cinematic to parse.
 * @param scene defines the reference to the scene used to retrieve cinematic's data.
 */
export function parseCinematic(data: ICinematic, scene: Scene): ICinematic {
	return {
		name: data.name,
		framesPerSecond: data.framesPerSecond,
		outputFramesPerSecond: data.outputFramesPerSecond,
		sequences: getCinematicSequences(data).map((sequence) => ({
			name: sequence.name,
			tracks: sequence.tracks.map((track) => parseCinematicTrack(track, scene)),
		})),
	};
}

function parseCinematicTrack(track: ICinematicTrack, scene: Scene): ICinematicTrack {
	let node: any = null;
	let animationType: number | null = null;

	if (track.node) {
		node = getNodeById(track.node, scene);
		if (!node) {
			node = scene.particleSystems?.find((ps) => ps.id === track.node) ?? null;
		}
	} else if (track.defaultRenderingPipeline) {
		node = getDefaultRenderingPipeline();
	} else if (track.volumetricLightScattering) {
		node = getVLSPostProcess();
	}

	if (track.propertyPath) {
		const value = getPropertyValue(node, track.propertyPath);
		animationType = getAnimationTypeForObject(value);
	}

	let sound: SoundNode | null = null;
	if (track.sound) {
		sound = getNodeById(track.sound, scene) as SoundNode;
	}

	return {
		node,
		sound,
		propertyPath: track.propertyPath,
		defaultRenderingPipeline: track.defaultRenderingPipeline,
		volumetricLightScattering: track.volumetricLightScattering,
		animationGroupWeight: track.animationGroupWeight,

		script: track.script,
		scriptClips: track.scriptClips,
		animationGroup: track.animationGroup ? scene.getAnimationGroupByName(track.animationGroup) : null,
		animationGroups: track.animationGroups,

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
						node: getNodeById(event.data.node, scene),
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

		keyFrameAnimations: node && animationType !== null && parseKeyFrameAnimations(track.keyFrameAnimations ?? [], animationType),
	} as ICinematicTrack;
}

/**
 * Parses the given value and returns the reference to the right value to be animated.
 * @param value defines the raw value to parse (ie. number or array for vectors).
 * @param type defines the type of the property animated.
 * @example [0, 0, 0] with type Animation.ANIMATIONTYPE_VECTOR3 will return a new Vector3(0, 0, 0) object.
 */
export function parseCinematicKeyValue(value: any, type: number): any {
	if (value === null) {
		return null;
	}

	if (value === undefined) {
		return undefined;
	}

	switch (type) {
		case Animation.ANIMATIONTYPE_FLOAT:
			return value;
		case Animation.ANIMATIONTYPE_VECTOR2:
			return Vector2.FromArray(value);
		case Animation.ANIMATIONTYPE_VECTOR3:
			return Vector3.FromArray(value);
		case Animation.ANIMATIONTYPE_QUATERNION:
			return Quaternion.FromArray(value);
		case Animation.ANIMATIONTYPE_COLOR3:
			return Color3.FromArray(value);
		case Animation.ANIMATIONTYPE_COLOR4:
			return Color4.FromArray(value);
		case Animation.ANIMATIONTYPE_MATRIX:
			return Matrix.FromArray(value);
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
