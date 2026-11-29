FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN install -d -o node -g node -m 0700 /var/lib/weixin-memos && \
    install -o node -g node -m 0600 /dev/null /var/lib/weixin-memos/.keep
COPY start.mjs bridge.mjs setup.mjs memos.mjs weixin.mjs weixin-api.mjs ./
USER node
CMD ["node", "start.mjs"]
