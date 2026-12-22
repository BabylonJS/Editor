import { FloatArray, IndicesArray } from "babylonjs";

/**
 * Defines the maximum number of triangles of a cluster. Their indices must fit in 8 bits.
 */
const clusterSize = 64;

/**
 * Defines the maximum number of vertices of a cluster.
 */
export const maxClusterVertices = clusterSize * 3;

/**
 * Defines the values saved for each cluster:
 * - center and half size of its bounding box
 * - axis of the cone containing the normals of its triangles then sine of the angle of the cone
 * - position of its first vertex in "positions" then number of vertices
 * - position of its first triangle in "indices" then number of indices
 */
export const clusterStride = 14;

/**
 * Defines triangles, exactly as they are drawn by the GPU, ready to be drawn in an occlusion buffer. They are split in small
 * clusters so that the ones that are out of the screen, or not facing the camera, are skipped all at once.
 */
export interface IOccluder {
	/**
	 * Defines the position of the vertices of all the clusters. Vertices are not shared between clusters.
	 */
	positions: Float32Array;
	/**
	 * Defines the triangles of all the clusters. Indices are relative to the first vertex of their cluster.
	 */
	indices: Uint8Array;
	/**
	 * Defines the values of all the clusters. @see clusterStride
	 */
	clusters: Float64Array;
}

const normals = new Float64Array(clusterSize * 3);

/**
 * Creates the occluder made of the given triangles.
 * @param positions defines the array containing the positions of the vertices of the geometry.
 * @param indices defines the array containing the indices of the geometry.
 * @param indexStart defines the position of the first triangle in the array of indices.
 * @param indexCount defines the number of indices to use from the first one.
 */
export function createOccluder(positions: FloatArray, indices: IndicesArray, indexStart: number, indexCount: number): IOccluder {
	const triangleCount = Math.floor(indexCount / 3);
	const clusterCount = Math.ceil(triangleCount / clusterSize);

	const occluderPositions = new Float32Array(triangleCount * 9);
	const occluderIndices = new Uint8Array(triangleCount * 3);
	const clusters = new Float64Array(clusterCount * clusterStride);

	let vertexOffset = 0;
	let index = 0;

	for (let i = 0; i < clusterCount; ++i) {
		const firstIndex = index;
		const lastIndex = Math.min(triangleCount, (i + 1) * clusterSize) * 3;

		// Vertices are merged by position: there are a lot more of them in a geometry due to their normals and texture coordinates.
		let vertexEnd = vertexOffset;

		for (; index < lastIndex; ++index) {
			const source = indices[indexStart + index] * 3;
			const x = Math.fround(positions[source]);
			const y = Math.fround(positions[source + 1]);
			const z = Math.fround(positions[source + 2]);

			let vertex = vertexEnd - 3;
			while (vertex >= vertexOffset && (occluderPositions[vertex] !== x || occluderPositions[vertex + 1] !== y || occluderPositions[vertex + 2] !== z)) {
				vertex -= 3;
			}

			if (vertex < vertexOffset) {
				vertex = vertexEnd;
				occluderPositions[vertexEnd++] = x;
				occluderPositions[vertexEnd++] = y;
				occluderPositions[vertexEnd++] = z;
			}

			occluderIndices[index] = (vertex - vertexOffset) / 3;
		}

		const cluster = i * clusterStride;
		const clusterPositions = occluderPositions.subarray(vertexOffset, vertexEnd);

		saveBoundingBox(clusters, cluster, clusterPositions);
		saveNormalsCone(clusters, cluster + 6, clusterPositions, occluderIndices.subarray(firstIndex, lastIndex));

		clusters[cluster + 10] = vertexOffset;
		clusters[cluster + 11] = (vertexEnd - vertexOffset) / 3;
		clusters[cluster + 12] = firstIndex;
		clusters[cluster + 13] = lastIndex - firstIndex;

		vertexOffset = vertexEnd;
	}

	return { positions: occluderPositions.slice(0, vertexOffset), indices: occluderIndices, clusters };
}

function saveBoundingBox(target: Float64Array, offset: number, positions: Float32Array): void {
	for (let axis = 0; axis < 3; ++axis) {
		let min = Infinity;
		let max = -Infinity;

		for (let i = axis; i < positions.length; i += 3) {
			min = Math.min(min, positions[i]);
			max = Math.max(max, positions[i]);
		}

		target[offset + axis] = (min + max) * 0.5;
		target[offset + axis + 3] = (max - min) * 0.5;
	}
}

function saveNormalsCone(target: Float64Array, offset: number, positions: Float32Array, indices: Uint8Array): void {
	let axisX = 0;
	let axisY = 0;
	let axisZ = 0;
	let count = 0;

	for (let i = 0; i < indices.length; i += 3) {
		const a = indices[i] * 3;
		const b = indices[i + 1] * 3;
		const c = indices[i + 2] * 3;

		const abX = positions[b] - positions[a];
		const abY = positions[b + 1] - positions[a + 1];
		const abZ = positions[b + 2] - positions[a + 2];
		const acX = positions[c] - positions[a];
		const acY = positions[c + 1] - positions[a + 1];
		const acZ = positions[c + 2] - positions[a + 2];

		const x = abY * acZ - abZ * acY;
		const y = abZ * acX - abX * acZ;
		const z = abX * acY - abY * acX;

		const length = Math.sqrt(x * x + y * y + z * z);
		if (length === 0) {
			continue;
		}

		axisX += normals[count++] = x / length;
		axisY += normals[count++] = y / length;
		axisZ += normals[count++] = z / length;
	}

	const length = Math.sqrt(axisX * axisX + axisY * axisY + axisZ * axisZ) || 1;

	// Cosine of the angle of the cone, which is the biggest angle between its axis and a normal.
	let cosine = 1;
	for (let i = 0; i < count; i += 3) {
		cosine = Math.min(cosine, (normals[i] * axisX + normals[i + 1] * axisY + normals[i + 2] * axisZ) / length);
	}

	target[offset] = axisX / length;
	target[offset + 1] = axisY / length;
	target[offset + 2] = axisZ / length;
	// Clusters having a very open cone always have triangles facing the camera: the sine can't be reached.
	target[offset + 3] = cosine > 0.1 ? Math.sqrt(1 - Math.min(1, cosine * cosine)) : Infinity;
}
