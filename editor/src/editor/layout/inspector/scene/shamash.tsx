import { useEffect, useState } from "react";

import { Divider } from "@blueprintjs/core";

import { maxShamashResolution, minShamashResolution, ShamashFilteringQuality } from "babylonjs-editor-tools";

import { getPowerOfTwoSizesUntil } from "../../../../tools/maths/scalar";
import { ShamashContainer } from "../../../../tools/light/shamash";

import { EditorInspectorListField } from "../fields/list";
import { EditorInspectorNumberField } from "../fields/number";
import { EditorInspectorSwitchField } from "../fields/switch";
import { EditorInspectorSectionField } from "../fields/section";

export interface IEditorShamashInspectorProps {
	container: ShamashContainer;
}

const resolutions = getPowerOfTwoSizesUntil(maxShamashResolution, minShamashResolution).map((size) => ({ text: `${size}px`, value: size }));

const filteringQualities = [
	{ text: "Low", value: ShamashFilteringQuality.Low },
	{ text: "Medium", value: ShamashFilteringQuality.Medium },
	{ text: "High", value: ShamashFilteringQuality.High },
];

/**
 * Draws the "Shamash" section of the inspector of the scene: what is shared by the shadows of all the lights of the clustered light
 * container. Wether or not a light generates shadows is configured in its own inspector: @see EditorLightClusterInspector
 */
export function EditorShamashInspector(props: IEditorShamashInspectorProps) {
	const [, setRefreshId] = useState(0);
	const refresh = () => setRefreshId((id) => id + 1);

	const configuration = props.container.shadowsConfiguration;

	return (
		<EditorInspectorSectionField
			title="Shamash"
			tooltip={`Shadows of the lights that are in the clustered light container and that have "Generates Shadows" enabled in their inspector.`}
		>
			<EditorInspectorSwitchField object={configuration} property="enabled" label="Enabled" onChange={refresh} />

			{configuration.enabled && (
				<>
					<ShamashStatistics container={props.container} />

					<EditorInspectorListField object={configuration} property="resolution" label="Resolution" items={resolutions} />
					<EditorInspectorListField object={configuration} property="filteringQuality" label="Filtering Quality" items={filteringQualities} />

					<EditorInspectorNumberField object={configuration} property="softness" label="Softness" min={0} max={8} step={0.1} />
					<EditorInspectorNumberField object={configuration} property="darkness" label="Darkness" min={0} max={1} step={0.01} />

					<Divider />

					{/* <EditorInspectorNumberField
						object={configuration}
						property="normalBias"
						label="Normal Bias"
						min={0}
						max={10}
						step={0.1}
						tooltip="Raise it if the lit surfaces show stripes. Lower it if the shadows are detached from what casts them."
					/>
					<EditorInspectorNumberField object={configuration} property="depthBias" label="Depth Bias" min={0} max={0.1} step={0.0001} />
					<EditorInspectorNumberField
						object={configuration}
						property="nearDistance"
						label="Near Distance"
						min={0.1}
						step={1}
						tooltip="The distance to the lights under which nothing casts shadows."
					/>
					<EditorInspectorNumberField
						object={configuration}
						property="lightBodyRadius"
						label="Body Radius"
						min={0}
						step={1}
						tooltip="The meshes smaller than this that contain a light, or touch it, cast no shadow for this light: its bulb, its lampshade, etc. 0 disables it."
					/>
					<EditorInspectorNumberField
						object={configuration}
						property="maxDistance"
						label="Max Distance"
						min={0}
						step={1}
						tooltip="The distance to the lights over which nothing casts shadows. 0 uses the range of each light."
					/> */}

					{/* <Divider /> */}

					<EditorInspectorSwitchField object={configuration} property="volumetricShadows" label="Occlude Volumetric Lighting" />

					<EditorInspectorSwitchField object={configuration} property="movingShadows" label="Moving Shadows" onChange={refresh} />
					{configuration.movingShadows && <EditorInspectorNumberField object={configuration} property="movingShadowsDistance" label="Moving Distance" min={0} step={1} />}

					<Divider />

					<EditorInspectorNumberField object={configuration} property="maxUpdatesPerFrame" label="Max Updates" min={1} max={4096} step={1} />
					<EditorInspectorNumberField object={configuration} property="memoryLimit" label="Max Memory" min={16} max={4096} step={8} />
				</>
			)}
		</EditorInspectorSectionField>
	);
}

function ShamashStatistics(props: IEditorShamashInspectorProps) {
	const [text, setText] = useState(getStatisticsText(props.container));

	useEffect(() => {
		const intervalId = setInterval(() => setText(getStatisticsText(props.container)), 500);
		return () => clearInterval(intervalId);
	}, [props.container]);

	return <div className="px-2 text-muted-foreground">{text}</div>;
}

function getStatisticsText(container: ShamashContainer): string {
	const statistics = container.shadows?.statistics;
	if (!statistics?.lights) {
		return "No light generates shadows.";
	}

	const { lights, refusedLights, memorySize } = statistics;

	const count = `${lights} light${lights > 1 ? "s" : ""}`;
	const memory = `${Math.round(memorySize / 1024 / 1024)} MB`;

	return refusedLights ? `${count}, ${memory}: no room for ${refusedLights} of them.` : `${count}, ${memory}`;
}
