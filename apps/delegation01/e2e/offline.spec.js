/**
 * delegation01 without a network.
 *
 * The chapter links a web app manifest, so a browser offers to install it, and
 * until now an installed delegation01 showed nothing on a reload without a
 * network: the lists were in IndexedDB and the app that reads them was not
 * here. `src/service-worker.js` keeps the app; these tests take the network
 * away and reload, because only a request for the document itself shows
 * whether that works. A click inside a page that is already running would pass
 * without any worker.
 *
 * What is asserted is what the README promises: kept in this browser, the
 * shared list and its todos come back, without a passkey and with one; an
 * owner hands a todo over and takes it back; a delegate changes the todo
 * handed to them, and nothing else; and the worker fetches ahead what a start
 * needs.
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

/** @param {import('@playwright/test').Page} page @param {string} text */
const rowFor = (page, text) => page.locator(`[data-testid="todo-item"][data-todo-text="${text}"]`);

/** @param {import('@playwright/test').Page} page @param {string} text */
const checkbox = (page, text) => rowFor(page, text).getByTestId('todo-complete-checkbox');

/** @param {import('@playwright/test').Page} page @param {string} text */
const delegationStatus = (page, text) => rowFor(page, text).getByTestId('todo-delegation-status');

/** @param {import('@playwright/test').Page} page */
async function reachesTheRelay(page) {
	// The control for "none of it came over a wire" after the reload: with a
	// network, this start does reach the relay.
	await expect
		.poll(async () => (await connectedPeers(page)).length, { timeout })
		.toBeGreaterThan(0);
}

/**
 * A start without a network, by somebody whose passkey this browser keeps.
 *
 * The open list travels in the address bar (`#db=…`), so the start opens it
 * again by itself; nobody has to find it in the switcher.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} address the list that was open before the reload
 */
async function startOffline(page, address) {
	await page.reload();
	await waitForConsent(page);
	await passConsent(page, { identity: 'existing' });
	await expect(todoInput(page)).toBeEnabled({ timeout });
	await expect(page.getByTestId('active-database-address')).toHaveText(address, { timeout });
}

