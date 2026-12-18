import { IVector2Like, Matrix } from "babylonjs";

import { clusterStride, IOccluder, maxClusterVertices } from "./occluder";

/**
 * Defines the size in pixels of a tile. Each line of a tile is saved in the 32 bits of an integer.
 */
const tileWidth = 32;
const tileHeight = 8;

/**
 * Defines the size added around the boxes when testing them: in pixels on screen and proportionally to their distance.
 */
const pixelMargin = 1.5;
const depthMargin = 0.002;

/**
 * Defines the scale of the boxes when testing them: they are saved with less precision than the meshes.
 */
const boxScale = 1.01;

/**
 * Depth buffer drawn on the CPU to know, before sending anything to the GPU, what is hidden behind the biggest surfaces of a scene.
 *
 * Depths are the inverse of the distance to the camera along its forward axis: the bigger, the closer. They are not saved for each
 * pixel but for each tile of the buffer: all the pixels of a tile are covered by something at least as close as its depth. Each
 * approximation goes in the same direction: what is said to be hidden is hidden, while something hidden can be said to be visible.
 */
export class OcclusionBuffer {
	private _width: number = 0;
	private _height: number = 0;
	private _columns: number = 0;
	private _near: number = 0;

	/**
	 * Size of the screen in the buffer, which is bigger to have only complete tiles.
	 */
	private _screenWidth: number = 0;
	private _screenHeight: number = 0;

	/**
	 * Depth of what covers each tile entirely. 0 when there is nothing.
	 */
	private _depths: Float32Array = new Float32Array(0);
	/**
	 * Depth and covered pixels (1 integer per line) of what covers only a part of each tile, always closer than what covers it entirely.
	 */
	private _partialDepths: Float32Array = new Float32Array(0);
	private _partialMasks: Int32Array = new Int32Array(0);

	/**
	 * Identifiers of the occluders that cover each tile entirely: the first and the last ones when several of them were needed.
	 */
	private _firstOwners: Int32Array = new Int32Array(0);
	private _lastOwners: Int32Array = new Int32Array(0);
	private _partialOwners: Int32Array = new Int32Array(0);
	private _owner: number = 0;

	/**
	 * Lines of the matrices giving x, y (in pixels, multiplied by the distance) and the distance.
	 */
	private _viewProjection: Float64Array = new Float64Array(12);
	private _worldViewProjection: Float64Array = new Float64Array(12);

	private _planes: Float64Array = new Float64Array(5 * 7);

	/**
	 * Position in pixels and depth of the vertices of the cluster being drawn, followed by the ones created when clipping a triangle.
	 */
	private _x: Float64Array = new Float64Array(maxClusterVertices + 4);
	private _y: Float64Array = new Float64Array(maxClusterVertices + 4);
	private _depth: Float64Array = new Float64Array(maxClusterVertices + 4);
	private _clipped: Float64Array = new Float64Array(3 * 3);

	/**
	 * Center and half axes of the box being tested, multiplied by the view projection matrix.
	 */
	private _box: Float64Array = new Float64Array(12);
	/**
	 * First then last pixels covered by the last tested box.
	 */
	private _rectangle: Int32Array = new Int32Array(4);
	private _boxOwners: Int32Array = new Int32Array(10);

	/**
	 * Gets the number of tiles of the buffer.
	 */
	public get tilesCount(): number {
		return this._depths.length;
	}

