import { act, screen, within } from '@testing-library/react';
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
    await user.click(screen.getByRole('button', { name: 'Carrinho, 2 itens' }));
    const cart = screen.getByRole('dialog', { name: 'Seu carrinho' });
    expect(within(cart).getAllByText(/R\$\s29,80/).length).toBeGreaterThan(0);

    await user.click(within(cart).getByRole('button', { name: 'Finalizar compra' }));
    expect(await screen.findByRole('heading', { name: 'Finalizar compra' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('acompanha o carrinho alterado em outra aba, sem trazer de volta o que já foi comprado', async () => {
    const user = userEvent.setup();
    const rapadura = { ...cajuina, id: '44444444-4444-4444-8444-444444444444', name: 'Rapadura' };
    mockApi({ 'GET /api/products': { body: { ...page, data: [cajuina, rapadura] } } });
    renderApp('/', [{ product: cajuina, quantity: 2 }]);
    expect(screen.getByRole('button', { name: 'Carrinho, 2 itens' })).toBeInTheDocument();

    // A outra aba finalizou a compra e esvaziou o carrinho.
    act(() => {
      localStorage.setItem('cajui:carrinho', '[]');
      window.dispatchEvent(new StorageEvent('storage', { key: 'cajui:carrinho', newValue: '[]' }));
    });
    expect(screen.getByRole('button', { name: 'Carrinho, vazio' })).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Adicionar Rapadura ao carrinho' }));
    const saved = JSON.parse(localStorage.getItem('cajui:carrinho')!);
    expect(saved).toEqual([{ product: rapadura, quantity: 1 }]);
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
