import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { z } from "zod";

import { callTextTool } from "./helpers.mjs";

export function registerLightTools(server: McpServer): void {
	server.registerTool(
		"create_light",
		{
			title: "Create light",
			description:
				"Create a light (directional, point, spot or hemispheric). Positions are in centimeters; `color` is `[r,g,b]` (0..1). " +
				"PERFORMANCE RULE: only the sun (a directional light with a shadow generator) and the hemispheric lights should be regular scene lights. " +
				"Every point and spot light (street lamps, decorative point lights, etc.) must be placed in the scene's ClusteredLightContainer — create it with `create_clustered_light_container` and move lights into it with `add_light_to_clustered_container`. They can cast shadows there: see `set_light_shadows`. " +
				"For a sunset, create a directional light with a warm color and tune its intensity/direction, then verify with `get_screenshot`.",
			inputSchema: z.object({
				type: z.enum(["directional", "point", "spot", "hemispheric"]).describe("The light type."),
				name: z.string().optional().describe("Name for the new light."),
				parentId: z
					.string()
					.optional()
					.describe(
						"Id of the parent node. To add a point or spot light directly under the clustered container, pass its id here or use `add_light_to_clustered_container` afterwards."
					),
				position: z.array(z.number()).length(3).optional().describe("World position `[x,y,z]` in centimeters (point/spot)."),
				direction: z.array(z.number()).length(3).optional().describe("Direction `[x,y,z]` (directional/spot/hemispheric)."),
				color: z.array(z.number()).length(3).optional().describe("Diffuse color `[r,g,b]` in 0..1."),
				intensity: z.number().optional().describe("Light intensity."),
				range: z.number().optional().describe("Range in centimeters (point/spot)."),
				angle: z.number().optional().describe("Cone angle in radians (spot)."),
			}),
		},
		async (args): Promise<CallToolResult> => callTextTool("create_light", args)
	);

	server.registerTool(
		"set_light_shadows",
		{
			title: "Set light shadows",
			description:
				"Enable or disable the shadows of a light and configure them. A regular scene light gets a shadow generator: typically used for the sun/key directional light. " +
				"A point or spot light of the ClusteredLightContainer casts shadows without one, at a much lower cost: move the light into the container first, then enable its shadows. Only `mapSize` and `darkness` apply to it. " +
				"Choose `generatorType`: 'classic' (default, works for any shadow light) or 'cascaded' to use a CascadedShadowGenerator — ideal for large outdoor scenes and a directional sun light, but ONLY valid on a directional light. " +
				"To stop a light from casting shadows, prefer `remove_light_shadows`.",
			inputSchema: z.object({
				nodeId: z.string().optional().describe("Id of the target light (preferred)."),
				nodeName: z.string().optional().describe("Name of the target light."),
				enabled: z.boolean().describe("Whether the light casts shadows."),
				generatorType: z
					.enum(["classic", "cascaded"])
					.optional()
					.describe(
						"Shadow generator type. 'classic' (default) for any shadow light; 'cascaded' (CascadedShadowGenerator) only for directional lights, best for large outdoor scenes."
					),
				mapSize: z
					.number()
					.optional()
					.describe("Shadow map resolution (e.g. 1024, 2048). In the ClusteredLightContainer: 64 to 1024, or omit it to use the resolution shared by all the lights."),
				numCascades: z.number().optional().describe("Number of cascades (cascaded only, e.g. 4). Higher gives better quality at a higher cost."),
				lambda: z.number().optional().describe("Cascade split blend factor in 0..1 (cascaded only). Closer to 1 favors logarithmic splits. Defaults to 1."),
				useBlurExponentialShadowMap: z.boolean().optional().describe("Use a blurred exponential shadow map for softer shadows."),
				darkness: z.number().optional().describe("Shadow darkness (0..1)."),
			}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("set_light_shadows", args)
	);

	server.registerTool(
		"remove_light_shadows",
		{
			title: "Remove light shadows",
			description:
				"Remove the shadows of a light, so it stops casting shadows. " +
				"A regular scene light can only be moved into the scene's ClusteredLightContainer, with `add_light_to_clustered_container`, once it has no shadow generator.",
			inputSchema: z.object({
				nodeId: z.string().optional().describe("Id of the target light (preferred)."),
				nodeName: z.string().optional().describe("Name of the target light."),
			}),
			annotations: { destructiveHint: true, idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("remove_light_shadows", args)
	);

	server.registerTool(
		"create_clustered_light_container",
		{
			title: "Create clustered light container",
			description:
				"Create the scene's ClusteredLightContainer if it does not already exist. This is the performance-friendly home for all the point and spot lights. " +
				"Create it once, then add lights with `add_light_to_clustered_container`.",
			inputSchema: z.object({}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("create_clustered_light_container", args)
	);

	server.registerTool(
		"add_light_to_clustered_container",
		{
			title: "Add light to clustered container",
			description:
				"Move a point or spot light into the scene's ClusteredLightContainer for performance (e.g. many street lights in a city scene). " +
				"The light must not have a shadow generator: call `remove_light_shadows` first if it has one. Once in the container, the light can cast shadows using `set_light_shadows`.",
			inputSchema: z.object({
				nodeId: z.string().optional().describe("Id of the light to move (preferred)."),
				nodeName: z.string().optional().describe("Name of the light to move."),
			}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("add_light_to_clustered_container", args)
	);

	server.registerTool(
		"remove_light_from_clustered_container",
		{
			title: "Remove light from clustered container",
			description:
				"Remove a light from the scene's ClusteredLightContainer. The light is automatically added back to the scene as a regular light: " +
				"to cast shadows again it needs a shadow generator (`set_light_shadows`).",
			inputSchema: z.object({
				nodeId: z.string().optional().describe("Id of the light to remove (preferred)."),
				nodeName: z.string().optional().describe("Name of the light to remove."),
			}),
			annotations: { idempotentHint: true },
		},
		async (args): Promise<CallToolResult> => callTextTool("remove_light_from_clustered_container", args)
	);
}
