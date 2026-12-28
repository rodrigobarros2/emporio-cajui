import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { webhookSecret, type Env } from '../config/env.js';
import type { OrdersService } from '../modules/orders/orders.service.js';
import { MockGateway } from '../modules/payments/gateway/mock.js';
import { pagsmileNotificationSchema, verifyPagsmileSignature } from '../modules/payments/gateway/pagsmile-webhook.js';
import type { PaymentGateway } from '../modules/payments/gateway/types.js';
import type { PaymentsService } from '../modules/payments/payments.service.js';
import type { ProductsService } from '../modules/products/products.service.js';
import { AppError } from '../shared/errors.js';
import {
  createOrderBodySchema,
  errorResponseSchema,
  idParamSchema,
  idempotencyHeaderSchema,
  listProductsQuerySchema,
  orderSchema,
  paymentSchema,
  productListSchema,
  productSchema,
  simulateBodySchema,
  toOrderDto,
  toPaymentDto,
  toProductDto,
} from './schemas.js';

export interface RouteDeps {
  env: Env;
  gateway: PaymentGateway;
  products: ProductsService;
  orders: OrdersService;
  payments: PaymentsService;
}

/**
 * Limite mais apertado para rotas que criam recursos ou chamam a gateway.
 * Nos testes automatizados o limite é desligado para não interferir na suíte.
 */
const limit = (env: Env, max: number): { rateLimit: false | { max: number; timeWindow: string } } => ({
  rateLimit: env.NODE_ENV === 'test' ? false : { max, timeWindow: '1 minute' },
});

export const productRoutes =
  ({ products }: RouteDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/products',
      {
        schema: {
          tags: ['Produtos'],
          summary: 'Lista produtos ativos, com busca, filtro por categoria e paginação',
          querystring: listProductsQuerySchema,
          response: { 200: productListSchema, 400: errorResponseSchema },
        },
      },
      async (request) => {
        const { page, pageSize, search, category } = request.query;
        const [{ items, total }, categories] = await Promise.all([
          products.list({ page, pageSize, search, category }),
          products.categories(),
        ]);
        return {
          data: items.map(toProductDto),
          meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)), categories },
        };
      },
    );

    app.get(
      '/products/:id',
      {
        schema: {
          tags: ['Produtos'],
          summary: 'Detalhe de um produto',
          params: idParamSchema,
          response: { 200: productSchema, 404: errorResponseSchema },
        },
      },
      async (request) => toProductDto(await products.getById(request.params.id)),
    );
  };