	/**
	 * Clears the buffer and sets the point of view.
	 * @param viewProjection defines the reference to the view projection matrix of the camera. It must be a perspective.
	 * @param near defines the distance of the near plane of the camera.
	 * @param width defines the width of the screen in pixels.
	 * @param height defines the height of the screen in pixels.
	 * @param pixelSize defines the number of pixels of the screen, on each axis, for a pixel of the buffer.
	 * @param point defines the point of the screen to check in each pixel of the buffer. @see getCheckedPoints
	 */
	public clear(viewProjection: Matrix, near: number, width: number, height: number, pixelSize: number, point: IVector2Like): void {
		const columns = Math.ceil(Math.ceil(width / pixelSize) / tileWidth);
		const rows = Math.ceil(Math.ceil(height / pixelSize) / tileHeight);
		const count = columns * rows;

		if (this._depths.length !== count) {
			this._depths = new Float32Array(count);
			this._partialDepths = new Float32Array(count);
			this._partialMasks = new Int32Array(count * tileHeight);
			this._firstOwners = new Int32Array(count);
			this._lastOwners = new Int32Array(count);
			this._partialOwners = new Int32Array(count);
		} else {
			this._depths.fill(0);
			this._partialDepths.fill(0);
			this._partialMasks.fill(0);
		}

		this._columns = columns;
		this._width = columns * tileWidth;
		this._height = rows * tileHeight;
		this._screenWidth = Math.ceil(width / pixelSize);
		this._screenHeight = Math.ceil(height / pixelSize);
		this._near = Math.max(near, 1e-4);

		// The checked point must be at the center of the pixels of the buffer.
		const offsetX = 0.5 - point.x / pixelSize;
		const offsetY = 0.5 - point.y / pixelSize;

		const m = viewProjection.m;
		for (let i = 0; i < 4; ++i) {
			const w = m[i * 4 + 3];
			this._viewProjection[i] = ((m[i * 4] + w) * 0.5 * width) / pixelSize + w * offsetX;
			this._viewProjection[i + 4] = ((m[i * 4 + 1] + w) * 0.5 * height) / pixelSize + w * offsetY;
			this._viewProjection[i + 8] = w;
		}
	}

	/**
	 * Draws the given occluder.
	 * @param occluder defines the reference to the occluder to draw.
	 * @param world defines the reference to the world matrix of the occluder.
	 * @param facing defines the triangles to draw: 1 for the ones having their vertices in the counter clockwise order on screen, -1
	 * for the other ones and 0 for all of them.
	 * @param owner defines the identifier of the occluder. @see countOccluders
	 * @returns the number of triangles that have not been skipped with their whole cluster.
	 */
	public draw(occluder: IOccluder, world: Matrix, facing: number, owner: number): number {
		const { positions, indices, clusters } = occluder;
		const m = this._multiplyByViewProjection(world);
		const near = this._near;

		this._owner = owner;
		this._computePlanes(m);

		// Position of the camera in the space of the occluder: the point for which x, y and the distance are equal to 0.
		const eyeX = determinant(m, 1, 2, 3);
		const eyeY = -determinant(m, 0, 2, 3);
		const eyeZ = determinant(m, 0, 1, 3);
		const eyeW = -determinant(m, 0, 1, 2);
		const coneSide = eyeW > 0 ? facing : -facing;

		const x = this._x;
		const y = this._y;
		const depth = this._depth;

		let drawn = 0;

		for (let cluster = 0; cluster < clusters.length; cluster += clusterStride) {
			if (this._isClusterOutside(clusters, cluster)) {
				continue;
			}

			if (coneSide !== 0 && isClusterBackFacing(clusters, cluster, eyeX / eyeW, eyeY / eyeW, eyeZ / eyeW, coneSide)) {
				continue;
			}

			const firstVertex = clusters[cluster + 10];
			const vertexCount = clusters[cluster + 11];

			let clipped = false;

			for (let i = 0, p = firstVertex; i < vertexCount; ++i, p += 3) {
				const px = positions[p];
				const py = positions[p + 1];
				const pz = positions[p + 2];

				const distance = px * m[8] + py * m[9] + pz * m[10] + m[11];
				const inverse = distance > near ? 1 / distance : 1;

				x[i] = (px * m[0] + py * m[1] + pz * m[2] + m[3]) * inverse;
				y[i] = (px * m[4] + py * m[5] + pz * m[6] + m[7]) * inverse;

				if (distance > near) {
					depth[i] = inverse;
				} else {
					// Can't be projected: negative values tell that the triangles must be clipped.
					depth[i] = distance - near - 1;
					clipped = true;
				}
			}

			const firstIndex = clusters[cluster + 12];
			const lastIndex = firstIndex + clusters[cluster + 13];

			for (let i = firstIndex; i < lastIndex; i += 3) {
				const a = indices[i];
				const b = indices[i + 1];
				const c = indices[i + 2];

				if (clipped && (depth[a] < 0 || depth[b] < 0 || depth[c] < 0)) {
					if (depth[a] > 0 || depth[b] > 0 || depth[c] > 0) {
						this._drawClippedTriangle(a, b, c, facing);
					}
				} else {
					this._drawTriangle(a, b, c, facing);
				}
			}

			drawn += clusters[cluster + 13] / 3;
		}

		return drawn;
	}

