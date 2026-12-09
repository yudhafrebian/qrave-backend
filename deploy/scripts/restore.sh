#!/usr/bin/env bash
# Pulihkan database Qrave dari file backup. MENGGANTI SELURUH ISI DATABASE.
#   bash deploy/scripts/restore.sh /var/backups/qrave/qrave-20261209-020000.dump
#
# Salinan terenkripsi dari luar VPS (.dump.age) butuh private key age:
#   AGE_IDENTITY=~/qrave-backup-key.txt bash deploy/scripts/restore.sh qrave-20261209-020000.dump.age
# Hapus file private key dari VPS setelah selesai.
#
# Urutan: cek file bisa dibaca → backup kondisi sekarang → hentikan app → restore →
# nyalakan app lagi.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE=(docker compose -f "$DEPLOY_DIR/docker-compose.prod.yaml" --project-directory "$DEPLOY_DIR")
file="${1:-}"

if [[ -z "$file" || ! -f "$file" ]]; then
  echo "Pemakaian: bash $0 <file.dump | file.dump.age>" >&2
  echo "Backup yang ada:" >&2
  ls -lh /var/backups/qrave/ 2>/dev/null >&2 || true
  exit 1
fi

if [[ "$file" == *.age ]]; then
  if [[ -z "${AGE_IDENTITY:-}" || ! -f "$AGE_IDENTITY" ]]; then
    echo "File terenkripsi: isi AGE_IDENTITY dengan path file private key age." >&2
    exit 1
  fi
  umask 077
  decrypted="$(mktemp "${TMPDIR:-/tmp}/qrave-restore.XXXXXX")"
  trap 'rm -f "$decrypted"' EXIT
  age --decrypt --identity "$AGE_IDENTITY" --output "$decrypted" "$file"
  file="$decrypted"
fi

# Cek file benar-benar backup yang bisa dibaca SEBELUM ada yang dihentikan.
"${COMPOSE[@]}" exec -T db pg_restore --list < "$file" > /dev/null

echo "Database production akan DIGANTI dengan isi: ${1}"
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
