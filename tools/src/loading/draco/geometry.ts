import { Scene } from "@babylonjs/core/scene";

import { _getDracoDecoder } from "./draco";

/**
 * Must be kept in sync with "cli/src/pack/draco.mts".
 */
const containerMagic = "BJSDRACO";
const containerPrefixByteLength = containerMagic.length + 4;

interface _IGeometryChunkRange {
	output: number;
	byteLength: number;
}

interface _IGeometryChunk {
	type: "raw" | "draco";
	/**
	 * Offset, in bytes, of the data relative to the end of the header.
	 */
	offset: number;
	/**
	 * Length, in bytes, of the data.
	 */
	byteLength: number;
	/**
	 * Offset, in bytes, where to copy the data in the decoded buffer ("raw" only).
	 */
	output?: number;
	/**
	 * Where to copy the decoded indices in the decoded buffer ("draco" only).
	 */
	indices?: _IGeometryChunkRange;
	/**
	 * Where to copy the decoded attributes in the decoded buffer ("draco" only).
	 */
	attributes?: (_IGeometryChunkRange & { id: number })[];
}

interface _IGeometryHeader {
	/**
	 * Size, in bytes, of the decoded buffer.
	 */
	byteLength: number;
	chunks: _IGeometryChunk[];
}

/**
 * Defines the result of a decoded Draco mesh. Attributes are identified by their unique id in the Draco data.
 */
export interface IDecodedDracoMesh {
	indices?: ArrayBufferView | null;
	attributes: {
		kind: string;
		data: ArrayBufferView;
	}[];
}

export type DecodeDracoMeshFunction = (data: Uint8Array, attributes: Record<string, number>) => Promise<IDecodedDracoMesh>;

/**
 * Returns whether or not the given geometry file contains geometries compressed by the CLI using the "--draco" option.
 * @param buffer defines the content of the geometry file (".babylonbinarymeshdata").
 */
export function isCompressedGeometryFile(buffer: ArrayBuffer) {
	if (buffer.byteLength < containerPrefixByteLength) {
		return false;
	}

	const bytes = new Uint8Array(buffer, 0, containerMagic.length);
	return bytes.every((value, index) => value === containerMagic.charCodeAt(index));
}

/**
 * Decodes the given compressed geometry file. The result is laid out as a raw geometry file: it can be
 * read by Babylon.js using the binary info of the meshes.
 * @param buffer defines the content of the compressed geometry file.
 * @param decodeMesh defines the function called to decode the Draco data.
 */
export async function decodeGeometryFile(buffer: ArrayBuffer, decodeMesh: DecodeDracoMeshFunction): Promise<ArrayBuffer> {
	const headerByteLength = new DataView(buffer).getUint32(containerMagic.length, true);
	const dataOffset = containerPrefixByteLength + headerByteLength;

	const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, containerPrefixByteLength, headerByteLength))) as _IGeometryHeader;

	const result = new Uint8Array(header.byteLength);

	function copy(source: ArrayBufferView | null | undefined, range: _IGeometryChunkRange): void {
		if (source?.byteLength !== range.byteLength) {
			throw new Error("Failed to decode geometry: unexpected size of decoded data.");
		}

		result.set(new Uint8Array(source.buffer, source.byteOffset, source.byteLength), range.output);
	}

	await Promise.all(
		header.chunks.map(async (chunk) => {
			const data = new Uint8Array(buffer, dataOffset + chunk.offset, chunk.byteLength);

			if (chunk.type === "raw") {
				return copy(data, { output: chunk.output!, byteLength: chunk.byteLength });
			}

			const attributes = chunk.attributes!;
			const decoded = await decodeMesh(data, Object.fromEntries(attributes.map((attribute) => [attribute.id.toString(), attribute.id])));

			copy(decoded.indices, chunk.indices!);
			attributes.forEach((attribute) => {
				copy(decoded.attributes.find((a) => a.kind === attribute.id.toString())?.data, attribute);
			});
		})
	);

	return result.buffer;
}

const registeredScenes: WeakSet<Scene> = new WeakSet();

/**
 * Registers the decoding of the geometry files compressed by the CLI using the "--draco" option for the given scene.
 * Automatically called by "loadScene": call it only if the scenes are loaded directly using Babylon.js. Raw geometry files are not impacted.
 *
 * Geometries are decoded just after being loaded, before being given to the meshes. Meshes are
 * already waiting for this step to be done so nothing else has to be aware of the compression.
 * @param scene defines the reference to the scene to register the decoding of geometries for.
 */
export function registerGeometryDecoder(scene: Scene): void {
	// Versions of Babylon.js prior to 9.13.0 don't have this method: let them load raw geometries.
	if (registeredScenes.has(scene) || !scene._loadDelayedFileAsync) {
		return;
	}

	registeredScenes.add(scene);

	const pendingFiles: Map<string, Promise<string | ArrayBuffer>> = new Map();
	const loadDelayedFileAsync = scene._loadDelayedFileAsync.bind(scene);

	async function loadGeometryFile(url: string, useOfflineSupport: boolean): Promise<string | ArrayBuffer> {
		const data = await loadDelayedFileAsync(url, true, useOfflineSupport);
		if (!(data instanceof ArrayBuffer) || !isCompressedGeometryFile(data)) {
			return data;
		}

		const decoder = await _getDracoDecoder();
		const result = await decodeGeometryFile(data, (data, attributes) => decoder.decodeMeshToMeshDataAsync(data, attributes));

		if (scene.isDisposed) {
			throw new Error("Scene has been disposed while decoding geometries.");
		}

		return result;
	}

	scene._loadDelayedFileAsync = (url, useArrayBuffer, useOfflineSupport) => {
		if (!useArrayBuffer) {
			return loadDelayedFileAsync(url, useArrayBuffer, useOfflineSupport);
		}

		// Many meshes can share the same file: ensure it is decoded only once.
		let pendingFile = pendingFiles.get(url);

		if (!pendingFile) {
			pendingFile = loadGeometryFile(url, useOfflineSupport).finally(() => pendingFiles.delete(url));
			pendingFiles.set(url, pendingFile);
		}

		return pendingFile;
	};
}
