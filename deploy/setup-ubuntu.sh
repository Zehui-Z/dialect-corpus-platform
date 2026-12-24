#!/usr/bin/env bash
set -euo pipefail

# 适用于 Ubuntu / Debian 服务器的一键初始化与后台常驻部署脚本
# 用法示例（在项目根目录运行）：
#   sudo INIT_ADMIN_PHONE=13800000000 INIT_ADMIN_NAME=总管理员 bash deploy/setup-ubuntu.sh

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_PORT="${PORT:-3001}"
ADMIN_PHONE="${INIT_ADMIN_PHONE:-13700137001}"
ADMIN_NAME="${INIT_ADMIN_NAME:-张管理员}"
SERVICE_NAME="dialect-corpus"

echo "==> 1. 检查 Node.js 版本（需要 Node 22.13+ 或 Node 24）..."
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'parseInt(process.versions.node.split(".")[0], 10)')" -lt 22 ]; then
  echo "正在安装 Node.js 24..."
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> 2. 安装依赖并构建前端生产包..."
cd "$APP_DIR"
npm install
npm run build

echo "==> 3. 配置 systemd 后台常驻服务（纯净模式 SEED_DEMO=false）..."
cat >/etc/systemd/system/${SERVICE_NAME}.service <<EOF
[Unit]
Description=Miluo Dialect Corpus Platform
After=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${APP_PORT}
Environment=SEED_DEMO=false
Environment=INIT_ADMIN_PHONE=${ADMIN_PHONE}
Environment=INIT_ADMIN_NAME=${ADMIN_NAME}
ExecStart=$(command -v node) ${APP_DIR}/server/index.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"

echo ""
echo "=========================================="
echo "部署完成！服务运行在 127.0.0.1:${APP_PORT}"
echo "初始总管理员：${ADMIN_NAME}（${ADMIN_PHONE}）"
echo "查看运行状态：systemctl status ${SERVICE_NAME}"
echo "查看实时日志：journalctl -u ${SERVICE_NAME} -f"
echo ""
echo "下一步（必须）：配置域名与 HTTPS（手机浏览器录音要求 HTTPS）"
echo "推荐安装 Caddy 后复制 deploy/Caddyfile 到 /etc/caddy/Caddyfile 并改成你的域名。"
echo "=========================================="
