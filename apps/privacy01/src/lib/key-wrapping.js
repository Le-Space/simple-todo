// Handing a database key to somebody without ever putting it in the open.
//
// Ported from Le-Space/yogasuci `src/lib/db/wrapping.js`
// (Le-Space/yogasuci#95), including the reasoning below, which is the part
// that is easy to get wrong quietly.
//
// A database key is one symmetric secret shared by everyone who may read
// (./db-encryption.js). Getting it to them is what needs care: it cannot
// travel in the clear, and it has to be possible to address a reader who is
// not here — an owner grants a DID, and the device behind it may be offline
// for a week.
//
// So each copy is sealed to one recipient's published key (./device-keys.js),
// and the recipient needs nothing but its own private key to open it.
//
// **Hybrid since provider 0.16.0** (Le-Space/orbitdb-identity-provider-webauthn-did#113).
// A copy is HPKE (RFC 9180) with X-Wing as its KEM — ML-KEM-768 and X25519,
// so breaking it takes breaking both — from the provider's `./vault/handover`.
// A copy sealed with X25519 alone, as this chapter did until then, can be
// opened later by a quantum computer from a copy somebody kept today; a copy
// sealed this way cannot. HPKE's `info` names what is sealed (`WRAP_LABEL`),
// and the copy's place in the store is the associated data, so a copy moved to
// another list, reader or epoch does not open. HPKE makes a fresh ephemeral
// key per copy, as the first version did by hand.
//
// **Copies sealed before (`classic`) still open, and nothing seals one any
// more** (user decision, 18.12.2026). The first version: X25519 with an
// ephemeral key on the sending side, HKDF over the shared secret under
// `privacy01/database-key-wrap/2`, AES-GCM over the database key, the
// ephemeral public half beside the ciphertext. The append-only store keeps
// those copies, so `openClassic` stays — to open them with the X25519 keys a
// reader still derives (./device-keys.js).
//
// What this cannot do is take a key back. A key handed over stays handed over —
// removing a reader therefore means a new database key, wrapped again for the
// rest (`rotateKey` in ./shared-keys.js, on every revoke, #120), and everything
// written under the old one stays readable to whoever kept it. That is what a
// shared secret is, and the chapter text has to say so rather than a button
// implying otherwise.

import {
	HANDOVER_KEM,
	HANDOVER_VERSION,
	openSealed,
	sealFor
} from '@le-space/orbitdb-identity-provider-webauthn-did/vault/handover';

/**
 * What an X-Wing copy is for. Part of the data format: changing it makes
 * every copy unreadable. Chapter-specific on purpose, so a copy from another
 * chapter never opens here.
 */
const WRAP_LABEL = 'simple-todo/privacy01/key-wrap/v2';

/** The first version's HKDF info. Opening only. */
const CLASSIC_WRAP_INFO = 'privacy01/database-key-wrap/2';

const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const ALGORITHM = { name: 'X25519' };

/**
 * A copy sealed by `wrapKey`, as `./vault/handover` writes it. Nothing in it
 * is secret.
 *
 * @typedef {{ v: 2, kem: 'x-wing', enc: string, ct: string }} HybridCopy
 */

/**
 * A copy the first version sealed with X25519.
 *
 * @typedef {object} ClassicCopy
 * @property {string} wrapped base64: nonce ‖ ciphertext
 * @property {string} ephemeral base64 JWK of the one-off public key it was sealed with
 */

/**
 * Seal a database key for one recipient.
 *
 * @param {Uint8Array} databaseKey 32 bytes
 * @param {Uint8Array} recipientPublicKey the recipient's X-Wing key, 1216 bytes
 * @param {{ slot: string }} where the place in the store this copy goes to
 * @returns {Promise<HybridCopy>}
 */
export async function wrapKey(databaseKey, recipientPublicKey, { slot }) {
	if (!(databaseKey instanceof Uint8Array) || databaseKey.length !== KEY_BYTES) {
		throw new TypeError(`Only a ${KEY_BYTES}-byte key is wrapped.`);
	}
	assertSlot(slot);
	return /** @type {Promise<HybridCopy>} */ (
		sealFor(databaseKey, recipientPublicKey, { label: WRAP_LABEL, slot })
	);
}

