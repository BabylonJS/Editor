import { AbstractMesh, TmpVectors, Vector3, Matrix, Mesh, Node, BoundingBox, StandardMaterial, Color3, MeshBuilder } from "babylonjs";

import { isVector3 } from "../../../../tools/guards/math";
import { isCollisionInstancedMesh, isCollisionMesh } from "../../../../tools/guards/nodes";

import { EditorPreviewGizmo } from "./gizmo";
import { GizmoSelection } from "./selection";

const magnetismSizeRatio = 0.15;
const magnetismDistanceRatio = 0.02;
const magnetismCenterSizeRatio = 4;
const magnetismMarkerRatio = 0.0075;

interface IMagnetismSource {
	/**
	 * The anchors of the dragged mesh, in world space, when the drag started. The anchor at index 13 is the center.
	 */
	anchors: Vector3[];
	/**
	 * The world bounding box of the dragged mesh when the drag started.
	 */
	minimum: Vector3;
	maximum: Vector3;
	diagonal: number;
}

let magnetismMarker: Mesh | null = null;
let magnetismMeshes: AbstractMesh[] | null = null;
let magnetismSources: IMagnetismSource[] | null = null;
let magnetismAnchors: Map<AbstractMesh, Vector3[]> = new Map();
let magnetismFreeTranslation: Vector3 | null = null;
let magnetismAppliedTranslation: Vector3 | null = null;

const magnetismSourceMinimum = new Vector3();
const magnetismSourceMaximum = new Vector3();
const magnetismSourceCenter = new Vector3();
const magnetismSourceAnchor = new Vector3();

/**
 * While the shift key is down, tries to snap the currently dragged meshes on the surrounding meshes.
 * Like the vertex snapping available in Unity and the actor alignment available in Unreal Engine, the
 * anchors of the dragged meshes (bounding box center, corners, edge midpoints and face centers) are matched
 * against the anchors of the nearby meshes. The closest pair below the search radius wins and the meshes are
 * translated by the exact offset that makes both anchors coincide, which makes combining pipes, walls, etc.
 * way easier.
 *
 * Matching the center of a dragged mesh with the center of a nearby mesh of comparable size (plugging a pipe
 * in its receptor) is the most useful case: it takes over any other anchor pair as soon as both centers are
 * within the search radius.
 *
 * When multiple objects are selected, all the selected meshes are dragged together: each of them can be snapped
 * and none of them is used as a target. The offset is applied to the node attached to the gizmo, followed by the
 * rest of the selection.
 */
