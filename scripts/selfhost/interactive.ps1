#requires -Version 5.1
# A convenience front-end to the same preview / apply and retire paths as the CLI.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$ConfigPath,
      [Parameter(Mandatory)][string]$Root)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'path-policy.ps1')
. (Join-Path $PSScriptRoot 'bridge-files.ps1')
$installer=Join-Path $PSScriptRoot 'configure-game.ps1'
Assert-DysonPath $installer File
$installHash=Get-DysonFileHash $installer
$cfg=Read-DysonJson $ConfigPath 262144
$cfgHash=Get-DysonFileHash $ConfigPath
Write-Host ''
Write-Host '逐光 · 接入游戏'
Write-Host '请先退出游戏，确认 Steam 已登录，并独立备份完整世界。'
Write-Host '游戏目录  ' $cfg.game.root
Write-Host '存档目录  ' $cfg.game.saveDirectory
Write-Host '计划任务  ' $cfg.game.startTaskName
Write-Host ''
Write-Host '[1] 预览首次接入，仅适用于独立的新专服副本'
Write-Host '[2] 预览撤销本次接入，仅适用于之前用本套脚本接入的实例'
Write-Host '[3] 预览首次接入，同时复用一份已验证的专服 options.xml'
$op=Read-Host '输入 1、2 或 3 查看计划，直接回车退出'
if ($op -notin @('1','2','3')) { return }
$params=@{ ConfigPath=$ConfigPath }
if ($op -in @('1','3')) {
    $plugin=Join-Path $Root 'bridge\DysonControlBridge.dll'
    $manifest=Join-Path $Root 'bridge\bridge-manifest.json'
    if (![IO.File]::Exists($plugin) -or ![IO.File]::Exists($manifest)) {
        throw '缺少配套的 Bridge。请解压完整的服主便携版，或按 docs\self-host-game.md 为本机版本构建。'
    }
    $meta=Read-DysonJson $manifest 65536
    $params.BridgeDll=$plugin
    $params.BridgeSha256=$meta.dll.sha256
    if ($op -eq '3') {
        Write-Host '只选同机、同游戏版本、已正常进图的专服设置。请勿选择个人配置或来源不明的文件。'
        $source=(Read-Host '输入 options.xml 的本机绝对路径，回车取消').Trim()
        if (!$source) { return }
        if ($source.Length -ge 2 -and $source[0] -eq '"' -and $source[-1] -eq '"') {
            $source=$source.Substring(1,$source.Length-2)
        }
        $params.OptionsPath=$source
    }
} else {
    $params.Rollback=$true
}
function Get-ZgKnownReason([string]$reason) {
    switch -Regex ($reason) {
        'options\.xml|OptionsPath|OptionsSha256' { return '请核对 options.xml。仅支持本机 NTFS 普通文件，设置格式 6，最多 64 KiB，不允许链接或 DTD。文件有变化时请重新预览。' }
        'libraries have changed|build for the target|Bridge build|references' { return '预编译插件与本机游戏或模组版本不匹配。请按 docs\self-host-game.md 为对应版本构建并检查。' }
        'steam' { return '请用专服账户交互登录 Steam，并保持登录。' }
        'running|stop DSP|active game|game process' { return '请先正常退出游戏并核对进程。' }
        'task already exists|already exists|expected.*new|new path' { return '已有同名任务或文件。请保留原件，核实是否已有宿主，勿重复首装。' }
        'vault restore' { return '存档恢复尚未完成或无法确认。请先让控制台完成恢复并核对整组存档，勿手动删除事务文件。' }
        'save|world|_lastexit_' { return '请核对多人世界整组文件、独立存档目录与备份。' }
        'nebula|BepInEx|preloader|doorstop' { return '请先安装并核对 BepInEx、Nebula 和相关依赖。' }
        default { return '请按 docs\self-host-game.md 核对目录、权限、游戏版本和当前任务。' }
    }
}
try { $plan=& $installer @params }
catch {
    Write-Host '预览未通过。' (Get-ZgKnownReason $_.Exception.Message)
    throw
}
if ($op -in @('1','3') -and $plan.action -ceq 'preview-install') {
    Write-Host '已确认游戏和模组的 9 个引用文件与插件构建清单匹配。'
    Write-Host '插件 SHA-256  ' $plan.bridge
    Write-Host '将增加服务端 Bridge、配置文件及 Configs\path.txt。在私有目录保存 Host 脚本、审计和存档目录联接。'
    if ($plan.createKey) { Write-Host '将为本服新建独立的 Bridge 密钥。' }
    Write-Host '将为当前用户创建按需任务。存档名 _lastexit_，目标 UPS' $plan.targetUps
    Write-Host '将绑定当前存档库。恢复未完成时，直接运行游戏任务也会被拦截。'
    if ($op -eq '3') {
        Write-Host '将额外复制这一个文件到新建的 Host\documents\Dyson Sphere Program\options.xml。不会覆盖已有文件，撤销接入时会保留它。'
        Write-Host '设置格式 6，字节数' $plan.optionsBytes '，SHA-256' $plan.optionsSha256
        $params.OptionsSha256=$plan.optionsSha256
    }
    Write-Host '不会启动游戏、改动存档、开放端口或设置开机启动。'
    $word='INSTALL'
} elseif ($op -eq '2' -and $plan.action -ceq 'preview-rollback') {
    Write-Host '将原地改名保留文件数' $plan.retireFiles
    if ($plan.removeTask) { Write-Host '将删除已核对的专服计划任务。' }
    if ($plan.detachSaveLink) { Write-Host '将解除本次接入创建的 Save 联接。' }
    Write-Host '不会删除存档、密钥和审计记录。'
    $word='ROLLBACK'
} else { throw '预览结果异常。' }
Write-Host '请核对以上路径、任务和变更，确认已有本机独立备份。'
$answer = Read-Host "确认执行请输入 $word ，其他输入取消"
if ($answer -cne $word) { Write-Host '已取消，没有执行安装或撤销。'; return }
if ((Get-DysonFileHash $ConfigPath) -cne $cfgHash -or (Get-DysonFileHash $installer) -cne $installHash) {
    throw '预览后配置或脚本改变，请重新核对。'
}
try { $review=& $installer @params }
catch {
    Write-Host '复核未通过。' (Get-ZgKnownReason $_.Exception.Message)
    throw
}
if (($plan | ConvertTo-Json -Compress) -cne ($review | ConvertTo-Json -Compress)) {
    throw '计划发生变化，请重新预览。'
}
try { $result=& $installer @params -Apply }
catch {
    Write-Host '执行没有完成。请先查看私有目录下 Host 的审计记录，切勿重复执行。'
    throw
}
if ($result.action -ceq 'installed') { Write-Host '已接入。请用 Start.cmd 打开面板，检查后再启动游戏。' }
elseif ($result.action -ceq 'retired') { Write-Host '已撤销本次接入。请保留独立存档及审计记录。' }
else { throw '请先核对 Host 审计记录。' }
