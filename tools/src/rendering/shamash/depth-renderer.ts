import { Scene } from "@babylonjs/core/scene";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Constants } from "@babylonjs/core/Engines/constants";
import { ThinEngine } from "@babylonjs/core/Engines/thinEngine";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper";
import { Effect } from "@babylonjs/core/Materials/effect";
import { Material } from "@babylonjs/core/Materials/material";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { BindBonesParameters, BindMorphTargetParameters, PrepareDefinesAndAttributesForMorphTargets } from "@babylonjs/core/Materials/materialHelper.functions";

import { IShamashTile } from "./atlas";
import { getShamashVisibility, IShamashView, shamashLayerSize, ShamashVisibility } from "./views";
import { IShamashCaster, IShamashCasterGroup } from "./casters";
import { registerShamashDepthShader, shamashCasterTexels, shamashDataTextureWidth, shamashDepthShaderName, shamashTileTexels } from "./depth-shaders";

/**
 * Defines how far out of a tile, in halves of its size, something can be drawn for it to be clipped by the pixel shader. Over this, too
 * many pixels would be computed for nothing: the graphics card is told to draw in the tile only.
 */
const maxClippedExtent = 3;

/**
 * Defines a list of triangles to draw, for several meshes and tiles at once.
 */
interface IShamashDraw {
	group: IShamashCasterGroup;
	/**
	 * Defines, two by two, the tile and the caster of each instance.
	 */
	pairs: number[];
	isClipped: boolean;
	/**
	 * Defines the only tile that must be drawn in, if any.
	 */
	scissor: IShamashTile | null;
}

interface IShamashLayer {
	/**
	 * Defines wether or not nothing of what the layer contains must be kept.
	 */
	isCleared: boolean;
	tiles: IShamashTile[];

	draws: IShamashDraw[];
	inside: Map<IShamashCasterGroup, IShamashDraw>;
	clipped: Map<IShamashCasterGroup, IShamashDraw>;
}

interface IShamashFrameTile {
	tile: IShamashTile;
	view: IShamashView;
	layer: IShamashLayer;
	/**
	 * Defines the draws that are done in this tile only.
	 */
	scissored: Map<IShamashCasterGroup, IShamashDraw> | null;
}

/**
 * Draws the meshes in the tiles of the atlas. The same triangles are drawn at once for all the meshes that share them and for all the
 * tiles they are seen through.
 */
export class ShamashDepthRenderer {
	private _scene: Scene;
	private _engine: AbstractEngine;
	private _shaderLanguage: ShaderLanguage;

	private _wrappers: Map<string, DrawWrapper> = new Map();

	private _dataTexture: RawTexture | null = null;
	private _data: Float32Array = new Float32Array(0);
	private _lastEngineFrame: number = -1;

	private _tiles: IShamashFrameTile[] = [];
	private _layers: Map<number, IShamashLayer> = new Map();
	private _casters: IShamashCaster[] = [];
	private _casterIndices: Map<IShamashCaster, number> = new Map();
	private _castersCount: number = 0;

	/**
	 * Gets the statistics of the last time something was drawn.
	 */
	public readonly statistics = { tiles: 0, casters: 0, instances: 0, drawCalls: 0 };

	/**
	 * Constructor.
	 * @param scene defines the reference to the scene to draw.
	 */
	public constructor(scene: Scene) {
		this._scene = scene;
		this._engine = scene.getEngine();
		this._shaderLanguage = this._engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
	}

	/**
	 * Gets wether or not there is something to draw.
	 */
	public get isEmpty(): boolean {
		return this._tiles.length === 0;
	}

	/**
	 * Returns wether or not all that is needed to draw the given triangles is ready. If not, it is being prepared.
	 * @param group defines the reference to the triangles to draw.
	 */
	public isReady(group: IShamashCasterGroup): boolean {
		if (group.alphaTexture && !group.alphaTexture.isReady()) {
			return false;
		}

		const inside = this._getWrapper(group, false).effect!.isReady();
		return this._getWrapper(group, true).effect!.isReady() && inside;
	}

	/**
	 * Forgets all that was to be drawn.
	 */
	public clear(): void {
		this._tiles = [];
		this._casters = [];
		this._castersCount = 0;
		this._layers.clear();
		this._casterIndices.clear();
	}

	/**
	 * Adds a tile to be drawn. What it contained is lost.
	 * @param tile defines the reference to the tile.
	 * @param view defines the reference to what is seen through it.
	 * @returns the index to give to "addCaster".
	 */
	public addTile(tile: IShamashTile, view: IShamashView): number {
		let layer = this._layers.get(tile.layer);
		if (!layer) {
			layer = { isCleared: false, tiles: [], draws: [], inside: new Map(), clipped: new Map() };
			this._layers.set(tile.layer, layer);
		}

		layer.tiles.push(tile);
		return this._tiles.push({ tile, view, layer, scissored: null }) - 1;
	}

