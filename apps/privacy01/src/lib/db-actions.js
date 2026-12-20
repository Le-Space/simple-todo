import { accessControllerKeepingLogsInMemory } from '@simple-todo/todo/keep-logs-in-memory.js';
import { writable, derived, get } from 'svelte/store';
import { OrbitDBAccessController } from '@orbitdb/core';
import { peerIdStore } from './p2p-stores.js';
import { rememberList, listRegistryStore, openListRegistry } from './list-registry.js';
import { waitForRelayOrigin } from '@simple-todo/net/relay-status.js';
import { isSealedDatabase, keyringFor, openEncrypted } from './encrypted-open.js';
import { ownDeviceKeys } from './device-keys.js';
import { openKeyDirectory, publishOwnKey } from './key-directory.js';
import {
	adminCopies,
	adminsOf,
	classicAtOrAbove,
	keysForRecipient,
	missingCopies,
	openSharedKeys,
	rotateKey,
	shareKeyWith,
	withLaterClassic
} from './shared-keys.js';
import { rememberKeys, storedKeys } from './database-keys.js';

/**
 * @typedef {{
 *   text: string
 *   completed: boolean
 *   createdBy: string
 *   assignee: string | null
 *   createdAt: string
 *   updatedAt: string
 * }} TodoValue
 */

/**
 * @typedef {TodoValue & {
 *   id: string
 *   key: string
 *   author?: string
 * }} TodoItem
 */

/**
 * @typedef {{
 *   hash: string
 *   key: string
 *   value: TodoValue
 * }} TodoRecord
 */

/**
 * @typedef {{
 *   address: unknown
 *   name?: string
 *   access?: any
 *   all: () => Promise<TodoRecord[]>
 *   iterator?: (options?: { amount?: number }) => AsyncIterable<TodoRecord>
 *   get: (key: string) => Promise<TodoRecord | TodoValue | null | undefined>
 *   put: (key: string, value: TodoValue) => Promise<unknown>
 *   del: (key: string) => Promise<unknown>
 *   drop: () => Promise<unknown>
 *   log?: {
 *     values?: () => Promise<any[]>
 *     heads?: () => Promise<any[]>
 *     get?: (hash: string) => Promise<any>
 *     joinEntry?: (entry: any) => Promise<unknown>
 *   }
 *   peers?: Set<string>
 *   sync?: {
 *     add?: (entry: any) => Promise<unknown>
 *     start?: () => Promise<unknown>
 *     stop?: () => Promise<unknown>
 *   }
 *   events: {
 *     on: (event: string, handler: (...args: any[]) => void | Promise<void>) => void
 *   }
 * }} TodoDatabase
 */

/**
 * @param {TodoValue | TodoRecord} record
 * @returns {TodoValue}
 */
function unwrapTodoValue(record) {
	return 'value' in record ? record.value : record;
}

// Store for OrbitDB instances
export const orbitdbStore = writable(/** @type {any} */ (null));
export const todoDBStore = writable(/** @type {TodoDatabase | null} */ (null));
export const todoDBAddressStore = writable('');

/**
 * Which list is currently open, and how the user got to it. Before this the UI
 * only knew the address, so a freshly created private list was indistinguishable
 * from the shared one and the header kept advertising the shared mnemonic
 * (issue #114).
 *
 * kind: 'shared'  — the public mnemonic list every visitor lands in
 *       'private' — created here, owner-only writes
 *       'guest'   — opened by address, someone else's list
 *
 * @typedef {{ kind: 'shared' | 'private' | 'guest', name: string, address: string }} ActiveList
 */
export const activeListStore = writable(
	/** @type {ActiveList} */ ({ kind: 'shared', name: '', address: '' })
);

// Store for todos
export const todosStore = writable(/** @type {TodoItem[]} */ ([]));
/** @typedef {'unknown' | 'pending' | 'pinned' | 'unavailable'} TodoReplicationStatus */
export const todoReplicationStatusStore = writable(
	/** @type {Record<string, TodoReplicationStatus>} */ ({})
);

// Derived store that updates when todos change
export const todosCountStore = derived(todosStore, ($todos) => $todos.length);

const observedDatabases = new WeakSet();
const relayProofsInFlight = new Set();
/** @type {Promise<void> | null} */
let pendingTodosLoad = null;
let todosReloadRequested = false;
/** @type {any[]} */
let todoEntriesReceivedDuringLoad = [];
// This is a collaborative demo database with an append-only history. Reading an
// unlimited history can monopolize IndexedDB/IPFS long enough to delay live sync.
const INITIAL_TODO_LIMIT = 250;
const RELAY_PROOF_ATTEMPTS = 3;
// An attempt that finds no relay waits for one as long as an attempt that has
// one may wait for its answer (the request timeout below), and still counts.
const RELAY_ORIGIN_WAIT_MS = 30_000;
/**
 * @param {TodoDatabase | null | undefined} todoDB
 * @returns {string}
 */
function getDatabaseAddress(todoDB) {
	if (!todoDB) return '';

	const address = todoDB.address;
	if (typeof address === 'string') return address;

	if (address && typeof address.toString === 'function') {
		return address.toString();
	}

	return '';
}

/**
 * @param {TodoDatabase | null} todoDB
 * @param {{ kind: 'shared' | 'private' | 'guest', name?: string }} [meta]
 */
function setActiveTodoDatabase(todoDB, meta) {
	const address = getDatabaseAddress(todoDB);
	todoDBStore.set(todoDB);
	todoDBAddressStore.set(address);
	if (meta) activeListStore.set({ kind: meta.kind, name: meta.name ?? '', address });
}

// Initialize database and load existing todos
/**
 * @param {any} orbitdb
 * @param {TodoDatabase} todoDB
 */
