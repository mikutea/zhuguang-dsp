# 为自己的 Nebula 房间分发逐光启动器

**已有 HTTPS 站点从 1.6.3 起可以直接在控制台更新玩家程序。** 新站点也可以用[首次免编译暂存](#首次免编译暂存)生成首份玩家包。玩家只向房主的站点获取邀请、更新和模组。站点地址、签名私钥和玩家资料都由房主保管，不需要连接开发者的游戏服或使用开发者的域名。

[![自有站点专用启动器，左上角核对站点，右下角检查模组并启动](images/launcher.webp)](images/launcher.webp)

图中为演示站点。只在局域网联机时，请直接使用[局域网玩家版](lan-player.md)，可以跳过本页的域名和签名设置。

## 已有站点如何升级

1. 先核对本站 HTTPS 地址、当前发行版本和签名身份，妥善保留完整的旧 `launcher-release` 目录及私钥备份。正常升级不换公钥，不改模组目录和邀请库。
2. 打开「服务器 → 系统更新」，在「玩家站点」查看当前版本。联网升级点「检查更新」。离线升级可在另一台电脑从同一份 GitHub 正式发行下载 `zhuguang-stable.json` 和原始 `Zhuguang-Site-1.6.3-win-x64.zip`，在控制台点「导入离线包」，选择清单及同版 ZIP，点「导入并校验」。新版本使用对应版本号的原始包，不要先解压或修改。
3. 核对目标版本后，点「发布站点」并确认。发布后到「客户端」核对版本、大小和 SHA-256。先用测试玩家验证更新与同步，再向新玩家开放下载。无人在线时自动发布需另行在「系统更新」里启用并保存策略。
4. 新玩家从房主的下载页或私下获取本站 ZIP，完整解压，核对左上角的域名和端口后再粘贴个人邀请。已绑定的 1.6.2 玩家可继续使用原入口。关闭了自动更新的玩家在设置里手动检查一次。见[玩家说明](launcher.md)。

### 三个文件分别做什么

| 文件 | 用途 |
| --- | --- |
| `Zhuguang-Site-…-win-x64.zip` | 供房主导入的通用 Windows x64 程序、模板标记、说明和许可。没有预设游戏站点或站点签名身份。直接运行会提示向房主索取本站包。 |
| `launcher.zip` | 首次发行的本站包。自动发布后保留此文件，实际下载由本机签名的 `active-program.json` 指向新的 `program-…zip`。请通过面板下载当前版本。 |
| `site.json` | 本站 ZIP 内的公开绑定，仅包含格式版本、程序版本、规范 HTTPS 来源和分发公钥。首次解压时与 `Zhuguang.exe` 放在一起。 |

自动或手动发布完成后，站点更新只切换程序。原始模组清单、邀请和签名身份沿用。若后续要手动更换整个发行目录，先核对面板显示的实际版本，完整备份目录，确保新版本严格高于面板版本。

请通过可信渠道向玩家提供**本站 ZIP** 的摘要。首次使用时，玩家还需核对房主站点，邀请中的站点和公钥必须都匹配才能发出请求。站点的更新声明由原有私钥签名，覆盖整个本站 ZIP 的摘要。玩家程序不向 GitHub 获取更新，不会在缺少绑定时回退到其他站点。

旧版入口升级只解出新的 EXE。新版先用原 Windows 账号保存的邀请或已确认的公钥指纹识别站点，再核对缓存路径、本站签名声明、ZIP、归档内的绑定和实际 EXE。失败时保留可用版本。在原程序目录里换成另一站点的绑定文件会被拒绝。换服时请完整解压到新目录。

下面介绍首次接入所需的站点材料和保留的手工构建方式。只更新现有站点可以跳过。使用设备验证的站点还需参阅[个人入服验证](entry.md)。

## 首次接入和自行构建的准备工作

- 先按[项目说明](../README.md)初始化控制台，再准备[客户端模组仓库和 Direct 直连包](self-host-mods.md)。正式分发需要 Windows 模式、可用的 HTTPS 来源及支持 `/socket` 的 WebSocket 反向代理。演示模式不能签发邀请。专服安装见[游戏与 Bridge](self-host-game.md)。
- 玩家需要 Steam 版游戏和 Microsoft Edge WebView2 运行时。正式程序已自带 .NET 运行库。首次免编译暂存使用对应版本的源码工具、Node.js 24.14 或更高的兼容版本及锁定依赖。在 PowerShell 中进入源码根目录，运行 `npm ci --ignore-scripts --no-audit --no-fund`，保留开发依赖。
- 只有自行编译启动器才需要 Python 3 和 .NET 10 SDK。首次构建需要还原项目声明的 WebView2、.NET 运行库和打包工具。已有完整本地缓存时可在 `build` 后加 `--offline`，仅使用本机缓存还原 .NET 包。
- 锁文件中至少要有 `xiaoye97-BepInEx`、`nebula-NebulaMultiplayerMod`、`nebula-NebulaMultiplayerModApi`。每个包只选一个版本，附加组件须核对所有客户端依赖。只使用自己已审核且允许分发的来源。不要把游戏文件、服务器插件、存档或玩家档案作为构建输入。
- 构建脚本默认从锁定的 `xiaoye97-BepInEx-5.4.17.zip` 中提取原版 UnityDoorstop 3.4 x64。如果仓库采用另一个兼容的 BepInEx 5 版本，给 `build` 追加 `--bepinex <经过核对的5.4.17归档>`。只接受[来源说明](doorstop-credits.md)列出的两份上游归档及其中固定摘要的 `winhttp.dll`。更换引导组件需要重新审查兼容性与许可。
- 密钥、构建记录及暂存目录放在 Web 静态目录、代码仓库及共享盘之外的本地私有目录。Windows 上先设置 NTFS 权限，只允许负责这项工作的账户、系统和管理员访问。仅靠文件创建参数不能限制 Windows 继承的 ACL。不要把密钥或私有配置交给构建服务。

## 生成签名身份

下例的路径均为示意。先在服务主机创建独立的私有目录。首次部署执行一次 `keygen`，它以独占方式新建 P-256 PKCS#8 DER 私钥，已有文件时拒绝覆盖。`keygen` 和 `fingerprint` 的正常输出都只有 DER SubjectPublicKeyInfo 的 SHA-256 小写十六进制指纹。

```powershell
$key = 'C:\DysonPrivate\LauncherKeys\signing.key'
node scripts/build-launcher.mjs keygen $key
if ($LASTEXITCODE) { throw 'Signing key was not created.' }
$pin = node scripts/build-launcher.mjs fingerprint $key
if ($LASTEXITCODE -or $pin -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid publisher fingerprint.' }
```

已有同一站点的私钥时，直接从原 `launcher-release\signing.key` 获取指纹。异机固定站点构建只传指纹，免编译暂存另需公钥。把私钥的受保护备份单独保管。更换公钥后，旧程序将拒绝新邀请和更新，需要人工核对、重新分发启动器和重新签发个人邀请。

## 输入与预检

可以直接传本机 `control.config.json`。模组准备只采用下列五项，不访问游戏、存档和服务中的签名私钥。首次暂存还会根据配置中的 `dataDir` 检查发行目录和邀请库是否已存在。异机准备时可单独在私有目录写 `launcher.local.json`，只复制下列五项并按本机位置调整文件路径。相对路径从该 JSON 所在目录解析。以下示例中的保留域名和校验值须换成自己的值。

```json
{
  "publicOrigin": "https://room.example.invalid:9443",
  "lockFile": "config/mod-lock.json",
  "packagesDir": "packages",
  "directZip": "client/Dyson-Zhuguang.zip",
  "directSha256": "<核准的整个 Direct ZIP 的 SHA-256>"
}
```

`publicOrigin` 使用规范的小写 HTTPS 域名，可带非默认端口，不写末尾斜杠、路径、凭据或参数。控制台、Direct、可选的 Entry 以及启动器必须使用同一来源。当前 Direct 需要可解析为 IPv4 的完整域名。游戏内使用域名及 Nebula 默认的 8469 名义端口，HTTPS 端口由 Direct 和反向代理处理。使用私网 DNS 时也要为该域名配置信任的证书。

Direct 归档须按控制台的格式包含 `Dyson-Zhuguang.r2z` 和 `BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll`。用 `Get-FileHash -Algorithm SHA256 -LiteralPath <文件路径>` 核对经过审核的 ZIP。脚本复用服务端归档校验，提取其中 DLL 的摘要作为目录中的 `direct`。不会把外层 ZIP、房间配置或 Direct 插件塞进玩家启动器。

```powershell
$config = 'C:\DysonPrivate\launcher.local.json'
$argsForFeed = @('--config', $config)
# 启用个人验证时，先准备下方规则文件，再连同 --rules 一起检查。
node --import tsx scripts/build-launcher.mjs check @argsForFeed
if ($LASTEXITCODE) { throw 'Check the client lock, Direct ZIP and optional rules.' }
```

`check` 使用一次性测试密钥和占位归档，在临时目录调用控制台的实际分发逻辑，检查包身份、源 ZIP 摘要、客户端文件、签名和下载内容。它不会启动 Web 服务，也不会写正式发行目录。仍需用目标游戏和两端网络实际验证加载、证书和进房。

### 右上角的顾问指导

从 Direct 1.0.2 起，通过本服 Direct 连接后，客户端会记住游戏标为已完成的顾问指导。再次进入同一世界时，已完成的指导会被跳过。新指导仍由游戏按原设置播放。旧版本没有可靠的个人完成记录，升级后部分内容可能再出现一次。只装原生 Nebula、其他站点和单机游戏不使用这份记录。

记录在玩家电脑的 `%LOCALAPPDATA%\ZhuguangAdvisor` 中。每个站点、Steam 账号和世界参数组合使用单独的摘要目录，里面只有按指导编号命名的空文件。不会在这里保存账号原文，也不会修改游戏存档。换电脑不会同步。同站点用完全相同的种子和参数重开时可能复用旧记录。需要重新收听时，退出游戏后把上述目录改名留作备份，将重置当前 Windows 用户所有站点的指导记忆。恢复原目录即可撤销。

### 可选的 Direct 版本、Entry、预加载器及汉化

普通的 BepInEx、Nebula 和 API 组合不需要规则文件。使用设备验证时，为同一站点编译 `ZhuguangEntry.dll`，在私有规则中提供其文件名、版本及核准的文件摘要，同时部署对应的服务端验证插件和验证服务。启用设备验证后，模组下载需要验证会话。只部署其中一端会导致同步失败。只启用 Direct 时不要启用设备验证服务。

启用个人验证时，`entry.version` 应填写编译出的插件版本。即使版本号相同，旧缓存中的 DLL 也可能指向其他站点或旧目录。构建工具在校验摘要后还会检查站点标识、设备目录与插件版本。若检查未通过，用当前站点的规范 HTTPS 来源重新运行 `game/Build.ps1`，审核新摘要后再打包。请勿单独修改版本标签或指导玩家手工搬运设备文件。

逐光默认启用「启动后自动入服」。它只在启动游戏时向支持此功能的本服 Entry 传递单个 `--zhuguang-auto-join` 开关。房间地址取自插件内的固定站点，设备验证照常执行。旧启动器、旧插件和直接通过 Steam 启动的游戏不受影响。升级旧站时，保持原有站点和设备目录，重新编译 Entry 并同步版本、摘要和分发包。

下例为默认 WSS 构建，`directVersion` 和 `entry.version` 都为 `1.0.2`。不开启个人验证时可以省略 `entry`。未指定普通 Direct 版本时沿用原有 `1.0.0` 包标签。

启用[可信内网直连](entry.md#可信内网直连)后，必须提供同批编译的 Direct 和 Entry。将下例中的 `directVersion` 改为 `1.1.0`，`entry.version` 改为 `1.1.1`，重新核对 Direct ZIP 和 Entry DLL 的摘要。预检必须带上 `--rules`。缺少其中一个插件、站点或线路不符、版本不匹配时会拒绝打包。内网参数仅在房主本机编译时提供，不写入站点配置和邀请。

`packages` 用于从包含多个版本或服务端专用包的锁文件中明确选择客户端 ZIP 文件名。省略时对锁文件中的所有包执行客户端预检。`entries` 仅用于确需额外规则的模组。文件路径从规则 JSON 所在目录解析。

```json
{
  "directVersion": "1.0.2",
  "entry": {
    "file": "plugins/ZhuguangEntry.dll",
    "version": "1.0.2",
    "sha256": "<客户端验证 DLL 摘要>"
  },
  "entries": [
    {
      "id": "Example-Sample",
      "version": "1.2.3",
      "archive": "<与锁文件一致的源 ZIP 摘要>",
      "patches": [
        { "file": "reviewed/SamplePreloader.dll", "sha256": "<预加载器 DLL 摘要>" }
      ],
      "variants": [
        {
          "path": "BepInEx/plugins/Example-Sample/Sample.dll",
          "original": "<源 ZIP 展开后该文件的摘要>",
          "hash": "<已审核的玩家本地版本摘要>",
          "keep": true
        }
      ]
    }
  ]
}
```

`keep: true` 允许保留匹配的本地版本。`keep: false` 只允许将该已知旧版本迁移到目标版本。未审核的同名文件不会按名称一律覆盖。CommonAPI、Essentials 等涉及单独预加载器的版本须明确提供已核准的适配 DLL。规则中只登记客户端组件。切勿传入桥接、服务端验证或服务器配置。

```powershell
$argsForFeed += @('--rules', 'C:\DysonPrivate\rules.local.json')
node --import tsx scripts/build-launcher.mjs check @argsForFeed
if ($LASTEXITCODE) { throw 'Client rules did not pass.' }
```

## 首次免编译暂存

只用于**尚无发行目录和邀请库的新站点**。已有站点请在控制台更新并保留原有密钥。首次接入仍须准备本站的 HTTPS、Direct、模组清单和签名身份。站点玩家程序不需要 .NET SDK、Python 或 C# 编译器。

从 GitHub 同一份正式发行下载 `zhuguang-stable.json` 和原始 Site ZIP，保留原始文件名。接着上面的示例运行。`$argsForFeed` 包含已经验证的配置及可选规则，`$key` 和 `$pin` 来自「生成签名身份」。先创建独立的 `Staging` 父目录，末级目录由脚本新建。

```powershell
$out = 'C:\DysonPrivate\Staging\site-first'
$releaseArgs = $argsForFeed + @(
    '--out', $out, '--pin', $pin,
    '--manifest', 'C:\DysonPrivate\Downloads\zhuguang-stable.json',
    '--site', 'C:\DysonPrivate\Downloads\Zhuguang-Site-1.6.3-win-x64.zip',
    '--key-dir', (Split-Path -Parent $key)
)
node --import tsx scripts/build-launcher.mjs stage @releaseArgs
if ($LASTEXITCODE) { throw 'Staging failed. Do not enable this release.' }
node --import tsx scripts/build-launcher.mjs verify @releaseArgs
if ($LASTEXITCODE) { throw 'Verification failed. Do not enable this release.' }
```

`stage` 在本机验证正式发布签名、版本、ZIP 名称、大小和摘要，再核对通用程序摘要、许可和站点身份。使用 `--key-dir` 时，独立的本机进程从 `signing.key` 导出公钥。密钥文件留在原处，暂存目录不含私钥。`verify` 使用同样的输入重新验签和绑定，逐字节核对本站包与模组清单。两步完成后直接进入[手工启用](#手工启用与升级)，跳过下方固定站点构建。

如果在另一台电脑准备暂存区，请在服务主机执行 `node scripts/build-launcher.mjs public-key $key`，只将输出的 SPKI 公钥和已核实的指纹交给准备机器。把 `--key-dir` 及其参数换成 `--public-key` 和该公钥。请勿传输私钥。异机暂存无法判断远端是否已有发行目录，启用前必须在目标机复核。

## 可选的固定站点构建和复验

需要在程序中固定站点身份时，仍可按下列方式自行编译。此类程序直接使用编译时指定的站点和公钥指纹，忽略旁边的 `site.json`。

使用递增的三段版本号，每段 0 至 65534，不带前导零。使用私有目录下尚不存在的子目录。`$pin` 使用刚才核对的公钥指纹。`build` 先构建启动器 UI，单独发布 .NET 自包含 EXE，核对产品名、文件名与版本，检查归档成员，最后模拟模组和程序更新。每次构建都使用新的临时目录，避免将旧产物打入发行包。

```powershell
$version = (Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json).version
$out = Join-Path 'C:\DysonPrivate\Staging' ('launcher-' + $version)
$releaseArgs = $argsForFeed + @('--pin', $pin, '--out', $out)
node --import tsx scripts/build-launcher.mjs build @releaseArgs --version $version
if ($LASTEXITCODE) { throw 'Build failed. Keep the current release.' }
node --import tsx scripts/build-launcher.mjs verify @releaseArgs
if ($LASTEXITCODE) { throw 'Verification failed. Keep the current release.' }
```

`$out\build.json` 记录站点、版本、公钥指纹与 ZIP 摘要，留作私有复核。`$out\launcher-release` 仅含 `launcher.zip`、`release.json`、`catalog.json` 和可选的按摘要命名的 DLL。这里不含签名私钥。`verify` 会根据同一份输入重建清单，对比暂存文件、程序版本、ZIP 成员和公钥指纹记录，再使用一次性密钥验证分发链路。构建记录本身未签名。跨机器传输时请从可信渠道另行核对构建机打印的 ZIP 摘要。

## 手工启用与升级

1. 先在私有测试环境验证。生产使用前核对站点、签名公钥指纹、版本、模组清单及 ZIP 摘要。仅在维护窗口切换。发行目录在控制台的 `dataDir` 下，与游戏目录、存档、`launcher-access` 邀请库及网站静态目录保持独立。
2. 将已复验的 `$out` 放到服务主机的私有暂存区。下方脚本会把 `launcher-release` 复制到 `dataDir` 下的新目录，仅在服务主机加入同一站点的 `signing.key`。请提前核实父目录私有权限。控制台运行账户需要读取发行目录并读写 `launcher-access`，使用控制台发布时还须能写入本站发行文件和备份。禁止将发行目录直接映射到 Web 路径。
3. 以下是全新站点的首次安装示例。确认服务尚未启用、目标目录不存在、暂存区在本机、`$key` 为本机私钥、`$pin` 来自可信构建记录后运行。已有发行目录时会停止。中断后先核对临时目录及已有文件，保留可恢复副本。

```powershell
$ErrorActionPreference = 'Stop'
$control = Get-Content -LiteralPath 'C:\DysonPrivate\control.config.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$record = Get-Content -LiteralPath (Join-Path $out 'build.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$source = Join-Path $out 'launcher-release'
$target = Join-Path $control.dataDir 'launcher-release'
$next = Join-Path $control.dataDir ('release-new-' + [Guid]::NewGuid().ToString('N'))
if ((Test-Path -LiteralPath $target) -or
    (Test-Path -LiteralPath (Join-Path $control.dataDir 'launcher-access\invites.sqlite'))) {
    throw 'An existing site needs a reviewed upgrade.'
}
$fingerprint = node scripts/build-launcher.mjs fingerprint $key
if ($LASTEXITCODE -or $fingerprint -cne $pin -or $pin -cne $record.pin -or
    $control.publicOrigin -cne $record.origin) { throw 'Check the site and signing key.' }
New-Item -ItemType Directory -Path $next | Out-Null
foreach ($file in Get-ChildItem -LiteralPath $source -Force) {
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $file.Name -cnotmatch '^(launcher\.zip|catalog\.json|release\.json|[a-f0-9]{64}\.dll)$') {
        throw 'Unexpected staged release member.'
    }
    [IO.File]::Copy($file.FullName, (Join-Path $next $file.Name), $false)
}
$meta = Get-Content -LiteralPath (Join-Path $next 'release.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$zipHash = (Get-FileHash -LiteralPath (Join-Path $next 'launcher.zip') -Algorithm SHA256).Hash
$catalogHash = (Get-FileHash -LiteralPath (Join-Path $next 'catalog.json') -Algorithm SHA256).Hash
if ($meta.version -cne $record.version -or $meta.sha256 -ine $zipHash -or
    $meta.catalog -ine $catalogHash -or $zipHash -ine $record.sha256) { throw 'Release mismatch.' }
[IO.File]::Copy($key, (Join-Path $next 'signing.key'), $false)
[IO.Directory]::Move($next, $target)
```

4. 启动控制台，核对「客户端」显示的版本、包数、大小和 SHA-256。通过管理端下载并比对归档，为测试玩家单独签发邀请。先在另一台 Windows 客户端执行「仅同步模组」和「入服检查」，再确认启动 Steam 与联机。设备验证启用时还需验证撤销、换发和重新连接。只有 `launcher.zip` 可发给玩家，另行提供该版本对应的公开源码和许可。不要发送整个暂存区、私钥、邀请库或私有构建输入。
5. 升级时先保留完整旧发行目录和适配它的输入。在服务主机核对新旧公钥指纹相同、版本增加，按上述方式准备完整的新目录。暂停控制台分发后，在同一卷把旧目录改为独立备份名，再将新目录改名为 `launcher-release`。如第二步失败，先还原旧目录再恢复服务。不要混用两批文件。已安装高版本的玩家不会自动降级，需要以更高版本发布修复。

## 隔离与验收范围

自建版保留 `Zhuguang.exe`、`ZG1` 邀请、P-256 签名和 `/api/player/` 接口。每个规范 HTTPS 来源取 UTF-8 SHA-256 的前 24 个小写十六进制字符，作为 `%LOCALAPPDATA%\ZhuguangLauncher\sites\<站点标识>` 的子目录名。非默认端口参与计算。不同站点的邀请、设备引用、模组档案、WebView 缓存和更新分开保存。个人设备引用由对应版本的 Entry 插件读取。旧版根目录不会被自动迁移。为避免多个程序同时操作同一份 Steam 游戏，同一账号每次打开一个启动器。切换房间前先退出游戏和旧窗口。

Windows 用户的 DPAPI 保护原邀请和站点身份记录。解除个人邀请会保留已确认的站点身份。确需更换同一来源的签名密钥时，请先线下核对新身份，撤销旧邀请。退出游戏和启动器后，将该站点的旧用户目录整体改名备份，保留旧程序，另选新目录解压新包并重新绑定。不要手工改写身份记录、搬运凭据或混用两份更新缓存。

### 发布维护者生成通用包

每次从最新发行提交开始，包含 `launcher/build-sequence.json`。从前瞻分支转正式版时，一起带上该文件。用同一份工作目录依次构建，不要让多台机器从各自的旧副本独立发号。

构建时只填写一个版本。新版启动器用签名通道中的版本判断更新，在离线启动时复核签名和安装包。同一版本中，Beta 按数字顺序排列，正式版高于所有 Beta。切回正式通道时保留已装 Beta，直到有更高的正式版。

旧快捷方式每次启动仍需校验三段数字。打包脚本自动维护 `legacySerial`，构建成功后升级旧格式记录，重试同一版本不会递增。这个值只用于生成旧协议所需的数据，包括 Site 模板、`site.json`、旧签名消息和 Windows 产品版本的兼容前缀。不要手动改号。旧记录或旧安装凭据仍可读取。请先更新控制台，再导入新版 Site 包。

已发布的包如需修改，请发新版本。将更新后的记录与本次源码一起提交。丢失记录时从最新发行提交恢复。若异常退出遗留 `.lock`，先核对构建进程、记录和输出，再处理遗留锁。

以下命令无需站点配置和私钥。`--out` 使用源码树以外尚不存在的输出目录，父目录须已存在。生成的通用 ZIP 仍须进入正式发行的签名清单才能导入控制台。

```powershell
$version = (Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json).version
node --import tsx scripts/build-launcher.mjs generic --version $version --bepinex 'C:\BuildInputs\xiaoye97-BepInEx-5.4.17.zip' --out "C:\BuildOutputs\site-$version" --offline
```

### 本地回归

```powershell
node --import tsx --test server/siteArchive.test.ts launcher/catalog/prepare.test.mjs launcher/checks/dashboard.test.ts launcher/checks/site-stage.test.mjs
dotnet run --project launcher/offline/Offline.csproj
dotnet run --project launcher/tests/Tests.csproj
```

完整的离线打包测试需要已缓存的 .NET 依赖以及核准的社区版 BepInEx 归档。在同一 PowerShell 会话指定归档即可启用。未提供归档时该项标记为跳过。

```powershell
$env:ZHUGUANG_TEST_BEPINEX = 'C:\DysonPrivate\packages\xiaoye97-BepInEx-5.4.17.zip'
node --import tsx --test launcher/catalog/prepare.test.mjs
```

上述测试使用临时密钥、不可执行的模拟模组和本地 HTTP 替身，校验签名、身份、端口、清单和 Windows 单文件程序的更新预备流程。首次暂存测试在临时副本中使用临时发布公钥，正式工具始终使用内置的发布验签公钥。

另可用 `launcher/checks/Checks.csproj` 的 `--site <全新目录>` 验证绑定文件、Windows 当前用户的 DPAPI 记录和站点隔离。先构建启动器界面，并指定 `-p:GenericProbe=true`。`--site-updates <测试程序> <全新目录>` 由普通检查项目调用，测试程序由同一项目带 `-p:GenericProbe=true -p:ActivationProbe=true` 发布为 Windows x64 自包含单文件。测试打开隐藏的真实 WebView2 窗口，验证升级、旧入口再次离线打开与失败回退。请只使用本地生成的测试程序。Steam 启动、设备密钥绑定、外网 HTTPS/WSS 和实际联机仍需在独立环境验收。
