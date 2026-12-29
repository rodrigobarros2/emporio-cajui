import { randomUUID } from 'node:crypto';
import { GatewayError } from '../../../shared/errors.js';
import { mapPagsmileStatus } from './pagsmile-webhook.js';
import type { ChargeRef, ChargeSnapshot, CreatePixChargeInput, PaymentGateway, PixCharge, SimulatedOutcome } from './types.js';

interface MockCharge {
  tradeNo: string;
  status: string;
  amountCents: number;
}

/**
 * Gateway falsa, em memória. Existe para dois usos:
 *  1. testes automatizados, que não devem depender de rede;
 *  2. rodar o projeto localmente sem credenciais (PAYMENT_PROVIDER=mock).
 *
 * NÃO é a integração avaliada: as integrações reais estão em juntosefaz.ts e
 * pagsmile.ts. O mock imita os status da Pagsmile.
 */
export class MockGateway implements PaymentGateway {
  readonly name = 'mock' as const;
  private readonly charges = new Map<string, MockCharge>();
  /** Se preenchido, a próxima criação de cobrança falha com esta mensagem. */
  failNextCreateWith: string | null = null;

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    if (this.failNextCreateWith) {
      const message = this.failNextCreateWith;
      this.failNextCreateWith = null;
      throw new GatewayError(message, 'mock-failure');
    }
    if (this.charges.has(input.outTradeNo)) {
      throw new GatewayError('A gateway recusou a operação: out_trade_no is duplicate.', 'duplicate-out_trade_no');
    }

    const tradeNo = `MOCK${Date.now()}${Math.floor(Math.random() * 1000)}`;
    this.charges.set(input.outTradeNo, { tradeNo, status: 'PROCESSING', amountCents: input.amountCents });

    return {
      providerTradeNo: tradeNo,
      status: 'PENDING',
      providerStatus: 'PROCESSING',
      // Texto no formato geral de um "copia e cola", mas claramente falso.
      pixCode: `00020126MOCK-PIX-NAO-PAGAR-${randomUUID()}5204000053039865802BR6304MOCK`,
      pixQrImage: null,
      payUrl: null,
    };
  }

  async getCharge({ outTradeNo }: ChargeRef): Promise<ChargeSnapshot> {
    const charge = this.charges.get(outTradeNo);
    if (!charge) {
      // O mock vive em memória: depois de reiniciar a API, cobranças antigas
      // somem. Tratá-las como expiradas deixa a pessoa gerar um novo PIX.
      return {
        providerTradeNo: null,
        status: 'EXPIRED',
        providerStatus: 'EXPIRED',
        amountCents: null,
        raw: { note: 'cobrança perdida ao reiniciar o mock' },
      };
    }
    return {
      providerTradeNo: charge.tradeNo,
      status: mapPagsmileStatus(charge.status),
      providerStatus: charge.status,
      amountCents: charge.amountCents,
      raw: { ...charge },
    };
  }

  /** Como em uma gateway real, só encerra o que ainda está em aberto. */
  async cancel(ref: ChargeRef): Promise<ChargeSnapshot> {
    const charge = this.charges.get(ref.outTradeNo);
    if (charge?.status === 'PROCESSING') charge.status = 'CANCEL';
    return this.getCharge(ref);
  }

  async simulate(ref: ChargeRef, outcome: SimulatedOutcome): Promise<ChargeSnapshot> {
    this.setStatus(ref.outTradeNo, outcome);
    return this.getCharge(ref);
  }

  /** Muda a cobrança só na gateway, como se o cliente tivesse pago sem a loja saber ainda. */
  setStatus(outTradeNo: string, providerStatus: string): void {
    const charge = this.charges.get(outTradeNo);
    if (!charge) throw new GatewayError('Cobrança não existe no mock.', 'trade-not-exist');
    charge.status = providerStatus;
  }
}