export async function initializeDatabase(orbitdb, todoDB) {
	orbitdbStore.set(orbitdb);
	setActiveTodoDatabase(todoDB, { kind: 'shared', name: todoDB?.name ?? '' });

	// OrbitDB's non-indexed keyvalue.all() traverses the complete append-only
	// history. Hydrate the UI in the background instead of blocking app startup.
	setupDatabaseListeners(todoDB);
	void loadTodos();

	// Open the registry at startup, not just when something is written to it.
	// Opening it lazily meant a reload showed no lists at all: nothing writes on
	// a fresh load, so the registry was never opened and the switcher stayed
	// hidden even though the entries were there.
	void openListRegistry(orbitdb).catch((error) => {
		console.warn('List registry unavailable:', error);
	});

	// The two public databases the envelope needs (#277 phase 2): where readers
	// publish the key others seal to, and where the sealed copies are kept.
	// Opened at startup for the same reason the registry is: a granted list
	// opened on a fresh load has to be able to find its copy, and nothing else
	// would have opened these by then.
	void openKeySharing(orbitdb).catch((error) => {
		console.warn('Key sharing unavailable:', error);
	});
}

/** @type {any} */
let keyDirectory = null;
/** @type {any} */
let sharedKeys = null;
/** @type {Promise<void> | null} */
let keySharingReady = null;

/**
 * Open the directory and the store of wrapped copies, and publish this
 * identity's encryption key so somebody can seal to it.
 *
 * @param {any} orbitdb
 */
export function openKeySharing(orbitdb) {
	keySharingReady = (async () => {
		keyDirectory = await openKeyDirectory(orbitdb);
		sharedKeys = await openSharedKeys(orbitdb);

		// A copy for the list on screen can arrive at any time: the owner granted
		// this reader, rotated the key after removing somebody else, or -- on a
		// second device of the owner -- the store simply replicated after the
		// list was opened. Each of those has to reach the list without a reload.
		sharedKeys.events.on('update', (/** @type {any} */ entry) => {
			const key = entry?.payload?.key;
			if (typeof key === 'string' && !key.startsWith(`${get(todoDBAddressStore)}|`)) return;
			void refreshActiveKeys();
		});
		sharedKeys.events.on('join', () => void refreshActiveKeys());
		// A reader who publishes an X-Wing key is one an admin can hand the
		// keys he is missing to (`giveMissingKeys`), without waiting for a reload.
		keyDirectory.events.on('update', () => void refreshActiveKeys());
		keyDirectory.events.on('join', () => void refreshActiveKeys());

		await publishOwnKey(orbitdb, keyDirectory);
	})();
	// Once more now that the store is open: a list opened before it was had no
	// copies to look at.
	void keySharingReady.then(() => refreshActiveKeys()).catch(() => {});
	return keySharingReady;
}

/** Wait for the key-sharing databases, without failing whoever asked. */
async function keySharingOpened() {
	try {
		await keySharingReady;
	} catch {
		// Reported where it was started; the caller goes on without copies.
	}
	return Boolean(sharedKeys && keyDirectory);
}

/**
 * This identity's encryption keys: from the passkey's PRF output, or kept in
 * this browser without one (./device-keys.js).
 *
 * @param {any} orbitdb
 */
function ownKeys(orbitdb) {
	return ownDeviceKeys(orbitdb.identity.id, { keystore: orbitdb.keystore });
}

/**
 * The keys of a list an admin of it sealed for this reader.
 *
 * Needs the list itself, open: whose copies count is decided by its access
 * controller, not by the store the copies are in (#120).
 *
 * @param {string} address
 * @param {any} database the list, open
 * @returns {Promise<{ keys: import('./keyring.js').EpochKey[], onlyUnderEarlier: Set<string>, underHybrid: Set<string> }>}
 */
async function findSharedKeys(address, database) {
	const orbitdb = get(orbitdbStore);
	if (!orbitdb || !(await keySharingOpened())) {
		return { keys: [], onlyUnderEarlier: new Set(), underHybrid: new Set() };
	}

	const { privateKey, classic, earlier } = await ownKeys(orbitdb);
	return keysForRecipient(sharedKeys, {
		listAddress: address,
		did: orbitdb.identity.id,
		privateKey,
		classicPrivateKeys: classic ? [classic.privateKey] : [],
		earlierPrivateKeys: earlier.map((pair) => pair.privateKey),
		admins: await adminsOf(database?.access),
		identities: orbitdb.identities
	});
}

/** @type {Promise<void> | null} */
let refreshing = null;
let refreshAgain = false;

/**
 * Bring the keyring of the list on screen up to date with the store.
 *
 * New keys are used at once: the open database's encryptor reads the same
 * keyring, so new entries are sealed under the newest key, and a reread opens
 * entries that were sealed under a key this reader did not have yet. A list
 * that was opened in the clear because no key was here has to be reopened.
 *
 * And the other direction, for an admin (`asAdmin`): the list moves to the
 * hybrid once, her own missing copies are written, and so are the copies other
 * readers are missing.
 *
 * @returns {Promise<void>}
 */
function refreshActiveKeys() {
	if (refreshing) {
		refreshAgain = true;
		return refreshing;
	}
	refreshing = (async () => {
		do {
			refreshAgain = false;
			try {
				await refreshActiveKeysOnce();
			} catch (error) {
				console.warn('Could not bring the list keys up to date:', error);
			}
		} while (refreshAgain);
	})().finally(() => {
		refreshing = null;
	});
	return refreshing;
}

