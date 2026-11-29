/**
 * A sealed list (#127) between two browsers on two networks, each with a
 * passkey of its own: browser A on this machine (the GitHub runner), browser B
 * in a VM on Aleph, both on the live site and its public relays.
 *
 *   1. Alice (A) makes a private list, which is sealed, and adds two todos:
 *      one for herself, one handed to Bob's passkey DID.
 *   2. Bob (B) opens the list by its address.
 *   3. Bob reads the todo handed to him, and not Alice's own: that one is
 *      counted as sealed.
 *   4. The other way, as far as the chapter lets Bob write: he renames his
 *      todo, a write signed with his passkey identity, and Alice reads the new
 *      name. Then Alice gives him write access; Bob writes a todo of his own as
 *      soon as his browser knows he may, Alice reads it, and Bob now reads
 *      Alice's own todo too.
 *   5. What connects A and B, by `limited` (circuit or direct), is recorded
 *      at each step that crosses between them.
 *
 * WebRTC is off in both browsers by default, through the app's own setting:
 * with it on, the two browsers end up with a direct connection (every remote
 * run of the open list had one by its end), and a pass then says nothing about
 * the circuit. With it off, whatever crosses goes over a relay's circuit or
 * comes from the relay, and a step that finds a direct connection fails.
 * `webrtc: true` (REMOTE_WEBRTC=on) lets the browsers connect directly; the
 * open list, run before this on the same VM, shows that case.
 *
 * The local specs show the same in one machine with a relay of their own
 * (e2e/sealed-lists.spec.js). What they cannot show is what last week's fixes
 * were for: bitswap on a circuit, so the signer's identity document arrives
 * (b4fb493); answers to a newcomer carrying the writers' identity documents
 * (6e33633, dea5c0a); a device that just opened a sealed list waiting for its
 * key before its first write (7f76934).
 *
 * The live site is no E2E build: no `__simpleTodoE2E`, so only the page and
 * `__simpleTodoDiagnostics`. Nothing here touches a chain.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { describePath } from '@simple-todo/e2e-kit/remote/main-scenario.mjs';
import { openSection } from '../sections.mjs';
import { TodoBrowserAgent, remoteProgress } from './agent.mjs';

/** How long one step between the two browsers may take. */
const STEP_TIMEOUT = 180_000;

/**
 * @param {{
 *   browserA: import('playwright').Browser,
 *   browserB: import('playwright').Browser,
 *   appUrl: string,
 *   outputDir: string,
 *   remoteProvider?: string,
 *   remoteEvidence?: Record<string, unknown>,
 *   webrtc?: boolean
 * }} options
 */
