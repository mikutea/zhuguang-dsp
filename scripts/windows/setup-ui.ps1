#requires -Version 5.1
function Get-ZgLayout {
@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="逐光 · 专服设置" Width="770" Height="918" MinWidth="495" MinHeight="382" WindowStartupLocation="CenterScreen"
        FontFamily="Microsoft YaHei UI, Segoe UI" FontSize="14" Foreground="#EDF6FF" Background="#061426"
        UseLayoutRounding="True" SnapsToDevicePixels="True" TextOptions.TextFormattingMode="Display" Language="zh-CN">
  <Window.Resources>
    <SolidColorBrush x:Key="Ink" Color="#EDF6FF"/>
    <SolidColorBrush x:Key="Muted" Color="#AAC1D9"/>
    <SolidColorBrush x:Key="Line" Color="#254B69"/>
    <SolidColorBrush x:Key="Gold" Color="#FFDB93"/>
    <SolidColorBrush x:Key="Focus" Color="#79E4FF"/>
    <SolidColorBrush x:Key="Well" Color="#061426"/>
    <SolidColorBrush x:Key="Panel" Color="#0C2037"/>
    <Style TargetType="TextBlock">
      <Setter Property="TextWrapping" Value="Wrap"/>
    </Style>
    <Style x:Key="Hint" TargetType="TextBlock" BasedOn="{StaticResource {x:Type TextBlock}}">
      <Setter Property="Foreground" Value="{StaticResource Muted}"/><Setter Property="FontSize" Value="13"/>
      <Setter Property="Margin" Value="0,6,0,0"/><Setter Property="LineHeight" Value="19"/>
    </Style>
    <Style x:Key="Group" TargetType="Border">
      <Setter Property="Background" Value="{StaticResource Panel}"/>
      <Setter Property="BorderBrush" Value="{StaticResource Line}"/><Setter Property="BorderThickness" Value="1"/>
      <Setter Property="CornerRadius" Value="7"/><Setter Property="Padding" Value="15,9,15,10"/>
      <Setter Property="Margin" Value="0,0,0,11"/>
    </Style>
    <Style x:Key="Star" TargetType="Path">
      <Setter Property="Data" Value="M7,0 C8,5 9,6 14,7 C9,8 8,9 7,14 C6,9 5,8 0,7 C5,6 6,5 7,0Z"/>
      <Setter Property="Fill" Value="{StaticResource Gold}"/><Setter Property="Stretch" Value="Fill"/>
      <Setter Property="Width" Value="14"/><Setter Property="Height" Value="14"/>
      <Setter Property="Margin" Value="0,0,8,0"/><Setter Property="VerticalAlignment" Value="Center"/>
    </Style>
    <Style x:Key="Section" TargetType="TextBlock" BasedOn="{StaticResource {x:Type TextBlock}}">
      <Setter Property="FontWeight" Value="DemiBold"/><Setter Property="FontSize" Value="16"/>
      <Setter Property="Margin" Value="0,0,12,0"/>
    </Style>
    <Style x:Key="Rule" TargetType="Border">
      <Setter Property="Height" Value="1"/><Setter Property="VerticalAlignment" Value="Center"/>
      <Setter Property="Background">
        <Setter.Value><LinearGradientBrush StartPoint="0,0" EndPoint="1,0">
          <GradientStop Color="#3E7196"/><GradientStop Color="#142E4769" Offset="1"/>
        </LinearGradientBrush></Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="Label">
      <Setter Property="Padding" Value="0,7,0,4"/><Setter Property="Foreground" Value="#D1E4F7"/>
      <Setter Property="FontSize" Value="13"/>
    </Style>
    <Style x:Key="FolderLabel" TargetType="Label" BasedOn="{StaticResource {x:Type Label}}">
      <Setter Property="VerticalAlignment" Value="Center"/><Setter Property="Padding" Value="0"/>
      <Setter Property="Width" Value="110"/>
    </Style>

    <!-- The outer viewer owns scrolling, including the read-only report. -->
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="13"/><Setter Property="Background" Value="{StaticResource Well}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Grid Background="{TemplateBinding Background}">
              <Track x:Name="PART_Track" IsDirectionReversed="True" Orientation="Vertical">
                <Track.Resources>
                  <Style TargetType="RepeatButton">
                    <Setter Property="Focusable" Value="False"/>
                    <Setter Property="Template">
                      <Setter.Value><ControlTemplate TargetType="RepeatButton"><Border Background="Transparent"/></ControlTemplate></Setter.Value>
                    </Setter>
                  </Style>
                </Track.Resources>
                <Track.DecreaseRepeatButton><RepeatButton Command="ScrollBar.PageUpCommand"/></Track.DecreaseRepeatButton>
                <Track.Thumb>
                  <Thumb MinHeight="20">
                    <Thumb.Template>
                      <ControlTemplate TargetType="Thumb">
                        <Border x:Name="Grip" Background="#416380" CornerRadius="4" Margin="3,2"/>
                        <ControlTemplate.Triggers>
                          <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Grip" Property="Background" Value="#74A5C9"/></Trigger>
                          <Trigger Property="IsDragging" Value="True"><Setter TargetName="Grip" Property="Background" Value="{StaticResource Focus}"/></Trigger>
                        </ControlTemplate.Triggers>
                      </ControlTemplate>
                    </Thumb.Template>
                  </Thumb>
                </Track.Thumb>
                <Track.IncreaseRepeatButton><RepeatButton Command="ScrollBar.PageDownCommand"/></Track.IncreaseRepeatButton>
              </Track>
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <!-- Keep the native edit host, caret, IME, selection and secure PasswordBox behavior. -->
    <Style x:Key="Field" TargetType="Control">
      <Setter Property="Background" Value="{StaticResource Well}"/><Setter Property="Foreground" Value="{StaticResource Ink}"/>
      <Setter Property="BorderBrush" Value="#335B79"/><Setter Property="BorderThickness" Value="1"/>
      <Setter Property="MinHeight" Value="34"/><Setter Property="Padding" Value="9,4"/>
      <Setter Property="VerticalContentAlignment" Value="Center"/><Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Control">
            <Border Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
                    BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="4">
              <ScrollViewer x:Name="PART_ContentHost" Focusable="False"/>
            </Border>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
      <Style.Triggers>
        <Trigger Property="IsMouseOver" Value="True"><Setter Property="BorderBrush" Value="#679DC2"/></Trigger>
        <Trigger Property="IsKeyboardFocusWithin" Value="True"><Setter Property="BorderBrush" Value="{StaticResource Focus}"/></Trigger>
        <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.62"/></Trigger>
      </Style.Triggers>
    </Style>
    <Style TargetType="TextBox" BasedOn="{StaticResource Field}">
      <Setter Property="CaretBrush" Value="{StaticResource Ink}"/><Setter Property="SelectionBrush" Value="#2B769A"/>
    </Style>
    <Style TargetType="PasswordBox" BasedOn="{StaticResource Field}">
      <Setter Property="CaretBrush" Value="{StaticResource Ink}"/><Setter Property="SelectionBrush" Value="#2B769A"/>
    </Style>
    <Style TargetType="ComboBoxItem">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/><Setter Property="Background" Value="{StaticResource Panel}"/>
      <Setter Property="Template">
        <Setter.Value><ControlTemplate TargetType="ComboBoxItem">
          <Border Background="{TemplateBinding Background}" Padding="11,7"><ContentPresenter/></Border>
        </ControlTemplate></Setter.Value>
      </Setter>
      <Style.Triggers>
        <Trigger Property="IsSelected" Value="True"><Setter Property="Foreground" Value="{StaticResource Gold}"/></Trigger>
        <Trigger Property="IsHighlighted" Value="True"><Setter Property="Background" Value="#1D4563"/></Trigger>
      </Style.Triggers>
    </Style>
    <Style TargetType="ComboBox" BasedOn="{StaticResource Field}">
      <Setter Property="MaxDropDownHeight" Value="200"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ComboBox">
            <Grid>
              <Border Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1" CornerRadius="4"/>
              <ToggleButton x:Name="Drop" HorizontalAlignment="Right" Width="38" Margin="1" Focusable="False" ClickMode="Press"
                            IsChecked="{Binding IsDropDownOpen, RelativeSource={RelativeSource TemplatedParent}, Mode=TwoWay}">
                <ToggleButton.Template>
                  <ControlTemplate TargetType="ToggleButton">
                    <Border x:Name="Toggle" Background="#112B43" CornerRadius="0,3,3,0">
                      <Path Data="M0,0 L5,5 10,0" Stroke="#C4E4FF" StrokeThickness="1.5" VerticalAlignment="Center" HorizontalAlignment="Center"/>
                    </Border>
                    <ControlTemplate.Triggers>
                      <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Toggle" Property="Background" Value="#20486A"/></Trigger>
                      <Trigger Property="IsChecked" Value="True"><Setter TargetName="Toggle" Property="Background" Value="#22526D"/></Trigger>
                    </ControlTemplate.Triggers>
                  </ControlTemplate>
                </ToggleButton.Template>
              </ToggleButton>
              <TextBlock x:Name="Prompt" Visibility="Collapsed" Text="选择或输入 IPv4" FontWeight="Normal" Foreground="#93ACC4" FontSize="13"
                         VerticalAlignment="Center" Margin="10,0,40,0" IsHitTestVisible="False"/>
              <TextBox x:Name="PART_EditableTextBox" Margin="1,1,39,1" MinHeight="0" BorderThickness="0" Background="Transparent"
                       IsReadOnly="{TemplateBinding IsReadOnly}" Foreground="{TemplateBinding Foreground}" Padding="9,3"/>
              <Popup x:Name="PART_Popup" IsOpen="{TemplateBinding IsDropDownOpen}" Placement="Bottom" Focusable="False" AllowsTransparency="True">
                <Border MinWidth="{Binding ActualWidth,RelativeSource={RelativeSource TemplatedParent}}"
                        MaxHeight="{TemplateBinding MaxDropDownHeight}" Background="{StaticResource Panel}" Padding="2"
                        BorderBrush="#50799C" BorderThickness="1" CornerRadius="4">
                  <ScrollViewer HorizontalScrollBarVisibility="Disabled" VerticalScrollBarVisibility="Auto" CanContentScroll="True">
                    <ItemsPresenter KeyboardNavigation.DirectionalNavigation="Contained"/>
                  </ScrollViewer>
                </Border>
              </Popup>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="HasItems" Value="False">
                <Setter TargetName="Drop" Property="Visibility" Value="Collapsed"/>
                <Setter TargetName="PART_EditableTextBox" Property="Margin" Value="1"/>
                <Setter TargetName="Prompt" Property="Text" Value="输入本机局域网 IPv4"/>
              </Trigger>
              <MultiTrigger>
                <MultiTrigger.Conditions>
                  <Condition Property="Text" Value=""/><Condition Property="IsKeyboardFocusWithin" Value="False"/>
                </MultiTrigger.Conditions>
                <Setter TargetName="Prompt" Property="Visibility" Value="Visible"/>
              </MultiTrigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="RadioButton">
      <Setter Property="Foreground" Value="#C7DDF0"/><Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="MinHeight" Value="38"/><Setter Property="Margin" Value="4,0"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="RadioButton">
            <Border x:Name="Tile" Background="#0A1A2E" BorderBrush="#325876" BorderThickness="1" CornerRadius="5">
              <Grid>
                <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" VerticalAlignment="Center">
                  <Path Data="{TemplateBinding Tag}" Stroke="{TemplateBinding Foreground}" StrokeThickness="1.5"
                        StrokeLineJoin="Round" Width="18" Height="18" VerticalAlignment="Center" Margin="0,0,7,0"/>
                  <ContentPresenter RecognizesAccessKey="True" VerticalAlignment="Center"/>
                </StackPanel>
                <Border x:Name="Chosen" Height="2" Width="30" Background="{StaticResource Gold}" VerticalAlignment="Bottom" Visibility="Collapsed"/>
              </Grid>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Tile" Property="BorderBrush" Value="#679DC2"/><Setter TargetName="Tile" Property="Background" Value="#173955"/>
              </Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Tile" Property="BorderBrush" Value="#D3AC6A"/><Setter TargetName="Tile" Property="Background" Value="#2A3037"/>
                <Setter Property="Foreground" Value="{StaticResource Gold}"/><Setter Property="FontWeight" Value="DemiBold"/>
                <Setter TargetName="Chosen" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Tile" Property="BorderBrush" Value="{StaticResource Focus}"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Tile" Property="Opacity" Value="0.65"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="CheckBox">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/><Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <DockPanel Background="Transparent" MinHeight="26">
              <Border x:Name="Box" Background="{StaticResource Well}" BorderBrush="#6A92B1" BorderThickness="1"
                      CornerRadius="3" Width="17" Height="17" Margin="0,0,7,0">
                <Path x:Name="Tick" Data="M0,4 L3,7 10,0" Stroke="#0B2439" StrokeThickness="2" Visibility="Hidden"
                      VerticalAlignment="Center" HorizontalAlignment="Center"/>
              </Border>
              <ContentPresenter VerticalAlignment="Center"/>
            </DockPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Box" Property="Background" Value="{StaticResource Gold}"/>
                <Setter TargetName="Box" Property="BorderBrush" Value="{StaticResource Gold}"/>
                <Setter TargetName="Tick" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter Property="Foreground" Value="{StaticResource Gold}"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Box" Property="BorderBrush" Value="{StaticResource Focus}"/>
                <Setter Property="Foreground" Value="{StaticResource Focus}"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.62"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="Expander">
      <Setter Property="Foreground" Value="#A7DEFA"/><Setter Property="FontSize" Value="13"/>
      <Setter Property="IsTabStop" Value="False"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Expander">
            <StackPanel>
              <ToggleButton x:Name="HeaderSite" Content="{TemplateBinding Header}" Foreground="{TemplateBinding Foreground}"
                            IsChecked="{Binding IsExpanded, RelativeSource={RelativeSource TemplatedParent}, Mode=TwoWay}"
                            FocusVisualStyle="{x:Null}" TabIndex="{TemplateBinding TabIndex}">
                <ToggleButton.Template>
                  <ControlTemplate TargetType="ToggleButton">
                    <Border x:Name="Outline" Background="Transparent" CornerRadius="3" BorderThickness="1" BorderBrush="Transparent" Padding="1,3">
                      <DockPanel>
                        <Path x:Name="Arrow" Data="M0,0 L4,4 0,8" Stroke="{TemplateBinding Foreground}" StrokeThickness="1.6"
                              VerticalAlignment="Center" Margin="2,0,10,0" RenderTransformOrigin=".5,.5"/>
                        <ContentPresenter VerticalAlignment="Center"/>
                      </DockPanel>
                    </Border>
                    <ControlTemplate.Triggers>
                      <Trigger Property="IsChecked" Value="True">
                        <Setter TargetName="Arrow" Property="RenderTransform"><Setter.Value><RotateTransform Angle="90"/></Setter.Value></Setter>
                      </Trigger>
                      <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Outline" Property="Background" Value="#14334E"/></Trigger>
                      <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Outline" Property="BorderBrush" Value="{StaticResource Focus}"/></Trigger>
                    </ControlTemplate.Triggers>
                  </ControlTemplate>
                </ToggleButton.Template>
              </ToggleButton>
              <ContentPresenter x:Name="ExpandSite" Visibility="Collapsed"/>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsExpanded" Value="True"><Setter TargetName="ExpandSite" Property="Visibility" Value="Visible"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.62"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="Button">
      <Setter Property="Foreground" Value="#D3EBFF"/><Setter Property="MinWidth" Value="96"/>
      <Setter Property="FontSize" Value="13"/><Setter Property="Margin" Value="9,0,0,0"/>
      <Setter Property="MinHeight" Value="34"/><Setter Property="Padding" Value="9,4"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Surface" Background="#12314C" BorderBrush="#3B6786" BorderThickness="1" CornerRadius="4" Padding="{TemplateBinding Padding}">
              <StackPanel HorizontalAlignment="Center" VerticalAlignment="Center" Orientation="Horizontal">
                <Path x:Name="Folder" Data="M1,4 L1,2 6,2 8,4 15,4 15,13 1,13Z M1,6 L15,6"
                      Stroke="{TemplateBinding Foreground}" StrokeThickness="1.3" StrokeLineJoin="Round" VerticalAlignment="Center" Margin="0,0,6,0"/>
                <ContentPresenter VerticalAlignment="Center" RecognizesAccessKey="True"/>
              </StackPanel>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="Tag" Value="Back"><Setter TargetName="Folder" Property="Visibility" Value="Collapsed"/></Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Surface" Property="Background" Value="#1D4563"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Surface" Property="BorderBrush" Value="{StaticResource Focus}"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="Surface" Property="Opacity" Value=".76"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Surface" Property="Opacity" Value=".55"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <ControlTemplate x:Key="Primary" TargetType="Button">
      <Grid>
        <Path x:Name="Halo" Data="M0,20 L11,0 H139 L150,20 L139,40 H11Z" Stretch="Fill" Margin="2"
              Stroke="#FFF0BF" StrokeThickness="1" Fill="{TemplateBinding Background}">
          <Path.Effect><DropShadowEffect Color="#FFB348" ShadowDepth="0" BlurRadius="14" Opacity=".30"/></Path.Effect>
        </Path>
        <Path x:Name="Frame" Data="M0,20 L11,0 H139 L150,20 L139,40 H11Z" Stretch="Fill" Margin="5" Stroke="#C79041" StrokeThickness=".7"/>
        <Path Style="{StaticResource Star}" HorizontalAlignment="Left" Fill="#BE863F" Margin="10,0,0,0" Width="10" Height="11"/>
        <Path Style="{StaticResource Star}" HorizontalAlignment="Right" Fill="#BE863F" Margin="0,0,10,0" Width="10" Height="11"/>
        <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="True"/>
      </Grid>
      <ControlTemplate.Triggers>
        <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Halo" Property="Fill" Value="#FFEABD"/></Trigger>
        <Trigger Property="IsKeyboardFocused" Value="True">
          <Setter TargetName="Frame" Property="Stroke" Value="#16324A"/><Setter TargetName="Frame" Property="StrokeThickness" Value="1.7"/>
        </Trigger>
        <Trigger Property="IsPressed" Value="True"><Setter TargetName="Halo" Property="Fill" Value="#EDB664"/></Trigger>
        <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value=".58"/></Trigger>
      </ControlTemplate.Triggers>
    </ControlTemplate>
  </Window.Resources>
  <DockPanel Background="{StaticResource Well}">
    <Border DockPanel.Dock="Bottom" Background="#091B2F" BorderBrush="{StaticResource Line}" BorderThickness="0,1,0,0" Padding="18,9">
      <StackPanel>
        <TextBlock Name="Status" Foreground="#FFB39F" Visibility="Collapsed" Margin="6,0,6,8"/>
        <DockPanel>
          <Button Name="Next" DockPanel.Dock="Right" Content="预览配置" Width="154" Height="46"
                  Template="{StaticResource Primary}" Foreground="#10243D" FontSize="16" FontWeight="Bold">
            <Button.Background>
              <LinearGradientBrush StartPoint="0,0" EndPoint=".15,1">
                <GradientStop Color="#FFF0C4"/><GradientStop Color="#FFDB93" Offset=".58"/><GradientStop Color="#FFC975" Offset="1"/>
              </LinearGradientBrush>
            </Button.Background>
          </Button>
          <Button Name="Back" MinWidth="86" Tag="Back" DockPanel.Dock="Right" Content="返回修改" Visibility="Collapsed" Height="38"/>
          <Path Stroke="#8FB6D2" StrokeThickness="1.4" StrokeLineJoin="Round" Margin="4,0,9,0" VerticalAlignment="Center"
                Data="M8,1 L15,4 V9 Q15,14 8,17 Q1,14 1,9 V4Z M4.5,8 L7,10.5 11.5,6"/>
          <TextBlock Name="Safety" Text="预览不会创建文件。" FontSize="13" Foreground="{StaticResource Muted}" VerticalAlignment="Center"/>
        </DockPanel>
      </StackPanel>
    </Border>
    <ScrollViewer Name="Scroll" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Focusable="False">
      <StackPanel MaxWidth="900">
        <Border Height="156" Background="#061220" BorderBrush="#315372" BorderThickness="0,0,0,1">
          <Grid ClipToBounds="True">
            <Image Name="Horizon" Stretch="UniformToFill" MaxWidth="566" HorizontalAlignment="Right" VerticalAlignment="Center"
                   RenderOptions.BitmapScalingMode="HighQuality">
              <Image.OpacityMask>
                <LinearGradientBrush StartPoint="0,0" EndPoint="1,0">
                  <GradientStop Color="Transparent"/><GradientStop Color="White" Offset=".34"/>
                </LinearGradientBrush>
              </Image.OpacityMask>
            </Image>
            <Grid>
              <Grid.Background>
                <LinearGradientBrush StartPoint="0,0" EndPoint="1,0">
                  <GradientStop Color="#BB061426"/><GradientStop Color="#EB061426" Offset=".435"/><GradientStop Color="#00061426" Offset=".54"/>
                </LinearGradientBrush>
              </Grid.Background>
              <Grid.ColumnDefinitions><ColumnDefinition Width="52*"/><ColumnDefinition Width="48*"/></Grid.ColumnDefinitions>
              <StackPanel Margin="24,0,0,0" VerticalAlignment="Center">
                <StackPanel Orientation="Horizontal">
                  <Path Style="{StaticResource Star}"/>
                  <TextBlock Text="逐光   /   ZHUGUANG" Foreground="{StaticResource Gold}" FontWeight="DemiBold" FontSize="13"/>
                </StackPanel>
                <TextBlock Name="TitleLine" Text="设置逐光专服" Foreground="#F5FAFF" FontSize="26" FontWeight="Bold" Margin="0,6,0,3"/>
                <TextBlock Name="Subtitle" Text="先设面板，再接游戏和模组。" Foreground="#C7DDF1" FontSize="13"/>
                <StackPanel Orientation="Horizontal" Margin="0,13,0,0">
                  <StackPanel Name="Progress" Orientation="Horizontal">
                    <Border Width="38" Height="3" Background="{StaticResource Gold}" CornerRadius="1"/>
                    <Border Name="CheckStep" Width="38" Height="3" Background="#385674" CornerRadius="1" Margin="4,0"/>
                    <Border Name="DoneStep" Width="38" Height="3" Background="#385674" CornerRadius="1" Margin="0,0,10,0"/>
                  </StackPanel>
                  <TextBlock Name="Step" Text="1 / 3" Foreground="{StaticResource Gold}" FontWeight="DemiBold" FontSize="13"/>
                </StackPanel>
              </StackPanel>
            </Grid>
          </Grid>
        </Border>
        <StackPanel Margin="16,12,16,0">
          <StackPanel Name="Form">
            <Border Name="Network" Style="{StaticResource Group}">
              <StackPanel>
                <DockPanel Margin="0,0,0,9">
                  <Path Style="{StaticResource Star}"/><TextBlock Style="{StaticResource Section}" Text="连接方式"/><Border Style="{StaticResource Rule}"/>
                </DockPanel>
                <UniformGrid Columns="3" Margin="-4,0">
                  <RadioButton Name="Local" GroupName="Mode" IsChecked="True" Content="本机管理">
                    <RadioButton.Tag><PathGeometry Figures="M1,2 H17 V13 H1Z M9,13 V16 M5,16 H13"/></RadioButton.Tag>
                  </RadioButton>
                  <RadioButton Name="Lan" GroupName="Mode" Content="局域网联机">
                    <RadioButton.Tag><PathGeometry Figures="M6,1 H12 V6 H6Z M1,12 H6 V17 H1Z M12,12 H17 V17 H12Z M9,6 V9 M3.5,12 V9 H14.5 V12"/></RadioButton.Tag>
                  </RadioButton>
                  <RadioButton Name="Https" GroupName="Mode" Content="自有 HTTPS">
                    <RadioButton.Tag><PathGeometry Figures="M1,9 A8,8 0 1 0 17,9 A8,8 0 1 0 1,9 M9,1 C4,5 4,13 9,17 C14,13 14,5 9,1 M1,9 H17"/></RadioButton.Tag>
                  </RadioButton>
                </UniformGrid>
                <TextBlock Name="LocalInfo" Style="{StaticResource Hint}" Text="仅在这台电脑上通过 HTTP 管理，无需域名。"/>
                <StackPanel Name="LanOptions" Visibility="Collapsed">
                  <DockPanel>
                    <StackPanel DockPanel.Dock="Right" Width="128" Margin="14,0,0,0">
                      <Label Target="{Binding ElementName=GamePort}" Content="游戏端口"/>
                      <TextBox Name="GamePort" MaxLength="5" Text="8469" FontSize="16" Foreground="#B6EAFF" FontWeight="DemiBold"/>
                    </StackPanel>
                    <StackPanel>
                      <Label Target="{Binding ElementName=IP}" Content="本机局域网 IPv4（可手填）"/>
                      <ComboBox Name="IP" IsEditable="True" FontSize="16" Foreground="#B6EAFF" FontWeight="DemiBold"/>
                    </StackPanel>
                  </DockPanel>
                  <TextBlock Style="{StaticResource Hint}" Text="面板仅限本机。玩家在“加入游戏”填写地址和端口。请核对 Nebula 端口和房间密码。"/>
                </StackPanel>
                <StackPanel Name="HttpsOptions" Visibility="Collapsed">
                  <Label Target="{Binding ElementName=Origin}" Content="HTTPS 域名（可带端口）"/>
                  <TextBox Name="Origin" MaxLength="176"/>
                  <WrapPanel Margin="0,6,0,0">
                    <CheckBox Name="Join" Content="玩家申请与下载 /join" Margin="0,0,24,0"/>
                    <CheckBox Name="Gate" Content="设备验证"/>
                  </WrapPanel>
                  <TextBlock Style="{StaticResource Hint}" Text="需自备证书和反向代理，之后通过 HTTPS 域名登录。设备验证还需安装 Access 和 Entry 插件。"/>
                </StackPanel>
              </StackPanel>
            </Border>
            <Border Style="{StaticResource Group}">
              <StackPanel>
                <DockPanel Margin="0,0,0,9">
                  <Path Style="{StaticResource Star}"/><TextBlock Style="{StaticResource Section}" Text="专服文件"/><Border Style="{StaticResource Rule}"/>
                </DockPanel>
                <DockPanel>
                  <Label Name="HomeLabel" Style="{StaticResource FolderLabel}" Target="{Binding ElementName=Base}" Content="私有目录（新建）"/>
                  <Button DockPanel.Dock="Right" Name="PickBase" Content="选择位置"/>
                  <TextBox Name="Base"/>
                </DockPanel>
                <TextBlock Name="HomeHint" Style="{StaticResource Hint}" Text="存放管理员配置、密钥和备份。上级目录须已存在。"/>
                <StackPanel Name="Details">
                  <Border CornerRadius="4" Background="#302A24" Padding="9,6" Margin="0,8,0,0">
                    <DockPanel>
                      <Path Stroke="{StaticResource Gold}" StrokeThickness="1.4" StrokeLineJoin="Round" Margin="0,0,7,0" VerticalAlignment="Center"
                            Data="M8,1 L15,14 H1Z M8,5 V9 M8,10.5 V12"/>
                      <TextBlock Foreground="#FFE0A5" FontSize="13" Text="请使用独立的游戏副本和专服存档。请勿直接使用个人 Steam 安装目录或单机存档。"/>
                    </DockPanel>
                  </Border>
                  <Expander Name="Hints" Header="查看本机检测到的位置（仅供复制前核对）" Margin="0,5,0,0" Visibility="Collapsed">
                    <TextBlock Name="Locations" Style="{StaticResource Hint}"/>
                  </Expander>
                  <DockPanel Margin="0,9,0,0">
                    <Label Style="{StaticResource FolderLabel}" Target="{Binding ElementName=Game}" Content="游戏目录"/>
                    <Button DockPanel.Dock="Right" Name="PickGame" Content="浏览" AutomationProperties.Name="浏览游戏目录"/>
                    <Grid>
                      <TextBox Name="Game" AutomationProperties.HelpText="请选择包含 DSPGAME.exe 的独立游戏副本"/>
                      <TextBlock Text="含 DSPGAME.exe 的独立副本" IsHitTestVisible="False" VerticalAlignment="Center" Margin="10,0,4,0" FontSize="13" Foreground="#93ACC4">
                        <TextBlock.Style><Style TargetType="TextBlock">
                          <Setter Property="Visibility" Value="Collapsed"/>
                          <Style.Triggers>
                            <MultiDataTrigger>
                              <MultiDataTrigger.Conditions>
                                <Condition Binding="{Binding Text,ElementName=Game}" Value=""/>
                                <Condition Binding="{Binding IsKeyboardFocused,ElementName=Game}" Value="False"/>
                              </MultiDataTrigger.Conditions>
                              <Setter Property="Visibility" Value="Visible"/>
                            </MultiDataTrigger>
                          </Style.Triggers>
                        </Style></TextBlock.Style>
                      </TextBlock>
                    </Grid>
                  </DockPanel>
                  <DockPanel Margin="0,9,0,0">
                    <Label Style="{StaticResource FolderLabel}" Target="{Binding ElementName=Saves}" Content="存档目录"/>
                    <Button DockPanel.Dock="Right" Name="PickSaves" Content="浏览" AutomationProperties.Name="浏览存档目录"/>
                    <TextBox Name="Saves"/>
                  </DockPanel>
                </StackPanel>
              </StackPanel>
            </Border>
            <Border Style="{StaticResource Group}" Visibility="{Binding Visibility,ElementName=Details}">
              <StackPanel>
                <DockPanel>
                  <Path Style="{StaticResource Star}"/><TextBlock Style="{StaticResource Section}" Text="管理面板"/><Border Style="{StaticResource Rule}"/>
                </DockPanel>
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
                <Expander Name="Advanced" Header="多服设置 · 管理端口和游戏任务名" Margin="0,7,0,-3">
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
            </Border>
          </StackPanel>
          <Border Name="Summary" Style="{StaticResource Group}" Visibility="Collapsed" Padding="18">
            <StackPanel>
              <DockPanel>
                <Path Style="{StaticResource Star}"/>
                <TextBlock Name="SummaryTitle" FontWeight="DemiBold" FontSize="19"/>
              </DockPanel>
              <TextBlock Name="Description" Style="{StaticResource Hint}" Margin="0,8,0,12" LineHeight="22"/>
              <DockPanel Name="LanAddress" Margin="0,0,0,12" Visibility="Collapsed">
                <Label Target="{Binding ElementName=PlayerAddress}" Foreground="#B6EAFF" VerticalAlignment="Center"
                       Padding="0,0,15,0" Content="局域网游戏地址"/>
                <TextBox Name="PlayerAddress" IsReadOnly="True" IsReadOnlyCaretVisible="True" FontSize="16" FontWeight="DemiBold"
                         Foreground="#B6EAFF" AutomationProperties.HelpText="游戏内加入游戏使用的地址和端口"/>
              </DockPanel>
              <TextBox Name="Result" Padding="14,12" TextWrapping="Wrap" IsReadOnly="True" IsReadOnlyCaretVisible="True"
                       AutomationProperties.Name="设置与检查结果" AcceptsReturn="True" TextBlock.LineHeight="24"/>
              <TextBlock Name="After" Margin="0,14,0,0" LineHeight="22" Foreground="#B6EAFF"/>
            </StackPanel>
          </Border>
        </StackPanel>
      </StackPanel>
    </ScrollViewer>
  </DockPanel>
</Window>
'@
}

