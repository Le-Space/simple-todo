import { deriveAgreementKey } from '@le-space/orbitdb-identity-provider-webauthn-did/vault/handover';
import { setPersistentStorageEnabled } from '@simple-todo/todo/storage-mode.js';
import { describe, expect, it } from 'vitest';

import { newKey } from './db-encryption.js';
import {
	CLASSIC_KEY_AGREEMENT_INFO,
	DEVICE_KEY_DATABASE,
	KEY_AGREEMENT_INFO,
	forgetDeviceKeys,
	ownDeviceKeys,
	pairFromSigningKey,
	publicKeyFromText,
	publicKeyToText,
	setUpDeviceKeys
} from './device-keys.js';
import { openClassic, unwrapKey, wrapKey } from './key-wrapping.js';
import { DEVICE, EARLIER, READER, fromHex } from './v1-copies.fixture.js';

/** Where the pair used to be kept, as JWK text. Nothing may be there now. */
const LEGACY = 'privacy01.deviceKey.';
const SLOT = '/orbitdb/zdpuDeviceKeysSpec|did:key:x|0';

/**
 * One request against the kept keys, straight on IndexedDB — what a reload
 * has, and nothing held in the module. Null when the database or the entry is
 * not there; the database is not created by looking.
 *
 * @param {string} did
 * @returns {Promise<any>}
 */
async function kept(did) {
	const names = (await indexedDB.databases()).map(({ name }) => name);
	if (!names.includes(DEVICE_KEY_DATABASE)) return null;
	const db = await openDatabase();
	try {
		return await new Promise((resolve, reject) => {
			const request = db.transaction('keys', 'readonly').objectStore('keys').get(did);
			request.onsuccess = () => resolve(request.result ?? null);
			request.onerror = () => reject(request.error);
		});
	} finally {
		db.close();
	}
}

/**
 * Put a record where the module keeps its keys, as an earlier version or
 * another identity left it.
 *
 * @param {string} did
 * @param {any} value
 */
async function keep(did, value) {
	const db = await openDatabase();
	try {
		await new Promise((resolve, reject) => {
			const transaction = db.transaction('keys', 'readwrite');
			transaction.objectStore('keys').put(value, did);
			transaction.oncomplete = () => resolve(undefined);
			transaction.onerror = () => reject(transaction.error);
		});
	} finally {
		db.close();
	}
}

/** @returns {Promise<IDBDatabase>} */
function openDatabase() {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DEVICE_KEY_DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore('keys');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/** A PRF output, as `readPrfOutput` returns one: 32 bytes. */
const prf = () => crypto.getRandomValues(new Uint8Array(32));

/** A keystore holding one signing key, the way OrbitDB's answers `getKey`. */
const keystoreWith = (/** @type {Uint8Array} */ raw) => ({ getKey: async () => ({ raw }) });

/** Seal for a published key and open with a private one, the round the key exists for. */
async function roundTrip(/** @type {string} */ publicKey, /** @type {CryptoKey} */ privateKey) {
	const key = newKey();
	const copy = await wrapKey(key, /** @type {Uint8Array} */ (publicKeyFromText(publicKey)), {
		slot: SLOT
	});
	try {
		return Array.from(await unwrapKey(copy, privateKey, { slot: SLOT })).join() === key.join();
	} catch {
		return false;
	}
}

/**
 * The public half an X25519 seed gives, computed here without the module: the
 * fixed PKCS#8 prefix of RFC 8410 and the seed, imported and read back.
 *
 * @param {Uint8Array} seed
 */
async function publicKeyOfSeed(seed) {
	const pkcs8 = new Uint8Array([
		...[0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04],
		0x20,
		...seed
	]);
	const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, true, [
		'deriveBits'
	]);
	const { kty, crv, x } = await crypto.subtle.exportKey('jwk', key);
	return btoa(JSON.stringify({ kty, crv, x }));
}

/** The first version's device pair, as it kept one: X25519 that cannot be exported. */
async function firstVersionDevicePair() {
	const seed = new Uint8Array(32).fill(DEVICE.seedFill);
	const pkcs8 = new Uint8Array([
		...[0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04],
		0x20,
		...seed
	]);
	const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, false, [
		'deriveBits'
	]);
	return { privateKey, publicKey: DEVICE.classicPublicKey };
}

/**
 * HKDF-SHA256 with an empty salt, as a reference.
 *
 * @param {Uint8Array} secret
 * @param {string} info
 */
async function hkdf(secret, info) {
	const material = await crypto.subtle.importKey(
		'raw',
		/** @type {BufferSource} */ (secret),
		'HKDF',
		false,
		['deriveBits']
	);
	return new Uint8Array(
		await crypto.subtle.deriveBits(
			{
				name: 'HKDF',
				hash: 'SHA-256',
				salt: new Uint8Array(0),
				info: new TextEncoder().encode(info)
			},
			material,
			256
		)
	);
}

