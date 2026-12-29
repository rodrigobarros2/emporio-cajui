import type { RequestHandler } from 'express';
import { z } from 'zod';
import { webhookSecret, type Env } from '../config/env.js';
import type { AdminService } from '../modules/admin/admin.service.js';
import type { AuthService } from '../modules/auth/auth.service.js';
import type { OrdersService } from '../modules/orders/orders.service.js';
import { pagsmileNotificationSchema, verifyPagsmileSignature } from '../modules/payments/gateway/pagsmile-webhook.js';
import type { PaymentGateway } from '../modules/payments/gateway/types.js';
import type { PaymentsService } from '../modules/payments/payments.service.js';
import type { ProductsService } from '../modules/products/products.service.js';
import { AppError } from '../shared/errors.js';
import { route, type RouteDefinition } from './route-kit.js';
import {
  adminListOrdersQuerySchema,
  adminOrderDetailSchema,
  adminOrderListSchema,
  createOrderBodySchema,
  errorResponseSchema,
  idParamSchema,
  idempotencyHeaderSchema,
  listProductsQuerySchema,
  loginBodySchema,
  loginResponseSchema,
  orderSchema,
  paymentSchema,
  productListSchema,
  productSchema,
  simulateBodySchema,
  toAdminOrderDetailDto,
  toAdminOrderSummaryDto,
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
  auth: AuthService;
  admin: AdminService;
  /** Middlewares prontos, criados em app.ts. */
  guards: {
    /** Limite para rotas que criam recursos ou chamam a gateway. */
    writeLimit: RequestHandler;
    /** Limite para a reconsulta de pagamento. */
    syncLimit: RequestHandler;
    /** Limite contra tentativa e erro de senha. */
    loginLimit: RequestHandler;
    /** Exige token válido de administrador. */
    requireAdmin: RequestHandler;
  };
}

const error = (description: string) => ({ description, schema: errorResponseSchema });

export function productRoutes({ products }: RouteDeps): RouteDefinition[] {
  return [
    route({
      method: 'get',
      path: '/products',
      tags: ['Produtos'],
      summary: 'Lista produtos ativos, com busca, filtro por categoria e paginação',
      query: listProductsQuerySchema,
      responses: { 200: { description: 'Página de produtos', schema: productListSchema }, 400: error('Parâmetros inválidos') },
      handler: async ({ query }) => {
        const { page, pageSize, search, category } = query;
        const [{ items, total }, categories] = await Promise.all([
          products.list({ page, pageSize, search, category }),
          products.categories(),
        ]);
        return {
          body: {
            data: items.map(toProductDto),
            meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)), categories },
          },
        };
      },
    }),
    route({
      method: 'get',
      path: '/products/:id',
      tags: ['Produtos'],
      summary: 'Detalhe de um produto',
      params: idParamSchema,
      responses: { 200: { description: 'Produto', schema: productSchema }, 404: error('Produto não encontrado') },
      handler: async ({ params }) => ({ body: toProductDto(await products.getById(params.id)) }),
    }),
  ];
}

