import { Scene } from "@babylonjs/core/scene";

import { Shamash } from "../rendering/shamash/shamash";
import { getShamashResolutionScale, normalizeShamashConfiguration } from "../rendering/shamash/types";

export function configureLights(scene: Scene, clusteredLightContainer?: Shamash) {
	clusteredLightContainer ??= new Shamash("Clustered Light Container", [], scene);
	clusteredLightContainer.shadowsResolutionScale = getShamashResolutionScale(scene.loadingShadowsQuality);

	const clusteredLight = scene.metadata?.clusteredLight;
	if (clusteredLight) {
		if (clusteredLight.lights.length > 0) {
			clusteredLightContainer.horizontalTiles = clusteredLight.horizontalTiles;
			clusteredLightContainer.verticalTiles = clusteredLight.verticalTiles;
			clusteredLightContainer.depthSlices = clusteredLight.depthSlices;
			clusteredLightContainer.maxRange = clusteredLight.maxRange;

			// Scenes saved before these features don't have them.
			clusteredLightContainer.lightCutoff = clusteredLight.lightCutoff ?? 0;
			if (clusteredLight.shadows) {
				Object.assign(clusteredLightContainer.shadowsConfiguration, normalizeShamashConfiguration(clusteredLight.shadows));
			}
		}

		clusteredLight.lights.forEach((lightId) => {
			const light = scene.getLightById(lightId);
			if (light) {
				clusteredLightContainer?.addLight(light);
			}
		});
	}

	return clusteredLightContainer;
}