	/**
	 * Computes the part of the screen covered by each occluder. What is behind something else doesn't count.
	 * @param coverages defines the array in which to add the result, from 0 to 1, at the position given by the identifier of the occluders.
	 */
	public getCoverages(coverages: Float64Array): void {
		const tileCoverage = 1 / this._depths.length;

		for (let i = 0; i < this._depths.length; ++i) {
			if (this._depths[i] === 0) {
				continue;
			}

			coverages[this._firstOwners[i]] += tileCoverage;
			if (this._firstOwners[i] !== this._lastOwners[i]) {
				coverages[this._lastOwners[i]] += tileCoverage;
			}
		}
	}

	/**
	 * Finds the occluders that are in front of the last box said to be hidden.
	 * @param counts defines the array in which to add 1 for each of them, at the position given by their identifier.
	 */
	public countOccluders(counts: Int32Array): void {
		const [firstX, firstY, lastX, lastY] = this._rectangle;
		if (firstX > lastX || firstY > lastY) {
			return;
		}

		// Center and corners of the box on screen.
		let count = 0;
		for (let i = 0; i < 5; ++i) {
			const x = i === 0 ? (firstX + lastX) >> 1 : i & 1 ? firstX : lastX;
			const y = i === 0 ? (firstY + lastY) >> 1 : i < 3 ? firstY : lastY;
			const tile = (y >> 3) * this._columns + (x >> 5);

			for (let j = 0; j < 2 && this._depths[tile] > 0; ++j) {
				const owner = j === 0 ? this._firstOwners[tile] : this._lastOwners[tile];

				let isNew = true;
				for (let k = 0; k < count && isNew; ++k) {
					isNew = this._boxOwners[k] !== owner;
				}

				if (isNew) {
					this._boxOwners[count++] = owner;
					++counts[owner];
				}
			}
		}
	}

	/**
	 * Returns whether the given box is entirely hidden by what has been drawn or out of the screen.
	 * @param boxes defines the array containing the center of the box then its 3 half axes, in world space.
	 * @param offset defines the position of the box in the array.
	 */
	public isHidden(boxes: Float32Array, offset: number): boolean {
		const m = this._viewProjection;
		const b = this._box;

		for (let i = 0; i < 12; i += 3) {
			const x = boxes[offset + i];
			const y = boxes[offset + i + 1];
			const z = boxes[offset + i + 2];
			const size = i === 0 ? 1 : boxScale;

			b[i] = (x * m[0] + y * m[1] + z * m[2]) * size;
			b[i + 1] = (x * m[4] + y * m[5] + z * m[6]) * size;
			b[i + 2] = (x * m[8] + y * m[9] + z * m[10]) * size;
		}

		b[0] += m[3];
		b[1] += m[7];
		b[2] += m[11];

		if (this._isBoxHidden(0, 0, 0, 1, 1, 1)) {
			return true;
		}

		// Seen from the side, long boxes cover a lot more than what they contain: smaller ones fit much better.
		const lengthA = Math.abs(boxes[offset + 3]) + Math.abs(boxes[offset + 4]) + Math.abs(boxes[offset + 5]);
		const lengthB = Math.abs(boxes[offset + 6]) + Math.abs(boxes[offset + 7]) + Math.abs(boxes[offset + 8]);
		const lengthC = Math.abs(boxes[offset + 9]) + Math.abs(boxes[offset + 10]) + Math.abs(boxes[offset + 11]);
		const scale = 4 / Math.max(lengthA, lengthB, lengthC, 1e-9);

		const countA = Math.max(1, Math.round(lengthA * scale));
		const countB = Math.max(1, Math.round(lengthB * scale));
		const countC = Math.max(1, Math.round(lengthC * scale));

		for (let i = 0; i < countA; ++i) {
			for (let j = 0; j < countB; ++j) {
				for (let k = 0; k < countC; ++k) {
					if (!this._isBoxHidden(i, j, k, countA, countB, countC)) {
						return false;
					}
				}
			}
		}

		return true;
	}

