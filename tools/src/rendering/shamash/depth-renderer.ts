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
import { ShamashDirectDraws } from "./direct-draws";
import { getShamashVisibility, IShamashView, shamashLayerSize, ShamashVisibility } from "./views";
import { IShamashCaster, IShamashCasterGroup } from "./casters";
import { registerShamashDepthShader, shamashDepthShaderName, shamashPairsPerRow, shamashPairTexels } from "./depth-shaders";

/**
 * Defines how far out of a tile, in halves of its size, something can be drawn for it to be clipped by the pixel shader. Over this, too
 * many pixels would be computed for nothing: the graphics card is told to draw in the tile only.
 */
const maxClippedExtent = 3;

/**
 * Defines a list of triangles to draw, for several meshes and tiles at once.
 */
export interface IShamashDraw {
	group: IShamashCasterGroup;
	layer: IShamashLayer;

	/**
	 * Defines wether or not what is out of the tiles must be removed.
	 */
	isClipped: boolean;
	/**
	 * Defines the only tile that must be drawn in, if any.
	 */
	scissor: IShamashTile | null;
	/**
	 * Defines wether or not the triangles are drawn without the effects of Babylon.js.
	 */
	isDirect: boolean;
	/**
	 * Defines the draw that is done in place of this one, if any.
	 */
	replacement: IShamashDraw | null;

	/**
	 * Defines the instances to draw, which are stored one after the other: one for each mesh seen through each tile.
	 */
	firstPair: number;
	pairsCount: number;
	writtenPairs: number;
}

export interface IShamashLayer {
	/**
	 * Defines the last time something was drawn at the time the layer was created. A new one is created each time.
	 */
	frame: number;
	/**
	 * Defines wether or not nothing of what the layer contains must be kept.
	 */
	isCleared: boolean;
	tiles: IShamashTile[];
	draws: IShamashDraw[];
}

interface IShamashFrameTile {
	tile: IShamashTile;
	view: IShamashView;
	layer: IShamashLayer;
	/**
	 * Defines the draws that are done in this tile only.
	 */
	scissoredDraws: Map<IShamashCasterGroup, IShamashDraw> | null;
}

/**
 * Defines the effects that draw a list of triangles, and what they were created for.
 */
interface IShamashEffects {
	signature: number;
	inside: DrawWrapper;
	clipped: DrawWrapper;
	isReady: boolean;
}

/**
 * Defines the number of numbers used by a mesh drawn in a tile.
 */
const pairLength = shamashPairTexels * 4;

/**
 * Draws the meshes in the tiles of the atlas. The same triangles are drawn at once for all the meshes that share them and for all the
 * tiles they are seen through.
 */
export class ShamashDepthRenderer {
	private _scene: Scene;
	private _engine: AbstractEngine;
	private _shaderLanguage: ShaderLanguage;

	private _wrappers: Map<string, DrawWrapper> = new Map();
	private _effects: WeakMap<IShamashCasterGroup, IShamashEffects> = new WeakMap();
	private _directDraws: ShamashDirectDraws | null;

	private _dataTexture: RawTexture | null = null;
	private _data: Float32Array = new Float32Array(0);
	private _directData: Float32Array = new Float32Array(0);
	private _lastEngineFrame: number = -1;

	private _frame: number = 0;
	private _tiles: IShamashFrameTile[] = [];
	private _layers: Map<number, IShamashLayer> = new Map();

	/**
	 * Defines the meshes seen through the tiles, in the order they were added.
	 */
	private _pairDraws: IShamashDraw[] = [];
	private _pairTiles: IShamashFrameTile[] = [];
	private _pairWorlds: Float32Array[] = [];
	private _pairOffsets: number[] = [];

	/**
	 * Gets the statistics of the last time something was drawn.
	 */
	public readonly statistics = { tiles: 0, instances: 0, drawCalls: 0 };

	/**
	 * Constructor.
	 * @param scene defines the reference to the scene to draw.
	 */
	public constructor(scene: Scene) {
		this._scene = scene;
		this._engine = scene.getEngine();
		this._shaderLanguage = this._engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
		this._directDraws = ShamashDirectDraws.Create(this._engine);
	}

	/**
	 * Tells wether or not the texture that is drawn stores 32 bits per texel instead of 16.
	 */
	public set isHighPrecision(isHighPrecision: boolean) {
		if (this._directDraws) {
			this._directDraws.depthFormat = isHighPrecision ? "depth32float" : "depth16unorm";
		}
	}

