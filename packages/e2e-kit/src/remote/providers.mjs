import { chromium } from 'playwright';
export { ALEPH_API_HOSTS, sanitizeAlephApiHosts } from './aleph-provider-contract.mjs';

export { PLAYWRIGHT_VERSION } from './aleph-provider-contract.mjs';

import { connectAlephChromium, PLAYWRIGHT_RUNNER_VERSION } from '@le-space/playwright';

export async function createLocalBrowser() {
	return chromium.launch({ headless: true });
}

/**
 * A local browser reached the way the Aleph VM's is: a Playwright server
 * (the VM runs `playwright run-server`) and `chromium.connect`. For a scenario
 * whose free local run should cross the same protocol, such as one that adds a
 * virtual authenticator through a CDP session.
 */
export async function createLocalConnectedBrowser() {
	const server = await chromium.launchServer({ headless: true });
	try {
		const browser = await chromium.connect(server.wsEndpoint());
		// A connected browser's close only disconnects; the server goes with it.
		browser.on('disconnected', () => void server.close());
		return browser;
	} catch (error) {
		await server.close();
		throw error;
	}
}

/**
 * Browser A on this machine, browser B where `provider` says, and what is to
 * be recorded about B.
 *
 * @param {string} provider `aleph` (B in the VM, from the ALEPH_PLAYWRIGHT_*
 *   environment) or `local` (B on this machine too)
 * @param {{ connectLocal?: boolean }} [options] `connectLocal`: a local B
 *   through `chromium.connect`, as in the VM (`createLocalConnectedBrowser`)
 */
export async function openBrowserPair(provider, { connectLocal = false } = {}) {
	const browserA = await createLocalBrowser();
	let browserB;
	try {
		if (provider === 'aleph') {
			browserB = await createAlephBrowser({
				wsEndpoint: process.env.ALEPH_PLAYWRIGHT_WS_ENDPOINT,
				versionUrl: process.env.ALEPH_PLAYWRIGHT_VERSION_URL,
				secret: process.env.ALEPH_PLAYWRIGHT_SECRET
			});
		} else if (provider === 'local') {
			browserB = connectLocal ? await createLocalConnectedBrowser() : await createLocalBrowser();
		} else {
			throw new Error(`Unsupported REMOTE_PROVIDER "${provider}". Use aleph or local.`);
		}
	} catch (error) {
		await browserA.close();
		throw error;
	}

	const remoteEvidence =
		provider === 'aleph'
			? {
					instanceHash: process.env.ALEPH_PLAYWRIGHT_INSTANCE_HASH ?? null,
					crnHash: process.env.ALEPH_PLAYWRIGHT_CRN_HASH ?? null,
					crnName: process.env.ALEPH_PLAYWRIGHT_CRN_NAME ?? null,
					region: process.env.ALEPH_PLAYWRIGHT_REGION ?? null,
					playwrightVersion: PLAYWRIGHT_RUNNER_VERSION
				}
			: {};
	return { browserA, browserB, remoteEvidence };
}

/** The workflow run's page and its artifacts, when this runs in GitHub Actions. */
export function githubRunLinks() {
	const runUrl = process.env.GITHUB_RUN_ID
		? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
		: null;
	return { runUrl, artifactsUrl: runUrl ? `${runUrl}#artifacts` : null };
}

/**
 * @param {{
 *  wsEndpoint?: string,
 *  secret?: string,
 *  versionUrl?: string
 * }} options
 */
export async function createAlephBrowser({ wsEndpoint, secret, versionUrl }) {
	return connectAlephChromium({
		chromium: { connect: (endpoint, options) => chromium.connect(endpoint, options) },
		wsEndpoint,
		versionUrl,
		secret,
		expectedVersion: PLAYWRIGHT_RUNNER_VERSION
	});
}
