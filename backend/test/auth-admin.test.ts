import { eq } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { payments, users } from '../src/db/schema.js';
import { hashPassword, verifyPassword } from '../src/shared/password.js';
import {
  ADMIN,
  APP_ID,
  JWT_SECRET,
  adminAuthHeader,
  createOrder,
  createTestContext,
  sendWebhook,
  startPayment,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

const login = (payload: unknown) => ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload });

describe('senha', () => {
  it('gera hashes diferentes para a mesma senha e confere corretamente', async () => {
    const first = await hashPassword('uma-senha-qualquer');
    const second = await hashPassword('uma-senha-qualquer');
    expect(first).not.toBe(second); // salt por senha
    expect(first).not.toContain('uma-senha-qualquer');
    expect(await verifyPassword('uma-senha-qualquer', first)).toBe(true);
    expect(await verifyPassword('outra-senha', first)).toBe(false);
    expect(await verifyPassword('uma-senha-qualquer', 'formato-invalido')).toBe(false);
  });

  it('o banco guarda apenas o hash', async () => {
    const [admin] = await ctx.db.select().from(users).where(eq(users.email, ADMIN.email));
    expect(admin!.passwordHash).toMatch(/^scrypt\$/);
    expect(admin!.passwordHash).not.toContain(ADMIN.password);
  });
});

