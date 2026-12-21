import { describe, expect, it, vi } from 'vitest';
import { recoverRelayConnection, settleBakedRelays } from './relay-fallback.js';

describe('settleBakedRelays', () => {
	const a = '/dns4/a.example/tcp/443/tls/ws/p2p/12D3KooWA';
	const b = '/dns4/b.example/tcp/443/tls/ws/p2p/12D3KooWB';
	const never = () => new Promise(() => {});
	const refuse = async () => {
		throw new Error('closed');
	};

	it('settles as soon as one baked relay is connected', async () => {
		const result = await settleBakedRelays({
			addresses: [a, b],
			dial: async (address) => {
				if (address === a) throw new Error('closed');
				return 'connection';
			},
			graceMs: 60_000
		});
		expect(result).toBe('connected');
	});

	it('does not wait out the grace period once every baked relay has failed', async () => {
		// The case the fixed 20 s wait got wrong: a replaced relay is refused in
		// seconds, and nothing is gained by waiting longer before asking Aleph.
		const started = Date.now();
		const result = await settleBakedRelays({ addresses: [a, b], dial: refuse, graceMs: 60_000 });
		expect(result).toBe('all-failed');
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	it('gives up on a dial that neither connects nor fails', async () => {
		vi.useFakeTimers();
		try {
			const pending = settleBakedRelays({ addresses: [a], dial: never, graceMs: 20_000 });
			await vi.advanceTimersByTimeAsync(20_000);
			expect(await pending).toBe('timeout');
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps waiting for a slow baked relay while another has already failed', async () => {
		vi.useFakeTimers();
		try {
			const pending = settleBakedRelays({
				addresses: [a, b],
				dial: (address) =>
					address === a
						? refuse()
						: new Promise((resolve) => setTimeout(() => resolve('connection'), 5_000)),
				graceMs: 20_000
			});
			await vi.advanceTimersByTimeAsync(5_000);
			expect(await pending).toBe('connected');
		} finally {
			vi.useRealTimers();
		}
	});

	it('treats a build without relay addresses as nothing to wait for', async () => {
		const dial = vi.fn();
		expect(await settleBakedRelays({ addresses: ['', ' '], dial, graceMs: 20_000 })).toBe(
			'all-failed'
		);
		expect(dial).not.toHaveBeenCalled();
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
