/**
 * Erro de negócio com status HTTP e código estável. O handler global converte
 * qualquer AppError no corpo padrão { error: { code, message, details } }.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} não encontrado.`);

export const conflict = (code: string, message: string, details?: unknown) =>
  new AppError(409, code, message, details);

export const unprocessable = (code: string, message: string, details?: unknown) =>
  new AppError(422, code, message, details);

/** Falha ao falar com a gateway de pagamento. Vira 502 para o cliente. */
export class GatewayError extends AppError {
  constructor(
    message: string,
    readonly providerCode?: string,
    options?: { cause?: unknown },
  ) {
    super(502, 'PAYMENT_GATEWAY_ERROR', message);
    this.name = 'GatewayError';
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}
