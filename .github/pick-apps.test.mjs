import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	appsUsingCatalog,
	changedCatalogEntries,
	parseCatalog,
	pickAfterDeploy,
	pickApps
} from './pick-apps.mjs';

const all = ['acl01', 'escrow01', 'main', 'qr01'];

test('testing: a shared change concerns every app', () => {
	assert.deepEqual(pickApps({ changed: ['packages/ui/src/AppFooter.svelte'], all }).apps, all);
});

test('testing: an app change concerns that app, tests and docs included', () => {
	assert.deepEqual(pickApps({ changed: ['apps/qr01/e2e/footer.spec.js'], all }).apps, ['qr01']);
});

test('testing: a dependency one app takes concerns that app', () => {
	// Adding a font to one chapter moves the root lockfile. Testing all nine for
	// that is how an unrelated two-browser spec turns a green change red.
	const picked = pickApps({
		changed: ['apps/escrow01/package.json', 'apps/escrow01/src/lib/x.js', 'pnpm-lock.yaml'],
		all
	});
	assert.deepEqual(picked.apps, ['escrow01']);
});

test('testing: a lockfile nobody declared for is still everybody’s business', () => {
	// A shared package moved, or somebody ran an update at the root.
	assert.deepEqual(pickApps({ changed: ['pnpm-lock.yaml'], all }).apps, all);
});

test('testing: the lockfile beside a shared change still concerns every app', () => {
	const picked = pickApps({
		changed: ['apps/qr01/package.json', 'packages/ui/src/AppFooter.svelte', 'pnpm-lock.yaml'],
		all
	});
	assert.deepEqual(picked.apps, all);
});

test('deploying: only the chapter whose build inputs changed', () => {
	const picked = pickApps({
		changed: ['apps/escrow01/src/routes/+page.svelte', 'apps/qr01/README.md'],
		all,
		mode: 'deploy'
	});
	assert.deepEqual(picked, { apps: ['escrow01'], mayAffect: [] });
});

test('deploying: a shared change deploys nothing, and says what it may concern', () => {
	const picked = pickApps({
		changed: ['packages/ui/src/AppFooter.svelte', 'apps/escrow01/src/lib/x.js'],
		all,
		mode: 'deploy'
	});
	assert.deepEqual(picked, { apps: ['escrow01'], mayAffect: ['acl01', 'main', 'qr01'] });
});

test('deploying: docs, tests, contracts and chapter.json are not build inputs', () => {
	const picked = pickApps({
		changed: [
			'apps/escrow01/docs/demo.de.md',
			'apps/escrow01/e2e/sections.spec.js',
			'apps/escrow01/contracts/src/Escrow.sol',
			'apps/escrow01/src/lib/moment.spec.js',
			'apps/escrow01/chapter.json',
			'README.md'
		],
		all,
		mode: 'deploy'
	});
	assert.deepEqual(picked, { apps: [], mayAffect: [] });
});

test('deploying: a workflow change alone deploys nothing', () => {
	const picked = pickApps({ changed: ['.github/workflows/deploy.yml'], all, mode: 'deploy' });
	assert.deepEqual(picked, { apps: [], mayAffect: all });
});

// The relay runs rent a VM, so the question is not "could this concern the
// chapter" but "could this break a relay". `all` here is already the list of
// chapters that opted in, which is what the workflow passes.
test('relay: prose rents nothing', () => {
	const picked = pickApps({
		changed: ['README.md', 'docs/FROZEN.md', 'apps/main/README.md', 'apps/main/docs/demo.md'],
		all: ['main'],
		mode: 'relay'
	});
	assert.deepEqual(picked, { apps: [], mayAffect: [] });
});

test('relay: the provisioning spec itself is the point of the run', () => {
	// `deploy` mode calls everything under e2e/ a non-input. Here it is the input.
	const picked = pickApps({
		changed: ['apps/main/e2e/relay-button-provisioning.spec.js'],
		all: ['main'],
		mode: 'relay'
	});
	assert.deepEqual(picked.apps, ['main']);
});

