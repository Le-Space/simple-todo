// What a chapter's browser specs did, in the job summary: every test that
// failed, needed its retry, or did not run. Playwright's console output shows
// only counts for most of that, and a green job used to hide a test that failed
// once and passed on its retry ("flaky"). The configs now fail the run for
// those (`failOnFlakyTests`); this says which test it was, and which tests are
// switched off with test.fixme or test.skip and so are never checked at all.
//
//   node .github/playwright-summary.mjs <playwright-results.json> <chapter>
//
// Reads the JSON reporter's output, appends Markdown to $GITHUB_STEP_SUMMARY
// and prints one ::error annotation per flaky or failed test. It never fails:
// the browser-specs step has already said whether the run is red.

import { appendFileSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Every test in the report, with its title path and where it is defined. A
 * spec's `file` is relative to the config's testDir, so the location is made
 * relative to `root` (the repository) for the summary and the annotations.
 */
export function collectTests(report, root = REPO_ROOT) {
	const testDir = report.config?.rootDir ?? root;
	const tests = [];
	const walk = (suite, titles) => {
		const path = suite.title ? [...titles, suite.title] : titles;
		for (const spec of suite.specs ?? []) {
			const file = relative(root, join(testDir, spec.file));
			for (const test of spec.tests ?? []) {
				tests.push({
					// The file's own suite carries the file name as its title.
					title: [...path.slice(1), spec.title].join(' › '),
					location: `${file}:${spec.line}`,
					file,
					line: spec.line,
					status: test.status,
					reason: skipReason(test)
				});
			}
		}
		for (const child of suite.suites ?? []) walk(child, path);
	};
	for (const suite of report.suites ?? []) walk(suite, []);
	return tests;
}

function skipReason(test) {
	const note = (test.annotations ?? []).find((a) => a.type === 'fixme' || a.type === 'skip');
	if (!note) return null;
	return note.description ? `${note.type}: ${note.description}` : note.type;
}

export function summarize(report, chapter, root = REPO_ROOT) {
	const tests = collectTests(report, root);
	const by = (status) => tests.filter((t) => t.status === status);
	const flaky = by('flaky');
	const failed = by('unexpected');
	const skipped = by('skipped');
	const passed = by('expected');

	const line = (t) => `- \`${t.location}\` ${t.title}${t.reason ? ` (${t.reason})` : ''}`;
	const section = (heading, list) =>
		list.length ? [`### ${heading}`, '', ...list.map(line), ''] : [];
	const errors = (report.errors ?? []).map((e) => e.message ?? String(e));

	const markdown = [
		`## Browser specs: ${chapter}`,
		'',
		`${passed.length} passed · ${failed.length} failed · ${flaky.length} flaky · ${skipped.length} skipped`,
		'',
		...section('Failed', failed),
		...section('Flaky: failed first, passed on the retry, so the run is red', flaky),
		...section('Skipped: not checked in this run', skipped),
		...(errors.length
			? ['### Errors outside any test', '', ...errors.map((m) => `- ${m.split('\n')[0]}`), '']
			: [])
	].join('\n');

	const annotations = [
		...failed.map((t) => ({ t, kind: 'Failed' })),
		...flaky.map((t) => ({ t, kind: 'Flaky (failed once, passed on the retry)' }))
	].map(({ t, kind }) => `::error file=${t.file},line=${t.line}::${kind}: ${t.title}`);

	return { markdown, annotations };
}

function main() {
	const [file, chapter = 'unknown'] = process.argv.slice(2);
	let report;
	try {
		report = JSON.parse(readFileSync(file, 'utf8'));
	} catch (error) {
		// Playwright never got as far as its reporter, e.g. the preview server
		// did not start. The browser-specs step's log says why.
		const note = `## Browser specs: ${chapter}\n\nNo Playwright report (${error.code ?? error.message}).\n`;
		if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, note);
		console.log(note);
		return;
	}
	const { markdown, annotations } = summarize(report, chapter);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
	console.log(markdown);
	for (const a of annotations) console.log(a);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	main();
}
