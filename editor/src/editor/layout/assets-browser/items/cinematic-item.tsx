import { ReactNode } from "react";

import { FaFilm } from "react-icons/fa";

import { openCinematic } from "../../cinematic/open";

import { AssetsBrowserItem } from "./item";

export class AssetBrowserCinematicItem extends AssetsBrowserItem {
	/**
	 * @override
	 */
	protected getIcon(): ReactNode {
		return <FaFilm size="64px" />;
	}

	/**
	 * @override
	 */
	protected async onDoubleClick(): Promise<void> {
		await openCinematic(this.props.editor, this.props.absolutePath);
	}
}
