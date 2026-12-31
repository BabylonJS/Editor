import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";

import { shamashDefine, shamashFunctions, shamashFunctionsWGSL, shamashVersionMark } from "./shadow-functions";

/**
 * Edits the source of an include of Babylon.js. Returns null in case it isn't the one that is expected.
 */
type ShaderPatch = (source: string, includes: Readonly<Record<string, string>>) => string | null;

interface IShaderEdit {
	/**
	 * Defines the text to find. It must be found exactly once.
	 */
	find: string;
	/**
	 * Defines the text to put in its place.
	 */
	replace: string;
}

/**
 * Replaces all the given texts. Returns null in case one of them is not found, or found more than once.
 */
function edit(source: string, edits: readonly IShaderEdit[]): string | null {
	for (const { find, replace } of edits) {
		const first = source.indexOf(find);
		if (first === -1 || source.indexOf(find, first + find.length) !== -1) {
			return null;
		}

		source = source.slice(0, first) + replace + source.slice(first + find.length);
	}

	return source;
}

const resetResult = `
result.diffuse=vec3(0.0);
#ifdef SPECULARTERM
result.specular=vec3(0.0);
#endif
`;

const resetPbrResult = `${resetResult}#ifdef SS_TRANSLUCENCY
result.diffuseTransmission=vec3(0.0);
#endif
#ifdef CLEARCOAT
result.clearCoat=vec4(0.0);
#endif
#ifdef SHEEN
result.sheen=vec3(0.0);
#endif
`;

/**
 * Returns the function of Babylon.js that computes the lights of the container, with the shadows. The original one remains as it is, for
 * the lights that generate none.
 */
function getShadowedFunction(source: string, edits: readonly IShaderEdit[]): string | null {
	const name = "lightingInfo computeClusteredLighting(";
	const end = "return result;}";

	const first = source.indexOf(name);
	const last = source.indexOf(end, first);
	if (first === -1 || last === -1 || source.indexOf(name, first + name.length) !== -1) {
		return null;
	}

	return edit(source.slice(first, last + end.length), [
		{ find: name, replace: "lightingInfo computeShamashLighting(\nhighp sampler2DArrayShadow shamashAtlas,\nvec3 shamashInfo,\nvec3 shamashPosition," },
		...edits,
	]);
}

/**
 * Returns the code that computes what reaches the surface of a light, and that skips the light when nothing does. Only its position is
 * needed: all the rest is read after, for the lights that are not skipped. Those that are behind the surface are only seen through the
 * translucent materials.
 */
function getLookUp(isWGSL: boolean, normal: string): string {
	const [vector, side, scalar] = isWGSL ? ["let", "var", "let"] : ["vec3", "vec3", "float"];
	const index = `batchOffset+maskOffset+${isWGSL ? "trailing" : "position"}`;
	const position = isWGSL ? `textureLoad(lightDataTexture,vec2u(0u,${index}),0)` : `texelFetch(lightDataTexture,ivec2(0,${index}),0)`;
	const atlas = isWGSL ? "shadowTexture{X},shadowTexture{X}Sampler,light{X}.shadowsInfo.xyz" : "shamashAtlas,shamashInfo";

	return `
${vector} shamashWay=${position}.xyz-shamashPosition;
${side} shamashSide=shamashFacing;
#ifdef SS_TRANSLUCENCY
if (dot(shamashSide,shamashWay)<0.0) {shamashSide=-shamashSide;}
#elif !defined(CLEARCOAT)
if (dot(${normal},shamashWay)<=0.0) {continue;}
#endif
${scalar} shamashLight=getShamashLight(lightDataTexture,${atlas},${index},-shamashWay,shamashSide);
#ifndef CLEARCOAT
if (shamashLight<=0.0) {continue;}
#endif
`;
}

const light = "ClusteredLight light=getClusteredLight(lightDataTexture,batchOffset+maskOffset+position);";
const lightWGSL = "let light=getClusteredLight(lightDataTexture,batchOffset+maskOffset+trailing);";

const lightResult = "lightingInfo result;";
const pbrRoughness = "preInfo.roughness=adjustRoughnessFromLightProperties(reflectivityOut.roughness,";

