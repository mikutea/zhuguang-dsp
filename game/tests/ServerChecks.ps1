# Requires Windows .NET Framework, the reviewed release archives and local Unity reference assemblies.
# A fresh scratch directory is used. No DLL is installed in a game or copied to a live profile.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Packages,
    [Parameter(Mandatory=$true)][string]$Managed,
    [Parameter(Mandatory=$true)][string]$WorkDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = Split-Path -Parent $PSScriptRoot
$archives = (Resolve-Path -LiteralPath $Packages).ProviderPath
$game = (Resolve-Path -LiteralPath $Managed).ProviderPath
$work = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WorkDir)
if (Test-Path -LiteralPath $work) { throw 'Use a new scratch directory for the server checks.' }
$test = Join-Path $work 'isolated-tests'
$production = Join-Path $work 'build\BepInEx\plugins\ZhuguangAccess'
[IO.Directory]::CreateDirectory($test) | Out-Null
[IO.Directory]::CreateDirectory($production) | Out-Null

function Read-CheckedPluginPackage([string]$ArchiveName, [string]$Hash, [string]$Prefix, [string[]]$Names) {
    $path = Join-Path $archives $ArchiveName
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $Hash) {
        throw "Unreviewed package $ArchiveName"
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        foreach ($name in $Names) {
            $entry = $zip.GetEntry($Prefix + $name)
            if ($null -eq $entry) { throw "Missing test dependency $name" }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,(Join-Path $test $name))
        }
    } finally { $zip.Dispose() }
}

Read-CheckedPluginPackage 'xiaoye97-BepInEx-5.4.17.zip' 'EA24D1C33FA63BE98768D65057A79002A77A5FB20DAB3C7E072CBD3044A1B9FE' 'BepInExPack/BepInEx/core/' @(
    'BepInEx.dll','0Harmony.dll','Mono.Cecil.dll','MonoMod.Utils.dll','MonoMod.RuntimeDetour.dll'
)
Read-CheckedPluginPackage 'nebula-NebulaMultiplayerMod-0.9.27.zip' '8A225F43AC20C4B8332E9F6495397466BD5EC16700288689EDFFCD3D859C1A04' '' @(
    'NebulaNetwork.dll','NebulaModel.dll','NebulaWorld.dll','websocket-sharp.dll',
    'K4os.Compression.LZ4.dll','K4os.Compression.LZ4.Streams.dll','K4os.Hash.xxHash.dll','Open.Nat.dll','discord_game_sdk_dotnet.dll'
)
Read-CheckedPluginPackage 'nebula-NebulaMultiplayerModApi-2.1.0.zip' 'E3E7849C616798EF45BD2B50938BAFE632E8FDA10C5D2DA4EBD7BBBE7E83BBA0' '' @('NebulaAPI.dll')

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$flags = @('/nologo','/optimize+','/warnaserror+')
$flags += @('BepInEx.dll','0Harmony.dll','NebulaAPI.dll','NebulaModel.dll','NebulaNetwork.dll','websocket-sharp.dll') |
    ForEach-Object { "/reference:$test\$_" }
$flags += @('UnityEngine.CoreModule.dll','UnityEngine.dll','netstandard.dll') | ForEach-Object { "/reference:$game\$_" }

$oldTemp = $env:TEMP
$oldTmp = $env:TMP
Push-Location -LiteralPath $test
try {
    $env:TEMP = $test
    $env:TMP = $test
    # Compile the real payload separately. Only the fixture assembly links the synthetic broker.
    & $compiler $flags /target:library "/out:$production\ZhuguangAccess.dll" "$source\ServerAccess.cs" "$source\AccessBroker.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Server plugin compilation failed.' }
    & $compiler $flags /target:library /out:FixtureAccess.dll "$source\ServerAccess.cs" "$PSScriptRoot\ServerBroker.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Fixture plugin compilation failed.' }
    & $compiler $flags /target:exe /out:ServerChecks.exe /reference:FixtureAccess.dll "$PSScriptRoot\ServerChecks.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Server checks compilation failed.' }
    & "$test\ServerChecks.exe" $game "$production\ZhuguangAccess.dll"
    if ($LASTEXITCODE -ne 0) { throw 'Production DLL load checks failed.' }
    & "$test\ServerChecks.exe" $game
    if ($LASTEXITCODE -ne 0) { throw 'Server checks failed.' }
    Get-FileHash -LiteralPath "$production\ZhuguangAccess.dll" -Algorithm SHA256
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    Pop-Location
}
