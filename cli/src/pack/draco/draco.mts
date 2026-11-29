/**
 * Defines the 8 bytes written at the beginning of the geometry files containing compressed geometries.
 * Must be kept in sync with "tools/src/loading/draco/geometry.ts" and "tools-lite/src/loading/draco/geometry.ts".
 */
const containerMagic = "BJSDRACO";

export const defaultDracoPositionBits = 14;
export const minimumDracoPositionBits = 8;
export const maximumDracoPositionBits = 24;

/**
 * - "edgebreaker": best compression but vertices and triangles are re-ordered.
 * - "sequential": the order of the vertices and triangles is kept.
 * - "none": geometry is kept as is.
 */
export type DracoCompressionMode = "edgebreaker" | "sequential" | "none";

export interface IGeometryChunkRange {
	/**
	 * Offset, in bytes, of the data in the decoded buffer.
	 */
	output: number;
	/**
	 * Length, in bytes, of the data in the decoded buffer.
	 */
	byteLength: number;
}

export interface IRawGeometryChunk {
	type: "raw";
	data: Uint8Array;
	/**
	 * Offset, in bytes, of the data in the decoded buffer.
	 */
	output: number;
}

export interface IDracoGeometryChunk {
	type: "draco";
	data: Uint8Array;
	indices: IGeometryChunkRange;
	attributes: (IGeometryChunkRange & { id: number })[];
}

/**
 * Defines a part of a geometry file. Once decoded, its content is copied in the decoded buffer (laid out as
 * a raw ".babylonbinarymeshdata" file, using the offsets stored in the "_binaryInfo" of the meshes).
 */
export type GeometryChunk = IRawGeometryChunk | IDracoGeometryChunk;

export interface IPackedGeometry {
	/**
	 * Defines the binary info describing the geometry once decoded.
	 */
	binaryInfo: any;
	/**
	 * Defines the size, in bytes, of the geometry once decoded.
	 */
	byteLength: number;
	chunks: GeometryChunk[];
}

export interface IDracoEncoder {
	module: any;
	positionBits: number;
}

interface _IAttributeConfiguration {
	name: string;
	dracoType: "POSITION" | "NORMAL" | "TEX_COORD" | "COLOR" | "GENERIC";
	/**
	 * Defines the number of components expected per vertex. Can be anything if not defined.
	 */
	components?: number;
	getQuantizationBits: (encoder: IDracoEncoder, data: Float32Array, components: number) => number;
}

/**
 * Attributes in the order they're written by the editor.
 * "tangetsAttrDesc" is not a typo: this is how it is named in Babylon.js.
 */
const floatAttributes: _IAttributeConfiguration[] = [
	{ name: "positionsAttrDesc", dracoType: "POSITION", components: 3, getQuantizationBits: (encoder) => encoder.positionBits },
	{ name: "normalsAttrDesc", dracoType: "NORMAL", components: 3, getQuantizationBits: () => 10 },
	{ name: "uvsAttrDesc", dracoType: "TEX_COORD", components: 2, getQuantizationBits: getUvQuantizationBits },
	{ name: "uvs2AttrDesc", dracoType: "TEX_COORD", components: 2, getQuantizationBits: getUvQuantizationBits },
	{ name: "tangetsAttrDesc", dracoType: "GENERIC", getQuantizationBits: () => 12 },
	{ name: "colorsAttrDesc", dracoType: "COLOR", getQuantizationBits: () => 8 },
	{ name: "matricesWeightsAttrDesc", dracoType: "GENERIC", components: 4, getQuantizationBits: () => 12 },
];

const supportedDescriptions = [...floatAttributes.map((attribute) => attribute.name), "matricesIndicesAttrDesc", "indicesAttrDesc", "subMeshesAttrDesc"];

/**
 * The quantization is relative to the range of the values: keeps a constant precision of 1 / 4096 of
 * the texture when the UVs are tiled (out of [0, 1]).
 */
function getUvQuantizationBits(_encoder: IDracoEncoder, data: Float32Array, components: number) {
	let range = 1;

	for (let component = 0; component < components; ++component) {
		let min = Number.POSITIVE_INFINITY;
		let max = Number.NEGATIVE_INFINITY;

		for (let i = component, len = data.length; i < len; i += components) {
			min = Math.min(min, data[i]);
			max = Math.max(max, data[i]);
		}

		range = Math.max(range, max - min);
	}

	return Math.min(12 + Math.ceil(Math.log2(range)), 20);
}

