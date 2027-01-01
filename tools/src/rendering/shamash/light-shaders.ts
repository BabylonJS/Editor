import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import type { ThinEngine } from "@babylonjs/core/Engines/thinEngine";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";

import {
	shamashBoundedLoopsDefine,
	shamashCutoffDefine,
	shamashDefine,
	shamashDiffuseFunctions,
	shamashFunctions,
	shamashFunctionsWGSL,
	shamashLampsBufferName,
	shamashLampsDefine,
	shamashLightDeclarationWGSL,
	shamashMirrorFunctions,
	shamashMirrorFunctionsWGSL,
	shamashMirrorStart,
	shamashSlicePacking,
	shamashTransparencyDefine,
	shamashVersionMark,
} from "./shadow-functions";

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
 * Returns wether or not the loops over the lights must have a number of iterations that is known, which only matters for WebGL on Metal: the
 * browsers write to the memory at each iteration of the loops whose end is not known, for the GPU not to be stuck by those that have none.
 * Because of that the GPU also computes all that is hidden by something else, and the lights cost three to four times as much.
 * @param engine defines the reference to the engine that compiles the shaders.
 */
export function needsShamashBoundedLoops(engine: AbstractEngine): boolean {
	return !engine.isWebGPU && /Metal|^Apple GPU/.test((engine as ThinEngine).getGlInfo().renderer);
}

/**
 * Writes the loops of the function of Babylon.js that computes the lights of the container with a number of iterations that is known, for the
 * materials that ask for it. The same lights are computed, in the same order.
 */
function boundLoops(source: string): string | null {
	const bound = (loop: string, bounded: string): IShaderEdit => ({ find: loop, replace: `\n#ifdef ${shamashBoundedLoopsDefine}\n${bounded}\n#else\n${loop}\n#endif\n` });

	return edit(source, [
		bound(
			"for (int i=batchRange.x; i<=batchRange.y; i+=1) {",
			"for (int shamashBatch=0; shamashBatch<1024; ++shamashBatch) {if (batchRange.x+shamashBatch>batchRange.y) {break;}"
		),
		bound("while (mask != 0u) {", "for (int shamashBit=0; shamashBit<CLUSTLIGHT_BATCH; ++shamashBit) {if (mask==0u) {break;}"),
	]);
}

/**
 * Returns the functions that go through the lights of the container as Shamash does, made from the one of Babylon.js: the first one for the lights
 * that generate shadows, the second one for the containers that have none and for the meshes that don't receive them. The original one remains for
 * the containers that are not a Shamash.
 * @param source defines the source that contains the function of Babylon.js.
 * @param getEdits defines the function that returns the edits that make one of the two functions from the one of Babylon.js.
 */
function getLoops(source: string, getEdits: (hasShadows: boolean) => IShaderEdit[]): string | null {
	const name = "lightingInfo computeClusteredLighting(";
	const end = "return result;}";

	const first = source.indexOf(name);
	const last = source.indexOf(end, first);
	if (first === -1 || last === -1 || source.indexOf(name, first + name.length) !== -1) {
		return null;
	}

	const loop = source.slice(first, last + end.length);
	const surface = "vec3 shamashInfo,\nvec2 shamashSlices,\nvec3 shamashPosition,\nvec3 shamashFacing,";

	const shadowed = edit(loop, [{ find: name, replace: `lightingInfo computeShamashLighting(\nhighp sampler2DArrayShadow shamashAtlas,\n${surface}` }, ...getEdits(true)]);
	const alone = edit(loop, [{ find: name, replace: `lightingInfo computeShamashLamps(\n${surface}` }, ...getEdits(false)]);

	return shadowed && alone ? `\n#ifdef ${shamashDefine}\n${shadowed}\n#endif\n${alone}\n` : null;
}

/**
 * Defines how the code of the shaders is written in each language.
 */
interface IShaderDialect {
	vector: string;
	variable: string;
	scalar: string;
	/**
	 * Returns the code that reads one of the five parts of what Babylon.js stores of the light.
	 */
	read: (part: number) => string;
}

// The texels of the texture of the lights are read one by one, as the light is found not to be skipped.
const glsl: IShaderDialect = {
	vector: "vec3",
	variable: "vec3",
	scalar: "float",
	read: (part) => `texelFetch(lightDataTexture,ivec2(${part},shamashIndex),0)`,
};

