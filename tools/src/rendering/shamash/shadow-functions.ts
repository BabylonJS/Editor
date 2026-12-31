import { shamashDarknessShare, shamashFilterRadius, shamashLayerSize, shamashMinInnerShare, shamashSoftnessSteps, shamashTileUnit } from "./views";

/**
 * Defines the version of what is written for the shaders of the shadows. To be changed each time something in it does: several copies of this
 * module, whose versions may differ, share the shaders of Babylon.js. That's the case of the editor and of the project it plays.
 */
export const shamashShadersVersion = 2;

/**
 * Defines the define that tells a shader that at least one of the lights generates shadows.
 */
export const shamashDefine = "SHAMASH";

/**
 * Defines the define that tells a shader to compute the lights with loops whose number of iterations is known.
 */
export const shamashBoundedLoopsDefine = `${shamashDefine}_BOUNDED_LOOPS`;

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
 * Defines what tells the version in the sources of the shaders.
 */
export const shamashVersionMark = `// Shamash ${shamashShadersVersion}.`;

const layerSize = shamashLayerSize.toFixed(1);
const softnessSteps = shamashSoftnessSteps.toFixed(1);
const tileUnit = shamashTileUnit.toFixed(1);

const filterRadius = shamashFilterRadius.toFixed(4);
const minShare = shamashMinInnerShare.toFixed(4);
const darknessShare = shamashDarknessShare.toFixed(4);

const triangleTop = shamashFilterRadius.toFixed(4);
const triangleBottom = (shamashFilterRadius / 2).toFixed(4);
const triangleSide = ((shamashFilterRadius * Math.sqrt(3)) / 2).toFixed(4);

/**
 * Defines the functions that read the shadows, in GLSL. Empty for the shaders that don't have the define of the shadows.
 *
 * The tiles are read as they were drawn: 1 - near / z, with straight lines and flat surfaces that remain straight and flat. What is known
 * of the shadows of each light is stored after the lights themselves in the texture of the clustered light container, whose texels are what
 * costs the most here: only two of them are read for a light, and the direction of the light for those that are drawn in a single tile.
 * - 0: size of the tiles (0 = no shadow, negative = a single tile instead of six), near distance with its bias, number of steps of the
 *   softness plus the darkness, offset along the normal,
 * - 1 to 3, one for each axis: addresses of the tile of what doesn't move and of the one of what moves, on the positive side then on the
 *   negative side,
 * - 1 for the lights drawn in a single tile: both addresses, how far the tile is spread and how its sides are chosen.
 */
