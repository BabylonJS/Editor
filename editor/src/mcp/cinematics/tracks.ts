import { Animation, AnimationGroup, Node, Scene } from "babylonjs";
import { ICinematicAnimationGroup, ICinematicKeyEvent, ICinematicSequence, ICinematicSound, ICinematicTrack } from "babylonjs-editor-tools";

import { registerUndoRedo } from "../../tools/undoredo";
import { isSoundNode } from "../../tools/guards/sound";
import { isClusteredLight } from "../../tools/light/cluster";
import { getProjectRelativePath } from "../../tools/assets/reload";
import { isAbstractMesh, isLight } from "../../tools/guards/nodes";

import { getVLSPostProcess } from "../../editor/rendering/vls";
import { getDefaultRenderingPipeline } from "../../editor/rendering/default-pipeline";

import { CinematicEditor } from "../../editor/layout/cinematic/editor";
import { getAllAnimatableProperties } from "../../editor/layout/animation/tools/properties";

import { IMCPActionOptions } from "../action";
import { resolveEditableGraphObject, toVector3 } from "../tools/resolve";

import { describeSequence, describeTrack } from "./describe";
import { getCinematicAnimationType, mergeKeys, mergeTrackElements, parseFrame } from "./keys";
import { resolveCinematic, resolveSequence, showSequence, waitForState } from "./tools";

/**
 * Maximum number of names listed in the errors that tell what is available.
 */
const maxListedNames = 80;

function listNames(names: string[]): string {
	return names.length > maxListedNames ? `${names.slice(0, maxListedNames).join(", ")}, ...` : names.join(", ") || "none";
}

/**
 * Stops inspecting the key the user selected in the given track: it may not exist anymore.
 */
function closeInspector(cinematicEditor: CinematicEditor, track: ICinematicTrack): void {
	if (cinematicEditor.inspector.state.editedTrack === track) {
		cinematicEditor.inspector.setEditedObject(null, null);
	}
}

/**
 * Sets the given values on a track as a single undo/redo step, and selects it in the Cinematic Editor. A new track is
 * added to the sequence, at the given index or at the end by default.
 * @returns the summary of the track and of its sequence.
 */
async function setTrack(
	cinematicEditor: CinematicEditor,
	sequence: ICinematicSequence,
	track: ICinematicTrack,
	values: Partial<ICinematicTrack>,
	index: number = sequence.tracks.length
): Promise<any> {
	const tracks = sequence.tracks;
	const isNewTrack = !tracks.includes(track);
	const oldValues = Object.fromEntries(Object.keys(values).map((key) => [key, track[key]]));

	registerUndoRedo({
		executeRedo: true,
		undo: () => {
			Object.assign(track, oldValues);
			if (isNewTrack) {
				tracks.splice(tracks.indexOf(track), 1);
			}
		},
		redo: () => {
			Object.assign(track, values);
			if (isNewTrack) {
				tracks.splice(index, 0, track);
			}
		},
		// Draws the keys again, as they are new ones. The Cinematic Editor may be closed when the user undoes the change.
		action: () => cinematicEditor.timelines?.sortAnimationsKeys(),
	});

	closeInspector(cinematicEditor, track);

	cinematicEditor.setState({ selectedTrack: track });
	cinematicEditor.forceUpdate();

	await waitForState(cinematicEditor);

	return {
		path: getProjectRelativePath(cinematicEditor.props.absolutePath),
		sequence: describeSequence(cinematicEditor.cinematic, sequence),
		track: describeTrack(sequence, track, true),
	};
}

/**
 * Resolves a node a cinematic can refer to. Cinematics find the objects by id among the nodes and the particle systems of
 * the scene when they are opened: the tracks of the other ones would be lost.
 */
function resolveCinematicObject(scene: Scene, data: any, options: IMCPActionOptions): any {
	const object = resolveEditableGraphObject({ scene, nodeId: data.nodeId, nodeName: data.nodeName }) as any;

	if (isLight(object) && isClusteredLight(object, options.editor)) {
		throw new Error(
			`"${object.name}" is in the ClusteredLightContainer, whose lights can't be animated by a cinematic: take it out with \`remove_light_from_clustered_container\` first.`
		);
	}

	const foundObject = scene.getNodeById(object.id) ?? scene.particleSystems.find((particleSystem) => particleSystem.id === object.id);
	if (foundObject !== object) {
		throw new Error(`"${object.name}" (${object.getClassName()}) can't be animated by a cinematic: only nodes and particle systems can.`);
	}

	return object;
}

