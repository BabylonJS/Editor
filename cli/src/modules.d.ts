declare module "md5" {
	export default function md5(input: string): string;
}

declare module "draco3dgltf" {
	const draco: {
		createEncoderModule: (options?: any) => Promise<any>;
	};

	export default draco;
}