const patches: Record<string, ShaderPatch> = {
	clusteredLightingFunctions: (source, { lightsFragmentFunctions }) => {
		// The node materials keep the text of the include that contains the original function from the time they are built. This one,
		// which it includes, is read each time a material is compiled.
		const shadowed = getShadowedFunction(lightsFragmentFunctions ?? "", [
			{ find: lightResult, replace: `${lightResult}${resetResult}vec3 shamashFacing=getShamashFacing(shamashPosition,viewDirectionW);` },
			{ find: light, replace: `${getLookUp(false, "vNormal")}${light}` },
			{ find: "result.diffuse+=info.diffuse;", replace: "result.diffuse+=info.diffuse*shamashLight;" },
			{ find: "result.specular+=info.specular;", replace: "result.specular+=info.specular*shamashLight;" },
		]);

		return shadowed ? `${source}${shamashFunctions}\n#if defined(${shamashDefine}) && !defined(PBR)\n${shadowed}\n#endif\n` : null;
	},

	pbrClusteredLightingFunctions: (source) => {
		const start = "float NdotV=absEps(dot(N,V));";

		const shadowed = getShadowedFunction(source, [
			{ find: start, replace: `${start}vec3 shamashFacing=getShamashFacing(shamashPosition,V);` },
			{ find: lightResult, replace: `${lightResult}${resetPbrResult}` },
			{ find: light, replace: `${getLookUp(false, "N")}${light}` },
			{ find: pbrRoughness, replace: `preInfo.attenuation*=shamashLight;${pbrRoughness}` },
		]);

		return shadowed ? edit(source, [{ find: "return result;}\n#endif", replace: `return result;}\n#ifdef ${shamashDefine}\n${shadowed}\n#endif\n#endif` }]) : null;
	},

	lightFragment: (source) => {
		const shadowed = `info=
#ifdef ${shamashDefine}{X}
computeShamashLighting(
shadowTexture{X},
light{X}.shadowsInfo.xyz,
vPositionW,
#else
computeClusteredLighting(
#endif
`;

		return edit(source, [
			{ find: "info=computeClusteredLighting(\nlightDataTexture{X},", replace: `${shadowed}lightDataTexture{X},` },
			{ find: "info=computeClusteredLighting(lightDataTexture{X},", replace: `${shadowed}lightDataTexture{X},` },
		]);
	},

	lightUboDeclaration: (source) => {
		const textures = "uniform sampler2D lightDataTexture{X};uniform highp sampler2D tileMaskTexture{X};";
		return edit(source, [{ find: textures, replace: `${textures}\n#ifdef ${shamashDefine}{X}\nuniform highp sampler2DArrayShadow shadowTexture{X};\n#endif` }]);
	},

	lightFragmentDeclaration: (source) => {
		const textures = "uniform sampler2D lightDataTexture{X};uniform highp sampler2D tileMaskTexture{X};";
		const shadowed = `\n#ifdef ${shamashDefine}{X}\nuniform highp sampler2DArrayShadow shadowTexture{X};uniform vec4 shadowsInfo{X};\n#endif`;
		return edit(source, [{ find: textures, replace: `${textures}${shadowed}` }]);
	},
};

const patchesWGSL: Record<string, ShaderPatch> = {
	clusteredLightingFunctions: (source) => source + shamashFunctionsWGSL,

	pbrClusteredLightingFunctions: (source) => {
		const start = "let NdotV=absEps(dot(N,V));";
		const declaration = `${start}\n#ifdef ${shamashDefine}{X}\nlet shamashPosition=posW;let shamashFacing=getShamashFacing(posW,V);\n#endif\n`;

		return edit(source, [
			{ find: start, replace: declaration },
			{ find: lightWGSL, replace: `\n#ifdef ${shamashDefine}{X}${getLookUp(true, "N")}#endif\n${lightWGSL}` },
			{ find: pbrRoughness, replace: `\n#ifdef ${shamashDefine}{X}\npreInfo.attenuation*=shamashLight;\n#endif\n${pbrRoughness}` },
		]);
	},

	clusteredLightingCompute: (source) => {
		const start = "glossiness: f32\n)->lightingInfo {var result: lightingInfo;";
		const declaration = `glossiness: f32
#ifdef ${shamashDefine}{X}
,shamashPosition: vec3f
#endif
)->lightingInfo {var result: lightingInfo;
#ifdef ${shamashDefine}{X}
let shamashFacing=getShamashFacing(shamashPosition,viewDirectionW);
#endif
`;

		const add = "result.diffuse+=info.diffuse;";
		const shade = `
#ifdef ${shamashDefine}{X}
info.diffuse*=shamashLight;
#ifdef SPECULARTERM
info.specular*=shamashLight;
#endif
#endif
`;

		return edit(source, [
			{ find: start, replace: declaration },
			{ find: lightWGSL, replace: `\n#ifdef ${shamashDefine}{X}${getLookUp(true, "vNormal")}#endif\n${lightWGSL}` },
			{ find: add, replace: `${shade}${add}` },
		]);
	},

	lightFragment: (source) => {
		// The node materials give their own name to the position, but only in this include.
		const call = "(lightDataTexture{X},viewDirectionW,normalW,light{X}.vLightData,vec2u(light{X}.vSliceRanges[sliceIndex].xy),glossiness";
		return edit(source, [{ find: `${call});`, replace: `${call}\n#ifdef ${shamashDefine}{X}\n,fragmentInputs.vPositionW\n#endif\n);` }]);
	},

	lightUboDeclaration: (source) => {
		const textures = "var lightDataTexture{X}: texture_2d<f32>;var<storage,read> tileMaskBuffer{X}: array<u32>;";
		const shadowed = `\n#ifdef ${shamashDefine}{X}\nvar shadowTexture{X}Sampler: sampler_comparison;var shadowTexture{X}: texture_depth_2d_array;\n#endif`;
		return edit(source, [{ find: textures, replace: `${textures}${shadowed}` }]);
	},
};

