import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { createDatabase, type Db } from './client.js';
import { products } from './schema.js';
import { seedProducts } from './seed-data.js';

/** Idempotente: rodar duas vezes não duplica produtos. */
export async function seed(db: Db): Promise<number> {
  const inserted = await db
    .insert(products)
    .values(seedProducts)
    .onConflictDoNothing({ target: products.slug })
    .returning({ id: products.id });
  return inserted.length;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL não definida');

  const { db, close } = createDatabase(connectionString);
  try {
    const count = await seed(db);
    console.log(`Seed concluído: ${count} produto(s) inserido(s).`);
  } finally {
    await close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
