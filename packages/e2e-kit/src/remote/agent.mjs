import { passConsent } from '../consent.mjs';

const DEFAULT_TIMEOUT = 120_000;

/** Timestamped live progress line so CI logs show what remote runs are doing. */
export function remoteProgress(message) {
	console.log(`[remote-e2e ${new Date().toISOString()}] ${message}`);
}

/*
	The relay list, and getting past an empty first round.

	The form pings the relays once, when it first renders, and lists only those
	that answered. When that one round comes back empty (every ping timed out
	while the browser was still dialling the same relays) the list stays empty
	for good, although the relay connection is up seconds later; escrow01 failed
	that way on 2026-11-29 and passed on the next run. A person presses Refresh,
	and so does an agent, once.

	Refresh is the button beside the select in every chapter, disabled while a
	round runs, so "enabled, and nothing listed" means the round is over. A
	chapter with a build-time snapshot (main) lists it at once and never gets
	here.
*/

/** @param {import('playwright').Page} page */
export const relayRefreshButton = (page) =>
	page.getByTestId('reachable-relay-select').locator('xpath=following-sibling::button[1]');

/**
 * Resolves `listed` once a reachable relay is listed, `empty` once a round of
 * pings is over with none.
 *
 * @param {import('playwright').Page} page
 * @param {string} optionSelector
 * @param {number} timeout
 * @returns {Promise<'listed' | 'empty'>}
 */
export async function waitForRelayRound(page, optionSelector, timeout) {
	const handle = await page.waitForFunction(
		(selector) => {
			if (document.querySelectorAll(selector).length > 0) return 'listed';
			const refresh = document.querySelector(
				'[data-testid="reachable-relay-select"]'
			)?.nextElementSibling;
			return refresh instanceof HTMLButtonElement && !refresh.disabled ? 'empty' : false;
		},
		optionSelector,
		{ timeout, polling: 500 }
	);
	return /** @type {'listed' | 'empty'} */ (await handle.jsonValue());
}

/**
 * After the Refresh: a listed relay, or an error that says a Refresh was tried
 * — as soon as that round is over too, not at the end of the budget. Waits at
 * least 30 s, about one round with its ping timeouts. Right after the click the
 * button is already disabled, so the round seen here is the new one.
 *
 * @param {import('playwright').Page} page
 * @param {string} optionSelector
 * @param {number} deadline epoch ms
 * @param {string} name
 */