/**
 * Creates the Draco encoder.
 * @param positionBits defines the number of bits used to quantize the positions.
 */
export async function createDracoEncoder(positionBits: number = defaultDracoPositionBits): Promise<IDracoEncoder> {
	// Imported only if needed as the module is loaded by the editor too.
	const { default: draco } = await import("draco3dgltf");

	return {
		positionBits,
		module: await draco.createEncoderModule(),
	};
}

/**
 * Returns the best compression mode available for a geometry shared by all the given meshes.
 * @param meshes defines the list of all the serialized meshes that share the same geometry.
 * @param morphedMeshIds defines the ids of all the meshes of the scene that have morph targets.
 */
export function getDracoCompressionMode(meshes: any[], morphedMeshIds: Set<string>): DracoCompressionMode {
	let result: DracoCompressionMode = "edgebreaker";

	for (const mesh of meshes) {
		// Morph targets are not compressed and contain absolute values: vertices must be exactly the same.
		const hasMorphTargets = morphedMeshIds.has(mesh.id) || (mesh.morphTargetManagerId ?? -1) >= 0;
		const isLines = mesh.type === "LinesMesh" || mesh.type === "GreasedLineMesh";

		if (hasMorphTargets || isLines) {
			return "none";
		}

		// Other types can rely on the order of vertices: for example, ground meshes to get the height at coordinates.
		if (mesh.type && mesh.type !== "Mesh") {
			result = "sequential";
		}
	}

	return result;
}

/**
 * Creates a geometry that is kept uncompressed.
 */
export function createRawGeometry(buffer: Buffer, binaryInfo: any): IPackedGeometry {
	return {
		binaryInfo,
		byteLength: buffer.length,
		chunks: [{ type: "raw", data: buffer, output: 0 }],
	};
}

interface _ISourceGeometry {
	verticesCount: number;
	indices: Uint32Array;
	subMeshes: Int32Array | null;
	matricesIndices: Uint8Array | null;
	floats: {
		data: Float32Array;
		components: number;
		configuration: _IAttributeConfiguration;
	}[];
}

/**
 * Reads the geometry stored in the given buffer.
 * @returns the geometry or null if the geometry can't be compressed.
 */
function readGeometry(buffer: Buffer, binaryInfo: any): _ISourceGeometry | null {
	const isSupported = Object.keys(binaryInfo).every((key) => !binaryInfo[key]?.count || supportedDescriptions.includes(key));
	if (!isSupported || !binaryInfo.positionsAttrDesc?.count || !binaryInfo.indicesAttrDesc?.count) {
		return null;
	}

	// Copy as node buffers can be located anywhere in a bigger array buffer: typed arrays must be aligned.
	const source = new Uint8Array(buffer).buffer;

	const isInBounds = supportedDescriptions.every((key) => {
		const description = binaryInfo[key];
		const elementsCount = (description?.count ?? 0) * (key === "subMeshesAttrDesc" ? 5 : 1);
		return !elementsCount || description.offset + elementsCount * 4 <= source.byteLength;
	});

	if (!isInBounds) {
		return null;
	}

	const verticesCount = binaryInfo.positionsAttrDesc.count / 3;
	const indices = new Uint32Array(source, binaryInfo.indicesAttrDesc.offset, binaryInfo.indicesAttrDesc.count);

	if (!Number.isInteger(verticesCount) || indices.length % 3 !== 0 || indices.some((index) => index >= verticesCount)) {
		return null;
	}

	const floats: _ISourceGeometry["floats"] = [];

	for (const configuration of floatAttributes) {
		const description = binaryInfo[configuration.name];
		if (!description?.count) {
			continue;
		}

		const data = new Float32Array(source, description.offset, description.count);
		const components = description.count / verticesCount;

		// Draco doesn't support NaN and infinite values.
		if (!Number.isInteger(components) || components > 4 || (configuration.components ?? components) !== components || !data.every(Number.isFinite)) {
			return null;
		}

		floats.push({ data, components, configuration });
	}

	const matricesIndicesCount = binaryInfo.matricesIndicesAttrDesc?.count ?? 0;
	if (matricesIndicesCount && matricesIndicesCount !== verticesCount) {
		return null;
	}

	const subMeshesCount = binaryInfo.subMeshesAttrDesc?.count ?? 0;

	return {
		floats,
		indices,
		verticesCount,
		subMeshes: subMeshesCount ? new Int32Array(source, binaryInfo.subMeshesAttrDesc.offset, subMeshesCount * 5) : null,
		// The 4 indices of bones are packed in an unique 32 bits integer.
		matricesIndices: matricesIndicesCount ? new Uint8Array(source, binaryInfo.matricesIndicesAttrDesc.offset, matricesIndicesCount * 4) : null,
	};
}

