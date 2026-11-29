import { InvalidArgumentError } from "commander";

import { maximumDracoPositionBits, minimumDracoPositionBits } from "./draco.mjs";

export function parseDracoPositionBits(value: string) {
	const bits = Number(value);
	if (!Number.isInteger(bits) || bits < minimumDracoPositionBits || bits > maximumDracoPositionBits) {
		throw new InvalidArgumentError(`Must be an integer between ${minimumDracoPositionBits} and ${maximumDracoPositionBits}.`);
	}

	return bits;
}
