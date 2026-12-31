import { Light } from "babylonjs";
import { maxShamashResolution, minShamashResolution } from "babylonjs-editor-tools";

import { getPowerOfTwoSizesUntil } from "../../../../../tools/maths/scalar";
import { getShamashLightConfigurationProxy } from "../../../../../tools/light/shamash";

import { EditorInspectorListField } from "../../fields/list";
import { EditorInspectorNumberField } from "../../fields/number";
import { EditorInspectorSectionField } from "../../fields/section";

export interface IEditorLightShamashInspectorProps {
	light: Light;
}

const resolutions = [{ text: "Default", value: 0 }, ...getPowerOfTwoSizesUntil(maxShamashResolution, minShamashResolution).map((size) => ({ text: `${size}px`, value: size }))];

/**
 * Draws the "Shadows" section of the inspector of a light that is in the clustered light container and that generates shadows.
 * What is not configured here is shared by all the lights of the container: @see EditorShamashInspector
 */
export function EditorLightShamashInspector(props: IEditorLightShamashInspectorProps) {
	const configuration = getShamashLightConfigurationProxy(props.light);

	if (!configuration.generateShadows) {
		return null;
	}

	return (
		<EditorInspectorSectionField title="Shadows">
			<EditorInspectorListField object={configuration} property="resolution" label="Resolution" items={resolutions} />
			<EditorInspectorNumberField object={configuration} property="softness" label="Softness" min={0} max={8} step={0.1} />
			<EditorInspectorNumberField object={configuration} property="darkness" label="Darkness" min={0} max={1} step={0.01} />
			<EditorInspectorNumberField object={configuration} property="nearDistance" label="Near Distance" min={0} step={1} />
		</EditorInspectorSectionField>
	);
}
