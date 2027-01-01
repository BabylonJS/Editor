import { describe, expect, test, vi } from "vitest";

import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";

import "@babylonjs/core/Shaders/ShadersInclude/lightFragment";
import "@babylonjs/core/Shaders/ShadersInclude/lightUboDeclaration";
import "@babylonjs/core/Shaders/ShadersInclude/lightFragmentDeclaration";
import "@babylonjs/core/Shaders/ShadersInclude/lightsFragmentFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/clusteredLightingFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/pbrBRDFFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/pbrClusteredLightingFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/pbrDirectLightingFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/pbrDirectLightingSetupFunctions";

import "@babylonjs/core/ShadersWGSL/ShadersInclude/lightFragment";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/lightUboDeclaration";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/clusteredLightingCompute";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/clusteredLightingFunctions";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/pbrClusteredLightingFunctions";

import { isPatchedByAnotherVersion, needsShamashBoundedLoops, patchLightIncludes } from "../../../src/rendering/shamash/light-shaders";
import { shamashBoundedLoopsDefine, shamashDefine, shamashVersionMark } from "../../../src/rendering/shamash/shadow-functions";

const languages = [
	{ name: "GLSL", language: ShaderLanguage.GLSL, includes: { ...ShaderStore.IncludesShadersStore } },
	{ name: "WGSL", language: ShaderLanguage.WGSL, includes: { ...ShaderStore.IncludesShadersStoreWGSL } },
];

