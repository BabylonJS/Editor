import { AbstractMesh, Camera, Material, MaterialPluginBase, Mesh, Scene, SubMesh, VertexBuffer } from "babylonjs";

/**
 * Returns whether what is drawn using the given mesh is its geometry, as it was created, at the place given by the world matrix.
 */
function hasFixedShape(drawnMesh: Mesh): boolean {
	if (drawnMesh.skeleton || drawnMesh.morphTargetManager || drawnMesh.bakedVertexAnimationManager || drawnMesh.hasThinInstances) {
		return false;
	}

	// There is no way to know when geometries made to be updated change, and their bounding box is not always updated.
	const positions = drawnMesh.geometry?.getVertexBuffer(VertexBuffer.PositionKind);
	return !!positions && !positions.isUpdatable();
}

/**
 * Whether the vertices can be moved by the code injected in a shader by the plugins of its material. The object defining where the code is injected is replaced each
 * time a plugin is added.
 */
const customVertexCodes = new WeakMap<object, boolean>();

/**
 * Returns whether the plugins of the given material inject code in its vertex shader. The one of the temporal anti-aliasing doesn't count: it moves the whole image
 * by less than a pixel. @see getPixelPoints
 */
function hasCustomVertexCode(material: Material): boolean {
	const manager = material.pluginManager as any;
	const injectedCode = manager?._codeInjectionPoints;
	if (!injectedCode?.vertex) {
		return false;
	}

	let hasCustomCode = customVertexCodes.get(injectedCode);
	if (hasCustomCode === undefined) {
		const plugins = manager._plugins as MaterialPluginBase[];
		hasCustomCode = plugins.some((plugin) => plugin.name !== "TAAJitter" && !!plugin.getCustomCode("vertex", material.shaderLanguage));
		customVertexCodes.set(injectedCode, hasCustomCode);
	}

	return hasCustomCode;
}

/**
 * Returns whether the given material is one of the materials of the engine that don't move the vertices. Others can do anything.
 */
function isKnownMaterial(material: Material, allowCustomFragment: boolean): boolean {
	switch (material.getClassName()) {
		case "PBRMaterial":
		case "PBRMetallicRoughnessMaterial":
		case "PBRSpecularGlossinessMaterial":
		case "StandardMaterial":
			break;

		default:
			return false;
	}

	if ((material as any).customShaderNameResolve || material.depthFunction || hasCustomVertexCode(material)) {
		return false;
	}

	return allowCustomFragment || !(material.pluginManager as any)?._codeInjectionPoints.fragment;
}

function getFillMode(drawnMesh: Mesh, material: Material): number {
	return drawnMesh.overrideRenderingFillMode ?? material.fillMode;
}

/**
 * Returns whether the given sub mesh has already been drawn and is going to be drawn again without waiting for a texture or a shader:
 * when a material changes, the engine uses its previous shader until the new one is compiled except when a light has been removed.
 */
function isReady(subMesh: SubMesh): boolean {
	const drawWrapper = (subMesh as any)._drawWrapper;
	if (!drawWrapper?._wasPreviouslyReady) {
		return false;
	}

	const defines = drawWrapper.defines;
	return !!subMesh.getMaterial()?.isFrozen || (!defines?._areTexturesDirty && !defines?._areLightsDisposed);
}

/**
 * Returns whether the settings of the scene allow meshes to hide what is behind them.
 */
export function canSceneHaveOccluders(scene: Scene): boolean {
	return !scene.forceWireframe && !scene.forcePointsCloud && !scene.forceShowBoundingBoxes && !scene.customLODSelector && !hasClipPlane(scene);
}

function hasClipPlane(object: Scene | Material): boolean {
	return !!(object.clipPlane || object.clipPlane2 || object.clipPlane3 || object.clipPlane4 || object.clipPlane5 || object.clipPlane6);
}

/**
 * Returns whether the engine is going to draw the given mesh, if it is not hidden, and whether it can hide what is behind it.
 * Materials must also be checked. @see isOccluderSubMesh
 */
