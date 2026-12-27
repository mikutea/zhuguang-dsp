[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][string]$OutDir,
    [Parameter(Mandatory)][string]$TrustedOrigin,
    [string]$DataDir,
    [switch]$DirectOnly
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\scripts\selfhost\path-policy.ps1')
$uri=[Uri]$TrustedOrigin
if($TrustedOrigin -cnotmatch '^https://[a-z0-9.-]+(:[1-9][0-9]{0,4})?$' -or
    $uri.HostNameType -ne 'Dns' -or $uri.Host.Length -gt 253 -or $uri.Host -notmatch '\.' -or
    ($uri.Host.Split('.') | Where-Object { $_ -notmatch '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' } | Measure-Object).Count -or
    $TrustedOrigin -cne $uri.GetLeftPart('Authority')) {throw 'Use the exact canonical HTTPS origin with a DNS host'}
Assert-DysonPath $GameRoot Directory
Assert-DysonPath $ProfileRoot Directory
Assert-DysonPath $OutDir New
Assert-DysonPath ([IO.Path]::GetDirectoryName($OutDir)) Directory
Assert-DysonSeparate @($OutDir, $GameRoot)
Assert-DysonSeparate @($OutDir, $ProfileRoot)
if(!$DirectOnly) {
    if(!$DataDir){throw 'Specify the private absolute server data directory, or build with -DirectOnly'}
    Assert-DysonPath $DataDir Directory
    Assert-DysonSeparate @($OutDir, $GameRoot, $DataDir)
    Assert-DysonSeparate @($ProfileRoot, $DataDir)
}
$destination=$OutDir
$core=Join-Path $ProfileRoot 'BepInEx\core'
$managed=Join-Path $GameRoot 'DSPGAME_Data\Managed'
$neb=Join-Path $ProfileRoot 'BepInEx\plugins\nebula-NebulaMultiplayerMod'
$api=Join-Path $ProfileRoot 'BepInEx\plugins\nebula-NebulaMultiplayerModApi\NebulaAPI.dll'
$refs=@("$core\BepInEx.dll","$core\0Harmony.dll","$managed\Assembly-CSharp.dll",
        "$managed\UnityEngine.CoreModule.dll","$managed\UnityEngine.dll","$managed\netstandard.dll",
        "$neb\NebulaWorld.dll","$neb\NebulaModel.dll","$neb\NebulaNetwork.dll",$api,"$neb\websocket-sharp.dll") | ForEach-Object {
    Assert-DysonPath $_ File
    "/reference:$_"
}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$sha=[Security.Cryptography.SHA256]::Create()
try{$slot=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($TrustedOrigin))).Replace('-','').ToLowerInvariant().Substring(0,24)}
finally{$sha.Dispose()}
$null=New-Item -ItemType Directory -Path $destination
$site=Join-Path $destination 'GateSite.g.cs'
[IO.File]::WriteAllText($site,('internal static class GateSite { internal const string Origin = "'+$TrustedOrigin+'"; internal const string Slot = "'+$slot+'"; }'),[Text.Encoding]::ASCII)
$direct=Join-Path $destination 'ZhuguangDirect.dll'
& $csc /nologo /noconfig /warnaserror+ /optimize+ /target:library "/out:$direct" $refs /reference:System.dll /reference:System.Core.dll "$PSScriptRoot\ZhuguangDirect.cs" "$PSScriptRoot\AdvisorMemory.cs" $site
if($LASTEXITCODE){throw 'Direct plugin build failed'}
$outputs=@($direct)
if(!$DirectOnly){
    $server=Join-Path $destination 'ZhuguangAccess.dll'
    $client=Join-Path $destination 'ZhuguangEntry.dll'
    $binding=Join-Path $destination 'HostBinding.g.cs'
    $folder=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([IO.Path]::Combine($DataDir,'game-entry')))
    [IO.File]::WriteAllText($binding,('internal static class HostBinding { internal const string Encoded = "'+$folder+'"; }'),[Text.Encoding]::ASCII)
    & $csc /nologo /warnaserror+ /optimize+ /target:library /define:SELF_HOST "/out:$server" $refs "$PSScriptRoot\ServerAccess.cs" "$PSScriptRoot\AccessBroker.cs" $binding
    if($LASTEXITCODE){throw 'Server access build failed'}
    & $csc /nologo /warnaserror+ /optimize+ /target:library "/out:$client" $refs "$PSScriptRoot\ClientEntry.cs" "$PSScriptRoot\ClientProof.cs" $site
    if($LASTEXITCODE){throw 'Client entry build failed'}
    $outputs+=$server,$client
}
Get-FileHash -LiteralPath $outputs -Algorithm SHA256 | Select-Object @{n='File';e={[IO.Path]::GetFileName($_.Path)}},Hash
