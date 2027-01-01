import { shamashDarknessShare, shamashFilterRadius, shamashLayerSize, shamashTileUnit } from "./views";

/**
 * Defines the version of what is written for the shaders of the shadows. To be changed each time something in it does: several copies of this
 * module, whose versions may differ, share the shaders of Babylon.js. That's the case of the editor and of the project it plays.
 */
export const shamashShadersVersion = 3;

/**
 * Defines the define that tells a shader that at least one of the lights generates shadows.
 */
export const shamashDefine = "SHAMASH";

/**
 * Defines the define that tells a shader to go through the lights as Shamash does, whether they generate shadows or not. Only on WebGL: on WebGPU
 * it does for the lights that generate shadows, and as Babylon.js does for the others.
 */
export const shamashLampsDefine = `${shamashDefine}_LAMPS`;

/**
 * Defines the define that tells a shader to compute the lights with loops whose number of iterations is known.
 */
export const shamashBoundedLoopsDefine = `${shamashDefine}_BOUNDED_LOOPS`;

/**
 * Defines the define that tells a shader that nothing is kept of the color of a surface where it is transparent, whatever blends it.
 */
export const shamashTransparencyDefine = `${shamashDefine}_TRANSPARENCY`;

/**
 * Defines the define that tells a shader that the lights are put in the tiles by how far they really light, and must fade out before the end. Followed
 * by the index of the container in the lights of the material, it tells that it's the case of this one.
 */
export const shamashCutoffDefine = `${shamashDefine}_CUTOFF`;

/**
 * Defines how many times more of a light than what a white surface spreads of it is considered to be mirrored, at most: the streaks of the lamps on
 * a wet floor are seen from further than what they light, up to twice as far.
 */
export const shamashMirrorLimit = 4;

/**
 * Defines how many times more of a light must be mirrored by a surface for it to go through the lights that are too far to light it.
 */
export const shamashMirrorStart = 2;

/**
 * Defines the maximum number of lights, plus one, that can be told by the slices: they contain the indices of the lights by how far they light in the
 * decimals of the others.
 */
export const shamashSlicePacking = 4096;

/**
 * Defines the define that tells a shader the quality of the filtering of the shadows.
 */
export const shamashFilterDefine = "SHAMASH_FILTER";

/**
 * Defines the name, followed by the index of the light, of the storage buffer that contains the same thing as the texture of the clustered light
 * container, for the materials. Only on WebGPU: what is read of the lights and of their shadows is what costs the most, and far less from there.
 */
export const shamashLampsBufferName = "shamashLamps";

/**
 * Defines the define that tells a shader to read the lights from a uniform buffer. Only on WebGL: @see ShamashLampsBlock
 */
export const shamashLampsBlockDefine = `${shamashDefine}_LAMPS_BLOCK`;

/**
 * Defines the name of this uniform buffer in the shaders.
 */
export const shamashLampsBlockName = "ShamashLamps";

/**
 * Defines the maximum number of lights in this uniform buffer: it is as big as all the browsers allow.
 */
export const shamashLampsBlockSize = 512;

/**
 * Defines the number of rows of the texture of the clustered light container that contain what Shamash must know of a light.
 */
export const shamashRowsPerLight = 2;

/**
 * Defines what tells the version in the sources of the shaders.
 */
export const shamashVersionMark = `// Shamash ${shamashShadersVersion}.`;

const tileUnit = (shamashTileUnit / shamashLayerSize).toFixed(5);
const darknessShare = shamashDarknessShare.toFixed(4);

const mirrorLimit = shamashMirrorLimit.toFixed(1);

const triangleTop = shamashFilterRadius.toFixed(4);
const triangleBottom = (shamashFilterRadius / 2).toFixed(4);
const triangleSide = ((shamashFilterRadius * Math.sqrt(3)) / 2).toFixed(4);

/**
 * Defines the functions that read the lights and their shadows, in GLSL. Empty for the shaders that have none of the defines.
 *
 * The tiles are read as they were drawn: 1 - near / z, with straight lines and flat surfaces that remain straight and flat. What is known
 * of each light is stored after the lights themselves in the texture of the clustered light container, in two rows of five texels. All that
 * doesn't depend on what is lit is worked out once, by the CPU, and what is needed the most comes first: a light that gives nothing to a
 * surface costs a single texel, and one that lights it without generating shadows costs two of them.
 * - 0: position, and how far the light is considered to light: negative if it generates no shadow, and its last bit tells if it is a spot light,
 * - 1: color and radius,
 * - 2: scale of the tiles (0 = no shadow, negative = a single tile instead of six), near distance with its bias, softness and offset along
 *   the normal,
 * - 3 to 8, one for each side of the cube that surrounds the light: center of the tile of what doesn't move, its layer whose decimals are the
 *   darkness, and position of the tile of what moves (-1 = nothing moves there),
 * - 3 to 6 for the lights drawn in a single tile: the tile, then what is on its right, on its top and ahead of it,
 * - 9: scale of the tiles of what moves, and half of their size.
 */
