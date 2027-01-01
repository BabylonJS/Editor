import { ShamashContainer } from "../../tools/light/shamash";

export function configureClusteredLights(data: any, clusteredLightContainer: ShamashContainer) {
	clusteredLightContainer.lights.forEach((light) => {
		if (!light.doNotSerialize) {
			data.lights.push(light.serialize());
		}
	});

	if (clusteredLightContainer.lights.length > 0) {
		data.metadata.clusteredLight = {
			horizontalTiles: clusteredLightContainer.horizontalTiles,
			verticalTiles: clusteredLightContainer.verticalTiles,
			depthSlices: clusteredLightContainer.depthSlices,
			maxRange: clusteredLightContainer.maxRange,
			lightCutoff: clusteredLightContainer.lightCutoff,
			shadows: clusteredLightContainer.shadowsConfiguration,
			lights: clusteredLightContainer.lights.map((light) => light.id),
		};
	}
}
