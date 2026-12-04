$ErrorActionPreference = 'Stop'

$appRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$repoRoot = (Resolve-Path (Join-Path $appRoot '..')).Path
$electronRoot = Join-Path $appRoot 'node_modules\electron'
$electronDist = Join-Path $electronRoot 'dist'
$electronPackager = Join-Path $appRoot 'node_modules\.bin\electron-packager.cmd'
$cacheDir = Join-Path $appRoot '.electron-cache'
$outputName = "release-js-prompt-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
$outputDir = Join-Path $repoRoot $outputName

if (-not (Test-Path -LiteralPath $electronDist -PathType Container)) {
  throw "本地 Electron 文件不存在：$electronDist。请先在 app_electron 目录运行 npm install。"
}
if (-not (Test-Path -LiteralPath $electronPackager -PathType Leaf)) {
  throw "Electron Packager 不存在：$electronPackager。请先在 app_electron 目录运行 npm install。"
}
if (Get-Process -Name 'artist-string-manager' -ErrorAction SilentlyContinue) {
  throw '请先关闭画师串管理器，再重新运行打包脚本。'
}

$electronVersion = (Get-Content (Join-Path $electronRoot 'package.json') -Raw | ConvertFrom-Json).version
$zipName = "electron-v$electronVersion-win32-x64.zip"
New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
$zipPath = Join-Path $cacheDir $zipName
if (-not (Test-Path -LiteralPath $zipPath -PathType Leaf)) {
  Write-Output "从本地 Electron $electronVersion 重建打包缓存…"
  Compress-Archive -Path (Join-Path $electronDist '*') -DestinationPath $zipPath -CompressionLevel NoCompression
}

Push-Location $appRoot
try {
  & $electronPackager . 'artist-string-manager' `
    --platform=win32 `
    --arch=x64 `
    "--electron-version=$electronVersion" `
    '--electron-zip-dir=.electron-cache' `
    '--no-tmpdir' `
    "--out=$outputDir" `
    '--ignore=release' `
    '--ignore=.electron-cache' `
    '--ignore=.dev-data' `
    '--ignore=data' `
    '--ignore=scripts/pack-dir.ps1' `
    '--ignore=node_modules'
  if ($LASTEXITCODE -ne 0) { throw "Electron Packager 失败，退出码：$LASTEXITCODE" }

  & node (Join-Path $appRoot 'prune-locales.cjs') (Join-Path $outputDir 'artist-string-manager-win32-x64')
  if ($LASTEXITCODE -ne 0) { throw "语言包清理失败，退出码：$LASTEXITCODE" }
} finally {
  Pop-Location
}

$exePath = Join-Path $outputDir 'artist-string-manager-win32-x64\artist-string-manager.exe'
if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) { throw "打包完成但找不到 exe：$exePath" }
Get-Item -LiteralPath $exePath | Select-Object FullName, Length, LastWriteTime
if (Test-Path -LiteralPath $zipPath -PathType Leaf) { Remove-Item -LiteralPath $zipPath -Force }
if ((Test-Path -LiteralPath $cacheDir -PathType Container) -and -not (Get-ChildItem -LiteralPath $cacheDir -Force | Select-Object -First 1)) { Remove-Item -LiteralPath $cacheDir -Force }
