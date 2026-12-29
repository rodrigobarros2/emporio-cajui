import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  ACTIVE_PAYMENT_STATUSES,
  orderItems,
  orders,
  paymentEvents,
  payments,
  type Order,
  type Payment,
  type PaymentStatus,
} from '../../db/schema.js';
import { isUniqueViolation } from '../../shared/db-errors.js';
import { AppError, GatewayError, conflict, notFound } from '../../shared/errors.js';
import { decimalStringToCents } from '../../shared/money.js';
import { mapPagsmileStatus, toAuditPayload, type PagsmileNotification } from './gateway/pagsmile-webhook.js';
import type { ChargeSnapshot, PaymentGateway, SimulatedOutcome } from './gateway/types.js';
import { canTransition, isActive } from './state-machine.js';

export interface PaymentsServiceDeps {
  db: Db;
  gateway: PaymentGateway;
  logger: Logger;
  /** URL pública da API, base da notify_url. */
  publicApiUrl: string;
  /** Endereço da loja, para onde a pessoa volta depois de pagar fora do site. */
  frontendUrl: string;
  /** app_id esperado nas notificações da Pagsmile, se configurado. */
  expectedAppId?: string;
  /** Validade de cada cobrança PIX, em minutos. */
  pixExpirationMinutes: number;
  now?: () => Date;
}

type EventSource = 'webhook' | 'sync' | 'system' | 'simulation';
type EventOutcome = 'applied' | 'ignored' | 'rejected';

interface StatusChange {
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

/** Tempo que uma cobrança pode ficar em INITIATED antes de ser considerada abandonada. */
const INITIATED_GRACE_MS = 30_000;
/** Intervalo mínimo entre duas consultas à gateway para o mesmo pagamento. */
const SYNC_THROTTLE_MS = 5_000;

const MINUTE_MS = 60_000;
/**
 * Um PIX vencido só é encerrado depois de conferido na gateway. Se ela não
 * responder, insistimos por este tempo além do vencimento e então encerramos.
 */
const EXPIRE_UNCHECKED_AFTER_MS = 60 * MINUTE_MS;
/**
 * Ritmo da reconciliação automática: na primeira hora, quando quase todo PIX é
 * pago, confere a cada minuto; depois, a cada 30 minutos, até 3 dias.
 */
const RECONCILE = {
  recentAgeMs: 60 * MINUTE_MS,
  recentEveryMs: MINUTE_MS,
  laterEveryMs: 30 * MINUTE_MS,
  maxAgeMs: 3 * 24 * 60 * MINUTE_MS,
  batchSize: 20,
} as const;

/** Encerramentos que partem da loja e precisam ser comunicados à gateway. */
const CLOSED_BY_US: readonly PaymentStatus[] = ['CANCELED', 'EXPIRED'];

export class PaymentsService {
  private readonly db: Db;
  private readonly gateway: PaymentGateway;
  private readonly logger: Logger;
  private readonly now: () => Date;

  constructor(private readonly deps: PaymentsServiceDeps) {
    this.db = deps.db;
    this.gateway = deps.gateway;
    this.logger = deps.logger;
    this.now = deps.now ?? (() => new Date());
  }

  async getPayment(paymentId: string): Promise<Payment> {
    const [payment] = await this.db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
    if (!payment) throw notFound('Pagamento');
    return payment;
  }

  async latestPaymentForOrder(orderId: string): Promise<Payment | null> {
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .orderBy(desc(payments.createdAt))
      .limit(1);
    return payment ?? null;
  }

