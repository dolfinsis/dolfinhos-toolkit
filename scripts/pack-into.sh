#!/usr/bin/env bash
# Gera os tarballs dos pacotes e instala num app que ainda não usa o npm público.
# Uso: scripts/pack-into.sh <pasta-do-backend> [pasta-do-frontend]
# Os tarballs ficam em <app>/vendor/dolfinhos/ e entram no package.json como file:.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND="${1:?informe a pasta do backend}"
FRONTEND="${2:-}"

cd "$ROOT" && pnpm build >/dev/null
mkdir -p "$BACKEND/vendor/dolfinhos"
for p in core server adapters/postgres nestjs cli providers; do (cd "$ROOT/packages/$p" && pnpm pack --pack-destination "$BACKEND/vendor/dolfinhos" >/dev/null); done
V=$(node -p "require('$ROOT/packages/core/package.json').version")
(cd "$BACKEND" && npx -y npm@11 install ./vendor/dolfinhos/dolfinhos-core-$V.tgz ./vendor/dolfinhos/dolfinhos-server-$V.tgz ./vendor/dolfinhos/dolfinhos-db-postgres-$V.tgz ./vendor/dolfinhos/dolfinhos-nestjs-$V.tgz ./vendor/dolfinhos/dolfinhos-providers-$V.tgz --no-audit --no-fund)
(cd "$BACKEND" && npx -y npm@11 install -D ./vendor/dolfinhos/dolfinhos-cli-$V.tgz --no-audit --no-fund)

if [ -n "$FRONTEND" ]; then
  mkdir -p "$FRONTEND/vendor/dolfinhos"
  for p in react studio; do (cd "$ROOT/packages/$p" && pnpm pack --pack-destination "$FRONTEND/vendor/dolfinhos" >/dev/null); done
  (cd "$FRONTEND" && npx -y npm@11 install ./vendor/dolfinhos/dolfinhos-react-$V.tgz ./vendor/dolfinhos/dolfinhos-studio-$V.tgz --no-audit --no-fund)
  # A versão não muda entre builds locais: sem isso o Vite segue servindo a cópia otimizada antiga.
  rm -rf "$FRONTEND/node_modules/.vite"
fi
