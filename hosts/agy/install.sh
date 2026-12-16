#!/usr/bin/env bash
# AGY 专用一键安装与升级脚本（macOS Bash 3.2+ 兼容，不读取 stdin）。
set -euo pipefail

REPO="${TWR_REPO:-https://github.com/liyangink/team-work-runtime.git}"
REF="${TWR_REF:-main}"
RUNTIME_DIR="${TWR_RUNTIME_DIR:-$HOME/.team-work/runtime}"
TARGET_DIR="${TWR_AGY_TARGET:-}"
CREATED_RUNTIME_DIR=0

print_usage() {
  cat <<'EOF'
用法：install.sh [选项]

从 Git 源安装或升级 AGY 专用 Team-Work Runtime，并挂载 AGY 插件目录与自包含 mcp_config.json。

选项：
  --repo <url>           Git 仓库地址（默认：https://github.com/liyangink/team-work-runtime.git，可用 TWR_REPO 覆盖）
  --ref <branch|tag>     分支或标签（默认：main，可用 TWR_REF 覆盖）
  --runtime-dir <dir>    源码检出目录（默认：~/.team-work/runtime，可用 TWR_RUNTIME_DIR 覆盖）
  --target <dir>         AGY 插件挂载目录（默认：~/.gemini/config/plugins/team-work-runtime，可用 TWR_AGY_TARGET 覆盖）
  -h, --help             显示本帮助信息
EOF
}

die() {
  printf 'AGY 一键安装失败：%s\n' "$1" >&2
  exit 1
}

cleanup() {
  if [ "$CREATED_RUNTIME_DIR" -eq 1 ] && [ -n "$RUNTIME_DIR" ] && [ -d "$RUNTIME_DIR" ]; then
    rm -rf "$RUNTIME_DIR"
  fi
}

trap cleanup ERR

require_value() {
  if [ "$#" -lt 2 ] || [ -z "$2" ] || [[ "$2" == -* ]]; then
    die "选项 $1 缺少有效参数值"
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      print_usage
      exit 0
      ;;
    --repo)
      require_value "$@"
      REPO="$2"
      shift 2
      ;;
    --repo=*)
      REPO="${1#--repo=}"
      [ -n "$REPO" ] || die "选项 --repo= 缺少参数值"
      shift
      ;;
    --ref)
      require_value "$@"
      REF="$2"
      shift 2
      ;;
    --ref=*)
      REF="${1#--ref=}"
      [ -n "$REF" ] || die "选项 --ref= 缺少参数值"
      shift
      ;;
    --runtime-dir)
      require_value "$@"
      RUNTIME_DIR="$2"
      shift 2
      ;;
    --runtime-dir=*)
      RUNTIME_DIR="${1#--runtime-dir=}"
      [ -n "$RUNTIME_DIR" ] || die "选项 --runtime-dir= 缺少参数值"
      shift
      ;;
    --target)
      require_value "$@"
      TARGET_DIR="$2"
      shift 2
      ;;
    --target=*)
      TARGET_DIR="${1#--target=}"
      [ -n "$TARGET_DIR" ] || die "选项 --target= 缺少参数值"
      shift
      ;;
    *)
      die "未知参数：$1（使用 --help 查看用法）"
      ;;
  esac
done

[ -n "$REPO" ] || die "仓库地址不能为空"
[ -n "$REF" ] || die "分支或标签不能为空"
[ -n "$RUNTIME_DIR" ] || die "运行时目录不能为空"

command -v git >/dev/null 2>&1 || die "未检测到 git，请先安装 Git"
command -v node >/dev/null 2>&1 || die "未检测到 node，请先安装 Node.js >= 18"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || printf '0')"
if [ "$NODE_MAJOR" -lt 18 ] 2>/dev/null; then
  die "当前 Node.js 版本过低（需 >= 18），当前主版本：$NODE_MAJOR"
fi

if [ ! -e "$RUNTIME_DIR" ] && [ ! -L "$RUNTIME_DIR" ]; then
  CREATED_RUNTIME_DIR=1
  mkdir -p "$RUNTIME_DIR"
  git -C "$RUNTIME_DIR" init -q
  git -C "$RUNTIME_DIR" remote add origin "$REPO"
  git -C "$RUNTIME_DIR" fetch --depth 1 origin "$REF"
  git -C "$RUNTIME_DIR" checkout -q --detach FETCH_HEAD
  CREATED_RUNTIME_DIR=0
else
  if [ ! -d "$RUNTIME_DIR/.git" ]; then
    die "目标目录已存在但不是 Git 仓库，拒绝覆盖：$RUNTIME_DIR"
  fi
  if [ -n "$(git -C "$RUNTIME_DIR" status --porcelain)" ]; then
    die "运行时目录存在未提交本地改动，请先清理或通过 --runtime-dir 指定新路径：$RUNTIME_DIR"
  fi
  if git -C "$RUNTIME_DIR" remote get-url origin >/dev/null 2>&1; then
    git -C "$RUNTIME_DIR" remote set-url origin "$REPO"
  else
    git -C "$RUNTIME_DIR" remote add origin "$REPO"
  fi
  git -C "$RUNTIME_DIR" fetch --depth 1 origin "$REF"
  git -C "$RUNTIME_DIR" checkout -q --detach FETCH_HEAD
fi

INSTALL_MJS="$RUNTIME_DIR/hosts/agy/install.mjs"
[ -f "$INSTALL_MJS" ] || die "检出源码缺少 AGY 安装入口：$INSTALL_MJS"

COMMIT_SHA="$(git -C "$RUNTIME_DIR" rev-parse --short HEAD)"
printf '已同步 AGY 运行时：源=%s，引用=%s，提交=%s，目录=%s\n' "$REPO" "$REF" "$COMMIT_SHA" "$RUNTIME_DIR"

if [ -n "$TARGET_DIR" ]; then
  node "$INSTALL_MJS" --target "$TARGET_DIR"
else
  node "$INSTALL_MJS"
fi
