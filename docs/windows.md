# Windows 安装、升级与回退

这套工具管理一个独立的 **Dyson Control Next** 面板目录。旧面板、游戏、Bridge DLL、游戏启动任务、存档、备份和私有配置都由主机管理员保管。切换前先安排维护窗口，确认旧面板没有在途任务、自动备份与恢复作业，同一时段只让一套面板接管游戏。

## 准备

- Windows PowerShell 5.1 或 PowerShell 7，Node.js 24.14 及以上的 24 LTS 版本和 npm。安装包不含 `node_modules`。
- 使用本机固定盘上的受保护空目录，末级目录名固定为 `Dyson Control Next`。不要把面板装进游戏树、文档、Bridge、存档、备份、包目录或数据库目录。配置文件与 ZIP 放在安装根以外。
- 先从可信渠道审核发布 ZIP 及独立提供的 SHA-256。使用经审核的源码或本地解压包中的 `scripts\windows\manage.ps1`。两者的参数相同。脚本请在本机运行，保留系统脚本签名策略。不要直接运行未经核验的下载脚本。
- 安装账户独占程序修改权限，面板账户只读程序与配置，按游戏宿主实际需要授予对应目录读写权限。隔离数据库、凭据、日志与保存材料，不给普通访客或 Web 资源目录开放访问。工具不复制真实配置，不修改 ACL，也不为账户开通系统权限。
- 先保留原面板、数据库一致性副本、游戏启动任务定义、Bridge、配置以及可复读的完整存档。面板代码回退不会复原数据库、模组或存档。

## 目录安装

在已审核的发行版根目录打开 PowerShell。把示例路径换成实际本机路径，校验值需独立核对。省略 `-Apply` 时只做预览，不创建目录、不安装依赖、不操作计划任务。

```powershell
$manager = '.\scripts\windows\manage.ps1'
$root = 'C:\Program Files\Dyson Control Next'
$config = 'C:\DysonPrivate\control.config.json'
$release = @{
    InstallRoot = $root
    Archive = 'C:\Reviewed\dyson-control.zip'
    Sha256 = (Read-Host '输入已核准的 SHA-256')
}
& $manager -Action Install @release
& $manager -Action Install @release -Apply
& $manager -Action Status -InstallRoot $root
```

安装器锁定 ZIP 并复核摘要，检查路径、链接、文件类型、条目数量和大小，再解压至独立暂存目录。临时安装会运行 `npm ci --omit=dev --ignore-scripts --no-fund --no-audit --bin-links=false`。可为两条安装命令加 `-Offline`，先在相同 Node、npm 和平台环境预热完整缓存。可用 `-NodeExe`、`-NpmCli` 指向经审核的本地 Node 程序和 npm-cli.js。生产依赖准备失败时保留原选中版本，不从旧面板复制依赖。

程序保存在 `versions\<版本>`。安装记录 `panel-next.json` 存储选中版本、上个版本、发布摘要与本地文件树摘要。目录模式的 `active` 只代表已选择的版本，`healthChecked=false` 表明未启动。不要手动覆盖版本目录，变更后完整性检查会拒绝继续。

### 建立私有配置并接入已有宿主

已配置的主机保留独立配置文件。首次安装才执行 `init`，需要先准备仅服务账户和管理员可访问的私有目录。生成的临时管理员口令只显示一次，不在共享终端或日志采集中运行初始化。

```powershell
$status = & $manager -Action Status -InstallRoot $root
$program = Join-Path $root ('versions\' + $status.active)
Push-Location -LiteralPath $program
try {
    node .\dist\server\cli.js init $config
} finally {
    Pop-Location
}
```

