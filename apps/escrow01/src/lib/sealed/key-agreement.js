/**
 * The personal key, and handing a list key to one reader (#127, #113).
 *
 * A list key (`K_L`) or task key (`K_T`) is one secret for everyone who may
 * read. Getting it to them is what this does: each copy is sealed to one
 * reader's public key, published in the account directory under the reader's
 * DID (chain/account-directory.js). The owner can do that for a reader who is
 * offline; the reader needs nothing but his own private key.
 *
 * **Hybrid since provider 0.16.0** (Le-Space/orbitdb-identity-provider-webauthn-did#113).
 * A copy is HPKE (RFC 9180) with X-Wing as its KEM — ML-KEM-768 and X25519,
 * so breaking it takes breaking both — from the provider's `./vault/handover`.
 * A copy sealed with X25519 alone, as this chapter did until then, can be
 * opened later by a quantum computer from a copy kept today; a copy sealed
 * this way cannot. The label says what is sealed (HPKE `info`), the copy's
 * slot in the key store is the associated data, so a copy moved to another
 * slot or another reader does not open.
 *
 * **The personal key comes from the passkey.** The X-Wing key is
 * `deriveAgreementKey(prf, 'simple-todo/escrow01/list-key-agreement/v2')`:
 * HPKE's `DeriveKeyPair` over HKDF of the passkey's PRF output, under an info
 * string of its own, so it is independent of the OrbitDB signing key and of
 * the read key's seal. The same passkey yields the same key on every device,
 * and nothing secret has to be stored for it. Without PRF the key comes from
 * 32 random bytes kept in the browser (./own-agreement-key.js). Its private
 * half is in JavaScript memory while it is used: X-Wing runs in JavaScript.
 *
 * **Copies sealed before (`v: 1`) still open.** A reader keeps the X25519 key
 * of the first version beside the new one (`classic`): from the PRF output
 * under `.../list-key-agreement/v1`, or the device key this browser kept. It
 * only opens; nothing new is sealed with it (user decision, 16.12.2026: not a
 * single new X25519 hand-over). A reader who has published no X-Wing key yet
 * gets no copy until he has.
 *
 * A handed-over key stays handed over. Removing a reader therefore means a new
 * epoch (./key-ring.js), wrapped again for everyone who stays.
 */
import { deriveSubkey } from '@le-space/orbitdb-identity-provider-webauthn-did/vault';
import {
	AGREEMENT_PUBLIC_KEY_BYTES,
	HANDOVER_KEM,
	HANDOVER_VERSION,
	deriveAgreementKey,
	openSealed,
	sealFor
} from '@le-space/orbitdb-identity-provider-webauthn-did/vault/handover';
import { base64OrNull, fromBase64, toBase64, utf8 } from './bytes.js';

/**
 * The X-Wing key's info. Changing it changes everyone's key: every copy sealed
 * for the old one is lost.
 */
export const HYBRID_AGREEMENT_INFO = 'simple-todo/escrow01/list-key-agreement/v2';

/**
 * The X25519 key's info, from the first version. Only to open copies sealed
 * then; never sealed to again.
 */
export const LIST_KEY_AGREEMENT_INFO = 'simple-todo/escrow01/list-key-agreement/v1';

/** What an X-Wing copy of a key is for. Changing it makes every copy unreadable. */
const WRAP_LABEL = 'simple-todo/escrow01/key-wrap/v2';
/** The same for every text sealed with `sealTextFor`. */
const TEXT_LABEL = 'simple-todo/escrow01/sealed-text/v2';

/** The first version's infos, for opening only. */
const CLASSIC_WRAP_INFO = 'simple-todo/escrow01/key-wrap/v1';
const CLASSIC_TEXT_INFO = 'simple-todo/escrow01/sealed-text/v1';

const X25519 = { name: 'X25519' };
const CLASSIC_PUBLIC_KEY_BYTES = 32;
const SEED_BYTES = 32;
const NONCE_BYTES = 12;
const WRAPPED_KEY_BYTES = 32;
const TAG_BYTES = 16;

/**
 * An X25519 private key in PKCS#8 (RFC 8410) is this fixed prefix and the 32
 * key bytes, so a seed imports without any curve arithmetic of our own.
 */