export async function runSealedListScenario({
	browserA,
	browserB,
	appUrl,
	outputDir,
	remoteProvider = 'local',
	remoteEvidence = {},
	webrtc = false
}) {
	const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const todos = {
		kept: `sealed-${runId}-alice-own`,
		delegated: `sealed-${runId}-for-bob`,
		renamed: `sealed-${runId}-for-bob-renamed`,
		byBob: `sealed-${runId}-by-bob`
	};
	const alice = new TodoBrowserAgent('alice-github-local', browserA, appUrl);
	const bob = new TodoBrowserAgent(`bob-${remoteProvider}-remote`, browserB, appUrl);
	const requirePublicRelay = process.env.REQUIRE_PUBLIC_RELAY === 'true';
	const result = {
		scenario: 'sealed-list',
		runId,
		webrtc: webrtc ? 'on' : 'off',
		appUrl,
		todos,
		agents: {},
		list: {},
		replication: {},
		sealed: {},
		path: {},
		evidence: { remoteProvider: { name: remoteProvider, ...remoteEvidence } },
		passed: false
	};
	const setStage = (/** @type {string} */ stage, detail = '') => {
		result.evidence.stage = stage;
		remoteProgress(`stage: ${stage}${detail ? ` (${detail})` : ''}`);
	};
	// As the main scenario tells it (the kit's `describePath`): by `limited`.
	const recordPath = async (/** @type {string} */ moment, { check = true } = {}) => {
		const [a, b] = await Promise.all([alice.diagnostics(), bob.diagnostics()]);
		const aToB = describePath(a, b);
		const bToA = describePath(b, a);
		result.path[moment] = { aToB, bToA };
		remoteProgress(`path ${moment}: Alice→Bob ${aToB}; Bob→Alice ${bToA}`);
		if (check && !webrtc && `${aToB} ${bToA}`.includes('direct')) {
			throw new Error(
				`a direct connection between Alice and Bob (${moment}) with WebRTC off: the step did not stay on the circuit`
			);
		}
	};

	await mkdir(outputDir, { recursive: true });
	try {
		setStage(
			'starting-with-passkeys',
			`provider=${remoteProvider}, requirePublicRelay=${requirePublicRelay}, webrtc=${webrtc ? 'on' : 'off'}`
		);
		await Promise.all([
			alice.start({ passkey: 'Alice', webrtc }),
			bob.start({ passkey: 'Bob', webrtc })
		]);
		const [aliceDid, bobDid] = await Promise.all([alice.ownDid(), bob.ownDid()]);
		result.agents.a = { person: 'Alice', did: aliceDid, ...(await brief(alice)) };
		result.agents.b = { person: 'Bob', did: bobDid, ...(await brief(bob)) };
		remoteProgress(`Alice ${aliceDid.slice(0, 24)}…, Bob ${bobDid.slice(0, 24)}…`);

		if (requirePublicRelay) {
			setStage('verifying-relays');
			await Promise.all([alice.waitForPublicRelayConnection(), bob.waitForPublicRelayConnection()]);
		}
		if (!webrtc) {
			// The app read the switch: a browser with WebRTC on announces
			// `…/p2p-circuit/webrtc/…` beside its plain circuit address. Asked once
			// the circuit address is there, so the list of addresses is complete.
			await Promise.all([
				alice.waitForDialAddress({ requirePublic: requirePublicRelay }),
				bob.waitForDialAddress({ requirePublic: requirePublicRelay })
			]);
			for (const agent of [alice, bob]) {
				const { multiaddrs } = await agent.diagnostics();
				if (multiaddrs.some((address) => address.includes('/webrtc'))) {
					throw new Error(`${agent.name} listens on WebRTC: the switch was not read`);
				}
			}
		}

		// lib/chain/account-directory.js names the DID by its first 20 characters.
		let keyMissing = false;
		alice.page.on('console', (message) => {
			if (message.text().startsWith(`No key agreement key for ${bobDid.slice(0, 20)}…`)) {
				keyMissing = true;
			}
		});

		setStage('alice-creates-sealed-list');
		await createPrivateList(alice.page);
		await addTodo(alice.page, todos.kept);
		const delegatedAt = Date.now();
		await addTodo(alice.page, todos.delegated, { delegateDid: bobDid });
		result.list.address = await activeAddress(alice.page);
		remoteProgress(`list ${result.list.address}`);

		setStage('bob-opens-list-by-address');
		await openListByAddress(bob.page, result.list.address);
		await recordPath('afterOpen');

		setStage('bob-reads-delegated-todo');
		await expectTodo(bob.page, todos.delegated);
		result.replication.delegatedAToBMs = Date.now() - delegatedAt;
		remoteProgress(
			`Bob reads his todo ${result.replication.delegatedAToBMs} ms after it was added`
		);
		await recordPath('bobReadsHisTodo');
		// Alice's browser seals the todo's key for Bob with his key from the
		// account directory. When that has not reached her yet, the todo is
		// written with the key for her alone, and her session hands Bob his copy
		// on a later try (10 s, 30 s, 60 s … after): the wait above is then that
		// retry. Told by her console, as a note, not a check.
		result.sealed.bobsKeyMissingAtHandOver = keyMissing;
		await waitForAttribute(rowFor(bob.page, todos.delegated), 'data-role', 'delegate');
		result.sealed.hiddenForBob = await waitForHiddenCount(bob.page, 1);
		result.sealed.aliceOwnReadByBob =
			(await bob.page.getByText(todos.kept, { exact: true }).count()) > 0;
		if (result.sealed.aliceOwnReadByBob) {
			throw new Error('Bob reads Alice’s own todo: the list is not sealed for him');
		}

		setStage('bob-renames-delegated-todo');
		const renamedAt = Date.now();
		await renameTodo(bob.page, todos.delegated, todos.renamed);
		await waitForAttribute(bob.page.getByTestId('delegated-auth-state'), 'data-state', 'success');
		await waitForAttribute(
			bob.page.getByTestId('delegated-auth-state'),
			'data-action',
			'patch-fields'
		);
		setStage('alice-reads-bobs-rename');
		await expectTodo(alice.page, todos.renamed);
		result.replication.renameBToAMs = Date.now() - renamedAt;
		remoteProgress(`Alice reads Bob's rename ${result.replication.renameBToAMs} ms after it`);
		await recordPath('aliceReadsRename');

		setStage('alice-gives-bob-write-access');
		const grantedAt = Date.now();
		await grantWrite(alice.page, bobDid);
		// A note says the keys follow later: Alice found no public key for Bob.
		// Recorded, not failed on: the app keeps trying, and Bob's write below
		// is what has to work.
		result.sealed.keysLaterNote = (await alice.page.getByTestId('permission-key-note').count()) > 0;

		setStage('bob-writes-as-writer');
		await waitForAttribute(bob.page.getByTestId('active-list-role'), 'data-role', 'writer');
		result.replication.writeAccessAToBMs = Date.now() - grantedAt;
		// Written as soon as Bob may write, without waiting to read Alice's own
		// todo: a device that holds no key of the list yet waits for its copy
		// before the first write (7f76934). Whether the key was there already is
		// recorded.
		result.sealed.bobHeldListKeyBeforeWrite =
			(await bob.page.getByText(todos.kept, { exact: true }).count()) > 0;
		const wroteAt = Date.now();
		await addTodo(bob.page, todos.byBob);
		setStage('alice-reads-bobs-todo');
		await expectTodo(alice.page, todos.byBob);
		result.replication.writerBToAMs = Date.now() - wroteAt;
		remoteProgress(
			`Alice reads Bob's todo ${result.replication.writerBToAMs} ms after he wrote it`
		);
		await recordPath('aliceReadsBobsTodo');
		setStage('bob-reads-alices-own-todo');
		await expectTodo(bob.page, todos.kept);
		result.sealed.bobReadsAliceOwnAfterGrantMs = Date.now() - grantedAt;

		await recordPath('end');
		result.agents.a = { ...result.agents.a, ...(await brief(alice)) };
		result.agents.b = { ...result.agents.b, ...(await brief(bob)) };
		result.passed = true;
		setStage('completed');
		await Promise.all([
			alice.screenshot(`${outputDir}/alice-success.png`),
			bob.screenshot(`${outputDir}/bob-success.png`)
		]);
		result.evidence.screenshots = ['alice-success.png', 'bob-success.png'];
		return result;
	} catch (error) {
		result.error = error instanceof Error ? error.message : String(error);
		remoteProgress(`FAILED at stage "${result.evidence.stage}": ${result.error}`);
		if (alice.page && bob.page) await recordPath('atFailure', { check: false }).catch(() => {});
		const [diagnosticsA, diagnosticsB] = await Promise.allSettled([
			alice.diagnostics(),
			bob.diagnostics()
		]);
		if (diagnosticsA.status === 'fulfilled') {
			result.agents.a = { ...result.agents.a, diagnostics: diagnosticsA.value };
		}
		if (diagnosticsB.status === 'fulfilled') {
			result.agents.b = { ...result.agents.b, diagnostics: diagnosticsB.value };
		}
		await Promise.allSettled([
			alice.screenshot(`${outputDir}/alice-failure.png`),
			bob.screenshot(`${outputDir}/bob-failure.png`)
		]);
		throw Object.assign(error instanceof Error ? error : new Error(result.error), { result });
	} finally {
		await writeFile(`${outputDir}/result.json`, `${JSON.stringify(result, null, 2)}\n`);
		await Promise.allSettled([alice.close(), bob.close()]);
	}
}

