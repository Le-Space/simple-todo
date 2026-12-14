import { honourStorageChoice, remember } from '@simple-todo/todo/browser-memory.js';
import { setPersistentStorageEnabled } from '@simple-todo/todo/storage-mode.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	LIST_KEY_CACHE_DATABASE,
	forgetDatabaseKey,
	forgetListKeyCache,
	hasStoredKeys,
	rememberKeys,
	setUpListKeyCache,
	storedKeys
} from './database-keys.js';
import { newKey } from './db-encryption.js';
import { createKeyring, epochKey } from './keyring.js';

const ADDRESS = '/orbitdb/zdpuDatabaseKeysSpecList';
const OTHER_ADDRESS = '/orbitdb/zdpuDatabaseKeysSpecOther';
const ALICE = 'did:key:zDatabaseKeysSpecAlice';
const BOB = 'did:key:zDatabaseKeysSpecBob';

/** @param {string} address */
const storageKey = (address) => `privacy01.dbKey.${address}`;

/** @param {Uint8Array} bytes */
const base64 = (bytes) => btoa(String.fromCharCode(...bytes));

/** A PRF output as a passkey would give it: 32 bytes, the same every session. */
const prfOutput = (/** @type {number} */ seed) => new Uint8Array(32).fill(seed);

/**
 * What a copy of the browser profile would find for a list.
 *
 * @param {string} address
 */
function raw(address) {
	return localStorage.getItem(storageKey(address));
}

/**
 * Whether any of these keys can be read off what is stored, as base64 or as
 * the bytes themselves.
 *
 * @param {string | null} stored
 * @param {Uint8Array[]} keys
 */
function revealsAny(stored, keys) {
	if (stored === null) return false;
	return keys.some((key) => {
		const asText = String.fromCharCode(...key);
		return stored.includes(base64(key)) || stored.includes(asText);
	});
}

/** Delete the store of kept sealing keys, and wait until it is gone. */
function deleteKeptKeys() {
	return new Promise((resolve) => {
		const request = indexedDB.deleteDatabase(LIST_KEY_CACHE_DATABASE);
		request.onsuccess = request.onerror = request.onblocked = () => resolve(undefined);
	});
}

/** @returns {Promise<string[]>} */
async function databaseNames() {
	return (await indexedDB.databases()).map(({ name }) => name ?? '');
}

