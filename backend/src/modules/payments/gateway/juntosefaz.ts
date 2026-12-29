import { z } from 'zod';
import type { PaymentStatus } from '../../../db/schema.js';
import { GatewayError } from '../../../shared/errors.js';
import { centsToDecimalString, decimalStringToCents } from '../../../shared/money.js';
import { requestJson } from './http.js';
import type {
  ChargeRef,
  ChargeSnapshot,
  CreatePixChargeInput,
  PaymentGateway,
  PixCharge,
  SimulatedOutcome,
} from './types.js';

export interface JuntosSeFazConfig {
  /** Ex.: https://www.juntosefaz.com.br/gateway/api/v1 */
  baseUrl: string;
  token: string;
  timeoutMs: number;
  /** Injetável para testes. */
  fetch?: typeof fetch;
}

const paymentResponseSchema = z.looseObject({
  id: z.string().min(1),
  status: z.string().min(1),
  amount: z.number().optional(),
  currency: z.string().optional(),
  reference: z.string().optional(),
  pix_code: z.string().optional(),
});
type PaymentResponse = z.infer<typeof paymentResponseSchema>;

/** Ação da API que produz cada resultado. */
const ACTIONS: Record<SimulatedOutcome, string> = {
  SUCCESS: 'approve',
  REFUSED: 'decline',
  EXPIRED: 'expire',
  CANCEL: 'cancel',
};

const AUDIT_FIELDS = ['id', 'reference', 'status', 'amount', 'currency', 'environment', 'simulated', 'created_at'] as const;

/** Traduz o status da Juntos Se Faz para o nosso. null = sem efeito sobre o pagamento. */
export function mapJuntosSeFazStatus(status: string): PaymentStatus | null {
  switch (status.toLowerCase()) {
    case 'pending':
      return 'PENDING';
    case 'approved':
      return 'SUCCEEDED';
    case 'declined':
    case 'failed':
      return 'FAILED';
    case 'expired':
      return 'EXPIRED';
    case 'canceled':
    case 'cancelled':
      return 'CANCELED';
    case 'refunded':
      return 'REFUNDED';
    default:
      return null;
  }
}

/**
 * Cliente da API de staging da Juntos Se Faz.
 * Documentação: https://www.juntosefaz.com.br/gateway/docs
 *
 * O staging não guarda estado: a consulta de um pagamento devolve sempre
 * "pending", o PIX não pode ser pago e nenhum webhook é documentado. O
 * resultado vem da resposta das ações da própria API (`/approve`, `/decline`,
 * `/expire`), chamadas aqui em `simulate`.
 *
 * A documentação pede só dados fictícios, então nenhum dado do cliente é enviado.
 */
export class JuntosSeFazGateway implements PaymentGateway {
  readonly name = 'juntosefaz' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(private readonly config: JuntosSeFazConfig) {
    this.fetchImpl = config.fetch ?? fetch;
    // Com a barra no fim, `new URL('payments', base)` preserva o caminho /api/v1.
    this.baseUrl = `${config.baseUrl.replace(/\/+$/, '')}/`;
  }

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    const payment = await this.call('POST', 'payments', {
      amount: Number(centsToDecimalString(input.amountCents)),
      currency: 'BRL',
      method: 'pix',
      reference: input.outTradeNo,
      description: input.subject,
    });
    if (!payment.pix_code) {
      throw new GatewayError('A gateway respondeu sem o código PIX.', 'invalid-shape');
    }
    return {
      providerTradeNo: payment.id,
      status: mapJuntosSeFazStatus(payment.status),
      providerStatus: payment.status,
      pixCode: payment.pix_code,
      pixQrImage: null,
      payUrl: null,
    };
  }

  async getCharge(ref: ChargeRef): Promise<ChargeSnapshot> {
    const id = requireId(ref);
    return this.toSnapshot(id, await this.call('GET', `payments/${encodeURIComponent(id)}`));
  }

  async cancel(ref: ChargeRef): Promise<ChargeSnapshot> {
    const id = requireId(ref);
    const path = `payments/${encodeURIComponent(id)}/cancel`;
    return this.toSnapshot(id, await this.call('POST', path, { reason: 'encerrada pela loja' }));
  }

  async simulate(ref: ChargeRef, outcome: SimulatedOutcome): Promise<ChargeSnapshot> {
    const id = requireId(ref);
    const path = `payments/${encodeURIComponent(id)}/${ACTIONS[outcome]}`;
    return this.toSnapshot(id, await this.call('POST', path, { reference: ref.outTradeNo }));
  }

  private toSnapshot(expectedId: string, payment: PaymentResponse): ChargeSnapshot {
    if (payment.id !== expectedId) {
      throw new GatewayError('A gateway respondeu sobre outra cobrança.', 'id-mismatch');
    }
    return {
      providerTradeNo: payment.id,
      status: mapJuntosSeFazStatus(payment.status),
      providerStatus: payment.status,
      amountCents: payment.amount === undefined ? null : decimalStringToCents(payment.amount),
      raw: Object.fromEntries(AUDIT_FIELDS.filter((field) => payment[field] != null).map((field) => [field, payment[field]])),
    };
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<PaymentResponse> {
    const { status, json } = await requestJson({
      url: new URL(path, this.baseUrl),
      method,
      authorization: `Bearer ${this.config.token}`,
      body,
      timeoutMs: this.config.timeoutMs,
      fetch: this.fetchImpl,
    });

    if (status < 200 || status >= 300) {
      const parsed = z.looseObject({ error: z.string() }).safeParse(json);
      const code = parsed.success ? parsed.data.error : `http-${status}`;
      throw new GatewayError(`A gateway recusou a operação: ${code}.`, code);
    }

    const parsed = paymentResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new GatewayError('A gateway respondeu em um formato inesperado.', 'invalid-shape', { cause: parsed.error });
    }
    return parsed.data;
  }
}

function requireId(ref: ChargeRef): string {
  if (!ref.providerTradeNo) throw new GatewayError('Cobrança sem identificador na gateway.', 'missing-id');
  return ref.providerTradeNo;
}
