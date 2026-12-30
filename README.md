<h1 align="center"><img src="docs/images/cover.webp" width="100%" alt="逐光 · Zhuguang DSP"></h1>

<p align="center">
  <strong>《戴森球计划》Nebula 联机工具</strong><br>
  前瞻版 1.6.4-beta.2 · 下方下载为正式版 1.6.3 · Windows x64
</p>

<p align="center">
  <a href="https://github.com/mikutea/zhuguang-dsp/releases/download/v1.6.3/Zhuguang-Host-1.6.3-win-x64.zip"><img src="docs/images/link-host.webp" width="200" alt="下载服主版 ZIP"></a>
  <a href="https://github.com/mikutea/zhuguang-dsp/releases/download/v1.6.3/Zhuguang-LAN-1.6.3-win-x64.zip"><img src="docs/images/link-player.webp" width="200" alt="下载局域网玩家版 ZIP"></a>
  <a href="#交给-ai-部署"><img src="docs/images/link-ai.webp" width="200" alt="交给 AI 部署"></a>
</p>

<p align="center">
  <a href="https://github.com/mikutea/zhuguang-dsp/releases/download/v1.6.3/Zhuguang-Host-1.6.3-win-x64.zip">服主版</a> ·
  <a href="https://github.com/mikutea/zhuguang-dsp/releases/download/v1.6.3/Zhuguang-LAN-1.6.3-win-x64.zip">玩家版</a> ·
  <a href="https://github.com/mikutea/zhuguang-dsp/releases/download/v1.6.3/SHA256SUMS.txt">校验值</a> ·
  <a href="docs/self-host.md">六步开服</a> ·
  <a href="docs/updates.md">版本升级</a> ·
  <a href="docs/lan-player.md">玩家入门</a> ·
  <a href="docs/ai-deploy.md">AI 手册</a>
</p>

**先体验控制台**　校验并解压服主版，双击 `Demo.cmd` 即可进入演示世界。不会接入你的游戏。

![逐光网页控制台演示环境，可查看在线人数、逻辑帧率、资源趋势和最近活动](docs/images/console.webp)

| 你拿到了什么 | 从这里开始 |
| --- | --- |
| 一台准备开服的 Windows 电脑 | 解压 **Host 服主版**，双击 `Setup.cmd`。选「本机管理」或「局域网联机」，无需另装 Node.js |
| 房主发来的 `world.zglan` | 用 **LAN 玩家版** 的 `Zhuguang-LAN.exe`。向房主单独核对房间包的完整 SHA-256 |
| 站点发来的个人邀请 | 向该房主领取 **站点专用启动器**。先核对左上角的站点，再输入邀请 |

