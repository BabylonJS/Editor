import { AbstractEngine, AbstractMesh, Buffer, Effect, Engine, Light, Nullable, ShadowGenerator, UniformBuffer, VertexBuffer } from "babylonjs";

import { boundsStride, IShadowGroup, IShadowPart, IShadowSettings, ShadowCasters } from "./casters";

/**
 * Defines the buffers used to draw the casters of a group.
 */
interface IGroupBinding {
	firstSlot: number;
	/**
	 * Defines the version of the buffers of the group. @see IShadowGroup.buffersVersion
	 */
	version: number;
	vertexBuffers: Record<string, VertexBuffer>;
	vertexArrays: Record<string, WebGLVertexArrayObject>;
}

/**
 * Defines what is drawn at once in a shadow map: a cascade or, for the lights that don't have any, the whole shadow map or a face of the cube.
 *
 * It knows which casters it contains and what they were the last time it was drawn: as long as nothing changes, it is still in the shadow map and there is nothing
 * to do. Otherwise, the casters are drawn using the shaders of the engine, exactly as the engine does it. The difference is that nothing has to be prepared each time:
 * the world matrices are only sent to the GPU when they change.
 */
export class ShadowLayer {
	/**
	 * Defines the casters of the layer that must be drawn by the engine.
	 */
	public readonly engineCasters: AbstractMesh[] = [];

	private _engine: AbstractEngine;

	/**
	 * Defines what the layer contains: for each slot, the caster it was given to and the version of its world matrix. The slots of a group follow each other: the
	 * number of the ones that are used is saved for each group, with the version of the group.
	 */
	private _slotCasters: Int32Array = new Int32Array(0);
	private _slotVersions: Float64Array = new Float64Array(0);
	private _counts: Int32Array = new Int32Array(0);
	private _previousCounts: Int32Array = new Int32Array(0);
	private _groupVersions: Float64Array = new Float64Array(0);

	/**
	 * Defines the world matrix of each slot then the range of the slots that are not up to date on the GPU.
	 */
	private _matrices: Float32Array = new Float32Array(0);
	private _buffer: Nullable<Buffer> = null;
	private _firstOutdatedSlot: number = Infinity;
	private _lastOutdatedSlot: number = -1;

	private _bindings: Map<IShadowGroup, IGroupBinding> = new Map();

	private _viewProjection: Float64Array = new Float64Array(16);
	private _castersVersion: number = -1;
	private _layoutVersion: number = -1;

	private _isOutdated: boolean = true;
	private _isVolatile: boolean = false;

	public constructor(engine: AbstractEngine) {
		this._engine = engine;
	}

	/**
	 * Defines whether what is in the shadow map is not what must be drawn anymore.
	 */
	public get mustBeDrawn(): boolean {
		return this._isOutdated || this._isVolatile;
	}

	/**
	 * Considers that what is in the shadow map is lost.
	 */
	public invalidate(): void {
		this._isOutdated = true;
	}

	/**
	 * Finds the casters that can be seen from the light in the layer. The ones that are too close or too far are kept: what stands between the light and a cascade
	 * also casts shadows in it.
	 * @param casters defines the reference to all the casters.
	 * @param viewProjection defines the values of the matrix used to draw the layer.
	 */
	public update(casters: ShadowCasters, viewProjection: ArrayLike<number>): void {
		let hasMoved = false;
		for (let i = 0; i < 16; ++i) {
			if (this._viewProjection[i] !== viewProjection[i]) {
				this._viewProjection[i] = viewProjection[i];
				hasMoved = true;
			}
		}

		if (hasMoved) {
			this._isOutdated = true;
		} else if (this._castersVersion === casters.version) {
			return;
		}

		this._castersVersion = casters.version;

		if (this._layoutVersion !== casters.layoutVersion) {
			this._layoutVersion = casters.layoutVersion;
			this._resize(casters);
		}

		this._selectCasters(casters);
		this._updateGroups(casters);
	}

	/**
	 * Draws the casters that don't need the engine. The render target must have just been cleared.
	 * @returns whether everything has been drawn: shaders can still be compiling.
	 */
	public draw(casters: ShadowCasters, settings: IShadowSettings): boolean {
		this._uploadMatrices(casters);

		// They don't have the same shaders, which take time to be changed.
		const areInstancesDrawn = this._drawGroups(casters, settings, true);
		const areOthersDrawn = this._drawGroups(casters, settings, false);

		this._engine.unbindInstanceAttributes();

		return areInstancesDrawn && areOthersDrawn;
	}

