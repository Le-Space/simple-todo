import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';

/**
 * The start of a device that has never seen this passkey: its registry is
 * empty when the start looks, and fills from the relay later. Everything the
 * home list leans on is replaced, so what is measured is only when it opens.
 */
const fake = vi.hoisted(() => ({
	/** @type {any} */ stores: null,
	version: 0,
	/** @type {Map<string, string>} */ memory: new Map()
}));

vi.mock('./db-actions.js', async () => {
	const { writable: store } = await import('svelte/store');
	fake.stores = {
		orbitdb: store({ identity: { id: 'did:key:z-owner' } }),
		active: store({ kind: 'shared', name: 'three-words', address: '/orbitdb/shared' }),
		pending: store(false)
	};
	/** @param {string} address @param {string} name */
	const open = (address, name) => {
		fake.version += 1;
		fake.stores.pending.set(false);
		fake.stores.active.set({ kind: 'private', name, address });
	};
	return {
		orbitdbStore: fake.stores.orbitdb,
		activeListStore: fake.stores.active,
		homeListPendingStore: fake.stores.pending,
		currentListVersion: () => fake.version,
		loadTodoDatabase: vi.fn(async (address, { unlessSwitchedSince } = {}) => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			if (unlessSwitchedSince !== undefined && fake.version !== unlessSwitchedSince) {
				return { address, count: 0, superseded: true };
			}
			open(address, 'Home');
			return { address, count: 1 };
		}),
		createPrivateTodoList: vi.fn(async (name) => {
			open('/orbitdb/new-list', name);
			return { address: '/orbitdb/new-list', name };
		}),
		/** for the tests: somebody opens another list */
		openSomethingElse: () => open('/orbitdb/elsewhere', 'Elsewhere')
	};
});

vi.mock('./list-registry.js', async () => {
	const { writable: store } = await import('svelte/store');
	return {
		listRegistryStore: store([]),
		openListRegistry: vi.fn(async () => ({}))
	};
});

vi.mock('@simple-todo/todo/browser-memory.js', () => ({
	recall: (/** @type {string} */ key) => fake.memory.get(key) ?? null,
	remember: (/** @type {string} */ key, /** @type {string} */ value) => fake.memory.set(key, value)
}));

vi.mock('./i18n/index.js', () => ({ translate: (/** @type {string} */ key) => key }));

const { openHomeList, homeListSearchingStore, REGISTRY_WAIT_MS } = await import('./home-list.js');
const dbActions = /** @type {any} */ (await import('./db-actions.js'));
const { listRegistryStore } = await import('./list-registry.js');

const OLD_HOME = '/orbitdb/old-home';
/** @type {{ address: string, name: string, role: 'owner' | 'guest', createdAt: number }} */
const ownerEntry = { address: OLD_HOME, name: 'Home', role: 'owner', createdAt: 1 };

/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('openHomeList on a device whose registry arrives after the start', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		fake.memory.clear();
		fake.version = 0;
		fake.stores.pending.set(false);
		fake.stores.active.set({ kind: 'shared', name: 'three-words', address: '/orbitdb/shared' });
		listRegistryStore.set([]);
	});

	it('opens the old home list as soon as the registry names it, with nobody writing', async () => {
		const start = await openHomeList('Home');
		expect(start.pending).toBe(true);
		expect(get(fake.stores.pending)).toBe(true);

		listRegistryStore.set([ownerEntry]);
		await wait(50);

		expect(dbActions.loadTodoDatabase).toHaveBeenCalledWith(OLD_HOME, { unlessSwitchedSince: 0 });
		expect(get(fake.stores.active).address).toBe(OLD_HOME);
		expect(get(fake.stores.pending)).toBe(false);
		expect(fake.memory.get('simpleTodo.homeList.did:key:z-owner')).toBe(OLD_HOME);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();
	});

	it('leaves a list opened meanwhile on screen', async () => {
		await openHomeList('Home');
		dbActions.openSomethingElse();
		listRegistryStore.set([ownerEntry]);
		await wait(50);

		expect(dbActions.loadTodoDatabase).not.toHaveBeenCalled();
		expect(get(fake.stores.active).address).toBe('/orbitdb/elsewhere');
	});

	it('puts a first todo written while the old list opens into that list, not a new one', async () => {
		await openHomeList('Home');
		listRegistryStore.set([ownerEntry]);
		// The first todo arrives before loadTodoDatabase has finished.
		const atFirstTodo = await openHomeList('Home', { create: true });

		expect(atFirstTodo.address).toBe(OLD_HOME);
		expect(atFirstTodo.created).toBe(false);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();
		expect(dbActions.loadTodoDatabase).toHaveBeenCalledTimes(1);
	});

	it('still makes a new list at the first todo when the registry names none', async () => {
		await openHomeList('Home');
		const atFirstTodo = await openHomeList('Home', { create: true });

		expect(atFirstTodo.created).toBe(true);
		expect(atFirstTodo.address).toBe('/orbitdb/new-list');
		// The watch from the start is over: a registry entry now opens nothing.
		listRegistryStore.set([ownerEntry]);
		await wait(50);
		expect(dbActions.loadTodoDatabase).not.toHaveBeenCalled();
	});
});

/**
 * #175: the first todo of an identity restored from an existing passkey, on a
 * device whose registry has not arrived yet. It waits up to REGISTRY_WAIT_MS
 * for the registry to name a list of its own; a passkey made here does not.
 * The clock is faked, so the wait is measured, not slept through.
 */
