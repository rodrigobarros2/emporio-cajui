import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { paymentEvents, payments } from '../src/db/schema.js';
import { GatewayError } from '../src/shared/errors.js';
import {
  APP_ID,
  createOrder,
  createTestContext,
  listProducts,
  sendWebhook,
  startPayment,
  validCustomer,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

/** Cria pedido + cobrança PIX e devolve os dois. */
async function orderWithPendingPayment() {
  const { response } = await createOrder(ctx.app);
  const order = response.json();
  const payment = (await startPayment(ctx.app, order.id)).json();
  const [row] = await ctx.db.select().from(payments).where(eq(payments.id, payment.id));
  return { order, payment, row: row! };
}

const successNotification = (row: { outTradeNo: string; providerTradeNo: string | null; amountCents: number }) => ({
  trade_no: row.providerTradeNo,
  out_trade_no: row.outTradeNo,
  app_id: APP_ID,
  trade_status: 'SUCCESS',
  amount: (row.amountCents / 100).toFixed(2),
  currency: 'BRL',
  method: 'PIX',
  timestamp: Date.now(),
});

const getOrder = async (id: string) => (await ctx.app.inject({ method: 'GET', url: `/api/orders/${id}` })).json();
const getPayment = async (id: string) => (await ctx.app.inject({ method: 'GET', url: `/api/payments/${id}` })).json();

describe('produtos', () => {
  it('lista com paginação e categorias', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/products?page=1&pageSize=4' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.data).toHaveLength(4);
    expect(body.meta).toMatchObject({ page: 1, pageSize: 4, total: 9, totalPages: 3 });
    expect(body.meta.categories).toContain('Bebidas');
  });

  it('filtra por busca e por categoria', async () => {
    const search = (await ctx.app.inject({ method: 'GET', url: '/api/products?search=caju' })).json();
    expect(search.data.length).toBeGreaterThan(0);
    expect(search.data.every((p: { name: string; description: string }) => /caju/i.test(p.name + p.description))).toBe(true);

    const category = (await ctx.app.inject({ method: 'GET', url: '/api/products?category=Doces' })).json();
    expect(category.data).toHaveLength(2);
  });

  it('trata curingas da busca como texto', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/products?search=%25' });
    expect(response.json().data).toHaveLength(0);
  });

  it('valida parâmetros e responde 404 para produto inexistente', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/products?pageSize=500' })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/products/nao-e-uuid' })).statusCode).toBe(400);
    const missing = await ctx.app.inject({ method: 'GET', url: '/api/products/7b0e7a52-0000-4000-8000-000000000000' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
  });
});

