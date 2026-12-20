/**
 * archived01 without a network.
 *
 * The chapter links a web app manifest, so a browser offers to install it, and
 * until now an installed archived01 showed nothing on a reload without a
 * network: the list was in IndexedDB and the app that reads it was not here.
 * `src/service-worker.js` keeps the app; these tests take the network away and
 * reload, because only a request for the document itself shows whether that
 * works. A click inside a page that is already running would pass without any
 * worker.
 *
 * What is asserted is what the README promises: kept in this browser, the
 * shared list and its todos come back; the passkey's own list is read back
 * sealed as it was written; the archive goes on where its store is this
 * browser and counts a failure where it is not; the worker fits the page's
 * policy; and the worker fetches ahead what a start needs.
 */
import { test, expect } from '@playwright/test';
import { passConsent, waitForConsent } from '@simple-todo/e2e-kit/consent.mjs';
import { cachedPaths, connectedPeers, controlledByWorker } from '@simple-todo/e2e-kit/offline.mjs';
import { addVirtualAuthenticator } from '@simple-todo/e2e-kit/webauthn.mjs';

const timeout = 90_000;

/** @param {import('@playwright/test').Page} page */
const todoInput = (page) => page.getByPlaceholder('What needs to be done?');

/** @param {import('@playwright/test').Page} page @param {string} text */
async function writeTodo(page, text) {
	await todoInput(page).fill(text);
	await todoInput(page).press('Enter');
	await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
}

/** The three words of the list being written to. */
const listWords = (/** @type {import('@playwright/test').Page} */ page) =>
	page.getByTestId('active-shared-list-name');

/**
 * Whether each entry of the open list's log left this browser sealed.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ sealed: boolean }[]>}
 */
const logOf = (page) => page.evaluate(() => /** @type {any} */ (globalThis).__simpleTodoLog());

/** @param {import('@playwright/test').Page} page */
async function reachesTheRelay(page) {
	// The control for "none of it came over a wire" after the reload: with a
	// network, this start does reach the relay.
	await expect
		.poll(async () => (await connectedPeers(page)).length, { timeout })
		.toBeGreaterThan(0);
}

/**
 * A first start with a new passkey, the todos kept in this browser.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} label
 */
async function startWithNewPasskey(page, label) {
	await addVirtualAuthenticator(page);
	await page.goto('/');
	await waitForConsent(page);
	await passConsent(page, { persistent: true, identity: 'create', label });
	await expect(todoInput(page)).toBeEnabled({ timeout });
	const did = await page.getByTestId('own-did-value').getAttribute('data-did');
	expect(did).toMatch(/^did:/);
	return did ?? '';
}

/**
 * A start without a network, by somebody whose passkey this browser keeps.
 *
 * The passkey is asked on this device and answers on this device; no server
 * takes part in a WebAuthn assertion. The one touch gives the PRF output, and
 * with it the key the list is sealed under and the archive's keys.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} did the identity before the reload
 */
async function startOffline(page, did) {
	await page.reload();
	await waitForConsent(page);
	await passConsent(page, { identity: 'existing' });
	await expect(todoInput(page)).toBeEnabled({ timeout });
	await expect(page.getByTestId('own-did-value')).toHaveAttribute('data-did', did, { timeout });
}

