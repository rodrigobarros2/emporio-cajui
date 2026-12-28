import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Env } from './config/env.js';
import type { Db } from './db/client.js';
import { devRoutes, orderRoutes, paymentRoutes, productRoutes, webhookRoutes, type RouteDeps } from './http/routes.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { MockGateway } from './modules/payments/gateway/mock.js';
import { PagsmileGateway } from './modules/payments/gateway/pagsmile.js';
import type { PaymentGateway } from './modules/payments/gateway/types.js';
import { PaymentsService } from './modules/payments/payments.service.js';
import { ProductsService } from './modules/products/products.service.js';
import { AppError } from './shared/errors.js';

export interface AppOptions {
  env: Env;
  db: Db;
  /** Permite injetar outra gateway (usado nos testes). */
  gateway?: PaymentGateway;
}

export function createGateway(env: Env): PaymentGateway {
  if (env.PAYMENT_PROVIDER === 'mock') {
    if (env.NODE_ENV === 'production') {
      throw new Error('PAYMENT_PROVIDER=mock não pode ser usado em produção.');
    }
    return new MockGateway();
  }
  return new PagsmileGateway({
    baseUrl: env.PAGSMILE_BASE_URL,
    // A validação do env garante que existem quando o provedor é pagsmile.
    appId: env.PAGSMILE_APP_ID!,
    securityKey: env.PAGSMILE_SECURITY_KEY!,
    timeoutMs: env.PAGSMILE_TIMEOUT_MS,
  });
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { env, db } = options;
  const gateway = options.gateway ?? createGateway(env);

  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      // Logs estruturados (JSON). Nunca registram credenciais nem assinaturas.
      redact: ['req.headers.authorization', 'req.headers["pagsmile-signature"]', 'req.headers.cookie'],
    },
    // Atrás de proxy (Docker, deploy), usa o IP real do cliente no rate limit.
    trustProxy: true,
    bodyLimit: 100 * 1024,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, {
    // CSP relaxada apenas o necessário para a Swagger UI funcionar.
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'validator.swagger.io'],
      },
    },
  });
  await app.register(cors, {
    origin: env.FRONTEND_URL.split(',').map((origin) => origin.trim()),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Idempotency-Key'],
  });
  await app.register(rateLimit, {
    max: env.NODE_ENV === 'test' ? 10_000 : 120,
    timeWindow: '1 minute',
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Empório Cajuí API',
        description:
          'API REST de produtos, pedidos e pagamentos PIX (Pagsmile, ambiente sandbox). Valores monetários são sempre inteiros em centavos.',
        version: '1.0.0',
      },
      servers: [{ url: env.PUBLIC_API_URL }],
      tags: [
        { name: 'Produtos' },
        { name: 'Pedidos' },
        { name: 'Pagamentos' },
        { name: 'Webhooks' },
        { name: 'Infra' },
      ],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Dados inválidos. Confira os campos indicados.',
          details: error.validation.map((issue) => ({
            field: issue.instancePath.replace(/^\//, '').replaceAll('/', '.') || error.validationContext,
            message: issue.message,
          })),
        },
      });
    }

    if (error instanceof AppError) {
      if (error.statusCode >= 500) request.log.error({ err: error }, error.message);
      return reply.status(error.statusCode).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }

    if (isResponseSerializationError(error)) {
      request.log.error({ err: error }, 'resposta fora do contrato');
    } else if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      // Erros do próprio Fastify: JSON malformado, corpo grande demais, rate limit...
      return reply.status(error.statusCode).send({
        error: { code: error.code ?? 'BAD_REQUEST', message: error.message },
      });
    } else {
      request.log.error({ err: error }, 'erro não tratado');
    }

    // Nunca devolve detalhes internos (stack, SQL) para o cliente.
    return reply.status(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente novamente em instantes.' },
    });
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send({
      error: { code: 'ROUTE_NOT_FOUND', message: `Rota ${request.method} ${request.url} não existe.` },
    }),
  );

  const products = new ProductsService(db);
  const orders = new OrdersService(db, products);
  const payments = new PaymentsService({
    db,
    gateway,
    logger: app.log,
    publicApiUrl: env.PUBLIC_API_URL,
    expectedAppId: gateway.name === 'pagsmile' ? env.PAGSMILE_APP_ID : undefined,
  });
  const deps: RouteDeps = { env, gateway, products, orders, payments };

  app.get(
    '/health',
    {
      schema: {
        tags: ['Infra'],
        summary: 'Verifica se a API e o banco estão respondendo',
        response: {
          200: z.object({ status: z.literal('ok'), paymentProvider: z.string() }),
        },
      },
    },
    async () => {
      await db.execute('select 1');
      return { status: 'ok' as const, paymentProvider: gateway.name };
    },
  );

  await app.register(
    async (api) => {
      await api.register(productRoutes(deps));
      await api.register(orderRoutes(deps));
      await api.register(paymentRoutes(deps));
      await api.register(webhookRoutes(deps));
      await api.register(devRoutes(deps));
    },
    { prefix: '/api' },
  );

  return app;
}
