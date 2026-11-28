/**
 * escrow01: the private start. Without a link, the start ends in a list of
 * one's own rather than in the shared three-word list, because delegation and
 * budgets exist only on a private list (#140).
 *
 * Moved here from db-actions.js as it was. The store that says a home list is
 * still to be made, `homeListPendingStore`, stays there: opening any list
 * clears it, and db-actions.js is where lists are opened.
 */
import { get, writable } from 'svelte/store';
import { recall, remember } from '@simple-todo/todo/browser-memory.js';
import { listRegistryStore, openListRegistry } from './list-registry.js';
import { translate } from './i18n/index.js';
import {
	activeListStore,
	createPrivateTodoList,
	currentListVersion,
	homeListPendingStore,
	loadTodoDatabase,
	orbitdbStore
} from './db-actions.js';

const HOME_LIST_KEY = 'simpleTodo.homeList';

/**
 * How long the first todo of a restored identity waits for the registry to
 * name a list of its own before it makes one (#175, user decision 28.11.2026).
 * Measured on 27.11.2026 (main e400756, 3 local runs), the registry reached a
 * device that had never seen the passkey ~5.5 s after the start.
 */
export const REGISTRY_WAIT_MS = 10_000;

/**
 * True while the first todo waits for the registry to name a list of one's
 * own ({@link REGISTRY_WAIT_MS}). The page says so, so the wait is not silent.
 */
export const homeListSearchingStore = writable(false);

/**
 * escrow01: the list someone starts in when no link brings one.
 *
 * Delegation and budgets exist only on a list with the delegation controller,
 * and the shared three-word list cannot have one -- everybody may write there.
 * So a first visit opened the one list where this chapter's feature is not,
 * and nothing said where it was. The start now lands in a private list of
 * one's own: the one this identity started in before, or the newest list it
 * owns, or a new one.
 *
 * The shared list is not closed for this: it was opened first, as before, and
 * stays open for whoever arrives with the same three words, and for "Open this
 * list" in the lists tab (`openSharedList` in db-actions.js). Until then the
 * page offers neither its words nor its link: they are not where the next
 * todo goes.
 *
 * Runs in the background after the start, so anything opened meanwhile -- a
 * list by address, another shared list -- wins: the home list is then made or
 * found, but not put on screen.
 *
 * @param {string} name for a list created here
 * @param {{ create?: boolean, restored?: boolean }} [options] `create`: make
 *   the list if there is none yet. Without it, an identity with no list of its
 *   own is left with {@link homeListPendingStore} set, and the first todo makes
 *   the list -- unless the registry names one first
 *   ({@link openWhenTheRegistryNamesOne}). `restored`, with `create`: the
 *   identity came from an existing passkey, so its lists may exist elsewhere
 *   and the registry may still be on its way here. It is given
 *   {@link REGISTRY_WAIT_MS} to name one before a new list is made (#175).
 * @returns {Promise<HomeList>}
 */
export async function openHomeList(name, { create = false, restored = false } = {}) {
	if (!create) return findHomeList(name, { create, restored: false });
	// One at a time: a second todo while the first one's list is still looked
	// for, or still being made, goes into that list -- it neither starts a
	// second wait nor makes a second list.
	makingHomeList ??= findHomeList(name, { create, restored }).finally(() => {
		makingHomeList = null;
	});
	return makingHomeList;
}

/**
 * @typedef {{ address: string, name: string, created: boolean, superseded?: boolean, pending?: boolean }} HomeList
 */

/** @type {Promise<HomeList> | null} */
let makingHomeList = null;

/**
 * @param {string} name
 * @param {{ create: boolean, restored: boolean }} options
 * @returns {Promise<HomeList>}
 */
