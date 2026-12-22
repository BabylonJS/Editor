import { extname } from "path/posix";

import { Component, DragEvent, ReactNode } from "react";
import { Button as BPButton, Tree, TreeNodeInfo } from "@blueprintjs/core";

import { FaLink } from "react-icons/fa6";
import { IoMdCube } from "react-icons/io";
import { AiOutlinePlus } from "react-icons/ai";
import { HiSpeakerWave } from "react-icons/hi2";
import { SiBabylondotjs } from "react-icons/si";
import { GiBrickWall, GiSparkles } from "react-icons/gi";
import { HiOutlineCubeTransparent } from "react-icons/hi";
import { IoCheckmark, IoPlay, IoSparklesSharp } from "react-icons/io5";
import { MdOutlineQuestionMark, MdOutlineRefresh } from "react-icons/md";
import { TbGhost2Filled, TbServerSpark, TbBrandAdobeIndesign } from "react-icons/tb";
import { FaCamera, FaImage, FaLightbulb, FaBone, FaRegLightbulb } from "react-icons/fa";

import { AdvancedDynamicTexture } from "babylonjs-gui";
import { BaseTexture, Node, Scene, Tools, IParticleSystem, Sprite, Skeleton, TransformNode, AbstractMesh } from "babylonjs";

import { Editor } from "../main";

import { Badge } from "../../ui/shadcn/ui/badge";
import { Button } from "../../ui/shadcn/ui/button";
import { SpinnerUIComponent } from "../../ui/spinner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../ui/shadcn/ui/dropdown-menu";
import {
	ContextMenu,
	ContextMenuItem,
	ContextMenuContent,
	ContextMenuTrigger,
	ContextMenuSeparator,
	ContextMenuSub,
	ContextMenuSubContent,
	ContextMenuSubTrigger,
} from "../../ui/shadcn/ui/context-menu";

import { cloneNode } from "../../tools/node/clone";
import { isSoundNode } from "../../tools/guards/sound";
import { registerUndoRedo } from "../../tools/undoredo";
import { isDomTextInputFocused } from "../../tools/dom";
import { isSceneLinkNode } from "../../tools/guards/scene";
import { updateAllLights } from "../../tools/light/shadows";
import { isClusteredLight } from "../../tools/light/cluster";
import { getCollisionMeshFor } from "../../tools/mesh/collision";
import { isNodeVisibleInGraph } from "../../tools/node/metadata";
import { isAdvancedDynamicTexture } from "../../tools/guards/texture";
import { updateIblShadowsRenderPipeline } from "../../tools/light/ibl";
import { getSpriteManagerNodeFromSprite } from "../../tools/sprite/tools";
import { isParticleSystemVisibleInGraph } from "../../tools/particles/metadata";
import { cloneJSObject, unique, UniqueNumber, waitNextAnimationFrame } from "../../tools/tools";
import {
	applyNodeParentingConfiguration,
	applyTransformNodeParentingConfiguration,
	getNodeParentingConfiguration,
	IOldNodeHierarchyConfiguration,
} from "../../tools/node/parenting";
import { isSprite, isSpriteManagerNode, isSpriteMapNode } from "../../tools/guards/sprites";
import { parsePhysicsAggregate, serializePhysicsAggregate } from "../../tools/physics/serialization/aggregate";
import { isAnyParticleSystem, isGPUParticleSystem, isNodeParticleSystemSetMesh, isParticleSystem } from "../../tools/guards/particles";
import {
	isAbstractMesh,
	isAnyTransformNode,
	isCamera,
	isClusteredLightContainer,
	isCollisionInstancedMesh,
	isCollisionMesh,
	isEditorCamera,
	isGaussianSplattingPartProxyMesh,
	isInstancedMesh,
	isLight,
	isMesh,
	isNode,
	isTransformNode,
} from "../../tools/guards/nodes";
import {
	onNodeModifiedObservable,
	onNodesAddedObservable,
	onParticleSystemAddedObservable,
	onParticleSystemModifiedObservable,
	onSkeletonModifiedObservable,
	onSpriteModifiedObservable,
	onTextureModifiedObservable,
} from "../../tools/observables";

import { getNodeCommands } from "../dialogs/command-palette/node";
import { getMeshCommands } from "../dialogs/command-palette/mesh";
import { getLightCommands } from "../dialogs/command-palette/light";
import { getCameraCommands } from "../dialogs/command-palette/camera";
import { getSpriteCommands } from "../dialogs/command-palette/sprite";

import { addSoundNode } from "../../project/add/sound";
import { onProjectConfigurationChangedObservable } from "../../project/configuration";

import { applySoundAsset } from "./preview/import/sound";

import { EditorGraphLabel } from "./graph/label";
import { EditorGraphContextMenu } from "./graph/context-menu";
import { setNewParentForGraphSelectedNodes } from "./graph/move";
import { addGaussianSplattingMeshPartProxyMesh } from "../../tools/mesh/gaussian-splatting";

export interface IEditorGraphProps {
	/**
	 * The editor reference.
	 */
	editor: Editor;
}

export interface IEditorGraphState {
	/**
	 * Defines the current value of the search in the graph.
	 */
	search: string;
	/**
	 * The nodes of the graph.
	 */
	nodes: TreeNodeInfo[];

	/**
	 * Defines wether or not the preview is focused.
	 */
	isFocused: boolean;

	/**
	 * Defines wether or not only lights should be shown in the graph.
	 */
	showOnlyLights: boolean;
	/**
	 * Defines wether or not only decals should be shown in the graph.
	 */
	showOnlyDecals: boolean;
	/**
	 * Defines whether or not only nodes with scripts attached should be shown in the graph.
	 */
	showOnlyScriptAttached: boolean;

	/**
	 * Defines wether or not instanced meshes should be hidden from the graph.
	 */
	hideInstancedMeshes: boolean;

	/**
	 * Defines wheter or not a spinner should be shown in the graph to indicate that the player scene is loading.
	 */
	isLoading: boolean;
	/**
	 * Defines the reference to the play scene if the player is running, null otherwise.
	 */
	playScene: Scene | null;
	/**
	 * Defines wether or not the graph should automatically refresh when the play scene is running. This is useful to see changes in the graph when the play scene is running.
	 * But in case of performance issues, this can be disabled to improve performance in-game.
	 */
	autoRefreshPlayScene: boolean;
}

