@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title Instalador do Sistema de Estoque - Cliente

:: ================================================================
::  INSTALADOR DO SISTEMA DE ESTOQUE (rede local, sem nuvem)
::  Executa como Administrador.
::  Instala Node.js se necessario e configura o servidor.
:: ================================================================

:: Verifica se esta rodando como administrador
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo ERRO: Este instalador precisa ser executado como Administrador.
    echo.
    echo Feche esta janela.
    echo Clique com o botao direito sobre "instalar-cliente.bat" e escolha
    echo "Executar como administrador".
    echo.
    pause
    exit /b 1
)

echo ========================================
echo  INSTALADOR DO SISTEMA DE ESTOQUE
echo ========================================
echo.

:: Pasta onde este arquivo esta (projeto do Estoque)
set "PROJETO=%~dp0"
if not exist "%PROJETO%server.js" (
    echo ERRO: Nao encontrei o arquivo server.js nesta pasta.
    echo       Coloque este .bat na raiz da pasta do Estoque.
    echo.
    pause
    exit /b 1
)

:: -----------------------------------------------------------
:: 1. Verifica se o Node.js esta instalado
:: -----------------------------------------------------------
echo [1/4] Verificando Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo Node.js nao encontrado. Tentando instalar automaticamente...
    set "NODE_MSI=%TEMP%\node-setup.msi"
    set "NODE_URL=https://nodejs.org/dist/v22.13.0/node-v22.13.0-x64.msi"

    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
        "$client = New-Object System.Net.WebClient; " ^
        "$client.DownloadFile('%NODE_URL%', '%NODE_MSI%');"

    if exist "%NODE_MSI%" (
        echo Instalando Node.js (isso pode demorar um pouco)...
        msiexec /i "%NODE_MSI%" /quiet /norestart
        if %errorlevel% neq 0 (
            echo ERRO: Falha ao instalar o Node.js automaticamente.
            echo       Instale manualmente em https://nodejs.org/ e rode este instalador novamente.
            pause
            exit /b 1
        )
    ) else (
        echo ERRO: Nao foi possivel baixar o Node.js.
        echo       Verifique sua conexao com a internet e tente novamente.
        echo       Ou instale manualmente em https://nodejs.org/ e rode este instalador novamente.
        pause
        exit /b 1
    )
)

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo ERRO: Node.js nao foi instalado corretamente.
    echo       Reinicie o computador e rode este instalador novamente.
    pause
    exit /b 1
)

echo Node.js OK: ^>^> %~dp0
for /f "tokens=*" %%v in ('node --version') do echo Versao: %%v
echo.

:: -----------------------------------------------------------
:: 2. Configura o servidor como tarefa do Windows
:: -----------------------------------------------------------
echo [2/4] Configurando servidor do Windows (tarefa agendada + firewall)...
powershell -ExecutionPolicy Bypass -File "%PROJETO%\scripts\instalar-servidor.ps1"
if %errorlevel% neq 0 (
    echo AVISO: O script de configuracao encontrou um problema.
    echo        O servidor pode ainda funcionar se voce iniciar manualmente.
    echo.
)

:: -----------------------------------------------------------
:: 3. Inicia o servidor (caso a tarefa nao tenha subido ainda)
:: -----------------------------------------------------------
echo [3/4] Iniciando o servidor...
start "" cmd /c "cd /d "%PROJETO%" && npm start"

:: -----------------------------------------------------------
:: 4. Verifica a rede (IP, firewall, acesso)
:: -----------------------------------------------------------
echo [4/4] Verificando a rede...
powershell -ExecutionPolicy Bypass -File "%PROJETO%\scripts\verificar-rede.ps1"
echo.

:: -----------------------------------------------------------
:: 5. Pronto
:: -----------------------------------------------------------
echo [5/5] Concluido!
echo.
echo O servidor de estoque esta sendo iniciado.
echo Aguarde alguns segundos e abra o navegador em:
echo   Neste computador:  http://localhost:3000
echo   Outros PCs na rede: http://IP-DO-SERVIDOR:3000
echo.
echo Exemplo: http://192.168.1.50:3000
echo.
echo Todos os computadores devem estar na mesma rede local (Wi-Fi ou cabo).
echo Nao e necessaria internet.
echo.
set /p abrir="Abrir o navegador agora neste computador? (S/N): "
if /i "%abrir%"=="s" start http://localhost:3000
echo.
echo Mantenha o computador ligado enquanto outras pessoas usarem o estoque.
echo.
pause
