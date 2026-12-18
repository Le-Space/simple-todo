import { afterEach, describe, expect, it } from 'vitest';
import { cacheNames, createOfflineWorker, ownStaticFiles } from './service-worker.js';

// These run in a browser, against its own cache storage: what a cache keeps
// and finds again is the thing under test, and a stand-in for it would only
// repeat what the test author believes about it. The network is the stand-in.

const origin = location.origin;
const CHAPTER = 'offline-spec';

/** A response as a fetch to one's own origin returns it. */
function own(/** @type {string} */ body, /** @type {ResponseInit} */ init = {}) {
	const response = new Response(body, init);
	// A constructed response says `default`; only a real fetch says `basic`.
	Object.defineProperty(response, 'type', { value: 'basic' });
	return response;
}

/**
 * A network that serves the given paths, and records what it was asked.
 *
 * @param {Record<string, string> | 'down'} served path → body, or no network at all
 */
function network(served) {
	/** @type {{ path: string, cache: RequestCache }[]} */
	const asked = [];
	/** @param {Request} request */
	const fetch = async (request) => {
		const url = new URL(request.url);
		asked.push({ path: url.pathname + url.search, cache: request.cache });
		if (served === 'down') throw new TypeError('Failed to fetch');
		if (!(url.pathname in served)) return own('not here', { status: 404 });
		return own(served[url.pathname]);
	};
	return { fetch, asked };
}

let builds = 0;

/**
 * A chapter's build, small: a document, two hashed files, the shared static
 * folder.
 *
 * @param {string} base
 * @param {Partial<import('./service-worker.js').OfflineOptions>} [more]
 */
function chapterBuild(base = '', more = {}) {
	return {
		chapter: CHAPTER,
		base,
		version: `build-${Date.now()}-${builds++}`,
		prerendered: [`${base}/`],
		build: [`${base}/_app/immutable/start.abc.js`, `${base}/_app/immutable/film.def.mp4`],
		files: [
			`${base}/favicon.svg`,
			`${base}/manifest/${CHAPTER}.json`,
			`${base}/manifest/other01.json`,
			`${base}/og/${CHAPTER}.jpg`,
			`${base}/og-image.png`
		],
		...more
	};
}

/** Every file of a build, served, each with its own path as its body. */
function everyFile(/** @type {ReturnType<typeof chapterBuild>} */ options) {
	return Object.fromEntries(
		[...options.prerendered, ...options.build, ...options.files].map((path) => [path, path])
	);
}

/** @param {string} name */
async function pathsIn(name) {
	if (!(await caches.has(name))) return null;
	const cache = await caches.open(name);
	return (await cache.keys()).map((request) => new URL(request.url).pathname).sort();
}

/** Work a worker would be kept alive for. */
function patience() {
	/** @type {Promise<unknown>[]} */
	const work = [];
	return {
		waitUntil: (/** @type {Promise<unknown>} */ promise) => void work.push(promise),
		done: () => Promise.all(work)
	};
}

afterEach(async () => {
	for (const key of await caches.keys()) {
		if (key.startsWith(CHAPTER) || key.startsWith('other-spec')) await caches.delete(key);
	}
});

describe('what a chapter keeps of the shared static folder', () => {
	it('its own manifest and the icons, not the other chapters and no link-preview card', () => {
		const { files } = chapterBuild();
		expect(ownStaticFiles(files, { chapter: CHAPTER, base: '' })).toEqual([
			'/favicon.svg',
			`/manifest/${CHAPTER}.json`
		]);
	});

	it('the same under a path', () => {
		const { files } = chapterBuild('/ipfs/cid');
		expect(ownStaticFiles(files, { chapter: CHAPTER, base: '/ipfs/cid' })).toEqual([
			'/ipfs/cid/favicon.svg',
			`/ipfs/cid/manifest/${CHAPTER}.json`
		]);
	});

	it('a file is not a link-preview card for having "og" somewhere in its path', () => {
		expect(
			ownStaticFiles(['/logo/og.svg', '/blog/og-image.png'], { chapter: CHAPTER, base: '' })
		).toEqual(['/logo/og.svg', '/blog/og-image.png']);
	});
});

describe('the name of a cache', () => {
	it('names the chapter, the place and the build', () => {
		expect(cacheNames({ chapter: 'escrow01', base: '', version: '7' })).toEqual({
			prefix: 'escrow01@',
			current: 'escrow01@7'
		});
		expect(cacheNames({ chapter: 'escrow01', base: '/ipfs/cid', version: '7' }).current).toBe(
			'escrow01/ipfs/cid@7'
		);
	});
});