	/**
	 * Gets the format of the texture that is drawn, for the triangles that are drawn without the effects of Babylon.js: once they are ready
	 * for it, they remain so.
	 */
	public get directFormat(): string {
		return this._directDraws?.depthFormat ?? "";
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
		const isReady = this._directDraws?.isReady(group) ?? null;
		group.readyFor = isReady ? this.directFormat : null;

		if (isReady !== null) {
			return isReady;
		}

		if (group.alphaTexture && !group.alphaTexture.isReady()) {
			return false;
		}

		return this._getEffects(group).isReady;
	}

	/**
	 * Forgets all that was to be drawn.
	 */
	public clear(): void {
		++this._frame;

		this._tiles = [];
		this._layers.clear();

		this._pairDraws.length = 0;
		this._pairTiles.length = 0;
		this._pairWorlds.length = 0;
		this._pairOffsets.length = 0;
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
			layer = { frame: this._frame, isCleared: false, tiles: [], draws: [] };
			this._layers.set(tile.layer, layer);
		}

		layer.tiles.push(tile);
		return this._tiles.push({ tile, view, layer, scissoredDraws: null }) - 1;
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
	public addCaster(tileIndex: number, { groups, spheres, worlds }: IShamashCaster, copy: number): void {
		const at = copy * 4;
		const visibility = getShamashVisibility(this._tiles[tileIndex].view, spheres[at], spheres[at + 1], spheres[at + 2], spheres[at + 3]);

		if (visibility !== ShamashVisibility.Outside) {
			for (const group of groups) {
				this.addTriangles(tileIndex, group, visibility, spheres, worlds, copy);
			}
		}
	}

	/**
	 * Draws triangles in a tile.
	 * @param tileIndex defines the index of the tile, as returned by "addTile".
	 * @param group defines the reference to the triangles to draw.
	 * @param visibility defines how they are seen through the tile.
	 * @param spheres defines the list that contains the sphere that surrounds them.
	 * @param worlds defines the list that contains the first three rows of their world matrix.
	 * @param index defines where they are in both of the lists.
	 */
	public addTriangles(tileIndex: number, group: IShamashCasterGroup, visibility: ShamashVisibility, spheres: Float32Array, worlds: Float32Array, index: number): void {
		const frameTile = this._tiles[tileIndex];
		const { layer, view } = frameTile;

		let draw: IShamashDraw;
		if (visibility === ShamashVisibility.Inside) {
			draw = group.insideDraw?.layer === layer ? group.insideDraw : (group.insideDraw = this._startDraw(group.insideDraw, group, layer, false));
		} else if (getExtent(view, spheres[index * 4], spheres[index * 4 + 1], spheres[index * 4 + 2], spheres[index * 4 + 3]) <= maxClippedExtent) {
			draw = group.clippedDraw?.layer === layer ? group.clippedDraw : (group.clippedDraw = this._startDraw(group.clippedDraw, group, layer, true));
		} else {
			draw = this._getScissoredDraw(frameTile, group);
		}

		++draw.pairsCount;

		this._pairDraws.push(draw);
		this._pairTiles.push(frameTile);
		this._pairWorlds.push(worlds);
		this._pairOffsets.push(index * 12);
	}