export function isOccluderMesh(mesh: AbstractMesh, camera: Camera): boolean {
	return (
		mesh.isEnabled() &&
		mesh.isVisible &&
		mesh.visibility >= 1 &&
		mesh.renderingGroupId === 0 &&
		(mesh.layerMask & camera.layerMask) !== 0 &&
		!mesh.scaling.hasAZeroComponent &&
		mesh.isReady()
	);
}

/**
 * Returns whether all the pixels of the given sub mesh hide what is behind them.
 */
export function isOccluderSubMesh(subMesh: SubMesh, drawnMesh: Mesh): boolean {
	const material = subMesh.getMaterial();
	if (!material || !isKnownMaterial(material, false) || !isReady(subMesh)) {
		return false;
	}

	if (drawnMesh.isUnIndexed || getFillMode(drawnMesh, material) !== Material.TriangleFillMode) {
		return false;
	}

	if (material.disableDepthWrite || material.disableColorWrite || material.zOffset || material.zOffsetUnits || material.stencil?.enabled || hasClipPlane(material)) {
		return false;
	}

	// Drawn with another projection, facing the camera in place of its mesh or only when the GPU says that it is visible.
	if (!hasFixedShape(drawnMesh) || drawnMesh.ignoreCameraMaxZ || drawnMesh.billboardMode || drawnMesh.occlusionType) {
		return false;
	}

	return !material.needAlphaBlendingForMesh(drawnMesh) && !material.needAlphaTestingForMesh(drawnMesh);
}

/**
 * Returns which triangles of the given sub mesh are drawn by the engine. @see OcclusionBuffer.draw
 */
export function getFacing(material: Material, drawnMesh: Mesh, mesh: AbstractMesh): number {
	if (!material.backFaceCulling) {
		return 0;
	}

	let isClockwise = material._getEffectiveOrientation(drawnMesh) === Material.ClockWiseSideOrientation;
	if (mesh._getWorldMatrixDeterminant() < 0) {
		isClockwise = !isClockwise;
	}

	return isClockwise === material.cullBackFaces ? -1 : 1;
}

/**
 * Returns whether the given mesh can be ignored when its bounding box is hidden. What it draws must also be checked. @see isHideableDrawnMesh
 */
export function isHideableMesh(mesh: AbstractMesh): boolean {
	return (
		!mesh.alwaysSelectAsActiveMesh &&
		!mesh.actionManager &&
		!mesh.doNotSyncBoundingInfo &&
		!mesh.infiniteDistance &&
		!mesh.billboardMode &&
		mesh.renderingGroupId === 0 &&
		// Drawn in addition to the mesh and not always in its bounding box.
		!mesh.showBoundingBox &&
		!mesh.showSubMeshesBoundingBox &&
		!mesh.edgesRenderer
	);
}

/**
 * Returns whether nothing of the given mesh, source of the instances or level of detail, can be visible when its bounding box is hidden.
 */
export function isHideableDrawnMesh(drawnMesh: Mesh): boolean {
	if (!hasFixedShape(drawnMesh) || drawnMesh.ignoreCameraMaxZ || drawnMesh.billboardMode || drawnMesh.renderOutline || drawnMesh.edgesRenderer) {
		return false;
	}

	// Highlighted meshes are visible through the other ones.
	if (drawnMesh.getScene().effectLayers?.some((layer) => layer.getClassName() === "HighlightLayer" && layer.hasMesh(drawnMesh))) {
		return false;
	}

	return (drawnMesh.subMeshes ?? []).every((subMesh) => {
		const material = subMesh.getMaterial();
		if (!material || !isKnownMaterial(material, true)) {
			return false;
		}

		// Points have a size on screen. The offsets, typically used by the decals, can bring triangles in front of something else according to their orientation.
		if (getFillMode(drawnMesh, material) === Material.PointFillMode || material.zOffset || material.zOffsetUnits) {
			return false;
		}

		// Shaders are compiled the first time a mesh is drawn: it would appear too late if it was done once it becomes visible.
		return isReady(subMesh);
	});
}
