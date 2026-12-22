import { useEffect } from "react";

import { SiTypescript } from "react-icons/si";

import { ICinematicTrack } from "babylonjs-editor-tools";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../ui/shadcn/ui/select";

import { registerUndoRedo } from "../../../../tools/undoredo";

import { CinematicEditor } from "../editor";

import { getCinematicScriptName, getCinematicScriptTargets, loadCinematicScriptClipDefinition } from "../tools/script";

import { CinematicEditorRemoveTrackButton } from "./remove";

export interface ICinematicEditorScriptTrackProps {
	track: ICinematicTrack;
	cinematicEditor: CinematicEditor;
}

export function CinematicEditorScriptTrack(props: ICinematicEditorScriptTrackProps) {
	const scene = props.cinematicEditor.editor.layout.preview.scene;
	const targets = getCinematicScriptTargets(scene);

	useEffect(() => {
		// What the clips of the script are, read before a clip is added or edited.
		if (props.track.script) {
			loadCinematicScriptClipDefinition(props.track.script).catch((e) => {
				props.cinematicEditor.editor.layout.console.error(`Failed to read the clips of the script "${props.track.script}": ${e.message}`);
			});
		}
	}, [props.track.script]);

	function getTargetValue(nodeId: string, scriptKey: string) {
		return `${nodeId}|${scriptKey}`;
	}

	function handleTargetChanged(value: string) {
		const target = targets.find((t) => getTargetValue(t.node.id, t.scriptKey) === value);
		if (!target) {
			return;
		}

		const oldNode = props.track.node;
		const oldScript = props.track.script;

		registerUndoRedo({
			executeRedo: true,
			undo: () => {
				props.track.node = oldNode;
				props.track.script = oldScript;
			},
			redo: () => {
				props.track.node = target.node;
				props.track.script = target.scriptKey;
			},
		});

		props.cinematicEditor.forceUpdate();
		props.cinematicEditor.updateTracksAtCurrentTime();
	}

	return (
		<div className="flex gap-2 items-center w-full h-full">
			<div className="flex justify-center items-center w-8 h-8 rounded-md">
				<SiTypescript className="w-4 h-4 fill-blue-500" />
			</div>

			<div className="flex-1 min-w-0">
				<Select
					value={props.track.node && props.track.script ? getTargetValue(props.track.node.id, props.track.script) : undefined}
					onValueChange={(v) => handleTargetChanged(v)}
				>
					<SelectTrigger
						className={`
							border-accent/70 w-full h-8 bg-accent/35
							[&>span]:text-center [&>span]:w-full [&>span]:text-xs [&>svg]:invisible [&>svg]:hover:visible
							${props.cinematicEditor.state.selectedTrack !== props.track ? "pointer-events-none" : ""}
						`}
					>
						<SelectValue placeholder="Script...">
							{props.track.node && props.track.script ? `${props.track.node.name} · ${getCinematicScriptName(props.track)}` : undefined}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{targets.map((target) => (
							<SelectItem key={getTargetValue(target.node.id, target.scriptKey)} value={getTargetValue(target.node.id, target.scriptKey)}>
								{target.node.name} · {target.scriptKey}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<CinematicEditorRemoveTrackButton {...props} />
		</div>
	);
}
