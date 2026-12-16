param(
  [switch]$Remover,
  [switch]$DryRun,
  [switch]$RedePrivada,
  [switch]$SemFirewall,
  [string]$BackupCopyDir = '',
  [string]$DataDir = '',
  [Nullable[int]]$Port = $null
)

# Instala/remove o servidor do Estoque no Windows:
#  - Tarefa Agendada "Estoque" (inicia com o Windows, reinicia se cair, roda como SYSTEM)
#  - Inicializador executar-servidor-tarefa.cmd com as variaveis de ambiente da tarefa
#  - Regra de firewall TCP para os perfis Privado e Dominio
#  - Opcionalmente grava ESTOQUE_BACKUP_COPY_DIR / ESTOQUE_DATA_DIR / PORT nas variaveis da maquina
#
# Uso (como Administrador):
#   powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -BackupCopyDir "D:\Backups\Estoque"
#   powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -RedePrivada
#   powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -Remover
#   ... -DryRun  (mostra o que seria feito, sem alterar o sistema)

$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$ServerJs = Join-Path $ProjectDir 'server.js'
$Launcher = Join-Path $ProjectDir 'executar-servidor-tarefa.cmd'
$TaskName = 'Estoque'

if ($null -ne $Port) { $EffectivePort = [int]$Port }
elseif ([Environment]::GetEnvironmentVariable('PORT', 'Machine')) { $EffectivePort = [int][Environment]::GetEnvironmentVariable('PORT', 'Machine') }
elseif ($env:PORT) { $EffectivePort = [int]$env:PORT }
else { $EffectivePort = 3000 }
$RuleName = "Estoque (TCP $EffectivePort)"

function Write-Step([string]$Message) {
  Write-Host ("  " + $Message)
}

function Test-IsAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function ConvertTo-BatchLiteral([string]$Value) {
  return $Value.Replace('%', '%%')
}

if (-not $DryRun -and -not (Test-IsAdmin)) {
  Write-Host ""
  Write-Host "  Execute este script em um PowerShell como Administrador." -ForegroundColor Red
  Write-Host "  (Clique com o botao direito em PowerShell > Executar como administrador)" -ForegroundColor Red
  Write-Host ""
  exit 1
}

if ($Remover) {
  Write-Step "Removendo tarefa agendada '$TaskName'..."
  if (-not $DryRun) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
      Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      Write-Step "Tarefa removida."
    } else {
      Write-Step "Tarefa nao encontrada."
    }
    $rule = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
    if ($rule) {
      Remove-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
      Write-Step "Regra de firewall '$RuleName' removida."
    }
    if (Test-Path $Launcher) {
      Remove-Item -Path $Launcher -Force -ErrorAction SilentlyContinue
      Write-Step "Inicializador removido: $Launcher"
    }
  } else {
    Write-Step "[DryRun] Stop-ScheduledTask / Unregister-ScheduledTask '$TaskName'"
    Write-Step "[DryRun] Remove-NetFirewallRule '$RuleName'"
    Write-Step "[DryRun] Remove-Item '$Launcher'"
  }
  Write-Host ""
  Write-Host "  Observacao: variaveis de ambiente da maquina e backups nao foram alterados."
  Write-Host ""
  exit 0
}

Write-Host ""
Write-Host "  Instalando o Estoque como servidor automatico do Windows"
Write-Host ""
Write-Step "Porta: $EffectivePort"

if (-not (Test-Path $ServerJs)) {
  Write-Host "  ERRO: server.js nao encontrado em $ServerJs" -ForegroundColor Red
  exit 1
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "  ERRO: Node.js nao encontrado no PATH. Instale a versao LTS e tente novamente." -ForegroundColor Red
  exit 1
}
$nodeExe = $nodeCmd.Source
$nodeVersion = (& node --version 2>$null)
Write-Step "Node.js: $nodeExe ($nodeVersion)"

# Valores efetivos para a tarefa (parametro > maquina > ambiente atual)
if ($DataDir) {
  $EffectiveDataDir = [System.IO.Path]::GetFullPath($DataDir)
} elseif ([Environment]::GetEnvironmentVariable('ESTOQUE_DATA_DIR', 'Machine')) {
  $EffectiveDataDir = [Environment]::GetEnvironmentVariable('ESTOQUE_DATA_DIR', 'Machine')
} elseif ($env:ESTOQUE_DATA_DIR) {
  $EffectiveDataDir = $env:ESTOQUE_DATA_DIR
} else {
  $EffectiveDataDir = ''
}

