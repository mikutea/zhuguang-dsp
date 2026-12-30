# 为自己的 Nebula 专服安装 Bridge

本文适用于首次接入的 Windows 专服。使用仓库源码，不需要原服主的存档、账户、密钥或旧版安装包。已运行受管任务的服主先做[宿主检查](host.md)，保留原任务与原绑定。不要对同一世界再运行首装脚本。

## 准备专服

1. 在专用 Windows 交互账户下准备有权使用的游戏、Steam 和服务器模组。使用独立的游戏副本，不与日常单机共享。请保留同版游戏的完整资源，包括根目录下的 `Locale` 文件夹。只复制可执行文件和 `DSPGAME_Data` 可能导致入服后界面报错。先按自己的整合包验证 BepInEx 5 和 Nebula 可在该副本加载。游戏根包含 `DSPGAME.exe`、`winhttp.dll`、`doorstop_config.ini`、`DSPGAME_Data\Managed` 和 `BepInEx`。Doorstop 应实际启用并指向这份 `BepInEx\core\BepInEx.Preloader.dll`。插件在 `BepInEx\plugins\nebula-NebulaMultiplayerMod` 和 `nebula-NebulaMultiplayerModApi` 两个目录中。服务器、客户端模组版本和适用端另见[模组说明](addons.md)。
2. 单独准备世界。新房主先在选定的模组组合下建立一次 Nebula 多人世界，正常保存退出，核实同一批 `_lastexit_.dsv`、`_lastexit_.server` 及存在时的 `_lastexit_.moddsv`。迁入其他名称的世界时，先在隔离副本载入目标世界并正常保存退出，再核对完整的 `_lastexit_` 组。先离线备份全组，保留原件，只把核实过的整组副本放入新专服存档目录。不要补空文件、拼接不同批次或只复制 `.dsv`。脚本不会创建世界、改名、移动或覆盖存档。
3. 新安装使用本机固定 NTFS 盘的绝对路径，不使用链接、共享盘或环境变量。源码、专服、存档和私有目录互相独立。为游戏加载器、任务和队列文件预留空间，私有目录最多 177 字符，游戏根最多 183 字符，存档目录最多 195 字符。游戏根避免 `;`、`$` 和 `,` 等 MSBuild 特殊字符。不要将私有目录向其他用户、Web 静态站点、网盘或 Git 开放。
4. 在源码目录准备 Node.js 24.14 或更高的兼容版本和面板依赖，安装 .NET SDK 8 或更高版本以及 .NET Framework 4.7.2 Developer Pack。使用 64 位 Windows PowerShell 5.1。所有示例路径均为虚构值，替换为自己的路径。运行前检查脚本来源和内容，关闭所有 DSP 实例并暂停旧自动任务。

## 初始化控制台

已运行过 `setup` 的服主直接进入构建步骤。首次配置时在源码根目录运行以下预览。`--home` 指向尚不存在的私有目录，`--game` 和 `--saves` 指向上一步准备好的专服和真实存档目录。下例配置自建 HTTPS 站点和玩家入口，只做本机管理时省略 `--origin` 和 `--join` 两组参数。

```powershell
$options = @('--home','C:\DysonPrivate','--game','D:\Universe\Game','--saves','D:\Universe\Save',
             '--name','示例星系','--address','play.example.com','--origin','https://play.example.com','--join','/join')
node --import tsx server/cli.ts setup @options
```

核对预览后在同一交互终端执行 `node --import tsx server/cli.ts setup @options --apply`，妥善保管只显示一次的管理员密码。初始化会创建配置、日志目录及空 Bridge 目录。Bridge 密钥和配置同级的 `Host` 目录交给下面的首装脚本。若需要游戏层个人验证，先阅读[启动器和可选验证组件说明](self-host-launcher.md)，在初始化预览和执行两步都加入 `--device-gate`，并在开放联机前安装对应组件。验证组件的 `-DataDir` 必须与私有配置中的 `dataDir` 一致。仅有启动器邀请无法限制游戏连接。

## 便携版快速接入

