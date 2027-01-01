import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { DataBuffer } from "@babylonjs/core/Buffers/dataBuffer";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";

import type { IShamashCasterGroup } from "./casters";
import { IShamashTile } from "./atlas";
import { getShamashDirectDepthShader, shamashPairTexels } from "./depth-shaders";
import { shamashLayerSize } from "./views";

/**
 * Defines what is needed of the WebGPU engine of Babylon.js.
 */
interface IWebGPUEngineInternals {
	_device: GPUDevice;
	_getCurrentRenderPass(): GPURenderPassEncoder;
}

interface IShamashPipelines {
	inside: GPURenderPipeline | null;
	clipped: GPURenderPipeline | null;
}

/**
 * Defines how a list of triangles is drawn, and what it was prepared for: it must be prepared again once anything of it has changed.
 */
export interface IShamashDirectRecipe {
	depthFormat: GPUTextureFormat;
	influencersCount: number;
	buffers: VertexBuffer[];
	pipelines: IShamashPipelines;
}

/**
 * Defines the number of bytes used by a mesh drawn in a tile.
 */
const pairSize = shamashPairTexels * 16;

/**
 * Defines the value of "GPUShaderStage.VERTEX", which only exists where WebGPU does.
 */
const vertexStage = 1;

/**
 * Defines what is read of each vertex: only its position or, for the meshes deformed by a skeleton, the bones it follows as well.
 */
const rigidKinds = [VertexBuffer.PositionKind];
const skinnedKinds = [...rigidKinds, VertexBuffer.MatricesIndicesKind, VertexBuffer.MatricesWeightsKind];
const extraSkinnedKinds = [...skinnedKinds, VertexBuffer.MatricesIndicesExtraKind, VertexBuffer.MatricesWeightsExtraKind];

/**
 * Draws, on WebGPU, the opaque triangles, deformed by a skeleton or not: nearly all those of a scene.
 *
 * Babylon.js prepares each of its draw calls as if anything could have changed since the previous one. Here only the vertices do, which is
 * all that is told to the graphics card: several times faster, for the lights and the meshes that move and are drawn each frame.
 */
export class ShamashDirectDraws {
	private _engine: AbstractEngine;
	private _internals: IWebGPUEngineInternals;

	private _pipelines: Map<string, IShamashPipelines> = new Map();
	private _bonesLayout: GPUBindGroupLayout | null = null;
	private _bones: WeakMap<GPUTextureView, GPUBindGroup> = new WeakMap();
	private _hasFailed: boolean = false;

	private _pairs: DataBuffer | null = null;
	private _pairsCapacity: number = 0;
	/**
	 * Defines the number of pairs already written in the frame. What is written is read once all the commands of the frame are submitted:
	 * nothing of it can be written over until the next one.
	 */
	private _usedPairs: number = 0;
	private _lastEngineFrame: number = -1;

	private _pass: GPURenderPassEncoder | null = null;
	private _pipeline: GPURenderPipeline | null = null;

	/**
	 * Defines the format of the texture that is drawn.
	 */
	public depthFormat: GPUTextureFormat = "depth16unorm";

	private constructor(engine: AbstractEngine) {
		this._engine = engine;
		this._internals = engine as unknown as IWebGPUEngineInternals;
	}

	/**
	 * Creates the object that draws for the given engine. Returns null in case the engine isn't a WebGPU engine that can be used.
	 * @param engine defines the reference to the engine.
	 */
	public static Create(engine: AbstractEngine): ShamashDirectDraws | null {
		const { _device, _getCurrentRenderPass } = engine as unknown as Partial<IWebGPUEngineInternals>;
		return engine.isWebGPU && _device && typeof _getCurrentRenderPass === "function" ? new ShamashDirectDraws(engine) : null;
	}

