$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $projectRoot 'Start Daylight.vbs'
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
if (-not $desktop) {
  $desktop = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders').Desktop
  $desktop = [Environment]::ExpandEnvironmentVariables($desktop)
}
if (-not $desktop) { throw 'Windows did not provide a Desktop folder path.' }
if (-not (Test-Path -LiteralPath $desktop)) { New-Item -ItemType Directory -Path $desktop -Force | Out-Null }
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$shortcutPath = Join-Path $desktop 'Daylight Personal Assistant.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $wscript
$shortcut.Arguments = '"' + $launcher + '"'
$shortcut.WorkingDirectory = $projectRoot
$shortcut.Description = 'Start Daylight, connect to MySQL, and open your personal assistant.'
$shortcut.IconLocation = (Join-Path $env:SystemRoot 'System32\imageres.dll') + ',-15'
$shortcut.Save()
Write-Output $shortcutPath
