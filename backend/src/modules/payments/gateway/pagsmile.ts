import { z } from 'zod';
import { GatewayError } from '../../../shared/errors.js';
import { toAuditPayload } from './pagsmile-webhook.js';
import { centsToDecimalString, decimalStringToCents } from '../../../shared/money.js';
import type { ChargeSnapshot, CreatePixChargeInput, PaymentGateway, PixCharge } from './types.js';

export interface PagsmileConfig {
  baseUrl: string;
  appId: string;
  securityKey: string;
  timeoutMs: number;
  /**
   * Forma de integração:
   * - "pix": API direta (`/trade/pay`). O QR code aparece na nossa própria tela.
   * - "checkout": página de pagamento hospedada pela Pagsmile (`/trade/create`).
   *   Usada quando o app da Pagsmile não tem a API direta habilitada, caso em
   *   que `/trade/pay` responde "trade type restricted".
   */
  integration: 'pix' | 'checkout';
  /** Injetável para testes. */
  fetch?: typeof fetch;
  now?: () => Date;
}

const SUCCESS_CODE = '10000';

/** Campos comuns a toda resposta da Pagsmile. O resto é opcional e varia por endpoint. */
const baseResponseSchema = z.looseObject({
  code: z.coerce.string(),
  msg: z.string().optional(),
  sub_code: z.string().optional(),
  sub_msg: z.string().optional(),
});

const createResponseSchema = baseResponseSchema.extend({
  trade_no: z.string(),
  web_url: z.string().min(1),
  prepay_id: z.string().nullish(),
});

const payResponseSchema = baseResponseSchema.extend({
  trade_no: z.string(),
  trade_status: z.string().optional(),
  qr_code: z.string().nullish(),
  qr_code_img: z.string().nullish(),
  qr_code_url: z.string().nullish(),
  pay_url: z.string().nullish(),
  web_url: z.string().nullish(),
});

const queryResponseSchema = baseResponseSchema.extend({
  trade_no: z.string().nullish(),
  trade_status: z.string(),
  order_amount: z.union([z.string(), z.number()]).nullish(),
});

/** A Pagsmile espera "yyyy-MM-dd HH:mm:ss". Usamos UTC. */
export function formatPagsmileTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Cliente da API de Payin da Pagsmile (PIX no Brasil).
 * Documentação: https://docs.pagsmile.com/payin/submit-a-payin/brazil/pix
 *
 * A autenticação é Basic com base64(app_id:security_key). Essas credenciais
 * existem só aqui no backend e nunca aparecem em logs nem em mensagens de erro.
 */
export class PagsmileGateway implements PaymentGateway {
  readonly name = 'pagsmile' as const;
  private readonly authorization: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly config: PagsmileConfig) {
    const token = Buffer.from(`${config.appId}:${config.securityKey}`, 'utf8').toString('base64');
    this.authorization = `Basic ${token}`;
    this.fetchImpl = config.fetch ?? fetch;
    this.now = config.now ?? (() => new Date());
  }

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    return this.config.integration === 'checkout' ? this.createHostedCheckout(input) : this.createDirectPix(input);
  }

  /**
   * Página de pagamento hospedada: a Pagsmile devolve uma `web_url` e a pessoa
   * paga lá. O `return_url` traz a pessoa de volta para a tela do pedido.
   * Documentação: https://docs.pagsmile.com/payin/checkout-page/general
   */
  private async createHostedCheckout(input: CreatePixChargeInput): Promise<PixCharge> {
    const body = {
      app_id: this.config.appId,
      method: 'PIX',
      trade_type: 'WEB',
      out_trade_no: input.outTradeNo,
      notify_url: input.notifyUrl,
      return_url: input.returnUrl,
      timestamp: formatPagsmileTimestamp(this.now()),
      subject: input.subject.slice(0, 128),
      content: (input.description || input.subject).slice(0, 255),
      order_amount: centsToDecimalString(input.amountCents),
      order_currency: 'BRL',
      buyer_id: input.customer.id,
      regions: ['BRA'],
      customer: {
        name: input.customer.name,
        email: input.customer.email,
        phone: input.customer.phone,
        identify: { type: 'CPF', number: input.customer.document },
      },
    };

    const data = await this.post('/trade/create', body, createResponseSchema);
    const payUrl = new URL(data.web_url);
    payUrl.searchParams.set('return_url', input.returnUrl);
    return {
      providerTradeNo: data.trade_no,
      providerStatus: 'INITIAL',
      pixCode: null,
      pixQrImage: null,
      payUrl: payUrl.toString(),
    };
  }

  private async createDirectPix(input: CreatePixChargeInput): Promise<PixCharge> {
    const body = {
      app_id: this.config.appId,
      method: 'PIX',
      out_trade_no: input.outTradeNo,
      notify_url: input.notifyUrl,
      timestamp: formatPagsmileTimestamp(this.now()),
      subject: input.subject.slice(0, 128),
      content: input.description.slice(0, 255),
      order_amount: centsToDecimalString(input.amountCents),
      order_currency: 'BRL',
      buyer_id: input.customer.id,
      customer: {
        name: input.customer.name,
        email: input.customer.email,
        phone: input.customer.phone,
        identify: { type: 'CPF', number: input.customer.document },
      },
    };

    const data = await this.post('/trade/pay', body, payResponseSchema);
    return {
      providerTradeNo: data.trade_no,
      providerStatus: data.trade_status ?? 'PROCESSING',
      pixCode: data.qr_code ?? null,
      pixQrImage: data.qr_code_img ?? data.qr_code_url ?? null,
      payUrl: data.pay_url ?? data.web_url ?? null,
    };
  }

  async getCharge(outTradeNo: string): Promise<ChargeSnapshot> {
    const body = {
      app_id: this.config.appId,
      timestamp: formatPagsmileTimestamp(this.now()),
      out_trade_no: outTradeNo,
    };
    const data = await this.post('/trade/query', body, queryResponseSchema);
    return {
      providerTradeNo: data.trade_no ?? null,
      providerStatus: data.trade_status,
      amountCents: data.order_amount == null ? null : decimalStringToCents(data.order_amount),
      raw: toAuditPayload(data),
    };
  }

  private async post<T extends z.ZodType>(path: string, body: unknown, schema: T): Promise<z.infer<T>> {
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.config.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          Authorization: this.authorization,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
      throw new GatewayError(
        timedOut ? 'A gateway de pagamento demorou demais para responder.' : 'Não foi possível contatar a gateway de pagamento.',
        timedOut ? 'timeout' : 'network',
        { cause },
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (cause) {
      throw new GatewayError(`Resposta inesperada da gateway (HTTP ${response.status}).`, 'invalid-body', { cause });
    }

    // A Pagsmile devolve erros de negócio com `code` diferente de 10000 e um
    // `sub_code` legível (ex.: duplicate-out_trade_no), às vezes com HTTP 200.
    const base = baseResponseSchema.safeParse(json);
    if (!base.success) {
      throw new GatewayError(`Resposta inesperada da gateway (HTTP ${response.status}).`, 'invalid-body');
    }
    if (base.data.code !== SUCCESS_CODE) {
      const reason = base.data.sub_msg ?? base.data.msg ?? 'erro desconhecido';
      throw new GatewayError(`A gateway recusou a operação: ${reason}.`, base.data.sub_code ?? base.data.code);
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new GatewayError('A gateway respondeu em um formato inesperado.', 'invalid-shape', { cause: parsed.error });
    }
    return parsed.data;
  }
}
