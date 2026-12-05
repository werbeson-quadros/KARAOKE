#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd -- "$ROOT"
VENV_DIR="${KARAOKE_VENV:-$ROOT/.venv}"
PYTHON="$VENV_DIR/bin/python"

if [[ ! -x "$PYTHON" ]]; then
  printf 'Execute bash instalar.sh primeiro.\n' >&2
  exit 1
fi
if ! "$PYTHON" -c 'import fastapi, uvicorn, cryptography, qrcode, mutagen, multipart, websockets, yt_dlp, imageio_ffmpeg, faster_whisper'; then
  printf 'Dependencias indisponiveis. Execute bash instalar.sh novamente.\n' >&2
  exit 1
fi

exec "$PYTHON" "$ROOT/servidor/server.py"
