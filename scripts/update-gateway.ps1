param(
  [string]$Repo = '',
  [string]$ManifestUrl = '',
  [string]$DownloadUrl = '',
  [string]$TargetVersion = '',
  [switch]$IsApiAsset,
  [switch]$Restart,
  [switch]$NonInteractive,
  [switch]$BestEffort
)

$ErrorActionPreference = 'Stop'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.ServicePointManager]::SecurityProtocol
} catch {
  # Ignore if platform does not expose SecurityProtocolType::Tls12
}
Add-Type -AssemblyName System.IO.Compression.FileSystem

$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

if (-not $NonInteractive) {
  $Host.UI.RawUI.WindowTitle = 'RABOPNIK WhatsApp Gateway - Updater'
}

# Read configuration from .env if present
$envFile = Join-Path $projectRoot '.env'
$bindHost = '127.0.0.1'
$port = '3847'
$envRepo = ''
$envToken = ''
$envManifest = ''

if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    if ($line -match '^\s*HOST\s*=\s*(.+?)\s*$') { $bindHost = $Matches[1].Trim('"', "'") }
    if ($line -match '^\s*PORT\s*=\s*(\d+)\s*$') { $port = $Matches[1] }
    if ($line -match '^\s*GITHUB_REPO\s*=\s*(.+?)\s*$') { $envRepo = $Matches[1].Trim('"', "'") }
    if ($line -match '^\s*GITHUB_UPDATE_TOKEN\s*=\s*(.+?)\s*$') { $envToken = $Matches[1].Trim('"', "'") }
    if ($line -match '^\s*UPDATE_MANIFEST_URL\s*=\s*(.+?)\s*$') { $envManifest = $Matches[1].Trim('"', "'") }
  }
}

$effectiveRepo = if ($Repo) { $Repo } else { $envRepo }
$effectiveManifest = if ($ManifestUrl) { $ManifestUrl } else { $envManifest }

# Read package.json version & fallback repository
$pkgPath = Join-Path $projectRoot 'package.json'
$pkgObj = Get-Content $pkgPath -Raw | ConvertFrom-Json
$currentVersion = [string]$pkgObj.version
if (-not $effectiveRepo -and $pkgObj.repository) {
  $repoRaw = if ($pkgObj.repository -is [string]) { $pkgObj.repository } else { [string]$pkgObj.repository.url }
  if ($repoRaw -match 'github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?$') {
    $effectiveRepo = $Matches[1]
  }
}

function Compare-SemVer([string]$a, [string]$b) {
  $pa = (($a -replace '^[vV]', '') -split '-')[0] -split '\.' | ForEach-Object { [int]($_) }
  $pb = (($b -replace '^[vV]', '') -split '-')[0] -split '\.' | ForEach-Object { [int]($_) }
  $len = [Math]::Max($pa.Count, [Math]::Max($pb.Count, 3))
  for ($i = 0; $i -lt $len; $i++) {
    $va = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
    $vb = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
    if ($va -gt $vb) { return 1 }
    if ($va -lt $vb) { return -1 }
  }
  return 0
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
          Write-Host "[RABOPNIK Updater] Port $TargetPort is used by another Node app (PID $procId); leaving it untouched." -ForegroundColor DarkGray
          continue
        }
        Write-Host "[RABOPNIK Updater] Stopping running gateway process (PID $procId)..." -ForegroundColor Yellow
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

Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '  RABOPNIK WhatsApp Gateway — Safe Auto-Updater' -ForegroundColor Cyan
Write-Host "  Current version: v$currentVersion" -ForegroundColor Gray
Write-Host '======================================================' -ForegroundColor Cyan

