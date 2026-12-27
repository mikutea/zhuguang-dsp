#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidateSet('Setup','Start','Starter','Host')][string]$Mode,
    [string]$ConfigPath, [switch]$NoGui
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$base = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot,'..\..'))
. "$PSScriptRoot\setup-core.ps1"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$env:NODE_OPTIONS = ''
$env:NODE_PATH = ''
$env:NODE_EXTRA_CA_CERTS = ''
function Select-ZgConfig {
    if ($ConfigPath) { return $ConfigPath }
    $default = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'),'ZhuguangDSP','control.config.json')
    if ((Test-ZgLocalPath $default) -and [IO.File]::Exists($default)) {
        Write-Host "默认配置  $default"
        $answer = Read-Host '按回车继续，输入 C 另选一份，其他键退出'
        if ($answer -eq '') { return $default }
        if ($answer -ine 'c') { return }
    }
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    try {
        $dialog.Title = '选择自己创建的逐光私有配置'
        $dialog.Filter = '逐光私有配置|control.config.json|其他 JSON 配置|*.json'
        $dialog.CheckFileExists = $true
        $dialog.Multiselect = $false
        $dialog.RestoreDirectory = $true
        if ($dialog.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) { return $dialog.FileName }
    } finally { $dialog.Dispose() }
}
try {
    if (!(Test-ZgLocalPath $base)) { throw '请把完整安装包放在本机固定磁盘并使用普通文件夹。' }
    if (![IO.File]::Exists("$base\node_modules\fastify\package.json")) {
        throw '缺少运行文件。请完整解压 Windows 便携版。使用源代码时，请先在项目目录执行 npm ci 和 npm run build。'
    }
    $runtime = New-ZgRuntime $base ''
    if ($NoGui) {
        if ($Mode -eq 'Setup') { & "$PSScriptRoot\setup.ps1" -NodeExe $runtime.Node -NoGui }
        Write-Host "入口检查通过  $Mode"
        return
    }
    if ($Mode -eq 'Setup') {
        & "$PSScriptRoot\setup.ps1" -NodeExe $runtime.Node
        return
    }
    $file = Select-ZgConfig
    if (!$file) { return }
    if (!(Test-ZgLocalPath $file) -or ![IO.File]::Exists($file) -or [IO.Path]::GetExtension($file) -ine '.json') {
        throw '请选择本机私有目录中的 control.config.json。还没创建时请先运行 Setup.cmd。'
    }
    if ($Mode -eq 'Host') {
        & $runtime.Node $runtime.Cli validate-local $file
        if ($LASTEXITCODE) { exit 1 }
        try { & "$base\scripts\selfhost\interactive.ps1" -ConfigPath $file -Root $base }
        catch {
            if ($_.Exception.Message -match '^[\u4e00-\u9fa5]') { [Console]::Error.WriteLine($_.Exception.Message) }
            else { [Console]::Error.WriteLine('未能完成。请核对 docs\self-host-game.md 中的准备条件及配置。') }
            exit 1
        }
        $null = Read-Host '按回车退出'
        return
    }
    if ($Mode -eq 'Starter') {
        Write-Host '逐光 · 准备基础模组'
        & $runtime.Node $runtime.Cli starter --config $file
        if ($LASTEXITCODE) { exit 1 }
        Write-Host ''
        Write-Host '[1] 离线生成  仅使用已放在 Packages 中的原包'
        Write-Host '[2] 补下载并生成  允许从 Thunderstore 下载上面列出的缺项'
        Write-Host '只准备新服务器的仓库和锁清单，不安装到游戏，不改存档。'
        $choice = Read-Host '输入 1 或 2 确认，直接回车取消'
        if ($choice -ceq '1') { & $runtime.Node $runtime.Cli starter --config $file --apply }
        elseif ($choice -ceq '2') { & $runtime.Node $runtime.Cli starter --config $file --apply --download }
        else { return }
        if ($LASTEXITCODE) { exit 1 }
        $null = Read-Host '如已启动控制台，请刷新模组页。按回车退出'
        return
    }
    Write-Host '逐光 · 控制台'
    Write-Host '请保留此窗口。按 Ctrl+C 停止本次控制台，不会停止游戏。'
    & $runtime.Node $runtime.Server --config $file
    exit $LASTEXITCODE
} catch {
    $msg = $_.Exception.Message
    if ($msg -notmatch '^[\u4e00-\u9fa5]') { $msg='无法打开逐光。请核对程序完整性和本机权限。' }
    [Console]::Error.WriteLine($msg)
    exit 1
}
