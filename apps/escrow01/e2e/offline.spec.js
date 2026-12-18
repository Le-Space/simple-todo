/**
 * escrow01 without a network (#187).
 *
 * The chapter links a web app manifest, so a browser offers to install it, and
 * until now an installed escrow01 showed nothing on a reload without a
 * network: the lists were in IndexedDB and the app that reads them was not
 * here. `src/service-worker.js` keeps the app; these tests take the network
 * away and reload, because only a request for the document itself shows
 * whether that works. A click inside a page that is already running would
 * pass without any worker.
 *
 * What is asserted is what the README promises: the open list and its todos
 * come back, with and without a passkey; budgets say that they need a network
 * instead of waiting for one; and the worker fetches ahead what a start needs
 * and not the film.
 *
 * Runs against the fake budget service, like every spec here. Whether Zama's
 * own chunks are left out of the precache is therefore not seen by this spec:
 * a build without `VITE_BUDGET_SERVICE=zama` has none. That was measured on a
 * build with it (chain-only-files.js).
 */
import { test, expect } from '@playwright/test';
import { passConsent, waitForConsent } from '@simple-todo/e2e-kit/consent.mjs';
import { addVirtualAuthenticator } from '@simple-todo/e2e-kit/webauthn.mjs';

const timeout = 90_000;
const BOB = 'did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH';
const NEEDS_A_NETWORK = 'Budgets need a network';

/** @param {import('@playwright/test').Page} page */
const todoInput = (page) => page.getByPlaceholder('What needs to be done?');

/** @param {import('@playwright/test').Page} page @param {string} text */
async function writeTodo(page, text) {
	await todoInput(page).fill(text);
	await todoInput(page).press('Enter');
	await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
}

/**
 * The worker answers for this page, and has everything it fetches ahead.
 *
 * Controlled, not merely registered: an installed worker that does not control
 * the page answers nothing, and online nobody can tell. It takes control in
 * `activate`, which comes after `install` has stored the last file, so this
 * one wait covers both.
 *
 * @param {import('@playwright/test').Page} page
 */
async function controlledByWorker(page) {
	await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, {
		timeout
	});
}

/**
 * The peers this page is connected to. None, if nothing came over a wire.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
async function connectedPeers(page) {
	// The hooks are installed late in the start, after the first list is open.
	await page.waitForFunction(
		() => typeof (/** @type {any} */ (window).__simpleTodoE2E?.getConnectedPeerIds) === 'function',
		undefined,
		{ timeout }
	);
	return page.evaluate(() => /** @type {any} */ (window).__simpleTodoE2E.getConnectedPeerIds());
}

