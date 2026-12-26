# Build web/dist with npm run build before deploying from web/.
FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node server/ server/
COPY --chown=node:node dist/ dist/
USER node
RUN test -r dist/index.html.br && test -r server/server.mjs
ENV PORT=8080
CMD ["node","server/server.mjs"]
