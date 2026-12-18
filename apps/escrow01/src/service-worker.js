/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';
import { serveOffline } from '@simple-todo/offline/service-worker.js';

// escrow01 without a network: the app itself, served from this browser (#187).
//
// The data was here already. With "Keep in this browser", lists, todos and the
// keys that open one's own sealed lists are in IndexedDB. What a reload without
// a network lacked was the app: the HTML and the JavaScript came over HTTP on
// every load, so there was nothing to run and nothing could read that data.
//
// How a request is answered is the same in every chapter and lives in
// @simple-todo/offline. What is escrow01's own is below: what it does not
// fetch ahead.

// Measured on this chapter with the Sepolia service (18.12.2026), SvelteKit's
// `build` list is 21.4 MiB:
//
// - 12.4 MiB are the demo film in two languages. A film every visitor
//   downloads in the background, to be able to watch it offline, is not what
//   was asked for.
// - 4.8 MiB are Zama's FHE code as WebAssembly. It encrypts and decrypts
//   amounts for the chain and has nothing to do without one. The build lists
//   those chunks (chain-only-files.js); `build` alone cannot tell them apart.
//   Whoever uses a budget downloads them once: a hashed file is kept on its
//   first use.
//
// That leaves 4.2 MiB, 1.3 MiB compressed.
const FILM = /\.mp4$/;
const CHAIN_ONLY_LIST = `${base}/_app/chain-only.json`;

/**
 * The build's files that are of use only with the chain in reach.
 *
 * @returns {Promise<Set<string>>}
 */
async function chainOnlyFiles() {
	const response = await fetch(CHAIN_ONLY_LIST, { cache: 'reload' });
	// `vite dev` builds nothing: no list, and no hashed file to leave out.
	if (response.status === 404) return new Set();
	if (!response.ok) throw new Error(`${CHAIN_ONLY_LIST} answered ${response.status}`);
	const listed = /** @type {string[]} */ (await response.json());
	return new Set(listed.map((file) => `${base}/${file}`));
}

serveOffline(self, {
	chapter: 'escrow01',
	base,
	build,
	files,
	prerendered,
	version,
	leaveOut: async () => {
		const chainOnly = await chainOnlyFiles();
		return (path) => FILM.test(path) || chainOnly.has(path);
	}
});
