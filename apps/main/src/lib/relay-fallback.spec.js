import { describe, expect, it, vi } from 'vitest';
import { recoverRelayConnection, settleBakedRelays } from './relay-fallback.js';

describe('settleBakedRelays', () => {
	const a = '/dns4/a.example/tcp/443/tls/ws/p2p/12D3KooWA';
	const a6 = '/dns6/a.example/tcp/443/tls/ws/p2p/12D3KooWA';
	const b = '/dns4/b.example/tcp/443/tls/ws/p2p/12D3KooWB';

	/**
	 * A relay's state over time: `[ms, state]` steps, the last one holding.
	 * @param {Record<string, Array<[number, 'connected' | 'failed' | 'pending']>>} steps
	 */
	const timeline = (steps) => {
		const started = Date.now();
		return async (/** @type {string} */ peer) => {
			const elapsed = Date.now() - started;
			let current = /** @type {'connected' | 'failed' | 'pending'} */ ('pending');
			for (const [at, value] of steps[peer] ?? []) if (elapsed >= at) current = value;
			return current;
		};
	};

	/** @param {Promise<string>} pending @param {number} ms */
	const after = async (pending, ms) => {
		await vi.advanceTimersByTimeAsync(ms);
		return pending;
	};

	it('settles as soon as one baked relay is connected', async () => {
		vi.useFakeTimers();
		try {
			const result = settleBakedRelays({
				addresses: [a, b],
				state: timeline({ '12D3KooWA': [[0, 'failed']], '12D3KooWB': [[3_000, 'connected']] }),
				graceMs: 20_000
			});
			expect(await after(result, 3_500)).toBe('connected');
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks no longer than it takes every baked relay to fail', async () => {
		// The case the fixed 20 s wait got wrong: a replaced relay fails in
		// seconds, and nothing is gained by waiting longer before asking Aleph.
		vi.useFakeTimers();
		try {
			const result = settleBakedRelays({
				addresses: [a, a6, b],
				state: timeline({
					'12D3KooWA': [
						[0, 'pending'],
						[8_000, 'failed']
					],
					'12D3KooWB': [[2_000, 'failed']]
				}),
				graceMs: 20_000
			});
			let settled = false;
			void result.then(() => (settled = true));
			await vi.advanceTimersByTimeAsync(7_000);
			expect(settled).toBe(false);
			expect(await after(result, 1_500)).toBe('all-failed');
		} finally {
			vi.useRealTimers();
		}
	});

	it('gives up on a dial that neither connects nor fails', async () => {
		vi.useFakeTimers();
		try {
			const result = settleBakedRelays({
				addresses: [a],
				state: async () => 'pending',
				graceMs: 20_000
			});
			expect(await after(result, 20_500)).toBe('timeout');
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks about each relay once per look, not once per address', async () => {
		/** @type {string[]} */
		const asked = [];
		const state = async (/** @type {string} */ peer) => {
			asked.push(peer);
			return /** @type {const} */ ('connected');
		};
		expect(await settleBakedRelays({ addresses: [a, a6, b], state, graceMs: 20_000 })).toBe(
			'connected'
		);
		expect(asked).toEqual(['12D3KooWA', '12D3KooWB']);
	});

	it('treats a build without relay addresses as nothing to wait for', async () => {
		const state = vi.fn();
		expect(await settleBakedRelays({ addresses: ['', ' '], state, graceMs: 20_000 })).toBe(
			'all-failed'
		);
		expect(state).not.toHaveBeenCalled();
	});
});

/** @param {Partial<Parameters<typeof recoverRelayConnection>[0]>} overrides */
const run = (overrides) =>
	recoverRelayConnection({
		isConnected: () => false,
		discover: async () => ['/dns4/a.example/tcp/443/tls/ws/p2p/12D3KooWA'],
		probe: async (candidates) => candidates,
		connect: async () => undefined,
		...overrides
	});

describe('recoverRelayConnection', () => {
	it('does nothing while a baked relay is still answering', async () => {
		const discover = vi.fn();
		const result = await run({ isConnected: () => true, discover });
		expect(result.outcome).toBe('already-connected');
		// The point of baked-first: no directory lookup when it is not needed.
		expect(discover).not.toHaveBeenCalled();
	});

	it('dials the first reachable relay Aleph knows about', async () => {
		const connect = vi.fn(async () => undefined);
		const result = await run({
			discover: async () => [
				'/dns4/dead.example/tcp/443/tls/ws/p2p/12D3KooWD',
				'/dns4/live.example/tcp/443/tls/ws/p2p/12D3KooWL'
			],
			probe: async () => ['/dns4/live.example/tcp/443/tls/ws/p2p/12D3KooWL'],
			connect
		});
		expect(result.outcome).toBe('connected');
		expect(connect).toHaveBeenCalledTimes(1);
		expect(connect).toHaveBeenCalledWith('/dns4/live.example/tcp/443/tls/ws/p2p/12D3KooWL');
	});

	it('stops before probing when the baked relay arrives late', async () => {
		// The directory fetch is not instant; a baked address coming up during it
		// makes the whole probe wave pointless.
		let connected = false;
		const probe = vi.fn(async (/** @type {string[]} */ c) => c);
		const result = await recoverRelayConnection({
			isConnected: () => connected,
			discover: async () => {
				connected = true;
				return ['/dns4/a.example/tcp/443/tls/ws/p2p/12D3KooWA'];
			},
			probe,
			connect: async () => undefined
		});
		expect(result.outcome).toBe('already-connected');
		expect(probe).not.toHaveBeenCalled();
	});

	it('reports the distinct dead ends rather than one generic failure', async () => {
		expect((await run({ discover: async () => [] })).outcome).toBe('none-registered');
		expect((await run({ probe: async () => [] })).outcome).toBe('none-reachable');
		expect(
			(
				await run({
					discover: async () => {
						throw new Error('aleph down');
					}
				})
			).outcome
		).toBe('failed');
		expect(
			(
				await run({
					connect: async () => {
						throw new Error('refused');
					}
				})
			).outcome
		).toBe('failed');
	});
});
