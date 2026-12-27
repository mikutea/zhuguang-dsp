# Run with Windows PowerShell 5.1 or PowerShell 7 on Windows.
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ('zg-advisor-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -Path $work -ItemType Directory
try {
    $profileRoot = Join-Path $work 'data'
    $null = New-Item -ItemType Directory -Path $profileRoot
    $output = Join-Path $work 'AdvisorChecks.exe'
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $compiler /nologo /optimize+ /warnaserror+ /target:exe "/out:$output" "$PSScriptRoot\..\AdvisorMemory.cs" "$PSScriptRoot\AdvisorChecks.cs"
    if ($LASTEXITCODE) { throw 'Advisor checks failed to compile.' }
    & $output $profileRoot
    if ($LASTEXITCODE) { throw 'Advisor checks failed.' }
} finally {
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    $current = (Get-Item -LiteralPath $work -Force)
    if ($current.Parent.FullName.TrimEnd('\') -ine $temp -or $current.Name -cnotmatch '^zg-advisor-[a-f0-9]{32}$' -or
        ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        @(Get-ChildItem -LiteralPath $work -Force -Recurse -Attributes ReparsePoint).Count) {
        throw 'Temporary directory changed. Inspect before cleanup.'
    }
    Remove-Item -LiteralPath $current.FullName -Recurse -Force
}