按 `control.config.example.json` 配置实际路径、受管启动任务、备份策略与公开域名。配置的目录应已创建、互不嵌套，SQLite 数据目录使用本机卷。管理员账号见私有配置的 `adminUsername`，未配置时默认 `admin`。管理员口令与游戏房间密码分离。请同时保留[两步验证的密钥与最新面板数据](operations.md#管理员与两步验证)。直连包和经核验的摘要成对配置。不要把任何私有文件放进 `dist\web`。

```powershell
node (Join-Path $program 'dist\server\cli.js') validate $config
& $manager -Action Check -InstallRoot $root -ConfigPath $config -Apply
```

`Check` 复用 [宿主检查入口](host.md)，仅读取现有 Bridge、进程、游戏启动任务和配置，不调用面板启动流程。必须再以实际运行身份核对权限。若任务名称、标记或路径不匹配，先由管理员检查旧的游戏启动配置，脚本不会接管未标记任务。

### 手动运行

经批准切换且旧面板及重复自动任务已停用后，使用已有低权限账户启动选中版本。运行目录模式期间请勿同时注册相同实例的开机任务。

```powershell
node (Join-Path $program 'dist\server\index.js') --config $config
```

默认回环地址为 `http://127.0.0.1:13026`。配置了 `publicOrigin` 时，反向代理保留相同的 Host，管理入口通过 HTTPS，游戏的 `/socket` 继续分流。应用的 `/healthz` 只报告面板就绪和版本。就绪不证明游戏已载入或外部玩家能够加入。

## 显式开机任务

若首次安装就需要开机任务，在安装前根据已审核发行包的模板和 CLI 准备好私有配置，然后在上述两条 `Install` 命令上**同时**增加 `-ConfigPath $config -StartupTask`。已选目录模式也可在下次升级时增加这两个参数。注册权限只用于安装阶段。脚本只管理自己创建、描述和操作路径匹配、名称为 `Dyson Control Next` 的根目录计划任务。

该任务以 Windows **Local Service**、有限权限在开机时启动。程序直接执行 `node.exe "<绝对路径>\dist\server\index.js" --config "<私有配置绝对路径>"`。它不能继承交互式用户的盘符映射、Steam 或网络共享权限。依赖 NAS、其他用户进程或受限任务时，先确认该身份确实拥有必要访问权限。条件不满足时，选用目录模式和已获授权的低权限宿主账户。不要为使检查通过而放宽共享权限。

任务模式检查回环端口占用、监听进程路径与参数、Host 对应的健康响应以及预期版本。候选未通过时，只撤下刚注册的本面板候选，并在存在旧受管面板任务时尝试重新注册和验证它。若旧版未通过健康复核，保留失败状态，先调查，不再重复切换。

## 升级、回退与卸载

1. 等待队列完成并停止旧面板进程，确认无人再提交操作。已注册开机任务时，确认任务状态为 Ready。脚本不会主动抢占运行中的旧实例。
2. 把 `$release.Archive` 和 `$release.Sha256` 改成经核验的新 ZIP 与摘要。已使用开机任务的安装，所有维护命令都需显式带上相同的 `-ConfigPath $config -StartupTask`。
3. 先运行不带 `-Apply` 的预览。目录模式示例如下，每个阶段只执行所需的一组命令。

```powershell
& $manager -Action Upgrade @release -ConfigPath $config
& $manager -Action Upgrade @release -ConfigPath $config -Apply

& $manager -Action Rollback -InstallRoot $root
& $manager -Action Rollback -InstallRoot $root -Apply

& $manager -Action Uninstall -InstallRoot $root
& $manager -Action Uninstall -InstallRoot $root -Apply
```

目录模式升级和回退后重新读取 `Status`，按新选中路径手动运行，逐项确认后台登录、主机状态、备份与任务历史。回退前再次校验旧版本文件树。中断或失败后先检查 `Status`、本机监听和任务状态，保留 `staging-*` 与未启用的候选供复核，避免盲目重放。已存在的同名版本不会被覆盖。

卸载会取消受管开机任务（如有），把本面板所有版本收存到同一安装根下的 `retired-*`，清空当前版本选择。私有配置、游戏与业务数据均保留。核对恢复副本后再决定是否另行清理。

## 本地演练

```powershell
& .\scripts\windows\test-local.ps1
```

演练只使用独立临时目录、合成 ZIP 与模拟 npm。覆盖预览、摘要不符、路径越界、私人目录重叠、链接、重名、目录安装、依赖失败后保留原版、升级、篡改拒绝、回退与可恢复卸载。内存中的模拟任务还会分别验证候选失败后旧版恢复成功、旧版恢复无法核实两种结果。未连接旧服，未修改机器任务。真实依赖安装、服务账户权限、开机任务注册、监听进程与健康检查、候选失败后的实机恢复及系统重启都需在目标机器单独验收。