	private _drawGroups(casters: ShadowCasters, settings: IShadowSettings, areInstanced: boolean): boolean {
		const { generator } = settings;

		let isComplete = true;
		let effect: Nullable<Effect> = null;

		for (const group of casters.groups) {
			if (this._counts[group.index] === 0 || group.isDrawnByEngine || group.isInstanced !== areInstanced) {
				continue;
			}

			for (const part of group.parts) {
				if (!part.isDrawn) {
					continue;
				}

				if (!part.effect) {
					isComplete = false;
					continue;
				}

				if (effect !== part.effect) {
					effect = part.effect;
					this._engine.enableEffect(effect);
					bindSettings(effect, part, group, generator);
				}

				bindMaterial(effect, part, group, generator);
				this._engine.setState(part.isCulled, 0, false, part.isReversed, part.material!.cullBackFaces);

				this._drawPart(casters, group, part);
			}
		}

		return isComplete;
	}

	private _drawPart(casters: ShadowCasters, group: IShadowGroup, part: IShadowPart): void {
		const { mesh } = group;
		const effect = part.effect!;
		const count = this._counts[group.index];
		const indices = mesh.isUnIndexed ? null : undefined;

		if (group.isInstanced) {
			const { vertexBuffers, vertexArrays } = this._getBinding(group);
			mesh.geometry!._bind(effect, indices, vertexBuffers, vertexArrays);
			this._drawTriangles(group, part, count);
			return;
		}

		mesh.geometry!._bind(effect, indices);

		for (let slot = group.firstSlot; slot < group.firstSlot + count; ++slot) {
			bindWorldMatrix(effect, casters.meshes[this._slotCasters[slot]]);
			this._drawTriangles(group, part);
		}
	}

	private _drawTriangles({ mesh }: IShadowGroup, { subMesh }: IShadowPart, instancesCount?: number): void {
		if (mesh.isUnIndexed) {
			this._engine.drawArraysType(0, subMesh.verticesStart, subMesh.verticesCount, instancesCount);
		} else {
			this._engine.drawElementsType(0, subMesh.indexStart, subMesh.indexCount, instancesCount);
		}

		(mesh.getScene() as any)._activeIndices.addCount(subMesh.indexCount * (instancesCount ?? 1), false);
	}

	/**
	 * Must be called once the layer is drawn.
	 * @param isComplete defines whether everything that must be in it has been drawn.
	 */
	public onDrawn(isComplete: boolean): void {
		this._isOutdated = !isComplete;
	}

	/**
	 * Releases what is on the GPU.
	 */
	public dispose(): void {
		this._bindings.forEach((binding) => this._releaseBinding(binding));
		this._bindings.clear();

		this._buffer?.dispose();
		this._buffer = null;

		this._layoutVersion = this._castersVersion = -1;
		this._isOutdated = true;
	}

	/**
	 * Makes room for all the casters, none of them being in the layer.
	 */
	private _resize(casters: ShadowCasters): void {
		const { groups, slotsCount } = casters;

		this._isOutdated = true;
		this._firstOutdatedSlot = Infinity;
		this._lastOutdatedSlot = -1;

		this._slotCasters = new Int32Array(slotsCount).fill(-1);
		this._slotVersions = new Float64Array(slotsCount);
		this._counts = new Int32Array(groups.length);
		this._previousCounts = new Int32Array(groups.length);
		this._groupVersions = new Float64Array(groups.length);

		const known = new Set(groups);
		this._bindings.forEach((binding, group) => {
			if (!known.has(group) || binding.firstSlot !== group.firstSlot) {
				this._releaseBinding(binding);
				this._bindings.delete(group);
			}
		});

		if (this._matrices.length < slotsCount * 16) {
			this._matrices = new Float32Array(Math.ceil(slotsCount * 1.25) * 16);

			// All what is drawn depends on it.
			this._bindings.forEach((binding) => this._releaseBinding(binding));
			this._bindings.clear();

			this._buffer?.dispose();
			this._buffer = null;
		}
	}

