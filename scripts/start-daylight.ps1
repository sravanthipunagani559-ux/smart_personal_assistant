$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$apiUrl = 'http://127.0.0.1:8000/api/health'
$appUrl = 'http://127.0.0.1:5173'
$logDirectory = Join-Path $env:LOCALAPPDATA 'DaylightPersonalAssistant\logs'
$null = New-Item -ItemType Directory -Force -Path $logDirectory
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$apiOut = Join-Path $logDirectory "api-$stamp.out.log"
$apiErr = Join-Path $logDirectory "api-$stamp.err.log"
$webOut = Join-Path $logDirectory "frontend-$stamp.out.log"
$webErr = Join-Path $logDirectory "frontend-$stamp.err.log"

function Write-StartupLog([string]$message) {
  Add-Content -Path (Join-Path $logDirectory 'startup.log') -Value "$(Get-Date -Format s) $message"
}

function Test-TcpPort([int]$port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $result = $client.BeginConnect('127.0.0.1', $port, $null, $null)
    if (-not $result.AsyncWaitHandle.WaitOne(800)) { return $false }
    $client.EndConnect($result)
    return $true
  } catch { return $false }
  finally { $client.Close() }
}

function Wait-ForMySql([int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) {
    if (Test-TcpPort 3306) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Wait-ForApi([int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) {
    try {
      $health = Invoke-RestMethod -Uri $apiUrl -TimeoutSec 2
      if ($health.database -eq 'connected') { return $true }
    } catch { }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Wait-ForFrontend([int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) {
    try {
      $response = Invoke-WebRequest -Uri $appUrl -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -eq 200 -and $response.Content.Contains('id="root"')) { return $true }
    } catch { }
    Start-Sleep -Seconds 1
  }
  return $false
}

try {
  Set-Location $projectRoot
  Write-StartupLog 'Launcher started.'

  if (-not (Test-TcpPort 3306)) {
    $mysqlService = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'mysql|maria' -or $_.DisplayName -match 'mysql|maria' } | Select-Object -First 1
    if ($mysqlService -and $mysqlService.Status -ne 'Running') {
      Write-StartupLog "Starting database service $($mysqlService.Name)."
      Start-Service -Name $mysqlService.Name
    }
    if (-not (Wait-ForMySql 25)) { throw 'MySQL is not responding on port 3306. The MySQL80 service is configured to start with Windows; check Windows Services if it did not start.' }
  }
  Write-StartupLog 'MySQL is responding.'

  $python = Get-Command python.exe -ErrorAction SilentlyContinue
  if (-not $python) { throw 'Python 3 is not installed or is not available on PATH.' }
  & $python.Source -c 'import fastapi, uvicorn, sqlalchemy, pymysql' 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'The FastAPI Python dependencies are missing. See the project README installation section.' }
  Write-StartupLog 'Python and FastAPI dependencies are ready.'

  $viteEntry = Join-Path $projectRoot 'node_modules\vite\bin\vite.js'
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node -or -not (Test-Path $viteEntry)) { throw 'Node.js or the installed frontend dependencies are missing. See the project README installation section.' }

  if (-not (Test-TcpPort 8000)) {
    Write-StartupLog 'Starting FastAPI.'
    Start-Process -FilePath $python.Source -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--app-dir', 'backend', '--host', '127.0.0.1', '--port', '8000') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput $apiOut -RedirectStandardError $apiErr | Out-Null
  }
  if (-not (Wait-ForApi 40)) { throw "FastAPI did not connect to MySQL. See $apiErr" }
  Write-StartupLog 'FastAPI reports a live MySQL connection.'

  if (-not (Test-TcpPort 5173)) {
    Write-StartupLog 'Starting Vite frontend.'
    Start-Process -FilePath $node.Source -ArgumentList @($viteEntry, '--host', '127.0.0.1', '--port', '5173', '--strictPort') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput $webOut -RedirectStandardError $webErr | Out-Null
  }
  if (-not (Wait-ForFrontend 40)) { throw "The frontend did not become available. See $webErr" }
  Write-StartupLog 'Vite frontend is ready.'

  Write-StartupLog 'MySQL, FastAPI, and the frontend are ready.'
  Start-Process -FilePath $appUrl
  Write-StartupLog 'Opened Daylight in the default browser.'
} catch {
  $message = $_.Exception.Message
  Write-StartupLog "Startup failed: $message"
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show("Daylight could not start.`r`n`r`n$message`r`n`r`nStartup log: $(Join-Path $logDirectory 'startup.log')", 'Daylight Personal Assistant', 'OK', 'Error') | Out-Null
  } catch { }
  exit 1
}
