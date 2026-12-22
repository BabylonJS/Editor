import { Component, ReactNode } from "react";

import { FaMagnifyingGlass } from "react-icons/fa6";

import { Tools } from "babylonjs";
import { ICinematicTrack } from "babylonjs-editor-tools";

import { Input } from "../../../ui/shadcn/ui/input";

import { registerUndoRedo } from "../../../tools/undoredo";
import { getInspectorPropertyValue } from "../../../tools/property";

import { getVLSPostProcess } from "../../rendering/vls";
import { getDefaultRenderingPipeline } from "../../rendering/default-pipeline";

import { CinematicEditor } from "./editor";

import { isTrackInFilter } from "./tools/tracks";

import { CinematicEditorTrackAdd } from "./tracks/add";
import { CinematicEditorSoundTrack } from "./tracks/sound";
import { CinematicEditorEventTrack } from "./tracks/event";
import { CinematicEditorPropertyTrack } from "./tracks/property";
import { CinematicEditorAnimationGroupTrack } from "./tracks/animation-group";
import { CinematicEditorScriptTrack } from "./tracks/script";

export interface ICinematicEditorTracksProps {
	tracksFilter: string;
	cinematicEditor: CinematicEditor;
}

export interface ICinematicEditorTracksState {}

export class CinematicEditorTracks extends Component<ICinematicEditorTracksProps, ICinematicEditorTracksState> {
	public constructor(props: ICinematicEditorTracksProps) {
		super(props);

		this.state = {};
	}

	public render(): ReactNode {
		const tracks = this.props.cinematicEditor.state.sequence?.tracks ?? [];

		return (
			<div
				className={`relative flex flex-col w-96 h-full border-r-2 border-r-border ${this.props.cinematicEditor.state.editType === "keyframes" ? "min-h-fit" : "overflow-y-auto"}`}
			>
				<div className="flex w-full h-10 py-5" />

				{tracks
					.filter((track) => isTrackInFilter(track, this.props.tracksFilter))
					.map((track, index) => {
						return this._getTrack(track, index === 0);
					})}

				<div className="fixed flex justify-between items-center w-96 h-10 bg-background px-2 border-r-2 border-r-border">
					<div className="italic font-thin">
						{tracks.length} track{tracks.length !== 1 ? "s" : ""}
					</div>

					<div className="flex items-center gap-2">
						<div className="relative">
							<Input
								placeholder="Filter..."
								value={this.props.tracksFilter}
								onChange={(e) =>
									this.props.cinematicEditor.setState({
										tracksFilter: e.currentTarget.value,
									})
								}
								className={`
									max-w-52 w-full h-7 !border-none pl-7 bg-primary-foreground
									hover:border-border focus:border-border
									transition-all duration-300 ease-in-out    
								`}
							/>

							<FaMagnifyingGlass className="absolute top-1/2 -translate-y-1/2 left-2 w-4 h-4" />
						</div>

						<CinematicEditorTrackAdd cinematicEditor={this.props.cinematicEditor} />
					</div>
				</div>
			</div>
		);
	}

	public componentDidMount(): void {
		const selectedTrack = this.props.cinematicEditor.state.sequence?.tracks[0] || null;

		if (selectedTrack) {
			this.setState({ selectedTrack });
		}
	}