function Set-ZgHorizon($Ui) {
    # Optional bundled artwork. Never resolve a URI, a link or a network drive.
    try {
        $path=[IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot,'..\..\docs\images\starlight.png'))
        if (!(Test-ZgLocalPath $path) -or ![IO.File]::Exists($path)) { return }
        $stream=[IO.File]::OpenRead($path)
        try {
            $image=[Windows.Media.Imaging.BitmapImage]::new()
            $image.BeginInit()
            $image.CacheOption='OnLoad'
            $image.DecodePixelWidth=1800
            $image.StreamSource=$stream
            $image.EndInit()
            $image.Freeze()
            $Ui.Horizon.Source=$image
        } finally { $stream.Dispose() }
    } catch { return } # Retain the dark header if an older or partial package has no usable image.
}

function Set-ZgHeader($Ui,[string]$Step,[string]$Title,[string]$Subtitle) {
    $Ui.Step.Text=$Step
    $Ui.TitleLine.Text=$Title
    $Ui.Subtitle.Text=$Subtitle
    $Ui.Progress.Visibility=if ($Step -eq '只读') {'Collapsed'} else {'Visible'}
    $Ui.CheckStep.Background=if ($Step -in '2 / 3','3 / 3') {'#FFDB93'} else {'#385674'}
    $Ui.DoneStep.Background=if ($Step -eq '3 / 3') {'#FFDB93'} else {'#385674'}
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
        'Game','PickGame','Saves','PickSaves','Site','Admin','Password','Again','Advanced','Port','Task','PlayerAddress','Result','Back','Next')
    for ($i=0; $i -lt $order.Length; $i++) {
        [Windows.Input.KeyboardNavigation]::SetTabIndex($ui[$order[$i]],$i)
    }
    Set-ZgHorizon $ui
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
    $Ui.HomeHint.Foreground='#AAC1D9'
    if ($state -eq 'Existing') {
        Set-ZgHeader $Ui '只读' '检查已有专服' '只读检查，不会启动服务。'
        $Ui.HomeLabel.Content='私有目录（只读）'
        $Ui.Details.Visibility='Collapsed'
        $Ui.Network.Visibility='Collapsed'
        $Ui.Password.Clear()
        $Ui.Again.Clear()
        $Ui.HomeHint.Text='发现现有配置。请只检查自己的可信配置。不会改写或启动已有服务。新建另一服请改用其他目录。'
        $Ui.Next.Content='仅诊断'
        $Ui.Safety.Text='不会接管已有实例。'
    } else {
        Set-ZgHeader $Ui '1 / 3' '设置逐光专服' '先设面板，再接游戏和模组。'
        $Ui.HomeLabel.Content='私有目录（新建）'
        $Ui.Details.Visibility='Visible'
        $Ui.Network.Visibility='Visible'
        $Ui.Next.Content='预览配置'
        $Ui.Safety.Text='预览不会创建文件。'
        $Ui.HomeHint.Text='存放管理员配置、密钥和备份。上级目录须已存在。'
        if ($state -eq 'Conflict') {
            $Ui.HomeHint.Text='此位置已存在，未发现可检查的配置。请在路径末尾加一个全新的文件夹名。'
            $Ui.HomeHint.Foreground='#FFB39F'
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

function Set-ZgPlayerAddress($Ui) {
    $lan=!$Ui.Plan.Existing -and $Ui.Plan.Mode -eq 'Lan'
    $Ui.PlayerAddress.Text=if ($lan) { $Ui.Plan.Address } else { '' }
    $Ui.LanAddress.Visibility=if ($lan) { 'Visible' } else { 'Collapsed' }
}

function Set-ZgReview($Ui) {
    $p = $Ui.Plan
    $Ui.Page='Review'
    Set-ZgHeader $Ui '2 / 3' '核对设置' '预览通过，尚未创建文件。'
    $Ui.Form.Visibility='Collapsed'
    $Ui.Summary.Visibility='Visible'
    Set-ZgPlayerAddress $Ui
    $Ui.SummaryTitle.Text=$p.Name
    $Ui.Description.Text='确认后将在新私有目录创建配置、数据目录、日志和备份目录。自动备份与自动重启默认关闭。'
    if ($Ui.HintsData.Games -contains $p.Game -or $Ui.HintsData.Saves -eq $p.Saves) {
        $Ui.Description.Text='你选择了检测到的游戏或存档位置。请确认这是独立专服副本和专服账户的存档。个人游戏请返回修改。'
        $Ui.Description.Foreground='#FFB39F'
    } else { $Ui.Description.Foreground='#AAC1D9' }
    $lines = @("新私有目录  $($p.Base)","游戏副本  $($p.Game)","存档目录  $($p.Saves)",'',
        "管理员  $($p.Admin)","管理入口  $($p.Login)","本机管理端口  $($p.Port)","预留任务名  $($p.Task)")
    if ($p.Mode -eq 'Https') {
        $lines += '',"游戏域名  $($p.Address)"
        if ($p.Join) { $lines += "玩家入口  $($p.Origin)/join" } else { $lines += '玩家申请与下载关闭' }
        if ($p.Gate) { $lines += '创建独立验证密钥。还需配套安装 Access 和 Entry。' }
        else { $lines += '未启用设备验证。启动器邀请不能限制游戏连接。' }
        $Ui.After.Text='请先部署 HTTPS 反向代理和证书，使用对应域名登录。向导不会配置代理、开放端口或发布启动器。'
    } elseif ($p.Mode -eq 'Lan') {
        $Ui.After.Text='玩家在游戏内“加入游戏”填写上述游戏地址。请另行确认 Nebula 端口和房间密码。管理面板仅限本机，不向玩家提供管理员密码。'
    } else {
        $lines += '',"默认游戏地址  $($p.Address)"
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
    Set-ZgPlayerAddress $Ui
    $Ui.Back.Visibility='Visible'
    $Ui.Back.Content='其他目录'
    $Ui.Next.Content='完成'
    $Ui.Description.Foreground='#AAC1D9'
    $Ui.Description.Text='仅检查本机配置与文件。未验证实际联机、计划任务或存档内容。'
    $Ui.Safety.Text='未启动游戏。'
    $lines=@()
    if ($p.Existing) {
        Set-ZgHeader $Ui '只读' '现有配置检查' '未改动配置或启动控制台。'
        $Ui.After.Text='如需启动，请从程序目录双击 Start.cmd 并选择所需配置。'
    } else {
        Set-ZgHeader $Ui '3 / 3' '已创建管理配置' '开服前请完成游戏接入。'
        $lines += "管理入口  $($p.Login)"
        if ($p.Mode -eq 'Lan') { $lines += '玩家在“加入游戏”填写上方地址，房间密码请另行确认。' }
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
    $Ui.Status.Foreground=if ($Busy) {'#91E5FF'} else {'#FFB39F'}
    $Ui.Status.Text=$Message
    $Ui.Status.Visibility=if ($Message) {'Visible'} else {'Collapsed'}
}

function Reset-ZgForm($Ui) {
    $Ui.Plan=$null
    $Ui.PlayerAddress.Clear()
    $Ui.LanAddress.Visibility='Collapsed'
    $Ui.Page='Form'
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
            $Ui.Subtitle.Text='监听成功后，请访问管理入口。'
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
    $ui.PlayerAddress.Add_GotKeyboardFocus({ $ui.PlayerAddress.SelectAll() })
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
