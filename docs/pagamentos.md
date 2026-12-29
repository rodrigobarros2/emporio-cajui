# Pagamentos em detalhe

O resumo está no [README](../README.md#gateway-e-fluxo-de-pagamento). O código está em [`backend/src/modules/payments`](../backend/src/modules/payments).

## Passo a passo

```
Navegador                 API                              Juntos Se Faz (staging)
   │  POST /api/orders     │                                        │
   │──────────────────────►│ calcula o total a partir do catálogo   │
   │◄───── 201 pedido ─────│ pedido = AWAITING_PAYMENT              │
   │                       │                                        │
   │ POST /orders/:id/payments                                      │
   │──────────────────────►│ grava pagamento INITIATED              │
   │                       │───────── POST /payments ──────────────►│
   │                       │◄──────── id, pix_code ─────────────────│
   │◄─── 201 código PIX ───│ pagamento = PENDING, vale 30 min       │
   │                       │                                        │
   │ GET /orders/:id  (a cada 3 s)                                  │
   │──────────────────────►│                                        │
   │ "Aprovar" no painel de demonstração                            │
   │──────────────────────►│── POST /payments/:id/approve ─────────►│
   │                       │◄──────── status: approved ─────────────│
   │◄───── pedido PAID ────│ pagamento = SUCCEEDED, pedido = PAID   │
```

1. **Pedido.** O frontend envia só ids e quantidades. Nome e preço vêm do banco.
2. **Cobrança.** O pagamento é gravado como `INITIATED` **antes** da chamada à gateway. Se ela falhar, a tentativa fica registrada como `FAILED` com o motivo, e a pessoa pode tentar de novo.
3. **Espera.** A tela mostra o QR code, o "copia e cola" e quanto tempo falta, e relê o pedido a cada 3 segundos.
4. **Resultado.** Sucesso, falha, expiração e cancelamento têm telas próprias. Falha e expiração oferecem "Gerar novo PIX".

## Validade do PIX

Cada cobrança vale 30 minutos (`PIX_EXPIRATION_MINUTES`). Quem decide é o servidor, não o contador da tela:

- Vencido o prazo, a API consulta a gateway e só então marca `EXPIRED`. Quem pagou no último minuto é aprovado.
- Se a gateway não responder, a cobrança espera até 1 hora além do prazo antes de ser encerrada.
- Um pagamento que apareça depois da expiração não reabre o pedido: fica marcado para revisão no painel.

## Cancelamento e expiração também na gateway

Cancelar um pedido encerra a cobrança dos dois lados, nesta ordem:

1. A API consulta a gateway. Se o dinheiro já entrou, o pedido vira `PAID` e o cancelamento é recusado (`409`).
2. Chama `POST /payments/:id/cancel`. Se a gateway responder que a cobrança foi paga nesse meio-tempo, vale o pagamento.
3. Cancela pedido e pagamento em uma transação. Se um aviso de pagamento chegou entre os passos, ela encontra o pedido pago e também recusa.

Se a gateway falhar, o pedido é cancelado mesmo assim e a reconciliação repete o pedido de encerramento até ela confirmar. A confirmação fica em `payment_events`, o que impede chamadas repetidas. Um PIX que vence passa pelo mesmo encerramento, para que o código antigo deixe de valer. Se ainda assim um pagamento aparecer, o pedido não reabre: ele recebe o selo "Revisar" no painel e gera um log de erro.

No staging, `/cancel` responde `cancelled` sem conferir o estado anterior. Por isso a consulta do passo 1 não pode ser dispensada. A integração com a Pagsmile não encerra a cobrança lá; nela, o cancelamento é só local.

## Como evito aprovações indevidas

- **O frontend não aprova nada.** Nenhuma rota aceita um status vindo do cliente. Ele só muda com base na resposta da gateway ou em webhook assinado.
- **Conferência de valor.** Se o valor informado pela gateway for diferente do pedido, o evento é gravado como `rejected` e o pagamento fica marcado para revisão. Um aviso recusado não impede que o aviso correto seja aceito depois.
- **Máquina de estados.** Estados finais não voltam atrás. Um "expirado" atrasado não desfaz um pagamento aprovado.
- **Idempotência.** Cada evento tem uma chave única (`payment_events.dedupe_key`). `POST /api/orders` aceita `Idempotency-Key` e recusa a mesma chave com dados diferentes (`422`). `POST /api/orders/:id/payments` devolve a cobrança em aberto em vez de criar outra.
- **Concorrência.** Toda mudança de status ocorre em uma transação que trava pedido e pagamento (`SELECT ... FOR UPDATE`), sempre na mesma ordem. Um índice único parcial impede duas cobranças abertas para o mesmo pedido.

## Reconciliação

A cada minuto o servidor confere as cobranças em aberto na gateway, para o caso de alguém pagar e fechar a página. Ela também encerra os PIX vencidos e repete encerramentos que falharam. No staging da Juntos Se Faz a consulta responde sempre `pending`, então ela não descobre pagamentos ali; com uma gateway real, cobre o webhook que se perde.

## Pagsmile: segunda integração, não testada com credenciais

A Pagsmile também está implementada (`PAYMENT_PROVIDER=pagsmile`), mas **nunca rodou contra o serviço real**: o acesso ao sandbox depende do contato comercial deles. O código segue a [documentação oficial](https://docs.pagsmile.com/) e é testado com respostas simuladas. Ela permanece porque exercita o que a Juntos Se Faz não oferece hoje, que é a confirmação por webhook, e mostra que trocar de gateway não mexe nas regras de pagamento.

- **Endpoints:** `/trade/pay` (PIX na tela da loja) ou `/trade/create` (página da Pagsmile), conforme `PAGSMILE_INTEGRATION`; `/trade/query` para consulta.
- **Webhook:** `POST /api/webhooks/pagsmile`, com HMAC-SHA256 calculado sobre o corpo bruto, comparado em tempo constante e com tolerância de horário. Antes de aprovar, confere valor, moeda, `app_id` e `trade_no`. Um aviso de estorno nunca aprova um pagamento.
- **Em desenvolvimento**, a Pagsmile precisa alcançar a API: exponha a porta 3333 com um túnel (`ngrok http 3333`) e coloque o endereço em `PUBLIC_API_URL`.

## Como rastrear um pagamento

- **Pelo painel:** o detalhe do pedido mostra cada tentativa e cada evento, com origem, resultado e motivo.
- **Pelos logs (JSON):** toda linha traz o `requestId`, devolvido também no header `X-Request-Id`. Mudanças de status trazem `paymentId`, `orderId`, origem, estado anterior e novo: `docker compose logs api --no-log-prefix | grep <paymentId>`.
