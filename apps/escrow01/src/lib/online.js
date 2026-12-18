import { readable } from 'svelte/store';

/**
 * Whether this device has a network at all (escrow01, #187).
 *
 * The app opens without one: its files come from the service worker and its
 * lists from IndexedDB. What does not work then is everything that goes
 * through the chain, and the page says so rather than waiting on a request
 * that cannot be answered.
 *
 * `navigator.onLine` is the browser's own answer, and only half of one: false
 * is certain (no interface is up), true means only that one is. A network that
 * is up and reaches nothing still counts as online here, and a request then
 * fails the way it always has.
 *
 * @param {{
 *   navigator?: { onLine?: boolean } | null
 *   target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null
 * }} [environment] the browser's, unless a test hands in its own
 * @returns {import('svelte/store').Readable<boolean>}
 */
export function createOnlineStore({
	navigator = typeof globalThis.navigator === 'undefined' ? null : globalThis.navigator,
	target = typeof globalThis.addEventListener === 'function' ? globalThis : null
} = {}) {
	// Unknown counts as online: only a clear "no" switches anything off.
	const now = () => navigator?.onLine !== false;
	return readable(now(), (set) => {
		if (!target) return;
		const update = () => set(now());
		// Between the store's creation and its first subscriber the answer may
		// have changed, and no event is sent again for it.
		update();
		target.addEventListener('online', update);
		target.addEventListener('offline', update);
		return () => {
			target.removeEventListener('online', update);
			target.removeEventListener('offline', update);
		};
	});
}

export const onlineStore = createOnlineStore();