export const shamashFunctions = /* glsl */ `
#if defined(${shamashDefine}) || defined(${shamashLampsDefine})
${shamashVersionMark}
vec4 readShamash(sampler2D lightDataTexture, vec3 info, int index, int part) {
	int row = int(info.x) + index * 2;
	return texelFetch(lightDataTexture, part < 5 ? ivec2(part, row) : ivec2(part - 5, row + 1), 0);
}

#ifdef ${shamashLampsBlockDefine}
layout(std140) uniform ${shamashLampsBlockName} { vec4 shamashLamps[${shamashLampsBlockSize * 2}]; };
#endif

// The same for the first two parts, which are read for all the lights.
vec4 readShamashLamp(sampler2D lightDataTexture, vec3 info, int index, int part) {
	#ifdef ${shamashLampsBlockDefine}
		return shamashLamps[index * 2 + part];
	#else
		return readShamash(lightDataTexture, info, index, part);
	#endif
}

vec3 getShamashFacing(vec3 position, vec3 view) {
	vec3 facing = cross(dFdx(position), dFdy(position));
	return facing / max(length(facing), 1e-20) * (dot(facing, view) < 0.0 ? -1.0 : 1.0);
}
#endif

#ifdef ${shamashDefine}
float filterShamash(highp sampler2DArrayShadow atlas, vec3 at, float depth, float softness) {
	#if ${shamashFilterDefine}==0
		return texture(atlas, vec4(at, depth));
	#elif ${shamashFilterDefine}==1
		return (texture(atlas, vec4(at.xy + vec2(0.0, ${triangleTop}) * softness, at.z, depth))
			+ texture(atlas, vec4(at.xy + vec2(${triangleSide}, -${triangleBottom}) * softness, at.z, depth))
			+ texture(atlas, vec4(at.xy + vec2(-${triangleSide}, -${triangleBottom}) * softness, at.z, depth))) * 0.33333333;
	#else
		vec3 near = vec3(-softness, 0.0, softness);
		return texture(atlas, vec4(at, depth)) * 0.25
			+ (texture(atlas, vec4(at.xy + near.xy, at.z, depth)) + texture(atlas, vec4(at.xy + near.zy, at.z, depth))
			+ texture(atlas, vec4(at.xy + near.yx, at.z, depth)) + texture(atlas, vec4(at.xy + near.yz, at.z, depth))) * 0.125
			+ (texture(atlas, vec4(at.xy + near.xx, at.z, depth)) + texture(atlas, vec4(at.xy + near.zx, at.z, depth))
			+ texture(atlas, vec4(at.xy + near.xz, at.z, depth)) + texture(atlas, vec4(at.xy + near.zz, at.z, depth))) * 0.0625;
	#endif
}

// What goes through the tile of one of the sides of a light.
float lookThroughShamash(sampler2D lightDataTexture, highp sampler2DArrayShadow atlas, vec3 info, int index, vec4 look, int side, vec3 at) {
	vec4 tile = readShamash(lightDataTexture, info, index, side);

	float nearer = 1.0 / at.z;
	float depth = 1.0 - look.y * nearer - info.y;
	at.xy *= nearer;

	float light = filterShamash(atlas, vec3(at.xy * abs(look.x) + tile.xy, tile.z), depth, look.z);
	if (tile.w >= 0.0 && light > 0.0) {
		vec4 moving = readShamash(lightDataTexture, info, index, 9);
		float above = floor(tile.w / 64.0);
		light = min(light, filterShamash(atlas, vec3(at.xy * moving.x + vec2(tile.w - above * 64.0, above) * ${tileUnit} + moving.y, 0.0), depth, look.z));
	}

	return mix(fract(tile.z) / ${darknessShare}, 1.0, light);
}

// The same for the lights that are drawn on the six sides of a cube, which all the point lights are.
float lookAroundShamash(sampler2D lightDataTexture, highp sampler2DArrayShadow atlas, vec3 info, int index, vec4 look, vec3 fromLight, vec3 facing) {
	vec3 off = abs(fromLight);
	vec3 moved = fromLight + facing * (max(max(off.x, off.y), off.z) * look.w);
	vec3 away = abs(moved);

	vec3 at = vec3(moved.xy, away.z);
	int side = moved.z < 0.0 ? 8 : 7;

	if (away.x >= max(away.y, away.z)) {
		at = vec3(moved.zy, away.x);
		side = moved.x < 0.0 ? 4 : 3;
	} else if (away.y >= away.z) {
		at = vec3(moved.xz, away.y);
		side = moved.y < 0.0 ? 6 : 5;
	}

	return lookThroughShamash(lightDataTexture, atlas, info, index, look, side, at);
}

float getShamashLight(sampler2D lightDataTexture, highp sampler2DArrayShadow atlas, vec3 info, int index, vec3 fromLight, vec3 facing) {
	vec4 look = readShamash(lightDataTexture, info, index, 2);
	if (look.x == 0.0) {
		return 1.0;
	}

	if (look.x > 0.0) {
		return lookAroundShamash(lightDataTexture, atlas, info, index, look, fromLight, facing);
	}

	vec3 ahead = readShamash(lightDataTexture, info, index, 6).xyz;
	vec3 moved = fromLight + facing * (dot(fromLight, ahead) * look.w);

	vec3 at = vec3(dot(moved, readShamash(lightDataTexture, info, index, 4).xyz), dot(moved, readShamash(lightDataTexture, info, index, 5).xyz), dot(moved, ahead));
	if (max(abs(at.x), abs(at.y)) > at.z) {
		return 1.0;
	}

	return lookThroughShamash(lightDataTexture, atlas, info, index, look, 3, at);
}
#endif
`;

