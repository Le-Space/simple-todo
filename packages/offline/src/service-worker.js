/// <reference lib="webworker" />

/**
 * A chapter without a network: the app itself, served from this browser.
 *
 * Every chapter links a web app manifest, so a browser offers to install it.
 * An installed chapter without a service worker still fetches its HTML and its
 * JavaScript over HTTP on every start, and with no network there is nothing to
 * run, although the lists and todos are in IndexedDB. This is the worker that
 * keeps the app.
 *
 * One source for the chapters, because what it does is the same in each of
 * them and was got wrong in the copies: apps/main and apps/qr01 ask the cache
 * for '/' and delete every cache of the origin, which is somebody else's page
 * and somebody else's cache wherever the build is opened under a path
 * (`/ipfs/<cid>/`) or shares its origin. What differs stays in the chapter's
 * own `src/service-worker.js`: its name, and what it leaves on the network.
 *
 * Two rules decide every request:
 *
 * - `/_app/immutable/` is answered from the cache. SvelteKit puts a content
 *   hash into every name there, so a name that exists can only mean one body.
 * - Everything else asks the network first: the document and the static files
 *   keep their names across deployments, and answering them from the cache is
 *   how a browser goes on running an old build for as long as its worker
 *   lives, with that build's relay addresses in it and no way for the reader
 *   to tell. The cache answers only when the network does not.
 */

/**
 * @typedef {object} OfflineOptions
 * @property {string} chapter the chapter's name, as in `apps/<chapter>` and
 *   `manifest/<chapter>.json`
 * @property {string} base `base` from `$service-worker`: where this worker is
 *   served from, '' at the root of a domain
 * @property {string[]} build `build` from `$service-worker`
 * @property {string[]} files `files` from `$service-worker`
 * @property {string[]} prerendered `prerendered` from `$service-worker`
 * @property {string} version `version` from `$service-worker`
 * @property {() => ((path: string) => boolean) | Promise<(path: string) => boolean>} [leaveOut]
 *   asked once, at install: which files of `build` are not fetched ahead. A
 *   file left out is still kept on its first use, if it is asked for whole.
 */

/**
 * @typedef {object} WorkerEnvironment
 * @property {CacheStorage} caches
 * @property {(request: Request) => Promise<Response>} fetch
 * @property {string} origin the worker's own origin
 */

/** Link-preview cards: a crawler reads them, no browser shows them. */
const LINK_PREVIEW = /^\/og(\/|-image\.png$)/;

/**
 * One cache per build, named after the place as well as the chapter.
 *
 * Cache storage belongs to the origin, and an origin is shared more often than
 * it looks: by every chapter started on the same localhost port during
 * development, and by every build opened under a path on a gateway.
 *
 * @param {Pick<OfflineOptions, 'chapter' | 'base' | 'version'>} options
 * @returns {{ prefix: string, current: string }}
 */
export function cacheNames({ chapter, base, version }) {
	const prefix = `${chapter}${base}@`;
	return { prefix, current: `${prefix}${version}` };
}

/**
 * Of the static folder, what this chapter shows.
 *
 * Every chapter ships packages/brand/static whole: ten manifests and the
 * link-preview cards of all of them, 0.9 MiB that no start needs.
 *
 * @param {string[]} files
 * @param {Pick<OfflineOptions, 'chapter' | 'base'>} options
 * @returns {string[]}
 */
export function ownStaticFiles(files, { chapter, base }) {
	const manifests = `${base}/manifest/`;
	const own = `${manifests}${chapter}.json`;
	return files.filter((path) => {
		if (LINK_PREVIEW.test(path.slice(base.length))) return false;
		return !path.startsWith(manifests) || path === own;
	});
}

/**
 * The worker's three answers, without the events around them, so that they
 * can be asked in a test.
 *
 * @param {OfflineOptions} options
 * @param {WorkerEnvironment} environment
 */
