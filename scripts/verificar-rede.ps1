param(
  [int]$Port = 0,
  [string]$ProjectDir = (Split-Path -Parent $PSScriptRoot)
)

# Verificacao somente leitura da rede, firewall, servidor, autostart e backups.
# Uso: powershell -ExecutionPolicy Bypass -File scripts\verificar-rede.ps1

$ErrorActionPreference = 'SilentlyContinue'
$issues = New-Object System.Collections.Generic.List[string]

function Write-Item([string]$Label, [string]$Value, [string]$Status = '') {
  $suffix = if ($Status) { " [$Status]" } else { '' }
  Write-Host ("  {0,-22} {1}{2}" -f ($Label + ':'), $Value, $suffix)
}

if ($Port -gt 0) {
  $EffectivePort = $Port
} elseif ([Environment]::GetEnvironmentVariable('PORT', 'Machine')) {
  $EffectivePort = [int][Environment]::GetEnvironmentVariable('PORT', 'Machine')
} elseif ($env:PORT) {
  $EffectivePort = [int]$env:PORT
} else {
  $EffectivePort = 3000
}

$dataDir = [Environment]::GetEnvironmentVariable('ESTOQUE_DATA_DIR', 'Machine')
if (-not $dataDir) { $dataDir = $env:ESTOQUE_DATA_DIR }
if (-not $dataDir) { $dataDir = Join-Path $ProjectDir 'data' }

$copyDir = [Environment]::GetEnvironmentVariable('ESTOQUE_BACKUP_COPY_DIR', 'Machine')
if (-not $copyDir) { $copyDir = $env:ESTOQUE_BACKUP_COPY_DIR }

Write-Host ""
Write-Host "  ESTOQUE - verificacao da rede e do servidor"
Write-Host ""

Write-Item 'Computador' $env:COMPUTERNAME

$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  $nodeVersion = (& node --version 2>$null)
  Write-Item 'Node.js' ("{0} ({1})" -f $node.Source, $nodeVersion) 'OK'
} else {
  Write-Item 'Node.js' 'nao encontrado no PATH' 'ERRO'
  $issues.Add('Node.js nao encontrado no PATH.')
}

Write-Item 'Pasta do projeto' $ProjectDir
if (Test-Path (Join-Path $ProjectDir 'server.js')) {
  Write-Item 'Arquivo do servidor' 'server.js encontrado' 'OK'
} else {
  Write-Item 'Arquivo do servidor' 'server.js nao encontrado' 'ERRO'
  $issues.Add('server.js nao encontrado em ' + $ProjectDir)
}

# Servidor escutando e resposta local
$listening = Get-NetTCPConnection -LocalPort $EffectivePort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listening) {
  Write-Item ("Porta " + $EffectivePort) ("escutando (PID " + $listening.OwningProcess + ")") 'OK'
  try {
    $resp = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/auth/me" -f $EffectivePort) -UseBasicParsing -TimeoutSec 3
    Write-Item 'Resposta local' ("HTTP " + $resp.StatusCode) 'OK'
  } catch {
    Write-Item 'Resposta local' ("sem resposta em http://127.0.0.1:" + $EffectivePort) 'ATENCAO'
    $issues.Add("A porta $EffectivePort esta aberta, mas o servidor nao respondeu corretamente.")
  }
} else {
  Write-Item ("Porta " + $EffectivePort) 'ninguem escutando' 'ATENCAO'
  $issues.Add("O servidor nao esta escutando na porta $EffectivePort.")
}

# Perfis de rede (o firewall so libera em Privado/Dominio)
$profiles = Get-NetConnectionProfile -ErrorAction SilentlyContinue
if ($profiles) {
  foreach ($profile in $profiles) {
    $category = [string]$profile.NetworkCategory
    $isInternal = ($category -eq 'Private' -or $category -eq 'DomainAuthenticated')
    $status = if ($isInternal) { 'OK' } else { 'ATENCAO' }
    Write-Item 'Perfil de rede' ("{0} ({1}) - {2}" -f $profile.Name, $profile.InterfaceAlias, $category) $status
    if (-not $isInternal) {
      $issues.Add("A rede '$($profile.Name)' esta como $category. Mude para Privada (veja instrucoes no fim).")
    }
  }
} else {
  Write-Item 'Perfil de rede' 'nao foi possivel ler' 'AVISO'
}

# IPs e enderecos de acesso
$ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }
if ($ips) {
  foreach ($ip in $ips) {
    Write-Item 'Endereco IPv4' ("{0} ({1})" -f $ip.IPAddress, $ip.InterfaceAlias)
    Write-Item 'Acesso pela rede' ("http://{0}:{1}" -f $ip.IPAddress, $EffectivePort)
  }
  Write-Item 'Acesso pelo nome' ("http://{0}:{1}" -f $env:COMPUTERNAME, $EffectivePort)
  Write-Host "  Dica: para o endereco nao mudar, reserve este IP no roteador (DHCP) ou use o nome do computador."
} else {
  Write-Item 'Endereco IPv4' 'nenhum IP de rede encontrado' 'ATENCAO'
  $issues.Add('Nenhum endereco IPv4 de rede encontrado.')
}

