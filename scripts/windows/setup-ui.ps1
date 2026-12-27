#requires -Version 5.1
function Get-ZgLayout {
@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="逐光 · 专服设置" Width="700" Height="838" MinWidth="495" MinHeight="382" WindowStartupLocation="CenterScreen"
        FontFamily="Microsoft YaHei UI, Segoe UI" FontSize="14" Foreground="#192E3B" Background="#FAFCFD"
        UseLayoutRounding="True" TextOptions.TextFormattingMode="Display" Language="zh-CN">
  <Window.Resources>
    <Style TargetType="TextBlock">
      <Setter Property="TextWrapping" Value="Wrap"/>
    </Style>
    <Style x:Key="Hint" TargetType="TextBlock" BasedOn="{StaticResource {x:Type TextBlock}}">
      <Setter Property="Foreground" Value="#526974"/><Setter Property="FontSize" Value="13"/>
      <Setter Property="Margin" Value="0,5,0,0"/>
    </Style>
    <Style x:Key="Section" TargetType="TextBlock" BasedOn="{StaticResource {x:Type TextBlock}}">
      <Setter Property="FontWeight" Value="DemiBold"/><Setter Property="FontSize" Value="17"/>
      <Setter Property="Margin" Value="0,20,0,7"/>
    </Style>
    <Style TargetType="Label">
      <Setter Property="Padding" Value="0,8,0,5"/><Setter Property="Foreground" Value="#203945"/>
    </Style>
    <Style TargetType="TextBox">
      <Setter Property="Background" Value="White"/><Setter Property="BorderBrush" Value="#ABBDC5"/>
      <Setter Property="Padding" Value="8,5"/><Setter Property="VerticalContentAlignment" Value="Center"/>
      <Setter Property="MinHeight" Value="34"/>
      <Style.Triggers>
        <Trigger Property="IsKeyboardFocused" Value="True"><Setter Property="BorderBrush" Value="#006F78"/></Trigger>
      </Style.Triggers>
    </Style>
    <Style TargetType="PasswordBox">
      <Setter Property="Padding" Value="8,5"/><Setter Property="BorderBrush" Value="#ABBDC5"/>
      <Setter Property="MinHeight" Value="34"/><Setter Property="VerticalContentAlignment" Value="Center"/>
    </Style>
    <Style TargetType="RadioButton">
      <Setter Property="Margin" Value="0,4,27,4"/><Setter Property="VerticalContentAlignment" Value="Center"/>
    </Style>
    <Style TargetType="Button">
      <Setter Property="Background" Value="White"/><Setter Property="Foreground" Value="#1C4657"/>
      <Setter Property="BorderBrush" Value="#A6BCC7"/><Setter Property="Padding" Value="15,6"/>
      <Setter Property="MinHeight" Value="34"/><Setter Property="Margin" Value="8,0,0,0"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Surface" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
                     CornerRadius="5" BorderThickness="1" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="True"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Surface" Property="BorderBrush" Value="#006667"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Surface" Property="BorderBrush" Value="#BD6E15"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="Surface" Property="Opacity" Value="0.72"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Surface" Property="Opacity" Value="0.58"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <DockPanel>
    <Border DockPanel.Dock="Top" Background="#133344" Padding="27,16">
      <DockPanel>
        <Viewbox Width="40" Height="40" Margin="0,0,14,0">
          <Canvas Width="44" Height="44">
            <Ellipse Width="29" Height="29" Canvas.Left="7.5" Canvas.Top="7.5" Fill="#FFCE77"/>
            <Path Data="M 9,20 C -10,38 8,39 29,27 C 48,15 46,5 34,9" Stroke="#D7EFF1" StrokeThickness="2.2"/>
            <Ellipse Canvas.Left="34" Canvas.Top="16" Width="6" Height="6" Fill="#D7EFF1"/>
          </Canvas>
        </Viewbox>
        <TextBlock Name="Step" DockPanel.Dock="Right" Text="1 / 3" Foreground="#DAEBEF" VerticalAlignment="Center"/>
        <StackPanel>
          <TextBlock Name="TitleLine" Text="设置逐光专服" Foreground="White" FontSize="21" FontWeight="DemiBold"/>
          <TextBlock Name="Subtitle" Text="先配置管理面板，游戏和模组稍后接入。" Foreground="#D2E5E9" FontSize="13"/>
        </StackPanel>
      </DockPanel>
    </Border>
    <Border DockPanel.Dock="Bottom" Background="White" BorderBrush="#DAE4E8" BorderThickness="0,1,0,0" Padding="24,13">
      <StackPanel>
        <TextBlock Name="Status" Foreground="#9B4328" Visibility="Collapsed" Margin="0,0,0,10"/>
        <DockPanel>
          <Button Name="Next" DockPanel.Dock="Right" Content="预览配置" Background="#006769" Foreground="White"
                  Width="132" BorderBrush="#005B62" FontWeight="DemiBold" Padding="8,8"/>
          <Button Name="Back" DockPanel.Dock="Right" Content="返回修改" Visibility="Collapsed"/>
          <TextBlock Name="Safety" Text="预览不会创建文件。" FontSize="13" Foreground="#526974" VerticalAlignment="Center"/>
        </DockPanel>
      </StackPanel>
    </Border>
    <ScrollViewer Name="Scroll" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Focusable="True">
      <StackPanel Margin="29,18,29,24">
        <StackPanel Name="Form">
          <StackPanel Name="Network">
            <TextBlock Text="怎样连接游戏？" FontSize="17" FontWeight="DemiBold"/>
            <WrapPanel Margin="0,5,0,0">
              <RadioButton Name="Local" GroupName="Mode" IsChecked="True" Content="本机管理"/>
              <RadioButton Name="Lan" GroupName="Mode" Content="局域网联机"/>
              <RadioButton Name="Https" GroupName="Mode" Content="自有 HTTPS"/>
            </WrapPanel>
            <TextBlock Name="LocalInfo" Style="{StaticResource Hint}" Text="仅在这台电脑通过 HTTP 管理，无需域名。"/>
            <StackPanel Name="LanOptions" Visibility="Collapsed">
              <DockPanel>
                <StackPanel DockPanel.Dock="Right" Width="122" Margin="14,0,0,0">
                  <Label Target="{Binding ElementName=GamePort}" Content="游戏端口"/>
                  <TextBox Name="GamePort" MaxLength="5" Text="8469"/>
                </StackPanel>
                <StackPanel>
                  <Label Target="{Binding ElementName=IP}" Content="本机局域网 IPv4（可手填）"/>
                  <ComboBox Name="IP" IsEditable="True" MinHeight="34" Padding="6,5" VerticalContentAlignment="Center"/>
                </StackPanel>
              </DockPanel>
              <TextBlock Style="{StaticResource Hint}" Text="面板仅限本机。玩家在游戏内“加入游戏”填地址和端口。请核对 Nebula 端口及房间密码。"/>
            </StackPanel>
            <StackPanel Name="HttpsOptions" Visibility="Collapsed">
              <Label Target="{Binding ElementName=Origin}" Content="HTTPS 域名（可带端口）"/>
              <TextBox Name="Origin" MaxLength="176"/>
              <WrapPanel Margin="0,9,0,0">
                <CheckBox Name="Join" Content="玩家申请与下载 /join" Margin="0,0,24,4"/>
                <CheckBox Name="Gate" Content="设备验证" Margin="0,0,0,4"/>
              </WrapPanel>
              <TextBlock Style="{StaticResource Hint}" Text="需自备证书和反向代理，之后从 HTTPS 域名登录。设备验证还需安装 Access 和 Entry 插件。"/>
            </StackPanel>
          </StackPanel>
          <Label Name="HomeLabel" Target="{Binding ElementName=Base}" Content="私有目录（新建）" Margin="0,8,0,0"/>
          <DockPanel>
            <Button DockPanel.Dock="Right" Name="PickBase" Content="选择位置"/>
            <TextBox Name="Base"/>
          </DockPanel>
          <TextBlock Name="HomeHint" Style="{StaticResource Hint}" Text="存放管理员配置、密钥和备份。上级目录须已存在。"/>
          <StackPanel Name="Details">
            <TextBlock Style="{StaticResource Section}" Text="专服文件"/>
            <Border CornerRadius="5" Background="#FFF2D9" Padding="11,8">
              <TextBlock Foreground="#794B14" FontSize="13" Text="请选择独立的游戏副本和专服存档。请勿直接使用个人 Steam 安装目录或单机存档。"/>
            </Border>
            <Expander Name="Hints" Header="查看本机检测到的位置（仅供复制前核对）" FontSize="13" Margin="0,8,0,0" Visibility="Collapsed">
              <TextBlock Name="Locations" Style="{StaticResource Hint}"/>
            </Expander>
            <Label Target="{Binding ElementName=Game}" Content="游戏目录（含 DSPGAME.exe）"/>
            <DockPanel>
              <Button DockPanel.Dock="Right" Name="PickGame" Content="浏览" AutomationProperties.Name="浏览游戏目录"/>
              <TextBox Name="Game"/>
            </DockPanel>
            <Label Target="{Binding ElementName=Saves}" Content="存档目录"/>
            <DockPanel>
              <Button DockPanel.Dock="Right" Name="PickSaves" Content="浏览" AutomationProperties.Name="浏览存档目录"/>
              <TextBox Name="Saves"/>
            </DockPanel>
            <TextBlock Style="{StaticResource Section}" Text="管理面板"/>
            <UniformGrid Columns="2">
              <StackPanel Margin="0,0,7,0">
                <Label Target="{Binding ElementName=Site}" Content="服务器名称"/>
                <TextBox Name="Site" MaxLength="36" Text="我的戴森球专服"/>
              </StackPanel>
              <StackPanel Margin="7,0,0,0">
                <Label Target="{Binding ElementName=Admin}" Content="管理员账号"/>
                <TextBox Name="Admin" MaxLength="48" Text="admin"/>
              </StackPanel>
              <StackPanel Margin="0,0,7,0">
                <Label Target="{Binding ElementName=Password}" Content="管理员密码（12 至 160 位）"/>
                <PasswordBox Name="Password" MaxLength="160"/>
              </StackPanel>
              <StackPanel Margin="7,0,0,0">
                <Label Target="{Binding ElementName=Again}" Content="再次输入密码"/>
                <PasswordBox Name="Again" MaxLength="160"/>
              </StackPanel>
            </UniformGrid>
            <Expander Name="Advanced" Header="多服设置 · 管理端口和游戏任务名" Margin="0,16,0,0">
              <StackPanel>
                <DockPanel>
                  <StackPanel Width="125" DockPanel.Dock="Left" Margin="0,0,14,0">
                    <Label Target="{Binding ElementName=Port}" Content="管理端口"/>
                    <TextBox Name="Port" Text="13026" MaxLength="5"/>
                  </StackPanel>
                  <StackPanel>
                    <Label Target="{Binding ElementName=Task}" Content="预留游戏任务名"/>
                    <TextBox Name="Task" Text="Dyson-Game-Start" MaxLength="120"/>
                  </StackPanel>
                </DockPanel>
                <TextBlock Style="{StaticResource Hint}" Text="每个服请使用独立目录、端口和任务名。向导不会注册计划任务。"/>
              </StackPanel>
            </Expander>
          </StackPanel>
        </StackPanel>
        <StackPanel Name="Summary" Visibility="Collapsed">
          <TextBlock Name="SummaryTitle" FontWeight="DemiBold" FontSize="19"/>
          <TextBlock Name="Description" Style="{StaticResource Hint}" Margin="0,8,0,12" LineHeight="22"/>
          <TextBox Name="Result" BorderThickness="1" Background="White" Padding="14,12"
                   TextWrapping="Wrap" IsReadOnly="True" IsReadOnlyCaretVisible="True" AcceptsReturn="True" TextBlock.LineHeight="23"/>
          <TextBlock Name="After" Margin="0,16,0,0" LineHeight="22" Foreground="#2D5869"/>
        </StackPanel>
      </StackPanel>
    </ScrollViewer>
  </DockPanel>
</Window>
'@
}

