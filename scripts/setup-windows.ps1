#Requires -Version 5.1
# ============================================================
#  Agent Island — one-shot Windows setup + build
#
#  Run from the repo root:
#    powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1
#
#  Installs anything missing (Node.js, pnpm, Rust MSVC, VS Build Tools,
#  WebView2), then installs dependencies, runs tests, and builds the
#  MSI + NSIS installers. Safe to re-run.
# ============================================================
$ErrorActionPreference = "Stop"

function Test-Cmd($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
              [Environment]::GetEnvironmentVariable("Path", "User")
}

Write-Host "=== Agent Island: Windows setup and build ===" -ForegroundColor Cyan

if (-not (Test-Cmd winget)) {
  throw "winget is not available. Install the tools listed in docs\INSTALL.md manually, then re-run."
}

# --- Node.js ---
if (-not (Test-Cmd node)) {
  Write-Host "Installing Node.js LTS (winget)..."
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  Refresh-Path
}
if (-not (Test-Cmd node)) { throw "Node.js is still missing - install it from https://nodejs.org and re-run." }
Write-Host "Node.js: $(node --version)"

# --- pnpm ---
if (-not (Test-Cmd pnpm)) {
  Write-Host "Enabling pnpm via corepack..."
  corepack enable 2>$null
  if (-not (Test-Cmd pnpm)) { npm install -g pnpm }
  Refresh-Path
}
if (-not (Test-Cmd pnpm)) { throw "pnpm is still missing - run 'npm install -g pnpm' and re-run." }
Write-Host "pnpm: $(pnpm --version)"

# --- Rust (stable, MSVC) ---
if (-not ((Test-Cmd rustup) -or (Test-Cmd rustc))) {
  Write-Host "Installing Rust (winget)..."
  winget install --id Rustlang.Rustup -e --accept-source-agreements --accept-package-agreements
  Refresh-Path
}
if (-not (Test-Cmd rustc)) { throw "Rust is still missing - install it from https://rustup.rs and re-run." }
rustup default stable
rustup target add x86_64-pc-windows-msvc
Write-Host "rustc: $(rustc --version)"

# --- MSVC linker (VS Build Tools, C++ workload) ---
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
$hasVC = $false
if (Test-Path $vswhere) {
  $hits = & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  $hasVC = ($hits | Measure-Object).Count -gt 0
}
if (-not $hasVC -and -not (Test-Cmd cl)) {
  Write-Host "Installing Visual Studio Build Tools + C++ workload (this takes 10-20 minutes)..."
  winget install --id Microsoft.VisualStudio.2022.BuildTools -e --accept-source-agreements --accept-package-agreements --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
} else {
  Write-Host "MSVC C++ tools: found"
}

# --- WebView2 runtime (informational; installers embed a bootstrapper) ---
$wv2 = Test-Path "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
if (-not $wv2) { Write-Host "WebView2 runtime not detected in registry (usually fine on Win10/11 - installers embed a bootstrapper)." }
else { Write-Host "WebView2 runtime: found" }

# --- Build ---
$repo = Split-Path $PSScriptRoot -Parent
Push-Location $repo
try {
  Write-Host "Installing workspace dependencies..."
  pnpm install
  if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }

  Write-Host "Building packages (contracts -> core -> daemon -> UI)..."
  pnpm build
  if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }

  Write-Host "Running test suite..."
  pnpm test

  Write-Host "Building the app: MSI + NSIS installers..."
  pnpm --filter "@agent-island/island" tauri build
  if ($LASTEXITCODE -ne 0) { throw "tauri build failed" }

  Write-Host ""
  Write-Host "=== DONE ===" -ForegroundColor Green
  Get-ChildItem "apps\island\src-tauri\target\release\bundle\nsis\*.exe",
                "apps\island\src-tauri\target\release\bundle\msi\*.msi" -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host "INSTALLER: $($_.FullName)" -ForegroundColor Green }
  Write-Host "Install by double-clicking the NSIS setup .exe (or the .msi)."
  Write-Host "The island appears top-center; Ctrl+Shift+Space toggles it; the tray icon has Open / Settings / History / Quit."
} finally { Pop-Location }