describe('pedidos', () => {
  it('cria pedido calculando o total no servidor e sem expor o CPF', async () => {
    const { response, expectedTotal } = await createOrder(ctx.app);
    expect(response.statusCode).toBe(201);
    const order = response.json();
    expect(order.status).toBe('AWAITING_PAYMENT');
    expect(order.totalCents).toBe(expectedTotal);
    expect(order.items).toHaveLength(2);
    expect(order.customer).toEqual({ name: 'Maria da Silva', email: 'maria@example.com', document: '***.982.247-**' });
    expect(order.payment).toBeNull();
    expect(JSON.stringify(order)).not.toContain('52998224725');
  });

  it('ignora preço enviado pelo cliente', async () => {
    const [product] = await listProducts(ctx.app);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: { customer: validCustomer, items: [{ productId: product!.id, quantity: 1, priceCents: 1, unitPriceCents: 1 }] },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().totalCents).toBe(product!.priceCents);
  });

  it('recusa dados inválidos apontando os campos', async () => {
    const [product] = await listProducts(ctx.app);
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: {
        customer: { name: 'Maria', email: 'nao-e-email', phone: '123', document: '111.111.111-11' },
        items: [{ productId: product!.id, quantity: 0 }],
      },
    });
    expect(response.statusCode).toBe(400);
    const { error } = response.json();
    expect(error.code).toBe('VALIDATION_ERROR');
    const fields = error.details.map((detail: { field: string }) => detail.field);
    expect(fields).toEqual(
      expect.arrayContaining(['customer.name', 'customer.email', 'customer.phone', 'customer.document', 'items.0.quantity']),
    );
  });

  it('recusa carrinho vazio e produto inexistente', async () => {
    const empty = await ctx.app.inject({ method: 'POST', url: '/api/orders', payload: { customer: validCustomer, items: [] } });
    expect(empty.statusCode).toBe(400);

    const ghost = await ctx.app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: { customer: validCustomer, items: [{ productId: '7b0e7a52-0000-4000-8000-000000000000', quantity: 1 }] },
    });
    expect(ghost.statusCode).toBe(422);
    expect(ghost.json().error.code).toBe('PRODUCT_UNAVAILABLE');
  });

  it('com Idempotency-Key, repetir a requisição devolve o mesmo pedido', async () => {
    const headers = { 'idempotency-key': 'tentativa-0001' };
    const first = await createOrder(ctx.app, headers);
    const second = await createOrder(ctx.app, headers);
    expect(first.response.statusCode).toBe(201);
    expect(second.response.statusCode).toBe(200);
    expect(second.response.json().id).toBe(first.response.json().id);
  });

  it('recusa a mesma Idempotency-Key com dados diferentes', async () => {
    const headers = { 'idempotency-key': 'tentativa-alterada' };
    await createOrder(ctx.app, headers);
    const [product] = await listProducts(ctx.app);
    const changed = await ctx.app.inject({
      method: 'POST',
      url: '/api/orders',
      headers,
      payload: { customer: validCustomer, items: [{ productId: product!.id, quantity: 5 }] },
    });
    expect(changed.statusCode).toBe(422);
    expect(changed.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('com Idempotency-Key, requisições simultâneas criam um único pedido', async () => {
    const headers = { 'idempotency-key': 'tentativa-concorrente' };
    const responses = await Promise.all([createOrder(ctx.app, headers), createOrder(ctx.app, headers), createOrder(ctx.app, headers)]);
    const ids = new Set(responses.map(({ response }) => response.json().id));
    expect(ids.size).toBe(1);
    expect(responses.filter(({ response }) => response.statusCode === 201)).toHaveLength(1);
  });
});

describe('início do pagamento', () => {
  it('cria cobrança PIX pendente com código copia e cola', async () => {
    const { order, payment } = await orderWithPendingPayment();
    expect(payment.status).toBe('PENDING');
    expect(payment.amountCents).toBe(order.totalCents);
    expect(payment.pixCode).toMatch(/^000201/);
    expect(payment.provider).toBe('mock');
    expect((await getOrder(order.id)).payment.id).toBe(payment.id);
  });

  it('é idempotente: chamar de novo devolve a mesma cobrança', async () => {
    const { order, payment } = await orderWithPendingPayment();
    const again = await startPayment(ctx.app, order.id);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(payment.id);
  });

  it('chamadas simultâneas nunca criam duas cobranças em aberto', async () => {
    const { response } = await createOrder(ctx.app);
    const orderId = response.json().id;
    await Promise.all([startPayment(ctx.app, orderId), startPayment(ctx.app, orderId), startPayment(ctx.app, orderId)]);
    const rows = await ctx.db.select().from(payments).where(eq(payments.orderId, orderId));
    expect(rows.filter((row) => row.status === 'PENDING' || row.status === 'INITIATED')).toHaveLength(1);
  });

  it('quando a gateway falha, responde 502, registra a falha e permite tentar de novo', async () => {
    const { response } = await createOrder(ctx.app);
    const orderId = response.json().id;

    ctx.gateway.failNextCreateWith = 'A gateway de pagamento demorou demais para responder.';
    const failed = await startPayment(ctx.app, orderId);
    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.code).toBe('PAYMENT_GATEWAY_ERROR');

    const order = await getOrder(orderId);
    expect(order.status).toBe('AWAITING_PAYMENT');
    expect(order.payment.status).toBe('FAILED');
    expect(order.payment.failureReason).toContain('demorou demais');

    const retry = await startPayment(ctx.app, orderId);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().status).toBe('PENDING');
    expect(retry.json().id).not.toBe(order.payment.id);
  });

  it('responde 404 para pedido inexistente', async () => {
    const response = await startPayment(ctx.app, '7b0e7a52-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
  });
});

