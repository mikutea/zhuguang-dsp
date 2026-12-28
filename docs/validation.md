# 构建与验收

在本机固定磁盘使用全新目录。项目源码和验证流程不需要真实服主地址、游戏密钥、存档或玩家资料。`npm run check` 包含类型检查、后端测试和网页构建。以下命令在 Windows PowerShell 中运行。

```powershell
npm ci --ignore-scripts --no-fund --no-audit
npm run check
node scripts/check-portal-lifecycle.mjs dist/web
node --import tsx scripts/check-system-updates.mjs
node --import tsx --test launcher/checks/site-stage.test.mjs
node --import tsx --test launcher/checks/dashboard.test.ts
node --import tsx --test launcher/catalog/prepare.test.mjs
powershell.exe -NoProfile -STA -File .\scripts\selfhost\tests\setup-wizard.ps1
node --import tsx scripts/selfhost/tests/verify.ts
node --import tsx scripts/host-interop/verify.ts .\integrations\bridge
```

首装验证使用合成的 Windows 游戏目录、模拟游戏和模拟任务。Bridge 还需 .NET SDK 与 .NET Framework 4.7.2 开发包。网页在 `npm run demo` 中使用演示数据。演示模式管理入口为 `/`，`/join` 仅供查看玩家页面，不能创建真实邀请。独立实例默认不开玩家页。

## 构建目标

- `npm run release` 生成受管面板 ZIP 和校验值。用 `.\scripts\verify-release.ps1` 在新目录验收。这个 ZIP 对应 [受管安装](windows.md)，不含便携运行时。
- [游戏 Bridge](self-host-game.md) 由服务端源码和房主自己的 .NET 程序集引用构建。不要把游戏程序集放进仓库或发布物。`Host.cmd` 从程序目录下 `bridge` 读取插件和构建清单。
- 通用 LAN 版用 .NET 10 SDK、Python 3 和已审核的原包构建，见 [玩家指南](lan-player.md)。对外分发前可用 `--runtime-patch 10.0.15` 指定已验证的 .NET 10 补丁版本，请核对包内许可文件所列版本。可通过 `--world` 与 `--sha256` 验收本机导出的样本，样本不能对外发布。
- 独立站点启动器按 [构建指南](self-host-launcher.md) 使用站点自己的密钥和 HTTPS 来源。源码目录另有 [.NET 离线回归](../launcher/offline/README.md)。
- 便携工具的重打包步骤见 [便携发行](portable.md)。只有发布时才把公开且经过复核的运行时和预编译 Bridge 打包，开发阶段不读取服务实例。

## 1.6.3 的更新边界

更新验收用临时签名密钥、隔离的控制台进程和合成游戏状态。覆盖离线包、玩家中途上线、进程交接、重开、回退、失败锁定、自有站点签名以及配置和成组文件不变。更新测试中的高版本仅存在于测试目录。最终签名后按[便携发行步骤](portable.md)再次验证实际附件。Windows 客户端的升级检查与真实游戏联机验收分开记录。

## 1.6.2 正式发布前的 Steam 实测

逐光局域网启动器 → Steam → 原游戏 → Nebula → 房主世界。玩家在 Windows 上校验房间包、同步档案、点击「同步并启动」。核对了 Steam 父进程、游戏安装路径和实际加载的档案。首次经过大厅落地，返回主菜单后重连，第二次回到同一世界。房主记录到两次加入和两次离开，双方日志都显示世界加载完成。

实测使用上一轮公开包（服主 1.0.0-rc.30、局域网玩家 1.0.0）。两台电脑使用独立账号和测试世界，玩家端已有合规的引导文件。联机前后分组备份并恢复演练，文件全部匹配。还原临时存档目录设置，原存档和蓝图校验通过。没有观察到单独停留的 Steam 确认框。详见[实机验证](lan-player.md#两台电脑的实机验证)。

## 1.0.0-rc.30 的验证范围

- 在两台 Windows 电脑上验证首次接入、加入后退出与重连、备份、恢复演练和引导撤销。版本、隔离范围和限制见[实机记录](lan-player.md#两台电脑的实机验证)。
- 使用同版专服生成的 `options.xml` 在空白专服目录预览并复制。核对源文件和目标摘要，第一次启动后确认世界载入、端口监听和 Bridge 心跳。
- 收到游戏签名确认的退出回执后，如恰好读不到进程，控制台只再检查一次。覆盖连续读取失败、游戏被其他实例替换、任务归属不明、取消和路径异常。未确认退出时不重发命令。
- 使用独立站点 Direct 的服主可运行 `powershell.exe -NoProfile -File .\game\tests\AdvisorChecks.ps1`，用模拟会话验证指导的记录范围和完成条件。

## 房主的验收

在独立测试世界验证首次进入、退出、备份、成组恢复、重启、重新加入。至少准备两套独立房间，检查不能互用对方的配置和更新身份。用实际游戏验证模组兼容性和存档安全。静态检查、模拟 Steam 和本地集成测试不能替代真实跨设备联机。
