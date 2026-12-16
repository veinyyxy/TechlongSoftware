# SaaS 变更定稿 · 平台部署与租户开通生命周期分离

**当前复核结论。** 平台部署与租户开通生命周期分离，离线验收通过。目标为平台部署一次，此后新增租户无需修改 `target.json` 或重新发布、重启 Web。按第 1–7 节逐项查看现有实现、证据和缺项。真实 AWS 部署与镜像发布已暂停。 [双环境动态租户隔离](#separation-dynamic-tenant-isolation) · [正式租户收款授权](#separation-tenant-payment-fixed-version) · [付款草稿恢复](#separation-checkout-draft-recovery) · [失败开通资源核销](#separation-failed-first-open-retirement) · [正式调用链续作](#separation-formal-chain) · [前次本地复核](#separation-local-audit) · [真实准备暂停台账](saas-first-open-ecs-migration-plan.md#sandbox-live-preparation-paused)

本变更调整[部署手册「正式 Web 付款与首开材料」](saas-platform-aws-deploy-and-delete.md#正式-web-付款与首开材料)中按订单准备材料和重新发布 Web 的流程。沿用[多环境部署约定](saas-platform-aws-deployment-portability.md)、[共享 ALB 与 RDS 架构](saas-first-open-shared-alb-rds-change.md)和 [Web 子进程模型](saas-first-open-web-child-process-change.md)。[总方案第 6.1 节](saas-first-open-ecs-migration-plan.md#independent-tls-portable-first-open)的既有验收记录保留，不能用作本次变更的通过证据。

本次确认仅定稿变更要求。T4.2 保留历史收尾和双库现场免测记录，T4.3 正式数据库切换继续暂停。本文不授权真实 AWS 操作、IAM 变更、数据库连接、发布、客户开通或资源删除。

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