/**
 * Defines the functions that compute the diffuse light as the EON model of Babylon.js does, in GLSL, with all that depends on the surface alone
 * computed only once instead of once per light: what comes out of it after several bounces, then after a single one.
 */
export const shamashDiffuseFunctions = /* glsl */ `
#if BASE_DIFFUSE_MODEL==BRDF_DIFFUSE_MODEL_EON
vec4 getShamashDiffuse(vec3 albedo, float roughness, float NdotV) {
	vec3 rho = clamp(albedo, vec3(0.1), vec3(1.0));
	float single = 1.0 / (1.0 + constant1_FON * roughness);
	float average = single * (1.0 + constant2_FON * roughness);
	float seen = RECIPROCAL_PI * max(1.0e-7, 1.0 - E_FON_approx(NdotV, roughness)) / max(1.0e-7, 1.0 - average);

	return vec4(rho * average / (vec3(1.0) - rho * (1.0 - average)) * seen, RECIPROCAL_PI * single);
}

vec3 computeShamashDiffuse(vec4 diffuse, preLightingInfo info, vec3 color) {
	vec3 term = diffuse.a * (1.0 - info.diffuseRoughness * (info.NdotL * info.NdotV)) + diffuse.rgb * max(1.0e-7, 1.0 - E_FON_approx(info.NdotL, info.diffuseRoughness));
	return term * (info.attenuation * info.NdotL) * color;
}
#endif
`;

/**
 * Defines the functions that tell how much further than what it lights a light is seen by a surface that mirrors it, in GLSL: as many times, squared.
 * What only depends on the surface is computed once: a share of what it mirrors, its roughness, and the most it mirrors of any light.
 */
export const shamashMirrorFunctions = /* glsl */ `
#if defined(USEPHYSICALLIGHTFALLOFF) && defined(${shamashCutoffDefine})
vec3 getShamashMirror(float NdotV, float roughness, vec3 reflectance) {
	#if defined(CLEARCOAT) || defined(ANISOTROPIC)
		return vec3(0.0, 0.0, ${mirrorLimit});
	#else
		float slope = convertRoughnessToAverageSlope(roughness);
		float spread = slope * slope;
		float straight = max(max(reflectance.r, reflectance.g), reflectance.b);
		float away = 1.0 - NdotV;
		float mirrored = mix(straight, 1.0, away * away * away * away * away) * 0.5 * spread / sqrt(NdotV * NdotV * (1.0 - spread) + spread);
		return vec3(mirrored, spread - 1.0, min(1.0 + mirrored / (spread * spread), ${mirrorLimit}));
	#endif
}

float getShamashMirrored(vec3 mirror, float NdotV, vec3 N, vec3 V, vec3 way, float distanceSquared) {
	#if defined(CLEARCOAT) || defined(ANISOTROPIC)
		return mirror.z;
	#else
		float nearer = inversesqrt(distanceSquared);
		float halfway = NdotV + dot(N, way) * nearer;
		float off = halfway * halfway / (2.0 + 2.0 * dot(V, way) * nearer) * mirror.y + 1.0;
		return min(1.0 + mirror.x / (off * off), mirror.z);
	#endif
}
#endif
`;

