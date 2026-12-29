import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { orderItems, orders, type Order, type OrderItem } from '../../db/schema.js';
import { isUniqueViolation } from '../../shared/db-errors.js';
import { notFound, unprocessable } from '../../shared/errors.js';
import type { ProductsService } from '../products/products.service.js';

export interface CreateOrderInput {
  customer: { name: string; email: string; phone: string; document: string };
  items: Array<{ productId: string; quantity: number }>;
}

export interface OrderWithItems {
  order: Order;
  items: OrderItem[];
}

/** Teto de segurança por pedido (o PIX da Pagsmile aceita até R$ 50.000 por transação). */
export const MAX_ORDER_TOTAL_CENTS = 50_000_00;

/** Resumo do conteúdo do pedido, independente da ordem dos itens. */
function fingerprintOf(customer: CreateOrderInput['customer'], quantities: Map<string, number>): string {
  const items = [...quantities.entries()].sort(([a], [b]) => a.localeCompare(b));
  const content = [customer.name, customer.email, customer.phone, customer.document, items];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export class OrdersService {
  constructor(
    private readonly db: Db,
    private readonly productsService: ProductsService,
  ) {}

  /**
   * Cria um pedido. O cliente envia apenas ids e quantidades: nomes e preços
   * são sempre lidos do banco, nunca do corpo da requisição.
   *
   * Com `idempotencyKey`, repetir a mesma requisição (duplo clique, retry de
   * rede) devolve o pedido já criado em vez de criar outro. A mesma chave com
   * dados diferentes é recusada: devolver o pedido antigo faria a pessoa pagar
   * por algo que ela já tinha alterado.
   */
  async create(input: CreateOrderInput, idempotencyKey?: string): Promise<OrderWithItems & { created: boolean }> {
    // Junta linhas repetidas do mesmo produto.
    const quantities = new Map<string, number>();
    for (const item of input.items) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    }

    const fingerprint = fingerprintOf(input.customer, quantities);
    if (idempotencyKey) {
      const existing = await this.findRepeated(idempotencyKey, fingerprint);
      if (existing) return { ...existing, created: false };
    }

    const found = await this.productsService.findActiveByIds([...quantities.keys()]);
    const byId = new Map(found.map((product) => [product.id, product]));
    const missing = [...quantities.keys()].filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw unprocessable('PRODUCT_UNAVAILABLE', 'Um ou mais produtos não estão mais disponíveis.', {
        productIds: missing,
      });
    }

    const lines = [...quantities.entries()].map(([productId, quantity]) => {
      const product = byId.get(productId)!;
      return { productId, productName: product.name, unitPriceCents: product.priceCents, quantity };
    });
    const totalCents = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
    if (totalCents <= 0 || totalCents > MAX_ORDER_TOTAL_CENTS) {
      throw unprocessable('ORDER_TOTAL_OUT_OF_RANGE', 'O valor total do pedido está fora do limite permitido.');
    }

    try {
      return await this.db.transaction(async (tx) => {
        const [order] = await tx
          .insert(orders)
          .values({
            customerName: input.customer.name,
            customerEmail: input.customer.email,
            customerPhone: input.customer.phone,
            customerDocument: input.customer.document,
            totalCents,
            idempotencyKey: idempotencyKey ?? null,
            idempotencyFingerprint: idempotencyKey ? fingerprint : null,
          })
          .returning();
        if (!order) throw new Error('falha ao inserir pedido');

        const items = await tx
          .insert(orderItems)
          .values(lines.map((line) => ({ ...line, orderId: order.id })))
          .returning();

        return { order, items, created: true };
      });
    } catch (error) {
      // Duas requisições com a mesma chave chegaram juntas: a segunda devolve o pedido da primeira.
      if (idempotencyKey && isUniqueViolation(error)) {
        const existing = await this.findRepeated(idempotencyKey, fingerprint);
        if (existing) return { ...existing, created: false };
      }
      throw error;
    }
  }

  async getById(orderId: string): Promise<OrderWithItems> {
    const [order] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw notFound('Pedido');
    return { order, items: await this.itemsOf(order.id) };
  }

  /** Pedido já criado com esta chave, desde que o conteúdo seja o mesmo. */
  private async findRepeated(key: string, fingerprint: string): Promise<OrderWithItems | null> {
    const [order] = await this.db.select().from(orders).where(eq(orders.idempotencyKey, key)).limit(1);
    if (!order) return null;
    if (order.idempotencyFingerprint && order.idempotencyFingerprint !== fingerprint) {
      throw unprocessable('IDEMPOTENCY_KEY_REUSED', 'Esta Idempotency-Key já foi usada em um pedido com outros dados.');
    }
    return { order, items: await this.itemsOf(order.id) };
  }

  private itemsOf(orderId: string): Promise<OrderItem[]> {
    return this.db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  }
}