function New-ZgWindow($Hints,[string]$Base) {
    $layout = Get-ZgLayout
    $window = [Windows.Markup.XamlReader]::Parse($layout)
    $ui = @{ Window=$window; Page='Form'; Plan=$null; Job=$null; Server=$null; HintsData=$Hints; Listed=$false; CanStart=$false }
    foreach ($match in [regex]::Matches($layout,' Name="(\w+)"')) {
        $key = $match.Groups[1].Value
        $ui[$key] = $window.FindName($key)
    }
    # The visual order of DockPanel controls differs from their declaration order.
    $order = @('Local','Lan','Https','IP','GamePort','Origin','Join','Gate','Base','PickBase','Hints',
        'Game','PickGame','Saves','PickSaves','Site','Admin','Password','Again','Advanced','Port','Task','Result','Back','Next')
    for ($i=0; $i -lt $order.Length; $i++) {
        [Windows.Input.KeyboardNavigation]::SetTabIndex($ui[$order[$i]],$i)
    }
    $ui.Base.Text = $Base
    $places = @($Hints.Games)
    if ($Hints.Saves) { $places += $Hints.Saves }
    if ($places.Count) {
        $ui.Locations.Text = ($places -join [Environment]::NewLine)
        $ui.Hints.Visibility='Visible'
    }
    return $ui
}

