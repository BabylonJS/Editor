import type { Metadata } from "next";

import { CodeBlock, CustomLink, DocPage, DocHeading, DocVideo } from "../../components";
import { getDocMetadata } from "../../config";

import { ciExample, draco, dracoPositionBits, installing, pack, packageJson, setupDracoDecoderInstance, setupDracoDecoderUrls } from "./scripts";

export const metadata: Metadata = getDocMetadata("/documentation/deploying/babylonjs-editor-cli");

export default function UsingBabylonJSEditorCLIPage() {
	return (
		<DocPage>
			<DocHeading level={2}>Introduction</DocHeading>

			<p>
				The Babylon.js Editor provides a package named <b>babylonjs-editor-cli</b> that can be installed as a dependency of a project. This package provides a command line
				interface (CLI) to generate all necessary assets and files in the <b>public/scene</b> folder without having to open the editor application.
				<br />
				In other words, it allows you to generate all necessary assets in your own <b>CI/CD pipeline</b>.
			</p>

			<p>
				The package is available on NPM <CustomLink href="https://www.npmjs.com/package/babylonjs-editor-cli">here</CustomLink>.
			</p>

			<div className="flex flex-col gap-2">
				<p>The goal of this CLI is to:</p>

				<ul className="list-disc pl-6 space-y-1">
					<li>
						generate all <b>.babylon</b> scenes.
					</li>
					<li>
						generate all necessary assets including down-scaled and <CustomLink href="/documentation/advanced/compressing-textures">compressed textures</CustomLink>.
					</li>
					<li>
						collect all <CustomLink href="/documentation/basics/adding-scripts">scripts attached to entities</CustomLink> in order to bundle them properly.
					</li>
				</ul>
			</div>

			<DocHeading level={2}>Installing babylonjs-editor-cli</DocHeading>

			<p>
				Starting from Babylon.js Editor <b>v5.3.0</b>, the babylonjs-editor-cli package is included as a dependency of newly generated projects. Therefore, if you have
				created your project with a previous version of the editor, you will need to install it manually:
			</p>

			<CodeBlock language="bash" code={installing} />

			<p>
				Then, in your <b>package.json</b>, you can add a script to easily run the CLI:
			</p>

			<CodeBlock language="bash" code={packageJson} />

			<DocHeading level={2}>Packing project</DocHeading>

			<p>
				The babylonjs-editor-cli package provides a command named <b>pack</b> that will generate all necessary assets and files in the <b>public/scene</b> folder of your
				project.
				<br />
				To run the command, simply use:
			</p>

			<CodeBlock language="bash" code={pack} />

			<p>A cache is automatically saved locally in order to speed up the packing process on subsequent runs.</p>

			<DocVideo src="/documentation/deploying/babylonjs-editor-cli/running.mp4" />

			<p>
				The pack command will also collect all scripts attached to entities in order to bundle them properly.
				<br />
				It is <b>IMPORTANT</b> to pack the project before building it so that all scripts (<i>located at src/scripts.ts</i>) are properly bundled.
			</p>

			<p>Here is a simple example on how the CI/CD pipeline could look like:</p>

			<CodeBlock language="bash" code={ciExample} />

			<DocHeading level={2}>Compressing geometries</DocHeading>

			<p>
				Geometries can be compressed using <CustomLink href="https://google.github.io/draco/">Draco</CustomLink> in order to reduce the size of the files to download:
			</p>

			<CodeBlock language="bash" code={draco} />

			<p>
				Geometries are automatically decoded when the scene is loaded using <b>loadScene</b> of <b>babylonjs-editor-tools</b> or <b>babylonjs-editor-tools-lite</b>. This
				option can be combined with <b>--merge-geometries</b>.
			</p>

			<p>
				By default, the files of the decoder are loaded from the CDN of Babylon.js. To host the files of the decoder yourself, copy <b>draco_wasm_wrapper_gltf.js</b> and{" "}
				<b>draco_decoder_gltf.wasm</b> from the <b>assets/Draco</b> folder of the <b>@babylonjs/core</b> package to the location of your choice and provide their relative
				or absolute URLs before loading the scene:
			</p>

			<CodeBlock language="typescript" code={setupDracoDecoderUrls} />

			<p>
				Using <b>babylonjs-editor-tools</b>, an existing instance of <b>DracoDecoder</b> can also be provided:
			</p>

			<CodeBlock language="typescript" code={setupDracoDecoderInstance} />

			<div className="flex flex-col gap-2">
				<p>What to know before using this option:</p>

				<ul className="list-disc pl-6 space-y-1">
					<li>
						using <b>babylonjs-editor-tools</b>, it requires <b>@babylonjs/core</b> v9.13.0 or higher.
					</li>
					<li>the order of vertices and triangles may change. Scripts must not rely on hard-coded indices of vertices.</li>
					<li>meshes having morph targets are not compressed.</li>
					<li>the compression is lossy. If gaps become visible between adjacent meshes, increase the precision of the positions (14 bits by default):</li>
				</ul>
			</div>

			<CodeBlock language="bash" code={dracoPositionBits} />
		</DocPage>
	);
}
