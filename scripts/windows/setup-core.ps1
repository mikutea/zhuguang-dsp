#requires -Version 5.1
# 本机向导和无窗口测试共用。输入只作为参数，永不交给命令解释器。
function Test-ZgLocalPath([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:\\.' -or $Path.Substring(3) -match '[:*?"<>|/%\x00-\x1f]') { return $false }
    try {
        if ($Path -ine [IO.Path]::GetFullPath($Path) -or [IO.DriveInfo]::new($Path.Substring(0,3)).DriveType -ne 'Fixed') { return $false }
        $part = $Path.Substring(0,3)
        foreach ($name in $Path.Substring(3).Split('\')) {
            if (!$name -or $name -match '[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)') { return $false }
            $part = [IO.Path]::Combine($part,$name)
            try { if ([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) { return $false } }
            catch [IO.FileNotFoundException] { }
            catch [IO.DirectoryNotFoundException] { }
        }
        return $true
    } catch { return $false }
}

function New-ZgRuntime([string]$Root, [string]$NodeExe) {
    $base = [IO.Path]::GetFullPath($Root)
    $cli = [IO.Path]::Combine($base,'dist\server\cli.js')
    $server = [IO.Path]::Combine($base,'dist\server\index.js')
    foreach ($file in @($cli,$server,[IO.Path]::Combine($base,'dist\web\index.html'))) {
        if (!(Test-ZgLocalPath $file) -or ![IO.File]::Exists($file)) {
            throw '请在本机完整解压控制台。使用源码时，请先按说明构建面板。'
        }
    }
    if (!$NodeExe) {
        # Ignore relative, UNC and mapped PATH entries without probing them.
        $locations = @("$base\runtime", "$env:ProgramFiles\nodejs") + @($env:PATH -split ';')
        foreach ($dir in $locations) {
            $exe = $dir.Trim('"').TrimEnd('\') + '\node.exe'
            if ((Test-ZgLocalPath $exe) -and [IO.File]::Exists($exe)) { $NodeExe = $exe; break }
        }
    }
    if (!(Test-ZgLocalPath $NodeExe) -or [IO.Path]::GetFileName($NodeExe) -ine 'node.exe' -or ![IO.File]::Exists($NodeExe)) {
        throw '找不到本机 Node.js。请使用完整安装包或安装 Node.js 24.14 及以上兼容版本。'
    }
    $meta = [Diagnostics.FileVersionInfo]::GetVersionInfo($NodeExe)
    if ($meta.ProductName -ine 'Node.js' -or $meta.ProductMajorPart -lt 24 -or
        ($meta.ProductMajorPart -eq 24 -and $meta.ProductMinorPart -lt 14)) {
        throw '请使用 Node.js 24.14 及以上兼容版本。'
    }
    [pscustomobject]@{ Root=$base; Node=$NodeExe; Cli=$cli; Server=$server }
}

function Test-ZgPrivateIPv4([string]$Address) {
    $ip = $null
    if (![Net.IPAddress]::TryParse($Address,[ref]$ip) -or $ip.AddressFamily -ne 'InterNetwork' -or $ip.ToString() -cne $Address) { return $false }
    $b = $ip.GetAddressBytes()
    return ($b[0] -eq 10 -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168))
}

function Get-ZgLocalAddresses {
    try {
        $found = foreach ($card in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($card.OperationalStatus -ne 'Up') { continue }
            foreach ($item in $card.GetIPProperties().UnicastAddresses) {
                $value = $item.Address.ToString()
                if (Test-ZgPrivateIPv4 $value) { $value }
            }
        }
        $found | Sort-Object -Unique
    } catch { return }
}

function Get-ZgHints([string[]]$SteamRoots, [string]$Documents) {
    # Check only well-known file and directory names. Do not read a library,
    # Steam account, user profile or save file.
    $games = foreach ($item in $SteamRoots) {
        if (!$item) { continue }
        $folder = [IO.Path]::Combine($item,'steamapps\common\Dyson Sphere Program')
        $entry = [IO.Path]::Combine($folder,'DSPGAME.exe')
        if ((Test-ZgLocalPath $entry) -and [IO.File]::Exists($entry)) { $folder }
    }
    $saves = ''
    if ($Documents) {
        $folder = [IO.Path]::Combine($Documents,'Dyson Sphere Program\Save')
        if ((Test-ZgLocalPath $folder) -and [IO.Directory]::Exists($folder)) { $saves=$folder }
    }
    [pscustomobject]@{ Games=@($games | Sort-Object -Unique); Saves=$saves }
}

function Get-ZgComputerHints {
    $roots = @([IO.Path]::Combine([Environment]::GetFolderPath('ProgramFilesX86'),'Steam'))
    foreach ($drive in [IO.DriveInfo]::GetDrives()) {
        if ($drive.DriveType -eq 'Fixed' -and $drive.IsReady) {
            $roots += [IO.Path]::Combine($drive.Name,'Steam')
            $roots += [IO.Path]::Combine($drive.Name,'SteamLibrary')
        }
    }
    $documents = [Environment]::GetFolderPath('MyDocuments','DoNotVerify')
    Get-ZgHints $roots $documents
}

function ConvertTo-ZgPathInput([string]$Text) {
    $path=$Text.Trim()
    if ($path.Length -ge 2 -and $path[0] -eq '"' -and $path[-1] -eq '"') {
        $path=$path.Substring(1,$path.Length-2)
    }
    return $path.TrimEnd('\')
}

function Get-ZgHomeState([string]$Base) {
    if (!(Test-ZgLocalPath $Base)) { return 'Invalid' }
    if ([IO.File]::Exists($Base)) { return 'Conflict' }
    if (![IO.Directory]::Exists($Base)) { return 'New' }
    $file = [IO.Path]::Combine($Base,'control.config.json')
    if ((Test-ZgLocalPath $file) -and [IO.File]::Exists($file)) { return 'Existing' }
    return 'Conflict'
}

function New-ZgPlan([hashtable]$Fields) {
    $base = ConvertTo-ZgPathInput $Fields.Base
    $state = Get-ZgHomeState $base
    if ($state -eq 'Invalid') { throw '请选择本机磁盘上的普通目录，使用完整路径。' }
    if ($state -eq 'Conflict') { throw '此位置已有内容且没有可检查的配置。请指定一个不存在的新目录。' }
    $plan = [pscustomobject]@{
        Base=$base; Existing=($state -eq 'Existing'); Config=[IO.Path]::Combine($base,'control.config.json')
        Preview=$null; Created=$null; Login=''; Address=''; Mode=''; Origin=''; Join=$false; Gate=$false
        Game=''; Saves=''; Admin=''; Name=''; Port=''; Task=''
    }
    if ($plan.Existing) { return $plan }
    foreach ($name in @('Game','Saves')) { $plan.$name = ConvertTo-ZgPathInput $Fields[$name] }
    foreach ($name in @('Admin','Name','Port','Task','Mode')) { $plan.$name = $Fields[$name].Trim() }
    if (!$plan.Name -or $plan.Name.Length -gt 36 -or $plan.Name -match '[\p{Cc}\p{Cf}]') { throw '请填写 1 至 36 个字符的服务器名称。' }
    if ($plan.Admin -cnotmatch '^[A-Za-z0-9_.-]{1,48}$') { throw '管理员账号可用字母、数字、点、下划线或短横线，最多 48 个字符。' }
    if ($plan.Port -notmatch '^[1-9][0-9]{3,4}$' -or [int]$plan.Port -lt 1024 -or [int]$plan.Port -gt 65535) { throw '管理端口须为 1024 到 65535 的整数。' }
    if ($plan.Task -notmatch '^[a-z0-9_.-][a-z0-9_. -]{0,119}$' -or $plan.Task -match '[. ]$' -or $plan.Task -ieq 'Dyson Control Next') {
        throw '请填写独立的游戏任务名，使用英文字母、数字、空格、点、短横线或下划线。'
    }
    if ($base.Length -gt 177 -or $plan.Game.Length -gt 183 -or $plan.Saves.Length -gt 195) {
        throw '路径过长。私有目录限 177、游戏目录限 183、存档目录限 195 个字符。'
    }
    if (!(Test-ZgLocalPath $plan.Game) -or ![IO.Directory]::Exists($plan.Game) -or $plan.Game -match '[;$,]') {
        throw '请选择本机已有的专服游戏目录。路径不能包含链接、分号、美元符号或逗号。'
    }
    if (!(Test-ZgLocalPath $plan.Saves) -or ![IO.Directory]::Exists($plan.Saves)) {
        throw '请选择本机已有的专服存档目录，避开链接或映射盘。'
    }
    $plan.Login = 'http://127.0.0.1:' + $plan.Port + '/'
    switch ($plan.Mode) {
        'Local' {
            if ($plan.Port -eq '8469') { throw '请将管理端口与默认游戏端口 8469 分开。' }
            $plan.Address='127.0.0.1:8469'
        }
        'Lan' {
            $address = $Fields.IP.Trim()
            $port = $Fields.GamePort.Trim()
            if (!(Test-ZgPrivateIPv4 $address)) { throw '请手填或选择这台电脑的局域网私有 IPv4 地址。' }
            if ($port -notmatch '^[1-9][0-9]{0,4}$' -or [int]$port -gt 65535 -or $port -eq $plan.Port) {
                throw '游戏端口须为 1 至 65535 的整数，且与管理端口不同。'
            }
            $plan.Address=$address + ':' + $port
        }
        'Https' {
            $site = ($Fields.Origin.Trim().ToLowerInvariant() -replace '^https://','').TrimEnd('/')
            if ($site -notmatch '^[a-z0-9.-]+\.[a-z0-9-]+(:[1-9]\d{0,4})?$' -or
                $site -match '^[\d.]+(:|$)' -or ![Uri]::IsWellFormedUriString(('https://'+$site),[UriKind]::Absolute)) {
                throw '请填写会转发到本机的 HTTPS 域名，可带端口，不含路径、账号或参数。'
            }
            $uri = [Uri]('https://'+$site)
            if ($uri.Port -gt 65535 -or $uri.HostNameType -ne 'Dns') { throw '域名或 HTTPS 端口无效。' }
            $plan.Address=$uri.Host
            $plan.Origin=$uri.GetLeftPart('Authority')
            $plan.Login=$plan.Origin+'/'
            $plan.Join=[bool]$Fields.Join
            $plan.Gate=[bool]$Fields.Gate
        }
        default { throw '请先选择连接方式。' }
    }
    return $plan
}

function Assert-ZgPassword([Security.SecureString]$Password,[Security.SecureString]$Again) {
    if (!$Password -or $Password.Length -lt 12 -or $Password.Length -gt 160) { throw '请设置 12 至 160 个字符的管理员密码。' }
    if (!$Again -or $Password.Length -ne $Again.Length) { throw '两次输入的密码不一致。' }
    $left = [IntPtr]::Zero
    $right = [IntPtr]::Zero
    try {
        $left = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
        $right = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Again)
        $first = -1
        $last = -1
        for ($i=0; $i -lt $Password.Length; $i++) {
            $unit = [Runtime.InteropServices.Marshal]::ReadInt16($left,$i*2)
            if ($unit -ne [Runtime.InteropServices.Marshal]::ReadInt16($right,$i*2)) { throw '两次输入的密码不一致。' }
            if ($unit -in @(0,10,13)) { throw '密码中不能包含换行或空字符。' }
            if (![char]::IsWhiteSpace([char]([int]$unit -band 65535))) {
                if ($first -lt 0) { $first=$i }
                $last=$i
            }
        }
        if ($last-$first -lt 11) { throw '去掉首尾空格后，密码至少需要 12 个字符。' }
    } finally {
        if ($left -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($left) }
        if ($right -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($right) }
    }
}

function ConvertTo-ZgArgument([string]$Value) {
    # .NET Framework uses the Windows argv quoting rules, including a sequence
    # of backslashes immediately before a quote or the end of an argument.
    if ($Value -match '[\x00-\x1f]') { throw '参数中不能包含控制字符。' }
    '"' + [regex]::Replace([regex]::Replace($Value,'(\\*)"','$1$1\"'),'(\\+)$','$1$1') + '"'
}

function Get-ZgFingerprint([string]$Path) {
    if (!(Test-ZgLocalPath $Path)) { throw '请重新核对配置路径。' }
    $file=[IO.File]::OpenRead($Path)
    $sha=[Security.Cryptography.SHA256]::Create()
    try {
        if ($file.Length -lt 2 -or $file.Length -gt 262144) { throw '配置文件大小异常。' }
        return [BitConverter]::ToString($sha.ComputeHash($file))
    } finally { $sha.Dispose(); $file.Dispose() }
}

function Assert-ZgNewInstance($Plan) {
    # Never start a preexisting instance. In particular do not reopen a DB
    # which might have pending jobs or an auto-restart policy.
    if ($Plan.Existing -or !$Plan.Created -or (Get-ZgHomeState $Plan.Base) -ne 'Existing' -or
        (Get-ZgFingerprint $Plan.Config) -cne $Plan.Created) {
        throw '仅能启动刚刚在本窗口创建且未改动的配置。'
    }
    $data = [IO.Path]::Combine($Plan.Base,'Data')
    if (!(Test-ZgLocalPath $data) -or ![IO.Directory]::Exists($data)) { throw '请检查新建数据目录。' }
    foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($data)) {
        if (!$Plan.Gate -or [IO.Path]::GetFileName($path) -cne 'game-entry' -or !(Test-ZgLocalPath $path)) {
            throw '数据目录已被使用。请核对现有实例，向导不会再次启动。'
        }
    }
    foreach ($listener in [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) {
        if ($listener.Port -eq [int]$Plan.Port) { throw '管理端口已被占用。请核对现有实例，向导不会停止其他程序。' }
    }
}

function Start-ZgWork($Runtime, $Plan, [ValidateSet('Preview','Apply','Doctor','Start')][string]$Kind,
                      [Security.SecureString]$Password) {
    $review = $null
    if ($Kind -eq 'Doctor') {
        if ((Get-ZgHomeState $Plan.Base) -ne 'Existing') { throw '未找到可检查的配置。' }
        $parts = @($Runtime.Cli,'doctor',$Plan.Config,'--json')
    } elseif ($Kind -eq 'Start') {
        Assert-ZgNewInstance $Plan
        $parts = @($Runtime.Server,'--config',$Plan.Config)
    } else {
        if ($Plan.Existing -or (Get-ZgHomeState $Plan.Base) -ne 'New') { throw '此位置已被占用。请选择另一新目录，或仅检查现有配置。' }
        if (![IO.Directory]::Exists([IO.Path]::GetDirectoryName($Plan.Base))) { throw '请把新私有目录放在一个已有的文件夹下。' }
        # Inline option values also handle names beginning with two dashes.
        $parts = @($Runtime.Cli,'setup',"--home=$($Plan.Base)","--game=$($Plan.Game)","--saves=$($Plan.Saves)",
            "--name=$($Plan.Name)","--address=$($Plan.Address)","--port=$($Plan.Port)","--admin=$($Plan.Admin)","--task=$($Plan.Task)")
        if ($Plan.Mode -eq 'Https') {
            $parts += "--origin=$($Plan.Origin)"
            if ($Plan.Join) { $parts += '--join=/join' }
            if ($Plan.Gate) { $parts += '--device-gate' }
        }
        $review = $parts -join [char]0
        if ($Kind -eq 'Apply') {
            if (!$Plan.Preview -or ![string]::Equals($Plan.Preview,$review,[StringComparison]::Ordinal)) { throw '请先预览本次配置，并核对创建范围。' }
            Assert-ZgPassword $Password $Password
            $parts += '--apply'
        }
    }
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $Runtime.Node
    $info.WorkingDirectory = $Runtime.Root
    $info.UseShellExecute = $false
    $info.Arguments = ($parts | ForEach-Object { ConvertTo-ZgArgument $_ }) -join ' '
    $info.EnvironmentVariables.Clear()
    foreach ($key in @('SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','ProgramFiles','ProgramData','LOCALAPPDATA','APPDATA')) {
        $value = [Environment]::GetEnvironmentVariable($key)
        if ($value) { $info.EnvironmentVariables[$key] = $value }
    }
    $info.EnvironmentVariables['PATH'] = [Environment]::SystemDirectory
    $info.EnvironmentVariables['NODE_NO_WARNINGS'] = '1'
    if ($Kind -ne 'Start') {
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
        $info.StandardErrorEncoding = $info.StandardOutputEncoding
    }
    $ptr = [IntPtr]::Zero
    try {
        if ($Kind -eq 'Apply') {
            $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
            $info.EnvironmentVariables['DYSON_NEW_PASSWORD'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        }
        $process = [Diagnostics.Process]::Start($info)
    } catch {
        throw '无法运行本机控制台程序。请检查解压目录和 Node.js 安装。'
    } finally {
        $info.EnvironmentVariables.Remove('DYSON_NEW_PASSWORD')
        if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    }
    if ($Kind -eq 'Start') { return $process }
    [pscustomobject]@{
        Process=$process; Kind=$Kind; Plan=$Plan; Review=$review
        Output=$process.StandardOutput.ReadToEndAsync(); Error=$process.StandardError.ReadToEndAsync()
    }
}

function Receive-ZgWork($Job) {
    try {
        if (!$Job.Process.WaitForExit(60000)) { throw '本次操作仍未结束。请先核对目录状态，避免重复创建。' }
        $code = $Job.Process.ExitCode
        # Only display our known messages and doctor's static findings.
        # Never echo a child command line, environment or raw diagnostic errors.
        if ($Job.Kind -eq 'Doctor') {
            if ($code -in @(0,2)) {
                try {
                    $diagnosis = $Job.Output.Result | ConvertFrom-Json -ErrorAction Stop
                    if ($diagnosis.scope -eq 'static' -and $diagnosis.rows.Count) { return $diagnosis }
                } catch { }
            }
            throw '诊断没有完成。请按快速入门中的 doctor 命令单独复查。'
        }
        if ($code -ne 0) {
            $reason = $Job.Error.Result
            if ($reason -match '互相独立') { throw '程序、专服游戏、存档和私有目录需要分别存放，不能互相包含。' }
            if ($reason -match 'NTFS') { throw '请检查本地 NTFS 磁盘与账户写入权限，使用一个全新目录。' }
            if ($reason -match '已存在|覆盖') { throw '此位置已被占用。请选择新目录，或仅检查现有配置。' }
            if ($Job.Kind -eq 'Apply') { throw '创建未完成。请先检查新目录和写入权限，向导不会覆盖已有内容。' }
            throw '预览未通过。请检查站名、地址、目录、端口和本机权限。'
        }
        if ($Job.Kind -eq 'Preview') { $Job.Plan.Preview = $Job.Review }
        if ($Job.Kind -eq 'Apply') { $Job.Plan.Created = Get-ZgFingerprint $Job.Plan.Config }
    } finally { $Job.Process.Dispose() }
}
