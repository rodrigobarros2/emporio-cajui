import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { payments, type Payment } from '../src/db/schema.js';
import { startReconciler } from '../src/modules/payments/reconciler.js';
import { createOrder, createTestContext, startPayment, type TestContext } from './helpers.js';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
/** Cobrança que venceu há tantos minutos (validade de 30). */
const overdue = (minutes: number) => ({ createdAt: minutesAgo(minutes + 30), expiresAt: minutesAgo(minutes) });

describe('reconciliação automática', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestContext();
  });
  afterEach(() => ctx.close());

  const read = async (id: string) => (await ctx.db.select().from(payments).where(eq(payments.id, id)))[0]!;

  async function pendingPayment(changes: Partial<Payment> = {}) {
    const order = (await createOrder(ctx.app)).response.json();
    const { id } = (await startPayment(ctx.app, order.id)).json();
    if (Object.keys(changes).length > 0) await ctx.db.update(payments).set(changes).where(eq(payments.id, id));
    return { orderId: order.id as string, payment: await read(id) };
  }
  const orderStatus = async (id: string) => (await ctx.app.inject({ method: 'GET', url: `/api/orders/${id}` })).json().status;

  it('confirma o pagamento de quem pagou e fechou a página, sem webhook', async () => {
    const { orderId, payment } = await pendingPayment();
    ctx.gateway.setStatus(payment.outTradeNo, 'SUCCESS');

    expect(await ctx.payments.reconcile()).toEqual({ checked: 1, failed: 0 });
    expect(await orderStatus(orderId)).toBe('PAID');
    expect(await ctx.payments.reconcile()).toEqual({ checked: 0, failed: 0 });
  });

  it('respeita o intervalo entre consultas e desiste de cobranças antigas', async () => {
    await pendingPayment({ lastSyncedAt: new Date() }); // conferida agora
    await pendingPayment({ createdAt: minutesAgo(120), lastSyncedAt: minutesAgo(10) }); // depois de 1 h, só a cada 30 min
    await pendingPayment({ createdAt: minutesAgo(4 * 24 * 60) }); // mais de 3 dias
    expect((await ctx.payments.reconcile()).checked).toBe(0);

    await pendingPayment({ createdAt: minutesAgo(120), lastSyncedAt: minutesAgo(31) });
    expect((await ctx.payments.reconcile()).checked).toBe(1);
  });

  it('descobre pagamento feito depois do cancelamento e marca para revisão', async () => {
    const { orderId, payment } = await pendingPayment();
    await ctx.app.inject({ method: 'POST', url: `/api/orders/${orderId}/cancel` });
    ctx.gateway.setStatus(payment.outTradeNo, 'SUCCESS');
    await ctx.db.update(payments).set({ lastSyncedAt: minutesAgo(2) }).where(eq(payments.id, payment.id));

    await ctx.payments.reconcile();
    expect(await orderStatus(orderId)).toBe('CANCELED');
    expect((await read(payment.id)).needsReview).toBe(true);
  });

  it('expira o PIX vencido e libera um novo para o mesmo pedido', async () => {
    const { orderId, payment } = await pendingPayment(overdue(1));
    await ctx.payments.reconcile();
    expect((await read(payment.id)).status).toBe('EXPIRED');
    expect((await ctx.gateway.getCharge(payment)).status).toBe('CANCELED'); // o código antigo deixa de valer
    expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');

    const retry = await startPayment(ctx.app, orderId);
    expect(retry.statusCode).toBe(201);
    expect(new Date(retry.json().expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
  });

  it('não devolve um PIX vencido a quem pede para pagar, mesmo antes da reconciliação', async () => {
    const { orderId, payment } = await pendingPayment(overdue(1));
    const retry = await startPayment(ctx.app, orderId);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).not.toBe(payment.id);
    expect((await read(payment.id)).status).toBe('EXPIRED');
  });

  it('PIX pago no último minuto é aprovado, e não expirado', async () => {
    const { orderId, payment } = await pendingPayment(overdue(1));
    ctx.gateway.setStatus(payment.outTradeNo, 'SUCCESS');
    expect((await startPayment(ctx.app, orderId)).statusCode).toBe(409);
    expect(await orderStatus(orderId)).toBe('PAID');
  });

  it('pagamento de um PIX já expirado não reabre o pedido e fica marcado para revisão', async () => {
    const { orderId, payment } = await pendingPayment(overdue(1));
    await ctx.payments.reconcile();
    ctx.gateway.setStatus(payment.outTradeNo, 'SUCCESS');
    await ctx.db.update(payments).set({ lastSyncedAt: minutesAgo(2) }).where(eq(payments.id, payment.id));

    await ctx.payments.reconcile();
    expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');
    expect(await read(payment.id)).toMatchObject({ status: 'EXPIRED', needsReview: true });
  });

  it('com a gateway fora do ar, espera antes de expirar, mas não para sempre', async () => {
    const recent = await pendingPayment(overdue(5));
    const old = await pendingPayment(overdue(61));
    vi.spyOn(ctx.gateway, 'getCharge').mockRejectedValue(new Error('fora do ar'));
    await ctx.payments.reconcile();
    expect((await read(recent.payment.id)).status).toBe('PENDING');
    expect((await read(old.payment.id)).status).toBe('EXPIRED');
  });

  it('não simula aprovação de um PIX vencido', async () => {
    const { payment } = await pendingPayment(overdue(1));
    expect((await ctx.payments.simulatePayment(payment.id, 'SUCCESS')).status).toBe('EXPIRED');
  });

  it('encerra cobrança que nunca terminou de ser criada, liberando nova tentativa', async () => {
    const { orderId, payment } = await pendingPayment({ status: 'INITIATED', createdAt: minutesAgo(5) });
    await ctx.payments.reconcile();
    expect((await read(payment.id)).status).toBe('FAILED');
    expect((await startPayment(ctx.app, orderId)).statusCode).toBe(201);
  });

  it('falha da gateway em uma cobrança não impede as outras', async () => {
    const broken = await pendingPayment();
    const paid = await pendingPayment();
    ctx.gateway.setStatus(paid.payment.outTradeNo, 'SUCCESS');
    const original = ctx.gateway.getCharge.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, 'getCharge').mockImplementation(async (ref) => {
      if (ref.outTradeNo === broken.payment.outTradeNo) throw new Error('fora do ar');
      return original(ref);
    });

    expect(await ctx.payments.reconcile()).toEqual({ checked: 2, failed: 1 });
    expect(await orderStatus(paid.orderId)).toBe('PAID');
  });

  it('consultas simultâneas ao mesmo pagamento chamam a gateway uma vez só', async () => {
    const { payment } = await pendingPayment();
    const getCharge = vi.spyOn(ctx.gateway, 'getCharge');
    await Promise.all([1, 2, 3].map(() => ctx.payments.syncPayment(payment.id)));
    expect(getCharge).toHaveBeenCalledTimes(1);
  });
});

describe('agendamento da reconciliação', () => {
  const logger = pino({ level: 'silent' });
  afterEach(() => vi.useRealTimers());

  it('não sobrepõe rodadas e, ao parar, espera a rodada em andamento', async () => {
    vi.useFakeTimers();
    let finish = () => {};
    const reconcile = vi.fn(() => new Promise<{ checked: number; failed: number }>((resolve) => {
      finish = () => resolve({ checked: 0, failed: 0 });
    }));
    const stop = startReconciler({ payments: { reconcile }, logger, intervalSeconds: 1 });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(reconcile).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('fica desligado com intervalo 0', async () => {
    vi.useFakeTimers();
    const reconcile = vi.fn();
    startReconciler({ payments: { reconcile }, logger, intervalSeconds: 0 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reconcile).not.toHaveBeenCalled();
  });
});
