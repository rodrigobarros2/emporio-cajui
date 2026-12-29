import 'dotenv/config';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/client.js';
import { startReconciler } from './modules/payments/reconciler.js';

function main() {
  const env = loadEnv();
  const { db, close } = createDatabase(env.DATABASE_URL);
  const { app, logger, payments } = buildApp({ env, db });

  const server = app.listen(env.PORT, env.HOST, () => {
    logger.info(
      { port: env.PORT, docs: `${env.PUBLIC_API_URL}/docs`, paymentProvider: env.PAYMENT_PROVIDER },
      'API do Empório Cajuí no ar',
    );
    if (env.PAYMENT_PROVIDER === 'mock') {
      logger.warn('PAYMENT_PROVIDER=mock: os pagamentos são simulados, nenhuma gateway real é chamada');
    }
  });

  const stopReconciler = startReconciler({ payments, logger, intervalSeconds: env.RECONCILE_INTERVAL_SECONDS });

  // Encerramento limpo: para de aceitar conexões, termina as em andamento e fecha o banco.
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'encerrando');
    const reconcilerStopped = stopReconciler();
    server.close(() => {
      void reconcilerStopped.then(close).finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

try {
  main();
} catch (error) {
  // Erro de configuração ou de subida: mensagem clara e código de saída != 0.
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
