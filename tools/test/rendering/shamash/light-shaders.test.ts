import { describe, expect, test, vi } from "vitest";

import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";

import "@babylonjs/core/Shaders/ShadersInclude/lightFragment";
import "@babylonjs/core/Shaders/ShadersInclude/lightUboDeclaration";
import "@babylonjs/core/Shaders/ShadersInclude/lightFragmentDeclaration";
import "@babylonjs/core/Shaders/ShadersInclude/lightsFragmentFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/clusteredLightingFunctions";
import "@babylonjs/core/Shaders/ShadersInclude/pbrClusteredLightingFunctions";

import "@babylonjs/core/ShadersWGSL/ShadersInclude/lightFragment";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/lightUboDeclaration";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/clusteredLightingCompute";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/clusteredLightingFunctions";
import "@babylonjs/core/ShadersWGSL/ShadersInclude/pbrClusteredLightingFunctions";

import { isPatchedByAnotherVersion, patchLightIncludes } from "../../../src/rendering/shamash/light-shaders";
import { shamashDefine, shamashVersionMark } from "../../../src/rendering/shamash/shadow-functions";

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
		expect(patched.pbrClusteredLightingFunctions).toContain("getShamashLight(");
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

	test("should tell when the shadows are not available", async () => {
		vi.resetModules();

		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const source = ShaderStore.IncludesShadersStore.lightFragment;
		ShaderStore.IncludesShadersStore.lightFragment = "something else";

		const { installShamashLightShaders } = await import("../../../src/rendering/shamash/light-shaders");
		expect(await installShamashLightShaders(ShaderLanguage.GLSL)).toBe(false);
		expect(warn).toHaveBeenCalledOnce();

		ShaderStore.IncludesShadersStore.lightFragment = source;
		warn.mockRestore();
	});
});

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
