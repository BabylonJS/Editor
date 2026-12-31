import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";

import { shamashShadersVersion } from "./shadow-functions";

/**
 * Defines the name of the shader that draws what is seen from the lights in the shader store of Babylon.js.
 */
export const shamashDepthShaderName = `shamashDepth${shamashShadersVersion}`;

/**
 * Defines the number of texels used, in the texture that contains all that is drawn in a frame, by a mesh drawn in a tile:
 * - 0 to 2: what takes a position of the mesh to what is seen through the tile, row by row: to the right, up and ahead,
 * - 3: size of the tile relative to its layer, position of its middle in the layer, and distance under which nothing is drawn.
 */
export const shamashPairTexels = 4;

/**
 * Defines the number of meshes drawn in a tile that are stored in each row of this texture. On WebGPU, Babylon.js uses a temporary buffer to
 * update the textures whose rows are a multiple of 256 bytes, which takes far longer: this one must not be.
 */
export const shamashPairsPerRow = 255;

// The depth that is stored is 1 - near / z: straight lines and flat surfaces remain straight and flat in a tile, whatever their distance.
const vertexShader = /* glsl */ `
	precision highp float;

	attribute vec3 position;

	#ifdef ALPHATEST
		#ifdef UV2
			attribute vec2 uv2;
		#else
			attribute vec2 uv;
		#endif

		uniform mat4 diffuseMatrix;
		varying vec2 vUV;
	#endif

	#include<bonesDeclaration>
	#include<bakedVertexAnimationDeclaration>
	#include<morphTargetsVertexGlobalDeclaration>
	#include<morphTargetsVertexDeclaration>[0..maxSimultaneousMorphTargets]

	uniform highp sampler2D shamashDataSampler;
	uniform int shamashFirstPair;

	#ifdef SHAMASH_CLIP
		varying vec3 vShamashWay;
	#endif

	void main(void) {
		vec3 positionUpdated = position;

		#include<morphTargetsVertexGlobal>
		#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]

		int pair = shamashFirstPair + gl_InstanceID;
		ivec2 at = ivec2((pair % ${shamashPairsPerRow}) * ${shamashPairTexels}, pair / ${shamashPairsPerRow});

		vec4 right = texelFetch(shamashDataSampler, at, 0);
		vec4 up = texelFetch(shamashDataSampler, at + ivec2(1, 0), 0);
		vec4 ahead = texelFetch(shamashDataSampler, at + ivec2(2, 0), 0);
		vec4 place = texelFetch(shamashDataSampler, at + ivec2(3, 0), 0);

		mat4 finalWorld = transpose(mat4(right, up, ahead, vec4(0.0, 0.0, 0.0, 1.0)));

		#include<bonesVertex>
		#include<bakedVertexAnimation>

		vec3 way = (finalWorld * vec4(positionUpdated, 1.0)).xyz;
		gl_Position = vec4(way.xy * place.x + place.yz * way.z, way.z - 2.0 * place.w, way.z);

		#ifdef SHAMASH_CLIP
			vShamashWay = way;
		#endif

		#ifdef ALPHATEST
			#ifdef UV2
				vUV = vec2(diffuseMatrix * vec4(uv2, 1.0, 0.0));
			#else
				vUV = vec2(diffuseMatrix * vec4(uv, 1.0, 0.0));
			#endif
		#endif
	}
`;

const fragmentShader = /* glsl */ `
	precision highp float;

	#ifdef ALPHATEST
		uniform sampler2D diffuseSampler;
		uniform float alphaCutOff;
		varying vec2 vUV;
	#endif

	#ifdef SHAMASH_CLIP
		varying vec3 vShamashWay;
	#endif

	void main(void) {
		#ifdef SHAMASH_CLIP
			// The neighboring tiles are not the ones of this light.
			if (max(abs(vShamashWay.x), abs(vShamashWay.y)) > vShamashWay.z) {
				discard;
			}
		#endif

		#ifdef ALPHATEST
			if (texture2D(diffuseSampler, vUV).a < alphaCutOff) {
				discard;
			}
		#endif
	}
`;

