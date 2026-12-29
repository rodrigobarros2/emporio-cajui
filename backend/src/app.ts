import cors from 'cors';
import express, { Router, type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { resolve } from 'node:path';
import type { DestinationStream, Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { Env } from './config/env.js';
import type { Db } from './db/client.js';
import { RequestValidationError, buildOpenApiDocument, registerRoutes } from './http/route-kit.js';
import { storefront } from './http/storefront.js';
import {
  adminRoutes,
  authRoutes,
  devRoutes,
  orderRoutes,
  paymentRoutes,
  productRoutes,
  webhookRoutes,
  type RouteDeps,
} from './http/routes.js';
import { AdminService } from './modules/admin/admin.service.js';
import { AuthService } from './modules/auth/auth.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { JuntosSeFazGateway } from './modules/payments/gateway/juntosefaz.js';
import { MockGateway } from './modules/payments/gateway/mock.js';
import { PagsmileGateway } from './modules/payments/gateway/pagsmile.js';
import type { PaymentGateway } from './modules/payments/gateway/types.js';
import { PaymentsService } from './modules/payments/payments.service.js';
import { ProductsService } from './modules/products/products.service.js';
import { AppError } from './shared/errors.js';
import { createLogger } from './shared/logger.js';
import { REQUEST_ID_HEADER, requestContext } from './shared/request-context.js';

export interface AppOptions {
  env: Env;
  db: Db;
  /** Permite injetar outra gateway (usado nos testes). */
  gateway?: PaymentGateway;
  /** Para onde os logs vão. Padrão: saída do processo. */
  logDestination?: DestinationStream;
}

export interface BuiltApp {
  app: Express;
  logger: Logger;
  /** Exposto para a reconciliação periódica iniciada em server.ts. */
  payments: PaymentsService;
}

const API_PREFIX = '/api';

/** A validação do env garante que as credenciais do provedor escolhido existem. */
function createGateway(env: Env): PaymentGateway {
  if (env.PAYMENT_PROVIDER === 'mock') {
    if (env.NODE_ENV === 'production') {
      throw new Error('PAYMENT_PROVIDER=mock não pode ser usado em produção.');
    }
    return new MockGateway();
  }
  if (env.PAYMENT_PROVIDER === 'juntosefaz') {
    return new JuntosSeFazGateway({
      baseUrl: env.JUNTOSEFAZ_BASE_URL,
      token: env.JUNTOSEFAZ_TOKEN!,
      timeoutMs: env.GATEWAY_TIMEOUT_MS,
    });
  }
  return new PagsmileGateway({
    baseUrl: env.PAGSMILE_BASE_URL,
    appId: env.PAGSMILE_APP_ID!,
    securityKey: env.PAGSMILE_SECURITY_KEY!,
    timeoutMs: env.GATEWAY_TIMEOUT_MS,
    integration: env.PAGSMILE_INTEGRATION,
  });
}

/** Limite de requisições por IP. Nos testes automatizados fica desligado. */
function limiter(env: Env, max: number): RequestHandler {
  if (env.NODE_ENV === 'test') return (_req, _res, next) => next();
  return rateLimit({
    windowMs: 60_000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Muitas requisições em pouco tempo. Aguarde um minuto e tente de novo.' },
      });
    },
  });
}

/** Exige `Authorization: Bearer <jwt>` de um usuário com papel de administrador. */
function requireAdmin(auth: AuthService): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Faça login para continuar.');
    }
    const user = auth.verifyToken(token);
    if (user.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'Você não tem permissão para acessar este recurso.');
    }
    res.locals.user = user;
    next();
  };
}

