import { test, expect } from '@playwright/test';
import {
	openReadyApp as openApp,
	createPasskey,
	restorePasskey,
	expectAppReady,
	openListTab,
	pinTechnicalView
} from './open-app.mjs';

// Chapter (acl01), issue #114 step 3: the registry.
//
// Which lists you own lives in its own OrbitDB database, not in localStorage,
// so it replicates with the identity. Its name is derived from a signature the
// identity makes over a fixed string rather than from the DID — a DID-derived
// name would let anyone who has seen one of your todos enumerate every list you
// own, because OrbitDB gates appends, not reads.
//
// This chapter keeps everything in the browser, so the registry and the lists
// are on the device and both come back after a reload — a list of your own
// under the name you gave it.

const testUrl = '/';
const timeout = 90000;

test.describe('list registry (#114)', () => {
	test('created lists appear in the switcher', async ({ page }) => {
		test.setTimeout(timeout * 4);
		await addVirtualAuthenticator(page);
		await openReadyApp(page);

		const first = `alpha-${Date.now().toString(36)}`;
		const second = `beta-${Date.now().toString(36)}`;

		await createList(page, first);
		await createList(page, second);

		const switcher = page.getByTestId('list-switcher');
		await expect(switcher).toBeVisible({ timeout });
		await expect(switcher).toContainText(first);
		await expect(switcher).toContainText(second);

		// The list created last is the one being written to.
		await expect(page.getByTestId('active-list-label')).toHaveText(`· ${second}`);
	});

	// Opening a list by its address — through the switcher, or from the `#db=`
	// in the address bar after a reload — recorded it under its database name,
	// suffix and all, over the name it had been given.
	test('reaching a list of your own through the switcher leaves its name alone', async ({
		page
	}) => {
		test.setTimeout(timeout * 4);
		await addVirtualAuthenticator(page);
		await openReadyApp(page);

		const first = `mine-${Date.now().toString(36)}`;
		const second = `other-${Date.now().toString(36)}`;
		await createList(page, first);
		const firstAddress = await currentAddress(page);
		await createList(page, second);

		await switchTo(page, firstAddress);
		await expectOwnList(page, { name: first, address: firstAddress });
	});

	// Everything needed is on the device: the registry, the list, and the
	// address of the open list in the address bar (`#db=`). A start opens that
	// address while the registry is still being read, and a list the registry
	// had not been asked about yet was taken for somebody else's — shown as
	// "Opened list" under its database name.
	//
	// Without a passkey, on purpose: this chapter starts anonymously after
	// every reload, and the anonymous identity owns the lists it makes. It is
	// the identity that is back when the list from the address bar opens.
	test('a list of your own is still yours, under its name, after two reloads', async ({ page }) => {
		test.setTimeout(timeout * 6);
		await pinTechnicalView(page);
		await openApp(page, { url: testUrl, timeout });

		const name = `kept-${Date.now().toString(36)}`;
		await createList(page, name);
		const address = await currentAddress(page);
		await expectOwnList(page, { name, address });

		for (const visit of ['first', 'second']) {
			await test.step(`the ${visit} reload`, async () => {
				await page.reload();
				await expectAppReady(page, timeout);
				// The list from the address bar, not the shared one the start opens first.
				await expect(page.getByTestId('active-database-address')).toHaveText(address, { timeout });
				await expectOwnList(page, { name, address });
				// And once more through the switcher, whose button is busy until the
				// open has been recorded: what the registry holds after it is what
				// the next start reads.
				await switchTo(page, address);
				await expectOwnList(page, { name, address });
			});
		}
	});

	// With a passkey the way back is longer. The start after a reload is
	// anonymous, and to the anonymous identity the list in the address bar is
	// somebody else's: it records it as a guest's, under its database name. When
	// the passkey comes back, the anonymous registry is carried across into the
	// passkey's — and that entry replaced the name the owner had given.
	test('a passkey’s own list keeps its name when the passkey comes back after a reload', async ({
		page
	}) => {
		test.setTimeout(timeout * 6);
		await addVirtualAuthenticator(page);
		await openReadyApp(page);

		const name = `passkey-${Date.now().toString(36)}`;
		await createList(page, name);
		const address = await currentAddress(page);
		await expectOwnList(page, { name, address });
		const entry = page.locator(`[data-testid="list-switcher-open"][data-address="${address}"]`);

		await page.reload();
		await expectAppReady(page, timeout);
		await expect(page.getByTestId('active-database-address')).toHaveText(address, { timeout });
		// Anonymous, the list is one that was opened, and the anonymous registry
		// says so. Waited for: this entry is what gets carried across.
		await expect(page.getByTestId('active-list-kind')).toHaveText('Opened list', { timeout });
		await openListTab(page, 'create');
		await expect(entry).toHaveText(/· guest\b/, { timeout });

		await restorePasskey(page, { timeout });
		// The carried entries are staged in storage and cleared once they are in
		// the passkey's registry.
		await page.waitForFunction(() => localStorage.getItem('qr01.registryHandoff') === null);
		await openListTab(page, 'create');
		await expect(entry).toHaveText(new RegExp(`^\\s*${name}\\s*· owner\\b`), { timeout });
	});

	test('switching lists changes the active list', async ({ page }) => {
		test.setTimeout(timeout * 4);
		await addVirtualAuthenticator(page);
		await openReadyApp(page);

		const first = `one-${Date.now().toString(36)}`;
		const second = `two-${Date.now().toString(36)}`;
		await createList(page, first);
		const firstAddress = await currentAddress(page);
		await createList(page, second);

		await expect(page.getByTestId('active-list-label')).toHaveText(`· ${second}`);

		// Switch back to the first list through the switcher.
		await page
			.locator(`[data-testid="list-switcher-open"][data-address="${firstAddress}"]`)
			.click();

		await expect(page.getByTestId('active-list-label')).toHaveText(`· ${first}`, { timeout });
		await expect(page.getByTestId('active-database-address')).toHaveText(firstAddress, {
			timeout
		});
	});

	test('the registry name is not derivable from the DID', async ({ page }) => {
		test.setTimeout(timeout * 3);
		await addVirtualAuthenticator(page);
		await openReadyApp(page);
		await createList(page, 'anything');

		const did = await page.getByTestId('own-did-value').getAttribute('data-did');
		expect(did).toBeTruthy();

		// The guard this design exists for: the registry's name must not contain
		// the DID, or anyone who has seen a todo of yours could open it.
		const registryName = await page.getByTestId('list-switcher').getAttribute('data-registry-name');

		expect(registryName).toMatch(/^list-registry-[0-9a-f]{32}$/);
		expect(registryName).not.toContain(String(did));
	});

	test('forgetting a list removes it from the switcher only', async ({ page }) => {
		test.setTimeout(timeout * 4);
		await addVirtualAuthenticator(page);
		await openReadyApp(page);

		const name = `forget-${Date.now().toString(36)}`;
		await createList(page, name);
		const address = await currentAddress(page);
		await expect(page.getByTestId('list-switcher')).toContainText(name);

		await page.locator(`[data-testid="list-switcher-forget"][data-address="${address}"]`).click();
		// The switcher stays: the default shared list registers itself at startup,
		// so there is always at least one entry. What has to go is this entry.
		await expect(
			page.locator(`[data-testid="list-switcher-open"][data-address="${address}"]`)
		).toHaveCount(0, { timeout });
		await expect(page.getByTestId('list-switcher')).not.toContainText(name);

		// The database is untouched: opening it by address works and re-registers it.
		await openListTab(page, 'open');
		await page.getByTestId('open-db-address-input').fill(address);
		await page.getByTestId('open-db-button').click();
		await expect(page.getByTestId('active-database-address')).toHaveText(address, { timeout });
		// Back to the tab the switcher lives in. Opening by address happens in a
		// different one, and the switcher is not merely hidden there — the tab
		// body renders with `{#if}`, so it is absent from the DOM entirely and
		// the assertion waits for an element that cannot appear.
		await openListTab(page, 'create');
		await expect(page.getByTestId('list-switcher')).toContainText(address, { timeout });
	});
});

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function createList(page, name) {
	await openListTab(page, 'create');
	await page.getByTestId('new-list-name').fill(name);
	await page.getByTestId('new-list-create').click();
	await expect(page.getByTestId('new-list-created-name')).toHaveText(name, { timeout });
}

