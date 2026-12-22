import { pathExists } from "fs-extra";
import { join, parse } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { ipcMain, net, protocol } from "electron";

/**
 * Defines the public directories of the projects being played, by the id of the web contents of the window that plays them.
 * While a project is played, a file asked for by a path from the root of the site of the game ("/scene/...", "/sounds/...")
 * is looked for in its public directory, like the server of the game would: those paths resolve to the root of the drive
 * in the editor, whatever made the request (fetch, XMLHttpRequest, images, sounds, workers).
 */
const playedPublicDirectories = new Map<number, string>();

let fileProtocolHandled = false;

ipcMain.on("editor:play-public-directory", (event, publicDirectory: string | null) => {
	const id = event.sender.id;

	if (publicDirectory) {
		if (!playedPublicDirectories.has(id)) {
			event.sender.once("destroyed", () => {
				playedPublicDirectories.delete(id);
				updateFileProtocolHandler();
			});
		}

		playedPublicDirectories.set(id, publicDirectory);
	} else {
		playedPublicDirectories.delete(id);
	}

	updateFileProtocolHandler();

	event.returnValue = true;
});

function updateFileProtocolHandler(): void {
	if (playedPublicDirectories.size && !fileProtocolHandled) {
		protocol.handle("file", (request) => handleFileRequest(request));
		fileProtocolHandled = true;
	} else if (!playedPublicDirectories.size && fileProtocolHandled) {
		protocol.unhandle("file");
		fileProtocolHandled = false;
	}
}

async function handleFileRequest(request: Request): Promise<Response> {
	try {
		const path = fileURLToPath(request.url);

		if (!(await pathExists(path))) {
			const pathFromRoot = path.substring(parse(path).root.length);

			for (const publicDirectory of playedPublicDirectories.values()) {
				const publicPath = join(publicDirectory, pathFromRoot);
				if (await pathExists(publicPath)) {
					return net.fetch(pathToFileURL(publicPath).toString(), { bypassCustomProtocolHandlers: true });
				}
			}
		}
	} catch (e) {
		// Not a path: the request is handled as usual.
	}

	return net.fetch(request, { bypassCustomProtocolHandlers: true });
}