function Update-ZgConnection($Ui,[string[]]$Addresses) {
    $Ui.LocalInfo.Visibility='Collapsed'
    $Ui.LanOptions.Visibility='Collapsed'
    $Ui.HttpsOptions.Visibility='Collapsed'
    if ($Ui.Lan.IsChecked) {
        $Ui.LanOptions.Visibility='Visible'
        if (!$Ui.Listed) {
            $Ui.Listed=$true
            foreach ($ip in $Addresses) { $null=$Ui.IP.Items.Add($ip) }
            if ($Ui.IP.Items.Count -eq 1) { $Ui.IP.Text=$Ui.IP.Items[0] }
        }
    } elseif ($Ui.Https.IsChecked) { $Ui.HttpsOptions.Visibility='Visible' }
    else { $Ui.LocalInfo.Visibility='Visible' }
}

function Update-ZgLocation($Ui) {
    $state = Get-ZgHomeState (ConvertTo-ZgPathInput $Ui.Base.Text)
    $Ui.HomeHint.Foreground='#526974'
    if ($state -eq 'Existing') {
        $Ui.HomeLabel.Content='私有目录（只读检查）'
        $Ui.Details.Visibility='Collapsed'
        $Ui.Network.Visibility='Collapsed'
        $Ui.Password.Clear()
        $Ui.Again.Clear()
        $Ui.HomeHint.Text='发现现有配置。请只检查自己的可信配置。不会改写或启动已有服务。新建另一服请改用其他目录。'
        $Ui.Next.Content='仅诊断'
        $Ui.Safety.Text='不会接管已有实例。'
    } else {
        $Ui.HomeLabel.Content='私有目录（新建）'
        $Ui.Details.Visibility='Visible'
        $Ui.Network.Visibility='Visible'
        $Ui.Next.Content='预览配置'
        $Ui.Safety.Text='预览不会创建文件。'
        $Ui.HomeHint.Text='存放管理员配置、密钥和备份。上级目录须已存在。'
        if ($state -eq 'Conflict') {
            $Ui.HomeHint.Text='此位置已存在，未发现可检查的配置。请在路径末尾加一个全新的文件夹名。'
            $Ui.HomeHint.Foreground='#9B4328'
        }
    }
}

