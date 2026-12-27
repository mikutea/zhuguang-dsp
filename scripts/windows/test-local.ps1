#requires -Version 5.1
# Run from source or a release. This test does not register, query or stop system tasks.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$manager = Join-Path $PSScriptRoot 'manage.ps1'
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$testFolder = [IO.Path]::Combine($temp, 'dyson-next-test-' + [Guid]::NewGuid().ToString('N'))
$root = [IO.Path]::Combine($testFolder, 'Dyson Control Next')
$npmMock = [IO.Path]::Combine($testFolder, 'local-only.cjs')
$utf8 = [Text.UTF8Encoding]::new($false)

function Assert-Fixture([bool]$Ok, [string]$Label) {
    if (!$Ok) { throw ('Fixture failed: ' + $Label) }
}

function Assert-Refused([scriptblock]$Op, [string]$Expected) {
    $failed = $false
    try {
        & $Op *>&1 | ForEach-Object {
            Assert-Fixture ([string]$_ -notmatch 'fixture-private-detail') 'validator output must stay private'
        }
    }
    catch {
        $failed = $true
        Assert-Fixture ($_.Exception.Message -notmatch 'fixture-private-detail') 'validator error must stay private'
        if ($_.Exception.Message -notmatch $Expected) { throw }
    }
    Assert-Fixture $failed ('Expected rejection: ' + $Expected)
}

function Set-TestSettings([string]$Folder, [string]$Reject = '') {
    $settings = @{ mode = 'windows'; port = 13026; reject = $Reject; dataDir = $Folder; backupDir = $Folder;
        packagesDir = $Folder; lockFile = $Folder; game = @{ root = $Folder; saveDirectory = $Folder;
            logFile = $Folder; bridgeDirectory = $Folder; bridgeSecretFile = $Folder } }
    [IO.File]::WriteAllText($private, ($settings | ConvertTo-Json -Depth 4), $utf8)
}

