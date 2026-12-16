<script>
	import { recall, remember } from '@simple-todo/todo/browser-memory.js';
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { createListLink } from '@simple-todo/todo/list-link.js';
	import { t } from '@simple-todo/ui/i18n.js';
	import { peerIdStore, initializationStore } from '$lib/p2p-stores.js';
	import {
		todosStore,
		todoDBAddressStore,
		addTodo,
		deleteTodo,
		toggleTodoComplete
	} from '$lib/db-actions.js';
	import { formatVersions } from '@simple-todo/todo/build-info.js';
	import ConsentModal from '@simple-todo/ui/ConsentModal.svelte';
	import LanguageSwitcher from '@simple-todo/ui/LanguageSwitcher.svelte';
	// The start dialog's two languages; importing it registers them with the
	// shared components. The app behind the dialog stays English.
	import { _ } from '$lib/i18n/index.js';
	import { clauses as consentClauses, summary as consentSummary } from '$lib/consent-clauses.js';
	import SocialIcons from '@simple-todo/ui/SocialIcons.svelte';
	import ThemeToggle from '@simple-todo/ui/ThemeToggle.svelte';
	import LocalFirstLink from '@simple-todo/ui/LocalFirstLink.svelte';
	import AppFooter from '@simple-todo/ui/AppFooter.svelte';
	import PageQr from '@simple-todo/ui/PageQr.svelte';
	import ToastNotification from '@simple-todo/ui/ToastNotification.svelte';
	import P2PStatusNav from '$lib/P2PStatusNav.svelte';
	import ErrorAlert from '@simple-todo/ui/ErrorAlert.svelte';
	import AddTodoForm from '$lib/AddTodoForm.svelte';
	import TodoList from '$lib/TodoList.svelte';
	import ConnectedPeers from '@simple-todo/ui/ConnectedPeers.svelte';
	import PeerIdCard from '@simple-todo/ui/PeerIdCard.svelte';
	import OwnMultiaddrs from '@simple-todo/ui/OwnMultiaddrs.svelte';
	import StorageModeSelector from '@simple-todo/ui/StorageModeSelector.svelte';
	import { RELAY_FAB_POSITION_KEY } from '@simple-todo/ui/relay-fab.js';
	import { getPersistentStorageEnabled } from '@simple-todo/todo/storage-mode.js';
	import { honourStorageChoice } from '@simple-todo/todo/browser-memory.js';

	// This chapter offers the choice, so what the app writes follows it. Said
	// once, at module scope, because the first `recall()` happens in `onMount`
	// before anything renders.
	honourStorageChoice();
	import SharedListSelector from '$lib/SharedListSelector.svelte';
	import SharedListDetails from '$lib/SharedListDetails.svelte';
	import {
		SPANISH_MNEMONIC_STORAGE_KEY,
		generateSpanishMnemonic,
		isValidSpanishMnemonic,
		normalizeSpanishMnemonic
	} from '@simple-todo/todo/spanish-mnemonic.js';
	import ManualConnectForm from '$lib/ManualConnectForm.svelte';
	import { libp2pStore } from '$lib/p2p-stores.js';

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
	let selectedMnemonic = '';

	// Read before the dialog renders and written by the selector itself, because
	// the choice has to be settled before Helia and OrbitDB are built -- changing
	// it afterwards would mean tearing the node down.
	/** @type {'memory' | 'indexeddb'} As `StorageModeSelector` declares it. */
	let storageMode = getPersistentStorageEnabled() ? 'indexeddb' : 'memory';
	let activeMnemonic = '';

	// The open list travels in the URL fragment as `#list=` and its three words,
	// so a link, or the page QR, opens the same list on another device. Words
	// from a link go through the dialog like typed ones: the reader sees which
	// list it is before joining it.
	const listLink = createListLink({
		openWords: (words) => {
			selectedMnemonic = words;
			showModal = true;
		}
	});
	onMount(() => listLink.listen());

	$: if ($initializationStore.isInitialized && activeMnemonic) {
		listLink.show({ words: activeMnemonic });
	}
	$: mnemonicValid = isValidSpanishMnemonic(selectedMnemonic);

	// Modal state
	let showModal = true;

	const handleModalClose = async () => {
		const canonicalMnemonic = normalizeSpanishMnemonic(selectedMnemonic);
		selectedMnemonic = canonicalMnemonic;
		try {
			remember(SPANISH_MNEMONIC_STORAGE_KEY, canonicalMnemonic);
		} catch {
			// ignore storage errors
		}
		try {
			if ($initializationStore.isInitialized) {
				await restartP2PLazy({ todoDbName: canonicalMnemonic });
			} else {
				await startP2P({ todoDbName: canonicalMnemonic });
			}
			activeMnemonic = canonicalMnemonic;
			void listLink.openLinked();
			// The press was the consent. Kept with everything else: "in memory
			// only" writes nothing (honourStorageChoice), so there the dialog asks
			// again after a reload, and kept, it does not.
			try {
				remember(CONSENT_KEY, 'true');
			} catch {
				// ignore storage errors
			}
		} catch (err) {
			showModal = true;
			error = `Failed to initialize P2P: ${err instanceof Error ? err.message : String(err)}`;
			console.error('P2P initialization failed:', err);
		}
	};

	// Loaded on demand, not at page load. `p2p.js` pulls libp2p, Helia, OrbitDB
	// and gossipsub, and none of it is needed to render the consent dialog —
	// the only thing on screen until the user agrees.
	async function startP2P(/** @type {any} */ options) {
		void loadSponsorFab();
		const { initializeP2P } = await import('$lib/p2p.js');
		await initializeP2P(options);
	}

	async function restartP2PLazy(/** @type {any} */ options) {
		const { restartP2P } = await import('$lib/p2p.js');
		await restartP2P(options);
	}

	// The largest single thing this app ships, and the whole Aleph deployment
	// machinery rides with it. It lives inside the network panel behind the
	// consent dialog, so a static import made every visitor download a relay
	// deployer before they could read the dialog.
	/** @type {any} */
	let SponsorRelayFab = null;
	async function loadSponsorFab() {
		if (SponsorRelayFab) return;
		SponsorRelayFab = (await import('@le-space/ui/svelte')).default;
	}

	onMount(async () => {
		try {
			selectedMnemonic = listLink.initial.words ?? loadOrGenerateMnemonic();
			if (listLink.initial.rejected.length > 0) {
				showToast(
					get(t)(
						'ui.listLink.rejected',
						'The link names a list this page cannot open, so it starts with its own.'
					),
					'warning'
				);
			}
			if (recall(CONSENT_KEY) === 'true') {
				showModal = false;
				activeMnemonic = normalizeSpanishMnemonic(selectedMnemonic);
				await startP2P({ todoDbName: activeMnemonic });
				void listLink.openLinked();
			}
		} catch {
			// ignore storage errors
		}
	});

	function loadOrGenerateMnemonic() {
		try {
			const saved = recall(SPANISH_MNEMONIC_STORAGE_KEY);
			if (saved && isValidSpanishMnemonic(saved)) return normalizeSpanishMnemonic(saved);
		} catch {
			// Continue with an in-memory mnemonic when browser storage is unavailable.
		}
		const generated = generateSpanishMnemonic();
		try {
			remember(SPANISH_MNEMONIC_STORAGE_KEY, generated);
		} catch {
			// The generated value remains usable for this session.
		}
		return generated;
	}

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
			showToast('✅ Todo added successfully!', 'success');
		} else {
			showToast('❌ Failed to add todo', 'error');
		}
	};

	/**
	 * @param {TodoActionEvent} event
	 */
	const handleDelete = async (event) => {
		const success = await deleteTodo(event.detail.key);
		if (success) {
			showToast('🗑️ Todo deleted successfully!', 'success');
		} else {
			showToast('❌ Failed to delete todo', 'error');
		}
	};

	/**
	 * @param {TodoActionEvent} event
	 */
	const handleToggleComplete = async (event) => {
		const success = await toggleTodoComplete(event.detail.key);
		if (success) {
			showToast('✅ Todo status updated!', 'success');
		} else {
			showToast('❌ Failed to update todo', 'error');
		}
	};

	/**
	 * @param {{ detail: { status: 'stable' | 'dropped', detail: string, remotePeer: string | null, remoteAddr: string } }} event
	 */
	const handleManualConnect = (event) => {
		const peerTarget = event.detail.remotePeer || event.detail.remoteAddr;

		if (event.detail.status === 'stable') {
			showToast(`🔗 Connected to ${peerTarget}`, 'success');
			return;
		}

		showToast(`⚠️ ${peerTarget} closed the connection shortly after connect`, 'warning');
	};

	// Subscribe to the peerIdStore
	$: myPeerId = $peerIdStore;

	let connectedPeersRef;
