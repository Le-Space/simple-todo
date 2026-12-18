<script>
	// What a budget action is waiting for, or why it did not happen (escrow01),
	// each in one plain sentence: the passkey prompt for a lock, a balance that
	// was too low, a decryption under way, read access that ran out or is still
	// sealed, a passkey prompt that was cancelled. In the technical view the three that stay on
	// screen carry the step behind them.
	import { onDestroy, onMount } from 'svelte';
	import { _ } from '$lib/i18n/index.js';
	import BudgetIcon from '../BudgetIcon.svelte';
	import ErrorAlert from '$lib/ErrorAlert.svelte';
	import TechnicalExplanation from '../TechnicalExplanation.svelte';
	import { delegatedWriteAuthStore } from '../delegated-write-auth.js';
	import { onlineStore } from '../online.js';
	import {
		budgetInfo,
		budgetNoticeRetryable,
		budgetNoticeStore,
		decryptingCount,
		dismissBudgetNotice,
		readKeyStore,
		refreshReadKey,
		renewReadAccess,
		retryBudgetNotice,
		unlockReadAccess
	} from './budget-store.js';

	/** Whether any budget is in play here; read access only matters then. */
	export let active = false;

	/** Decryptions shorter than this finish before a notice would be read. */
	const DECRYPT_NOTICE_DELAY_MS = 400;

	let renewing = false;
	let showDecrypting = false;
	/** @type {ReturnType<typeof setTimeout> | null} */
	let decryptTimer = null;

	$: auth = $delegatedWriteAuthStore;
	// #187: without a network the buttons below would each start a request
	// nobody can answer; one line says so instead.
	$: offline = !$onlineStore;
	$: notice = $budgetNoticeStore;
	$: awaitingLock = auth.state === 'awaiting' && auth.action === 'budget-lock';
	// Sealed is not expired: the same key opens with one touch and nothing is
	// sent, so it gets its own sentence and its own button.
	$: locked = active && $readKeyStore?.state === 'locked';
	$: expired =
		active &&
		$readKeyStore?.state !== undefined &&
		$readKeyStore.state !== 'valid' &&
		$readKeyStore.state !== 'locked';
	// The lock went through and holds an encrypted 0, which is not a lock that
	// failed to happen: its own title, its own sentence.
	$: underfunded = notice?.action === 'lock' && notice.code === 'insufficient-balance';
	// What the wallet refused before the passkey was asked reads the same for a
	// lock and a release: nothing was signed, and the cause lies outside the app.
	$: refusal =
		notice?.code === 'limit-exceeded'
			? 'budget.notice.limitExceeded'
			: notice?.code === 'account-domain-mismatch'
				? 'budget.notice.domainMismatch'
				: null;
	$: scheduleDecryptNotice($decryptingCount > 0);

	/** @param {boolean} decrypting */
	function scheduleDecryptNotice(decrypting) {
		if (!decrypting) {
			if (decryptTimer) clearTimeout(decryptTimer);
			decryptTimer = null;
			showDecrypting = false;
			return;
		}
		if (decryptTimer || showDecrypting) return;
		decryptTimer = setTimeout(() => {
			decryptTimer = null;
			showDecrypting = true;
		}, DECRYPT_NOTICE_DELAY_MS);
	}

	async function renew() {
		renewing = true;
		try {
			await renewReadAccess();
		} finally {
			renewing = false;
		}
	}

	async function unlock() {
		renewing = true;
		try {
			await unlockReadAccess();
		} finally {
			renewing = false;
		}
	}

	onMount(() => {
		void refreshReadKey();
	});

	onDestroy(() => {
		if (decryptTimer) clearTimeout(decryptTimer);
	});
</script>

