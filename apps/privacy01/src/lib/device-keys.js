// The key that lets somebody else hand this identity a database key.
//
// Ported from Le-Space/yogasuci `src/lib/db/device-keys.js`
// (Le-Space/yogasuci#95), which is where this shipped first, and changed three
// times since in ways that matter.
//
// Separate from the identity key, and that separation is the point. The
// identity signs; it has no key agreement. A database key has to *reach* a
// second reader, which needs agreement, so this is a second key with one job:
// opening what was sealed for it (#277 phase 2).
//
// **X-Wing since provider 0.16.0** (Le-Space/orbitdb-identity-provider-webauthn-did#113):
// ML-KEM-768 and X25519 in one key, from the provider's `./vault/handover`, so
// a copy sealed to it does not open for a later quantum computer
// (./key-wrapping.js). Its private half is in JavaScript memory while it is
// used: X-Wing runs in JavaScript, not in WebCrypto.
//
// **From the passkey's PRF output, under a label of its own.**
// `deriveAgreementKey(prf, 'simple-todo/privacy01/list-key-agreement/v2')`. The
// same passkey answers the same PRF input with the same bytes on every device,
// so one passkey means one key everywhere, and nothing secret has to be
// written down for it. escrow01 does the same under a label of its own; the
// label is what keeps a copy sealed in one chapter from opening in the other.
// The signing key comes from the same output under another label, and neither
// is derived from the other. p2p.js reads the output once and hands it to both,
// so this costs no extra touch.
//
// **The keys copies were sealed to before are still computed — to read with,
// never to seal to.** An append-only log keeps every copy, so a reader keeps
// what opens them:
//
// - `classic`: the X25519 pair of the first version — from the PRF output
//   under `.../list-key-agreement/v1`, or the random pair this browser kept
//   without PRF.
// - `earlier`: the pair this chapter derived from the OrbitDB signing key
//   between #120 and the PRF derivation. An owner seals her own keys to the
//   current key again when she opens the list (`copyMissingKeysToSelf` in
//   ./db-actions.js); whoever holds the signing key can still open those old
//   copies, and only those.
//
// Neither is published, and nothing new is sealed to either (user decision,
// 18.12.2026: not a single new X25519 hand-over).
//
// **Without PRF** — an authenticator that has none, or the identity without a
// passkey — there is nothing to derive from. The key then comes from 32
// random bytes, and this browser is the only place they exist. When the
// reader chose to keep things, the seed goes into IndexedDB (under the prefix
// `wipePersistentStorage()` deletes), sealed with AES-GCM under a key that
// cannot be exported and sits beside it (user decision, 18.12.2026, as in
// escrow01). For this tab only otherwise. That is a step back from the first
// version, whose X25519 pair was itself a key that cannot be exported: a
// script on this page, a browser extension included, can now *read* the seed
// while the key is in use, not only use it. A copy of the browser profile
// opens it, as it opened the first version's pair. The no-PRF toast says so.
//
// Scoped by identity. Two passkeys in one browser are two people as far as this
// chapter is concerned, and what was sealed for one must not open for the other.

import { deriveSubkey } from '@le-space/orbitdb-identity-provider-webauthn-did/vault';
import {
	AGREEMENT_PUBLIC_KEY_BYTES,
	deriveAgreementKey
} from '@le-space/orbitdb-identity-provider-webauthn-did/vault/handover';
import { forget } from '@simple-todo/todo/browser-memory.js';
import { getPersistentStorageEnabled } from '@simple-todo/todo/storage-mode.js';

/**
 * What the PRF output is for, here. Part of the data format: changing it
 * changes every key, and every copy sealed to the old ones stops opening.
 */
export const KEY_AGREEMENT_INFO = 'simple-todo/privacy01/list-key-agreement/v2';

/** The first version's X25519 info. Only to open copies sealed then. */
export const CLASSIC_KEY_AGREEMENT_INFO = 'simple-todo/privacy01/list-key-agreement/v1';

