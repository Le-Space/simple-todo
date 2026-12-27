import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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

/** The English catalogue, which mirrors the element's own defaults. */
const en = JSON.parse(
	readFileSync(fileURLToPath(new URL('../src/lib/i18n/en.json', import.meta.url)), 'utf8')
);

const timeout = 30_000;

test.describe('Consent Screen', () => {
	test('hands the element every string it has, in the language on screen', async ({ browser }) => {
		// The element carries thirty-odd strings and was handed three, so the
		// rest stayed English inside an otherwise German dialog. Two failures
		// are possible and both are silent, so both are asserted: a key the
		// element grew that this app does not supply, and a key whose German is
		// missing, where `svelte-i18n` falls back to English and the hole looks
		// like a decision.
		const context = await browser.newContext({ locale: 'de-DE' });
		const page = await context.newPage();
		await page.goto('/');
		await waitForConsent(page);

		const keys = await page.evaluate(() =>
			Object.keys(document.querySelector('[data-testid="consent-modal"]').strings)
		);
		const supplied = new Set([
			...Object.keys(en.consent.element),
			// Renamed on the way in, because this app already had names for them.
			'title',
			'close',
			'dontShow',
			// Functions of a count, so they cannot travel in the plain map.
			'relayReachable',
			'relayDiscovered'
		]);
		expect(keys.filter((key) => !supplied.has(key))).toEqual([]);

		const stillEnglish = await page.evaluate((defaults) => {
			const host = document.querySelector('[data-testid="consent-modal"]');
			const shown = `${host.shadowRoot?.textContent ?? ''} ${document.body.textContent ?? ''}`;
			return Object.entries(defaults)
				.filter(([, value]) => typeof value === 'string' && value.length > 20)
				.filter(([, value]) => shown.includes(value))
				.map(([key]) => key);
		}, en.consent.element);
		expect(stillEnglish).toEqual([]);

		// The short form's own wording, which comes from the shared catalogue.
		await expect(page.getByTestId('consent-proceed')).toHaveText('Starten');
		await expect(page.getByTestId('consent-agreement')).toContainText(
			'Mit dem Start akzeptieren Sie die Hinweise.'
		);

		await context.close();
	});

	test('the close control that does nothing is not on screen', async ({ page }) => {
		// The element disables its own close on purpose — this dialog is a
		// decision, not something to dismiss. A visible cross that does nothing,
		// in the corner people reach for to get out, is worse than no cross.
		await page.goto('/');
		await waitForConsent(page);

		const dead = await page.$eval('[data-testid="consent-modal"]', (el) => {
			// Not disabled in the short form — there is no statement in the element
			// to gate it — and it would only bring the dialog straight back.
			const control = el.shadowRoot?.querySelector('button.close');
			return control ? { hidden: control.hidden, aria: control.getAttribute('aria-hidden') } : null;
		});
		expect(dead).toEqual({ hidden: true, aria: 'true' });
	});

	test('build metadata waits in the technical view', async ({ page }) => {
		await page.goto('/');
		await waitForConsent(page);

		await expect(page.getByTestId('consent-version')).toHaveCount(0);
		await page.getByTestId('consent-technical').click();
		await expect(page.getByTestId('consent-version')).toBeVisible();
	});

	test('the first screen is the promise, three sentences and the button; the press is the consent', async ({
		page
	}) => {
		await page.goto('/');
		await waitForConsent(page);

		// The dialog's heading says what the app is for, the page header its name.
		expect(
			await page.evaluate(
				() =>
					document.querySelector('[data-testid="consent-modal"]').shadowRoot.querySelector('h2')
						?.textContent
			)
		).toContain('A todo list that lives in your browsers');
		await expect(page.getByTestId('consent-promise')).toContainText('from browser to browser');
		const summary = page.getByTestId('consent-summary').locator('li');
		await expect(summary).toHaveCount(3);
		await expect(summary.nth(0)).toContainText('not encrypted');
		await expect(summary.nth(1)).toContainText('Relays introduce your devices');
		await expect(summary.nth(2)).toContainText('In memory only');
		// How anybody checks that this is the published app: one line here, the
		// explanation on the second screen (packages/ui, VerifyNote.svelte).
		const verify = page.getByTestId('verify-note');
		await expect(verify).toBeVisible();
		await expect(verify.getByTestId('verify-link')).toHaveAttribute(
			'href',
			'https://github.com/Le-Space/simple-todo/blob/main/docs/verify.md'
		);
		await expect(page.getByTestId('verify-note-full')).toBeHidden();
		await expect(page.getByTestId('consent-settings')).toBeHidden();

		// No tick: the button is ready, and the sentence under it says its press
		// is the consent.
		await expect(page.getByTestId('consent-accept')).toHaveCount(0);
		const proceed = page.getByTestId('consent-proceed');
		await expect(proceed).toHaveText('Start');
		await expect(proceed).toHaveAttribute('aria-disabled', 'false');
		await expect(page.getByTestId('consent-agreement')).toContainText(
			'By starting you accept the notices.'
		);

		// The storage choice is a choice on the second screen, on the safe side.
		await openAdvanced(page);
		await expect(page.getByTestId('verify-note-full')).toContainText('the CID');
		await expect(page.getByTestId('storage-mode-memory')).toBeChecked();
		await expect(page.getByTestId('storage-mode-indexeddb')).not.toBeChecked();

		await proceed.click();
		expect(await isConsentOpen(page)).toBe(false);
		await expect(page.locator('main h1').filter({ hasText: 'Simple-Todo' })).toBeVisible();
		const loadingSpinner = page.locator('text=Initializing P2P connection');
		const addTodoForm = page.getByRole('textbox', { name: 'What needs to be done?' });
		await expect(loadingSpinner.or(addTodoForm)).toBeVisible();
	});

	test('kept in this browser, the decision is kept too: no dialog after a reload', async ({
		page
	}) => {
		// "Don't show this again" is gone with the tick. Keeping things in this
		// browser keeps the decision with them; in memory mode nothing survives
		// the reload by design (#9).
		await page.goto('/');
		await passConsent(page, { persistent: true });
		await expect(page.getByRole('textbox', { name: 'What needs to be done?' })).toBeEnabled({
			timeout: 90_000
		});

		await page.reload();
		await page.waitForTimeout(3000);
		expect(await isConsentOpen(page)).toBe(false);

		// The "?" in the header brings it back, kept or not.
		await page.getByTestId('intro-reopen').click();
		await waitForConsent(page);

		await page.evaluate(() => localStorage.clear());
	});

	test('in memory only, nothing is kept, the decision included: a reload asks again', async ({
		page
	}) => {
		await page.goto('/');
		await passConsent(page, { persistent: false });
		await page.reload();
		await waitForConsent(page, { timeout });
		expect(await isConsentOpen(page)).toBe(true);
	});

	test('the statement covers everything it has to, and says it once', async ({ page }) => {
		await page.goto('/');
		await waitForConsent(page);
		const clauses = privacyClauses(page);

		for (const claim of [
			'no server',
			'public IPFS gateway',
			'Relay and bootstrap nodes',
			// "live in": the cookie line names "in memory only" too, as the mode
			// in which this dialog asks again.
			'live in memory only',
			'No tracking cookies'
		]) {
			await expect(clauses.filter({ hasText: claim })).toHaveCount(1);
		}

		// Cookies last. It is the only line about this dialog rather than about
		// the app, and the order is the reason it reads as a footnote instead of
		// as the first thing somebody is told.
		await expect(clauses.last()).toContainText('No tracking cookies');
		await expect(clauses.last()).not.toContainText("don't show this again");

		// And exactly once each: saying a thing twice in a consent notice leaves
		// a reader working out whether the two versions differ.
		await expect(clauses).toHaveCount(5);
	});

	test('says it is a demonstration, without frightening anybody off', async ({ page }) => {
		await page.goto('/');
		await waitForConsent(page);
		// It is a demonstration and saying so is fair. A warning that sends people
		// away is not a warning, it is a door - so this asserts the words are there
		// and that they are the calm ones. In the short form it is one of the
		// notices, under "All notices".
		await page.getByTestId('consent-open-notices').click();
		const warning = page.getByTestId('consent-warning');
		await expect(warning).toBeVisible();
		await expect(warning).toContainText('working demonstration');
		await expect(warning).toContainText('somewhere else as well');
	});

	test('the relay sentence follows the relay, and says the opposite without it', async ({
		page
	}) => {
		// Telling somebody their browser connects to relay nodes, in an app they
		// have just switched the relay off in, describes a different app than the
		// one they chose. The summary on the first screen follows it too.
		await page.goto('/');
		await waitForConsent(page);
		const clauses = privacyClauses(page);

		await openAdvanced(page);
		const relayToggle = page.getByTestId('consent-relay-network');
		await expect(relayToggle).toBeChecked();
		await expect(clauses.filter({ hasText: 'Relay and bootstrap nodes' })).toHaveCount(1);
		await expect(clauses.filter({ hasText: 'No relay is contacted' })).toHaveCount(0);

		// Off does not merely remove the sentence - it replaces it. A statement
		// that goes quiet about relays says less than one that says none is used.
		await relayToggle.uncheck();
		await expect(clauses.filter({ hasText: 'No relay is contacted' })).toHaveCount(1);
		await expect(clauses.filter({ hasText: 'Relay and bootstrap nodes' })).toHaveCount(0);
		await backToStart(page);
		await expect(page.getByTestId('consent-summary')).toContainText('No relay');

		await openAdvanced(page);
		await relayToggle.check();
		await expect(clauses.filter({ hasText: 'Relay and bootstrap nodes' })).toHaveCount(1);
	});

	test('a choice marks the lines it rewrote, and nothing on arrival', async ({ page }) => {
		// A switch on the same screen was rewriting the statement's sentences
		// silently.
		await page.goto('/');
		await waitForConsent(page);
		await page.getByTestId('consent-open-notices').click();
		const marked = page.locator('[data-testid="consent-clauses"] li.consent-changed');

		// Nothing is marked on the first paint. Everything is new then, and a
		// statement that flashes in full on arrival tells nobody which line their
		// choice moved.
		await expect(marked).toHaveCount(0);

		// Exactly one: the relay clause was rewritten and the other four were not.
		await page.getByTestId('consent-relay-network').uncheck();
		await expect(marked).toHaveCount(1);
		await expect(marked).toContainText('No relay is contacted');

		// The storage choice moves a different line.
		await page.getByTestId('storage-mode-indexeddb').check();
		await expect(marked).toHaveCount(1);
		await expect(marked).toContainText('kept in this browser');
	});

	test('Escape is not a way out, and starts nothing', async ({ page }) => {
		// The chapter starts when the dialog reports a close, and a browser
		// closes a dialog on Escape. Only the button may start it.
		/** @type {string[]} */
		const started = [];
		page.on('console', (message) => {
			if (message.text().includes('Starting P2P initialization')) started.push(message.text());
		});
		await page.goto('/');
		await waitForConsent(page);

		for (let press = 0; press < 3; press += 1) {
			await page.keyboard.press('Escape');
			await page.waitForTimeout(300);
			expect(await isConsentOpen(page), `after Escape #${press + 1}`).toBe(true);
		}
		await page.waitForTimeout(1000);
		expect(started).toEqual([]);

		// On the settings screen, Escape goes back to the first one.
		await openAdvanced(page);
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('consent-start')).toBeVisible();
		expect(await isConsentOpen(page)).toBe(true);

		// And it is still a working dialog.
		await page.getByTestId('consent-proceed').click();
		await expect.poll(() => started.length, { timeout }).toBe(1);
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

// `consentModal` is exported for specs that need the host itself; referenced
// here so the import stays honest about what this file uses.
void consentModal;
