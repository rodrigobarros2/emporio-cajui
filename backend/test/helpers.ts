import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv, type Env } from '../src/config/env.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { MockGateway } from '../src/modules/payments/gateway/mock.js';
import { signPagsmileBody } from '../src/modules/payments/gateway/pagsmile-webhook.js';

export const WEBHOOK_SECRET = 'segredo-de-teste';
export const APP_ID = '1600000000000001';

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  gateway: MockGateway;
  env: Env;
  close: () => Promise<void>;
}

/**
 * Sobe a API inteira sobre um Postgres em memória (PGlite), com as migrations
 * reais e a gateway falsa. Cada arquivo de teste recebe um banco limpo.
 */
export async function createTestContext(): Promise<TestContext> {
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as Db;
  await migrate(drizzle(client), { migrationsFolder: new URL('../drizzle', import.meta.url).pathname });
  await seed(db);

  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'pglite://memory',
    PAYMENT_PROVIDER: 'mock',
    PAGSMILE_APP_ID: APP_ID,
    PAGSMILE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  });
  const gateway = new MockGateway();
  const app = await buildApp({ env, db, gateway });
  await app.ready();

  return {
    app,
    db,
    gateway,
    env,
    close: async () => {
      await app.close();
      await client.close();
    },
  };
}

export const validCustomer = {
  name: 'Maria da Silva',
  email: 'Maria@Example.com',
  phone: '(89) 99999-1234',
  document: '529.982.247-25', // CPF de teste, matematicamente válido
};

export async function listProducts(app: FastifyInstance) {
  const response = await app.inject({ method: 'GET', url: '/api/products?pageSize=50' });
  return response.json().data as Array<{ id: string; priceCents: number; name: string }>;
}

/** Cria um pedido com 2 unidades do primeiro produto e 1 do segundo. */
export async function createOrder(app: FastifyInstance, headers: Record<string, string> = {}) {
  const [first, second] = await listProducts(app);
  const response = await app.inject({
    method: 'POST',
    url: '/api/orders',
    headers,
    payload: {
      customer: validCustomer,
      items: [
        { productId: first!.id, quantity: 2 },
        { productId: second!.id, quantity: 1 },
      ],
    },
  });
  return { response, expectedTotal: first!.priceCents * 2 + second!.priceCents };
}

export async function startPayment(app: FastifyInstance, orderId: string) {
  return app.inject({ method: 'POST', url: `/api/orders/${orderId}/payments` });
}

/** Envia uma notificação assinada como a Pagsmile faria. */
export async function sendWebhook(
  app: FastifyInstance,
  body: Record<string, unknown>,
  options: { secret?: string; timestamp?: number; signature?: string; omitHeader?: boolean } = {},
) {
  const rawBody = JSON.stringify(body);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = options.signature ?? signPagsmileBody(rawBody, options.secret ?? WEBHOOK_SECRET);
  return app.inject({
    method: 'POST',
    url: '/api/webhooks/pagsmile',
    headers: {
      'content-type': 'application/json',
      ...(options.omitHeader ? {} : { 'pagsmile-signature': `t=${timestamp},v2=${signature}` }),
    },
    payload: rawBody,
  });
}
