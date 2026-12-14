import { AbstractMesh, Camera, CascadedShadowGenerator, InstancedMesh, MultiMaterial, Observer, Scene } from "babylonjs";

import { isCascadedShadowGenerator } from "../../guards/shadows";

/**
 * Defines the order of magnitude, in microseconds, of what a caster costs. Only the proportions between them matter.
 * @see "cullCascades" for more information.
 */
const prepareCost = 0.25;
const drawCallCost = 2;
const triangleCost = 0.0002;

/**
 * Defines how many times the shadow map is rendered normally, when culling its casters is not worth it, before trying again.
 */
const pauseLength = 30;

/**
 * Defines the values saved for each caster: center and half size of its world bounding box then cost of drawing it.
 */
const stride = 7;

const sceneObservers = new WeakMap<Scene, Observer<Camera>>();

/**
 * Returns whether the given mesh is drawn inside its bounding box. It is not the case of the meshes deformed on the GPU
 * (skeletons, morph targets, etc.) and of the ones which bounding box is not kept up to date.
 */
function isDrawnInsideBoundingBox(mesh: AbstractMesh): boolean {
	const source = (mesh as InstancedMesh).sourceMesh ?? mesh;
	if (source.skeleton || source.morphTargetManager || source.bakedVertexAnimationManager || source.hasThinInstances) {
		return false;
	}

	if (mesh.doNotSyncBoundingInfo || mesh.alwaysSelectAsActiveMesh) {
		return false;
	}

	const material = mesh.material;
	return !material?.shadowDepthWrapper && !(material as MultiMaterial | null)?.subMaterials?.some((subMaterial) => subMaterial?.shadowDepthWrapper);
}

/**
 * Saves, in "casters" and "values", the meshes of the given render list that are drawn in the shadow map.
 */
function saveCasters(renderList: readonly AbstractMesh[], count: number, normalBias: number, casters: AbstractMesh[], values: Float64Array): void {
	let length = 0;
	let index = 0;

	for (let i = 0; i < count; ++i) {
		const mesh = renderList[i];
		if (!mesh || mesh.isBlocked || !mesh.isEnabled() || !mesh.isVisible || !mesh.subMeshes) {
			continue;
		}

		// Shadows are drawn using the world matrix of the current frame, even for the meshes that are not active.
		mesh.computeWorldMatrix();

		const { centerWorld, extendSizeWorld } = mesh.getBoundingInfo().boundingBox;

		// The levels of detail share the bounding box of their mesh but can go slightly out of it.
		const margin = isDrawnInsideBoundingBox(mesh) ? Math.max(extendSizeWorld.x, extendSizeWorld.y, extendSizeWorld.z) * 0.02 + normalBias : Infinity;

		values[index] = centerWorld.x;
		values[index + 1] = centerWorld.y;
		values[index + 2] = centerWorld.z;
		values[index + 3] = extendSizeWorld.x + margin;
		values[index + 4] = extendSizeWorld.y + margin;
		values[index + 5] = extendSizeWorld.z + margin;
		// Instances are drawn by the draw call of their source.
		values[index + 6] = (mesh.isAnInstance ? 0 : drawCallCost) + (mesh.getTotalIndices() / 3) * triangleCost;

		casters[length++] = mesh;
		index += stride;
	}

	casters.length = length;
}

/**
 * Saves, in "cascades", the casters touching the area covered by each cascade as seen from the light.
 * The depth is not tested on purpose: what stands between the light and a cascade casts shadows in it as well.
 * @returns whether using these lists is faster than drawing all the casters in all the cascades. Babylon.js prepares the casters
 * once when they are the same for all the cascades: with a lot of light instances, preparing them for each cascade can cost more
 * than drawing them.
 */
function cullCascades(generator: CascadedShadowGenerator, casters: AbstractMesh[], values: Float64Array, cascades: AbstractMesh[][]): boolean {
	let kept = 0;
	let saved = 0;

	for (let cascadeIndex = 0; cascadeIndex < generator.numCascades; ++cascadeIndex) {
		const m = generator.getCascadeTransformMatrix(cascadeIndex)!.asArray();
		const cascade = (cascades[cascadeIndex] ??= []);

		let length = 0;

		for (let i = 0, index = 0; i < casters.length; ++i, index += stride) {
			const x = values[index];
			const y = values[index + 1];
			const z = values[index + 2];
			const sizeX = values[index + 3];
			const sizeY = values[index + 4];
			const sizeZ = values[index + 5];

			const left = Math.abs(x * m[0] + y * m[4] + z * m[8] + m[12]) - (sizeX * Math.abs(m[0]) + sizeY * Math.abs(m[4]) + sizeZ * Math.abs(m[8]));
			const top = Math.abs(x * m[1] + y * m[5] + z * m[9] + m[13]) - (sizeX * Math.abs(m[1]) + sizeY * Math.abs(m[5]) + sizeZ * Math.abs(m[9]));

			// A cascade covers [-1, 1] on both axes. "NaN", coming from infinite sizes, is never greater than 1.
			if (left > 1 || top > 1) {
				saved += values[index + 6];
				continue;
			}

			cascade[length++] = casters[i];
		}

		cascade.length = length;
		kept += length;
	}

	return saved > (kept - casters.length) * prepareCost;
}

/**
 * Configures the shadow map of the given generator to draw, in each cascade, only the casters that can be in it.
 */
function configureCascadedShadowMap(generator: CascadedShadowGenerator): void {
	const shadowMap = generator.getShadowMap();
	if (!shadowMap || shadowMap.getCustomRenderList) {
		return;
	}

	const casters: AbstractMesh[] = [];
	const cascades: AbstractMesh[][] = [];

	let values = new Float64Array(0);
	let culled = false;
	let pause = 0;

	shadowMap.getCustomRenderList = (cascadeIndex, renderList, count) => {
		if (!renderList || !shadowMap.renderList) {
			return null;
		}

		// Cascades are drawn one after the other, starting from the first one: everything is done once for all of them.
		if (cascadeIndex === 0 && --pause < 0) {
			if (values.length < count * stride) {
				values = new Float64Array(count * stride * 2);
			}

			saveCasters(renderList as AbstractMesh[], count, generator.normalBias, casters, values);
			culled = cullCascades(generator, casters, values, cascades);

			if (!culled) {
				pause = pauseLength;
				casters.length = cascades.length = 0;
			}
		}

		return culled ? cascades[cascadeIndex] : null;
	};
}

/**
 * Draws, in each cascade of the cascaded shadow maps of the given scene, only the meshes that can cast a shadow in it.
 *
 * Babylon.js draws all the casters of the light in all the cascades each time the shadow map is refreshed, although each
 * cascade covers only a part of the scene. Shadows are exactly the same, there is just less work to do to get them.
 *
 * Shadow maps are checked each time a camera is about to render as Babylon.js creates a new one when the size, the filter
 * or the number of cascades changes. Shadow maps having their own "getCustomRenderList" are left untouched. Calling this
 * function multiple times for the same scene has no effect.
 * @param scene defines the reference to the scene to configure its cascaded shadow maps.
 */
export function enableCascadedShadowsCulling(scene: Scene): void {
	if (sceneObservers.has(scene)) {
		return;
	}

	const observer = scene.onBeforeCameraRenderObservable.add(() => {
		scene.lights.forEach((light) => {
			light.getShadowGenerators()?.forEach((generator) => {
				if (isCascadedShadowGenerator(generator)) {
					configureCascadedShadowMap(generator);
				}
			});
		});
	});

	sceneObservers.set(scene, observer);

	scene.onDisposeObservable.addOnce(() => sceneObservers.delete(scene));
}
