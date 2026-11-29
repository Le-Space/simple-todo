import { CONTINUE_DELAY_MS } from '@le-space/orbitdb-identity-provider-webauthn-did/elements';
import { passConsent } from '@simple-todo/e2e-kit/consent.mjs';
import {
	relayRefreshButton,
	waitForListedRelay,
	waitForRelayRound
} from '@simple-todo/e2e-kit/remote/agent.mjs';
import { addVirtualAuthenticator } from '@simple-todo/e2e-kit/webauthn.mjs';
import { WEBRTC_ENABLED_STORAGE_KEY } from '@simple-todo/net/webrtc-settings.js';
import { joinSharedList } from '../join-list.mjs';
import { openSection } from '../sections.mjs';
import { pinTechnicalView } from '../technical-view.mjs';

const DEFAULT_TIMEOUT = 120_000;

/** Timestamped live progress line so CI logs show what remote runs are doing. */
export function remoteProgress(message) {
	console.log(`[remote-e2e ${new Date().toISOString()}] ${message}`);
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

	/**
	 * Start the app and join the shared list behind `mnemonic`, anonymously:
	 * the main scenario.
	 *
	 * @param {string} mnemonic
	 */
	async open(mnemonic) {
		await this.start();
		// escrow01 joins a shared list in the lists tab, after the start (#128).
		await joinSharedList(this.page, mnemonic, { timeout: this.timeout });
	}

	/**
	 * Start the app, anonymously or with a new passkey named `passkey`.
	 *
	 * A passkey needs an authenticator, and a browser on a runner or in a VM has
	 * none: a virtual one with PRF goes in first, through a CDP session. Over
	 * `chromium.connect` too, which is how browser B is reached.
	 *
	 * `webrtc: false` switches WebRTC off through the app's own setting, before
	 * the app reads it at its start (as e2e/replication-without-webrtc.spec.js
	 * does): no direct connection to another browser, so whatever crosses goes
	 * over a relay's circuit or comes from the relay.
	 *
	 * @param {{ passkey?: string, webrtc?: boolean }} [options]
	 */
	async start({ passkey, webrtc = true } = {}) {
		this.context = await this.browser.newContext();
		// Not cosmetic: the relay select and the manual connect form sit in the
		// network details, and the build stamp `diagnostics()` records is in the
		// network tab's app card. The simple view renders neither.
		await pinTechnicalView(this.context);
		if (!webrtc) {
			await this.context.addInitScript(
				(key) => localStorage.setItem(key, 'false'),
				WEBRTC_ENABLED_STORAGE_KEY
			);
		}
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
		if (passkey !== undefined) {
			try {
				await addVirtualAuthenticator(this.page);
			} catch (error) {
				throw new Error(
					`${this.name}: no virtual authenticator in this browser (CDP WebAuthn): ${error instanceof Error ? error.message : String(error)}`
				);
			}
		}
		for (let attempt = 1; ; attempt += 1) {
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
			await passConsent(this.page, {
				...(passkey === undefined ? {} : { identity: 'create', label: passkey }),
				// The setting is read from the device only where the start keeps
				// things; in memory mode it lives in the tab and the seeded value is
				// never seen (#9).
				...(webrtc ? {} : { persistent: true })
			});
			if (passkey === undefined) break;
			const failed = await this.answerPasskeySteps();
			if (!failed) break;
			// A start that failed puts the dialog back with the reason, and a
			// person loads the page again. Seen when a chunk of the app could not
			// be fetched (ERR_NETWORK_CHANGED): that is the network under the
			// browser, not what this scenario is about. Once, and said so.
			if (attempt === 2) throw new Error(`${this.name}: the start failed twice: ${failed}`);
			remoteProgress(`[${this.name}] the start failed (${failed}); loading the page again`);
		}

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

	/**
	 * "Continue" in each step between two passkey prompts, until the app runs.
	 *
	 * The live site shows `<passkey-step-dialog>` before prompts 2 and 3 of a
	 * new passkey; E2E builds leave it off, so the local specs never see it.
	 * The dialog ignores "Continue" for `CONTINUE_DELAY_MS` after a step
	 * appears (see e2e/passkey-steps.spec.js), so the wait comes first.
	 *
	 * @returns {Promise<string | null>} null once the app runs; the reason when
	 *   the start failed and the dialog came back with it
	 */
	async answerPasskeySteps() {
		const deadline = Date.now() + this.timeout;
		let answered = null;
		while (Date.now() < deadline) {
			const state = await this.page.evaluate(() => {
				const input = document.querySelector('input[placeholder="What needs to be done?"]');
				const dialog = /** @type {any} */ (document.querySelector('passkey-step-dialog'));
				return {
					running: input instanceof HTMLInputElement && !input.disabled,
					gateOpen:
						/** @type {any} */ (document.querySelector('[data-testid="consent-modal"]'))?.isOpen ===
						true,
					step: dialog?.isOpen
						? (dialog.shadowRoot?.querySelector('[part=count]')?.textContent ?? '?')
						: null
				};
			});
			if (state.running && !state.step) return null;
			if (state.gateOpen && !state.step) {
				const reason = await this.page
					.getByTestId('consent-error')
					.first()
					.textContent({ timeout: 1_000 })
					.catch(() => null);
				if (reason?.trim()) return reason.trim();
			}
			if (state.step && state.step !== answered) {
				await this.page.waitForTimeout(CONTINUE_DELAY_MS);
				remoteProgress(`[${this.name}] ${state.step}: Continue`);
				// By its part, not its label: the label follows the browser's language.
				await this.page.locator('passkey-step-dialog button[part="continue"]').click();
				answered = state.step;
			}
			await this.page.waitForTimeout(250);
		}
		throw new Error(`${this.name}: the passkey steps did not end within ${this.timeout} ms`);
	}

	/** This browser's own DID, from the account tab. */
	async ownDid() {
		await openSection(this.page, 'konto');
		const badge = this.page.getByTestId('own-did-value');
		await badge.waitFor({ state: 'visible', timeout: this.timeout });
		const did = await badge.getAttribute('data-did');
		if (!did) throw new Error(`${this.name}: the own DID badge has no data-did`);
		return did;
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
				appStamp:
					document.querySelector('[data-testid="app-version"]')?.textContent?.trim() ?? null,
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
		// escrow01 has no build-time snapshot: the list is the one round of pings
		// the form runs when it renders. An empty round gets one Refresh (the
		// kit's agent.mjs says why).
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
		// escrow01: the network details are in the network tab.
		await openSection(this.page, 'netzwerk');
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
			await openSection(this.page, 'aufgaben');
			// A todo slower than one attempt may be there by now; adding it again
			// makes two (the kit's agent.mjs says when that happened).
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
		await openSection(this.page, 'aufgaben');
		// `.first()`: a retry that raced a slow first attempt leaves two copies.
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
