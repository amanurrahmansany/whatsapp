param(
  [switch]$Restart
)

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$Host.UI.RawUI.WindowTitle = 'RABOPNIK WhatsApp Gateway'

function Refresh-EnvPath {
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machinePath;$userPath"
}

function Get-NodeMajorVersion {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return 0 }
  try {
    $ver = (& node -v 2>$null).Trim()
    if ($ver -match '^v(\d+)\.') {
      return [int]$Matches[1]
    }
  } catch {
    return 0
  }
  return 0
}

# Zero-Setup Step 1: Ensure Node.js 20+ automatically
$nodeMajor = Get-NodeMajorVersion
if ($nodeMajor -lt 20) {
  Write-Host '[RABOPNIK Setup] Node.js 20+ not found. Installing automatically via winget...' -ForegroundColor Yellow
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
    Refresh-EnvPath
    $nodeMajor = Get-NodeMajorVersion
  }
  if ($nodeMajor -lt 20) {
    Write-Host '[Error] Node.js 20 or newer is required. Opening https://nodejs.org/ ...' -ForegroundColor Red
    Start-Process 'https://nodejs.org/'
    Read-Host 'Press Enter to exit'
    exit 1
  }
}

# Zero-Setup Step 2: Ensure .env exists automatically
$envFile = Join-Path $projectRoot '.env'
$envExample = Join-Path $projectRoot '.env.example'
if (-not (Test-Path $envFile) -and (Test-Path $envExample)) {
  Copy-Item $envExample $envFile
  Write-Host '[RABOPNIK Setup] Created default .env configuration automatically.' -ForegroundColor Green
}

# Read settings from .env if present
$bindHost = '127.0.0.1'
$port = '3847'
$autoUpdate = $true
$hasUpdateSource = $false
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*HOST\s*=\s*(.+?)\s*$') { $bindHost = $Matches[1].Trim('"', "'") }
    if ($line -match '^\s*PORT\s*=\s*(\d+)\s*$') { $port = $Matches[1] }
    if ($line -match '^\s*AUTO_UPDATE\s*=\s*(.+?)\s*$') {
      $val = $Matches[1].Trim('"', "'").ToLowerInvariant()
      if ($val -eq 'false' -or $val -eq '0' -or $val -eq 'no') { $autoUpdate = $false }
    }
    if ($line -match '^\s*UPDATE_MANIFEST_URL\s*=\s*(\S+)' -or $line -match '^\s*GITHUB_UPDATE_TOKEN\s*=\s*(\S+)') {
      $hasUpdateSource = $true
    }
  }
}
if (Test-Path (Join-Path $projectRoot '.git')) {
  $hasUpdateSource = $true
}

# Zero-Setup Step 3: Ensure dependencies are installed automatically
if (-not (Test-Path (Join-Path $projectRoot 'node_modules'))) {
  Write-Host '[RABOPNIK Setup] Installing dependencies automatically for first launch...' -ForegroundColor Cyan
  if (Test-Path (Join-Path $projectRoot 'package-lock.json')) {
    & npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) { & npm install --omit=dev }
  } else {
    & npm install --omit=dev
  }
  if ($LASTEXITCODE -ne 0) {
    Write-Host '[Error] Failed to install dependencies. Check internet and try again.' -ForegroundColor Red
    Read-Host 'Press Enter to exit'
    exit $LASTEXITCODE
  }
}

# Zero-Setup Step 4: Create Desktop shortcut silently if missing
try {
  $desktopDir = [Environment]::GetFolderPath('Desktop')
  $shortcutPath = Join-Path $desktopDir 'RABOPNIK WhatsApp Gateway.lnk'
  if (-not (Test-Path $shortcutPath)) {
    $targetBat = Join-Path $projectRoot 'Start-RABOPNIK-WhatsApp.bat'
    $sh = New-Object -ComObject WScript.Shell
    $sc = $sh.CreateShortcut($shortcutPath)
    $sc.TargetPath = $targetBat
    $sc.WorkingDirectory = $projectRoot
    $sc.Description = 'Start RABOPNIK WhatsApp Gateway'
    $sc.IconLocation = "$env:SystemRoot\System32\SHELL32.dll,14"
    $sc.Save()
  }
} catch {
  # Best-effort Desktop shortcut only
}

# Zero-Setup Step 5: Silent best-effort auto-update before boot (unless -Restart or offline)
if ($autoUpdate -and -not $Restart -and $hasUpdateSource) {
  $updaterScript = Join-Path $PSScriptRoot 'update-gateway.ps1'
  if (Test-Path $updaterScript) {
    try {
      & powershell -NoProfile -ExecutionPolicy Bypass -File $updaterScript -NonInteractive -BestEffort
    } catch {
      # Never block startup if offline or remote unreachable
    }
  }
}

$urlHost = if ([string]::IsNullOrWhiteSpace($bindHost) -or $bindHost -eq '0.0.0.0' -or $bindHost -eq '::') {
  '127.0.0.1'
} else {
  $bindHost
}
$dashboardUrl = "http://${urlHost}:${port}"
$healthUrl = "${dashboardUrl}/api/health"

