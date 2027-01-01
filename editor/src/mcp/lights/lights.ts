import { Scene, Node, Light, ShadowGenerator, CascadedShadowGenerator, IShadowLight, DirectionalLight, SpotLight, PointLight } from "babylonjs";
import { setShamashLightConfiguration } from "babylonjs-editor-tools";

import { isClusteredLight } from "../../tools/light/cluster";
import { isGaussianSplattingMesh, isGaussianSplattingPartProxyMesh, isLight } from "../../tools/guards/nodes";

import { addPointLight, addDirectionalLight, addSpotLight, addHemisphericLight } from "../../project/add/light";

import { IMCPActionOptions } from "../action";
import { resolveNode, toNodeSummary, toColor3, toVector3 } from "../tools/resolve";

/**
 * Resolves an optional parent node from the given data.
 */
function resolveOptionalParent(scene: Scene, data: any): Node | undefined {
	if (data.parentId || data.parentName) {
		return resolveNode({ scene, nodeId: data.parentId, nodeName: data.parentName });
	}

	return undefined;
}

/**
 * Creates a light in the scene reusing the editor's "add" functions.
 */
export function createLight(scene: Scene, data: any, options: IMCPActionOptions): any {
	const parent = resolveOptionalParent(scene, data);
	const editor = options.editor;

	let light: Light;
	switch (data.type) {
		case "directional":
			light = addDirectionalLight(editor, parent);
			break;
		case "point":
			light = addPointLight(editor, parent);
			break;
		case "spot":
			light = addSpotLight(editor, parent);
			break;
		case "hemispheric":
			light = addHemisphericLight(editor, parent);
			break;
		default:
			throw new Error(`Unknown light type: ${data.type}`);
	}

	if (data.name) {
		light.name = data.name;
	}

	if (data.position !== undefined && (light as any).position) {
		(light as any).position.copyFrom(toVector3(data.position));
	}

	if (data.direction !== undefined && (light as any).direction) {
		(light as any).direction.copyFrom(toVector3(data.direction));
	}

	if (data.color !== undefined) {
		light.diffuse.copyFrom(toColor3(data.color));
	}

	if (data.intensity !== undefined) {
		light.intensity = data.intensity;
	}

	if (data.range !== undefined && (light instanceof PointLight || light instanceof SpotLight)) {
		light.range = data.range;
	}

	if (data.angle !== undefined && light instanceof SpotLight) {
		light.angle = data.angle;
	}

	options.editor.layout.inspector.forceUpdate();

	return toNodeSummary(light);
}

/**
 * Enables/disables the shadows of a light that is in the ClusteredLightContainer, which draws the shadows of all its lights by itself.
 */
function setClusteredLightShadows(light: Light, data: any, options: IMCPActionOptions): any {
	if (data.enabled && data.generatorType === "cascaded") {
		throw new Error(`Light "${light.name}" is in the clustered light container: a CascadedShadowGenerator can only be created on a directional light.`);
	}

	setShamashLightConfiguration(light as any, {
		generateShadows: data.enabled,
		...(data.mapSize !== undefined && { resolution: data.mapSize }),
		...(data.darkness !== undefined && { darkness: data.darkness }),
	});

	options.editor.layout.inspector.setEditedObject(light);
	options.editor.layout.inspector.forceUpdate();

	return toNodeSummary(light);
}

/**
 * Enables/disables a shadow generator on a light and configures it.
 */
export function setLightShadows(scene: Scene, data: any, options: IMCPActionOptions): any {
	const node = resolveNode({ scene, nodeId: data.nodeId, nodeName: data.nodeName });

	if (!isLight(node)) {
		throw new Error(`Node "${node.name}" is not a light.`);
	}

	if (isClusteredLight(node, options.editor)) {
		return setClusteredLightShadows(node, data, options);
	}

	const light = node as IShadowLight;

	const existing = light.getShadowGenerator();
	if (existing) {
		existing.dispose();
	}

	if (data.enabled) {
		const mapSize = data.mapSize ?? 1024;
		const generatorType = data.generatorType ?? "classic";

		if (generatorType === "cascaded" && !(light instanceof DirectionalLight)) {
			throw new Error(
				`A CascadedShadowGenerator can only be created on a directional light. Light "${light.name}" is a ${(light as Light).getClassName()}. ` +
					`Use generatorType "classic" instead, or change the light to a directional light.`
			);
		}

		const generator = generatorType === "cascaded" ? new CascadedShadowGenerator(mapSize, light as DirectionalLight, true) : new ShadowGenerator(mapSize, light, true);

		if (generator instanceof CascadedShadowGenerator) {
			generator.lambda = data.lambda ?? 1;
			generator.depthClamp = true;
			generator.autoCalcDepthBounds = true;
			generator.autoCalcDepthBoundsRefreshRate = 60;

			if (data.numCascades !== undefined) {
				generator.numCascades = data.numCascades;
			}
		}

		if (!(light instanceof PointLight)) {
			generator.usePercentageCloserFiltering = true;
			generator.filteringQuality = ShadowGenerator.QUALITY_HIGH;
		}

		generator.transparencyShadow = true;
		generator.enableSoftTransparentShadow = true;

		if (data.useBlurExponentialShadowMap !== undefined) {
			generator.useBlurExponentialShadowMap = data.useBlurExponentialShadowMap;
		}

		if (data.darkness !== undefined) {
			generator.setDarkness(data.darkness);
		}

		generator.getShadowMap()?.renderList?.push(...scene.meshes.filter((m) => !isGaussianSplattingPartProxyMesh(m) && !isGaussianSplattingMesh(m)));
	}

	options.editor.layout.inspector.setEditedObject(node);
	options.editor.layout.inspector.forceUpdate();

	return toNodeSummary(node);
}

