#!/usr/bin/env node
/**
 * Which apps a change concerns — for testing, and for deploying.
 *
 * Testing (the default): an app's own folder concerns that app, and anything
 * else — packages, tools, the workflows — concerns all of them, because that is
 * exactly what the split into packages made possible to break everywhere at
 * once. The root lockfile is the exception it had to become: it moves whenever
 * a single app takes a dependency, and testing nine chapters for that is how a
 * green change ends up red somewhere else under load.
 *
 * Deploying (`PICK_MODE=deploy`): only an app whose own build inputs changed
 * goes live. Each chapter has its own domain and its own audience, and a push
 * that touches a shared package, a workflow or the lockfile does not redeploy
 * nine sites on its own; the run's summary names the chapters it may affect,
 * and a manual run (`workflow_dispatch`, input `apps`) deploys them when that
 * is wanted. Documentation, tests and escrow01's contracts are not build
 * inputs either: changing them deploys nothing. A version moved in the
 * catalog of `pnpm-workspace.yaml` is the exception: it is part of the build
 * of every chapter that takes that entry (`catalog:` in its own manifest), so
 * those chapters go live as if their manifest had changed.
 *
 * The relay button E2E (`PICK_MODE=relay`): like testing, except that prose
 * provisions nothing. Each run rents a real relay VM on Aleph, so a push that
 * only moves documentation must not start one, while a change to the spec
 * itself — or to anything shared — must. `PICK_REQUIRE_FLAG` narrows the
 * candidates to the chapters that asked for the run in their own
 * `chapter.json`, beside the `lint`, `check` and `readme` gates, because a run
 * somebody pays for is opt-in rather than something a new chapter inherits.
 *
 * After a deploy (`PICK_MODE=after-deploy`): the chapters a Deploy run put
 * live, from `APPS_DEPLOYED`, narrowed by `PICK_REQUIRE_FLAG` — never widened.
 * The remote replication runs against the live domain, so a chapter whose
 * domain was not linked has nothing new to check, and a deploy that linked
 * none starts nothing rather than every chapter that opted in.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The one file outside `apps/` that an app changes by itself. */
const LOCKFILE = 'pnpm-lock.yaml';

/** An app declaring its own dependencies. */
const APP_MANIFEST = /^apps\/[^/]+\/package\.json$/;

/**
 * Changes that cannot break a relay. Separate from `NOT_BUILT` on purpose: that
 * list also excludes `e2e/`, and a change to the provisioning spec is exactly
 * what the relay run exists to check.
 */
