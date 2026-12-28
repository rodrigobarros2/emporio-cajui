import { z } from 'zod';
import { ORDER_STATUSES, PAYMENT_STATUSES, type Order, type OrderItem, type Payment, type Product } from '../db/schema.js';
import { shortCode } from '../modules/payments/payments.service.js';
import { isValidCpf, maskCpf, onlyDigits } from '../shared/cpf.js';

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
      .refine((name) => name.split(/\s+/).length >= 2, 'Informe nome e sobrenome'),
    email: z.email('E-mail inválido').max(160).transform((email) => email.toLowerCase()),
    phone: z
      .string()
      .transform(onlyDigits)
      .refine((digits) => digits.length === 10 || digits.length === 11, 'Telefone deve ter DDD + número'),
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
        quantity: z.number().int().min(1).max(20),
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
  outcome: z.enum(['SUCCESS', 'REFUSED', 'EXPIRED', 'CANCEL']).describe('Resultado a simular na gateway falsa'),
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
  emoji: z.string(),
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
  provider: z.string().describe('pagsmile ou mock'),
  method: z.string(),
  status: z.enum(PAYMENT_STATUSES),
  amountCents: z.number().int(),
  pixCode: z.string().nullable().describe('Código PIX "copia e cola"'),
  pixQrImage: z.string().nullable().describe('Imagem do QR code fornecida pela gateway, se houver'),
  payUrl: z.string().nullable(),
  failureReason: z.string().nullable(),
  paidAt: z.string().nullable(),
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
    emoji: product.emoji,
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
