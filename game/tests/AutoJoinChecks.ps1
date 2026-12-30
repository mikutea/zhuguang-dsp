# Uses the installed game's Mono runtime in a new console process. Never starts the game.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Packages,
    [Parameter(Mandatory)][string]$Managed,
    [Parameter(Mandatory)][string]$WorkDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = Split-Path -Parent $PSScriptRoot
$archives = (Resolve-Path -LiteralPath $Packages).ProviderPath
$game = (Resolve-Path -LiteralPath $Managed).ProviderPath
$work = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WorkDir)
if (Test-Path -LiteralPath $work) { throw 'Use a fresh directory for the join checks.' }
$null = New-Item -Path $work -ItemType Directory

function Copy-JoinDependencies([string]$package, [string]$hash, [string]$prefix, [string[]]$files) {
    $path = Join-Path $archives $package
    if ((Get-FileHash -LiteralPath $path).Hash -ne $hash) { throw "Unreviewed package $package" }
    $archive = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        foreach ($file in $files) {
            $entry = $archive.GetEntry($prefix + $file)
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,(Join-Path $work $file))
        }
    } finally { $archive.Dispose() }
}

Copy-JoinDependencies 'xiaoye97-BepInEx-5.4.17.zip' 'EA24D1C33FA63BE98768D65057A79002A77A5FB20DAB3C7E072CBD3044A1B9FE' 'BepInExPack/BepInEx/core/' @(
    'BepInEx.dll','0Harmony.dll','Mono.Cecil.dll','MonoMod.Utils.dll','MonoMod.RuntimeDetour.dll'
)
Copy-JoinDependencies 'nebula-NebulaMultiplayerMod-0.9.27.zip' '8A225F43AC20C4B8332E9F6495397466BD5EC16700288689EDFFCD3D859C1A04' '' @(
    'NebulaPatcher.dll','NebulaNetwork.dll','NebulaModel.dll','NebulaWorld.dll','websocket-sharp.dll',
    'K4os.Compression.LZ4.dll','K4os.Compression.LZ4.Streams.dll','K4os.Hash.xxHash.dll','Open.Nat.dll','discord_game_sdk_dotnet.dll'
)
Copy-JoinDependencies 'nebula-NebulaMultiplayerModApi-2.1.0.zip' 'E3E7849C616798EF45BD2B50938BAFE632E8FDA10C5D2DA4EBD7BBBE7E83BBA0' '' @('NebulaAPI.dll')

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$flags = @('/nologo','/optimize+','/warnaserror+')
$refs = @('BepInEx.dll','0Harmony.dll','NebulaAPI.dll','NebulaWorld.dll','NebulaModel.dll','NebulaNetwork.dll','websocket-sharp.dll') |
    ForEach-Object { "/reference:$work\$_" }
$refs += @('Assembly-CSharp.dll','UnityEngine.CoreModule.dll','UnityEngine.dll','netstandard.dll') |
    ForEach-Object { "/reference:$game\$_" }
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
Push-Location -LiteralPath $work
try {
    $env:TEMP = $env:TMP = $work
    $fixture = @'
internal static class GateSite {
    internal const string Origin = "https://example.invalid:9443";
    internal const string Slot = "fixture";
    internal const string EntryVersion = "1.2.3";
}
'@
    [IO.File]::WriteAllText("$work\GateSite.g.cs",$fixture,[Text.Encoding]::ASCII)
    & $compiler $flags /target:exe /out:MonoHost.exe "$PSScriptRoot\MonoHost.cs"
    if ($LASTEXITCODE) { throw 'Cannot build Mono host.' }
    & $compiler $flags $refs /target:exe /out:EntryPeer.exe "$PSScriptRoot\AutoJoinChecks.cs"
    if ($LASTEXITCODE) { throw 'Cannot build join checks.' }
    $src = @("$source\ClientEntry.cs","$source\ClientProof.cs","$work\GateSite.g.cs")
    & $compiler $flags $refs /target:library /out:Generic.dll $src
    if ($LASTEXITCODE) { throw 'Cannot build ordinary plugin.' }
    foreach ($case in 'off','malformed','join','manual','closed','leaving','reconnect','active','dedicated','submenu','return','locked','prompt','update-log','failure') {
        $switches = @('--zhuguang-auto-join')
        if ($case -eq 'off') { $switches = @() }
        if ($case -eq 'malformed') { $switches = @('--zhuguang-auto-join=true','--ZHUGUANG-AUTO-JOIN') }
        if ($case -eq 'join') { $switches += '--zhuguang-auto-join' }
        # Mono reports unresolved native rendering calls when Harmony compiles the
        # original GUI methods outside Unity. Retain its complete output in scratch.
        $output = & "$work\MonoHost.exe" $game $case @switches
        $status = $LASTEXITCODE
        $output | Set-Content -LiteralPath "$work\$case.log" -Encoding UTF8
        if ($status -ne 0 -or $output -cnotcontains "PASS $case") { throw "Automatic join check failed ($case)." }
        Write-Output "PASS $case"
    }
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    Pop-Location
}