/**
 * Where a key without PRF is kept, when things are kept: under the prefix the
 * storage wipe owns (`level-js-simple-todo/`), so choosing "nothing on this
 * device" deletes it with the rest.
 */
export const DEVICE_KEY_DATABASE = 'level-js-simple-todo/privacy01/agreement-keys';
const STORE = 'keys';

/**
 * Where a pair used to be kept, as JWK text in local storage. Read by nothing
 * now; whatever is left there is a private key in the clear, and is deleted.
 */
const LEGACY_STORAGE_PREFIX = 'privacy01.deviceKey.';
const ALGORITHM = { name: 'X25519' };
const SEED_BYTES = 32;
const IV_BYTES = 12;

/**
 * An X25519 private key in PKCS#8 (RFC 8410) is this fixed prefix followed by
 * the 32 key bytes. The public half is not part of it, which is what lets a
 * derived seed be imported without computing anything first.
 */
const PKCS8_PREFIX = Uint8Array.from([
	0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
]);

/**
 * An X25519 pair of the first version.
 *
 * @typedef {object} ClassicPair
 * @property {CryptoKey} privateKey cannot be exported; opens copies sealed to it
 * @property {string} publicKey base64 JWK, as the first version published it
 */

/**
 * @typedef {object} DeviceKeys
 * @property {CryptoKey} privateKey X-Wing, for opening what is sealed to this identity now
 * @property {string} publicKey base64 of its 1216-byte public half, what the directory publishes
 * @property {'prf' | 'browser'} source
 * @property {ClassicPair | null} classic the first version's pair, to open its copies
 * @property {ClassicPair[]} earlier pairs from the signing key, to open the copies before that
 */

/**
 * A key without PRF as this version keeps it. `seal` cannot be exported;
 * `sealed` is the seed under it, bound to the identity.
 *
 * @typedef {object} KeptDeviceKey
 * @property {2} format
 * @property {CryptoKey} seal AES-GCM-256
 * @property {{ iv: Uint8Array, ct: Uint8Array }} sealed
 * @property {ClassicPair | null} classic
 */

/**
 * @typedef {{ getKey: (id: string) => Promise<{ raw?: Uint8Array } | undefined | null> }} SigningKeystore
 */

/** @type {Map<string, Promise<DeviceKeys>>} */
const cache = new Map();

/**
 * Seeds without PRF that live for this tab only — in memory mode, and where
 * IndexedDB refused one — by identity. Apart from `cache`, which every setup
 * replaces, so that a restart of the node in the same tab (a second consent)
 * finds the same key, and a reader who switches to keeping things takes it
 * along.
 *
 * @type {Map<string, { seed: Uint8Array, classic: ClassicPair | null }>}
 */
const tabSeeds = new Map();

/**
 * Settle this identity's keys for the session.
 *
 * Called once the identity exists and before anything asks for its keys
 * (p2p.js), with the PRF output when the passkey gave one. Without one the
 * key is the one kept in this browser. Await it before the PRF output is
 * wiped.
 *
 * @param {string} identityId the OrbitDB identity these keys belong to
 * @param {{ prfOutput?: Uint8Array | null, keystore?: SigningKeystore | null }} [from]
 * @returns {Promise<DeviceKeys>}
 */
export function setUpDeviceKeys(identityId, { prfOutput = null, keystore = null } = {}) {
	const keys = makeKeys(identityId, prfOutput, keystore);
	cache.set(identityId, keys);
	keys.catch(() => {
		// Not cached as a failure: the next call may succeed.
		if (cache.get(identityId) === keys) cache.delete(identityId);
	});
	return keys;
}

/**
 * This identity's keys: the ones `setUpDeviceKeys` settled, or — for an
 * identity nobody set up, the one without a passkey — the key kept in this
 * browser.
 *
 * @param {string} identityId
 * @param {{ keystore?: SigningKeystore | null }} [from] where the identity's signing key is
 * @returns {Promise<DeviceKeys>}
 */
