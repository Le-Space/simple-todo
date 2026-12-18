// The wrapped copies: each key of a list, sealed once per reader who may have it.
//
// Phase 2 of #277. `key-directory.js` says where to find a reader's public
// key; `key-wrapping.js` seals to it; this is where the results are kept so
// the reader can come and get one.
//
// **Not inside the list they unlock.** That is the obvious place and it cannot
// work: the list is sealed under the very key the copy carries, so a reader
// without it could not read the copy either. A separate, unsealed store is
// what breaks the circle.
//
// One store for all lists, keyed by list address, recipient and epoch, rather
// than one store per list: a reader opening a list they were granted has to
// find their copy knowing only the address, and a store per list would mean
// deriving and opening a second database before the first.
//
// **Publicly writable, so a copy counts only if an admin of the list wrote
// it** (#120). This used to say that a forged copy is simply one that does not
// open, and that is true of a copy somebody *altered*. It is not true of a copy
// somebody *made*: Bob's public key is in the directory for anyone to read, so
// Eve can seal a key of her own choosing to it and file it under Bob's entry
// for Alice's list. It opens. Taken as the newest copy, it would make Bob unable
// to read anything Alice wrote — and seal everything Bob writes under a key Eve
// holds. So every candidate is checked for who wrote it, the way the directory
// checks its own entries, and only the list's admins are believed: the identity
// that signed the entry has to be in `capabilities().admin` of that list's
// access controller. OrbitDB carries that identity on the log entry, verified,
// and writing as Alice needs Alice's signing key.
//
// **Only X-Wing copies are written since provider #113** (./key-wrapping.js),
// and three things follow from that, all decided by the user on 18.12.2026:
//
// - **A reader who has published no X-Wing key gets no copy** — not an X25519
//   one in its place. An admin who opens the list hands him what he is missing
//   once he has one (`missingCopies`, `giveMissingKeys` in ./db-actions.js).
// - **Each list moves to the hybrid once, by a new epoch.** Its current key
//   went out by X25519, so whatever is sealed under it can be opened later by
//   a quantum computer from a copy kept today. An admin who opens the list
//   starts a new epoch when an admin's X25519 copy sits at or above the current
//   epoch (`classicAtOrAbove`); after that, opening it changes nothing.
// - **No way back, as in escrow01.** Once a reader holds an X-Wing copy of
//   some epoch, an X25519 copy of that epoch or any later one is refused
//   (`keysForRecipient`). A current client never seals one, so it comes from a
//   stale tab or somebody hostile, and taking it would seal new entries under
//   a key that went out by X25519. Earlier epochs keep their X25519 copies.
//   privacy01 also hands *old* epochs over by X-Wing (a key a reader was
//   missing, an owner's own missing copy), which would put that line below
//   epochs the reader holds only by X25519 and lock him out of them. So
//   whoever hands over an old epoch hands over every later one he holds only
//   by X25519 along with it (`withLaterClassic`): more X-Wing copies, never
//   fewer keys. The old X25519 copies stay in the log.

import { createLogStorages } from '@simple-todo/todo/storage-mode.js';
import { IPFSAccessController } from '@orbitdb/core';

import { openClassic, sealedVersion, unwrapKey, wrapKey } from './key-wrapping.js';
import { publicKeyFromText } from './device-keys.js';
import { lookupKey } from './key-directory.js';
import { epochKey } from './keyring.js';
import { newKey } from './db-encryption.js';

export const SHARED_KEYS_NAME = 'privacy01-shared-keys';

/** @param {string} listAddress @param {string} did */
const copyPrefix = (listAddress, did) => `${listAddress}|${did}|`;

/**
 * Where one reader's copy of one epoch's key is filed. It is also the
 * associated data an X-Wing copy is sealed with, so a copy moved anywhere else
 * does not open.
 *
 * @param {string} listAddress @param {string} did @param {number} epoch
 */
export const copyKey = (listAddress, did, epoch) => `${copyPrefix(listAddress, did)}${epoch}`;

/**
 * One copy in the store that an admin of the list wrote.
 *
 * @typedef {object} AdminCopy
 * @property {string} slot where it is filed
 * @property {string} did whom it is for
 * @property {number} epoch
 * @property {string} keyId
 * @property {1 | 2} version 2 for X-Wing, 1 for the first version's X25519
 * @property {any} value the copy, as stored
 */

/**
 * Open the store the wrapped copies live in.
 *
 * @param {any} orbitdb
 * @returns {Promise<any>}
 */
export async function openSharedKeys(orbitdb) {
	return orbitdb.open(SHARED_KEYS_NAME, {
		type: 'keyvalue',
		create: true,
		sync: true,
		AccessController: IPFSAccessController({ write: ['*'] }),
		// Memory-only when that is what was chosen; this database is no more
		// exempt than the lists it serves.
		...(await createLogStorages())
	});
}

