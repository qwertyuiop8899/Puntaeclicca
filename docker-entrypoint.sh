#!/bin/sh
# Runs the server as PUID:PGID so files in the /data volume stay owned by the host user.
set -e
if [ "$(id -u)" = 0 ]; then
  mkdir -p "$DATA_DIR"
  find "$DATA_DIR" \( ! -user "$PUID" -o ! -group "$PGID" \) -exec chown -h "$PUID:$PGID" {} +
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
