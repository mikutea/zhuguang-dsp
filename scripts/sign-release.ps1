#requires -Version 7.2
# Offline release workstation only. The artifact directory must contain exactly
# the three reviewed, generic archives and an optional provisional checksum list.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Artifacts,
    [Parameter(Mandatory)][string]$KeyName,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$HostSha256,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$LanSha256,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$SiteSha256
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if (!$IsWindows) { throw 'Windows CNG required.' }
$repo = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
if ($version -isnot [string] -or $version -cnotmatch '^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}\z' -or
    @($version.Split('.') | Where-Object { [int]$_ -gt 65534 }).Count) { throw 'Expected a stable version.' }
$pin=(Get-Content (Join-Path $repo 'shared\update-key.json') -Raw | ConvertFrom-Json).spki
$dir=Get-Item -LiteralPath $Artifacts -Force
if (!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $dir.FullName -notmatch '^[A-Za-z]:\\') { throw 'Use an ordinary local directory.' }
$manifest=Join-Path $dir.FullName 'zhuguang-stable.json'
$list=Join-Path $dir.FullName 'SHA256SUMS.txt'
$expected=[ordered]@{Host=$HostSha256; LAN=$LanSha256; Site=$SiteSha256}
$items=[ordered]@{}
$lines=@()
function ConvertTo-ReleaseText([byte[]]$Value) {
    return [Convert]::ToBase64String($Value).TrimEnd('=').Replace('+','-').Replace('/','_')
}
function Assert-SiteVersion([string]$SequenceText, $Marker, [string]$Version) {
    if ($Marker.schema -isnot [long] -or $Marker.schema -ne 2 -or
        $Marker.kind -isnot [string] -or $Marker.kind -cne 'zhuguang-site-win-x64' -or
        $Marker.version -isnot [string] -or $Marker.version -cne $Version -or
        $Marker.buildVersion -isnot [string] -or
        $Marker.buildVersion -cnotmatch '^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}\z') {
        throw 'Invalid Site version or compatibility value.'
    }
    # Match launcher-build.mjs offline. The largest three-part value requires Int64.
    [long]$serial=0
    foreach ($part in $Marker.buildVersion.Split('.')) {
        if ([int]$part -gt 65534) { throw 'Invalid Site compatibility value.' }
        $serial=$serial*65535+[int]$part
    }
    $ledger=[Text.Json.JsonDocument]::Parse($SequenceText)
    try {
        $sequence=$ledger.RootElement
        if (@($sequence.EnumerateObject()).Count -ne 3 -or
            $sequence.GetProperty('schema').GetRawText() -cne '2' -or
            $sequence.GetProperty('version').GetString() -cne $Version -or
            $sequence.GetProperty('legacySerial').GetRawText() -cne "$serial") {
            throw 'Site version or compatibility value does not match the release ledger.'
        }
    } finally { $ledger.Dispose() }
}
foreach ($label in $expected.Keys) {
    $name="Zhuguang-$label-$version-win-x64.zip"
    $asset=Get-Item -LiteralPath (Join-Path $dir.FullName $name) -Force
    if ($asset.Name -cne $name -or $asset.PSIsContainer -or $asset.LinkType -or
        $asset.Length -lt 1 -or $asset.Length -gt 192MB) { throw "Invalid archive $label" }
    $sha=(Get-FileHash -LiteralPath $asset.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($sha -ine $expected[$label]) { throw "Unreviewed archive $label" }
    if ($label -eq 'Site') {
        # The signed archive digest covers both values. Do not change the stable manifest schema.
        $sequenceText=Get-Content -LiteralPath (Join-Path $repo 'launcher\build-sequence.json') -Raw
        $zip=[IO.Compression.ZipFile]::OpenRead($asset.FullName)
        try {
            $markers=@($zip.Entries | Where-Object FullName -CEQ 'site-template.json')
            if ($markers.Count -ne 1 -or $markers[0].Length -gt 512) { throw 'Invalid Site marker.' }
            $reader=[IO.StreamReader]::new($markers[0].Open(),[Text.UTF8Encoding]::new($false,$true))
            try { $marker=$reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
            Assert-SiteVersion $sequenceText $marker $version
        } finally { $zip.Dispose() }
    }
    $items[$label.ToLowerInvariant()]=[ordered]@{name=$name;size=$asset.Length;sha256=$sha}
    $lines+="$sha  $name"
}
foreach ($f in (Get-ChildItem -LiteralPath $dir.FullName -Force)) {
    if ($f.PSIsContainer -or $f.LinkType -or
        ($f.Name -cne 'SHA256SUMS.txt' -and $f.Name -cnotin @($items.Values | ForEach-Object {$_.name}))) {
        throw 'Unexpected item. Never sign in place over a previous release.'
    }
}
$public=[ordered]@{
    schema=1
    kind='zhuguang-stable-win-x64'
    version=$version
    publishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    assets=$items
}
$payload=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -Depth 6 -InputObject $public))
$provider=[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
$k=[Security.Cryptography.CngKey]::Open($KeyName,$provider)
try {
    if ($k.IsMachineKey -or $k.IsEphemeral -or $k.ExportPolicy -ne 0 -or
        $k.KeyUsage -ne [Security.Cryptography.CngKeyUsages]::Signing) { throw 'Check signing key policy.' }
    $key=[Security.Cryptography.ECDsaCng]::new($k)
    try {
        $pub=ConvertTo-ReleaseText $key.ExportSubjectPublicKeyInfo()
        if ($key.KeySize -ne 256 -or $pub -cne $pin) { throw 'Wrong release key.' }
        $alg=[Security.Cryptography.HashAlgorithmName]::SHA256
        $format=[Security.Cryptography.DSASignatureFormat]::IeeeP1363FixedFieldConcatenation
        $sig=$key.SignData($payload,$alg,$format)
        if ($sig.Length -ne 64 -or !$key.VerifyData($payload,$sig,$alg,$format)) { throw 'Signature mismatch.' }
    } finally { $key.Dispose() }
} finally { $k.Dispose() }
$proof=[ordered]@{payload=(ConvertTo-ReleaseText $payload);signature=(ConvertTo-ReleaseText $sig)}
$encoded=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject $proof) + [char]10)
$stream=[IO.File]::Open($manifest,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try { $stream.Write($encoded,0,$encoded.Length); $stream.Flush($true) } finally { $stream.Dispose() }
$lines+=((Get-FileHash -LiteralPath $manifest).Hash.ToLowerInvariant()+'  zhuguang-stable.json')
$tmp=$list+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
[IO.File]::WriteAllText($tmp,($lines -join [char]10)+[char]10,[Text.Encoding]::ASCII)
[IO.File]::Move($tmp,$list,$true)
Write-Output "Signed $version for Windows x64. Verify all three assets before publishing."
