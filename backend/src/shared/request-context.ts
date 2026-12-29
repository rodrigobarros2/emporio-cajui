import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

export const REQUEST_ID_HEADER = 'X-Request-Id';

const storage = new AsyncLocalStorage<{ requestId: string }>();

/**
 * Dá um id a cada requisição e o devolve no header X-Request-Id. O id fica
 * disponível para qualquer código executado por ela, então os serviços
 * registram logs rastreáveis sem receber a requisição como parâmetro.
 */
export const requestContext: RequestHandler = (_req, res, next) => {
  const requestId = randomUUID();
  res.setHeader(REQUEST_ID_HEADER, requestId);
  storage.run({ requestId }, next);
};

export const currentRequestId = (): string | undefined => storage.getStore()?.requestId;
