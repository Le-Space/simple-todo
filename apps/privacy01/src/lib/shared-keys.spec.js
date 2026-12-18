import { describe, expect, it } from 'vitest';

import { newKey } from './db-encryption.js';
import {
	forgetDeviceKeys,
	keyFromPrf,
	ownDeviceKeys,
	pairFromPrf,
	pairFromSigningKey,
	publicKeyFromText
} from './device-keys.js';
import { hybridEntryKey } from './key-directory.js';
import { createKeyring, epochKey } from './keyring.js';
import { wrapKey } from './key-wrapping.js';
import {
	adminCopies,
	adminsOf,
	classicAtOrAbove,
	copyKey,
	keysForRecipient,
	missingCopies,
	rotateKey,
	shareKeyWith,
	withLaterClassic
} from './shared-keys.js';
import { EARLIER, LIST, READER, fromHex, sealClassicForTests } from './v1-copies.fixture.js';

/** A reader with a published X-Wing key, the way the directory would hold it. */
async function reader(/** @type {string} */ did) {
	await forgetDeviceKeys(did);
	const own = await ownDeviceKeys(did);
	return { did, ...own };
}

/**
 * The store, whose log anybody may write to. `writer` is the identity that
 * signed an entry — on a real log OrbitDB verifies it, and it is the one thing
 * a forger cannot choose.
 */
function fakeStore() {
	/** @type {any[]} */
	const log = [];
	return {
		log: { values: async () => log },
		/** Everybody writes through this one, as anybody may. */
		as(/** @type {string} */ writer) {
			return {
				log: { values: async () => log },
				async put(/** @type {string} */ key, /** @type {any} */ value) {
					log.push({ identity: `hash-of-${writer}`, payload: { op: 'PUT', key, value } });
				}
			};
		}
	};
}

/** Resolves an identity hash back to the DID that signed, as OrbitDB does. */
const identities = {
	getIdentity: async (/** @type {string} */ hash) => ({ id: hash.replace('hash-of-', '') })
};

/** An OrbitDB stand-in whose directory knows the readers' published X-Wing keys. */
function withDirectory(/** @type {{ did: string, publicKey: string }[]} */ readers) {
	const log = readers.map(({ did, publicKey }) => ({
		identity: `hash-of-${did}`,
		payload: { op: 'PUT', key: hybridEntryKey(did), value: publicKey }
	}));
	return { orbitdb: { identities }, directory: { log: { values: async () => log } } };
}

/** @param {{ key: Uint8Array }[]} keys */
const bytesOf = (keys) => keys.map(({ key }) => Array.from(key));

/** @param {{ epoch: number }[]} keys */
const epochsOf = (keys) => keys.map(({ epoch }) => epoch).sort((a, b) => a - b);

/**
 * Only the keys, for the cases that are not about which key opened them.
 *
 * @param {any} store
 * @param {Parameters<typeof keysForRecipient>[1]} who
 */
const keysOf = async (store, who) => (await keysForRecipient(store, who)).keys;

/**
 * An X-Wing copy of `key`, sealed by `admin` for one reader.
 *
 * @param {ReturnType<typeof fakeStore>} store
 * @param {string} admin
 * @param {string} recipientDid
 * @param {import('./keyring.js').EpochKey} key
 * @param {string} publicKey the reader's published X-Wing key
 */
async function sealCopy(store, admin, recipientDid, key, publicKey) {
	const slot = copyKey(LIST, recipientDid, key.epoch);
	await store.as(admin).put(slot, {
		epoch: key.epoch,
		keyId: key.keyId,
		...(await wrapKey(key.key, /** @type {Uint8Array} */ (publicKeyFromText(publicKey)), { slot }))
	});
}

/**
 * An X25519 copy of `key`, the way the first version — or a tab still running
 * it — writes one.
 *
 * @param {ReturnType<typeof fakeStore>} store
 * @param {string} admin
 * @param {string} recipientDid
 * @param {import('./keyring.js').EpochKey} key
 * @param {string} classicPublicKey base64 JWK
 */
