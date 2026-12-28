import 'dotenv/config';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';

async function main() {
  const env = loadEnv();
  const { db, close } = createDatabase(env.DATABASE_URL);
  const app = await buildApp({ env, db });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'encerrando');
    await app.close();
    await close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: env.HOST, port: env.PORT });
  app.log.info(
    { docs: `${env.PUBLIC_API_URL}/docs`, paymentProvider: env.PAYMENT_PROVIDER },
    'API do Empório Cajuí no ar',
  );
  if (env.PAYMENT_PROVIDER === 'mock') {
    app.log.warn('PAYMENT_PROVIDER=mock: os pagamentos são simulados, nenhuma gateway real é chamada');
  }
}

main().catch((error) => {
  // Erro de configuração ou de subida: mensagem clara e código de saída != 0.
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