/**
 * Whose copies of a list's key count: its admins.
 *
 * For the lists this chapter seals — an `OrbitDBAccessController` — that is
 * the creator, fixed in the controller's own manifest and known as soon as
 * the list is open, plus anyone the creator later made an admin. A list on an
 * `IPFSAccessController` has no admins; its fixed writers are the nearest
 * thing. `'*'` is never an admin: "anyone" vouching for a key is the attack.
 *
 * @param {any} access the list's access controller
 * @returns {Promise<Set<string>>}
 */
export async function adminsOf(access) {
	/** @type {Iterable<string>} */
	let admins = [];
	if (typeof access?.capabilities === 'function') {
		admins = (await access.capabilities())?.admin ?? [];
	} else if (Array.isArray(access?.write)) {
		admins = access.write;
	}
	return new Set([...admins].filter((id) => typeof id === 'string' && id !== '*'));
}

/**
 * Seal a list's keys for one reader and publish the copies.
 *
 * Returns what happened rather than throwing on the ordinary case: a DID that
 * has been granted write access but has never opened this chapter — or not
 * since the switch to X-Wing — has no published key, and the person who
 * granted it needs to be told that in words rather than shown a failure. #277
 * asks for exactly that — "a DID with no published encryption key is named
 * rather than silently skipped".
 *
 * `recipientPublicKey` skips the directory, for the one recipient whose key is
 * already at hand: an admin sealing a copy for herself.
 *
 * @param {any} orbitdb
 * @param {{ directory: any, store: any }} databases
 * @param {{ listAddress: string, recipientDid: string, keys: import('./keyring.js').EpochKey[], recipientPublicKey?: string }} what
 * @returns {Promise<{ shared: boolean, reason?: 'no-published-key' }>}
 */
export async function shareKeyWith(orbitdb, { directory, store }, what) {
	const { listAddress, recipientDid, keys } = what;
	const published = what.recipientPublicKey ?? (await lookupKey(orbitdb, directory, recipientDid));
	const recipient = publicKeyFromText(published);
	if (!recipient) return { shared: false, reason: 'no-published-key' };

	for (const { epoch, keyId, key } of keys) {
		const slot = copyKey(listAddress, recipientDid, epoch);
		const copy = await wrapKey(key, recipient, { slot });
		await store.put(slot, { epoch, keyId, ...copy });
	}

	return { shared: true };
}

/**
 * Every copy of a list's keys that an admin of the list wrote, for anybody.
 *
 * Walks the log rather than asking the index: the index keeps the last value
 * under each key and cannot say who wrote it, and "who wrote it" is the only
 * question that makes a copy trustworthy. A copy from anybody else is left out
 * before it is even looked at — opening proves only that it was sealed to its
 * reader, which anybody can do.
 *
 * @param {any} store
 * @param {{ listAddress: string, admins: Set<string>, identities: any, did?: string }} which
 *   `did` keeps only the copies for that reader
 * @returns {Promise<AdminCopy[]>}
 */
export async function adminCopies(store, { listAddress, admins, identities, did }) {
	if (!admins?.size) return [];

	const prefix = did ? copyPrefix(listAddress, did) : `${listAddress}|`;
	const entries = (await store?.log?.values?.()) ?? [];
	/** @type {Map<string, boolean>} */
	const byAdmin = new Map();
	/** @type {AdminCopy[]} */
	const copies = [];

	for (const entry of entries) {
		const payload = entry?.payload;
		const value = payload?.value;
		const slot = payload?.key;
		if (typeof slot !== 'string' || !slot.startsWith(prefix) || !value) continue;
		const parsed = parseSlot(listAddress, slot);
		if (!parsed || parsed.epoch !== value.epoch || typeof value.keyId !== 'string') continue;
		const version = sealedVersion(value);
		if (version === null) continue;
		if (!(await writtenByAdmin(entry.identity))) continue;
		copies.push({ slot, did: parsed.did, epoch: parsed.epoch, keyId: value.keyId, version, value });
	}
	return copies;

	/** @param {string} identityHash */
	async function writtenByAdmin(identityHash) {
		if (typeof identityHash !== 'string') return false;
		const known = byAdmin.get(identityHash);
		if (known !== undefined) return known;

		let isAdmin = false;
		try {
			const identity = await identities?.getIdentity?.(identityHash);
			isAdmin = typeof identity?.id === 'string' && admins.has(identity.id);
		} catch {
			// Not resolvable now. Not believed, and asked again next time.
			return false;
		}
		byAdmin.set(identityHash, isAdmin);
		return isAdmin;
	}
}