已使用 `Setup.cmd` 创建配置的房主无需重新初始化。便携版在 `bridge` 目录提供 Bridge 和构建清单，无需另装编译工具。整组存档已备份、Steam 已登录、BepInEx 和 Nebula 安装核对完成且游戏已退出时，双击 `Host.cmd`。通常选 1 预览接入。首次接入且有同版专服副本生成的 `options.xml` 时，可选 3，按提示指定[已验证的专服设置](self-host.md)。请勿使用日常单机设置。向导检查文件和摘要，确认后才复制到全新专服目录。核对目录、任务和列出的写入，确认后输入 `INSTALL`。默认目标为 60 UPS。仅注册当前账户的按需任务，不会自动开服。

预览会核对 DLL 摘要和九个本地编译引用。版本或摘要不匹配时不会安装，请改用下方源码构建步骤。请先通过可靠来源核对整个便携包摘要，配套的清单不单独证明发布者身份。撤销时先停服、备份，再选 2 看计划。确认无误后输入 `ROLLBACK`。更详细的边界见下文。

## 构建和预览

在源码根目录运行。配置先通过 `validate`，此时可以还没有 Bridge 密钥。输出目录必须尚不存在。

```powershell
$config = 'C:\DysonPrivate\control.config.json'
$game = 'D:\Universe\Game'
$build = 'C:\DysonBuild\Bridge-01'
node --import tsx server/cli.ts validate $config
if ($LASTEXITCODE) { throw 'Check configuration first.' }
& .\scripts\build-bridge.ps1 -GameRoot $game -OutputDirectory $build
```

构建脚本用本机 SDK 运行协议测试，读取九个本地程序集作为编译引用，仅导出 `DysonControlBridge.dll` 和 `bridge-manifest.json`。面板和插件独立编号，此版 Bridge 为 `0.1.8`。清单列出文件长度、版本和 SHA-256。它不能证明下载来的 DLL 可信。请用自己从审核源码构建的结果，确认 DLL 摘要和清单及构建输出相符。更新游戏、BepInEx 或 Nebula 后应在隔离副本重新构建并验收。

管理后台的「玩家 → 在线玩家」每 5 秒更新连接延迟。Bridge 通过现有 WebSocket 连接测量 Ping 到 Pong 的往返时间，包含代理链路上实际应答点之前的耗时。它不能衡量游戏帧率或工厂同步耗时。旧版 Bridge、连接刚建立、没有应答或样本已满 15 秒时显示「—」。离开在线列表或隐藏页面就停止轮询。升级插件后需要游戏服下次启动才能采样。

```powershell
$dll = Join-Path $build 'DysonControlBridge.dll'
$manifest = Get-Content -LiteralPath (Join-Path $build 'bridge-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $dll).Hash
if ($hash -ine $manifest.dll.sha256) { throw 'Bridge checksum mismatch.' }
$install = @{ ConfigPath=$config; BridgeDll=$dll; BridgeSha256=$hash; TargetUps=60 }
& .\scripts\selfhost\configure-game.ps1 @install
```

预览显示 `preview-install` 才能继续。它不写文件、不改权限、不注册任务。请对照自己的路径、计划任务名、世界备份和摘要审查。目标 UPS 支持 10 到 240 的整数。若已有同名任务、专用插件目录、Bridge 配置、`Configs\path.txt` 或 `Host`，首装会停止。保留现有文件，优先使用干净的专服副本。不要为通过检查而清空旧目录。

## 确认安装

使用将运行面板和游戏的同一 Windows 账户，交互登录 Steam。确认有权写入新目录和创建自己的按需任务之后，才运行带 `-Apply` 的命令。

```powershell
& .\scripts\selfhost\configure-game.ps1 @install -Apply
node --import tsx server/host/check.ts --config $config
```

`-Apply` 仅安装，不启动任务或 Steam，不改变已有目录权限、联网方式与防火墙。操作包括以下几项。

