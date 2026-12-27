# 管理模组和客户端

第一次开服可先按[从空仓库准备联机模组](self-host-mods.md)离线核对双端 ZIP、补齐依赖并生成新的 `lockFile`。

更新前请阅读[跟随作者更新并保留本服改动](mod-follow.md)，核对新旧原包、改动范围和回退条件。

## 好友入服体检

房主打开「客户端 → 入服体检」，可直接检查本机档案，或点击「下载离线体检工具」，把生成的单个 HTML 文件发给受邀好友。好友用浏览器打开即可，不需要控制台账号或网络。游戏或模组变化后，请重新打开体检并下载新版。

离线文件只携带当次已确认的客户端和双端启用包名、版本、已知游戏版本、生成时间及演示标记。存在未核实的客户端清单问题时会暂停比对和下载。工具不包含邀请信息，不会上传或执行所选文件。

1. 在游戏主菜单查看版本，填入「本机游戏版本」。仅使用原生 Nebula 连接时，可取消「使用逐光直连」。
2. 在 r2modman 的 Settings → Locations 打开当前档案，选择包含 `mods.yml` 的档案根目录。工具仅读取根目录的一个 `mods.yml`、`mods.yaml` 或 `export.r2x`，同时检查 `BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll` 的位置、数量和非空状态。浏览器可能把目录选择称作“上传”，这些文件只在本机处理。
3. 也可单选或粘贴清单。标准 `.r2z` 可直接选择，工具仅读取包目录及根目录的 `export.r2x`，不会展开配置、解压到磁盘或执行插件。档案包通过不代表已安装。若格式不兼容，请在本机解压后选取 `export.r2x`。支持常见的 r2modman YAML 列表、JSON 的 `mods` 数组或顶层数组，以及每行一个已启用包的文本，如 `xiaoye97-BepInEx-5.4.17`。仅提供清单时，直连插件显示“未核实”。
4. 按报告补齐缺失项、启用必要模组、核对版本冲突。多余项先与房主确认。游戏版本未知、启用状态不明或未核实直连插件时，体检不会把这些项目判为一致。