describe('device-keys from the PRF output', () => {
	it('derives one X-Wing key from one PRF output, on every device', async () => {
		// The owner's key copy is sealed to this key, so a second device with the
		// same passkey has to arrive at the same key — from the PRF output, and
		// from nothing stored in this browser.
		const output = prf();

		await forgetDeviceKeys('did:key:owner');
		const first = await setUpDeviceKeys('did:key:owner', { prfOutput: output });
		await forgetDeviceKeys('did:key:owner'); // a device that has never seen this identity
		const second = await setUpDeviceKeys('did:key:owner', { prfOutput: output });

		expect(first.source).toBe('prf');
		expect(publicKeyFromText(first.publicKey)?.length).toBe(1216);
		expect(second.publicKey).toBe(first.publicKey);
		expect(await roundTrip(first.publicKey, second.privateKey)).toBe(true);
		// Nothing secret written down for it.
		expect(await kept('did:key:owner')).toBeNull();
		expect(localStorage.getItem(`${LEGACY}did:key:owner`)).toBeNull();
	});

	it('is the provider’s agreement key under this chapter’s own label', async () => {
		// Pinned against the provider directly, so the label cannot drift
		// unnoticed: a changed label is a new key for everyone.
		expect(KEY_AGREEMENT_INFO).toBe('simple-todo/privacy01/list-key-agreement/v2');
		const output = prf();
		const reference = await deriveAgreementKey(output.slice(), KEY_AGREEMENT_INFO);

		await forgetDeviceKeys('did:key:pinned');
		const keys = await setUpDeviceKeys('did:key:pinned', { prfOutput: output });

		expect(keys.publicKey).toBe(publicKeyToText(reference.publicKey));
	});

	it('keeps the first version’s X25519 pair beside it, to open old copies', async () => {
		expect(CLASSIC_KEY_AGREEMENT_INFO).toBe('simple-todo/privacy01/list-key-agreement/v1');
		const output = prf();

		await forgetDeviceKeys('did:key:classic');
		const keys = await setUpDeviceKeys('did:key:classic', { prfOutput: output });

		expect(keys.classic?.publicKey).toBe(
			await publicKeyOfSeed(await hkdf(output, CLASSIC_KEY_AGREEMENT_INFO))
		);
		expect(keys.classic?.privateKey.extractable).toBe(false);
	});

	it('opens the copies the first version sealed for the same passkey', async () => {
		await forgetDeviceKeys(READER.did);
		const keys = await setUpDeviceKeys(READER.did, {
			prfOutput: new Uint8Array(32).fill(READER.prfFill)
		});

		expect(keys.classic?.publicKey).toBe(READER.classicPublicKey);
		const opened = [];
		for (const copy of Object.values(READER.copies)) {
			opened.push(
				Array.from(await openClassic(copy, /** @type {CryptoKey} */ (keys.classic?.privateKey)))
			);
		}
		expect(opened).toEqual(READER.keys.map((hex) => Array.from(fromHex(hex))));
	});

	it('is not the key the signing key gives', async () => {
		// The signing key and the encryption key are both derived from the PRF
		// output, and neither from the other.
		const signingKey = crypto.getRandomValues(new Uint8Array(64));

		await forgetDeviceKeys('did:key:apart');
		const keys = await setUpDeviceKeys('did:key:apart', {
			prfOutput: prf(),
			keystore: keystoreWith(signingKey)
		});

		expect(keys.earlier).toHaveLength(1);
		expect(keys.publicKey).not.toBe(keys.earlier[0].publicKey);
	});

	it('derives different keys from different PRF outputs', async () => {
		await forgetDeviceKeys('did:key:a');
		await forgetDeviceKeys('did:key:b');
		const a = await setUpDeviceKeys('did:key:a', { prfOutput: prf() });
		const b = await setUpDeviceKeys('did:key:b', { prfOutput: prf() });

		expect(a.publicKey).not.toBe(b.publicKey);
		expect(await roundTrip(a.publicKey, b.privateKey)).toBe(false);
	});

	it('answers later callers with the keys set up for the session', async () => {
		// db-actions.js asks without the PRF output; it must get the derived key,
		// not one kept in this browser.
		await forgetDeviceKeys('did:key:session');
		const set = await setUpDeviceKeys('did:key:session', { prfOutput: prf() });

		expect((await ownDeviceKeys('did:key:session')).publicKey).toBe(set.publicKey);
		expect(await kept('did:key:session')).toBeNull();
	});

	it('drops a key this browser kept once the passkey gives PRF', async () => {
		setPersistentStorageEnabled(true);
		try {
			await forgetDeviceKeys('did:key:upgraded');
			await ownDeviceKeys('did:key:upgraded');
			expect(await kept('did:key:upgraded')).not.toBeNull();
			// And a JWK left from before, which nothing reads any more.
			localStorage.setItem(`${LEGACY}did:key:upgraded`, '{"publicKey":"old"}');

			await setUpDeviceKeys('did:key:upgraded', { prfOutput: prf() });

			expect(await kept('did:key:upgraded')).toBeNull();
			expect(localStorage.getItem(`${LEGACY}did:key:upgraded`)).toBeNull();
		} finally {
			setPersistentStorageEnabled(false);
		}
	});
});

