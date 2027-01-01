# Runtime helpers

Functions and types exported by `babylonjs-editor-tools` besides the decorators. They are used from scripts
(usually in `onStart`/`onUpdate`) or from the app bootstrap.

---

## Finding and attaching scripts

```ts
getScriptByClassForObject(object, ScriptClass): InstanceType<ScriptClass> | null
getAllScriptsByClassForObject(object, ScriptClass): InstanceType<ScriptClass>[]
applyScriptOnObject(object, ScriptClass, scene?): InstanceType<ScriptClass>
```

- `getScriptByClassForObject` returns the instance of the script of that class attached to the given object
  (a mesh, a transform node, the scene...). Use it to talk to the script of a specific object; use
  `@componentFromScene` for a script that exists once in the scene.
- `applyScriptOnObject` attaches a script **at runtime** (e.g. to a mesh spawned by code) and returns its
  instance. `onStart` runs before the next frame and `onUpdate` every frame, both without arguments. There are no
  editor values for this object: `@visibleAs*` properties keep their initializers.
- `scriptsDictionary` (`Map<object, registered scripts>`) holds every script instance by object.

```ts
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { applyScriptOnObject, getScriptByClassForObject, nodeFromScene } from "babylonjs-editor-tools";

import DoorComponent from "./door";
import EnemyAIComponent from "./enemy-ai";

export default class LevelComponent {
    @nodeFromScene("Door")
    private _door: Mesh | null = null;

    public constructor(public mesh: Mesh) {}

    public onStart(): void {
        getScriptByClassForObject(this._door, DoorComponent)?.open();

        const enemy = this.mesh.clone("enemy", null)!;
        applyScriptOnObject(enemy, EnemyAIComponent);
    }
}
```

## Cinematics

