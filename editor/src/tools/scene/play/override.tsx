import { ipcRenderer } from "electron";
import { isAbsolute } from "path";
import { join, dirname } from "path/posix";

import { Engine, WebRequest, Observable, Observer, ExitPointerlock, ExitFullscreen, SerializationHelper } from "babylonjs";

import { getCurrentCallStack, isValidUrl } from "../../tools";

import { Editor } from "../../../editor/main";

import { provideBabylonInternals } from "./internals";
import { releaseRecastObjectsOfPlay, saveRecastObjects } from "./recast";

const savedConsoleMethods: Record<string, any> = {
	log: console.log,
	info: console.info,
	warn: console.warn,
	error: console.error,
};

const savedWindowMethods: Record<string, any> = {
	fetch: window.fetch,

	setTimeout: window.setTimeout,
	clearTimeout: window.clearTimeout,

	setInterval: window.setInterval,
	clearInterval: window.clearInterval,
};

const savedWebRequestMethods: Record<string, any> = {
	open: WebRequest.prototype.open,
};

const savedEngineMethods: Record<string, any> = {
	activeRenderLoops: [],
	createTexture: Engine.prototype.createTexture,
	createCubeTexture: Engine.prototype.createCubeTexture,
	createRawCubeTextureFromUrl: Engine.prototype.createRawCubeTextureFromUrl,
};

const savedTextureMethods: Record<string, any> = {
	textureParser: null,
};

const savedObservableMethods: Record<string, any> = {
	add: Observable.prototype.add,
	addOnce: Observable.prototype.addOnce,
	remove: Observable.prototype.remove,
	clear: Observable.prototype.clear,
};

// Of every event target (the window and the document too, which are no HTML elements): the listeners the game / application adds to them would
// stay, run and keep it in memory once it is stopped.
const savedEventTargetMethods: Record<string, any> = {
	addEventListener: EventTarget.prototype.addEventListener,
	removeEventListener: EventTarget.prototype.removeEventListener,
};

const savedObservableListeners: {
	callback: any;
	observer: Observer<any>;
	observable: Observable<any>;
}[] = [];

const savedEventTargetListeners: {
	target: EventTarget;
	type: string;
	listener: EventListenerOrEventListenerObject;
	options?: boolean | AddEventListenerOptions;
}[] = [];

const savedTimeoutIds: number[] = [];
const savedIntervalIds: number[] = [];

/**
 * To play scene inline in the editor, we need to override some methods.
 * This function restores all the orignal methods for all object that have been overridden.
 */
export function restorePlayOverrides(editor: Editor) {
	ipcRenderer.sendSync("editor:play-public-directory", null);

	releaseRecastObjectsOfPlay();

	console.log = savedConsoleMethods.log;
	console.info = savedConsoleMethods.info;
	console.warn = savedConsoleMethods.warn;
	console.error = savedConsoleMethods.error;

	stopListeningUncaughtErrors();

	window.fetch = savedWindowMethods.fetch;

	window.setTimeout = savedWindowMethods.setTimeout;
	window.clearTimeout = savedWindowMethods.clearTimeout;

	window.setInterval = savedWindowMethods.setInterval;
	window.clearInterval = savedWindowMethods.clearInterval;

	savedTimeoutIds.forEach((id) => {
		clearTimeout(id);
	});
	savedTimeoutIds.splice(0, savedTimeoutIds.length);

	savedIntervalIds.forEach((id) => {
		clearInterval(id);
	});
	savedIntervalIds.splice(0, savedIntervalIds.length);

	WebRequest.prototype.open = savedWebRequestMethods.open;

	editor.layout.preview.engine.stopRenderLoop();
	savedEngineMethods.activeRenderLoops.forEach((loop) => {
		editor.layout.preview.engine.runRenderLoop(loop);
	});

	Engine.prototype.createTexture = savedEngineMethods.createTexture;
	Engine.prototype.createCubeTexture = savedEngineMethods.createCubeTexture;
	Engine.prototype.createRawCubeTextureFromUrl = savedEngineMethods.createRawCubeTextureFromUrl;

	SerializationHelper._TextureParser = savedTextureMethods.textureParser;

	Observable.prototype.add = savedObservableMethods.add;
	Observable.prototype.addOnce = savedObservableMethods.addOnce;
	Observable.prototype.remove = savedObservableMethods.remove;
	Observable.prototype.clear = savedObservableMethods.clear;

	savedObservableListeners.forEach((listener) => {
		listener.observable.remove(listener.observer);
	});
	savedObservableListeners.splice(0, savedObservableListeners.length);

	EventTarget.prototype.addEventListener = savedEventTargetMethods.addEventListener;
	EventTarget.prototype.removeEventListener = savedEventTargetMethods.removeEventListener;

	savedEventTargetListeners.forEach((listener) => {
		// With the options it was added with: a listener added for the capture phase is only removed for it.
		listener.target.removeEventListener(listener.type, listener.listener, listener.options);
	});
	savedEventTargetListeners.splice(0, savedEventTargetListeners.length);

	// Restore engine state
	const engine = editor.layout.preview.engine;

	if (engine.isPointerLock) {
		ExitPointerlock();
	}

	if (engine.isFullscreen) {
		ExitFullscreen();
	}

	engine.resize();
}

