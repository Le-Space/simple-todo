import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectTests, summarize } from './playwright-summary.mjs';

// The shape Playwright 1.61's JSON reporter writes: a suite per file (titled
// with the file, relative to testDir), describe blocks as nested suites.
const spec = (title, line, status, annotations = []) => ({
	title,
	file: 'consent-screen.spec.js',
	line,
	tests: [{ status, annotations }]
});
const report = (specs, errors = []) => ({
	config: { rootDir: '/repo/apps/escrow01/e2e' },
	suites: [
		{
			title: 'consent-screen.spec.js',
			file: 'consent-screen.spec.js',
			specs: [],
			suites: [{ title: 'Consent screen', file: 'consent-screen.spec.js', specs }]
		}
	],
	errors
});

test('summary: a test that needed its retry is named, with where it lives', () => {
	const { markdown, annotations } = summarize(
		report([spec('opens', 10, 'expected'), spec('waits neutrally', 117, 'flaky')]),
		'escrow01',
		'/repo'
	);
	assert.match(markdown, /1 passed · 0 failed · 1 flaky · 0 skipped/);
	assert.match(
		markdown,
		/### Flaky.*run is red\n\n- `apps\/escrow01\/e2e\/consent-screen\.spec\.js:117` Consent screen › waits neutrally/
	);
	assert.deepEqual(annotations, [
		'::error file=apps/escrow01/e2e/consent-screen.spec.js,line=117::Flaky (failed once, passed on the retry): Consent screen › waits neutrally'
	]);
});

test('summary: switched-off tests are listed with the reason they carry', () => {
	const { markdown, annotations } = summarize(
		report([
			spec('the registry survives a reload', 50, 'skipped', [{ type: 'fixme' }]),
			spec('meets over WebRTC', 60, 'skipped', [{ type: 'skip', description: 'needs the VPN off' }])
		]),
		'escrow01',
		'/repo'
	);
	assert.match(markdown, /### Skipped: not checked in this run/);
	assert.match(markdown, /:50` Consent screen › the registry survives a reload \(fixme\)/);
	assert.match(markdown, /:60` Consent screen › meets over WebRTC \(skip: needs the VPN off\)/);
	// Skipped is reported, not annotated: 21 fixme tests would bury the one
	// annotation that matters.
	assert.deepEqual(annotations, []);
});

test('summary: a failure is annotated before the flaky ones', () => {
	const { annotations } = summarize(
		report([spec('wobbles', 20, 'flaky'), spec('breaks', 30, 'unexpected')]),
		'escrow01',
		'/repo'
	);
	assert.deepEqual(
		annotations.map((a) => a.split('::')[2].split(':')[0]),
		['Failed', 'Flaky (failed once, passed on the retry)']
	);
});

test('summary: an all-green run has only its counts', () => {
	const { markdown } = summarize(report([spec('opens', 10, 'expected')]), 'escrow01', '/repo');
	assert.equal(
		markdown,
		'## Browser specs: escrow01\n\n1 passed · 0 failed · 0 flaky · 0 skipped\n'
	);
});

test('summary: an error outside any test is shown by its first line', () => {
	const { markdown } = summarize(
		report([], [{ message: 'Error: Timed out waiting 240000ms from config.webServer.\n    at …' }]),
		'escrow01',
		'/repo'
	);
	assert.match(
		markdown,
		/### Errors outside any test\n\n- Error: Timed out waiting 240000ms from config\.webServer\.\n/
	);
});

test('collect: describe blocks become the title path, the file suite does not', () => {
	const [t] = collectTests(report([spec('opens', 10, 'expected')]), '/repo');
	assert.equal(t.title, 'Consent screen › opens');
	assert.equal(t.file, 'apps/escrow01/e2e/consent-screen.spec.js');
});