/**
 * Open a list through the switcher, and wait until the open is over: the
 * switcher's buttons are disabled while one is under way, and recording the
 * list in the registry is its last step.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} address
 */
async function switchTo(page, address) {
	// The switcher is in the tab lists are made in.
	await openListTab(page, 'create');
	const entry = page.locator(`[data-testid="list-switcher-open"][data-address="${address}"]`);
	await entry.click();
	await expect(entry).toBeEnabled({ timeout });
	await expect(page.getByTestId('active-database-address')).toHaveText(address, { timeout });
}

/**
 * The open list is one of your own, in the header and in the registry: under
 * the name it was given, not the database's (the name plus a unique suffix).
 *
 * @param {import('@playwright/test').Page} page
 * @param {{ name: string, address: string }} list
 */
async function expectOwnList(page, { name, address }) {
	await expect(page.getByTestId('active-list-kind')).toHaveText('Private list', { timeout });
	await expect(page.getByTestId('active-list-label')).toHaveText(`· ${name}`);
	// The entry reads "<name> · <role> · open <address>"; the name is followed
	// by the role, so a name that grew a suffix does not match.
	await openListTab(page, 'create');
	await expect(
		page.locator(`[data-testid="list-switcher-open"][data-address="${address}"]`)
	).toHaveText(new RegExp(`^\\s*${name}\\s*· owner\\b`), { timeout });
}

/** @param {import('@playwright/test').Page} page */
async function currentAddress(page) {
	const address = (await page.getByTestId('active-database-address').textContent())?.trim();
	if (!address) throw new Error('no active database address');
	return address;
}

/** @param {import('@playwright/test').Page} page */
async function addVirtualAuthenticator(page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			ctap2Version: 'ctap2_1',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			hasLargeBlob: true,
			automaticPresenceSimulation: true
		}
	});
}

/** @param {import('@playwright/test').Page} page */
async function openReadyApp(page) {
	const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	// The shared helper, not a copy of it. This spec kept its own inline passkey
	// flow with a plain "wait until the app looks ready" after the click, which
	// is the race `createPasskey` exists to avoid — and because the copy lived
	// here, two rounds of fixing that race in open-app.mjs changed nothing at
	// all for these four tests. Measured: the passkey restart still landed
	// between filling the list name and clicking create, so the remount cleared
	// the field and the list was created under the default name.
	// These assertions read the mnemonic block and the OrbitDB address, which
	// only exist in the technical view.
	await pinTechnicalView(page);
	await openApp(page, { url: testUrl, timeout });
	await createPasskey(page, {
		userId: `${runId}@example.com`,
		displayName: `User ${runId}`,
		timeout
	});
}
