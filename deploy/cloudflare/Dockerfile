FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

COPY container/package.json container/package-lock.json ./
RUN npm ci --omit=dev

COPY container/server ./server
COPY container/shared ./shared
COPY container/src ./src
COPY container/public ./public
COPY container/fonts /usr/local/share/fonts/pod-storefront
RUN cp /usr/local/share/fonts/pod-storefront/99-pod-storefront.conf /etc/fonts/conf.d/99-pod-storefront.conf \
  && fc-cache -f

USER node
EXPOSE 8080
CMD ["node", "server/cloud-storefront.mjs"]
