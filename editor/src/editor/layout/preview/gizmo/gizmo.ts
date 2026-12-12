import { GizmoCoordinatesMode, Node, Observable, PositionGizmo, RotationGizmo, ScaleGizmo, Tools, UtilityLayerRenderer, CameraGizmo, TransformNode, Sprite } from "babylonjs";

import { Editor } from "../../../main";

import { isSprite } from "../../../../tools/guards/sprites";
import { registerUndoRedo } from "../../../../tools/undoredo";
import { isNodeLocked } from "../../../../tools/node/metadata";
import { updateIblShadowsRenderPipeline } from "../../../../tools/light/ibl";
import { isAbstractMesh, isCamera, isLight, isNode } from "../../../../tools/guards/nodes";
import { defaultGizmoSnapPreferences, IGizmoSnapPreferences } from "../../../../tools/scene/gizmo";
import { updateLightShadowMapRefreshRate, updatePointLightShadowMapRenderListPredicate } from "../../../../tools/light/shadows";

import { GizmoSelection, GizmoType } from "./selection";
import { checkMagnetism, resetMagnetism } from "./magnetism";

export const onGizmoNodeChangedObservable = new Observable<Node | Sprite>();

export class EditorPreviewGizmo {
	/**
	 * @internal
	 */
	public _gizmosLayer: UtilityLayerRenderer;

	public _scalingGizmo: ScaleGizmo | null = null;
	public _positionGizmo: PositionGizmo | null = null;
	public _rotationGizmo: RotationGizmo | null = null;

	private _coordinatesMode: GizmoCoordinatesMode = GizmoCoordinatesMode.Local;

	private _cameraGizmo: CameraGizmo | null = null;

	private _attachedNode: Node | null = null;
	private _attachedSprite: Sprite | null = null;

	private _spriteTransformNode: TransformNode;

	private _snapPreferences: IGizmoSnapPreferences = { ...defaultGizmoSnapPreferences };

	private _keyUpListener: (ev: KeyboardEvent) => void;
	private _keyDownListener: (ev: KeyboardEvent) => void;

	public _shiftDown: boolean = false;

	private _editor: Editor;

	public constructor(editor: Editor) {
		this._editor = editor;

		this._gizmosLayer = new UtilityLayerRenderer(editor.layout.preview.scene);
		this._gizmosLayer.utilityLayerScene.postProcessesEnabled = false;

		this._spriteTransformNode = new TransformNode("spriteGizmoTransformNode", this._gizmosLayer.utilityLayerScene);

		window.addEventListener(
			"keydown",
			(this._keyDownListener = (ev) => {
				this._shiftDown = ev.shiftKey;
			})
		);
		window.addEventListener(
			"keyup",
			(this._keyUpListener = (ev) => {
				this._shiftDown = ev.shiftKey;
			})
		);

		editor.layout.preview.scene.onDisposeObservable.addOnce(() => {
			window.removeEventListener("keyup", this._keyUpListener);
			window.removeEventListener("keydown", this._keyDownListener);
		});
	}

	/**
	 * Gets the current gizmo.
	 */
	public get currentGizmo(): PositionGizmo | RotationGizmo | ScaleGizmo | null {
		return this._positionGizmo ?? this._rotationGizmo ?? this._scalingGizmo ?? null;
	}

	/**
	 * Sets the gizmo type.
	 * @param gizmo The gizmo to set.
	 */
	public setGizmoType(gizmo: "position" | "rotation" | "scaling" | "none"): void {
		this.currentGizmo?.dispose();

		this._scalingGizmo = null;
		this._positionGizmo = null;
		this._rotationGizmo = null;

		switch (gizmo) {
			case "position":
				this._positionGizmo = new PositionGizmo(this._gizmosLayer);
				this._positionGizmo.planarGizmoEnabled = true;
				this._attachDragEvents(this._positionGizmo, "position");
				break;
			case "rotation":
				this._rotationGizmo = new RotationGizmo(this._gizmosLayer);
				this._attachDragEvents(this._rotationGizmo, "rotation");
				break;
			case "scaling":
				this._scalingGizmo = new ScaleGizmo(this._gizmosLayer);
				this._attachDragEvents(this._scalingGizmo, "scaling");
				break;
		}

		if (this.currentGizmo) {
			this.currentGizmo.scaleRatio = 2;
			this.currentGizmo.coordinatesMode = this._coordinatesMode;

			if (this._positionGizmo) {
				// A bit of hacking.
				this._positionGizmo.xPlaneGizmo.coloredMaterial.alpha = 0.3;
				this._positionGizmo.xPlaneGizmo.hoverMaterial.alpha = 1;

				this._positionGizmo.yPlaneGizmo.coloredMaterial.alpha = 0.3;
				this._positionGizmo.yPlaneGizmo.hoverMaterial.alpha = 1;

				this._positionGizmo.zPlaneGizmo.coloredMaterial.alpha = 0.3;
				this._positionGizmo.zPlaneGizmo.hoverMaterial.alpha = 1;
			}
		}

		this._spriteTransformNode.billboardMode = this._scalingGizmo || this._rotationGizmo ? TransformNode.BILLBOARDMODE_ALL : TransformNode.BILLBOARDMODE_NONE;

		this.setAttachedObject(this._attachedSprite ?? this._attachedNode);
		this._applySnapToCurrentGizmos();
	}