test('relay: a shared change reaches the relay path', () => {
	for (const file of ['packages/net/src/libp2p-config.js', 'pnpm-lock.yaml']) {
		assert.deepEqual(
			pickApps({ changed: [file], all: ['main'], mode: 'relay' }).apps,
			['main'],
			file
		);
	}
});

test('relay: another chapter’s change rents nothing', () => {
	const picked = pickApps({
		changed: ['apps/qr01/src/lib/x.js'],
		all: ['main'],
		mode: 'relay'
	});
	assert.deepEqual(picked.apps, []);
});

test('relay: prose beside real code still runs', () => {
	const picked = pickApps({
		changed: ['apps/main/README.md', 'apps/main/src/lib/p2p.js'],
		all: ['main'],
		mode: 'relay'
	});
	assert.deepEqual(picked.apps, ['main']);
});

test('after a deploy: only the chapters it put live that opted in', () => {
	const eligible = ['collab01', 'escrow01', 'main'];
	assert.deepEqual(pickAfterDeploy({ deployed: ['escrow01', 'qr01'], eligible }), ['escrow01']);
});

test('after a deploy that linked no domain: nothing, not every chapter that opted in', () => {
	// The remote replication rents a VM per chapter; an empty list must not
	// fall back to "all of them" the way a manual run with no input does.
	assert.deepEqual(pickAfterDeploy({ deployed: [], eligible: ['collab01', 'main'] }), []);
});

const WORKSPACE = `packages:
  - apps/*
  - packages/*

# One version of the P2P stack.
catalog:
  helia: ^7.1.0
  '@helia/bitswap': ^4.0.6 # escrow01 needs more

  "@libp2p/webrtc": ^6.0.27
other:
  not: inside
`;

test('catalog: the default block, quoted or not, comments and blank lines skipped', () => {
	assert.deepEqual(parseCatalog(WORKSPACE), {
		helia: '^7.1.0',
		'@helia/bitswap': '^4.0.6',
		'@libp2p/webrtc': '^6.0.27'
	});
	assert.deepEqual(parseCatalog('packages:\n  - apps/*\n'), {});
	assert.deepEqual(parseCatalog(''), {});
});

test('catalog: an entry raised, added or dropped has moved; one left alone has not', () => {
	const before = parseCatalog(WORKSPACE);
	const after = { ...before, '@helia/bitswap': '^4.0.20', libp2p: '^3.3.6' };
	delete after['@libp2p/webrtc'];
	assert.deepEqual(changedCatalogEntries(before, after), [
		'@helia/bitswap',
		'@libp2p/webrtc',
		'libp2p'
	]);
	assert.deepEqual(changedCatalogEntries(before, before), []);
});

test('catalog: the apps that take a moved entry from the catalog, not those with their own range', () => {
	const manifests = {
		main: { dependencies: { '@helia/bitswap': 'catalog:' } },
		escrow01: { dependencies: { '@helia/bitswap': '^4.0.20' } },
		qr01: { devDependencies: { '@helia/bitswap': 'catalog:default' } },
		acl01: { dependencies: { helia: 'catalog:' } }
	};
	assert.deepEqual(appsUsingCatalog({ names: ['@helia/bitswap'], manifests }), ['main', 'qr01']);
	assert.deepEqual(appsUsingCatalog({ names: [], manifests }), []);
});

test('deploying: a catalog entry that moved deploys the chapters that take it', () => {
	// Only pnpm-workspace.yaml and the lockfile change, yet the version every
	// chapter that names `catalog:` builds with is a different one.
	const picked = pickApps({
		changed: ['pnpm-workspace.yaml', 'pnpm-lock.yaml'],
		all,
		mode: 'deploy',
		catalogApps: ['main', 'qr01']
	});
	assert.deepEqual(picked.apps, ['main', 'qr01']);
	assert.deepEqual(picked.mayAffect, ['acl01', 'escrow01']);
});

test('testing and relay: a catalog change is still everybody’s', () => {
	const changed = ['pnpm-workspace.yaml', 'pnpm-lock.yaml'];
	assert.deepEqual(pickApps({ changed, all, catalogApps: ['main'] }).apps, all);
	assert.deepEqual(pickApps({ changed, all, mode: 'relay', catalogApps: ['main'] }).apps, all);
});
