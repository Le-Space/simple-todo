import { test, expect } from '@playwright/test';
import {
	addVirtualAuthenticator,
	recordCeremonies,
	takeCeremonies
} from '@simple-todo/e2e-kit/webauthn.mjs';
import { expectAppReady, openReadyApp } from './open-app.mjs';

/**
 * Between two passkey prompts, what the next one is for.
 *
 * qr01 has no start dialog: the app starts without a passkey, and the identity
 * panel's buttons upgrade it. A new passkey takes three prompts — the passkey,
 * the PRF output its signing key comes from, the identity signature — and
 * without a word in between that looks like a loop. The provider announces
 * each prompt after the first; `<passkey-step-dialog>` (its ./elements) says
 * which one comes and why, and the prompt starts from "Continue".
 *
 * E2E builds leave the dialog off, so the other specs need not click through
 * it; this one turns it on before the page loads.
 */

const timeout = 90_000;
const steps = (/** @type {import('@playwright/test').Page} */ page) =>
	page.locator('passkey-step-dialog');
const kinds = async (/** @type {import('@playwright/test').Page} */ page) =>
	(await takeCeremonies(page)).map((c) => c.kind);
const ownDid = (/** @type {import('@playwright/test').Page} */ page) =>
	page.getByTestId('own-did-value');

/**
 * "Continue", once the step dialog takes it. From provider 0.14.0 the dialog
 * ignores the button for `CONTINUE_DELAY_MS` (400) after a step appears, so a
 * click that comes at once is dropped, and the spec would wait for a step that
 * never comes. Then: the dialog closed, or shows the next step.
 *
 * @param {import('@playwright/test').Page} page
 */
async function pressContinue(page) {
	const count = steps(page).locator('[part=count]');
	const before = await count.textContent();
	await page.waitForTimeout(450);
	await steps(page).getByRole('button', { name: 'Continue' }).click();
	await expect
		.poll(
			async () =>
				!(await page.evaluate(() => document.querySelector('passkey-step-dialog')?.isOpen)) ||
				(await count.textContent()) !== before,
			{ timeout }
		)
		.toBe(true);
}

/**
 * Answer each announced prompt in turn, checking what the dialog says.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Array<[string, string]>} expected count and heading, in order
 */
async function continueThrough(page, expected) {
	for (const [count, heading] of expected) {
		await expect(steps(page).locator('[part=count]')).toHaveText(count, { timeout });
		await expect(steps(page).getByRole('heading')).toHaveText(heading);
		await pressContinue(page);
	}
}

/** @param {import('@playwright/test').Page} page @param {string} name */
async function startCreating(page, name) {
	await page.getByTestId('identity-create-toggle').click();
	await page.getByTestId('identity-name').fill(name);
	await page.getByTestId('identity-create').click();
}

test.beforeEach(async ({ page }) => {
	await page.addInitScript(() => {
		/** @type {any} */ (globalThis).__simpleTodoPasskeySteps = true;
	});
	await addVirtualAuthenticator(page);
	await recordCeremonies(page);
	await openReadyApp(page);
});

test('a new passkey: prompts 2 and 3 say what they are for, and start from "Continue"', async ({
	page
}) => {
	test.setTimeout(timeout * 2);
	await startCreating(page, 'Stepper');

	await expect(steps(page).locator('[part=count]')).toHaveText('Passkey prompt 2 of 3', {
		timeout
	});
	await expect(steps(page).getByRole('heading')).toHaveText('Now the key that signs your entries');
	// Held: only the passkey itself has been asked for so far.
	expect(await kinds(page)).toEqual(['create']);

	await pressContinue(page);
	await continueThrough(page, [['Passkey prompt 3 of 3', 'Now confirm your identity']]);

	await expect(ownDid(page)).toHaveAttribute('data-did', /^did:key:/, { timeout });
	expect(await kinds(page)).toEqual(['get', 'get']);
	expect(await page.evaluate(() => document.querySelector('passkey-step-dialog')?.isOpen)).toBe(
		false
	);
});

test('"Cancel" stops before the prompt; the app runs on without a passkey, and the one made goes on', async ({
	page
}) => {
	test.setTimeout(timeout * 3);
	await startCreating(page, 'Stopper');
	await expect(steps(page).locator('[part=count]')).toHaveText('Passkey prompt 2 of 3', {
		timeout
	});
	await steps(page).getByRole('button', { name: 'Cancel' }).click();

	// Told what happened, and the app is back, as it was before the click.
	await expect(page.getByTestId('identity-error')).toContainText(
		'Stopped before the next passkey prompt'
	);
	await expect(page.getByTestId('identity-error')).toContainText('exists already');
	await expectAppReady(page, timeout);
	await expect(page.getByTestId('own-did-badge')).toHaveCount(0);
	expect(await kinds(page)).toEqual(['create']);

	// The passkey made is kept here, but neither its signing key nor its proof
	// were made: what is left is not known in advance, so the count stays open.
	await page.getByTestId('identity-recover').click();
	await continueThrough(page, [['Passkey prompt 2', 'Now confirm your identity']]);
	await expect(ownDid(page)).toHaveAttribute('data-did', /^did:key:/, { timeout });
	expect(await kinds(page)).toEqual(['get', 'get']);
});

test('"Cancel" in a restore says it stopped, not that no passkey was found', async ({ page }) => {
	// The restore asks twice, and a stop between the two used to read as "the
	// authenticator could not answer".
	test.setTimeout(timeout * 3);
	await startCreating(page, 'Twice');
	await continueThrough(page, [
		['Passkey prompt 2 of 3', 'Now the key that signs your entries'],
		['Passkey prompt 3 of 3', 'Now confirm your identity']
	]);
	await expect(ownDid(page)).toHaveAttribute('data-did', /^did:key:/, { timeout });

	// A device that kept nothing: the passkey is found on the authenticator.
	await page.evaluate(() => localStorage.removeItem('simpleTodo.webauthnCredential'));
	await page.reload();
	await expectAppReady(page, timeout);
	await takeCeremonies(page);
	await page.getByTestId('identity-recover').click();
	await expect(steps(page).locator('[part=count]')).toHaveText('Passkey prompt 2 of 3', {
		timeout
	});
	await expect(steps(page).getByRole('heading')).toHaveText('Once more, the same passkey');
	await steps(page).getByRole('button', { name: 'Cancel' }).click();

	const error = page.getByTestId('identity-error');
	await expect(error).toContainText('Stopped before the next passkey prompt');
	await expect(error).not.toContainText('No passkey was returned');
	await expectAppReady(page, timeout);
	expect(await kinds(page)).toEqual(['get']);
});

test('Escape in the step dialog means "Cancel"', async ({ page }) => {
	test.setTimeout(timeout * 2);
	await startCreating(page, 'Escaper');
	await expect(steps(page).locator('[part=count]')).toHaveText('Passkey prompt 2 of 3', {
		timeout
	});
	await page.keyboard.press('Escape');

	await expect(page.getByTestId('identity-error')).toContainText(
		'Stopped before the next passkey prompt'
	);
	expect(await page.evaluate(() => document.querySelector('passkey-step-dialog')?.isOpen)).toBe(
		false
	);
	await expectAppReady(page, timeout);
});
