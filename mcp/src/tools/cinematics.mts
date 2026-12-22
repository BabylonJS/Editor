import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { z } from "zod";

import { callTextTool } from "./helpers.mjs";

const path = z
	.string()
	.optional()
	.describe("Project-relative path of the `.cinematic` asset, e.g. `assets/intro.cinematic`. Defaults to the last cinematic opened in the Cinematic Editor.");

const sequence = z.union([z.string(), z.number()]).describe("Name of the sequence, or its index (from 0) when several sequences have the same name.");

const frame = z.number().min(0).describe("Frame in the sequence: relative to its start, 60 frames per second (frame 90 = 1.5 seconds).");

const keyValue = z.union([z.number(), z.array(z.number()).min(2).max(4)]);

const key = z.object({
	frame,
	value: keyValue.describe("Value at this frame: a number, `[x, y, z]` for a vector, `[r, g, b]` (0..1) for a color. Quaternions also take Euler angles `[x, y, z]` in radians."),
	tangent: z
		.enum(["auto", "flat", "linear"])
		.optional()
		.describe(
			"How the value goes through this key: `flat` slows down to a stop (ease in/out), `auto` goes through smoothly without stopping, `linear` keeps straight segments (constant speed, default)."
		),
	inTangent: keyValue.optional().describe("Exact slope before the key, in value per frame, as returned by `get_cinematic`. Prefer `tangent`."),
	outTangent: keyValue.optional().describe("Exact slope after the key, in value per frame, as returned by `get_cinematic`. Prefer `tangent`."),
});

const factorKeys = z.array(key);

const merge = z
	.boolean()
	.optional()
	.describe("Keep what the track already has, and only add the given elements or replace the ones at the same frames. Default false: the given elements replace everything.");

const removeFrames = z.array(z.number()).optional().describe("Frames of the elements to remove from the track. Alone, or with `merge`, the other ones are kept.");

const nodeId = z.string().optional();
const nodeName = z.string().optional();

