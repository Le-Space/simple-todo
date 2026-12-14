// Where a list's keys are kept on this device.
//
// Phase 1 of #277 kept one random key per database in local storage, never
// leaving this browser. Phase 2 handed copies to other readers. #120 changed
// two things about what is kept here:
//
// - **A list has a key per epoch,** not one key. Revoking somebody starts a new
//   one (./keyring.js), so this keeps all of them, oldest to newest.
// - **This is a cache, not the only copy.** The owner gets a wrapped copy of
//   every key, like any reader (./shared-keys.js), so a second device with the
//   same passkey — or this one after its storage was cleared — finds the keys
//   again. What is kept here only spares the next visit the lookup.
//
// **Sealed, since #205.** Until then the keys sat here in the clear: a copy of
// the browser profile, or any script on the page, had them without the
// passkey. Now what is stored is AES-GCM under a key of this identity's own,
// which never exists as bytes a script can read:
//
// - **With PRF**, derived from the passkey's PRF output under the label
//   `simple-todo/privacy01/list-key-cache/v1` (`deriveAesKey`, not
//   extractable). p2p.js reads the output once when a passkey session starts,
//   behind the click that starts it, and hands it here as it does to
//   ./device-keys.js. No extra touch, and nothing about this key is written
//   down.
// - **Without PRF** — an authenticator without it, or no passkey — a random
//   AES-GCM key, made by WebCrypto as not extractable and kept as it is in
//   IndexedDB (`level-js-simple-todo/privacy01/list-key-cache`, which the
//   storage wipe deletes), for this tab only in memory mode. The same as the
//   pair in ./device-keys.js.
//
// What that does not change: any script running on this page while a list is
// open can still *use* the sealing key, as it can use the device pair, and a
// list key in use is in this page's memory. And without PRF, a copy of the
// browser profile still opens the cache: the sealing key is kept in that
// profile's IndexedDB, and a browser that loads the copy can use it. Only with
// PRF does a copy hold nothing that opens it.
//
// The format is `{"v":2,"sealed":{"<kid>":"<base64 nonce + ciphertext>"}}`,
// one sealed copy per identity that kept keys for this list here. `kid` names
// the key that sealed it and is not secret. The ciphertext holds
// `{"keys":[{"epoch":0,"key":"<base64>"}, …]}`, and its associated data is the
// storage key and the kid, so a copy moved to another list or under another
// kid does not open.
//
// What is found in the old, clear format — `{"v":1,…}`, or the bare base64 key
// phase 1 wrote — is sealed under the identity that starts next, and the clear
// copy is deleted (`setUpListKeyCache`). Another identity of the same browser
// then finds its keys in the public store again, as a second device does.

import { deriveAesKey, deriveSubkey } from '@le-space/orbitdb-identity-provider-webauthn-did/vault';
import { canKeepForThisMode, forget, recall, remember } from '@simple-todo/todo/browser-memory.js';
import { getPersistentStorageEnabled } from '@simple-todo/todo/storage-mode.js';
import { epochKey } from './keyring.js';

const STORAGE_PREFIX = 'privacy01.dbKey.';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const KID_BYTES = 9;

/**
 * What the PRF output is for, here. Part of the data format: changing it
 * changes the key, and every cached copy sealed under the old one stops
 * opening (the lists stay readable through the public store).
 */
export const LIST_KEY_CACHE_INFO = 'simple-todo/privacy01/list-key-cache/v1';

/** The name of that key, derived beside it so that it is the same everywhere. */
const LIST_KEY_CACHE_ID_INFO = 'simple-todo/privacy01/list-key-cache-id/v1';

/**
 * Where a sealing key without PRF is kept, when things are kept: under the
 * prefix the storage wipe owns, so choosing "nothing on this device" deletes
 * it with the rest.
 */
export const LIST_KEY_CACHE_DATABASE = 'level-js-simple-todo/privacy01/list-key-cache';
const STORE = 'keys';

/** Used only when something asks before an identity has set the cache up. */
const UNSCOPED = 'unscoped';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * @typedef {{ key: CryptoKey, kid: string }} SealingKey
 * @typedef {SealingKey & { durable: boolean }} CacheKey
 *   `durable`: whether the key outlives this page for as long as the storage
 *   mode needs it. False only when IndexedDB refused to keep one.
 * @typedef {{ epoch: number, key: Uint8Array }} StoredEntry
 */

