#requires -Version 5.1
# Windows PowerShell -STA, after npm run build. No Pester, GUI, network,
# production settings, game processes, task registration or real data.
[CmdletBinding()]
param([string]$NodeExe)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot,'..\..\..'))
. "$repo\scripts\windows\setup-core.ps1"
. "$repo\scripts\windows\setup-ui.ps1"
$source=New-ZgRuntime $repo $NodeExe
& "$repo\scripts\windows\setup.ps1" -NodeExe $source.Node -NoGui
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase

function Assert-SetupTest([bool]$Condition,[string]$Reason) {
    if (!$Condition) { throw "setup-wizard test failed: $Reason" }
}
function Assert-SetupRefused([scriptblock]$Action,[string]$Reason) {
    $refused=$false
    try { $null=& $Action } catch { $refused=$true }
    Assert-SetupTest $refused $Reason
}
function Complete-SetupFixture($Ui,$Runtime,[string]$Expected,[string]$Secret) {
    Assert-SetupTest ($Ui.Job.Kind -eq $Expected) "expected $Expected"
    $info=$Ui.Job.Process.StartInfo
    Assert-SetupTest (!$info.UseShellExecute -and $info.FileName -eq $Runtime.Node -and $info.CreateNoWindow) 'fixed Node child'
    Assert-SetupTest (!$info.Arguments.Contains($Secret) -and !$info.EnvironmentVariables.ContainsKey('DYSON_NEW_PASSWORD')) 'no password retained'
    Assert-SetupTest ($info.Arguments.Contains('"--apply"') -eq ($Expected -eq 'Apply')) 'separate apply'
    Assert-SetupTest ($Ui.Job.Process.WaitForExit(60000)) 'fixture timed out'
    Assert-SetupTest (!$Ui.Job.Output.Result.Contains($Secret) -and !$Ui.Job.Error.Result.Contains($Secret)) 'clean CLI output'
    Complete-ZgStep $Ui $Runtime
}
function ConvertTo-SetupTestIp([byte[]]$Bytes) { [Net.IPAddress]::new($Bytes).ToString() }

$private=ConvertTo-SetupTestIp @(172,16,7,33)
foreach ($ip in @($private,(ConvertTo-SetupTestIp @(10,0,0,1)),(ConvertTo-SetupTestIp @(172,31,255,1)),(ConvertTo-SetupTestIp @(192,168,0,1)))) {
    Assert-SetupTest (Test-ZgPrivateIPv4 $ip) 'private IPv4 accepted'
}
foreach ($ip in @('', '::1','localhost',(@(10,1) -join '.'),'127.0.0.1','0.0.0.0',(ConvertTo-SetupTestIp @(172,15,7,1)),(ConvertTo-SetupTestIp @(172,32,7,1)),
    (ConvertTo-SetupTestIp @(169,254,1,1)),(ConvertTo-SetupTestIp @(192,167,7,1)),(ConvertTo-SetupTestIp @(203,0,113,1)))) {
    Assert-SetupTest (!(Test-ZgPrivateIPv4 $ip)) 'non-private or ambiguous IPv4 refused'
}

