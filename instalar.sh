#!/usr/bin/env bash
# Dependencias Python instaladas somente no ambiente virtual do projeto.
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd -- "$ROOT"

ajuda() {
  cat <<'EOF'
Uso: bash instalar.sh [--python /caminho/python3.12]

Instala o Karaokê Stage no Linux com processamento por CPU.
Requer Python 3.10, 3.11 ou 3.12 de 64 bits e suporte a venv.
Use PYTHON_BIN para selecionar Python ou KARAOKE_VENV para outro ambiente virtual.
Execute sem sudo. Os modelos de IA serão baixados no primeiro uso.
EOF
}

PYTHON_BIN="${PYTHON_BIN:-}"
while (($#)); do
  case "$1" in
    --python)
      if (($# < 2)); then
        printf 'Informe o executavel depois de --python.\n' >&2
        exit 2
      fi
      PYTHON_BIN="$2"
      shift 2
      ;;
    -h|--help) ajuda; exit 0 ;;
    *) printf 'Opcao desconhecida: %s\n' "$1" >&2; ajuda; exit 2 ;;
  esac
done

if [[ "$(uname -s)" != Linux ]]; then
  printf 'Este instalador e para Linux. No Windows, use instalar.bat.\n' >&2
  exit 1
fi

python_compativel() {
  "$1" -c 'import sys, struct; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 12) and struct.calcsize("P") == 8 else 1)' >/dev/null 2>&1
}

if [[ -z "$PYTHON_BIN" ]]; then
  for candidato in python3.12 python3.11 python3.10 python3; do
    if command -v "$candidato" >/dev/null 2>&1 && python_compativel "$candidato"; then
      PYTHON_BIN="$candidato"
      break
    fi
  done
fi
if [[ -z "$PYTHON_BIN" ]] || ! python_compativel "$PYTHON_BIN"; then
  printf 'Instale Python 3.10, 3.11 ou 3.12 de 64 bits. Recomendado: 3.12.\n' >&2
  printf 'Depois use: bash instalar.sh --python /caminho/python3.12\n' >&2
  exit 1
fi

VENV_DIR="${KARAOKE_VENV:-$ROOT/.venv}"
if [[ -e "$VENV_DIR" && ! -x "$VENV_DIR/bin/python" ]]; then
  printf 'A pasta %s ja existe, mas nao e um ambiente virtual Linux valido.\n' "$VENV_DIR" >&2
  printf 'Nao copie a .venv do Windows. Escolha outra com KARAOKE_VENV=.venv-linux.\n' >&2
  exit 1
fi

if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  printf 'Criando ambiente virtual com %s...\n' "$PYTHON_BIN"
  if ! "$PYTHON_BIN" -m venv "$VENV_DIR"; then
    printf 'Falha ao criar o ambiente. Instale o suporte venv do Python selecionado.\n' >&2
    printf 'No Ubuntu/Debian, o pacote costuma ser python3-venv ou python3.12-venv.\n' >&2
    exit 1
  fi
fi

PYTHON="$VENV_DIR/bin/python"
if ! python_compativel "$PYTHON"; then
  printf 'O Python do ambiente existente e incompativel; selecione outro KARAOKE_VENV.\n' >&2
  exit 1
fi

trap 'printf "\nInstalacao interrompida na linha %s. Confira o erro acima e execute novamente.\n" "$LINENO" >&2' ERR
"$PYTHON" -m pip install --upgrade pip
# Evita que uma instalacao nova baixe bibliotecas CUDA em computadores sem GPU.
# Em ambientes existentes, as versoes ja instaladas continuam sendo respeitadas.
"$PYTHON" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
"$PYTHON" -m pip install -r "$ROOT/requirements.txt"
"$PYTHON" -m pip check
"$PYTHON" -c 'import torch, torchaudio, demucs, librosa, soundfile, fastapi, uvicorn, multipart, cryptography, qrcode, mutagen, yt_dlp, imageio_ffmpeg, faster_whisper'

if ! command -v node >/dev/null 2>&1 && ! command -v deno >/dev/null 2>&1; then
  printf '\nPara buscar no YouTube, instale tambem Node.js 22+ ou Deno.\n'
fi
printf '\nInstalacao concluida. Para jogar, execute: bash iniciar.sh\n'