/**
 * Removes the shadow generator (if any) from a light, so it stops casting shadows.
 * After this, the light can be moved into the ClusteredLightContainer for performance.
 */
export function removeLightShadows(scene: Scene, data: any, options: IMCPActionOptions): any {
	const node = resolveNode({ scene, nodeId: data.nodeId, nodeName: data.nodeName });

	if (!isLight(node)) {
		throw new Error(`Node "${node.name}" is not a light.`);
	}

	if (isClusteredLight(node, options.editor)) {
		return setClusteredLightShadows(node, { enabled: false }, options);
	}

	const light = node as IShadowLight;

	const generator = light.getShadowGenerator();
	if (generator) {
		generator.dispose();
	}

	options.editor.layout.inspector.setEditedObject(node);
	options.editor.layout.inspector.forceUpdate();

	return toNodeSummary(node);
}

/**
 * Creates the scene's ClusteredLightContainer (or returns the existing one).
 * The container is always present in the editor preview, so this returns its summary.
 */
export function createClusteredLightContainer(_scene: Scene, _data: any, options: IMCPActionOptions): any {
	const container = options.editor.layout.preview.clusteredLightContainer;

	options.editor.layout.graph.refresh().then(() => {
		options.editor.layout.graph.setSelectedNode(container);
	});
	options.editor.layout.inspector.setEditedObject(container);

	return toNodeSummary(container);
}

/**
 * Moves a light that has no shadow generator into the scene's ClusteredLightContainer.
 */
export function addLightToClusteredContainer(scene: Scene, data: any, options: IMCPActionOptions): any {
	const node = resolveNode({ scene, nodeId: data.nodeId, nodeName: data.nodeName });

	if (!isLight(node)) {
		throw new Error(`Node "${node.name}" is not a light.`);
	}

	const light = node as Light;

	if (light.getShadowGenerator()) {
		throw new Error(
			`Light "${light.name}" has a shadow generator and cannot be added to the clustered light container. ` +
				`Call \`remove_light_shadows\` first, then \`set_light_shadows\` once the light is in the container.`
		);
	}

	if (light instanceof DirectionalLight || light instanceof SpotLight) {
		// These are still supported as clustered lights in Babylon, fall through.
	}

	options.editor.layout.preview.clusteredLightContainer.addLight(light);

	options.editor.layout.graph.refresh().then(() => {
		options.editor.layout.graph.setSelectedNode(light);
	});
	options.editor.layout.inspector.setEditedObject(light);

	return toNodeSummary(light);
}

/**
 * Removes a light from the scene's ClusteredLightContainer.
 * The light is automatically added back to the scene as a regular light.
 */
export function removeLightFromClusteredContainer(scene: Scene, data: any, options: IMCPActionOptions): any {
	const node = resolveNode({ scene, nodeId: data.nodeId, nodeName: data.nodeName });

	if (!isLight(node)) {
		throw new Error(`Node "${node.name}" is not a light.`);
	}

	const light = node as Light;
	const container = options.editor.layout.preview.clusteredLightContainer;

	if (!container.lights.includes(light)) {
		throw new Error(`Light "${light.name}" is not part of the clustered light container.`);
	}

	container.removeLight(light);

	options.editor.layout.graph.refresh().then(() => {
		options.editor.layout.graph.setSelectedNode(light);
	});
	options.editor.layout.inspector.setEditedObject(light);

	return toNodeSummary(light);
}