const vertexShaderWGSL = /* wgsl */ `
	attribute position : vec3f;

	#ifdef ALPHATEST
		#ifdef UV2
			attribute uv2 : vec2f;
		#else
			attribute uv : vec2f;
		#endif

		uniform diffuseMatrix : mat4x4f;
		varying vUV : vec2f;
	#endif

	#include<bonesDeclaration>
	#include<bakedVertexAnimationDeclaration>
	#include<morphTargetsVertexGlobalDeclaration>
	#include<morphTargetsVertexDeclaration>[0..maxSimultaneousMorphTargets]

	var shamashDataSampler : texture_2d<f32>;
	uniform shamashFirstPair : i32;

	#ifdef SHAMASH_CLIP
		varying vShamashWay : vec3f;
	#endif

	@vertex
	fn main(input : VertexInputs) -> FragmentInputs {
		var positionUpdated : vec3f = vertexInputs.position;

		#include<morphTargetsVertexGlobal>
		#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]

		let pair = uniforms.shamashFirstPair + i32(vertexInputs.instanceIndex);
		let at = vec2i((pair % ${shamashPairsPerRow}) * ${shamashPairTexels}, pair / ${shamashPairsPerRow});

		let right = textureLoad(shamashDataSampler, at, 0);
		let up = textureLoad(shamashDataSampler, at + vec2i(1, 0), 0);
		let ahead = textureLoad(shamashDataSampler, at + vec2i(2, 0), 0);
		let place = textureLoad(shamashDataSampler, at + vec2i(3, 0), 0);

		var finalWorld : mat4x4f = transpose(mat4x4f(right, up, ahead, vec4f(0.0, 0.0, 0.0, 1.0)));

		#include<bonesVertex>
		#include<bakedVertexAnimation>

		let way = (finalWorld * vec4f(positionUpdated, 1.0)).xyz;
		vertexOutputs.position = vec4f(way.xy * place.x + place.yz * way.z, way.z - place.w, way.z);

		#ifdef SHAMASH_CLIP
			vertexOutputs.vShamashWay = way;
		#endif

		#ifdef ALPHATEST
			#ifdef UV2
				vertexOutputs.vUV = (uniforms.diffuseMatrix * vec4f(vertexInputs.uv2, 1.0, 0.0)).xy;
			#else
				vertexOutputs.vUV = (uniforms.diffuseMatrix * vec4f(vertexInputs.uv, 1.0, 0.0)).xy;
			#endif
		#endif
	}
`;

const fragmentShaderWGSL = /* wgsl */ `
	#ifdef ALPHATEST
		var diffuseSamplerSampler : sampler;
		var diffuseSampler : texture_2d<f32>;
		uniform alphaCutOff : f32;
		varying vUV : vec2f;
	#endif

	#ifdef SHAMASH_CLIP
		varying vShamashWay : vec3f;
	#endif

	@fragment
	fn main(input : FragmentInputs) -> FragmentOutputs {
		#ifdef ALPHATEST
			let alpha = textureSample(diffuseSampler, diffuseSamplerSampler, fragmentInputs.vUV).a;
		#endif

		#ifdef SHAMASH_CLIP
			// The neighboring tiles are not the ones of this light.
			if (max(abs(fragmentInputs.vShamashWay.x), abs(fragmentInputs.vShamashWay.y)) > fragmentInputs.vShamashWay.z) {
				discard;
			}
		#endif

		#ifdef ALPHATEST
			if (alpha < uniforms.alphaCutOff) {
				discard;
			}
		#endif
	}
`;

const boneShader = /* wgsl */ `
	@group(0) @binding(0) var bones : texture_2d<f32>;

	fn followBone(index : i32, position : vec4f) -> vec4f {
		let width = i32(textureDimensions(bones).x);
		let at = vec2i((index * 4) % width, (index * 4) / width);

		return textureLoad(bones, at, 0) * position.x +
			textureLoad(bones, at + vec2i(1, 0), 0) * position.y +
			textureLoad(bones, at + vec2i(2, 0), 0) * position.z +
			textureLoad(bones, at + vec2i(3, 0), 0) * position.w;
	}
`;