$currentVersion = ''
try {
  $pkgData = Get-Content (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
  $currentVersion = [string]$pkgData.version
} catch {
  $currentVersion = ''
}

$currentBuildId = ''
try {
  $currentBuildId = (& node -e "import('./src/build-id.js').then(m => process.stdout.write(m.computeBuildId()))" 2>$null)
} catch {
  $currentBuildId = ''
}

function Get-ListeningPidsOnPort([int]$TargetPort) {
  $found = New-Object System.Collections.Generic.HashSet[int]
  try {
    $conns = Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
      if ($c.OwningProcess -gt 0) { $null = $found.Add([int]$c.OwningProcess) }
    }
  } catch {
    # Fallback to netstat below
  }
  if ($found.Count -eq 0) {
    try {
      $lines = & netstat -ano 2>$null
      $pat = ':' + $TargetPort + '\s+.*LISTENING\s+(\d+)\s*$'
      foreach ($line in $lines) {
        if ($line -match $pat) {
          $pidVal = [int]$Matches[1]
          if ($pidVal -gt 0) { $null = $found.Add($pidVal) }
        }
      }
    } catch {
      # Ignore netstat lookup errors
    }
  }
  return @($found)
}

function Stop-GatewayOnPort([int]$TargetPort) {
  try {
    $pids = Get-ListeningPidsOnPort -TargetPort $TargetPort
    foreach ($procId in $pids) {
      $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if ($proc -and $proc.ProcessName -eq 'node') {
        $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
        $cmdLine = if ($cim) { [string]$cim.CommandLine } else { '' }
        if ($cmdLine -and $cmdLine -notmatch 'src[\\/]index\.js' -and $cmdLine -notmatch [regex]::Escape($projectRoot)) {
          Write-Host "[RABOPNIK Gateway] Port $TargetPort is used by another Node app (PID $procId); leaving it untouched." -ForegroundColor DarkGray
          continue
        }
        Write-Host "[RABOPNIK Gateway] Stopping previous gateway process (PID $procId)..." -ForegroundColor Yellow
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        if (Get-Process -Id $procId -ErrorAction SilentlyContinue) {
          & taskkill /PID $procId /F /T 2>$null | Out-Null
        }
      }
    }
    for ($i = 0; $i -lt 20; $i++) {
      if ((Get-ListeningPidsOnPort -TargetPort $TargetPort).Count -eq 0) { break }
      Start-Sleep -Milliseconds 250
    }
  } catch {
    # Ignore if process lookup fails
  }
}

function Stop-LegacyAndProjectGateways([int]$ConfiguredPort) {
  Stop-GatewayOnPort -TargetPort $ConfiguredPort
  if ($ConfiguredPort -ne 3000) {
    Stop-GatewayOnPort -TargetPort 3000
  }
}

# Check if gateway is already running and replace automatically if outdated or -Restart requested
try {
  $resp = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2 -ErrorAction Stop
  if ($resp.ok) {
    $isSameVersion = [string]::IsNullOrWhiteSpace($currentVersion) -or ($resp.version -eq $currentVersion)
    $isCurrentBuild = (-not [string]::IsNullOrWhiteSpace($currentBuildId)) -and ($resp.buildId -eq $currentBuildId) -and $isSameVersion
    if (-not $Restart -and $isCurrentBuild) {
      # Ensure no legacy port 3000 RABOPNIK instance is causing WhatsApp session conflict
      if ([int]$port -ne 3000) { Stop-GatewayOnPort -TargetPort 3000 }
      Write-Host "[RABOPNIK Gateway] Latest version (v$currentVersion) already running at $dashboardUrl (status: $($resp.connection))" -ForegroundColor Green
      Write-Host '[RABOPNIK Gateway] Opening dashboard in your browser...' -ForegroundColor Cyan
      Start-Process $dashboardUrl
      Start-Sleep -Seconds 2
      exit 0
    }
    if (-not $isCurrentBuild) {
      Write-Host "[RABOPNIK Gateway] Older running server (v$($resp.version)) detected. Replacing with v$currentVersion..." -ForegroundColor Yellow
    } else {
      Write-Host '[RABOPNIK Gateway] Restarting gateway...' -ForegroundColor Yellow
    }
    Stop-LegacyAndProjectGateways -ConfiguredPort ([int]$port)
  }
} catch {
  # Clean up any legacy or stray RABOPNIK node instance before starting so auth_info never conflicts
  Stop-LegacyAndProjectGateways -ConfiguredPort ([int]$port)
}

Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '  RABOPNIK WhatsApp HTTP Gateway' -ForegroundColor Cyan
Write-Host "  Dashboard: $dashboardUrl" -ForegroundColor Green
Write-Host '  Close this window (or press Ctrl+C) to stop.' -ForegroundColor DarkGray
Write-Host '======================================================' -ForegroundColor Cyan

node src/index.js --open
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
  Write-Host "[RABOPNIK Gateway] Stopped with exit code $exitCode." -ForegroundColor Red
  Read-Host 'Press Enter to close'
}
exit $exitCode
