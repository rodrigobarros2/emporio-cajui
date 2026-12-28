import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { MAX_QUANTITY, useCart } from '../lib/cart';
import { formatMoney } from '../lib/format';

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * Carrinho em um <dialog> nativo: o navegador cuida de prender o foco,
 * fechar com Esc e devolver o foco para o botão que abriu.
 */
export function CartDrawer({ open, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const { lines, totalCents, setQuantity, remove } = useCart();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const goToCheckout = () => {
    onClose();
    navigate('/checkout');
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose(); // clique fora do painel
      }}
      aria-labelledby="titulo-carrinho"
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-md bg-white p-0 text-tinta"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-linha px-5 py-4">
          <h2 id="titulo-carrinho" className="text-2xl font-bold">
            Seu carrinho
          </h2>
          <button type="button" onClick={onClose} className="btn-texto" autoFocus>
            Fechar
          </button>
        </div>

        {lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <span aria-hidden className="text-5xl">
              🧺
            </span>
            <p className="text-lg font-semibold">Seu carrinho está vazio</p>
            <p className="text-sombra">Escolha um produto na vitrine para começar.</p>
            <button type="button" onClick={onClose} className="btn btn-primario mt-2">
              Ver produtos
            </button>
          </div>
        ) : (
          <>
            <ul className="flex-1 divide-y divide-linha overflow-y-auto px-5">
              {lines.map(({ product, quantity }) => (
                <li key={product.id} className="flex gap-3 py-4">
                  <span
                    aria-hidden
                    className="grid size-14 shrink-0 place-items-center rounded-lg text-2xl"
                    style={{ backgroundColor: `${product.accentColor}33` }}
                  >
                    {product.emoji}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold leading-snug">{product.name}</p>
                    <p className="text-sm text-sombra">{formatMoney(product.priceCents)} cada</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="inline-flex items-center rounded-full border-2 border-linha">
                        <button
                          type="button"
                          className="grid size-10 place-items-center rounded-full text-xl font-bold hover:bg-folha"
                          onClick={() => setQuantity(product.id, quantity - 1)}
                          aria-label={quantity === 1 ? `Remover ${product.name}` : `Diminuir quantidade de ${product.name}`}
                        >
                          −
                        </button>
                        <span className="min-w-8 text-center font-semibold" aria-live="polite">
                          <span className="sr-only">Quantidade: </span>
                          {quantity}
                        </span>
                        <button
                          type="button"
                          className="grid size-10 place-items-center rounded-full text-xl font-bold hover:bg-folha disabled:opacity-40"
                          onClick={() => setQuantity(product.id, quantity + 1)}
                          disabled={quantity >= MAX_QUANTITY}
                          aria-label={`Aumentar quantidade de ${product.name}`}
                        >
                          +
                        </button>
                      </div>
                      <span className="font-semibold">{formatMoney(product.priceCents * quantity)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => remove(product.id)}
                      className="mt-1 text-sm font-semibold text-caju underline underline-offset-4"
                    >
                      Remover<span className="sr-only"> {product.name}</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="border-t border-linha bg-folha px-5 py-4">
              <div className="mb-3 flex items-baseline justify-between">
                <span className="font-semibold">Total</span>
                <span className="font-display text-2xl font-extrabold">{formatMoney(totalCents)}</span>
              </div>
              <button type="button" onClick={goToCheckout} className="btn btn-destaque w-full">
                Finalizar compra
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