const wgsl: IShaderDialect = {
	vector: "let",
	variable: "var",
	scalar: "let",
	read: (part) => `light.${["vLightData", "vLightDiffuse", "vLightSpecular", "vLightDirection", "vLightFalloff"][part]}`,
};

/**
 * Returns the code that skips a light that gives nothing to the surface. Those that are behind the surface are only seen through the
 * translucent materials. Nothing is given past the range of a light nor out of its cone, except by the physical falloff which never ends.
 * @param place defines the code of the position of the light.
 * @param normal defines the name of the normal of the surface.
 */
function getSkip({ vector, variable, scalar, read }: IShaderDialect, place: string, normal: string): string {
	return `
${vector} shamashWay=${place}-shamashPosition;
${variable} shamashSide=shamashFacing;
#ifdef SS_TRANSLUCENCY
if (dot(shamashSide,shamashWay)<0.0) {shamashSide=-shamashSide;}
#elif !defined(CLEARCOAT)
if (dot(${normal},shamashWay)<=0.0) {continue;}
#endif
#ifndef USEPHYSICALLIGHTFALLOFF
if (dot(shamashWay,shamashWay)*${read(4)}.y>=1.0) {continue;}
if (${read(3)}.w>=0.0) {
${scalar} shamashAngle=-dot(${read(3)}.xyz,normalize(shamashWay));
#ifdef USEGLTFLIGHTFALLOFF
if (shamashAngle*${read(4)}.z+${read(4)}.w<=0.0) {continue;}
#else
if (max(shamashAngle,0.0)<${read(3)}.w) {continue;}
#endif
}
#endif
`;
}

/**
 * Defines the share of the distance up to which a light lights, squared, from which it fades out: 0.75 times this distance.
 */
const fadeStart = "0.5625";

/**
 * Defines the code that skips a light whose shadow covers the surface. The clear coat takes some of its light even then.
 */
const skipShadowed = `
#ifndef CLEARCOAT
if (shamashLight<=0.0) {continue;}
#endif
`;

/**
 * Returns the code that reads a light and what reaches the surface of it, in GLSL. Each test and each read costs for all the lights of all the
 * pixels, so only what is needed of the light is read and all that is only for the spot lights is apart, including what is in their cone.
 * @param normal defines the name of the normal of the surface.
 * @param hasShadows defines wether or not some of the lights generate shadows.
 */
function getLight(normal: string, hasShadows: boolean): string {
	const shadowOfSpot = "if (shamashLamp.w>0.0) {shamashLight*=getShamashLight(lightDataTexture,shamashAtlas,shamashInfo,shamashIndex,-shamashWay,shamashSide);}";
	const shadowOfPoint = ` else if (shamashLamp.w>0.0) {
vec4 shamashLook=readShamash(lightDataTexture,shamashInfo,shamashIndex,2);
shamashLight=lookAroundShamash(lightDataTexture,shamashAtlas,shamashInfo,shamashIndex,shamashLook,-shamashWay,shamashSide);
}`;

	return `
int shamashIndex=batchOffset+maskOffset+position;
vec4 shamashLamp=readShamashLamp(lightDataTexture,shamashInfo,shamashIndex,0);
${getSkip(glsl, "shamashLamp.xyz", normal)}
#if defined(USEPHYSICALLIGHTFALLOFF) && defined(${shamashCutoffDefine})
float shamashDistance=dot(shamashWay,shamashWay);
float shamashShare=shamashDistance/(shamashLamp.w*shamashLamp.w);
if (shamashShare>=shamashMirror.z) {continue;}
if (shamashMirror.z>1.0 && shamashShare>${fadeStart}) {
shamashShare/=getShamashMirrored(shamashMirror,NdotV,N,V,shamashWay,shamashDistance);
if (shamashShare>=1.0) {continue;}
}
#endif
float shamashLight=1.0;
if ((floatBitsToInt(shamashLamp.w)&1)!=0) {
#ifdef USEPHYSICALLIGHTFALLOFF
vec4 shamashCone=${glsl.read(3)};
shamashLight=computeDirectionalLightFalloff(shamashCone.xyz,normalize(shamashWay),shamashCone.w,0.0,0.0,0.0);
#endif
${hasShadows ? shadowOfSpot : ""}
}${hasShadows ? shadowOfPoint : ""}
${skipShadowed}
#ifdef USEPHYSICALLIGHTFALLOFF
#ifdef ${shamashCutoffDefine}
shamashLight*=1.0-smoothstep(${fadeStart},1.0,shamashShare);
#endif
vec4 shamashColor=readShamashLamp(lightDataTexture,shamashInfo,shamashIndex,1);
ClusteredLight light=ClusteredLight(vec4(shamashLamp.xyz,0.0),vec4(shamashColor.rgb,0.0),vec4(0.0,0.0,0.0,shamashColor.a),vec4(0.0,0.0,0.0,-1.0),vec4(0.0));
#else
ClusteredLight light=getClusteredLight(lightDataTexture,shamashIndex);
#endif
`;
}

