/**
 * collab01 without a network.
 *
 * The chapter links a web app manifest, so a browser offers to install it, and
 * until now an installed collab01 showed nothing on a reload without a
 * network: the list was in IndexedDB and the app that reads it was not here.
 * `src/service-worker.js` keeps the app; these tests take the network away and
 * reload, because only a request for the document itself shows whether that
 * works. A click inside a page that is already running would pass without any
 * worker.
 *
 * What is asserted is what the README promises: kept in this browser, the list
 * behind the three words and its todos come back; kept nowhere, the app still
 * opens, and is empty; and the worker fetches ahead what a start needs.
 */
import { test, expect } from '@playwright/test';
import { isConsentOpen, passConsent, waitForConsent } from '@simple-todo/e2e-kit/consent.mjs';
import { cachedPaths, connectedPeers, controlledByWorker } from '@simple-todo/e2e-kit/offline.mjs';

const timeout = 90_000;

/** @param {import('@playwright/test').Page} page */
const todoInput = (page) => page.getByPlaceholder('What needs to be done?');

/** @param {import('@playwright/test').Page} page @param {string} text */
async function writeTodo(page, text) {
	await todoInput(page).fill(text);
	await todoInput(page).press('Enter');
	await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
}

test.describe('collab01 without a network', () => {
	test.afterEach(async ({ context }) => {
		await context.setOffline(false);
	});

	test('kept in this browser, the list behind the three words and its todos come back on a reload', async ({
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
		const words = await page.getByTestId('active-shared-list-name').textContent();
		expect(words).toMatch(/^.+-.+-.+$/);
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
		expect(await isConsentOpen(page)).toBe(false);
		await expect(page.getByTestId('active-shared-list-name')).toHaveText(words ?? '', { timeout });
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
	});

	test('kept nowhere, the app still opens without a network, and is empty', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 3);

		await page.goto('/');
		await waitForConsent(page);
		await passConsent(page, { persistent: false });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		const gone = `in-memory-${Date.now().toString(36)}`;
		await writeTodo(page, gone);

		await controlledByWorker(page);
		await context.setOffline(true);
		await page.reload();

		// The app is here, and asks again: in memory the decision is not kept
		// either. That the dialog draws at all is the worker's doing.
		await waitForConsent(page);
		await passConsent(page, { persistent: false });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		// The todo is not: nothing was kept, with a network or without.
		await expect(page.getByText(gone, { exact: true })).toHaveCount(0);
		expect(await connectedPeers(page)).toEqual([]);
	});

	test('the worker fetches ahead what a start needs, and no other chapter’s files', async ({
		page
	}) => {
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

		// Of the folder every chapter shares: this chapter's manifest, and no
		// link-preview card.
		expect(paths.filter((path) => path.startsWith('/manifest/'))).toEqual([
			'/manifest/collab01.json'
		]);
		expect(paths.filter((path) => path.startsWith('/og'))).toEqual([]);
		expect(paths).toContain('/favicon.svg');
	});

	test('a page that is not the app is not answered with the app', async ({ page, context }) => {
		test.setTimeout(timeout * 2);

		await page.goto('/');
		await waitForConsent(page);
		await controlledByWorker(page);
		await context.setOffline(true);

		// The app is one document. Its relative addresses would lead nowhere
		// from another path, so nothing is drawn there instead of something
		// broken.
		const failure = await page.goto('/elsewhere/').then(
			() => null,
			(error) => String(error)
		);
		expect(failure).toMatch(/ERR_INTERNET_DISCONNECTED|ERR_FAILED/);
	});
});
