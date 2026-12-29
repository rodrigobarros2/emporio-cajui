import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { mapPagsmileStatus, signPagsmileBody, verifyPagsmileSignature } from '../src/modules/payments/gateway/pagsmile-webhook.js';
import { canTransition, isFinal } from '../src/modules/payments/state-machine.js';
import { isValidCpf, maskCpf } from '../src/shared/cpf.js';
import { centsToDecimalString, decimalStringToCents } from '../src/shared/money.js';

describe('CPF', () => {
  it('aceita CPF válido com ou sem máscara', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('52998224725')).toBe(true);
  });

  it('recusa dígito verificador errado, tamanho errado e sequências repetidas', () => {
    expect(isValidCpf('529.982.247-26')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCpf('')).toBe(false);
  });

  it('mascara para exibição', () => {
    expect(maskCpf('52998224725')).toBe('***.982.247-**');
  });
});

describe('dinheiro', () => {
  it('converte centavos para o formato decimal da gateway', () => {
    expect(centsToDecimalString(1290)).toBe('12.90');
    expect(centsToDecimalString(5)).toBe('0.05');
    expect(centsToDecimalString(1199000)).toBe('11990.00');
  });

  it('converte decimal para centavos sem erro de ponto flutuante', () => {
    expect(decimalStringToCents('12.01')).toBe(1201);
    expect(decimalStringToCents('12.9')).toBe(1290);
    expect(decimalStringToCents('19.99')).toBe(1999);
    expect(decimalStringToCents(74.7)).toBe(7470);
  });

  it('devolve null para valores inválidos', () => {
    expect(decimalStringToCents('12,90')).toBeNull();
    expect(decimalStringToCents('-1')).toBeNull();
    expect(decimalStringToCents('1.234')).toBeNull();
    expect(decimalStringToCents('abc')).toBeNull();
  });
});

describe('máquina de estados do pagamento', () => {
  it('só aprova a partir de INITIATED ou PENDING', () => {
    expect(canTransition('PENDING', 'SUCCEEDED')).toBe(true);
    expect(canTransition('INITIATED', 'SUCCEEDED')).toBe(true);
    for (const from of ['FAILED', 'CANCELED', 'EXPIRED', 'REFUNDED', 'SUCCEEDED'] as const) {
      expect(canTransition(from, 'SUCCEEDED')).toBe(false);
    }
  });

  it('pagamento aprovado não volta atrás, só pode ser estornado', () => {
    expect(canTransition('SUCCEEDED', 'PENDING')).toBe(false);
    expect(canTransition('SUCCEEDED', 'FAILED')).toBe(false);
    expect(canTransition('SUCCEEDED', 'CANCELED')).toBe(false);
    expect(canTransition('SUCCEEDED', 'REFUNDED')).toBe(true);
  });

  it('estados finais não têm saída', () => {
    expect(isFinal('FAILED')).toBe(true);
    expect(isFinal('CANCELED')).toBe(true);
    expect(isFinal('EXPIRED')).toBe(true);
    expect(isFinal('REFUNDED')).toBe(true);
    expect(isFinal('PENDING')).toBe(false);
  });

  it('traduz os status da Pagsmile', () => {
    expect(mapPagsmileStatus('SUCCESS')).toBe('SUCCEEDED');
    expect(mapPagsmileStatus('PROCESSING')).toBe('PENDING');
    expect(mapPagsmileStatus('CANCEL')).toBe('CANCELED');
    expect(mapPagsmileStatus('EXPIRED')).toBe('EXPIRED');
    expect(mapPagsmileStatus('REFUSED')).toBe('FAILED');
    expect(mapPagsmileStatus('REFUNDED')).toBe('REFUNDED');
    expect(mapPagsmileStatus('DISPUTE')).toBeNull();
    expect(mapPagsmileStatus('QUALQUER_COISA')).toBeNull();
  });
});