async function refreshActiveKeysOnce() {
	const orbitdb = get(orbitdbStore);
	const database = get(todoDBStore);
	const address = getDatabaseAddress(database);
	if (!orbitdb || !database || !address.startsWith('/orbitdb/') || !sharedKeys) return;

	const keyring = keyringFor(address);
	const { keys: found, onlyUnderEarlier, underHybrid } = await findSharedKeys(address, database);
	if (get(todoDBStore) !== database) return;

	if (keyring.addAll(found) > 0) {
		await rememberKeys(address, keyring);
		if (!isSealedDatabase(database)) {
			// Reopened sealed. That open asks for this again, and the copies
			// below are written then, against the database that is open.
			await loadTodoDatabase(address);
			return;
		}
		await loadTodos();
	}

	await asAdmin(orbitdb, address, database, keyring, {
		present: found.filter((key) => !onlyUnderEarlier.has(key.keyId)),
		underHybrid
	});
}

/**
 * What an admin's session does each time the keys of the list on screen are
 * brought up to date, in this order:
 *
 * 1. **Once after the switch to X-Wing, a new epoch** (provider #113, user
 *    decision 18.12.2026), when an admin's X25519 copy sits at or above the
 *    current epoch (`classicAtOrAbove`). Entries written from then on are
 *    sealed under a key that only ever went out by X-Wing; older ones stay
 *    where they are. Every later open finds nothing to do. First, so that the
 *    copies below are all at or under the new epoch.
 * 2. **Her own missing copies** (`copyMissingKeysToSelf`).
 * 3. **Every other reader's missing copies** (`giveMissingKeys`).
 *
 * @param {any} orbitdb
 * @param {string} address
 * @param {any} database
 * @param {import('./keyring.js').Keyring} keyring
 * @param {{ present: import('./keyring.js').EpochKey[], underHybrid: Set<string> }} own
 *   the keys the store already has a copy of for this identity's current keys,
 *   and those of them an X-Wing copy opened
 */
async function asAdmin(orbitdb, address, database, keyring, own) {
	if (keyring.size === 0) return;
	const did = orbitdb.identity.id;
	const admins = await adminsOf(database?.access);
	if (!admins.has(did)) return;

	const databases = { directory: keyDirectory, store: sharedKeys };
	const survey = () =>
		adminCopies(sharedKeys, { listAddress: address, admins, identities: orbitdb.identities });

	const current = keyring.current();
	if (current && classicAtOrAbove(await survey(), current.epoch)) {
		const { key } = await rotateKey(orbitdb, databases, {
			listAddress: address,
			keyring,
			recipients: await membersOf(database),
			own: { did, publicKey: (await ownKeys(orbitdb)).publicKey }
		});
		await rememberKeys(address, keyring);
		// The rotation sealed the new key for this identity: it is not missing.
		own = { present: [...own.present, key], underHybrid: new Set([...own.underHybrid, key.keyId]) };
	}
	if (get(todoDBStore) !== database) return;

	await copyMissingKeysToSelf(orbitdb, address, keyring, own);
	await giveMissingKeys(orbitdb, address, database, keyring, await survey());
}

/**
 * Who keeps access to a list: its writers and admins, never `'*'`.
 *
 * @param {any} database
 * @returns {Promise<string[]>}
 */
async function membersOf(database) {
	const capabilities = (await database.access?.capabilities?.()) ?? {};
	/** @type {Set<string>} */
	const members = new Set([...(capabilities.write ?? []), ...(capabilities.admin ?? [])]);
	members.delete('*');
	return [...members];
}

/**
 * The copies readers of the list are missing, written by an admin's session.
 *
 * A reader who had no X-Wing key when a key was handed out — granted before he
 * opened this version, or a member when the list moved to the hybrid — got no
 * copy (user decision, 18.12.2026: no X25519 copy in its place). Once he has
 * published one, this seals him every key of the list no admin has handed him
 * yet. Keys he holds by X25519 from before stay as they are, unless an older
 * one is missing (`missingCopies`).
 *
 * @param {any} orbitdb
 * @param {string} address
 * @param {any} database
 * @param {import('./keyring.js').Keyring} keyring
 * @param {import('./shared-keys.js').AdminCopy[]} copies from `adminCopies`
 */
async function giveMissingKeys(orbitdb, address, database, keyring, copies) {
	const own = orbitdb.identity.id;
	for (const did of await membersOf(database)) {
		if (did === own) continue;
		const missing = missingCopies(copies, did, keyring.all());
		if (missing.length === 0) continue;
		await shareKeyWith(
			orbitdb,
			{ directory: keyDirectory, store: sharedKeys },
			{ listAddress: address, recipientDid: did, keys: missing }
		);
	}
}

/**
 * A key of this list that has no copy this identity opens with its current
 * keys gets one. That is what lets the owner's second device read lists made
 * before #120, and lists whose first copy could not be written because the
 * store was not open yet. It is also how the owner moves her own copies off
 * the pair derived from the signing key: a key that only a copy for that pair
 * opened counts as missing. A key she holds by an X25519 copy for the first
 * version's pair counts as present, and stays as it is — unless an older key
 * is missing, and then it is sealed again with it (`withLaterClassic`), so the
 * rule against X25519 copies does not lock her other devices out of it.
 *
 * @param {any} orbitdb
 * @param {string} address
 * @param {import('./keyring.js').Keyring} keyring
 * @param {{ present: import('./keyring.js').EpochKey[], underHybrid: Set<string> }} own
 */
async function copyMissingKeysToSelf(orbitdb, address, keyring, own) {
	const did = orbitdb.identity.id;
	const present = new Set(own.present.map((key) => key.keyId));
	const missing = withLaterClassic(
		keyring.all().filter((key) => !present.has(key.keyId)),
		keyring.all(),
		own.underHybrid
	);
	if (missing.length === 0) return;

	await shareKeyWith(
		orbitdb,
		{ directory: keyDirectory, store: sharedKeys },
		{
			listAddress: address,
			recipientDid: did,
			keys: missing,
			recipientPublicKey: (await ownKeys(orbitdb)).publicKey
		}
	);
}

