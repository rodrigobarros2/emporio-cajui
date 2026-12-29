import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JuntosSeFazGateway, mapJuntosSeFazStatus } from '../src/modules/payments/gateway/juntosefaz.js';
import { GatewayError } from '../src/shared/errors.js';
import { createOrder, createTestContext, startPayment, type TestContext } from './helpers.js';

/**
 * Servidor de staging falso, fiel à documentação: não guarda estado, a consulta
 * devolve sempre "pending" e cada ação devolve o próprio status. Não usa a rede.
 */
function fakeStaging(overrides: Record<string, () => Response> = {}) {
  const calls: Array<{ method: string; url: string; authorization: string; body: any }> = [];
  let created = 0;
  const fetchImpl = vi.fn(async (input: URL, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const authorization = (init.headers as Record<string, string>).Authorization!;
    calls.push({ method: init.method!, url: input.toString(), authorization, body });

    const [, id, action] = /\/payments(?:\/([^/]+))?(?:\/(\w+))?$/.exec(input.pathname)!;
    const override = overrides[action ?? (id ? 'get' : 'create')];
    if (override) return override();

    const common = { type: 'payments', environment: 'staging', simulated: true, created_at: '2026-12-28T12:00:00.000Z' };
    if (!id) {
      const newId = `payments_${++created}`;
      return json({ ...body, ...common, id: newId, status: 'pending', pix_code: `SIMULATED_PIX_NOT_PAYABLE_${newId}` }, 201);
    }
    const statuses: Record<string, string> = { approve: 'approved', decline: 'declined', expire: 'expired', cancel: 'cancelled' };
    return json({ ...body, ...common, id, status: action ? statuses[action] : 'pending' });
  });
  const gateway = new JuntosSeFazGateway({
    baseUrl: 'https://gateway.exemplo.com/gateway/api/v1',
    token: 'token-secreto',
    timeoutMs: 1000,
    fetch: fetchImpl as unknown as typeof fetch,
  });
  return { gateway, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const chargeInput = {
  outTradeNo: 'abc123',
  amountCents: 4270,
  subject: 'Pedido ABC',
  description: '2x Cajuína',
  notifyUrl: 'https://api.exemplo.com/webhook',
  returnUrl: 'https://loja.exemplo.com/pedidos/123',
  customer: { id: 'buyer-1', name: 'Maria da Silva', email: 'maria@example.com', phone: '89999991234', document: '52998224725' },
};
const ref = { outTradeNo: 'abc123', providerTradeNo: 'payments_1' };

describe('JuntosSeFazGateway', () => {
  it('cria a cobrança com Bearer token e sem dados pessoais do cliente', async () => {
    const { gateway, calls } = fakeStaging();
    const charge = await gateway.createPixCharge(chargeInput);

    expect(calls).toEqual([
      {
        method: 'POST',
        url: 'https://gateway.exemplo.com/gateway/api/v1/payments',
        authorization: 'Bearer token-secreto',
        body: { amount: 42.7, currency: 'BRL', method: 'pix', reference: 'abc123', description: 'Pedido ABC' },
      },
    ]);
    expect(charge).toMatchObject({
      providerTradeNo: 'payments_1',
      status: 'PENDING',
      pixCode: 'SIMULATED_PIX_NOT_PAYABLE_payments_1',
    });
  });

  it('consulta pelo id da gateway e simula chamando a ação correspondente', async () => {
    const { gateway, calls } = fakeStaging();
    expect((await gateway.getCharge(ref)).status).toBe('PENDING');
    expect((await gateway.simulate(ref, 'SUCCESS')).status).toBe('SUCCEEDED');
    expect((await gateway.simulate(ref, 'REFUSED')).status).toBe('FAILED');
    expect((await gateway.simulate(ref, 'EXPIRED')).status).toBe('EXPIRED');
    expect(calls.map(({ method, url }) => `${method} ${url.split('/v1/')[1]}`)).toEqual([
      'GET payments/payments_1',
      'POST payments/payments_1/approve',
      'POST payments/payments_1/decline',
      'POST payments/payments_1/expire',
    ]);
  });

  it('cancela a cobrança pela ação da API', async () => {
    const { gateway, calls } = fakeStaging();
    expect((await gateway.cancel(ref)).status).toBe('CANCELED');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://gateway.exemplo.com/gateway/api/v1/payments/payments_1/cancel',
    });
  });

  it('traduz erros sem expor o token', async () => {
    const { gateway } = fakeStaging({ create: () => json({ error: 'invalid_token' }, 401) });
    const error = (await gateway.createPixCharge(chargeInput).catch((caught: unknown) => caught)) as GatewayError;
    expect(error).toBeInstanceOf(GatewayError);
    expect(error.providerCode).toBe('invalid_token');
    expect(error.message).not.toContain('token-secreto');
  });

  it('recusa resposta sem código PIX ou sobre outra cobrança', async () => {
    const semPix = fakeStaging({ create: () => json({ id: 'payments_1', status: 'pending' }, 201) });
    await expect(semPix.gateway.createPixCharge(chargeInput)).rejects.toMatchObject({ providerCode: 'invalid-shape' });
    const outra = fakeStaging({ approve: () => json({ id: 'payments_9', status: 'approved' }) });
    await expect(outra.gateway.simulate(ref, 'SUCCESS')).rejects.toMatchObject({ providerCode: 'id-mismatch' });
  });

  it('status desconhecido não muda o pagamento', () => {
    expect(mapJuntosSeFazStatus('updated')).toBeNull();
  });
});