A `.cinematic` asset (made in the editor's cinematic editor) is linked with `@visibleAsAsset("cinematic", ...)`,
which gives the raw data. Turn it into a playable `Cinematic` (an `AnimationGroup` that also raises the events
of the cinematic):

```ts
parseCinematic(data: ICinematic, scene: Scene): ICinematic
generateCinematicAnimationGroup(cinematic: ICinematic, scene: Scene, options?: { ignoreSounds?: boolean }): Cinematic
```

```ts
const cinematic = generateCinematicAnimationGroup(parseCinematic(this._intro, scene), scene);
cinematic.onEvent("explosion", () => this._shakeCamera());
cinematic.onAnimationGroupEndObservable.addOnce(() => this._startGame());
cinematic.play();
```

## Sprites

- `playSpriteAnimationFromName(sprite, animationName, onAnimationEnd?)` plays an animation defined on the sprite
  in the editor.
- Types: `ISpriteAnimation` (`{ name, from, to, loop, delay }`), `SpriteManagerNode` and `SpriteMapNode` (the
  transform nodes holding a sprite manager / sprite map in the editor).

```ts
playSpriteAnimationFromName(this.sprite, "run", () => playSpriteAnimationFromName(this.sprite, "idle"));
```

## Sounds

Sounds placed in the editor are `SoundNode`s (transform nodes, retrieved with `@soundFromScene` or
`@visibleAsEntity("sound", ...)`):

| Member | Description |
| --- | --- |
| `play(options?)`, `pause()`, `resume()`, `stop(options?)` | Playback. |
| `isPlaying()`, `isPaused()`, `isStopped()` | State. |
| `volume`, `setVolume(volume, rampOptions?)` | Volume, optionally with a fade. |
| `playbackRate` | Speed / pitch. |
| `setSoundSpatial(spatial)` | Toggles 3D positioning (async). |
| `onSoundLoadedObservable` | Notified once the sound is loaded. |

## Post-processes

The post-processes configured in the editor are created by `loadScene` for the active camera. Get them to change
them at runtime:

`getDefaultRenderingPipeline()`, `getSSAO2RenderingPipeline()`, `getSSRRenderingPipeline()`,
`getTAARenderingPipeline()`, `getMotionBlurPostProcess()`, `getVLSPostProcess()`,
`getVolumetricLightingRenderingPipeline()` — each returns `null` when that effect is not enabled.

```ts
const pipeline = getDefaultRenderingPipeline();
if (pipeline) {
    pipeline.depthOfFieldEnabled = true;
}
```

After switching to another camera, `applyRenderingConfigurationForCamera(camera, rootUrl, options?)` applies the
post-processes saved for that camera (`options` like `postProcessConfiguration` of `loadScene`).

## Shadows of the clustered lights

`loadScene` puts the lights that have "Is Clustered Lighting Enabled" in a `Shamash`: the `ClusteredLightContainer`
of Babylon.js whose point and spot lights cast shadows when "Generates Shadows" is enabled in the editor. What
moves, appears or disappears is followed automatically. To change them at runtime:

```ts
const shamash = scene.lights.find(isShamash);
if (shamash) {
    setShamashLightConfiguration(shamash.lights[0], { generateShadows: true, resolution: 256 });
    setShamashShadowCaster(mesh, false); // This mesh doesn't cast shadows anymore.

    shamash.shadowsConfiguration.filteringQuality = ShamashFilteringQuality.Low;
    shamash.shadowsConfiguration.movingShadows = false;
}
```

A light created at runtime is added using `shamash.addLight(light)`. `shamash.shadows?.statistics` tells what the
shadows use, `shamash.refreshShadows()` is needed only after modifying in place the vertices of a mesh that doesn't
move, and `await shamash.whenShadowsReadyAsync()` waits for the shadows of lights enabled at runtime to be ready.

The volumetric lighting of these lights is stopped by their shadows as well, when "Occluded By Geometry" is enabled on them.

The tiles and slices of the container come from the scene: "Configure Automatically", in its inspector, computes them. When
`horizontalTiles`, `verticalTiles` or `depthSlices` are set by hand, also set `shamash.lightCutoff` (`0.005` for example): the
light under which a light is considered not to light anything anymore. Without it the lights are put in the tiles by their
`range`, past which they still light the materials that use the physical falloff, and they are cut at the edges of the tiles.

## Physics ragdolls

A `.ragdoll` asset (made in the editor's ragdoll editor) is linked with `@visibleAsAsset("ragdoll", ...)` as an
`IRagDollConfiguration`. Create the Babylon.js `Ragdoll` with its `runtimeConfiguration`, then call
`applyRagdollJointLimits`: Babylon.js stores the joint limits but never applies them.

```ts
const ragdoll = new Ragdoll(skeleton, rootTransformNode, this._ragdoll.runtimeConfiguration);
applyRagdollJointLimits(ragdoll, this._ragdoll.runtimeConfiguration);
ragdoll.ragdoll(); // When the character dies.
```

## Navigation meshes

`@visibleAsAsset("navmesh", ...)` gives a `RecastNavigationHelper`: a `RecastNavigationJSPluginV2` (paths,
crowd agents) with `refreshObstacles()` to update the obstacles after moving them. It needs
`@recast-navigation/core` and `@recast-navigation/generators` in the dependencies of the project.

## Decals

Decals painted in the editor (or created by an agent with the `create_decal` MCP tool) are meshes projected on
other meshes. The static ones are merged per material when the scene is saved.

- `isDecalMesh(mesh)` tells if a mesh is a decal.
- `setStaticDecalsEnabled(enabled, scene)` shows or hides the static decals — e.g. to save draw calls on
  low-end devices.

## Textures, materials & performance

- `forceCompileAllSceneMaterials(scene)` compiles the shaders of all materials up front, to avoid hitches the
  first time an object is seen.
- `loadMaterialFromFile(rootUrl, "assets/materials/metal.material", scene)` loads a `.material` asset.
- Compressed textures generated by the editor, enabled before `loadScene`:
  - `.ktx2` textures: `setUseKtx2CompressedTextures(true)` loads them instead of the original images.
  - Per-GPU-format `.ktx` textures (`-dxt.ktx`, `-astc.ktx`, `-etc2.ktx`...): `configureEngineToUseCompressedTextures(engine)`,
    and `addExcludedCompressedTexture(engine, url)` to keep a texture uncompressed.

## Offline assets database

Cache the assets of the exported scenes in IndexedDB so the game loads faster (and offline) after the first
visit:

```ts
setupOfflineProvider("my-game"); // Before loading: Babylon.js reads the files from the database.

await preloadAssetsToDatabase("my-game", "/scene/", {
    scenesFilter: ["menu.babylon"], // Only the scenes needed first.
    onProgress: (progress) => console.log(progress),
});
```

`preloadAssetsToDatabase` reads the `scenes-used-files.json` generated with the exported scenes.
`createAndOpenDatabase(name, urlToScene)` opens the database directly.

## Type guards

`isMesh`, `isInstancedMesh`, `isAbstractMesh`, `isTransformNode`, `isNode`, `isLight` (and `isPointLight`,
`isDirectionalLight`, `isSpotLight`, `isHemisphericLight`), `isCamera`, `isScene`, `isTexture`, `isSprite`,
`isSpriteManagerNode`, `isSoundNode`, `isAnyParticleSystem`, `isParticleSystem`, `isGPUParticleSystem`,
`isShadowGenerator`, `isClusteredLightContainer`, `isShamash`, … — useful in scripts that accept any object.