	/**
	 * Draws all that was added.
	 * @param renderTarget defines the reference to the render target that contains the tiles.
	 */
	public render(renderTarget: RenderTargetWrapper): void {
		this.statistics.tiles = this._tiles.length;
		this.statistics.instances = 0;
		this.statistics.drawCalls = 0;

		if (this.isEmpty) {
			return;
		}

		this._upload();

		const engine = this._engine;
		const useReverseDepthBuffer = engine.useReverseDepthBuffer;
		const depthFunction = engine.getDepthFunction();
		const colorWrite = engine.getColorWrite();
		const compatibilityMode = engine.compatibilityMode;

		if (useReverseDepthBuffer) {
			engine.useReverseDepthBuffer = false;
		}

		// Without it, the WebGPU engine records each draw call to replay it on the next frames. None of these will be the same.
		engine.compatibilityMode = true;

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

			this._drawLayer(layer);

			engine.disableScissor();
			engine.unBindFramebuffer(renderTarget, true);
		});

		engine.compatibilityMode = compatibilityMode;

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

		this._directDraws?.dispose();

		this._dataTexture?.dispose();
		this._dataTexture = null;

		this._wrappers.forEach((wrapper) => wrapper.dispose());
		this._wrappers.clear();
		this._effects = new WeakMap();
	}

	/**
	 * Starts a draw call for the given triangles. The last one they were added to is used again, unless it is in another layer of the same frame.
	 */
	private _startDraw(last: IShamashDraw | null, group: IShamashCasterGroup, layer: IShamashLayer, isClipped: boolean): IShamashDraw {
		const isDirect = group.readyFor !== null && group.readyFor === this.directFormat;

		let draw = last;
		if (draw && draw.layer.frame !== layer.frame) {
			draw.layer = layer;
			draw.isDirect = isDirect;
			draw.replacement = null;
			draw.pairsCount = 0;
			draw.writtenPairs = 0;
		} else {
			draw = { group, layer, isClipped, scissor: null, isDirect, replacement: null, firstPair: 0, pairsCount: 0, writtenPairs: 0 };
		}

		layer.draws.push(draw);
		return draw;
	}

	/**
	 * Returns the draw call for the given triangles that is done in a single tile.
	 */
	private _getScissoredDraw(frameTile: IShamashFrameTile, group: IShamashCasterGroup): IShamashDraw {
		const draws = (frameTile.scissoredDraws ??= new Map());

		let draw = draws.get(group);
		if (!draw) {
			draw = this._startDraw(null, group, frameTile.layer, false);
			draw.scissor = frameTile.tile;
			draws.set(group, draw);
		}

		return draw;
	}

	private _drawLayer({ draws }: IShamashLayer): void {
		const engine = this._engine;

		for (const draw of draws) {
			if (!draw.isDirect && !draw.scissor) {
				this._draw(draw);
			}
		}

		for (const draw of draws) {
			if (!draw.isDirect && draw.scissor) {
				engine.enableScissor(draw.scissor.x, draw.scissor.y, draw.scissor.size, draw.scissor.size);
				this._draw(draw);
			}
		}

		if (!this._directDraws || !draws.some((draw) => draw.isDirect)) {
			return;
		}

		// The engine knows nothing about these: they come last. Those that are drawn the same way follow each other.
		this._directDraws.begin();

		for (const isClipped of [true, false]) {
			for (const draw of draws) {
				if (draw.isDirect && !draw.scissor && draw.isClipped === isClipped) {
					this._drawDirectly(draw);
				}
			}
		}

		let scissor: IShamashTile | null = null;
		for (const draw of draws) {
			if (draw.isDirect && draw.scissor) {
				if (scissor !== draw.scissor) {
					scissor = draw.scissor;
					this._directDraws.setScissor(scissor);
				}

				this._drawDirectly(draw);
			}
		}

		this._directDraws.end();
	}

	private _drawDirectly({ group, isClipped, firstPair, pairsCount }: IShamashDraw): void {
		if (pairsCount > 0 && this._directDraws!.draw(group, isClipped, firstPair, pairsCount)) {
			this.statistics.instances += pairsCount;
			++this.statistics.drawCalls;
		}
	}

	private _draw({ group, isClipped, firstPair, pairsCount }: IShamashDraw): void {
		if (pairsCount === 0) {
			return;
		}

		const engine = this._engine;

		const effects = this._getEffects(group);
		if (!effects.isReady || (group.alphaTexture && !group.alphaTexture.isReady())) {
			return;
		}

		const wrapper = isClipped ? effects.clipped : effects.inside;
		const effect = wrapper.effect!;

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

		if (group.isIndexed) {
			engine.drawElementsType(Material.TriangleFillMode, group.start, group.count, pairsCount);
		} else {
			engine.drawArraysType(Material.TriangleFillMode, group.start, group.count, pairsCount);
		}

		this.statistics.instances += pairsCount;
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
	 * Gives their place to the instances of each draw call, then writes them all at once.
	 */
	private _upload(): void {
		const pairDraws = this._pairDraws;

		// What moves is small on the screen: drawing it at once, all of it clipped, costs less than one more draw call.
		const moving = this._layers.get(0);
		moving?.draws.forEach((draw) => {
			const clipped = draw.group.clippedDraw;
			if (clipped?.layer === moving && !draw.isClipped && !draw.scissor) {
				clipped.pairsCount += draw.pairsCount;
				draw.pairsCount = 0;
				draw.replacement = clipped;
			}
		});

		let pairsCount = 0;
		let directPairsCount = 0;
		this._layers.forEach(({ draws }) => {
			for (const draw of draws) {
				if (draw.isDirect) {
					draw.firstPair = directPairsCount;
					directPairsCount += draw.pairsCount;
				} else {
					draw.firstPair = pairsCount;
					pairsCount += draw.pairsCount;
				}
			}
		});

		const rowsCount = Math.ceil(pairsCount / shamashPairsPerRow);
		if (rowsCount > 0) {
			this._reserve(rowsCount);
		}

		if (this._directData.length < directPairsCount * pairLength) {
			this._directData = new Float32Array(2 ** Math.ceil(Math.log2(directPairsCount * pairLength)));
		}

		for (let i = 0, length = pairDraws.length; i < length; ++i) {
			const draw = pairDraws[i].replacement ?? pairDraws[i];
			const at = (draw.firstPair + draw.writtenPairs++) * pairLength;

			writePair(draw.isDirect ? this._directData : this._data, at, this._pairTiles[i], this._pairWorlds[i], this._pairOffsets[i]);
		}

		if (rowsCount > 0) {
			this._uploadTexture(rowsCount);
		}

		if (directPairsCount > 0) {
			const first = this._directDraws!.upload(this._directData, directPairsCount);
			this._layers.forEach(({ draws }) => {
				for (const draw of draws) {
					draw.firstPair += draw.isDirect ? first : 0;
				}
			});
		}
	}

	private _uploadTexture(rowsCount: number): void {
		if (this._engine.isWebGPU && this._lastEngineFrame === this._engine.frameId) {
			// On WebGPU the textures are written before the commands that are not submitted yet are executed: those of a previous
			// call, in the same frame, would read what is written now.
			this._engine.flushFramebuffer();
		}
		this._lastEngineFrame = this._engine.frameId;

		const width = shamashPairsPerRow * shamashPairTexels;

		(this._engine as ThinEngine).updateTextureData(this._dataTexture!.getInternalTexture()!, this._data.subarray(0, rowsCount * width * 4), 0, 0, width, rowsCount);
	}

	private _reserve(rowsCount: number): void {
		const width = shamashPairsPerRow * shamashPairTexels;
		if (this._dataTexture && this._data.length >= rowsCount * width * 4) {
			return;
		}

		// A bit more than needed, not to do it again as soon as something appears.
		const height = Math.max(4, 2 ** Math.ceil(Math.log2(rowsCount)));

		this._data = new Float32Array(height * width * 4);
		this._dataTexture?.dispose();
		this._dataTexture = RawTexture.CreateRGBATexture(this._data, width, height, this._scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
		this._dataTexture.name = "ShamashDataTexture";
	}

	/**
	 * Returns the effects that draw the given triangles. They are looked for again only once what deforms the triangles has changed.
	 */
	private _getEffects(group: IShamashCasterGroup): IShamashEffects {
		const signature = getEffectsSignature(group);

		let effects = this._effects.get(group);
		if (effects?.signature !== signature) {
			effects = { signature, inside: this._getWrapper(group, false), clipped: this._getWrapper(group, true), isReady: false };
			this._effects.set(group, effects);
		}

		if (!effects.isReady) {
			const isInsideReady = effects.inside.effect!.isReady();
			effects.isReady = effects.clipped.effect!.isReady() && isInsideReady;
		}

		return effects;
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
 * Returns a number that changes when the triangles need other effects than the ones they had: only what deforms them can have changed.
 */
function getEffectsSignature({ deformedMesh, alphaTexture }: IShamashCasterGroup): number {
	let signature = alphaTexture?.coordinatesIndex ?? 0;

	if (deformedMesh) {
		const { skeleton, morphTargetManager, bakedVertexAnimationManager } = deformedMesh;

		signature = signature * 16 + (deformedMesh.useBones && deformedMesh.computeBonesUsingShaders ? deformedMesh.numBoneInfluencers : 0);
		signature = signature * 1024 + (skeleton?.bones.length ?? 0);
		signature = signature * 256 + (morphTargetManager ? morphTargetManager.numMaxInfluencers || morphTargetManager.numInfluencers : 0);
		signature =
			signature * 8 +
			(skeleton?.isUsingTextureForMatrices ? 1 : 0) +
			(morphTargetManager?.isUsingTextureForTargets ? 2 : 0) +
			(bakedVertexAnimationManager?.isEnabled ? 4 : 0);
	}

	return signature;
}

/**
 * Writes what takes the positions of a mesh to what is seen through a tile. Everything is relative to the light: nothing is lost far from
 * the center of the scene.
 */
function writePair(data: Float32Array, at: number, { view, tile }: IShamashFrameTile, worlds: Float32Array, world: number): void {
	const { right, up, ahead, spread } = view;

	for (let column = 0; column < 4; ++column) {
		const isOrigin = column === 3;
		const x = worlds[world + column] - (isOrigin ? view.x : 0);
		const y = worlds[world + 4 + column] - (isOrigin ? view.y : 0);
		const z = worlds[world + 8 + column] - (isOrigin ? view.z : 0);

		data[at + column] = (x * right[0] + y * right[1] + z * right[2]) * spread;
		data[at + 4 + column] = (x * up[0] + y * up[1] + z * up[2]) * spread;
		data[at + 8 + column] = x * ahead[0] + y * ahead[1] + z * ahead[2];
	}

	data[at + 12] = tile.size / shamashLayerSize;
	data[at + 13] = (tile.x * 2 + tile.size) / shamashLayerSize - 1;
	data[at + 14] = (tile.y * 2 + tile.size) / shamashLayerSize - 1;
	data[at + 15] = view.near;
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