	private _selectCasters(casters: ShadowCasters): void {
		const { count, groups, groupIndices, matrixVersions, bounds } = casters;
		const { _viewProjection: m, _slotCasters: slotCasters, _slotVersions: slotVersions } = this;

		const counts = this._previousCounts;
		this._previousCounts = this._counts;
		this._counts = counts;
		counts.fill(0);

		// Point lights and spot lights see further on the sides as they look further.
		const isPerspective = m[3] !== 0 || m[7] !== 0 || m[11] !== 0;

		const [x0, x1, x2, x3] = [m[0], m[4], m[8], m[12]];
		const [y0, y1, y2, y3] = [m[1], m[5], m[9], m[13]];
		const [absX0, absX1, absX2] = [Math.abs(x0), Math.abs(x1), Math.abs(x2)];
		const [absY0, absY1, absY2] = [Math.abs(y0), Math.abs(y1), Math.abs(y2)];

		for (let i = 0, b = 0; i < count; ++i, b += boundsStride) {
			const groupIndex = groupIndices[i];
			if (groupIndex === -1) {
				continue;
			}

			if (isPerspective) {
				if (!isInPerspective(m, bounds, b)) {
					continue;
				}
			} else {
				const x = bounds[b];
				const y = bounds[b + 1];
				const z = bounds[b + 2];
				const sizeX = bounds[b + 3];
				const sizeY = bounds[b + 4];
				const sizeZ = bounds[b + 5];

				const left = Math.abs(x * x0 + y * x1 + z * x2 + x3) - (sizeX * absX0 + sizeY * absX1 + sizeZ * absX2);
				const top = Math.abs(x * y0 + y * y1 + z * y2 + y3) - (sizeX * absY0 + sizeY * absY1 + sizeZ * absY2);

				// The layer covers [-1, 1] on both axes. "NaN", coming from infinite sizes, is never greater than 1.
				if (left > 1 || top > 1) {
					continue;
				}
			}

			const slot = groups[groupIndex].firstSlot + counts[groupIndex]++;
			if (slotCasters[slot] !== i || slotVersions[slot] !== matrixVersions[i]) {
				slotCasters[slot] = i;
				slotVersions[slot] = matrixVersions[i];

				this._firstOutdatedSlot = Math.min(this._firstOutdatedSlot, slot);
				this._lastOutdatedSlot = Math.max(this._lastOutdatedSlot, slot);
				this._isOutdated = true;
			}
		}
	}

	private _updateGroups(casters: ShadowCasters): void {
		const { groups, meshes } = casters;

		this._isVolatile = false;
		this.engineCasters.length = 0;

		for (let i = 0; i < groups.length; ++i) {
			const group = groups[i];
			const count = this._counts[i];

			if (count !== this._previousCounts[i]) {
				this._isOutdated = true;
			}

			if (count === 0) {
				continue;
			}

			if (this._groupVersions[i] !== group.version) {
				this._groupVersions[i] = group.version;
				this._isOutdated = true;
			}

			if (group.isVolatile) {
				this._isVolatile = true;
			}

			if (group.isDrawnByEngine) {
				for (let slot = group.firstSlot; slot < group.firstSlot + count; ++slot) {
					this.engineCasters.push(meshes[this._slotCasters[slot]]);
				}
			}
		}
	}

	private _uploadMatrices(casters: ShadowCasters): void {
		const { _matrices: matrices, _slotCasters: slotCasters } = this;

		// Slots after the ones that are used can contain casters that are not in the list anymore.
		for (let slot = this._firstOutdatedSlot; slot <= this._lastOutdatedSlot; ++slot) {
			const caster = slotCasters[slot];
			if (caster !== -1) {
				const offset = slot * 16;
				const casterOffset = caster * 16;

				for (let i = 0; i < 16; ++i) {
					matrices[offset + i] = casters.matrices[casterOffset + i];
				}
			}
		}

		if (!this._buffer) {
			this._buffer = new Buffer(this._engine, matrices, true, 16, false, true);
		} else if (this._lastOutdatedSlot >= this._firstOutdatedSlot) {
			const outdated = matrices.subarray(this._firstOutdatedSlot * 16, (this._lastOutdatedSlot + 1) * 16);
			this._engine.updateDynamicVertexBuffer(this._buffer.getBuffer()!, outdated, this._firstOutdatedSlot * 16 * Float32Array.BYTES_PER_ELEMENT);
		}

		this._firstOutdatedSlot = Infinity;
		this._lastOutdatedSlot = -1;
	}

