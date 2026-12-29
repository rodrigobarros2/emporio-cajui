import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useCart } from '../lib/cart';
import { CartDrawer } from './CartDrawer';

export function Layout() {
  const { count } = useCart();
  const [cartOpen, setCartOpen] = useState(false);
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  // Em uma SPA o navegador não faz isso sozinho: ao trocar de página, volta ao
  // topo e leva o foco ao conteúdo, para o leitor de tela anunciar a página nova.
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2"
      >
        Pular para o conteúdo
      </a>

      <header className="sticky top-0 z-30 border-b-2 border-carnauba-escuro bg-carnauba text-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4">
          <Link to="/" className="flex items-center gap-2.5 rounded-md" aria-label="Empório Cajuí, página inicial">
            <img src="/favicon.svg" alt="" className="size-9 rounded-lg ring-1 ring-white/30" />
            <span className="whitespace-nowrap font-display text-lg font-extrabold tracking-tight sm:text-xl">Empório Cajuí</span>
          </Link>

          <nav className="flex items-center gap-1 sm:gap-3" aria-label="Principal">
            <Link to="/pedidos" className="rounded-md px-2 py-2 font-semibold hover:underline">
              <span className="sm:hidden">Pedidos</span>
              <span className="hidden sm:inline">Meus pedidos</span>
            </Link>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="relative inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 font-semibold text-carnauba hover:bg-cajuina-claro"
            >
              <span aria-hidden>🛒</span>
              {/* O nome lido por leitores de tela é o próprio texto do botão: "Carrinho 2 itens". */}
              <span className="sr-only sm:not-sr-only">Carrinho</span>{' '}
              <span
                className={`grid min-w-6 place-items-center rounded-full px-1.5 text-sm ${count > 0 ? 'bg-cajuina text-tinta' : 'bg-folha text-sombra'}`}
              >
                {count}
              </span>{' '}
              <span className="sr-only">{count === 1 ? 'item' : 'itens'}</span>
            </button>
          </nav>
        </div>
      </header>

      <main ref={mainRef} id="conteudo" tabIndex={-1} className="mx-auto outline-none w-full max-w-6xl flex-1 px-4 pb-16">
        <Outlet />
      </main>

      <footer className="border-t border-linha bg-white">
        <div className="mx-auto max-w-6xl px-4 py-6 text-sm text-sombra">
          <p>
            Empório Cajuí é uma loja de demonstração. Os pagamentos rodam em ambiente de teste e nenhum produto é
            enviado.
          </p>
          <p className="mt-2">
            <Link to="/admin" className="font-semibold text-carnauba underline underline-offset-4">
              Painel administrativo
            </Link>
          </p>
        </div>
      </footer>

      <CartDrawer open={cartOpen} onClose={() => setCartOpen(false)} />
    </div>
  );
}
