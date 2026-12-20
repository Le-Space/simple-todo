/**
 * invoice01 without a network.
 *
 * The chapter links a web app manifest, so a browser offers to install it, and
 * its README says an invoice is written, issued, exported and cancelled
 * offline. Until now that held only in a page that was already open: on a
 * reload without a network an installed invoice01 showed nothing, because the
 * lists were in IndexedDB and the app that reads them was not here.
 * `src/service-worker.js` keeps the app; these tests take the network away and
 * reload, because only a request for the document itself shows whether that
 * works. A click inside a page that is already running would pass without any
 * worker.
 *
 * What is asserted is what the README promises: kept in this browser, the
 * shared list and its todos come back, without a passkey and with one; an
 * invoice is written, issued, drawn as a PDF and cancelled after a start
 * without a network; a sealed list of one's own is read back; and the worker
 * fetches ahead what a start needs.
 */
import { test, expect } from '@playwright/test';
import { passConsent, waitForConsent } from '@simple-todo/e2e-kit/consent.mjs';
import { cachedPaths, connectedPeers, controlledByWorker } from '@simple-todo/e2e-kit/offline.mjs';
import { addVirtualAuthenticator } from '@simple-todo/e2e-kit/webauthn.mjs';
import { openSection } from './sections.mjs';

const timeout = 90_000;

/** @param {import('@playwright/test').Page} page */
const todoInput = (page) => page.getByPlaceholder('What needs to be done?');

/** @param {import('@playwright/test').Page} page @param {string} text */
async function writeTodo(page, text) {
	await openSection(page, 'aufgaben');
	await todoInput(page).fill(text);
	await todoInput(page).press('Enter');
	await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
}

/**
 * The lists tab's name for the list being written to: `· agua-casa-flor`. Its
 * section may be closed, which hides the text and still lets it be read.
 */
const listLabel = (/** @type {import('@playwright/test').Page} */ page) =>
	page.getByTestId('active-list-label');

/** @param {import('@playwright/test').Page} page */
const activeAddress = (page) => page.getByTestId('active-database-address');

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
 * A list of one's own, as the lists tab makes it.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {{ seal?: boolean }} [options]
 * @returns {Promise<string>} its address
 */