describe('login', () => {
  it('devolve um JWT para credenciais corretas, sem diferenciar maiúsculas no e-mail', async () => {
    const response = await login({ email: ADMIN.email.toUpperCase(), password: ADMIN.password });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.tokenType).toBe('Bearer');
    expect(body.expiresIn).toBe(7200);
    expect(body.user).toMatchObject({ email: ADMIN.email, role: 'admin' });
    expect(JSON.stringify(body)).not.toContain('scrypt');

    const payload = jwt.verify(body.token, JWT_SECRET) as jwt.JwtPayload;
    expect(payload.role).toBe('admin');
    expect(payload.exp! - payload.iat!).toBe(7200);
  });

  it('responde igual para senha errada e para e-mail inexistente', async () => {
    const wrongPassword = await login({ email: ADMIN.email, password: 'senha-errada-123' });
    const unknownEmail = await login({ email: 'ninguem@cajui.test', password: ADMIN.password });
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknownEmail.json());
    expect(wrongPassword.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('valida o formato da entrada', async () => {
    const response = await login({ email: 'nao-e-email' });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('autorização do painel', () => {
  const listOrders = (headers: Record<string, string> = {}) =>
    ctx.app.inject({ method: 'GET', url: '/api/admin/orders', headers });

  it('recusa requisição sem token, com esquema errado ou com token inválido', async () => {
    expect((await listOrders()).statusCode).toBe(401);
    expect((await listOrders({ authorization: 'Basic abc' })).statusCode).toBe(401);
    expect((await listOrders({ authorization: 'Bearer nao.e.um.jwt' })).statusCode).toBe(401);
  });

  it('recusa token assinado com outro segredo', async () => {
    const forged = jwt.sign({ role: 'admin' }, 'outro-segredo-qualquer-com-mais-de-32-chars', {
      subject: 'x',
      issuer: 'emporio-cajui',
    });
    const response = await listOrders({ authorization: `Bearer ${forged}` });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('recusa token sem assinatura (alg none)', async () => {
    const unsigned = jwt.sign({ role: 'admin' }, '', { algorithm: 'none', subject: 'x', issuer: 'emporio-cajui' });
    expect((await listOrders({ authorization: `Bearer ${unsigned}` })).statusCode).toBe(401);
  });

  it('recusa token expirado com código próprio', async () => {
    const expired = jwt.sign({ role: 'admin' }, JWT_SECRET, { subject: 'x', issuer: 'emporio-cajui', expiresIn: -10 });
    const response = await listOrders({ authorization: `Bearer ${expired}` });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('TOKEN_EXPIRED');
  });

  it('responde 403 para token válido de usuário que não é administrador', async () => {
    const customer = jwt.sign({ role: 'customer' }, JWT_SECRET, { subject: 'x', issuer: 'emporio-cajui', expiresIn: 60 });
    const response = await listOrders({ authorization: `Bearer ${customer}` });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });
});

describe('painel de pedidos', () => {
  it('lista pedidos com paginação, filtro por status e estado do pagamento', async () => {
    const headers = await adminAuthHeader(ctx.app);

    const paidOrder = (await createOrder(ctx.app)).response.json();
    const payment = (await startPayment(ctx.app, paidOrder.id)).json();
    const [row] = await ctx.db.select().from(payments).where(eq(payments.id, payment.id));
    await sendWebhook(ctx.app, {
      trade_no: row!.providerTradeNo,
      out_trade_no: row!.outTradeNo,
      app_id: APP_ID,
      trade_status: 'SUCCESS',
      amount: (row!.amountCents / 100).toFixed(2),
      currency: 'BRL',
    });
    const pendingOrder = (await createOrder(ctx.app)).response.json();

    const all = (await ctx.app.inject({ method: 'GET', url: '/api/admin/orders?pageSize=1', headers })).json();
    expect(all.meta).toMatchObject({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
    expect(all.data[0].id).toBe(pendingOrder.id); // mais recente primeiro

    const paid = (await ctx.app.inject({ method: 'GET', url: '/api/admin/orders?status=PAID', headers })).json();
    expect(paid.data).toHaveLength(1);
    expect(paid.data[0]).toMatchObject({ id: paidOrder.id, status: 'PAID', paymentStatus: 'SUCCEEDED', needsReview: false });

    const invalid = await ctx.app.inject({ method: 'GET', url: '/api/admin/orders?status=QUALQUER', headers });
    expect(invalid.statusCode).toBe(400);
  });

  it('mostra o histórico de eventos do pagamento e sinaliza o que precisa de revisão', async () => {
    const headers = await adminAuthHeader(ctx.app);
    const order = (await createOrder(ctx.app)).response.json();
    const payment = (await startPayment(ctx.app, order.id)).json();
    const [row] = await ctx.db.select().from(payments).where(eq(payments.id, payment.id));

    // Pedido cancelado e depois pago: caso que exige atenção de uma pessoa.
    await ctx.app.inject({ method: 'POST', url: `/api/orders/${order.id}/cancel` });
    await sendWebhook(ctx.app, {
      trade_no: row!.providerTradeNo,
      out_trade_no: row!.outTradeNo,
      app_id: APP_ID,
      trade_status: 'SUCCESS',
      amount: (row!.amountCents / 100).toFixed(2),
      currency: 'BRL',
    });

    const response = await ctx.app.inject({ method: 'GET', url: `/api/admin/orders/${order.id}`, headers });
    expect(response.statusCode).toBe(200);
    const detail = response.json();
    expect(detail.status).toBe('CANCELED');
    expect(detail.customer.document).toBe('***.982.247-**');
    expect(detail.payments[0]).toMatchObject({ status: 'CANCELED', needsReview: true });
    expect(detail.events.map((event: { outcome: string }) => event.outcome)).toEqual(['applied', 'applied', 'applied', 'rejected']);
    expect(detail.events.at(-1)).toMatchObject({ source: 'webhook', providerStatus: 'SUCCESS' });

    const list = (await ctx.app.inject({ method: 'GET', url: '/api/admin/orders?status=CANCELED', headers })).json();
    expect(list.data[0].needsReview).toBe(true);
  });

  it('responde 404 para pedido inexistente', async () => {
    const headers = await adminAuthHeader(ctx.app);
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/admin/orders/7b0e7a52-0000-4000-8000-000000000000',
      headers,
    });
    expect(response.statusCode).toBe(404);
  });
});