- 配置同级 `Host` 下保存任务脚本、固定 `_lastexit_` 的 `game-startup\settings.json`、安装计划和分阶段审计。新建私有宿主目录及新密钥只授权当前用户、SYSTEM 和本机管理员。密钥缺失才用安全随机数生成，不打印、不轮换。面板若另以 Local Service 运行，需独立确认权限和任务调用能力。
- 将 `Configs\path.txt` 指向私有的 `Host\documents`，只在其 `Dyson Sphere Program\Save` 建立指向真实存档目录的 NTFS 目录联接。游戏的其他文档与原个人文档分开。不要递归清理或跟随该联接做备份。已有个人蓝图和偏好不会迁移。
- 添加 `BepInEx\plugins\dyson-control\DysonControlBridge.dll` 和 `BepInEx\config\org.zhuguang.dsp.bridge.cfg`。它们只属于服务端。不要把 DLL、Bridge 队列、配置或密钥加入玩家包。
- 在任务计划程序根目录新建当前用户的交互式、有限权限按需任务，无启动触发器，重复调用会忽略。启动时核对路径、Steam 会话、存档组和恢复标记，固定传入 `-batchmode -nographics -nebula-server -ups 60 -logFile <日志> -load _lastexit_`，实际 UPS 取启动设置。任务等待游戏正常退出，不强制结束进程。

停服时宿主检查应返回 `checked=true`、`state=stopped` 和 `heartbeat=pending`。面板和任务账户必须保持可用的 Steam 会话。每次启动会再检查本机 Doorstop 启用状态、预加载器目标和 Nebula 核心文件。只在本机维护窗口内从面板启动，复查 `heartbeat=ready`、世界、实际版本、玩家能力和日志，完成一次保存、整组备份、正常退出和重新载入。

使用局域网时，直接按[局域网开服说明](lan-owner.md)导出房间包，实际试连。使用自有 HTTPS 时，接下来按[联机模组仓库](self-host-mods.md)和[玩家启动器](self-host-launcher.md)准备客户端、直连组件与自己的 HTTPS/WSS 入口。运行 `node --import tsx server/cli.ts doctor $config` 核对静态条件，再由外部客户端验证入服和重连。只有这些步骤成功后才考虑开启自动重启。

## 回退和中断

如果控制台恢复存档时中断，即使三份存档文件都存在，也请先让控制台完成恢复并核对结果。首装、回退和手动执行启动任务都会检查私有配置中 `dataDir` 下的 `vault/vault-restore.json`。标记仍在、路径无法核实或启动任务与原配置不匹配时，脚本会停止。保留标记和备份，不要删除标记、改指空目录或绕过任务强行开服。

先确认无人在线，正常停服，保留世界备份和私有配置。若安装被中断，先读 `Host\plan.json` 和 `audit-*.json`，不要重复安装。使用同一配置和账户先预览，再决定是否应用。

```powershell
& .\scripts\selfhost\configure-game.ps1 -ConfigPath $config -Rollback
# 仅在核对 preview-rollback 后执行
& .\scripts\selfhost\configure-game.ps1 -ConfigPath $config -Rollback -Apply
```

回退核实本次安装的身份、任务、文件内容和目录联接。任务若仍存在，必须处于就绪状态且定义匹配。DLL 和路径文件必须符合安装摘要。若 BepInEx 仅增添注释、空行或重排三个原始配置项，预览显示 `formattedConfig=true`。任何新增配置项、重复字段或值的变化都会阻止回退，需在停服状态对照安装记录人工核实。

确认后脚本撤销该任务，将本次添加的三个文件在各自原目录改名为 `retired-<安装编号前12位>.<类别>.bak`，保留原始字节，再解除已核对的存档联接。存档、密钥、队列、私有文档、脚本和审计均保留。重新首装应选用全新的专服副本和私有目录。

## 维护者验证

```powershell
node --import tsx scripts/host-interop/verify.ts .\integrations\bridge
node --import tsx scripts/selfhost/tests/verify.ts
```

第一项校验三份协议源码摘要，并运行 C# 与面板的签名互通测试。第二项在 `_work` 下创建独立夹具，用合成程序集编译插件，验证安装、目录联接、启动参数、宿主检查和回退。需要本机能创建 NTFS 目录联接。任务、Steam、权限写入和游戏进程均使用替身。测试不包含第三方游戏文件，无法替代真实环境的加载、读写、身份和外部连接验收。

Bridge 源码和宿主脚本沿用 [GPL-3.0-only](../LICENSE)。公开版使用独立的插件标识，首装和回退读取自己的配置。