export const shamashFunctions = /* glsl */ `
#ifdef ${shamashDefine}
${shamashVersionMark}
float filterShamash(highp sampler2DArrayShadow atlas, vec2 at, float layer, float depth, float softness) {
	#if ${shamashFilterDefine}==0
		return texture(atlas, vec4(at, layer, depth));
	#elif ${shamashFilterDefine}==1
		return (texture(atlas, vec4(at + vec2(0.0, ${triangleTop}) * softness, layer, depth))
			+ texture(atlas, vec4(at + vec2(${triangleSide}, -${triangleBottom}) * softness, layer, depth))
			+ texture(atlas, vec4(at + vec2(-${triangleSide}, -${triangleBottom}) * softness, layer, depth))) * 0.33333333;
	#else
		vec3 near = vec3(-softness, 0.0, softness);
		return texture(atlas, vec4(at, layer, depth)) * 0.25
			+ (texture(atlas, vec4(at + near.xy, layer, depth)) + texture(atlas, vec4(at + near.zy, layer, depth))
			+ texture(atlas, vec4(at + near.yx, layer, depth)) + texture(atlas, vec4(at + near.yz, layer, depth))) * 0.125
			+ (texture(atlas, vec4(at + near.xx, layer, depth)) + texture(atlas, vec4(at + near.zx, layer, depth))
			+ texture(atlas, vec4(at + near.xz, layer, depth)) + texture(atlas, vec4(at + near.zz, layer, depth))) * 0.0625;
	#endif
}

float readShamash(highp sampler2DArrayShadow atlas, vec2 tiles, float size, vec2 at, float depth, float softness) {
	vec2 high = floor(tiles / 4096.0);
	vec2 low = tiles - high * 4096.0;
	vec2 row = floor(low / 64.0);
	vec2 column = low - row * 64.0;

	float light = 1.0;
	if (tiles.x >= 0.0) {
		light = filterShamash(atlas, (vec2(column.x, row.x) * ${tileUnit} + at * size) / ${layerSize}, high.x, depth, softness / ${layerSize});
	}
	if (tiles.y >= 0.0 && light > 0.0) {
		light = min(light, filterShamash(atlas, (vec2(column.y, row.y) + at * exp2(high.y)) * ${tileUnit} / ${layerSize}, 0.0, depth, softness / ${layerSize}));
	}

	return light;
}

float getShamashLight(sampler2D lightDataTexture, highp sampler2DArrayShadow atlas, vec3 info, int index, vec3 fromLight, vec3 facing) {
	int row = int(info.x) + index;

	vec4 look = texelFetch(lightDataTexture, ivec2(0, row), 0);
	if (look.x == 0.0) {
		return 1.0;
	}

	float size = abs(look.x);
	float softness = floor(look.z) / ${softnessSteps};
	vec3 at;
	vec2 tiles;

	if (look.x < 0.0) {
		vec4 tile = texelFetch(lightDataTexture, ivec2(1, row), 0);
		vec3 ahead = texelFetch(lightDataTexture, ivec2(3, index), 0).xyz;
		vec3 right = normalize(tile.w > 0.5 ? vec3(0.0, ahead.z, -ahead.y) : vec3(ahead.z, 0.0, -ahead.x));
		vec3 moved = fromLight + facing * (dot(fromLight, ahead) * look.w);

		at = vec3(vec2(dot(moved, right), dot(moved, cross(ahead, right))) * tile.z, dot(moved, ahead));
		tiles = tile.xy;

		if (max(abs(at.x), abs(at.y)) > at.z) {
			return 1.0;
		}
	} else {
		vec3 off = abs(fromLight);
		vec3 moved = fromLight + facing * (max(max(off.x, off.y), off.z) * look.w);
		vec3 away = abs(moved);

		int axis = 3;
		float ahead = moved.z;
		at = vec3(moved.xy, away.z);

		if (away.x >= max(away.y, away.z)) {
			axis = 1;
			ahead = moved.x;
			at = vec3(moved.zy, away.x);
		} else if (away.y >= away.z) {
			axis = 2;
			ahead = moved.y;
			at = vec3(moved.xz, away.y);
		}

		vec4 sides = texelFetch(lightDataTexture, ivec2(axis, row), 0);
		tiles = ahead < 0.0 ? sides.zw : sides.xy;
		at.xy *= max(${minShare}, 1.0 - 4.0 * max(2.0, ceil(softness * ${filterRadius} + 1.0)) / size);
	}

	float light = readShamash(atlas, tiles, size, at.xy / at.z * 0.5 + 0.5, 1.0 - look.y / at.z - info.y, softness);
	return mix(fract(look.z) / ${darknessShare}, 1.0, light);
}

vec3 getShamashFacing(vec3 position, vec3 view) {
	vec3 facing = cross(dFdx(position), dFdy(position));
	return facing / max(length(facing), 1e-20) * (dot(facing, view) < 0.0 ? -1.0 : 1.0);
}
#endif
`;

/**
 * Returns the function that tells how much of a light reaches a position, in WGSL.
 * @param declaration defines the name and the parameters of the function.
 * @param read defines the function that returns the code that reads what is stored of the lights, at the given column and row.
 * @param atlas defines the code of the texture that contains what is seen from the lights and of its sampler.
 * @param info defines the code of the information about the shadows.
 */