const PKCS8_PREFIX = Uint8Array.from([
	0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
]);

/**
 * Where the private half came from: the passkey's PRF output, or random bytes
 * kept in this browser.
 *
 * @typedef {'prf' | 'device'} AgreementKeySource
 */

/**
 * The first version's X25519 key, for opening its copies.
 *
 * @typedef {object} ClassicKey
 * @property {CryptoKey} privateKey X25519, not extractable
 * @property {Uint8Array} publicKey 32 bytes
 */

/**
 * @typedef {object} AgreementKey
 * @property {CryptoKey} privateKey X-Wing, from `./vault/handover`; its seed
 *   is in JavaScript memory
 * @property {Uint8Array} publicKey 1216 bytes, what the directory publishes
 * @property {AgreementKeySource} source
 * @property {ClassicKey | null} classic opens copies sealed before #113; null
 *   where there never was one (a device key made since)
 */

/**
 * Bytes sealed for one reader, as `./vault/handover` writes them.
 *
 * @typedef {{ v: 2, kem: 'x-wing', enc: string, ct: string }} HybridSealed
 */

/**
 * Bytes sealed for one reader by the first version: `ct` is the AES-GCM
 * ciphertext and tag.
 *
 * @typedef {object} ClassicSealed
 * @property {1} v
 * @property {string} epk base64, the sender's one-off public key
 * @property {string} nonce base64, 12 bytes
 * @property {string} ct base64
 */

/** @typedef {HybridSealed | ClassicSealed} SealedForReader */

/**
 * One copy of a key, sealed for one reader.
 *
 * @typedef {SealedForReader} WrappedKey
 */

/**
 * The personal key for a PRF output: the X-Wing key, and the first version's
 * X25519 key beside it. No passkey prompt: the caller hands in an output it
 * already read.
 *
 * @param {Uint8Array} prfOutput at least 32 bytes
 * @returns {Promise<AgreementKey>}
 */
export async function agreementKeyFromPrf(prfOutput) {
	const hybrid = await deriveAgreementKey(prfOutput, HYBRID_AGREEMENT_INFO);
	const seed = await deriveSubkey(prfOutput, LIST_KEY_AGREEMENT_INFO);
	try {
		return { ...hybrid, source: 'prf', classic: await classicKeyFromSeed(seed) };
	} finally {
		seed.fill(0);
	}
}

/**
 * The personal key for 32 random bytes this browser keeps (no PRF).
 *
 * @param {Uint8Array} seed
 * @param {ClassicKey | null} classic the device's X25519 key from before #113,
 *   if it had one
 * @returns {Promise<AgreementKey>}
 */
export async function agreementKeyFromDeviceSeed(seed, classic) {
	if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) {
		throw new TypeError(`A device seed is ${SEED_BYTES} bytes.`);
	}
	const hybrid = await deriveAgreementKey(seed, HYBRID_AGREEMENT_INFO);
	return { ...hybrid, source: 'device', classic };
}

/**
 * The first version's X25519 key pair for 32 seed bytes.
 *
 * @param {Uint8Array} seed
 * @returns {Promise<ClassicKey>}
 */
export async function classicKeyFromSeed(seed) {
	if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) {
		throw new TypeError(`An X25519 seed is ${SEED_BYTES} bytes.`);
	}
	const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + SEED_BYTES);
	pkcs8.set(PKCS8_PREFIX, 0);
	pkcs8.set(seed, PKCS8_PREFIX.length);
	try {
		// Once extractable, only to read the public half out of the JWK; the key
		// this returns is a second import that cannot be exported.
		const readable = await crypto.subtle.importKey(
			'pkcs8',
			/** @type {BufferSource} */ (pkcs8),
			X25519,
			true,
			['deriveBits']
		);
		const { x } = await crypto.subtle.exportKey('jwk', readable);
		const publicKey = fromBase64Url(/** @type {string} */ (x));
		const privateKey = await crypto.subtle.importKey(
			'pkcs8',
			/** @type {BufferSource} */ (pkcs8),
			X25519,
			false,
			['deriveBits']
		);
		return { privateKey, publicKey };
	} finally {
		pkcs8.fill(0);
	}
}

