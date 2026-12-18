import { describe, expect, it } from 'vitest';

import { newKey } from './db-encryption.js';
import { keyFromPrf, pairFromPrf, publicKeyFromText } from './device-keys.js';
import { openClassic, sealedVersion, unwrapKey, wrapKey } from './key-wrapping.js';
import { DEVICE, READER, fromHex } from './v1-copies.fixture.js';

const SLOT = '/orbitdb/zdpuWrapSpecList|did:key:bob|0';

/** A reader with its own X-Wing key, the way the directory would hand it over. */
async function reader() {
	const own = await keyFromPrf(crypto.getRandomValues(new Uint8Array(32)));
	return { ...own, published: /** @type {Uint8Array} */ (publicKeyFromText(own.publicKey)) };
}

/**
 * The first version's device pair: random in the app, from the fixture's seed
 * here. Imported as the app kept it, a key that cannot be exported.
 */
async function devicePair() {
	const pkcs8 = new Uint8Array([
		...[0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04],
		0x20,
		...new Uint8Array(32).fill(DEVICE.seedFill)
	]);
	return crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, false, ['deriveBits']);
}

describe('key-wrapping', () => {
	it('hands a key to the reader it was sealed for, by X-Wing', async () => {
		const bob = await reader();
		const databaseKey = newKey();

		const copy = await wrapKey(databaseKey, bob.published, { slot: SLOT });

		expect(copy).toEqual({ v: 2, kem: 'x-wing', enc: expect.any(String), ct: expect.any(String) });
		expect(sealedVersion(copy)).toBe(2);
		expect(Array.from(await unwrapKey(copy, bob.privateKey, { slot: SLOT }))).toEqual(
			Array.from(databaseKey)
		);
	});

	it('does not open for anybody else', async () => {
		// The property the whole envelope rests on: a wrapped copy may replicate
		// publicly precisely because only its recipient can open it.
		const bob = await reader();
		const eve = await reader();

		const copy = await wrapKey(newKey(), bob.published, { slot: SLOT });

		await expect(unwrapKey(copy, eve.privateKey, { slot: SLOT })).rejects.toThrow();
	});

	it('does not open once it is moved to another place in the store', async () => {
		// The place is the associated data: a copy for Bob in one list, filed
		// under another list or epoch by somebody who can write the store, does
		// not hand Bob a key there.
		const bob = await reader();
		const copy = await wrapKey(newKey(), bob.published, { slot: SLOT });

		for (const elsewhere of [
			'/orbitdb/zdpuAnotherList|did:key:bob|0',
			'/orbitdb/zdpuWrapSpecList|did:key:bob|1'
		]) {
			await expect(unwrapKey(copy, bob.privateKey, { slot: elsewhere })).rejects.toThrow();
		}
	});

	it('never wraps the same key the same way twice', async () => {
		// A fresh encapsulation per copy, so no two copies share a secret.
		const bob = await reader();
		const databaseKey = newKey();

		const first = await wrapKey(databaseKey, bob.published, { slot: SLOT });
		const second = await wrapKey(databaseKey, bob.published, { slot: SLOT });

		expect(first.enc).not.toBe(second.enc);
		expect(first.ct).not.toBe(second.ct);
		expect(Array.from(await unwrapKey(second, bob.privateKey, { slot: SLOT }))).toEqual(
			Array.from(databaseKey)
		);
	});

	it('refuses a tampered copy rather than returning something', async () => {
		const bob = await reader();
		const copy = await wrapKey(newKey(), bob.published, { slot: SLOT });
		const last = copy.ct.at(-2) === 'A' ? 'B' : 'A';
		const tampered = { ...copy, ct: `${copy.ct.slice(0, -2)}${last}${copy.ct.at(-1)}` };

		await expect(unwrapKey(tampered, bob.privateKey, { slot: SLOT })).rejects.toThrow();
	});

	it('refuses what is not a wrapped key, and wraps nothing but a 32-byte key', async () => {
		const bob = await reader();

		expect(sealedVersion({ wrapped: 'x' })).toBeNull();
		expect(sealedVersion(null)).toBeNull();
		await expect(
			unwrapKey(/** @type {any} */ ({ v: 1 }), bob.privateKey, { slot: SLOT })
		).rejects.toThrow();
		await expect(wrapKey(new Uint8Array(16), bob.published, { slot: SLOT })).rejects.toThrow();
		await expect(wrapKey(newKey(), bob.published, { slot: '' })).rejects.toThrow();
	});
});

describe('copies the first version sealed with X25519', () => {
	it('still open with the pair a passkey derives under the first label', async () => {
		// Golden copies, made by the first version's own code: a reader who opens
		// a list made before the switch must still read every epoch of it.
		const classic = await pairFromPrf(new Uint8Array(32).fill(READER.prfFill));
		expect(classic.publicKey).toBe(READER.classicPublicKey);

		const opened = [];
		for (const copy of Object.values(READER.copies)) {
			expect(sealedVersion(copy)).toBe(1);
			opened.push(Array.from(await openClassic(copy, classic.privateKey)));
		}
		expect(opened).toEqual(READER.keys.map((hex) => Array.from(fromHex(hex))));
	});

	it('still open with the pair a browser without PRF kept', async () => {
		expect(Array.from(await openClassic(DEVICE.copy, await devicePair()))).toEqual(
			Array.from(fromHex(DEVICE.key))
		);
	});

	it('do not open as X-Wing copies, and X-Wing copies do not open as X25519 ones', async () => {
		const bob = await reader();
		const classic = await pairFromPrf(new Uint8Array(32).fill(READER.prfFill));
		const [first] = Object.values(READER.copies);
		const hybrid = await wrapKey(newKey(), bob.published, { slot: SLOT });

		await expect(
			unwrapKey(/** @type {any} */ (first), bob.privateKey, { slot: SLOT })
		).rejects.toThrow();
		await expect(openClassic(/** @type {any} */ (hybrid), classic.privateKey)).rejects.toThrow();
	});
});