export function checkMagnetism(gizmo: EditorPreviewGizmo, selection: GizmoSelection) {
	const node = selection.node;
	const position = node["position"];

	// Magnetism only makes sense while translating meshes.
	if (!gizmo._positionGizmo || !gizmo._shiftDown || !selection.meshes.length || !position || !isVector3(position)) {
		resetMagnetism();
		return;
	}

	// Track the translation the selection would have without magnetism. Applying the snap offset on top of that
	// translation instead of on top of the previously snapped one prevents the offset from accumulating and makes
	// the selection naturally "unstick" from its anchor once the drag goes further than the search radius.
	const translation = selection.getTranslation();

	if (!magnetismFreeTranslation || !magnetismAppliedTranslation) {
		magnetismFreeTranslation = translation.clone();
		magnetismAppliedTranslation = translation.clone();
	} else {
		translation.subtractToRef(magnetismAppliedTranslation, TmpVectors.Vector3[0]);
		magnetismFreeTranslation.addInPlace(TmpVectors.Vector3[0]);
	}

	const freeTranslation = magnetismFreeTranslation;
	const camera = gizmo._gizmosLayer.originalScene.activeCamera;

	// Dragged meshes are only translated while dragging: their anchors are computed only once per drag.
	magnetismSources ??= selection.meshes.map((mesh) => computeMagnetismSource(mesh, selection.getStartWorldMatrix(mesh)));
	magnetismMeshes ??= getMagnetismTargetMeshes(gizmo, selection);

	let bestSource: Vector3 | null = null;
	let bestTarget: Vector3 | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;

	let bestCenterSource: Vector3 | null = null;
	let bestCenter: Vector3 | null = null;
	let bestCenterDistance = Number.POSITIVE_INFINITY;

	const minimum = magnetismSourceMinimum;
	const maximum = magnetismSourceMaximum;
	const center = magnetismSourceCenter;
	const sourceAnchor = magnetismSourceAnchor;

	for (const source of magnetismSources) {
		source.minimum.addToRef(freeTranslation, minimum);
		source.maximum.addToRef(freeTranslation, maximum);
		source.anchors[13].addToRef(freeTranslation, center);

		const distanceToCamera = camera ? Vector3.Distance(camera.globalPosition, center) : 0;
		const radius = Math.max(source.diagonal * magnetismSizeRatio, distanceToCamera * magnetismDistanceRatio);

		if (radius <= 0) {
			continue;
		}

		const radiusSquared = radius * radius;

		for (const targetMesh of magnetismMeshes) {
			const targetBoundingBox = targetMesh.getBoundingInfo().boundingBox;

			if (!areBoundingBoxesClose(minimum, maximum, targetBoundingBox, radius)) {
				continue;
			}

			// Plugging a pipe in its receptor: both meshes have a comparable size and their centers are matched.
			if (targetBoundingBox.extendSizeWorld.length() * 2 <= source.diagonal * magnetismCenterSizeRatio) {
				const centerDistance = Vector3.DistanceSquared(center, targetBoundingBox.centerWorld);
				if (centerDistance < radiusSquared && centerDistance < bestCenterDistance) {
					bestCenterDistance = centerDistance;
					bestCenterSource = source.anchors[13];
					bestCenter = targetBoundingBox.centerWorld;
				}
			}

			// Anchors are inside the bounding boxes: no anchor pair can be closer than the gap between both boxes.
			if (getBoundingBoxesGapSquared(minimum, maximum, targetBoundingBox) >= bestDistance) {
				continue;
			}

			// Nearby meshes do not move while dragging, their anchors are computed only once per drag.
			let targetAnchors = magnetismAnchors.get(targetMesh);
			if (!targetAnchors) {
				targetAnchors = computeMagnetismAnchors(targetMesh);
				magnetismAnchors.set(targetMesh, targetAnchors);
			}

			for (const anchor of source.anchors) {
				anchor.addToRef(freeTranslation, sourceAnchor);

				for (const targetAnchor of targetAnchors) {
					const distance = Vector3.DistanceSquared(sourceAnchor, targetAnchor);
					if (distance < radiusSquared && distance < bestDistance) {
						bestDistance = distance;
						bestSource = anchor;
						bestTarget = targetAnchor;
					}
				}
			}
		}
	}

	// Center-to-center takes over the other anchor pairs, being close enough to the center of a mesh of a
	// comparable size always means the dragged mesh is meant to be plugged in it.
	if (bestCenterSource && bestCenter) {
		bestSource = bestCenterSource;
		bestTarget = bestCenter;
	}

	// The source anchors are the ones of the drag start: making both anchors coincide means translating the selection
	// by the offset between them.
	const snappedTranslation = bestSource && bestTarget ? bestTarget.subtract(bestSource) : freeTranslation.clone();

	// The gizmo drives the local position of the node, the offset computed in world space is expressed in the
	// parent space before being applied.
	const offset = snappedTranslation.subtract(translation);
	if (node.parent) {
		node.parent.getWorldMatrix().invertToRef(TmpVectors.Matrix[0]);
		Vector3.TransformNormalToRef(offset, TmpVectors.Matrix[0], offset);
	}

	position.addInPlace(offset);
	node.computeWorldMatrix(true);

	magnetismAppliedTranslation.copyFrom(snappedTranslation);
	updateMagnetismMarker(gizmo, bestTarget);
}

/**
 * Returns the list of meshes the dragged meshes can be snapped on. The dragged nodes, their descendants and their
 * ancestors are excluded.
 */
export function getMagnetismTargetMeshes(gizmo: EditorPreviewGizmo, selection: GizmoSelection) {
	const draggedNodes = new Set<Node>(selection.nodes);
	const ancestors = new Set<Node>();

	selection.nodes.forEach((node) => {
		for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
			ancestors.add(ancestor);
		}
	});

	return gizmo._gizmosLayer.originalScene.meshes.filter((mesh) => {
		if (mesh._masterMesh || isCollisionMesh(mesh) || isCollisionInstancedMesh(mesh) || !mesh.isVisible || !mesh.isEnabled() || mesh.getTotalVertices() <= 0) {
			return false;
		}

		if (ancestors.has(mesh)) {
			return false;
		}

		for (let node: Node | null = mesh; node; node = node.parent) {
			if (draggedNodes.has(node)) {
				return false;
			}
		}

		return true;
	});
}

/**
 * Computes, in world space, the anchors and the bounding box of the given dragged mesh according to the given world matrix.
 */
