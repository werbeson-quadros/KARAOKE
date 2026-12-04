@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   KARAOKE STAGE - instalacao
echo ============================================
echo.

where py >nul 2>nul
if %errorlevel%==0 (
  set PY=py -3
  for %%V in (3.10 3.11 3.12) do (
    py -%%V -c "import sys" >nul 2>nul && set PY=py -%%V
  )
) else (
  where python >nul 2>nul || (
    echo Python nao encontrado. Instale o Python 3.10, 3.11 ou 3.12 em https://www.python.org/downloads/
    echo e marque a opcao "Add Python to PATH".
    pause
    exit /b 1
  )
  set PY=python
)

%PY% -c "import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 12) else 1)" || (
  echo Use Python 3.10, 3.11 ou 3.12. Recomendado: Python 3.12 de 64 bits.
  pause
  exit /b 1
)

if not exist .venv\Scripts\python.exe (
  echo Criando ambiente virtual...
  %PY% -m venv .venv || (echo Falha ao criar o ambiente virtual. & pause & exit /b 1)
)
call .venv\Scripts\activate.bat || (echo Falha ao ativar o ambiente virtual. & pause & exit /b 1)
python -m pip install --upgrade pip || (echo Falha ao atualizar pip. & pause & exit /b 1)

echo.
set /p GPU=Voce tem placa de video NVIDIA e quer usar a GPU (muito mais rapido)? [s/N]
if /i "%GPU%"=="s" (
  python -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu126 || (echo Falha ao instalar suporte NVIDIA. & pause & exit /b 1)
)

python -m pip install -r requirements.txt || (echo Falha ao instalar dependencias. & pause & exit /b 1)

echo.
echo A transcricao automatica da letra esta incluida para musicas sem legenda.
where node >nul 2>nul || where deno >nul 2>nul || echo Para buscar no YouTube, instale tambem Node.js 22 ou superior.

echo.
echo Instalacao concluida! Rode o iniciar.bat para jogar.
pause
