import { Nullable } from "@babylonjs/core/types";
import { Observer } from "@babylonjs/core/Misc/observable";
import { DataBuffer } from "@babylonjs/core/Buffers/dataBuffer";
import type { ThinEngine } from "@babylonjs/core/Engines/thinEngine";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { IPipelineContext } from "@babylonjs/core/Engines/IPipelineContext";
import { Effect } from "@babylonjs/core/Materials/effect";

import "@babylonjs/core/Engines/Extensions/engine.uniformBuffer";

import { shamashValuesPerRow } from "./lamps-texture";
import { shamashLampsBlockName, shamashLampsBlockSize, shamashRowsPerLight } from "./shadow-functions";

/**
 * Defines the number of values that are stored for each light: its position, its kind, its color and its radius.
 */
const valuesPerLight = 8;

/**
 * Defines the uniform buffer that contains what the materials read of each light they go through, on WebGL. Nothing is read faster, and it's what
 * is read the most: the texture, where the same values also are, only remains for what is needed of the lights that generate shadows.
 */
export class ShamashLampsBlock {
	private _engine: ThinEngine;
	private _buffer: DataBuffer;
	private _bindingPoint: number;

	private _data: Float32Array = new Float32Array(shamashLampsBlockSize * valuesPerLight);
	private _pipelines: WeakSet<IPipelineContext> = new WeakSet();
	private _contextRestoredObserver: Nullable<Observer<AbstractEngine>>;

	/**
	 * Constructor.
	 * @param engine defines the reference to the engine that compiles the materials.
	 */
	public constructor(engine: ThinEngine) {
		this._engine = engine;

		// The last one: the engine numbers its own from 0.
		const gl = engine._gl;
		this._bindingPoint = gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS) - 1;

		this._buffer = engine.createDynamicUniformBuffer(this._data);
		this._contextRestoredObserver = engine.onContextRestoredObservable.add(() => {
			this._buffer = engine.createDynamicUniformBuffer(this._data);
		});
	}

	/**
	 * Writes the lights, for all that is drawn from now on.
	 * @param data defines the reference to the data of the texture that contains the lights.
	 * @param firstRow defines the index of the first row of the texture that contains what Shamash must know of the lights.
	 * @param count defines the number of lights.
	 */
	public update(data: Float32Array, firstRow: number, count: number): void {
		count = Math.min(count, shamashLampsBlockSize);

		for (let i = 0; i < count; ++i) {
			const from = (firstRow + i * shamashRowsPerLight) * shamashValuesPerRow;
			for (let j = 0; j < valuesPerLight; ++j) {
				this._data[i * valuesPerLight + j] = data[from + j];
			}
		}

		if (count) {
			this._engine.updateUniformBuffer(this._buffer, this._data, 0, count * valuesPerLight);
		}

		// Another scene may have put its own there.
		this._engine.bindUniformBufferBase(this._buffer, this._bindingPoint, shamashLampsBlockName);
	}

	/**
	 * Tells a material where the lights are.
	 * @param effect defines the reference to the effect of the material.
	 */
	public bind(effect: Effect): void {
		const pipeline = effect.getPipelineContext();
		if (pipeline && !this._pipelines.has(pipeline)) {
			this._pipelines.add(pipeline);
			this._engine.bindUniformBlock(pipeline, shamashLampsBlockName, this._bindingPoint);
		}
	}

	/**
	 * Releases the buffer.
	 */
	public dispose(): void {
		this._engine.onContextRestoredObservable.remove(this._contextRestoredObserver);
		this._engine._releaseBuffer(this._buffer);
	}
}
