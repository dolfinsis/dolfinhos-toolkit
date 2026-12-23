#!/usr/bin/env bash
# Gera o tarball do pacote dolfinhos e instala num app que ainda não usa o npm público.
# Uso: scripts/pack-into.sh <pasta-do-backend> [pasta-do-frontend]
# O tarball fica em <app>/vendor/dolfinhos/ e entra no package.json como file:.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND="${1:?informe a pasta do backend}"
FRONTEND="${2:-}"

cd "$ROOT" && pnpm build >/dev/null
V=$(node -p "require('$ROOT/packages/dolfinhos/package.json').version")
for app in "$BACKEND" ${FRONTEND:+"$FRONTEND"}; do
  mkdir -p "$app/vendor/dolfinhos"
  app="$(cd "$app" && pwd)"
  (cd "$ROOT/packages/dolfinhos" && pnpm pack --pack-destination "$app/vendor/dolfinhos" >/dev/null)
  (cd "$app" && npx -y npm@11 install "./vendor/dolfinhos/dolfinhos-$V.tgz" --no-audit --no-fund)
  # A versão não muda entre builds locais: sem isso o Vite segue servindo a cópia otimizada antiga.
  rm -rf "$app/node_modules/.vite"
done
