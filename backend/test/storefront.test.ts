import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from './helpers.js';

describe('loja servida pela API (STOREFRONT_DIR)', () => {
  let ctx: TestContext;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'loja-'));
    mkdirSync(join(directory, 'assets'));
    writeFileSync(join(directory, 'index.html'), '<title>Loja</title>');
    writeFileSync(join(directory, 'assets', 'app-abc123.js'), 'console.log(1)');
    ctx = await createTestContext({ STOREFRONT_DIR: directory });
  });
  afterAll(async () => {
    await ctx.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const get = (url: string) => ctx.app.inject({ method: 'GET', url });

  it('abre a loja na raiz e em endereços internos, com CSP restrita', async () => {
    for (const url of ['/', '/pedidos/123', '/admin']) {
      const response = await get(url);
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('Loja');
      expect(response.headers.get('content-security-policy')).toContain("script-src 'self';");
      expect(response.headers.get('x-frame-options')).toBe('DENY');
    }
  });

  it('guarda em cache longo só os arquivos com hash, e não troca um arquivo ausente pela loja', async () => {
    expect((await get('/assets/app-abc123.js')).headers.get('cache-control')).toContain('immutable');
    expect((await get('/')).headers.get('cache-control')).not.toContain('immutable');
    expect((await get('/assets/nao-existe.js')).statusCode).toBe(404);
  });

  it('não encobre a API: rota inexistente continua respondendo 404 em JSON', async () => {
    expect((await get('/api/products')).statusCode).toBe(200);
    const missing = await get('/api/nao-existe');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('ROUTE_NOT_FOUND');
    expect((await get('/docs/json')).json().openapi).toBeDefined();
  });

  it('/health/live responde sem consultar o banco', async () => {
    expect((await get('/health/live')).json()).toEqual({ status: 'ok' });
  });
});
