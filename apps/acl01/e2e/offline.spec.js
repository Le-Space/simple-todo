/**
 * acl01 without a network.
 *
 * The chapter links a web app manifest, so a browser offers to install it, and
 * until now an installed acl01 showed nothing on a reload without a network:
 * the lists were in IndexedDB and the app that reads them was not here.
 * `src/service-worker.js` keeps the app; these tests take the network away and
 * reload, because only a request for the document itself shows whether that
 * works. A click inside a page that is already running would pass without any
 * worker.
 *
 * What is asserted is what the README promises: kept in this browser, the
 * shared list and its todos come back, without a passkey and with one; a
 * private list of one's own comes back with them; and the worker fetches ahead
 * what a start needs.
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

/** The header's name for the list being written to: `· agua-casa-flor`, `· my list`. */
const listLabel = (/** @type {import('@playwright/test').Page} */ page) =>
	page.getByTestId('active-list-label');

/** @param {import('@playwright/test').Page} page */
async function reachesTheRelay(page) {
	// The control for "none of it came over a wire" after the reload: with a
	// network, this start does reach the relay.
	await expect
		.poll(async () => (await connectedPeers(page)).length, { timeout })
		.toBeGreaterThan(0);
}

test.describe('acl01 without a network', () => {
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
		const words = await listLabel(page).textContent();
		expect(words).toMatch(/^·\s+\S+-\S+-\S+$/);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await page.reload();

		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		await expect(listLabel(page)).toHaveText(words ?? '', { timeout });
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

	test('the passkey answers without a network, and it is the same identity', async ({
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
		expect(did).toMatch(/^did:/);

		const stamp = Date.now().toString(36);
		const kept = `passkey-offline-${stamp}`;
		await writeTodo(page, kept);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await page.reload();

		// A start without a network. The passkey is asked on this device and
		// answers on this device; no server takes part in a WebAuthn assertion.
		await waitForConsent(page);
		await passConsent(page, { identity: 'existing' });
		await expect(todoInput(page)).toBeEnabled({ timeout });
		await expect(page.getByTestId('own-did-value')).toHaveAttribute('data-did', did ?? '', {
			timeout
		});
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// And it signs: a todo written offline under that identity is taken.
		await writeTodo(page, `signed-offline-${stamp}`);
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);
	});

	test('a private list of one’s own comes back without a network, takes a todo and a grant', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 5);
		await addVirtualAuthenticator(page);

		await page.goto('/');
		await waitForConsent(page);
		await passConsent(page, { persistent: true, identity: 'create', label: 'Owner' });
		await expect(todoInput(page)).toBeEnabled({ timeout });

		// The chapter's own subject: a list whose access rules name this DID.
		const stamp = Date.now().toString(36);
		const name = `mine-${stamp}`;
		await page.getByTestId('new-list-name').fill(name);
		await page.getByTestId('new-list-create').click();
		await expect(page.getByTestId('new-list-created-name')).toHaveText(name, { timeout });
		await expect(page.getByTestId('active-list-kind')).toHaveText('Private list');
		const address = (await page.getByTestId('active-database-address').textContent())?.trim();
		expect(address).toMatch(/^\/orbitdb\//);
		const kept = `private-offline-${stamp}`;
		await writeTodo(page, kept);
		await reachesTheRelay(page);

		// A start without a network. The open list travels in the address bar
		// (`#db=…`), so the start opens the private list again by itself; nobody
		// has to find it in the switcher.
		const mine = page.locator(`[data-testid="list-switcher-open"][data-address="${address}"]`);
		const startOffline = async () => {
			await page.reload();
			await waitForConsent(page);
			await passConsent(page, { identity: 'existing' });
			await expect(todoInput(page)).toBeEnabled({ timeout });
			await expect(page.getByTestId('active-database-address')).toHaveText(address ?? '', {
				timeout
			});
			// Which lists are one's own is a database too, and it was kept: the
			// switcher has the list although nobody could be asked — as one's
			// own, under the name it was given, and the header says the same.
			await expect(mine).toHaveText(new RegExp(`^\\s*${name}\\s*· owner\\b`), { timeout });
			await expect(page.getByTestId('active-list-kind')).toHaveText('Private list', { timeout });
			await expect(page.getByTestId('active-list-label')).toHaveText(`· ${name}`);
		};

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline();
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// Whether this DID may write is checked against the list's own access
		// rules, which came back with it: no peer is asked for permission.
		const allowed = `allowed-offline-${stamp}`;
		await writeTodo(page, allowed);
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);

		// And the rules themselves can be changed: a grant is an entry in the
		// list's access database, written here like a todo. Whether whoever is
		// named learns of it once there is a network again is not covered here.
		const guest = `did:key:z6Mkoffline${stamp}`;
		const granted = page.locator(`[data-testid="permission-entry"][data-did="${guest}"]`);
		await page.getByTestId('permission-did-input').fill(guest);
		await page.getByTestId('permission-add').click();
		await expect(granted).toBeVisible({ timeout });
		await expect(page.getByTestId('permission-error')).toHaveCount(0);

		// Both are kept, not only shown: another start, still without a network.
		await startOffline();
		await expect(page.getByText(allowed, { exact: true })).toBeVisible({ timeout });
		await expect(granted).toBeVisible({ timeout });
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
		// Far more than the dialog needed: the P2P stack and the passkey
		// provider are loaded only after the start, and a start without a
		// network has to find them here.
		const chunks = paths.filter((path) => path.startsWith('/_app/immutable/'));
		expect(chunks.length).toBeGreaterThan(20);

		// Of the folder every chapter shares: this chapter's manifest, and no
		// link-preview card.
		expect(paths.filter((path) => path.startsWith('/manifest/'))).toEqual(['/manifest/acl01.json']);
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
