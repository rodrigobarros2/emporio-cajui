# Empório Cajuí

Loja virtual de produtos regionais do Piauí com checkout por **PIX**, feita como desafio técnico para a vaga de Desenvolvedor Fullstack Pleno.

A pessoa escolhe produtos, informa seus dados, recebe um código PIX e acompanha o estado do pagamento em tempo real. O projeto tem frontend e backend próprios e usa a gateway **Juntos Se Faz** em ambiente de testes (staging). A **Pagsmile** (sandbox) também está integrada, e a troca é feita por uma variável de ambiente.

> Loja de demonstração: nenhum produto é enviado e os pagamentos rodam em ambiente de teste.

**Para ver funcionando em um comando, sem credenciais** (gateway simulada, [entenda por quê](#o-que-é-mock-e-por-quê)):

```bash
git clone https://github.com/rodrigobarros2/emporio-cajui.git && cd emporio-cajui
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build
```

Loja em http://localhost:5173, painel em http://localhost:5173/admin (`admin@emporiocajui.test`, senha `demonstracao`) e API documentada em http://localhost:3333/docs.

**Por onde começar a ler o código:** [`payments.service.ts`](backend/src/modules/payments/payments.service.ts) (regras de pagamento), [`state-machine.ts`](backend/src/modules/payments/state-machine.ts) (transições) e [`docs/decisoes.md`](docs/decisoes.md) (por que é assim e o que se perde com cada escolha).

## Sumário

- [Tecnologias](#tecnologias)
- [Arquitetura](#arquitetura)
- [Como rodar](#como-rodar)
- [Variáveis de ambiente](#variáveis-de-ambiente)
- [Gateway e fluxo de pagamento](#gateway-e-fluxo-de-pagamento)
- [Documentação da API](#documentação-da-api)
- [Testes](#testes)
- [Segurança](#segurança)
- [Decisões e limitações conhecidas](#decisões-e-limitações-conhecidas)
- [Uso de IA](#uso-de-ia)

## Tecnologias

| Camada | Escolha | Por quê |
| --- | --- | --- |
| Linguagem | TypeScript (Node.js 22) nas duas pontas | Um só idioma, tipos compartilháveis e validação de contrato em tempo de compilação. |
| API | Express 5 + Zod | Express é o framework da stack da vaga e o mais conhecido do ecossistema Node. Cada rota é declarada uma vez com esquemas Zod (`src/http/route-kit.ts`), e dessa declaração saem a validação, os tipos do handler e o OpenAPI. A documentação não fica defasada do código. |
| Banco | PostgreSQL 16 + Drizzle ORM | Transações, `SELECT ... FOR UPDATE` e índice único parcial são a base da consistência dos pagamentos. O Drizzle gera SQL legível e migrations versionadas. |
| Frontend | React 19 + Vite + Tailwind CSS 4 | SPA leve; TanStack Query cuida de cache, repetição e polling do estado do pagamento; React Hook Form + Zod validam o checkout. |
| Autenticação | JWT (HS256) + scrypt | Token de curta duração para o painel administrativo; senha guardada só como hash com salt, usando o `crypto` nativo do Node. |
| Testes | Vitest + PGlite + Testing Library | Os testes de integração sobem a API inteira sobre um Postgres em memória, com as migrations reais, sem precisar de Docker. No frontend, os testes usam as telas como uma pessoa usaria. |
| Infra | Docker + Docker Compose + GitHub Actions | Um comando sobe banco, API e frontend. A CI roda tipos, testes e build em cada pull request e na `main`. |

## Arquitetura

Monolito modular com frontend separado. As decisões e seus custos estão em [`docs/decisoes.md`](docs/decisoes.md).

```
emporio-cajui/
├── backend/
│   ├── drizzle/                  migrations SQL versionadas
│   ├── src/
│   │   ├── config/env.ts         leitura e validação das variáveis de ambiente
│   │   ├── db/                   schema, conexão, migrate e seed
│   │   ├── http/                 rotas, esquemas de entrada/saída (contrato da API)
│   │   ├── modules/
│   │   │   ├── products/         catálogo
│   │   │   ├── orders/           criação e consulta de pedidos
│   │   │   ├── auth/             login e verificação de token
│   │   │   ├── admin/            consultas do painel administrativo
│   │   │   └── payments/
│   │   │       ├── state-machine.ts   transições permitidas do pagamento
│   │   │       ├── payments.service.ts regras de pagamento, webhook e reconciliação
│   │   │       ├── reconciler.ts      agendamento da reconciliação automática
│   │   │       └── gateway/           interface + Pagsmile + Juntos Se Faz + mock
│   │   ├── shared/               erros, CPF, dinheiro, logs e contexto da requisição
│   │   ├── app.ts                montagem do Express (middlewares, erros, Swagger)
│   │   └── server.ts             ponto de entrada
│   └── test/
└── frontend/
    └── src/
        ├── lib/                  cliente da API, carrinho, formatadores
        ├── components/           layout, carrinho, feedback
        ├── pages/                vitrine, checkout, pedido, meus pedidos, painel
        └── test/                 apoio aos testes de tela
```

Separação de responsabilidades no backend:

- **Rotas (`http/`)** só traduzem HTTP: validam a entrada, chamam um serviço e convertem a resposta. Não têm regra de negócio.
- **Serviços (`modules/`)** concentram as regras. Recebem as dependências pelo construtor (banco, gateway, logger), o que permite testar com um banco em memória e uma gateway falsa.
- **Gateway** é uma interface (`PaymentGateway`). Cada provedor fica em um arquivo (`gateway/pagsmile.ts`, `gateway/juntosefaz.ts`); cada gateway traduz os próprios status para os nossos, e trocar de provedor não mexe na máquina de estados. O formato do webhook ainda é o da Pagsmile.
- **Frontend** nunca fala com a gateway nem conhece credenciais. Ele só conversa com a nossa API.

### Modelo de dados

- `products`: catálogo. Preço em centavos (inteiro).
- `orders` e `order_items`: o item guarda nome e preço **no momento da compra**, então o pedido não muda se o catálogo mudar.
- `payments`: cada tentativa de pagamento de um pedido. Um índice único parcial garante **no máximo uma cobrança em aberto por pedido**.
- `users`: administradores do painel (e-mail, hash da senha, papel).
- `payment_events`: histórico de tudo que tentou mudar um pagamento (webhook, consulta, sistema), com o resultado (`applied`, `ignored`, `rejected`) e uma chave de deduplicação única.

### Estados

```
Pagamento:  INITIATED ──► PENDING ──► SUCCEEDED ──► REFUNDED
                │            │
                └────────────┴──► FAILED | CANCELED | EXPIRED   (finais)

Pedido:     AWAITING_PAYMENT ──► PAID ──► REFUNDED
                   └──► CANCELED
```

Um pedido só vira `PAID` na mesma transação em que seu pagamento vira `SUCCEEDED`. Depois de uma falha ou expiração, o pedido continua `AWAITING_PAYMENT` e aceita uma nova tentativa.

## Como rodar

Pré-requisitos: **Docker** com Compose, ou **Node.js 20+** e um PostgreSQL.

### Opção 1: tudo com Docker

```bash
cp backend/.env.example backend/.env    # preencha JWT_SECRET, ADMIN_PASSWORD e JUNTOSEFAZ_TOKEN
docker compose up --build
```

- Loja: http://localhost:5173
- Painel administrativo: http://localhost:5173/admin (login: `ADMIN_EMAIL` e `ADMIN_PASSWORD` do `.env`)
- API: http://localhost:3333
- Documentação da API: http://localhost:3333/docs

As migrations e o catálogo inicial são aplicados automaticamente quando a API sobe.

### Opção 2: Node direto na máquina

```bash
# 1. Banco (ou use um PostgreSQL já instalado e ajuste a DATABASE_URL)
docker compose up -d db

# 2. Backend
cd backend
cp .env.example .env                    # preencha JWT_SECRET, ADMIN_PASSWORD e JUNTOSEFAZ_TOKEN
npm install
npm run db:setup                        # migrations + catálogo inicial
npm run dev                             # http://localhost:3333

# 3. Frontend (em outro terminal)
cd frontend
cp .env.example .env
npm install
npm run dev                             # http://localhost:5173
```

### Sem credenciais da gateway

Para ver a aplicação funcionando sem conta em nenhuma gateway, use `PAYMENT_PROVIDER=mock` no `backend/.env`. Nesse modo a API usa uma gateway falsa em memória e a tela do pedido mostra um painel "Modo demonstração" para simular aprovação, recusa e expiração. Veja [o que é mock](#o-que-é-mock-e-por-quê).

### Banco de dados

- Conexão: variável `DATABASE_URL`.
- `npm run db:migrate` aplica as migrations de `backend/drizzle/`.
- `npm run db:seed` insere o catálogo inicial (pode rodar várias vezes sem duplicar) e cria ou atualiza o administrador, se `ADMIN_EMAIL` e `ADMIN_PASSWORD` estiverem definidos.
- `npm run db:generate` gera uma nova migration depois de alterar `src/db/schema.ts`.

## Variáveis de ambiente

Os arquivos `.env` não vão para o Git; `backend/.env.example` e `frontend/.env.example` listam tudo, sem segredos.

### Backend (`backend/.env`)

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `DATABASE_URL` | sim | | Conexão com o PostgreSQL. |
| `PORT` | não | `3333` | Porta da API. |
| `FRONTEND_URL` | não | `http://localhost:5173` | Origem liberada no CORS (várias, separadas por vírgula). |
| `PUBLIC_API_URL` | não | `http://localhost:3333` | URL pública da API. Base da `notify_url` enviada à gateway. |
| `TRUST_PROXY_HOPS` | não | `0` | Quantos proxies confiáveis ficam na frente da API. Com `0`, `X-Forwarded-For` é ignorado, para ninguém forjar o IP e escapar do limite de requisições. |
| `JWT_SECRET` | sim | | Segredo que assina os tokens do painel (32+ caracteres). |
| `ADMIN_EMAIL` | não | | E-mail do administrador criado pelo seed. |
| `ADMIN_PASSWORD` | não | | Senha do administrador (10+ caracteres). |
| `PAYMENT_PROVIDER` | não | `juntosefaz` | `juntosefaz` (staging), `pagsmile` (sandbox) ou `mock`. |
| `PAGSMILE_BASE_URL` | não | `https://gateway-test.pagsmile.com` | Endereço do sandbox. |
| `PAGSMILE_APP_ID` | com `pagsmile` | | App ID do sandbox. |
| `PAGSMILE_SECURITY_KEY` | com `pagsmile` | | Chave de segurança do sandbox. |
| `PAGSMILE_WEBHOOK_SECRET` | não | usa a `SECURITY_KEY` | Segredo do HMAC dos webhooks. |
| `PAGSMILE_INTEGRATION` | não | `pix` | `pix` (API direta, QR na tela da loja) ou `checkout` (página de pagamento da Pagsmile). |
| `JUNTOSEFAZ_TOKEN` | com `juntosefaz` | | Token de staging da Juntos Se Faz. |
| `JUNTOSEFAZ_BASE_URL` | não | `https://www.juntosefaz.com.br/gateway/api/v1` | Endereço da API de staging. |
| `GATEWAY_TIMEOUT_MS` | não | `10000` | Tempo máximo de espera por resposta da gateway. |
| `WEBHOOK_TOLERANCE_SECONDS` | não | `300` | Janela aceita para o timestamp do webhook. |
| `RECONCILE_INTERVAL_SECONDS` | não | `60` | Intervalo da reconciliação automática. `0` desliga. |
| `LOG_LEVEL` | não | `info` | Nível dos logs. |

A API valida essas variáveis ao subir. Se faltar algo, ela para com uma mensagem dizendo exatamente o que falta.

### Frontend (`frontend/.env`)

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:3333` | Endereço da API. É a única configuração do frontend e não é segredo. |

## Gateway e fluxo de pagamento

**Gateway principal: Juntos Se Faz, ambiente staging**, método PIX. A Pagsmile ficou como segunda integração porque o acesso ao painel e às chaves depende de contato com a equipe comercial deles.

| `PAYMENT_PROVIDER` | O que é | O PIX pode ser pago? | Como o pagamento é confirmado |
| --- | --- | --- | --- |
| `pagsmile` | Sandbox da Pagsmile | Sim, no ambiente de testes deles | Webhook assinado e consulta à gateway |
| `juntosefaz` | Staging da Juntos Se Faz | Não: a API deles é simulada e não guarda estado | Resposta da API deles a uma aprovação ou recusa [pedida pela tela](#juntos-se-faz-o-que-é-real-e-o-que-é-simulado) |
| `mock` | Gateway falsa em memória, sem rede | Não | [Simulação local](#o-que-é-mock-e-por-quê) |

### Pagsmile

**Ambiente sandbox** (`https://gateway-test.pagsmile.com`), método **PIX**, pela API direta de Payin. Escolhi o PIX com QR code exibido na própria loja porque a pessoa não sai do site e porque nenhum dado de cartão passa pela aplicação.

Endpoints da Pagsmile usados, conforme a [documentação oficial](https://docs.pagsmile.com/):

| Uso | Endpoint | Onde está no código |
| --- | --- | --- |
| Criar cobrança PIX (API direta) | `POST /trade/pay` | `gateway/pagsmile.ts` → `createDirectPix` |
| Criar cobrança PIX (página de pagamento) | `POST /trade/create` | `gateway/pagsmile.ts` → `createHostedCheckout` |
| Consultar cobrança | `POST /trade/query` | `gateway/pagsmile.ts` → `getCharge` |
| Receber notificação | `POST {PUBLIC_API_URL}/api/webhooks/pagsmile` | `gateway/pagsmile-webhook.ts` e `http/routes.ts` |

A autenticação é `Authorization: Basic base64(app_id:security_key)`, montada apenas no backend.

### Dois modos de integração

A Pagsmile habilita a API direta por aplicativo. Um app sem essa permissão recebe `trade type restricted` em `/trade/pay`. Por isso a integração tem dois modos, escolhidos por `PAGSMILE_INTEGRATION`:

- **`pix` (padrão):** API direta. O QR code e o "copia e cola" aparecem na tela do pedido.
- **`checkout`:** a API cria a cobrança em `/trade/create` e a tela do pedido leva a pessoa para a página de pagamento da Pagsmile; ao terminar, ela volta para o pedido (`return_url`).

Nos dois modos, tudo depois da criação da cobrança é igual: mesmo webhook, mesma reconciliação, mesma máquina de estados.

### Passo a passo

```
Navegador                API                                   Pagsmile
   │  POST /api/orders    │                                       │
   │─────────────────────►│ calcula o total a partir do catálogo  │
   │◄──── 201 pedido ─────│ pedido = AWAITING_PAYMENT             │
   │                      │                                       │
   │ POST /orders/:id/payments                                    │
   │─────────────────────►│ grava pagamento INITIATED             │
   │                      │──────── POST /trade/pay ─────────────►│
   │                      │◄─────── qr_code, trade_no ────────────│
   │◄── 201 código PIX ───│ pagamento = PENDING                   │
   │                      │                                       │
   │ GET /orders/:id  (a cada 3 s)                                │
   │─────────────────────►│                                       │
   │                      │◄── POST /api/webhooks/pagsmile ───────│  cliente pagou
   │                      │ valida assinatura, valor e app_id     │
   │                      │ pagamento = SUCCEEDED, pedido = PAID  │
   │◄──── pedido PAID ────│                                       │
```

1. **Pedido.** O frontend envia só ids e quantidades. Nome e preço vêm do banco; qualquer preço enviado pelo cliente é ignorado.
2. **Cobrança.** O pagamento é gravado como `INITIATED` **antes** da chamada à gateway. Se a chamada falhar, a tentativa fica registrada como `FAILED` com o motivo, e a pessoa pode tentar de novo.
3. **Espera.** A tela do pedido relê o estado a cada 3 segundos e mostra QR code e "copia e cola".
4. **Confirmação**, por dois caminhos que passam pelo mesmo ponto do código:
   - **Webhook** da Pagsmile, com assinatura validada.
   - **Reconciliação:** a API consulta `/trade/query`. Isso acontece enquanto a tela do pedido está aberta (`POST /api/payments/:id/sync`, também no botão "Já paguei, verificar agora") e sozinho no servidor, a cada minuto, para quem pagou e fechou a página. É o que faz o fluxo funcionar em `localhost`, onde o webhook não chega.
5. **Resultado.** Sucesso, falha, expiração e cancelamento têm telas próprias. Falha e expiração oferecem "Gerar novo PIX".

### Como evito aprovações indevidas

- **O frontend não aprova nada.** Não existe rota que receba um status do cliente. O status só muda com base em webhook assinado ou em resposta da própria gateway.
- **Assinatura do webhook.** Header `Pagsmile-Signature: t=<timestamp>,v2=<HMAC-SHA256>` calculado sobre o corpo bruto, comparado em tempo constante, com janela de tolerância para o horário. O `t` não entra no HMAC da Pagsmile, então quem garante que um webhook repetido não tenha efeito é a deduplicação, abaixo.
- **Conferência além da assinatura.** Para aprovar, o valor notificado precisa ser igual ao do pedido, a moeda precisa ser BRL e `app_id` e `trade_no` precisam bater com a cobrança registrada. Se algo divergir, o evento é gravado como `rejected` e o pagamento fica marcado para revisão.
- **Máquina de estados.** Estados finais não voltam atrás. Um webhook atrasado de "expirado" não desfaz um pagamento aprovado.
- **Idempotência.** Cada evento tem uma chave única (`payment_events.dedupe_key`); a mesma notificação entregue várias vezes é aplicada uma vez só. `POST /api/orders` aceita `Idempotency-Key` e recusa a mesma chave com dados diferentes (`422`). `POST /api/orders/:id/payments` devolve a cobrança em aberto em vez de criar outra.
- **Concorrência.** Toda mudança de status acontece em uma transação que trava pedido e pagamento (`SELECT ... FOR UPDATE`), sempre na mesma ordem. O índice único parcial impede duas cobranças abertas para o mesmo pedido mesmo com requisições simultâneas.

### Juntos Se Faz: o que é real e o que é simulado

A [documentação do staging](https://www.juntosefaz.com.br/gateway/docs) informa que as operações são simuladas e sem persistência: consultar um pagamento devolve sempre `pending`, o código PIX não pode ser pago e a entrega de webhooks não é descrita.

| Etapa | Endpoint | O que acontece |
| --- | --- | --- |
| Criar cobrança | `POST /payments` | Chamada real. O id e o `pix_code` exibidos vêm da gateway. |
| Consultar | `GET /payments/:id` | Chamada real, mas sempre `pending`. A reconciliação roda e nunca aprova nada. |
| Obter um resultado | `POST /payments/:id/approve`, `/decline` ou `/expire` | **Simulação.** O painel "Modo demonstração" pede o resultado, o **backend** chama a gateway e aplica o que ela responder. |

Escolhi esse caminho porque é o único que a API oferece para sair de `pending`. A resposta passa pelas mesmas travas de uma confirmação comum: id conferido, máquina de estados e histórico de eventos. Se a gateway falhar, o pedido continua aguardando. Como a documentação pede só dados fictícios, nome, CPF, e-mail e telefone **não** são enviados a ela.

### Como rastrear um pagamento

- **Pelo painel:** o detalhe do pedido mostra cada tentativa e cada evento recebido, com origem, resultado e motivo.
- **Pelos logs (JSON):** toda linha traz o `requestId`, o mesmo devolvido no header `X-Request-Id`. Mudanças de status trazem `paymentId`, `orderId`, origem, estado anterior e novo:

```json
{"requestId":"0afb695f…","paymentId":"e9f340af…","orderId":"37a7be01…","from":"PENDING","to":"SUCCEEDED","source":"webhook","msg":"status do pagamento alterado"}
```

```bash
docker compose logs api --no-log-prefix | grep <paymentId>
```

### Recebendo webhooks em desenvolvimento

A Pagsmile precisa alcançar a API pela internet. Em desenvolvimento, exponha a porta 3333 com um túnel e aponte a variável para ele:

```bash
ngrok http 3333                       # ou: cloudflared tunnel --url http://localhost:3333
# no backend/.env:
PUBLIC_API_URL=https://<seu-endereço-do-túnel>
```

Sem túnel, a aplicação continua funcionando pela reconciliação descrita acima.

### O que é mock e por quê

`src/modules/payments/gateway/mock.ts` é uma gateway falsa em memória. Ela **não substitui** as integrações e existe por dois motivos:

1. **Testes automatizados** não devem depender de rede nem de credenciais.
2. **Rodar o projeto sem conta em nenhuma gateway**, com `PAYMENT_PROVIDER=mock`.

Com o mock ativo, a API registra `POST /api/dev/payments/:id/simulate` e o frontend mostra o painel "Modo demonstração". Com `PAYMENT_PROVIDER=pagsmile` essa rota não existe. A API também se recusa a subir com mock em `NODE_ENV=production`.

Todo o restante (pedidos, máquina de estados, webhook, validação de assinatura, banco) é o código real nos dois modos.

## Documentação da API

Com a API rodando:

- **Swagger UI:** http://localhost:3333/docs
- **OpenAPI (JSON):** http://localhost:3333/docs/json

A especificação é gerada dos mesmos esquemas que validam as requisições.

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/health` | Verifica API e banco. |
| `GET` | `/api/products` | Lista produtos. Query: `search`, `category`, `page`, `pageSize`. |
| `GET` | `/api/products/:id` | Detalhe de um produto. |
| `POST` | `/api/orders` | Cria um pedido. Header opcional `Idempotency-Key`. |
| `GET` | `/api/orders/:id` | Pedido, itens e tentativa de pagamento mais recente. |
| `POST` | `/api/orders/:id/cancel` | Cancela um pedido ainda não pago. |
| `POST` | `/api/orders/:id/payments` | Inicia (ou retoma) o pagamento PIX. |
| `GET` | `/api/payments/:id` | Estado de um pagamento. |
| `POST` | `/api/payments/:id/sync` | Reconsulta a gateway e atualiza o estado. |
| `POST` | `/api/webhooks/pagsmile` | Notificações da Pagsmile (assinadas). |
| `POST` | `/api/auth/login` | Login do painel. Devolve um JWT válido por 2 horas. |
| `GET` | `/api/admin/orders` | **Protegida.** Lista pedidos. Query: `status`, `page`, `pageSize`. |
| `GET` | `/api/admin/orders/:id` | **Protegida.** Pedido com tentativas de pagamento e histórico de eventos. |

Valores monetários são inteiros em **centavos**. Datas são ISO 8601 em UTC.

### Exemplos

Listar produtos:

```bash
curl "http://localhost:3333/api/products?search=caju&pageSize=2"
```

Criar um pedido (troque o `productId` por um id da listagem):

```bash
curl -X POST http://localhost:3333/api/orders \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: pedido-teste-0001" \
  -d '{
    "customer": {
      "name": "Maria da Silva",
      "email": "maria@example.com",
      "phone": "(89) 99999-1234",
      "document": "529.982.247-25"
    },
    "items": [{ "productId": "<id-do-produto>", "quantity": 2 }]
  }'
```

```json
{
  "id": "1f0b93d9-b81a-4db3-99c8-678cc0983e0e",
  "code": "1F0B93D9",
  "status": "AWAITING_PAYMENT",
  "totalCents": 2980,
  "customer": { "name": "Maria da Silva", "email": "maria@example.com", "document": "***.982.247-**" },
  "items": [
    { "productId": "…", "productName": "Cajuína cristalina 500 ml", "unitPriceCents": 1490, "quantity": 2, "subtotalCents": 2980 }
  ],
  "payment": null,
  "paidAt": null,
  "createdAt": "2026-12-28T20:29:35.540Z"
}
```

Iniciar o pagamento e consultar:

```bash
curl -X POST http://localhost:3333/api/orders/<id-do-pedido>/payments
curl http://localhost:3333/api/orders/<id-do-pedido>
curl -X POST http://localhost:3333/api/payments/<id-do-pagamento>/sync
```

```json
{
  "id": "5ad36fe0-d69c-405f-aeed-3e01e7fe37c0",
  "orderId": "1f0b93d9-b81a-4db3-99c8-678cc0983e0e",
  "provider": "pagsmile",
  "method": "PIX",
  "status": "PENDING",
  "amountCents": 2980,
  "pixCode": "00020126…",
  "pixQrImage": "data:image/png;base64,…",
  "payUrl": null,
  "failureReason": null,
  "paidAt": null,
  "createdAt": "2026-12-28T20:29:35.576Z",
  "updatedAt": "2026-12-28T20:29:35.579Z"
}
```

Login e rota protegida:

```bash
TOKEN=$(curl -s -X POST http://localhost:3333/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@emporiocajui.test","password":"<sua-senha>"}' | jq -r .token)

curl "http://localhost:3333/api/admin/orders?status=PAID" -H "Authorization: Bearer $TOKEN"
```

### Erros

Todo erro segue o mesmo formato:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Dados inválidos. Confira os campos indicados.",
    "details": [{ "field": "customer.document", "message": "CPF inválido" }]
  }
}
```

| HTTP | `code` | Quando |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` | Corpo, parâmetro ou query inválidos. `details` aponta os campos. |
| 401 | `INVALID_SIGNATURE` | Webhook sem assinatura válida. |
| 401 | `INVALID_CREDENTIALS`, `UNAUTHENTICATED`, `TOKEN_EXPIRED` | Login incorreto, token ausente, inválido ou expirado. |
| 403 | `FORBIDDEN` | Token válido, mas sem papel de administrador. |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` | Recurso ou rota inexistente. |
| 409 | `ORDER_NOT_PAYABLE`, `ORDER_NOT_CANCELABLE`, `PAYMENT_IN_PROGRESS` | O estado atual não permite a operação. |
| 422 | `PRODUCT_UNAVAILABLE`, `ORDER_TOTAL_OUT_OF_RANGE`, `IDEMPOTENCY_KEY_REUSED` | Dados válidos, mas a regra de negócio recusa. |
| 429 | `RATE_LIMITED` | Limite de requisições excedido. |
| 502 | `PAYMENT_GATEWAY_ERROR` | A gateway falhou, recusou ou demorou demais. |
| 503 | `DATABASE_UNAVAILABLE` | `/health` não conseguiu falar com o banco. |
| 500 | `INTERNAL_ERROR` | Erro inesperado. Nunca expõe detalhes internos. |

## Testes

```bash
cd backend && npm test        # 101 testes
cd frontend && npm test       # 25 testes
```

Não é preciso banco nem credenciais: os testes de integração sobem a API em uma porta local, sobre PGlite (Postgres em memória) com as migrations reais e a gateway falsa. Nos testes, cada resposta também é conferida contra o esquema declarado da rota.

O que a suíte do backend cobre:

- **Unidade:** validação de CPF, conversão de valores, máquina de estados, assinatura do webhook (corpo adulterado, segredo errado, horário fora da janela, header malformado) e validação do `.env`.
- **Cliente da Pagsmile** (`fetch` simulado): URL, autenticação e corpo enviados; tratamento de erro de negócio, timeout, resposta inválida; garantia de que a chave não aparece em mensagens de erro.
- **Cliente da Juntos Se Faz** (staging falso, fiel à documentação): autenticação, ausência de dados pessoais, erros e o fluxo completo de aprovação e recusa.
- **Integração (API inteira):** produtos com paginação e filtros; criação de pedido com preço calculado no servidor; idempotência com requisições simultâneas; início de pagamento sem cobrança duplicada; falha da gateway seguida de nova tentativa; webhook aprovando, repetido, atrasado, com valor divergente e com assinatura inválida; estorno; reconciliação sob demanda e automática; cancelamento, inclusive pagamento confirmado depois do cancelamento.
- **Autenticação e painel:** hash de senha; login; mesma resposta para e-mail inexistente e senha errada; token forjado, sem assinatura (`alg: none`), expirado e de usuário sem permissão; listagem com filtro e paginação; histórico de eventos e sinalização de pagamento para revisão.
- **Logs e limites:** `requestId` em todas as linhas, ausência de segredos e dados pessoais, limite de requisições com `X-Forwarded-For` forjado.

No frontend, os testes cobrem vitrine, carrinho, validação do checkout, mudança de preço, falha da API e cada estado da tela do pedido.

Outros comandos: `npm run typecheck` (nas duas pastas) e `npm run build`.

## Segurança

- Credenciais da gateway apenas no backend, lidas de variáveis de ambiente. Nada sensível no frontend nem no repositório.
- Entrada validada com Zod em todas as rotas; consultas parametrizadas pelo ORM.
- Webhook com HMAC-SHA256 sobre o corpo bruto, comparação em tempo constante e deduplicação de eventos.
- Painel administrativo com JWT de 2 horas, algoritmo fixo em HS256 e papel conferido a cada requisição. Senhas com scrypt e salt. O login responde igual para e-mail inexistente e senha errada e tem limite de 10 tentativas por minuto.
- CORS restrito à origem do frontend; cabeçalhos de segurança com Helmet; limite de requisições global (120/min) e mais apertado nas rotas de escrita (20/min).
- Logs estruturados (JSON) sem headers nem corpo das requisições; CPF sempre mascarado nas respostas.
- As notificações de PIX trazem CPF, telefone e conta de quem pagou. O histórico guarda só campos operacionais.
- Erros 500 nunca devolvem stack trace nem SQL.
- Container da API roda com usuário sem privilégios.

## Decisões e limitações conhecidas

- **Pagsmile ainda não exercitada com credenciais.** O cliente segue a documentação oficial e é testado contra respostas documentadas, com `fetch` simulado. A Juntos Se Faz foi exercitada com token real de staging.
- **Simulação pública no staging.** Com `juntosefaz`, quem tem o link do pedido pode simular o resultado do pagamento. É aceitável porque o ambiente não movimenta dinheiro; em produção essa capacidade não existiria.
- **Cliente sem conta.** Só o painel administrativo tem login. Quem compra acessa o pedido pelo UUID, que não é adivinhável, e a resposta traz o CPF mascarado. Em produção eu adicionaria conta de cliente ou um token de acesso por pedido.
- **Token do painel no `sessionStorage`.** Some ao fechar a aba e expira em 2 horas. Um cookie `HttpOnly` protegeria melhor contra XSS, ao custo de tratar CSRF; para um painel de demonstração preferi o caminho mais simples.
- **Painel somente leitura.** Ele mostra pedidos, tentativas e eventos, incluindo os marcados para revisão, mas não executa ações.
- **Cancelamento é local.** A API cancela o pedido do nosso lado, depois de conferir com a gateway que ele não foi pago. Se a pessoa pagar o PIX depois de cancelar, o pedido **não** é reaberto: o pagamento fica com `needs_review = true`, aparece com o selo "Revisar" no painel e gera um log de erro, para estorno manual. Automatizar o estorno é o próximo passo natural.
- **Estorno** é reconhecido quando a gateway notifica, mas não há rota para solicitá-lo.
- **Somente PIX.** Cartão exigiria tokenização no navegador com o SDK da Pagsmile; a interface `PaymentGateway` já isola essa mudança.
- **Sem controle de estoque.**
- **Estorno parcial** é tratado como estorno total: a Pagsmile usa `REFUNDED` nos dois casos.
- **Reconciliação dentro da API.** Com várias instâncias, cada uma faz a sua rodada. É seguro, mas repete trabalho; em escala, viraria um job separado.
- **Fuso do `timestamp`.** A documentação da Pagsmile não informa o fuso esperado no campo `timestamp`; envio em UTC.
- **Segredo do webhook.** A documentação chama a chave do HMAC de "SecretKey" do painel. Por padrão uso a `PAGSMILE_SECURITY_KEY`; se no painel for outra, basta definir `PAGSMILE_WEBHOOK_SECRET`.

## Uso de IA

Usei IA neste projeto e descrevo aqui como.

**Ferramenta:** Claude (Anthropic), em uma sessão com acesso a terminal.

**Em quais etapas:**

- Leitura da documentação das gateways e levantamento dos endpoints de Payin, consulta e notificação.
- Proposta da arquitetura, do modelo de dados e da máquina de estados.
- Migração da API de Fastify para Express, para alinhar com a stack da vaga, e inclusão do painel administrativo com autenticação.
- Geração da primeira versão do código do backend, do frontend, dos testes, dos Dockerfiles e deste README.
- Revisão final: correção dos testes no Windows e do limite de requisições burlável, reconciliação automática, recusa de `Idempotency-Key` reutilizada, rastreio por `X-Request-Id`, testes de tela e registro das decisões de arquitetura.

**Trechos gerados com ajuda de IA:** a versão inicial de praticamente todo o repositório, incluindo `backend/src`, `backend/test`, `frontend/src` e a configuração de Docker. Os commits iniciais do histórico correspondem a essa etapa.

**Como o código foi verificado durante a geração:**

- Suíte automatizada (101 testes no backend, 25 no frontend) e verificação de tipos, rodando a cada etapa.
- Aplicação executada com Docker Compose sobre um PostgreSQL 16 real, com o fluxo completo exercitado por HTTP.
- Fluxo de compra exercitado em navegador com a API de staging da Juntos Se Faz e token real: cobrança, recusa, expiração, nova tentativa, consulta e aprovação.
- Fluxo completo exercitado em navegador (computador e 375 px) com a gateway simulada: vitrine, carrinho, validação do checkout, PIX pendente, recusa, expiração, aprovação, cancelamento, histórico e painel administrativo.
- Teste de ponta a ponta feito pela IA no papel de quem avalia, em 1280 px e em 375 px, com a API de staging da Juntos Se Faz e dados fictícios: CPF inválido, compra recusada e depois aprovada com um novo PIX, e pedido cancelado. Desse teste saíram três ajustes de tela: o aviso de demonstração passou para antes do QR code, os botões de simulação cabem em uma linha no celular e a barra de rolagem das categorias foi escondida.

**Minha participação:** defini o objetivo e a prioridade do projeto (arquitetura como foco), ativei a conta de staging da Juntos Se Faz e configurei o token. As verificações listadas acima foram executadas pela IA, não por mim.

## Links

- Repositório: https://github.com/rodrigobarros2/emporio-cajui
- Deploy: configuração pronta para AWS (EC2, RDS e CloudWatch) em [`deploy/aws`](deploy/aws/README.md), ainda não publicada. A aplicação roda localmente com Docker Compose, como descrito em [Como rodar](#como-rodar)
