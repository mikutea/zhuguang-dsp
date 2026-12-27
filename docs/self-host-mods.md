# 从空仓库准备联机模组

第一次开服，先准备房主和玩家都需要的原始 ZIP。新建向导可直接使用下方的 8 包预设。想改版本或组合，请从第 1 步开始手动复核。已有仓库要增补单个版本时，请用 [stage 的单包流程](addons.md#在主机准备受信包)。

## 新服快速准备

在 Windows 上完成新建向导后，双击 `Starter.cmd` 进入「准备基础模组」。先查看预览中的文件名、缺项和锁清单摘要。预览只读本机，不联网、不写文件。使用向导创建的私有目录，让 `Data`、`Packages` 和待生成的 `mod-lock.json` 同级。此时请保持控制台和游戏关闭。

预设固定使用 BepInEx 5.4.17、Nebula 0.9.27、Nebula API 2.1.0，以及 DSPModSave、IlLine、BulletTime、ErrorAnalyzer、NebulaCompatibilityAssist。按预览选择一种方式。

- **仅使用本机包**。将 8 个获准使用的原始 ZIP 按预览中的文件名放进 `Packages`，不要解压或重新打包。确认后离线核验，缺项会列出文件名。
- **从作者处下载缺项**。确认后才会从 Thunderstore 下载预设中缺少的固定版本。每个包通过 SHA-256 和包内容检查后才保留。中断后可再次预览并补齐，无需重下已通过的包。

全部核验通过才会新建 `mod-lock.json`。遇到摘要不符、其他文件、链接或已有锁清单时会停止，不会覆盖原件。请在仓库外核对来源和版本，勿改写摘要绕过校验。准备过程不会安装、加载 DLL 或改动游戏、存档和配置。

生成成功后，向导配置已指向这份清单，无需再执行第 1 至 3 步。按第 4 步在停服状态安装 BepInEx，再安装 Nebula 和依赖。确认 8 项均为双端，核对第三方许可和游戏版本，然后按[局域网开服说明](lan-owner.md)或第 5 步准备玩家接入。

如需在已构建的控制台目录中使用 PowerShell，将示例改成向导生成的配置绝对路径。先预览，再从下方两条执行命令中任选一条。

```powershell
$config = 'D:\Universe\control.config.json'
node dist/server/cli.js starter --config $config
```

已备齐本机原包时，离线生成。

```powershell
node dist/server/cli.js starter --config $config --apply
```

如果愿意从 Thunderstore 补齐缺项，选择以下命令。

```powershell
node dist/server/cli.js starter --config $config --apply --download
```

## 手动复核自选组合

以下 `bootstrap` 命令全程离线。先检查整批文件，再由房主核实来源、确认锁文件摘要。

## 1. 备齐双端原包

在本地固定磁盘创建两个独立目录，例如 `D:\Universe\Packages` 和 `D:\Universe\Config`。只允许受信任的管理员写入。请把游戏、存档、控制台数据、备份和这两个目录分开。准备新仓库期间不要启动指向它的控制台。

把获准使用的原始 ZIP 放进 `Packages`，保持原始字节，按 `作者-包名-主版.次版.修订版.zip` 命名。每个包只选一个版本，大小写须一致。不要放入桥接组件、直连包、服务器专属模组、存档或已有的 `catalog.json` 和 `approved-authors.json`。

| 核心包标识 | 用途与检查要点 |
| --- | --- |
| `xiaoye97-BepInEx` | BepInEx 5 运行库。需要完整的 BepInExPack、Windows x64 引导器、核心和预加载器 |
| `nebula-NebulaMultiplayerMod` | 联机主体。检查 NebulaModel、NebulaWorld、NebulaNetwork、NebulaPatcher 和 websocket-sharp 程序集 |
| `nebula-NebulaMultiplayerModApi` | 联机 API。检查 NebulaAPI.dll 和声明的运行库要求 |

**三个核心包还可能依赖其他包。** 按每个包的 `manifest.json` 逐层补齐直接依赖。比如一份联机模组要求兼容辅助包，辅助包又要求联机模组达到某一最低版本，这种循环可以成立。只要所选版本分别满足每条最低版本要求，就无需删去依赖或并存多个版本。

## 2. 先只读检查

在编译后的项目根目录打开 PowerShell。使用源码时，可将下文的 `node $cli` 换成 `node --import tsx server/addons/bootstrap.ts`。

```powershell
$repo = 'D:\Universe\Packages'
$review = 'D:\Universe\Config\review.json'
$lock = 'D:\Universe\Config\mod-lock.json'
$cli = 'dist/server/addons/bootstrap.js'
node $cli check --repo $repo
```

不带其他选项时只读检查。按报告补齐缺失依赖，解决重复版本、架构、文件结构或 DLL 重名等问题，再运行同一命令。脚本沿用仓库的 ZIP 限制和客户端文件规则。单包最多 80 MiB，解压后最多 128 MiB。整套最多 500 包。

结构检查通过后，单独生成待审文件。

```powershell
node $cli check --repo $repo --template $review
```

模板里的 `status` 为 `unverified`，`candidates` 只列包名、版本、依赖和空白的 `sha256`。模板不能用于安装。命令不会覆盖已有文件，更换一批 ZIP 时请改用新文件名。

## 3. 逐包核实并确认

从独立可信的发行记录或管理员已审查的原包清单核对发布者、版本、完整直接依赖、适用端、分发许可和每个原始 ZIP 的 SHA-256。标准清单可能没有作者字段，文件名和本机算出的摘要都不能证明作者身份。没有独立依据时请保留待审状态。

确认每个包都适合双端安装后，填写对应的 64 位十六进制 `sha256`，将顶层 `status` 改为 `reviewed`，保留 `scope` 为 `both`。依赖中的版本是该包声明的最低要求，不要改成仓库里恰好选中的更高版本。以 UTF-8 保存，再执行复核。

```powershell
node $cli check --repo $repo --review $review
```

核对终端中每个原包的身份、摘要、依赖和提示。找到「复核通过，拟生成锁文件」这一行。确认无误后，将下方占位符替换为这份锁文件的摘要。

```powershell
$confirmed = '<拟生成锁文件的 64 位 SHA-256>'
node $cli lock --repo $repo --review $review --out $lock --confirm $confirmed
Get-FileHash -LiteralPath $lock -Algorithm SHA256
```

`lock` 重新核对原包与待审文件，摘要一致才独占新建锁文件。已有文件会保留。若检查期间更换过包，先核实变化，使用新的审核记录和锁文件名重新执行。锁文件不激活模组，也不会把它们标记为面板中已锁定的安装版本。

生成的 `mod-lock.json` 采用控制台和启动器共用的仓库格式。下面只展示一条记录的结构，摘要为占位符，完整文件需要所有核心包及对应依赖。

```json
{
  "community": "dyson-sphere-program",
  "packages": [
    {
      "id": "nebula-NebulaMultiplayerModApi",
      "namespace": "nebula",
      "name": "NebulaMultiplayerModApi",
      "version": "2.1.0",
      "file": "nebula-NebulaMultiplayerModApi-2.1.0.zip",
      "sha256": "<独立核实的原包 SHA-256>",
      "dependencies": ["xiaoye97-BepInEx-5.4.17"]
    }
  ]
}
```

## 4. 接入控制台

在私有控制台配置中把 `packagesDir` 指向上述 `Packages`，把 `lockFile` 指向 `mod-lock.json`，保留其他设置。只交给服务账号读取所需的文件。待审记录和私有配置留在本机，切勿当作玩家发行包。

1. 按主机部署说明完成停服检查和备份。先在控制台单独安装 BepInEx，再选择 Nebula，逐项核对控制台列出的依赖和确认提示。其余仅在清单中出现、没有被自动选中的包需分别检查。按实际安装的运行库和游戏版本准备桥接组件。
2. 在面板核对每个版本的适用端。三个基础组件固定双端，其余模组仍须人工确认。面板依据实际启用状态生成客户端档案。请将 `mod-lock.json`、游戏目录的安装记录和启动器发布目录里的补丁规则 `catalog.json` 分开保存，三者用途不同。

## 5. 首次制作直连 ZIP

使用直连下载或构建配套启动器时，先准备房主已审查的 `ZhuguangDirect.dll` 和构建记录中确认的插件摘要。不要使用服务器桥接 DLL 或设备验证插件代替。将直连插件放在独立的本机构建目录，另建一个输出目录。两者都应位于游戏和模组仓库外。保留上文的 `$repo` 和 `$lock`，在 PowerShell 运行以下命令。

```powershell
$dll = 'D:\Universe\Build\ZhuguangDirect.dll'
$dllDigest = '<独立核实的直连 DLL 的 64 位 SHA-256>'
$direct = 'D:\Universe\Client\Direct-v1.zip'
node dist/server/addons/direct.js --repo $repo --lock $lock --dll $dll --sha256 $dllDigest --out $direct
Get-FileHash -LiteralPath $direct -Algorithm SHA256
```

源码入口为 `node --import tsx server/addons/direct.ts`。命令会复核锁文件、整套原始 ZIP、直连 DLL 摘要及托管程序集文件头，独占创建新 ZIP，再通过控制台的直连下载逻辑复验。未通过或中断时，保留现场供核对，切勿启用未复验的文件。文件已存在时，请另选新名称。

成品只含 `Dyson-Zhuguang.r2z` 和 `BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll`。内部档案仅含 `export.r2x` 的模组名与版本，未内嵌模组原包。出包无需 `nebula.cfg`，工具不会从玩家档案读取房间或登录配置。手动导入时还需按房主提供的信息核对连接地址。

确认命令成功，并核对 `Get-FileHash` 与命令最后输出的**整包摘要**一致。在私有控制台配置中同时设置 `directZip` 和 `directSha256`。前者填写 `$direct` 对应的绝对路径，后者填写整包摘要。`$dllDigest` 只用于核验输入插件。保留其余配置，工具不会写入控制台设置。

## 6. 用独立客户端验收

如需编译启动器，另行核对当前构建脚本允许的[引导组件](doorstop-credits.md)、直连包和附加补丁。控制台可接受其他经过审核的 5.x 运行库，启动器的构建脚本还有单独的原包摘要要求。预检会对引导包或需额外审核的预加载器给出提示。

建立隔离测试世界，确认房主和玩家游戏版本一致、插件实际加载、桥接心跳正常、客户端档案匹配。用独立客户端完成同步、加入、保存、退出及重连，再决定是否对外开放。静态校验无法证明 DLL 来源可信、模组实际互兼容或玩家网络可达。

在接入前放弃这次准备，只需保留原配置并停用本次新清单。已经通过控制台安装的模组须按[变更记录与回退流程](addons.md#新增和变更)恢复，仅换回锁文件不会还原已安装的内容。
