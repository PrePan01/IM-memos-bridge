FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY start.mjs bridge.mjs setup.mjs ./
USER node
CMD ["node", "start.mjs"]
