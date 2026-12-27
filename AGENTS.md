# 逐光 · Zhuguang DSP

## 为服主部署

当任务是安装、诊断、升级或迁移逐光时，先读 [AI 部署手册](docs/ai-deploy.md)。默认只在本机检查。先判断是否已有实例，再选本机、无域名局域网或服主自己的 HTTPS 入口。首选随包的 `scripts/windows/ai-deploy.ps1`，默认不写入。不得把服主的配置、口令、私钥、玩家资料、存档、日志或连接地址贴到对话、公共仓库和第三方服务。不要向开发者的服务发起连接。已有游戏和成组存档先保护，按手册说明做预览与验收。

## Development

Build a complete, usable server manager. Keep one clear implementation for each operation.

- Keep the server, UI and Windows game adapter on the contracts in `shared/contracts.ts`.
- Everyday actions should be direct. Confirm operations that interrupt players or replace data; make backups and job records automatically.
- Use one administrator, one durable job queue and one game-operation mutex. Do not add compatibility frameworks, feature-gate layers or generic policy engines.
- Keep credentials, real saves, player data and deployment configuration out of source control.
- Do not operate the running production game while developing. Verify locally with fixture directories; bundle production changes for one reviewed deployment.
- Treat `.dsv`, `.server` and an existing `.moddsv` as one save set. Preserve a restorable copy before replacing it.
- Preserve unrelated files. Run checks that exercise the actual changed behavior.
- GSM is not part of this project.

- Run npm run check before committing. Use synthetic fixtures, example.com and RFC 5737 addresses in published examples.
- Every game mutation requires an explicit capability, a preview, an audit trail and a documented rollback plan. Bind the manager to loopback only.
- Process execution stays behind a specific allowlist. Do not expose general-purpose shell, file write or package download endpoints.
- Keep real locations, deployment identities, Steam state, logs, bulk archives and player data out of the repository and releases.