/**
 * Every key this browser holds for a list: the live keyring, or what was
 * written down when no database for it is open yet.
 *
 * @param {string} address
 */
async function keysOfList(address) {
	const keyring = keyringFor(address);
	if (keyring.size === 0) keyring.addAll((await storedKeys(address)) ?? []);
	return keyring;
}

/**
 * Seal the active list's keys for a DID that was just granted write access.
 *
 * Every epoch, not just the current one: a reader let in reads the list from
 * its beginning, as one let in before any revoke would.
 *
 * Granting write access without this leaves somebody able to write to a list
 * they cannot read — which is what `acl01`'s two grant scenarios measure, and
 * what phase 1 alone broke.
 *
 * @param {string} did
 * @returns {Promise<{ shared: boolean, reason?: string }>}
 */
export async function shareActiveListKeyWith(did) {
	const orbitdb = get(orbitdbStore);
	const address = get(todoDBAddressStore);
	if (!orbitdb || !address || !(await keySharingOpened())) {
		return { shared: false, reason: 'not-ready' };
	}

	const keyring = await keysOfList(address);
	// An unsealed list has no key to share, and that is not a failure: the
	// default mnemonic list is deliberately in the clear.
	if (keyring.size === 0) return { shared: false, reason: 'list-not-sealed' };

	return shareKeyWith(
		orbitdb,
		{ directory: keyDirectory, store: sharedKeys },
		{ listAddress: address, recipientDid: did, keys: keyring.all() }
	);
}

/**
 * Start a new key epoch for the active list after a DID lost its access.
 *
 * Everybody who keeps access — writers, admins, and this identity — gets a
 * copy of the new key; the removed DID does not. Entries written from now on
 * are sealed under it, by this browser at once and by the others as soon as
 * their copy arrives (`refreshActiveKeys`).
 *
 * @param {string} removedDid
 * @returns {Promise<{ rotated: boolean, reason?: string, epoch?: number, withoutKey?: string[] }>}
 */
export async function rotateActiveListKey(removedDid) {
	const orbitdb = get(orbitdbStore);
	const database = get(todoDBStore);
	const address = getDatabaseAddress(database);
	if (!orbitdb || !database || !address || !(await keySharingOpened())) {
		return { rotated: false, reason: 'not-ready' };
	}

	const keyring = await keysOfList(address);
	if (keyring.size === 0) return { rotated: false, reason: 'list-not-sealed' };

	const own = { did: orbitdb.identity.id, publicKey: (await ownKeys(orbitdb)).publicKey };
	const recipients = (await membersOf(database)).filter((did) => did !== removedDid);

	const { key, results } = await rotateKey(
		orbitdb,
		{ directory: keyDirectory, store: sharedKeys },
		{ listAddress: address, keyring, recipients, own }
	);
	await rememberKeys(address, keyring);

	return {
		rotated: true,
		epoch: key.epoch,
		withoutKey: results.filter((result) => !result.shared).map((result) => result.did)
	};
}

/**
 * Seal the keys of a list this identity just created for itself.
 *
 * The key used to live only in the browser that created the list, so the same
 * passkey on a second device could not read its owner's own list (#120). Now
 * the owner is a recipient like any other, and reads her copy the same way.
 *
 * @param {any} orbitdb
 * @param {string} address
 */
async function shareOwnCopy(orbitdb, address) {
	const keyring = keyringFor(address);
	if (keyring.size === 0 || !(await keySharingOpened())) return;

	await shareKeyWith(
		orbitdb,
		{ directory: keyDirectory, store: sharedKeys },
		{
			listAddress: address,
			recipientDid: orbitdb.identity.id,
			keys: keyring.all(),
			recipientPublicKey: (await ownKeys(orbitdb)).publicKey
		}
	);
}

/**
 * What the registry knows about a list, once it has been read.
 *
 * Awaited rather than read off the store: a `#db=` link in the address bar is
 * followed the moment the app is up, while the registry is still opening in
 * the background. A store that has not been filled yet says "never seen it"
 * about a list you made, and the list was then shown as somebody else's. A
 * registry that will not open knows nothing, which is what the store would
 * have said.
 *
 * @param {any} orbitdb
 * @param {string} address
 */
async function registryEntryFor(orbitdb, address) {
	try {
		await openListRegistry(orbitdb);
	} catch (error) {
		console.warn('List registry unavailable:', error);
	}
	return get(listRegistryStore).find((entry) => entry.address === address);
}

/**
 * Open an OrbitDB todo database by address and make it the active todo list.
 *
 * @param {string} address
 * @returns {Promise<{ address: string, count: number }>}
 */
