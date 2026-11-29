import { _decodeDracoMesh } from "./draco";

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
 * Returns whether or not the given geometry file contains geometries compressed by the CLI using the "--draco" option.
 * @param buffer defines the content of the geometry file (".babylonbinarymeshdata").
 */
export function isCompressedGeometryFile(buffer: ArrayBuffer): boolean {
	if (buffer.byteLength < containerPrefixByteLength) {
		return false;
	}

	const bytes = new Uint8Array(buffer, 0, containerMagic.length);
	return bytes.every((value, index) => value === containerMagic.charCodeAt(index));
}

/**
 * Decodes the given compressed geometry file. The result is laid out as a raw geometry file: it can be
 * read using the binary info of the meshes.
 * @param buffer defines the content of the compressed geometry file.
 */
export async function decodeGeometryFile(buffer: ArrayBuffer): Promise<ArrayBuffer> {
	const headerByteLength = new DataView(buffer).getUint32(containerMagic.length, true);
	const dataOffset = containerPrefixByteLength + headerByteLength;

	const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, containerPrefixByteLength, headerByteLength))) as _IGeometryHeader;

	const result = new Uint8Array(header.byteLength);

	function copy(source: Uint8Array, range: _IGeometryChunkRange): void {
		if (source.byteLength !== range.byteLength) {
			throw new Error("Failed to decode geometry: unexpected size of decoded data.");
		}

		result.set(source, range.output);
	}

	await Promise.all(
		header.chunks.map(async (chunk) => {
			const data = new Uint8Array(buffer, dataOffset + chunk.offset, chunk.byteLength);

			if (chunk.type === "raw") {
				return copy(data, { output: chunk.output!, byteLength: chunk.byteLength });
			}

			const attributes = chunk.attributes!;
			const decoded = await _decodeDracoMesh(
				data,
				attributes.map((attribute) => attribute.id)
			);

			copy(decoded.indices, chunk.indices!);
			attributes.forEach((attribute, index) => copy(decoded.attributes[index], attribute));
		})
	);

	return result.buffer;
}
