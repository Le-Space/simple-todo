import { get, writable } from 'svelte/store';

/** @typedef {{ origin: string, peerId: string }} RelayHttpStatus */

export const relayHttpStatusStore = writable(
	/** @type {RelayHttpStatus} */ ({
		origin: '',
		peerId: ''
	})
);

/**
 * The relay's HTTP origin, once there is one.
 *
 * `P2PStatusNav` writes the origin only after libp2p has a connection to the
 * relay, and a browser can write before that: a list made at 1.1 s while the
 * origin came at 2.4 s (invoice01, #53), a todo written while the relay
 * connected only at ~4.8 s (escrow01, #173). Reading the store once at that
 * moment finds nothing, so a caller that needs the relay waits here instead
 * (#174).
 *
 * @param {number} [limitMs] how long to wait for a relay that is not there yet
 * @returns {Promise<string>} the origin, or '' when none appeared in time
 */
export function waitForRelayOrigin(limitMs = 30_000) {
	const { origin } = get(relayHttpStatusStore);
	if (origin) return Promise.resolve(origin);
	return new Promise((resolve) => {
		const stop = setTimeout(() => {
			unsubscribe();
			resolve('');
		}, limitMs);
		const unsubscribe = relayHttpStatusStore.subscribe((status) => {
			if (!status?.origin) return;
			clearTimeout(stop);
			// `subscribe` calls back before it returns, so `unsubscribe` may not
			// exist yet; the microtask is what makes both paths the same.
			queueMicrotask(() => unsubscribe());
			resolve(status.origin);
		});
	});
}
