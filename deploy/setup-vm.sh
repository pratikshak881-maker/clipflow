#!/usr/bin/env bash
# One-time setup for a fresh Ubuntu 22.04/24.04 VM: swap, Docker, firewall, nightly backups.
# Usage: bash deploy/setup-vm.sh
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as a normal user with sudo, not as root." >&2
  exit 1
fi

# Small VMs (1 GB RAM) need swap or FFmpeg renders and builds get killed.
if ! swapon --show | grep -q .; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
  echo "Docker installed. Log out and back in once so the docker group applies, then continue."
fi

if command -v ufw >/dev/null 2>&1; then
  sudo ufw allow OpenSSH
  sudo ufw allow 80/tcp
  sudo ufw allow 443
  sudo ufw --force enable
fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
chmod +x "$APP_DIR/deploy/backup.sh"
( crontab -l 2>/dev/null | grep -v 'deploy/backup.sh' ; echo "30 2 * * * $APP_DIR/deploy/backup.sh >> $APP_DIR/backups/backup.log 2>&1" ) | crontab -
mkdir -p "$APP_DIR/backups"
echo "Setup complete. Next: create .env, then run: docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build"
