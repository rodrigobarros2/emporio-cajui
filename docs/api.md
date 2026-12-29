# Exemplos e erros da API

A referência completa é o Swagger, em `/docs` ([no ar](https://emporio-cajui.77-113-100-219.sslip.io/docs/) ou em http://localhost:3333/docs). A lista de rotas está no [README](../README.md#documentação-da-api).

## Exemplos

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

## Erros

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
