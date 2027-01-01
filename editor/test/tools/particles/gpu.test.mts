import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Effect, FreeCamera, GPUParticleSystem, NullEngine, Scene, Texture, Vector3 } from "babylonjs";

import { fixGPUParticleSystems } from "../../../src/tools/particles/gpu";

describe("tools/particles/gpu", () => {
	let engine: NullEngine;
	let scene: Scene;
	let particleSystem: GPUParticleSystem;

	/**
	 * Draws the particles and returns how: the calls to the methods of the engine that only exist with a GPU, in order.
	 */
	async function draw(): Promise<string[]> {
		await vi.waitFor(() => expect(particleSystem.isReady()).toBe(true));

		const calls: string[] = [];
		vi.mocked(engine.bindVertexArrayObject).mockImplementation(() => calls.push("bindVertexArrayObject"));
		vi.mocked(engine.bindBuffers).mockImplementation(() => calls.push("bindBuffers"));
		vi.mocked(engine.drawArraysType).mockImplementation(() => calls.push("draw"));
		vi.mocked(engine.unbindInstanceAttributes).mockImplementation(() => calls.push("unbindInstanceAttributes"));
		scene.render();

		return calls;
	}

	beforeEach(() => {
		engine = new NullEngine();
		scene = new Scene(engine);

		// There is no GPU.
		vi.spyOn(engine, "recordVertexArrayObject").mockReturnValue({} as WebGLVertexArrayObject);

		for (const method of [
			"bindArrayBuffer",
			"bindBuffers",
			"bindVertexArrayObject",
			"releaseVertexArrayObject",
			"unbindInstanceAttributes",
			"bindTransformFeedbackBuffer",
			"beginTransformFeedback",
			"endTransformFeedback",
			"setRasterizerState",
			"drawArraysType",
		] as const) {
			vi.spyOn(engine, method).mockReturnValue(undefined);
		}

		new FreeCamera("camera", Vector3.Zero(), scene);

		particleSystem = new GPUParticleSystem("particles", { capacity: 10 }, scene);
		particleSystem.particleTexture = new Texture("particle.png", scene);
		particleSystem.emitter = Vector3.Zero();
		particleSystem.manualEmitCount = 10;
		particleSystem.start();

		fixGPUParticleSystems();
	});

	afterEach(() => {
		scene.dispose();
		engine.dispose();
		vi.restoreAllMocks();
	});

	test("puts the attributes back once the particles are drawn with another shader than the first one", async () => {
		const update = ["bindVertexArrayObject", "draw"];

		expect(await draw()).toEqual([...update, "bindVertexArrayObject", "draw", "unbindInstanceAttributes"]);
		expect(scene.getActiveParticles()).toBe(10);

		scene.imageProcessingConfiguration.contrast = 2;

		expect(await draw()).toEqual([...update, "bindBuffers", "draw", "unbindInstanceAttributes"]);
		expect(await draw()).toEqual([...update, "bindBuffers", "draw", "unbindInstanceAttributes"]);
	});

	test("puts the attributes back after each of the two draws of the multiply-add blend mode", async () => {
		particleSystem.blendMode = GPUParticleSystem.BLENDMODE_MULTIPLYADD;

		expect(await draw()).toEqual([
			...["bindVertexArrayObject", "draw"],
			...["bindBuffers", "draw", "unbindInstanceAttributes"],
			...["bindVertexArrayObject", "draw", "unbindInstanceAttributes"],
		]);
	});

	test("keeps drawing the local particles where their emitter is", async () => {
		const positions: number[][] = [];
		vi.spyOn(Effect.prototype, "setMatrix").mockImplementation(function (this: Effect, name, matrix) {
			if (name === "emitterWM") {
				positions.push([...matrix.asArray()].slice(12, 15));
			}

			return this;
		});

		particleSystem.isLocal = true;
		particleSystem.emitter = new Vector3(1, 2, 3);
		await draw();

		expect(positions).toEqual([[1, 2, 3]]);
	});
});