function encodeGeometry(encoder: IDracoEncoder, geometry: _ISourceGeometry, mode: DracoCompressionMode) {
	const { module } = encoder;

	const mesh = new module.Mesh();
	const meshBuilder = new module.MeshBuilder();
	const output = new module.DracoInt8Array();

	let expertEncoder: any = null;

	try {
		meshBuilder.AddFacesToMesh(mesh, geometry.indices.length / 3, geometry.indices);

		const floatIds = geometry.floats.map((attribute) => {
			return meshBuilder.AddFloatAttribute(mesh, module[attribute.configuration.dracoType], geometry.verticesCount, attribute.components, attribute.data) as number;
		});

		const matricesIndicesId = geometry.matricesIndices
			? (meshBuilder.AddUInt8Attribute(mesh, module.GENERIC, geometry.verticesCount, 4, geometry.matricesIndices) as number)
			: null;

		expertEncoder = new module.ExpertEncoder(mesh);
		expertEncoder.SetSpeedOptions(5, 5);
		expertEncoder.SetTrackEncodedProperties(true);
		expertEncoder.SetEncodingMethod(mode === "edgebreaker" ? module.MESH_EDGEBREAKER_ENCODING : module.MESH_SEQUENTIAL_ENCODING);

		geometry.floats.forEach((attribute, index) => {
			const bits = attribute.configuration.getQuantizationBits(encoder, attribute.data, attribute.components);
			expertEncoder.SetAttributeQuantization(floatIds[index], bits);
		});

		// Vertices can be merged only if their order doesn't matter.
		const length = expertEncoder.EncodeToDracoBuffer(mode === "edgebreaker", output);
		if (length <= 0) {
			return null;
		}

		const data = new Uint8Array(length);
		for (let i = 0; i < length; ++i) {
			data[i] = output.GetValue(i);
		}

		return {
			data,
			floatIds,
			matricesIndicesId,
			verticesCount: expertEncoder.GetNumberOfEncodedPoints() as number,
			indicesCount: (expertEncoder.GetNumberOfEncodedFaces() as number) * 3,
		};
	} finally {
		if (expertEncoder) {
			module.destroy(expertEncoder);
		}

		module.destroy(output);
		module.destroy(meshBuilder);
		module.destroy(mesh);
	}
}

/**
 * Compresses the given geometry. The geometry is returned uncompressed if it is not supported or if compressing it is useless.
 * @param encoder defines the reference to the encoder to use.
 * @param buffer defines the content of the ".babylonbinarymeshdata" file.
 * @param binaryInfo defines the description of the content of the file.
 * @param mode defines the compression mode to use.
 */
