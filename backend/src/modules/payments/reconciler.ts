import type { Logger } from 'pino';
import type { PaymentsService } from './payments.service.js';

/**
 * Executa a reconciliação em intervalos fixos, uma rodada por vez. Rodar em
 * mais de uma instância da API é seguro: cada consulta é reservada no banco e
 * cada evento tem chave de deduplicação.
 *
 * Devolve uma função que para o agendamento e espera a rodada em andamento.
 */
export function startReconciler(deps: {
  payments: Pick<PaymentsService, 'reconcile'>;
  logger: Logger;
  intervalSeconds: number;
}): () => Promise<void> {
  const { payments, logger, intervalSeconds } = deps;
  if (intervalSeconds === 0) return async () => {};

  let running: Promise<void> | null = null;

  const run = async () => {
    try {
      const result = await payments.reconcile();
      if (result.checked > 0) logger.info(result, 'reconciliação concluída');
    } catch (error) {
      logger.error({ err: error }, 'reconciliação falhou');
    }
  };

  const timer = setInterval(() => {
    if (running) return; // a rodada anterior ainda não terminou
    running = run().finally(() => {
      running = null;
    });
  }, intervalSeconds * 1000);
  timer.unref();

  return async () => {
    clearInterval(timer);
    await running;
  };
}
