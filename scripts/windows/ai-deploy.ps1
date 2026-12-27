#requires -Version 5.1
# A deployment assistant receives status codes and check names, never the private configuration.
[CmdletBinding()]
param(
    [ValidateSet('Inspect','Local','Lan','Https')][string]$Mode='Inspect',
    [string]$BaseDir=[IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'),'ZhuguangDSP'),
    [string]$GameRoot='', [string]$SaveDir='', [string]$ServerName='银河工坊',
    [string]$LanAddress='', [string]$GamePort='8469', [string]$PanelPort='13026',
    [string]$SiteOrigin='', [switch]$Join, [switch]$DeviceGate,
    [string]$Account='admin', [string]$GameTask='Dyson-Game-Start', [string]$NodeExe='',
    [switch]$Create
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. "$PSScriptRoot\setup-core.ps1"
$root=[IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot,'..\..'))
$stage='runtime'
function Write-ZgReport([string]$State,[string]$Step,[bool]$Written=$false,$Checks=@()) {
    [ordered]@{
        schema=1; scope='static'; state=$State; step=$Step; created=$Written
        gameStarted=$false; connected=$false; rows=@($Checks)
    } | ConvertTo-Json -Depth 5 -Compress
}
$written=$false
try {
    $runtime=New-ZgRuntime $root $NodeExe
    $stage='directory'
    $homeState=Get-ZgHomeState $BaseDir
    if ($homeState -eq 'Existing') {
        if ($Create -or $Mode -ne 'Inspect') { Write-ZgReport 'blocked' 'inspect-existing'; exit 2 }
        $stage='doctor'
        $plan=New-ZgPlan @{Base=$BaseDir}
        $report=Receive-ZgWork (Start-ZgWork $runtime $plan Doctor)
        $rows=@($report.rows | ForEach-Object { [ordered]@{check=$_.check;level=$_.level} })
        if (!$report.complete) { Write-ZgReport 'pending' 'doctor' $false $rows; exit 2 }
        Write-ZgReport 'checked' 'verify-runtime' $false $rows
        exit 0
    }
    if ($homeState -ne 'New') { Write-ZgReport 'blocked' 'directory'; exit 2 }
    if ($Mode -eq 'Inspect') {
        if ($Create) { Write-ZgReport 'blocked' 'choose-mode'; exit 2 }
        Write-ZgReport 'new' 'choose-mode'
        exit 0
    }
    if (($Mode -ne 'Https' -and ($SiteOrigin -or $Join -or $DeviceGate)) -or
        ($Mode -ne 'Lan' -and ($LanAddress -or $PSBoundParameters.ContainsKey('GamePort')))) {
        Write-ZgReport 'blocked' 'mode-options'
        exit 2
    }
    $stage='preview'
    $plan=New-ZgPlan @{
        Base=$BaseDir;Game=$GameRoot;Saves=$SaveDir;Admin=$Account;Name=$ServerName
        Port=$PanelPort;Task=$GameTask;Mode=$Mode;IP=$LanAddress;GamePort=$GamePort
        Origin=$SiteOrigin;Join=[bool]$Join;Gate=[bool]$DeviceGate
    }
    Receive-ZgWork (Start-ZgWork $runtime $plan Preview)
    if (!$Create) { Write-ZgReport 'preview' 'owner-confirmation'; exit 0 }
    # The owner runs this branch in their own interactive console. No password parameter,
    # generated secret on stdout or unattended confirmation is supported here.
    $stage='owner-input'
    if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected -or $Host.Name -ne 'ConsoleHost') {
        Write-ZgReport 'blocked' 'interactive-owner'; exit 2
    }
    Write-Host '只新建配置和私有目录，不启动游戏或控制台，不注册任务。'
    Write-Host '模式' $plan.Mode '管理入口' $plan.Login '游戏地址' $plan.Address
    Write-Host '公开玩家入口' $plan.Join '准备验证密钥' $plan.Gate
    Write-Host '私有目录' $plan.Base
    Write-Host '游戏目录' $plan.Game
    Write-Host '存档目录' $plan.Saves
    Write-Host '服名' $plan.Name '管理员账号' $plan.Admin '预留任务名' $plan.Task
    if ((Read-Host '请在自己的终端自己输入 CREATE 确认，其他输入取消') -cne 'CREATE') {
        Write-ZgReport 'cancelled' 'owner-confirmation'; exit 2
    }
    $one=$null
    $two=$null
    try {
        $one=Read-Host '管理员密码，12 至 160 个字符' -AsSecureString
        $two=Read-Host '再次输入管理员密码' -AsSecureString
        Assert-ZgPassword $one $two
        $stage='create'
        Receive-ZgWork (Start-ZgWork $runtime $plan Apply $one)
        $written=$true
    } finally {
        if ($one) { $one.Dispose() }
        if ($two) { $two.Dispose() }
    }
    Write-ZgReport 'created' 'inspect' $written
    exit 0
} catch {
    # Even file system errors can include account names or paths. Keep output bounded.
    if ($stage -eq 'create') { Write-ZgReport 'unknown' 'inspect-before-retry' }
    else { Write-ZgReport 'blocked' $stage $written }
    exit 2
}
