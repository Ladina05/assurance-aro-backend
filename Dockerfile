FROM node:24-bookworm-slim AS dependencies

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma ./prisma
RUN DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build?schema=public" npx prisma generate

COPY src ./src
RUN chown -R node:node /app

FROM dependencies AS migrate
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

FROM dependencies AS production
RUN npm prune --omit=dev && chown -R node:node /app

ENV NODE_ENV=production
USER node

EXPOSE 4100
CMD ["node", "src/index.js"]
