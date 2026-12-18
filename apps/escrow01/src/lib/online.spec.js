import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { createOnlineStore } from './online.js';

/** A browser's `navigator.onLine` and its two events, for a test to switch. */
function network(onLine = true) {
	const navigator = { onLine };
	const target = new EventTarget();
	return {
		navigator,
		target,
		/** @param {boolean} next */
		set(next) {
			navigator.onLine = next;
			target.dispatchEvent(new Event(next ? 'online' : 'offline'));
		}
	};
}

describe('whether this device has a network (escrow01)', () => {
	it('starts with what the browser says', () => {
		expect(get(createOnlineStore(network(true)))).toBe(true);
		expect(get(createOnlineStore(network(false)))).toBe(false);
	});

	it('follows the browser offline and back', () => {
		const browser = network(true);
		/** @type {boolean[]} */
		const seen = [];
		const stop = createOnlineStore(browser).subscribe((online) => seen.push(online));

		browser.set(false);
		browser.set(true);
		stop();
		// Nobody is listening any more.
		browser.set(false);

		expect(seen).toEqual([true, false, true]);
	});

	it('notices a change made before anybody subscribed', () => {
		const browser = network(true);
		const store = createOnlineStore(browser);
		// No event reaches a store without a subscriber, and none is sent twice.
		browser.navigator.onLine = false;
		expect(get(store)).toBe(false);
	});

	it('counts a browser that does not say as online', () => {
		// Only a clear "no" switches anything off.
		expect(get(createOnlineStore({ navigator: {}, target: new EventTarget() }))).toBe(true);
		expect(get(createOnlineStore({ navigator: null, target: null }))).toBe(true);
	});
});
