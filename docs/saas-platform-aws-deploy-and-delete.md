# SaaS 平台 AWS 常驻部署与整套删除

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
| `ops/platform-hosting-deploy-v1/delete-platform.mjs` | 先列出整个平台的删除清单和数据影响。用户确认该清单后执行，逐项给出已删除、已解除关联、等待删除或受阻的结果。 |

两个脚本使用 JS／TS，均提供独立命令行入口。约定 `plan` 生成可读清单，`apply` 按已确认的清单摘要执行并核验结果。执行前匹配 AWS 身份、账户、区域、平台环境、栈和实际物理资源标识。同一环境同时只允许一个部署或删除操作推进。整套删除由同一部署管理员通过删除入口发起，单独批准删除摘要；Web 和开通子进程只持日常运行权限。保留 `deployHosting` 的原试装调用契约及历史回执。[原部署函数](../ops/platform-hosting-deploy-v1/deploy.mjs) · [现有命令行适配](../ops/platform-hosting-deploy-v1/local.mjs) · [原 Web 撤回逻辑](../ops/aws-sandbox/first-open-shared-install-candidate.mjs)

**每一步都先复用。** 从该行列出的现有入口和测试开始。能直接调用就直接调用，只有目标、输入或输出不同就优先做最小适配，已有逻辑覆盖不到的部分才新增。若发现更合适的现有实现，优先使用它，并在第 6.1 节同一行记明实际复用了什么、为何还需新增。旧试装的适用范围和批准只约束原执行，本次动作按本次目标和清单核对。

## 2. 部署平台