/**
 * Resolves what a property track animates: a node, a particle system or a post-process of the active camera.
 */
function resolveTrackTarget(scene: Scene, data: any, options: IMCPActionOptions): { name: string; track: ICinematicTrack } {
	if (!data.postProcess) {
		const node = resolveCinematicObject(scene, data, options);
		return { name: node.name, track: { node } };
	}

	const node = data.postProcess === "vls" ? getVLSPostProcess() : data.postProcess === "default" ? getDefaultRenderingPipeline() : null;
	if (!node) {
		throw new Error(
			`The active camera ("${scene.activeCamera?.name}") has no "${data.postProcess}" post-process ("default" and "vls" can be animated): ` +
				"call `set_active_camera` with the camera of the cinematic, then enable its post-process with `set_camera_post_process`."
		);
	}

	return {
		name: `${data.postProcess} post-process`,
		track: data.postProcess === "vls" ? { node, volumetricLightScattering: true } : { node, defaultRenderingPipeline: true },
	};
}

/**
 * Returns the type of the animation of the given property, checking that a cinematic can animate it.
 */
function getPropertyAnimationType(object: any, name: string, property: unknown): number {
	if (typeof property !== "string" || !property) {
		throw new Error('The `property` to animate is required, like "position" or "material.albedoColor".');
	}

	if (object.rotationQuaternion && /^rotation(\.|$)/.test(property)) {
		throw new Error(`"${name}" is rotated by its quaternion: animate "rotationQuaternion" instead of "${property}". Its keys also take Euler angles [x, y, z] in radians.`);
	}

	const path: string[] = [];
	let parent: any = null;
	let value: any = object;

	for (const key of property.split(".")) {
		if ((value ?? null) === null) {
			break;
		}

		parent = value;
		value = value[key];
		path.push(key);
	}

	const type = path.length === property.split(".").length ? getCinematicAnimationType(value) : null;
	if (type === null) {
		const parentPath = path.slice(0, -1).map((key) => `${key}.`);
		const properties = typeof parent === "object" ? getAllAnimatableProperties(parent, 0).map((key) => `${parentPath.join("")}${key}`) : [];

		throw new Error(
			`Can't animate "${property}" of "${name}": ${(value ?? null) === null ? "it has no such property" : "its value isn't a number, a vector or a color"}. ` +
				`Properties that can be animated: ${listNames(Array.from(new Set(properties)))}.`
		);
	}

	return type;
}

/**
 * Sets the keys of the track that animates a property of a node, a particle system or a post-process, adding the track
 * when the sequence doesn't animate this property yet.
 */
export async function setCinematicPropertyTrack(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { cinematicEditor } = await resolveCinematic(data, options);
	const sequence = resolveSequence(cinematicEditor.cinematic, data.sequence);

	const target = resolveTrackTarget(scene, data, options);
	const type = getPropertyAnimationType(target.track.node, target.name, data.property);

	await showSequence(cinematicEditor, sequence);

	// Post-processes are created again each time the active camera changes: they can't be compared.
	const isSameTarget = (track: ICinematicTrack): boolean => {
		switch (data.postProcess) {
			case "default":
				return !!track.defaultRenderingPipeline;
			case "vls":
				return !!track.volumetricLightScattering;
			default:
				return track.node === target.track.node;
		}
	};

	const tracks = sequence.tracks;
	const track = tracks.find((t) => t.propertyPath === data.property && isSameTarget(t));

	const keyFrameAnimations = mergeKeys(track?.keyFrameAnimations || [], data.keys, type, data);
	if (!keyFrameAnimations.length) {
		throw new Error("A property track needs at least one key: give its `keys`, or remove the track with `delete_cinematic_track`.");
	}

	// Cameras turn to their target from where they are: they must be moved first.
	const targetTrackIndex = /^position(\.|$)/.test(data.property) ? tracks.findIndex((t) => t.propertyPath === "target" && isSameTarget(t)) : -1;

	return setTrack(
		cinematicEditor,
		sequence,
		track ?? { ...target.track, propertyPath: data.property },
		{ keyFrameAnimations },
		targetTrackIndex === -1 ? tracks.length : targetTrackIndex
	);
}