async function sealClassicCopy(store, admin, recipientDid, key, classicPublicKey) {
	await store.as(admin).put(copyKey(LIST, recipientDid, key.epoch), {
		epoch: key.epoch,
		keyId: key.keyId,
		...(await sealClassicForTests(key.key, classicPublicKey))
	});
}

/**
 * The passkey reader of the fixture: its X-Wing key, and the first version's
 * pair it still derives, with its golden copies already in `store`.
 *
 * @param {ReturnType<typeof fakeStore>} store
 * @param {string} admin who wrote the golden copies
 */
async function fixtureReader(store, admin) {
	const prfOutput = new Uint8Array(32).fill(READER.prfFill);
	const current = await keyFromPrf(prfOutput.slice());
	const classic = await pairFromPrf(prfOutput);
	for (const [slot, copy] of Object.entries(READER.copies)) await store.as(admin).put(slot, copy);
	const keys = await Promise.all(READER.keys.map((hex, epoch) => epochKey(fromHex(hex), epoch)));
	return { did: READER.did, ...current, classic, keys };
}

describe('shared-keys', () => {
	it('hands a granted reader the keys an admin sealed for them, by X-Wing', async () => {
		const alice = await reader('did:key:alice');
		const bob = await reader('did:key:bob');
		const { orbitdb, directory } = withDirectory([bob]);
		const store = fakeStore();
		const key = await epochKey(newKey(), 0);

		const result = await shareKeyWith(
			orbitdb,
			{ directory, store: store.as(alice.did) },
			{ listAddress: LIST, recipientDid: bob.did, keys: [key] }
		);

		expect(result).toEqual({ shared: true });
		const [entry] = await store.log.values();
		expect(entry.payload.value).toMatchObject({ epoch: 0, keyId: key.keyId, v: 2, kem: 'x-wing' });
		const found = await keysOf(store, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			admins: new Set([alice.did]),
			identities
		});
		expect(bytesOf(found)).toEqual(bytesOf([key]));
		expect(found[0].epoch).toBe(0);
	});

	it('ignores a copy that a third identity planted for Bob', async () => {
		// #120, the first checklist item. Bob's public key is in the directory for
		// anyone to read, so Eve can seal a key of her own choosing to it, file it
		// under Bob's entry for Alice's list, and it opens. Before the fix it was
		// also the newest copy and won: Bob read nothing Alice wrote, and sealed
		// everything he wrote under a key Eve holds.
		const alice = await reader('did:key:alice');
		const bob = await reader('did:key:bob');
		const eve = await reader('did:key:eve');
		const store = fakeStore();
		const alicesKey = await epochKey(newKey(), 0);

		await sealCopy(store, alice.did, bob.did, alicesKey, bob.publicKey);
		// Eve's copy is newer, claims a newer epoch, and opens for Bob.
		await sealCopy(store, eve.did, bob.did, await epochKey(newKey(), 1), bob.publicKey);

		const found = await keysOf(store, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			admins: new Set([alice.did]),
			identities
		});

		expect(bytesOf(found)).toEqual(bytesOf([alicesKey]));
	});

	it('gives Bob nothing when the only copy is planted', async () => {
		const alice = await reader('did:key:alice');
		const bob = await reader('did:key:bob');
		const eve = await reader('did:key:eve');
		const store = fakeStore();
		const { orbitdb, directory } = withDirectory([bob]);

		await shareKeyWith(
			orbitdb,
			{ directory, store: store.as(eve.did) },
			{ listAddress: LIST, recipientDid: bob.did, keys: [await epochKey(newKey(), 0)] }
		);

		expect(
			await keysOf(store, {
				listAddress: LIST,
				did: bob.did,
				privateKey: bob.privateKey,
				admins: new Set([alice.did]),
				identities
			})
		).toEqual([]);
	});

	it('believes nobody when the list has no admins', async () => {
		// The shared mnemonic list is `write: ['*']`. "Anyone" vouching for a key
		// is exactly the attack, so a list like that has no admins at all.
		expect([...(await adminsOf({ write: ['*'] }))]).toEqual([]);
		expect([
			...(await adminsOf({
				capabilities: async () => ({ admin: new Set(['did:key:alice', '*']), write: new Set() })
			}))
		]).toEqual(['did:key:alice']);
	});

	it('gives nothing to somebody no copy was made for', async () => {
		const alice = await reader('did:key:alice');
		const bob = await reader('did:key:bob');
		const eve = await reader('did:key:eve');
		const { orbitdb, directory } = withDirectory([bob]);
		const store = fakeStore();

		await shareKeyWith(
			orbitdb,
			{ directory, store: store.as(alice.did) },
			{ listAddress: LIST, recipientDid: bob.did, keys: [await epochKey(newKey(), 0)] }
		);

		const admins = new Set([alice.did]);
		// Eve reads Bob's entry key as well as her own; neither opens for her.
		for (const did of [bob.did, eve.did]) {
			expect(
				await keysOf(store, {
					listAddress: LIST,
					did,
					privateKey: eve.privateKey,
					admins,
					identities
				})
			).toEqual([]);
		}
	});

	it('keeps two lists apart, even for a copy filed under the other list', async () => {
		// The place in the store is sealed into each copy: Eve, who may write the
		// store, cannot hand Bob a key of Alice's under another list's address.
		const alice = await reader('did:key:alice');
		const bob = await reader('did:key:bob');
		const { orbitdb, directory } = withDirectory([bob]);
		const store = fakeStore();
		const other = '/orbitdb/zdpuAnotherListEntirely';

		await shareKeyWith(
			orbitdb,
			{ directory, store: store.as(alice.did) },
			{ listAddress: LIST, recipientDid: bob.did, keys: [await epochKey(newKey(), 0)] }
		);
		const [entry] = await store.log.values();
		await store.as(alice.did).put(copyKey(other, bob.did, 0), entry.payload.value);

		expect(
			await keysOf(store, {
				listAddress: other,
				did: bob.did,
				privateKey: bob.privateKey,
				admins: new Set([alice.did]),
				identities
			})
		).toEqual([]);
	});

	it('says why nothing was shared when the reader published no X-Wing key', async () => {
		// Granted write access but never opened the chapter — or only the first
		// version, whose X25519 key is no longer sealed to. Told in words.
		const store = fakeStore();
		const onlyClassic = {
			log: {
				values: async () => [
					{
						identity: 'hash-of-did:key:old',
						payload: { op: 'PUT', key: 'did:key:old', value: READER.classicPublicKey }
					}
				]
			}
		};

		for (const recipientDid of ['did:key:absent', 'did:key:old']) {
			const result = await shareKeyWith(
				{ identities },
				{ directory: onlyClassic, store: store.as('did:key:alice') },
				{ listAddress: LIST, recipientDid, keys: [await epochKey(newKey(), 0)] }
			);
			expect(result).toEqual({ shared: false, reason: 'no-published-key' });
		}
		expect(await store.log.values()).toEqual([]);
	});

	it('starts a new epoch on revoke that the removed reader does not get', async () => {
		// #120, the second item, at the level of the keys: after Carol is removed
		// Bob and the owner hold the new key, Carol holds only the old ones.
		const alice = await reader('did:key:alice');
		const bob = await reader('did:key:bob');
		const carol = await reader('did:key:carol');
		const { orbitdb, directory } = withDirectory([bob, carol]);
		const store = fakeStore();
		const databases = { directory, store: store.as(alice.did) };
		const keyring = createKeyring([await epochKey(newKey(), 0)]);

		for (const member of [bob, carol]) {
			await shareKeyWith(orbitdb, databases, {
				listAddress: LIST,
				recipientDid: member.did,
				keys: keyring.all()
			});
		}

		const { key, results } = await rotateKey(orbitdb, databases, {
			listAddress: LIST,
			keyring,
			recipients: [alice.did, bob.did],
			own: { did: alice.did, publicKey: alice.publicKey }
		});

		expect(key.epoch).toBe(1);
		expect(keyring.current()?.keyId).toBe(key.keyId);
		expect(results).toEqual([{ did: bob.did, shared: true }]);

		const admins = new Set([alice.did]);
		/** @param {{ did: string, privateKey: CryptoKey }} who */
		const held = async (who) =>
			epochsOf(
				await keysOf(store, {
					listAddress: LIST,
					did: who.did,
					privateKey: who.privateKey,
					admins,
					identities
				})
			);

		expect(await held(bob)).toEqual([0, 1]);
		expect(await held(carol)).toEqual([0]);
		// The owner's own copy of the new key, which is what her other devices read.
		expect(await held(alice)).toEqual([1]);
	});
});

