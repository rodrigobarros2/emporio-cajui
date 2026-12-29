# Empório Cajuí

Loja virtual de produtos regionais do Piauí com checkout por **PIX**, feita como desafio técnico para a vaga de Desenvolvedor Fullstack Pleno.

A pessoa escolhe produtos, informa seus dados, recebe um código PIX com prazo de validade e acompanha o pagamento em tempo real. O projeto tem frontend e backend próprios e está integrado à gateway da **Juntos Se Faz**, em ambiente de testes (staging).

> Loja de demonstração: nenhum produto é enviado e os pagamentos rodam em ambiente de teste.

**Loja no ar:** https://emporio-cajui.onrender.com (hospedagem gratuita: depois de 15 minutos sem visitas, o primeiro acesso leva cerca de um minuto)

**Para rodar na sua máquina em um comando, sem credenciais** (gateway simulada, [entenda por quê](#modo-sem-credenciais-mock)):

```bash
git clone https://github.com/rodrigobarros2/emporio-cajui.git && cd emporio-cajui
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build
```

Loja em http://localhost:5173, painel em http://localhost:5173/admin (`admin@emporiocajui.test`, senha `demonstracao`) e API documentada em http://localhost:3333/docs.

**Por onde começar a ler o código:** [`payments.service.ts`](backend/src/modules/payments/payments.service.ts) (regras de pagamento), [`payment-ledger.ts`](backend/src/modules/payments/payment-ledger.ts) (mudança de status), [`state-machine.ts`](backend/src/modules/payments/state-machine.ts) (transições) e [`docs/decisoes.md`](docs/decisoes.md) (por que é assim e o que se perde com cada escolha).

## Sumário

[Tecnologias](#tecnologias) · [Arquitetura](#arquitetura) · [Como rodar](#como-rodar) · [Variáveis de ambiente](#variáveis-de-ambiente) · [Gateway e pagamento](#gateway-e-fluxo-de-pagamento) · [API](#documentação-da-api) · [Testes](#testes) · [Segurança](#segurança) · [Limitações](#decisões-e-limitações-conhecidas) · [Uso de IA](#uso-de-ia)

## Tecnologias

| Camada | Escolha | Por quê |
| --- | --- | --- |
| Linguagem | TypeScript (Node.js 22) | Um só idioma e tipos nas duas pontas. |
| API | Express 5 + Zod | Cada rota é declarada uma vez; dela saem a validação, os tipos e o OpenAPI, que não fica defasado. |
| Banco | PostgreSQL 16 + Drizzle ORM | Transações, travas de linha e índice único parcial sustentam a consistência dos pagamentos. |
| Frontend | React 19 + Vite + Tailwind CSS 4 | TanStack Query cuida de cache e atualização do pagamento; React Hook Form valida o checkout. |
| Autenticação | JWT + scrypt | Token de 2 horas para o painel; senha guardada só como hash. |
| Testes | Vitest + PGlite + Testing Library | A API inteira roda nos testes sobre um Postgres em memória, sem Docker. |
| Infra | Docker Compose + GitHub Actions + Render e Neon (antes, AWS) | Um comando sobe tudo; a CI roda tipos, testes e build. |

## Arquitetura

Monolito modular com frontend separado. O que foi escolhido, o que se perde e quando mudar está em [`docs/decisoes.md`](docs/decisoes.md).

```
React (frontend/)  ──HTTP──►  API Express (backend/)  ──►  PostgreSQL
                                      │
                                      └──►  PaymentGateway: Juntos Se Faz | Pagsmile | mock

backend/src/
├── http/        rotas e esquemas: validam, chamam um serviço e respondem
├── modules/     regras: products, orders, payments, auth, admin
│   └── payments/
│       ├── payments.service.ts   cobrança, confirmação, cancelamento e reconciliação
│       ├── payment-ledger.ts     único lugar que muda o status de um pagamento
│       ├── state-machine.ts      transições permitidas
│       └── gateway/              uma interface, um arquivo por provedor
├── db/          schema, conexão e catálogo inicial (migrations em backend/drizzle)
└── shared/      erros, dinheiro, CPF, logs
```

- **Rotas** não têm regra de negócio. **Serviços** recebem banco, gateway e logger pelo construtor, e por isso são testados com um banco em memória e uma gateway falsa.
- **Cada gateway** traduz os próprios status para os nossos. Trocar de provedor não mexe na máquina de estados.
- **O frontend** nunca fala com a gateway nem conhece credenciais.

**Dados:** `products`, `orders`, `order_items` (guarda nome e preço do momento da compra), `payments` (uma linha por tentativa), `payment_events` (histórico de tudo que tentou mudar um pagamento) e `users` (administradores). Valores são inteiros em centavos.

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

O comando do início do README já sobe tudo com a gateway simulada. Para usar a **Juntos Se Faz**, é preciso um token de staging deles.

### Com Docker

```bash
cp backend/.env.example backend/.env    # preencha JWT_SECRET, ADMIN_PASSWORD e JUNTOSEFAZ_TOKEN
docker compose up --build
```

Os endereços são os mesmos da demonstração. Migrations e catálogo são aplicados quando a API sobe.

### Sem Docker (Node.js 20+)

```bash
docker compose up -d db                 # ou um PostgreSQL seu, ajustando a DATABASE_URL

cd backend
cp .env.example .env                    # preencha JWT_SECRET, ADMIN_PASSWORD e JUNTOSEFAZ_TOKEN
npm install
npm run db:setup                        # migrations, catálogo e administrador
npm run dev                             # http://localhost:3333

cd frontend                             # em outro terminal, a partir da raiz
cp .env.example .env
npm install
npm run dev                             # http://localhost:5173
```

**Banco:** `npm run db:migrate` aplica as migrations, `npm run db:seed` insere o catálogo e o administrador (pode repetir) e `npm run db:generate` cria uma migration a partir do schema.

## Variáveis de ambiente

Os arquivos `.env` não vão para o Git. [`backend/.env.example`](backend/.env.example) e [`frontend/.env.example`](frontend/.env.example) listam tudo, sem segredos. Se faltar algo, a API não sobe e diz o que falta.

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `DATABASE_URL` | sim | | Conexão com o PostgreSQL. |
| `JWT_SECRET` | sim | | Segredo que assina os tokens do painel (32+ caracteres). |
| `ADMIN_EMAIL` | não | | E-mail do administrador criado pelo seed. |
| `ADMIN_PASSWORD` | não | | Senha do administrador (10+ caracteres). |
| `PAYMENT_PROVIDER` | não | `juntosefaz` | `juntosefaz` (staging), `pagsmile` (sandbox) ou `mock`. |
| `JUNTOSEFAZ_TOKEN` | com `juntosefaz` | | Token de staging da Juntos Se Faz. |

No frontend há só `VITE_API_URL` (padrão `http://localhost:3333`), que não é segredo. No Docker ela fica vazia, porque loja e API respondem no mesmo endereço.

<details>
<summary>Variáveis opcionais da API</summary>

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `PORT` | não | `3333` | Porta da API. |
| `FRONTEND_URL` | não | `http://localhost:5173` | Origem liberada no CORS (várias, separadas por vírgula). |
| `PUBLIC_API_URL` | não | `http://localhost:3333` | URL pública da API. Base da `notify_url` enviada à gateway. |
| `STOREFRONT_DIR` | não | | Pasta da loja compilada. Com ela, a API também serve a loja, e um contêiner basta. |
| `TRUST_PROXY_HOPS` | não | `0` | Quantos proxies confiáveis ficam na frente da API. Com `0`, `X-Forwarded-For` é ignorado, para ninguém forjar o IP e escapar do limite de requisições. |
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

</details>

## Gateway e fluxo de pagamento

A loja usa a **Juntos Se Faz, em ambiente de testes (staging)**, com **PIX**: a pessoa não sai do site e nenhum dado de cartão passa pela aplicação.

1. **Pedido.** O navegador envia só ids e quantidades. O preço vem do banco.
2. **Cobrança.** A API grava o pagamento e só então chama a gateway. A tela mostra QR code, "copia e cola" e o prazo de 30 minutos.
3. **Confirmação.** A tela relê o pedido a cada 3 segundos. O pedido só é pago com base na resposta da gateway, nunca do navegador.
4. **Falha ou expiração.** A pessoa gera um novo PIX no mesmo pedido.
5. **Cancelamento.** A cobrança é encerrada também na gateway. Se o pagamento chegar ao mesmo tempo, vale o pagamento.

As garantias por trás disso: conferência de valor, estados finais que não voltam atrás, eventos com chave única, pedido e pagamento travados na mesma transação e, no banco, no máximo uma cobrança em aberto por pedido. O diagrama, os casos de corrida e a reconciliação estão em [`docs/pagamentos.md`](docs/pagamentos.md).

### O que é real e o que é simulado

Segundo a [documentação](https://www.juntosefaz.com.br/gateway/docs), o staging não guarda estado: a consulta devolve sempre `pending`, o PIX não pode ser pago e não há webhook descrito.

| Etapa | Endpoint | O que acontece |
| --- | --- | --- |
| Criar, consultar e cancelar | `POST /payments`, `GET /payments/:id`, `POST /payments/:id/cancel` | Chamadas reais. O código PIX exibido vem da gateway. |
| Pagar | `POST /payments/:id/approve`, `/decline` ou `/expire` | **Simulação.** O painel "Modo demonstração" pede o resultado, o backend chama a gateway e aplica o que ela responder. |

Como a documentação pede só dados fictícios, nome, CPF, e-mail e telefone **não** são enviados a ela.

### Modo sem credenciais (mock)

`gateway/mock.ts` é uma gateway falsa em memória (`PAYMENT_PROVIDER=mock`). Ela foi necessária para que os testes não dependam de rede e para que qualquer pessoa rode o projeto sem conta em gateway. Banco, regras e telas são os mesmos. Em produção a API se recusa a subir com ela.

### Pagsmile

É uma segunda integração, com webhook assinado, que **nunca rodou contra o serviço real**, por falta de credenciais. É testada só com respostas simuladas. Detalhes em [`docs/pagamentos.md`](docs/pagamentos.md#pagsmile-segunda-integração-não-testada-com-credenciais).

## Documentação da API

**Swagger:** http://localhost:3333/docs, com o projeto rodando (JSON em `/docs/json`). É gerado dos mesmos esquemas que validam as requisições. Mais exemplos e a tabela de erros estão em [`docs/api.md`](docs/api.md).

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/health` | Verifica API e banco. `/health/live` verifica só a API. |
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

## Testes

```bash
cd backend && npm test
cd frontend && npm test
```

Não é preciso banco nem credenciais. Os testes cobrem pagamentos (repetição, atraso, valor divergente, corrida entre cancelar e pagar, gateway fora do ar), os clientes das gateways, a API, o painel e as telas. `npm run typecheck` e `npm run build` completam a verificação; a CI roda tudo em Linux, e o backend também em Windows.

## Segurança

- Credenciais da gateway só no backend, em variáveis de ambiente. Nada sensível no frontend nem no repositório.
- Entrada validada com Zod em todas as rotas; consultas parametrizadas pelo ORM.
- Painel com JWT de 2 horas, algoritmo fixo em HS256 e papel conferido a cada requisição. Senhas com scrypt e salt. O login responde igual para e-mail inexistente e senha errada, com limite de 10 tentativas por minuto.
- CORS restrito à loja, cabeçalhos de segurança na loja (com CSP) e na API (Helmet) e limite de requisições: 120/min no geral, 20/min para criar, pagar ou cancelar pedidos e 30/min para consultar ou simular na gateway.
- CPF mascarado nas respostas. Logs sem headers nem corpo. O histórico de eventos guarda só campos operacionais.
- Erros 500 nunca devolvem stack trace nem SQL. O container da API roda sem privilégios.

## Decisões e limitações conhecidas

O porquê das escolhas de arquitetura está em [`docs/decisoes.md`](docs/decisoes.md). O que ficou de fora ou exige cuidado:

- **Simulação pública no staging.** Quem tem o link do pedido pode simular o resultado do pagamento. É aceitável porque o ambiente não movimenta dinheiro; com uma gateway real, essa rota não existe.
- **Cliente sem conta.** Quem compra acessa o pedido pelo UUID, que não é adivinhável. Em produção eu adicionaria conta ou um token por pedido.
- **Pagamento depois do encerramento.** Se um PIX for pago mesmo após cancelado ou vencido, o pedido não reabre: fica marcado para revisão e o estorno é manual.
- **Painel somente leitura.** Mostra pedidos, tentativas e eventos, mas não executa ações, nem estorno.
- **Token do painel no `sessionStorage`.** Expira em 2 horas e não pode ser revogado antes. Um cookie `HttpOnly` protegeria melhor contra XSS, ao custo de tratar CSRF.
- **Limite de requisições em memória.** Com várias instâncias, cada uma conta o seu.
- **Somente PIX e sem controle de estoque.**
- **Pagsmile:** estorno parcial é tratado como total, e o fuso do campo `timestamp` (envio em UTC) não é informado na documentação deles.

## Uso de IA

**Ferramenta:** Claude (Anthropic), em sessões com acesso ao terminal e ao navegador.

**Etapas e finalidade:** leitura da documentação das gateways, proposta da arquitetura e do modelo de dados, geração do código, dos testes, da infraestrutura e deste README, e revisão.

**Trechos feitos com IA:** praticamente todo o repositório, incluindo `backend`, `frontend`, Docker e `deploy`. As imagens dos produtos são ilustrações originais em SVG, também desenhadas com IA; não são fotos nem material de terceiros.

**Como o código foi revisado, validado e testado:**

- Testes automatizados e verificação de tipos a cada etapa, localmente e na CI.
- Compra, recusa, expiração, nova tentativa, aprovação e cancelamento exercitados no navegador, em computador e celular, com a API de staging da Juntos Se Faz e dados fictícios.
- Avaliação crítica por outra sessão de IA, no papel de quem corrige o teste. Ela achou falhas que os testes não pegavam: um aviso de estorno assinado podia aprovar um pedido com valor errado, o PIX não vencia, cancelar o pedido não cancelava a cobrança na gateway e o painel vazava para o lado no celular. Todas foram corrigidas, e as de pagamento ganharam testes.

**Minha participação:** defini o objetivo e a prioridade do projeto (arquitetura como foco), ativei a conta de staging da Juntos Se Faz e configurei o token. As verificações listadas acima foram executadas pela IA, não por mim.

## Links

- Repositório: https://github.com/rodrigobarros2/emporio-cajui
- Loja no ar: https://emporio-cajui.onrender.com, com a [documentação da API](https://emporio-cajui.onrender.com/docs/). Usa o ambiente de testes da Juntos Se Faz, então nenhum PIX é cobrado de verdade
- Deploy atual, gratuito: Render e Neon, em [`deploy/render`](deploy/render/README.md)
- Deploy anterior: AWS (EC2, RDS e CloudWatch), criado pelo CloudFormation em [`deploy/aws`](deploy/aws/README.md). A loja foi publicada e testada na AWS em dezembro de 2026 e depois desligada, para não gerar custo. O mesmo arquivo recria tudo
