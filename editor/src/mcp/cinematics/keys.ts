import { Animation, IAnimationKey, Quaternion } from "babylonjs";
import { getAnimationTypeForObject, isCinematicKeyCut, parseCinematicKeyValue } from "babylonjs-editor-tools";

import { applyKeyTangentMode, CinematicCurveKey, CinematicCurveTangentMode, getCurveKeyFrame } from "../../editor/layout/cinematic/curves/tools/keys";

/**
 * Defines the number of components of the values that can be animated, by type of animation.
 */
const componentsCounts: Record<number, number> = {
	[Animation.ANIMATIONTYPE_FLOAT]: 1,
	[Animation.ANIMATIONTYPE_VECTOR2]: 2,
	[Animation.ANIMATIONTYPE_VECTOR3]: 3,
	[Animation.ANIMATIONTYPE_COLOR3]: 3,
	[Animation.ANIMATIONTYPE_COLOR4]: 4,
	[Animation.ANIMATIONTYPE_QUATERNION]: 4,
};

const tangentModes: CinematicCurveTangentMode[] = ["auto", "flat", "linear"];

/**
 * Returns the type of the animation of the given value, or null if it can't be animated by a cinematic.
 */
export function getCinematicAnimationType(value: unknown): number | null {
	const type = getAnimationTypeForObject(value);
	return type !== null && componentsCounts[type] ? type : null;
}

/**
 * Returns the given number without the noise of the computations, so it is short to read.
 */
export function roundNumber(value: number): number {
	return Math.abs(value) < 1e-9 ? 0 : Number(value.toPrecision(6));
}

/**
 * Returns the given frame of a track, checking it is valid.
 */
export function parseFrame(frame: unknown): number {
	if (typeof frame !== "number" || !Number.isFinite(frame) || frame < 0) {
		throw new Error(`Invalid frame: ${JSON.stringify(frame)}. Frames are positive numbers, relative to the start of the sequence (60 per second).`);
	}

	return frame;
}

/**
 * Returns wether or not the given frames are the same one: the frames of the keys placed by hand can have decimals, that
 * are rounded when they are described.
 */
function isSameFrame(a: number, b: number): boolean {
	return Math.abs(a - b) < 0.005;
}

/**
 * Returns the elements (keys, clips or events) of a track once the given ones are set: they replace all the current
 * ones or, with "merge", the ones at the same frames only. "removeFrames" removes current elements.
 */
export function mergeTrackElements<T>(current: T[], elements: T[] | null, getFrame: (element: T) => number, data: any): T[] {
	const removeFrames: number[] = data.removeFrames ?? [];

	removeFrames.forEach((frame) => {
		if (!current.some((element) => isSameFrame(getFrame(element), frame))) {
			throw new Error(`Nothing to remove at frame ${frame}. Frames of the track: ${current.map((element) => roundFrame(getFrame(element))).join(", ") || "none"}.`);
		}
	});

	const replacedFrames = [...removeFrames, ...(elements ?? []).map((element) => getFrame(element))];
	const keptElements = data.merge || !elements ? current.filter((element) => !replacedFrames.some((frame) => isSameFrame(getFrame(element), frame))) : [];

	return [...keptElements, ...(elements ?? [])].sort((a, b) => getFrame(a) - getFrame(b));
}

/**
 * Returns the keys of a track once the keys given to a tool are set, see `mergeTrackElements`. Two given keys at the same
 * frame make a cut. The current keys are never modified, so they can be put back.
 * @param current defines the current keys of the track.
 * @param entries defines the keys given to the tool.
 * @param type defines the type of the animation of the track.
 * @param data defines the arguments of the tool.
 */
export function mergeKeys(current: CinematicCurveKey[], entries: any[] | undefined, type: number, data: any = {}): CinematicCurveKey[] {
	const keys: CinematicCurveKey[] = [];
	const modes = new Map<CinematicCurveKey, CinematicCurveTangentMode>();

	entries?.forEach((entry) => {
		const key = parseKey(entry, type);
		const first = keys.find((other) => isSameFrame(getCurveKeyFrame(other), key.frame));

		let mode = parseTangentMode(entry.tangent, type);
		let result: CinematicCurveKey = { ...key, type: "key" };

		if (first) {
			if (isCinematicKeyCut(first)) {
				throw new Error(`Too many keys at frame ${key.frame}: two keys at the same frame make a cut, from the value of the first one to the value of the second one.`);
			}

			const { type: _, ...key1 } = first;
			result = { type: "cut", key1, key2: { ...key, frame: first.frame } };

			// The tangent of a cut is the one of both of its keys.
			mode ??= modes.get(first) ?? null;
			modes.delete(first);
		}

		keys.splice(first ? keys.indexOf(first) : keys.length, 1, result);

		if (mode) {
			modes.set(result, mode);
		}
	});

	// A key that only gets a new value stays as smooth as it was.
	if (data.merge) {
		keys.filter((key) => !modes.has(key)).forEach((key) => {
			const previous = current.find((other) => isSameFrame(getCurveKeyFrame(other), getCurveKeyFrame(key)));

			if (previous && isCinematicKeyCut(previous) && isCinematicKeyCut(key)) {
				inheritTangents(key.key1, previous.key1);
				inheritTangents(key.key2, previous.key2);
			} else if (previous && !isCinematicKeyCut(previous) && !isCinematicKeyCut(key)) {
				inheritTangents(key, previous);
			}
		});
	}

	const result = mergeTrackElements(
		current.map((key) => cloneKey(key)),
		entries ? keys : null,
		(key) => getCurveKeyFrame(key),
		data
	);

	// The smooth keys follow the straight segments around them: these ones must already be straight.
	const sortedModes = Array.from(modes).sort(([, a], [, b]) => Number(b === "linear") - Number(a === "linear"));
	sortedModes.forEach(([key, mode]) => applyKeyTangentMode(result, result.indexOf(key), mode));

	return result;
}

