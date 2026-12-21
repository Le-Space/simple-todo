import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	bundleImports,
	decide,
	parseRelayList,
	peerOf,
	relaysFromMarker,
	relaysInBundle,
	summary
} from './relay-watch.mjs';

const OLD = '12D3KooWQ8sQa1xB1J6X1cKkkzFzGqhLqVzV8p9d8q7r6s5t4u3v';
const NEW = '12D3KooWR9tRb2yC2K7Y2dLmmAGAHriMrWAW9q1e9r8s7t6u5v4w';
const OTHER = '12D3KooWS1uSc3zD3L8Z3eMmmBHBJsjNsXBX1r2f1s9t8u7v6w5x';
const at = (/** @type {string} */ host, /** @type {string} */ peer, dns = 'dns4') =>
	`/${dns}/${host}.2n6.me/tcp/443/tls/ws/p2p/${peer}`;

test('the build environment list splits on commas and drops blanks', () => {
	assert.deepEqual(parseRelayList(` ${at('a', OLD)}, ,${at('a', OLD, 'dns6')} `), [
		at('a', OLD),
		at('a', OLD, 'dns6')
	]);
	assert.deepEqual(parseRelayList(undefined), []);
});

test('only a relay-bootstrap.json with addresses counts as one', () => {
	assert.deepEqual(relaysFromMarker(JSON.stringify({ addresses: [at('a', OLD)] })), [at('a', OLD)]);
	// What a domain with a catch-all path answers for a file it does not have.
	assert.equal(relaysFromMarker('<!doctype html><html></html>'), null);
	assert.equal(relaysFromMarker(JSON.stringify({ addresses: [] })), null);
	assert.equal(relaysFromMarker(JSON.stringify({ name: 'main' })), null);
	assert.equal(relaysFromMarker(''), null);
});

test('a bundle yields its secure relay addresses, not the plain-ws development default', () => {
	const chunk = [
		`const rk="${at('still-poem-grit-dove', OLD)},${at('still-poem-grit-dove', OLD, 'dns6')}";`,
		`VITE_RELAY_BOOTSTRAP_ADDR_PROD:"${at('still-poem-grit-dove', OLD)}"`,
		`"/ip4/127.0.0.1/tcp/4001/ws/p2p/${OTHER}"`
	].join('');
	assert.deepEqual(relaysInBundle([chunk, '']), [
		at('still-poem-grit-dove', OLD),
		at('still-poem-grit-dove', OLD, 'dns6')
	]);
});

test('the crawl follows the document and the chunks it imports', () => {
	const document =
		'<link href="./_app/immutable/entry/start.A1.js"><script>import("./_app/immutable/entry/app.B2.js")</script>';
	assert.deepEqual(bundleImports(document, ''), [
		'_app/immutable/entry/start.A1.js',
		'_app/immutable/entry/app.B2.js'
	]);
	assert.deepEqual(
		bundleImports('import"../chunks/C3.js";import("./D4.js")', '_app/immutable/entry/app.B2.js'),
		['_app/immutable/chunks/C3.js', '_app/immutable/entry/D4.js']
	);
});

test('peerOf reads the peer id at the end of an address', () => {
	assert.equal(peerOf(at('a', NEW)), NEW);
	assert.equal(peerOf('/dns4/a.example/tcp/443/tls/ws'), null);
});

/** @param {string} app @param {string[] | null} relays */
const chapter = (app, relays, source = /** @type {const} */ ('marker')) => ({
	app,
	domain: `${app}.example.com`,
	relays,
	source: relays ? source : /** @type {const} */ ('unknown')
});

test('a chapter carrying a replaced relay is deployed again; one carrying current relays is not', () => {
	const current = [at('new', NEW), at('new', NEW, 'dns6'), at('other', OTHER)];
	const { stale, rows } = decide(
		[
			chapter('main', [at('old', OLD), at('old', OLD, 'dns6')], 'bundle'),
			chapter('acl01', [at('new', NEW)]),
			chapter('qr01', [at('new', NEW), at('other', OTHER)])
		],
		current
	);
	assert.deepEqual(stale, ['main']);
	assert.deepEqual(
		rows.map((row) => [row.app, row.status]),
		[
			['main', 'stale'],
			['acl01', 'current'],
			['qr01', 'current']
		]
	);
});

test('one gone relay among current ones is enough: the app would still dial it', () => {
	const { stale } = decide(
		[chapter('privacy01', [at('new', NEW), at('old', OLD)])],
		[at('new', NEW)]
	);
	assert.deepEqual(stale, ['privacy01']);
});

test('a new relay alone does not redeploy a chapter whose relays are all still current', () => {
	const { stale } = decide([chapter('acl01', [at('new', NEW)])], [at('new', NEW), at('x', OTHER)]);
	assert.deepEqual(stale, []);
});

test('nothing is deployed while Aleph lists no relay: the build would find none either', () => {
	const { stale, rows } = decide([chapter('main', [at('old', OLD)])], []);
	assert.deepEqual(stale, []);
	assert.equal(rows[0].status, 'skipped');
});

test('a chapter whose relays could not be read is reported, never deployed', () => {
	const { stale, rows } = decide([chapter('escrow01', null)], [at('new', NEW)]);
	assert.deepEqual(stale, []);
	assert.equal(rows[0].status, 'unknown');
});

test('the summary names what goes live again', () => {
	const current = [at('new', NEW)];
	const decision = decide([chapter('main', [at('old', OLD)], 'bundle')], current);
	const text = summary(decision, current);
	assert.match(text, /`new\.2n6\.me` …/);
	assert.match(text, /\| main \| main\.example\.com \|/);
	assert.match(text, /Deploying again: \*\*main\*\*/);
	assert.match(summary(decide([], []), []), /Aleph lists no current Le Space relay/);
});