/**
 * Seal a key for one reader.
 *
 * @param {Uint8Array} key the 32 key bytes (`K_L` or `K_T`)
 * @param {Uint8Array} recipientPublicKey 1216 bytes, from the reader's directory entry
 * @param {{ slot: string }} where the slot the copy is stored under (./key-store.js)
 * @returns {Promise<HybridSealed>}
 */
export async function wrapKey(key, recipientPublicKey, { slot }) {
	if (!(key instanceof Uint8Array) || key.length !== WRAPPED_KEY_BYTES) {
		throw new TypeError(`Only a ${WRAPPED_KEY_BYTES}-byte key is wrapped.`);
	}
	assertSlot(slot);
	return /** @type {Promise<HybridSealed>} */ (
		sealFor(key, recipientPublicKey, { label: WRAP_LABEL, slot })
	);
}

/**
 * Open a copy sealed for this reader: an X-Wing copy, or one the first version
 * sealed with X25519.
 *
 * Throws when it was sealed for somebody else, for another slot, or altered:
 * the cipher gives the same answer to all three, and all three must stay a
 * throw. A caller handed back nothing instead might seal with a key of its own
 * making, and write entries nobody else can read.
 *
 * @param {unknown} copy a value read from the key store
 * @param {AgreementKey} own
 * @param {{ slot: string }} where
 * @returns {Promise<Uint8Array>} the 32 key bytes
 */
export async function unwrapKey(copy, own, { slot }) {
	if (!isWrappedKey(copy)) throw new TypeError('Not a wrapped key.');
	const key = await openBytesWith(copy, own, { label: WRAP_LABEL, info: CLASSIC_WRAP_INFO }, slot);
	if (key.length !== WRAPPED_KEY_BYTES) {
		throw new TypeError('A wrapped key opened to the wrong size.');
	}
	return key;
}

/**
 * Seal a short text for one reader — in this chapter for oneself: a list's
 * name in one's own list registry, which the relay pins and can read.
 *
 * The same construction as `wrapKey`, under a label of its own, so a sealed
 * text never opens as a key. No shared key to create first: each text stands
 * alone, so two devices of one passkey sealing at the same moment cannot
 * overwrite each other's key and lock the other's texts away.
 *
 * @param {string} text
 * @param {Uint8Array} recipientPublicKey
 * @param {{ slot: string }} where what the text belongs to, e.g. the list's address
 * @returns {Promise<HybridSealed>}
 */
export async function sealTextFor(text, recipientPublicKey, { slot }) {
	if (typeof text !== 'string' || text.length === 0) {
		throw new TypeError('sealTextFor seals a non-empty string.');
	}
	assertSlot(slot);
	return /** @type {Promise<HybridSealed>} */ (
		sealFor(utf8(text), recipientPublicKey, { label: TEXT_LABEL, slot })
	);
}

/**
 * Open a text sealed for this reader, in either version. Throws like
 * `unwrapKey`.
 *
 * @param {unknown} sealed
 * @param {AgreementKey} own
 * @param {{ slot: string }} where
 * @returns {Promise<string>}
 */
export async function openTextSealedFor(sealed, own, { slot }) {
	if (!isSealedForReader(sealed)) throw new TypeError('Not a sealed text.');
	return new TextDecoder().decode(
		await openBytesWith(sealed, own, { label: TEXT_LABEL, info: CLASSIC_TEXT_INFO }, slot)
	);
}

/**
 * Which version sealed a value: 2 for X-Wing, 1 for the first version's
 * X25519, null for anything that is neither.
 *
 * @param {unknown} value
 * @returns {1 | 2 | null}
 */
export function sealedVersion(value) {
	if (isHybridSealed(value)) return 2;
	if (isClassicSealed(value)) return 1;
	return null;
}

/**
 * @param {unknown} value
 * @returns {value is SealedForReader}
 */
export function isSealedForReader(value) {
	return sealedVersion(value) !== null;
}

/**
 * The shape of a copy of a key; whether it opens, only opening tells.
 *
 * @param {unknown} value
 * @returns {value is WrappedKey}
 */
