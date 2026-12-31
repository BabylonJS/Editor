import { Skeleton } from "@babylonjs/core/Bones/skeleton";
import { TmpVectors } from "@babylonjs/core/Maths/math.vector";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";

/**
 * Defines the number of changes of a pose between two checks of the bind pose of its skeleton, which almost never changes.
 */
const bindPoseChecksInterval = 64;

/**
 * Defines how a skeleton is posed. The meshes that share a skeleton, as those of a character often do, share its pose.
 */
export interface IShamashPose {
	/**
	 * Defines the number of times the pose has changed.
	 */
	version: number;

	/**
	 * Defines the sphere that surrounds the bones, relative to the mesh.
	 */
	x: number;
	y: number;
	z: number;
	radius: number;
}

interface IShamashPoseState extends IShamashPose {
	lastFrame: number;
	/**
	 * Defines the last matrices of the skeleton, to know when it moves.
	 */
	matrices: Float32Array;
	/**
	 * Defines, for each bone that moves vertices, where its matrix starts in the matrices of the skeleton, then its position in the bind pose.
	 */
	bones: Float64Array;
	/**
	 * Defines what tells that the bind pose has changed.
	 */
	bindPoseFlag: number;
}

/**
 * Follows the skeletons of the meshes that cast shadows.
 */
export class ShamashPoses {
	private _poses: WeakMap<Skeleton | AbstractMesh, IShamashPoseState> = new WeakMap();

	/**
	 * Brings the pose of a mesh up to date.
	 * @param mesh defines the reference to the mesh that has the skeleton.
	 * @param skeleton defines the reference to its skeleton.
	 * @param frame defines the index of the frame. The pose is only computed once per frame.
	 * @param firstRenderId defines the render id of the scene at the beginning of the frame.
	 * @returns the pose, or null in case the skeleton has no bone.
	 */
	public update(mesh: AbstractMesh, skeleton: Skeleton, frame: number, firstRenderId: number): IShamashPose | null {
		if (!skeleton.bones.length) {
			return null;
		}

		// The matrices are then relative to the mesh, each of them has its own.
		const key = skeleton.needInitialSkinMatrix ? mesh : skeleton;

		let pose = this._poses.get(key);
		if (!pose) {
			pose = { version: 0, x: 0, y: 0, z: 0, radius: 0, lastFrame: -1, matrices: new Float32Array(0), bones: new Float64Array(0), bindPoseFlag: -1 };
			this._poses.set(key, pose);
		} else if (pose.lastFrame === frame) {
			return pose;
		}

		pose.lastFrame = frame;

		// The skeletons are prepared by the scene only for the meshes the camera sees. Asked again, those would be computed twice per frame.
		if (!((skeleton as unknown as { _currentRenderId: number })._currentRenderId > firstRenderId)) {
			skeleton.prepare();
		}

		const matrices = skeleton.getTransformMatrices(mesh) as Float32Array;
		if (pose.matrices.length === matrices.length) {
			if (!copyIfDifferent(matrices, pose.matrices)) {
				return pose;
			}
		} else {
			pose.matrices = matrices.slice();
		}

		if (pose.version % bindPoseChecksInterval === 0) {
			updateBindPose(pose, skeleton);
		}

		++pose.version;
		updateSphere(pose, skeleton);

		return pose;
	}
}

/**
 * Copies the given values, and returns wether or not at least one of them was different.
 * @param source defines the reference to the values to copy.
 * @param target defines the reference to the array to copy the values in, of the same length.
 */
export function copyIfDifferent(source: Float32Array, target: Float32Array): boolean {
	for (let i = 0, length = source.length; i < length; ++i) {
		if (source[i] !== target[i]) {
			target.set(source);
			return true;
		}
	}

	return false;
}

/**
 * Finds where the bones are in the bind pose, which is what the matrices of the skeleton take to where they are now.
 */
function updateBindPose(pose: IShamashPoseState, skeleton: Skeleton): void {
	// Each modification of a matrix gives it a number that is greater than the ones given before.
	let bindPoseFlag = skeleton.bones.length;
	for (const bone of skeleton.bones) {
		bindPoseFlag = Math.max(bindPoseFlag, bone.getAbsoluteInverseBindMatrix().updateFlag);
	}

	if (pose.bindPoseFlag === bindPoseFlag) {
		return;
	}

	const bones: number[] = [];
	const inverse = TmpVectors.Matrix[0];

	skeleton.bones.forEach((bone, index) => {
		// The nodes that are only there to hold others move no vertex: they have no matrix.
		if (bone._index !== -1) {
			bone.getAbsoluteInverseBindMatrix().invertToRef(inverse);
			bones.push((bone._index ?? index) * 16, inverse.m[12], inverse.m[13], inverse.m[14]);
		}
	});

	pose.bones = new Float64Array(bones);
	pose.bindPoseFlag = bindPoseFlag;
}

/**
 * Finds the sphere that surrounds the bones, wherever the animations have taken them: the bounding box of a mesh deformed by a skeleton is
 * the one of its bind pose.
 */
function updateSphere(pose: IShamashPoseState, skeleton: Skeleton): void {
	let { matrices: m, bones } = pose;

	if (skeleton.needInitialSkinMatrix || !bones.length) {
		// What the matrices are relative to is not known: the bones themselves tell where they are.
		m = new Float32Array(skeleton.bones.length * 16);
		bones = new Float64Array(skeleton.bones.length * 4);

		skeleton.bones.forEach((bone, index) => {
			bone.getFinalMatrix().copyToArray(m, index * 16);
			bones[index * 4] = index * 16;
		});
	}

	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let maxZ = -Infinity;

	for (let i = 0, length = bones.length; i < length; i += 4) {
		const at = bones[i];
		const boneX = bones[i + 1];
		const boneY = bones[i + 2];
		const boneZ = bones[i + 3];

		const x = boneX * m[at] + boneY * m[at + 4] + boneZ * m[at + 8] + m[at + 12];
		const y = boneX * m[at + 1] + boneY * m[at + 5] + boneZ * m[at + 9] + m[at + 13];
		const z = boneX * m[at + 2] + boneY * m[at + 6] + boneZ * m[at + 10] + m[at + 14];

		minX = x < minX ? x : minX;
		minY = y < minY ? y : minY;
		minZ = z < minZ ? z : minZ;
		maxX = x > maxX ? x : maxX;
		maxY = y > maxY ? y : maxY;
		maxZ = z > maxZ ? z : maxZ;
	}

	pose.x = (minX + maxX) / 2;
	pose.y = (minY + maxY) / 2;
	pose.z = (minZ + maxZ) / 2;
	pose.radius = Math.sqrt((maxX - minX) ** 2 + (maxY - minY) ** 2 + (maxZ - minZ) ** 2) / 2;
}