/**
 * Returns the keys of the weight of an animation group or of the volume of a sound. The editor needs at least two of them,
 * otherwise the value is always 1.
 */
function parseFactorKeys(entries: any[], name: string): ICinematicTrack["animationGroupWeight"] {
	if (entries.length === 1) {
		throw new Error(`\`${name}\` needs at least two keys. Give none to always use 1.`);
	}

	return mergeKeys([], entries, Animation.ANIMATIONTYPE_FLOAT);
}

function parseAnimationGroupClip(clip: any, animationGroup: AnimationGroup): ICinematicAnimationGroup {
	const { from, to, name } = animationGroup;

	const speed = clip.speed ?? 1;
	if (!speed) {
		throw new Error("The `speed` of a clip can't be 0.");
	}

	const startFrame = Math.min(Math.max(clip.startFrame ?? from, from), to);
	const endFrame = Math.min(Math.max(clip.endFrame ?? to, from), to);
	if (endFrame <= startFrame) {
		throw new Error(`Invalid clip at frame ${clip.frame}: \`startFrame\` must be before \`endFrame\`, in the frames of "${name}" (from ${from} to ${to}).`);
	}

	return {
		type: "group",
		frame: parseFrame(clip.frame),
		speed,
		startFrame,
		endFrame,
		...(clip.repeatCount ? { repeatCount: clip.repeatCount } : {}),
	};
}

/**
 * Sets when a sequence plays an animation group, like the clips of a character, adding the track when the sequence doesn't play it yet.
 */
export async function setCinematicAnimationGroupTrack(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { cinematicEditor } = await resolveCinematic(data, options);
	const sequence = resolveSequence(cinematicEditor.cinematic, data.sequence);

	const animationGroup = scene.getAnimationGroupByName(data.animationGroup);
	if (!animationGroup) {
		throw new Error(`Animation group not found: ${data.animationGroup}. Available: ${listNames(scene.animationGroups.map((group) => group.name))}.`);
	}

	await showSequence(cinematicEditor, sequence);

	const track = sequence.tracks.find((t) => t.animationGroups && t.animationGroup === animationGroup);
	const clips = data.clips?.map((clip: any) => parseAnimationGroupClip(clip, animationGroup)) ?? null;

	const values: Partial<ICinematicTrack> = {
		animationGroups: mergeTrackElements<ICinematicAnimationGroup>(track?.animationGroups ?? [], clips, (clip) => clip.frame, data),
	};

	if (data.weightKeys) {
		values.animationGroupWeight = parseFactorKeys(data.weightKeys, "weightKeys");
	}

	return setTrack(cinematicEditor, sequence, track ?? { animationGroup }, values);
}

/**
 * Sets when a sequence plays a sound of the scene, adding the track when the sequence doesn't play it yet.
 */
export async function setCinematicSoundTrack(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { cinematicEditor } = await resolveCinematic(data, options);

	const cinematic = cinematicEditor.cinematic;
	const sequence = resolveSequence(cinematic, data.sequence);

	const sound = resolveCinematicObject(scene, data, options);
	if (!isSoundNode(sound)) {
		throw new Error(`"${sound.name}" is not a sound: create one with \`create_sound\` first.`);
	}

	const duration = sound.sound?.buffer?.duration;
	if (!duration) {
		throw new Error(`"${sound.name}" is not loaded yet, or its file can't be loaded.`);
	}

	await showSequence(cinematicEditor, sequence);

	const track = sequence.tracks.find((t) => t.sounds && t.sound === sound);
	const maxFrame = duration * cinematic.framesPerSecond;

	const clips: ICinematicSound[] | null =
		data.clips?.map((clip: any) => {
			const startFrame = Math.max(clip.startFrame ?? 0, 0);
			const endFrame = Math.min(clip.endFrame ?? maxFrame, maxFrame);
			if (endFrame <= startFrame) {
				throw new Error(`Invalid clip at frame ${clip.frame}: \`startFrame\` must be before \`endFrame\`, and "${sound.name}" lasts ${Math.floor(maxFrame)} frames.`);
			}

			return { type: "sound", frame: parseFrame(clip.frame), startFrame, endFrame };
		}) ?? null;

	const values: Partial<ICinematicTrack> = {
		sounds: mergeTrackElements<ICinematicSound>(track?.sounds ?? [], clips, (clip) => clip.frame, data),
	};

	if (data.volumeKeys) {
		values.soundVolume = parseFactorKeys(data.volumeKeys, "volumeKeys");
	}

	return setTrack(cinematicEditor, sequence, track ?? { sound }, values);
}

