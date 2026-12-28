param([string]$AppDir)

# Stops the already running bridge / launcher from the installation directory
# before setup replaces files. Other Node.js processes are not touched.

$ErrorActionPreference = 'SilentlyContinue'
if (-not $AppDir) { exit 0 }
$norm = $AppDir.TrimEnd('\')

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
  $cmd = [string]$_.CommandLine
  if ($cmd -and $cmd.IndexOf($norm, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}
exit 0
