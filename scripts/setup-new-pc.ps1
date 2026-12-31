$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$Host.UI.RawUI.WindowTitle = 'RABOPNIK WhatsApp Gateway - New PC Setup'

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

Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '  RABOPNIK WhatsApp Gateway - One-Click PC Setup' -ForegroundColor Cyan
Write-Host '======================================================' -ForegroundColor Cyan

# Step 1: Ensure Node.js >= 20
$nodeMajor = Get-NodeMajorVersion
if ($nodeMajor -lt 20) {
  Write-Host '[1/5] Node.js 20+ not found. Attempting automatic install via winget...' -ForegroundColor Yellow
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
    Refresh-EnvPath
    $nodeMajor = Get-NodeMajorVersion
  }
  if ($nodeMajor -lt 20) {
    Write-Host '[Error] Node.js 20 or newer is required.' -ForegroundColor Red
    Write-Host 'Opening https://nodejs.org/ so you can install the LTS version, then re-run Setup-RABOPNIK-WhatsApp.bat.' -ForegroundColor Yellow
    Start-Process 'https://nodejs.org/'
    Read-Host 'Press Enter to exit'
    exit 1
  }
}
Write-Host "[1/5] Node.js detected: $(& node -v)" -ForegroundColor Green

# Step 2: Create .env from .env.example if missing
$envFile = Join-Path $projectRoot '.env'
$envExample = Join-Path $projectRoot '.env.example'
if (-not (Test-Path $envFile) -and (Test-Path $envExample)) {
  Copy-Item $envExample $envFile
  Write-Host '[2/5] Created default .env configuration.' -ForegroundColor Green
} else {
  Write-Host '[2/5] Configuration file ready.' -ForegroundColor Green
}

# Step 3: Install dependencies
Write-Host '[3/5] Installing Node.js dependencies (this may take 1-2 minutes on first run)...' -ForegroundColor Cyan
if (Test-Path (Join-Path $projectRoot 'package-lock.json')) {
  & npm ci --omit=dev
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'npm ci failed, falling back to npm install...' -ForegroundColor Yellow
    & npm install --omit=dev
  }
} else {
  & npm install --omit=dev
}
if ($LASTEXITCODE -ne 0) {
  Write-Host '[Error] Failed to install npm dependencies. Check your internet connection and re-run.' -ForegroundColor Red
  Read-Host 'Press Enter to exit'
  exit $LASTEXITCODE
}
Write-Host '[3/5] Dependencies installed successfully.' -ForegroundColor Green

# Step 4: Create Desktop shortcut (best-effort)
Write-Host '[4/5] Creating Desktop shortcut...' -ForegroundColor Cyan
try {
  $shortcutScript = Join-Path $PSScriptRoot 'create-shortcut.ps1'
  if (Test-Path $shortcutScript) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $shortcutScript
  }
} catch {
  Write-Host '[Warning] Could not create Desktop shortcut automatically; you can still use Start-RABOPNIK-WhatsApp.bat.' -ForegroundColor Yellow
}

# Step 5: Launch gateway and open QR dashboard (replacing any older running instance)
Write-Host '[5/5] Starting RABOPNIK WhatsApp Gateway and opening browser...' -ForegroundColor Green
$launchScript = Join-Path $PSScriptRoot 'launch-gateway.ps1'
& powershell -NoProfile -ExecutionPolicy Bypass -File $launchScript -Restart
exit $LASTEXITCODE
