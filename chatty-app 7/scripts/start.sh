#!/usr/bin/env bash
set -euo pipefail

export DATA_DIR="${DATA_DIR:-/tmp/chatty-data}"
mkdir -p "$DATA_DIR"
DATABASE_PATH="$DATA_DIR/chatty.sqlite"

if [[ "${NODE_ENV:-development}" == "production" ]]; then
  : "${LITESTREAM_REPLICA_URL:?Set LITESTREAM_REPLICA_URL in Render}"
  : "${AWS_ACCESS_KEY_ID:?Set AWS_ACCESS_KEY_ID in Render}"
  : "${AWS_SECRET_ACCESS_KEY:?Set AWS_SECRET_ACCESS_KEY in Render}"
  if [[ ! -x .bin/litestream ]]; then
    echo "Litestream is missing. Check the Render build logs." >&2
    exit 1
  fi
  exec ./.bin/litestream replicate -restore-if-db-not-exists -exec "node server.js" "$DATABASE_PATH" "$LITESTREAM_REPLICA_URL"
fi

exec node server.js
