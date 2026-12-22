#!/usr/bin/env node
/**
 * Relay watch: deploy a chapter again once the relays it was built with are gone.
 *
 * A chapter dials first the relays Aleph listed when it was built:
 * `tools/aleph/resolve-aleph-bootstrap.mjs` bakes them in as
 * `VITE_RELAY_BOOTSTRAP_ADDR_PROD`. A relay is replaced whenever orbitdb-relay
 * is updated: the old VM is forgotten, and the new one has a new 2n6.me name
 * and a new peer id. A push deploys only the chapters whose own files it
 * changed, so a chapter nobody touched goes on dialling a relay that no longer
 * exists. simple-todo.le-space.de was built at 07:27 UTC on 2026-12-16, its
 * relay was replaced at 17:47 the same day, and five days later every visitor
 * still waited for that dial to fail. `main` then asks Aleph by itself; the
 * other chapters do not.
 *
 * So every hour this reads which relays each live chapter carries — from
 * `/relay-bootstrap.json`, which the deploy writes beside the site, or, for a
 * build from before that file, from the relay addresses in its bundle — asks
 * Aleph which of Le Space's relays are current, with the same discovery the
 * build uses, and names the chapters that carry a relay Aleph no longer lists.
 * The workflow deploys those again.
 *
 * Usage:
 *   node .github/relay-watch.mjs --write <file>
 *       the deploy: write VITE_RELAY_BOOTSTRAP_ADDR_PROD as <file>
 *   node .github/relay-watch.mjs
 *       the watch: check the live chapters, `stale=<apps>` to GITHUB_OUTPUT
 */
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where the deploy puts the list, beside the site's index.html. */
export const MARKER = 'relay-bootstrap.json';

const FETCH_TIMEOUT_MS = 15_000;

/** A bundle is a few dozen files; this only stops a runaway crawl. */
const MAX_BUNDLE_FILES = 400;

/**
 * A relay address a browser on https can dial: a secure WebSocket with a
 * peer id. The plain-`ws` development defaults in every bundle do not match.
 */
const RELAY_ADDRESS =
	/\/(?:dns4|dns6|dns|ip4|ip6)\/[A-Za-z0-9.:-]+\/tcp\/\d+\/(?:tls\/ws|wss)\/p2p\/[1-9A-HJ-NP-Za-km-z]{46,}/g;

/**
 * The relay list as the build environment holds it.
 *
 * @param {string | undefined} value comma separated
 * @returns {string[]}
 */
export function parseRelayList(value) {
	return String(value ?? '')
		.split(',')
		.map((address) => address.trim())
		.filter(Boolean);
}

/**
 * The relays a deployed `relay-bootstrap.json` names, or null when the answer
 * is not that file. A build from before the file answers with a 404 today,
 * but a domain with a catch-all path would answer with its index.html.
 *
 * @param {string} text
 * @returns {string[] | null}
 */
export function relaysFromMarker(text) {
	try {
		const { addresses } = JSON.parse(text);
		if (!Array.isArray(addresses)) return null;
		const relays = addresses.filter((address) => typeof address === 'string' && address);
		return relays.length > 0 ? relays : null;
	} catch {
		return null;
	}
}

/**
 * The relay addresses in a bundle's JavaScript, for builds from before
 * `relay-bootstrap.json`.
 *
 * @param {string[]} sources
 * @returns {string[]}
 */
export function relaysInBundle(sources) {
	return [...new Set(sources.flatMap((source) => source.match(RELAY_ADDRESS) ?? []))];
}

/**
 * The paths of the JavaScript a SvelteKit page loads, found in one file.
 *
 * @param {string} source
 * @param {string} from the path of that file, '' for the document
 * @returns {string[]}
 */