	public getSnapPreferences(): IGizmoSnapPreferences {
		return { ...this._snapPreferences };
	}

	public setSnapPreferences(prefs: IGizmoSnapPreferences): void {
		this._snapPreferences = { ...prefs };
		this._applySnapToCurrentGizmos();
	}

	private _applySnapToCurrentGizmos(): void {
		if (this._positionGizmo) {
			const enabled = this._snapPreferences.translationEnabled && this._snapPreferences.translationStep > 0;
			this._positionGizmo.snapDistance = enabled ? this._snapPreferences.translationStep : 0;
		}

		if (this._rotationGizmo) {
			const enabled = this._snapPreferences.rotationEnabled && this._snapPreferences.rotationStepDegrees > 0;
			this._rotationGizmo.snapDistance = enabled ? Tools.ToRadians(this._snapPreferences.rotationStepDegrees) : 0;
		}

		if (this._scalingGizmo) {
			const enabled = this._snapPreferences.scaleEnabled && this._snapPreferences.scaleStep > 0;
			this._scalingGizmo.incrementalSnap = true;
			this._scalingGizmo.snapDistance = enabled ? this._snapPreferences.scaleStep : 0;
		}
	}

	/**
	 * Gets the reference to the node that is attached and controlled by the gizmo.
	 */
	public get attachedNode(): Node | null {
		return this._attachedNode;
	}

	/**
	 * Gets the reference to the sprite that is attached and controlled by the gizmo.
	 */
	public get attachedSprite(): Sprite | null {
		return this._attachedSprite;
	}

	/**
	 * Sets the node that is attached and controlled by the gizmo.
	 * @param object The node to attach to the gizmo.
	 */
	public setAttachedObject(object: Node | Sprite | null): void {
		if (object && isNode(object) && isNodeLocked(object)) {
			object = null;
		}

		this._attachedNode = null;
		this._attachedSprite = null;

		if (object) {
			if (isNode(object)) {
				this._attachedNode = object;
				this._attachedSprite = null;
			} else if (isSprite(object)) {
				this._attachedSprite = object;
				this._attachedNode = this._spriteTransformNode;

				this._spriteTransformNode.position.copyFrom(object.position);
				this._spriteTransformNode.scaling.set(object.width, object.height, 1);
				this._spriteTransformNode.rotation.set(0, 0, object.angle);
			}
		}

		if (object && isCamera(object) && this._gizmosLayer.originalScene.cameras.includes(object)) {
			this._cameraGizmo ??= new CameraGizmo(this._gizmosLayer);
			this._cameraGizmo.camera = object;
			this._cameraGizmo.attachedNode = object;
		} else {
			this._cameraGizmo?.dispose();
			this._cameraGizmo = null;
		}

		if (this.currentGizmo) {
			this.currentGizmo.xGizmo.isEnabled = true;
			this.currentGizmo.yGizmo.isEnabled = true;
			this.currentGizmo.zGizmo.isEnabled = true;

			this.currentGizmo.attachedNode = this._attachedNode;

			if (object && isSprite(object)) {
				if (this._scalingGizmo) {
					this.currentGizmo.zGizmo.isEnabled = false;
				}

				if (this._rotationGizmo) {
					this.currentGizmo.xGizmo.isEnabled = false;
					this.currentGizmo.yGizmo.isEnabled = false;
				}
			}
		}
	}

	public getCoordinateMode(): GizmoCoordinatesMode {
		return this._coordinatesMode;
	}