	private _multiplyByViewProjection(world: Matrix): Float64Array {
		const w = world.m;
		const v = this._viewProjection;
		const m = this._worldViewProjection;

		for (let row = 0; row < 12; row += 4) {
			for (let column = 0; column < 4; ++column) {
				const i = column * 4;
				m[row + column] = w[i] * v[row] + w[i + 1] * v[row + 1] + w[i + 2] * v[row + 2] + w[i + 3] * v[row + 3];
			}
		}

		return m;
	}

	/**
	 * Saves the planes of the sides of the screen and the near plane: values are positive for the points that are inside.
	 */
	private _computePlanes(m: Float64Array): void {
		for (let i = 0; i < 4; ++i) {
			this._planes[i] = m[i];
			this._planes[i + 7] = m[i + 8] * this._width - m[i];
			this._planes[i + 14] = m[i + 4];
			this._planes[i + 21] = m[i + 8] * this._height - m[i + 4];
			this._planes[i + 28] = m[i + 8];
		}

		this._planes[31] -= this._near;

		for (let plane = 0; plane < 35; plane += 7) {
			this._planes[plane + 4] = Math.abs(this._planes[plane]);
			this._planes[plane + 5] = Math.abs(this._planes[plane + 1]);
			this._planes[plane + 6] = Math.abs(this._planes[plane + 2]);
		}
	}