test.describe('archived01 without a network', () => {
	test.afterEach(async ({ context }) => {
		await context.setOffline(false);
	});

	test('kept in this browser, the shared list and its todos come back on a reload', async ({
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
		const words = ((await listWords(page).textContent()) ?? '').trim();
		expect(words).toMatch(/^\S+-\S+-\S+$/);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await page.reload();

		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		await expect(listWords(page)).toHaveText(words, { timeout });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		// None of it came over a wire: the relay the start would dial is as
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

	test('the passkey’s own list is read back sealed without a network, by the same identity', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 5);
		const did = await startWithNewPasskey(page, 'Offline');

		// With a passkey the list is its own, and sealed unless unticked: what
		// the log holds is ciphertext under a key from the passkey.
		const stamp = Date.now().toString(36);
		const kept = `sealed-offline-${stamp}`;
		await writeTodo(page, kept);
		const before = await logOf(page);
		expect(before.length).toBeGreaterThan(0);
		expect(before.every((entry) => entry.sealed)).toBe(true);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline(page, did);

		// Read back: the entries were kept here, and the key they are sealed
		// under is kept nowhere. The passkey gave it again.
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// And it signs and seals: a todo written offline under that identity is
		// taken, and is ciphertext in the log like the first.
		await writeTodo(page, `signed-offline-${stamp}`);
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);
		const after = await logOf(page);
		expect(after.length).toBeGreaterThan(before.length);
		expect(after.every((entry) => entry.sealed)).toBe(true);
	});

	test('the archive goes on where its store is this browser, and counts a failure where it is not', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 6);
		const did = await startWithNewPasskey(page, 'Archive');
		const panel = page.getByTestId('archive-panel');
		const state = panel.getByTestId('archive-state');
		const sequence = panel.getByTestId('archive-sequence');

		const stamp = Date.now().toString(36);
		const first = `first-${stamp}`;
		await writeTodo(page, first);
		await expect(state).toHaveAttribute('data-state', 'off', { timeout });
		await panel.getByTestId('archive-backend').selectOption('local');
		await panel.getByTestId('archive-enable').click();
		await expect(state).toHaveAttribute('data-state', 'running', { timeout });
		await expect(sequence).toHaveText('1', { timeout });
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline(page, did);
		await expect(page.getByText(first, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// The archive was on, so the start unlocked it with the same touch: its
		// keys come from the passkey, and the passkey is here.
		await expect(state).toHaveAttribute('data-state', 'running', { timeout });
		await expect(sequence).toHaveText('1', { timeout });

		// A store in this browser is reached without a network: the next change
		// goes out as the next increment.
		const second = `second-${stamp}`;
		await writeTodo(page, second);
		await expect(sequence).toHaveText('2', { timeout });
		await expect(panel.getByTestId('archive-pending')).toHaveText('0');
		await expect(panel.getByTestId('archive-failures')).toHaveText('0');

		// A store on the network is not. Aleph is the chapter's default; the
		// write is taken at once all the same, because the archive never stands
		// between a todo and the list.
		await panel.getByTestId('archive-disable').click();
		await expect(state).toHaveAttribute('data-state', 'off', { timeout });
		await panel.getByTestId('archive-backend').selectOption('aleph');
		await panel.getByTestId('archive-enable').click();
		const third = `third-${stamp}`;
		await writeTodo(page, third);
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);
		// The panel says what happened: an attempt failed, nothing went out on
		// this store's chain, and the change waits. Whether it goes out once
		// there is a network again is not covered here.
		await expect(panel.getByTestId('archive-failures')).not.toHaveText('0', { timeout });
		await expect(panel.getByTestId('archive-error')).toContainText('unreachable');
		await expect(sequence).toHaveText('0');
		await expect(panel.getByTestId('archive-pending')).not.toHaveText('0');

		// Nothing was lost by it: all three are in the list after another start
		// without a network, with the archive still set to a store it cannot
		// reach.
		await startOffline(page, did);
		for (const todo of [first, second, third]) {
			await expect(page.getByText(todo, { exact: true })).toBeVisible({ timeout });
		}
		await expect(state).toHaveAttribute('data-state', 'running', { timeout });
		await expect(sequence).toHaveText('0');
	});

	test('the worker fits the page’s policy', async ({ page, context }) => {
		test.setTimeout(timeout * 3);

		// archived01 is the chapter with a Content Security Policy, and
		// csp.spec.js opens its context without service workers. So whether the
		// worker's registration, and an app that came out of its cache, trip the
		// policy is asked here.
		await page.addInitScript(() => {
			/** @type {any} */ (window).__cspViolations = [];
			document.addEventListener('securitypolicyviolation', (event) => {
				/** @type {any} */ (window).__cspViolations.push(
					`${event.violatedDirective} ← ${event.blockedURI || event.sourceFile || '?'}`
				);
			});
		});
		/** @type {string[]} */
		const refused = [];
		page.on('console', (message) => {
			if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
				refused.push(message.text());
			}
		});
		const violations = () =>
			page.evaluate(() => /** @type {string[]} */ (/** @type {any} */ (window).__cspViolations));
		// cbor-x probes `new Function("")` once in a try/catch (csp.spec.js).
		const knownProbe = 'script-src ← eval';

		await page.goto('/');
		await waitForConsent(page);
		const policy = await page
			.locator('meta[http-equiv="content-security-policy"]')
			.getAttribute('content');
		expect(policy).toMatch(/worker-src 'self'/);
		// Registered under that policy, and in control.
		await controlledByWorker(page);
		expect((await violations()).filter((v) => v !== knownProbe)).toEqual([]);

		// The same document out of the cache, with no network: the policy is in
		// it, and the hash in the policy still matches its one inline script, or
		// the app would not start.
		await context.setOffline(true);
		await page.reload();
		await waitForConsent(page);
		await expect(page.locator('meta[http-equiv="content-security-policy"]')).toHaveAttribute(
			'content',
			policy ?? ''
		);
		await passConsent(page, { persistent: true });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		await writeTodo(page, `policy-${Date.now().toString(36)}`);

		expect((await violations()).filter((v) => v !== knownProbe)).toEqual([]);
		expect(refused.filter((text) => !/eval/i.test(text))).toEqual([]);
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
		// Far more than the dialog needed: the P2P stack and the passkey
		// provider are loaded only after the start, and a start without a
		// network has to find them here.
		const chunks = paths.filter((path) => path.startsWith('/_app/immutable/'));
		expect(chunks.length).toBeGreaterThan(20);

		// Of the folder every chapter shares: this chapter's manifest, and no
		// link-preview card.
		expect(paths.filter((path) => path.startsWith('/manifest/'))).toEqual([
			'/manifest/archived01.json'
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
