import { AbstractMesh, Matrix, Node, Quaternion, Sprite, Vector3 } from "babylonjs";

import { isSprite } from "../../../../tools/guards/sprites";
import { isAbstractMesh, isArcRotateCamera, isNode } from "../../../../tools/guards/nodes";
import { applyNodeParentingConfiguration, getNodeParentingConfiguration, IOldNodeHierarchyConfiguration } from "../../../../tools/node/parenting";

export type GizmoType = "position" | "rotation" | "scaling";

export interface IGizmoSpriteTransform {
	position: Vector3;
	width: number;
	height: number;
	angle: number;
}

export type GizmoObjectTransform = IOldNodeHierarchyConfiguration | IGizmoSpriteTransform;

/**
 * Defines the objects transformed by a drag of the gizmo: the object attached to the gizmo, transformed by the gizmo itself,
 * and the other objects selected in the graph. Like in most editors, the selection is transformed as a group: the transformation
 * applied by the gizmo to the attached object, around its pivot, is applied to all the other selected objects.
 */
export class GizmoSelection {
	/**
	 * Defines the reference to the node attached to the gizmo and transformed by the gizmo itself. In case of a sprite,
	 * this is the transform node used as a proxy by the gizmo.
	 */
	public readonly node: Node;
	/**
	 * Defines the reference to the sprite attached to the gizmo, if any.
	 */
	public readonly sprite: Sprite | null;

	/**
	 * Defines the list of all the nodes transformed by the gizmo, the attached node first. It contains the selected nodes
	 * that are transformed only because one of their ancestors is selected as well.
	 */
	public readonly nodes: Node[];
	/**
	 * Defines the list of all the meshes transformed by the gizmo.
	 */
	public readonly meshes: AbstractMesh[];
	/**
	 * Defines the list of all the objects whose transform properties are changed by the gizmo, the attached object first.
	 */
	public readonly objects: (Node | Sprite)[];

	/**
	 * Defines the transform properties of the objects when the drag started.
	 */
	public readonly startTransforms: Map<Node | Sprite, GizmoObjectTransform>;

	/**
	 * Selected nodes that don't have any selected ancestor: their transform properties are changed to follow the attached node.
	 */
	private _followingNodes: Node[];
	private _followingSprites: Sprite[];
	/**
	 * When the attached node has a selected ancestor, the ancestor is transformed and the attached node keeps its transform properties.
	 */
	private _isNodeFollowingAncestor: boolean;

	private _worldMatrices: Map<Node, Matrix> = new Map();
	private _parentInverseMatrices: Map<Node, Matrix> = new Map();
	private _inverseStartWorldMatrix: Matrix;

	private _delta: Matrix = new Matrix();
	private _matrix: Matrix = new Matrix();
	private _ratio: Vector3 = new Vector3(1, 1, 1);
	private _vector: Vector3 = new Vector3();
	private _quaternion: Quaternion = new Quaternion();

	/**
	 * Constructor.
	 * @param node defines the reference to the node attached to the gizmo (the proxy transform node in case of a sprite).
	 * @param sprite defines the reference to the sprite attached to the gizmo, if any.
	 * @param selectedObjects defines the other selected objects to transform along with the attached object.
	 */
	public constructor(node: Node, sprite: Sprite | null, selectedObjects: (Node | Sprite)[]) {
		this.node = node;
		this.sprite = sprite;

		const selectedNodes = selectedObjects.filter((object) => isNode(object)) as Node[];

		this.nodes = [node, ...selectedNodes];
		this.meshes = this.nodes.filter((node) => isAbstractMesh(node)) as AbstractMesh[];

		const nodes = new Set(this.nodes);
		const hasSelectedAncestor = (node: Node): boolean => {
			for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
				if (nodes.has(ancestor)) {
					return true;
				}
			}

			return false;
		};

		this._isNodeFollowingAncestor = hasSelectedAncestor(node);
		this._followingNodes = selectedNodes.filter((node) => !hasSelectedAncestor(node));
		this._followingSprites = selectedObjects.filter((object) => isSprite(object)) as Sprite[];

		this.objects = [sprite ?? node, ...this._followingNodes, ...this._followingSprites];
		this.startTransforms = this.getTransforms();

		// The attached node is taken as seen by the gizmo, the other nodes as defined by their transform properties.
		this._worldMatrices.set(node, node.getWorldMatrix().clone());
		this._inverseStartWorldMatrix = Matrix.Invert(node.getWorldMatrix());

		[...this._followingNodes, ...this.meshes].forEach((node) => {
			if (!this._worldMatrices.has(node)) {
				this._worldMatrices.set(node, node.computeWorldMatrix(true).clone());
			}
		});