export function ownDeviceKeys(identityId, { keystore = null } = {}) {
	return cache.get(identityId) ?? setUpDeviceKeys(identityId, { keystore });
}

/**
 * @param {string} identityId
 * @param {Uint8Array | null} prfOutput
 * @param {SigningKeystore | null} keystore
 * @returns {Promise<DeviceKeys>}
 */
async function makeKeys(identityId, prfOutput, keystore) {
	forgetLegacy(identityId);
	const earlier = await pairsFromSigningKey(identityId, keystore);
	if (prfOutput) {
		const current = await keyFromPrf(prfOutput);
		const classic = await pairFromPrf(prfOutput);
		// With the passkey's PRF there is no reason left to keep a key here.
		forgetTabSeed(identityId);
		await withStore('readwrite', (store) => store.delete(identityId));
		return { ...current, source: 'prf', classic, earlier };
	}

	const { key, classic } = await keptOrNewKey(identityId);
	return { ...key, source: 'browser', classic, earlier };
}

/**
 * The X-Wing key that follows from a passkey's PRF output, and only from it.
 *
 * @param {Uint8Array} prfOutput from `readPrfOutput`, at least 32 bytes
 * @returns {Promise<{ privateKey: CryptoKey, publicKey: string }>}
 */
export async function keyFromPrf(prfOutput) {
	return published(await deriveAgreementKey(prfOutput, KEY_AGREEMENT_INFO));
}

/**
 * The first version's X25519 pair for a PRF output. Only to open its copies.
 *
 * @param {Uint8Array} prfOutput
 * @returns {Promise<ClassicPair>}
 */
export async function pairFromPrf(prfOutput) {
	return pairFromSeed(await deriveSubkey(prfOutput, CLASSIC_KEY_AGREEMENT_INFO));
}

/**
 * The pair this chapter derived from the signing key between #120 and the PRF
 * derivation. Kept bit for bit, because copies sealed to it are still in the
 * store; only read with, never published.
 *
 * @param {string} identityId
 * @param {Uint8Array} signingKey the raw private key, as the keystore holds it
 * @returns {Promise<ClassicPair>}
 */
export async function pairFromSigningKey(identityId, signingKey) {
	const material = await crypto.subtle.importKey(
		'raw',
		/** @type {BufferSource} */ (signingKey),
		'HKDF',
		false,
		['deriveBits']
	);
	const seed = new Uint8Array(
		await crypto.subtle.deriveBits(
			{
				name: 'HKDF',
				hash: 'SHA-256',
				salt: new Uint8Array(0),
				info: new TextEncoder().encode(`privacy01/encryption-key/1|${identityId}`)
			},
			material,
			256
		)
	);
	return pairFromSeed(seed);
}

/**
 * @param {string} identityId
 * @param {SigningKeystore | null} keystore
 * @returns {Promise<ClassicPair[]>}
 */
async function pairsFromSigningKey(identityId, keystore) {
	try {
		const signingKey = await keystore?.getKey?.(identityId);
		if (signingKey?.raw instanceof Uint8Array && signingKey.raw.length >= 32) {
			return [await pairFromSigningKey(identityId, signingKey.raw)];
		}
	} catch {
		// No keystore to ask, or nothing under this id: nothing earlier to read with.
	}
	return [];
}

/**
 * @param {Uint8Array} seed 32 bytes; wiped once imported
 * @returns {Promise<ClassicPair>}
 */