export async function loadTodoDatabase(address) {
	const orbitdb = get(orbitdbStore);
	const normalizedAddress = address.trim();

	if (!orbitdb) {
		throw new Error('OrbitDB is not initialized yet.');
	}

	if (!normalizedAddress) {
		throw new Error('Enter an OrbitDB database address.');
	}

	if (!normalizedAddress.startsWith('/orbitdb/')) {
		throw new Error('The database address must start with "/orbitdb/".');
	}

	try {
		// Sealed if this device holds a key for this address, or an admin of the
		// list sealed one for this identity. Otherwise it opens in the clear —
		// see `encrypted-open.js`.
		const loadedTodoDB = await openEncrypted(
			orbitdb,
			normalizedAddress,
			{ type: 'keyvalue', sync: true },
			{
				// Only the keys. Which of them still lack a copy for this
				// identity's current pair is settled by the refresh at the end.
				findSharedKeys: async (/** @type {string} */ address, /** @type {any} */ plain) =>
					(await findSharedKeys(address, plain)).keys
			}
		);

		// Prefer what the registry already knows: a list you created is yours even
		// when you reach it through the switcher, and its friendly name is not the
		// suffixed database name.
		const openedAddressForMeta = getDatabaseAddress(loadedTodoDB) || normalizedAddress;
		const known = await registryEntryFor(orbitdb, openedAddressForMeta);
		setActiveTodoDatabase(loadedTodoDB, {
			kind: known?.role === 'owner' ? 'private' : 'guest',
			name: known?.name || loadedTodoDB?.name || ''
		});
		setupDatabaseListeners(loadedTodoDB);
		await loadTodos();

		const openedAddress = getDatabaseAddress(loadedTodoDB) || normalizedAddress;
		try {
			await rememberList(orbitdb, {
				address: openedAddress,
				// The name the registry already has is the one a person gave the
				// list. The database's own name -- that name plus a unique suffix --
				// is for a list the registry has never seen; it is never empty, so
				// passed as it was it replaced the given name on every open.
				name: known?.name || loadedTodoDB?.name || '',
				role: 'guest'
			});
		} catch (error) {
			console.warn('Could not record the opened list in the registry:', error);
		}

		// Keys written down here may be behind: the owner can have started a new
		// epoch since, and the store may already hold the copy, with no further
		// change coming to announce it.
		void refreshActiveKeys();

		return {
			address: openedAddress,
			count: get(todosCountStore)
		};
	} catch (error) {
		throw new Error(
			`Failed to load Todo DB: ${error instanceof Error ? error.message : String(error)}`
		);
	}
}

/**
 * Create a NEW private todo list: an OrbitDBAccessController database whose
 * initial write set is only the creator's own identity. Grants/revokes then
 * happen at runtime through the permissions panel without changing the
 * address (acl01). The new list becomes the active list.
 *
 * @param {string} [name] optional human name; a unique suffix is always added
 * @returns {Promise<{ address: string, name: string }>}
 */
export async function createPrivateTodoList(name = 'private-todos') {
	const orbitdb = get(orbitdbStore);
	if (!orbitdb) throw new Error('OrbitDB is not initialized yet.');

	const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	const dbName = `${name.trim() || 'private-todos'}-${suffix}`;
	// Sealed, and only here: the access controller already says who may write,
	// and Phase 1 of #277 adds that what they write is unreadable to anyone
	// holding the address without the key. The default mnemonic list is
	// deliberately not touched — it is `write: ['*']` and shared between
	// browsers, so a device-local key would break the collaboration the earlier
	// chapters teach rather than protect it.
	const privateDB = await openEncrypted(orbitdb, dbName, {
		type: 'keyvalue',
		create: true,
		sync: true,
		AccessController: accessControllerKeepingLogsInMemory(
			OrbitDBAccessController({ write: [orbitdb.identity.id] })
		)
	});

	const listName = name.trim() || 'private-todos';
	setActiveTodoDatabase(privateDB, { kind: 'private', name: listName });
	setupDatabaseListeners(privateDB);
	await loadTodos();
	const address = getDatabaseAddress(privateDB) || '';
	// A copy of the key for the owner herself, so the list is hers on every
	// device her passkey opens and not only in this browser (#120). Best effort
	// like the registry below: a copy that could not be written now is written
	// the next time the list is open and the store is (`refreshActiveKeys`).
	try {
		if (address) await shareOwnCopy(orbitdb, address);
	} catch (error) {
		console.warn('Could not seal a copy of the new list key for its owner:', error);
	}
	// Record it, so the list survives a reload and shows up in the switcher.
	// Best effort: a failing registry must not lose the list the user just made.
	try {
		await rememberList(orbitdb, { address, name: listName, role: 'owner' });
	} catch (error) {
		console.warn('Could not record the new list in the registry:', error);
	}
	// The caller needs both: the address is what gets shared, the name is what
	// the user recognises it by. Returning only the address is what left the
	// created list invisible (issue #114).
	return { address, name: listName };
}

// Load all todos from the database
export async function loadTodos() {
	todosReloadRequested = true;
	if (pendingTodosLoad) return pendingTodosLoad;

	pendingTodosLoad = (async () => {
		do {
			todosReloadRequested = false;
			await loadTodosSnapshot();
		} while (todosReloadRequested);
		await annotateTodoAuthors();
	})().finally(() => {
		pendingTodosLoad = null;
	});

	return pendingTodosLoad;
}

async function loadTodosSnapshot() {
	const todoDB = get(todoDBStore);
	if (!todoDB) return;

	try {
		const startedAt = performance.now();
		const allTodos = await readRecentTodos(todoDB);
		if (get(todoDBStore) !== todoDB) return;

		const todosArray = allTodos.map((/** @type {TodoRecord} */ todo) => ({
			id: todo.hash,
			key: todo.key,
			...todo.value
		}));

		todosStore.set(sortTodos(todosArray));
		const pendingEntries = todoEntriesReceivedDuringLoad;
		todoEntriesReceivedDuringLoad = [];
		for (const entry of pendingEntries) applyTodoEntry(entry, false);
		console.log(
			`📋 Loaded ${todosArray.length} todos from the OrbitDB history in ${Math.round(performance.now() - startedAt)}ms`
		);
	} catch (error) {
		console.error('❌ Error loading todos:', error);
	}
}

/**
 * Read a bounded current view when OrbitDB exposes its iterator. This keeps
 * startup and live replication responsive even after years of shared history.
 * Test doubles and older compatible stores can still fall back to `all()`.
 *
 * @param {TodoDatabase} todoDB
 * @returns {Promise<TodoRecord[]>}
 */