export function isWrappedKey(value) {
	if (isHybridSealed(value)) return true;
	if (!isClassicSealed(value)) return false;
	const ct = base64OrNull(/** @type {ClassicSealed} */ (value).ct);
	return ct?.length === WRAPPED_KEY_BYTES + TAG_BYTES;
}

/**
 * A public key as the directory publishes it, or null.
 *
 * @param {unknown} value base64 of 1216 bytes
 * @returns {Uint8Array | null}
 */
export function publicKeyFromText(value) {
	const bytes = base64OrNull(value);
	return bytes?.length === AGREEMENT_PUBLIC_KEY_BYTES ? bytes : null;
}

/** @param {Uint8Array} publicKey */
export const publicKeyToText = (publicKey) => toBase64(publicKey);

/**
 * The provider's envelope, by its shape. The provider checks it in full when
 * it opens.
 *
 * @param {unknown} value
 * @returns {value is HybridSealed}
 */
function isHybridSealed(value) {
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
 * @returns {value is ClassicSealed}
 */
function isClassicSealed(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const candidate = /** @type {Record<string, unknown>} */ (value);
	if (candidate.v !== 1) return false;
	const epk = base64OrNull(candidate.epk);
	const nonce = base64OrNull(candidate.nonce);
	const ct = base64OrNull(candidate.ct);
	return (
		epk?.length === CLASSIC_PUBLIC_KEY_BYTES &&
		nonce?.length === NONCE_BYTES &&
		ct !== null &&
		ct.length >= TAG_BYTES
	);
}

/**
 * Open either version.
 *
 * @param {SealedForReader} sealed already checked for its shape
 * @param {AgreementKey} own
 * @param {{ label: string, info: string }} purpose the v2 label and the v1 info
 * @param {string} slot
 * @returns {Promise<Uint8Array>}
 */
async function openBytesWith(sealed, own, { label, info }, slot) {
	assertSlot(slot);
	if (isHybridSealed(sealed)) return openSealed(sealed, own.privateKey, { label, slot });
	if (!own.classic) throw new TypeError('This key never had a first-version half.');
	return openClassic(/** @type {ClassicSealed} */ (sealed), own.classic, info, slot);
}

/**
 * The first version's construction: ephemeral X25519 to the recipient, HKDF
 * over the agreement with both public keys in its info, AES-GCM with the label
 * and slot as associated data. Opening only.
 *
 * @param {ClassicSealed} sealed
 * @param {ClassicKey} own
 * @param {string} label
 * @param {string} slot
 * @returns {Promise<Uint8Array>}
 */
async function openClassic(sealed, own, label, slot) {
	const epk = /** @type {Uint8Array} */ (base64OrNull(sealed.epk));
	const nonce = /** @type {Uint8Array} */ (base64OrNull(sealed.nonce));
	const ct = /** @type {Uint8Array} */ (base64OrNull(sealed.ct));
	const sender = await crypto.subtle.importKey(
		'raw',
		/** @type {BufferSource} */ (epk),
		X25519,
		true,
		[]
	);
	// Throws for a low-order public key, whose agreement is all zeros.
	const secret = await crypto.subtle.deriveBits(
		{ name: 'X25519', public: sender },
		own.privateKey,
		256
	);
	const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
	const prefix = utf8(label);
	const info = new Uint8Array(prefix.length + epk.length + own.publicKey.length);
	info.set(prefix, 0);
	info.set(epk, prefix.length);
	info.set(own.publicKey, prefix.length + epk.length);
	const key = await crypto.subtle.deriveKey(
		{ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info },
		material,
		{ name: 'AES-GCM', length: 256 },
		false,
		['decrypt']
	);
	return new Uint8Array(
		await crypto.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: /** @type {BufferSource} */ (nonce),
				additionalData: /** @type {BufferSource} */ (utf8(`${label}\n${slot}`))
			},
			key,
			/** @type {BufferSource} */ (ct)
		)
	);
}

/** @param {unknown} slot */
function assertSlot(slot) {
	if (typeof slot !== 'string' || slot.length === 0) {
		throw new TypeError('A wrapped key needs the slot it is stored under.');
	}
}

/** @param {string} text */
function fromBase64Url(text) {
	const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
	return fromBase64(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='));
}
