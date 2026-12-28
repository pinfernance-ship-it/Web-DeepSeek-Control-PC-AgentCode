# Downloads a portable Node.js LTS into <project>\runtime\node
# Only used when Node.js 20+ is not installed on the PC.
# No admin rights required; nothing is installed system-wide.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
  $root = Split-Path -Parent $PSScriptRoot
  $runtimeDir = Join-Path $root 'runtime'
  $nodeDir = Join-Path $runtimeDir 'node'
  $nodeExe = Join-Path $nodeDir 'node.exe'

  function Test-NodeExe([string]$exe) {
    if (-not (Test-Path -LiteralPath $exe)) { return $false }
    try {
      $ver = & $exe -p "process.versions.node" 2>$null
      if ($LASTEXITCODE -ne 0 -or -not $ver) { return $false }
      $major = [int]($ver.ToString().Split('.')[0])
      return ($major -ge 20)
    } catch {
      return $false
    }
  }

  if (Test-NodeExe $nodeExe) {
    Write-Host ("Portable Node.js already present: " + $nodeExe)
    exit 0
  }

  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

  $arch = 'x64'
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' }
  $fileKey = "win-$arch-zip"

  Write-Host 'Fetching Node.js LTS version list from nodejs.org...'
  $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing -TimeoutSec 30
  $lts = $index | Where-Object { $_.lts -and ($_.files -contains $fileKey) } | Select-Object -First 1
  if (-not $lts) { throw 'Could not find a Node.js LTS build for this architecture.' }

  $ver = [string]$lts.version
  $zipName = "node-$ver-win-$arch.zip"
  $url = "https://nodejs.org/dist/$ver/$zipName"
  New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
  $zipPath = Join-Path $runtimeDir $zipName

  Write-Host ("Downloading " + $url)
  Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing -TimeoutSec 300

  $extractDir = Join-Path $runtimeDir ("_extract_" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
  Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
  Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue

  $inner = Get-ChildItem -LiteralPath $extractDir -Directory | Select-Object -First 1
  if (-not $inner) { throw 'Downloaded archive has unexpected structure.' }

  if (Test-Path -LiteralPath $nodeDir) {
    Remove-Item -LiteralPath $nodeDir -Recurse -Force
  }
  Move-Item -LiteralPath $inner.FullName -Destination $nodeDir
  Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue

  if (-not (Test-NodeExe $nodeExe)) { throw 'node.exe did not start after extraction.' }

  Write-Host ("Portable Node.js installed: " + $ver + " -> " + $nodeDir)
  exit 0
} catch {
  Write-Host ("[bootstrap-node] " + $_.Exception.Message)
  exit 1
}
