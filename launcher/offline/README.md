# 启动器离线回归

在项目根目录运行。需要 .NET 10 SDK，以及锁文件对应的本地 Node 依赖。

```powershell
dotnet run --project launcher/offline/Offline.csproj
dotnet run --project launcher/tests/Tests.csproj
node node_modules/typescript/bin/tsc -p launcher/ui --noEmit
node --import tsx --test launcher/checks/dashboard.test.ts
```

严格离线时，首次构建可用 `dotnet build <项目路径> -p:RestoreSources=<本地空目录> -p:NuGetAudit=false`，再执行 `dotnet run --no-build --project <项目路径>`。两个 .NET 项目只引用 SDK 和启动器核心库。

- `offline` 使用临时档案、内存签名和模拟 HTTP 响应运行真实的协调器、签名校验、同步与回滚流程。检查命令前后对比目录、写入时间、文件摘要和调用计数。覆盖首次设置、已绑定、游戏运行中、取消检查、清单与文件异常、旧版暂停标记和重开后的回滚状态。
- `tests` 覆盖档案引擎，也会检查已认可汉化和仅版本号变更的情况。
- `dashboard.test.ts` 直接调用界面按钮的事件处理器，核对重试命令和设备验证标记。

设备绑定、Windows 凭据存储、Steam 和游戏进程使用替身。实际设备授权、WebView2 的操作以及签名更新程序切换需单独验收。离线测试项目不进入玩家安装包。

自建发行、跨 Node 和 .NET 的签名与单文件更新检查见[自建启动器](../../docs/self-host-launcher.md)。默认不使用任何第三方归档，指定经过校验的 BepInEx 归档后才执行完整打包检查。
