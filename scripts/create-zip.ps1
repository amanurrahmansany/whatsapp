$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$projectRoot = Split-Path -Parent $PSScriptRoot
$zipPath = Join-Path $projectRoot 'RABOPNIK-WhatsApp-Gateway-Setup.zip'

if (Test-Path $zipPath) {
  Remove-Item $zipPath -Force
}

$stagingDir = Join-Path ([System.IO.Path]::GetTempPath()) ("rabopnik-wa-zip-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stagingDir | Out-Null

try {
  $rootFiles = @(
    '.env.example',
    '.gitignore',
    'Create-Desktop-Shortcut.bat',
    'eslint.config.js',
    'package-lock.json',
    'package.json',
    'playwright.config.js',
    'README.md',
    'Setup-RABOPNIK-WhatsApp.bat',
    'Start-RABOPNIK-WhatsApp.bat',
    'Update-RABOPNIK-WhatsApp.bat'
  )

  foreach ($file in $rootFiles) {
    $src = Join-Path $projectRoot $file
    if (Test-Path $src) {
      Copy-Item $src (Join-Path $stagingDir $file) -Force
    }
  }

  $folders = @('src', 'public', 'scripts', 'examples', 'test', 'e2e')
  foreach ($dir in $folders) {
    $srcDir = Join-Path $projectRoot $dir
    if (Test-Path $srcDir) {
      $destDir = Join-Path $stagingDir $dir
      Copy-Item $srcDir $destDir -Recurse -Force
      Get-ChildItem -Path $destDir -Recurse -Force -Include '__pycache__', '*.pyc' | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stagingDir,
    $zipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
  )
  Write-Host "Created portable setup zip: $zipPath"
} finally {
  if (Test-Path $stagingDir) {
    Remove-Item $stagingDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
