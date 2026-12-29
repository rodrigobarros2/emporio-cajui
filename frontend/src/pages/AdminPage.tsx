import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ErrorNotice, Spinner } from '../components/Feedback';
import { ApiError, api, errorMessage, type OrderStatus, type PaymentStatus } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/format';
import { usePageTitle } from '../lib/page-title';

const TOKEN_KEY = 'cajui:admin-token';

/**
 * O token fica só no sessionStorage: some ao fechar a aba e nunca é gravado
 * em disco de forma permanente. Ele expira em 2 horas no servidor.
 */
function readToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* sem sessionStorage, a sessão vale só enquanto a página estiver aberta */
  }
}

const ORDER_STATUS: Record<OrderStatus, string> = {
  AWAITING_PAYMENT: 'Aguardando pagamento',
  PAID: 'Pago',
  CANCELED: 'Cancelado',
  REFUNDED: 'Estornado',
};

const PAYMENT_STATUS: Record<PaymentStatus, string> = {
  INITIATED: 'Iniciando',
  PENDING: 'Pendente',
  SUCCEEDED: 'Aprovado',
  FAILED: 'Recusado',
  CANCELED: 'Cancelado',
  EXPIRED: 'Expirado',
  REFUNDED: 'Estornado',
};

const OUTCOME: Record<string, string> = { applied: 'Aplicado', ignored: 'Ignorado', rejected: 'Recusado' };

export function AdminPage() {
  usePageTitle('Painel administrativo');
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(readToken);

  const signIn = (value: string) => {
    storeToken(value);
    setToken(value);
  };
  const signOut = useCallback(() => {
    storeToken(null);
    setToken(null);
    // Dados de clientes não ficam em memória depois de sair.
    queryClient.removeQueries({ queryKey: ['admin-orders'] });
    queryClient.removeQueries({ queryKey: ['admin-order'] });
  }, [queryClient]);

  return (
    <div className="pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-4xl font-extrabold">Painel administrativo</h1>
        {token && (
          <button type="button" className="btn btn-contorno" onClick={signOut}>
            Sair
          </button>
        )}
      </div>
      {token ? <OrdersPanel token={token} onSessionExpired={signOut} /> : <LoginForm onSignedIn={signIn} />}
    </div>
  );
}