	private _isClusterOutside(c: Float64Array, o: number): boolean {
		const p = this._planes;

		for (let i = 0; i < 35; i += 7) {
			if (p[i] * c[o] + p[i + 1] * c[o + 1] + p[i + 2] * c[o + 2] + p[i + 3] + p[i + 4] * c[o + 3] + p[i + 5] * c[o + 4] + p[i + 6] * c[o + 5] < 0) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Draws a triangle having vertices behind the near plane of the camera: only the part that is in front of it is drawn.
	 */
	private _drawClippedTriangle(a: number, b: number, c: number, facing: number): void {
		const x = this._x;
		const y = this._y;
		const depth = this._depth;
		const near = this._near;
		const p = this._clipped;

		// Back to coordinates that are not divided by the distance.
		for (let i = 0; i < 3; ++i) {
			const vertex = i === 0 ? a : i === 1 ? b : c;
			const distance = depth[vertex] > 0 ? 1 / depth[vertex] : depth[vertex] + near + 1;

			p[i * 3] = x[vertex] * (depth[vertex] > 0 ? distance : 1);
			p[i * 3 + 1] = y[vertex] * (depth[vertex] > 0 ? distance : 1);
			p[i * 3 + 2] = distance;
		}

		// The visible part faces the same direction than the triangle. Triangles seen from the side are ignored: what remains of them is not precise enough.
		const termX = p[0] * (p[4] * p[8] - p[7] * p[5]);
		const termY = p[1] * (p[3] * p[8] - p[6] * p[5]);
		const termZ = p[2] * (p[3] * p[7] - p[6] * p[4]);
		const area = termX - termY + termZ;

		if (!(Math.abs(area) > (Math.abs(termX) + Math.abs(termY) + Math.abs(termZ)) * 1e-9) || area * facing < 0) {
			return;
		}

		// Slightly in front of the near plane so that all the vertices can be projected.
		const limit = near * 1.0001;
		let count = maxClusterVertices;

		for (let i = 0; i < 9; i += 3) {
			const next = (i + 3) % 9;
			const isInside = p[i + 2] > limit;

			if (isInside) {
				depth[count] = 1 / p[i + 2];
				x[count] = p[i] * depth[count];
				y[count] = p[i + 1] * depth[count];
				++count;
			}

			if (isInside !== p[next + 2] > limit) {
				const ratio = (limit - p[i + 2]) / (p[next + 2] - p[i + 2]);

				depth[count] = 1 / limit;
				x[count] = (p[i] + (p[next] - p[i]) * ratio) * depth[count];
				y[count] = (p[i + 1] + (p[next + 1] - p[i + 1]) * ratio) * depth[count];
				++count;
			}
		}

		for (let i = maxClusterVertices + 2; i < count; ++i) {
			this._drawTriangle(maxClusterVertices, i - 1, i, 0);
		}
	}

	private _drawTriangle(a: number, b: number, c: number, facing: number): void {
		const x = this._x;
		const y = this._y;
		const depth = this._depth;

		const ax = x[a];
		const ay = y[a];
		const bx = x[b];
		const by = y[b];
		const cx = x[c];
		const cy = y[c];

		// Also ignores triangles that have no surface or having invalid values.
		const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
		if (!(Math.abs(area) > 0) || area * facing < 0) {
			return;
		}

		const width = this._width;
		const height = this._height;

		const minX = ax < bx ? (ax < cx ? ax : cx) : bx < cx ? bx : cx;
		const maxX = ax > bx ? (ax > cx ? ax : cx) : bx > cx ? bx : cx;
		const minY = ay < by ? (ay < cy ? ay : cy) : by < cy ? by : cy;
		const maxY = ay > by ? (ay > cy ? ay : cy) : by > cy ? by : cy;

		if (maxX < 0.5 || maxY < 0.5 || minX >= width - 0.5 || minY >= height - 0.5) {
			return;
		}

		// Pixels are covered when their center is: pixel "i" for "i + 0.5".
		const firstX = minX < 0.5 ? 0 : (minX + 0.5) | 0;
		const firstY = minY < 0.5 ? 0 : (minY + 0.5) | 0;
		const lastX = (maxX >= width ? width : (maxX + 0.5) | 0) - 1;
		const lastY = (maxY >= height ? height : (maxY + 0.5) | 0) - 1;

		if (firstX > lastX || firstY > lastY) {
			return;
		}

		// Small triangles are often on tiles that are already covered by something closer.
		if (lastX - firstX < tileWidth * 2 && lastY - firstY < tileHeight * 2) {
			const closest = Math.max(depth[a], depth[b], depth[c]);

			let covered = true;
			for (let row = firstY >> 3; row <= lastY >> 3 && covered; ++row) {
				for (let column = firstX >> 5; column <= lastX >> 5 && covered; ++column) {
					covered = this._depths[row * this._columns + column] >= closest;
				}
			}

			if (covered) {
				return;
			}
		}

		this._fillTriangle(a, b, c, firstY, lastY);
	}

	private _fillTriangle(a: number, b: number, c: number, firstY: number, lastY: number): void {
		const ax = this._x[a];
		const ay = this._y[a];
		const aDepth = this._depth[a];
		const bx = this._x[b];
		const by = this._y[b];
		const bDepth = this._depth[b];
		const cx = this._x[c];
		const cy = this._y[c];
		const cDepth = this._depth[c];

		const depths = this._depths;
		const partialDepths = this._partialDepths;
		const masks = this._partialMasks;
		const firstOwners = this._firstOwners;
		const lastOwners = this._lastOwners;
		const partialOwners = this._partialOwners;
		const owner = this._owner;
		const width = this._width;
		const columns = this._columns;

		// The depth changes linearly on screen. Only the one of the farthest corner of the tiles is used, limited to the farthest point of the triangle.
		const inverseArea = 1 / ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay));
		const depthX = ((bDepth - aDepth) * (cy - ay) - (cDepth - aDepth) * (by - ay)) * inverseArea;
		const depthY = ((cDepth - aDepth) * (bx - ax) - (bDepth - aDepth) * (cx - ax)) * inverseArea;
		const farthest = aDepth < bDepth ? (aDepth < cDepth ? aDepth : cDepth) : bDepth < cDepth ? bDepth : cDepth;
		const origin = aDepth - depthX * ax - depthY * ay + (depthX < 0 ? depthX * tileWidth : 0) + (depthY < 0 ? depthY * tileHeight : 0);

		// Vertices from the top to the bottom: a long edge on a side, two other edges on the other side.
		let x0 = ax;
		let y0 = ay;
		let x1 = bx;
		let y1 = by;
		let x2 = cx;
		let y2 = cy;
		let temp = 0;

		if (y0 > y1) {
			temp = x0;
			x0 = x1;
			x1 = temp;
			temp = y0;
			y0 = y1;
			y1 = temp;
		}

		if (y1 > y2) {
			temp = x1;
			x1 = x2;
			x2 = temp;
			temp = y1;
			y1 = y2;
			y2 = temp;
		}

		if (y0 > y1) {
			temp = x0;
			x0 = x1;
			x1 = temp;
			temp = y0;
			y0 = y1;
			y1 = temp;
		}

		const longSlope = (x2 - x0) / (y2 - y0);
		const firstSlope = y1 > y0 ? (x1 - x0) / (y1 - y0) : 0;
		const secondSlope = y2 > y1 ? (x2 - x1) / (y2 - y1) : 0;
		const isLongEdgeOnLeft = x1 > x0 + longSlope * (y1 - y0);

		for (let top = firstY & ~7; top <= lastY; top += tileHeight) {
			const from = top < firstY ? firstY : top;
			const to = top + 7 > lastY ? lastY : top + 7;

			// Position of the edges on the first and last lines: between them, only the vertex in the middle can go further.
			const fromY = from + 0.5;
			const toY = to + 0.5;
			const longFrom = x0 + longSlope * (fromY - y0);
			const longTo = x0 + longSlope * (toY - y0);
			const otherFrom = fromY < y1 ? x0 + firstSlope * (fromY - y0) : x1 + secondSlope * (fromY - y1);
			const otherTo = toY < y1 ? x0 + firstSlope * (toY - y0) : x1 + secondSlope * (toY - y1);

			const leftFrom = isLongEdgeOnLeft ? longFrom : otherFrom;
			const leftTo = isLongEdgeOnLeft ? longTo : otherTo;
			const rightFrom = isLongEdgeOnLeft ? otherFrom : longFrom;
			const rightTo = isLongEdgeOnLeft ? otherTo : longTo;

			let left = leftFrom < leftTo ? leftFrom : leftTo;
			let right = rightFrom > rightTo ? rightFrom : rightTo;
			if (y1 > fromY && y1 < toY) {
				left = x1 < left ? x1 : left;
				right = x1 > right ? x1 : right;
			}

			if (right <= 0.5 || left >= width - 0.5) {
				continue;
			}

			const firstColumn = left <= 0.5 ? 0 : left >> 5;
			const lastColumn = right >= width ? columns - 1 : right >> 5;

			// Tiles having all their pixels in the triangle.
			const innerLeft = leftFrom > leftTo ? leftFrom : leftTo;
			const innerRight = rightFrom < rightTo ? rightFrom : rightTo;
			const firstInside = to - from < 7 || innerLeft >= width ? columns : innerLeft < 0.5 ? 0 : (innerLeft + 0.5 + 31) >> 5;
			const lastInside = innerRight < 0.5 ? -1 : innerRight >= width ? columns - 1 : ((innerRight + 0.5) >> 5) - 1;

			const row = (top >> 3) * columns;
			const rowDepth = origin + depthY * top;

			for (let column = firstColumn; column <= lastColumn; ++column) {
				const tile = row + column;
				const tileX = column << 5;

				// Slightly farther: depths are saved with less precision.
				const tileDepth = rowDepth + depthX * tileX;
				const depth = (tileDepth < farthest ? farthest : tileDepth) * 0.999999;
				const coveredDepth = depths[tile];

				if (depth <= coveredDepth) {
					continue;
				}

				const partialDepth = partialDepths[tile];
				const mask = tile << 3;

				if (column >= firstInside && column <= lastInside) {
					depths[tile] = depth;
					firstOwners[tile] = lastOwners[tile] = owner;

					if (partialDepth !== 0 && partialDepth <= depth) {
						partialDepths[tile] = 0;
						masks[mask] = masks[mask + 1] = masks[mask + 2] = masks[mask + 3] = 0;
						masks[mask + 4] = masks[mask + 5] = masks[mask + 6] = masks[mask + 7] = 0;
					}

					continue;
				}

				// Restart from this triangle when what already covers a part of the tile is much farther.
				let currentDepth = partialDepth;
				if (partialDepth !== 0 && depth - partialDepth > partialDepth - coveredDepth) {
					currentDepth = 0;
					masks[mask] = masks[mask + 1] = masks[mask + 2] = masks[mask + 3] = 0;
					masks[mask + 4] = masks[mask + 5] = masks[mask + 6] = masks[mask + 7] = 0;
				}

				let covered = 0;

				for (let y = from; y <= to; ++y) {
					const centerY = y + 0.5;
					const long = x0 + longSlope * (centerY - y0) - tileX;
					const other = (centerY < y1 ? x0 + firstSlope * (centerY - y0) : x1 + secondSlope * (centerY - y1)) - tileX;

					const lineLeft = isLongEdgeOnLeft ? long : other;
					const lineRight = isLongEdgeOnLeft ? other : long;
					const start = lineLeft < 0.5 ? 0 : lineLeft >= tileWidth ? tileWidth : (lineLeft + 0.5) | 0;
					const end = lineRight < 0.5 ? 0 : lineRight >= tileWidth ? tileWidth : (lineRight + 0.5) | 0;

					if (start < end && start < tileWidth) {
						const pixels = (-1 << start) & (end === tileWidth ? -1 : ~(-1 << end));
						masks[mask + (y & 7)] |= pixels;
						covered |= pixels;
					}
				}

				if (covered === 0) {
					partialDepths[tile] = currentDepth;
					continue;
				}

				if (currentDepth === 0) {
					currentDepth = depth;
					partialOwners[tile] = owner;
				} else if (depth < currentDepth) {
					currentDepth = depth;
				}

				const all = masks[mask] & masks[mask + 1] & masks[mask + 2] & masks[mask + 3] & masks[mask + 4] & masks[mask + 5] & masks[mask + 6] & masks[mask + 7];

				if (all === -1) {
					depths[tile] = currentDepth;
					firstOwners[tile] = partialOwners[tile];
					lastOwners[tile] = owner;
					currentDepth = 0;
					masks[mask] = masks[mask + 1] = masks[mask + 2] = masks[mask + 3] = 0;
					masks[mask + 4] = masks[mask + 5] = masks[mask + 6] = masks[mask + 7] = 0;
				}

				partialDepths[tile] = currentDepth;
			}
		}
	}