	public setCoordinatesMode(mode: GizmoCoordinatesMode): void {
		this._coordinatesMode = mode;

		if (this.currentGizmo) {
			this.currentGizmo.coordinatesMode = mode;
		}
	}

	public getCoordinatesModeString(): string {
		switch (this._coordinatesMode) {
			case GizmoCoordinatesMode.World:
				return "World";
			case GizmoCoordinatesMode.Local:
				return "Local";
		}
	}

	/**
	 * Returns the objects selected in the graph to transform along with the object attached to the gizmo. They are transformed
	 * only when the attached object is part of the selection: the gizmo can be attached to an object that isn't selected.
	 */
	private _getSelectedObjects(): (Node | Sprite)[] {
		const attachedObject = this._attachedSprite ?? this._attachedNode;
		const selectedObjects = this._editor.layout.graph.getSelectedNodes().map((treeNode) => treeNode.nodeData);

		if (!attachedObject || !selectedObjects.includes(attachedObject)) {
			return [];
		}

		return selectedObjects.filter((object): object is Node | Sprite => {
			return !!object && object !== attachedObject && ((isNode(object) && !isNodeLocked(object)) || isSprite(object));
		});
	}

	private _updateShadowMaps(nodes: Node[]): void {
		const meshes = new Set<Node>();

		nodes.forEach((node) => {
			if (isLight(node)) {
				updateLightShadowMapRefreshRate(node);
				updatePointLightShadowMapRenderListPredicate(node);
			} else if (isAbstractMesh(node)) {
				meshes.add(node);
			}
		});

		if (!meshes.size) {
			return;
		}

		this._gizmosLayer.originalScene.lights.forEach((light) => {
			const renderList = light.getShadowGenerator()?.getShadowMap()?.renderList;

			if (renderList?.some((mesh) => meshes.has(mesh))) {
				updateLightShadowMapRefreshRate(light);
				updatePointLightShadowMapRenderListPredicate(light);
			}
		});
	}

	private _attachDragEvents(gizmo: PositionGizmo | RotationGizmo | ScaleGizmo, type: GizmoType): void {
		let selection: GizmoSelection | null = null;

		gizmo.onDragStartObservable.add(() => {
			resetMagnetism();

			selection = this._attachedNode ? new GizmoSelection(this._attachedNode, this._attachedSprite, this._getSelectedObjects()) : null;
		});

		gizmo.onDragObservable.add(() => {
			if (!selection) {
				return;
			}

			if (type === "position") {
				checkMagnetism(this, selection);
			}

			const sprite = selection.sprite;
			if (sprite) {
				switch (type) {
					case "position":
						sprite.position.copyFrom(this._spriteTransformNode.position);
						break;
					case "rotation":
						sprite.angle = this._spriteTransformNode.rotation.z;
						break;
					case "scaling":
						sprite.width = this._spriteTransformNode.scaling.x;
						sprite.height = this._spriteTransformNode.scaling.y;
						break;
				}
			}

			selection.update(type);

			this._updateShadowMaps(selection.nodes);
		});

		gizmo.onDragEndObservable.add(() => {
			resetMagnetism();

			if (!selection) {
				return;
			}

			const draggedSelection = selection;
			const oldTransforms = draggedSelection.startTransforms;
			const newTransforms = draggedSelection.getTransforms();

			const nodes = draggedSelection.objects.filter((object) => !isSprite(object)) as Node[];

			const applyTransforms = (transforms: typeof oldTransforms) => {
				draggedSelection.setTransforms(transforms);

				nodes.forEach((node) => {
					if (isLight(node)) {
						updateLightShadowMapRefreshRate(node);
						updatePointLightShadowMapRenderListPredicate(node);
					}
				});

				if (nodes.length) {
					updateIblShadowsRenderPipeline(this._gizmosLayer.originalScene);
				}

				this.setAttachedObject(draggedSelection.sprite ?? draggedSelection.node);
			};

			registerUndoRedo({
				undo: () => applyTransforms(oldTransforms),
				redo: () => applyTransforms(newTransforms),
			});

			if (nodes.length) {
				updateIblShadowsRenderPipeline(this._gizmosLayer.originalScene);
			}

			draggedSelection.objects.forEach((object) => {
				onGizmoNodeChangedObservable.notifyObservers(object);
			});

			selection = null;
		});
	}
}
