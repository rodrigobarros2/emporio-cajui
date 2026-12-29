import { z } from 'zod';
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type Order,
  type OrderItem,
  type Payment,
  type PaymentEvent,
  type Product,
} from '../db/schema.js';
import type { AdminOrderDetail, AdminOrderSummary } from '../modules/admin/admin.service.js';
import { SIMULATED_OUTCOMES } from '../modules/payments/gateway/types.js';
import { shortCode } from '../modules/payments/payments.service.js';
import { isValidCpf, maskCpf, onlyDigits } from '../shared/cpf.js';
import { hasNameAndSurname, isValidPhone } from '../shared/contact.js';

// O Express entrega os headers em minúsculas; os esquemas de header seguem isso.

// ----------------------------------------------------------------------------
// Entrada
// ----------------------------------------------------------------------------

export const idParamSchema = z.object({ id: z.uuid({ error: 'id inválido' }) });

export const listProductsQuerySchema = z.object({
  search: z.string().trim().max(80).optional().describe('Busca por nome ou descrição'),
  category: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});

export const createOrderBodySchema = z.object({
  customer: z.object({
    name: z
      .string()
      .trim()
      .min(3, 'Informe o nome completo')
      .max(120)
      .refine((name) => !/\d/.test(name), 'O nome não pode ter números')
      .refine(hasNameAndSurname, 'Informe nome e sobrenome'),
    email: z.email('E-mail inválido').max(160).transform((email) => email.toLowerCase()),
    phone: z
      .string()
      .transform(onlyDigits)
      .refine(isValidPhone, 'Telefone inválido. Informe DDD e número'),
    document: z
      .string()
      .transform(onlyDigits)
      .refine(isValidCpf, 'CPF inválido')
      .describe('CPF, com ou sem máscara'),
  }),
  items: z
    .array(
      z.object({
        productId: z.uuid({ error: 'productId inválido' }),
        quantity: z.number().int().min(1).max(20, 'A quantidade máxima por produto é 20'),
      }),
    )
    .min(1, 'O pedido precisa de ao menos um item')
    .max(30),
});

export const idempotencyHeaderSchema = z.object({
  'idempotency-key': z
    .string()
    .min(8)
    .max(100)
    .regex(/^[\w.:-]+$/, 'Use apenas letras, números, ".", "_", ":" e "-"')
    .optional()
    .describe('Chave única da tentativa. Repetir a requisição com a mesma chave não cria outro pedido.'),
});

export const simulateBodySchema = z.object({
  outcome: z.enum(SIMULATED_OUTCOMES).describe('Resultado a simular na gateway de testes'),
});

export const loginBodySchema = z.object({
  email: z.email('E-mail inválido').max(160),
  password: z.string().min(1, 'Informe a senha').max(200),
});

export const adminListOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// ----------------------------------------------------------------------------
// Saída
// ----------------------------------------------------------------------------

export const errorResponseSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  })
  .describe('Formato padrão de erro');

export const productSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.string(),
  priceCents: z.number().int().describe('Preço em centavos'),
  imageUrl: z.string().describe('Caminho da imagem, relativo ao endereço da loja'),
  accentColor: z.string(),
});

export const productListSchema = z.object({
  data: z.array(productSchema),
  meta: z.object({
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
    totalPages: z.number().int(),
    categories: z.array(z.string()),
  }),
});

