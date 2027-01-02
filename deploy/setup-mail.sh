#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Horeki c-Panel — Full working mail stack setup
#  Postfix (25 inbound / 587 submission / 465 smtps, virtual domains)
#  → Dovecot LMTP delivery into Maildir (/var/mail/vhosts/<domain>/<user>)
#  → Dovecot IMAP (143/993) + passwd-file auth (shared with Postfix SASL)
#  → OpenDKIM signing (milter 8891) → SnappyMail webmail (/webmail/)
#  Idempotent: safe to re-run. Ubuntu/Debian VPS or LXC.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

WEBMAIL_DIR="/var/www/webmail"
VMAIL_DIR="/var/mail/vhosts"
NGINX_SNIPPET="/etc/nginx/snippets/horeki-static.conf"
DOVECOT_USERS="/etc/dovecot/users"

[[ ${EUID} -eq 0 ]] || { echo "Run as root: sudo bash deploy/setup-mail.sh" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive

# ── 1. PHP-FPM (for SnappyMail) ─────────────────────────────────────────────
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

# ── 2. Mail stack packages: Postfix + Dovecot + OpenDKIM + Rspamd ──────────
MAILNAME="$(hostname -f 2>/dev/null || echo mail.local)"
MAIL_IP="$(hostname -I 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i !~ /^127\./) {print $i; exit}}')"
debconf-set-selections <<DEBCONF
postfix postfix/main_mailer_type select Internet Site
postfix postfix/mailname string ${MAILNAME}
postfix postfix/destinations string localhost.localdomain, localhost, ${MAILNAME}
DEBCONF
apt-get install -y -qq postfix dovecot-core dovecot-imapd dovecot-lmtpd dovecot-sieve dovecot-managesieved >/dev/null 2>&1 || \
  apt-get install -y -qq postfix dovecot-core dovecot-imapd dovecot-lmtpd dovecot-sieve >/dev/null
apt-get install -y -qq opendkim opendkim-tools rspamd curl tar openssl >/dev/null 2>&1 || true

# ── 3. TLS certificate (self-signed; used by Dovecot 993 + Postfix 587/465) ─
SSL_CRT="/etc/dovecot/server.crt"; SSL_KEY="/etc/dovecot/server.key"
if [[ ! -s "$SSL_CRT" || ! -s "$SSL_KEY" ]]; then
  SAN="DNS:${MAILNAME},DNS:mail.${MAILNAME},IP:127.0.0.1"
  [[ -n "${MAIL_IP:-}" ]] && SAN="${SAN},IP:${MAIL_IP}"
  openssl req -x509 -newkey rsa:2048 -keyout "$SSL_KEY" -out "$SSL_CRT" -days 3650 -nodes \
    -subj "/CN=${MAILNAME}" -addext "subjectAltName=${SAN}" >/dev/null 2>&1 || true
  chmod 600 "$SSL_KEY" 2>/dev/null || true
  chmod 644 "$SSL_CRT" 2>/dev/null || true
fi

# ── 4. Virtual mail user & directories ──────────────────────────────────────
if ! id -u vmail >/dev/null 2>&1; then
  groupadd -g 5000 vmail 2>/dev/null || true
  useradd -g vmail -u 5000 vmail -d "$VMAIL_DIR" -m -s /usr/sbin/nologin 2>/dev/null || true
fi
mkdir -p "$VMAIL_DIR"
chown -R vmail:vmail "$VMAIL_DIR"
chmod 750 "$VMAIL_DIR"

# passwd-file auth DB. Ownership matters: Dovecot's auth process runs as the
# "dovecot" user — root:root 0640 makes every mailbox login fail, so the panel
# also re-chowns this file on every sync.
touch "$DOVECOT_USERS"
chown root:dovecot "$DOVECOT_USERS" 2>/dev/null || true
chmod 640 "$DOVECOT_USERS"

# Neutralize any legacy /var/vmail/passwd references left by older mail installers
# (causes Dovecot auth: Permission denied on /var/vmail mode=0700).
if [[ -d /etc/dovecot ]]; then
  while IFS= read -r __df; do
    [[ -z "$__df" || "$__df" == *"10-horeki-vmail.conf" ]] && continue
    cp "$__df" "${__df}.horeki-bak" 2>/dev/null || true
    sed -i 's|^.*\/var\/vmail\/passwd.*$|# disabled by horeki: &|' "$__df" 2>/dev/null || true
  done < <(grep -rl "/var/vmail/passwd" /etc/dovecot/ 2>/dev/null || true)
fi
[[ -d /var/vmail ]] && chmod 755 /var/vmail 2>/dev/null || true

# ── 5. Dovecot: virtual users (passwd-file), Maildir, Postfix SASL + LMTP ───
if [[ -d /etc/dovecot/conf.d ]]; then
  cat > /etc/dovecot/conf.d/10-horeki-vmail.conf <<EOF
# Managed by Horeki c-Panel — virtual mailboxes in passwd-file
mail_location = maildir:${VMAIL_DIR}/%d/%n
mail_privileged_group = vmail
mail_uid = vmail
mail_gid = vmail
first_valid_uid = 5000

passdb {
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u ${DOVECOT_USERS}
}

userdb {
  driver = passwd-file
  args = username_format=%u ${DOVECOT_USERS}
  default_fields = uid=vmail gid=vmail home=${VMAIL_DIR}/%d/%n
}

# Postfix SASL auth socket (submission/port25 auth → same mailbox passwords)
service auth {
  unix_listener /var/spool/postfix/private/auth {
    mode = 0660
    user = postfix
    group = postfix
  }
}

# Postfix LMTP delivery socket (virtual_transport in main.cf)
service lmtp {
  unix_listener /var/spool/postfix/private/lmtp {
    mode = 0660
    user = postfix
    group = postfix
  }
}
EOF

  # SSL on (993 implicit, 143 STARTTLS-capable). disable_plaintext_auth=no is
  # REQUIRED for the loopback SnappyMail connection (127.0.0.1:143 never
  # leaves the host); external clients should use 993/587 with TLS.
  cat > /etc/dovecot/conf.d/15-horeki-auth.conf <<EOF
# Managed by Horeki c-Panel
ssl = yes
ssl_cert = <${SSL_CRT}
ssl_key = <${SSL_KEY}
ssl_min_protocol = TLSv1.2
disable_plaintext_auth = no
auth_mechanisms = plain login
EOF
  [[ -s "$SSL_CRT" ]] || { echo "ERROR: TLS cert generation failed — IMAP/Submission TLS will not work." >&2; exit 1; }

  # Quota plugin (per-user limit comes from userdb_quota_rule in the users file)
  cat > /etc/dovecot/conf.d/90-horeki-quota.conf <<'EOF'
# Managed by Horeki c-Panel
mail_plugins = $mail_plugins quota
protocol imap {
  mail_plugins = $mail_plugins imap_quota
}
protocol lmtp {
  mail_plugins = $mail_plugins quota sieve
}
plugin {
  quota = maildir:User quota
  quota_rule = *:storage=2G
}
EOF
  doveconf -n >/dev/null 2>&1 || { echo "ERROR: generated Dovecot config is invalid (doveconf -n failed):" >&2; doveconf -n >&2 2>&1 | tail -20; exit 1; }
fi

# ── 6. OpenDKIM (signing milter on 8891) ────────────────────────────────────
# This was previously only *installed*, never configured — so DKIM DNS records
# existed but no outgoing mail was ever signed (Gmail DMARC then quarantines).
if [[ -d /etc/opendkim ]]; then
  [[ -f /etc/opendkim.conf && ! -f /etc/opendkim.conf.bak ]] && cp /etc/opendkim.conf /etc/opendkim.conf.bak
  cat > /etc/opendkim.conf <<'EOF'
# Managed by Horeki c-Panel
AutoRestart Yes
AutoRestartRate 10/1h
UMask 002
Syslog yes
SyslogFacility mail
Canonicalization relaxed/simple
Mode sv
SubDomains no
OversignHeaders From
ExternalIgnoreList /etc/opendkim/TrustedHosts
InternalHosts refile:/etc/opendkim/TrustedHosts
KeyTable refile:/etc/opendkim/KeyTable
SigningTable refile:/etc/opendkim/SigningTable
Socket inet:8891@127.0.0.1
PidFile /run/opendkim/opendkim.pid
EOF
  cat > /etc/opendkim/TrustedHosts <<EOF
127.0.0.1
localhost
${MAILNAME}
EOF
  touch /etc/opendkim/KeyTable /etc/opendkim/SigningTable
  mkdir -p /etc/opendkim/keys /run/opendkim
  chown -R opendkim:opendkim /etc/opendkim/keys /run/opendkim 2>/dev/null || true
  chmod 640 /etc/opendkim/KeyTable /etc/opendkim/SigningTable 2>/dev/null || true
  chown root:opendkim /etc/opendkim/KeyTable /etc/opendkim/SigningTable 2>/dev/null || true

  # Generate keys + table entries for domains that already have mailboxes
  if [[ -s "$DOVECOT_USERS" ]] && command -v opendkim-genkey >/dev/null 2>&1; then
    declare -A __seen_domains=()
    while IFS=: read -r __u __rest; do
      __d="${__u##*@}"
      [[ -z "$__d" || -n "${__seen_domains[$__d]+x}" ]] && continue
      __seen_domains[$__d]=1
      if [[ ! -f "/etc/opendkim/keys/$__d/default.private" ]]; then
        mkdir -p "/etc/opendkim/keys/$__d"
        (cd "/etc/opendkim/keys/$__d" && opendkim-genkey -b 2048 -h sha256 -r -s default -d "$__d") >/dev/null 2>&1 || true
        chown -R opendkim:opendkim "/etc/opendkim/keys/$__d" 2>/dev/null || true
      fi
      grep -q "default._domainkey\\.${__d} " /etc/opendkim/KeyTable 2>/dev/null || \
        echo "default._domainkey.${__d} ${__d}:default:/etc/opendkim/keys/${__d}/default.private" >> /etc/opendkim/KeyTable
      grep -qF "*@${__d} " /etc/opendkim/SigningTable 2>/dev/null || \
        echo "*@${__d} default._domainkey.${__d}" >> /etc/opendkim/SigningTable
    done < "$DOVECOT_USERS"
    chown root:opendkim /etc/opendkim/KeyTable /etc/opendkim/SigningTable 2>/dev/null || true
  fi
fi

# ── 7. Postfix: virtual domains → Dovecot LMTP, submission, DKIM milter ─────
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
  # THE missing piece: deliver via Dovecot LMTP (Maildir + sieve + quota),
  # instead of Postfix writing Maildir files directly.
  postconf -e "virtual_transport = lmtp:unix:private/lmtp"
  postconf -e "inet_interfaces = all"
  postconf -e "inet_protocols = ipv4"
  postconf -e "mydestination = localhost.localdomain, localhost, \$myhostname"
  postconf -e "smtpd_sasl_type = dovecot"
  postconf -e "smtpd_sasl_path = private/auth"
  postconf -e "smtpd_sasl_auth_enable = yes"
  postconf -e "smtpd_relay_restrictions = permit_sasl_authenticated, permit_mynetworks, reject_unauth_destination"
  postconf -e "smtpd_recipient_restrictions = permit_sasl_authenticated, permit_mynetworks, reject_unauth_destination"
  postconf -e "mailbox_size_limit = 0"
  postconf -e "virtual_mailbox_limit = 0"
  if [[ -s "$SSL_CRT" ]]; then
    postconf -e "smtpd_tls_cert_file = ${SSL_CRT}"
    postconf -e "smtpd_tls_key_file = ${SSL_KEY}"
    postconf -e "smtpd_tls_security_level = may"
    postconf -e "smtpd_tls_auth_only = no"
  fi
  # DKIM signing milter. Rspamd is NOT wired in by default (the panel's
  # Rspamd toggle chains it BEFORE OpenDKIM when enabled). Default action
  # "accept" guarantees mail keeps flowing even if a milter is down.
  if [[ -f /etc/opendkim.conf ]]; then
    postconf -e "smtpd_milters = inet:127.0.0.1:8891"
    postconf -e "non_smtpd_milters = inet:127.0.0.1:8891"
  fi
  postconf -e "milter_protocol = 6"
  postconf -e "milter_default_action = accept"

  # Purge stale 'dovecot' pipe-transport entries from older setups. Symptom:
  # "connect to transport private/dovecot: No such file or directory" with
  # ALL mail deferred forever — transport_maps overrides virtual_transport
  # per-domain, so an old tutorial entry keeps breaking that domain even
  # after the line above fixes main.cf.
  TMAPS_RAW="$(postconf -h transport_maps 2>/dev/null | tr ',' ' ' || true)"
  for pair in ${TMAPS_RAW}; do
    f="${pair#hash:}"
    if [[ -f "$f" ]] && grep -qiE '^[[:space:]]*[^#[:space:]]+[[:space:]]+dovecot:' "$f"; then
      cp "$f" "${f}.horeki-bak" || true
      sed -i -E '/^[[:space:]]*[^#[:space:]]+[[:space:]]+dovecot:/Id' "$f"
      postmap "$f" 2>/dev/null || true
      echo "Removed stale dovecot transport_maps entries from ${f} (backup: ${f}.horeki-bak)"
    fi
  done

  # Mailbox domains must NOT be in mydestination (local(8) delivery would
  # bypass virtual LMTP). Strip any panel domains found in /etc/dovecot/users.
  if [[ -s "$DOVECOT_USERS" ]]; then
    while IFS= read -r __dom; do
      [[ -z "$__dom" ]] && continue
      CUR_MD="$(postconf -h mydestination 2>/dev/null | tr ',' '\n' | sed 's/^ *//; s/ *$//' | grep -vx "$__dom" | paste -sd ',' - || true)"
      [[ -n "$CUR_MD" ]] && postconf -e "mydestination = ${CUR_MD}" || true
    done < <(cut -d@ -f2 "$DOVECOT_USERS" | sort -u)
  fi

  # Enable submission (587, STARTTLS) + smtps (465, implicit TLS) in master.cf
  python3 - <<'PY'
import re, pathlib
p = pathlib.Path("/etc/postfix/master.cf")
src = p.read_text() if p.exists() else ""

submission = """submission inet n - y - - smtpd
 -o syslog_name=postfix/submission
 -o smtpd_tls_security_level=encrypt
 -o smtpd_sasl_auth_enable=yes
 -o smtpd_sasl_type=dovecot
 -o smtpd_sasl_path=private/auth
 -o smtpd_client_restrictions=permit_sasl_authenticated,reject
 -o milter_macro_daemon_name=ORIGINATING"""

smtps = """smtps inet n - y - - smtpd
 -o syslog_name=postfix/smtps
 -o smtpd_tls_wrappermode=yes
 -o smtpd_sasl_auth_enable=yes
 -o smtpd_sasl_type=dovecot
 -o smtpd_sasl_path=private/auth
 -o smtpd_client_restrictions=permit_sasl_authenticated,reject
 -o milter_macro_daemon_name=ORIGINATING"""

def enable_service(src, name, block):
    if re.search(rf"^{re.escape(name)} inet ", src, re.M):
        return src  # already enabled — leave as-is (idempotent)
    # Replace the commented-out Debian block (service line + its "# -o" lines)
    pat = re.compile(rf"^#\s*{re.escape(name)} inet [^\n]*(?:\n#\s*-o[^\n]*)*", re.M)
    m = pat.search(src)
    if m:
        return src[:m.start()] + block + "\n" + src[m.end():]
    pat2 = re.compile(rf"^#\s*{re.escape(name)} inet .*$", re.M)
    if pat2.search(src):
        return pat2.sub(block, src, count=1)
    return src.rstrip() + "\n" + block + "\n"

src = enable_service(src, "submission", submission)
src = enable_service(src, "smtps", smtps)
p.write_text(src)
print("master.cf: submission(587) + smtps(465) enabled")
PY
  postfix check 2>&1 | head -20 || true
fi

# ── 8. (Re)start services with the new config ───────────────────────────────
systemctl enable --now dovecot >/dev/null 2>&1 || service dovecot restart >/dev/null 2>&1 || true
systemctl enable --now opendkim >/dev/null 2>&1 || service opendkim restart >/dev/null 2>&1 || true
systemctl enable --now rspamd >/dev/null 2>&1 || true
systemctl restart postfix >/dev/null 2>&1 || service postfix restart >/dev/null 2>&1 || true
systemctl restart dovecot >/dev/null 2>&1 || true

# Firewall shortcuts when ufw is active (provider-side port 25 rules are on you)
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  for port in 25 587 465 143 993; do ufw allow "${port}/tcp" >/dev/null 2>&1 || true; done
  echo "ufw: mail ports 25/587/465/143/993 allowed."
fi

# ── 9. Install SnappyMail into /var/www/webmail ─────────────────────────────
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

# SnappyMail talks to the loopback services only (never leaves the host):
# IMAP 127.0.0.1:143 plain (allowed by disable_plaintext_auth=no above) and
# SMTP 127.0.0.1:25 with mailbox-password SASL auth.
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

# ── 10. Inject /webmail/ FastCGI location into the Nginx panel snippet ─────
# Create the snippet if install.sh never did (or it was deleted) — the panel
# server block includes this file, so an empty start is safe and the
# injection below appends the /webmail/ block.
mkdir -p "$(dirname "$NGINX_SNIPPET")"
touch "$NGINX_SNIPPET"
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
  # Ensure panel vhost actually includes the snippet so /webmail/ is served
  if ! nginx -T 2>/dev/null | grep -q "location \^~ /webmail/"; then
    for __site in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
      [[ -f "$__site" ]] || continue
      if grep -qE "proxy_pass[[:space:]]+http://127\.0\.0\.1:300[0-9]|horeki" "$__site" && ! grep -q "horeki-static.conf" "$__site"; then
        cp "$__site" "${__site}.horeki-bak" 2>/dev/null || true
        sed -i '/server_name /a\    include /etc/nginx/snippets/horeki-static.conf;' "$__site" 2>/dev/null || true
      fi
    done
  fi
  nginx -t && (systemctl reload nginx 2>/dev/null || nginx -s reload 2>/dev/null || service nginx restart 2>/dev/null || true)
fi

# ── 11. Smoke tests: listeners + a real local delivery ─────────────────────
echo "── Mail listeners ──"
ss -tln 2>/dev/null | grep -E ':(25|587|465|143|993|8891)[[:space:]]' || echo "(ss unavailable or nothing listening — check: systemctl status postfix dovecot opendkim)"

FIRST_USER=""
[[ -s "$DOVECOT_USERS" ]] && FIRST_USER="$(cut -d: -f1 "$DOVECOT_USERS" | head -1 || true)"
if [[ -n "$FIRST_USER" ]]; then
  TOKEN="horeki-localtest-$(date +%s)"
  printf 'From: postmaster@%s\nTo: %s\nSubject: Horeki local delivery test %s\n\n%s\n' "$MAILNAME" "$FIRST_USER" "$TOKEN" "$TOKEN" | sendmail -t -i >/dev/null 2>&1 || true
  sleep 3
  LU="${FIRST_USER%%@*}"; LD="${FIRST_USER##*@}"
  if grep -rqs "$TOKEN" "${VMAIL_DIR}/${LD}/${LU}/new" "${VMAIL_DIR}/${LD}/${LU}/cur" 2>/dev/null; then
    echo "LOCAL DELIVERY ✓ — test mail reached ${FIRST_USER}'s Maildir via Postfix→LMTP→Dovecot."
  else
    echo "LOCAL DELIVERY ✗ — test mail did NOT arrive. Check: journalctl -u postfix -n 50 --no-pager" >&2
  fi
else
  echo "No mailboxes in ${DOVECOT_USERS} yet — create one in the panel, then re-run this script to smoke-test delivery."
fi

# Retry anything that was stuck behind a previously broken transport and
# report what is still queued (defer reasons: journalctl -u postfix -n 50).
if command -v postqueue >/dev/null 2>&1; then
  postqueue -f >/dev/null 2>&1 || true
  sleep 2
  STUCK="$(postqueue -p 2>/dev/null | grep -cE '^[0-9A-F]{8,}' || true)"
  echo "Mail queue: ${STUCK} entr(ies) still queued — reasons via: journalctl -u postfix -n 50 --no-pager"
fi

cat <<EOF
── Setup complete ──
Next steps (panel → Email page):
  1. Create mailboxes, then push MX / SPF / DKIM / DMARC DNS (1-Click Push).
  2. "Send Test Email" to a Gmail address and confirm it lands (check Spam).
  3. If test mail stays in the queue: your provider blocks outbound port 25 —
     configure the SMTP Relay (Brevo free tier works) in the panel.
Inbound mail needs: MX → mail.<domain> (this server's PUBLIC ip), port 25 open inbound.
EOF