function Invoke-GitUpdateFallback {
  if ((Test-Path (Join-Path $projectRoot '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host '[RABOPNIK Updater] Pulling latest updates via Git...' -ForegroundColor Cyan
    Stop-GatewayOnPort -TargetPort ([int]$port)
    & git pull --ff-only
    if ($LASTEXITCODE -ne 0) { throw 'git pull failed.' }
    if (Test-Path (Join-Path $projectRoot 'package-lock.json')) {
      & npm ci --omit=dev
    } else {
      & npm install --omit=dev
    }
    Write-Host '[RABOPNIK Updater] Updated via Git successfully!' -ForegroundColor Green
    if ($Restart) {
      Start-Process powershell -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'launch-gateway.ps1')`" -Restart"
    }
    return $true
  }
  return $false
}

# Step 1: Discover remote update if DownloadUrl not explicitly supplied
try {
if (-not $DownloadUrl) {
  if ($effectiveManifest) {
    $mResp = Invoke-RestMethod -Uri $effectiveManifest -TimeoutSec 8
    $TargetVersion = ([string]$mResp.version) -replace '^[vV]', ''
    $DownloadUrl = if ($mResp.zipUrl) { [string]$mResp.zipUrl } else { [string]$mResp.downloadUrl }
  } elseif ($effectiveRepo -and ($envToken -or -not (Test-Path (Join-Path $projectRoot '.git')))) {
    $headers = @{
      'Accept' = 'application/vnd.github+json'
      'User-Agent' = 'RABOPNIK-WhatsApp-Gateway'
      'X-GitHub-Api-Version' = '2022-11-28'
    }
    if ($envToken) { $headers['Authorization'] = "Bearer $envToken" }

    try {
      $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$effectiveRepo/releases/latest" -Headers $headers -TimeoutSec 8
      $TargetVersion = ([string]$rel.tag_name) -replace '^[vV]', ''
      $zipAsset = $rel.assets | Where-Object { $_.name -like '*.zip' } | Select-Object -First 1
      if ($zipAsset) {
        $DownloadUrl = [string]$zipAsset.url
        $IsApiAsset = $true
      } else {
        $DownloadUrl = [string]$rel.zipball_url
      }
    } catch {
      try {
        # Fallback: default branch package.json check + zipball
        $pkgHeaders = $headers.Clone()
        $pkgHeaders['Accept'] = 'application/vnd.github.raw+json'
        $remotePkg = Invoke-RestMethod -Uri "https://api.github.com/repos/$effectiveRepo/contents/package.json" -Headers $pkgHeaders -TimeoutSec 8
        $TargetVersion = ([string]$remotePkg.version) -replace '^[vV]', ''
        $DownloadUrl = "https://api.github.com/repos/$effectiveRepo/zipball"
      } catch {
        if (Invoke-GitUpdateFallback) { exit 0 }
        throw
      }
    }
  } elseif (Invoke-GitUpdateFallback) {
    exit 0
  } else {
    Write-Host '[RABOPNIK Updater] Set UPDATE_MANIFEST_URL or GITHUB_REPO in .env first.' -ForegroundColor Yellow
    if ($BestEffort) { exit 0 }
    if (-not $NonInteractive) { Read-Host 'Press Enter to exit' }
    exit 1
  }
}
} catch {
  if ($BestEffort) {
    Write-Host "[RABOPNIK Updater] Pre-launch check skipped: $($_.Exception.Message)" -ForegroundColor DarkGray
    exit 0
  }
  throw
}

if ($TargetVersion -and (Compare-SemVer $TargetVersion $currentVersion) -le 0) {
  Write-Host "[RABOPNIK Updater] Files on disk are already on the latest version (v$currentVersion)." -ForegroundColor Green
  # If an older running server is still occupying the port, restart it into the latest version automatically!
  $urlHost = if ([string]::IsNullOrWhiteSpace($bindHost) -or $bindHost -eq '0.0.0.0' -or $bindHost -eq '::') { '127.0.0.1' } else { $bindHost }
  try {
    $liveHealth = Invoke-RestMethod -Uri "http://${urlHost}:${port}/api/health" -TimeoutSec 2 -ErrorAction Stop
    $diskBuild = (& node -e "import('./src/build-id.js').then(m => process.stdout.write(m.computeBuildId()))" 2>$null)
    if ($liveHealth.ok -and (($liveHealth.version -ne $currentVersion) -or ($diskBuild -and $liveHealth.buildId -ne $diskBuild))) {
      Write-Host "[RABOPNIK Updater] Older server (v$($liveHealth.version)) was still running in memory. Restarting into v$currentVersion..." -ForegroundColor Yellow
      Stop-GatewayOnPort -TargetPort ([int]$port)
      if (-not $BestEffort) {
        $launchScript = Join-Path $PSScriptRoot 'launch-gateway.ps1'
        Start-Process powershell -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$launchScript`" -Restart"
      }
    }
  } catch {
    # No live server running
  }
  if (-not $NonInteractive) { Read-Host 'Press Enter to close' }
  exit 0
}

if (-not $DownloadUrl) {
  throw 'No update package URL found.'
}

