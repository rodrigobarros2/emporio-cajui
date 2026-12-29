import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const ORDER_STATUSES = ['AWAITING_PAYMENT', 'PAID', 'CANCELED', 'REFUNDED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'INITIATED', // registrado localmente, chamada à gateway ainda não concluída
  'PENDING', // cobrança criada na gateway, aguardando o cliente pagar
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
  'EXPIRED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Estados em que ainda pode entrar dinheiro: só pode existir um por pedido. */
export const ACTIVE_PAYMENT_STATUSES = ['INITIATED', 'PENDING'] as const satisfies readonly PaymentStatus[];

export const orderStatusEnum = pgEnum('order_status', ORDER_STATUSES);
export const paymentStatusEnum = pgEnum('payment_status', PAYMENT_STATUSES);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull(),
    /** Valores monetários sempre em centavos (inteiro), nunca float. */
    priceCents: integer('price_cents').notNull(),
    /** Caminho da ilustração, servida pela loja (frontend/public/produtos). */
    imageUrl: text('image_url').notNull(),
    accentColor: text('accent_color').notNull(),
    active: boolean('active').notNull().default(true),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('products_slug_unique').on(table.slug),
    index('products_category_idx').on(table.category),
    check('products_price_positive', sql`${table.priceCents} > 0`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    status: orderStatusEnum('status').notNull().default('AWAITING_PAYMENT'),
    customerName: text('customer_name').notNull(),
    customerEmail: text('customer_email').notNull(),
    customerPhone: text('customer_phone').notNull(),
    /** CPF apenas com dígitos. */
    customerDocument: text('customer_document').notNull(),
    totalCents: integer('total_cents').notNull(),
    /** Chave enviada pelo cliente (header Idempotency-Key) para evitar pedidos duplicados. */
    idempotencyKey: text('idempotency_key'),
    /** Hash dos dados enviados com a chave: detecta a mesma chave reutilizada em outro pedido. */
    idempotencyFingerprint: text('idempotency_fingerprint'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('orders_idempotency_key_unique').on(table.idempotencyKey),
    // Listagem do painel: filtra por status e ordena do mais recente para o mais antigo.
    index('orders_status_created_idx').on(table.status, table.createdAt),
    check('orders_total_positive', sql`${table.totalCents} > 0`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    /** Nome e preço são copiados no momento da compra: o pedido não muda se o catálogo mudar. */
    productName: text('product_name').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    check('order_items_quantity_positive', sql`${table.quantity} > 0`),
    check('order_items_price_positive', sql`${table.unitPriceCents} > 0`),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    method: text('method').notNull().default('PIX'),
    status: paymentStatusEnum('status').notNull().default('INITIATED'),
    amountCents: integer('amount_cents').notNull(),
    /** Identificador que nós geramos e enviamos à gateway (out_trade_no). */
    outTradeNo: text('out_trade_no').notNull(),
    /** Identificador devolvido pela gateway (trade_no). */
    providerTradeNo: text('provider_trade_no'),
    pixCode: text('pix_code'),
    pixQrImage: text('pix_qr_image'),
    payUrl: text('pay_url'),
    failureReason: text('failure_reason'),
    /** Marcado quando a gateway relata algo que contradiz o estado local (ex.: pago após cancelado). */
    needsReview: boolean('needs_review').notNull().default(false),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    /** Até quando o PIX pode ser pago. Depois disso a cobrança vira EXPIRED. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('payments_out_trade_no_unique').on(table.outTradeNo),
    index('payments_order_idx').on(table.orderId),
    index('payments_status_idx').on(table.status),
    check('payments_expires_after_creation', sql`${table.expiresAt} > ${table.createdAt}`),
    check('payments_amount_positive', sql`${table.amountCents} > 0`),
    // Garante no banco que um pedido nunca tenha duas cobranças em aberto,
    // mesmo com duas requisições simultâneas.
    uniqueIndex('payments_one_active_per_order')
      .on(table.orderId)
      .where(sql`${table.status} in ('INITIATED', 'PENDING')`),
  ],
);

export const paymentEvents = pgTable(
  'payment_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'cascade' }),
    /** webhook | sync | system | simulation */
    source: text('source').notNull(),
    /** Chave de deduplicação: o mesmo evento entregue duas vezes é processado uma vez só. */
    dedupeKey: text('dedupe_key').notNull(),
    providerStatus: text('provider_status'),
    /** applied | ignored | rejected */
    outcome: text('outcome').notNull(),
    note: text('note'),
    payload: jsonb('payload'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('payment_events_dedupe_key_unique').on(table.dedupeKey),
    index('payment_events_payment_idx').on(table.paymentId),
  ],
);

export const USER_ROLES = ['admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];
export const userRoleEnum = pgEnum('user_role', USER_ROLES);

/** Usuários do painel administrativo. Clientes da loja não têm conta. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    /** Nunca a senha: apenas o hash scrypt com salt. */
    passwordHash: text('password_hash').notNull(),
    role: userRoleEnum('role').notNull().default('admin'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('users_email_unique').on(table.email)],
);

export type User = typeof users.$inferSelect;
export type Product = typeof products.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type PaymentEvent = typeof paymentEvents.$inferSelect;