		this._followingNodes.forEach((node) => {
			this._parentInverseMatrices.set(node, node.parent ? Matrix.Invert(node.parent.getWorldMatrix()) : Matrix.Identity());
		});
	}

	/**
	 * Returns the world matrix the given transformed node had when the drag started.
	 * @param node defines the reference to the node, part of the transformed nodes.
	 */
	public getStartWorldMatrix(node: Node): Matrix {
		return this._worldMatrices.get(node) ?? node.getWorldMatrix();
	}

	/**
	 * Returns the translation, in world space, applied by the gizmo to the attached node since the drag started.
	 */
	public getTranslation(): Vector3 {
		return this.node.getWorldMatrix().getTranslation().subtractInPlace(this._worldMatrices.get(this.node)!.getTranslation());
	}

	/**
	 * Transforms the selected objects according to the transformation applied by the gizmo to the attached node since the drag started.
	 * @param type defines the type of the gizmo being dragged.
	 */
	public update(type: GizmoType): void {
		if (!this._isNodeFollowingAncestor && !this._followingNodes.length && !this._followingSprites.length) {
			return;
		}

		const worldMatrix = this.node.getWorldMatrix();
		const translation = this.getTranslation();

		// Transformation applied by the gizmo, in world space: world matrix = start world matrix * delta.
		this._inverseStartWorldMatrix.multiplyToRef(worldMatrix, this._delta);

		// The scaling gizmo scales along the local axes of the attached node: world matrix = scaling * start world matrix.
		if (type === "scaling") {
			worldMatrix.multiplyToRef(this._inverseStartWorldMatrix, this._matrix);
			this._ratio.set(this._matrix.m[0], this._matrix.m[5], this._matrix.m[10]);
		}

		if (this._isNodeFollowingAncestor) {
			this._setTransform(this.node, this.startTransforms.get(this.node)!);
		}

		this._followingNodes.forEach((node) => this._updateNode(node, type, translation));
		this._followingSprites.forEach((sprite) => this._updateSprite(sprite, type, translation));

		// The gizmo reads the world matrix of the attached node on the next drag event: compute it now that its ancestor moved.
		if (this._isNodeFollowingAncestor) {
			const nodes: Node[] = [];
			for (let node: Node | null = this.node; node; node = node.parent) {
				nodes.unshift(node);
			}

			nodes.forEach((node) => node.computeWorldMatrix(true));
		}
	}

	private _updateNode(node: Node, type: GizmoType, translation: Vector3): void {
		const transform = this.startTransforms.get(node) as IOldNodeHierarchyConfiguration;
		const parentInverseMatrix = this._parentInverseMatrices.get(node)!;

		// Only the position changes while translating: avoids float drifts on the rotation and scaling.
		if (type === "position") {
			if (transform.position) {
				Vector3.TransformNormalToRef(translation, parentInverseMatrix, this._vector);
				node["position"].copyFrom(transform.position).addInPlace(this._vector);
			}

			return;
		}

		// World matrix of the node transformed by the gizmo, expressed in the space of its parent.
		const localMatrix = this._worldMatrices.get(node)!.multiplyToRef(this._delta, this._matrix).multiplyToRef(parentInverseMatrix, this._matrix);

		if (type === "rotation") {
			localMatrix.decompose(undefined, this._quaternion, this._vector);

			if (node["rotationQuaternion"]) {
				node["rotationQuaternion"].copyFrom(this._quaternion);
			} else if (transform.rotation && !isArcRotateCamera(node)) {
				this._quaternion.toEulerAnglesToRef(node["rotation"]);
			}
		} else {
			// Scaling each node along its own axes keeps it from being skewed when it is rotated relatively to the attached node.
			localMatrix.getTranslationToRef(this._vector);

			if (transform.scaling) {
				node["scaling"].copyFrom(transform.scaling).multiplyInPlace(this._ratio);
			}
		}

		if (transform.position) {
			node["position"].copyFrom(this._vector);
		}
	}

	private _updateSprite(sprite: Sprite, type: GizmoType, translation: Vector3): void {
		const transform = this.startTransforms.get(sprite) as IGizmoSpriteTransform;

		if (type === "position") {
			sprite.position.copyFrom(transform.position).addInPlace(translation);
			return;
		}

		Vector3.TransformCoordinatesToRef(transform.position, this._delta, sprite.position);

		if (type === "scaling") {
			sprite.width = transform.width * this._ratio.x;
			sprite.height = transform.height * this._ratio.y;
		} else if (this.sprite) {
			sprite.angle = transform.angle + this.sprite.angle - (this.startTransforms.get(this.sprite) as IGizmoSpriteTransform).angle;
		}
	}

	/**
	 * Returns the current transform properties of all the objects changed by the gizmo.
	 */
	public getTransforms(): Map<Node | Sprite, GizmoObjectTransform> {
		const transforms = new Map<Node | Sprite, GizmoObjectTransform>();

		this.objects.forEach((object) => {
			if (isSprite(object)) {
				transforms.set(object, {
					position: object.position.clone(),
					width: object.width,
					height: object.height,
					angle: object.angle,
				});
			} else {
				transforms.set(object, getNodeParentingConfiguration(object));
			}
		});

		return transforms;
	}

	/**
	 * Sets the transform properties of the objects changed by the gizmo, typically for undo/redo.
	 * @param transforms defines the transform properties to set, as returned by `.getTransforms()`.
	 */
	public setTransforms(transforms: Map<Node | Sprite, GizmoObjectTransform>): void {
		transforms.forEach((transform, object) => this._setTransform(object, transform));
	}

	private _setTransform(object: Node | Sprite, transform: GizmoObjectTransform): void {
		if (isSprite(object)) {
			const spriteTransform = transform as IGizmoSpriteTransform;

			object.position.copyFrom(spriteTransform.position);
			object.width = spriteTransform.width;
			object.height = spriteTransform.height;
			object.angle = spriteTransform.angle;
		} else {
			applyNodeParentingConfiguration(object, transform as IOldNodeHierarchyConfiguration);
		}
	}
}
