#!/usr/bin/env bash
# Deploy / update Qrave di VPS tanpa downtime:
#   bash deploy/scripts/deploy.sh            ambil kode terbaru (git pull) lalu deploy
#   bash deploy/scripts/deploy.sh --no-pull  deploy kode yang sudah ada di folder ini
#
# Urutan:
#   1. git pull
#   2. build image (runtime + tools)
#   3. backup database (kalau sudah pernah jalan)
#   4. migrasi database (sekali, sebelum instance baru menyala)
#   5. instance diganti satu per satu: app1 → tunggu sehat → app2 → tunggu sehat.
#      Selama satu instance diganti, Caddy mengarahkan request ke instance lain.
#
# PENTING: migrasi berjalan saat versi LAMA masih melayani request. Migrasi harus
# kompatibel dengan kode lama (tambah kolom/tabel boleh; hapus/ganti nama kolom
# dilakukan bertahap di dua deploy). Lihat doc/35-deploy-vps.md.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
COMPOSE=(docker compose -f "$DEPLOY_DIR/docker-compose.prod.yaml" --project-directory "$DEPLOY_DIR")

if [[ ! -f "$DEPLOY_DIR/.env" ]]; then
  echo "deploy/.env belum ada. Salin dari deploy/.env.example lalu isi." >&2
  exit 1
fi

wait_healthy() {
  local service="$1" id status
  id="$("${COMPOSE[@]}" ps -q "$service")"
  for _ in $(seq 1 60); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)"
    if [[ "$status" == "healthy" ]]; then
      echo "    $service sehat"
      return 0
    fi
    if [[ "$status" == "exited" || "$status" == "dead" ]]; then
      break
    fi
    sleep 2
  done
  echo "!!  $service tidak sehat (status: $status). 50 baris log terakhir:" >&2
  "${COMPOSE[@]}" logs --tail 50 "$service" >&2
  return 1
}

if [[ "${1:-}" != "--no-pull" ]]; then
  echo "==> git pull"
  git -C "$REPO_DIR" pull --ff-only
fi
echo "==> Versi: $(git -C "$REPO_DIR" log -1 --format='%h %s')"

echo "==> Build image"
"${COMPOSE[@]}" build app1 migrate

echo "==> Database & Redis"
"${COMPOSE[@]}" up -d db redis

if "${COMPOSE[@]}" ps --status running --services | grep -q '^app1$'; then
  echo "==> Backup sebelum migrasi"
  bash "$DEPLOY_DIR/scripts/backup.sh"
fi

echo "==> Migrasi database"
"${COMPOSE[@]}" run --rm migrate

for service in app1 app2; do
  echo "==> Mengganti $service"
  "${COMPOSE[@]}" up -d --no-deps --no-build "$service"
  wait_healthy "$service"
  if [[ "$service" == "app1" ]]; then
    # Caddy cek kesehatan tiap 3 detik: tunggu sampai Caddy juga melihat app1
    # sehat lagi sebelum app2 dimatikan, supaya selalu ada instance yang melayani.
    sleep 5
  fi
done

echo "==> Caddy (HTTPS)"
"${COMPOSE[@]}" up -d --no-deps caddy
# Caddyfile bisa berubah: muat ulang tanpa memutus koneksi.
"${COMPOSE[@]}" exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true

echo "==> Membersihkan image lama"
docker image prune -f >/dev/null

echo
"${COMPOSE[@]}" ps
echo
echo "Deploy selesai. Cek: curl -s https://\$API_DOMAIN/api/health"
