import { ICinematicScriptClip, ICinematicTrack } from "babylonjs-editor-tools";

import { CinematicEditor } from "../../editor";

export interface ICinematicEditorScriptClipKeyProps {
	cinematicEditor: CinematicEditor;
	scale: number;
	move: boolean;
	track: ICinematicTrack;
	cinematicKey: ICinematicScriptClip;
}

/**
 * Returns the row of the given clip among the clips of its track, and the number of rows: clips that overlap in time,
 * like two waves of a horde, are drawn one above the other.
 */
export function getCinematicScriptClipLane(track: ICinematicTrack, clip: ICinematicScriptClip): { lane: number; lanesCount: number } {
	const clips = [...(track.scriptClips ?? [])].sort((a, b) => a.frame - b.frame);
	const lanesEnd: number[] = [];

	let lane = 0;

	clips.forEach((c) => {
		let index = lanesEnd.findIndex((end) => end <= c.frame);
		if (index === -1) {
			index = lanesEnd.length;
			lanesEnd.push(0);
		}

		lanesEnd[index] = c.frame + c.duration;

		if (c === clip) {
			lane = index;
		}
	});

	return { lane, lanesCount: Math.max(1, lanesEnd.length) };
}

export function CinematicEditorScriptClipKey(props: ICinematicEditorScriptClipKeyProps) {
	const { lane, lanesCount } = getCinematicScriptClipLane(props.track, props.cinematicKey);

	const height = lanesCount === 1 ? 24 : Math.max(8, Math.floor(30 / lanesCount) - 2);
	const offset = (lane - (lanesCount - 1) * 0.5) * (height + 2);

	return (
		<div
			style={{
				width: `${Math.max(props.cinematicKey.duration * props.scale, 8)}px`,
				height: `${height}px`,
				transform: `translateY(${offset}px)`,
			}}
			className={`
				flex items-center px-2 rounded-md overflow-hidden
				bg-gradient-to-r from-blue-600/80 to-blue-400/60 ring-1 ring-blue-300/60
				${lanesCount > 2 ? "text-[9px]" : "text-[11px]"} font-semibold text-white whitespace-nowrap
				${props.move ? "" : "cursor-pointer"}
			`}
		>
			{props.cinematicKey.name}
		</div>
	);
}