export function bundleImports(source, from) {
	const found = new Set(source.match(/_app\/immutable\/[A-Za-z0-9_./-]+\.js/g) ?? []);
	const dir = posix.dirname(from);
	for (const [, relative] of source.matchAll(/["'](\.\.?\/[A-Za-z0-9_./-]+\.js)["']/g)) {
		if (from) found.add(posix.normalize(posix.join(dir, relative)));
	}
	return [...found];
}

/** @param {string} address */
export function peerOf(address) {
	return /\/p2p\/([^/]+)$/.exec(address)?.[1] ?? null;
}

/**
 * @typedef {object} Chapter
 * @property {string} app
 * @property {string} domain
 * @property {string[] | null} relays what the live build carries; null when unknown
 * @property {'marker' | 'bundle' | 'unknown'} source
 * @property {string} [error]
 */

/**
 * Which chapters to deploy again: those carrying a relay Aleph no longer
 * lists. Nothing when Aleph lists no relay at all — a deploy would then find
 * none either, and fail — and nothing for a chapter whose relays could not be
 * read.
 *
 * @param {Chapter[]} chapters
 * @param {string[]} current the addresses discovery returns now
 * @returns {{ stale: string[], rows: Array<Chapter & { gone: string[], status: 'current' | 'stale' | 'unknown' | 'skipped' }> }}
 */
export function decide(chapters, current) {
	const live = new Set(current.map(peerOf).filter(Boolean));
	const rows = chapters.map((chapter) => {
		const gone = (chapter.relays ?? []).filter((address) => !live.has(peerOf(address)));
		/** @type {'current' | 'stale' | 'unknown' | 'skipped'} */
		let status;
		if (chapter.relays == null) status = 'unknown';
		else if (live.size === 0) status = 'skipped';
		else status = gone.length > 0 ? 'stale' : 'current';
		return { ...chapter, gone, status };
	});
	return { stale: rows.filter((row) => row.status === 'stale').map((row) => row.app), rows };
}

/** @param {string} address */
const short = (address) => {
	const host = address.split('/')[2] ?? address;
	const peer = peerOf(address) ?? '';
	return `\`${host}\` …${peer.slice(-4)}`;
};

/**
 * @param {ReturnType<typeof decide>} decision
 * @param {string[]} current
 */
export function summary({ stale, rows }, current) {
	const peers = [...new Set(current)].filter((address) => address.startsWith('/dns4/'));
	const lines = [
		'## Relay watch',
		'',
		current.length === 0
			? 'Aleph lists no current Le Space relay. Nothing is deployed: a build would find none either.'
			: `Current relays on Aleph: ${(peers.length ? peers : current).map(short).join(', ')}`,
		'',
		'| Chapter | Domain | Relays it carries | Read from | |',
		'| --- | --- | --- | --- | --- |',
		...rows.map((row) => {
			const relays = row.relays
				?.filter((a) => !a.startsWith('/dns6/'))
				.map(short)
				.join(', ');
			const status = {
				current: '✅ current',
				stale: `🔁 gone: ${row.gone
					.filter((a) => !a.startsWith('/dns6/'))
					.map(short)
					.join(', ')}`,
				unknown: `❔ ${row.error ?? 'not readable'}`,
				skipped: '—'
			}[row.status];
			return `| ${row.app} | ${row.domain} | ${relays || '—'} | ${row.source} | ${status} |`;
		}),
		'',
		stale.length ? `Deploying again: **${stale.join(' ')}**` : 'Nothing to deploy.'
	];
	return `${lines.join('\n')}\n`;
}

/** @param {string} url */
async function fetchText(url) {
	const response = await fetch(url, {
		headers: { 'cache-control': 'no-cache' },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`${response.status} for ${url}`);
	return response.text();
}

/**
 * What the live build of one chapter carries.
 *
 * @param {{ app: string, domain: string }} chapter
 * @returns {Promise<Chapter>}
 */
async function readChapter({ app, domain }) {
	const origin = `https://${domain}`;
	try {
		const marker = relaysFromMarker(await fetchText(`${origin}/${MARKER}`).catch(() => ''));
		if (marker) return { app, domain, relays: marker, source: 'marker' };

		const document = await fetchText(`${origin}/`);
		const sources = [];
		const queue = bundleImports(document, '');
		const seen = new Set(queue);
		while (queue.length > 0 && seen.size <= MAX_BUNDLE_FILES) {
			const path = /** @type {string} */ (queue.shift());
			// A string that only looks like an import (wasm glue names files it
			// never loads) must not cost the chapter its answer.
			const source = await fetchText(`${origin}/${path}`).catch(() => '');
			sources.push(source);
			for (const next of bundleImports(source, path)) {
				if (!seen.has(next)) {
					seen.add(next);
					queue.push(next);
				}
			}
		}
		const relays = relaysInBundle(sources);
		return relays.length > 0
			? { app, domain, relays, source: 'bundle' }
			: { app, domain, relays: null, source: 'unknown', error: 'no relay address in the bundle' };
	} catch (error) {
		return {
			app,
			domain,
			relays: null,
			source: 'unknown',
			error: error instanceof Error ? error.message : String(error)
		};
	}
}

/** Every chapter with a domain, from its own chapter.json. */
function listChapters() {
	const apps = new URL('../apps/', import.meta.url);
	return readdirSync(apps, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.flatMap((entry) => {
			try {
				const { name, aleph } = JSON.parse(
					readFileSync(new URL(`${entry.name}/chapter.json`, apps), 'utf8')
				);
				return aleph?.domain ? [{ app: name ?? entry.name, domain: aleph.domain }] : [];
			} catch {
				return [];
			}
		})
		.sort((a, b) => a.app.localeCompare(b.app));
}

async function watch() {
	const { discoverScopedBootstrapMultiaddrs } = await import(
		'../packages/net/src/aleph-bootstrap-discovery.js'
	);
	const [current, chapters] = await Promise.all([
		discoverScopedBootstrapMultiaddrs(),
		Promise.all(listChapters().map(readChapter))
	]);
	const decision = decide(chapters, current);
	const text = summary(decision, current);
	console.log(text);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(process.env.GITHUB_OUTPUT, `stale=${decision.stale.join(' ')}\n`);
	}
}

/** @param {string} file */
function write(file) {
	const addresses = parseRelayList(process.env.VITE_RELAY_BOOTSTRAP_ADDR_PROD);
	if (addresses.length === 0) {
		throw new Error('VITE_RELAY_BOOTSTRAP_ADDR_PROD is empty: the build carries no relay.');
	}
	writeFileSync(file, `${JSON.stringify({ addresses }, null, '\t')}\n`);
	console.log(`${file}: ${addresses.length} relay address(es)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const at = process.argv.indexOf('--write');
	if (at >= 0) {
		const file = process.argv[at + 1];
		if (!file) throw new Error('--write needs a file');
		write(file);
	} else {
		await watch();
	}
}
