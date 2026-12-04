@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .venv\Scripts\activate.bat (
  echo Rode o instalar.bat primeiro.
  pause
  exit /b 1
)
call .venv\Scripts\activate.bat || (echo Falha ao ativar o ambiente virtual. & pause & exit /b 1)

rem instala pacotes que entraram em versoes novas (celular, QR code, tags do MP3)
python -c "import cryptography, qrcode, mutagen, websockets, yt_dlp, imageio_ffmpeg, faster_whisper" 2>nul || (
  echo Atualizando dependencias...
  python -m pip install -r requirements.txt || (echo Falha ao atualizar dependencias. & pause & exit /b 1)
)

python servidor\server.py
pause