describe('copies from before the switch to X-Wing', () => {
	it('open with the first version’s pair, and need no copy again', async () => {
		// Golden copies, made by the first version's own code.
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);

		const { keys, onlyUnderEarlier, underHybrid, refused } = await keysForRecipient(store, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			classicPrivateKeys: [bob.classic.privateKey],
			admins: new Set([alice]),
			identities
		});

		expect(epochsOf(keys)).toEqual([0, 1]);
		expect(bytesOf(keys.sort((a, b) => a.epoch - b.epoch))).toEqual(bytesOf(bob.keys));
		expect([...onlyUnderEarlier]).toEqual([]);
		expect([...underHybrid]).toEqual([]);
		expect(refused).toEqual([]);
	});

	it('open with the earlier pair from the signing key, and say only that one did', async () => {
		// Copies sealed between #120 and the PRF derivation went to the pair from
		// the signing key, and the log keeps them. The reader still gets the key —
		// and the owner learns she has no copy for her current key yet.
		const store = fakeStore();
		const alice = 'did:key:alice';
		await store.as(alice).put(copyKey(LIST, EARLIER.did, 0), EARLIER.copy);
		const earlier = await pairFromSigningKey(
			EARLIER.did,
			new Uint8Array(32).fill(EARLIER.signingKeyFill)
		);
		const current = await keyFromPrf(crypto.getRandomValues(new Uint8Array(32)));

		const { keys, onlyUnderEarlier } = await keysForRecipient(store, {
			listAddress: LIST,
			did: EARLIER.did,
			privateKey: current.privateKey,
			earlierPrivateKeys: [earlier.privateKey],
			admins: new Set([alice]),
			identities
		});

		expect(bytesOf(keys)).toEqual([Array.from(fromHex(EARLIER.key))]);
		expect([...onlyUnderEarlier]).toEqual([EARLIER.copy.keyId]);

		// Without that pair, nothing.
		expect(
			await keysOf(store, {
				listAddress: LIST,
				did: EARLIER.did,
				privateKey: current.privateKey,
				admins: new Set([alice]),
				identities
			})
		).toEqual([]);
	});

	it('count a key as moved once an X-Wing copy of it is there', async () => {
		// The owner re-seals to her current key when she opens the list; the old
		// copy stays in the log, and must not make the key look unmoved.
		const alice = await reader('did:key:alice');
		const earlier = await pairFromSigningKey(alice.did, crypto.getRandomValues(new Uint8Array(64)));
		const store = fakeStore();
		const key = await epochKey(newKey(), 0);
		await sealClassicCopy(store, alice.did, alice.did, key, earlier.publicKey);
		await sealCopy(store, alice.did, alice.did, key, alice.publicKey);

		const { keys, onlyUnderEarlier, underHybrid } = await keysForRecipient(store, {
			listAddress: LIST,
			did: alice.did,
			privateKey: alice.privateKey,
			earlierPrivateKeys: [earlier.privateKey],
			admins: new Set([alice.did]),
			identities
		});

		expect(bytesOf(keys)).toEqual(bytesOf([key]));
		expect([...onlyUnderEarlier]).toEqual([]);
		expect([...underHybrid]).toEqual([key.keyId]);
	});

	it('believe no planted copy for an old pair either', async () => {
		// The old public keys were in the directory too, so Eve can seal to them.
		// The admin check comes before any key is tried.
		const store = fakeStore();
		const bob = await fixtureReader(store, 'did:key:eve');

		expect(
			await keysForRecipient(store, {
				listAddress: LIST,
				did: bob.did,
				privateKey: bob.privateKey,
				classicPrivateKeys: [bob.classic.privateKey],
				admins: new Set(['did:key:alice']),
				identities
			})
		).toEqual({ keys: [], onlyUnderEarlier: new Set(), underHybrid: new Set(), refused: [] });
	});
});

