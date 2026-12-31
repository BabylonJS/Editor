import type { IShamashCaster, IShamashCasterGroup } from "./casters";
import { findShamashCubeSides, getShamashVisibility, IShamashEye, IShamashView, ShamashVisibility } from "./views";

/**
 * Defines the number of copies that are left aside all at once when nothing of them is seen.
 */
const chunkSize = 32;

/**
 * Defines the share of the copies that must have changed for all of them to be sorted again, and the least number of them.
 */
const sortedShare = 0.25;
const minSortedCount = 128;

/**
 * Defines the radius given to where there is nothing: no light sees it.
 */
const noRadius = -Infinity;

/**
 * Keeps side by side all that doesn't move and casts shadows: the lights that move, or whose surroundings have changed, look for what they see
 * among all of it each frame. Reading it from the meshes themselves, which are scattered in the memory, takes several times longer.
 *
 * The copies that follow each other are close to each other in the scene, so most of them are left aside without being read. A copy is there
 * once for each list of triangles its caster is made of: nearly always a single one.
 */
export class ShamashStillCopies {
	/**
	 * Defines the sphere that surrounds each copy: its center and its radius, which is negative where there is nothing.
	 */
	public spheres: Float32Array = new Float32Array(0);
	/**
	 * Defines where each copy is: the first three rows of its world matrix.
	 */
	public worlds: Float32Array = new Float32Array(0);
	/**
	 * Defines the triangles of each copy. Null where there is nothing.
	 */
	public groups: IShamashCasterGroup[] = [];
	/**
	 * Defines the caster of each copy, and the index of the copy among those of its caster. Null where there is nothing.
	 */
	public casters: IShamashCaster[] = [];
	public copies: number[] = [];

	/**
	 * Defines the number of places there are, and those where there is nothing.
	 */
	private _count: number = 0;
	private _freePlaces: number[] = [];
	private _placesByCaster: Map<IShamashCaster, number[]> = new Map();

	/**
	 * Defines the sphere that surrounds each chunk of copies, and the chunks for which it must be computed again.
	 */
	private _chunks: Float32Array = new Float32Array(0);
	private _changedChunks: Set<number> = new Set();
	private _changesCount: number = 0;

	/**
	 * Adds a caster, or updates it if it is already there.
	 * @param caster defines the reference to the caster.
	 */
	public set(caster: IShamashCaster): void {
		const { count, groups, spheres, worlds } = caster;

		let places = this._placesByCaster.get(caster);
		if (!places) {
			places = [];
			this._placesByCaster.set(caster, places);
		}

		while (places.length > count * groups.length) {
			this._clear(places.pop()!);
		}

		while (places.length < count * groups.length) {
			places.push(this._freePlaces.pop() ?? this._count++);
		}

		this._reserve(this._count);

		for (let i = 0; i < places.length; ++i) {
			const place = places[i];
			const copy = Math.floor(i / groups.length);

			this.groups[place] = groups[i % groups.length];
			this.casters[place] = caster;
			this.copies[place] = copy;
			this._copy(spheres, copy, this.spheres, place, 4);
			this._copy(worlds, copy, this.worlds, place, 12);

			// What is nowhere (NaN) would have all that is in the same chunk be nowhere too.
			const at = place * 4;
			if (!(Math.abs(this.spheres[at]) + Math.abs(this.spheres[at + 1]) + Math.abs(this.spheres[at + 2]) < Infinity && this.spheres[at + 3] >= 0)) {
				this.spheres.fill(0, at, at + 3);
				this.spheres[at + 3] = noRadius;
			}

			this._changedChunks.add(Math.floor(place / chunkSize));
		}

		this._changesCount += places.length;
	}

	/**
	 * Removes a caster. Nothing is done if it isn't there.
	 * @param caster defines the reference to the caster.
	 */
	public delete(caster: IShamashCaster): void {
		this._placesByCaster.get(caster)?.forEach((place) => this._clear(place));
		this._placesByCaster.delete(caster);
	}

