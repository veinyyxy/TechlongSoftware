# SaaS 变更定稿 · 平台部署与租户开通生命周期分离

平台支付由目标材料顶层 `stripe` 独立配置。付款登记待审批履约，租户开通在管理员批准后启动。已有订阅付款与续费沿用独立控制库角色及平台支付固定版本，租户运行 Secret 继续由原租户授权提供。 [Stripe 部署操作](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)

**当前开发依据为[第 8 节补充修正](#separation-development-fixes)，进行中。** 第 1–7 节继续适用，涉及控制库初始化、收款授权和联测的细节以第 8 节为准。前次通过记录只覆盖当时的测试范围。

**前次复核结论。** 平台部署与租户开通生命周期分离，离线验收通过。目标为平台部署一次，此后新增租户无需修改 `target.json` 或重新发布、重启 Web。按第 1–7 节逐项查看现有实现、证据和缺项。真实 AWS 部署与镜像发布已暂停。 [双环境动态租户隔离](#separation-dynamic-tenant-isolation) · [正式租户收款授权](#separation-tenant-payment-fixed-version) · [付款草稿恢复](#separation-checkout-draft-recovery) · [失败开通资源核销](#separation-failed-first-open-retirement) · [正式调用链续作](#separation-formal-chain) · [前次本地复核](#separation-local-audit) · [真实准备暂停台账](saas-first-open-ecs-migration-plan.md#sandbox-live-preparation-paused)

本变更调整[部署手册「正式 Web 付款与首开材料」](saas-platform-aws-deploy-and-delete.md#正式-web-付款与首开材料)中按订单准备材料和重新发布 Web 的流程。沿用[多环境部署约定](saas-platform-aws-deployment-portability.md)、[共享 ALB 与 RDS 架构](saas-first-open-shared-alb-rds-change.md)和 [Web 子进程模型](saas-first-open-web-child-process-change.md)。[总方案第 6.1 节](saas-first-open-ecs-migration-plan.md#independent-tls-portable-first-open)的既有验收记录保留，不能用作本次变更的通过证据。

本文定义本地开发与离线验收范围。T4.2 保留历史收尾和双库现场免测记录，T4.3 正式数据库切换继续暂停。AWS、IAM、实库连接、发布、客户开通及资源删除须按准确范围另行授权。

## 1. 现状与变更范围

变更前的部署工具要求在 `firstOpen.installation.orders` 写入作业、实例、工作区、计划摘要、媒体权限、清理证明和租户支付凭据引用。旧部署将清单编码进 Web 任务环境变量，审批和领取按 `jobId` 查找已安装的订单，每份清单最多 8 单。旧流程需要更新平台部署材料才能处理新付款订单。

| 时机 | 变更后的职责 | 允许改变的对象 |
|---|---|---|
| 首次安装或平台升级 | 准备公共环境，核对实际资源、运行角色和固定版本，登记环境绑定 | 平台及 Cell 栈、公共配置、平台 Web 版本 |
| 客户付款 | 登记付款、订阅、实例、部署计划及待审批作业 | 控制库中本单业务记录 |
| 管理员批准 | 核对订单及当前环境，保存本单审批范围，提交后启动一个子进程 | 本单执行记录、日志及启动权 |
| 子进程执行 | 领取一次，准备本单材料，创建租户专属资源，验证并激活 | 本单资源及其绑定、状态和日志 |
| 租户退役 | 按单独批准的退役范围核销租户对象，保留共享资源及其他租户 | 获批租户的资源与关联 |

平台软件升级、公共授权范围变化、环境迁移仍走原有部署审批。首次采用本变更时需要发布一次支持新流程的平台版本。此后新增订单不得触发平台发布。

## 2. 目标配置只保存环境级输入

保留一份人工维护的 `aws_deploy_materials/target.json`，沿用现有短命令。建议用 `firstOpen.enabled` 表达环境是否允许开通。部署工具核实环境级材料和权限后，才将现有运行开关 `TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED` 设为 `true`。缺少必要材料时保持关闭并列明缺项。订单数量不参与开关判定。

| 数据 | 权威来源与处理 |
|---|---|
| 账号、区域、域名、网络、资源前缀、部署与运行角色、容量和清理策略 | 从当前目标配置和已批准的环境策略取得，部署时核验 |
| 平台及租户镜像、基线桶与版本、控制签名公钥及签名凭据引用、数据库引导凭据及种子引用、平台 Stripe 配置 | 由部署工具按目标验证固定版本和用途，运行时通过受信任绑定取得 |
| 实际栈 ID、Cell、集群、子网、安全组、RDS、共享存储和实际角色标识 | 安装后自动回读，写入环境登记和绑定，禁止操作者逐单抄写 |
| 订单、作业、实例、部署、工作区、租户支付绑定、租户媒体角色、清理证据 | 从目标环境的控制库和实际资源回读取得，禁止进入平台部署配置及 Web 任务定义 |

- 从新配置和运行时契约中移除 `firstOpen.installation.orders`、按订单查找已安装材料的逻辑及 8 单上限。允许继续使用现有安装配置容纳公共字段。环境变量只承载必要的环境级绑定与摘要。
- 在零订单时也能完成平台安装及开通能力核验。环境就绪后，新增、付款、审批、重试、退役均不改变平台部署计划或 Web 环境变量。
- 实例数、任务数、成本和并发仍受环境策略控制。取消订单数组上限不改变实际容量授权。
- 运行时不得依赖开发机材料目录、`outputs/`、本地 Profile、历史回执或 Sandbox 默认值。缺少或混用环境材料时明确指出缺项并停止。

平台安装继续使用以下命令，`deploy.mjs` 和 `delete-platform.mjs` 的 `plan`、`apply` 用法保持不变。

```powershell
npm.cmd run foundation:prepare -- "<材料目录>" --profile "<Profile>"
npm.cmd run foundation:config -- "<材料目录>"
```

## 3. 一笔订单如何开通

```mermaid
sequenceDiagram
    participant U as 管理员
    participant W as 常驻 SaaS Web
    participant D as SaaS 控制库
    participant C as 本单 Node.js 子进程
    participant T as 租户 API
    W->>D: 付款回调验签后登记已付款订单和待审批作业
    U->>W: 批准指定实例
    W->>D: 事务核对订单和环境，保存审批快照及唯一启动意图
    D-->>W: 提交成功，返回 executionId
    W->>C: 取得启动权的 Web 副本只传 executionId
    C->>D: Worker 独立核对审批并领取一次
    C->>C: 核验容量和归属，Management 准备租户资源
    C->>D: 写入实际绑定并独立回读
    C->>T: Management 经任务私网 TLS 9443 下发配置
    C->>T: Inspector 独立回读并经买家入口检查就绪
    C->>D: 原子激活，提交后用新连接回读
    C-->>W: 子进程退出，Web 继续服务
    U->>W: 查询实例状态和过程日志
```

### 3.1 付款登记与审批

1. 复用现有购买和签名回调入口，验证付款状态、工作区、金额、币种、订阅、版本及目标环境。重复回调返回已有结果，不能重复建单或生成第二个作业。
2. 管理员仅选择实例。服务端复用 `loadFirstOnboardingReview()`，从已付款订单、实例、部署、发布记录及当前环境加载审批范围。浏览器和订单请求不得指定 AWS 账号、角色、资源 ARN、镜像、数据库或管理地址。
3. 在同一事务中锁定并复核本单，保存审批人、审批时间、环境绑定摘要、本单不可变范围与摘要、唯一执行编号和审批日志。权限不足或范围冲突时不创建执行记录。并发批准及重复点击返回已有进度。
4. 提交后由取得唯一启动权的 Web 副本，在本 ECS 任务、本容器内启动固定 Node.js 子模块。只传 `executionId`。提交失败不启动，启动结果不明先核对已有执行，禁止盲目再启动。查看日志只读。

### 3.2 自动取得原 orders 中的六组材料

| 原字段 | 获取方式 | 核验时点 |
|---|---|---|
| `jobId` | 从付款登记产生的 `deployment_jobs` 取得 | 审批时核对作业与实例、部署的唯一关系 |
| `workspaceId` | 关联付款订单、订阅、实例和工作区 | 审批及领取前核对同一归属 |
| `scope` | 读取 `deploymentId`、`appInstanceId`、`environmentId`、`planHash`、`configurationHash` 和固定镜像 `artifactRef` | 审批时冻结，子进程执行前重新比对 |
| `cleanup` | 由已批准的环境策略、本单范围、实际权限证据及核验时间生成 | 首次资源写入前确认责任身份、适用范围及有效期 |
| `persistence` | 由共享桶、媒体域名、实例 ID、租户角色实际策略及回读生成 | 核对租户前缀和权限后方可交付使用 |
| `payment` | 由环境、工作区及实例关联的获准租户支付配置取得固定版本引用 | 生成租户运行 Secret 前核对用途、归属和版本 |

不得把上述六组材料改成另一份人工维护的文件、后台逐项填报表或逐单粘贴的命令。预期值、实际回读和审批证据分别保留，不能仅凭计算出的摘要宣称已取得权限。

### 3.3 Worker → Management → Inspector

- **Worker** 按 `executionId` 从控制库独立读取审批快照，核对 Web 宿主、环境、Cell、本单有效性和固定版本。领取一次后，先核对实际容量、外部操作归属和租约，再允许创建租户 Secret、数据库或其他资源。若范围变化，停止并提示重新核定，不自动转向新环境或新版本。
- **Management** 复用原租户资源生成、基线恢复、迁移及 CloudFormation 部署逻辑。创建前查询已确认的资源绑定。同单恢复复用既有 Secret 版本与 TLS 指纹，不能覆盖非空库或接管同名异主资源。资源标识以各阶段实际回读为准，尚未创建的标识不能要求预填。
- **Inspector** 独立解析当前任务及 ENI，核对镜像、角色、Secret 版本、数据库归属及配置生效。经买家域名 HTTPS 443 检查 `/health` 和 `/ready`。公网管理路径保持 404。管理接口只允许 Web 安全组经 VPC 私网 TLS 9443 访问，保留证书、对端及本单 JWT 校验。
- 三步在同一个子进程内按序执行。失败即停，结果不明保留最后确认点。原子激活提交后用独立连接回读，回读未证实不得展示成功。日志继续写 SaaS 控制库并按实例和执行编号查询。

## 4. 控制库与时限

复用 `deployment_environments`、`deployment_environment_bindings`、`deployment_jobs`、`first_open_executions` 及 `first_open_execution_events`。将批准时可确定的范围与创建后才确定的物理资源分开保存。

| 记录 | 变更要求 |
|---|---|
| 审批快照 | 优先复用已有列和 `review_sha256`。如需扩展，新增兼容迁移，建议使用下一个可用编号，当前为 `0017`。按需补充 `environment_id`、`environment_binding_sha256`、`approved_scope`、`approved_scope_sha256`、`binding_version` |
| 实际资源绑定 | 复用 [0015 绑定表](../db/postgres-migrations/0015_first_open_resource_bindings.sql)和 [0016 受限写入函数](../db/postgres-migrations/0016_first_open_write_resource_binding.sql)。仅持有效租约的本单执行可登记，写后独立回读。沿用原绑定的不可变语义，后续才产生的栈 ID、服务和任务版本由相应阶段回执按执行编号关联 |
| 过程日志 | 只记录必要标识、状态、时间、摘要和脱敏错误。禁止保存明文密码、私钥、JWT、完整 Secret 或支付密钥 |

保留旧迁移及校验和。历史审批、已完成执行和旧资源绑定只按原版本追溯。存在未决旧执行时先核销，不得因升级、回退或缺少新字段自动再开通。

**订单等待时间、执行租约和失败资源清理分别管理。** 付款登记时不开始消耗执行租约。批准时重查付款和订阅是否有效，执行时取得新的租约及权限证据。常驻租户成功激活后不受试装资源到期规则影响。失败时仅处理归属明确且获准清理的本单新增资源。历史试装时限和旧批准不得重置、延期或挪作新订单依据。

## 5. 支付、存储和权限边界

### 支付与租户运行 Secret

平台 Stripe 独立支付第一阶段将收款就绪和租户开通分开。已有订阅付款和续费不创建实例或开通执行。需要部署租户的新购沿用环境、模板、已核验发布和付款的先后门禁。支付回调仍只登记本单事实，审批和资源创建沿用后续开通流程。已有 `firstOpen.stripe` 安装材料用于兼容旧版，第二阶段通过环境顶层 `stripe` 和 Web ECS 固定 Secret 版本部署。 [应用运行契约](saas-platform-aws-deploy-and-delete.md#平台-stripe-独立支付--第一阶段应用契约) · [增量部署验收](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-incremental)

签名有效且已核对归属的首购付款，在原履约绑定暂不可用时由 Stripe 重送。绑定恢复后，同一付款只入账一次并产生一个待审批实例。续费只更新原订阅，事务按工作区、产品、原状态和计费周期核对目标，提交后独立回读。自动开通关闭时已有合法履约的首购仍可支付，后续启动权仍由管理员审批控制。

正式租户的工作区所有者在同一平台 HTTPS 来源使用 `/api/workspaces/<workspaceId>/tenant-payment-authorization`。`GET` 仅返回授权状态与版本回执，`POST` 明确授权该工作区当前由凭据管理端确认的版本。请求不带正文，平台从受信部署绑定与工作区 ID 派生 Secret 名称。`DELETE` 使用 `GET` 或 `POST` 返回的 `ETag` 作为 `If-Match`，避免旧请求撤销新授权。授权与撤销仅登记固定版本和摘要，接口不返回 Secret ARN 或凭据。

获准的凭据管理端保存租户自己的收款材料，并为同一环境、工作区和所有者确认准确版本。元数据使用 `ManagedBy=techlong-tenant-payment`、`EnvironmentId`、`WorkspaceId`、`AuthorizedOwnerId`、`PaymentMode=live` 及 `AuthorizedVersionId`。只有唯一当前版本与这些元数据相符，才允许所有者授权。Web 授权路径只查询元数据。子进程继续在有效领取范围内读取成交订单对应的固定凭据版本。授权前已有的手工引用保留追溯，正式读取要求所有者授权证据。

平台收取 SaaS 订阅费的 Stripe 凭据只供平台付款逻辑使用。测试环境可一次配置获准的租户测试支付来源，按实例和工作区生成本单绑定。正式环境只读取租户已授权的固定版本引用。没有有效租户支付配置时，登记待配置原因，禁止借用平台密钥。若产品允许先开通基础服务再配置支付，须有明确的停用支付能力和对应验收。

租户运行 Secret 继续复用 `management_tls_private_key` 和 `management_tls_certificate`。独立生成 TLS 身份，保留业务密钥和固定版本。数据库管理、检查凭据按 `process-lease/v1` 在进程内使用，不补建旧版两个数据库 Secret。

### 存储与 IAM

所有租户共用一个 S3 桶。复用 `sharedTenantObjectPrefix()` 生成 `tenants/<appInstanceId>/`，沿用租户专属媒体角色。将其纳入受控租户资源流程，按实际角色、信任和内联策略回读归属。角色尚未创建时，仅生成预期名称及权限范围，不能伪造角色 ID 或“已核验”证据。

| 身份 | 权限范围 |
|---|---|
| Web ECS 执行角色 | 拉取平台镜像并注入获准的环境级固定凭据 |
| Web 任务角色 | 在已批准的环境和本单范围内读取所需材料、核对资源、发起受控创建。不得获得任意 IAM 管理或跨租户 Secret 读取权限 |
| CloudFormation 执行角色 | 按授权创建和管理本平台租户资源，限定角色名称、信任、权限边界、可传递角色和资源归属 |
| 租户 ECS 执行角色 | 拉取租户镜像及读取本租户指定 Secret 版本，验证新旧版本衔接、回退和旧版本退出 |
| 租户应用角色 | 仅访问本租户的 S3 前缀，不得访问其他租户数据 |

IAM 生成器必须接受真实的 `process-lease/v1` 绑定。核对首次创建、精确版本读取、任务注入、轮换和撤回所需权限。现有授权不足时明确列出最小差异另审，不以通配符替代归属核对，不要求为每笔订单重新部署平台。租户退役仅核销其专属资源、目录和关联，共享桶、共享 RDS 和其他租户保持可用。

## 6. 代码实施对照

| 环节 | 优先复用 | 本次修改 |
|---|---|---|
| 配置与部署 | [目标校验](../ops/platform-hosting-deploy-v1/permanent-target.mjs)、[环境登记](../ops/platform-hosting-deploy-v1/permanent-first-open-environment.mjs)、[部署回读](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs)、[Web 模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) | 删除订单依赖，零订单即可生成环境级开通配置，新增订单不产生平台栈差异 |
| 付款与审批 | [购买登记](../lib/purchases/portable-first-purchase.ts)、[审批存储](../lib/deployments/first-open-admin-store.ts) | 复用付款去重，审批事务保存本单范围并与唯一启动意图绑定 |
| 启动与领取 | [安装校验](../ops/platform-hosting-v1/first-open-installation.ts)、[Web 启动器](../ops/platform-hosting-v1/first-open-web-child.ts)、[子进程入口](../ops/platform-hosting-v1/first-open-child.ts) | 用按执行编号读取的控制库记录替代订单数组，审批、预留、领取核对同一范围 |
| 资源准备 | [领取后准备](../ops/platform-hosting-v1/first-open-claimed-resources.ts)、[逐单资源](../ops/platform-hosting-v1/first-open-tenant-materializer.ts)、[凭据来源](../ops/platform-hosting-v1/first-open-reviewed-credentials.ts)、[绑定存储](../ops/platform-hosting-v1/first-open-resource-binding-store.ts) | 自动解析凭据引用、生成租户材料、核验归属、受限写入和独立回读 |
| 存储与角色 | [S3 目录](../lib/deployments/execution/first-open-shared-media.mjs)、[媒体权限](../lib/deployments/execution/first-open-shared-media-access.ts)、[IAM 候选](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) | 动态核对媒体角色和前缀，修正旧凭据字段依赖 |
| 执行及清理 | [Cell 核对](../ops/platform-hosting-v1/first-open-rds-cell.ts)、[租户工作负载](../lib/deployments/execution/single-tenant-workload-strategy.ts)、[Worker](../lib/deployments/execution/worker.ts) | 分离常驻订单和试装时间规则，保留权限、容量、归属及共享资源保护 |

## 7. 离线验收与通过条件

使用同一版本工具和同一对平台、租户镜像摘要，在当前 Sandbox 配置及第二套不同账号、区域、域名、角色、网络和资源名称的模拟环境各执行一次。通过正式命令和业务入口串联，AWS、Stripe 及数据库使用本地替身。记录真实进程、真实本机 TLS 和模拟资源各自的证据。

### 每个环境只部署一次，连续开通 A、B、C

从零订单安装开始，先记录 `target.json` 的 SHA-256、平台栈、Web 任务定义版本、镜像摘要和 Web PID。模拟容量至少支持三个租户。逐笔付款、批准、领取、开通、回读，三单完成后再次对照。

| 指标 | 每个环境的预期结果 |
|---|---|
| 初次平台部署 | 1 次 |
| 订单引起的目标配置修改、平台栈更新、Web 任务定义更新、Web 重启、人工填报逐单材料 | 各 0 次，配置摘要、任务定义及 Web PID 保持一致 |
| 已付款订单、审批、独立执行、真实 Node.js 子进程、成功激活并回读 | 各 3 次，每单只领取一次 |
| 租户逻辑数据库、租户 ECS 服务、租户运行 Secret、独立 TLS 身份 | 各 3 个 |
| 共享 S3 桶及租户专属前缀 | 1 个桶、3 个互相隔离的前缀 |
| 子进程退出后 | Web 查询持续可用，三单状态和日志可区分 |

### 必测反例

1. **第九单。** 同一部署连续登记九笔付款订单。容量允许时第九单可正常审批和执行。容量不足时明确报容量限制，在创建资源前停止。
2. **隔夜审批。** 用可控时钟模拟 22:00 付款、次日 09:00 批准。另测等待 54 分 59 秒、55 分钟和 60 分钟。有效订单均可进入新的执行窗口，失效订阅、过期授权或不再匹配的范围仍须拦截。
3. **去重与恢复。** 重复付款回调、同单并发、两个 Web 副本竞争、子进程中断、写入回包丢失和提交后回读失败均不得重复创建、错误激活或自动重放。部署失败调用整套删除入口 0 次。
4. **租户与环境隔离。** 交换账号、角色、订单、证书、Secret 版本、栈、网卡或存储目录时，在首次越权写入前停止。A 失败或退役不影响 B、C 和共享资源。第二环境不得激活或改写 Sandbox 记录。
5. **正式调用链。** Web 和子进程使用同一环境的真实审批校验。真实本机 Node.js HTTPS 客户端与租户管理服务完成握手、配置下发及独立读取。仅替换外部资源接口，不直接让审批、下发和回读函数返回成功。错误证书、错误租户、错误执行编号和过期 JWT 均须拒绝。
6. **部署边界。** 缺少公共配置、授权或实际回读时，不开启相应能力。离线验收期间，AWS 调用、真实数据库连接、GitHub 推送或派发、镜像发布和真实客户操作均为零。不恢复 Launcher、按单 ECS RunTask、GitHub 客户开通派发或整套删除兜底。

实施时将实际改动、测试命令、通过与失败数、写入计数、证据路径、授权范围对照和未通过项写回[第 6.1 节](saas-first-open-ecs-migration-plan.md#tenant-opening-lifecycle-separation)，同步[执行手册](aws-auto-deployment-execution-runbook.md)、[主线](aws-auto-deployment-mainline.md)和部署文档。所有场景通过后方可登记“平台部署与租户开通生命周期分离，离线验收通过”。缺证保留“进行中”。

<a id="separation-development-fixes"></a>
## 8. 补充修正与开发验收

**交付目标。** 从空控制库装好平台后，客户付款、补齐租户收款配置、管理员审批即可开通。后续订单无需改 `target.json`、重新发布或重启 Web。沿用现有命令、共享资源和 Web 子进程，不增加逐单配置、常驻 AWS 资源或固定月费。

### 8.1 先修复四个 P0

| 修改点 | 直接改法 | 通过条件 |
|---|---|---|
| 1. 补齐发布目录 | 在[控制库初始化入口](../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs)中，先建 public 业务表，再建 `deployment_release` 及 `releases`、`instance_state` 和必要依赖。复用[现有定义](../ops/releases/schema.draft.sql)中核实需要的部分，纳入正式初始化，先于引用它们的授权和迁移执行。 | 从空库安装无须预建对象。缺表、归属冲突或结构不符时停止，不签发就绪回执。 |
| 2. 先建角色再授权 | 创建 Web、Stripe 回调、Writer、Reader、Migrator 及所需对象所有者，再统一授予连接和对象权限。保留各角色的登录限制。 | 每条 `GRANT` 执行时，受权角色和目标对象都已存在。 |
| 3. 补齐 Worker 权限 | 在[授权生成器](../ops/aws-sandbox/first-open-rds-control-grants.mjs)中给 `techlong_saas_first_open_writer` 补充 `first_open_executions` 的 `binding_version`、`environment_id`、`environment_binding_sha256`、`approved_scope` 四列 SELECT 权限。 | 按[正式领取 SQL](../lib/deployments/execution/ecs-first-open-runtime.ts)核对 Writer 实际使用的全部列，缺任一列即拒绝就绪。不得授予整表写权限。 |
| 4. 统一环境摘要 | [审批](../lib/deployments/first-open-admin-store.ts)和[启动权领取](../lib/deployments/execution/ecs-first-open-dispatch-store.ts)共用 `canonicalJson(environment)` 的 UTF-8 原文。SQL 首次引用就把 `$11` 绑定为 `text`，计算摘要用 `$11::text`，比较内容用 `($11::text)::jsonb`。 | 两处对同一环境算出相同摘要。禁止把 JSONB 重新输出的文本用于摘要。 |

完成授权及迁移后，由安装身份复用 [registerVerifiedRelease](../lib/deployments/releases/catalog.ts) 登记本环境已核验的租户发布记录。相同记录直接复用，仓库、镜像摘要或版本冲突即停止。禁止凭镜像地址自行标记 `ecr_verified`，Web 不增加发布目录写权限。

已有环境只追加缺失的兼容迁移，保留已应用文件、校验和、业务数据及历史审批。首次安装、升级、同版重跑都要换连接回读目录、角色、列权限及唯一匹配的发布记录。核对通过后才能签发首开就绪回执。

### 8.2 缺少租户收款授权时，保留原付款订单

平台 Stripe 收取 SaaS 订阅费。租户收款使用[工作区所有者授权](../ops/platform-hosting-v1/tenant-payment-authorization.ts)的固定版本。Sandbox 沿用环境级测试配置。

| 场景 | 平台行为 |
|---|---|
| 已付款，缺少有效授权 | 原实例显示“等待租户收款配置”。审批接口在写入前复核并返回缺项。新执行、子进程、领取次数和租户资源写入均为 0。 |
| 所有者补齐授权 | 原订单恢复“等待管理员审批”，无需再次付款。审批事务按环境、工作区、当前所有者和有效版本复核。通过后冻结审批范围，提交后启动一次。 |
| 审批后授权撤销或版本变化 | 子进程在读取凭据及写入运行 Secret 前复核，失效即停。禁止自动换用新版本或平台密钥。 |
| 需要重新审批 | 确认旧执行未启动或已终止、租约不再有效且未创建资源后，允许管理员对原订单重新审批，保留原快照和日志。已有部分资源先走[按单核销](#separation-failed-first-open-retirement)。结果不明先独立回读，不自动重跑。 |

复用现有页面及状态展示缺项。Web 只核对授权元数据，不读支付密钥正文。每个实例同时只允许一个有效执行，禁止修改旧审批时间、清零领取次数或删除历史记录来重试。

### 8.3 用同一份部署结果跑通离线验收

1. **先让测试识别旧错误。** 扩展[控制库替身](../tests/fixtures/platform-portable-aws.mjs)和[审批替身](../tests/fixtures/first-open-approval-db.mjs)，按正式 SQL 的执行顺序核对对象、角色、列权限、发布记录、摘要输入、唯一约束和事务可见性。只覆盖本次实际用到的语句。保留旧错误能被拦截、修复后通过的对照结果。
2. **从零订单开始。** 在两套环境分别走 `foundation:prepare` → `foundation:config` → `deploy.mjs` 基础设施阶段 → `prepare-platform-control.mjs` → 继续发布 Web。沿用现有 `plan/apply`。从生成的 Web 任务定义取得环境变量及固定 Secret 引用，由本地替身注入合成值。子进程继承同一组材料，测试不得另造安装配置或补造已核验发布记录。
3. **走正式业务入口。** [双环境联测](../tests/platform-deployment-portability.test.mjs)从购买 HTTP 和签名回调开始，经过管理员审批、真实 Node.js 子进程、Worker → Management → Inspector、原子激活、新连接回读及页面查询。使用本机真实 HTTPS 和租户管理路由。仅替换 AWS、Stripe、数据库及外部网络，禁止直接返回审批、领取、配置下发或激活成功。

两套环境使用相同代码和镜像摘要。每套只部署一次，连续开通 A、B、C，按第 7 节逐项对账，并复验第九单、隔夜审批和时限边界。

| 回归编号 | 必须验证的结果 |
|---|---|
| R01–R03 | 依次模拟漏建发布目录、先授权后建角色、Writer 缺列。三种情况均无法通过初始化验收。 |
| R04–R05 | 嵌套对象、中文、空格和特殊字符参与摘要。仅键顺序变化时规范化结果一致，环境内容被替换时拒绝审批和启动。 |
| R06–R08 | 缺授权零领取，补齐后原单可批准，审批后撤销授权时停止。 |
| R09–R10 | 缺少匹配的发布记录时不创建付款会话。将部署材料换成另一环境的材料时在首次越权写入前停止。 |
| R11–R13 | 两个 Web 副本竞争只启动和领取一次。中断不重放，激活回包丢失先回读，未证实不显示成功。 |
| R14–R15 | A 失败或退役后 B、C 业务及管理入口可用，共享资源保留。跨租户、跨环境交换资源时越权写入为 0。 |

**完成判定。** 全程不调用 AWS、不连真实数据库、不启停数据库服务、不推送或派发 GitHub、不发布镜像、不操作真实租户。T4.3 继续暂停。开发完成后将命令、通过和失败数、写入计数及证据位置回填总方案第 6.1 节，同步执行手册、主线和部署手册。区分真实本机进程及 TLS、数据库替身和模拟云资源。缺证标“进行中”，第 7、8 节全部通过后再标“平台部署与租户开通生命周期分离，离线验收通过”。

<a id="separation-section-8-results"></a>
### 第 8 节本轮证据

| 回归 | 实际结果 |
|---|---|
| R01 | 漏建发布目录时停止，事务提交和就绪回执均为 0。修复后实际目录登记及独立回读成功，同版复用时登记写入为 0。 |
| R02 | 角色不存在时授权失败，事务提交和就绪回执均为 0。修复后空库及兼容升级通过。 |
| R03 | 去掉 Writer 的 `approved_scope` 读取权限后拒签就绪回执，事务提交为 0。实际领取 SQL 的十一张表逐列核对。 |
| R04 | 旧 SQL 首次把 `$11` 解析为 JSONB 的反例被拒绝。修复后同一嵌套对象更换键顺序仍得到同一摘要，中文、空格及转义以 UTF-8 原文输入。 |
| R05 | 替换环境内容时审批范围拦截，启动权写入为 0。 |
| R06 | 第二环境已付款但缺租户授权时返回 409，执行、启动、领取和租户资源写入均为 0。 |
| R07 | 第二环境补齐授权后批准原订单，仍为一次付款、一项审批。Sandbox 独立验证环境级测试收款。 |
| R08 | 第二环境在审批后撤销授权，子进程在读取支付值及写入租户资源前停止。固定版本和 `AWSCURRENT` 均须吻合。定向测试验证重审仅在旧执行明确终止、过期且无资源时开放，历史和累计领取次数保留。 |
| R09 | 两环境均在缺匹配目录记录时返回 409，付款会话及订单写入为 0。 |
| R10 | 身份、栈 ID、域名、镜像、Secret 或控制库回执混用时，部署入口在首次越权写入前停止。 |
| R11 | 并行审批由两个真实 Web 副本竞争，每环境只产生一个有效执行、一个启动和一次领取。 |
| R12 | 真实子进程在资源初始化前中断，重复请求返回原执行，自动重放为 0。定向测试另覆盖创建失败、资源回包丢失及配置下发失败。 |
| R13 | 激活回包丢失时读回原执行，确认一次提交后显示成功。独立回读失败时显示结果不明，重复审批没有启动第二个进程。 |
| R14 | A′ 开通失败、A 独立退役后，B、C 的业务和管理入口仍可用，公网管理地址返回 404。每环境 A 退役产生 12 次模拟独占写入，其他租户和共享资源写入均为 0。 |
| R15 | 每环境分别对调角色、Secret、证书、数据库、网络目标及 S3 前缀，六项均拒绝，越权写入为 0。 |

R01–R03 通过正式控制库命令及 SQL 替身。R04–R05 通过摘要和审批绑定测试。R06–R08 另有定向验证撤销、版本变化及原单安全重审。R10 从部署及删除入口对比模拟写入。R06–R09、R11–R15 的业务场景通过双环境联合测试。 [控制库](../outputs/platform-tenant-opening-separation/section8-control-source-final.tap) · [摘要](../outputs/platform-tenant-opening-separation/section8-canonical-digest.tap) · [收款](../outputs/platform-tenant-opening-separation/section8-payment-recovery-final.tap) · [部署与删除](../outputs/platform-tenant-opening-separation/section8-portability-guards-final.tap) · [双环境](../outputs/platform-tenant-opening-separation/section8-two-environments-verified.tap)

| A、B、C 的计数 | Sandbox `ca-central-1` | 第二环境 `eu-west-1` |
|---|---:|---:|
| 零订单平台安装、Web 发布 | 各 1 | 各 1 |
| 付款、审批、真实子进程、领取、激活提交、独立回读 | 各 3 | 各 3 |
| 订单造成的目标配置修改、平台栈更新、Web 任务定义更新、Web 重启、人工逐单准备 | 各 0 | 各 0 |
| 隔离数据库、ECS 服务、Secret、TLS 身份 | 各 3 | 各 3 |
| 共享 S3 桶、租户前缀 | 1、3 | 1、3 |
| 两项已固定镜像摘要、Web PID、配置摘要、平台及 Cell 栈、Web 任务定义 | 订单前后相同 | 订单前后相同 |
| 第九单、54 分 59 秒、55 分钟、60 分钟及隔夜审批 | 通过 | 通过 |

**这份回执的证据边界。** 正式命令生成环境绑定及 Web 任务定义。使用真实本机 Node.js Web、开通子进程、HTTPS 握手、租户后端管理路由及各自独立的 Writer 和 Reader 连接接口。AWS、Stripe、SQL 引擎、镜像和外部 HTTP 使用替身。这次联合测试的装配端口提供了模拟云观测、配置载荷编译和基线恢复结果。正式资源工厂、不可变配置编译器及基线恢复的同链证据在第 6.1 节续记。生产组件定向回归 95 项通过，失败和跳过均为 0。现有兼容升级样本的发布目录初始缺失。早期草案建立的不同所有者属性和访问权限会触发目录校验，未作为本轮支持的升级样本。 [正式组件定向测试](../outputs/platform-tenant-opening-separation/section8-native-ports-focused.tap) · [固定基线续作](saas-first-open-ecs-migration-plan.md#tenant-opening-separation-fixed-baseline)

### 复跑命令与计数

在仓库根目录执行。联合测试从两个合成材料目录运行正式 `foundation:prepare`、`foundation:config`、`deploy.mjs plan/apply` 及 `prepare-platform-control.mjs plan/apply`。进程只绑定本机，测试入口阻断非回环连接。将 `TEST_TENANT_BACKEND_ROOT` 指向已有本地租户仓。Windows 如需指定本机 OpenSSL，填 `TEST_OPENSSL_EXECUTABLE`。使用隔离施工环境，清除 AWS、数据库和 Stripe 凭据环境变量。

```powershell
$env:TEST_TENANT_BACKEND_ROOT = 'E:\NodejsProject\SpeedFeast_Backend_main'
$env:TEST_OPENSSL_EXECUTABLE = 'G:\PortableGit\mingw64\bin\openssl.exe'
$env:TEST_FIRST_OPEN_SECTION8 = '1'
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test --test-name-pattern 'portable opening trusts only|formal control checkout upgrade|Writer catalog projection|R01–R03' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test --test-name-pattern 'first-open release rejects compatibility' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test --test-name-pattern 'foreign identities|deletes the approved|failed Web publish|shared routes' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test tests/first-open-environment-digest.test.mjs
node --experimental-strip-types --test --test-concurrency=1 tests/first-open-lifecycle-approval.test.mjs tests/first-open-installed-provisioning.test.mjs tests/tenant-payment-authorization.test.mjs tests/first-open-resource-binding-store.test.mjs tests/platform-tenant-retirement.test.mjs tests/first-open-portable-business.test.mjs tests/first-open-reviewed-credentials.test.mjs tests/first-open-tenant-media.test.mjs
node --experimental-strip-types --test --test-name-pattern 'portable Web-child' tests/deployment-s3-worker.test.ts
node --experimental-strip-types --test --test-concurrency=2 tests/deployment-control-b1.test.ts tests/first-open-private-control.test.mjs tests/first-open-rds-management.test.mjs tests/first-open-runtime-environment.test.mjs tests/first-open-backend.test.mjs tests/t42-first-open-rds-control.test.mjs tests/t42-first-open-rds-cell.test.mjs tests/t42-first-open-rds-inspector.test.mjs tests/t42-first-open-resource-entry.test.mjs tests/first-open-rds-bootstrap.test.mjs tests/first-open-tenant-postgres.test.mjs tests/first-open-formal-tenant-control.test.ts
node --experimental-strip-types --test tests/t42-first-open-rds-0014.test.mjs
Remove-Item Env:TEST_FIRST_OPEN_SECTION8
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
```

| 测试组 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|
| [双环境联合](../outputs/platform-tenant-opening-separation/section8-two-environments-verified.tap) | 1 | 0 | 0 |
| [控制库及 P0 反例](../outputs/platform-tenant-opening-separation/section8-control-source-final.tap) | 7 | 0 | 0 |
| [发布兼容门禁](../outputs/platform-tenant-opening-separation/section8-release-compatibility-final.tap) | 4 | 0 | 0 |
| [部署和删除边界](../outputs/platform-tenant-opening-separation/section8-portability-guards-final.tap) | 4 | 0 | 0 |
| [环境摘要](../outputs/platform-tenant-opening-separation/section8-canonical-digest.tap) | 2 | 0 | 0 |
| [授权恢复和生命周期](../outputs/platform-tenant-opening-separation/section8-payment-recovery-final.tap) | 60 | 0 | 0 |
| [Worker 及不明结果](../outputs/platform-tenant-opening-separation/section8-worker-final.tap) | 22 | 0 | 0 |
| [正式组件边界](../outputs/platform-tenant-opening-separation/section8-native-ports-focused.tap) | 95 | 0 | 0 |
| [既有 0014 兼容性](../outputs/platform-tenant-opening-separation/section8-control-0014-compat.tap) | 6 | 0 | 0 |
| [原付款联测兼容及六种拒绝](../outputs/platform-tenant-opening-separation/section8-legacy-fixture-confirmed.tap) | 1 | 0 | 0 |

各组有重叠，以各 TAP 日志的计数为准。修改的生产 TypeScript 定向类型检查退出码为 0。ESLint 为 0 错误、9 条未使用变量警告，差异检查通过。历史失败日志保留用于定位本地替身、时间和摘要接线问题。 [ESLint](../outputs/platform-tenant-opening-separation/section8-eslint-final.log) · [类型检查配置](../outputs/platform-tenant-opening-separation/section8-typecheck.tsconfig.json)

上次联测后，本机已找到匹配固定摘要的 F2a4 基线原件、F2b3 冻结副本及 `pg_restore 16.14`。正式恢复适配器的定向离线测试已覆盖事务恢复、提交后新连接和 Inspector 独立回读。双环境同链的最新结果见第 6.1 节。 [固定归档和清单摘要](../lib/deployments/execution/first-onboarding-baseline-versions.ts) · [续作](saas-first-open-ecs-migration-plan.md#tenant-opening-separation-fixed-baseline)

**前次联测状态。** 平台部署与租户开通生命周期分离，离线验收通过。两环境从正式命令到同一部署下的三笔订单，分别确认基线恢复、验证、提交、独立数据库回读、正式配置下发和应用激活各 3 次。使用了正式资源工厂和不可变配置编译器，保留原第 7 节与第 8 节反例回执。联合套件 1 项、基线适配器 10 项、资源工厂定向回归 38 项通过，失败及跳过均为 0。真实云端操作保持暂停。 [双环境同链](../outputs/platform-tenant-opening-separation/section8-native-baseline-final-verified.tap) · [基线适配器](../outputs/platform-tenant-opening-separation/section8-native-baseline-adapter.tap) · [资源工厂](../outputs/platform-tenant-opening-separation/section8-native-factory-regression.tap)

复验固定基线时，在上方本机 OpenSSL、租户仓及隔离 Shell 设置上增加以下参数。`TEST_SECTION8_BASELINE_CATALOG` 指向本机已核验的历史目录投影，归档和清单仍分别使用原件。 [目录投影与摘要](../outputs/platform-tenant-opening-separation/section8-fixed-baseline-catalog.json)

```powershell
$env:TEST_FIRST_OPEN_SECTION8 = '1'
$env:TEST_FIRST_OPEN_NATIVE_CONTROL = '1'
$env:TEST_FIRST_OPEN_NATIVE_BASELINE = '1'
$env:TEST_SECTION8_BASELINE_ARCHIVE = 'F:\ChatGPT_workshop\techlong-empty-baseline-20261005-f2a4\empty-baseline.dump'
$env:TEST_SECTION8_BASELINE_MANIFEST = 'F:\ChatGPT_workshop\techlong-empty-baseline-20261005-f2a4\empty-baseline.manifest.json'
$env:TEST_SECTION8_PG_RESTORE = 'F:\ChatGPT_workshop\techlong-pg16-20261006\portable\pgsql\bin\pg_restore.exe'
$env:TEST_SECTION8_BASELINE_CATALOG = (Resolve-Path 'outputs/platform-tenant-opening-separation/section8-native-baseline-private/catalog.json').Path
node --experimental-strip-types --test tests/first-open-tenant-postgres.test.mjs tests/section8-native-baseline.test.mjs
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
```

### 实际改动

- **控制库、目录与就绪凭据。** `prepare-platform-control.mjs`、`permanent-release-catalog.mjs`、`permanent-target.mjs`、`permanent-acceptance.mjs`、`lib/deployments/releases/production.ts`、`first-open-rds-control-grants.mjs`。新增 `0022_first_open_payment_reapproval.sql`、`0023_first_open_writer_lifecycle_claim.sql`。
- **审批、付款及页面。** 实例 first-open API 路由、`FirstOpenAdminControls.tsx`、`first-open-admin-http.ts`、`first-open-admin-runtime.ts`、`first-open-admin-store.ts`、`first-open-approval-snapshot.ts`、`first-open-payment-pin.ts`、`tenant-payment-authorization.ts`。
- **派发、领取和结果。** `ecs-first-open-dispatch-store.ts`、`ecs-first-open-runtime.ts`、`ecs-first-open-completion.ts`、`ecs-first-open.ts`、`first-onboarding.ts`、`gates.ts`、`worker.ts`。保留批准、原执行、累计领取及独立提交回读。
- **安装和授权。** `first-open-child.ts`、`first-open-installation.ts`、`first-open-task-runtime.ts`、`first-open-web-child.ts`、`first-open-rds-ownership.ts`、`first-open-rds-resources.ts`、`first-open-resource-binding-store.ts`、`first-open-tenant-materializer.ts`、`first-open-reviewed-credentials.ts`、`first-open-web-iam-candidate.mjs`，以及 `tenant-retirement-postgres.mjs`、`failed-tenant-retirement-postgres.mjs` 的历史执行兼容。租户仓用现有正式处理器，未修改。
- **测试。** `platform-deployment-portability.test.mjs`、`first-open-web-child-process.test.mjs`、`deployment-s3-worker.test.ts` 及四项 P0、审批恢复、租户媒体、RDS Bootstrap、凭据和跨租户隔离定向用例。 [完整工作区文件及状态](../outputs/platform-tenant-opening-separation/section8-changed-files.txt)


<a id="separation-section-8-audit-recheck"></a>
### 独立审核修正与重新验收

**本轮状态。** 平台部署与租户开通生命周期分离，离线验收通过。四个原 P0、R01–R15 及第 7 节双环境联测均重新执行，无本轮缺证。当前停在离线验收完成点，T4.3 正式切换继续暂停。

**P0 发布目录。** 正式初始化从历史定义提取建表段时，只在两处准确的 CHECK 前加入显式约束名。保留已安装过的 `schema.draft.sql` 原字节和历史迁移校验和。正式回读把 `releases_check`、`instance_state_check` 映射到各自确定的约束，核对所属表、`conkey` 字段、类型、有效状态和完整表达式。发布继续由 `registerVerifiedRelease` 登记已经核验的 ECR 来源，保留 Web 目录访问限制、事务和新连接回读。 [正式目录校验](../ops/platform-hosting-deploy-v1/permanent-release-catalog.mjs) · [独立目录样本](../tests/fixtures/pg16-release-directory.mjs)

PostgreSQL 16 的具体名称和反解析形式依据独立审核的目录观察。历史 `pg_dump 18.7` 导出保留同样的两条自动名称和 `NOT (... IS DISTINCT FROM ...)`，该文件曾在 PostgreSQL 16.14 恢复验证。当前回归使用独立的系统目录样本。 [历史导出](../outputs/t43-first-cutover-20261201/control-schema-neon-current-app-pg16.sql) · [历史 PG16.14 恢复](../outputs/t43-first-cutover-20261201/control-schema-pg16-rehearsal.json)

| 正式目录校验输入 | 修复前 | 修复后 |
|---|---|---|
| 原替身名称和源表达式 | 通过 | 通过 |
| 仅换 PostgreSQL 16 自动名称 | `CONTROL_RELEASE_CATALOG_CONSTRAINTS` | 通过 |
| 仅换 PostgreSQL 16 回显表达式 | `CONTROL_RELEASE_CATALOG_CONSTRAINTS` | 通过 |
| 自动名称与回显表达式同时使用 | `CONTROL_RELEASE_CATALOG_CONSTRAINTS` | 通过 |

缺失、错误字段、少一项条件、语义或分组变化、错表、错类型、未验证、非继承、结构不完整、未知名称及重复别名均拒绝。数据库替身独立返回 `pg_constraint` 行和 `pg_get_constraintdef` 文本，并核对初始化实际声明的约束名称。 [修复前复现](../outputs/platform-tenant-opening-separation/section8-audit-pg16-before.tap) · [修复后 16 项](../outputs/platform-tenant-opening-separation/section8-audit-pg16-after.tap)

**P1 Writer 领取权限。** 从正式领取 SQL 解析出 11 张表的 113 个唯一引用，旧提取规则得到 110 个。对照授权生成器与 `0022`、`0023` 后，实际字段的缺失权限为 0。空库安装和兼容升级时，提交前和新只读连接各通过 `has_column_privilege` 核对 145 项列级授权，覆盖所有 113 个引用。六个单列反例分别移除 `approved_scope`、`binding_version`、`environment_id`、`environment_binding_sha256`、`review_sha256`、`dispatch_child_token_sha256`，每个都拒发就绪回执，提交为 0。Writer 授权保持原样。 [SQL 投影](../outputs/platform-tenant-opening-separation/section8-audit-writer-projection.tap) · [独立权限回读](../outputs/platform-tenant-opening-separation/section8-audit-writer-cli-final.tap)

#### 四个 P0 的本轮复核

| 检查 | 实际结果 | 证据 |
|---|---|---|
| 1. 发布目录 | 空库显式名称安装提交 1 次，正式登记 1 次，换连接回读。已有自动名称升级提交 1 次，新增目录记录 0，旧约束、记录及账本前缀保留。重复执行提交 0。未验证约束拦截，提交与就绪回执 0。 | [正式目录 CLI](../outputs/platform-tenant-opening-separation/section8-audit-catalog-cli-final.tap) |
| 2. 角色、对象与授权顺序 | 正式空库安装及兼容升级通过。模拟提前授权、目标缺失时，分别拒绝并保留零提交。 | [R01–R03](../outputs/platform-tenant-opening-separation/section8-audit-r01-r03-final.tap) · [控制库回读](../outputs/platform-tenant-opening-separation/section8-audit-writer-cli-final.tap) |
| 3. Worker 列权限 | 正式领取 SQL 的 11 张表、113 个唯一字段全部都有有效 SELECT。六项缺列各自拒绝，提交及回执均为 0。 | [Writer 回读](../outputs/platform-tenant-opening-separation/section8-audit-writer-cli-final.tap) · [缺列反例](../outputs/platform-tenant-opening-separation/section8-audit-r01-r03-final.tap) |
| 4. 环境摘要 | 中文、嵌套、空格及转义按规范 JSON 的 UTF-8 原文绑定。调整键顺序保持同一摘要，改内容不能通过审批或领取启动权。 | [摘要用例](../outputs/platform-tenant-opening-separation/section8-audit-digest.tap) |

#### R01–R15 的本轮复跑

| 编号 | 实际结果 |
|---|---|
| R01 | 缺目录及未验证约束在提交前拒绝。四组合法表示通过，13 个非法样本拒绝。空库登记、自动名称兼容升级及同版重复通过。 |
| R02 | 缺受权角色时阻止授权，提交及就绪回执为 0。 |
| R03 | 六种独立缺列各自拒签。实际使用的 113 个字段权限缺失为 0。 |
| R04 | 同一环境交换 JSON 键顺序后摘要不变。中文、空格、转义和嵌套参与 UTF-8 摘要。 |
| R05 | 环境内容改变时审批和启动权复核拒绝，启动权写入为 0。 |
| R06 | 工作区授权缺失返回 409，原付款保留，执行、启动、领取、资源写入均为 0。 |
| R07 | 补齐授权批准原订单，付款与审批各 1 次。Sandbox 验证独立测试授权。 |
| R08 | 审批后撤销在读取支付值及写入租户资源前停止。固定版本变化、错误版本及历史执行恢复按原门禁验证。 |
| R09 | 两环境缺匹配目录时均返回 409，结账会话及订单新增为 0。 |
| R10 | 外来身份、栈 ID、域名、镜像、Secret 和控制库回执在写入前拦截，跨环境越权写入为 0。 |
| R11 | 同单并发复用执行。原平台部署的第九单由两 Web 副本并行审批，各环境仅产生一个执行、一次启动及一次领取。 |
| R12 | 真实子进程中断后返回原执行，自动重放、再次启动和误激活为 0。另有创建、资源回包及下发失败的定向回归。 |
| R13 | 激活提交回包丢失时独立读回原执行，只提交一次。新连接读回失败时保持结果不明，无重复执行。 |
| R14 | A′ 自检失败及 A 独立退役后，B、C 的业务及私网管理入口仍可用，公网管理路径返回 404。每环境 A 专属退役写入 12，其他租户及共享资源写入 0。 |
| R15 | 每环境分别对调角色、Secret、证书、数据库、私网目标及 S3 前缀，六项全部拒绝，越权写入为 0。 |

R04–R08、R10、R12–R15 补充回归包括跨夜审批、54 分 59 秒、55 分钟、60 分钟、错证书、错租户、错实例、错执行号及过期 JWT。发布失败未调用整套删除。每组命令及独立结果见本轮验收回执。 [权限与退役定向组](../outputs/platform-tenant-opening-separation/section8-audit-targeted-receipt.json) · [部署与删除边界](../outputs/platform-tenant-opening-separation/section8-audit-platform-cli.tap)

#### 同一部署的双环境联测

| 正式入口及 A、B、C 指标 | Sandbox `ca-central-1` | 第二环境 `eu-west-1` |
|---|---:|---:|
| 空控制库、零客户订单的初次部署及模拟 Web 发布 | 各 1 | 各 1 |
| 付款、审批、真实子进程、领取 | 各 3 | 各 3 |
| 固定基线恢复、校验、提交、独立回读 | 各 3 | 各 3 |
| 正式租户管理下发、Inspector 核验、激活及新连接业务回读 | 各 3 | 各 3 |
| 订单引起的目标配置、平台及 Cell 栈、Web 任务定义变更与 Web 重启 | 各 0 | 各 0 |
| 独立租户逻辑库、ECS 服务、固定运行 Secret、TLS 身份 | 各 3 | 各 3 |
| 共享桶及独立 S3 前缀 | 1 桶，3 前缀 | 1 桶，3 前缀 |
| 实际 Web 宿主 PID，A、B、C 父进程一致 | 6068 | 17252 |
| 每环境跨租户交换尝试的越权写入 | 0 | 0 |

两套环境从正式 `foundation:prepare`、`foundation:config`、`deploy.mjs` 和 `prepare-platform-control.mjs` 运行。付款走正式 HTTP 和签名回调。两套部署复用相同的合成平台镜像摘要及固定租户镜像摘要，使用各自的部署绑定。Web、Node.js 子进程、回环 HTTPS、租户正式管理路由及 `pg_restore 16.14` 为本机实跑。数据库、AWS、Stripe、镜像运行环境及外部 HTTP 使用替身。两套环境各在第九单进行两 Web 副本竞争，以便直接核对前三单全部由同一真实 Web 进程启动。 [双环境完整回执](../outputs/platform-tenant-opening-separation/section8-audit-dual-host-verified.tap)

本轮修改正式目录校验器、两份 PostgreSQL 16 目录回读测试与样本、控制库替身、可移植性测试及 Web 子进程联测。历史 SQL 文件和 Writer 权限保持原样。实际命令及每组通过、失败和跳过数见汇总回执。各组测试有交集，执行次数合计 321 项通过，失败及跳过均为 0。修复前重现的预期失败单独留证。 [命令与计数](../outputs/platform-tenant-opening-separation/section8-audit-acceptance-receipt.json) · [修复前反例](../outputs/platform-tenant-opening-separation/section8-audit-pg16-before.tap)

AWS API、真实数据库连接、PostgreSQL 服务启停、临时数据库、云资源变更、GitHub 推送或派发、镜像发布及实际开通均为 0。新增常驻资源和固定月费为 0。验收只使用隔离生成的目标配置，未操作真实材料目录。工作区的真实 `aws_deploy_materials/target.json` 在本轮前后观测到摘要变化，来源未核实，保留其当前内容。 [范围核对](../outputs/platform-tenant-opening-separation/section8-audit-acceptance-receipt.json)

#### 再次复核与全套离线重验

当前工作区已含两项审核修正。再次复核确认正式目录读取仍逐项检查约束，Writer 仍按实际领取 SQL 计算权限覆盖。本次沿用现有源码、测试及历史迁移，修复前的三组误拒以原回执为准。新运行的 16 组命令合计 321 次通过、0 失败、0 跳过，各组覆盖可重叠。 [本次命令及计数](../outputs/platform-tenant-opening-separation/section8-repeat-acceptance-receipt.json)

| 范围 | 本次实际结果 |
|---|---|
| R01 | 四种合法目录表示重新通过，13 个异常样本拒绝。空库显式命名登记 1 次，自动名称兼容升级新增登记 0，同版本重复写入 0。 [样本](../outputs/platform-tenant-opening-separation/section8-repeat-pg16-after.tap) · [正式 CLI](../outputs/platform-tenant-opening-separation/section8-repeat-catalog-cli-final.tap) |
| R02–R03 | 授权顺序异常及六个缺列样本逐项通过，产生 0 提交、0 就绪回执。Writer 实际 11 表、113 唯一字段，缺失权限 0。 [负例](../outputs/platform-tenant-opening-separation/section8-repeat-r01-r03-final.tap) · [新连接权限回读](../outputs/platform-tenant-opening-separation/section8-repeat-writer-cli-final.tap) |
| R04–R08 | 环境摘要、范围替换、授权缺失、补齐和撤销均按上表重新验证。 [摘要](../outputs/platform-tenant-opening-separation/section8-repeat-digest.tap) · [授权](../outputs/platform-tenant-opening-separation/section8-repeat-payment-recovery.tap) · [双环境](../outputs/platform-tenant-opening-separation/section8-repeat-dual-native.tap) |
| R09–R15 | 缺目录与跨环境材料拦截、两副本竞争、中断、提交及回读不明、失败和退役后的业务隔离、六种资源交换均重新通过。 [部署边界](../outputs/platform-tenant-opening-separation/section8-repeat-platform-cli.tap) · [双环境](../outputs/platform-tenant-opening-separation/section8-repeat-dual-native.tap) |

两环境各从空控制库与零客户订单出发。Sandbox Web PID `15492`、第二环境 Web PID `26424` 各连续处理三单，每环境各 3 次付款、审批、启动、领取、基线恢复提交、独立回读及激活。平台及 Cell 栈、Web 任务定义、镜像摘要和目标配置保持稳定。两边分别通过第九单、隔夜与时限边界、A 失败及退役后 B/C 可用、共享资源保护。真实本机 Node.js 子进程及 HTTPS 与 `pg_restore` 实跑，AWS、Stripe、SQL 引擎及外部 HTTP 使用替身。真实 `target.json` 前后摘要相同。真实云端操作、数据库连接、PostgreSQL 服务启停和临时数据库创建均为 0。验收状态为通过，停在本地验收完成点，T4.3 继续暂停。 [双环境详细结果](../outputs/platform-tenant-opening-separation/section8-repeat-dual-native.tap)

<a id="separation-expired-tls-and-ddl"></a>
#### P1、P2 独立审核修正与重验

**历史验收状态为通过。** 当时的 P1 修复已过期的租户管理 TLS 证书及旧任务不健康时的受控恢复。P2 修复数据库替身接受语义错误的实际 `CREATE TABLE` 约束。上一轮验证 PostgreSQL 16 目录读回及 Writer 权限的 321 项保留为历史证据。 [第 6.1 节历史回执](saas-first-open-ecs-migration-plan.md#tenant-opening-expired-tls-and-ddl)

| 新反例 | 修复前 | 修复后 |
|---|---|---|
| 固定来源证书过期一秒 | `TENANT_MANAGEMENT_TLS_CERTIFICATE`，生成和暂存均为 0 | 核验证书形态、签名、主机名、指纹和私钥后，生成并暂存 1 次，重复准备读回同一版本 |
| 固定来源证书过期，旧任务不健康 | 正式轮换入口返回 `TENANT_MANAGEMENT_TLS_AWS_NOT_READY`，生成和模拟写入均为 0 | 精确核对原栈、任务定义及任务归属后，允许发布到该租户。新任务健康且旧任务排空后才收窄版本权限 |
| 实际建表中的错误字段、缺必要项、AND 改 OR、错比较符、NOT 反转、错 JSON 键及放宽 SHA-256 格式 | 七组各被错误接受并提交一次 | 七组均返回 `OFFLINE_CONTROL_RELEASE_CHECK_EXPRESSION` 并回滚，提交和就绪回执均为 0 |

P1 只在替换流程核查精确固定来源时接受过期证书的身份材料。到期仍然使连接和回退目标无效。旧任务不健康的例外仅适用于已过期且资源归属、版本、任务列表及部署状态都可独立确认的来源。新版本仍须通过原健康、排空与复读门禁。P2 从正式 CLI 实际提交的 `CREATE TABLE` 提取 CHECK，以独立源表达式核对字段、字面量、运算符及括号后才返回独立 PostgreSQL 16 目录样本。历史 DDL、迁移和 Writer 授权保留。 [P1 修复前](../outputs/platform-tenant-opening-separation/section8-p1-tls-before.tap) · [P1 修复后](../outputs/platform-tenant-opening-separation/section8-p1-tls-after.tap) · [P2 修复前](../outputs/platform-tenant-opening-separation/section8-p2-ddl-before.tap) · [P2 修复后](../outputs/platform-tenant-opening-separation/section8-p2-ddl-after.tap)

- **P1 正式代码。** `tenant-management-tls.cjs` 核对轮换来源身份。`tenant-management-tls-rotation.ts` 暂存并重读固定候选版本。`tenant-management-tls-aws.ts` 只在已核验的过期原版本上放开旧任务健康前置，保留候选验证及权限收窄门槛。 [证书校验](../ops/platform-hosting-v1/tenant-management-tls.cjs) · [版本准备](../ops/platform-hosting-v1/tenant-management-tls-rotation.ts) · [正式轮换](../ops/platform-hosting-v1/tenant-management-tls-aws.ts)
- **P2 测试替身。** `platform-portable-aws.mjs` 核对实际提交的八条 CHECK。`pg16-release-directory.mjs` 分别保留独立源表达式和目录回显。可移植性测试通过正式 CLI 注入七个错误并核对回滚。 [替身](../tests/fixtures/platform-portable-aws.mjs) · [独立样本](../tests/fixtures/pg16-release-directory.mjs) · [正式 CLI 回归](../tests/platform-deployment-portability.test.mjs)

| 回归 | 本轮结果 |
|---|---|
| R01 | 七组错误建表 CHECK 及错误目录输入均被拒。空库登记、新连接回读、已有目录兼容升级和同版本重复通过。 |
| R02 | 角色不存在时停止授权，提交与就绪回执均为 0。 |
| R03 | 正式领取 SQL 引用 11 张表、113 个字段，权限缺失 0。六种缺列反例均为 0 提交、0 就绪。 |
| R04 | 嵌套 JSON、中文、空格和转义均按 UTF-8 计算规范摘要。 |
| R05 | 环境内容不匹配时，审批及启动权复核拒绝。 |
| R06 | 缺收款授权时保留已付款订单，执行及开通写入为 0。 |
| R07 | 补齐授权后批准原订单，付款与审批各 1 次。 |
| R08 | 审批后撤销授权会在读取凭据及写租户资源前停止。 |
| R09 | 两环境缺发布目录记录均拒绝购买，结账会话及订单新增均为 0。 |
| R10 | 外来环境、身份、镜像、栈及控制库凭据在写入前拦截。 |
| R11 | 第九单两 Web 副本竞争，每环境执行、启动、领取各 1 次。 |
| R12 | 中断保持原执行，重放为 0。 |
| R13 | 激活回包丢失先独立读回，读回失败保留结果不明。 |
| R14 | A′ 失败及 A 退役后 B、C 业务与管理仍可读。退役仅写 A，其他租户与共享资源写入 0。 |
| R15 | 每环境六种跨租户资源对调均拒绝，越权写入 0。 |

双环境各从空控制库、零客户订单模拟部署一次，Web PID 分别为 `18076` 和 `4976`。各环境 A、B、C 在同一 Web 宿主上分别只启动和领取 1 次，累计激活和独立回读各 3 次，逐单重部署和 Web 重启均为 0。每环境再对实际测试中开通的 B 租户走正式轮换 CLI。时钟推进到固定来源证书过期一秒，旧任务健康状态由 AWS 替身提供。每环境生成、暂存及更新 B 工作负载各 1 次，模拟专属角色更新 2 次。真实本机 HTTPS 拒绝旧证书信任，新证书握手和配置回读通过，B、C 的业务和数据验证保持一致。 [双环境执行证据](../outputs/platform-tenant-opening-separation/section8-expiry-dual-native.tap)

18 组命令合计 358 次通过、0 失败、0 跳过，各组覆盖可重叠。修复前的预期失败单列留证。真实 AWS API、数据库连接、PostgreSQL 服务启停、临时数据库、IAM 与云资源操作、GitHub、镜像发布和实际开通均为 0。新增固定月费为 0，真实 `target.json` 摘要保持一致。无剩余离线验收项，停在本地完成点，T4.3 正式切换继续暂停。 [本轮命令、计数及范围](../outputs/platform-tenant-opening-separation/section8-expiry-acceptance-receipt.json)

<a id="separation-p1-tls-recovery-readiness"></a>
#### P1 证书过期恢复与实际管理接口核验

**租户 TLS 证书过期恢复与实际管理接口就绪核验已完成，平台部署与租户开通生命周期分离离线复验通过。** 19 组测试共 430 次通过、0 失败、0 跳过，组间覆盖可重叠。上线时需另批当前平台 Web 发布和该角色的按单栈事件读取权限。T4.3 正式切换继续暂停。 [正式命令、计数和文件摘要](../outputs/platform-tenant-opening-separation/section8-p1-readiness-acceptance-receipt.json)

| 审核反例 | 修复前 | 修复后 |
|---|---|---|
| 证书过期，旧任务全部退出、准确旧任务已停止或同版本反复启动 | 正式入口返回 `TENANT_MANAGEMENT_TLS_AWS_NOT_READY` | 仅在受信任的原栈、唯一旧部署、原任务及角色均能回读，且期望任务数大于零时允许暂存或续跑 |
| 已准备或已放开权限后旧任务退出，切换中途到期或栈更新回包丢失 | 原任务不足时，`activate` 持续等待 | 每个写入前重新检查原证书到期及旧任务归属。使用原计划和回执继续，不重复暂存或部署 |
| 新任务 `UNKNOWN` 或缺少健康字段 | 返回 `ALREADY_READY` 并提前收窄权限 | 返回 `PENDING`，真实探测和权限收窄均为 0 |
| 新任务健康，私网管理接口不可用或回包丢失 | 无管理探测即可成功 | 已知失败返回 `PENDING`，核验响应丢失返回 `UNCONFIRMED`。保持过渡权限，沿用原计划重查 |
| 重复执行 `ALREADY_READY` | 可沿用单纯的 ECS 元数据 | 再次核验实际管理请求，仍需读回相同任务集合及最终角色权限 |

修复前的旧任务五个失败分支、新任务三个误报分支分别留证。正常轮换、过期证书禁止回退以及跨租户资源拒绝继续回归。P2 七组错误 DDL 使用原严格替身重新通过。 [旧任务修复前](../outputs/platform-tenant-opening-separation/section8-p1-1-old-roster-before.tap) · [旧任务修复后](../outputs/platform-tenant-opening-separation/section8-p1-1-old-roster-after.tap) · [新任务修复前](../outputs/platform-tenant-opening-separation/section8-p1-candidate-before.tap) · [新任务修复后](../outputs/platform-tenant-opening-separation/section8-p1-candidate-after.tap) · [P2 重验](../outputs/platform-tenant-opening-separation/section8-p1-readiness-ddl-after.tap)

平台管理员 CLI 使用获批计划指向的现有平台 HTTPS 域名请求核验。SaaS Web 从已登记的租户绑定和最近的栈操作独立确认本次摘要、目标版本及身份。Web 使用本单只读会话访问每个受信任的私网管理端点，经 TLS 9443 和正式 JWT 读取 `GET /api/saas/control`。核验结果绑定本次请求随机值、候选版本、实际任务集合及操作 SHA-256。旧任务已排空，且返回的任务集合复核相同后才收窄角色权限，随后独立回读。 [操作命令和状态](saas-platform-aws-deploy-and-delete.md#租户管理-tls-固定版本轮换) · [正式核验](../ops/platform-hosting-v1/tenant-management-tls-probe-web.ts)

加入 Web 对当前控制库状态的源版本核验。已经登记的退役、冲突作业、过期会话或环境绑定变化会阻止后续写入。测试中，源状态在角色已经放开权限后变化时，确认工作负载写入、成功回执及权限收窄均为 0。 [正式轮换与源状态反例](../outputs/platform-tenant-opening-separation/section8-p1-readiness-full-tls.tap)

| 回归 | 本轮结果 |
|---|---|
| R01 | 空库创建发布目录，原 PG16 名称及等价表达式兼容，核验真实发布候选和独立回读。七组错误建表 SQL 均回滚。 |
| R02 | 缺受权角色阻止授权，提交及就绪回执均为 0。 |
| R03 | Worker 使用 11 表的 113 个字段，缺失有效权限为 0。六项单列剥离反例均拒签。 |
| R04 | JSON 键顺序、中文、空格和转义按同一 UTF-8 表示计算审批和领取摘要。 |
| R05 | 环境摘要变化阻止审批或启动权领取。 |
| R06 | 正式租户收款缺授权返回 409，已付款保留，执行、启动、领取及资源写入为 0。 |
| R07 | 补齐后原订单获批。付款 1 次，审批 1 次。 |
| R08 | 审批后撤销在读取实际凭据及写租户资源之前停止。 |
| R09 | 两环境缺发布目录均拒绝购买，结账会话及订单新建为 0。 |
| R10 | 跨环境角色、域名、镜像、栈、Secret 及控制库材料拦截。 |
| R11 | 两 Web 副本同时审批第九单，批准执行、启动和领取各 1 次。 |
| R12 | 真实子进程中断后保留原执行。自动重放为 0。 |
| R13 | 激活回包丢失后独立读取，提交只 1 次。回读丢失保持结果不明。 |
| R14 | A′ 开通失败、A 退役后，B 和 C 的业务与管理入口继续可用。 |
| R15 | 每个环境分别对调角色、Secret、证书、数据库、私网目标及 S3 前缀，越权写入为 0。 |

两套环境各一次模拟部署、三笔合成订单、三个真实子进程和三次独立激活回读。每套环境的 B 均先在原证书过期一秒时由不健康进入零运行，新版本 `UNKNOWN` 时探测次数为 0。明确健康后，真实节点 HTTPS 的正式租户管理接口依次返回 503、200、200。首次成功和重复确认均使用同一批准。每环境生成、暂存、工作负载更新各 1 次，执行角色扩权及收窄各 1 次。旧指纹被拒，C 在故障期间仍可用，A 退役后共享资源写入为 0。实际 AWS、Stripe、数据库和私网寻址使用本地替身。 [双环境完整执行](../outputs/platform-tenant-opening-separation/section8-expiry-management-dual-source-guard.tap) · [继续点与回执](saas-first-open-ecs-migration-plan.md#tenant-opening-tls-recovery-readiness)

TLS、管理签名及配置摘要按部署绑定核验，Web 请求有独立超时。IAM 候选增加 `cloudformation:DescribeStackEvents` 读取权限，绑定当前环境及本单租户栈。新增常驻 AWS 资源和固定月费均为 0。源审核和 AWS 执行使用独立快照，运行中出现并发变化须按同一批准核对最新状态。 [权限候选](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) · [实际 Web 构建](../outputs/platform-tenant-opening-separation/section8-web-ssr-build.json)

<a id="separation-ecs-task-pagination"></a>
#### ECS 任务分页及租户 TLS 证书恢复

**ECS 任务分页及租户 TLS 证书恢复修复完成，平台部署与租户开通生命周期分离离线验收通过。** 最终同一份源码及测试执行 19 组，共 490 次通过、0 失败、0 跳过、0 取消。组间覆盖可重叠。真实启用须另行授权，T4.3 正式切换继续暂停。 [最终汇总回执](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/acceptance-receipt.json)

轮换方分别按原账号、区域、集群、服务和任务状态完整读取清单。跟随 `nextToken`，单页及单批详情回读最多 100 条，每个选择器最多 20 页、2,000 条。按批核对请求集合、失败记录、账号区域、集群、服务、定义和任务状态，跨页 ARN 重复或同一任务同时出现在 RUNNING 与 STOPPED 时停止。私网核验也支持活动任务短页，保留 16 个活动副本的总上限。[分页实现](../ops/platform-hosting-v1/first-open-ecs-task-list.ts) · [轮换入口](../ops/platform-hosting-v1/tenant-management-tls-aws.ts) · [私网目标](../ops/platform-hosting-v1/first-open-private-target.ts)

过期恢复仍要求稳定栈和唯一的 `COMPLETED` 原部署。原任务可全停、零运行或有同版本的明确 PENDING，期望数须大于零。FAILED、冲突部署及不明过渡状态需等待独立读回。角色收窄前比对 TLS 核验前后的活动任务及停止清单，结果变化时保留过渡权限。

| 原版本 STOPPED 任务数 | 修复前 | 修复后每次完整读取页数／批数 | 最终结果 |
|---:|---|---:|---|
| 0 | 通过 | 1／0 | 成功，重复执行零新增写入 |
| 1 | 通过 | 1／1 | 成功 |
| 99 | 通过 | 1／1 | 成功 |
| 100 | 通过 | 1／1 | 成功 |
| 101 | `TASKS`，1／0 | 2／2 | 成功 |
| 199 | `TASKS`，1／0 | 2／2 | 成功 |
| 200 | `TASKS`，1／0 | 2／2 | 成功 |
| 201 | `TASKS`，1／0 | 3／3 | 成功 |
| 301 | `TASKS`，1／0 | 4／4 | 成功 |

修复前 101 和 301 条的生成、暂存、角色修改、工作负载更新、成功回执和探测均为 0。另测 18／0／27／56 条的非均匀页与同原版本 PENDING 任务。完整读 4 页后两批回读 100／1 条，一条 RUNNING 选择器下的 PENDING 任务也从两页读全。准备后、角色进入过渡后分别增长至第二页，更新回应丢失时按原计划续跑。第二页仍有旧任务未退出时等待；恢复及复跑均只生成、暂存、扩权、更新和收窄各 1 次。业务密钥、外租户及共享资源写入为 0。[修复前 TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/pagination-before.tap) · [逐场景页数、批数及写入 TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/full-tls-final.tap)

| 分页或回读反例 | 实际拦截 |
|---|---|
| 第二页其他租户 | 批量回读服务组不符，拒绝 |
| 最后一页其他环境 | 清单 ARN 区域或账号不符，拒绝 |
| 最后一页错误任务定义 | 过期来源身份不符，拒绝 |
| 跨页重复 ARN | 清单重复，拒绝 |
| RUNNING 与 STOPPED 重叠 | 两种清单冲突，拒绝 |
| 下一页令牌重复 | `TASKS_PAGE_TOKEN` |
| 下一页令牌成环 | `TASKS_PAGE_TOKEN` |
| 超过 20 页 | `TASKS_PAGE_LIMIT` |
| 单页 101 条 | 超过单页容量，拒绝 |
| 第二页查询失败 | 停止，详情批次为 0 |
| 最后一页响应丢失 | 停止，详情批次为 0 |
| 批次遗漏任务 | 请求集合不齐，拒绝 |
| 批次额外返回任务 | 请求集合不齐，拒绝 |
| 批次用重复任务替换 | 请求集合不齐，拒绝 |
| 批次返回 failures | 停止 |
| 末批任务集群错误 | 归属不符，拒绝 |
| 查询期间状态改变 | 任务状态与选择器不符，拒绝 |
| 查询超时或第二批中断 | 原信号传递，停止 |
| 扩权后清单缺页 | 保留过渡权限，工作负载写入和成功回执为 0 |
| 工作负载更新后清单缺页 | 返回 `UNCONFIRMED`，仅保留已确认的更新 |
| TLS 核验期间清单变化 | 保持 `PENDING`，收窄和成功回执为 0；原计划复读后完成 |

首次写入前的反例逐项断言证书生成、Secret 暂存、角色改动、工作负载更新和成功回执为 0。实际管理专项复验正常轮换、过期与全停恢复、反复启动、`UNKNOWN` 和缺失健康、HTTP 503、超时、拒连、响应丢失、错主机名或指纹、错 Secret 版本、错租户或部署、变更中的任务集合、排空、复跑及过期回退拒绝。Web 短页经实际 TLS 核验两个任务，活动清单累计 17 条时在探测前停止。非法及过期管理员会话在正式 API 授权阶段拒绝。[实际 HTTPS 和管理授权 TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/real-probe-final.tap)

| 模拟环境 | 平台部署／Web 发布 | 已付款／审批／子进程／领取／激活／回读 | 原 Web PID | B 的 STOPPED 清单 | B 恢复期间的实际管理 HTTPS |
|---|---:|---|---:|---|---|
| Sandbox 加拿大 | 1／1 | 各 3 | 9932 | 101 条。每次 2 页／2 批，23 次扫描共 46 页／46 批，读取 2,323 条详情 | 503 → 200 → 200 |
| 爱尔兰 | 1／1 | 各 3 | 17540 | 301 条。每次 4 页／4 批，23 次扫描共 92 页／92 批，读取 6,923 条详情 | 503 → 200 → 200 |

每环境三单使用同一 Web 宿主和固定镜像摘要。独立数据库、ECS 服务、Secret 和 TLS 身份各 3，一桶三前缀。候选任务健康未知时探测为 0，管理返回 503 时旧版本权限仍在。原计划完成和复跑各实测一次 200，旧指纹被拒。B 恢复期间 C 继续可用。A 退役只写 A 专属资源，订单驱动的配置修改、平台更新和 Web 重启均为 0。[双环境正式调用链 TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap)

| 第 8 节回归 | 本轮实测结果 | 原始证据 |
|---|---|---|
| R01 | 空库登记并独立回读。PG16 自动名称和等价表达式通过，七种错误建表 SQL 回滚。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/r01-r03-final.tap) |
| R02 | 先建角色和对象。缺角色的对照试验提交和就绪回执为 0。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/r01-r03-final.tap) |
| R03 | 从正式 Worker SQL 提取 11 表、113 个唯一字段，缺失权限为 0。六个缺列反例均拒签。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/writer-cli-rerun.tap) |
| R04 | 审批和启动权使用同一 canonicalJson UTF-8 摘要，嵌套键序、空格、中文和转义通过。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/digest.tap) |
| R05 | 环境内容变更在审批及启动权写入前被拦截。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/digest.tap) |
| R06 | 缺租户支付授权返回 409，执行、启动、领取和资源写入均为 0。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R07 | 补齐授权后继续原订单，一次付款和一次审批。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R08 | 审批后撤销授权，读取支付值和写入资源之前停止。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R09 | 两环境缺发布目录均返回 409，没有建立订单或结账会话。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R10 | 跨环境部署资料、身份、栈、镜像及 Secret 拒绝，越权写入为 0。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/platform-cli.tap) |
| R11 | 两个 Web 副本同时审批第九单，各环境执行、启动、领取均为 1。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R12 | 子进程中断后保持原执行，原申请重查不启动第二个进程。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R13 | 激活回包丢失后独立回读，只提交 1 次。独立读回失败时保持未证实状态。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R14 | A′ 开通失败和 A 退役后 B、C 仍可用，退役仅写 A 的 12 项。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |
| R15 | 每环境六种跨租户资源交换均被拦截，跨环境及跨租户越权写入为 0。 | [TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) |

R01–R04 分别复验四个原 P0。第 7 节同时复验容量拒绝、跨夜审批及 54 分 59 秒、55 分钟和 60 分钟边界。定向 ESLint 通过，TypeScript 对相关 2,101 个依赖文件的检查无诊断。测试前固定的平台及租户源码和测试共 2,694 个文件，测试结束摘要一致。真实 `target.json` 的 SHA-256 前后一致。各组命令、开始／结束时间、通过／失败／跳过／取消计数、原始 TAP 路径及摘要均在最终回执。真实本机 Web、子进程及 HTTPS 握手实际执行；AWS、Stripe、数据库及私网地址是本地替身。新增常驻资源和固定月费均为 0。 [时限回归](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/payment-recovery.tap) · [类型检查](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/typecheck-final.log) · [最终汇总回执](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/acceptance-receipt.json)

## 历史验收记录

### 前次记录

两套模拟环境均从零笔合成付款起步，在同一真实 Web 进程内连续处理 A、B、C，每单一个真实子进程，真实本机 TLS 下发并回读，独立确认三笔模拟激活。专项套件覆盖第九单、跨夜与 55 分钟边界、早期容量拦截、启动竞争和回包丢失。正式发布预览在资源授权缺证时停止，删除预览和执行入口均保护仍被后增租户使用的共享资源。完整验收仍缺正式启用所需的租户执行角色接线、租户支付授权登记、精确单租户退役和正式部署后连贯回读。 [验收记录和可重复命令](../outputs/platform-tenant-opening-separation/verification.md)

### 按单授权闭环的历史验收

两套模拟环境从零客户订单走正式 CLI，Web 发布后各三次动态开通。实际任务绑定、配置文件摘要、Web PID 和镜像绑定均完成前后对照。已接通租户专用执行角色和 TLS 轮换、正式工作区支付授权、单租户退役，以及兼容迁移的独立回读。真实云端启用仍须另审。 [本次验收与可重复命令](../outputs/platform-tenant-opening-separation/continuation-verification.md)

<a id="separation-local-audit"></a>
## 第 1–7 节实际复核

审阅以现有工作区的实现和回执为据，包含已有未提交文件。基准提交为 `1f65567cc2cb696b1f8142f17a2a7149552f2509`。以下保留当时的复核结论和回执。当前验收见[双环境动态租户隔离](#separation-dynamic-tenant-isolation)及下方专项续作。

| 节 | 已完成与证据 | 遗漏或未通过 |
| --- | --- | --- |
| 1. 生命周期分离 | 正式 CLI 有两环境零订单安装和按单处理的模拟记录。既有联合日志显示两环境各一次初装、各三笔动态订单、三个真实子进程，订单导致的目标文件修改、平台栈更新、Web 任务定义更新和 Web 重启均为 0，末尾部署预览为 `noop`。单租户退役已有独立 CLI。 [联合用例](../tests/platform-deployment-portability.test.mjs#L910) · [历史运行](../outputs/platform-tenant-opening-separation/continuation-formal-web.log) | 正式业务调用链和动态 A、B、C 中的单租户退役证据仍缺。详见第 7 节。 |
| 2. 环境级配置 | 正式目标和 Web 绑定已移除 `firstOpen.installation.orders`、按单查找和八单上限。实际资源从部署回读取得，开通权限由环境级绑定控制；缺关键输入时阻止开通能力启用。短命令与部署、删除入口保留。 [目标校验](../ops/platform-hosting-deploy-v1/permanent-target.mjs#L77) · [运行时绑定](../ops/platform-hosting-v1/first-open-installation.ts#L63) · [旧订单数组拒绝](../tests/platform-deployment-portability.test.mjs#L849) | 第九单有历史联合证据，容量不足有定向零写入证据；完整链按第 7 节判定。旧 Sandbox 环境 ID 兼容映射仍在控制库初始化和清册校验中，受账号与区域核对约束。 [兼容映射](../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs#L382) |
| 3. 付款、审批与自动开通 | 生产购买和 Stripe 回调入口、数据库审批事务、提交后固定子进程、一次领取、顺序执行和激活回读均有实现。六组材料均有来源，`jobId`、`workspaceId` 取付款登记，`scope` 在审批冻结，`cleanup` 取环境策略，`persistence` 取共享桶、实例前缀和媒体角色，`payment` 取已核对的固定版本授权。 [购买与验签](../lib/purchases/portable-first-purchase.ts#L25) · [审批事务](../lib/deployments/first-open-admin-store.ts#L291) · [启动器](../ops/platform-hosting-v1/first-open-web-child.ts#L33) · [逐单材料](../ops/platform-hosting-v1/first-open-installation.ts#L170) | `cleanup` 的权限摘要来自安装期对样本资源 ARN 的 IAM 模拟。每单生成新观察时间，实际检查 Cell 栈时沿用同一摘要，仍缺本单具体目标的权限范围与时效核验。付款预留后若 Stripe 创建或 SQL 附加未完成，同一草稿无可复用链接时会返回空，未见该状态的对账恢复入口。正式串联验收见第 7 节。 [安装期 IAM 检查](../ops/platform-hosting-deploy-v1/permanent-first-open-environment.mjs#L75) · [本单 Cell 检查](../ops/platform-hosting-v1/first-open-rds-cell.ts#L295) · [付款预留](../ops/platform-web-database-role-v1/sandbox-first-purchase-ddl.ts#L119) |
| 4. 控制库与时限 | `0015–0020` 保留原迁移，分别处理实际绑定、受限写入、不可变审批、支付授权和退役账本。定向测试覆盖 54 分 59 秒、55 分钟、60 分钟和隔夜，审批以后才取执行租约。旧执行保留追溯。正式初始化 CLI 有模拟首次安装及升级证据。 [受限写入](../db/postgres-migrations/0016_first_open_write_resource_binding.sql) · [审批快照](../db/postgres-migrations/0017_first_open_approval_snapshots.sql) · [时限测试](../tests/first-open-lifecycle-approval.test.mjs#L83) | 部分资源可能在完整绑定写入前已创建。现有单租户退役入口要求已有成功执行和完整绑定，缺失败中途资源按本单归属核销的闭环。数据库证据来自替身，按第 7 节允许的范围执行。 [创建顺序](../ops/platform-hosting-v1/first-open-tenant-materializer.ts#L126) · [绑定时点](../ops/platform-hosting-v1/first-open-claimed-resources.ts#L95) · [退役入口约束](../ops/platform-hosting-deploy-v1/tenant-retirement-postgres.mjs#L13) |
| 5. 支付、存储与权限 | 正式租户授权限定所有者、环境和固定版本，Web 路径只读取元数据；测试环境走独立测试授权。`process-lease/v1`、独立 TLS 及固定 Secret 版本、共享桶租户前缀、独立租户角色与单租户退役已有定向证据。 [支付授权](../ops/platform-hosting-v1/tenant-payment-authorization.ts#L19) · [IAM 范围](../ops/aws-sandbox/first-open-web-iam-candidate.mjs#L176) · [退役测试](../tests/platform-tenant-retirement.test.mjs#L156) | 两环境串联使用测试支付，生产所有者授权到本单子进程消费同一固定版本目前只有分段证据。TLS 握手、正式租户授权和三租户隔离的串联缺项见第 7 节。 |
| 6. 代码实施对照 | 配置、付款、审批、启动、资源准备、绑定、媒体与 IAM、执行及清理均已有对应实现。整套删除先发现后增租户栈，在租户退役未完成时阻止首次破坏性写入。 [环境安装](../ops/platform-hosting-deploy-v1/permanent-first-open-environment.mjs) · [绑定存储](../ops/platform-hosting-v1/first-open-resource-binding-store.ts) · [删除盘点](../ops/platform-hosting-deploy-v1/platform-delete-tenant-stacks.mjs#L38) | 部分创建且尚未形成完整绑定的失败路径仍缺核销闭环，见第 4 节。 |
| 7. 离线验收 | 正式 CLI、真实本机 Web 与子进程、真实本机 TLS、外部服务替身均有分段或历史串联证据。六组反例的覆盖程度见下表。 | **完整验收未通过。** 上一轮串联替换了正式 Web 审批存储和复核、付款走 IPC，TLS 对端使用自带成功响应的测试路由。这三处不满足正式调用链的验收条件。当前复跑结果另列。 [Web 替身](../tests/fixtures/first-open-web-child-default-web.mjs#L23) · [子进程测试挂接](../tests/fixtures/first-open-web-child-process.mjs#L60) · [本机 TLS 路由替身](../tests/fixtures/first-open-loopback-control.ts#L24) |

### 第 7 节反例和证据边界

| 验收场景 | 目前的证据与判定 |
| --- | --- |
| 1. 第九单与容量 | 历史 Sandbox 模拟进程完成第九单。定向用例中，容量不足使租户资源写入保持 0。正式业务串联仍受第 5 项缺项约束。 [第九单](../tests/first-open-web-child-process.test.mjs#L318) · [容量拦截](../tests/deployment-s3-worker.test.ts#L1301) |
| 2. 隔夜和时限 | 可控时钟覆盖 3299、3300、3600 和 39600 秒。失效订阅、过期授权、旧状态和审批范围变化有拒绝用例。 [审批时限](../tests/first-open-lifecycle-approval.test.mjs#L83) · [运行时拒绝](../tests/deployment-s3-worker.test.ts#L1312) |
| 3. 去重与恢复 | 分段覆盖重复付款、并发审批、双 Web 竞争、未批准、创建失败、中断、重启、资源回包丢失、下发及核验失败、提交及回读不明。发布回滚中整套删除调用数为 0。部分创建后的资源核销见第 4 节。 [Web 主进程与启动反例](../tests/first-open-web-child-process.test.mjs) · [资源、状态与失败证据](../tests/deployment-s3-worker.test.ts#L1252) · [发布回滚](../tests/platform-deployment-portability.test.mjs#L394) |
| 4. 租户和环境隔离 | 按对象分段覆盖错环境和错资源；单租户退役 CLI 保留一个预置邻居及共享 RDS、S3。尚未在两套环境的动态 A、B、C 上验证 A 失败或退役后 B、C 业务和管理入口均继续工作，或对调两租户的角色、Secret、证书、数据库、网络和前缀并逐项断言首次越权写入为 0。 [跨环境拦截](../tests/platform-deployment-portability.test.mjs#L461) · [错网络目标](../tests/first-open-private-control.test.mjs#L98) · [单租户退役](../tests/platform-tenant-retirement.test.mjs#L156) |
| 5. 正式调用链 | 历史运行确实启动 Node.js Web 和子进程。真实本机 TLS 有证书校验、一次 POST 和四次 GET；错误证书有定向检查。正式支付 HTTP、正式审批服务端复核与同一数据库快照、租户后端正式下发及回读、正式实例查询和日志，仍缺同一次 A、B、C 测试中的连贯证据。 [TLS 请求断言](../tests/deployment-s3-worker.test.ts#L1281) · [TLS 拒绝](../tests/first-open-private-control.test.mjs#L179) · [历史串联](../outputs/platform-tenant-opening-separation/continuation-formal-web.log) |
| 6. 部署边界 | 模拟安装、发布、删除和缺材料停止已有分段证据。按单运行走 Web 子进程。AWS、Stripe、数据库、买家公网和镜像均使用替身。本次审核 AWS、实库、DNS、GitHub、镜像发布、真实客户和资源变更均为 0。 |

### 本次复跑与状态

以 Node.js 本地运行，测试移除 AWS、Stripe 和数据库进程环境变量，以子进程替身、IPC 和本机 TLS 提供输入。正式 CLI 的模拟写入由各测试断言。两环境各一次初装及一次模拟 Web 发布，订单阶段两边的部署写入均为 0，Web/Cell/平台状态在重算后确认不变。

| 运行 | 通过 | 失败 | 跳过 | 结果 |
| --- | ---: | ---: | ---: | --- |
| 定向组 | 38 | 0 | 0 | 付款、时限、审批、支付授权、安装门禁、IAM、清册和退役边界。 [输出](../outputs/platform-tenant-opening-separation/hold-audit-focused.tap) |
| 两环境联合，首次 | 0 | 1 | 0 | 本地 Web 请求在 2500 毫秒阈值内未完成，保留原失败。 [输出](../outputs/platform-tenant-opening-separation/hold-audit-formal-web.tap) |
| 同一联合用例，单独重跑 | 1 | 0 | 0 | 两环境各三单、Sandbox 第九单、配置与模拟平台状态无差异。正式调用链仍有上表缺项。 [输出](../outputs/platform-tenant-opening-separation/hold-audit-formal-web-rerun.tap) |

```powershell
node --experimental-strip-types --test --test-concurrency=1 tests/portable-first-purchase.test.mjs tests/first-open-lifecycle-approval.test.mjs tests/tenant-payment-authorization.test.mjs tests/first-open-installed-provisioning.test.mjs tests/platform-tenant-retirement.test.mjs tests/platform-delete-tenant-stacks.test.mjs tests/t42-first-open-shared-install-iam.test.mjs
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
```

本次只登记审核结果。架构改造保持**进行中**。真实部署准备另见[暂停台账](saas-first-open-ecs-migration-plan.md#sandbox-live-preparation-paused)，现存资源原样保留。

<a id="separation-formal-chain"></a>
### 正式调用链及逐单清理权限的离线续作

- **Web、付款和审批。** 双环境联合用例在 Web 运行期间从正式购买 HTTP 发起合成订单，走同一环境的 Stripe 请求替身和签名回调。拒绝错误来源及错误签名，重复购买与重复回调复用原订单。正式审批存储核对服务端范围并写入不可变快照。Web 用正式启动选择和派发存储取得一次启动权；子进程从同一控制库替身读取本单快照及 ACK，核对执行编号、宿主和快照摘要。实例接口回读实际审批、任务启动和执行日志。 [付款测试](../tests/fixtures/separated-first-open-http.mjs) · [审批 SQL 替身](../tests/fixtures/first-open-approval-db.mjs) · [联合用例](../tests/first-open-web-child-process.test.mjs)
- **私网管理。** 指定本机租户仓时，每单通过独立 Node.js 进程启动正式私网 TLS 服务、JWT 中间件和管理路由。客户端沿用 9443 契约，测试连接由回环动态端口承接。租户侧只替换 SQL 边界，一次下发事务提交后三次独立查询可读同一配置。修复首次探测错误拒绝全新租户的问题。初始状态仅在现行固定私网 TLS、执行编号和镜像摘要匹配，且租户及执行绑定均未写入时允许进入首次下发。后续回读继续检查已绑定归属、操作纪元及配置摘要。 [预检判断](../lib/deployments/execution/control-client.ts#L167) · [正式租户路由测试](../tests/first-open-formal-tenant-control.test.ts)
- **逐单清理权限。** 读取本单工作负载、媒体和租户执行角色栈的精确路径。已存在的栈核对物理 ARN、所属环境、角色、标签、操作围栏和删除保护。尚未创建的路径明确记为预期 ARN。按本单资源和配置中的清理身份模拟两项权限，记录范围、IAM 决策和实际观察时间；阶段回读重新观察，拒绝用安装期摘要冒充当次权限证据。Web IAM 候选仅增加带订单标签的单一清理身份策略模拟读取，未安装。定向验证中，拒绝和错归属在首次租户资源写入前停止。 [资源与权限核对](../ops/platform-hosting-v1/first-open-cleanup-permissions.ts) · [定向结果](../outputs/platform-tenant-opening-separation/order-cleanup-permissions-acceptance.tap)
- **范围和剩余项。** 真实 Web、Node.js 子进程、租户后端 TLS 和正式路由在本机执行。AWS、Stripe、两个数据库、镜像、买家公网和生产授权来源使用替身。本次 AWS、真实数据库、发布、DNS、真实资源创建与删除均为 0。尚缺部分创建失败后的按单资源核销、付款创建或附加失败后的草稿对账恢复，以及两套环境动态租户在 A 失败或退役后对 B、C 业务和管理入口的独立回读。生产租户授权到固定收款凭据的证据仍限于分段测试。完整改造仍为**进行中**。

| 复跑 | 通过 | 失败 | 跳过 | 证据 |
| --- | ---: | ---: | ---: | --- |
| 两环境正式联合用例 | 1 | 0 | 0 | 每环境 `purchase-http=3`、`approval-snapshot=3`、`formal-tenant-handler=3`、`cross-environment-write=0`。 [双环境日志](../outputs/platform-tenant-opening-separation/formal-chain-two-environments.tap) |
| 付款、审批、退役、租户控制和 IAM 定向组 | 49 | 0 | 0 | [定向日志](../outputs/platform-tenant-opening-separation/formal-chain-focused.tap) |
| 逐单清理权限和相关运行时定向组 | 31 | 0 | 0 | 与上一组有重叠。 [权限日志](../outputs/platform-tenant-opening-separation/order-cleanup-permissions-acceptance.tap) · [类型检查](../outputs/platform-tenant-opening-separation/order-cleanup-permissions-typecheck.log) |
| 租户仓基线 | 25 | 0 | 0 | 未修改租户仓，使用其现有校验及本地替身。 [租户仓日志](../outputs/platform-tenant-opening-separation/formal-tenant-backend.tap) |

联合测试在本机设置 `TEST_TENANT_BACKEND_ROOT=E:/NodejsProject/SpeedFeast_Backend_main`、`TEST_OPENSSL_EXECUTABLE=G:/PortableGit/mingw64/bin/openssl.exe`。进程移除 AWS、数据库和支付凭据相关环境变量。保留开发期间的 [快照字段不符回执](../outputs/platform-tenant-opening-separation/formal-chain-final.tap) 与 [模拟对端提前退出回执](../outputs/platform-tenant-opening-separation/formal-chain-verified.tap)。定向静态检查 0 错误、4 处未使用解构变量提示。 [ESLint](../outputs/platform-tenant-opening-separation/formal-chain-eslint.log)

```powershell
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test --test-concurrency=1 tests/portable-first-purchase.test.mjs tests/first-open-lifecycle-approval.test.mjs tests/tenant-payment-authorization.test.mjs tests/platform-tenant-retirement.test.mjs tests/platform-delete-tenant-stacks.test.mjs tests/first-open-formal-tenant-control.test.ts tests/t42-first-open-rds-control.test.mjs tests/first-open-installed-provisioning.test.mjs tests/t42-first-open-shared-install-iam.test.mjs
node --experimental-strip-types --test --test-concurrency=1 tests/first-open-installed-provisioning.test.mjs tests/t42-first-open-shared-install-iam.test.mjs tests/t42-first-open-rds-cell.test.mjs tests/t42-first-open-resource-entry.test.mjs tests/first-open-tenant-media.test.mjs
# 以下命令从租户后端仓目录执行
node --test test/saas_auth.test.js test/private_control_server.test.js test/saas_control.test.js
```

<a id="separation-failed-first-open-retirement"></a>
### 失败开通资源核销续作

正式删除工具新增 `failed-first-open <executionId>` 预览和执行。控制库检查已退出的开通子进程、已终止或已过期且次数耗尽的本单租约、不可变审批、资源归属与实际创建纪元。已开始激活、已有后继部署、仍可能运行或资源归属缺证的订单保留待核对。增量迁移 `0021` 记录本单批准摘要并阻止后续租约、激活及归属写入，接受尚未形成完整资源绑定的订单。已应用的迁移文件保留。 [控制库门禁](../ops/platform-hosting-deploy-v1/failed-tenant-retirement-postgres.mjs) · [0021](../db/postgres-migrations/0021_failed_tenant_retirements.sql)

预览交叉核对平台、Cell、共享 RDS 和 DynamoDB 归属账本，列出本单实际栈与角色、逻辑库和角色 OID、运行 Secret 的固定版本、共享桶中的本单对象。对于成功响应丢失的创建，根据已登记纪元和本单资源证据复核物理标识。数据库已创建却未写入归属注释时，仅接受有准确所有者及三个已标记角色、关闭连接且没有会话的新库。读取失败、物理标识变化、外来对象及不明角色单列阻塞。 [命令入口](../ops/platform-hosting-deploy-v1/platform-delete-failed-first-open.mjs) · [盘点](../ops/platform-hosting-deploy-v1/platform-failed-tenant-inventory.mjs) · [数据库检查](../ops/platform-hosting-deploy-v1/failed-first-open-withdrawal.mjs)

执行绑定同一清单、同一摘要和独立清理身份。先停止本单后续写入，再依赖顺序撤回工作负载、独占逻辑库及角色、Secret、媒体对象和专属角色栈。写入回包丢失用实际状态核对，同一写入登记只用一次。Secret 恢复期为七天。恢复期结束后使用原批准清单独立查无再完成核销。若进程被强制终止而协调表仍为 `ACTIVE`，保留锁及原批准待核对。共享 RDS、S3 桶、平台与 Cell 栈、归属账本及其他租户继续保留。 [撤回与逐项回读](../ops/platform-hosting-deploy-v1/failed-first-open-withdrawal.mjs) · [运维命令](saas-platform-aws-deploy-and-delete.md#failed-first-open-retirement)

| 离线回归 | 通过 | 失败 | 跳过 | 结果 |
| --- | ---: | ---: | ---: | --- |
| 核销正式 CLI、归属盘点、逐项撤回、控制库门禁及原退役 | 32 | 0 | 0 | 创建回包丢失后从实际资源恢复。Secret 撤回回包丢失后回读进入恢复期，同一清单重跑零重复删除。错误执行编号、后继纪元或外来 Secret 零写入。逻辑库归属未确认时保留其余盘点。 [回执](../outputs/platform-tenant-opening-separation/failed-first-open-final.tap) |
| 控制库正式初始化及既有环境增量升级 | 1 | 0 | 0 | `0021` 账本、目录约束与历史兼容。 [回执](../outputs/platform-tenant-opening-separation/failed-tenant-retirement-control-install.tap) |
| 双环境零订单安装及各三单正式调用链 | 1 | 0 | 0 | 使用真实本机进程与 TLS，AWS、支付、数据库和镜像使用替身。 [回执](../outputs/platform-tenant-opening-separation/failed-first-open-portability.tap) |

```powershell
node --experimental-strip-types --test --test-concurrency=1 tests/platform-tenant-retirement.test.mjs tests/platform-failed-tenant-inventory.test.mjs tests/failed-first-open-withdrawal.test.mjs tests/failed-tenant-retirement-postgres.test.mjs tests/platform-delete-tenant-stacks.test.mjs
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
```

同一环境材料与隔离副本 SHA-256 仍为 `bc821c7f6522dfff79422c7e7e413e12d92ca12930a2640bdd70791c8bf5ca15`。执行与盘点模块的 ESLint 检查无告警。 [静态检查](../outputs/platform-tenant-opening-separation/failed-first-open-eslint.log)

本轮真实 AWS、真实数据库连接、IAM 变更、GitHub、镜像发布、真实资源撤回及客户操作均为零。完整生命周期改造仍为**进行中**。付款创建或附加失败后的草稿对账恢复为下一检查点，正式租户收款授权串联及动态 A 失败或退役后 B、C 的业务与管理连通验收仍待补齐。

<a id="separation-checkout-draft-recovery"></a>
### 付款草稿对账与恢复

购买页继续提交到原首单入口。新草稿在同一预留事务中保存 Stripe 请求摘要。摘要绑定当前环境、支付模式、实际表单参数和配置中的凭据指纹。相同工作区、套餐、模板、配置、金额和币种仍按原订单核验。仅在原草稿十分钟有效期内，经控制库确认的同一请求可沿用 `checkout_<orderId>`；期限检查使用数据库返回的原截止时间。既有付款回调验签、附加和原子登记函数保留。 [Stripe 幂等请求](https://docs.stripe.com/api/idempotent_requests) · [预留与恢复 SQL](../ops/platform-web-database-role-v1/sandbox-first-purchase-ddl.ts) · [购买执行](../lib/purchases/portable-first-purchase.ts)

| 情形 | 恢复行为 |
| --- | --- |
| Stripe 创建未执行或创建成功后回包丢失 | 再次提交原套餐和配置。若凭据与请求摘要仍匹配，发送同一个幂等键和完全相同的表单。核对返回的会话、订单引用、模式、金额及币种，确认后附加到原订单。 |
| 会话附加未提交 | 回读无相同链接，返回 `CHECKOUT_ATTACHMENT_UNCONFIRMED`，同一草稿仍可在原窗口内恢复。 |
| 会话附加已提交，回包丢失或并发产生重复附加 | 重新读取该工作区的原订单。只有同一条有效 Checkout 链接经读回确认后才返回。后续点击沿用已有链接。重复签名回调复用同一付款结果。 |
| 原窗口过期、旧草稿缺请求摘要或凭据及请求发生变化 | 返回 `CHECKOUT_RECOVERY_REQUIRED`，草稿保留待核对。相同检查也拦截数据库返回已过期的恢复凭证。 |

账单页的工作区所有者可以从草稿提示返回原购买表单。新控制库直接生成当前付款目录。已有环境先用正式控制库入口核对原五个受限函数、权限、列和约束；准确旧目录才允许在一笔事务追加私有摘要列和受限恢复函数，提交后以独立连接出具新回执。未完成增量升级或目录出现漂移会阻止新版 Web 发布。原已应用迁移及旧订单不改写。 [账单页](../app/dashboard/billing/page.tsx) · [目录检查](../ops/platform-hosting-deploy-v1/permanent-purchase.mjs) · [控制库入口](../ops/platform-hosting-deploy-v1/prepare-platform-control.mjs)

| 离线组 | 通过 | 失败 | 跳过 | 证据 |
| --- | ---: | ---: | ---: | --- |
| 正式付款 HTTP 与目录结构断言 | 30 | 0 | 0 | 两种 Stripe 模式覆盖创建前拒绝、创建回包丢失、并发恢复、附加提交前后失败、回读丢失、窗口和凭据变化、无效会话及重复付款。 [回执](../outputs/platform-tenant-opening-separation/payment-draft-recovery-http.tap) |
| 控制库正式预检、首次安装和既有环境升级 | 2 | 0 | 0 | 混合目录及异常权限阻断，升级后独立回读，同一批准重跑零额外写入。 [回执](../outputs/platform-tenant-opening-separation/checkout-recovery-control-catalog.tap) |
| 双环境正式 Web 串联 | 1 | 0 | 0 | 每环境故障注入三单，均完成付款、审批和开通。真实本机 Web、子进程与 TLS，Stripe、AWS、数据库和镜像使用替身。 [回执](../outputs/platform-tenant-opening-separation/checkout-recovery-two-environments.tap) |
| 原付款和账单、租户授权及 DDL 回归 | 28 | 0 | 1 | 临时 PostgreSQL 用例按离线范围跳过，双环境旧函数摘要测试通过。 [回执](../outputs/platform-tenant-opening-separation/checkout-recovery-baseline-with-loader.tap) |

```powershell
node --experimental-strip-types --test tests/portable-first-purchase.test.mjs
node --experimental-strip-types --test --test-name-pattern 'formal control checkout upgrade|portable opening trusts only' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --experimental-loader ./tests/cloudflare-loader.mjs --test --test-concurrency=1 tests/first-onboarding-purchase.test.mjs tests/first-onboarding-billing-page.test.mjs tests/stripe-payment.test.ts tests/portable-first-purchase-recovery-ddl.test.mjs tests/tenant-payment-authorization.test.mjs
```

真实 Stripe、AWS、数据库连接、IAM、发布和实际客户操作均为零。下一检查点是正式租户收款授权到子进程固定版本消费的离线串联。动态三租户隔离仍待验。

<a id="separation-tenant-payment-fixed-version"></a>
### 正式租户收款授权的固定版本消费

复用所有者的同源授权接口和原 `0019`。授权端只读来源元数据，控制库按生产环境、同一工作区、当前所有者及审批时点查询有效授权。Web 子进程通过现有私有凭据读取器请求准确的 ARN 和 `VersionId`，AWS 候选策略要求版本与来源 `AuthorizedVersionId` 标签相符。读取前后及 `CreateSecret` 发出前重新查询控制库并比较原绑定，授权无法确认则停止。运行 Secret 沿用原存储及固定版本绑定，测试核对其中两项租户收款字段与获准来源逐项一致。平台 Stripe 收费使用独立的测试替身。 [授权接口](../ops/platform-hosting-v1/tenant-payment-authorization.ts) · [控制库](../db/postgres-migrations/0019_tenant_payment_authorization_registration.sql) · [固定版本读取](../ops/platform-hosting-v1/first-open-reviewed-credentials.ts) · [写入门禁](../ops/platform-hosting-v1/first-open-initial-credentials.ts)

| 验收 | 通过 | 失败 | 结果 |
| --- | ---: | ---: | --- |
| 授权接口、固定版本、运行凭据及 IAM 候选 | 23 | 0 | 覆盖所有者与同源检查、固定版本和权限范围。 [定向回执](../outputs/platform-tenant-opening-separation/tenant-live-payment-focused.tap) |
| 正式 CLI 零订单部署及双环境开通 | 1 | 0 | `ca-central-1`、`eu-west-1` 各三单在同一持续运行的 Web 完成付款、授权、实例审批、一次领取、本机 TLS、激活及独立回读。每单一次固定来源版本读取、一次租户运行 Secret 写入。`ca-central-1` 另跑第九单。两地复用同一组模拟镜像摘要，目标材料、平台与 Cell 栈、Web 任务定义及进程不随订单变化。 [联测回执](../outputs/platform-tenant-opening-separation/tenant-live-payment-two-environments.tap) |
| 联测中的六个拒绝情形 | 6 | 0 | 授权提前撤销、错误工作区、来源版本标签变更、返回错误版本、读取期间撤销、写入前撤销，均无运行 Secret 写入、工作负载栈写入或激活。该行计数包含在上一行联测中。 |

第一次联测在最后一个负例失败。授权门禁已停住写入，但通用 AWS 错误包装丢失了失败分类。修正为 `TENANT_PAYMENT_AUTHORIZATION_UNCONFIRMED` 后重跑通过。 [首次联测回执](../outputs/platform-tenant-opening-separation/tenant-live-payment-two-environments-first.tap)

```powershell
$env:Path = 'G:\PortableGit\mingw64\bin;G:\PortableGit\usr\bin;' + $env:Path
$env:TEST_OPENSSL_EXECUTABLE = 'G:/PortableGit/mingw64/bin/openssl.exe'
$env:TEST_TENANT_BACKEND_ROOT = 'E:/NodejsProject/SpeedFeast_Backend_main'
node --experimental-strip-types --test --test-concurrency=1 tests/tenant-payment-authorization.test.mjs tests/first-open-reviewed-credentials.test.mjs tests/first-open-initial-credentials.test.mjs tests/first-open-installed-provisioning.test.mjs tests/t42-first-open-shared-install-iam.test.mjs
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
```

真实证据覆盖本机 Web、Node.js 子进程、TLS 握手和租户后端正式管理路由。控制库、AWS、Stripe、镜像及外部网络由本地替身提供。没有真实 AWS 调用、数据库连接、Stripe 操作、IAM 变更、云发布、客户开通或变更真实 `target.json`。ESLint 与空白检查通过。

撤销复核止于发送 `CreateSecret` 前最后一次查询。控制库撤销和 AWS 写入没有跨服务事务，已发出的请求按原回读及核销流程处理。生产流程可能已将本单媒体角色写入后再进入凭据阶段，失败时沿用本单核销。下一步验收两套环境中 A 失败或退役后 B、C 的服务，以及跨租户资源对调的写入边界。


<a id="separation-dynamic-tenant-isolation"></a>
### 双环境动态租户隔离验收

**平台部署与租户开通生命周期分离，离线验收通过。** 本轮补齐第 7 节的动态隔离证据。两个模拟环境均沿用同一次零订单平台安装和持续运行的 Web，从正式付款和审批入口开通 A、B、C。另用一笔独立合成订单 A′ 在 Management 已创建本单工作负载后注入 Inspector 归属不符。A′ 领取一次，状态停在 `self_check:failed`，激活为零。随后用 A 的实际子进程绑定运行 `delete-platform.mjs tenant` 的 `plan/apply`。预览写入为零，模拟 Secret 恢复期结束后用原摘要核销。重复执行零额外资源写入。 [双环境回执](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-two-environments.tap)

| 模拟环境 | A′ 开通失败后的 B、C | A 退役后的 B、C | 六类对调 | A 退役写入 |
| --- | --- | --- | --- | --- |
| `ca-central-1` | 两租户业务和管理入口均可用 | 两租户原进程、店铺 ID、已提交配置一致 | 6/6 拒绝，越权写入 0 | A 专属 12，B/C 与共享资源写入 0 |
| `eu-west-1` | 两租户业务和管理入口均可用 | 两租户原进程、店铺 ID、已提交配置一致 | 6/6 拒绝，越权写入 0 | A 专属 12，B/C 与共享资源写入 0 |

正式业务路由的签名 `GET /api/stores/bootstrap`、`/health` 和严格 `tenant-v1` `/ready` 均返回 200。管理入口用真实本机 HTTPS 和正式 JWT 读取 `/api/saas/control`，核对租户及已提交配置。业务端上的 `/api/saas` 和 `/api/saas/control` 均返回 404。A 的模拟退役经独立回读后，关闭其本机端点，业务和管理端口均拒绝连接。B、C 各保留一次原开通提交和一条成功操作记录。 [本机端点](../tests/fixtures/first-open-loopback-control.ts)

把 B 的模拟实际绑定代入 C 的正式校验，分别验证执行角色、运行 Secret ARN 和固定版本、TLS 指纹、逻辑库名、ECS 服务任务和 ENI、共享 S3 前缀。错证书在建立 TLS 连接前拦截，外来网络目标在 ENI 查找及配置请求前拦截。两套环境合计 12 个反例均无越权写入。 [对调测试](../tests/fixtures/first-open-tenant-swaps.ts)

修正单租户退役校验以兼容当前 v3 绑定。工作区从控制库、审批选择和资源围栏交叉核对。旧绑定若仍含 `scope.workspaceId`，冲突时即使重算摘要也会在首次写入前被拒绝。回读确认继续保留 B、C 的角色、运行 Secret、逻辑库、S3 对象、工作负载以及共享 RDS、S3 桶和父栈。 [退役校验](../ops/platform-hosting-deploy-v1/platform-delete-tenant.mjs) · [正式 CLI 接线](../tests/fixtures/dynamic-tenant-retirement.mjs)

| 测试组 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| 双环境正式 CLI、Web 和租户链路 | 1 | 0 | 0 |
| 退役、归属、Inspector 和正式租户路由 [回执](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-focused.tap) | 42 | 0 | 0 |
| Worker 与开通边界 [回执](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-worker.tap) | 22 | 0 | 0 |

```powershell
$env:Path = 'G:\PortableGit\mingw64\bin;G:\PortableGit\usr\bin;' + $env:Path
$env:TEST_OPENSSL_EXECUTABLE = 'G:/PortableGit/mingw64/bin/openssl.exe'
$env:TEST_TENANT_BACKEND_ROOT = 'E:/NodejsProject/SpeedFeast_Backend_main'
$env:TEST_FIRST_OPEN_TENANT_ISOLATION = '1'
node --experimental-strip-types --test --test-name-pattern 'both zero-order' tests/platform-deployment-portability.test.mjs
node --experimental-strip-types --test --test-concurrency=1 tests/t42-first-open-rds-inspector.test.mjs tests/platform-tenant-retirement.test.mjs tests/platform-delete-tenant-stacks.test.mjs tests/failed-tenant-retirement-postgres.test.mjs tests/failed-first-open-withdrawal.test.mjs tests/first-open-formal-tenant-control.test.ts
node --experimental-strip-types --test --test-name-pattern portable tests/deployment-s3-worker.test.ts
```

联测先后定位了测试替身的角色样本初始化顺序、任务定义的稳定摘要和 `Fn::Sub` 求值问题，修正后全链路复跑通过。ESLint、空白检查及定向 TypeScript 检查通过。 [首次联测](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-two-environments-first.tap) · [第二次联测](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-two-environments-second.tap) · [第三次联测](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-two-environments-third.tap)

真实证据覆盖本机 Web、开通子进程、原租户进程、HTTPS、买家 HMAC、管理 JWT 和正式路由。AWS、ALB、Stripe、镜像、PostgreSQL 与 RDS TLS 身份使用替身。真实 AWS、实库连接、部署、云资源操作、GitHub 和实际客户开通均为零，原目标配置未改。本次离线任务收尾，T4.3 正式切换继续暂停。
