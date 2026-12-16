import { test, expect } from '@playwright/test';
import { openAdvanced, waitForConsent } from '@simple-todo/e2e-kit/consent.mjs';
import {
	iceServersAsked,
	introSectionShown,
	recordPeerConnections
} from '@simple-todo/e2e-kit/network-check.mjs';

// main offers the WebRTC-QR handover, so its consent dialog keeps the network
// check -- but the check asks STUN servers at Google and Cloudflare for the
// reader's address. The short form has no tick to wait for (its press starts
// the app), so the check has a button of its own on the settings screen, and
// that press is the consent to it.
test('the network check waits for its own button, then measures with STUN', async ({ page }) => {
	await recordPeerConnections(page);
	await page.goto('/');
	await waitForConsent(page);
	await page.waitForTimeout(3000);

	expect(await iceServersAsked(page)).toEqual([]);
	expect(await introSectionShown(page, 'consent-modal', '.check')).toBe(false);

	// Opening the settings asks nobody either.
	await openAdvanced(page);
	await page.waitForTimeout(1000);
	expect(await iceServersAsked(page)).toEqual([]);

	await page.getByTestId('consent-network-check').click();

	await expect.poll(() => iceServersAsked(page)).not.toEqual([]);
	expect((await iceServersAsked(page)).every((url) => url.startsWith('stun:'))).toBe(true);
	await expect.poll(() => introSectionShown(page, 'consent-modal', '.check')).toBe(true);

	// The verdict belongs to the settings screen, not over the first one.
	await page.getByTestId('consent-back').click();
	await expect.poll(() => introSectionShown(page, 'consent-modal', '.check')).toBe(false);
});
