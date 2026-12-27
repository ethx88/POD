# Keep the Windows CLI local to this checkout. The release ZIP also supplies the runtime.
$ErrorActionPreference = 'Stop'
$tools = Join-Path $PSScriptRoot '../release/tools/0.11.1'
New-Item -ItemType Directory -Force -Path $tools | Out-Null
$archive = Join-Path $tools 'nsh.zip'
Invoke-WebRequest 'https://github.com/longbridge/nsh/releases/download/v0.11.1/nsh-windows-x86_64.zip' -OutFile $archive
if ((Get-FileHash $archive -Algorithm SHA256).Hash -ne '1fd76c6694523373cdcc0e7fdc9c9c18d3e8d4e8bd88e7c925d0a51134435be6') {
  throw 'NSH archive checksum mismatch'
}
Expand-Archive -LiteralPath $archive -DestinationPath $tools -Force
$env:NSH_CLI = (Resolve-Path "$tools/nsh/bin/nsh.exe").Path
& $env:NSH_CLI --version
