import { page } from '@vitest/browser/context';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import JoinSharedList from './JoinSharedList.svelte';

describe('JoinSharedList', () => {
	it('shows the share-code field only for somebody who asks to join', async () => {
		render(JoinSharedList, { join: false, value: '' });
		await expect.element(page.getByTestId('shared-list-mnemonic-input')).not.toBeInTheDocument();

		await page.getByTestId('consent-join-list').click();
		const input = page.getByTestId('shared-list-mnemonic-input');
		await expect.element(input).toBeVisible();
		await expect.element(input).toHaveFocus();
	});

	it('keeps a code brought by a link, without an error before anybody typed', async () => {
		render(JoinSharedList, { join: true, value: 'luna-camino-verde' });
		await expect
			.element(page.getByTestId('shared-list-mnemonic-input'))
			.toHaveValue('luna-camino-verde');
		await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
	});

	it('shows an accessible validation error for an unknown word', async () => {
		render(JoinSharedList, { join: true, value: 'luna-camino-verde' });
		const input = page.getByTestId('shared-list-mnemonic-input');
		await input.fill('luna-desconocida-verde');
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('Unknown Spanish share-code word');
		await expect.element(input).toHaveAttribute('aria-invalid', 'true');
	});

	describe('in the lists tab (#128)', () => {
		it('joins with the normalized words, from a field of its own', async () => {
			const submit = vi.fn(async () => {});
			render(JoinSharedList, { variant: 'form', submit });
			await expect.element(page.getByTestId('consent-join-list')).not.toBeInTheDocument();
			await page.getByTestId('shared-list-mnemonic-input').fill('  Luna camino VERDE ');
			await page.getByTestId('join-shared-list-submit').click();
			await expect.poll(() => submit.mock.calls.length).toBe(1);
			expect(submit).toHaveBeenCalledWith('luna-camino-verde');
		});

		it('shows a code a link brought as it is, and says where it came from', async () => {
			render(JoinSharedList, { variant: 'form', value: 'luna-camino-verde', linked: true });
			await expect
				.element(page.getByTestId('shared-list-mnemonic-input'))
				.toHaveValue('luna-camino-verde');
			await expect.element(page.getByTestId('join-shared-list-linked')).toBeVisible();
			await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
		});

		it('does not join with words it does not know, and says why', async () => {
			const submit = vi.fn(async () => {});
			render(JoinSharedList, { variant: 'form', submit });
			const input = page.getByTestId('shared-list-mnemonic-input');
			await input.fill('luna-desconocida-verde');
			await page.getByTestId('join-shared-list-submit').click();
			await expect
				.element(page.getByRole('alert'))
				.toHaveTextContent('Unknown Spanish share-code word');
			await expect.element(input).toHaveAttribute('aria-invalid', 'true');
			expect(submit).not.toHaveBeenCalled();
		});

		it('says why a join failed, under the field', async () => {
			const submit = vi.fn(async () => {
				throw new Error('the list did not open');
			});
			render(JoinSharedList, { variant: 'form', submit });
			await page.getByTestId('shared-list-mnemonic-input').fill('luna-camino-verde');
			await page.getByTestId('join-shared-list-submit').click();
			await expect
				.element(page.getByTestId('join-shared-list-error'))
				.toHaveTextContent('Could not join the shared list: the list did not open');
		});
	});
});
