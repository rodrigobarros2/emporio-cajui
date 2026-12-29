import { afterEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from './helpers.js';

let ctx: TestContext;
afterEach(() => ctx.close());

/** Erra a senha 11 vezes, trocando o X-Forwarded-For a cada tentativa. */
async function bruteForce() {
  const statuses: number[] = [];
  for (let attempt = 1; attempt <= 11; attempt++) {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': `203.0.113.${attempt}` },
      payload: { email: 'alguem@cajui.test', password: 'errada' },
    });
    statuses.push(response.statusCode);
  }
  return statuses;
}

// O limite fica desligado com NODE_ENV=test, então estes testes sobem a API em modo development.
describe('limite de tentativas de login', () => {
  it('não é burlado forjando X-Forwarded-For quando a API é acessada direto', async () => {
    ctx = await createTestContext({ NODE_ENV: 'development' });
    const statuses = await bruteForce();
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
  });

  it('separa clientes pelo IP informado por um proxy confiável', async () => {
    ctx = await createTestContext({ NODE_ENV: 'development', TRUST_PROXY_HOPS: '1' });
    expect(await bruteForce()).toEqual(Array(11).fill(401));
  });
});

describe('limite da simulação', () => {
  it('impede que a rota pública dispare chamadas sem fim à gateway', async () => {
    ctx = await createTestContext({ NODE_ENV: 'development' });
    const statuses: number[] = [];
    for (let attempt = 1; attempt <= 31; attempt++) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/dev/payments/00000000-0000-4000-8000-000000000000/simulate',
        payload: { outcome: 'SUCCESS' },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 30)).toEqual(Array(30).fill(404));
    expect(statuses[30]).toBe(429);
  });
});
