import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { AuthService } from '../modules/auth/auth.service.js';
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

    // Administrador do painel: criado apenas se as duas variáveis existirem.
    const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
    if (email && password) {
      if (password.length < 10) throw new Error('ADMIN_PASSWORD precisa ter ao menos 10 caracteres');
      await new AuthService(db, 'nao-usado-no-seed').upsertAdmin(email, password);
      console.log(`Administrador ${email} criado ou atualizado.`);
    } else {
      console.log('ADMIN_EMAIL/ADMIN_PASSWORD não definidos: nenhum administrador foi criado.');
    }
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