/**
 * Returns the given preset of the tangents of a key, if any. The tangents of the quaternions can't be computed: they are
 * always interpolated at a constant speed.
 */
function parseTangentMode(tangent: any, type: number): CinematicCurveTangentMode | null {
	if ((tangent ?? null) === null || type === Animation.ANIMATIONTYPE_QUATERNION) {
		return null;
	}

	if (!tangentModes.includes(tangent)) {
		throw new Error(`Unknown tangent: ${JSON.stringify(tangent)}. Use ${tangentModes.map((mode) => `"${mode}"`).join(", ")}.`);
	}

	return tangent;
}

function parseKey(entry: any, type: number): IAnimationKey {
	const key: IAnimationKey = {
		frame: parseFrame(entry?.frame),
		value: parseValue(entry.value, type, "value", entry.frame),
	};

	if (type !== Animation.ANIMATIONTYPE_QUATERNION) {
		(["inTangent", "outTangent"] as const).forEach((property) => {
			if ((entry[property] ?? null) !== null) {
				key[property] = parseValue(entry[property], type, property, entry.frame);
			}
		});
	}

	return key;
}

/**
 * Converts the given JSON value of a key to the type of the animated property.
 */
function parseValue(value: any, type: number, name: string, frame: number): any {
	const componentsCount = componentsCounts[type];
	const components: unknown[] = Array.isArray(value) ? value : [value];

	const isQuaternionAsAngles = type === Animation.ANIMATIONTYPE_QUATERNION && components.length === 3;
	const isArrayExpected = componentsCount > 1;

	if (
		Array.isArray(value) !== isArrayExpected ||
		(components.length !== componentsCount && !isQuaternionAsAngles) ||
		components.some((component) => typeof component !== "number" || !Number.isFinite(component))
	) {
		const expected = isArrayExpected ? `an array of ${componentsCount} numbers` : "a number";
		const orAngles = type === Animation.ANIMATIONTYPE_QUATERNION ? ", or Euler angles [x, y, z] in radians" : "";

		throw new Error(`Invalid ${name} at frame ${frame}: ${JSON.stringify(value)}. This property needs ${expected}${orAngles}.`);
	}

	if (isQuaternionAsAngles) {
		return Quaternion.FromEulerAngles(value[0], value[1], value[2]);
	}

	return parseCinematicKeyValue(value, type);
}

function cloneValue(value: any): any {
	return value?.clone?.() ?? value;
}

function cloneAnimationKey<T extends IAnimationKey>(key: T): T {
	const clone = { ...key, value: cloneValue(key.value) };
	inheritTangents(clone, key);

	return clone;
}

function cloneKey(key: CinematicCurveKey): CinematicCurveKey {
	return isCinematicKeyCut(key) ? { type: "cut", key1: cloneAnimationKey(key.key1), key2: cloneAnimationKey(key.key2) } : cloneAnimationKey(key);
}

/**
 * Gives to the given key a copy of the tangents of the previous one. The tangents it was given are kept.
 */
function inheritTangents(key: IAnimationKey, previous: IAnimationKey): void {
	(["inTangent", "outTangent", "lockedTangent"] as const).forEach((property) => {
		if (previous[property] !== undefined && (key[property] === undefined || key[property] === previous[property])) {
			key[property] = cloneValue(previous[property]);
		}
	});
}

function roundFrame(frame: number): number {
	return Math.round(frame * 1000) / 1000;
}

function describeValue(value: any): any {
	if ((value ?? null) === null) {
		return undefined;
	}

	return typeof value === "number" ? roundNumber(value) : value.asArray().map((component: number) => roundNumber(component));
}

function describeAnimationKey(key: IAnimationKey): any {
	return {
		frame: roundFrame(key.frame),
		value: describeValue(key.value),
		inTangent: describeValue(key.inTangent),
		outTangent: describeValue(key.outTangent),
	};
}

/**
 * Describes the given keys the way the tools take them: a cut is described as two keys at the same frame.
 */
export function describeKeys(keys: CinematicCurveKey[]): any[] {
	return keys.flatMap((key) => (isCinematicKeyCut(key) ? [describeAnimationKey(key.key1), describeAnimationKey(key.key2)] : [describeAnimationKey(key)]));
}
