import express, { Router, type RequestHandler } from 'express';
import { join } from 'node:path';

/**
 * Serve os arquivos da loja pela própria API, para hospedagens com um contêiner
 * só (Render). No Docker Compose e na AWS quem faz isto é o nginx: as regras
 * daqui repetem as de frontend/nginx.conf e frontend/security-headers.conf.
 */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(), payment=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

/** Rotas que são da API: nunca respondem com a página da loja. */
const API_PATHS = /^\/(api|docs|health)(\/|$)/;

export function storefront(directory: string): Router {
  const router = Router();

  const headers: RequestHandler = (req, res, next) => {
    if (API_PATHS.test(req.path)) return next('router');
    res.set(SECURITY_HEADERS);
    next();
  };
  router.use(headers);

  // Arquivos com hash no nome podem ficar em cache por muito tempo.
  router.use('/assets', express.static(join(directory, 'assets'), { immutable: true, maxAge: '1y' }));
  router.use('/produtos', express.static(join(directory, 'produtos'), { maxAge: '1d' }));
  // Um arquivo que falta é 404, e não a página da loja.
  router.use(['/assets', '/produtos'], (_req, res) => {
    res.sendStatus(404);
  });
  router.use(express.static(directory));

  // SPA: qualquer outro endereço abre a loja (ex.: /pedidos/123).
  router.get('/{*path}', (_req, res) => {
    res.sendFile('index.html', { root: directory });
  });
  return router;
}
