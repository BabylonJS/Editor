import { minShamashResolution } from "./types";

/**
 * Defines the size, in texels, of a layer of the atlas.
 */
export const shamashLayerSize = 2048;

/**
 * Defines the size, in texels, of the unit the position of a tile is expressed in: the tiles are all aligned on it.
 */
export const shamashTileUnit = minShamashResolution;

/**
 * Defines the number of units a layer is made of, horizontally and vertically.
 */
export const shamashUnitsPerLayer = shamashLayerSize / shamashTileUnit;

/**
 * Defines the radius, in texels, of the filter applied on the edges of the shadows for a softness of 1.
 */
export const shamashFilterRadius = 0.66;

/**
 * Defines the number of steps between a softness of 0 and a softness of 1: the shaders read it as an integer.
 */
export const shamashSoftnessSteps = 64;

/**
 * Defines what a darkness of 1 is stored as, in the decimals of the number that contains the steps of the softness.
 */
export const shamashDarknessShare = 0.999;

/**
 * Defines the least share of a tile that is not used by the texels drawn around it, however soft the shadows are.
 */
export const shamashMinInnerShare = 0.25;

/**
 * Defines the widest angle, in radians, a spot light can have to be drawn in a single tile. Over this most of the tile
 * would be spent on what is the furthest from the center of the light, so the light is drawn as a point light is.
 */
export const shamashMaxSingleTileAngle = (Math.PI * 2) / 3;

type Direction = readonly [number, number, number];

/**
 * Defines what is seen from a light through one of its tiles.
 */
export interface IShamashView {
	x: number;
	y: number;
	z: number;
	/**
	 * Defines what is on the right of the tile, what is on its top and the direction it looks at.
	 */
	right: Direction;
	up: Direction;
	ahead: Direction;
	/**
	 * Defines the share of the half of the tile taken by what is as far on its side as it is ahead.
	 */
	spread: number;
	/**
	 * Defines how far on its side something is seen for each unit it is ahead, and how much further the center of a sphere can be for each
	 * unit of its radius.
	 */
	widest: number;
	lean: number;
	/**
	 * Defines the distance, along the direction the tile looks at, under which nothing is drawn.
	 */
	near: number;
	/**
	 * Defines the distance to the light over which nothing is drawn.
	 */
	reach: number;
}

/**
 * Defines what is common to all the tiles of a light.
 */
export interface IShamashEye {
	x: number;
	y: number;
	z: number;
	/**
	 * Defines the share of the tiles that is not used by the texels drawn around them. @see getShamashInnerShare
	 */
	innerShare: number;
	/**
	 * Defines the distance under which nothing is drawn.
	 */
	near: number;
	/**
	 * Defines the distance over which nothing is drawn.
	 */
	reach: number;
}

/**
 * Defines the sides of the cube that surrounds a point light, in the order the shaders know them by.
 */
export const shamashCubeSides: readonly { right: Direction; up: Direction; ahead: Direction }[] = [
	{ right: [0, 0, 1], up: [0, 1, 0], ahead: [1, 0, 0] },
	{ right: [0, 0, 1], up: [0, 1, 0], ahead: [-1, 0, 0] },
	{ right: [1, 0, 0], up: [0, 0, 1], ahead: [0, 1, 0] },
	{ right: [1, 0, 0], up: [0, 0, 1], ahead: [0, -1, 0] },
	{ right: [1, 0, 0], up: [0, 1, 0], ahead: [0, 0, 1] },
	{ right: [1, 0, 0], up: [0, 1, 0], ahead: [0, 0, -1] },
];

/**
 * Returns the number of texels drawn around the tiles past what they show, for the filter to read across their edges.
 * @param softness defines the softness of the shadows.
 */
export function getShamashGuard(softness: number): number {
	return Math.max(2, Math.ceil(softness * shamashFilterRadius + 1));
}

/**
 * Returns the share of a tile that is not used by the texels drawn around it.
 * @param size defines the size, in texels, of the tile.
 * @param guard defines the number of texels drawn around the tile.
 */
export function getShamashInnerShare(size: number, guard: number): number {
	return Math.max(shamashMinInnerShare, 1 - (2 * guard) / size);
}

/**
 * Returns the address of a tile in the atlas, as the shaders read it.
 * @param x defines the horizontal position of the tile in its layer, in texels.
 * @param y defines the vertical position of the tile in its layer, in texels.
 * @param layer defines the layer that contains the tile.
 */
export function packShamashTile(x: number, y: number, layer: number): number {
	return x / shamashTileUnit + (y / shamashTileUnit) * 64 + layer * 4096;
}

/**
 * Returns the position of the nth tile of a layer that contains tiles of a unique size.
 * @param index defines the index of the tile in the layer.
 * @param size defines the size, in texels, of the tiles of the layer.
 */
export function getShamashTilePosition(index: number, size: number): { x: number; y: number } {
	const across = shamashLayerSize / size;
	return { x: (index % across) * size, y: Math.floor(index / across) * size };
}

/**
 * Finds the sides of the cube that surrounds a light through which a sphere is seen.
 * @param x defines the position of the sphere relative to the light on the x axis.
 * @param y defines the position of the sphere relative to the light on the y axis.
 * @param z defines the position of the sphere relative to the light on the z axis.
 * @param radius defines the radius of the sphere.
 * @param innerShare defines the share of the tiles that is not used by the texels drawn around them. @see getShamashInnerShare
 * @returns a bit for each side, in the order of "shamashCubeSides".
 */
