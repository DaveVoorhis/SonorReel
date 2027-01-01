#!/usr/bin/env bash
set -euo pipefail

SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"

for dir in /opt/homebrew/bin /usr/local/bin; do
  if [ -d "$dir" ] && [[ ":$PATH:" != *":$dir:"* ]]; then
    PATH="$dir:$PATH"
  fi
done
export PATH

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (v20+) is required to launch SonorReel, but 'node' was not found on PATH." >&2
  echo "Install Node.js from https://nodejs.org/ and try again." >&2
  exit 1
fi

exec node "$SCRIPT_DIR/scripts/launch.mjs" "$@"
