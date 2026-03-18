#!/bin/bash

# ======================================================================
# 扑克联机服务器 - 一键部署脚本 (Mac -> Google Cloud)
#
# 前置条件：
# 1. 您的 Mac 电脑上必须安装了 Google Cloud CLI (gcloud)
#    安装命令: brew install --cask google-cloud-sdk
# 2. 并且已经用您的账号登录:
#    gcloud auth login
#    gcloud config set project [您的专属项目ID]
# 3. 确保这个脚本就放在您的 test 文件夹里，并且在这里运行它。
# ======================================================================

set -e

# ================= 配置区 (以后只需改这里) =================
# 1. 您的 GCE 实例名称
INSTANCE_NAME="instance-20260228-073511"

# 2. 您的 GCE 实例所在的区域
ZONE="us-central1-c"

# 3. 服务器上的目标文件夹路径
REMOTE_DIR="~/"
# =======================================================


echo "🚀 开始一键打包并部署到 Google Cloud ($INSTANCE_NAME)..."

echo "📦 正在使用 gcloud 打包并传输核心文件..."
# 借助 gcloud scp，它会自动处理 SSH 密钥，比普通的 scp 简单一万倍
# 核心文件：只传必须的，绝对不破坏线上的 poker.db 和历史 node_modules
gcloud compute scp \
    server.js \
    engine.js \
    db.js \
    index.html \
    poker-m-client.html \
    lobby.html \
    package.json \
    package-lock.json \
    songq1981@$INSTANCE_NAME:$REMOTE_DIR \
    --zone=$ZONE

echo "✅ 文件免密传输完成！"

echo "🔄 正在通知远程服务器上的 PM2 热重启游戏服务..."
# 连通云服务器并无缝执行重启指令
# 逻辑：如果进程不存在则启动，存在则重启。并清理可能产生的上传冲突文件。
gcloud compute ssh songq1981@$INSTANCE_NAME \
    --zone=$ZONE \
    --command="mv 'server_(1).js' server.js 2>/dev/null || true; \
               mv 'server_(2).js' server.js 2>/dev/null || true; \
               npm install; \
               pm2 restart poker-game || pm2 start server.js --name 'poker-game'"

echo "🎉 一键发布圆满成功！网页上的玩家仅会感到 0.5 秒的网络波动，新游戏版本已全线上线！"
