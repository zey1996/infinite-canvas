#!/usr/bin/env bash

# 独立进程组便于退出时清理 npm 及其子进程，兼容 macOS 自带 Bash。
set -m
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)" || exit 1
pids=()

cleanup() {
    trap - CHLD
    for pid in "${pids[@]}"; do
        kill -TERM -- "-$pid" 2>/dev/null || true
    done
    wait "${pids[@]}" 2>/dev/null || true
}

check_children() {
    local pid status
    for pid in "${pids[@]}"; do
        if ! kill -0 "$pid" 2>/dev/null; then
            wait "$pid"
            status=$?
            exit "$status"
        fi
    done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for directory in web canvas-agent; do
    echo "正在启动 $directory…"
    (cd "$root/$directory" && exec npm run dev) &
    pids+=("$!")
done

trap check_children CHLD
check_children
wait "${pids[@]}"