  /**
   * Inicia (ou retoma) o pagamento PIX de um pedido.
   *
   * É idempotente: se o pedido já tem uma cobrança em aberto, ela é devolvida
   * em vez de se criar outra. O índice único parcial em `payments` garante isso
   * também contra duas requisições simultâneas.
   */
  async startPayment(orderId: string): Promise<{ payment: Payment; created: boolean }> {
    const [current] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    assertPayable(current);

    const active = await this.findActivePayment(orderId);
    if (active) {
      const resumed = await this.resumeActivePayment(active);
      if (resumed) return { payment: resumed, created: false };
    }

    const paymentId = randomUUID();
    // out_trade_no = id do pagamento sem hifens (32 caracteres; a gateway aceita até 64).
    const outTradeNo = paymentId.replaceAll('-', '');

    let order: Order;
    try {
      order = await this.db.transaction(async (tx) => {
        // Confere de novo com o pedido travado: ele pode ter sido cancelado ou
        // pago entre a leitura acima e este ponto.
        const [locked] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
        assertPayable(locked);
        await tx.insert(payments).values({
          id: paymentId,
          orderId,
          provider: this.gateway.name,
          method: 'PIX',
          status: 'INITIATED',
          amountCents: locked.totalCents,
          outTradeNo,
          expiresAt: new Date(this.now().getTime() + this.deps.pixExpirationMinutes * MINUTE_MS),
        });
        return locked;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Outra requisição criou a cobrança no mesmo instante: devolvemos a dela.
      const concurrent = await this.findActivePayment(orderId);
      if (concurrent?.status === 'PENDING') return { payment: concurrent, created: false };
      throw conflict('PAYMENT_IN_PROGRESS', 'Já existe um pagamento sendo iniciado para este pedido. Tente de novo em instantes.');
    }

    const items = await this.db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    const description = items.map((item) => `${item.quantity}x ${item.productName}`).join(', ');

    try {
      const charge = await this.gateway.createPixCharge({
        outTradeNo,
        amountCents: order.totalCents,
        subject: `Pedido ${shortCode(order.id)} - Empório Cajuí`,
        description,
        notifyUrl: new URL('/api/webhooks/pagsmile', this.deps.publicApiUrl).toString(),
        returnUrl: new URL(`/pedidos/${order.id}`, this.deps.frontendUrl).toString(),
        customer: {
          id: order.id,
          name: order.customerName,
          email: order.customerEmail,
          phone: order.customerPhone,
          document: order.customerDocument,
        },
      });

      const outcome = await this.changeStatus({
        paymentId,
        target: charge.status ?? 'PENDING',
        source: 'system',
        dedupeKey: `system:${paymentId}:created`,
        providerStatus: charge.providerStatus,
        patch: {
          providerTradeNo: charge.providerTradeNo,
          pixCode: charge.pixCode,
          pixQrImage: charge.pixQrImage,
          payUrl: charge.payUrl,
        },
      });
      if (outcome === 'rejected') {
        // O pedido foi cancelado enquanto a gateway criava a cobrança: guarda o id
        // dela, sem o qual não daria para encerrá-la nem conferi-la depois.
        await this.db.update(payments).set({ providerTradeNo: charge.providerTradeNo }).where(eq(payments.id, paymentId));
        await this.closeAtGateway(await this.getPayment(paymentId));
      }
    } catch (error) {
      const reason = error instanceof GatewayError ? error.message : 'Erro interno ao criar a cobrança.';
      await this.changeStatus({
        paymentId,
        target: 'FAILED',
        source: 'system',
        dedupeKey: `system:${paymentId}:create-failed`,
        patch: { failureReason: reason },
      });
      this.logger.error({ err: error, paymentId, orderId }, 'falha ao criar cobrança na gateway');
      throw error;
    }

    return { payment: await this.getPayment(paymentId), created: true };
  }

  /**
   * Consulta a gateway e alinha o estado local. É o caminho de reconciliação
   * quando o webhook não chega (ex.: API rodando em localhost).
   *
   * Também é aqui que um PIX vencido é encerrado, sempre depois da consulta:
   * quem pagou no último minuto é aprovado, e não expirado.
   */
  async syncPayment(paymentId: string, options: { force?: boolean } = {}): Promise<Payment> {
    const payment = await this.getPayment(paymentId);
    // Cobrança criada por outra gateway (o provedor foi trocado): esta não a conhece.
    if (payment.provider !== this.gateway.name) return this.expireIfOverdue(payment);
    // Cobrança cancelada ou expirada aqui ainda é consultada: se o cliente pagou
    // depois disso, precisamos ficar sabendo.
    const worthChecking = isActive(payment.status) || CLOSED_BY_US.includes(payment.status);
    if (!worthChecking || payment.status === 'INITIATED') return payment;

    // Reserva a consulta em um único UPDATE, antes de chamar a gateway: de várias
    // requisições simultâneas só uma consulta, e uma gateway com erro também
    // respeita o intervalo.
    const now = this.now();
    const due = or(isNull(payments.lastSyncedAt), lt(payments.lastSyncedAt, new Date(now.getTime() - SYNC_THROTTLE_MS)));
    const claimed = await this.db
      .update(payments)
      .set({ lastSyncedAt: now })
      .where(and(eq(payments.id, paymentId), options.force ? undefined : due))
      .returning({ id: payments.id });
    if (claimed.length === 0) return payment;

    const snapshot = await this.gateway.getCharge(payment);
    const updated = await this.expireIfOverdue(await this.applySnapshot(payment, snapshot, 'sync'));
    // Encerrada aqui e ainda aberta lá: pede o encerramento (ou tenta de novo, se já falhou).
    if (snapshot.status !== 'PENDING' || !CLOSED_BY_US.includes(updated.status)) return updated;
    await this.closeAtGateway(updated);
    return this.getPayment(paymentId);
  }

  /**
   * Encerra a cobrança também na gateway, para que o código PIX deixe de valer.
   *
   * Uma falha não desfaz o encerramento local: a reconciliação tenta de novo
   * enquanto a gateway não confirmar. A confirmação fica no histórico de eventos e
   * evita repetir o pedido. Se a gateway responder que a cobrança já foi paga, o
   * pagamento segue o caminho normal: aprova o pedido ainda aberto ou marca revisão.
   */
  private async closeAtGateway(payment: Payment): Promise<void> {
    if (!this.gateway.cancel || payment.provider !== this.gateway.name || !payment.providerTradeNo) return;
    const dedupeKey = `system:${payment.id}:closed-at-gateway`;
    const [confirmed] = await this.db
      .select({ id: paymentEvents.id })
      .from(paymentEvents)
      .where(eq(paymentEvents.dedupeKey, dedupeKey))
      .limit(1);
    if (confirmed) return;

    try {
      const snapshot = await this.gateway.cancel(payment);
      if (snapshot.status === 'SUCCEEDED') {
        await this.applySnapshot(payment, snapshot, 'sync');
        return;
      }
      if (snapshot.status !== 'CANCELED' && snapshot.status !== 'EXPIRED' && snapshot.status !== 'FAILED') {
        throw new GatewayError(`A gateway não confirmou o encerramento: ${snapshot.providerStatus}.`, 'not-closed');
      }
      await this.db
        .insert(paymentEvents)
        .values({
          paymentId: payment.id,
          source: 'system',
          dedupeKey,
          providerStatus: snapshot.providerStatus,
          outcome: 'applied',
          note: 'cobrança encerrada na gateway',
          payload: snapshot.raw ?? null,
        })
        .onConflictDoNothing({ target: paymentEvents.dedupeKey });
    } catch (error) {
      this.logger.warn({ err: error, paymentId: payment.id }, 'a gateway não encerrou a cobrança; a reconciliação tentará de novo');
    }
  }

  private isOverdue(payment: Payment): boolean {
    return payment.status === 'PENDING' && payment.expiresAt <= this.now();
  }

  /** Encerra a cobrança se ela venceu sem ser paga. O pedido continua aberto para um novo PIX. */
  private async expireIfOverdue(payment: Payment): Promise<Payment> {
    if (!this.isOverdue(payment)) return payment;
    await this.changeStatus({
      paymentId: payment.id,
      target: 'EXPIRED',
      source: 'system',
      dedupeKey: `system:${payment.id}:expired`,
    });
    return this.getPayment(payment.id);
  }

  /**
   * Pede à gateway de testes um resultado para a cobrança e aplica a resposta
   * dela, com as mesmas conferências de uma consulta comum.
   */
  async simulatePayment(paymentId: string, outcome: SimulatedOutcome): Promise<Payment> {
    const payment = await this.getPayment(paymentId);
    if (!this.gateway.simulate || payment.provider !== this.gateway.name) {
      throw conflict('SIMULATION_UNAVAILABLE', 'Este pagamento foi criado em outra gateway e não pode ser simulado agora.');
    }
    if (payment.status !== 'PENDING') return payment;
    if (this.isOverdue(payment)) return this.expireIfOverdue(payment);
    return this.applySnapshot(payment, await this.gateway.simulate(payment, outcome), 'simulation');
  }

  /** Leva para o nosso lado o que a gateway respondeu sobre uma cobrança. */
  private async applySnapshot(payment: Payment, snapshot: ChargeSnapshot, source: 'sync' | 'simulation'): Promise<Payment> {
    const target = snapshot.status;
    // PENDING não traz novidade: quem chega aqui já está PENDING ou encerrado.
    if (target === null || target === 'PENDING' || target === payment.status) return this.getPayment(payment.id);

    const dedupeKey = `${source}:${payment.id}:${snapshot.providerStatus}`;
    if (snapshot.amountCents !== null && snapshot.amountCents !== payment.amountCents) {
      await this.rejectEvent(payment.id, source, dedupeKey, snapshot.providerStatus, snapshot.raw, 'valor divergente do pedido');
      return this.getPayment(payment.id);
    }

    await this.changeStatus({
      paymentId: payment.id,
      target,
      source,
      dedupeKey,
      providerStatus: snapshot.providerStatus,
      payload: snapshot.raw,
      patch: target === 'FAILED' ? { failureReason: 'Pagamento recusado pela gateway.' } : undefined,
    });
    return this.getPayment(payment.id);
  }

  /**
   * Reconciliação automática, chamada de tempos em tempos (ver reconciler.ts).
   * Cobre quem pagou e fechou a página quando o webhook também não chegou.
   *
   * Também encerra os PIX vencidos. Cobranças canceladas ou expiradas aqui
   * continuam sendo conferidas: o encerramento na gateway pode ter falhado, ou o
   * PIX pode ter sido pago no mesmo instante.
   */
  async reconcile(): Promise<{ checked: number; failed: number }> {
    const now = this.now().getTime();
    const ago = (ms: number) => new Date(now - ms);

    const abandoned = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.status, 'INITIATED'), lt(payments.createdAt, ago(INITIATED_GRACE_MS))))
      .limit(RECONCILE.batchSize);
    for (const payment of abandoned) await this.markAbandoned(payment);

