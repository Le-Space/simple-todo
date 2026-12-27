import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checked, merged, page } from './published.mjs';

const script = fileURLToPath(new URL('published.mjs', import.meta.url));
const cid = (/** @type {string} */ letter) => `bafybei${letter.repeat(52)}`;
const entry = (over = {}) => ({
	app: 'qr01',
	domain: 'qr01.le-space.de',
	cid: cid('a'),
	commit: '1'.repeat(40),
	run: 'https://github.com/Le-Space/simple-todo/actions/runs/1',
	at: '2026-12-27T10:00:00Z',
	...over
});

test('takes a deploy, and refuses what is none', () => {
	assert.deepEqual(checked({ ...entry(), extra: 'x' }), entry());
	assert.throws(() => checked(entry({ cid: '' })), /cid/);
	assert.throws(() => checked(entry({ cid: `Qm${'a'.repeat(44)}` })), /cid/);
	assert.throws(() => checked(entry({ domain: 'a|b' })), /domain/);
});

test('newest first, and the same files from the same commit are no news', () => {
	const first = entry();
	const again = entry({ at: '2026-12-27T11:00:00Z' });
	const next = entry({ cid: cid('b'), at: '2026-12-27T12:00:00Z' });
	assert.deepEqual(merged([], [first]), [first]);
	assert.deepEqual(merged([first], [again]), [first]);
	assert.deepEqual(merged([first], [next]), [next, first]);
	// Back to earlier files: that is news, the domain serves something else than before.
	const back = entry({ at: '2026-12-27T13:00:00Z' });
	assert.deepEqual(merged([next, first], [back]), [back, next, first]);
});

test('the page names what each domain serves now, and what it served before', () => {
	const old = entry();
	const now = entry({ cid: cid('b'), at: '2026-12-27T12:00:00Z' });
	const text = page([now, old]);
	const [head, before] = text.split('## Before');
	assert.ok(head.includes(now.cid) && !head.includes(old.cid));
	assert.ok(before.includes(old.cid) && !before.includes(now.cid));
	assert.ok(head.includes('https://dns.google/query?name=_dnslink.qr01.le-space.de&type=TXT'));
	assert.ok(!page([now]).includes('## Before'));
});

test('as the deploy runs it: a record per chapter, then one merge', () => {
	const dir = mkdtempSync(join(tmpdir(), 'published-'));
	const { app, domain, commit, run } = entry();
	execFileSync('node', [script, 'record', join(dir, 'records', 'qr01.json')], {
		env: { ...process.env, APP: app, DOMAIN: domain, CID: cid('c'), COMMIT: commit, RUN_URL: run }
	});
	execFileSync('node', [script, 'merge', join(dir, 'records'), dir]);
	assert.equal(JSON.parse(readFileSync(join(dir, 'published.json'), 'utf8'))[0].cid, cid('c'));
	assert.ok(readFileSync(join(dir, 'README.md'), 'utf8').includes(cid('c')));
	// A run that published nothing leaves the files alone.
	execFileSync('node', [script, 'merge', join(dir, 'none'), dir]);
	assert.equal(JSON.parse(readFileSync(join(dir, 'published.json'), 'utf8')).length, 1);
});
