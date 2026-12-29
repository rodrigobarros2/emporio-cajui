import { pino, type DestinationStream, type Logger } from 'pino';
import { currentRequestId } from './request-context.js';

/**
 * Logs estruturados (JSON). Nunca registram credenciais nem assinaturas, e todo
 * registro feito dentro de uma requisição leva o `requestId` dela.
 */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = {
    level,
    redact: ['req.headers.authorization', 'req.headers["pagsmile-signature"]', 'req.headers.cookie'],
    mixin: () => {
      const requestId = currentRequestId();
      return requestId ? { requestId } : {};
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