function Read-ZgForm($Ui) {
    $mode = if ($Ui.Lan.IsChecked) {'Lan'} elseif ($Ui.Https.IsChecked) {'Https'} else {'Local'}
    $plan = New-ZgPlan @{
        Base=$Ui.Base.Text; Mode=$mode; Game=$Ui.Game.Text; Saves=$Ui.Saves.Text; Name=$Ui.Site.Text
        Admin=$Ui.Admin.Text; Port=$Ui.Port.Text; Task=$Ui.Task.Text; Origin=$Ui.Origin.Text
        Join=$Ui.Join.IsChecked; Gate=$Ui.Gate.IsChecked; IP=$Ui.IP.Text; GamePort=$Ui.GamePort.Text
    }
    if (!$plan.Existing) {
        $password = $Ui.Password.SecurePassword
        $again = $Ui.Again.SecurePassword
        try { Assert-ZgPassword $password $again }
        finally { $password.Dispose(); $again.Dispose() }
    }
    return $plan
}

function Set-ZgReview($Ui) {
    $p = $Ui.Plan
    $Ui.Page='Review'
    $Ui.Step.Text='2 / 3'
    $Ui.TitleLine.Text='核对设置'
    $Ui.Subtitle.Text='预览已通过，尚未创建任何文件。'
    $Ui.Form.Visibility='Collapsed'
    $Ui.Summary.Visibility='Visible'
    $Ui.SummaryTitle.Text=$p.Name
    $Ui.Description.Text='确认后将在新私有目录创建配置、数据目录、日志和备份目录。自动备份与自动重启默认关闭。'
    if ($Ui.HintsData.Games -contains $p.Game -or $Ui.HintsData.Saves -eq $p.Saves) {
        $Ui.Description.Text='你选择了检测到的游戏或存档位置。请确认这是独立专服副本和专服账户的存档。个人游戏请返回修改。'
        $Ui.Description.Foreground='#9B4328'
    } else { $Ui.Description.Foreground='#526974' }
    $lines = @("新私有目录  $($p.Base)","游戏副本  $($p.Game)","存档目录  $($p.Saves)",'',
        "管理员  $($p.Admin)","管理入口  $($p.Login)","本机管理端口  $($p.Port)","预留任务名  $($p.Task)",'')
    if ($p.Mode -eq 'Https') {
        $lines += "游戏域名  $($p.Address)"
        if ($p.Join) { $lines += "玩家入口  $($p.Origin)/join" } else { $lines += '玩家申请与下载关闭' }
        if ($p.Gate) { $lines += '创建独立验证密钥。还需配套安装 Access 和 Entry。' }
        else { $lines += '未启用设备验证。启动器邀请不能限制游戏连接。' }
        $Ui.After.Text='请先部署 HTTPS 反向代理和证书，使用对应域名登录。向导不会配置代理、开放端口或发布启动器。'
    } elseif ($p.Mode -eq 'Lan') {
        $lines += "局域网游戏地址  $($p.Address)"
        $Ui.After.Text='玩家在游戏内“加入游戏”填写上述游戏地址。请另行确认 Nebula 端口和房间密码。管理面板仅限本机，不向玩家提供管理员密码。'
    } else {
        $lines += "默认游戏地址  $($p.Address)"
        $Ui.After.Text='仅限本机管理，不启用公开申请、下载或设备验证。'
    }
    $Ui.Result.Text = $lines -join [Environment]::NewLine
    $Ui.Safety.Text='不改游戏或存档，不注册任务。'
    $Ui.Back.Content='返回修改'
    $Ui.Back.Visibility='Visible'
    $Ui.Next.Content='确认创建'
    $Ui.Scroll.ScrollToTop()
    $null=$Ui.Back.Focus()
}