export const orderRoutes =
  ({ env, orders, payments }: RouteDeps): FastifyPluginAsyncZod =>
  async (app) => {
    const writeLimit = limit(env, 20);

    app.post(
      '/orders',
      {
        config: writeLimit,
        schema: {
          tags: ['Pedidos'],
          summary: 'Cria um pedido',
          description:
            'Os preços são calculados no servidor a partir do catálogo. Envie o header `Idempotency-Key` para que uma repetição da mesma requisição devolva o pedido já criado (resposta 200) em vez de criar outro.',
          headers: idempotencyHeaderSchema,
          body: createOrderBodySchema,
          response: {
            200: orderSchema.describe('Pedido já existia para esta Idempotency-Key'),
            201: orderSchema,
            400: errorResponseSchema,
            422: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const result = await orders.create(request.body, request.headers['idempotency-key']);
        const payment = result.created ? null : await payments.latestPaymentForOrder(result.order.id);
        return reply.status(result.created ? 201 : 200).send(toOrderDto(result.order, result.items, payment));
      },
    );

    app.get(
      '/orders/:id',
      {
        schema: {
          tags: ['Pedidos'],
          summary: 'Consulta um pedido e sua tentativa de pagamento mais recente',
          params: idParamSchema,
          response: { 200: orderSchema, 404: errorResponseSchema },
        },
      },
      async (request) => {
        const { order, items } = await orders.getById(request.params.id);
        return toOrderDto(order, items, await payments.latestPaymentForOrder(order.id));
      },
    );

    app.post(
      '/orders/:id/cancel',
      {
        config: writeLimit,
        schema: {
          tags: ['Pedidos'],
          summary: 'Cancela um pedido que ainda não foi pago',
          description:
            'Antes de cancelar, a API confere com a gateway se o pagamento não acabou de ser aprovado. Cancelar um pedido já cancelado devolve 200.',
          params: idParamSchema,
          response: { 200: orderSchema, 404: errorResponseSchema, 409: errorResponseSchema },
        },
      },
      async (request) => {
        const order = await payments.cancelOrder(request.params.id);
        const { items } = await orders.getById(order.id);
        return toOrderDto(order, items, await payments.latestPaymentForOrder(order.id));
      },
    );

    app.post(
      '/orders/:id/payments',
      {
        config: writeLimit,
        schema: {
          tags: ['Pagamentos'],
          summary: 'Inicia o pagamento PIX de um pedido',
          description:
            'Cria a cobrança na gateway e devolve o código PIX. É idempotente: se o pedido já tem uma cobrança em aberto, ela é devolvida com 200. Depois de uma falha ou expiração, chamar de novo cria uma nova tentativa.',
          params: idParamSchema,
          response: {
            200: paymentSchema.describe('Cobrança em aberto já existente'),
            201: paymentSchema,
            404: errorResponseSchema,
            409: errorResponseSchema,
            502: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const { payment, created } = await payments.startPayment(request.params.id);
        return reply.status(created ? 201 : 200).send(toPaymentDto(payment));
      },
    );
  };

export const paymentRoutes =
  ({ env, payments }: RouteDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      '/payments/:id',
      {
        schema: {
          tags: ['Pagamentos'],
          summary: 'Consulta o estado de um pagamento (leitura do banco, sem chamar a gateway)',
          params: idParamSchema,
          response: { 200: paymentSchema, 404: errorResponseSchema },
        },
      },
      async (request) => toPaymentDto(await payments.getPayment(request.params.id)),
    );

    app.post(
      '/payments/:id/sync',
      {
        config: limit(env, 30),
        schema: {
          tags: ['Pagamentos'],
          summary: 'Reconsulta o pagamento na gateway e atualiza o estado local',
          description:
            'Usado como reconciliação quando o webhook não chega (por exemplo, com a API em localhost). O status só muda com base na resposta da gateway, nunca em dados enviados pelo cliente. Consultas ao mesmo pagamento são espaçadas em 5 segundos.',
          params: idParamSchema,
          response: { 200: paymentSchema, 404: errorResponseSchema, 502: errorResponseSchema },
        },
      },
      async (request) => toPaymentDto(await payments.syncPayment(request.params.id)),
    );
  };

/**
 * Webhook da Pagsmile. Fica em um plugin próprio porque precisa do corpo bruto
 * (texto) para validar o HMAC; o parser de JSON é trocado apenas neste escopo.
 */
export const webhookRoutes =
  ({ env, payments }: RouteDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body));

    app.post(
      '/webhooks/pagsmile',
      {
        config: { rateLimit: false },
        schema: {
          tags: ['Webhooks'],
          summary: 'Recebe notificações de pagamento da Pagsmile',
          description:
            'Exige o header `Pagsmile-Signature: t=<unix>,v2=<hmac-sha256>` calculado sobre o corpo bruto. Notificações repetidas são reconhecidas e não alteram o estado duas vezes. Responde `{"result":"success"}`, como a Pagsmile espera.',
          headers: z.object({ 'pagsmile-signature': z.string().optional() }),
          body: z.string().describe('JSON da notificação (lido como texto para validar a assinatura)'),
          response: {
            200: z.object({ result: z.literal('success') }),
            400: errorResponseSchema,
            401: errorResponseSchema,
            503: errorResponseSchema,
          },
        },
      },
      async (request) => {
        const secret = webhookSecret(env);
        if (!secret) {
          throw new AppError(503, 'WEBHOOK_NOT_CONFIGURED', 'Webhook indisponível: segredo de assinatura não configurado.');
        }

        const check = verifyPagsmileSignature({
          rawBody: request.body,
          header: request.headers['pagsmile-signature'],
          secret,
          toleranceSeconds: env.WEBHOOK_TOLERANCE_SECONDS,
        });
        if (!check.valid) {
          request.log.warn({ reason: check.reason }, 'webhook com assinatura inválida');
          throw new AppError(401, 'INVALID_SIGNATURE', 'Assinatura do webhook inválida.');
        }

        let json: unknown;
        try {
          json = JSON.parse(request.body);
        } catch {
          throw new AppError(400, 'INVALID_PAYLOAD', 'Corpo do webhook não é um JSON válido.');
        }
        const notification = pagsmileNotificationSchema.safeParse(json);
        if (!notification.success) {
          throw new AppError(400, 'INVALID_PAYLOAD', 'Notificação em formato inesperado.');
        }

        const outcome = await payments.handleNotification(notification.data);
        request.log.info(
          { outcome, outTradeNo: notification.data.out_trade_no, status: notification.data.trade_status },
          'webhook processado',
        );
        return { result: 'success' as const };
      },
    );
  };

/**
 * Rotas de desenvolvimento. Só são registradas com PAYMENT_PROVIDER=mock e
 * fora de produção; não existem quando a gateway real está em uso.
 */
export const devRoutes =
  ({ gateway, payments }: RouteDeps): FastifyPluginAsyncZod =>
  async (app) => {
    if (!(gateway instanceof MockGateway)) return;

    app.post(
      '/dev/payments/:id/simulate',
      {
        schema: {
          tags: ['Desenvolvimento (mock)'],
          summary: 'Simula o resultado de um pagamento na gateway falsa',
          description: 'Disponível apenas com `PAYMENT_PROVIDER=mock`. Não existe na integração real.',
          params: idParamSchema,
          body: simulateBodySchema,
          response: { 200: paymentSchema, 404: errorResponseSchema },
        },
      },
      async (request) => {
        const payment = await payments.getPayment(request.params.id);
        gateway.simulate(payment.outTradeNo, request.body.outcome);
        return toPaymentDto(await payments.syncPayment(payment.id, { force: true }));
      },
    );
  };