	/**
	 * Finds what is seen through a tile.
	 * @param view defines the reference to what is seen through the tile.
	 * @param places defines the list in which the place of each copy that is seen is added.
	 * @param visibilities defines the list in which how it is seen is added.
	 */
	public findInView(view: IShamashView, places: number[], visibilities: ShamashVisibility[]): void {
		this._update();

		const { spheres, _chunks: chunks, _count: count } = this;

		for (let first = 0, chunk = 0; first < count; first += chunkSize, chunk += 4) {
			const radius = chunks[chunk + 3];
			const visibility = getShamashVisibility(view, chunks[chunk], chunks[chunk + 1], chunks[chunk + 2], radius);
			if (visibility === ShamashVisibility.Outside) {
				continue;
			}

			// All of them are seen, and none of them is out of reach.
			const squaredDistance = (chunks[chunk] - view.x) ** 2 + (chunks[chunk + 1] - view.y) ** 2 + (chunks[chunk + 2] - view.z) ** 2;
			const areInside = visibility === ShamashVisibility.Inside && view.reach > radius && squaredDistance < (view.reach - radius) ** 2;

			for (let i = first, at = first * 4, last = Math.min(first + chunkSize, count); i < last; ++i, at += 4) {
				const own =
					areInside && spheres[at + 3] >= 0 ? ShamashVisibility.Inside : getShamashVisibility(view, spheres[at], spheres[at + 1], spheres[at + 2], spheres[at + 3]);

				if (own !== ShamashVisibility.Outside) {
					places.push(i);
					visibilities.push(own);
				}
			}
		}
	}

	/**
	 * Finds what is seen through some of the sides of the cube that surrounds a light.
	 * @param eye defines where the light is and how far it is drawn from.
	 * @param sides defines the sides that matter: a bit for each.
	 * @param places defines the list in which the place of each copy that is seen is added.
	 * @param seenSides defines the list in which the sides through which it is seen are added.
	 */
	public findInCube({ x, y, z, reach, innerShare }: IShamashEye, sides: number, places: number[], seenSides: number[]): void {
		this._update();

		const getSides = (list: Float32Array, at: number) => {
			const wayX = list[at] - x;
			const wayY = list[at + 1] - y;
			const wayZ = list[at + 2] - z;
			const most = reach + list[at + 3];

			return most >= 0 && wayX * wayX + wayY * wayY + wayZ * wayZ <= most * most ? findShamashCubeSides(wayX, wayY, wayZ, list[at + 3], innerShare) & sides : 0;
		};

		for (let first = 0, chunk = 0; first < this._count; first += chunkSize, chunk += 4) {
			if (!getSides(this._chunks, chunk)) {
				continue;
			}

			for (let i = first, last = Math.min(first + chunkSize, this._count); i < last; ++i) {
				const own = getSides(this.spheres, i * 4);
				if (own) {
					places.push(i);
					seenSides.push(own);
				}
			}
		}
	}

	private _clear(place: number): void {
		this.spheres[place * 4 + 3] = noRadius;
		this.groups[place] = null!;
		this.casters[place] = null!;

		this._freePlaces.push(place);
		this._changedChunks.add(Math.floor(place / chunkSize));
		++this._changesCount;
	}

	private _copy(source: Float32Array, from: number, target: Float32Array, to: number, length: number): void {
		for (let i = 0; i < length; ++i) {
			target[to * length + i] = source[from * length + i];
		}
	}

	private _reserve(count: number): void {
		if (this.spheres.length >= count * 4) {
			return;
		}

		// A whole number of chunks, and a bit more than needed not to do it again as soon as something appears.
		const chunksCount = Math.ceil((count * 1.5) / chunkSize);

		this.spheres = resize(this.spheres, chunksCount * chunkSize * 4);
		this.worlds = resize(this.worlds, chunksCount * chunkSize * 12);
		this._chunks = resize(this._chunks, chunksCount * 4);
	}

	/**
	 * Brings the chunks up to date, once something has changed.
	 */
	private _update(): void {
		if (!this._changedChunks.size) {
			return;
		}

		if (this._changesCount > Math.max(minSortedCount, this._count * sortedShare)) {
			this._sort();
		}

		this._changedChunks.forEach((chunk) => this._updateChunk(chunk));
		this._changedChunks.clear();
	}

