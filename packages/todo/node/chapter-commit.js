/**
 * The commit a chapter's build is stamped with — at build time, in the
 * chapter's vite.config.js, never in the browser.
 *
 * The commit, not the clock: a build of the same commit has to produce the same
 * bytes, or every rebuild publishes a new IPFS CID for an unchanged page. And
 * the *chapter's* last commit rather than HEAD, by the rule deploy's app picker
 * uses (`.github/pick-apps.mjs`): the chapter's own folder, or anything outside
 * `apps/`. A commit to another chapter changes nothing here, so deploying every
 * chapter must not restamp this one.
 *
 * On a shallow clone the one commit there is counts as touching everything, so
 * a depth-1 checkout stamps HEAD; the deploy job fetches the full history.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * @param {string} chapterDir the chapter's folder, `apps/<chapter>`
 * @returns {{ commit: string, date: string, chapter: string }} the full sha and
 *   the commit's ISO date — or two empty strings without git, which leaves the
 *   stamp out rather than dating it by the clock — and the chapter's folder
 *   name, which needs no git
 */
export function chapterCommit(chapterDir) {
	const chapter = basename(chapterDir);
	/** @param {string[]} args @param {string} cwd */
	const git = (args, cwd) =>
		execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

	try {
		const root = git(['rev-parse', '--show-toplevel'], chapterDir);
		const others = readdirSync(join(root, 'apps'), { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && entry.name !== chapter)
			.map((entry) => `:(exclude)apps/${entry.name}`);
		const [commit = '', date = ''] = git(
			['log', '-1', '--format=%H%n%cI', '--', '.', ...others],
			root
		).split('\n');
		return commit && date ? { commit, date, chapter } : { commit: '', date: '', chapter };
	} catch {
		// A tarball, or a checkout without git.
		return { commit: '', date: '', chapter };
	}
}

/**
 * The name SvelteKit gives a chapter's build: `kit.version.name`, in the
 * chapter's svelte.config.js.
 *
 * Left alone, SvelteKit names a build after the clock. The name is written to
 * `_app/version.json` and into the page, it is compiled into the client, and a
 * service worker calls its cache after it (`version` from `$service-worker`).
 * So two builds of one commit differed in each of those, and in the name of
 * every hashed file that carries the name or imports one that does: the stamp
 * above kept the clock out of the bundle, and each rebuild was another IPFS
 * CID all the same.
 *
 * The chapter's last commit names the build instead, the one its footer
 * shows. An unchanged chapter built again is then the same bytes: the same
 * CID, a worker the browser has already, and the cache it filled. The
 * chapter's next commit is a new name, and a new cache with it.
 *
 * The name says which commit, not which bytes. Built with other `VITE_*`
 * values (a deploy bakes in the relay addresses it resolves that day), or from
 * a tree with uncommitted changes, one commit gives other bytes under one
 * name. The worker of such a build lists other file names, so the browser
 * installs it, and it stores its files beside the earlier ones, in the cache
 * of that name.
 *
 * Without git there is no commit, and the clock names the build as before: one
 * name for every such build would be a cache that no build ever replaces.
 *
 * @param {string} chapterDir the chapter's folder, `apps/<chapter>`
 * @returns {string}
 */
export function buildName(chapterDir) {
	return chapterCommit(chapterDir).commit || Date.now().toString();
}