export function createOfflineWorker(options, { caches, fetch, origin }) {
	const { base, build, files, prerendered, leaveOut } = options;
	// This app's own files, from the document down.
	const scope = `${base}/`;
	const immutable = `${base}/_app/immutable/`;
	const names = cacheNames(options);

	/** Fetch ahead what a start without a network needs. All of it, or nothing. */
	async function install() {
		const leftOut = leaveOut ? await leaveOut() : () => false;
		const ahead = [
			// The document. Leaving it out is what made apps/main's first attempt
			// fail: a worker in control of the page with nothing to answer a
			// navigation with. No chapter can leave it out.
			...prerendered,
			...build.filter((path) => !leftOut(path)),
			...ownStaticFiles(files, options)
		];
		const fetched = await Promise.all(
			ahead.map(async (path) => {
				// The document and the icons keep their names across deployments,
				// and a copy the browser's HTTP cache still holds would put the
				// last build's document into this build's cache: `reload` goes
				// past it. A hashed file may come from there; the page has just
				// fetched some of them itself.
				const request = path.startsWith(immutable)
					? new Request(path)
					: new Request(path, { cache: 'reload' });
				const response = await fetch(request);
				// A cache that lacks one file starts and then fails at the first
				// import of it. Better no worker than that one.
				if (!response.ok) throw new Error(`${path} answered ${response.status}`);
				return { request, response };
			})
		);
		const cache = await caches.open(names.current);
		await Promise.all(fetched.map(({ request, response }) => cache.put(request, response)));
	}

	/** Drop the caches of earlier builds served from this place, and only those. */
	async function activate() {
		for (const key of await caches.keys()) {
			if (key.startsWith(names.prefix) && key !== names.current) await caches.delete(key);
		}
	}

	/**
	 * Whether a request is this worker's to answer.
	 *
	 * Only GET can be replayed from a cache. And only this app's own files: a
	 * relay, an RPC or a pinning service is another origin, and a worker that
	 * answered for it would hide a network failure from the code that handles
	 * it, or show an old answer as the current one.
	 *
	 * @param {Request} request
	 */
	function answers(request) {
		if (request.method !== 'GET') return false;
		const url = new URL(request.url);
		if (url.origin !== origin) return false;
		if (!url.pathname.startsWith(scope)) return false;
		// A film asks for byte ranges, and a cache holds whole responses.
		if (request.headers.has('range')) return false;
		return true;
	}

	/**
	 * @param {Request} request one that `answers(request)` accepted
	 * @param {(work: Promise<unknown>) => void} waitUntil keeps the worker
	 *   alive for work that outlasts the answer
	 * @returns {Promise<Response>}
	 */
	async function respond(request, waitUntil) {
		const cache = await caches.open(names.current);

		if (new URL(request.url).pathname.startsWith(immutable)) {
			// One name, one body: the cache is authoritative, and asking the
			// network first would only add a round trip.
			const cached = await cache.match(request);
			if (cached) return cached;
			// Not fetched ahead: a web worker (SvelteKit's `build` does not list
			// them), or a file the chapter left out. Kept on the way past, so its
			// next use needs no download.
			const response = await fetch(request);
			if (response.status === 200 && response.type === 'basic') {
				waitUntil(cache.put(request, response.clone()));
			}
			return response;
		}

		// What the network returns is not written back. This cache is one build:
		// its document names its own chunks, and they are all here. A newer
		// document stored beside the older chunks would start offline and fail
		// on the first chunk it asks for. A new build brings its own worker, and
		// that worker its own cache.
		try {
			return await fetch(request);
		} catch (error) {
			// No network. `ignoreSearch`, because a chapter is opened as
			// `/?lang=en` too, and that is the same document. Any other path is
			// not answered with it: a page that was never fetched ahead is not
			// this document, and this document's relative addresses would point
			// nowhere from there.
			const cached = await cache.match(request, { ignoreSearch: true });
			if (cached) return cached;
			throw error;
		}
	}

	return { names, install, activate, answers, respond };
}

/**
 * Wire the worker to a chapter. Called once, from its `src/service-worker.js`:
 *
 *     import { base, build, files, prerendered, version } from '$service-worker';
 *     import { serveOffline } from '@simple-todo/offline/service-worker.js';
 *
 *     serveOffline(self, { chapter: 'collab01', base, build, files, prerendered, version });
 *
 * @param {unknown} self the worker's global scope
 * @param {OfflineOptions} options
 */
export function serveOffline(self, options) {
	const worker = /** @type {ServiceWorkerGlobalScope} */ (self);
	const offline = createOfflineWorker(options, {
		caches: worker.caches,
		fetch: (request) => worker.fetch(request),
		origin: worker.location.origin
	});

	worker.addEventListener('install', (event) => {
		// Take over straight away rather than waiting for every tab to close:
		// the data lives in IndexedDB and is read through whichever build is
		// running, so there is no state two builds could corrupt between them.
		event.waitUntil(offline.install().then(() => worker.skipWaiting()));
	});

	worker.addEventListener('activate', (event) => {
		event.waitUntil(offline.activate().then(() => worker.clients.claim()));
	});

	worker.addEventListener('fetch', (event) => {
		if (!offline.answers(event.request)) return;
		event.respondWith(offline.respond(event.request, (work) => event.waitUntil(work)));
	});
}