export class EditorGraph extends Component<IEditorGraphProps, IEditorGraphState> {
	public _nodeToCopyTransform: Node | null = null;

	public _objectsToCut: TreeNodeInfo<unknown>[] = [];
	public _objectsToCopy: TreeNodeInfo<unknown>[] = [];

	private _playRefreshIntervalId: number | null = null;

	private _tree: Tree | null = null;
	private _scrollToNodeTimeout: ReturnType<typeof setTimeout> | null = null;

	public constructor(props: IEditorGraphProps) {
		super(props);

		this.state = {
			nodes: [],
			search: "",
			isFocused: false,

			showOnlyLights: false,
			showOnlyDecals: false,
			showOnlyScriptAttached: false,

			hideInstancedMeshes: false,

			playScene: null,
			isLoading: false,
			autoRefreshPlayScene: true,
		};

		onNodesAddedObservable.add(() => this.refresh());
		onParticleSystemAddedObservable.add(() => this.refresh());

		onNodeModifiedObservable.add((node) => this._handleObjectModified(node));
		onSpriteModifiedObservable.add((node) => this._handleObjectModified(node));
		onTextureModifiedObservable.add((texture) => this._handleObjectModified(texture));
		onSkeletonModifiedObservable.add((skeleton) => this._handleObjectModified(skeleton));
		onParticleSystemModifiedObservable.add((particleSystem) => this._handleObjectModified(particleSystem));

		document.addEventListener("cut", () => !isDomTextInputFocused() && this.cutSelectedNodes());
		document.addEventListener("copy", () => !isDomTextInputFocused() && this.copySelectedNodes());
		document.addEventListener("paste", () => !isDomTextInputFocused() && this.pasteSelectedNodes());
	}

	public render(): ReactNode {
		return (
			<div
				onClick={() => this.setState({ isFocused: true })}
				onMouseLeave={() => this.setState({ isFocused: false })}
				className="flex flex-col w-full h-full text-foreground overflow-hidden"
			>
				{this.state.playScene && (
					<div className="flex px-2 pt-2 w-full">
						<Badge variant="secondary" className="flex justify-between items-center gap-2 w-full">
							<div className="flex items-center gap-2">
								<IoPlay className="w-6 h-6" />
								Runtime scene. Changes are not saved.
							</div>

							<div className="flex items-center gap-1">
								{!this.state.autoRefreshPlayScene && (
									<Button variant="ghost" size="icon" className="p-0.5" onClick={() => this.refresh()}>
										<MdOutlineRefresh className="w-5 h-5" />
									</Button>
								)}
								<Button variant="ghost" size="icon" className="p-0.5" onClick={() => this.setState({ autoRefreshPlayScene: !this.state.autoRefreshPlayScene })}>
									<div className={`w-4 h-4 p-2 rounded-full ${this.state.autoRefreshPlayScene ? "bg-red-500 animate-pulse" : "bg-gray-500"}`} />
								</Button>
							</div>
						</Badge>
					</div>
				)}

				<div className="flex justify-between items-center gap-2 w-full p-2">
					<input
						type="text"
						placeholder="Search..."
						value={this.state.search}
						onChange={(ev) => this._handleSearch(ev.currentTarget.value)}
						className="px-5 py-2 w-full rounded-lg bg-primary-foreground outline-none"
					/>

					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<BPButton minimal icon="settings" className="transition-all duration-300" />
						</DropdownMenuTrigger>
						<DropdownMenuContent>
							<DropdownMenuItem
								className="flex gap-1 items-center"
								onClick={() => this.setState({ hideInstancedMeshes: !this.state.hideInstancedMeshes }, () => this.refresh())}
							>
								{this.state.hideInstancedMeshes ? <IoCheckmark /> : ""} Hide Instanced Meshes
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								className="flex gap-1 items-center"
								onClick={() => this.setState({ showOnlyLights: !this.state.showOnlyLights }, () => this.refresh())}
							>
								{this.state.showOnlyLights ? <IoCheckmark /> : ""} Show Only Lights
							</DropdownMenuItem>
							<DropdownMenuItem
								className="flex gap-1 items-center"
								onClick={() => this.setState({ showOnlyDecals: !this.state.showOnlyDecals }, () => this.refresh())}
							>
								{this.state.showOnlyDecals ? <IoCheckmark /> : ""} Show Only Decals
							</DropdownMenuItem>
							<DropdownMenuItem
								className="flex gap-1 items-center"
								onClick={() => this.setState({ showOnlyScriptAttached: !this.state.showOnlyScriptAttached }, () => this.refresh())}
							>
								{this.state.showOnlyScriptAttached ? <IoCheckmark /> : ""} Show Only Script Attached
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>

				<div className="flex flex-col w-full h-full overflow-y-auto">
					<Tree
						ref={(r) => (this._tree = r)}
						contents={this.state.nodes}
						onNodeExpand={(n) => this._handleNodeExpanded(n)}
						onNodeCollapse={(n) => this._handleNodeCollapsed(n)}
						onNodeClick={(n, _, ev) => this._handleNodeClicked(n, ev)}
						onNodeContextMenu={(n, _, ev) => this._handleNodeContextMenu(n, ev)}
						onNodeDoubleClick={(n, _, ev) => this._handleNodeDoubleClicked(n, ev)}
					/>

					<div className="flex flex-1 w-full h-20 min-h-20" onDragOver={(ev) => ev.preventDefault()} onDrop={(ev) => this._handleDropEmpty(ev)}>
						<ContextMenu>
							<ContextMenuTrigger className="w-full h-full">
								<div className="w-full h-full"></div>
							</ContextMenuTrigger>
							<ContextMenuContent>
								<ContextMenuSub>
									<ContextMenuSubTrigger className="flex items-center gap-2">
										<AiOutlinePlus className="w-5 h-5" /> Add
									</ContextMenuSubTrigger>
									<ContextMenuSubContent>
										{getLightCommands(this.props.editor).map((command) => {
											return (
												<ContextMenuItem key={command.key} disabled={command.disabled} onClick={command.action}>
													{command.text}
												</ContextMenuItem>
											);
										})}
										<ContextMenuSeparator />
										{getNodeCommands(this.props.editor).map((command) => {
											return (
												<ContextMenuItem key={command.key} disabled={command.disabled} onClick={command.action}>
													{command.text}
												</ContextMenuItem>
											);
										})}
										<ContextMenuSeparator />
										<ContextMenuSub>
											<ContextMenuSubTrigger className="flex items-center gap-2">
												<IoMdCube className="w-5 h-5" /> Meshes
											</ContextMenuSubTrigger>
											<ContextMenuSubContent>
												{getMeshCommands(this.props.editor).map((command) => {
													return (
														<ContextMenuItem key={command.key} disabled={command.disabled} onClick={command.action}>
															{command.text}
														</ContextMenuItem>
													);
												})}
											</ContextMenuSubContent>
										</ContextMenuSub>
										<ContextMenuSeparator />
										{getCameraCommands(this.props.editor).map((command) => {
											return (
												<ContextMenuItem key={command.key} disabled={command.disabled} onClick={command.action}>
													{command.text}
												</ContextMenuItem>
											);
										})}
										<ContextMenuSeparator />
										<ContextMenuItem onClick={() => addSoundNode(this.props.editor)}>Sound Node</ContextMenuItem>
										<ContextMenuSeparator />
										{getSpriteCommands(this.props.editor).map((command) => {
											return (
												<ContextMenuItem key={command.key} disabled={command.disabled} onClick={command.action}>
													{command.text}
												</ContextMenuItem>
											);
										})}
									</ContextMenuSubContent>
								</ContextMenuSub>
							</ContextMenuContent>
						</ContextMenu>
					</div>
				</div>

				{this.state.isLoading && (
					<div className="absolute top-1/2 left-0 transform -translate-y-1/2 flex justify-center items-center w-full h-full bg-black/50">
						<SpinnerUIComponent />
					</div>
				)}
			</div>
		);
	}