export function buildApp(options: AppOptions): BuiltApp {
  const { env, db } = options;
  const gateway = options.gateway ?? createGateway(env);

  const logger = createLogger(env.LOG_LEVEL, options.logDestination);

  const products = new ProductsService(db);
  const orders = new OrdersService(db, products);
  const payments = new PaymentsService({
    db,
    gateway,
    logger,
    publicApiUrl: env.PUBLIC_API_URL,
    frontendUrl: env.FRONTEND_URL[0]!,
    expectedAppId: env.PAGSMILE_APP_ID,
    pixExpirationMinutes: env.PIX_EXPIRATION_MINUTES,
  });
  const auth = new AuthService(db, env.JWT_SECRET);
  const admin = new AdminService(db);

  const deps: RouteDeps = {
    env,
    gateway,
    products,
    orders,
    payments,
    auth,
    admin,
    guards: {
      writeLimit: limiter(env, 20),
      syncLimit: limiter(env, 30),
      loginLimit: limiter(env, 10),
      requireAdmin: requireAdmin(auth),
    },
  };

  const app = express();
  app.disable('x-powered-by');
  // Atrás de um load balancer, usa o IP real do cliente no limite de requisições.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  // Vem primeiro: todo log emitido durante a requisição leva o mesmo requestId.
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      // Só o necessário por requisição: headers completos poluem o log e podem trazer dados sensíveis.
      serializers: {
        req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      // O health check roda a cada poucos segundos e não diz nada quando dá certo.
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/health/live' },
    }),
  );
  app.use(
    helmet({
      // CSP relaxada apenas o necessário para a Swagger UI funcionar.
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          // A API roda em HTTP no ambiente local; forçar HTTPS quebraria a Swagger UI no Safari.
          upgradeInsecureRequests: null,
        },
      },
    }),
  );
  app.use(
    cors({
      origin: env.FRONTEND_URL,
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Idempotency-Key', 'Authorization'],
      exposedHeaders: [REQUEST_ID_HEADER],
    }),
  );

  const validateResponses = env.NODE_ENV === 'test';

  // 1) Webhook: corpo bruto como texto, sem limite de requisições (quem chama é a gateway).
  const webhookDefinitions = webhookRoutes(deps);
  const webhookRouter = Router();
  // O parser de texto vale só para /webhooks; as outras rotas seguem para o parser de JSON.
  webhookRouter.use('/webhooks', express.text({ type: () => true, limit: '100kb' }));
  registerRoutes(webhookRouter, webhookDefinitions, { validateResponses });
  app.use(API_PREFIX, webhookRouter);

  // 2) Demais rotas: JSON e limite global.
  const apiDefinitions = [
    ...productRoutes(deps),
    ...orderRoutes(deps),
    ...paymentRoutes(deps),
    ...authRoutes(deps),
    ...adminRoutes(deps),
    ...devRoutes(deps),
  ];
  const apiRouter = Router();
  apiRouter.use(limiter(env, 120));
  apiRouter.use(express.json({ limit: '100kb' }));
  registerRoutes(apiRouter, apiDefinitions, { validateResponses });
  app.use(API_PREFIX, apiRouter);

  // Só diz que o processo responde. Hospedagens que checam a cada poucos segundos usam
  // esta rota, para não manter acordado um banco que suspende quando fica ocioso (Neon).
  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/health', async (_req, res) => {
    try {
      await db.execute('select 1');
    } catch (cause) {
      logger.error({ err: cause }, 'health check: banco indisponível');
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Banco de dados indisponível.');
    }
    res.json({ status: 'ok', paymentProvider: gateway.name });
  });

  const openApiDocument = buildOpenApiDocument([...apiDefinitions, ...webhookDefinitions], {
    title: 'Empório Cajuí API',
    description:
      'API REST de produtos, pedidos e pagamentos PIX (gateways em ambiente de testes). Valores monetários são sempre inteiros em centavos.',
    version: '1.0.0',
    // Relativo: o "Try it out" chama a mesma origem em que a página foi aberta.
    serverUrl: '/',
    basePath: API_PREFIX,
  });
  app.get('/docs/json', (_req, res) => {
    res.json(openApiDocument);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument, { customSiteTitle: 'Empório Cajuí API' }));

  if (env.STOREFRONT_DIR) app.use(storefront(resolve(env.STOREFRONT_DIR)));

  app.use((req, res) => {
    res.status(404).json({
      error: { code: 'ROUTE_NOT_FOUND', message: `Rota ${req.method} ${req.path} não existe.` },
    });
  });

  const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
    if (error instanceof RequestValidationError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Dados inválidos. Confira os campos indicados.',
          details: error.issues.map((issue) => ({
            field: issue.path.join('.') || error.location,
            message: issue.message,
          })),
        },
      });
      return;
    }

    if (error instanceof AppError) {
      if (error.statusCode >= 500) req.log.error({ err: error }, error.message);
      res.status(error.statusCode).json({
        error: { code: error.code, message: error.message, details: error.details },
      });
      return;
    }

    // Erros do parser de corpo do Express: JSON malformado ou grande demais.
    const type = (error as { type?: string }).type;
    if (type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'O corpo da requisição não é um JSON válido.' } });
      return;
    }
    if (type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'O corpo da requisição é grande demais.' } });
      return;
    }

    // Qualquer outra coisa é erro nosso: registra tudo no log e não devolve
    // detalhes internos (stack, SQL) para o cliente.
    req.log.error({ err: error }, 'erro não tratado');
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente novamente em instantes.' },
    });
  };
  app.use(errorHandler);

  return { app, logger, payments };
}
