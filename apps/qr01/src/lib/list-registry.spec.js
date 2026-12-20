import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import {
	listRegistryStore,
	openListRegistry,
	rememberList,
	resetListRegistry
} from './list-registry.js';

/**
 * The registry between "open" and "read".
 *
 * A start opens the registry in the background and, a moment later, the list
 * named in the address bar. The database is open before its entries are in the
 * store, and whoever was handed it in between asked a store that was still
 * empty. The database is faked; what is measured is when it is handed out and
 * what is written to it.
 */
const ADDRESS = '/orbitdb/zdpuOwnList';
const OWN = Object.freeze({ address: ADDRESS, name: 'groceries', role: 'owner', createdAt: 1 });

/**
 * An OrbitDB whose registry holds `entries` and reads them only when told to.
 *
 * @param {Array<{ address: string, name: string, role: string, createdAt: number }>} entries
 */
function orbitdbReadingOnDemand(entries) {
	const records = new Map(entries.map((entry) => [entry.address, entry]));
	/** @type {() => void} */
	let finishReading = () => {};
	const reading = new Promise((resolve) => (finishReading = () => resolve(undefined)));
	/** @type {() => void} */
	let startedReading = () => {};
	const readStarted = new Promise((resolve) => (startedReading = () => resolve(undefined)));

	const registry = {
		all: async () => {
			startedReading();
			await reading;
			return [...records].map(([key, value]) => ({ key, value }));
		},
		get: async (/** @type {string} */ key) => records.get(key),
		put: async (/** @type {string} */ key, /** @type {any} */ value) =>
			void records.set(key, value),
		del: async (/** @type {string} */ key) => void records.delete(key),
		events: { on: () => {} },
		sync: { stop: async () => {}, start: async () => {} }
	};

	return {
		orbitdb: {
			identity: { id: 'did:key:z6MkTest' },
			identities: { sign: async () => 'a-signature' },
			open: async () => registry
		},
		records,
		readStarted,
		finishReading
	};
}

/** Long enough for anything that is not waiting for the read to settle. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('list registry, while it is being read', () => {
	beforeEach(() => {
		resetListRegistry();
		vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	it('is handed out only once its entries are in the store', async () => {
		const { orbitdb, readStarted, finishReading } = orbitdbReadingOnDemand([OWN]);
		void openListRegistry(orbitdb);
		await readStarted;

		let handedOut = false;
		const second = openListRegistry(orbitdb).then(() => (handedOut = true));
		await aMoment();

		expect(handedOut).toBe(false);
		expect(get(listRegistryStore)).toEqual([]);

		finishReading();
		await second;
		expect(get(listRegistryStore)).toEqual([OWN]);
	});

	it('keeps a list of your own yours when it is opened by address meanwhile', async () => {
		const { orbitdb, records, readStarted, finishReading } = orbitdbReadingOnDemand([OWN]);
		void openListRegistry(orbitdb);
		await readStarted;

		// What opening by address records: the role of somebody who was handed
		// an address. The registry knows better, once it has been read.
		const remembered = rememberList(orbitdb, { address: ADDRESS, name: OWN.name, role: 'guest' });
		await aMoment();
		finishReading();
		await remembered;

		expect(records.get(ADDRESS)).toEqual(OWN);
	});

	it("keeps the name you gave a list of your own when it is recorded as a guest's", async () => {
		const { orbitdb, records, finishReading } = orbitdbReadingOnDemand([OWN]);
		finishReading();

		// What the anonymous registry held, carried across when the passkey
		// came back: the database's name, and the role of a guest.
		await rememberList(orbitdb, {
			address: ADDRESS,
			name: 'groceries-mwunbvow-afwafg',
			role: 'guest'
		});

		expect(records.get(ADDRESS)).toEqual(OWN);
	});
});
