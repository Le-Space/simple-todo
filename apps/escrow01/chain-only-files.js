/**
 * The files of escrow01's build that are of use only while the chain can be
 * reached, listed for the service worker (#187).
 *
 * The worker fetches the app ahead so it opens without a network
 * (src/service-worker.js). What it knows about the build is one flat list of
 * hashed names, and in that list Zama's FHE code looks like everything else:
 * TFHE and the KMS client as WebAssembly, each in two protocol versions, as
 * base64 inside JavaScript chunks. Measured on 18.12.2026 with the Sepolia
 * service: 4.8 of the 9.0 MiB the worker would otherwise fetch, 3.1 of 4.4 MiB
 * compressed. They encrypt an amount for a lock and decrypt one for a read,
 * and both end in a request to the chain or to Zama's relayer. Offline they
 * have nothing to do, so the worker leaves them on the network and keeps them
 * once they have been used.
 *
 * Only a chunk made of nothing else is listed. One that mixes this code with
 * the app's own would be missed by a start without a network, and is fetched
 * ahead like the rest.
 */

/** Where the list is served, relative to the site: beside SvelteKit's `version.json`. */
export const CHAIN_ONLY_LIST = '_app/chain-only.json';

/** Zama's WebAssembly modules, as the SDK ships them. */
const FHE_WASM = /\/node_modules\/@fhevm\/sdk\/_esm\/wasm\//;

/**
 * @param {Record<string, { type: string, fileName: string, moduleIds?: string[] }>} bundle
 * @returns {string[]} file names relative to the site, sorted
 */
export function chainOnlyFiles(bundle) {
	return Object.values(bundle)
		.filter(
			(chunk) =>
				chunk.type === 'chunk' &&
				Array.isArray(chunk.moduleIds) &&
				chunk.moduleIds.length > 0 &&
				chunk.moduleIds.every((id) => FHE_WASM.test(id.replace(/\\/g, '/')))
		)
		.map((chunk) => chunk.fileName)
		.sort();
}

/**
 * Emits the list into the client build, which is what `vite preview` serves
 * and what the static adapter copies into build/. A build without the Sepolia
 * service has none of these chunks, and its list is empty.
 *
 * @returns {import('vite').Plugin}
 */
export function chainOnlyFileList() {
	return {
		name: 'escrow01-chain-only-files',
		apply: 'build',
		generateBundle(options, bundle) {
			const dir = (options.dir ?? '').replace(/\\/g, '/');
			if (!dir.endsWith('/output/client')) return;
			this.emitFile({
				type: 'asset',
				fileName: CHAIN_ONLY_LIST,
				source: JSON.stringify(chainOnlyFiles(/** @type {any} */ (bundle)))
			});
		}
	};
}