export function orderRoutes({ orders, payments, guards }: RouteDeps): RouteDefinition[] {
  return [
    route({
      method: 'post',
      path: '/orders',
      tags: ['Pedidos'],
      summary: 'Cria um pedido',
      description:
        'Os preços são calculados no servidor a partir do catálogo. Envie o header `Idempotency-Key` para que uma repetição da mesma requisição devolva o pedido já criado (resposta 200) em vez de criar outro.',
      middlewares: [guards.writeLimit],
      headers: idempotencyHeaderSchema,
      body: createOrderBodySchema,
      responses: {
        200: { description: 'Pedido já existia para esta Idempotency-Key', schema: orderSchema },
        201: { description: 'Pedido criado', schema: orderSchema },
        400: error('Dados inválidos'),
        422: error('Produto indisponível, total fora do limite ou Idempotency-Key reutilizada com outros dados'),
      },
      handler: async ({ body, headers }) => {
        const result = await orders.create(body, headers['idempotency-key']);
        const payment = result.created ? null : await payments.latestPaymentForOrder(result.order.id);
        return { status: result.created ? 201 : 200, body: toOrderDto(result.order, result.items, payment) };
      },
    }),
    route({
      method: 'get',
      path: '/orders/:id',
      tags: ['Pedidos'],
      summary: 'Consulta um pedido e sua tentativa de pagamento mais recente',
      params: idParamSchema,
      responses: { 200: { description: 'Pedido', schema: orderSchema }, 404: error('Pedido não encontrado') },
      handler: async ({ params }) => {
        const { order, items } = await orders.getById(params.id);
        return { body: toOrderDto(order, items, await payments.latestPaymentForOrder(order.id)) };
      },
    }),
    route({
      method: 'post',
      path: '/orders/:id/cancel',
      tags: ['Pedidos'],
      summary: 'Cancela um pedido que ainda não foi pago',
      description:
        'Antes de cancelar, a API confere com a gateway se o pagamento não acabou de ser aprovado e pede que ela encerre a cobrança. Cancelar um pedido já cancelado devolve 200.',
      middlewares: [guards.writeLimit],
      params: idParamSchema,
      responses: {
        200: { description: 'Pedido cancelado', schema: orderSchema },
        404: error('Pedido não encontrado'),
        409: error('O pedido já foi pago'),
      },
      handler: async ({ params }) => {
        const order = await payments.cancelOrder(params.id);
        const { items } = await orders.getById(order.id);
        return { body: toOrderDto(order, items, await payments.latestPaymentForOrder(order.id)) };
      },
    }),
    route({
      method: 'post',
      path: '/orders/:id/payments',
      tags: ['Pagamentos'],
      summary: 'Inicia o pagamento PIX de um pedido',
      description:
        'Cria a cobrança na gateway e devolve o código PIX. É idempotente: se o pedido já tem uma cobrança em aberto, ela é devolvida com 200. Depois de uma falha ou expiração, chamar de novo cria uma nova tentativa.',
      middlewares: [guards.writeLimit],
      params: idParamSchema,
      responses: {
        200: { description: 'Cobrança em aberto já existente', schema: paymentSchema },
        201: { description: 'Cobrança criada', schema: paymentSchema },
        404: error('Pedido não encontrado'),
        409: error('O pedido não está aguardando pagamento'),
        502: error('A gateway falhou'),
      },
      handler: async ({ params }) => {
        const { payment, created } = await payments.startPayment(params.id);
        return { status: created ? 201 : 200, body: toPaymentDto(payment) };
      },
    }),
  ];
}

export function paymentRoutes({ payments, guards }: RouteDeps): RouteDefinition[] {
  return [
    route({
      method: 'get',
      path: '/payments/:id',
      tags: ['Pagamentos'],
      summary: 'Consulta o estado de um pagamento (leitura do banco, sem chamar a gateway)',
      params: idParamSchema,
      responses: { 200: { description: 'Pagamento', schema: paymentSchema }, 404: error('Pagamento não encontrado') },
      handler: async ({ params }) => ({ body: toPaymentDto(await payments.getPayment(params.id)) }),
    }),
    route({
      method: 'post',
      path: '/payments/:id/sync',
      tags: ['Pagamentos'],
      summary: 'Reconsulta o pagamento na gateway e atualiza o estado local',
      description:
        'Usado como reconciliação quando o webhook não chega (por exemplo, com a API em localhost). O status só muda com base na resposta da gateway, nunca em dados enviados pelo cliente. Consultas ao mesmo pagamento são espaçadas em 5 segundos.',
      middlewares: [guards.syncLimit],
      params: idParamSchema,
      responses: {
        200: { description: 'Pagamento atualizado', schema: paymentSchema },
        404: error('Pagamento não encontrado'),
        502: error('A gateway falhou'),
      },
      handler: async ({ params }) => ({ body: toPaymentDto(await payments.syncPayment(params.id)) }),
    }),
  ];
}

/**
 * Webhook da Pagsmile. Esta rota é montada ANTES do parser de JSON e recebe o
 * corpo como texto, porque o HMAC é calculado sobre os bytes exatos enviados.
 */
export function webhookRoutes({ env, payments }: RouteDeps): RouteDefinition[] {
  return [
    route({
      method: 'post',
      path: '/webhooks/pagsmile',
      tags: ['Webhooks'],
      summary: 'Recebe notificações de pagamento da Pagsmile',
      description:
        'Exige o header `Pagsmile-Signature: t=<unix>,v2=<hmac-sha256>` calculado sobre o corpo bruto. Notificações repetidas são reconhecidas e não alteram o estado duas vezes. Responde `{"result":"success"}`, como a Pagsmile espera.',
      headers: z.object({ 'pagsmile-signature': z.string().optional() }),
      responses: {
        200: { description: 'Notificação recebida', schema: z.object({ result: z.literal('success') }) },
        400: error('Corpo inválido'),
        401: error('Assinatura inválida'),
        503: error('Segredo de assinatura não configurado'),
      },
      handler: async ({ headers, req }) => {
        const secret = webhookSecret(env);
        if (!secret) {
          throw new AppError(503, 'WEBHOOK_NOT_CONFIGURED', 'Webhook indisponível: segredo de assinatura não configurado.');
        }

        const rawBody = typeof req.body === 'string' ? req.body : '';
        const check = verifyPagsmileSignature({
          rawBody,
          header: headers['pagsmile-signature'],
          secret,
          toleranceSeconds: env.WEBHOOK_TOLERANCE_SECONDS,
        });
        if (!check.valid) {
          req.log.warn({ reason: check.reason }, 'webhook com assinatura inválida');
          throw new AppError(401, 'INVALID_SIGNATURE', 'Assinatura do webhook inválida.');
        }

        let json: unknown;
        try {
          json = JSON.parse(rawBody);
        } catch {
          throw new AppError(400, 'INVALID_PAYLOAD', 'Corpo do webhook não é um JSON válido.');
        }
        const notification = pagsmileNotificationSchema.safeParse(json);
        if (!notification.success) {
          throw new AppError(400, 'INVALID_PAYLOAD', 'Notificação em formato inesperado.');
        }

        const outcome = await payments.handleNotification(notification.data);
        req.log.info(
          { outcome, outTradeNo: notification.data.out_trade_no, status: notification.data.trade_status },
          'webhook processado',
        );
        return { body: { result: 'success' as const } };
      },
    }),
  ];
}

