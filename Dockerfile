FROM node:22-alpine

ENV NODE_ENV=production \
    DUSTJACKET_DATA_DIR=/data \
    DUSTJACKET_PORT=8790 \
    DUSTJACKET_HOST=0.0.0.0

WORKDIR /app

RUN mkdir -p /data && chown -R node:node /data /app

COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node examples ./examples

USER node

EXPOSE 8790
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.DUSTJACKET_PORT || 8790) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

STOPSIGNAL SIGTERM
CMD ["node", "src/cli.mjs", "serve"]