function parseEvent(scene: Scene, event: any, options: IMCPActionOptions): ICinematicKeyEvent {
	const frame = parseFrame(event.frame);
	const node = event.nodeId || event.nodeName ? resolveCinematicObject(scene, event, options) : null;

	switch (event.type) {
		case "event":
			if (!event.eventName) {
				throw new Error(`The event at frame ${frame} needs an \`eventName\`: the one the scripts listen to with \`cinematic.onEvent(eventName, callback)\`.`);
			}

			return { type: "event", frame, data: { type: "event", eventName: event.eventName } };

		case "set-enabled":
			if (!(node instanceof Node) || typeof event.enabled !== "boolean") {
				throw new Error(`The "set-enabled" event at frame ${frame} needs the node to show or hide, and \`enabled\` (true or false).`);
			}

			return { type: "event", frame, data: { type: "set-enabled", node, value: event.enabled } };

		case "apply-impulse":
			if ((node && !isAbstractMesh(node)) || !event.force || !event.contactPoint) {
				throw new Error(`The "apply-impulse" event at frame ${frame} needs a \`force\` and a \`contactPoint\`, and only applies to meshes.`);
			}

			return {
				type: "event",
				frame,
				data: { type: "apply-impulse", mesh: node, radius: event.radius ?? 0, force: toVector3(event.force), contactPoint: toVector3(event.contactPoint) },
			};

		default:
			throw new Error(`Unknown type of event: ${event.type}. Use "event", "set-enabled" or "apply-impulse".`);
	}
}

/**
 * Sets the events raised by a sequence, adding the track of events when the sequence doesn't have one yet.
 */
export async function setCinematicEventTrack(scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { cinematicEditor } = await resolveCinematic(data, options);
	const sequence = resolveSequence(cinematicEditor.cinematic, data.sequence);

	await showSequence(cinematicEditor, sequence);

	const track = sequence.tracks.find((t) => t.keyFrameEvents);
	const events = data.events?.map((event: any) => parseEvent(scene, event, options)) ?? null;

	return setTrack(cinematicEditor, sequence, track ?? {}, {
		keyFrameEvents: mergeTrackElements<ICinematicKeyEvent>(track?.keyFrameEvents ?? [], events, (event) => event.frame, data),
	});
}

/**
 * Removes a track from a sequence.
 */
export async function deleteCinematicTrack(_scene: Scene, data: any, options: IMCPActionOptions): Promise<any> {
	const { cinematicEditor } = await resolveCinematic(data, options);
	const sequence = resolveSequence(cinematicEditor.cinematic, data.sequence);

	const track = sequence.tracks[data.track];
	if (!track) {
		throw new Error(`Track not found: ${data.track}. "${sequence.name}" has ${sequence.tracks.length} track(s), list them with \`get_cinematic\`.`);
	}

	await showSequence(cinematicEditor, sequence);

	closeInspector(cinematicEditor, track);
	cinematicEditor.tracks.removeTrack(track);

	return {
		deleted: true,
		path: getProjectRelativePath(cinematicEditor.props.absolutePath),
		sequence: describeSequence(cinematicEditor.cinematic, sequence),
		tracks: sequence.tracks.map((t) => describeTrack(sequence, t, true)),
	};
}
