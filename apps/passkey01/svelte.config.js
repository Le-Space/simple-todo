import adapter from '@sveltejs/adapter-static';
import { fileURLToPath } from 'node:url';
import { buildName } from '@simple-todo/todo/node/chapter-commit.js';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter: adapter(),
		// favicons, manifest and robots.txt are the same bytes in every chapter
		files: { assets: '../../packages/brand/static' },
		// The chapter's last commit, not the build clock SvelteKit takes by
		// itself: a commit built again gives the same bytes.
		version: { name: buildName(fileURLToPath(new URL('.', import.meta.url))) }
	}
};

export default config;