describe('the first todo of a restored identity before the registry arrives (#175)', () => {
	/** @type {boolean[]} */
	let searching = [];
	/** @type {() => void} */
	let stopRecording = () => {};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		fake.memory.clear();
		fake.version = 0;
		fake.stores.pending.set(false);
		fake.stores.active.set({ kind: 'shared', name: 'three-words', address: '/orbitdb/shared' });
		listRegistryStore.set([]);
		searching = [];
		stopRecording = homeListSearchingStore.subscribe((value) => searching.push(value));
	});

	afterEach(() => {
		stopRecording();
		vi.useRealTimers();
	});

	/** How often a wait began: the store going from false to true. */
	const waitsBegun = () => searching.filter((value, i) => value && !searching[i - 1]).length;

	it('waits for the registry and goes into the list it names', async () => {
		await openHomeList('Home');
		const atFirstTodo = openHomeList('Home', { create: true, restored: true });

		// About when the registry arrived in the measured runs: still waiting.
		await vi.advanceTimersByTimeAsync(5_500);
		expect(get(homeListSearchingStore)).toBe(true);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();

		listRegistryStore.set([ownerEntry]);
		await vi.advanceTimersByTimeAsync(50);
		const result = await atFirstTodo;

		expect(result).toMatchObject({ address: OLD_HOME, created: false });
		expect(get(fake.stores.active).address).toBe(OLD_HOME);
		expect(get(fake.stores.pending)).toBe(false);
		expect(get(homeListSearchingStore)).toBe(false);
		expect(fake.memory.get('simpleTodo.homeList.did:key:z-owner')).toBe(OLD_HOME);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();
		expect(dbActions.loadTodoDatabase).toHaveBeenCalledTimes(1);
	});

	it('makes a new list once the wait is over and the registry has named none', async () => {
		await openHomeList('Home');
		const atFirstTodo = openHomeList('Home', { create: true, restored: true });

		await vi.advanceTimersByTimeAsync(REGISTRY_WAIT_MS - 1);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();
		expect(get(homeListSearchingStore)).toBe(true);

		await vi.advanceTimersByTimeAsync(1);
		const result = await atFirstTodo;

		expect(result).toMatchObject({ address: '/orbitdb/new-list', created: true });
		expect(dbActions.createPrivateTodoList).toHaveBeenCalledTimes(1);
		expect(get(homeListSearchingStore)).toBe(false);
		// The wait is over: a registry entry now opens nothing.
		listRegistryStore.set([ownerEntry]);
		await vi.advanceTimersByTimeAsync(50);
		expect(dbActions.loadTodoDatabase).not.toHaveBeenCalled();
	});

	it('makes the list at once for a passkey made here, without waiting', async () => {
		await openHomeList('Home');
		const atFirstTodo = openHomeList('Home', { create: true, restored: false });
		// No time passes: a wait would leave this unresolved.
		await vi.advanceTimersByTimeAsync(0);
		const result = await atFirstTodo;

		expect(result).toMatchObject({ address: '/orbitdb/new-list', created: true });
		expect(dbActions.createPrivateTodoList).toHaveBeenCalledTimes(1);
		expect(waitsBegun()).toBe(0);
	});

	it('puts a second todo written during the wait into the same list: one wait, one list', async () => {
		await openHomeList('Home');
		const first = openHomeList('Home', { create: true, restored: true });
		await vi.advanceTimersByTimeAsync(1_000);
		const second = openHomeList('Home', { create: true, restored: true });
		await vi.advanceTimersByTimeAsync(REGISTRY_WAIT_MS);

		const [one, two] = await Promise.all([first, second]);
		expect(one.address).toBe('/orbitdb/new-list');
		expect(two.address).toBe(one.address);
		expect(waitsBegun()).toBe(1);
		expect(dbActions.createPrivateTodoList).toHaveBeenCalledTimes(1);
	});

	it('puts a second todo into the list the registry names, opened once', async () => {
		await openHomeList('Home');
		const first = openHomeList('Home', { create: true, restored: true });
		await vi.advanceTimersByTimeAsync(1_000);
		const second = openHomeList('Home', { create: true, restored: true });
		listRegistryStore.set([ownerEntry]);
		await vi.advanceTimersByTimeAsync(50);

		const [one, two] = await Promise.all([first, second]);
		expect(one.address).toBe(OLD_HOME);
		expect(two.address).toBe(OLD_HOME);
		expect(waitsBegun()).toBe(1);
		expect(dbActions.loadTodoDatabase).toHaveBeenCalledTimes(1);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();
	});

	it('ends the wait when another list is opened, and makes no list nobody would see', async () => {
		await openHomeList('Home');
		const atFirstTodo = openHomeList('Home', { create: true, restored: true });
		await vi.advanceTimersByTimeAsync(1_000);
		dbActions.openSomethingElse();
		await vi.advanceTimersByTimeAsync(0);
		const result = await atFirstTodo;

		expect(result).toMatchObject({ address: '/orbitdb/elsewhere', superseded: true });
		expect(get(homeListSearchingStore)).toBe(false);
		expect(dbActions.createPrivateTodoList).not.toHaveBeenCalled();
		expect(dbActions.loadTodoDatabase).not.toHaveBeenCalled();
	});
});
