import { loadFileFromNetwork } from "../../tools/request";

import { dracoWorkerSource } from "./worker";

/**
 * Defines the urls, relative or absolute, of the files of the Draco decoder.
 * These files are available in the "assets/Draco" folder of the "@babylonjs/core" package and on the CDN of Babylon.js.
 */
export interface IDracoDecoderUrls {
	/**
	 * Defines the url of the JavaScript file. Typically "/libs/draco_wasm_wrapper_gltf.js".
	 */
	jsUrl: string;
	/**
	 * Defines the url of the WebAssembly file. Typically "/libs/draco_decoder_gltf.wasm".
	 */
	wasmUrl: string;
}

/**
 * Defines the result of a decoded Draco mesh.
 */
export interface IDecodedDracoMesh {
	/**
	 * Defines the decoded indices (32 bits).
	 */
	indices: Uint8Array;
	/**
	 * Defines the decoded attributes, in the same order as the ids that were requested.
	 */
	attributes: Uint8Array[];
}

interface _IDracoTask {
	resolve: (mesh: IDecodedDracoMesh) => void;
	reject: (error: Error) => void;
}

interface _IDracoWorker {
	worker: Worker;
	tasks: Map<number, _IDracoTask>;
}

interface _IDracoDecoderFiles {
	workerUrl: string;
	wasmBinary: ArrayBuffer;
}

/**
 * Same decoder as the one used by Babylon.js.
 */
const defaultUrls: IDracoDecoderUrls = {
	jsUrl: "https://cdn.babylonjs.com/v9.27.1/draco_wasm_wrapper_gltf.js",
	wasmUrl: "https://cdn.babylonjs.com/v9.27.1/draco_decoder_gltf.wasm",
};

/**
 * Time, in milliseconds, before the workers (and the memory they use) are released once there is nothing more to decode.
 */
const releaseDelay = 1000;

/**
 * Decodes Draco meshes using workers. Workers are created only when needed.
 */
class DracoDecoder {
	private _urls: IDracoDecoderUrls;
	private _files: Promise<_IDracoDecoderFiles> | null = null;

	private _taskId: number = 0;
	private _workers: _IDracoWorker[] = [];
	private _releaseTimeout: ReturnType<typeof setTimeout> | null = null;

	public constructor(urls: IDracoDecoderUrls) {
		this._urls = urls;
	}

	public async decode(data: Uint8Array, attributeIds: number[]): Promise<IDecodedDracoMesh> {
		const files = await this._loadFiles();

		return new Promise<IDecodedDracoMesh>((resolve, reject) => {
			if (this._releaseTimeout !== null) {
				clearTimeout(this._releaseTimeout);
				this._releaseTimeout = null;
			}

			const id = this._taskId++;

			const entry = this._getWorker(files);
			entry.tasks.set(id, { resolve, reject });

			// Copy as the source buffer, shared by all the meshes of the file, must not be transferred.
			const copy = data.slice();
			entry.worker.postMessage({ id, data: copy, attributeIds }, [copy.buffer]);
		});
	}

	private _loadFiles(): Promise<_IDracoDecoderFiles> {
		if (!this._files) {
			this._files = this._createFiles();

			// Let next geometries retry.
			this._files.catch(() => (this._files = null));
		}

		return this._files;
	}

	private async _createFiles(): Promise<_IDracoDecoderFiles> {
		// Code is never loaded using the offline database.
		const [script, wasmBinary] = await Promise.all([loadFileFromNetwork(this._urls.jsUrl, "arraybuffer"), loadFileFromNetwork(this._urls.wasmUrl, "arraybuffer")]);

		return {
			wasmBinary,
			// The url must not be revoked as workers can be created at any time.
			workerUrl: URL.createObjectURL(new Blob([script, "\n", dracoWorkerSource], { type: "application/javascript" })),
		};
	}

	/**
	 * Returns the worker having the fewest tasks. Creates a new one if all the workers are already busy.
	 */
	private _getWorker(files: _IDracoDecoderFiles): _IDracoWorker {
		const entry = this._workers.reduce<_IDracoWorker | null>((result, worker) => (!result || worker.tasks.size < result.tasks.size ? worker : result), null);

		// Same as Babylon.js: use 50% of the available logical processors, capped at 4.
		const maximumWorkersCount = Math.min(Math.max(Math.floor((navigator.hardwareConcurrency ?? 2) * 0.5), 1), 4);

		if (entry && (!entry.tasks.size || this._workers.length >= maximumWorkersCount)) {
			return entry;
		}

		return this._createWorker(files);
	}

	private _createWorker(files: _IDracoDecoderFiles): _IDracoWorker {
		const entry: _IDracoWorker = {
			tasks: new Map(),
			worker: new Worker(files.workerUrl),
		};

		entry.worker.addEventListener("message", ({ data }) => {
			const task = entry.tasks.get(data.id);
			entry.tasks.delete(data.id);

			if (data.error) {
				task?.reject(new Error(data.error));
			} else {
				task?.resolve(data.mesh);
			}

			this._scheduleRelease();
		});

		// The worker itself is broken: typically when the given JavaScript file is not a valid script.
		entry.worker.addEventListener("error", (event) => {
			event.preventDefault();

			entry.worker.terminate();
			this._workers = this._workers.filter((worker) => worker !== entry);

			entry.tasks.forEach((task) => task.reject(new Error(`Failed to run the Draco decoder located at "${this._urls.jsUrl}": ${event.message}`)));
			entry.tasks.clear();

			this._scheduleRelease();
		});

		// Not transferred as the binary is used by all the workers.
		entry.worker.postMessage({ wasmBinary: files.wasmBinary });

		this._workers.push(entry);

		return entry;
	}

	private _scheduleRelease(): void {
		if (this._releaseTimeout !== null || this._workers.some((entry) => entry.tasks.size)) {
			return;
		}

		this._releaseTimeout = setTimeout(() => {
			this._releaseTimeout = null;

			this._workers.forEach((entry) => entry.worker.terminate());
			this._workers = [];
		}, releaseDelay);
	}
}

let decoder: DracoDecoder | null = null;

/**
 * Setups the Draco decoder used to decode the geometries compressed by the CLI using the "--draco" option.
 * Must be called before loading the scenes. If never called, the files of the decoder are loaded from the CDN of Babylon.js.
 * @param urls defines the urls, relative or absolute, of the files of the decoder.
 * @example
 * setupDracoDecoder({
 * 	jsUrl: "/libs/draco_wasm_wrapper_gltf.js",
 * 	wasmUrl: "/libs/draco_decoder_gltf.wasm",
 * });
 */
export function setupDracoDecoder(urls: IDracoDecoderUrls): void {
	decoder = new DracoDecoder(urls);
}

/**
 * @internal
 */
export function _decodeDracoMesh(data: Uint8Array, attributeIds: number[]): Promise<IDecodedDracoMesh> {
	decoder ??= new DracoDecoder(defaultUrls);
	return decoder.decode(data, attributeIds);
}
