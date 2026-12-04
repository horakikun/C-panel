#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/horeki"          # Apne repo ka exact path yahan rakhein
BRANCH="main"
SERVICE_NAME="horeki"              # PM2 app name ya systemd service name
APP_USER="horeki"                  # Ya www-data / hiuser jo app run karta hai

echo "==> Starting Horeki safe deploy..."
cd "$APP_DIR"

# 1. Safe directory mark karein taaki root vs app user ownership se git error na aaye
git config --global --add safe.directory "$APP_DIR" || true

# 2. Remote updates fetch karein
git fetch origin "$BRANCH"

# 3. Runtime files (.env, uploads, logs) ko chhode bina tracked files ko clean sync karein
git reset --hard "origin/$BRANCH"

# 4. Dependencies & Frontend Build
if [ -f "package-lock.json" ]; then
  npm ci --omit=dev
else
  npm install --omit=dev
fi

if grep -q '"build"' package.json; then
  npm run build
fi

# 5. Ownership & Permissions normalize karein
chown -R "$APP_USER":"$APP_USER" "$APP_DIR"
find "$APP_DIR" -type d -exec chmod 755 {} \;
find "$APP_DIR" -type f -exec chmod 644 {} \;
chmod +x "$APP_DIR/deploy.sh"

# 6. Service Restart (PM2 ya Systemd)
if command -v pm2 >/dev/null 2>&1 && pm2 describe "$SERVICE_NAME" >/dev/null 2>&1; then
  pm2 reload "$SERVICE_NAME" --update-env
elif systemctl list-units --full -all | grep -q "${SERVICE_NAME}.service"; then
  systemctl restart "$SERVICE_NAME"
else
  echo "WARNING: Service '$SERVICE_NAME' nahi mili, manually restart karein."
fi

echo "==> Deploy complete!"