/**
 * Cliente HTTP da API. Todo acesso ao backend passa por aqui: os componentes
 * nunca chamam `fetch` direto e nunca falam com a gateway de pagamento.
 */
const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3333').replace(/\/$/, '');

export type OrderStatus = 'AWAITING_PAYMENT' | 'PAID' | 'CANCELED' | 'REFUNDED';
export type PaymentStatus = 'INITIATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'EXPIRED' | 'REFUNDED';

export interface Product {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  priceCents: number;
  imageUrl: string;
  accentColor: string;
}

export interface ProductList {
  data: Product[];
  meta: { page: number; pageSize: number; total: number; totalPages: number; categories: string[] };
}

export interface Payment {
  id: string;
  orderId: string;
  provider: string;
  method: string;
  status: PaymentStatus;
  amountCents: number;
  pixCode: string | null;
  pixQrImage: string | null;
  payUrl: string | null;
  failureReason: string | null;
  paidAt: string | null;
  /** Até quando o PIX pode ser pago. */
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface Order {
  id: string;
  code: string;
  status: OrderStatus;
  totalCents: number;
  customer: { name: string; email: string; document: string };
  items: Array<{ productId: string; productName: string; unitPriceCents: number; quantity: number; subtotalCents: number }>;
  payment: Payment | null;
  paidAt: string | null;
  createdAt: string;
}

export interface LoginResponse {
  token: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: { id: string; email: string; role: string };
}

export interface AdminOrderSummary {
  id: string;
  code: string;
  status: OrderStatus;
  totalCents: number;
  customerName: string;
  customerEmail: string;
  paymentStatus: PaymentStatus | null;
  needsReview: boolean;
  paidAt: string | null;
  createdAt: string;
}

export interface AdminOrderList {
  data: AdminOrderSummary[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface AdminOrderDetail extends Omit<Order, 'payment' | 'customer'> {
  customer: { name: string; email: string; phone: string; document: string };
  payments: Array<
    Omit<Payment, 'pixCode' | 'pixQrImage' | 'payUrl'> & { outTradeNo: string; providerTradeNo: string | null; needsReview: boolean }
  >;
  events: Array<{
    id: string;
    paymentId: string | null;
    source: string;
    providerStatus: string | null;
    outcome: string;
    note: string | null;
    createdAt: string;
  }>;
}

export interface CreateOrderInput {
  customer: { name: string; email: string; phone: string; document: string };
  items: Array<{ productId: string; quantity: number }>;
}

export interface FieldError {
  field: string;
  message: string;
}

/** Erro devolvido pela API no formato { error: { code, message, details } }. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Erros de validação por campo, quando a API os informa. */
  get fieldErrors(): FieldError[] {
    return Array.isArray(this.details) ? (this.details as FieldError[]) : [];
  }
}

/** Mensagem pronta para exibir, qualquer que seja o tipo do erro. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return 'Algo deu errado. Tente de novo em instantes.';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Sem conexão com a loja. Confira sua internet e tente de novo.');
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    if (response.status === 429) {
      throw new ApiError(429, 'RATE_LIMITED', 'Muitas tentativas em pouco tempo. Aguarde um minuto e tente de novo.');
    }
    throw new ApiError(
      response.status,
      error?.code ?? 'UNKNOWN_ERROR',
      error?.message ?? 'Algo deu errado. Tente de novo em instantes.',
      error?.details,
    );
  }
  return body as T;
}

const post = <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export const api = {
  listProducts(params: { search?: string; category?: string; page?: number; pageSize?: number }) {
    const query = new URLSearchParams();
    if (params.search) query.set('search', params.search);
    if (params.category) query.set('category', params.category);
    query.set('page', String(params.page ?? 1));
    query.set('pageSize', String(params.pageSize ?? 12));
    return request<ProductList>(`/api/products?${query}`);
  },
  getProduct: (id: string) => request<Product>(`/api/products/${id}`),
  createOrder: (input: CreateOrderInput, idempotencyKey: string) =>
    post<Order>('/api/orders', input, { 'Idempotency-Key': idempotencyKey }),
  getOrder: (id: string) => request<Order>(`/api/orders/${id}`),
  cancelOrder: (id: string) => post<Order>(`/api/orders/${id}/cancel`),
  startPayment: (orderId: string) => post<Payment>(`/api/orders/${orderId}/payments`),
  syncPayment: (paymentId: string) => post<Payment>(`/api/payments/${paymentId}/sync`),
  login: (email: string, password: string) => post<LoginResponse>('/api/auth/login', { email, password }),
  adminListOrders(token: string, params: { status?: OrderStatus; page: number }) {
    const query = new URLSearchParams({ page: String(params.page), pageSize: '10' });
    if (params.status) query.set('status', params.status);
    return request<AdminOrderList>(`/api/admin/orders?${query}`, { headers: bearer(token) });
  },
  adminGetOrder: (token: string, id: string) =>
    request<AdminOrderDetail>(`/api/admin/orders/${id}`, { headers: bearer(token) }),
  /** Só existe quando o backend usa uma gateway de testes cujo PIX não pode ser pago. */
  simulatePayment: (paymentId: string, outcome: 'SUCCESS' | 'REFUSED' | 'EXPIRED') =>
    post<Payment>(`/api/dev/payments/${paymentId}/simulate`, { outcome }),
};