/**
 * Returns the shader used by the meshes that are drawn without the effects of Babylon.js, on WebGPU. @see ShamashDirectDraws
 * The render targets are upside down for Babylon.js, which turns its own shaders over by itself.
 * @param influencersCount defines the number of bones each vertex follows, 0 for the meshes that are not deformed.
 * @param areIndicesIntegers defines wether or not the indices of the bones are stored as integers.
 */
export function getShamashDirectDepthShader(influencersCount: number, areIndicesIntegers: boolean): string {
	const indicesType = areIndicesIntegers ? "vec4u" : "vec4f";

	const attributes = [
		"@location(0) position : vec3f",
		...(influencersCount > 0 ? [`@location(5) indices : ${indicesType}`, "@location(6) weights : vec4f"] : []),
		...(influencersCount > 4 ? [`@location(7) moreIndices : ${indicesType}`, "@location(8) moreWeights : vec4f"] : []),
	];

	const followedBones = Array.from({ length: influencersCount }, (_, index) => {
		const [indices, weights] = index < 4 ? ["indices", "weights"] : ["moreIndices", "moreWeights"];
		return `followBone(i32(vertex.${indices}[${index % 4}]), position) * vertex.${weights}[${index % 4}]`;
	});

	return /* wgsl */ `
		struct Vertex {
			${attributes.join(",\n			")},
		}

		struct Pair {
			@location(1) right : vec4f,
			@location(2) up : vec4f,
			@location(3) ahead : vec4f,
			@location(4) place : vec4f,
		}

		struct Clipped {
			@builtin(position) position : vec4f,
			@location(0) way : vec3f,
		}

		${influencersCount > 0 ? boneShader : ""}

		fn getWay(vertex : Vertex, pair : Pair) -> vec3f {
			let position = vec4f(vertex.position, 1.0);
			let local = ${followedBones.join(" + ") || "position"};
			return vec3f(dot(pair.right, local), dot(pair.up, local), dot(pair.ahead, local));
		}

		fn getPosition(way : vec3f, place : vec4f) -> vec4f {
			let at = way.xy * place.x + place.yz * way.z;
			return vec4f(at.x, -at.y, way.z - place.w, way.z);
		}

		@vertex
		fn draw(vertex : Vertex, pair : Pair) -> @builtin(position) vec4f {
			return getPosition(getWay(vertex, pair), pair.place);
		}

		@vertex
		fn drawClipped(vertex : Vertex, pair : Pair) -> Clipped {
			let way = getWay(vertex, pair);
			return Clipped(getPosition(way, pair.place), way);
		}

		@fragment
		fn clip(vertex : Clipped) {
			// The neighboring tiles are not the ones of this light.
			if (max(abs(vertex.way.x), abs(vertex.way.y)) > vertex.way.z) {
				discard;
			}
		}
	`;
}

/**
 * Registers the shader that draws what is seen from the lights in the shader store of Babylon.js.
 * @param shaderLanguage defines the language the shader is registered for.
 */
export async function registerShamashDepthShader(shaderLanguage: ShaderLanguage): Promise<void> {
	if (shaderLanguage === ShaderLanguage.WGSL) {
		// Contains all the includes needed to deform the meshes.
		await import("@babylonjs/core/ShadersWGSL/shadowMap.vertex");

		ShaderStore.ShadersStoreWGSL[`${shamashDepthShaderName}VertexShader`] = vertexShaderWGSL;
		ShaderStore.ShadersStoreWGSL[`${shamashDepthShaderName}PixelShader`] = fragmentShaderWGSL;
		return;
	}

	await import("@babylonjs/core/Shaders/shadowMap.vertex");

	ShaderStore.ShadersStore[`${shamashDepthShaderName}VertexShader`] = vertexShader;
	ShaderStore.ShadersStore[`${shamashDepthShaderName}PixelShader`] = fragmentShader;
}