	/**
	 * Returns wether or not all that is needed to draw the given triangles is ready: if not, it is being prepared.
	 * @param group defines the reference to the triangles to draw.
	 * @returns null in case the triangles can only be drawn using an effect of Babylon.js.
	 */
	public isReady(group: IShamashCasterGroup): boolean | null {
		const influencersCount = getInfluencersCount(group.deformedMesh);
		if (this._hasFailed || group.alphaTexture || influencersCount === null) {
			return null;
		}

		if (group.recipe?.depthFormat !== this.depthFormat || group.recipe.influencersCount !== influencersCount || !isUpToDate(group)) {
			group.recipe = this._createRecipe(group, influencersCount);
		}

		if (!group.recipe) {
			return null;
		}

		const { inside, clipped } = group.recipe.pipelines;
		return inside !== null && clipped !== null && (influencersCount === 0 || getBonesView(group.deformedMesh!) !== null);
	}

	/**
	 * Writes where and through which tiles all the meshes are drawn.
	 * @param data defines the reference to the data of the pairs.
	 * @param count defines the number of pairs.
	 * @returns the index of the first of them, to be added to the ones given to "draw".
	 */
	public upload(data: Float32Array, count: number): number {
		if (this._lastEngineFrame !== this._engine.frameId) {
			this._lastEngineFrame = this._engine.frameId;
			this._usedPairs = 0;
		}

		if (!this._pairs || this._usedPairs + count > this._pairsCapacity) {
			this._releasePairs();

			// A bit more than needed, not to do it again as soon as something appears.
			this._pairsCapacity = Math.max(256, 2 ** Math.ceil(Math.log2(count * 1.5)));
			this._pairs = this._engine.createDynamicVertexBuffer(new Float32Array((this._pairsCapacity * pairSize) / 4));
			this._usedPairs = 0;
		}

		const first = this._usedPairs;
		this._usedPairs += count;

		this._engine.updateDynamicVertexBuffer(this._pairs, data, first * pairSize, count * pairSize);

		return first;
	}

	/**
	 * Starts drawing in the render target that is bound. Until "end" is called, nothing must be drawn by Babylon.js.
	 */
	public begin(): void {
		this._pass = this._internals._getCurrentRenderPass();
		this._pipeline = null;

		this._pass.setVertexBuffer(1, this._pairs!.underlyingResource);
		this.setScissor(null);
	}

	/**
	 * Defines the only tile that must be drawn in.
	 * @param tile defines the reference to the tile, or null to draw in the whole layer.
	 */
	public setScissor(tile: IShamashTile | null): void {
		if (tile) {
			this._pass!.setScissorRect(tile.x, tile.y, tile.size, tile.size);
		} else {
			this._pass!.setScissorRect(0, 0, shamashLayerSize, shamashLayerSize);
		}
	}

	/**
	 * Draws the given triangles for all the given pairs.
	 * @param group defines the reference to the triangles to draw.
	 * @param isClipped defines wether or not what is out of the tiles must be removed.
	 * @param firstPair defines the index of the first pair.
	 * @param pairsCount defines the number of pairs.
	 * @returns true if they have been drawn. They aren't if something has changed since they were told to be ready.
	 */
	public draw(group: IShamashCasterGroup, isClipped: boolean, firstPair: number, pairsCount: number): boolean {
		const pass = this._pass!;
		const { geometry, isIndexed, start, count, recipe } = group;

		const pipeline = isClipped ? recipe?.pipelines.clipped : recipe?.pipelines.inside;
		if (!pipeline || !isUpToDate(group)) {
			group.readyFor = null;
			return false;
		}

		if (this._pipeline !== pipeline) {
			this._pipeline = pipeline;
			pass.setPipeline(pipeline);
		}

		if (recipe!.influencersCount > 0) {
			pass.setBindGroup(0, this._getBones(getBonesView(group.deformedMesh!)!));
		}

		const { buffers } = recipe!;
		for (let i = 0; i < buffers.length; ++i) {
			// The second one contains the pairs.
			pass.setVertexBuffer(i === 0 ? 0 : i + 1, buffers[i].getBuffer()!.underlyingResource, buffers[i].byteOffset);
		}

		if (isIndexed) {
			const indices = geometry.getIndexBuffer()!;
			pass.setIndexBuffer(indices.underlyingResource, indices.is32Bits ? "uint32" : "uint16");
			pass.drawIndexed(count, pairsCount, start, 0, firstPair);
		} else {
			pass.draw(count, pairsCount, start, firstPair);
		}

		return true;
	}

