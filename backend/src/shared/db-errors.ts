const UNIQUE_VIOLATION = '23505';

/**
 * Identifica violação de índice único do Postgres. O Drizzle embrulha o erro
 * do driver em `cause`, então olhamos os dois níveis.
 */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current && typeof current === 'object'; depth++) {
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
