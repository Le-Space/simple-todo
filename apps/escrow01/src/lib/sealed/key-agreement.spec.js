import { describe, expect, it } from 'vitest';
import { deriveSubkey } from '@le-space/orbitdb-identity-provider-webauthn-did/vault';
import { deriveAgreementKey } from '@le-space/orbitdb-identity-provider-webauthn-did/vault/handover';
import {
	agreementKeyFromDeviceSeed,
	agreementKeyFromPrf,
	classicKeyFromSeed,
	HYBRID_AGREEMENT_INFO,
	isSealedForReader,
	isWrappedKey,
	LIST_KEY_AGREEMENT_INFO,
	openTextSealedFor,
	publicKeyFromText,
	publicKeyToText,
	sealedVersion,
	sealTextFor,
	unwrapKey,
	wrapKey
} from './key-agreement.js';
import { newEpochKey } from './key-ring.js';
import { fromBase64, toBase64 } from './bytes.js';
import { READ_KEY_SEAL_INFO } from '../chain/read-key-seal.js';
import { DEVICE, READER } from './v1-copies.fixture.js';

const prf = (/** @type {number} */ fill) => new Uint8Array(32).fill(fill);
const hex = (/** @type {string} */ text) =>
	Uint8Array.from(/** @type {RegExpMatchArray} */ (text.match(/../g)), (byte) =>
		parseInt(byte, 16)
	);

