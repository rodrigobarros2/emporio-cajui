# Publicação na AWS

```
Navegador ──HTTPS──► EC2 (t3.small)                         RDS PostgreSQL 16
                     Caddy ─┬─ /            → web (nginx)    (sem acesso público)
                            └─ /api, /docs  → api (Express) ──TLS──► ▲
                                               │
                                               ├─ logs ──► CloudWatch
                                               └─ PIX ───► Juntos Se Faz (staging)
Secrets Manager: senha do banco, senha do painel e token da gateway
```

| Arquivo | O que faz |
| --- | --- |
| [`stack.yml`](stack.yml) | Cria tudo na AWS (CloudFormation): rede, servidor, banco, segredos, permissões e logs. |
| [`setup.sh`](setup.sh) | Roda uma vez no servidor: instala o Docker, busca os segredos, faz o build e sobe a loja. |
| [`docker-compose.yml`](docker-compose.yml) | API, frontend e proxy. O banco fica fora, no RDS. |
| [`Caddyfile`](Caddyfile) | HTTPS automático e divisão entre loja e API no mesmo endereço. |

## Custo estimado

Regiões `us-east-1` e `us-east-2`, preços de tabela de dezembro de 2026, 730 horas por mês, sem impostos nem créditos.

| Item | US$/mês |
| --- | --- |
| EC2 t3.small | 15,18 |
| RDS db.t4g.micro | 11,68 |
| Disco do banco (20 GB) | 2,30 |
| IPv4 público | 3,65 |
| Disco do servidor (16 GB) | 1,28 |
| Secrets Manager (3 segredos) | 1,20 |
| **Total** | **≈ 35** |

A cobrança é por hora de uso, cerca de US$ 1,16 por dia, e para quando a stack é apagada. Quem nunca teve conta na AWS recebe US$ 100 em créditos no [plano gratuito](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier.html), perto de 3 meses. No plano pago, vale definir um limite de gastos no faturamento.

## Publicar

1. Entre no [console da AWS](https://console.aws.amazon.com/) e confira no canto superior direito se está na conta certa. Use a região **N. Virginia (us-east-1)**; contas do modelo novo, com projetos, já vêm com a região definida (para o Brasil, **Ohio, us-east-2**), que também serve.
2. Baixe o [`stack.yml`](https://raw.githubusercontent.com/rodrigobarros2/emporio-cajui/main/deploy/aws/stack.yml) (botão direito, "Salvar link como").
3. Na busca do console, abra **CloudFormation** e clique em **Create stack**. Escolha **Upload a template file** e envie o arquivo.
4. Em **Stack name**, use `emporio-cajui`. Em **GatewayToken**, cole o valor de `JUNTOSEFAZ_TOKEN` do seu `backend/.env`. O campo não mostra o que foi digitado.
5. Avance, marque **I acknowledge that AWS CloudFormation might create IAM resources** e confirme.
6. Espere `CREATE_COMPLETE`. A stack só chega nesse estado depois que a loja responde em HTTPS. O banco e o build são as partes demoradas.
7. Na aba **Outputs** estão o endereço da loja e o link da senha do painel (**Retrieve secret value**).

Se a criação falhar, a aba **Events** mostra o motivo na primeira linha vermelha.

## Operar

- **Terminal do servidor:** EC2 > Instances > `emporio-cajui` > Connect > Session Manager. Não há porta SSH aberta.
- **Atualizar para a versão da `main`:** no terminal do servidor. As migrações do banco rodam sozinhas quando a API sobe, e os pedidos são mantidos.
  ```bash
  cd /opt/emporio-cajui && sudo git fetch origin main && sudo git checkout -B main origin/main
  cd deploy/aws && sudo docker compose up -d --build
  ```
- **Logs da API:** CloudWatch > Log groups (nome na aba **Outputs**).
- **Encerrar e parar o custo:** CloudFormation > `emporio-cajui` > **Delete**. Isso apaga servidor, banco (sem cópia final, os pedidos se perdem), disco, endereço público, segredos e logs. Confira depois:
  - CloudFormation: a stack some da lista ou aparece como `DELETE_COMPLETE`.
  - EC2 (Instances e Elastic IPs) e RDS (Databases e Snapshots): nada com o nome `emporio-cajui`.
  - Faturamento: o valor do mês para de subir depois de um dia.
