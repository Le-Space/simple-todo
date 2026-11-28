/**
 * #127: the same passkey on a device that never saw it finds its sealed home
 * list, by its name, with its todos.
 *
 * The story the film and the FAQ tell: nothing of the list is on the new
 * device, and nothing secret travels with the passkey either. The device
 * restores the identity from the authenticator, reads the PRF output, and
 * derives from it the same signing key -- so the same list registry -- and the
 * same X25519 key, which opens the registry's sealed names and the list key
 * the owner wrapped for herself.
 *
 * "A device that never saw it" is this browser with its storage wiped
 * (`forgetThisDevice`), as in passkey-restore.spec.js: the virtual
 * authenticator stays, and with it the PRF secret, which a copied credential
 * would not carry.
 *
 * The first device is wiped only once the relay holds every record the second
 * one needs: the registry, the list and its key store. Before that, the second
 * device asks for data that existed only on the wiped one -- measured on main
 * e400756 (27.11.2026): the wipe came 2.6 s after the first todo, the relay
 * connected at 4.8 s and held the list at 37 s. The relay's proof is no
 * substitute: it asks about one todo, not the registry or the key store.
 *
 * Timings are logged. Since #173 the home list of a fresh device opens once
 * the registry names it; before, it stayed "to come" until the first todo.
 *
 * #175: the first todo here is written at once, before the registry has
 * arrived, and a second one right behind it -- what someone who sees an empty
 * list does. Before #175 the first made a new list beside the old one. Now an
 * existing passkey's first todo waits up to 10 s for the registry, and the
 * second waits for the same list. Asked: both land in the old list, under its
 * old name, beside its old todo, and the registry names that one list only.
 */
import { test, expect } from '@playwright/test';
import { passConsent, waitForConsent } from '@simple-todo/e2e-kit/consent.mjs';
import { addVirtualAuthenticator, forgetThisDevice } from '@simple-todo/e2e-kit/webauthn.mjs';
import { openSection } from './sections.mjs';
import { waitUntilRelayHolds } from './relay-holds.mjs';

const timeout = 90_000;

/** @param {import('@playwright/test').Page} page */
const todoInput = (page) => page.getByPlaceholder('What needs to be done?');

/** @param {string} message */
function step(message) {
	console.log(`[second-device ${new Date().toISOString().slice(11, 19)}] ${message}`);
}

/** @param {import('@playwright/test').Page} page */
async function openedAddress(page) {
	const address = page.getByTestId('active-database-address');
	await expect(address).toHaveText(/^\/orbitdb\//, { timeout });
	return ((await address.textContent()) ?? '').trim();
}

test('a device that never saw this passkey finds its sealed home list, by name, with its todos', async ({
	page,
	request
}) => {
	test.setTimeout(480_000);
	page.on('console', (message) => {
		if (message.type() === 'error') console.log(`[page:error] ${message.text()}`);
	});
	await addVirtualAuthenticator(page);

	step('first device: a passkey, and the first todo makes the sealed home list');
	await page.goto('/');
	await waitForConsent(page);
	await passConsent(page, { persistent: true, identity: 'create', label: 'Traveller' });
	await expect(todoInput(page)).toBeEnabled({ timeout });
	const text = `travels-${Date.now().toString(36)}`;
	await todoInput(page).fill(text);
	await page.getByTestId('add-todo-submit').click();
	await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
	const home = await openedAddress(page);
	const name = ((await page.getByTestId('active-list-name').textContent()) ?? '').trim();
	expect(name).not.toBe('');
	expect(name).not.toContain('sealed-v1-');

	step('the relay is to hold the registry, the list and its key store before the wipe');
	/** @type {Array<{ role: string, address: string | null, records: Array<{ key: string, hash: string }> }>} */
	let databases = [];
	// The list's name goes into the key store after its key; wait for both.
	await expect
		.poll(
			async () => {
				databases = await page.evaluate(() =>
					/** @type {any} */ (window).__simpleTodoE2E.getRecordsToRestore()
				);
				return databases.every(
					({ role, address, records }) =>
						address &&
						records.length > 0 &&
						(role !== 'keys' || records.some(({ key }) => key === 'meta/name'))
				);
			},
			{ timeout }
		)
		.toBe(true);
	step(databases.map(({ role, records }) => `${role} ${records.length}`).join(', '));
	await waitUntilRelayHolds(request, databases, { timeout: 180_000, log: step });

	step('the device forgets everything; the passkey stays on the authenticator');
	await forgetThisDevice(page);
	await page.goto('/');
	await waitForConsent(page);
	const started = Date.now();
	await passConsent(page, { persistent: true, identity: 'existing' });
	await expect(todoInput(page)).toBeEnabled({ timeout: 120_000 });
	step(`started again after ${Date.now() - started} ms`);

	// #175: the first todo right away. Whether the registry was still to come
	// when it was written is logged and annotated, not asserted: a registry that
	// came first leaves nothing to wait for, and the outcome asked below is the
	// same either way.
	const pending = await page.getByTestId('active-list-heading').getAttribute('data-pending');
	const first = `first-${Date.now().toString(36)}`;
	const second = `second-${Date.now().toString(36)}`;
	step(
		`first todo after ${Date.now() - started} ms, home list ${pending === 'true' ? 'still to come' : 'already open'}`
	);
	if (pending !== 'true') {
		test.info().annotations.push({
			type: 'not measured',
			description: 'the home list was open before the first todo; #175 had nothing to wait for'
		});
	}
	await todoInput(page).fill(first);
	await page.getByTestId('add-todo-submit').click();
	const firstWritten = Date.now();
	const searched = await page
		.getByTestId('active-list-searching')
		.waitFor({ timeout: 2_000 })
		.then(
			() => true,
			() => false
		);
	const secondDuringWait = await page.getByTestId('active-list-searching').isVisible();
	await todoInput(page).fill(second);
	await page.getByTestId('add-todo-submit').click();
	step(
		`"Looking for your lists" ${searched ? 'shown' : 'not shown'}; second todo ${secondDuringWait ? 'during' : 'after'} the wait`
	);

	step('both todos go into the old list, which shows its name and old todo');
	await expect(page.getByText(first, { exact: true })).toBeVisible({ timeout });
	await expect(page.getByText(second, { exact: true })).toBeVisible({ timeout });
	await expect(page.getByTestId('active-database-address')).toHaveText(home, { timeout });
	step(`home list found after ${Date.now() - started} ms`);
	await expect(page.getByTestId('active-list-name')).toHaveText(name, { timeout });
	await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });
	step(`old todo readable after ${Date.now() - started} ms`);

	step('the registry names it too: its sealed name opened on this device');
	await openSection(page, 'listen');
	await expect(
		page.locator(`[data-testid="list-switcher-open"][data-address="${home}"]`)
	).toContainText(name, { timeout });

	// And no other: a list made here goes into the registry before its first
	// todo shows. Held past the 10 s a first todo may wait (REGISTRY_WAIT_MS in
	// home-list.js), so a list made by the end of a wait -- or of a second
	// one -- would be listed by now.
	const quiet = 12_000 - (Date.now() - firstWritten);
	if (quiet > 0) await page.waitForTimeout(quiet);
	await expect(page.getByTestId('list-switcher-open')).toHaveCount(1);
	step('exactly one home list');
});