<div data-testid="budget-notices">
	{#if offline && active}
		<p
			class="mb-4 flex items-start gap-2.5 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-text"
			role="status"
			data-testid="budget-offline"
		>
			<BudgetIcon name="shield" size={14} className="mt-0.5 shrink-0 text-faint" />
			{$_('budget.offline')}
		</p>
	{/if}

	{#if awaitingLock}
		<ErrorAlert type="info" error={$_('budget.notice.confirmLock')}>
			<BudgetIcon slot="icon" name="key" className="mt-0.5 mr-2.5" />
		</ErrorAlert>
	{/if}

	{#if notice?.code === 'passkey-cancelled'}
		<div data-testid="budget-notice" data-kind="cancelled" data-action={notice.action}>
			<ErrorAlert
				type="warning"
				inlineTitle
				title={$_('budget.notice.cancelledTitle')}
				error={$_('budget.notice.cancelled')}
				dismissible
				on:dismiss={dismissBudgetNotice}
			>
				<svelte:fragment slot="actions">
					{#if $budgetNoticeRetryable}
						<button
							type="button"
							on:click={() => void retryBudgetNotice()}
							disabled={offline}
							class="rounded-md bg-coral-700 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-coral-800 disabled:opacity-50"
							data-testid="budget-notice-retry">{$_('budget.notice.retry')}</button
						>
					{/if}
				</svelte:fragment>
				<TechnicalExplanation
					slot="details"
					step="cancelled"
					simulated={!budgetInfo.confidential}
					className="mt-3"
				/>
			</ErrorAlert>
		</div>
	{:else if notice}
		<div data-testid="budget-notice" data-kind={notice.code} data-action={notice.action}>
			<ErrorAlert
				type="error"
				inlineTitle
				title={underfunded
					? $_('budget.notice.underfundedTitle')
					: notice.action === 'lock'
						? $_('budget.notice.lockFailedTitle')
						: $_('budget.notice.releaseFailedTitle')}
				error={refusal
					? $_(refusal)
					: notice.action === 'release'
						? $_('budget.notice.releaseFailed')
						: underfunded
							? $_('budget.notice.insufficient')
							: notice.code === 'beneficiary-without-account'
								? $_('budget.notice.noAccount')
								: notice.code === 'account-not-found'
									? $_('budget.notice.ownAccountNotFound')
									: $_('budget.notice.lockFailed')}
				dismissible
				on:dismiss={dismissBudgetNotice}
			>
				<svelte:fragment slot="details">
					{#if underfunded}
						<TechnicalExplanation
							step="underfunded"
							simulated={!budgetInfo.confidential}
							className="mt-3"
						/>
					{/if}
				</svelte:fragment>
			</ErrorAlert>
		</div>
	{/if}

	{#if showDecrypting}
		<p
			class="mb-4 flex items-center gap-2.5 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-text"
			data-testid="budget-decrypting"
		>
			<span
				class="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-border border-t-cyan-700 dark:border-t-cyan"
				aria-hidden="true"
			></span>
			{$_('budget.notice.decrypting')}
		</p>
	{/if}

	{#if locked}
		<div data-testid="budget-read-locked">
			<ErrorAlert
				type="info"
				inlineTitle
				title={$_('budget.notice.lockedTitle')}
				error={$_('budget.notice.locked')}
			>
				<svelte:fragment slot="actions">
					<button
						type="button"
						on:click={unlock}
						disabled={renewing || offline}
						class="rounded-md bg-coral-700 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-coral-800 disabled:opacity-50"
						data-testid="budget-unlock-read">{$_('budget.notice.unlock')}</button
					>
				</svelte:fragment>
				<TechnicalExplanation
					slot="details"
					step="readLocked"
					simulated={!budgetInfo.confidential}
					className="mt-3"
				/>
			</ErrorAlert>
		</div>
	{/if}

	{#if expired}
		<div data-testid="budget-read-expired">
			<ErrorAlert
				type="info"
				inlineTitle
				title={$_('budget.notice.expiredTitle')}
				error={$_('budget.notice.expired')}
			>
				<svelte:fragment slot="actions">
					<button
						type="button"
						on:click={renew}
						disabled={renewing || offline}
						class="rounded-md bg-coral-700 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-coral-800 disabled:opacity-50"
						data-testid="budget-renew-read">{$_('budget.notice.renew')}</button
					>
				</svelte:fragment>
				<TechnicalExplanation
					slot="details"
					step="readExpired"
					simulated={!budgetInfo.confidential}
					className="mt-3"
				/>
			</ErrorAlert>
		</div>
	{/if}
</div>
