import { accessControllerKeepingLogsInMemory } from '@simple-todo/todo/keep-logs-in-memory.js';
import { createLogStorages } from '@simple-todo/todo/storage-mode.js';
import { writable, get } from 'svelte/store';
import { OrbitDBAccessController } from '@orbitdb/core';
import { vaultRegistryAddress } from './list-vault.js';

/**
 * The list registry (acl01, issue #114).
 *
 * Which lists you own is itself data, so it lives in its own OrbitDB database
 * rather than in localStorage: it then replicates with the identity, and the
 * same passkey on a second device finds the same lists.
 *
 * ## Why the name is derived from a signature
 *
 * OrbitDB's access controller governs *append*, not read. Anyone who knows an
 * address can replicate and read it. A registry named after the identity — say
 * `todo-lists-${identity.id}` — would therefore be derivable by anyone who has
 * seen your DID, and your DID is attached to every todo you write. That would
 * turn "someone must hand you the address" into "anyone who saw one of your
 * entries can enumerate and read every list you own".
 *
 * Instead the name is derived from a signature the identity produces over a
 * fixed domain string. Ed25519 signatures are deterministic (RFC 8032), so the
 * same identity always derives the same name, on any device, with no extra
 * storage — while nobody without the private key can compute it.
 *
 * The registry itself is still world-readable to anyone who obtains its
 * address. It hides *which* registry is yours, not its contents.
 *
 * ## A second passkey reads the first one's registry
 *
 * The same signature is what a second passkey cannot make: it has another
 * identity, so it would derive another name and an empty registry. The lists'
 * vault (list-vault.js) therefore carries the registry's address, written in
 * when the vault is made, and whoever opens the vault opens that registry by
 * address. Only the identity that made it writes to it; the second passkey
 * reads the lists and records none.
 */

const DOMAIN = 'simple-todo/list-registry/v1';

/**
 * `sealed`: the list's entries are sealed under the lists' key (list-vault.js),
 * so opening it needs the vault. Absent on every list from before.
 *
 * @typedef {{ address: string, name: string, role: 'owner' | 'guest', createdAt: number, sealed?: boolean }} ListEntry
 */

/** Lists known to this identity, newest first. */
export const listRegistryStore = writable(/** @type {ListEntry[]} */ ([]));

/** True once the registry database is open; the UI hides the switcher until then. */
export const listRegistryReadyStore = writable(false);

/**
 * The derived database name. Surfaced so the property this whole design rests
 * on — that the name is not derivable from the public DID — is observable, and
 * therefore testable. It is your own name in your own browser; nothing about
 * exposing it here weakens the guarantee.
 */
export const listRegistryNameStore = writable('');

/** @type {any} */
let registryDB = null;
/** @type {Promise<any> | null} */
let opening = null;
/** False for the registry a second passkey reads: only its maker writes there. */
let registryWritable = true;

/**
 * Derive the registry's database name for this identity.
 *
 * @param {any} orbitdb
 * @returns {Promise<string>}
 */
export async function deriveRegistryName(orbitdb) {
	const identities = orbitdb?.identities;
	const identity = orbitdb?.identity;
	if (!identities?.sign || !identity) {
		throw new Error('Cannot derive the registry name without a signing identity.');
	}

	const signature = await identities.sign(identity, DOMAIN);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(signature)));
	const hex = Array.from(new Uint8Array(digest))
		.slice(0, 16)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
	return `list-registry-${hex}`;
}

/**
 * Open (or create) this identity's registry. Safe to call repeatedly; the
 * database is opened once and reused, and concurrent callers share the same
 * in-flight promise.
 *
 * @param {any} orbitdb
 */
export async function openListRegistry(orbitdb) {
	// The open under way first, the open registry second. `registryDB` is set
	// before the registry has been read into the store -- `refreshRegistry`
	// reads it from there -- so a caller handed the database in that gap asked a
	// store that was still empty, and `rememberList` then took a list of your
	// own for one it had never seen: role `guest`, created just now.
	if (opening) return opening;
	if (registryDB) return registryDB;

	opening = (async () => {
		const named = vaultRegistryAddress();
		const db = named
			? await orbitdb.open(named, {
					type: 'keyvalue',
					sync: true,
					...(await createLogStorages())
				})
			: await openOwnRegistry(orbitdb);
		listRegistryNameStore.set(db.name ?? '');
		console.log(`📇 list registry: ${db.name}${named ? ' (from the vault)' : ''}`);
		registryWritable = !named || (await mayWrite(db, orbitdb.identity.id));
		registryDB = db;
		db.events.on('update', () => {
			void refreshRegistry();
		});
		await refreshRegistry();
		listRegistryReadyStore.set(true);
		// Nothing persists locally in this chapter — Helia runs in memory — so
		// after a reload the entries have to come back from the relay. The first
		// heads exchange is routinely lost when a peer opens a database it has no
		// entries for, which shows up as a database that is connected but empty.
		// A bounded sync restart re-triggers it; this is the same workaround the
		// todo lists need.
		void recoverEntriesFromPeers(db);
		return db;
	})().finally(() => {
		opening = null;
	});

	return opening;
}

