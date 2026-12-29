import { useQueries } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Spinner } from '../components/Feedback';
import { api, type Order } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/format';
import { readOrderHistory } from '../lib/order-history';
import { usePageTitle } from '../lib/page-title';

const STATUS_LABEL: Record<Order['status'], { text: string; className: string }> = {
  AWAITING_PAYMENT: { text: 'Aguardando pagamento', className: 'bg-cajuina-claro text-tinta' },
  PAID: { text: 'Pago', className: 'bg-[#dff3e6] text-carnauba-escuro' },
  CANCELED: { text: 'Cancelado', className: 'bg-folha text-sombra' },
  REFUNDED: { text: 'Estornado', className: 'bg-folha text-sombra' },
};

/** Pedidos feitos neste navegador (a loja não tem login). */
export function OrdersPage() {
  usePageTitle('Meus pedidos');
  const history = readOrderHistory();
  const results = useQueries({
    queries: history.map((stored) => ({
      queryKey: ['order', stored.id],
      queryFn: () => api.getOrder(stored.id),
      retry: false,
    })),
  });

  return (
    <div className="mx-auto max-w-2xl pt-8">
      <h1 className="text-4xl font-extrabold">Meus pedidos</h1>
      <p className="mt-1 text-sombra">Pedidos feitos neste navegador.</p>

      {history.length === 0 ? (
        <div className="mt-6 rounded-xl border-2 border-dashed border-linha bg-white p-8 text-center">
          <p className="text-lg font-semibold">Você ainda não fez nenhum pedido</p>
          <Link to="/" className="btn btn-primario mt-4">
            Ver produtos
          </Link>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {history.map((stored, index) => {
            const result = results[index];
            const order = result?.data;
            return (
              <li key={stored.id}>
                <Link
                  to={`/pedidos/${stored.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-linha bg-white p-4 hover:border-carnauba"
                >
                  <div>
                    <p className="font-display text-lg font-bold">Pedido {stored.code}</p>
                    <p className="text-sm text-sombra">{formatDateTime(stored.createdAt)}</p>
                  </div>
                  <div className="text-right">
                    {order ? (
                      <>
                        <p className="font-semibold">{formatMoney(order.totalCents)}</p>
                        <span className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-sm font-semibold ${STATUS_LABEL[order.status].className}`}>
                          {STATUS_LABEL[order.status].text}
                        </span>
                      </>
                    ) : result?.isError ? (
                      <span className="text-sm text-sombra">Indisponível</span>
                    ) : (
                      <Spinner />
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