function New-TestBundle([string]$Version, [string]$Extra = '') {
    $file = [IO.Path]::Combine($testFolder, [Guid]::NewGuid().ToString('N') + '.zip')
    $zip = [IO.Compression.ZipFile]::Open($file, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $paths = @('package.json','package-lock.json','dist/server/index.js','dist/server/cli.js','dist/server/host/check.js',
            'dist/shared/contracts.js','dist/web/index.html','dist/web/assets/test.js','control.config.example.json',
            'scripts/windows/manage.ps1','scripts/windows/release.ps1','scripts/windows/startup.ps1','docs/windows.md')
        if ($Extra) { $paths += $Extra }
        foreach ($name in $paths) {
            $entry = $zip.CreateEntry($name)
            if ($Extra -and $name -eq $Extra -and $name -eq 'docs/link.md') { $entry.ExternalAttributes = -1577123840 }
            $stream = $entry.Open()
            try {
                $text = if ($name -eq 'package.json') {
                    @{ name = 'dyson-control'; version = $Version; type = 'module' } | ConvertTo-Json -Compress
                } elseif ($name -eq 'dist/server/cli.js') {
                    @'
import fs from 'node:fs'
const [, , command, file] = process.argv
if (command !== 'validate' || !file || process.argv.length !== 4) process.exit(2)
const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const settings = JSON.parse(fs.readFileSync(file, 'utf8'))
// During rollback a second writer must be refused, even between validators.
try { fs.closeSync(fs.openSync(file, 'r+')); process.exit(3) }
catch (e) { if (!['EACCES', 'EPERM', 'EBUSY'].includes(e.code)) throw e }
fs.appendFileSync(file + '.checks', version + '\n')
if (settings.reject === version) {
  console.log('fixture-private-detail')
  console.error('fixture-private-detail')
  process.exit(4)
}
'@
                } else { 'fixture' }
                $payload = $utf8.GetBytes($text)
                $stream.Write($payload, 0, $payload.Length)
            } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    return @{ Archive = $file; Sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash; InstallRoot = $root; Offline = $true; NpmCli = $npmMock }
}

[void][IO.Directory]::CreateDirectory($testFolder)
try {
    $cli = "const fs = require('node:fs'); if (!['ci','--offline','--ignore-scripts','--omit=dev','--bin-links=false'].every(v=>process.argv.includes(v))) process.exit(3); fs.mkdirSync('node_modules');"
    [IO.File]::WriteAllText($npmMock, $cli, $utf8)
    $a = New-TestBundle '1.0.0-rc.1'
    $b = New-TestBundle '1.0.0-rc.2'
    $preview = & $manager -Action Install @a
    Assert-Fixture ($preview.preview -and !(Test-Path -LiteralPath $root)) 'preview is read-only'
    $private = Join-Path $testFolder 'test only.json'
    Set-TestSettings $temp
    Assert-Refused { & $manager -Action Install @a -ConfigPath $private -Apply } 'separate from all private data'
    $wrong = $a.Clone()
    $wrong.Sha256 = '0' * 64
    Assert-Refused { & $manager -Action Install @wrong -Apply } 'SHA-256'
    foreach ($path in @('../outside.txt','dist/web/../escape.js','dist/web/CON.js','dist/web/INDEX.HTML','docs/link.md','docs/images/other.webp','docs/images/cover.svg','docs/images/other.png','docs/images/starlight.png.exe','private.json','dist/server/index.js','dist/server/node_modules/dummy.js','dist/web/.config.js')) {
        $bad = New-TestBundle '1.0.0' $path
        Assert-Refused { & $manager -Action Install @bad -Apply } 'Unsafe|unexpected|duplicate|Links'
    }
    Assert-Fixture (!(Test-Path -LiteralPath $root)) 'invalid zip has no side effects'
    $install = & $manager -Action Install @a -Apply
    Assert-Fixture ($install.active -eq '1.0.0-rc.1' -and !$install.healthChecked) 'directory install'
    Assert-Refused { & $manager -Action Upgrade @a -Apply } 'exists'
    [IO.File]::WriteAllText($npmMock, 'process.exit(5)', $utf8)
    Assert-Refused { & $manager -Action Upgrade @b -Apply } 'Dependency'
    Assert-Fixture ((& $manager -Action Status -InstallRoot $root).active -eq '1.0.0-rc.1') 'failed dependency stage keeps active release'
    [IO.File]::WriteAllText($npmMock, $cli, $utf8)
    $upgrade = & $manager -Action Upgrade @b -Apply
    Assert-Fixture ($upgrade.active -eq '1.0.0-rc.2') 'upgrade'
    $previous = [IO.Path]::Combine($root, 'versions\1.0.0-rc.1\dist\server\index.js')
    [IO.File]::WriteAllText($previous, 'different', $utf8)
    Assert-Refused { & $manager -Action Rollback -InstallRoot $root -Apply } 'changed'
    [IO.File]::WriteAllText($previous, 'fixture', $utf8)
    $data = Join-Path $testFolder 'private data'
    $checks = $private + '.checks'
    $record = Join-Path $root 'panel-next.json'
    $before = [IO.File]::ReadAllText($record)
    Set-TestSettings $data '1.0.0-rc.2'
    $preview = & $manager -Action Rollback -InstallRoot $root -ConfigPath $private
    Assert-Fixture ($preview.preview -and !(Test-Path -LiteralPath $checks)) 'rollback preview runs no CLI'
    Assert-Refused { & $manager -Action Rollback -InstallRoot $root -StartupTask -Apply } 'configuration path'
    Assert-Refused { & $manager -Action Rollback -InstallRoot $root -ConfigPath $private -Apply } 'active release'
    Assert-Fixture ([IO.File]::ReadAllText($record) -ceq $before -and
        [IO.File]::ReadAllText($checks).Trim() -ceq '1.0.0-rc.2') 'incompatible active release stops before target'
    Set-TestSettings $data '1.0.0-rc.1'
    & {
        # Load the manager without touching tasks, then substitute in-memory task operations.
        . $manager -Action Status -InstallRoot $root -ConfigPath $private -StartupTask -Apply | Out-Null
        $Action = 'Rollback'
        $sim = @{ checked = $false; changed = $false }
        function Get-OwnedPanelTask([object]$Expected) {
            $sim.checked = $Expected.version -ceq '1.0.0-rc.2'
            return @{ State = 'Ready' }
        }
        function Set-PanelTask { $sim.changed = $true; throw 'Unexpected task switch' }
        $installed = Read-PanelDocument $record
        $installed.startup = $true
        Set-PanelDocument $record $installed
        $withTask = [IO.File]::ReadAllText($record)
        Assert-Refused { Invoke-PanelManagement } 'rollback target'
        Assert-Fixture ($sim.checked -and !$sim.changed -and [IO.File]::ReadAllText($record) -ceq $withTask) 'task and selection unchanged'
        $installed.startup = $false
        Set-PanelDocument $record $installed
    }
    Assert-Fixture (([IO.File]::ReadAllLines($checks) -join ',') -ceq '1.0.0-rc.2,1.0.0-rc.2,1.0.0-rc.1') 'active and target validators'
    Set-TestSettings $data
    $checked = & $manager -Action Rollback -InstallRoot $root -ConfigPath $private -Apply
    Assert-Fixture ($checked.active -eq '1.0.0-rc.1' -and [IO.File]::ReadAllLines($checks).Length -eq 5) 'compatible rollback'
    $back = & $manager -Action Rollback -InstallRoot $root -Apply
    Assert-Fixture ($back.active -eq '1.0.0-rc.2' -and [IO.File]::ReadAllLines($checks).Length -eq 5) 'directory rollback without configuration'
    $removed = & $manager -Action Uninstall -InstallRoot $root -Apply
    Assert-Fixture (!$removed.active -and !(Test-Path -LiteralPath $previous)) 'uninstall'
    $retired = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'retired-*')
    Assert-Fixture ($retired.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $retired[0].FullName '1.0.0-rc.1\dist\server\index.js'))) 'recoverable local archive'
    # Exercise the recovery branch in memory. No Windows cmdlet, process or port is touched.
    & {
        . (Join-Path $PSScriptRoot 'release.ps1')
        . (Join-Path $PSScriptRoot 'startup.ps1')
        $sim = @{ active = 'old'; failed = @('new'); checked = '' }
        function Get-OwnedPanelTask([object]$Expected) {
            if (!$sim.active) { return $null }
            Assert-Fixture ($sim.active -eq $Expected.version) 'mock ownership'
            return @{ State = 'Ready' }
        }
        function Register-PanelCandidate([object]$To, [bool]$Replace) {
            Assert-Fixture ($Replace -eq [bool]$sim.active) 'mock replacement'
            $sim.active = $To.version
        }
        function Start-PanelCandidate([object]$To) {
            Assert-Fixture ($To.version -eq $sim.active) 'mock startup'
            if ($sim.failed -contains $To.version) { throw 'Candidate unavailable' }
            $sim.checked = $To.version
        }
        function Remove-PanelCandidate([object]$Candidate) {
            Assert-Fixture ($sim.active -eq $Candidate.version) 'mock candidate only'
            $sim.active = ''
        }
        $old = @{ version = 'old' }
        $new = @{ version = 'new' }
        Assert-Refused { Set-PanelTask $old $new } 'Previous panel restored and verified'
        Assert-Fixture ($sim.active -eq 'old' -and $sim.checked -eq 'old') 'verified failed candidate recovery'
        $sim.failed = @('new', 'old')
        Assert-Refused { Set-PanelTask $old $new } 'recovery could not be verified'
    }
    Write-Output ('PASS PowerShell ' + $PSVersionTable.PSVersion.ToString() + ' - preview, checksum, unsafe paths, links, duplicates, install, failed upgrade, upgrade, tamper rejection, guarded and unconfigured rollback, recoverable uninstall, candidate recovery. npm and startup stubs. No tasks or services.')
} finally {
    $absolute = [IO.Path]::GetFullPath($testFolder)
    Assert-Fixture ([IO.Path]::GetDirectoryName($absolute) -ieq $temp -and [IO.Path]::GetFileName($absolute) -cmatch '^dyson-next-test-[a-f0-9]{32}$') 'temporary root containment'
    $links = @(Get-ChildItem -LiteralPath $absolute -Force -Recurse | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
    Assert-Fixture (!$links.Count -and !((Get-Item -LiteralPath $absolute).Attributes -band [IO.FileAttributes]::ReparsePoint)) 'no links in temporary fixture'
    Remove-Item -LiteralPath $absolute -Recurse -Force
}