describe('the earlier pair, from the signing key', () => {
	it('is the derivation #120 sealed to, bit for bit', async () => {
		// Copies sealed between #120 and the PRF derivation went to this pair. If
		// it changed by one bit, every one of them would stop opening.
		const signingKey = crypto.getRandomValues(new Uint8Array(64));
		const did = 'did:key:z4oJ8earlier';

		const pair = await pairFromSigningKey(did, signingKey);

		expect(pair.publicKey).toBe(
			await publicKeyOfSeed(await hkdf(signingKey, `privacy01/encryption-key/1|${did}`))
		);
	});

	it('opens the golden copy, and leaves the signing key as it was', async () => {
		const signingKey = new Uint8Array(32).fill(EARLIER.signingKeyFill);

		await forgetDeviceKeys(EARLIER.did);
		const keys = await setUpDeviceKeys(EARLIER.did, {
			prfOutput: prf(),
			keystore: keystoreWith(signingKey)
		});

		expect(keys.earlier[0].publicKey).toBe(EARLIER.publicKey);
		expect(Array.from(await openClassic(EARLIER.copy, keys.earlier[0].privateKey))).toEqual(
			Array.from(fromHex(EARLIER.key))
		);
		// The keystore's own bytes: wiping them would break the signing key.
		expect(Array.from(signingKey)).toEqual(
			Array.from(new Uint8Array(32).fill(EARLIER.signingKeyFill))
		);
	});

	it('is absent when there is no signing key to derive it from', async () => {
		await forgetDeviceKeys('did:key:fresh');
		const keys = await setUpDeviceKeys('did:key:fresh', {
			prfOutput: prf(),
			keystore: { getKey: async () => null }
		});

		expect(keys.earlier).toEqual([]);
	});
});

