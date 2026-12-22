import { Animation, Color3, Color4, Matrix, Quaternion, Vector2, Vector3 } from "babylonjs";
import { ICinematic, ICinematicKey, ICinematicKeyCut, ICinematicTrack, isCinematicKey, getAnimationTypeForObject } from "babylonjs-editor-tools";

export function serializeCinematic(cinematic: ICinematic): ICinematic {
	return {
		name: cinematic.name,
		framesPerSecond: cinematic.framesPerSecond,
		outputFramesPerSecond: cinematic.outputFramesPerSecond,
		sequences: cinematic.sequences.map((sequence) => ({
			name: sequence.name,
			tracks: sequence.tracks.map((track) => serializeCinematicTrack(track)),
		})),
	};
}

export function serializeCinematicTrack(track: ICinematicTrack): ICinematicTrack {
	// The type is the one of the keys, not of the animated property: it may not be available, like a post-process the
	// active camera doesn't have, and the keys would be lost.
	const firstKey = track.keyFrameAnimations?.[0];
	const animationType = firstKey ? getAnimationTypeForObject(isCinematicKey(firstKey) ? firstKey.value : firstKey.key1.value) : null;

	return {
		node: track.node?.id,
		propertyPath: track.propertyPath,

		animationGroups: track.animationGroups,
		animationGroup: track.animationGroup?.name,
		animationGroupWeight: serializeKeyFrameAnimations(track.animationGroupWeight ?? [], Animation.ANIMATIONTYPE_FLOAT),

		defaultRenderingPipeline: track.defaultRenderingPipeline,
		volumetricLightScattering: track.volumetricLightScattering,

		sound: track.sound?.id,
		sounds: track.sounds,
		soundVolume: serializeKeyFrameAnimations(track.soundVolume ?? [], Animation.ANIMATIONTYPE_FLOAT),

		keyFrameEvents: track.keyFrameEvents?.map((event) => {
			const result = {
				...event,
			};

			switch (event.data?.type) {
				case "set-enabled":
					result.data = {
						type: "set-enabled",
						value: event.data.value,
						node: event.data.node?.id,
					};
					break;

				case "apply-impulse":
					result.data = {
						type: "apply-impulse",
						radius: event.data.radius,
						mesh: event.data.mesh?.id,
						force: event.data.force.asArray(),
						contactPoint: event.data.contactPoint.asArray(),
					};
					break;
			}

			return result;
		}),

		keyFrameAnimations: track.keyFrameAnimations ? serializeKeyFrameAnimations(track.keyFrameAnimations, animationType ?? Animation.ANIMATIONTYPE_FLOAT) : undefined,

		script: track.script,
		scriptClips: track.scriptClips?.map((clip) => ({
			type: "script",
			frame: clip.frame,
			duration: clip.duration,
			name: clip.name,
			data: clip.data ? JSON.parse(JSON.stringify(clip.data)) : undefined,
		})),
	};
}

export function serializeCinematicKeyValue(value: any, type: number) {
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
			return (value as Vector2).asArray();
		case Animation.ANIMATIONTYPE_VECTOR3:
			return (value as Vector3).asArray();
		case Animation.ANIMATIONTYPE_QUATERNION:
			return (value as Quaternion).asArray();
		case Animation.ANIMATIONTYPE_COLOR3:
			return (value as Color3).asArray();
		case Animation.ANIMATIONTYPE_COLOR4:
			return (value as Color4).asArray();
		case Animation.ANIMATIONTYPE_MATRIX:
			return (value as Matrix).asArray();
	}
}

export function serializeKeyFrameAnimations(keyFrameAnimations: (ICinematicKey | ICinematicKeyCut)[], animationType: number) {
	return keyFrameAnimations?.map((keyFrame) => {
		if (isCinematicKey(keyFrame)) {
			return {
				type: "key",
				frame: keyFrame.frame,
				value: serializeCinematicKeyValue(keyFrame.value, animationType),
				inTangent: serializeCinematicKeyValue(keyFrame.inTangent, animationType),
				outTangent: serializeCinematicKeyValue(keyFrame.outTangent, animationType),
				lockedTangent: keyFrame.lockedTangent,
			} as ICinematicKey;
		}

		return {
			type: "cut",
			key1: {
				frame: keyFrame.key1.frame,
				value: serializeCinematicKeyValue(keyFrame.key1.value, animationType),
				inTangent: serializeCinematicKeyValue(keyFrame.key1.inTangent, animationType),
				outTangent: serializeCinematicKeyValue(keyFrame.key1.outTangent, animationType),
			},
			key2: {
				frame: keyFrame.key2.frame,
				value: serializeCinematicKeyValue(keyFrame.key2.value, animationType),
				inTangent: serializeCinematicKeyValue(keyFrame.key2.inTangent, animationType),
				outTangent: serializeCinematicKeyValue(keyFrame.key2.outTangent, animationType),
			},
		} as ICinematicKeyCut;
	});
}
