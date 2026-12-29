# Demonstração gratuita no Render

```
Navegador ──HTTPS──► 1 contêiner (plano free)               PostgreSQL 16 (plano free)
                     Express ─┬─ /            → loja        (sem acesso pela internet)
                              └─ /api, /docs  → API ───────► ▲
                                    └─ gateway simulada (mock), em memória
```

> **O pagamento aqui é simulado** e não chama nenhuma gateway. A integração com a Juntos Se Faz (staging) está no código e é o padrão ao [rodar com um token](../../README.md#como-rodar).

| Arquivo | O que faz |
| --- | --- |
| [`render.yaml`](../../render.yaml) | Cria o banco e o serviço, liga um ao outro e gera as senhas. |
| [`Dockerfile`](../../Dockerfile) (raiz) | Junta loja e API em um contêiner só, porque dois serviços gastariam o dobro das horas grátis. |

## Custo e limites

Zero. Limites do [plano gratuito](https://render.com/docs/free), consultados em dezembro de 2026:

- O serviço dorme depois de 15 minutos sem visitas, e o acesso seguinte leva cerca de um minuto.
- **O banco expira 30 dias depois de criado.** Para manter a loja por mais tempo, troque `DATABASE_URL` por um PostgreSQL de outro provedor, como o Neon.
- Quando a API dorme, as cobranças simuladas em aberto se perdem e aparecem como expiradas. A pessoa gera um novo PIX no mesmo pedido. Pedidos já pagos ficam no banco.

## Publicar

1. No [Render](https://dashboard.render.com), abra **New > Blueprint** e escolha este repositório.
2. Clique em **Deploy Blueprint**. Não há valor para preencher: migrations, catálogo e administrador são criados quando o contêiner sobe.

A senha do painel fica no serviço, em **Environment > `ADMIN_PASSWORD`**. Se o endereço não for `emporio-cajui.onrender.com`, ajuste `FRONTEND_URL` e `PUBLIC_API_URL`.

**Para usar a Juntos Se Faz (staging):** em **Environment**, crie `JUNTOSEFAZ_TOKEN` e mude `PAYMENT_PROVIDER` para `juntosefaz` e `NODE_ENV` para `production`. Faça a mesma mudança no `render.yaml`, ou a próxima sincronização volta ao modo simulado.

## Operar

- **Atualizar:** cada commit na branch publicada entra no ar depois que a CI passa.
- **Logs:** aba **Logs** do serviço.
- **Encerrar:** apague o Blueprint, o serviço e o banco no Render.
