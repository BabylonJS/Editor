# Babylon.js Editor — MCP Tools Contract (shared implementation spec)

This document is the **single source of truth shared by two implementations**:

1. The **MCP server** package (`mcp/`) — registers each tool and forwards it to the editor.
2. The **editor** side (`editor/src/mcp/`) — runs the HTTP server and executes each endpoint against the live scene.

Both implementations MUST agree on the **endpoint name**, **input fields**, and **output shape** defined here. Do not rename endpoints or change shapes without updating this file.

Derived from `mcp/specifications.md`. Goal: an AI agent connected to this MCP must be able to fully build a game (e.g. "make a Minecraft clone") — compose scenes, manage assets/marketplace, write & attach scripts, optimize via instancing, and verify visually via screenshots.

---

## Transport & envelope

- Editor runs an HTTP server on `http://127.0.0.1:3712` (see `editor/src/mcp/mcp.ts`).
- The MCP server POSTs to `http://localhost:3712/{endpoint}` with JSON body `{ endpoint, ...inputFields }` (see `mcp/src/request.mts`).
- The AI assistant panel of the editor (`editor/src/editor/layout/assistant.tsx`) starts its own server per editor window with `startMcpServer(editor, { port: 0, token })`: a free port and a random token. The MCP server it gives to Claude Code reads them from `BABYLONJS_EDITOR_MCP_URL` and `BABYLONJS_EDITOR_MCP_TOKEN`, and sends the token in the `X-BabylonJS-Editor-Token` header. `BABYLONJS_EDITOR_ASSISTANT=1` adds assistant-specific server instructions.
- The server only listens on the loopback interface and answers `403` to any request carrying an `Origin` header (web pages), `401` when a token is configured and missing or wrong, `400` to an invalid body and `404` to an unknown endpoint.
- **Editor handler return contract:**
  - Handlers are `(scene: Scene, data: any, options: IMCPActionOptions) => any | Promise<any>`.
  - On success: HTTP `200`, body = the JSON value the handler returns (this is the tool's `data`).
  - On thrown error: HTTP `500`, body = `{ "error": "<message>" }`.
- **MCP `request.mts`** must return `{ json, text, isError }`:
  - `json` = parsed response body (object/value), `text` = pretty-printed JSON string, `isError` = `true` when HTTP status is not ok.
- **Most MCP tools** return `{ content: [{ type: "text", text }], isError }`.
- **Image-returning tools** (`get_screenshot`, `get_asset_preview`) return `{ content: [{ type: "image", data, mimeType }], isError }` where the editor handler returns `{ imageBase64: string, mimeType: "image/png" }`.

### Node addressing
Nodes are addressed by `nodeId` (preferred, the Babylon `node.id`) OR `nodeName`. Endpoints that accept a target node accept both: `{ nodeId?: string, nodeName?: string }`. Resolve by id first, then by name. If neither resolves, throw `"Node not found: <id/name>"`. `resolveNode` also finds the lights of the ClusteredLightContainer, which aren't in `scene.lights`. Materials are addressed by `materialId` similarly. Asset files are addressed by project-relative or absolute `path`.

The tools working on the graph itself (`get_scene_hierarchy`, `get_node`, `set_node_parent`, `rename_node`, `delete_node`, `clone_node`, `select_node`) address everything the graph shows with `resolveGraphObject`: nodes, particle systems, sprites, skeletons and GUI (sprites and GUI have no id: use `uniqueId` as a string, like `get_scene_hierarchy` gives it). The ones that modify it use `resolveEditableGraphObject`, which refuses the nodes internal to the editor (`isNodeInGraph`: its camera, collision meshes, LODs).

### Visibility requirement (critical, from spec §"Important notes")
Every editor handler that mutates the scene MUST make the change visible in the editor UI:
- After creating/deleting/reparenting/renaming nodes: `editor.layout.graph.refresh()`.
- After creating/modifying a node: `editor.layout.inspector.setEditedObject(node)` and `editor.layout.graph.setSelectedNode(node)` where appropriate.
- After modifying the edited object's props: `editor.layout.inspector.forceUpdate()`.
- After creating/modifying assets (materials, scripts, etc.): refresh the assets browser (`editor.layout.assets.refresh()` — confirm method name).
- Hierarchy changes reuse the functions of the graph, so they behave like the user's actions and are undoable: `removeObjects` (`editor/src/editor/layout/graph/remove.ts`), `setNewParentForObjects` (`editor/src/editor/layout/graph/move.ts`), `cloneNode` (`editor/src/tools/node/clone.ts`). Removed nodes stay in memory for undo, so they are still returned by `getDescendants`: filter with `isNodeInGraph`. These functions run through `registerUndoRedo`, which does nothing while the game plays: handlers throw instead (`assertNotPlaying`).
- Prefer reusing existing editor "add"/mutation functions (`editor/src/project/add/*`, `editor/src/tools/*`) which already wire selection/gizmo/refresh, so behavior matches manual user actions and integrates with undo/redo where those functions do.

---

## Tools

### Scene & project

| endpoint | description | input | output |
|---|---|---|---|
| `get_scene_hierarchy` | What the graph shows, as a tree: no node internal to the editor (`isNodeInGraph`), the content of scene links stays hidden, the lights of the ClusteredLightContainer under it, particle systems under their emitter, sprites under their manager, skeletons and GUI at the root (whole scene only). | `{ rootNodeName?: string }` | tree of `{ id, name, type, children[] }` |
| `list_scenes` | List all `.scene` assets in the project. | `{}` | `{ scenes: [{ name, path, isActive }] }` |
| `get_active_scene` | Name/path of the currently edited scene + counts. | `{}` | `{ name, path, meshCount, lightCount, materialCount }` |
| `save_scene` | Save the current scene/project, after the user confirms it in a dialog of the editor (`showConfirm`): users review, maybe tweak, and save the agent's work themselves. Declining is not an error. | `{}` | `{ saved: true }` or `{ saved: false, message }` |
| `get_scene_settings` | Scene-level settings (clear color, ambient color, environment texture, fog, active camera). | `{}` | object |
| `set_scene_settings` | Set scene-level settings via property paths. | `{ properties: { [path]: value } }` | updated settings |

### Node generic operations

| endpoint | description | input | output |
|---|---|---|---|
| `get_node` | Full details of a node. Other objects of the graph only have a summary. | `{ nodeId?, nodeName? }` | `{ id, name, className, position, rotation, rotationQuaternion?, scaling, isEnabled, isVisible?, parentId?, materialId?, metadata }` or `{ id, name, className }` |
| `set_node_transform` | Set transform, relative to the parent of the node. Values in editor units (cm). Rotation in radians. Works for meshes/transform nodes (position/rotation/scaling), lights (position/direction) and cameras (position/rotation/target). Only provided & node-supported fields are applied. | `{ nodeId?, nodeName?, position?: [x,y,z], rotation?: [x,y,z], scaling?: [x,y,z], direction?: [x,y,z], target?: [x,y,z] }` | updated node summary (incl. `direction` when present) |
| `set_node_properties` | Generic deep property set by dotted path (e.g. `"material.albedoColor"`, `"isVisible"`). Values may be numbers, strings, booleans, or `[r,g,b]`/`[x,y,z]` arrays which must be coerced to Color3/Vector3 based on the existing property type. Refreshes the graph for what it shows (`name`, `isEnabled`, `metadata.*`). | `{ nodeId?, nodeName?, properties: { [path]: value } }` | updated node summary |
| `set_node_parent` | Move objects of the graph like dragging them, as one undo step. `shift` of the drag = `preserveWorldTransform` (default true). `parentId/parentName` null → root. Particle systems only go to meshes (`emitter`). The ClusteredLightContainer only takes the lights it supports. Throws for what the graph ignores silently or what would break the scene (a node under itself or its descendants stops the rendering), and while playing. Cameras and lights leaving the container keep their local transform. | `{ nodeId?, nodeName?, nodeIds?: string[], parentId?, parentName?, preserveWorldTransform?: boolean }` | updated summary, or `{ nodes: summary[] }` with `nodeIds` |
| `rename_node` | Rename an object of the graph, undoable. Throws while playing. | `{ nodeId?, nodeName?, newName }` | updated summary |
| `delete_node` | Remove objects of the graph (and descendants) like its "Remove" action: what depends on them too, gizmo/inspector/camera preview reset, one undo step. Refuses the ClusteredLightContainer, and throws while playing. | `{ nodeId?, nodeName?, nodeIds?: string[] }` | `{ deleted: true }` |
| `clone_node` | Clone an object of the graph with its children like its "Clone" action (`cloneNode`: unique ids), undoable. Geometries and materials are shared unless asked. Throws while playing. | `{ nodeId?, nodeName?, name?, cloneMaterial?: boolean, cloneGeometry?: boolean }` | summary of the clone |
| `select_node` | Select/focus an object of the graph in the editor (UX only). | `{ nodeId?, nodeName? }` | `{ selected: true }` |
| `get_selected_nodes` | Get the nodes currently selected by the user in the editor graph. Use for "the selected node(s)" requests (e.g. instantiate the selected node to build a forest). | `{}` | `{ count, nodes: nodeSummary[] }` |

### Meshes

| endpoint | description | input | output |
|---|---|---|---|
| `create_primitive_mesh` | Create a primitive. Reuse `editor/src/project/add/mesh.ts`. | `{ type: "box"|"sphere"|"ground"|"plane"|"cylinder"|"capsule"|"torus"|"torusknot"|"skybox"|"empty", name?, parentId?, position?, options?: object }` | created node summary (incl. `id`) |
| `create_instance` | Create InstancedMesh(es) from a source mesh. **Must use `editor/src/tools/mesh/instance.ts` `createMeshInstance`** (not raw `mesh.createInstance`) so each instance gets a real `id`/`uniqueId`, copied transform/visibility/enabled, and collision/shadow wiring — otherwise the inspector shows no properties. Defaults each instance's parent to the **source mesh's parent**; `parentId` overrides. | `{ sourceNodeId?, sourceNodeName?, name?, count?: number, parentId?, transforms?: [{position?,rotation?,scaling?}] }` | `{ instances: [nodeSummary] }` |
| `clone_mesh` | Clone a mesh alone, without its children (see `clone_node`), with its own id. `cloneGeometry=false` shares geometry (spec: clone only when material must differ). | `{ sourceNodeId?, sourceNodeName?, name?, cloneGeometry?: boolean }` | created node summary |
| `set_mesh_material` | Assign an existing material to a mesh. | `{ nodeId?, nodeName?, materialId }` | updated node summary |
| `set_mesh_visibility` | Visibility/enabled toggles. | `{ nodeId?, nodeName?, isVisible?, isEnabled?, visibility?: number }` | updated node summary |
| `set_mesh_physics` | Add/update/remove a Havok physics body (gameplay). Mirrors `editor/src/editor/layout/inspector/mesh/physics.tsx`: creates a `PhysicsAggregate` with `getPhysicsShapeForMesh` default, sets `body.disableSync=true`. `motionType` static/dynamic/animated; `shapeType` box/sphere/capsule/cylinder/mesh; mass on body mass properties; friction/restitution on shape material. | `{ nodeId?, nodeName?, enabled?: boolean, mass?, motionType?, shapeType?, friction?, restitution? }` | node summary + `{ physics }` |
| `get_mesh_bounding_info` | Bounding box in local & world space + whole-hierarchy world bounds (for scattering/placement). | `{ nodeId?, nodeName? }` | `{ local:{min,max,center,size}, world:{min,max,center,size}, hierarchyWorld:{min,max,size} }` |

### Decals

Decals are meshes built with `MeshBuilder.CreateDecal` (`localMode`, `cullBackFaces`), parented to the mesh they are projected on, with `metadata.decal = { angle, sizeX, sizeY, sizeZ, meshId, position, normal }` — the same shape as the decals painted with the editor's decals tool (`editor/src/editor/layout/inspector/decals/decals.tsx`), so the mesh inspector's Decal section edits them and saving merges the static decals of each material (`editor/src/project/save/decals.ts`). Editor side: `editor/src/mcp/meshes/decals.ts`.

| endpoint | description | input | output |
|---|---|---|---|
| `create_decal` | Project a decal on a mesh. The material is a scene material (`materialId`/`materialName`) or a `.material` asset (`materialAssetPath`, loaded like the decals tool does); its `zOffset` becomes -3 when 0. `position`/`normal` are in world space (cm); without `normal`, rays are cast towards `position` from the active camera and along each axis, and the hit on the target closest to `position` gives the point and the face normal used. Default size `[100,100,100]`. | `{ targetNodeId?, targetNodeName?, materialId?, materialName?, materialAssetPath?, position: [x,y,z], normal?: [x,y,z], size?: [w,h,depth?], angle?: number, name? }` | node summary + `{ decal }` |
| `update_decal` | Rebuild a decal's geometry with a new size/angle/position/normal on the same mesh (values not given are kept). Fails for decals merged at save time (no `meshId`). | `{ nodeId?, nodeName?, position?, normal?, size?, angle? }` | node summary + `{ decal }` |

### Lights & shadows

| endpoint | description | input | output |
|---|---|---|---|
| `create_light` | Create a light. Reuse `editor/src/project/add/light.ts`. | `{ type: "directional"|"point"|"spot"|"hemispheric", name?, parentId?, position?, direction?, color?: [r,g,b], intensity?, range?, angle? }` | created node summary |
| `set_light_shadows` | Enable/disable a shadow generator on a light + config. `generatorType: "cascaded"` uses a `CascadedShadowGenerator` (directional lights only; best for large outdoor scenes). A light of the ClusteredLightContainer has no generator: its shadows are enabled in the container (`light.metadata.shamash`), and only `mapSize` and `darkness` apply. | `{ nodeId?, nodeName?, enabled: boolean, generatorType?: "classic"|"cascaded", mapSize?, numCascades?, lambda?, useBlurExponentialShadowMap?, darkness? }` | updated light summary |
| `remove_light_shadows` | Remove the shadow generator from a light, or disable its shadows in the ClusteredLightContainer (stops casting shadows). | `{ nodeId?, nodeName? }` | updated light summary |
| `create_clustered_light_container` | Create the scene's ClusteredLightContainer (if not present). | `{}` | node summary |
| `add_light_to_clustered_container` | Move a point/spot light into the ClusteredLightContainer (spec §performance). Throws if the light has a shadow generator. | `{ nodeId?, nodeName? }` | updated summary |
| `remove_light_from_clustered_container` | Remove a light from the ClusteredLightContainer; it returns to the scene as a regular light. | `{ nodeId?, nodeName? }` | updated summary |

### Cameras

| endpoint | description | input | output |
|---|---|---|---|
| `create_camera` | Create a camera. Reuse `editor/src/project/add/camera.ts`. `options` are set last, like `set_node_properties` (dotted paths): `fov`, `minZ`, `maxZ`, and `alpha`, `beta`, `radius` for an arcrotate camera. | `{ type: "free"|"arcrotate"|"universal", name?, position?, target?, options?: object }` | created node summary |
| `set_active_camera` | Set the scene active camera. Routes through the preview's camera switch so per-camera post-processes are saved/restored. | `{ nodeId?, nodeName? }` | `{ activeCamera }` |

### Camera post-processes / rendering pipelines

Per-camera effects. **Post-processes are per-camera**, so configuring one switches the editor's active camera to the target camera (so the effect attaches to it and is exported for runtime). Supported `type`s: `default` (DefaultRenderingPipeline: bloom, tone mapping, FXAA, image processing, vignette, DOF, chromatic aberration, grain, sharpen, glow, color grading/curves), `ssao`, `ssr`, `motionBlur`, `vls`, `taa`. Editor side: `editor/src/mcp/rendering/post-process.ts` reuses `editor/src/editor/rendering/*` (`get*`/`create*`/`dispose*`/`serialize*`/`parse*`) + `saveRenderingConfigurationForCamera`, and the preview's new public `switchToCamera(camera)`.

| endpoint | description | input | output |
|---|---|---|---|
| `get_camera_post_processes` | Read all post-process configs for a camera (live if active, else the camera's saved config; null when disabled). | `{ nodeId?, nodeName? }` | `{ camera, cameraId, isActive, postProcesses: { default, ssao, ssr, motionBlur, vls, taa } }` |
| `set_camera_post_process` | Enable/disable + customize a post-process for a camera (switches active camera first). Properties are the flat serialized keys of the corresponding pipeline. | `{ nodeId?, nodeName?, type, enabled?: boolean, properties?: object }` | `{ camera, type, enabled, config }` |

### Materials & textures

| endpoint | description | input | output |
|---|---|---|---|
| `list_materials` | All materials in scene/project (incl. `.material` assets). | `{}` | `{ materials: [{ id, name, className, path? }] }` |
| `list_material_types` | Catalog of creatable material types incl. the Materials Library (sky, grid, normal, water, lava, triplanar, cell, fire, gradient), each with `use` + `keyProperties` (settable via `set_material_properties`). Static catalog in `editor/src/mcp/materials/materials.ts`. | `{}` | `{ types: [{ type, className, library, use, keyProperties[] }] }` |
| `create_material` | Create a material (incl. Materials Library types like SkyMaterial). Reuse `editor/src/project/add/material.ts`. Persist as a `.material` asset so it appears in the assets browser. | `{ type: "pbr"|"standard"|"sky"|"grid"|"normal"|"water"|"lava"|"triplanar"|"cell"|"fire"|"gradient"|"node", name?, folder?: string }` | `{ id, name, path }` |
| `set_material_properties` | Deep property set by dotted path (`albedoColor`, `metallic`, `roughness`, `emissiveColor`, `alpha`, `wireframe`, `diffuseColor`, …). Coerce `[r,g,b]`→Color3. | `{ materialId, properties: { [path]: value } }` | updated material summary |
| `assign_texture_to_material` | Load a texture asset and assign it to a material channel. | `{ materialId, channel: "albedoTexture"|"bumpTexture"|"metallicTexture"|"emissiveTexture"|"diffuseTexture"|"opacityTexture"|..., texturePath }` | updated material summary |
| `set_environment_texture` | Set scene environment/skybox from a `.env`/`.hdr` cube texture asset. | `{ texturePath, createSkybox?: boolean }` | `{ ok: true }` |

### Assets browser

| endpoint | description | input | output |
|---|---|---|---|
| `list_assets` | List project assets, optionally filtered by type. Include whether an `editor_preview.png` exists for the containing folder. | `{ type?: "texture"|"cube-texture"|"mesh"|"sound"|"material"|"particle"|"json"|"navmesh"|"cinematic", folder?: string }` | `{ assets: [{ name, path, type, hasPreview }] }` |
| `get_asset_preview` | Return the folder `editor_preview.(png/jpg/bmp)` or a generated thumbnail as base64 (image tool). | `{ path }` | `{ imageBase64, mimeType }` |
| `instantiate_mesh_asset` | Load a mesh asset (`.glb/.gltf/.babylon/.fbx`) into the scene = drag'n'drop equivalent (auto x100 scale for glTF per spec). Reuse `editor/src/editor/layout/preview/import/*`. A single imported root is linked to its asset (`metadata.editorSourceAsset`) so it is imported again in place when the asset changes. | `{ path, name?, parentId?, position? }` | `{ rootNodeId, createdNodes: [nodeSummary] }` |
| `import_asset` | Copy a file from anywhere on disk into `assets/` (or `assets/<folder>`). Never replaces an existing asset unless `overwrite` (a free name is used instead); the external buffers/images of a `.gltf` are copied with it in a folder of their own. Replacing an asset reloads the scene elements using it. | `{ sourcePath, folder?, name?, overwrite? }` | `{ path, absolutePath, resources: string[], reloaded }` |
| `reload_asset` | Reload the scene elements created from an asset modified on disk: textures (image assets), node particle systems (`.npss`), the material of a `.material`, `.gui`, links to a `.scene`, hierarchies linked by `instantiate_mesh_asset`. The assistant also does it automatically for files changed under `assets/` (see `editor/src/tools/assets/reload.ts`). | `{ path }` | `{ path, type, reloaded }` |

### Particle systems

| endpoint | description | input | output |
|---|---|---|---|
| `list_particle_assets` | List `.npss` node particle system assets. | `{}` | `{ assets: [{ name, path }] }` |
| `instantiate_particle_system` | Instantiate a `.npss` asset / create a default one in the scene. | `{ path?, name?, emitterNodeId?, position? }` | created summary |

### Sounds (audio ambience & spatial sound — required by prompts: "sounds of nature", "people talking in the market place")

Audio is authored as `SoundNode`s in the scene graph (a `TransformNode` subclass; `editor/src/editor/nodes/sound.ts`). A `SoundNode` wraps a Babylon `StaticSound` loaded from a project sound asset via `setSoundAbsolutePath(absolutePath)`. Persisted/serialized properties: `soundRelativePath`, `volume` (0..1), `isSpatial` (3D positional sound attached to the node's transform), `autoUpdateSpatial`, `maxDistance`, `distanceModel` (`"linear"|"inverse"|"exponential"`), `panningModel` (`"HRTF"|"equalpower"`). Spatial sounds are positioned by the node's transform, so parent/position the SoundNode where the sound should emit (e.g. a fountain, a market stall). Reuse `editor/src/editor/nodes/sound.ts` `SoundNode` + `setSoundAbsolutePath`; mirror `editor/src/project/add/sound.ts` / `editor/src/editor/layout/preview/import/sound.ts` for graph refresh + selection. `list_assets` already supports `type: "sound"`.

| endpoint | description | input | output |
|---|---|---|---|
| `list_sound_assets` | List `.mp3/.ogg/.wav` sound assets in the project. | `{}` | `{ assets: [{ name, path }] }` |
| `create_sound` | Create a `SoundNode` in the scene from a sound asset and load it. Set `spatial: true` (default) + `parentId/parentName`/`position` for 3D positional ambience emitted at a place; `spatial: false` for a global 2D ambience/music bed. Values in editor units (cm). After creation: refresh graph, select node, set edited object. | `{ path, name?, parentId?, parentName?, position?: [x,y,z], volume?: number, spatial?: boolean, maxDistance?: number, distanceModel?: "linear"|"inverse"|"exponential", panningModel?: "HRTF"|"equalpower" }` | created node summary |
| `set_sound_properties` | Update properties of an existing `SoundNode`. Only provided fields are applied. Resolve node by id/name; throw if it is not a `SoundNode`. `forceUpdate` the inspector after. | `{ nodeId?, nodeName?, volume?, spatial?, maxDistance?, distanceModel?, panningModel?, autoUpdateSpatial? }` | updated node summary |

### Animations (animation groups — required by prompts: "idle animations", "an animation of opening", "animated meshes")

Animations live as Babylon `AnimationGroup`s on the scene (`scene.animationGroups`), visible/playable in the editor's Animation Groups inspector (`editor/src/editor/layout/inspector/scene/animation-groups.tsx`) and exported with the scene. Two sources: (1) animation groups imported with a mesh asset (e.g. a glTF character's idle/walk clips) — list and preview them; (2) keyframe animations authored by the agent (e.g. a door that swings open) — `create_animation` builds a Babylon `Animation`, wraps it in a named `AnimationGroup` via `addTargetedAnimation`, and calls `scene.addAnimationGroup`. BEHAVIOR scripts then play the right group at runtime (e.g. `scene.getAnimationGroupByName(name)?.play()` when the player is close). After mutating groups: `editor.layout.inspector.forceUpdate()` (and graph refresh where the inspector shows the scene).

For `create_animation`, infer the Babylon `ANIMATIONTYPE_*` from the resolved current value at `targetProperty` (dotted path supported, e.g. `"rotation.y"`): `number`→FLOAT, `Vector2`→VECTOR2, `Vector3`→VECTOR3, `Color3`→COLOR3, `Quaternion`→QUATERNION; fall back to the shape of the first key's `value` (number → FLOAT, `[x,y,z]` → VECTOR3). Coerce array key `value`s to the matching Vector/Color type. `loopMode`: `"cycle"|"constant"|"relative"` → `Animation.ANIMATIONLOOPMODE_*`.

| endpoint | description | input | output |
|---|---|---|---|
| `list_animation_groups` | List the scene's animation groups (imported clips + authored ones). | `{}` | `{ groups: [{ name, from, to, isPlaying, targetedAnimationCount }] }` |
| `play_animation_group` | Preview an animation group in the editor (e.g. play a character's idle clip). | `{ name, loop?: boolean (default true), speed?: number, from?: number, to?: number }` | `{ playing: true, name }` |
| `stop_animation_group` | Stop a playing animation group, or all groups when `name` is omitted. | `{ name? }` | `{ stopped: true }` |
| `create_animation` | Author a keyframe `AnimationGroup` targeting a node property (e.g. a door opening = animate `rotation.y`). Builds a Babylon `Animation` from `keys`, wraps it in a named group, adds it to the scene. | `{ nodeId?, nodeName?, name, targetProperty: string, framesPerSecond?: number (default 60), loopMode?: "cycle"|"constant"|"relative", keys: [{ frame: number, value: number | [number,number,number] }] }` | `{ name, from, to, targetedAnimationCount }` |
| `delete_animation_group` | Remove an animation group from the scene (disposes it). | `{ name }` | `{ deleted: true }` |

### Cinematics (`.cinematic` assets, edited in the Cinematic Editor)

A cinematic is a list of sequences played one after the other, each with its tracks (`tools/src/cinematic/typings.ts`). The tools edit the cinematic held by the Cinematic Editor (`editor/src/editor/layout/cinematic/editor.tsx`), never the file: the user sees the changes live, undoes them with Ctrl+Z (one step per call) and saves them. Editor side: `editor/src/mcp/cinematics/`.

- **Which cinematic**: `path`, opened when it isn't, or the last opened one. `openCinematic` (`editor/src/editor/layout/cinematic/open.tsx`) is also what the assets browser calls: a file only has one editor, a second one would miss the changes of the first and overwrite them when saved. Cinematics opened for a previous scene are ignored, their nodes are disposed.
- **Sequences** are found by name, or by index from 0 (names given by the user may not be unique).
- **Frames** are at 60 per second whatever `outputFramesPerSecond` is (`generateCinematicAnimationGroup` always uses 60), relative to the start of their sequence.
- **Tracks** are found by what they animate, so setting a track adds it or changes it. Keys, clips and events replace the ones of the track or, with `merge`, the ones at the same frames; `removeFrames` removes some. The current keys are copied, never modified: undo puts them back.
- **Keys** are `{ frame, value, tangent?, inTangent?, outTangent? }`. Two keys at the same frame are a cut (`ICinematicKeyCut`), and are described the same way. `tangent` is a preset of the curves (`applyKeyTangentMode`), computed once all the keys are set, the straight ones first. Frames are compared with a tolerance, as they are rounded when described. Quaternions also take Euler angles and have no tangents.
- **Order**: the `position` track of a node goes before its `target` one. A camera turns to its target from where it is: the other way around, it uses its previous position.
- **Refused**: `rotation` of a node that has a `rotationQuaternion` (it has no effect), the lights of the ClusteredLightContainer (`parseCinematic` of the editor doesn't find them when the file is opened), a post-process the active camera doesn't have, and any change while the game plays (undo is disabled, `assertNotPlaying`).
- Editing doesn't move the scene: `set_cinematic_time` does, like the tracker.
- **Missing tracks**: the editor drops the tracks whose node isn't in the scene when it opens a file. Opening and reading report them (`missingTrackCount`, `warning`): saving would lose them. The tracks of the post-processes are kept even when the active camera doesn't have them, they are just not previewed.

| endpoint | description | input | output |
|---|---|---|---|
| `create_cinematic` | Create the asset under `assets/` (free name) and open it. | `{ name, folder?, sequences?: string[], outputFramesPerSecond? }` | description |
| `open_cinematic` | Show a cinematic in the Cinematic Editor. | `{ path? }` | description |
| `get_cinematic` | Read a cinematic as it is edited, or the file without opening it. Tracks are summarized, except the ones of the given `sequence`. `view` is what the user has in front of them (`null` when not open). Allowed while the game plays. | `{ path?, sequence? }` | description with `tracks` |
| `save_cinematic` | Save it, after the user confirms it in a dialog (`showConfirm`), like `save_scene`. Declining is not an error. | `{ path? }` | `{ saved: true, path }` or `{ saved: false, message }` |
| `create_cinematic_sequence` | Add an empty sequence. | `{ path?, name, index? }` | cinematic with its sequences |
| `update_cinematic_sequence` | Rename and/or move a sequence. | `{ path?, sequence, name?, index? }` | cinematic with its sequences |
| `delete_cinematic_sequence` | Remove a sequence and its tracks. | `{ path?, sequence }` | cinematic with its sequences |
| `set_cinematic_property_track` | Animate a property (dotted path) of a node, a particle system, or a post-process of the active camera. | `{ path?, sequence, nodeId? \| nodeName? \| postProcess?: "default"\|"vls", property, keys?, merge?, removeFrames? }` | `{ path, sequence, track }` |
| `set_cinematic_animation_group_track` | Play an animation group. Clips are limited to the frames of the group. | `{ path?, sequence, animationGroup, clips?: [{ frame, startFrame?, endFrame?, speed?, repeatCount? }], weightKeys?, merge?, removeFrames? }` | `{ path, sequence, track }` |
| `set_cinematic_sound_track` | Play a `SoundNode`. | `{ path?, sequence, nodeId?, nodeName?, clips?: [{ frame, startFrame?, endFrame? }], volumeKeys?, merge?, removeFrames? }` | `{ path, sequence, track }` |
| `set_cinematic_event_track` | Raise events: `event` (for `Cinematic.onEvent`), `set-enabled`, `apply-impulse`. | `{ path?, sequence, events?: [{ frame, type, eventName?, nodeId?, nodeName?, enabled?, force?, contactPoint?, radius? }], merge?, removeFrames? }` | `{ path, sequence, track }` |
| `delete_cinematic_track` | Remove a track, by index. | `{ path?, sequence, track: number }` | `{ deleted: true, path, sequence, tracks }` |
| `set_cinematic_time` | Show the scene at a frame of a sequence, or of the whole cinematic. | `{ path?, sequence?, frame }` | `{ path, view, seconds, activeCamera }` |
| `play_cinematic` | Play the cinematic, or a sequence, from its start in the preview. | `{ path?, sequence? }` | `{ playing: true, path, sequence, durationSeconds, activeCamera }` |
| `stop_cinematic` | Stop it: the scene goes back to how it was. | `{}` | `{ playing: false }` |

### Marketplace (must be visible in editor — spec §marketplace, §important notes)

| endpoint | description | input | output |
|---|---|---|---|
| `open_marketplace` | Open the marketplace browser tab in the editor. | `{ source?: "polyhaven"|"ambientcg"|"sketchfab" }` | `{ opened: true }` |
| `search_marketplace` | Search a marketplace (driven through the editor's marketplace browser, not background APIs). | `{ source: "polyhaven"|"ambientcg"|"sketchfab", query: string, type?: "texture"|"mesh"|"cube-texture" }` | `{ results: [{ id, name, source, type, thumbnailUrl? }] }` |
| `download_marketplace_asset` | Trigger a visible download into the project via the editor marketplace browser. Shows the same bottom-right progress toast (`ImportProgress`) the UI uses, so the user sees/cancels the download. | `{ source, assetId, resolution?: string }` | `{ downloadedPath }` |

### Scripts (TypeScript behaviors)

Reference: `tools/src/script.ts` (`IScript` = `onStart`/`onUpdate`/`onStop`). Script attachment metadata lives on nodes; see `editor/src/editor/layout/inspector/script/*`. Scripts must live under `src/**`.

| endpoint | description | input | output |
|---|---|---|---|
| `list_scripts` | List TS scripts under the project `src/`. | `{}` | `{ scripts: [{ name, path }] }` |
| `create_script` | Create a new TS script with the editor's default skeleton at a path under `src/`. | `{ path, className? }` | `{ path }` |
| `read_script` | Read a script's content. | `{ path }` | `{ content }` |
| `write_script` | Overwrite/update a script's content. | `{ path, content }` | `{ path }` |
| `attach_script` | Attach a script file to a node (writes the node script metadata as the inspector does), then compile it like the inspector (`workers/script.js` compile + extract, `editor/src/mcp/scripts/values.ts`) to fill `metadata.scripts[i].values` with `computeDefaultValuesForObject`: the loader of the game throws for a script with decorated properties and no `values`. | `{ nodeId?, nodeName?, path }` | node summary + `{ script: { path, enabled, properties: [{ key, type, label, description, entityType?, assetType?, value }] } \| { compileError } }` |
| `list_attached_scripts` | List scripts attached to a node with their inspector properties (values updated the same way). | `{ nodeId?, nodeName? }` | `{ scripts: [{ path, enabled, properties \| compileError }] }` |
| `set_script_exported_value` | Set an inspector value of an attached script. The key must be a decorated property (name or label); the value is converted to the format the inspector saves: arrays for vectors/colors (also `{x,y,z}`, `#rrggbb`), key code for keymaps (`"w"`, `"Space"`), node/sound/particle system **id** or animation group **name** for entities (resolved from id or name), project-relative path for assets (extension checked), serialized texture for textures (from an image path). | `{ nodeId?, nodeName?, path, key, value }` | node summary + `{ script: { path, properties } }` |
| `detach_script` | Remove an attached script from a node. | `{ nodeId?, nodeName?, path }` | updated summary |

### Agent automation scripts (`.js` run in the editor)

Distinct from behavior scripts: these are `.js` files in a root **`agentdata/`** folder, exporting `main(editor)`, compiled+executed INSIDE the editor (reusing the "Run script" pipeline: `editor/src/tools/compile.ts` `compileScript` → `require(outfile).main(editor)`, see `editor/src/editor/layout/assets-browser/items/javascript-item.tsx`). For complex/voluminous authoring (procedural geometry, scattering, bulk edits). Editor handlers in `editor/src/mcp/scripts/editor-scripts.ts`.

| endpoint | description | input | output |
|---|---|---|---|
| `get_editor_api` | Reference for the `editor` mediator object (scene at `editor.layout.preview.scene`, graph/inspector/assets/console, conventions) + the `main(editor)` skeleton + a forest example. Derived from `/editor/src/editor`. | `{}` | `{ reference: string }` |
| `write_agent_script` | Write/overwrite a `.js` script under `agentdata/` (name sanitized, `.js` enforced, no `..`). Must export `main(editor)`. | `{ name, content }` | `{ path }` |
| `run_agent_script` | Compile + run an `agentdata/` script's `main(editor)` (await async). Accepts existing `name` or inline `content` (write-and-run). Refreshes graph/assets after. Returns only a primitive script result. | `{ name?, content? }` | `{ ran: true, script, result }` |

`agentdata/` and its compiled scripts (`.bjseditor/agent-scripts`) are removed by `editor/src/project/agent-data.ts` `removeAgentData`: when the AI assistant's agent finishes an answer (its work state goes back to idle), when its session stops or exits, and when a project is opened (leftovers of agents that didn't finish, like external MCP clients).
| `list_agent_scripts` | List `.js` scripts in `agentdata/`. | `{}` | `{ scripts: [{ name, path }] }` |

### Verification & utility

| endpoint | description | input | output |
|---|---|---|---|
| `get_screenshot` | Screenshot of the preview for visual verification. Reuse `editor/src/tools/scene/screenshot.ts` `getBase64SceneScreenshot`. While the game plays, the game scene is captured (the editor scene isn't rendered then). | `{ width?: number, height?: number }` | `{ imageBase64, mimeType: "image/png" }` (image tool) |
| `focus_node` | Frame the camera on a node (helps screenshots). | `{ nodeId?, nodeName? }` | `{ ok: true }` |
| `run_project` | (Optional) Start the project dev/run process. | `{}` | `{ started: true }` |
| `get_instructions` | The server-level `instructions`, as a tool. Served by the MCP server itself (no editor endpoint). For the agents that don't give the instructions of MCP servers to their model: Codex only shows its models the tools they search for, so the AI assistant tells them to call it first (`developer_instructions`, see `editor/src/editor/layout/assistant/codex.ts`). | `{}` | text: the instructions |

### Play-testing

The game played in the preview like the Play button (`editor/src/editor/layout/preview/play.tsx`: export, esbuild compile of `src/scripts.ts`, `loadScene` in a new scene with Havok). During play, `editor/src/tools/scene/play/override.tsx` forwards the `console` methods of the game and its uncaught errors (`error`/`unhandledrejection`, repeated errors logged once) to the editor console, which keeps a text history (`EditorConsole.entries`, `nextEntryId`, `getEntriesSince`). Editor handlers in `editor/src/mcp/play/play.ts`. Only `play_scene` runs the project's code: the assistant doesn't pre-approve it.

| endpoint | description | input | output |
|---|---|---|---|
| `play_scene` | Play (stopping a running game first, so scripts are compiled again), wait `durationMs` (default 2000, max 30000), report the console messages logged since. Stops the game when the scripts don't compile. | `{ durationMs? }` | `{ playing, compiled, activeCamera, fps, errors, warnings, logs }` |
| `stop_scene` | Stop the game. | `{}` | `{ playing: false, wasPlaying }` |
| `simulate_input` | Dispatch `keydown`/`keyup` (with legacy `keyCode`) and `pointermove`/`pointerdown`/`pointerup` events on the canvas: keys held for `durationMs`, `pointerMovement` spread over it, then a click at the center. Pointer lock can't be obtained by synthetic events. | `{ keys?: string[], durationMs?, pointerMovement?: [dx, dy], click?: "left"\|"right", holdClick? }` | `{ playing, keys, durationMs, errors, logs }` |
| `inspect_play_scene` | State of the playing scene: active camera, pointer lock, playing animation groups, FPS, and world position/rotation/linear velocity of nodes looked up by id or name in the playing scene. | `{ nodeIds?, nodeNames? }` | `{ activeCamera, pointerLocked, playingAnimationGroups, fps, nodes }` |
| `get_console_logs` | Messages of the editor console, optionally since an id and filtered by level. | `{ sinceId?, levels?, limit? }` | `{ entries: [{ id, level, message, time }], nextId }` |

### Batch (spec §"Important notes")

| endpoint | description | input | output |
|---|---|---|---|
| `execute_batch` | Execute an ordered list of actions in one round-trip. Each action runs the same handler as its standalone endpoint. Stops on first error unless `continueOnError`. | `{ actions: [{ endpoint: string, data: object }], continueOnError?: boolean }` | `{ results: [{ endpoint, ok, data?, error? }] }` |

The MCP server exposes `execute_batch` as a single tool taking an array of `{ tool, arguments }`. The editor implements it by iterating `MCPEndpoints` in order. Make a single `graph.refresh()` / assets refresh at the end of the batch rather than per-action for performance.

---

## node summary shape (reused by many outputs)
```ts
{
  id: string;
  name: string;
  className: string;        // node.getClassName()
  position?: [number, number, number];
  rotation?: [number, number, number];
  scaling?: [number, number, number];
  parentId?: string | null;
  materialId?: string | null;
  isEnabled: boolean;
  isVisible?: boolean;
}
```

## Implementation notes for the editor side
- Add handler modules under `editor/src/mcp/` grouped by domain: `scene/`, `nodes/`, `meshes/`, `lights/`, `cameras/`, `materials/`, `assets/`, `particles/`, `cinematics/`, `marketplace/`, `scripts/`, plus `screenshot.ts` and `batch.ts`. Register every endpoint in the `MCPEndpoints` map in `editor/src/mcp/mcp.ts`.
- Wire `initializeMcpServer(editor)` into editor startup — it is currently defined but never called. Call it once the layout/preview scene is ready (e.g. end of `Editor.componentDidMount` in `editor/src/editor/main.tsx`, guarded so it only starts once and ideally only when MCP/experimental features are enabled).
- A shared `editor/src/mcp/tools/resolve.ts` for `resolveNode({scene,nodeId,nodeName})`, `resolveMaterial(...)`, `toNodeSummary(node)`, and Color3/Vector3 coercion keeps handlers small.
- Respect editor units (cm) and glTF auto-scale (×100) already handled by the import path — do not re-apply scaling.
- Keep handlers synchronous where the underlying editor function is sync; return Promises where async (imports, downloads, screenshots).

## Implementation notes for the MCP server side
- Keep `mcp/src/index.mts` thin; consider splitting tool registrations into `mcp/src/tools/*.mts` modules imported by `index.mts`, OR register inline grouped by domain. Each tool builds a zod `inputSchema`, calls `notifyAndGetResultFromEditor(endpoint, args)`, and maps the result to `CallToolResult`.
- Extend `mcp/src/request.mts` to also return parsed `json` and a correct `isError` derived from HTTP status, without breaking the existing `text` field.
- Add an image helper so `get_screenshot`/`get_asset_preview` return `{ type: "image", data, mimeType }`.
- Update `mcp/manifest.json` `tools` array to list every tool with a one-line description.
- Tool `title`/`description` text is the agent's only guidance — write descriptions that teach the agent the workflow & performance rules from the spec (prefer instances over clones; point and spot lights go in the clustered container; verify with screenshots; download assets via the visible marketplace; scripts go under `src/`).
- Pass server-level `instructions` to the `McpServer` constructor (2nd arg `ServerOptions`). These are surfaced to the agent once and are the place to state global guidance. The **#1 rule** must be: AUTHOR the scene with editor tools (real meshes/materials/instances/lights/cameras/particles/physics) so the user can hand-edit the result — do NOT clear the scene, create empty placeholder meshes, or generate geometry/materials/lighting/levels procedurally inside scripts. Scripts (`create_script`/`write_script`/`attach_script`) are for runtime BEHAVIOR only (input, game rules, AI, runtime spawning from already-authored assets). Then: **use `execute_batch` as much as possible** (one round-trip + one UI refresh; only split when a later action needs an earlier action's returned id), prefer instances over clones, clustered lights, cm units / glTF ×100, scripts under `src/`, physics via `set_mesh_physics`, collisions/deep props via `set_node_properties`, verify with `get_screenshot`. The script tool descriptions must reinforce "behavior only, not scene construction". The same text is returned by the `get_instructions` tool, for the agents that don't read server instructions.
```