function Set-ZgReport($Ui,$Report) {
    $p = $Ui.Plan
    $Ui.CanStart=$false
    $Ui.Page='Report'
    $Ui.Form.Visibility='Collapsed'
    $Ui.Summary.Visibility='Visible'
    $Ui.Back.Visibility='Visible'
    $Ui.Back.Content='其他目录'
    $Ui.Next.Content='完成'
    $Ui.Description.Foreground='#526974'
    $Ui.Description.Text='仅检查本机配置与文件。未验证实际联机、计划任务或存档内容。'
    $Ui.Safety.Text='未启动游戏。'
    $lines=@()
    if ($p.Existing) {
        $Ui.Step.Text='只读'
        $Ui.TitleLine.Text='现有配置检查'
        $Ui.Subtitle.Text='未修改现有配置，也未启动控制台。'
        $Ui.After.Text='如需启动，请从程序目录双击 Start.cmd 并选择所需配置。'
    } else {
        $Ui.Step.Text='3 / 3'
        $Ui.TitleLine.Text='已创建管理配置'
        $Ui.Subtitle.Text='可先启动面板。开服前请完成游戏接入。'
        $lines += "管理入口  $($p.Login)"
        if ($p.Mode -eq 'Lan') { $lines += '游戏内“加入游戏”  '+$p.Address+'（房间密码请另行确认）' }
        if ($p.Mode -eq 'Https') { $lines += '请先配置 HTTPS 反向代理和证书。' }
        $Ui.After.Text='先用 Starter.cmd 准备基础模组，按快速入门接入游戏。请保留面板窗口，按 Ctrl+C 停止，下次双击 Start.cmd。'
        $Ui.Safety.Text='只启动本机面板，不启动游戏。'
    }
    $lines += "配置文件  $($p.Config)"
    if ($null -eq $Report) {
        $Ui.SummaryTitle.Text='暂未完成检查'
        $lines += '请返回选择此私有目录，重新运行只读诊断。'
    } else {
        $pending=@($Report.rows | Where-Object { $_.level -in @('todo','error') })
        $passed=@($Report.rows | Where-Object { $_.level -eq 'ok' })
        $Ui.SummaryTitle.Text=if ($pending.Count) { "还有 $($pending.Count) 项需要核对" } else { '静态检查已通过' }
        if ($pending.Count) {
            $lines += ''
            foreach ($row in $pending) { $lines += '•  '+$row.detail }
        }
        if ($passed.Count) {
            $lines += '','已通过'
            foreach ($row in $passed) { $lines += '•  '+$row.detail }
        }
        if (!$p.Existing -and @($passed | Where-Object check -eq 'config').Count) {
            $Ui.CanStart=$true
            $Ui.Next.Content='启动控制台'
        }
    }
    if (!$p.Existing -and !$Ui.CanStart) {
        $Ui.After.Text='请先核对配置、完成只读诊断，再从程序目录双击 Start.cmd 启动面板。'
    }
    $Ui.Result.Text=$lines -join [Environment]::NewLine
    $Ui.Scroll.ScrollToTop()
    $null=$Ui.Back.Focus()
}