const light = "ClusteredLight light=getClusteredLight(lightDataTexture,batchOffset+maskOffset+position);";
const lightWGSL = "let light=getClusteredLight(lightDataTexture,batchOffset+maskOffset+trailing);";

const lightResult = "lightingInfo result;";

/**
 * Defines the code that chooses the tiles to read: a surface that mirrors next to nothing only goes through the lights that are near enough to light it.
 */
const chooseTiles = `
#if defined(USEPHYSICALLIGHTFALLOFF) && defined(${shamashCutoffDefine})
int shamashBatch=0;
#ifdef SPECULARTERM
vec3 shamashMirror=getShamashMirror(NdotV,max(reflectivityOut.roughness,AARoughnessFactor),specularEnvironmentR0);
#else
vec3 shamashMirror=vec3(0.0,0.0,1.0);
#endif
if (shamashInfo.z>0.0 && shamashMirror.z<${shamashMirrorStart.toFixed(1)}) {shamashMirror.z=1.0;shamashBatch=int(shamashInfo.z);sliceRange=ivec2(fract(shamashSlices)*${shamashSlicePacking.toFixed(1)});}
#endif
`;

const firstTile = "tilePosition.y+=maskHeight*batchRange.x;";
const moveToTiles = `
#if defined(USEPHYSICALLIGHTFALLOFF) && defined(${shamashCutoffDefine})
tilePosition.y+=maskHeight*shamashBatch;
#endif
`;

const pbrRoughness = "preInfo.roughness=adjustRoughnessFromLightProperties(reflectivityOut.roughness,";

/**
 * Defines what the EON model of Babylon.js must still be for its diffuse light to be computed by `shamashDiffuseFunctions`.
 */
const diffuseFormulas: readonly string[] = [
	"float s=LdotV-mu_i*mu_o;",
	"float sovertF=s>0.0 ? s/max(mu_i,mu_o) : s;",
	"float AF=1.0/(1.0+constant1_FON*sigma);",
	"vec3 f_ss=(rho*RECIPROCAL_PI)*AF*(1.0+sigma*sovertF);",
	"float avgEF=AF*(1.0+constant2_FON*sigma);",
	"vec3 rho_ms=(rho*rho)*avgEF/(vec3(1.0)-rho*(1.0-avgEF));const float eps=1.0e-7;vec3 f_ms=(rho_ms*RECIPROCAL_PI)*max(eps,1.0-EFo)*max(eps,1.0-EFi)/max(eps,1.0-avgEF);",
	"return (f_ss+f_ms);",
	"vec3 clampedAlbedo=clamp(info.surfaceAlbedo,vec3(0.1),vec3(1.0));diffuseTerm=diffuseBRDF_EON(clampedAlbedo,info.diffuseRoughness,info.NdotL,info.NdotV,info.LdotV);diffuseTerm/=clampedAlbedo;",
	"result.NdotL=saturateEps(result.NdotLUnclamped);result.LdotV=0.;result.roughness=0.;",
].map((formula) => formula.replace(/\s/g, ""));

const diffuse = "info.diffuse=computeDiffuseLighting(preInfo,light.vLightDiffuse.rgb);";

/**
 * Returns the edits that have the diffuse light of a surface computed with less work for each light. None if the shaders of Babylon.js are not
 * the ones that are expected: the same light is then computed by them.
 */
