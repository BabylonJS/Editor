import { AbstractMesh, Camera, InstancedMesh, Mesh, Nullable } from "babylonjs";

/**
 * Defines what is needed from the meshes and is private in the engine.
 */
interface IMeshInternals {
	_internalAbstractMeshDataInfo: { _currentLOD: Map<Camera, [Nullable<AbstractMesh>, number]>; _actAsRegularMesh: boolean };
}

/**
 * Returns the mesh having the geometry and the materials that are drawn for a mesh: itself, the source of an instance, or one of its levels of detail.
 * @param mesh defines the reference to the mesh, which is one of the active meshes of the scene.
 * @param camera defines the reference to the camera for which it is drawn.
 */
export function getDrawnMesh(mesh: AbstractMesh, camera: Camera): Mesh {
	const { _currentLOD } = (mesh as unknown as IMeshInternals)._internalAbstractMeshDataInfo;
	return (_currentLOD.get(camera)?.[0] ?? (mesh as InstancedMesh).sourceMesh ?? mesh) as Mesh;
}

/**
 * Returns whether a mesh is drawn on its own even if it is an instance, which is the case of the mirrored ones.
 * @param mesh defines the reference to the mesh.
 */
export function isDrawnAlone(mesh: AbstractMesh): boolean {
	return (mesh as unknown as IMeshInternals)._internalAbstractMeshDataInfo._actAsRegularMesh;
}
