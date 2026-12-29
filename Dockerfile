# Loja e API em um contêiner só, para hospedagens que cobram por serviço (ver render.yaml).
# No Docker Compose, cada parte usa o próprio Dockerfile.

FROM node:22-alpine AS web
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend ./
# Vazio de propósito: loja e API ficam no mesmo endereço.
ENV VITE_API_URL=""
RUN npm run build

FROM node:22-alpine AS api
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production STOREFRONT_DIR=/app/web
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=api /app/dist ./dist
COPY backend/drizzle ./drizzle
COPY --from=web /app/dist ./web
USER node
EXPOSE 3333
# exec: o Node recebe o SIGTERM da hospedagem e encerra limpo.
CMD ["sh", "-c", "node dist/db/migrate.js && node dist/db/seed.js && exec node dist/server.js"]