describe('device-keys without PRF', () => {
	it('keeps a sealed seed per identity in this browser, so a reload can still open', async () => {
		// Surviving a reload is only on offer when the reader asked for things to
		// be kept; in memory mode the key dies with the tab, which is the point
		// of that choice (#9).
		setPersistentStorageEnabled(true);
		try {
			await forgetDeviceKeys('did:key:alice');
			const first = await setUpDeviceKeys('did:key:alice', { prfOutput: null });
			expect(first.source).toBe('browser');
			expect(first.classic).toBeNull();

			// What is kept: the seed under an AES-GCM key that cannot be exported,
			// and no key or seed in the clear.
			const stored = await kept('did:key:alice');
			expect(stored).toEqual({
				format: 2,
				seal: expect.any(CryptoKey),
				sealed: { iv: expect.any(Uint8Array), ct: expect.any(Uint8Array) },
				classic: null
			});
			expect(stored.seal.extractable).toBe(false);
			expect(stored.sealed.ct.length).toBe(32 + 16);
			expect(localStorage.getItem(`${LEGACY}did:key:alice`)).toBeNull();

			// And what it holds is the key: opened with nothing but the record, the
			// seed gives the published key.
			const seed = new Uint8Array(
				await crypto.subtle.decrypt(
					{
						name: 'AES-GCM',
						iv: stored.sealed.iv,
						additionalData: new TextEncoder().encode(
							'simple-todo/privacy01/device-agreement-seed/v2\ndid:key:alice'
						)
					},
					stored.seal,
					stored.sealed.ct
				)
			);
			const fromRecord = await deriveAgreementKey(seed, KEY_AGREEMENT_INFO);
			expect(publicKeyToText(fromRecord.publicKey)).toBe(first.publicKey);

			// A reload sets the key up again from the record.
			const again = await setUpDeviceKeys('did:key:alice', { prfOutput: null });
			expect(again.publicKey).toBe(first.publicKey);
			expect(await roundTrip(first.publicKey, again.privateKey)).toBe(true);
		} finally {
			await forgetDeviceKeys('did:key:alice');
			setPersistentStorageEnabled(false);
		}
	});

	it('keeps the pair the first version kept, to open its copies', async () => {
		setPersistentStorageEnabled(true);
		try {
			await forgetDeviceKeys(DEVICE.did);
			await keep(DEVICE.did, await firstVersionDevicePair());

			const keys = await setUpDeviceKeys(DEVICE.did, { prfOutput: null });

			expect(keys.classic?.publicKey).toBe(DEVICE.classicPublicKey);
			expect(
				Array.from(
					await openClassic(DEVICE.copy, /** @type {CryptoKey} */ (keys.classic?.privateKey))
				)
			).toEqual(Array.from(fromHex(DEVICE.key)));
			// Moved into the new record, and still there after a reload.
			expect((await kept(DEVICE.did))?.format).toBe(2);
			const again = await setUpDeviceKeys(DEVICE.did, { prfOutput: null });
			expect(again.publicKey).toBe(keys.publicKey);
			expect(again.classic?.publicKey).toBe(DEVICE.classicPublicKey);
		} finally {
			await forgetDeviceKeys(DEVICE.did);
			setPersistentStorageEnabled(false);
		}
	});

	it('gives an identity nothing from a record filed under it by somebody else', async () => {
		// The seed is bound to the identity it was kept for. A record moved under
		// another identity does not open, and that identity gets a key of its own.
		setPersistentStorageEnabled(true);
		try {
			await forgetDeviceKeys('did:key:carol');
			await forgetDeviceKeys('did:key:mallory');
			const carol = await setUpDeviceKeys('did:key:carol', { prfOutput: null });
			await keep('did:key:mallory', await kept('did:key:carol'));

			const mallory = await setUpDeviceKeys('did:key:mallory', { prfOutput: null });

			expect(mallory.publicKey).not.toBe(carol.publicKey);
			expect(await roundTrip(carol.publicKey, mallory.privateKey)).toBe(false);
		} finally {
			await forgetDeviceKeys('did:key:carol');
			await forgetDeviceKeys('did:key:mallory');
			setPersistentStorageEnabled(false);
		}
	});

	it('keeps nothing on the device in memory mode', async () => {
		setPersistentStorageEnabled(false);
		await forgetDeviceKeys('did:key:passing');
		const keys = await setUpDeviceKeys('did:key:passing', { prfOutput: null });

		expect(keys.source).toBe('browser');
		expect(await kept('did:key:passing')).toBeNull();
		expect(localStorage.getItem(`${LEGACY}did:key:passing`)).toBeNull();
		// The tab still has it: asked again, the same key.
		expect((await ownDeviceKeys('did:key:passing')).publicKey).toBe(keys.publicKey);
	});

	it('keeps the key for the whole tab in memory mode, and takes it along to IndexedDB', async () => {
		// A second consent restarts the node in the same tab and sets the key up
		// again. A new key then would strand every copy sealed to the first.
		setPersistentStorageEnabled(false);
		try {
			await forgetDeviceKeys('did:key:restart');
			const first = await setUpDeviceKeys('did:key:restart', { prfOutput: null });
			const again = await setUpDeviceKeys('did:key:restart', { prfOutput: null });
			expect(again.publicKey).toBe(first.publicKey);
			expect(await kept('did:key:restart')).toBeNull();

			// Switching to "keep" keeps this key, not a new one.
			setPersistentStorageEnabled(true);
			const keptNow = await setUpDeviceKeys('did:key:restart', { prfOutput: null });
			expect(keptNow.publicKey).toBe(first.publicKey);
			expect((await kept('did:key:restart'))?.format).toBe(2);
			const reloaded = await setUpDeviceKeys('did:key:restart', { prfOutput: null });
			expect(reloaded.publicKey).toBe(first.publicKey);
		} finally {
			await forgetDeviceKeys('did:key:restart');
			setPersistentStorageEnabled(false);
		}
	});

	it('is random, not derived from the signing key', async () => {
		// Without PRF there is nothing to derive a key from that the signing key
		// does not already give away, so it is drawn at random.
		const signingKey = crypto.getRandomValues(new Uint8Array(64));

		await forgetDeviceKeys('did:key:noprf');
		const keys = await setUpDeviceKeys('did:key:noprf', {
			prfOutput: null,
			keystore: keystoreWith(signingKey)
		});

		expect(keys.source).toBe('browser');
		expect(keys.earlier).toHaveLength(1);
		expect(keys.publicKey).not.toBe(keys.earlier[0].publicKey);
	});

	it('gives two identities in one browser two keys', async () => {
		// Two passkeys in one browser are two people here, and what was sealed
		// for one must not open for the other.
		await forgetDeviceKeys('did:key:one');
		await forgetDeviceKeys('did:key:two');
		const one = await ownDeviceKeys('did:key:one');
		const two = await ownDeviceKeys('did:key:two');

		expect(one.publicKey).not.toBe(two.publicKey);
		expect(await roundTrip(one.publicKey, two.privateKey)).toBe(false);
	});
});
