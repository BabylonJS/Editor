import { AbstractEngine, GPUParticleSystem } from "babylonjs";

/**
 * Defines what is needed from the GPU particle systems and is private in the engine.
 */
interface IGPUParticleSystemInternals {
	_engine: AbstractEngine;
	_render(...args: unknown[]): number;
}

let isEngineFixed = false;

/**
 * Prevents the GPU particle systems from freezing what is on screen. TODO: remove this once fixed in Babylon.js.
 *
 * Babylon.js prepares their attributes for the first shader that draws them. With another one, typically once they have been drawn by another camera or with the
 * multiply-add blend mode, it sets the attributes each time and leaves them configured for instances. The post-processes drawn afterwards then draw nothing: the
 * image doesn't change anymore.
 */
export function fixGPUParticleSystems(): void {
	if (isEngineFixed) {
		return;
	}

	isEngineFixed = true;

	const prototype = GPUParticleSystem.prototype as unknown as IGPUParticleSystemInternals;
	const render = prototype._render;

	prototype._render = function (...args): number {
		const count = render.apply(this, args);
		this._engine.unbindInstanceAttributes();

		return count;
	};
}