describe('no way back to X25519', () => {
	it('refuses an X25519 copy of the first X-Wing epoch, and of every later one', async () => {
		// A stale tab cannot open the X-Wing key, so a rotation of its numbers its
		// key after the last one it can read: the same epoch as the move to the
		// hybrid, or later. Taking that key would seal new entries under a key
		// that went out by X25519.
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);
		const hybrid = await epochKey(newKey(), 2);
		await sealCopy(store, alice, bob.did, hybrid, bob.publicKey);
		const staleSame = await epochKey(newKey(), 2);
		const staleLater = await epochKey(newKey(), 3);
		await sealClassicCopy(store, alice, bob.did, staleSame, bob.classic.publicKey);
		await sealClassicCopy(store, alice, bob.did, staleLater, bob.classic.publicKey);

		const { keys, refused } = await keysForRecipient(store, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			classicPrivateKeys: [bob.classic.privateKey],
			admins: new Set([alice]),
			identities
		});

		// Epochs 0 and 1 keep their X25519 copies; 2 is the X-Wing key only.
		expect(keys.map((key) => key.keyId).sort()).toEqual(
			[bob.keys[0].keyId, bob.keys[1].keyId, hybrid.keyId].sort()
		);
		expect(refused.sort()).toEqual([copyKey(LIST, bob.did, 2), copyKey(LIST, bob.did, 3)]);
	});

	it('counts a key handed over by X-Wing once, and refuses X25519 copies above it', async () => {
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);
		await sealCopy(store, alice, bob.did, bob.keys[0], bob.publicKey);

		const { keys, underHybrid, refused } = await keysForRecipient(store, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			classicPrivateKeys: [bob.classic.privateKey],
			admins: new Set([alice]),
			identities
		});

		// Epoch 0 came by X-Wing, so epoch 1's X25519 copy sits above the line
		// and is refused: what `withLaterClassic` exists to prevent.
		expect(keys.map((key) => key.keyId)).toEqual([bob.keys[0].keyId]);
		expect([...underHybrid]).toEqual([bob.keys[0].keyId]);
		expect(refused).toEqual([copyKey(LIST, bob.did, 1)]);
	});

	it('counts only an admin’s X-Wing copy toward the line', async () => {
		// The store is writable by anyone. A planted X-Wing copy at epoch 0 must
		// not make a reader refuse his honest X25519 copies.
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);
		await sealCopy(store, 'did:key:eve', bob.did, await epochKey(newKey(), 0), bob.publicKey);

		const { keys, refused } = await keysForRecipient(store, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			classicPrivateKeys: [bob.classic.privateKey],
			admins: new Set([alice]),
			identities
		});

		expect(epochsOf(keys)).toEqual([0, 1]);
		expect(refused).toEqual([]);
	});
});

