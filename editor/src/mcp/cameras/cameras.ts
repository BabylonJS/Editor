import { Scene, Camera, Tools, UniversalCamera, Vector3 } from "babylonjs";

import { isArcRotateCamera, isCamera } from "../../tools/guards/nodes";
import { UniqueNumber } from "../../tools/tools";

import { addFreeCamera, addArcRotateCamera } from "../../project/add/camera";

import { IMCPActionOptions } from "../action";
import { deepSet, resolveNode, toNodeSummary, toVector3 } from "../tools/resolve";

/**
 * Creates a camera in the scene reusing the editor's "add" functions where available.
 */
export function createCamera(scene: Scene, data: any, options: IMCPActionOptions): any {
	const editor = options.editor;

	let camera: Camera;
	switch (data.type) {
		case "free":
			camera = addFreeCamera(editor);
			break;
		case "arcrotate":
			camera = addArcRotateCamera(editor);
			break;
		case "universal":
			const universal = new UniversalCamera("New Universal Camera", Vector3.Zero(), scene);
			universal.position.copyFrom(editor.layout.preview.camera.position);
			universal.setTarget(editor.layout.preview.camera.getTarget());
			universal.id = Tools.RandomId();
			universal.uniqueId = UniqueNumber.Get();
			editor.layout.graph.refresh().then(() => {
				editor.layout.graph.setSelectedNode(universal);
			});
			editor.layout.inspector.setEditedObject(universal);
			editor.layout.preview.gizmo.setAttachedObject(universal);
			camera = universal;
			break;
		default:
			throw new Error(`Unknown camera type: ${data.type}`);
	}

	if (data.name) {
		camera.name = data.name;
	}

	if (data.position && isArcRotateCamera(camera)) {
		// Its position is computed from its angles and radius: they must be updated too.
		camera.setPosition(toVector3(data.position));
	} else if (data.position && camera.position) {
		camera.position.copyFrom(toVector3(data.position));
	}

	if (data.target && (camera as any).setTarget) {
		(camera as any).setTarget(toVector3(data.target));
	}

	Object.entries(data.options ?? {}).forEach(([path, value]) => deepSet(camera, path, value));

	// Updates the position of the arc-rotate cameras, for the summary.
	camera.getViewMatrix(true);

	options.editor.layout.inspector.forceUpdate();

	return toNodeSummary(camera);
}

/**
 * Sets the scene's active camera.
 */
export function setActiveCamera(scene: Scene, data: any, options: IMCPActionOptions): any {
	const node = resolveNode({ scene, nodeId: data.nodeId, nodeName: data.nodeName });

	if (!isCamera(node)) {
		throw new Error(`Node "${node.name}" is not a camera.`);
	}

	// Switch through the preview so the per-camera rendering configurations (post-processes) are
	// saved for the previous camera and restored for the new one.
	options.editor.layout.preview.switchToCamera(node as Camera);

	options.editor.layout.inspector.forceUpdate();

	return { activeCamera: node.name };
}
