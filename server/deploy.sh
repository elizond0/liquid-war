#!/bin/sh
# 一键部署脚本（在 NAS / 任意有 Docker 的 Linux 主机上运行）
# 前置：已安装 docker + docker compose；已准备 .env（含 CLOUDFLARE_TUNNEL_TOKEN）
set -eu
cd "$(dirname "$0")"

echo '[LW] 检查 docker'
docker --version
docker compose version

if [ ! -f .env ]; then
  echo '[LW] 缺少 .env，请先创建并写入 CLOUDFLARE_TUNNEL_TOKEN=xxx'
  exit 1
fi

echo '[LW] 构建并启动服务'
docker compose up -d --build

echo '[LW] 等待服务就绪'
sleep 3
curl -fsS http://127.0.0.1:8789/health || { echo '[LW] 健康检查失败'; exit 1; }

echo '[LW] 部署完成。公网地址见 Cloudflare 控制台的隧道 Public Hostname。'