// RFC 7748, section 6.1.
const RFC_ALICE_PRIVATE = hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
const RFC_ALICE_PUBLIC = hex('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
const RFC_BOB_PRIVATE = hex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
const RFC_BOB_PUBLIC = hex('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
const RFC_SHARED = hex('4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');

const slot = 'list/0/did:key:zDnaeAlice';

/** Flip one bit of one base64url field of a v2 copy. */
function flipped(/** @type {any} */ copy, /** @type {'enc' | 'ct'} */ field) {
	const text = copy[field].replace(/-/g, '+').replace(/_/g, '/');
	const bytes = fromBase64(text.padEnd(text.length + ((4 - (text.length % 4)) % 4), '='));
	bytes[5] ^= 1;
	const back = toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	return { ...copy, [field]: back };
}

describe('the personal key', () => {
	it('is X-Wing, from the PRF output under its own info, the same every time', async () => {
		const once = await agreementKeyFromPrf(prf(7));
		const again = await agreementKeyFromPrf(prf(7));
		const expected = await deriveAgreementKey(prf(7), 'simple-todo/escrow01/list-key-agreement/v2');

		expect(HYBRID_AGREEMENT_INFO).toBe('simple-todo/escrow01/list-key-agreement/v2');
		expect(once.source).toBe('prf');
		expect(once.publicKey).toHaveLength(1216);
		expect(once.publicKey).toEqual(again.publicKey);
		expect(once.publicKey).toEqual(expected.publicKey);
	});

	it('carries the first version’s X25519 key beside it, to open old copies', async () => {
		const own = await agreementKeyFromPrf(prf(7));
		const expected = await classicKeyFromSeed(
			await deriveSubkey(prf(7), 'simple-todo/escrow01/list-key-agreement/v1')
		);

		expect(LIST_KEY_AGREEMENT_INFO).toBe('simple-todo/escrow01/list-key-agreement/v1');
		expect(own.classic?.publicKey).toEqual(expected.publicKey);
		// The very key the first version published for this passkey.
		expect(publicKeyToText(/** @type {Uint8Array} */ (own.classic?.publicKey))).toBe(
			READER.classicPublicKey
		);
		expect(own.classic?.privateKey.extractable).toBe(false);
	});

	it('is another passkey’s for another PRF output, and unrelated to the read key’s seal', async () => {
		const mine = await agreementKeyFromPrf(prf(7));
		const theirs = await agreementKeyFromPrf(prf(8));
		const fromSealInfo = await deriveAgreementKey(
			await deriveSubkey(prf(7), READ_KEY_SEAL_INFO),
			HYBRID_AGREEMENT_INFO
		);

		expect(mine.publicKey).not.toEqual(theirs.publicKey);
		expect(mine.publicKey).not.toEqual(fromSealInfo.publicKey);
	});

	it('comes from a device seed without PRF, and keeps an old device key beside it', async () => {
		const seed = crypto.getRandomValues(new Uint8Array(32));
		const classic = await classicKeyFromSeed(new Uint8Array(32).fill(DEVICE.seedFill));
		const device = await agreementKeyFromDeviceSeed(seed, classic);
		const again = await agreementKeyFromDeviceSeed(seed, null);

		expect(device.source).toBe('device');
		expect(device.publicKey).toEqual(again.publicKey);
		expect(device.classic).toBe(classic);
		expect(again.classic).toBeNull();
	});

	it('imports a first-version seed as RFC 7748 defines the key', async () => {
		const alice = await classicKeyFromSeed(RFC_ALICE_PRIVATE);
		const bob = await classicKeyFromSeed(RFC_BOB_PRIVATE);
		expect(alice.publicKey).toEqual(RFC_ALICE_PUBLIC);
		expect(bob.publicKey).toEqual(RFC_BOB_PUBLIC);

		const bobPublic = await crypto.subtle.importKey(
			'raw',
			RFC_BOB_PUBLIC,
			{ name: 'X25519' },
			true,
			[]
		);
		const shared = await crypto.subtle.deriveBits(
			{ name: 'X25519', public: bobPublic },
			alice.privateKey,
			256
		);
		expect(new Uint8Array(shared)).toEqual(RFC_SHARED);
	});

	it('refuses what is not a PRF output or a seed', async () => {
		await expect(agreementKeyFromPrf(new Uint8Array(16))).rejects.toThrow();
		await expect(agreementKeyFromDeviceSeed(new Uint8Array(31), null)).rejects.toThrow(TypeError);
		await expect(classicKeyFromSeed(new Uint8Array(31))).rejects.toThrow(TypeError);
	});

	it('travels as base64 and comes back only at 1216 bytes', async () => {
		const own = await agreementKeyFromPrf(prf(7));
		expect(publicKeyFromText(publicKeyToText(own.publicKey))).toEqual(own.publicKey);
		// The first version's 32-byte key is no key any more.
		expect(publicKeyFromText(READER.classicPublicKey)).toBeNull();
		expect(publicKeyFromText(toBase64(new Uint8Array(1217)))).toBeNull();
		expect(publicKeyFromText('not base64!')).toBeNull();
		expect(publicKeyFromText(undefined)).toBeNull();
	});
});

describe('a wrapped key', () => {
	it('is sealed with X-Wing and opens for the reader it was sealed for', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		const key = newEpochKey();
		const copy = await wrapKey(key, bob.publicKey, { slot });

		expect(copy).toMatchObject({ v: 2, kem: 'x-wing' });
		expect(sealedVersion(copy)).toBe(2);
		expect(isWrappedKey(copy)).toBe(true);
		expect(JSON.stringify(copy)).not.toContain(toBase64(key));
		await expect(unwrapKey(copy, bob, { slot })).resolves.toEqual(key);
	});

	it('does not open for anybody else', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		const mallory = await agreementKeyFromPrf(prf(3));
		const copy = await wrapKey(newEpochKey(), bob.publicKey, { slot });

		await expect(unwrapKey(copy, mallory, { slot })).rejects.toThrow();
	});

	it('does not open when moved to another slot', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		const copy = await wrapKey(newEpochKey(), bob.publicKey, { slot });

		await expect(unwrapKey(copy, bob, { slot: 'list/1/did:key:zDnaeAlice' })).rejects.toThrow();
	});

	it('does not open once altered', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		const copy = await wrapKey(newEpochKey(), bob.publicKey, { slot });

		await expect(unwrapKey(flipped(copy, 'ct'), bob, { slot })).rejects.toThrow();
		await expect(unwrapKey(flipped(copy, 'enc'), bob, { slot })).rejects.toThrow();
	});

	it('is a different copy every time', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		const key = newEpochKey();
		const first = await wrapKey(key, bob.publicKey, { slot });
		const second = await wrapKey(key, bob.publicKey, { slot });

		expect(first.enc).not.toBe(second.enc);
		expect(first.ct).not.toBe(second.ct);
		await expect(unwrapKey(second, bob, { slot })).resolves.toEqual(key);
	});

	it('is never sealed to a first-version X25519 key', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		await expect(
			wrapKey(newEpochKey(), /** @type {Uint8Array} */ (bob.classic?.publicKey), { slot })
		).rejects.toThrow(TypeError);
	});

	it('refuses what it cannot be', async () => {
		const bob = await agreementKeyFromPrf(prf(2));
		await expect(wrapKey(new Uint8Array(16), bob.publicKey, { slot })).rejects.toThrow(TypeError);
		await expect(wrapKey(newEpochKey(), bob.publicKey, { slot: '' })).rejects.toThrow(TypeError);

		const copy = await wrapKey(newEpochKey(), bob.publicKey, { slot });
		for (const broken of [
			null,
			'copy',
			{ ...copy, v: 3 },
			{ ...copy, kem: 'x25519' },
			{ ...copy, ct: 42 },
			{ v: 1, epk: 'AAAA', nonce: 'AAAA', ct: 'AAAA' }
		]) {
			expect(isWrappedKey(broken)).toBe(false);
			await expect(unwrapKey(broken, bob, { slot })).rejects.toThrow(TypeError);
		}
	});
});