async function pairFromSeed(seed) {
	const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + seed.length);
	pkcs8.set(PKCS8_PREFIX, 0);
	pkcs8.set(seed, PKCS8_PREFIX.length);

	try {
		// Imported twice: once extractable, only to read the public half off it,
		// and once for use, which nothing can export again.
		const readable = await crypto.subtle.importKey('pkcs8', pkcs8, ALGORITHM, true, ['deriveBits']);
		const { kty, crv, x } = await crypto.subtle.exportKey('jwk', readable);
		const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, ALGORITHM, false, [
			'deriveBits'
		]);

		return { privateKey, publicKey: btoa(JSON.stringify({ kty, crv, x })) };
	} finally {
		pkcs8.fill(0);
		seed.fill(0);
	}
}

/**
 * @param {{ privateKey: CryptoKey, publicKey: Uint8Array }} key from `deriveAgreementKey`
 * @returns {{ privateKey: CryptoKey, publicKey: string }}
 */
function published({ privateKey, publicKey }) {
	return { privateKey, publicKey: publicKeyToText(publicKey) };
}

/**
 * The key this browser keeps for an identity without PRF, or a new one.
 *
 * Kept where the storage choice says — IndexedDB when things are kept, this
 * tab otherwise. A reader who switches to keeping things takes the tab's seed
 * along, so copies already sealed to it still open. A pair the first version
 * kept here becomes the new key's `classic` half the first time it is read.
 *
 * @param {string} identityId
 * @returns {Promise<{ key: { privateKey: CryptoKey, publicKey: string }, classic: ClassicPair | null }>}
 */
async function keptOrNewKey(identityId) {
	const persistent = getPersistentStorageEnabled();
	/** @type {ClassicPair | null} */
	let classic = null;
	if (persistent) {
		const kept = await withStore('readonly', (store) => store.get(identityId));
		if (isKept(kept)) {
			const opened = await openKept(identityId, kept);
			if (opened) return opened;
			// Altered, or another identity's: nothing sealed to it opens here
			// either way. Its classic half still might.
			classic = kept.classic;
		} else if (isClassicPair(kept)) {
			classic = { privateKey: kept.privateKey, publicKey: kept.publicKey };
		}
	}

	const inTab = tabSeeds.get(identityId);
	const seed = inTab?.seed.slice() ?? crypto.getRandomValues(new Uint8Array(SEED_BYTES));
	classic = classic ?? inTab?.classic ?? null;
	try {
		const key = published(await deriveAgreementKey(seed, KEY_AGREEMENT_INFO));
		if (!persistent) {
			holdTabSeed(identityId, seed, classic);
			return { key, classic };
		}

		// Sealed before the transaction opens: an IndexedDB transaction closes at
		// the first await that is not its own.
		const record = await sealSeed(identityId, seed, classic);
		const written = await withStore('readwrite', (store) => store.put(record, identityId), {
			create: true
		});
		// A browser that refuses IndexedDB still has the key for this tab; the
		// next visit makes another, and copies sealed to this one are lost then.
		if (written === undefined) holdTabSeed(identityId, seed, classic);
		else forgetTabSeed(identityId);
		return { key, classic };
	} finally {
		seed.fill(0);
	}
}

/**
 * @param {string} identityId
 * @param {Uint8Array} seed
 * @param {ClassicPair | null} classic
 * @returns {Promise<KeptDeviceKey>}
 */
async function sealSeed(identityId, seed, classic) {
	const seal = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: aadFor(identityId) },
			seal,
			/** @type {BufferSource} */ (seed)
		)
	);
	return { format: 2, seal, sealed: { iv, ct }, classic };
}

/**
 * The key a kept record holds, or null when its seed does not open (another
 * identity's record, or altered).
 *
 * @param {string} identityId
 * @param {KeptDeviceKey} record
 */
async function openKept(identityId, record) {
	let seed;
	try {
		seed = new Uint8Array(
			await crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: /** @type {BufferSource} */ (record.sealed.iv),
					additionalData: aadFor(identityId)
				},
				record.seal,
				/** @type {BufferSource} */ (record.sealed.ct)
			)
		);
	} catch {
		return null;
	}
	try {
		if (seed.length !== SEED_BYTES) return null;
		return {
			key: published(await deriveAgreementKey(seed, KEY_AGREEMENT_INFO)),
			classic: record.classic
		};
	} finally {
		seed.fill(0);
	}
}