describe('database-keys', () => {
	beforeEach(async () => {
		setPersistentStorageEnabled(true);
		for (const address of [ADDRESS, OTHER_ADDRESS]) forgetDatabaseKey(address);
		await forgetListKeyCache(ALICE);
		await forgetListKeyCache(BOB);
	});
	afterEach(() => setPersistentStorageEnabled(false));

	it('keeps every epoch of a list and reads them back', async () => {
		await setUpListKeyCache(ALICE);
		const keyring = createKeyring([await epochKey(newKey(), 0), await epochKey(newKey(), 1)]);

		expect(await rememberKeys(ADDRESS, keyring)).toBe(true);
		const back = (await storedKeys(ADDRESS)) ?? [];

		expect(back.map(({ epoch, keyId }) => ({ epoch, keyId }))).toEqual(
			keyring.all().map(({ epoch, keyId }) => ({ epoch, keyId }))
		);
		expect(hasStoredKeys(ADDRESS)).toBe(true);
	});

	it('leaves no list key readable in local storage (#205)', async () => {
		await setUpListKeyCache(ALICE);
		const keys = [newKey(), newKey()];
		await rememberKeys(
			ADDRESS,
			createKeyring([await epochKey(keys[0], 0), await epochKey(keys[1], 1)])
		);

		const stored = raw(ADDRESS);
		expect(stored).not.toBeNull();
		const record = JSON.parse(/** @type {string} */ (stored));
		expect(Object.keys(record).sort()).toEqual(['sealed', 'v']);
		expect(record.v).toBe(2);
		expect(Object.values(record.sealed)).toEqual([expect.any(String)]);
		expect(stored).not.toContain('"keys"');
		expect(revealsAny(stored, keys)).toBe(false);
	});

	it('seals a fresh nonce each time', async () => {
		await setUpListKeyCache(ALICE);
		const keyring = createKeyring([await epochKey(newKey(), 0)]);

		await rememberKeys(ADDRESS, keyring);
		const first = raw(ADDRESS);
		await rememberKeys(ADDRESS, keyring);

		expect(raw(ADDRESS)).not.toBe(first);
	});

	it('with PRF, derives the same key in the next session and keeps nothing for it', async () => {
		// The key comes from the passkey's PRF output, so a new session — or
		// another device — derives it again, and nothing about it is stored.
		await deleteKeptKeys();
		await setUpListKeyCache(ALICE, { prfOutput: prfOutput(7) });
		const key = await epochKey(newKey(), 0);
		await rememberKeys(ADDRESS, createKeyring([key]));

		await forgetListKeyCache(ALICE); // what a reload does to everything in memory
		await setUpListKeyCache(ALICE, { prfOutput: prfOutput(7) });

		expect((await storedKeys(ADDRESS))?.map((back) => back.keyId)).toEqual([key.keyId]);
		expect(await databaseNames()).not.toContain(LIST_KEY_CACHE_DATABASE);
	});

	it('without PRF, keeps the sealing key in IndexedDB so the next session opens the cache', async () => {
		await setUpListKeyCache(ALICE);
		const key = await epochKey(newKey(), 0);
		await rememberKeys(ADDRESS, createKeyring([key]));

		// A reload: the module forgets the key it was holding, IndexedDB does not.
		await setUpListKeyCache(BOB);
		await setUpListKeyCache(ALICE);

		expect((await storedKeys(ADDRESS))?.map((back) => back.keyId)).toEqual([key.keyId]);
		expect(await databaseNames()).toContain(LIST_KEY_CACHE_DATABASE);
	});

	it('seals what an earlier version left in the clear, and deletes the clear copy', async () => {
		const epochs = [newKey(), newKey()];
		const bare = newKey();
		// The format before #205, and the bare key phase 1 wrote.
		remember(
			storageKey(ADDRESS),
			JSON.stringify({
				v: 1,
				keys: epochs.map((key, epoch) => ({ epoch, key: base64(key) }))
			})
		);
		remember(storageKey(OTHER_ADDRESS), base64(bare));

		await setUpListKeyCache(ALICE);

		expect(revealsAny(raw(ADDRESS), epochs)).toBe(false);
		expect(revealsAny(raw(OTHER_ADDRESS), [bare])).toBe(false);
		const back = (await storedKeys(ADDRESS)) ?? [];
		expect(back.map(({ epoch, key }) => ({ epoch, key: Array.from(key) }))).toEqual(
			epochs.map((key, epoch) => ({ epoch, key: Array.from(key) }))
		);
		const other = (await storedKeys(OTHER_ADDRESS)) ?? [];
		expect(other.map(({ epoch, key }) => ({ epoch, key: Array.from(key) }))).toEqual([
			{ epoch: 0, key: Array.from(bare) }
		]);
	});

	it('seals a clear key it meets after start, on the way past', async () => {
		await setUpListKeyCache(ALICE);
		const key = newKey();
		remember(storageKey(ADDRESS), base64(key));

		const back = (await storedKeys(ADDRESS)) ?? [];

		expect(back).toHaveLength(1);
		expect(back[0].epoch).toBe(0);
		expect(Array.from(back[0].key)).toEqual(Array.from(key));
		expect(revealsAny(raw(ADDRESS), [key])).toBe(false);
	});

	it("does not open another identity's copy, and keeps it when writing its own", async () => {
		await setUpListKeyCache(ALICE, { prfOutput: prfOutput(1) });
		const alices = await epochKey(newKey(), 0);
		await rememberKeys(ADDRESS, createKeyring([alices]));

		await setUpListKeyCache(BOB, { prfOutput: prfOutput(2) });
		// Not Bob's to open. Null rather than an error: Bob looks in the public
		// store instead, as he would on a device that never held the list.
		expect(await storedKeys(ADDRESS)).toBeNull();
		expect(hasStoredKeys(ADDRESS)).toBe(false);

		const bobs = await epochKey(newKey(), 0);
		await rememberKeys(ADDRESS, createKeyring([bobs]));
		expect((await storedKeys(ADDRESS))?.map((key) => key.keyId)).toEqual([bobs.keyId]);

		await setUpListKeyCache(ALICE, { prfOutput: prfOutput(1) });
		expect((await storedKeys(ADDRESS))?.map((key) => key.keyId)).toEqual([alices.keyId]);
	});

	it('refuses a sealed copy that was changed, rather than replacing it', async () => {
		await setUpListKeyCache(ALICE);
		await rememberKeys(ADDRESS, createKeyring([await epochKey(newKey(), 0)]));

		const record = JSON.parse(/** @type {string} */ (raw(ADDRESS)));
		const [kid] = Object.keys(record.sealed);
		const bytes = Uint8Array.from(atob(record.sealed[kid]), (c) => c.charCodeAt(0));
		bytes[bytes.length - 1] ^= 1;
		record.sealed[kid] = base64(bytes);
		remember(storageKey(ADDRESS), JSON.stringify(record));

		await expect(storedKeys(ADDRESS)).rejects.toThrow();
		// It is still a key that exists.
		expect(hasStoredKeys(ADDRESS)).toBe(true);
	});

	it('refuses a sealed copy moved to another list', async () => {
		await setUpListKeyCache(ALICE);
		await rememberKeys(ADDRESS, createKeyring([await epochKey(newKey(), 0)]));

		remember(storageKey(OTHER_ADDRESS), /** @type {string} */ (raw(ADDRESS)));

		await expect(storedKeys(OTHER_ADDRESS)).rejects.toThrow();
	});

	it('says there is nothing when nothing was kept', async () => {
		await setUpListKeyCache(ALICE);

		expect(await storedKeys(ADDRESS)).toBeNull();
		expect(hasStoredKeys(ADDRESS)).toBe(false);
	});

	it('refuses stored keys that are not readable rather than replacing them', async () => {
		remember(storageKey(ADDRESS), 'not base64 ***');
		await setUpListKeyCache(ALICE);

		// Treating this as "no key" would let a caller seal new entries under a
		// fresh key that cannot open the old ones — silently, and only noticed
		// once something is unreadable.
		await expect(storedKeys(ADDRESS)).rejects.toThrow();
		expect(() => hasStoredKeys(ADDRESS)).toThrow();
	});

	it('forgets the keys of a list on request', async () => {
		await setUpListKeyCache(ALICE);
		await rememberKeys(ADDRESS, createKeyring([await epochKey(newKey(), 0)]));
		forgetDatabaseKey(ADDRESS);

		expect(await storedKeys(ADDRESS)).toBeNull();
	});

	it('in memory mode, keeps keys for the tab and writes nothing to the device', async () => {
		honourStorageChoice();
		await deleteKeptKeys();
		setPersistentStorageEnabled(false);

		await setUpListKeyCache(ALICE);
		const key = await epochKey(newKey(), 0);
		await rememberKeys(ADDRESS, createKeyring([key]));

		expect(raw(ADDRESS)).toBeNull();
		expect((await storedKeys(ADDRESS))?.map((back) => back.keyId)).toEqual([key.keyId]);
		expect(await databaseNames()).not.toContain(LIST_KEY_CACHE_DATABASE);
		forgetDatabaseKey(ADDRESS);
	});
});

describe('keyring', () => {
	it('writes under the highest epoch, and agrees on a tie', async () => {
		// The same passkey revoking from two devices at once makes two keys of
		// one epoch. Every device holding both has to pick the same one.
		const zero = await epochKey(newKey(), 0);
		const a = await epochKey(newKey(), 1);
		const b = await epochKey(newKey(), 1);

		const one = createKeyring([zero, a, b]);
		const other = createKeyring([b, zero, a]);

		expect(one.current()?.keyId).toBe(other.current()?.keyId);
		expect(one.current()?.epoch).toBe(1);
		expect(one.nextEpoch()).toBe(2);
	});

	it('finds a key by the id an entry carries, and adds each key once', async () => {
		const key = await epochKey(newKey(), 0);
		const keyring = createKeyring([key]);

		expect(keyring.add(await epochKey(key.key, 0))).toBe(false);
		expect(keyring.get(key.keyId)?.key).toBe(key.key);
		expect(keyring.size).toBe(1);
	});

	it('gives two keys two ids', async () => {
		expect((await epochKey(newKey(), 0)).keyId).not.toBe((await epochKey(newKey(), 0)).keyId);
	});
});
