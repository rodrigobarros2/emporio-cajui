import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { PaymentStatus } from '../../../db/schema.js';

export type SignatureCheck =
  | { valid: true }
  | { valid: false; reason: 'missing-header' | 'malformed-header' | 'stale-timestamp' | 'mismatch' };

export function signPagsmileBody(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

/**
 * Valida o header `Pagsmile-Signature: t=<unix>,v2=<hmac sha256 em hex>`.
 * Documentação: https://docs.pagsmile.com/reference/payin/notification/security
 *
 * - O HMAC é calculado sobre o corpo bruto, exatamente como chegou. Reserializar
 *   o JSON mudaria a assinatura, por isso a rota recebe o corpo como texto.
 * - A comparação é em tempo constante, para não vazar a assinatura por timing.
 * - O timestamp precisa estar dentro da tolerância, o que limita replays.
 */
export function verifyPagsmileSignature(params: {
  rawBody: string;
  header: string | undefined;
  secret: string;
  toleranceSeconds: number;
  now?: Date;
}): SignatureCheck {
  const { rawBody, header, secret, toleranceSeconds } = params;
  if (!header) return { valid: false, reason: 'missing-header' };

  const parts = new Map<string, string>();
  for (const element of header.split(',')) {
    const separator = element.indexOf('=');
    if (separator === -1) continue;
    parts.set(element.slice(0, separator).trim(), element.slice(separator + 1).trim());
  }

  const timestamp = Number(parts.get('t'));
  const signature = parts.get('v2');
  if (!signature || !Number.isFinite(timestamp) || !/^[0-9a-f]{64}$/i.test(signature)) {
    return { valid: false, reason: 'malformed-header' };
  }

  const expected = Buffer.from(signPagsmileBody(rawBody, secret), 'hex');
  const received = Buffer.from(signature, 'hex');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { valid: false, reason: 'mismatch' };
  }

  // A documentação não diz se `t` vem em segundos ou milissegundos; aceitamos os dois.
  const timestampSeconds = timestamp > 1e11 ? timestamp / 1000 : timestamp;
  const nowSeconds = (params.now ?? new Date()).getTime() / 1000;
  if (Math.abs(nowSeconds - timestampSeconds) > toleranceSeconds) {
    return { valid: false, reason: 'stale-timestamp' };
  }

  return { valid: true };
}

/** Campos da notificação que usamos. Os demais são aceitos, mas não são gravados. */
export const pagsmileNotificationSchema = z.looseObject({
  trade_no: z.string().min(1),
  out_trade_no: z.string().min(1),
  app_id: z.coerce.string().optional(),
  trade_status: z.string().min(1),
  amount: z.union([z.string(), z.number()]).optional(),
  currency: z.string().optional(),
  method: z.string().optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
  /** Presente apenas em notificações de estorno. */
  out_request_no: z.string().nullish(),
});

export type PagsmileNotification = z.infer<typeof pagsmileNotificationSchema>;

/** Campos operacionais guardados no histórico de eventos. */
const AUDIT_FIELDS = [
  'trade_no',
  'out_trade_no',
  'out_request_no',
  'app_id',
  'trade_status',
  'amount',
  'order_amount',
  'currency',
  'order_currency',
  'method',
  'timestamp',
  'channel_tracking_id', // identificador fim a fim (E2E) do PIX, útil para conciliar com o banco
] as const;

/**
 * Reduz uma resposta ou notificação da Pagsmile ao que interessa para auditoria.
 * As notificações de PIX trazem CPF, telefone e conta bancária de quem pagou;
 * a loja não precisa desses dados, então eles não são guardados.
 */
export function toAuditPayload(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(AUDIT_FIELDS.filter((field) => payload[field] != null).map((field) => [field, payload[field]]));
}

/**
 * Traduz o trade_status da Pagsmile para o nosso estado. Devolve null para
 * estados que não mudam o pagamento do nosso ponto de vista (ex.: disputas em
 * andamento), que são apenas registrados no histórico.
 */
export function mapPagsmileStatus(tradeStatus: string): PaymentStatus | null {
  switch (tradeStatus.toUpperCase()) {
    case 'SUCCESS':
      return 'SUCCEEDED';
    case 'INITIAL':
    case 'PROCESSING':
    case 'RISK_CONTROLLING':
      return 'PENDING';
    case 'CANCEL':
    case 'CANCELED':
    case 'CANCELLED':
      return 'CANCELED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'REFUSED':
    case 'FAILED':
      return 'FAILED';
    case 'REFUNDED':
    case 'CHARGEBACK':
      return 'REFUNDED';
    default:
      return null;
  }
}
