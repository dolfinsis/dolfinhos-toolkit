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
for p in core server adapters/postgres nestjs cli; do (cd "$ROOT/packages/$p" && pnpm pack --pack-destination "$BACKEND/vendor/dolfinhos" >/dev/null); done
(cd "$BACKEND" && npx -y npm@11 install ./vendor/dolfinhos/dolfinhos-core-0.1.0.tgz ./vendor/dolfinhos/dolfinhos-server-0.1.0.tgz ./vendor/dolfinhos/dolfinhos-db-postgres-0.1.0.tgz ./vendor/dolfinhos/dolfinhos-nestjs-0.1.0.tgz --no-audit --no-fund)
(cd "$BACKEND" && npx -y npm@11 install -D ./vendor/dolfinhos/dolfinhos-cli-0.1.0.tgz --no-audit --no-fund)

if [ -n "$FRONTEND" ]; then
  mkdir -p "$FRONTEND/vendor/dolfinhos"
  for p in react studio; do (cd "$ROOT/packages/$p" && pnpm pack --pack-destination "$FRONTEND/vendor/dolfinhos" >/dev/null); done
  (cd "$FRONTEND" && npx -y npm@11 install ./vendor/dolfinhos/dolfinhos-react-0.1.0.tgz ./vendor/dolfinhos/dolfinhos-studio-0.1.0.tgz --no-audit --no-fund)
  # A versão não muda entre builds locais: sem isso o Vite segue servindo a cópia otimizada antiga.
  rm -rf "$FRONTEND/node_modules/.vite"
fi
