# Empório Cajuí

Loja virtual de produtos regionais do Piauí com checkout por **PIX**, feita como desafio técnico para a vaga de Desenvolvedor Fullstack Pleno.

A pessoa escolhe produtos, informa seus dados, recebe um código PIX com prazo de validade e acompanha o pagamento em tempo real. O projeto tem frontend e backend próprios e está integrado à gateway da **Juntos Se Faz**, em ambiente de testes (staging).

> Loja de demonstração: nenhum produto é enviado e os pagamentos rodam em ambiente de teste.

**Loja no ar, na AWS:** https://emporio-cajui.77-113-100-219.sslip.io

**Para rodar na sua máquina em um comando, sem credenciais** (gateway simulada, [entenda por quê](#modo-sem-credenciais-mock)):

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
│   │   │       └── gateway/           interface + Juntos Se Faz + Pagsmile + mock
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
- **Gateway** é uma interface (`PaymentGateway`). Cada provedor fica em um arquivo (`gateway/juntosefaz.ts`, `gateway/pagsmile.ts`); cada gateway traduz os próprios status para os nossos, e trocar de provedor não mexe na máquina de estados. O formato do webhook ainda é o da Pagsmile.
- **Frontend** nunca fala com a gateway nem conhece credenciais. Ele só conversa com a nossa API.

### Modelo de dados

- `products`: catálogo. Preço em centavos (inteiro).
- `orders` e `order_items`: o item guarda nome e preço **no momento da compra**, então o pedido não muda se o catálogo mudar.
- `payments`: cada tentativa de pagamento de um pedido, com o prazo de validade do PIX (`expires_at`). Um índice único parcial garante **no máximo uma cobrança em aberto por pedido**.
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
| `JUNTOSEFAZ_TOKEN` | com `juntosefaz` | | Token de staging da Juntos Se Faz. |
| `JUNTOSEFAZ_BASE_URL` | não | `https://www.juntosefaz.com.br/gateway/api/v1` | Endereço da API de staging. |
| `PIX_EXPIRATION_MINUTES` | não | `30` | Validade de cada PIX, de 1 a 1440 minutos. |
| `PAGSMILE_BASE_URL` | não | `https://gateway-test.pagsmile.com` | Endereço do sandbox. |
| `PAGSMILE_APP_ID` | com `pagsmile` | | App ID do sandbox. |
| `PAGSMILE_SECURITY_KEY` | com `pagsmile` | | Chave de segurança do sandbox. |
| `PAGSMILE_WEBHOOK_SECRET` | não | usa a `SECURITY_KEY` | Segredo do HMAC dos webhooks. |
| `PAGSMILE_INTEGRATION` | não | `pix` | `pix` (API direta, QR na tela da loja) ou `checkout` (página de pagamento da Pagsmile). |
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

A loja usa a **Juntos Se Faz, em ambiente de testes (staging)**, com **PIX**. O PIX foi escolhido porque a pessoa não sai do site e nenhum dado de cartão passa pela aplicação.

### Passo a passo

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

### O que é real e o que é simulado

A [documentação do staging](https://www.juntosefaz.com.br/gateway/docs) informa que as operações são simuladas e sem persistência: consultar um pagamento devolve sempre `pending`, o código PIX não pode ser pago e a entrega de webhooks não é descrita.

| Etapa | Endpoint | O que acontece |
| --- | --- | --- |
| Criar cobrança | `POST /payments` | Chamada real. O id e o `pix_code` exibidos vêm da gateway. |
| Consultar | `GET /payments/:id` | Chamada real, mas sempre `pending`: a consulta nunca aprova nada. |
| Obter um resultado | `POST /payments/:id/approve`, `/decline` ou `/expire` | **Simulação.** O painel "Modo demonstração" pede o resultado, o **backend** chama a gateway e aplica o que ela responder. |

Esse é o único caminho que a API oferece para sair de `pending`. A resposta passa pelas mesmas travas de uma confirmação comum: id conferido, valor conferido quando informado, máquina de estados e histórico de eventos. Como a documentação pede só dados fictícios, nome, CPF, e-mail e telefone **não** são enviados a ela.

### Validade do PIX

Cada cobrança vale 30 minutos (`PIX_EXPIRATION_MINUTES`). Quem decide é o servidor, não o contador da tela:

- Vencido o prazo, a API consulta a gateway e só então marca `EXPIRED`. Quem pagou no último minuto é aprovado.
- Se a gateway não responder, a cobrança espera até 1 hora além do prazo antes de ser encerrada.
- Um pagamento que apareça depois da expiração não reabre o pedido: fica marcado para revisão no painel.

### Como evito aprovações indevidas

- **O frontend não aprova nada.** Nenhuma rota aceita um status vindo do cliente. Ele só muda com base na resposta da gateway ou em webhook assinado.
- **Conferência de valor.** Se o valor informado pela gateway for diferente do pedido, o evento é gravado como `rejected` e o pagamento fica marcado para revisão. Um aviso recusado não impede que o aviso correto seja aceito depois.
- **Máquina de estados.** Estados finais não voltam atrás. Um "expirado" atrasado não desfaz um pagamento aprovado.
- **Idempotência.** Cada evento tem uma chave única (`payment_events.dedupe_key`). `POST /api/orders` aceita `Idempotency-Key` e recusa a mesma chave com dados diferentes (`422`). `POST /api/orders/:id/payments` devolve a cobrança em aberto em vez de criar outra.
- **Concorrência.** Toda mudança de status ocorre em uma transação que trava pedido e pagamento (`SELECT ... FOR UPDATE`), sempre na mesma ordem. Um índice único parcial impede duas cobranças abertas para o mesmo pedido.

### Reconciliação

A cada minuto o servidor confere as cobranças em aberto na gateway, para o caso de alguém pagar e fechar a página. No staging da Juntos Se Faz a resposta é sempre `pending`, então hoje essa rotina só tem efeito visível ao expirar cobranças. Ela existe porque, com uma gateway real, um webhook pode se perder.

### Pagsmile: segunda integração, não testada com credenciais

A Pagsmile também está implementada (`PAYMENT_PROVIDER=pagsmile`), mas **nunca rodou contra o serviço real**: o acesso ao sandbox depende do contato comercial deles. O código segue a [documentação oficial](https://docs.pagsmile.com/) e é testado com respostas simuladas. Ela permanece porque exercita o que a Juntos Se Faz não oferece hoje, que é a confirmação por webhook, e mostra que trocar de gateway não mexe nas regras de pagamento.

- **Endpoints:** `/trade/pay` (PIX na tela da loja) ou `/trade/create` (página da Pagsmile), conforme `PAGSMILE_INTEGRATION`; `/trade/query` para consulta.
- **Webhook:** `POST /api/webhooks/pagsmile`, com HMAC-SHA256 calculado sobre o corpo bruto, comparado em tempo constante e com tolerância de horário. Antes de aprovar, confere valor, moeda, `app_id` e `trade_no`. Um aviso de estorno nunca aprova um pagamento.
- **Em desenvolvimento**, a Pagsmile precisa alcançar a API: exponha a porta 3333 com um túnel (`ngrok http 3333`) e coloque o endereço em `PUBLIC_API_URL`.

### Modo sem credenciais (mock)

`gateway/mock.ts` é uma gateway falsa em memória. Ela não substitui a integração e existe por dois motivos: os testes automatizados não devem depender de rede, e qualquer pessoa deve conseguir rodar o projeto sem conta em gateway (`PAYMENT_PROVIDER=mock`, usado pela demonstração). Pedidos, banco, máquina de estados e telas são os mesmos. A API se recusa a subir com ela em `NODE_ENV=production`.

### Como rastrear um pagamento

- **Pelo painel:** o detalhe do pedido mostra cada tentativa e cada evento, com origem, resultado e motivo.
- **Pelos logs (JSON):** toda linha traz o `requestId`, devolvido também no header `X-Request-Id`. Mudanças de status trazem `paymentId`, `orderId`, origem, estado anterior e novo: `docker compose logs api --no-log-prefix | grep <paymentId>`.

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
| `POST` | `/api/dev/payments/:id/simulate` | Pede um resultado à gateway de testes. Só existe com `juntosefaz` ou `mock`. |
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
  "provider": "juntosefaz",
  "method": "PIX",
  "status": "PENDING",
  "amountCents": 2980,
  "pixCode": "00020126…",
  "pixQrImage": null,
  "payUrl": null,
  "failureReason": null,
  "paidAt": null,
  "expiresAt": "2026-12-28T20:59:35.570Z",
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
cd backend && npm test
cd frontend && npm test
```

Não é preciso banco nem credenciais: os testes de integração sobem a API inteira sobre PGlite (Postgres em memória), com as migrations reais e a gateway falsa. Cada resposta também é conferida contra o esquema declarado da rota.

- **Pagamentos:** aprovação, recusa, estorno, repetição, atraso, valor divergente, assinatura inválida, validade do PIX, pagamento depois de cancelar ou expirar, gateway fora do ar e requisições simultâneas.
- **Clientes das gateways:** URL, autenticação, corpo enviado, ausência de dados pessoais (Juntos Se Faz), timeout e respostas inválidas.
- **API e painel:** preço calculado no servidor, idempotência, validação, paginação, login, tokens forjados ou expirados, limite de requisições e logs sem segredos.
- **Telas:** vitrine, carrinho, checkout, mudança de preço e cada estado do pedido.

Outros comandos: `npm run typecheck` e `npm run build`, nas duas pastas. A CI roda tudo em Linux, e o backend também em Windows.

## Segurança

- Credenciais da gateway só no backend, em variáveis de ambiente. Nada sensível no frontend nem no repositório.
- Entrada validada com Zod em todas as rotas; consultas parametrizadas pelo ORM.
- Painel com JWT de 2 horas, algoritmo fixo em HS256 e papel conferido a cada requisição. Senhas com scrypt e salt. O login responde igual para e-mail inexistente e senha errada, com limite de 10 tentativas por minuto.
- CORS restrito à loja, cabeçalhos com Helmet e limite de requisições: 120/min no geral e 20/min nas rotas de escrita.
- CPF mascarado nas respostas. Logs sem headers nem corpo. O histórico de eventos guarda só campos operacionais.
- Erros 500 nunca devolvem stack trace nem SQL. O container da API roda sem privilégios.

## Decisões e limitações conhecidas

O porquê das escolhas de arquitetura está em [`docs/decisoes.md`](docs/decisoes.md). O que ficou de fora ou exige cuidado:

- **Simulação pública no staging.** Quem tem o link do pedido pode simular o resultado do pagamento. É aceitável porque o ambiente não movimenta dinheiro; com uma gateway real, essa rota não existe.
- **Cliente sem conta.** Quem compra acessa o pedido pelo UUID, que não é adivinhável. Em produção eu adicionaria conta ou um token por pedido.
- **Cancelamento e expiração são locais.** A gateway não é avisada. Se o PIX for pago depois, o pagamento recebe o selo "Revisar" no painel e gera um log de erro, para estorno manual.
- **Painel somente leitura.** Mostra pedidos, tentativas e eventos, mas não executa ações, nem estorno.
- **Token do painel no `sessionStorage`.** Expira em 2 horas e não pode ser revogado antes. Um cookie `HttpOnly` protegeria melhor contra XSS, ao custo de tratar CSRF.
- **Limite de requisições em memória.** Com várias instâncias, cada uma conta o seu.
- **Somente PIX e sem controle de estoque.**
- **Pagsmile:** estorno parcial é tratado como total, e o fuso do campo `timestamp` (envio em UTC) não é informado na documentação deles.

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

- Suíte automatizada e verificação de tipos, rodando a cada etapa.
- Aplicação executada com Docker Compose sobre um PostgreSQL 16 real, com o fluxo completo exercitado por HTTP.
- Fluxo de compra exercitado em navegador com a API de staging da Juntos Se Faz e token real: cobrança, recusa, expiração, nova tentativa, consulta e aprovação.
- Fluxo completo exercitado em navegador (computador e 375 px) com a gateway simulada: vitrine, carrinho, validação do checkout, PIX pendente, recusa, expiração, aprovação, cancelamento, histórico e painel administrativo.
- Teste de ponta a ponta feito pela IA no papel de quem avalia, em 1280 px e em 375 px, com a API de staging da Juntos Se Faz e dados fictícios: CPF inválido, compra recusada e depois aprovada com um novo PIX, e pedido cancelado. Desse teste saíram três ajustes de tela: o aviso de demonstração passou para antes do QR code, os botões de simulação cabem em uma linha no celular e a barra de rolagem das categorias foi escondida.
- Avaliação crítica do repositório por outra sessão de IA, no papel de quem corrige o teste. Ela apontou falhas que os testes não pegavam: um aviso de estorno assinado podia aprovar um pedido com valor errado, o PIX não tinha validade e o painel vazava para o lado no celular. As correções de pagamento vieram com testes.

**Imagens dos produtos:** ilustrações originais em SVG (`frontend/public/produtos`), desenhadas com IA para este projeto. Não são fotos de produtos reais nem material de terceiros.

**Minha participação:** defini o objetivo e a prioridade do projeto (arquitetura como foco), ativei a conta de staging da Juntos Se Faz e configurei o token. As verificações listadas acima foram executadas pela IA, não por mim.

## Links

- Repositório: https://github.com/rodrigobarros2/emporio-cajui
- Loja no ar: **https://emporio-cajui.77-113-100-219.sslip.io**, com a [documentação da API](https://emporio-cajui.77-113-100-219.sslip.io/docs/). Usa o ambiente de testes da Juntos Se Faz, então nenhum PIX é cobrado de verdade. A senha do painel vai no e-mail de entrega
- Deploy: AWS (EC2, RDS e CloudWatch), criado pelo CloudFormation em [`deploy/aws`](deploy/aws/README.md)