/** @type {{ scope: string, ready: Promise<CacheKey>, settled: CacheKey | null } | null} */
let active = null;

/**
 * Sealing keys without PRF that live for this tab only: in memory mode, and
 * where IndexedDB refused one. By scope, apart from `active`, so that a restart
 * of the node in the same tab finds the same key.
 *
 * @type {Map<string, SealingKey>}
 */
const tabKeys = new Map();

/** @param {string} address how this database is identified locally */
function storageKeyFor(address) {
	return `${STORAGE_PREFIX}${address}`;
}

/** @param {Uint8Array} bytes */
function toBase64(bytes) {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/** @param {string} value */
function fromBase64(value) {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * Settle the key this identity's cached list keys are sealed under, and seal
 * what an earlier version left in the clear.
 *
 * Called by p2p.js once the identity exists, with the PRF output when the
 * passkey gave one. Await it before the PRF output is wiped. Anything that
 * reads or writes the cache waits for it.
 *
 * @param {string} scope the OrbitDB identity id
 * @param {{ prfOutput?: Uint8Array | null }} [from]
 * @returns {Promise<CacheKey>}
 */
export function setUpListKeyCache(scope, { prfOutput = null } = {}) {
	const entry = {
		scope,
		ready: settle(scope, prfOutput),
		settled: /** @type {CacheKey | null} */ (null)
	};
	active = entry;
	entry.ready.then(
		(cacheKey) => {
			entry.settled = cacheKey;
		},
		() => {
			// Not kept as a failure: the next call may succeed.
			if (active === entry) active = null;
		}
	);
	return entry.ready;
}

/**
 * @param {string} scope
 * @param {Uint8Array | null} prfOutput
 * @returns {Promise<CacheKey>}
 */
async function settle(scope, prfOutput) {
	if (!prfOutput) {
		const cacheKey = await keptOrNewKey(scope);
		await sealLeftovers(cacheKey, null);
		return cacheKey;
	}

	// Both derivations start before the first await: WebCrypto copies the input
	// when called, and the caller wipes it once this resolves.
	const [key, kid] = await Promise.all([
		deriveAesKey(prfOutput, LIST_KEY_CACHE_INFO),
		deriveSubkey(prfOutput, LIST_KEY_CACHE_ID_INFO, { length: KID_BYTES })
	]);
	/** @type {CacheKey} */
	const cacheKey = { key, kid: `p.${toBase64(kid)}`, durable: true };

	// With the passkey's PRF there is no reason left to keep a key here. One
	// kept by an earlier session without PRF still opens what it sealed, so that
	// moves under the derived key before it goes.
	const kept = getPersistentStorageEnabled()
		? await withStore('readonly', (store) => store.get(scope))
		: tabKeys.get(scope);
	const previous = isKept(kept) ? kept : null;
	await sealLeftovers(cacheKey, previous);
	tabKeys.delete(scope);
	if (previous) await withStore('readwrite', (store) => store.delete(scope));
	return cacheKey;
}

/**
 * The sealing key this browser keeps for an identity without PRF, or a new
 * one. Kept where the storage choice says — IndexedDB when things are kept,
 * this tab otherwise. A reader who switches to keeping things takes the tab's
 * key along, so what it sealed still opens.
 *
 * @param {string} scope
 * @returns {Promise<CacheKey>}
 */
async function keptOrNewKey(scope) {
	const persistent = getPersistentStorageEnabled();
	if (persistent) {
		const kept = await withStore('readonly', (store) => store.get(scope));
		if (isKept(kept)) return { key: kept.key, kid: kept.kid, durable: true };
	}

	const own = tabKeys.get(scope) ?? (await newSealingKey());
	if (!persistent) {
		tabKeys.set(scope, own);
		return { ...own, durable: true };
	}

	tabKeys.delete(scope);
	const written = await withStore('readwrite', (store) => store.put(own, scope), { create: true });
	if (written !== undefined) return { ...own, durable: true };

	// A browser that refuses IndexedDB still has the key for this tab, but
	// whatever it seals does not open on the next visit.
	tabKeys.set(scope, own);
	return { ...own, durable: false };
}

/** @returns {Promise<SealingKey>} */
async function newSealingKey() {
	const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	return { key, kid: `b.${toBase64(crypto.getRandomValues(new Uint8Array(KID_BYTES)))}` };
}

/** @param {any} value @returns {value is SealingKey} */
function isKept(value) {
	return (
		value?.key instanceof CryptoKey &&
		value.key.algorithm?.name === 'AES-GCM' &&
		typeof value.kid === 'string' &&
		value.kid.length > 0
	);
}

/** @returns {Promise<CacheKey>} */
function cacheKey() {
	return active?.ready ?? setUpListKeyCache(UNSCOPED);
}

/**
 * @param {SealingKey} sealing
 * @param {string} storageKey
 * @param {StoredEntry[]} entries
 * @returns {Promise<string>}
 */
async function seal(sealing, storageKey, entries) {
	const plaintext = encoder.encode(
		JSON.stringify({ keys: entries.map(({ epoch, key }) => ({ epoch, key: toBase64(key) })) })
	);
	const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
	try {
		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt(
				{
					name: 'AES-GCM',
					iv: nonce,
					additionalData: encoder.encode(`${storageKey}|${sealing.kid}`)
				},
				sealing.key,
				plaintext
			)
		);
		const sealed = new Uint8Array(NONCE_BYTES + ciphertext.length);
		sealed.set(nonce, 0);
		sealed.set(ciphertext, NONCE_BYTES);
		return toBase64(sealed);
	} finally {
		plaintext.fill(0);
	}
}

/**
 * @param {SealingKey} sealing
 * @param {string} storageKey
 * @param {string} value what `seal` returned
 * @returns {Promise<StoredEntry[]>}
 */
async function open(sealing, storageKey, value) {
	const sealed = fromBase64(value);
	const plaintext = new Uint8Array(
		await crypto.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: sealed.subarray(0, NONCE_BYTES),
				additionalData: encoder.encode(`${storageKey}|${sealing.kid}`)
			},
			sealing.key,
			sealed.subarray(NONCE_BYTES)
		)
	);
	try {
		return JSON.parse(decoder.decode(plaintext)).keys.map((/** @type {any} */ entry) => ({
			epoch: entry.epoch,
			key: fromBase64(entry.key)
		}));
	} finally {
		plaintext.fill(0);
	}
}

