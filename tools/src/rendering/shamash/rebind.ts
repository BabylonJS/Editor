import { Scene } from "@babylonjs/core/scene";
import { Light } from "@babylonjs/core/Lights/light";
import { Effect } from "@babylonjs/core/Materials/effect";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";

import { shamashDefine } from "./shadow-functions";

/**
 * Has the materials bind their textures again on the next frame, including those that are frozen. To be called when one of the textures
 * given by the clustered light container is replaced by another one.
 * @param scene defines the reference to the scene that contains the materials.
 */
export function rebindMaterials(scene: Scene): void {
	scene.meshes.forEach((mesh) => forEachWrapper(mesh, (wrapper) => (wrapper._forceRebindOnNextCall = true)));
}

/**
 * Has the materials check what they are compiled with on the next frame, including those that are frozen: they never do otherwise, and would
 * read shadows that don't exist anymore. They remain frozen. The meshes are drawn as they were until the materials are compiled.
 * @param scene defines the reference to the scene that contains the materials.
 */
export function recheckMaterials(scene: Scene): void {
	scene.meshes.forEach((mesh) => forEachWrapper(mesh, (wrapper) => (wrapper._wasPreviouslyReady = false)));
}

/**
 * Has nothing read the shadows of a light anymore, once all that is seen has been compiled without them. What isn't seen forgets how it was
 * compiled, to be compiled again the next time it is.
 * @param scene defines the reference to the scene that contains the materials.
 * @param light defines the reference to the light.
 * @returns false in case something that is seen still reads the shadows.
 */
export function releaseMaterials(scene: Scene, light: Light): boolean {
	const readers = new Map<Effect, Set<number>>();

	const isReading = (mesh: AbstractMesh, effect: Effect | null): boolean => {
		if (!effect) {
			return false;
		}

		let indices = readers.get(effect);
		if (!indices) {
			indices = new Set(Array.from(effect.defines.matchAll(new RegExp(`#define ${shamashDefine}(\\d+)`, "g")), ([, index]) => Number(index)));
			readers.set(effect, indices);
		}

		return indices.size > 0 && indices.has(mesh.lightSources.indexOf(light));
	};

	const seen = scene.getActiveMeshes();
	for (let i = 0; i < seen.length; ++i) {
		const mesh = seen.data[i];
		if (mesh.subMeshes?.some((subMesh) => isReading(mesh, subMesh.effect))) {
			return false;
		}
	}

	scene.meshes.forEach((mesh) => {
		const subMeshes = new Set<SubMesh>();
		forEachWrapper(mesh, ({ effect }, subMesh) => isReading(mesh, effect) && subMeshes.add(subMesh));
		subMeshes.forEach((subMesh) => subMesh.resetDrawCache());
	});

	return true;
}

/**
 * Calls the given function with each effect a mesh is drawn with: there is one per pass that draws it.
 */
function forEachWrapper(mesh: AbstractMesh, callback: (wrapper: DrawWrapper, subMesh: SubMesh) => void): void {
	mesh.subMeshes?.forEach((subMesh) => {
		(subMesh as unknown as { _drawWrappers?: (DrawWrapper | undefined)[] })._drawWrappers?.forEach((wrapper) => wrapper && callback(wrapper, subMesh));
	});
}
