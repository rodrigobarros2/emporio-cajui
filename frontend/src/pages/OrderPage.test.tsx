import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Order } from '../lib/api';
import { apiError, makeOrder, makePayment, mockApi, renderApp } from '../test/app';

const base = makeOrder();
const path = `/pedidos/${base.id}`;
const orderRoute = `GET /api/orders/${base.id}`;
const payRoute = `POST /api/orders/${base.id}/payments`;

describe('tela do pedido', () => {
  it('inicia o pagamento uma única vez e mostra o código PIX', async () => {
    let order: Order = base;
    const api = mockApi({
      [orderRoute]: () => ({ body: order }),
      [payRoute]: () => {
        order = { ...base, payment: makePayment() };
        return { status: 201, body: order.payment };
      },
    });
    renderApp(path);
    expect(await screen.findByLabelText('PIX copia e cola')).toHaveValue('00020126CODIGO');
    expect(api.count(payRoute)).toBe(1);
  });

  it.each<[string, Partial<Order>]>([
    ['Pagamento aprovado', { status: 'PAID', paidAt: base.createdAt, payment: makePayment({ status: 'SUCCEEDED' }) }],
    ['O pagamento não foi concluído', { payment: makePayment({ status: 'FAILED', failureReason: 'Recusado.' }) }],
    ['Este PIX expirou', { payment: makePayment({ status: 'EXPIRED' }) }],
    ['Pedido cancelado', { status: 'CANCELED', payment: makePayment({ status: 'CANCELED' }) }],
    ['Pagamento estornado', { status: 'REFUNDED', payment: makePayment({ status: 'REFUNDED' }) }],
  ])('mostra o estado "%s" sem iniciar outra cobrança', async (title, changes) => {
    const api = mockApi({ [orderRoute]: { body: makeOrder(changes) } });
    renderApp(path);
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(api.count(payRoute)).toBe(0);
  });

  it('"Já paguei" reconfere com a API, e só a resposta dela muda a tela', async () => {
    const user = userEvent.setup();
    let order = makeOrder({ payment: makePayment() });
    mockApi({
      [orderRoute]: () => ({ body: order }),
      [`POST /api/payments/${order.payment!.id}/sync`]: () => {
        order = makeOrder({ status: 'PAID', payment: makePayment({ status: 'SUCCEEDED' }) });
        return { body: order.payment };
      },
    });
    renderApp(path);
    await user.click(await screen.findByRole('button', { name: 'Já paguei, verificar agora' }));
    expect(await screen.findByRole('heading', { name: 'Pagamento aprovado' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toContain('Pagamento aprovado'));
  });

  it('mostra até quando o PIX vale e quanto tempo falta', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    mockApi({ [orderRoute]: { body: makeOrder({ payment: makePayment({ expiresAt }) }) } });
    renderApp(path);
    expect(await screen.findByRole('timer')).toHaveTextContent(/Pague até \d{2}:\d{2}\. Faltam (10:00|9:5\d)/);
  });

  it('PIX vencido: avisa que está conferindo e espera a API encerrar', async () => {
    const expiresAt = new Date(Date.now() - 1000).toISOString();
    const api = mockApi({ [orderRoute]: { body: makeOrder({ payment: makePayment({ expiresAt }) }) } });
    renderApp(path);
    expect(await screen.findByRole('timer')).toHaveTextContent('O prazo terminou');
    expect(api.count(payRoute)).toBe(0);
  });

  it('gateway fora do ar: explica que nada foi cobrado e permite tentar de novo', async () => {
    mockApi({ [orderRoute]: { body: base }, [payRoute]: apiError(502, 'PAYMENT_GATEWAY_ERROR', 'A gateway demorou demais.') });
    renderApp(path);
    expect(await screen.findByRole('heading', { name: 'Não foi possível gerar o PIX' })).toBeInTheDocument();
    expect(screen.getByText('A gateway demorou demais.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeEnabled();
  });

  it('pede confirmação antes de cancelar', async () => {
    const user = userEvent.setup();
    let order = makeOrder({ payment: makePayment() });
    const cancelRoute = `POST /api/orders/${order.id}/cancel`;
    const api = mockApi({
      [orderRoute]: () => ({ body: order }),
      [cancelRoute]: () => {
        order = makeOrder({ status: 'CANCELED', payment: makePayment({ status: 'CANCELED' }) });
        return { body: order };
      },
    });
    renderApp(path);
    await user.click(await screen.findByRole('button', { name: 'Cancelar pedido' }));
    expect(api.count(cancelRoute)).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Sim, cancelar pedido' }));
    expect(await screen.findByRole('heading', { name: 'Pedido cancelado' })).toBeInTheDocument();
  });

  it.each(['mock', 'juntosefaz'])('mostra o painel de simulação com a gateway %s', async (provider) => {
    mockApi({ [orderRoute]: { body: makeOrder({ payment: makePayment({ provider }) }) } });
    renderApp(path);
    expect(await screen.findByRole('heading', { name: 'Modo demonstração' })).toBeInTheDocument();
  });

  it('não mostra o painel de simulação com a Pagsmile', async () => {
    mockApi({ [orderRoute]: { body: makeOrder({ payment: makePayment() }) } });
    renderApp(path);
    await screen.findByLabelText('PIX copia e cola');
    expect(screen.queryByRole('heading', { name: 'Modo demonstração' })).not.toBeInTheDocument();
  });

  it('pedido inexistente', async () => {
    mockApi({ [orderRoute]: apiError(404, 'NOT_FOUND', 'Pedido não encontrado.') });
    renderApp(path);
    expect(await screen.findByText('Confira se o link está completo.')).toBeInTheDocument();
  });
});
