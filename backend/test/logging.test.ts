import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WEBHOOK_SECRET, adminAuthHeader, createOrder, createTestContext, sendWebhook, startPayment, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({ LOG_LEVEL: 'info' });
});
afterAll(() => ctx.close());

describe('logs', () => {
  it('ligam a mudança de estado do pagamento à requisição que a causou', async () => {
    const order = (await createOrder(ctx.app)).response.json();
    const response = await startPayment(ctx.app, order.id);
    const requestId = response.headers.get('x-request-id');
    expect(requestId).toBeTruthy();

    const change = ctx.logs.find((log) => log.msg === 'status do pagamento alterado' && log.orderId === order.id);
    expect(change).toMatchObject({ requestId, paymentId: response.json().id, from: 'INITIATED', to: 'PENDING' });

    const other = await ctx.app.inject({ method: 'GET', url: `/api/orders/${order.id}` });
    expect(other.headers.get('x-request-id')).not.toBe(requestId);
  });

  it('não registram token, assinatura, CPF nem segredos', async () => {
    const auth = await adminAuthHeader(ctx.app);
    await ctx.app.inject({ method: 'GET', url: '/api/admin/orders', headers: auth });
    await sendWebhook(ctx.app, { trade_no: 'X', out_trade_no: 'nao-existe', trade_status: 'SUCCESS' }, { signature: 'a'.repeat(64) });

    const everything = JSON.stringify(ctx.logs);
    expect(everything).toContain('/api/admin/orders');
    expect(everything).not.toContain(auth.authorization!.split(' ')[1]);
    expect(everything).not.toContain('a'.repeat(64));
    expect(everything).not.toContain('52998224725');
    expect(everything).not.toContain(WEBHOOK_SECRET);
  });
});
