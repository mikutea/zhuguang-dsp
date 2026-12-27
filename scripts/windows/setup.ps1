#requires -Version 5.1
[CmdletBinding()]
param([string]$NodeExe, [switch]$NoGui)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\setup-core.ps1"
. "$PSScriptRoot\setup-ui.ps1"
$root = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot,'..\..'))
if ($NoGui) {
    # Check only the selected installation. No desktop, drive or network discovery.
    $null = New-ZgRuntime $root $NodeExe
    return
}
try {
    Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Windows.Forms
    if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') { throw '请双击程序目录中的 Setup.cmd 启动向导。' }
    $runtime = New-ZgRuntime $root $NodeExe
    Show-ZgWizard $runtime
} catch {
    $message = '请检查完整解压的安装包、Node.js 和 Windows PowerShell 5.1 桌面组件。'
    if ($_.Exception -is [Management.Automation.RuntimeException] -and $_.Exception.Message -match '^[\u4e00-\u9fa5]') {
        $message = $_.Exception.Message
    }
    if ('System.Windows.MessageBox' -as [type]) { $null = [System.Windows.MessageBox]::Show($message,'逐光 · 配置向导','OK','Warning') }
    else { [Console]::Error.WriteLine($message) }
    exit 1
}