	/**
	 * Computes the sphere that surrounds all the copies of a chunk.
	 */
	private _updateChunk(chunk: number): void {
		const { spheres } = this;

		const first = chunk * chunkSize;
		const last = Math.min(first + chunkSize, this._count);

		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let i = first; i < last; ++i) {
			for (let axis = 0; axis < 3 && spheres[i * 4 + 3] >= 0; ++axis) {
				min[axis] = Math.min(min[axis], spheres[i * 4 + axis]);
				max[axis] = Math.max(max[axis], spheres[i * 4 + axis]);
			}
		}

		const isEmpty = min[0] > max[0];
		const center = min.map((value, axis) => (isEmpty ? 0 : (value + max[axis]) / 2));

		let radius = noRadius;
		for (let i = first; i < last; ++i) {
			if (spheres[i * 4 + 3] >= 0) {
				radius = Math.max(radius, Math.hypot(spheres[i * 4] - center[0], spheres[i * 4 + 1] - center[1], spheres[i * 4 + 2] - center[2]) + spheres[i * 4 + 3]);
			}
		}

		// A bit more, for what is lost once stored with less precision.
		this._chunks.set([...center, radius * 1.0001 + 1e-3], chunk * 4);
	}

	/**
	 * Puts the copies that are close to each other in the scene side by side, and removes the places where there is nothing.
	 */
	private _sort(): void {
		const { spheres, worlds, groups, casters, copies } = this;

		const places: number[] = [];
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < this._count; ++i) {
			if (groups[i]) {
				places.push(i);
				for (let axis = 0; axis < 3; ++axis) {
					min[axis] = Math.min(min[axis], spheres[i * 4 + axis]);
					max[axis] = Math.max(max[axis], spheres[i * 4 + axis]);
				}
			}
		}

		// All the axes have the same scale: a flat scene is sorted as if it was seen from above.
		const scale = 1023 / Math.max(1e-6, max[0] - min[0], max[1] - min[1], max[2] - min[2]);

		// The place is added after the key, so they are sorted together.
		const keys = Float64Array.from(places, (place, index) => {
			const key = [0, 1, 2].reduce((bits, axis) => bits | (spreadBits((spheres[place * 4 + axis] - min[axis]) * scale) << axis), 0);
			return key * 2 ** 22 + index;
		}).sort();

		this._count = places.length;
		this._freePlaces = [];
		this._changesCount = 0;

		this.spheres = new Float32Array(spheres.length);
		this.worlds = new Float32Array(worlds.length);
		this.groups = [];
		this.casters = [];
		this.copies = [];

		const newPlaces = new Map<number, number>();
		keys.forEach((key, index) => {
			const place = places[key % 2 ** 22];
			newPlaces.set(place, index);

			this._copy(spheres, place, this.spheres, index, 4);
			this._copy(worlds, place, this.worlds, index, 12);
			this.groups.push(groups[place]);
			this.casters.push(casters[place]);
			this.copies.push(copies[place]);
		});

		this._placesByCaster.forEach((own) => own.forEach((place, index) => (own[index] = newPlaces.get(place)!)));

		this._changedChunks.clear();
		for (let chunk = 0; chunk * chunkSize < this._count; ++chunk) {
			this._changedChunks.add(chunk);
		}
	}
}

function resize(source: Float32Array, length: number): Float32Array {
	const target = new Float32Array(length);
	target.set(source);
	return target;
}

/**
 * Puts two empty bits after each of the ten bits of a number: once three of them are mixed, the numbers of what is close remain close.
 */
function spreadBits(value: number): number {
	let bits = value & 0x3ff;
	bits = (bits | (bits << 16)) & 0x030000ff;
	bits = (bits | (bits << 8)) & 0x0300f00f;
	bits = (bits | (bits << 4)) & 0x030c30c3;
	return (bits | (bits << 2)) & 0x09249249;
}
