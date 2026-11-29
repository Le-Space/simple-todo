import { defineConfig, devices } from '@playwright/test';
import { PREVIEW_PORT } from '@simple-todo/e2e-kit/preview-origin.mjs';

// `e2e/start-e2e-server.mjs` already reads this; the config did not, so setting
// it moved the preview server without moving what Playwright waited for and
// what the tests browsed to. Two checkouts of this repo therefore could not run
// their suites at the same time — and worse, a preview left behind by another
// branch on 4173 would be silently used instead, so a suite could pass or fail
// against an app it never built. That is not hypothetical: it produced three
// contradictory runs before the page snapshot gave it away.
const previewPort = PREVIEW_PORT;

export default defineConfig({
	// One retry in CI, none locally. The retry stays: whether a test passes on
	// its second try tells a wobble from a plain failure, and the log says which
	// ("flaky" or "failed"). But a test that needed it still fails the run, so
	// green means every test passed on its first try.
	retries: process.env.CI ? 1 : 0,
	failOnFlakyTests: !!process.env.CI,
	// One worker: every spec drives two browsers that have to meet through
	// the single relay this suite starts, and eight at once do not. Measured on
	// acl01: 2 of 4 runs red on the frozen branch, 3 of 4 here, green with one
	// worker. Chapters run in parallel through the matrix instead.
	workers: 1,

	webServer: {
		command: 'node ../../packages/e2e-kit/src/start-e2e-server.mjs',
		port: previewPort,
		reuseExistingServer: false,
		timeout: 240000
	},
	testDir: 'e2e',
	timeout: 60000,
	expect: {
		timeout: 30000
	},
	use: {
		// Without this, Playwright puts no limit on a single action: a `click()`
		// or `fill()` whose element never becomes actionable waits until the test
		// timeout, and the error names the line that gave up rather than the
		// locator that hung. That is why the relay-button failures could only
		// ever say "no wallet" — the harness was stuck inside `prepare()` with
		// nothing bounding it. Matched to the expect timeout so a slow action and
		// a slow assertion fail the same way.
		actionTimeout: 30_000,
		baseURL: `http://localhost:${previewPort}`,
		// Capture screenshots on failure
		screenshot: 'only-on-failure',
		// Record video on first retry
		video: 'retain-on-failure',
		// Collect trace on failure
		trace: 'on-first-retry'
	},
	// Run the suite against Chrome/Chromium only.
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'] }
		}
	]
});
