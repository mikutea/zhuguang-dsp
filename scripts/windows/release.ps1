# Windows PowerShell 5.1 and PowerShell 7. The release is local and approved out of band.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Assert-PanelCondition([bool]$Condition, [string]$Reason) {
    if (!$Condition) { throw [System.InvalidOperationException]::new("Panel: $Reason") }
}

function Resolve-PlainPanelPath([string]$Path, [switch]$Missing) {
    Assert-PanelCondition ($Path -match '^[A-Za-z]:\\' -and $Path.Substring(2) -notmatch '[:*?"<>|/\x00-\x1f]') 'Use an absolute path on a local Windows drive.'
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    Assert-PanelCondition ($full.Length -gt 3 -and $full -ieq $Path.TrimEnd('\')) 'Use a normalized non-root path.'
    $disk = [IO.DriveInfo]::new($full.Substring(0,3))
    Assert-PanelCondition ($disk.DriveType -eq [IO.DriveType]::Fixed) 'Keep the panel installation and package on a fixed local drive.'
    $part = $full.Substring(0,3)
    foreach ($name in $full.Substring(3).Split('\')) {
        Assert-PanelCondition ($name -and $name -notmatch '[. ]$') 'Invalid path component.'
        $part = [IO.Path]::Combine($part, $name)
        $item = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if (!$item) {
            Assert-PanelCondition ([bool]$Missing) 'Required local path was not found.'
        } else {
            Assert-PanelCondition (!(($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'Links and junctions are not accepted.'
        }
    }
    return $full
}

function Get-PanelFile([string]$Path) {
    $file = Resolve-PlainPanelPath $Path
    Assert-PanelCondition ([IO.File]::Exists($file)) 'A required ordinary file is missing.'
    return $file
}

function Get-PanelDigest([IO.Stream]$Stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Assert-PanelVersion([string]$Version) {
    Assert-PanelCondition ($Version -cmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$' -and $Version.Length -le 64) 'Invalid panel version.'
}

function Get-PanelEntryName([string]$Name) {
    Assert-PanelCondition ($Name.Length -gt 0 -and $Name.Length -le 195 -and $Name -notmatch '[\\:*?"<>|\x00-\x1f]') 'Invalid release member name.'
    foreach ($part in $Name.Split('/')) {
        Assert-PanelCondition ($part.Length -gt 0 -and $part -notmatch '^\.|[. ]$|^(?:node_modules|_private)$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') 'Unsafe release member path.'
    }
    Assert-PanelCondition ($Name -cmatch '^(?:(?:package(?:-lock)?|control\.config\.example|release-manifest)\.json|(?:Demo|Setup|Start|Starter|Host)\.cmd|LICENSE|README\.md|dist/(?:server|shared)/[\w./-]+\.js|dist/web/(?!.*(?:^|/)\.)[\w./-]+\.(?:css|js|html|svg|webp|avif|png|jpg|woff2?|ico|webmanifest)|docs/[\w./-]+\.md|docs/images/(?:cover|console|setup|lan|lan-export|launcher|link-host|link-player|link-ai)\.webp|docs/images/starlight\.png|scripts/windows/[\w.-]+\.ps1)$') 'Release contains an unexpected file type or location.'
    return $Name
}

function Invoke-PanelArchive([string]$Path, [string]$Expected, [string]$Destination = '') {
    $path = Get-PanelFile $Path
    Assert-PanelCondition ($Expected -match '^[0-9a-fA-F]{64}$') 'Provide an independently checked SHA-256.'
    $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        Assert-PanelCondition ($stream.Length -gt 0 -and $stream.Length -le 128MB) 'Release ZIP size is outside limits.'
        $digest = Get-PanelDigest $stream
        Assert-PanelCondition ($digest -eq $Expected) 'Release SHA-256 does not match.'
        $stream.Position = 0
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read, $true)
        try {
            Assert-PanelCondition ($zip.Entries.Count -ge 6 -and $zip.Entries.Count -le 4096) 'Invalid ZIP entry count.'
            $seen = @{}
            $size = 0L
            $archiveFiles = @()
            foreach ($entry in $zip.Entries) {
                $unixType = ($entry.ExternalAttributes -shr 16) -band 0xf000
                Assert-PanelCondition (($entry.ExternalAttributes -band 0x400) -eq 0 -and $unixType -in @(0, 0x8000, 0x4000)) 'Links or special files are not allowed in the release.'
                if ($entry.FullName.EndsWith('/')) {
                    Assert-PanelCondition ($entry.Length -eq 0 -and $entry.FullName -cmatch '^(?:dist|scripts|docs)/(?:[\w-]+/)*$' -and $unixType -ne 0x8000) 'Invalid directory entry.'
                    continue
                }
                $name = Get-PanelEntryName $entry.FullName
                $size += $entry.Length
                Assert-PanelCondition ($unixType -ne 0x4000 -and !$seen.ContainsKey($name) -and $entry.Length -le 48MB -and $size -le 512MB) 'Duplicate or oversized ZIP entry.'
                $seen[$name] = $true
                $archiveFiles += $entry
            }
            foreach ($file in @('package.json','package-lock.json','dist/server/index.js','dist/server/cli.js','dist/server/host/check.js','dist/shared/contracts.js','dist/web/index.html','control.config.example.json','scripts/windows/manage.ps1')) {
                Assert-PanelCondition ($null -ne $zip.GetEntry($file)) 'Release is incomplete.'
            }
            $pkgEntry = $zip.GetEntry('package.json')
            Assert-PanelCondition ($pkgEntry.Length -le 65536) 'Package manifest exceeds limits.'
            $reader = [IO.StreamReader]::new($pkgEntry.Open(), [Text.UTF8Encoding]::new($false, $true))
            try {
                $characters = [char[]]::new(65537)
                $quantity = $reader.ReadBlock($characters, 0, $characters.Length)
                Assert-PanelCondition ($quantity -lt $characters.Length) 'Inflated manifest exceeds limits.'
                $pkg = [string]::new($characters, 0, $quantity) | ConvertFrom-Json
            } finally { $reader.Dispose() }
            Assert-PanelCondition ($pkg.name -ceq 'dyson-control' -and $pkg.type -ceq 'module') 'Release belongs to a different product.'
            Assert-PanelVersion $pkg.version
            if ($Destination) {
                $root = Resolve-PlainPanelPath $Destination
                Assert-PanelCondition ([IO.Directory]::Exists($root) -and !(Get-ChildItem -LiteralPath $root -Force)) 'Staging folder must be empty.'
                foreach ($entry in $archiveFiles) {
                    $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $entry.FullName.Replace('/','\')))
                    Assert-PanelCondition ($target.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) 'Release path is outside staging.'
                    $parent = Resolve-PlainPanelPath ([IO.Path]::GetDirectoryName($target)) -Missing
                    [void][IO.Directory]::CreateDirectory($parent)
                    [void](Resolve-PlainPanelPath $parent)
                    $source = $entry.Open()
                    try {
                        $dest = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                        try {
                            $buffer = [byte[]]::new(65536)
                            $length = 0L
                            while (($read = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
                                $length += $read
                                Assert-PanelCondition ($length -le $entry.Length) 'Inflated ZIP entry exceeds declared length.'
                                $dest.Write($buffer, 0, $read)
                            }
                            Assert-PanelCondition ($length -eq $entry.Length) 'Incomplete ZIP entry.'
                            $dest.Flush($true)
                        } finally { $dest.Dispose() }
                    } finally { $source.Dispose() }
                }
            }
            return [pscustomobject]@{ version = [string]$pkg.version; sha256 = $digest; files = [int]$archiveFiles.Count }
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }
}

function Set-PanelDocument([string]$Path, [object]$Data) {
    $to = Resolve-PlainPanelPath $Path -Missing
    $tmp = $to + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    $json = $Data | ConvertTo-Json -Depth 8 -Compress
    [IO.File]::WriteAllText($tmp, $json, [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($to)) {
        $backup = $to + '.' + [Guid]::NewGuid().ToString('N') + '.previous'
        [IO.File]::Replace($tmp, $to, $backup)
    } else {
        [IO.File]::Move($tmp, $to)
    }
}

function Read-PanelDocument([string]$Path) {
    $file = Get-PanelFile $Path
    Assert-PanelCondition ((Get-Item -LiteralPath $file).Length -le 1MB) 'Document exceeds size limit.'
    return ([IO.File]::ReadAllText($file, [Text.UTF8Encoding]::new($false, $true)) | ConvertFrom-Json)
}

function Get-PanelTreeDigest([string]$Path) {
    $root = Resolve-PlainPanelPath $Path
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($root)
    $files = [Collections.Generic.List[string]]::new()
    while ($pending.Count -gt 0) {
        foreach ($item in (Get-ChildItem -Force -LiteralPath ($pending.Pop()))) {
            Assert-PanelCondition (!(($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'Installed files must not contain links.'
            if ($item.PSIsContainer) { $pending.Push($item.FullName); continue }
            $name = $item.FullName.Substring($root.Length + 1).Replace('\','/')
            Assert-PanelCondition ($name -notmatch '[\r\n]' -and $item.Length -le 128MB -and $files.Count -lt 50000) 'Installed tree exceeds limits.'
            $inputFile = [IO.File]::OpenRead($item.FullName)
            try { $hash = Get-PanelDigest $inputFile } finally { $inputFile.Dispose() }
            $files.Add($hash + ' ' + $name)
        }
    }
    $files.Sort([StringComparer]::Ordinal)
    $memory = [IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes(($files -join [Environment]::NewLine)))
    try { return (Get-PanelDigest $memory) } finally { $memory.Dispose() }
}