async function readRecentTodos(todoDB) {
	if (!todoDB.iterator) return todoDB.all();

	const todos = [];
	for await (const todo of todoDB.iterator({ amount: INITIAL_TODO_LIMIT })) {
		todos.push(todo);
	}
	return todos;
}

/** @param {TodoItem[]} todos */
function sortTodos(todos) {
	return todos.sort((a, b) => {
		const dateA = new Date(a.createdAt || 0).getTime();
		const dateB = new Date(b.createdAt || 0).getTime();
		return dateB - dateA;
	});
}

// Resolve an entry's identity hash to the author's identity id (the DID for
// passkey identities). entry.identity is set by OrbitDB itself, so unlike a
// value field it cannot be spoofed by whoever writes the todo payload.
/** @type {Map<string, string>} */
const authorByIdentityHash = new Map();

/** @param {string | undefined} identityHash */
async function resolveAuthor(identityHash) {
	if (!identityHash) return '';
	const cached = authorByIdentityHash.get(identityHash);
	if (cached !== undefined) return cached;
	try {
		const orbitdb = get(orbitdbStore);
		const identity = await orbitdb?.identities?.getIdentity?.(identityHash);
		const author = identity?.id ?? '';
		authorByIdentityHash.set(identityHash, author);
		return author;
	} catch {
		return '';
	}
}

/** @param {string} key @param {string} author */
function patchTodoAuthor(key, author) {
	if (!author) return;
	todosStore.update((todos) =>
		todos.map((todo) => (todo.key === key && !todo.author ? { ...todo, author } : todo))
	);
}

/**
 * Backfill authors for todos loaded through the iterator (which yields only
 * hash/key/value): fetch the full log entry to reach entry.identity.
 */
async function annotateTodoAuthors() {
	const todoDB = get(todoDBStore);
	if (!todoDB?.log?.get) return;
	const todos = get(todosStore);
	for (const todo of todos) {
		if (todo.author || !todo.id) continue;
		try {
			const entry = await todoDB.log.get(todo.id);
			patchTodoAuthor(todo.key, await resolveAuthor(entry?.identity));
		} catch {
			// entry not locally available yet — a later update event will carry it
		}
	}
}

/**
 * @param {any} entry
 * @param {boolean} [trackDuringLoad=true]
 */
function applyTodoEntry(entry, trackDuringLoad = true) {
	const { op, key, value } = entry?.payload ?? {};
	if (!key || (op !== 'PUT' && op !== 'DEL')) return false;
	if (trackDuringLoad && pendingTodosLoad) todoEntriesReceivedDuringLoad.push(entry);

	todosStore.update((todos) => {
		const withoutPreviousValue = todos.filter((todo) => todo.key !== key);
		if (op === 'DEL') return withoutPreviousValue;

		return sortTodos([...withoutPreviousValue, { id: entry.hash, key, ...value }]);
	});
	void resolveAuthor(entry?.identity).then((author) => patchTodoAuthor(key, author));
	return true;
}

// Set up database event listeners
/**
 * @param {TodoDatabase} todoDB
 */
function setupDatabaseListeners(todoDB) {
	if (!todoDB) return;
	if (observedDatabases.has(todoDB)) return;
	observedDatabases.add(todoDB);

	// Listen for new entries being added
	todoDB.events.on('join', (_peerId, heads) => {
		console.log('📝 Database peer joined:', heads);
		void loadTodos();
	});

	// Listen for entries being updated
	todoDB.events.on('update', (...args) => {
		const entry = args.find((value) => value?.payload);
		console.log('🔄 Entry updated:', entry);
		if (!applyTodoEntry(entry)) {
			void loadTodos();
			return;
		}

		const { op, key } = entry?.payload ?? {};
		if (op === 'PUT' && key && entry?.hash) {
			scheduleRelayReplicationProof(key, String(entry.hash), getDatabaseAddress(todoDB));
		}
	});
}

// Add a new todo
/**
 * @param {string} text
 * @param {string | null} [assignee=null]
 */
