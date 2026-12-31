$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$targetBat = Join-Path $projectRoot 'Start-RABOPNIK-WhatsApp.bat'
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir 'RABOPNIK WhatsApp Gateway.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $targetBat
$shortcut.WorkingDirectory = $projectRoot
$shortcut.Description = 'Start RABOPNIK WhatsApp Gateway and open QR/Status dashboard'
$shortcut.IconLocation = "$env:SystemRoot\System32\SHELL32.dll,14"
$shortcut.Save()

Write-Host "Created Desktop shortcut: $shortcutPath" -ForegroundColor Green
Start-Sleep -Seconds 2
