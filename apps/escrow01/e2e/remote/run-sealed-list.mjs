#!/usr/bin/env node
/**
 * The sealed-list scenario across two networks (sealed-list-scenario.mjs), as
 * remote-replication.yml runs it after the main one, on the same VM: named in
 * chapter.json (`ci.remoteScenarios`), run from the chapter's folder.
 *
 *   REMOTE_PROVIDER=local REQUIRE_PUBLIC_RELAY=true \
 *   REMOTE_APP_URL=https://escrow01.le-space.de node e2e/remote/run-sealed-list.mjs
 *
 * With `local`, browser B is a second Chromium on this machine, reached through
 * `chromium.connect` as the VM's is, so the virtual authenticator crosses the
 * same protocol. That run rents nothing.
 *
 * WebRTC is off in both browsers unless REMOTE_WEBRTC=on: the scenario is to
 * show the circuit, and with WebRTC on the browsers connect directly.
 */
import { appendFile } from 'node:fs/promises';
import { githubRunLinks, openBrowserPair } from '@simple-todo/e2e-kit/remote/providers.mjs';
import { remoteProgress } from './agent.mjs';
import { runSealedListScenario } from './sealed-list-scenario.mjs';

const appUrl = process.env.REMOTE_APP_URL || 'https://escrow01.le-space.de';
const provider = process.env.REMOTE_PROVIDER || 'aleph';
const outputDir = process.env.REMOTE_OUTPUT_DIR || 'test-results/remote-sealed-list';
const webrtc = process.env.REMOTE_WEBRTC === 'on';

const { browserA, browserB, remoteEvidence } = await openBrowserPair(provider, {
	connectLocal: true
});
const { runUrl, artifactsUrl } = githubRunLinks();

try {
	const result = await runSealedListScenario({
		browserA,
		browserB,
		appUrl,
		outputDir,
		remoteProvider: provider,
		remoteEvidence,
		webrtc
	});
	result.evidence.githubRunUrl = runUrl;
	result.evidence.githubArtifactsUrl = artifactsUrl;
	console.log(JSON.stringify(result, null, 2));
	await summary(passedSummary(result));
} catch (error) {
	const result = /** @type {any} */ (error)?.result;
	await summary(
		`## Remote sealed list — escrow01\n\n` +
			`**Result:** ❌ failed at \`${result?.evidence?.stage ?? 'unknown'}\`\n\n` +
			`**Reason:** ${result?.error ?? (error instanceof Error ? error.message : String(error))}\n\n` +
			(result?.path?.atFailure
				? `**Path at the failure:** ${pathLine(result.path.atFailure)}\n\n`
				: '') +
			`Diagnostics, screenshots and result.json are in the workflow artifact.\n`
	);
	throw error;
} finally {
	await Promise.allSettled([browserA.close(), browserB.close()]);
}

/** @param {{ aToB: string, bToA: string }} path */
function pathLine({ aToB, bToA }) {
	return `Alice→Bob ${aToB}; Bob→Alice ${bToA}`;
}

/** @param {any} result */
function passedSummary(result) {
	const { a, b } = result.agents;
	const r = result.replication;
	const s = result.sealed;
	const yesNo = (/** @type {boolean} */ value) => (value ? 'yes' : 'no');
	return (
		`## Remote sealed list — escrow01\n\n` +
		`**Result:** ✅ passed\n\n` +
		`Alice and Bob each with a passkey (a virtual authenticator with PRF), on two networks. ` +
		`Alice's private list is sealed; she hands one todo to Bob.\n\n` +
		`| | Alice (browser A) | Bob (browser B) |\n| --- | --- | --- |\n` +
		`| Provider | GitHub/local Playwright | ${provider} |\n` +
		`| DID | \`${a.did}\` | \`${b.did}\` |\n` +
		`| Peer ID | \`${a.peerId}\` | \`${b.peerId}\` |\n` +
		`| List | \`${result.list.address}\` | opened by address |\n\n` +
		`| Step | Result |\n| --- | --- |\n` +
		`| Bob reads the todo handed to him | ${r.delegatedAToBMs} ms after Alice added it` +
		(s.bobsKeyMissingAtHandOver
			? ` (Bob's key had not reached Alice's browser when she handed it over; a later try of hers gave him his copy)`
			: '') +
		` |\n` +
		`| Alice's own todo, for Bob | sealed (${s.hiddenForBob} hidden), not read |\n` +
		`| Bob renames his todo (signed); Alice reads it | ${r.renameBToAMs} ms |\n` +
		`| Write access reaches Bob's browser | ${r.writeAccessAToBMs} ms (keys "later" note: ${yesNo(s.keysLaterNote)}) |\n` +
		`| Bob writes as a writer; Alice reads it | ${r.writerBToAMs} ms (list key there before the write: ${yesNo(s.bobHeldListKeyBeforeWrite)}) |\n` +
		`| Bob reads Alice's own todo after the grant | ${s.bobReadsAliceOwnAfterGrantMs} ms |\n\n` +
		`**Path between A and B**, by \`limited\`, each browser's own view. ` +
		(webrtc
			? `WebRTC on: a direct connection is allowed.\n\n`
			: `WebRTC off in both browsers (the app's setting), so no direct connection: ` +
				`what crossed went over a relay's circuit or came from the relay.\n\n`) +
		`| Moment | Alice → Bob | Bob → Alice |\n| --- | --- | --- |\n` +
		[
			['Bob opened the list', 'afterOpen'],
			['Bob reads his todo', 'bobReadsHisTodo'],
			['Alice reads his rename', 'aliceReadsRename'],
			["Alice reads Bob's todo", 'aliceReadsBobsTodo'],
			['End', 'end']
		]
			.map(([label, key]) => `| ${label} | ${result.path[key].aToB} | ${result.path[key].bToA} |\n`)
			.join('') +
		`\n` +
		(runUrl ? `- [GitHub workflow run](${runUrl})\n` : '') +
		(artifactsUrl ? `- [Screenshots and result JSON](${artifactsUrl})\n` : '') +
		(provider === 'aleph'
			? `- Aleph INSTANCE: \`${remoteEvidence.instanceHash ?? 'unknown'}\`\n` +
				`- CRN/region: \`${remoteEvidence.crnName ?? remoteEvidence.crnHash ?? 'unknown'}\` / \`${remoteEvidence.region ?? 'unknown'}\`\n`
			: '')
	);
}

/** @param {string} text */
async function summary(text) {
	if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
	else remoteProgress(`step summary:\n${text}`);
}