# Regra de firewall para a porta
$expectedRuleName = "Estoque (TCP $EffectivePort)"
$fwMatches = @()
$named = Get-NetFirewallRule -DisplayName $expectedRuleName -ErrorAction SilentlyContinue
if ($named) { $fwMatches += $named }
if ($fwMatches.Count -eq 0) {
  $rules = Get-NetFirewallRule -Direction Inbound -Enabled True -Action Allow -ErrorAction SilentlyContinue
  foreach ($rule in $rules) {
    $portFilter = $rule | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue
    if ($null -eq $portFilter) { continue }
    if ([string]$portFilter.Protocol -ne 'TCP') { continue }
    $matchesPort = $false
    foreach ($localPort in @($portFilter.LocalPort)) {
      if ([string]$localPort -eq [string]$EffectivePort) { $matchesPort = $true; break }
    }
    if ($matchesPort) { $fwMatches += $rule }
  }
}
if ($fwMatches.Count -gt 0) {
  $goodRule = $fwMatches | Where-Object { [string]$_.Profile -match 'Private|Domain|Any' } | Select-Object -First 1
  $description = ($fwMatches | ForEach-Object { "{0} [{1}]" -f $_.DisplayName, $_.Profile }) -join '; '
  if ($goodRule) {
    Write-Item ("Firewall TCP " + $EffectivePort) $description 'OK'
  } else {
    Write-Item ("Firewall TCP " + $EffectivePort) ($description + ' (somente perfil Publico)') 'ATENCAO'
    $issues.Add("A regra de firewall da porta $EffectivePort nao libera os perfis Privado/Dominio.")
  }
} else {
  Write-Item ("Firewall TCP " + $EffectivePort) 'nenhuma regra de entrada liberando a porta' 'ERRO'
  $issues.Add("Sem regra de firewall para TCP $EffectivePort. Rode scripts\instalar-servidor.ps1 como administrador.")
}

# Tarefa de inicializacao automatica
$task = Get-ScheduledTask -TaskName 'Estoque' -ErrorAction SilentlyContinue
if ($task) {
  $taskInfo = Get-ScheduledTaskInfo -TaskName 'Estoque' -ErrorAction SilentlyContinue
  $state = [string]$task.State
  $lastRun = if ($taskInfo -and $taskInfo.LastRunTime) { $taskInfo.LastRunTime.ToString('dd/MM/yyyy HH:mm') } else { 'nunca' }
  if ($state -eq 'Running') {
    Write-Item 'Autoinicio' ("Tarefa 'Estoque' em execucao (iniciada em " + $lastRun + ")") 'OK'
  } else {
    Write-Item 'Autoinicio' ("Tarefa 'Estoque' existe, estado: " + $state) 'ATENCAO'
    $issues.Add("A tarefa 'Estoque' existe mas nao esta em execucao. Rode: Start-ScheduledTask -TaskName Estoque")
  }
} else {
  Write-Item 'Autoinicio' 'tarefa Estoque nao instalada' 'ATENCAO'
  $issues.Add("Autoinicio nao configurado. Rode scripts\instalar-servidor.ps1 como administrador.")
}

# Backups e log
$backupsDir = Join-Path $dataDir 'backups'
if (Test-Path $backupsDir) {
  $latest = Get-ChildItem $backupsDir -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^(manual|auto|weekly)-\d{8}-\d{6}\.(json|db)$' } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($latest) {
    $ageDays = [math]::Round(((Get-Date) - $latest.LastWriteTime).TotalDays, 1)
    $backupStatus = if ($ageDays -le 8) { 'OK' } else { 'ATENCAO' }
    Write-Item 'Ultimo backup' ("{0} ({1} dias)" -f $latest.Name, $ageDays) $backupStatus
    if ($ageDays -gt 8) { $issues.Add('O ultimo backup tem mais de 8 dias. Verifique o servidor e a tela Backup.') }
  } else {
    Write-Item 'Ultimo backup' 'nenhum backup encontrado' 'ATENCAO'
    $issues.Add('Nenhum backup encontrado em ' + $backupsDir)
  }
} else {
  Write-Item 'Ultimo backup' 'pasta de backups ainda nao existe' 'ATENCAO'
}

if ($copyDir) {
  $copyExists = Test-Path $copyDir
  Write-Item 'Copia externa' $copyDir $(if ($copyExists) { 'OK' } else { 'ATENCAO' })
  if (-not $copyExists) { $issues.Add('A pasta de copia externa nao esta acessivel: ' + $copyDir) }
} else {
  Write-Item 'Copia externa' 'nao configurada (ESTOQUE_BACKUP_COPY_DIR)' 'AVISO'
}

$logFile = Join-Path $dataDir 'logs\estoque.log'
if (Test-Path $logFile) {
  Write-Item 'Log' $logFile 'OK'
} else {
  Write-Item 'Log' 'ainda nao criado' 'AVISO'
}

Write-Host ""
if ($issues.Count -eq 0) {
  Write-Host "  Tudo certo para os outros computadores acessarem o estoque." -ForegroundColor Green
  exit 0
}

Write-Host "  Pontos de atencao:" -ForegroundColor Yellow
foreach ($issue in $issues) {
  Write-Host ("   - " + $issue)
}
Write-Host ""
Write-Host "  Para configurar firewall e autoinicio (como administrador):"
Write-Host "    powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1"
Write-Host "  Para mudar a rede atual para Privada (como administrador):"
Write-Host "    powershell -ExecutionPolicy Bypass -File scripts\instalar-servidor.ps1 -RedePrivada"
Write-Host ""
exit 1