	public componentDidMount(): void {
		onProjectConfigurationChangedObservable.add(() => {
			this.refresh();
		});
	}

	private _lastGizmoNode: any = null;
	private _lastInspectorNode: any = null;
	private _lastAnimationsNode: any = null;
	// Wether the objects above were saved when the play scene was set (it may be unset without having been set: stopped while loading).
	private _lastNodesSaved: boolean = false;

	private _lastSelectedNodes: TreeNodeInfo<unknown>[] = [];

	private _treeNodeIds: Set<string> = new Set<string>();

	public async setPlayScene(playScene: Scene | null): Promise<void> {
		if (!playScene && this._playRefreshIntervalId !== null) {
			clearInterval(this._playRefreshIntervalId);
			this._playRefreshIntervalId = null;
		}

		return new Promise<void>((resolve) => {
			this.setState({ playScene }, async () => {
				await this._onPlaySceneChanged(playScene);
				resolve();
			});
		});
	}

	private async _onPlaySceneChanged(playScene: Scene | null): Promise<void> {
		if (playScene) {
			this._lastSelectedNodes = this.getSelectedNodes();
			if (!this._lastSelectedNodes.length && this.state.nodes.length > 0) {
				this._lastSelectedNodes = [this.state.nodes[0]!];
			}

			this._lastInspectorNode = this.props.editor.layout.inspector.state.editedObject;
			this._lastAnimationsNode = this.props.editor.layout.animations.state.animatable;
			this._lastGizmoNode = this.props.editor.layout.preview.gizmo.attachedNode ?? this.props.editor.layout.preview.gizmo.attachedSprite;
			this._lastNodesSaved = true;
		}

		await this.refresh();

		if (playScene) {
			this._forEachNode(this.state.nodes, (n) => {
				n.isSelected = false;
			});

			this.state.nodes[0]!.isSelected = true;

			this._playRefreshIntervalId = window.setInterval(() => {
				if (this.state.autoRefreshPlayScene) {
					this.refresh();
				}
			}, 1000);
		} else {
			this._forEachNode(this.state.nodes, (n) => {
				if (this._lastSelectedNodes.find((s) => s.nodeData === n.nodeData)) {
					n.isSelected = true;
				} else {
					n.isSelected = false;
				}
			});

			// Restored even when there was nothing: the panels show the play scene (see play.tsx), which is disposed and would stay in memory.
			if (this._lastNodesSaved) {
				this.props.editor.layout.inspector.setEditedObject(this._lastInspectorNode);
				this.props.editor.layout.animations.setEditedObject(this._lastAnimationsNode);
				this.props.editor.layout.preview.gizmo.setAttachedObject(this._lastGizmoNode);
			}

			this._lastNodesSaved = false;
			this._lastGizmoNode = null;
			this._lastInspectorNode = null;
			this._lastAnimationsNode = null;
			this._lastSelectedNodes = [];
		}

		this.setState({
			nodes: this.state.nodes,
		});
	}

	/**
	 * Refreshes the graph.
	 */
	public refresh(): Promise<void> {
		this._treeNodeIds.clear();

		const scene = this.state.playScene ?? this.props.editor.layout.preview.scene;
		const clusteredLightContainer = scene.lights.find((light) => isClusteredLightContainer(light)) ?? this.props.editor.layout.preview.clusteredLightContainer;

		let nodes: (TreeNodeInfo | null)[] = [];

		if (this.state.showOnlyLights || this.state.showOnlyDecals || this.state.showOnlyScriptAttached) {
			if (this.state.showOnlyLights) {
				nodes.push(...scene.lights.concat(clusteredLightContainer.lights).map((light) => this._parseSceneNode(light, true)));
			}

			if (this.state.showOnlyDecals) {
				nodes.push(...scene.meshes.filter((mesh) => mesh.metadata?.decal).map((mesh) => this._parseSceneNode(mesh, true)));
			}

			if (this.state.showOnlyScriptAttached) {
				const allNodes = [...scene.transformNodes, ...scene.meshes, ...scene.lights, ...scene.cameras];
				nodes.push(...allNodes.filter((node) => node.metadata?.scripts?.length).map((node) => this._parseSceneNode(node, true)));
			}
		} else {
			nodes = scene.rootNodes.filter((n) => !isEditorCamera(n)).map((n) => this._parseSceneNode(n));
		}

		const guiNode = this._parseGuiNode(scene);
		if (guiNode) {
			nodes.splice(0, 0, guiNode);
		}

		const skeletonNode = this._parseSkeletonNode(scene);
		if (skeletonNode) {
			nodes.splice(0, 0, skeletonNode);
		}

		nodes.splice(0, 0, {
			id: "__editor__scene__",
			nodeData: scene,
			icon: <SiBabylondotjs className="w-4 h-4" />,
			label: this._getNodeLabelComponent(scene, "Scene", false),
		});

		nodes[0]!.isSelected = this.state.nodes[0]?.isSelected ?? false;

		this.setState({
			nodes: nodes.filter((n) => n !== null) as TreeNodeInfo[],
		});

		return waitNextAnimationFrame();
	}