const PROSE = [/\.md$/i, /^docs\//, /^apps\/[^/]+\/docs\//];

/** Paths inside an app that never reach its build. */
const NOT_BUILT = [
	/\.md$/i,
	/^apps\/[^/]+\/docs\//,
	/^apps\/[^/]+\/e2e\//,
	/\.spec\.[cm]?js$/,
	/^apps\/[^/]+\/playwright[^/]*\.config\.[cm]?js$/,
	/^apps\/[^/]+\/contracts\//,
	/^apps\/[^/]+\/chapter\.json$/
];

/** Where the versions of the catalog live. */
const WORKSPACE = 'pnpm-workspace.yaml';

/**
 * The default catalog of `pnpm-workspace.yaml`, as name → range.
 *
 * Only the top-level `catalog:` block, one `name: range` per line, which is how
 * this repository writes it; named catalogs (`catalogs:`) are not read. No YAML
 * parser is a dependency of this script, and none is needed for that shape.
 *
 * @param {string} text the file's content, or '' where it did not exist
 * @returns {Record<string, string>}
 */
export function parseCatalog(text) {
	/** @type {Record<string, string>} */
	const entries = {};
	let inside = false;
	for (const line of text.split('\n')) {
		if (/^catalog:\s*(#.*)?$/.test(line)) {
			inside = true;
			continue;
		}
		if (!inside || /^\s*(#.*)?$/.test(line)) continue;
		if (/^\S/.test(line)) break;
		const entry = line.match(/^\s+(['"]?)([^'":\s]+)\1\s*:\s*(['"]?)([^'"#\s]+)\3\s*(#.*)?$/);
		if (entry) entries[entry[2]] = entry[4];
	}
	return entries;
}

/**
 * The names whose range differs between two catalogs: changed, added or gone.
 *
 * @param {Record<string, string>} before
 * @param {Record<string, string>} after
 * @returns {string[]}
 */
export function changedCatalogEntries(before, after) {
	return [...new Set([...Object.keys(before), ...Object.keys(after)])]
		.filter((name) => before[name] !== after[name])
		.sort();
}

/**
 * The apps whose own manifest takes one of `names` from the default catalog.
 *
 * @param {{ names: string[], manifests: Record<string, any> }} input
 *   `manifests`: each app's parsed package.json, by app
 * @returns {string[]}
 */
export function appsUsingCatalog({ names, manifests }) {
	return Object.entries(manifests)
		.filter(([, manifest]) =>
			['dependencies', 'devDependencies'].some((field) =>
				names.some((name) => /^catalog:(default)?$/.test(manifest?.[field]?.[name] ?? ''))
			)
		)
		.map(([app]) => app)
		.sort();
}

/**
 * @param {{ changed: string[], all: string[], mode?: 'test' | 'deploy' | 'relay', catalogApps?: string[] }} input
 *   `catalogApps`: in deploy mode, the apps that take a catalog entry this
 *   change moved (`appsUsingCatalog`); they are built as if their own
 *   manifest had changed, which is what a catalog entry stands in for
 * @returns {{ apps: string[], mayAffect: string[] }} `mayAffect`: in deploy
 *   mode, the apps a change outside their folders could concern
 */
export function pickApps({ changed, all, mode = 'test', catalogApps = [] }) {
	if (changed.length === 0) return { apps: [], mayAffect: [] };
	const outside = changed.filter((f) => !f.startsWith('apps/'));
	const inside = changed.filter((f) => f.startsWith('apps/'));

	if (mode === 'relay') {
		const relevant = changed.filter((f) => !PROSE.some((rule) => rule.test(f)));
		if (relevant.length === 0) return { apps: [], mayAffect: [] };
		// Anything shared reaches the relay path, the lockfile included: the
		// transport is libp2p, and a version of it arrives through `packages/net`.
		if (relevant.some((f) => !f.startsWith('apps/'))) return { apps: all, mayAffect: [] };
		const touched = new Set(relevant.map((f) => f.split('/')[1]));
		return { apps: all.filter((a) => touched.has(a)), mayAffect: [] };
	}

	if (mode !== 'deploy') {
		// The root lockfile moves whenever any app takes a dependency, and it
		// would otherwise pull all nine chapters into a change that touched one.
		// Where an app's own package.json moved with it, the lockfile is that
		// app's business; where none did, something shared moved and everybody
		// is still concerned.
		const lockfileOnly = outside.length > 0 && outside.every((f) => f === LOCKFILE);
		const declaring = inside.filter((f) => APP_MANIFEST.test(f));
		const sharedChange = outside.length > 0 && !(lockfileOnly && declaring.length > 0);
		if (sharedChange) return { apps: all, mayAffect: [] };
		const touched = new Set(inside.map((f) => f.split('/')[1]));
		return { apps: all.filter((a) => touched.has(a)), mayAffect: [] };
	}

	const built = new Set([
		...inside.filter((f) => !NOT_BUILT.some((rule) => rule.test(f))).map((f) => f.split('/')[1]),
		...catalogApps
	]);
	const sharedChanged = outside.some((f) => !/\.md$/i.test(f) && !f.startsWith('docs/'));
	const apps = all.filter((a) => built.has(a));
	return { apps, mayAffect: sharedChanged ? all.filter((a) => !built.has(a)) : [] };
}

/**
 * @param {{ deployed: string[], eligible: string[] }} input
 * @returns {string[]} the eligible chapters among those deployed, in `eligible` order
 */
export function pickAfterDeploy({ deployed, eligible }) {
	return eligible.filter((a) => deployed.includes(a));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const all = readdirSync('apps', { withFileTypes: true })
		.filter((e) => e.isDirectory())
		.map((e) => e.name)
		.sort();
	const mode = ['deploy', 'relay', 'after-deploy'].includes(process.env.PICK_MODE)
		? process.env.PICK_MODE
		: 'test';

	// A chapter opts into a run that costs something. Without a flag asked for,
	// every chapter is a candidate, which is what testing and deploying want.
	const flag = (process.env.PICK_REQUIRE_FLAG ?? '').trim();
	const eligible = flag
		? all.filter(
				(a) => JSON.parse(readFileSync(`apps/${a}/chapter.json`, 'utf8')).ci?.[flag] === true
			)
		: all;

	const { apps, mayAffect } = (() => {
		if (mode === 'after-deploy') {
			const deployed = (process.env.APPS_DEPLOYED ?? '').split(/\s+/).filter(Boolean);
			return { apps: pickAfterDeploy({ deployed, eligible }), mayAffect: [] };
		}

		// An explicitly named chapter wins over the flag: that is how the one
		// variant nobody opted in for gets checked when somebody wants it.
		const asked = (process.env.APPS_INPUT ?? '').trim();
		if (asked) return { apps: asked.split(/\s+/).filter((a) => all.includes(a)), mayAffect: [] };

		const base = process.env.BASE_SHA;
		const head = process.env.HEAD_SHA;
		// No base to compare with: a first push, or a manual run with no list.
		// Tests run everything; a deploy with nothing named deploys everything
		// only when asked to by hand, which is the manual run with empty input.
		if (!base || !head || /^0+$/.test(base)) return { apps: eligible, mayAffect: [] };

		const changed = execFileSync('git', ['diff', '--name-only', `${base}...${head}`], {
			encoding: 'utf8'
		})
			.split('\n')
			.filter(Boolean);

		// A catalog entry is a version every chapter that names it takes: moving
		// one is a change to those chapters' build, though none of their files
		// moved. Without this, a version raised in the catalog went live nowhere.
		/** @type {string[]} */
		let catalogApps = [];
		if (mode === 'deploy' && changed.includes(WORKSPACE)) {
			/** @param {string} rev @param {string} path */
			const at = (rev, path) => {
				try {
					return execFileSync('git', ['show', `${rev}:${path}`], {
						encoding: 'utf8',
						stdio: ['ignore', 'pipe', 'ignore']
					});
				} catch {
					return '';
				}
			};
			const mergeBase = execFileSync('git', ['merge-base', base, head], {
				encoding: 'utf8'
			}).trim();
			const names = changedCatalogEntries(
				parseCatalog(at(mergeBase, WORKSPACE)),
				parseCatalog(at(head, WORKSPACE))
			);
			const manifests = Object.fromEntries(
				eligible.map((a) => [a, JSON.parse(at(head, `apps/${a}/package.json`) || '{}')])
			);
			catalogApps = appsUsingCatalog({ names, manifests });
			if (names.length > 0) {
				console.log(
					`catalog entries moved: ${names.join(', ')}; taken by ${catalogApps.join(', ') || '(none)'}`
				);
			}
		}
		return pickApps({ changed, all: eligible, mode, catalogApps });
	})();

	console.log(`apps (${mode}): ${apps.join(', ') || '(keine)'}`);
	appendFileSync(process.env.GITHUB_OUTPUT, `apps=${JSON.stringify(apps)}\n`);
	if (mayAffect.length > 0 && process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			[
				'### Not deployed automatically',
				'',
				'This push changed shared code outside the chapters, which may concern:',
				'',
				`\`${mayAffect.join(' ')}\``,
				'',
				'Deploy them by hand when that is wanted:',
				'',
				'```',
				`gh workflow run deploy.yml -R Le-Space/simple-todo -f apps="${mayAffect.join(' ')}"`,
				'```',
				''
			].join('\n')
		);
	}
}
