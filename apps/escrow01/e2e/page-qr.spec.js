import { test, expect } from '@playwright/test';
import { isConsentOpen, passConsent } from '@simple-todo/e2e-kit/consent.mjs';
import { expectPageQr, freshListWords, readListLink } from '@simple-todo/e2e-kit/page-qr.mjs';
import { openSection } from './sections.mjs';

const timeout = 90000;

// The open list travels in the fragment, and the page QR carries the fragment:
// scanned on a phone, it opens this chapter *and* this list.
test.describe('Page QR and list link', () => {
	test('a link with three words opens that list, and the code carries it on', async ({ page }) => {
		test.setTimeout(timeout * 2);
		const words = freshListWords();
		await page.goto(`/#list=${encodeURIComponent(words)}`);
		// The words arrive in the dialog, where the reader sees them before joining.
		await expect(page.getByTestId('shared-list-mnemonic-input')).toHaveValue(words);
		await passConsent(page);

		await expect(page.getByTestId('active-shared-list-name')).toHaveText(words, { timeout });
		await expect.poll(() => readListLink(page.url()).words).toBe(words);
		const url = await expectPageQr(page, expect);
		expect(readListLink(url).words).toBe(words);
	});

	test('a link followed in the running page brings its words to the lists tab, not the dialog', async ({
		page
	}) => {
		test.setTimeout(timeout * 2);
		// #128: after the start, words from a link are not joined unasked, and
		// the start dialog does not come back for them either. They wait in "Join
		// a shared list", as they are, for the reader to join.
		await page.goto('/');
		await passConsent(page);
		await expect(page.getByPlaceholder('What needs to be done?')).toBeEnabled({ timeout });
		const words = freshListWords();
		// Same document, as a link pasted into the address bar of this tab.
		await page.evaluate((list) => {
			window.location.hash = `list=${encodeURIComponent(list)}`;
		}, words);

		await expect(page.getByTestId('section-listen')).toBeVisible({ timeout });
		const form = page.getByTestId('join-shared-list');
		const field = form.getByTestId('shared-list-mnemonic-input');
		await expect(field).toHaveValue(words);
		await expect(field).toBeFocused();
		await expect(form.getByTestId('join-shared-list-linked')).toBeVisible();
		await expect(form.getByRole('alert')).toHaveCount(0);
		expect(await isConsentOpen(page)).toBe(false);
		// Not joined yet: the list on screen is still one's own, to come.
		await expect(page.getByTestId('shared-list-details')).toHaveAttribute('data-kind', 'pending');

		await form.getByTestId('join-shared-list-submit').click();
		await expect(page.getByTestId('active-shared-list-name')).toHaveText(words, { timeout });
		await expect.poll(() => readListLink(page.url()).words).toBe(words);
		expect(await isConsentOpen(page)).toBe(false);
	});

	test('a private list goes into the link, and the link opens it in another browser', async ({
		browser
	}) => {
		test.setTimeout(timeout * 4);
		const ownerContext = await browser.newContext();
		const guestContext = await browser.newContext();
		const owner = await ownerContext.newPage();
		const guest = await guestContext.newPage();
		try {
			await owner.goto('/');
			await passConsent(owner);
			await expect(owner.getByPlaceholder('What needs to be done?')).toBeEnabled({ timeout });
			await openSection(owner, 'listen');
			const listName = `linked ${Date.now().toString(36)}`;
			await owner.getByTestId('new-list-name').fill(listName);
			await owner.getByTestId('new-list-create').click();
			await expect(owner.getByTestId('new-list-created')).toBeVisible({ timeout });
			const address = (await owner.getByTestId('new-list-created-address').textContent())?.trim();
			expect(address).toMatch(/^\/orbitdb\/z/);

			await expect.poll(() => readListLink(owner.url()).address).toBe(address);
			const url = await expectPageQr(owner, expect);
			expect(readListLink(url).address).toBe(address);

			// What a phone does with the code: open the URL, agree, and land in the list.
			await guest.goto(url);
			await passConsent(guest);
			await expect(guest.getByTestId('active-database-address')).toHaveText(String(address), {
				timeout
			});
			expect(readListLink(guest.url()).address).toBe(address);
			// Not by the name the owner gave it: a private list is sealed (#127), its
			// name with it, and the guest holds no key. Nor by the random database
			// name, which names nothing.
			await expect(guest.getByTestId('active-list-name')).not.toHaveText(listName);
			await expect(guest.getByTestId('active-list-name')).not.toContainText('sealed-v1-');
		} finally {
			await ownerContext.close();
			await guestContext.close();
		}
	});
});