	private _getBinding(group: IShadowGroup): IGroupBinding {
		let binding = this._bindings.get(group);

		if (binding && binding.version !== group.buffersVersion) {
			this._releaseBinding(binding);
			binding = undefined;
		}

		if (!binding) {
			const vertexBuffers: Record<string, VertexBuffer> = {};
			for (let i = 0; i < 4; ++i) {
				const kind = `world${i}`;
				vertexBuffers[kind] = this._buffer!.createVertexBuffer(kind, group.firstSlot * 16 + i * 4, 4);
			}

			binding = { firstSlot: group.firstSlot, version: group.buffersVersion, vertexBuffers, vertexArrays: {} };
			this._bindings.set(group, binding);
		}

		return binding;
	}

	private _releaseBinding(binding: IGroupBinding): void {
		Object.values(binding.vertexArrays).forEach((vertexArray) => (this._engine as Engine).releaseVertexArrayObject(vertexArray));
		binding.vertexArrays = {};
	}
}

/**
 * Returns whether a box can be visible through the given perspective: it must not be entirely out of one of the sides or too far.
 * @param m defines the values of the matrix of the perspective.
 * @param bounds defines the bounds of all the casters. @see ShadowCasters.bounds
 * @param offset defines where the ones of the box start.
 */
function isInPerspective(m: ArrayLike<number>, bounds: ArrayLike<number>, offset: number): boolean {
	const x = bounds[offset];
	const y = bounds[offset + 1];
	const z = bounds[offset + 2];
	const sizeX = bounds[offset + 3];
	const sizeY = bounds[offset + 4];
	const sizeZ = bounds[offset + 5];

	for (let axis = 0; axis < 3; ++axis) {
		for (let side = -1; side <= 1; side += 2) {
			// Nothing is said of what is too close to the light, which is not the same for all the engines.
			if (axis === 2 && side === -1) {
				continue;
			}

			// Positive when inside: w - x, w + x, w - y, w + y, w - z.
			const a = m[3] - side * m[axis];
			const b = m[7] - side * m[4 + axis];
			const c = m[11] - side * m[8 + axis];
			const d = m[15] - side * m[12 + axis];

			if (x * a + y * b + z * c + d + sizeX * Math.abs(a) + sizeY * Math.abs(b) + sizeZ * Math.abs(c) < 0) {
				return false;
			}
		}
	}

	return true;
}

/**
 * Gives to a shader, which has just been enabled, all that doesn't depend on the casters.
 */
function bindSettings(effect: Effect, part: IShadowPart, group: IShadowGroup, generator: ShadowGenerator): void {
	const internals = generator as any;
	const light = generator.getLight();
	const scene = light.getScene();
	const camera = internals._getCamera();

	effect.setFloat3("biasAndScaleSM", generator.bias, generator.normalBias, generator.depthScale);
	effect.setVector3("lightDataSM", light.getTypeID() === Light.LIGHTTYPEID_DIRECTIONALLIGHT ? internals._cachedDirection : internals._cachedPosition);
	effect.setFloat2("depthValuesSM", light.getDepthMinZ(camera), light.getDepthMinZ(camera) + light.getDepthMaxZ(camera));

	if (!internals._useUBO) {
		internals._bindCustomEffectForRenderSubMeshForShadowMap(part.subMesh, effect, group.mesh);
	}

	const sceneBuffer: UniformBuffer = scene.getSceneUniformBuffer();
	sceneBuffer.bindToEffect(effect, "Scene");
	sceneBuffer.bindUniformBuffer();

	bindWorldMatrix(effect, group.mesh);
}

function bindMaterial(effect: Effect, part: IShadowPart, group: IShadowGroup, generator: ShadowGenerator): void {
	const { material, opacityTexture, isTransparent } = part;

	if (isTransparent && generator.enableSoftTransparentShadow) {
		effect.setFloat2("softTransparentShadowSM", group.mesh.visibility * material!.alpha, opacityTexture?.getAlphaFromRGB ? 1 : 0);
	}

	if (opacityTexture) {
		effect.setTexture("diffuseSampler", opacityTexture);
		effect.setMatrix("diffuseMatrix", opacityTexture.getTextureMatrix()!);
	}
}

function bindWorldMatrix(effect: Effect, mesh: AbstractMesh): void {
	mesh.getMeshUniformBuffer().bindToEffect(effect, "Mesh");
	mesh.transferToEffect(mesh.getWorldMatrix());
}
