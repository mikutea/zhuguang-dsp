# The game and all third-party assemblies stay with the host. Compare references
# again when installing; an old DLL from another mod pack is not interchangeable.
function Get-DysonFileHash([string]$File) {
    $stream = [IO.File]::OpenRead($File)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
    finally { $stream.Dispose(); $sha.Dispose() }
}

function Get-DysonReferences([string]$GameRoot) {
    $files = [ordered]@{
        'BepInEx' = 'BepInEx\core\BepInEx.dll'
        'Assembly-CSharp' = 'DSPGAME_Data\Managed\Assembly-CSharp.dll'
        'UnityEngine' = 'DSPGAME_Data\Managed\UnityEngine.dll'
        'UnityEngine.CoreModule' = 'DSPGAME_Data\Managed\UnityEngine.CoreModule.dll'
        'netstandard' = 'DSPGAME_Data\Managed\netstandard.dll'
        'NebulaAPI' = 'BepInEx\plugins\nebula-NebulaMultiplayerModApi\NebulaAPI.dll'
        'NebulaModel' = 'BepInEx\plugins\nebula-NebulaMultiplayerMod\NebulaModel.dll'
        'NebulaWorld' = 'BepInEx\plugins\nebula-NebulaMultiplayerMod\NebulaWorld.dll'
        'websocket-sharp' = 'BepInEx\plugins\nebula-NebulaMultiplayerMod\websocket-sharp.dll'
    }
    foreach ($name in $files.Keys) {
        $file = Join-Path $GameRoot $files[$name]
        Assert-DysonPath $file File
        $assembly = [Reflection.AssemblyName]::GetAssemblyName($file)
        if ($assembly.Name -ine $name) { throw "Unexpected assembly identity for $name." }
        [pscustomobject][ordered]@{
            name = $name
            file = $files[$name]
            assemblyVersion = $assembly.Version.ToString()
            bytes = [IO.FileInfo]::new($file).Length
            sha256 = Get-DysonFileHash $file
        }
    }
}

function Get-DysonBridgeEvidence([string]$File) {
    Assert-DysonPath $File File
    $assembly = [Reflection.AssemblyName]::GetAssemblyName($File)
    if ([IO.Path]::GetFileName($File) -cne 'DysonControlBridge.dll' -or $assembly.Name -cne 'DysonControlBridge' -or
        $assembly.Version.ToString() -cne '0.1.7.0') { throw 'Expected the reviewed Bridge 0.1.7 assembly.' }
    return [pscustomobject][ordered]@{
        file = 'DysonControlBridge.dll'
        bytes = [IO.FileInfo]::new($File).Length
        sha256 = Get-DysonFileHash $File
    }
}

function Assert-DysonBuild([string]$GameRoot, [string]$BridgeDll, [string]$BridgeSha256) {
    $current = Get-DysonBridgeEvidence $BridgeDll
    if ($current.sha256 -ine $BridgeSha256) { throw 'Incorrect Bridge SHA-256.' }
    $manifest = Read-DysonJson (Join-Path ([IO.Path]::GetDirectoryName($BridgeDll)) 'bridge-manifest.json') 65536
    if ($manifest.schema -ne 1 -or $manifest.pluginVersion -cne '0.1.7' -or
        ($manifest.dll | ConvertTo-Json -Compress) -cne ($current | ConvertTo-Json -Compress) -or
        ($manifest.references | ConvertTo-Json -Compress) -cne (Get-DysonReferences $GameRoot | ConvertTo-Json -Compress)) {
        throw 'The Bridge DLL, manifest or game libraries have changed. Build for the target installation again.'
    }
}