	/**
	 * Tells that all the tiles of a layer are drawn again, or that none of the others must be kept.
	 * @param index defines the index of the layer.
	 */
	public clearLayer(index: number): void {
		const layer = this._layers.get(index);
		if (layer) {
			layer.isCleared = true;
		}
	}

	/**
	 * Draws a mesh in a tile, if it is seen through it.
	 * @param tileIndex defines the index of the tile, as returned by "addTile".
	 * @param caster defines the reference to the mesh to draw.
	 * @param copy defines the index of the thin instance to draw, else 0.
	 */
	public addCaster(tileIndex: number, caster: IShamashCaster, copy: number): void {
		const frameTile = this._tiles[tileIndex];
		const { view, layer, tile } = frameTile;
		const { spheres } = caster;

		const x = spheres[copy * 4];
		const y = spheres[copy * 4 + 1];
		const z = spheres[copy * 4 + 2];
		const radius = spheres[copy * 4 + 3];

		const visibility = getShamashVisibility(view, x, y, z, radius);
		if (visibility === ShamashVisibility.Outside) {
			return;
		}

		let first = this._casterIndices.get(caster);
		if (first === undefined) {
			first = this._castersCount;
			this._casters.push(caster);
			this._casterIndices.set(caster, first);
			this._castersCount += caster.count;
		}

		for (const group of caster.groups) {
			let draws = layer.inside;
			let scissor: IShamashTile | null = null;

			if (visibility === ShamashVisibility.Crossing) {
				if (getExtent(view, x, y, z, radius) <= maxClippedExtent) {
					draws = layer.clipped;
				} else {
					scissor = tile;
					draws = frameTile.scissored ??= new Map();
				}
			}

			let draw = draws.get(group);
			if (!draw) {
				draw = { group, scissor, isClipped: draws === layer.clipped, pairs: [] };
				draws.set(group, draw);
				layer.draws.push(draw);
			}

			draw.pairs.push(tileIndex, first + copy);
		}
	}

	/**
	 * Draws all that was added.
	 * @param renderTarget defines the reference to the render target that contains the tiles.
	 */
	public render(renderTarget: RenderTargetWrapper): void {
		this.statistics.tiles = this._tiles.length;
		this.statistics.casters = this._castersCount;
		this.statistics.instances = 0;
		this.statistics.drawCalls = 0;

		if (this.isEmpty) {
			return;
		}

		const firstPairs = this._upload();

		const engine = this._engine;
		const useReverseDepthBuffer = engine.useReverseDepthBuffer;
		const depthFunction = engine.getDepthFunction();
		const colorWrite = engine.getColorWrite();

		if (useReverseDepthBuffer) {
			engine.useReverseDepthBuffer = false;
		}

		this._layers.forEach((layer, index) => {
			engine.bindFramebuffer(renderTarget, 0, shamashLayerSize, shamashLayerSize, true, 0, index);

			engine.setState(false, 0, true);
			engine.setAlphaMode(Constants.ALPHA_DISABLE);
			engine.setColorWrite(false);
			engine.setDepthBuffer(true);
			engine.setDepthWrite(true);
			engine.setDepthFunction(Constants.LEQUAL);

			if (layer.isCleared) {
				engine.clear(null, false, true);
			} else {
				for (const { x, y, size } of layer.tiles) {
					engine.enableScissor(x, y, size, size);
					engine.clear(null, false, true);
				}

				// Disabling the scissor has no effect before the end of a pass on WebGPU.
				engine.enableScissor(0, 0, shamashLayerSize, shamashLayerSize);
			}

			for (const draw of layer.draws) {
				if (!draw.scissor) {
					this._draw(draw, firstPairs.get(draw)!);
				}
			}

			for (const draw of layer.draws) {
				if (draw.scissor) {
					engine.enableScissor(draw.scissor.x, draw.scissor.y, draw.scissor.size, draw.scissor.size);
					this._draw(draw, firstPairs.get(draw)!);
				}
			}

			engine.disableScissor();
			engine.unBindFramebuffer(renderTarget, true);
		});

		if (useReverseDepthBuffer) {
			engine.useReverseDepthBuffer = true;
		}

		engine.setColorWrite(colorWrite);
		if (depthFunction !== null) {
			engine.setDepthFunction(depthFunction);
		}
	}

	/**
	 * Disposes the renderer.
	 */
	public dispose(): void {
		this.clear();

		this._dataTexture?.dispose();
		this._dataTexture = null;

		this._wrappers.forEach((wrapper) => wrapper.dispose());
		this._wrappers.clear();
	}

