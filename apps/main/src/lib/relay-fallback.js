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
 * fail. Measured on 2026-12-21 with a build carrying a relay that had been
 * replaced, in the same browser: with the fixed wait the app asked Aleph 20.2 s
 * after "Start" and was connected through a current relay at 22.4 s; with this,
 * at 13.3 s and 16.0 s. What is left is the dial itself: a WebSocket to the
 * replaced relay's 2n6.me name takes about 8 s to fail, and libp2p tries its
 * dns4 and dns6 address in turn. The Aleph lookup took about 1.5 s.
 *
 * `dial` must join the dial that libp2p's bootstrap has already started
 * (libp2p dials a peer once and lets later callers wait on it), so a healthy
 * start opens no second connection and asks no directory.
 *
 * @param {object} options
 * @param {string[]} options.addresses the relay addresses this build carries
 * @param {(address: string) => Promise<unknown>} options.dial resolves once connected
 * @param {number} options.graceMs the longest wait
 * @returns {Promise<'connected' | 'all-failed' | 'timeout'>}
 */
export async function settleBakedRelays({ addresses, dial, graceMs }) {
	const usable = addresses.map((address) => address.trim()).filter(Boolean);
	if (usable.length === 0) return 'all-failed';

	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let timer;
	/** @type {Promise<'timeout'>} */
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve('timeout'), graceMs);
	});
	/** @type {Promise<'connected' | 'all-failed'>} */
	const dials = Promise.any(usable.map((address) => dial(address))).then(
		() => 'connected',
		() => 'all-failed'
	);
	try {
		return await Promise.race([dials, timeout]);
	} finally {
		clearTimeout(timer);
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
