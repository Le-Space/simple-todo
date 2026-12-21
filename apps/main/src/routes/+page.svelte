<script>
	import { forget, recall, remember } from '@simple-todo/todo/browser-memory.js';
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { getRelayBootstrapAddrs } from '@simple-todo/net/relay-bootstrap-addrs.js';
	import { peerIdStore, initializationStore } from '$lib/p2p-stores.js';
	import {
		getRelayNetworkEnabled,
		isRelayNetworkMode,
		setRelayNetworkEnabled
	} from '$lib/network-mode.js';
	import {
		getPersistentStorageEnabled,
		setPersistentStorageEnabled,
		wipePersistentStorage
	} from '@simple-todo/todo/storage-mode.js';
	import { honourStorageChoice } from '@simple-todo/todo/browser-memory.js';

	// This chapter offers the choice, so what the app writes follows it. Said
	// once, at module scope, because the first `recall()` happens in `onMount`
	// before anything renders.
	honourStorageChoice();
	import { formatVersions } from '$lib/build-info.js';
	import { todosStore, addTodo, deleteTodo, toggleTodoComplete } from '$lib/db-actions.js';
	import ConsentModal from '@simple-todo/ui/ConsentModal.svelte';
	import StorageModeSelector from '@simple-todo/ui/StorageModeSelector.svelte';
	import { clauses as consentClauses, summary as consentSummary } from '$lib/consent-clauses.js';
	import { formatBuildDate } from '@simple-todo/todo/build-info.js';
	import SocialIcons from '@simple-todo/ui/SocialIcons.svelte';
	import { _, json } from '$lib/i18n/index.js';
	import LanguageSwitcher from '@simple-todo/ui/LanguageSwitcher.svelte';
	import ThemeToggle from '$lib/ThemeToggle.svelte';
	import LocalFirstLink from '@simple-todo/ui/LocalFirstLink.svelte';
	import AppFooter from '@simple-todo/ui/AppFooter.svelte';
	import PageQr from '@simple-todo/ui/PageQr.svelte';
	import ToastNotification from '@simple-todo/ui/ToastNotification.svelte';
	import P2PStatusNav from '$lib/P2PStatusNav.svelte';
	import ErrorAlert from '$lib/ErrorAlert.svelte';
	import AddTodoForm from '$lib/AddTodoForm.svelte';
	import TodoList from '$lib/TodoList.svelte';
	import QrConnect from '$lib/QrConnect.svelte';
	import ConnectedPeers from '$lib/ConnectedPeers.svelte';
	import PeerIdCard from '$lib/PeerIdCard.svelte';
	import OwnMultiaddrs from '$lib/OwnMultiaddrs.svelte';
	import ManualConnectForm from '$lib/ManualConnectForm.svelte';
	import { libp2pStore } from '$lib/p2p-stores.js';
	import SponsorRelayFab from '@le-space/ui/svelte';

	/** @typedef {'default' | 'success' | 'error' | 'warning'} ToastType */
	/** @typedef {{ detail: { text: string } }} AddTodoEvent */
	/** @typedef {{ detail: { key: string } }} TodoActionEvent */

	const CONSENT_KEY = `consentAccepted@${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'}`;

	/** @type {string | null} */
	let toastMessage = null;
	/** @type {ToastType} */
	let toastType = 'default';
	/** @type {string | null} */
	let error = null;
	/** @type {string | null} */
	let myPeerId = null;

	// Modal state
	let showModal = true;

	// Seeded from storage so the box reflects this browser's existing choice
	// rather than resetting to the default on every visit.
	let relayNetworkEnabled = getRelayNetworkEnabled();
	// Same reason as above: seeded from storage so the switch reflects this
	// browser's existing choice rather than resetting to the default on every visit.
	// The shared selector writes the choice the moment it is made, so what the
	// browser had when the dialog opened is noted here — turning persistence off
	// has to wipe what being on wrote, and the comparison needs the old value.
	/** @type {'memory' | 'indexeddb'} As `StorageModeSelector` declares it. */
	let storageMode = getPersistentStorageEnabled() ? 'indexeddb' : 'memory';
	let persistentAtOpen = getPersistentStorageEnabled();
	$: persistentStorageEnabled = storageMode === 'indexeddb';
	$: if (showModal) persistentAtOpen = getPersistentStorageEnabled();
	// The build, for the dialog's technical view: this chapter stamps its stack
	// versions itself (build-info.js).
	const consentVersion = `${formatVersions()} [${formatBuildDate(
		typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : ''
	)}]`;

	const handleModalClose = async () => {
		showModal = false;
		// The dialog opens again over a running app (the "?" in the header), and a
		// kept decision now starts the app without it. A start from there stops
		// the node first: it holds the databases a switch to memory has to delete,
		// and the relay and storage choices are read while a node is built.
		if (get(initializationStore).isInitialized) {
			const { stopP2P } = await import('$lib/p2p.js');
			await stopP2P();
		}
		// Written before initializeP2P: createLibp2pConfig reads the choice while
		// building the node, so persisting it afterwards would start the wrong one.
		setRelayNetworkEnabled(relayNetworkEnabled);
		// Also before initializeP2P: this one decides which stores Helia and OrbitDB
		// are built with, and those cannot be swapped after the node exists.
		// Turning it off has to delete what being on wrote, or the label is a lie
		// for anyone who used the switch in that order. Before persisting the new
		// value, so a wipe that fails leaves the old choice intact rather than
		// claiming a clean slate it did not achieve.
		if (!persistentStorageEnabled && persistentAtOpen) {
			const { deleted } = await wipePersistentStorage();
			console.info('Cleared persistent storage on switching to in-memory:', deleted);
			try {
				// The author id belongs to the same promise; a stale one would outlive
				// the data it signed.
				forget('simpleTodo.orbitdbIdentityId');
			} catch {
				// ignore storage errors
			}
		}
		setPersistentStorageEnabled(persistentStorageEnabled);
		try {
			await startP2P();
			// The press was the consent. Kept with everything else: "in memory
			// only" writes nothing (honourStorageChoice), so there the dialog asks
			// again after a reload, and kept, it does not. The "?" in the header
			// brings it back either way.
			try {
				remember(CONSENT_KEY, 'true');
			} catch {
				// ignore storage errors
			}
		} catch (err) {
			error = `Failed to initialize P2P: ${err instanceof Error ? err.message : String(err)}`;
			console.error('P2P initialization failed:', err);
		}
	};

	// Loaded on demand, not at page load. `p2p.js` pulls libp2p, Helia, OrbitDB
	// and gossipsub — 1.6 MB — and none of it is needed to show the consent
	// dialog, which is the only thing on screen until the user agrees. Keeping
	// it in the eager bundle meant the page stayed blank until all of it had
	// arrived: measured at 2562 KB before the dialog could render.
	async function startP2P() {
		const { initializeP2P } = await import('$lib/p2p.js');
		await initializeP2P();
		void recoverRelayIfBakedOnesAreGone();
	}

	// The baked relay was alive when this build was made. It may not be now.
	//
	// `resolve-aleph-bootstrap.mjs` discovers and *probes* the relays at deploy
	// time, so what ships is verified — but a relay VM lives about a day, and a
	// snapshot cannot survive that. On 2026-08-22 the deployed app spent two
	// minutes on `ERR_CONNECTION_CLOSED` with no dialable address, while two
	// healthy relays were registered on the Aleph channel the whole time.
	//
	// So: baked first, and only when none of them answer, ask the directory.
	// "None of them answer" is decided by the dials themselves: the directory is
	// asked as soon as every baked relay has failed, or after the grace period
	// if a dial hangs. A normal start connects to a baked relay, and then no
	// directory is asked at all.
	const RELAY_RECOVERY_GRACE_MS = 20_000;
	async function recoverRelayIfBakedOnesAreGone() {
		// With the relay network off, this browser reaches only the peers it
		// invites itself, and nothing else is contacted: no directory, no relay.
		if (!isRelayNetworkMode()) return;
		try {
			const [{ recoverRelayConnection, settleBakedRelays }, { probeRelayAddresses }, p2p] =
				await Promise.all([
					import('$lib/relay-fallback.js'),
					import('@simple-todo/net/relay-probe.js'),
					import('$lib/p2p.js')
				]);
			const baked = await settleBakedRelays({
				addresses: getRelayBootstrapAddrs(),
				dial: (address) => p2p.dialBakedRelay(address),
				graceMs: RELAY_RECOVERY_GRACE_MS
			});
			if (baked !== 'connected') {
				console.info(`[relay-fallback] Baked relays: ${baked}.`);
			}
			await recoverRelayConnection({
				// "Do we have any relay at all", not "a public one". The e2e suite
				// runs its relay on 127.0.0.1, and treating that as absent made this
				// fall back mid-test — reaching for the real Aleph directory and
				// dialling a public relay while a local one was working fine.
				// Comparing against the baked peer ids says exactly what is meant.
				isConnected: () => {
					const node = get(libp2pStore);
					const baked = new Set(
						getRelayBootstrapAddrs()
							.map((address) => address.match(/\/p2p\/([^/]+)$/)?.[1])
							.filter(Boolean)
					);
					return (node?.getConnections?.() ?? []).some((/** @type {any} */ connection) =>
						baked.has(String(connection?.remotePeer ?? ''))
					);
				},
				discover: async () => {
					// Imported here, not above: a start that never needs the fallback
					// must not load the Aleph client at all.
					const { discoverScopedBootstrapMultiaddrs } = await import(
						'@simple-todo/net/aleph-bootstrap-discovery.js'
					);
					return discoverScopedBootstrapMultiaddrs();
				},
				probe: (candidates) => probeRelayAddresses(candidates, { ping: p2p.pingMultiaddr }),
				connect: (address) => p2p.connectToMultiaddr(address),
				log: (message, detail) => console.info(`[relay-fallback] ${message}`, detail ?? '')
			});
		} catch (err) {
			console.warn('[relay-fallback] could not run:', err);
		}
	}

	onMount(async () => {
		try {
			if (recall(CONSENT_KEY) === 'true') {
				showModal = false;
				await startP2P();
			}
		} catch {
			// ignore storage errors
		}
	});

	/**
	 * @param {string} message
	 * @param {ToastType} [type='default']
	 */
	function showToast(message, type = 'default') {
		toastMessage = message;
		toastType = type;
		setTimeout(() => {
			toastMessage = null;
		}, 3000);
	}

	/**
	 * @param {AddTodoEvent} event
	 */
	const handleAddTodo = async (event) => {
		const success = await addTodo(event.detail.text);
		if (success) {
			showToast($_('toast.added'), 'success');
		} else {
			showToast($_('toast.addFailed'), 'error');
		}
	};

	/**
	 * @param {TodoActionEvent} event
	 */
	const handleDelete = async (event) => {
		const success = await deleteTodo(event.detail.key);
		if (success) {
			showToast($_('toast.deleted'), 'success');
		} else {
			showToast($_('toast.deleteFailed'), 'error');
		}
	};

	/**
	 * @param {TodoActionEvent} event
	 */
	const handleToggleComplete = async (event) => {
		const success = await toggleTodoComplete(event.detail.key);
		if (success) {
			showToast($_('toast.updated'), 'success');
		} else {
			showToast($_('toast.updateFailed'), 'error');
		}
	};

	/**
	 * @param {{ detail: { status: 'stable' | 'dropped', detail: string, remotePeer: string | null, remoteAddr: string } }} event
	 */
	const handleManualConnect = (event) => {
		const peerTarget = event.detail.remotePeer || event.detail.remoteAddr;

		if (event.detail.status === 'stable') {
			showToast($_('toast.connected', { values: { peer: peerTarget } }), 'success');
			return;
		}

		showToast($_('toast.dropped', { values: { peer: peerTarget } }), 'warning');
	};

	// Subscribe to the peerIdStore
	$: myPeerId = $peerIdStore;

	let connectedPeersRef;
