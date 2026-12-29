import type { PaymentStatus } from '../../../db/schema.js';

/**
 * Porta de saída para a gateway de pagamento. O restante da aplicação depende
 * só desta interface; trocar de provedor (ou usar o mock) não toca nas regras
 * de negócio. Cada gateway traduz os próprios status para os nossos.
 */
export interface CreatePixChargeInput {
  /** Identificador único gerado por nós (out_trade_no). */
  outTradeNo: string;
  amountCents: number;
  subject: string;
  description: string;
  notifyUrl: string;
  /** Para onde a pessoa volta depois de pagar em uma página hospedada pela gateway. */
  returnUrl: string;
  customer: {
    id: string;
    name: string;
    email: string;
    phone: string;
    /** CPF só com dígitos. */
    document: string;
  };
}

export interface PixCharge {
  providerTradeNo: string;
  /** Status já traduzido; null = desconhecido. */
  status: PaymentStatus | null;
  /** Status bruto devolvido pela gateway (ex.: PROCESSING). */
  providerStatus: string;
  /** Código "copia e cola" do PIX. */
  pixCode: string | null;
  /** QR code pronto (data URI ou URL), quando a gateway fornece. */
  pixQrImage: string | null;
  payUrl: string | null;
}

/** Como localizar uma cobrança: há gateways que consultam pelo nosso id e outras pelo delas. */
export interface ChargeRef {
  outTradeNo: string;
  providerTradeNo: string | null;
}

export interface ChargeSnapshot {
  providerTradeNo: string | null;
  /** Status já traduzido; null = sem efeito sobre o pagamento. */
  status: PaymentStatus | null;
  providerStatus: string;
  /** Valor da cobrança na gateway, em centavos, quando informado. */
  amountCents: number | null;
  raw: unknown;
}

export const SIMULATED_OUTCOMES = ['SUCCESS', 'REFUSED', 'EXPIRED', 'CANCEL'] as const;
export type SimulatedOutcome = (typeof SIMULATED_OUTCOMES)[number];

export interface PaymentGateway {
  readonly name: 'pagsmile' | 'juntosefaz' | 'mock';
  createPixCharge(input: CreatePixChargeInput): Promise<PixCharge>;
  /** Consulta o estado atual da cobrança direto na gateway. */
  getCharge(ref: ChargeRef): Promise<ChargeSnapshot>;
  /**
   * Pede à gateway que encerre uma cobrança em aberto. A resposta traz o status
   * que valeu: se ela já tinha sido paga, vem como aprovada. Opcional, porque nem
   * toda gateway documenta essa operação.
   */
  cancel?(ref: ChargeRef): Promise<ChargeSnapshot>;
  /**
   * Produz um resultado para uma cobrança de teste. Só existe em gateways cujo
   * PIX não pode ser pago; sem ele, a rota de simulação nem é registrada.
   */
  simulate?(ref: ChargeRef, outcome: SimulatedOutcome): Promise<ChargeSnapshot>;
}
