import { expect } from '@playwright/test';
import { isConsentOpen } from '@simple-todo/e2e-kit/consent.mjs';
import { normalizeSpanishMnemonic } from '@simple-todo/todo/spanish-mnemonic.js';
import { openSection } from './sections.mjs';

/**
 * Join the shared list behind three words, the way a person does after the
 * start: the lists tab, "Join a shared list", the share code, "Join" (#128).
 *
 * The start dialog used to take the words, ticked on its settings; it offers
 * that now only to words a link brought, so a spec passing `mnemonic` to
 * `passConsent` here fails at the field. Joining is also no new start any
 * more: the list is opened on the running node, so the dialog must not come
 * back for it, and this checks that it did not.
 *
 * Expects the app to be running: call it after `passConsent`, once the todo
 * input is enabled.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} words
 * @param {{ timeout?: number, via?: 'tab' | 'switch-list' }} [options]
 *   `via: 'switch-list'` reaches the tab through "Switch list" above the todos
 */
export async function joinSharedList(page, words, { timeout = 90_000, via = 'tab' } = {}) {
	if (via === 'switch-list') {
		await openSection(page, 'aufgaben');
		await page.getByTestId('switch-list').click();
		await expect(page.getByTestId('section-listen')).toBeVisible();
	} else {
		await openSection(page, 'listen');
	}
	expect(await isConsentOpen(page), 'the start dialog, on the way to the lists tab').toBe(false);

	const form = page.getByTestId('join-shared-list');
	await form.getByTestId('shared-list-mnemonic-input').fill(words);
	await form.getByTestId('join-shared-list-submit').click();

	const details = page.getByTestId('shared-list-details');
	await expect(details).toHaveAttribute('data-kind', 'shared', { timeout });
	await expect(details.getByTestId('active-shared-list-name')).toHaveText(
		normalizeSpanishMnemonic(words),
		{ timeout }
	);
	// The field is emptied once the list is on screen.
	await expect(form.getByTestId('shared-list-mnemonic-input')).toHaveValue('', { timeout });
	expect(await isConsentOpen(page), 'the start dialog, after joining').toBe(false);
}