export function compressGeometry(encoder: IDracoEncoder, buffer: Buffer, binaryInfo: any, mode: DracoCompressionMode): IPackedGeometry {
	const geometry = mode !== "none" && binaryInfo ? readGeometry(buffer, binaryInfo) : null;
	if (!geometry) {
		return createRawGeometry(buffer, binaryInfo);
	}

	// Triangles are re-ordered using edgebreaker: the ranges of indices of the sub-meshes would not be valid anymore.
	const { subMeshes } = geometry;
	const isSingleSubMesh = !subMeshes || (subMeshes.length === 5 && subMeshes[3] === 0 && subMeshes[4] === geometry.indices.length);

	if (!isSingleSubMesh) {
		mode = "sequential";
	}

	const encoded = encodeGeometry(encoder, geometry, mode);
	if (!encoded?.verticesCount || !encoded.indicesCount) {
		return createRawGeometry(buffer, binaryInfo);
	}

	const isOrderKept = encoded.verticesCount === geometry.verticesCount && encoded.indicesCount === geometry.indices.length;
	if (mode === "sequential" && !isOrderKept) {
		return createRawGeometry(buffer, binaryInfo);
	}

	// Compute layout of the decoded geometry. The numbers of vertices and indices may have changed.
	let byteLength = 0;

	const newBinaryInfo: any = { ...binaryInfo };

	function allocate(name: string, count: number, elementsCount: number = count): IGeometryChunkRange {
		const range = {
			output: byteLength,
			byteLength: elementsCount * 4,
		};

		newBinaryInfo[name] = { ...binaryInfo[name], count, offset: byteLength };
		byteLength += range.byteLength;

		return range;
	}

	const attributes = geometry.floats.map((attribute, index) => ({
		id: encoded.floatIds[index],
		...allocate(attribute.configuration.name, encoded.verticesCount * attribute.components),
	}));

	if (encoded.matricesIndicesId !== null) {
		attributes.push({
			id: encoded.matricesIndicesId,
			...allocate("matricesIndicesAttrDesc", encoded.verticesCount),
		});
	}

	const chunks: GeometryChunk[] = [
		{
			type: "draco",
			attributes,
			data: encoded.data,
			indices: allocate("indicesAttrDesc", encoded.indicesCount),
		},
	];

	if (subMeshes) {
		const newSubMeshes = new Int32Array(subMeshes);
		if (mode === "edgebreaker") {
			newSubMeshes.set([subMeshes[0], 0, encoded.verticesCount, 0, encoded.indicesCount]);
		}

		chunks.push({
			type: "raw",
			data: new Uint8Array(newSubMeshes.buffer),
			output: allocate("subMeshesAttrDesc", subMeshes.length / 5, subMeshes.length).output,
		});
	}

	const result: IPackedGeometry = {
		chunks,
		byteLength,
		binaryInfo: newBinaryInfo,
	};

	if (createGeometryFile([result]).length >= buffer.length) {
		return createRawGeometry(buffer, binaryInfo);
	}

	return result;
}

/**
 * Returns whether or not the given geometry has been compressed.
 */
export function isCompressedGeometry(geometry: IPackedGeometry) {
	return geometry.chunks.some((chunk) => chunk.type === "draco");
}

/**
 * Creates the content of the geometry file containing all the given geometries, one after the other once decoded.
 * If none of the geometries is compressed, the result is a common raw ".babylonbinarymeshdata" file.
 *
 * Otherwise, the file is a container composed of (little endian):
 * - 8 bytes: "BJSDRACO"
 * - uint32: size, in bytes, of the header
 * - header: JSON describing all the chunks and how to restore them in the decoded buffer
 * - data of all the chunks one after the other
 */
export function createGeometryFile(geometries: IPackedGeometry[]): Buffer {
	if (!geometries.some((geometry) => isCompressedGeometry(geometry))) {
		return Buffer.concat(geometries.map((geometry) => geometry.chunks.map((chunk) => chunk.data)).flat());
	}

	let dataOffset = 0;
	let outputOffset = 0;

	const data: Uint8Array[] = [];
	const chunks: any[] = [];

	for (const geometry of geometries) {
		for (const chunk of geometry.chunks) {
			const source = { type: chunk.type, offset: dataOffset, byteLength: chunk.data.length };

			if (chunk.type === "raw") {
				chunks.push({ ...source, output: chunk.output + outputOffset });
			} else {
				chunks.push({
					...source,
					indices: { ...chunk.indices, output: chunk.indices.output + outputOffset },
					attributes: chunk.attributes.map((attribute) => ({ ...attribute, output: attribute.output + outputOffset })),
				});
			}

			data.push(chunk.data);
			dataOffset += chunk.data.length;
		}

		outputOffset += geometry.byteLength;
	}

	const header = Buffer.from(JSON.stringify({ byteLength: outputOffset, chunks }), "utf-8");

	const prefix = Buffer.alloc(containerMagic.length + 4);
	prefix.write(containerMagic, 0, "ascii");
	prefix.writeUInt32LE(header.length, containerMagic.length);

	return Buffer.concat([prefix, header, ...data]);
}
