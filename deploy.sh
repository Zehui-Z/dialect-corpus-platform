#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
docker compose version >/dev/null || { echo '请先安装 Docker 和 Docker Compose V2。'; exit 1; }
docker info >/dev/null || { echo '请检查 Docker 服务和当前账号的使用权限。'; exit 1; }
if [[ ! -f .env ]]; then
  read -rp '网站域名（例如 voice.example.com，不带 https://）∶ ' domain
  domain=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')
  [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$ ]] || { echo '域名格式不正确。'; exit 1; }
  read -rp '主管理员首次登录手机号（11 位）∶ ' phone
  [[ "$phone" =~ ^1[0-9]{10}$ ]] || { echo '手机号格式不正确。'; exit 1; }
  printf 'DOMAIN=%s\nINIT_ADMIN_PHONE=%s\n' "$domain" "$phone" > .env
fi
unset DOMAIN INIT_ADMIN_PHONE
docker compose config --quiet
docker compose up -d --build
docker compose ps
echo "管理入口 https://$(sed -n 's/^DOMAIN=//p' .env)/admin"
echo '请等待 HTTPS 证书签发。点击「主管理员登录」并获取验证码后，执行 bash code.sh 查看。'