describe('dados de quem compra', () => {
  const send = async (changes: Partial<typeof validCustomer>) => {
    const [product] = await listProducts(ctx.app);
    return ctx.app.inject({
      method: 'POST',
      url: '/api/orders',
      payload: { customer: { ...validCustomer, ...changes }, items: [{ productId: product!.id, quantity: 1 }] },
    });
  };

  it.each(['00000000000', '(20) 99999-1234', '(89) 89999-1234', '(89) 9999-1234', '8999'])('recusa o telefone %s', async (phone) => {
    const response = await send({ phone });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.details[0].field).toBe('customer.phone');
  });

  it.each(['1 2', 'Maria', 'Maria 123', 'Maria -'])('recusa o nome "%s"', async (name) => {
    const response = await send({ name });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.details[0].field).toBe('customer.name');
  });

  it('aceita telefone fixo e nome com acento, apóstrofo e hífen', async () => {
    expect((await send({ phone: '(86) 3221-1234', name: "Antônia D'Ávila-Sá" })).statusCode).toBe(201);
  });
});

describe('webhook da gateway', () => {
  it('aprova o pagamento e marca o pedido como pago', async () => {
    const { order, payment, row } = await orderWithPendingPayment();

    const response = await sendWebhook(ctx.app, successNotification(row));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ result: 'success' });

    const paid = await getPayment(payment.id);
    expect(paid.status).toBe('SUCCEEDED');
    expect(paid.paidAt).not.toBeNull();
    expect(paid.pixCode).toBeNull(); // código não é mais exposto depois de pago

    const updated = await getOrder(order.id);
    expect(updated.status).toBe('PAID');
    expect(updated.paidAt).not.toBeNull();
  });

  it('recusa assinatura inválida, ausente ou feita com outro segredo, sem alterar nada', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    const body = successNotification(row);

    expect((await sendWebhook(ctx.app, body, { omitHeader: true })).statusCode).toBe(401);
    expect((await sendWebhook(ctx.app, body, { secret: 'segredo-errado' })).statusCode).toBe(401);
    expect((await sendWebhook(ctx.app, body, { signature: 'f'.repeat(64) })).statusCode).toBe(401);

    expect((await getPayment(payment.id)).status).toBe('PENDING');
    expect((await getOrder(order.id)).status).toBe('AWAITING_PAYMENT');
  });

  it('recusa notificação antiga reenviada (replay)', async () => {
    const { payment, row } = await orderWithPendingPayment();
    const oneHourAgo = Math.floor(Date.now() / 1000) - 3600;
    const response = await sendWebhook(ctx.app, successNotification(row), { timestamp: oneHourAgo });
    expect(response.statusCode).toBe(401);
    expect((await getPayment(payment.id)).status).toBe('PENDING');
  });

  it('não guarda os dados pessoais de quem pagou no histórico de eventos', async () => {
    const { payment, row } = await orderWithPendingPayment();
    await sendWebhook(ctx.app, {
      ...successNotification(row),
      channel_tracking_id: 'E123',
      user: { identify: { type: 'CPF', number: '52998224725' }, phone: '89999991234' },
      payer: { account: { number: '000123' }, bank: { bank_name: 'Banco X' } },
    });

    const events = await ctx.db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, payment.id));
    const webhook = events.find((event) => event.source === 'webhook')!;
    expect(webhook.outcome).toBe('applied');
    expect(webhook.payload).toMatchObject({ trade_status: 'SUCCESS', channel_tracking_id: 'E123' });
    expect(webhook.payload).not.toHaveProperty('user');
    expect(webhook.payload).not.toHaveProperty('payer');
  });

  it('não aprova quando o valor notificado difere do pedido', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    const response = await sendWebhook(ctx.app, { ...successNotification(row), amount: '0.01' });
    expect(response.statusCode).toBe(200); // recebida, mas não aplicada

    expect((await getPayment(payment.id)).status).toBe('PENDING');
    expect((await getOrder(order.id)).status).toBe('AWAITING_PAYMENT');
    const [flagged] = await ctx.db.select().from(payments).where(eq(payments.id, payment.id));
    expect(flagged!.needsReview).toBe(true);
  });

  it('aviso de estorno nunca aprova um pagamento, qualquer que seja o valor', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    const refundNotice = { ...successNotification(row), out_request_no: 'refund-1' };
    await sendWebhook(ctx.app, { ...refundNotice, amount: '0.01' });
    await sendWebhook(ctx.app, { ...refundNotice, out_request_no: 'refund-2' });

    expect((await getPayment(payment.id)).status).toBe('PENDING');
    expect((await getOrder(order.id)).status).toBe('AWAITING_PAYMENT');
  });

  it('aviso com valor errado não impede o aviso correto que chega depois', async () => {
    const { order, row } = await orderWithPendingPayment();
    await sendWebhook(ctx.app, { ...successNotification(row), amount: '0.01' });
    expect((await getOrder(order.id)).status).toBe('AWAITING_PAYMENT');

    await sendWebhook(ctx.app, successNotification(row));
    expect((await getOrder(order.id)).status).toBe('PAID');
  });

  it('não aprova sem valor, com app_id de outra loja ou com trade_no diferente', async () => {
    const { payment, row } = await orderWithPendingPayment();
    const base = successNotification(row);
    const { amount: _amount, ...withoutAmount } = base;

    await sendWebhook(ctx.app, withoutAmount);
    await sendWebhook(ctx.app, { ...base, app_id: '9999999999999999' });
    await sendWebhook(ctx.app, { ...base, trade_no: 'OUTRA-COBRANCA' });

    expect((await getPayment(payment.id)).status).toBe('PENDING');
    const events = await ctx.db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, payment.id));
    expect(events.filter((event) => event.outcome === 'rejected')).toHaveLength(3);
  });

  it('notificação repetida é processada uma única vez', async () => {
    const { payment, row } = await orderWithPendingPayment();
    const body = successNotification(row);

    await sendWebhook(ctx.app, body);
    const first = await getPayment(payment.id);
    const repeat = await sendWebhook(ctx.app, body);
    expect(repeat.statusCode).toBe(200);

    const second = await getPayment(payment.id);
    expect(second.paidAt).toBe(first.paidAt);
    expect(second.updatedAt).toBe(first.updatedAt);

    const events = await ctx.db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, payment.id));
    expect(events.filter((event) => event.source === 'webhook')).toHaveLength(1);
  });

  it('notificação atrasada não desfaz um pagamento aprovado', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    await sendWebhook(ctx.app, successNotification(row));
    await sendWebhook(ctx.app, { ...successNotification(row), trade_status: 'EXPIRED' });
    await sendWebhook(ctx.app, { ...successNotification(row), trade_status: 'REFUSED' });
    await sendWebhook(ctx.app, { ...successNotification(row), trade_status: 'PROCESSING' });

    expect((await getPayment(payment.id)).status).toBe('SUCCEEDED');
    expect((await getOrder(order.id)).status).toBe('PAID');
  });

  it('recusa e expiração liberam uma nova tentativa para o mesmo pedido', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    await sendWebhook(ctx.app, { ...successNotification(row), trade_status: 'REFUSED' });

    const refused = await getPayment(payment.id);
    expect(refused.status).toBe('FAILED');
    expect(refused.failureReason).toBeTruthy();
    expect((await getOrder(order.id)).status).toBe('AWAITING_PAYMENT');

    const retry = await startPayment(ctx.app, order.id);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).not.toBe(payment.id);
  });

  it('estorno de pagamento aprovado marca o pedido como estornado', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    await sendWebhook(ctx.app, successNotification(row));
    await sendWebhook(ctx.app, { ...successNotification(row), trade_status: 'REFUNDED', out_request_no: 'refund-1' });

    expect((await getPayment(payment.id)).status).toBe('REFUNDED');
    expect((await getOrder(order.id)).status).toBe('REFUNDED');
  });

  it('responde 200 para cobrança desconhecida e 400 para corpo inválido', async () => {
    const unknown = await sendWebhook(ctx.app, {
      trade_no: 'X',
      out_trade_no: 'nao-existe',
      trade_status: 'SUCCESS',
      amount: '1.00',
    });
    expect(unknown.statusCode).toBe(200);

    const invalid = await sendWebhook(ctx.app, { trade_status: 'SUCCESS' });
    expect(invalid.statusCode).toBe(400);
  });
});