	/**
	 * Sets the given node selected in the graph. All other selected nodes
	 * become unselected to have only the given node selected. All parents are expanded.
	 * @param node defines the reference tot the node to select in the graph.
	 */
	public setSelectedNode(node: Node | IParticleSystem | Sprite): void {
		const originalSource = (isAnyParticleSystem(node) ? (node.emitter as AbstractMesh) : node) as Node | null;

		let source = originalSource;
		if (!source) {
			return;
		}

		if (isSprite(source)) {
			source = getSpriteManagerNodeFromSprite(source);
		}

		const idsToExpand: string[] = [];

		while (source) {
			idsToExpand.push(source.id);
			source = source.parent;
		}

		if (isLight(originalSource) && this.props.editor.layout.preview.clusteredLightContainer.lights.includes(originalSource)) {
			source = this.props.editor.layout.preview.clusteredLightContainer;

			while (source) {
				idsToExpand.push(source.id);
				source = source.parent;
			}
		}

		let treeNodeId: string | number | null = null;

		this._forEachNode(this.state.nodes, (n) => {
			if (typeof n.id === "string" && idsToExpand.includes(n.id)) {
				n.isExpanded = true;
			}

			n.isSelected = n.nodeData === node;

			if (n.isSelected) {
				treeNodeId = n.id;
			}
		});

		this.setState(
			{
				nodes: this.state.nodes,
			},
			() => this._scrollToNode(treeNodeId)
		);

		this.props.editor.layout.preview.selectionOutlineLayer.clearSelection();

		if (isAbstractMesh(node)) {
			this.props.editor.layout.preview.selectionOutlineLayer.addSelection(node);
		}
	}