async function createList(page, name, { seal = false } = {}) {
	await openSection(page, 'listen');
	await page.getByTestId('new-list-name').fill(name);
	await page.getByTestId('new-list-seal').setChecked(seal);
	await page.getByTestId('new-list-create').click();
	await expect(page.getByTestId('new-list-created-name')).toHaveText(name, { timeout });
	await expect(page.getByTestId('new-list-created-sealed')).toHaveCount(seal ? 1 : 0);
	await expect(activeAddress(page)).toHaveText(/^\s*\/orbitdb\//, { timeout });
	return ((await activeAddress(page).textContent()) ?? '').trim();
}

/**
 * A start without a network, by somebody whose passkey this browser keeps.
 *
 * The passkey is asked on this device and answers on this device; no server
 * takes part in a WebAuthn assertion. The chapter remembers the open list, so
 * the start comes back to it by itself.
 *
 * @param {import('@playwright/test').Page} page
 * @param {{ did: string, address: string }} before the identity and the open list before the reload
 */
async function startOffline(page, { did, address }) {
	await page.reload();
	await waitForConsent(page);
	await passConsent(page, { identity: 'existing' });
	await expect(todoInput(page)).toBeEnabled({ timeout });
	await expect(page.getByTestId('own-did-value')).toHaveAttribute('data-did', did, { timeout });
	await expect(activeAddress(page)).toHaveText(address, { timeout });
}

/**
 * §14 Abs. 4 UStG: an invoice names who is charging, and the foot names where
 * the money goes.
 *
 * @param {import('@playwright/test').Page} page
 */
async function fillIssuer(page) {
	await page.getByTestId('invoice-settings-open').click();
	await page.getByTestId('issuer-name').fill('Beispiel UG (haftungsbeschränkt)');
	await page.getByTestId('issuer-address').fill('Beispielallee 12\n12345 Musterstadt');
	await page.getByTestId('issuer-vatid').fill('DE123456789');
	await page.getByTestId('register-court').fill('Amtsgericht Musterstadt');
	await page.getByTestId('register-number').fill('HRB 100200');
	await page.getByTestId('register-director').fill('Jonas Reuter');
	await page.getByTestId('bank-name').fill('Beispielbank');
	await page.getByTestId('bank-iban').fill('DE89370400440532013000');
	await page.getByTestId('bank-bic').fill('COBADEFFXXX');
	await page.getByTestId('invoice-settings-save').click();
	await expect(page.getByTestId('invoice-message')).toBeVisible({ timeout });
}

test.describe('invoice01 without a network', () => {
	test.afterEach(async ({ context }) => {
		await context.setOffline(false);
	});

	test('kept in this browser, the shared list and its todos come back on a reload', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 4);

		// As a person starts it without a passkey: nothing switched off, the
		// relay included. The reload below must not depend on somebody having
		// prepared for it.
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
		const did = await startWithNewPasskey(page, 'Offline');
		const address = ((await activeAddress(page).textContent()) ?? '').trim();

		const stamp = Date.now().toString(36);
		const kept = `passkey-offline-${stamp}`;
		await writeTodo(page, kept);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline(page, { did, address });
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		// And it signs: a todo written offline under that identity is taken.
		await writeTodo(page, `signed-offline-${stamp}`);
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);
	});

	test('an invoice is written, issued, drawn as a PDF and cancelled without a network', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 6);
		const did = await startWithNewPasskey(page, 'Issuer');

		// An invoice needs a list of one's own. It is made with a network;
		// everything about invoices below happens without one.
		const stamp = Date.now().toString(36);
		const address = await createList(page, `invoices-${stamp}`);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline(page, { did, address });
		expect(await connectedPeers(page)).toEqual([]);

		await openSection(page, 'rechnungen');
		await expect(page.getByTestId('invoice-empty')).toBeVisible({ timeout });
		await fillIssuer(page);

		// The number comes from this identity's own series, which is why two
		// devices without a network need not ask each other for one.
		await page.getByTestId('invoice-new').click();
		const announced = (await page.getByTestId('invoice-next-number').textContent()) ?? '';
		const number = /\d{4}-\d{5}-001/.exec(announced)?.[0] ?? '';
		expect(number, `a first number of this identity's series in: ${announced}`).not.toBe('');

		const customer = `Offline GmbH ${stamp}`;
		await page.getByTestId('invoice-customer-name').fill(customer);
		await page.getByTestId('invoice-customer-address').fill('Marktplatz 7\n12345 Musterstadt');
		await page.getByTestId('invoice-line-description').fill('Tagessatz Entwicklung');
		await page.getByTestId('invoice-line-quantity').fill('2');
		await page.getByTestId('invoice-line-price').fill('500,00');
		await expect(page.getByTestId('invoice-gross')).toHaveText(/1\.190,00/, { timeout: 10_000 });

		await page.getByTestId('invoice-issue').click();
		await expect(page.getByTestId('invoice-message')).toContainText(number, { timeout });
		const row = page.getByTestId('invoice-row').first();
		await expect(row).toContainText(customer);
		await expect(row).toContainText('1.190,00');

		// The PDF is drawn in this browser. The code that draws it, the font it
		// embeds and the GiroCode's encoder are loaded when the button is
		// pressed, so without a network they have to come out of the cache.
		const download = page.waitForEvent('download', { timeout });
		await row.getByTestId('invoice-pdf').click();
		const file = await download;
		expect(file.suggestedFilename()).toBe(`Rechnung-${number}.pdf`);
		const path = await file.path();
		const { readFile } = await import('node:fs/promises');
		const bytes = await readFile(path);
		expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
		expect(bytes.length).toBeGreaterThan(10_000);

		// What was issued is kept, not only shown: another start, still without
		// a network.
		await startOffline(page, { did, address });
		await openSection(page, 'rechnungen');
		const kept = page.getByTestId('invoice-row').filter({ hasText: customer });
		await expect(kept).toHaveCount(1, { timeout });
		await expect(kept).toContainText(number);
		await expect(kept.getByTestId('invoice-edit')).toHaveCount(0);

		// And it is cancelled the way the chapter cancels: a Storno with the
		// amounts taken back, as a draft to look at.
		page.once('dialog', (dialog) => dialog.accept());
		await kept.getByTestId('invoice-storno').click();
		await expect(page.getByTestId('invoice-form')).toBeVisible({ timeout });
		await expect(page.getByTestId('invoice-gross')).toHaveText(/-1\.190,00/, { timeout: 10_000 });
		expect(await connectedPeers(page)).toEqual([]);
	});

	test('a sealed list of one’s own is read back without a network, and takes a todo', async ({
		page,
		context
	}) => {
		test.setTimeout(timeout * 5);
		const did = await startWithNewPasskey(page, 'Sealer');

		/** Whether each entry of the open list's log left this browser sealed. */
		const sealing = () =>
			page.evaluate(
				() =>
					/** @type {Promise<{ sealed: boolean }[]>} */ (
						/** @type {any} */ (window).__simpleTodoE2E.getActiveLogSealing()
					)
			);

		const stamp = Date.now().toString(36);
		const address = await createList(page, `sealed-${stamp}`, { seal: true });
		const kept = `sealed-offline-${stamp}`;
		await writeTodo(page, kept);
		const before = await sealing();
		expect(before.length).toBeGreaterThan(0);
		expect(before.every((entry) => entry.sealed)).toBe(true);
		await reachesTheRelay(page);

		await controlledByWorker(page);
		await context.setOffline(true);
		await startOffline(page, { did, address });

		// Read back: the entries were kept here, and so was the vault the key
		// is reached through. The passkey opens it again, on this device.
		await expect(page.getByText(kept, { exact: true })).toBeVisible({ timeout });
		expect(await connectedPeers(page)).toEqual([]);

		await writeTodo(page, `written-sealed-${stamp}`);
		await expect(page.getByText(/Failed to add todo/)).toHaveCount(0);
		const after = await sealing();
		expect(after.length).toBeGreaterThan(before.length);
		expect(after.every((entry) => entry.sealed)).toBe(true);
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
		// Far more than the dialog needed: the P2P stack, the passkey provider
		// and what draws a PDF are loaded only when they are used, and without
		// a network they have to be found here.
		const chunks = paths.filter((path) => path.startsWith('/_app/immutable/'));
		expect(chunks.length).toBeGreaterThan(20);

		// Of the folder every chapter shares: this chapter's manifest, and no
		// link-preview card.
		expect(paths.filter((path) => path.startsWith('/manifest/'))).toEqual([
			'/manifest/invoice01.json'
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
