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

发布前复读 Host 和 LAN 包，核对来源、文件名、摘要、许可证和实际内容。解压到临时固定盘，用自带 Node 运行隔离演示并测试桌面入口。房间包和带有站点绑定的玩家程序始终由房主私下分发。

## 签发稳定版

1. 从同一份公开源码构建无站点绑定的 Site 模板。准备经过独立复核的 BepInEx 原始包。此命令不读取服主配置和站点密钥。

```powershell
node --import tsx scripts/build-launcher.mjs generic --version $version `
  --bepinex 'D:\Build\BepInEx.zip' --out 'D:\Build\Template' --offline
```

2. 从最新发布记录接续构建，随版本提交自动更新的 `launcher/build-sequence.json`。正式版也要继承上一个 Beta 的构建号记录。签名机和验证机均使用这次提交。只把模板 ZIP 放进上述便携打包器的 Release 目录。逐一核对 Host、LAN、Site 三个 ZIP 的内容、版本、隐私、许可和 SHA-256。检查控制台、LAN 程序和 `shared/update-key.json` 绑定相同的发行公钥。模板不含 `site.json`。
3. 用独立的发布身份签发。示例需要 Windows PowerShell 的后继版本 PowerShell 7.2+ 和当前用户的不可导出 Windows CNG P-256 签名密钥。脚本只接受与源码公钥一致的密钥，三个摘要填入独立复核的结果。自行建服无需持有此密钥。维护自己分支的发行渠道时，请独立管理密钥、仓库下载地址与客户端信任配置。

```powershell
.\scripts\sign-release.ps1 -Artifacts 'D:\Build\Release' -KeyName $releaseKeyName `
  -HostSha256 $reviewedHost -LanSha256 $reviewedLan -SiteSha256 $reviewedSite
node --import tsx scripts/verify-distribution.mjs 'D:\Build\Release'
```

4. 只发布三份原始 ZIP、`zhuguang-stable.json` 和 `SHA256SUMS.txt`。Git 标签、版本与附件必须一致，先上传完整草稿再发布为最新稳定版。匿名重新下载这五个文件，复跑验签。发布后不替换同版本附件。
5. 更新器验证原始载荷的 ECDSA P-256 / SHA-256 签名。签名为 64 字节 IEEE P1363 格式，载荷和签名使用无填充 Base64URL。更新验签与 Windows Authenticode 分开。保持发布身份可持续使用，换钥前先用旧身份发布兼容过渡版本。丢失旧签名能力时，通过手动核验的完整新包迁移。

[房主与玩家的更新操作](updates.md)