export async function addTodo(text, assignee = null) {
	const todoDB = get(todoDBStore);
	const myPeerId = get(peerIdStore);

	if (!todoDB || !myPeerId) {
		console.error('❌ Database or peer ID not available');
		return { ok: false, error: 'Database is not ready yet.' };
	}

	if (!text || text.trim() === '') {
		console.error('❌ Todo text cannot be empty');
		return { ok: false, error: 'Todo text cannot be empty.' };
	}

	try {
		const todoId = `todo_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
		/** @type {TodoValue} */
		const todo = {
			text: text.trim(),
			completed: false,
			createdBy: myPeerId,
			assignee: assignee,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString()
		};

		const entryHash = String(await todoDB.put(todoId, todo));
		scheduleRelayReplicationProof(todoId, entryHash, getDatabaseAddress(todoDB));
		console.log('✅ Todo added:', todoId);
		return { ok: true };
	} catch (error) {
		// A denied write throws inside OrbitDB's canAppend gate BEFORE anything
		// is appended locally, so nothing shows up as "saved" — surface why.
		console.error('❌ Error adding todo:', error);
		const message = error instanceof Error ? error.message : String(error);
		const denied = /not allowed to write|does not have write access|access denied/i.test(message);
		return {
			ok: false,
			error: denied
				? 'Your identity has no write permission for this list. Ask the owner to add your DID.'
				: `Failed to add todo: ${message}`
		};
	}
}

/** @param {string} todoKey @param {string} entryHash @param {string} dbAddress */
export function scheduleRelayReplicationProof(todoKey, entryHash, dbAddress) {
	if (relayProofsInFlight.has(todoKey)) return;
	if (get(todoReplicationStatusStore)[todoKey] === 'pinned') return;

	relayProofsInFlight.add(todoKey);
	todoReplicationStatusStore.update((statuses) => ({ ...statuses, [todoKey]: 'pending' }));
	void verifyRelayReplication(todoKey, entryHash, dbAddress).finally(() => {
		relayProofsInFlight.delete(todoKey);
	});
}

/**
 * Ask the connected relay to perform a fresh database sync. A green state is only
 * assigned when the relay reports this exact OrbitDB entry as its last local record.
 * @param {string} todoKey
 * @param {string} entryHash
 * @param {string} dbAddress
 */
async function verifyRelayReplication(todoKey, entryHash, dbAddress) {
	// Only these two are final: no later event supplies a hash or an address
	// the caller never had. A relay that is not connected yet is different, and
	// waited for in the loop below (#174).
	if (!entryHash || !dbAddress) {
		console.warn('Relay replication proof skipped:', {
			todoKey,
			reason: !entryHash ? 'missing OrbitDB entry hash' : 'missing OrbitDB database address'
		});
		todoReplicationStatusStore.update((statuses) => ({
			...statuses,
			[todoKey]: 'unavailable'
		}));
		return;
	}

	try {
		for (let attempt = 1; attempt <= RELAY_PROOF_ATTEMPTS; attempt++) {
			// Read every attempt, not once up front: a todo written in the first
			// seconds, before the relay connects, used to go "unavailable" here
			// for good, and nothing asked again once the relay was there.
			const origin = await waitForRelayOrigin(RELAY_ORIGIN_WAIT_MS);
			if (!origin) {
				console.warn('Relay replication proof attempt without a relay:', {
					todoKey,
					attempt,
					reason: 'no connected relay HTTP origin'
				});
				continue;
			}
			const proof = await requestRelayReplicationProof(origin, dbAddress, todoKey, attempt);
			const replicated = proof?.ok === true && proof?.lastRecord?.hash === entryHash;
			if (replicated) {
				console.info('Relay replication proof verified:', { todoKey, entryHash, attempt });
				todoReplicationStatusStore.update((statuses) => ({
					...statuses,
					[todoKey]: 'pinned'
				}));
				return;
			}

			console.warn('Relay replication proof did not include the expected entry:', {
				todoKey,
				attempt,
				expectedEntryHash: entryHash,
				reportedEntryHash: proof?.lastRecord?.hash ?? null,
				relayOk: proof?.ok ?? null,
				entryCount: proof?.entryCount ?? null,
				snapshotSource: proof?.snapshotSource ?? null
			});
		}
		todoReplicationStatusStore.update((statuses) => ({
			...statuses,
			[todoKey]: 'unavailable'
		}));
	} catch (error) {
		console.warn('Relay pinning proof unavailable for todo:', todoKey, error);
		todoReplicationStatusStore.update((statuses) => ({
			...statuses,
			[todoKey]: 'unavailable'
		}));
	}
}

/** @param {string} origin @param {string} dbAddress @param {string} todoKey @param {number} attempt */
async function requestRelayReplicationProof(origin, dbAddress, todoKey, attempt) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 30_000);
	try {
		console.info('Requesting relay replication proof:', {
			todoKey,
			attempt,
			dbAddress,
			endpoint: `${origin}/pinning/sync`
		});
		const responsePromise = fetch(`${origin}/pinning/sync`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ dbAddress }),
			signal: controller.signal
		});

		// The relay may already be subscribed for discovery before OrbitDB installs
		// its heads handler. Re-subscribing here makes OrbitDB perform its native
		// heads exchange while the relay database is open.
		await new Promise((resolve) => setTimeout(resolve, 250));
		const todoDB = get(todoDBStore);
		if (getDatabaseAddress(todoDB) === dbAddress && todoDB?.sync?.stop && todoDB.sync.start) {
			await todoDB.sync.stop();
			await todoDB.sync.start();
		}

		const response = await responsePromise;
		const responseText = await response.text();
		if (!response.ok) {
			throw new Error(
				`HTTP ${response.status}${responseText ? `: ${responseText.slice(0, 500)}` : ''}`
			);
		}
		try {
			return JSON.parse(responseText);
		} catch {
			throw new Error(`Relay returned invalid JSON: ${responseText.slice(0, 500)}`);
		}
	} finally {
		clearTimeout(timeout);
	}
}

// Delete a todo
/**
 * @param {string | number} todoId
 */
export async function deleteTodo(todoId) {
	const todoDB = get(todoDBStore);

	if (!todoDB) {
		console.error('❌ Database not available');
		return false;
	}

	try {
		// If todoId is numeric (array index), we need to find the correct database key
		let actualTodoId = todoId;
		if (typeof todoId === 'number' || !isNaN(parseInt(String(todoId), 10))) {
			const todo = get(todosStore)[parseInt(String(todoId), 10)];
			if (todo?.key) {
				actualTodoId = todo.key;
			}
		}

		// Delete the todo using the correct key
		await todoDB.del(String(actualTodoId));
		todoReplicationStatusStore.update((statuses) => {
			const next = { ...statuses };
			delete next[String(actualTodoId)];
			return next;
		});
		console.log('🗑️ Todo deleted:', todoId, 'actual key:', actualTodoId);

		return true;
	} catch (error) {
		console.error('❌ Error deleting todo:', error);
		return false;
	}
}

// Toggle todo completion status
/**
 * @param {string | number} todoId
 */
export async function toggleTodoComplete(todoId) {
	const todoDB = get(todoDBStore);

	if (!todoDB) {
		console.error('❌ Database not available');
		return false;
	}

	try {
		console.log('🔍 Attempting to toggle todo with ID:', todoId); // Add this debug log

		// If todoId is numeric (array index), we need to find the actual database key
		let actualTodoId = todoId;
		if (typeof todoId === 'number' || !isNaN(parseInt(String(todoId), 10))) {
			const todo = get(todosStore)[parseInt(String(todoId), 10)];
			if (todo?.key) {
				actualTodoId = todo.key;
			}
		}

		const existingTodo = await todoDB.get(String(actualTodoId));

		if (!existingTodo) {
			console.error('❌ Todo not found:', todoId, 'actual ID:', actualTodoId);
			return false;
		}

		// Access the nested value property for the todo data
		const todoData = unwrapTodoValue(existingTodo);
		const currentCompleted = todoData.completed || false;

		const updatedTodo = {
			...todoData,
			completed: !currentCompleted,
			updatedAt: new Date().toISOString()
		};

		const entryHash = String(await todoDB.put(String(actualTodoId), updatedTodo));
		todoReplicationStatusStore.update((statuses) => ({
			...statuses,
			[String(actualTodoId)]: 'pending'
		}));
		void verifyRelayReplication(String(actualTodoId), entryHash, getDatabaseAddress(todoDB));
		console.log('✅ Todo toggled:', todoId, updatedTodo.completed);
		return true;
	} catch (error) {
		console.error('❌ Error toggling todo:', error);
		return false;
	}
}

// Update todo assignee
/**
 * @param {string} todoId
 * @param {string | null} assignee
 */
export async function updateTodoAssignee(todoId, assignee) {
	const todoDB = get(todoDBStore);

	if (!todoDB) {
		console.error('❌ Database not available');
		return false;
	}

	try {
		const existingTodo = await todoDB.get(todoId);
		if (!existingTodo) {
			console.error('❌ Todo not found:', todoId);
			return false;
		}

		// Access the nested value property for the todo data
		const todoData = unwrapTodoValue(existingTodo);

		const updatedTodo = {
			...todoData,
			assignee: assignee,
			updatedAt: new Date().toISOString()
		};

		const entryHash = String(await todoDB.put(todoId, updatedTodo));
		todoReplicationStatusStore.update((statuses) => ({ ...statuses, [todoId]: 'pending' }));
		void verifyRelayReplication(todoId, entryHash, getDatabaseAddress(todoDB));
		console.log('✅ Todo assignee updated:', todoId, assignee);
		return true;
	} catch (error) {
		console.error('❌ Error updating todo assignee:', error);
		return false;
	}
}

// Get todos by assignee
/**
 * @param {string | null} assignee
 */
export function getTodosByAssignee(assignee) {
	return derived(todosStore, ($todos) => $todos.filter((todo) => todo.assignee === assignee));
}

// Get todos by completion status
/**
 * @param {boolean} completed
 */
export function getTodosByStatus(completed) {
	return derived(todosStore, ($todos) => $todos.filter((todo) => todo.completed === completed));
}

// Get todos created by a specific peer
/**
 * @param {string} creatorId
 */
export function getTodosByCreator(creatorId) {
	return derived(todosStore, ($todos) => $todos.filter((todo) => todo.createdBy === creatorId));
}

// Delete the current database
export async function deleteCurrentDatabase() {
	const todoDB = get(todoDBStore);
	const orbitdb = get(orbitdbStore);

	if (!todoDB || !orbitdb) {
		console.error('❌ Database not available');
		return false;
	}

	try {
		console.log('🗑️ Deleting current database...');

		// Close the current database
		await todoDB.drop();
		// console.log('✅ Database closed')

		// Drop the database from OrbitDB
		// await orbitdb.close('todos')
		console.log('✅ Database dropped from OrbitDB');

		// Clear the stores
		setActiveTodoDatabase(null);
		todosStore.set([]);

		console.log('✅ Database recreated successfully');
		return true;
	} catch (error) {
		console.error('❌ Error deleting database:', error);
		return false;
	}
}

// Make the function available globally for browser console access
if (typeof window !== 'undefined') {
	const browserWindow = /** @type {Window & typeof globalThis & {
	 *   deleteCurrentDatabase?: typeof deleteCurrentDatabase,
	 *   forceReloadTodos?: typeof loadTodos,
	 *   loadTodoDatabase?: typeof loadTodoDatabase,
	 *   getTodoDatabaseAddress?: () => string,
	 *   getTodoDatabasePeerCount?: () => number,
	 *   getTodoCount?: () => number,
	 *   getTodoLogSummary?: () => Promise<{ entries: number, unreadable: number }>
	 * }} */ (window);

	browserWindow.deleteCurrentDatabase = deleteCurrentDatabase;
	browserWindow.forceReloadTodos = loadTodos;
	browserWindow.loadTodoDatabase = loadTodoDatabase;
	browserWindow.getTodoDatabaseAddress = () => getDatabaseAddress(get(todoDBStore));
	browserWindow.getTodoDatabasePeerCount = () => get(todoDBStore)?.peers?.size ?? 0;
	browserWindow.getTodoCount = () => get(todosCountStore);
	// How much of the active list this reader holds and how much of it is sealed
	// under a key it does not have. On screen both look like "no todo"; a test
	// that wants to tell "not replicated" from "replicated and unreadable" asks
	// here.
	//
	// Unreadable is anything that is not a todo operation: a `SEALED` stand-in
	// where the list is open with keys, and the sealed payload itself where it
	// is open without any (./entry-encryption.js).
	browserWindow.getTodoLogSummary = async () => {
		const entries = (await get(todoDBStore)?.log?.values?.()) ?? [];
		const isTodoOperation = (/** @type {any} */ entry) =>
			entry?.payload?.op === 'PUT' || entry?.payload?.op === 'DEL';
		return {
			entries: entries.length,
			unreadable: entries.filter((entry) => !isTodoOperation(entry)).length
		};
	};
	console.log('🔧 deleteCurrentDatabase function is now available in browser console');
}