export function computeMagnetismSource(mesh: AbstractMesh, worldMatrix: Matrix): IMagnetismSource {
	const anchors = computeMagnetismAnchors(mesh, worldMatrix);

	const minimum = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
	const maximum = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);

	anchors.forEach((anchor) => {
		minimum.minimizeInPlace(anchor);
		maximum.maximizeInPlace(anchor);
	});

	return {
		anchors,
		minimum,
		maximum,
		diagonal: Vector3.Distance(minimum, maximum),
	};
}

/**
 * Computes, in world space, the anchors used by magnetism for the given mesh. Those are all the combinations
 * of the minimum, center and maximum values of its bounding box on each axis, aka. its 8 corners, its 12 edge
 * midpoints, its 6 face centers and its center (at index 13).
 */
export function computeMagnetismAnchors(mesh: AbstractMesh, worldMatrix: Matrix = mesh.getWorldMatrix()) {
	const boundingBox = mesh.getBoundingInfo().boundingBox;

	const minimum = boundingBox.minimum;
	const maximum = boundingBox.maximum;

	const coordinates = [
		[minimum.x, (minimum.x + maximum.x) * 0.5, maximum.x],
		[minimum.y, (minimum.y + maximum.y) * 0.5, maximum.y],
		[minimum.z, (minimum.z + maximum.z) * 0.5, maximum.z],
	];

	const anchors: Vector3[] = [];

	for (let x = 0; x < 3; ++x) {
		for (let y = 0; y < 3; ++y) {
			for (let z = 0; z < 3; ++z) {
				anchors.push(Vector3.TransformCoordinates(new Vector3(coordinates[0][x], coordinates[1][y], coordinates[2][z]), worldMatrix));
			}
		}
	}

	return anchors;
}

/**
 * Returns wether or not the given world bounding box (minimum and maximum) and the given bounding box are distant
 * from less than the given distance on each world axis.
 */
export function areBoundingBoxesClose(minimum: Vector3, maximum: Vector3, b: BoundingBox, distance: number) {
	return (
		minimum.x - distance <= b.maximumWorld.x &&
		maximum.x + distance >= b.minimumWorld.x &&
		minimum.y - distance <= b.maximumWorld.y &&
		maximum.y + distance >= b.minimumWorld.y &&
		minimum.z - distance <= b.maximumWorld.z &&
		maximum.z + distance >= b.minimumWorld.z
	);
}

/**
 * Returns the squared distance between the given world bounding box (minimum and maximum) and the given bounding box,
 * 0 when they intersect.
 */
export function getBoundingBoxesGapSquared(minimum: Vector3, maximum: Vector3, b: BoundingBox) {
	const x = Math.max(0, b.minimumWorld.x - maximum.x, minimum.x - b.maximumWorld.x);
	const y = Math.max(0, b.minimumWorld.y - maximum.y, minimum.y - b.maximumWorld.y);
	const z = Math.max(0, b.minimumWorld.z - maximum.z, minimum.z - b.maximumWorld.z);

	return x * x + y * y + z * z;
}

/**
 * Draws a marker on the anchor the dragged mesh is currently snapped to, or hides it when there is no anchor.
 */
export function updateMagnetismMarker(gizmo: EditorPreviewGizmo, position: Vector3 | null) {
	if (!position) {
		magnetismMarker?.setEnabled(false);
		return;
	}

	if (!magnetismMarker) {
		const material = new StandardMaterial("gizmoMagnetismMarkerMaterial", gizmo._gizmosLayer.utilityLayerScene);
		material.disableLighting = true;
		material.emissiveColor = new Color3(1, 0.75, 0.1);

		magnetismMarker = MeshBuilder.CreateSphere("gizmoMagnetismMarker", { diameter: 1, segments: 12 }, gizmo._gizmosLayer.utilityLayerScene);
		magnetismMarker.isPickable = false;
		magnetismMarker.material = material;
	}

	const camera = gizmo._gizmosLayer.originalScene.activeCamera;
	const size = camera ? Vector3.Distance(camera.globalPosition, position) * magnetismMarkerRatio : 1;

	magnetismMarker.setEnabled(true);
	magnetismMarker.position.copyFrom(position);
	magnetismMarker.scaling.setAll(size);
}

/**
 * Clears the state computed by magnetism for the current drag. The meshes keep the position they were snapped to.
 */
export function resetMagnetism() {
	magnetismMeshes = null;
	magnetismSources = null;
	magnetismFreeTranslation = null;
	magnetismAppliedTranslation = null;
	magnetismAnchors.clear();

	magnetismMarker?.setEnabled(false);
}
