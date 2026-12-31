import { Scene } from "@babylonjs/core/scene";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper";

/**
 * Has the materials bind their textures again on the next frame, including those that are frozen. To be called when one of the textures
 * given by the clustered light container is replaced by another one.
 * @param scene defines the reference to the scene that contains the materials.
 */
export function rebindMaterials(scene: Scene): void {
	for (const mesh of scene.meshes) {
		for (const subMesh of mesh.subMeshes ?? []) {
			(subMesh as unknown as { _drawWrappers?: (DrawWrapper | undefined)[] })._drawWrappers?.forEach((wrapper) => {
				if (wrapper) {
					wrapper._forceRebindOnNextCall = true;
				}
			});
		}
	}
}
