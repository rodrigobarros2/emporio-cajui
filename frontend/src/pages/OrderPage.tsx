import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ErrorNotice, Spinner } from '../components/Feedback';
import { ApiError, api, errorMessage, type Order, type Payment } from '../lib/api';
import { formatCountdown, formatDateTime, formatMoney, formatTime } from '../lib/format';
import { usePageTitle } from '../lib/page-title';

/** De quanto em quanto tempo a tela relê o pedido enquanto espera o pagamento. */
const POLL_INTERVAL_MS = 3_000;
/** A cada quantas leituras pedimos para a API reconferir com a gateway. */
const SYNC_EVERY_N_POLLS = 4;

/**
 * O que mostrar, derivado do pedido e da última tentativa de pagamento.
 * A tela nunca decide sozinha que algo foi pago: ela só reflete a API.
 */
type View =
  | 'starting' // gerando a cobrança
  | 'awaiting' // PIX gerado, aguardando pagamento
  | 'paid'
  | 'failed'
  | 'expired'
  | 'canceled'
  | 'refunded';

/** Título da aba: quem saiu para o app do banco vê o resultado sem voltar à página. */
const VIEW_TITLE: Record<View, string> = {
  starting: 'Gerando PIX',
  awaiting: 'Aguardando pagamento',
  paid: 'Pagamento aprovado',
  failed: 'Pagamento não concluído',
  expired: 'PIX expirado',
  canceled: 'Pedido cancelado',
  refunded: 'Pagamento estornado',
};

function viewOf(order: Order): View {
  if (order.status === 'PAID') return 'paid';
  if (order.status === 'CANCELED') return 'canceled';
  if (order.status === 'REFUNDED') return 'refunded';
  switch (order.payment?.status) {
    case 'PENDING':
      return 'awaiting';
    case 'FAILED':
      return 'failed';
    case 'EXPIRED':
    case 'CANCELED':
      return 'expired';
    default:
      return 'starting';
  }
}