if ($BackupCopyDir) {
  $EffectiveCopyDir = [System.IO.Path]::GetFullPath($BackupCopyDir)
} elseif ([Environment]::GetEnvironmentVariable('ESTOQUE_BACKUP_COPY_DIR', 'Machine')) {
  $EffectiveCopyDir = [Environment]::GetEnvironmentVariable('ESTOQUE_BACKUP_COPY_DIR', 'Machine')
} elseif ($env:ESTOQUE_BACKUP_COPY_DIR) {
  $EffectiveCopyDir = $env:ESTOQUE_BACKUP_COPY_DIR
} else {
  $EffectiveCopyDir = ''
}

# Variaveis de ambiente da maquina (usadas tambem em execucoes manuais)
$dryPrefix = if ($DryRun) { '[DryRun] ' } else { '' }
if ($null -ne $Port) {
  Write-Step "${dryPrefix}Variavel de ambiente da maquina PORT=$EffectivePort"
  if (-not $DryRun) { [Environment]::SetEnvironmentVariable('PORT', [string]$EffectivePort, 'Machine') }
}
if ($DataDir -and $EffectiveDataDir) {
  Write-Step "${dryPrefix}Variavel de ambiente da maquina ESTOQUE_DATA_DIR=$EffectiveDataDir"
  if (-not $DryRun) { [Environment]::SetEnvironmentVariable('ESTOQUE_DATA_DIR', $EffectiveDataDir, 'Machine') }
}
if ($BackupCopyDir -and $EffectiveCopyDir) {
  Write-Step "${dryPrefix}Variavel de ambiente da maquina ESTOQUE_BACKUP_COPY_DIR=$EffectiveCopyDir"
  if (-not $DryRun) {
    [Environment]::SetEnvironmentVariable('ESTOQUE_BACKUP_COPY_DIR', $EffectiveCopyDir, 'Machine')
    New-Item -ItemType Directory -Path $EffectiveCopyDir -Force | Out-Null
  }
}

# Inicializador da tarefa: fixa as variaveis no comando, pois o servico do
# Agendador de Tarefas pode manter um bloco de ambiente antigo em memoria.
$launcherLines = New-Object System.Collections.Generic.List[string]
$launcherLines.Add('@echo off')
$launcherLines.Add('rem Gerado por scripts\instalar-servidor.ps1 - nao edite manualmente.')
$launcherLines.Add(('cd /d "{0}"' -f (ConvertTo-BatchLiteral $ProjectDir)))
$launcherLines.Add(('set "PORT={0}"' -f $EffectivePort))
if ($EffectiveDataDir) {
  $launcherLines.Add(('set "ESTOQUE_DATA_DIR={0}"' -f (ConvertTo-BatchLiteral $EffectiveDataDir)))
}
if ($EffectiveCopyDir) {
  $launcherLines.Add(('set "ESTOQUE_BACKUP_COPY_DIR={0}"' -f (ConvertTo-BatchLiteral $EffectiveCopyDir)))
}
$launcherLines.Add(('"{0}" "{1}"' -f (ConvertTo-BatchLiteral $nodeExe), (ConvertTo-BatchLiteral $ServerJs)))
$launcherLines.Add('exit /b %ERRORLEVEL%')

if (-not $DryRun) {
  $launcherText = ($launcherLines -join "`r`n") + "`r`n"
  [System.IO.File]::WriteAllText($Launcher, $launcherText, [System.Text.Encoding]::Default)
  Write-Step "Inicializador criado: $Launcher"
} else {
  Write-Step "[DryRun] Conteudo de $Launcher :"
  foreach ($line in $launcherLines) { Write-Host ("      " + $line) }
}

# Rede atual para Privada (opcional e explicito)
if ($RedePrivada) {
  $publicProfiles = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' }
  if ($publicProfiles) {
    foreach ($profile in $publicProfiles) {
      Write-Step "Alterando rede '$($profile.Name)' para Privada..."
      if (-not $DryRun) {
        Set-NetConnectionProfile -InterfaceIndex $profile.InterfaceIndex -NetworkCategory Private
      }
    }
  } else {
    Write-Step "Nenhuma rede Publica encontrada para alterar."
  }
}