export function authRoutes({ auth, guards }: RouteDeps): RouteDefinition[] {
  return [
    route({
      method: 'post',
      path: '/auth/login',
      tags: ['Autenticação'],
      summary: 'Login do painel administrativo',
      description: 'Devolve um JWT válido por 2 horas. A mensagem de erro é a mesma para e-mail inexistente e senha incorreta.',
      middlewares: [guards.loginLimit],
      body: loginBodySchema,
      responses: {
        200: { description: 'Autenticado', schema: loginResponseSchema },
        400: error('Dados inválidos'),
        401: error('E-mail ou senha incorretos'),
        429: error('Muitas tentativas'),
      },
      handler: async ({ body }) => {
        const { token, expiresIn, user } = await auth.login(body.email, body.password);
        return { body: { token, tokenType: 'Bearer' as const, expiresIn, user } };
      },
    }),
  ];
}

export function adminRoutes({ admin, guards }: RouteDeps): RouteDefinition[] {
  return [
    route({
      method: 'get',
      path: '/admin/orders',
      tags: ['Administração'],
      summary: 'Lista todos os pedidos, do mais recente para o mais antigo',
      secured: true,
      middlewares: [guards.requireAdmin],
      query: adminListOrdersQuerySchema,
      responses: {
        200: { description: 'Página de pedidos', schema: adminOrderListSchema },
        401: error('Token ausente, inválido ou expirado'),
        403: error('Usuário sem permissão'),
      },
      handler: async ({ query }) => {
        const { items, total } = await admin.listOrders(query);
        return {
          body: {
            data: items.map(toAdminOrderSummaryDto),
            meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
          },
        };
      },
    }),
    route({
      method: 'get',
      path: '/admin/orders/:id',
      tags: ['Administração'],
      summary: 'Pedido completo: tentativas de pagamento e histórico de eventos',
      secured: true,
      middlewares: [guards.requireAdmin],
      params: idParamSchema,
      responses: {
        200: { description: 'Pedido', schema: adminOrderDetailSchema },
        401: error('Token ausente, inválido ou expirado'),
        403: error('Usuário sem permissão'),
        404: error('Pedido não encontrado'),
      },
      handler: async ({ params }) => ({ body: toAdminOrderDetailDto(await admin.getOrderDetail(params.id)) }),
    }),
  ];
}

/**
 * Rota de simulação. Só é registrada quando a gateway em uso é de testes e o PIX
 * dela não pode ser pago (`juntosefaz` e `mock`); com a Pagsmile ela não existe.
 */
export function devRoutes({ gateway, payments, guards }: RouteDeps): RouteDefinition[] {
  if (!gateway.simulate) return [];
  return [
    route({
      method: 'post',
      path: '/dev/payments/:id/simulate',
      tags: ['Simulação (gateway de testes)'],
      summary: 'Simula o resultado de um pagamento',
      description: 
        'Disponível com `PAYMENT_PROVIDER=juntosefaz` ou `mock`, cujo PIX não pode ser pago. O backend pede o resultado à gateway e aplica a resposta dela. Não existe com a Pagsmile.',
      // É pública e cada chamada vai até a gateway: sem limite, serviria para esgotar a cota da loja lá.
      middlewares: [guards.syncLimit],
      params: idParamSchema,
      body: simulateBodySchema,
      responses: { 200: { description: 'Pagamento atualizado', schema: paymentSchema }, 404: error('Pagamento não encontrado'), 409: error('Pagamento criado em outra gateway'), 429: error('Muitas requisições'), 502: error('Falha na gateway') },
      handler: async ({ params, body }) => ({ body: toPaymentDto(await payments.simulatePayment(params.id, body.outcome)) }),
    }),
  ];
}
