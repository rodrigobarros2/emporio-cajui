import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ErrorNotice } from '../components/Feedback';
import { api, errorMessage, type Product } from '../lib/api';
import { useCart } from '../lib/cart';
import { formatMoney } from '../lib/format';
import { usePageTitle } from '../lib/page-title';

const PAGE_SIZE = 8;

/** Espera a pessoa parar de digitar antes de buscar. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function HomePage() {
  usePageTitle();
  const [searchInput, setSearchInput] = useState('');
  const [category, setCategory] = useState<string | undefined>();
  const [page, setPage] = useState(1);
  const search = useDebounced(searchInput.trim(), 300);

  useEffect(() => setPage(1), [search, category]);

  const { data, isPending, isError, error, refetch, isPlaceholderData } = useQuery({
    queryKey: ['products', { search, category, page }],
    queryFn: () => api.listProducts({ search, category, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const categories = data?.meta.categories ?? [];
  const hasFilters = Boolean(search || category);

  return (
    <>
      <section className="mx-[calc(50%-50vw)] bg-carnauba px-4 pb-10 pt-8 text-white sm:pb-14 sm:pt-12">
        <div className="mx-auto max-w-6xl">
          <h1 className="max-w-2xl text-4xl font-extrabold leading-[1.05] sm:text-6xl">Sabores do Piauí, da roça para a sua mesa</h1>
          <p className="mt-4 max-w-xl text-lg text-white/85">
            Cajuína, castanha, doce de buriti e outras delícias de pequenos produtores. Pague com PIX e acompanhe seu
            pedido na hora.
          </p>
        </div>
      </section>

      <section aria-labelledby="titulo-vitrine" className="pt-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <h2 id="titulo-vitrine" className="text-3xl font-bold">
            Produtos
          </h2>
          <div className="w-full sm:w-72">
            <label htmlFor="busca" className="mb-1 block text-sm font-semibold">
              Buscar produto
            </label>
            <input
              id="busca"
              type="search"
              className="campo"
              placeholder="Ex.: cajuína"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              maxLength={80}
            />
          </div>
        </div>

        {categories.length > 0 && (
          <div className="mt-4 flex gap-2 overflow-x-auto pb-2" role="group" aria-label="Filtrar por categoria">
            <CategoryChip label="Todos" active={!category} onClick={() => setCategory(undefined)} />
            {categories.map((name) => (
              <CategoryChip key={name} label={name} active={category === name} onClick={() => setCategory(name)} />
            ))}
          </div>
        )}

        <p className="sr-only" aria-live="polite">
          {data ? `${data.meta.total} ${data.meta.total === 1 ? 'produto encontrado' : 'produtos encontrados'}` : ''}
        </p>

        <div className="mt-4">
          {isPending ? (
            <ProductGridSkeleton />
          ) : isError ? (
            <ErrorNotice
              title="Não foi possível carregar os produtos"
              action={
                <button type="button" className="btn btn-primario" onClick={() => refetch()}>
                  Tentar de novo
                </button>
              }
            >
              {errorMessage(error)}
            </ErrorNotice>
          ) : data.data.length === 0 ? (
            <div className="rounded-xl border-2 border-dashed border-linha bg-white p-8 text-center">
              <p className="text-lg font-semibold">Nenhum produto encontrado</p>
              <p className="mt-1 text-sombra">
                {hasFilters ? 'Tente outro termo ou limpe os filtros.' : 'A vitrine está vazia no momento.'}
              </p>
              {hasFilters && (
                <button
                  type="button"
                  className="btn btn-contorno mt-4"
                  onClick={() => {
                    setSearchInput('');
                    setCategory(undefined);
                  }}
                >
                  Limpar filtros
                </button>
              )}
            </div>
          ) : (
            <>
              <ul
                className={`grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-4 ${isPlaceholderData ? 'opacity-60' : ''}`}
                aria-busy={isPlaceholderData}
              >
                {data.data.map((product) => (
                  <li key={product.id}>
                    <ProductCard product={product} />
                  </li>
                ))}
              </ul>

              {data.meta.totalPages > 1 && (
                <nav className="mt-6 flex items-center justify-center gap-4" aria-label="Paginação dos produtos">
                  <button
                    type="button"
                    className="btn btn-contorno"
                    onClick={() => setPage((current) => current - 1)}
                    disabled={page <= 1}
                  >
                    Anterior
                  </button>
                  <span className="font-semibold" aria-current="page">
                    Página {data.meta.page} de {data.meta.totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-contorno"
                    onClick={() => setPage((current) => current + 1)}
                    disabled={page >= data.meta.totalPages}
                  >
                    Próxima
                  </button>
                </nav>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}

function CategoryChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-11 shrink-0 rounded-full border-2 px-4 font-semibold transition-colors ${
        active ? 'border-carnauba bg-carnauba text-white' : 'border-linha bg-white text-tinta hover:border-carnauba'
      }`}
    >
      {label}
    </button>
  );
}

function ProductCard({ product }: { product: Product }) {
  const { add, lines } = useCart();
  const inCart = lines.find((line) => line.product.id === product.id)?.quantity ?? 0;

  return (
    <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-linha bg-white">
      {/* "Rótulo" do produto: a cor de cada item faz o papel da foto. */}
      <div
        aria-hidden
        className="grid h-36 place-items-center text-6xl"
        style={{ backgroundColor: `${product.accentColor}2e`, borderBottom: `4px solid ${product.accentColor}` }}
      >
        {product.emoji}
      </div>
      <div className="flex flex-1 flex-col p-4">
        <p className="text-sm font-medium text-sombra">{product.category}</p>
        <h3 className="mt-0.5 text-xl font-bold leading-tight">{product.name}</h3>
        <p className="mt-2 flex-1 text-sm leading-relaxed text-sombra">{product.description}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <span className="font-display text-2xl font-extrabold">{formatMoney(product.priceCents)}</span>
          <button
            type="button"
            className="btn btn-primario px-5"
            onClick={() => add(product)}
            aria-label={`Adicionar ${product.name} ao carrinho`}
          >
            Adicionar
          </button>
        </div>
        <p className="mt-2 min-h-5 text-sm font-semibold text-carnauba" aria-live="polite">
          {inCart > 0 ? `${inCart} no carrinho` : ''}
        </p>
      </div>
    </article>
  );
}

function ProductGridSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-4" aria-busy="true" aria-label="Carregando produtos">
      {Array.from({ length: PAGE_SIZE }, (_, index) => (
        <div key={index} className="h-80 animate-pulse rounded-2xl border border-linha bg-white">
          <div className="h-36 rounded-t-2xl bg-folha" />
          <div className="space-y-3 p-4">
            <div className="h-4 w-1/3 rounded bg-folha" />
            <div className="h-6 w-3/4 rounded bg-folha" />
            <div className="h-4 w-full rounded bg-folha" />
          </div>
        </div>
      ))}
    </div>
  );
}
