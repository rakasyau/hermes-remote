FROM node:24-alpine

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir -p /var/lib/hermes-relay && chown node:node /var/lib/hermes-relay
COPY src/ ./src/

USER node
EXPOSE 8787
CMD ["node", "src/node-server.mjs"]
