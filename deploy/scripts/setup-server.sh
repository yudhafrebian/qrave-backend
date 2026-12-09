#!/usr/bin/env bash
# Persiapan VPS Ubuntu baru (22.04 / 24.04) untuk Qrave. Jalankan SEKALI sebagai root:
#   sudo bash deploy/scripts/setup-server.sh
#
# Yang dilakukan:
#   - zona waktu Asia/Jakarta, update otomatis keamanan
#   - swap 2 GB (cadangan saat build image / lonjakan memori)
#   - Docker Engine + Docker Compose plugin (repo resmi Docker)
#   - firewall UFW: hanya SSH, HTTP, HTTPS
#   - folder backup /var/backups/qrave + cron backup harian 02.00 WIB
#   - age (enkripsi backup) dan rclone (salinan backup ke luar VPS, mis. Cloudflare R2)
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Jalankan sebagai root: sudo bash $0" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEPLOY_USER="${SUDO_USER:-root}"

echo "==> Zona waktu & update keamanan otomatis"
timedatectl set-timezone Asia/Jakarta
apt-get update -y
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg ufw unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "==> Swap 2 GB"
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  sysctl -w vm.swappiness=10
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-qrave-swap.conf
fi

echo "==> Docker Engine + Compose plugin"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
if [[ "$DEPLOY_USER" != "root" ]]; then
  usermod -aG docker "$DEPLOY_USER"
fi

echo "==> Firewall (SSH, HTTP, HTTPS)"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable
# Catatan: port yang di-publish Docker (80/443 milik Caddy) melewati aturan UFW.
# Karena itu database & Redis sengaja TIDAK di-publish di docker-compose.prod.yaml.

echo "==> age + rclone (backup terenkripsi ke luar VPS)"
DEBIAN_FRONTEND=noninteractive apt-get install -y age unzip
if ! command -v rclone >/dev/null 2>&1; then
  # Versi rclone di repo Ubuntu sering tertinggal; pakai installer resmi rclone.org.
  curl -fsSL https://rclone.org/install.sh | bash
fi

echo "==> Folder backup + cron harian 02.00"
install -d -m 0750 -o "$DEPLOY_USER" /var/backups/qrave
cat > /etc/cron.d/qrave-backup <<EOF
# Backup database Qrave tiap hari 02.00 WIB. Log: /var/log/qrave-backup.log
0 2 * * * ${DEPLOY_USER} bash ${REPO_DIR}/deploy/scripts/backup.sh >> /var/log/qrave-backup.log 2>&1
EOF
touch /var/log/qrave-backup.log
chown "$DEPLOY_USER" /var/log/qrave-backup.log

echo
echo "Selesai. Langkah berikutnya (lihat doc/35-deploy-vps.md):"
echo "  1. Logout lalu login lagi (supaya user ${DEPLOY_USER} bisa memakai docker)"
echo "  2. cp deploy/.env.example deploy/.env && chmod 600 deploy/.env, lalu isi"
echo "  3. bash deploy/scripts/deploy.sh"
echo "  4. Backup ke luar VPS: rclone config + BACKUP_AGE_RECIPIENT (doc 35, Backup dan restore)"
