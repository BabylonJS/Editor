import { Component, ReactNode } from "react";

import { Button } from "../../../../ui/shadcn/ui/button";

import { registerUndoRedo } from "../../../../tools/undoredo";
import { ShamashContainer } from "../../../../tools/light/shamash";
import { isClusteredLightContainer } from "../../../../tools/guards/nodes";
import { ClusteredLightGrid, computeClusteredLightGrid, getClusteredLightView } from "../../../../tools/light/clustered-grid";

import { EditorInspectorNumberField } from "../fields/number";
import { EditorInspectorSectionField } from "../fields/section";

import { IEditorInspectorImplementationProps } from "../inspector";

export class EditorClusteredLightContainerInspector extends Component<IEditorInspectorImplementationProps<ShamashContainer>> {
	/**
	 * Returns whether or not the given object is supported by this inspector.
	 * @param object defines the object to check.
	 * @returns true if the object is supported by this inspector.
	 */
	public static IsSupported(object: unknown): boolean {
		return isClusteredLightContainer(object);
	}

	public render(): ReactNode {
		return (
			<EditorInspectorSectionField title="Clustered Light Container">
				<EditorInspectorNumberField label="Horizontal Tiles" object={this.props.object} property="horizontalTiles" min={1} max={128} step={1} />
				<EditorInspectorNumberField label="Vertical Tiles" object={this.props.object} property="verticalTiles" min={1} max={128} step={1} />
				<EditorInspectorNumberField label="Depth Slices" object={this.props.object} property="depthSlices" min={1} max={128} step={1} />
				<EditorInspectorNumberField label="Max Range" object={this.props.object} property="maxRange" min={1} max={30_000} step={1} />

				<EditorInspectorNumberField
					object={this.props.object}
					property="lightCutoff"
					label="Light Cutoff"
					min={0}
					max={0.1}
					step={0.0001}
					tooltip="The light under which a light is considered not to light anything anymore. The lights are then put in the tiles and slices by how far they really light instead of by their range, and nothing is cut at their edges. 0 to disable."
				/>

				<Button variant="secondary" onClick={() => this._handleConfigureAutomatically()}>
					Configure Automatically
				</Button>
			</EditorInspectorSectionField>
		);
	}

	private _handleConfigureAutomatically(): void {
		const container = this.props.object;
		const { horizontalTiles, verticalTiles, depthSlices, lightCutoff } = container;

		const oldGrid: ClusteredLightGrid = { horizontalTiles, verticalTiles, depthSlices, lightCutoff };
		const newGrid = computeClusteredLightGrid(getClusteredLightView(container));

		registerUndoRedo({
			executeRedo: true,
			undo: () => Object.assign(container, oldGrid),
			redo: () => Object.assign(container, newGrid),
		});

		this.props.editor.layout.inspector.forceUpdate();
	}
}
