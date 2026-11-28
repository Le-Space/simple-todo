import { describe, expect, it, vi } from 'vitest';

// Only the passkey this page registered matters here, not the provider.
vi.mock('../passkey-identity.js', () => ({ hasStoredPasskeyCredential: () => false }));

const { mayOwnListsElsewhere } = await import('./identity.js');
const { markRegisteredHere } = await import('../registered-passkeys.js');

/**
 * #175: which starts may own lists the device has not heard of yet. Only
 * those make their first todo wait for the registry (home-list.js).
 */
describe('whether the identity a start ended with may own lists elsewhere', () => {
	it('may, for an existing passkey this page did not register', () => {
		// From the authenticator, or the copy a device that keeps things kept.
		expect(mayOwnListsElsewhere('existing', { credentialId: 'restored' })).toBe(true);
	});

	it('may not, for a passkey made here, also when the start goes on with "existing"', () => {
		const created = { credentialId: 'made-here' };
		markRegisteredHere(created);
		expect(mayOwnListsElsewhere('create', created)).toBe(false);
		// Stopped between two prompts (#121): the next start recovers the passkey
		// made a minute ago as a new object, with the same id.
		expect(mayOwnListsElsewhere('existing', { credentialId: 'made-here' })).toBe(false);
	});

	it('may not, without a passkey', () => {
		expect(mayOwnListsElsewhere('anonymous', null)).toBe(false);
		expect(mayOwnListsElsewhere('existing', null)).toBe(false);
	});
});
