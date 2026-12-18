/**
 * A chapter without a network, as its offline spec asks about it.
 *
 * The specs take the network away with `context.setOffline(true)` and reload:
 * only a request for the document itself shows whether the service worker
 * (@simple-todo/offline) keeps the app. A click inside a page that is already
 * running would pass without any worker.
 *
 * A spec that intercepts requests to the app's own origin with `page.route`
 * does not see what a service worker fetches, and has to open its context
 * with `serviceWorkers: 'block'`.
 */

/**
 * The worker answers for this page, and has everything it fetches ahead.
 *
 * Controlled, not merely registered: an installed worker that does not control
 * the page answers nothing, and online nobody can tell. It takes control in
 * `activate`, which comes after `install` has stored the last file, so this
 * one wait covers both.
 *
 * @param {import('@playwright/test').Page} page
 * @param {{ timeout?: number }} [options]
 */
export async function controlledByWorker(page, { timeout = 90_000 } = {}) {
	await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, {
		timeout
	});
}

/**
 * Every path in this origin's cache storage.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export function cachedPaths(page) {
	return page.evaluate(async () => {
		/** @type {string[]} */
		const paths = [];
		for (const key of await caches.keys()) {
			const cache = await caches.open(key);
			for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
		}
		return paths;
	});
}

/**
 * The peers this page is connected to. None, if nothing came over a wire.
 *
 * @param {import('@playwright/test').Page} page
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<string[]>}
 */
export async function connectedPeers(page, { timeout = 90_000 } = {}) {
	// The hooks are installed late in the start, after the first list is open.
	await page.waitForFunction(
		() => typeof (/** @type {any} */ (window).__simpleTodoE2E?.getConnectedPeerIds) === 'function',
		undefined,
		{ timeout }
	);
	return page.evaluate(() => /** @type {any} */ (window).__simpleTodoE2E.getConnectedPeerIds());
}