export function OrderPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const queryKey = ['order', id];
  const pollCount = useRef(0);

  const orderQuery = useQuery({
    queryKey,
    queryFn: () => api.getOrder(id),
    retry: (failureCount, error) => !(error instanceof ApiError && error.status === 404) && failureCount < 2,
    // Só fica relendo enquanto existe algo a esperar.
    refetchInterval: (query) => {
      const order = query.state.data;
      return order && ['starting', 'awaiting'].includes(viewOf(order)) ? POLL_INTERVAL_MS : false;
    },
  });
  const order = orderQuery.data;
  const view = order ? viewOf(order) : null;
  usePageTitle(order && view ? `${VIEW_TITLE[view]}, pedido ${order.code}` : 'Pedido');

  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const startPayment = useMutation({
    mutationFn: () => api.startPayment(id),
    onSettled: refresh,
  });

  const syncPayment = useMutation({
    mutationFn: (paymentId: string) => api.syncPayment(paymentId),
    onSettled: refresh,
  });

  const cancelOrder = useMutation({
    mutationFn: () => api.cancelOrder(id),
    onSettled: refresh,
  });

  // Pedido novo, ainda sem cobrança: inicia o pagamento automaticamente, uma vez.
  const autoStarted = useRef(false);
  const needsFirstPayment = order?.status === 'AWAITING_PAYMENT' && order.payment === null;
  useEffect(() => {
    if (needsFirstPayment && !autoStarted.current) {
      autoStarted.current = true;
      startPayment.mutate();
    }
  }, [needsFirstPayment, startPayment]);

  // Reconciliação periódica: cobre o caso de o webhook não chegar até a API.
  const paymentId = order?.payment?.id;
  const { mutate: sync, isPending: syncing } = syncPayment;
  useEffect(() => {
    if (view !== 'awaiting' || !paymentId || syncing) return;
    pollCount.current += 1;
    if (pollCount.current % SYNC_EVERY_N_POLLS === 0) sync(paymentId);
  }, [orderQuery.dataUpdatedAt, view, paymentId, sync, syncing]);

  if (orderQuery.isPending) {
    return (
      <div className="flex flex-col items-center gap-3 pt-24 text-sombra" role="status">
        <Spinner className="size-8" />
        <p>Carregando seu pedido…</p>
      </div>
    );
  }

  if (orderQuery.isError || !order || !view) {
    const notFound = orderQuery.error instanceof ApiError && [400, 404].includes(orderQuery.error.status);
    return (
      <div className="mx-auto max-w-md pt-16">
        <ErrorNotice
          title={notFound ? 'Pedido não encontrado' : 'Não foi possível carregar o pedido'}
          action={
            notFound ? (
              <Link to="/" className="btn btn-primario">
                Ir para a loja
              </Link>
            ) : (
              <button type="button" className="btn btn-primario" onClick={() => orderQuery.refetch()}>
                Tentar de novo
              </button>
            )
          }
        >
          {notFound ? 'Confira se o link está completo.' : errorMessage(orderQuery.error)}
        </ErrorNotice>
      </div>
    );
  }

  // Falha ao criar a cobrança (gateway fora do ar, por exemplo), sem tentativa registrada ainda.
  const startFailed = startPayment.isError && view === 'starting' && !startPayment.isPending;

  return (
    <div className="mx-auto max-w-xl pt-8">
      <h1 className="text-3xl font-extrabold sm:text-4xl">Pedido {order.code}</h1>
      <p className="mt-1 text-sombra">Feito em {formatDateTime(order.createdAt)}</p>

      {/* Antes do QR code: quem testa precisa saber logo que este PIX não é pagável. */}
      {order.payment && order.payment.provider in SIMULATED_GATEWAYS && view === 'awaiting' && (
        <SimulationPanel payment={order.payment} onDone={refresh} />
      )}

      <section className="comprovante mt-6 px-5 pb-10 pt-8 sm:px-8" aria-labelledby="titulo-status">
        {/* aria-live: leitores de tela anunciam a mudança de estado sem recarregar a página. */}
        <div aria-live="polite">
          {startFailed ? (
            <StatusBlock id="titulo-status" tone="erro" icon="⚠️" title="Não foi possível gerar o PIX">
              <p>{errorMessage(startPayment.error)}</p>
              <p className="mt-1">Seu pedido continua salvo. Nenhum valor foi cobrado.</p>
              <button type="button" className="btn btn-primario mt-4" onClick={() => startPayment.mutate()}>
                Tentar de novo
              </button>
            </StatusBlock>
          ) : view === 'starting' ? (
            <StatusBlock id="titulo-status" tone="neutro" icon={<Spinner className="size-7" />} title="Gerando seu PIX…">
              <p>Isso leva alguns segundos. Não feche esta página.</p>
              {/* Tentativa anterior que ficou pela metade: oferece recomeçar. */}
              {order.payment && !startPayment.isPending && (
                <button type="button" className="btn btn-contorno mt-4" onClick={() => startPayment.mutate()}>
                  Está demorando? Tentar de novo
                </button>
              )}
            </StatusBlock>
          ) : view === 'awaiting' && order.payment ? (
            <AwaitingPayment
              order={order}
              payment={order.payment}
              checking={syncPayment.isPending}
              onCheck={() => syncPayment.mutate(order.payment!.id)}
              checkError={syncPayment.isError ? errorMessage(syncPayment.error) : null}
            />
          ) : view === 'paid' ? (
            <StatusBlock id="titulo-status" tone="sucesso" icon="✅" title="Pagamento aprovado">
              <p>
                Recebemos {formatMoney(order.totalCents)}
                {order.paidAt ? ` em ${formatDateTime(order.paidAt)}` : ''}. Guarde o código do pedido,{' '}
                <strong>{order.code}</strong>, para consultar depois.
              </p>
              <Link to="/" className="btn btn-primario mt-4">
                Continuar comprando
              </Link>
            </StatusBlock>
          ) : view === 'failed' ? (
            <StatusBlock id="titulo-status" tone="erro" icon="❌" title="O pagamento não foi concluído">
              <p>{order.payment?.failureReason ?? 'A cobrança foi recusada.'}</p>
              <p className="mt-1">Nenhum valor foi cobrado. Você pode gerar um novo PIX para este pedido.</p>
              <RetryButton pending={startPayment.isPending} onClick={() => startPayment.mutate()} />
              {/* Só mostra o erro da nova tentativa se ele trouxer informação diferente da já exibida. */}
              {startPayment.isError && errorMessage(startPayment.error) !== order.payment?.failureReason && (
                <p className="mt-2 text-sm font-semibold text-caju">{errorMessage(startPayment.error)}</p>
              )}
            </StatusBlock>
          ) : view === 'expired' ? (
            <StatusBlock
              id="titulo-status"
              tone="aviso"
              icon="⌛"
              title={order.payment?.status === 'CANCELED' ? 'Este PIX foi cancelado' : 'Este PIX expirou'}
            >
              <p>O código não pode mais ser pago. Gere um novo PIX para concluir o pedido.</p>
              <RetryButton pending={startPayment.isPending} onClick={() => startPayment.mutate()} />
              {startPayment.isError && <p className="mt-2 text-sm font-semibold text-caju">{errorMessage(startPayment.error)}</p>}
            </StatusBlock>
          ) : view === 'canceled' ? (
            <StatusBlock id="titulo-status" tone="neutro" icon="🚫" title="Pedido cancelado">
              <p>Este pedido foi cancelado e não pode mais ser pago.</p>
              <Link to="/" className="btn btn-primario mt-4">
                Fazer um novo pedido
              </Link>
            </StatusBlock>
          ) : (
            <StatusBlock id="titulo-status" tone="neutro" icon="↩️" title="Pagamento estornado">
              <p>O valor deste pedido foi devolvido.</p>
            </StatusBlock>
          )}
        </div>

        <hr className="my-6 border-t-2 border-dashed border-linha" />

        <h2 className="text-xl font-bold">Itens</h2>
        <ul className="mt-2 divide-y divide-linha">
          {order.items.map((item) => (
            <li key={item.productId} className="flex justify-between gap-3 py-2">
              <span>
                <span className="font-semibold">{item.quantity}×</span> {item.productName}
              </span>
              <span className="shrink-0 font-semibold">{formatMoney(item.subtotalCents)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex items-baseline justify-between border-t-2 border-tinta pt-3">
          <span className="font-semibold">Total</span>
          <span className="font-display text-2xl font-extrabold">{formatMoney(order.totalCents)}</span>
        </div>
        <p className="mt-3 text-sm text-sombra">
          {order.customer.name}, CPF {order.customer.document}
        </p>
      </section>

      {order.status === 'AWAITING_PAYMENT' && (
        <div className="mt-6">
          <CancelOrder
            pending={cancelOrder.isPending}
            error={cancelOrder.isError ? errorMessage(cancelOrder.error) : null}
            onConfirm={() => cancelOrder.mutate()}
          />
        </div>
      )}
    </div>
  );
}

const TONES = {
  sucesso: 'bg-[#dff3e6] text-carnauba-escuro',
  erro: 'bg-caju-claro text-caju',
  aviso: 'bg-cajuina-claro text-tinta',
  neutro: 'bg-folha text-carnauba',
} as const;

function StatusBlock(props: {
  id: string;
  tone: keyof typeof TONES;
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center text-center">
      <span aria-hidden className={`grid size-16 place-items-center rounded-full text-3xl ${TONES[props.tone]}`}>
        {props.icon}
      </span>
      <h2 id={props.id} className="mt-3 text-2xl font-extrabold sm:text-3xl">
        {props.title}
      </h2>
      <div className="mt-2 max-w-md text-tinta/85">{props.children}</div>
    </div>
  );
}

function RetryButton({ pending, onClick }: { pending: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-destaque mt-4" onClick={onClick} disabled={pending}>
      {pending ? (
        <>
          <Spinner /> Gerando…
        </>
      ) : (
        'Gerar novo PIX'
      )}
    </button>
  );
}

function AwaitingPayment(props: {
  order: Order;
  payment: Payment;
  checking: boolean;
  onCheck: () => void;
  checkError: string | null;
}) {
  const { order, payment } = props;
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const codeRef = useRef<HTMLTextAreaElement>(null);

  const copy = async () => {
    if (!payment.pixCode) return;
    try {
      await navigator.clipboard.writeText(payment.pixCode);
      setCopied(true);
      setCopyFailed(false);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Sem permissão de área de transferência: seleciona o código para copiar à mão.
      setCopied(false);
      setCopyFailed(true);
      codeRef.current?.select();
    }
  };

  return (
    <div className="flex flex-col items-center text-center">
      <h2 id="titulo-status" className="text-2xl font-extrabold sm:text-3xl">
        Pague {formatMoney(order.totalCents)} com PIX
      </h2>
      <p className="mt-2 flex items-center gap-2 text-sombra" role="status">
        <Spinner className="size-4" /> Aguardando pagamento. Esta página atualiza sozinha.
      </p>
      <Deadline expiresAt={payment.expiresAt} />

      {payment.pixCode ? (
        <>
          <div className="mt-5 rounded-xl border-2 border-tinta bg-white p-3">
            {payment.pixQrImage ? (
              <img src={payment.pixQrImage} alt="QR code do PIX" className="size-52" />
            ) : (
              <QRCodeSVG value={payment.pixCode} size={208} title="QR code do PIX" />
            )}
          </div>

          <ol className="mt-5 w-full max-w-sm list-decimal space-y-1 pl-5 text-left text-sm">
            <li>Abra o app do seu banco e escolha pagar com PIX.</li>
            <li>Aponte a câmera para o QR code ou cole o código abaixo.</li>
            <li>Confirme o valor e conclua o pagamento.</li>
          </ol>

          <div className="mt-4 w-full">
            <label htmlFor="pix-codigo" className="mb-1 block text-left text-sm font-semibold">
              PIX copia e cola
            </label>
            <textarea
              ref={codeRef}
              id="pix-codigo"
              readOnly
              rows={3}
              value={payment.pixCode}
              onFocus={(event) => event.currentTarget.select()}
              className="campo resize-none break-all py-2 font-mono text-sm"
            />
            <button type="button" className="btn btn-destaque mt-2 w-full" onClick={copy}>
              {copied ? 'Código copiado' : 'Copiar código PIX'}
            </button>
            {copyFailed && (
              <p role="alert" className="mt-2 text-sm font-semibold">
                O navegador não deixou copiar. O código está selecionado: use Copiar ou Ctrl+C.
              </p>
            )}
            <span className="sr-only" aria-live="polite">
              {copied ? 'Código PIX copiado para a área de transferência' : ''}
            </span>
          </div>
        </>
      ) : payment.payUrl ? (
        <>
          <p className="mt-4 max-w-sm text-sm">
            O pagamento é feito em uma página segura da Pagsmile. Depois de pagar, você volta para este pedido.
          </p>
          <a href={payment.payUrl} className="btn btn-destaque mt-4 w-full">
            Ir para a página de pagamento
          </a>
        </>
      ) : null}

      <button type="button" className="btn btn-contorno mt-3 w-full" onClick={props.onCheck} disabled={props.checking}>
        {props.checking ? (
          <>
            <Spinner /> Verificando…
          </>
        ) : (
          'Já paguei, verificar agora'
        )}
      </button>
      {props.checkError && <p className="mt-2 text-sm font-semibold text-caju">{props.checkError}</p>}
    </div>
  );
}

/**
 * Prazo do PIX. O contador só informa: quem encerra a cobrança é a API, depois
 * de conferir com a gateway que ela não foi paga.
 */
function Deadline({ expiresAt }: { expiresAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const remaining = new Date(expiresAt).getTime() - now;
  return (
    // aria-live="off": sem isso, o leitor de tela falaria a cada segundo.
    <p role="timer" aria-live="off" className="mt-3 rounded-full bg-cajuina-claro px-4 py-1.5 text-sm font-semibold">
      {remaining > 0 ? (
        <>
          Pague até {formatTime(expiresAt)}. Faltam <span className="tabular-nums">{formatCountdown(remaining)}</span>
        </>
      ) : (
        'O prazo terminou. Conferindo se o pagamento entrou…'
      )}
    </p>
  );
}

/** Cancelar pede confirmação na própria página, sem alert() do navegador. */
function CancelOrder({ pending, error, onConfirm }: { pending: boolean; error: string | null; onConfirm: () => void }) {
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

/** Gateways de teste em que o PIX não pode ser pago, e o que dizer sobre cada uma. */
const SIMULATED_GATEWAYS: Record<string, string> = {
  juntosefaz:
    'A loja está ligada ao ambiente de testes da Juntos Se Faz, onde o PIX não pode ser pago de verdade. Escolha o resultado que a gateway deve devolver:',
  mock: 'A API está usando uma gateway simulada, então este PIX não pode ser pago de verdade. Escolha o resultado:',
};

/** Painel de demonstração. Com a Pagsmile ele não aparece. */
function SimulationPanel({ payment, onDone }: { payment: Payment; onDone: () => void }) {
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
