/**
 * Porta de saída para a gateway de pagamento. O restante da aplicação depende
 * só desta interface; trocar de provedor (ou usar o mock) não toca nas regras
 * de negócio.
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
  /** Status bruto devolvido pela gateway (ex.: PROCESSING). */
  providerStatus: string;
  /** Código "copia e cola" do PIX. */
  pixCode: string | null;
  /** QR code pronto (data URI ou URL), quando a gateway fornece. */
  pixQrImage: string | null;
  payUrl: string | null;
}

export interface ChargeSnapshot {
  providerTradeNo: string | null;
  providerStatus: string;
  /** Valor da cobrança na gateway, em centavos, quando informado. */
  amountCents: number | null;
  raw: unknown;
}

export interface PaymentGateway {
  readonly name: 'pagsmile' | 'mock';
  createPixCharge(input: CreatePixChargeInput): Promise<PixCharge>;
  /** Consulta o estado atual da cobrança direto na gateway. */
  getCharge(outTradeNo: string): Promise<ChargeSnapshot>;
}
