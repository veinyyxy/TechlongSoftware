# T4.2 变更 · 平台源码推送移除三个 PostgreSQL 作业

2026-11-28（温尼伯）。**本地候选已修订并完成离线核验。** 平台源码推送的自动 CI 去掉下表三个完整作业。按当前候选涉及的路径，平台预计从 5 个自动作业减为 2 个，GitHub 测试机启动的 PostgreSQL 服务从 3 个减为 0。旧数字来自本地对旧候选的静态分析。[变更前逐作业清单](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-source-push-effects.verified.json)

| 平台工作流 | 从自动推送中移除的作业 | 本次取消的自动检查 |
|---|---|---|
| `instance-release-checks.yml` | `postgres` | 启动 PostgreSQL 16，验证数据库事务、付款去重、任务领取与回滚。 |
| `instance-release-checks.yml` | `first-purchase-pg18` | 启动 PostgreSQL 18，验证首次购买所用账号和数据库权限。 |
| `cloud-worker-candidate.yml` | `candidate` | 启动 PostgreSQL 18.6，验证 Worker 数据库角色与恢复 SQL。该作业还包含类型检查、lint、合约测试、诊断制品和 Worker 生产依赖高危 npm 审计（`npm audit --prefix ops/cloud-worker --omit=dev --audit-level=high`）。这些步骤随整项退出自动推送，原手动入口保留。 |

## 实施范围

1. 在平台的 `instance-release-checks.yml` 删除上述两个作业定义，保留同工作流的 `offline`。在 `cloud-worker-candidate.yml` 移除 `push` 触发，它只有一个作业；原有手动入口可保留，本次交付不派发。测试源码和既有回执留作追溯，T5 继续按原方案验收一笔正式 Sandbox 开通。[实例发布工作流](../.github/workflows/instance-release-checks.yml) · [Cloud Worker 工作流](../.github/workflows/cloud-worker-candidate.yml)
2. 继续运行平台的 `platform-hosting-candidate.yml / candidate`，它负责镜像构建和扫描，与上表的 Cloud Worker 作业同名。租户的 `backend-ci / check`、`backend-ci / docker`、`backend-image-candidate / image` 均在本次移除范围之外。[平台镜像工作流](../.github/workflows/platform-hosting-candidate.yml)
3. 用户已确认两仓均公开。沿用 GitHub Actions 从各自固定源码生成两份镜像。用户本人自行下载和查看。后续推送清单按公开仓校验制品上传条件，在租户候选中一并处理旧工作流上传 `image.tar.gz` 的步骤，GitHub 只保留所需扫描报告与回执。远端父提交和工作流状态按需核对，无需专门查询仓库可见性。[镜像直发变更](saas-first-open-direct-ecr-change.md)

## 如何验收

- **推送前**，基于两仓最终候选提交及其真实变更路径重新计算自动作业。平台应只匹配 `instance-release-checks / offline` 和 `platform-hosting-candidate / candidate`，临时 PostgreSQL 服务为零。租户按最终候选单独列出作业和可上传文件。旧的“五个作业”清单仅作对照。若计算结果不同，在第 6.1 节写明差异再确定推送范围。
- **获批推送后**，用与推送提交对应的 GitHub Actions 运行核对实际作业名称和结果，登记两仓提交、运行链接和平台的实际作业数。三个被移除的作业记为“未触发”，既有通过记录保留原日期。

**2026-11-28（温尼伯）分支发布变更。** T4.2「安装候选」**进行中**。两仓 ECR 发布入口已本地实现，仓库变量 `ECR_RELEASE_BRANCH` 默认 `main`，由 GitHub Actions 在本人批准后自动推送。两仓源码候选和启用边界已封存。当前唯一继续点是等待批准一次 GitHub 与 AWS 的定向只读预检，再按回执确定启用写入范围。 [集中预检范围](saas-first-open-ecs-migration-plan.md#t42-github-ecr-enable-readonly)。 [本地实现与分支配置](saas-first-open-ecs-migration-plan.md#t42-github-configurable-branch-ecr) · [手动下载记录](saas-first-open-ecs-migration-plan.md#t42-github-image-user-download-implementation)

**先前推进记录。** 两仓最终候选的逐路径核验完成，平台 2 个作业、0 个临时 PostgreSQL 服务，租户保留 3 个作业。两仓已按审批各一次普通快进并独立回读。实际首次 CI 与投影作业一致。平台 2 项均成功，租户 `docker` 成功、`check` 和 `Build and self-check app` 失败。租户 CI 测试修复已封存为 `27c95436…`，两份测试文件更新，16 项定向离线测试通过。已核验同次扫描报告，本次 Sandbox 接受 `df67f029…` 上两项明确的 OpenSSL HIGH。正式门禁和首次 CI 结果按原记录。先前的审批后重建方案曾完成交接本地核定。公开作业留原始单平台清单和必要回执，受保护发布作业持同输入复现，原始清单、配置和各层全部一致才可直发。两仓复现尚未实证。两仓的手动 OCI 留证与直发前字节核对已在本地接入。39 项定向测试通过，清单、配置或后续层变化均在模拟 AWS 会话前停止。真实成对复现仍待实测。两仓 OCI 源码候选已隔离封存，工具版本和已有输入已核定。两仓固定材料已补齐，本地复现入口及发布前门禁已离线核验。先前已完成的成对复现材料包与预检入口仅供追溯。 [旧交付包和预检记录](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-oci-carrier-local) [本地接入及验证](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-oci-local-implementation) · [OCI 交接核定](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-oci-byte-continuity) · [Sandbox 例外核验](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-tenant-ci-sandbox-exception) · [本地修复和镜像阻塞](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-tenant-ci-repair) · [实际 CI 回执](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-dual-source-push-result)  [总方案第 6.1 节](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-final-two-job-ci)