function Select-ZgFolder($Ui,[string]$Field) {
    $dialog=[Windows.Forms.FolderBrowserDialog]::new()
    try {
        $dialog.ShowNewFolderButton=$false
        $dialog.Description=switch ($Field) {
            'Base' { '请选择新私有目录的上级文件夹，或直接选择已有配置所在目录。' }
            'Game' { '请选择已有的独立游戏副本，勿直接选用 Steam 个人游戏目录。' }
            'Saves' { '请选择已有的专服存档目录。' }
        }
        if ($dialog.ShowDialog() -eq 'OK') {
            $choice=$dialog.SelectedPath
            if ($Field -eq 'Base' -and (Get-ZgHomeState $choice) -ne 'Existing') {
                $choice=[IO.Path]::Combine($choice,'ZhuguangDSP')
            }
            $Ui[$Field].Text=$choice
        }
    } finally { $dialog.Dispose() }
}

function Set-ZgStatus($Ui,[string]$Message,[switch]$Busy) {
    $Ui.Next.IsEnabled=!$Busy
    $Ui.Back.IsEnabled=!$Busy
    $Ui.Form.IsEnabled=!$Busy
    $Ui.Status.Foreground=if ($Busy) {'#006769'} else {'#9B4328'}
    $Ui.Status.Text=$Message
    $Ui.Status.Visibility=if ($Message) {'Visible'} else {'Collapsed'}
}

