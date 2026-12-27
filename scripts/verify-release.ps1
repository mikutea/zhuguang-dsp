#requires -Version 5.1
[CmdletBinding()]
param([string]$Archive, [switch]$Offline)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$project = Split-Path -LiteralPath $PSScriptRoot
$manager = Join-Path $PSScriptRoot 'windows\manage.ps1'
$package = Get-Content -LiteralPath (Join-Path $project 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$name = 'dyson-control-' + $package.version + '-windows.zip'
if (!$Archive) { $Archive = Join-Path $project ('_artifacts\' + $name) }
$archiveFile = (Resolve-Path -LiteralPath $Archive).ProviderPath
$stamp = (Get-Content -LiteralPath ($archiveFile + '.sha256') -Encoding UTF8 -Raw).Trim()
$digest = (Get-FileHash -LiteralPath $archiveFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($stamp -cne ($digest + '  ' + $name)) { throw 'The archive and its SHA-256 sidecar do not match.' }

$parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$instance = 'dyson-release-check-' + [Guid]::NewGuid().ToString('N')
$test = [IO.Path]::Combine($parent,$instance)
$root = [IO.Path]::Combine($test,'Dyson Control Next')
if (Test-Path -LiteralPath $test) { throw 'Expected a new, isolated workspace.' }
[void][IO.Directory]::CreateDirectory($test)
$local = Join-Path $test $name
Copy-Item -LiteralPath $archiveFile -Destination $local
$release = @{ Archive = $local; Sha256 = $digest; InstallRoot = $root; Offline = $Offline }
$preview = & $manager -Action Install @release
if ((Test-Path -LiteralPath $root) -or !$preview.preview -or $preview.target -cne $package.version) { throw 'Preview failed.' }
$installed = & $manager -Action Install @release -Apply
$selected = & $manager -Action Status -InstallRoot $root
if ($selected.active -cne $package.version -or $selected.startupRegistered) { throw 'Unexpected deployment selection.' }
$folder = [IO.Path]::Combine($root,'versions',$selected.active)
$demo = [IO.Path]::Combine($test,'fixture')
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
& $node (Join-Path $PSScriptRoot 'verify-installed.mjs') $folder $demo
if ($LASTEXITCODE -ne 0) { throw 'Installed runtime verification failed.' }
$uninstall = & $manager -Action Uninstall -InstallRoot $root -Apply
$inactive = & $manager -Action Status -InstallRoot $root
if ($inactive.active -or !(Test-Path -LiteralPath (Join-Path $demo 'dyson.sqlite'))) { throw 'Uninstall did not preserve demo data.' }
$retired = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'retired-*')
if ($retired.Count -ne 1) { throw 'Expected a recoverable retirement.' }
# On failure leave the unique temporary fixture available for diagnosis.
$check = (Resolve-Path -LiteralPath $test).ProviderPath
if ($check -ine [IO.Path]::Combine($parent,$instance) -or $instance -notmatch '^dyson-release-check-[a-f0-9]{32}$' -or
    ((Get-Item -LiteralPath $check -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Get-ChildItem -LiteralPath $check -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })) {
    throw 'Refusing cleanup outside the isolated workspace.'
}
Remove-Item -LiteralPath $check -Recurse -Force
Write-Output ('Verified real npm installation, checksum, HTTP, and recoverable uninstall for ' + $name)