describe('install', () => {
	it('fetches the document, the build and the chapter’s own static files', async () => {
		const options = chapterBuild();
		const { fetch, asked } = network(everyFile(options));
		const worker = createOfflineWorker(options, { caches, fetch, origin });

		await worker.install();

		expect(await pathsIn(worker.names.current)).toEqual([
			'/',
			'/_app/immutable/film.def.mp4',
			'/_app/immutable/start.abc.js',
			'/favicon.svg',
			`/manifest/${CHAPTER}.json`
		]);
		// Past the browser's HTTP cache for a name that outlives a deployment,
		// through it for a name that cannot change its body.
		expect(asked.find(({ path }) => path === '/')?.cache).toBe('reload');
		expect(asked.find(({ path }) => path === '/favicon.svg')?.cache).toBe('reload');
		expect(asked.find(({ path }) => path === '/_app/immutable/start.abc.js')?.cache).toBe(
			'default'
		);
	});

	it('leaves out what the chapter says, and never the document', async () => {
		const options = chapterBuild('', {
			// Asked at install and allowed to take its time: escrow01 reads a list
			// its build wrote.
			leaveOut: async () => (path) => path.endsWith('.mp4') || path === '/'
		});
		const { fetch, asked } = network(everyFile(options));
		const worker = createOfflineWorker(options, { caches, fetch, origin });

		await worker.install();

		const kept = await pathsIn(worker.names.current);
		expect(kept).not.toContain('/_app/immutable/film.def.mp4');
		expect(kept).toContain('/_app/immutable/start.abc.js');
		expect(kept).toContain('/');
		expect(asked.map(({ path }) => path)).not.toContain('/_app/immutable/film.def.mp4');
	});

	it('fails as a whole when one file is missing, and keeps nothing', async () => {
		const options = chapterBuild();
		const served = everyFile(options);
		delete served['/_app/immutable/start.abc.js'];
		const worker = createOfflineWorker(options, { caches, fetch: network(served).fetch, origin });

		await expect(worker.install()).rejects.toThrow('/_app/immutable/start.abc.js answered 404');
		expect(await pathsIn(worker.names.current)).toBeNull();
	});

	it('under a path, asks for nothing outside it', async () => {
		const options = chapterBuild('/ipfs/cid');
		const { fetch, asked } = network(everyFile(options));
		const worker = createOfflineWorker(options, { caches, fetch, origin });

		await worker.install();

		expect(asked.length).toBe(5);
		expect(asked.filter(({ path }) => !path.startsWith('/ipfs/cid/'))).toEqual([]);
		expect(await pathsIn(worker.names.current)).toContain('/ipfs/cid/');
	});
});

describe('activate', () => {
	it('drops this chapter’s earlier builds at this place, and nothing else', async () => {
		const options = chapterBuild();
		const worker = createOfflineWorker(options, {
			caches,
			fetch: network(everyFile(options)).fetch,
			origin
		});
		await worker.install();
		const earlier = `${CHAPTER}@an-earlier-build`;
		const elsewhere = `${CHAPTER}/ipfs/cid@an-earlier-build`;
		const anotherApp = 'other-spec@1';
		// apps/main's and apps/qr01's shape of a name, which this worker must
		// not take for its own either.
		const anotherShape = 'other-spec-1';
		for (const name of [earlier, elsewhere, anotherApp, anotherShape]) await caches.open(name);

		await worker.activate();

		expect(await caches.has(earlier)).toBe(false);
		expect(await caches.has(worker.names.current)).toBe(true);
		expect(await caches.has(elsewhere)).toBe(true);
		expect(await caches.has(anotherApp)).toBe(true);
		expect(await caches.has(anotherShape)).toBe(true);
	});
});

describe('which requests the worker answers', () => {
	const options = chapterBuild('/ipfs/cid');
	const { answers } = createOfflineWorker(options, {
		caches,
		fetch: network('down').fetch,
		origin
	});
	const at = (/** @type {string} */ path) => new URL(path, origin).href;

	it('a GET for one of the app’s own files', () => {
		expect(answers(new Request(at('/ipfs/cid/')))).toBe(true);
		expect(answers(new Request(at('/ipfs/cid/_app/immutable/start.abc.js')))).toBe(true);
	});

	it('nothing that changes something', () => {
		expect(answers(new Request(at('/ipfs/cid/'), { method: 'POST' }))).toBe(false);
	});

	it('nothing of another origin: a relay, an RPC, a pinning service', () => {
		expect(answers(new Request('https://relay.example/ipfs/cid/'))).toBe(false);
	});

	it('nothing outside its own path: the gateway’s front page is not the app', () => {
		expect(answers(new Request(at('/')))).toBe(false);
		expect(answers(new Request(at('/ipfs/another-cid/')))).toBe(false);
	});

	it('no part of a file: a film asks for byte ranges', () => {
		expect(
			answers(
				new Request(at('/ipfs/cid/_app/immutable/film.def.mp4'), {
					headers: { range: 'bytes=0-' }
				})
			)
		).toBe(false);
	});
});

