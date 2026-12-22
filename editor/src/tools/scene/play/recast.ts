import { Raw } from "@recast-navigation/core";

/**
 * The classes of Recast whose objects call functions given by the scripts, like "new TileCacheMeshProcess(process)" of
 * @recast-navigation/core does: the bindings keep these objects, and so their functions, until they are destroyed.
 */
const classesCallingScripts = ["TileCacheMeshProcess", "RecastBuildContextJsImpl"];

let pointersBeforePlay: Map<string, Set<string>> | null = null;

/**
 * Remembers the objects of Recast that call functions of scripts before the game / application plays.
 */
export function saveRecastObjects(): void {
	pointersBeforePlay = new Map();

	for (const [className, objects] of getObjectsCallingScripts()) {
		pointersBeforePlay.set(className, new Set(Object.keys(objects)));
	}
}

/**
 * Makes the objects of Recast that call functions of scripts, made since "saveRecastObjects", call nothing more. The scripts played get the
 * Recast of the editor (see editor/overrides.ts), loaded for as long as the editor runs: one of these objects the game / application
 * didn't destroy would keep it in memory once stopped, with all that its functions reach. They are not destroyed, as what was made with
 * them may still use them.
 */
export function releaseRecastObjectsOfPlay(): void {
	for (const [className, objects] of getObjectsCallingScripts()) {
		const pointers = pointersBeforePlay?.get(className);

		for (const [pointer, object] of Object.entries(objects)) {
			if (pointers?.has(pointer)) {
				continue;
			}

			for (const key of Object.keys(object)) {
				if (typeof object[key] === "function") {
					object[key] = () => {};
				}
			}
		}
	}

	pointersBeforePlay = null;
}

function getObjectsCallingScripts(): [string, Record<string, any>][] {
	// Undefined until Recast is initialized.
	const module = (Raw as any).Module;
	if (!module?.getCache) {
		return [];
	}

	return classesCallingScripts.filter((className) => module[className]).map((className) => [className, module.getCache(module[className]) ?? {}]);
}