export function findShamashCubeSides(x: number, y: number, z: number, radius: number, innerShare: number): number {
	const farX = Math.abs(x);
	const farY = Math.abs(y);
	const farZ = Math.abs(z);

	// Without the texels drawn around the tiles, which see a bit further, the planes between two sides would be at 45 degrees.
	const slack = radius * Math.sqrt(1 + innerShare * innerShare);

	const leastX = Math.max(-radius, Math.max(farY, farZ) * innerShare - slack);
	const leastY = Math.max(-radius, Math.max(farX, farZ) * innerShare - slack);
	const leastZ = Math.max(-radius, Math.max(farX, farY) * innerShare - slack);

	return (x > leastX ? 1 : 0) | (-x > leastX ? 2 : 0) | (y > leastY ? 4 : 0) | (-y > leastY ? 8 : 0) | (z > leastZ ? 16 : 0) | (-z > leastZ ? 32 : 0);
}

/**
 * Defines how a sphere is seen through a tile.
 */
export enum ShamashVisibility {
	/**
	 * Nothing of it is seen.
	 */
	Outside = 0,
	/**
	 * A part of it may be out of the tile.
	 */
	Crossing = 1,
	/**
	 * All of it is seen.
	 */
	Inside = 2,
}

/**
 * Returns how a sphere is seen through a tile.
 * @param view defines the reference to what is seen through the tile.
 * @param x defines the position of the center of the sphere on the x axis, in world space.
 * @param y defines the position of the center of the sphere on the y axis, in world space.
 * @param z defines the position of the center of the sphere on the z axis, in world space.
 * @param radius defines the radius of the sphere.
 */
export function getShamashVisibility(view: IShamashView, x: number, y: number, z: number, radius: number): ShamashVisibility {
	const { right, up, ahead, widest } = view;

	const wayX = x - view.x;
	const wayY = y - view.y;
	const wayZ = z - view.z;

	const along = wayX * ahead[0] + wayY * ahead[1] + wayZ * ahead[2];
	if (along + radius < view.near || wayX * wayX + wayY * wayY + wayZ * wayZ > (view.reach + radius) * (view.reach + radius)) {
		return ShamashVisibility.Outside;
	}

	const lean = radius * view.lean;

	const aside = Math.max(Math.abs(wayX * right[0] + wayY * right[1] + wayZ * right[2]), Math.abs(wayX * up[0] + wayY * up[1] + wayZ * up[2]));
	const past = aside - along * widest;

	if (past > lean) {
		return ShamashVisibility.Outside;
	}

	return past < -lean && along - radius > view.near ? ShamashVisibility.Inside : ShamashVisibility.Crossing;
}

function getSpread(spread: number): { spread: number; widest: number; lean: number } {
	const widest = 1 / spread;
	return { spread, widest, lean: Math.sqrt(1 + widest * widest) };
}

/**
 * Returns what is seen from a light through one of the sides of the cube that surrounds it.
 * @param eye defines where the light is and how far it is drawn from.
 * @param side defines the index of the side, in the order of "shamashCubeSides".
 */
export function getShamashCubeView({ x, y, z, innerShare, near, reach }: IShamashEye, side: number): IShamashView {
	return { x, y, z, ...shamashCubeSides[side], ...getSpread(innerShare), near, reach };
}

/**
 * Returns wether or not a light looks up or down enough for the sides of its tile to be chosen differently: they are square to the axis of
 * the world its direction is the furthest from, so they are always well defined.
 * @param directionY defines what the light looks at on the y axis.
 */
export function isShamashUpright(directionY: number): boolean {
	return Math.abs(directionY) > 0.9;
}

/**
 * Returns what is seen from a spot light, all in a single tile. The shaders find its sides the same way.
 * @param eye defines where the light is and how far it is drawn from.
 * @param direction defines the normalized direction of the light.
 * @param angle defines the angle, in radians, of the cone of the light.
 */
export function getShamashSpotView({ x, y, z, innerShare, near, reach }: IShamashEye, direction: { x: number; y: number; z: number }, angle: number): IShamashView {
	const ahead: Direction = [direction.x, direction.y, direction.z];

	const isUpright = isShamashUpright(direction.y);
	const sideX = isUpright ? 0 : ahead[2];
	const sideY = isUpright ? ahead[2] : 0;
	const sideZ = isUpright ? -ahead[1] : -ahead[0];
	const length = Math.hypot(sideX, sideY, sideZ) || 1;

	const right: Direction = [sideX / length, sideY / length, sideZ / length];
	const up: Direction = [ahead[1] * right[2] - ahead[2] * right[1], ahead[2] * right[0] - ahead[0] * right[2], ahead[0] * right[1] - ahead[1] * right[0]];

	return { x, y, z, right, up, ahead, ...getSpread(innerShare / Math.tan(Math.max(0.01, angle) / 2)), near, reach };
}

/**
 * Places tiles of any size in a single layer of the atlas, from the biggest to the smallest.
 */
export class ShamashLayerPacker {
	private _next: number = 0;

	/**
	 * Frees all the tiles.
	 */
	public reset(): void {
		this._next = 0;
	}

	/**
	 * Returns the position, in texels, of a new tile. Returns null in case the layer is full.
	 * The tiles must be asked for by decreasing size.
	 * @param size defines the size, in texels, of the tile to place.
	 */
	public add(size: number): { x: number; y: number } | null {
		// The units are given one after the other along a Z-order curve: a square tile whose size is a power of two takes a
		// range of it, aligned on its own length as long as the biggest tiles come first.
		const units = (size / shamashTileUnit) ** 2;
		if (this._next + units > shamashUnitsPerLayer ** 2) {
			return null;
		}

		let x = 0;
		let y = 0;
		for (let bit = 0; bit < 16; ++bit) {
			x |= ((this._next >> (2 * bit)) & 1) << bit;
			y |= ((this._next >> (2 * bit + 1)) & 1) << bit;
		}

		this._next += units;

		return { x: x * shamashTileUnit, y: y * shamashTileUnit };
	}
}
