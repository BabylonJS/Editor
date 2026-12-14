import { BoundingBox, BoundingInfo, BoundingSphere, Mesh, Scene, SubMesh } from "babylonjs";

/**
 * Defines a number that changes each time one of the tracked bounding volumes is modified other than by moving its mesh. @see trackBoundingInfo
 */
export let boundingVolumesVersion = 0;

const trackedVolumes = new WeakSet<BoundingBox | BoundingSphere>();

/**
 * Updates "boundingVolumesVersion" each time the given bounding box or bounding sphere is modified. Others are used by the engine each frame, typically by the
 * cascaded shadow maps.
 */
export function trackBoundingInfo(boundingInfo: BoundingInfo): void {
	trackedVolumes.add(boundingInfo.boundingBox);
	trackedVolumes.add(boundingInfo.boundingSphere);
}

let isEngineExtended = false;

/**
 * Allows the engine to not evaluate all the meshes each frame. Two of its methods suppose that it is always the case to draw the instances in the render targets,
 * typically in the shadow maps. What is drawn doesn't change otherwise.
 */
export function extendEngine(): void {
	if (isEngineExtended) {
		return;
	}

	isEngineExtended = true;

	for (const prototype of [BoundingBox.prototype, BoundingSphere.prototype]) {
		const reConstruct = prototype.reConstruct;

		prototype.reConstruct = function (...args): void {
			if (trackedVolumes.has(this)) {
				++boundingVolumesVersion;
			}

			reConstruct.apply(this, args);
		};
	}

	// The levels of detail of the meshes that have not been evaluated are selected when drawing the render targets, which must not forget the instances that are
	// about to be drawn on screen.
	const preActivate = Mesh.prototype._preActivate;

	Mesh.prototype._preActivate = function (): Mesh {
		return this.getScene()._isInIntermediateRendering() ? this : preActivate.call(this);
	};

	// When a single instance must be drawn in a render target, it is only drawn in its first layer: first cascade of the directional lights, first face of the
	// point lights.
	const registerInstanceForRenderId = Mesh.prototype._registerInstanceForRenderId;

	Mesh.prototype._registerInstanceForRenderId = function (instance, renderId): Mesh {
		registerInstanceForRenderId.call(this, instance, renderId);

		const visibleInstances = this._getInstanceDataStorage().visibleInstances;
		if (visibleInstances?.intermediateDefaultRenderId === -1 && this.getScene()._isInIntermediateRendering()) {
			visibleInstances.intermediateDefaultRenderId = renderId;
		}

		return this;
	};
}

function getRenderingOrder(subMesh: SubMesh): number {
	const mesh = subMesh.getMesh();
	return mesh.material?.uniqueId ?? mesh.uniqueId;
}

/**
 * Makes the order in which the meshes of the given scene are drawn independent from the other meshes being drawn.
 *
 * The engine sorts them by material but compares the meshes themselves as soon as one of them doesn't have a material: the result of the sort is then unpredictable
 * and changes each time a mesh appears or disappears. When surfaces are exactly at the same place, the order decides the one that is visible. Nothing changes for
 * the other scenes, nor for the ones having their own order.
 */
export function stabilizeRenderingOrder(scene: Scene): void {
	const manager = scene.renderingManager as any;
	if (manager._customOpaqueSortCompareFn[0] || manager._customAlphaTestSortCompareFn[0]) {
		return;
	}

	const compare = (a: SubMesh, b: SubMesh): number => getRenderingOrder(a) - getRenderingOrder(b);
	scene.setRenderingOrder(0, compare, compare, manager._customTransparentSortCompareFn[0]);
}
