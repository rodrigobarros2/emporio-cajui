import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.js';

/**
 * Tipo comum do banco. Em produção usamos node-postgres; nos testes, PGlite
 * (Postgres em memória). Os dois satisfazem este tipo, então serviços e
 * repositórios não sabem qual driver está por baixo.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
/** Uma transação aceita as mesmas consultas que o banco. */
export type DbOrTx = Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export function createDatabase(connectionString: string): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString, max: 10 });
  const db = drizzle(pool, { schema }) as unknown as Db;
  return { db, close: () => pool.end() };
}