$tempWork = Join-Path ([System.IO.Path]::GetTempPath()) ("rabopnik-update-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempWork | Out-Null

try {
  $zipFile = Join-Path $tempWork 'update.zip'
  $extractDir = Join-Path $tempWork 'extracted'
  New-Item -ItemType Directory -Path $extractDir | Out-Null

  $dlHeaders = @{ 'User-Agent' = 'RABOPNIK-WhatsApp-Gateway' }
  if ($envToken) { $dlHeaders['Authorization'] = "Bearer $envToken" }
  if ($IsApiAsset -or $DownloadUrl -match 'api\.github\.com/repos/.+/releases/assets/') {
    $dlHeaders['Accept'] = 'application/octet-stream'
  }

  Write-Host "[RABOPNIK Updater] Downloading update v$TargetVersion..." -ForegroundColor Cyan
  Invoke-WebRequest -Uri $DownloadUrl -Headers $dlHeaders -OutFile $zipFile -TimeoutSec 60

  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipFile, $extractDir)

  # Handle GitHub zipball single nested root directory vs flat setup zip
  $sourceRoot = $extractDir
  if (-not (Test-Path (Join-Path $sourceRoot 'package.json'))) {
    $subDirs = Get-ChildItem -Path $extractDir -Directory
    if ($subDirs.Count -eq 1 -and (Test-Path (Join-Path $subDirs[0].FullName 'package.json'))) {
      $sourceRoot = $subDirs[0].FullName
    }
  }
  if (-not (Test-Path (Join-Path $sourceRoot 'src')) -or -not (Test-Path (Join-Path $sourceRoot 'package.json'))) {
    throw 'Downloaded update archive does not contain valid RABOPNIK gateway files.'
  }

  $oldLockHash = if (Test-Path (Join-Path $projectRoot 'package-lock.json')) {
    (Get-FileHash (Join-Path $projectRoot 'package-lock.json') -Algorithm SHA256).Hash
  } else { '' }

  Stop-GatewayOnPort -TargetPort ([int]$port)

  # Preserve auth_info/, data/, logs/, .env, node_modules/ strictly! Only replace app code folders & root app files.
  $safeDirs = @('src', 'public', 'scripts', 'examples', 'test', 'e2e')
  foreach ($d in $safeDirs) {
    $srcD = Join-Path $sourceRoot $d
    $dstD = Join-Path $projectRoot $d
    if (Test-Path $srcD) {
      if (Test-Path $dstD) { Remove-Item $dstD -Recurse -Force }
      Copy-Item $srcD $dstD -Recurse -Force
    }
  }

  $safeFiles = @(
    '.env.example',
    '.gitignore',
    'eslint.config.js',
    'package.json',
    'package-lock.json',
    'playwright.config.js',
    'README.md',
    'Create-Desktop-Shortcut.bat',
    'Setup-RABOPNIK-WhatsApp.bat',
    'Start-RABOPNIK-WhatsApp.bat',
    'Update-RABOPNIK-WhatsApp.bat'
  )
  foreach ($f in $safeFiles) {
    $srcF = Join-Path $sourceRoot $f
    if (Test-Path $srcF) {
      Copy-Item $srcF (Join-Path $projectRoot $f) -Force
    }
  }

  $newLockHash = if (Test-Path (Join-Path $projectRoot 'package-lock.json')) {
    (Get-FileHash (Join-Path $projectRoot 'package-lock.json') -Algorithm SHA256).Hash
  } else { '' }

  if ($oldLockHash -ne $newLockHash -or -not (Test-Path (Join-Path $projectRoot 'node_modules'))) {
    Write-Host '[RABOPNIK Updater] Updating npm packages...' -ForegroundColor Cyan
    & npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) {
      & npm install --omit=dev
    }
  }

  Write-Host "[RABOPNIK Updater] Successfully updated to v$TargetVersion! (WhatsApp login & saved data preserved)" -ForegroundColor Green

  if ($Restart) {
    $launchScript = Join-Path $PSScriptRoot 'launch-gateway.ps1'
    Start-Process powershell -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$launchScript`" -Restart"
  }
} finally {
  if (Test-Path $tempWork) {
    Remove-Item $tempWork -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (-not $NonInteractive -and -not $Restart) {
  Write-Host 'You can now start RABOPNIK WhatsApp Gateway using Start-RABOPNIK-WhatsApp.bat.' -ForegroundColor Cyan
  Read-Host 'Press Enter to finish'
}
