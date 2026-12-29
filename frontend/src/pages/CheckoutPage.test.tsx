import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, cajuina, makeOrder, makePayment, mockApi, renderApp } from '../test/app';

const order = makeOrder({ payment: makePayment() });
const cart = [{ product: cajuina, quantity: 2 }];
const productRoute = `GET /api/products/${cajuina.id}`;

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Nome completo'), 'Maria da Silva');
  await user.type(screen.getByLabelText('E-mail'), 'maria@example.com');
  await user.type(screen.getByLabelText('Celular com DDD'), '89999991234');
  await user.type(screen.getByLabelText('CPF'), '52998224725');
}
const payButton = () => screen.findByRole('button', { name: /^Pagar/ });

describe('checkout', () => {
  it('mostra os erros nos campos e não chama a API com dados inválidos', async () => {
    const user = userEvent.setup();
    const api = mockApi({ [productRoute]: { body: cajuina } });
    renderApp('/checkout', cart);

    await user.type(screen.getByLabelText('CPF'), '11111111111');
    await user.click(await payButton());

    expect(await screen.findByText('Informe seu nome completo')).toBeInTheDocument();
    expect(screen.getByLabelText('CPF')).toHaveAccessibleDescription('CPF inválido. Confira os números');
    expect(screen.getByLabelText('Nome completo')).toHaveFocus();
    expect(api.count('POST /api/orders')).toBe(0);
  });

  it('cria o pedido só com ids e quantidades, esvazia o carrinho e abre o pagamento', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      [productRoute]: { body: cajuina },
      'POST /api/orders': { status: 201, body: order },
      [`GET /api/orders/${order.id}`]: { body: order },
    });
    renderApp('/checkout', cart);
    await fillForm(user);
    expect(screen.getByLabelText('CPF')).toHaveValue('529.982.247-25');
    await user.click(await payButton());

    expect(await screen.findByRole('heading', { name: /com PIX/ })).toBeInTheDocument();
    const created = api.calls.find((call) => call.method === 'POST')!;
    expect(created.body.items).toEqual([{ productId: cajuina.id, quantity: 2 }]);
    expect(created.headers['Idempotency-Key']).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('cajui:carrinho')!)).toEqual([]);
  });

  it('reenvio igual repete a Idempotency-Key; dados corrigidos geram outra', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      [productRoute]: { body: cajuina },
      'POST /api/orders': apiError(500, 'INTERNAL_ERROR', 'Erro interno.'),
    });
    renderApp('/checkout', cart);
    await fillForm(user);

    for (const attempt of [1, 2, 3]) {
      if (attempt === 3) await user.type(screen.getByLabelText('Nome completo'), ' Souza');
      await user.click(await payButton());
      await waitFor(() => expect(api.count('POST /api/orders')).toBe(attempt));
      expect(await screen.findByText('Erro interno.')).toBeInTheDocument();
    }

    const [first, second, third] = api.calls.filter((call) => call.method === 'POST').map((call) => call.headers['Idempotency-Key']);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('mostra no campo o erro de validação devolvido pela API', async () => {
    const user = userEvent.setup();
    mockApi({
      [productRoute]: { body: cajuina },
      'POST /api/orders': apiError(400, 'VALIDATION_ERROR', 'Dados inválidos.', [{ field: 'customer.email', message: 'E-mail recusado' }]),
    });
    renderApp('/checkout', cart);
    await fillForm(user);
    await user.click(await payButton());
    expect(await screen.findByText('E-mail recusado')).toBeInTheDocument();
  });

  it('avisa e corrige o total quando o preço mudou desde que o produto foi adicionado', async () => {
    mockApi({ [productRoute]: { body: { ...cajuina, priceCents: 2000 } } });
    renderApp('/checkout', cart);
    expect(await screen.findByText(/o preço mudou de R\$\s14,90 para R\$\s20,00/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Pagar R\$\s40,00 com PIX/ })).toBeEnabled();
  });

  it('remove produto que saiu do catálogo', async () => {
    mockApi({ [productRoute]: apiError(404, 'NOT_FOUND', 'Produto não encontrado.') });
    renderApp('/checkout', cart);
    expect(await screen.findByText(/não está mais disponível/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Seu carrinho está vazio' })).toBeInTheDocument();
  });
});
