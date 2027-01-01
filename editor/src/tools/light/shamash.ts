import { ClusteredLightContainer, Light, Scene } from "babylonjs";
import { getDefaultShamashLightConfiguration, getShamashLightConfiguration, IShamashLightConfiguration, setShamashLightConfiguration, Shamash } from "babylonjs-editor-tools";

import { isClusteredLightContainer } from "../guards/nodes";

/**
 * Defines the clustered light container used by the editor: the one of Babylon.js, whose point and spot lights can generate shadows.
 * Only what Babylon.js doesn't have is taken from "babylonjs-editor-tools", which is typed with the ES6 packages of Babylon.js.
 */
export type ShamashContainer = ClusteredLightContainer & Pick<Shamash, "lightCutoff" | "shadows" | "shadowsConfiguration" | "refreshShadows" | "whenShadowsReadyAsync">;

/**
 * Returns the clustered light container of the given scene: the one of the preview or, when the game plays, the one created by the game.
 * @param scene defines the reference to the scene to get its clustered light container.
 */
export function getShamashContainer(scene: Scene): ShamashContainer | null {
	const container = scene.lights.find((light) => isClusteredLightContainer(light)) as ShamashContainer | undefined;
	return container?.shadowsConfiguration ? container : null;
}

/**
 * Returns wether or not the given light is in the clustered light container of its scene, where it is able to generate shadows.
 * @param light defines the reference to the light to check.
 */
export function isShamashAvailable(light: Light): boolean {
	return getShamashContainer(light.getScene())?.lights.includes(light) ?? false;
}

const lightConfigurations = new WeakMap<Light, IShamashLightConfiguration>();

/**
 * Returns an object bound to the configuration of the shadows of the given light, so the inspector can edit it like any other object.
 * Nothing is written in the metadata of the light until one of the properties is set.
 * @param light defines the reference to the light to get the configuration of its shadows.
 */
export function getShamashLightConfigurationProxy(light: Light): IShamashLightConfiguration {
	// Always the same object for a light: the fields of the inspector start again from scratch each time they are given another one.
	let configuration = lightConfigurations.get(light);
	if (!configuration) {
		configuration = getDefaultShamashLightConfiguration();

		for (const property of Object.keys(configuration)) {
			Object.defineProperty(configuration, property, {
				enumerable: true,
				get: () => (getShamashLightConfiguration(light as any) ?? getDefaultShamashLightConfiguration())[property],
				set: (value) => {
					setShamashLightConfiguration(light as any, { [property]: value });
				},
			});
		}

		lightConfigurations.set(light, configuration);
	}

	return configuration;
}
