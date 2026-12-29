import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, cajuina, mockApi, renderApp } from '../test/app';

const page = { data: [cajuina], meta: { page: 1, pageSize: 8, total: 1, totalPages: 1, categories: ['Bebidas'] } };

describe('vitrine', () => {
  it('adiciona ao carrinho e leva ao checkout', async () => {
    const user = userEvent.setup();
    mockApi({ 'GET /api/products': { body: page }, [`GET /api/products/${cajuina.id}`]: { body: cajuina } });
    renderApp('/');

    const add = await screen.findByRole('button', { name: `Adicionar ${cajuina.name} ao carrinho` });
    await user.click(add);
    await user.click(add);
    await user.click(screen.getByRole('button', { name: 'Abrir carrinho, 2 itens' }));
    const cart = screen.getByRole('dialog', { name: 'Seu carrinho' });
    expect(within(cart).getAllByText(/R\$\s29,80/).length).toBeGreaterThan(0);

    await user.click(within(cart).getByRole('button', { name: 'Finalizar compra' }));
    expect(await screen.findByRole('heading', { name: 'Finalizar compra' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('quando a API falha, explica e permite tentar de novo', async () => {
    const user = userEvent.setup();
    let online = false;
    mockApi({ 'GET /api/products': () => (online ? { body: page } : apiError(503, 'INDISPONIVEL', 'Loja indisponível.')) });
    renderApp('/');
    expect(await screen.findByText('Loja indisponível.')).toBeInTheDocument();
    online = true;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('heading', { name: cajuina.name })).toBeInTheDocument();
  });
});
