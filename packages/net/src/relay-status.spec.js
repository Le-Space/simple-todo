import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { relayHttpStatusStore, waitForRelayOrigin } from './relay-status.js';

const ORIGIN = 'http://relay.test:4911';

/**
 * Counts the store's subscriptions that are still open. Svelte's `get` also
 * subscribes, and closes at once, so only a wait that never let go is left.
 */
function watchSubscriptions() {
	const subscribe = relayHttpStatusStore.subscribe;
	let open = 0;
	const spy = vi.spyOn(relayHttpStatusStore, 'subscribe').mockImplementation((run, invalidate) => {
		open += 1;
		const unsubscribe = subscribe(run, invalidate);
		return () => {
			open -= 1;
			unsubscribe();
		};
	});
	return { open: () => open, restore: () => spy.mockRestore() };
}

describe('waitForRelayOrigin', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		relayHttpStatusStore.set({ origin: '', peerId: '' });
	});

	afterEach(() => {
		vi.useRealTimers();
		relayHttpStatusStore.set({ origin: '', peerId: '' });
	});

	it('answers at once when the relay is already connected', async () => {
		relayHttpStatusStore.set({ origin: ORIGIN, peerId: 'relay' });

		await expect(waitForRelayOrigin(1_000)).resolves.toBe(ORIGIN);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('waits for a relay that connects later and answers with its origin', async () => {
		/** @type {string | undefined} */
		let answer;
		void waitForRelayOrigin(30_000).then((origin) => (answer = origin));

		await vi.advanceTimersByTimeAsync(4_800);
		expect(answer).toBeUndefined();

		relayHttpStatusStore.set({ origin: ORIGIN, peerId: 'relay' });
		await vi.advanceTimersByTimeAsync(0);
		expect(answer).toBe(ORIGIN);
	});

	it('gives up with an empty origin once the limit has passed', async () => {
		/** @type {string | undefined} */
		let answer;
		void waitForRelayOrigin(30_000).then((origin) => (answer = origin));

		await vi.advanceTimersByTimeAsync(29_999);
		expect(answer).toBeUndefined();

		await vi.advanceTimersByTimeAsync(1);
		expect(answer).toBe('');
	});

	it('lets go of the store and its timer, whichever way it ends', async () => {
		const subscriptions = watchSubscriptions();
		try {
			const byLimit = waitForRelayOrigin(1_000);
			const byRelay = waitForRelayOrigin(30_000);
			expect(subscriptions.open()).toBe(2);

			await vi.advanceTimersByTimeAsync(1_000);
			await expect(byLimit).resolves.toBe('');
			expect(subscriptions.open()).toBe(1);

			relayHttpStatusStore.set({ origin: ORIGIN, peerId: 'relay' });
			await expect(byRelay).resolves.toBe(ORIGIN);
			await vi.advanceTimersByTimeAsync(0);

			expect(subscriptions.open()).toBe(0);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			subscriptions.restore();
		}
	});
});
