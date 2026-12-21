/**
 * What to do when every baked relay is gone.
 *
 * A relay VM lives about a day; the address is baked at deploy time from a
 * probe that passed *then*. When that VM rotates, the build keeps dialling a
 * peer that no longer exists — measured on 2026-08-22 as two minutes of
 * `ERR_CONNECTION_CLOSED` and no dialable address, while two healthy relays
 * were registered on the Aleph channel the whole time.
 *
 * Baked first, discovery second, and in that order: the baked address makes
 * the first connection cheap, with no directory lookup before the app can do
 * anything. Discovery is the safety net for the day it has rotated away.
 *
 * The moving parts are injected so this can be tested without a network, and
 * so the Aleph client is only imported when it is actually needed.
 */

/** @typedef {{ address: string }} Reachable */

/**
 * Wait for the baked relays until one of them is connected, until every one
 * of them has failed, or until `graceMs` has passed, whichever comes first.
 *
 * This used to be a fixed wait of 20 s, longer than a replaced relay takes to
 * fail: a WebSocket to a replaced relay's 2n6.me name fails after about 8 s,
 * and libp2p tries its dns4 and dns6 address in turn. Measured on 2026-12-21
 * with a build carrying a replaced relay: the app asked Aleph 20.2 s after
 * "Start" and was connected through a current relay at 22.4 s. The Aleph
 * lookup itself took about 1.5 s.
 *
 * It only watches what libp2p is doing anyway (`state`, polled), and dials
 * nothing: dialling the relays itself at a moment of its own changed what a
 * fresh node received from the shared list, and a start that finds its relay
 * must go exactly as it did without this.
 *
 * @param {object} options
 * @param {string[]} options.addresses the relay addresses this build carries
 * @param {(peerId: string) => Promise<'connected' | 'failed' | 'pending'>} options.state
 * @param {number} options.graceMs the longest wait
 * @param {number} [options.intervalMs] how often to look
 * @returns {Promise<'connected' | 'all-failed' | 'timeout'>}
 */
export async function settleBakedRelays({ addresses, state, graceMs, intervalMs = 500 }) {
	const peers = [
		...new Set(
			addresses.map((address) => /\/p2p\/([^/]+)$/.exec(address.trim())?.[1]).filter(Boolean)
		)
	].map(String);
	if (peers.length === 0) return 'all-failed';

	const deadline = Date.now() + graceMs;
	for (;;) {
		const states = await Promise.all(peers.map((peer) => state(peer)));
		if (states.includes('connected')) return 'connected';
		if (states.every((value) => value === 'failed')) return 'all-failed';
		if (Date.now() >= deadline) return 'timeout';
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
}

/**
 * @param {object} options
 * @param {() => boolean} options.isConnected has a relay connection right now
 * @param {() => Promise<string[]>} options.discover ask Aleph for candidates
 * @param {(candidates: string[]) => Promise<string[]>} options.probe keep the reachable ones
 * @param {(address: string) => Promise<unknown>} options.connect dial one
 * @param {(message: string, detail?: unknown) => void} [options.log]
 * @returns {Promise<{ outcome: 'already-connected' | 'connected' | 'none-reachable' | 'none-registered' | 'failed', address?: string, error?: unknown }>}
 */
export async function recoverRelayConnection({
	isConnected,
	discover,
	probe,
	connect,
	log = () => {}
}) {
	if (isConnected()) return { outcome: 'already-connected' };

	log('No relay connection from the baked addresses — asking Aleph.');

	/** @type {string[]} */
	let candidates;
	try {
		candidates = await discover();
	} catch (error) {
		log('Aleph discovery failed.', error);
		return { outcome: 'failed', error };
	}

	if (candidates.length === 0) {
		log('Aleph lists no current relay registration.');
		return { outcome: 'none-registered' };
	}

	// Re-check before spending a probe wave: the baked addresses may have come
	// up while the directory was being fetched, and dialling a second relay
	// then buys nothing.
	if (isConnected()) return { outcome: 'already-connected' };

	/** @type {string[]} */
	let reachable;
	try {
		reachable = await probe(candidates);
	} catch (error) {
		log('Probing the discovered relays failed.', error);
		return { outcome: 'failed', error };
	}

	if (reachable.length === 0) {
		log(`None of the ${candidates.length} discovered relays answered.`);
		return { outcome: 'none-reachable' };
	}

	// First reachable only. They are already ordered by the probe, and one
	// reservation is all a circuit needs — dialling the rest would spend the
	// browser's stream budget on relays nobody is going to use.
	const [address] = reachable;
	try {
		await connect(address);
		log(`Connected through a discovered relay: ${address}`);
		return { outcome: 'connected', address };
	} catch (error) {
		log('The discovered relay answered a probe but refused the dial.', error);
		return { outcome: 'failed', error };
	}
}
