import { AbstractMesh, Buffer, DataBuffer, Mesh, Nullable, Scene, SubMesh } from "babylonjs";

/**
 * Defines the number of times the same matrices must be sent before being considered as known: they are sent with the ones of the previous frame, which are only the
 * same the second time.
 */
const minWritesCount = 2;

/**
 * Defines where the engine saves the world matrices of a mesh and its instances to draw them at once. There is one per render pass, or a single one on WebGL.
 */
interface IInstancesStorage {
	instancesBuffer?: Nullable<Buffer>;
	instancesPreviousBuffer?: Nullable<Buffer>;
	instancesBufferSize: number;
}

interface IInstancesBatch {
	parent: IInstancesStorage;
	renderSelf: boolean[];
	visibleInstances: Record<number, Nullable<AbstractMesh[]> | undefined>;
}

/**
 * Defines what is needed from the meshes and is private in the engine.
 */
interface IMeshInternals {
	_scene: Scene;
	_instanceDataStorage: { isFrozen: boolean; manualUpdate: boolean; forceMatrixUpdates: boolean };
	_updateInstancedBuffers(subMesh: SubMesh, batch: IInstancesBatch, bufferSize: number, ...args: unknown[]): void;
}

/**
 * Defines the matrices that are in the buffers of a storage.
 */
interface IWrittenMatrices {
	/**
	 * Defines the buffers themselves: when the context is lost, the engine creates new ones, which are empty.
	 */
	buffer: Nullable<DataBuffer>;
	previousBuffer: Nullable<DataBuffer>;
	/**
	 * Defines the meshes, starting with the source when it is drawn, then the flags of their matrices, which change each time they are computed.
	 */
	meshes: AbstractMesh[];
	flags: number[];
	/**
	 * Defines the number of times they have been written in a row.
	 */
	writesCount: number;
}

const scenes = new WeakSet<Scene>();
const writtenMatrices = new WeakMap<IInstancesStorage, IWrittenMatrices>();

/**
 * Saves the matrices that are about to be used. Returns whether they are the ones that are already in the buffers.
 */
function updateWrittenMatrices(source: Mesh, storage: IInstancesStorage, isSourceDrawn: boolean, instances: Nullable<AbstractMesh[]>): boolean {
	let written = writtenMatrices.get(storage);
	if (!written) {
		written = { buffer: null, previousBuffer: null, meshes: [], flags: [], writesCount: 0 };
		writtenMatrices.set(storage, written);
	}

	const { meshes, flags } = written;
	const buffer = storage.instancesBuffer?.getBuffer() ?? null;
	const previousBuffer = storage.instancesPreviousBuffer?.getBuffer() ?? null;

	let isSame = buffer !== null && written.buffer === buffer && written.previousBuffer === previousBuffer;
	written.buffer = buffer;
	written.previousBuffer = previousBuffer;

	const first = isSourceDrawn ? 1 : 0;
	const count = first + (instances?.length ?? 0);

	if (meshes.length !== count) {
		meshes.length = flags.length = count;
		isSame = false;
	}

	for (let i = 0; i < count; ++i) {
		const mesh = i < first ? source : instances![i - first];
		const flag = mesh.getWorldMatrix().updateFlag;

		if (meshes[i] !== mesh || flags[i] !== flag) {
			meshes[i] = mesh;
			flags[i] = flag;
			isSame = false;
		}
	}

	written.writesCount = isSame ? written.writesCount + 1 : 0;

	return written.writesCount >= minWritesCount;
}

let isEngineExtended = false;

function extendEngine(): void {
	if (isEngineExtended) {
		return;
	}

	isEngineExtended = true;

	const prototype = Mesh.prototype as unknown as IMeshInternals;
	const updateInstancedBuffers = prototype._updateInstancedBuffers;

	prototype._updateInstancedBuffers = function (this: Mesh & IMeshInternals, subMesh, batch, bufferSize, ...args): void {
		const { _instanceDataStorage: instanceData, _scene: scene } = this;
		const { isFrozen, manualUpdate, forceMatrixUpdates } = instanceData;

		// The instances of the transparent meshes can be sorted just before being drawn.
		if (!scenes.has(scene) || isFrozen || manualUpdate || forceMatrixUpdates || scene.floatingOriginMode || Mesh.INSTANCEDMESH_SORT_TRANSPARENT) {
			writtenMatrices.delete(batch.parent);
			updateInstancedBuffers.call(this, subMesh, batch, bufferSize, ...args);
			return;
		}

		const id = subMesh._id;
		const areWritten = updateWrittenMatrices(this, batch.parent, batch.renderSelf[id], batch.visibleInstances[id] ?? null);

		// Same as what the engine does for the active meshes that are frozen: it draws using what is in the buffers, when they have the right size.
		instanceData.isFrozen = areWritten && bufferSize === batch.parent.instancesBufferSize;
		try {
			updateInstancedBuffers.call(this, subMesh, batch, bufferSize, ...args);
		} finally {
			instanceData.isFrozen = false;
		}
	};
}

/**
 * Stops sending to the GPU the world matrices of the instances of the given scene when they are already there. What is on screen doesn't change.
 *
 * To draw a mesh with its instances, Babylon.js gathers all their world matrices in a buffer. It does it each time the mesh is drawn, for each of its materials and in
 * each of the textures needed by the effects (glow, depth, etc.), even if nothing has moved.
 * @param scene defines the reference to the scene containing the instances.
 */
export function enableInstancesOptimization(scene: Scene): void {
	extendEngine();
	scenes.add(scene);
}
