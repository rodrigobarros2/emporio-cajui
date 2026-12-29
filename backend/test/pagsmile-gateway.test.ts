import { describe, expect, it } from 'vitest';
import { PagsmileGateway, formatPagsmileTimestamp } from '../src/modules/payments/gateway/pagsmile.js';
import { GatewayError } from '../src/shared/errors.js';

/**
 * Testa o cliente da Pagsmile contra um `fetch` falso: confere o que enviamos
 * (URL, autenticação, corpo) e como interpretamos as respostas documentadas.
 * Não chama a rede.
 */
function createGateway(
  respond: (url: URL, init: RequestInit) => Response | Promise<Response>,
  integration: 'pix' | 'checkout' = 'pix',
) {
  const calls: Array<{ url: URL; init: RequestInit; body: any }> = [];
  const gateway = new PagsmileGateway({
    baseUrl: 'https://gateway-test.pagsmile.com',
    appId: 'app123',
    securityKey: 'key456',
    timeoutMs: 1000,
    integration,
    now: () => new Date('2026-12-28T15:04:05.678Z'),
    fetch: (async (input: URL, init: RequestInit) => {
      calls.push({ url: input, init, body: JSON.parse(String(init.body)) });
      return respond(input, init);
    }) as unknown as typeof fetch,
  });
  return { gateway, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const chargeInput = {
  outTradeNo: 'abc123',
  amountCents: 4270,
  subject: 'Pedido ABC',
  description: '2x Cajuína',
  notifyUrl: 'https://api.exemplo.com/api/webhooks/pagsmile',
  returnUrl: 'https://loja.exemplo.com/pedidos/123',
  customer: { id: 'buyer-1', name: 'Maria da Silva', email: 'maria@example.com', phone: '89999991234', document: '52998224725' },
};

describe('PagsmileGateway', () => {
  it('formata o timestamp como a API espera', () => {
    expect(formatPagsmileTimestamp(new Date('2026-01-02T03:04:05.999Z'))).toBe('2026-01-02 03:04:05');
  });

  it('cria cobrança PIX em /trade/pay com Basic auth e valor em decimal', async () => {
    const { gateway, calls } = createGateway(() =>
      json({
        code: '10000',
        msg: 'Success',
        trade_no: '2026122800001',
        out_trade_no: 'abc123',
        trade_status: 'PROCESSING',
        qr_code: '00020126...',
        qr_code_img: 'data:image/png;base64,AAAA',
        pay_url: 'https://checkout.exemplo/pay',
      }),
    );

    const charge = await gateway.createPixCharge(chargeInput);

    expect(calls).toHaveLength(1);
    const { url, init, body } = calls[0]!;
    expect(url.toString()).toBe('https://gateway-test.pagsmile.com/trade/pay');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('app123:key456').toString('base64')}`,
    );
    expect(body).toMatchObject({
      app_id: 'app123',
      method: 'PIX',
      out_trade_no: 'abc123',
      order_amount: '42.70',
      order_currency: 'BRL',
      timestamp: '2026-12-28 15:04:05',
      notify_url: 'https://api.exemplo.com/api/webhooks/pagsmile',
      customer: { identify: { type: 'CPF', number: '52998224725' } },
    });
    expect(charge).toEqual({
      providerTradeNo: '2026122800001',
      status: 'PENDING',
      providerStatus: 'PROCESSING',
      pixCode: '00020126...',
      pixQrImage: 'data:image/png;base64,AAAA',
      payUrl: 'https://checkout.exemplo/pay',
    });
  });

  it('no modo checkout, cria a cobrança em /trade/create e devolve a página de pagamento com retorno à loja', async () => {
    const { gateway, calls } = createGateway(
      () =>
        json({
          code: '10000',
          msg: 'Success',
          trade_no: '2026122800002',
          out_trade_no: 'abc123',
          web_url: 'https://checkout-test.pagsmile.com?prepay_id=xyz',
          prepay_id: 'xyz',
        }),
      'checkout',
    );

    const charge = await gateway.createPixCharge(chargeInput);

    expect(calls[0]!.url.pathname).toBe('/trade/create');
    expect(calls[0]!.body).toMatchObject({
      trade_type: 'WEB',
      method: 'PIX',
      order_amount: '42.70',
      regions: ['BRA'],
      return_url: 'https://loja.exemplo.com/pedidos/123',
    });
    expect(charge.pixCode).toBeNull();
    expect(charge.providerStatus).toBe('INITIAL');
    const payUrl = new URL(charge.payUrl!);
    expect(payUrl.host).toBe('checkout-test.pagsmile.com');
    expect(payUrl.searchParams.get('prepay_id')).toBe('xyz');
    expect(payUrl.searchParams.get('return_url')).toBe('https://loja.exemplo.com/pedidos/123');
  });

  it('consulta o estado em /trade/query e converte o valor para centavos', async () => {
    const { gateway, calls } = createGateway(() =>
      json({ code: '10000', msg: 'Success', trade_no: 'T1', out_trade_no: 'abc123', trade_status: 'SUCCESS', order_amount: '42.70' }),
    );

    const snapshot = await gateway.getCharge({ outTradeNo: 'abc123', providerTradeNo: null });

    expect(calls[0]!.url.pathname).toBe('/trade/query');
    expect(calls[0]!.body).toMatchObject({ app_id: 'app123', out_trade_no: 'abc123' });
    expect(snapshot).toMatchObject({ providerTradeNo: 'T1', providerStatus: 'SUCCESS', amountCents: 4270 });
  });

  it('transforma erro de negócio da gateway em GatewayError com o sub_code', async () => {
    const { gateway } = createGateway(() =>
      json({ code: '40002', msg: 'Business Failed', sub_code: 'duplicate-out_trade_no', sub_msg: 'out_trade_no is duplicate' }, 400),
    );

    const error = await gateway.createPixCharge(chargeInput).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).statusCode).toBe(502);
    expect((error as GatewayError).providerCode).toBe('duplicate-out_trade_no');
    expect((error as GatewayError).message).toContain('out_trade_no is duplicate');
  });

  it('não vaza credenciais nas mensagens de erro', async () => {
    const { gateway } = createGateway(() => {
      throw new TypeError('fetch failed');
    });
    const error = (await gateway.createPixCharge(chargeInput).catch((caught: unknown) => caught)) as GatewayError;
    expect(error).toBeInstanceOf(GatewayError);
    expect(error.providerCode).toBe('network');
    expect(error.message).not.toContain('key456');
  });

  it('trata resposta que não é JSON como erro da gateway', async () => {
    const { gateway } = createGateway(() => new Response('<html>502</html>', { status: 502 }));
    await expect(gateway.getCharge({ outTradeNo: 'abc123', providerTradeNo: null })).rejects.toMatchObject({ providerCode: 'invalid-body' });
  });

  it('recusa resposta de sucesso sem os campos esperados', async () => {
    const { gateway } = createGateway(() => json({ code: '10000', msg: 'Success' }));
    await expect(gateway.createPixCharge(chargeInput)).rejects.toMatchObject({ providerCode: 'invalid-shape' });
  });
});
