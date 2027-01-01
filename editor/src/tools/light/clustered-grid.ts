import { ImageProcessingConfiguration } from "babylonjs";

import { ShamashContainer } from "./shamash";

/**
 * Defines the values of a clustered light container that tell which of its lights are computed for each pixel.
 */
export type ClusteredLightGrid = Pick<ShamashContainer, "horizontalTiles" | "verticalTiles" | "depthSlices" | "lightCutoff">;

/**
 * Defines what the grid of a clustered light container depends on.
 */
export interface IClusteredLightView {
	lightsCount: number;
	/**
	 * Defines the size of the screen, in pixels.
	 */
	width: number;
	height: number;
	/**
	 * Defines the distances between which the camera sees.
	 */
	near: number;
	far: number;
	exposure: number;
	/**
	 * Defines wether or not the tone mapping keeps the darkest tones darker than they are.
	 */
	isToneMapped: boolean;
}

/**
 * Defines the number of lights from which sorting them costs less than computing all of them for each pixel.
 */
const minLightsCount = 6;

/**
 * Defines the number of tiles in the height of the screen. There are as many in its width as needed for them to be almost square.
 */
const verticalTiles = 16;

/**
 * Defines how much further a slice ends than it starts. They are what matters the most: the lights of two rooms are often in the same tiles.
 */
const sliceRatio = 1.5;

/**
 * Defines the light under which a light changes what is seen by less than a level of the screen with an exposure of 1, for a surface that gives
 * half of it back: with a tone mapping that darkens the darkest tones, and without.
 */
const toneMappedCutoff = 0.01;
const linearCutoff = 0.002;

/**
 * Returns the grid that has each pixel compute as few lights as possible without anything of it being seen.
 * @param view defines what the grid depends on.
 */
export function computeClusteredLightGrid(view: IClusteredLightView): ClusteredLightGrid {
	if (view.lightsCount < minLightsCount) {
		return { horizontalTiles: 1, verticalTiles: 1, depthSlices: 1, lightCutoff: 0 };
	}

	const cutoff = (view.isToneMapped ? toneMappedCutoff : linearCutoff) / Math.max(view.exposure, 0.01);

	return {
		verticalTiles,
		horizontalTiles: getCount((verticalTiles * view.width) / view.height),
		depthSlices: getCount(Math.log(view.far / view.near) / Math.log(sliceRatio)),
		lightCutoff: Math.max(Math.round(cutoff * 10_000) / 10_000, 0.0001),
	};
}

/**
 * Returns the multiple of 8 that is the closest to the given value, between 8 and 64.
 */
function getCount(value: number): number {
	return Math.min(Math.max(Math.round(value / 8) * 8 || 0, 8), 64);
}

/**
 * Returns what the grid of the given clustered light container depends on, as seen by the camera that renders its scene.
 * @param container defines the reference to the clustered light container.
 */
export function getClusteredLightView(container: ShamashContainer): IClusteredLightView {
	const scene = container.getScene();
	const engine = scene.getEngine();
	const { exposure, toneMappingEnabled, toneMappingType } = scene.imageProcessingConfiguration;

	return {
		lightsCount: container.lights.length,
		width: engine.getRenderWidth(),
		height: engine.getRenderHeight(),
		near: scene.activeCamera?.minZ ?? 1,
		far: scene.activeCamera?.maxZ ?? 10_000,
		exposure,
		isToneMapped: toneMappingEnabled && toneMappingType !== ImageProcessingConfiguration.TONEMAPPING_STANDARD,
	};
}