	/**
	 * Returns whether a part of the box saved in "_box" is hidden. The box is split along its axes according to the given counts.
	 */
	private _isBoxHidden(partA: number, partB: number, partC: number, countA: number, countB: number, countC: number): boolean {
		const b = this._box;

		const ax = b[3] / countA;
		const ay = b[4] / countA;
		const aw = b[5] / countA;
		const bx = b[6] / countB;
		const by = b[7] / countB;
		const bw = b[8] / countB;
		const cx = b[9] / countC;
		const cy = b[10] / countC;
		const cw = b[11] / countC;

		// Center of the part
		const positionA = partA * 2 + 1 - countA;
		const positionB = partB * 2 + 1 - countB;
		const positionC = partC * 2 + 1 - countC;
		const x = b[0] + ax * positionA + bx * positionB + cx * positionC;
		const y = b[1] + ay * positionA + by * positionB + cy * positionC;
		const w = b[2] + aw * positionA + bw * positionB + cw * positionC;

		const size = Math.abs(aw) + Math.abs(bw) + Math.abs(cw);
		if (!(w - size > this._near)) {
			// Around the camera, behind it or invalid.
			this._rectangle.fill(-1, 2);
			return w + size <= this._near;
		}

		let left = Infinity;
		let top = Infinity;
		let right = -Infinity;
		let bottom = -Infinity;

		for (let i = 0; i < 8; ++i) {
			const signA = i & 1 ? 1 : -1;
			const signB = i & 2 ? 1 : -1;
			const signC = i & 4 ? 1 : -1;

			const inverse = 1 / (w + aw * signA + bw * signB + cw * signC);
			const cornerX = (x + ax * signA + bx * signB + cx * signC) * inverse;
			const cornerY = (y + ay * signA + by * signB + cy * signC) * inverse;

			left = cornerX < left ? cornerX : left;
			right = cornerX > right ? cornerX : right;
			top = cornerY < top ? cornerY : top;
			bottom = cornerY > bottom ? cornerY : bottom;
		}

		// Pixels in which the box can be seen then depth of its closest point.
		const firstX = Math.max(0, Math.floor(left - pixelMargin));
		const firstY = Math.max(0, Math.floor(top - pixelMargin));
		const lastX = Math.min(this._screenWidth, Math.ceil(right + pixelMargin)) - 1;
		const lastY = Math.min(this._screenHeight, Math.ceil(bottom + pixelMargin)) - 1;
		const depth = 1 / ((w - size) * (1 - depthMargin));

		this._rectangle[0] = firstX;
		this._rectangle[1] = firstY;
		this._rectangle[2] = lastX;
		this._rectangle[3] = lastY;

		// Out of the screen.
		if (firstX > lastX || firstY > lastY) {
			return true;
		}

		for (let row = firstY >> 3; row <= lastY >> 3; ++row) {
			for (let column = firstX >> 5; column <= lastX >> 5; ++column) {
				const tile = row * this._columns + column;
				if (this._depths[tile] <= depth && (this._partialDepths[tile] <= depth || !this._arePixelsCovered(tile, firstX, firstY, lastX, lastY))) {
					return false;
				}
			}
		}

		return true;
	}

