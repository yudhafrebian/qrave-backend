#!/usr/bin/env bash
# Backup database Qrave (pg_dump format custom, terkompresi).
#   bash deploy/scripts/backup.sh
# Dijalankan otomatis tiap hari 02.00 oleh cron (lihat setup-server.sh) dan
# sebelum setiap migrasi oleh deploy.sh.
#
# Env opsional:
#   BACKUP_DIR        default /var/backups/qrave
#   BACKUP_KEEP_DAYS  default 14 (backup lebih tua dihapus)
#   RCLONE_REMOTE     mis. "r2:qrave-backup" → salinan dikirim ke luar VPS dengan rclone.
#                     SANGAT disarankan: backup yang hanya ada di VPS ikut hilang
#                     bila VPS rusak / terhapus.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE=(docker compose -f "$DEPLOY_DIR/docker-compose.prod.yaml" --project-directory "$DEPLOY_DIR")
BACKUP_DIR="${BACKUP_DIR:-/var/backups/qrave}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/qrave-$(date +%Y%m%d-%H%M%S).dump"
tmp="$file.partial"

echo "[$(date '+%F %T')] backup → $file"
# -T: tanpa TTY (aman untuk cron). Ditulis ke .partial dulu supaya file setengah jadi
# tidak pernah dianggap backup yang sah.
"${COMPOSE[@]}" exec -T db pg_dump -U qrave -d qrave --format=custom --compress=6 > "$tmp"

# Cek dump bisa dibaca (daftar isi) sebelum dianggap selesai.
"${COMPOSE[@]}" exec -T db pg_restore --list < "$tmp" > /dev/null
mv "$tmp" "$file"
chmod 600 "$file"
echo "[$(date '+%F %T')] selesai: $(du -h "$file" | cut -f1)"

if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  echo "[$(date '+%F %T')] salin ke $RCLONE_REMOTE"
  rclone copy "$file" "$RCLONE_REMOTE"
fi

find "$BACKUP_DIR" -name 'qrave-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR" -name 'qrave-*.dump.partial' -mmin +60 -delete
