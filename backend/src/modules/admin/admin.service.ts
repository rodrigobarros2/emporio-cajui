import { asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  orderItems,
  orders,
  paymentEvents,
  payments,
  type Order,
  type OrderItem,
  type OrderStatus,
  type Payment,
  type PaymentEvent,
} from '../../db/schema.js';
import { notFound } from '../../shared/errors.js';

export interface AdminOrderSummary {
  order: Order;
  /** Tentativa de pagamento mais recente, se houver. */
  latestPayment: Payment | null;
  /** Alguma tentativa deste pedido foi marcada para revisão manual. */
  needsReview: boolean;
}

export interface AdminOrderDetail {
  order: Order;
  items: OrderItem[];
  payments: Payment[];
  events: PaymentEvent[];
}

/** Consultas do painel administrativo. Somente leitura. */
export class AdminService {
  constructor(private readonly db: Db) {}

  async listOrders(params: {
    status?: OrderStatus;
    page: number;
    pageSize: number;
  }): Promise<{ items: AdminOrderSummary[]; total: number }> {
    const where = params.status ? eq(orders.status, params.status) : undefined;

    const [page, totals] = await Promise.all([
      this.db
        .select()
        .from(orders)
        .where(where)
        .orderBy(desc(orders.createdAt))
        .limit(params.pageSize)
        .offset((params.page - 1) * params.pageSize),
      this.db.select({ total: count() }).from(orders).where(where),
    ]);

    // Uma única consulta traz os pagamentos de todos os pedidos da página (sem N+1).
    const orderIds = page.map((order) => order.id);
    const paymentRows =
      orderIds.length === 0
        ? []
        : await this.db
            .select()
            .from(payments)
            .where(inArray(payments.orderId, orderIds))
            .orderBy(desc(payments.createdAt));

    const byOrder = new Map<string, Payment[]>();
    for (const payment of paymentRows) {
      const list = byOrder.get(payment.orderId) ?? [];
      list.push(payment);
      byOrder.set(payment.orderId, list);
    }

    return {
      items: page.map((order) => {
        const attempts = byOrder.get(order.id) ?? [];
        return {
          order,
          latestPayment: attempts[0] ?? null,
          needsReview: attempts.some((payment) => payment.needsReview),
        };
      }),
      total: totals[0]?.total ?? 0,
    };
  }

  /** Pedido completo, com todas as tentativas de pagamento e o histórico de eventos. */
  async getOrderDetail(orderId: string): Promise<AdminOrderDetail> {
    const [order] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw notFound('Pedido');

    const [items, attempts] = await Promise.all([
      this.db.select().from(orderItems).where(eq(orderItems.orderId, orderId)),
      this.db.select().from(payments).where(eq(payments.orderId, orderId)).orderBy(desc(payments.createdAt)),
    ]);
    const paymentIds = attempts.map((payment) => payment.id);
    const events =
      paymentIds.length === 0
        ? []
        : await this.db
            .select()
            .from(paymentEvents)
            .where(inArray(paymentEvents.paymentId, paymentIds))
            .orderBy(asc(paymentEvents.createdAt));

    return { order, items, payments: attempts, events };
  }
}