/**
 * The keys of a list an admin sealed for this reader, every epoch of them.
 *
 * X-Wing copies open with the reader's current key; X25519 copies from before
 * the switch with the first version's pair (`classic`), and failing that with
 * the pairs from the signing key (`earlier`, ./device-keys.js).
 * `onlyUnderEarlier` names the keys that only a copy for an earlier pair
 * opened, so an owner can seal them to her current key; `underHybrid` the
 * keys an X-Wing copy opened.
 *
 * **No way back.** An X25519 copy at or above the first epoch this reader
 * holds an X-Wing copy of is refused (`refused`), and not opened.
 *
 * @param {any} store
 * @param {{
 *   listAddress: string,
 *   did: string,
 *   privateKey: CryptoKey,
 *   classicPrivateKeys?: CryptoKey[],
 *   earlierPrivateKeys?: CryptoKey[],
 *   admins: Set<string>,
 *   identities: any
 * }} who
 * @returns {Promise<{ keys: import('./keyring.js').EpochKey[], onlyUnderEarlier: Set<string>, underHybrid: Set<string>, refused: string[] }>}
 */
export async function keysForRecipient(
	store,
	{
		listAddress,
		did,
		privateKey,
		classicPrivateKeys = [],
		earlierPrivateKeys = [],
		admins,
		identities
	}
) {
	const copies = await adminCopies(store, { listAddress, admins, identities, did });
	const floor = downgradeFloor(copies);

	/** @type {Map<string, import('./keyring.js').EpochKey>} */
	const found = new Map();
	/** Keys opened under the current key or the first version's pair. @type {Set<string>} */
	const settled = new Set();
	/** Keys an X-Wing copy opened. @type {Set<string>} */
	const underHybrid = new Set();
	/** @type {string[]} */
	const refused = [];

	// X-Wing copies first: a key one of them opens needs no X25519 copy.
	const ordered = [
		...copies.filter((c) => c.version === 2),
		...copies.filter((c) => c.version === 1)
	];
	for (const copy of ordered) {
		if (settled.has(copy.keyId)) continue;

		if (copy.version === 2) {
			const key = await opened(copy, (value) => unwrapKey(value, privateKey, { slot: copy.slot }));
			if (key) {
				found.set(key.keyId, key);
				settled.add(key.keyId);
				underHybrid.add(key.keyId);
			}
			continue;
		}

		if (floor !== null && copy.epoch >= floor) {
			refused.push(copy.slot);
			continue;
		}
		const classic = await openedWithAny(copy, classicPrivateKeys);
		if (classic) {
			found.set(classic.keyId, classic);
			settled.add(classic.keyId);
			continue;
		}
		if (found.has(copy.keyId)) continue;
		const earlier = await openedWithAny(copy, earlierPrivateKeys);
		if (earlier) found.set(earlier.keyId, earlier);
	}

	return {
		keys: [...found.values()],
		onlyUnderEarlier: new Set([...found.keys()].filter((keyId) => !settled.has(keyId))),
		underHybrid,
		refused
	};
}

/**
 * The epoch from which this reader takes no X25519 copy: the first it holds an
 * X-Wing copy of, or null while it holds none (user decision, 18.12.2026: as in
 * escrow01).
 *
 * @param {AdminCopy[]} copies one reader's
 * @returns {number | null}
 */
function downgradeFloor(copies) {
	let floor = null;
	for (const { version, epoch } of copies) {
		if (version === 2 && (floor === null || epoch < floor)) floor = epoch;
	}
	return floor;
}

/**
 * @param {AdminCopy} copy
 * @param {CryptoKey[]} privateKeys X25519
 */
async function openedWithAny(copy, privateKeys) {
	for (const privateKey of privateKeys) {
		const key = await opened(copy, (value) => openClassic(value, privateKey));
		if (key) return key;
	}
	return null;
}

/**
 * The key inside one copy, when it opens and is what its admin said it is.
 *
 * @param {AdminCopy} copy
 * @param {(value: any) => Promise<Uint8Array>} open
 * @returns {Promise<import('./keyring.js').EpochKey | null>}
 */
async function opened(copy, open) {
	try {
		const key = await epochKey(await open(copy.value), copy.epoch);
		// The id is part of what the admin signed, and it has to be the id of
		// what was inside — otherwise entries tagged with it would be looked up
		// under a key that does not open them.
		return key.keyId === copy.keyId ? key : null;
	} catch {
		// Sealed for somebody else, or altered. Both look the same from here,
		// and both mean: not this one.
		return null;
	}
}