/**
 * Defines the same functions in WGSL, with the one that chooses the lights to go through: those that are near enough to light the surface, which come
 * after all the others both in the tiles and in what is known of the lights, are enough for a surface that mirrors next to nothing.
 */
export const shamashMirrorFunctionsWGSL = /* wgsl */ `
#if defined(PBR) && defined(USEPHYSICALLIGHTFALLOFF) && defined(${shamashCutoffDefine})
fn getShamashMirror(NdotV: f32, roughness: f32, reflectance: vec3f) -> vec3f {
	#ifndef SPECULARTERM
		return vec3f(0.0, 0.0, 1.0);
	#elif defined(CLEARCOAT) || defined(ANISOTROPIC)
		return vec3f(0.0, 0.0, ${mirrorLimit});
	#else
		let slope = convertRoughnessToAverageSlope(roughness);
		let spread = slope * slope;
		let straight = max(max(reflectance.r, reflectance.g), reflectance.b);
		let away = 1.0 - NdotV;
		let mirrored = mix(straight, 1.0, away * away * away * away * away) * 0.5 * spread / sqrt(NdotV * NdotV * (1.0 - spread) + spread);
		return vec3f(mirrored, spread - 1.0, min(1.0 + mirrored / (spread * spread), ${mirrorLimit}));
	#endif
}

fn getShamashMirrored(mirror: vec3f, NdotV: f32, N: vec3f, V: vec3f, way: vec3f, distanceSquared: f32) -> f32 {
	#if !defined(SPECULARTERM) || defined(CLEARCOAT) || defined(ANISOTROPIC)
		return mirror.z;
	#else
		let nearer = inverseSqrt(distanceSquared);
		let halfway = NdotV + dot(N, way) * nearer;
		let off = halfway * halfway / (2.0 + 2.0 * dot(V, way) * nearer) * mirror.y + 1.0;
		return min(1.0 + mirror.x / (off * off), mirror.z);
	#endif
}

fn getShamashSlices(slices: vec2f, nearBatch: f32, NdotV: f32, roughness: f32, reflectance: vec3f) -> vec2u {
	if (nearBatch > 0.0 && getShamashMirror(NdotV, roughness, reflectance).z < ${shamashMirrorStart.toFixed(1)}) {
		return vec2u(fract(slices) * ${shamashSlicePacking.toFixed(1)}) + u32(nearBatch) * CLUSTLIGHT_BATCH;
	}
	return vec2u(slices);
}
#endif
`;

/**
 * Returns the function that tells how much of a light reaches a position, in WGSL. @see shamashFunctions
 * @param declaration defines the name and the parameters of the function.
 * @param read defines the function that returns the code that reads one of the ten parts of what is known of the light.
 * @param atlas defines the code of the texture that contains what is seen from the lights and of its sampler.
 * @param info defines the code of the information about the shadows.
 */
function getLightFunctionWGSL(declaration: string, read: (part: string) => string, atlas: string, info: string): string {
	return /* wgsl */ `
fn ${declaration} -> f32 {
	let row = u32(${info}.x) + index * 2u;

	let look = ${read("2u")};
	if (look.x == 0.0) {
		return 1.0;
	}

	var at: vec3f;
	var side = 3u;

	if (look.x < 0.0) {
		let ahead = ${read("6u")}.xyz;
		let moved = fromLight + facing * (dot(fromLight, ahead) * look.w);

		at = vec3f(dot(moved, ${read("4u")}.xyz), dot(moved, ${read("5u")}.xyz), dot(moved, ahead));
		if (max(abs(at.x), abs(at.y)) > at.z) {
			return 1.0;
		}
	} else {
		let off = abs(fromLight);
		let moved = fromLight + facing * (max(max(off.x, off.y), off.z) * look.w);
		let away = abs(moved);

		if (away.x >= max(away.y, away.z)) {
			at = vec3f(moved.zy, away.x);
			side = select(3u, 4u, moved.x < 0.0);
		} else if (away.y >= away.z) {
			at = vec3f(moved.xz, away.y);
			side = select(5u, 6u, moved.y < 0.0);
		} else {
			at = vec3f(moved.xy, away.z);
			side = select(7u, 8u, moved.z < 0.0);
		}
	}

	let tile = ${read("side")};

	let nearer = 1.0 / at.z;
	let depth = 1.0 - look.y * nearer - ${info}.y;
	let place = at.xy * nearer;

	var light = filterShamash(${atlas}, place * abs(look.x) + tile.xy, i32(tile.z), depth, look.z);
	if (tile.w >= 0.0 && light > 0.0) {
		let moving = ${read("9u")};
		let above = floor(tile.w / 64.0);
		light = min(light, filterShamash(${atlas}, place * moving.x + vec2f(tile.w - above * 64.0, above) * ${tileUnit} + moving.y, 0, depth, look.z));
	}

	return mix(fract(tile.z) / ${darknessShare}, 1.0, light);
}
`;
}

