# Decisões de arquitetura

Registro curto das decisões que mais influenciam o código: o problema, o que foi escolhido, o que se perde e quando valeria mudar.

| # | Decisão |
| --- | --- |
| [1](#1-monolito-modular-sem-filas-nem-microsserviços) | Monolito modular, sem filas nem microsserviços |
| [2](#2-gateway-atrás-de-uma-interface) | Gateway atrás de uma interface |
| [3](#3-máquina-de-estados-com-um-único-ponto-de-mudança) | Máquina de estados com um único ponto de mudança |
| [4](#4-webhook-e-reconciliação-não-um-ou-outro) | Webhook **e** reconciliação |
| [5](#5-idempotência-em-três-lugares) | Idempotência em três lugares |
| [6](#6-regras-críticas-também-no-banco) | Regras críticas também no banco |
| [7](#7-rastreio-por-requisição-e-por-pagamento) | Rastreio por requisição e por pagamento |
| [8](#8-guardar-o-mínimo-de-dados-pessoais) | Guardar o mínimo de dados pessoais |
| [9](#9-publicação-uma-ec2-com-docker-compose-e-banco-no-rds) | Publicação: uma EC2 com Docker Compose e banco no RDS |

## 1. Monolito modular, sem filas nem microsserviços

**Problema.** Pedido e pagamento precisam mudar juntos: não pode existir pagamento aprovado com pedido em aberto.

**Escolha.** Uma API só, dividida em módulos (`products`, `orders`, `payments`, `auth`, `admin`), com um banco. A consistência vem de uma transação do PostgreSQL.

**O que se perde.** Os módulos escalam e são publicados juntos.

**Quando mudar.** Uma fila passa a valer a pena quando houver efeitos colaterais depois do pagamento (e-mail, nota fiscal, estoque). O caminho seria o padrão *outbox*: gravar o evento na mesma transação e publicá-lo depois.

## 2. Gateway atrás de uma interface

**Problema.** Regra de pagamento misturada com detalhes de um provedor é difícil de testar e de trocar.

**Escolha.** O serviço de pagamentos conhece só a interface `PaymentGateway` (`gateway/types.ts`): criar cobrança e consultar cobrança. Cada implementação cuida do próprio protocolo e **traduz os próprios status** para os nossos. A máquina de estados não sabe o que é um `RISK_CONTROLLING`. Há duas integrações, Juntos Se Faz (a que a loja usa) e Pagsmile, e a troca entre elas não muda a máquina de estados. Simular um resultado é uma capacidade opcional (`simulate?`): sem ela, a rota de simulação nem existe.

**O que se perde.** A interface cobre só o que a loja usa. O webhook ainda é específico da Pagsmile (`handleNotification`), porque formato e assinatura mudam muito entre provedores; com uma segunda gateway que envie webhooks, ele também viraria parte da interface.

**Quando mudar.** Ao aceitar cartão, que exige tokenização no navegador e provavelmente uma operação própria.

## 3. Máquina de estados com um único ponto de mudança

**Problema.** Webhook, consulta, cancelamento e nova tentativa podem tentar mudar o mesmo pagamento ao mesmo tempo e fora de ordem.

**Escolha.** As transições permitidas estão em uma tabela (`state-machine.ts`) e uma única função muda status (`changeStatusInTx`, em `payment-ledger.ts`). Ela registra o evento, trava pedido e pagamento, confere a transição e atualiza os dois na mesma transação. Estados finais não voltam atrás.

**Caso difícil.** O cliente cancela e paga o PIX quase ao mesmo tempo. A loja consulta e encerra a cobrança na gateway antes de cancelar o pedido; se o dinheiro já entrou, vale o pagamento. Se ele só aparecer depois, o pedido não é reaberto, porque a loja já o deu como encerrado, mas o dinheiro também não some: o pagamento recebe `needs_review`, aparece no painel e gera um log de erro.

**O que se perde.** Travar linhas serializa eventos do mesmo pedido. É o efeito desejado, e pedidos diferentes não se bloqueiam.

## 4. Webhook e reconciliação, não um ou outro

**Problema.** Webhook pode se perder (queda, deploy, `localhost`). Só consultar a gateway é lento e gera tráfego.

**Escolha.** O webhook é o caminho rápido. A reconciliação é a garantia: a tela do pedido consulta enquanto está aberta e, no servidor, `payments/reconciler.ts` confere as cobranças em aberto. A cada minuto na primeira hora, a cada 30 minutos depois, por até 3 dias. Cobranças canceladas ou expiradas na loja também são conferidas: o encerramento na gateway pode ter falhado, e então é pedido de novo, ou o PIX pode ter sido pago no mesmo instante.

**Validade do PIX.** O prazo fica gravado na cobrança (`expires_at`) e é a mesma reconciliação que a encerra, sempre depois de consultar a gateway. Expirar só pelo relógio seria mais simples, mas recusaria quem pagou no último minuto.

**O que se perde.** O agendador roda dentro da API. Com várias instâncias, cada uma faz a sua rodada; a reserva atômica (`last_synced_at`) evita consultas repetidas ao mesmo pagamento em poucos segundos e a deduplicação de eventos protege o resultado.

**Quando mudar.** Com volume maior, um job separado (cron ou worker) que percorra lotes.

## 5. Idempotência em três lugares

| Onde | Risco | Proteção |
| --- | --- | --- |
| Criar pedido | Clique duplo, rede instável | `Idempotency-Key` única no banco. Mesma chave com dados diferentes responde `422 IDEMPOTENCY_KEY_REUSED`, em vez de devolver um pedido que não é o que a pessoa montou |
| Iniciar pagamento | Duas cobranças para um pedido | Índice único parcial: no máximo uma cobrança em aberto por pedido |
| Receber evento | Webhook reentregue | `payment_events.dedupe_key` única |

**Detalhe sobre replay.** O HMAC da Pagsmile cobre o corpo, mas não o `t` do header. Um atacante com uma notificação capturada poderia trocar o `t`. Por isso a janela de tolerância é só a primeira barreira; o que impede efeito duplicado é a deduplicação.

## 6. Regras críticas também no banco

**Problema.** Validação só no código falha quando alguém escreve por outro caminho ou quando duas requisições passam juntas pela checagem.

**Escolha.** Unicidade, valores positivos e "uma cobrança em aberto por pedido" são restrições do PostgreSQL. O código trata a violação como caso esperado. Dinheiro é sempre inteiro em centavos.

**O que se perde.** Depende de recurso do PostgreSQL (índice parcial). Por isso os testes de integração usam PGlite, que é PostgreSQL de verdade em memória, e não SQLite.

## 7. Rastreio por requisição e por pagamento

**Problema.** "O cliente diz que pagou": é preciso reconstruir o que aconteceu.

**Escolha.** Dois registros que se completam:

- **Logs JSON.** Toda linha traz o `requestId`, devolvido também no header `X-Request-Id`. Mudanças de status trazem `paymentId`, `orderId`, origem, estado anterior e novo.
- **Tabela `payment_events`.** Guarda tudo que tentou mudar um pagamento, inclusive o que foi ignorado ou recusado e o motivo. Não depende da retenção dos logs e aparece no painel.

**O que se perde.** Não há métricas nem tracing distribuído. Com um serviço só, o ganho não pagaria a complexidade.

## 8. Guardar o mínimo de dados pessoais

**Problema.** As notificações de PIX trazem CPF, telefone e conta bancária de quem pagou.

**Escolha.** O histórico guarda só uma lista explícita de campos operacionais. O CPF do comprador sai mascarado em toda resposta da API.

**O que se perde.** Um campo novo e útil da gateway não é guardado até entrar na lista.

## 9. Publicação: uma EC2 com Docker Compose e banco no RDS

**Problema.** A loja precisa de um endereço público com HTTPS, sem perder pedidos quando o servidor é reiniciado ou trocado.

**Escolha.** Uma EC2 roda os mesmos contêineres do ambiente local, com o Caddy na frente cuidando do HTTPS. O PostgreSQL fica no RDS, fora do servidor, com backup diário e sem acesso pela internet. Tudo é criado por um arquivo do CloudFormation ([`deploy/aws`](../deploy/aws/README.md)); as senhas são geradas pela AWS e ficam no Secrets Manager. Loja e API usam o mesmo domínio, o que dispensa CORS em produção.

**O que se perde.** Um servidor só: durante uma atualização ou falha dele, a loja fica fora do ar. O domínio usa o `sslip.io`, um serviço gratuito de terceiros que resolve o IP escrito no próprio nome.

**Situação.** A loja foi publicada assim e testada em dezembro de 2026. Depois o ambiente foi apagado, para não gerar custo.

**Quando mudar.** Com tráfego real: domínio próprio, contêineres no ECS Fargate atrás de um load balancer e banco Multi-AZ. O limite de requisições, hoje na memória da API, iria para o Redis.

## 10. Demonstração gratuita: loja, API e banco no Render

**Problema.** A AWS custava cerca de US$ 35 por mês, demais para uma loja de demonstração.

**Escolha.** Loja e API no mesmo contêiner e um PostgreSQL, tudo no plano gratuito do Render e criado por um arquivo ([`deploy/render`](../deploy/render/README.md)). O Express passa a servir os arquivos da loja quando `STOREFRONT_DIR` está definida. O pagamento usa a gateway simulada, para que a publicação não dependa de nenhuma credencial.

**O que se perde.** A demonstração no ar não exercita a integração com a Juntos Se Faz, que só roda com um token. O serviço dorme sem visitas, e o primeiro acesso demora cerca de um minuto. O banco gratuito expira em 30 dias. As regras de cabeçalho existem em dois lugares, no nginx e no Express.

**Quando mudar.** Com clientes reais, a estrutura da AWS da decisão 9 e uma gateway de verdade: a API não aceita a simulada em produção.
