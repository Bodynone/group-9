# 单教师教学试点运行与验收

## 教师工作台

- 在「任务设置」复制作业草稿到同一课程或其他课程，选择目标量表。关闭收取后，已有提交仍可复核、确认和更正。重新开放后可接收新提交及修改稿。课程列表可重命名、归档和恢复课程。
- 在「提交与复核」选择或拖入 UTF-8 TXT/MD，可多次追加，按文件名去重。每批最多 100 份，正文合计最多 5 MB。批次结果显示失败原因，可重试失败项或转人工。也可直接使用人工评分。
- 从「结果与学情 → 作业成绩总账」修正原提交的匿名标识，或填写原因作废、恢复整条原提交。已作废条目可筛选查看。提交核对、成绩统计和反馈只采用未作废条目。
- 打开总账当前采用的已确认稿，展开「成绩更正与记录历史」，核查各项档位与评语，填写更正原因后提交。总账、CSV 和反馈读取生效版本，首次确认及各更正版本可单独下载。`records` 保持每个任务一条首次确认记录，追加的完整快照由 `grade_corrections` 存储。
- 结课后先导出需要留存的成绩和反馈，再从「任务设置 → 结课数据清理」输入完整作业标题并确认。脱敏归档保留分项得分、版本指纹和总分，清理原文、评语、名单和评测内容。删除模式同时移除该作业的提交及成绩记录。旧备份和已下载副本按课程留存周期另行处理。

## 本地部署和恢复

直接启动后端和容器端口映射均采用回环地址。单教师模式面向本机使用。若部署到共享服务器，使用前需通过经过验证的认证入口限制访问，并保持后端仅在内部网络可达。

前端固定使用 Next.js 16.4.5 和对应的 ESLint 配置。[Next.js 16.4.5 安全更新](https://github.com/vercel/next.js/releases/tag/v16.4.5)

在仓库根目录执行。根据实际启动配置，将示例 `data/grading.sqlite3` 替换为当前 SQLite 路径。

```powershell
uv run --project backend python backend/scripts/db_backup.py --backup data/grading.sqlite3
uv run --project backend python backend/scripts/db_backup.py --verify data/grading-备份时间.sqlite3
```

备份使用 SQLite 在线快照，验证完整性和关键表行数、SHA-256。首次升级含历史记录的数据库时，程序在同目录下的 `migration-backups/` 保存一份升级前备份。备份包含学生数据，应放在课程授权范围内。

恢复前关闭前后端，保留目标库和其日志作为回滚副本。恢复程序遇到残留 `-wal`、`-shm` 或 `-journal` 会退出。请先确认停机，再把旧库及日志移到独立备份目录。

```powershell
uv run --project backend python backend/scripts/db_backup.py --restore data/grading-备份时间.sqlite3 --output data/grading.sqlite3 --offline
uv run --project backend python backend/scripts/db_backup.py --verify data/grading.sqlite3
```

## 试点准入

- 后端 320 项测试通过。前端 TypeScript 检查、ESLint、生产构建及两套 Playwright 流程通过。浏览器验收使用隔离数据库和脚本模型，覆盖更正及历史版本下载、改标、作废恢复、作业复制和关闭。
- 独立 SQLite 演练备份并还原 1,000 条合成提交、10 个批次和 1 条确认记录。关键表指纹一致。对同一数据集通过 FastAPI TestClient 访问总账 8 次，首个请求 69.7 ms，随后 30.4–31.8 ms。该测量覆盖本机应用和数据库读取。
- 2026-11-29 使用 `deepseek-v4-flash` 试跑软件工程和数据库两个合成样本批次，各 10 份，检索和审校均关闭。20 份均收到 HTTP 400，进入待复核 0 份，本次记录到的 429 为 0。追加的合成诊断返回 `matched user group has no available model instance`。试跑结果见[原始指标](live-runs/pilot-vnext-20261129.json)。
- 已解析 Docker Compose 配置，核对前后端的宿主端口均绑定到回环地址。当前环境缺少 Docker CLI，镜像构建和启动验收待执行。
- 接通可用模型实例后，在同样口径下重跑合成批次。教师试用和人工基准裁定需由实际教师完成，作为教学试点的单独验收环节。

```powershell
uv run --project backend python backend/scripts/pilot_batch.py --limit 10 --interval 2 --output data/pilot-batch.json
```
