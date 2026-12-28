/** 1290 -> "12.90" (formato decimal que a gateway espera). */
export function centsToDecimalString(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new RangeError(`valor em centavos inválido: ${cents}`);
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/**
 * "12.9" | "12.90" | 12.9 -> 1290. Devolve null se não for um valor monetário
 * válido. A conversão é feita por texto para não depender de aritmética de float.
 */
export function decimalStringToCents(value: string | number): number | null {
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const cents = whole * 100 + fraction;
  return Number.isSafeInteger(cents) ? cents : null;
}
