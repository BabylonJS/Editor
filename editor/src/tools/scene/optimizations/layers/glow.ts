import { AbstractMesh, BaseTexture, Color3, Color4, Constants, GlowLayer, Nullable, Observable, Scene, SubMesh } from "babylonjs";

import { getDrawnMesh } from "./drawn-mesh";

/**
 * Defines what is needed from the glow layers and is private in the engine.
 */
interface IGlowLayerInternals {
	neutralColor: Color4;
	customEmissiveColorSelector: unknown;
	customEmissiveTextureSelector: unknown;
	_options: { alphaBlendingMode: number };
	_mainTextureDesiredSize: { width: number; height: number };
	_mainTextureCreatedSize: { width: number; height: number };
	_setMainTextureSize(): void;
	_useMeshMaterial(mesh: AbstractMesh): boolean;
	onBeforeRenderMeshToEffect: Observable<AbstractMesh>;
	onAfterRenderMeshToEffect: Observable<AbstractMesh>;
}

/**
 * Defines what is read by the glow layers from any kind of material.
 */
interface IGlowingMaterial {
	emissiveColor?: Color3;
	emissiveIntensity?: number;
	emissiveTexture?: Nullable<BaseTexture>;
}

/**
 * Returns whether the given layer only adds the light of the meshes that glow to the image, which is what it does by default.
 */
function isOnlyAddingLight(layer: IGlowLayerInternals): boolean {
	const { neutralColor, _options, customEmissiveColorSelector, customEmissiveTextureSelector, onBeforeRenderMeshToEffect, onAfterRenderMeshToEffect } = layer;

	return (
		_options.alphaBlendingMode === Constants.ALPHA_ADD &&
		!(neutralColor.r || neutralColor.g || neutralColor.b) &&
		!(customEmissiveColorSelector || customEmissiveTextureSelector) &&
		!(onBeforeRenderMeshToEffect.hasObservers() || onAfterRenderMeshToEffect.hasObservers())
	);
}

/**
 * Returns whether the given layer must be rendered to have the size of the screen: the engine updates it once it is.
 */
function hasSizeChanged(layer: IGlowLayerInternals): boolean {
	const { _mainTextureDesiredSize: desiredSize, _mainTextureCreatedSize: createdSize } = layer;
	layer._setMainTextureSize();

	return desiredSize.width !== createdSize.width || desiredSize.height !== createdSize.height;
}

function isSubMeshGlowing(subMesh: SubMesh): boolean {
	const material = subMesh.getMaterial() as Nullable<IGlowingMaterial>;
	const color = material?.emissiveColor;

	return !!color && !!(color.r || color.g || color.b) && material.emissiveIntensity !== 0 && material.emissiveTexture?.level !== 0;
}

/**
 * Returns whether something glows among the meshes that are about to be drawn. They are black in the layer otherwise.
 */
function isSomethingGlowing(scene: Scene, layer: GlowLayer): boolean {
	const { data, length } = scene.getActiveMeshes();

	for (let i = 0; i < length; ++i) {
		const mesh = getDrawnMesh(data[i], scene.activeCamera!);

		// The meshes that are drawn using their own material can have any color.
		const isGlowing = (layer as unknown as IGlowLayerInternals)._useMeshMaterial(mesh) || mesh.subMeshes?.some(isSubMeshGlowing);
		if (isGlowing && layer.hasMesh(mesh)) {
			return true;
		}
	}

	return false;
}

const scenes = new WeakSet<Scene>();

/**
 * Stops rendering the glow layers of the given scene while nothing glows on the screen. What is on screen doesn't change.
 *
 * Babylon.js draws all the visible meshes a second time in each glow layer, in black when they don't have any emissive color, then blurs the result.
 * Calling this function multiple times for the same scene has no effect.
 * @param scene defines the reference to the scene having the glow layers.
 */
export function enableGlowLayersCulling(scene: Scene): void {
	if (scenes.has(scene)) {
		return;
	}

	scenes.add(scene);

	// The identifier of the last frame for which each layer is known to have nothing to add.
	const uselessFrameIds = new WeakMap<GlowLayer, number>();

	scene.onAfterActiveMeshesEvaluationObservable.add(() => {
		for (const layer of scene.effectLayers ?? []) {
			if (layer.getClassName() !== "GlowLayer" || !layer.isEnabled) {
				continue;
			}

			const glowLayer = layer as GlowLayer;
			const internals = glowLayer as unknown as IGlowLayerInternals;

			if (!uselessFrameIds.has(glowLayer)) {
				const shouldRender = glowLayer.shouldRender;
				glowLayer.shouldRender = () => uselessFrameIds.get(glowLayer) !== scene.getFrameId() && shouldRender.call(glowLayer);
			}

			const isUseless = isOnlyAddingLight(internals) && !isSomethingGlowing(scene, glowLayer) && !hasSizeChanged(internals);
			uselessFrameIds.set(glowLayer, isUseless ? scene.getFrameId() : -1);
		}
	});
}