export function applyOverrides(editor: Editor) {
	// Console
	const consoleMethodsList = ["log", "warn", "error", "info"];
	consoleMethodsList.forEach((method) => {
		console[method] = (...args: any[]) => {
			const node = (
				<div className="text-inherit">
					<b className="font-bold text-[#2d72d2]">[{method.toUpperCase()}] </b>
					{args.map((argument) => formatConsoleArgument(argument)).join(" ")}
				</div>
			);

			switch (method) {
				case "log":
					editor.layout.console.log(node);
					break;
				case "warn":
					editor.layout.console.warn(node);
					break;
				case "error":
					editor.layout.console.error(node);
					break;
				case "info":
					editor.layout.console.log(node);
					break;
			}

			savedConsoleMethods[method].apply(window, args);
		};
	});

	stopListeningUncaughtErrors();
	listenUncaughtErrors(editor);

	const projectDir = dirname(editor.state.projectPath ?? "");
	const publicDir = join(projectDir, "public");
	const publicScene = join(publicDir, "scene");

	// Paths from the root of the site of the game ("/sounds/..."), whatever asks for them, are looked for in "public" (see electron/events/play.ts).
	ipcRenderer.sendSync("editor:play-public-directory", publicDir);

	// What the scripts may import of the engine that the editor's build of it does not export.
	provideBabylonInternals();

	saveRecastObjects();

	// Fetch
	window.fetch = async (input: string | URL | Request, init?: RequestInit) => {
		if (isValidUrl(input.toString())) {
			return savedWindowMethods.fetch.call(window, input, init);
		}

		if (!isAbsolute(input.toString())) {
			input = normalizeUrl(input.toString());
			input = join(publicDir, input.toString());
		}

		return savedWindowMethods.fetch.call(window, input, init);
	};

	// Only the timers the game / application sets itself are cleared when it stops. The engine is shared with the editor: one of its own
	// timers cleared would never run, like the one flushing "TimingTools.SetImmediate", whose queue would then grow forever (it disposes the
	// effects of the disposed materials, for example).
	window.setTimeout = ((callback: (...args: any[]) => void, timeout?: number, ...args: any[]) => {
		if (!isCalledByProjectCode(projectDir)) {
			return savedWindowMethods.setTimeout.call(window, callback, timeout, ...args);
		}

		const id = savedWindowMethods.setTimeout.call(
			window,
			(...args: any[]) => {
				callback(...args);
				const index = savedTimeoutIds.indexOf(id);
				if (index !== -1) {
					savedTimeoutIds.splice(index, 1);
				}
			},
			timeout,
			...args
		);
		savedTimeoutIds.push(id);
		return id;
	}) as any;

	window.clearTimeout = (id) => {
		if (typeof id === "number") {
			const index = savedTimeoutIds.indexOf(id);
			if (index !== -1) {
				savedTimeoutIds.splice(index, 1);
			}
		}

		return savedWindowMethods.clearTimeout.call(window, id);
	};

	window.setInterval = (handler: TimerHandler, timeout?: number) => {
		const id = savedWindowMethods.setInterval.call(window, handler, timeout);
		if (isCalledByProjectCode(projectDir)) {
			savedIntervalIds.push(id);
		}
		return id;
	};

	window.clearInterval = (id) => {
		if (typeof id === "number") {
			const index = savedIntervalIds.indexOf(id);
			if (index !== -1) {
				savedIntervalIds.splice(index, 1);
			}
		}

		return savedWindowMethods.clearInterval.call(window, id);
	};

	// Event targets
	EventTarget.prototype.addEventListener = function (type: string, listener: EventListenerOrEventListenerObject, ...args: any[]) {
		if (!getCurrentCallStack().includes(projectDir)) {
			return savedEventTargetMethods.addEventListener.call(this, type, listener, ...args);
		}

		savedEventTargetListeners.push({
			type,
			listener,
			// Called without an object ("addEventListener(...)" in the scripts), the method is the one of the window.
			target: this ?? window,
			options: args[0],
		});

		return savedEventTargetMethods.addEventListener.call(this, type, listener, ...args);
	};

	EventTarget.prototype.removeEventListener = function (type: string, listener: EventListenerOrEventListenerObject, ...args: any[]) {
		const index = savedEventTargetListeners.findIndex((config) => {
			return config.target === (this ?? window) && config.type === type && config.listener === listener;
		});

		if (index !== -1) {
			savedEventTargetListeners.splice(index, 1);
		}

		return savedEventTargetMethods.removeEventListener.call(this, type, listener, ...args);
	};

	// WebRequest
	WebRequest.prototype.open = function (method: string, url: string) {
		// Like the fetch override: a url (https, data, blob) is no path of the project, the decoders on a CDN for example.
		if (url && !isAbsolute(url) && !isValidUrl(url)) {
			url = normalizeUrl(url);
			url = join(publicDir, url);
		}

		const temporaryTextureIndex = url?.indexOf(".bjseditor") ?? -1;
		if (temporaryTextureIndex !== -1) {
			url = join(publicDir, "..", url.substring(temporaryTextureIndex));
		}

		return savedWebRequestMethods.open.call(this, method, url);
	};

	// Engine
	savedEngineMethods.activeRenderLoops = editor.layout.preview.engine.activeRenderLoops.slice();

	Engine.prototype.createRawCubeTextureFromUrl = (url: string, ...args: any[]) => {
		if (url && url.includes(publicScene)) {
			url = url.replace(publicScene, projectDir);
		}

		return savedEngineMethods.createRawCubeTextureFromUrl.call(editor.layout.preview.engine, url, ...args);
	};

	Engine.prototype.createCubeTexture = (rootUrl: string, ...args: any[]) => {
		if (rootUrl && rootUrl.includes(publicScene)) {
			rootUrl = rootUrl.replace(publicScene, projectDir);
		}

		return savedEngineMethods.createCubeTexture.call(editor.layout.preview.engine, rootUrl, ...args);
	};

	Engine.prototype.createTexture = (url: string, ...args: any[]) => {
		if (url) {
			if (!isAbsolute(url) && !url.startsWith("data:")) {
				url = normalizeUrl(url);
				url = join(publicScene, url);
			}

			const temporaryTextureIndex = url?.indexOf(".bjseditor") ?? -1;
			const isExtractedTexture = url.includes("assets/editor-generated_extracted-textures");

			if (temporaryTextureIndex !== -1) {
				url = join(publicDir, "..", url.substring(temporaryTextureIndex));
			} else if (url?.includes(publicScene) && !isExtractedTexture) {
				url = url.replace(publicScene, projectDir);
			}
		}

		return savedEngineMethods.createTexture.call(editor.layout.preview.engine, url, ...args);
	};

	// Textures
	savedTextureMethods.textureParser = SerializationHelper._TextureParser;

	// Observable
	Observable.prototype.add = function (callback: any, ...args: any[]) {
		if (!getCurrentCallStack().includes(projectDir)) {
			return savedObservableMethods.add.call(this, callback, ...args);
		}

		const observer = savedObservableMethods.add.call(this, callback, ...args);

		savedObservableListeners.push({
			observer,
			callback,
			observable: this,
		});

		return observer;
	};

	Observable.prototype.addOnce = function (callback: any, ...args: any[]) {
		if (!getCurrentCallStack().includes(projectDir)) {
			return savedObservableMethods.addOnce.call(this, callback, ...args);
		}

		const observer = savedObservableMethods.addOnce.call(this, callback, ...args);

		savedObservableListeners.push({
			observer,
			callback,
			observable: this,
		});

		return observer;
	};

	Observable.prototype.remove = function (callbackOrObserver: any, ...args: any[]) {
		const index = savedObservableListeners.findIndex((config) => {
			return config.observer === callbackOrObserver || config.callback === callbackOrObserver;
		});

		if (index !== -1) {
			savedObservableListeners.splice(index, 1);
		}

		return savedObservableMethods.remove.call(this, callbackOrObserver, ...args);
	};

	Observable.prototype.clear = function () {
		for (let i = 0; i < savedObservableListeners.length; ++i) {
			const config = savedObservableListeners[i];

			if (config.observable === this) {
				savedObservableMethods.remove.call(this, config.observer);
				savedObservableListeners.splice(i, 1);
				--i;
			}
		}
	};
}