/**
 * Defines what is declared for each light of a material that generates shadows, in WGSL: its buffer, and the functions that read it.
 */
export const shamashLightDeclarationWGSL = /* wgsl */ `
var<storage,read> ${shamashLampsBufferName}{X}: array<vec4f>;

fn getShamashLamp{X}(index: u32) -> ClusteredLight {
	let at = index * 5u;
	return ClusteredLight(${[0, 1, 2, 3, 4].map((column) => `${shamashLampsBufferName}{X}[at + ${column}u]`).join(", ")});
}
${getLightFunctionWGSL(
	"getShamashLight{X}(index: u32, fromLight: vec3f, facing: vec3f)",
	(part) => `${shamashLampsBufferName}{X}[row * 5u + ${part}]`,
	"shadowTexture{X}, shadowTexture{X}Sampler",
	"light{X}.shadowsInfo"
)}`;

/**
 * Defines the functions that read the shadows, in WGSL. @see shamashFunctions
 */
export const shamashFunctionsWGSL = /* wgsl */ `
#ifdef ${shamashDefine}
${shamashVersionMark}
fn filterShamash(atlas: texture_depth_2d_array, atlasSampler: sampler_comparison, at: vec2f, layer: i32, depth: f32, softness: f32) -> f32 {
	#if ${shamashFilterDefine}==0
		return textureSampleCompareLevel(atlas, atlasSampler, at, layer, depth);
	#elif ${shamashFilterDefine}==1
		return (textureSampleCompareLevel(atlas, atlasSampler, at + vec2f(0.0, ${triangleTop}) * softness, layer, depth)
			+ textureSampleCompareLevel(atlas, atlasSampler, at + vec2f(${triangleSide}, -${triangleBottom}) * softness, layer, depth)
			+ textureSampleCompareLevel(atlas, atlasSampler, at + vec2f(-${triangleSide}, -${triangleBottom}) * softness, layer, depth)) * 0.33333333;
	#else
		let near = vec3f(-softness, 0.0, softness);
		return textureSampleCompareLevel(atlas, atlasSampler, at, layer, depth) * 0.25
			+ (textureSampleCompareLevel(atlas, atlasSampler, at + near.xy, layer, depth) + textureSampleCompareLevel(atlas, atlasSampler, at + near.zy, layer, depth)
			+ textureSampleCompareLevel(atlas, atlasSampler, at + near.yx, layer, depth) + textureSampleCompareLevel(atlas, atlasSampler, at + near.yz, layer, depth)) * 0.125
			+ (textureSampleCompareLevel(atlas, atlasSampler, at + near.xx, layer, depth) + textureSampleCompareLevel(atlas, atlasSampler, at + near.zx, layer, depth)
			+ textureSampleCompareLevel(atlas, atlasSampler, at + near.xz, layer, depth) + textureSampleCompareLevel(atlas, atlasSampler, at + near.zz, layer, depth)) * 0.0625;
	#endif
}

${getLightFunctionWGSL(
	"getShamashLight(lightDataTexture: texture_2d<f32>, atlas: texture_depth_2d_array, atlasSampler: sampler_comparison, info: vec3f, index: u32, fromLight: vec3f, facing: vec3f)",
	(part) => `textureLoad(lightDataTexture, vec2u(${part} % 5u, row + ${part} / 5u), 0)`,
	"atlas, atlasSampler",
	"info"
)}
fn getShamashFacing(position: vec3f, view: vec3f) -> vec3f {
	let facing = cross(dpdx(position), dpdy(position));
	return facing / max(length(facing), 1e-20) * select(1.0, -1.0, dot(facing, view) < 0.0);
}
#endif
`;