	/**
	 * Sets the given node selected in the graph. All other selected nodes remain selected.
	 * @param node defines the reference to the node to select in the graph.
	 */
	public addToSelectedNodes(node: Node | IParticleSystem | Sprite): void {
		let treeNodeId: string | number | null = null;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.nodeData === node) {
				n.isSelected = true;
				treeNodeId = n.id;
			}
		});

		this.setState(
			{
				nodes: this.state.nodes,
			},
			() => this._scrollToNode(treeNodeId)
		);

		if (isAbstractMesh(node)) {
			this.props.editor.layout.preview.selectionOutlineLayer.addSelection(node);
		}
	}

	/**
	 * Returns whether or not the given node is selected in the graph.
	 * @param nodeData defines the reference to the node data to check.
	 */
	public isNodeSelected(nodeData: any): boolean {
		return this.getSelectedNodes().find((n) => n.nodeData === nodeData) !== undefined;
	}

	/**
	 * Scrolls the graph to center the given node of the tree, selected from elsewhere (the preview for example), when it
	 * isn't visible. The parents expanded to show it open with an animation of 200ms: it scrolls once they are open.
	 * @param treeNodeId defines the id of the node of the tree to show.
	 */
	private _scrollToNode(treeNodeId: string | number | null): void {
		if (this._scrollToNodeTimeout) {
			clearTimeout(this._scrollToNodeTimeout);
		}

		this._scrollToNodeTimeout = setTimeout(() => {
			if (treeNodeId !== null) {
				// Chromium only, not typed: centers the node only when it isn't visible.
				(this._tree?.getNodeContentElement(treeNodeId) as any)?.scrollIntoViewIfNeeded(true);
			}
		}, 200);
	}

	/**
	 * Returns the list of all selected nodes
	 */
	public getSelectedNodes(): TreeNodeInfo<unknown>[] {
		const result: any[] = [];
		this._forEachNode(this.state.nodes, (n) => n.isSelected && result.push(n));
		return unique(result, "nodeData");
	}

	/**
	 * Copies the selected nodes from the graph.
	 */
	public copySelectedNodes(): void {
		this._objectsToCut = [];
		this._objectsToCopy = this.props.editor.layout.graph.getSelectedNodes();
		this.refresh();
	}

	public cutSelectedNodes(): void {
		this._objectsToCopy = [];
		this._objectsToCut = this.props.editor.layout.graph.getSelectedNodes();
		this.refresh();
	}

	/**
	 * Pastes the previously copied nodes.
	 */
	public pasteSelectedNodes(parent?: Node, shift?: boolean): void {
		if (!this._objectsToCopy.length && !this._objectsToCut.length) {
			return;
		}

		if (this._objectsToCut.length) {
			this._pasteCutSelectedNodes(parent, shift);
		} else if (this._objectsToCopy.length) {
			this._pasteCopiedSelectedNodes(parent, shift);
		}
	}

	private _pasteCutSelectedNodes(newParent?: Node, shift?: boolean): void {
		const nodesToPaste = this._objectsToCut.filter((n) => n.nodeData && isNode(n.nodeData)).map((n) => n.nodeData) as Node[];
		if (!nodesToPaste.length) {
			return;
		}

		const oldHierarchy = new Map<Node, IOldNodeHierarchyConfiguration>();
		nodesToPaste.forEach((node) => oldHierarchy.set(node, getNodeParentingConfiguration(node)));

		registerUndoRedo({
			executeRedo: true,
			action: () => this.refresh(),
			undo: () => {
				nodesToPaste.forEach((node) => {
					applyNodeParentingConfiguration(node, oldHierarchy.get(node)!);
				});
			},
			redo: () => {
				const tempTransfromNode = new TransformNode("tempParent", this.props.editor.layout.preview.scene);

				try {
					nodesToPaste.forEach((node) => {
						if (shift) {
							applyTransformNodeParentingConfiguration(node, newParent ?? null, tempTransfromNode);
						} else {
							node.parent = newParent ?? null;
						}
					});
				} catch (e) {
					console.error(e);
				}

				tempTransfromNode.dispose(false, true);
			},
		});
	}

	private _pasteCopiedSelectedNodes(parent?: Node, shift?: boolean): void {
		const newNodes: (Node | IParticleSystem | Sprite)[] = [];
		const nodesToCopy = this._objectsToCopy.map((n) => n.nodeData);
		if (!nodesToCopy.length) {
			return;
		}

		registerUndoRedo({
			executeRedo: true,
			action: () => {
				this.refresh();

				waitNextAnimationFrame().then(() => {
					newNodes.forEach((node, index) => {
						if (index === 0) {
							this.setSelectedNode(node);
							this.props.editor.layout.inspector.setEditedObject(node);
							this.props.editor.layout.animations.setEditedObject(node);
							if (isNode(node) || isSprite(node)) {
								this.props.editor.layout.preview.gizmo.setAttachedObject(node);
							}
						} else {
							this.addToSelectedNodes(node);
						}
					});
				});
			},
			undo: () => {
				newNodes.forEach((node) => {
					node.dispose(false, false);
				});
				newNodes.splice(0, newNodes.length);
			},
			redo: () => {
				const tempTransfromNode = new TransformNode("tempParent", this.props.editor.layout.preview.scene);

				try {
					nodesToCopy.forEach(async (object) => {
						this._recursivelyCloneNode(object, tempTransfromNode, newNodes, parent, shift);
					});
				} catch (e) {
					console.error(e);
				}

				tempTransfromNode.dispose(false, true);
			},
		});
	}

	private _recursivelyCloneNode(
		object: unknown,
		tempTransfromNode: TransformNode,
		newNodes: (Node | IParticleSystem | Sprite)[],
		parent?: Node,
		shift?: boolean
	): Node | IParticleSystem | Sprite | null {
		const node = this._cloneNode(object, tempTransfromNode, parent, shift);

		if (node) {
			newNodes.push(node);
		}

		if (isNode(object)) {
			const descendants = object.getDescendants(true);
			descendants.forEach((descendant) => {
				const childNode = this._recursivelyCloneNode(descendant, tempTransfromNode, newNodes, parent, shift);
				if (childNode && isNode(childNode) && isNode(node)) {
					childNode.parent = node;
				}
			});
		}

		return node;
	}

	private _cloneNode(object: unknown, tempTransfromNode: TransformNode, parent?: Node, shift?: boolean): Node | IParticleSystem | Sprite | null {
		let node: Node | IParticleSystem | Sprite | null = null;

		if ((isMesh(object) || isInstancedMesh(object)) && !isNodeParticleSystemSetMesh(object) && !isGaussianSplattingPartProxyMesh(object)) {
			const suffix = "(Instanced Mesh)";
			const name = isInstancedMesh(object) ? object.name : `${object.name.replace(` ${suffix}`, "")} ${suffix}`;

			const instance = (node = object.createInstance(name));
			instance.isPickable = object.isPickable;
			instance.isVisible = object.isVisible;
			instance.setEnabled(object.isEnabled(false));
			instance.position.copyFrom(object.position);
			instance.rotation.copyFrom(object.rotation);
			instance.scaling.copyFrom(object.scaling);
			instance.rotationQuaternion = object.rotationQuaternion?.clone() ?? null;
			instance.billboardMode = object.billboardMode;
			instance.parent = object.parent;

			try {
				if (object.metadata) {
					instance.metadata = cloneJSObject(object.metadata);
				}
			} catch (e) {
				// Catch silently
			}

			if (object.physicsAggregate) {
				instance.physicsAggregate = parsePhysicsAggregate(instance, serializePhysicsAggregate(object.physicsAggregate));
				instance.physicsAggregate.body.disableSync = true;
			}

			const collisionMesh = getCollisionMeshFor(instance.sourceMesh);
			collisionMesh?.updateInstances(instance.sourceMesh);
		} else if (isParticleSystem(object) && isAbstractMesh(parent)) {
			const suffix = "(Clone)";
			const name = `${object.name.replace(` ${suffix}`, "")} ${suffix}`;

			node = object.clone(name, parent, false);
		} else if (isGaussianSplattingPartProxyMesh(object) && object.baseGaussianSplattingMesh) {
			const proxyMesh = addGaussianSplattingMeshPartProxyMesh(object.baseGaussianSplattingMesh, this.props.editor);
			if (proxyMesh) {
				node = proxyMesh;

				const suffix = "(Proxy Mesh)";
				const name = `${object.name.replace(` ${suffix}`, "")} ${suffix}`;

				proxyMesh.name = name;
				proxyMesh.position.copyFrom(object.position);
				proxyMesh.rotation.copyFrom(object.rotation);
				proxyMesh.scaling.copyFrom(object.scaling);
				proxyMesh.rotationQuaternion = object.rotationQuaternion?.clone() ?? null;
				proxyMesh.parent = object.parent;
			}
		} else if (isNode(object) || isSprite(object)) {
			node = cloneNode(this.props.editor, object, {
				doNotCloneChildren: true,
			});
		}

		if (node) {
			if (!isSprite(node)) {
				node.id = Tools.RandomId();
			}

			node.uniqueId = UniqueNumber.Get();

			if (parent && isNode(node)) {
				if (shift && isNode(object)) {
					applyTransformNodeParentingConfiguration(node, parent, tempTransfromNode);
				} else {
					node.parent = parent;
				}
			}

			if (isAbstractMesh(node) && !isGaussianSplattingPartProxyMesh(node)) {
				this.props.editor.layout.preview.scene.lights.map((light) => light.getShadowGenerator()).forEach((generator) => generator?.getShadowMap()?.renderList?.push(node));
			}
		}

		return node;
	}

	public copySelectedNodeTransform(node: Node): void {
		this._nodeToCopyTransform = node;
		this.refresh();
	}

	public pasteSelectedNodeTransform(node: Node): void {
		if (!this._nodeToCopyTransform) {
			return;
		}

		const sourcePosition = this._nodeToCopyTransform["position"];
		const sourceRotation = this._nodeToCopyTransform["rotation"];
		const sourceScaling = this._nodeToCopyTransform["scaling"];
		const sourceRotationQuaternion = this._nodeToCopyTransform["rotationQuaternion"];
		const sourceDirection = this._nodeToCopyTransform["direction"];

		const targetPosition = node["position"];
		const targetRotation = node["rotation"];
		const targetScaling = node["scaling"];
		const targetRotationQuaternion = node["rotationQuaternion"];
		const targetDirection = node["direction"];

		const savedTargetPosition = targetPosition?.clone();
		const savedTargetRotation = targetRotation?.clone();
		const savedTargetScaling = targetScaling?.clone();
		const savedTargetRotationQuaternion = targetRotationQuaternion?.clone();
		const savedTargetDirection = targetDirection?.clone();

		registerUndoRedo({
			executeRedo: true,
			undo: () => {
				if (savedTargetPosition && targetPosition) {
					targetPosition.copyFrom(savedTargetPosition);
				}

				if (savedTargetRotation && targetRotation) {
					targetRotation.copyFrom(savedTargetRotation);
				}

				if (savedTargetScaling && targetScaling) {
					targetScaling.copyFrom(savedTargetScaling);
				}

				if (targetRotationQuaternion) {
					if (!savedTargetRotationQuaternion) {
						node["rotationQuaternion"] = null;
					} else {
						targetRotationQuaternion.copyFrom(savedTargetRotationQuaternion);
					}
				}

				if (savedTargetDirection && targetDirection) {
					targetDirection.copyFrom(savedTargetDirection);
				}
			},
			redo: () => {
				if (sourcePosition && targetPosition) {
					targetPosition.copyFrom(sourcePosition);
				}

				if (sourceRotation && targetRotation) {
					targetRotation.copyFrom(sourceRotation);
				}

				if (sourceScaling && targetScaling) {
					targetScaling.copyFrom(sourceScaling);
				}

				if (sourceRotationQuaternion) {
					if (targetRotationQuaternion) {
						targetRotationQuaternion.copyFrom(sourceRotationQuaternion);
					} else {
						node["rotationQuaternion"] = sourceRotationQuaternion.clone();
					}
				}

				if (sourceDirection && targetDirection) {
					targetDirection.copyFrom(sourceDirection);
				}
			},
		});

		this.props.editor.layout.inspector.forceUpdate();
	}

	private _handleSearch(search: string): void {
		this.setState({ search }, () => {
			this.refresh();
		});
	}

	private _handleNodeClicked(node: TreeNodeInfo, ev: React.MouseEvent<HTMLElement>): void {
		this.props.editor.layout.inspector.setEditedObject(node.nodeData);
		this.props.editor.layout.animations.setEditedObject(node.nodeData);

		if (isNode(node.nodeData) || isSprite(node.nodeData)) {
			this.props.editor.layout.preview.gizmo.setAttachedObject(node.nodeData);
		}

		if (isCamera(node.nodeData)) {
			this.props.editor.layout.preview.setCameraPreviewActive(node.nodeData);
		}

		this.props.editor.layout.preview.selectionOutlineLayer.clearSelection();

		if (ev.ctrlKey || ev.metaKey) {
			this._forEachNode(this.state.nodes, (n) => n.id === node.id && (n.isSelected = !n.isSelected));
		} else if (ev.shiftKey) {
			this._handleShiftSelect(node);
		} else {
			this._forEachNode(this.state.nodes, (n) => (n.isSelected = n.id === node.id));
		}

		this._forEachNode(this.state.nodes, (n) => {
			if (n.isSelected && n.nodeData && isAbstractMesh(n.nodeData)) {
				this.props.editor.layout.preview.selectionOutlineLayer.addSelection(n.nodeData);
			}
		});

		this.setState({
			nodes: this.state.nodes,
		});
	}

	private _handleShiftSelect(node: TreeNodeInfo): void {
		let lastSelected!: TreeNodeInfo;
		let firstSelected!: TreeNodeInfo;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === node.id) {
				if (!firstSelected) {
					firstSelected = n;
				} else {
					lastSelected = n;
				}
			} else if (n.isSelected) {
				if (!firstSelected) {
					firstSelected = n;
				} else {
					lastSelected = n;
				}
			}
		});

		if (!lastSelected || !firstSelected) {
			return;
		}

		let select = false;
		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === firstSelected.id) {
				select = true;
			}

			if (select) {
				n.isSelected = true;
			}

			if (n.id === lastSelected.id) {
				select = false;
			}
		});
	}

	private _handleNodeContextMenu(node: TreeNodeInfo, ev: React.MouseEvent<HTMLElement>): void {
		if (!node.isSelected) {
			this._handleNodeClicked(node, ev);
		}
	}

	private _handleNodeExpanded(node: TreeNodeInfo): void {
		this._forEachNode(this.state.nodes, (n) => n.id === node.id && (n.isExpanded = true));
		this.setState({ nodes: this.state.nodes });
	}

	private _handleNodeCollapsed(node: TreeNodeInfo): void {
		this._forEachNode(this.state.nodes, (n) => n.id === node.id && (n.isExpanded = false));
		this.setState({ nodes: this.state.nodes });
	}

	private _handleNodeDoubleClicked(node: TreeNodeInfo, ev: React.MouseEvent<HTMLElement>): void {
		this._forEachNode(this.state.nodes, (n) => n.id === node.id && (n.isExpanded = !n.isExpanded));

		this._handleNodeClicked(node, ev);
		this.setState({ nodes: this.state.nodes });
	}

	public _forEachNode(nodes: TreeNodeInfo[] | undefined, callback: (node: TreeNodeInfo, index: number) => void): void {
		if (nodes === undefined) {
			return;
		}

		for (let i = 0, len = nodes.length; i < len; ++i) {
			const node = nodes[i];

			callback(node, i);
			this._forEachNode(node.childNodes, callback);
		}
	}

	private _parseSkeletonNode(scene: Scene): TreeNodeInfo | null {
		if (!scene.skeletons.length) {
			return null;
		}

		const childNodes: TreeNodeInfo[] = [];

		scene.skeletons.forEach((skeleton) => {
			if (!skeleton.name.toLowerCase().includes(this.state.search.toLowerCase())) {
				return;
			}

			childNodes.push(this._getSkeletonNode(skeleton));
		});

		const rootSkeletonNode = {
			childNodes,
			nodeData: scene,
			id: "__editor__skeletons__",
			icon: <FaBone className="w-4 h-4" />,
			label: this._getNodeLabelComponent(scene, "Skeletons", false),
		} as TreeNodeInfo;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === rootSkeletonNode.id) {
				rootSkeletonNode.isSelected = n.isSelected;
				rootSkeletonNode.isExpanded = n.isExpanded;
			}
		});

		return rootSkeletonNode;
	}

	/**
	 * Returns the id of the tree node of the object of the given ids. Tree nodes are React elements keyed by their ids, which must be unique,
	 * but the objects of the played scene may share an id, like the instances of an asset the game makes: with a key twice, the tree would
	 * keep the rows of the objects removed since, and these objects in memory. The first object keeps its id, the others get one of their
	 * unique id (only when playing: the ids of the edited scene are unique, and what is dropped from the graph is found by them).
	 */
	private _getTreeNodeId(id: string, uniqueId: number): string {
		if (!this.state.playScene) {
			return id;
		}

		const treeNodeId = this._treeNodeIds.has(id) ? `${id}#${uniqueId}` : id;
		this._treeNodeIds.add(treeNodeId);

		return treeNodeId;
	}

	private _getSkeletonNode(skeleton: Skeleton): TreeNodeInfo {
		const info = {
			nodeData: skeleton,
			id: this._getTreeNodeId(skeleton.id, skeleton.uniqueId),
			icon: <FaBone className="w-4 h-4" />,
			label: this._getNodeLabelComponent(skeleton, skeleton.name, false),
		} as TreeNodeInfo;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === info.id) {
				info.isSelected = n.isSelected;
			}
		});

		return info;
	}

	private _getParticleSystemNode(particleSystem: IParticleSystem): TreeNodeInfo {
		const info = {
			nodeData: particleSystem,
			id: this._getTreeNodeId(particleSystem.id, particleSystem.uniqueId),
			icon: this._getIcon(particleSystem),
			label: this._getNodeLabelComponent(particleSystem, particleSystem.name, false),
		} as TreeNodeInfo;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === info.id) {
				info.isSelected = n.isSelected;
				info.isExpanded = n.isExpanded;
			}
		});

		return info;
	}

	private _getSpriteNode(sprite: Sprite): TreeNodeInfo {
		const info = {
			nodeData: sprite,
			id: sprite.uniqueId,
			icon: this._getIcon(sprite),
			label: this._getNodeLabelComponent(sprite, sprite.name, false),
		} as TreeNodeInfo;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === info.id) {
				info.isSelected = n.isSelected;
				info.isExpanded = n.isExpanded;
			}
		});

		return info;
	}

	private _parseGuiNode(scene: Scene): TreeNodeInfo | null {
		const guiTextures = scene.textures.filter((texture) => texture.getClassName() === "AdvancedDynamicTexture") as AdvancedDynamicTexture[];
		if (!guiTextures.length) {
			return null!;
		}

		const childNodes: TreeNodeInfo[] = [];

		guiTextures.forEach((texture) => {
			if (!texture.name.toLowerCase().includes(this.state.search.toLowerCase())) {
				return;
			}

			const info = {
				nodeData: texture,
				id: texture.uniqueId,
				icon: this._getAdvancedTextureIconComponent(texture),
				label: this._getNodeLabelComponent(texture, texture.name, false),
			} as TreeNodeInfo;

			this._forEachNode(this.state.nodes, (n) => {
				if (n.id === info.id) {
					info.isSelected = n.isSelected;
					info.isExpanded = n.isExpanded;
				}
			});

			childNodes.push(info);
		});

		if (!childNodes.length) {
			return null;
		}

		const rootGuiNode = {
			childNodes,
			nodeData: scene,
			id: "__editor__gui__",
			icon: <TbBrandAdobeIndesign className="w-4 h-4" />,
			label: this._getNodeLabelComponent(scene, "Gui", false),
		} as TreeNodeInfo;

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === rootGuiNode.id) {
				rootGuiNode.isSelected = n.isSelected;
				rootGuiNode.isExpanded = n.isExpanded;
			}
		});

		return rootGuiNode;
	}

	private _parseSceneNode(node: Node, noChildren?: boolean): TreeNodeInfo | null {
		if ((isMesh(node) && (node._masterMesh || !isNodeVisibleInGraph(node))) || isCollisionMesh(node) || isCollisionInstancedMesh(node)) {
			return null;
		}

		// Check is in graph
		if (isInstancedMesh(node) && this.state.hideInstancedMeshes) {
			return null;
		}

		if (isAnyTransformNode(node) && !node._scene.transformNodes.includes(node)) {
			return null;
		}

		if (isAbstractMesh(node) && !node._scene.meshes.includes(node)) {
			return null;
		}

		if (isLight(node) && !this.state.playScene && !node._scene.lights.includes(node) && !isClusteredLight(node, this.props.editor)) {
			return null;
		}

		if (isCamera(node) && !node._scene.cameras.includes(node)) {
			return null;
		}

		if (isClusteredLightContainer(node) && (this.state.showOnlyLights || this.state.showOnlyDecals)) {
			return null;
		}

		if (node.reservedDataStore?.hidden) {
			return null;
		}

		node.id ??= Tools.RandomId();

		const info = {
			id: this._getTreeNodeId(node.id, node.uniqueId),
			nodeData: node,
			isSelected: false,
			childNodes: [],
			hasCaret: false,
			icon: this._getNodeIconComponent(node),
			label: this._getNodeLabelComponent(node, node.name),
		} as TreeNodeInfo;

		if (!isSceneLinkNode(node) && !noChildren) {
			const children = node.getDescendants(true);

			if (children.length) {
				info.childNodes = children.map((c) => this._parseSceneNode(c)).filter((c) => c !== null) as TreeNodeInfo[];
			}

			// Handle particle systems
			if (isAbstractMesh(node) && !noChildren) {
				const particleSystems = node._scene.particleSystems.filter((ps) => ps.emitter === node);
				particleSystems.forEach((particleSystem) => {
					if (
						(isParticleSystem(particleSystem) || isGPUParticleSystem(particleSystem)) &&
						isParticleSystemVisibleInGraph(particleSystem) &&
						particleSystem.name.toLowerCase().includes(this.state.search.toLowerCase())
					) {
						info.childNodes?.push(this._getParticleSystemNode(particleSystem));
					}
				});
			}

			// Handle sprites
			if (isSpriteManagerNode(node) && !noChildren) {
				node.spriteManager?.sprites.forEach((sprite) => {
					info.childNodes?.push(this._getSpriteNode(sprite));
				});
			}

			// Handle clustered lights
			if (isClusteredLightContainer(node) && !noChildren) {
				node.lights.forEach((light) => {
					const clusteredLightNode = this._parseSceneNode(light, false);
					if (clusteredLightNode) {
						info.childNodes?.push(clusteredLightNode);
					}
				});
			}

			if (info.childNodes?.length) {
				info.hasCaret = true;
			} else {
				info.childNodes = undefined;
			}
		}

		if (!node.name.toLowerCase().includes(this.state.search.toLowerCase()) && !info.childNodes?.length) {
			return null;
		}

		this._forEachNode(this.state.nodes, (n) => {
			if (n.id === info.id) {
				info.isSelected = n.isSelected;
				info.isExpanded = n.isExpanded;
			}
		});

		return info;
	}

	private _getNodeIconComponent(node: Node): ReactNode {
		return (
			<div
				onClick={(ev) => {
					const enabled = !node.isEnabled();

					let selectedNodeData = this.getSelectedNodes().map((n) => n.nodeData);
					if (!selectedNodeData.includes(node)) {
						selectedNodeData = [node];
					}

					selectedNodeData.forEach((node) => {
						if (isNode(node) || isClusteredLightContainer(node)) {
							node.setEnabled(enabled);
						}
					});

					this.refresh();
					ev.stopPropagation();

					updateAllLights(this.props.editor.layout.preview.scene);
					updateIblShadowsRenderPipeline(this.props.editor.layout.preview.scene);
				}}
				className={`cursor-pointer ${node.isEnabled() ? "opacity-100" : "opacity-20"} transition-all duration-100 ease-in-out`}
			>
				{this._getIcon(node)}
			</div>
		);
	}

	private _getAdvancedTextureIconComponent(texture: AdvancedDynamicTexture): ReactNode {
		const layer = this.props.editor.layout.preview.scene.layers.find((l) => l.texture === texture);
		if (!layer) {
			return null;
		}

		return (
			<div
				onClick={(ev) => {
					layer.isEnabled = !layer.isEnabled;
					this.refresh();
					ev.stopPropagation();
				}}
				className={`cursor-pointer ${layer?.isEnabled ? "opacity-100" : "opacity-20"} transition-all duration-100 ease-in-out`}
			>
				{this._getIcon(texture)}
			</div>
		);
	}

	private _getIcon(object: any): ReactNode {
		if (isTransformNode(object)) {
			return <HiOutlineCubeTransparent className="w-4 h-4" />;
		}

		if (isNodeParticleSystemSetMesh(object)) {
			return <TbServerSpark className="w-4 h-4" />;
		}

		if (isAbstractMesh(object)) {
			return <IoMdCube className="w-4 h-4" />;
		}

		if (isLight(object)) {
			return <FaLightbulb className="w-4 h-4" />;
		}

		if (isClusteredLightContainer(object)) {
			return <FaRegLightbulb className="w-4 h-4" />;
		}

		if (isCamera(object)) {
			return <FaCamera className="w-4 h-4" />;
		}

		if (isSceneLinkNode(object)) {
			return <FaLink className="w-4 h-4" />;
		}

		if (isAdvancedDynamicTexture(object)) {
			return <TbBrandAdobeIndesign className="w-4 h-4" />;
		}

		if (isSoundNode(object)) {
			return <HiSpeakerWave className="w-4 h-4" />;
		}

		if (isParticleSystem(object)) {
			return <IoSparklesSharp className="w-4 h-4" />;
		}

		if (isGPUParticleSystem(object)) {
			return <GiSparkles className="w-4 h-4" />;
		}

		if (isSprite(object)) {
			return <FaImage className="w-4 h-4" />;
		}

		if (isSpriteMapNode(object)) {
			return <GiBrickWall className="w-4 h-4" />;
		}

		if (isSpriteManagerNode(object)) {
			return <TbGhost2Filled className="w-4 h-4" />;
		}

		return <MdOutlineQuestionMark className="w-4 h-4" />;
	}

	private _getNodeLabelComponent(object: any, name?: string | null, noContextMenu?: boolean): JSX.Element {
		const label = <EditorGraphLabel object={object} editor={this.props.editor} name={name ?? "Unnamed Node"} />;

		if (noContextMenu) {
			return label;
		}

		return (
			<EditorGraphContextMenu editor={this.props.editor} object={object}>
				{label}
			</EditorGraphContextMenu>
		);
	}

	private _handleObjectModified(node: Node | BaseTexture | IParticleSystem | Sprite | Skeleton): void {
		this._forEachNode(this.state.nodes, (n) => {
			if (n.nodeData === node) {
				n.label = this._getNodeLabelComponent(node, node.name);
			}
		});

		this.setState({ nodes: this.state.nodes });
	}

	private _handleDropEmpty(ev: DragEvent<HTMLDivElement>): void {
		const node = ev.dataTransfer.getData("graph/node");
		if (node) {
			setNewParentForGraphSelectedNodes(this.props.editor, this.props.editor.layout.preview.scene, ev.shiftKey);
		}

		const asset = ev.dataTransfer.getData("assets");
		if (asset) {
			const absolutePaths = this.props.editor.layout.assets.state.selectedKeys;

			absolutePaths.forEach((absolutePath) => {
				const extension = extname(absolutePath).toLowerCase();

				switch (extension) {
					case ".mp3":
					case ".ogg":
					case ".wav":
					case ".wave":
						applySoundAsset(this.props.editor, this.props.editor.layout.preview.scene, absolutePath).then(() => {
							this.props.editor.layout.graph.refresh();
						});
						break;
				}
			});
		}
	}
}