/**
 * Every path in this origin's cache storage.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
function cachedPaths(page) {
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

test.describe('escrow01 without a network', () => {
	test.afterEach(async ({ context }) => {
		await context.setOffline(false);
	});

	test('kept in this browser, the open list and its todos come back on a reload', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 4);

		// As a person starts it: nothing switched off, the relay included. The
		// reload below must not depend on somebody having prepared for it.
		await page.goto('/');
		await waitForConsent(page);
		await passConsent(page, { persistent: true });
		await expect(todoInput(page)).toBeEnabled({ timeout });

		const stamp = Date.now().toString(36);
		const kept = `kept-offline-${stamp}`;
		await writeTodo(page, kept);
		const list = await page.getByTestId('active-list-name').textContent();
		// The control for "none of it came over a wire" below: with a network,
		// this start does reach the relay.
		await expect
			.poll(async () => (await connectedPeers(page)).length, { timeout })
			.toBeGreaterThan(0);

		await controlledByWorker(page);
		await context.setOffline(true);
		await page.reload();

		// Kept means the decision to start is kept as well: no dialog, the app
		// goes straight to the list it had open.
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		await expect(page.getByTestId('active-list-name')).toHaveText(list ?? '', { timeout });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		// And none of it came over a wire: the relay the start would dial is as
		// unreachable as the server the page came from.
		expect(await connectedPeers(page)).toEqual([]);

		// The list is not a picture of itself: it takes a todo, and keeps it
		// across another reload, still with no network.
		const written = `written-offline-${stamp}`;
		await writeTodo(page, written);
		await page.reload();
		await expect(page.getByText(written, { exact: true })).toBeVisible({ timeout });
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });

		// The address the English link preview sends people to. The same
		// document, found although its query is in no cache.
		await page.goto('/?lang=en');
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
	});

	test('with a passkey, the start and the list work offline, and budgets say they need a network', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 5);
		await addVirtualAuthenticator(page);

		await page.goto('/');
		await waitForConsent(page);
		await passConsent(page, { persistent: true, identity: 'create', label: 'Offline' });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		const did = await page.getByTestId('own-did-value').getAttribute('data-did');
		expect(did).toMatch(/^did:key:/);

		// One's own list, a todo for Bob with a budget, done and ready to be
		// released: every budget control this chapter has is on screen.
		const text = `budget-offline-${Date.now().toString(36)}`;
		await todoInput(page).fill(text);
		await page.getByTestId('add-todo-delegate-toggle').check();
		await page.getByTestId('add-todo-delegate-did').fill(BOB);
		await page.getByTestId('add-todo-budget').fill('500,00');
		await page.getByTestId('add-todo-submit').click();
		await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
		const chip = page.getByTestId('todo-budget');
		await expect(chip).toHaveAttribute('data-status', 'funded', { timeout });
		await page.getByTestId('todo-complete-checkbox').check();
		const release = page.getByTestId('todo-release-budget');
		await expect(release).toBeEnabled({ timeout });
		await expect(page.getByTestId('budget-offline')).toHaveCount(0);

		// The network goes while the page is open. Nothing is reloaded, so this
		// is the page noticing, not a fresh start.
		await controlledByWorker(page);
		await context.setOffline(true);
		await expect(page.getByTestId('budget-offline')).toContainText(NEEDS_A_NETWORK);
		await expect(release).toBeDisabled();

		// A start without a network. The passkey is asked on this device and
		// answers on this device: the short step, one touch, no dialog.
		await page.reload();
		await waitForConsent(page);
		await passConsent(page, { identity: 'existing' });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		await expect(page.getByTestId('own-did-value')).toHaveAttribute('data-did', did ?? '', {
			timeout
		});
		// The list is this identity's own, and sealed: its todo is readable only
		// because the keys that open it were kept here too.
		await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// Release: there, switched off, and the line above the list says why.
		await expect(chip).toHaveAttribute('data-status', 'funded', { timeout });
		await expect(page.getByTestId('budget-offline')).toContainText(NEEDS_A_NETWORK);
		await expect(release).toBeDisabled();
		// The amount is not asked for, so the chip is not left turning.
		await expect(chip).toHaveAttribute('data-amount-state', 'offline');

		// Lock: the form says the same where the amount would be typed, and
		// does not add a todo that carries one.
		await todoInput(page).fill(`second-${text}`);
		await page.getByTestId('add-todo-delegate-toggle').check();
		await page.getByTestId('add-todo-delegate-did').fill(BOB);
		await expect(page.getByTestId('add-todo-budget-offline')).toContainText(NEEDS_A_NETWORK);
		await expect(page.getByTestId('add-todo-submit')).toBeEnabled();
		await page.getByTestId('add-todo-budget').fill('20');
		await expect(page.getByTestId('add-todo-submit')).toBeDisabled();

		// Back on the network, without a reload: the line goes, the controls work.
		await context.setOffline(false);
		await expect(page.getByTestId('budget-offline')).toHaveCount(0);
		await expect(page.getByTestId('add-todo-budget-offline')).toHaveCount(0);
		await expect(release).toBeEnabled();
		await expect(page.getByTestId('add-todo-submit')).toBeEnabled();
		await expect(chip).not.toHaveAttribute('data-amount-state', 'offline');
	});

	test('the worker fetches ahead what a start needs, and not the film', async ({ page }) => {
		test.setTimeout(timeout * 2);

		// The page is not started: the dialog is all that has been asked for.
		// What is in the cache now was fetched ahead, not stored on the way past.
		await page.goto('/');
		await waitForConsent(page);
		await controlledByWorker(page);
		const paths = await cachedPaths(page);

		// The document itself. A worker without it controls the page and has
		// nothing to answer a navigation with.
		expect(paths).toContain('/');
		// Far more than the dialog needed: the P2P stack is loaded only after the
		// start, and a start without a network has to find it here.
		const chunks = paths.filter((path) => path.startsWith('/_app/immutable/'));
		expect(chunks.length).toBeGreaterThan(20);

		// The demo film ships with this build (the teaser in the dialog plays
		// it), so its absence from the cache is the worker's choice and not an
		// empty list.
		await page.getByTestId('demo-video-teaser').click();
		const player = page.getByTestId('demo-video-player');
		const film = await player.getByTestId('demo-video').evaluate((video) => {
			const source = /** @type {HTMLVideoElement} */ (video).getAttribute('src') ?? '';
			return new URL(source, location.href).pathname;
		});
		await player.getByTestId('demo-video-close').click();
		expect(film).toMatch(/^\/_app\/immutable\/assets\/.+\.mp4$/);
		expect(paths).not.toContain(film);
		expect(paths.filter((path) => /\.mp4$/.test(path))).toEqual([]);

		// Of the folder every chapter shares: this chapter's manifest, and no
		// link-preview card.
		expect(paths.filter((path) => path.startsWith('/manifest/'))).toEqual([
			'/manifest/escrow01.json'
		]);
		expect(paths.filter((path) => path.startsWith('/og'))).toEqual([]);

		// The list of what only the chain can use is served, and empty here: this
		// build runs the fake and has none of Zama's chunks.
		const chainOnly = await page.evaluate(async () => {
			const response = await fetch('/_app/chain-only.json');
			return { status: response.status, files: await response.json() };
		});
		expect(chainOnly).toEqual({ status: 200, files: [] });
	});

	test('a page that is not the app is not answered with the app', async ({ page, context }) => {
		test.setTimeout(timeout * 2);

		await page.goto('/');
		await waitForConsent(page);
		await controlledByWorker(page);
		await context.setOffline(true);

		// /en/ is a document of its own, and was never visited here. The app's
		// document in its place would draw nothing: its relative addresses lead
		// to /en/_app/…, where no file is.
		const failure = await page.goto('/en/').then(
			() => null,
			(error) => String(error)
		);
		expect(failure).toMatch(/ERR_INTERNET_DISCONNECTED|ERR_FAILED/);
	});
});
