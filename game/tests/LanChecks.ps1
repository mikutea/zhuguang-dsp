# Requires no game, credentials, LAN peer, or active server.
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ('zg-network-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -Path $work -ItemType Directory
$output = Join-Path $work 'LanChecks.exe'
try {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $compiler /nologo /optimize+ /warnaserror+ /target:exe "/out:$output" "$PSScriptRoot\..\TrustedLan.cs" "$PSScriptRoot\LanChecks.cs"
    if ($LASTEXITCODE) { throw 'LAN checks failed to compile.' }
    & $output
    if ($LASTEXITCODE) { throw 'LAN checks failed.' }
} finally {
    $dir = Get-Item -LiteralPath $work -Force
    if ($dir.Parent.FullName.TrimEnd('\') -ine [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') -or
        $dir.Name -cnotmatch '^zg-network-[a-f0-9]{32}$' -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Scratch directory changed. Inspect before cleanup.'
    }
    if ([IO.File]::Exists($output)) { [IO.File]::Delete($output) }
    [IO.Directory]::Delete($dir.FullName, $false)
}
