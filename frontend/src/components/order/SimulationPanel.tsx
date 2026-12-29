import { useMutation } from '@tanstack/react-query';
import { api, errorMessage, type Payment } from '../../lib/api';

/** Gateways de teste em que o PIX não pode ser pago, e o que dizer sobre cada uma. */
export const SIMULATED_GATEWAYS: Record<string, string> = {
  juntosefaz:
    'A loja está ligada ao ambiente de testes da Juntos Se Faz, onde o PIX não pode ser pago de verdade. Escolha o resultado que a gateway deve devolver:',
  mock: 'A API está usando uma gateway simulada, então este PIX não pode ser pago de verdade. Escolha o resultado:',
};

/** Painel de demonstração. Com a Pagsmile ele não aparece. */
export function SimulationPanel({ payment, onDone }: { payment: Payment; onDone: () => void }) {
  const simulate = useMutation({
    mutationFn: (outcome: 'SUCCESS' | 'REFUSED' | 'EXPIRED') => api.simulatePayment(payment.id, outcome),
    onSettled: onDone,
  });

  return (
    <aside className="mt-6 rounded-xl border-2 border-dashed border-sombra bg-white p-4" aria-labelledby="titulo-simulacao">
      <h2 id="titulo-simulacao" className="text-lg font-bold">
        Modo demonstração
      </h2>
      <p className="mt-1 text-sm text-sombra">
        {SIMULATED_GATEWAYS[payment.provider]}
      </p>
      <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="Simular resultado do pagamento">
        <button type="button" className="btn btn-primario px-2" disabled={simulate.isPending} onClick={() => simulate.mutate('SUCCESS')}>
          Aprovar
        </button>
        <button type="button" className="btn btn-contorno px-2" disabled={simulate.isPending} onClick={() => simulate.mutate('REFUSED')}>
          Recusar
        </button>
        <button type="button" className="btn btn-contorno px-2" disabled={simulate.isPending} onClick={() => simulate.mutate('EXPIRED')}>
          Expirar
        </button>
      </div>
      {simulate.isError && <p className="mt-2 text-sm font-semibold text-caju">{errorMessage(simulate.error)}</p>}
    </aside>
  );
}