</script>

<ToastNotification message={toastMessage} type={toastType} />

<svelte:head>
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<meta
		name="description"
		content="A simple local-first peer-to-peer TODO list app using OrbitDB, IPFS and libp2p"
	/>
</svelte:head>

<!-- Only render the modal when needed -->
{#if showModal}
	<!--
		The short form (`summary`): what this chapter is for, three sentences about
		the data, and one button whose press is the consent. Where the todos are
		kept and the three words are the dialog's second screen ("Notices and
		settings"), with the full statement. The dialog has its own small
		catalogue, English and German ($lib/i18n); the app behind it stays English.
	-->
	<ConsentModal
		bind:show={showModal}
		choices={{ storage: storageMode }}
		clauses={consentClauses}
		summary={consentSummary}
		canProceed={mnemonicValid}
		on:proceed={handleModalClose}
	>
		<svelte:fragment slot="header"><LanguageSwitcher /></svelte:fragment>
		<svelte:fragment slot="before-confirmation">
			<p class="text-base leading-relaxed text-text" data-testid="consent-promise">
				{$_('consent.promise')}
			</p>
		</svelte:fragment>
		<svelte:fragment slot="advanced">
			<StorageModeSelector bind:mode={storageMode} />
			<SharedListSelector bind:value={selectedMnemonic} />
		</svelte:fragment>
	</ConsentModal>
{/if}

<main class="container mx-auto max-w-4xl p-6">
	<!-- Header with title and social icons -->
	<header class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
		<div class="flex flex-1 items-center gap-3">
			<LocalFirstLink size={52} />
			<div>
				<h1 class="text-2xl font-bold text-heading sm:text-3xl">Collab-Todo</h1>
				<p class="mt-1 text-sm text-faint">
					A local-first peer-to-peer PWA · {formatVersions({
						appName: 'Collab-Todo'
					})} · {typeof __APP_BRANCH__ !== 'undefined' ? __APP_BRANCH__ : 'local'}
				</p>
			</div>
		</div>
		<div class="flex min-w-0 flex-wrap items-center justify-end gap-2 self-start sm:self-auto">
			<ThemeToggle />
			<PageQr />
			<SocialIcons size="w-5 h-5" className="" />
		</div>
	</header>

	<P2PStatusNav initialization={$initializationStore} libp2p={$libp2pStore} peerId={myPeerId}>
		<ManualConnectForm
			compact
			disabled={!$initializationStore.isInitialized}
			on:connected={handleManualConnect}
		/>
		<ConnectedPeers compact bind:this={connectedPeersRef} libp2p={$libp2pStore} />
		<div class="max-w-full min-w-0 space-y-3 overflow-hidden">
			<PeerIdCard compact peerId={myPeerId} />
			<OwnMultiaddrs libp2p={$libp2pStore} />
		</div>
		<svelte:fragment slot="shared-list">
			{#if $initializationStore.isInitialized && activeMnemonic}
				<SharedListDetails
					embedded
					mnemonic={activeMnemonic}
					databaseAddress={$todoDBAddressStore}
					on:change={() => {
						selectedMnemonic = activeMnemonic;
						showModal = true;
					}}
				/>
			{/if}
		</svelte:fragment>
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

<!-- Floating Relay Button FAB -->
{#if SponsorRelayFab}
	<svelte:component
		this={SponsorRelayFab}
		manifestUrl="./rootfs-manifest.json"
		showInstances={true}
		draggable={true}
		positionStorageKey={RELAY_FAB_POSITION_KEY}
	/>
{/if}