export function registerCinematicTools(server: McpServer): void {
	server.registerTool(
		"create_cinematic",
		{
			title: "Create cinematic",
			description:
				"Create a `.cinematic` asset (an intro, a cutscene, a trailer, a camera flight, a scripted moment) and open it in the editor's Cinematic Editor, where the user watches everything you add and edits it by hand afterwards. " +
				"A cinematic is a list of SEQUENCES played one after the other. Make ONE SEQUENCE PER SHOT (going to the next sequence is a cut) and name them all right away with `sequences`. " +
				"Then fill each sequence with tracks: `set_cinematic_property_track` (cameras, nodes, lights, post-processes), `set_cinematic_animation_group_track` (clips of characters), `set_cinematic_sound_track` and `set_cinematic_event_track`. " +
				"A sequence has no explicit duration: it lasts until its last key, clip or event. Returns the description of the cinematic, with its `path`.",
			inputSchema: z.object({
				name: z.string().min(1).describe("Name of the cinematic, also used as file name, e.g. `intro`."),
				folder: z.string().optional().describe("Folder of the asset, in the assets folder of the project (e.g. `cinematics`). Defaults to the assets folder itself."),
				sequences: z
					.array(z.string())
					.optional()
					.describe('Names of the sequences, in the order they play, e.g. `["Village flyover", "Door opens", "Hero"]`. Defaults to a single one.'),
				outputFramesPerSecond: z
					.number()
					.optional()
					.describe(
						"Frames per second of the playback and of the rendered video: 24, 29.97, 30, 50 or 60 (default). It doesn't change the frames of the keys, always at 60 per second."
					),
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("create_cinematic", args)
	);

	server.registerTool(
		"open_cinematic",
		{
			title: "Open cinematic",
			description:
				"Show a `.cinematic` asset in the Cinematic Editor and describe it. `list_assets` with type `cinematic` lists the ones of the project. The tools that change a cinematic also open the one of the `path` they are given.",
			inputSchema: z.object({ path }),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("open_cinematic", args)
	);

	server.registerTool(
		"get_cinematic",
		{
			title: "Get cinematic",
			description:
				"Read a cinematic, as it is being edited when it is open in the Cinematic Editor: its duration, and its sequences with their start frame, their duration and their tracks. " +
				"The tracks are only summarized unless you give a `sequence`: its tracks then come with their keys, clips and events, in the format the `set_cinematic_*_track` tools take. Always read a sequence before changing what the user made. " +
				'`view` tells what the user has in front of them — the sequence they edit, the frame of their tracker in it and the track they selected — for requests like "add a key here" or "make this move smoother".',
			inputSchema: z.object({
				path,
				sequence: sequence.optional().describe("Name or index (from 0) of the sequence to read in detail."),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("get_cinematic", args)
	);

	server.registerTool(
		"save_cinematic",
		{
			title: "Save cinematic",
			description:
				'Save a cinematic to its `.cinematic` file. Your changes are only in the Cinematic Editor until then: the user usually reviews them and saves with "File > Save" in the Cinematic Editor. ' +
				"ONLY call it when the user asks you to save, or when you need to test the cinematic in the game (`play_scene` and the exported game play the saved file, saving the scene doesn't save the cinematics). " +
				"The editor asks the user to confirm first; when they decline, the result says so — don't save again unless they ask.",
			inputSchema: z.object({ path }),
		},
		async (args): Promise<CallToolResult> => callTextTool("save_cinematic", args)
	);

	server.registerTool(
		"create_cinematic_sequence",
		{
			title: "Create cinematic sequence",
			description:
				"Add an empty sequence (a shot) to a cinematic, at the end unless an `index` is given. Give it a name that tells what happens in it: the other tools find it by this name. Then add its tracks. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				name: z.string().min(1).describe("Name of the sequence, unique in the cinematic."),
				index: z.number().optional().describe("Place of the sequence among the other ones, from 0. Defaults to the end."),
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("create_cinematic_sequence", args)
	);

	server.registerTool(
		"update_cinematic_sequence",
		{
			title: "Update cinematic sequence",
			description: "Rename a sequence of a cinematic and/or move it among the other ones, so it plays earlier or later. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				sequence,
				name: z.string().min(1).optional().describe("New name of the sequence."),
				index: z.number().optional().describe("New place of the sequence in the cinematic, from 0."),
			}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("update_cinematic_sequence", args)
	);

	server.registerTool(
		"delete_cinematic_sequence",
		{
			title: "Delete cinematic sequence",
			description: "Remove a sequence and all its tracks from a cinematic. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({ path, sequence }),
			annotations: { destructiveHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("delete_cinematic_sequence", args)
	);

	server.registerTool(
		"set_cinematic_property_track",
		{
			title: "Set cinematic property track",
			description:
				"Animate a property in a sequence of a cinematic, with keys the user can then edit in the timelines and the curves of the Cinematic Editor. The track is added when the sequence doesn't animate this property yet, changed otherwise. " +
				"WHAT TO ANIMATE: any number, vector or color of a node or particle system (`nodeId`/`nodeName`), or of a post-process of the active camera (`postProcess`). `property` is a dotted path:\n" +
				"- Cameras (use a `universal` or `free` one): `position` and `target`, the point the camera looks at (much easier than `rotation`), and `fov` in radians (smaller = zoom in). Give the camera both `position` and `target` keys in EACH sequence, with the same two keys to keep it still.\n" +
				"- Nodes: `position`, `rotation` (radians) or `rotationQuaternion` for the imported models that use it, `scaling`, `visibility` of a mesh (0..1), `material.emissiveColor`, `intensity`/`diffuse` of a light, `emitRate` of a particle system...\n" +
				'- `postProcess: "default"`: `imageProcessing.exposure` (fade in from black = from 0 to its usual value), `depthOfField.focusDistance` (distance from the camera to the subject in centimeters × 1000), `depthOfField.fStop`, `imageProcessing.contrast`. `postProcess: "vls"`: `exposure`, `weight`, `decay`, `density`.\n' +
				"TIMING: the frames are relative to the start of the sequence, at 60 per second. Two keys at the same frame make a cut: the value jumps from the first to the second one. " +
				"To make a shot longer or shorter, send the keys of all its tracks again at their new frames, so the moves are stretched. " +
				"A value holds before its first key and after its last one, during the other sequences too: a property animated in a single shot, like `fov`, also needs a key in the other ones to have another value there. " +
				"SMOOTHNESS: without tangents, the value moves at a constant speed and turns abruptly at each key, which looks robotic. For camera moves and most motions use `tangent: flat` on the first and last keys, and `auto` on the ones between. " +
				"Positions are relative to the parent of the node, in centimeters, like in `get_node`: read the current values there to start from where things are. " +
				"Check the result with `set_cinematic_time` + `get_screenshot`. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				sequence,
				nodeId: nodeId.describe("Id of the node or particle system to animate (preferred)."),
				nodeName: nodeName.describe("Name of the node or particle system to animate."),
				postProcess: z
					.enum(["default", "vls"])
					.optional()
					.describe("Animate this post-process of the active camera instead of a node. It must be enabled with `set_camera_post_process` first."),
				property: z
					.string()
					.describe("Dotted path of the property to animate, e.g. `position`, `target`, `fov`, `rotation.y`, `material.albedoColor`, `imageProcessing.exposure`."),
				keys: z.array(key).optional().describe("Keys of the track. They replace its current keys, unless `merge` is true."),
				merge,
				removeFrames,
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("set_cinematic_property_track", args)
	);

	server.registerTool(
		"set_cinematic_animation_group_track",
		{
			title: "Set cinematic animation group track",
			description:
				"Choose when a sequence of a cinematic plays an animation group: the clips imported with a character or an object (idle, walk, open...), or a group made with `create_animation`. `list_animation_groups` gives their names and frames. The track is added when the sequence doesn't play this group yet. " +
				"Most clips move the bones in place: also move the root of the character with `set_cinematic_property_track` on its `position`, at the speed of its steps. " +
				"To blend two groups of the same character (from walk to idle), overlap their clips and give them opposite `weightKeys`. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				sequence,
				animationGroup: z.string().describe("Name of the animation group, from `list_animation_groups`."),
				clips: z
					.array(
						z.object({
							frame,
							startFrame: z.number().optional().describe("First frame of the animation group to play. Defaults to its first one."),
							endFrame: z.number().optional().describe("Last frame of the animation group to play. Defaults to its last one."),
							speed: z.number().optional().describe("Playback speed (default 1). 0.5 makes it last twice as long, a negative speed plays it backward."),
							repeatCount: z.number().int().min(0).optional().describe("Number of times it plays again after the first one, for the looping clips (default 0)."),
						})
					)
					.optional()
					.describe("When the group plays. They replace the current clips of the track, unless `merge` is true."),
				weightKeys: factorKeys.optional().describe("Keys of the weight of the group (0..1), to blend it with the other ones. At least two keys; always 1 by default."),
				merge,
				removeFrames,
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("set_cinematic_animation_group_track", args)
	);

	server.registerTool(
		"set_cinematic_sound_track",
		{
			title: "Set cinematic sound track",
			description:
				"Choose when a sequence of a cinematic plays a sound of the scene: music, voice, effects. The sound must exist in the scene: add it with `create_sound` (`spatial: false` for music and voices). The track is added when the sequence doesn't play this sound yet. " +
				"A clip longer than the other tracks makes the sequence last longer: cut it with `endFrame`. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				sequence,
				nodeId: nodeId.describe("Id of the sound node to play (preferred)."),
				nodeName: nodeName.describe("Name of the sound node to play."),
				clips: z
					.array(
						z.object({
							frame,
							startFrame: z.number().optional().describe("Where the sound starts in its file, in frames (60 per second). Defaults to 0."),
							endFrame: z.number().optional().describe("Where the sound stops in its file, in frames (60 per second). Defaults to its end."),
						})
					)
					.optional()
					.describe("When the sound plays. They replace the current clips of the track, unless `merge` is true."),
				volumeKeys: factorKeys.optional().describe("Keys of the volume (0..1), to fade the sound in or out. At least two keys; always 1 by default."),
				merge,
				removeFrames,
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("set_cinematic_sound_track", args)
	);

	server.registerTool(
		"set_cinematic_event_track",
		{
			title: "Set cinematic event track",
			description:
				"Set the events of a sequence of a cinematic, raised when the playback reaches their frame. Types: " +
				"`set-enabled` shows or hides a node (characters or props that are only in some shots), " +
				"`event` notifies the scripts of the game with a name, received with `cinematic.onEvent(eventName, callback)` (start the dialog, shake the camera, give the control back to the player), " +
				"`apply-impulse` pushes a physics mesh, or all the ones closer than `radius` to `contactPoint` (an explosion). The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				sequence,
				events: z
					.array(
						z.object({
							frame,
							type: z.enum(["event", "set-enabled", "apply-impulse"]),
							eventName: z.string().optional().describe("`event` only: name given to the scripts."),
							nodeId: nodeId.describe("Id of the node to show or hide, or of the mesh that gets the impulse (omit it to push all the physics meshes)."),
							nodeName: nodeName.describe("Name of this node, when its id is not known."),
							enabled: z.boolean().optional().describe("`set-enabled` only: true to show the node, false to hide it."),
							force: z.array(z.number()).length(3).optional().describe("`apply-impulse` only: force `[x, y, z]`, multiplied by the distance to the contact point."),
							contactPoint: z
								.array(z.number())
								.length(3)
								.optional()
								.describe("`apply-impulse` only: world position `[x, y, z]` the impulse comes from, in centimeters."),
							radius: z
								.number()
								.optional()
								.describe("`apply-impulse` only: distance to the contact point over which the meshes are not pushed. Default 0: no limit."),
						})
					)
					.optional()
					.describe("Events of the sequence. They replace its current events, unless `merge` is true."),
				merge,
				removeFrames,
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("set_cinematic_event_track", args)
	);

	server.registerTool(
		"delete_cinematic_track",
		{
			title: "Delete cinematic track",
			description:
				"Remove a track from a sequence of a cinematic. The indices of the tracks after it change: the result lists the remaining ones. The user can undo it with Ctrl+Z.",
			inputSchema: z.object({
				path,
				sequence,
				track: z.number().int().min(0).describe("Index of the track in the sequence, from `get_cinematic`."),
			}),
			annotations: { destructiveHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("delete_cinematic_track", args)
	);

	server.registerTool(
		"set_cinematic_time",
		{
			title: "Set cinematic time",
			description:
				"Show the scene as it is at a frame of a cinematic, to check it with `get_screenshot`: it moves the tracker of the Cinematic Editor like the user does. Screenshots show what the ACTIVE camera sees: call `set_active_camera` with the camera of the cinematic first. " +
				"Check the start, the middle and the end of each sequence, and call it again after changing keys. " +
				"The animated nodes really move in the scene: finish with frame 0 so it is left as the cinematic starts. Events are not raised: the nodes they hide are still visible.",
			inputSchema: z.object({
				path,
				sequence: sequence.optional().describe("Name or index (from 0) of the sequence the frame is relative to. Omit it for a frame of the whole cinematic."),
				frame: z.number().min(0).describe("Frame to show: relative to the start of the sequence, or of the cinematic without `sequence` (60 per second)."),
			}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("set_cinematic_time", args)
	);

	server.registerTool(
		"play_cinematic",
		{
			title: "Play cinematic",
			description:
				"Play a cinematic, or one of its sequences, from its start in the preview of the editor, with its sounds and events: to show the result to the user. They see it through the active camera: call `set_active_camera` with the camera of the cinematic first. " +
				"To check it yourself, use `set_cinematic_time` + `get_screenshot` instead. The scene goes back to how it was when the cinematic is stopped, with `stop_cinematic` or by the user.",
			inputSchema: z.object({
				path,
				sequence: sequence.optional().describe("Name or index (from 0) of the sequence to play. Omit it to play the whole cinematic."),
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("play_cinematic", args)
	);

	server.registerTool(
		"stop_cinematic",
		{
			title: "Stop cinematic",
			description: "Stop the cinematic playing in the preview of the editor (started with `play_cinematic` or by the user).",
			inputSchema: z.object({}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("stop_cinematic", args)
	);
}
