import { get } from 'svelte/store';
import { _ } from '$lib/i18n/index.js';

/**
 * What this chapter does with your data, in plain words, as a function of the
 * choices on the consent screen. The dialog itself is shared
 * (`@simple-todo/ui/ConsentModal.svelte`); the statement is the chapter's.
 * The sentences live in the start dialog's own small catalogue (`$lib/i18n`),
 * English and German; the app behind the dialog stays English. Read at call
 * time, so a language switch repaints it.
 *
 * These were four acknowledgement checkboxes and a six-line notice that said
 * the same things twice. A tick against a line somebody has just read confirms
 * only that they can read; the press on the start button accepts this
 * statement. Cookies last: the only line about this dialog itself.
 *
 * @param {{ storage?: string }} state
 * @returns {string[]}
 */
export const clauses = (state) => {
	const t = get(_);
	return [
		t('consent.clause.noServer'),
		t('consent.clause.gateway'),
		t('consent.clause.network'),
		t('consent.clause.sharedList'),
		t('consent.clause.collaboration'),
		state.storage === 'indexeddb'
			? t('consent.clause.storagePersistent')
			: t('consent.clause.storageMemory'),
		t('consent.clause.cookies')
	].filter(Boolean);
};

/**
 * The start dialog's short form: three sentences under the promise, the gist
 * of `clauses` for somebody outside the tutorial. The full statement stays on
 * the dialog's second screen, unabridged; what is accepted is still all of it.
 *
 * What a person has to know before writing into a list somebody else reads:
 * that it is open, how browsers meet, and what a reload keeps.
 *
 * @param {{ storage?: string, technical?: boolean }} state
 * @returns {string[]}
 */
export const summary = (state) => {
	const t = get(_);
	return [
		t(state.technical ? 'consent.summary.openTechnical' : 'consent.summary.open'),
		t('consent.summary.relay'),
		t(state.storage === 'indexeddb' ? 'consent.summary.kept' : 'consent.summary.memory')
	];
};