describe('fluxo completo com a Juntos Se Faz', () => {
  let ctx: TestContext;
  let failApprove = false;

  beforeEach(async () => {
    failApprove = false;
    const staging = fakeStaging();
    const simulate = staging.gateway.simulate.bind(staging.gateway);
    staging.gateway.simulate = async (...args) => {
      if (failApprove) throw new GatewayError('A gateway demorou demais.', 'timeout');
      return simulate(...args);
    };
    ctx = await createTestContext({}, staging.gateway);
  });
  afterEach(() => ctx.close());

  const pending = async () => {
    const order = (await createOrder(ctx.app)).response.json();
    const payment = (await startPayment(ctx.app, order.id)).json();
    return { order, payment };
  };
  const simulate = (id: string, outcome: string) =>
    ctx.app.inject({ method: 'POST', url: `/api/dev/payments/${id}/simulate`, payload: { outcome } });
  const orderStatus = async (id: string) => (await ctx.app.inject({ method: 'GET', url: `/api/orders/${id}` })).json().status;

  it('a consulta não aprova; a resposta da aprovação na gateway, sim', async () => {
    const { order, payment } = await pending();
    expect(payment).toMatchObject({ provider: 'juntosefaz', status: 'PENDING' });

    const synced = await ctx.app.inject({ method: 'POST', url: `/api/payments/${payment.id}/sync` });
    expect(synced.json().status).toBe('PENDING');

    expect((await simulate(payment.id, 'SUCCESS')).json().status).toBe('SUCCEEDED');
    expect(await orderStatus(order.id)).toBe('PAID');
    // Estado final: uma recusa posterior não desfaz a aprovação.
    expect((await simulate(payment.id, 'REFUSED')).json().status).toBe('SUCCEEDED');
  });

  it('recusa permite gerar um novo PIX', async () => {
    const { order, payment } = await pending();
    expect((await simulate(payment.id, 'REFUSED')).json().status).toBe('FAILED');
    expect((await startPayment(ctx.app, order.id)).statusCode).toBe(201);
  });

  it('se a gateway falha na aprovação, o pedido continua aguardando', async () => {
    const { order, payment } = await pending();
    failApprove = true;
    expect((await simulate(payment.id, 'SUCCESS')).statusCode).toBe(502);
    expect(await orderStatus(order.id)).toBe('AWAITING_PAYMENT');
  });
});
