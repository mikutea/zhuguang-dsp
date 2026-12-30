[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProfileRoot,
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][string]$OutDir,
    [Parameter(Mandatory)][string]$TrustedOrigin,
    [string]$DataDir,
    [switch]$DirectOnly,
    [string]$TrustedLanAddress,
    [ValidateRange(1,65535)][int]$LanPort = 8469,
    [string]$LanAdapterMac
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\scripts\selfhost\path-policy.ps1')
$uri=[Uri]$TrustedOrigin
if($TrustedOrigin -cnotmatch '^https://[a-z0-9.-]+(:[1-9][0-9]{0,4})?$' -or
    $uri.HostNameType -ne 'Dns' -or $uri.Host.Length -gt 253 -or $uri.Host -notmatch '\.' -or
    ($uri.Host.Split('.') | Where-Object { $_ -notmatch '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' } | Measure-Object).Count -or
    $TrustedOrigin -cne $uri.GetLeftPart('Authority')) {throw 'Use the exact canonical HTTPS origin with a DNS host'}
$paired=$PSBoundParameters.ContainsKey('TrustedLanAddress')
if(!$paired -and ($PSBoundParameters.ContainsKey('LanPort') -or $PSBoundParameters.ContainsKey('LanAdapterMac'))) {
    throw 'Specify the trusted LAN address or omit all LAN options.'
}
$directVersion='1.0.2'
$entryVersion='1.0.2'
$route=''
$adapterHash=''
if($paired) {
    if($DirectOnly){throw 'A trusted LAN route requires personal admission and both client plug-ins.'}
    $ip=$null
    if(![Net.IPAddress]::TryParse($TrustedLanAddress,[ref]$ip) -or
       $ip.AddressFamily -ne 'InterNetwork' -or $ip.ToString() -cne $TrustedLanAddress) {
        throw 'Specify one canonical private IPv4 address for the game server.'
    }
    $octets=$ip.GetAddressBytes()
    if(!($octets[0] -eq 10 -or ($octets[0] -eq 172 -and $octets[1] -ge 16 -and $octets[1] -le 31) -or
        ($octets[0] -eq 192 -and $octets[1] -eq 168))) {throw 'Use a private game server address (RFC 1918).'}
    if(!$PSBoundParameters.ContainsKey('LanAdapterMac')) {
        $matchesFound=@([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
            $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -in @('Ethernet','Wireless80211') -and
            $_.GetIPProperties().UnicastAddresses.Address -contains $ip
        })
        if($matchesFound.Count -ne 1) {throw 'Build on the game host or specify its verified -LanAdapterMac.'}
        $LanAdapterMac=$matchesFound[0].GetPhysicalAddress().ToString()
    }
    if($LanAdapterMac -notmatch '^([0-9a-f]{12}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2})$') {
        throw 'Check the game host adapter address.'
    }
    $mac=[Net.NetworkInformation.PhysicalAddress]::Parse(($LanAdapterMac -replace '[:-]','').ToUpperInvariant()).GetAddressBytes()
    if(($mac[0] -band 1) -or !($mac | Where-Object {$_ -ne 0})) {throw 'Use a unicast hardware address.'}
    $directVersion='1.1.0'
    $entryVersion='1.1.1'
} else {
    $TrustedLanAddress=''
}
$roomPort=if($paired){$LanPort}else{0}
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
try{
    $slot=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($TrustedOrigin))).Replace('-','').ToLowerInvariant().Substring(0,24)
    if($paired) {
        $adapterHash=[BitConverter]::ToString($sha.ComputeHash($mac)).Replace('-','')
        $values=[Text.Encoding]::UTF8.GetBytes("$TrustedOrigin|$TrustedLanAddress|$LanPort|$adapterHash")
        $route='zhuguang-lan-v1:'+$slot+':'+[BitConverter]::ToString($sha.ComputeHash($values)).Replace('-','').ToLowerInvariant()+'!'
    }
}
finally{$sha.Dispose()}
$null=New-Item -ItemType Directory -Path $destination
$site=Join-Path $destination 'GateSite.g.cs'
$definition=@"
internal static class GateSite {
    internal const string Origin = "$TrustedOrigin";
    internal const string Slot = "$slot";
    internal const string DirectVersion = "$directVersion";
    internal const string EntryVersion = "$entryVersion";
    internal const string RouteId = "$route";
    internal const string RoomAddress = "$TrustedLanAddress";
    internal const int RoomPort = $roomPort;
    internal const string AdapterHash = "$adapterHash";
}
"@
[IO.File]::WriteAllText($site,$definition,[Text.Encoding]::ASCII)
$direct=Join-Path $destination 'ZhuguangDirect.dll'
& $csc /nologo /noconfig /warnaserror+ /optimize+ /target:library "/out:$direct" $refs /reference:System.dll /reference:System.Core.dll "$PSScriptRoot\ZhuguangDirect.cs" "$PSScriptRoot\AdvisorMemory.cs" "$PSScriptRoot\TrustedLan.cs" $site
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
    $pairSources=@()
    if($paired){$pairSources=@("/reference:$direct","$PSScriptRoot\LocalEntry.cs")}
    & $csc /nologo /warnaserror+ /optimize+ /target:library "/out:$client" $refs $pairSources "$PSScriptRoot\ClientEntry.cs" "$PSScriptRoot\ClientProof.cs" $site
    if($LASTEXITCODE){throw 'Client entry build failed'}
    $outputs+=$server,$client
}
Get-FileHash -LiteralPath $outputs -Algorithm SHA256 | Select-Object @{n='File';e={[IO.Path]::GetFileName($_.Path)}},Hash