</script>

<ToastNotification message={toastMessage} type={toastType} />

<svelte:head>
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<meta name="description" content={$_('app.description')} />
</svelte:head>

<!--
	The short form (`summary`): what this chapter is for, three sentences about
	the data, and one button whose press is the consent. Where the todos are
	kept, the relay switch and the network check are the dialog's second screen
	("Notices and settings"), with the full statement.
-->
{#if showModal}
	<ConsentModal
		bind:show={showModal}
		choices={{ relay: relayNetworkEnabled, persistent: persistentStorageEnabled }}
		clauses={consentClauses}
		summary={consentSummary}
		elementStrings={$json('consent.element')}
		networkCheck="deferred"
		version={consentVersion}
		on:proceed={handleModalClose}
	>
		<svelte:fragment slot="header"><LanguageSwitcher /></svelte:fragment>
		<svelte:fragment slot="before-confirmation">
			<p class="text-base leading-relaxed text-text" data-testid="consent-promise">
				{$_('consent.promise')}
			</p>
		</svelte:fragment>
		<svelte:fragment slot="advanced">
			<!--
				The storage choice, first among the decisions: it is the only one here
				that changes what the app does rather than what has been read, and it
				has to be made before Helia and OrbitDB are built.
			-->
			<StorageModeSelector bind:mode={storageMode} />
			<!--
				The relay switch stays this chapter's own: its value decides how the
				libp2p node is built and is read before the node starts. A choice, not
				an acknowledgement — unticking it is a valid way to continue.
			-->
			<label
				class="flex cursor-pointer items-start gap-2 rounded-lg border border-border p-3 text-sm"
			>
				<input
					type="checkbox"
					bind:checked={relayNetworkEnabled}
					data-testid="consent-relay-network"
					class="mt-1"
				/>
				<span>
					<span class="text-text">{$_('consent.relayLabel')}</span>
					<span class="mt-0.5 block text-xs text-faint">{$_('consent.relayHint')}</span>
				</span>
			</label>
		</svelte:fragment>
	</ConsentModal>
{/if}

<main class="container mx-auto max-w-4xl p-6">
	<!-- Header with title and social icons -->
	<header class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
		<div class="flex flex-1 items-center gap-3">
			<LocalFirstLink size={52} />
			<div>
				<h1 class="text-2xl font-bold text-heading sm:text-3xl">{$_('app.title')}</h1>
				<p class="mt-1 text-sm text-faint">
					{$_('app.tagline')} · {formatVersions({
						appName: 'Simple-Todo'
					})} · {typeof __APP_BRANCH__ !== 'undefined' ? __APP_BRANCH__ : 'local'}
				</p>
			</div>
		</div>
		<div class="flex min-w-0 flex-wrap items-center justify-end gap-2 self-start sm:self-auto">
			<!--
				The way back. "Don't show this again" is only safe to offer if
				something puts it back - a dialog dismissed for good and never
				recallable is a one-way door, and this one carries the storage
				choice and the relay switch, which somebody may well want to change
				later. `qr01` has had this; nothing else did.
			-->
			<button
				type="button"
				on:click={() => (showModal = true)}
				data-testid="intro-reopen"
				title={$_('common.reopenIntro')}
				aria-label={$_('common.reopenIntro')}
				class="rounded-md border border-border px-2 py-1 text-xs text-faint hover:text-text"
			>
				?
			</button>
			<LanguageSwitcher />
			<ThemeToggle />
			<PageQr />
			<SocialIcons size="w-5 h-5" className="" />
		</div>
	</header>

	<P2PStatusNav initialization={$initializationStore} libp2p={$libp2pStore} peerId={myPeerId}>
		<!--
			Both ways of meeting a peer now live next to the Connect button that
			opens a relay by hand, instead of floating over the app: this column is
			where someone already goes to ask "how do I reach anybody", and a
			launcher pinned to the viewport corner answered that question somewhere
			the question was never asked.
		-->
		<div class="space-y-3">
			<ManualConnectForm
				compact
				disabled={!$initializationStore.isInitialized}
				on:connected={handleManualConnect}
			/>
			<div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
				<SponsorRelayFab
					manifestUrl="./rootfs-manifest.json"
					showInstances={true}
					launcherMode="inline"
				/>
				<QrConnect />
			</div>
		</div>
		<ConnectedPeers compact bind:this={connectedPeersRef} libp2p={$libp2pStore} />
		<div class="space-y-3">
			<PeerIdCard compact peerId={myPeerId} />
			<OwnMultiaddrs libp2p={$libp2pStore} />
		</div>
	</P2PStatusNav>

	{#if error || $initializationStore.error}
		<ErrorAlert error={error || $initializationStore.error} dismissible={true} />
	{/if}

	<!-- Add TODO Form -->
	<AddTodoForm on:add={handleAddTodo} disabled={!$initializationStore.isInitialized} />

	<!-- TODO List -->
	<TodoList todos={$todosStore} on:delete={handleDelete} on:toggleComplete={handleToggleComplete} />

	<AppFooter />
</main>