    const notCheckedFor = (ms: number) => or(isNull(payments.lastSyncedAt), lt(payments.lastSyncedAt, ago(ms)));
    const oldestCheckFirst = [sql`${payments.lastSyncedAt} asc nulls first`, asc(payments.createdAt)];

    const overdue = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.status, 'PENDING'), lte(payments.expiresAt, new Date(now)), notCheckedFor(SYNC_THROTTLE_MS)))
      .orderBy(...oldestCheckFirst)
      .limit(RECONCILE.batchSize);
    for (const payment of overdue) await this.closeOverdue(payment);

    const due = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.provider, this.gateway.name),
          isNotNull(payments.providerTradeNo),
          or(
            and(eq(payments.status, 'PENDING'), gt(payments.expiresAt, new Date(now))),
            and(inArray(payments.status, [...CLOSED_BY_US]), eq(payments.needsReview, false)),
          ),
          gt(payments.createdAt, ago(RECONCILE.maxAgeMs)),
          or(
            and(gt(payments.createdAt, ago(RECONCILE.recentAgeMs)), notCheckedFor(RECONCILE.recentEveryMs)),
            notCheckedFor(RECONCILE.laterEveryMs),
          ),
        ),
      )
      .orderBy(...oldestCheckFirst)
      .limit(RECONCILE.batchSize);

    let failed = 0;
    for (const { id } of due) {
      try {
        await this.syncPayment(id);
      } catch (error) {
        // Uma cobrança com problema não impede a conferência das outras.
        failed += 1;
        this.logger.warn({ err: error, paymentId: id }, 'reconciliação: falha ao consultar a gateway');
      }
    }
    return { checked: due.length, failed };
  }

  /**
   * Processa uma notificação da Pagsmile cuja assinatura JÁ foi validada.
   * Mesmo assim conferimos app_id, moeda e valor antes de aprovar qualquer coisa.
   */
  async handleNotification(notification: PagsmileNotification): Promise<ChangeOutcome | 'unknown-payment'> {
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.outTradeNo, notification.out_trade_no))
      .limit(1);
    if (!payment) {
      this.logger.warn({ outTradeNo: notification.out_trade_no }, 'webhook para pagamento desconhecido');
      return 'unknown-payment';
    }

    const dedupeKey = `webhook:${notification.trade_no}:${notification.trade_status}:${notification.out_request_no ?? ''}`;
    const reject = (note: string) =>
      this.rejectEvent(payment.id, 'webhook', dedupeKey, notification.trade_status, toAuditPayload(notification), note);

    if (this.deps.expectedAppId && notification.app_id && notification.app_id !== this.deps.expectedAppId) {
      return reject('app_id não corresponde ao desta loja');
    }
    if (notification.currency && notification.currency.toUpperCase() !== 'BRL') {
      return reject(`moeda inesperada: ${notification.currency}`);
    }
    if (payment.providerTradeNo && payment.providerTradeNo !== notification.trade_no) {
      return reject('trade_no não corresponde à cobrança registrada');
    }

    // `out_request_no` só vem em avisos de estorno: um aviso desses pode estornar,
    // mas nunca aprovar, recusar ou cancelar a cobrança original.
    const mapped = mapPagsmileStatus(notification.trade_status);
    const target = notification.out_request_no && mapped !== 'REFUNDED' ? null : mapped;
    if (target === 'SUCCEEDED') {
      // Sem valor, ou com valor diferente do pedido, não aprovamos.
      const amountCents = notification.amount === undefined ? null : decimalStringToCents(notification.amount);
      if (amountCents !== payment.amountCents) {
        return reject(`valor divergente: esperado ${payment.amountCents}, recebido ${String(notification.amount)}`);
      }
    }

    return this.changeStatus({
      paymentId: payment.id,
      target,
      source: 'webhook',
      dedupeKey,
      providerStatus: notification.trade_status,
      payload: toAuditPayload(notification),
      patch: {
        // O webhook pode chegar antes da resposta da criação da cobrança.
        providerTradeNo: notification.trade_no,
        ...(target === 'FAILED' ? { failureReason: 'Pagamento recusado pela gateway.' } : {}),
      },
    });
  }

  /**
   * Cancela um pedido que ainda não foi pago, aqui e na gateway.
   *
   * A gateway vem primeiro: se ela disser que o dinheiro já entrou, o pedido é
   * pago e o cancelamento é recusado. Se um aviso de pagamento chegar no meio do
   * caminho, a transação abaixo encontra o pedido pago e também recusa.
   */
  async cancelOrder(orderId: string): Promise<Order> {
    const [existing] = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!existing) throw notFound('Pedido');
    if (existing.status === 'CANCELED') return existing;

    const active = await this.findActivePayment(orderId);
    if (active?.status === 'PENDING') {
      try {
        const checked = await this.syncPayment(active.id, { force: true });
        if (checked.status === 'PENDING') await this.closeAtGateway(checked);
      } catch (error) {
        // Gateway fora do ar não impede o cancelamento: a reconciliação pede o
        // encerramento depois e, se um pagamento aparecer, marca para revisão.
        this.logger.warn({ err: error, paymentId: active.id }, 'não foi possível conferir o pagamento antes de cancelar');
      }
    }

    return this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!order) throw notFound('Pedido');
      if (order.status === 'CANCELED') return order;
      if (order.status !== 'AWAITING_PAYMENT') {
        throw conflict('ORDER_NOT_CANCELABLE', 'Só é possível cancelar pedidos que ainda não foram pagos.', {
          status: order.status,
        });
      }

      const open = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(and(eq(payments.orderId, orderId), inArray(payments.status, [...ACTIVE_PAYMENT_STATUSES])));
      for (const { id } of open) {
        await this.changeStatusInTx(tx, {
          paymentId: id,
          target: 'CANCELED',
          source: 'system',
          dedupeKey: `system:${id}:canceled-by-customer`,
        });
      }

      const [updated] = await tx
        .update(orders)
        .set({ status: 'CANCELED', updatedAt: this.now() })
        .where(eq(orders.id, orderId))
        .returning();
      return updated ?? order;
    });
  }

  // ---------------------------------------------------------------------------

  private async findActivePayment(orderId: string): Promise<Payment | null> {
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.orderId, orderId), inArray(payments.status, [...ACTIVE_PAYMENT_STATUSES])))
      .limit(1);
    return payment ?? null;
  }

  /** Devolve a cobrança em aberto se ela puder ser reutilizada; null se for preciso criar outra. */
  private async resumeActivePayment(active: Payment): Promise<Payment | null> {
    if (active.status === 'PENDING') {
      if (!this.isOverdue(active)) return active;
      // Venceu: confere uma última vez e libera um PIX novo. Se ela acabou de ser
      // paga, a criação da nova cobrança é barrada, porque o pedido já está pago.
      const closed = await this.closeOverdue(active);
      return closed.status === 'PENDING' ? closed : null;
    }

    // INITIATED: uma tentativa anterior não terminou de falar com a gateway.
    const age = this.now().getTime() - active.createdAt.getTime();
    if (age < INITIATED_GRACE_MS) {
      throw conflict('PAYMENT_IN_PROGRESS', 'Já existe um pagamento sendo iniciado para este pedido. Tente de novo em instantes.');
    }
    await this.markAbandoned(active);
    return null;
  }

  /**
   * Confere na gateway um PIX vencido e o encerra. Com a gateway fora do ar, ele
   * segue pendente por um tempo, para não expirar algo que já foi pago.
   */
  private async closeOverdue(payment: Payment): Promise<Payment> {
    try {
      return await this.syncPayment(payment.id, { force: true });
    } catch (error) {
      this.logger.warn({ err: error, paymentId: payment.id }, 'não foi possível conferir o PIX vencido na gateway');
      const waited = this.now().getTime() - payment.expiresAt.getTime();
      return waited >= EXPIRE_UNCHECKED_AFTER_MS ? this.expireIfOverdue(payment) : payment;
    }
  }

  private markAbandoned(payment: Payment): Promise<ChangeOutcome> {
    return this.changeStatus({
      paymentId: payment.id,
      target: 'FAILED',
      source: 'system',
      dedupeKey: `system:${payment.id}:abandoned`,
      patch: { failureReason: 'A criação da cobrança não foi concluída.' },
    });
  }

  private changeStatus(change: StatusChange): Promise<ChangeOutcome> {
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
  private async changeStatusInTx(tx: DbOrTx, change: StatusChange): Promise<ChangeOutcome> {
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
  private async rejectEvent(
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

function assertPayable(order: Order | undefined): asserts order is Order {
  if (!order) throw notFound('Pedido');
  if (order.status !== 'AWAITING_PAYMENT') {
    throw conflict('ORDER_NOT_PAYABLE', 'Este pedido não está aguardando pagamento.', { status: order.status });
  }
}

/** Código curto e legível do pedido, derivado do id (ex.: "3F9A2C1B"). */
export function shortCode(orderId: string): string {
  return orderId.replaceAll('-', '').slice(0, 8).toUpperCase();
}
