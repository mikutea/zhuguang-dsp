# 构建与验收

在本机固定磁盘使用全新目录。项目源码和验证流程不需要真实服主地址、游戏密钥、存档或玩家资料。`npm run check` 包含类型检查、后端测试和网页构建。以下命令在 Windows PowerShell 中运行。

```powershell
npm ci --ignore-scripts --no-fund --no-audit
npm run check
node scripts/check-portal-lifecycle.mjs dist/web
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

## 房主的验收

在独立测试世界验证首次进入、退出、备份、成组恢复、重启、重新加入。至少准备两套独立房间，检查不能互用对方的配置和更新身份。用实际游戏验证模组兼容性和存档安全。静态检查、模拟 Steam 和本地集成测试不能替代真实跨设备联机。