/** @param {import('@playwright/test').Page} page */
async function activeAddress(page) {
	const shown = page.getByTestId('active-database-address');
	await expect(shown).toHaveText(/^\s*\/orbitdb\//, { timeout });
	return ((await shown.textContent()) ?? '').trim();
}

test.describe('delegation01 without a network', () => {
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

	test('an owner hands a todo over and takes it back without a network', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 5);
		await addVirtualAuthenticator(page);

		await page.goto('/');
		await waitForConsent(page);
		await passConsent(page, { persistent: true, identity: 'create', label: 'Owner' });
		await expect(todoInput(page)).toBeEnabled({ timeout });

		const stamp = Date.now().toString(36);
		const name = `mine-${stamp}`;
		await page.getByTestId('new-list-name').fill(name);
		await page.getByTestId('new-list-create').click();
		await expect(page.getByTestId('new-list-created-name')).toHaveText(name, { timeout });
		await expect(page.getByTestId('active-list-kind')).toHaveText('Private list');
		const address = await activeAddress(page);
		const kept = `private-offline-${stamp}`;
		await writeTodo(page, kept);
		await reachesTheRelay(page);

		// Which lists are one's own is a database too, and it was kept: the
		// switcher has the list although nobody could be asked. What the header
		// calls it after a reload is not asked here: the start opens the list
		// while the registry is still being read, and whichever is first decides
		// between the name it was given and the database's own.
		const mine = page.locator(`[data-testid="list-switcher-open"][data-address="${address}"]`);

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline(page, address);
		await expect(mine).toBeVisible({ timeout });
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// The chapter's own subject. A delegation is a field on the todo, so
		// handing one over is the owner rewriting her own entry: nothing that
		// needs the delegate, or anybody else. Whether whoever is named learns
		// of it once there is a network again is not covered here.
		const guest = `did:key:z6Mkoffline${stamp}`;
		const row = rowFor(page, kept);
		await row.getByTestId('todo-delegate-open').click();
		await row.getByTestId('todo-delegate-did-input').fill(guest);
		await row.getByTestId('todo-delegate-save').click();
		await expect(delegationStatus(page, kept)).toHaveText('active', { timeout });
		await expect(row.getByTestId('todo-delegate')).toHaveAttribute('data-did', guest);

		// A new todo can be handed over as it is written, which shows that the
		// list came back on the controller that knows delegation: the form
		// offers the choice only then.
		const handed = `handed-offline-${stamp}`;
		await todoInput(page).fill(handed);
		await page.getByTestId('add-todo-delegate-toggle').check();
		await page.getByTestId('add-todo-delegate-did').fill(guest);
		await page.getByRole('button', { name: 'Add TODO' }).click();
		await expect(delegationStatus(page, handed)).toHaveText('active', { timeout });
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);

		// And taken back, the same way.
		await rowFor(page, handed).getByTestId('todo-revoke-delegation').click();
		await expect(delegationStatus(page, handed)).toHaveText('revoked', { timeout });

		// All of it is kept, not only shown: another start, still without a
		// network.
		await startOffline(page, address);
		await expect(mine).toBeVisible({ timeout });
		await expect(delegationStatus(page, kept)).toHaveText('active', { timeout });
		await expect(rowFor(page, kept).getByTestId('todo-delegate')).toHaveAttribute(
			'data-did',
			guest
		);
		await expect(delegationStatus(page, handed)).toHaveText('revoked', { timeout });
		expect(await connectedPeers(page)).toEqual([]);
	});

	test('a delegate changes the todo handed to them without a network, and nothing else', async ({
		browser
	}) => {
		test.setTimeout(timeout * 6);

		/** @param {string} label */
		const person = async (label) => {
			const context = await browser.newContext();
			const page = await context.newPage();
			await addVirtualAuthenticator(page);
			await page.goto('/');
			await waitForConsent(page);
			await passConsent(page, { persistent: true, identity: 'create', label });
			await expect(todoInput(page)).toBeEnabled({ timeout });
			const did = (await page.getByTestId('own-did-value').getAttribute('data-did')) ?? '';
			expect(did).toMatch(/^did:/);
			return { context, page, did };
		};
		const alice = await person('Alice');
		const bob = await person('Bob');

		try {
			// With a network, and both present: Alice hands one todo to Bob and
			// keeps another, and Bob opens her list by its address.
			const stamp = Date.now().toString(36);
			const handed = `handed-to-bob-${stamp}`;
			const hers = `alices-own-${stamp}`;
			await alice.page.getByTestId('new-list-create').click();
			await expect(alice.page.getByTestId('add-todo-delegate-toggle')).toBeVisible({ timeout });
			await todoInput(alice.page).fill(handed);
			await alice.page.getByTestId('add-todo-delegate-toggle').check();
			await alice.page.getByTestId('add-todo-delegate-did').fill(bob.did);
			await alice.page.getByRole('button', { name: 'Add TODO' }).click();
			await expect(delegationStatus(alice.page, handed)).toHaveText('active', { timeout });
			await alice.page.getByTestId('add-todo-delegate-toggle').uncheck();
			await writeTodo(alice.page, hers);
			await expect(delegationStatus(alice.page, hers)).toHaveCount(0);
			const address = await activeAddress(alice.page);

			// Opening by address fetches the list from whoever has it, so both
			// browsers have to have found each other first; and a first attempt
			// can still time out, which a person answers by pressing again.
			await expect
				.poll(async () => (await connectedPeers(bob.page)).length, { timeout })
				.toBeGreaterThanOrEqual(2);
			await bob.page.getByTestId('open-db-address-input').fill(address);
			let opened = false;
			for (let attempt = 1; attempt <= 3 && !opened; attempt++) {
				await bob.page.getByTestId('open-db-button').click();
				opened = await expect(bob.page.getByTestId('active-database-address'))
					.toHaveText(address, { timeout })
					.then(
						() => true,
						() => false
					);
			}
			expect(opened, 'Bob could not open the list by its address').toBe(true);
			await expect(rowFor(bob.page, handed)).toHaveAttribute('data-role', 'delegate', { timeout });
			await expect(rowFor(bob.page, hers)).toHaveAttribute('data-role', 'none', { timeout });
			await expect(checkbox(bob.page, handed)).not.toBeChecked();

			// Alice leaves altogether before Bob loses his network. A browser
			// that no longer exists cannot be where anything below came from, and
			// a direct connection to her would have outlived `setOffline`.
			await controlledByWorker(bob.page);
			await alice.context.close();
			await bob.context.setOffline(true);
			await startOffline(bob.page, address);
			expect(await connectedPeers(bob.page)).toEqual([]);

			// What Bob may do was decided by Alice's entry, and that came back
			// with the list: nobody is asked whether the delegation still holds.
			await expect(rowFor(bob.page, handed)).toHaveAttribute('data-role', 'delegate', { timeout });
			await expect(rowFor(bob.page, hers)).toHaveAttribute('data-role', 'none');
			await expect(checkbox(bob.page, hers)).toBeDisabled();

			// A delegated write asks for the passkey first, and the passkey
			// answers on this device. Then the action is written into Bob's copy
			// of the list. Whether it reaches Alice once there is a network again
			// is not covered here.
			await checkbox(bob.page, handed).check();
			const asked = bob.page.getByTestId('delegated-auth-state');
			await expect(asked).toHaveAttribute('data-state', 'success', { timeout });
			await expect(asked).toHaveAttribute('data-action', 'set-completed');
			await expect(checkbox(bob.page, handed)).toBeChecked({ timeout });

			// Nothing else is his, without a network as with one: the refusal
			// comes from the list's own access rules, on this device.
			const intruder = `intruder-${stamp}`;
			await todoInput(bob.page).fill(intruder);
			await bob.page.getByRole('button', { name: 'Add TODO' }).click();
			await expect(bob.page.getByText(/no write permission/i)).toBeVisible({ timeout });
			await expect(bob.page.getByText(intruder, { exact: true })).toHaveCount(0);

			// The tick is kept, not only shown: another start, still without a
			// network.
			await startOffline(bob.page, address);
			await expect(checkbox(bob.page, handed)).toBeChecked({ timeout });
			await expect(rowFor(bob.page, handed).getByTestId('todo-updated-by')).toBeVisible({
				timeout
			});
			await expect(bob.page.getByText(intruder, { exact: true })).toHaveCount(0);
			expect(await connectedPeers(bob.page)).toEqual([]);
		} finally {
			await Promise.allSettled([alice.context.close(), bob.context.close()]);
		}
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
			'/manifest/delegation01.json'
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
