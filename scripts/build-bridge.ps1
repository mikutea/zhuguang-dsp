#requires -Version 5.1
# Adapted from Dyson Control 0.1.7 (GPL-3.0-only). This builds artifacts only.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][Alias('DysonServerRoot')][string]$GameRoot,
    [Parameter(Mandatory)][string]$OutputDirectory
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'selfhost\path-policy.ps1')
. (Join-Path $PSScriptRoot 'selfhost\bridge-files.ps1')

$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\integrations\bridge'))
$project = Join-Path $source 'DysonControlBridge.csproj'
$tests = Join-Path $source 'protocol-tests\DysonControlBridge.ProtocolTests.csproj'
$version = '0.1.7'
Assert-DysonPath $GameRoot Directory
Assert-DysonPath $OutputDirectory New
Assert-DysonSeparate @($GameRoot, $OutputDirectory, $source)
if ($GameRoot -match '[;$,]') { throw 'Use a game folder without MSBuild property separators.' }
$props = ([xml][IO.File]::ReadAllText($project)).Project.PropertyGroup
$plugin = [IO.File]::ReadAllText((Join-Path $source 'DysonControlBridgePlugin.cs'))
if (!$plugin.Contains('public const string PluginVersion = "0.1.7";') -or
    $props.Version -cne $version -or $props.InformationalVersion -cne $version -or
    $props.AssemblyVersion -cne "$version.0" -or $props.FileVersion -cne "$version.0") {
    throw 'Unexpected Bridge source or assembly version. Panel and Bridge versions are independent.'
}
$evidence = @(Get-DysonReferences $GameRoot)
# Offline builds use the installed SDK and .NET Framework 4.7.2 targeting pack.
# No third-party packages, implicit reference package downloads or shared compiler.
$offline = @('-p:NuGetAudit=false','-p:AutomaticallyUseReferenceAssemblyPackages=false',
             '-p:UseSharedCompilation=false',"-p:RestoreSources=$source")
$flags = @{}
try {
    foreach ($entry in @{ DOTNET_CLI_TELEMETRY_OPTOUT='1'; DOTNET_GENERATE_ASPNET_CERTIFICATE='false';
            DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE='1'; DOTNET_ADD_GLOBAL_TOOLS_TO_PATH='0' }.GetEnumerator()) {
        $flags[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key)
        [Environment]::SetEnvironmentVariable($entry.Key,$entry.Value)
    }
    & dotnet run --project $tests -c Release --nologo @offline
    if ($LASTEXITCODE -ne 0) { throw 'Bridge protocol checks failed.' }
    & dotnet build $project -c Release --nologo @offline "-p:DysonServerRoot=$GameRoot" --no-incremental
    if ($LASTEXITCODE -ne 0) { throw 'Bridge build failed. Check the targeting pack and exact game references.' }
} finally {
    foreach ($name in $flags.Keys) { [Environment]::SetEnvironmentVariable($name,$flags[$name]) }
}

$dll = Join-Path $source 'bin\Release\net472\DysonControlBridge.dll'
$identity = Get-DysonBridgeEvidence $dll
$manifest = [ordered]@{
    schema = 1
    pluginVersion = $version
    builtAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
    dll = $identity
    references = $evidence
}
Assert-DysonPath $OutputDirectory New
$null = New-Item -ItemType Directory -Path $OutputDirectory -ErrorAction Stop
$candidate = Join-Path $OutputDirectory 'DysonControlBridge.dll'
[IO.File]::Copy($dll, $candidate, $false)
$json = $manifest | ConvertTo-Json -Depth 5
$stream = [IO.File]::Open((Join-Path $OutputDirectory 'bridge-manifest.json'), 'CreateNew', 'Write', 'None')
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $stream.Write($bytes,0,$bytes.Length)
} finally { $stream.Dispose() }
Assert-DysonBuild $GameRoot $candidate $identity.sha256
if (@(Get-ChildItem -LiteralPath $OutputDirectory -Force).Count -ne 2) { throw 'Unexpected build output. Do not redistribute it.' }
$identity
