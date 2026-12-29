import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { App } from '../App';
import type { Order, Payment, Product } from '../lib/api';
import { CartProvider, type CartLine } from '../lib/cart';

export const cajuina: Product = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'cajuina',
  name: 'Cajuína cristalina',
  description: 'Suco de caju clarificado',
  category: 'Bebidas',
  priceCents: 1490,
  imageUrl: '/produtos/cajuina-cristalina-500ml.svg',
  accentColor: '#F5A90F',
};

export const makePayment = (changes: Partial<Payment> = {}): Payment => ({
  id: '33333333-3333-4333-8333-333333333333',
  orderId: '22222222-2222-4222-8222-222222222222',
  provider: 'pagsmile',
  method: 'PIX',
  status: 'PENDING',
  amountCents: 1490,
  pixCode: '00020126CODIGO',
  pixQrImage: null,
  payUrl: null,
  failureReason: null,
  paidAt: null,
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  createdAt: '2026-12-28T12:00:00.000Z',
  updatedAt: '2026-12-28T12:00:00.000Z',
  ...changes,
});

export const makeOrder = (changes: Partial<Order> = {}): Order => ({
  id: '22222222-2222-4222-8222-222222222222',
  code: '22222222',
  status: 'AWAITING_PAYMENT',
  totalCents: 1490,
  customer: { name: 'Maria da Silva', email: 'maria@example.com', document: '***.982.247-**' },
  items: [{ productId: cajuina.id, productName: cajuina.name, unitPriceCents: 1490, quantity: 1, subtotalCents: 1490 }],
  payment: null,
  paidAt: null,
  createdAt: '2026-12-28T12:00:00.000Z',
  ...changes,
});

export interface ApiCall {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}
type Reply = { status?: number; body: unknown };
type Handler = Reply | ((call: ApiCall) => Reply);

/**
 * API falsa: responde por "MÉTODO /caminho" (sem query string) e registra as
 * chamadas. Uma rota não prevista falha o teste em vez de passar em silêncio.
 */
export function mockApi(routes: Record<string, Handler>) {
  const calls: ApiCall[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const call: ApiCall = {
      method: init.method ?? 'GET',
      path: url.pathname,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${call.path}`];
    if (!handler) throw new Error(`rota não prevista no teste: ${call.method} ${call.path}`);
    const reply = typeof handler === 'function' ? handler(call) : handler;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  return { calls, count: (route: string) => calls.filter((call) => `${call.method} ${call.path}` === route).length };
}

export const apiError = (status: number, code: string, message: string, details?: unknown): Reply => ({
  status,
  body: { error: { code, message, details } },
});

export function renderApp(path: string, cart: CartLine[] = []) {
  if (cart.length > 0) localStorage.setItem('cajui:carrinho', JSON.stringify(cart));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <CartProvider>
          <App />
        </CartProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
