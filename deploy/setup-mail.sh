#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Horeki c-Panel — Commercial Mail, SnappyMail Webmail, Rspamd & OpenDKIM Setup
#  Idempotent setup script for Ubuntu 22.04 / 24.04 LXC/VPS hosts.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

WEBMAIL_DIR="/var/www/webmail"
VMAIL_DIR="/var/mail/vhosts"
NGINX_SNIPPET="/etc/nginx/snippets/horeki-static.conf"
DOVECOT_USERS="/etc/dovecot/users"

[[ ${EUID} -eq 0 ]] || { echo "Run as root: sudo bash deploy/setup-mail.sh" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive

# 1. Detect or install PHP-FPM + extensions + rspamd + opendkim
apt-get update -qq >/dev/null
PHP_VER="$(ls /etc/php 2>/dev/null | grep -E '^[0-9]+\.[0-9]+$' | sort -Vr | head -1 || true)"
if [[ -z "$PHP_VER" ]]; then
  apt-get install -y -qq php-fpm php-mbstring php-xml php-curl php-json php-zip php-intl >/dev/null
  PHP_VER="$(ls /etc/php 2>/dev/null | grep -E '^[0-9]+\.[0-9]+$' | sort -Vr | head -1 || echo '8.3')"
else
  apt-get install -y -qq "php${PHP_VER}-fpm" "php${PHP_VER}-mbstring" "php${PHP_VER}-xml" "php${PHP_VER}-curl" "php${PHP_VER}-zip" >/dev/null 2>&1 || \
    apt-get install -y -qq php-fpm php-mbstring php-xml php-curl php-zip >/dev/null
fi
PHP_SOCK="/run/php/php${PHP_VER}-fpm.sock"
systemctl enable --now "php${PHP_VER}-fpm" >/dev/null 2>&1 || true

# Mail stack itself: Postfix (SMTP submission) + Dovecot (IMAP/LMTP + auth).
# Previously this script only *configured* them if already installed, so a
# fresh host ended up with a dummy webmail and no working mail delivery.
MAILNAME="$(hostname -f 2>/dev/null || echo mail.local)"
debconf-set-selections <<DEBCONF
postfix postfix/main_mailer_type select Internet Site
postfix postfix/mailname string ${MAILNAME}
postfix postfix/destinations string localhost.localdomain, localhost, ${MAILNAME}
DEBCONF
apt-get install -y -qq postfix dovecot-core dovecot-imapd dovecot-lmtpd dovecot-sieve >/dev/null
systemctl enable --now postfix >/dev/null 2>&1 || service postfix restart >/dev/null 2>&1 || true
systemctl enable --now dovecot >/dev/null 2>&1 || service dovecot restart >/dev/null 2>&1 || true

apt-get install -y -qq rspamd opendkim opendkim-tools curl tar >/dev/null 2>&1 || true

# 2. Virtual mail user & directories
if ! id -u vmail >/dev/null 2>&1; then
  groupadd -g 5000 vmail 2>/dev/null || true
  useradd -g vmail -u 5000 vmail -d "$VMAIL_DIR" -m -s /usr/sbin/nologin 2>/dev/null || true
fi
mkdir -p "$VMAIL_DIR"
chown -R vmail:vmail "$VMAIL_DIR"
chmod 750 "$VMAIL_DIR"

touch "$DOVECOT_USERS"
chown root:dovecot "$DOVECOT_USERS" 2>/dev/null || true
chmod 640 "$DOVECOT_USERS"

# 3. Configure Dovecot virtual mailbox passwd-file + Maildir + Postfix SASL auth
if [[ -d /etc/dovecot/conf.d ]]; then
  cat > /etc/dovecot/conf.d/10-horeki-vmail.conf <<EOF
# Managed by Horeki c-Panel
mail_location = maildir:${VMAIL_DIR}/%d/%n
mail_privileged_group = vmail

passdb {
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u ${DOVECOT_USERS}
}

userdb {
  driver = passwd-file
  args = username_format=%u ${DOVECOT_USERS}
  default_fields = uid=vmail gid=vmail home=${VMAIL_DIR}/%d/%n
}

service auth {
  unix_listener /var/spool/postfix/private/auth {
    mode = 0660
    user = postfix
    group = postfix
  }
}
EOF
  systemctl reload-or-restart dovecot >/dev/null 2>&1 || true
fi

# 4. Configure Postfix virtual maps + Dovecot LMTP/Maildir + Rspamd milter
if command -v postconf >/dev/null 2>&1; then
  [[ -f /etc/postfix/main.cf && ! -f /etc/postfix/main.cf.bak ]] && cp /etc/postfix/main.cf /etc/postfix/main.cf.bak
  touch /etc/postfix/virtual_mailbox_domains /etc/postfix/virtual_mailbox_maps /etc/postfix/virtual_alias_maps
  postmap /etc/postfix/virtual_mailbox_domains /etc/postfix/virtual_mailbox_maps /etc/postfix/virtual_alias_maps 2>/dev/null || true

  postconf -e "virtual_mailbox_domains = hash:/etc/postfix/virtual_mailbox_domains"
  postconf -e "virtual_mailbox_base = ${VMAIL_DIR}"
  postconf -e "virtual_mailbox_maps = hash:/etc/postfix/virtual_mailbox_maps"
  postconf -e "virtual_alias_maps = hash:/etc/postfix/virtual_alias_maps"
  postconf -e "virtual_minimum_uid = 100"
  postconf -e "virtual_uid_maps = static:5000"
  postconf -e "virtual_gid_maps = static:5000"
  postconf -e "smtpd_sasl_type = dovecot"
  postconf -e "smtpd_sasl_path = private/auth"
  postconf -e "smtpd_sasl_auth_enable = yes"

  if systemctl is-active --quiet rspamd 2>/dev/null || systemctl enable --now rspamd >/dev/null 2>&1; then
    postconf -e "smtpd_milters = inet:127.0.0.1:11332"
    postconf -e "non_smtpd_milters = inet:127.0.0.1:11332"
    postconf -e "milter_protocol = 6"
    postconf -e "milter_default_action = accept"
  fi
  systemctl reload-or-restart postfix >/dev/null 2>&1 || true
fi

# 5. Install SnappyMail into /var/www/webmail
if [[ ! -f "$WEBMAIL_DIR/index.php" ]]; then
  mkdir -p "$WEBMAIL_DIR"
  TMP_TGZ="$(mktemp /tmp/snappymail-XXXXXX.tar.gz)"
  if ! curl -fsSL -o "$TMP_TGZ" "https://snappymail.eu/repository/latest.tar.gz"; then
    echo "ERROR: SnappyMail download failed (check outbound internet / DNS). Webmail was NOT installed." >&2
    rm -f "$TMP_TGZ"
    exit 1
  fi
  tar -xzf "$TMP_TGZ" -C "$WEBMAIL_DIR"
  rm -f "$TMP_TGZ"
fi

# Pre-configure SnappyMail default domain for local Dovecot IMAP (127.0.0.1:143) & Postfix SMTP (127.0.0.1:587/25)
SNAPPY_DOM_DIR="$WEBMAIL_DIR/data/_data_/_default_/domains"
mkdir -p "$SNAPPY_DOM_DIR"
cat > "$SNAPPY_DOM_DIR/default.json" <<'EOF'
{
  "imapHost": "127.0.0.1",
  "imapPort": 143,
  "imapSecure": "None",
  "imapShortLogin": false,
  "sieveAllowRaw": false,
  "sieveHost": "127.0.0.1",
  "sievePort": 4190,
  "sieveSecure": "None",
  "smtpHost": "127.0.0.1",
  "smtpPort": 25,
  "smtpSecure": "None",
  "smtpShortLogin": false,
  "smtpAuth": true,
  "smtpPhpMail": false,
  "whiteList": ""
}
EOF
chown -R www-data:www-data "$WEBMAIL_DIR"
find "$WEBMAIL_DIR" -type d -exec chmod 755 {} \;
find "$WEBMAIL_DIR" -type f -exec chmod 644 {} \;

# Fix the php-fpm socket in an existing /webmail/ block first (install.sh
# hardcodes php8.3-fpm.sock; a different PHP version would 502).
if [[ -f "$NGINX_SNIPPET" ]] && grep -q "location \^~ /webmail/" "$NGINX_SNIPPET"; then
  if ! grep -q "unix:${PHP_SOCK}" "$NGINX_SNIPPET"; then
    sed -i -E "s#unix:/run/php/php[0-9]+\.[0-9]+-fpm\.sock#unix:${PHP_SOCK}#g" "$NGINX_SNIPPET"
    echo "Updated /webmail/ PHP-FPM socket to ${PHP_SOCK}"
  fi
fi

# 6. Inject /webmail/ FastCGI location into Nginx panel snippet (backup .bak first)
if [[ -f "$NGINX_SNIPPET" ]]; then
  cp "$NGINX_SNIPPET" "${NGINX_SNIPPET}.bak"
  if ! grep -q "location \^~ /webmail/" "$NGINX_SNIPPET"; then
    python3 - "$NGINX_SNIPPET" "$PHP_SOCK" <<'PY'
import sys
snippet_path, php_sock = sys.argv[1], sys.argv[2]
with open(snippet_path, "r", encoding="utf-8") as f:
    src = f.read()

webmail_block = f"""location = /webmail {{
    return 301 /webmail/;
}}
location ^~ /webmail/data/ {{
    deny all;
}}
location ^~ /webmail/ {{
    alias /var/www/webmail/;
    index index.php;
    try_files $uri $uri/ /webmail/index.php?$args;

    location ~ \\.php$ {{
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $request_filename;
        fastcgi_pass unix:{php_sock};
    }}
}}
"""

marker = "location / {"
if marker in src:
    src = src.replace(marker, webmail_block + marker, 1)
else:
    src = src + "\n" + webmail_block

with open(snippet_path, "w", encoding="utf-8") as f:
    f.write(src)
PY
  fi
  nginx -t && (systemctl reload nginx 2>/dev/null || nginx -s reload 2>/dev/null || service nginx restart 2>/dev/null || true)
fi

echo "SnappyMail + Dovecot/Postfix/Rspamd setup complete."