describe('a hashed file', () => {
	it('comes from the cache without the network being asked', async () => {
		const options = chapterBuild();
		const installed = createOfflineWorker(options, {
			caches,
			fetch: network(everyFile(options)).fetch,
			origin
		});
		await installed.install();
		const { fetch, asked } = network('down');
		const worker = createOfflineWorker(options, { caches, fetch, origin });

		const response = await worker.respond(
			new Request('/_app/immutable/start.abc.js'),
			patience().waitUntil
		);

		expect(await response.text()).toBe('/_app/immutable/start.abc.js');
		expect(asked).toEqual([]);
	});

	it('that was not fetched ahead is fetched once, and kept', async () => {
		const options = chapterBuild();
		const { fetch, asked } = network({ '/_app/immutable/workers/keys.123.js': 'a web worker' });
		const worker = createOfflineWorker(options, { caches, fetch, origin });
		const kept = patience();

		const first = await worker.respond(
			new Request('/_app/immutable/workers/keys.123.js'),
			kept.waitUntil
		);
		await kept.done();
		const second = await worker.respond(
			new Request('/_app/immutable/workers/keys.123.js'),
			kept.waitUntil
		);

		expect(await first.text()).toBe('a web worker');
		expect(await second.text()).toBe('a web worker');
		expect(asked.length).toBe(1);
	});

	it('that the server does not have is passed on, and not kept', async () => {
		const options = chapterBuild();
		const worker = createOfflineWorker(options, { caches, fetch: network({}).fetch, origin });
		const kept = patience();

		const response = await worker.respond(
			new Request('/_app/immutable/gone.999.js'),
			kept.waitUntil
		);
		await kept.done();

		expect(response.status).toBe(404);
		expect(await pathsIn(worker.names.current)).toEqual([]);
	});

	it('that is not this origin’s own answer is passed on, and not kept', async () => {
		const options = chapterBuild();
		const worker = createOfflineWorker(options, {
			caches,
			// What a redirect to somewhere else would bring back.
			fetch: async () => new Response('from elsewhere'),
			origin
		});
		const kept = patience();

		const response = await worker.respond(
			new Request('/_app/immutable/start.abc.js'),
			kept.waitUntil
		);
		await kept.done();

		expect(await response.text()).toBe('from elsewhere');
		expect(await pathsIn(worker.names.current)).toEqual([]);
	});
});

describe('the document and the static files', () => {
	/** A build, installed, and then a worker for it on another network. */
	async function installed(/** @type {Record<string, string> | 'down'} */ later, base = '') {
		const options = chapterBuild(base);
		await createOfflineWorker(options, {
			caches,
			fetch: network(everyFile(options)).fetch,
			origin
		}).install();
		const { fetch, asked } = network(later);
		return { worker: createOfflineWorker(options, { caches, fetch, origin }), asked };
	}

	it('come from the network while there is one, and the cache keeps its build', async () => {
		const { worker } = await installed({ '/': 'the next build’s document' });
		const kept = patience();

		const response = await worker.respond(new Request('/'), kept.waitUntil);
		await kept.done();

		expect(await response.text()).toBe('the next build’s document');
		// Not written back: the next build's document beside this build's
		// chunks would start offline and fail at its first import.
		const cache = await caches.open(worker.names.current);
		expect(await (await cache.match('/'))?.text()).toBe('/');
	});

	it('come from the cache when there is none', async () => {
		const { worker, asked } = await installed('down');

		const page = await worker.respond(new Request('/'), patience().waitUntil);
		const icon = await worker.respond(new Request('/favicon.svg'), patience().waitUntil);

		expect(await page.text()).toBe('/');
		expect(await icon.text()).toBe('/favicon.svg');
		// The network was asked first, both times.
		expect(asked.map(({ path }) => path)).toEqual(['/', '/favicon.svg']);
	});

	it('the document answers for its address with a query, which is in no cache', async () => {
		const { worker } = await installed('down');

		const response = await worker.respond(new Request('/?lang=en'), patience().waitUntil);

		expect(await response.text()).toBe('/');
	});

	it('another page is not answered with the document', async () => {
		const { worker } = await installed('down');

		await expect(worker.respond(new Request('/en/'), patience().waitUntil)).rejects.toThrow(
			'Failed to fetch'
		);
	});

	it('under a path, the document is the one at that path', async () => {
		const { worker } = await installed('down', '/ipfs/cid');

		const response = await worker.respond(new Request('/ipfs/cid/'), patience().waitUntil);

		expect(await response.text()).toBe('/ipfs/cid/');
	});
});