	/**
	 * Gives the render target back to Babylon.js.
	 */
	public end(): void {
		this._pass = null;
	}

	/**
	 * Disposes all that was created on the graphics card.
	 */
	public dispose(): void {
		this._releasePairs();
		this._pipelines.clear();
		this._bones = new WeakMap();
	}

	private _releasePairs(): void {
		if (this._pairs) {
			// Only destroyed by the engine once the commands that use it are submitted.
			this._engine._releaseBuffer(this._pairs);
			this._pairs = null;
		}
	}

	private _getBones(view: GPUTextureView): GPUBindGroup {
		let bones = this._bones.get(view);
		if (!bones) {
			bones = this._internals._device.createBindGroup({ layout: this._getBonesLayout(), entries: [{ binding: 0, resource: view }] });
			this._bones.set(view, bones);
		}

		return bones;
	}

	private _getBonesLayout(): GPUBindGroupLayout {
		return (this._bonesLayout ??= this._internals._device.createBindGroupLayout({
			entries: [{ binding: 0, visibility: vertexStage, texture: { sampleType: "unfilterable-float" } }],
		}));
	}

	/**
	 * Finds how the given triangles are drawn. Returns null in case what is stored of their vertices can't be read as it is.
	 */
	private _createRecipe({ geometry }: IShamashCasterGroup, influencersCount: number): IShamashDirectRecipe | null {
		const buffers = getKinds(influencersCount).map((kind) => geometry.getVertexBuffer(kind)!);
		const formats = buffers.map(getVertexFormat);

		if (formats[0] !== "float32x3" || formats.includes(null)) {
			return null;
		}

		const strides = buffers.map(({ byteStride }) => byteStride);
		const key = [this.depthFormat, influencersCount, ...formats, ...strides].join("/");

		let pipelines = this._pipelines.get(key);
		if (!pipelines) {
			pipelines = { inside: null, clipped: null };
			this._pipelines.set(key, pipelines);

			this._createPipelines(pipelines, influencersCount, formats as GPUVertexFormat[], strides).catch((error) => {
				// The effects of Babylon.js are used instead.
				this._hasFailed = true;
				console.warn(`Shamash: ${error?.message ?? error}`);
			});
		}

		return { depthFormat: this.depthFormat, influencersCount, buffers, pipelines };
	}

	/**
	 * Creates the pipelines aside, not to hold the frame.
	 */
	private async _createPipelines(pipelines: IShamashPipelines, influencersCount: number, formats: GPUVertexFormat[], strides: number[]): Promise<void> {
		const device = this._internals._device;

		const label = "ShamashDirectDraws";
		const areIndicesIntegers = /^[us]int/.test(formats[1] ?? "");
		const module = device.createShaderModule({ label, code: getShamashDirectDepthShader(influencersCount, areIndicesIntegers) });
		const layout = device.createPipelineLayout({ label, bindGroupLayouts: influencersCount > 0 ? [this._getBonesLayout()] : [] });

		const pairs: GPUVertexBufferLayout = {
			arrayStride: pairSize,
			stepMode: "instance",
			attributes: Array.from({ length: shamashPairTexels }, (_, index) => ({ format: "float32x4", offset: index * 16, shaderLocation: index + 1 })),
		};

		const [positions, ...bones] = formats.map((format, index) => ({
			arrayStride: strides[index],
			attributes: [{ format, offset: 0, shaderLocation: index === 0 ? 0 : index + shamashPairTexels }],
		}));

		const buffers = [positions, pairs, ...bones];

		const common = {
			label,
			layout,
			primitive: { topology: "triangle-list", cullMode: "none" },
			depthStencil: { format: this.depthFormat, depthWriteEnabled: true, depthCompare: "less-equal" },
		} as const;

		const [inside, clipped] = await Promise.all([
			device.createRenderPipelineAsync({ ...common, vertex: { module, entryPoint: "draw", buffers } }),
			device.createRenderPipelineAsync({ ...common, vertex: { module, entryPoint: "drawClipped", buffers }, fragment: { module, entryPoint: "clip", targets: [] } }),
		]);

		pipelines.inside = inside;
		pipelines.clipped = clipped;
	}
}