function normalizeUrl(url: string) {
	if (url.startsWith("scene/")) {
		url = url.substring("scene/".length);
	}

	if (url.startsWith("/scene/")) {
		url = url.substring("/scene/".length);
	}

	return url;
}

/**
 * Returns wether the function that called the overridden method (the frame after the ones of this file) is code of the project: the
 * compiled scripts of the game / application and what they bundle, unlike the editor and the engine it shares with them.
 */
function isCalledByProjectCode(projectDir: string): boolean {
	const frames = getCurrentCallStack().split("\n").slice(1);
	const caller = frames.find((frame) => !frame.includes(__filename) && !frame.includes("getCurrentCallStack"));

	return caller?.includes(projectDir) ?? false;
}

/**
 * Waits for the given duration with the timers of the editor. While the game plays, "window.setTimeout" is the one of
 * the game, whose timers it sets are cleared when it stops: a wait it starts never ends if the game stops meanwhile.
 * @param duration defines the duration to wait, in milliseconds.
 */
export function waitWithEditorTimers(duration: number): Promise<void> {
	return new Promise((resolve) => savedWindowMethods.setTimeout.call(window, resolve, duration));
}

let uncaughtErrorListener: ((event: ErrorEvent) => void) | null = null;
let unhandledRejectionListener: ((event: PromiseRejectionEvent) => void) | null = null;