/**
 * Whether an admin's X25519 copy of this list sits at or above `epoch` — the
 * list's current key, or one beside it, went out by X25519 (provider #113).
 *
 * At or above, not only of the current key: a stale tab that rotates cannot
 * read the X-Wing key, so it numbers its key after the last one it can read —
 * often the current epoch, sometimes above it — and an admin's keyring refuses
 * that key (`keysForRecipient`). The next epoch then also undoes the stale
 * tab's removal of a reader, which the refused key would have carried.
 *
 * @param {AdminCopy[]} copies every reader's, from `adminCopies`
 * @param {number} epoch
 */
export function classicAtOrAbove(copies, epoch) {
	return copies.some((copy) => copy.version === 1 && copy.epoch >= epoch);
}

/**
 * The keys an admin should still seal for `did`: those it holds and no admin
 * has written any copy of for that reader yet. A key that went to him by
 * X25519 before the switch counts as handed over, and stays as it is —
 * unless an older key is missing (`withLaterClassic`).
 *
 * @param {AdminCopy[]} copies every reader's, from `adminCopies`
 * @param {string} did
 * @param {import('./keyring.js').EpochKey[]} keys what this admin holds
 */
export function missingCopies(copies, did, keys) {
	const his = copies.filter((copy) => copy.did === did);
	const handed = new Set(his.map((copy) => copy.keyId));
	const byHybrid = new Set(his.filter((copy) => copy.version === 2).map((copy) => copy.keyId));
	return withLaterClassic(
		keys.filter((key) => !handed.has(key.keyId)),
		keys,
		byHybrid
	);
}

/**
 * `missing`, and every key at or above its lowest epoch that the reader holds
 * by no X-Wing copy. Sealing an old epoch by X-Wing alone would put the line
 * below which X25519 copies count (`keysForRecipient`) under keys he holds
 * only by X25519, and lock him out of them; sealed together, he loses none.
 *
 * @param {import('./keyring.js').EpochKey[]} missing
 * @param {import('./keyring.js').EpochKey[]} keys every key there is to hand over
 * @param {Set<string>} byHybrid the keys he already holds by an X-Wing copy
 * @returns {import('./keyring.js').EpochKey[]}
 */
export function withLaterClassic(missing, keys, byHybrid) {
	if (missing.length === 0) return [];
	const lowest = Math.min(...missing.map((key) => key.epoch));
	const out = new Map(missing.map((key) => [key.keyId, key]));
	for (const key of keys) {
		if (key.epoch >= lowest && !byHybrid.has(key.keyId)) out.set(key.keyId, key);
	}
	return [...out.values()];
}

/**
 * @param {string} listAddress
 * @param {string} slot
 * @returns {{ did: string, epoch: number } | null}
 */
function parseSlot(listAddress, slot) {
	const rest = slot.slice(listAddress.length + 1);
	const separator = rest.lastIndexOf('|');
	if (separator <= 0) return null;
	const did = rest.slice(0, separator);
	const text = rest.slice(separator + 1);
	if (!/^(0|[1-9][0-9]*)$/.test(text)) return null;
	const epoch = Number(text);
	return Number.isSafeInteger(epoch) ? { did, epoch } : null;
}

/**
 * Start a new epoch: a fresh key, sealed for everyone who keeps access.
 *
 * What makes removing a reader mean something (#120). The removed DID is
 * simply not among the recipients, so it holds every key up to here and none
 * from here on. Entries written before stay readable to it — they were
 * replicated under keys it has, and nothing can take those back. The same
 * moves a list to the hybrid once (`classicAtOrAbove`).
 *
 * The admin's own copy is written first, and the keyring only learns the key
 * once that worked: a key nobody but this tab holds would seal entries that
 * the admin's other devices could never open.
 *
 * @param {any} orbitdb
 * @param {{ directory: any, store: any }} databases
 * @param {{ listAddress: string, keyring: import('./keyring.js').Keyring, recipients: string[], own: { did: string, publicKey: string } }} what
 * @returns {Promise<{ key: import('./keyring.js').EpochKey, results: { did: string, shared: boolean, reason?: string }[] }>}
 */
export async function rotateKey(orbitdb, databases, { listAddress, keyring, recipients, own }) {
	const next = await epochKey(newKey(), keyring.nextEpoch());

	const ownCopy = await shareKeyWith(orbitdb, databases, {
		listAddress,
		recipientDid: own.did,
		keys: [next],
		recipientPublicKey: own.publicKey
	});
	if (!ownCopy.shared) throw new Error('Could not seal the new key for this identity.');
	keyring.add(next);

	const results = [];
	for (const did of recipients) {
		if (did === own.did) continue;
		results.push({
			did,
			...(await shareKeyWith(orbitdb, databases, { listAddress, recipientDid: did, keys: [next] }))
		});
	}

	return { key: next, results };
}