沿用定稿架构。平台与租户在同一个 VPC，共用一台公网 ALB 和一个私有 Amazon RDS for PostgreSQL 16.14 实例。SaaS 使用 `techlong_control`，租户使用各自的 database。Web 和租户 API 各有自己的 Fargate 服务。软件由 GitHub Actions 直接发布到 ECR，部署脚本使用已发布的镜像摘要。[共享架构](saas-first-open-shared-alb-rds-change.md#traffic) · [数据库边界](saas-first-open-shared-alb-rds-change.md#databases) · [镜像发布](saas-first-open-direct-ecr-change.md)

新平台栈提供一个私有 S3 桶。每个新租户的文件位于 `tenants/<SaaS 实例 ID>/`，任务角色的 AWS 权限按前缀划分。共享 CDN 只提供商品图片。部署先核对旧代退役回执，再核对新桶、所有者和 CDN 绑定。逐租户退役时清除本租户前缀内的全部对象版本，整套平台退役时处理整只桶。 [存储模板](../lib/deployments/execution/first-open-shared-media.mjs)

| 顺序 | 优先复用什么 | 本步只补什么 | 通过条件 |
|---|---|---|---|
| 1. 准备常驻环境 | `renderFirstOpenSharedInstallCandidate` 已生成平台环境和 Cell 引用模板。沿用其 VPC、子网、共享 ALB、私有 RDS、证书和域名配置，并复用现有栈模板及物理 ID 的读取逻辑。[共享安装模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L376) · [栈读取](../ops/temporary-idle/environment-cfn.mjs#L48) | 在 `deploy.mjs` 接通首次创建、已有栈按差异更新和无变化返回。旧入口要求同名栈为空且按两小时试装，常驻执行按实际栈和生命周期绑定。[旧入口检查](../ops/platform-hosting-deploy-v1/cloud.mjs#L32) | 资源归属与实际输出可核对。相同版本再次执行得到“已就绪”，Web 更新复用原 RDS、ALB。清单外的数据库替换停在提交前。 |
| 2. 接入 SaaS 控制库 | 沿用原生 RDS 连接与 TLS 校验、`0014` 工具对 `0001–0013` 迁移记录及提交结果的检查。既有 Neon 数据导入和对账沿用 T4.3 的独立流程。[RDS 适配](../db/postgres-rds.ts) · [0014 工具](../scripts/apply-reviewed-first-open-rds-0014.ts#L168) · [控制库切换](saas-first-open-ecs-migration-plan.md#t43-persistent-target-control-first-20261201) | 将独立初始化或迁移的回执与这次 RDS 实例、端点、库名、Web 和支付回调的角色及 Secret 版本对应起来。缺回执时保存已就绪的环境，齐备后从发布 Web 继续。 | 目标和回执一致。日常发布复用原库，已导入的订单和付款记录可读。 |
| 3. 发布 Web | 取共享安装模板的 `shared-native-web` 阶段。它已生成固定镜像和 Secret 的任务定义、ECS 服务、目标组绑定和域名记录。默认 Web 入口及其按单子进程沿用现有实现。[Web 模板阶段](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L401) · [子进程入口](../ops/platform-hosting-v1/first-open-web-child.ts#L82) | 用前两步的真实输出，把该模板接入本次 CloudFormation 发布，等待 ECS 收敛并记录实际版本。开通启用时仍由同一子进程顺序执行 Worker → Management → Inspector。 | 运行镜像摘要匹配，服务稳定，ALB 目标健康，域名指向本环境。部署本身领取的客户订单为零。 |
| 4. 验收上线或报告失败 | 复用现有冒烟检查对 `/api/health` 返回内容和 `/login` 页面的断言，以及 Web 模板里的 ECS 发布失败自动回滚配置。现有冒烟脚本使用本机地址。[HTTP 断言](../ops/platform-hosting-v1/smoke.mjs#L11) · [ECS 回滚配置](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L338) | 对实际域名使用相同断言，接入已有应用读路径核对一条约定的控制库记录。汇总 ECS、CloudFormation 和应用的实际结果。 | 指定版本、域名访问、目标库回读均通过才记“已上线”。确认旧版恢复且原记录可读才记“已回滚”。首次失败或结果未明时保留现场和共享数据。 |

已有订单的对账和数据回退由数据库切换流程负责。Web 版本回滚时保持控制库的唯一写入点，必要的数据回退按 T4.3 停写、对账后处理。后续发版只核对所需数据库版本和绑定。本地 SaaS 使用现有 Neon 测试库，本地租户服务使用用户已有数据库。本地租户库未启动时通知用户启动。[分环境规则与切库顺序](saas-first-open-ecs-migration-plan.md#rds-migration)

## 3. 删除整个平台

**全量模式删除指定平台及其全部租户的专属资源。** 定向模式使用已有的栈和资产归属回执，适合回收已知环境并保留指定资源。两种模式均检查目标栈的物理成员和导出依赖。删除共享 RDS 会同时清除 SaaS 控制数据和该实例中的租户数据。

外部系统也使用的实体按实际使用者处理。共用 Route 53 托管区时删除本平台的域名记录，保留其他业务记录和托管区。共用 S3 桶时清除本平台拥有的对象及版本。专属本平台的托管区或桶则删除实体。仍需营业的租户须先迁出并核实接管。若同一 RDS 实例还承载外部业务库，暂停删除实例，先核实归属并确定迁出或按库处置的范围。GitHub 仓库、Stripe 账户、原 Neon 源及用户本地数据库在 AWS 删除范围之外。[现有共享资源归属](saas-first-open-shared-alb-rds-change.md#acceptance)

### 删除清单必须覆盖什么

以下按实际出现的资源盘点，同时涵盖栈内、栈外、历史遗留、全局服务和跨区域副本。每个对象记录准确标识、归属证据、使用者、处置动作和最终核对方式。栈清单、部署回执、资源关系和服务侧清册交叉核对，名称和标签仅用来找候选。

| 资源 | 清理边界 |
|---|---|
| 运行与入口 | 平台和各租户的 ECS 服务、任务、任务定义、专属集群，ALB、监听器、规则、目标组、信任库、域名记录及专属证书。专属注册域名以注册清册消失为终态，注册局拒绝删除时登记为未完成。有买家静态站点时包括对应的 CloudFront 分配及源站关联。有历史开通入口时包括其 Lambda、触发器和专属权限。 |
| 数据与备份 | 平台专属 RDS 实例及两类业务库、参数组、子网组、自动备份、手工快照、跨区副本和实际存在的 AWS Backup 恢复点。清单明示数据丢失范围及最后一份可恢复副本。整套删除跳过最终快照并删除自动备份。专属副本或其他平台资源要求保留时，预览标明冲突并拒绝执行。[RDS 删除与备份规则](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_DeleteInstance.html) |
| 存储、镜像与历史记录 | S3 媒体、基线、发布和证据对象，含历史版本、删除标记和未完成的分段上传。另核对 ECR 平台与租户镜像及专属仓库、DynamoDB 归属记录与专属表及备份、项目专有的历史日志组。共用服务按对象归属处理。[S3 清空规则](https://docs.aws.amazon.com/AmazonS3/latest/userguide/empty-bucket.html) |
| 网络、身份与密钥 | 平台专属 VPC、子网、路由及关联、网关端点、安全组和规则，以及查实的旧 ALB、NAT、EIP、接口端点或对等连接。清理专属 IAM 角色、策略、发布信任、Secret、KMS 客户管理密钥及关联。共用网络、身份和密钥只移除本平台专属关联。AWS 托管密钥记录归属。[KMS 删除规则](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html) |

### 删除顺序与完成条件

| 顺序 | 优先复用什么 | 本步只补什么 | 通过条件 |
|---|---|---|---|
| 1. 预览并确认 | 复用部署清单、按栈 ID 读取的原始模板和物理标识、模板引用解析。Cell 已有栈资源分页读取，另有栈输出使用者的核验逻辑。[栈与依赖读取](../ops/temporary-idle/environment-cfn.mjs#L16) · [Cell 分页读取](../lib/deployments/execution/aws-sdk-shared-cell-cleanup-deletion.ts#L506) · [栈输出使用者核验](../ops/aws-sandbox/first-open-shared-trial-list-imports-proof.mjs#L7) | 在已有盘点上补齐各租户、栈外和跨区资产、备份及外部使用者。复用各服务已有的分页读取，将完整结果合并为本平台的一份删除清单。 | 预览产生的 AWS 写入为零。用户能看清哪些数据将永久失去、最后一份可恢复副本的处置或确无备份。归属、目标或处置有出入时，停在受影响动作前。 |
| 2. 停止产生新资源和写入 | 复用子进程的启动和退出记录，以及 `renderFirstOpenSharedWithdrawal` 对新审批已冻结、在途子进程及结果不明的执行均为零的检查。该函数核验传入的证据，冻结动作须由相应入口执行。[进程记录](../lib/deployments/execution/ecs-first-open-dispatch-store.ts#L159) · [撤回前检查](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L427) | 接通本环境实际的发布、开通和支付写入控制，核清在途任务和支付回调，生成本轮排空证据。把清单和脱敏记录保存到平台之外的指定位置。 | 已确认停止写入和排空。受永久记录或保留期约束的待删对象列为受阻，并说明与全删目标的冲突。[执行手册](aws-auto-deployment-execution-runbook.md) |
| 3. 按依赖删除 | 复用已覆盖目标的撤回逻辑、单次写入记录和变更集预览核验。现有 Cell 删栈适配器受自身范围限制，RDS 专项退役只验过固定试装对象。可提取共用的请求及校验逻辑，保留原入口的范围限制。[单次写入记录](../ops/temporary-idle/environment-cfn.mjs#L63) · [Cell 删栈适配器](../lib/deployments/execution/aws-sdk-shared-cell-cleanup-deletion.ts#L590) · [RDS 变更集执行](../ops/aws-sandbox/first-open-rds-only-stages.mjs#L142) | 依本次清单先撤工作负载、入口及引用，再清 ALB、RDS、存储和网络，最后清理无使用方的身份及密钥。逐类调用已有适配器，只给尚未覆盖的资源补删除操作。 | 专属整栈核对无外部依赖后可删除，混合归属的栈只移除平台对象。RDS 删除保护和保留策略只在明确批准的整套删除中处理。独立核验通路可用。 |
| 4. 逐项核销 | 复用 RDS 专项已有的按物理标识回读，以及对资源仍在、确已消失、结果未确认的判定。复用第 1 步盘点逻辑和第 3 步逐项执行记录。[资源读回判定](../ops/aws-sandbox/first-open-rds-only-exit.mjs#L179) | 排空后复核清单再开始删除。逐项读取资源终态，按原账户和区域范围再盘点，列出遗漏和异步删除项。 | 分页不全、无权读取、出现清单外残留或状态未明均记未完成。Secret 在恢复期或 KMS 密钥待删除时显示实际状态，再次核对已确认消失的对象时无需重发删除。[Secret 恢复期](https://docs.aws.amazon.com/secretsmanager/latest/userguide/manage_delete-secret.html) · [KMS 等待期](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html) |

**完成标准。** 平台专属资源和数据副本均已清除，外部共用资源上的平台专属对象和关联均已解除，待删、未知和未核对项均为零。AWS 留下的只读历史记录单列。报告列出仍可能计费的保留项或待删项，账单滞后部分与资源核销分开呈现。删除结果未知时先核对原请求，同一清单再次运行时跳过已确认消失的对象。[历史试装清理的实际边界](aws-platform-hosting-w7p-cleanup-observed.md) · [既有临时启停工具](aws-environment-tool.md)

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

node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs plan --config delete.json --profile $DeployProfile --out delete-plan.json
node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs apply --config delete.json --profile $DeployProfile --plan delete-plan.json --approve $DeleteSha256
```

- 两份配置的 `scope` 都指定 `partition`、`account`、`region`、`environment`、`stackName`、`principalArn`、`coordinationTable`。真实执行使用平台外的 `techlong-platform-operation-coordination` 表，分区键是字符串 `operationKey`。在配置顶层填其准确 `coordinationTableId`。部署与删除通过同一平台栈名协调。每次云写先记录意图。执行中断留下活跃锁时，先按实际云端状态独立核销。
- 部署配置的 `inputs` 沿用共享安装渲染参数，包含两份 Original 原文、网络证据、入口、RDS、身份与固定镜像。此版部署实参绑定现有 Sandbox 栈和 `console.sandbox.techlong.cloud`。缺 `controlReceipt` 时，先保存常驻环境。独立库工作完成后更新配置、重新预览，使用新摘要从 Web 阶段继续。验收使用操作者已有的同工作区会话，私下通过进程环境提供 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE`。
- 删除配置的 `deletion` 指定同一管理员的独立删除范围、准确平台栈 ID、租户及历史栈、区域、栈外归属凭证、数据库和备份处置及冻结对象。预览输出会列出依赖、数据损失、保留项和读证阻塞。排空阶段从获批的私网来源使用只读角色，连接信息仅在进程环境 `TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL` 提供。进程等待和资源待删状态均写入回执。
- 部署身份可直接生成整套删除预览并执行其独立批准的清单。预览继续核对现场证据及 AWS 读取尝试次数。
- 已有明确清单时，在删除配置设 `deletion.inventory: "scoped"`，填完整的 `deletion.platformStackId`。沿用 `stacks` 的 `stackId`、归属证据和范围，混合栈的 `logicalIds` 只列实际移除的成员。栈外 `assets` 沿用物理 ID、区域、动作、归属、消费者、证据与身份摘要。要保留的 ECR 库使用 `action: "retain"`。如果仓库仍是待删栈或待移除逻辑成员，预览会指出冲突。已知跨区备份补入 `deletion.regions`。独立的旧备份用物理 ID 单列。定向模式查清单内对象及其依赖，无需重新扫描全账户。
- `--approve` 使用同一份预览输出的 `sha256`。定向清单的策略是 `delete-scoped/v1`，全量清单是 `delete-all-owned/v1`。默认把回执写入清单旁的 `delete-evidence`，也可显式给出 `--evidence`。异步操作用同一份清单继续回读，已提交的动作不会重发。回执单列 `remaining`、`retained` 及可能继续计费的资源。
- 只有在明确接受跳过 SQL 排空的定向清单中才设 `deletion.freeze.skipDatabaseDrain: true`。该选项进入摘要。入口照常冻结并核对运行资源，核对 RDS 的物理身份与已审批库清册。回执记录 SQL 活动未查。其余情况沿用原排空流程。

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
| `repository`、`release`、`publication` | 准备工具查找或创建私有 ECR，使用不可变标签、推送扫描和默认加密。空仓可完成基础资源准备。后续发布时登记 `release.image`（完整 `仓库@sha256:…`）和 `release.sourceCommit`。GitHub Actions 发布和相应权限仍属于独立授权阶段。 |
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

已批准的首次安装中断后，仍用原配置、计划和摘要执行 `apply`。入口按该摘要核对对应变更集、物理栈 ID、模板和执行状态，确认已完成的创建步骤直接回读；仍待执行的原变更集沿用原审批。变更集归属或前次写入状态无法确认时，结果保留待核对状态。

更新旧平台时，计划列出退役的 8443 监听器、跨栈出口和网络变化。先停止旧开通并核对在途任务，迁走仍依赖旧管理监听器的租户规则。工具检查导入方和监听器规则，遇到仍启用的旧开通、外部导入或活跃旧规则会报告阻塞。符合退役条件时，先更新 Cell 移除导入，再更新平台。旧 Trust Store 及其材料按实际依赖和独占归属单列处置。

**第 2 步准备控制库。** 用实际栈 ID 将 `target.json` 切到 `update`，填入 `control`。控制库操作者从获批私网来源运行以下命令。`TECHLONG_PLATFORM_RDS_CA_FILE` 指向本轮区域 CA，`TECHLONG_PLATFORM_CONTROL_ADMIN_RDS_URL` 从私有进程环境读取目标管理员连接，要求 `sslmode=verify-full`。Web 和 Stripe 运行账号的 Secret 预先固定到实际版本，初始化时使用独立的 24–128 位字母、数字、下划线或连字符密码。`TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN` 由操作者私下生成 32 个随机字节并转换成 64 个小写十六进制字符。首次初始化用它为合成订单创建四小时验收会话，数据库只保存哈希。Web 验收在私有环境变量 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE` 中使用同一会话的 `saas_session=<token>`。

新增控制库固定版本引用后先按当前管理员运行两条准备命令。先预览已列出的运行策略差异，再执行该计划。仅原运行策略有差异时由工具更新独占 Web 执行角色，基础资源继续复用。随后生成控制库配置。

```powershell
npm.cmd run foundation:prepare -- "$Materials" --profile "$DeployProfile"
npm.cmd run foundation:prepare -- "$Materials" --profile "$DeployProfile" --apply
$ControlConfig = Join-Path $Materials 'deploy-control.json'
$ControlPlan = Join-Path $Materials 'control.plan.json'
npm.cmd run foundation:config -- "$Materials" --out "$ControlConfig"
node --experimental-strip-types "$Ops/prepare-platform-control.mjs" plan --config "$ControlConfig" --profile "$DeployProfile" --out "$ControlPlan"
$ControlResult = node --experimental-strip-types "$Ops/prepare-platform-control.mjs" apply --config "$ControlConfig" --profile "$DeployProfile" --plan "$ControlPlan" --approve $ApprovedControl --evidence "$Evidence" | ConvertFrom-Json
if ($ControlResult.ok) {
    $ControlResult.controlReceipt | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath (Join-Path $Materials 'control-readiness.json') -Encoding utf8NoBOM
}
```

初始化路径先核对空库和数据库 OID，再以一个事务应用仓库基线、登记 14 条迁移账本、建立分角色权限和一笔合成订单。提交后换连接复核账本和角色，再分别用固定版本凭据登录。该初始化完成后的就绪回执可独立回读。已有符合范围的就绪回执可直接放到材料目录。已具备 `0001–0013` 账本和迁移角色的环境可先使用 [5.3 的 `0014` 入口](#53-准备私有控制库就绪回执)，给两条命令都加 `--target "$Materials/target.json"`，并使用同一份区域 CA。Web 和 Stripe 用独立数据库身份。新环境的 Sandbox 专用结账及开通由各自业务验收授权。

业务基线在事务内以 `public` 为默认建表 schema，系统目录继续优先用于查询。独立回读核对业务表的实际 schema，并核对当前环境的账号、区域、Cell、租户域名和平台域名。第二环境初始化后的旧 Sandbox 基线记录为 `inactive`，原基线文件及既有迁移校验和保留。

**第 3、4 步发布并验收 Web。** 补 `release` 字段及 `control-readiness.json`。每次改材料时，使用新的 `--out` 文件保留原配置和批准。发布计划回读固定版本、模拟运行角色权限并核对域名。`apply` 回读 ECS 运行摘要、目标组和 DNS，再走实际域名访问健康、登录和合成订单。已就绪的同版返回 `ALREADY_READY`。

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

**验收 Cookie 到期后续发。** 沿用同一环境、控制库配置和原合成订单。会话过期后从获批的私网来源预览续发。执行前在私有环境变量 `TECHLONG_PLATFORM_CONTROL_ACCEPTANCE_TOKEN` 提供新生成的 64 位小写十六进制令牌。续发操作只更新原验收会话，有效期四小时。

```powershell
$RenewalPlan = Join-Path $Materials 'acceptance-session.plan.json'
node --experimental-strip-types "$Ops/prepare-platform-control.mjs" renew-session plan --config "$ControlConfig" --profile "$DeployProfile" --out "$RenewalPlan"
node --experimental-strip-types "$Ops/prepare-platform-control.mjs" renew-session apply --config "$ControlConfig" --profile "$DeployProfile" --plan "$RenewalPlan" --approve $ApprovedRenewal --evidence "$Evidence"
```

将新令牌通过私有环境变量 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE` 传给同版本部署验收，格式为 `saas_session=<新令牌>`。验收成功返回 `ALREADY_READY`。令牌和 Cookie 留在进程环境，计划和证据只记录作用域、订单和到期时间。

**整套删除。** 在同一环境的 `target.json` 添加 `deletion`。整套删除沿用同一部署管理员 Profile，历史 `deletion.principalArn` 仍可保留供单租户及失败开通专用退役流程；整套删除使用目标的 principalArn 并单独绑定新的删除审批。`freeze` 绑定全部入口规则、服务、其他写入来源以及 `controlDatabase` 的实例标识、资源 ID、主机、库名和只读角色。`databases` 逐库确认归属、备份去留及移交。通过 `stacks`、`assets`、`containers` 和 `regions` 补充租户栈及栈外资源的准确范围和依赖证据。删除计划回读本环境归属标记及物理 ID，列出外部共享资源和相关对象。配置提供的运行 Secret 默认列为保留，可在已确认独占归属后单列处置。环境共用的 VPC、互联网网关、路由表、Gateway 端点、DNS 区、证书、信任存储、KMS、ECR 和协调表由原所有者持有。带平台独占准备回执的 VPC 和网关须通过实时关联和依赖核查，先清理下游栈和子网等资源，再解除并删除网关，最后删除 VPC。`TECHLONG_PLATFORM_RDS_CA_FILE` 和 `TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL` 供私网排空及最后回读使用。

独占网络预览需要 EC2 网络依赖读取、`route53:ListHostedZonesByVPC`、`rds:DescribeDBSubnetGroups` 和针对现有子网的 `ram:ListResources`。依赖不明时停止。执行使用已核对网络的 `ec2:DetachInternetGateway`、`ec2:DeleteInternetGateway` 和 `ec2:DeleteVpc`，执行前再次核对归属与引用。共享 VPC 连同关联的互联网网关保留。

```powershell
$DeleteConfig = Join-Path $Materials 'deploy-delete.json'
$DeletePlan = Join-Path $Materials 'delete.plan.json'
npm.cmd run foundation:config -- "$Materials" --out "$DeleteConfig"
node --experimental-strip-types "$Ops/delete-platform.mjs" plan --config "$DeleteConfig" --profile "$DeployProfile" --out "$DeletePlan"
node --experimental-strip-types "$Ops/delete-platform.mjs" apply --config "$DeleteConfig" --profile "$DeployProfile" --plan "$DeletePlan" --approve $ApprovedDelete --evidence "$Evidence"
```

逐项查看 `independentInventory`、`retained`、`remaining` 和 `blockers`。保留材料目录里的准备回执并用上面的短命令生成删除配置。回执中的独占 Hosted Zone、证书、Trust Store 和本次创建的验证记录由删除预览复核实际标签、归属和引用后纳入范围。共享资源保留；无法完整枚举消费者的 RDS CA Secret 单列为保留。`DELETION_VERIFIED` 需要再次确认获批目标的状态和外部共享资源。部署失败的处理由部署工具回读本次结果与原 Web，独立删除入口只接受自己的计划。 [离线验收源文件](../tests/platform-deployment-portability.test.mjs)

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

旧测试数据是 Web 上线后的独立导入。本次已提交并回读 38 条测试记录和 1 条管理员凭据。再做一批需要当次盘点、加密包及批准。原执行工具和步骤见 [测试数据导入记录](#platform-test-data-import-history)。T4.3 正式逐库切换保持暂停。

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
