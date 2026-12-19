#!/bin/sh
# All values arrive as separate arguments from the provider's fixed launcher.
# Do not add eval or construct shell program text from the role instructions.
set -eu
if [ "$#" -lt 4 ] || [ "$#" -gt 7 ]; then
  exit 1
fi
handmux_node="$1"
handmux_setup="$2"
shift 2
"$handmux_node" "$handmux_setup"
# Keep the original pane PID and native stdin/stdout/stderr, including Ctrl-C.
exec "$@"