function getLightFunctionWGSL(declaration: string, read: (column: string, row: string) => string, atlas: string, info: string): string {
	return /* wgsl */ `
fn ${declaration} -> f32 {
	let row = u32(${info}.x) + index;

	let look = ${read("0u", "row")};
	if (look.x == 0.0) {
		return 1.0;
	}

	let size = abs(look.x);
	let softness = floor(look.z) / ${softnessSteps};
	var at: vec3f;
	var tiles: vec2f;

	if (look.x < 0.0) {
		let tile = ${read("1u", "row")};
		let ahead = ${read("3u", "index")}.xyz;
		let right = normalize(select(vec3f(ahead.z, 0.0, -ahead.x), vec3f(0.0, ahead.z, -ahead.y), tile.w > 0.5));
		let moved = fromLight + facing * (dot(fromLight, ahead) * look.w);

		at = vec3f(vec2f(dot(moved, right), dot(moved, cross(ahead, right))) * tile.z, dot(moved, ahead));
		tiles = tile.xy;

		if (max(abs(at.x), abs(at.y)) > at.z) {
			return 1.0;
		}
	} else {
		let off = abs(fromLight);
		let moved = fromLight + facing * (max(max(off.x, off.y), off.z) * look.w);
		let away = abs(moved);

		var axis = 3u;
		var ahead = moved.z;
		at = vec3f(moved.xy, away.z);

		if (away.x >= max(away.y, away.z)) {
			axis = 1u;
			ahead = moved.x;
			at = vec3f(moved.zy, away.x);
		} else if (away.y >= away.z) {
			axis = 2u;
			ahead = moved.y;
			at = vec3f(moved.xz, away.y);
		}

		let sides = ${read("axis", "row")};
		tiles = select(sides.xy, sides.zw, ahead < 0.0);
		at = vec3f(at.xy * max(${minShare}, 1.0 - 4.0 * max(2.0, ceil(softness * ${filterRadius} + 1.0)) / size), at.z);
	}

	let light = readShamash(${atlas}, tiles, size, at.xy / at.z * 0.5 + 0.5, 1.0 - look.y / at.z - ${info}.y, softness);
	return mix(fract(look.z) / ${darknessShare}, 1.0, light);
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
	(column, row) => `${shamashLampsBufferName}{X}[${row} * 5u + ${column}]`,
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

fn readShamash(atlas: texture_depth_2d_array, atlasSampler: sampler_comparison, tiles: vec2f, size: f32, at: vec2f, depth: f32, softness: f32) -> f32 {
	let high = floor(tiles / 4096.0);
	let low = tiles - high * 4096.0;
	let row = floor(low / 64.0);
	let column = low - row * 64.0;

	var light = 1.0;
	if (tiles.x >= 0.0) {
		light = filterShamash(atlas, atlasSampler, (vec2f(column.x, row.x) * ${tileUnit} + at * size) / ${layerSize}, i32(high.x), depth, softness / ${layerSize});
	}
	if (tiles.y >= 0.0 && light > 0.0) {
		light = min(light, filterShamash(atlas, atlasSampler, (vec2f(column.y, row.y) + at * exp2(high.y)) * ${tileUnit} / ${layerSize}, 0, depth, softness / ${layerSize}));
	}

	return light;
}

${getLightFunctionWGSL(
	"getShamashLight(lightDataTexture: texture_2d<f32>, atlas: texture_depth_2d_array, atlasSampler: sampler_comparison, info: vec3f, index: u32, fromLight: vec3f, facing: vec3f)",
	(column, row) => `textureLoad(lightDataTexture, vec2u(${column}, ${row}), 0)`,
	"atlas, atlasSampler",
	"info"
)}
fn getShamashFacing(position: vec3f, view: vec3f) -> vec3f {
	let facing = cross(dpdx(position), dpdy(position));
	return facing / max(length(facing), 1e-20) * select(1.0, -1.0, dot(facing, view) < 0.0);
}
#endif
`;
