import { useState } from 'react';
import { Spinner } from '../Feedback';

/** Cancelar pede confirmação na própria página, sem alert() do navegador. */
export function CancelOrder({ pending, error, onConfirm }: { pending: boolean; error: string | null; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <div className="text-center">
        <button type="button" className="btn-texto text-caju" onClick={() => setConfirming(true)}>
          Cancelar pedido
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border-2 border-caju bg-white p-4 text-center" role="group" aria-label="Confirmar cancelamento">
      <p className="font-semibold">Cancelar este pedido?</p>
      <p className="mt-1 text-sm text-sombra">O código PIX deixa de valer. Se você já pagou, aguarde a confirmação em vez de cancelar.</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:justify-center">
        <button type="button" className="btn bg-caju text-white hover:bg-[#a82716]" onClick={onConfirm} disabled={pending}>
          {pending ? (
            <>
              <Spinner /> Cancelando…
            </>
          ) : (
            'Sim, cancelar pedido'
          )}
        </button>
        <button type="button" className="btn btn-contorno" onClick={() => setConfirming(false)} disabled={pending}>
          Manter pedido
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm font-semibold text-caju">
          {error}
        </p>
      )}
    </div>
  );
}
