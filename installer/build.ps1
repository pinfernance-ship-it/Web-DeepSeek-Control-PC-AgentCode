param(
  [string]$IsccPath = $env:ISCC_PATH,
  [string]$NodeExe = ''
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $scriptDir
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$pkg.version
$buildDir = Join-Path $root 'build'
$stageRoot = Join-Path $buildDir 'installer-stage'
$stageApp = Join-Path $stageRoot 'app'
$distDir = Join-Path $root 'dist'

# ---------- Inno Setup compiler ----------
if (-not $IsccPath -or -not (Test-Path -LiteralPath $IsccPath)) {
  $candidates = @()
  $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  $candidates += @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe'
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { $IsccPath = $c; break }
  }
}
if (-not $IsccPath -or -not (Test-Path -LiteralPath $IsccPath)) {
  throw 'Inno Setup 6 not found. Install it from https://jrsoftware.org/isdl.php or set ISCC_PATH.'
}
Write-Host ("ISCC: " + $IsccPath)

# ---------- Dependencies (playwright-core) ----------
if (-not (Test-Path -LiteralPath (Join-Path $root 'node_modules\playwright-core\package.json'))) {
  Write-Host 'Installing npm dependencies...'
  Push-Location $root
  try {
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
  } finally {
    Pop-Location
  }
}

# ---------- Portable Node.js (only node.exe is bundled) ----------
$cacheDir = Join-Path $buildDir 'node-cache'
$cachedNode = Join-Path $cacheDir 'node.exe'
if (-not $NodeExe) {
  if (Test-Path -LiteralPath $cachedNode) {
    $NodeExe = $cachedNode
  } elseif (Test-Path -LiteralPath (Join-Path $root 'runtime\node\node.exe')) {
    $NodeExe = Join-Path $root 'runtime\node\node.exe'
  } else {
    Write-Host 'Portable Node.js not found, downloading via scripts\bootstrap-node.ps1...'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\bootstrap-node.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Node.js bootstrap failed.' }
    $NodeExe = Join-Path $root 'runtime\node\node.exe'
  }
}
if (-not (Test-Path -LiteralPath $NodeExe)) { throw ("node.exe not found: " + $NodeExe) }
New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
if ([System.IO.Path]::GetFullPath($NodeExe) -ne [System.IO.Path]::GetFullPath($cachedNode)) {
  Copy-Item -LiteralPath $NodeExe -Destination $cachedNode -Force
}
$NodeExe = $cachedNode
$nodeVer = (& $NodeExe -p "process.versions.node").ToString().Trim()
if ($LASTEXITCODE -ne 0 -or [int]($nodeVer.Split('.')[0]) -lt 20) {
  throw ("Bundled Node.js is not suitable: " + $nodeVer)
}
Write-Host ("Bundled Node.js: " + $nodeVer)

# ---------- Stage application files ----------
if (Test-Path -LiteralPath $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force }
New-Item -ItemType Directory -Path $stageApp -Force | Out-Null

function Copy-AppItem([string]$rel) {
  $from = Join-Path $root $rel
  if (-not (Test-Path -LiteralPath $from)) { throw ("Missing source item: " + $from) }
  $to = Join-Path $stageApp $rel
  $parent = Split-Path -Parent $to
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  Copy-Item -LiteralPath $from -Destination $to -Recurse -Force
}

foreach ($rel in @(
  'start-bridge.cmd',
  'README.md',
  'config.example.json',
  'package.json',
  'package-lock.json',
  'assets',
  'src',
  'scripts',
  'node_modules\playwright-core'
)) {
  Copy-AppItem $rel
}

# Extension without local extension/config.js (created on first run)
$extFrom = Join-Path $root 'extension'
$extTo = Join-Path $stageApp 'extension'
New-Item -ItemType Directory -Path $extTo -Force | Out-Null
Get-ChildItem -LiteralPath $extFrom -Force | Where-Object { $_.Name -ne 'config.js' } | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $extTo $_.Name) -Recurse -Force
}

# Bundled Node runtime
$nodeStageDir = Join-Path $stageApp 'runtime\node'
New-Item -ItemType Directory -Path $nodeStageDir -Force | Out-Null
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $nodeStageDir 'node.exe') -Force

# Safety: no local secrets / dev files in the staged application
foreach ($forbidden in @('config.json', 'extension\config.js', 'PLAN.md', 'SYSTEM_PROMPT.txt', '.git', 'browser-profile', 'screenshots', 'test')) {
  $p = Join-Path $stageApp $forbidden
  if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
}

# ---------- Compile installer ----------
New-Item -ItemType Directory -Path $distDir -Force | Out-Null
$iss = Join-Path $scriptDir 'pc-bridge.iss'
& $IsccPath ("/DAppVersion=" + $version) $iss
if ($LASTEXITCODE -ne 0) { throw ("ISCC failed with code " + $LASTEXITCODE) }

$out = Join-Path $distDir ("PC-Bridge-Setup-" + $version + ".exe")
if (-not (Test-Path -LiteralPath $out)) { throw ("Installer was not created: " + $out) }
$sizeMb = [Math]::Round((Get-Item -LiteralPath $out).Length / 1MB, 1)
Write-Host ("Installer ready: " + $out + " (" + $sizeMb + " MB)")
