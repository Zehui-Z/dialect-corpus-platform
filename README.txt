汨罗方言采集平台 | 阿里云 ECS 单机部署
适用 Linux x86_64，Docker Engine 与 Compose V2。首次构建要能访问 Docker 镜像仓库和 Python 软件源。无需在服务器上单独安装 Node、Python 或数据库。

1. 将已准备好的域名解析到服务器公网 IP。安全组和防火墙允许 TCP 80、443，确认这两个端口没有被其他网站占用。应用的 3001 端口仅容器内部使用。
2. 把 miluo-aliyun.zip 上传到服务器的非网站目录。在压缩包所在目录执行

    unzip miluo-aliyun.zip
    cd miluo-aliyun
    bash deploy.sh

   输入域名和主管理员手机号。配置保存在 .env。首次启动新建 15 个分管理员和 10 万条语料。不要把此目录配置成静态网站。
3. 打开 https://你的域名/admin ，点「主管理员登录」，输入初始化手机号，点「获取验证码」。在同一目录执行

    bash code.sh

   将显示的六位码交给主管理员本人，五分钟内使用。未接入短信。重启后需重新获取。当前浏览器可记住登录 90 天，在共用电脑请点姓名，选择「退出并忘记此设备」。
4. 在「分管理员信息」中修改姓名。把「管理员登录信息」逐人私发，把「复制录音邀请」发给录音人。分管理员只使用自己的四位码。新安装会生成全新的登录码和录音链接，旧链接不通用。
5. 用手机通过 HTTPS 测试一条录音并试听、审核。静音和人声不足会提示重录。系统不自动判断是否为汨罗话。

维护
查看状态　docker compose ps
排查启动、域名与证书　docker compose logs --tail=100 web app
暂停　docker compose stop
继续　docker compose start
更新　保留 .env，在同一目录更新文件后运行 bash deploy.sh。首次手机号仅用于新建数据库，修改 .env 不会重置已有账号。
数据库、登录码和录音保存在持久卷 miluo_recordings 的 data、storage 目录。不要执行 docker compose down -v 或删除数据卷。备份应存放在非公开的受控位置。升级前在部署目录执行

    umask 077
    docker compose stop
    docker compose run --rm --no-deps -T app tar -C /persist -czf - . > "../miluo-$(date +%Y%m%d-%H%M%S).tar.gz"
    docker compose start

部署包不含本地数据库、录音、个人资料或真实登录凭证。四位码可重复使用，请限制管理入口的访问范围并妥善保管登录信息。