/**
 * What is stored for a list: keys left in the clear by an earlier version, or
 * sealed copies by kid.
 *
 * Throws when something is stored and cannot be read. Treating that as "no
 * key" would let a caller invent a fresh one and seal new entries under a key
 * that cannot open the old ones — silently, and only noticed once something is
 * unreadable.
 *
 * @param {string} address
 * @param {string} stored
 * @returns {{ clear: StoredEntry[] } | { sealed: Record<string, string> }}
 */
function parseRecord(address, stored) {
	/** @type {any} */
	let parsed = null;
	try {
		parsed = stored.startsWith('{') ? JSON.parse(stored) : null;
	} catch {
		throw new Error(`The stored keys for ${address} are not readable.`);
	}

	if (parsed?.v === 2) {
		const sealed = parsed.sealed;
		if (
			!sealed ||
			typeof sealed !== 'object' ||
			Array.isArray(sealed) ||
			Object.values(sealed).some((value) => typeof value !== 'string')
		) {
			throw new Error(`The stored keys for ${address} are not readable.`);
		}
		return { sealed };
	}

	/** @type {StoredEntry[]} */
	let entries;
	try {
		entries = parsed
			? parsed.keys.map((/** @type {any} */ entry) => ({
					epoch: entry.epoch,
					key: fromBase64(entry.key)
				}))
			: [{ epoch: 0, key: fromBase64(stored) }];
	} catch {
		throw new Error(`The stored keys for ${address} are not readable.`);
	}
	return { clear: checked(address, entries) };
}

/**
 * @param {string} address
 * @param {StoredEntry[]} entries
 */
function checked(address, entries) {
	if (
		!Array.isArray(entries) ||
		entries.length === 0 ||
		entries.some(
			({ epoch, key }) =>
				!(key instanceof Uint8Array) ||
				key.length !== KEY_BYTES ||
				!Number.isSafeInteger(epoch) ||
				epoch < 0
		)
	) {
		throw new Error(`The stored keys for ${address} are not valid.`);
	}
	return entries;
}

/** @param {string} storageKey */
function recallQuietly(storageKey) {
	try {
		return recall(storageKey);
	} catch {
		return null;
	}
}

