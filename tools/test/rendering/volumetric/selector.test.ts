import { beforeEach, describe, expect, test } from "vitest";

import { Scene } from "@babylonjs/core/scene";
import { Light } from "@babylonjs/core/Lights/light";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";

import { ShamashShadows } from "../../../src/rendering/shamash/shadows";
import { getVolumetricShamashShadows, IVolumetricBudget, selectVolumetricLights } from "../../../src/rendering/volumetric/selector";
import { getDefaultVolumetricLightConfiguration, getDefaultVolumetricLightingConfiguration, volumetricLightMetadataKey } from "../../../src/rendering/volumetric/types";

const budget: IVolumetricBudget = { maxShadowSlots: 4, maxArrayLights: 16, maxDirectionalLights: 4, allowCsm: true };

describe("rendering/volumetric/selector", () => {
	let uniqueId = 0;
	let shadowed: any;
	let unshadowed: any;
	let container: any;
	let scene: Scene;

	// The shadows of the clustered light container: only the first light generates some.
	const shadows = { hasLight: (light: Light) => light === shadowed } as ShamashShadows;

	function createLight(): any {
		return {
			uniqueId: ++uniqueId,
			intensity: 1,
			range: 100,
			position: Vector3.Zero(),
			isEnabled: () => true,
			getTypeID: () => Light.LIGHTTYPEID_POINTLIGHT,
			getClassName: () => "PointLight",
			metadata: { [volumetricLightMetadataKey]: { ...getDefaultVolumetricLightConfiguration(), enabled: true, castVolumetricShadows: true } },
		};
	}

	function select() {
		const configuration = getDefaultVolumetricLightingConfiguration();
		return selectVolumetricLights(scene, { globalPosition: Vector3.Zero() } as Camera, configuration, budget, null);
	}

	beforeEach(() => {
		shadowed = createLight();
		unshadowed = createLight();

		container = { lights: [shadowed, unshadowed], volumetricShadows: shadows, getClassName: () => "Shamash" };
		scene = { lights: [container], shadowsEnabled: true, getTransformMatrix: () => Matrix.Identity() } as unknown as Scene;
	});

	test("should occlude the lights using the shadows they generate in their clustered light container", () => {
		const { shamash, unshadowed: lights, stats } = select();

		expect(shamash).toBe(shadows);
		expect(lights.map(({ light }) => light)).toEqual([shadowed, unshadowed]);

		expect(stats.perLight.get(shadowed.uniqueId)?.state).toBe("shadowed");
		expect(stats.perLight.get(unshadowed.uniqueId)?.state).toBe("unshadowed");
		expect(stats).toMatchObject({ candidateCount: 2, shadowedCount: 1, unshadowedCount: 1 });
	});

	test("should not occlude the lights that don't ask for it", () => {
		shadowed.metadata[volumetricLightMetadataKey].castVolumetricShadows = false;

		const { stats } = select();
		expect(stats.perLight.get(shadowed.uniqueId)?.state).toBe("unshadowed");
	});

	test("should find the shadows only when the container gives some to the volumetric lighting", () => {
		expect(getVolumetricShamashShadows(scene)).toBe(shadows);

		container.volumetricShadows = null;
		expect(getVolumetricShamashShadows(scene)).toBeNull();
		expect(select().stats.shadowedCount).toBe(0);

		container.getClassName = () => "ClusteredLightContainer";
		container.volumetricShadows = undefined;
		expect(getVolumetricShamashShadows(scene)).toBeNull();
	});
});