直接选择的 `.r2z` 上限为 16 MiB、512 个目录项，仅支持无注释、无加密的普通 ZIP 中存储或 Deflate 压缩的清单。格式处理参照 [ZIP 文件格式](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT) 和 [Compression Streams](https://compression.spec.whatwg.org/)。

清单须为 UTF-8，最多 1 MiB、512 项。目录最多 1 万个文件。YAML 仅支持上述清单结构。体检不验证 DLL 内容或实际加载情况，不测试网络和房间口令。最终仍需在游戏中实际加入并重连。

## 接入现有实例

从 BepInEx/plugins 和游戏根目录下 .dyson-addons/inactive 读取模组。目录名须是 Thunderstore 的 Owner-Name，目录中的 manifest.json 要与插件名一致，并含有实际 DLL。BepInEx 的安装版本依次查找 BepInEx/.dyson-control-packages.json、dsp-mod-lock.json。运行中上报的程序集版本独立显示。

旧安装器会将完整插件包复制进对应目录。原有的 dyson-control/DysonControlBridge.dll 属于服务器管理桥接组件，保留原位，禁止普通模组操作和客户端分发。该目录只允许对应 DLL 和同名 PDB、XML。发现其他内容时按未知目录保护，管理员须先核实。单独放在插件根目录的同名 DLL 也会被排除。

缺少 manifest.json 时，把对应的可信安装清单和原始 ZIP 放回下述本地仓库。程序会检查 ZIP 的散列、包身份和依赖，再逐项核对安装目录中已有文件的 SHA-256。仅允许缺少说明文档、图标和调试符号。丢失 BepInEx 版本记录时，核对运行库核心目录和 winhttp.dll。只有一个版本匹配时才按该版本管理，接口通过 verifiedFrom 为 archive 标明依据。不会回写、补造或覆盖旧清单。原包必须持续可用，重新读取、重启和恢复副本时仍要独立验证。

清单损坏、文件被修改、多个版本内容相同、缺少必要文件或混入未知文件时，保留无法核实的项目，不将版本锁或文件夹名当作安装证据。未知项目不能停用、移除或替换，启用中的未知项目会暂停客户端分发。接入后请分别确认各模组的适用端。

lockFile 指向管理员核实的项目模组清单。安装清单和管理员锁版分别保存。锁住当前版本后，直接安装、依赖更新、移除与回退都不得破坏版本锁。只有显式解锁才允许切换。BepInEx、Nebula 与 Nebula API 是基础组件，不能停用或移除。BepInEx 使用单独的文件级更新流程。

## 在主机准备受信包

停止控制台后，用管理员本机终端进入部署目录，运行 `node dist/server/addons/stage.js --help`。源码工作树可用 `node --import tsx server/addons/stage.ts` 代替编译入口。该命令只向仓库添加缺失的文件，不安装或执行 DLL，不接收账号、网址、网页上传或远程共享路径，也不修改游戏、版本锁和生效清单。

使用已创建且限制写权限的独立本机仓库，须与面板的 `packagesDir` 一致，不能位于游戏目录内。所有路径均使用绝对路径。下面用 PowerShell 演示参数形式，按主机实际路径调整。

```powershell
$repo = 'D:\DysonControl\packages'
$lock = 'D:\DysonControl\config\mod-lock.json'
$cli = 'dist/server/addons/stage.js'
node $cli fetch --repo $repo --lock $lock --id nebula-NebulaMultiplayerMod --version 0.9.27
```

`fetch` 与 `import` 只接受仓库 `catalog.json` 或显式传入的 `--lock` 中已有的精确版本。未传 `--lock` 时只检查仓库清单。两个来源对同一版本的摘要或依赖不一致会终止。命令按 [Thunderstore 官方下载路径](https://wiki.thunderstore.io/moderation/community-moderators) 组装 HTTPS 请求，仅允许一次跳转到受限的 Thunderstore CDN 同名包路径。不会采用清单中的其他网址，也不会下载依赖。网络超时、下载不完整或上游临时失败时可重跑原命令。若官方源更换跳转规则，请独立核实后使用本地导入。

已在本机另行取得 ZIP 时，用以下命令代替下载。源文件要位于仓库外，文件名可与最终入库名不同。

```powershell
node $cli import --repo $repo --lock $lock --id nebula-NebulaMultiplayerMod --version 0.9.27 --file 'D:\Incoming\nebula.zip'
```

### 新包先审核再导入

1. 从独立可信的发布记录或管理员已核验的清单确认作者命名空间、包名、版本、原始 ZIP 的 SHA-256 和全部直接依赖。仅用同一个 ZIP 计算摘要不能证明来源。[Thunderstore 标准清单](https://wiki.thunderstore.io/mods/creating-a-package) 不要求提供作者名，作者归属要靠外部证据与精确摘要绑定。包中若声明了作者、命名空间或完整名称，命令还会拒绝与预期不符的声明。
2. 将以下示例中的包名、版本、摘要与依赖换成已核实的值。依赖用逗号分隔并完整写出版本，没有依赖时必须指定 `--deps none`。

```powershell
$digest = '<独立核实的64位十六进制摘要>'
node $cli review --repo $repo --lock $lock --file 'D:\Incoming\Example.zip' --id Owner-Example --version 1.2.3 --sha256 $digest --deps 'xiaoye97-BepInEx-5.4.17'
```

3. `review` 仅生成 `Owner-Example-1.2.3.pending.json`。核对依赖、授权、联机兼容性与安装端，再将其中的 `package` 对象作为一条记录添加到 `catalog.json` 的 `packages` 数组，保留原有记录。待审文件本身不能作为仓库清单使用。批准后用同一个原始 ZIP 执行导入。

```powershell
node $cli import --repo $repo --lock $lock --file 'D:\Incoming\Example.zip' --id Owner-Example --version 1.2.3
```

命令检查 ZIP 文件头、SHA-256、清单、依赖、归档成员与安装目标。运行库还要通过 Windows 架构及 Doorstop 检查。ZIP 上限 80 MiB，解压总量上限 128 MiB。已存在的包和待审记录均不会被覆盖。失败后先核实错误及已有文件来源，不能用新摘要放宽校验。入库后启动控制台，按下方流程完成依赖检查和安装。

发布时优先用同卷硬链接一次完成，文件系统不支持时用独占复制。请保持控制台关闭直到命令退出。断电或强制终止后，先检查同名文件和残留的 `.stage-*` 目录，保留并移出未核实的文件，再重试。

## 新增和变更

1. 通过 Thunderstore 搜索发现包。查询只下载 [DSP 社区索引](https://thunderstore.io/c/dyson-sphere-program/api/v1/package/)，关键词留在本机。目录结果缓存十分钟。上游暂时不可达时仍可管理本地包。
2. 由有权限维护主机的管理员按上文审核新包、补充同目录 catalog.json 并准备 ZIP。面板不执行搜索结果，不会从上传的 ZIP 自行建立信任。只有受信任的管理员可写入这个目录。
3. 每条记录提供 id、name、version、file、sha256、dependencies。外层为带 packages 数组的 JSON。示意结构如下，需把占位符换成实际校验值。

    {
      "community": "dyson-sphere-program",
      "packages": [{
        "id": "Owner-Example",
        "name": "Example",
        "version": "1.2.3",
        "file": "Owner-Example-1.2.3.zip",
        "sha256": "<64 位十六进制 SHA-256>",
        "dependencies": ["xiaoye97-BepInEx-5.4.17"]
      }]
    }

4. 更新前检查 ZIP 校验值、清单、DLL、安装目标和依赖。按最低声明版本判断依赖满足情况，再用锁版和全部待安装包校验结果。允许满足最低版本的循环依赖。依赖选择优先保留已满足要求的安装，其次选择清单中满足约束的最低版本。此检查不证明联机兼容。含运行库、桥接、补丁目录或自带配置文件的包需单独审查，不会直接安装。
5. 对安装、停用、移除、修改配置和回退，控制器先校验，再按维护流程保存并停服。操作会在同卷预写并核验数据后替换。停用的插件移出加载路径，移除操作保留可回退副本。恢复前检查当前文件及原副本，避免覆盖外部编辑。出现中断后不要手动启动，先从变更记录恢复未完成的操作。

变更记录在 dataDir/addons，原文件在游戏目录的 .dyson-addons/history。两个目录需一起保留、限制访问并纳入私有备份。回退只允许最近未被后续修改覆盖的操作，面板显示最近 80 条。配置备份可能包含服务器私密值，不能分享。配置编辑仅开放能够验证格式的数字、布尔值、枚举值。程序隐藏敏感字段、注释与自由文本，提交时核对上次读取的版本标识。重启面板后需重新打开编辑器。

## 更新 BepInEx

使用相同的本地清单和安装入口选择 [xiaoye97-BepInEx 5](https://thunderstore.io/c/dyson-sphere-program/p/xiaoye97/BepInEx/)。清单依赖为空，ZIP 顶层须有 manifest.json，BepInExPack 下须有 winhttp.dll、doorstop_config.ini、BepInEx/core/BepInEx.dll 和 BepInEx/core/BepInEx.Preloader.dll。当前版本不提供重复安装。运行库的切换须单独完成，普通插件安装不能顺带更换引导器。

程序检查本机引导路径、运行库主版本、依赖、版本锁和原记录。实际安装还会检查 DLL 的 Windows 文件头及相应架构。允许的核心文件名有限，额外的注入组件、补丁、插件、自定义加载路径、其他引导器或缺失的预加载器均会阻止自动操作。请使用可信发行包和独立核实的校验值。文件格式检查无法证明二进制内容可信。

更新只修改允许的核心文件、引导 DLL、可选的引导器版本文件和运行库安装记录。原有 Doorstop 配置在核实有效后保留，新的默认配置仅用于初装。BepInEx/config、plugins、patchers、monomod 与未知本地文件保持原样。仅上次受管清单中记录且散列仍吻合的旧核心文件允许随版本移出。替换前再次确认游戏已停止，替换后复核引导和文件。启动条件复核失败时会尝试恢复原件，保留无法确认的外部改动并阻止启动。

在变更记录中回退后可恢复原记录及对应文件。初装回退若已经存在依赖运行库的插件会被拒绝。完全回退到尚未安装 BepInEx 的状态时，重新安装后才可启动多人服。应用到真实游戏后还要观察实际加载版本、预加载器和 Bridge 心跳。

## 分发给受邀玩家

Windows 玩家推荐使用[逐光启动器](launcher.md)，通过房主发放的独立邀请同步联机组件。下列 ZIP 和档案仍用于手工导入，只匹配包版本，不能代替同版本兼容修订或保留汉化。

BepInEx、Nebula 和 Nebula API 固定两端使用。其余插件依据作者说明按具体版本确认适用端。此设置只影响分发，服务器是否加载取决于实际启用状态。客户端依赖缺失、版本未知、未确认适用端或有待恢复的操作时，暂停两项下载。

打开「客户端」或直接下载时，面板都会读取当前已启用且适用于客户端的模组，按包名及版本生成档案，并展示可供本地比对的大小与 SHA-256。更新、回退或更改适用端后无需手工生成。生成在内存中完成，不创建备份、任务或额外的历史副本。旧版手动导出的副本不再决定下载内容。已经发出的文件不会自行更新，请重新下载并通知玩家导入新版。变更时若已有下载进行中，请刷新页面并重新核验。

- 生成的 .r2z 只有 export.r2x，列出精确模组和版本。玩家用 [r2modman](https://github.com/ebkr/r2modmanPlus/wiki/Profiles) 导入新配置，联网下载所列模组。另需自己的游戏和匹配版本。导入后核对多人菜单，再实际入服并验证重连。
- 逐光直连 ZIP 另由管理员在私有配置中指定 directZip 和可信 directSha256。只接受 Dyson-Zhuguang.r2z、BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll 和可选的 ZhuguangDirect.cs、先读我.txt。内层允许 export.r2x 和受限的 config/nebula.cfg。每次先核对整个原始 ZIP 的 SHA-256 和允许的成员。模组清单一致时使用原包，否则只重建内层档案并同步逐光说明中的数量和版本表，保留核准的连接配置、插件及源码，再核对成品。原始 ZIP 及其信任配置不变。成品摘要可能与模板不同，请以页面展示为准。模板含非空凭据、额外文件、异常清单或散列不符时，仅暂停直连包。升级直连插件仍需管理员审查并配置新模板。信任依据是管理员对整个归档的预先审查和校验值，程序无法凭文件名证明二进制内容可靠。不要将直连包发布到公共位置。
- 演示中的十个模组仅为非执行的文件夹具。Demo-OrbitNotes 有两个本地测试版本，可用于演练升级、回退和中断恢复。它没有公开来源，生成档案前须停用或设为仅服务器。

自动测试覆盖隔离文件、归档、循环依赖、故障恢复及模拟上游返回。真实 r2modman 导入、Windows 游戏加载和外部客户端实际入服需单独验收。
