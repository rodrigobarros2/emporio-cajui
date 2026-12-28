/**
 * Histórico de pedidos feitos neste navegador. Como a loja não tem login,
 * guardamos apenas os ids localmente para a pessoa reencontrar seus pedidos.
 */
export interface StoredOrder {
  id: string;
  code: string;
  createdAt: string;
}

const STORAGE_KEY = 'cajui:pedidos';
const MAX_ORDERS = 20;

export function readOrderHistory(): StoredOrder[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as StoredOrder[]).filter((order) => order?.id) : [];
  } catch {
    return [];
  }
}

export function rememberOrder(order: StoredOrder): void {
  try {
    const others = readOrderHistory().filter((stored) => stored.id !== order.id);
    localStorage.setItem(STORAGE_KEY, JSON.stringify([order, ...others].slice(0, MAX_ORDERS)));
  } catch {
    /* sem localStorage, o pedido continua acessível pelo link */
  }
}
