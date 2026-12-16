/**
 * Where this session's personal key comes from, and where it is kept (#127,
 * #113). The key is X-Wing (./key-agreement.js); the first version's X25519
 * key rides beside it only to open copies sealed before.
 *
 * - **With PRF:** derived from the passkey's PRF output (./key-agreement.js),
 *   on every start. The app reads that output once per start and hands the
 *   same bytes to the identity provider (`prfOutput`), so one touch serves the
 *   OrbitDB signing key and this key alike. After a restore from the
 *   authenticator the provider (0.13.0) does not hand its output out, and the
 *   app asks once more.
 * - **Without PRF** — GrapheneOS, Android without Play services, a copied
 *   credential: there is nothing to derive from, so the key is random and this
 *   browser is the only place it exists. The app says so, and recommends a
 *   browser without extensions or a profile of its own (user decision,
 *   25.11.2026).
 *
 * **A key the passkey can derive is never written down** (user decision,
 * 26.11.2026: as much as possible sealed, and a reload asks for a touch). It
 * lives in this module and goes with the tab, in both storage modes; the next
 * start derives it again from that start's PRF output. This replaces the
 * decision of the same morning to keep it as a CryptoKey that cannot be
 * exported, which spared the touch but left a usable key on the device.
 *
 * **A device key is the one exception.** Nothing could derive it again, so
 * with "Keep in this browser" its 32 random bytes go into IndexedDB, sealed
 * under an AES-GCM key that cannot be exported and sits beside them (user
 * decision, 16.12.2026). X-Wing runs in JavaScript, so unlike the X25519 key of
 * the first version it cannot be a CryptoKey of its own: a script on the page
 * can read the seed while the key is in use, and a copy of the browser profile
 * opens it. With "In memory only" it lives for the tab, and the lists sealed
 * for it close with the tab.
 *
 * A device key kept by the first version (a bare X25519 CryptoKey) is kept as
 * the new key's `classic` half the first time it is read, so the copies sealed
 * for it still open; a new seed is made for the X-Wing half.
 *
 * The database sits under the prefix `wipePersistentStorage()` owns
 * (`level-js-simple-todo/`), so switching to "nothing on this device" deletes
 * it with the rest.
 */
import { getPersistentStorageEnabled } from '@simple-todo/todo/storage-mode.js';
import { agreementKeyFromDeviceSeed, agreementKeyFromPrf } from './key-agreement.js';

/** Under the prefix the storage wipe deletes; see the module comment. */
export const AGREEMENT_KEY_DATABASE = 'level-js-simple-todo/escrow01/agreement-keys';
const STORE = 'keys';

/** The keys of an in-memory session, by DID. @type {Map<string, import('./key-agreement.js').AgreementKey>} */
const session = new Map();

const SEED_BYTES = 32;
const IV_BYTES = 12;

/**
 * A device key as this version keeps it. `seal` cannot be exported; `sealed`
 * is the seed under it, bound to the DID.
 *
 * @typedef {object} KeptDeviceKey
 * @property {2} format
 * @property {'device'} source
 * @property {CryptoKey} seal AES-GCM-256
 * @property {{ iv: Uint8Array, ct: Uint8Array }} sealed
 * @property {import('./key-agreement.js').ClassicKey | null} classic
 */

/**
 * This session's key.
 *
 * In this order: a PRF output the caller already holds; a key this tab holds
 * or this browser kept; one `readPrfOutput()` — a passkey prompt, so only ever
 * behind a click — which answers null for an authenticator without PRF, and
 * then a device key is made. With nothing of that at hand the answer is null:
 * making a device key here would quietly replace a passkey's key, and lock its
 * owner out of every copy sealed for it.
 *
 * @param {{
 *   did: string,
 *   prfOutput?: Uint8Array | null,
 *   readPrfOutput?: (() => Promise<Uint8Array | null>) | null
 * }} options
 * @returns {Promise<import('./key-agreement.js').AgreementKey | null>}
 */
export async function ownAgreementKey({ did, prfOutput = null, readPrfOutput = null }) {
	assertDid(did);
	if (prfOutput) return holdForTab(did, await agreementKeyFromPrf(prfOutput));

	const kept = await keptAgreementKey(did);
	if (kept) return kept;
	if (!readPrfOutput) return null;

	const read = await readPrfOutput();
	return read ? holdForTab(did, await agreementKeyFromPrf(read)) : keepNewDeviceKey(did, null);
}

/**
 * The key this tab holds for `did`, or the device key this browser kept,
 * without asking anything.
 *
 * @param {string} did
 * @returns {Promise<import('./key-agreement.js').AgreementKey | null>}
 */
export async function keptAgreementKey(did) {
	assertDid(did);
	const inSession = session.get(did);
	if (inSession) return inSession;
	const stored = await withStore('readonly', (store) => store.get(did));
	if (isKept(stored)) {
		const opened = await openKept(did, stored);
		if (opened) return holdForTab(did, opened);
		return null;
	}
	// The first version's device key: kept as the classic half of a new one.
	if (isKeptClassic(stored)) {
		return keepNewDeviceKey(did, { privateKey: stored.privateKey, publicKey: stored.publicKey });
	}
	return null;
}

/**
 * What a reload does to the keys: the tab lets go of every key it holds. A
 * kept device key stays in IndexedDB and opens again on the next read; a
 * passkey's comes back from the next PRF output. The specs use it to stand
 * for a reload.
 */
