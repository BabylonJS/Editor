import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";

import { shamashShadersVersion } from "./shadow-functions";

/**
 * Defines the name of the shader that draws what is seen from the lights in the shader store of Babylon.js.
 */
export const shamashDepthShaderName = `shamashDepth${shamashShadersVersion}`;

/**
 * Defines the width, in texels, of the texture that contains all that is drawn in a frame.
 */
export const shamashDataTextureWidth = 1024;

/**
 * Defines the number of texels used by a tile and by a caster in the texture that contains all that is drawn in a frame.
 */
export const shamashTileTexels = 4;
export const shamashCasterTexels = 3;

const fetchMask = shamashDataTextureWidth - 1;
const fetchShift = Math.log2(shamashDataTextureWidth);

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

	vec4 shamashFetch(int index) {
		return texelFetch(shamashDataSampler, ivec2(index & ${fetchMask}, index >> ${fetchShift}), 0);
	}

	void main(void) {
		vec3 positionUpdated = position;

		#include<morphTargetsVertexGlobal>
		#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]

		vec4 pair = shamashFetch(shamashFirstPair + gl_InstanceID);
		int tile = int(pair.x);
		int caster = int(pair.y);

		mat4 finalWorld = transpose(mat4(shamashFetch(caster), shamashFetch(caster + 1), shamashFetch(caster + 2), vec4(0.0, 0.0, 0.0, 1.0)));

		#include<bonesVertex>
		#include<bakedVertexAnimation>

		vec4 place = shamashFetch(tile);
		vec4 right = shamashFetch(tile + 1);
		vec4 up = shamashFetch(tile + 2);
		vec4 ahead = shamashFetch(tile + 3);

		vec3 off = (finalWorld * vec4(positionUpdated, 1.0)).xyz - place.xyz;
		vec3 way = vec3(dot(off, right.xyz) * right.w, dot(off, up.xyz) * right.w, dot(off, ahead.xyz));

		vec2 middle = vec2(mod(ahead.w, 4096.0), floor(ahead.w / 4096.0)) / 1024.0 - 1.0;
		gl_Position = vec4(way.xy * up.w + middle * way.z, way.z - 2.0 * place.w, way.z);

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

	fn shamashFetch(index : i32) -> vec4f {
		return textureLoad(shamashDataSampler, vec2i(index & ${fetchMask}, index >> ${fetchShift}u), 0);
	}

	@vertex
	fn main(input : VertexInputs) -> FragmentInputs {
		var positionUpdated : vec3f = vertexInputs.position;

		#include<morphTargetsVertexGlobal>
		#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]

		let pair = shamashFetch(uniforms.shamashFirstPair + i32(vertexInputs.instanceIndex));
		let tile = i32(pair.x);
		let caster = i32(pair.y);

		var finalWorld : mat4x4f = transpose(mat4x4f(shamashFetch(caster), shamashFetch(caster + 1), shamashFetch(caster + 2), vec4f(0.0, 0.0, 0.0, 1.0)));

		#include<bonesVertex>
		#include<bakedVertexAnimation>

		let place = shamashFetch(tile);
		let right = shamashFetch(tile + 1);
		let up = shamashFetch(tile + 2);
		let ahead = shamashFetch(tile + 3);

		let off = (finalWorld * vec4f(positionUpdated, 1.0)).xyz - place.xyz;
		let way = vec3f(dot(off, right.xyz) * right.w, dot(off, up.xyz) * right.w, dot(off, ahead.xyz));

		let middle = vec2f(ahead.w % 4096.0, floor(ahead.w / 4096.0)) / 1024.0 - 1.0;
		vertexOutputs.position = vec4f(way.xy * up.w + middle * way.z, way.z - place.w, way.z);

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