describe('what an admin hands out after the switch', () => {
	it('sees when the list still has to move to the hybrid, and stops once it has', async () => {
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);
		const admins = new Set([alice]);
		const survey = () => adminCopies(store, { listAddress: LIST, admins, identities });

		// The current epoch is 1, and its key went out by X25519.
		expect(classicAtOrAbove(await survey(), 1)).toBe(true);

		// A new epoch, by X-Wing only: nothing left at or above it.
		await sealCopy(store, alice, bob.did, await epochKey(newKey(), 2), bob.publicKey);
		expect(classicAtOrAbove(await survey(), 2)).toBe(false);

		// A stale tab rotates after that, by X25519: once more.
		await sealClassicCopy(
			store,
			alice,
			bob.did,
			await epochKey(newKey(), 2),
			bob.classic.publicKey
		);
		expect(classicAtOrAbove(await survey(), 2)).toBe(true);
	});

	it('does not move a list to the hybrid for a copy somebody planted', async () => {
		const store = fakeStore();
		const bob = await reader('did:key:bob');
		const key = await epochKey(newKey(), 0);
		await sealCopy(store, 'did:key:alice', bob.did, key, bob.publicKey);
		await sealClassicCopy(store, 'did:key:eve', bob.did, key, READER.classicPublicKey);

		const copies = await adminCopies(store, {
			listAddress: LIST,
			admins: new Set(['did:key:alice']),
			identities
		});
		expect(classicAtOrAbove(copies, 0)).toBe(false);
	});

	it('hands a reader only what he is missing, and leaves his X25519 keys alone', async () => {
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);
		const migration = await epochKey(newKey(), 2);
		const copies = await adminCopies(store, {
			listAddress: LIST,
			admins: new Set([alice]),
			identities
		});

		// Epochs 0 and 1 went to him by X25519; the new epoch is all he lacks.
		expect(missingCopies(copies, bob.did, [...bob.keys, migration])).toEqual([migration]);
		expect(missingCopies(copies, 'did:key:nobody', bob.keys)).toEqual(bob.keys);
	});

	it('hands every later X25519-only key along with an old one he is missing', async () => {
		// Bob holds epoch 1 by X25519 but never got epoch 0. Sealing him epoch 0
		// by X-Wing alone would make him refuse epoch 1 from then on.
		const store = fakeStore();
		const alice = 'did:key:alice';
		const bob = await fixtureReader(store, alice);
		const [epoch0, epoch1] = bob.keys;
		const migration = await epochKey(newKey(), 2);
		const withoutEpoch0 = (await store.log.values()).filter(
			(/** @type {any} */ entry) => entry.payload.key !== copyKey(LIST, bob.did, 0)
		);
		const copies = await adminCopies(
			{ log: { values: async () => withoutEpoch0 } },
			{ listAddress: LIST, admins: new Set([alice]), identities }
		);

		const missing = missingCopies(copies, bob.did, [epoch0, epoch1, migration]);
		expect(epochsOf(missing)).toEqual([0, 1, 2]);

		// Sealed together, he reads all three.
		const healed = fakeStore();
		for (const entry of withoutEpoch0)
			await healed.as(alice).put(entry.payload.key, entry.payload.value);
		for (const key of missing) await sealCopy(healed, alice, bob.did, key, bob.publicKey);
		const { keys, refused } = await keysForRecipient(healed, {
			listAddress: LIST,
			did: bob.did,
			privateKey: bob.privateKey,
			classicPrivateKeys: [bob.classic.privateKey],
			admins: new Set([alice]),
			identities
		});
		expect(epochsOf(keys)).toEqual([0, 1, 2]);
		// Epoch 1's X25519 copy is not even looked at: its X-Wing copy opened.
		expect(refused).toEqual([]);
	});

	it('adds nothing when nothing is missing, and nothing below the lowest missing epoch', async () => {
		const keys = await Promise.all([0, 1, 2, 3].map(async (epoch) => epochKey(newKey(), epoch)));

		expect(withLaterClassic([], keys, new Set())).toEqual([]);
		expect(epochsOf(withLaterClassic([keys[2]], keys, new Set([keys[3].keyId])))).toEqual([2]);
		expect(epochsOf(withLaterClassic([keys[1]], keys, new Set()))).toEqual([1, 2, 3]);
	});
});
