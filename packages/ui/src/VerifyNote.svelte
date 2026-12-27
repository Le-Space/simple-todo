<script>
	/**
	 * On the first screen, before anything is decided: how anybody checks that
	 * this is the published app (docs/verify.md). That is not for the app to say
	 * – a forged one would say it too –, so it points to the guide and says no
	 * more.
	 *
	 * One line by itself: the first screen of the short dialog fits a phone
	 * without scrolling (consent-screen.spec.js), and escrow01's German one has
	 * 56 px left. `full` adds what the check is, where there is room.
	 */
	import { locale, t } from './i18n.js';

	/** @type {{ full?: boolean }} */
	let { full = false } = $props();

	const guide = $derived(
		`https://github.com/Le-Space/simple-todo/blob/main/docs/verify${$locale?.startsWith('de') ? '.de' : ''}.md`
	);
</script>

<div
	class="border-border border-l-identity bg-surface-2 text-text rounded-md border border-l-4 px-3 py-2 text-sm"
	data-testid={full ? 'verify-note-full' : 'verify-note'}
>
	<div class="flex flex-wrap items-baseline justify-between gap-x-3">
		<strong class="text-heading font-semibold"
			>{$t('ui.verify.title', 'Is this the real app?')}</strong
		>
		<a
			class="text-heading font-medium underline underline-offset-2"
			href={guide}
			target="_blank"
			rel="noopener noreferrer"
			data-testid="verify-link">{$t('ui.verify.link', 'How to check')}</a
		>
	</div>
	{#if full}
		<p class="mt-1 leading-relaxed">
			{$t(
				'ui.verify.text',
				'Every published version has a fingerprint, the CID, and it is public on GitHub. You can check for yourself whether this site’s domain points at exactly that version – in one minute, with nothing to install.'
			)}
		</p>
		<p class="text-faint mt-1 text-xs">
			{$t(
				'ui.verify.forged',
				'Better open the guide on GitHub yourself (Le-Space/simple-todo): a forged app could link anywhere from here.'
			)}
		</p>
	{/if}
</div>
