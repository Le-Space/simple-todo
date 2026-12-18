/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />
import { base, build, files, prerendered, version } from '$service-worker';

// escrow01 without a network: the app itself, served from this browser (#187).
//
// The data was here already. With "Keep in this browser", lists, todos and the
// keys that open one's own sealed lists are in IndexedDB. What a reload without
// a network lacked was the app: the HTML and the JavaScript came over HTTP on
// every load, so there was nothing to run and nothing could read that data.
//
// Ported from apps/main, and changed where escrow01 is not main: where its
// document is, what is worth fetching ahead, and what a version's cache holds.

const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

// This app's own files, from the document down. `base` is where this worker is
// served from: the root of escrow01's domain, and a path where the same build
// is opened under one (`/ipfs/<cid>/`). apps/main asks the cache for '/', which
// is somebody else's page there.
const SCOPE = `${base}/`;

// One cache per build, named after the place as well: cache storage belongs to
// the origin, and on a gateway two builds under two paths share it.
const CACHE_PREFIX = `escrow01${base}@`;
const CACHE = `${CACHE_PREFIX}${version}`;

// Everything SvelteKit builds carries a content hash in its name: a name that
// exists can only mean one body. That holds for the web workers too, which
// SvelteKit's `build` list leaves out (Vite's manifest does not name them).
const IMMUTABLE = `${base}/_app/immutable/`;

// Fetched ahead, at install: what a start without a network needs, and not
// all of `build`. Measured on this chapter with the Sepolia service
// (18.12.2026), `build` is 21.4 MiB:
//
// - 12.4 MiB are the demo film in two languages. A film every visitor
//   downloads in the background, to be able to watch it offline, is not what
//   was asked for.
// - 4.8 MiB are Zama's FHE code as WebAssembly. It encrypts and decrypts
//   amounts for the chain and has nothing to do without one. The build lists
//   those chunks (chain-only-files.js); `build` alone cannot tell them apart.
//
// That leaves 4.2 MiB, 1.3 MiB compressed. Nor all of `files`: every chapter
// ships packages/brand/static, with nine other chapters' manifests and 0.9 MiB
// of link-preview cards that a crawler reads and no browser shows.
const FILM = /\.mp4$/;
const LINK_PREVIEW = /\/og(\/|-image\.png$)/;
const MANIFESTS = `${base}/manifest/`;
const OWN_MANIFEST = `${MANIFESTS}escrow01.json`;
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

worker.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const chainOnly = await chainOnlyFiles();
			const ahead = [
				// The document. Leaving it out is what made apps/main's first
				// attempt fail: a worker in control of the page with nothing to
				// answer a navigation with.
				...prerendered,
				...build.filter((path) => !FILM.test(path) && !chainOnly.has(path)),
				...files.filter(
					(path) =>
						!LINK_PREVIEW.test(path) && (!path.startsWith(MANIFESTS) || path === OWN_MANIFEST)
				)
			];
			const cache = await caches.open(CACHE);
			await cache.addAll(
				ahead.map((path) =>
					// The document and the icons keep their names across deployments,
					// and a copy the browser's HTTP cache still holds would put the
					// last build's document into this build's cache: `reload` goes
					// past it. A hashed file may come from there; the page has just
					// fetched a third of them itself.
					path.startsWith(IMMUTABLE) ? path : new Request(path, { cache: 'reload' })
				)
			);
			// Take over straight away rather than waiting for every tab to close:
			// the data lives in IndexedDB and is read through whichever build is
			// running, so there is no state two builds could corrupt between them.
			await worker.skipWaiting();
		})()
	);
});

worker.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			// Only the caches of earlier builds served from this place. On a
			// shared origin (localhost, a gateway) another app's cache is not this
			// worker's to delete.
			for (const key of await caches.keys()) {
				if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
			}
			await worker.clients.claim();
		})()
	);
});

worker.addEventListener('fetch', (event) => {
	const { request } = event;

	// Only GET can be replayed from a cache. And only this app's own files: the
	// relay, Aleph, the Sepolia RPCs, the bundler and Zama's relayer are other
	// origins, and a worker that answered for them would hide a network failure
	// from the code that handles it, or show an old balance as the current one.
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== worker.location.origin) return;
	if (!url.pathname.startsWith(SCOPE)) return;
	// The film asks for byte ranges, and a cache holds whole responses.
	if (request.headers.has('range')) return;

	event.respondWith(
		(async () => {
			const cache = await caches.open(CACHE);

			if (url.pathname.startsWith(IMMUTABLE)) {
				// One name, one body: the cache is authoritative, and asking the
				// network first would only add a round trip.
				const cached = await cache.match(request);
				if (cached) return cached;
				// Not fetched ahead: a web worker, or Zama's FHE code on its first
				// use. Kept on the way past, so the next use needs no download.
				const response = await fetch(request);
				if (response.status === 200 && response.type === 'basic') {
					event.waitUntil(cache.put(request, response.clone()));
				}
				return response;
			}

			// The document and the static files keep their names across
			// deployments, so the network is asked first. Answering them from the
			// cache is how a browser goes on running an old build for as long as
			// its worker lives, with that build's relay and contract addresses in
			// it and no way for the reader to tell.
			//
			// What the network returns is not written back. This cache is one
			// build: its document names its own chunks, and they are all here. A
			// newer document stored beside the older chunks would start offline
			// and fail on the first chunk it asks for. A new build brings its own
			// worker, and that worker its own cache.
			try {
				return await fetch(request);
			} catch (error) {
				// No network. `ignoreSearch`, because the app is opened as
				// `/?lang=en` too, and that is the same document. Any other path is
				// not answered with it: /en/ is a page of its own
				// (english-link-preview.js), and this document's relative addresses
				// would point nowhere from there.
				const cached = await cache.match(request, { ignoreSearch: true });
				if (cached) return cached;
				throw error;
			}
		})()
	);
});
