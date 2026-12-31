import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Effect } from "@babylonjs/core/Materials/effect";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Light } from "@babylonjs/core/Lights/light";
import { IShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";

import { ShamashFilteringQuality } from "./types";
import { shamashDefine, shamashFilterDefine } from "./shadow-functions";

/**
 * Defines what a shadow generator needs to know about the shadows of the lights of a clustered light container.
 */
export interface IShamashShadowsSource {
	/**
	 * Defines the reference to the clustered light container.
	 */
	readonly container: Light;
	/**
	 * Defines the reference to the texture that contains what is seen from the lights.
	 */
	readonly shadowMap: RenderTargetTexture;
	readonly filteringQuality: ShamashFilteringQuality;
	/**
	 * Defines wether or not the materials must not be compiled with the shadows anymore. Those that still are must have what they read.
	 */
	readonly areStopped: boolean;
	/**
	 * Defines the index, in what contains the lights, of the first row that contains their shadows.
	 */
	readonly firstRow: number;
	/**
	 * Defines what is removed from the depths before comparing them, for the precision of the texture.
	 */
	readonly depthPrecision: number;

	/**
	 * Makes sure the texture exists. Something can be drawn before the shadows of the frame, in a render target for example.
	 */
	prepareShadowMap(): void;
	refresh(): void;
	whenReadyAsync(): Promise<void>;
}

/**
 * Has the materials of Babylon.js use the shadows of the lights of the clustered light container as they do for the shadows of any other
 * light: only by the meshes that receive shadows, and only if the shadows are enabled in the scene and in the container.
 */
export class ShamashShadowGenerator implements IShadowGenerator {
	/**
	 * Defines the id of the generator.
	 */
	public id: string = "shamash";

	/**
	 * The shadows are saved with the clustered light container.
	 */
	public doNotSerialize: boolean = true;

	private _source: IShamashShadowsSource;

	/**
	 * Constructor.
	 * @param source defines the reference to the shadows to give to the materials.
	 */
	public constructor(source: IShamashShadowsSource) {
		this._source = source;
	}

	/**
	 * Gets the texture that contains what is seen from the lights. Its render list contains the meshes that cast shadows.
	 */
	public getShadowMap(): RenderTargetTexture {
		return this._source.shadowMap;
	}

	/**
	 * The meshes are drawn without the effects of the generator: they are always ready.
	 */
	public isReady(): boolean {
		return true;
	}

	/**
	 * Tells a material that the light at the given index generates shadows.
	 * @param defines defines the reference to the defines of the material.
	 * @param lightIndex defines the index of the light in the material.
	 */
	public prepareDefines(defines: MaterialDefines, lightIndex: number): void {
		if (this._source.areStopped) {
			ShamashShadowGenerator.ResetDefines(defines, lightIndex);
			return;
		}

		const name = `${shamashDefine}${lightIndex}`;
		const isNew = defines[name] === undefined || defines[shamashFilterDefine] === undefined;

		defines[name] = true;
		defines[shamashDefine] = true;
		defines[shamashFilterDefine] = this._source.filteringQuality;

		if (isNew) {
			defines.rebuild();
		}
	}

	/**
	 * Tells a material that the light at the given index doesn't generate shadows. The materials don't do it by themselves.
	 * @param defines defines the reference to the defines of the material.
	 * @param lightIndex defines the index of the light in the material.
	 */
	public static ResetDefines(defines: MaterialDefines, lightIndex: number): void {
		const name = `${shamashDefine}${lightIndex}`;
		if (defines[name]) {
			defines[name] = false;
		}
	}

	/**
	 * Gives the shadows to a material.
	 * @param lightIndex defines the index of the light in the material.
	 * @param effect defines the reference to the effect of the material.
	 */
	public bindShadowLight(lightIndex: string, effect: Effect): void {
		this._source.prepareShadowMap();

		const { container, shadowMap, firstRow, depthPrecision } = this._source;

		effect.setDepthStencilTexture(`shadowTexture${lightIndex}`, shadowMap);
		container._uniformBuffer.updateFloat4("shadowsInfo", firstRow, depthPrecision, 0, 0, lightIndex);
	}

	/**
	 * There is one transformation per light: this one means nothing.
	 */
	public getTransformMatrix(): Matrix {
		return Matrix.Identity();
	}

	/**
	 * Draws again all that is seen from the lights.
	 */
	public recreateShadowMap(): void {
		this._source.refresh();
	}

	/**
	 * Prepares all that is needed to draw what is seen from the lights.
	 * @param onCompiled defines the optional function called once it's done.
	 */
	public forceCompilation(onCompiled?: (generator: IShadowGenerator) => void): void {
		this.forceCompilationAsync().then(() => onCompiled?.(this));
	}

	/**
	 * Prepares all that is needed to draw what is seen from the lights.
	 */
	public forceCompilationAsync(): Promise<void> {
		return this._source.whenReadyAsync();
	}

	/**
	 * The shadows are saved with the clustered light container.
	 */
	public serialize(): any {
		return null;
	}

	/**
	 * Nothing to dispose: all belongs to the clustered light container.
	 */
	public dispose(): void {
		// Empty for now.
	}
}
