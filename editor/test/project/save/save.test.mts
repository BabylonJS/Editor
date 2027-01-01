import { beforeEach, describe, expect, test, vi } from "vitest";

import { toast } from "sonner";

import { saveScene } from "../../../src/project/save/scene";
import { saveProject } from "../../../src/project/save/save";
import { isLoadingScene } from "../../../src/project/load/scene";

vi.mock("electron", () => ({
	ipcRenderer: { send: vi.fn() },
}));

vi.mock("fs-extra", () => ({
	writeJSON: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), { dismiss: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

vi.mock("../../../src/project/load/scene", () => ({ isLoadingScene: vi.fn() }));
vi.mock("../../../src/project/save/scene", () => ({ saveScene: vi.fn() }));
vi.mock("../../../src/project/save/progress", () => ({ EditorSaveProjectProgressComponent: () => null }));
vi.mock("../../../src/project/export/export", () => ({ exportProject: vi.fn() }));
vi.mock("../../../src/tools/scene/screenshot", () => ({ getBase64SceneScreenshot: vi.fn() }));

describe("project/save/save", () => {
	const setRenderScene = vi.fn();

	const editor = {
		props: {},
		state: { projectPath: "/project/project.bjseditor", lastOpenedScenePath: "/project/assets/example.scene", plugins: [] },
		layout: { console: { log: vi.fn(), error: vi.fn() }, preview: { state: {}, scene: {}, setRenderScene } },
	} as any;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	test("doesn't save a scene that is still loading, as all that is not loaded yet would be lost", async () => {
		vi.mocked(isLoadingScene).mockReturnValue(true);

		await saveProject(editor);

		expect(saveScene).not.toHaveBeenCalled();
		// The rendering is disabled until the scene is loaded.
		expect(setRenderScene).not.toHaveBeenCalled();
		expect(toast.warning).toHaveBeenCalledOnce();
	});

	test("saves the scene once it is loaded", async () => {
		vi.mocked(isLoadingScene).mockReturnValue(false);

		await saveProject(editor);

		expect(saveScene).toHaveBeenCalledExactlyOnceWith(editor, "/project", "/project/assets/example.scene");
		expect(toast.error).not.toHaveBeenCalled();
		expect(toast.warning).not.toHaveBeenCalled();
	});
});