function getDiffuseEdits({ pbrBRDFFunctions, pbrDirectLightingFunctions, pbrDirectLightingSetupFunctions }: Readonly<Record<string, string>>): IShaderEdit[] {
	const source = `${pbrBRDFFunctions}${pbrDirectLightingFunctions}${pbrDirectLightingSetupFunctions}`.replace(/\s/g, "");
	if (!diffuseFormulas.every((formula) => source.includes(formula))) {
		return [];
	}

	const model = "#if BASE_DIFFUSE_MODEL==BRDF_DIFFUSE_MODEL_EON";
	return [
		{ find: diffuse, replace: `\n${model}\ninfo.diffuse=computeShamashDiffuse(shamashDiffuse,preInfo,light.vLightDiffuse.rgb);\n#else\n${diffuse}\n#endif\n` },
		{ find: lightResult, replace: `\n${model}\nvec4 shamashDiffuse=getShamashDiffuse(surfaceAlbedo,reflectivityOut.diffuseRoughness,NdotV);\n#endif\n${lightResult}` },
	];
}

const indexWGSL = "batchOffset+maskOffset+trailing";

/**
 * Returns the code that reads a light and what reaches the surface of it, in WGSL.
 */
function getLightWGSL(normal: string): string {
	return `
#ifdef ${shamashDefine}{X}
let light=getShamashLamp{X}(${indexWGSL});
${getSkip(wgsl, `${wgsl.read(0)}.xyz`, normal)}
let shamashLight=getShamashLight{X}(${indexWGSL},-shamashWay,shamashSide);${skipShadowed}
#else
${lightWGSL}
#endif
`;
}

const cutoffWGSL = `defined(USEPHYSICALLIGHTFALLOFF) && defined(${shamashCutoffDefine}{X})`;
const reachRowWGSL = `(u32(light{X}.shadowsInfo.x)+2u*(${indexWGSL}))`;

/**
 * Defines what the materials that use the physical falloff do of how far the lights light, in WGSL: first what the surface mirrors, then the skip of the
 * lights that are too far to be seen, before reading anything else of them, and how the others fade out.
 */
const mirrorWGSL = `
#if ${cutoffWGSL}
#ifdef SPECULARTERM
var shamashMirror=getShamashMirror(NdotV,max(reflectivityOut.roughness,AARoughnessFactor),reflectivityOut.colorReflectanceF0);
#else
var shamashMirror=getShamashMirror(NdotV,1.0,vec3f(0.0));
#endif
if (light{X}.shadowsInfo.z>0.0 && sliceRange.x>=u32(light{X}.shadowsInfo.z)*CLUSTLIGHT_BATCH) {shamashMirror.z=1.0;}
#endif
`;

const shareWGSL = `
#if ${cutoffWGSL}
#ifdef ${shamashDefine}{X}
let shamashPlace=${shamashLampsBufferName}{X}[${reachRowWGSL}*5u];
#else
let shamashPlace=textureLoad(lightDataTexture,vec2u(0u,${reachRowWGSL}),0);
#endif
let shamashPath=shamashPlace.xyz-posW;
let shamashDistance=dot(shamashPath,shamashPath);
var shamashShare=shamashDistance/(shamashPlace.w*shamashPlace.w);
if (shamashShare>=shamashMirror.z) {continue;}
if (shamashMirror.z>1.0 && shamashShare>${fadeStart}) {
shamashShare/=getShamashMirrored(shamashMirror,NdotV,N,V,shamashPath,shamashDistance);
if (shamashShare>=1.0) {continue;}
}
#endif
`;

const fadeWGSL = `
#if ${cutoffWGSL}
preInfo.attenuation*=1.0-smoothstep(${fadeStart},1.0,shamashShare);
#endif
`;

/**
 * Defines the code that computes no light where a transparent surface can't be seen at all. Nothing of its color is kept there, unless the
 * light itself makes it less transparent.
 */
const skipTransparent = `
#if defined(${shamashLampsDefine}{X}) && defined(${shamashTransparencyDefine}) && defined(ALPHABLEND) && !defined(RADIANCEOVERALPHA) && !defined(SPECULAROVERALPHA) && !defined(CLEARCOATOVERALPHA)
${resetPbrResult.replace(/result\./g, "info.")}
if (alpha>0.0)
#endif
`;