/**
 * This identity's own registry, under the name only it can derive.
 *
 * @param {any} orbitdb
 */
async function openOwnRegistry(orbitdb) {
	const name = await deriveRegistryName(orbitdb);
	return orbitdb.open(name, {
		type: 'keyvalue',
		create: true,
		sync: true,
		AccessController: accessControllerKeepingLogsInMemory(
			OrbitDBAccessController({ write: [orbitdb.identity.id] })
		),
		// Memory-only when that is what was chosen: the registry is a database
		// like any other, and its log defaults to LevelStorage.
		...(await createLogStorages())
	});
}

/**
 * Whether this identity is among a registry's writers.
 *
 * @param {any} db
 * @param {string} id
 */
async function mayWrite(db, id) {
	try {
		const capabilities = await db.access?.capabilities?.();
		return Array.from(capabilities?.write ?? []).some((writer) => writer === id || writer === '*');
	} catch {
		return false;
	}
}

/** The open registry's address, or '' before it is open. */
export function listRegistryAddress() {
	return registryDB?.address?.toString?.() ?? '';
}

/**
 * Re-ask peers for the registry's history when the local copy came up empty.
 * Gives up quietly: an empty registry is a legitimate state for a new identity.
 *
 * @param {any} db
 */
async function recoverEntriesFromPeers(db) {
	for (let attempt = 0; attempt < 3; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 4000));
		if (get(listRegistryStore).length) return;
		try {
			await db.sync?.stop?.();
			await db.sync?.start?.();
		} catch (error) {
			console.warn('registry sync restart failed:', error);
			return;
		}
		await refreshRegistry();
	}
}

/** Re-read the registry into the store. */
async function refreshRegistry() {
	if (!registryDB) return;
	const records = await registryDB.all();
	const entries = records
		.map((/** @type {any} */ record) => (record && 'value' in record ? record.value : record))
		.filter((/** @type {any} */ entry) => entry && typeof entry.address === 'string');
	entries.sort(
		(/** @type {ListEntry} */ a, /** @type {ListEntry} */ b) =>
			(b.createdAt ?? 0) - (a.createdAt ?? 0)
	);
	listRegistryStore.set(entries);
}

/**
 * Record a list. Keyed by address, so re-opening a list you already know
 * updates the entry instead of duplicating it.
 *
 * @param {any} orbitdb
 * @param {{ address: string, name: string, role: 'owner' | 'guest', sealed?: boolean }} entry
 */
export async function rememberList(orbitdb, { address, name, role, sealed }) {
	if (!address) return;
	const db = await openListRegistry(orbitdb);
	// A second passkey reads the lists of the passkey that made them and records
	// none: the registry is that identity's (see above).
	if (!registryWritable) return;
	const known = get(listRegistryStore).find((e) => e.address === address);
	/** @type {ListEntry} */
	const value = {
		address,
		// Keep the name we already had if the caller has none — a guest opening a
		// list by address knows no name for it.
		name: name || known?.name || '',
		role: known?.role === 'owner' ? 'owner' : role,
		createdAt: known?.createdAt ?? Date.now(),
		// Once sealed, always: a later visit by address knows nothing about it.
		...(sealed || known?.sealed ? { sealed: true } : {})
	};
	await db.put(address, value);
	await refreshRegistry();
}

/**
 * Drop a list from the registry. The database itself is untouched — this only
 * removes it from your list of lists.
 *
 * @param {any} orbitdb
 * @param {string} address
 */
export async function forgetList(orbitdb, address) {
	const db = await openListRegistry(orbitdb);
	if (!registryWritable) {
		throw new Error('These lists belong to the passkey that made them; only it can forget one.');
	}
	await db.del(address);
	await refreshRegistry();
}

/** Drop the cached handle; used when the OrbitDB instance goes away. */
export function resetListRegistry() {
	registryDB = null;
	opening = null;
	registryWritable = true;
	listRegistryStore.set([]);
	listRegistryReadyStore.set(false);
	listRegistryNameStore.set('');
}
