<script context="module">
	// Two of these can be in the page at once -- the lists tab's, and the start
	// dialog's when it shows again after a failed start -- and the ids below tie
	// the field to its help and its error.
	let instances = 0;
</script>

<script>
	/**
	 * "Join a shared list" (escrow01): the share code, in two places.
	 *
	 * - `variant="form"`, in the lists tab (#128): where joining belongs, next
	 *   to "Open a list". Its button joins the list behind the words on the
	 *   running node; no dialog comes back, and the passkey is not asked.
	 * - `variant="setting"`, on the start dialog's settings: only when the page
	 *   was opened with words -- a link, or a return to the list the last start
	 *   joined -- so the reader sees which list the start opens and can untick
	 *   it. A plain first start has nothing here: it ends in a list of one's
	 *   own, and the lists tab is one tab away.
	 *
	 * Every browser starts on a three-word list of its own, generated here. The
	 * share code is needed only by somebody who wants somebody else's list.
	 * Handing one's own words on is what the page QR and the link are for, after
	 * the start.
	 *
	 * Unticked, the words typed here are kept, not cleared: ticking it again
	 * brings them back.
	 */
	import { _ } from '$lib/i18n/index.js';
	import { technicalView } from './technical-view.js';
	import { MnemonicError, normalizeSpanishMnemonic } from '@simple-todo/todo/spanish-mnemonic.js';

	/** @type {'setting' | 'form'} */
	export let variant = 'setting';
	/** Whether the start opens the list behind the words below (the setting). */
	export let join = false;
	/** The share code typed, or brought by a link. */
	export let value = '';
	/**
	 * The form: joins the list behind the normalized words. A rejection is
	 * shown under the field.
	 *
	 * @type {((words: string) => Promise<unknown>) | null}
	 */
	export let submit = null;
	/** The form: the code in the field came with a link, not from the keyboard. */
	export let linked = false;

	const uid = `join-shared-list-${(instances += 1)}`;

	/** @type {HTMLInputElement | undefined} */
	let input;
	// A code brought by a link is shown as it is; an error waits until somebody
	// has typed. In the lists tab the page empties the field after a join, and
	// the next code starts over.
	let touched = false;
	$: if (variant === 'form' && !value) touched = false;
	let busy = false;
	/** @type {string | null} */
	let failure = null;

	// `$_` is passed in so a language switch rewrites a message already showing.
	$: validation = validate(value, $_);

	/**
	 * @param {string} words
	 * @param {(id: string, options?: { values?: Record<string, string> }) => string} format
	 */
	function validate(words, format) {
		try {
			return { canonical: normalizeSpanishMnemonic(words), error: '' };
		} catch (error) {
			const message =
				error instanceof MnemonicError
					? format(`consent.mnemonicError.${error.code}`, { values: { word: error.word } })
					: error instanceof Error
						? error.message
						: String(error);
			return { canonical: '', error: message };
		}
	}

	/** @param {Event & { currentTarget: HTMLInputElement }} event */
	function toggle(event) {
		join = event.currentTarget.checked;
		if (join) requestAnimationFrame(() => input?.focus());
	}

	/** Puts the cursor in the field and the field in view: a link brought a code. */
	export function focus() {
		input?.scrollIntoView({ block: 'center' });
		input?.focus();
	}

	async function joinNow() {
		touched = true;
		failure = null;
		if (!validation.canonical || !submit) {
			input?.focus();
			return;
		}
		busy = true;
		try {
			await submit(validation.canonical);
		} catch (error) {
			failure = $_('lists.join.failed', {
				values: { reason: error instanceof Error ? error.message : String(error) }
			});
		} finally {
			busy = false;
		}
	}
</script>

{#if variant === 'form'}
	<form class="min-w-0" data-testid="join-shared-list" on:submit|preventDefault={joinNow}>
		<h3 id="{uid}-heading" class="text-sm font-semibold text-heading">{$_('consent.join')}</h3>
		<p class="mt-1 text-xs text-faint">{$_('consent.joinHint')}</p>
		{#if linked && value && !touched}
			<p
				class="mt-2 rounded-md border border-border bg-surface-2 px-2 py-1.5 text-xs text-text"
				data-testid="join-shared-list-linked"
			>
				{$_('lists.join.linked')}
			</p>
		{/if}
		<div class="mt-2 flex gap-2">
			<input
				id="{uid}-input"
				bind:this={input}
				data-testid="shared-list-mnemonic-input"
				bind:value
				on:input={() => {
					touched = true;
					failure = null;
				}}
				aria-labelledby="{uid}-heading"
				aria-describedby="{uid}-help {uid}-error"
				aria-invalid={validation.error && touched ? 'true' : 'false'}
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
				class="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-xs"
				placeholder={$_('consent.mnemonicPlaceholder')}
			/>
			<button
				type="submit"
				disabled={busy || !value.trim()}
				data-testid="join-shared-list-submit"
				class="shrink-0 rounded-md border border-cyan-600 px-3 py-1.5 text-xs font-medium text-cyan-800 hover:bg-cyan-50 disabled:border-border disabled:text-faint dark:border-cyan dark:text-cyan dark:hover:bg-cyan/10"
			>
				{busy ? $_('lists.join.busy') : $_('lists.join.submit')}
			</button>
		</div>
		{#if (validation.error && touched) || failure}
			<p
				id="{uid}-error"
				role="alert"
				class="mt-1 text-xs text-danger-700 dark:text-danger"
				data-testid="join-shared-list-error"
			>
				{failure ?? validation.error}
			</p>
		{:else}
			<p id="{uid}-error" class="sr-only">{$_('consent.mnemonicSrError')}</p>
		{/if}
		<p id="{uid}-help" class="mt-1.5 text-xs leading-relaxed text-faint">
			{$technicalView ? $_('consent.mnemonicHelpTechnical') : $_('consent.mnemonicHelp')}
		</p>
	</form>
{:else}
	<div class="rounded-lg border border-border p-3" data-testid="shared-list-selector">
		<label class="flex cursor-pointer items-start gap-2.5">
			<input
				type="checkbox"
				checked={join}
				on:change={toggle}
				data-testid="consent-join-list"
				class="mt-0.5 h-4 w-4 shrink-0"
			/>
			<span class="text-sm">
				<span class="block font-medium text-heading">{$_('consent.join')}</span>
				<span class="block text-xs text-faint">{$_('consent.joinHint')}</span>
			</span>
		</label>
		{#if join}
			<div class="mt-3 pl-[26px]">
				<label for="{uid}-input" class="sr-only">{$_('consent.mnemonicLabel')}</label>
				<input
					id="{uid}-input"
					bind:this={input}
					data-testid="shared-list-mnemonic-input"
					bind:value
					on:input={() => (touched = true)}
					aria-describedby="{uid}-help {uid}-error"
					aria-invalid={validation.error ? 'true' : 'false'}
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					class="w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm focus:border-transparent focus:ring-2 focus:ring-cyan-500"
					placeholder={$_('consent.mnemonicPlaceholder')}
				/>
				{#if validation.error && touched}
					<p id="{uid}-error" role="alert" class="mt-1 text-xs text-danger-700 dark:text-danger">
						{validation.error}
					</p>
				{:else}
					<p id="{uid}-error" class="sr-only">{$_('consent.mnemonicSrError')}</p>
				{/if}
				<p id="{uid}-help" class="mt-1.5 text-xs leading-relaxed text-faint">
					{$technicalView ? $_('consent.mnemonicHelpTechnical') : $_('consent.mnemonicHelp')}
				</p>
			</div>
		{/if}
	</div>
{/if}