const patches: Record<string, ShaderPatch> = {
	lightsFragmentFunctions: (source) => boundLoops(source),

	clusteredLightingFunctions: (source, { lightsFragmentFunctions }) => {
		// The node materials keep the text of the include that contains the original function from the time they are built. This one,
		// which it includes, is read each time a material is compiled.
		const loops = getLoops(boundLoops(lightsFragmentFunctions ?? "") ?? "", (hasShadows) => [
			{ find: lightResult, replace: `${lightResult}${resetResult}` },
			{ find: light, replace: getLight("vNormal", hasShadows) },
			{ find: "result.diffuse+=info.diffuse;", replace: "result.diffuse+=info.diffuse*shamashLight;" },
			{ find: "result.specular+=info.specular;", replace: "result.specular+=info.specular*shamashLight;" },
		]);

		return loops ? `${source}${shamashFunctions}\n#if defined(${shamashLampsDefine}) && !defined(PBR)\n${loops}\n#endif\n` : null;
	},

	pbrClusteredLightingFunctions: (source, includes) => {
		const bounded = boundLoops(source) ?? "";

		const diffuseEdits = getDiffuseEdits(includes);
		const loops = getLoops(bounded, (hasShadows) => [
			{ find: lightResult, replace: `${chooseTiles}${lightResult}${resetPbrResult}` },
			{ find: firstTile, replace: `${firstTile}${moveToTiles}` },
			{ find: light, replace: getLight("N", hasShadows) },
			{ find: pbrRoughness, replace: `preInfo.attenuation*=shamashLight;${pbrRoughness}` },
			...diffuseEdits,
		]);

		return loops
			? edit(bounded, [
					{
						find: "return result;}\n#endif",
						replace: `return result;}\n#ifdef ${shamashLampsDefine}\n${shamashDiffuseFunctions}${shamashMirrorFunctions}${loops}\n#endif\n#endif`,
					},
				])
			: null;
	},

	lightFragment: (source) => {
		// What a derivative is, and so where the surface faces, is only known where all the neighbors compute it.
		const facing = `
#ifdef ${shamashLampsDefine}{X}
vec3 shamashFacing{X}=getShamashFacing(vPositionW,viewDirectionW);
#endif
`;
		const loop = `info=
#if defined(${shamashDefine}{X})
computeShamashLighting(
shadowTexture{X},
light{X}.shadowsInfo.xyz,
light{X}.vSliceRanges[sliceIndex],
vPositionW,
shamashFacing{X},
#elif defined(${shamashLampsDefine}{X})
computeShamashLamps(
light{X}.shadowsInfo.xyz,
light{X}.vSliceRanges[sliceIndex],
vPositionW,
shamashFacing{X},
#else
computeClusteredLighting(
#endif
`;

		return edit(source, [
			{ find: "info=computeClusteredLighting(\nlightDataTexture{X},", replace: `${facing}${skipTransparent}${loop}lightDataTexture{X},` },
			{ find: "info=computeClusteredLighting(lightDataTexture{X},", replace: `${facing}${loop}lightDataTexture{X},` },
		]);
	},

	lightUboDeclaration: (source) => {
		const textures = "uniform sampler2D lightDataTexture{X};uniform highp sampler2D tileMaskTexture{X};";
		return edit(source, [{ find: textures, replace: `${textures}\n#ifdef ${shamashDefine}{X}\nuniform highp sampler2DArrayShadow shadowTexture{X};\n#endif` }]);
	},

	lightFragmentDeclaration: (source) => {
		const textures = "uniform sampler2D lightDataTexture{X};uniform highp sampler2D tileMaskTexture{X};";
		const info = `\n#ifdef ${shamashLampsDefine}{X}\nuniform vec4 shadowsInfo{X};\n#endif`;
		const atlas = `\n#ifdef ${shamashDefine}{X}\nuniform highp sampler2DArrayShadow shadowTexture{X};\n#endif`;
		return edit(source, [{ find: textures, replace: `${textures}${info}${atlas}` }]);
	},
};

