import { useEffect, useState } from "react";

import { Color3, Vector3 } from "babylonjs";
import { ICinematicScriptClip, ICinematicScriptClipDefinition, ICinematicScriptClipParameter, ICinematicTrack } from "babylonjs-editor-tools";

import { registerUndoRedo } from "../../../../tools/undoredo";

import { CinematicEditor } from "../editor";

import { getCachedCinematicScriptClipDefinition, getCinematicScriptName, loadCinematicScriptClipDefinition } from "../tools/script";

import { EditorInspectorListField } from "../../inspector/fields/list";
import { EditorInspectorColorField } from "../../inspector/fields/color";
import { EditorInspectorSwitchField } from "../../inspector/fields/switch";
import { EditorInspectorNumberField } from "../../inspector/fields/number";
import { EditorInspectorVectorField } from "../../inspector/fields/vector";
import { EditorInspectorStringField } from "../../inspector/fields/string";
import { EditorInspectorSectionField } from "../../inspector/fields/section";
import { EditorInspectorSceneEntityField } from "../../inspector/fields/entity";

export interface ICinematicEditorScriptClipInspectorProps {
	cinematicEditor: CinematicEditor;
	cinematicKey: ICinematicScriptClip;
	track: ICinematicTrack;
}

export function CinematicEditorScriptClipInspector(props: ICinematicEditorScriptClipInspectorProps) {
	const [definition, setDefinition] = useState<ICinematicScriptClipDefinition | null>(props.track.script ? getCachedCinematicScriptClipDefinition(props.track.script) : null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!props.track.script) {
			return;
		}

		loadCinematicScriptClipDefinition(props.track.script)
			.then((definition) => setDefinition(definition))
			.catch((e) => setError(e.message));
	}, [props.track.script]);

	const clip = props.cinematicKey;
	clip.data ??= {};

	function update() {
		props.cinematicEditor.updateTracksAtCurrentTime();
	}

	function setDataValue(key: string, value: any) {
		const oldValue = clip.data![key];

		registerUndoRedo({
			executeRedo: true,
			undo: () => (clip.data![key] = oldValue),
			redo: () => (clip.data![key] = value),
			action: () => update(),
		});
	}

	function getParameterInspector(key: string, parameter: ICinematicScriptClipParameter) {
		const label = parameter.label ?? key;

		// A parameter declared after the clip was made has its default value.
		if (clip.data![key] === undefined) {
			clip.data![key] = parameter.value ?? (parameter.type === "list" ? (parameter.items?.[0] ?? null) : null);
		}

		switch (parameter.type) {
			case "number":
				return (
					<EditorInspectorNumberField
						key={key}
						object={clip.data}
						property={key}
						label={label}
						tooltip={parameter.description}
						min={parameter.min}
						max={parameter.max}
						step={parameter.step}
						onChange={() => update()}
					/>
				);

			case "boolean":
				return <EditorInspectorSwitchField key={key} object={clip.data} property={key} label={label} tooltip={parameter.description} onChange={() => update()} />;

			case "string":
				return <EditorInspectorStringField key={key} object={clip.data} property={key} label={label} tooltip={parameter.description} onChange={() => update()} />;

			case "list":
				return (
					<EditorInspectorListField
						key={key}
						object={clip.data}
						property={key}
						label={label}
						tooltip={parameter.description}
						items={(parameter.items ?? []).map((item) => ({ text: item, value: item }))}
						onChange={() => update()}
					/>
				);

			case "entity":
				return (
					<EditorInspectorSceneEntityField
						noUndoRedo
						key={key}
						type="node"
						object={{ value: clip.data![key] }}
						property="value"
						label={label}
						tooltip={parameter.description}
						scene={props.cinematicEditor.editor.layout.preview.scene}
						onChange={(node) => setDataValue(key, node?.id ?? null)}
					/>
				);

			case "vector3":
				const vector = { value: Vector3.FromArray(clip.data![key] ?? [0, 0, 0]) };
				return (
					<EditorInspectorVectorField
						noUndoRedo
						key={key}
						object={vector}
						property="value"
						label={label}
						tooltip={parameter.description}
						onChange={() => {
							clip.data![key] = vector.value.asArray();
							update();
						}}
					/>
				);

			case "color3":
				const color = { value: Color3.FromArray(clip.data![key] ?? [1, 1, 1]) };
				return (
					<EditorInspectorColorField
						noUndoRedo
						key={key}
						object={color}
						property="value"
						label={label}
						tooltip={parameter.description}
						onChange={() => {
							clip.data![key] = color.value.asArray();
							update();
						}}
					/>
				);

			default:
				return null;
		}
	}

	return (
		<>
			<EditorInspectorSectionField title={`Script Clip · ${getCinematicScriptName(props.track) || "No script"}`}>
				<EditorInspectorStringField object={clip} property="name" label="Name" onChange={() => props.cinematicEditor.timelines.forceUpdate()} />

				<EditorInspectorNumberField
					object={clip}
					property="frame"
					label="Frame"
					min={0}
					step={1}
					onChange={() => {
						props.cinematicEditor.timelines.sortAnimationsKeys();
						props.cinematicEditor.timelines.forceUpdate();
						update();
					}}
				/>

				<EditorInspectorNumberField
					object={clip}
					property="duration"
					label="Duration"
					min={1}
					step={1}
					onChange={() => {
						props.cinematicEditor.timelines.forceUpdate();
						update();
					}}
				/>
			</EditorInspectorSectionField>

			<EditorInspectorSectionField title="Parameters">
				{error && <div className="px-2 text-sm text-red-400">Failed to read the clips of the script: {error}</div>}

				{!error && !definition?.parameters && (
					<div className="px-2 text-sm text-muted-foreground">
						The script declares no parameter: add a static &quot;cinematicClip&quot; to its class (see ICinematicScriptClipDefinition).
					</div>
				)}

				{Object.entries(definition?.parameters ?? {}).map(([key, parameter]) => getParameterInspector(key, parameter))}
			</EditorInspectorSectionField>
		</>
	);
}
