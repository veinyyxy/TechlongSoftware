# SaaS 平台 AWS 常驻部署与整套删除

**2026-12-01（温尼伯）｜脚本已实现、离线验收通过。** 部署脚本负责把使用 RDS 的 SaaS 网站发布到指定域名。独立的删除脚本负责在平台退役时，清除该平台环境在 AWS 上拥有的全部资源和数据。

T4.3 正式逐库切换与对账保持暂停。Sandbox SaaS 常驻部署第 1–4 步均已验收。后续实际部署、恢复 T4.3 和整套删除分别以对应的用户授权为准。[执行手册](aws-auto-deployment-execution-runbook.md) · [主线状态](aws-auto-deployment-mainline.md) · [第 6.1 节](saas-first-open-ecs-migration-plan.md#first-open-current)

常驻基础设施和控制库已经完成。固定镜像的 Web 本地发布预览及现场验收清单已生成。独立访问栈 IAM 补件已更新并独立回读，两份固定版本 RDS Secret 的读取模拟均通过。Web IAM 和云端预览已于 12 月 2 日在同范围刷新，原 PowerShell 私密验收会话已匹配，SaaS Web 已按批准清单发布，域名、运行镜像、目标健康、控制库合成订单和匿名浏览器均已验收。T4.3 保持暂停。 [当前部署检查点](saas-first-open-ecs-migration-plan.md#platform-live-deploy-web-step3-local-preview-20261201)

## 1. 两个脚本的职责

| 入口 | 交付给操作者的结果 |
|---|---|
| 完成 `ops/platform-hosting-deploy-v1/deploy.mjs` | 首次部署、更新同一平台或核对已部署版本。输出网站地址、实际镜像摘要、控制库标识和上线验收结果。 |
| `ops/platform-hosting-deploy-v1/delete-platform.mjs` | 先列出整个平台的删除清单和数据影响。用户确认该清单后执行，逐项给出已删除、已解除关联、等待删除或受阻的结果。 |

两个脚本使用 JS／TS，均提供独立命令行入口。约定 `plan` 生成可读清单，`apply` 按已确认的清单摘要执行并核验结果。执行前匹配 AWS 身份、账户、区域、平台环境、栈和实际物理资源标识。同一环境同时只允许一个部署或删除操作推进。整套删除由独立运维身份从删除入口发起，Web 和开通子进程只持日常运行权限。保留 `deployHosting` 的原试装调用契约及历史回执。[原部署函数](../ops/platform-hosting-deploy-v1/deploy.mjs) · [现有命令行适配](../ops/platform-hosting-deploy-v1/local.mjs) · [原 Web 撤回逻辑](../ops/aws-sandbox/first-open-shared-install-candidate.mjs)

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

**“全删”的单位是指定平台环境，含它承载的全部租户。** 即使资源早于本版部署脚本创建、由另一座栈创建、已脱离原栈或缺少标签，只要确认专属该环境，就进入删除清单。平台与其租户共用的 ALB 和 RDS 均在清单内。删除共享 RDS 会同时清除 SaaS 控制数据和该实例中的租户数据。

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
| 整套删除实证 | 复用第 3 节的清单和服务侧核验代码。历史试装回执可对照核验项目，执行对象取自本轮清单。[历史独立核验](aws-platform-hosting-w7p-cleanup-observed.md) | 在用户指定的可销毁环境或平台正式退役时运行，取得本轮执行前清单、逐项结果及独立核对后的剩余资源数。 | 用户确认退役 Cell 整栈与集群，常驻 RDS 不保留备份。两座 ECR 仓与镜像保留，两组已核旧媒体栈纳入候选。注册域和旧 Aurora 排除。独立只读角色和 Cell 核对通过，已将正式预览的权限补齐与一次云端只读合并待批。私网排空并入正式执行。 [一次正式预览范围](saas-first-open-ecs-migration-plan.md#platform-permanent-single-live-delete-preview-20261202) |

采纳后，每项在总方案第 6.1 节记录完成项、复用的入口及实际新增差异、证据位置、与授权范围的对照、剩余项及唯一下一步。缺证保持“进行中”。整套删除的现场验收独立安排，SaaS 上线及 T5 首单均可按各自条件验收。[总方案进度与历史回执](saas-first-open-ecs-migration-plan.md#first-open-current)

### 命令行用法

两项真实 AWS 操作分别授权。以下是命令格式。本地替身测试使用 `--offline-adapter`，按同样的入口执行。

```powershell
node --experimental-strip-types ops/platform-hosting-deploy-v1/deploy.mjs plan --config deploy.json --profile $DeployProfile --out deploy-plan.json
node --experimental-strip-types ops/platform-hosting-deploy-v1/deploy.mjs apply --config deploy.json --profile $DeployProfile --plan deploy-plan.json --approve $DeploySha256 --evidence $EvidenceDirectory

node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs plan --config delete.json --profile $DeleteProfile --out delete-plan.json
node --experimental-strip-types ops/platform-hosting-deploy-v1/delete-platform.mjs apply --config delete.json --profile $DeleteProfile --plan delete-plan.json --approve $DeleteSha256 --evidence $EvidenceDirectory
```

- 两份配置的 `scope` 都指定 `partition`、`account`、`region`、`environment`、`stackName`、`principalArn`、`coordinationTable`。真实执行使用平台外的 `techlong-platform-operation-coordination` 表，分区键是字符串 `operationKey`。在配置顶层填其准确 `coordinationTableId`。部署与删除通过同一平台栈名协调。每次云写先记录意图。执行中断留下活跃锁时，先按实际云端状态独立核销。
- 部署配置的 `inputs` 沿用共享安装渲染参数，包含两份 Original 原文、网络证据、入口、RDS、身份与固定镜像。此版部署实参绑定现有 Sandbox 栈和 `console.sandbox.techlong.cloud`。缺 `controlReceipt` 时，先保存常驻环境。独立库工作完成后更新配置、重新预览，使用新摘要从 Web 阶段继续。验收使用操作者已有的同工作区会话，私下通过进程环境提供 `TECHLONG_PLATFORM_ACCEPTANCE_COOKIE`。
- 删除配置的 `deletion` 指定独立运维身份、准确平台栈 ID、租户及历史栈、区域、栈外归属凭证、数据库和备份处置及冻结对象。预览输出会列出依赖、数据损失、保留项和读证阻塞。排空阶段从获批的私网来源使用只读角色，连接信息仅在进程环境 `TECHLONG_PLATFORM_DELETE_CONTROL_RDS_URL` 提供。进程等待和资源待删状态均写入回执。
- 准备阶段可以沿用已核实的部署身份生成只读盘点。这样的清单会标为受阻。待独立删除身份和现场证据齐备后，重新生成可审批的清单。预览记录 AWS 读取尝试次数。
- 清单 `--approve` 使用本版预览输出的 `sha256`。清单须包含 `delete-all-owned/v1` 策略，旧版清单须重新预览。排空后发现清单外对象时暂停删除并登记缺项。重复执行原清单时跳过已核销对象及已经提交待回读的动作。异步资源或证据不足时，结果列出剩余对象和可能持续计费的资源。

## 5. 常驻部署命令

正式部署入口为 `ops/platform-hosting-deploy-v1/deploy.mjs`，整套删除入口为同目录的 `delete-platform.mjs`。部署脚本接收已核验的配置 JSON 和控制库回执，基于实际资源执行 `plan` 和 `apply`。

在仓库根目录使用 PowerShell 7、Node.js 22.13 或更新版本及本机 AWS CLI。现有入口绑定 Sandbox 账号 `402010193138`、`ca-central-1`、两座指定栈及 `console.sandbox.techlong.cloud`。日常更换镜像时先按 5.1 核对现场输入，再用该环境的有效回执和验收会话执行 5.4。首次部署还需准备 5.1 的基础配置和 5.3 的控制库就绪回执。

`outputs/` 由 Git 忽略。这次上线在该目录留下的脚本使用当时的资源标识、现场文件和审批状态，命令保存在第 6 节供追溯。后续部署从正式入口启动，配置和证据来自当期核验记录。 [部署入口](../ops/platform-hosting-deploy-v1/deploy.mjs) · [Git 忽略规则](../.gitignore#L59)

### 5.1 准备 AWS 身份、发布镜像、协调表和配置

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

正式生成器位于 `ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs`。将当次材料放在操作者指定的目录，设置以下变量为对应文件的实际路径。

| 参数 | 文件内容 |
|---|---|
| `--target $TargetJson` | 经审核的 Sandbox 目标和网络方案。填入下面列出的五组字段。 |
| `--observations $ObservationsJson` | 本次 AWS 只读回执。顶层是 `observedAtUtc`（实际 UTC 采集时间）及 `results`。按 `--read-scope` 的 `key` 保存各项完整原始 JSON，包含协调表回读。 |
| `--handoff $HandoffJson` | 当次平台与 Cell 的归属、依赖方和旧资源核对结果。填入下方所列字段。 |
| `--platform-original $PlatformOriginal`、`--cell-original $CellOriginal` | 与当次审核的基线摘要对应的两份 CloudFormation Original 原始 JSON 文件。保留原字节和换行。 |
| `--out $FoundationConfig` | 新的配置文件路径，供 5.2 传给 `deploy.mjs --config`。已存在的文件会被拒绝。 |

`target.json` 的五组字段如下。

| 字段 | 参数取值 |
|---|---|
| `scope` | `partition` 为 `aws`，`account` 为 `402010193138`，`region` 为 `ca-central-1`，`environment` 为 `sandbox`，`stackName` 为 `techlong-sandbox-platform-hosting-v1`，`coordinationTable` 为 `techlong-platform-operation-coordination`，`principalArn` 填当次执行用户或角色的 IAM ARN。 |
| `network` | 填 `vpcId`、`vpcCidr`、`internetGatewayId`、`mainRouteTableId`。将审核范围内全部保留子网填入 `existingSubnets`，每项包含 `id`、`availabilityZone`、`cidrBlock`、`routeTableId`。`publicSubnets` 和 `databaseSubnets` 各提供 1a、1b 两项，每项只含 `availabilityZone` 和 `cidrBlock`。 |
| `edge` | 填目标 `certificateArn`、`trustStoreArn` 和 `hostedZoneId`（仅 ID）。 |
| `databases` | 填 RDS 的 `kmsKeyArn`。 |
| `basisSha256` | 填当次已审核的两份原件摘要，键为 `platform`、`cell`，值为小写 SHA-256。用于保真验证。5.2 的现有栈渲染器继续校验适用的基线及栈差异。 |

`handoff.json` 包含当次 `observedAtUtc`、`account`、`region`、`platformStackName`、`cellStackName`（`techlong-sandbox-cell-sandbox-1`）及实际 `cellRoleArn`。归属及依赖核对通过后填 `ownersAndDependentsReviewed: true`，按当次盘点填 `legacyTenantWorkloadsRemaining` 和 `legacyCellNetworkResourcesRemaining`。两项都为零才能生成。AWS 回执及交接记录按实际采集时间检查五小时有效期。

```powershell
$Builder = 'ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs'
$FoundationConfig = Join-Path $WorkDir 'foundation-deploy.json'

node $Builder --help
node $Builder --target $TargetJson --read-scope

node $Builder --target $TargetJson --observations $ObservationsJson --handoff $HandoffJson --platform-original $PlatformOriginal --cell-original $CellOriginal --out $FoundationConfig
if ($LASTEXITCODE -ne 0) { throw '基础设施配置生成失败' }
```

`--read-scope` 只输出应从本轮获准读取取得的 13 项查询、参数和结果键。生成命令读取这五份本地文件，核对身份、协调表、网络、边缘入口、KMS、交接和原件摘要。成功返回 `FOUNDATION_CONFIG_READY`、`configSha256` 及 `awsRequests: 0`。进入 5.2 时以该步 `deploy.mjs plan` 产生的清单摘要为准。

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

已有该环境的有效回执时，取其 JSON 作为 `$ControlReceiptPath`，继续 5.4。首次初始化需要在获准的私网来源恢复结构、完成迁移、建立 Web／Stripe 运行身份与固定版本 Secret，再核对合成订单和付款。当前 `deploy.mjs` 接收 `techlong/platform-control-readiness/v1` 回执，完整的初始化和就绪回执生成尚未接入可复用的仓库入口。 [实际初始化记录](#platform-control-bootstrap-history)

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