/** What to keep of an agent's diagnostics on success. @param {TodoBrowserAgent} agent */
async function brief(agent) {
	const { peerId, databaseAddress, connections, appStamp, userAgent } = await agent.diagnostics();
	return { peerId, databaseAddress, connections, appStamp, userAgent };
}

/** @param {import('playwright').Page} page */
async function createPrivateList(page) {
	await openSection(page, 'listen');
	await page.getByTestId('new-list-create').click();
	await page.getByTestId('permissions-panel').waitFor({ state: 'visible', timeout: STEP_TIMEOUT });
	await openSection(page, 'aufgaben');
	await page
		.getByTestId('add-todo-delegate-toggle')
		.waitFor({ state: 'visible', timeout: STEP_TIMEOUT });
}

/** @param {import('playwright').Page} page */
async function activeAddress(page) {
	const el = page.getByTestId('active-database-address');
	await page.waitForFunction(
		() =>
			(document.querySelector('[data-testid="active-database-address"]')?.textContent ?? '')
				.trim()
				.startsWith('/orbitdb/'),
		undefined,
		{ timeout: STEP_TIMEOUT }
	);
	return ((await el.textContent()) ?? '').trim();
}

/**
 * Open the list by its address, with the retries a person makes: the manifest
 * fetch can time out while the browsers still find each other.
 *
 * @param {import('playwright').Page} page
 * @param {string} address
 */
