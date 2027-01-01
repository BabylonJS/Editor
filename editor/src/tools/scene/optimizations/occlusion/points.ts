import { Camera, Halton2DSequence, IVector2Like, TAARenderingPipeline } from "babylonjs";

/**
 * Defines the points of a pixel in which the GPU checks what is visible: its center or, when the scene is antialiased, the ones of the standard pattern.
 */
const centerPoints: IVector2Like[] = [{ x: 0.5, y: 0.5 }];
const antialiasingPoints: IVector2Like[] = [
	{ x: 0.375, y: 0.125 },
	{ x: 0.625, y: 0.875 },
	{ x: 0.875, y: 0.375 },
	{ x: 0.125, y: 0.625 },
];

/**
 * Defines the points checked by the temporal anti-aliasing, one per frame, for each number of samples.
 */
const temporalPoints: Map<number, IVector2Like[]> = new Map<number, IVector2Like[]>();

function getTemporalAntialiasing(camera: Camera): TAARenderingPipeline | undefined {
	const pipelines = camera.getScene().postProcessRenderPipelineManager?.supportedPipelines ?? [];
	return pipelines.find((pipeline) => {
		return pipeline.getClassName() === "TAARenderingPipeline" && (pipeline as TAARenderingPipeline).isEnabled && pipeline.cameras.includes(camera);
	}) as TAARenderingPipeline | undefined;
}

/**
 * Returns how much the materials move the image of the given camera, in clip space, for the temporal anti-aliasing. Returns null when they don't: the projection of
 * the camera can also be the one that is moved.
 * @param camera defines the reference to the camera.
 */
export function getTemporalOffset(camera: Camera): IVector2Like | null {
	const temporalAntialiasing = getTemporalAntialiasing(camera);
	if (!temporalAntialiasing?.reprojectHistory) {
		return null;
	}

	return (temporalAntialiasing as any)._taaThinPostProcess?._taaMaterialManager?.jitter ?? null;
}

/**
 * Returns the points of the pixels in which it is checked what is visible in the image of the given camera. When there are several of them, things can be seen
 * through gaps that are smaller than a pixel. The array is the same as long as they don't change.
 * @param camera defines the reference to the camera.
 * @param samples defines the number of samples of what the scene is drawn in.
 * @param isOffsetKnown defines whether the offset of the image is known: the only point to check is then the center of the pixels once moved. @see getTemporalOffset
 */
export function getPixelPoints(camera: Camera, samples: number, isOffsetKnown: boolean): IVector2Like[] {
	const temporalAntialiasing = getTemporalAntialiasing(camera);

	if (!temporalAntialiasing) {
		return samples > 1 ? antialiasingPoints : centerPoints;
	}

	if (isOffsetKnown) {
		return centerPoints;
	}

	const temporalSamples = temporalAntialiasing.samples;

	let points = temporalPoints.get(temporalSamples);
	if (!points) {
		const sequence = new Halton2DSequence(temporalSamples);

		points = Array.from({ length: temporalSamples }, () => {
			// The image is moved: the point checked in what is drawn is on the other side.
			const point = { x: 0.5 - sequence.x, y: 0.5 - sequence.y };
			sequence.next();
			return point;
		});

		temporalPoints.set(temporalSamples, points);
	}

	return points;
}

/**
 * Returns all the points of the screen to check in each pixel of the occlusion buffer: something is really hidden only when it is the case for all of them.
 * @param pixelSize defines the number of pixels of the screen, on each axis, for a pixel of the buffer.
 * @param pixelPoints defines the points to check in each pixel of the screen. @see getPixelPoints
 */
export function getCheckedPoints(pixelSize: number, pixelPoints: IVector2Like[]): IVector2Like[] {
	const points: IVector2Like[] = [];

	for (const point of pixelPoints) {
		for (let i = 0; i < pixelSize * pixelSize; ++i) {
			// Both axes change each time: something thin is seen after a few points whatever its direction.
			const x = i % pixelSize;
			const y = (x + Math.floor(i / pixelSize)) % pixelSize;
			points.push({ x: x + point.x, y: y + point.y });
		}
	}

	return points;
}