/**
 * Write a list's sealed copies, replacing what was there.
 *
 * A record that held keys in the clear is removed first: overwriting it can
 * fail on a full quota, and the clear copy must not survive that.
 *
 * @param {string} storageKey
 * @param {Record<string, string>} sealed
 * @param {{ replacesClear?: boolean }} [options]
 */
function writeSealed(storageKey, sealed, { replacesClear = false } = {}) {
	if (replacesClear) forget(storageKey);
	remember(storageKey, JSON.stringify({ v: 2, sealed }));
}

/**
 * Seal what an earlier version left in the clear, and move copies sealed under
 * `previous` to `cacheKey`. Only in persistent mode: memory mode reads nothing
 * from the device, and choosing it wipes what was there.
 *
 * Never throws. A record it cannot read is left as it is, and refused when its
 * list is opened.
 *
 * @param {SealingKey} cacheKey
 * @param {SealingKey | null} previous
 */
async function sealLeftovers(cacheKey, previous) {
	if (!getPersistentStorageEnabled()) return;
	/** @type {string[]} */
	let names = [];
	try {
		names = Object.keys(localStorage).filter((name) => name.startsWith(STORAGE_PREFIX));
	} catch {
		return;
	}

	for (const storageKey of names) {
		try {
			const stored = localStorage.getItem(storageKey);
			if (!stored) continue;
			const record = parseRecord(storageKey.slice(STORAGE_PREFIX.length), stored);

			if ('clear' in record) {
				const sealed = { [cacheKey.kid]: await seal(cacheKey, storageKey, record.clear) };
				writeSealed(storageKey, sealed, { replacesClear: true });
				continue;
			}

			if (
				previous &&
				Object.hasOwn(record.sealed, previous.kid) &&
				!Object.hasOwn(record.sealed, cacheKey.kid)
			) {
				const entries = await open(previous, storageKey, record.sealed[previous.kid]);
				const sealed = { ...record.sealed };
				delete sealed[previous.kid];
				sealed[cacheKey.kid] = await seal(cacheKey, storageKey, entries);
				writeSealed(storageKey, sealed);
			}
		} catch {
			// Left as it is; see above.
		}
	}
}

/**
 * The keys this identity keeps for a list, or null.
 *
 * Null also when this browser keeps keys for the list under another identity:
 * those are not this identity's to open. A copy under this identity's kid that
 * does not open throws, like anything else that is stored and unreadable.
 *
 * @param {string} address
 * @returns {Promise<StoredEntry[] | null>}
 */
async function readStored(address) {
	const storageKey = storageKeyFor(address);
	const stored = recallQuietly(storageKey);
	if (!stored) return null;

	const record = parseRecord(address, stored);
	const sealing = await cacheKey();

	if ('clear' in record) {
		// Left in the clear by an earlier version and not sealed yet — in memory
		// mode, or written after the cache was set up. Sealed now, on the way past.
		const sealed = { [sealing.kid]: await seal(sealing, storageKey, record.clear) };
		writeSealed(storageKey, sealed, { replacesClear: true });
		return record.clear;
	}

	if (!Object.hasOwn(record.sealed, sealing.kid)) return null;
	/** @type {StoredEntry[]} */
	let entries;
	try {
		entries = await open(sealing, storageKey, record.sealed[sealing.kid]);
	} catch {
		throw new Error(`The stored keys for ${address} are not readable.`);
	}
	return checked(address, entries);
}

/**
 * Every key this device holds for a list, or null.
 *
 * Read-only on purpose, apart from sealing what it finds in the clear. It is
 * what distinguishes a list this browser can read from somebody else's list
 * reached by address; generating a key on the way past would seal a guest's
 * list under a key its owner does not have.
 *
 * @param {string} address
 * @returns {Promise<import('./keyring.js').EpochKey[] | null>}
 */
export async function storedKeys(address) {
	const entries = await readStored(address);
	if (!entries) return null;
	return Promise.all(entries.map(({ key, epoch }) => epochKey(key, epoch)));
}

/**
 * Whether keys for a list are kept here for this identity, without opening
 * them. Synchronous for the places that only ask "can this browser read it?".
 *
 * Throws, like `storedKeys`, when what is stored cannot be read.
 *
 * @param {string} address
 * @returns {boolean}
 */
export function hasStoredKeys(address) {
	const stored = recallQuietly(storageKeyFor(address));
	if (!stored) return false;

	const record = parseRecord(address, stored);
	if ('clear' in record) return true;
	const kid = active?.settled?.kid;
	return kid ? Object.hasOwn(record.sealed, kid) : Object.keys(record.sealed).length > 0;
}

