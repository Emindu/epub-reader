# Build web/dist with npm run build before deploying from web/.
FROM node:24-alpine
WORKDIR /app
COPY server/ server/
COPY dist/ dist/
USER node
ENV PORT=8080
CMD ["node","server/server.mjs"]
