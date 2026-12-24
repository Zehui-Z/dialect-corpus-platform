# 服务器上线部署指南（小白一步步版）

本平台为单进程 Node.js 全栈服务，**不需要安装 MySQL、Redis 或 Docker**，数据自动存在 SQLite 文件，音频自动按目录落盘。

---

## 准备条件
1. 一台 Linux 云服务器（推荐 **Ubuntu 22.04 / 24.04**，2 核 2G 起步，开放 `80` 和 `443` 端口）。
2. 一个已解析到服务器公网 IP 的**域名**（手机浏览器调用麦克风强制要求 `https://`，不能只用 `http://IP`）。

---

## 第一步：登录服务器并拉取代码

```bash
git clone https://github.com/Zehui-Z/dialect-corpus-platform.git
cd dialect-corpus-platform
```

---

## 第二步：一键安装 Node 24、构建并后台常驻运行

把下面的手机号和姓名换成你自己的总管理员信息，直接运行：

```bash
sudo INIT_ADMIN_PHONE=你的11位手机号 INIT_ADMIN_NAME=你的姓名 bash deploy/setup-ubuntu.sh
```

脚本会自动完成：
- 安装 Node.js 24
- 安装依赖并构建生产版前端（生产版自动隐藏「模拟录音体验」，防止录制人误触上传假音频）
- 以纯净模式（`SEED_DEMO=false`，无任何演示假录制人）启动后台服务并设置开机自启
- 自动加载 [server/corpus/ML0001_首批50条.txt](server/corpus/ML0001_首批50条.txt) 全部 50 条语料

检查是否运行成功：
```bash
systemctl status dialect-corpus
```

---

## 第三步：配置 HTTPS（推荐使用 Caddy，3 分钟自动拿免费证书）

1. 安装 Caddy（Ubuntu/Debian）：
```bash
sudo apt-get update
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

2. 编辑 Caddy 配置（把 `your-domain.com` 换成你的域名）：
```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

> 如果服务器已经装了 Nginx，改用 `deploy/nginx.conf.example` 参考配置即可（注意保留 `client_max_body_size 25M` 和 SSE 接口的 `proxy_buffering off`）。

完成后，用手机或电脑访问 `https://你的域名`：
- 根地址 `https://你的域名/`：管理员登录后台，生成录制人专属链接；
- 发给录制人的链接形如 `https://你的域名/c/xxxxxxxx`：手机微信/Safari/Chrome 点开直接授权麦克风即可真录，录完电脑管理端秒级同步。

---

## 日常运维：加新语料、备份与导出音频

### 1. 追加第二批 / 第三批语料
把新的 `.txt` 语料文件（保持同样的 `编号|问/述|普/口/俗|文本|释义` 格式）放到 `server/corpus/` 目录，然后重启服务：
```bash
sudo systemctl restart dialect-corpus
```
新语料会自动追加，原有录制进度和音频完全保留。

### 2. 导出录好的音频与数据库备份
- 数据库文件：`server/data/dialect.db`
- 所有真实音频：`server/storage/recordings/{片区编码 ML/CL/HB}/{录制人ID}_{姓名}/{句子ID}_v{版本}.{ext}`

打包下载备份示例：
```bash
tar -czvf dialect-backup-$(date +%Y%m%d).tar.gz server/data server/storage
```
