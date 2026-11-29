/**
 * Source of the worker that decodes the Draco meshes, executed after the script of the Draco decoder ("DracoDecoderModule").
 * Kept as a string on purpose: the source of a function (`toString`) could reference helpers added by the bundlers.
 */
export const dracoWorkerSource = `
let modulePromise = null;

function decodeMesh(draco, data, attributeIds) {
	const decoder = new draco.Decoder();
	const buffer = new draco.DecoderBuffer();
	const mesh = new draco.Mesh();

	function read(byteLength, callback) {
		const ptr = draco._malloc(byteLength);
		try {
			callback(ptr);
			// Get the heap once decoded: the memory may have grown.
			return draco.HEAPU8.slice(ptr, ptr + byteLength);
		} finally {
			draco._free(ptr);
		}
	}

	try {
		buffer.Init(new Int8Array(data.buffer, data.byteOffset, data.byteLength), data.byteLength);

		const status = decoder.DecodeBufferToMesh(buffer, mesh);
		if (!status.ok() || !mesh.ptr) {
			throw new Error(status.error_msg());
		}

		const componentByteLengths = {
			[draco.DT_INT8]: 1,
			[draco.DT_UINT8]: 1,
			[draco.DT_INT16]: 2,
			[draco.DT_UINT16]: 2,
			[draco.DT_INT32]: 4,
			[draco.DT_UINT32]: 4,
			[draco.DT_FLOAT32]: 4,
		};

		const indicesByteLength = mesh.num_faces() * 3 * 4;
		const indices = read(indicesByteLength, (ptr) => decoder.GetTrianglesUInt32Array(mesh, indicesByteLength, ptr));

		const attributes = attributeIds.map((id) => {
			const attribute = decoder.GetAttributeByUniqueId(mesh, id);
			const dataType = attribute.data_type();
			const byteLength = mesh.num_points() * attribute.num_components() * componentByteLengths[dataType];

			return read(byteLength, (ptr) => decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, dataType, byteLength, ptr));
		});

		return { indices, attributes };
	} finally {
		draco.destroy(mesh);
		draco.destroy(buffer);
		draco.destroy(decoder);
	}
}

onmessage = async ({ data: message }) => {
	if (message.wasmBinary) {
		modulePromise = DracoDecoderModule({ wasmBinary: message.wasmBinary });
		// Errors are reported when decoding.
		modulePromise.catch(() => {});
		return;
	}

	try {
		const mesh = decodeMesh(await modulePromise, message.data, message.attributeIds);
		postMessage({ id: message.id, mesh }, [mesh.indices.buffer, ...mesh.attributes.map((attribute) => attribute.buffer)]);
	} catch (e) {
		postMessage({ id: message.id, error: "Failed to decode Draco mesh: " + ((e && e.message) || e) });
	}
};
`;