	private _draw(draw: IShamashDraw, firstPair: number): void {
		const engine = this._engine;
		const { group, isClipped, pairs } = draw;

		const wrapper = this._getWrapper(group, isClipped);
		const effect = wrapper.effect!;
		if (!effect.isReady() || (group.alphaTexture && !group.alphaTexture.isReady())) {
			return;
		}

		// The same wrapper is used for different triangles in the same frame: nothing of the previous draw call must be kept.
		wrapper.drawContext?.reset();

		engine.enableEffect(wrapper);

		effect.setTexture("shamashDataSampler", this._dataTexture);
		effect.setInt("shamashFirstPair", firstPair);

		if (group.alphaTexture) {
			effect.setTexture("diffuseSampler", group.alphaTexture);
			effect.setMatrix("diffuseMatrix", group.alphaTexture.getTextureMatrix() ?? Matrix.IdentityReadOnly);
			effect.setFloat("alphaCutOff", group.alphaCutOff);
		}

		if (group.deformedMesh) {
			this._bindDeformation(group.deformedMesh, effect);
		}

		group.geometry._bind(effect, group.isIndexed ? undefined : null);

		const count = pairs.length / 2;
		if (group.isIndexed) {
			engine.drawElementsType(Material.TriangleFillMode, group.start, group.count, count);
		} else {
			engine.drawArraysType(Material.TriangleFillMode, group.start, group.count, count);
		}

		this.statistics.instances += count;
		++this.statistics.drawCalls;
	}

	private _bindDeformation(mesh: AbstractMesh, effect: Effect): void {
		BindBonesParameters(mesh, effect);
		BindMorphTargetParameters(mesh, effect);

		if (mesh.morphTargetManager?.isUsingTextureForTargets) {
			mesh.morphTargetManager._bind(effect);
		}

		mesh.bakedVertexAnimationManager?.bind(effect, false);
	}

	/**
	 * Writes all that is drawn in a frame in a unique texture.
	 * @returns the index of the first pair of each draw call in the texture.
	 */
	private _upload(): Map<IShamashDraw, number> {
		const firstCaster = this._tiles.length * shamashTileTexels;
		const firstPair = firstCaster + this._castersCount * shamashCasterTexels;

		const firstPairs: Map<IShamashDraw, number> = new Map();
		let texelsCount = firstPair;
		this._layers.forEach((layer) => {
			for (const draw of layer.draws) {
				firstPairs.set(draw, texelsCount);
				texelsCount += draw.pairs.length / 2;
			}
		});

		const rowsCount = Math.ceil(texelsCount / shamashDataTextureWidth);
		this._reserve(rowsCount);

		const data = this._data;

		this._tiles.forEach(({ tile, view }, index) => {
			const at = index * shamashTileTexels * 4;
			const middleX = tile.x + tile.size / 2;
			const middleY = tile.y + tile.size / 2;

			data.set([view.x, view.y, view.z, view.near], at);
			data.set(view.right, at + 4);
			data[at + 7] = view.spread;
			data.set(view.up, at + 8);
			data[at + 11] = tile.size / shamashLayerSize;
			data.set(view.ahead, at + 12);
			data[at + 15] = middleX + middleY * 4096;
		});

		let caster = firstCaster * 4;
		for (const { worlds, count } of this._casters) {
			data.set(worlds, caster);
			caster += count * shamashCasterTexels * 4;
		}

		firstPairs.forEach((first, { pairs }) => {
			for (let i = 0, at = first * 4; i < pairs.length; i += 2, at += 4) {
				data[at] = pairs[i] * shamashTileTexels;
				data[at + 1] = firstCaster + pairs[i + 1] * shamashCasterTexels;
			}
		});

		if (this._engine.isWebGPU && this._lastEngineFrame === this._engine.frameId) {
			// On WebGPU the textures are written before the commands that are not submitted yet are executed: those of a previous
			// call, in the same frame, would read what is written now.
			this._engine.flushFramebuffer();
		}
		this._lastEngineFrame = this._engine.frameId;

		(this._engine as ThinEngine).updateTextureData(
			this._dataTexture!.getInternalTexture()!,
			data.subarray(0, rowsCount * shamashDataTextureWidth * 4),
			0,
			0,
			shamashDataTextureWidth,
			rowsCount
		);

		return firstPairs;
	}