export const paymentSchema = z.object({
  id: z.uuid(),
  orderId: z.uuid(),
  provider: z.string().describe('juntosefaz, pagsmile ou mock'),
  method: z.string(),
  status: z.enum(PAYMENT_STATUSES),
  amountCents: z.number().int(),
  pixCode: z.string().nullable().describe('Código PIX "copia e cola"'),
  pixQrImage: z.string().nullable().describe('Imagem do QR code fornecida pela gateway, se houver'),
  payUrl: z.string().nullable(),
  failureReason: z.string().nullable(),
  paidAt: z.string().nullable(),
  expiresAt: z.string().describe('Até quando o PIX pode ser pago'),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const orderSchema = z.object({
  id: z.uuid(),
  code: z.string().describe('Código curto para exibição'),
  status: z.enum(ORDER_STATUSES),
  totalCents: z.number().int(),
  customer: z.object({
    name: z.string(),
    email: z.string(),
    document: z.string().describe('CPF mascarado'),
  }),
  items: z.array(
    z.object({
      productId: z.uuid(),
      productName: z.string(),
      unitPriceCents: z.number().int(),
      quantity: z.number().int(),
      subtotalCents: z.number().int(),
    }),
  ),
  payment: paymentSchema.nullable().describe('Tentativa de pagamento mais recente'),
  paidAt: z.string().nullable(),
  createdAt: z.string(),
});

export const loginResponseSchema = z.object({
  token: z.string().describe('JWT. Envie em `Authorization: Bearer <token>`'),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().describe('Validade em segundos'),
  user: z.object({ id: z.uuid(), email: z.string(), role: z.string() }),
});

export const adminOrderSummarySchema = z.object({
  id: z.uuid(),
  code: z.string(),
  status: z.enum(ORDER_STATUSES),
  totalCents: z.number().int(),
  customerName: z.string(),
  customerEmail: z.string(),
  paymentStatus: z.enum(PAYMENT_STATUSES).nullable(),
  needsReview: z.boolean().describe('Há pagamento que a gateway relatou em conflito com o estado local'),
  paidAt: z.string().nullable(),
  createdAt: z.string(),
});

export const adminOrderListSchema = z.object({
  data: z.array(adminOrderSummarySchema),
  meta: z.object({ page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }),
});

export const adminOrderDetailSchema = orderSchema.omit({ payment: true }).extend({
  customer: z.object({ name: z.string(), email: z.string(), phone: z.string(), document: z.string().describe('CPF mascarado') }),
  payments: z.array(
    paymentSchema.omit({ pixCode: true, pixQrImage: true, payUrl: true }).extend({
      outTradeNo: z.string(),
      providerTradeNo: z.string().nullable(),
      needsReview: z.boolean(),
    }),
  ),
  events: z.array(
    z.object({
      id: z.uuid(),
      paymentId: z.uuid().nullable(),
      source: z.string().describe('webhook, sync, system ou simulation'),
      providerStatus: z.string().nullable(),
      outcome: z.string().describe('applied, ignored ou rejected'),
      note: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});

// ----------------------------------------------------------------------------
// Conversão das entidades do banco para o formato público
// ----------------------------------------------------------------------------

export function toProductDto(product: Product): z.infer<typeof productSchema> {
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    description: product.description,
    category: product.category,
    priceCents: product.priceCents,
    imageUrl: product.imageUrl,
    accentColor: product.accentColor,
  };
}

export function toPaymentDto(payment: Payment): z.infer<typeof paymentSchema> {
  // O código PIX só interessa enquanto a cobrança está em aberto.
  const open = payment.status === 'PENDING';
  return {
    id: payment.id,
    orderId: payment.orderId,
    provider: payment.provider,
    method: payment.method,
    status: payment.status,
    amountCents: payment.amountCents,
    pixCode: open ? payment.pixCode : null,
    pixQrImage: open ? payment.pixQrImage : null,
    payUrl: open ? payment.payUrl : null,
    failureReason: payment.failureReason,
    paidAt: payment.paidAt?.toISOString() ?? null,
    expiresAt: payment.expiresAt.toISOString(),
    createdAt: payment.createdAt.toISOString(),
    updatedAt: payment.updatedAt.toISOString(),
  };
}

export function toOrderDto(order: Order, items: OrderItem[], payment: Payment | null): z.infer<typeof orderSchema> {
  return {
    id: order.id,
    code: shortCode(order.id),
    status: order.status,
    totalCents: order.totalCents,
    customer: {
      name: order.customerName,
      email: order.customerEmail,
      document: maskCpf(order.customerDocument),
    },
    items: items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      subtotalCents: item.unitPriceCents * item.quantity,
    })),
    payment: payment ? toPaymentDto(payment) : null,
    paidAt: order.paidAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
  };
}

export function toAdminOrderSummaryDto(summary: AdminOrderSummary): z.infer<typeof adminOrderSummarySchema> {
  const { order, latestPayment, needsReview } = summary;
  return {
    id: order.id,
    code: shortCode(order.id),
    status: order.status,
    totalCents: order.totalCents,
    customerName: order.customerName,
    customerEmail: order.customerEmail,
    paymentStatus: latestPayment?.status ?? null,
    needsReview,
    paidAt: order.paidAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
  };
}

function toEventDto(event: PaymentEvent) {
  return {
    id: event.id,
    paymentId: event.paymentId,
    source: event.source,
    providerStatus: event.providerStatus,
    outcome: event.outcome,
    note: event.note,
    createdAt: event.createdAt.toISOString(),
  };
}

export function toAdminOrderDetailDto(detail: AdminOrderDetail): z.infer<typeof adminOrderDetailSchema> {
  const { payment: _latest, ...base } = toOrderDto(detail.order, detail.items, null);
  return {
    ...base,
    customer: {
      name: detail.order.customerName,
      email: detail.order.customerEmail,
      phone: detail.order.customerPhone,
      document: maskCpf(detail.order.customerDocument),
    },
    payments: detail.payments.map((payment) => {
      const { pixCode: _code, pixQrImage: _image, payUrl: _url, ...dto } = toPaymentDto(payment);
      return {
        ...dto,
        outTradeNo: payment.outTradeNo,
        providerTradeNo: payment.providerTradeNo,
        needsReview: payment.needsReview,
      };
    }),
    events: detail.events.map(toEventDto),
  };
}
