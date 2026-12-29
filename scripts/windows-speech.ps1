# Builds the speech helper for Windows into speech/bin, with the Visual C++ runtime files it needs beside it.
# ONNX Runtime needs those files, and a PC without them couldn't start the helper, so it got no transcripts.
# They come from Visual Studio's folder for shipping with apps. Run it from the repository, before `tauri build`.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$target = 'x86_64-pc-windows-msvc'
$bin = 'speech/bin'
$runtime = 'msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll' # the same list as in tauri.speech.conf.json

cargo build --release --locked --manifest-path speech/Cargo.toml --target $target --target-dir speech/target
if ($LASTEXITCODE) { throw 'The speech helper did not build.' }
New-Item -ItemType Directory -Force -Path $bin | Out-Null
Copy-Item "speech/target/$target/release/tinynotes-speech.exe" "$bin/tinynotes-speech-$target.exe"

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$from = & $vswhere -products * -property installationPath |
  ForEach-Object { Get-ChildItem "$_/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT" -Directory -ErrorAction SilentlyContinue } |
  Where-Object { $d = $_.FullName; -not ($runtime | Where-Object { -not (Test-Path (Join-Path $d $_)) }) } |
  Sort-Object { [version](Get-Item (Join-Path $_.FullName 'msvcp140.dll')).VersionInfo.FileVersionRaw } | Select-Object -Last 1
if (-not $from) { throw 'No Visual C++ redistributable files here. Add "C++ Redistributable Update" in the Visual Studio Installer.' }
foreach ($f in $runtime) {
  Copy-Item (Join-Path $from.FullName $f) "$bin/$f"
  if ((Get-AuthenticodeSignature "$bin/$f").Status -ne 'Valid') { throw "$f is not signed by Microsoft." }
}

# Nothing from the Visual C++ runtime may be left for the PC to have.
$needs = Get-ChildItem $bin -File | ForEach-Object {
  [regex]::Matches([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($_.FullName)), '(?i)\b(msvcp|vcruntime|concrt|vcomp)\d+[a-z0-9_]*\.dll') | ForEach-Object { $_.Value.ToLowerInvariant() }
} | Sort-Object -Unique
$missing = $needs | Where-Object { $_ -notin $runtime }
if ($missing) { throw "The speech helper also needs: $($missing -join ', ')" }
& "$bin/tinynotes-speech-$target.exe" --check
if ($LASTEXITCODE) { throw 'The speech helper does not start.' }
"Runtime files from $($from.FullName). Needed: $($needs -join ', ')"