/**
 * Edits the sources of the includes of Babylon.js for the materials to read the shadows. Nothing is edited in case one of them is not
 * as expected, which can only happen with a version of Babylon.js that is not supported.
 * @param includes defines the sources of the includes, by name. Edited in place.
 * @param shaderLanguage defines the language of the sources.
 * @returns the names of the includes that are not as expected.
 */
export function patchLightIncludes(includes: Record<string, string>, shaderLanguage: ShaderLanguage): string[] {
	if (includes.clusteredLightingFunctions?.includes(shamashDefine)) {
		// Already done by another copy of this module: the sources of Babylon.js are shared by all of them.
		return [];
	}

	const unexpected: string[] = [];
	const patched: Record<string, string> = {};

	for (const [name, patch] of Object.entries(shaderLanguage === ShaderLanguage.WGSL ? patchesWGSL : patches)) {
		const source = includes[name] ? patch(includes[name], includes) : null;
		if (source) {
			patched[name] = source;
		} else {
			unexpected.push(name);
		}
	}

	if (!unexpected.length) {
		Object.assign(includes, patched);
	}

	return unexpected;
}

/**
 * Returns wether or not the sources of the includes were already edited by another version of this module: they read something else than
 * what this one writes.
 * @param includes defines the sources of the includes, by name.
 */
export function isPatchedByAnotherVersion({ clusteredLightingFunctions }: Record<string, string>): boolean {
	return !!clusteredLightingFunctions?.includes(shamashDefine) && !clusteredLightingFunctions.includes(shamashVersionMark);
}

const installations: Partial<Record<ShaderLanguage, Promise<boolean>>> = {};

/**
 * Has the shaders of the materials able to read the shadows of the lights of the clustered light container. The shaders that are already
 * compiled are not modified. Calling this function multiple times for the same language has no effect.
 * @param shaderLanguage defines the language of the shaders.
 * @returns true in case the shadows are available.
 */
export function installShamashLightShaders(shaderLanguage: ShaderLanguage): Promise<boolean> {
	return (installations[shaderLanguage] ??= install(shaderLanguage));
}

async function install(shaderLanguage: ShaderLanguage): Promise<boolean> {
	// The includes are in the store only once something that uses them has been compiled.
	if (shaderLanguage === ShaderLanguage.WGSL) {
		await Promise.all([
			import("@babylonjs/core/ShadersWGSL/ShadersInclude/clusteredLightingFunctions"),
			import("@babylonjs/core/ShadersWGSL/ShadersInclude/pbrClusteredLightingFunctions"),
			import("@babylonjs/core/ShadersWGSL/ShadersInclude/clusteredLightingCompute"),
			import("@babylonjs/core/ShadersWGSL/ShadersInclude/lightFragment"),
			import("@babylonjs/core/ShadersWGSL/ShadersInclude/lightUboDeclaration"),
		]);
	} else {
		await Promise.all([
			import("@babylonjs/core/Shaders/ShadersInclude/clusteredLightingFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/pbrClusteredLightingFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightsFragmentFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightFragment"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightUboDeclaration"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightFragmentDeclaration"),
		]);
	}

	const includes = shaderLanguage === ShaderLanguage.WGSL ? ShaderStore.IncludesShadersStoreWGSL : ShaderStore.IncludesShadersStore;
	if (isPatchedByAnotherVersion(includes)) {
		console.warn(
			"Shamash: the lights of the clustered light container can't generate shadows because another version of babylonjs-editor-tools is already in use. Make sure the project uses the same version as the editor."
		);
		return false;
	}

	const unexpected = patchLightIncludes(includes, shaderLanguage);
	if (unexpected.length) {
		console.warn(`Shamash: the lights of the clustered light container can't generate shadows with this version of Babylon.js (${unexpected.join(", ")}).`);
	}

	return unexpected.length === 0;
}
