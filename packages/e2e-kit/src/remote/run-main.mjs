import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLAYWRIGHT_RUNNER_VERSION } from '@le-space/playwright';
import { githubRunLinks, openBrowserPair } from './providers.mjs';
import { runMainRemoteScenario } from './main-scenario.mjs';
import { TodoBrowserAgent, remoteProgress } from './agent.mjs';

const appUrl = process.env.REMOTE_APP_URL || 'https://simple-todo.le-space.de';
const provider = process.env.REMOTE_PROVIDER || 'aleph';
const outputDir = process.env.REMOTE_OUTPUT_DIR || 'test-results/remote-main';
// `default` for a chapter whose consent dialog has no field for three Spanish
// words (main); see runMainRemoteScenario.
const sharedList = process.env.REMOTE_SHARED_LIST === 'default' ? 'default' : 'mnemonic';
// A chapter whose page the kit's agent cannot drive names its own, relative to
// the chapter: escrow01 keeps the todos and the network in sections and joins a
// shared list in its lists tab (#128), not in the start dialog.
const Agent = process.env.REMOTE_AGENT
	? (await import(pathToFileURL(resolve(process.env.REMOTE_AGENT)).href)).TodoBrowserAgent
	: TodoBrowserAgent;
remoteProgress(`agent: ${process.env.REMOTE_AGENT || 'the kit’s'}, shared list: ${sharedList}`);

const { browserA, browserB, remoteEvidence } = await openBrowserPair(provider);

try {
	const result = await runMainRemoteScenario({
		browserA,
		browserB,
		appUrl,
		outputDir,
		remoteProvider: provider,
		remoteEvidence,
		sharedList,
		Agent
	});
	const { runUrl: githubRunUrl, artifactsUrl: githubArtifactsUrl } = githubRunLinks();
	result.evidence.githubRunUrl = githubRunUrl;
	result.evidence.githubArtifactsUrl = githubArtifactsUrl;
	console.log(JSON.stringify(result, null, 2));
	if (process.env.GITHUB_STEP_SUMMARY) {
		await writeFile(
			process.env.GITHUB_STEP_SUMMARY,
			`## Remote OrbitDB replication — main\n\n` +
				`**Result:** ✅ passed\n\n` +
				`| Evidence | Agent A | Agent B |\n| --- | --- | --- |\n` +
				`| Provider | GitHub/local Playwright | ${provider} |\n` +
				(result.sharedMnemonic
					? `| Shared mnemonic | \`${result.sharedMnemonic}\` | \`${result.sharedMnemonic}\` |\n`
					: `| Shared list | the chapter's default list | the chapter's default list |\n`) +
				`| Peer ID | \`${result.agents.a.peerId}\` | \`${result.agents.b.peerId}\` |\n` +
				`| OrbitDB address | \`${result.agents.a.databaseAddress}\` | \`${result.agents.b.databaseAddress}\` |\n` +
				`| A → B replication | ${result.replication.aToBMs} ms | observed |\n` +
				`| B → A replication | observed | ${result.replication.bToAMs} ms |\n` +
				// Each browser's own view of its connection to the other one.
				`| Path to the other browser, before the first todo | ${result.path.beforeFirstTodo.aToB} | ${result.path.beforeFirstTodo.bToA} |\n` +
				`| Path to the other browser, after both todos | ${result.path.afterReplication.aToB} | ${result.path.afterReplication.bToA} |\n\n` +
				`### Evidence\n\n` +
				(githubRunUrl ? `- [GitHub workflow run](${githubRunUrl})\n` : '') +
				(githubArtifactsUrl
					? `- [Success screenshots and result JSON](${githubArtifactsUrl})\n`
					: '') +
				(provider === 'aleph'
					? `- Aleph INSTANCE: \`${remoteEvidence.instanceHash ?? 'unknown'}\`\n- CRN/region: \`${remoteEvidence.crnName ?? remoteEvidence.crnHash ?? 'unknown'}\` / \`${remoteEvidence.region ?? 'unknown'}\`\n- Playwright: \`${PLAYWRIGHT_RUNNER_VERSION}\`\n`
					: ''),
			{ flag: 'a' }
		);
	}
} catch (error) {
	const result = error?.result;
	if (process.env.GITHUB_STEP_SUMMARY) {
		await writeFile(
			process.env.GITHUB_STEP_SUMMARY,
			`## Remote OrbitDB replication — main\n\n` +
				`**Result:** ❌ failed\n\n` +
				`**Reason:** ${result?.error ?? error?.message ?? String(error)}\n\n` +
				(result?.path?.atFailure
					? `**Path between the browsers at the failure:** A→B ${result.path.atFailure.aToB}; B→A ${result.path.atFailure.bToA}\n\n`
					: '') +
				`Detailed diagnostics and screenshots are available in the workflow artifact.\n`,
			{ flag: 'a' }
		);
	}
	throw error;
} finally {
	await Promise.allSettled([browserA.close(), browserB.close()]);
}