/** @param {string} identityId */
const aadFor = (identityId) =>
	new TextEncoder().encode(`simple-todo/privacy01/device-agreement-seed/v2\n${identityId}`);

/**
 * @param {string} identityId
 * @param {Uint8Array} seed copied; the caller wipes its own
 * @param {ClassicPair | null} classic
 */
function holdTabSeed(identityId, seed, classic) {
	forgetTabSeed(identityId);
	tabSeeds.set(identityId, { seed: seed.slice(), classic });
}

/** @param {string} identityId */
function forgetTabSeed(identityId) {
	tabSeeds.get(identityId)?.seed.fill(0);
	tabSeeds.delete(identityId);
}

/** @param {any} value @returns {value is KeptDeviceKey} */
function isKept(value) {
	return (
		value?.format === 2 &&
		value.seal instanceof CryptoKey &&
		value.seal.algorithm?.name === 'AES-GCM' &&
		value.sealed?.iv instanceof Uint8Array &&
		value.sealed.iv.length === IV_BYTES &&
		value.sealed?.ct instanceof Uint8Array &&
		(value.classic === null || isClassicPair(value.classic))
	);
}

/**
 * A pair as the first version kept it: an X25519 key that cannot be exported,
 * and its public half as base64 JWK.
 *
 * @param {any} value
 * @returns {value is ClassicPair}
 */
function isClassicPair(value) {
	return (
		value?.privateKey instanceof CryptoKey &&
		value.privateKey.algorithm?.name === ALGORITHM.name &&
		value.privateKey.type === 'private' &&
		typeof value.publicKey === 'string' &&
		value.publicKey.length > 0
	);
}

/**
 * Somebody's published key as bytes, or null when it is not an X-Wing key.
 *
 * @param {unknown} value the string a directory entry carried
 * @returns {Uint8Array | null}
 */
export function publicKeyFromText(value) {
	if (typeof value !== 'string') return null;
	try {
		const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
		return bytes.length === AGREEMENT_PUBLIC_KEY_BYTES ? bytes : null;
	} catch {
		return null;
	}
}

/** @param {Uint8Array} publicKey */
export function publicKeyToText(publicKey) {
	let binary = '';
	for (const byte of publicKey) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/**
 * For tests, and for a sign-out that must not leave the next identity this key.
 *
 * @param {string} identityId
 * @returns {Promise<void>}
 */
export async function forgetDeviceKeys(identityId) {
	cache.delete(identityId);
	forgetTabSeed(identityId);
	forgetLegacy(identityId);
	await withStore('readwrite', (store) => store.delete(identityId));
}

/** @param {string} identityId */
function forgetLegacy(identityId) {
	try {
		forget(`${LEGACY_STORAGE_PREFIX}${identityId}`);
	} catch {
		// Nothing to clean up without storage.
	}
}

/**
 * One request against the store of kept keys. Resolves to the request's
 * result, or to undefined when IndexedDB is missing or refuses — private modes
 * do, and a refusal must not stop the start.
 *
 * Only a write may create the database. Opening one creates it, so a read or a
 * delete first asks whether it is there: otherwise every session with PRF, and
 * every session in memory mode, would leave an empty database behind on a
 * device that was promised nothing.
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
			const request = indexedDB.open(DEVICE_KEY_DATABASE, 1);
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
 * Whether the store of kept keys exists, without creating it. A browser that
 * cannot list its databases is taken to have it — the open then creates an
 * empty one, which is the lesser harm than leaving a kept key undeleted.
 */
async function databaseExists() {
	if (typeof indexedDB.databases !== 'function') return true;
	try {
		return (await indexedDB.databases()).some(({ name }) => name === DEVICE_KEY_DATABASE);
	} catch {
		return true;
	}
}
