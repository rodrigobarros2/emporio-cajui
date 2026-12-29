import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import type { Order, Payment } from '../../lib/api';
import { formatCountdown, formatMoney, formatTime } from '../../lib/format';
import { Spinner } from '../Feedback';

/** PIX gerado: QR code, "copia e cola", prazo e conferência manual. */
export function AwaitingPayment(props: {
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
