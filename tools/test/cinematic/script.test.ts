import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";

import { ICinematic } from "../../src/cinematic/typings";
import { getActiveCinematicScriptClips, ICinematicScriptContext } from "../../src/cinematic/script";
import { generateCinematicAnimationGroup } from "../../src/cinematic/generate";
import { getCinematicFramesCount, getCinematicSequenceFramesCount, mergeCinematicSequences } from "../../src/cinematic/sequences";

describe("cinematic/script", () => {
	let engine: NullEngine;
	let scene: Scene;
	let spawner: TransformNode;
	let target: TransformNode;

	let script: any;
	let ScriptClass: any;

	beforeEach(() => {
		engine = new NullEngine();
		scene = new Scene(engine);
		scene.useConstantAnimationDeltaTime = true;

		new FreeCamera("camera", Vector3.Zero(), scene);

		spawner = new TransformNode("spawner", scene);
		spawner.id = "spawner-id";

		target = new TransformNode("target", scene);
		target.id = "target-id";

		ScriptClass = class {
			public static cinematicClip = {
				name: "Wave",
				parameters: {
					count: { type: "number", value: 5 },
					target: { type: "entity" },
					offset: { type: "vector3", value: [1, 2, 3] },
				},
			};

			public frames: number[] = [];
			public contexts: ICinematicScriptContext[] = [];

			public onCinematicEnter = vi.fn();
			public onCinematicExit = vi.fn();
			public onCinematicFrame = vi.fn((frame: number, context: ICinematicScriptContext) => {
				this.frames.push(frame);
				this.contexts.push(context);
			});
		};

		script = new ScriptClass();
	});

	afterEach(() => {
		scene.dispose();
		engine.dispose();
	});

	function createCinematic(): ICinematic {
		return {
			name: "cinematic",
			framesPerSecond: 60,
			outputFramesPerSecond: 60,
			sequences: [
				{
					name: "A",
					tracks: [
						{
							node: spawner,
							script: "scripts/horde.ts",
							scriptClips: [{ type: "script", frame: 10, duration: 50, data: { count: 12, target: "target-id" } }],
						},
					],
				},
				{
					name: "B",
					tracks: [
						{
							node: spawner,
							script: "scripts/horde.ts",
							scriptClips: [{ type: "script", frame: 0, duration: 20, name: "Second" }],
						},
					],
				},
			],
		};
	}

	function generate(cinematic: ICinematic) {
		return generateCinematicAnimationGroup(cinematic, scene, {
			getScriptInstance: (node, key) => (node === spawner && key === "scripts/horde.ts" ? script : null),
		});
	}

	test("the clips of a script track count in the duration of their sequence", () => {
		const cinematic = createCinematic();

		expect(getCinematicSequenceFramesCount(cinematic.sequences[0])).toBe(60);
		expect(getCinematicSequenceFramesCount(cinematic.sequences[1])).toBe(20);
		expect(getCinematicFramesCount(cinematic)).toBe(80);
	});

	test("the script tracks of a same script in several sequences are merged, clips moved to the frames of the cinematic", () => {
		const tracks = mergeCinematicSequences(createCinematic());

		expect(tracks.length).toBe(1);
		expect(tracks[0].scriptClips?.map((clip) => [clip.frame, clip.duration])).toEqual([
			[10, 50],
			[60, 20],
		]);
	});

	test("moving the time gives the frame to the script, entered once, with the parameters of its clips", () => {
		const group = generate(createCinematic());

		group.start(false);
		group.goToFrame(30);
		group.pause();

		expect(script.onCinematicEnter).toHaveBeenCalledTimes(1);
		expect(script.frames[script.frames.length - 1]).toBeCloseTo(30);

		const context = script.contexts[script.contexts.length - 1] as ICinematicScriptContext;
		expect(context.framesPerSecond).toBe(60);
		expect(context.clips.length).toBe(2);

		const [first, second] = context.clips;
		expect(first.name).toBe("Wave");
		expect(first.endFrame).toBe(60);
		expect(first.data.count).toBe(12);
		expect(first.data.target).toBe(target);
		expect(first.data.offset.asArray()).toEqual([1, 2, 3]);

		expect(second.name).toBe("Second");
		expect(second.frame).toBe(60);
		expect(second.data.count).toBe(5);
		expect(second.data.target).toBeNull();

		expect(getActiveCinematicScriptClips(context, 30)).toEqual([first]);
		expect(getActiveCinematicScriptClips(context, 70)).toEqual([second]);
		expect(getActiveCinematicScriptClips(context, 5)).toEqual([]);

		// The Cinematic Editor makes the group again each time the time is moved: the script stays entered.
		group.dispose();

		const group2 = generate(createCinematic());
		group2.start(false);
		group2.goToFrame(70);
		group2.pause();
		group2.dispose();

		expect(script.onCinematicEnter).toHaveBeenCalledTimes(1);
		expect(script.onCinematicExit).not.toHaveBeenCalled();
		expect(script.frames[script.frames.length - 1]).toBeCloseTo(70);
	});

	test("playing gives each frame after the animations and exits at the end", () => {
		const group = generate(createCinematic());

		let afterAnimations = 0;
		scene.onAfterAnimationsObservable.add(() => ++afterAnimations);

		group.start(false);

		for (let i = 0; i < 120 && !script.onCinematicExit.mock.calls.length; ++i) {
			scene.render();
		}

		expect(script.onCinematicEnter).toHaveBeenCalledTimes(1);
		expect(script.onCinematicExit).toHaveBeenCalledTimes(1);

		// One frame each rendered frame, growing up to the end of the cinematic.
		expect(script.frames.length).toBeGreaterThan(70);
		expect(script.frames.every((frame: number, index: number) => index === 0 || frame >= script.frames[index - 1])).toBe(true);
		expect(script.frames[script.frames.length - 1]).toBeCloseTo(80);
		expect(afterAnimations).toBeGreaterThan(70);
	});

	test("stopping a playing cinematic exits the script", () => {
		const group = generate(createCinematic());

		group.start(false);
		scene.render();
		scene.render();
		group.stop();

		expect(script.onCinematicEnter).toHaveBeenCalledTimes(1);
		expect(script.onCinematicExit).toHaveBeenCalledTimes(1);
	});

	test("an exception thrown by the script doesn't escape the animations", () => {
		script.onCinematicFrame = () => {
			throw new Error("broken script");
		};

		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const group = generate(createCinematic());

		expect(() => {
			group.start(false);
			group.goToFrame(20);
			group.pause();
		}).not.toThrow();

		expect(error).toHaveBeenCalled();
		error.mockRestore();
	});

	test("a track whose node has no such script is ignored", () => {
		const cinematic = createCinematic();
		cinematic.sequences.forEach((sequence) => sequence.tracks.forEach((track) => (track.script = "scripts/other.ts")));

		const group = generate(cinematic);
		group.start(false);
		group.goToFrame(30);
		group.pause();

		expect(script.onCinematicFrame).not.toHaveBeenCalled();
	});
});