function Reset-ZgForm($Ui) {
    $Ui.Plan=$null
    $Ui.Page='Form'
    $Ui.Step.Text='1 / 3'
    $Ui.TitleLine.Text='设置逐光专服'
    $Ui.Subtitle.Text='先配置管理面板，游戏和模组稍后接入。'
    $Ui.Form.Visibility='Visible'
    $Ui.Summary.Visibility='Collapsed'
    $Ui.Back.Visibility='Collapsed'
    Set-ZgStatus $Ui ''
    Update-ZgLocation $Ui
    $Ui.Scroll.ScrollToTop()
    $null=$Ui.Base.Focus()
}

function Invoke-ZgStep($Ui,$Runtime) {
    if ($Ui.Job -or $Ui.Server) { return }
    switch ($Ui.Page) {
        'Form' {
            $Ui.Plan=Read-ZgForm $Ui
            if ($Ui.Plan.Existing) {
                $Ui.Job=Start-ZgWork $Runtime $Ui.Plan Doctor
                Set-ZgStatus $Ui '正在只读检查已有配置…' -Busy
            } else {
                $Ui.Job=Start-ZgWork $Runtime $Ui.Plan Preview
                Set-ZgStatus $Ui '正在核对设置和本机目录…' -Busy
            }
        }
        'Review' {
            $password=$Ui.Password.SecurePassword
            try { $Ui.Job=Start-ZgWork $Runtime $Ui.Plan Apply $password }
            finally {
                $password.Dispose()
                $Ui.Password.Clear()
                $Ui.Again.Clear()
            }
            Set-ZgStatus $Ui '正在创建私有目录和管理配置…' -Busy
        }
        'Report' {
            if (!$Ui.CanStart) { $Ui.Window.Close(); return }
            $Ui.Server=Start-ZgWork $Runtime $Ui.Plan Start
            $Ui.StartedAt=[Diagnostics.Stopwatch]::StartNew()
            Set-ZgStatus $Ui '正在启动本机管理面板…' -Busy
        }
    }
}

function Complete-ZgStep($Ui,$Runtime) {
    if ($Ui.Server) {
        if (!$Ui.Server.HasExited -and $Ui.StartedAt.Elapsed.TotalSeconds -lt 2) { return }
        $exited=$Ui.Server.HasExited
        $Ui.Server.Dispose()
        $Ui.Server=$null
        $Ui.CanStart=$false
        $Ui.Next.Content='完成'
        Set-ZgStatus $Ui ''
        if ($exited) {
            Set-ZgStatus $Ui '控制台已退出。请核对端口与现有实例，使用 Start.cmd 查看启动提示。'
        } else {
            $Ui.TitleLine.Text='控制台进程已启动'
            $Ui.Subtitle.Text='请等待控制台显示监听成功，再访问管理入口。'
            $Ui.Safety.Text='关闭向导不会停止控制台。'
        }
        return
    }
    if (!$Ui.Job -or !$Ui.Job.Process.HasExited) { return }
    $job=$Ui.Job
    $Ui.Job=$null
    $report=Receive-ZgWork $job
    Set-ZgStatus $Ui ''
    switch ($job.Kind) {
        'Preview' { Set-ZgReview $Ui }
        'Apply' {
            $Ui.Job=Start-ZgWork $Runtime $Ui.Plan Doctor
            Set-ZgStatus $Ui '已创建配置，正在检查开服还需要的文件…' -Busy
        }
        'Doctor' { Set-ZgReport $Ui $report }
    }
}

