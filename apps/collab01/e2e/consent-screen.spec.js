import { test, expect } from '@playwright/test';
import {
	backToStart,
	consentModal,
	isConsentOpen,
	openAdvanced,
	passConsent,
	privacyClauses,
	waitForConsent
} from '@simple-todo/e2e-kit/consent.mjs';

// Chapter (collab01): the shared consent dialog in its short form (#129),
// with the dialog's own small catalogue in English and German. Four
// acknowledgement checkboxes once gated the way out, then one tick; now the
// press on the button is the consent, and the statement it accepts is one
// screen further.

const timeout = 30000;

test.describe('Consent screen', () => {
	test('the press on the button is the consent: no tick, and the first screen is short', async ({
		page
	}) => {
		await page.goto('/');
		await waitForConsent(page);

		// The dialog's heading says what the chapter is for; the page header its name.
		expect(
			await page.evaluate(
				() =>
					document.querySelector('[data-testid="consent-modal"]')?.shadowRoot?.querySelector('h2')
						?.textContent
			)
		).toContain('A list you share with three words');
		await expect(page.getByTestId('consent-promise')).toContainText('the same three Spanish words');
		const summary = page.getByTestId('consent-summary').locator('li');
		await expect(summary).toHaveCount(3);
		await expect(summary.nth(0)).toContainText('not encrypted');
		await expect(summary.nth(2)).toContainText('In memory only');
		await expect(page.getByTestId('consent-settings')).toBeHidden();

		const proceed = page.getByTestId('consent-proceed');
		await expect(page.getByTestId('consent-accept')).toHaveCount(0);
		await expect(proceed).toHaveText('Start');
		await expect(proceed).toHaveAttribute('aria-disabled', 'false');
		await expect(page.getByTestId('consent-agreement')).toContainText(
			'By starting you accept the notices.'
		);

		await proceed.click();
		expect(await isConsentOpen(page)).toBe(false);
		await expect(page.locator('main h1').filter({ hasText: 'Collab-Todo' })).toBeVisible();
		await expect(page.getByPlaceholder('What needs to be done?')).toBeEnabled({ timeout });
	});

	test('names the requirement that is actually holding the button, and leads to it', async ({
		page
	}) => {
		// The three words arrive generated and valid, so nothing holds the button
		// until somebody types words that are not three Spanish ones.
		await page.goto('/');
		await waitForConsent(page);
		const proceed = page.getByTestId('consent-proceed');
		const field = consentModal(page).getByTestId('shared-list-mnemonic-input');

		await openAdvanced(page);
		await field.fill('not three words');
		await expect(proceed).toHaveAttribute('aria-disabled', 'true');
		await expect(page.getByTestId('consent-hint')).toContainText(
			'Enter three Spanish words to continue'
		);

		await backToStart(page);
		// `dispatchEvent`, because Playwright refuses to click an aria-disabled button.
		await proceed.dispatchEvent('click');
		await expect(page.getByTestId('consent-settings')).toBeVisible();
		await expect(field).toBeFocused();

		await field.fill('bosque-coral-brisa');
		await expect(proceed).toHaveAttribute('aria-disabled', 'false');
	});

	test('Escape is not a way out, and starts nothing', async ({ page }) => {
		await page.goto('/');
		await waitForConsent(page);
		for (let press = 0; press < 3; press += 1) {
			await page.keyboard.press('Escape');
			await page.waitForTimeout(300);
			expect(await isConsentOpen(page), `after Escape #${press + 1}`).toBe(true);
		}
		await expect(page.getByPlaceholder('What needs to be done?')).toBeDisabled();
	});

	test('kept in this browser, the decision is kept too: no dialog after a reload', async ({
		page
	}) => {
		// "Don't show this again" is gone with the tick. Keeping things keeps the
		// decision with them; in memory mode nothing survives the reload by
		// design (#9).
		await page.goto('/');
		await passConsent(page, { persistent: true });
		const savedMnemonic = await page.evaluate(() =>
			localStorage.getItem('simpleTodo.sharedListMnemonic.v1')
		);
		expect(savedMnemonic).toMatch(/^.+-.+-.+$/);
		await expect(page.getByPlaceholder('What needs to be done?')).toBeEnabled({ timeout });

		await page.reload();
		// The dialog does not come back; the list it remembered opens.
		await expect(page.getByPlaceholder('What needs to be done?')).toBeEnabled({ timeout });
		expect(await isConsentOpen(page)).toBe(false);
		const sharedListDetails = page.getByTestId('shared-list-details');
		await expect(sharedListDetails).toBeVisible({ timeout });
		await sharedListDetails.getByText('Shared list', { exact: true }).click();
		await expect(sharedListDetails.getByTestId('active-shared-list-name')).toHaveText(
			savedMnemonic ?? ''
		);

		await page.evaluate(() => localStorage.clear());
	});

	test('in memory only, nothing is kept, the decision included: a reload asks again', async ({
		page
	}) => {
		await page.goto('/');
		await passConsent(page, { persistent: false });
		await expect(page.getByPlaceholder('What needs to be done?')).toBeEnabled({ timeout });
		await page.reload();
		await waitForConsent(page);
		expect(await isConsentOpen(page)).toBe(true);
	});

	test('says what this chapter does to your data, and follows the storage choice', async ({
		page
	}) => {
		await page.goto('/');
		await waitForConsent(page);
		const clauses = privacyClauses(page);

		for (const claim of [
			'no server',
			'public IPFS gateway',
			'relay and bootstrap nodes',
			'not encrypted',
			'another browser or device',
			// Quoted: the cookie line names "in memory only" too, as the mode in
			// which this dialog asks again.
			'"in memory only"',
			'No tracking cookies'
		]) {
			await expect(clauses.filter({ hasText: claim })).toHaveCount(1);
		}
		await expect(clauses).toHaveCount(7);
		await expect(clauses.last()).toContainText('No tracking cookies');
		await expect(clauses.last()).not.toContainText("don't show this again");

		// The storage line follows the choice, and only that line is marked.
		await page.getByTestId('consent-open-notices').click();
		await page.getByTestId('storage-mode-indexeddb').check();
		await expect(clauses.filter({ hasText: 'keep them in this browser' })).toHaveCount(1);
		await expect(clauses.filter({ hasText: '"in memory only"' })).toHaveCount(0);
		await expect(page.locator('[data-testid="consent-clauses"] li.consent-changed')).toHaveCount(1);
		// And the label says what the sentence quotes.
		await expect(page.getByTestId('storage-mode')).toContainText('Keep them in this browser');
	});

	test('speaks German to a German browser, the dialog and the shared parts alike', async ({
		browser
	}) => {
		const context = await browser.newContext({ locale: 'de-DE' });
		const page = await context.newPage();
		try {
			await page.goto('/');
			await waitForConsent(page);
			expect(await page.evaluate(() => document.documentElement.lang)).toBe('de');
			await expect(page.getByTestId('consent-proceed')).toHaveText('Starten');
			await expect(page.getByTestId('consent-summary')).toContainText('nicht verschlüsselt');
			await expect(page.getByTestId('consent-agreement')).toContainText(
				'Mit dem Start akzeptieren Sie die Hinweise.'
			);
			const statement = (await privacyClauses(page).allTextContents()).join(' ');
			expect(statement).toContain('Wir betreiben keinen Server');
			expect(statement).not.toContain('We run no server');

			await openAdvanced(page);
			await expect(page.getByTestId('storage-mode')).toContainText('In diesem Browser behalten');
			await expect(page.getByTestId('shared-list-selector')).toContainText(
				'Merkwörter der geteilten Liste'
			);

			// And the switch changes it back, the dialog only: the app stays English.
			await consentModal(page).getByTestId('language-en').click();
			await expect(page.getByTestId('consent-proceed')).toHaveText('Start');
			expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');
		} finally {
			await context.close();
		}
	});

	test('offers the technical view beside the plain one', async ({ page }) => {
		await page.goto('/');
		await waitForConsent(page);
		const isTechnical = () =>
			page.$eval(
				'[data-testid="consent-modal"]',
				(el) => /** @type {any} */ (el).technical === true
			);
		expect(await isTechnical()).toBe(false);
		await expect(page.getByTestId('consent-version')).toHaveCount(0);
		await page.getByTestId('consent-technical').click();
		await expect.poll(isTechnical).toBe(true);
		await expect(page.getByTestId('consent-version')).toBeVisible();
		await expect(page.getByTestId('consent-summary')).toContainText('OrbitDB');
	});

	test('the close control that does nothing is not on screen', async ({ page }) => {
		await page.goto('/');
		await waitForConsent(page);
		const hidden = await page.$eval('[data-testid="consent-modal"]', (el) => {
			const control = /** @type {any} */ (el).shadowRoot?.querySelector('button.close');
			return !control || control.hidden === true;
		});
		expect(hidden).toBe(true);
	});

	test('the first screen fits a phone without scrolling', async ({ browser }) => {
		for (const locale of ['en-US', 'de-DE']) {
			const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale });
			const page = await context.newPage();
			await page.goto('/');
			await waitForConsent(page);
			const overflow = await page.evaluate(() => {
				const body = document
					.querySelector('[data-testid="consent-modal"]')
					?.shadowRoot?.querySelector('.body');
				return body ? body.scrollHeight - body.clientHeight : null;
			});
			expect(overflow, locale).toBeLessThanOrEqual(1);
			await context.close();
		}
	});
});
