import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/app.js';
import { loadEnv, type Env } from '../src/config/env.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { MIGRATIONS_FOLDER } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { MockGateway } from '../src/modules/payments/gateway/mock.js';
import type { PaymentGateway } from '../src/modules/payments/gateway/types.js';
import type { PaymentsService } from '../src/modules/payments/payments.service.js';
import { signPagsmileBody } from '../src/modules/payments/gateway/pagsmile-webhook.js';

export const WEBHOOK_SECRET = 'segredo-de-teste';
export const APP_ID = '1600000000000001';

export const JWT_SECRET = 'segredo-jwt-apenas-para-testes-0123456789';
export const ADMIN = { email: 'admin@cajui.test', password: 'senha-de-teste-123' };

export interface InjectOptions {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
}

export interface InjectResponse {
  statusCode: number;
  body: string;
  json: () => any;
  headers: Headers;
}

/** Cliente HTTP mínimo dos testes: faz requisições reais contra a API em uma porta local. */
export interface TestApp {
  inject: (options: InjectOptions) => Promise<InjectResponse>;
}

export interface TestContext {
  app: TestApp;
  db: Db;
  gateway: MockGateway;
  payments: PaymentsService;
  /** Registros de log emitidos pela API (com LOG_LEVEL diferente de silent). */
  logs: Array<Record<string, any>>;
  env: Env;
  close: () => Promise<void>;
}

/**
 * Sobe a API inteira sobre um Postgres em memória (PGlite), com as migrations
 * reais e a gateway falsa (ou a informada em `customGateway`). Cada arquivo de
 * teste recebe um banco limpo.
 */
export async function createTestContext(
  envOverrides: Record<string, string> = {},
  customGateway?: PaymentGateway,
): Promise<TestContext> {
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as Db;
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await seed(db);

  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'pglite://memory',
    JWT_SECRET,
    PAYMENT_PROVIDER: 'mock',
    PAGSMILE_APP_ID: APP_ID,
    PAGSMILE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...envOverrides,
  });
  await new AuthService(db, JWT_SECRET).upsertAdmin(ADMIN.email, ADMIN.password);

  const gateway = new MockGateway();
  const logs: TestContext['logs'] = [];
  const { app: expressApp, payments } = buildApp({
    env,
    db,
    gateway: customGateway ?? gateway,
    logDestination: { write: (line) => void logs.push(JSON.parse(line)) },
  });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = expressApp.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const app: TestApp = {
    async inject({ method, url, headers = {}, payload }) {
      const isText = typeof payload === 'string';
      const response = await fetch(baseUrl + url, {
        method,
        headers: {
          ...(payload !== undefined && !isText ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: payload === undefined ? undefined : isText ? payload : JSON.stringify(payload),
      });
      const body = await response.text();
      return { statusCode: response.status, body, json: () => JSON.parse(body), headers: response.headers };
    },
  };

  return {
    app,
    db,
    gateway,
    payments,
    logs,
    env,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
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

export async function listProducts(app: TestApp) {
  const response = await app.inject({ method: 'GET', url: '/api/products?pageSize=50' });
  return response.json().data as Array<{ id: string; priceCents: number; name: string }>;
}

/** Cria um pedido com 2 unidades do primeiro produto e 1 do segundo. */
export async function createOrder(app: TestApp, headers: Record<string, string> = {}) {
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

export async function startPayment(app: TestApp, orderId: string) {
  return app.inject({ method: 'POST', url: `/api/orders/${orderId}/payments` });
}

/** Envia uma notificação assinada como a Pagsmile faria. */
export async function sendWebhook(
  app: TestApp,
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

/** Faz login como administrador e devolve o header Authorization pronto. */
export async function adminAuthHeader(app: TestApp): Promise<Record<string, string>> {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: ADMIN });
  return { authorization: `Bearer ${response.json().token}` };
}
