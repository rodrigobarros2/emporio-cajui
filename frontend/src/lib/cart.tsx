import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Product } from './api';

export interface CartLine {
  product: Product;
  quantity: number;
}

interface CartContextValue {
  lines: CartLine[];
  count: number;
  totalCents: number;
  add: (product: Product) => void;
  setQuantity: (productId: string, quantity: number) => void;
  remove: (productId: string) => void;
  clear: () => void;
  /** Troca as linhas do carrinho (usado depois de conferir preços com o servidor). */
  replace: (lines: CartLine[]) => void;
}

/** O que mudou no carrinho desde que os produtos foram adicionados. */
export interface CartChange {
  type: 'price' | 'unavailable';
  name: string;
  oldPriceCents: number;
  newPriceCents: number | null;
}

/**
 * Compara o carrinho salvo com os dados atuais do catálogo (null = produto não
 * existe mais). O carrinho pode ter dias de idade, e a pessoa precisa ver o
 * preço certo antes de confirmar, não depois.
 */
export function reconcileCart(
  lines: CartLine[],
  current: Map<string, Product | null>,
): { lines: CartLine[]; changes: CartChange[] } {
  const changes: CartChange[] = [];
  const updated: CartLine[] = [];
  for (const line of lines) {
    const product = current.get(line.product.id);
    if (product === undefined) {
      updated.push(line); // não conferido: mantém como está
      continue;
    }
    const base = { name: line.product.name, oldPriceCents: line.product.priceCents };
    if (product === null) {
      changes.push({ ...base, type: 'unavailable', newPriceCents: null });
      continue;
    }
    if (product.priceCents !== line.product.priceCents) {
      changes.push({ ...base, type: 'price', newPriceCents: product.priceCents });
    }
    updated.push({ ...line, product });
  }
  return { lines: updated, changes };
}

export const MAX_QUANTITY = 20;
const STORAGE_KEY = 'cajui:carrinho';
const CartContext = createContext<CartContextValue | null>(null);

function readStoredCart(): CartLine[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as CartLine[]).filter((line) => line?.product?.id && line.quantity > 0) : [];
  } catch {
    return []; // localStorage indisponível ou conteúdo corrompido: começa vazio
  }
}

/**
 * Carrinho guardado no navegador. Ele é só uma conveniência de interface:
 * o preço que vale é sempre o que o servidor calcula ao criar o pedido.
 */
export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>(readStoredCart);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
    } catch {
      /* sem persistência, o carrinho continua funcionando em memória */
    }
  }, [lines]);

  // O navegador avisa quando OUTRA aba muda o carrinho. Sem isso, esta aba gravaria
  // a própria cópia por cima e traria de volta itens já comprados na outra.
  // Não há eco entre abas: gravar o mesmo valor não gera um novo aviso.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      // key é null quando o armazenamento inteiro é limpo.
      if (event.key === STORAGE_KEY || event.key === null) setLines(readStoredCart());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const add = useCallback((product: Product) => {
    setLines((current) => {
      const existing = current.find((line) => line.product.id === product.id);
      if (!existing) return [...current, { product, quantity: 1 }];
      return current.map((line) =>
        line.product.id === product.id ? { ...line, quantity: Math.min(MAX_QUANTITY, line.quantity + 1) } : line,
      );
    });
  }, []);

  const setQuantity = useCallback((productId: string, quantity: number) => {
    setLines((current) =>
      quantity <= 0
        ? current.filter((line) => line.product.id !== productId)
        : current.map((line) =>
            line.product.id === productId ? { ...line, quantity: Math.min(MAX_QUANTITY, quantity) } : line,
          ),
    );
  }, []);

  const remove = useCallback((productId: string) => {
    setLines((current) => current.filter((line) => line.product.id !== productId));
  }, []);

  const clear = useCallback(() => setLines([]), []);

  const replace = useCallback((next: CartLine[]) => setLines(next), []);

  const value = useMemo<CartContextValue>(
    () => ({
      lines,
      count: lines.reduce((sum, line) => sum + line.quantity, 0),
      totalCents: lines.reduce((sum, line) => sum + line.product.priceCents * line.quantity, 0),
      add,
      setQuantity,
      remove,
      clear,
      replace,
    }),
    [lines, add, setQuantity, remove, clear, replace],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const context = useContext(CartContext);
  if (!context) throw new Error('useCart precisa estar dentro de <CartProvider>');
  return context;
}