function Show-ZgProblem($Ui,$Failure) {
    if ($Ui.Page -eq 'Review') {
        if ($Ui.Plan.Created) { Set-ZgReport $Ui $null }
        else { Reset-ZgForm $Ui }
    }
    $message='操作未完成。请检查本机路径、权限、端口和安装包。'
    if ($Failure.Exception -is [Management.Automation.RuntimeException] -and
        $Failure.TargetObject -is [string] -and $Failure.TargetObject -match '^[\u4e00-\u9fa5]') {
        $message=$Failure.TargetObject
    }
    Set-ZgStatus $Ui $message
}

function Show-ZgWizard($Runtime) {
    $homeDir=[IO.Path]::Combine($env:LOCALAPPDATA,'ZhuguangDSP')
    # Discovery is optional on machines with restricted shell folders or drives.
    try { $hints=Get-ZgComputerHints } catch { $hints=Get-ZgHints @() '' }
    $ui=New-ZgWindow $hints $homeDir
    $area=[Windows.SystemParameters]::WorkArea
    $ui.Window.Width=[Math]::Min($ui.Window.Width,$area.Width)
    $ui.Window.Height=[Math]::Min($ui.Window.Height,$area.Height)
    $ui.Base.Add_TextChanged({ Update-ZgLocation $ui })
    $ui.Local.Add_Checked({ Update-ZgConnection $ui @() })
    $ui.Https.Add_Checked({ Update-ZgConnection $ui @() })
    $ui.Lan.Add_Checked({
        $addresses=@()
        if (!$ui.Listed) { $addresses=@(Get-ZgLocalAddresses) }
        Update-ZgConnection $ui $addresses
    })
    $ui.PickBase.Add_Click({ Select-ZgFolder $ui Base })
    $ui.PickGame.Add_Click({ Select-ZgFolder $ui Game })
    $ui.PickSaves.Add_Click({ Select-ZgFolder $ui Saves })
    $ui.Back.Add_Click({ Reset-ZgForm $ui })
    $ui.Next.Add_Click({
        try { Invoke-ZgStep $ui $Runtime }
        catch { Show-ZgProblem $ui $_ }
    })
    # Keep the UI responsive while the CLI checks disk permissions or hashes a password.
    $timer=[Windows.Threading.DispatcherTimer]::new()
    $timer.Interval=[TimeSpan]::FromMilliseconds(150)
    $timer.Add_Tick({
        try { Complete-ZgStep $ui $Runtime }
        catch { Show-ZgProblem $ui $_ }
    })
    $ui.Window.Add_Closing({
        param($source,$eventArgs)
        if ($ui.Job -and $ui.Job.Kind -eq 'Apply') {
            $eventArgs.Cancel=$true
            Set-ZgStatus $ui '正在创建配置，请稍候再关闭。' -Busy
        }
    })
    $ui.Window.Add_Loaded({
        if ($ui.Network.IsVisible) { $null=$ui.Local.Focus() } else { $null=$ui.Base.Focus() }
    })
    $ui.Window.Add_PreviewKeyDown({
        param($source,$eventArgs)
        if ($ui.IP.IsDropDownOpen -or [Windows.Input.Keyboard]::Modifiers -ne 'None') { return }
        if ($eventArgs.Key -eq [Windows.Input.Key]::PageDown) { $ui.Scroll.PageDown(); $eventArgs.Handled=$true }
        if ($eventArgs.Key -eq [Windows.Input.Key]::PageUp) { $ui.Scroll.PageUp(); $eventArgs.Handled=$true }
    })
    Update-ZgLocation $ui
    try {
        $timer.Start()
        $null=$ui.Window.ShowDialog()
    } finally {
        $timer.Stop()
        $ui.Password.Clear()
        $ui.Again.Clear()
        if ($ui.Job) { $ui.Job.Process.Dispose() }
        if ($ui.Server) { $ui.Server.Dispose() }
    }
}