/**
 * Returns the text logged in the console of the editor for the given argument of a "console" method of the game.
 */
function formatConsoleArgument(argument: any): string {
	if (typeof argument === "string") {
		return argument;
	}

	if (argument instanceof Error) {
		return argument.stack ?? `${argument.name}: ${argument.message}`;
	}

	if (argument && typeof argument === "object") {
		try {
			const text = JSON.stringify(argument, (_, value) => (typeof value === "bigint" ? value.toString() : value));
			if (text !== undefined) {
				return text.length > 2000 ? `${text.substring(0, 2000)}…` : text;
			}
		} catch (e) {
			// Circular objects, like the nodes of Babylon.js.
		}

		return argument.getClassName?.() ? `[${argument.getClassName()} "${argument.name ?? ""}"]` : Object.prototype.toString.call(argument);
	}

	return String(argument);
}

/**
 * Logs the errors the game doesn't catch, like the ones thrown by the scripts in the render loop, in the console of the
 * editor. An error raised again each frame is only logged once.
 */
function listenUncaughtErrors(editor: Editor): void {
	let lastMessage = "";

	const logError = (message: string) => {
		if (message === lastMessage) {
			return;
		}

		lastMessage = message;
		editor.layout.console.error(
			<div className="text-inherit">
				<b className="font-bold text-[#2d72d2]">[UNCAUGHT ERROR] </b>
				{message}
			</div>
		);
	};

	window.addEventListener(
		"error",
		(uncaughtErrorListener = (event) => {
			logError(event.error ? formatConsoleArgument(event.error) : event.message);
		})
	);

	window.addEventListener(
		"unhandledrejection",
		(unhandledRejectionListener = (event) => {
			logError(`Unhandled promise rejection: ${formatConsoleArgument(event.reason)}`);
		})
	);
}

function stopListeningUncaughtErrors(): void {
	if (uncaughtErrorListener) {
		window.removeEventListener("error", uncaughtErrorListener);
		uncaughtErrorListener = null;
	}

	if (unhandledRejectionListener) {
		window.removeEventListener("unhandledrejection", unhandledRejectionListener);
		unhandledRejectionListener = null;
	}
}
