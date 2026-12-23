# Dolfinhos como servidor separado. Construa da raiz do repositório:
#   docker build -f packages/standalone/Dockerfile -t dolfinhos .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm turbo run build --filter=@dolfinhos/standalone... \
 && rm -rf node_modules packages/*/node_modules packages/adapters/*/node_modules examples/*/node_modules tests/*/node_modules \
 && pnpm install --prod --frozen-lockfile --filter "@dolfinhos/standalone..."

FROM node:22-alpine
ENV NODE_ENV=production PORT=4000
COPY --from=build --chown=node:node /repo /repo
WORKDIR /repo/packages/standalone
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "dist/bin.js"]