describe('a copy the first version sealed with X25519', () => {
	it('still opens for its passkey reader, in every slot it was made for', async () => {
		const reader = await agreementKeyFromPrf(prf(READER.prfFill));
		for (const [copySlot, copy] of Object.entries(READER.copies)) {
			expect(sealedVersion(copy)).toBe(1);
			expect(isWrappedKey(copy)).toBe(true);
			await expect(unwrapKey(copy, reader, { slot: copySlot })).resolves.toEqual(hex(READER.key));
		}
	});

	it('still opens for the device key it was sealed for', async () => {
		const classic = await classicKeyFromSeed(new Uint8Array(32).fill(DEVICE.seedFill));
		const device = await agreementKeyFromDeviceSeed(
			crypto.getRandomValues(new Uint8Array(32)),
			classic
		);
		await expect(unwrapKey(DEVICE.copy, device, { slot: DEVICE.slot })).resolves.toEqual(
			hex(DEVICE.key)
		);
	});

	it('does not open in another slot, for another reader, or for a key without a first-version half', async () => {
		const reader = await agreementKeyFromPrf(prf(READER.prfFill));
		const other = await agreementKeyFromPrf(prf(8));
		const [[copySlot, copy]] = Object.entries(READER.copies);

		await expect(unwrapKey(copy, reader, { slot: `${copySlot}x` })).rejects.toThrow();
		await expect(unwrapKey(copy, other, { slot: copySlot })).rejects.toThrow();
		const deviceOnly = await agreementKeyFromDeviceSeed(
			crypto.getRandomValues(new Uint8Array(32)),
			null
		);
		await expect(unwrapKey(copy, deviceOnly, { slot: copySlot })).rejects.toThrow(TypeError);
	});
});

describe('a sealed text', () => {
	it('is sealed with X-Wing, opens for its reader in its slot, and never as a key', async () => {
		const own = await agreementKeyFromPrf(prf(4));
		const sealed = await sealTextFor('Groceries', own.publicKey, { slot: 'registry-name/x' });

		expect(sealedVersion(sealed)).toBe(2);
		expect(isSealedForReader(sealed)).toBe(true);
		await expect(openTextSealedFor(sealed, own, { slot: 'registry-name/x' })).resolves.toBe(
			'Groceries'
		);
		await expect(openTextSealedFor(sealed, own, { slot: 'registry-name/y' })).rejects.toThrow();
		await expect(unwrapKey(sealed, own, { slot: 'registry-name/x' })).rejects.toThrow();
	});

	it('the first version sealed still opens', async () => {
		const reader = await agreementKeyFromPrf(prf(READER.prfFill));
		const { address, text, sealed } = READER.sealedName;
		expect(sealedVersion(sealed)).toBe(1);
		await expect(
			openTextSealedFor(sealed, reader, { slot: `registry-name/${address}` })
		).resolves.toBe(text);
	});
});
