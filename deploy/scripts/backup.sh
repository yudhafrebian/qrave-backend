#!/usr/bin/env bash
# Backup database Qrave (pg_dump format custom, terkompresi).
#   bash deploy/scripts/backup.sh
# Dijalankan otomatis tiap hari 02.00 oleh cron (lihat setup-server.sh) dan
# sebelum setiap migrasi oleh deploy.sh.
#
# Pengaturan (env, atau baris KEY=nilai di deploy/.env):
#   BACKUP_DIR              default /var/backups/qrave
#   BACKUP_KEEP_DAYS        default 14 (salinan lokal lebih tua dihapus)
#   RCLONE_REMOTE           mis. "r2:qrave-backup" → salinan TERENKRIPSI dikirim ke luar VPS.
#                           SANGAT disarankan: backup yang hanya ada di VPS ikut hilang
#                           bila VPS rusak / terhapus.
#   BACKUP_AGE_RECIPIENT    public key age ("age1...") untuk mengenkripsi salinan di luar VPS.
#                           Wajib bila RCLONE_REMOTE diisi. Private key-nya TIDAK disimpan di VPS.
#   BACKUP_REMOTE_KEEP_DAYS default 30 (salinan di luar VPS lebih tua dihapus)
#
# Backup berisi data pribadi (nama, email, rekening terenkripsi), jadi salinan yang
# keluar dari VPS selalu dienkripsi dengan age. Lihat doc/35-deploy-vps.md.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE=(docker compose -f "$DEPLOY_DIR/docker-compose.prod.yaml" --project-directory "$DEPLOY_DIR")

# Nilai dari env bila ada, kalau tidak dari deploy/.env (file itu tidak dijalankan sebagai skrip).
setting() {
  local key="$1" default="${2:-}" value
  value="${!key:-}"
  if [[ -z "$value" && -f "$DEPLOY_DIR/.env" ]]; then
    value="$(grep -E "^${key}=" "$DEPLOY_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
    value="${value%$'\r'}"
    value="${value%\"}"; value="${value#\"}"; value="${value%\'}"; value="${value#\'}"
  fi
  echo "${value:-$default}"
}

BACKUP_DIR="$(setting BACKUP_DIR /var/backups/qrave)"
KEEP_DAYS="$(setting BACKUP_KEEP_DAYS 14)"
REMOTE="$(setting RCLONE_REMOTE)"
RECIPIENT="$(setting BACKUP_AGE_RECIPIENT)"
REMOTE_KEEP_DAYS="$(setting BACKUP_REMOTE_KEEP_DAYS 30)"

# Dicek sebelum dump: salinan luar VPS tidak boleh gagal diam-diam atau terkirim tanpa enkripsi.
if [[ -n "$REMOTE" ]]; then
  if [[ "$RECIPIENT" == age1pq1* ]]; then
    echo "BACKUP_AGE_RECIPIENT adalah kunci post-quantum (age1pq1...) yang tidak didukung age di server." >&2
    echo "Buat ulang di laptop dengan: age-keygen -pq=false (lihat doc/35-deploy-vps.md)." >&2
    exit 1
  fi
  if [[ "$RECIPIENT" != age1* ]]; then
    echo "RCLONE_REMOTE diisi tetapi BACKUP_AGE_RECIPIENT (public key age1...) kosong/tidak valid." >&2
    echo "Backup TIDAK dikirim ke luar VPS tanpa enkripsi. Lihat doc/35-deploy-vps.md." >&2
    exit 1
  fi
  for cmd in age rclone; do
    command -v "$cmd" >/dev/null || { echo "Perintah '$cmd' tidak ditemukan (jalankan setup-server.sh)." >&2; exit 1; }
  done
fi

umask 077
mkdir -p "$BACKUP_DIR"
stamp="$(date +%Y%m%d-%H%M%S)"
file="$BACKUP_DIR/qrave-$stamp.dump"
# Dua backup di detik yang sama (mis. restore.sh membackup tepat setelah backup lain)
# tidak boleh saling menimpa.
n=1
while [[ -e "$file" || -e "$file.partial" ]]; do
  n=$((n + 1))
  file="$BACKUP_DIR/qrave-$stamp-$n.dump"
done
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

if [[ -n "$REMOTE" ]]; then
  encrypted="$file.age"
  trap 'rm -f "$encrypted"' EXIT
  age --encrypt --recipient "$RECIPIENT" --output "$encrypted" "$file"
  echo "[$(date '+%F %T')] salin terenkripsi ke $REMOTE"
  rclone copy "$encrypted" "$REMOTE"
  rclone delete "$REMOTE" --min-age "${REMOTE_KEEP_DAYS}d" --include 'qrave-*.dump.age'
  echo "[$(date '+%F %T')] salinan luar VPS selesai"
fi

find "$BACKUP_DIR" -name 'qrave-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR" -name 'qrave-*.dump.partial' -mmin +60 -delete
find "$BACKUP_DIR" -name 'qrave-*.dump.age' -mmin +60 -delete
