# Publicação gratuita: Render e Neon

```
Navegador ──HTTPS──► Render (plano free, 1 contêiner)       Neon (plano free)
                     Express ─┬─ /            → loja        PostgreSQL
                              └─ /api, /docs  → API ──TLS──► ▲
                                    │
                                    └─ PIX ───► Juntos Se Faz (staging)
```

| Arquivo | O que faz |
| --- | --- |
| [`render.yaml`](../../render.yaml) | Descreve o serviço no Render: plano, região, variáveis e quais delas são segredo. |
| [`Dockerfile`](../../Dockerfile) (raiz) | Junta loja e API em um contêiner só, porque dois serviços gastariam o dobro das horas grátis. |

## Custo

Zero, sem cartão cadastrado. Os limites, consultados em dezembro de 2026:

| Limite | O que acontece |
| --- | --- |
| [Render](https://render.com/docs/free): dorme depois de 15 minutos sem visitas | O primeiro acesso seguinte leva cerca de um minuto. |
| [Neon](https://neon.com/pricing): 100 horas de computação por mês | O banco suspende sozinho quando fica ocioso. Por isso a checagem de saúde do Render usa `/health/live`, que não consulta o banco, e a reconciliação roda a cada 10 minutos. |

O PostgreSQL gratuito do próprio Render expira em 30 dias, e por isso o banco fica no Neon.

## Publicar

1. No [Neon](https://console.neon.tech), crie um projeto na região **AWS US East 2 (Ohio)**. Em **Connect**, desligue **Connection pooling** e copie a connection string.
2. No [Render](https://dashboard.render.com), abra **New > Blueprint** e escolha este repositório.
3. O Render pede dois valores: `DATABASE_URL` (a connection string do Neon) e `JUNTOSEFAZ_TOKEN` (token de staging). O segredo do JWT e a senha do painel são gerados por ele.
4. Confirme. As migrations, o catálogo e o administrador são criados quando o contêiner sobe.

A senha do painel fica em **Environment > `ADMIN_PASSWORD`**. Se o Render der um endereço diferente de `emporio-cajui.onrender.com`, ajuste `FRONTEND_URL` e `PUBLIC_API_URL`.

## Operar

- **Atualizar:** cada commit na branch publicada entra no ar depois que a CI passa.
- **Logs:** aba **Logs** do serviço.
- **Encerrar:** apague o Blueprint e o serviço no Render, e o projeto no Neon.