const patchesWGSL: Record<string, ShaderPatch> = {
	clusteredLightingFunctions: (source) => source + shamashFunctionsWGSL + shamashMirrorFunctionsWGSL,

	pbrClusteredLightingFunctions: (source) => {
		const start = "let NdotV=absEps(dot(N,V));";
		const declaration = `${start}\n#ifdef ${shamashDefine}{X}\nlet shamashPosition=posW;let shamashFacing=getShamashFacing(posW,V);\n#endif\n${mirrorWGSL}`;

		return edit(source, [
			{ find: start, replace: declaration },
			{ find: lightWGSL, replace: `${shareWGSL}${getLightWGSL("N")}` },
			{ find: pbrRoughness, replace: `${fadeWGSL}\n#ifdef ${shamashDefine}{X}\npreInfo.attenuation*=shamashLight;\n#endif\n${pbrRoughness}` },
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
			{ find: lightWGSL, replace: getLightWGSL("vNormal") },
			{ find: add, replace: `${shade}${add}` },
		]);
	},

	lightFragment: (source) => {
		// The node materials give their own name to the position, but only in this include.
		const call = "(lightDataTexture{X},viewDirectionW,normalW,light{X}.vLightData,vec2u(light{X}.vSliceRanges[sliceIndex].xy),glossiness";

		const slices = "light{X}.vLightData,\nvec2u(light{X}.vSliceRanges[sliceIndex].xy),\n";
		const chosenSlices = `light{X}.vLightData,
#if ${cutoffWGSL}
getShamashSlices(light{X}.vSliceRanges[sliceIndex].xy,light{X}.shadowsInfo.z,absEps(dot(normalW,viewDirectionW)),
#ifdef SPECULARTERM
max(reflectivityOut.roughness,AARoughnessFactors.x),
#else
1.0,
#endif
reflectivityOut.colorReflectanceF0),
#else
vec2u(light{X}.vSliceRanges[sliceIndex].xy),
#endif
`;

		return edit(source, [
			{ find: `${call});`, replace: `${call}\n#ifdef ${shamashDefine}{X}\n,fragmentInputs.vPositionW\n#endif\n);` },
			{ find: slices, replace: chosenSlices },
		]);
	},

	lightUboDeclaration: (source) => {
		const textures = "var lightDataTexture{X}: texture_2d<f32>;var<storage,read> tileMaskBuffer{X}: array<u32>;";
		const shadowed = `
#ifdef ${shamashDefine}{X}
var shadowTexture{X}Sampler: sampler_comparison;var shadowTexture{X}: texture_depth_2d_array;
${shamashLightDeclarationWGSL}
#endif`;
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

/**
 * Defines, for each language, what prevents the materials from reading the shadows. Empty if nothing does.
 */
const installations: Partial<Record<ShaderLanguage, Promise<string>>> = {};

/**
 * Has the shaders of the materials able to read the shadows of the lights of the clustered light container. The shaders that are already
 * compiled are not modified. Calling this function multiple times for the same language has no effect.
 * @param shaderLanguage defines the language of the shaders.
 * @param isSilent defines wether or not nothing is said in case the shadows are not available: nobody may need them.
 * @returns true in case the shadows are available.
 */
export async function installShamashLightShaders(shaderLanguage: ShaderLanguage, isSilent?: boolean): Promise<boolean> {
	const problem = await (installations[shaderLanguage] ??= install(shaderLanguage));
	if (problem && !isSilent) {
		console.warn(`Shamash: the lights of the clustered light container can't generate shadows ${problem}`);
	}

	return !problem;
}

async function install(shaderLanguage: ShaderLanguage): Promise<string> {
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
			import("@babylonjs/core/Shaders/ShadersInclude/pbrBRDFFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/pbrDirectLightingFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/pbrDirectLightingSetupFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightsFragmentFunctions"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightFragment"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightUboDeclaration"),
			import("@babylonjs/core/Shaders/ShadersInclude/lightFragmentDeclaration"),
		]);
	}

	const includes = shaderLanguage === ShaderLanguage.WGSL ? ShaderStore.IncludesShadersStoreWGSL : ShaderStore.IncludesShadersStore;
	if (isPatchedByAnotherVersion(includes)) {
		return "because another version of babylonjs-editor-tools is already in use. Make sure the project uses the same version as the editor.";
	}

	const unexpected = patchLightIncludes(includes, shaderLanguage);
	return unexpected.length ? `with this version of Babylon.js (${unexpected.join(", ")}).` : "";
}