export async function waitForListedRelay(page, optionSelector, deadline, name) {
	let round;
	try {
		round = await waitForRelayRound(page, optionSelector, Math.max(deadline - Date.now(), 30_000));
	} catch (error) {
		throw new Error(
			`${name}: no reachable relay listed, and the round after one Refresh did not end: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	if (round === 'empty') {
		throw new Error(
			`${name}: no reachable relay listed, not even after one Refresh (both rounds of pings came back empty; the browser log above says why each relay was written off)`
		);
	}
}

export class TodoBrowserAgent {
	constructor(name, browser, appUrl, timeout = DEFAULT_TIMEOUT) {
		this.name = name;
		this.browser = browser;
		this.appUrl = appUrl;
		this.timeout = timeout;
		this.context = null;
		this.page = null;
		this.log = [];
	}

	async open(mnemonic) {
		this.context = await this.browser.newContext();
		this.page = await this.context.newPage();
		this.page.on('console', (message) => {
			const text = message.text();
			const type = message.type();
			const relevant =
				/(todo|orbitdb|database peer|entry updated|connect|dial|relay|tls|websocket|pinning)/i.test(
					text
				);
			if (!relevant && type !== 'error' && type !== 'warning') {
				return;
			}
			this.log.push(`[${type}] ${text}`);
			if (this.log.length > 200) this.log.shift();
			// Stream warnings/errors and relay-related lines live into the CI log:
			// buried browser console output (e.g. TooManyOutboundProtocolStreams
			// during relay pings) has repeatedly been the actual root cause.
			if (type === 'error' || type === 'warning' || /relay|dial|connect/i.test(text)) {
				remoteProgress(`[${this.name} ${type}] ${text.slice(0, 400)}`);
			}
		});
		this.page.on('pageerror', (error) => {
			remoteProgress(`[${this.name} pageerror] ${error.message}`);
		});
		remoteProgress(`[${this.name}] opening ${this.appUrl}...`);
		await this.page.goto(this.appUrl, { waitUntil: 'domcontentloaded', timeout: this.timeout });

		// The consent screen is a `qr-intro` element now, and its controls live in
		// a shadow tree. This looked for the markup that replaced — a
		// `div.fixed.inset-0.z-50` and a button by its label — found neither, and
		// because a missing dialog was treated as "nothing to do", skipped the
		// consent walk in silence. The app then never initialised and the wait
		// below burned its full timeout with nothing in the log to say why.
		//
		// The chapter's specs were moved onto `consent.mjs` when the dialog
		// moved; this file was not, because it is not a `*.spec.js` and the sweep
		// went by that name. Same mistake as #302 on `main`, one directory over.
		await passConsent(this.page, { mnemonic });

		await this.todoInput().waitFor({ state: 'visible', timeout: this.timeout });
		await this.page.waitForFunction(
			() => {
				const input = document.querySelector('input[placeholder="What needs to be done?"]');
				return input instanceof HTMLInputElement && !input.disabled;
			},
			undefined,
			{ timeout: this.timeout }
		);
		await this.page.waitForFunction(
			() => typeof window.__simpleTodoDiagnostics?.getPeerId?.() === 'string',
			undefined,
			{ timeout: this.timeout }
		);
	}

	async diagnostics() {
		const diagnostics = await this.page.evaluate(() => {
			const diagnostics = window.__simpleTodoDiagnostics;
			return {
				peerId: diagnostics?.getPeerId?.() ?? null,
				databaseName: diagnostics?.getDatabaseName?.() ?? null,
				databaseAddress: diagnostics?.getDatabaseAddress?.() ?? null,
				databasePeers: diagnostics?.getDatabasePeers?.() ?? [],
				multiaddrs: diagnostics?.getMultiaddrs?.() ?? [],
				connections: diagnostics?.getConnections?.() ?? [],
				pubsub: diagnostics?.getPubsubState?.() ?? null,
				appStamp: document.querySelector('header p')?.textContent?.trim() ?? null,
				userAgent: navigator.userAgent
			};
		});
		return { ...diagnostics, log: this.log.slice(-100) };
	}

	async waitForReachableRelayOptions() {
		// #38: discovery no longer runs on page load. The dropdown is
		// pre-populated with the build-time snapshot (data-prevalidated);
		// live ping-verified entries (data-ping-verified) appear only after a
		// manual refresh. Both are dialable, so accept either.
		const optionSelector =
			'[data-testid="reachable-relay-select"] option[data-ping-verified="true"], ' +
			'[data-testid="reachable-relay-select"] option[data-prevalidated="true"]';
		const select = this.page.getByTestId('reachable-relay-select');
		await select.waitFor({ state: 'attached', timeout: this.timeout });
		const deadline = Date.now() + this.timeout;
		if ((await waitForRelayRound(this.page, optionSelector, this.timeout)) === 'empty') {
			remoteProgress(
				`[${this.name}] the first round of relay pings listed none; pressing Refresh once`
			);
			await this.refreshRelayOptions();
			await waitForListedRelay(this.page, optionSelector, deadline, this.name);
		}

		return select
			.locator('option[data-ping-verified="true"], option[data-prevalidated="true"]')
			.evaluateAll((options) =>
				options.map((option) => ({
					address: option.value,
					label: option.textContent?.trim() ?? ''
				}))
			);
	}

	async waitForPublicRelayConnection() {
		await this.page.waitForFunction(
			() =>
				(window.__simpleTodoDiagnostics?.getConnections?.() ?? []).some(({ remoteAddr }) =>
					/\/dns4\/|\/dns6\/|\/ip4\/(?!127\.)|\/ip6\//.test(remoteAddr ?? '')
				),
			undefined,
			{ timeout: this.timeout, polling: 1_000 }
		);

		return this.diagnostics();
	}

	async waitForDialAddress({ requirePublic = false } = {}) {
		await this.page.waitForFunction(
			(publicOnly) => {
				const peerId = window.__simpleTodoDiagnostics?.getPeerId?.();
				return (window.__simpleTodoDiagnostics?.getMultiaddrs?.() ?? []).some(
					(address) =>
						address.endsWith(`/p2p/${peerId}`) &&
						address.includes('/p2p-circuit/') &&
						(!publicOnly ||
							/\/dns[46]\//.test(address) ||
							/\/ip4\/(?!127\.)/.test(address) ||
							/\/ip6\/(?!::1\/)/.test(address))
				);
			},
			requirePublic,
			{ timeout: this.timeout, polling: 1_000 }
		);

		return this.diagnostics();
	}

	async waitForPublicDialAddress() {
		return this.waitForDialAddress({ requirePublic: true });
	}

	async openNetworkDetails() {
		const networkDetails = this.page.getByTestId('network-details');
		if ((await networkDetails.getAttribute('open')) === null) {
			await networkDetails.getByText('Network details', { exact: true }).click();
		}
		return networkDetails;
	}

	/** Press Refresh beside the relay list, as a person would. */
	async refreshRelayOptions() {
		await this.openNetworkDetails();
		await relayRefreshButton(this.page).click({ timeout: this.timeout });
	}

	async connectToMultiaddr(address) {
		const networkDetails = await this.openNetworkDetails();

		await networkDetails.getByLabel('Use a custom multiaddress').check();
		await networkDetails
			.getByPlaceholder('/dns4/example.com/tcp/443/wss/p2p/12D3KooW...')
			.fill(address);
		await networkDetails.getByRole('button', { name: 'Connect', exact: true }).click();
	}

	async waitForPeerConnection(peerId, timeout = this.timeout) {
		await this.page.waitForFunction(
			(expectedPeerId) =>
				(window.__simpleTodoDiagnostics?.getConnections?.() ?? []).some(
					({ remotePeer }) => remotePeer === expectedPeerId
				),
			peerId,
			{ timeout, polling: 1_000 }
		);

		return this.diagnostics();
	}

	async waitForDatabaseSyncPeer(timeout = this.timeout) {
		await this.page.waitForFunction(
			() => (window.__simpleTodoDiagnostics?.getDatabasePeers?.() ?? []).length > 0,
			undefined,
			{ timeout, polling: 1_000 }
		);
		return this.diagnostics();
	}

	async createTodo(text, { attempts = 3, attemptTimeout = 40_000 } = {}) {
		let lastError;
		for (let attempt = 1; attempt <= attempts; attempt += 1) {
			// A todo slower than one attempt may be there by now; adding it again
			// makes two (main, 2026-11-29: the first showed after 50 s, beside the
			// second, and the run failed on two matches for one text).
			if (attempt > 1 && (await this.todoText(text).count()) > 0) return;
			await this.todoInput().waitFor({ state: 'visible', timeout: attemptTimeout });
			await this.todoInput().fill(text);
			await this.page.getByRole('button', { name: 'Add TODO' }).click();
			try {
				await this.waitForTodo(text, attemptTimeout);
				return;
			} catch (error) {
				lastError = error;
				this.log.push(
					`[warning] TODO creation attempt ${attempt}/${attempts} did not become visible within ${attemptTimeout}ms`
				);
			}
		}

		throw new Error(
			`${this.name} could not create local TODO "${text}" after ${attempts} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`
		);
	}

	async waitForTodo(text, timeout = this.timeout) {
		// `.first()`: a retry that raced a slow first attempt leaves two copies,
		// and the question here is whether the text arrived, not how often.
		await this.todoText(text).first().waitFor({ state: 'visible', timeout });
	}

	/** @param {string} text */
	todoText(text) {
		return this.page.getByText(text, { exact: true });
	}

	async screenshot(path) {
		await this.page?.screenshot({ path, fullPage: true });
	}

	todoInput() {
		return this.page.getByRole('textbox', { name: 'What needs to be done?' });
	}

	async close() {
		await this.context?.close();
	}
}