> **下载须知**　请从 [1.6.3 正式版发布页](https://github.com/mikutea/zhuguang-dsp/releases/tag/v1.6.3) 核对来源和 `SHA256SUMS.txt`。启动器没有商业 Windows 代码签名，请勿关闭系统防护。请自备游戏、Steam 账号和 Nebula 等模组。不需要注册逐光账号。

## 已经在用逐光？

**从 1.6.2 升级一次**　等空服和备份结束，只退出旧面板。在新目录解压 1.6.3 服主版，双击 `Start.cmd` 并选择原来的私有配置。无需重新建服。保留旧程序、游戏任务和完整存档。局域网玩家需先换一次新版，使用站点邀请的玩家可从原启动器升级。

| 从 1.6.3 开始 | 在哪里更新 | 默认联网行为 |
| --- | --- | --- |
| 服主控制台 | 「服务器 → 系统更新」可选手动、仅提醒或空服自动更新，可锁定和回退 | 手动检查时访问 GitHub |
| 局域网启动器 | 玩家可勾选「启动时自动更新」或导入离线包 | 默认关闭自动检查 |
| 站点启动器 | 服主验签并绑定自己的站点，玩家从房主处接收更新 | 玩家只访问所加入的站点 |

[离线导入、回退和首次升级](docs/updates.md) · [自有站点免编译发行](docs/self-host-launcher.md)。通用 Site 模板仅供服主使用。请勿直接把模板发给玩家。

## 交给 AI 部署

完整解压服主包，让能操作这台电脑的 AI 打开解压目录，复制下面这段话。只想本机管理或使用自有 HTTPS 站点时，替换第一行的模式即可。

```text
请在本机部署逐光，选无域名局域网。
先读 AGENTS.md 和部署手册
docs/ai-deploy.md，做只读检查。
发现旧服或存档，先保护原件并报告。
只用我的服务器，不连开发者站点。
请完成已授权的准备与验证。
写入游戏、注册任务、停服或开放网络
之前，先说清影响和回退办法。
密码由我输入，请勿读取或转发密钥。
最后说明启动、邀请、更新和撤销，
并列出还没实测的项目。
```

AI 从 [AGENTS.md](AGENTS.md) 和 [部署手册](docs/ai-deploy.md) 开始。在解压目录或已构建的源码根目录，用 Windows PowerShell 5.1 x64 运行默认检查。

```powershell
.\scripts\windows\ai-deploy.ps1
```

默认只报告本机检查项和状态，不安装、不开服、不访问开发者服务。看到 `pending` 时先按手册补齐缺项，看到 `blocked` 时先核对已有目录和冲突。

## 局域网联机

**房主用自己的电脑管理，朋友用玩家版导入房间包。** 网页面板只监听本机，朋友连接的是 Nebula 游戏端口。每个世界都有自己的配置、档案和密钥。

<p align="center">
  <a href="docs/images/setup.webp"><img src="docs/images/setup.webp" width="301" alt="房主建服向导，选择局域网联机并填写本机 IPv4 和游戏端口"></a>
  <a href="docs/images/lan.webp"><img src="docs/images/lan.webp" width="475" alt="玩家局域网启动器，选择房间包、核验摘要、按需导入个人档案"></a>
</p>

<p align="center"><sub>房主设置向导与玩家启动器 · 图中为演示数据，点击可放大</sub></p>

**已有世界请先备份。** 同一次保存的 `.dsv`、`.server` 和已有的 `.moddsv` 要整组保留。用副本演练，避免同时运行两套面板管理同一个世界。

1. **建服。** 运行 `Setup.cmd`，选「局域网联机」，填写这台电脑的内网 IPv4、实际游戏端口和独立目录。先预览，确认后创建。管理密码留在本机。
2. **准备模组。** `Starter.cmd` 校验 [8 个基础包](docs/self-host-mods.md)。可导入本地原包，或确认从 Thunderstore 补下载。用 `Start.cmd` 打开面板，停服后在「模组」里预览安装。
3. **接入游戏。** 准备好 Nebula 多人世界，保存退出并另存整组备份。按 [六步开服](docs/self-host.md) 用 `Host.cmd` 预览接入，核对游戏路径与计划任务后再执行。
4. **邀请朋友。** 在「客户端」[导出房间包](docs/lan-owner.md#发给玩家) `world.zglan`，私发给朋友。通过另一个可信渠道发送完整 SHA-256。玩家确认来源和校验值后，复制地址，点「同步并启动」，在 Nebula 中手动加入。

房间包不含房间密码。首次启动缺少模组引导时，由玩家确认安装，可按记录撤销。个人档案可选导入，原文件保留。更改地址或模组后，房主需重新导出房间包。

[房主指南](docs/lan-owner.md) · [玩家指南](docs/lan-player.md) · [专服接入与 Bridge 版本](docs/self-host-game.md) · [首次设置](docs/quick-start.md)

## 用自己的站点邀请玩家

有自己的 HTTPS 站点时，房主可提供申请页、审核邀请，并用自己的密钥发布专用启动器。下图是启动器界面，`play.example.org` 和同步状态均为演示数据。

![自有站点启动器示意，展示站点名称、模组同步结果、入服检查和开始游戏入口](docs/images/launcher.webp)

- **申请与审核**　申请人可以选填和撤回 [联系方式](docs/contact.md)。房主在控制台审核，管理员绑定验证器后可启用两步验证。
- **同步和更新**　[站点专用启动器](docs/self-host-launcher.md) 使用房主自己的分发地址和签名身份，支持模组同步和启动器自更新。它与 LAN 版分开保存档案。
- **限制入服**　只有域名无法证明玩家身份。个人邀请控制启动器分发，要限制谁能直接连游戏，还需配置 [个人入服验证](docs/entry.md) 并实测未授权设备会被拒绝。
- **内外网同服**　两边的玩家都填房主域名。默认走加密连接，启用个人验证后也可为可信局域网[配置游戏直连](docs/self-host.md#让内网和外网玩家进入同一世界)。站点启动器新档案默认手动开始游戏。这些是本分支的源码改动，已发布的 1.6.3 下载包保持原样。

想来维护者的联机服玩？从本仓库的 **About → Website** 自愿申请即可。自建服与该站点独立。请勿在 Issue 中公开联系方式、连接地址、邀请码或私有配置。

## 日常管理

| 任务 | 如何操作 |
| --- | --- |
| 查看服务器状态 | 在「总览」看人数、UPS、磁盘余量与趋势，在「活动记录」追踪排队任务和异常 |
| 保护存档 | 先做 [备份与恢复演练](docs/vault.md)，再设置轮换。新服的定时备份和自动重启默认关闭 |
| 更新模组 | [跟随作者更新](docs/mod-follow.md) 时先审核依赖和本服改动。局域网默认关闭定时联网检查 |
| 换机器或升级 | 保留旧程序、私有配置和完整世界，在新目录验证副本。参阅 [运维](docs/operations.md) 和 [安装与回退](docs/windows.md) |

## 从源码运行

使用 Windows x64 和 Node.js 24.14 或更高的兼容版本。在新的源码目录运行以下命令。

```powershell
npm ci --ignore-scripts `
  --no-audit --no-fund
npm run check
npm run demo
```

打开 `http://127.0.0.1:13026/`，用 `Ctrl+C` 停止面板。已有 `0.1.x` 只读工具的用户请保留旧环境，新版不会自动接管原实例。Steam、游戏及第三方模组有各自的联网要求。

[构建和验收](docs/validation.md) · [便携版打包](docs/portable.md) · [安全报告](SECURITY.md) · [参与贡献](CONTRIBUTING.md)

---

逐光是社区工具，与游戏官方无隶属关系。项目源码使用 [GPL-3.0-only](LICENSE)。游戏和第三方模组的权利归各自作者所有。另见 [地球图层](docs/earth-credits.md) 与 [启动引导](docs/doorstop-credits.md)。
