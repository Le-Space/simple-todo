import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { relayHttpStatusStore } from '@simple-todo/net/relay-status.js';
import { scheduleRelayReplicationProof, todoReplicationStatusStore } from './relay-proof.js';

/**
 * #174: a todo written before the browser has a relay. The relay's answer is
 * faked; what is measured is when the proof asks and what the mark says.
 */
const ORIGIN = 'http://relay.test:4911';
const DB = '/orbitdb/zdpuTestList';
const NO_RELAY = { origin: '', peerId: '' };
const RELAY = { origin: ORIGIN, peerId: '12D3KooWRelay' };

/** @param {string} todoKey */
const statusOf = (todoKey) => get(todoReplicationStatusStore)[todoKey];

/** @param {string | null} lastHash the entry the relay reports as its last one */
function relayAnswering(lastHash) {
	return vi.fn(async () => ({
		ok: true,
		status: 200,
		text: async () => JSON.stringify({ ok: true, lastRecord: { hash: lastHash } })
	}));
}

let todoCount = 0;
/** A todo key of its own per test: the proof keeps its in-flight set per module. */
const nextTodo = () => `todo_${++todoCount}`;

describe('relay replication proof', () => {
	/** @type {ReturnType<typeof vi.fn>} */
	let resubscribe;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, 'info').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		resubscribe = vi.fn(async () => {});
		relayHttpStatusStore.set(NO_RELAY);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		relayHttpStatusStore.set(NO_RELAY);
	});

	it('stays pending without a relay and proves the todo once the relay connects', async () => {
		const fetch = relayAnswering('hash-a');
		vi.stubGlobal('fetch', fetch);
		const todo = nextTodo();

		scheduleRelayReplicationProof(todo, 'hash-a', DB, resubscribe);
		await vi.advanceTimersByTimeAsync(4_800);

		expect(statusOf(todo)).toBe('pending');
		expect(fetch).not.toHaveBeenCalled();

		relayHttpStatusStore.set(RELAY);
		await vi.advanceTimersByTimeAsync(250);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(
			`${ORIGIN}/pinning/sync`,
			expect.objectContaining({ method: 'POST', body: JSON.stringify({ dbAddress: DB }) })
		);
		expect(resubscribe).toHaveBeenCalledWith(DB);
		expect(statusOf(todo)).toBe('pinned');
	});

	it('goes unavailable only after the attempt limit when no relay ever comes', async () => {
		const fetch = relayAnswering('hash-b');
		vi.stubGlobal('fetch', fetch);
		const todo = nextTodo();

		scheduleRelayReplicationProof(todo, 'hash-b', DB, resubscribe);
		// Three attempts, each waiting 30 s for a relay.
		await vi.advanceTimersByTimeAsync(89_999);
		expect(statusOf(todo)).toBe('pending');

		await vi.advanceTimersByTimeAsync(1);
		expect(statusOf(todo)).toBe('unavailable');
		expect(fetch).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);

		// Over is over: a relay that connects afterwards changes nothing.
		relayHttpStatusStore.set(RELAY);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(fetch).not.toHaveBeenCalled();
		expect(statusOf(todo)).toBe('unavailable');
	});

	it('counts an attempt that found no relay against the same limit', async () => {
		const fetch = relayAnswering('some-later-entry');
		vi.stubGlobal('fetch', fetch);
		const todo = nextTodo();

		scheduleRelayReplicationProof(todo, 'hash-c', DB, resubscribe);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fetch).not.toHaveBeenCalled();

		// The relay comes during the second attempt, but never reports the entry.
		relayHttpStatusStore.set(RELAY);
		await vi.advanceTimersByTimeAsync(1_000);

		expect(fetch).toHaveBeenCalledTimes(2);
		expect(statusOf(todo)).toBe('unavailable');
	});

	it('asks at once when the relay is already connected, as before', async () => {
		relayHttpStatusStore.set(RELAY);
		const fetch = relayAnswering('hash-d');
		vi.stubGlobal('fetch', fetch);
		const todo = nextTodo();

		scheduleRelayReplicationProof(todo, 'hash-d', DB, resubscribe);
		await vi.advanceTimersByTimeAsync(0);

		expect(statusOf(todo)).toBe('pending');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(`${ORIGIN}/pinning/sync`, expect.anything());

		await vi.advanceTimersByTimeAsync(250);
		expect(statusOf(todo)).toBe('pinned');
	});

	it('still stops after three answers without the entry when the relay is there', async () => {
		relayHttpStatusStore.set(RELAY);
		const fetch = relayAnswering('some-later-entry');
		vi.stubGlobal('fetch', fetch);
		const todo = nextTodo();

		scheduleRelayReplicationProof(todo, 'hash-e', DB, resubscribe);
		await vi.advanceTimersByTimeAsync(1_000);

		expect(fetch).toHaveBeenCalledTimes(3);
		expect(statusOf(todo)).toBe('unavailable');
	});
});