describe('reconciliação pela consulta à gateway', () => {
  it('sync aprova o pagamento quando a gateway confirma', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    ctx.gateway.setStatus(row.outTradeNo, 'SUCCESS');

    const response = await ctx.app.inject({ method: 'POST', url: `/api/payments/${payment.id}/sync` });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('SUCCEEDED');
    expect((await getOrder(order.id)).status).toBe('PAID');
  });

  it('sync não muda nada enquanto a gateway diz que está pendente', async () => {
    const { payment } = await orderWithPendingPayment();
    const response = await ctx.app.inject({ method: 'POST', url: `/api/payments/${payment.id}/sync` });
    expect(response.json().status).toBe('PENDING');
  });

  it('o cliente não consegue aprovar um pagamento enviando status no corpo', async () => {
    const { payment } = await orderWithPendingPayment();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/payments/${payment.id}/sync`,
      payload: { status: 'SUCCEEDED', trade_status: 'SUCCESS' },
    });
    expect(response.json().status).toBe('PENDING');
  });

  it('rota de simulação (mock) cobre expiração', async () => {
    const { payment } = await orderWithPendingPayment();
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/dev/payments/${payment.id}/simulate`,
      payload: { outcome: 'EXPIRED' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('EXPIRED');
  });
});

describe('cancelamento', () => {
  afterEach(() => vi.restoreAllMocks());

  it('cancela pedido e cobrança em aberto; repetir é inofensivo', async () => {
    const { order, payment } = await orderWithPendingPayment();
    const response = await ctx.app.inject({ method: 'POST', url: `/api/orders/${order.id}/cancel` });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('CANCELED');
    expect(response.json().payment.status).toBe('CANCELED');
    expect((await getPayment(payment.id)).status).toBe('CANCELED');

    const again = await ctx.app.inject({ method: 'POST', url: `/api/orders/${order.id}/cancel` });
    expect(again.statusCode).toBe(200);
  });

  it('não cancela pedido já pago', async () => {
    const { order, row } = await orderWithPendingPayment();
    await sendWebhook(ctx.app, successNotification(row));
    const response = await ctx.app.inject({ method: 'POST', url: `/api/orders/${order.id}/cancel` });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('ORDER_NOT_CANCELABLE');
  });

  it('se a gateway já recebeu o dinheiro, o cancelamento vira pedido pago', async () => {
    const { order, row } = await orderWithPendingPayment();
    ctx.gateway.setStatus(row.outTradeNo, 'SUCCESS'); // pago, mas o webhook ainda não chegou

    const response = await ctx.app.inject({ method: 'POST', url: `/api/orders/${order.id}/cancel` });
    expect(response.statusCode).toBe(409);
    expect((await getOrder(order.id)).status).toBe('PAID');
  });

  it('pagamento confirmado depois do cancelamento não reabre o pedido e fica marcado para revisão', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    await ctx.app.inject({ method: 'POST', url: `/api/orders/${order.id}/cancel` });

    await sendWebhook(ctx.app, successNotification(row));

    expect((await getOrder(order.id)).status).toBe('CANCELED');
    const [flagged] = await ctx.db.select().from(payments).where(eq(payments.id, payment.id));
    expect(flagged!.status).toBe('CANCELED');
    expect(flagged!.needsReview).toBe(true);
  });

  const cancel = (orderId: string) => ctx.app.inject({ method: 'POST', url: `/api/orders/${orderId}/cancel` });
  const chargeStatus = async (row: { outTradeNo: string }) =>
    (await ctx.gateway.getCharge({ outTradeNo: row.outTradeNo, providerTradeNo: null })).status;
  /** Deixa a cobrança pronta para ser conferida de novo pela reconciliação. */
  const reconcileLater = async (id: string) => {
    await ctx.db.update(payments).set({ lastSyncedAt: new Date(Date.now() - 120_000) }).where(eq(payments.id, id));
    await ctx.payments.reconcile();
  };

  it('encerra a cobrança também na gateway, uma única vez', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    const spy = vi.spyOn(ctx.gateway, 'cancel');
    await cancel(order.id);
    expect(await chargeStatus(row)).toBe('CANCELED');

    // Mesmo que a gateway volte a dizer "em aberto", como faz um staging sem estado.
    ctx.gateway.setStatus(row.outTradeNo, 'PROCESSING');
    await reconcileLater(payment.id);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('se a gateway falha, o pedido é cancelado e a reconciliação encerra a cobrança depois', async () => {
    const { order, payment, row } = await orderWithPendingPayment();
    vi.spyOn(ctx.gateway, 'cancel').mockRejectedValueOnce(new GatewayError('A gateway demorou demais.', 'timeout'));

    expect((await cancel(order.id)).json().status).toBe('CANCELED');
    expect(await chargeStatus(row)).toBe('PENDING');

    await reconcileLater(payment.id);
    expect(await chargeStatus(row)).toBe('CANCELED');
    expect(await getPayment(payment.id)).toMatchObject({ status: 'CANCELED' });
  });

  it('pagamento aprovado na gateway entre a conferência e o cancelamento vence', async () => {
    const { order, row } = await orderWithPendingPayment();
    const original = ctx.gateway.cancel.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, 'cancel').mockImplementationOnce(async (ref) => {
      ctx.gateway.setStatus(row.outTradeNo, 'SUCCESS');
      return original(ref);
    });

    expect((await cancel(order.id)).statusCode).toBe(409);
    expect((await getOrder(order.id)).status).toBe('PAID');
  });

  it('aviso de pagamento que chega durante o cancelamento vence', async () => {
    const { order, row } = await orderWithPendingPayment();
    const original = ctx.gateway.cancel.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, 'cancel').mockImplementationOnce(async (ref) => {
      const snapshot = await original(ref);
      await sendWebhook(ctx.app, successNotification(row));
      return snapshot;
    });

    expect((await cancel(order.id)).statusCode).toBe(409);
    expect((await getOrder(order.id)).status).toBe('PAID');
  });

  it('cancelar enquanto a cobrança é criada não deixa um PIX válido para trás', async () => {
    const orderId = (await createOrder(ctx.app)).response.json().id;
    const original = ctx.gateway.createPixCharge.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, 'createPixCharge').mockImplementationOnce(async (input) => {
      const charge = await original(input);
      await cancel(orderId);
      return charge;
    });
    await startPayment(ctx.app, orderId);

    const [row] = await ctx.db.select().from(payments).where(eq(payments.orderId, orderId));
    expect(row).toMatchObject({ status: 'CANCELED', providerTradeNo: expect.any(String) });
    expect(await chargeStatus(row!)).toBe('CANCELED');
  });

  it('não permite pagar um pedido cancelado', async () => {
    const { response } = await createOrder(ctx.app);
    const orderId = response.json().id;
    await ctx.app.inject({ method: 'POST', url: `/api/orders/${orderId}/cancel` });

    const payment = await startPayment(ctx.app, orderId);
    expect(payment.statusCode).toBe(409);
    expect(payment.json().error.code).toBe('ORDER_NOT_PAYABLE');
  });
});

describe('infra', () => {
  it('health check e documentação OpenAPI respondem', async () => {
    const health = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(health.json()).toEqual({ status: 'ok', paymentProvider: 'mock' });

    const spec = (await ctx.app.inject({ method: 'GET', url: '/docs/json' })).json();
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining([
        '/api/products',
        '/api/orders',
        '/api/orders/{id}/payments',
        '/api/payments/{id}',
        '/api/payments/{id}/sync',
        '/api/webhooks/pagsmile',
      ]),
    );
  });

  it('erros seguem o formato padrão, inclusive rota inexistente e JSON malformado', async () => {
    const missing = await ctx.app.inject({ method: 'GET', url: '/api/nada' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('ROUTE_NOT_FOUND');

    const malformed = await ctx.app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { 'content-type': 'application/json' },
      payload: '{ isto não é json',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBeTruthy();
  });
});

it('explica em português o limite de quantidade', async () => {
  const [product] = await listProducts(ctx.app);
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/orders',
    payload: { customer: validCustomer, items: [{ productId: product!.id, quantity: 21 }] },
  });
  expect(response.json().error.details[0].message).toBe('A quantidade máxima por produto é 20');
});