	/**
	 * Returns whether the pixels of the given tile that are in the given rectangle are covered by what covers only a part of the tile.
	 */
	private _arePixelsCovered(tile: number, firstX: number, firstY: number, lastX: number, lastY: number): boolean {
		const row = Math.floor(tile / this._columns);
		const x = (tile - row * this._columns) * tileWidth;
		const y = row * tileHeight;

		const start = firstX - x;
		const end = lastX + 1 - x;
		const pixels = (start <= 0 ? -1 : -1 << start) & (end >= tileWidth ? -1 : ~(-1 << end));

		for (let line = Math.max(0, firstY - y); line <= Math.min(tileHeight - 1, lastY - y); ++line) {
			if ((pixels & ~this._partialMasks[tile * tileHeight + line]) !== 0) {
				return false;
			}
		}

		return true;
	}
}

/**
 * Returns the determinant of the given columns of a matrix having 3 lines of 4 values.
 */
function determinant(m: Float64Array, a: number, b: number, c: number): number {
	return m[a] * (m[b + 4] * m[c + 8] - m[c + 4] * m[b + 8]) - m[b] * (m[a + 4] * m[c + 8] - m[c + 4] * m[a + 8]) + m[c] * (m[a + 4] * m[b + 8] - m[b + 4] * m[a + 8]);
}

/**
 * Returns whether the camera can't see the front of any triangle of the given cluster.
 */
function isClusterBackFacing(c: Float64Array, o: number, eyeX: number, eyeY: number, eyeZ: number, side: number): boolean {
	const x = c[o] - eyeX;
	const y = c[o + 1] - eyeY;
	const z = c[o + 2] - eyeZ;
	const radius = Math.sqrt(c[o + 3] * c[o + 3] + c[o + 4] * c[o + 4] + c[o + 5] * c[o + 5]);

	return (x * c[o + 6] + y * c[o + 7] + z * c[o + 8]) * side > c[o + 9] * Math.sqrt(x * x + y * y + z * z) + radius;
}