async function openListByAddress(page, address) {
	await openSection(page, 'listen');
	await page.getByTestId('open-db-address-input').fill(address);
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		await page.getByTestId('open-db-button').click();
		const opened = await page
			.waitForFunction(
				(expected) =>
					(
						document.querySelector('[data-testid="active-database-address"]')?.textContent ?? ''
					).trim() === expected,
				address,
				{ timeout: STEP_TIMEOUT / 2 }
			)
			.then(
				() => true,
				() => false
			);
		if (opened) return;
		remoteProgress(`open by address failed (attempt ${attempt}/3), retrying`);
	}
	throw new Error(`Bob could not open ${address} after 3 attempts`);
}

/**
 * Add a todo and see it in the list; with `delegateDid`, handed to that DID.
 *
 * @param {import('playwright').Page} page
 * @param {string} text
 * @param {{ delegateDid?: string }} [delegation]
 */
async function addTodo(page, text, { delegateDid } = {}) {
	await openSection(page, 'aufgaben');
	await page.getByPlaceholder('What needs to be done?').fill(text);
	if (delegateDid) {
		const toggle = page.getByTestId('add-todo-delegate-toggle');
		if (!(await toggle.isChecked())) await toggle.check();
		await page.getByTestId('add-todo-delegate-did').fill(delegateDid);
	}
	await page.getByTestId('add-todo-submit').click();
	await expectTodo(page, text);
}

/** @param {import('playwright').Page} page @param {string} from @param {string} to */
async function renameTodo(page, from, to) {
	await openSection(page, 'aufgaben');
	const row = rowFor(page, from);
	await row.getByTestId('todo-edit').click();
	await row.getByTestId('todo-edit-input').fill(to);
	await row.getByTestId('todo-edit-save').click();
	await expectTodo(page, to);
}

/** @param {import('playwright').Page} page @param {string} did */
async function grantWrite(page, did) {
	await openSection(page, 'listen');
	await page.getByTestId('permission-did-input').fill(did);
	await page.getByTestId('permission-add').click();
	await page
		.locator(`[data-testid="permission-entry"][data-did="${did}"]`)
		.waitFor({ state: 'visible', timeout: STEP_TIMEOUT });
}

/** @param {import('playwright').Page} page @param {string} text */
async function expectTodo(page, text) {
	await openSection(page, 'aufgaben');
	await page.getByText(text, { exact: true }).waitFor({ state: 'visible', timeout: STEP_TIMEOUT });
}

/**
 * Wait until the page counts `count` todos it cannot open, and return the count.
 *
 * @param {import('playwright').Page} page
 * @param {number} count
 */
async function waitForHiddenCount(page, count) {
	await openSection(page, 'aufgaben');
	const handle = await page.waitForFunction(
		(expected) => {
			const text = document.querySelector('[data-testid="sealed-hidden-todos"]')?.textContent ?? '';
			const match = /\d+/.exec(text);
			return match && Number(match[0]) === expected ? Number(match[0]) : false;
		},
		count,
		{ timeout: STEP_TIMEOUT }
	);
	return /** @type {number} */ (await handle.jsonValue());
}

/**
 * @param {import('playwright').Locator} locator
 * @param {string} name
 * @param {string} value
 */
async function waitForAttribute(locator, name, value) {
	const deadline = Date.now() + STEP_TIMEOUT;
	let last = null;
	while (Date.now() < deadline) {
		last = (await locator.count()) > 0 ? await locator.first().getAttribute(name) : null;
		if (last === value) return;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(`waited ${STEP_TIMEOUT} ms for ${name}="${value}", last "${last}"`);
}

/** @param {import('playwright').Page} page @param {string} text */
function rowFor(page, text) {
	return page.locator(`[data-testid="todo-item"][data-todo-text="${text}"]`);
}
