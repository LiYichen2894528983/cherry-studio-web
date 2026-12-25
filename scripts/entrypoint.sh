#!/usr/bin/env bash
set -euo pipefail
umask 077
ulimit -c 0
export XDG_CONFIG_HOME=/data/config XDG_DATA_HOME=/data/local XDG_CACHE_HOME=/data/cache XDG_RUNTIME_DIR=/data/runtime
mkdir -p "$CHERRY_PROFILE" "$XDG_RUNTIME_DIR"
flags=(--disable-gpu --disable-dev-shm-usage "--user-data-dir=$CHERRY_PROFILE")
if [[ "${CHERRY_ELECTRON_SANDBOX:-0}" == '0' ]]; then flags+=(--no-sandbox); fi
exec dbus-run-session -- xvfb-run -a -s '-screen 0 1280x800x24 -nolisten tcp' /opt/cherry/CherryStudio "${flags[@]}"
