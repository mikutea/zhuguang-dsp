# 给维护者的 Windows 便携发行步骤

日常建服请直接看 [快速入门](quick-start.md)。本页适用于从已经审核过的同一次公开源码构建 Release。所有输入和输出放在本机全新目录。严禁使用任何正在运行的站点、真实配置或玩家档案作为构建输入。

每次正式发布都使用同一组版本号。更新 `package.json`、锁文件、`shared/contracts.ts`、两个启动器的项目文件和 README 顶部的版本与下载链接。服主 ZIP 和 LAN ZIP 使用同一版本，Git 标签加 `v` 前缀。便携打包时会核对 LAN 可执行文件内的产品版本和文件版本。复核每张插图只使用演示数据，核对离线包中的图片和文档链接。设置手册与启动器应能在没有维护者站点的环境下使用。

1. 按 [验收说明](validation.md) 执行完整检查和 `npm run release`。使用 Node.js 24.24.0 官方 Windows x64 ZIP，核对 [官方 SHA-256](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) 与 Windows 数字签名。重新选版本时先复核，再更新打包脚本中的可执行文件和许可摘要。
2. 在独立目录用 [Bridge 编译流程](self-host-game.md) 得到 `DysonControlBridge.dll` 和 `bridge-manifest.json`。使用可核准的原版游戏和指定的 BepInEx、Nebula 及 API 引用。只带自己构建的插件与摘要清单，不带任何游戏程序集。
3. 按 [局域网版构建](lan-player.md) 构建客户端，确保授权说明和 .NET 通知齐全。准备好已审核依赖缓存的机器可以全程离线。
4. 根据实际位置调整下方路径。运行 Windows x64 Python 3.11 或以上版本。

```powershell
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
python -I -B scripts/package-portable.py --offline `
  --runtime 'D:\Build\node-v24.24.0-win-x64' `
  --npm 'C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js' `
  --panel ".\_artifacts\dyson-control-$version-windows.zip" `
  --bridge 'D:\Build\Bridge' --lan 'D:\Build\Lan' --out 'D:\Build\Release'
```

便携包用锁文件在隔离目录安装生产依赖，禁用生命周期脚本，检查文件类型、版本和清单。运行时、宿主脚本和 Bridge 只存在于便携包，受管面板升级请用 `npm run release` 的 ZIP。打包器绝不会递归复制服务数据目录。

发布前复读两个 ZIP，核对来源、文件名、摘要、许可证和实际内容。解压到临时固定盘，用自带 Node 运行隔离演示并测试桌面入口，确认无本服默认连接、没有游戏、模组包、凭据、配置、日志和个人数据。上传公开的源码、两份 ZIP 及 SHA256SUMS。局域网的 `world.zglan` 和自有站点启动器应由各房主私下管理。
