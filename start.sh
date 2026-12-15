#!/usr/bin/env bash
set -e
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
# 1.0 的 CLI 同时提供工作台界面、本地服务和 MCP。
exec pnpm dev "$@"