describe('assinatura do webhook', () => {
  const secret = 'segredo';
  const rawBody = '{"trade_no":"1","trade_status":"SUCCESS"}';
  const now = new Date('2026-12-28T12:00:00Z');
  const t = Math.floor(now.getTime() / 1000);
  const verify = (header: string | undefined, body = rawBody) =>
    verifyPagsmileSignature({ rawBody: body, header, secret, toleranceSeconds: 300, now });

  it('aceita assinatura correta dentro da tolerância', () => {
    expect(verify(`t=${t},v2=${signPagsmileBody(rawBody, secret)}`)).toEqual({ valid: true });
    expect(verify(`t=${t - 200}, v2=${signPagsmileBody(rawBody, secret)}`)).toEqual({ valid: true });
  });

  it('aceita timestamp em milissegundos', () => {
    expect(verify(`t=${t * 1000},v2=${signPagsmileBody(rawBody, secret)}`)).toEqual({ valid: true });
  });

  it('recusa corpo adulterado', () => {
    const header = `t=${t},v2=${signPagsmileBody(rawBody, secret)}`;
    expect(verify(header, rawBody.replace('SUCCESS', 'REFUSED'))).toEqual({ valid: false, reason: 'mismatch' });
  });

  it('recusa assinatura feita com outro segredo', () => {
    expect(verify(`t=${t},v2=${signPagsmileBody(rawBody, 'outro')}`)).toEqual({ valid: false, reason: 'mismatch' });
  });

  it('recusa timestamp fora da tolerância (replay)', () => {
    expect(verify(`t=${t - 3600},v2=${signPagsmileBody(rawBody, secret)}`)).toEqual({
      valid: false,
      reason: 'stale-timestamp',
    });
  });

  it('recusa header ausente ou malformado', () => {
    expect(verify(undefined)).toEqual({ valid: false, reason: 'missing-header' });
    expect(verify('v2=abc')).toEqual({ valid: false, reason: 'malformed-header' });
    expect(verify(`t=${t}`)).toEqual({ valid: false, reason: 'malformed-header' });
  });
});

describe('configuração', () => {
  const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', JWT_SECRET: 'x'.repeat(32) };

  it('exige credenciais quando o provedor é pagsmile', () => {
    expect(() => loadEnv({ ...base, PAYMENT_PROVIDER: 'pagsmile' })).toThrow(/PAGSMILE_APP_ID/);
  });

  it('exige o token quando o provedor é juntosefaz', () => {
    expect(() => loadEnv({ ...base, PAYMENT_PROVIDER: 'juntosefaz' })).toThrow(/JUNTOSEFAZ_TOKEN/);
    expect(loadEnv({ ...base, PAYMENT_PROVIDER: 'juntosefaz', JUNTOSEFAZ_TOKEN: 't' }).PAYMENT_PROVIDER).toBe('juntosefaz');
  });

  it('trata variável vazia como não definida', () => {
    expect(() => loadEnv({ ...base, PAYMENT_PROVIDER: 'pagsmile', PAGSMILE_APP_ID: '', PAGSMILE_SECURITY_KEY: '' })).toThrow(
      /PAGSMILE_SECURITY_KEY/,
    );
  });

  it('exige um JWT_SECRET longo', () => {
    expect(() => loadEnv({ ...base, PAYMENT_PROVIDER: 'mock', JWT_SECRET: 'curto' })).toThrow(/JWT_SECRET/);
  });

  it('aceita várias origens separadas por vírgula e recusa endereço incompleto', () => {
    const env = loadEnv({ ...base, PAYMENT_PROVIDER: 'mock', FRONTEND_URL: 'http://localhost:5173, https://loja.exemplo.com/' });
    expect(env.FRONTEND_URL).toEqual(['http://localhost:5173', 'https://loja.exemplo.com']);
    expect(() => loadEnv({ ...base, PAYMENT_PROVIDER: 'mock', FRONTEND_URL: 'http://a.com,loja' })).toThrow(/FRONTEND_URL/);
  });

  it('sobe em modo mock sem credenciais', () => {
    const env = loadEnv({ ...base, PAYMENT_PROVIDER: 'mock' });
    expect(env.PORT).toBe(3333);
    expect(env.PAYMENT_PROVIDER).toBe('mock');
  });
});