async function findHomeList(name, { create, restored }) {
	const orbitdb = get(orbitdbStore);
	if (!orbitdb) throw new Error(translate('errors.orbitdbNotReady'));
	stopWatchingRegistry?.();
	// The first todo while the registry's list is being opened: it goes there,
	// not into a list made beside it.
	if (openingFromRegistry) {
		await openingFromRegistry;
		if (!get(homeListPendingStore)) {
			const active = get(activeListStore);
			return { address: active.address, name: active.name, created: false };
		}
	}
	const unlessSwitchedSince = currentListVersion();
	// Per identity: a second passkey on this device has lists of its own, and an
	// anonymous identity cannot write to the list an earlier one made.
	const key = `${HOME_LIST_KEY}.${orbitdb.identity?.id ?? ''}`;

	// The registry first, so a list opened below is recognised as one's own.
	let registryOpen = false;
	try {
		await openListRegistry(orbitdb);
		registryOpen = true;
	} catch (error) {
		console.warn('List registry unavailable:', error);
	}

	const remembered = recall(key);
	if (remembered) {
		try {
			const { address, superseded } = await loadTodoDatabase(remembered, { unlessSwitchedSince });
			return { address, name: get(activeListStore).name, created: false, superseded };
		} catch (error) {
			console.warn('The list this identity started in could not be opened:', error);
		}
	}

	const owned = get(listRegistryStore).find((entry) => entry.role === 'owner');
	if (owned) {
		try {
			const { address, superseded } = await loadTodoDatabase(owned.address, {
				unlessSwitchedSince
			});
			remember(key, address);
			return { address, name: owned.name, created: false, superseded };
		} catch (error) {
			console.warn('The newest own list could not be opened:', error);
		}
	}

	if (!create) {
		// None yet. It is made with the first todo (`create: true`), not now: a
		// database made at start costs every visitor who only looks one empty
		// list, and the relay one manifest to chase for every such visitor --
		// measured, that load is what kept it from holding the lists people did
		// write to. Until then the start shows where the first todo will go.
		if (currentListVersion() === unlessSwitchedSince) {
			homeListPendingStore.set(true);
			openWhenTheRegistryNamesOne(key, unlessSwitchedSince);
		}
		return { address: '', name, created: false, pending: true };
	}

	// #175: a restored identity on a device that has not received its registry
	// yet looks, above, exactly like one with no list at all -- and a list made
	// now would be a second home list beside the one the registry is about to
	// name. So it waits for the registry, for a while. A passkey made here has
	// no list anywhere and does not wait.
	if (restored && registryOpen) {
		const named = await ownListFromRegistry(unlessSwitchedSince);
		if (named) {
			try {
				const { address, superseded } = await loadTodoDatabase(named.address, {
					unlessSwitchedSince
				});
				remember(key, address);
				return { address, name: named.name, created: false, superseded };
			} catch (error) {
				console.warn('The list the registry names could not be opened:', error);
			}
		} else if (currentListVersion() !== unlessSwitchedSince) {
			// Another list was opened during the wait. It is on screen, the home
			// list is no longer to come, and a list made now nobody would see.
			const active = get(activeListStore);
			return { address: active.address, name: active.name, created: false, superseded: true };
		}
	}

	const created = await createPrivateTodoList(name, { unlessSwitchedSince });
	remember(key, created.address);
	homeListPendingStore.set(false);
	return { ...created, created: true };
}

/**
 * The newest list this identity owns, once the registry names one -- or null
 * after {@link REGISTRY_WAIT_MS}, or as soon as another list is opened.
 * {@link homeListSearchingStore} is set for as long as it waits.
 *
 * @param {number} unlessSwitchedSince the list version the wait began with
 * @returns {Promise<{ address: string, name: string } | null>}
 */
function ownListFromRegistry(unlessSwitchedSince) {
	return new Promise((resolve) => {
		/** @type {Array<() => void>} */
		const unsubscribers = [];
		let settled = false;
		/** @param {{ address: string, name: string } | null} entry */
		const settle = (entry) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
			homeListSearchingStore.set(false);
			resolve(entry);
		};
		const timer = setTimeout(() => settle(null), REGISTRY_WAIT_MS);
		homeListSearchingStore.set(true);
		unsubscribers.push(
			listRegistryStore.subscribe((entries) => {
				const owned = entries.find((entry) => entry.role === 'owner');
				if (owned) settle(owned);
			})
		);
		// Opening any list clears the pending flag, after it has counted the
		// list version up.
		unsubscribers.push(
			homeListPendingStore.subscribe(() => {
				if (currentListVersion() !== unlessSwitchedSince) settle(null);
			})
		);
		// A store calls back as it is subscribed to, before handing out its
		// unsubscribe: a wait that ended right there is cleaned up here.
		if (settled) for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
	});
}

/** @type {(() => void) | null} */
let stopWatchingRegistry = null;
/** @type {Promise<void> | null} */
let openingFromRegistry = null;

/**
 * A device that has never seen this passkey starts with an empty registry:
 * nothing of it is kept here, so its entries come from the relay, some
 * seconds after the start has looked (list-registry.js). The start then found
 * no list of its own and said the home list was still to come, and only the
 * first todo looked again -- so the home list stayed "to come" for as long as
 * nobody wrote (~45 s and more, measured 26.11.2026), and a todo written
 * before the registry arrived went into a new list beside the old one.
 *
 * Now the home list opens as soon as the registry names a list this identity
 * owns, while it is still to come: opening anything else clears
 * {@link homeListPendingStore}, and with it this watch.
 *
 * @param {string} key where this identity's home list is remembered
 * @param {number} unlessSwitchedSince the list version the start saw
 */
function openWhenTheRegistryNamesOne(key, unlessSwitchedSince) {
	/** @type {Array<() => void>} */
	const unsubscribers = [];
	let stopped = false;
	const stop = () => {
		stopped = true;
		for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
		if (stopWatchingRegistry === stop) stopWatchingRegistry = null;
	};
	stopWatchingRegistry = stop;

	unsubscribers.push(
		homeListPendingStore.subscribe((pending) => {
			if (!pending) stop();
		})
	);
	unsubscribers.push(
		listRegistryStore.subscribe((entries) => {
			if (stopped) return;
			const owned = entries.find((entry) => entry.role === 'owner');
			if (!owned) return;
			stop();
			openingFromRegistry = loadTodoDatabase(owned.address, { unlessSwitchedSince })
				.then(({ address, superseded }) => {
					if (!superseded) remember(key, address);
				})
				.catch((error) => {
					console.warn('The list the registry names could not be opened:', error);
				})
				.finally(() => {
					openingFromRegistry = null;
				});
		})
	);
	// A store calls back as it is subscribed to, before handing out its
	// unsubscribe: a watch that ended right there is ended here.
	if (stopped) stop();
}
