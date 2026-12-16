<script>
	import { onMount } from 'svelte';
	import { _, locale } from '$lib/i18n/index.js';
	// Between two passkey prompts, what the next one is for (the provider's
	// ./elements): the step module and the element, nothing else.
	import {
		connectPasskeyStepDialog,
		withPasskeySteps,
		PasskeyStepCancelled
	} from '@le-space/orbitdb-identity-provider-webauthn-did/elements';
	// Identity, chosen inside the running app instead of in front of it.
	//
	// The other chapters put this in the consent modal, which had one property
	// that mattered and was easy to miss: WebAuthn refuses to run outside a user
	// gesture, and the modal's "proceed" click was that gesture. Deleting the
	// modal without replacing it would not have removed a screen — it would have
	// removed the only way to ever create or recover a passkey, on the very
	// chapter whose unguessable list addresses depend on having an identity.
	//
	// So the app starts anonymously with no interaction at all, and every
	// WebAuthn call below sits behind a button, which is the gesture.
	//
	// It lives at the top of the status panel rather than further down the page:
	// who a list belongs to is the first thing to settle, and the DID it
	// produces belongs next to the control that made it rather than in the page
	// header, far away from it.
	import {
		createPasskeyCredential,
		recoverPasskeyCredential,
		hasStoredPasskeyCredential
	} from './passkey-identity.js';
	import { restartP2P, ownDidStore } from './p2p.js';
	import { peerIdStore } from './p2p-stores.js';

	/** @type {'idle' | 'busy'} */
	let state = 'idle';
	/** @type {string | null} */
	let error = null;
	// One field, not two. WebAuthn wants a user id and a display name, and for a
	// person setting up a passkey on their own phone they are the same answer to
	// the same question - yogasuci settled on this and it reads better there.
	let name = '';
	let showCreateForm = false;
	let copied = false;

	const hasStoredPasskey = hasStoredPasskeyCredential();

	/** @type {any} The <passkey-step-dialog> beside this panel. */
	let passkeyStepDialog;

	onMount(() => {
		// E2E builds: the virtual authenticator needs no word in between, and
		// every spec that creates a passkey would have to click through it. The
		// spec for the dialog asks for it (e2e/passkey-steps.spec.js).
		if (
			import.meta.env.VITE_E2E === 'true' &&
			!(/** @type {any} */ (globalThis).__simpleTodoPasskeySteps)
		) {
			return;
		}
		return connectPasskeyStepDialog(passkeyStepDialog);
	});

	/**
	 * How many passkey prompts a button takes, counted in
	 * e2e/passkey-restore.spec.js and e2e/passkey-steps.spec.js. Every prompt
	 * after the first gets a word on what it is for, so the number matters
	 * from two up.
	 *
	 * - A new passkey: three. The passkey, the PRF output its signing key comes
	 *   from, the identity signature.
	 * - One found on the authenticator: three. Two to restore it, then the
	 *   signature.
	 * - The passkey this device keeps: usually none, the signing key and the
	 *   identity's proof being kept. A start stopped between two prompts may
	 *   have left them unmade, though, so the count stays open (null): a prompt
	 *   that does come says "Passkey prompt 2" without an "of".
	 *
	 * @param {'create' | 'recover'} action
	 * @returns {number | null}
	 */
	function passkeyPromptsFor(action) {
		if (action === 'create') return 3;
		return hasStoredPasskeyCredential() ? null : 3;
	}

	$: usingPasskey = $ownDidStore?.startsWith('did:') ?? false;

	/** @param {string} value */
	function shortDid(value) {
		if (value.length <= 24) return value;
		return `${value.slice(0, 14)}…${value.slice(-6)}`;
	}

	async function copyDid() {
		try {
			await navigator.clipboard.writeText($ownDidStore ?? '');
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch (err) {
			console.warn('Clipboard unavailable:', err);
		}
	}

	/**
	 * @param {() => Promise<any>} obtain
	 * @param {'create' | 'recover'} action
	 */
	async function adopt(obtain, action) {
		state = 'busy';
		error = null;
		// Whether the anonymous stack has been taken down for the passkey's: a stop
		// after that leaves no app running, and it has to come back.
		let restarting = false;
		try {
			// Numbered: the passkey's later prompts each get a word on what they are
			// for, and start from the click that answers it.
			await withPasskeySteps(passkeyPromptsFor(action), async () => {
				// Must be awaited inside the click's call stack — see the note above.
				const passkeyCredential = await obtain();
				if (!passkeyCredential) {
					throw new Error('No passkey was returned. Create one first, or continue anonymously.');
				}
				restarting = true;
				await restartP2P({ passkeyCredential });
			});
			showCreateForm = false;
		} catch (err) {
			if (err instanceof PasskeyStepCancelled) {
				// Stopped between two prompts. A passkey created before the stop
				// exists now: going on with it, not making a second one.
				error =
					action === 'create' ? $_('identity.stepCancelledCreated') : $_('identity.stepCancelled');
				if (action === 'create') showCreateForm = false;
				if (restarting) {
					await restartP2P({ passkeyCredential: null }).catch((restartError) =>
						console.warn('Could not start again without a passkey:', restartError)
					);
				}
			} else {
				error = err instanceof Error ? err.message : String(err);
			}
		} finally {
			state = 'idle';
		}
	}

	const create = () =>
		adopt(() => {
			const trimmed = name.trim();
			if (!trimmed) throw new Error($_('identity.nameRequired'));
			return createPasskeyCredential({ userId: trimmed, displayName: trimmed });
		}, 'create');

	let peerCopied = false;
	function shortPeerId(/** @type {string} */ value) {
		return value.length <= 20 ? value : `${value.slice(0, 10)}…${value.slice(-6)}`;
	}
	async function copyPeerId() {
		try {
			await navigator.clipboard.writeText($peerIdStore ?? '');
			peerCopied = true;
			setTimeout(() => (peerCopied = false), 1500);
		} catch (error) {
			console.warn('Clipboard unavailable:', error);
		}
	}

	const recover = () => adopt(() => recoverPasskeyCredential(), 'recover');
</script>

<!-- Between two passkey prompts: which one comes, what for, and "Continue". -->
<passkey-step-dialog bind:this={passkeyStepDialog} lang={$locale ?? 'en'}></passkey-step-dialog>

<section class="mt-3 border-t border-border pt-2" data-testid="identity-panel">
	{#if usingPasskey}
		<!-- Settled: the DID and nothing else, in the colour it carried in the
		     header, now beside the control that produced it. -->
		<div
			class="flex items-center gap-2 px-1 py-1 text-xs"
			data-testid="own-did-badge"
			title={$ownDidStore}
		>
			<span class="font-semibold text-emerald-700 dark:text-emerald-300">Passkey DID</span>
			<code
				class="min-w-0 truncate font-mono text-faint"
				data-testid="own-did-value"
				data-did={$ownDidStore}>{shortDid($ownDidStore ?? '')}</code
			>
			<button
				type="button"
				on:click={copyDid}
				class="shrink-0 rounded border border-emerald-300 px-1.5 py-0.5 hover:bg-emerald-100 dark:border-emerald-700 dark:hover:bg-emerald-900"
				data-testid="own-did-copy">{copied ? 'Copied ✓' : 'Copy'}</button
			>
		</div>
	{:else}
		<!-- Unsettled: open, not folded away. Anything a person has to decide
		     before the rest of the page makes sense should not need a click to
		     be discovered. -->
		<div class="px-1 py-1">
			<div class="flex items-center gap-2 text-xs font-medium text-text">
				<span>{$_('identity.heading')}</span>
				<span class="font-normal text-faint">· {$_('identity.anonymous')}</span>
			</div>
			<p class="mt-1 text-xs text-faint">
				{#if hasStoredPasskey}
					<!-- Every reload lands here, and silently: WebAuthn cannot be
					     prompted from `onMount`, so a passkey session always restarts
					     anonymous. The registry is keyed to a signing identity, so
					     lists made with the passkey are not gone but not visible
					     either — say so, because an empty switcher reads as data loss. -->
					{$_('identity.passkeyHidden')}
				{:else}
					{$_('identity.explain')}
				{/if}
			</p>

			{#if error}
				<p class="mt-2 text-xs text-red-600 dark:text-red-400" data-testid="identity-error">
					{error}
				</p>
			{/if}

			<div class="mt-2 flex flex-wrap gap-2">
				<button
					type="button"
					class="rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-800"
					disabled={state === 'busy'}
					on:click={() => (showCreateForm = !showCreateForm)}
					data-testid="identity-create-toggle">{$_('identity.create')}</button
				>
				<button
					type="button"
					class="rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-800"
					disabled={state === 'busy'}
					on:click={recover}
					data-testid="identity-recover"
				>
					{hasStoredPasskey ? $_('identity.useOnDevice') : $_('identity.use')}
				</button>
			</div>

			{#if showCreateForm}
				<div class="mt-2 grid gap-2 sm:grid-cols-[1fr_auto]">
					<input
						class="rounded border border-gray-300 px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900"
						placeholder={$_('identity.namePlaceholder')}
						bind:value={name}
						data-testid="identity-name"
					/>
					<button
						type="button"
						class="rounded bg-cyan-600 px-2 py-1 text-xs text-white hover:bg-cyan-700 disabled:opacity-50"
						disabled={state === 'busy'}
						on:click={create}
						data-testid="identity-create">{state === 'busy' ? 'Working…' : 'Create'}</button
					>
				</div>
			{/if}
		</div>
	{/if}

	<!-- The peer id, shown in both views. The DID says who you are; the peer id
	     says which node the other device has to reach. Someone comparing two
	     screens, or picking a row out of the peer list below, needs it - and it
	     used to appear only in the technical panel. -->
	{#if $peerIdStore}
		<div
			class="flex items-center gap-2 px-1 py-1 text-xs"
			data-testid="own-peer-badge"
			title={$peerIdStore}
		>
			<span class="font-semibold text-faint">{$_('identity.peerId')}</span>
			<code class="min-w-0 truncate font-mono text-faint" data-testid="own-peer-value"
				>{shortPeerId($peerIdStore)}</code
			>
			<button
				type="button"
				on:click={copyPeerId}
				class="shrink-0 rounded border border-border px-1.5 py-0.5 hover:bg-surface"
				data-testid="own-peer-copy">{peerCopied ? 'Copied ✓' : 'Copy'}</button
			>
		</div>
	{/if}
</section>