/**
 * Open an X-Wing copy that was sealed for this identity.
 *
 * Throws when it was sealed for somebody else, for another place, or altered —
 * all the same answer from the cipher, and all must stay a throw. A caller
 * handed nothing back instead would open a database with a key of its own
 * making and write entries nobody else can read.
 *
 * @param {HybridCopy} copy
 * @param {CryptoKey} ownPrivateKey this identity's X-Wing key (./device-keys.js)
 * @param {{ slot: string }} where the place in the store the copy was read from
 * @returns {Promise<Uint8Array>}
 */
export async function unwrapKey(copy, ownPrivateKey, { slot }) {
	if (!isHybridCopy(copy)) throw new TypeError('Not a wrapped key.');
	assertSlot(slot);
	const key = await openSealed(
		{ v: copy.v, kem: copy.kem, enc: copy.enc, ct: copy.ct },
		ownPrivateKey,
		{ label: WRAP_LABEL, slot }
	);
	if (key.length !== KEY_BYTES) throw new TypeError('A wrapped key opened to the wrong size.');
	return key;
}

/**
 * Open a copy the first version sealed with X25519. Throws like `unwrapKey`.
 *
 * @param {ClassicCopy} copy
 * @param {CryptoKey} ownPrivateKey an X25519 key this identity derives or kept
 * @returns {Promise<Uint8Array>}
 */
export async function openClassic({ wrapped, ephemeral }, ownPrivateKey) {
	const sender = await crypto.subtle.importKey(
		'jwk',
		fromBase64Json(ephemeral),
		ALGORITHM,
		true,
		[]
	);
	const key = await classicKey(ownPrivateKey, sender);
	const bytes = fromBase64(wrapped);

	if (bytes.length <= NONCE_BYTES) throw new Error('Not a wrapped key.');

	return new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: /** @type {BufferSource} */ (bytes.subarray(0, NONCE_BYTES)) },
			key,
			/** @type {BufferSource} */ (bytes.subarray(NONCE_BYTES))
		)
	);
}

/**
 * Which version sealed a copy: 2 for X-Wing, 1 for the first version's X25519,
 * null for anything that is neither. By shape only; whether it opens, only
 * opening tells.
 *
 * @param {unknown} value
 * @returns {1 | 2 | null}
 */
export function sealedVersion(value) {
	if (isHybridCopy(value)) return 2;
	if (isClassicCopy(value)) return 1;
	return null;
}

/**
 * @param {unknown} value
 * @returns {value is HybridCopy}
 */
function isHybridCopy(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const candidate = /** @type {Record<string, unknown>} */ (value);
	return (
		candidate.v === HANDOVER_VERSION &&
		candidate.kem === HANDOVER_KEM &&
		typeof candidate.enc === 'string' &&
		typeof candidate.ct === 'string'
	);
}

/**
 * @param {unknown} value
 * @returns {value is ClassicCopy}
 */
function isClassicCopy(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const candidate = /** @type {Record<string, unknown>} */ (value);
	return (
		candidate.v === undefined &&
		typeof candidate.wrapped === 'string' &&
		typeof candidate.ephemeral === 'string'
	);
}

/**
 * The AES key both sides reach from one X25519 agreement, as the first version
 * derived it.
 *
 * @param {CryptoKey} privateKey
 * @param {CryptoKey} publicKey
 */
async function classicKey(privateKey, publicKey) {
	const secret = await crypto.subtle.deriveBits(
		{ name: 'X25519', public: publicKey },
		privateKey,
		256
	);
	const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);

	return crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(0),
			info: new TextEncoder().encode(CLASSIC_WRAP_INFO)
		},
		material,
		{ name: 'AES-GCM', length: 256 },
		false,
		['decrypt']
	);
}

/** @param {unknown} slot */
function assertSlot(slot) {
	if (typeof slot !== 'string' || slot.length === 0) {
		throw new TypeError('A wrapped key needs the place it is stored under.');
	}
}

/** @param {string} value */
function fromBase64(value) {
	return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

/** @param {string} value */
function fromBase64Json(value) {
	return JSON.parse(atob(value));
}
