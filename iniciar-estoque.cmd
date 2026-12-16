@echo off
title Estoque
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js nao encontrado neste computador.
  echo Instale a versao LTS em https://nodejs.org e tente novamente.
  echo.
  pause
  exit /b 1
)

node server.js
echo.
echo O servidor foi encerrado.
pause