describe("rendering/shamash/light-shaders", () => {
	// Fails when the shaders of Babylon.js have changed: the patches of "light-shaders.ts" must be adapted to the new ones.
	test.each(languages)("should be able to edit the $name includes of the version of Babylon.js that is used", ({ language, includes }) => {
		const patched = { ...includes };

		expect(patchLightIncludes(patched, language)).toEqual([]);

		expect(patched.lightFragment).not.toBe(includes.lightFragment);
		expect(patched.lightUboDeclaration).toContain("shadowTexture{X}");
		expect(patched.clusteredLightingFunctions).toContain("getShamashLight(");
		expect(patched.pbrClusteredLightingFunctions).toContain("getShamashLight");
	});

	// The loops whose end is not known are what costs the most on WebGL.
	test("should have all the loops over the lights end in GLSL", () => {
		const patched = { ...languages[0].includes };
		patchLightIncludes(patched, ShaderLanguage.GLSL);

		for (const name of ["lightsFragmentFunctions", "clusteredLightingFunctions", "pbrClusteredLightingFunctions"]) {
			const used = keepDefined(patched[name], shamashBoundedLoopsDefine);

			expect(used, name).toContain("for (int shamashBatch=0; shamashBatch<1024; ++shamashBatch)");
			expect(used, name).toContain("for (int shamashBit=0; shamashBit<CLUSTLIGHT_BATCH; ++shamashBit)");
			expect(used, name).not.toMatch(/while\s*\(|i<=batchRange\.y; i\+=1/);
		}
	});

	// The same light is computed with less work, as long as Babylon.js computes it as expected.
	test("should only compute the diffuse light itself when Babylon.js does it as expected", () => {
		const { includes } = languages[0];
		const own = "info.diffuse=computeShamashDiffuse(";

		const patched = { ...includes };
		expect(patchLightIncludes(patched, ShaderLanguage.GLSL)).toEqual([]);
		expect(patched.pbrClusteredLightingFunctions).toContain(own);

		const changed: Record<string, string> = { ...includes, pbrBRDFFunctions: includes.pbrBRDFFunctions.replace("return (f_ss+f_ms);", "return f_ss;") };
		expect(patchLightIncludes(changed, ShaderLanguage.GLSL)).toEqual([]);
		expect(changed.pbrClusteredLightingFunctions).not.toContain(own);
	});

	test.each(languages)("should only add $name code that is compiled when a light generates shadows", ({ language, includes }) => {
		const patched = { ...includes };
		patchLightIncludes(patched, language);

		for (const name of Object.keys(patched)) {
			if (patched[name] === includes[name]) {
				continue;
			}

			expect(removeShadows(patched[name])).toBe(removeShadows(includes[name]));
		}
	});

	test.each(languages)("should edit the $name includes only once", ({ language, includes }) => {
		const patched = { ...includes };
		patchLightIncludes(patched, language);

		const again = { ...patched };
		expect(patchLightIncludes(again, language)).toEqual([]);
		expect(again).toEqual(patched);
	});

	test.each(languages)("should recognize the $name includes edited by another version", ({ language, includes }) => {
		const patched = { ...includes };
		expect(isPatchedByAnotherVersion(patched)).toBe(false);

		patchLightIncludes(patched, language);
		expect(isPatchedByAnotherVersion(patched)).toBe(false);

		patched.clusteredLightingFunctions = patched.clusteredLightingFunctions.replace(shamashVersionMark, "// Shamash 0.");
		expect(isPatchedByAnotherVersion(patched)).toBe(true);
	});

	test.each(languages)("should edit nothing if one of the $name includes is not as expected", ({ language, includes }) => {
		const unexpected = { ...includes, lightUboDeclaration: "something else" };
		const patched = { ...unexpected };

		expect(patchLightIncludes(patched, language)).toEqual(["lightUboDeclaration"]);
		expect(patched).toEqual(unexpected);
	});

	test("should only have the loops end where the browser writes at each of their iterations", () => {
		const engine = (isWebGPU: boolean, renderer: string) => ({ isWebGPU, getGlInfo: () => ({ renderer }) }) as unknown as AbstractEngine;

		expect(needsShamashBoundedLoops(engine(false, "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max, Unspecified Version)"))).toBe(true);
		expect(needsShamashBoundedLoops(engine(false, "Apple GPU"))).toBe(true);

		expect(needsShamashBoundedLoops(engine(true, "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max, Unspecified Version)"))).toBe(false);
		expect(needsShamashBoundedLoops(engine(false, "Apple M1, or similar"))).toBe(false);
		expect(needsShamashBoundedLoops(engine(false, "ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11 vs_5_0 ps_5_0, D3D11)"))).toBe(false);
	});

	test("should tell when the shadows are not available", async () => {
		vi.resetModules();

		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const source = ShaderStore.IncludesShadersStore.lightFragment;
		ShaderStore.IncludesShadersStore.lightFragment = "something else";

		const { installShamashLightShaders } = await import("../../../src/rendering/shamash/light-shaders");
		expect(await installShamashLightShaders(ShaderLanguage.GLSL, true)).toBe(false);
		expect(warn).not.toHaveBeenCalled();
		expect(await installShamashLightShaders(ShaderLanguage.GLSL)).toBe(false);
		expect(warn).toHaveBeenCalledOnce();

		ShaderStore.IncludesShadersStore.lightFragment = source;
		warn.mockRestore();
	});
});

/**
 * Keeps what is compiled in the blocks that depend on the given define when it is there.
 */
function keepDefined(source: string, define: string): string {
	return source.replace(new RegExp(`#ifdef ${define}\\n([\\s\\S]*?)\\n#else\\n[\\s\\S]*?\\n#endif`, "g"), "$1");
}

/**
 * Removes all that is compiled only when a light generates shadows, then the spaces.
 */
function removeShadows(source: string): string {
	const kept: string[] = [];
	const stack: { isShadow: boolean; isKept: boolean }[] = [];

	for (const line of source.split("\n")) {
		const directive = line.trim();

		if (/^#\s*if/.test(directive)) {
			const isShadow = directive.includes(shamashDefine);
			stack.push({ isShadow, isKept: !isShadow });
			if (isShadow) {
				continue;
			}
		} else if (stack[stack.length - 1]?.isShadow) {
			if (/^#\s*else/.test(directive)) {
				stack[stack.length - 1].isKept = true;
				continue;
			}
			if (/^#\s*endif/.test(directive)) {
				stack.pop();
				continue;
			}
		} else if (/^#\s*endif/.test(directive)) {
			if (stack.every(({ isKept }) => isKept)) {
				kept.push(line);
			}
			stack.pop();
			continue;
		}

		if (stack.every(({ isKept }) => isKept)) {
			kept.push(line);
		}
	}

	return kept.join("").replace(/\s+/g, "");
}
