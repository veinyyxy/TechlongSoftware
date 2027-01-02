# SaaS 平台 AWS 常驻部署与整套删除

**现行删除状态。** 工具用于开发和测试环境止费撤回。审核问题 3、4、5 已修正，AWS-only RDS 删除、托管 ENI 等待及独立完整合成材料通过 28 项专用及 178 项原定向回归，39/39 项模板资源及独占准备资源完成合成核销。正式生产环境由用户通过 AWS 控制台手动处置。真实 AWS 操作另行授权，T4.3 继续暂停。 [本轮第 6.1 节](saas-first-open-ecs-migration-plan.md#development-delete-review-345) · [资源覆盖表](../outputs/development-delete-review-345/resource-coverage.md)

**上一轮删除记录。** 26 个新增离线场景通过，原 39/39 项合成撤回及独立回读记录保留。 [历史第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-foundation-delete-materials)

**现行开通状态。** 平台部署与租户开通生命周期分离，离线验收通过。第 8 节单租户 TLS 到期后的受控恢复、建表 CHECK 校验及双环境联测均已通过。真实 AWS 部署、镜像发布和 T4.3 正式数据库切换继续暂停。 [本地检查点](saas-first-open-ecs-migration-plan.md#tenant-opening-expired-tls-and-ddl) · [验收回执](../outputs/platform-tenant-opening-separation/section8-expiry-acceptance-receipt.json) · [真实准备暂停台账](saas-first-open-ecs-migration-plan.md#sandbox-live-preparation-paused)

**2026-12-08（温尼伯）｜六项审核修复已通过离线验收。** 同名栈和共享 Gateway 冲突会在写入前拦截。初始化、ECR 目标绑定及验收会话续发沿用每环境目标材料。 [审核修复证据](saas-first-open-ecs-migration-plan.md#platform-portability-review-fixes-20261208)

**2026-12-08（温尼伯）｜每环境目标配置已接入，五组离线验收通过。** 命令见 [5.0 目标配置、部署和删除](#50-目标配置部署和删除)。此前 Sandbox 的命令和回执集中保存在后续小节。T4.3 正式逐库切换保持暂停。 [验收记录](saas-first-open-ecs-migration-plan.md#platform-deployment-portability-20261208)

**2026-12-01（温尼伯）｜脚本已实现、离线验收通过。** 部署脚本负责把使用 RDS 的 SaaS 网站发布到指定域名。独立的删除脚本负责在平台退役时，清除该平台环境在 AWS 上拥有的全部资源和数据。

T4.3 正式逐库切换与对账保持暂停。Sandbox SaaS 常驻部署第 1–4 步均已验收。后续实际部署、恢复 T4.3 和整套删除分别以对应的用户授权为准。[执行手册](aws-auto-deployment-execution-runbook.md) · [主线状态](aws-auto-deployment-mainline.md) · [第 6.1 节](saas-first-open-ecs-migration-plan.md#first-open-current)

常驻基础设施和控制库已经完成。固定镜像的 Web 本地发布预览及现场验收清单已生成。独立访问栈 IAM 补件已更新并独立回读，两份固定版本 RDS Secret 的读取模拟均通过。Web IAM 和云端预览已于 12 月 2 日在同范围刷新，原 PowerShell 私密验收会话已匹配，SaaS Web 已按批准清单发布，域名、运行镜像、目标健康、控制库合成订单和匿名浏览器均已验收。T4.3 保持暂停。 [当前部署检查点](saas-first-open-ecs-migration-plan.md#platform-live-deploy-web-step3-local-preview-20261201)

## 1. 两个脚本的职责

| 入口 | 交付给操作者的结果 |
|---|---|
| 完成 `ops/platform-hosting-deploy-v1/deploy.mjs` | 首次部署、更新同一平台或核对已部署版本。输出网站地址、实际镜像摘要、控制库标识和上线验收结果。 |
| `ops/platform-hosting-deploy-v1/delete-platform.mjs` | 列出正式部署工具创建的平台资源及数据影响。存在租户依赖时阻塞。用户确认同一清单后执行并逐项独立核销。 |

两个脚本使用 JS／TS，均提供独立命令行入口。约定 `plan` 生成可读清单，`apply` 按已确认的清单摘要执行并核验结果。执行前匹配 AWS 身份、账户、区域、平台环境、栈和实际物理资源标识。同一环境同时只允许一个部署或删除操作推进。整套删除由同一部署管理员通过删除入口发起，单独批准删除摘要；Web 和开通子进程只持日常运行权限。保留 `deployHosting` 的原试装调用契约及历史回执。[原部署函数](../ops/platform-hosting-deploy-v1/deploy.mjs) · [现有命令行适配](../ops/platform-hosting-deploy-v1/local.mjs) · [原 Web 撤回逻辑](../ops/aws-sandbox/first-open-shared-install-candidate.mjs)

**每一步都先复用。** 从该行列出的现有入口和测试开始。能直接调用就直接调用，只有目标、输入或输出不同就优先做最小适配，已有逻辑覆盖不到的部分才新增。若发现更合适的现有实现，优先使用它，并在第 6.1 节同一行记明实际复用了什么、为何还需新增。旧试装的适用范围和批准只约束原执行，本次动作按本次目标和清单核对。

## 2. 部署平台

沿用定稿架构。平台与租户在同一个 VPC，共用一台公网 ALB 和一个私有 Amazon RDS for PostgreSQL 16.14 实例。SaaS 使用 `techlong_control`，租户使用各自的 database。Web 和租户 API 各有自己的 Fargate 服务。软件由 GitHub Actions 直接发布到 ECR，部署脚本使用已发布的镜像摘要。[共享架构](saas-first-open-shared-alb-rds-change.md#traffic) · [数据库边界](saas-first-open-shared-alb-rds-change.md#databases) · [镜像发布](saas-first-open-direct-ecr-change.md)

新平台栈提供一个私有 S3 桶。每个新租户的文件位于 `tenants/<SaaS 实例 ID>/`，任务角色的 AWS 权限按前缀划分。共享 CDN 只提供商品图片。部署先核对旧代退役回执，再核对新桶、所有者和 CDN 绑定。逐租户退役时清除本租户前缀内的全部对象版本，平台基础设施退役前确认该桶内无租户对象及在途上传。 [存储模板](../lib/deployments/execution/first-open-shared-media.mjs)

| 顺序 | 优先复用什么 | 本步只补什么 | 通过条件 |
|---|---|---|---|
| 1. 准备常驻环境 | `renderFirstOpenSharedInstallCandidate` 已生成平台环境和 Cell 引用模板。沿用其 VPC、子网、共享 ALB、私有 RDS、证书和域名配置，并复用现有栈模板及物理 ID 的读取逻辑。[共享安装模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L376) · [栈读取](../ops/temporary-idle/environment-cfn.mjs#L48) | 在 `deploy.mjs` 接通首次创建、已有栈按差异更新和无变化返回。旧入口要求同名栈为空且按两小时试装，常驻执行按实际栈和生命周期绑定。[旧入口检查](../ops/platform-hosting-deploy-v1/cloud.mjs#L32) | 资源归属与实际输出可核对。相同版本再次执行得到“已就绪”，Web 更新复用原 RDS、ALB。清单外的数据库替换停在提交前。 |
| 2. 接入 SaaS 控制库 | 沿用原生 RDS 连接与 TLS 校验、`0014` 工具对 `0001–0013` 迁移记录及提交结果的检查。既有 Neon 数据导入和对账沿用 T4.3 的独立流程。[RDS 适配](../db/postgres-rds.ts) · [0014 工具](../scripts/apply-reviewed-first-open-rds-0014.ts#L168) · [控制库切换](saas-first-open-ecs-migration-plan.md#t43-persistent-target-control-first-20261201) | 将独立初始化或迁移的回执与这次 RDS 实例、端点、库名、Web 和支付回调的角色及 Secret 版本对应起来。缺回执时保存已就绪的环境，齐备后从发布 Web 继续。 | 目标和回执一致。日常发布复用原库，已导入的订单和付款记录可读。 |
| 3. 发布 Web | 取共享安装模板的 `shared-native-web` 阶段。它已生成固定镜像和 Secret 的任务定义、ECS 服务、目标组绑定和域名记录。默认 Web 入口及其按单子进程沿用现有实现。[Web 模板阶段](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L401) · [子进程入口](../ops/platform-hosting-v1/first-open-web-child.ts#L82) | 用前两步的真实输出，把该模板接入本次 CloudFormation 发布，等待 ECS 收敛并记录实际版本。开通启用时仍由同一子进程顺序执行 Worker → Management → Inspector。 | 运行镜像摘要匹配，服务稳定，ALB 目标健康，域名指向本环境。部署本身领取的客户订单为零。 |
| 4. 验收上线或报告失败 | 复用现有冒烟检查对 `/api/health` 返回内容和 `/login` 页面的断言，以及 Web 模板里的 ECS 发布失败自动回滚配置。现有冒烟脚本使用本机地址。[HTTP 断言](../ops/platform-hosting-v1/smoke.mjs#L11) · [ECS 回滚配置](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L338) | 对实际域名使用相同断言，接入已有应用读路径核对一条约定的控制库记录。汇总 ECS、CloudFormation 和应用的实际结果。 | 指定版本、域名访问、目标库回读均通过才记“已上线”。确认旧版恢复且原记录可读才记“已回滚”。首次失败或结果未明时保留现场和共享数据。 |

已有订单的对账和数据回退由数据库切换流程负责。Web 版本回滚时保持控制库的唯一写入点，必要的数据回退按 T4.3 停写、对账后处理。后续发版只核对所需数据库版本和绑定。本地 SaaS 使用现有 Neon 测试库，本地租户服务使用用户已有数据库。本地租户库未启动时通知用户启动。[分环境规则与切库顺序](saas-first-open-ecs-migration-plan.md#rds-migration)

## 3. 删除平台基础设施

**现行职责。** `delete-platform.mjs` 负责撤回 `foundation:prepare`、`foundation:config` 对应的部署和 `deploy.mjs` 所创建的独占平台资源，以及本次部署新增的共享关联。本入口专用于开发、测试阶段快速撤回及止费。RDS 整实例及内部全部测试数据随整批批准永久删除。独立租户栈、ECS 服务、目标组、DNS、Secret、媒体对象等外部资源由 SaaS 的单租户退役机制处理，外部租户仍依赖共享设施时保留原归属和依赖门禁。

| 归属 | 处置 |
|---|---|
| 本环境独占的新建和有创建回执的历史复用资源 | 绑定创建批准、实际物理 ID、归属和依赖后纳入删除。 |
| 外部既有资源及其他环境共用资源 | 保留实体和范围外关联。 |
| 本环境独占而创建来源不明 | 保留并列出缺失的创建凭证。 |
| SaaS 独立租户资源 | 只读识别并保留原外部依赖门禁。测试 RDS 内全部数据库、数据和账号随已批准的实例删除。 |
| AWS 服务托管资源 | 按精确服务依赖核销，保留 AWS 管理资源及历史记录。 |

### 命令和材料

```powershell
npm.cmd run foundation:delete -- .\aws_deploy_materials --profile techlong-sandbox-user
npm.cmd run foundation:delete -- .\aws_deploy_materials --profile techlong-sandbox-user --apply
```

默认预览只读。选择执行时输入所选计划完整 SHA-256 一次，或在上述命令附加 `--approve <SHA256>`。有未完成的原批准时沿用原计划核销。原 `plan <材料目录>`、`apply <材料目录>` 和 `plan/apply --config <材料目录/deploy.json>` 命令可继续使用。真实整套退役使用材料目录；历史手工全量清单只保留离线回归用法。精准单资源与单租户退役保留独立入口及各自批准。

自动读取目标、准备和部署计划、回执、执行结果及日志摘要。以计划中的创建令牌或匹配的正式部署回执和实际栈标签、物理 ID、Original 证明归属。首次安装的 `mode=install` 可直接使用，无需修改模式、手填栈 ID 或重生成部署配置。原材料保持只读，派生配置、不可覆盖的预览、执行日志和最终回执保存在同目录的 `delete-runs/`。预览和执行会复核本次身份、归属与依赖。

### 删除顺序与验收

| 顺序 | 实际处理 |
|---|---|
| 1. 盘点及确认 | 从同一材料目录确定实际平台和 Cell 栈、准备资源及 Web 资源，检查租户栈、共享集群子项、网络、ALB、媒体和 RDS 物理资源、备份。整批清单列出数据影响、保留项、费用口径、执行摘要和具体阻塞。 |
| 2. 停止新写入并排空 | 已运行的 Web 使用 AWS 入口冻结、服务及 ECS 任务排空。RDS 通过 AWS API 核对实例身份和删除保护，内部数据库及 SQL 活动不再作为整批删除前置条件。 |
| 3. 按依赖删除 | 复用独立 CloudFormation、RDS、ECS、ALB、网络和媒体适配器。先清消费者及引用，再退役实例、备份、栈和独占网络，最后处理经证明独占的 Web 执行角色、内联策略、边界及 CA Secret。已批准的测试 RDS 整实例永久删除，自动解除删除保护，使用 `SkipFinalSnapshot=true`、`DeleteAutomatedBackups=true` 并等待独立回读。共享协调表仍用于互斥和写入意图核销。 |
| 4. 独立回读 | 逐项区分已删除、已解除关联、等待释放、保留、失败、未核实；待删和未证实继续登记。请求结果不明先观察准确对象及原写入意图，续跑沿用原摘要。资源状态与账单停费分别报告。 |

> ⚠️ 本次操作将永久删除测试环境的 RDS 实例及其中的全部数据库和数据，包括可能存在的租户数据库。不会创建最终快照，自动备份也将删除，数据不可恢复。

使用当前材料对应的 AWS 管理员 Profile。整套删除无需 PostgreSQL 凭据、连接字符串、CA 文件或私网验证来源，空库、未初始化和部分初始化的实例均可按其 AWS 物理身份删除。删除计划与一次整批确认显示相同的数据损失提示。

ALB、RDS、ECS 的服务托管 ENI 根据实际服务、VPC、子网、安全组及关联识别为等待释放项。预览即决定独占 VPC 和互联网网关的删除范围。先撤消费者，再等待 ENI 消失，沿同一批准计划继续核销网络。不向服务托管 ENI 提交直接解绑或删除请求。无法证明归属或外部接口使用专用网络时保留阻塞。

独占 VPC 和网关按准备创建批准、实际 ID、子网使用者及其他依赖核对。平台文件桶发现对象、历史版本或分段上传时保守列为可能的租户资源，须先经 SaaS 退役。Gateway 端点若连到范围外路由表、外部 CDN 若仍使用本桶，整套删除暂停。Secret 使用七天恢复窗口，等待期间列为待释放。共享协调表、外部 ECR、证书、托管区、KMS 和无创建证据资源有明确的保留原因。价格引用已有历史区域费率及标准配置示例，其他区域、实际使用量和账单金额仍须独立核对。

[本轮独立材料入口测试](../tests/platform-delete-materials.test.mjs) · [审核修正进度](saas-first-open-ecs-migration-plan.md#development-delete-review-345) · [上一轮覆盖表](../outputs/platform-delete-materials/resource-coverage.md)

## 4. 实施与验收进度

| 交付 | 优先复用的验证 | 本次要取得的证据 | 当前状态 |
|---|---|---|---|
| 常驻部署脚本 | 从原部署、共享 Web 模板和 RDS 迁移的现有用例开始，只补现有用例未覆盖的常驻路径。[原部署测试](../tests/platform-hosting-deploy-v1.test.mjs) · [共享模板测试](../tests/t42-first-open-shared-install-candidate.test.mjs) · [0014 测试](../tests/t42-first-open-rds-0014.test.mjs) | 经正常命令行离线验证首次安装、已有环境更新、同版本重复执行、等待独立控制库回执后继续，以及发布失败保留数据。[命令行测试](../tests/platform-permanent-deploy-cli.test.mjs) · [服务替身测试](../tests/platform-permanent-cloud.test.mjs) | 离线验收通过 |
| SaaS 网站实际部署 | 用第 2 节的同一套上线检查，接收独立初始化或迁移的控制库就绪回执，沿用已发布的 ECR 摘要。 [控制库初始化检查点](saas-first-open-ecs-migration-plan.md#platform-live-deploy-control-init-status-20261201) | 接收 `0014`、实际目标及角色的就绪回执，获批后发布 Web，验收域名、镜像和约定控制库记录。 | 常驻基础设施和第 2 步已验收。实库迁移账本、两套运行身份与固定 Secret、同工作区合成记录均通过独立回读，临时来源已核销。部署入口已验证控制库就绪回执。第 3 步本地发布预览已通过，Web 执行角色对两份固定 Secret 的权限补件已独立验证。第 3、4 步已完成。平台三项 Web 变更发布成功，Cell 模板摘要保持，ECS、域名和认证订单独立回读通过，匿名浏览器黑盒通过。 |
| 平台删除脚本 | 从单栈删除、试装 RDS 变更集和终态回读的现有用例开始。[删栈测试](../tests/aws-sdk-shared-cell-cleanup-deletion.test.ts) · [变更集测试](../tests/t42-first-open-rds-only-stages.test.mjs) · [终态测试](../tests/t42-first-open-rds-only-exit.test.mjs) | 离线覆盖多租户、共用资产、栈外备份、异步删除、部分失败及再次运行。核对部署失败时调用删除入口为零。[命令行测试](../tests/platform-permanent-delete-cli.test.mjs) · [盘点测试](../tests/platform-permanent-delete-inventory.test.mjs) · [栈和 RDS 测试](../tests/platform-permanent-delete-resources.test.mjs) · [资源测试](../tests/platform-permanent-delete-assets.test.mjs) | 12 月 2 日整套删除版本通过 62 项定向离线测试。 [验收回执](saas-first-open-ecs-migration-plan.md#platform-permanent-full-deletion-20261202) |
| 整套删除实证 | 复用第 3 节的清单和服务侧核验代码。历史试装回执可对照核验项目，执行对象取自本轮清单。[历史独立核验](aws-platform-hosting-w7p-cleanup-observed.md) | 在用户指定的可销毁环境或平台正式退役时运行，取得本轮执行前清单、逐项结果及独立核对后的剩余资源数。 | Sandbox 平台栈、ALB、Buyer 和媒体、专属网络、控制 RDS 及备份、Sandbox 子域和已核定历史配套已核销。两座 ECR 各保留两个镜像。作业账本、共享证据和范围外资源保留。16 个旧任务定义与两个运行 Secret 尚由 AWS 异步删除。 [扩围删除及费用资源回读](saas-first-open-ecs-migration-plan.md#platform-permanent-delete-old-entry-stop-20261202) |

采纳后，每项在总方案第 6.1 节记录完成项、复用的入口及实际新增差异、证据位置、与授权范围的对照、剩余项及唯一下一步。缺证保持“进行中”。整套删除的现场验收独立安排，SaaS 上线及 T5 首单均可按各自条件验收。[总方案进度与历史回执](saas-first-open-ecs-migration-plan.md#first-open-current)

### 命令行用法

两项真实 AWS 操作分别授权。以下是命令格式。本地替身测试使用 `--offline-adapter`，按同样的入口执行。

```powershell
node --experimental-strip-types ops/platform-hosting-deploy-v1/deploy.mjs plan --config deploy.json --profile $DeployProfile --out deploy-plan.json
node --experimental-strip-types ops/platform-hosting-deploy-v1/deploy.mjs apply --config deploy.json --profile $DeployProfile --plan deploy-plan.json --approve $DeploySha256 --evidence $EvidenceDirectory

npm.cmd run foundation:delete -- .\aws_deploy_materials --profile $DeployProfile
npm.cmd run foundation:delete -- .\aws_deploy_materials --profile $DeployProfile --apply
```

平台部署继续使用原部署配置、独立控制库回执和已批准的镜像。开发测试删除及 AWS 回读方式见第 3 节。真实平台删除使用同一材料目录和 Profile，原始部署材料不移动、不改写。执行时确认同一计划摘要。同步写入不可覆盖的预览、执行日志和独立核销回执。历史手工删除配置及旧实证保存在相应历史章节。

### 盘点 AWS 资源并生成审核表

在项目根目录调用 `inventory-resources.mjs`。一次 `scan` 核对 AWS 账户和身份，查询指定区域和全局服务，生成同目录的 `inventory-evidence.json` 与 `aws-residual-review.md`。查询失败的项目会标为未核实。

```powershell
$InventoryTool = Join-Path $PWD 'ops/platform-hosting-deploy-v1/inventory-resources.mjs'
$Run = 'outputs/aws-inventory-new-run'
node --experimental-strip-types $InventoryTool scan --profile $AwsProfile --account $AwsAccount --principal $AwsPrincipalArn --regions 'ap-northeast-1,ap-south-1,ca-central-1,us-east-1' --out $Run
```

用 `render` 从已有清册离线生成一套审核文件。通过 `--notes` 可加载按 `region`、`kind` 和 `physicalId` 匹配的 JSON 数组，补充 `purpose`、`warning` 或 `source`。使用 `--timezone` 可指定展示时区，默认是 `America/Winnipeg`。

```powershell
node --experimental-strip-types $InventoryTool render --inventory (Join-Path $Run 'inventory-evidence.json') --out 'outputs/aws-inventory-rendered'
```

每次盘点使用新的输出位置。现有清册和审核表会保留，编号始终对应其所在目录的盘点证据。删除时把同一目录中的审核表交给下方的 `delete-platform.mjs resources`。

### 按审核编号删除资源

在项目根目录使用同一个 `resources` 子命令。支持单个编号、逗号分隔的多个编号和同区域连续范围。已批准的编号可以直接用 `--apply` 执行。省略 `--apply` 时只读预览。

```powershell
$Review = 'outputs/aws-residual-inventory-20261203/aws-residual-review.md'
node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs resources --review $Review --ids 'GL-18,GL-45,CA-58..CA-65' --apply
```

工具用同目录的 `inventory-evidence.json` 将编号匹配到原盘点账户、区域和物理标识。同目录的 `resource-retirement.json` 保存预期 AWS 身份、执行区域及参数组适用的运行依赖。一般沿用盘点时的 Profile。需要时可显式传 `--profile`、`--inventory`、`--settings` 或 `--principal`。

执行复用 IAM、ECS、API Gateway、EC2、ACM、CloudFront、DynamoDB、ECR、S3、Lambda、CloudWatch Logs、Secrets Manager、AWS Budgets 等现有资源适配器。SSM 按区域分批，每批最多十个准确名称，只读取元数据。IAM 只处理已选角色的内联策略、已选客户托管策略的版本及相应对象。存在关联、身份或元数据漂移时，回执列出受阻项目。CloudFormation 管理的对象和整栈走同一入口已有的 `plan/apply`，由整栈清单核对成员和引用。独立删除遇到未支持的类型会标明受阻。

执行结果和写入意图保存在审核清单旁的 `delete-evidence`。AWS 写入结果不明、等待异步删除或同批部分完成时，重跑原命令即可回读。已确认查无的对象直接核销，结果不明的提交留在回执中。Secrets Manager 使用七天恢复窗口，等待期间显示为 `pending`。

## 5. 常驻部署命令

正式部署入口为 `ops/platform-hosting-deploy-v1/deploy.mjs`，整套删除入口为同目录的 `delete-platform.mjs`。部署脚本接收已核验的配置 JSON 和控制库回执，基于实际资源执行 `plan` 和 `apply`。

在仓库根目录使用 PowerShell 7、Node.js 22.13 或更新版本及本机 AWS CLI。现有入口绑定 Sandbox 账号 `402010193138`、`ca-central-1`、两座指定栈及 `console.sandbox.techlong.cloud`。日常更换镜像时先按 5.1 核对现场输入，再用该环境的有效回执和验收会话执行 5.4。首次部署还需准备 5.1 的基础配置和 5.3 的控制库就绪回执。

`outputs/` 由 Git 忽略。这次上线在该目录留下的脚本使用当时的资源标识、现场文件和审批状态，命令保存在第 6 节供追溯。后续部署从正式入口启动，配置和证据来自当期核验记录。 [部署入口](../ops/platform-hosting-deploy-v1/deploy.mjs) · [Git 忽略规则](../.gitignore#L59)

### 5.0 目标配置、部署和删除

每套环境维护一个材料目录。首次安装的材料目录可以不存在，`target.json` 可由准备工具生成。命令行提供已登录的 AWS Profile、区域、平台域名及租户域名后缀。保留已有 `target.json` 的简短入口及原配置覆盖。`plan` 独立验证 STS 返回的账号和执行身份。[历史目标样例](../ops/platform-hosting-deploy-v1/target.example.json)可供明确指定既有资源时参考。

| 配置 | 谁准备及如何核对 |
|---|---|
| `mode`、`account`、`region`、`environment`、`prefix`、`principalArn` | 首次安装用 `install`，两个栈名都必须空闲。预览会逐个列出已占用的栈名和物理 ID。已安装环境用 `update`，写入基础设施回执的 `environment.stackId`、`environment.cellStackId` 到 `stackIds.platform` 和 `stackIds.cell`。计划按准确栈 ID 回读两份 Original、物理资源、RoleARN 和模板摘要。`names` 可覆盖资源默认名称。 |
| `roles`、`coordinationTableId` | 准备工具读取、复用或创建 Web 任务执行角色及协调表，生成该运行角色的最小 inline 权限及权限边界；已存在的栈服务角色按实际绑定回读。表为按需计费，分区键为字符串 `operationKey`，固定实际 `TableId`。部署、控制库初始化和删除共享该操作锁。 |
| `network` | 首次安装由 `foundation:prepare` 填齐 VPC、互联网网关、两个可用区和四段子网 CIDR。合法的显式覆盖优先，部分配置只补缺项。复用外部应用路由表时，填写 `applicationRouteTableId` 和已关联端点的 `id`、`policySha256`。缺少关联时计划报告 `GATEWAY_ASSOCIATION_REQUIRED`。部署与删除预览均核对平台栈持有端点的全部路由表关联，关联其他环境时列出冲突。 |
| `edge` | 首次由平台域名和租户通配符基域推导可覆盖两者的公有区，选用已存在且可核实的托管区或准备新托管区。公网证书覆盖 `domain` 和 `*.tenantDomain`。旧 `trustStoreArn` 只用于历史资源归属核对。 |
| `repository`、`release`、`publication` | 准备工具查找或创建私有 ECR，使用不可变标签、推送扫描和默认加密。空仓可完成基础资源准备。控制库初始化从发布标签核验镜像摘要与提交，Web 配置自动生成 `release.image` 和 `release.sourceCommit`。已有显式发布版本时沿用指定值并核验。GitHub Actions 发布和相应权限仍属于独立授权阶段。 |
| `rds`、`control` | 准备工具复用或创建目标区域的 RDS 加密密钥及别名，并固定区域 CA Secret、版本和摘要。生成 RDS 实例标识。控制库的实际端点、初始化回执、登录 Secret 和支付凭据仍在后续阶段完成。私密值留在 Secret 或私有进程环境中。 |
| `firstOpen` | 可选的开通候选输入。使用同一目标文件登记固定的租户 ECR 镜像、已准备的 Web 与开通角色、协调所需的归属表、固定基线桶、控制签名公钥 Secret 版本和支付公钥。配置这一节时补齐 `control.logins.reader` 与 `control.logins.writer` 固定版本。实际栈 ID、网络和 RDS 归属由部署回读登记。逐单绑定写入和完整链待验时，模板保持 Web 开通开关关闭。 |

<a id="第-0-步准备域名证书和区域-ca"></a>

#### 第 0 步准备 VPC、互联网网关、域名和证书

首次安装先完成 AWS Profile 登录。以下是从空材料目录开始的命令，默认预览只读取元数据，检查身份和资源授权。

```powershell
npm.cmd run foundation:prepare -- .\aws_deploy_materials\ --profile techlong-sandbox-user --region ca-central-1 --domain console.sandbox.techlong.cloud --tenant-domain sandbox.techlong.cloud
npm.cmd run foundation:prepare -- .\aws_deploy_materials\ --profile techlong-sandbox-user --apply
npm.cmd run foundation:config -- .\aws_deploy_materials\
```

| 分类 | 字段及操作 |
|---|---|
| 必填 | AWS Profile、区域、平台域名、租户域名后缀。AWS Profile 需具备所列准备操作授权及查询权限。 |
| 可选覆盖 | 首次安装可按需固定 `network.vpcId`、`network.vpcCidr`、`network.internetGatewayId`、`network.zones`、`network.publicSubnets`、`network.databaseSubnets`。这六项的缺失值可省略或填 `null`、`[]`。可只给一个可用区，或在某类子网的一项中只固定可用区或 CIDR。可用 `network.reservedCidrs` 登记要避开的 CIDR 字符串。已有托管区、公网证书或区域 RDS CA 引用可以显式固定。 |
| 工具生成 | 准备成功后，`target.json` 保存实际账号与 IAM 身份 ID、环境和资源名称、协调表 TableId、ECR 仓库、Web 任务执行角色 ARN、RDS 加密模式及已核实的 KMS ARN、完整网络规划、托管区、证书及区域 CA 固定引用。AWS 托管别名尚未生成时 `rds.kmsMode` 为 `aws-managed-default`，`rds.kmsKeyArn` 为 `null`，正式部署创建后回读实际 ARN。已有文件在变更前保存原始字节备份。 |

`foundation:prepare` 默认只读，合并网络及基础资源发现，输出中文摘要及可核对的策略模板。使用操作者预先配置的管理员 Profile，核对 STS 身份和资源归属，按真实 API 授权结果执行。管理身份无需逐项模拟。运行角色仍核对准确的 ECR 与固定版本 Secret 权限。带 `--apply` 执行同一批计划，可额外传 `--approve` 与输出的 `approval` 做准确摘要比对。原材料目录已有目标时仍可执行下面的简短入口。

```powershell
npm.cmd run foundation:prepare -- .\aws_deploy_materials\ --profile techlong-sandbox-user
npm.cmd run foundation:prepare -- .\aws_deploy_materials\ --profile techlong-sandbox-user --apply
npm.cmd run foundation:config -- .\aws_deploy_materials\
```

执行参数及结果：

| 项目 | 用法 |
|---|---|
| 材料目录 | 每套环境独立使用一个目录，首次可不存在。`--profile` 使用已配置的管理员 AWS CLI Profile。准备核对 STS 身份、网络、边缘资源、DynamoDB/ECR/KMS/IAM 元数据及实际运行角色的必要权限。批准执行后使用实际缺项对应的创建和标记权限。 |
| `--apply`、可选 `--approve <SHA-256>` | 使用同目录 `foundation-prepare.plan.json` 的身份、材料摘要和已预览的网络方案。写入前重查已选可用区、网段占用和资源绑定。与计划冲突时停止，重新预览后再决定。 |
| `FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM` | 按 `manual` 在父区 DNS 添加 NS，或在当前权威 DNS 添加 ACM 指定的 CNAME，再重复原 `--apply`。ACM 签发和目标 Route 53 委派均通过后才回填。既有 DNS 记录保持原值，冲突时单列。等待期间保留原计划和当批 journal。 |
| `FOUNDATION_PREPARE_READY`、`FOUNDATION_PREPARE_ALREADY_READY` | 网络、边缘资源、协调表、私有仓库、RDS 加密策略、Web 执行角色及其运行权限边界已经按本轮实际准备入口回读。`foundation-prepare.receipt.json` 保存精确身份、创建或复用来源及归属。若托管别名尚未生成，回执登记 RDS 原生默认加密待创建后回读。镜像仓库为空对应 `release.image` 的后续人工事项，基础设施预览可直接进行。 |
| `FOUNDATION_PREPARE_BLOCKED` | 退出码 1，记录原计划和具体问题。修复后重新预览，阻塞计划没有执行命令。 |
| 中断或写入结果不明 | 继续使用原材料目录及已批 `--apply`。入口先按准确名称、调用标识、标签和版本回读；结果仍不明时报告到具体操作，防止重复申请或覆盖。保留 `foundation-prepare.<approval>.journal.json`。 |

首次安装优先沿用合法的显式配置和归属明确的 VPC，选取两个可用的标准可用区，排除 Local Zone、Wavelength Zone 和不可用区。新建 VPC 时从 RFC 1918 私网范围优先选 `/16`，避开目标区已有 VPC 的主、附加 CIDR 及可识别的对等连接和路由网段。首选冲突则检查其他网段，必要时选择能够容纳四段子网的 `/17` 至 `/24`。每区规划一段默认 `/26` 应用公网子网和一段默认 `/27` RDS 私有子网，避开已有子网和配置的保留区间。已查无的 VPC 或网关 ID 会在预览中单列，必要时创建 VPC、启用两项 DNS 属性并关联网关。明确指定的 CIDR 或子网发生冲突时报告，已部署的 `update` 环境仍沿用实际栈绑定的 VPC、可用区和子网。

空材料目录也会检查已有环境。当前账号、区域和两项域名先与既有 CloudFormation 栈输出、归属标签和栈 ID 核对，或与带域名标记的区域 CA 元数据核对。旧版资源通过域名区、CallerReference、同一归属标签的 CA 和匹配 ACM 证书恢复环境标识；协调表、ECR、VPC 和角色再以实际标签及资源绑定识别。缺乏归属证据或存在多个候选时列出相关对象，需明确选择。已使用的栈、VPC、子网和数据库加密密钥保持原绑定。已有有效的父级公有托管区可直接复用，程序核对实际 NS 委派及子域委派；ACM 核对目标区域、有效期及证书覆盖。区域 CA 先查精确引用，再按 CA 归属及摘要标签查找，只有匹配的 CA Secret 值会被读取和验证，固定 `versionId` 和原 JSON 字段。共享资源的删除保护仍由原删除流程执行。

已有材料目录曾用于退役且根目录尚无 `target.json` 时，程序可选用同目录 `delete/target.json` 中账号、身份、区域和域名一致的历史物理引用。新版预览固定该材料路径及 SHA-256，读取协调表的实际 TableId、角色 ARN、网络及边缘资源，要求独立云端环境归属证据同时成立。未标记但已由物理 ID 唯一证明的协调表按共享保护处理。空目录仍可通过完整云端证据自动识别已有环境，历史文件缺少云端证据或引用与实际资源冲突时停止。根目录已固定的有效目标配置优先。旧栈已退役时，历史平台和 Cell 服务角色不参与新安装或权限模拟；保留旧角色供独立盘点。已有栈继续使用实际绑定的服务角色。

默认 RDS 存储加密使用本账号本区域 AWS 托管密钥 `alias/aws/rds`，禁止自动新建客户管理密钥。预览先调用 `kms:ListAliases`，核对目标账号区域的已有别名，再按绑定的物理 KeyId 调用 `kms:DescribeKey`。首次尚未绑定密钥的别名只登记待原生默认加密，避免只读预览触发密钥初始化。CloudFormation 使用 `StorageEncrypted: true` 及 RDS 原生默认密钥，实际部署后核对 RDS `KmsKeyId` 与托管别名一致，并在环境回执 `rdsEncryptionKeyArn` 中登记。已有数据库核对原密钥及模板，禁止变更加密或替换实例。特殊需求需显式提供已获准的客户管理密钥 ARN，设置 `rds.kmsMode` 为 `customer-managed` 并另列费用。AWS 托管密钥不进入删除对象范围。

按已确认的原费用基准，新建标准公有托管区 USD 0.50/月及 RDS CA Secret USD 0.40/月，基础准备新增固定费用合计 USD 0.90/月；两项均复用时新增 USD 0/月。已有资源仍有相应持续费用，预览中 `existingFixedMonthlyBase` 和 `estimatedNewMonthlyBase` 分别显示。历史 USD 1.90/月估算包含默认客户管理密钥 USD 1.00/月，该默认项已取消。VPC、网关、IAM、合格 ACM 公共证书和 AWS 托管 RDS 密钥无新增固定小时费。DynamoDB 按需请求及存储、ECR 镜像存储、KMS 和 Secret API、DNS 查询、数据传输及公网 IPv4 分开计费。现行费用只对应基础准备，ECS、ALB 和 RDS 平台运行费用另计。专用子网、路由表、安全组及 S3/DynamoDB Gateway Endpoint 仍由 CloudFormation 部署。 [VPC 计费](https://aws.amazon.com/vpc/pricing/) · [KMS 计费](https://aws.amazon.com/kms/pricing/)

操作者在 AWS 中预先配置一个 AdministratorAccess 或具有等效能力的管理员 Profile，随后以同一身份完成准备、部署、控制库相关 AWS 管理和删除。工具不检查某一托管策略的名称来推断实际权限。新安装的 CloudFormation 请求省略 RoleARN，直接使用调用者的会话；roles.platform 与 roles.cell 可以省略。已绑定服务角色的旧栈依法继续使用原 RoleARN，逐栈核对物理 ID、角色 ARN、RoleId 和实际信任。旧栈发布 Web 时仅核对必要的 ECS PassRole，其他服务授权由真实变更执行确认。没有自动为管理员或历史服务角色添加策略、边界或 AdministratorAccess。

运行身份继续分离。准备工具为本环境专用 ECS Web 执行角色生成精确 ECR 拉取、固定 Secret 版本及必要 KMS 解密权限，包含经独立回读的 RDS CA Secret。运行角色保留独立权限边界及实际策略回读。共享执行角色仅核对实际权限，不自动改写其授权。未安装环境若发现旧共享角色缺少本次固定资源访问，预览可选择单独的专用 Web 执行角色，审批后创建或复用，旧角色及策略保留。新 CA 动态 ARN 在创建和独立回读后绑定到批准的逻辑资源；若已绑定的共享角色无法读取该 CA，保留已创建资源并报告。平台 Web 应用角色、租户 API 执行和应用角色及开通专用服务角色继续沿用原运行身份、归属门禁和每租户受限策略。部署管理员凭据不会进入任务、配置或日志。如新增控制库或 Stripe 固定版本材料，使用相同 Profile 重新预览和执行 foundation:prepare，自动更新工具独占 Web 运行策略，既有运行角色与基础资源继续使用。

准备预览有阻塞时返回非零退出状态，输出问题及解决办法，不提供 apply 命令。缺少 target.json 时，foundation:config 会检查准备计划及回执并解释未完成原因。实际 AWS 请求失败会记录服务动作、准确资源、执行身份和本轮已确认或待回读的操作。限流及暂时不可用的读取有限重试；写入未确认时保留原 journal，先独立回读，同一批次仅重试已明确被拒绝的相同请求。已建资源可能持续计费，部署失败不会调用整套删除。

需要操作者完成的外部事项包括首次 AWS 登录、已有权限授权、域名所有权和外部 DNS 委派／CNAME，以及后续的 GitHub 发布环境人工批准、固定镜像摘要和第三方业务凭据。准备完成前不调用发布工作流，也不写入租户开通配置。

此前部署工具资源复用与费用优化通过 179 项定向离线测试。原 v8 计划历史记录中的 52 项平台服务角色模拟阻塞，本轮按实际新安装取消该角色路径；现行准备计划格式为 v9。真实旧材料和回执均保留，实际运行新版预览仍待授权。单管理员架构本轮 245 次离线回归通过、0 失败（含复验重叠）。 [本轮验收与命令](../outputs/platform-single-admin-deploy/verification.md) · [历史复用验收](../outputs/platform-foundation-legacy-iam/offline-acceptance.md)

准备回执已接入整套删除预览。自动创建且仍为空、没有外部发布配置的 ECR 可以通过原删除入口先冻结所有发布写入再按依赖删除，独立回读仓库状态。协调表及操作意图账本在整套删除中仍用于锁，KMS 及别名可能为数据库和备份提供加密，历史服务角色、Web 执行角色及运行权限边界需要核实全部消费者。本版将其逐项保留和列明原因，尚未实现上述保留资源的自动最终退役。外部共享资源继续保留。

租户管理身份使用程序生成的独立 TLS 私钥和证书。两项分别保存为 `management_tls_private_key` 和 `management_tls_certificate`，与业务字段复用同一个租户运行 Secret。ECS 固定到同一版本。平台从受信任的逐单绑定读取证书指纹，在私网 9443 验证证书域名、有效期和已解析的任务地址。托管区和 ACM 用于公网 HTTPS。开通 JWT Secret 保存 `signingPrivateKeyPem` 和 `signingPublicKeyPem`。原 HMAC 派生、`foundation-trust-ca.pem`、`foundation-trust.json` 与 S3 CA 对象版本归入历史记录。 [当前验收进度](saas-first-open-ecs-migration-plan.md#independent-tls-portable-first-open)

### 正式 Web 付款与首开材料

#### 平台 Stripe 独立支付 · 第一阶段应用契约

**第一阶段 SaaS 平台 Stripe 独立支付离线验收通过。** 原始付款事件的类型和载荷摘要修正后，原 157 项和新增 8 项全部通过。加拿大和爱尔兰各完成三单付款与开通、同一订阅连续三次续费及 16 次历史通知重放。当前停在独立审核。 [本轮验收](../outputs/platform-stripe-phase1-event-binding-review/verification.md) · [157 项历史回执](../outputs/platform-stripe-phase1-settlement-review/verification.md) · [原验收](../outputs/platform-stripe-phase1/verification.md)

平台收款、订单履约和租户自己的收款分别授权。已有待付款订阅和续费只依赖平台支付配置及控制库。需要创建租户资源的新购仍在 Checkout 前核对套餐、模板、经核验的发布版本和环境履约准入。签名回调登记付款和待开通，后续审批与 Web 子进程分别执行。支付确认页只读取当前工作区的付款状态。

| 运行变量 | 约束 | 第二阶段注入方式 |
|---|---|---|
| `TECHLONG_PLATFORM_STRIPE_ENABLED` | `true` 明确启用，`false` 明确关闭。省略时沿用已有兼容路径。 | Web 普通环境变量 |
| `TECHLONG_PLATFORM_STRIPE_MODE` | `test` 或 `live` | Web 普通环境变量 |
| `STRIPE_PUBLISHABLE_KEY` | `pk_test_` 或 `pk_live_`，须匹配模式 | 非敏感配置，应用目前无需发送给浏览器 |
| `STRIPE_SECRET_KEY` | `sk_` 或受限 `rk_`，模式必须一致 | 平台 API 密钥专用固定版本 Secret |
| `STRIPE_WEBHOOK_SECRET` | 同一 Stripe 账号和模式下该回调端点的独立 `whsec_` | 平台 Webhook 密钥专用固定版本 Secret |
| `TECHLONG_PLATFORM_INGRESS`、`TECHLONG_PLATFORM_PUBLIC_ORIGIN` | AWS 为 `alb-https-v1` 和本环境 HTTPS 根域名 | 沿用 Web 普通环境变量 |
| `TECHLONG_SAAS_CONTROL_RDS_URL`、`TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB` | 同一私有 `techlong_control`，固定 `verify-full`，Web 和 Webhook 为独立登录角色 | 沿用各自固定版本 Secret，后者保留兼容变量名 |

明确禁用覆盖旧选择。明确启用时新契约优先，与旧专用 Sandbox 收款或不同的兼容凭据冲突时拒绝支付。旧 Node 部署或本地 Workers 未设置新开关时沿用原配置。格式校验通过后仍需对实际 Stripe 账号、Dashboard 模式、API Key 权限和端点签名密钥做独立验收。部署材料只存 ARN、JSON 键名和固定 `VersionId`，所有凭据只进入 Web 服务端。平台支付密钥不交给开通子进程或租户运行 Secret。

第二阶段在同一目标配置接入上表。先确认 `techlong_platform_web_acceptance_v1` 与 `techlong_sandbox_first_purchase_webhook` 登录角色，再从正式控制库初始化或升级入口核对 [0025](../db/postgres-migrations/0025_platform_stripe_billing.sql) 至 [0029](../db/postgres-migrations/0029_stripe_signed_payment_event.sql) 的账本、支付列级权限和实际索引。0026 保留首次购买的唯一订阅绑定和历次续费关联。0027 支持结算确认摘要一次写入。0028 增加原事件类型读取和人工核对字段。0029 增加付款级原始事件绑定，并用调用者权限的入口在原生首购事务内写入。发布新版 Web 前核对这五条迁移的就绪回执。沿用 `platform_first_purchase` 受限函数及发布目录保护新购。Web ECS **执行角色**增加两个平台 Stripe Secret 固定版本的 `GetSecretValue`，继续限定两份控制库登录及区域 CA 的固定版本权限。客户管理 KMS 密钥仅补相应的受限解密。Web **任务角色**沿用现有权限。保留现有 Web 到 `https://api.stripe.com` 的 TLS、目标限制及 Stripe 鉴权。

收到合法首购付款回调但履约绑定暂不可用时，Webhook 返回 503。恢复原环境绑定后可从 Stripe 重送同一事件。续费更新行数或订阅状态不符合订单时，控制库事务回滚，Stripe 可重送。提交应答或订阅周期回读不明确时，先核对相同订单、Checkout Session、PaymentIntent 和实际计费周期。已完成延期的付款重送只确认原结果。旧版有效 AWS 配置仍可完成原限定范围的首次购买及继续付款。独立配置的显式关闭或错误会停止相应在线支付入口。

首次验签付款与事件 ID、事件类型及原始请求字节的 SHA-256 在同一付款事务绑定。结算回读同时检查当前通知和付款引用的原始 Stripe 成功事件、处理状态、订单或 Checkout 归属。不同合法事件 ID 可对应同一笔付款，其各自载荷摘要独立核对。缺失的结算摘要仅在原始证据和实际计费周期相符后写入一次。原生首购在受限数据库调用成功时保存原始绑定，提交后独立回读，重复通知沿用已提交的记录。

订阅暂停、逾期、取消或再次续费后，包含原事件类型和哈希的既有可信确认摘要可支持历史重放。旧付款缺少独立绑定、且只有更早的确认摘要或尚未确认时，需要重送匹配的原始已验签通知才能核对原事件。0029 保留这些历史记录，证据不足时继续保持未确认。

付款备注继续用于展示。已取消或过期的订单或 Checkout 延迟收款，以及付款时订阅变化而无法安全激活的情形，由正式业务分支写入 `stripe_review_reason`。回读同时要求原始事件和付款归属正确。0028 保留原备注和历史付款；旧备注不会自动转换为人工核对状态。普通 Web 角色无法写入人工核对原因或结算确认摘要。

Stripe Dashboard 在当前账号和模式配置 `https://<本环境平台域名>/api/stripe/webhook`。订阅 `checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.async_payment_failed` 和 `checkout.session.expired`。如沿用 `payment_intent.payment_failed`，只有已绑定的相同付款意图可更新订单。独立应用配置不要求租户镜像、开通开关或安装材料，发布及环境绑定仍用于需要租户履约的新购。

以下保留第一阶段之前的部署工具和履约配置记录。 [第二阶段 Stripe 部署操作](#platform-stripe-deployment)

<a id="platform-stripe-deployment"></a>

#### 平台 Stripe 独立支付 · 部署、轮换与停用

**Stripe 第二阶段全部离线验收及独立审核通过。** 旧版开通 Web 接管、支付排空、加拿大模拟升级和爱尔兰模拟新装与整套删除均有本轮回执。真实部署另行授权。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-update-web-guard) · [本轮验收](../outputs/platform-stripe-phase2-update-web-guard/verification.md) · [上一轮验收](../outputs/platform-stripe-phase2-side-review-fixes/verification.md)

在 `mode=update` 下，若平台栈模板同时缺少 `Service` 和 `TaskDefinition`，`foundation:prepare` 仍检查目标集群中的同名 Web 服务，并分别按服务名和 Web 任务定义系列核对运行任务及正在退出的任务。只有查无该服务和未退出任务，才允许按尚未发布 Web 的环境继续。同名服务即使期望副本为零也会阻断，查询权限不足、归属不符或清册仍有后续页时同样停止。预览后出现遗留 Web 时重新核对归属，保留原服务和固定版本权限，完成核对后重新预览。 [本轮审核记录](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-update-web-guard)

已有 Web 启用了租户开通但没有 ECS 任务保护标记时，沿用 `foundation:init` 的预览和批准。控制库事务只锁定旧任务修订的启动权更新，发现仍有已领取且未确认退出的旧子进程即停止。空闲后为准确修订登记启动限制，通过新连接回读后才允许 Web 滚动。旧 Web 至新 Web 完成交接前暂缓实例审批。若回退到该旧修订，旧版仍能处理原有业务和 Stripe 回调，旧版开通启动继续受限。后续按当前实际状态确认原候选或重新预览。

切换前的排空复核使用同一条 SQL 核对控制库和 Web，且 Web 必须回报正在运行的 ECS 任务及任务定义。已付款业务数据和在途事件保留至原入账路径处理完毕。滚动期间只认本次变更集的任务定义，即使其他修订使用相同镜像摘要也不能获得候选就绪证明。

新版 Web 继续使用共享 ALB 原有的 `/api/health`。新版 ECS 检查和发布回读要求 HTTP 200 及 `x-techlong-web-readiness: v1`。新版在返回就绪前核对控制库身份与只读权限。Stripe 启用时还核对模式、凭据格式和 Webhook 数据库身份，并执行必要的只读查询。配置错误、数据库故障或查询超时返回 503。关闭 Stripe 时仍检查控制库。排空时原 Webhook 继续可用。旧任务继续沿用同一路径及原版实现。

`foundation:prepare` 预览和执行都会核对实际平台栈、Cell 栈和 Web 绑定。旧 `install` 材料遇到已存在的目标栈、Web 服务或遗留任务时停止。已有平台使用实际栈 ID 和 `update` 材料。已批准的首次部署中断时沿用原 `deploy.mjs` 部署清单恢复。

在 Stripe Dashboard 选择本环境的测试或正式账号。在 API keys 页面取得对应的 `pk_test_` 或 `pk_live_` 公钥，以及 `sk_` 或有 Checkout 所需权限的 `rk_` 私钥。在 Workbench 的 Webhooks 页面为同一账号和模式登记 `https://<平台域名>/api/stripe/webhook`，选中以下五种事件，再私下取得该端点独立的 `whsec_` 密钥。

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `payment_intent.payment_failed`
- `checkout.session.expired`

在环境的 `target.json` 顶层填写 Stripe 选项。只需维护 `enabled`、`mode`、`publishableKey`。配置工具回填两个 ARN、各自的 JSON 键和固定 `VersionId`。新环境省略 `stripe` 时保留人工付款。旧部署没有顶层配置时沿用原 `firstOpen.stripe` 的能力。转换时先备份旧材料，再移除旧平台支付 Pin。租户工作负载仍从 `firstOpen.stripePublishableKey` 取得其独立的公开集成键，私密收款材料继续走原租户授权。无首购履约配置的环境可以支付已有订阅及续费，新购在收款前返回履约缺项。

```json
{
  "stripe": { "enabled": true, "mode": "test", "publishableKey": "pk_test_REPLACE_WITH_YOUR_PUBLIC_KEY" }
}
```

从仓库根目录运行下面的 PowerShell 命令。每个 `apply` 使用对应预览的批准摘要。仅在需要创建新 Secret 或轮换时，脚本才在终端读取私密输入，先按提示输入 API 密钥，再在需要时输入端点密钥。可以按 Esc 取消输入。预览无需输入。现有、匹配的固定版本直接复用。

```powershell
$Materials = (Resolve-Path .\aws_deploy_materials).Path
$Profile = 'techlong-sandbox-user'
$Ops = '.\ops\platform-hosting-deploy-v1'
$Evidence = Join-Path $Materials 'evidence'
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile"
$PrepareApproval = Read-Host 'Approved foundation:prepare digest'
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --apply --approve "$PrepareApproval"
```

首次安装按[基础设施命令](#50-目标配置部署和删除)生成 `deploy.json` 并部署基础设施。已有环境沿用匹配的基础设施及原始回执。需要新建或更新控制库材料时运行以下命令束，已有 0029 就绪回执、数据库和运行角色均匹配时，密钥同模式轮换可复用这些材料。暂时只有旧版就绪回执时，用 `foundation:init` 核对账本及缺失的 `0025–0029` 迁移。从原获准的 VPC 私网位置独立回读。No-op 不重复写入数据库。

```powershell
npm.cmd run foundation:control -- "$Materials" --profile "$Profile"
$ControlApproval = Read-Host 'Approved foundation:control digest'
npm.cmd run foundation:control -- "$Materials" --profile "$Profile" --apply --approve "$ControlApproval"
npm.cmd run foundation:init -- "$Materials" --profile "$Profile"
$InitApproval = Read-Host 'Approved foundation:init digest'
npm.cmd run foundation:init -- "$Materials" --profile "$Profile" --apply --approve "$InitApproval"
```

**0029 权限验收失败后的重新预览。** 已有环境的 Stripe Secret、`deploy-control.json` 和目标仍然有效时，从上面命令块的 `foundation:init` 预览开始。工具会核对原批次、两次任务回执及清理状态。若原任务在 `CONTROL_STRIPE_SIGNED_EVENT_ACL` 失败，恢复任务以 `CONTROL_INIT_RECOVERY_READ_ONLY` 确认写入为零，且两次任务均已清理，工具归档原计划并返回新的 `approval` 和 `plan.previousRolledBackApproval`。用新的摘要确认本次执行。保留原计划的历史副本、原 journal 和回执。其他结果未确认的批次仍返回 `CONTROL_INIT_RESUME_REQUIRED`。

获批执行在同一数据库事务内转换已核实的旧版 Web 整表 `SELECT`，授予账单和订单所需的 17 项列级 `SELECT`，再执行缺失迁移及权限验收。`CONTROL_WEB_PAYMENT_ACL_DRIFT` 表示付款表归属、Web 授权来源、角色成员关系或列级授权与预期不符。先核对实际权限来源。等待 `CONTROL_READY_INDEPENDENTLY_VERIFIED` 和 `webDeploymentAllowed: true`，再运行下面的 Web 配置生成与发布预览。Web 发布使用自己的计划和批准摘要。

**已部署环境追加后台权限及审核修正。** 获得现场授权后用现有材料和 Profile。从 0029 追加 0030 和 0031，已有原 0030 的环境仅追加 0031。`deploy-control.json`、RDS 绑定、运行角色及固定 Secret 版本均适用时，直接从上方的 `foundation:init` 预览开始。核对新增迁移、实际栈和数据库后，使用本次 `approval` 执行。保留历史审批、业务数据和运行角色密码。

继续生成 Web 配置前，在 `control-readiness.json` 核对 `initialization.webDeploymentAllowed` 为 `true`，`evidence.controlLedgerVersion` 为 `0031_platform_web_administration_review.sql`，以及 `evidence.webAdminAclSha256` 和 `evidence.controlLedgerSha256` 均存在。工具会按当前授权、保护触发器、函数、迁移账本及目标绑定重新核对摘要。`PLATFORM_PERMANENT_CONTROL_ADMIN_ACL_READINESS` 表示权限或账本证据不适用于本次发布。保留原计划和回执，按下节的状态表区分已完成、回滚和待独立回读，再生成 Web 配置和计划。 [0031 现场流程](#existing-control-upgrade-0031)

控制库初始化核对数据库目录中的有效权限和触发器，Web 配置及发布预览核对回执与当前权限契约的匹配。第二轮离线复验覆盖八张受保护表的实际写入，以及权益 UPSERT 的 INSERT、UPDATE、表达式读取和冲突更新两阶段。租户激活后在新连接联合回读权益、订阅、实例、作业和激活完成记录。业务开通由已激活的实例确认，首购权益状态沿用原流程。 [第二轮验收](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-2)

第三轮离线回归以 `foundation:init` 的成功目录和就绪回执作为 C07/C08 对照，保留 0026 的付款快照列授权。权益写入替身在行匹配前核对 UPSERT 的完整条件及冲突目标读取权限，并按主键、工作区与产品组合、非空实例检查唯一性。激活后的 B15 独立回读核对两个范围内的完整权益集合，额外记录即使缺少关联对象也会触发失败。369 项离线验收通过，该轮问题已核销。 [第三轮验收与证据](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-3)

最后一项 P2 复用正式 PostgreSQL 列定义，在权限与执行前拒绝不存在的字段，同时保留缺权限拒绝及合法 NULL。主线程原 369 项和新增 32 项全部通过，用户确认侧线程最终独立审核通过。实际 AWS 控制库升级须另行批准。 [字段专项与审核结案](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-4)

`foundation:init` 将迁移和核验代码打包给临时工作程序，可使用已确认的 Web 镜像。应用修订随独立核验的固定镜像发布。过期验收会话、实际协调锁以及内部验收套餐分别按下节判断。 [0031 现场流程](#existing-control-upgrade-0031)

用准备就绪的固定 ECR 镜像、控制库回执和两项 Secret 固定版本发布 Web。命令返回实际的配置、计划路径和预览摘要。已有同范围文件时，工具自动为不同内容分配新路径。`foundation:stripe-status` 支持附加 `--json`，输出已部署 Web、固定版本和控制库回执状态。Stripe API、真实投递及当前数据库状态分别标示为 `NOT_TESTED`，可用性待现场验证。

```powershell
$Built = npm.cmd run --silent foundation:config -- "$Materials" --web | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Web 配置生成失败' }
$WebConfig = $Built.output
$Preview = node --experimental-strip-types "$Ops/deploy.mjs" plan --config "$WebConfig" --profile "$Profile" --out (Join-Path $Materials 'web.plan.json') | ConvertFrom-Json
$Preview.manifest.details | ConvertTo-Json -Depth 16
if ($LASTEXITCODE -ne 0 -or $Preview.manifest.details.blocked) { throw 'Web 预览存在阻断项' }
$WebPlan = $Preview.output
$Preview.sha256
$WebApproval = Read-Host 'Approved Web deployment digest'
node --experimental-strip-types "$Ops/deploy.mjs" apply --config "$WebConfig" --profile "$Profile" --plan "$WebPlan" --approve "$WebApproval" --evidence "$Evidence"
npm.cmd run foundation:stripe-status -- "$Materials" --profile "$Profile"
```

<a id="existing-control-upgrade-0031"></a>

#### 已有 SaaS 平台控制库增量升级至 0031

Sandbox 本次目标是加拿大中部的 `techlong_control` 及 `console.sandbox.techlong.cloud`。实际账本、身份和资源归属以获准后的回读为准。离线验收及独立审核已结案，现场升级待批。T4.2 已收尾，T4.3 正式切换继续暂停。

| 交付范围 | 执行路径 |
|---|---|
| 仅升级数据库权限 | 沿用匹配的 `mode=update`、平台和 Cell 栈物理 ID、`deploy-control.json`、控制准备及旧就绪证据。直接 `foundation:init` 预览与获批执行。已有可用固定 ECR 镜像可承载迁移。跳过 `foundation:prepare`、`foundation:control`、`foundation:config`、Git 提交和 Web 发布 |
| 只发布应用代码 | 先确认现场已经达到 0031 且有同范围、同账本、同权限契约的就绪回执。核验包含应用修复的提交和 ECR 镜像，补读发布回执，离线生成 Web 配置，单独预览和发布。已有有效回执且目录状态正常时复用数据库就绪证据 |
| 数据库和应用都升级 | 先令控制库通过 0031 独立回读，再按照另批批准发布应用镜像及 Web。已有包含精确批准提交和本轮代码的镜像时，复用其固定摘要，省去重复构建和推送 |

现有 `foundation:prepare` 管理共享基础资源、Stripe 材料及相应权限。现有 `foundation:control` 生成 `deploy-control.json`，核对托管控制库、固定 Secret 版本、原基础设施证据和本地版本。仅当这些前置材料缺失、实际绑定漂移或获批范围包含变更时，才重回对应入口单独预览。缺少历史证据时先找回原批准材料。单独运行 `foundation:config` 不能补造控制准备证据。 [基础准备](../ops/platform-hosting-deploy-v1/prepare-foundation.mjs) · [控制准备](../ops/platform-hosting-deploy-v1/prepare-foundation-control.mjs) · [现有目标核对](../ops/platform-hosting-deploy-v1/control-init-cloud.mjs)

##### 1. 本地预检

在 Windows PowerShell 从仓库根目录执行。以下命令只读取本地版本、迁移文件、材料文件名及历史清单。迁移哈希不符、关键文件缺失、历史清单绑定不唯一时，停在这里。目录名称存在仅证明材料存在，云端绑定仍由预览核对。可安全重复。

```powershell
Set-Location -LiteralPath 'E:\NodejsProject\TechlongSoftware'
$Materials = 'E:\NodejsProject\TechlongSoftware\aws_deploy_materials'
$Ops = Join-Path $PWD.Path 'ops\platform-hosting-deploy-v1'
$Profile = 'techlong-sandbox-user'
$Region = 'ca-central-1'
$Account = '402010193138'
$Repository = 'techlong-sandbox-platform-web'
$PlatformUrl = 'https://console.sandbox.techlong.cloud'

node --version
git rev-parse HEAD
git status --short
$MigrationHashes = @{
  '0030_platform_web_administration.sql' = 'c5d9db8ec5e2aba364f3a2f08ffdfc198eb8f20fff43d526212e68b121a86e2e'
  '0031_platform_web_administration_review.sql' = 'dc1dab644fda75f372055f9cb7438cbeb921e53f9125cd87f627199fc12bf678'
}
foreach ($Migration in $MigrationHashes.Keys) {
  $Observed = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path 'db\postgres-migrations' $Migration)).Hash.ToLowerInvariant()
  if ($Observed -ne $MigrationHashes[$Migration]) { throw "Migration checksum mismatch: $Migration" }
}
foreach ($Name in @('target.json','deploy-control.json','foundation-control.receipt.json','control-readiness.json')) {
  if (!(Test-Path -LiteralPath (Join-Path $Materials $Name) -PathType Leaf)) { throw "Control material missing: $Name" }
}
node --experimental-strip-types "$Ops\deploy.mjs" history "$Materials"
```

`history` 返回 `VERIFIED_HISTORY` 时可追溯上一份成功版本，`liveStatus` 仍是 `UNVERIFIED`。`UNVERIFIED` 或无当前历史引用时核对原成功配置、计划及回执能否由工具按实际范围接管。保留旧计划、版本和 journal。若部署前发现已审源码发生变化，先确认准确差异和迁移包来源。

##### 2. 身份和只读元数据预览

获批后才在同一 PowerShell 运行。登录已有效时从 STS 开始。核对 `Account`、实际 ARN 和主体 ID 与 `target.json` 的执行身份及获批范围一致。Profile 选择本机登录，区域由目标配置约束，STS 显式传同一地区。预览在 AWS 只读，同时在本地保存 `foundation-init.plan.json`，必要时归档已有计划和成功版本。预览不会读取私网 SQL 或 Secret 值。

```powershell
aws login --profile "$Profile" --region "$Region"
aws sts get-caller-identity --profile "$Profile" --region "$Region" --query '{Account:Account,Arn:Arn,UserId:UserId}' --output json --no-cli-pager
npm.cmd run foundation:init -- "$Materials" --profile "$Profile"
```

成功为 `CONTROL_INIT_PLAN`，记录新 `approval`、`plan.live`、`plannedResources`、`iam`、`networkChange` 及成本。计划有效期四小时。核对目标栈、RDS 物理身份、已存在的运行角色/Secret 版本、ECR 载体、协调表及待允许的临时写入。计划列出的 `live.ledger` 是包内预期账本。`databaseState=AWAITING_PRIVATE_READ_ONLY_CATALOG` 表示实际账本仍待读取。批准只读预览后可重跑预览，重生成即使用新摘要。若返回 `CONTROL_INIT_RESUME_REQUIRED`，先按第 4 步处理原批次。开通启用时同时验证既有租户镜像和发布证据。过期租户发布证据只有在实际目录已登记且核验相符时可复用，出现相应 gate 停止核对。

配置已有固定 `release.image` 时，工具核对该镜像和提交标签。配置无固定发布镜像时会选符合条件的最新候选，最终以 `plan.live.image` 为准。若需明确沿用某一旧载体，把经获准回读的完整 ECR 摘要填入 `$WorkerImage`，预览可加 `--image`。它必须与现有显式发布绑定相容；`--apply` 禁带 `--image`。

```powershell
$WorkerImage = Read-Host 'Approved existing ECR image URI with @sha256 digest'
npm.cmd run foundation:init -- "$Materials" --profile "$Profile" --image "$WorkerImage"
```

##### 3. 执行兼容迁移

用户批准本次摘要后，在原目录用同一 Profile 执行。此命令可以产生预览所列临时 AWS 写入，并在符合条件时写入控制库。私人账本由一次短时 Fargate 任务先以只读事务读取。正式链路为 `control-init-bootstrap.mjs` → `control-init-worker.mjs` → `prepare-platform-control.mjs`。本机打包并固定工作器、正式 SQL、0030/0031 及校验代码，临时任务从既有协调表取包，由合格固定镜像提供 Node、数据库驱动及运行依赖。数据库权限升级无需等待新的 Git 提交、推送或镜像。 [打包](../ops/platform-hosting-deploy-v1/control-init-package.mjs) · [任务执行](../ops/platform-hosting-deploy-v1/control-init-worker.mjs) · [迁移事务](../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs)

```powershell
$InitApproval = Read-Host 'Approved SHA-256 from this CONTROL_INIT_PLAN'
npm.cmd run foundation:init -- "$Materials" --profile "$Profile" --apply --approve "$InitApproval"
```

| 私网实际读回状态 | 工具行为及现场判断 |
|---|---|
| 已应用至 0029 | 已有库走 `verify` 路径，在同一个受锁事务追加 0030 与 0031，写入对应账本，核对历史权益和权限。之后以新连接独立回读 |
| 已应用原 0030 | 核对顺序和已应用摘要，只追加 0031 |
| 已应用 0031 且契约相符 | 独立回读并签发就绪证明。没有其他批准内的兼容差异时 SQL 写入为零，初始化 CLI 返回 `CONTROL_READY_INDEPENDENTLY_VERIFIED`。Web 同版结果另用 `ALREADY_READY` |
| 0031 已提交，结果回包丢失 | 原批次使用同一 journal 的已保存证明和只读恢复核对状态。第二次任务禁止 SQL 写入。保留后续签发回执的证据 |
| 账本顺序、哈希、库 OID 或角色/权限/触发器意外不符 | 停在对应 gate，保留输出及历史记录。确认具体差异后另审。已有库继续要求同一物理数据库 |
| 历史权益不一致 | `PLATFORM_ENTITLEMENT_SCOPE_DRIFT` 阻断事务。只读核对订阅、实例及工作区/产品范围后再另审。现有客户行保留 |

`foundation:init` 的兼容事务也能收束实际发现的待升级开通目录、受限支付权限和已识别旧 Web 开通栅栏。若需将批准严格限于 0030/0031 两条 SQL，元数据预览尚不足以排除其他兼容变更。先从已有获准 VPC 私网来源对同一 `deploy-control.json` 执行只读 `prepare-platform-control.mjs plan`，另存计划并核对 `catalog`、`legacyOpeningSource` 及 `stripeDrain`。本机 PowerShell 缺少私网连通时，按批准范围建立可回读的私网来源。普通 `foundation:init --apply` 在同一任务内先读再处理，CLI 没有预览单独 Fargate SQL 目录的选项。只有批准覆盖相应实际差异才执行。既有环境 `deploy-control.json` 和就绪证明通过绑定时，初始化空库分支会被挡住。

```powershell
# 仅在获准且能连接同一私网 RDS 的 Windows 执行位置运行
$CatalogPlan = Join-Path $Materials ('control-catalog.0031.' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
node --experimental-strip-types "$Ops\prepare-platform-control.mjs" plan --config "$Materials\deploy-control.json" --profile "$Profile" --out "$CatalogPlan"
```

这一私网 plan 读取固定管理员材料并在新连接执行 SQL 只读事务，可另存本地回执，不发出数据库维护写入。完整流程保护同一个共享 RDS、业务数据和登录、支付、租户、发布目录及已成功部署记录。沿用现有 Stripe Secret、控制库登录 Secret、RDS CA、VPC、ALB 和常驻 ECS。兼容 SQL 对指定角色、触发器和账本进行最小差异升级。禁止以重新初始化、导入、清空、重置密码、整套删除或自动数据纠正作为恢复手段。

##### 4. 结果、续跑及临时资源核销

按 `foundation-init.<本次摘要>.journal.json` 和返回的 `evidence` 看最后确认点。只查看 `outcome`、`code`、`failure`、`pending`、`databaseReady`、`cleanupComplete`、`webDeploymentAllowed` 及原任务绑定，保留初次 `-result.json` 和后续 `-current.json`。出现异常时先看这些字段，勿仅凭任务定义仍在删除推断 SQL 成败。

| 输出或现场状态 | 下一步 |
|---|---|
| `CONTROL_READY_INDEPENDENTLY_VERIFIED` | `databaseReady=true`、`cleanupComplete=true`、`webDeploymentAllowed=true`，检查新回执及发布绑定。只升级数据库时到此完成 |
| `CONTROL_READY_TASK_DEFINITION_DELETE_PENDING` | 原任务已停止、exit 0、独立 SQL 回读已通过，其余临时资源已核销，唯一剩余项是同一任务定义已经进入 `DELETE_IN_PROGRESS`。可以用同一 apply 或 Web plan 的 `reconcileControlInit` 独立复核这条尾项。以 `webDeploymentAllowed=true` 和对应的同批回执为准。定义状态本身不证明数据库就绪 |
| `CONTROL_INIT_CLEANUP_PENDING` 或未完成 journal | 相同目录、原 Profile 与本批原摘要重跑第 3 步。工具读既有任务和写入意图，再完成其清理。若结果未知，先读原 journal，不开新迁移。只有定义删除的上述已核实特例允许继续 Web |
| `CONTROL_INIT_READ_ONLY_RECOVERY_REQUIRED` | 主任务已停并清理，仍需独立 SQL 回读。原有效计划、身份和固定材料仍满足时，使用同一 apply 接续其唯一一次只读任务。过期、来源变化或恢复额度已用完时停在独立私网回读安排，单独批准所需的只读来源和资源 |
| `CONTROL_INIT_DATABASE_RESULT_UNCONFIRMED` | 保留原计划、journal 和证据，独立核对库 OID、实际账本及等待项。已完成 journal 的同一 apply 可能只返回原结果，不能用反复执行当作新读回。若落在代码支持的明确回滚形态且两次任务均核销，重新预览会归档原计划并生成新摘要 |
| `CONTROL_INIT_FAILED_CLEANED`／权限门禁失败 | 已确认清理且不存在未核实写入时，先纠正明确的前置问题，再生成新预览和批准。遇 `CONTROL_ADMIN_ACL_READBACK`、`CONTROL_ADMIN_ACL_GUARD` 或权益归属错误时，先读回并报告实际差异 |
| 已提交、`control-readiness.json` 缺失 | 若 journal 尚可续跑且保存了成功的同批 SQL 证明，用原批准走回执和清理收尾。已完成 journal 的补发要求原就绪回执及 SQL 证据匹配。缺原回执时先恢复可验证的原归档，或另批从原受信私网来源只读核对并重新签证。已有成功部署缺少就绪证据时，新 init 预览可能以 `DEPLOYMENT_INCREMENTAL_CONTROL_READY_RECEIPT_REQUIRED` 停止 |
| `ALREADY_READY` | 这是 Web 部署路径同版确认结果。检查输出中的 ECS/ECR、网站及控制记录回读，不重复发布 |

每次任务占一个临时 Fargate 任务定义、任务、专用安全组、其托管 ENI 和临时公网 IPv4，复用同一 VPC、既有应用公网子网和 ECS 集群。任务无入站和端口映射，出站仅 TCP 443 与目标 RDS 安全组 TCP 5432。RDS 临时允许该组一条 5432 入站。两套有操作标签的临时 IAM 角色分别负责拉取及限项读写，使用固定版本 Secret 与必要的受限 KMS。任务在内存读取证书和数据库凭据，保留 RDS TLS 主机名与 CA 验证。协调表仅新增本次传输项及条件所有权锁，现有表保持。无新增 CloudWatch 日志组，任务退出码、SQL 只读计划、写入意图、结果和清理状态由 DynamoDB 交换及本地 journal/回执保存。清理先撤 RDS 入站，再确认任务停止、ENI 和公网地址释放、删除专用组、任务定义、角色与传输项，条件释放本批锁。状态异常时将未核销项目留给同批处理。 [临时资源与核销实现](../ops/platform-hosting-deploy-v1/control-init-cloud.mjs) · [状态及续跑实现](../ops/platform-hosting-deploy-v1/prepare-foundation-init.mjs)

##### 5. 独立验证 0031 就绪

优先使用已获批执行中自动完成的新连接回读。它核对同一库 OID、账本 SHA-256、正式有效授权集合（含 `plans.status`、`plans.updated_at` UPDATE 及越权/PUBLIC 授权）、Web 与 Webhook 各自登录、八张表的保护触发器、函数安全属性和权益历史范围，以及原控制库合成记录、业务 schema 和相关部署绑定。以下命令在本机核对同批回执的非凭据字段，不联网，也可重复。查看指定的早期只读回执来判断迁移前的实际版本；`ledger` 目标列表不能替代实际已应用条目。

```powershell
$Ready = Get-Content -Raw -LiteralPath "$Materials\control-readiness.json" | ConvertFrom-Json
if ($Ready.initialization.approval -ne $InitApproval -or $Ready.initialization.webDeploymentAllowed -ne $true -or
    $Ready.evidence.controlLedgerVersion -ne '0031_platform_web_administration_review.sql' -or
    $Ready.evidence.controlLedgerSha256 -notmatch '^[a-f0-9]{64}$' -or
    $Ready.evidence.webAdminAclSha256 -notmatch '^[a-f0-9]{64}$') { throw '0031 readiness evidence is incomplete' }
$Ready.evidence | Select-Object controlLedgerVersion,controlLedgerSha256,webAdminAclSha256
```

自动回读覆盖数据库目录和指定的合成记录。若获批还需要核对迁移前后客户数据量，从同一私网只读入口保留无正文的行数对照。对活跃业务的计数差异按同期正常业务写入解释，并核对原迁移事务的实际写入范围。以下为可选只读核对，密码由正式运行位置私下提供。 [权限及回执核验](../ops/platform-hosting-deploy-v1/permanent-admin-acl.mjs) · [Web 门禁](../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs)

```sql
BEGIN READ ONLY;
SELECT current_database() AS db, current_user AS role,
       current_setting('transaction_read_only') AS read_only;
SELECT filename, checksum
FROM public.schema_migrations
WHERE filename IN ('0030_platform_web_administration.sql', '0031_platform_web_administration_review.sql')
ORDER BY filename;
SELECT has_column_privilege('techlong_platform_web_acceptance_v1', 'public.plans', 'status', 'UPDATE') AS plans_status_update,
       has_column_privilege('techlong_platform_web_acceptance_v1', 'public.plans', 'updated_at', 'UPDATE') AS plans_updated_at_update;
SELECT 'users' AS relation, count(*) FROM public.users
UNION ALL SELECT 'user_credentials', count(*) FROM public.user_credentials
UNION ALL SELECT 'workspaces', count(*) FROM public.workspaces
UNION ALL SELECT 'workspace_members', count(*) FROM public.workspace_members
UNION ALL SELECT 'products', count(*) FROM public.products
UNION ALL SELECT 'plans', count(*) FROM public.plans
UNION ALL SELECT 'app_instance_templates', count(*) FROM public.app_instance_templates
UNION ALL SELECT 'subscriptions', count(*) FROM public.subscriptions
UNION ALL SELECT 'payment_records', count(*) FROM public.payment_records
UNION ALL SELECT 'payment_webhook_events', count(*) FROM public.payment_webhook_events
UNION ALL SELECT 'subscription_purchase_orders', count(*) FROM public.subscription_purchase_orders
UNION ALL SELECT 'app_instances', count(*) FROM public.app_instances
UNION ALL SELECT 'workspace_product_entitlements', count(*) FROM public.workspace_product_entitlements;
ROLLBACK;
```

##### 6. 另行批准的 Web 更新

应用层修改包括后台邀请和管理、凭据写入处理、账单与实例维护。要交付这些代码，需要包含它们的镜像。本机的未提交修改不随当前 HEAD 发布。第一步确认同版 0031 实际就绪。从已批准、含所需应用改动的提交取完整 40 位 `sourceCommit`，在受保护的发布分支推送。工作流只由分支 push 触发，默认 `main` 取决于 `ECR_RELEASE_BRANCH`，按 `GITHUB_SHA` 构建。用户亲自批准配置的 GitHub environment，核对发布模式和对应 Run ID。Git 提交、推送和 ECR 发布各按确认范围进行。现存完全匹配的已发布摘要可直接用。 [ECR 工作流](../.github/workflows/platform-ecr-release.yml)

```powershell
# 镜像尚未发布时，先完成另行批准的审查范围提交
$SourceCommit = (git rev-parse --verify HEAD).Trim()
git show --stat --oneline "$SourceCommit"
```

只在分支确认为 `main`、本机 `main` 指向审核后的提交且推送已获批时运行。推送会触发工作流，用户在对应环境批准。

```powershell
git push origin main
```

工作流发布完成后，用实际 Run ID 回读镜像标签与摘要。若直接复用已发布镜像，将 `$SourceCommit` 设为其审核通过的完整提交。

```powershell
$RunId = Read-Host 'Successful GitHub Actions run ID'
$ReleaseTag = "sha-$SourceCommit-$RunId"
$ImageDigest = (aws ecr describe-images --registry-id "$Account" --repository-name "$Repository" --image-ids "imageTag=$ReleaseTag" --profile "$Profile" --region "$Region" --query 'imageDetails[0].imageDigest' --output text --no-cli-pager).Trim()
if ($ImageDigest -notmatch '^sha256:[a-f0-9]{64}$') { throw 'ECR digest not confirmed' }
$ImageUri = "$Account.dkr.ecr.$Region.amazonaws.com/$Repository@$ImageDigest"
Write-Output "release.image=$ImageUri"
Write-Output "release.sourceCommit=$SourceCommit"
```

获准后备份原目标文件，仅更新实际材料目录 `target.json` 的 `release.image` 与 `release.sourceCommit`。保留栈物理 ID、身份、VPC、域名、RDS、Stripe 配置、Secret 固定版本和租户绑定。保持 `deploy-control.json` 对已完成数据库计划的原绑定。用**刚完成的同范围 0031 批次**的 `$InitApproval` 回读新 ECR 摘要并补发 `foundation-web-release.receipt.json`。`--apply` 走已完成 journal 的发布补件分支，此处只读 ECR 并写本地回执。该分支依赖已成功的 SQL 计划及结果、就绪回执和历史配置一致。保留原 Web、历史计划和旧镜像。

```powershell
$ReleaseStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (Test-Path -LiteralPath "$Materials\target.before-web-0031.$ReleaseStamp.json") { throw 'Release backup already exists' }
Copy-Item -LiteralPath "$Materials\target.json" -Destination "$Materials\target.before-web-0031.$ReleaseStamp.json"
notepad.exe "$Materials\target.json"
```

保存两个 `release` 字段后，执行发布回执补读、离线配置生成及获批的 Web 只读预览。

```powershell
npm.cmd run foundation:init -- "$Materials" --profile "$Profile" --apply --approve "$InitApproval"
if ($LASTEXITCODE -ne 0) { throw 'Release evidence readback did not complete' }
$RequestedConfig = Join-Path $Materials "deploy-web-0031-$ReleaseStamp.json"
$ConfigJson = npm.cmd run --silent foundation:config -- "$Materials" --web --out "$RequestedConfig"
if ($LASTEXITCODE -ne 0) { throw 'Web config command failed' }
$Compiled = ($ConfigJson -join [Environment]::NewLine) | ConvertFrom-Json
if ($Compiled.outcome -ne 'FOUNDATION_CONFIG_READY') { throw 'Web config was not generated' }
$WebConfig = $Compiled.output
$RequestedPlan = Join-Path $Materials "web.plan.0031.$ReleaseStamp.json"
$PlanJson = node --experimental-strip-types "$Ops\deploy.mjs" plan --config "$WebConfig" --profile "$Profile" --out "$RequestedPlan"
if ($LASTEXITCODE -ne 0) { throw 'Web preview command failed' }
$Preview = ($PlanJson -join [Environment]::NewLine) | ConvertFrom-Json
if ($Preview.manifest.details.blocked -or !$Preview.manifest.details.web -or $Preview.manifest.details.foundation.action -ne 'noop') {
  throw 'Preview does not confirm an isolated Web release'
}
$WebPlan = $Preview.output
$Preview.manifest.details | Select-Object blocked,deploymentMode,resources,blockers
$Preview.sha256
```

仅在该 Web 预览及资源差异已批准后执行。

```powershell
$ApprovedWeb = Read-Host 'Approved SHA-256 from this Web preview'
if ($ApprovedWeb -ne $Preview.sha256) { throw 'Web approval digest mismatch' }
$WebEvidence = Join-Path $Materials "web-evidence-0031-$ReleaseStamp"
node --experimental-strip-types "$Ops\deploy.mjs" apply --config "$WebConfig" --profile "$Profile" --plan "$WebPlan" --approve "$ApprovedWeb" --evidence "$WebEvidence"
```

`foundation:config --web` 离线编译，并返回实际的隔离输出路径。`deploy.mjs plan` 仅读云端状态并保存本地计划；使用实际 `output`，重复预览生成新的计划和摘要。检查平台基础设施和 Cell 为 `NO_CHANGE`。Web 差异仅允许该批准的任务定义修订、ECS 滚动以及正式模板预览中确属发布范围的 Web 绑定。发现额外 IAM、网络、Secret、RDS 或租户资源变更时停止。执行按实际 CloudFormation 变更集复查拆分范围，最后回读镜像、运行配置、健康、域名与合成订单。`DEPLOYED` 或 `ALREADY_READY` 且独立验收通过才更新成功历史。`ROLLED_BACK` 需要原版独立回读成立，`RESULT_UNCONFIRMED` 沿用原 Web config、plan、摘要和证据目录继续确认。失败时保留用户与租户数据及上一份成功记录。 [版本化配置](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [Web 发布与回读](../ops/platform-hosting-deploy-v1/permanent-deploy.mjs)

##### 7. 现场功能验收

在同一平台域名核对旧管理员、普通账号、套餐及模板管理、客户和工作区、订阅账单、续费入口、Stripe 状态以及原订单/实例是否可见。匿名健康、只浏览页面、对非授权账号读权限及状态检查属于只读观察。实际登录会生成会话并可能更新登录计数，使用获准测试身份。对“测试套餐1”启用、停用、编辑及恢复原值会修改业务数据，提前记录准确 ID、原值及允许次数。模板、客户和工作区变更、真实付款或续费、租户开通分别明确批准。Stripe 本步骤确认原固定配置，验收真实扣款另行批准。

```powershell
# 获准进行公开健康和平台配置状态核对后
Invoke-WebRequest -Uri "$PlatformUrl/api/health"
npm.cmd run foundation:stripe-status -- "$Materials" --profile "$Profile" --json
```

过期合成验收会话一般不阻止已有库兼容升级，业务验收记录本身仍需存在并相符。Web 发版需要能读回合成订单，提前核对会话。匹配旧 `PENDING` Web 验收锁时，走原计划的 `recover-acceptance` 并确认释放；无该锁仅需续发时，走既有获批私网 `renew-session plan/apply`。实际存在的并行或未决协调锁会阻断相应 apply，先核对持有者与原批准，使用原入口完成恢复。历史锁回执仅供追踪。内部 Deployment acceptance 套餐展示属于独立事项，日常升级保留其已绑定验收记录。 [会话及原锁恢复](#53-准备私有控制库就绪回执)

##### 后续批准批次

| 批次 | 绑定范围和批准内容 | 建议累计窗口及用量 |
|---|---|---|
| 核对和预览 | Sandbox、加拿大中部、同一已核验 Profile 身份和物理环境。批准必要登录续期、STS 复核及 `foundation:init` 的栈、EC2、RDS、ECS、IAM、ECR、DynamoDB 和 Secret 元数据。允许本地计划/历史归档。若要求计划中排除所有其他 SQL 差异，单列既有私网只读目录与读取固定管理员材料的权限 | 20 分钟、累计最多 120 个 AWS 元数据读取；私网来源如需临时资源，另按实际明确范围 |
| 控制库执行、核销和独立确认 | 本次实际 `approval`、两座栈、RDS OID 对应库、同一固定凭据和载体。允许计划中的临时 DynamoDB 项、两临时角色与 inline 权限及 PassRole、专用安全组及一条 RDS 临时规则、Fargate 任务和定义、必要清理与独立回读。首任务最多一次，SQL 结果不明时原计划最多一次只读恢复任务，最多一次批准内兼容 SQL 事务 | 45 分钟和累计最多 700 个必要读取（含轮询、身份和读回）。每任务代码截止 10 分钟，批准摘要 4 小时内有效。源代码的加拿大中部估算为每 2 分钟约 USD 0.00062、每 10 分钟 USD 0.00310，两次各 10 分钟约 USD 0.00620。DynamoDB、Secret/KMS、镜像传输及托管释放延迟另计。全部核销后新增固定月费 USD 0 |
| 应用镜像 | 已审的精确提交、受保护分支和 GitHub environment、固定 ECR 仓库及允许的推送权限。提交、推送与人工发布批准按对应范围执行；已有合格镜像省略构建 | 工作流超时 30 分钟。取回 ECR 摘要及发布回执补读有少量请求和镜像存储用量 |
| Web 预览 | 同一环境的当前 0031 就绪回执、固定 ECR 摘要及 Secret 版本。允许核对目标角色、CloudFormation、ECS、监听器、域名和已有 Web；本地生成候选及批准计划 | 20 分钟及累计最多 250 个元数据读取。只读 AWS、写本地证据 |
| Web 更新和验收 | 实际 Web 审批摘要，一次获批变更集更新，Web 任务定义与服务滚动及读回；只读网站、现有合成订单检查。过期会话续发、测试套餐等实际业务写入单列 | 60 分钟及累计最多 600 个 AWS 必要读取。临时重叠 Web 任务按实际 Fargate 和 IPv4 用量计，原共享资源没有新增固定项 |

上述请求上限是待批的整批审查上限，CLI 没有此数值的统一硬限参数。一次批准内使用同一账户、身份、资源和计划进行复核、凭据续期、轮询、回读及原批次清理。单个 API 的次数归入同一累计额度。超过累计额度或需新资源/新写入时，登记未完成项并补审准确范围。已有临时资源保留原批次清理路径。当前尚未生成任何新执行摘要。

#### 已有环境增量升级和部署历史

保留 `target.json` 的 `mode=update` 和两个 CloudFormation 物理栈 ID。配置工具把 `target.json` 作为目标，把返回的配置 JSON 作为候选。只有实际 Web 镜像、ECS 任务及负载均衡器、域名和控制库记录均独立回读成功时，才推进 `history/current.json`。

已启用独立 Stripe 时，误删顶层 `stripe` 会停止准备和发布。恢复原模式、公钥及原有配置，工具从已确认的运行任务回填未写入的固定 Secret 引用。测试和正式模式之间切换，先排空并发布明确停用的旧模式，再为新模式单独预览。回读和候选冲突时先查明哪个版本在运行。旧权限在两个 Web 版本重叠和批准的回退窗口内保留。

新版常驻 Web 的期望副本数为 1。更新采用最小健康 100%、最大 200%，新任务需通过容器和 ALB 健康检查。发布工具核对实际 ECS 服务参数及旧、新任务的健康和 ALB 状态。开通子进程启动前先取得当前 Web 任务的 ECS 缩容保护，最后一个子进程退出并登记结果后释放。发现旧任务仍受保护，等待该单结束后按原批准计划续跑。若开通在创建变更集期间开始，执行前的第二次回读会阻止变更集生效。旧 Web 开通已启用但缺少保护能力时，工具返回 `WEB_OPENING_TASK_PROTECTION_REQUIRED`。旧版兼容上线前需要独立核定可行的开通入口隔离与在途执行核销方式，平台付款可继续。

上线前需核定指定 Web 任务角色的 `ecs:GetTaskProtection` 与 `ecs:UpdateTaskProtection` 实际授权，以及部署操作员能否只读回查任务保护。模拟滚动验收只证明本机替身所覆盖的调度顺序。实际 Fargate 容量和公网连续可用性需要现场验证。正常期间仍为一个常驻任务，滚动发布时第二个任务的短期 Fargate、IPv4 等用量按实际持续时间计。

首次接管使用旧 Web 配置、准确计划和关联成功回执（含 `WEB_ACCEPTANCE_RECOVERED`）建立历史基线。已编辑的目标文件不会被当作旧版本。历史清单位于 `history/versions/<版本>/manifest.json`，它引用经过 SHA-256 核对的 `history/objects/<摘要>/<文件>`。同一版本复用已有对象，上传到 GitHub 的范围沿用材料目录排除策略。历史缺证或不一致时从原回执恢复材料后重新预览。

| 场景 | 操作和预期 |
|---|---|
| 新账号安装 | 运行本手册第 5.0 至 5.4 节的基础准备、`foundation:config`、基础设施 `deploy.mjs plan/apply`、控制库和上面的 Web 发布命令块。安装计划为 `INSTALL`。 |
| 已有环境启用 Stripe | 填顶层 `stripe`，运行上面的准备、控制库及 Web 三个命令块。检查 `UPDATE` 预览，平台基础、Cell、VPC、ALB、RDS 与租户保持一致。新增两个平台 Secret、执行角色读取调整、缺失迁移与 Web 滚动更新各按实际差异审核。 |
| 更新 Web 镜像 | 顶层 `release.image` 填同一环境 ECR 的完整摘要引用，`release.sourceCommit` 填对应已发布提交。用已有已完成的 `foundation:init --apply --approve "$InitApproval"` 独立回读新发布证明，再执行 Web 命令块。数据库版本和 Secret 不变时可复用。 |
| 只轮换一个 Stripe 密钥 | 执行下文匹配的单一轮换命令、刷新 `foundation:control` 材料、运行 Web 命令块。原 Secret 像其他固定版本一样保留至回退窗口结束。 |
| 只改 Stripe 公开配置 | 更新 `stripe` 中的公开字段并执行上面的准备、控制材料及 Web 命令。模式变化仍按排空步骤操作。 |
| 已有数据库升级 | 绑定完整时从 `foundation:init` 预览开始，旧版账本以获批私网回读判定。仅在前置材料实际缺失或匹配失败时另行预览 `foundation:control`。 [已有控制库升级至 0031](#existing-control-upgrade-0031) |
| 同版本重跑 | 运行上面的 Web 构建、预览及执行。预期 `ALREADY_READY`，仅回读和验收。无需重做基础设施或控制库写入。 |
| 中断续跑 | 对停止的步骤，重复原 `--apply --approve` 命令及其原配置和计划。部署操作重新取得原写入记录时返回 `RESUME`。先回读，再完成未确认步骤。 |
| 发布失败 | `ROLLED_BACK` 要求独立核对旧任务定义、旧镜像和实际站点健康。若为 `RESULT_UNCONFIRMED`，保留原计划和证据，用原 `apply` 继续核对。若唯独原验收会话过期，使用本手册的 `recover-acceptance`。 |

```powershell
node --experimental-strip-types "$Ops/deploy.mjs" history "$Materials"
npm.cmd run foundation:stripe-status -- "$Materials" --profile "$Profile" --json
node --experimental-strip-types "$Ops/delete-platform.mjs" plan "$Materials" --profile "$Profile"
```

`history` 离线回读当前成功版本及历次清单。要核对现场 Web，以 Web 只读预览和状态查询返回的任务、镜像及固定版本为准。整套删除预览另外核对当前资源和归属。云端执行回包丢失后形成的独立验收回执可以证明准确的 Web 模板，栈归属仍由原建栈证据和当前物理绑定确认。升级回填的 AWS 托管 RDS 密钥在清册按同一项保留。

**分别轮换。** 在 Stripe 侧先安排能覆盖滚动发布和回退的重叠期。API 新旧密钥应同时有效。Webhook 在同一个端点安排签名密钥重叠，确保过渡期生成新旧两份签名，事件继续送达该 URL。两项需各自预览和批准。

```powershell
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --rotate-stripe-api
$RotateApiApproval = Read-Host 'Approved API Key rotation digest'
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --rotate-stripe-api --apply --approve "$RotateApiApproval"

npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --rotate-stripe-webhook
$RotateWebhookApproval = Read-Host 'Approved Webhook rotation digest'
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --rotate-stripe-webhook --apply --approve "$RotateWebhookApproval"
```

轮换在原 Secret 暂存候选版本。`stripe.previous` 只保存原固定引用，IAM 同时允许新旧准确版本。等待 Web 发布和实际 Stripe 验收后，可在 Dashboard 停用旧密钥，再从目标配置删除对应 `previous` 项并预览权限收窄。发布失败时先回读 CloudFormation 和实际任务。若需要另行发布旧版本，把该目的的活动 Pin 与 `previous` 中的旧 Pin 互换，重新运行 `foundation:prepare` 和 Web 发布预览，沿用当次原材料及同一镜像。只有旧 Stripe 凭据仍有效时，回退才可恢复支付。

**停用及模式切换。** 保持 `stripe.enabled=true`，先运行以下准备命令。用上文的 `foundation:control` 预览和执行刷新 `deploy-control.json`，再发布排空版 Web。排空停止新建 Checkout，原回调继续使用当前固定密钥。确认 Stripe Dashboard 已无在途付款和投递重试，处理未结订单及需要人工核对的事项，再用刷新后的材料运行 `foundation:init` 取得绑定当前 Web 任务、服务、任务定义及模式的独立零计数回执。超过 15 分钟或实际任务更换后需要重新读回。关闭版 Web 在预览、执行及变更集生效前，用部署验收会话通过当前 Web 再次只读核对在途支付。新验收订单使用人工付款渠道和草稿状态。历史验收订单只有在账号、工作区、订单、关联付款及从未进入 Stripe 的证明全部一致时才从排空计数中排除。真实未完成的订单、Checkout 和回调仍计数。

```powershell
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --drain-stripe
$DrainApproval = Read-Host 'Approved checkout drain digest'
npm.cmd run foundation:prepare -- "$Materials" --profile "$Profile" --drain-stripe --apply --approve "$DrainApproval"
```

排空证据齐备后，将顶层改为 `"stripe": { "enabled": false }`，重新准备并发布关闭版。刷新排空回执后，配置生成分别核对新控制库回执和已有镜像回执。镜像回执继续绑定归档中摘要一致的原控制库证据。历史付款、订阅、回调及两个 Secret 保留。测试和正式之间切换时，先完成原模式的停用，再用目标模式公钥启动另一次预览。不同模式使用各自的两个 Secret 和端点凭据。启用新模式前重新核对控制库就绪。如履约目录之前绑定旧模式，控制库入口在旧模式关闭后更新受限函数并独立回读，保留原业务数据。仅使用旧版配置的环境可以在原模式运行 `--drain-stripe`，由工具登记兼容排空标识并沿用原固定版本。

每个启用模式最多新增两个 Secrets Manager Secret。复用和轮换不新增 Secret，存储按实际保留的 Secret 计费，API 请求及适用的既有客户管理 KMS 请求另计。模式切换期间保留旧模式 Secret 会继续计费。整套删除须单独审批。只有明确由本环境工具创建、归属和实际依赖均已核实的 Secret 才能登记删除，走恢复期。此项无新增 ECS、RDS、网络及其他常驻资源。Stripe 手续费在 AWS 费用之外。

1. 在同一个 `target.json` 的 `firstOpen.stripe` 指定 `secretKey` 和 `webhookSecret`，各用 `arn`、`jsonKey`、`versionId` 引用固定 Secret。`stripePublishableKey` 决定 test 或 live 模式。实际值由 ECS 注入，仅付款专用处理器可读取。Stripe 的回调地址使用本环境公开域名的 `/api/stripe/webhook`。Web 和回调继续使用各自的控制库角色。
2. 将环境租户镜像对应的已封存发布候选放在 `firstOpen.tenantReleaseCandidate`，其仓库与 `firstOpen.tenantImage` 一致。按下文的 `prepare-platform-control.mjs plan/apply` 核对注册表清单，安装并校验控制库发布目录，通过 `registerVerifiedRelease` 登记，再换连接回读。配置 Stripe 时同时核对 `platform_first_purchase` 的受限函数及授权。Web 发布预览使用目录登记摘要、`portablePurchaseSha256` 和首开权限证明。材料不匹配或独立回读缺失时停止。
3. `firstOpen.installation` 只接收环境级版本和授权引用。填写 `baselineVersions`、`control`、`bootstrapLogin`、`bootstrapSeed`、`mediaRoleBoundaryArn`、`tenantExecutionRoleBoundaryArn`、`cleanup` 和 `tenantPayment`。两份 IAM 边界各有固定职责。`tenantPayment` 的测试模式固定本环境获批的测试 Secret，正式模式查询同环境同工作区的有效授权。付款回调登记作业，管理员批准时冻结执行范围，物理绑定由领取后的真实资源回读登记。
4. 保持 `foundation:prepare`、`foundation:config` 和 `deploy.mjs plan/apply` 的材料目录与 Profile 用法。开启自动开通时，控制库入口补齐至 `0024`，已有环境只追加缺失的迁移并保留原校验和。控制库就绪须回读发布目录完整约束、Writer 列级权限和环境对应的 Secret 命名空间。已有 PostgreSQL 16 自动命名约束在结构和语义一致时可直接复用。零客户订单即可安装。Web 发布前按实际 RoleId、信任策略、自建托管策略的默认版本、租户开通专用 CloudFormation 运行角色及两份权限边界回读。缺证或实际策略与候选发生变化时停止发布。Web 任务的受控 IAM 策略由同一生成器拆分，避免超出单文档及角色内联容量。 [IAM 生成器](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) · [本轮检查点](saas-first-open-ecs-migration-plan.md#tenant-opening-separation-section-8-audit-recheck)

**付款草稿恢复。** 已有环境仍通过 `prepare-platform-control.mjs plan/apply` 预览并审定付款目录的增量升级。只有新目录独立回读后签发的 `portablePurchaseSha256` 可用于带草稿恢复的 Web 发布。旧订单及现有权限边界保留。创建或附加失败时，在原草稿十分钟内用同一套餐及配置重新提交。超时、旧草稿缺摘要或凭据与请求发生变化时保留待核对。 [设计与验收](saas-platform-deployment-tenant-opening-separation-change.md#separation-checkout-draft-recovery)

正式租户收款由工作区所有者通过同源 `/api/workspaces/<workspaceId>/tenant-payment-authorization` 查询和确认。批准的账号内凭据管理端先核定租户自己的收款材料和固定版本，发布规定的环境、工作区、所有者、使用模式及版本标签。应用通过确定性名称读取元数据。`POST` 提交本次所有者确认，`DELETE` 携带 `GET` 或 `POST` 返回的 `ETag`。本入口不接收租户提交的 ARN、版本或 Secret 值。 [授权实现](../ops/platform-hosting-v1/tenant-payment-authorization.ts)

已付款但缺授权的实例显示“等待租户收款配置”。工作区所有者补齐后，管理员可继续审批原订单。审批只核对授权元数据并冻结固定版本；子进程读取值和写入前再次核对。授权撤销或变化时停止。只有旧执行明确未启动或已经结束、没有有效租约和资源写入时，才能重新审批原订单。控制库保留旧快照、日志和累计领取次数。已有部分资源时沿原单核销，结果不明确时先读回。 [第 8.2 节](saas-platform-deployment-tenant-opening-separation-change.md#82-缺少租户收款授权时保留原付款订单)

获准后，开通子进程按本环境、工作区及审批时点读取准确的 Secret 版本。它在读取前后和写入租户运行 Secret 前复核授权，失效或版本不符时停止。付款凭据留在子进程和该租户的运行 Secret 中。 [验收与边界](saas-platform-deployment-tenant-opening-separation-change.md#separation-tenant-payment-fixed-version)

删除预览另外盘点平台部署后动态创建的租户工作负载栈、媒体栈和执行角色栈，核对物理 ARN、Cell、实例、部署标记和 CloudFormation 角色。发现本平台仍有归属已核实的租户栈或归属不明的同名前缀资源时，整套删除在首次破坏性写入前停止。具体发现项列入待退役清册。

### 租户管理 TLS 固定版本轮换

部署操作员入口接收现行环境绑定、租户和操作员身份、准确堆栈和 ECS 服务、原始模板 SHA-256、当前 Secret ARN／版本／证书指纹，以及独立的候选版本 ID。过期恢复还需要专属执行角色的 `executionRole.fence` 和 `executionRole.role` 回执。批准摘要为规范化 JSON 的 SHA-256。用原 Profile 运行以下命令，并将第一条的成功 JSON 保存为第二条所用回执。

```powershell
node --experimental-strip-types scripts/rotate-tenant-management-tls.ts prepare "<计划文件>" "<批准摘要>" "<Profile>"
node --experimental-strip-types scripts/rotate-tenant-management-tls.ts activate "<计划文件>" "<批准摘要>" "<Profile>" "<prepare 回执文件>"
node --experimental-strip-types scripts/rotate-tenant-management-tls.ts rollback "<计划文件>" "<批准摘要>" "<Profile>" "<prepare 回执文件>"
```

`prepare` 在现有租户 Secret 暂存候选，保持业务字段及 `AWSCURRENT` 标签。正常轮换要求当前版本明确健康。原证书经签名、域名、指纹及私钥核对且确已过期时，允许使用准确的旧栈、任务定义、固定版本、执行角色、部署及任务回读恢复。旧任务全部退出或重复启动可以继续。服务期望数量为零、归属不明或部署冲突时停止。专属执行角色路径在暂存、放开版本权限和更新工作负载前，由 Web 用当前控制库验证本单仍有效、没有退役或冲突作业。`rollback` 仅适用于原证书仍有效的情况。

轮换方分别读取同一服务的 RUNNING 和 STOPPED 清单。每页和每批详情读取最多 100 条，每种状态最多 20 页及 2,000 条。短页有 `nextToken` 时继续读取。发现令牌循环、跨页重复、两种状态中的任务重叠、详情集不齐或超限时停止。旧证书过期恢复仍要求已完成的单一原部署，零运行和已核实的原版本 PENDING 可以继续。FAILED 部署、未核实的过渡状态或其他任务版本须先完成独立复核。候选任务的私网核验也读取短页，活动副本总量上限仍为 16。 [分页恢复验收](saas-first-open-ecs-migration-plan.md#tenant-opening-ecs-task-pagination)

`activate` 或 `rollback` 临时允许任务执行角色读取同一 Secret 的两个固定版本，独立回读后更新任务定义。操作员在本机运行脚本之前，私下设置 `TECHLONG_TENANT_TLS_ADMIN_COOKIE`（例如 `saas_session=<当前平台管理员会话>`）。会话值留在进程环境。CLI 通过获批平台 HTTPS 域名调用 Web。Web 用既有角色取得同租户只读会话，依据控制库绑定、最新租户栈变更令牌及当前任务／ENI 独立验证候选版本。它对每个明确健康的目标在私网 IPv4 TLS 9443 发起签名的 `GET /api/saas/control`，验证证书和租户配置，并返回与本次请求随机值、批准摘要及目标任务集合绑定的摘要。现有公网 ALB 仍拒绝租户域名的管理路径。控制库和 AWS 的读回分别执行，操作中有并发变化时沿用原计划重新核对。

- `READY` 表示本次命令观察到了更新、全部新任务实际管理核验及角色最终权限回读。旧任务排空后，才收窄旧版本权限。
- `ALREADY_READY` 表示预期版本已绑定，同一次命令仍重新完成真实管理核验和最终角色回读。两种成功回执均可用于后续轮换。
- `PENDING` 表示仍缺明确健康、排空、管理接口或权限确认。恢复相应条件后用原计划、批准摘要和回执重跑 `activate` 或 `rollback`，无需重做 `prepare`。
- `UNCONFIRMED` 表示回包或独立回读结果不明。先核对原计划的栈、任务和角色状态，再用同一操作回读。初次开通记录仍可追溯。

部署此能力需安装包含 Web 只读入口的版本，并按实际 IAM 候选核对 Web 本单角色读取租户栈 `DescribeStackEvents` 的权限。当前分页修复已离线复验，真实启用须另行授权。 [轮换入口](../scripts/rotate-tenant-management-tls.ts) · [Web 核验](../ops/platform-hosting-v1/tenant-management-tls-probe-web.ts) · [本轮验收](saas-first-open-ecs-migration-plan.md#tenant-opening-ecs-task-pagination)

### 单租户退役

以已获准的清理身份和私有 TLS 控制库连接，从准确实例编号生成清单。数据库身份需要能担任已核实的该租户数据库所有者。预览不写入，执行检查批准摘要和实际状态。流程先锁定该租户的业务状态，排空并移除专属工作负载、数据库和角色、对象前缀及独占 Secret。Secret 使用七天恢复期，恢复期内显示待核销，在同一批准清单下独立确认消失后才结案。

```powershell
node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs tenant '<appInstanceId>' plan --config '<deploy.json>' --profile '<cleanup-profile>' --out '<plan.json>'
node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs tenant '<appInstanceId>' apply --config '<deploy.json>' --profile '<cleanup-profile>' --plan '<plan.json>' --approve '<SHA256>' --evidence '<证据目录>'
```

```powershell
node --experimental-strip-types scripts/rotate-tenant-management-tls.ts prepare $plan $approvedSha256 $profile | Set-Content -LiteralPath $receipt -Encoding utf8
node --experimental-strip-types scripts/rotate-tenant-management-tls.ts activate $plan $approvedSha256 $profile $receipt
node --experimental-strip-types scripts/rotate-tenant-management-tls.ts rollback $plan $approvedSha256 $profile $receipt
```

本步骤全新建时新增基础费用约 **USD 0.90/月**，包括首次 25 个内的一个标准公有托管区 USD 0.50 和一个 RDS CA Secret USD 0.40。公网 ALB 所用 ACM 公共证书无额外费用。DNS 查询、域名注册、Secrets Manager 请求、S3 和 KMS 用量单列。 [Route 53](https://aws.amazon.com/route53/pricing/) · [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) · [ACM](https://aws.amazon.com/certificate-manager/pricing/) · [基础运行月费](saas-first-open-shared-alb-rds-change.md#cost)

**第 1 步生成配置并准备基础设施。** 在仓库根目录使用下面的短命令。`plan` 汇总目标资源、前置缺项和逐栈差异，`apply` 只执行已审定的计划。首次完成基础设施时，`ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED` 表示已到控制库检查点，退出码为 2。

```powershell
$Materials = 'D:\部署材料\staging'
$Ops = 'ops/platform-hosting-deploy-v1'
$DeployProfile = '<管理员 Profile>'
$Evidence = Join-Path $Materials 'evidence'
$Config = Join-Path $Materials 'deploy.json'
$FoundationPlan = Join-Path $Materials 'foundation.plan.json'
# 第 0 步已经生成 deploy.json；材料有变动时使用 --out 生成新的配置文件。
node --experimental-strip-types "$Ops/deploy.mjs" plan --config "$Config" --profile "$DeployProfile" --out "$FoundationPlan"
node --experimental-strip-types "$Ops/deploy.mjs" apply --config "$Config" --profile "$DeployProfile" --plan "$FoundationPlan" --approve $ApprovedFoundation --evidence "$Evidence"
```

已批准的首次安装中断后，仍用原配置、计划和摘要执行上面同一条 `apply`。工具优先按完整 ChangeSet ARN 查询；CloudFormation 已创建完成且准确变更集返回 `ChangeSetNotFound` 时，核对原创建和执行写入意图的请求摘要、实际 StackId、根栈创建完成事件的执行令牌、Original 模板、标签与角色、全部资源物理绑定及状态、参数和输出，再完成原有网络、RDS、ALB 和跨栈回读。证据一致的已完成栈跳过创建和更新，只执行原计划中剩余的栈。`REVIEW_IN_PROGRESS` 状态仍须能读取并校验原变更集，权限失败或证据不一致时停止。

`RESULT_UNCONFIRMED` 的栈级回执包含栈名称及状态、变更集名称和 ARN、失败 API、AWS 错误码、已确认阶段与 `originalPlanResumeAllowed`。可以继续时，`resumeCommand` 给出沿原批准重试的完整命令；先解决回执中的实际读取问题。原写入意图和占用继续发挥作用。两栈都通过独立回读后，缺少控制库回执时返回 `ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED` 并释放本次操作占用，继续第 2 步。

更新旧平台时，计划列出退役的 8443 监听器、跨栈出口和网络变化。先停止旧开通并核对在途任务，迁走仍依赖旧管理监听器的租户规则。工具检查导入方和监听器规则，遇到仍启用的旧开通、外部导入或活跃旧规则会报告阻塞。符合退役条件时，先更新 Cell 移除导入，再更新平台。旧 Trust Store 及其材料按实际依赖和独占归属单列处置。

**第 2 步准备控制库。** 第 1 步返回 `ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED`、`stageCompleted=true`、`deploymentCompleted=false` 后，从相同材料目录生成只读控制面预览。工具从原部署计划及成功回执绑定两座实际栈，独立复核 38+1 项（或该环境实际计划资源）、RDS 私网端点、存储加密与托管管理员 Secret，以及 Web 执行角色和权限边界。按预览确认后只创建缺失的控制库运行身份 Secret，生成独立随机密码、固定版本和精确的 Web 执行权限。运行 Secret 名称绑定本次 RDS 物理资源 ID，避开此前退役数据库使用的同名环境。两个标准 Secret 新增固定月费 USD 0.80；两个均复用时新增 USD 0，API 请求及已有运行费另计。

```powershell
npm.cmd run foundation:control -- "$Materials" --profile "$DeployProfile"
npm.cmd run foundation:control -- "$Materials" --profile "$DeployProfile" --apply
```

预览保存在 `foundation-control.plan.json`，可传入 `--apply --approve <摘要>` 明确指定原批准计划；默认 `--apply` 使用同目录已保存的准确预览。重复执行按固定 ARN、版本、归属、独立回读和 journal 继续。基础设施原计划及历史材料在 `evidence/foundation-control-original-*.json` 保留，当前 `target.json` 自动切换 `update`，回填实际 StackId、控制库端点与固定版本。当前 `deploy.json`、`deploy-control.json` 与目标配置一致。`foundation-control.receipt.json` 记录控制面完成情况和凭据引用。密码仅在程序内生成并通过同 Profile 的 SDK 会话创建 Secret，程序不会把数据库 URL、Secret 正文和验收 Cookie 放入材料或日志。当前整套删除预览能够读取更新后的材料及历史建栈证明，控制库运行 Secret 按既有保守规则列为保留项，独占退役范围仍需另审。

**第 2 步的私网初始化。** 控制面返回 `FOUNDATION_CONTROL_READY` 或 `FOUNDATION_CONTROL_ALREADY_READY` 后，在本机执行以下命令。预览生成 `foundation-init.plan.json`，核对实际栈、DynamoDB 协调表、VPC、应用子网、ECS 集群、RDS 和固定 Secret 版本。数据库内容此时显示 `AWAITING_PRIVATE_READ_ONLY_CATALOG`。审核后执行 `--apply`，也可以加 `--approve <预览摘要>` 明确绑定批准。材料改变、计划过期或物理对象不符会拦截新的任务。

```powershell
npm.cmd run foundation:init -- "$Materials" --profile "$DeployProfile"
npm.cmd run foundation:init -- "$Materials" --profile "$DeployProfile" --apply
```

```mermaid
flowchart LR
  P[本机 PowerShell] -->|预览、批准、运行与核销| E[现有 ECS 集群的一次性 Fargate 任务]
  P <-->|本次分片与脱敏回执| D[现有 DynamoDB 协调表]
  E <-->|限定到本次记录| D
  E -->|读取固定版本| S[Secrets Manager]
  E -->|VPC 私网 TCP 5432，TLS verify-full| R[私有 RDS 控制库]
```

任务复用平台私有 ECR 的现有镜像，只启动独立部署程序。已有 `release.image` 时沿用其摘要；没有显式绑定时，从不可变仓库选取符合发布标签规则的镜像并在预览固定摘要。需要人工指定时，在预览命令加 `--image <同一私有仓库的完整摘要URI>`。执行阶段使用已保存的镜像。临时任务使用 0.25 vCPU、0.5 GiB，应用公网子网中的临时 IPv4 仅供出站。专用安全组无入站，出站为 HTTPS 和到目标 RDS 组的 TCP 5432，RDS 入站只临时引用该专用组。执行角色只拉取指定仓库，任务角色只访问本次 DynamoDB 项和计划中的固定版本 Secret。复用现有协调表和网关端点传送执行包及脱敏证据。

本机需要已安装的仓库依赖、AWS CLI 和同一已登录的部署管理员 Profile。该 Profile 需要预览所列元数据读权限，以及执行时的临时 ECS、IAM、EC2 安全组和 DynamoDB 写入、回读与清理权限。任务用专用角色访问私密值，部署管理员凭据留在本机。预览审核通过后执行批次，操作全程使用该材料目录及同一 Profile。

任务先只读核对数据库和账本，再调用原初始化程序，提交后从新连接回读。RDS 托管管理员密码、运行身份和 CA 由任务在内存读取，继续完整验证 TLS 证书和主机名。首次生成的合成验收会话有效期四小时，库中只保存哈希。回执保存可用于从固定 Web Secret 恢复验收令牌的公开 nonce。

`databaseInitialized` 表示数据库初始化或已初始化状态是否确认。`databaseReady` 表示独立回读和目标绑定是否通过。程序回读通过就保存 `control-readiness.json`，其中 `initialization.webDeploymentAllowed` 标记是否可用于发布。`cleanupComplete` 单独报告临时资源的实际释放进度。第 3 步以 `webDeploymentAllowed=true` 为准。

临时任务正常退出且安全组、入站规则、ENI、公网 IPv4、IAM 角色和临时材料均已核销时，只剩同一任务定义处于 `DELETE_IN_PROGRESS` 会返回 `CONTROL_READY_TASK_DEFINITION_DELETE_PENDING` 和 `webDeploymentAllowed=true`。部署协调锁此时已释放。使用同一材料目录进行 Web 部署预览或执行时，工具自动只读复核该任务定义，释放后更新 journal 和最新执行回执。也可用原初始化 `--apply` 复核，已确认的任务和 SQL 不会重跑。任务定义全数核销时返回 `CONTROL_READY_INDEPENDENTLY_VERIFIED` 和 `cleanupComplete=true`。 [ECS 任务定义状态](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-definition-state.html)

失败、超时、结果不明或仍有安全资源待核销时，Web 保持阻塞。工具先撤销本次 RDS 入站，再核销任务、托管网络接口、角色和传输记录。任务启动回包丢失时按本次任务绑定回查。数据库可能已提交但回执丢失时，原计划最多允许一个只读恢复任务。两个任务各自以十分钟为上限。保留同目录 journal、`control.plan.json` 和原始 `evidence/foundation-init-<摘要>-result.json`，后续状态写入 `-current.json`。

旧版若已显示 `databaseInitialized=true`，仅因任务定义删除等待而未生成就绪回执，按原计划执行 `--apply --approve <原摘要>`。工具对照原 journal、SQL 计划和原始回执，复核实际 RDS 身份及剩余资源后补出就绪回执。这个恢复路径沿用已完成的初始化，即使原计划的新写入时限已过也可以继续核销。命令行会另行显示可直接复制到 PowerShell 的命令。

按加拿大中部 Linux/x86、任务公网 IPv4 和 Fargate 最低计费时长估算，运行 2 分钟约 USD 0.00062，1 分钟失败约 USD 0.00031，单任务 10 分钟约 USD 0.00310，当次另启只读任务且两个均运行 10 分钟约 USD 0.00620。镜像传输、DynamoDB、Secret、KMS 请求及服务实际计费时长另计。清理完成后本功能新增固定月费 USD 0。真实镜像拉取、任务角色生效、DNS/TLS、数据库和 AWS 托管资源释放待现场验证。[Fargate 定价](https://aws.amazon.com/fargate/pricing/) · [区域费率](https://cloudcostdb.com/aws/containers/fargate/) · [公网 IPv4 计费](https://aws.amazon.com/vpc/pricing/)

**已有私网执行环境的旧入口。** 已获批的私网来源继续支持 `prepare-platform-control.mjs plan/apply`。为该命令单独生成其批准格式的计划，例如 `control-direct.plan.json`。

```powershell
$ControlConfig = Join-Path $Materials 'deploy-control.json'
$ControlPlan = Join-Path $Materials 'control-direct.plan.json'
$ControlPreview = node --experimental-strip-types "$Ops/prepare-platform-control.mjs" plan --config "$ControlConfig" --profile "$DeployProfile" --out "$ControlPlan" | ConvertFrom-Json
$ControlPreview | ConvertTo-Json -Depth 30
# 审核已保存的实际数据库初始化计划后执行。
node --experimental-strip-types "$Ops/prepare-platform-control.mjs" apply --config "$ControlConfig" --profile "$DeployProfile" --plan "$ControlPlan" --approve $ControlPreview.sha256 --evidence "$Evidence"
```

`foundation:control` 的 `databaseConnectivity=NOT_CHECKED` 和 `databaseInitializationStatus=PENDING` 表示等待 SQL 阶段。已有匹配的初始化就绪回执时显示 `PREVIOUS_RECEIPT_VERIFIED`。私网连接超时、认证及 TLS 错误分别报告 `CONTROL_DATABASE_PRIVATE_CONNECTION_FAILED`、`CONTROL_DATABASE_AUTHENTICATION_FAILED` 和 `CONTROL_DATABASE_TLS_FAILED`。本机出现私网超时时，使用同一材料目录和 Profile 运行 `foundation:init`。旧手工配置仍可使用原环境变量 `TECHLONG_PLATFORM_RDS_CA_FILE`、`TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL`、`TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN` 和 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE`，对应历史回执保留。

初始化路径先核对空库和数据库 OID，再以一个事务应用仓库基线、登记 14 条迁移账本、建立分角色权限和一笔合成订单。提交后换连接复核账本和角色，再分别用固定版本凭据登录。该初始化完成后的就绪回执可独立回读。已有符合范围的就绪回执可直接放到材料目录。已具备 `0001–0013` 账本和迁移角色的环境可先使用 [5.3 的 `0014` 入口](#53-准备私有控制库就绪回执)，给两条命令都加 `--target "$Materials/target.json"`，并使用同一份区域 CA。Web 和 Stripe 用独立数据库身份。新环境的 Sandbox 专用结账及开通由各自业务验收授权。

业务基线在事务内以 `public` 为默认建表 schema，系统目录继续优先用于查询。独立回读核对业务表的实际 schema，并核对当前环境的账号、区域、Cell、租户域名和平台域名。第二环境初始化后的旧 Sandbox 基线记录为 `inactive`，原基线文件及既有迁移校验和保留。

**第 3、4 步发布并验收 Web。** 正常初始化完成后，同目录已有 `control-readiness.json` 和 `foundation-web-release.receipt.json`。初始化计划固定实际镜像摘要，使用同一私有 ECR 摘要上的 `sha-<40位提交>-<运行号>` 标签确认完整源码提交。存在显式指定的 `target.json` 发布版本时，优先核验它。缺失镜像、标签无来源或多个不同提交绑定同一摘要时停止。`latest` 不参与选择。

旧版已经完成初始化且缺少发布回执时，用原材料、Profile 和初始化批准重跑同一 `--apply`。它核对原计划、journal、SQL 证据及数据库就绪回执，再对已固定摘要补读目标 ECR 仓库与镜像元数据。补件单独保存，原批准、原执行回执和数据库操作沿用已完成的记录。发布回执存在且仍匹配时复用。

```powershell
# 仅用于已成功完成的旧版初始化。沿用当时的 $InitApproval。
npm.cmd run foundation:init -- "$Materials" --profile "$DeployProfile" --apply --approve $InitApproval
```

生成 `deploy-web.json` 时工具离线加入两个发布字段，`awsRequests=0`。如果旧文件仅缺少这两个字段，工具备份原文件并补齐同一配置。改用其他已核验的发布版本或变更其他配置时，使用新的 `--out` 路径。使用其他自定义 Web 配置文件名时可加 `--web`。默认的 `deploy.json` 基础设施生成流程沿用。发布计划回读固定版本、模拟运行角色权限并核对域名。审批后 `apply` 回读 ECS 运行摘要、目标组和 DNS，再检查网站健康、登录和合成订单。已就绪的同版返回 `ALREADY_READY`。

```powershell
$WebConfig = Join-Path $Materials 'deploy-web.json'
$WebPlan = Join-Path $Materials 'web.plan.json'
npm.cmd run foundation:config -- "$Materials" --out "$WebConfig"
node --experimental-strip-types "$Ops/deploy.mjs" plan --config "$WebConfig" --profile "$DeployProfile" --out "$WebPlan"
node --experimental-strip-types "$Ops/deploy.mjs" apply --config "$WebConfig" --profile "$DeployProfile" --plan "$WebPlan" --approve $ApprovedWeb --evidence "$Evidence"
```

**GitHub Actions 直推 ECR 的目标材料。** 从仓库根目录将 `target.json` 投影成所需变量和 OIDC 角色模板。该命令只在本地生成 JSON。

```powershell
node .github/scripts/ecr-branch-release.mjs render platform "$Materials/target.json"
```

在获批配置时，将输出中的 `ECR_RELEASE_ENVIRONMENT` 设置为仓库变量，将 `ECR_RELEASE_TARGET` 与 `ECR_RELEASE_ROLE_ARN` 设置到对应的受保护 GitHub environment。`ECR_RELEASE_BRANCH` 默认 `main`。为该 environment 保留分支限制和本人手工批准。发布入口先核对分支、目标和审批，再用同一组值设置 IAM 会话允许账号、角色、区域和仓库 ARN。既有发布环境切到新入口前需补齐这组变量。

**验收 Cookie 到期后续发。** 沿用同一环境、控制库配置和原合成订单。会话过期后从获批的私网来源预览续发。自动准备的配置生成新的公开 nonce，并在运行期恢复准确令牌；续发操作只更新原验收会话，有效期四小时。历史手工配置继续使用原私有令牌环境变量。

```powershell
$RenewalPlan = Join-Path $Materials 'acceptance-session.plan.json'
node --experimental-strip-types "$Ops/prepare-platform-control.mjs" renew-session plan --config "$ControlConfig" --profile "$DeployProfile" --out "$RenewalPlan"
node --experimental-strip-types "$Ops/prepare-platform-control.mjs" renew-session apply --config "$ControlConfig" --profile "$DeployProfile" --plan "$RenewalPlan" --approve $ApprovedRenewal --evidence "$Evidence"
```

自动准备的配置在续发后更新 `control-readiness.json`，通过 `foundation:config --out <新的Web配置>` 读取新回执后，按同版本部署命令验收。历史手工配置仍可通过进程私有 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE` 传递新令牌。验收成功返回 `ALREADY_READY`。计划及证据保存作用域、订单、公开 nonce 和到期元数据。

**原 Web 发布因合成订单回读失败而持锁。** 若协调条目为 `PENDING`，批准摘要匹配原 Web 计划，且原回执在 `ACCEPTANCE` 报告 `PLATFORM_PERMANENT_CONTROL_RECORD_READBACK`，用原配置、计划和回执目录恢复验收。

```powershell
node --experimental-strip-types "$Ops/deploy.mjs" recover-acceptance --config "$WebConfig" --profile "$DeployProfile" --plan "$WebPlan" --approve $ApprovedWeb --evidence "$Evidence"
```

恢复入口先核对现有栈、已发布镜像、运行任务和域名，再用一次性 Fargate 在私网续发原合成订单的四小时验收会话。它只更新该会话，有提交疑问时通过原任务回执和只读任务核对。原 Web 计划、配置、控制库就绪回执及原发布回执保留。运行核对、网站健康、登录与合成订单回读全部通过且恢复回执已保存后，工具释放原锁。看到 `WEB_ACCEPTANCE_RECOVERED` 和 `lockReleased=true` 后，可以重新运行第 5.5 节的导入预览。回读或清理失败时保留原协调条目和恢复记录，使用同一命令接续。

**平台基础设施删除。** 使用部署时的同一个材料目录和 Profile，按第 3 节预览、确认和执行。

```powershell
npm.cmd run foundation:delete -- "$Materials" --profile "$DeployProfile"
npm.cmd run foundation:delete -- "$Materials" --profile "$DeployProfile" --apply
```

计划由准确创建证据及 AWS 物理 ID 自动派生，租户依赖必须完成 SaaS 退役后再继续。审批摘要与执行日志保存在材料目录内的 `delete-runs/`。独立回读存在待释放、未核实及保留收费项目时按实际状态报告。真实执行需要当次授权。历史 DeleteConfig 命令及删除实证仍供追溯。

| 改动文件 | 职责 |
|---|---|
| [`prepare-foundation.mjs`](../ops/platform-hosting-deploy-v1/prepare-foundation.mjs) · [`foundation-prepare-cloud.mjs`](../ops/platform-hosting-deploy-v1/foundation-prepare-cloud.mjs) · [`foundation-prepare-receipt.mjs`](../ops/platform-hosting-deploy-v1/foundation-prepare-receipt.mjs) | 目标前置准备、批次确认、固定引用回填及归属回执。 |
| [`build-permanent-foundation-config.mjs`](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [`permanent-target.mjs`](../ops/platform-hosting-deploy-v1/permanent-target.mjs) · [`permanent-target-cloud.mjs`](../ops/platform-hosting-deploy-v1/permanent-target-cloud.mjs) | 目录入口、目标身份与资源命名、前置资源读证。 |
| [`permanent-cli.mjs`](../ops/platform-hosting-deploy-v1/permanent-cli.mjs) · [`permanent-deploy.mjs`](../ops/platform-hosting-deploy-v1/permanent-deploy.mjs) · [`permanent-cloud.mjs`](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) · [`permanent-acceptance.mjs`](../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs) | 计划绑定、环境互斥、两栈差异、固定发布和 Web 回读。 |
| [`first-open-shared-install-candidate.mjs`](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [`first-open-shared-dedicated-network.mjs`](../ops/aws-sandbox/first-open-shared-dedicated-network.mjs) · [`first-open-rds-candidate.mjs`](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [共享 RDS](../lib/deployments/execution/first-open-shared-rds.mjs) · [共享媒体](../lib/deployments/execution/first-open-shared-media.mjs) | 参数化同一 VPC 下的应用及私网、ALB、RDS、Cell 输出和共享媒体。 |
| [`prepare-platform-control.mjs`](../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs) · [`apply-reviewed-first-open-rds-0014.ts`](../scripts/apply-reviewed-first-open-rds-0014.ts) · [`ingress.mjs`](../ops/platform-hosting-v1/ingress.mjs) · [`rds-ca.mjs`](../ops/platform-hosting-v1/rds-ca.mjs) · [`control-database.mjs`](../ops/platform-hosting-v1/control-database.mjs) | 初始化和独立回读、迁移、Web Host 和目标区域证书。 |
| [`delete-platform.mjs`](../ops/platform-hosting-deploy-v1/delete-platform.mjs) · [`platform-delete-inventory.mjs`](../ops/platform-hosting-deploy-v1/platform-delete-inventory.mjs) · [`platform-delete-drain.mjs`](../ops/platform-hosting-deploy-v1/platform-delete-drain.mjs) | 同管理员下的独立删除批准、目标归属、共享关联和资源排空。 |

<a id="failed-first-open-retirement"></a>
### 失败开通资源核销

失败单使用准确的开通执行编号。控制库先通过独立的控制库准备流程具备 `0021`。操作身份使用目标配置内的独立清理身份，按单租户退役章节准备获准的私有 TLS 连接和区域 CA。清单里只有本单专属资源，保留共享实例、桶和其他租户。下面展示工具用法，当前真实部署、发布和核销继续暂停。

```powershell
$Delete = "ops/platform-hosting-deploy-v1/delete-platform.mjs"
node --experimental-strip-types $Delete failed-first-open $ExecutionId plan --config "$Materials/deploy.json" --profile $CleanupProfile --out "$Materials/failed-open-plan.json"
node --experimental-strip-types $Delete failed-first-open $ExecutionId apply --config "$Materials/deploy.json" --profile $CleanupProfile --plan "$Materials/failed-open-plan.json" --approve $ApprovedSha256
```

`$ExecutionId` 是失败单的 `exec_...`；`$CleanupProfile` 对应该环境的清理身份；`$ApprovedSha256` 来自审定的完整预览。预览列出查无、待删和未核实项目。运行中、激活结果不明、归属发生变化的项目保持阻塞。Secret 七天恢复期、写入回包丢失及删除中的栈均可用原清单复查；若协调表仍为 `ACTIVE`，先核对先前执行状态，工具保留原锁。 [验收与边界](saas-platform-deployment-tenant-opening-separation-change.md#separation-failed-first-open-retirement)

### 5.1 准备 AWS 身份、发布镜像、协调表和配置（Sandbox 历史用法）

用 `node --version` 和 `aws --version` 查看本机工具版本。工作区尚未安装 Node 依赖时，先在仓库根目录执行 `npm ci`，按锁文件安装依赖。常驻部署脚本和需要的本地证据文件均须在当前工作区可用。

```powershell
$DeployProfile = 'techlong-sandbox-user'
$Region = 'ca-central-1'
$Account = '402010193138'
$Deploy = 'ops/platform-hosting-deploy-v1/deploy.mjs'
$WorkDir = Join-Path $env:LOCALAPPDATA ('Techlong\deploy-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $WorkDir | Out-Null

node --experimental-strip-types $Deploy --help
aws login --profile $DeployProfile --region $Region
aws sts get-caller-identity --profile $DeployProfile --region $Region --output json --no-cli-pager
```

- `--help` 显示本地入口及参数。`aws login` 在凭据过期时刷新指定 Profile。`get-caller-identity` 回读实际账户和 ARN，分别与 `scope.account` 和 `scope.principalArn` 匹配后再继续。部署清单和回执放在本轮独立的 `$WorkDir`。
- 镜像已发布时，从发布回执取 `$ImageDigest`（含 `sha256:`）和 `$SourceCommit`（Git 提交）。要发布新镜像，先用 `git rev-parse HEAD` 核对已审提交。当前发布分支为 `main` 时，从该提交执行 `git push origin main`。平台工作流按 `ECR_RELEASE_BRANCH` 选择发布分支，用户在 GitHub 批准 `techlong-sandbox-ecr-publish` 后，由工作流构建、扫描并推送镜像。 [ECR 发布工作流](../.github/workflows/platform-ecr-release.yml)

```powershell
aws ecr describe-images --registry-id $Account --repository-name techlong-sandbox-platform-web --image-ids "imageDigest=$ImageDigest" --profile $DeployProfile --region $Region --output json --no-cli-pager
$ImageUri = "${Account}.dkr.ecr.${Region}.amazonaws.com/techlong-sandbox-platform-web@$ImageDigest"

$CoordinationTable = 'techlong-platform-operation-coordination'
aws dynamodb describe-table --table-name $CoordinationTable --profile $DeployProfile --region $Region --output json --no-cli-pager
```

- ECR 查询按确切摘要校验镜像存在。`$ImageUri` 是任务定义引用的完整 URI。保存独立 ECR 回读供 Web 配置使用。
- 协调表查询确认表属于同一账号和区域、状态为 `ACTIVE`，且唯一主键为字符串 `operationKey`。配置生成器从本轮回读取 `Table.TableId`。只有 AWS 明确返回 `ResourceNotFoundException` 且本轮已批准建表时，执行以下一次创建，再用前一条 `describe-table` 独立回读。

```powershell
aws dynamodb create-table --table-name $CoordinationTable --attribute-definitions AttributeName=operationKey,AttributeType=S --key-schema AttributeName=operationKey,KeyType=HASH --billing-mode PAY_PER_REQUEST --profile $DeployProfile --region $Region --output json --no-cli-pager
```

#### 生成首次安装配置

在仓库根目录将本轮材料目录作为唯一参数传入。

```powershell
$MaterialDir = 'D:\部署材料\本轮'
npm.cmd run foundation:config -- "$MaterialDir"
```

成功后，同目录生成 `deploy.json`。执行 `$FoundationConfig = Join-Path $MaterialDir 'deploy.json'`，供 5.2 使用。同名文件已存在时，脚本会报错。

| 目录内的文件名 | 文件内容 |
|---|---|
| `target.json` | 经审核的 Sandbox 目标和网络方案。填入下面列出的五组字段。 |
| `observations.json` | 本次 AWS 只读回执。顶层是 `observedAtUtc`（实际 UTC 采集时间）及 `results`。按 `--read-scope` 的 `key` 保存各项完整原始 JSON，包含协调表回读。 |
| `handoff.json` | 当次平台与 Cell 的归属、依赖方和旧资源核对结果。填入下方所列字段。 |
| `platform-original.json`、`cell-original.json` | 与当次审核的基线摘要对应的两份 CloudFormation Original 原始 JSON 文件。保留原字节和换行。 |

`target.json` 的五组字段如下。

| 字段 | 参数取值 |
|---|---|
| `scope` | `partition` 为 `aws`，`account` 为 `402010193138`，`region` 为 `ca-central-1`，`environment` 为 `sandbox`，`stackName` 为 `techlong-sandbox-platform-hosting-v1`，`coordinationTable` 为 `techlong-platform-operation-coordination`，`principalArn` 填当次执行用户或角色的 IAM ARN。 |
| `network` | 填 `vpcId`、`vpcCidr`、`internetGatewayId`、`mainRouteTableId`。将审核范围内全部保留子网填入 `existingSubnets`，每项包含 `id`、`availabilityZone`、`cidrBlock`、`routeTableId`。`publicSubnets` 和 `databaseSubnets` 各提供 1a、1b 两项，每项只含 `availabilityZone` 和 `cidrBlock`。 |
| `edge` | 填目标 `certificateArn`、`trustStoreArn` 和 `hostedZoneId`（仅 ID）。 |
| `databases` | 填 RDS 的 `kmsKeyArn`。 |
| `basisSha256` | 填当次已审核的两份原件摘要，键为 `platform`、`cell`，值为小写 SHA-256。用于保真验证。5.2 的现有栈渲染器继续校验适用的基线及栈差异。 |

`handoff.json` 包含当次 `observedAtUtc`、`account`、`region`、`platformStackName`、`cellStackName`（`techlong-sandbox-cell-sandbox-1`）及实际 `cellRoleArn`。归属及依赖核对通过后填 `ownersAndDependentsReviewed: true`，按当次盘点填 `legacyTenantWorkloadsRemaining` 和 `legacyCellNetworkResourcesRemaining`。两项都为零才能生成。AWS 回执及交接记录按实际采集时间检查五小时有效期。

采集材料前，可用 `npm.cmd run -s foundation:config -- "$MaterialDir" --read-scope` 仅凭 `target.json` 列出 13 项查询、参数和结果键。自定义文件名或输出位置时，用 `npm.cmd run foundation:config -- --help` 查看逐文件参数。

生成命令核对身份、协调表、网络、边缘入口、KMS、交接和原件摘要。成功返回 `FOUNDATION_CONFIG_READY`、`configSha256` 及 `awsRequests: 0`。进入 5.2 时以该步 `deploy.mjs plan` 产生的清单摘要为准。

首次安装的目标 VPC 须确认当前没有对应的 S3、DynamoDB 网关端点。现有环境已建好网关时，日常发布使用该环境已验收的 `$FoundationConfig` 进入 5.4。 [正式生成器](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [离线测试](../tests/platform-permanent-foundation-config.test.mjs)

### 5.2 第一次 plan 和 apply 部署基础设施

```powershell
$FoundationPlan = Join-Path $WorkDir 'foundation-plan.json'
$FoundationEvidence = Join-Path $WorkDir 'foundation-evidence'
$Preview = node --experimental-strip-types $Deploy plan --config $FoundationConfig --profile $DeployProfile --out $FoundationPlan
if ($LASTEXITCODE -ne 0) { throw '基础设施预览失败' }
($Preview | ConvertFrom-Json).sha256
Get-Content -Raw -LiteralPath $FoundationPlan

# 确认实际资源变化后才输入本轮批准的值并执行
$ApprovedFoundationSha256 = Read-Host '已批准的基础设施清单 SHA-256'
node --experimental-strip-types $Deploy apply --config $FoundationConfig --profile $DeployProfile --plan $FoundationPlan --approve $ApprovedFoundationSha256 --evidence $FoundationEvidence
```

- `plan` 以 `--config` 和 `--profile` 核对现网，只读生成平台与 Cell 的资源差异。`--out` 必须是新文件。`--approve` 取 `plan` 标准输出的 `sha256`，它对应清单对象的规范化摘要。`--plan` 和 `--config` 在应用时必须与预览一致。`--evidence` 保存执行与独立核对结果。
- `apply` 依获准差异执行 CloudFormation，核对栈及实际 RDS、ALB 和输出。首次未提供控制库回执时，`ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED` 和退出码 2 表示基础设施已就绪，可进入 5.3。遇到 `RESULT_UNCONFIRMED` 时依据回执核对原变更集和协调记录，确定实际已落地项后再处理余项。 [基础设施现场回执](saas-first-open-ecs-migration-plan.md#platform-live-deploy-control-init-status-20261201)

### 5.3 准备私有控制库就绪回执

已有该环境的有效回执时，取其 JSON 作为 `$ControlReceiptPath`，继续 5.4。使用每环境目标配置时，首次初始化和就绪回执生成走 [5.0 第 2 步](#50-目标配置部署和删除)。本节保留原 Sandbox 回执的操作方式。 [实际初始化记录](#platform-control-bootstrap-history)

控制库已有前 13 条迁移账本及正确迁移角色时，可从能访问目标 RDS 的私网来源调用源码目录中的 `0014` 专用入口。`$MigrationBinding` 指向 JSON，字段为 `host`、字符串形式的 `databaseOid` 和 `migratorRoleOid`、本轮批准截止 `approvedUntil`（ISO UTC，含毫秒）。`--plan` 在本地生成计划。`--apply` 使用该输出的已批准 `planSha256`，从进程环境 `TECHLONG_FIRST_OPEN_RDS_0014_MIGRATOR_URL` 获取私密连接配置，应用并独立回读 `0014`。

```powershell
node --experimental-strip-types scripts/apply-reviewed-first-open-rds-0014.ts --plan $MigrationBinding
node --experimental-strip-types scripts/apply-reviewed-first-open-rds-0014.ts --apply $MigrationBinding $ApprovedMigrationSha256
```

### 5.4 Web 权限核对、发布及验收

为当前 Web 任务的执行角色核查 Web、Stripe 两份固定版本 Secret。对每份分别设置 `$PinArn` 和 `$PinVersion`。角色 ARN 从任务定义的 `ExecutionRoleArn` 取。`describe-secret` 只读元数据，`simulate-principal-policy` 按区域和确切版本模拟访问。

```powershell
aws secretsmanager describe-secret --secret-id $PinArn --profile $DeployProfile --region $Region --output json --no-cli-pager
aws iam simulate-principal-policy --policy-source-arn $ExecutionRoleArn --action-names secretsmanager:GetSecretValue --resource-arns $PinArn --context-entries "ContextKeyName=aws:RequestedRegion,ContextKeyType=string,ContextKeyValues=$Region" "ContextKeyName=secretsmanager:VersionId,ContextKeyType=string,ContextKeyValues=$PinVersion" --profile $DeployProfile --region $Region --output json --no-cli-pager
```

核对版本存在、`EvalDecision=allowed`、权限边界放行以及无缺失上下文。使用客户管理密钥的 Secret 还需核对 KMS 解密权限。缺权时按本轮实际差异单独更新访问栈，独立回读并重新模拟；原 IAM 补件及执行回执见第 6.1 节。 [Web IAM 和发布检查点](saas-first-open-ecs-migration-plan.md#platform-live-deploy-web-step3-local-preview-20261201)

使用已验收的配置、控制库回执、ECR 回读、Web 执行角色权限回执及准确发布审查文件，新建 `$WebConfig`。

| 字段 | 填入的参数与用途 |
|---|---|
| `inputs.release` | `image` 为 `$ImageUri`，`sourceCommit` 为发布提交，`ecrReadbackSha256` 为独立 ECR 回读摘要，用于固定镜像来源。 |
| `inputs.control` | `host`、`database`、`logins` 取控制库回执中的 `instance.host`、`database`、`logins`。登录绑定包含角色、ARN、JSON 键和版本 ID。 |
| `inputs.native` | 本次 Web-only 为 `enableOpening: false`。`evidence.webExecutionEffectivePolicySha256` 取已验证权限回执摘要，`evidence.deploymentReviewSha256` 取本轮发布输入审查摘要。 |

```powershell
# 先设置四个证据路径，分别指向本轮实际控制库、镜像、权限和发布审查文件
$WebConfig = Join-Path $WorkDir 'web-deploy.json'
$ConfigInput = Get-Content -Raw -LiteralPath $FoundationConfig | ConvertFrom-Json -AsHashtable -Depth 100
$ControlReceipt = Get-Content -Raw -LiteralPath $ControlReceiptPath | ConvertFrom-Json -AsHashtable -Depth 100
$ConfigInput.controlReceipt = $ControlReceipt
$ConfigInput.inputs.release = @{
  image = $ImageUri
  sourceCommit = $SourceCommit
  ecrReadbackSha256 = (Get-FileHash -LiteralPath $EcrReadbackPath -Algorithm SHA256).Hash.ToLowerInvariant()
}
$ConfigInput.inputs.control = @{
  host = $ControlReceipt.instance.host
  database = $ControlReceipt.database
  logins = $ControlReceipt.logins
}
$ConfigInput.inputs.native = @{
  enableOpening = $false
  evidence = @{
    webExecutionEffectivePolicySha256 = (Get-FileHash -LiteralPath $IamReadbackPath -Algorithm SHA256).Hash.ToLowerInvariant()
    deploymentReviewSha256 = (Get-FileHash -LiteralPath $ReleaseReviewPath -Algorithm SHA256).Hash.ToLowerInvariant()
  }
}
$ConfigInput | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $WebConfig -Encoding utf8NoBOM
```

```powershell
$WebPlan = Join-Path $WorkDir 'web-plan.json'
$WebEvidence = Join-Path $WorkDir 'web-evidence'
$Preview = node --experimental-strip-types $Deploy plan --config $WebConfig --profile $DeployProfile --out $WebPlan
if ($LASTEXITCODE -ne 0) { throw 'Web 预览失败' }
($Preview | ConvertFrom-Json).sha256
Get-Content -Raw -LiteralPath $WebPlan

# 在保留验收会话环境变量的同一 PowerShell 中，确认清单后执行
$ApprovedWebSha256 = Read-Host '已批准的 Web 清单 SHA-256'
node --experimental-strip-types $Deploy apply --config $WebConfig --profile $DeployProfile --plan $WebPlan --approve $ApprovedWebSha256 --evidence $WebEvidence
```

`plan` 重新匹配实际 RDS、控制库就绪回执和 Secret 版本。首次 Web 发布预览中，Cell 与基础设施阶段均为 `noop`，平台 Web 差异为 `TaskDefinition: Modify`、`Service: Add` 和 `FirstOpenSharedWebDns: Add`。日常更新按当次清单核对。 `apply` 稳定服务后验证固定镜像、目标健康、域名及认证订单读回。成功返回 `DEPLOYED` 或 `ALREADY_READY`，若需要依靠独立回读确认丢失的发布回包则返回 `DEPLOYED_CONFIRMED_BY_READBACK`。

外部黑盒可在浏览器匿名打开 URL，也可在 PowerShell 读取相同地址的 HTTPS 状态。将 `$WorkspaceId` 和 `$OrderId` 取自验收记录。

```powershell
$WebOrigin = 'https://console.sandbox.techlong.cloud'
curl.exe -sS -o NUL -w '%{http_code}\n' "$WebOrigin/api/health"
curl.exe -sS -o NUL -w '%{http_code}\n' "$WebOrigin/login"
curl.exe -sS -o NUL -w '%{http_code}\n' "$WebOrigin/api/workspaces/$WorkspaceId/purchase-orders/$OrderId"
```

期望状态依次为 200、200、401。部署脚本另用同工作区私有会话验证目标订单和付款记录。 [实际 Web 发布及黑盒验收](saas-first-open-ecs-migration-plan.md#platform-live-deploy-web-step3-local-preview-20261201)

### 5.5 上线后恢复 Neon 测试数据

从仓库根目录运行 `foundation:import-data`。使用已登录的部署管理员 Profile 及同一材料目录内的 `target.json`、`deploy-control.json`、`control-readiness.json`、`foundation-control.receipt.json` 和原初始化计划及执行记录。源库连接优先取进程环境 `TECHLONG_CONTROL_IMPORT_SOURCE_URL`，其次是仓库 `.env.local` 的 `DATABASE_URL`。运行前确认该地址对应本次允许导入的 Neon 测试库。优先使用具备所需表读取权限的 Neon 账号。RDS 管理员 Secret 和区域 CA 由工具从原环境读取并校验版本。

先预览。首次预览会短时启动 Fargate，读取两库目录和数据，在本机保存 `control-data-import.plan.json`。如果前一批扫描已正常退出但结果回读中断，重跑同一预览命令会核对并复用仍适用的结果。策略变更后重新生成计划，原预览和回执保留在 `evidence/`。核对目标和逐表的源记录、目标现有记录、预计新增、复用、重复、冲突及排除原因。预览对两库均为只读。看到 `CONTROL_IMPORT_PLAN` 且 `blockers` 为空后再执行第二条命令。

```powershell
npm.cmd run foundation:import-data -- .\aws_deploy_materials\ --profile techlong-sandbox-user
```

```powershell
npm.cmd run foundation:import-data -- .\aws_deploy_materials\ --profile techlong-sandbox-user --apply
```

`--apply` 绑定同目录保存的计划与 AWS 身份。工具复用控制库初始化的固定 ECR 镜像、一次性任务、传输和清理机制。Neon 通过固定公网 IPv4 接入，SNI 和证书校验均使用原域名。客户端必须加密且证书链和主机名验证通过，连接池后端 `pg_stat_ssl` 可为 `false`，工具将其单独记录。RDS 通过 VPC 私网访问，客户端、固定区域 CA、主机名和 PostgreSQL 后端 TLS 均须通过。每次连接还核对登录身份、数据库名、OID 和事务状态。Neon 始终使用只读事务，目标一次事务导入，提交后以新连接按表核对数量和内容摘要。

| 数据 | 处理规则 |
|---|---|
| 用户、产品、模板及模板版本、套餐、工作区、成员、订阅、付费记录、购买订单 | 已映射的十张表按主键每 1,000 行分页，覆盖全部行。用户按普通用户导入，新导入的产品与套餐停用，未终结订单转为已取消，保留其余历史账务状态与外键关系。 |
| 初始化产品、标准模板及 v1 发布版本 | 源和目标均匹配三条固定业务身份及关联时复用 RDS 已有行。保持产品和模板为 `active`，版本为 `published`，保留配置、驱动、工作流版本及时间戳。计划固定三条目标行的摘要，事务内及提交后的独立连接均核对摘要。 |
| 旧部署控制和 T4.1 隔离演练 | 仅排除 `deployment_control_v6` 已确认的 3 张表及 `t41_neon_b7400f56b97e406b85f0af60791a09b6` 已确认的 40 张表。`excludedTables` 逐表列出原因及计数，查询范围为表目录及行数。新增未知表仍阻塞。 |
| 密码、会话、邀请、支付方引用、支付链接、运行配置 | 保留目标现状。导入行的支付方引用和可能携带密钥的配置清空或降为手动模式。导入的普通用户需通过现有账号流程设置密码。 |
| 租户实例、部署记录、历史任务、支付结账和 Webhook 事件、迁移账本 | 逐表计数并列出排除原因。保留目标的初始化记录、合成验收数据及现有业务行。数据导入只写约定的业务表。 |
| 未识别表或字段、未审查的触发器、主键或业务唯一键冲突 | 预览汇总为阻塞。先确认数据映射或处理冲突，再生成新预览。相同 ID 且内容相同的行计为重复并保留。 |

`sourceRows`、`insertRows`、`reusedRows`、`duplicateRows` 和 `conflictRows` 为纳入导入的业务表汇总，每张复用表带有 `reuseReason`。验收数据根据控制库就绪回执中的工作区、订单、付款记录及目标库关联识别，并在独立回读中核对。当前历史计划的 46 项阻塞须重跑预览，实际结果以当次数据核对为准。

`previewStatus`、`importStatus` 和 `cleanupStatus` 分别报告预览、数据库导入和资源状态。`databaseFailure` 保留原数据库失败阶段及 TLS、库名、角色、OID、事务状态，`pending` 单独列出待清理资源和 AWS 错误。`canRepreview=true` 表示可以安全开始新预览。正式执行提交结果不明时，工具先独立回读，并保留原批次。

预览中断或清理等待时重跑第一条命令。工具归档原 journal，先撤销临时 RDS 入站、确认原 ECS 任务停止，再核销 ENI、安全组、IAM、传输记录和临时 Secret。安全组删除回包丢失时按准确 ID 独立查证。仍存在的安全组只有通过账号、VPC、批次标签及 ENI 核对才重试。ECS 托管 ENI 由服务释放。只有在旧批次的必要资源已清理并释放协调锁后，才启动新预览。确认任务定义已进入异步删除时，保留待核销记录并允许继续。正式执行中断时重跑带 `--apply` 的原命令。按 `next` 字段复制 PowerShell 命令。历史导入记录仍可在 [测试数据导入记录](#platform-test-data-import-history) 查看。已有获准私网来源可用 `npm.cmd run foundation:import-data -- --local-help` 查看原直连入口。T4.3 正式逐库切换保持暂停。

任务退出码为 `0` 时仍须读到 DynamoDB 的 `sql-plan` 和 `result`，核对任务、批次、目标和计划摘要。核验通过后先保存结果，再清理传输记录并释放锁。输出 `reusedScanResult=true` 时使用原批次及原扫描程序摘要生成预览，恢复阶段没有新增任务或数据库连接。回读失败时保留原记录，`resultRecoveryStatus` 区分可重试的回读错误和已确认不可用的结果。`rescanRequired=true` 表示这份结果无法生成有效计划，工具保留原证据等待处理。导入启动的 AWS CLI 子进程统一用 UTF-8，无需修改 PowerShell 或 Windows 的编码设置。

导入工具的 DynamoDB `GetItem` 使用结构化 JSON 明确表示记录不存在。预览阶段缺少 `sql-intent` 属于正常结果。清理传输记录及释放协调锁后，工具通过一致性读取核对对应记录已不存在。缺少 `sql-plan` 或 `result` 时会指出缺失项并停止。AWS CLI 空输出、无效 JSON 和 AWS 请求失败仍需处理，直接重跑同一条预览命令可接续回读原批次。

加拿大中部按 Linux x86 Fargate 0.25 vCPU、0.5 GiB 和临时公网 IPv4 估算。预览与导入各运行两分钟时合计约 USD 0.00124，各运行十分钟时合计约 USD 0.00620。若另需一次十分钟独立回读，三次任务合计约 USD 0.00930。Fargate 有最低一分钟计费，镜像下载和停止释放时间也影响账单。临时 Secret 存放、Secrets Manager 与 DynamoDB 请求、数据传输和适用的 KMS 用量另计。核销全部临时资源后，本功能新增固定月费为 USD 0。[Fargate 计价](https://aws.amazon.com/fargate/pricing/)、[加拿大中部参考单价](https://cloudcostdb.com/aws/containers/fargate/)、[公网 IPv4 计价](https://aws.amazon.com/vpc/pricing/)、[Secrets Manager 计价](https://aws.amazon.com/secretsmanager/pricing/)。

## 6. 本次部署的临时脚本与实际命令

本节记录 12 月 1–2 日 Sandbox 上线用过的本机命令和参数。这些 `outputs/` 脚本与固定现场证据一起保留，当次审批和一次性执行槽已经使用。新增执行须依当前资源绑定生成新的输入和批准。

<a id="platform-foundation-config-history"></a>

### 6.1 基础设施配置生成

下方是当次留在 `outputs/` 的旧生成器。脚本本身只在本机运行。`--read-scope` 输出当时的 12 项只读查询及参数，`$FreshReadJson $FoundationConfig` 将查询回执、两份 Original、网络证据和旧代退役回执转为配置 JSON。后续首次安装使用 5.1 的正式入口和当次材料。

当时先按获批范围逐项读取，按键保存完整 JSON。循环使用单次请求设置并在第一个错误处停止。最后一条命令使用本机材料生成配置，成功输出 `FOUNDATION_CONFIG_RENDER_VALIDATED`。

```powershell
$FoundationBuilder = 'outputs/platform-live-deploy-20261201/build-permanent-foundation-config.mjs'
$FoundationConfig = Join-Path $WorkDir 'foundation-deploy.json'
$FreshReadJson = Join-Path $WorkDir 'foundation-current-reads.json'
$ReadScope = node --experimental-strip-types $FoundationBuilder --read-scope | ConvertFrom-Json
$ReadScope.readScope | ConvertTo-Json -Depth 20

$Metadata = @{ observedAtUtc = [DateTimeOffset]::UtcNow.ToString('o'); results = @{} }
$PreviousAwsAttempts = $env:AWS_MAX_ATTEMPTS
try {
  $env:AWS_MAX_ATTEMPTS = '1'
  foreach ($Read in $ReadScope.readScope) {
    $InputFile = Join-Path $WorkDir ("read-" + $Read.key + '.json')
    $Read.input | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $InputFile -Encoding utf8NoBOM
    $Raw = aws $Read.service $Read.action --cli-input-json "file://$InputFile" --profile $DeployProfile --region $Region --no-paginate --output json --no-cli-pager
    if ($LASTEXITCODE -ne 0) { throw "读取失败 $($Read.key)" }
    $Metadata.results[$Read.key] = $Raw | ConvertFrom-Json -AsHashtable -Depth 100
  }
} finally {
  $env:AWS_MAX_ATTEMPTS = $PreviousAwsAttempts
}
$Metadata | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $FreshReadJson -Encoding utf8NoBOM
node --experimental-strip-types $FoundationBuilder $FreshReadJson $FoundationConfig
```

此次因现网遗留单独退役了旧租户和 Cell 旧网络，并核对、补齐了 Cell 栈角色权限。 [配置生成器](../outputs/platform-live-deploy-20261201/build-permanent-foundation-config.mjs) · [基础设施实施回执](saas-first-open-ecs-migration-plan.md#platform-live-deploy-media-cell-review-20261201)

<a id="platform-control-bootstrap-history"></a>

### 6.2 私有控制库初始化、回执和撤回

下列命令用于记录该次结构导入和控制库初始化。`$ControlStage` 当时使用本机 `outputs/t43-first-cutover-20261201` 内的材料。原包绑定了当时的 RDS 地址、指纹、角色、路径和回执。

1. 在 AWS CloudShell 控制台建一个本轮获批的 VPC 环境，选择经核对的 VPC、子网及专用安全组。只为该组开通到目标 RDS 的 TCP 5432，核对 ENI 和规则。终端运行 `node -v; psql --version; tar --version | head -1` 查看实际验证工具版本。
2. 源结构需重新导出时，从本机专用进程提供已核对的 Neon `DATABASE_URL`。`node (Join-Path $ControlStage 'control-schema-neon-inspect.mjs')` 核对指定 Neon 源的目录及账本。在源盘点、四个 schema 清单和固定 pg_dump 材料齐备后，`node (Join-Path $ControlStage 'control-schema-neon-export.mjs') --current-app` 通过 verify-full TLS 仅导出四个现行 schema 的结构。本次在隔离的 PostgreSQL 16.14 上核对了适配后的结构包。归档构建器 `control-rds-import-build.mjs` 以已经适配且摘要固定的 16.14 SQL 和区域 CA 为输入，生成导入清单与 CloudShell 文本。新来源或版本须先准备适用的 SQL 和对账证据。确认实库目标为空、当前结构包和端点匹配后，在 PowerShell 运行以下命令，再粘贴到 CloudShell。

   ```powershell
   Get-Content -Raw -LiteralPath (Join-Path $ControlStage 'control-rds-cloudshell-retry.sh') | Set-Clipboard
   ```

   该包无位置参数，使用包内绑定的 RDS 主机和 CA，向终端私下输入管理员密码。一次提交结构并另开连接回读，成功标记为 `SAAS_CONTROL_IMPORT_AND_READBACK_OK`。
3. 在本机定义复制函数。依次执行 `Copy-ControlPart '01'` 至 `'06'`，最后执行 `Copy-ControlPart 'load'`。每次复制后粘贴到同一个 CloudShell。最后确认 `SAAS_CONTROL_TRANSFER_AND_NATIVE_PLAN_OK`，脚本设置 `$SAAS_CONTROL_STAGE`。若本轮执行包配有读回补件，在运行 `finish` 前用同样方法复制并粘贴 `Copy-ControlPart 'readback-fix'`。

   ```powershell
   function Copy-ControlPart($Part) {
     Get-Content -Raw -LiteralPath (Join-Path $ControlStage "platform-control-live-db-paste-$Part.sh") | Set-Clipboard
   }
   ```

4. 在 CloudShell 按顺序运行以下命令。前一条的实际输出或本轮批准清单提供后续参数。各变量是 CloudShell 中填入的值。

   ```bash
   bash "$SAAS_CONTROL_STAGE/files/run.sh" catalog
   bash "$SAAS_CONTROL_STAGE/files/run.sh" baseline "$DB_OID"
   bash "$SAAS_CONTROL_STAGE/files/run.sh" plan "$DB_OID" "$ROLE_OID" "$APPROVED_UNTIL_UTC"
   bash "$SAAS_CONTROL_STAGE/files/run.sh" finish "$DB_OID" "$ROLE_OID" "$APPROVED_UNTIL_UTC" "$PLAN_SHA256"
   ```

   | 子命令 | 参数来源和作用 |
   |---|---|
   | `catalog` | 只读核对库名、TLS、目录指纹和空账本，取实际 `DB_OID`。 |
   | `baseline` | `DB_OID` 来自目录回读。登记与恢复结构匹配的 `0001–0010`，执行 `0011–0013`，回读迁移角色 `ROLE_OID`。 |
   | `plan` | 使用上述两个 OID 和本轮批准截止的 UTC 时间，生成绑定 `0014` 的计划摘要。 |
   | `finish` | 加入本轮批准的 `PLAN_SHA256`。先核对 13 条账本，再执行 `0014`，独立回读 14 条，禁用临时迁移登录并回读 Web／Stripe 角色最小授权。 |

5. 在本机运行 `Get-Content -Raw -LiteralPath (Join-Path $ControlStage 'platform-control-live-runtime-paste.sh') | Set-Clipboard`，粘贴到原 CloudShell，确认 `SAAS_CONTROL_RUNTIME_TRANSFER_OK`。预先保留本轮同工作区合成订单使用的 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE` 在本机 PowerShell 进程内。首次建立该合成会话时，可以在本机运行以下两条命令，第一条生成一次性会话材料，第二条等待 CloudShell 交接后生成两套固定版本 Secret。已建好的夹具使用仍有效的同工作区验收会话。

   ```powershell
   $env:TECHLONG_PLATFORM_ACCEPTANCE_COOKIE = 'saas_session=' + (node -p "require('node:crypto').randomBytes(32).toString('hex')")
   node (Join-Path $ControlStage 'platform-control-live-runtime-operator.mjs')
   ```

   同一个 CloudShell 执行以下命令。`RDS_PRIVATE_IPV4` 取本轮 RDS 私网回读，`--fixture` 创建一笔草稿合成订单和待付款并独立验证，不触发实际支付。

   ```bash
   read -r -s -p 'RDS admin password: ' admin_password
   printf '\n'
   PGPASSWORD="$admin_password" node "$SAAS_CONTROL_STAGE/files/platform-control-live-runtime-cloud.mjs" "$DB_OID" "$RDS_PRIVATE_IPV4" --fixture
   unset admin_password
   ```

   两终端在本机私下交接 `PLATFORM_CONTROL_RUNTIME_CHALLENGE=`、`PLATFORM_CONTROL_RUNTIME_ENVELOPE=` 及 `PLATFORM_CONTROL_RUNTIME_SQL_OK=`。收到 `SAAS_CONTROL_WEB_ACCEPTANCE_FIXTURE_READBACK_OK` 和 `PLATFORM_CONTROL_RUNTIME_SECRET_BINDINGS=` 后，汇总实际迁移、权限、记录和 Secret 版本证据。密码、Cookie 和加密交接行留在本机。
6. 本次使用 `node --experimental-strip-types (Join-Path $ControlStage 'platform-control-live-build-receipt.mjs')` 汇总已知回执，生成 `techlong/platform-control-readiness/v1` JSON。原生成器固定读取历史文件名并使用独占写入，同名历史输出已存在。新回执必须绑定本轮实际栈、RDS、`0014` 回读、两套登录、Secret 版本与合成订单。
7. 按本轮批准撤回临时入站。历史核销工具的调用形状如下。输入本轮准确的临时源组、规则及 ENI，预期原 Web 和租户入站均保留。

   ```powershell
   $Cleanup = Join-Path $ControlStage 'control-schema-network-cleanup.mjs'
   node $Cleanup revoke $SourceGroupId $IngressRuleId
   # 原 CloudShell 执行 exit 后，在控制台删除本轮环境，再运行下一行
   node $Cleanup delete $SourceGroupId $IngressRuleId --environment-closed $EniId
   ```

   `revoke` 取消本轮 RDS 入站并回读。`delete` 确认 ENI 已释放后删除专用组并独立核销。 [控制库实际实施及回执](saas-first-open-ecs-migration-plan.md#platform-live-deploy-control-init-status-20261201)

<a id="platform-access-iam-history"></a>

### 6.3 Web 访问栈补件

本次访问栈补件的入口为 `node outputs/platform-live-deploy-20261201/run-platform-web-step3-access-iam.mjs --check-local $AccessReviewSha256`。其 `--apply $AccessReviewSha256` 在批准后创建并逐项比对变更集，执行并独立回读权限。这份入口硬绑定已完成的历史补件。未来缺权须用新的现网 Original、差异、权限回读和批准生成对应执行材料。

<a id="platform-test-data-import-history"></a>

### 6.4 Neon 测试数据导入

Sandbox 旧测试数据在 Web 上线后独立导入。以下命令记录本次工具的实际调用顺序。原包、摘要、一次性执行记录均已消费。再做一批须先生成当前盘点、加密包和新审批，并绑定相应脚本。正式逐库切换保持暂停。

| 位置与命令 | 参数与作用 |
|---|---|
| 本机 `node "$DataStage/control-test-data-import.mjs" --export $ImportApproval` | `$DataStage` 为受控材料目录。导出入口按准确导入清单使用专用进程的 Neon `DATABASE_URL` 和私下输入的口令。只读导出，成功产生加密包与回执。本次初次导出停止。 |
| 本机 `node "$DataStage/control-test-data-import-export-retry.mjs" $SourceRetryApproval` | 本次源端补件允许一次 Neon 只读。发现旧目录关系问题后保存加密隔离包。 |
| 本机 `node "$DataStage/control-test-data-import-catalog-recover.mjs" --inspect`，审定后同入口 `--seal $CatalogApproval` | 本地分类旧模板状态，按目录补件批准封存加密包，得到 `T43_CONTROL_TEST_DATA_EXPORT_READY`。两条命令均无新增 Neon 连接。 |
| 本机 `node "$DataStage/control-test-data-import-guarded-network.mjs" preflight $GateApproval`，再同入口 `prepare $GateApproval` | `$GateApproval` 为当次输入门禁清单摘要。先核对身份、RDS 和现网，再准备本次源组及出站。凭 `source-ready` 的 VPC、子网及组在控制台打开一次 VPC CloudShell。 |
| 本机 `node "$DataStage/control-test-data-import-terminal.mjs" $GateApproval \| Set-Clipboard` | 将本批命令粘贴到 CloudShell。先私下输入加密包口令、RDS 管理员密码及新管理员密码，等待 `T43_CONTROL_TEST_DATA_INPUT_READY=`。 |
| 本机 `Get-Clipboard -Raw \| node "$DataStage/control-test-data-import-guarded-result.mjs" --ready $GateApproval` | 只复制上一行就绪回执到本机剪贴板。该命令登记一次性进程标识、目标摘要和实际到期时间。 |
| 在本机另一个 PowerShell 窗口运行 `node "$DataStage/control-test-data-import-guarded-network.mjs" arm $GateApproval` | 等待 `ingress-ready`。回到同一 CloudShell 输入就绪回执的完整 `runSignal`（`RUN` 加本次 ID）。该操作一次提交并另开连接对账。 |
| 本机 `Get-Clipboard -Raw \| node "$DataStage/control-test-data-import-guarded-result.mjs" --record $GateApproval` | 剪贴板只放实际 `T43_CONTROL_TEST_DATA_RESULT=` 或 `…STOP=` 整行。记录提交是否确认及独立回读结果。等待 `access-withdrawn`，确认入站和出站均已撤回。 |
| 本机 `node "$DataStage/control-test-data-import-guarded-network.mjs" close $GateApproval --console-deleted` | 先在 CloudShell 执行 `exit`，并在控制台删除当次环境。该命令确认 ENI 释放后核销专用组，独立核对原 RDS。 |

本次回执为 38 条测试记录、1 条管理员凭据，已提交且独立回读。临时规则、CloudShell、ENI 和安全组均已核销。 [实际导入及撤回记录](saas-first-open-ecs-migration-plan.md#t43-sandbox-control-test-data-20261202)
