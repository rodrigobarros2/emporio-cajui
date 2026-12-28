import { describe, expect, it } from 'vitest';
import { formatMoney, isValidCpf, maskCpf, maskPhone } from './format';

describe('format', () => {
  it('formata centavos em reais', () => {
    expect(formatMoney(1290).replace(/\s/g, ' ')).toBe('R$ 12,90');
    expect(formatMoney(1199000).replace(/\s/g, ' ')).toBe('R$ 11.990,00');
  });

  it('aplica a máscara de CPF progressivamente', () => {
    expect(maskCpf('529')).toBe('529');
    expect(maskCpf('5299822')).toBe('529.982.2');
    expect(maskCpf('52998224725')).toBe('529.982.247-25');
    expect(maskCpf('529.982.247-25999')).toBe('529.982.247-25');
  });

  it('aplica a máscara de telefone fixo e celular', () => {
    expect(maskPhone('89')).toBe('(89');
    expect(maskPhone('8935221234')).toBe('(89) 3522-1234');
    expect(maskPhone('89999991234')).toBe('(89) 99999-1234');
  });

  it('valida CPF pelos dígitos verificadores', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('000.000.000-00')).toBe(false);
  });
});