	private _getTrack(track: ICinematicTrack, borderTop: boolean): ReactNode {
		track._id ??= Tools.RandomId();

		const isSelectedTrack = this.props.cinematicEditor.state.selectedTrack === track;

		return (
			<div
				key={track._id}
				className={`
                    flex items-center w-full h-10 px-2 py-2
                    ${borderTop ? "border-t border-t-border/50" : ""}
                    border-b border-b-border/50
                    ${this.props.cinematicEditor.state.hoverTrack === track || isSelectedTrack ? "bg-primary-foreground" : ""}
					${this.props.cinematicEditor.state.selectedTrack !== track ? "opacity-35" : ""}
                    transition-all duration-300 ease-in-out
                `}
				onMouseLeave={() => this.props.cinematicEditor.setState({ hoverTrack: null })}
				onClickCapture={() => {
					this.props.cinematicEditor.setState({ selectedTrack: track });
				}}
				onMouseEnter={() => {
					this.props.cinematicEditor.setState({ hoverTrack: track });
				}}
			>
				{track.keyFrameAnimations && <CinematicEditorPropertyTrack cinematicEditor={this.props.cinematicEditor} track={track} />}

				{track.animationGroups && <CinematicEditorAnimationGroupTrack cinematicEditor={this.props.cinematicEditor} track={track} />}

				{track.sounds && <CinematicEditorSoundTrack cinematicEditor={this.props.cinematicEditor} track={track} />}

				{track.keyFrameEvents && this.props.cinematicEditor.state.editType === "keyframes" && (
					<CinematicEditorEventTrack cinematicEditor={this.props.cinematicEditor} track={track} />
				)}

				{track.scriptClips && <CinematicEditorScriptTrack cinematicEditor={this.props.cinematicEditor} track={track} />}
			</div>
		);
	}

	public addPropertyTrack(options: Partial<ICinematicTrack> = {}): void {
		let node: any = null;
		if (options.defaultRenderingPipeline) {
			node = getDefaultRenderingPipeline();
		} else if (options.volumetricLightScattering) {
			node = getVLSPostProcess();
		}

		const track = {
			node,
			keyFrameAnimations: [],
			...options,
		} as ICinematicTrack;

		if ((track.defaultRenderingPipeline || track.volumetricLightScattering) && track.propertyPath) {
			let pipeline: any = null;

			if (track.defaultRenderingPipeline) {
				pipeline = getDefaultRenderingPipeline();
			} else if (track.volumetricLightScattering) {
				pipeline = getVLSPostProcess();
			}

			const value = getInspectorPropertyValue(pipeline, track.propertyPath);
			if (value !== null && value !== undefined) {
				track.keyFrameAnimations = [
					{ type: "key", frame: 0, value: value.clone?.() ?? value },
					{ type: "key", frame: 60, value: value.clone?.() ?? value },
				];
			}
		}

		this._handleAddTrackUndoRedo(track);
	}

	public addAnimationGroupTrack(): void {
		const track = {
			animationGroups: [],
		} as ICinematicTrack;

		this._handleAddTrackUndoRedo(track);
	}

	public addSoundTrack(): void {
		const track = {
			sounds: [],
		} as ICinematicTrack;

		this._handleAddTrackUndoRedo(track);
	}

	public addEventTrack(): void {
		const track = {
			keyFrameEvents: [],
		} as ICinematicTrack;

		this._handleAddTrackUndoRedo(track);
	}

	public addScriptTrack(): void {
		const track = {
			scriptClips: [],
		} as ICinematicTrack;

		this._handleAddTrackUndoRedo(track);
	}

	private _handleAddTrackUndoRedo(track: ICinematicTrack): void {
		const tracks = this.props.cinematicEditor.state.sequence?.tracks;
		if (!tracks) {
			return;
		}

		registerUndoRedo({
			executeRedo: true,
			undo: () => {
				const index = tracks.indexOf(track);
				if (index !== -1) {
					tracks.splice(index, 1);
				}
			},
			redo: () => tracks.push(track),
		});

		this.props.cinematicEditor.forceUpdate();
	}

	public removeTrack(track: ICinematicTrack): void {
		const tracks = this.props.cinematicEditor.state.sequence?.tracks;

		const index = tracks?.indexOf(track) ?? -1;
		if (!tracks || index === -1) {
			return;
		}

		registerUndoRedo({
			executeRedo: true,
			undo: () => {
				tracks.splice(index, 0, track);
			},
			redo: () => {
				tracks.splice(index, 1);
			},
		});

		this.props.cinematicEditor.forceUpdate();
	}
}