function getKinds(influencersCount: number): string[] {
	if (influencersCount === 0) {
		return rigidKinds;
	}

	return influencersCount > 4 ? extraSkinnedKinds : skinnedKinds;
}

/**
 * Returns the number of bones each vertex of a mesh follows. Null in case the mesh is deformed by anything else than a skeleton whose
 * matrices are stored in a texture.
 */
function getInfluencersCount(mesh: AbstractMesh | null): number | null {
	if (!mesh) {
		return 0;
	}

	if (mesh.morphTargetManager || mesh.bakedVertexAnimationManager?.isEnabled) {
		return null;
	}

	if (!mesh.skeleton || !mesh.useBones || !mesh.computeBonesUsingShaders) {
		return 0;
	}

	return mesh.skeleton.isUsingTextureForMatrices ? mesh.numBoneInfluencers : null;
}

/**
 * Returns the texture that contains the matrices of the skeleton of a mesh. Null until they are computed for the first time.
 */
function getBonesView(mesh: AbstractMesh): GPUTextureView | null {
	const texture = mesh.skeleton?.getTransformMatrixTexture(mesh)?.getInternalTexture()?._hardwareTexture as unknown as { view: GPUTextureView | null } | undefined;
	return texture?.view ?? null;
}

/**
 * Returns wether or not the buffers of a geometry are still the ones that were prepared, and contain all that is drawn: the whole frame would be
 * lost otherwise.
 */
function isUpToDate({ geometry, isIndexed, start, count, recipe }: IShamashCasterGroup): boolean {
	if (!recipe) {
		return false;
	}

	const { buffers } = recipe;
	const kinds = getKinds(recipe.influencersCount);
	for (let i = 0; i < buffers.length; ++i) {
		if (geometry.getVertexBuffer(kinds[i]) !== buffers[i] || !buffers[i].getBuffer()?.underlyingResource) {
			return false;
		}
	}

	if (isIndexed) {
		const indices = geometry.getIndexBuffer();
		return Boolean(indices?.underlyingResource) && (start + count) * (indices!.is32Bits ? 4 : 2) <= indices!.capacity;
	}

	return start + count <= geometry.getTotalVertices();
}

/**
 * Returns how the graphics card reads what is stored of each vertex. Null in case it can't be read as it is.
 */
function getVertexFormat(buffer: VertexBuffer | null): GPUVertexFormat | null {
	if (!buffer || buffer.getIsInstanced() || buffer.byteStride % 4 !== 0 || buffer.byteOffset % 4 !== 0) {
		return null;
	}

	const size = buffer.getSize();
	if (buffer.type === VertexBuffer.FLOAT) {
		return size === 3 || size === 4 ? `float32x${size}` : null;
	}

	if (size === 4 && buffer.type === VertexBuffer.UNSIGNED_BYTE) {
		return buffer.normalized ? "unorm8x4" : "uint8x4";
	}

	if (size === 4 && buffer.type === VertexBuffer.UNSIGNED_SHORT) {
		return buffer.normalized ? "unorm16x4" : "uint16x4";
	}

	return null;
}