export function dropHeldKeys() {
	session.clear();
}

/**
 * Drop the key for `did`. With a passkey it comes back from the PRF output;
 * a device key does not, and the lists sealed only for it stay closed.
 *
 * @param {string} did
 */
export async function forgetAgreementKey(did) {
	assertDid(did);
	session.delete(did);
	await withStore('readwrite', (store) => store.delete(did));
}

/**
 * A random key for an authenticator without PRF, kept where the storage choice
 * says, and handed back.
 *
 * @param {string} did
 * @param {import('./key-agreement.js').ClassicKey | null} classic the first
 *   version's device key, when there was one
 * @returns {Promise<import('./key-agreement.js').AgreementKey>}
 */
async function keepNewDeviceKey(did, classic) {
	const seed = crypto.getRandomValues(new Uint8Array(SEED_BYTES));
	try {
		const key = await agreementKeyFromDeviceSeed(seed, classic);
		if (!getPersistentStorageEnabled()) return holdForTab(did, key);
		const seal = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
			'encrypt',
			'decrypt'
		]);
		const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
		const ct = new Uint8Array(
			await crypto.subtle.encrypt(
				{ name: 'AES-GCM', iv, additionalData: aadFor(did) },
				seal,
				/** @type {BufferSource} */ (seed)
			)
		);
		/** @type {KeptDeviceKey} */
		const record = { format: 2, source: 'device', seal, sealed: { iv, ct }, classic };
		// A browser that refuses IndexedDB still gets the key for this visit; the
		// tab holds it either way, so the seed is opened once per start.
		await withStore('readwrite', (store) => store.put(record, did), { create: true });
		return holdForTab(did, key);
	} finally {
		seed.fill(0);
	}
}

/**
 * The key a kept record holds, or null when its seed does not open (another
 * DID's record, or altered).
 *
 * @param {string} did
 * @param {KeptDeviceKey} record
 */
async function openKept(did, record) {
	let seed;
	try {
		seed = new Uint8Array(
			await crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: /** @type {BufferSource} */ (record.sealed.iv),
					additionalData: aadFor(did)
				},
				record.seal,
				/** @type {BufferSource} */ (record.sealed.ct)
			)
		);
	} catch {
		return null;
	}
	try {
		return await agreementKeyFromDeviceSeed(seed, record.classic ?? null);
	} finally {
		seed.fill(0);
	}
}

/** @param {string} did */
const aadFor = (did) =>
	new TextEncoder().encode(`simple-todo/escrow01/device-agreement-seed/v2\n${did}`);

/**
 * Hold a key for this tab only. A key the passkey derives is never written
 * down; see the module comment.
 *
 * @param {string} did
 * @param {import('./key-agreement.js').AgreementKey} key
 */
function holdForTab(did, key) {
	session.set(did, key);
	return key;
}

/** @param {any} value @returns {value is KeptDeviceKey} */
function isKept(value) {
	return (
		value?.format === 2 &&
		value.source === 'device' &&
		value.seal instanceof CryptoKey &&
		value.seal.algorithm?.name === 'AES-GCM' &&
		value.sealed?.iv instanceof Uint8Array &&
		value.sealed.iv.length === IV_BYTES &&
		value.sealed?.ct instanceof Uint8Array &&
		(value.classic === null || isClassicPair(value.classic))
	);
}

/**
 * The record the first version kept: a bare X25519 key pair.
 *
 * @param {any} value
 * @returns {value is { privateKey: CryptoKey, publicKey: Uint8Array, source: 'device' }}
 */
function isKeptClassic(value) {
	return value?.format === undefined && value?.source === 'device' && isClassicPair(value);
}

/** @param {any} value */
function isClassicPair(value) {
	return (
		value?.privateKey instanceof CryptoKey &&
		value.privateKey.algorithm?.name === 'X25519' &&
		value.publicKey instanceof Uint8Array &&
		value.publicKey.length === 32
	);
}

/**
 * One request against the key store. Resolves to the request's result, or to
 * undefined when IndexedDB is missing or refuses (private modes do).
 *
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest} run
 * @param {{ create?: boolean }} [options] create the database if it is missing
 * @returns {Promise<any>}
 */
async function withStore(mode, run, { create = false } = {}) {
	if (typeof indexedDB === 'undefined') return undefined;
	// Only keeping a key may create the database: opening one creates it, and
	// a lookup or a forget would leave it behind, in memory mode on a device
	// that was promised nothing would be kept.
	if (!create && !(await databaseExists())) return undefined;
	/** @type {IDBDatabase | undefined} */
	let database;
	try {
		database = await new Promise((resolve, reject) => {
			const request = indexedDB.open(AGREEMENT_KEY_DATABASE, 1);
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

/** Whether this browser has the key database; true when it cannot tell. */
async function databaseExists() {
	if (typeof indexedDB.databases !== 'function') return true;
	try {
		return (await indexedDB.databases()).some(
			(database) => database.name === AGREEMENT_KEY_DATABASE
		);
	} catch {
		return true;
	}
}

/** @param {unknown} did */
function assertDid(did) {
	if (typeof did !== 'string' || did.length === 0) {
		throw new TypeError('A personal key belongs to one identity.');
	}
}
