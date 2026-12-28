import { and, asc, count, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { products, type Product } from '../../db/schema.js';
import { notFound } from '../../shared/errors.js';

export interface ListProductsParams {
  search?: string;
  category?: string;
  page: number;
  pageSize: number;
}

export class ProductsService {
  constructor(private readonly db: Db) {}

  async list(params: ListProductsParams): Promise<{ items: Product[]; total: number }> {
    const filters: SQL[] = [eq(products.active, true)];
    if (params.category) filters.push(eq(products.category, params.category));
    if (params.search) {
      // Escapa os curingas do LIKE para que "%" e "_" sejam buscados literalmente.
      const term = `%${params.search.replace(/[\\%_]/g, '\\$&')}%`;
      const match = or(ilike(products.name, term), ilike(products.description, term));
      if (match) filters.push(match);
    }
    const where = and(...filters);

    const [items, totals] = await Promise.all([
      this.db
        .select()
        .from(products)
        .where(where)
        .orderBy(asc(products.name))
        .limit(params.pageSize)
        .offset((params.page - 1) * params.pageSize),
      this.db.select({ total: count() }).from(products).where(where),
    ]);

    return { items, total: totals[0]?.total ?? 0 };
  }

  async categories(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ category: products.category })
      .from(products)
      .where(eq(products.active, true))
      .orderBy(asc(products.category));
    return rows.map((row) => row.category);
  }

  async getById(id: string): Promise<Product> {
    const [product] = await this.db
      .select()
      .from(products)
      .where(and(eq(products.id, id), eq(products.active, true)))
      .limit(1);
    if (!product) throw notFound('Produto');
    return product;
  }

  async findActiveByIds(ids: string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(products)
      .where(and(inArray(products.id, ids), eq(products.active, true)));
  }
}
