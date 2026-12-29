import { GatewayError } from '../../../shared/errors.js';

export interface GatewayRequest {
  url: URL;
  method: 'GET' | 'POST';
  /** Valor do header Authorization. Nunca entra em mensagens de erro nem em logs. */
  authorization: string;
  body?: unknown;
  timeoutMs: number;
  fetch: typeof fetch;
}

/**
 * Chamada HTTP comum às gateways: aplica o tempo limite e transforma falha de
 * rede, demora e corpo que não é JSON em GatewayError. Cada gateway interpreta
 * o status e o corpo do seu jeito.
 */
export async function requestJson(request: GatewayRequest): Promise<{ status: number; json: unknown }> {
  let response: Response;
  try {
    response = await request.fetch(request.url, {
      method: request.method,
      headers: {
        Authorization: request.authorization,
        ...(request.body === undefined ? {} : { 'Content-Type': 'application/json; charset=UTF-8' }),
      },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(request.timeoutMs),
    });
  } catch (cause) {
    const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
    throw new GatewayError(
      timedOut ? 'A gateway de pagamento demorou demais para responder.' : 'Não foi possível contatar a gateway de pagamento.',
      timedOut ? 'timeout' : 'network',
      { cause },
    );
  }

  try {
    return { status: response.status, json: await response.json() };
  } catch (cause) {
    throw new GatewayError(`Resposta inesperada da gateway (HTTP ${response.status}).`, 'invalid-body', { cause });
  }
}