function LoginForm({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const login = useMutation({
    mutationFn: () => api.login(email.trim(), password),
    onSuccess: (response) => onSignedIn(response.token),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    login.mutate();
  };

  return (
    <form onSubmit={submit} className="mt-6 max-w-sm space-y-4 rounded-2xl border border-linha bg-white p-6">
      <h2 className="text-2xl font-bold">Entrar</h2>
      <div>
        <label htmlFor="admin-email" className="mb-1 block font-semibold">
          E-mail
        </label>
        <input
          id="admin-email"
          type="email"
          autoComplete="username"
          required
          className="campo"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="admin-senha" className="mb-1 block font-semibold">
          Senha
        </label>
        <input
          id="admin-senha"
          type="password"
          autoComplete="current-password"
          required
          className="campo"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      {login.isError && <ErrorNotice title="Não foi possível entrar">{errorMessage(login.error)}</ErrorNotice>}
      <button type="submit" className="btn btn-primario w-full" disabled={login.isPending}>
        {login.isPending ? (
          <>
            <Spinner /> Entrando…
          </>
        ) : (
          'Entrar'
        )}
      </button>
    </form>
  );
}

function OrdersPanel({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);

  const orders = useQuery({
    queryKey: ['admin-orders', { status, page }],
    queryFn: () => api.adminListOrders(token, { status: status || undefined, page }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  // Token expirado ou inválido: volta para o login em vez de mostrar erro técnico.
  const unauthorized = orders.error instanceof ApiError && orders.error.status === 401;
  useEffect(() => {
    if (unauthorized) onSessionExpired();
  }, [unauthorized, onSessionExpired]);

  return (
    <section className="mt-6" aria-labelledby="titulo-pedidos-admin">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="titulo-pedidos-admin" className="text-2xl font-bold">
          Pedidos {orders.data ? `(${orders.data.meta.total})` : ''}
        </h2>
        <div>
          <label htmlFor="filtro-status" className="mb-1 block text-sm font-semibold">
            Status do pedido
          </label>
          <select
            id="filtro-status"
            className="campo"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as OrderStatus | '');
              setPage(1);
            }}
          >
            <option value="">Todos</option>
            {Object.entries(ORDER_STATUS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-4">
        {orders.isPending ? (
          <p className="flex items-center gap-2 text-sombra" role="status">
            <Spinner /> Carregando pedidos…
          </p>
        ) : orders.isError ? (
          <ErrorNotice
            title="Não foi possível carregar os pedidos"
            action={
              <button type="button" className="btn btn-primario" onClick={() => orders.refetch()}>
                Tentar de novo
              </button>
            }
          >
            {errorMessage(orders.error)}
          </ErrorNotice>
        ) : orders.data.data.length === 0 ? (
          <p className="rounded-xl border-2 border-dashed border-linha bg-white p-8 text-center font-semibold">
            Nenhum pedido {status ? 'com este status' : 'ainda'}.
          </p>
        ) : (
          <>
            {/* No celular cada pedido vira um cartão; ver .tabela-pedidos em styles.css. */}
            <div className="overflow-hidden rounded-2xl border border-linha bg-white">
              <table className="tabela-pedidos w-full text-left">
                <thead className="border-b border-linha bg-folha text-sm">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-semibold">Pedido</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Cliente</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Total</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Status</th>
                    <th scope="col" className="px-4 py-3 font-semibold">Pagamento</th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-linha">
                  {orders.data.data.map((order) => (
                    <tr key={order.id}>
                      <td className="px-4 py-3">
                        <span className="font-display font-bold">{order.code}</span>
                        <br />
                        <span className="text-sm text-sombra">{formatDateTime(order.createdAt)}</span>
                      </td>
                      <td className="px-4 py-3">
                        {order.customerName}
                        <br />
                        <span className="break-all text-sm text-sombra">{order.customerEmail}</span>
                      </td>
                      <td data-rotulo="Total" className="px-4 py-3 font-semibold">{formatMoney(order.totalCents)}</td>
                      <td data-rotulo="Status" className="px-4 py-3">{ORDER_STATUS[order.status]}</td>
                      <td data-rotulo="Pagamento" className="px-4 py-3">
                        {order.paymentStatus ? PAYMENT_STATUS[order.paymentStatus] : 'Sem tentativa'}
                        {order.needsReview && (
                          <span className="ml-2 inline-block rounded-full bg-caju-claro px-2 py-0.5 text-sm font-semibold text-caju">
                            Revisar
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 md:text-right">
                        <button
                          type="button"
                          className="btn-texto"
                          aria-expanded={openId === order.id}
                          onClick={() => setOpenId(openId === order.id ? null : order.id)}
                        >
                          {openId === order.id ? 'Fechar' : 'Detalhes'}
                          <span className="sr-only"> do pedido {order.code}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {orders.data.meta.totalPages > 1 && (
              <nav className="mt-4 flex items-center justify-center gap-4" aria-label="Paginação dos pedidos">
                <button type="button" className="btn btn-contorno" onClick={() => setPage(page - 1)} disabled={page <= 1}>
                  Anterior
                </button>
                <span className="font-semibold">
                  Página {orders.data.meta.page} de {orders.data.meta.totalPages}
                </span>
                <button
                  type="button"
                  className="btn btn-contorno"
                  onClick={() => setPage(page + 1)}
                  disabled={page >= orders.data.meta.totalPages}
                >
                  Próxima
                </button>
              </nav>
            )}
          </>
        )}
      </div>

      {openId && <OrderDetail token={token} orderId={openId} />}
    </section>
  );
}

function OrderDetail({ token, orderId }: { token: string; orderId: string }) {
  const detail = useQuery({
    queryKey: ['admin-order', orderId],
    queryFn: () => api.adminGetOrder(token, orderId),
    retry: false,
  });

  if (detail.isPending) {
    return (
      <p className="mt-6 flex items-center gap-2 text-sombra" role="status">
        <Spinner /> Carregando detalhes…
      </p>
    );
  }
  if (detail.isError) {
    return (
      <div className="mt-6">
        <ErrorNotice title="Não foi possível carregar o pedido">{errorMessage(detail.error)}</ErrorNotice>
      </div>
    );
  }

  const order = detail.data;
  return (
    <section className="mt-6 rounded-2xl border border-linha bg-white p-5" aria-labelledby="titulo-detalhe">
      <h3 id="titulo-detalhe" className="text-xl font-bold">
        Pedido {order.code}
      </h3>
      <p className="mt-1 break-words text-sm text-sombra">
        {order.customer.name}, CPF {order.customer.document}, {order.customer.email}
      </p>

      <ul className="mt-3 divide-y divide-linha">
        {order.items.map((item) => (
          <li key={item.productId} className="flex justify-between gap-3 py-2">
            <span>
              <span className="font-semibold">{item.quantity}×</span> {item.productName}
            </span>
            <span className="font-semibold">{formatMoney(item.subtotalCents)}</span>
          </li>
        ))}
      </ul>

      <h4 className="mt-5 font-display text-lg font-bold">Tentativas de pagamento</h4>
      {order.payments.length === 0 ? (
        <p className="mt-1 text-sombra">Nenhuma cobrança foi gerada.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {order.payments.map((payment) => (
            <li key={payment.id} className="rounded-lg bg-folha p-3 text-sm">
              <p>
                <span className="font-semibold">{PAYMENT_STATUS[payment.status]}</span>, {formatMoney(payment.amountCents)},{' '}
                {payment.provider}, criada em {formatDateTime(payment.createdAt)}
              </p>
              <p className="break-all text-sombra">
                Referência nossa: {payment.outTradeNo}
                {payment.providerTradeNo ? `. Referência da gateway: ${payment.providerTradeNo}` : ''}
              </p>
              {payment.failureReason && <p className="text-caju">{payment.failureReason}</p>}
              {payment.needsReview && (
                <p className="mt-1 font-semibold text-caju">
                  A gateway relatou algo que contradiz este estado. Confira o histórico e, se houve pagamento, faça o estorno.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      <h4 className="mt-5 font-display text-lg font-bold">Histórico de eventos</h4>
      {order.events.length === 0 ? (
        <p className="mt-1 text-sombra">Nenhum evento registrado.</p>
      ) : (
        <ol className="mt-2 space-y-1 text-sm">
          {order.events.map((event) => (
            <li key={event.id} className="flex flex-wrap gap-x-2 border-l-4 border-linha pl-3">
              <span className="text-sombra">{formatDateTime(event.createdAt)}</span>
              <span className="font-semibold">{event.source}</span>
              {event.providerStatus && <span>{event.providerStatus}</span>}
              <span className={event.outcome === 'rejected' ? 'font-semibold text-caju' : ''}>
                {OUTCOME[event.outcome] ?? event.outcome}
              </span>
              {event.note && <span className="text-sombra">({event.note})</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