/**
 * Whether a key stored now would still be here after a reload.
 *
 * Asked *before* a database is created rather than after: opening one with an
 * encryptor whose key cannot be written down seals entries that nothing will
 * ever open again, including this browser. Better to find that out while the
 * list is still empty.
 *
 * @returns {boolean}
 */
export function canRememberKeys() {
	// "For as long as this mode needs it", not "forever": in memory mode the tab
	// is the lifetime, and sealing is still right -- the entries go with the tab
	// and the copies peers hold stay unreadable. What this module refuses is
	// sealing when the key cannot even be kept that long, which is a blocked
	// `localStorage` in persistent mode (#9), or a sealing key IndexedDB would
	// not keep (#205).
	return canKeepForThisMode() && active?.settled?.durable !== false;
}

/**
 * Write down the keys of a list, all of them, sealed for this identity.
 *
 * Copies other identities of this browser keep for the same list stay.
 *
 * @param {string} address
 * @param {{ all: () => import('./keyring.js').EpochKey[] }} keyring
 * @returns {Promise<boolean>} whether they were written down
 */
export async function rememberKeys(address, keyring) {
	const storageKey = storageKeyFor(address);
	try {
		const sealing = await cacheKey();
		/** @type {Record<string, string>} */
		let others = {};
		let replacesClear = false;
		const stored = recallQuietly(storageKey);
		if (stored) {
			try {
				const record = parseRecord(address, stored);
				if ('sealed' in record) others = record.sealed;
				else replacesClear = true;
			} catch {
				// Unreadable: replaced by this write, as before.
			}
		}

		const entries = keyring.all().map(({ epoch, key }) => ({ epoch, key }));
		writeSealed(
			storageKey,
			{ ...others, [sealing.kid]: await seal(sealing, storageKey, entries) },
			{ replacesClear }
		);
		return true;
	} catch {
		return false;
	}
}

/** @param {string} address */
export function forgetDatabaseKey(address) {
	try {
		forget(storageKeyFor(address));
	} catch {
		// Nothing to forget without storage.
	}
}

/**
 * For tests, and for a sign-out that must not leave the next identity this key.
 *
 * @param {string} scope
 * @returns {Promise<void>}
 */
export async function forgetListKeyCache(scope) {
	if (active?.scope === scope) active = null;
	tabKeys.delete(scope);
	await withStore('readwrite', (store) => store.delete(scope));
}

/**
 * One request against the store of kept sealing keys. Resolves to the
 * request's result, or to undefined when IndexedDB is missing or refuses —
 * private modes do, and a refusal must not stop the start.
 *
 * Only a write may create the database, as in ./device-keys.js: opening one
 * creates it, and a session with PRF or in memory mode must not leave an empty
 * database behind on a device that was promised nothing.
 *
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest} run
 * @param {{ create?: boolean }} [options]
 * @returns {Promise<any>}
 */
async function withStore(mode, run, { create = false } = {}) {
	if (typeof indexedDB === 'undefined') return undefined;
	/** @type {IDBDatabase | undefined} */
	let database;
	try {
		if (!create && !(await databaseExists())) return undefined;
		database = await new Promise((resolve, reject) => {
			const request = indexedDB.open(LIST_KEY_CACHE_DATABASE, 1);
			request.onupgradeneeded = () => request.result.createObjectStore(STORE);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
			request.onblocked = () => reject(new Error('blocked'));
		});
		const db = /** @type {IDBDatabase} */ (database);
		return await new Promise((resolve, reject) => {
			const transaction = db.transaction(STORE, mode);
			const request = run(transaction.objectStore(STORE));
			/** @type {any} */
			let result;
			request.onsuccess = () => (result = request.result ?? null);
			transaction.oncomplete = () => resolve(result);
			transaction.onerror = () => reject(transaction.error);
			transaction.onabort = () => reject(transaction.error);
		});
	} catch {
		return undefined;
	} finally {
		database?.close();
	}
}

/**
 * Whether the store of kept sealing keys exists, without creating it. A
 * browser that cannot list its databases is taken to have it.
 */
async function databaseExists() {
	if (typeof indexedDB.databases !== 'function') return true;
	try {
		return (await indexedDB.databases()).some(({ name }) => name === LIST_KEY_CACHE_DATABASE);
	} catch {
		return true;
	}
}
