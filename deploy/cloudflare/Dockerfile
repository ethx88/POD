FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

COPY container/package.json container/package-lock.json ./
RUN npm ci --omit=dev

COPY container/server ./server
COPY container/shared ./shared
COPY container/public ./public

USER node
EXPOSE 8080
CMD ["node", "server/cloud-storefront.mjs"]