	private _reserve(rowsCount: number): void {
		const length = rowsCount * shamashDataTextureWidth * 4;
		if (this._dataTexture && this._data.length >= length) {
			return;
		}

		// A bit more than needed, not to do it again as soon as something appears.
		const height = Math.max(16, 2 ** Math.ceil(Math.log2(rowsCount)));

		this._data = new Float32Array(height * shamashDataTextureWidth * 4);
		this._dataTexture?.dispose();
		this._dataTexture = RawTexture.CreateRGBATexture(
			this._data,
			shamashDataTextureWidth,
			height,
			this._scene,
			false,
			false,
			Constants.TEXTURE_NEAREST_SAMPLINGMODE,
			Constants.TEXTURETYPE_FLOAT
		);
		this._dataTexture.name = "ShamashDataTexture";
	}

	/**
	 * Returns the shader that draws the given triangles, depending on what deforms them and what cuts them out.
	 */
	private _getWrapper(group: IShamashCasterGroup, isClipped: boolean): DrawWrapper {
		const defines: string[] = [];
		const attributes: string[] = [VertexBuffer.PositionKind];
		let morphTargetsCount = 0;

		if (isClipped) {
			defines.push("#define SHAMASH_CLIP");
		}

		if (group.alphaTexture) {
			defines.push("#define ALPHATEST");

			if (group.alphaTexture.coordinatesIndex === 1 && group.geometry.isVerticesDataPresent(VertexBuffer.UV2Kind)) {
				defines.push("#define UV2");
				attributes.push(VertexBuffer.UV2Kind);
			} else {
				attributes.push(VertexBuffer.UVKind);
			}
		}

		const mesh = group.deformedMesh;
		if (mesh?.useBones && mesh.computeBonesUsingShaders && mesh.skeleton) {
			attributes.push(VertexBuffer.MatricesIndicesKind, VertexBuffer.MatricesWeightsKind);
			if (mesh.numBoneInfluencers > 4) {
				attributes.push(VertexBuffer.MatricesIndicesExtraKind, VertexBuffer.MatricesWeightsExtraKind);
			}

			defines.push(`#define NUM_BONE_INFLUENCERS ${mesh.numBoneInfluencers}`);
			defines.push(mesh.skeleton.isUsingTextureForMatrices ? "#define BONETEXTURE" : `#define BonesPerMesh ${mesh.skeleton.bones.length + 1}`);
		} else {
			defines.push("#define NUM_BONE_INFLUENCERS 0");
		}

		if (mesh?.morphTargetManager) {
			morphTargetsCount = PrepareDefinesAndAttributesForMorphTargets(mesh.morphTargetManager, defines, attributes, mesh, true, false, false, false, false, false);
		}

		if (mesh?.bakedVertexAnimationManager?.isEnabled) {
			defines.push("#define BAKED_VERTEX_ANIMATION_TEXTURE");
		}

		const key = `${defines.join("\n")}\n//${attributes.join(",")}`;

		let wrapper = this._wrappers.get(key);
		if (!wrapper) {
			wrapper = new DrawWrapper(this._engine, true);
			wrapper.setEffect(this._createEffect(defines.join("\n"), attributes, morphTargetsCount), key);
			this._wrappers.set(key, wrapper);
		}

		return wrapper;
	}

	private _createEffect(defines: string, attributes: string[], morphTargetsCount: number): Effect {
		return this._engine.createEffect(
			shamashDepthShaderName,
			{
				attributes,
				defines,
				uniformsNames: [
					"shamashFirstPair",
					"diffuseMatrix",
					"alphaCutOff",
					"mBones",
					"boneTextureInfo",
					"morphTargetInfluences",
					"morphTargetCount",
					"morphTargetTextureInfo",
					"morphTargetTextureIndices",
					"bakedVertexAnimationSettings",
					"bakedVertexAnimationTextureSizeInverted",
					"bakedVertexAnimationTime",
				],
				uniformBuffersNames: [],
				samplers: ["shamashDataSampler", "diffuseSampler", "boneSampler", "morphTargets", "bakedVertexAnimationTexture"],
				fallbacks: null,
				onCompiled: null,
				onError: null,
				indexParameters: { maxSimultaneousMorphTargets: morphTargetsCount },
				shaderLanguage: this._shaderLanguage,
				extraInitializationsAsync: () => registerShamashDepthShader(this._shaderLanguage),
			},
			this._engine
		);
	}
}

/**
 * Returns how far from the center of a tile a sphere is drawn, in halves of the size of the tile.
 */
function getExtent(view: IShamashView, x: number, y: number, z: number, radius: number): number {
	const { right, up, ahead, near, spread } = view;

	const wayX = x - view.x;
	const wayY = y - view.y;
	const wayZ = z - view.z;

	const closest = Math.max(near, wayX * ahead[0] + wayY * ahead[1] + wayZ * ahead[2] - radius);
	const aside = Math.max(Math.abs(wayX * right[0] + wayY * right[1] + wayZ * right[2]), Math.abs(wayX * up[0] + wayY * up[1] + wayZ * up[2]));

	return ((aside + radius) / closest) * spread;
}
