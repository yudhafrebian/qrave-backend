#!/usr/bin/env bash
# Pulihkan database Qrave dari file backup. MENGGANTI SELURUH ISI DATABASE.
#   bash deploy/scripts/restore.sh /var/backups/qrave/qrave-20261209-020000.dump
#
# Urutan: backup kondisi sekarang → hentikan app → restore → nyalakan app lagi.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE=(docker compose -f "$DEPLOY_DIR/docker-compose.prod.yaml" --project-directory "$DEPLOY_DIR")
file="${1:-}"

if [[ -z "$file" || ! -f "$file" ]]; then
  echo "Pemakaian: bash $0 <file.dump>" >&2
  echo "Backup yang ada:" >&2
  ls -lh /var/backups/qrave/ 2>/dev/null >&2 || true
  exit 1
fi

echo "Database production akan DIGANTI dengan isi: $file"
read -r -p "Ketik 'pulihkan' untuk lanjut: " answer
if [[ "$answer" != "pulihkan" ]]; then
  echo "Dibatalkan."
  exit 1
fi

echo "==> Backup kondisi sekarang dulu (untuk berjaga-jaga)"
bash "$DEPLOY_DIR/scripts/backup.sh"

echo "==> Hentikan app (request ditolak sementara)"
"${COMPOSE[@]}" stop app1 app2

echo "==> Restore"
# --clean --if-exists: hapus objek lama lalu buat ulang dari backup.
"${COMPOSE[@]}" exec -T db pg_restore -U qrave -d qrave --clean --if-exists --no-owner --exit-on-error < "$file"

echo "==> Nyalakan app"
"${COMPOSE[@]}" up -d --no-deps app1 app2
"${COMPOSE[@]}" ps
echo "Restore selesai. Cek: curl -s https://\$API_DOMAIN/api/health"
