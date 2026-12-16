import { recall, remember } from '@simple-todo/todo/browser-memory.js';
import { _, addMessages, init, getLocaleFromNavigator, locale as i18nLocale } from 'svelte-i18n';
import { setTranslator } from '@simple-todo/ui/i18n.js';
import { uiMessages } from '@simple-todo/ui/messages.js';
import de from './de.json';
import en from './en.json';

/**
 * The start dialog's words, in English and German — and only those.
 *
 * The app behind the dialog speaks English, as it always did. The start dialog
 * is the one screen everybody reads before anything else (#129), so it gets the
 * two languages the other chapters have, loaded the way they load theirs: the
 * chapters are read side by side, and a reader comparing them should find the
 * difference in what each one teaches, not in how it loads strings.
 *
 * `addMessages` rather than `register()`: register fetches a dictionary over
 * the network on first use, and this app is served from IPFS gateways and is
 * expected to keep working when one of them is down.
 */
// The shared components' own wording first, so this catalogue can still reword
// one of them without having to repeat the rest.
addMessages('de', uiMessages.de);
addMessages('en', uiMessages.en);
addMessages('de', de);
addMessages('en', en);

export const SUPPORTED = /** @type {const} */ (['de', 'en']);
const STORAGE_KEY = 'simpleTodo.locale';

/**
 * The language to start in.
 *
 * A stored choice wins; otherwise the browser's own setting, by its primary
 * subtag (`de-AT` and `de-CH` are speakers of German). Anything else lands on
 * English. The same rule as the other chapters.
 *
 * @returns {'de' | 'en'}
 */
export function initialLocale() {
	try {
		const stored = recall(STORAGE_KEY);
		if (stored === 'de' || stored === 'en') return stored;
	} catch {
		// Storage blocked; fall through to the browser's setting.
	}

	const fromBrowser = (getLocaleFromNavigator() || 'en').slice(0, 2).toLowerCase();
	return fromBrowser === 'de' ? 'de' : 'en';
}

/** @param {'de' | 'en'} next */
export function setLocale(next) {
	i18nLocale.set(next);
	try {
		remember(STORAGE_KEY, next);
	} catch {
		// Storage blocked: the choice holds for this session and no longer.
	}
}

/**
 * Initialised on import, not in a layout: anything rendered without that
 * layout would have no locale, and `svelte-i18n` does not degrade, it throws.
 * The fallback is English, so a key missing from the German dictionary shows
 * the English sentence rather than the key.
 */
init({
	fallbackLocale: 'en',
	initialLocale: initialLocale()
});

// The components in `@simple-todo/ui` reach this catalogue through here. Keys
// this chapter does not have fall back to the English written at the
// component's call site.
setTranslator(_, { locale: i18nLocale, setLocale });

export { _, locale } from 'svelte-i18n';