$work=[IO.Path]::Combine($repo,'_work')
Assert-SetupTest (Test-ZgLocalPath $work) 'fixture workspace is local'
$fixtureName='zw-'+[Guid]::NewGuid().ToString('N').Substring(0,10)
$fixture=[IO.Path]::Combine($work,$fixtureName)
if ([IO.Directory]::Exists($fixture)) { throw 'fixture name conflict' }
$null=[IO.Directory]::CreateDirectory($fixture)
$ui=$null
$testPass=[Guid]::NewGuid().ToString('N')+'星 密$\&"'
$marker=$testPass.Substring(0,32)
$secure=ConvertTo-SecureString $testPass -AsPlainText -Force
try {
    # Keep fixture paths outside the copied installation so setup can enforce
    # separate install, home, game and saves roots. Use only built public JS.
    $app=$fixture+'\应用 & 1'
    $null=[IO.Directory]::CreateDirectory($app+'\dist\web')
    [IO.File]::WriteAllText($app+'\dist\web\index.html','fixture')
    [IO.File]::WriteAllText($app+'\package.json','{"type":"module"}')
    foreach ($tree in @('server','shared')) {
        $dir=[IO.Path]::Combine($repo,'dist',$tree)
        foreach ($js in [IO.Directory]::GetFiles($dir,'*.js','AllDirectories')) {
            $copy=$app+$js.Substring($repo.Length)
            $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($copy))
            [IO.File]::Copy($js,$copy)
        }
    }
    $runtime=New-ZgRuntime $app $source.Node
    $aiFolder=[IO.Directory]::CreateDirectory($app+'\scripts\windows').FullName
    foreach ($script in 'ai-deploy.ps1','setup-core.ps1') {
        [IO.File]::Copy($repo+'\scripts\windows\'+$script,$aiFolder+'\'+$script)
    }
    $assistant=$aiFolder+'\ai-deploy.ps1'
    function Confirm-SetupReport([string]$Expected,[int]$Code,[string[]]$Arguments) {
        $reply=& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -STA -NoProfile -NoLogo -NonInteractive -ExecutionPolicy RemoteSigned -File $assistant -NodeExe $source.Node -BaseDir $base @Arguments
        Assert-SetupTest ($LASTEXITCODE -eq $Code) ('assistant exit code ' + $Expected)
        $result=($reply | ConvertFrom-Json)
        Assert-SetupTest ($result.scope -ceq 'static' -and $result.state -ceq $Expected -and !$result.created -and !$result.connected -and !$result.gameStarted) ('assistant state ' + $Expected)
        foreach ($hidden in @('operator.one','example.com',$marker,$private,[IO.Path]::GetFileName($base),'passwordHash','authenticatorKey','DYSON_NEW_PASSWORD')) {
            Assert-SetupTest (!$reply.Contains($hidden)) 'assistant output is anonymous'
        }
    }
    $game=$fixture+'\游戏 (A&B)'
    $saves=$fixture+'\存档 [1]'
    $base=$fixture+'\新服 & 1'
    $steam=$fixture+'\Steam'
    $documents=$fixture+'\Docs'
    $personalGame=$steam+'\steamapps\common\Dyson Sphere Program'
    $personalSaves=$documents+'\Dyson Sphere Program\Save'
    foreach ($dir in @($game,$saves,$personalGame,$personalSaves)) { $null=[IO.Directory]::CreateDirectory($dir) }
    [IO.File]::WriteAllText($personalGame+'\DSPGAME.exe','fixture only')
    $argsLan=@('-Mode','Lan','-LanAddress',$private,'-GameRoot',$game,'-SaveDir',$saves,'-Account','operator.one')
    Confirm-SetupReport new 0 @()
    Confirm-SetupReport preview 0 $argsLan
    Confirm-SetupReport blocked 2 ($argsLan + @('-Join'))
    Confirm-SetupReport blocked 2 ($argsLan + @('-Create'))
    Assert-SetupTest (![IO.Directory]::Exists($base)) 'assistant never creates without owner'
    $hints=Get-ZgHints @($steam,$steam) $documents
    Assert-SetupTest ($hints.Games.Count -eq 1 -and $hints.Games[0] -ceq $personalGame -and $hints.Saves -ceq $personalSaves) 'read-only local hints'

    # Construct the WPF tree in memory only. Never call Show, ShowDialog or
    # the computer-specific discovery routines in this fixture.
    $ui=New-ZgWindow $hints $base
    Assert-SetupTest (!$ui.Window.IsVisible -and $ui.Local.IsChecked -and !$ui.Game.Text -and !$ui.Saves.Text) 'safe defaults'
    $ui.Game.Text='"'+$game+'"'
    $ui.Saves.Text=$saves+'\'
    $ui.Site.Text='--apply 星 "A&B" \\\"Z\'
    $ui.Admin.Text='operator.one'
    $ui.Task.Text='Test Host 02'
    $ui.Port.Text='15031'
    $ui.Password.Password=$testPass
    $ui.Again.Password=$testPass+'?'
    Assert-SetupRefused { Read-ZgForm $ui } 'different passwords'
    $ui.Again.Password=$testPass
    $local=Read-ZgForm $ui
    Assert-SetupTest ($local.Address -eq '127.0.0.1:8469' -and $local.Login -eq 'http://127.0.0.1:15031/') 'local defaults'
    Assert-SetupRefused { Start-ZgWork $runtime $local Apply $secure } 'apply before review'
    $job=Start-ZgWork $runtime $local Preview
    Receive-ZgWork $job
    $local.Admin='changed'
    Assert-SetupRefused { Start-ZgWork $runtime $local Apply $secure } 'review invalidated'
    Assert-SetupTest (![IO.Directory]::Exists($base)) 'local dry-run'

    $ui.Https.IsChecked=$true
    Update-ZgConnection $ui @()
    $ui.Join.IsChecked=$true
    $ui.Gate.IsChecked=$true
    $ui.Origin.Text='http://play.example.com'
    Assert-SetupRefused { Read-ZgForm $ui } 'HTTP origin'
    $ui.Origin.Text='https://play.example.com:8443/'
    $public=Read-ZgForm $ui
    $job=Start-ZgWork $runtime $public Preview
    Assert-SetupTest ($job.Process.StartInfo.Arguments.Contains('"--origin=https://play.example.com:8443"') -and
        $job.Process.StartInfo.Arguments.Contains('"--join=/join"') -and $job.Process.StartInfo.Arguments.Contains('"--device-gate"')) 'HTTPS only options'
    Receive-ZgWork $job
    Assert-SetupTest (![IO.Directory]::Exists($base) -and $public.Address -ceq 'play.example.com') 'HTTPS dry-run'

    $ui.Lan.IsChecked=$true
    Update-ZgConnection $ui @()
    Assert-SetupTest ($ui.IP.IsEditable -and !$ui.IP.Text -and $ui.LanOptions.Visibility -eq 'Visible') 'manual address without adapters'
    $panel=$ui.Window.Content
    $panel.Measure([Windows.Size]::new(490,430))
    $panel.Arrange([Windows.Rect]::new(0,0,490,430))
    $panel.UpdateLayout()
    Assert-SetupTest ($ui.Scroll.ScrollableHeight -gt 0 -and $ui.Scroll.ViewportHeight -gt 160 -and
        $ui.Next.ActualWidth -gt 100 -and $ui.Game.ActualWidth -gt 180 -and $ui.IP.TabIndex -lt $ui.GamePort.TabIndex -and
        $ui.Game.TabIndex -lt $ui.PickGame.TabIndex -and $ui.Again.TabIndex -lt $ui.Next.TabIndex) 'scroll and tab order on narrow displays'
    $editor=$ui.IP.Template.FindName('PART_EditableTextBox',$ui.IP)
    Assert-SetupTest ($editor -and !$editor.IsReadOnly) 'LAN template keeps the native editor'
    $editor.Text='127.0.0.1'
    Assert-SetupTest ($ui.IP.Text -ceq $editor.Text) 'manual LAN input reaches the form'
    Assert-SetupRefused { Read-ZgForm $ui } 'loopback for LAN'
    $ui.IP.Text=$private
    foreach ($badPort in @('0','65536',$ui.Port.Text,'8e3')) {
        $ui.GamePort.Text=$badPort
        Assert-SetupRefused { Read-ZgForm $ui } 'invalid LAN port'
    }
    $ui.GamePort.Text='8469'
    $ui.Listed=$false
    Update-ZgConnection $ui @($private)
    Assert-SetupTest ($ui.IP.Items.Count -eq 1 -and $ui.IP.Text -eq $private) 'single adapter selection'
    Invoke-ZgStep $ui $runtime
    Assert-SetupTest ($ui.Job.Process.StartInfo.Arguments -notmatch '--origin|--join|--device-gate') 'stale HTTPS fields excluded'
    Complete-SetupFixture $ui $runtime Preview $marker
    Assert-SetupTest (!$ui.Result.Text.Contains($marker) -and $ui.Page -eq 'Review' -and ![IO.Directory]::Exists($base)) 'preview no writes or password'
    Assert-SetupTest ($ui.LanAddress.Visibility -eq 'Visible' -and $ui.PlayerAddress.IsReadOnly -and
        $ui.PlayerAddress.Text -ceq ($private+':8469') -and $ui.PlayerAddress.TabIndex -lt $ui.Result.TabIndex) 'review isolates the player address'
    Invoke-ZgStep $ui $runtime
    Assert-SetupTest ($ui.Password.SecurePassword.Length -eq 0 -and $ui.Again.SecurePassword.Length -eq 0) 'cleared password boxes'
    Complete-SetupFixture $ui $runtime Apply $marker
    Complete-SetupFixture $ui $runtime Doctor $marker
    Assert-SetupTest ($ui.Page -eq 'Report' -and !$ui.Result.Text.Contains($marker) -and $ui.Result.Text.Contains('Nebula') -and
        $ui.Next.Content -eq '启动控制台' -and !$ui.Server) 'diagnosis lists missing game without launching'
    Confirm-SetupReport pending 2 @()
    Confirm-SetupReport blocked 2 $argsLan
    $raw=[IO.File]::ReadAllText($ui.Plan.Config)
    $config=$raw | ConvertFrom-Json
    Assert-SetupTest (!$raw.Contains($marker) -and $config.passwordHash.StartsWith('scrypt-v1:')) 'hash only'
    Assert-SetupTest ($config.defaults.name -ceq $ui.Site.Text -and $config.game.root -ceq $game -and $config.game.saveDirectory -ceq $saves) 'Windows argument escaping'
    Assert-SetupTest ($config.defaults.address -ceq ($private+':8469') -and $config.port -eq 15031 -and
        !$config.web.playerPath -and $config.game.startTaskName -ceq $ui.Task.Text -and !$config.defaults.restart) 'LAN config'
    Assert-SetupTest (![IO.Directory]::Exists($base+'\Data\game-entry') -and
        [IO.Directory]::GetFileSystemEntries($base+'\Data').Length -eq 0) 'no gate or database'
    Assert-SetupTest ([IO.Directory]::GetFileSystemEntries($game).Length -eq 0 -and
        [IO.Directory]::GetFileSystemEntries($saves).Length -eq 0) 'no game or save writes'
    $created=$ui.Plan
    [IO.File]::WriteAllText($created.Base+'\Data\busy','fixture only')
    Assert-SetupRefused { Assert-ZgNewInstance $created } 'used data folder not launched'
    [IO.File]::AppendAllText($created.Config,[Environment]::NewLine)
    Assert-SetupRefused { Assert-ZgNewInstance $created } 'changed configuration not launched'
    $prior=Get-ZgFingerprint $created.Config
    Reset-ZgForm $ui
    Assert-SetupTest ($ui.Next.Content -ceq '仅诊断') 'existing configuration read only'
    Invoke-ZgStep $ui $runtime
    Complete-SetupFixture $ui $runtime Doctor $marker
    Assert-SetupTest ($ui.Next.Content -ceq '完成' -and $ui.Plan.Existing) 'existing cannot start'
    Assert-SetupTest (!$ui.PlayerAddress.Text -and $ui.LanAddress.Visibility -eq 'Collapsed' -and
        $ui.Progress.Visibility -eq 'Collapsed') 'read-only checks do not reuse new-server details'
    Assert-SetupRefused { Start-ZgWork $runtime $ui.Plan Preview } 'existing cannot be set up'
    Assert-SetupRefused { Assert-ZgNewInstance $ui.Plan } 'existing cannot be started'
    Assert-SetupTest ((Get-ZgFingerprint $created.Config) -ceq $prior) 'existing unchanged'
    $null=[IO.Directory]::CreateDirectory($fixture+'\Empty')
    Assert-SetupRefused { New-ZgPlan @{Base=$fixture+'\Empty'} } 'existing empty directory'
    $ui.Base.Text=$fixture+'\Race'
    Reset-ZgForm $ui
    $ui.Password.Password=$testPass
    $ui.Again.Password=$testPass
    $race=Read-ZgForm $ui
    Receive-ZgWork (Start-ZgWork $runtime $race Preview)
    $null=[IO.Directory]::CreateDirectory($race.Base)
    Assert-SetupRefused { Start-ZgWork $runtime $race Apply $secure } 'directory appeared after preview'
    Assert-SetupTest ([IO.Directory]::GetFileSystemEntries($race.Base).Length -eq 0) 'race did not write'
} finally {
    if ($ui) { $ui.Password.Clear(); $ui.Again.Clear(); $ui.Window.Close() }
    $secure.Dispose()
    $testPass=$null
    $marker=$null
    $target=[IO.Path]::GetFullPath($fixture)
    if ($target -cne [IO.Path]::Combine($work,$fixtureName) -or $fixtureName -notmatch '^zw-[a-f0-9]{10}$' -or !(Test-ZgLocalPath $target)) {
        throw 'refusing fixture cleanup outside isolated workspace'
    }
    foreach ($item in [IO.Directory]::EnumerateFileSystemEntries($target,'*','AllDirectories')) {
        if ([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) { throw 'unexpected link in fixture' }
    }
    [IO.Directory]::Delete($target,$true)
}

# Confirm-SetupReport asserts the last child was blocked (exit 2). Report this
# script's own result only after all assertions and fixture cleanup succeed.
Write-Output 'PASS setup-wizard: local, LAN, HTTPS, quoting, preview, apply, static doctor, conflicts, no launch or secret output'
exit 0