# Regra de firewall (somente entrada TCP na porta do estoque, perfis internos)
if (-not $SemFirewall) {
  $existingRule = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
  if ($existingRule) {
    Write-Step "Regra de firewall '$RuleName' ja existe."
  } else {
    Write-Step "${dryPrefix}Criando regra de firewall '$RuleName' (TCP $EffectivePort, entrada, perfis Privado e Dominio)..."
    if (-not $DryRun) {
      New-NetFirewallRule -DisplayName $RuleName `
        -Direction Inbound -Protocol TCP -LocalPort $EffectivePort `
        -Action Allow -Profile Private,Domain `
        -Description 'Acesso ao sistema de estoque na rede local da empresa' | Out-Null
    }
  }
} else {
  Write-Step "Regra de firewall nao sera criada (-SemFirewall)."
}

# Tarefa agendada
Write-Step "${dryPrefix}Registrando tarefa agendada '$TaskName' (inicia com o Windows, reinicia em caso de falha, roda como SYSTEM)..."
$taskArgument = '/d /c ""{0}""' -f $Launcher
if (-not $DryRun) {
  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $taskArgument -WorkingDirectory $ProjectDir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew
  Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description 'Servidor do sistema de estoque (Estoque) - http://localhost' `
    -Force | Out-Null
  Write-Step "Tarefa registrada."
} else {
  Write-Step "[DryRun] Acao: cmd.exe $taskArgument (pasta $ProjectDir)"
  Write-Step "[DryRun] Gatilho: AtStartup | Principal: SYSTEM | Reinicio: 999x a cada 1 minuto"
}

$logPath = if ($EffectiveDataDir) {
  Join-Path $EffectiveDataDir 'logs\estoque.log'
} else {
  Join-Path $ProjectDir 'data\logs\estoque.log'
}

# Inicia agora se a porta estiver livre
if (-not $DryRun) {
  $inUse = Get-NetTCPConnection -LocalPort $EffectivePort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($inUse) {
    Write-Host ""
    Write-Host "  ATENCAO: a porta $EffectivePort ja esta em uso (PID $($inUse.OwningProcess))." -ForegroundColor Yellow
    Write-Host "  Feche o servidor manual (janela do iniciar-estoque.cmd) e inicie a tarefa com:" -ForegroundColor Yellow
    Write-Host "    Start-ScheduledTask -TaskName $TaskName" -ForegroundColor Yellow
  } else {
    Start-ScheduledTask -TaskName $TaskName
    $started = $false
    for ($attempt = 0; $attempt -lt 20; $attempt += 1) {
      Start-Sleep -Milliseconds 500
      if (Get-NetTCPConnection -LocalPort $EffectivePort -State Listen -ErrorAction SilentlyContinue) {
        $started = $true
        break
      }
    }
    if ($started) {
      Write-Step "Tarefa iniciada: servidor escutando em http://localhost:$EffectivePort"
      Write-Step "Acesso pela rede: http://$($env:COMPUTERNAME):$EffectivePort"
    } else {
      $taskInfo = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
      $code = if ($taskInfo) { $taskInfo.LastTaskResult } else { 'desconhecido' }
      Write-Host ""
      Write-Host "  ATENCAO: a tarefa foi registrada, mas o servidor nao respondeu na porta $EffectivePort." -ForegroundColor Yellow
      Write-Host "  Ultimo resultado da tarefa: $code" -ForegroundColor Yellow
      Write-Host "  Veja o log em: $logPath" -ForegroundColor Yellow
    }
  }
} else {
  Write-Step "[DryRun] Start-ScheduledTask -TaskName $TaskName (se a porta estiver livre)"
}

# Aviso sobre perfil de rede Publico
$stillPublic = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' }
if ($stillPublic) {
  Write-Host ""
  Write-Host "  ATENCAO: a rede atual esta como Publica, entao o firewall do Windows pode bloquear" -ForegroundColor Yellow
  Write-Host "  o acesso dos outros computadores. Rode novamente com -RedePrivada (ou altere em" -ForegroundColor Yellow
  Write-Host "  Configuracoes > Rede e Internet) se esta for a rede interna da empresa." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "  Pronto. Confira com:"
Write-Host "    powershell -ExecutionPolicy Bypass -File scripts\verificar-rede.ps1"
Write-Host "  Log do servidor: $logPath"
Write-Host ""
