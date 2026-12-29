import { eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Db, DbOrTx } from '../../db/client.js';
import { orders, paymentEvents, payments, type Payment, type PaymentStatus } from '../../db/schema.js';
import { AppError } from '../../shared/errors.js';
import { canTransition } from './state-machine.js';

export type EventSource = 'webhook' | 'sync' | 'system' | 'simulation';
type EventOutcome = 'applied' | 'ignored' | 'rejected';

export interface StatusChange {
  paymentId: string;
  /** Estado de destino já traduzido; null = evento sem efeito sobre o pagamento. */
  target: PaymentStatus | null;
  source: EventSource;
  dedupeKey: string;
  providerStatus?: string;
  payload?: unknown;
  /** Campos extras gravados junto, apenas se a transição for aplicada. */
  patch?: Partial<Pick<Payment, 'providerTradeNo' | 'pixCode' | 'pixQrImage' | 'payUrl' | 'failureReason'>>;
}

export type ChangeOutcome = EventOutcome | 'duplicate';

/**
 * Livro-razão dos pagamentos: tudo que tenta mudar um pagamento passa por aqui,
 * vira um evento no histórico e é aplicado, ignorado ou recusado.
 *
 * O PaymentsService decide o que pedir à gateway; esta classe decide se a
 * resposta pode mudar o nosso estado.
 */
export class PaymentLedger {
  constructor(
    private readonly db: Db,
    private readonly logger: Logger,
    private readonly now: () => Date,
  ) {}

  changeStatus(change: StatusChange): Promise<ChangeOutcome> {
    return this.db.transaction((tx) => this.changeStatusInTx(tx, change));
  }

  /**
   * Único ponto do sistema que altera o status de um pagamento.
   *
   * 1. Registra o evento com uma chave de deduplicação: se o mesmo evento já
   *    foi visto (webhook reentregue), não faz mais nada.
   * 2. Trava pedido e pagamento (SELECT ... FOR UPDATE), sempre nesta ordem,
   *    para que dois eventos concorrentes sejam avaliados um de cada vez.
   * 3. Só aplica a mudança se a máquina de estados permitir.
   * 4. Atualiza o pedido na mesma transação: pagamento aprovado e pedido pago
   *    nunca ficam fora de sincronia.
   */
  async changeStatusInTx(tx: DbOrTx, change: StatusChange): Promise<ChangeOutcome> {
    const [event] = await tx
      .insert(paymentEvents)
      .values({
        paymentId: change.paymentId,
        source: change.source,
        dedupeKey: change.dedupeKey,
        providerStatus: change.providerStatus ?? null,
        outcome: 'ignored',
        payload: change.payload ?? null,
      })
      .onConflictDoNothing({ target: paymentEvents.dedupeKey })
      .returning({ id: paymentEvents.id });
    if (!event) return 'duplicate';

    const finish = async (outcome: EventOutcome, note?: string): Promise<EventOutcome> => {
      await tx.update(paymentEvents).set({ outcome, note: note ?? null }).where(eq(paymentEvents.id, event.id));
      return outcome;
    };

    const [unlocked] = await tx
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.id, change.paymentId))
      .limit(1);
    if (!unlocked) throw new AppError(500, 'INTERNAL_ERROR', 'Pagamento inexistente ao aplicar evento.');

    const [order] = await tx.select().from(orders).where(eq(orders.id, unlocked.orderId)).for('update');
    const [payment] = await tx.select().from(payments).where(eq(payments.id, change.paymentId)).for('update');
    if (!order || !payment) throw new AppError(500, 'INTERNAL_ERROR', 'Pedido inexistente ao aplicar evento.');

    const { target } = change;
    if (target === null) return finish('ignored', 'status sem efeito sobre o pagamento');
    if (target === payment.status) return finish('ignored', 'pagamento já estava neste status');

    if (!canTransition(payment.status, target)) {
      // A gateway diz que entrou dinheiro em uma cobrança que já encerramos
      // (ex.: cliente pagou depois de cancelar). Não aprovamos o pedido
      // automaticamente, mas também não escondemos: fica marcado para revisão.
      if (target === 'SUCCEEDED') {
        await tx.update(payments).set({ needsReview: true, updatedAt: this.now() }).where(eq(payments.id, payment.id));
        this.logger.error(
          { paymentId: payment.id, orderId: order.id, from: payment.status },
          'pagamento confirmado pela gateway em cobrança já encerrada: revisar e estornar',
        );
      }
      return finish('rejected', `transição não permitida: ${payment.status} -> ${target}`);
    }

    if (target === 'SUCCEEDED' && order.status !== 'AWAITING_PAYMENT') {
      await tx.update(payments).set({ needsReview: true, updatedAt: this.now() }).where(eq(payments.id, payment.id));
      return finish('rejected', `pedido não aguarda pagamento (status ${order.status})`);
    }

    const now = this.now();
    await tx
      .update(payments)
      .set({
        ...change.patch,
        status: target,
        paidAt: target === 'SUCCEEDED' ? now : payment.paidAt,
        updatedAt: now,
      })
      .where(eq(payments.id, payment.id));

    if (target === 'SUCCEEDED') {
      await tx.update(orders).set({ status: 'PAID', paidAt: now, updatedAt: now }).where(eq(orders.id, order.id));
    } else if (target === 'REFUNDED' && order.status === 'PAID') {
      await tx.update(orders).set({ status: 'REFUNDED', updatedAt: now }).where(eq(orders.id, order.id));
    }

    this.logger.info(
      { paymentId: payment.id, orderId: order.id, from: payment.status, to: target, source: change.source },
      'status do pagamento alterado',
    );
    return finish('applied');
  }

  /**
   * Registra um evento recusado e marca o pagamento para revisão. O motivo entra
   * na chave: assim um aviso com dados errados não ocupa o lugar do aviso
   * correto, que seria descartado como repetido.
   */
  async rejectEvent(
    paymentId: string,
    source: EventSource,
    dedupeKey: string,
    providerStatus: string,
    payload: unknown,
    note: string,
  ): Promise<ChangeOutcome> {
    const inserted = await this.db
      .insert(paymentEvents)
      .values({
        paymentId,
        source,
        dedupeKey: `${dedupeKey}:rejected:${note}`,
        providerStatus,
        outcome: 'rejected',
        note,
        payload: payload ?? null,
      })
      .onConflictDoNothing({ target: paymentEvents.dedupeKey })
      .returning({ id: paymentEvents.id });
    if (inserted.length === 0) return 'duplicate';

    await this.db.update(payments).set({ needsReview: true, updatedAt: this.now() }).where(eq(payments.id, paymentId));
    this.logger.warn({ paymentId, source, providerStatus, note }, 'evento de pagamento recusado');
    return 'rejected';
  }
}
