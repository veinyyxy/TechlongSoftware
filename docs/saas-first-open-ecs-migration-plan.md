# SaaS 租户首次开通总方案

**当前检查点｜已有 AWS SaaS 控制库无损增量升级至 0031，等待真实环境操作批准。** SaaS 平台后台管理数据库权限修正及数据库替身字段存在性保护已完成，全部离线验收及独立审核通过。 T4.2 已收尾，T4.3 正式切换继续暂停。 [第 6.1 节](#platform-admin-database-acl-review-fix-4)

**历史验收｜`foundation:init` 0029 权限验收回滚已修复，离线验收通过。** 121 项通过。用户在本轮确认 0029 已上线。 [第 6.1 节](#platform-stripe-0029-web-acl)

**历史验收｜Stripe 第二阶段全部离线验收及独立审核通过。** 用户已确认审核结论。原 249 项和新增 2 项全部通过。加拿大和爱尔兰的完整开通、续费及六组双 Web 竞争均有本轮原始回执。T4.3 正式数据库切换继续暂停。 [第 6.1 节](#platform-stripe-phase2-update-web-guard)

**当前检查点｜Stripe 第二阶段侧线程四项审核修正完成，联合离线验收通过，等待独立复核。** 249 项通过，A01–A20、S01–S32 和三组双环境联测通过。加拿大旧 Web 接管与已有订阅付款在同批完成。T4.3 正式数据库切换继续暂停。 [第 6.1 节](#platform-stripe-phase2-side-review)

**此前独立改造｜ECS 任务分页及租户 TLS 证书恢复修复完成，平台部署与租户开通生命周期分离离线验收通过。** 真实启用须另行授权。 [第 6.1 节](#tenant-opening-ecs-task-pagination) · [真实准备暂停台账](#sandbox-live-preparation-paused)

**2026-11-27（温尼伯）历史架构记录。** Web 容器按单启动独立 Node.js 子进程。基础设施定稿为单 VPC、共享公网 ALB、平台与租户独立 Fargate 服务、一个私有 RDS 实例内两个业务库。T1–T3、T4.1 原完成记录及 Web 子进程离线证据保留。 [共享 ALB 与 RDS 变更定稿](saas-first-open-shared-alb-rds-change.md) · [Web 子进程变更](saas-first-open-web-child-process-change.md)

## 1. 改什么，为什么改

客户只和 SaaS 交互：付款后看见待开通，开通后在同一平台取得访问地址。如果开通中断，平台应能指出卡在哪一步，而不需要客户找 GitHub run，也不应让客户再买一次。

原有 Sandbox 路径把合格的 Stripe 付款登记为一条待审任务，由 GitHub dispatcher 配对启动 Management、RunOnce 和 Inspect。T1–T3 已按原独立 ECS 方案离线验收。现行单笔首开改由 Web 子进程承载。两库正式切换继续暂停。本地 SaaS 继续使用 Neon。当前架构中，开通子进程从 Web 宿主访问私有数据库和本单租户任务的私网 TLS 9443。Inspector 通过共享公网 ALB 的 443 业务入口另行检查租户健康和就绪。 [原 Sandbox 入口](../.github/workflows/sandbox-first-open-v1.yml) · [数据库迁移范围](#rds-migration) · [现行网络架构](saas-first-open-shared-alb-rds-change.md)

**规则：GitHub 只参与软件交付，不参与任何一笔客户订单的开通。**

- **发布镜像时，GitHub Actions 按两仓各自配置的分支构建并推送到私有 ECR。** 默认 `main`，由用户本人批准发布作业。手动生成镜像、下载和查看可单独进行。[发布路径和验收条件](saas-first-open-direct-ecr-change.md)
- **客户开通时**，Web 使用已部署的固定平台镜像启动本地子程序。为本单部署的租户 API 仍由 ECS 按已批准的后端镜像摘要启动。批准、执行、核验和读回均在 SaaS 与 AWS 的正式路径完成。

**SaaS 管理后台 → 待开通实例：每条实例记录提供两个按钮。** 付款只登记实例。

- **「批准并开通」**：只批准当前实例。服务端先检查该实例是否已经在等待调度或正在开通；如果是，直接显示当前步骤，不再启动。其他未点击的实例保持待开通。
- **「查看开通过程日志」**：只读显示当前实例的开通进度和错误，不会批准、重试或启动任务。未开始时显示「尚无开通日志」；执行中和失败后仍可查看。服务端按管理员的数据权限及实例 ID 限定查询，不能通过更换 ID 查看无权访问的实例。

## 2. 由 Web 主进程按单启动开通子进程

**一个 Web ECS 任务、同一容器，Web 主进程常驻，每单另起一个 Node.js 子进程。** 三个开通步骤在这个子进程内顺序调用。平台镜像默认命令继续运行 Web，租户 API 继续作为单独的 ECS 服务运行。[Web 子进程变更方案](saas-first-open-web-child-process-change.md) · [按单启动 ECS 的原方案](#dedicated-first-open-history)

1. **付款登记。** SaaS 保留待开通实例，等待管理员对该实例的批准。
2. **批准提交后启动。** Web 在控制库提交本单批准和启动意图。只有原子取得启动权的 Web 副本才在自身容器内启动固定子模块，只传执行编号。请求返回后，Web 继续服务。
3. **每单退出。** 成功后先提交、回读并记录结果，随后子进程退出。失败或中断保留最后确认的进度，Web 主进程及租户 API 继续服务。

每个子进程只处理本单，下面三个步骤共享同一执行编号。

| 顺序 | 内部步骤 | 工作 |
|---|---|---|
| 1 | Worker：领取 | 核对批准、实例归属、首版和执行条件，原子领取这条任务，取得并维护租约。 |
| 2 | Management：开通 | 确认该实例获分配的租户库归属正确且为空，恢复固定基线、执行架构迁移并启用租户登录。准备首代 Secret，通过受控 CloudFormation 入口部署租户 API，等待就绪并下发配置。 |
| 3 | Inspector：技术自检 | 同一进程重新读取数据库、栈、运行镜像、API 就绪和配置，与本单期望值比较。自检通过才原子激活并读回结果；不通过则记录原因，不报成功。 |

三个步骤通过本地函数衔接。子进程将阶段进度及已确认的资源引用持久化到 SaaS 控制库。Inspector 自行读取实际资源并比较，本单状态以原子提交及新连接回读为准。Web 宿主替换时，按执行编号和租约核对在途单。

## 3. 一单怎样完成

1. **付款 → 登记任务。** 复用验签、订单／会话／金额绑定和去重逻辑。Sandbox 复用既有待审任务；普通购买路径须单独证明“付款已提交但任务交接失败”可按原订单补齐，不能要求再次付款。浏览器回跳不作为付款证明。
2. **点击该行「批准并开通」→ 判断是否已在执行。** 服务端先校验审批权限和实例归属，再在同一数据库事务内按实例判断：已有待调度或执行中的记录，返回其执行编号和当前步骤，不创建新执行；没有活动执行，且订单已付款、实例待开通、任务仍可领取，才记录批准人、时间、目标版本和执行编号，登记启动意图及首条日志。不能靠页面禁用按钮代替服务端判断；两名管理员同时点击也只允许一次启动。
3. **调度 → 本地子进程。** 以执行编号原子争取启动权。只有持有启动权的 Web 副本才启动固定模块，子进程再次校验批准并原子领取。重复提交返回原状态。Web task ARN 是宿主信息，PID 是诊断信息。启动结果未知时保留原编号，先核对持久状态和资源。
4. **同一子进程执行：Worker → Management → Inspector。** 按第 2 节的顺序直接调用。每个新副作用前核对租约和资源归属；前一步失败不进入下一步。沿用原属栈管理 AWS 资源，不新增第二套直接创建器。
5. **自检通过 → 原子激活。** 用本次实际观测的结果绑定任务、执行编号和首版；原子写入实例 `active` 和访问地址、部署 `ready`、任务 `succeeded`、首版 `revision=0`。由本单子进程用新连接读回提交结果，并核对客户页面所用状态来源。

### 开通过程日志：只记录定位问题需要的信息

日志写入 **SaaS 控制数据库**，按实例 ID 和本次执行编号关联。管理员打开「查看开通过程日志」时，按时间顺序看到：最后完成了哪一步、现在在哪一步、失败在哪里。复用已有阶段记录，不复制整份容器日志。

| 什么时候记 | 记什么 |
|---|---|
| 批准、启动和阶段变化 | 时间、执行编号、步骤和状态。记录子进程启动、领取、数据库初始化、API 部署、自检、激活和退出。有助定位时附宿主或租户栈的去敏标识。 |
| 某一步失败或结果未确认 | 记录具体失败步骤、错误码（如有）、一句去敏原因。无法确认结果时如实写「结果未确认」，不猜成功或失败。异常退出若没来得及写错误，页面显示最后已记录的步骤，不编造原因。 |

例如：「数据库初始化｜完成」之后出现「API 部署｜失败｜AccessDenied｜执行身份无权创建租户栈」，管理员就能判断应查部署权限，不必重新排查付款或建库。**不记录**每次轮询、心跳、完整 SQL、原始请求／响应、密码、令牌、连接串或客户业务数据。查看日志本身不改变执行状态。

## 4. 具体复用与改动

| 代码位置 | 处理方式 |
|---|---|
| [Sandbox 付款处理](../lib/purchases/sandbox-first-purchase.ts)、[普通购买](../lib/purchases/management.ts)、[部署登记](../lib/deployments/management.ts) | 保留 Stripe 验签、关联、去重和原订单。新增针对已批准任务的可靠调度，不在 webhook 中调用 ECS。普通客户逐步接入，不能简单删除固定工作区检查。 |
| [首开 worker](../lib/deployments/execution/worker.ts)、[首次领取及约束](../lib/deployments/execution/first-onboarding-run-once.ts) | **管理员点哪条实例的「批准并开通」，后台就只开通哪条。** 执行前，以 SaaS 保存的本次批准记录为准：核对谁批准、批准的是哪个实例和版本、这次执行是否仍在允许的时间内，以及该实例是否已在开通。确认可执行后，沿用现有步骤：领取这条任务、逐步记录进度、向该实例的 API 下发配置。“租约”只是让这次执行暂时独占任务，防止另一个进程同时处理，不是客户实例的到期时间。如果无法确认某次写入是否成功，就停在最后能确认的步骤，不重复写入。旧 Sandbox 测试实例的编号和批准记录不能拿来替其他客户开通。 |
| [原 Express 空库与迁移](../ops/aws-sandbox/first-open-express-database.ts)、[管理端请求分派](../ops/aws-sandbox/first-open-management-bridge.ts)、[受控建栈](../ops/aws-sandbox/first-open-controlled-cfn.ts) | 复用空库检查、基线恢复、迁移、角色启用和受控建栈顺序。将 Express 集群身份与公网 writer 校验改接到本单获准的 RDS 实例、数据库和私有端点。沿用进程内固定调用和回执契约。 |
| [控制库连接与批量事务](../db/postgres.ts)、[Web 数据库身份配置](../ops/platform-hosting-v1/database-profile.mjs)、[开通任务数据库调用](../lib/deployments/execution/ecs-first-open-runtime.ts) | 按部署环境选择连接。SaaS 本地开发和数据库测试保留 Neon 连接路径，仅 AWS 部署使用 RDS 的原生 PostgreSQL TLS 连接。两条路径都须保留参数绑定、结果类型、受影响行数、批量事务与提交后另开连接回读的行为。 |
| [现有技术核验逻辑](../lib/deployments/execution/first-onboarding-inspection.ts)、[原子完成与回读](../lib/deployments/execution/first-onboarding-completion.ts) | 保留证据与实际资源的匹配、绑定版本和原子激活条件。把观测和比较逻辑接入进程内自检；新的完成契约明确接受本任务自检，不伪造旧的独立 Inspector 身份或回执。 |
| [旧 Web 通知](../ops/platform-hosting-v1/first-open-web-invoke.ts)、[旧 Lambda 启动器](../ops/platform-hosting-v1/first-open-launcher.ts)、[调度存储](../lib/deployments/execution/ecs-first-open-dispatch-store.ts) | 用 Web 本地固定子模块替代开通专用 Lambda／RunTask。迁移启动回执的存储及读取，兼容已存在的 ECS 执行记录。 |
| [平台 Dockerfile](../ops/platform-hosting-v1/Dockerfile) | 默认命令启动 Web，镜像内提供可被 Web 启动的固定子模块及所需的后端程序、`pg_restore` 和 CA。子进程复用宿主的已发布摘要，客户批准时无需构建或重新拉取平台镜像。 |

### 4.1 按钮点下后，哪些模块要接起来

下表按现行模型列 M1–M6。T1–T3 的原离线回执在第 6.1 节。变更影响的启动、领取、回读和退出在 T4.2 本地取证，真实一单由 T5 验收。

| 编号／落点 | 输入 → 处理 → 输出 | 可以查什么来确认已接好 |
|---|---|---|
| M1 管理后台：[实例列表](../app/admin/instances/page.tsx)、[实例详情](../app/admin/instances/[instanceId]/page.tsx) | 每条待开通记录显示「批准并开通」「查看开通过程日志」。前者只提交实例 ID；后者只读取该实例日志。批准成功后显示执行编号、状态、当前步骤。失败后仍能从同一实例查看日志。 | 付款不点按钮时没有执行；执行中再点返回原进度；查看日志没有写入或调度。 |
| M2 服务端批准处理＋控制库 | 从登录会话取得管理员身份，从数据库读取订单、工作区、任务和版本，不信任浏览器传入的付款状态、镜像或权限。按实例串行判断是否已有活动执行。有则返回原编号；无则在同一事务写入批准、启动意图和首条日志。 | 并发批准同一实例只产生一条活动执行；事务中断时不会留下“已批准但找不到执行”的半条记录。 |
| M3 本地调度与启动回执 | 复用已提交的启动意图。多副本通过控制库竞争同一执行的启动权，启动固定子模块，分别持久化启动结果及业务领取。 | 并发、启动失败、子进程崩溃和 Web 替换后按原执行编号核对。旧单 ARN 可追溯，新单无需独占 ECS ARN。 |
| M4 Web 镜像与子入口 | 默认 Web 入口和固定子模块同在一份已发布的平台镜像内。子进程只接收执行编号，装配获批依赖，按 Worker → Management → Inspector 顺序处理。 | 在同一容器从 Web 发起实际子进程，核对子进程及退出、固定依赖和 Web 持续响应。 |
| M5 数据库过程日志＋查询接口 | 复用能表达实例、执行编号、步骤、发生时间和结果的现有记录；不足才补字段。关键阶段结束记结果，失败追加去敏错误码和一句原因。查询按实例授权，再按本次执行编号与事件顺序显示，不混入其他单。 | 注入“建库成功、建栈被拒”故障，从后台能看到最后成功步骤及首个失败步骤；日志不含凭据、SQL 正文或客户数据。 |
| M6 技术自检＋完成回写 | 对比本单期望值与实际数据库身份、栈、ECS 镜像摘要、API 就绪和配置，再原子写入实例、部署、任务及初始版本绑定。提交后读回；管理页面与客户页面使用一致的最终状态。 | 注入错误镜像或健康检查失败，不能显示「已开通」；正常时实例 ID、可访问地址、版本和执行编号均能对应同一单。 |

**后台显示的状态如何判断：** 已付款但未批准显示「待开通」；批准事务已提交但任务还未领取显示「等待调度」；已领取则显示「开通中」及当前步骤；明确失败显示「失败」；外部调用或最终提交结果无法判定显示「结果未确认」及最后已知步骤；仅在 M6 完成并确认后显示「已开通」。这些是页面语义，优先映射已有数据库状态，不要求另造一套状态机。

<a id="rds-migration"></a>

### 4.2 两个业务库分别迁移，开通子进程只初始化本单的新租户

| 组件 | 本地开发、测试的唯一数据库 | 部署到 AWS 后的业务数据库 |
|---|---|---|
| SaaS 平台 | 现有 Neon 测试库。用合成订单验证审批、领取和回读，记为联网集成测试。 | 共享私有 RDS 实例内的 `techlong_control`。 |
| 租户服务端 | 用户已有的本地数据库。沿用现有租户连接配置，只操作本次测试的隔离样本。 | 同一实例内归属该租户的 `tenant_<稳定标识>_db`，使用独立登录和固定版本凭据。 |

运行数据库用例前，核对组件、运行环境和配置指向的目标。目标缺失、与表中不符或连接失败时，停止依赖该库的用例，记录已知原因，禁止自动换库。确认租户本地数据库服务未启动时，通知用户启动，并等待同一数据库可连接后恢复原检查点。单次连接失败不足以判定服务已停。执行者不得自行启停本地数据库服务、建替代库或清空用户库。无需数据库的检查可继续，并单独记证。

| 对象 | 从哪里迁到哪里、谁使用 | 怎样确认迁移正确 |
|---|---|---|
| 租户业务库 | AWS 部署将获批的租户数据从 Aurora PostgreSQL 迁到 Amazon RDS for PostgreSQL。租户 API 用应用角色读写自己的业务库，开通子进程用受限数据库管理角色初始化新租户，Inspector 用受限权限复核。 | 核对租户归属、角色、业务记录、序列、扩展和迁移版本。用已迁样本验证原数据可读，基线恢复、迁移和角色启用仅在已确认可用于该用例的隔离空目标验证。本地没有合适目标时记为待验证，不清空用户库或另建库。 |
| SaaS 控制库 | AWS 部署将获批的控制数据从 Neon 迁入私有 RDS。Web 负责审批和进程调度，开通子进程按用途访问平台数据。保留订单、实例、任务、执行编号和首版绑定。 | 对账支付事件、订单、租户与实例映射、审批、启动意图、租约、日志和激活结果。验证 Stripe 事件重送只记一次，并发批准只产生一次启动，批量事务失败全部回滚，提交后新连接能读回结果。 |

**版本与工具。** 正式上线目标为 PostgreSQL **16.14**。已有 Aurora Express **17.9** 记录仅对应 Sandbox。T4.1 记录两个既有测试库的实际版本和样本范围。若获批的 AWS 切换涉及 17.9 数据进入 16.14，在 T4.2 用兼容源版本的工具和获批的 16.14 隔离目标验证架构、转换和恢复，再决定能否切库。2026-12-01 用户跳过本次 T4.2 合成引导及分库角色测试。实际获批迁移若涉及更高主版本，数据和架构的兼容性纳入 T4.3 首库前置核对。向较早主版本恢复没有兼容保证。目标版本差异写入待验项，不据此另建本地数据库。[项目版本约束](aws-auto-deployment-execution-runbook.md#production-postgresql-version) · [PostgreSQL 导出兼容性](https://www.postgresql.org/docs/17/app-pgdump.html)

**演练与切换。** T4.1 分别在表中的两个既有测试环境，用隔离的合成数据演练导出、恢复、核对和失败回退。T4.2 按批准清单单列迁移源、共享 RDS 标识、目标逻辑库名及角色、版本、编码、排序规则、扩展及获准数据范围。测试库和测试数据不自动列入 AWS 迁移源。核对目标区域可用版本、角色、所有权、恢复耗时及各应用连接。逐库验证获批的读取与导入路径，需跨网络中转时核对私有文件完整性，记录临时权限、时限和撤回条件。T4.3 仅切换 AWS 部署范围内的业务绑定，每次切一个库，先验证过渡状态下各应用的连接目标。本地 SaaS 与租户服务端继续使用上表各自的测试配置。[RDS 数据导入](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Procedural.Importing.html)

逐库列出本次切换的源、目标、受影响应用、核对项和回退点。暂停新开通，确认在途任务已到可停位置，停止该库的业务写入并排空旧写连接。最终同步及对账通过后，将获批业务的写入切至唯一目标。租户库按批准的租户范围通过 API 回读原业务记录和版本。控制库回读订单、审批、租约和执行记录，并核对停写期间实际收到的支付事件是否按原事件 ID 去重。窗口内没有支付事件时记零，并引用 T4.1 在 Neon 测试库取得的合成事件重送回执。保留源库及可恢复备份至约定回退点。目标已接收新业务写入时，先停写并对账，按获批回退范围处理差量。对账不符或写入结果不明时保留现场，暂停下一库的切换。

共享实例由平台基础设施栈持有一次。VPC 安全组限制谁能连实例的 5432；库名、角色、CONNECT 和库内授权隔离控制库与租户库。按单核对数据库归属和空库，跨库、错租户、已有非空数据时拒绝初始化。备份与时间点恢复以实例为单位，单库回退须保护另一个库现有写入。[分库权限与恢复](saas-first-open-shared-alb-rds-change.md#databases)

## 5. 权限和基础设施边界

- Web ECS 服务是父子进程的共同宿主。每笔开通消耗宿主 CPU 和内存，评估并发开通、恢复基线与 Web 请求并行时的容量。平台 Web 和每个租户 API 分别由各自的 Fargate 服务承载。
- 区分拉镜像及注入固定 Secret 的 ECS 执行角色、容器内程序共享的任务角色、按用途分配的数据库角色。进程边界无法隔离 ECS 任务角色。云上安装前须确认 Web 实际可取得的权限及对子进程的约束。Web 仅获本职所需权限。若新模型会使 Web 能直接建库、改租户栈或取得租户私密材料，将差异登记待决定，云端安装停在该处。[Web 子进程变更方案](saas-first-open-web-child-process-change.md)
- 批准接口只受理实例，子入口只受理执行编号。命令、模块、镜像和环境由部署固定。旧专用 Launcher 调用、开通 `RunTask` 与为该次启动设置的 `iam:PassRole` 退出候选。租户服务部署及实际 Inspector 查询各按原用途核准。
- 平台基础设施栈管理共享入口和 RDS，Cell 引用共享输出，租户栈管理自己的服务、目标组与路由规则。T4 取环境证据，T5 才核验正式子进程对本单资源的访问。日常版本发布（D2）和买卖双方业务功能沿用既有范围。[访问清单](#private-network) · [栈归属与撤回](saas-first-open-shared-alb-rds-change.md#acceptance)

### 5.1 安装前逐项对照：谁调用谁、能做什么

| 编号／对象 | 允许的用途 | 明确禁止／核验依据 |
|---|---|---|
| I1 Web ECS 服务、平台及租户镜像 | 复用 Web 任务定义和固定平台镜像，内含正式子入口及固定依赖。租户 API 使用单独的后端摘要。 | 核对默认 Web 启动、同容器子进程、资源容量和 Web 可用。平台及租户 ECS 的候选定义均关闭容器日志转发。 |
| I2 Web 本地启动入口 | 批准事务提交后，仅一个 Web 副本按执行编号启动固定模块。 | 核对子进程身份绑定、单次领取及启动失败／未知回执。旧 Lambda ZIP、专用任务定义及每单 ECS 启动回包属于历史。 |
| I3 执行角色、任务角色及分库登录 | 平台和租户的执行、应用角色分别绑定。Web 与其子进程共享 Web 任务角色，数据库登录按 Web、支付、开通、租户应用、只读核验和迁移用途授权。 | 同一 RDS 实例、不同库和角色；核对跨库拒绝、固定版本 Secret。采用 IAM 数据库认证时绑定该实例的 DbiResourceId 与数据库用户名。 |
| I4 公网入口、出站与私有数据 | 一个 VPC。Web 和租户任务公网出站，共用公网 ALB HTTPS 443。管理通过同一 VPC 的租户任务私网 TLS 9443。RDS 5432 保持私有。 | 核对实际路由、安全组来源、443 管理路径拒绝、ECS/ENI 归属、私网服务器身份、业务目标组及 GitHub 应用与网络两层结果。见第 5.2 节。 |
| I5 费用与退出 | 一平台一租户、平均合计 1 LCU、两套独立 ECS 服务与一个共享 RDS 实例，基础小计 USD 94.80/月。原 8443 方案 USD 98.82/月保留作历史。 | 清单注明共享资源归属、旧监听器消费方和撤回边界，另列未计费用及实际试装预算。 [费用明细](saas-first-open-shared-alb-rds-change.md#cost) |

**安装审批材料**列明复用的资源、每个栈的模板差异、每项权限的调用方与目标，以及失败后如何核对已生效的变更。若验证需要恢复当前停用的资源，将资源、费用和启停时段列入本次审批。

<a id="private-network"></a>

### 5.2 从实际工作负载核验公网入口与私有数据

平台与 Cell 使用同一 VPC，一台公网 ALB 跨两个可用区。Web 和租户 API 的任务使用公网子网和公网 IPv4 出站，两个服务的业务端口只接受该 ALB 安全组。一个私有 RDS 实例位于数据库子网组内，关闭公开访问。T4 仅用已有、适用且获批的环境来源分别记录配置与实连；T5 按获批订单记录正式调用。本批 T4.2 允许一次使用同 VPC 的专用 CloudShell 环境作为例外，只用于获批 RDS 私网验证，准确执行仍按回执约束。T4.4 的已有运行位置要求保持。 [一次性例外与执行条件](#t42-shared-trial-rds-exit-expiry-confirmed) · [完整连接与拒绝清单](saas-first-open-shared-alb-rds-change.md#traffic)

| 调用方 → 目标 | 现行路径与验收 |
|---|---|
| 平台用户、管理员及 Stripe 回调 → Web | 平台域名的公网 HTTPS 443 路由至 Web 目标组。Stripe 验签并去重。 |
| 买家及 Inspector → 租户 API | 同一公网 ALB 的 443 按租户 Host 路由。Inspector 经该入口读取 `/health` 和 `/ready`。租户域名下的 `/api/saas` 及子路径优先返回 404。 |
| Management／Inspector → 租户管理接口 | Web 子进程绑定已审租户栈和 ECS 服务，核对任务定义、运行任务及 ENI 后，通过私网 IPv4 的 TLS 9443 访问对应 API 容器。临时地址逐次核对。后端校验 JWT 签名、实例和执行授权。 |
| Web／开通子进程、租户 API → 数据库 | 走同一 RDS 私有端点 5432，验 TLS、实例、数据库与角色。租户登录不可连接控制库，管理角色只初始化本单获准的空库。 |
| ECS、Web／子进程 → AWS 服务及 Stripe | 执行角色拉私有 ECR 固定摘要并取固定版本 Secret；公网 HTTPS 访问批准的 AWS 服务端点（含 Route 53 API），区域 S3／DynamoDB 走网关端点。仅 Web 支付功能访问 Stripe API。 |

父子进程共用宿主网络，应用按准确目的地拒绝 GitHub 及未批准域。带公网路由的安全组不能按域名拦截；真实宿主网络层拒绝独立取证，缺证即在 T4.4 待验。需要额外网络过滤或改变验收要求时另审。默认候选关闭两端 CloudWatch 容器转发，开通日志写控制库。

### 5.3 旧资源怎样保留或退役

新版排除开通专用 NAT／EIP／防火墙、原付费接口端点、Stripe 私网接入、内部 ALB 和平台至 Cell 对等连接。公网任务子网保留到 Internet Gateway 的默认路由；数据库维持私有。旧 T4 公网出口候选 `f79dd080` 仍归历史。候选数量为零只描述本次差异；现网对象按原栈、其他使用者和回退依赖核实。T4.4 只退役获批的旧专用对象。共享 ALB、RDS、密钥及其必要网络随各自使用者保留。[撤回边界](saas-first-open-shared-alb-rds-change.md#acceptance) · [原全私网条款](#private-network-history)

## 6. 实施顺序与完成标准

<a id="t4-sequence"></a>

下表保留原实施顺序和各阶段验收口径。T1–T3 已按原执行模型完成，T4.1 双库适配及本地合成迁移演练已完成。T4.2 已收尾，试装已撤回，双库现场测试按用户决定跳过。T4.3 的 Sandbox SaaS 控制库测试数据导入已完成，正式切换暂停。独立 TLS 和多环境开通改造按第 6.1 节单独登记。真实读取、安装、切库、公私网验证和退役的授权，以覆盖对应对象和动作的当轮批准为准。

| 阶段 | 唯一交付 | 怎样算通过 |
|---|---|---|
| T1 同一镜像双入口（已完成） | Web 默认入口与一个开通入口共用同一镜像摘要。 | 断网启动两个入口，模拟三个步骤按序各执行一次。缺批准或依赖时停止，Management 失败停止后续步骤，自检失败保持待开通。 |
| T2 实例审批与日志（已完成） | 按实例提供审批、状态和只读过程日志。 | 两人并发批准 A 只产生一条启动意图，B 继续待开通。失败日志定位到步骤，查看日志无副作用，越权请求被拒绝。 |
| T3 模拟 ECS 串联一单（已完成） | 把 T1 和 T2 接成从批准到激活、回读的一条离线流程。 | 一个执行编号只启动并领取一次。重复调度、回包丢失、迁移失败、自检不符及提交后回读失败，均显示已查实的状态。 |
| T4.1 双库适配与迁移演练 | 用合成数据验证第 4.2 节的两套迁移及按环境选择连接的行为。 | 本地 SaaS 在现有 Neon 测试库验证 Web、调度、领取与独立连接回读。租户服务端在用户已有的本地数据库验证可用的隔离样本、目标归属和基线。逐库记录实际测试环境、版本、恢复、对账和回退结果。复验改动涉及的 T1–T3 行为。 |
| T4.2 安装目标环境并验证切库前置条件（历史已收尾） | 共享 RDS 和必要环境的安装候选及现场回执。 | 试装已撤回，双库现场测试按用户决定跳过。原候选验证、试装与撤回证据保留作历史回执。 |
| T4.3 逐库切换与对账（Sandbox SaaS 测试数据导入已完成，正式切换暂停） | 按获批窗口为两套库分别交付唯一写入目标及切换回执。 | 按第 4.2 节最终同步和核对，再切换该库的应用。分别记录租户业务回读、控制库订单和开通记录回读。第一库及“一新一旧”的过渡状态通过后才切下一库。 |
| T4.4 切库后网络环境验收 | 在最终 Web 和租户网络及角色下复核公网入口、出站与私有数据库。 | 按第 5.2 节从已有获批位置区分配置、程序拒绝及实际网络结果，核对 GitHub 网络层阻断。第 5.3 节获批退役项做完并复验。客户任务领取数为零。 |
| T5 单实例真实技术验收 | T4 通过后，另批一条已付款且仍可领取的 Sandbox 订单完成正式首开。 | 停用该单的旧来源。管理员批准一次，同一 Web 容器内一个子进程依次执行 Worker → Management → Inspector，一次领取。核对实际租户资源、配置、就绪和激活回读，记录子进程退出及 Web 可用。 |

**GitHub 独立性验收。** T4.4 从最终获批的 Web 宿主网络分别取证开通路径程序拒绝和实际网络层阻断，后一项缺证就保持待验。T5 使用已按摘要发布到 ECR 的镜像，由同一容器的子进程按获批身份完成激活及提交后读回，核对本单 GitHub 客户开通派发次数为零。指定摘要缺失时报告缺少发布版本并停止。

<a id="first-open-current"></a>

### 6.1 跟踪表：每次推进更新哪一行

<a id="platform-admin-database-acl-review-fix-4"></a>
#### 后台管理数据库权限字段存在性验收

- **审核范围。** 用户确认第三轮 UPSERT 权限、C07 授权基线、权益唯一性和 B15 回读修正均已独立复核并核销。最后一项 P2 限八张受保护表的离线替身字段校验。T4.3 继续暂停。
- **修复前实测。** 四条错误 SQL 各写入 1 行并提交 1 次，把 `updated_at` 从 1 改成 88。组合反例和独立 RETURNING 还返回了伪造的 `missing_column: null`。 [修复前 TAP](../outputs/platform-admin-database-acl-review-fix-4/before-fix.tap)
- **修复。** 从 `db/postgres-schema.ts` 的实际列名绑定 INSERT、SET、WHERE、冲突目标、EXCLUDED 和 RETURNING。列存在性在权限检查、条件求值、匹配及写入之前确认。四条反例现均返回 `42703`，原行保持，提交 0、回滚 1。真实可空字段含未在行对象中显式存储的字段继续返回 NULL。 [定向 TAP](../outputs/platform-admin-database-acl-review-fix-4/check-protected-dml.tap) · [PostgreSQL 16 SQLSTATE](https://www.postgresql.org/docs/16/errcodes-appendix.html)
- **完整离线复验通过。** 2027-01-02 00:32:37–01:02:09 UTC 同一批次。原 369 项按测试组、名称及次数全数匹配，新增 32 项，合计 401 次通过，400 个去重名称。失败、跳过及取消均为零。A01–A20、B01–B20、C01–C15、D01–D20 同批通过。TypeScript 通过，ESLint 零错误、12 条原有警告。2719 个源码、配置和测试摘要以及真实材料目录元数据前后一致。 [验收回执](../outputs/platform-admin-database-acl-review-fix-4/acceptance.json) · [逐名对照](../outputs/platform-admin-database-acl-review-fix-4/name-coverage.json)
- **字段与业务对照。** 八张表共 111 个字段与正式 PostgreSQL SQL 定义一致，七张有可空列的表验证合法 NULL。四条反例修复后无写入提交，D20 验证事务中先前写入一并回滚。C07 核对 310 项实际授权及八组变异，C08 十三组变异通过。加拿大与爱尔兰每套联测各三笔开通、三次原子激活与独立回读，支付链各三次续费与延期。B15 共 18 次正常回读及 120 项故障拒绝。加拿大历史订阅付款入账一次，重复回调未新增入账或开通。 [字段专项](../outputs/platform-admin-database-acl-review-fix-4/field-existence-coverage.json) · [完整证据](../outputs/platform-admin-database-acl-review-fix-4/verification.md)
- **第四轮最终独立审核通过。** 用户确认侧线程独立执行 `node --experimental-transform-types --test tests/platform-admin-acl-second-review.test.mjs`，81 项通过，失败、跳过、取消均为零。另确认四条反例均为 `42703`，非法提交 0、回滚 4，时间戳保持 1，八张表额外 24 次错误字段检查被拒绝。正式字段定义、310 项授权与 C07/C08、A01–D20 及双环境业务证据通过核对。81 项及额外反例作为独立审核结果单列，主线程计数为 401。当前工作区 2719 项摘要逐项复核一致。 [独立审核登记与核销表](../outputs/platform-admin-database-acl-review-fix-4/verification.md#第四轮最终独立审核登记)
- **开发及离线验收结案。** SaaS 平台后台管理数据库权限修正及数据库替身字段存在性保护已完成，全部离线验收及独立审核通过。 本轮实际 AWS、Stripe、数据库、GitHub、镜像和部署操作均为零。实际迁移账本、临时资源状态及协调锁须在获批后回读。合成验收会话及内部验收套餐继续单列。
- **现场前置准备。** 本地材料目录清册确认存在 `target.json`、`deploy-control.json`、控制准备/就绪回执、原初始化计划和 journals、发布回执、`history/` 及 `evidence/`。只根据文件名核对材料存在性。实际绑定、账本和锁的现状仍待获批回读。现场手册集中列出命令、按实际版本处理、临时资源核销、Web 另行发布及批准预算。
- **唯一继续点。** 已有 AWS SaaS 控制库无损增量升级至 0031，等待真实环境操作批准。 从匹配的 `deploy-control.json` 启动新的 `foundation:init` 元数据预览。兼容迁移与 T4.3 正式切换互相独立。 [命令、状态和授权范围](saas-platform-aws-deploy-and-delete.md#existing-control-upgrade-0031)

<a id="platform-admin-database-acl-review-fix-3"></a>
#### 后台管理数据库权限第三轮独立审核

- **审核范围。** UPSERT 的空值条件遗漏后续读取字段、C07 缺少 0026 的授权、权益替身及 B15 未检查完整记录集合。本轮先复现，再修正替身和回归，保留第二轮及以前的历史回执和迁移。T4.3 继续暂停。
- **修复前。** 撤销 `status` 的 SELECT，单独状态条件返回 `42501`，两个带 `OR` 的空值条件分别错误地影响 1 行和 0 行。撤销两个索引推断列之一后仍写入 1 行。C07 原基线缺少 0026 的付款快照 INSERT。重复权益写入 1 行后，同一范围有 2 行，原 B15 仍通过。 [DML 和 B15 原始 TAP](../outputs/platform-admin-database-acl-review-fix-3/before-fix.tap) · [原权限基线 TAP](../outputs/platform-admin-database-acl-review-fix-3/before-c07-isolated.tap)
- **实现。** 复合条件按括号和 AND／OR 优先级解析，表达式、索引推断列和 RETURNING 的读取权限在行匹配前确认。C07 从 `INSTALL_SQL` 和 0025–0031 的正式顺序复算，对照 `foundation:init` 成功初始化的目录及同一就绪回执。权益替身按整句最终状态检查主键及两个唯一索引，B15 用独立连接分别确认工作区与产品范围、非空实例的匹配数量。 [PostgreSQL 16 INSERT 权限](https://www.postgresql.org/docs/16/sql-insert.html)
- **验收通过。** 2027-01-01 20:47:32–21:17:34 UTC 一次完整运行，原 349 项按名称和出现次数全数通过，新增 20 项。合计 369 项通过，368 个去重名称，失败、跳过、取消均为零。A01–A20、B01–B20、C01–C15 复验通过。TypeScript 通过，ESLint 为零错误、12 条原有警告。2719 份源码、配置和测试摘要、两份历史迁移及真实材料目录元数据前后一致。 [完整回执](../outputs/platform-admin-database-acl-review-fix-3/acceptance.json) · [逐名对照](../outputs/platform-admin-database-acl-review-fix-3/name-coverage.json)
- **权限、唯一性和双环境。** 复合条件缺权限时返回 `42501`，未提交非法写入。C07 正向目录共 310 项授权，缺项和多余项均为零，八种权限及 C08 十三种触发器变异均被拒绝。权益三项唯一键冲突返回 `23505`。加拿大与爱尔兰每套联测各完成三笔开通、三次激活与独立回读和三次续费。两组联合及独立链路中，B15 合计 18 次正常回读及 120 项故障拒绝。加拿大历史订阅入账一次，重复回调无新增开通。 [证据及复验对照](../outputs/platform-admin-database-acl-review-fix-3/verification.md)
- **唯一下一步。** 侧线程独立复核本轮源码及证据。真实 AWS、Stripe、数据库、GitHub、镜像和部署操作均为零。先前单列的合成验收会话、协调锁和内部验收套餐继续单独登记。

<a id="platform-admin-database-acl-review-fix-2"></a>
#### 后台管理数据库权限第二轮独立审核

- **检查点。** 三张支付表的模拟写入覆盖了原始状态值，UPSERT 遗漏冲突更新权限，B15 使用付款快照，A17、A18、C07、C08 的反例需要补齐。原 295 项验收单独保留。本轮采用最终工作区完整离线重跑。T4.3 继续暂停。
- **修复前证据。** 三张支付表的非法 INSERT 各写入 1 行，原状态分别被改成 `pending`、`creating`、`draft`。撤去权益目标列的 UPDATE 权限后，原替身仍将订阅关联清空。 [修复前 TAP](../outputs/platform-admin-database-acl-review-fix-2/before-fix.tap)
- **实现。** 八张受保护表在模拟写入入口提取实际列、OLD 和 NEW，语句权限与触发器先于写入执行。UPSERT 在匹配冲突前核对完整语句权限。独立连接从提交后的原付款及激活共享状态读取权益。保留原 0030、0031 及正式发布门禁。 [实现与证据索引](../outputs/platform-admin-database-acl-review-fix-2/verification.md)
- **最终离线复验。** 同一最终工作区统一重跑原 295 项并按名称与出现次数核对，新增 54 项。总计 349 次通过，348 个去重测试名称，失败、跳过及取消为零。A01–A20、B01–B20、C01–C15 复验通过。TypeScript 通过，ESLint 零错误、12 条警告。2649 份源码及测试摘要前后一致，真实部署材料目录元数据一致。 [命令与回执](../outputs/platform-admin-database-acl-review-fix-2/acceptance.json) · [原测试及新增名称对照](../outputs/platform-admin-database-acl-review-fix-2/name-coverage.json)
- **写入与回读。** 三张支付表原非法直接写入及缺权 UPSERT 返回 `42501`，非法提交为零。A17 分别验证应用及数据库拒绝，A18 使用普通用户会话验证后台越权。C07 真实权限定义由 310 项变为 309 项时拒绝原回执，8 项授权和 13 项触发器变异在正式入口全部阻断。加拿大、爱尔兰各完成三笔开通、三次激活及权益独立回读和三次续费，续费期间新增开通及 Web 发布均为零。联合及独立场景合计 18 次 B15 成功回读、66 项故障注入被拒。 [表级与行级保护](../outputs/platform-admin-database-acl-review-fix-2/guard-coverage.json) · [UPSERT](../outputs/platform-admin-database-acl-review-fix-2/upsert-permission-coverage.json) · [B15](../outputs/platform-admin-database-acl-review-fix-2/entitlement-readback.json) · [C07/C08 TAP](../outputs/platform-admin-database-acl-review-fix-2/final-contract-drift.tap)
- **唯一下一步。** 侧线程独立复核本轮代码和证据。真实 AWS、Stripe、数据库、GitHub、镜像发布及部署操作均为零。合成验收会话、可能遗留的协调锁与客户可见的内部验收套餐仍单独登记。T4.3 继续暂停。

<a id="platform-admin-database-acl-review-fix"></a>
#### 后台管理数据库权限独立审核修正

- **独立审核。** 0030 对管理员凭据更新使用了普通注册条件，现有替身未模拟该更新触发器。权益缺少当前订阅归属检查，Web 发布也未绑定后台权限契约。此前 288 项结果作为历史保留。T4.3 继续暂停。
- **修复前复现。** 原 0030 管理员正确和错误密码均返回 HTTP 500，SQLSTATE `42501`，会话及错误计数均为零。旧替身略过凭据更新保护时返回 200 和 401。原 0030 允许提交一条跨工作区的订阅关联。在本地重放旧发布核对逻辑后，仅含 0029 的历史回执可以生成 Web 计划。 [登录](../outputs/platform-admin-database-acl-review-fix/before-login.tap) · [权益](../outputs/platform-admin-database-acl-review-fix/before-entitlement.tap) · [发布](../outputs/platform-admin-database-acl-review-fix/before-web-replay.tap)
- **兼容迁移。** 保留 0030 字节和校验和，追加 0031，以兼容本地授权范围之外无法核实是否已应用 0030 的环境。允许 Web 更新失败计数、锁定时间和更新时间，注册及邀请仍校验普通用户身份。新增全角色权益触发器，校验当前订阅、关联实例及历史订阅各自的工作区和产品，保持合法的历史实例与续费关系。已有不一致权益阻断并保留原数据。 [0031](../db/postgres-migrations/0031_platform_web_administration_review.sql)
- **发布核对。** 控制库独立回读核对有效表和列级权限、触发器、函数及账本。新版 Web 配置与发布 CLI 核对当前权限摘要、环境和固定角色绑定。历史资源清册、原发布验收恢复与删除预览继续读取历史证据。 [部署操作](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)
- **离线结果。** A01–A20、B01–B20、C01–C15 逐项通过。管理员正常登录、错误计数、锁定和到期恢复通过。跨工作区或产品、冲突更新及错误回执的越权写入均为零。从 0029 升级追加 0030、0031，原 0030 库仅追加 0031，同版重复执行的数据库迁移写入为零。加拿大和爱尔兰各完成三户开通及三次续费延期。续费新增实例、开通子进程和 Web 发布均为零。加拿大原订阅入账 1 次，重复回调未重复入账。 [逐项记录](../outputs/platform-admin-database-acl-review-fix/verification.md) · [双环境 TAP](../outputs/platform-admin-database-acl-review-fix/recheck-joint.tap)
- **证据完整性。** 原 288 项逐名通过，合计 295 次通过，294 个去重测试名称。失败、跳过和取消均为零，TypeScript 通过，ESLint 零错误、12 条警告。旧索引测试的合成账本改为按版本截取，受影响的 13 个组重跑，其他组的实现和测试摘要一致。两次验收内各有 2605 份文件摘要前后一致，实际部署材料目录元数据一致。测试使用真实本机进程、HTTP、密码散列和 TLS，云、支付、数据库及外部连接使用替身。 [汇总和命令](../outputs/platform-admin-database-acl-review-fix/acceptance.json) · [测试名称对照](../outputs/platform-admin-database-acl-review-fix/name-coverage.json) · [最终源码摘要](../outputs/platform-admin-database-acl-review-fix/recheck-after.sha256)
- **唯一下一步。** 独立复核本轮四项修正及证据。真实 AWS、Stripe、数据库、ECR 发布和部署操作均为零。合成验收会话及可能遗留的协调锁、客户套餐列表中的内部验收套餐继续单独登记。真实迁移和发布待独立复核后另行批准，T4.3 继续暂停。 [现场操作顺序](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)

<a id="platform-admin-database-acl"></a>
#### 后台管理数据库权限完整性修复与离线验收

- **现场结果。** 用户确认 Stripe Web 已部署且 ECS 新任务健康。管理员启用套餐失败。RDS 16.14 对 Web 运行角色的 `plans.status` 和 `plans.updated_at` 更新权限只读结果均为 false。现有 0029 历史迁移和签名摘要保护为本次修复基线。
- **实现。** 0030 为后台和客户现有入口补齐列级授权，订单改为 25 列读取，保留 0029 付款签名摘要保护。权限和保护触发器在写入事务、提交后独立连接分别核对。工作区、邀请和手工实例相关保护随迁移安装。数据库权限错误保留 SQLSTATE `42501`，只记录脱敏错误码，账单提示区分产品、套餐、模板和支付配置。 [逐项权限审核](../outputs/platform-admin-database-acl/audit.md) · [0030](../db/postgres-migrations/0030_platform_web_administration.sql)
- **正式入口回归。** 修复前套餐启用返回 `INTERNAL_ERROR`，SQLSTATE `42501`。0030 后正式 API 启用、停用、再次启用均成功。套餐、客户、模板、订阅、付款、注册与邀请、新实例和状态查询通过。旧 0029 库的 0030 注入失败提交 0 次，恢复后提交 1 次，确认回包丢失后独立回读，重跑新增权限写入为 0。原用户、订单、付款、角色和历史账本保持。 [修复前 TAP](../outputs/platform-admin-database-acl/before.tap) · [正式入口 TAP](../outputs/platform-admin-database-acl/verified-control.tap)
- **最终离线结果。** 288 项通过，失败、跳过和取消均为零。保留初批的测试加载器错误与本机租户进程超时，补齐真实错误模块绑定后支付回归 113 项通过，隔离重跑零订单双环境用例通过。加拿大和爱尔兰每环境开通三户，联合场景各续费三次，续费新增开通及平台发布均为零。模拟 AWS、Stripe、数据库，使用真实本机进程、HTTP 和 TLS。真实材料元数据未变，历史迁移未改，真实 AWS、Stripe、数据库及部署操作均为零。 [验收回执](../outputs/platform-admin-database-acl/acceptance.json) · [双环境 TAP](../outputs/platform-admin-database-acl/verified-joint.tap)
- **唯一下一步。** 独立审核后再另行批准真实 `foundation:init` 预览和执行。套餐启停可在数据库升级后使用现有 Web，完整界面和错误诊断需发布新版 Web。T4.3 保持暂停。 [部署顺序](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)

<a id="platform-stripe-0029-web-acl"></a>
#### 第二阶段 · 0029 权限验收回滚修复

- **现场回查。** 用户确认 Sandbox `techlong_control` 两份 Stripe Secret 已准备。首任务返回 `CONTROL_STRIPE_SIGNED_EVENT_ACL`，只读恢复返回 `CONTROL_INIT_RECOVERY_READ_ONLY`，写入为零。两次临时任务均清理，数据库及 Web 发布未就绪。实库迁移账本、付款函数及签名摘要新列均未落库。旧 Web 角色的整表 `SELECT` 由 `techlongadmin` 直接授予，且无转授权。 [本地正式入口复现](../outputs/platform-stripe-0029-web-acl/before.tap)
- **实现。** 全新初始化仅授予 Web 付款表 17 项列级 `SELECT`。已有库在同一事务内核对表所有者、角色归属及授权来源，锁住付款表并转换这项已确认的旧授权，然后执行缺失迁移与独立验收。保留既有列级写入、Webhook 摘要权限、函数执行检查和历史迁移。已清理且符合本次回滚证据的旧计划归档后生成新的预览。 [部署操作](saas-platform-aws-deploy-and-delete.md)
- **离线回归。** 正式 `foundation:init` 从旧权限升级后提交 1 次，0029 入账，独立回读就绪。注入权限验收失败后回滚 1 次、提交 0 次，数据库状态恢复到事务前。6 项授权漂移在首次 SQL 写入前拒绝。同一成功批准重跑的新增 SQL 写入和临时任务均为零。账单、订单页和 Stripe 回调验证通过。 [初始化 TAP](../outputs/platform-stripe-0029-web-acl/verified-control-init.tap) · [Stripe TAP](../outputs/platform-stripe-0029-web-acl/verified-stripe-independent.tap)
- **最终验收与继续点。** 121 项通过，失败、跳过和取消均为零。ESLint 零错误、11 条既有警告。2642 份源码和测试文件摘要前后一致，真实部署目录元数据一致，历史迁移无改动。真实 AWS、Stripe、RDS 和发布操作均为零。下一步待授权后生成新的 `foundation:init` 预览，并按新摘要单独批准执行。控制库通过独立回读后才生成 Web 发布预览。T4.3 保持暂停。 [验收索引](../outputs/platform-stripe-0029-web-acl/verification.md) · [实际命令和结果](../outputs/platform-stripe-0029-web-acl/verified-runs.json)

<a id="platform-stripe-phase2-update-web-guard"></a>
#### 第二阶段 · 全部离线验收及独立审核通过

- 独立审核发现，平台模板同时缺少 `TaskDefinition` 和 `Service` 时，准备工具跳过 ECS 核对。移除 Stripe、从 test 切换 live，以及批准预览后出现遗留 Web，都可能覆盖原 Web 执行角色的固定版本权限。本轮从正式入口复现，复用 install 的检查路径，并修正前次 live-to-test 场景的初始模拟状态。
- 修复前四次执行均未读取 ECS，并返回 `FOUNDATION_PREPARE_READY`。两条移除路径各改写一次 IAM，两条切换 live 路径各创建两份模拟 Secret 并改写一次 IAM，原有固定版本权限由两份降至零。正式实现已复用按名检查，并补查该 Web 任务定义系列中尚未退出的任务。 [修复前 TAP](../outputs/platform-stripe-phase2-update-web-guard/before.tap)
- **修复后正式入口结果。** 已有遗留服务的两条路径各读 ECS 1 次，即以 `UPDATE_WEB_SERVICE_OCCUPIED` 拒绝预览。预览后出现遗留服务的两条路径均在 6 次 ECS 读取后取得预览，apply 各读 1 次后阻断。四条路径的 IAM、Secret、CloudFormation、ECS 及其他资源写入均为零，原两份固定权限、服务、任务及回执原样保留。 [修复后 TAP](../outputs/platform-stripe-phase2-update-web-guard/complete-reverse.tap) · [修复前后逐项对照](../outputs/platform-stripe-phase2-update-web-guard/verification.md)
- **保护范围及写入时序。** 只查询受信任集群内同名服务及 Web 任务定义系列。排空、零副本、启动中与退出中的 Web 都会阻断。清册存在后续页或归属不明时停止。明确无相关活动 Web 的环境可正常预览和幂等执行。首次写入前出现 Web 时模拟写入为零。第一份新 Secret 已经获批创建后才出现遗留 Web 时，第二份 Secret 和 IAM 写入均为零，第一份写入回执及原两份固定权限都保留。live-to-test 回归明确断言实际 live 任务、公钥和两份 live Secret 与 test 目标不同。 [边界与模式证据](../outputs/platform-stripe-phase2-update-web-guard/cases.json)
- **最终验收。** 18 条命令重跑原 249 项，按测试名称及出现次数全数匹配。新增 2 个独立测试、31 个参数化场景。251 项通过，失败、跳过及取消均为零。A01–A20、S01–S32 共 52 个业务场景通过。E01–E15、M01–M12、H01–H15 和 FIX01–FIX04 已复验。真实 HTTP 200／503、五项 A12 回退和原 21 组错误 SQL 回滚继续通过。TypeScript 通过，ESLint 零错误、38 条既有警告。 [命令、时间、测试名及原始 TAP](../outputs/platform-stripe-phase2-update-web-guard/complete-runs.json)
- **双环境结果。** 加拿大和爱尔兰各完成三次开通与独立回读、三次续费延期。续费新增开通、数据库和 Web 发布均为零。六组 A14 均由两个真实 Web PID 竞争同一订单，执行、启动意图、启动、领取、数据库、运行 Secret、工作负载、激活及独立回读各为 1。加拿大升级后原订阅入账一次，重复回调未再次入账，新增开通为零。 [PID、模拟任务身份与计数](../outputs/platform-stripe-phase2-update-web-guard/cases.json) · [联合 TAP](../outputs/platform-stripe-phase2-update-web-guard/complete-joint.tap)
- **离线验收范围。** 2675 份源码、测试与配置的摘要前后一致，真实部署材料仅核对文件元数据并确认一致。真实本机 Node.js、HTTP、TLS 和签名验证参与测试，AWS、Stripe、数据库及外部路由使用替身。初次运行受到 Windows 沙箱的硬链接限制，原失败记录保留，最终使用同一历史归档实现和测试重跑通过。真实 AWS、Stripe、数据库、部署和固定月费变化均为零。 [验收前摘要](../outputs/platform-stripe-phase2-update-web-guard/sources-complete-before.sha256) · [验收后摘要](../outputs/platform-stripe-phase2-update-web-guard/sources-complete-after.sha256) · [硬链接诊断](../outputs/platform-stripe-phase2-update-web-guard/diagnose-phase2.tap)
- **独立审核结论。** 用户确认 Stripe 第二阶段全部离线验收及独立审核通过，阶段收尾。真实部署另行授权，T4.3 正式数据库切换继续暂停。 [本轮验收索引](../outputs/platform-stripe-phase2-update-web-guard/verification.md)

<a id="platform-stripe-phase2-side-review"></a>
#### 第二阶段 · 侧线程四项审核修正完成，联合离线验收通过，等待独立复核

- **FIX01 旧安装材料写入门禁。** 修复前旧批准遇到后来出现的平台栈未被拒绝。现在 `foundation:prepare` 在预览和写入前核对平台栈、Cell 栈及 Web，发现旧 install、孤立服务或任务、身份或实际绑定不一致时停止。11 个定向反例各读取两座栈，IAM、Secret、CloudFormation、ECS 写入均为零。原权限、回执和历史指针保持，原批准的正常部署续跑仍通过。 [修复前 TAP](../outputs/platform-stripe-phase2-side-review-fixes/fix01-before.tap) · [修复后 TAP](../outputs/platform-stripe-phase2-side-review-fixes/verified-reverse.tap)
- **FIX02 Web 正式就绪。** 原健康路由对错配公钥返回 200。新版保留 `/api/health` 和共享目标组路径，正常、关闭 Stripe 和排空返回 200，错误配置、数据库身份、权限、超时或查询故障返回 503。ECS 检查及最终网站验收要求新版就绪标记。A12 由真实本机 HTTP 503 驱动模拟滚动和回退，原 Secret 固定版本、历史成功指针保持，整套删除调用为零。 [HTTP TAP](../outputs/platform-stripe-phase2-side-review-fixes/verified-audit.tap) · [A12 滚动 TAP](../outputs/platform-stripe-phase2-side-review-fixes/verified-phase2.tap)
- **FIX03 历史业务数据对账。** SQL 替身按 PostgreSQL 规则折叠未加引号的标识符，保留字符串值大小写。`WHERE ID` 命中真实的替身行。21 个错误迁移注入均拒绝并回滚，提交为零，原 17 张业务表和账本保持。 [修复前证据](../outputs/platform-stripe-phase2-side-review-fixes/before.json) · [控制库 TAP](../outputs/platform-stripe-phase2-side-review-fixes/verified-control.tap)
- **FIX04 A14 双 Web 竞争。** 加拿大和爱尔兰分别以两个真实 Web PID、两个模拟 ECS task ARN，通过正式审批入口竞争同一已付款订单。六次实测的执行、启动意图、子进程、领取、初始化、激活和提交后独立回读各为 1。同一笔审批的两次请求共用 executionId。 [PID、任务 ARN 和计数](../outputs/platform-stripe-phase2-side-review-fixes/cases.json) · [联合 TAP](../outputs/platform-stripe-phase2-side-review-fixes/verified-joint.tap)
- **两套环境各由同一 Web 处理三单。** 两地各三次启动、领取、激活及独立回读，随后各续费三次。续费新增租户、开通任务、Web 发布均为零。加拿大 17 张业务表保持，合法升级 0025–0029，完成旧 Web 接管及原订阅一次入账，重复回调未重复入账，新增子进程为零。爱尔兰首次安装、排空 0/0/0、停用和模拟删除通过，加拿大及外部共享资源写入为零。 [三组联测及逐项计数](../outputs/platform-stripe-phase2-side-review-fixes/verification.md)
- **最终证据。** 原 246 项逐名匹配，新增 3 项，共 249 项通过。失败、跳过和取消均为零。A01–A20、S01–S32 的 52 个业务场景单列，E01–E15、M01–M12、H01–H15 已在支付专项复跑。TypeScript 通过，ESLint 保留 38 条既有警告，错误为零。验收前后 2675 份源码、测试及配置摘要一致。真实部署材料元数据核对一致。 [实际命令、时间、计数和 TAP](../outputs/platform-stripe-phase2-side-review-fixes/verified-runs.json) · [逐项验收及文件摘要](../outputs/platform-stripe-phase2-side-review-fixes/verification.md)
- **范围及继续点。** 使用真实本机 Web、子进程、HTTP 和 TLS，AWS、Stripe、数据库和外部路由使用替身。真实 API 调用、数据库连接、部署、推送及固定月费变化均为零。原 237、244、246 项回执保留。T4.3 正式数据库切换继续暂停，唯一继续点是独立复核最终源码及本轮验收证据。

<a id="platform-stripe-phase2-followup"></a>
#### 第二阶段 · 四项修正完成，联合离线验收通过，等待独立复核

- 本轮按独立复核报告修正支付任务读门、排空读证、滚动与旧 Web 接管、历史 SQL 替身。补加拿大已有订阅付款的同批验收。原 244 项回执及独立复核保留。 [修复前反例](../outputs/platform-stripe-phase2-followup/before.json)
- **四项实现已落地。** 支付读门同时校验实际任务、运行修订和同模式公钥。排空端点与控制库共用 SQL，HTTP 回执绑定任务和修订。滚动仅接纳变更集的实际任务定义。旧 Web 接管在原控制库升级事务内锁定旧修订的启动权更新并独立回读。历史 SQL 替身拒绝误放行的带引号、大小写、`UPDATE ONLY` 和删 schema 变更。
- **已完成的定向验证。** 公钥、任务修订或排空回执漂移时模拟业务写入为零。同镜像的未批准修订不能被标为候选就绪。五种失败分别注入，模拟滚动回退后原固定版本回读成功。五个已归档对象在中断后保持，原成功指针保留到续跑验收，续跑的业务写入为零。 [支付及滚动 TAP](../outputs/platform-stripe-phase2-followup/verified-phase2.tap) · [历史增量 TAP](../outputs/platform-stripe-phase2-followup/verified-incremental.tap)
- **双环境同批结果。** 加拿大旧任务修订的启动限制经独立回读后完成滚动。升级后的同一个 Web 进程完成一笔原有待付款订阅的签名付款及重复回调核对。原订阅激活，新增订阅、租户开通、子进程均为零。加拿大和爱尔兰各三单开通、三次领取、三次激活和三次独立回读，各给同一订阅续费三次。续费新增租户写入为零。爱尔兰排空计数 0/0/0，停用和模拟删除核销通过，加拿大及共享资源写入为零。 [联合 TAP](../outputs/platform-stripe-phase2-followup/verified-joint.tap)
- **最终证据。** 原 244 项全部匹配，加 2 项共 246 项通过、0 失败、0 跳过、0 取消。A01–A20 和 S01–S32 合计 52 项均通过，按场景单独计数。TypeScript 通过，ESLint 零错误，保留原 38 条警告。验收前后 2674 份平台和关联后端源码、测试及配置摘要一致。真实部署材料文件元数据一致。真实本机 Web、开通子进程、HTTP 和 TLS 参与验证，AWS、Stripe、数据库和外部路由使用替身。 [逐项验收](../outputs/platform-stripe-phase2-followup/verification.md) · [命令、时间及计数](../outputs/platform-stripe-phase2-followup/verified-runs.json) · [修改文件摘要](../outputs/platform-stripe-phase2-followup/cases.json)
- **范围和继续点。** AWS 调用、真实 Stripe 调用、真实数据库连接、部署、推送及真实固定月费变化均为零。T4.3 正式切换继续暂停。唯一继续点是独立复核最终源码及本轮验收证据。

<a id="platform-stripe-phase2-independent-review"></a>
#### 第二阶段 · 本地独立复核未通过

- **回执核对通过。** 从原始 TAP 重新统计 244 通过、零失败、零跳过、零取消，原 237 个测试名称完整匹配，新增 7 项。当前平台 2566 份文件及关联后端 55 份文件的 SHA-256 一致。用最终工作区重跑旧配置及反向切换、模板和结构、独立支付和联合链，共 65 项通过。 [机器核对](../outputs/platform-stripe-phase2-independent-review/receipt-check.json) · [原开发验收](#platform-stripe-phase2-audit)
- **四项未过。** 支付读门未核对同模式公钥漂移及非排空实际任务。排空 HTTP 回读接受身份缺失或不同的任务响应。滚动观察接受未获批的同镜像任务修订，老版开通 Web 缺保护标记时无已验证接管路径。迁移替身静默接受带引用标识符、大小写变体、`UPDATE ONLY` 和整 schema 删除四类反例。滚动观察的问题限于过程读证，最终发布仍有独立精确核对。 [反例输出](../outputs/platform-stripe-phase2-independent-review/counterexamples.json)
- **逐项结论。** A01–A20 为 11 通过、6 失败、3 缺证。S01–S32 为 27 通过、2 失败、3 缺证。双环境联合重跑各三笔开通、各三次激活、独立回读及续费通过。爱尔兰停用与模拟删除、加拿大及共享资源保留均有证。已有开通 Web 的兼容接管，以及加拿大已有订阅付款在同一次联合链中的证据仍缺。 [逐项复核](../outputs/platform-stripe-phase2-independent-review/review.md) · [本轮联合 TAP](../outputs/platform-stripe-phase2-independent-review/joint.tap)
- **范围和继续点。** 只做本地复核。真实 AWS 调用、真实部署和 GitHub 操作为零，T4.3 继续暂停。等待用户确认修正本次复核发现，再重新独立核验。

<a id="platform-stripe-phase2-audit"></a>
#### 第二阶段 · 独立审核修正完成，离线验收通过，等待独立复核

- P1-1 支付配置误删或切换模式可能提前移除旧 Secret 权限。
- P1-2 历史验收订单可能被误计为真实在途 Stripe 订单。
- P1-3 Web 滚动发布需要保留旧任务和正在执行的开通作业。
- P2 历史业务数据保护需要用执行模拟 SQL 的关联数据独立对账。
- 上一轮 237 项回执保留。原 237 项按名称及嵌套子测试逐项比对，本轮实际执行 244 项，全部通过，失败、跳过及取消均为零。A01–A20、S01–S32、E01–E15、M01–M12、H01–H15 全部复验。定向 TypeScript 检查通过，ESLint 0 错误、38 项警告。 [逐项验收与命令](../outputs/platform-stripe-phase2-audit/verification.md) · [最终汇总](../outputs/platform-stripe-phase2-audit/acceptance.json)
- 已完成的本轮检查。运行中的固定支付版本成为拆除或改模式的前置核对，旧验收草稿按已核验四方关联排除，关闭版交付前重新向运行中的 Web 只读核对。Web 使用 100%/200% 健康重叠并保护在途开通，控制库替身使用 17 张关联业务表执行迁移。 [审核证据](../outputs/platform-stripe-phase2-audit/verification.md)
- 已有环境升级回归通过。0025–0029 追加一次，原 17 表主键、外键和摘要一致，11 组错误迁移反例均回滚且提交为零。同版两次 `ALREADY_READY` 新增业务写入均为零，旧订阅连续续费三次和已有待付款订阅支付成功。排空后编译 Web 配置独立核对新控制库回执，并用已归档的原始控制库证据验证镜像回执。 [升级 TAP](../outputs/platform-stripe-phase2-audit/incremental-change-set.tap) · [逐表与反例回执](../outputs/platform-stripe-phase2-audit/audit-counterexamples.json)
- 正式 Stripe 部署专项已通过 5 项。误删、直接切换模式及预览后实际任务漂移均被拦截，模拟业务写入为零。五类候选任务故障各自独立回读到原任务及原固定版本。开通任务在创建变更集时获得保护的反例已确认阻断执行，保护结束后原变更集可续跑。 [部署专项 TAP](../outputs/platform-stripe-phase2-audit/phase2-change-set.tap)
- 加拿大已有环境增量升级和爱尔兰全新安装的最终联合链通过。每套各三笔开通、各三次激活及独立回读，A 同一订阅连续续费并延期三次。期间 Web PID 保持，续费新增租户、开通执行及相关资源为零。爱尔兰确认在途三类计数 0/0/0、Stripe 停用，三户独立退役后模拟整套删除通过。加拿大及共享资源写入为零。 [最终联合链](../outputs/platform-stripe-phase2-audit/joint-resumed-final.tap)
- 本轮实际运行本机 Node.js 进程、HTTP 与 TLS。AWS、Stripe、数据库和外部网络均由替身承接。平台 2566 份源码及测试输入和关联租户后端 55 份文件的摘要前后一致，真实部署材料的 65 个文件元数据一致。真实常驻 AWS 资源和固定月费增量为零。正式发布前仍需核实旧 Web 的开通保护兼容性及实际 Fargate／公网可用性。T4.3 正式切换继续暂停。 [源码完整性](../outputs/platform-stripe-phase2-audit/source-integrity-final.json) · [材料核对](../outputs/platform-stripe-phase2-audit/actual-material-integrity.json)
- 唯一下一步为独立复核本次四项修复、A01–A20、S01–S32 和最终双环境联合证据。真实 AWS 只读预览、Stripe 密钥录入、数据库升级、IAM 变更及 Web 发布另行授权。 [复核入口](../outputs/platform-stripe-phase2-audit/verification.md)

<a id="platform-stripe-phase2-incremental"></a>
#### 第二阶段 · Stripe 接入与已有环境无损增量升级，联合离线验收通过

- **当前实现。** 旧 Web 配置、原批准计划及成功回执可自动建立历史基线。材料和审批证据按字节摘要保留，目标、候选和当前有效版本分别维护。Web、负载均衡器、域名和控制库独立回读通过后才更新有效版本引用。已有环境继续绑定两座实际栈和共享 RDS，旧数据库就绪回执不能代替现场迁移账本。 [实际命令](saas-platform-aws-deploy-and-delete.md#已有环境增量升级和部署历史)
- **旧环境增量与历史接管。** 合成旧版 Web 恢复回执成功接管。原 14 条迁移记录保留，0025–0029 追加一次。模拟创建两份 Stripe Secret，更新现有执行策略一次，Web 变更集创建和执行各一次，Cell、网络、共享 RDS 和租户无变更。原计划在写入回包或本地历史落盘失败后可续跑。两次同版执行均为 `ALREADY_READY`，业务、迁移和历史版本写入为零。升级后完成已有订阅付款及原订阅三次续费。删除预览分别核对两份 Secret 的原批准和已确认的 Web 模板。 [增量升级原始 TAP](../outputs/platform-stripe-phase2-incremental/incremental-final-source.tap)
- **双环境联合验收。** 加拿大旧库从 0024 追加至 0029，原客户数据、发布目录、RDS 和 Cell 保留。爱尔兰空库首次安装。两套环境用相同镜像摘要、各自同一个本机 Web 宿主完成三单开通和同一订阅三次续费，续费新增订阅、实例、开通任务和子进程均为零。爱尔兰三户退役后完成模拟整套删除，加拿大及共享资源写入为零。 [联合业务链原始 TAP](../outputs/platform-stripe-phase2-incremental/joint-complete.tap)
- **复验与范围。** S01–S32 全部通过，165 项历史测试逐名重跑。最终 Node.js 测试 237 通过，失败、跳过和取消均为零。TypeScript 通过，ESLint 0 错误、38 项警告。110 份验收输入 SHA-256 前后一致。真实材料目录的 65 个文件相对路径、长度、创建和修改时间一致。真实运行本机 Node.js、回环 HTTP 和 TLS，AWS、Stripe 和数据库均使用替身。真实资源及费用增量为零。T4.3 正式切换继续暂停。 [逐项验收与命令](../outputs/platform-stripe-phase2-incremental/verification.md) · [汇总回执](../outputs/platform-stripe-phase2-incremental/acceptance.json) · [材料核对](../outputs/platform-stripe-phase2-incremental/actual-material-integrity.json)
- **唯一下一步。** 独立审核 Stripe 接入及已有环境增量升级两部分。审核通过后，真实 AWS 只读预览、Stripe 密钥录入、数据库升级、IAM 变更及 Web 发布另行批准。

<a id="platform-stripe-phase2"></a>
#### 第二阶段 SaaS 平台 Stripe 部署配置接入，离线验收通过

- **完成项。** 同一份 `target.json` 顶层接入 Stripe。`foundation:prepare` 复用既有预览、批准和写入回读，按用途创建或复用两个 Secret。Web ECS 执行角色使用准确 ARN 和固定版本。`foundation:control`、`foundation:init` 和 Web 模板沿用控制库登录、0025–0029 及独立就绪回执。轮换分别暂存 API 和 Webhook 候选，失败后保留原固定版本。停用前排空并核对未结付款，关闭后保留历史数据及 Secret。新增只读 `foundation:stripe-status`。整套删除识别工具托管的专属 Secret，外部共享对象保留。 [部署与运维命令](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)
- **离线验收。** S01–S20 全部通过，第一阶段 165 项按原名称逐项匹配，另外 46 项定向测试通过。合计通过 211，失败、跳过和取消均为零。TypeScript 通过，ESLint 0 错误、31 项警告。加拿大和爱尔兰各发布一次模拟 Web，同一个真实本机宿主各完成三笔首购、审批、启动、领取、激活和新连接回读。每套环境对 A 连续续费三次，续费新增租户、子进程、数据库、Secret 和 ECS 服务各为零。 [验收表与命令](../outputs/platform-stripe-phase2/verification.md) · [汇总回执](../outputs/platform-stripe-phase2/acceptance.json)
- **范围。** Node.js Web 和子进程、回环 HTTP、签名回调及本机 TLS 实际运行。AWS、Stripe、控制库、租户库和外部寻址使用替身。78 份输入前后摘要一致，实际 `aws_deploy_materials/target.json` 和 0025–0029 亦核对一致。真实云、Stripe、数据库、GitHub、部署、扣款及开通操作均为零。T4.3 继续暂停。
- **当时的下一步。** 第一部分完成后进入已有环境增量升级和历史管理，联合离线验收后统一送审。Stripe Dashboard、真实密钥有效性、ECS／RDS 和 Webhook 投递留作另行授权的现场验收。

<a id="platform-stripe-independence"></a>
#### 第一阶段 SaaS 平台 Stripe 独立支付离线验收通过

- **两条审核反例。** RDS 和 Neon 适配路径中，E09 把原事件改成另一成功类型、E12 把原事件载荷哈希替换成另一合法格式值后改投不同通知，修复前都返回 200 并各写入一次错误摘要。修复后均返回 500，错误写入零。恢复可信证据后各补写一次，重复通知的延期、订单、付款及开通写入增量均为零。 [前后对照和原始回执](../outputs/platform-stripe-phase1-event-binding-review/verification.md)
- **实现及权限。** [0029](../db/postgres-migrations/0029_stripe_signed_payment_event.sql) 将已验签事件的精确 ID、类型及原始请求字节摘要在首次付款事务内独立绑定。后续通知分别校验新旧证据。原生首购复用原受限购买函数，回调身份执行无提权的封装。空库、0028 兼容升级和重复执行通过。缺少回调授权或普通 Web、PUBLIC 扩权时拒绝就绪，0025–0028 字节及历史付款保留。
- **复验。** 原 157 项逐名称匹配，新增 8 项，共 165 项通过。E01–E15、M01–M12、H01–H15 全部通过。加拿大及爱尔兰均完成真实本机同宿主的三单审批与开通、A 三次续费、16 次历史重放，续费和重放的开通写入为零。两地旧版兼容及租户隔离均通过。TypeScript 通过，ESLint 0 错误、7 项既有警告。 [汇总](../outputs/platform-stripe-phase1-event-binding-review/acceptance.json) · [逐名称比较](../outputs/platform-stripe-phase1-event-binding-review/prior-test-name-comparison.json)
- **范围与停点。** Node.js 进程、回环 HTTP 和 TLS 实际运行，AWS、Stripe 及数据库使用替身。54 份测试输入和用户目标材料前后摘要一致，真实云、数据库、GitHub、镜像、扣款和开通操作均为零。等待独立审核。第二阶段尚未开始，T4.3 正式切换继续暂停。

##### 上轮审核回执 · 157 项通过

#### SaaS 平台 Stripe 独立支付第一阶段结算证据审核修正完成，全部离线验收通过

- **原事件关联。** RDS 和 Neon 两条路径均复现首次回读 500、改为不存在的原事件后重放误回 200 并写入摘要。修复后重放为 500，摘要保持空。正式路径在同一条 SQL 中核对原始成功事件的提供商、类型、状态、载荷摘要及业务关联，同时锁定付款、订单及原事件。只有实际订阅周期吻合才可补写缺失摘要。另一个合法事件仍可幂等处理。
- **人工核对。** 普通购买备注且缺失证据时，两条路径由误回 200 和人工核对改为 500。 [0028](../db/postgres-migrations/0028_stripe_original_event_and_review.sql) 为已取消或过期后收款、订阅变化等合法路径保存独立原因。正式控制库入口验证空库、0027 升级一次提交、同版重复零写入及列级权限反例。旧备注、历史订单和 0025–0027 字节保留。
- **验收。** E01–E15、M01–M12、H01–H15 及原 151 项已重新执行，含新增 6 项共 157 项通过，失败、跳过和取消均为零。TypeScript 通过，ESLint 0 错误、7 项既有警告。加拿大和爱尔兰各一次模拟部署，同一真实本机 Web 宿主各开通 A、B、C 三单。各地 A 三次续费、16 次历史重放，续费和重放新增子进程、领取、执行及资源均为零。真实 HTTP、Node.js 进程和本机 TLS 与模拟 AWS、Stripe 和数据库分别记证。 [逐项验收](../outputs/platform-stripe-phase1-settlement-review/verification.md) · [测试回执](../outputs/platform-stripe-phase1-settlement-review/acceptance.json)
- **范围与唯一下一步。** 实际部署材料摘要一致。真实云、数据库、Stripe、GitHub、镜像及开通操作均为零。第二阶段等待用户确认，不安排云操作。T4.3 正式切换继续暂停。

##### 上轮审核回执 · 151 项通过

#### SaaS 平台 Stripe 独立支付第一阶段最终离线验收通过

- **P1 历史付款。** 修复前两地暂停、逾期和取消后的原事件重放均为 500。修复后按 [0027](../db/postgres-migrations/0027_stripe_settlement_confirmation.sql) 保存的独立结算确认及原事件校验返回 200 和重复标识，无延期或重新激活。回读不明、原周期不符及凭据损坏仍被拦截。历史空凭据需要再次取得严格回读证据，迁移不回填未经核验的记录。RDS 和 Neon 适配路径及托管首购共复验 H01–H15。
- **P2 新版同链。** 加拿大和爱尔兰从正式部署绑定加载独立 Stripe 变量，各完成一次 Web 发布、同宿主三笔付款和开通。A 租户三次续费后各为 1 笔首购、3 笔续费、4 笔成功付款、1 条订阅及 1 个实例。两地各保持 3 个实际子进程及 3 次 Worker 领取，Web PID、栈、ECS、运行 Secret、数据库和绑定摘要保持一致。每地四条原付款在四种状态下共 16 次重放，新增延期、启动和开通执行均为零。A 退役后 B、C 保持可用。
- **验收。** 151 项通过，含此前 145 项和新增 6 项，失败、跳过和取消均为零。TypeScript 通过，ESLint 0 错误、7 项既有警告。正式 HTTP、Node.js 进程和本机 TLS 实际执行，AWS、Stripe、Neon、RDS 及租户数据库均为替身。真实材料 SHA-256 一致，0025、0026 保持原摘要。 [修复对照和命令](../outputs/platform-stripe-phase1-final-review/verification.md) · [结果回执](../outputs/platform-stripe-phase1-final-review/acceptance.json)
- **停点与唯一下一步。** 真实云端、数据库迁移、发布、GitHub、扣款及开通均无操作，新增固定费用为零。T4.3 正式切换继续暂停。等待用户确认是否进入第二阶段 AWS Stripe 部署配置改造。

##### 上轮审核回执 · 145 项通过

#### SaaS 平台 Stripe 独立支付第一阶段审核修正完成，离线验收通过

- **P0 续费唯一索引。** [0026](../db/postgres-migrations/0026_stripe_subscription_settlement.sql) 将原同名索引限定在首次购买订单，保留历史订单、原订阅及支付幂等约束。两地首购后各连续续费三次，每地四条订单和付款、一条订阅、三次延期，续费增加开通作业和子进程均为零。空库、从 0025 升级并独立回读及同版重复执行均通过。
- **P1 订阅回读。** 事务按原订阅、工作区、产品、状态和周期核对唯一写入目标。零行、错行、多行、状态变化及付款或订单写入失败均回滚。提交后按独立连接核对付款关联和实际周期；结果不明保留原订单处理记录和重送能力，已提交的续费不会重放。
- **P1 首购履约暂缺。** 合法已付款首购遇到缺失、错摘要或跨环境绑定时返回 503。恢复同一绑定后可重送同一事件，付款及待审批登记各一次，子进程零启动。已有订阅付款及续费与首购绑定独立。
- **P1 旧版 AWS 兼容。** 有效旧版配置恢复限定首购页面、继续付款及回调。新版启用按新版工作，关闭或无效时仍禁用在线付款。原本地 Neon 兼容路径重新通过。
- **验收。** 原 116 项重新通过，新增 29 项覆盖审核反例、Schema 和控制库入口，合计 145 项通过，失败、跳过和取消均为零。加拿大与爱尔兰各一次模拟部署并连续开通三单，子进程和本机 TLS 实际执行，A 退役后 B、C 正常，跨租户和跨环境越权写入均为零。TypeScript 通过，定向 ESLint 0 错误、7 项既有警告。 [命令、对照和证据](../outputs/platform-stripe-phase1-review/verification.md) · [汇总回执](../outputs/platform-stripe-phase1-review/acceptance.json)
- **范围与唯一下一步。** 真实 AWS、Stripe、数据库连接及迁移、数据库服务启停、资源及 IAM 变更、GitHub、镜像发布、付款及真实开通均为零。真实部署材料 SHA-256 前后一致。T4.3 正式数据库切换继续暂停。唯一下一步是第二阶段改造 AWS 部署工具，接入独立的平台 Stripe 配置、Secrets Manager 固定版本、IAM 权限及 ECS Web 部署注入。 [第二阶段接线要求](saas-platform-aws-deploy-and-delete.md#平台-stripe-独立支付--第一阶段应用契约)

##### 审核前的第一阶段回执 · 116 项通过

- **交付。** 独立平台 Stripe 开关、test/live 凭据门禁及 Node／Workers 兼容读取。原账单和套餐页面展示当前与历史订阅、待付款订单、付款记录及取消入口。续费和已有订阅付款复用原订单、交易周期及控制库事务。新购继续使用经核验的模板、发布和履约绑定。平台支付密钥未转交租户；Webhook 记录付款和必要的待审批状态，现有审批和开通独立运行。
- **数据库。** [0025 增量权限](../db/postgres-migrations/0025_platform_stripe_billing.sql) 为既有 Web 和 Stripe Webhook 登录角色补齐列级权限。RDS 使用独立回调角色、按付款对象串行处理、单事务及新连接回读。Neon 继续使用现有 HTTP 适配层。保留已应用迁移和业务数据。`0025` 的实际安装和环境授权留到第二阶段。
- **验收。** 最终 116 项通过，失败、跳过和取消均为零。加拿大和爱尔兰各验证新购、已有订阅付款、有效续费及逾期续费，另验证过期会话。各五次模拟 Stripe 会话、三次已有订阅写入、24 次独立查询及三次故障事务回滚，越权写入为零。两地原开通联测各三单，正式本机租户 TLS、一次领取、激活回读及 A 失败或退役后 B/C 隔离均通过。另验证 Neon 适配路径上的合成 live 续费和重复回调。 [实际命令及证据](../outputs/platform-stripe-phase1/verification.md) · [汇总回执](../outputs/platform-stripe-phase1/acceptance.json)
- **范围核对。** 真实 AWS、Stripe、数据库连接及启停、扣款、IAM、发布、GitHub 和真实开通均为零。原目标配置摘要一致，租户后端代码未修改。无新增常驻资源及固定月费。T4.3 正式数据库切换继续暂停。
- **唯一下一步。** 第二阶段改造 AWS 部署工具，接入独立的平台 Stripe 配置、Secrets Manager 固定版本、IAM 权限和 ECS Web 部署注入。 [运行字段、角色和事件](saas-platform-aws-deploy-and-delete.md#平台-stripe-独立支付--第一阶段应用契约)

<a id="control-test-data-import-fargate"></a>
#### 通过一次性 Fargate 导入 Neon 测试业务数据 · 离线验收通过

- **现场首轮阻塞。** 用户运行导入预览返回 `PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED`。本地导入 journal 的 `scan.state` 为空，未生成导入计划。用户定向只读回报 DynamoDB 协调条目为 `PENDING`，批准摘要为原 Web 计划 `075ffc5e7ee73ab91441e56a9f8e5f44fce24b708bb1b06eaaba6e053f2c359e`。原回执中 Web 栈为 `UPDATE_COMPLETE`，合成订单回读报 `PLATFORM_PERMANENT_CONTROL_RECORD_READBACK`，`hold=true`。
- **验收阻塞原因。** 原初始化回执和当前 Web 配置仍绑定同一验收会话。Web 计划生成距初始化完成回执约四小时十九分钟，已超过会话有效期。普通续发需要独立计划，而待处理锁只接受原批准接续。
- **原 Web 恢复入口已离线通过。** `deploy.mjs recover-acceptance` 使用原 `deploy-web.json`、`web.plan.json`、批准摘要及原验收失败回执，条件接续同一协调条目。核对已发布栈、镜像、运行任务和域名后，复用一次性 Fargate 只续发同一合成订单的四小时验收会话。SQL 提交结果不明时使用独立只读任务。网站独立回读失败时保留原锁，通过后先保存回执，再释放锁。只剩已确认异步删除的临时任务定义时可继续，后续独立核销。
- **证据与下一步。** 正式命令入口用例及相关回归共 10 项通过、0 失败。离线模拟同一锁、一个会话事务、一次只读恢复、Web 零发布写入，并确认释放后原导入预览可接续。本轮未调用 AWS 或连接真实数据库，原材料和线上锁未修改。唯一下一步是在获准范围执行原 Web 恢复命令，看到 `WEB_ACCEPTANCE_RECOVERED` 且 `lockReleased=true` 后再运行导入预览。[离线证据](../outputs/web-acceptance-recovery/verification.md) · [操作手册](saas-platform-aws-deploy-and-delete.md)

- **实际交付。** `foundation:import-data` 从既有材料绑定已初始化的两栈、私有 `techlong_control`、托管 Secret 和固定镜像。复用 `foundation:init` 的协调锁、任务、临时 IAM、定向安全组、传输及清理。预览用一次性任务只读盘点两库和依赖，应用绑定原计划。现行十张业务表按主键分页，已保护数据与未识别结构逐项列明。
- **安全边界。** TLS 验证两端身份，Neon 始终只读，RDS 保持私网。写入以一次事务保留原数据及迁移账本，提交后用新连接逐表核对。结果不明最多补跑一次独立只读核对，保留状态并停写。数据库成功与任务定义异步核销分别记录。历史直连入口保留。
- **证据和授权对照。** 两组正式入口导入用例及 37 项相关回归通过，失败 0。5,011 条用户数据分批导入，回包丢失后确认一次提交，原计划重放新增任务 0，全新预览识别 5,011 条重复且新增 0。错误目标、冲突、回滚和独立回读不明均已离线验证。真实 AWS、数据库连接、云资源变更、镜像构建发布及 GitHub 操作均为零。43 份现有部署材料的 SHA-256 前后一致。[验证证据](../outputs/control-data-import-fargate/verification.md)
- **预览恢复后。** 用户在获准范围按第 5.5 节核对实际预览的源库、目标和逐表结果，材料齐备后用原计划执行。T4.3 正式切换继续暂停。[操作命令](saas-platform-aws-deploy-and-delete.md#55-上线后恢复-neon-测试数据)

<a id="control-test-data-import-tool"></a>
#### 历史交付：通用控制库测试数据直连导入工具 · 离线验收通过

- 已实现 `foundation:import-data plan/apply`。复用历史控制库导入的业务投影和模板状态处理，并以当前材料、RDS 私网端点、数据库 OID、迁移账本、TLS 和计划摘要绑定目标。预览只读。写入采用一次事务及新连接独立回读，同 ID 同内容可重放，冲突回滚。历史授权和一次性材料不参与新批执行。
- 新增测试 4 项及相关回归 3 项，共 7 项通过、0 失败，覆盖配置入口、脱敏输出、源端漂移、错误目标、冲突、回滚、回包丢失及重复导入。测试使用合成 PostgreSQL 替身，真实 AWS、数据库连接和数据写入均为零。[测试日志](../outputs/control-data-import/final.tap)
- 当时的直连继续点是从获准私网位置生成只读计划。该入口仍供已有私网来源使用。正式短命令的现行继续点见上方一次性 Fargate 检查点。T4.3 继续暂停。[操作命令](saas-platform-aws-deploy-and-delete.md#55-上线后恢复-neon-测试数据)

<a id="foundation-web-release"></a>
#### 复用初始化镜像生成 Web 发布配置 · 离线验收通过

- **实际起点。** 用户已完成控制库初始化，原批准 `4013e2aa91eefa634c03954e232834f7df9a8aba10cd3b3311ea6afe912a6435`、独立回读和 Web 门禁已用本机材料核对。原计划固定镜像摘要 `sha256:8c6af4823fc6663a68274dd4d69887820b874c5ae757e11e4f71ff2733a3b1ad`，缺旧版发布标签与源码提交。已生成的 `deploy-web.json` 与当前材料匹配，只缺发布字段。[本机核对](../outputs/foundation-web-release/local-inputs.json)。
- **交付。** 新初始化在原 ECR 核验链固定镜像与发布标签。已完成的旧初始化沿原批准仅补查既有私有 ECR 的仓库及固定摘要。保存独立发布回执，通过离线 `foundation:config` 生成完整 Web 配置，可归档并补齐旧版缺字段的输出。显式指定版本可核验，错误范围、缺失标签或来源冲突停止。
- **范围与证据。** 使用合成材料、本地 AWS/ECS/SQL 替身和正式 CLI，58 项通过、0 失败。首次及两套账号区域的已完成初始化路径可生成完整 Web 配置并通过发布预览。旧批准新增数据库连接、SQL 写入、ECS 任务及 Secret 创建均为零。39 份真实材料前后 SHA-256 一致。真实 AWS、数据库、ECS、部署、镜像和 GitHub 操作均为零，T4.3 继续暂停。 [证据和修改文件](../outputs/foundation-web-release/verification.md)。
- **唯一下一步。** 用户用原材料、原 Profile 和该摘要执行 `foundation:init --apply --approve` 完成定向补证，随后用原 `foundation:config` 命令生成 Web 配置，再运行 `deploy.mjs plan`。Web 发布继续使用独立的部署计划批准。

<a id="foundation-init-readiness"></a>
#### 控制库就绪与 ECS 任务定义核销分离 · 离线验收通过

- **预期目标与实际材料。** 原批准摘要 `4013e2aa91eefa634c03954e232834f7df9a8aba10cd3b3311ea6afe912a6435` 的本地 plan、journal、SQL 写入意图、`control.plan.json` 及原执行回执一致。任务退出码为 0，数据库 OID 同独立回执一致，原结果只剩 ECS 任务定义待释放。当前真实材料仍未生成 `control-readiness.json`，Web 发布镜像及源码提交尚未固定。[脱敏读证](../outputs/foundation-init-readiness/saved-readback.json)。
- **完成项。** 独立数据库回读后生成就绪回执，单列数据库完成、就绪、清理和 Web 发布门禁。任务正常退出、安全资源已清理、原任务定义确认进入 `DELETE_IN_PROGRESS` 时释放部署协调锁并允许 Web 预览。后续部署命令自动只读复核并更新核销状态。原批准续跑先核对原回执及实际数据库绑定，保留原执行回执和 SQL 计划。
- **范围与证据。** 61 项通过，0 失败。两套本地替身覆盖原批准恢复、无需等待任务定义的 Web 预览、角色未释放及错误对象拦截、后续自动核销、正常初始化和既有迁移。恢复合成旧回执时新增 SQL 连接、SQL 提交、RunTask 和 Secret 创建均为零。35 份真实材料前后摘要一致，真实 AWS、数据库、部署、删除、镜像和 GitHub 操作均为零。T4.3 继续暂停。[修改文件与回归证据](../outputs/foundation-init-readiness/verification.md)。
- **唯一下一步。** 用户自行从原材料目录用 `techlong-sandbox-user` 执行 `foundation:init --apply --approve 4013e2aa91eefa634c03954e232834f7df9a8aba10cd3b3311ea6afe912a6435`。返回 `webDeploymentAllowed=true` 后，可固定 Web 发布镜像及对应源码提交并继续 Web 预览。ECS 实际最终释放仍按现场回读登记。

<a id="foundation-init-private"></a>
#### 控制库一次性私网初始化 · 离线验收通过

- **预期目标与实际材料。** 用户已完成 `foundation:control --apply`。同目录 `deploy-control.json` 已绑定实际两栈和托管 RDS，旧入口从本机访问私网超时。保留旧入口供已有私网来源使用，新增 `foundation:init` 从本机预览和获批执行。
- **完成项。** 预览固定账号、身份、物理资源、镜像、Secret 版本、执行包、迁移范围及清理边界。获批后创建一次性 Fargate 任务和两类专用 IAM 角色、任务定义、专用安全组及 RDS TCP 5432 临时规则。复用原 ECS、VPC、应用子网、ECR 和 DynamoDB 协调表。从固定版本 Secret 内存读证，以 TLS `verify-full` 复用原数据库准备和事务逻辑，先查目录再执行，提交后用独立连接回读。写任务最多一次，提交结果不明仅从一次额外只读任务恢复。清理独立回读通过后生成 `control-readiness.json`。任务超时、进程中断、托管 ENI 和任务定义延迟可沿原 `--apply` 续核销。
- **证据和范围。** 正式入口及流程定向 24 项、配置控制面部署删除回归 82 项，合计 106 项通过、0 失败。两套账号和区域用本地 AWS/ECS/SQL 替身驱动 npm 正式入口。首次初始化提交一次，启动回包及结果丢失时额外只读回查一次，重放提交零次；已有库从原账本增量升级并保留验收订单和会话。漂移及非空未初始化库写入零。31 份真实材料和回执前后 SHA-256 一致。AWS 账户调用、真实数据库连接、部署和资源写入、GitHub 操作、业务镜像构建发布均为零。SaaS 和租户业务、历史迁移、删除工具沿用既有工作区内容。[测试与范围证据](../outputs/foundation-init-private/verification.md)。
- **费用与剩余项。** 估算加拿大中部两分钟任务 USD 0.00062、单任务十分钟 USD 0.00310，最多两个各十分钟的任务 USD 0.00620，API 和实际用量另计，清理后新增固定月费 USD 0。真实 Fargate 镜像运行、角色有效性、RDS 私网 TLS 及 AWS 托管资源释放待现场。T4.3 继续暂停。
- **唯一下一步。** 用户自行使用现有材料与 Profile 执行 `npm.cmd run foundation:init -- .\aws_deploy_materials\ --profile techlong-sandbox-user`，确认预览后另行执行 `--apply`。[部署操作手册](saas-platform-aws-deploy-and-delete.md)。

<a id="foundation-control-automation"></a>
#### 基础设施到控制库的自动准备 · 离线验收通过

- **预期目标与实际材料。** 用户已真实完成原批准计划 `458a8ba797105746d1bf04ed4a172de52b655258fe27866671af57ddde87e933` 的平台 38 项和 Cell 1 项，回执 `458a8ba797105746d1bf04ed4a172de52b655258fe27866671af57ddde87e933-result-bec51943-e3b6-4cad-adb3-76c0f40a1486.json`。在本机准确解析回执、原配置、计划、两栈 ARN 和 RDS 物理 ID；当前真实 `target.json` 与旧 `deploy-control.json` 仍为 install。本轮未访问实际 AWS。[原材料绑定核对](../outputs/foundation-control-automation/actual-source-check.json)。
- **完成项。** 新增正式 npm 入口 `foundation:control`，默认仅预览 AWS 控制面；`--apply` 绑定已保存计划。复用现有 CFN 创建证据、原协调意图、RDS/网络回读、独占运行角色和权限边界验证、固定 Secret 策略生成器及配置生成器。按实际 RDS 资源标识创建或复用 Web/Stripe 运行 Secret，从安全随机数独立生成密码，经同 Profile 的 SDK 在内存写入并固定准确版本；按归属处理既有角色，权限独立回读。原配置、准备与部署计划备份保留，原子更新 `target.json`、`deploy.json`、`deploy-control.json` 和准备回执，生成 `foundation-control.receipt.json`。已有控制库初始化入口自动读取固定区域 CA、RDS 托管管理员 Secret 和运行凭据并完整 TLS 校验，独立回读后保存 `control-readiness.json`。随机公开 nonce 和运行凭据在内存派生四小时验收令牌，续发复用原订单，计划和回执不含凭据。补齐准确文件、登录、权限、Secret、私网、认证和 TLS 错误分类及阶段状态。
- **证据。** 两套账号/区域的正式 npm 合成验收 2 项、SDK 私密请求 3 项、可移植部署及控制库/删除回归 20 项、既有模块及整套删除回归 79 项，合计 **104 项通过、0 失败**；自动初始化和会话续发另一次重叠复验通过。模拟 Secret 创建回包丢失及第二项权限失败后沿原计划恢复，最终运行 Secret 各一份，Web 权限更新一次，复用新增零。模拟私网超时、认证及 TLS 错误单列；初始化一次、账本 14 条、独立回读及自动续发通过。原删栈材料加载成功，现行运行 Secret 保守处置仍列为保留项。[测试与范围核对](../outputs/foundation-control-automation/verification.md)。
- **授权范围和费用。** 22 份真实材料及回执前后 SHA-256 一致，真实 AWS 调用、数据库连接、IAM 和云资源写入、GitHub 提交推送、镜像构建发布均为零。只改部署工具、测试、短命令及操作文档，删除工具、SaaS、租户及历史迁移未改。实际新增固定费用待真实预览，两个标准 Secret 新增 USD 0.80/月，全部复用新增 USD 0/月，API 请求另计。未引入常驻网络组件或客户管理 KMS。
- **剩余项和唯一下一步。** 用户自行执行 `npm.cmd run foundation:control -- .\aws_deploy_materials\ --profile techlong-sandbox-user` 真实只读预览，审核后同命令加 `--apply`。控制面完成后从已有获批私网来源执行输出的 SQL 预览和原控制库初始化 `apply`。本轮未确认真实 RDS 私网连通或执行 SQL，真实操作由用户自行完成并回传证据。T4.3 保持暂停。

<a id="permanent-install-changeset-recovery"></a>
#### 平台已完成栈的同计划部署续跑修复 · 离线验收通过

- **预期目标和实际现场。** 依据用户已经完成的云端独立核对，原批准平台栈 `techlong-sandbox-platform-hosting-v1` 38/38 项 `CREATE_COMPLETE`，Cell 尚未创建；原执行回执 `458a8ba797105746d1bf04ed4a172de52b655258fe27866671af57ddde87e933-result-1771e1cf-863d-42f3-a528-dcce5fc069d3.json` 记录 `RESULT_UNCONFIRMED`、writes=2、hold=true。原计划和配置摘要本地复核匹配，平台确定性执行令牌与实际报告匹配。本轮未重新读取现场 AWS。
- **完成项。** `permanent-cloud.mjs` 优先按准确 ChangeSet ARN 查询。在 `CREATE_COMPLETE` 且确认 `ChangeSetNotFound` 时，沿原协调表的两条准确写入意图摘要，核实根栈创建完成事件和执行令牌，再核对原计划的栈身份、角色、标签、Original 摘要、完整资源及状态、输出、参数，沿用现有 RDS、网络、ALB、跨栈及媒体回读。不符合证据时停止，未执行的变更集必须通过原严格预检。`permanent-cli.mjs` 和 `permanent-deploy.mjs` 保留原意图、占用和批准机制，明确栈级诊断、已完成阶段和同计划续跑命令。
- **离线证据。** 正式 `plan/apply` 合成专项 15 项、相关首次安装 3 项、既有部署核心回归 12 项、跨环境与更新回归 4 项，合计 **34 项通过、0 失败**。38+1 项场景中断恢复新增平台 CreateChangeSet=0、ExecuteChangeSet=0，Cell CreateChangeSet=1、ExecuteChangeSet=1，自动整套删除=0；两栈 39 项独立回读后返回 `ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED`、hold=false，原平台意图保留且操作占用释放。两栈已完成重复执行和 Cell 成功后回包丢失恢复均为零新增 CloudFormation 写入。原严格拒绝路径全部通过。[测试命令、回执和写入计数](../outputs/platform-deploy-changeset-recovery/verification.md) · [专项回归](../outputs/platform-deploy-changeset-recovery/final-recovery.tap) · [原计划摘要核对](../outputs/platform-deploy-changeset-recovery/original-plan-check.json)。
- **授权范围对照。** 20 份真实材料和历史回执前后 SHA-256 完全一致。新增改动仅涉及部署工具、测试替身和操作文档。本轮真实 AWS 请求、数据库连接、云端操作锁变更、资源创建和删除、模板及计划修改、删除工具修改、SaaS 和租户业务修改、镜像构建发布、GitHub 提交推送均为零。T4.3 保持暂停。
- **剩余项和唯一下一步。** 用户按原 `deploy.json`、`foundation.plan.json`、原批准摘要和原证据目录自行执行以下同一命令。实际续跑结果待用户回执。若现场证据与模拟一致，工具跳过平台、完成 Cell 并停在控制库准备阶段。无需生成新的部署计划。

```powershell
node --experimental-strip-types .\ops\platform-hosting-deploy-v1\deploy.mjs apply --config .\aws_deploy_materials\deploy.json --profile techlong-sandbox-user --plan .\aws_deploy_materials\foundation.plan.json --approve 458a8ba797105746d1bf04ed4a172de52b655258fe27866671af57ddde87e933 --evidence .\aws_deploy_materials\evidence\
```

<a id="development-delete-review-345"></a>
#### 开发测试环境删除工具审核问题 3、4、5（离线验收通过）

- 当前停止点：直接修正 AWS-only RDS、托管 ENI 等待及独立完整合成测试。真实 AWS、数据库连接、部署、业务代码及镜像操作均为零。T4.3 暂停。
- 已验证检查点：同材料目录按整实例永久删除 Test RDS，实例标识与 ResourceId、ARN 和备份范围核对，SQL 访问次数零。原批准内先移除 ALB、监听器及 Web 服务和 RDS 栈引用，再按服务关联等待托管 ENI 自然释放，之后删除剩余专用网络。完整独立合成准备回执、两栈 39 项及外部共享资源同批验收通过，模拟中断后沿原摘要继续且 RDS 删除请求只有一次。 [39 项及准备资源覆盖实证](../outputs/development-delete-review-345/resource-coverage.md)。
- **问题 3。** 新材料删除配置显式绑定 `aws-only/v1`，预览及整批确认显示实例内全部数据（含租户库）的永久丢失提示。以 AWS 身份、ARN、ResourceId 和创建证据核对实例，自动解除删除保护，`SkipFinalSnapshot=true`、`DeleteAutomatedBackups=true`，等待实际实例及备份核销。无 Endpoint 的合成实例亦通过，SQL 读取及连接钩子调用数为零。独立 SaaS 租户资源的原保护继续适用。
- **问题 4。** 栈内原有保留分离变更集同时先撤 ALB、监听器及 Web 服务；用服务实际关联、VPC、子网、安全组、ENI 物理标识和真实消费者匹配构造等待项。RDS、ALB 与 Web 的已批准接口可跨源资源消失后继续回读，包括异步解绑过渡。待释放接口阻塞最终网络删除，自动轮询，云托管 ENI 直接删除/解绑次数零。外部或归属不明的接口阻塞。
- **问题 5。** 删除专用测试从独立合成目标及原准备工具离线入口生成 `target.json`、`deploy.json`、准备计划/回执、部署模板计划及合成执行回执；无真实 `aws_deploy_materials/` 目录依赖。两栈 39/39，完整准备关联 13 项（10 项撤回/解除、3 项共享保留），全部合成计划 58 项中 52 已删除、3 已解除、3 已保留。Web 另验 ECS 托管接口；中断续跑、重复执行、外部 ENI 和其他环境保护均通过。CA Secret 恢复等待沿用既有策略，完整合成回执模拟服务端到期。
- **测试与范围。** 专用完整最终回归 28/28，原部署及删除定向回归 178/178，合计 206 项、0 失败。正式命令入口合成执行数据库连接为零。19 份真实部署材料前后 SHA-256 一致，本轮实际 17 个删除相关源文件、专用测试/材料与文档文件改动。保留开工时已有未提交改动、问题 1/2 的处理、历史回执及 T4.3 状态。真实 AWS、数据库连接、云端写入、部署模板和业务代码修改、镜像构建发布、GitHub 提交推送均为零。 [完整专项回归](../outputs/development-delete-review-345/material-acceptance.txt) · [原定向回归](../outputs/development-delete-review-345/legacy-regression.txt) · [文件与范围核对](../outputs/development-delete-review-345/verification-scope.md)。
- **唯一下一步。** 本轮离线工作已通过，真实只读预览及实际云端删除另行授权。继续暂停 T4.3。

<a id="platform-foundation-delete-materials"></a>
#### 平台基础设施删除工具职责收口（脚本已实现、离线验收通过）

- 用户授权以现有部署材料、实际计划和删除工具为基础，完成平台资源撤回及租户依赖预检。本轮开工继续点为本地实现与离线验收，真实 AWS、数据库、发布、提交及部署/业务代码改动均在本轮范围外。T4.3 继续暂停。
- **完成项和复用。** 保留原 CloudFormation 栈与 RDS 删除资源适配、S3/CloudFront 等资产适配、控制库排空、逐项独立核销及操作锁和单次写入意图。新增材料目录入口和短命令，自动绑定准备和部署的创建计划、回执、实际 Original、物理成员及归属；准确预览摘要、执行日志、最终回执均保存到材料目录的 `delete-runs/`。未初始化或部分初始化控制库读取系统目录与实际存在的业务表，已运行环境冻结入口和服务后再次核查。租户栈、数据库、任务、S3 版本和上传及共享设施外部引用进入阻塞流程。
- **39 项覆盖及准备资源。** 实际 `foundation.plan.json` 平台 38 项、Cell 1 项全部在合成正式预览中定位，执行后 39/39 独立回读核销。Web 发布三项、实际运行任务、RDS 备份关联及准备阶段独占 Web 执行角色、内联策略和边界均有离线证据。有准确创建凭证的 CA Secret 可进入七天恢复期。角色 RoleId、边界默认文档/版本和消费者变化阻塞；请求成功回包丢失先回读，重复撤回写入为零。不同账号、区域及域名的合成环境与外部共用资源隔离已验。
- **证据。** 新材料完整回归 25/25、最后 IAM/CA 与边界漂移 6/6（新增 1、重叠 5，共 26 个不同场景通过）；原部署相关回归首次 177/178，唯一失败为本机 OpenSSL 未在 PATH，使用已有 PortableGit OpenSSL 复验 1/1 通过，最终核心定向 135/135 通过。 [逐资源覆盖表与20项场景对照](../outputs/platform-delete-materials/resource-coverage.md) · [新材料最终回归](../outputs/platform-delete-materials/material-regression-final.txt) · [IAM/CA 最终复验](../outputs/platform-delete-materials/iam-secret-final.txt) · [原回归](../outputs/platform-delete-materials/legacy-regression.txt) · [OpenSSL补证](../outputs/platform-delete-materials/legacy-web-retry.txt) · [核心定向复验](../outputs/platform-delete-materials/final-core-regression.txt)。
- **范围对照与剩余项。** 19 份真实材料在末次测试前后 SHA-256 一致，新增或修改均限删除专用 JS、测试、短命令及相关文档。正式部署入口和模板、SaaS 与租户业务代码零修改，AWS 请求、真实数据库连接和云端资源变化、镜像构建发布、GitHub 提交推送派发均为零。当前真实材料中 CA Secret、托管区和证书标为独占复用但缺原创建回执，保留并报告，前两项收费资源若存在按原基准合计 USD 0.90/月；共享 ECR、协调表、AWS 托管 KMS 以及无法确证的历史资源按实际归属保留。已有物理 RDS 处于创建中、失败或无法读取时阻塞到可核验状态。外部共用关联及客户 KMS/历史角色消费者缺证时保留，真实按量费用未知，不宣称停费。 [材料校验前](../outputs/platform-delete-materials/material-hashes-before-final.json) · [校验后](../outputs/platform-delete-materials/material-hashes-after-final.json)
- **最终核对。** [实际改动文件、测试命令和授权范围核对](../outputs/platform-delete-materials/verification-scope.md)；执行手册与主线顶部状态逐字对齐，两栈 39 项合成物理成员终态逐项确认。
- **唯一下一步。** 另行授权后使用真实材料目录与既有 Profile 运行只读预览，核对本次实际创建凭证、租户依赖、保留及待释放费用。真实破坏性操作以对应独立清单另批；T4.3 正式逐库切换继续暂停。

<a id="platform-single-admin-deploy"></a>
#### 单管理员 Profile 部署工具 · 本地实现及离线验收通过

- **完成项。** 四项输入空目录可创建、复用基础设施及独立 Web 执行角色；新平台和 Cell 的 CloudFormation 请求省略 RoleARN，整套删除使用同一目标管理员并绑定独立审批。原真实 v8 计划本地核对为 28 implicit-deny、24 missing-context，全部属于已退役平台服务角色；新版新安装取消该角色的策略、权限边界、逐项模拟与补件。已有栈实际服务角色的物理绑定及必要运行 PassRole 检查保留，历史角色不自动更新或删除。
- **运行和安全。** Web 执行策略严格覆盖实际 CA、数据库及 Stripe 固定 Secret 与必要 KMS 解密；已安装共享角色权限不足时保持原授权并停止，未安装环境可按新准确计划改用专属 Web 执行角色。原 Web 应用、租户运行角色、开通隔离及单租户专用退役身份保持。默认托管 RDS 的原批准计划能够在物理密钥首次出现、执行回包丢失后续跑。阻塞预览退出非零、缺失 target.json 给出实际前置问题，限流及结果不明按原计划回读。保持并发锁、批准隔离及共享资源保护。
- **证据。** 准备 58 项、部署删除 110 项、可移植性 13 项；双环境三单开通兼容 1 项、单租户退役 12 项；定向复验 4+42+5 项。合计 245 次通过、0 失败（含重叠复验），本地 AWS、HTTP 和数据库替身，实际 Web/Node.js/TLS 的离线兼容。 [命令、逐项结果、修改清单及证据](../outputs/platform-single-admin-deploy/verification.md)
- **范围和费用。** 本次 14 个真实材料文件逐项 SHA-256 一致，应用、租户前后端及镜像未改。AWS 请求、IAM 变更、真实数据库连接、GitHub、部署及资源删除均为零。完整复用新增固定 USD 0/月，新公有区与 CA USD 0.90/月，原既有区／CA USD 0.90/月及按量、后续平台运行费分开计算。管理员身份由操作者预先授权；外部 DNS、发布和独立数据库凭据仍按原要求。
- **唯一下一步。** 停在离线交付。真实 v9 只读预览、准备实际执行及正式部署和整套删除分别待对应授权。T4.3 正式切换继续暂停。

<a id="foundation-prepare-managed-reuse"></a>
#### 平台基础资源复用与费用策略调整 · 本地实现及离线验收通过

- **现行兼容检查点（本地实现及离线验收通过）。** 用户明确继续独立部署工具的资源复用与费用策略，以本地实现和正式命令离线验收为唯一交付。正式准备 57 项、部署删除 110 项、双环境正式入口 12 项通过，合计 179 项通过、0 失败。模拟完整复用新增固定 USD 0/月，全新区和 CA 新增 USD 0.90/月。14 个真实材料文件逐项摘要一致；AWS 请求（含只读预览）、IAM 变更、数据库、GitHub、镜像、部署和应用与租户代码改动均为零。T4.2 历史阶段已收尾，T4.3 正式切换继续暂停。[验收证据、费用和范围核对](../outputs/platform-foundation-legacy-iam/offline-acceptance.md)
- **本地兼容与加密修正已完成。** 历史未标记协调表须有准确 TableId 和独立云端环境归属证据；仅有历史本地文件时停止。固定历史角色实际信任摘要，保留已有可信限制；已退役环境中缺失的 Cell 专属角色单列待创建。共享角色的 IAM 模拟按适用资源类型、实际区域和条件生成只供审核的差异，显式拒绝、边界或组织策略限制、无法判定的上下文仍阻塞。新建及工具独占角色沿用原已核验的单内联策略容量及边界，避免为生成候选额外创建托管策略。默认 RDS 密钥先查别名清册，仅对已绑定的物理 KeyId 执行 DescribeKey，未生成时只登记原生默认加密，避免预览触发 AWS 托管密钥的首次创建。前置准备 57 项、部署和删除 110 项及双环境正式命令 12 项离线通过。
- **此前 v7 真实只读记录（历史）。** 已恢复旧环境名称与实际协调表、原平台和 Web 受限信任角色，合计十项可复用，Cell 专属角色待建。预览固定新增 USD 0/月、已有区和 CA USD 0.90/月。该版旧 IAM 模板存在不适用的动作／资源组合以及模拟缺失上下文，其候选不能作为新版权限审批或执行依据。完整回执保留于 [v7 预览](../outputs/platform-foundation-legacy-iam/live-preview.json)，本轮未重发任何 AWS 操作。

- **真实只读预览已完成，准备执行仍受阻。** 2026-12-17 本机 10:08 至 10:15（UTC−05:00），固定 `techlong-sandbox-user`，账号 `402010193138`、`ca-central-1`、用户 `techlong-sandbox-dev`。根目录现有 v5 预览经新版读取，在历史协调表无标签处返回 `FOUNDATION_BOOTSTRAP_LEGACY_COORDINATION_UNCONFIRMED`。随后复用现有 `aws_deploy_materials/delete/target.json` 物理引用，独立核对协调表 `25c47a76-b0f5-4602-a2f3-1ddaffad95f4` 与 12 月 1 日实际创建回读一致，形成隔离 v6 预览 `ae20595dbd80cf870401eb9c6814c20e2869f20524cc1c234115f908ca06d090`。原材料未变。
- **实际复用及费用。** Route 53 公有区 `Z021631824OJUNUEZBZZ7` 已委派，ACM `97b2c1ea-a167-4d55-9690-e0ffbe5d79ea` 已签发；原公开 CA 固定版本及官方 SHA-256 一致，原 VPC 与网关、协调表、含镜像的 ECR、`alias/aws/rds` 全部复用，共 8 项。两区四子网规划通过。拟独立新增 Cell 执行角色及边界均无固定月费。按原费率，本次基础准备预计新增固定 USD 0/月，既有区和 CA 仍 USD 0.90/月，按量及后续 ECS、ALB、RDS 运行费用另计；原控制 RDS 实例已查无。没有读取实际账单。
- **真实 IAM 缺项。** 现有平台和 Web 角色信任含对应账号及服务来源限制，但新版等值校验返回两项 `FOUNDATION_IAM_TRUST`。同一候选模板独立权限模拟 42/42 次返回，平台角色有 248 个动作/资源组合未满足（82 种动作）；Web 基础权限四项评估通过，执行用户的 PassRole 模拟通过。新 Cell 角色和边界仍为待创建，未执行。应先本地适配历史受限信任，按本次精确差异审定平台最小权限补件，生成可审核的新版预览。
- **真实范围及证据。** 实际 AWS 请求仅只读元数据、匹配的公开 CA 校验及 IAM 权限模拟，原材料 13 个 SHA-256 均一致，根目录 v5 保留，原与隔离目录均无本批写入 journal 或准备完成回执。实际资源创建删除、IAM 写入、真实数据库、GitHub、发布和部署均为零。T4.3 正式切换继续暂停。[真实预览、逐项物理回读与费用](../outputs/platform-foundation-managed-reuse/sandbox-existing-materials-preview/live-preview-summary.md) · [IAM 精确差异](../outputs/platform-foundation-managed-reuse/sandbox-existing-materials-preview/legacy-role-permissions.json)

- **交付与范围。** 用户确认仅调整部署工具、模板、测试与文档，使用离线替身。优先 AWS 托管 RDS 密钥，复用可证明归属的历史环境、DNS、ACM 与 RDS CA。真实材料、应用、镜像及历史记录保留，T4.3 正式切换暂停。
- **准备检查点。** 延续历史 `alias/aws/rds`，新版预览对目标账号、区域、用途和状态进行核验，首次尚无别名时记录 RDS 原生默认加密，模板保持存储加密。旧环境由两项域名、区域、历史区 CallerReference、CA 归属标签和证书绑定共同识别，进一步读取表、仓库、VPC、角色及在用栈绑定。正式 npm 离线入口已通过历史命名复用、共享父区和改名 CA 回归。新建基础固定费用由历史 USD 1.90 调整到 USD 0.90/月；完整复用新增 USD 0/月，已有费用按原基准单列。
- **最终证据。** 前置准备 43 项最终通过，配置、网络、模板、部署及删除的既有定向回归 122 项通过，首次原生加密与删除复验 2 项、正式安装／更新复验 4 项、权限复验 2 项及密钥错误诊断 1 项均通过。可移植性整套原 41 项通过、1 项 Web 子进程租户 TLS 材料失败，使用本机已有的 Windows 原生 OpenSSL 路径复验成功，两环境各 3 单动态开通均为模拟。旧 DNS 查询数断言因增加合法父区发现调整，云端适配 5 项复验通过。无未通过的本轮验收项，各命令存在覆盖重叠，按日志分别记数。[完整命令、费用、结果及证据](../outputs/platform-foundation-managed-reuse/verification.md)
- **范围及外部待办。** 真实材料 13 个文件 SHA-256 均一致；实际 AWS 账户请求、IAM、真实数据库、资源创建删除、GitHub、镜像构建发布和真实开通均为 0。应用、租户后端、Dockerfile、运行接口和环境变量保持原样。旧环境识别证据为合成资源与实际 CLI 替身，真实标签、DNS 委派、权限及资源状态待现场核对；若无法证明归属，预览明确列出冲突。本轮未处理历史独占协调表、客户管理密钥和 IAM 的最终退役时序。T4.3 正式切换暂停。
- **唯一下一步。** 本轮停在离线交付。若用户另行批准真实只读操作，使用原材料和固定 Profile 运行新版 v8 `foundation:prepare` 预览，按实际差异重新生成准确审批记录。既往 v6/v7 预览只供追溯。IAM 变更、`foundation:prepare --apply`、部署与真实数据切换均需另行授权。

<a id="foundation-prepare-four-inputs"></a>
#### 平台首次安装四项输入与统一准备 · 进行中

- **交付与范围。** 从 Profile、区域、平台域名及租户域名后缀生成材料，统一预览网络、协调表、ECR、IAM、KMS、DNS、证书和区域 CA。沿用授权、原计划、独立回读和归属保护。保留真实材料和历史，所有真实 AWS、数据库、GitHub 和部署操作为零。
- **已完成。** 正式 npm 入口接受不存在的材料目录或部分配置。按 STS 实际身份含 Assumed Role 路径派生稳定资源名，统一准备协调表、私有 ECR、RDS KMS 和别名、三项角色及权限边界与既有网络、DNS、证书、CA。模拟权限不足时一次列出准确缺项。原计划续跑、失效表／密钥引用恢复、外部 DNS 待验证、旧目标回填备份、两套账号区域及部署 RoleId 核对通过。镜像为空不阻碍基础设施准备；发布和租户开通仍独立。
- **证据。** 最终准备及配置 62 项、正式安装／更新／删除 6 项、既有部署与删除 82 项，合计 150 项通过、0 项失败。新建且为空、尚未配置发布的私有 ECR 在统一删除预览中进入发布冻结，并从实际 CLI 按依赖删除后核对其他环境和共享资源原样保留。真实材料 12 个文件 SHA-256 保持一致。费用新增基准 USD 1.90/月，按量项另列。[修改清单、准确命令和日志](../outputs/platform-foundation-four-inputs/verification.md)
- **剩余与唯一下一步。** 协调表作为操作锁和意图账本仍留存，KMS、别名因备份及加密数据依赖留存，执行角色及权限边界因消费者核验留存。尚缺上述独占基础资源在依赖满足后的自动最终退役路径。当前仍为进行中，唯一下一步是本地补齐并复验这些最终退役时序与保护；真实操作均待另批，T4.3 继续暂停。

<a id="foundation-prepare-network-planning"></a>
#### 平台前置网络自动规划 · 已实现并通过离线验收

- **交付与范围。** 在现有准备入口规划标准可用区、VPC CIDR 和专用应用／RDS 子网，按同一份准确预览执行与回填。保留真实材料、历史回执和 T4.3 暂停。本地代码、模板、文档及合成 AWS 替身验收，真实云端操作为零。
- **网络检查点。** 新增自动规划器，沿用 CIDR 校验、VPC／互联网网关准备、计划摘要和写入 journal。正式 npm 入口支持省略整个网络、六项为空、部分配置、保留范围、失效 ID 恢复及第二区域，自动避开主／附加／对等／路由网段，优先 `/16`，容量许可时尝试 `/17` 至 `/24`。同一预览固定两区四子网，竞争 VPC 出现在首次写入交接、可用区失效、网段被占用时模拟写入均为 0。准备及网络模板回归 75 项通过。同一原摘要重复执行及受阻费用复验通过。 [准备回归](../outputs/platform-foundation-auto-network/verified-preparation.tap) · [原计划重复](../outputs/platform-foundation-auto-network/approved-network-repeat.tap)
- **部署及删除。** 正式 `foundation:config` 和部署预览使用实际准备回填数据，模板按批准 CIDR 规划四段子网，已有附加 CIDR 中的外部子网保持，主路由表和两项 Gateway Endpoint 职责原样沿用。第二账号正式模拟安装、更新和同版重复通过。独占 VPC／网关使用准备回执及现网依赖验证删除，共享网络保留，批准后出现外部引用时模拟写入为 0。8 项正式可移植性回归和 82 项既有部署删除回归通过。 [验收命令和证据](../outputs/platform-foundation-auto-network/verification.md)
- **最终范围与唯一下一步。** 165 项定向回归及另外 4 次复验均通过，0 失败。真实材料 9 个文件的 SHA-256 保持一致。AWS、真实数据库连接、资源创建删除、GitHub 推送及真实部署均为零。新增网络固定费用 USD 0/月，公网 IPv4 与流量费用仍按用量计。唯一下一步是获批后使用真实材料执行新版 `foundation:prepare` 只读预览。T4.3 继续暂停。

<a id="tenant-opening-ecs-task-pagination"></a>
#### ECS 任务分页及租户 TLS 证书恢复修复，离线验收通过

- **修复前。** 101 和 301 条停止任务均在第 1 页返回 `TENANT_MANAGEMENT_TLS_AWS_TASKS`，详情批次、证书生成、Secret 暂存、角色改动、工作负载更新和管理探测均为 0。上轮 430 次通过保留为历史证据。 [修复前 TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/pagination-before.tap)
- **已实现。** 轮换按 RUNNING 和 STOPPED 分开完整分页，单页和单批最多 100 条。每个选择器最多 20 页和 2,000 条。独立详情回读逐批核对归属与请求集合，发现重复、跨状态冲突或就绪期间清单不一致时停止。Web 私网探测亦支持短页，活动副本总上限保持 16。 [共享清单读取](../ops/platform-hosting-v1/first-open-ecs-task-list.ts) · [轮换入口](../ops/platform-hosting-v1/tenant-management-tls-aws.ts)
- **本轮证据。** 冻结 2,694 个源码及测试文件，测试前后 SHA-256 一致。19 组共 490 次通过、0 失败、0 跳过、0 取消，组间覆盖可重叠。四个原 P0、R01–R15、七个错误 DDL 均重验。TLS 和分页专项 97 项通过，Web、权限及实际 HTTPS 专项 47 项通过。加拿大和爱尔兰在各自同一 Web 宿主上各开通三单。B 轮换分别读取 101、301 条历史，每次完整读 2／4 页及 2／4 批，两环境各核对 23 次。管理请求均为 503、200、200，生成、暂存、扩权、更新和收窄各 1 次。 [逐项验收](saas-platform-deployment-tenant-opening-separation-change.md#separation-ecs-task-pagination) · [双环境 TAP](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/dual-native.tap) · [命令、时间、计数与文件摘要](../outputs/platform-tenant-opening-separation/section8-ecs-task-pagination/verified-final/acceptance-receipt.json)
- **范围核对。** 本机 Node.js Web、开通子进程、TLS 握手及正式租户管理路由实际运行。AWS、Stripe、数据库及私网寻址使用本地替身。真实调用、数据库连接及启停、临时库、GitHub 操作、镜像构建发布及真实租户操作均为 0。用户现有 `target.json` 测试前后摘要一致。新增常驻资源和固定月费均为 0。
- **剩余项与唯一下一步。** 唯一继续点为离线验收交付。真实启用须另行授权，T4.3 正式切换继续暂停。

<a id="tenant-opening-tls-recovery-readiness"></a>
#### P1 租户证书过期恢复与新任务实际就绪核验补充修正，离线验收通过

- **修复前回执。** 零运行、准确旧版本已停止、启动反复失败、暂存后退出和临时放开权限期间到期五条新反例暴露了旧实现的阻塞。新任务健康未知、健康缺失或管理入口不可用时，旧实现都返回了 `ALREADY_READY`，未做管理探测就收窄了权限。 [旧任务](../outputs/platform-tenant-opening-separation/section8-p1-1-old-roster-before.tap) · [新任务](../outputs/platform-tenant-opening-separation/section8-p1-candidate-before.tap)
- **完成项。** 正式轮换核对原栈、服务、旧固定版本及执行角色。准确的旧任务全退出、原版本重启循环或中途到期时允许按原计划恢复。写入前由 Web 验证当前租户仍有效及无冲突作业。新任务及容器的明确健康、排空、签名 TLS 9443 实际读回和最终角色权限读回共同决定成功。健康未知、缺失或管理核验失败返回 `PENDING`，响应不明返回 `UNCONFIRMED`。再次执行 `ALREADY_READY` 也重新检查实际接口。 [正式轮换](../ops/platform-hosting-v1/tenant-management-tls-aws.ts) · [Web 核验](../ops/platform-hosting-v1/tenant-management-tls-probe-web.ts) · [真实 TLS 定向验收](../outputs/platform-tenant-opening-separation/section8-p1-readiness-real-probe-final.tap)
- **证据。** 19 组共 430 次通过、0 失败、0 跳过，组间覆盖可重叠。四个原 P0、R01–R15、P2 七组错误 DDL 均重验。两环境各一次平台部署，在同一个持续 Web 进程内完成 A、B、C 三单。每环境 B 恢复的生成、暂存和工作负载更新各 1，角色扩权和收窄各 1，管理接口实测 503、200、200。C 保持可用，越权及其他租户、共享资源写入均为 0。正式 Web SSR 构建和回环授权冒烟通过。定向 TypeScript 检查无诊断，整仓默认堆内存检查到上限。 [逐项结果](saas-platform-deployment-tenant-opening-separation-change.md#separation-p1-tls-recovery-readiness) · [命令、次数及文件摘要](../outputs/platform-tenant-opening-separation/section8-p1-readiness-acceptance-receipt.json) · [双环境记录](../outputs/platform-tenant-opening-separation/section8-expiry-management-dual-source-guard.tap)
- **范围核对。** 真实本机 Web、Node.js 子进程和 HTTPS 握手。AWS、数据库、Stripe 和 VPC 寻址使用本地替身。真实 AWS 调用、数据库连接或启停、临时数据库、GitHub 操作、镜像发布及客户开通均为 0。真实 `target.json` 摘要一致，新增常驻资源和固定月费均为 0。
- **剩余项与唯一下一步。** 本轮停在离线验收完成点。实际启用需另批现有 Web 发布和按单限定的 CloudFormation 事件读取权限。T4.3 正式切换继续暂停。

<a id="foundation-prepare-vpc-igw"></a>
#### 平台部署前置网络准备 · 已实现并通过离线验收

- **本轮交付。** 在现有 `foundation:prepare` 中发现或创建 VPC 及其互联网网关，回填目标配置，并接入部署预检及整套删除的归属核对。保留已有历史回执及 T4.3 暂停状态。
- **准备与部署检查点。** 复用目标校验、身份门禁、预览摘要、写入 journal、配置生成及部署网络预检。新增 VPC／网关独立回读、失效 ID 恢复、DNS 属性、已有子网冲突判断及准备回执。正式 `foundation:prepare` 和原域名／CA 替身用例 25 项通过，配置与回执用例 20 项通过。实际 `foundation:config` 生成的配置通过 `deploy.mjs plan`，预览只为专用应用路由表创建 Gateway Endpoint 关联，主路由表未变。第二套账号、区域、CIDR 使用同一套工具通过。 [准备入口](../outputs/platform-foundation-network-20261216/prepare-network.tap) · [配置和回执](../outputs/platform-foundation-network-20261216/config-and-receipt.tap)
- **删除检查点。** 复用整套删除的计划审批、依赖排序、单次写入和终态回读。在首次写前复核 VPC、网关物理归属和实际依赖，共享 VPC 连同其网关保留。加入异环境子网、RDS 子网组和私有 DNS 后，模拟删除 `apply` 写入为 0。移除合成冲突后，先清理栈，再按解除网关、删除网关、删除 VPC 的次序执行并回读查无。同环境之外的资源保持原值，历史边缘资源删除入口回归通过。
- **最终验收。** 正式可移植性命令入口 9 项、既有部署和删除回归 86 项通过。四组共 140 项通过、0 项失败。AWS、数据库和网站回读均由本地替身提供。真实材料目录 8 个文件的原始 SHA-256 均相同。新增网络固定费用为 USD 0/月，公网 IPv4 和传输照原口径计费。 [测试命令和证据](../outputs/platform-foundation-network-20261216/verification.md)
- **范围与唯一下一步。** 本轮实际 AWS 调用、数据库连接、GitHub 推送、部署和资源删除均为零。唯一下一步是获批后使用真实材料执行新版 `foundation:prepare` 只读预览。T4.3 继续暂停。

<a id="tenant-opening-lifecycle-separation"></a>
#### 平台部署与租户开通生命周期分离的历史验收记录

此前登记“离线验收通过”。现行结论见[第 1–7 节本地复核](#tenant-opening-separation-local-audit)。以下保留原回执及当时的继续点。

- **配置、审批和时限。** 继续复用 `foundation:prepare`、`foundation:config`、`deploy.mjs` 和 `delete-platform.mjs`。正式校验移除逐单数组和八单上限，改由 Web 使用环境级安装绑定。付款提供 `jobId` 和 `workspaceId`，审批事务冻结 `scope`，失败清理取环境策略与权限证据。`0017` 存储环境、快照和摘要，`0018` 添加租户支付的固定版本授权引用。未决旧执行阻止升级，历史执行仍可查且不会因升级再启动。旧迁移文件及校验和保留。 [实施依据](saas-platform-deployment-tenant-opening-separation-change.md) · [0017](../db/postgres-migrations/0017_first_open_approval_snapshots.sql) · [0018](../db/postgres-migrations/0018_tenant_payment_authorizations.sql)
- **按单准备和清册。** `persistence` 取共享桶、确定性前缀及本单媒体角色独立回读，`payment` 使用获批的测试支付 Secret，或读取正式环境与工作区的租户授权。IAM 候选适配 `process-lease/v1` 并按本单收紧 STS 与 CloudFormation 权限。整套删除发现动态工作负载栈、媒体栈和执行角色栈时先核实物理归属，待退役或归属不明时在首次删除前停止。 [媒体与执行角色](../ops/platform-hosting-v1/first-open-tenant-media.ts) · [删除盘点](../ops/platform-hosting-deploy-v1/platform-delete-tenant-stacks.mjs)
- **完成的离线检查。** 两区域各用一个持续运行的本机 Web 从零笔合成付款开始，动态登记三单，各启动三个真实子进程，按单领取、配置、核验和激活回读。两套环境各模拟三个独立数据库、ECS 服务和运行 Secret，实际生成三个独立 TLS 身份，各使用一个共享桶和三个不同前缀。真实本机 TLS 1.3 校验管理域名和证书指纹，AWS、数据库、Stripe 与公网买家入口使用替身。Sandbox 模拟环境第九单在同一 Web PID 下通过。运行时复跑 181 项通过、1 项历史流程跳过，可移植性与删除整组 48 项通过，媒体及 IAM 18 项通过，租户后端 TLS 与 JWT 7 项通过，各组 0 失败。 [逐项证据与命令](../outputs/platform-tenant-opening-separation/verification.md)
- **前次检查点。** 当时正式 CLI 的零订单环境和控制库准备可生成并独立回读，启用开通的 Web 预览以 `PLATFORM_PERMANENT_TENANT_EXECUTION_INJECTION_UNVERIFIED` 在首次发布写入前停止。当时尚缺租户专属执行角色接线、正式租户收款授权写入、单租户退役和连贯双环境验收。 [前次 CLI 回执](../outputs/platform-tenant-opening-separation/control-cli.log)
- **范围。** AWS、Stripe 实连、真实数据库连接及启停、GitHub 推送及派发、镜像发布、云资源创建或删除和真实开通均为零。真实 `target.json` 摘要保持原值。T4.2 保留收尾记录，T4.3 正式切换暂停。
- **前次继续点。** 当时需补齐并离线验收正式按单资源授权闭环，再从正式 CLI 的零订单安装贯通两环境各三单，复核配置、平台栈、Web 任务定义、镜像和 Web PID 的前后证据。

##### 按单授权闭环续作

- **角色和版本。** 租户独立 ECS 执行角色接到开通子进程、任务定义、Management、Inspector 和私网目标。按本单固定 Secret 版本登记物理 RoleId、所属栈及边界证据。正式 Web 计划复核托管策略版本和角色信任，有漂移即在首次发布写入前停止。TLS 轮换先建立同一 Secret 的双版本授权，验证新任务及旧任务排空后才收窄，回退沿同一机制。长租户域名由精确 DNS SAN 匹配。 [账号角色及轮换证据](../outputs/platform-tenant-opening-separation/continuation-authority.log)
- **付款与退役。** `0019` 为正式工作区所有者加入固定租户收款版本的受限登记和撤销，用可信账号凭据管理端的标签核对租户和版本。`0020` 为单租户退役加有批准摘要的控制库锁定及防重建记录。现有环境的控制库可只补这两个迁移。单租户删除复核当前任务、固定 Secret、独占逻辑库和租户 S3 前缀，覆盖同一 Secret 完成轮换后的核销。Secret 使用七天恢复窗口。 [控制库 CLI](../outputs/platform-tenant-opening-separation/continuation-control-cli.log) · [退役测试](../outputs/platform-tenant-opening-separation/tenant-retirement-next.log)
- **连续验收。** 两套环境使用相同的平台镜像摘要及相同的租户镜像摘要。每个环境的正式 CLI 完成一次基础设施安装和一次 Web 发布，再以实际任务绑定启动本机 Web。两边各新增三笔合成付款、审批、单次领取和激活回读。平台与 Cell 栈、Web 任务定义、目标材料原始 SHA-256、固定镜像、Web PID 前后一致，新增平台部署写入为零，再次生成计划为 `noop`。Sandbox 模拟环境的第九单在同一 PID 激活。Web、子进程和 TLS 握手实际运行，AWS、Stripe、数据库和公网入口由本地替身提供。 [双环境 CLI 与 Web 证据](../outputs/platform-tenant-opening-separation/continuation-formal-web.log) · [验收清单与命令](../outputs/platform-tenant-opening-separation/continuation-verification.md)
- **范围与剩余项。** 用户真实目标配置原始 SHA-256 保持不变。本轮实际 AWS、Stripe、数据库、GitHub、镜像发布、现场开通和退役操作均为零，新增实际云费用为 USD 0。真实启用需要另审环境 IAM 和部署范围。正式收款需已有可信凭据管理端授权。真实退役需已批准的清理身份和对精确逻辑库及租户角色获权的私网 DBA 会话。
- **真实只读预检的本地准备。** 唯一现有目标材料 `aws_deploy_materials/target.json` 指向 Sandbox `402010193138 / ca-central-1`、身份 `techlong-sandbox-dev`，本机可见 `techlong-sandbox-user` Profile。材料仍为 `install`，缺公有托管区 ID、ACM 证书 ARN、RDS CA Secret ARN 和版本。控制库绑定与就绪回执、固定发布及首开配置尚未提供。正式配置生成器的本地 `--read-scope` 返回 `PLATFORM_TARGET_DOMAIN_OR_EDGE`，AWS 请求为零。旧基础设施预览保留，当前 `foundation:prepare` 可能读取特定公共 CA Secret 的值，因此下面先限定为元数据核对。
  - **已批准范围。** `techlong-sandbox-user` 仅用于该 Sandbox，共最多 19 个 AWS 请求，每项不自动重试。STS `GetCallerIdentity` 1 次，先核对账号及用户。CloudFormation `DescribeStacks` 各 1 次，仅限 `techlong-sandbox-platform-hosting-v1` 和 `techlong-sandbox-cell-sandbox-1`。RDS `DescribeDBInstances` 1 次，仅限 `techlong-sandbox-control-pg16`。DynamoDB `DescribeTable` 1 次，仅限 `techlong-platform-operation-coordination`。IAM `GetRole` 各 1 次，仅限 `TechlongSandboxPlatformStackExecutionRole`、`TechlongSandboxPlatformWebExecutionRole`、`TechlongSandboxT42PlatformEcrPublisherRole`。ECR `DescribeRepositories` 1 次，仅限 `techlong-sandbox-platform-web`。Route 53 定向公有区查找 1 次，只在 `sandbox.techlong.cloud` 有唯一匹配时再分别用 `GetHostedZone` 和 `ListTagsForResource` 核对 1 次。ACM 已签发及待验证证书列表 1 次，最多对 5 张可能覆盖 `console.sandbox.techlong.cloud` 与 `*.sandbox.techlong.cloud` 的证书分别执行一次 `DescribeCertificate`。Secrets Manager `DescribeSecret` 1 次，仅限 `techlong-sandbox/foundation/rds-ca`。
  - **停止条件。** STS 身份不符即停止后续请求。列表不完整、匹配不唯一、对象不存在或缺权时记录具体缺项，其余独立查询仍可完成。只保留与目标相关的归属、状态和版本元数据。批准范围不包含 Secret 值、数据库连接、GitHub 或 AWS 写入。
- **真实元数据回执。** 身份匹配 `402010193138` 的 `techlong-sandbox-dev`，区域 `ca-central-1`。共发起 12／19 次，7 次返回观察结果、5 次直接返回指定对象不存在、其他错误 0。公有区和证书均无匹配，随之跳过两项托管区详情和最多五项证书详情。该批已结束。 [脱敏请求与回执](../outputs/platform-tenant-opening-separation/sandbox-metadata-approved-preflight.jsonl)
  - **现存对象。** 协调表 `ACTIVE`，TableId 与材料一致。CloudFormation 执行角色和 Web 执行角色存在，观察到各自的服务信任。平台 ECR 仓库存在且标签不可变。角色有效权限和当前镜像摘要未包含在本批核对。
  - **新安装缺项。** 指定的平台栈、Cell 栈、控制 RDS 实例、ECR 发布角色和 RDS CA Secret 不存在。`sandbox.techlong.cloud` 无匹配公有托管区，ACM 未见匹配候选。指定控制库就绪条件未达到，当前材料缺少固定发布和首开绑定，正式部署计划尚未生成。真实目标文件摘要保持不变。实际 AWS 写入、Secret 值读取、数据库连接和 GitHub 操作为零。
- **当时的唯一下一步。** 按 Sandbox 新安装整理缺失基础资源和 ECR 发布角色的准备清单，供审批。T4.2 保留历史收尾，T4.3 正式切换继续暂停。

<a id="sandbox-install-preparation-review"></a>
##### Sandbox 新安装准备清单待审批

- **目标与完成项。** `402010193138 / ca-central-1 / aws-sandbox-ca-central-1`，使用 `techlong-sandbox-user` 核对准确 IAM 用户及物理 ID。依据上一批元数据，列出 `sandbox.techlong.cloud.` 公有托管区、平台和租户域名 ACM 证书、公开 RDS CA Secret，以及显式锁定的 `TechlongSandboxT42PlatformEcrPublisherRole`。复用现有 `foundation:prepare`、目标校验器和 ECR 策略生成器。基础部分及角色锁定候选分别最多 5 次与 2 次写入，待后续审批。父区 NS 委派需获权管理者用实际四个 NS 处理。新增基础月费估算 USD 0.90，另计请求等用量。 [审批清单](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-review.md)
- **证据与范围。** 本地校验新安装目标、历史回执及平台仓库绑定，生成准确的初始 Deny 信任和最小内联策略。基础准备、云端适配和 ECR 发布校验的离线回归共 25 项通过、0 项失败。真实目标和隔离副本 SHA-256 一致。审批清单 SHA-256 `eadbfab56e7c31dee59663c2bf943eca3880c2e5834c7f1c4a24de525d967092`。本次 AWS 账户调用、AWS 写入、GitHub 请求、真实库连接、镜像发布和部署均为零。上一批 12／19 次读取已结案。 [范围与策略 JSON](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-candidate.json) · [离线回归](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-local.tap) · [原回执](../outputs/platform-tenant-opening-separation/sandbox-metadata-approved-preflight.jsonl)
- **剩余项。** 待批范围为最多 7 次 AWS 服务定向只读，另含公开 CA 下载和父子域 NS 查询。旧范围未用次数不续用。仍缺本轮现场预览和 OIDC provider 回读、父区 DNS 控制和委派信息、固定发布及控制库就绪证据。后续准备写入、发布角色信任启用、镜像发布、基础设施及 Web 部署各按实际范围审批。
- **当时的继续点。** 获批后，在隔离材料目录执行 Sandbox 基础资源的限额只读预览及平台 ECR 仓库、锁定发布角色和 OIDC 定向预检，回填实际计划与摘要。 [审批清单](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-review.md)

<a id="sandbox-install-preparation-live-preview"></a>
##### Sandbox 新安装真实只读预览已完成

- **实际执行及范围。** 用户批准 `eadbfab56e7c31dee59663c2bf943eca3880c2e5834c7f1c4a24de525d967092` 的预览范围，刷新同一 Profile 后，2026-12-15 本机 22:19:41–22:19:45（UTC−05:00）核对 Sandbox `402010193138 / ca-central-1` 的用户 ARN 和物理 ID。实际发起 7／7 次，4 次返回查询结果、3 次返回准确对象不存在。限额入口本地验证拒绝额外 Secret 值、错资源、错区域和重复请求，模拟 4 次基础读取生成原生 v2 计划。现网写入、Secret 值读取、GitHub 请求、实库连接、镜像发布和部署均为零。真实 `target.json` 与副本的原始摘要一致。 [脱敏执行日志](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-live-preview.jsonl)
- **基础资源预览。** 在隔离目录生成原生 `foundation:prepare` v2，绑定 `techlong-sandbox-user`。计划批准摘要 `c82ee2648749cff81b4e525bcd55ae43770cacb031b89cfc1d87dc8dc5c338f3`。发现问题 0 项，计划创建 `sandbox.techlong.cloud.` 公有托管区、一张覆盖平台及租户通配符的 ACM 公共证书，以及 `techlong-sandbox/foundation/rds-ca` 公开 CA Secret。CA HTTPS 下载一次，4,604 字节与固定 SHA-256 一致。基础预计新增 USD 0.90/月，另计请求用量。 [原生计划](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-materials/foundation-prepare.plan.json)
- **发布和委派缺项。** 平台 ECR 仓库准确匹配且为 `IMMUTABLE`。平台发布角色和 `arn:aws:iam::402010193138:oidc-provider/token.actions.githubusercontent.com` 均返回 `NoSuchEntity`。创建 provider 需要新的批准，发布角色继续阻塞，基础准备可独立推进。已各做一次公开 NS 查询，父域返回 `dns1.registrar-servers.com` 和 `dns2.registrar-servers.com`，子域返回 `SERVFAIL`，现行委派仍未确认。父域管理授权和待新增的四个 NS 须按实际托管区核实。固定镜像及控制库就绪仍是后续 Web 部署前置条件。 [公开读证](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-public-result.json)
- **当时的继续点。** 将已生成的基础准备计划和新增 OIDC provider 补件合并为一份待批清单，分别标明可独立执行的基础准备与发布角色的前置条件。 [审查回填](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-review.md#现场预览结果)

<a id="sandbox-foundation-oidc-apply-review"></a>
##### Sandbox 基础准备与 GitHub OIDC 合并清单待审批

- **完成项与目标。** 为 `402010193138 / ca-central-1 / aws-sandbox-ca-central-1` 生成合并清单，固定 `techlong-sandbox-user`、原生计划、实际回执、隔离材料与已核验 CA。合并清单 SHA-256 `40b51fa33cfe5d175fe7db9d013a7e3bf23e7ec3371ae5bae3fdf7e1817ad083`。本机离线校验输入摘要、身份、两部分的 API 明细和上限。AWS 账户请求、云写入、GitHub 账户操作、数据库和发布均为零。 [审批清单](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-apply-review.md) · [准确范围 JSON](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-apply-review.json)
- **待批范围。** 一次共用 STS，A `foundation:prepare` 最多 5 写、38 读，含一次仅对本次创建确认的公开 CA 固定版本值读取。A 停在子区委派交接和证书签发等待前。B 最多 1 写、6 读，创建前按准确 ARN 回读并完整检查现有角色信任，创建后按 ARN 回读。旧角色信任可能继续引用同一发行者，发现可恢复的 Allow 或无法判定的信任时暂停 B。A 独立。两部分共最多 6 写、45 读，另有子域 NS 查询最多 5 次。基础月费估算 USD 0.90，另计用量。 [范围及费用](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-apply-review.md#时序停止与费用)
- **剩余项。** 待用户批准与执行时身份、事实新鲜度和精确限额复核。保留请求上限和两部分的物理回执。父区委派、ACM 签发终态、平台发布角色及信任启用、固定发布及控制库就绪在各自条件齐备后继续。现有 ECR 仓库保留。 [上一批现场读证](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-live-preview.jsonl)
- **当时的继续点。** 获批后按同一清单执行并分别回读 A 基础准备与 B GitHub OIDC provider。B 未通过现有角色信任核对时只暂停 B，父区委派与发布角色留待后续。 [审批清单](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-apply-review.md)

<a id="sandbox-foundation-oidc-applied"></a>
##### Sandbox 基础准备与 GitHub OIDC 合并清单已执行

- **批准与范围。** 用户批准 `40b51fa33cfe5d175fe7db9d013a7e3bf23e7ec3371ae5bae3fdf7e1817ad083` 并刷新 `techlong-sandbox-user`。2026-12-15 本机 22:50:37–22:51:22（UTC−05:00），首次 STS 匹配 Sandbox 用户和物理 ID。实际 AWS 读取 28／45，写入 6／6 且均获确认。A 读 24、写 5，B 读 3、写 1，共用 STS 1。独立公开 NS 查询 4／5。公开 CA 固定版本值读取 1 次，其余 Secret 值、父区写入、角色或角色信任变更、GitHub 与 ECR 操作、数据库连接及部署均为零。模拟全链和越界拦截先于真实执行通过。 [真实执行日志](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-live-apply.jsonl) · [离线验证](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-apply-offline.json)
- **A 基础准备已交接，签发待完成。** Route 53 公有子区 `Z021631824OJUNUEZBZZ7` 的归属及四个 NS 已核对。ACM 证书 `97b2c1ea-a167-4d55-9690-e0ffbe5d79ea` 为 `PENDING_VALIDATION`，变更 `/change/C041445219VGZPG5219CG` 的两条 CNAME 已逐条读回。公开 CA Secret `techlong-sandbox/foundation/rds-ca-lS74ho` 的初始版本、归属和 SHA-256 已校验，版本见实物回执。原生入口返回 `FOUNDATION_PREPARE_WAITING_FOR_DNS_OR_ACM`，同次计划和日志保留。原 `target.json` 和隔离副本摘要一致，待委派与签发终态才能回填。当前新建资源的基础月费估算 USD 0.90，另计用量。 [实物及 NS 回执](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-live-apply-result.json)
- **B GitHub OIDC 已独立回读。** 一页共核对 10 个角色，可能因恢复该 provider 生效的角色信任匹配数为零。一次创建 `arn:aws:iam::402010193138:oidc-provider/token.actions.githubusercontent.com`，按同 ARN 独立一次证实发行者和唯一 audience `sts.amazonaws.com`。按账户共享登记，平台发布角色仍未创建。 [B 回执](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-live-apply-result.json)
- **当时的继续点。** 依据实际四个 NS 和 provider 回执，合并整理父区委派、ACM 签发回读与平台发布角色锁定的后续待批范围。 [现场结果与交接](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-apply-review.md#现场结果与交接)

<a id="sandbox-delegation-acm-ecr-lock-review"></a>
##### Sandbox 父区委派、签发回读与平台发布角色锁定待审批

- **完成项和目标。** 为 `402010193138 / ca-central-1 / aws-sandbox-ca-central-1` 生成合并清单，SHA-256 `0b1aab86326172a45f1f61799708f8a3c56597fcf19e165fa1061fc538dad2d0`。固定最近实物回执、原生计划、五个已确认写入日志、公开 CA 版本及四个新 NS。复用历史 Namecheap 管理入口和真实退役回执核定旧区 `Z01473621BTTHKXBGOOEJ` 对应的四个备用判断值。基础准备及 ECR 校验 20 项离线测试通过、0 失败。AWS 账户查询和写入、目标 DNS 修改、GitHub、ECR、数据库和发布均为零。 [合并清单](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md) · [准确范围 JSON](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.json) · [测试](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-local.tap)
- **待批范围。** A 在有权父域管理者核实准确子区记录和用途后最多改一组 `sandbox` NS，既有新值复用。空白可新增，只有实际精确匹配已退役旧区四值、再确认旧区仍不存在且无在用业务和 DS 冲突时才可替换。A 最多 2 AWS 读、15 公开 DNS 查询。B 公开 NS 与两条 CNAME 核验通过后至多 17 AWS 读，含一次准确的公开 CA 版本读取，签发后只在隔离目录完成原计划。C 至多 8 AWS 读、2 写，绑定新 RoleId 和 `ExactEcrRepository`，只保留 `Deny` 信任。三项共最多 30 AWS 读、2 AWS 写。其中 STS 最多 3 次，同会话复用。 [执行边界](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md)
- **剩余项。** 父区当前可操作会话、同名记录及委派仍待现场核对。ACM 仍以来自上一批的 `PENDING_VALIDATION` 为最后确认状态。固定发布和控制库就绪留到各自范围。预计本步新增 AWS 固定月费 USD 0，现有基础估算 USD 0.90/月，另计用量。 [已有实物](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-live-apply-result.json)
- **当时的继续点。** 获批后核对父区并只处理 `sandbox` 的准确 NS 组，DNS 通过后回读签发并完成隔离材料。发布角色锁定可独立执行，信任开启与镜像发布另审。 [审批清单](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md)

<a id="sandbox-delegation-acm-ecr-lock-partial"></a>
##### 合并清单 C 已回读，A 旧委派现场条件待核对

- **批准、时点与执行范围。** 用户批准当前清单 `0b1aab86326172a45f1f61799708f8a3c56597fcf19e165fa1061fc538dad2d0`。2026-12-15 本机 23:06:42–23:06:56（UTC−05:00）取得公开 DNS 及 AWS 回执。累计 AWS 9／30 读、2／2 写，公开 DNS 5／15。C 含 1 次 STS、8 次 AWS 元数据读取及 2 次已确认 IAM 写入。A 仅取得公开读证，父区 DNS 写入、A 的 AWS 读取及 B 请求均为零。GitHub、ECR 写入、Secret 值、数据库和部署均为零。限额代码完成 DNS 8 个离线场景及 3 条协议断言、ACM 3 项及发布角色 10 项离线检查。 [离线验证](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-offline.json)
- **C 平台角色已锁定。** 回读 OIDC provider 和准确不可变 ECR，角色首次为空。单次创建 `TechlongSandboxT42PlatformEcrPublisherRole`，实际 RoleId `AROAV3GNMXTZLTMBFTITO`。读回同一 RoleId 后一次写入 `ExactEcrRepository`，独立核对唯一内联策略、零托管策略和单条 `Deny` 信任。策略摘要 `eeb68988b4018a59359001691c0b8867147e745e1504bcf1aecd452a41d8e3cd`。C 已结案。 [角色回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-C.json) · [逐项日志](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-C.jsonl)
- **A 与 B 剩余。** 两台父区权威均返回已知退役旧区的完整四个 NS，目标子区没有 DS。仍需在有权的父区面板确认同一旧值、子树用途和记录冲突，再按原清单点查 Route 53 变更 `INSYNC` 及旧物理区 `NoSuchHostedZone`，才可按准确值替换。B 等公开 NS 和两条 CNAME 验证通过。ACM 最后已知 `PENDING_VALIDATION`，后续只在签发后回填隔离材料。 [公开读证](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-dns-pre.json)
- **当时的继续点。** 在有权的父区管理面板核对清册，沿用已批准的 A 条件完成 `sandbox` 委派。DNS 核对通过后续 B 签发回读及隔离材料回填。 [执行进度](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md#执行进度)

<a id="sandbox-delegation-parent-panel-ready"></a>
##### 父区面板及 AWS 条件已复核

- **已完成。** 从已登录 Namecheap 的 `techlong.cloud` Advanced DNS 核对面板。`sandbox` 只有四条准确的退役旧 NS，未见子树、通配记录或 CAA 冲突，其他 Host Record 的 `client` CNAME 保留。两台权威父服务器已分别确认无子区 DS。已按原 A 范围用一次 STS、一次 `GetChange`、一次旧区 `GetHostedZone`，确认 CNAME 变更 `INSYNC`、旧区仍不存在。 [面板核对](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-parent-panel-before.json) · [AWS 回读](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-A.json)
- **实际范围及剩余项。** 四条准确新 NS 已在同一父区面板填好，TTL `Automatic`。等待浏览器委派变更的提交确认，保存次数 0。合并清单累计 AWS 12／30 读、2／2 写，公开 DNS 5／15。两次 AWS 写入均为此前锁定的 C 发布角色，父区未提交，B 尚未请求 ACM。 [待保存值](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-parent-panel-staged.json)
- **当时的继续点。** 保存准确的 `sandbox` NS 组并独立核对公开 DNS，随后按原 B 范围检查 ACM 和隔离材料。 [批准清单](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md)

<a id="sandbox-delegation-parent-saved"></a>
##### 父区 NS 已保存，等待公开传播

- **保存与面板回读。** 用户确认保存四条 NS，2026-12-15 本机约 23:19（UTC−05:00）使用 Namecheap `SAVE ALL CHANGES` 一次提交，准确将 `sandbox.techlong.cloud.` 的退役旧委派换成本次 Route 53 四个值。刷新面板后可见四个已保存值，原 `client` CNAME 保留。实际一次父区保存，涉及一组 NS。 [保存回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-parent-panel-after.json) · [重载回凭](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-parent-panel-reload.json)
- **首轮公开回读及范围。** 本机 23:19:45 两台父区权威仍返回旧四值，`1.1.1.1` 的子域 NS 和两条精确 CNAME 仍为 `SERVFAIL`。记录为传播待验证。累计公开 DNS 10／15、AWS 12／30 读和 2／2 写，AWS 写入均为此前的锁定角色，B 尚未请求 ACM 或读 CA。 [首轮 DNS 回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-dns-1.json)
- **当时的继续点。** 使用批准范围内剩余的一轮公开 NS 与 CNAME 回读。通过后检查同一 ACM 的签发并完成隔离材料。 [批准清单](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md)

<a id="sandbox-delegation-acm-pending"></a>
##### Sandbox 委派公开回读完成，ACM 签发待复核

- **A 完成。** 本机 2026-12-15 23:27:13（UTC−05:00）的第二轮公开回读中，两个父区权威均返回新 Route 53 四个 NS，`8.8.8.8` 返回同一组值及两条准确的 ACM CNAME。此前一次 Namecheap 保存已经重载面板确认。公开 DNS 累计 15／15，父区保存 1 次，仅改 `sandbox` 一组 NS。 [公开回读](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-dns-2.json) · [父区保存](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-parent-panel-after.json)
- **B 进行中。** 本机 23:27:33 按准确 ARN 核对 `console.sandbox.techlong.cloud` 与 `*.sandbox.techlong.cloud`，证书状态为 `PENDING_VALIDATION`。等待间隔后，短凭据已进入本机防自动续期的预留区间，第二次 `DescribeCertificate` 被本地拦截。B 实际 1 次 STS、1 次 ACM 读，公开 CA 值读取、原生回填和 AWS 写入均为零。原件和隔离配置仍是原摘要，无基础准备完成回执。合并清单累计 AWS 14／30 读（含 STS 3／3）、2／2 写（此前 C 锁定角色）。 [B 实际回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-B.json) · [逐项日志](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-B.jsonl)
- **当时的继续点。** 原合并清单的身份查询额度已用完，待回查同一证书并确认 `ISSUED` 后完成隔离材料。C 已结案。 [批准清单及执行进度](../outputs/platform-tenant-opening-separation/sandbox-delegation-acm-ecr-lock-review.md)

<a id="sandbox-acm-aggregate-resume"></a>
##### 按整批限额续查 ACM 和回填基础材料

- **审批方式。** 用户明确允许已获批的同账户、同身份、同资源内必要的身份复核、凭据续期、状态轮询及结果回读，共用合理的整批次数与时间上限。不因单项 API 额度提前拆分审批。资源变更、费用、权限和破坏性操作仍按准确范围集中审批，原有审批与历史回执保留。 [执行手册第 5 节](aws-auto-deployment-execution-runbook.md#5-时间授权与证据规则)
- **本批范围。** 沿用 `402010193138 / ca-central-1 / techlong-sandbox-user`，核对同一用户 ARN 与物理 ID。使用已确认的父区 NS、两个 CNAME、子区 `Z021631824OJUNUEZBZZ7`、ACM `97b2c1ea-a167-4d55-9690-e0ffbe5d79ea` 和同一个公开 CA 固定版本。自首次身份复核起最多 12 分钟，合计最多 24 次 AWS 服务读取和最多两次同 Profile 原生续期。读取总额内保留原生完成回读预算，公开 CA 值最多一次。AWS 写入、DNS 改动、GitHub、ECR 及实库操作为零。只在同一证书签发后完成隔离材料。 [公开 DNS 回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-dns-2.json) · [原生计划](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-materials/foundation-prepare.plan.json)
- **当时的继续点。** 曾拟沿用同一账户、身份和已核验资源续查 ACM，并准备后续发布及部署待批范围。该继续点已由用户暂停。 [上次证书状态](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-B.json)

<a id="tenant-opening-separation-local-audit"></a>
##### 生命周期分离正式调用链续作，完整离线验收进行中

**当前状态｜平台部署与租户开通生命周期分离，离线验收通过。** 已修复单租户 TLS 证书过期后的受控恢复及数据库替身的建表 CHECK 校验。新增反例、R01–R15、双环境完整开通及两次单租户过期恢复均通过。当前停在本地离线验收完成点，真实云端操作和 T4.3 正式切换继续暂停。 [P1、P2 本轮审核](#tenant-opening-expired-tls-and-ddl)

**前次逐项审核记录。** 以下三条保留当时的结果。

- **已完成与证据。** 环境级配置、零订单安装、六组逐单材料、审批与实际绑定迁移、真实本机 Node.js 子进程及本机 TLS 均有实现或定向证据。定向复跑 38 项通过、0 失败；两环境联合测试首次本地 HTTP 超时（0／1），独立复跑 1 通过、0 失败。后者证明现有替身路径可运行。 [定向复跑](../outputs/platform-tenant-opening-separation/hold-audit-focused.tap) · [首次超时](../outputs/platform-tenant-opening-separation/hold-audit-formal-web.tap) · [独立复跑](../outputs/platform-tenant-opening-separation/hold-audit-formal-web-rerun.tap)
- **遗漏和未通过。** 联合测试用替身绕过正式 Web 审批复核、由 IPC 触发付款，并用内存租户路由模拟下发及回读。正式审批与同一快照、正式租户处理链、生产支付授权引用和动态三租户隔离缺连贯证据；清理权限需核对本单真实范围，部分创建失败的资源缺核销路径。付款创建或附加失败后的草稿缺对账恢复入口。此前总体“离线验收通过”归入历史，以本次复核为准。 [规范与实际差距](saas-platform-deployment-tenant-opening-separation-change.md#separation-local-audit)
- **实际范围。** 本轮修改本地文档并复跑离线用例。AWS 调用、实库连接、凭据续期、DNS 变更、GitHub 操作、镜像发布、真实客户开通及云资源变更均为 0。真实 `target.json` 和隔离副本的 SHA-256 均保持 `bc821c7f6522dfff79422c7e7e413e12d92ca12930a2640bdd70791c8bf5ca15`。 [真实准备暂停台账](#sandbox-live-preparation-paused)

- **续作完成项。** 两套从零订单模拟安装的环境均通过正式购买、Stripe 回调、真实审批与派发存储、本机 Node.js 子进程、正式租户路由及真实本机 TLS，各三单开通并独立回读。每单领取一次；同单并发复用同一执行；跨环境请求零写入。两边目标材料摘要、平台与 Cell 栈、Web 定义、镜像和 Web PID 均无订单引起的变化，重算部署为 `noop`；Sandbox 第九单开通。修复私网首次探测在新租户无运行绑定时被拒绝的问题。逐单清理改用本单栈和清理角色的权限证据，遇越权或拒绝时在首次租户资源写入前停止。 [双环境日志](../outputs/platform-tenant-opening-separation/formal-chain-two-environments.tap) · [定向组](../outputs/platform-tenant-opening-separation/formal-chain-focused.tap) · [权限测试](../outputs/platform-tenant-opening-separation/order-cleanup-permissions-acceptance.tap)
- **范围与缺项。** AWS 调用、真实数据库、DNS、IAM 安装、镜像发布和真实租户操作均为 0。真实材料摘要未变。剩余失败资源核销、付款草稿恢复、正式租户授权消费串联、A 失败或退役后 B、C 的业务与管理可用性。仅继续本地工作。 [复跑命令及边界](saas-platform-deployment-tenant-opening-separation-change.md#separation-formal-chain)

- **失败开通资源核销。** `delete-platform.mjs failed-first-open <executionId>` 接到现有计划、批准摘要、独立身份和逐写意图记录。增量 `0021` 以已退出的子进程、准确租约、审批快照及活跃创建纪元锁定本单，支持没有完整绑定的失败订单。用控制库与独立 DynamoDB 回读交叉核验归属。对已批准的工作负载及角色栈、独占数据库与角色、固定 Secret 和媒体对象逐项核对并撤回。包括创建或撤回回包丢失、待删恢复、同一清单重复执行和误绑其他租户。对照保留共享 RDS、S3、平台及 Cell 和其他租户。 [实现与命令](saas-platform-deployment-tenant-opening-separation-change.md#separation-failed-first-open-retirement) · [正式 CLI 与定向回归](../outputs/platform-tenant-opening-separation/failed-first-open-final.tap)
- **证据与范围。** 核销及现有退役回归 32 项、控制库首次安装和增量升级 1 项、双环境各三单的联测回归 1 项均通过，失败及跳过均为 0。ESLint 与差异检查通过。真实 AWS、实库连接、IAM、发布及资源处置为零，真实目标配置摘要保持原值。归属、进程退出和最终状态不明时保留待核对；若执行进程被强制终止而协调表锁仍为 `ACTIVE`，保留原锁。 [迁移回执](../outputs/platform-tenant-opening-separation/failed-tenant-retirement-control-install.tap) · [双环境回归](../outputs/platform-tenant-opening-separation/failed-first-open-portability.tap)

- **付款草稿恢复。** 复用正式购买 HTTP、Stripe v1 幂等键和原订单。新增控制库受限函数，在预留事务固定同一环境、模式、凭据和请求正文摘要。有效窗口沿用原草稿十分钟。首次创建失败、回包丢失和会话附加未提交可用同一原请求恢复；附加结果不明时独立读回同一会话。旧草稿缺摘要、原时限已过、请求或凭据改变均保持待核对。Stripe 成功回调继续原验签与付款去重。已有控制库只需正式入口审批后增量升级目录，保留原五个函数、旧订单和迁移账本。 [实现、边界和复跑命令](saas-platform-deployment-tenant-opening-separation-change.md#separation-checkout-draft-recovery)
- **证据与范围。** HTTP 与目录结构断言 30 项、控制库正式安装与升级 2 项、双环境真实 Web/TLS 串联 1 项均通过。原支付与账单回归 28 项通过、1 项临时 PostgreSQL 用例跳过，各组失败为 0。双环境分别验证三种故障后各恢复三单，每单一个 Stripe 会话和一次付款登记。Stripe、数据库及 AWS 使用替身。真实 Stripe、数据库、AWS、发布、资源变更及客户操作均为零。 [HTTP](../outputs/platform-tenant-opening-separation/payment-draft-recovery-http.tap) · [控制库升级](../outputs/platform-tenant-opening-separation/checkout-recovery-control-catalog.tap) · [双环境](../outputs/platform-tenant-opening-separation/checkout-recovery-two-environments.tap) · [回归及跳过](../outputs/platform-tenant-opening-separation/checkout-recovery-baseline-with-loader.tap)

- **正式租户收款授权。** 复用工作区所有者同源授权、`0019` 的环境与审批时点检查、Web 角色的固定版本权限，以及现有租户运行 Secret。子进程按环境、工作区、实例及审批时点取得固定 ARN 和版本，读取前后及写入前复核授权。每单只读取一次获准版本，核对两项收款字段写进本租户运行 Secret 后继续原开通链路。新增安全错误码记录写入前授权无法确认。无新迁移、云权限或常驻资源。 [实现与命令](saas-platform-deployment-tenant-opening-separation-change.md#separation-tenant-payment-fixed-version)

- **证据与范围。** 定向测试 23 通过、0 失败。双环境联测 1 通过、0 失败，各三单复用同一平台部署和 Web 进程，租户固定版本读取及运行 Secret 写入各三次，另验证加拿大小组第九单。六个负例停止，运行 Secret、工作负载栈和激活均为零。使用真实本机 Web、子进程和租户后端 TLS，AWS、Stripe、数据库和镜像使用替身。真实 AWS、支付、实库、IAM 和云资源变更、GitHub、镜像发布及客户开通均为零。首次联合运行因落盘前撤销的安全错误被通用 AWS 错误包装而未通过，保留回执。 [定向](../outputs/platform-tenant-opening-separation/tenant-live-payment-focused.tap) · [联测](../outputs/platform-tenant-opening-separation/tenant-live-payment-two-environments.tap) · [首次联测](../outputs/platform-tenant-opening-separation/tenant-live-payment-two-environments-first.tap)

- **当时的剩余项。** 完整生命周期验收保持**进行中**。唯一下一步是在两套环境验证 A 失败或退役后 B、C 的业务及管理入口仍可用，并核对跨租户资源对调不会产生越权写入。


- **动态租户隔离。** 两套环境从零订单模拟安装后各开通 A、B、C，另用独立合成订单 A′ 注入自检失败，再用 A 的实际绑定经正式 CLI 预览、模拟退役及独立回读。两个阶段后，B、C 原进程、业务及管理入口均可用，店铺、配置和写入计数保持原值。每环境 A 专属退役操作 12 次，B、C 与共享资源写入 0。两套环境共 12 个跨租户对调反例，均无越权写入。

- **改动、证据和范围。** 退役校验兼容当前 v3 绑定的工作区来源，旧字段冲突仍拒绝。真实本机 Web、开通与租户进程、HTTPS 和正式路由，AWS、Stripe、数据库、镜像及公网使用替身。双环境联测 1 项、定向回归 42 项、Worker 22 项通过，失败和跳过均为 0。AWS、数据库实连、真实部署、云资源操作、GitHub 和真实开通均为 0。真实 `target.json` 摘要未变。 [变更文档及命令](saas-platform-deployment-tenant-opening-separation-change.md#separation-dynamic-tenant-isolation) · [双环境](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-two-environments.tap) · [定向](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-focused.tap) · [Worker](../outputs/platform-tenant-opening-separation/dynamic-tenant-isolation-worker.tap)

- **此前的后续。** 当时的独立改造已完成离线验收。当前无待执行云端步骤，T4.3 正式切换继续暂停。

<a id="tenant-opening-separation-section-8"></a>
##### 生命周期分离第 8 节补充修正

- **已落实。** 控制库入口先补发布目录及依赖角色，再应用授权和增量迁移。使用封存的租户镜像候选与注册表清单核验，复用 `registerVerifiedRelease`，换连接回读确切记录及 Writer 领取列权限。保留原迁移与校验和，追加 `0022`（收款授权与重新审批）和 `0023`（Writer 领取权限）。审批和启动权 SQL 统一绑定规范 JSON 的 UTF-8 原文。 [第 8 节](saas-platform-deployment-tenant-opening-separation-change.md#separation-development-fixes)
- **反例与回读。** 漏建发布目录、先授权后建角色、Writer 缺列三种旧错误各回滚，提交和就绪回执均为 0。正式控制库入口完成空库安装、已有环境增量升级及同版回读。环境摘要反例覆盖中文、空格、转义、嵌套结构和键顺序，换内容时启动写入为 0。 [控制库 7 项](../outputs/platform-tenant-opening-separation/section8-control-source-final.tap) · [摘要 2 项](../outputs/platform-tenant-opening-separation/section8-canonical-digest.tap)
- **收款授权恢复。** 缺少有效授权时原单保持已付款，审批前停止。工作区补齐授权后可批准原单。固定版本撤销、变化或失去 `AWSCURRENT` 时停止，符合安全边界的重新审批保留历史执行和累计领取次数。激活提交回包不明时先独立回读原执行。 [收款与恢复定向回归](../outputs/platform-tenant-opening-separation/section8-payment-recovery-final.tap)
- **实际范围。** 本地源码、模板和 SQL 文件、文档及离线替身。AWS API、真实数据库连接、数据库服务启停、GitHub、镜像发布、DNS、实际 IAM、真实资源变更及实际租户开通均为 0。真实 `aws_deploy_materials/target.json` 的 SHA-256 保持 `bc821c7f6522dfff79422c7e7e413e12d92ca12930a2640bdd70791c8bf5ca15`。T4.3 正式数据库切换继续暂停。
- **本轮双环境联合。** Sandbox 使用现有环境键及环境级测试收款，第二环境使用工作区授权。各从零订单安装一次，在同一部署和同一 Web 进程中完成 A、B、C 各三次真子进程、领取、激活及独立回读。订单引起的配置、栈和 Web 定义改动均为 0。两边第九单、隔夜、54:59、55:00、60:00 均通过。两环境各六项跨租户对调、退役后的其他租户及共享资源写入均为 0。 [联合回执](../outputs/platform-tenant-opening-separation/section8-two-environments-verified.tap) · [R01–R15 和命令](saas-platform-deployment-tenant-opening-separation-change.md#separation-section-8-results)
- **当时的缺证。** 正式组件定向回归 95 项通过。该次双环境联测通过测试装配端口提供部分云观测、配置载荷及基线应用结果。当时搜索的租户仓迁移归档与固定摘要不符。该缺项按下方固定基线续作更新。 [正式组件回执](../outputs/platform-tenant-opening-separation/section8-native-ports-focused.tap) · [基线摘要](../lib/deployments/execution/first-onboarding-baseline-versions.ts)

<a id="tenant-opening-separation-fixed-baseline"></a>
###### 固定基线与正式资源工厂离线续作

- **本机材料。** 在历史 F2a4 原件目录找到 `empty-baseline.dump`（203375 字节）及 `empty-baseline.manifest.json`（26502 字节），两项 SHA-256 均与正式版本代码相符。F2b3 冻结副本也逐项匹配。已核实同机便携工具 `pg_restore (PostgreSQL) 16.14`。正式编译处理 73 张零行表，生成 443 条恢复语句及 75 条验证语句，产物摘要符合历史回执。 [固定摘要](../lib/deployments/execution/first-onboarding-baseline-versions.ts) · [本机编译回执](../outputs/platform-tenant-opening-separation/section8-fixed-baseline-compilation.json)
- **目录与提交。** 从原保留的真实迁移后目录移除经归档与迁移代码共同核实的七列和一条约束，所得迁移前目录重新计算后精确匹配历史固定摘要。正式 SQL 适配器使用该事实作为本机 SQL 替身输入，完成一次模拟提交、新连接回读和独立 Inspector 读取。经核验的共享 RDS 租户管理角色在逻辑结构摘要中映射至历史角色名，数据库 OID、凭据、归属及 ACL 约束仍先核对。混入其他租户所有者或未映射的历史角色时回滚，提交为 0。 [目录推导回执](../outputs/platform-tenant-opening-separation/section8-fixed-baseline-catalog.json) · [恢复定向证据](../outputs/platform-tenant-opening-separation/section8-native-baseline-adapter.tap)
- **正式路径修正。** 同次部署的真实子进程通过审批和领取后，正式资源工厂调用原资源仓库时被仅允许 `techlong/sandbox/tenant/` 的历史校验拒绝。仓库改从已核验的环境绑定取得命名空间，增量 `0024` 限制新写入的环境、实例逻辑名称和带代次的 Secret ARN，保留已有迁移与历史记录。清理证据改为在读回后采样同一时钟，保持原有效期校验。 [旧行为复现](../outputs/platform-tenant-opening-separation/section8-native-baseline-chain-next.tap) · [命名空间迁移](../db/postgres-migrations/0024_first_open_tenant_namespace.sql)
- **同次部署联测通过。** `ca-central-1` 和 `eu-west-1` 各从零订单运行正式准备、配置、基础设施、控制库和 Web 发布入口。A、B、C 使用该次部署出具的控制库环境、实际模拟栈输出及 Web 任务定义，经过正式资源工厂、不可变配置编译器及租户数据库适配器。每套环境各有 3 次基线恢复、3 次校验、3 次提交、3 次新连接回读和 3 次激活后业务回读。6 单均先提交、回读，才产生模拟租户工作负载创建。本机真实 TLS 使用租户正式管理路由，Inspector 验证 `/health` 与 `/ready`。每单领取一次，目标文件、平台及 Cell 栈、Web 定义、镜像摘要和 Web PID 均无订单引起的变化，重算部署为 `noop`。两环境各六项跨租户交换的越权写入为 0。第九单、失败及退役等反例同批复验，沿用各自的定向故障替身。 [最终联合回执](../outputs/platform-tenant-opening-separation/section8-native-baseline-final-verified.tap) · [首次通过回执](../outputs/platform-tenant-opening-separation/section8-native-baseline-dual.tap) · [验收与命令](saas-platform-deployment-tenant-opening-separation-change.md#separation-section-8-results)
- **范围对照与剩余项。** 本机真实 Node.js Web、子进程、HTTPS、正式基线编译及正式 SQL 适配器。AWS、Stripe、数据库引擎、镜像和外部网络用替身。联合测试 1 项、基线适配器 10 项、资源工厂相关回归 38 项、控制库及 Writer 权限复跑 7 项均通过，各组失败及跳过均为 0。AWS API、真实数据库连接或启停、GitHub、云端部署与删除、镜像发布及真实租户开通均为 0。真实 `target.json` 摘要保持原值。固定基线材料无缺项，本轮离线交付已完成。唯一下一步为按用户的新指令推进，T4.3 正式切换继续暂停。 [基线适配器](../outputs/platform-tenant-opening-separation/section8-native-baseline-adapter.tap) · [资源工厂回归](../outputs/platform-tenant-opening-separation/section8-native-factory-regression.tap) · [控制库复跑](../outputs/platform-tenant-opening-separation/section8-native-baseline-control-recheck.tap) · [真实准备暂停台账](#sandbox-live-preparation-paused)

<a id="tenant-opening-separation-section-8-audit-recheck"></a>
###### 第 8 节独立审核修正与重新验收

- **审核发现。** 发布目录回读对 PostgreSQL 16 的自动 CHECK 命名及 `IS NOT DISTINCT FROM` 反解析形式存在误拒；旧替身采用与校验器相同的表示。Writer 领取字段提取遗漏三个带 `sha256` 的实际字段。原验收与固定基线证据保留，本轮重新取证。 [第 8 节](saas-platform-deployment-tenant-opening-separation-change.md#separation-development-fixes)
- **已修复。** 正式初始化在引用的两处 CHECK 上显式命名，原 SQL 历史文件和迁移校验和保留。回读仅接受两条精确的旧自动名称和两种完整表达式，依照 `pg_constraint` 核对表、字段、类型及有效状态。修复前四组合法样例有三组误拒，修复后四组通过，13 个异常样例均拒绝。Writer 检测从正式领取 SQL 找到 11 张表、113 个唯一字段，缺失 SELECT 为 0。写入事务和新只读连接各回读 145 项窄列权限。六种单独缺列均为零提交、零就绪回执。 [正式目录](../outputs/platform-tenant-opening-separation/section8-audit-pg16-after.tap) · [Writer 回读](../outputs/platform-tenant-opening-separation/section8-audit-writer-cli-final.tap) · [缺列反例](../outputs/platform-tenant-opening-separation/section8-audit-r01-r03-final.tap)
- **重验。** 四个原 P0、R01–R15 和第 7 节均重新取证。两套环境各从空控制库和零客户订单开始，在同一次模拟部署、同一真实 Web 父进程中完成三单。各 3 次一次性启动、领取、固定基线恢复、提交、独立回读及激活。第九单两副本竞争各只启动和领取一次，隔夜与时限边界通过。跨环境、跨租户越权写入为 0。A′ 失败及 A 退役后，B、C 和共享资源继续可用。 [R01–R15 与双环境计数](saas-platform-deployment-tenant-opening-separation-change.md#separation-section-8-audit-recheck) · [最终联测](../outputs/platform-tenant-opening-separation/section8-audit-dual-host-verified.tap)
- **范围。** 真实本机 Node.js、TLS、租户正式管理路由及 `pg_restore 16.14`，AWS、Stripe、SQL 引擎、镜像及外部 HTTP 使用替身。AWS API、实库连接、PostgreSQL 服务启停、临时数据库、云资源及 GitHub 操作、镜像发布和实际开通均为 0。新增固定月费为 0。真实 `target.json` 摘要在本轮前后有变化，来源未核实，验收使用隔离目标副本，保留真实文件现状。 [命令、结果与范围](../outputs/platform-tenant-opening-separation/section8-audit-acceptance-receipt.json)
- **停点。** 16 组实际命令，合计 321 次通过、0 失败、0 跳过，各组覆盖可重叠。预期失败的修复前重现单独保留。无本轮离线缺项，唯一下一步为等待用户的新指令。T4.3 正式切换继续暂停。 [最终证据](../outputs/platform-tenant-opening-separation/section8-audit-acceptance-receipt.json)
- **再次复核。** 两项修复在当前工作区均已存在，独立复核未发现新的实现缺项，保留代码、权限和历史迁移。重新执行 16 组离线命令，321 次通过、0 失败、0 跳过，修复前回执保留。两环境各自以 Web PID `15492`、`26424` 处理 A、B、C，各 3 次领取、固定基线提交、独立回读和激活。跨租户与跨环境越权写入均为 0。真实目标配置前后 SHA-256 一致。云端操作、实库连接、PostgreSQL 服务启停及临时数据库创建为 0。无待完成验收项，停在离线完成点。T4.3 继续暂停。 [本次命令及结果](../outputs/platform-tenant-opening-separation/section8-repeat-acceptance-receipt.json) · [新双环境回执](../outputs/platform-tenant-opening-separation/section8-repeat-dual-native.tap)

<a id="tenant-opening-expired-tls-and-ddl"></a>
###### 第 8 节 P1、P2 独立审核修正

- **审核起点。** 证书过期一秒无法生成替换版本、旧任务不健康导致轮换拒绝、七组错误建表表达式被接受。上一轮 321 项属于 PostgreSQL 16 目录回读和 Writer 权限漏列，保留作历史回执。
- **P1 修复前复现。** 专项测试记录过期一秒返回 `TENANT_MANAGEMENT_TLS_CERTIFICATE`，生成和暂存均为 0。正式 CLI 在同一过期证书及旧任务不健康时返回 `TENANT_MANAGEMENT_TLS_AWS_NOT_READY`，生成和模拟写入均为 0。 [修复前 2 项失败](../outputs/platform-tenant-opening-separation/section8-p1-tls-before.tap)
- **P1 修复后定向通过。** 正式轮换单独核对已固定的来源证书身份、主机名、指纹和私钥。一秒过期生成和暂存各 1 次。旧任务不健康时只允许从已核验、已稳定且任务无混用的原部署切出。候选必须有效，独立回读健康和旧任务排空后收窄权限。到期版本禁止用作连接或回退目标。29 项定向通过，0 失败、0 跳过。 [修复后](../outputs/platform-tenant-opening-separation/section8-p1-tls-after.tap)
- **P2 前后对照。** 同一正式控制库命令注入七组错误 `CREATE TABLE` CHECK。原替身把七组各提交 1 次。新替身对实际语句核对关系、名称和完整表达式，才返回独立 PostgreSQL 16 目录样本。七组全部回滚，提交和就绪回执均为 0。历史 SQL 和迁移保留。 [修复前](../outputs/platform-tenant-opening-separation/section8-p2-ddl-before.tap) · [修复后](../outputs/platform-tenant-opening-separation/section8-p2-ddl-after.tap)
- **完整重验通过。** R01–R15 和第 7 节双环境开通重新执行。两环境各一次模拟部署，A、B、C 各启动和领取一次，各环境三次激活及独立回读。再分别使用现有 B 租户开通绑定，以过期一秒的模拟时钟和不健康的旧任务状态从正式轮换入口恢复。每环境生成、暂存和更新租户工作负载各 1 次，专属角色完成重叠授权及收窄 2 次。新证书通过本机 HTTPS，旧固定证书信任被拒绝，B/C 业务及管理入口和共享资源通过复核。 [双环境联测](../outputs/platform-tenant-opening-separation/section8-expiry-dual-native.tap) · [逐项记录](saas-platform-deployment-tenant-opening-separation-change.md#separation-expired-tls-and-ddl)
- **范围与停点。** 18 组新运行合计 358 次通过、0 失败、0 跳过，测试可重叠。新增反例的预期失败及前次验收留存。真实本机 Node.js、HTTPS 和 `pg_restore 16.14` 实跑，过期时刻、AWS、Stripe、SQL 引擎、镜像部署和外部 HTTP 用替身。AWS API、实库连接、PostgreSQL 服务启停、临时数据库、GitHub 操作、镜像发布、云资源及实际租户变更均为 0。真实 `target.json` 摘要保持一致。无剩余离线验收项，停在本地完成点，唯一下一步为等待用户新指令。T4.3 继续暂停。 [命令、计数与实现文件](../outputs/platform-tenant-opening-separation/section8-expiry-acceptance-receipt.json)

<a id="sandbox-live-preparation-paused"></a>
##### Sandbox 真实部署准备暂停台账

本表依据已封存的 `402010193138 / ca-central-1` 回执。最后一次目标 ACM 读取在本机 2026-12-15 23:27:33（UTC−05:00）。暂停后没有重新盘点，已创建对象按原状态保留。本表仅登记本次改造之后另行进行的真实准备。 [实物首次回执](../outputs/platform-tenant-opening-separation/sandbox-foundation-oidc-live-apply-result.json) · [最后 ACM 回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-B.json)

| 对象 | 最后核实结果 | 本批新增固定月费估算 |
| --- | --- | ---: |
| Route 53 公有子区 `sandbox.techlong.cloud.`，`Z021631824OJUNUEZBZZ7` | 子区、归属和两条 ACM CNAME 已回读。Namecheap 父区内的 `sandbox` NS 组已换为本子区四个值。两台父区权威和公开递归已验证委派及两条 CNAME。 | USD 0.50，按标准托管区前 25 个计 |
| ACM `97b2c1ea-a167-4d55-9690-e0ffbe5d79ea` | 覆盖 `console.sandbox.techlong.cloud` 和 `*.sandbox.techlong.cloud`。最后实读为 `PENDING_VALIDATION`，暂停后当前状态未查。 | USD 0，按 AWS 集成的公共证书口径 |
| Secrets Manager `techlong-sandbox/foundation/rds-ca-lS74ho` | 内容为官方公开 RDS CA。创建后仅一次读取固定版本 `825b96401c70203d84aa76f62b7146e4cf028cf7644b6f0c542c068824138b51` 并核对字节摘要。 | USD 0.40 |
| GitHub OIDC provider `token.actions.githubusercontent.com` | 创建并独立回读，唯一 audience `sts.amazonaws.com`。按账户共享身份提供方登记。 | USD 0 |
| 平台发布角色 `TechlongSandboxT42PlatformEcrPublisherRole` | RoleId `AROAV3GNMXTZLTMBFTITO`，唯一内联策略 `ExactEcrRepository`，零托管策略，单条 `Deny` 锁定信任。 | USD 0 |

本次准备新增基础费用估算 **USD 0.90/月**，DNS 查询、Secrets Manager API 用量等另计。该值是托管区和公开 CA Secret 的费率估算，未读取账单。已有平台 ECR `techlong-sandbox-platform-web`、协调表 `techlong-platform-operation-coordination`、栈执行角色及 Web 执行角色在早期只读中已观察到，已有资源的存储和用量未计入新增费用。 [已有对象回执](../outputs/platform-tenant-opening-separation/sandbox-metadata-approved-preflight.jsonl) · [锁定角色回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-aws-C.json) · [公开 DNS 回执](../outputs/platform-tenant-opening-separation/sandbox-delegation-executed-dns-2.json) · [Route 53](https://aws.amazon.com/route53/pricing/) · [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/)

**暂停位置。** 本轮真实准备保留了身份及基础资源回执和原生计划。尚无 ACM 签发回执、隔离材料回填或正式基础准备完成回执。此轮未安装平台或 Cell 栈、ALB、RDS、ECS Web，未连接数据库。平台发布角色信任开启、GitHub Actions 发布、ECR 新镜像、部署、真实客户开通及清理均未进入。暂停指示后 AWS 读写、凭据续期、DNS 改动、GitHub 和 ECR 操作均为零。真实准备留作独立记录。 [隔离目录的原生计划](../outputs/platform-tenant-opening-separation/sandbox-install-preparation-materials/foundation-prepare.plan.json)

<a id="aws-legacy-secret-retirement-20261215"></a>
#### Sandbox 旧 Secret 退役（2026-12-15，温尼伯）

- 用户确认删除 CA-41、CA-43 至 CA-49、CA-51 至 CA-53，共 11 个 Secret。对历史栈按物理 ID 回读，确认 CA-09 与 CA-10 均已删除，其中五个保留 Secret 已解除栈绑定。其余目标均按完整 ARN 核对。
- 统一退役工具提交 11 次删除，逐项按相同 ARN 独立回读，均已安排删除并停止访问。恢复窗口为 7 天，按提交时间预计于温尼伯 12 月 22 日结束，之后由 AWS 后台执行永久删除。Secret 值读取为零。 [执行与回读回执](../outputs/aws-residual-inventory-20261203/legacy-secret-retirement-2026-12-16T04-20-29-330Z.json)

<a id="aws-legacy-cell-lambda-retirement-20261215"></a>
#### Sandbox 旧 Cell Lambda 退役（2026-12-15，温尼伯）

- 用户批准删除加拿大中部的 CA-28、CA-29 和 CA-30。退役前回读确认三个函数的原执行角色已查无，事件映射、EventBridge 规则和定时任务均为空。CloudWatch 最近 30 天记录的调用均为零。
- 使用统一退役工具按原审核编号提交三次函数删除，AWS 均确认受理。温尼伯 21:48 逐项回读，排空协调器、生命周期协调器 v3 和到期撤回执行器 v3 均已查无。本批退役已核销。 [删除与回读回执](../outputs/aws-residual-inventory-20261203/delete-evidence/resources-0b60fe66-be42-47c3-9905-972f1840d3f2.json)

<a id="aws-legacy-cloudformation-retirement-20261215"></a>
#### Sandbox 旧 CloudFormation 栈退役（2026-12-15，温尼伯）

- 用户指定删除加拿大中部的 `CA-01` 至 `CA-11`。旧栈 `CA-01`、`CA-02`、`CA-03` 及 `CA-05` 至 `CA-11` 均独立回读为 `DELETE_COMPLETE`。
- 平台 Web ECR 按原 `Retain` 策略解绑。SpeedFeast ECR 第一次设置保留时因旧 IAM 角色已不存在而回滚。随后用精确变更集移除该栈旧 IAM 成员，仅为 ECR 增加保留策略，回读生效后删除栈。两座仓库 ARN、创建时间和镜像摘要均与删除前一致。 [变更回执](../outputs/aws-residual-inventory-20261203/legacy-stack-retirement-wave4-2026-12-16T03-05-47-510Z.json) · [最终回读](../outputs/aws-residual-inventory-20261203/legacy-stack-retirement-final-readback-2026-12-16T03-07-17-925Z.json)
- 旧栈的 `Retain` 策略留下一个 Worker DynamoDB 账本和五个旧发布 Secret。独立查询确认物理资源仍存在。 [保留资源回读](../outputs/aws-residual-inventory-20261203/legacy-stack-retirement-retained-2026-12-16T03-03-51-609Z.json)
- 首批回读时剩余空试验栈 `CA-04`。未执行变更集已删除，回读为 `REVIEW_IN_PROGRESS`，成员和变更集均为零。原服务角色已查无，现有角色的信任条件不覆盖该栈，AWS 拒绝两次删除尝试。 [首批回读](../outputs/aws-residual-inventory-20261203/legacy-stack-retirement-final-readback-2026-12-16T03-07-17-925Z.json)
- 用户批准创建仅供该栈使用的临时 CloudFormation 服务角色。IAM 回读确认信任限定 CA-04 的完整栈 ARN，内联策略和附加策略均为零。AWS 确认 CA-04 为 `DELETE_COMPLETE` 后删除临时角色，温尼伯 21:30:13 回读 `NoSuchEntity`。11 个旧栈均已核销。 [CA-04 删除及临时角色回执](../outputs/aws-residual-inventory-20261203/legacy-stack-ca04-retirement-2026-12-16T03-29-47-427Z.json)

<a id="aws-ca37-retirement-20261215"></a>
#### Sandbox 旧证据桶 CA-37 退役（2026-12-15，温尼伯）

- 用户确认删除加拿大中部的 `techlong-sandbox-cloud-worker-evidence-402010193138` 及其中所有对象版本。预检列出 98 个版本、零删除标记、零未完成上传，未启用对象锁或 MFA Delete。
- 对照旧栈 Original 核验变更集，仅解除 `EvidenceBucket` 的栈绑定并删除 `EvidencePolicy`。回读栈为 `UPDATE_COMPLETE`，其余资源绑定与执行前一致。
- S3 确认删除 98 个版本，逐项确认版本、删除标记、当前对象及未完成上传均为零后删除物理桶。温尼伯 20:52:36，两次独立读取均返回 `NoSuchBucket`。本次退役已核销。 [变更集与删除回执](../outputs/aws-residual-inventory-20261203/ca-37-retirement-2026-12-16T02-51-54-152Z.json)

<a id="independent-tls-portable-first-open"></a>
#### 部署工具与租户开通架构独立改造（本地验收通过，真实启用待批）

- **初次 TLS 验证。** 使用 OpenSSL 为租户生成独立的 P-256 私钥和 90 天服务端证书。两个字段复用租户运行 Secret，和数据库、HMAC、JWT、支付字段固定到同一版本。写入后独立核对版本及 SHA-256 指纹，租户进程在业务 3000 之外监听管理 9443。Web 只访问已验证的本单任务私网 IP，核对证书、域名、有效期和对端，同时保留本单 JWT 校验。原轮换组件验证覆盖保留业务键、读取已有版本、等待旧任务退出和按原版本回退。 [证书实现](../ops/platform-hosting-v1/tenant-management-tls.cjs) · [轮换组件](../ops/platform-hosting-v1/tenant-management-tls-rotation.ts)
- **可移植绑定已实现的部分。** 从单一 `target.json` 与实际部署回读生成 Web 环境绑定，在控制库独立核对同一环境及 Cell。支付建单、审批、单次预留、领取和激活校验使用目标环境、镜像仓库、域名、角色、栈和数据库归属。运行时按 `executionId` 和环境读 `0015` 兼容迁移新增的逐单绑定，缺绑定或证据冲突时停止；历史迁移未改。新环境 Web 开通开关保持关闭。 [部署绑定](../ops/platform-hosting-deploy-v1/permanent-first-open-environment.mjs) · [0015](../db/postgres-migrations/0015_first_open_resource_bindings.sql)
- **起始验收记录。** 常驻部署及删除 CLI 44 通过，开通业务及运行时 176 通过、1 项旧实库流程跳过，正式子进程入口复验 23 通过，租户后端 18 通过，各组 0 失败。当时 Sandbox 已验证真实本机 Web 替身进程及子进程。第二环境已验证准备、配置、基础设施与 Web 模拟、控制库环境登记、绑定独立回读及跨环境拦截，业务链截止于激活之前。后续结果见下文。 [起始测试命令、结果与两仓文件](../outputs/platform-independent-tls-20261215/verification.md)
- **范围和费用。** AWS 调用、真实数据库连接和启停、云资源创建或删除、GitHub 推送和派发、镜像发布及真实开通均为零。真实目标材料摘要不变。方案新增常驻资源与固定月费分别为 0 项和 USD 0；加拿大中部按 730 小时的基础估算仍为 USD 94.80/月。T4.3 正式切换保持暂停。 [费用口径](saas-first-open-shared-alb-rds-change.md#cost)
- **上一轮记录。** 当时截止于逐单绑定只读入口及缺证停止，待接入领取后的受限数据库引导、租户 Secret、逐单绑定写入回读和固定版本轮换。

##### 独立改造续作验收

- 子进程领取后独立核验业务租约，受限数据库引导核对本单库及角色归属。应用使用原租户运行 Secret，管理和检查角色的凭据只在子进程内使用。逐单绑定由 0016 的受限入口写入 0015 表，随后通过独立只读连接核对同一份绑定。 [验收命令、断言和日志](../outputs/platform-independent-tls-20261215/architecture-followup/verification.md)
- 加拿大中部和爱尔兰的 Web 测试宿主各启动一个真实 Node.js 子进程，使用不同环境绑定和同一租户镜像摘要。两笔合成订单分别完成一次领取、逐单绑定验证、Management、Inspector、激活提交和独立回读。两个进程均退出，原 Web 查询仍可响应，重复投递未再启动。AWS、数据库、外部访问及目标特定的凭据供给使用本地替身。入口回归 99 通过、0 失败、1 项旧实库流程跳过。平台私网 TLS 21 通过，租户后端 18 通过，各组 0 失败，租户后端以本机真实 HTTPS 验证证书和授权。 [进程及激活证据](../outputs/platform-independent-tls-20261215/architecture-followup/entry.log) · [分组结果](../outputs/platform-independent-tls-20261215/architecture-followup/verification.md)
- TLS 轮换独立入口已实现。候选版本写入原 Secret，经现有 CloudFormation 栈更新固定任务版本，旧任务排空后确认结果。可使用同一回执请求回退到原版本。两区域的本地替身覆盖首次准备、重试、丢失响应、回退和越界拦截。 [轮换命令](saas-platform-aws-deploy-and-delete.md#租户管理-tls-固定版本轮换) · [轮换测试](../outputs/platform-independent-tls-20261215/tls-aws-rotation-offline.tap)
- 本轮仅使用两套环境的合成配置及本地替身。AWS 调用、实际数据库连接、GitHub 推送、镜像发布和云端资源操作均为零。T4.2 历史回执、双库现场免测决定及 T4.3 暂停状态均可由本方案历史条目追溯。
- **前一轮缺项。** 当时的合成订单验收使用预置的已付款记录，常驻模板和正式运行入口的 Stripe 绑定、受限付款登记与逐单材料供给尚未接通。 [前一轮证据](../outputs/platform-independent-tls-20261215/architecture-followup/verification.md)

##### 正式 Web 首开入口离线接线

- 常驻模板按同一目标的 Stripe API 密钥和回调密钥版本注入，只有付款专用入口使用。控制库 `platform_first_purchase` 通过受限函数分别授权 Web 和回调角色。签名、工作区、订单、金额币种、发布版本和环境范围均匹配才登记已付款并生成一条待审批作业。准备控制库时独立核对函数正文及权限，Web 发布缺就绪证明时停止。 [付款入口证据](../outputs/platform-independent-tls-20261215/formal-opening/portable-payment.log)
- 部署从实际 Cell 与媒体角色生成逐单材料绑定。Web 在审批和启动预留前核对内容及有效期，子进程在领取前独立校验同一订单。Worker 取得容量和外部资源所有权后才创建租户 Secret 或数据库。加拿大中部及爱尔兰通过真实本机 Node.js 子进程替身验收，从审批、单次领取到激活独立回读。Cell 不符、容量已满或归属不符时，租户 Secret 和数据库写入为零。 [双环境回归](../outputs/platform-independent-tls-20261215/formal-admission.tap) · [独立进程取证](../outputs/platform-independent-tls-20261215/formal-opening/installed-runtime.tap)
- 付款回归 15 项、开通回归 106 项、Web 入口 37 项、部署与删除命令 44 项，均通过且无失败。付款和开通组各跳过 1 项原实库测试。默认 Web 启动进程另验 1 项通过。模拟现有控制库补装付款函数仅写入一次，订单及迁移账本不变。 [验收命令与分组记录](../outputs/platform-independent-tls-20261215/formal-opening/verification.md)
- **范围与继续点。** 本轮只涉及本地代码和替身验证。未调用真实 Stripe、AWS 或数据库，未启用真实环境的首开开关。现行真实材料保持原样。独立改造进入正式环境材料核对，唯一下一步是用指定环境的实际 Stripe、固定凭据和逐单物理证据生成独立上线清单，另行批准后才执行。T4.2 已收尾，T4.3 正式切换暂停。 [测试及权限边界](../outputs/platform-independent-tls-20261215/formal-opening/verification.md)

以下保留各轮历史回执，状态、时限和审批均对应原记录。

<a id="platform-private-tenant-control-20261215"></a>
#### 租户管理私网 TLS 直连（2026-12-15，温尼伯，本地安装候选已验证）

- **完成。** 平台 Web 开通子进程从本单已审栈解析租户 ECS 服务、任务定义、运行任务和 ENI，并校验账户、区域、VPC、安全组、Cell、实例、镜像和固定 Secret。Management 经私网 9443 下发，Inspector 使用同一目标边界另行回读，并保留公网 443 的 `/health` 和 `/ready`。平台与每个租户各有独立的业务目标组，公网 443 下的租户管理路径返回 404。现行任务以 JWT 核对授权，并从固定版本的租户运行 Secret 派生 TLS 服务端身份。存储、控制库、Stripe 和 Web 子进程原流程保留。 [现行架构](saas-first-open-shared-alb-rds-change.md#traffic)
- **部署和退役。** `foundation:prepare` 接入新输入，`foundation:config`、常驻部署和删除兼容旧归属回执。现行前置准备范围为 DNS、ACM 和区域 RDS CA。旧环境预览列出 8443 和输出退役，核实没有在用旧规则、外部导入或启用中的旧开通后，先更新 Cell，再更新平台。历史 Trust Store 仍由独立删除流程按归属与消费者核对。 [命令与材料](saas-platform-aws-deploy-and-delete.md#第-0-步准备域名证书和区域-ca)
- **证据。** 定向离线共 116 项通过。准备与可移植部署 38 项，模板/IAM/费用 17 项，私网解析、传输及安全组 18 项，Management/Inspector 35 项，真实本机 Web 子进程 1 项，租户 HTTPS 及 JWT 7 项。平台子进程构建和源类型检查通过。另查旧 Launcher 测试 3 通过、1 失败，同一失败在改造前快照复现。第二套账号和区域已跑准备、配置、部署与 Web 替身及私网解析。现有正式首开的审批与运行角色绑定仍为 Sandbox，第二套环境的完整订单链未在本轮验证。 [准备与可移植性](../outputs/platform-private-management-20261215/portability.log) · [解析与 TLS](../outputs/platform-private-tenant-control-20261215/transport.log) · [Management/Inspector](../outputs/platform-private-tenant-control-20261215/runtime-direct.log) · [本机 Web 子进程](../outputs/platform-private-tenant-control-20261215/web-child.log) · [租户 HTTPS](../outputs/platform-private-tenant-control-20261215/tenant-backend.log)
- **范围、费用与继续点。** 两仓本地 JS/TS、配置、模板和文档有变更。真实 `aws_deploy_materials/target.json` 的 SHA-256 与开工前一致。AWS 账户调用、真实数据库连接、云端创建与删除、GitHub 推送、镜像发布、真实开通均为零。加拿大中部 730 小时基础月费 USD 94.80，移除旧 Trust Store 关联每月约节省 USD 4.02，新增常驻组件费用 USD 0。收到真实操作授权后，先按指定环境预览两仓固定版本、角色与旧入口依赖。T4.3 正式切换保持暂停。

<a id="platform-foundation-prepare-20261213"></a>
#### SaaS 常驻部署前置准备（2026-12-13，温尼伯，已实现并通过离线验收）

- **完成。** 新增 `npm.cmd run foundation:prepare`。预览读取目标和身份，按同一计划执行托管区、证书、Trust Store 和官方区域 RDS CA Secret 准备。按已确认批次复核已完成写入，准确绑定固定版本和摘要。支持外部 NS／ACM CNAME 交接和等待状态。通过后备份原文件并回填五个引用和 CA SHA-256。`foundation:config` 读取准备回执，逐字段提示缺项或冲突。 [部署手册](saas-platform-aws-deploy-and-delete.md#第-0-步准备域名证书和区域-ca)
- **离线结果。** 正式 npm 入口与 AWS 替身对照共 9 项，既有配置、部署、删除和 ECR 定向回归 112 项，正式可移植性 CLI 10 项，合计 131 通过、0 失败。覆盖五空引用计划、全新创建、已有全部复用、双环境 CA、外部 DNS、未知回执续跑、跨目标拦截及删除前外部引用变化拦截。准备完成后的回执实际进入 `deploy.json` 并可构造正式删除适配器。TLS 下载、DNS、AWS 和数据库取证在测试中使用本地替身。 [npm、适配器及配置回归](../outputs/platform-foundation-prepare-20261213/prepare-npm-final.log) · [定向回归](../outputs/platform-foundation-prepare-20261213/reused.log) · [双环境与删除 CLI](../outputs/platform-foundation-prepare-20261213/portability.log)
- **静态检查。** ESLint 无错误，保留 `permanent-target.mjs` 的一处既有警告。全目录类型检查在本机达到 Node 堆上限。排除 `outputs/` 内历史副本后，源码类型检查通过。 [ESLint](../outputs/platform-foundation-prepare-20261213/lint.log) · [源码类型检查配置](../outputs/platform-foundation-prepare-20261213/source-tsconfig.json)
- **范围与剩余项。** 真实 `aws_deploy_materials/target.json` 只做本地结构与摘要核对，五处原 `null` 及文件字节保持一致。AWS 账户调用、实际资源创建或删除、真实数据库连接、GitHub 推送和部署均为零。独占 DNS／证书／Trust Store 须在删除前核对实际归属与消费者。共享对象及消费者无法完整枚举的 RDS CA Secret 继续保留。新建 Trust Store 仍须提供获准的 CA PEM 和其私有 S3 固定版本。全新准备基础估算 USD 0.90/月，正式费率和未计项见部署手册。
- **唯一下一步。** 收到明确的真实 AWS 操作授权后，为指定环境生成首次只读预览。T4.3 正式切换保持暂停。

<a id="aws-virginia-default-vpc-retirement-20261210"></a>
#### 美东默认 VPC 退役（2026-12-10，温尼伯，已删除并回读）

- **范围与复核。** 用户指定删除 Sandbox 账户 `402010193138` 中美东区 `us-east-1` 的默认 VPC `vpc-0445f34991e9d03bb`。现场复核只剩六个默认子网、互联网网关、默认安全组、主路由表和默认网络 ACL。网卡、实例、VPC Lambda 配置、负载均衡器、RDS 子网组、API Gateway VPC Link、私有 DNS 和跨 VPC 关联均查无。首次预检查询旧安全组关联时未返回结果列表，写入为零。后续按准确 ID 独立查询，确认旧安全组 VA-01 `sg-0aa74032b233cfe0f` 在本批删除前已查无。 [首次预检](../outputs/aws-residual-inventory-20261203/virginia-default-vpc-retirement-2026-12-10T17-15-08-350Z.json)
- **执行与回读。** 复用现有资源删除适配器。AWS 确认 9 次写入，删除六个默认子网，解除并删除互联网网关，再删除 VPC。默认安全组、主路由表和默认网络 ACL 随 VPC 清理。温尼伯 11:16:34，独立回读确认本批的 11 个网络对象均已查无。写入范围仅为本批美东网络。 [执行与回读回执](../outputs/aws-residual-inventory-20261203/virginia-default-vpc-retirement-2026-12-10T17-15-52-330Z.json)
- **剩余项与下一步。** 本批无待删除项。等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。

<a id="aws-tokyo-default-vpc-retirement-20261210"></a>
#### 东京默认 VPC 退役（2026-12-10，温尼伯，已删除并回读）

- **范围与复核。** 用户指定删除 Sandbox 账户 `402010193138` 中东京区 `ap-northeast-1` 的默认 VPC `vpc-04c0afb6e33038cec`。现场复核确认其附属网络只有三个默认子网、互联网网关、默认安全组、主路由表和默认网络 ACL。网卡、实例、流日志、负载均衡器、RDS 子网组、API Gateway VPC Link、私有 DNS 和跨 VPC 关联均查无。
- **执行与回读。** 复用现有资源删除适配器。AWS 确认 6 次写入，依次删除三个子网、解除并删除互联网网关、删除 VPC。默认安全组、主路由表和默认网络 ACL 随 VPC 清理。温尼伯 11:12:59，独立回读确认全部 8 个对象已查无。写入范围仅为本批东京网络。 [执行与回读回执](../outputs/aws-residual-inventory-20261203/tokyo-default-vpc-retirement-2026-12-10T17-12-09-753Z.json)
- **剩余项与下一步。** 本批无待删除项。等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。

<a id="aws-mumbai-default-vpc-retirement-20261210"></a>
#### 孟买默认 VPC 退役（2026-12-10，温尼伯，已删除并回读）

- **范围与复核。** 用户指定删除 Sandbox 账户 `402010193138` 中孟买区 `ap-south-1` 的默认 VPC `vpc-01710b80e6d37104a` 及附属网络。现场复核只含三个默认子网、一个互联网网关、默认安全组、主路由表和默认网络 ACL。网卡、实例、负载均衡器、RDS 子网组、API Gateway VPC Link、私有 DNS 及跨 VPC 关联均查无。
- **执行与回读。** 复用现有 AWS 请求和资源删除适配器。AWS 确认 6 次写入，依次删除三个子网、解除并删除互联网网关、删除 VPC。默认安全组、主路由表和默认网络 ACL 随 VPC 清理。温尼伯 10:31:41，独立回读确认全部 8 个对象均已查无。写入范围仅为本批孟买网络。 [执行与回读回执](../outputs/aws-residual-inventory-20261203/mumbai-default-vpc-retirement-2026-12-10T15-30-43-731Z.json)
- **剩余项与下一步。** 本批无待删除项。等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。

<a id="aws-default-vpc-retirement-20261209"></a>
#### 默认 VPC 单项退役（2026-12-09 至 12-10，温尼伯，已删除并回读）

- 用户指定删除 Sandbox `ca-central-1` 默认 VPC `vpc-011dab69fff93972b`。实时回读确认 3 个默认子网、主路由表、默认网络 ACL、默认安全组、1 个互联网网关和自定义安全组 `sg-084d9069df6da2062`。无 EC2、RDS 实例或集群、ALB、NAT、VPC 端点或私有托管区。旧 ELB 目标组 `speedfeast-backend-prod-tg` 无负载均衡器、无目标，RDS 子网组 `default-vpc-011dab69fff93972b` 无实例或集群使用。 [VPC 回执](../outputs/aws-residual-inventory-20261203/default-vpc-dependencies-2026-12-09T19-28-40-759Z.json)
- **API 依赖。** `api.techlong.cloud` 仍映射 API `d5kdj3a0ai` 的自动部署 `$default`。路由 `nmitv56`（`ANY /{proxy+}`）引用集成 `3jkkbw2`，后者使用 VPC Link `73s8tg`，两张 AWS 托管 ENI 仍在用。Cloud Map 后端 `srv-gxg5zoptrcqudxch` 已查无。 [API 与后端回执](../outputs/aws-residual-inventory-20261203/default-vpc-api-dependencies-2026-12-09T19-29-39-288Z.json)
- **12 月 9 日授权和首次检查。** 用户确认同时删除上述具体路由、集成、VPC Link、旧目标组和 RDS 子网组。执行前 STS 返回 Sandbox CLI 会话已到期，当日 AWS 写入为零。批准范围包括该 VPC 的附属网络，排除 API 容器、公网域名映射和证书。
- **12 月 10 日执行及回读。** 刷新同一 `techlong-sandbox-user` 后，确认账户 `402010193138`、区域 `ca-central-1` 和资源绑定。删除路由、集成、VPC Link 和目标组。AWS 释放两张托管网卡后，删除自定义安全组、三个子网、互联网网关和 VPC。温尼伯 10:14:00 的独立回读确认上述网络对象、默认安全组、主路由表和默认网络 ACL 均已查无，API `d5kdj3a0ai` 及域名映射 `bp6bbz` 仍存在。本批复用统一删除入口和现有资源适配器。 [API 删除回执](../outputs/aws-residual-inventory-20261203/default-vpc-retirement-api-2026-12-10T15-10-53-428Z.json) [网络独立回读](../outputs/aws-residual-inventory-20261203/default-vpc-retirement-network-2026-12-10T15-12-53-207Z.json)
- **RDS 子网组补核。** 网络回执内 RDS 查询名重复拼接了 `vpc-`。后续按准确名称 `default-vpc-011dab69fff93972b` 查到该组，确认无 RDS 实例或集群依赖后删除一次，温尼伯 10:15:46 独立回读查无。 [RDS 删除与独立回读](../outputs/aws-residual-inventory-20261203/default-vpc-retirement-rds-2026-12-10T15-15-35-682Z.json)
- **剩余项与下一步。** 本批无待删除项。等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。

<a id="platform-portability-review-fixes-20261208"></a>
#### 可移植性六项审核修复（2026-12-08，温尼伯）

- 已完成，离线验收通过。短命令和原 `plan/apply` 入口继续使用。测试经正式配置生成、控制库初始化与续发、部署和删除入口执行，保留此前回执。 [部署与删除手册](saas-platform-aws-deploy-and-delete.md#50-目标配置部署和删除)

| 审核项 | 实际结果及写入计数 |
|---|---|
| 1 共享 Gateway 反例 | 部署和删除预览都返回 `MANAGED_GATEWAY_SHARED_WITH_OTHER_ROUTES`，S3 端点 `vpce-680daed5` 的全部关联为 `rtb-53cbd91d`、`rtb-11111111`。先批准删除计划再加入外部关联，`apply` 返回 `INCOMPLETE` 和同一错误码，获取执行锁前即停止。两个预览及该次 `apply` 的模拟 AWS 写入各为 0，端点与另一环境的关联仍在。DynamoDB 额外关联也以同一码拦截。 [Gateway 反例证据](../outputs/platform-deployment-portability-review-20261208/gateway-review.tap) |
| 2 空控制库 schema | 旧路径在 SQL 替身返回 `OFFLINE_CONTROL_SYSTEM_CATALOG_CREATE_REJECTED`，系统目录写入为 0。修复后换连接回读 38 张 `public` 业务表和 14 条迁移账本，初始化写入 1 个事务，复核写入 0。基线和迁移 SQL 文件字节保留。 [控制库证据](../outputs/platform-deployment-portability-review-20261208/control-review.tap) |
| 3 同名栈反例 | 两栈归属和角色匹配、换同域证书、`mode=install` 且无 `stackIds` 时，`alpine-platform` 和 `alpine-cell` 均返回 `INSTALL_STACK_NAME_OCCUPIED`。预览的模拟 AWS 写入为 0，无平台更新计划。模拟创建回执丢失后，其他批准的写入为 0，原计划续跑剩余 3 次模拟 CloudFormation 写入，回读后再按原计划的 CloudFormation 写入为 0。更新绑定两份物理栈 ID。 [同名栈及原计划续跑证据](../outputs/platform-portability-review-fixes-20261208/install-counterexample.tap) |
| 4 控制库环境记录 | 独立回读第二环境的 `123456789012`、`eu-west-1`、`alpine-cell`、`tenants.alpine.example.net` 及 Web 域名 `console.alpine.example.net`。历史 Sandbox 记录为 `inactive`，活动环境为本次目标。 [控制库证据](../outputs/platform-deployment-portability-review-20261208/control-review.tap) |
| 5 ECR 直推 | 工作流通过同一目标配置生成发布角色、OIDC 信任、会话允许账号和仓库策略。两环境均通过本地审批及上传回执验证。账号、区域、仓库或角色混用时，模拟 AWS 会话均为 0。实际门禁 CLI 在仓库混用时返回 `ECR_RELEASE_REPOSITORY_ARN`，AWS 步骤输出为空。 [ECR 证据](../outputs/platform-portability-review-fixes-20261208/ecr-branch-release.tap) |
| 6 四小时验收会话 | 可控时钟推进到过期时点，旧 Cookie 返回 `PLATFORM_PERMANENT_CONTROL_RECORD_READBACK`，部署写入为 0。`renew-session` 返回 `CONTROL_ACCEPTANCE_SESSION_RENEWED`，只写 1 条原会话。同版本部署返回 `ALREADY_READY`，部署写入、新增订单和 Web 再发布均为 0。凭据不进入日志。 [会话证据](../outputs/platform-deployment-portability-review-20261208/control-review.tap) |

- 正式 CLI 验收 9 项、部署与删除等原定向回归 105 项、Web 回归 36 项、ECR 回归 16 项，合计 166 通过、0 失败。CLI 重跑覆盖第二环境首次安装、更新、重复执行、错配拦截、发布失败保留 RDS 与租户数据、共享资源删除边界。镜像摘要、ECR 回执、应用 HTTPS 和数据库均使用本地替身。另有本机 HTTP 入站测试。 [测试命令](../outputs/platform-portability-review-fixes-20261208/commands.txt) · [短命令回执](../outputs/platform-portability-review-fixes-20261208/foundation-npm.log) · [CLI TAP](../outputs/platform-portability-review-fixes-20261208/portability.tap) · [原回归 TAP](../outputs/platform-portability-review-fixes-20261208/reused-regressions.tap) · [Web TAP](../outputs/platform-portability-review-fixes-20261208/web.tap) · [本机 HTTP TAP](../outputs/platform-portability-review-fixes-20261208/web-loopback.tap)
- 本轮实际 AWS 调用、真实数据库连接、GitHub 推送或派发、镜像发布和真实资源删除均为零。真实环境待获批后核验。已批准安装的续跑证据覆盖丢失创建回执，若进程被强制结束并留下 `ACTIVE` 锁，先核验该锁及提供者状态。唯一继续点为收到目标环境及实际操作授权后生成该环境的计划。T4.3 正式切换保持暂停。

<a id="platform-deployment-portability-20261208"></a>
#### 常驻部署及整套删除工具可移植化（2026-12-08，温尼伯）

- 状态为已实现、离线验收通过。开始时按用户确认的可移植性修改清单对齐三个继续点。目标配置贯通基础设施、控制库、发布验收和删除。首次安装使用仓库内模板，更新核对准确栈 ID 和现场 Original。复用既有变更集比对、环境锁、原生 TLS、`0014` 账本、Web 回读和删除排空。外部复用的 Gateway 缺少关联时列明缺项，由资源所有者另审。本轮实际 AWS API、真实数据库连接、云端部署和资源删除均为零。 [可移植性修改清单](saas-platform-aws-deployment-portability.md) · [简明用法](saas-platform-aws-deploy-and-delete.md#50-目标配置部署和删除)

| 检查点 | 实际完成与证据 |
|---|---|
| 当前 Sandbox 回归 | 从实际 CLI 复现原栈名、ALB、ECR、域名与 RDS 标识。保留原命令、回执和已有版本兼容入口。 |
| 第二环境首次安装 | 使用不同账户、区域、AZ、域名、资源名及 ECR。无需预存两栈 Original 或旧交接材料，从 `plan/apply` 完成两栈创建和 Web 发布模拟。两套目标绑定同一合成 Web 镜像摘要，第二域名通过 HTTPS 请求模拟和实际 Web Host 校验。另从控制库正式入口用替身验证空库创建、14 条账本、两个固定版本登录、独立回读和重复验证。 |
| 更新与重复执行 | 以实际物理栈 ID 更新，重复同版返回 `ALREADY_READY`。Web 更新失败时回读确认原版恢复，RDS 和租户样本仍在。整套删除入口及资源删除请求均为零。 |
| 跨环境材料 | 身份、物理栈 ID、域名、镜像、Secret 和控制库回执错配均拦截，模拟 AWS 写入为零。已有共享 Gateway 缺关联时列明实际缺项。 |
| 删除隔离 | 使用实际删除 CLI 在替身里完成入口冻结、排空、两栈删除、RDS 和任务定义核销及独立回读。另一环境、共用 VPC、应用路由表、端点和 DNS 区保留，本环境专用关联消失。再次按同一清单回读时业务写入为零。 |

- 本地证据包括 PowerShell 短命令及带空格目录回执、5 组可移植性验收及 1 组控制库验收、105 项复用回归及 36 项 Web 回归。所有云端和 SQL 行为由本地替身提供，Web Host 另有本机 HTTP 证据。 [短命令](../outputs/platform-deployment-portability-20261208/foundation-npm.log) · [可移植性 TAP](../outputs/platform-deployment-portability-20261208/portability.tap) · [复用回归 TAP](../outputs/platform-deployment-portability-20261208/reused-regressions.tap) · [Web TAP](../outputs/platform-deployment-portability-20261208/web-ingress.tap) · [本机 HTTP TAP](../outputs/platform-deployment-portability-20261208/web-loopback.tap)
- 本轮修改的 TypeScript 入口通过定向类型检查。附加的全仓类型检查因 Node 堆内存耗尽以退出码 134 结束。 [类型检查记录](../outputs/platform-deployment-portability-20261208/typecheck.log)
- 剩余为获批环境的实际资源、运行镜像、私网数据库和云端操作验收。唯一继续点为收到环境及实际操作授权后按新入口生成该环境的计划。T4.3 正式切换保持暂停。

<a id="aws-resource-inventory-tool-20261206"></a>
#### AWS 资源盘点正式入口（2026-12-06，温尼伯）

- 盘点、服务侧回查和审核表生成已纳入 `ops/platform-hosting-deploy-v1`。`inventory-resources.mjs scan` 核对指定账户与身份，读取选定区域和全局资源并生成两份配套文件。`render` 从存档证据离线出表。临时输出目录可以独立整理，正式入口位于源码目录。 [执行入口](../ops/platform-hosting-deploy-v1/inventory-resources.mjs) · [命令用法](saas-platform-aws-deploy-and-delete.md#盘点-aws-资源并生成审核表)
- 102 项离线测试通过，涵盖分页、只读范围、查询失败和原文件防覆盖。用原盘点证据重建审核表，126 个编号及物理目标均与历史清单一致。新区域的编号由同一选择器核对。原清单与回执保留，AWS 调用和资源写入均为零。后续按用户指定的范围运行盘点或凭同批清册执行统一删除。 [入口测试](../tests/resource-inventory-cli.test.mjs) · [表格测试](../tests/resource-inventory-review.test.mjs)

<a id="aws-residual-unified-retirement-20261204"></a>
#### 残留资源统一删除入口（2026-12-04，温尼伯，离线验收通过）

- `delete-platform.mjs resources` 支持清单单号、多号及连续范围。程序从封存清册确定物理目标，与人读清单交叉核对。复用 AWS Profile、账户绑定、资源适配器和精确回读，加入 IAM 内联与版本清理、SSM 一次多名操作、EC2 密钥对、API Gateway v2 与预算适配。现有整栈 `plan/apply` 保留。 [命令行用法](saas-platform-aws-deploy-and-delete.md#按审核编号删除资源)
- **离线验证 94 项通过。** 模拟传输覆盖同一入口预览、八项参数批量删除、IAM 与 ECS、拒绝漂移和真实依赖、部分结果和重试不重复写入。另用当前清册同源数据和替身匹配 GL-18、GL-45、CA-58 至 CA-66 共 11 项。云端调用和 AWS 写入为零。 [入口测试](../tests/resource-retirement-cli.test.mjs) · [编号绑定测试](../tests/resource-review-selection.test.mjs)
- **唯一继续点。** 等待用户指定下一批清单编号，再使用统一入口处理。栈管理成员、账户身份或未支持的独立类型在结果中列出阻塞，整栈继续沿用现有清单。旧逐项脚本和回执保留作历史。

<a id="aws-residual-ca58-ca65-20261204"></a>
#### CA-58 至 CA-65 单批删除（2026-12-04，温尼伯，已完成）

- 同一 Sandbox 身份核实 `ca-central-1` 的八个准确参数名及元数据，确认与原盘点匹配。没有可用 ECS 集群、旧 VPC 运行或等待的 EC2、原独立 RDS。旧 API `d5kdj3a0ai` 的私网集成指向 Cloud Map `srv-gxg5zoptrcqudxch`，本轮回读注册实例为零。API 及其网络配置保留。
- AWS 接受一次 `DeleteParameters`，应答八项已删除、无无效项。独立 `DescribeParameters` 按同八个准确名称查无。参数值读取和其他资源写入均为零。继续等待用户决定其余清册项目。 [首次只读预检](../outputs/aws-residual-inventory-20261203/ca-58-ca-65-retirement-2026-12-04T21-26-10-812Z.json) · [删除与回读回执](../outputs/aws-residual-inventory-20261203/ca-58-ca-65-retirement-2026-12-04T21-27-06-020Z.json)

<a id="aws-residual-ca66-20261204"></a>
#### CA-66 单项删除（2026-12-04，温尼伯，已核销）

- 用户指定退役旧 Cell ECS 集群 `arn:aws:ecs:ca-central-1:402010193138:cluster/cell-sandbox-1`。同一 Sandbox 身份对准确 ARN 回读为 `INACTIVE`，活跃服务、运行和等待任务、注册实例均为零。该状态即 ECS 删除终态，历史记录仍可能可见。本次 AWS 写入为零。继续等待用户决定其他清册项目。 [服务回执](../outputs/aws-residual-inventory-20261203/ca-66-readback-2026-12-04T21-21-41-791Z.json) · [AWS 删除状态说明](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DeleteCluster.html)

<a id="aws-residual-gl45-20261204"></a>
#### GL-45 单项删除（2026-12-04，温尼伯，已核销）

- 用户指定删除 GL-45，即客户托管策略 `TechlongSandboxFirstAcceptanceCellExecutionBoundary`（PolicyId `ANPAV3GNMXTZL4VMJHXXZ`）。GL-18 回读时该策略的权限边界使用数为零。当前身份核对返回 `Your session has expired`，AWS 写入为零。 [上次 GL-45 回读](../outputs/aws-residual-inventory-20261203/gl-18-retirement-2026-12-03T17-13-37-631Z.json)
- 同一 Sandbox 登录恢复后，单项入口按准确策略 ARN 回读返回 `ALREADY_ABSENT`。独立的第二次 `GetPolicy` 返回 `NoSuchEntity`。本次 AWS 写入为零，具体由谁移除未核实。唯一继续点为等待用户决定其他清册项目。 [单项执行入口](../outputs/aws-residual-inventory-20261203/retire-gl45.mjs) · [核销回执](../outputs/aws-residual-inventory-20261203/gl-45-retirement-2026-12-04T21-07-01-983Z.json)

<a id="aws-residual-gl18-20261203"></a>
#### GL-18 单项删除（2026-12-03，温尼伯，已完成）

- **授权与实际结果。** 用户指定 GL-18，即旧 Cell IAM 角色 `TechlongSandboxFirstAcceptanceCellExecutionRole`（RoleId `AROAV3GNMXTZESNMKM56K`）。获批范围含角色本身及其内联策略。用作权限边界的客户托管策略另列 GL-45。首次 AWS 身份核对因现有 `techlong-sandbox-user` 登录到期停止，独立诊断得到 `Your session has expired`，AWS 写入为零。 [停止回执](../outputs/aws-residual-inventory-20261203/gl-18-retirement-result.json)
- **恢复后核对。** 同一 Sandbox 登录已恢复。四区回读 11 座存续 CloudFormation 栈，使用该角色的栈、关联实例配置和附着的托管策略均为零。第二项内联策略 `PermanentFoundationCellTagsV1` 是给原 Cell ECS 集群补的标签权限。 [初次预检](../outputs/aws-residual-inventory-20261203/gl-18-retirement-2026-12-03T17-12-45-543Z.json) · [原权限回执](../outputs/platform-live-deploy-20261201/permanent-foundation-cell-tag-iam-installed.json)
- **执行与回读。** 三次成功写入，删除该角色的两项内联策略和角色本身。随后按原角色名称回读查无。独立的 GL-45 客户托管策略仍在，权限边界使用数为零。其余清册项等待用户决定。历史常驻部署配置引用了旧角色，若复用该配置需另行绑定有效执行角色。 [删除与回读回执](../outputs/aws-residual-inventory-20261203/gl-18-retirement-2026-12-03T17-13-37-631Z.json)

<a id="aws-residual-inventory-20261203"></a>
#### Sandbox AWS 残留资源四区盘点（2026-12-03，温尼伯）

- **只读盘点已提交审核。** 使用原 Sandbox 身份完成东京、孟买、加拿大中部、弗吉尼亚北部及全局服务的 400 条 AWS CLI 资源查询。直接回读对象 240 项，含默认设施，126 项生成单独审核编号。加拿大中部确认旧独立 SpeedFeast API、域名、证书、VPC Link 与托管 ENI 的绑定。两座 ECR 各 2 个镜像，分别仍受原栈管理。美东两张无绑定证书、一组自定义安全组及一个密钥对均单列。上轮平台与 Cell 集群准确回读为 `INACTIVE`。AWS 无资源写入、IAM 更新、删除、数据库连接或凭据读取。 [审核清单](../outputs/aws-residual-inventory-20261203/aws-residual-review.md) · [脱敏读证](../outputs/aws-residual-inventory-20261203/inventory-evidence.json)
- **剩余项与唯一继续点。** 注册域列表被拒绝，FSx、Redshift 及 App Runner 部分范围未核实，已逐项登记。旧索引中的 4 个 EIP 和 4 份快照按准确 ID 查无。等待用户按审核编号确认处置范围。清册无删除授权。T4.3／T4.4／T5 状态不变。

<a id="platform-delete-scoped-apply-20261203"></a>
#### SaaS 正式删除入口补强（2026-12-03，温尼伯）

- **复用与改动。** `delete-platform.mjs` 复用原 `scope`、栈和资产身份、数据库处置、冻结、摘要与单次提交记录。新增定向盘点，按物理对象核对栈成员、导出依赖和附属资源。接入实际退役中发现的 S3 删除策略保护和 RDS 备份检查。已指定保留的 ECR 按身份回读，依旧为待删除栈成员时预览阻断。明确批准跳过 SQL 排空时，回执标记 SQL 活动未查，并保留运行资源冻结和 RDS 物理身份检查。 `apply` 默认把回执写在清单旁的 `delete-evidence`。 [原配置结构](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.local.config.json) · [原现场删除回执](#platform-permanent-delete-old-entry-stop-20261202) · [命令用法](saas-platform-aws-deploy-and-delete.md#命令行用法)
- **离线证据，78 项通过。** 真实 CLI 入口通过模拟 AWS 传输生成定向清单、提交一次栈删除、逐项回读并保留指定 ECR。同清单重复执行写入为零。定向回归另覆盖新依赖、保护开关、备份范围、等待或失联、S3 策略漂移、旧全量模式和共享部署 CLI。 [CLI 测试](../tests/platform-permanent-delete-cli.test.mjs) · [盘点测试](../tests/platform-permanent-delete-inventory.test.mjs) · [资源测试](../tests/platform-permanent-delete-resources.test.mjs) · [资产测试](../tests/platform-permanent-delete-assets.test.mjs) · [排空测试](../tests/platform-delete-drain.test.mjs)
- **范围、剩余项和唯一继续点。** AWS 调用、数据库连接、真实删除、部署、IAM 变更和 GitHub 推送均为零。本版还没有云端执行回执。下次有明确下线授权时，用最新环境配置生成一次 `plan`，确认摘要后执行 `apply`。T4.3 正式逐库切换与 T4.4／T5 继续暂停。

**2026-12-02（温尼伯）｜Sandbox SaaS 已核销本套环境的已确认余项，两座 ECR 保留。** 平台基础栈、ALB、旧媒体和 Buyer CDN、专属 S3 与网络、Sandbox 子域、Cell 配套、Aurora 最终快照及已核定旧 Bootstrap 配套均已删除。两座 ECR 各保留两个镜像。跨流程的共享证据和协调资源、默认 VPC 与注册根域保留。旧任务定义和两个 Secret 继续由 AWS 异步完成。当前没有剩余可提交的已核定删除。T4.3 正式逐库切换与 T4.4／T5 保持暂停。 [扩围删除及费用资源回读](#platform-permanent-delete-old-entry-stop-20261202)

**2026-12-01（温尼伯）｜SaaS 常驻部署第 2 步已完成。** 同一私有控制库已完成 `0011–0014` 并独立回读 14 条账本。Web 与 Stripe 两套运行身份和固定 Secret、一笔合成订单及付款均已独立回读。部署入口已验证控制库就绪回执，临时 CloudShell、ENI、安全组及入站均已核销。第 3 步进行中。本地 Web 预览已生成。访问栈 IAM 补件已执行并独立回读，现有角色及权限边界准确更新，两份固定版本 RDS Secret 的读取模拟均通过。Web 云端只读发布预览已独立核对。平台仅三项 Web 变更，平台基础设施与 Cell 均为零。实际发布和现场验收清单已封存。12 月 2 日同范围只读刷新通过，IAM 固定版本权限和云端预览重新核对，原 PowerShell 私密验收会话已匹配。12 月 2 日 SaaS Web 已发布且现场验收通过。ECS 固定摘要、健康目标、域名和同一控制库已独立回读。浏览器健康与登录通过，匿名订单访问返回未授权。用户已明确恢复 T4.3 的 SaaS 控制库测试数据迁移一项。修正后的 Neon 只读盘点已通过。源库和 Sandbox RDS 只读盘点均已通过，临时访问已撤回。用户再次暂停 T4.3。两库盘点回执保留，测试数据导入及租户库切换暂停。本轮 CloudShell、ENI 和临时安全组已核销，原私有 RDS 保持。用户已明确恢复 Neon 测试数据导入。原 Neon 至当前 Sandbox RDS 的一次性数据导入、独立回读和临时入口撤回已封存并离线验收。准确导入清单已获批准。原 Neon 导出的一次尝试已用尽，停在只读阶段，未生成加密包。Neon 的 11 条只读查询已完成，套餐引用的模板版本未通过新增计划约束。保留原模板状态的修正已通过 PostgreSQL 16.14 合成演练。单条新模板状态补件已获批准。本机加密包已重封存并验证。预检第一次 STS 请求返回通用错误，本机 CLI 缓存先前已到期。操作者已刷新原 Sandbox 登录，缓存有效。准确 STS 补核与五项原预检已通过，新临时安全组就绪。导入命令在私密输入阶段停止，尚未启动 psql。临时 RDS 入站与出站已撤回。CloudShell、ENI 和临时安全组均已核销，RDS 未连接或写入。私密输入前移修正已通过离线校验。前移私密输入的新一轮清单已获批准，Sandbox 预检与临时安全组准备通过。Sandbox SaaS 控制库的 38 条旧测试记录和一条管理员凭据已提交并独立回读。本轮临时入站、出站、CloudShell、ENI 和安全组已全部核销。T4.3 正式逐库切换与 T4.4／T5 仍暂停。该导入批次已无待执行的云操作。 [迁移检查点](#t43-sandbox-control-test-data-20261202) [SaaS 部署检查点](#platform-live-deploy-web-step3-local-preview-20261201)

**2026-12-01 · T4.3 原暂停记录。** 原 16 次读证清单仍未执行，保留供追溯。12 月 2 日仅恢复 SaaS 控制库测试数据迁移。 [暂停记录](#t43-pause-20261201)

<a id="t43-sandbox-control-test-data-20261202"></a>
#### T4.3 Sandbox SaaS 控制库测试数据迁移（已完成）

- **2026-12-02（温尼伯）范围。** 用户明确要求把原 SaaS Neon 测试数据迁到当前私有 RDS `techlong_control`。源库保留。已上线 Web、控制库迁移账本和验收记录保留。现阶段仅核对已有结构和迁移工具并准备准确盘点范围，未连接数据库或调用 AWS。租户库、正式切换、T4.4 及 T5 均暂停。
- **完成项和证据。** 本地复用 Neon 端点指纹、现网 RDS OID 及证书、原四 schema 结构与上线验收回执。原 SQL 导入仅支持结构。新增受限盘点入口并离线通过表清册、SQL 摘要和错误批准拦截检查，覆盖源 43 表、目标 45 表，两端完整 SQL 尚未实连。只输出行数、固定状态分类、列元数据和指定邮箱存在计数。已核对现网 Sandbox 首次购买与 Stripe 回调仍可写，导入需保护在用记录、阻断旧任务和旧资源绑定的恢复。历史会话、可重放的支付或开通状态与管理员凭据按实际盘点单列。本轮 AWS 调用与数据库连接、写入均为零。 [盘点入口](../outputs/t43-first-cutover-20261201/control-test-data-inventory.mjs) · [目标只读 SQL](../outputs/t43-first-cutover-20261201/control-test-data-target-readonly.sql)
- **已批准盘点范围。**只读盘点清单 SHA-256 `4afaf80aafd56fd8a426bb30943c808b2d506a8f5ea57d0a06795f7e5b3d7156`。每库最多一个只读事务，原 Neon 成功后才准备目标私网入口。仅允许本次 CloudShell 与临时安全组／规则的创建和撤回，AWS API 读取上限 26、临时网络写入上限 7。库数据写入和导出为零。盘点后锁定导入记录、依赖、冲突处理、PG18→16 验证和回退。本范围为测试数据一次性复制，Web 已在 RDS，无切换应用连接或租户库操作。 [待批清单](../outputs/t43-first-cutover-20261201/control-test-data-inventory.review.pending.json)
- **首轮盘点已批准并执行源库。** 原清单一次 Neon 连接成功，客户端 TLS 证书和端点、同库 OID、PostgreSQL 18 及只读事务均通过。汇总返回后，入口额外要求 `pg_stat_ssl` 后端字段为真，断言拒绝结果，实际字段值与汇总未输出。原连接已用尽。AWS、RDS 连接、数据库写入和数据导出均为零。 [源库停止回执](../outputs/t43-first-cutover-20261201/control-test-data-neon-first-attempt.stop.json)
- **已批准重试补件。** SHA-256 `be8c70b372c68a515b91fa3e3d231c08359ec872b0d367359b74e6f2a3e8da6e`。仅增加一次原 Neon 只读连接，沿用同一汇总 SQL；继续要求客户端证书和主机名验证，单列后端可见性。三项客户端 TLS 守卫及错误批准离线拦截通过，RDS SQL 字节不变，原 AWS 和 RDS 范围未用。源库通过后按原清单盘点目标，数据导入仍待核定。 [只读补件](../outputs/t43-first-cutover-20261201/control-test-data-inventory-neon-tls-supplement.review.pending.json)
- **Neon 盘点已通过。** 用户批准 TLS 补件后新增一次源库连接成功。原库 PostgreSQL 18.7，客户端 TLS 校验通过，池后端 `pg_stat_ssl` 显示 false。43 表中 28 表有行，准确邮箱匹配一名有效管理员且已有凭据。两条已付款订单、两条已付款记录，当前启用的 Stripe 条件匹配一条带提供方引用的订单。15 条历史任务中 1 条 pending、8 条 succeeded、6 条 canceled。只保存汇总，未导出数据或写库。唯一下一步为完成目标盘点和撤回。 [Neon 脱敏汇总](../outputs/t43-first-cutover-20261201/control-test-data-neon-inventory-20261202.json)
- **Sandbox 私网前置已通过。** 按原清单完成 6 次 AWS 只读。固定用户、私有且受保护的 RDS 16.14、目标安全组及两条原入站规则、指定 CloudShell 子网和临时组名称均核对通过。用户确认原 CloudShell 名称空闲且已有 RDS 密码。目标手动入口复用原 SQL 与区域 CA，模拟 psql 成功、失败、异常输出和本地回执守卫均通过。当前 AWS 写入、RDS 数据库连接和业务写入均为零。 [前置回执](../outputs/t43-first-cutover-20261201/control-test-data-target-preflight-20261202.json)
- **临时来源组已就绪。** 追加 3 次只读、3 次网络写入。新组 `sg-081bf19ba48c96d09` 无入站，唯一出站是到本次目标 RDS 安全组的 TCP 5432。RDS 入站规则尚未添加。下一步由用户打开原名的本次 CloudShell，确认专用 ENI 后再开放本次规则。 [网络过程回执](../outputs/t43-first-cutover-20261201/control-test-data-target-network-20261202.ndjson)
- **本次 RDS 入站已开启。** 同组 CloudShell ENI `eni-0d1178b555cac9e16` 和固定子网核对通过，新增规则 `sgr-006027d2d22c0ce79` 仅允本次来源的 TCP 5432。独立回读确认原入站两条均在。已交接一次只读 psql，收到回执即撤回，最迟 13:25:17Z 开始撤回。
- **两库盘点通过，访问已撤回。** 目标 `techlong_control` OID 16414、PG16.14、verify-full TLS 的只读回执已验证。源端与目标共有 43 表的列清单无差异，排序规则分别为 `C.UTF-8` 和 `en_US.UTF-8`。目标 45 表，验收草稿订单、待付款和 14 行账本均在，未见指定旧管理员、部署任务或首购联动条件命中的订单。旧管理员、两笔已付款订单和 1 条待执行部署任务已从源端确认。临时入站和出站各撤一次并独立回读，原入站两条保留。CloudShell、ENI、组终态尚待核销。两端写入或业务行导出均为零。 [目标汇总](../outputs/t43-first-cutover-20261201/control-test-data-target-inventory-20261202.json) · [撤回回执](../outputs/t43-first-cutover-20261201/control-test-data-target-network-20261202.ndjson)
- **2026-12-02（温尼伯）｜T4.3 再次暂停。** 用户已确认删除本轮 CloudShell，暂停时原清单内的 ENI 与临时组核销已启动。仅等待该收尾结果。Neon 与 Sandbox RDS 只读盘点保留，测试业务行未导出或导入，导入范围未定稿。恢复以用户明确指示为准。
- **暂停前的临时访问已核销。** 用户确认已删本轮 CloudShell。AWS 终态回读确认该组关联 ENI 为空，仅删除本轮临时组 `sg-081bf19ba48c96d09`，独立回读组已不存在、原私有 RDS 身份及保护保持。盘点批累计 AWS API 只读 20／26、临时网络写入 7／7。Neon 和 RDS 数据库写入、测试业务行导出、数据导入、Web 发布、真实任务领取均为零。T4.3 保持暂停。 [终态回执](../outputs/t43-first-cutover-20261201/control-test-data-target-network-20261202.ndjson)
- **2026-12-02（温尼伯）｜再次恢复本项。** 用户要求把 Neon 测试数据导入 AWS RDS，仅恢复 SaaS 控制数据一次性迁入当前 Sandbox `techlong_control`。复用两端盘点、原 Web 和现场验收回执。当前为本地实现和离线验收，按准确清单另审真实导出、导入和临时私网访问。
- **本地实现与验证。** 复用同一 Neon 端点指纹、Sandbox RDS 的 OID 与区域 CA、两库盘点、目标原验收回执和 CloudShell 私网门禁。已实现十表 38 条业务行投影、密封交接、一次写入及新连接对账，另新增一条指定管理员 PBKDF2 凭据。已付款历史保留金额、状态和原 ID，旧 Stripe 引用、旧任务、租户绑定、会话和密码摘要留在源端。旧产品和套餐在目标标为停用。独立便携 PostgreSQL 16.14 合成演练确认写入、独立回读、注入失败整事务回滚、重复写拒绝，测试实例已停止并清理。私网范围与密文门禁模拟通过。本轮 Neon、RDS 和既有数据库实连为零，AWS 操作为零。 [合成演练回执](../outputs/t43-first-cutover-20261201/control-test-data-import-rehearsal.json) · [导入入口](../outputs/t43-first-cutover-20261201/control-test-data-import.mjs)
- **已批准的准确导入清单。** SHA-256 `d13f342a9d22ac9ea4ec2e343956923ffcc2679fcc800d7dafac866f083815d3`。源库一条只读连接，目标一次写入事务及独立只读回读。另开一次当前 Sandbox VPC CloudShell，最多 26 次定向 AWS 只读、7 次临时网络写入，5432 最长开放 10 分钟。源端和目标已上线验收数据保留，目标冲突或状态改变则中止，未知结果不自动重放。其他 T4.3 切换和 T4.4／T5 暂停。 [待批导入清单](../outputs/t43-first-cutover-20261201/control-test-data-import.review.pending.json)
- **2026-12-02（温尼伯）｜导入范围已批准。** 清单 SHA-256 `d13f342a9d22ac9ea4ec2e343956923ffcc2679fcc800d7dafac866f083815d3` 已复核。原 PowerShell 式本机私下输入一次性迁移口令，先从固定 Neon 只读导出至加密文件。只有密封回执通过才启动 AWS 私网入口。当前尚无实库连接或 AWS 操作。
- **首次导出停止。** 已记录本机一次性启动回执和操作者返回的 `NEON_READ_ONLY / IMPORT_CONTROL_FAILED`。原入口把连接、查询和投影校验错误合并输出，确切原因、连接是否成功和完成查询数未知。尚无密封文件或导出回执。AWS、RDS 实连及目标写入全部为零。 [停止回执](../outputs/t43-first-cutover-20261201/control-test-data-import-export-first-attempt.stop.json)
- **已批准的 Neon 导出重试。** SHA-256 `f6f258c7992b38f528ffb8f2f619f9927f4081a128deb32bbe4f054000fd2559`。保持十张表、38 行上限和 TLS／只读守卫，只加 1 次源连接，分步记录失败位置。如十表读取完成但校验失败，仅保留本机加密的隔离包，便于不连库修复；原 AWS、RDS 范围仍未用。 [补件](../outputs/t43-first-cutover-20261201/control-test-data-import-export-retry.review.pending.json)
- **2026-12-02（温尼伯）｜源库重试已批准。** 补件摘要与离线检查均匹配。需在本机交互终端输入迁移口令，当前等待重试回执。AWS 和 RDS 仍在密封回执之后。
- **源库读取完成，卡在旧套餐模板校验。** 操作者回执 `SOURCE_VALIDATE / plans.template_version_id / CATALOG_RELATIONSHIP`，源连接成功且 11 条 SELECT 均完成。本机密封隔离包 SHA-256 `63a14affbebc54ddfb02286837a32248f13a1883a12c4990c76a0a6db3706b93` 已核对。原导出就绪回执未生成。AWS、RDS 实连、目标写入均为零。保留隔离包，先只做本地检验与修正。
- **离线定位完成。** 操作者从同一加密隔离包得到 38 条业务行，仅 1 个同产品模板原状态为停用、0 个模板版本需变更。准备在一次导入事务内暂用启用状态插入该模板，套餐插入后、提交前仅将本次新增模板恢复为原停用状态。沿用现有触发器，其他记录与版本状态保持。 [本机诊断回执](../outputs/t43-first-cutover-20261201/control-test-data-import-catalog-classified.json)
- **导入修正已通过离线演练。** PostgreSQL 16.14 模拟目标实际验证 38 条业务行、1 条新凭据、1 个本次新增模板恢复停用、0 个版本更新、原夹具与 14 条账本保持。新连接读回原最终状态，失败回滚、重复写拒绝。便携实例已停和清理。 [演练回执](../outputs/t43-first-cutover-20261201/control-test-data-import-catalog-scope-rehearsal.json)
- **已批准的单条模板状态修正。** SHA-256 `0c343894ef3e6be31bf52ed4e403d3c26f0fe4734ca12c13dff4ab97bd6ead1a`。复用加密隔离包，新增 Neon 读取为零。RDS 仍为原一次性事务加一次独立回读，批准后只增加同一事务内对本次新模板状态的一次恢复写。原 AWS 临时私网范围保持。 [待批补件](../outputs/t43-first-cutover-20261201/control-test-data-import-catalog.review.pending.json)
- **单条模板状态补件已批准。** 摘要与本地校验已复核，已交接本机原迁移口令重封存。未重连 Neon，AWS 和 RDS 均待就绪回执。
- **加密包已重封存。** 本机回执绑定同一隔离包、原导入批准与单条状态补件，核对 38 条业务记录、一条模板状态恢复和零版本更新。源采样时间保留，重封存新增 Neon 连接为零。原 AWS 私网流程已进入执行。 [重封存脱敏回执](../outputs/t43-first-cutover-20261201/control-test-data-import-export.receipt.json)
- **加密包通过，AWS 预检停在首次 STS。** 38 条记录、剪贴板传输命令及摘要已核验。14:45:06Z 尝试一次准确身份查询，返回 `T42_PROFILE_CLI_PROVIDER_ERROR`，未取得可用身份。本机短缓存 13:44:47Z 到期。准备后续的原五项预检、AWS 写入、RDS 连接均未执行。无新增 Neon 连接。 [停止回执](../outputs/t43-first-cutover-20261201/control-test-data-import-preflight-first-attempt.stop.json)
- **登录已刷新，补核待批准。** 新缓存有效。补件 SHA-256 `a8efb8d965c2d80bb2d66f053bab9cec554811d2be6c8e4da52a1e1120d857dc` 只增加一次准确 `GetCallerIdentity`。身份匹配后续跑原未用的五项预检及后续操作，原失败请求保留。补件离线验证六项顺序、身份不符即停和旧日志守卫。 [身份补核清单](../outputs/t43-first-cutover-20261201/control-test-data-import-preflight-resume.review.pending.json)
- **身份补核及原预检通过。** 已执行批准的一次准确 STS，匹配固定 Sandbox 身份。随后完成原五项预检，目标私有 RDS、原入站和子网匹配。新临时组 `sg-0eceeb6b5c0a493b9` 已锁为零入站、唯一 TCP 5432 到 RDS 出站，待用户打开本次 CloudShell。RDS 入站、连接和 SQL 写入仍为零。 [预检回执](../outputs/t43-first-cutover-20261201/control-test-data-import-preflight-20261202.json) · [网络过程](../outputs/t43-first-cutover-20261201/control-test-data-import-network-20261202.ndjson)
- **本次导入入口已开放。** CloudShell 的专用 ENI `eni-03f406377ff371046` 核对通过。仅新增 TCP 5432 入站 `sgr-0689583b8a2a1e6bb` 并独立回读，原规则保持。已交接单次加密导入和提交后回读，收到终态立即撤回，最迟 16:08:32Z 开始自动撤回。 [网络过程](../outputs/t43-first-cutover-20261201/control-test-data-import-network-20261202.ndjson)
- **导入停止，临时规则已撤回。** 操作者回执匹配原导入与模板补件，`stage=PRIVATE_INPUT`、`sqlState=null`、`commitConfirmed=false`。该阶段在本地尝试标记和首个 psql 之前，目标连接、写入与独立回读均为零。收到停止回执后临时入站和出站已撤回并回读，等待删除该 CloudShell 后核销 ENI 和组。源加密材料保留，不重跑。 [停止回执](../outputs/t43-first-cutover-20261201/control-test-data-import-target-result-20261202.json) · [网络过程](../outputs/t43-first-cutover-20261201/control-test-data-import-network-20261202.ndjson)
- **本次导入的临时访问已全部核销。** 用户已删除 CloudShell。发现关联 ENI 释放后，按原授权删除唯一临时组 `sg-0eceeb6b5c0a493b9`，独立回读组已消失且原私有 RDS 保持。合计 21 次 AWS API 读取尝试（含原失败 STS）和 7 次临时网络写入。目标连接和数据写入为零。已封存源包保留，先离线改善输入交接。 [核销回执](../outputs/t43-first-cutover-20261201/control-test-data-import-network-20261202.ndjson)
- **私密输入交接已离线修正。** 新入口明确提示新密码长度和两次一致要求，先在 5432 入站关闭时验证口令、密码、加密包及 SQL。匹配就绪摘要后才允许网络入口进入开放阶段，操作者在同一进程输入对应的非秘密 RUN 指令才会启动 psql。五项合成入口检查和网络就绪／期限守卫分别通过。旧入口与旧终态回执保留。无新的 AWS 或数据库调用。 [新输入入口](../outputs/t43-first-cutover-20261201/control-test-data-import-input-gate.mjs)
- **已批准的本轮范围。** SHA-256 `251718cb700adbb393668859575ccef793fdeff0ab42fae4e21f3194c6d09875`。使用同一源快照、38 条业务记录和一条新管理员凭据；同一临时事务内恢复一条模板停用状态。无新 Neon 调用。仅重建本次临时 CloudShell 私网环境，AWS 定向只读最多 26 次、临时写入最多 7 次。入站开放前须收到本次就绪回执。 [待批范围](../outputs/t43-first-cutover-20261201/control-test-data-import-input-gate.review.pending.json)
- **新一轮预检和临时来源准备通过。** 清单 `251718cb700adbb393668859575ccef793fdeff0ab42fae4e21f3194c6d09875` 获批。6 项原预检通过，随后实际创建并回读 `sg-0f67a7b7ead5e7f7a`，零入站，唯一出站是目标 RDS 的 TCP 5432。等操作者核对私密输入并回传本次就绪标记。RDS 入站和连接为零，无新增 Neon 读取。 [新网络回执](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-network-20261202.ndjson)
- **私密输入已达到启动等待点。** 首次在等待非秘密 RUN 时收到不匹配输入后退出，回执为 `RUN_SIGNAL_MISMATCH`。RDS 入站仍为零，未启动 psql。已让操作者在同一 CloudShell 重做本地输入，先回传就绪行并保留进程等待，之后才开放入口。 [本机停止记录](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-input-stops-20261202.ndjson)
- **第二次 RUN 等待退出，已修正终端交互。** 启动阶段未触发 psql，RDS 入站保持关闭。查明原入口对空行或非精确指令立即退出，且启动指令没有回显。新终端工具复用原封存程序，仅替换等候逻辑，安全地跳过不匹配行、显示非秘密输入，保留精确命令、原期限、取消和一次写入守卫。合成检查已验证正常、误输、超时与取消。无新增 AWS 请求或数据库操作。终端工具摘要 `adbf71df377cc9b50300beeaa6996f3b949907288ff41f725222b4e596c55ef0`。 [终端修正入口](../outputs/t43-first-cutover-20261201/control-test-data-import-terminal.mjs)
- **就绪回执匹配，已开放本次入口。** 实际 CloudShell `eni-0b14e853aaf1435fe` 与本轮专用组一致，绑定原加密包与一次性等待进程。独立回读确认只新增 `sgr-05a5af15907fa49c4` 的专用 TCP 5432 入站。已交接对应 RUN 指令；等导入提交、独立新连接回读和撤回。 [就绪回执](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-input-ready-20261202.json) · [网络过程](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-network-20261202.ndjson)
- **正式导入和独立回读通过，临时 5432 已撤回。** 原加密包、批准摘要和就绪进程全部匹配。目标 RDS 一次事务提交 38 条测试记录及 `veinyang@gmail.com` 的一条新凭据。独立只读连接回读全部行数、原验收夹具、14 条原迁移账本及本次新增模板还原停用。旧任务、旧执行、旧会话及旧支付引用导入均为零。新 Neon 调用和实际 Stripe 扣款为零，Webhook、Web 和 AWS 应用绑定未变。入出站已撤销并独立回读，等待操作者删除本次 CloudShell 后核销 ENI 和组。 [数据库回执](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-target-result-20261202.json) · [网络回执](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-network-20261202.ndjson)
- **Sandbox 测试数据导入及收尾已完成。** 操作者确认删除本轮 `techlong-t42-rds-verify`。独立 AWS 回读确认 `eni-0b14e853aaf1435fe` 已释放，专用组 `sg-0f67a7b7ead5e7f7a` 已删除，原 RDS 配置和访问绑定核对通过。复用本轮网络撤回入口和独立数据库回执。守卫清单实际使用 19 次 AWS 只读、7 次临时网络写入，其中核销阶段 6 次只读、1 次删除专用组。目标数据库一次提交、一次独立回读，新增 Neon 调用、实际支付和客户开通均为零。本次无剩余云操作。唯一下一步为等待用户指定后续工作，正式逐库切换及 T4.4／T5 保持暂停。 [独立核销回执](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-network-20261202.ndjson) · [目标库回执](../outputs/t43-first-cutover-20261201/control-test-data-import-guarded-target-result-20261202.json)

<a id="platform-permanent-full-deletion-20261202"></a>

#### SaaS 整套下线删除（本地已实现，离线验收通过）

- **2026-12-02（温尼伯）实施范围。** 本轮复核已有删除入口、栈内外盘点、排空、资源删除和独立回读。目标为平台专属资源与数据副本零保留。实际出入站、数据库、AWS 资源和既有线上服务保持现状。

- **编排与批准校验已通过。** 复用原 `plan`／`apply`、清单摘要、协调锁和单次写入记录。新增全删策略版本，保留备份、旧版清单或精确物理回读失败会阻断。首次排空后重新盘点，验证在途任务新增的对象会阻断删除并可进入新清单。删除及部署命令行替身测试 19 项通过。AWS、数据库连接和真实删除均为零。剩余为资源适配器的离线验证和组合回归。 [命令行证据](../tests/platform-permanent-delete-cli.test.mjs)

- **资源适配与组合验收已完成。** 复用原栈 Original、按物理 ID 盘点、排空控制、经核验的 CloudFormation 变更集、RDS 和跨区备份回读。补齐本版专属媒体桶的 Retain 转删除策略，先清空版本、删除标记及未完成分段，再删桶。CloudFront 外部使用者会阻断，专属注册域名以注册清册消失为终态。核销以实际消失为准，等待删除及无法确认的项保留在结果中。
- **证据。** 62 项定向离线测试全部通过，改动的 JS 与测试通过 ESLint。覆盖默认只读预览、摘要校验、排空后出现新资源、重复运行、未知提交、资源依赖和独立回读。额外运行的旧试装入口测试有一项在 `WEB_DB_ENVIRONMENT` 停止，该用例预期 `DEPLOY_ARGUMENTS`。旧入口保留原状。 [删除命令行](../tests/platform-permanent-delete-cli.test.mjs) · [盘点](../tests/platform-permanent-delete-inventory.test.mjs) · [栈和 RDS](../tests/platform-permanent-delete-resources.test.mjs) · [资产](../tests/platform-permanent-delete-assets.test.mjs) · [排空](../tests/platform-delete-drain.test.mjs) · [旧试装用例](../tests/platform-hosting-deploy-v1.test.mjs#L75)
- **范围与下一步。** 本轮仅修改本地 JS、替身测试及文档。AWS 调用、数据库连接、平台停机和资源删除均为零。现网资源与执行权限仍待现场取证。唯一下一步是按独立批准开展现网只读预览，生成可单独审批的准确删除清单。 [用法](saas-platform-aws-deploy-and-delete.md#命令行用法)

- **现网只读预览已获批准并启动。** 已用固定 Sandbox Profile 独立核对 STS，匹配账号 `402010193138` 和原部署身份。预览配置以部署回执绑定平台栈、Cell 的 `CellCluster` 和访问栈。使用现有部署身份可收集盘点，但清单会明确阻断执行，须另核对独立删除身份。 [本批绑定](../outputs/platform-live-deploy-20261201/platform-delete-sandbox-preview.config.json)

- **现网只读清单已生成，执行受阻。** 账户 `402010193138`。17 个启用区域加全局服务取得 670 个检查回执，其中 667 项通过，3 项未确认。71 个清单条目含 2 个 CloudFormation 变更阶段和 1 个 AWS 托管历史项。原精确回读确认 58 项存在，12 条安全组规则当时未确认。原清单锁定摘要 `dec836d550f8e3339e565c49c605e6cd5c6f7b24e7ab1127609b6396f702aab8`，结果非执行批准。 [只读清单](../outputs/platform-live-deploy-20261201/platform-delete-sandbox-preview.md) · [原始回执](../outputs/platform-live-deploy-20261201/platform-delete-sandbox-preview.manifest.json)
- **定向复核与代码修正。** 专属媒体桶的对象、版本、删除标记和未完成分段上传均为 0。已通过准确 ARN 核实 `LIVE` CloudFront 查看器函数和 12 条安全组规则的物理标识。修正 S3 终页空游标、CloudFront 枚举的阶段及物理 ARN 匹配、EC2 规则方向字段。同轮 47 项定向离线回归通过，未重跑全量现网读取。 [补证回执](../outputs/platform-live-deploy-20261201/platform-delete-sandbox-preview.targeted-readback.json)
- **范围与剩余项。** 915 次预览读取、6 次定向补证读取和 1 次前置 STS，只读尝试总计 922。数据库连接、资源写入、停机及删除均为零。原清单有 147 项资产和 15 个候选栈需要核定归属，含疑似旧 ECS、ECR、IAM、Secret 元数据和备份对象。Cell 仍引用平台栈的输出，当前 Cell 候选只移除集群及其输出。现有证据仅确认 `techlong_control`，实际全部业务库与备份归属仍待确认。Route 53 Domains 注册清册权限不足。当前 Profile 是原部署身份，正式删除身份待绑定。唯一下一步为补齐这些删除条件后生成新清单供独立批准。

<a id="platform-permanent-full-deletion-readiness-20261202"></a>

#### Sandbox SaaS 整套删除补证（本地核对完成，云端待批）

- **Cell。** 复用部署和现网只读回执，确认 `CellCluster` 及 22 个输出，其中 21 个透传输出引用 16 个不同平台导出。完成混合栈输出解除路径。候选仅移除这 21 个输出，保留 `CellCluster` 与 `ClusterName`，目标模板摘要 `bf384789a776457ad7aca25a8f5e4af3c1ecc4ea437c9b78f84518067e3983e8`。执行端校验实际新 Original、角色和物理资源，平台栈移除导出前独立回读引用。若确认 Cell 专属本平台，可纳入整栈删除而无需输出变更。当前两种处置仍以现场归属为准。 [盘点代码](../ops/platform-hosting-deploy-v1/platform-delete-inventory.mjs) · [资源适配](../ops/platform-hosting-deploy-v1/platform-delete-resources.mjs)
- **RDS、历史资源、域名与身份。** 新实例物理 ID、`techlong_control`、两条现有快照候选和旧 Aurora 物理目标已绑定。完整数据库所有者与备份来源待查。162 项历史候选与原清单逐项对应，另有 5 个已退役历史对象，已记录各自证据和受限读取。Route 53 Domains 仍需同账号登记读取身份。原部署 Profile、Worker、Cell Bootstrap 和 Web 执行角色的职责已核实，独立删除身份待指定。 [历史核对](../outputs/platform-live-deploy-20261201/platform-delete-history-triage-20261202.json)
- **统一待批范围。** A 按五项上限作定向 AWS 只读取证，合计最多 856 次，无全量复扫。B 最多一条到 `techlong_control` 的 TLS 只读库目录连接，优先复用私网来源。无法复用时，临时来源最多 27 次 AWS 读、7 次 EC2 写，以及一次 CloudShell 创建、启动和删除，并按准确组、规则、ENI 撤回。尚未选定的 IAM 写入、Cell 云端变更和正式删除另审。 [审批清单](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.md) · [原始范围](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.review.json) · SHA-256 `711b6f7adc1db623a943a8ec189b7169ace5c76c5c322ff15804a306995e9384`
- **范围与唯一下一步。** 66 项定向离线测试通过。AWS 调用、真实数据库连接、权限修改、停机和删除均为零。下一步按批准分组完成现场补证。正式整套删除仍待新清单批准。

<a id="platform-permanent-full-deletion-ab-live-20261202"></a>

#### Sandbox SaaS 删除补证 A／B 现场回执（临时来源已核销）

- **A 可执行读证已完成。** 共 329 次定向读取，含共用 STS 1、Cell 24、RDS 105、历史资源 199。Cell Original、平台 Original、角色与物理绑定匹配，16 个平台导出均仅由 Cell 引用。当前 Cell 无运行的服务、任务或注册实例，专属归属仍待确认。RDS 原 17 个区域的 102 个备份检查均完成。现行私有 PostgreSQL 实例与旧 Aurora 资源绑定匹配，确认 5 个不重复的备份 ARN，全部在 `ca-central-1`。历史资源得到 151 项元数据，6 项共享或受保护，5 项归入 RDS。部分历史专属归属、旧 Aurora 业务归属仍缺证。未指定别的可用注册域读取或独立删除身份，这两项读取各为零。 [A 汇总](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.a.result.json)
- **B 私网来源已就绪。** 当前 RDS 与本次补证目标匹配。用户确认无现成私网来源，按批准范围新建了专用组并确认 CloudShell `techlong-t42-rds-verify`。已核对本次 ENI `eni-0f660bf531f3278cf`，读回两条准确 TCP 5432 规则。本次只校验数据库目录。收到结果后先撤销专用规则，再核销 CloudShell、ENI 和安全组。 [B 操作回执](../outputs/platform-live-deploy-20261201/platform-delete-b-catalog-20261202.ndjson)

- **B 库目录已通过。** 用户从当次 CloudShell 取得一次 PostgreSQL 16.14 TLS、只读回执。`techlong_control` 所有者为 `techlongadmin`。目录其余为默认或服务库 `postgres`、`rdsadmin`、`template0`、`template1`，本次仅核对目录元数据。数据库写入为零。 [库目录回执](../outputs/platform-live-deploy-20261201/platform-delete-b-catalog-20261202.result.json)
- **B 临时访问已撤回，组核销受阻。** 确认 ingress、egress 均消失，原 RDS 安全组规则独立回读一致。用户已确认删除 `techlong-t42-rds-verify`。ENI 查询 8／8，最后仍见 `eni-0f660bf531f3278cf` 对 `sg-0392f74db270bd454` 的 1 条关联，原一次安全组删除槽未消费。B 实际 19 次 AWS 读、6 次临时 EC2 写、一次数据库只读连接。正式平台、RDS 和资产删除、IAM 与栈写入均为零。 [A／B 汇总](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.ab.result.json)
- **唯一下一步。** 另批同一身份的一次 STS、专用组最多四次关联回读。确认无关联时沿用原一次组删除及最多两次原读证，保留现网状态与其它未解决的归属和权限任务。 [准确补件](../outputs/platform-live-deploy-20261201/platform-delete-b-eni-release-supplement-20261202.review.json) · SHA-256 `0ed68774b7bbb7338a25860d0bfd3f7a821660faf0bf4ef290bd2e9342e209a5`

- **B 临时来源核销已完成。** 补件以同一 Sandbox 身份读取 STS 一次、定向关联一次，确认 `eni-0f660bf531f3278cf` 已释放且专用组无关联。在准确组用途、标签及零入出站核对后，按原授权删除 `sg-0392f74db270bd454`，独立回读 `InvalidGroup.NotFound`。共两次组读取、一次原授权删除。B 全程 23 次 AWS 读取、7 次临时 EC2 写、一次数据库只读连接。未执行平台停机、数据删除、IAM 或栈变更。后续只补注册域读取身份、独立删除身份、Cell 专属归属及旧 Aurora 和历史资源的范围外使用。 [释放回执](../outputs/platform-live-deploy-20261201/platform-delete-b-eni-release-supplement-20261202.result.json) · [收尾汇总](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.ab.closed.json)

<a id="platform-permanent-full-deletion-ownership-identity-20261202"></a>

#### Sandbox SaaS 删除前身份与归属（本地核定完成，决策与只读待批）

- **Cell。** 用 A 组实时 Original 摘要和归档模板重算责任边界。平台全部 16 个 `Export` 已核实均仅由 Cell 引用，DynamoDB 和 S3 网关 ID 属于普通输出，无需新增 `ListImports`。现行 Cell 无任务、服务或注册实例。历史共享用途已确认，整栈专属使用仍待核定。已有 `bf384789…` 候选仅移除 21 个透传输出并保留 `CellCluster`、`ClusterName`。共用边界的输出解除与整栈纳入为两种处置，实际变更另审。 [Cell 回执](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.a-cell.result.json)
- **旧 Aurora。** `cluster-XBWGLIW2B3HPGX3ROHYJA7CNPM` 及成员 `db-NVAQZTKV2FPTHGITOQE563CPAY` 的最新回执均为停止，两个不同的关联备份 ARN 已绑定。旧所有权回执证实 `tenant_a0da1748bc4d5419_db`（OID 16459），整集群目录和其它承载范围仍待核。保留停止状态。决定整组纳入前须提供完整目录、所有者和备份处置。新增 Aurora 云读取、启停和实连均为零。 [现网元数据](../outputs/platform-live-deploy-20261201/platform-delete-rds-metadata-20261202.json) · [历史所有权](aws-auto-deployment-aurora-dual-mode-c3g-restore-executed.md)
- **历史资源及身份。** 162 项已按 A 组实际回执归并，22 项有旧租户专属绑定，8 项有明确共用边界，47 项仍只有元数据。六栈、两桶、两座 ECR 仓的条件式补件最多 46 次，清点内容前须明确范围外使用者。今后使用的注册域读者和独立删除角色未经核实，现有执行 CLI 的同一 Profile 须覆盖两项能力。确认已有角色时核对同一 Sandbox RoleId 与 STS。无现成角色时可只核预留角色名，IAM 写入按准确管理员与受托身份另审。 [历史归属](../outputs/platform-live-deploy-20261201/platform-delete-history-ownership-20261202.json)
- **唯一继续点和范围。** 待一次确认身份、Cell／旧 Aurora 和历史归属选择，并批准最多 58 次定向读取，其中注册域 9、删除角色 2、历史资源 46、历史读取身份 STS 1。复用 A／B 原回执，Cell 和旧 Aurora 无新增云请求。AWS 请求、数据库连接、IAM／栈写入、停机及正式删除均为零。 [统一审批](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.md) · [准确范围](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.review.json) · SHA-256 `b24771328a6793c9b0c1fc7c20f0332f6929d319648cf7805880553e0d9d2b93`

<a id="platform-permanent-full-deletion-ownership-readback-20261202"></a>

#### Sandbox SaaS 删除前历史资源定向读回（已完成，归属缺证保留）

- **用户确认与已读范围。** 已批准原清单最多 58 次定向只读。注册域和独立删除身份暂停。Cell 按共用边界登记，保留现有集群，21 个输出的候选变更待另审。旧 Aurora 仍归属待定。上述四个分支均无新增请求。复用原 A／B 与归属回执。 [归属审批](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.md)
- **现场结果。** AWS 共 11 次请求，其中同身份 STS 1、六个准确历史栈成员读取 6、CloudFront 分发 2、S3 桶策略 2。六栈 13 个成员均已读回。两只旧媒体桶分别和启用中的 `E2H9SBE05EMLAN`、`E3O6EVCUYDUXUU` 的 Origin 和策略 SourceArn 对应。两条初始 S3 命令在本地 CLI 校验拒绝，未发出 AWS 请求。改用 `s3api` 后仅重做两条未发出的读取。 [原读回](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.result.json) · [策略读回](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.policy.result.json) · [合并回执](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.verified.json)
- **仍待确认。** 桶策略与 CDN 的匹配证实了两组关联。旧材料还各自绑定了 `TechlongSandboxTaskRole` 和 `TechlongSandboxFirstOpen-e9fdccd5d8c7685c` 的账号内使用路径，范围外消费者未核销。两桶版本、删除标记和上传，以及两座 ECR 仓镜像盘点按原条件暂停。正式删除还取决于独立删除身份、注册域读取和相应归属。当前唯一继续点为补齐媒体桶与镜像仓的范围外使用证据。AWS 写入、数据库连接、IAM 变更、停机及资源删除均为零。 [旧任务角色授权回执](aws-instance-release-persistence-wiring-installed-20261115.json) · [租户绑定](aws-sandbox-first-onboarding-fc41597f-review.md)

<a id="platform-permanent-full-deletion-storage-consumers-20261202"></a>

#### Sandbox SaaS 旧媒体桶与 ECR 消费者（本地回执已对照，定向读证待批）

- **两只旧媒体桶。** `9c5ee…` 桶对 `E2H9SBE05EMLAN` 与 `d3t5c71ibx9h97.cloudfront.net`，`e9fd…` 桶对 `E3O6EVCUYDUXUU` 与 `d1gw6ygko056uz.cloudfront.net`。两分发在上轮读回时启用。复算 A 组信任摘要后，`TechlongSandboxTaskRole` 仍为同账号区域 ECS 共享承担路径，需精确核实历史内联 `WriteExactTenantProductImagesD2`；旧 `e9fd…` 应用角色回读与明确拒绝承担的模板一致。沿用两代旧租户专属退役及共用 Buyer 分发 `EDJYJUKAZ12BO` 的既有边界。范围外公开地址引用、共用角色任务及历史流程仍待使用者确认。
- **两座 ECR 仓。** `techlong-sandbox-platform-web` 已绑定在用 Web `:19`、其执行角色及 T42 平台发布者。`techlong-sandbox-speedfeast` 已绑定 T42 租户发布者、旧租户修订与具名历史任务执行、Worker 和实例发布授权。复用两仓各自仓库策略不存在和已核 Cell 空闲回执。注册表级策略、复制、缓存及范围外 CI／部署消费者仍待确认。已知范围内的发布和运行路径留在后续处置依赖中。
- **统一待批范围。** 消费者补证最多 10 次，含同账号 STS、精确媒体角色策略、ECR 注册表至多五项、必要时三个具名旧角色的限定权限模拟。按每个资源分别确认不存在未处理的范围外继续使用，才打开对应的 30 次条件式桶内容与仓库镜像元数据读取。两段合计上限 40 次只读。无内容正文、镜像拉取、IAM 写入、停机或正式删除授权。 [统一审批](../outputs/platform-live-deploy-20261201/platform-delete-consumers-20261202.md) · [准确范围](../outputs/platform-live-deploy-20261201/platform-delete-consumers-20261202.review.json) · SHA-256 `784c0e6b09cc3cf77fc80e3d5ab59b892910b0fb04ac8cc2c9f500b8f254dcdc`
- **范围与继续点。** 本轮仅复用本地回执和精确身份摘要。AWS 请求、数据库连接、内容盘点、IAM 变更、停机及资源删除均为零。注册域与独立删除身份保持暂停，Cell 按共用边界，旧 Aurora 归属待定。唯一继续点为一次确认四项范围外使用和准确只读范围。 [前次现场回执](../outputs/platform-live-deploy-20261201/platform-delete-ownership-identity-20261202.verified.json)

<a id="platform-permanent-full-deletion-storage-inventory-20261202"></a>

#### Sandbox SaaS 两桶两仓消费者与内容盘点（已完成）

- **消费者逐项通过。** 记录用户对四项均无已知范围外使用的确认。实际 AWS 只读 5／10，含 STS 1 次、`9c5ee…` 的准确内联策略 1 次、ECR 注册表 3 次。`9c5ee…` 具名授权仍是 `products/*` 的写入和删除。`e9fd…` 沿用已匹配的锁定角色与 CDN 回执。ECR 注册表无策略，复制和拉取缓存没有命中两个目标仓。账户策略范围和 IAM 模拟均未触发。已保存逐仓逐桶条件和证据。 [条件回执](../outputs/platform-live-deploy-20261201/platform-delete-consumers-20261202.gates.json)
- **内容元数据盘点通过。** 实际 6／30 次，只读每项一页。旧桶 `9c5ee…` 9 个版本，`e9fd…` 0 个版本，两桶删除标记与未完成分段上传均为零。`techlong-sandbox-platform-web` 和 `techlong-sandbox-speedfeast` 各 2 个带标签镜像，每仓 2 个标签。平台当前 Web `:19` 对应的固定摘要已匹配。对象键和标签仅以摘要留证，镜像和对象正文未下载。 [内容回执](../outputs/platform-live-deploy-20261201/platform-delete-consumers-20261202.contents.result.json) · [合并核验](../outputs/platform-live-deploy-20261201/platform-delete-consumers-20261202.verified.json)
- **范围与唯一继续点。** 实际 AWS 读取总计 11 次，IAM／栈写入、数据库连接、停机及删除均为零。两个旧 CDN、在用 Web 和发布路径继续作为将来删除候选的范围内依赖。注册域读取与独立删除身份暂停，Cell 按共用边界，旧 Aurora 归属待定。当前唯一继续点为在本地将四项盘点和依赖归入正式删除候选。实际停写和正式删除另审。

<a id="platform-permanent-full-deletion-ecr-preserve-20261202"></a>

#### Sandbox SaaS 两座 ECR 仓保留（已记录）

- 用户指定保留账户 `402010193138`、区域 `ca-central-1` 的 `techlong-sandbox-platform-web` 和 `techlong-sandbox-speedfeast`，以及各仓现有镜像和标签，供下次部署复用。上一检查点的两仓盘点转为保留证据，上一检查点的四项纳入候选继续点由本节更新。 [盘点回执](../outputs/platform-live-deploy-20261201/platform-delete-consumers-20261202.verified.json)
- 新预览的可执行范围须排除两仓、仓内镜像以及会连带删除两仓的栈操作。原预览仅供追溯。本次仅登记范围，AWS 调用、停机和删除均为零。 [原预览](../outputs/platform-live-deploy-20261201/platform-delete-sandbox-preview.md)
- 当前唯一继续点为在本地把两只旧媒体桶与仍属本次范围的依赖归入删除候选，并在预览中核对 ECR 排除边界。注册域读取与独立删除身份暂停，Cell 按共用边界，旧 Aurora 归属待定。实际停写和删除另审。

<a id="platform-permanent-scoped-deletion-candidate-20261202"></a>

#### Sandbox SaaS 新版删除候选（本地已验证，现场待批）

- **范围化预览。** 按准确创建身份保留两座 ECR 和全部仓内镜像，直接或嵌套删栈若包含保留仓即阻断。两只旧媒体桶和各自分发、OAC 与已核物理绑定纳入专属媒体栈候选。注册商清册和旧 Aurora 已知资源及备份排除。其余未核清归属的历史对象仍待确认。正式 `plan` 仍需现场核对媒体栈和准确对象版本。 [本地配置](../outputs/platform-live-deploy-20261201/platform-delete-candidate-20261202.local.config.json) · [核对回执](../outputs/platform-live-deploy-20261201/platform-delete-candidate-20261202.local.result.json)
- **Cell。** 用原 Original 和实际资源删除适配器离线回放，候选只移除按 16 个导出名绑定的 21 个输出，保留集群、`ClusterName` 和角色。已验证拒绝会删集群的变更集，接受零资源变更的模板并读回目标。本地目标摘要 `bf384789a776457ad7aca25a8f5e4af3c1ecc4ea437c9b78f84518067e3983e8`。现场需要单独批准该输出变更并独立回读同一集群和 16 项零引用。 [Cell 回执](../outputs/platform-live-deploy-20261201/platform-delete-cell-detach-20261202.local.result.json)
- **身份和数据处置。** `techlong-sandbox-user` 是部署身份。独立角色和 Profile 待指定。`techlong_control` 是当前常驻实例唯一已核实的业务库，历史回执为两份自动快照和一项活动自动备份。候选移除源实例及准确备份、跳过最终快照。数据处置和私网只读排空来源待确认，现场按物理 ID 回读最新备份。 [身份与数据回执](../outputs/platform-live-deploy-20261201/platform-delete-operator-rds-local-20261202.json)
- **验收、范围及唯一下一步。** 51 项定向离线测试通过，候选重算一致。AWS 调用、实库连接、IAM、栈变更、停机和资源删除均为零。当前唯一继续点是集中确认独立角色及 Profile、Cell 输出变更和当前控制库备份处置，再取得现场证据。正式删除须使用新生成的无阻断清单与独立执行批准。 [统一审查清单](../outputs/platform-live-deploy-20261201/platform-delete-candidate-20261202.review.md)

<a id="platform-permanent-cell-and-rds-retirement-20261202"></a>

#### Sandbox SaaS Cell 整栈、控制库备份及独立角色（本地已核，启用待批）

- **用户决定。** `techlong-sandbox-cell-sandbox-1` 整栈及其 `cell-sandbox-1` ECS 集群纳入退役。常驻 `techlong-sandbox-control-pg16` 跳过最终快照，清除准确源实例归属的备份。两座 ECR 仓及镜像保留，注册域、旧 Aurora 和旧 Aurora 备份继续排除。原 Cell 输出解除和此前控制库候选保留供追溯。 [新版配置](../outputs/platform-live-deploy-20261201/platform-delete-retirement-20261202.local.config.json)
- **本地核验。** Cell 使用整栈路径，提交 `DeleteStack` 前以 ECS 独立读取同一集群，服务、运行和待运行任务及注册实例均须为零。平台栈及其前置变更依赖 Cell 栈与 ECS 集群各自的终态，平台删栈仍核对导出引用。复用 RDS 删除逻辑，保持 `SkipFinalSnapshot=true`、`DeleteAutomatedBackups=true` 并核销准确源的备份。53 项离线测试通过，覆盖 Cell 依赖顺序、非空集群阻断和 RDS 参数。现场仍须重查 Cell 执行角色权限和范围外消费者，以及常驻 RDS 最新备份和私网排空。 [本地回执](../outputs/platform-live-deploy-20261201/platform-delete-retirement-20261202.local.result.json)
- **独立身份。** 用户确认尚无专用角色或 Profile。候选为 `TechlongSandboxPlatformDeletionOperatorRole` 及本机 `techlong-sandbox-platform-delete`，拟通过原 Sandbox 用户和 MFA 承担。已封存准确的信任、只读起始边界和 Profile 参数。真实角色、新 Profile 和写权限均待对应授权。 [统一启用范围](../outputs/platform-live-deploy-20261201/platform-delete-retirement-20261202.review.md)
- **范围及唯一继续点。** AWS 调用、数据库连接、IAM、栈变更、停机与资源删除均为零。当前唯一继续点为批准独立角色启用和针对新版范围的现场只读核对。最终停机和删除另外以无阻断的准确清单批准。

<a id="platform-permanent-deletion-operator-live-20261202"></a>

#### Sandbox SaaS 独立只读角色与 Cell 现场核对（身份已验证，Cell 权限待复核）

- **已批准与实做。** 用户批准新版审查清单的 IAM 启用和定向只读，审查 SHA-256 `7e116e8c853c6ac1faeba8399305bfd2731da57fcce85ce673acf418402f71b0`。首轮 8／8 次预检匹配稳定 Sandbox 身份，确认准确 MFA 设备、预留角色与边界空位，操作者模拟允许三项拟写入。创建专用只读边界、角色及其内联策略各 1 次，4／4 次独立回读核对角色 `TechlongSandboxPlatformDeletionOperatorRole`、RoleId `AROAV3GNMXTZEDT54EUEU`、准确 MFA 信任和两份只读策略。已用本机 `techlong-sandbox-platform-delete` 完成一次私密 MFA／STS 核对，账户、AssumedRole ARN、固定会话名和 RoleId 均一致。 [预检](../outputs/platform-live-deploy-20261201/platform-delete-operator-20261202.preflight.json) · [IAM 回读](../outputs/platform-live-deploy-20261201/platform-delete-operator-20261202.enabled.json) · [Profile 回执](../outputs/platform-live-deploy-20261201/platform-delete-operator-20261202.profile-result.json)
- **Cell 现场证据。** 28／48 次定向读取全部完成，16 项平台导出仅由 Cell 引用，无附加引用者。ECS 无服务、任务或注册实例。已核的两个 Scheduler 组无未处理目标，已知 janitor 为禁用。首次模拟中 `ecs:DescribeClusters`、`ecs:DeleteCluster` 均被显式拒绝，该请求遗漏了 `aws:RequestedRegion`。历史权限边界的区域防护在缺少该值时会拒绝，离线策略回放在 `ca-central-1` 正确区域下两项均允许。真实权限仍需一次带区域条件的模拟，原模拟配额已用。 [Cell 回执](../outputs/platform-live-deploy-20261201/platform-delete-retirement-20261202.cell-read.result.json) · [历史边界回执](../outputs/platform-live-deploy-20261201/permanent-foundation-cell-tag-iam-install-journal.json)
- **范围和唯一继续点。** 完成 40 次原核对、一次独立 STS 身份核对、一次角色承担和 3 项新 IAM 写入。已有 IAM 角色的修改、RDS 连接、停机和资源删除均为零。唯一继续点为批准一次附带正确区域的同角色、同集群、同两项操作定向模拟。补件 SHA-256 `25d9361951f1b66de0fbfc92599bc7a0060f68f43c677795b77fdc1e83aebb05`。正式退役仍以新无阻断清单与执行批准为准。 [一次只读补件](../outputs/platform-live-deploy-20261201/platform-delete-cell-role-region-20261202.review.pending.json)

<a id="platform-permanent-deletion-cell-role-region-20261202"></a>

#### Sandbox SaaS Cell 区域权限定向模拟（已通过）

- 用户批准同角色、同集群、同两项操作的一次定向模拟。实际 1／1 次。加入 `aws:RequestedRegion=ca-central-1` 后，现有 CloudFormation 角色 `TechlongSandboxFirstAcceptanceCellExecutionRole` 对 `arn:aws:ecs:ca-central-1:402010193138:cluster/cell-sandbox-1` 的 `ecs:DescribeClusters` 和 `ecs:DeleteCluster` 均返回 `allowed`，权限边界均为 true，无缺失上下文。现有角色无需为这两项模拟结果修改权限。 [模拟回执](../outputs/platform-live-deploy-20261201/platform-delete-cell-role-region-20261202.result.json)
- 本次 IAM 写入、CloudFormation 写入、连库、停机和删除均为零。唯一继续点为复用已有 IAM、Cell、媒体和 RDS 回执，汇总正式预览所需的剩余读取权限、准确资源和私网排空条件。新预览和正式执行分别按准确范围批准。

<a id="platform-permanent-single-live-delete-preview-20261202"></a>

#### Sandbox SaaS 一次正式删除预览（本地输入完成，集中待批）

- **完成。** 复用已验证的独立 Profile 和 RoleId、已通过的 Cell 区域权限与资源关系、两组媒体绑定和控制库目录回执。正式预览配置绑定平台 ALB 规则、Web 服务、Cell、媒体栈和控制 RDS 物理 ID，保留两座 ECR、注册域及旧 Aurora。新增原生预览请求限额和动作门禁，配置重算一致，54 项删除相关离线测试通过。 [正式预览配置](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.local.config.json) · [本地范围](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.scope.json)
- **一次审批范围。** 原部署身份写前读证最多 6 次，只修改当前独立角色的专属权限边界版本和准确内联策略各 1 次，写后独立读回最多 4 次。策略仅开放元数据读取。通过后以独立 Profile 生成一次正式预览，允许 78 个准确 API 名称，上限 1,100 次。未核清的历史归属留在阻断结果中。 [合并审批清单](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.review.md) · SHA-256 `f492f33d3ed2853e9276a5183e53d719caaa1ef5577d44254f7652989ace2758`
- **范围和唯一继续点。** 正式预览只复核 RDS 实例身份。私网连接、专用只读登录、SQL 排空和备份核销合并进实际执行清单。当前 AWS 调用、IAM 写入、数据库连接、停机和删除均为零。唯一继续点为批准上述权限补齐及一次正式预览，生成无阻断清单后单独审批实际执行。
- **已批准和运行。** 写前 6 次只读、边界版本和内联策略各写入一次、写后 4 次独立读回全部通过。现有 `TechlongSandboxPlatformDeletionOperatorRole` 信任与 RoleId 原样回读，专用权限边界默认版本为 `v2`。同一批正式预览已用独立 Profile 启动，最终资源清单和实际阻断以完成回执为准。 [IAM 回执](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.iam-result.json)

<a id="platform-permanent-single-live-delete-preview-result-20261202"></a>

#### Sandbox SaaS 正式删除预览（已完成，归属阻断待定）

- **现场结果。** 使用 `techlong-sandbox-platform-delete` 和已验证的 RoleId，在 17 个已核区域及全局服务一次完成 949／1,100 次元数据读取，673 个服务检查均有确认回执。预览给出 95 个候选，已包含平台、Cell、访问与两座旧媒体栈，绑定控制 RDS 及其备份。两座 ECR 和镜像、注册域及已知旧 Aurora 均无删除目标。该预览已封存但被 CLI 标为受阻，未生成完整停写和排空计划。 [正式预览](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.aws.plan.json) · [结果摘要](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.summary.json)
- **实际阻断。** 13 个历史栈和 140 项资产的归属或消费者处置仍待定界，另有一项由上述缺口产生的覆盖阻断。已按物理标识匹配 151 个历史回执，内有 47 项仅有元数据。额外两项是本次独立核验角色和它的专用边界，执行期间须继续可用，独立核销后单独处置。历史栈按共用资源、Worker 账本、发布与身份、旧租户分类，现有回执可继续用于本地归属判断。 [精确归属分组](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.ownership.json)
- **范围及唯一继续点。** 独立角色只读权限写前和写后共 10 次读取，写入 2 次。云端预览仅实施已批准的一次。真实连库、停机和资源删除均为零。当前唯一继续点为用本轮清单和已匹配回执在本地核定该批候选的准确处置，集中列清真正缺证项。实际执行仍须生成无阻断清单并另审。

<a id="platform-permanent-delete-local-disposition-20261202"></a>

#### Sandbox SaaS 本地逐项处置（已完成，待接入候选）

- **逐项核定。** 对上轮 153 个归属阻断按物理标识核定。有 43 项可纳入删除候选，22 项保留或保留至核销，7 项仅解除关联，81 项缺证暂缓。保留现行直发 ECR 的单仓发布角色及平台镜像基础栈。混合 IAM 栈只处理旧租户应用角色和权限，保留 Inspector。三条旧入口 DNS 只移除对应记录，已核 trust store 只解除监听器关联。逐项清单与回执摘要关联且集合一致。 [逐项处置](../outputs/platform-live-deploy-20261201/platform-delete-disposition-20261202.review.json) · [处置摘要](../outputs/platform-live-deploy-20261201/platform-delete-disposition-20261202.md)
- **剩余与顺序。** 81 项中，43 项缺独占归属、范围外消费者或依赖退出证据，19 项涉及旧租户生命周期链或旧 HMAC 密钥，19 项涉及旧发布和 Worker 的停写、在途或身份消费者。复用五个已绑定栈、控制 RDS 及三项备份的原候选。Web 任务定义实际绑定访问栈执行角色，访问栈须等 Web 服务及该角色消费者退出后处理。独立核销角色和边界在核销完成后另行收尾。 [现有候选与依赖](../outputs/platform-live-deploy-20261201/platform-delete-disposition-20261202.base.json)
- **范围与唯一继续点。** 本次依据已封存预览和历史材料离线核定，AWS 请求、IAM 写入、连库、停机和资源删除均为零。当前唯一继续点是在本地将精确处置纳入下一版候选，并一次列出 81 项真正缺证所需的最小核对范围。原正式预览仍受阻，实际删除另审。

<a id="platform-permanent-delete-next-candidate-20261202"></a>

#### Sandbox SaaS 新版候选接入与集中取证（本地完成，现场待批）

- **准确接入 72 项。** 5 个栈申明、38 个资产申明、6 个所属栈成员和 1 个已绑定监听器的 trust store 关联，共覆盖 50 条删除或解除记录。22 条原保留以物理 ID 接入保护，并在有不可变身份回执时绑定其摘要。原模板和物理成员发生漂移、或保护对象将随其他栈删除时，入口阻断。平台访问栈等平台栈退役后处理。trust store 实体保留。57 项删除相关离线测试通过。 [新版配置](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.local.config.json) · [结果回执](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.local.result.json)
- **集中处理 81 项。** 一条 DNS CNAME 有既有共享通配符证书与续期用途回执，直接登记保留。其余 80 项按六组集中取证，分别是旧发布／Worker 21、Cell 生命周期 37、应用凭据 6、构建与证据存储 4、剩余证书归属 1、共用 IAM 11。条件式上限为 AWS 71 次和 GitHub 37 次，只核对准确对象及消费者元数据。 [取证明细](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.evidence.json) · SHA-256 `fa722ddad13a4e5849db707c34a38371a107d13f1303a9b5d526f119745e5a54`
- **范围及唯一继续点。** AWS、GitHub、IAM 写入、数据库连接、停写和删除均为零。新版候选保持证据阻断，原预览保存。当前唯一继续点是按统一清单审批一次定向只读，先取准确归属、消费者和已停写证据。正式停写、执行和删除分别依最终清单授权。 [合并核对表](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.review.md)

<a id="platform-permanent-delete-next-live-evidence-20261202"></a>

#### Sandbox SaaS 集中只读取证（本批完成，处置仍待定）

- **已批范围和 GitHub。** 用户批准六组核对，上限 AWS 71 次及 GitHub 37 次。GitHub 37／37 次已完成，七个准确工作流现为 `active`，五个旧发布和 Worker 工作流的六种非终态筛选均返回零。另两个 hosted 工作流只做元数据读取。旧发布停写仍缺确认。 [批准范围](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.evidence.json) · [GitHub 回执](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.live-github.result.json)
- **AWS 续跑。** 用户刷新原 `techlong-sandbox-user` 后沿用本次批准。实际 28／71 次，含 Cell 21 次、Secret 资源策略 6 次和 CodeBuild 1 次。确认 3 个旧栈及其成员，5 个准确 Lambda 的资源策略、默认总线目标和事件来源映射均未发现调用来源。已知 Scheduler 与直接调用仍按各自边界核定。6 个 Secret 未发现跨账户 Allow，消费者仍需核清。CodeBuild 精确项目在服务侧查无，但旧 Bootstrap 栈仍列该项目、构建源、日志、旧 `global-expired-stack-scan` 及需保留的租户 ECR。28 个条件式 IAM 反查槽因退役归属未定而未使用。 [AWS 分支和证据](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.live-review.md)
- **范围和唯一继续点。** 合并回执含 AWS 28 次、GitHub 37 次，RDS 连接、IAM／GitHub 写入、停写及删除均为零。继续点为用这批回执收口旧工作流停用、旧 Bootstrap 混合栈成员及继续保留的对象，按准确范围另审。新版候选保持证据阻断。 [合并回执](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.live-summary.json)

<a id="platform-permanent-delete-old-entry-stop-20261202"></a>

#### Sandbox SaaS 旧入口停用和 Bootstrap 单成员清理（已完成并独立核销）

**原合并范围，保留审批前记录。**

- **GitHub。** 准确停用候选为 `instance-release.yml`、`instance-release-bootstrap.yml`、`cloud-worker-execute.yml`、`cloud-worker-platform-v6.yml`，绑定同仓 4 个工作流 ID。合成 CI `cloud-worker-continuation.yml`、仅核过元数据的两个 hosted 工作流和两条现行 ECR 直发保留。拟执行为写前最多 4 次元数据读取、4 次停用、写后最多 28 次状态及六种非终态复核。有在途或结果未确认时暂停后续 Bootstrap，仅保留实际进度。 [GitHub 准确范围](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.github.json)
- **Bootstrap。** 既有回执确认 `global-expired-stack-scan` 已删除并独立查无，当前旧栈仅留下 `GlobalJanitorSchedule` 逻辑登记。归档 Original 的更新时间及 24 项物理绑定与最新读回一致。由该 Original 派生只移除一项的候选，保留另 23 项及租户 ECR。工作区版本与云端候选另有四处差异，现场以已绑定 Original 为准。候选 SHA-256 `a6b52aaf99bfe73b35d7a363a2453d6737b11e860c52a8316e75b03a98a925a2`。最多 52 次 AWS 读、一次创建和一次执行精确变更集，Scheduler 删除和整栈删除为零。 [云端模板与核销门槛](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.bootstrap.json)
- **范围及唯一继续点。** 原取证回执复用，离线复算和单资源变更守卫测试通过。本轮 AWS、GitHub、IAM 写入、数据库连接、停机及删除均为零。当前唯一继续点为审批摘要 `96c2818937f2026c5ea669a4388099ae78718b377ff3f64ac97ca4f661673e27` 的四工作流停用及单成员更新。其它历史资源、旧工作流和整套平台删除依原候选继续。 [一份审批清单](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.review.md) · [范围与摘要](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.scope.json)

**2026-12-02（温尼伯）执行回执。** 用户已批准上述合并范围。复用同一 Windows GitHub 登录，在 `veinyyxy/TechlongSoftware` 完成 4 次预读、4 次停用（均为 HTTP 204）、28 次独立回读（均为 HTTP 200）。四个目标均为 `disabled_manually`，24 项非终态检查均为 0。GitHub 段已结案。没有派发、取消或提交工作流。半途写入未确认、权限不足及有在途运行的停止分支已在本地替身测试。 [GitHub 结果](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.github-live.result.json) · [逐请求日志](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.github-live.events.ndjson) · [定向校验入口](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.execute-github.mjs)

**首次暂存补件的提出依据。** 审批后的同一模板压紧 JSON 为 55,979 字节，既有无损 YAML 为 53,839 字节，都超过 CloudFormation 内联 51,200 字节上限。未找到已暂存的同摘要对象。该次补件拟在现有私有模板桶暂存并撤回唯一对象，最多 6 次定向 S3 读取及一次条件上传、一次条件删除。AWS、IAM、数据库连接、平台停机及 AWS 删除均为零。 [原补件](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.bootstrap-template-carrier.review.md) · [CloudFormation 请求限制](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html#API_CreateChangeSet_RequestParameters)

**2026-12-02（温尼伯）原暂存补件批准及停止回执。** 用户已批准原暂存补件。预期对该键上传、提交 Bootstrap 单成员变更、独立回读并删除模板。上传前复核已审 Original，桶策略 `DenySharedCellTemplateDeletion` 对所有身份禁止删除原 `b5-cell-bootstrap/templates/sha256/` 键及其版本，原键也不适用 `source/` 过期规则。原暂存清单遗漏了这个删除限制，本轮在第一笔 AWS 请求前关闭。实际 AWS、GitHub、数据库、上传、变更集、停机及删除均为零。四个旧工作流的成功回执仍适用。 [原暂存补件](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.bootstrap-template-carrier.review.md) · [本地模板同样的删除限制](../ops/aws-sandbox/cloudformation/s3-bootstrap.template.json#L529)

**改用可撤回路径的审批前记录。** 改用同桶 `source/bootstrap-retirement/sha256/` 下原摘要对应的唯一对象及两次定向读取桶策略和生命周期。新范围共最多 8 次 S3 读取、一次条件上传和一次条件删除，原 CloudFormation 限额和单成员范围保持。现有 `source/` 的一天过期规则可作为无版本对象的兜底。新路径的入口复用原候选生成、模板比对、AWS CLI 和单项移除校验，新增 S3 同对象暂存与条件核销。S3 九个替身场景及 CloudFormation 五个替身场景均通过，包含权限／归属变化前的停写、结果不明不重放及变更多于一项不执行。 [新补件](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.bootstrap-template-source.review.md) · [本地暂存入口](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.carrier.mjs) · [本地执行与核销入口](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.execute-bootstrap.mjs)

**2026-12-02 温尼伯 21:18:16–21:19:08 执行回执。** 用户批准可撤回路径补件。以 `techlong-sandbox-user` 核对到同一 Sandbox 账户和执行身份 `techlong-sandbox-dev`。预检确认栈 Original、24 个物理成员、原角色和 Scheduler 查无。私有桶的策略、版本状态和生命周期核对通过，唯一对象条件上传后回读确认 55,979 字节和原摘要。变更集 `RetireGlobalJanitorSchedule-bdecbd149922801f` 只有一项 `Remove GlobalJanitorSchedule`，独立模板读回与候选一致后执行一次。实际栈到达 `UPDATE_COMPLETE`，独立回读目标模板摘要 `a6b52aaf99bfe73b35d7a363a2453d6737b11e860c52a8316e75b03a98a925a2`、其余 23 个物理绑定一致，原 Scheduler 返回 `ResourceNotFoundException`。临时对象按 ETag 条件删除，S3 独立回查返回 404。 [执行结果](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.bootstrap-source.result.json) · [逐请求回执](../outputs/platform-live-deploy-20261201/platform-delete-stop-20261202.bootstrap-source.events.ndjson)

**范围。** 原批 14／52 次读取（含 STS）、CloudFormation 一次创建及一次执行，补件 S3 8／8 次读取及一次上传、一次删除。无 GitHub 调用、IAM 变更、Scheduler 直接删除、整栈删除、数据库连接或平台停机。两座 ECR、注册域和旧 Aurora 保留，T4.3 正式切换与 T4.4／T5 维持暂停。

**当前继续点。** 回到 `delete-platform.mjs`。工具已实现 `plan` 预览和按清单 `apply`，本次复跑 52 项定向离线测试通过。已有 Sandbox 候选仍保留其阻断标记和历史回执。正式下线时直接用现有入口做一次目标预览，只处理该预览实际报出的阻断。执行以最后确认的删除清单为准。本次核对没有 AWS 调用或删除。 [删除入口](../ops/platform-hosting-deploy-v1/delete-platform.mjs) · [使用方法](saas-platform-aws-deploy-and-delete.md#命令行用法)

**本次预览尝试。** 用户确认开始。使用现有 `plan`、新版候选和独立删除 Profile 启动只读预览，CLI 返回 `AWS_REQUEST_UNCONFIRMED`，未生成预览清单。独立删除角色的本机缓存于 18:08:28（本机 UTC−05:00）到期，该 Profile 配置了 MFA。定向 STS 诊断未取得身份回执，已退出诊断进程。收到刷新回执后的一次尝试同样未生成清单，角色缓存仍为原到期值，用户提供的身份前缀为 IAM 用户。实际 AWS 成功读取数未证实，写入、停机和删除均为零。唯一下一步是由用户确认 `techlong-sandbox-platform-delete` 返回 `assumed-role/TechlongSandboxPlatformDeletionOperatorRole` 后续接该预览。 [新版候选](../outputs/platform-live-deploy-20261201/platform-delete-next-20261202.local.config.json)

**本次只读预览结果。** 用户完成独立删除角色 MFA 后，用 `techlong-sandbox-platform-delete` 续接同一 `delete-platform.mjs plan`，于本机 21:43:32（UTC−05:00）生成清单。实际 997／1,100 次 AWS 只读，清单 133 项。平台 Web、平台栈、Cell 栈、控制 RDS 和访问栈均回读为存在，清单内已发出的目标回读无未知结果。`blocked=true`，共 182 条阻断记录，涉及 97 个不同标识（含汇总项）。其中 85 条为已有证据待定项，82 条为发现的资源归属或消费者未定，9 条为候选栈归属未定，5 条为额外历史栈 `AccessDenied`，另 1 条是覆盖不全汇总。阻断可重叠。平行的 `apply`、停写、IAM 修改、数据库连接、停机与删除均为零。清单规范摘要 `aca06d0107e188e41de473861e1e6abb5c2761120fee44313cdc856dccbaec34`。 [实际预览](../outputs/platform-live-deploy-20261201/platform-delete-current-20261202.aws.plan.json)

**最终删除范围，待确认。** 根据用户收口要求，直接从现有预览锁定 20 项平台栈成员处置，另外 25 项继续由平台栈托管。Cell 整栈及唯一成员集群、控制库实例和三项准确备份列入。Web 任务定义、两份运行 Secret、专用访问栈列为有明确依赖顺序的尾项。共享 ALB、网络、租户文件桶和 CDN，旧媒体和其他历史资源，以及两座 ECR、注册域和旧 Aurora 保留。当前唯一继续点为确认这份清单。原预览仍带阻断且包含整个平台栈删除，仅供取证。执行要用获准的现有身份和准确变更，独立预览角色的当前证据只覆盖读取。本轮 AWS 调用、全账号扫描、IAM 补权、数据库连接、停机及删除均为零。 [最终删除清单](../outputs/platform-live-deploy-20261201/platform-delete-final-scope-20261202.review.md)

**用户已确认最终删除清单。** 确认件原始 SHA-256 为 `5fcff2fec658dbdb22dfbdc59d5be1d416cd8a3c4bbfc9370d61001d1567d5ae`，范围和顺序保持该清单原文。本轮仅登记范围确认，AWS 调用、IAM 补权、数据库连接、停机和删除均为零。正式下线时，以现有获准执行身份只核对清单对象和直接引用，按已确认顺序执行并逐项回读。当前独立预览角色只有已证明的读取能力。 [已确认清单](../outputs/platform-live-deploy-20261201/platform-delete-final-scope-20261202.review.md)

**正式下线启动回执。** 用户明确授权开始，限定已确认清单。用 `techlong-sandbox-platform-delete` 发起一次 STS 身份读取，返回 `AWS_REQUEST_UNCONFIRMED`，其余目标读取未开始。该角色已验证的权限边界仅覆盖读，刷新其会话也无法执行停写和删除。先前可写的 `techlong-sandbox-user` 曾执行本 Sandbox 的准确变更集和旧租户删栈，当前没有以其替换独立删除身份的确认。前次 RDS 只验证了库目录，其私网 CloudShell 和临时规则已核销；现有 Web 未启用 ECS Exec，当前没有可用的同库私网排空证据。实际 AWS 读取尝试 1 次，写入、数据库连接、停机和删除均为零。当前唯一继续点是一次确认使用的现有可写身份和该库的私网核验来源，续接原清单。本轮未重新扫描账号或补 IAM。 [身份读取回执](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.initial-readback.json) · [删除角色权限回执](../outputs/platform-live-deploy-20261201/platform-delete-one-preview-20261202.iam-result.json) · [既有私网撤回回执](../outputs/platform-live-deploy-20261201/platform-delete-readiness-20261202.ab.closed.json)

**本次下线已取消。** 用户确认 Sandbox 是测试环境，明确取消停机和资源删除。本轮 AWS 读取及写入、数据库连接、停写、停机、删除均为零。上方已确认清单、启动回执及其继续点仅作为历史记录，不再待执行。此前四个旧工作流与 Bootstrap 单成员清理的独立核销回执保留。当前没有下线执行待办，T4.3 正式逐库切换与 T4.4／T5 保持暂停。

**用户澄清并恢复测试环境删除。** 用户明确说明应删除该测试环境，前一轮取消是对其措辞的误读。继续以同一已确认清单约束平台专属成员、Cell、控制 RDS 和三项备份。用户报告已自行删除旧 Aurora，该资源在本清单之外，本轮未独立回查。已用现有 `techlong-sandbox-user` 尝试一次定向 STS 读，返回 `AWS_REQUEST_UNCONFIRMED`，本机登录缓存的短凭据已于 21:43:40（本机 UTC−05:00）到期，后续目标读取未开始。没有执行停机、写入、数据库连接或删除。恢复所需的是可用的现有 Sandbox 执行会话，以及控制库排空方式的确认。 [续接预检回执](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.resume-readback.json)

**续接执行，Web 与 Cell 已核销。** 用户刷新现有 Sandbox 登录，明确要求连续执行并跳过控制库 SQL 排空。同一执行身份 `techlong-sandbox-dev` 已定向核实 Web、Cell、平台栈原件、控制 RDS 和三项原备份。平台 Web 的期望、运行及等待任务数均回读为零。确认 Cell 无服务、任务及注册实例后，删除 Cell 栈并独立回读栈和集群已退役。平台阶段 A 变更集已按准确形状执行，只移除七项成员和五项导出，其中 `FirstOpenPostgresDatabase` 以 Retain 解绑。AWS 已报告 RDS 成员 `DELETE_SKIPPED`。最初等待结束时，平台仍在 `UPDATE_COMPLETE_CLEANUP_IN_PROGRESS`。继续只读等待该同一变更终态并独立确认绑定，未重放。此时控制 RDS 与备份还未发出删除请求。 [Web 与 Cell 回执](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.web-cell.result.json) · [阶段 A 提交回执](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.A.result.json) · [三项备份预读](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.backup-precheck.json)

**平台阶段 A 已核销，控制库删除已提交。** 独立回读平台栈 `UPDATE_COMPLETE`，目标摘要与剩余 38 项物理绑定一致，控制库已以 Retain 解绑。控制实例物理 ID 仍为 `db-EXHLJ6E3V3SQDJKMMAUPE4Z6IA`。解除其删除保护并读回，最新备份仍只有清单列出的三项。AWS 接受一次删除实例，跳过最终快照并删除自动备份。首轮等待结束时实例仍为 `deleting`，只读续等已启动。18 个旧 Web 任务定义均回读为 `DELETE_IN_PROGRESS`，`：19` 已由平台栈注销为 `INACTIVE`。 [阶段 A 独立回读](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.A.reconciled.json) · [RDS 删除提交回执](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.rds.result.json) · [Web 任务定义回执](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.tasks.result.json)

**核心删除与备份核销完成。** 控制实例 `techlong-sandbox-control-pg16` 的 `DBInstanceNotFound` 已读回，同一 DBI 的活动自动备份和两份准确自动快照均查无，RDS 托管管理员 Secret 查无。平台收尾首先排除了一个包含四条安全组规则条件替换的变更集，该变更集未执行。之后分批精确移除四条控制库规则，调整三个已确认成员的删除策略，再移除七个专属成员。每批独立回读完成，平台栈为 `UPDATE_COMPLETE`，原 25 个保留成员和两个仍有引用的安全组共 27 个物理绑定继续存在。平台专属访问栈已删除，准确执行角色和权限边界均查无。 [RDS 实例回读](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.rds.reconciled.json) · [自动备份和托管 Secret](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.rds-backups.result.json) · [自动快照回读](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.provider-readback.json) · [平台末次回读](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.B.result.json) · [访问栈与运行 Secret](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.secrets-access.result.json)

**剩余项和唯一继续点。** 19 个 Web 任务定义提交后均为 `DELETE_IN_PROGRESS`。两个专属运行 Secret 已按七天恢复窗口排定删除。保留 `TaskSecurityGroup`、`FirstOpenPlatformWebSecurityGroup`，分别仍被保留的 ALB 安全组和平台导出引用。只需要等待已提交的异步删除终态，两个安全组属于按批准边界保留的关联项。未扫描全账号、补 IAM、连接数据库、删除平台整栈或操作清单外资源。旧 Aurora 由用户报告自行删除，本轮未核验。 [任务定义最终回读](../outputs/platform-live-deploy-20261201/platform-delete-final-20261202.provider-readback.json)

**余项扩围删除，两座 ECR 保留。** 用户要求把本套 Sandbox SaaS 其余已核实资源纳入删除。按固定栈和物理标识核销 10 个栈，包括平台基础栈、两座旧媒体栈、Buyer 静态站、Cell Bootstrap 及其管理栈、四座旧发布／生命周期栈。平台 ALB 和 CDN 已独立查无。平台栈退出后另行核销两条 RDS 路由关联、两个专属子网、一张路由表、两个安全组和租户文件桶。两座媒体桶、Buyer 桶及基线桶独立查无。Buyer 证书、Sandbox 子域、三条旧别名、旧信任库及旧 Aurora 的一份最终手工快照已核销。域名注册根域和默认 VPC 均在本套 SaaS 之外。 [平台栈与边缘回读](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.root-wait.result.json) · [保留网络核销](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.root-network.result.json) · [Buyer 栈](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.buyer-resume-wait.result.json) · [Sandbox 子域](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.sandbox-zone.result.json) · [Aurora 最终快照](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.aurora-final.result.json)

**镜像保留及收费资源核对。** SpeedFeast ECR 所在 Bootstrap 仅移除 13 个核实的非 ECR 成员，模板与 ECR 物理身份已回读。旧构建源桶、租户回执桶、Epoch 表和 Janitor 函数均在服务侧查无。平台 ECR 所在栈原为 `CREATE_FAILED`，旧发布角色查无，与 ECR 无关且无使用者的旧边界已单独删除并回读。两座仓均保留两个镜像，API 返回的单镜像字节求和分别为 553,700,901 和 130,877,449 字节，实际计费存储与账单金额未从该数据推定。跨流程的 Worker 证据桶、账本和操作协调表依原边界保留，回读显示证据桶有 98 个版本、约 4.77 MB，两个表共约 43 KB。 [Bootstrap 独立回读](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.bootstrap-known-carrier-execute.result.json) · [平台镜像旧边界](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.foundation-orphan.result.json) · [ECR 与费用资源回读](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.final-cost-resource-readback.json)

**范围和剩余项。** 19 个平台 Web 任务定义的三个状态均已回读查无，另有 16 个旧租户／生命周期任务定义仍为 `DELETE_IN_PROGRESS`，两个运行 Secret 维持已接受的七天删除排程。本轮无 ECR 写入、数据库连接、IAM 补权或全账号扫描。已核定范围的删除均已提交并核销至可观察终态，当前只待上述异步状态结束。没有本套 SaaS 的其他已核定删除待提交。 [Web 任务定义终态](../outputs/platform-live-deploy-20261201/platform-delete-remaining-20261202.web-async-confirmation.json)

<a id="platform-permanent-deploy-and-delete-implementation"></a>
#### SaaS 平台常驻部署与独立整套删除

- **启动检查点（进行中）。** 依据 [工作区功能文档](saas-platform-aws-deploy-and-delete.md)。现有试装入口和历史回执继续保留。三个继续点已同步，本轮尚无代码检查点通过。
- **部署检查点 2，控制库回执绑定离线通过。** 复用 `0014` 计划生成和原有 `/api/health`、`/login` 断言，并使用现有工作区订单 GET 核对订单和付款。新增核对 RDS 物理标识、库名、数据库角色、固定 Secret 版本和回执摘要的逻辑。Secret 仅回读模拟元数据。清单与审批摘要、外置执行互斥、单次提交记录已接入正常部署入口。旧部署、共享模板、`0014` 及新回执测试共 28 项通过。待完成常驻模板提交及 CLI 端到端验收。[验收适配](../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs) · [回执和 HTTP 替身测试](../tests/platform-permanent-acceptance.test.mjs)
- **部署检查点 1、3、4，常驻实现及实际 CLI 替身路径通过。** 在共享 Platform 和 Cell 模板上实现常驻环境创建、变更集原位更新及同版本复验。发布核对实际 ECS 镜像、健康目标和 DNS，沿用 ECS 回滚与控制库应用回读。实际 `deploy.mjs` 有 7 项进程级替身测试通过，覆盖准备环境、回执续接、同版本、更新、回滚、回包丢失和范围漂移。部署失败调用整套删除为零。原生 AWS 适配器仍在补确定向替身断言。[部署入口](../ops/platform-hosting-deploy-v1/deploy.mjs) · [常驻适配](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) · [CLI 证据](../tests/platform-permanent-deploy-cli.test.mjs)
- **部署原生适配补证。** 两项 AWS 请求替身测试直接运行常驻 CloudFormation 适配器，确认创建平台和 Cell 后同版零重复提交，并在预览 RDS 替换时停在执行前。真实 ECR、域名、数据库及 ECS 未参与本轮验收。[适配器测试](../tests/platform-permanent-cloud.test.mjs)
- **删除 CLI 检查点，流程替身验收 6 项通过。** 独立入口默认预览，复用部署清单摘要、运维身份、共享互斥和单次提交保护。按证据组织依赖图，排空后处理已批对象，逐项读回并重新盘点。测试覆盖双租户、跨区末份备份、共享域名和对象、在途付款、部分成功、请求结果未明以及重复执行。原生服务盘点、实际冻结和资源删除适配仍在收尾。[删除入口](../ops/platform-hosting-deploy-v1/delete-platform.mjs) · [CLI 证据](../tests/platform-permanent-delete-cli.test.mjs)
- **删除检查点 2、3。** 原生排空适配复用子进程退出字段、原生 RDS TLS、ECS 排空和已有入站边界，验证实际冻结及只读排空逻辑。专属栈和混合栈复用栈 Original、物理标识、变更集、导出使用者及 RDS 退役的绑定保护。新增常驻保留库从栈解绑、核对最后备份后单次退役、再退剩余栈的次序。共享 DNS、S3 版本、Secret/KMS 待删及 CloudFront 使用服务接口替身验证。当前 RDS/栈 8 项、资源 4 项，均通过。原生冻结仍在补历史计划任务及盘点集成。[冻结排空](../ops/platform-hosting-deploy-v1/platform-delete-drain.mjs) · [栈和 RDS 测试](../tests/platform-permanent-delete-resources.test.mjs) · [独立资源测试](../tests/platform-permanent-delete-assets.test.mjs)
- **排空补证。** 使用替身核对 ALB、ECR 发布、EventBridge、Lambda 映射、历史 Scheduler、ECS 及数据库客户端。退出 RDS 前再核对实际数据库名和零客户端。已确认 RDS 消失后，续跑只读回原批准的入口和任务。本检查点 5 项通过，实际数据库连接为零。[排空测试](../tests/platform-delete-drain.test.mjs)
- **删除检查点 1、4，离线验收通过。** 复用栈引用、物理标识、导出使用者检查和历史分段退役回读。新增整账户启用区域盘点、跨区快照来源、完整分页及栈外引用的证据合并。预览显示数据库、最后副本处置和保留成本风险。混合栈、共享 DNS、S3 对象版本和 DynamoDB 归属行均按已批对象处理。服务不可读、归属有出入、待删或保留项均单列。确认消失的对象重复执行时只读回，不重发。两条真实 CLI 命令在合成场景共通过 14 项，原生盘点替身 4 项。[删除 CLI](../tests/platform-permanent-delete-cli.test.mjs) · [盘点证据](../tests/platform-permanent-delete-inventory.test.mjs)
- **收尾结论：脚本已实现、离线验收通过。** 定向回归 **91 项通过**，语法检查及 `git diff --check` 通过。命令行替身覆盖正常执行、同版、部分失败和回包不明，服务替身覆盖实际请求形状和读回。另一次旧 Web 套件 35 项通过，1 项因本机沙箱拒绝回环连接未通过。部署范围为现有 Sandbox 模板与已绑定网站域名。实际执行需要独立批准、平台外的并发协调表，以及对应的账户、物理 ID 和业务回执。若未来预览发现原生适配不支持的栈外遗留类型，清单列阻塞并保存未核销项。[命令行用法](saas-platform-aws-deploy-and-delete.md#命令行用法) · [本地完整 TAP](../outputs/platform-deploy-delete-offline-20261201.tap)
- **范围核对。** AWS、真实数据库、GitHub 推送和派发、真实租户开通及资源删除均为零。真实部署和整套删除分别审批，T4.3 真实切库仍暂停。
- **唯一下一步。** 等用户另审 SaaS 网站实装范围。真实整套删除独立授权，T4.3 真实切库保持暂停。

<a id="platform-live-deploy-console-preflight-20261201"></a>
#### SaaS 常驻实装前置核对

- **本轮用户确认。** 使用常驻部署脚本推进 SaaS 网站实装，以 Computer Use 验收。用户开放 Sandbox 控制台并批准核对资源。先核对已部署资源及脚本前置。
- **控制台实查。** 账户 `402010193138`，区域 `ca-central-1`，身份 `techlong-sandbox-dev`。平台栈和 Cell 栈均为 `UPDATE_COMPLETE`。平台栈资源页共 7 项，显示 ECS 集群和任务定义，无 ECS Service。RDS 实例清单只有原 Aurora 集群和成员，未列出 `techlong-sandbox-control-pg16`。DynamoDB 表清单一页 2 项，未列出 `techlong-platform-operation-coordination`。
- **脚本及浏览器结果。** `deploy.mjs --help` 正常。CLI 身份首次请求回执未确认，诊断未回包后结束。未生成真实 `plan`，未提交 `apply`。Edge 访问 `https://console.sandbox.techlong.cloud/login` 返回 `ERR_NAME_NOT_RESOLVED`，记录为上线前基线。AWS 资源写入、真实发布、数据库连接、订单、付款、租户开通和删除均为零。 [本机观察回执](../outputs/platform-live-deploy-20261201/console-observation.json)
- **后续门槛。** 缺部署协调表 TableId、本轮基础环境输入和 Cell 依赖交接。独立控制库回执尚未产生，Web 发布和站点黑盒验收待继续。原 T4.3 切库暂停继续有效。
- **唯一下一步。** 另审同一 Sandbox 创建外置协调表及准备持久基础环境的准确范围。控制库就绪后按新清单发布 Web。整套删除独立授权。

<a id="platform-live-deploy-coordination-bootstrap-20261201"></a>
#### SaaS 常驻基础环境和协调表审批

- **实际完成。** 复用两份历史 Original 及现有 `deploy.mjs` 渲染入口，完成离线差异核对。平台候选新增 31 项，最多涉及 7 项旧资源修改，零移除。Cell 新增 19 个输出并变更 `VpcId`、`SubnetIds`、`TaskSecurityGroupId`，零资源修改。该阶段不创建 Web ECS Service 或 DNS。RDS 保留策略及失败可能留下计费资源已登记。 [本地差异回执](../outputs/platform-live-deploy-20261201/foundation-preview.local.json)
- **当前阻塞。** 正常渲染器对历史输入先报告媒体桶缺失。以候选桶做离线诊断后，继续报告缺 Cell 输出依赖方交接证据。三个旧输出无 CloudFormation Export，交接需核对现有读取路径。实际 CLI 身份回读尚未确认，协调表和物理 TableId 未就绪，未生成可执行计划。 [上轮现场回执](#platform-live-deploy-console-preflight-20261201)
- **本次待批执行范围。** `techlong-sandbox-user` 核对同一 Sandbox 身份最多一次。只核对 `techlong-platform-operation-coordination`，最多 4 次 Describe。在确认准确表不存在后最多一次 CreateTable。表为 `PAY_PER_REQUEST`，唯一分区键 `operationKey` 是字符串，区域 `ca-central-1`。回读 `ACTIVE`、物理 TableId、表 ARN、键和计费模式。身份、权限、归属或创建回包不明即停，控制面请求不重试。此次批准不覆盖 CloudFormation 执行。清单 SHA-256 `d0bc361f18482298fb7191cb842e32fd3a609efa339dda51d576791ef25e4ee0`。 [待批清单](../outputs/platform-live-deploy-20261201/foundation-bootstrap.review.pending.json) · [AWS 建表约定](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_CreateTable.html)
- **基础环境费用和边界。** 沿用仓库区域费率，730 小时估算固定基础约 USD 45.46，平均 1 LCU 约 USD 51.89，协调表及其他用量另计。RDS 与 ALB 只在真实基础环境清单获批后才能启动。后续仍须核对既有 Aurora、VPC、主路由、在用子网和旧租户不会被该次变更替换。 [区域费用基线](saas-first-open-shared-alb-rds-change.md#4-基础运行月费) · [DynamoDB 按需模式](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html)
- **范围核对及继续点。** 本轮只做本机准备和 AWS 公开费率核对。AWS 账户 API、云写入、数据库连接、发布和黑盒上线验收均为零。唯一下一步是批准清单后创建并读回协调表。随后补齐媒体桶和 Cell 交接，运行真实 `deploy.mjs plan`。T4.3 切库保持暂停。

- **获批执行回执。** 本机 PowerShell 17:21:37 启动原清单。实际尝试 STS 1 次、指定 DynamoDB DescribeTable 1 次，CreateTable 0 次。CLI 身份确认是 `402010193138 / techlong-sandbox-dev`。首次查表仅留下 `AWS_REQUEST_UNCONFIRMED`，未能证明表不存在。已停止原清单。CloudFormation、数据库连接、IAM、发布及其他 AWS 写入均为零。 [执行回执](../outputs/platform-live-deploy-20261201/coordination-bootstrap-d0bc361f1848/result.json)
- **失败诊断及最小修正。** 本机 AWS CLI 2.36.19 用三个无签名回环模拟请求复现错误格式。带 `(reached max retries: 0)` 的文本会绕过原解析；原 AWS 查表错误正文未留存，仍无法确定原始错误码。共享部署 CLI 改用结构化错误输出并兼容带重试后缀的文本，18 项定向离线测试通过。 [本机模拟证据](../outputs/platform-live-deploy-20261201/coordination-bootstrap-d0bc361f1848/cli-error-format.offline.json) · [AWS CLI 错误格式](https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-error-format.html)
- **唯一下一步。** 批准补件 `00a9c1e4c1dc18f9936f7179b1ddfe129077e34c05fc93765ad3d0b39dc6b5f6` 后，按相同表名、身份及请求上限续接。先核对身份及准确表，只凭明确不存在才使用尚未提交过的一次创建。未获补件授权前不重新查表。RDS、ALB、Web 和 T4.3 切库保持原边界。 [续批补件](../outputs/platform-live-deploy-20261201/foundation-bootstrap-error-format.review.pending.json)

- **补件完成回执。** 本机 PowerShell 2026-12-01T17:27:17.6038344-05:00 启动。STS 1 次，准确表 DescribeTable 2 次，CreateTable 1 次。身份与原 Sandbox 一致。首次 Describe 返回结构化 `ResourceNotFoundException` 后提交唯一创建，独立 Describe 确认表 `techlong-platform-operation-coordination` 为 `ACTIVE`，`PAY_PER_REQUEST`，唯一字符串分区键 `operationKey`。创建回包与独立回读的物理 `TableId` 均为 `25c47a76-b0f5-4602-a2f3-1ddaffad95f4`。 [执行及独立回读](../outputs/platform-live-deploy-20261201/coordination-bootstrap-00a9c1e4c1dc/result.json)
- **实际范围及唯一下一步。** 本轮唯一 AWS 写入为协调表创建。DynamoDB 条目写、CloudFormation、RDS、ALB、Web、IAM、数据库连接及真实开通均为零。部署配置的 `coordinationTableId` 使用上述回读值。下一步核定准确媒体桶归属和 Cell 输出依赖，补齐实际 `deploy.mjs plan` 的输入。T4.3 切库保持暂停。

<a id="platform-live-deploy-media-cell-review-20261201"></a>
#### SaaS 现网媒体桶和 Cell 输出依赖核对

- **获准范围与实际副作用。** 沿用用户批准的资源部署核对，在 `techlong-sandbox-user` 下读取精确 Sandbox 对象。9 项读取全部完成。AWS 写入、S3 对象读取、数据库连接、GitHub、Web 发布、安装及真实开通均为零。 [本机读回](../outputs/platform-live-deploy-20261201/media-cell-readback/result.json)
- **媒体桶。** CloudFormation 的准确物理栈将 `MediaBucket` 绑定到 `techlong-sandbox-tenant-images-402010193138-e9fdccd5d8c7685c`。带 `ExpectedBucketOwner=402010193138` 的 S3 位置读回确认 `ca-central-1`。这是历史待开通实例 `app_bbd626d7d3806af686073211` 的桶。旧租户 `9c5ee9e64509dcad` 的历史任务定义绑定另一个媒体桶。现阶段已确认归属，尚未选定正式首笔订单及其媒体授权。 [现网归属](../outputs/platform-live-deploy-20261201/media-cell-readback/result.json) · [旧租户媒体接线](aws-instance-release-persistence-wiring-installed-20261115.json)
- **Cell 依赖。** 现有 Cell 为 `UPDATE_COMPLETE`，Original 与封存摘要一致。三个旧输出 `VpcId`、`SubnetIds`、`TaskSecurityGroupId` 与旧租户栈保存的参数逐一相等，旧输出均无 CloudFormation Export。该 Cell 的 ECS Service 清单无分页且为空，具名旧服务独立回读为 `MISSING`。旧租户栈仍存在，资源包含任务定义 `:16` 和目标组。旧首开、Worker v5 和停复机路径仍有源码读取依赖，其中 Worker 匹配整份旧输出，恢复路径仍可能将输出传给旧租户。 [读者与绑定证据](../outputs/platform-live-deploy-20261201/foundation-input-facts.verified.json)
- **已补入实际预览输入。** 记录协调表物理 ID、已证实的桶归属、Cell Original、现有输出和具名租户引用，并绑定本轮证据摘要。常驻渲染器现有实现会重定向三个旧 Cell 输出，不能将当前无 ECS Service 当作兼容交接已完成。尚未生成或批准真实 `deploy.mjs plan`。 [实际输入事实](../outputs/platform-live-deploy-20261201/foundation-input-facts.verified.json)
- **当时的下一步（历史）。** 确认兼容边界后继续。建议保留旧 Cell 输出供旧租户及恢复使用，新平台读各自的共享输出，并保留整份输出校验的旧视图。媒体权限绑定到已选订单后再启用。确认后只做最小本地适配并离线验证，真实基础设施执行继续按实际部署清单授权，T4.3 切库继续暂停。

<a id="platform-live-legacy-retirement-shared-s3-20261201"></a>
#### 旧代租户退役与新租户共享 S3

- **用户调整范围。** 上一代租户及其专属资源全部退役，旧租户兼容和恢复退出主线。查清实际关联再按准确清单处理，存在共用资源时只解除可证明属于旧租户的关联。新平台、新租户和协调表继续沿当前主线实施。
- **新存储边界。** 新租户共用一个私有 S3 桶，以服务端绑定的稳定租户标识划分前缀。可访问的对象和列表按本租户前缀限制。旧媒体桶分别登记归属，前一轮桶归属证据留作历史。
- **现网读回。** 已开通的旧租户 `9c5ee9e64509dcad` 名下旧任务定义有 16 个修订，服务已缺失，应用栈仍有旧目标组及日志组。它的专属媒体桶有 9 个对象版本。未首开的旧租户 `e9fdccd5d8c7685c` 的专属媒体桶无对象版本。两桶均开启版本控制，无删除标记、在途分段上传或 Object Lock 配置。旧 API 和旧买家域名共有 3 个待解除的 DNS 记录。共用买家分发 `EDJYJUKAZ12BO` 同时承载 `buyer.sandbox.techlong.cloud`，只解除已确认的旧租户域名绑定。 [盘点及范围](../outputs/platform-live-deploy-20261201/legacy-retirement-inventory.candidate.json) · [DNS 回读](../outputs/platform-live-deploy-20261201/legacy-retirement-metadata/dns-readback.json)
- **旧执行入口与数据库。** 上一轮回读的 `techlong-sandbox/global-expired-stack-scan` 当时为启用并指向旧 Janitor，本轮已删除。旧 Aurora `techlong-sandbox-express-d001` 及唯一成员已停机，回读到一份集群级自动快照。还须核对旧首开实际执行入口和在途任务、Cell 专属网络的依赖、旧数据库及角色归属、集群其他库使用者与快照最后一份副本。两组旧租户的专属资源均纳入退役，按已证明的物理归属解除共用资源中的旧关联。 [准确依赖回执](../outputs/platform-live-deploy-20261201/legacy-retirement-metadata/exact-dependencies.json)
- **本地完成项。** 常驻候选由平台栈提供一个私有加密、开启版本控制的 S3 桶，新任务只读写 `tenants/<SaaS 实例 ID>/`，商品图片才通过共享 CDN 对外提供。部署核对实际桶、所有者、私有性与 CDN 绑定。Management 和 Inspector 按同一租户角色、前缀、桶及平台输出核对，SpeedFeast 上传入库及失败补偿删除沿用同一个带前缀的对象键。常驻 Cell 候选只提供新共享输出，旧专属资源清理和回读先于部署。 [模板和 IAM](../lib/deployments/execution/first-open-shared-media.mjs) · [部署回读](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs)
- **验证和授权范围。** 平台 50 项、SpeedFeast 34 项定向离线测试通过。SpeedFeast 的两个本机 HTTP 用例在沙箱内因回环 `fetch` 失败，放行本机回环后均通过，数据库和 S3 使用替身。AWS 只读在 Sandbox 完成 31 次，另有 3 次在本地参数校验终止，修正 CLI 参数类型后只提交原未发出的三次同对象查询。AWS 写入和删除、S3 对象正文读取、真实数据库连接、GitHub 推送或派发、发布和开通均为零。 [平台离线回执](../outputs/platform-live-deploy-20261201/shared-tenant-s3-offline.tap) · [租户后端离线回执](../outputs/platform-live-deploy-20261201/shared-tenant-s3-backend-loopback.tap) · [旧资源精确清单](../outputs/platform-live-deploy-20261201/legacy-retirement-inventory.candidate.json)
- **旧定时任务删除回执。** 用户明确批准单独删除 `techlong-sandbox/global-expired-stack-scan`。在 Sandbox `402010193138`、`ca-central-1` 通过 `techlong-sandbox-user` 核对执行身份、旧 Lambda 目标、扫描动作和旧栈的 `GlobalJanitorSchedule` 物理绑定，随后执行一次 `DeleteSchedule`。独立 `GetSchedule` 返回 `ResourceNotFoundException`。本轮 6 次只读、1 次删除。原 Lambda、IAM 角色、旧共享 Bootstrap 栈、Cell 定时任务、数据库和其余租户资源均无写入。旧栈模板仍声明该逻辑资源，实际状态与模板存在差异，旧 Bootstrap 入口继续仅供追溯。此回执仅确认该定时任务已消失，已派发作业的状态仍待查。 [删除前核验](../outputs/platform-live-deploy-20261201/legacy-retirement-metadata/janitor-pre-delete.json) · [删除及独立回读](../outputs/platform-live-deploy-20261201/legacy-retirement-metadata/janitor-delete-result.json)
- **旧模板撤项。** 按用户要求从旧 `s3-bootstrap.template.json` 移除 `GlobalJanitorSchedule`。常规、生命周期授权、Cell 授权及回退渲染共四种结果均不包含该资源，既有执行回执和历史 B5 审批约束仍通过校验。通用静态检查对 HEAD 中已有的 `review-express-live-delivery-v2.mjs` 报可能的秘密值，本次未改该文件。已部署旧栈的 Original 仍为历史实物记录，撤项本轮仅在源码完成。 [模板](../ops/aws-sandbox/cloudformation/s3-bootstrap.template.json) · [B5 渲染与历史校验](../ops/aws-sandbox/scripts/validate-b5-support.mjs)
- **常驻部署续跑和黑盒基线。** 实际 `deploy.mjs` 的 CLI、AWS 替身和验收替身 15 项定向测试通过。12 次 Sandbox 定向只读确认旧 Cell Janitor 为 `DISABLED`，Cell 无运行任务，旧 VPC 无 ENI、端点或两向对等连接。实际 Cell Original 仍声明 11 项旧网络资源及独立保留的 `CellCluster`。平台栈没有 ECS 服务，目标 `techlong-sandbox-control-pg16` 返回 `DBInstanceNotFound`。使用 Computer Use 打开 `https://console.sandbox.techlong.cloud/login`，浏览器返回 `ERR_NAME_NOT_RESOLVED`。此为部署前基线。实际 `plan`、`apply`、部署后黑盒、AWS 写入、发布和真实数据库连接均为零。 [部署离线测试](../outputs/platform-live-deploy-20261201/deploy-after-janitor-offline.tap) · [现场准备度](../outputs/platform-live-deploy-20261201/deploy-after-janitor-readiness.json) · [Cell 物理范围](../outputs/platform-live-deploy-20261201/deploy-after-janitor-cell-scope.json) · [浏览器基线](../outputs/platform-live-deploy-20261201/deploy-after-janitor-browser-baseline.json)
- **本轮授权与旧租户关联复核。** 用户批准独立 CloudFormation 变更移除旧 Cell 的 11 项网络资源，保留 `CellCluster` 和同一物理集群 `cell-sandbox-1`。在 Sandbox 完成 12 次定向只读。旧租户 `techlong-sandbox-tenant-9c5ee9e64509dcad` 仍为 `UPDATE_COMPLETE`，参数仍绑定旧 VPC `vpc-0136b6ba92a72cbf9`、两个子网和任务安全组。旧服务回读 `MISSING`。同栈的 `TenantTargetGroup` 物理后缀 `/5c3f443f78df9934` 仍由 ELB 确认属于该 VPC，挂载负载均衡器和注册目标均为零。该目标组在已批准的 Cell 11 项之外，预检停在 CloudFormation 写入前。 [现场核对](../outputs/platform-live-deploy-20261201/cell-retirement-authorized-preflight.json)
- **精确补件与已准备的退役差异。** 旧租户 Original 证明仅 `TargetGroupArn` 非导出输出引用目标组。补件只从旧租户栈移除 `TenantTargetGroup` 与该输出，保留任务定义、日志组及原执行角色。单项候选摘要已记入补件。Cell 本地差异已按原批准的 Original 摘要重算，恰为 11 项删除及四个旧输出移除，ECS 集群定义摘要完全一致。两份本地差异均未生成 AWS 变更集。 [待批目标组补件](../outputs/platform-live-deploy-20261201/cell-retirement-tenant-target-supplement.json) · [已批准的 Cell 本地差异](../outputs/platform-live-deploy-20261201/cell-retirement-approved-removal-delta.local.json)
- **并行本地修正。** 共享模式的常驻 Cell 渲染会撤去旧参数，现同步移除引用这些参数的旧可用区规则。包含删除差异校验和实际 CLI 替身的 29 项定向离线测试通过。AWS 写入、变更集创建或执行、实际部署、真实数据库连接和部署后黑盒均为零。 [离线测试](../outputs/platform-live-deploy-20261201/cell-retirement-and-deploy-offline.tap)
- **旧租户永久退役授权与执行。** 用户将当前 `TenantTaskDefinition :16` 和日志组 `/saas/cell-sandbox-1/tenant-9c5ee9e64509dcad` 加入目标组清单，明确接受历史日志永久删除。22 次预检读取覆盖区域内两个 ECS 集群的服务及运行或停止中任务、EventBridge Scheduler 和默认事件总线定时规则。未找到 `:16` 依赖。Original 与物理清单证明旧工作负载栈只有这三项，均为 Delete，两个栈输出均未导出。沿用栈原角色提交一次准确 `DeleteStack`，独立回读 `DELETE_COMPLETE`、目标组 `TargetGroupNotFound` 和精确日志组缺失。CloudFormation 将 `:16` 注销为 `INACTIVE`，单次 `DeleteTaskDefinitions` 获 ACK，最新回读 `DELETE_IN_PROGRESS`。历史 `:1`–`:15` 单列为 `INACTIVE`，无写入。 [预检](../outputs/platform-live-deploy-20261201/legacy-tenant-workload-v16-retirement-preflight.json) · [删除及独立回读](../outputs/platform-live-deploy-20261201/legacy-tenant-workload-v16-readback.json)
- **旧 Cell 11 项网络退役完成。** 目标组缺失后，刷新旧 VPC 网卡、端点、对等连接及物理资源。批准变更集逐项比对为原清单的 11 个 `Remove`，同一个 ECS 集群从未进入变更。创建一次、执行一次。独立回读栈 `UPDATE_COMPLETE`、变更集 `EXECUTE_COMPLETE`、11 项对应事件均 `DELETE_COMPLETE`，7 个可独立查询的 EC2 资源均返回准确的不存在错误。CloudFormation Original 只剩原 `CellCluster`，共享集群 `cell-sandbox-1` 仍为 `ACTIVE`。 [准确变更集](../outputs/platform-live-deploy-20261201/legacy-cell-retirement-write-journal.json) · [独立回读](../outputs/platform-live-deploy-20261201/legacy-cell-retirement-independent-readback.json)
- **真实常驻基础设施预览与本地修正。** 现网刷新资料已绑定到实际 `deploy.mjs plan`。最终清单 SHA-256 `42fdfe931e5f6ce6a030fe1e17902b0404b1ffd9ec71b0e410ca2badb5152a21`，平台栈 36 新增、7 修改，包括私有 PostgreSQL RDS、ALB、共享私有 S3／CloudFront 和网络。Cell 栈仅原地更新 `CellCluster`及输出，移除过期清理标记并写入常驻用途，20 项定向离线测试通过。前一份预览保留作历史。最终清单的 `web` 为 `null`。 [现网输入回执](../outputs/platform-live-deploy-20261201/legacy-retirement-foundation-source-readback.json) · [最终真实预览](../outputs/platform-live-deploy-20261201/permanent-foundation-live-plan.v2.json) · [定向离线测试](../outputs/platform-live-deploy-20261201/deploy-cell-permanent-tags-offline.tap)
- **旧修订终态与基础部署现场前置。** 13 次定向读取确认旧 `:16` 的准确 `DescribeTaskDefinition` 返回缺失，任务族 ACTIVE、INACTIVE、DELETE_IN_PROGRESS 三种清单均无该修订。历史 `:1`–`:15` 均为 `INACTIVE`。本次 `ca-central-1` 两栈原基线仍匹配，PostgreSQL 16.14／`db.t4g.micro`／gp3 支持 `ca-central-1a/b`，目标 ALB 和 RDS 名称均空闲，DynamoDB 协调表匹配且没有本平台操作锁。 [现网读回](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-readiness.json)
- **费用与 IAM 前置。** 当前官方加拿大中部公开费率，按 730 小时计算，基础环境固定约 USD 45.46／月，ALB 平均 1 LCU 时约 USD 51.89／月，含 RDS 计算和 20 GiB gp3、管理员 Secret、ALB、mTLS 信任库关联及两个公网 IPv4。S3／CloudFront、额外 IP／流量、请求、超额 CPU／备份和税按实。已核对 `iam:PassRole` 可用，当前 Cell 角色权限边界拦截 `ecs:ListTagsForResource` 和 `ecs:UntagResource`。CloudFormation 当前资源类型列出这些操作，而清单中集群仅改标签。精确补件只为 `cell-sandbox-1` 增加读标签权限及三个旧键的移除权限，权限边界当前仅由该角色使用。四个读写权限模拟用例已通过，其他集群、区域和标签键的否定用例均拦截。 [费用与待批范围](../outputs/platform-live-deploy-20261201/permanent-foundation-fee-and-approval-review.json) · [当前角色核对](../outputs/platform-live-deploy-20261201/permanent-foundation-role-readiness.json) · [补件和模拟](../outputs/platform-live-deploy-20261201/permanent-foundation-cell-tag-iam-simulation.json)
- **批准前费用及权限审查（历史）。** 本轮共 32 次 AWS 账户只读、0 次写入。一次批准 IAM 补件 SHA-256 `54ea05ec9cb526599944bf25f5cab68d661503c8fde5b57dd749a8996a3aa633` 和常驻基础设施计划 SHA-256 `42fdfe931e5f6ce6a030fe1e17902b0404b1ffd9ec71b0e410ca2badb5152a21` 及预计费用。获批后先应用并独立回读两项精确 IAM 动作，权限验证通过后继续已封存的基础设施 `apply`。本轮未执行 IAM 或 CloudFormation 变更、Web 发布或上线后黑盒，T4.3 继续暂停。 [IAM 补件](../outputs/platform-live-deploy-20261201/permanent-foundation-cell-tag-iam-supplement.json) · [部署计划](../outputs/platform-live-deploy-20261201/permanent-foundation-live-plan.v2.json)
- **授权与 IAM 结果。** 用户同一轮批准常驻清单及费用与精确 IAM 补件。执行两项指定 IAM 动作，Cell 角色新增 `PermanentFoundationCellTagsV1`，独占权限边界默认版为 `v2`，旧 inline 摘要一致。独立回读及四项权限检查通过。 [IAM 写入回执](../outputs/platform-live-deploy-20261201/permanent-foundation-cell-tag-iam-install-journal.json) · [独立 IAM 回读](../outputs/platform-live-deploy-20261201/permanent-foundation-cell-tag-iam-installed.json)
- **基础设施部署与异常处理。** 按获批摘要 `42fdfe931e5f6ce6a030fe1e17902b0404b1ffd9ec71b0e410ca2badb5152a21` 执行。首次 CLI 在平台变更集创建和执行后等待读回时返回 `AWS_REQUEST_UNCONFIRMED`。独立核对平台终态和模板、保留绑定、协调记录后，确认平台已完成，Cell 无变更集和写入记录。沿用原批准仅执行 Cell 的两个剩余动作。两次 CLI 共四项 CloudFormation 写入和对应协调动作，平台写入各提交一次。 [过程回读](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-v2/observations.json) · [续跑范围核验](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-v2/remaining-cell-preflight.json) · [最终 CLI 回执](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-v2-cell-resume/42fdfe931e5f6ce6a030fe1e17902b0404b1ffd9ec71b0e410ca2badb5152a21-result-a6868e0f-6108-4e44-83e1-ff503c538047.json)
- **终态与唯一下一步。** 独立回读两栈均为 `UPDATE_COMPLETE`，部署模板摘要一致，原 ECS 集群 `ACTIVE` 且旧清理标签已移除，协调锁已消失。RDS `techlong-sandbox-control-pg16` 为 16.14、私有、已加密且启用删除保护。ALB、共享私有 S3 和 CloudFront 均已回读，Cell 输出与平台资源一致。实际 CLI 正常停于 `ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED`，退出码 2 对应 Web 发布尚待回执。控制库实连、数据写入、Web 发布及部署后浏览器验收均为零。唯一下一步为恢复控制库阶段的明确授权，完成核验与 `0014` 并生成 Web 发布清单。T4.3 真实切库继续暂停。 [独立终态](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-v2-cell-resume/independent-terminal.json)

<a id="platform-live-deploy-control-init-status-20261201"></a>

#### SaaS 常驻部署第 2 步 · 独立控制库初始化

- **阶段归属已纠正。** 用户此前要求暂停 T4.3，后续批准涉及新平台控制库的纯结构导入、私网接入与只读复核。先前的「T4.3 前置恢复」是记录错误。原暂停指令有效，正式逐库切换、存量业务数据迁移与对账均未恢复。保留历史批准、回执及链接。 [暂停记录](#t43-pause-20261201)
- **重试前的实际部署进度（历史）。** 常驻基础设施已完成，部署入口返回 `ENVIRONMENT_READY_CONTROL_RECEIPT_REQUIRED`。四个现行 schema 的结构导出及隔离恢复已通过。私有 PostgreSQL 16.14 只读复核确认结构未落库，CloudShell、ENI、临时组和规则均已核销。Web 尚未发布。 [常驻基础设施回执](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-v2-cell-resume/independent-terminal.json) · [只读与撤回历史](#t43-control-schema-import-approved-20261201)
- **阶段更正时的继续点（历史）。** SaaS 部署停在第 2 步。若用户决定继续，单独审批新库 `techlong_control` 的纯结构初始化与回读，再核对 `0014`、角色、Secret 版本及 Web 所需的独立就绪回执。本轮仅更正文档，AWS 调用、数据库连接、SQL 执行与 Web 发布均为零。 [部署功能文档](saas-platform-aws-deploy-and-delete.md#2-部署平台)
- **结构初始化重试已授权。** 用户要求再执行一次数据库导入。使用同一 `techlong_control`、四个应用 schema 及已验证的固定 SQL。重新确认私网和目标，先测 TCP，再以一个事务检查身份和空状态并导入，提交后用新连接独立回读，撤回本次临时来源。范围限纯结构与其对象所有者，存量数据迁移、账本写入、`0011–0014`、租户库和 Web 发布仍未进入。
- **重试的私网入口已就绪。** 已重新核对同一 Sandbox 私有实例和目标安全组，目标为 `172.31.64.141:5432`，管理员密钥仍为原版本，仅回读元数据。原名 VPC CloudShell 唯一私网 ENI `eni-0d3a3a71314b7f880` 地址 `172.31.27.239`，绑定临时组 `sg-0cc57ba52a3874e25`。新入站 `sgr-0dd55d3295aa72586` 已独立回读，原两条规则保留。已交接 SHA-256 `8f91c3a32fc852cfeca78b7d69e2de2187eab7e729b1bdf07c8676c47f05d6e7` 的单次粘贴脚本，DNS 和 TCP 先于密码提示，导入事务与新连接读回的 SQL 字节未改。 [私网回执](../outputs/t43-first-cutover-20261201/platform-control-init-retry-ingress.json) · [固定脚本校验](../outputs/t43-first-cutover-20261201/control-rds-cloudshell-retry.receipt.json)
- **重试事务已提交。** 操作者回传固定导入 SQL 的 `T43_SCHEMA_IMPORTED` 与包装脚本的 `SAAS_CONTROL_READBACK_START`。前者位于 `COMMIT` 后，后者表示已进入独立连接回读。阶段标记沿用原固定 SQL，实际检查点仍为 SaaS 常驻部署第 2 步。等待新连接回执，勿重跑导入。 [导入 SQL 清单](../outputs/t43-first-cutover-20261201/control-rds-cloudshell-retry.receipt.json)
- **重试独立回读通过。** 操作者回传 `T43_SCHEMA_READBACK_OK` 和 `SAAS_CONTROL_IMPORT_AND_READBACK_OK`。锁定入口在 `COMMIT` 后开启新 `psql` 连接，以只读事务核对 16.14、TLS、目标库和所有权。四个 schema 共 43 张空表和 57 个函数，其中 29 个 `SECURITY DEFINER`。函数对 `PUBLIC` 的执行权限为零，业务数据和迁移账本行均为零。此批一次 DDL 事务，另一次独立只读连接，未运行 `0011–0014` 或发布 Web。 [提交回执](../outputs/t43-first-cutover-20261201/platform-control-init-retry-commit.json) · [独立回读](../outputs/t43-first-cutover-20261201/platform-control-init-retry-readback.json)
- **入口撤回检查点（历史）。** 本次临时入站 `sgr-0dd55d3295aa72586` 已撤销并独立回读，原两条规则仍在。待 CloudShell 退出和 ENI 释放，随后核销专用临时组。 [规则回读](../outputs/t43-first-cutover-20261201/control-schema-network-cleanup.ndjson)
- **本轮导入和撤回已完成。** 操作者确认删除本轮原名 CloudShell。首次检查 ENI 尚未释放，临时组删除未执行。AWS 清册随后确认 ENI `eni-0d3a3a71314b7f880` 消失，专用组 `sg-0cc57ba52a3874e25` 与临时入站 `sgr-0dd55d3295aa72586` 已核销，原 Web 和租户规则均保留。纯结构初始化已通过。阶段停在 SaaS 第 2 步，完整就绪回执仍需另审迁移账本、`0011–0014`、Web／Stripe 运行身份和版本绑定。Web 发布和 T4.3 正式切库都未执行。 [撤回终态](../outputs/t43-first-cutover-20261201/control-schema-network-cleanup.ndjson)
- **迁移账本核定。** 同一 Neon 源的 `0001–0010` 十条账本与本地规范化 SHA-256 逐条一致，`0014` 工具固定的 14 份 SQL 摘要全部复核通过。实库最新纯结构回执证明 `public.schema_migrations` 为 0 行，源导出包含账本表定义，未包含 `0011` 新建的两张首开表。原 `0003` 含带旧 Aurora 配置的环境种子，`0004`、`0006`、`0008` 含既有行回填。申请登记前十条时只绑定经核验的已恢复结构和实际登记时间，单列历史 DML 与现行配置取舍。`0011–0013` 逐条真实执行并原子记账，之后复用原 `0014` 入口写第 14 条及新连接读回。此前 PostgreSQL 16.14 隔离演练覆盖四份 DDL，未覆盖 RDS 登录和所有权交接。 [本轮核定回执](../outputs/t43-first-cutover-20261201/platform-control-ledger-runtime-review.json) · [实库导入回执](../outputs/t43-first-cutover-20261201/platform-control-init-retry-readback.json) · [原 `0014` 守卫](../scripts/apply-reviewed-first-open-rds-0014.ts#L98)
- **迁移身份。** `techlong_control_schema_owner` 为已有 `NOLOGIN` 对象所有者。`techlong_saas_control_migrator` 需独立登录，无高权限标志和角色成员关系，只持 `public.schema_migrations`、`public.first_open_executions`、`public.first_open_execution_events` 三张表所有权。`0011` 建表引用五张既有表，需离线复验空账本基线、临时 `CREATE`／外键权限、所有权移交及撤销。实库数据库和迁移角色 OID、有效批准及私网 Node／`pg` 入口仍缺。 [目标迁移身份](../ops/aws-sandbox/first-open-rds-control-grants.mjs#L190) · [首开表 DDL](../db/postgres-migrations/0011_first_open_execution_approval.sql)
- **Web 与 Stripe 运行身份。** Web 为 `techlong_platform_web_acceptance_v1`，用 `TECHLONG_SAAS_CONTROL_RDS_URL`，核对登录、会话、约定订单查询所需的读列及已启用的入口。Stripe 回调为 `techlong_sandbox_first_purchase_webhook`，用 `TECHLONG_SANDBOX_FIRST_PURCHASE_WEBHOOK_DB`，仅对 `webhook_order`／`complete` 开放执行。两者分别绑定当前私有 RDS 的独立 Secret ARN、JSON 键及固定版本。管理员密钥用于引导。当前回执只证明管理员密钥元数据和对象所有者，未证明运行角色、ACL 或两个固定版本真实就绪。导入时已关闭所有函数的 `PUBLIC` 执行。后续 ACL 需保留专用无登录定义者的最小授权，并补齐 Web 订单 GET 所需列。对照实际查询，订单表需要 25 列，现行开通授权只覆盖其中 15 列。旧 Web 权限审计含 PostgreSQL 17 才支持的 `MAINTAIN`，且假设执行者直接拥有表。更早的 Stripe／注册 DDL 会创建已导入的 schema，复用已审签名与授权，需按 16.14 和现有所有者适配。 [运行入口定义](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L58) · [PostgreSQL 17 权限变更](https://www.postgresql.org/docs/17/release-17.html#RELEASE-17-PRIVILEGES) · [订单查询](../lib/purchases/management.ts#L115)
- **本地核定时的阻塞和范围（历史）。** 实际重现 `enableOpening=false` 时模板仅注入 Web／Stripe Secret，但只提供这两份时返回 `FIRST_OPEN_SHARED_INSTALL_DISTINCT_DATABASE_ROLES`。首次就绪回执还需要实际 OID、独立 `0014` 回读、运行 Secret 绑定及一笔同工作区会话可读的约定订单／付款记录。当前业务表为空，验收记录及会话须单独核定。清除影响旧测试入口的环境覆写后，25 项定向离线测试全通过。AWS、数据库、Secret 值读取、角色或账本写入和 Web 发布均为零。唯一下一步为离线验证上述 16.14 所有权移交与 Web／Stripe 两身份最小接入，并把就绪所需的实库读写合入同一待批范围。T4.3 保持暂停。 [回执校验器](../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs#L50) · [本轮测试](../outputs/t43-first-cutover-20261201/platform-control-ledger-runtime-review-clean.tap)
- **Web-only 模板和就绪校验已接通。** 关闭租户开通时仅需 Web、Stripe 两份固定版本的登录密钥，实际任务注入和执行策略只含这两份数据库密钥。沿用旧四份绑定可生成相同的关闭态任务和执行策略。开启时仍要求四份，拒绝缺项、别名、同 ARN 和错误角色。常驻部署适配器的正常 `prepareWeb` 路径已用两份绑定从计划走到模拟验收。33 项定向离线回归全通过。 [渲染入口](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L65) · [常驻集成测试](../tests/platform-permanent-cloud.test.mjs) · [离线 TAP](../outputs/t43-first-cutover-20261201/platform-control-step2-offline-regression.tap)
- **PG16 迁移所有权和基线守卫已通过。** 同一导入包的两个隔离实例上八类目录指纹相同，只改函数正文而保留对象计数时能识别漂移。非超级管理员在隔离 16.14 登记十条已恢复结构基线，实际执行 `0011–0013`，移交指定三表，撤掉临时授权。原 `0014` 工具复用真实 SQL 与新 TLS 连接，回读 14 条精确账本，重复执行为 `already_applied`。错 OID 拒绝，故障注入全事务回滚。原工具与 Node／`pg` 已组包离线验证，实库执行来源的运行时仍待读回。 [只读目录指纹](../outputs/t43-first-cutover-20261201/platform-control-pg16-ownership-fingerprint.json) · [迁移演练](../outputs/t43-first-cutover-20261201/platform-control-pg16-ownership-rehearsal.json) · [运行包校验](../outputs/t43-first-cutover-20261201/platform-control-pg16-0014-runtime.json)
- **PG16 Web／Stripe 权限已通过。** 在同一还原和迁移次序之后验证两者直接 TLS 登录。Web 通过会话及订单详情 25 列读取。Stripe 仅可执行指定两项例程，直接表权限及交叉例程访问被拒。合成注册回滚后保留原门禁，合成回调重放只生成一项冻结任务且云执行未授权。7 个函数的正文及搜索路径保持，分别由两个专用 `NOLOGIN` 定义者持有，授权无剩余临时成员关系或 `CREATE`。迁移账本 14 条及三表归属保持。候选 SQL 以 `NOLOGIN` 结束，实库登录启用仍须绑定。 [权限演练](../outputs/t43-first-cutover-20261201/platform-control-pg16-runtime-rehearsal.json) · [候选 SQL](../outputs/t43-first-cutover-20261201/platform-control-pg16-runtime-candidate.sql)
- **同一待批实库范围已汇总。** 从原常驻私有 `techlong_control` 的目录签名、数据库 OID 和账本读证起步，依次完成基线、迁移角色及 `0014`、两项运行身份和固定 Secret、独立核销。实际库／角色 OID、两份 Secret 的 ARN 与版本、合成验收记录及会话仍待绑定，Web 发布保持独立。隔离 PostgreSQL 实例均已停止并清理，本轮 AWS、Neon／RDS、既有本机库连接、真实密钥值读取、发布及真实开通均为零。T4.3 保持暂停。 [待批范围和固定摘要](../outputs/t43-first-cutover-20261201/platform-control-step2-offline-review.json)
- **实库三项已获授权。** 用户明确要求完成实库迁移账本与 `0011–0014`、Web／Stripe 的两套独立身份及固定版本 Secret、一笔供上线回读的合成订单与付款。沿用上一条审定的原 Sandbox 私有 `techlong_control` 和一次临时私网来源。授权覆盖前置读证、固定迁移与权限、为验收最少的依赖对象和同工作区会话及临时来源撤回。Web 发布、真实支付、真实开通、旧环境数据和 T4.3 仍在范围外。 [已审定范围](../outputs/t43-first-cutover-20261201/platform-control-step2-offline-review.json)
- **同一私有目标和临时来源已核对。** 常驻 RDS 为 PostgreSQL 16.14、私有及受删除保护。临时 CloudShell 私网 ENI `eni-0f122df2912230f80` 只绑定本轮安全组 `sg-0c831ee37dcf08370`。新增唯一 TCP 5432 规则 `sgr-04a2d2f23824c680e`，原 Web 和租户入站规则保留。两个拟用的运行 Secret 在预检时尚不存在。已交接只读目录校验，等待实库 OID、八组结构指纹及空账本回执。迁移、运行角色及合成数据尚未写入。 [前置读证](../outputs/t43-first-cutover-20261201/platform-control-live-preflight.json) · [私网回读](../outputs/t43-first-cutover-20261201/platform-control-live-ingress.json)
- **实库指纹匹配，账本守卫待重验。** 同一 CloudShell 已通过固定私有 DNS 和 verify-full TLS，八组目录指纹全匹配。第二个只读连接在 `preflight.sql:16` 报 `syntax error at or near "DO"`，生成器未保留 psql 元命令转义。只读脚本未触发写入。唯一下一步为离线验证修正脚本，再在同一私有目标回读空账本。
- **修正后实库只读通过。** 同一私有 RDS 的 `techlong_control` 为 PostgreSQL 16.14，数据库 OID `16414`，通过 verify-full TLS、八组目录指纹、结构所有权与零行账本守卫。此步零写入，唯一下一步为在同一 OID 上登记基线并执行 `0011–0014`，提交后独立回读。 [实库只读回执](../outputs/t43-first-cutover-20261201/platform-control-live-catalog.json)
- **实库基线和 `0011–0013` 已提交。** 同一 CloudShell 的 Node 20 通过校验后的固定工具载入。只在 OID `16414` 登记与已导入结构一致的前十条账本，并真实执行 `0011–0013`。新连接回读迁移角色 OID `17734`，仍为 NOLOGIN。已据实库两个 OID 绑定原 `0014` 工具的计划，本步待独立比对 13 行账本、执行后用新连接回读 14 行，并关闭临时迁移登录。实际业务数据、Web 发布与 T4.3 切库未进入。 [基线提交回执](../outputs/t43-first-cutover-20261201/platform-control-live-baseline.json) · [绑定计划](../outputs/t43-first-cutover-20261201/platform-control-live-0014-exact-binding.json) · [本地 PostgreSQL 16.14 演练](../outputs/t43-first-cutover-20261201/platform-control-live-db-rehearsal.json)
- **实库迁移已完成，两个运行角色的权限已独立回读。** 独立迁移连接先比对 13 条账本，原 `0014` 工具返回 `applied`，提交后另开 TLS 连接确认共 14 条及固定 SHA-256。迁移角色 OID `17734` 已恢复 NOLOGIN 并清除临时密码，新连接确认。Web OID `17808`、Stripe OID `17809` 的最小授权事务已提交且另开连接回读，两角色仍为 NOLOGIN。下一步为在同一控制库验证两套独立登录和 Secret 版本，并用一笔合成记录完成业务回读。 [实库迁移及 ACL 回执](../outputs/t43-first-cutover-20261201/platform-control-live-migration-readback.json) · [运行身份离线演练](../outputs/t43-first-cutover-20261201/platform-control-live-runtime-scratch-rehearsal.json)
- **两套真实运行登录及一笔合成记录已独立回读。** Web、Stripe 各自用独立凭据和新 verify-full TLS 连接确认身份及最小 ACL。合成订单 `ord_saas_step2_acceptance_v1` 为 draft，关联待付款 `pay_saas_step2_acceptance_v1`，金额 100 CAD 分。Web 角色以新连接和同工作区验收会话回读通过。真实收费、派发、Web 发布和租户数据库改动均为零。临时 RDS 入站 `sgr-04a2d2f23824c680e` 已撤销并独立回读，原两条规则保留。两个 Secret 版本及临时来源最终核销仍待回执。 [运行登录回执](../outputs/t43-first-cutover-20261201/platform-control-live-runtime-sql-readback.json) · [合成订单回读](../outputs/t43-first-cutover-20261201/platform-control-live-fixture-readback.json) · [入站撤销](../outputs/t43-first-cutover-20261201/control-schema-network-cleanup.ndjson)
- **两份 Secret 的固定版本已独立回读，控制库就绪回执已验证。** Web 为版本 `4d582908-a6bf-44d9-80a0-2aadb7135947`，Stripe 为 `13ef3b13-2a50-4834-9e44-a751762de7af`，均为各自 Secret 的 AWSCURRENT，JSON 键 `database_url`。独立 AWS 读取仅取 metadata，未取 Secret 值。真实迁移、运行 ACL、合成记录与现有常驻栈已绑定到 `techlong/platform-control-readiness/v1`，SHA-256 `2a1d4976afb565e05cef6bf5498e04952bba89454c40270bc963af091c4b4fee`，通过部署入口的回执校验。Web 发布与 T4.3 保持原状态。唯一下一步为核销本轮 CloudShell、ENI 和临时组。 [运行 Secret 元数据](../outputs/t43-first-cutover-20261201/platform-control-live-runtime-bindings.json) · [独立就绪回执](../outputs/t43-first-cutover-20261201/platform-control-live-readiness-receipt.json) · [部署回执测试](../outputs/t43-first-cutover-20261201/platform-control-live-receipt-binding.tap)
- **临时来源已核销，第 2 步完成。** 操作者确认本轮原名 CloudShell 已删除，Secret 回执与独立 AWS 元数据及实库 OID 一致。首两次释放检查仍见托管 ENI，未执行删除。随后确认本轮 `eni-0f122df2912230f80` 不存在，按原范围删除 `sg-0c831ee37dcf08370` 并独立确认该组、关联及临时规则 `sgr-04a2d2f23824c680e` 均已消失，原 Web 和租户入站保留。常驻 RDS 及删除保护保留，实际业务收费、租户库写入、开通派发、Web 发布及 T4.3 切库均为零。唯一下一步为用已验回执与固定镜像审定第 3 步 Web 发布预览及现场验收清单，获批后执行。 [操作者与 AWS 双回执比对](../outputs/t43-first-cutover-20261201/platform-control-live-operator-match.json) · [网络核销终态](../outputs/t43-first-cutover-20261201/platform-control-live-source-closed.json)

<a id="platform-live-deploy-web-step3-local-preview-20261201"></a>

#### SaaS 常驻部署第 3 步 · Web 发布预览

- **开工与授权范围。** 承接用户「开始下一步」，本轮唯一交付为用已验 RDS 就绪回执和固定 ECR 镜像生成 Web 发布预览与现场验收清单。实际限本地读取、离线回放和定向测试。AWS、网站调用、数据库连接、Secret 值读取、发布和实际业务写入均为零，T4.3 保持暂停。
- **固定对象及经过实际入口渲染的本地差异。** 复用 `createPermanentCloud` 的环境检查、`prepareWeb`、现有回执校验、上轮两个已实装栈的模板与物理绑定。正式镜像为私有平台仓 `sha256:bda046d65b58a6978bb8a3fc5d0db562e5b570cdbc71105bb64b629553642bcd`，源码 `876589b185a59873039a2cb5755560304363c707`，沿用独立 ECR 回读。两栈基础设施在离线回放均为 noop。单一平台栈 Web 变化为 `TaskDefinition` 新修订、`Service` 新增及 `FirstOpenSharedWebDns` 新增。本地目标模板摘要 `7b7486bb5e3f3c8de53e0a14596106709448aca15eee6f6b4ae5d14ae5c46776`。无额外参数、共享资源替换或 Cell 更新。任务 0.5 vCPU、1 GiB，期望 1 个 Fargate 任务和 1 个任务公网 IPv4。保留两个 Stripe 测试输入与现有买家转发 HMAC，替换 Neon 与旧 webhook 数据库连接为既定 RDS 固定版本，合计五个引用、四个 Secret。开通和控制器在目标内保持关闭。 [本地预览](../outputs/platform-live-deploy-20261201/platform-web-step3-preview.local.json) · [17 项定向测试](../outputs/platform-live-deploy-20261201/platform-web-step3-offline.tap)
- **现行缺证与对应停止点。** Web 执行角色属单独访问栈。既有 `ExecutionOnly` 与边界回执不覆盖两份新 RDS Secret，目标候选 IAM 文档不能替代当期有效权限证据。待核执行角色信任、原策略和边界、四个 Secret 版本及 KMS、ECR 拉取和 `iam:PassRole`。既有 Stripe Secret 的历史客户托管 KMS 密钥一并核实。发现缺权，停在实际发布前，另列独立访问栈的准确补件，保持平台发布范围不变。 [原访问角色证据](aws-platform-hosting-w7n-access-observed.md) · [读证与现场清单](../outputs/platform-live-deploy-20261201/platform-web-step3-readiness.review.pending.json)
- **现场验收与范围。** 获批发布后，用浏览器打开 `console.sandbox.techlong.cloud` 的 HTTPS 健康接口和登录页，以匿名会话核对合成订单接口 401。操作者原私下会话只对约定同源订单 GET 证明草稿订单及关联付款读取，不能用真实扣款、注册或开通替代。独立核对实际运行 digest、ECS 稳定、ALB 健康目标、Route 53 别名及同一受保护 RDS。当前基础设施没有已验收的前一 Web 版本，失败时如实核对回退后的栈和服务，保留共享数据和未知写入记录。 [现场断言与停止条件](../outputs/platform-live-deploy-20261201/platform-web-step3-readiness.review.pending.json)
- **唯一下一步。** 批准整批定向只读清单 `9ca4bd822ae8b08d77b792ef64637160035fd282e9e4b507d986076f80fb9d80`，合计最多 104 次请求，其中前置取证最多 50 次，条件通过才在同一批运行最多 54 次只读实盘预览。实际发布、IAM 写入和账本回放均另审。 [待批只读清单](../outputs/platform-live-deploy-20261201/platform-web-step3-readiness.review.pending.json)
- **定向只读获批。** 用户批准 SHA-256 `9ca4bd822ae8b08d77b792ef64637160035fd282e9e4b507d986076f80fb9d80`，最高 104 次。先核对同一 Sandbox 身份、执行角色及固定版本等前置条件，前置最高 50 次。条件全部通过后才运行同批实盘计划，最多 54 次。发布、IAM 修改和 T4.3 恢复均在本轮范围外。
- **已批准实盘读证完成。** 2026-12-01 温尼伯 22:17:34 至 22:17:55，同一 `techlong-sandbox-user` 返回 Sandbox 账户 `402010193138` 的 `techlong-sandbox-dev`。前置请求 33 次全部返回，API 错误为零，最高 104 次。实盘只读发布计划 0 次。实际 AWS 写入、IAM 变更、Secret 值读取、数据库连接、发布、真实收费和租户开通均为零。 [实盘结果](../outputs/platform-live-deploy-20261201/platform-web-step3-readiness.approved-read.result.json) · [逐请求回执](../outputs/platform-live-deploy-20261201/platform-web-step3-readiness.approved-read.events.ndjson)
- **已核权限及撞车边界。** 访问栈绑定的 `TechlongSandboxPlatformWebExecutionRoleV1` 保持同账户 ECS 信任。即时 `ExecutionOnly` 与默认权限边界 `v4` 内容一致，无其他策略附着。两个新 RDS 版本均为 AWSCURRENT。对 Web 版本 `4d582908-a6bf-44d9-80a0-2aadb7135947` 和 Stripe 数据库版本 `13ef3b13-2a50-4834-9e44-a751762de7af` 的 `secretsmanager:GetSecretValue` 都返回 `implicitDeny`，且权限边界未允许。旧 Stripe 测试 Secret、买家 HMAC、ECR 拉取和精确角色的 `iam:PassRole` 均通过模拟。按读回的条件原文复核，旧 Stripe Secret 的拒绝条款明确将本执行角色列为例外，同账户 Secrets Manager 转发解密条件匹配，精确版本的 KMS 模拟通过。域名、新 Web 服务名与平台变更集均未见冲突，HTTPS 监听与转发规则匹配。 [权限及策略复核](../outputs/platform-live-deploy-20261201/platform-web-step3-iam-gap.verified.json)
- **停止点与唯一下一步。** 第 3 步继续进行中。由于两份固定版本读取均被拒，未执行只读实盘预览，离线候选保留。当前唯一继续点为审定独立访问栈的最小 IAM 补件，只在 `ExecutionOnly` 与现有权限边界各追加两条限定 ARN、版本及区域的 `GetSecretValue`。保留其他策略、信任、Secret/KMS 和常驻资源。实际 IAM 写入与 Web 发布仍分别待批，本次只读批准已用完。T4.3 继续暂停。 [候选差异与基线摘要](../outputs/platform-live-deploy-20261201/platform-web-step3-iam-gap.verified.json)
- **访问栈最小 IAM 补件已封存。** 沿用历史同栈模板、只读实盘策略及原变更集校验模式。本地复原访问栈 Original，规范化摘要 `091ad6053ec5368784616c4a315bf979634d0e37420d4a468f5d9bc3b8b90844` 与已回读实盘完全一致。只在 `ExecutionRole.Policies` 的 `ExecutionOnly` 和 `ExecutionBoundary.PolicyDocument` 各追加两条按 ARN、版本、区域精确限制的 `GetSecretValue`。预期两项均原地修改，目标规范化摘要 `327b7552cb68c42fd17c0360db0734311dd73a0fc9b194a07e6af0fbe64f8be4`。旧版策略与信任、Secret/KMS、平台栈、Cell 及数据库保持原绑定。22 项本地范围和变更集断言及 12 项现有回归均通过，反向去掉四处新增条目复原同一 Original；本轮 AWS 账户请求、IAM 写入、Secret 值读取和发布均为零。 [基线模板](../outputs/platform-live-deploy-20261201/platform-web-step3-access-original.verified.json) · [目标模板](../outputs/platform-live-deploy-20261201/platform-web-step3-access-target.local.json) · [现有回归](../outputs/platform-live-deploy-20261201/platform-web-step3-access-iam-regression.tap)
- **唯一下一步。** 批准访问栈补件清单 SHA-256 `7309d2e4e74c50165d523e4aeb60dcc700a99a2c7b6684456918db60637eb446`。同一 Sandbox 身份和准确访问栈下最多 90 次元数据读取及模拟，核对策略版本槽、当前策略和单一角色边界用途。实际差异匹配后，最多一次创建和一次执行 CloudFormation 变更集，启用自动回滚。执行后独立核对角色及权限边界标识、实际默认版本和两份策略正文，复模拟正确版本和越界场景。CloudFormation 可能清理历史非默认策略版本，旧文档已本地留存并将分别核对实际版本清单，直接 IAM 写入不在范围内。IAM 更新未获批前停在本地。Web 发布及 T4.3 仍分别受原边界约束。 [待批访问栈清单](../outputs/platform-live-deploy-20261201/platform-web-step3-access-iam.review.pending.json) · [托管策略版本规则](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_managed-versioning.html) · [项目历史版本清理回执](aws-auto-deployment-fast-track-f2f6-ecr-published.md#iam历史版本的实际变化)
- **访问栈补件获批。** 用户明确批准 SHA-256 `7309d2e4e74c50165d523e4aeb60dcc700a99a2c7b6684456918db60637eb446`，最多 90 次只读。仅在同一固定身份和访问栈预检、实际差异全部匹配时，各执行一次创建和执行变更集，启用 CloudFormation 回滚。执行后独立回读两份策略正文与固定权限。Web 发布和 T4.3 恢复均未进入。
- **已执行同一访问栈补件。** 温尼伯 2026-12-01 22:40:45 至 22:42:14。在同一 Sandbox `techlong-sandbox-dev` 身份下，15 项预检通过。CloudFormation 各一次创建和执行 `techlong-web-rds-secret-327b7552cb68c42fd17c0360`，实际两项均为原地修改，目标摘要 `327b7552cb68c42fd17c0360db0734311dd73a0fc9b194a07e6af0fbe64f8be4`。实盘变更集 `EXECUTE_COMPLETE`，访问栈 `UPDATE_COMPLETE`，两次写请求均确认且无重试。 [实际变更集](../outputs/platform-live-deploy-20261201/platform-web-step3-access-iam.changed-set.verified.json) · [逐请求回执](../outputs/platform-live-deploy-20261201/platform-web-step3-access-iam.executed.events.ndjson)
- **独立回读确认权限就绪。** 原执行角色和权限边界的物理标识一致。内联 `ExecutionOnly` 和边界默认 `v5` 正文均匹配批准摘要 `9edf1f352a3a3779b595d2352f132d2f8bb0b22fe0cd80c641681fdd028f3190`。版本清单由 `v3/v4` 变为 `v4/v5`，原默认 `v4` 保留，`v3` 已不在清单。两份固定版本的 `GetSecretValue` 模拟均允许，错版本、错区域、无关 Secret 和写入共六个负例均拒绝。实际 52／90 次只读全部返回，其中独立回读 22 次。直接 IAM 写入、Secret 值读取、数据库连接、平台或 Cell 更新、Web 发布和 T4.3 恢复均为零。已消费本次批准。 [独立实盘回执](../outputs/platform-live-deploy-20261201/platform-web-step3-access-iam.executed.result.json)
- **唯一下一步。** 审定并生成 Web 云端只读发布预览，绑定此 IAM 回执、固定 ECR 镜像和已验控制库回执，比较两个基础设施栈和平台 Web 增量。实际 Web 发布另审。SaaS 第 3 步继续进行中，T4.3 继续暂停。 [本地 Web 预览](../outputs/platform-live-deploy-20261201/platform-web-step3-preview.local.json)
- **Web 云端只读预览已授权。** 用户明确要求复用已验证的 IAM 回执、固定 ECR 镜像和控制库就绪回执生成第 3 步云端预览。本轮仅对已具名 Sandbox 资源读取元数据，采用同一技术清单的 54 次只读上限，单独记录本次指示。预期平台 Web 三项、平台基础设施和 Cell 均无变更。云端写入、变更集创建、Web 发布及 T4.3 恢复均为零。
- **Web 云端只读发布预览已通过。** 温尼伯 2026-12-01 22:47:40 至 22:48:11，固定 Sandbox Profile 使用本轮授权摘要 `1af91d4a13a5a3a43087aacf42407d86fc2285dbc78a113775aeda821031db5b`。已重新读取两个栈的 Original、物理绑定以及固定 ECR 和 Secret 元数据。实际 48／54 次只读均返回。绑定 IAM 独立回执 `a62482b8…` 和控制库就绪回执 `2a1d4976…`。固定 ECR 镜像 `sha256:bda046d65b58a6978bb8a3fc5d0db562e5b570cdbc71105bb64b629553642bcd` 的精确摘要存在，两个控制库固定 Secret 版本仍可核对。AWS 写入、变更集创建、Secret 值读取、数据库连接、Web 发布及 T4.3 恢复均为零。 [范围记录](../outputs/platform-live-deploy-20261201/platform-web-step3-live-preview.request.json) · [逐请求回执](../outputs/platform-live-deploy-20261201/platform-web-step3-live-preview.events.ndjson)
- **两栈和三项 Web 云端差异已核对。** 平台基础设施和 Cell 各为 `noop`，Original 和各自目标摘要一致。平台 Web 仅 `TaskDefinition` 修改、`Service` 新增、`FirstOpenSharedWebDns` 新增，目标摘要 `7b7486bb5e3f3c8de53e0a14596106709448aca15eee6f6b4ae5d14ae5c46776`，域名 `console.sandbox.techlong.cloud`。现有共享 RDS、ALB 和 Cell 资源保持原绑定。计划规范化 SHA-256 `18b1ea56a14a497f0f1ba26e76f256c06ccce3a8e85ec1c5ac167c9a39baacba`。 [云端只读计划](../outputs/platform-live-deploy-20261201/platform-web-step3-live.plan.json) · [实际核对回执](../outputs/platform-live-deploy-20261201/platform-web-step3-live-preview.result.json)
- **唯一下一步。** 以云端预览审定实际 Web 发布和现场验收范围，获批后才检查 CloudFormation 变更集并发布。正式发布、浏览器黑盒和实际站点回读均待现场执行。第 3 步保持进行中，T4.3 继续暂停。
- **实际发布与现场验收清单已封存。** 复用云端只读计划 `18b1ea56a14a497f0f1ba26e76f256c06ccce3a8e85ec1c5ac167c9a39baacba`、IAM、控制库和现有合成记录回执。固定变更集名 `techlong-platform-7025478956d16793ae3c0f5038560d29`。平台仅任务定义更新、Web 服务和 DNS 新增，现有共享设施及 Cell 均零。范围最多一次 CloudFormation 创建、一次执行，加既有协调表最多四次锁或意图写入。使用同一现行 AWS 身份，变更集缺任一 Web 项或出现额外项、目标 Original 差异或基线漂移时停在执行前。补上三项齐全门禁后，17 项定向测试全部通过，已覆盖缺任务定义而停止执行。 [待批清单](../outputs/platform-live-deploy-20261201/platform-web-step3-publish.review.pending.json) · [离线验收](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-offline.tap)
- **常驻预算增量及现场验收。** 一台 Linux/x86 Fargate 任务，0.5 vCPU、1 GiB、1 个任务公网 IPv4，按 730 小时估算新增 USD 23.47/月。现有共享资源、流量及可变用量另计。现有控制器和开通保持关闭。正式验收独立核对固定镜像、ECS 收敛、目标组、域名、同一 RDS 和 HTTPS。浏览器匿名核对健康、登录和合成订单 401，原操作员私下会话只用于同源订单 GET，精确回读已有草稿订单及待付款。执行入口在任何云端动作前先核对私密会话的摘要及已读快照时效。失败后保留证据和相关协调状态，按自动回滚结果独立读证，不重放云写。 [Fargate 区域公开报价](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/ca-central-1/index.json) · [公网 IPv4 报价](https://aws.amazon.com/vpc/pricing/)
- **唯一下一步。** 批准发布与现场验收清单 SHA-256 `d997e4a91a6243926de3666a4cc05a8cd123ef69f363196cba6700003136e6ec`，沿用原 PowerShell 私下会话完成发布前检查。实际发布和现场浏览器访问待执行。本轮只读取公开定价和本地回执并完成离线校验，AWS 账户请求、变更集、数据库连接、付款、开通和 T4.3 恢复均为零。 [本地预执行入口](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-review.mjs)
- **2026-12-02（温尼伯）原发布批准与实际停点。** 用户批准 `d997e4a91a6243926de3666a4cc05a8cd123ef69f363196cba6700003136e6ec`，摘要匹配。按本机 `Get-Date` 与保留偏移的原 UTC 时间戳复核，温尼伯 05:59 时 Web 预览约 7 小时 11 分，IAM 回执约 7 小时 17 分，首个截止是温尼伯 03:42:14。原始事实时间保留。实际发布入口没有启动，协调槽未打开，AWS 调用及变更集、发布、Secret 值读取、数据库连接均为零。操作者在昨晚原 PowerShell 回传 `PRIVATE_SESSION_MATCH`，已核对同一合成会话的令牌摘要。Cookie 未离开本机进程。
- **唯一下一步。** 同批只读刷新 SHA-256 `eeb09594cd6a6e7796863094602212f52f214d10c1314709510f8acb40e3cd57` 待批，最多 65 次。先核对同一 Sandbox 身份、原 Web 角色、边界默认 v5 及两份固定版本权限，最多 11 次。通过后复用 54 次以内的只读发布预览，仍限平台三项、平台基础设施和 Cell 零项。私密验收会话已在原窗口核对通过。待刷新结果确定时重新封存实际发布清单。SaaS 第 3 步进行中，Web 尚未发布，T4.3 继续暂停。 [只读刷新清单](../outputs/platform-live-deploy-20261201/platform-web-step3-resume-readonly-20261202.review.pending.json)
- **只读刷新获批。** 用户确认本轮清单 `eeb09594cd6a6e7796863094602212f52f214d10c1314709510f8acb40e3cd57`，最多 65 次。原 Web 发布清单已过快照门槛，仍无执行回执。本轮从 IAM 和固定版本复核开始，结果一致才生成云端预览。
- **2026-12-02（温尼伯）原范围只读刷新完成。** IAM 11 次、Web 预览 48 次，共 59／65 次全部返回。边界仍为 v5，角色、边界及策略正文一致，两份固定 Secret 读取模拟均允许。平台云端 Web 仍只改任务定义、新增 Web 服务及 DNS，平台基础设施与 Cell 各零项。固定镜像、控制库回执、目标模板、合成订单和原 PowerShell 私密验收会话均沿用。预览规范化 SHA-256 `92be43326424be28de640eb1361b3558df62102cfc0da3e776dc3f28ca3296f6`。只读核验与重新封存均未启动发布，AWS 写入及变更集创建均为零。 [刷新结果](../outputs/platform-live-deploy-20261201/platform-web-step3-refresh-20261202/result.json) · [IAM 回执](../outputs/platform-live-deploy-20261201/platform-web-step3-refresh-20261202/iam-readback.json) · [只读逐请求](../outputs/platform-live-deploy-20261201/platform-web-step3-refresh-20261202/requests.ndjson)
- **发布清单。** 批准新发布与现场验收清单 SHA-256 `73edfddc90db4ffccad0a05777fadad987766c77a1a6d2420e84ffb896cf2893`。已验证两栈范围、固定镜像、控制库、认证与匿名验收条件、最多两次 CloudFormation 和四次协调写入均与原清单一致。新预览派生新的一次性变更集名及意图键。原批准未启动。按新回执最早有效至温尼伯 11:04:28，开工快照校验以其实际观测时间为准。Web 待发布，T4.3 保持暂停。 [新待批发布清单](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-20261202.review.pending.json) · [原 PowerShell 执行入口](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-review-20261202.mjs)
- **2026-12-02（温尼伯）发布范围已批准。** SHA-256 `73edfddc90db4ffccad0a05777fadad987766c77a1a6d2420e84ffb896cf2893`。本地校验通过。执行入口需从已匹配的原 PowerShell 启动以继承私密验收会话。后续按本清单独立回读并进行匿名浏览器 GET 验收。
- **2026-12-02（温尼伯）发布入口已启动。** 原 PowerShell 于 06:27:23 CST 写入一次性启动回执。已核实 Node 进程在运行并读取 CloudFormation 栈。定向 `DescribeChangeSet` 查本清单变更集一次返回 `ChangeSetNotFound`，该观察只对应当时。待原进程结束回执与浏览器黑盒。 [启动回执](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-live-20261202/approved-attempt.json)
- **2026-12-02（温尼伯）SaaS Web 发布与现场验收通过。** 06:31:02 CST 原入口写入 `DEPLOYED` 回执，从启动到回读用时约 3 分 39 秒。CloudFormation 提交两次，原计划三项 Web 变更经变更集校验。平台基础设施与 Cell 沿用原状态，Cell 模板摘要、共享 RDS 标识均匹配。实际 ECS 任务定义 `techlong-sandbox-platform-web-v1:19`，单任务目标健康，固定镜像和站点 Alias 已回读。原 HTTPS 验收健康、登录及认证合成订单均通过，订单为草稿、付款为待处理。匿名浏览器 GET 核对健康页、登录页和订单拒绝，补一次匿名 HTTPS 获取状态码 401。协调写入通过原入口处理，未独立查询协调项。未提交表单、处理付款、触发开通或执行删除。 [部署结果](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-live-20261202/92be43326424be28de640eb1361b3558df62102cfc0da3e776dc3f28ca3296f6-result-f75facee-498c-4ae8-adb7-851d495ed1fa.json) · [浏览器验收记录](../outputs/platform-live-deploy-20261201/platform-web-step3-publish-live-20261202/browser-acceptance.json)

**此前进度与历史回执。**

原继续点（历史） **2026-11-30，本机 PowerShell Get-Date · T4.2「安装候选」进行中。** 上次临时来源已撤回。本轮已离线验证唯一 CloudShell 环境、会话和私网 ENI 的同源绑定，以及新窗口计费前准入。新 RDS 专项范围已封存，84 项离线测试通过。**当前唯一继续点**是批准新的现场清单 SHA-256 b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2，启动前将新范围的执行和撤回入口绑定到实际本机时钟。USD 5 上限，AWS 账户调用、CloudShell 启动和数据库实连本轮均为零。 [新现场范围](#t42-rds-only-next-source-review) · [上次撤回回执](#t42-rds-only-field-source-release-closed)

**2026-11-28（温尼伯）分支发布变更。** T4.2「安装候选」**进行中**。两仓 ECR 发布入口已本地实现，仓库变量 `ECR_RELEASE_BRANCH` 默认 `main`，由 GitHub Actions 在本人批准后自动推送。两仓源码候选和启用边界已封存。一次性集中只读已完成，GitHub 13／17、AWS 9／9。两仓 `main` 已选定封存候选，两座目标 ECR 和既有 OIDC provider 匹配，两个新角色名空缺。补证批 GitHub 9 次 GET 全部成功，两个专用环境与四个仓库变量均确认缺失，两仓 OIDC subject 已根据实时前缀推导。两仓专用审批环境、锁定 IAM 角色及环境级变量已配置并独立回读通过。两仓首次 OIDC 取证源码已离线封存并核验。两仓首次取证均在令牌端点检查时停止。端点修复及新父提交绑定已离线验证与封存，IAM 信任继续锁定。两仓修复版取证、角色信任开启及独立回读均已通过。两仓首次真实 ECR 发布已锁定本地候选、严格扫描和独立回读范围。平台首次真实发布与独立 ECR 摘要回读已通过。租户因 2 项 HIGH 停在扫描。用户确认继续本次租户 Sandbox 发布并接受两项 HIGH。一次性租户候选已封存并离线通过，租户一次性 Sandbox 发布已通过同镜像推送和独立 ECR 回读，两仓固定摘要已回填原试装清单。合成库引导、环境入口与退出时钟已离线验证，直发镜像保留。原试装清单的 34 次定向只读已在用户确认的屏幕 7:25 截止前全部完成。平台试装及退役模板已完成本地核对。定向补证实际完成 11 项，已确认执行人的 IAM 身份权限及具名旧租户的原网络绑定。用户已确认两小时试装只涉及平台环境，Cell 保持 Original。本地安装及退出门禁已通过 40 项断网测试。仅平台两小时试装审查清单已回填，三个内联模板已核验。T4.2 本机 11 月 29 日 11:00–13:00 的历史现场预检 26 项全通过，试装停在第一笔写入前。原限额内的撤回和停费回读已接通，102 项定向离线测试通过。本机 11 月 30 日 09:00–11:00 已关闭且未试装。分步三次只读已确认同一 Sandbox IAM 身份及唯一 CLI 登录事件，GetSession 返回后未通过本地校验，CLI 会话到期仍待确认。GetSession 逐字段脱敏诊断已接入，34 项定向离线测试通过。获批复核已完成三次定向只读，确认本次只缺模型可选的 lastUsedAt，到期值未留存。lastUsedAt 缺省适配已通过 34 项定向离线测试。获批的三次定向只读已确认自动续期后仍是同一 Sandbox 身份，CLI 登录会话本机到期为 11:48:36，本次回读时余量不足两小时。用户已取消预约两小时窗口。就绪启动和撤回时序已接通，75 项定向离线测试通过。本次现场 A 组三次只读均已执行，CLI 真实会话未覆盖本机 12:07 停费截止，已在预检前关闭。已在同代身份下用两次定向只读查明本次 CLI 会话实际到期为本机 11:48:36，不足原 30 分钟退役准备及 70 分钟停费回读。独立登录重试成功，三次定向只读确认同一 Sandbox CLI 外层会话本机 22:30:20 到期。用户已确认在场到独立停费核对完成，当次 A 组三次只读已通过。控制台登录回执和合并批准在本机 10:49 前未收到，本次在预检前关闭。本轮 A 组及 26 项正式预检全通过，试装槽已打开。终端审查拦截渲染输入，本次停止在首笔云写入前。当次 A 组、26 项预检和封存输入渲染均通过，首次前向身份核对遇到短凭据续期时间差，本次停止于首笔云写入前。本轮合并清单获批，A 组三次只读通过。本机 11:40 前没有当次控制台和在场确认，本轮在预检前关闭。已记录用户同身份控制台和在场确认，新准确合并清单已绑定。当前唯一继续点是在现有控制台会话下确认当次摘要，再执行 A 组与原 26 项预检。预检截止本机 11:53，USD 5 上限保持。 [当次控制台及合并清单](#t42-shared-trial-on-demand-console-confirmed-new-exact-scope) [本轮 A 组及关闭回执](#t42-shared-trial-on-demand-renewal-guard-a-passed-console-unconfirmed) [新合并清单](#t42-shared-trial-on-demand-renewal-guard-pending) [本次身份检查关闭回执](#t42-shared-trial-on-demand-sealed-render-credential-gap-closed) [当次正式预检](#t42-shared-trial-on-demand-sealed-render-live) [当次封存输入清单](#t42-shared-trial-on-demand-sealed-render-pending) [试装槽关闭及输入修正](#t42-shared-trial-on-demand-parallel-render-input-closed) [本轮正式预检回执](#t42-shared-trial-on-demand-parallel-live-preflight) [交接预绑定回执](#t42-shared-trial-on-demand-parallel-approval) [本次预检前关闭](#t42-shared-trial-on-demand-current-field-no-console-before-cutoff) [当次 A 组清单](#t42-shared-trial-on-demand-current-field-a-review) [独立登录及到期确认](#t42-shared-trial-on-demand-isolated-login-verified) [独立登录回执](#t42-shared-trial-on-demand-isolated-login-awaiting-user) [实际到期及就绪时限](#t42-shared-trial-on-demand-actual-expiry-too-short) [本次 A 组关闭回执](#t42-shared-trial-on-demand-a-coverage-stopped) [就绪启动变更](#t42-shared-trial-on-demand-start) [CLI 实际到期回执](#t42-shared-trial-nov30-cli-actual-expiry-verified) [可选刷新时间离线回执](#t42-shared-trial-nov30-cli-last-used-optional-offline) [会话定向复核回执](#t42-shared-trial-nov30-cli-session-diagnostics-recheck) [会话诊断离线回执](#t42-shared-trial-nov30-cli-session-diagnostics-offline) [分步会话回执](#t42-shared-trial-nov30-stepwise-cli-coverage-result) [分步登录回执](#t42-shared-trial-nov30-stepwise-cli-login-timed) [分步 STS 回执](#t42-shared-trial-nov30-stepwise-identity) [09:00 窗口关闭回执](#t42-shared-trial-nov30-0900-closed-before-preflight) [11 月 30 日已批准范围及开窗门槛](#t42-shared-trial-nov30-0900-abc-approved-awaiting-login) [11 月 30 日本地验收和集中待批](#t42-shared-trial-nov30-local-execution-ready) [11 月 30 日开窗复盘](#t42-shared-trial-nov30-0900-readiness-review) [11 月 30 日窗口](#t42-shared-trial-nov30-0900-window) [离线验收及候选窗口](#t42-shared-trial-manual-rds-handoff-verified-1220) [一次待批范围](#t42-shared-trial-remaining-scope-for-approval) [用户核验交接](#t42-shared-trial-user-rds-verification) [同一 CloudShell 历史补件](#t42-shared-trial-same-cloudshell-withdrawal-review) [撤回与停费离线回执及合并待批范围](#t42-shared-platform-only-withdrawal-readbacks-offline) [11:00 预检及停在写入前的回执](#t42-shared-platform-only-1100-preflight-passed-hold) [11:00 批准及现场门槛](#t42-shared-platform-only-1100-approved) [10:40 未启动和 11:00 候选](#t42-shared-platform-only-1040-closed-1100-review) [10:40 准确清单](#t42-shared-platform-only-1040-reviewed-window) [同窗试装及撤回离线回执](#t42-shared-platform-only-same-window-trial-offline) [10:30 实际预检与停止](#t42-shared-platform-only-1030-preflight-stopped) [10:30 批准回执](#t42-shared-platform-only-1030-approved) [10:10 结果与候选](#t42-shared-platform-only-1010-closed-1030-review) [26 项预检离线回执](#t42-shared-platform-only-preflight-batch-offline) [09:50 未启动回执](#t42-shared-platform-only-0950-not-started) [09:50 原清单补件](#t42-shared-platform-only-0950-execution-review) [现场覆盖办法已确认](#t42-shared-platform-only-console-onsite-confirmed) [InPrivate 实际观察和现场覆盖待确认](#t42-shared-platform-only-console-onsite-coverage) [本次单次只读结果](#t42-shared-platform-only-regional-console-login-result) [固定区域登录及一次只读](#t42-shared-platform-only-regional-console-login-review) [单次 ConsoleLogin 结果](#t42-shared-platform-only-direct-console-event-result) [直接 IAM 控制台观察回执](#t42-shared-platform-only-direct-console-observation) [会话覆盖定向取证结果](#t42-shared-platform-only-session-coverage-result) [会话覆盖及撤回权限取证](#t42-shared-platform-only-session-coverage-review) [08:35 续期核对回执](#t42-shared-platform-only-profile-0835-result) [原生 profile 续期审批清单](#t42-shared-platform-only-profile-continuation) [08:30 登录覆盖核对](#t42-shared-platform-only-0830-session-check) [条件式执行清单](#t42-shared-platform-only-execution-review) [两小时试装审查清单](#t42-shared-platform-only-window-approval) [仅平台试装与退出门禁](#t42-shared-platform-only-trial) [首次真实 ECR 发布执行](#t42-first-real-ecr-release-approval)。 [本地实现与分支配置](#t42-github-configurable-branch-ecr) · [手动下载记录](#t42-github-image-user-download-implementation)

**截至本次变更的推进沿革。**　T4.2「安装候选」进行中，11 月 27 日试装未开窗。实际入口核对确认公开仓制品和现有发布角色的边界不能承接全部输入。原清单已锁定私有交接、独立会话候选及整批定向只读范围。获准的 22 次只读入口与私有制品、独立会话本地接入已完成，59 项断网测试通过。温尼伯 11 月 27 日 18:31 已完成原 AWS 18 次、GitHub 4 次定向只读，一次性记录已消费，11 月 28 日旧窗口已取消。配置与私有交接已合并成同一份待审范围，桶策略与平台回锁基线已按实际摘要复算。用户已确认配置及交接候选边界。两端正式工作流已隔离封存并通过 57 项断网验证。原源码批已获批准，温尼伯 19:20:06 CST 核对时已过最迟启动点，零请求结束。本地推送与首次 CI 核对入口已通过 9 项断网验证。温尼伯 11 月 27 日 19:33 已验收一次普通快进及该固定提交首次 CI，3 个作业通过。配置、私有归档交接和到期清理的准确执行范围与温尼伯窗口已锁定，30 项离线测试通过。配置执行清单已获批。温尼伯 11 月 27 日 20:17 CST 最迟启动点已过，固定登录仅覆盖到 20:23:41 CST，未满足 20:28 CST 的要求。配置零请求结束，未上传归档，本批无归档版本待清理。同范围替代清单的配置已在温尼伯 11 月 27 日 20:25 CST 完成独立回读。20:38 CST 前未取得覆盖交接窗口的固定登录，交接零请求结束，本批无归档版本待清理。只含私有归档交接和清理的执行清单已绑定实际配置回执。私有归档交接已于温尼伯 11 月 27 日 20:58 CST 完成，两份固定版本独立回读均通过。用户已将对应清理改至温尼伯 11 月 28 日 08:00–09:00 CST，原晚间时段停用。用户随后确认以 Windows 实际显示时间为准。本机 UTC−05:00 的 08:00–09:00 对应温尼伯 07:00–08:00 CST。两份旧归档已于温尼伯 11 月 28 日 07:33 CST（本机 08:33）精确删除并独立回读。两仓直发源码与封存输入已完成本地逐文件核对。平台 81 项源码补件和旧 CI 上传门禁、租户 Distroless 固定值均已封存为本地候选。两仓最终源码候选已封存并离线核验。平台首次 `main` 推送预计只触发 2 个 CI 作业，启动 0 个临时 PostgreSQL 服务。租户保留 3 个作业。按公开仓规则，此次推送的 GitHub 制品只含扫描报告与必要回执。双仓源码已各一次普通快进并独立回读，平台 `241c4baa…`、租户 `874c0575…`。四个首次 CI 运行及五个作业均已回读，平台 2 个全部成功，租户 `docker` 成功、`check` 和 `Build and self-check app` 失败。本批于温尼伯 11 月 28 日 09:21:03.516 CST 收尾，GitHub GET 29／37。租户 CI 测试修复已封存为 `27c95436…`，两份测试文件更新，16 项定向离线测试通过。已核验同次扫描报告，本次 Sandbox 接受 `df67f029…` 上两项明确的 OpenSSL HIGH。正式门禁和首次 CI 结果按原记录。先前的审批后重建方案曾完成交接本地核定。公开作业留原始单平台清单和必要回执，受保护发布作业持同输入复现，原始清单、配置和各层全部一致才可直发。两仓复现尚未实证。两仓的手动 OCI 留证与直发前字节核对已在本地接入。39 项定向测试通过，清单、配置或后续层变化均在模拟 AWS 会话前停止。真实成对复现仍待实测。两仓 OCI 源码候选已隔离封存，工具版本和已有输入已核定。两仓固定材料已补齐，本地复现入口及发布前门禁已离线核验。先前已完成的成对复现材料包与预检入口仅供追溯。 [旧交付包和预检记录](#t42-direct-ecr-oci-carrier-local) [本地接入及验证](#t42-direct-ecr-oci-local-implementation) · [OCI 交接核定](#t42-direct-ecr-oci-byte-continuity) · [Sandbox 例外核验](#t42-direct-ecr-tenant-ci-sandbox-exception) · [本地修复和镜像阻塞](#t42-direct-ecr-tenant-ci-repair) · [租户 CI 定向诊断](#t42-direct-ecr-tenant-ci-diagnosis) [实际 CI 回执](#t42-direct-ecr-dual-source-push-result) · [源码批执行日志](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.events.ndjson) · [最终本地候选及核验](#t42-direct-ecr-final-two-job-ci) 发布和试装按各自准确范围另批。USD 5 上限、已确认的 S3 记录范围、私网和退役边界、Sandbox 专用 OpenSSL 例外保持。[仅归档交接与清理清单](#t42-shared-trial-ecr-archive-only) · [配置与私有归档执行清单](#t42-shared-trial-ecr-config-execution) · [源码快进及首次 CI](#t42-shared-trial-ecr-live-formal-source) · [正式源码与窗口](#t42-shared-trial-ecr-formal-source) · [配置与交接审批](#t42-shared-trial-ecr-config-handoff) · [同日实际结果](#t42-shared-trial-ecr-same-day-result) · [已批入口本地验收](#t42-shared-trial-ecr-hosted-preflight-local-ready) · [实际前置审定](#t42-shared-trial-ecr-hosted-preflight) · [本地接入回执](#t42-shared-trial-ecr-hosted-local) · [ECR 通道和领取对象](#t42-shared-trial-ecr-hosted-carrier) · [现场绑定回执](#t42-shared-trial-live-binding) · [三项候选离线验收](#t42-shared-trial-rds-exit-expiry-local) · [两小时试装与停费边界](#t42-shared-trial-two-hour-stop-decision) · [恢复回执](#t42-shared-rds-runbook-resumed) · [11 月 26 日历史试装清单](#t42-web-trial-decision)

**11 月 27 日变更。** 本次只调整镜像发布路径。GitHub Actions 构建、扫描平台与租户镜像，经批准后按已审摘要直接推送到各自的私有 ECR 仓库。两份旧 S3 归档已独立回读确认清理完成。11 月 28 日已完成两仓最终候选与公开制品范围的本地核验。原七项远端只读清单留作历史，远端 `main` 核对并入正式源码推送阶段。PostgreSQL 16 和 18 沿用已有通过记录。[GitHub Actions 直发 ECR](saas-first-open-direct-ecr-change.md) 变更登记当时只同步文档。19:33 的[首次 CI](#t42-shared-trial-ecr-live-formal-source)和 20:58 的[归档交接](#t42-shared-trial-ecr-archive-only)保留原回执。

**同步当前进度。** 每轮开工说明 T 编号、检查点、唯一交付及已批准的对象和动作。用户明确调整主线时，先在执行手册顶部登记范围与继续点，再对齐本节和主线顶部，随后执行。检查点开工、受阻、恢复或完成，以及批准范围或唯一下一步变化时，立即在同一次文档更新中对齐三处的检查点、状态、范围和唯一下一步。本节同时更新对应行，按日期追加实际动作、证据、范围对照及剩余项，保留历史记录。阶段边界有改动时，交叉核对第 6 节通过条件、本节跟踪行和现行待批清单。仅增加证据且当前状态和范围均未变时，只补本节。每轮收尾核对三处当前继续点一致。

**按证据验收。** 未开工写**待开始**或具体等待条件，开工后写**进行中**。受阻、缺证或结果不明时保留**进行中**，记最后确认的动作、阻因及恢复条件。达到该行通过条件并附证据后才标**已完成**。阶段内所有适用行通过后才标阶段完成。下一检查点按其进入条件和已有授权启动，缺批准时写明等待事项。同阶段的检查点可以共用覆盖它们的批准与证据。

**处理记录不一致。** 核对用户最近一次适用于该检查点的明确指示、本节对应行及执行记录。能确认只是遗漏同步时，补齐过期的当前状态并在本节登记依据，沿用原批准范围。授权不清、指示相互冲突或证据无法确定继续点时，记录冲突位置，停在该处请用户确认。

| 每轮记录 | 填写内容 |
|---|---|
| 当前步骤与批准范围 | T 编号、检查点、日期、目的和唯一交付。引用本轮指示或批准清单，写明预期调用方、环境、目标库或资源、允许的读写动作与数据范围，以及适用的窗口和次数上限。 |
| 完成项与实际影响 | 填实际调用方、实际目标的去敏标识、动作、结果和证据位置。对每个实际接触的库分别登记连接尝试与成功次数、读写范围。记录执行者启停本地库、建库、AWS 调用、IAM 变更及真实领取次数。未发生填 0，无法确认填“待核实”。凭据、完整连接串和业务数据正文不写入回执。 |
| 范围核对 | 比较预期目标／允许动作与实际目标／实际动作，证据相符写“范围内”。配置错误且已在连接前拦住，记拦截结果和实际连接次数。已经越界尝试或执行的动作写“已偏离”，记录对象和结果并停止。证据缺失写“待核实”。需要扩大对象、权限、费用或窗口时，先记录待决定的差异。 |
| 剩余项与下一步 | 写最后确认的动作、等待原因、谁处理、按什么条件恢复。已确认租户服务未启动时写“进行中，已通知用户启动，待原库可连接”。原因未确认时记实际错误。恢复后续记原检查点，其余独立用例按自己的证据更新。 |

T4.1 的范围核对以第 4.2 节两行本地目标为准。允许的写入限于本轮隔离的合成样本。执行者启停本地数据库服务、另建数据库、连接 RDS 或生产库、调用 AWS 以及领取真实客户任务的次数均应为 0。回归沿用 T2、T3 的审批、去重、回滚和回读断言，改用本轮允许的测试连接。历史测试使用的 `withDisposablePostgres` 会运行 `initdb` 并启停 PostgreSQL，其启动和清理流程不在本轮范围。跳过的用例记为待验证。[历史测试的数据库生命周期](../tests/first-open-postgres-fixture.mjs)

| 里程碑／检查点 | 进入条件和本步允许范围 | 通过时应填的证据 | 当前状态／证据 |
|---|---|---|---|
  | T1 离线镜像与入口 | M4；用模拟资源装配单进程三个步骤，不动 AWS。 | 代码提交、镜像自检和顺序回归；同一构建启动 Web 与开通入口，缺批准/缺依赖不能执行。 | **已完成**（2026-11-24）。同一 Linux/amd64 镜像配置摘要 `sha256:9e0f63d1f15149026c0630e4bb6863dc6d67c3f1d1a24feb46c2abe661c29572` 通过双入口断网验收。见下方完成记录。 |
| T2 离线按钮、状态与日志 | M1、M2、M5；用两条实例验证只批准 A、不影响 B。可与 T1 分开开发。 | 双人并发点击、执行中再点、越权点按钮／查日志、查看失败日志且无副作用的测试结果。 | **已完成**（2026-11-24）。隔离 PostgreSQL 的 A/B 双会话审批、原进度回读、越权和只读日志验收通过。见下方完成记录。 |
| T3 离线串联一单 | T1＋T2，接 M3、M6。用模拟 ECS 从按钮走到自检、激活和页面读回。 | 正常轨迹：一个执行编号、一次启动、一份结果；失败轨迹：启动响应丢失、迁移失败、自检不符或提交回读失败均显示正确状态。 | **已完成**（2026-11-24）。模拟 ECS 与回环 PostgreSQL 16.14 通过正常流程和规定的故障场景。见下方完成记录。 |
| T4.1 · 控制库适配 | T3 已完成。验证本地 SaaS 始终选现有 Neon 测试库，用合成订单验证业务行为。AWS 的 RDS 配置分支只做本地选择逻辑检查。 | Neon 测试目标与联网结果、事务失败回滚、重复付款及审批去重、新连接回读。Neon 不可用时记录错误和未验证项，保持原目标。 | **已完成**。现有 Neon PostgreSQL 18.7 的隔离回归证明事务回滚、付款及审批去重、模拟启动和领取各一次、新连接提交回读。RDS 配置选择和原生批事务断网通过。 |
| T4.1 · 租户库适配 | 验证租户服务端始终选用户已有的本地数据库。确认服务未启动即通知用户启动，等待原库可连接。 | 记录实际目标、租户归属、版本和隔离样本的读写结果，验证拒绝错误归属及非空库保护。只有已存在且可用于测试的隔离空目标才做初始化。缺目标时保留待验证项。 | **已完成（本地适用范围）**。原 `SpeedFeastMain` 15.3 上验证用户指定的 `public."Order"` 样本可读、错误归属被拒、原库非空。既有空 `test` schema 可做合成数据演练。固定整库初始化待适用的隔离空库。 |
| T4.1 · 迁移演练 | 前两行均通过。控制库在现有 Neon 测试库、租户库在用户已有的本地数据库各自演练。导出、恢复和回退只操作各自已隔离的合成样本。 | 分“控制库”和“租户库”填写实际目标／版本、导出恢复、对账、回退及证据。任一库缺少安全目标或实测证据时，本行保持进行中，不推进 T4.2。 | **已完成**。Neon 18.7 临时恢复表与 `SpeedFeastMain.test` 15.3 的合成数据导出、恢复、对账和失败回退均通过。 |
| T4.2 · 安装候选（共享 ALB 与单 RDS 实例） | T4.1 已通过。本地候选、传输演练和退出离线回归已完成。找到历史 RDS 存储密钥候选，当前权限待核。 | 对照 I1–I5 提交逐栈差异、权限和实际绑定、验证位置、预算和撤回。 | **本轮试装已收尾，转入 T4.3 前置核对。** [当前回执](#t43-cutover-readiness-20261201)。此前记录为 **原限额内的撤回与停费回读已接通，102 项离线验收通过。原限额的退出回读离线通过。用户接手 RDS 核验，手册已交付。剩余范围已确认，手工回执衔接 118 项离线通过。原本机窗口为 11 月 30 日 09:00–11:00。三项本地补件及 144 项离线验收已通过，A／B／C 已批准，本机 09:00 前未完成新登录取证和预检，已关闭且未试装。实证 CLI 会话本机 11:48:36 到期。就绪启动已离线通过，本次 A 组在预检前关闭，追加读回实际到期 11:48:36。独立登录重试已核实新会话本机 22:30:20 到期，待当次控制台在场覆盖。** [独立登录及到期确认](#t42-shared-trial-on-demand-isolated-login-verified) [独立登录回执](#t42-shared-trial-on-demand-isolated-login-awaiting-user) [实际到期及就绪时限](#t42-shared-trial-on-demand-actual-expiry-too-short) [本次 A 组关闭回执](#t42-shared-trial-on-demand-a-coverage-stopped) [就绪启动变更](#t42-shared-trial-on-demand-start) [CLI 实际到期回执](#t42-shared-trial-nov30-cli-actual-expiry-verified) [关闭回执](#t42-shared-trial-nov30-0900-closed-before-preflight) [原已批准范围](#t42-shared-trial-nov30-0900-abc-approved-awaiting-login) [本地验收及三组范围](#t42-shared-trial-nov30-local-execution-ready) [开窗复盘](#t42-shared-trial-nov30-0900-readiness-review) [窗口](#t42-shared-trial-nov30-0900-window) [离线验收](#t42-shared-trial-manual-rds-handoff-verified-1220) [已确认的合并范围](#t42-shared-trial-remaining-scope-for-approval) [用户核验交接](#t42-shared-trial-user-rds-verification) [原离线回执](#t42-shared-platform-only-withdrawal-readbacks-offline) 历史记录中，可配置分支的 ECR 发布入口在两仓本地实现后曾待启用。 [本地实现](#t42-github-configurable-branch-ecr) 旧私有保管候选见[历史回执](#t42-direct-ecr-first-scanned-custody)。 [决定和范围](#t42-github-image-user-download)。历史记录中 11 月 27 日试装未开窗。三项候选通过 35 项断网回归，现场输入已完成本地对照。专用 S3 领取、同侧审计及双运行 ECR 接入已通过 36 项断网验证。私有制品和独立会话需要补齐。获准范围的本地准备已通过 59 项断网验证。AWS 18 次和 GitHub 4 次只读已完成并回填。已汇总精确配置与交接候选。正式工作流、CI 和候选窗口已固定。准确源码已普通快进且首次 CI 三个作业通过。配置、私有归档交接和到期清理的执行清单已锁定，30 项离线测试通过。配置执行清单已获批。温尼伯 11 月 27 日 20:17 CST 最迟启动点已过，固定登录仅覆盖到 20:23:41 CST，未满足 20:28 CST 的要求。配置零请求结束，未上传归档，本批无归档版本待清理。同范围替代清单的配置已在温尼伯 11 月 27 日 20:25 CST 完成独立回读。20:38 CST 前未取得覆盖交接窗口的固定登录，交接零请求结束，本批无归档版本待清理。只含私有归档交接和清理的执行清单已绑定实际配置回执。私有归档交接已于温尼伯 11 月 27 日 20:58 CST 完成，两份固定版本独立回读均通过。用户已将对应清理改至温尼伯 11 月 28 日 08:00–09:00 CST，原晚间时段停用。用户随后确认以 Windows 实际显示时间为准。本机 UTC−05:00 的 08:00–09:00 对应温尼伯 07:00–08:00 CST。两份旧归档已于温尼伯 11 月 28 日 07:33 CST（本机 08:33）精确删除并独立回读。两仓直发源码与封存输入已完成本地逐文件核对。平台 81 项源码补件和旧 CI 上传门禁、租户 Distroless 固定值均已封存为本地候选。两仓最终源码候选已封存并离线核验。平台首次 `main` 推送预计只触发 2 个 CI 作业，启动 0 个临时 PostgreSQL 服务。租户保留 3 个作业。按公开仓规则，此次推送的 GitHub 制品只含扫描报告与必要回执。双仓源码已各一次普通快进并独立回读，平台 `241c4baa…`、租户 `874c0575…`。四个首次 CI 运行及五个作业均已回读，平台 2 个全部成功，租户 `docker` 成功、`check` 和 `Build and self-check app` 失败。本批于温尼伯 11 月 28 日 09:21:03.516 CST 收尾，GitHub GET 29／37。租户 CI 测试修复已封存为 `27c95436…`，两份测试文件更新，16 项定向离线测试通过。已核验同次扫描报告，本次 Sandbox 接受 `df67f029…` 上两项明确的 OpenSSL HIGH。正式门禁和首次 CI 结果按原记录。先前的审批后重建方案曾完成交接本地核定。公开作业留原始单平台清单和必要回执，受保护发布作业持同输入复现，原始清单、配置和各层全部一致才可直发。两仓复现尚未实证。两仓的手动 OCI 留证与直发前字节核对已在本地接入。39 项定向测试通过，清单、配置或后续层变化均在模拟 AWS 会话前停止。真实成对复现仍待实测。两仓 OCI 源码候选已隔离封存，工具版本和已有输入已核定。两仓固定材料已补齐，本地复现入口及发布前门禁已离线核验。先前已完成的成对复现材料包与预检入口仅供追溯。 [旧交付包和预检记录](#t42-direct-ecr-oci-carrier-local) [本地接入及验证](#t42-direct-ecr-oci-local-implementation) · [OCI 交接核定](#t42-direct-ecr-oci-byte-continuity) · [Sandbox 例外核验](#t42-direct-ecr-tenant-ci-sandbox-exception) · [本地修复和镜像阻塞](#t42-direct-ecr-tenant-ci-repair) · [租户 CI 定向诊断](#t42-direct-ecr-tenant-ci-diagnosis) [实际 CI 回执](#t42-direct-ecr-dual-source-push-result) · [源码批执行日志](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.events.ndjson) · [最终本地候选及核验](#t42-direct-ecr-final-two-job-ci) · [配置与私有归档执行清单](#t42-shared-trial-ecr-config-execution) · [集中审批](#t42-shared-trial-ecr-config-handoff) · [同日实际结果](#t42-shared-trial-ecr-same-day-result) · [实际前置审定](#t42-shared-trial-ecr-hosted-preflight)[本地接入回执](#t42-shared-trial-ecr-hosted-local)[ECR 通道和领取对象](#t42-shared-trial-ecr-hosted-carrier) · [现场绑定回执](#t42-shared-trial-live-binding)[A 时段前置审查](#t42-shared-trial-a-readiness) · [两小时试装与停费边界](#t42-shared-trial-two-hour-stop-decision) [11:53 现场试装](#t42-shared-platform-only-nov30-field-started)。前向独立回读已通过。[实况回执](#t42-shared-platform-only-nov30-field-forward-confirmed) CloudShell 未启动回读通过。[撤回开始回执](#t42-shared-platform-only-nov30-field-withdrawal-started) 首次 ListImports 失败已保留。最新状态：仅平台试装已独立确认停费，10 项留存资源已独立确认全部移除。待审定 RDS 私网实连及分库角色验证范围。 [留存范围](#t42-shared-platform-only-nov30-field-retention-disposition-review) [留存批准](#t42-shared-platform-only-nov30-field-retention-disposition-approved) [留存预检](#t42-shared-platform-only-nov30-field-retention-preflight-blocked)。[受阻回执](#t42-shared-platform-only-nov30-field-withdrawal-blocked) [恢复批准](#t42-shared-platform-only-nov30-field-withdrawal-recovery-approved) [恢复实况](#t42-shared-platform-only-nov30-field-withdrawal-recovery-started) [解绑回执](#t42-shared-platform-only-nov30-field-disarm-confirmed) [独立停费回执](#t42-shared-platform-only-nov30-field-fee-stop) [定向恢复清单](#t42-shared-platform-only-nov30-field-retention-preflight-recovery) [定向恢复批准](#t42-shared-platform-only-nov30-field-retention-preflight-recovery-approved) [定向恢复停点](#t42-shared-platform-only-nov30-field-retention-preflight-recovery-blocked) [三项补证清单](#t42-shared-platform-only-nov30-field-retention-final-review) [三项补证批准](#t42-shared-platform-only-nov30-field-retention-final-approved) [最终预检通过](#t42-shared-platform-only-nov30-field-retention-final-passed) [策略独立回读](#t42-shared-platform-only-nov30-field-retention-arm-confirmed) [留存处置完成](#t42-shared-platform-only-nov30-field-retention-closed) |
| T4.2 · 两仓镜像交付与 ECR 发布 | 两仓分别配置发布分支，默认 `main`。 | 用户本人批准发布作业后，GitHub Actions 构建、扫描并推送至对应 ECR。 | **进行中。集中只读已完成，GitHub 13／17、AWS 9／9。两仓已按实际远端 `main` 选定封存候选。最新 GitHub 只读 9 次确认六个对象均缺失，OIDC subject 已推导。两仓锁定配置已独立回读，取证源码候选已离线封存。两仓首次取证的令牌端点错误已确认，修复候选离线验收通过。平台首次真实发布与独立 ECR 回读已通过。定向只读 34／34 已完成，补证实读 11 项且按门禁跳过 1 项。仅平台试装与退出门禁通过 40 项断网测试。新增三个内联模板和试装审查清单，18 项定向回归通过。Cell 写入为零。原生 profile 续期入口通过 53 项断网回归，真实同一身份已核。14 次定向取证确认 CLI 会话有效至本机 19:08:14，撤回权限模拟通过。11:00–13:00 历史现场预检 26 项全部通过，RDS 与 ALB 名称当时空闲，该窗口零写入、未试装。原限额撤回回读已接通，102 项离线测试通过，缺三组独立现场读证范围。** [集中预检](#t42-github-ecr-enable-readonly) [分支发布](#t42-github-configurable-branch-ecr) [本地实现](#t42-github-image-user-download-implementation) [决定和范围](#t42-github-image-user-download)。 先前方案记录中，两仓本地候选已核验。平台 2 作业、0 个临时 PostgreSQL 服务，租户 3 作业。双仓各一次普通快进及独立 `main` 回读已确认。平台 2 作业均成功，租户 `docker` 成功，其余 2 作业失败，原因已定向定位。本地修复已封存，16 项定向测试通过。已核验本次 Sandbox 两项精确 HIGH 例外，OCI 留证和会话前比对已本地接入并离线验证。旧方案两仓实际复现未执行，原件直发待实施。 [本地接入及验证](#t42-direct-ecr-oci-local-implementation) · [OCI 交接核定](#t42-direct-ecr-oci-byte-continuity) · [Sandbox 例外范围](#t42-direct-ecr-tenant-ci-sandbox-exception) · [本地修复和镜像阻塞](#t42-direct-ecr-tenant-ci-repair) · [实际 CI 回执](#t42-direct-ecr-dual-source-push-result) · [最终候选及触发路径](#t42-direct-ecr-final-two-job-ci) · [原候选和待批历史](#t42-direct-ecr-fixed-input-lock) · [源码接续回执](#t42-direct-ecr-source-candidate-readiness) · [变更定稿](saas-first-open-direct-ecr-change.md) |
| T4.2 · 安装 | 新候选、本次范围批准及固定 ECR 摘要发布回执就绪。按批准对象安装单 VPC 内共享资源及独立 Web／租户承载的环境依赖。 | 分栈记录实际调用、计费项、共享输出与保留依赖，业务写入仍指源库。 | **仅平台 Sandbox 试装与撤回均已结束。** 已独立确认平台前向栈、新私有 RDS 及共享 ALB。CloudShell 未启动已确认。首次 ListImports 失败后已获批恢复，17 项零引用通过并创建解绑 Change Set。平台试装撤回及独立停费已完成，本次试装留存处置已独立验收完成。 [留存批准](#t42-shared-platform-only-nov30-field-retention-disposition-approved) [留存预检](#t42-shared-platform-only-nov30-field-retention-preflight-blocked)。正式安装另审。[现场回执](#t42-shared-platform-only-nov30-field-fee-stop) [定向恢复清单](#t42-shared-platform-only-nov30-field-retention-preflight-recovery) [定向恢复批准](#t42-shared-platform-only-nov30-field-retention-preflight-recovery-approved) [定向恢复停点](#t42-shared-platform-only-nov30-field-retention-preflight-recovery-blocked) [三项补证清单](#t42-shared-platform-only-nov30-field-retention-final-review) [三项补证批准](#t42-shared-platform-only-nov30-field-retention-final-approved) [最终预检通过](#t42-shared-platform-only-nov30-field-retention-final-passed) [策略独立回读](#t42-shared-platform-only-nov30-field-retention-arm-confirmed) [留存处置完成](#t42-shared-platform-only-nov30-field-retention-closed) |
| T4.2 · 切库前验证 | 共享私有 RDS 内两个目标业务库及环境就绪，现场验证范围获批。 | 从已有适用来源核对私有 5432、逐库 TLS／角色、错库拒绝、恢复与迁移路径，以及共享 ALB／目标组和出口依赖。试写限获批隔离对象。 | **按用户决定跳过双库合成引导及角色隔离实测。** 试装已取得私网 TLS 连接和 16.14 版本记录，后已独立确认实例与试装依赖撤回。 [试装退役回执](#t42-rds-only-withdrawal-source-confirmed) · [免测决定](#t43-cutover-readiness-20261201)。早期会话停止记录保留。 [刷新现场](#t42-rds-only-same-name-fresh-readiness) · [上次同名撤回](#t42-rds-only-same-name-continuation) · [来源撤回](#t42-rds-only-field-source-release-closed) |
| T4.3 · 确认切换顺序与窗口 | T4.2 试装收尾及免测决定已登记。独立核实持久目标、准确迁移源、第一库和受影响的 AWS 应用。 | 每库的原写入端、停写窗口、回退点、在途任务处置及过渡状态的验证方法。实际停写和恢复时间分别记在对应库行。 | **暂停。** 已确认控制库先于租户库切换，原只读批未执行。等待用户明确恢复。 [暂停记录](#t43-pause-20261201) |
| T4.3 · 租户库切换 | 仅对获批租户将 AWS 业务数据从指定 Aurora 源切到共享实例内该租户的业务库，并切换对应的云上业务绑定。在控制库切换及过渡状态通过后执行。 | 最终同步与业务对账、AWS 业务角色及唯一写入端、租户 ECS 回读原记录、回退点。变更清单须能看出用户本地租户库及连接配置均在切换范围外。 | **暂停。** 历史 Aurora 候选保留，实际迁移对象及切换须在 T4.3 恢复后另行审批。 [暂停记录](#t43-pause-20261201) |
| T4.3 · 控制库切换 | 仅对 AWS 部署将获批的 SaaS 控制数据从指定 Neon 源切到共享实例内的控制库。本次先切此库，完成对账并核对一新一旧过渡状态。 | 最终同步与订单、审批、租约对账，云上唯一写入端、应用回读、支付去重及回退点。核对配置差异，本地 SaaS 仍指向原 Neon 测试库。 | **Sandbox 测试导入、独立回读及临时资源核销已完成。** 38 条业务行和一条新管理员凭据已提交至当前 `techlong_control`。原 Neon 库和现有 Web 连接保留。正式逐库切换仍暂停。 [当前迁移检查点](#t43-sandbox-control-test-data-20261202) [暂停记录](#t43-pause-20261201) · [SaaS 部署接续](#platform-live-deploy-control-init-status-20261201) |
| T4.4 · 切库后网络环境验收 | 两库切换通过，从代表最终 Web、租户网络和身份的已有获批来源核验第 5.2 节。 | 分别记录公网 443／mTLS 8443、任务直连拒绝、私有 5432 与跨库拒绝、AWS／Stripe 出口及 GitHub 实际网络层证据。真实开通领取为零。 | **待 T4.3 通过及环境验证批准** |
| T4.4 · 旧配置处置 | 网络环境验收通过，按第 5.3 节核实旧专用对象、使用者和回退依赖。 | 记录候选剔除、共享保留和另批的实际退役及复验，各项按实际发生记证。 | **待网络环境验收** |
| T5 · 确认单笔验收范围 | T4 所有适用项通过，另批一条已付款且仍可领取的 Sandbox 任务。 | 记录实例、任务、版本、镜像摘要及批准引用，核对该任务的 GitHub 和旧按单 ECS 两种来源均已关闭且无在途执行。 | **待 T4 通过及 T5 单独批准** |
| T5 · 运行与回读 | 单笔范围获准，在同一 Web ECS 任务的同一容器内按批准启动本单子进程。 | 一个执行编号、一次子进程启动、一次领取。Management 经 mTLS 8443 下发配置，Inspector 验证租户 RDS、镜像、443 就绪与配置。激活后新连接回读首版和客户页面状态，记录子进程退出及 Web 仍可用。开通专用 ECS RunTask 和 GitHub 派发均为零。 | **待 T4 通过及 T5 单独批准** |

T4.3 两个切库行按库名登记。执行顺序以当轮批准记录为准，第一库通过后在该库行补记过渡状态的实测结果，再进入第二库。T4.4 对清单内需退役但尚未获批或结果待核实的资源写“待批准”或“待核实”，该检查点保持进行中。现网资源是否存在须有对应证据，模板差异只证明候选内容。保留项和仅在候选中提出的项记录依据即可。账单到达后可补记费用结果。

试装的回执记录当时状态和已撤、保留的依赖。T4.3 核对每个逻辑库切换所需路径，T4.4 核对最终混合网络。必需路径已撤时，在该行记待恢复，取得相应批准并复验后再推进。

<a id="t42-shared-alb-rds-record"></a>

**2026-11-27 定稿回执 · T4.2 安装候选进行中。** 已对齐总方案第 4.2、5、6、6.1 节、执行手册和主线顶部。正式变更列明新旧约束、访问路径、分库隔离、费用、验收和撤回。本轮已核对三处继续点、跟踪行、现行文档的本地链接、原完成项及历史正文，复算一个平台加一个标准租户基础小计 USD 98.82/月。实际范围仅本地文档。本轮应用代码改动、数据库连接与写入、AWS 账户调用、IAM 变更、资源启停、部署及真实领取均为零。新版候选与离线、云端实证仍待取得。唯一下一步是按定稿在本地调整并离线验证 T4.2 安装候选，交付一份含逐栈差异、权限、费用及撤回条件的试装清单。[正式变更](saas-first-open-shared-alb-rds-change.md)

<a id="t42-shared-rds-runbook-conflict"></a>

**2026-11-27 文档核对停止回执 · T4.2 安装候选进行中。** 预期交付为按定稿本地实施并离线验证的 I1–I5 试装清单。实际最后确认到现行条文核对。执行手册第 1 节写明“两套私有 Amazon RDS for PostgreSQL”。手册顶部、变更定稿第 1、3 节和总方案第 4.2 节写明平台栈只持有一个私有实例，`techlong_control` 与租户库是其中两个独立业务库。实例数量直接影响逐栈差异、撤回与费用，按用户指示停在此处。实际只核对及同步本地文档。代码、模板、测试变更和测试执行均为 0，AWS 账户调用、真实数据库连接、IAM 或云资源变更、发布及订单领取均为 0。唯一下一步是确认执行手册第 1 节按定稿统一为单个私有 RDS 实例承载两个独立业务库。 [执行手册第 1 节](aws-auto-deployment-execution-runbook.md#1-唯一主线与完成标准) · [变更定稿第 3 节](saas-first-open-shared-alb-rds-change.md#databases) · [总方案第 4.2 节](#rds-migration)

<a id="t42-shared-rds-runbook-resumed"></a>

**2026-11-27 恢复回执。** 用户确认执行手册第 1 节按单实例双业务库执行。手册、主线顶部和本节已同步，原停止回执保留。按既有本地范围继续 I1–I5。真实 AWS、数据库连接、IAM、发布、安装和订单领取仍另批。

<a id="t42-shared-trial-checklist"></a>

#### T4.2 新版环境试装清单（2026-11-27，温尼伯）

**本地安装候选已验证，T4.2 整体仍进行中。** 预期目标为 Sandbox `402010193138`／`ca-central-1`。使用封存的两份原栈字节和合成绑定渲染，下面的数量与摘要对应离线样例。11 月 26 日的双 VPC、全私网、双实例候选及其批准、时段和预算保留作历史。T4 只验依赖环境，正式开通归 T5。 [定稿](saas-first-open-shared-alb-rds-change.md) · [逐栈差异和 SHA-256 回执](../outputs/t42-shared-alb-rds-local/stack-diffs.verified.json)

| 检查点 | 本地已确认的改动与调用边界 | 实际试装前待确认 |
|---|---|---|
| I1 · 平台与租户承载 | **平台栈** `techlong-sandbox-platform-hosting-v1` 的环境段在封存原件基础上新增 19 个资源、19 个输出，参数无差异。包括唯一共享 ALB、两个监听器、平台目标组及转发规则、ALB／应用／RDS 安全组与准确端口引用、共享 RDS 及 Gateway 绑定。样例 S3 Gateway 复用，DynamoDB Gateway 新增。条件性的原生 Web 段回读前一段后新增 Web Service、控制台 A Alias 和共享 Web 任务角色，并修改原 Web TaskDefinition。开通关闭的样例省略共享任务角色。Web 命令仍为 `node ops/platform-hosting-v1/start.mjs`。**租户栈**独立部署 Fargate Service 和 TaskDefinition，另有自己的 IP 目标组及三条 ListenerRule。两应用部署均固定 ECR 镜像和 Secret 版本，公网 IP 出站，`3000` 只收共享 ALB 安全组。新版容器省略日志驱动，开通业务日志写控制库。 [平台与 Cell 模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [租户栈渲染](../lib/deployments/execution/single-tenant-workload-strategy.ts) | 正式源码／OS 扫描及两个 ECR 摘要、实际共享 VPC 和两 AZ 的可用公有子网／私有数据库子网、证书与公网资源恢复范围待锁定。T4.2 环境段保留源库写入，原生 Web 切换段需要已审迁移与切库回读。 |
| I2 · 单进程与按单控制 | 原有 Web 审批事务、启动权、IPC、去重、租约、一次领取和提交后回读继续使用。一个 Web 子进程按 Worker → Management → Inspector 顺序执行。租户任务的 `FirstOpenExecutionId` 为无默认值的受限参数，实际值来自已核验的本单执行。Management 在创建前比较准确执行编号，其他参数及完整模板的受审摘要保持固定。租户后端按实际任务的 JWT audience 拒绝错单，并独立验证租户实例；原许可证 audience 保留。原生 `0014` 迁移和 Stripe 回调去重通过定向回归。新候选中的 Launcher、独立 ECS 开通任务及 GitHub 开通派发为零。 [控制 JWT](../lib/deployments/execution/control-jwt.ts) · [工作负载参数](../lib/deployments/execution/first-open-frozen-template.ts) · [实际收件端鉴权回归](../tests/t42-first-open-shared-receiver.test.mjs) | `0014` 实际账本和角色复核、旧执行来源收口、按单目标及审批在 T4/T5 对应窗口确认。云端真单另批。 |
| I3 · 单 RDS、两业务库与权限 | 平台栈单独持有候选 `techlong-sandbox-control-pg16`，PostgreSQL `16.14`，Single-AZ `db.t4g.micro`，gp3 共 20 GiB，备份 1 天，实例及依赖保留，删除保护开启。控制库 `techlong_control` 和由已审订单稳定标识派生的 `tenant_<标识>_db` 用同一私有端点的 5432 TLS。共享 SQL 候选收回 `PUBLIC CONNECT`，隔离 Web、写入、回读、迁移、支付回调及租户管理／应用／核验登录。非空、同端点错库、错角色、归属或跨库授权漂移均在离线验证中拒绝。 [共享实例模板](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [逻辑库权限与撤回](../ops/aws-sandbox/first-open-shared-rds-databases.mjs) · [Web IAM](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) | 当前物理标识、KMS、角色成员关系、固定 Secret、实际同端点 TLS 与跨库拒绝，以及共享实例的恢复演练待证。旧历史读回无权占用实例名称。 |
| I4 · 共享入口与 Cell 绑定 | **Cell 栈** `techlong-sandbox-cell-sandbox-1` 样例仅新增 19 个输出、修改 3 个输出，资源与参数无差异。导入平台的 VPC、子网、ALB、443／8443、任务安全组和 RDS 输出。**租户栈**在 443 按域名拒绝 `/api/saas` 与子路径后转发买家业务，拒绝规则覆盖大小写等价路径。8443 强制 mTLS 核验证书和 Trust Store，仅把本租户管理路径送到同一租户目标组。Inspector 通过买家域名读取 `/health` 与 `/ready`，独立核对任务实际配置、共享栈归属、规则顺序、目标组及 RDS。未审先行规则、错误证书、错单或目标组绑定在断网用例中被拒。应用层固定官方 AWS 目的地，Web 保留 Stripe，子进程拒绝 GitHub、Stripe 等非开通目的地。NAT、专用 EIP、付费接口端点、内网 ALB 和 VPC 对等连接新增数均为零。 [运行时入口回归](../outputs/t42-shared-alb-rds-local/runtime.tap) · [目标组与监听规则断言](../tests/t42-first-open-rds-inspector.test.mjs) | Web 控制台和租户买家域名分别确认，租户 A Alias 需已有准确绑定或另批明确改绑，开通角色只有该区 DNS 读取。需核对真实证书域名／有效期、Trust Store／监听优先级、SG 与已有获批验证位置。宿主共享公网出站的 GitHub 网络层拒绝留 T4.4 从实际位置验证。 |
| I5 · 费用、试装与撤回 | 一平台一标准租户、两 ECS 副本、730 小时、总平均 1 LCU，基础 **USD 98.82/月**。构成为 Fargate USD 39.63、RDS USD 16.08、ALB 固定 USD 18.07、LCU USD 6.42、mTLS 关联 USD 4.02、ALB 与两任务公网 IPv4 合计 USD 14.60。样例两计费小时全运行的边缘与任务约 USD 0.22668、RDS 计算 USD 0.036。固定月费、短时用量与撤收后的实际保留费分别核算。 [费用复算](../outputs/t42-shared-alb-rds-local/cost.verified.json) · [撤回回执](../outputs/t42-shared-alb-rds-local/stack-diffs.verified.json) | 预算目标仍为 USD 50/月，基础估算高 USD 48.82/月。应用 Secret、KMS、超额 CPU／备份、DNS、ECR、CDN/S3、流量、Stripe、另审的出站过滤、税、额外副本及并行恢复另计。实际预算、日历时段和撤回余量须另批。 |

**安装和调用权限。** 试装操作者及平台 CloudFormation 派生会话须按两座准确栈核对实际角色和边界。平台更新涉及 ALB／监听器／目标组、任务与 RDS 的安全组、S3／DynamoDB Gateway、单个 RDS／参数与子网组、Web ECS 服务／定义、准确 DNS Alias 和 Web 任务角色。Cell 更新仅导入平台输出，须核对历史输出的所有现有依赖方。原平台含 `ControllerLease`、`HostingExpiresAt` 等既有参数，Cell 参数同样要独立核对值与适用期限。未来变更集仅对仍有效的字段使用 `UsePreviousValue`，窗口相关字段须重新绑定准确获准值。

Web 与租户 ECS 执行角色各自取固定 ECR 仓库与版本化 Secret。共享 Web 任务角色须限定为准确租户栈的 `CreateStack`，仅向 CloudFormation 传递原指定租户执行角色，DynamoDB 只读写本单归属键，S3 只读固定基线版本，Secret 与 Inspector 读操作绑定审批对象。RDS 只描述该共享实例。租户 CloudFormation 角色须核对准确监听器上的租户规则、租户目标组／任务／服务的必要动作和角色传递条件。现行本地候选未假定历史 IAM 边界已覆盖新物理资源。Web、租户及开通角色不取得共享 RDS 的停机、删除或恢复权限。 [离线调用摘要](../outputs/t42-shared-alb-rds-local/stack-diffs.verified.json) · [运行角色策略](../ops/aws-sandbox/first-open-web-iam-candidate.mjs)

**撤回与持续计费。** 按已确认的变更集、准确模板摘要和实际依赖回读。先冻结新批准并核实在途执行、子进程及结果不明项。撤单租户时只撤获审租户的路由／目标组／服务／任务定义，排空会话后撤对应逻辑库登录，保留数据及另一业务库。单独停止 Web 时只撤本批 Web Service、平台 Host 规则与 Alias，待任务归零再审角色处置。共享 ALB／监听器、RDS、Cell 引用和所需网络、KMS、备份保留。整套撤除共享资源应另列全部使用者、费用和独立回读。提交结果未知时停在最后确认点。两小时示例不占用实际窗口，真实撤回时间及未撤资源的持续费用按准确批准登记。 [本地撤回模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [租户撤回测试](../tests/t42-first-open-shared-install-candidate.test.mjs)

<a id="t42-shared-trial-local-receipt"></a>

**2026-11-27 离线实施回执。** 已完成上述 I1–I5 本地候选。定向断网回归 121 项通过、0 失败，1 项需真实 PostgreSQL 的历史用例按范围跳过。真实本机 Web／子进程 IPC 合成回归另 1 项通过，核对并发去重、顺序、故障与退出。独立运行实际 SpeedFeast 鉴权模块，使用合成密钥、请求和 ALB mTLS 头验证错租户与错执行，证书与目标组拒绝由断网传输模拟。两份开通 bundle 离线构建通过。当前未构建和发布完整镜像。 [断网 TAP](../outputs/t42-shared-alb-rds-local/targeted-offline.tap) · [IPC 回执](../outputs/t42-shared-alb-rds-local/web-child-ipc.tap) · [bundle 摘要](../outputs/t42-shared-alb-rds-local/first-open-bundle-digests.json)

**实际范围。** 修改限本地模板和 JS／TS，模型使用封存原件与合成输入。AWS 账户请求、真实数据库连接尝试及成功、真实数据库读写／启停／建库、IAM、云资源启停、镜像发布、安装、隔离验收任务和真实订单领取均为 0。T1–T3、T4.1 完成标记和旧试装回执保留。

**离线实施时的剩余项。** 现场 VPC／网关路由、证书与 DNS、角色有效权限、RDS TLS／ACL／恢复、固定发布回执、预算和撤回时段待核对。本轮审定见下方同一清单。

<a id="t42-shared-trial-approval"></a>

**2026-11-27 试装审定回填（温尼伯）。当前结论为暂不能批准安装。** 现场建议以历史平台 VPC `vpc-011dab69fff93972b` 和已知 `ca-central-1a`／`1b` 公网子网为唯一首查对象，保留旧 Cell VPC 和买家入口。试装范围只含平台共享环境段及 Cell 引用段，业务继续写源库。平台原生 Web 段需 T4.3 的切库和 `0014` 证据，本次试装启动的 Web、租户及隔离 ECS 任务均为 0。 [分段候选](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [现行通过条件](saas-first-open-shared-alb-rds-change.md#5-按既有阶段实施和验收)

| 原检查点 | 已有证据及建议 | 影响安装决定的缺项 |
|---|---|---|
| I1 · 两栈与恢复范围 | 已封存平台、Cell Original。平台增加共享 ALB、网关和 RDS 环境依赖，Cell 仅接入输出。此次维持旧入口和旧资源的实际状态，不恢复停用的 Web／CDN／旧 ALB。 | 两栈当前状态、角色、Original、活跃参数和资源归属待回读。确认修改的 Cell `VpcId`、`SubnetIds`、`TaskSecurityGroupId` 输出的消费者及兼容性。封存原件没有这些输出的 `Export`。本地已找到旧 `first-open-entry/runner-readiness`、`aws-initialized-workload-v5` 与 `temporary-idle/environment-cfn` 直接读取者，待确认现场是否仍启用并明确兼容方案。本地构建和 bundle 证据不替代本次正式平台、租户镜像固定 ECR 摘要及源码／OS 扫描发布回执。 [封存 Original 回执](../outputs/t42-i4-network-completion/originals/original-resume-read-result.json) · [差异与证据](../outputs/t42-shared-alb-rds-local/stack-diffs.verified.json) |
| I2 · 执行身份 | 本批只读建议用 `techlong-sandbox-user` 对应的 IAM 用户 `techlong-sandbox-dev`。历史平台无 `RoleARN`，Cell 绑定 `TechlongSandboxFirstAcceptanceCellExecutionRole`。Cell 环境段仅改输出，历史对等连接、双栈路由和内部 ALB 权限补件无需重放。 | 当前平台身份派生、Cell 角色、已知内联策略和边界待回读。可读证据只能对照 CloudFormation 调用和实际资源动作。组织级限制、CloudFormation 派生会话和新资源实际处理权限仍待准确安装窗口核验。新 Web／租户执行角色的 Secret 与 ECR 权限、Web 子进程的按单权限保持后续分角色核对。 [历史身份／边界回执](../outputs/t42-i4-network-install-read-c/read-result.json) · [角色候选](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) |
| I3 · RDS 与库归属 | 仅一个 `techlong-sandbox-control-pg16`，私有 IPv4、5432 TLS、PostgreSQL `16.14`、Single-AZ `db.t4g.micro`、gp3 20 GiB、备份 1 天和删除保护。实例声明 `techlong_control`。租户逻辑库和各用途账号由另批数据库授权核对。 | 核对实例标识是否空闲或存在及归属、规格可订购性。待确认准确可用 KMS key ARN、批准的租户稳定标识与目标库名、固定 Secret 和数据库授权人。历史租户库标识及旧加密密钥不足以绑定。只读元数据不能验证跨库权限、同端点 TLS 或从实例备份单库恢复。 [RDS 模板](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [数据库授权和撤回](../ops/aws-sandbox/first-open-shared-rds-databases.mjs) |
| I4 · 双 AZ、入口与验证位置 | 建议复核 `subnet-023b1a81311709ed3`、`subnet-059d0bb14c42ff523` 和历史 IGW `igw-0bd95cc8d2c24d5d5`。候选复用或新建两个 Gateway 端点。共享 ALB `443`／`8443`，已知控制台域名 `console.sandbox.techlong.cloud`。旧 `first-acceptance.sandbox.techlong.cloud` 只核对保留状态。 | 上次三个平台子网均有 IGW 默认路由。现网须找到另外两个跨 AZ、无 IPv4／IPv6 默认路由且不与公网共用路由表的可用私有 RDS 子网。否则需先另审补网候选。现有 Web 停用，暂无已证实的运行位置同时满足批准、网络和 RDS `5432` 来源 SG。新环境段只允许新 Web／租户任务 SG 入 RDS，不能以同 VPC 推定可连。确认证书、Trust Store、Hosted Zone、现有 Alias 及配置回读位置。后续从适用且获批的位置实际验 RDS CA／主机名、库和角色，分别记录到共享 ALB 的 443 TLS 和 8443 mTLS；仅监听或 404 不计为业务就绪。买家 `/health`、`/ready` 和正式开通一起在 T5 验，宿主 GitHub 出口在 T4.4 验。 [历史路由和域名回执](../outputs/t42-i4-network-install-read-c/read-result.json) · [权威区委派](../ops/aws-sandbox/reviews/f3c1-sandbox-dns.delegation-verified.json) · [环境模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) |
| I5 · 费用与撤回 | 完整运行基础 **USD 98.82/月**，高于既有 USD 50 目标 **USD 48.82/月**。环境段两计费小时按封存费率为 USD 0.11650，平均 1 LCU 时 USD 0.13410，均未纳入存储、Secret、KMS、税和清单列出的用量另计项。停在环境保留状态，ALB、mTLS、两个公网 IPv4 和 RDS 基础约 **USD 45.46/月**，平均 1 LCU 时约 **USD 51.89/月**。保留七天举例为 USD 10.46 或 USD 11.94，依用量另计。 | 待审基础月预算、试装费用上限、保留资源和最迟处置日期。候选已验证的环境撤回只停在 `REVIEW_PARKED_SHARED_ENVIRONMENT`，保留 ALB、RDS 和 Cell 引用。若要求试装后恢复停费，须先准备并获批共享层撤回及部分成功的精确路径。 [封存费率复算](../outputs/t42-shared-alb-rds-local/cost.verified.json) · [撤回渲染器](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L397) |

**试装时序与撤回待审。** 建议温尼伯新时段，T0 是第一次获批的计费变更调用。T+90 分钟停前进并开始已获批的撤回或保留回读，T+120 分钟停止发起新动作。仅在有可落地的安置和撤回动作、能给状态回读留足余量时开窗。先冻结新增审批并核清在途／结果不明项，再按已确认的两栈变更集核对 Cell 导入及平台依赖。采用保留方式时回读 ALB、RDS、Cell 引用、网络、加密和备份的实际状态及继续收费项。若要求恢复停费，先解除本批 Cell 引用并回读，再按获批方案处理本批共享资源、RDS 保留与删除保护。任一栈部分成功或回包不明时停在最后确认点，仅按获批范围独立回读，不重提变更。未设实际日期、保留期限或预算上限，旧时段及批准仅作历史。 [撤回实现和已覆盖状态](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L397)

<a id="t42-shared-metadata-scope"></a>

**待批的一次定向 AWS 只读范围。** 账号 `402010193138`、区域 `ca-central-1`，只用本次刷新且覆盖整批窗口的 `techlong-sandbox-user` 登录。核对 `arn:aws:iam::402010193138:user/techlong-sandbox-dev` 和 `AIDAV3GNMXTZEO7SHLC2X` 后开始读。申请单一 **12 分钟、最多 44 次服务请求** 窗口，自通过凭据预检后的第一条 STS 请求计时。区域服务只用 `ca-central-1` 官方端点，IAM／Route 53 用其官方全局端点。每动作一个首请求，独立请求并发最多 4，单次不超过 22 秒，关闭自动分页和重试。除明列的返回值依赖外，无自动扩围。遇到分页、缺权限或对象不符记实际缺项，停止依赖分支，其余独立分支继续。身份不符、凭据不足以覆盖整批或窗口到期则全停。 [固定来源及旧窗口历史](../outputs/t42-i4-network-install-read-c/read-scope.verified.json)

| 分组 | 准确对象、动作上限与用途 |
|---|---|
| 身份 · 1 | 区域 STS `GetCallerIdentity` ×1，三字段吻合后才发下一批。 |
| 两栈 · 8 | 每栈 `DescribeStacks`、`GetTemplate(TemplateStage=Original)`、`ListStackResources`、`ListChangeSets` 各 ×1。只读 `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7` 及 `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1`。栈 ID 与终态吻合后才接收模板和物理映射，核对散列、资源、依赖、角色及参数有效性，检查未处置变更集，不执行变更集。 |
| 操作者 IAM · 8 | 对 `techlong-sandbox-dev` 各 ×1 `GetUser`、`ListGroupsForUser`、`ListAttachedUserPolicies`、`ListUserPolicies`。用户 ID 和唯一现有群组 `Administrators` 的 ARN／ID `AGPAV3GNMXTZLTAIGGXLD` 核对吻合后，对该群组各 ×1 `ListAttachedGroupPolicies`、`ListGroupPolicies`。只在仍见已知关联时对 `arn:aws:iam::aws:policy/AdministratorAccess` 依次 `GetPolicy`、`GetPolicyVersion` 各 ×1，正文仅取前者返回并核对的默认版本。出现新边界、策略或群组即记录差异。 |
| Cell IAM · 6 | Cell `RoleARN` 回读仍为 `arn:aws:iam::402010193138:role/TechlongSandboxFirstAcceptanceCellExecutionRole` 后各 ×1 `GetRole`、`ListAttachedRolePolicies`、`ListRolePolicies`，核对角色 ID `AROAV3GNMXTZESNMKM56K`。仅对列表仍显示的 `FirstAcceptanceCellResourcesV1` 执行 `GetRolePolicy` ×1，仅对仍绑定的 `arn:aws:iam::402010193138:policy/TechlongSandboxFirstAcceptanceCellExecutionBoundary` 执行 `GetPolicy`、其准确默认 `GetPolicyVersion` 各 ×1。角色或策略改变时不转查未知目标。 |
| 网络 · 9 | 对 `vpc-011dab69fff93972b` 仅 `DescribeVpcs(VpcIds)` ×1，以及 `DescribeVpcAttribute` 的 `enableDnsSupport` 与 `enableDnsHostnames` 各 ×1。归属吻合后，按该 VPC 过滤 `DescribeSubnets`、`DescribeRouteTables`、`DescribeNetworkAcls` 各 ×1。`DescribeInternetGateways(InternetGatewayIds=[igw-0bd95cc8d2c24d5d5])` ×1 核对附件和公网默认路由。`DescribeVpcEndpoints` ×1 仅同一 VPC、`Gateway`、精确 `com.amazonaws.ca-central-1.s3` 和 `com.amazonaws.ca-central-1.dynamodb`，核对路由表关联和策略。若任一 Gateway 需新加路由，在该 VPC 内仅对已回读并确认使用待改路由表的准确子网 ID 集合执行一次 `DescribeNetworkInterfaces`，只投影资源类别和归属。历史主路由表 `rtb-006fb14f444eec219` 也服务 `ca-central-1d` 的 `subnet-0e61cdbb4f0a612a3`。新增 Gateway 路由会影响同表其他用者，缺少消费者兼容证据或合格私有子网即冻结网络安装绑定。 |
| 入口和 DNS · 6 | ELBv2 `DescribeLoadBalancers(Names=[techlong-sandbox-shared-v1])` ×1 检查名称占用，查到同名也不认领。ELBv2 `DescribeTrustStores` ×1 仅 `arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore/techlong-sandbox-control-v1/aa1771fd0469cc44` 检查信任状态。ACM `DescribeCertificate` ×1 仅 `arn:aws:acm:ca-central-1:402010193138:certificate/6d1f2880-9f83-449c-930a-6b17516ef49d` 验签发、SAN 和有效期。Route 53 `GetHostedZone` ×1 仅 `Z01473621BTTHKXBGOOEJ`，确认公有 `sandbox.techlong.cloud.` 后，对 `console.sandbox.techlong.cloud.`、`first-acceptance.sandbox.techlong.cloud.` 各 `ListResourceRecordSets` ×1，以各自准确 `StartRecordName`、`StartRecordType=A`、`MaxItems=1` 检查已知 Alias 保留或占用，不接收相邻名称和额外分页。 |
| RDS · 2 | `DescribeDBInstances(DBInstanceIdentifier=techlong-sandbox-control-pg16)` ×1 仅判准名称与元数据，`DBInstanceNotFound` 只表示该次未找到。`DescribeOrderableDBInstanceOptions(Engine=postgres,EngineVersion=16.14,DBInstanceClass=db.t4g.micro,Vpc=true)` ×1 核对本区域规格。尚无准确获准 KMS key ARN，留为安装缺项。 |
| 已有观测来源 · 4 | ECS `DescribeServices` ×1 仅 `techlong-sandbox-platform` 集群中 `techlong-sandbox-platform-web` 服务。仅若同账号／区域旧服务仍活跃且位于获选 VPC，依次 `ListTasks` ×1（准确集群和服务，`DesiredStatus=RUNNING`，`MaxResults=2`）、`DescribeTasks` ×1（仅该页不超过两个准确 Task ARN）、EC2 `DescribeNetworkInterfaces` ×1（仅这些任务返回且归属吻合的不超过两个 ENI ID）。仅判定已知来源的运行位置和 SG；服务不存在、无合格任务或不满足 RDS 来源条件，就记录缺项。 |

**范围对照与下一步。** 本轮实际目标是本地原清单，已完成证据交叉核对、费用复算及上述一次性待批范围。AWS 读取和写入、数据库连接尝试和成功、数据库读写或启停、IAM、资源创建、发布、安装、真实开通均为 0。只读结果只记所列对象的去敏元数据、状态和摘要，不取 Secret 值、任务环境变量或数据库内容。缺项集中为现场子网及归属、两栈与执行权限、固定发布回执、RDS 加密／库归属及获批验证来源、试装上限和撤回条件。唯一下一步是等用户审定并批准整批定向只读核对，再按清单执行。若已有其他验证来源，需在该批批准前给出准确 ARN 与允许的读取动作，避免另开一轮。预算、保留期限及撤回选择可同时确认；云端变更、真实连接、迁移和 T5 订单另审。T4.2 保持**进行中**。

<a id="t42-shared-read-precheck-receipt"></a>

**2026-11-27 整批只读核对预检回执（温尼伯）。** 用户已批准按上表执行 12 分钟、最多 44 次请求。预期目标为 Sandbox `402010193138`／`ca-central-1`。实际只检查固定 `techlong-sandbox-user` 本机登录缓存 1 次。 **09:31:51.760** 预检发现会话于 **09:41:50.000** 到期，剩 **9 分 58 秒**，触发 `INSUFFICIENT_COVERAGE`。窗口起止均为空，未发 STS；现场两栈、网络、IAM、入口、RDS 和观测来源均无新增读证。原已确认项及缺项仍适用。 [获批只读范围](#t42-shared-metadata-scope) · [原始预检回执](../outputs/t42-shared-trial-read/read-result.json)

**范围与唯一继续点。** AWS 请求、真实数据库连接尝试和成功、IAM 变更、发布、安装及真实订单领取均为 0。T4.2 **进行中**，安装结论仍为**暂不能批准安装**。待用户刷新同一登录且覆盖原 12 分钟窗口后，执行已批 44 次上限内的同一批并回填原试装清单。本次预检回执保留，现有批准范围和截止规则维持原样。

<a id="t42-shared-read-batch-result"></a>

**2026-11-27 整批只读核对回执（温尼伯）。** 刷新后复用原范围。固定登录在 **09:35:31.257** 通过预检，区域 STS 核对账号 `402010193138`、IAM 用户 ARN 与稳定 ID 全部一致。**09:35:31.259** 开窗，批准截止 **09:47:31.259**，实际 **09:35:49.901** 收尾。执行 **41／44** 次，41 次有 AWS 响应。39 项形成有效记录，其中两项为准确名称的未找到响应。两次 Original 取得响应但未通过本地保真校验。旧 Web ECS 服务回读为 `MISSING`，按条件跳过后续 3 次任务及 ENI 读取。所有请求均在原窗口和对象范围内。 [封存结果](../outputs/t42-shared-trial-read-resume/read-result.json) · [开窗记录](../outputs/t42-shared-trial-read-resume/read-intent.json) · [逐次记录](../outputs/t42-shared-trial-read-resume/read-events.ndjson)

| 原检查点 | 本批现场结果 | 对安装决定的影响 |
|---|---|---|
| I1 · 两栈与恢复范围 | 平台和 Cell 的准确栈 ID 均为 `UPDATE_COMPLETE`。资源映射分别为 7 项和 12 项，未见变更集。平台参数 `ControllerLease`、`HostingExpiresAt` 有值，Cell 四项参数有值，本批投影仅证实存在。两份 `GetTemplate(Original)` 的当前原始字节及 SHA-256 均未核验。 | 两栈状态及物理资源有当前证据。参数值及有效期、当前 Original 保真、Cell 输出消费者兼容性和固定 ECR 发布回执仍是安装前提。 |
| I2 · 执行身份 | 平台栈无 `RoleARN`。固定操作者隶属已核对的 `Administrators`，组附 `AdministratorAccess` v1，用户直属 `AWSBillingReadOnlyAccess`，用户及群组无内联策略。Cell 使用 `TechlongSandboxFirstAcceptanceCellExecutionRole`，准确角色 ID、CloudFormation trust、内联 `FirstAcceptanceCellResourcesV1` 和权限边界 v1 已回读，无附属托管策略。 | 确认两栈的角色现状。账户组织限制、实际 CloudFormation 派生权限及新资源动作仍须按准确候选核验。当前 Cell 仅改输出，未据历史策略授予新增权限。 |
| I3 · RDS 与库归属 | 精确标识 `techlong-sandbox-control-pg16` 返回 `DBInstanceNotFound`。`ca-central-1` 的 PostgreSQL `16.14`、`db.t4g.micro`、VPC、加密 gp3 20 GiB 规格可订购，返回 a、b、d 三个可用区。 | 规格和名称已读证。KMS key、获准租户库与归属、登录和版本化 Secret 仍待绑定。实际 5432 TLS、跨库拒绝及恢复尚未验证。 |
| I4 · 双 AZ、入口与验证位置 | `vpc-011dab69fff93972b` 可用，DNS 两项均启用。a、b、d 共三个公网子网均用主路由表 `rtb-006fb14f444eec219` 与 IGW `igw-0bd95cc8d2c24d5d5`，合格私有 RDS 子网 **0 个**。两个准确 S3／DynamoDB Gateway 均未见，三个子网各有一个在用的服务管理型 ENI，a、b 为 API Gateway 管理用途。候选 ALB 名返回 `LoadBalancerNotFound`。通配 ACM 证书 `ISSUED`，Trust Store `ACTIVE`，公有 Hosted Zone 匹配。控制台 A 记录未见，旧买家 A Alias 仍指向原 Cell ALB DNS，目标可达性未验。旧平台 Web 服务 `MISSING`。 | 现有子网无法满足 RDS 候选。主路由表上的网关改动会涉及现有使用者，兼容性未证，原共享主表方案不能直接安装。目前也没有在本次范围内证实的 5432 验证来源。443／8443 的实际连通、mTLS 及买家就绪另按相应阶段验证。 |
| I5 · 费用与撤回 | 本批无新增计费资源。原基础 **USD 98.82/月** 和两小时／保留估算沿用本地口径。 | 预算上限、温尼伯试装及撤回时段、保留期限与部分成功的退出路径仍待审定。 |

**Original 保真缺项。** 本批使用 AWS CLI 读取两份 Original。本地读取器要求 `TemplateBody` 为原始字符串，并要求返回 `StagesAvailable`，两次均记录 `ORIGINAL_BYTES_UNCONFIRMED`。实际失败字段和正文未留存，无法从本批结果补算 SHA 或判明模板是否变化。两次请求均已计入本批，未重读。已离线复验原 SDK Query XML 路径的 2 份样例和 9 项拒绝；未来若需新鲜原件，按准确范围另批后用该路径。[本批两次投影结果](../outputs/t42-shared-trial-read-resume/read-result.json) · [既有保真测试](../outputs/t42-i4-network-completion/originals/original-transport.verified.json)

**范围对照与唯一继续点。** AWS 读取所用的 41 个请求均属本批。AWS 写入、IAM 变更、真实数据库连接尝试和成功、发布、安装及真实订单领取均为 0。T4.2 保持**进行中**，结论为**暂不能批准安装**。唯一继续点是离线补齐同 VPC 专用子网及路由候选，明确两 AZ 私有 RDS 子网，并把应用的 Gateway 路由隔离于现有在用主路由表。优先评估同 VPC 新增专用应用公网子网，避免重新关联现有在用子网。保真原件、RDS 密钥与租户库归属、验证来源、固定发布回执、试装预算及撤回仍按准确范围处理，云端变更和真实连接另批。

<a id="t42-shared-dedicated-network-result"></a>

**2026-11-27 专用子网与路由离线回执（温尼伯）。** 本轮只修改 T4.2 平台和 Cell 试装模板及定向回归。预期目标为同一 `vpc-011dab69fff93972b`。实际渲染用 41 次只读核对已封存的 VPC、IGW、主表、既有子网和两种 Gateway 空页，搭配本地候选 CIDR 及其他合成安装输入。CIDR 对照回读中的既有范围无冲突，现场尚未分配。 [封存网络读证](../outputs/t42-shared-trial-read-resume/read-result.json) · [本轮渲染差异与摘要](../outputs/t42-shared-dedicated-network-local/network-diffs.verified.json)

| 原检查点 | 本轮完成与证据 |
|---|---|
| I1 · 两栈差异 | 平台环境段相对封存 Original 新增 **31 项资源和 19 项输出**，既有资源无修改、删除。与上一轮本地样例相比增加 11 项子网／路由资源，S3 Gateway 由样例复用改为新建，DynamoDB Gateway 同样新建。Cell 只新增 19 项输出、修改 3 项旧输出，资源无变化。旧资源和本轮只读回执保留。 |
| I3 · RDS 私网 | `ca-central-1a` 候选 `172.31.64.128/27`，`ca-central-1b` 候选 `172.31.64.160/27`。均关闭自动公网 IPv4，显式关联同一专用 RDS 路由表，无 IPv4／IPv6 公网默认路由或 Gateway 关联。RDS 子网组只引用这两项新资源，并在两项关联建成后创建。为保留的实例和子网组一并保留私有子网、路由表及关联。 |
| I4 · 应用公网和网关 | `ca-central-1a` 候选 `172.31.64.0/26`，`ca-central-1b` 候选 `172.31.64.64/26`。两者显式关联同一专用应用路由表，`0.0.0.0/0` 复用同 VPC 的 `igw-0bd95cc8d2c24d5d5`。S3／DynamoDB Gateway 仅引用这张新表。共享 ALB 等待新路由及子网关联，原生 Web 使用同一对新子网，Cell 从平台导出为租户提供这对子网。Web 安装段须回读新资源的实际子网 ID，并拒绝旧子网 ID；按单绑定仍使用实际 ID。现有主路由表 `rtb-006fb14f444eec219` 和三个在用子网不出现在任何新增资源的变更引用中。 |

**离线验证与范围对照。** 定向断网回归 **42 项通过，0 失败、0 跳过**，包括旧栈资源逐项原样对比、错 AZ 或重叠 CIDR 拒绝、Gateway 挂错表拒绝、旧子网绑定拒绝、ALB／RDS 模板依赖及撤单后保留共享资源。AWS 请求、真实数据库连接尝试和成功、IAM 改动、镜像发布、安装和真实订单领取均为 0。 [网络片段](../ops/aws-sandbox/first-open-shared-dedicated-network.mjs) · [平台和 Cell 渲染器](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [断网测试回执](../outputs/t42-shared-dedicated-network-local/targeted-offline.tap)

**剩余项与唯一继续点。** 专用网络候选已离线验证，T4.2 保持**进行中**。唯一继续点是在原试装清单审定专用网络差异及最小权限，合并剩余安装前提。仍待分别核验两个栈的 Original 保真、实际网络前置与权限、固定发布回执、RDS KMS 与租户库归属、已获准的实际验证来源，以及试装预算和撤回条件。旧买家入口可达性、实际 443／8443 和 5432 连通另按获准范围实测。当前停在云端操作前。

<a id="t42-shared-dedicated-install-review"></a>

**2026-11-27 专用网络差异与权限审定（温尼伯）。结论仍为暂不能批准安装。** 本轮以原试装清单为唯一入口。预期目标仍为 Sandbox `402010193138`／`ca-central-1`。实际只复算封存原件、新模板和既有只读结果。平台环境段与 Cell 输出段的离线 SHA-256 分别为 `887418f8aa32dbd105206a99c36a023f287219436d311d360f0451063bcdee8f`、`ea284cb59b15fc2aa79161ce1890eaeaabc2dfce10aa51de86d56294ebc5d0ba`，用于对照本地样例。实际绑定和新鲜原件核验后须重新渲染。 [逐栈差异和参数／输出映射](../outputs/t42-shared-dedicated-network-local/network-diffs.verified.json) · [整批现场证据](#t42-shared-read-batch-result)

| 原检查点 | 审定后的范围 | 仍影响安装决定的前提 |
|---|---|---|
| I1 · 两栈及承载 | 先平台环境段，再用实际回读执行 Cell 输出绑定。平台新增 31 资源／19 输出，Cell 新增 19 输出、修改 `VpcId`／`SubnetIds`／`TaskSecurityGroupId`，两边原有资源和参数定义保留。平台环境没有 ECS Service 或 IAM 资源变更。此段沿用停用的 Web 与租户任务现状，源库继续承载业务写入。 | 保真核对两栈 Original、活动参数和终态，确认三个旧输出的现有消费者。旧租约和 Cell 历史到期输出不得用作新窗口。固定源码、OS 扫描及平台／租户两个 ECR 摘要发布回执仍缺。原生 Web 段仍由 T4.3 切库和 `0014` 实际账本门控。 |
| I2 · 权限 | 平台栈目前无 `RoleARN`，按既有调用者派生会话评估，保留 Cell 的 `TechlongSandboxFirstAcceptanceCellExecutionRole`。Cell 只更新输出和读取依赖，新增 EC2、ELB、RDS 写权限为零。平台环境权限限下表所列组件和本次新资源。 | 操作者管理员策略与 Cell 的角色、边界已读证。实际 CloudFormation 会话、SCP、服务关联角色、处理器动作和 IAM 资源条件仍要核对，尤其 `CreateVpcEndpoint`。仓库旧禁用样例明确拒绝该动作，实际派生会话是否命中拒绝尚未证实。 |
| I3 · 共享 RDS | 一台私有 PostgreSQL 16.14、`db.t4g.micro`、加密 gp3 20 GiB；仅 `techlong-sandbox-control-pg16`。控制库 `techlong_control` 和获审租户目标库分别核对归属、权限和恢复。 | KMS key 的准确 ARN 和授权人、租户稳定标识及目标库、登录／固定 Secret 仍待绑定。本环境段没有 Web 或租户任务，RDS 目前只接受其新安全组。找到同 VPC 的既有运行来源后，仍须确认其物理身份、ENI、路径及适用的 5432 授权，必要的窄范围临时规则及撤回另审。缺来源时 RDS TLS、跨库拒绝和恢复保持待验，无隔离 ECS 任务。 |
| I4 · 专用网络与共享入口 | 复用 `vpc-011dab69fff93972b`、`igw-0bd95cc8d2c24d5d5`。在 1a／1b 新增两应用公网与两 RDS 私有子网、两专用表、四关联、一条应用公网默认路由。两个 Gateway 只挂应用专用表。四段本地 CIDR 位于 `172.31.64.0/24`。原主表、三个在用子网／接口与买家 Alias 不纳入变更。 | 试装前回读 CIDR 竞争、各 Gateway 名称、主表和 IGW 的当前状态。若已有同名 Gateway 或路由漂移，停网络绑定，保留现网。试装后分别验配置与 443／8443、5432 连通，买家业务就绪归 T5。 |
| I5 · 窗口、费用与撤回 | 沿用封存基础 USD 98.82/月。两小时环境试装按平均 1 LCU 的已计项目约 USD 0.13410，存储、Secret、KMS 等另计。已验证路径可保留环境，主要留置项 ALB／RDS 基础约 USD 45.46/月，LCU 另计。 | 需确认温尼伯试装时间、支出上限、留置截止和是留置还是恢复停费。若要求停费，先解除并回读 Cell 对本批平台输出的导入，再仅处理准确阶段已新增且无使用者的 ALB、端点、应用网络和数据库依赖，RDS 及保留的私网与安全组另审。RDS 删除保护和 Retain 使移除模板无法等同停费。现有旧停费入口固定旧资源集合，不能套用。部分成功或回包不明时冻结前进，以独立回读决定退出动作。T+90／T+120 仅为候选。 |

**平台试装最小权限对照。** 本地渲染复算 31 个新增资源、15 种资源类型。11 种有 10 月 13 日封存的区域处理器权限声明；其通用动作经过模板属性筛选，以下为待核实动作范围。实际 ARN／IAM 条件受服务支持和新资源分配限制。创建前使用准确 VPC、区域、服务名、固定模板和变更集边界；生成物理 ID 后以实际回读绑定撤回对象。只有处理器确实传标签且条件受支持时才依赖标签。不得用旧角色的通用权限声明替代限制。 [封存处理器声明与口径](aws-auto-deployment-single-tenant-m1-runtime.md#本轮真实只读事实) · [既有角色及策略回读](../outputs/t42-shared-trial-read-resume/read-result.json)

| 谁／资源 | 最小候选动作及限制 |
|---|---|
| 操作者／CloudFormation | 精确平台、Cell 两栈的 `CreateChangeSet`、`DescribeChangeSet`、`ExecuteChangeSet` 及终态／事件／资源／Original 回读。先检查变更集动作、替换、参数、完整栈 ARN 和模板摘要，再匹配准确变更集 ARN。模板允许类型按各自完整候选提取。若仅清理未执行的本批变更集，作用域限其准确 ARN。保留平台无服务角色和 Cell 既有角色，环境段无需新 `iam:PassRole`、创建或改写 IAM。 |
| 平台处理器／EC2 子网与路由 | `CreateSubnet`、必要的 `ModifySubnetAttribute`、`CreateRouteTable`、`AssociateRouteTable`、`CreateRoute` 和实际需要的区域 Describe／标签动作。作用域为本 VPC 的本批新资源，唯一新默认路由只对专用应用表指向既有 IGW。若处理器要求 `ReplaceRouteTableAssociation`，只在能锁到本批新关联且确需时纳入。获批的取消关联、删路由、表和子网也只针对本批可撤对象。原主表、在用子网、IGW 不接受写入。 |
| 平台处理器／Gateway 和 SG | S3、DynamoDB 两个 `CreateVpcEndpoint`、`DescribeVpcEndpoints`，获准回退时才处理本批新 ID。仅 `Gateway`、准确服务名和专用应用路由表。IAM 服务名／VPC／路由表条件的实际支持待核，模板及变更集约束照常执行。只创建、读取及配置四个新 SG 和准确 3000／5432 等模板规则，匹配所需 authorize／revoke 和标签动作。 |
| 平台处理器／共享 ALB | 精确 `techlong-sandbox-shared-v1` 的创建、三项模板属性设置、业务／mTLS 监听器、目标组及 Host 规则，外加必要 Describe／标签及获准回退删除动作。只关联已知 ACM 证书和 Trust Store，DNS 写入、证书／信任库改写、任务启动留各自阶段。服务关联角色已在历史读证中出现，先确认仍存在，无新增 IAM 安装。 |
| 平台处理器／RDS 与加密 | 仅 `arn:aws:rds:ca-central-1:402010193138:db:techlong-sandbox-control-pg16`、其两专用组和 `rds.force_ssl=1`。考虑 `CreateDBInstance`、`CreateDBSubnetGroup`、`CreateDBParameterGroup`、`ModifyDBParameterGroup`、实际 Describe／标签。确认准确 KMS key 后才核验 `kms:DescribeKey` 和 RDS 服务创建 grant 的条件，以及托管管理员 Secret 创建所需限制。此段不含 Secret 值读取、实例停机删除、快照恢复或数据库登录。 |

<a id="t42-shared-dedicated-read-scope"></a>

**待批的单批定向只读。** 申请新窗口 **8 分钟、最多 17 次请求**。固定 `techlong-sandbox-user`、账号 `402010193138`、区域 `ca-central-1`、用户 `arn:aws:iam::402010193138:user/techlong-sandbox-dev` 和稳定 ID `AIDAV3GNMXTZEO7SHLC2X`。固定登录须覆盖整窗，自首条 STS 请求计时，身份通过后按分组执行。区域服务用对应官方端点，IAM 用官方全局端点。禁用自动重试和分页，最多四项独立并发，每项最多 22 秒。到期或身份不符全停。分页不续，角色、栈状态、原件或网络事实不吻合则停止相应绑定，独立分支继续。此前 41 次回执及两份 Original 未证结果保留。 [历史保真传输的离线证据](../outputs/t42-i4-network-completion/originals/original-transport.verified.json)

| 请求上限 | 准确对象、依赖和用途 |
|---|---|
| 身份 · 1 | 区域 `STS GetCallerIdentity` ×1，精确账号、用户 ARN 和稳定 ID 一致后才发续项。 |
| 两栈 · 6 | `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`、`arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1` 各 `DescribeStacks` ×1，核对角色、终态、更新时间及白名单参数。平台核验 `HostingExpiresAt`、`ControllerLease` 是否存在及必要的去敏摘要，Cell 仅四项网络／入口参数和旧到期输出。每栈确认身份与终态后各 `ListChangeSets` ×1、用现有 SDK Query XML 传输 `GetTemplate(TemplateStage=Original)` ×1。保存字节长度、SHA 和逻辑资源数，不保存正文。 |
| 网络 · 4 | 对 `vpc-011dab69fff93972b` 用 `DescribeSubnets` ×1 核对四段候选 CIDR，与同 VPC 的 `Gateway` 类型和准确 S3／DynamoDB 服务名过滤 `DescribeVpcEndpoints` ×1。仅指定 `rtb-006fb14f444eec219` 的 `DescribeRouteTables` ×1 核对主表归属，及 `igw-0bd95cc8d2c24d5d5` 的 `DescribeInternetGateways` ×1 核对附件。若不符合专用网络候选，停止该绑定。 |
| 处理器声明 · 4 | CloudFormation `DescribeType(Type=RESOURCE)` 各 ×1，仅针对 `AWS::EC2::VPCEndpoint`、`AWS::EC2::SecurityGroupEgress`、`AWS::ElasticLoadBalancingV2::TargetGroup`、`AWS::RDS::DBParameterGroup`。投影类型标识、版本、Schema 摘要与相关 handler 权限，用于补齐 4 个历史缺项。 |
| 服务关联角色 · 2 | IAM `GetRole` ×1 各对 `AWSServiceRoleForRDS`、`AWSServiceRoleForElasticLoadBalancing`，只核对账号、服务关联路径与存在性。不存在则记录安装缺项。 |

**范围对照与唯一继续点。** 实际只改三份跟踪文档，离线复算资源差异、核对 11 种历史处理器覆盖，并复验 Original 保真路径的 2 份模拟响应和 9 项拒绝。本轮 AWS 请求、IAM 变更、真实数据库连接尝试和成功、发布、安装及真实领单为 0。未知 KMS、验证来源和版本化 Secret 留在原表，当前清单不含这些未指名对象。唯一继续点是按本清单另批执行整批定向只读核对。若需补入已知的 KMS 或来源，请在同次审定时给出准确标识与允许的读取范围。试装、发布、数据库实连和实际撤回另批，T4.2 保持**进行中**。

<a id="t42-shared-dedicated-read-precheck"></a>

**2026-11-27 专用网络批次预检回执（温尼伯）。** 用户已批准本清单的 8 分钟、最多 17 次定向只读。**10:19:56.973** 固定 `techlong-sandbox-user` 本机凭据预检确认会话已于 **09:49:52.000** 到期，记录 `EXPIRED_AT_PRECHECK`。未开窗，未发 STS，AWS 请求及写入、真实数据库连接、IAM 变更和安装均为 0。已离线核对 17 项请求模型和保真入口。安装结论仍为暂不能批准。唯一继续点是同一登录刷新并可覆盖原窗口后，按已批准范围执行整批。 [预检证据](../outputs/t42-shared-dedicated-read/first-precheck.json) · [获批只读范围](#t42-shared-dedicated-read-scope)

<a id="t42-shared-dedicated-read-result"></a>

**2026-11-27 专用网络定向只读回执（温尼伯）。** 用户刷新固定登录后，预检覆盖原 8 分钟。STS 核对 Sandbox `402010193138`、`techlong-sandbox-dev` 的准确 ARN 与用户 ID 均匹配。**10:27:25.875** 开窗，批准截止 **10:35:25.875**，实际 **10:27:33.665** 收尾。**17／17 次**请求全部取得 AWS 响应并形成记录。CloudFormation 10、EC2 4、IAM 2、STS 1。无重试、翻页或额外对象。前次过期预检和前一批 41 次回执保留。 [批次结果](../outputs/t42-shared-dedicated-read/execution-result.json) · [开窗记录](../outputs/t42-shared-dedicated-read/execution-intent.json) · [逐次记录](../outputs/t42-shared-dedicated-read/execution-events.ndjson)

| 原检查点 | 本批已确认 | 对安装决定的影响 |
|---|---|---|
| I1 · 两栈、Original 和参数 | 两栈均为 `UPDATE_COMPLETE`，变更集列表为空。SDK Query XML 实读平台 Original **7,876 字节／7 资源**，SHA-256 `c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27`。Cell **6,835 字节／12 资源**，SHA-256 `42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355`。两份均精确匹配封存基线。平台 `ControllerLease` 存在，只记录存在性；`HostingExpiresAt` 为 `2026-10-23T20:58:42.592Z`。Cell 的 1a／1b、证书及 Trust Store 匹配，`CellExpiresAt` 为 `2026-10-15T16:44:56.246Z`。 | 当前 Original 已保真通过。两个过期值只用于描述旧状态，不作为本次试装期限或旧控制器恢复授权。仍需确认 Cell 三个旧输出的消费者、试装参数用法及源码、OS 扫描和固定镜像发布回执。 |
| I2 · 执行角色和处理器 | 平台继续无 `RoleARN`，Cell 仍绑定 `TechlongSandboxFirstAcceptanceCellExecutionRole`。`AWSServiceRoleForRDS` 与 `AWSServiceRoleForElasticLoadBalancing` 均存在，账号和准确服务路径一致。四个待补 CloudFormation 类型均完成读取，结合 11 种历史声明覆盖全部 15 种新增资源类型。 | 可按实际模板收窄候选动作。CloudFormation 派生会话、SCP、资源和条件限制及真实变更集权限仍待核实。Cell 只新增／修改输出，无新增网络或 RDS 写权限。 |
| I3 · 共享 RDS | RDS 服务关联角色和 `AWS::RDS::DBParameterGroup` 的处理器声明已确认。PostgreSQL 16.14 规格沿用前批结果。 | 仍须锁定准确 KMS key ARN、获审租户库归属及相关登录、固定 Secret 版本、已获批的验证来源与 5432 路径。环境试装阶段没有 Web 或租户任务。真实 TLS、跨库拒绝与恢复保持待验。 |
| I4 · 专用子网与 Gateway | 目标 VPC 仍只读到同三个在用子网，四段候选 CIDR 与其无重叠。主路由表 `rtb-006fb14f444eec219` 的公网默认路由仍指向 `igw-0bd95cc8d2c24d5d5`，IGW 仍附着准确 VPC。两种准确 S3／DynamoDB Gateway 均未发现。 | 专用网络的当前读证符合候选，无需改现有主路由表或在用子网。候选 CIDR 尚未分配，实际公网与私网连通留到获批试装按规定来源验证。 |
| I5 · 预算与撤回 | 本批无新增资源或云写。封存口径的预算和撤回候选沿用此前回执。 | 仍需确认试装支出上限、温尼伯时段、保留期限和试装后留置或恢复停费。若选恢复停费，应完成本批资源的专用撤回与独立回读。 |

**四项处理器声明的收口。** `VPCEndpoint` 声明覆盖本批端点的创建／读取及获批撤回时所需的删除动作，模板不使用 VPC Lattice、跨区域或已有端点修改。`SecurityGroupEgress` 的创建处理器同时声明 authorize、revoke 与 `DescribeSecurityGroupRules`，作用域限新安全组及准确规则。`TargetGroup` 核对创建、读取、必要标签和获批撤回删除，环境模板无静态目标注册或自定义目标组属性。`DBParameterGroup` 核对创建、修改 `rds.force_ssl`、读取及必要标签；共享 RDS 依赖保留，现有服务关联角色无需据通用声明增加创建授权。以上是处理器声明与模板的对照，尚需有效权限证据。 [四项声明、Schema 摘要及角色投影](../outputs/t42-shared-dedicated-read/execution-result.json)

**范围对照与唯一继续点。** 本批 17 项 AWS 操作全部属于获批只读。AWS 写入、IAM 变更、真实数据库连接尝试和成功、发布、安装及真实领单均为 0。T4.2 保持**进行中**，结论为**暂不能批准安装**。唯一继续点是在原试装清单锁定实际试装输入与退出条件，优先明确 RDS 密钥和获批验证来源、固定发布回执及预算与撤回取舍，再按准确范围提交试装审批。云端变更、发布、数据库实连和撤回均另批。

<a id="t42-shared-trial-input-decision"></a>

**2026-11-27 原试装清单输入决策回执（温尼伯）。当前结论为暂不能批准安装。** 本轮用现有本地证据复核试装输入。Sandbox `402010193138`／`ca-central-1` 的两栈 Original、四段候选 CIDR、两个 Gateway 的现场状态、四项补查处理器声明和两个服务关联角色均沿用 17 次回执。该窗口已结束。实际部署动作及端点和库的物理标识尚未产生。 [17 次只读回执](#t42-shared-dedicated-read-result) · [专用网络差异](../outputs/t42-shared-dedicated-network-local/network-diffs.verified.json)

| 决策项 | 已锁定的本地证据 | 同次待确认或补证 |
|---|---|---|
| RDS 存储加密 | 平台栈目标为私有、加密的 `techlong-sandbox-control-pg16`。渲染器需填写同账号同区域的 `arn:aws:kms:ca-central-1:402010193138:key/<UUID>`。本地可定位的旧密钥用途为 Secrets Manager，旧两实例试装清单的 RDS key 值也为空。当前 RDS key ARN **缺证**。托管管理员 Secret 的加密与读取权限单列。 | 有已授权的 RDS 用途密钥时，一次提供准确 ARN 和允许用途；否则确认是否另审专用密钥。取得实际 ARN 后才可按准确对象另批核验密钥状态、授权和 RDS grant 条件。另需目标租户稳定标识、获审逻辑库与登录／固定 Secret 版本。 [渲染器](../ops/aws-sandbox/first-open-rds-candidate.mjs#L57) · [旧密钥的已核用途](aws-auto-deployment-fast-track-f3b3-readonly-lambda-installed.md#kms拒绝的只读定位) · [旧清单的 KMS 字段](../outputs/t42-i4-network-completion/trial/trial-approval.candidate.json) |
| 已有获批验证来源 | 仅从已有、适用、获准位置验证新私有 RDS `5432`，控制面配置和实际连通分别记证。已知旧 Web 服务为 `MISSING`，在用接口是服务管理接口。旧 5432 证据通往 Express 公网网关。新 RDS 仅允许本次 Web／租户任务安全组，环境试装不启动这两类任务。当前无已证实合格来源。 | 若现场已有来源，一次提供准确 ARN 或资源 ID、VPC／子网、ENI、安全组、执行身份及允许的检查。仍需用实证确认到 RDS 的路径，以及来源与允许的 SG 是否匹配。若需临时放行，单列准确来源和目标 SG 的 TCP 5432 授权、回读及撤回。若现场无来源，当前私网实连和逐库权限验收仍待证。 [旧 Web／接口现场回执](../outputs/t42-shared-trial-read-resume/read-result.json) · [本轮 SG 范围](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L188) |
| 固定镜像回执 | 平台仓为 `techlong-sandbox-platform-web`，租户仓为 `techlong-sandbox-speedfeast`，同属 `402010193138.dkr.ecr.ca-central-1.amazonaws.com`。现有共享版本有两个开通 bundle 摘要、Web 子进程与租户鉴权离线证据。本地 Web 镜像和 OS 扫描属于较早候选，历史平台和租户 ECR 回执也分别对应其旧版本及租户 `express_iam`。当前工作区相关源码有未提交改动，HEAD `696d1758d790237c0c40974dde990499824691b9` 不能固定当前构建。当前可读回执无法锁定租户源码版本。两份当前正式 `repo@sha256` 均 **缺证**。 | 若已有当前正式回执，一次提供两仓对应的源码提交、`linux/amd64` 清单／配置摘要、同摘要 OS 扫描和注册表独立回读。否则依次固定两份真实源码及构建输入、离线构建及同摘要验证和扫描，再对准确产物另批发布、逐仓独立回读。环境试装阶段不启动应用，仍按现行定稿的固定发布前提处理。 [当前 bundle](../outputs/t42-shared-alb-rds-local/first-open-bundle-digests.json) · [历史本机镜像回执](../outputs/t42-web-child-image/host-evidence.verified.json) · [历史平台发布](../ops/aws-sandbox/reviews/platform-recovery-image-v1.executed.json) · [历史租户发布](aws-instance-release-initial-publication-observed-20261117.json) |
| 试装预算与窗口 | 封存口径一个平台加一个标准租户 **USD 98.82/月**，含平均 1 LCU，较既有 USD 50/月目标高 USD 48.82。两小时仅环境段，平均 1 LCU 按已计 ALB、mTLS、公网 IPv4 和 RDS 计算项约 **USD 0.13410**，存储、Secret、KMS、额外流量和税另计。留置估算见下方。 | 一次确认温尼伯日期和可用两小时时段、本次试装及获准留置的合计支出上限（USD），并确认上线月预算是否仍以 USD 50 为目标。预算上限用于开窗和暂停决策，实际费用需账单回读。 [基础费率和计算](../outputs/t42-shared-alb-rds-local/cost.verified.json) |
| 退出选择与条件 | 离线用合成回执复验环境段 `REVIEW_PARKED_SHARED_ENVIRONMENT`，返回零撤回写入阶段，保留 ALB、RDS、Cell 引用及网络依赖。任一栈未确认时为 `STOP_UNCONFIRMED_STACK`，仍有在途或不明执行时为 `WAIT_HOLD_AND_DRAIN`。RDS 实例及私网依赖 Retain，删除保护开启。 | 一次选择**留置**或**恢复停费**。留置须给出截止时刻和费用上限。恢复停费须先完成本批专用撤回与独立回读约束，并明确 RDS 停机／保留和剩余计费项的可接受范围。删除试装 RDS 或改变删除保护须另审。 [环境撤回渲染器](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L380) · [已停费环境的保留费口径](aws-environment-tool.md#费用隔离与已验证程度) |

**固定镜像回执补记。** 后续已封存平台本地正式门槛扫描与租户 Sandbox 专用本地候选。租户同摘要合成运行和新鲜库 OS 扫描按两项已批准 OpenSSL 例外通过。本地清单候选 `sha256:a9fdabdca32e263d058602e126c321229478faaf9194e9aadfdb6ec07bfddc3f` 供本次 Sandbox 审定，仍无当前两仓 ECR 固定回执。 [平台新鲜库复扫](#t42-shared-trial-fresh-rescan) · [Sandbox 租户同摘要验收](#t42-shared-trial-tenant-sandbox-candidate-verified)

**留置估算与停止点。** 环境不启动两类 ECS 任务，仅按共享 ALB、mTLS、两公网 IPv4、RDS 和其标准存储、托管管理员 Secret 的封存口径。T0 为首次可产生本批计费资源的已获批执行请求。自 T0 算 24 小时，基础约 USD 1.49、平均 1 LCU 约 USD 1.71；自 T0 算 7 天，分别约 USD 10.46／11.94；按 730 小时分别 USD 45.46／51.89。留置示例已覆盖试装期间，未计 KMS、额外备份、流量及税等。沿用候选 T+90 停止向前并进行获准退出回读，T+120 停止发起新动作。若任一栈只部分成功或执行回包不明，冻结前进，按准确变更集和已知物理状态独立回读。若选恢复停费，先确认零使用者并解除 Cell 对本批输出的引用，再处理已确认可撤的 ALB／端点／应用网络，单列 RDS 停机及保留成本。旧停费入口仍固定旧资源集合。 [费用复算](../ops/aws-sandbox/first-open-shared-install-cost.mjs) · [旧停费入口的资源集限制](../ops/temporary-idle/environment-cfn.mjs#L22)

**范围对照与唯一继续点。** 本轮实际只改三份跟踪文档、重算封存费率和验证合成撤回分支。AWS 请求、数据库连接尝试和成功、IAM 变更、发布、安装、撤回及真实领单均为 0。T4.2 保持**进行中**。唯一继续点是收齐同一批试装输入决定，按选定范围补齐正式镜像、密钥、验证来源和退出证据，再提交准确试装边界。仍需核实实际 CloudFormation 派生权限／SCP、Cell 三个旧输出的消费者、逐库归属和参数用法；两个已过期的栈输出不得用于新窗口。新的 AWS 读取、发布、安装、实连及撤回按准确范围另批。

<a id="t42-shared-trial-sandbox-consolidated-decision"></a>

**2026-11-27 原试装清单合批审定（温尼伯）。当前结论为暂不能批准安装。** 沿用原清单的 Sandbox `402010193138`、`ca-central-1`、共享 ALB 和专用网络、单 RDS、两栈 Original。以下为前表的现行增量。本轮仅审定本地证据与将来批准边界。

| 决策项 | 本轮锁定 | 同次待确认、缺证及停止条件 |
|---|---|---|
| 平台镜像 | `techlong-sandbox-platform-web`，Linux/amd64 配置 `sha256:24a635d6d5a44138a9554cd1a80e981a09ffaa687f9b0372304b38ec91ec60e8`，清单 `sha256:0d24d19746776be396a881c977f1f5539d560811a114496cc2849619690a0ff3`。冻结源码、同摘要 Web 及开通子进程证据与新鲜库 HIGH 0／CRITICAL 0 相符。 [本地运行](../outputs/t42-current-platform-image/host-evidence.verified.json) · [原扫描](../outputs/t42-fresh-db-rescan/fresh-platform-archive-evidence/platform/host.verified.json) | 原件在 CentOS Podman 里。现有扫描导出曾改写配置及清单，固定发布归档及逐层可传输的原字节仍缺。先在本地封存并核对确切原件，再纳入发布范围。 |
| 租户镜像 | `techlong-sandbox-speedfeast`，Linux/amd64 配置 `sha256:e5742b61e177e862ef1e9986aa20265366e841e5caa83f24c5ae3946a7cf0579`，清单 `sha256:a9fdabdca32e263d058602e126c321229478faaf9194e9aadfdb6ec07bfddc3f`，归档 SHA-256 `43e3d3c30eb4483cf1a7f272ed0380aed797217be331af6d56e775a792bc60bd`。原报告 2 HIGH／0 CRITICAL，仅 Debian `libssl3t64` 的 CVE-2026-107494 和 CVE-2026-124709 用于本次 Sandbox 例外。 [组装](../outputs/t42-tenant-os-remediation/sandbox-candidate-20261127/assembly.verified.json) · [原始验收](#t42-shared-trial-tenant-sandbox-candidate-verified) | 已复算归档、配置和清单，归档内 39 个 OCI 层均为未压缩 tar。发布路径须保持媒体类型、描述符及原字节，ECR 接收仍待验证。任何重压缩或清单转换导致摘要变化，都先停止并另审该新摘要的完整验收。本次 Sandbox 结束即到例外边界，日常或正式发布继续使用原门槛。 |
| ECR 发布及独立回读 | 两仓均只在 `402010193138.dkr.ecr.ca-central-1.amazonaws.com`。候选新标签拟为 `t42-sandbox-0d24d19746776be3`、`t42-sandbox-a9fdabdca32e263d`。每仓拟最多一次发布，只允许确切原件。独立读取人按上述**清单摘要**对两仓各一次 `BatchGetImage`，核对账号、仓名、唯一返回项、单平台媒体类型、原始清单字节 SHA-256、配置描述符和本地固定摘要。只在实读后登记 `repo@sha256`。本轮以真实本地租户原清单模拟一次成功及一次字节改写拒绝。 [现有只读校验器](../lib/deployments/releases/production.ts#L130) | 实际两仓回执均缺。旧平台及旧单次首开发布入口都固定历史制品，须另审本次新绑定的保摘要发布路径、写入身份、所需分层请求与时长上限，以及独立只读身份。遇标签已指别的内容、回包不明、摘要不匹配或现场读取失败立即停止。标签只作记录，安装只认实读固定摘要。发布前按现行 48 小时漏洞库口径核对证据时效。 [平台旧入口](../ops/platform-hosted-publication-v2/candidate.mjs#L5) · [租户旧入口](../ops/releases/first-open-sandbox-publication.ts#L6) |
| RDS 密钥及库身份 | `techlong-sandbox-control-pg16`，PostgreSQL 16.14、`db.t4g.micro`、20 GiB gp3、单 AZ、一日备份、私有 TCP 5432 强制 TLS、启用删除保护和 Retain。控制库 `techlong_control` 固定，RDS 存储密钥形态固定为 `arn:aws:kms:ca-central-1:402010193138:key/<UUID>`。旧已知密钥的证据仅覆盖 Secrets Manager。 [RDS 候选](../ops/aws-sandbox/first-open-rds-candidate.mjs#L135) · [现场旧回执](#t42-shared-dedicated-read-result) | 选择提供获准使用的实际存储密钥 ARN，或明确另审专用密钥的选择／创建。指定后才可另批定向核对状态、策略、RDS Grant 条件和实际执行身份。租户稳定标识、逻辑库、分用途登录及固定 Secret 版本仍待绑定，实例端点及 DbiResourceId 待现场回读。 |
| 验证来源及执行权限 | 平台用调用者派生会话、当前栈无 RoleARN。Cell 沿用 `TechlongSandboxFirstAcceptanceCellExecutionRole`，环境段仅改输出。目标 VPC `vpc-011dab69fff93972b`。原 Web 为 `MISSING`，旧 Express 公网 5432 和服务管理 ENI 的回执无法证明可用来源。私网验证须从已有且获批的准确来源到本批 RDS。 [两栈和权限回执](#t42-shared-dedicated-read-result) · [验证来源原证据](../outputs/t42-shared-trial-read-resume/read-result.json) | 一次指明来源资源／执行身份 ARN、子网、ENI、源安全组、允许动作和私网 5432 路径，或明确尚无来源并选择另审定向核对范围。临时 5432 放行须单列准确源／目标安全组、回读与撤回。还须确认实际 CloudFormation 派生权限、SCP 和 Cell 三个旧输出消费者。实际端点和访问证据在获批后的同一窗口分别回读。 |
| 预算 | 封存费率复算，两小时环境段约 USD 0.11650，平均 1 LCU 约 USD 0.13410，仅含已计边缘设施和数据库计算。自 T0 留置 24 小时约 USD 1.49／1.71，7 日约 USD 10.46／11.94，730 小时约 USD 45.46／51.89，分别为基础／平均 1 LCU，含标准 gp3 和托管管理员 Secret。完整运行基准 USD 98.82/月。 [原费用与留置口径](../ops/aws-sandbox/first-open-shared-install-cost.mjs) | 同次确认 Sandbox 发布、试装及授权留置合计的 USD 支出上限，以及额外 KMS、ECR、Secret／备份、流量和税的容许范围。上述封存估算不代填上限，也不代表当期账单。 |
| 绝对窗口和试装动作 | 首个获准的计费执行请求为 T0。两小时环境段按两个准确现有栈分段，平台环境先核，Cell 输出后接。每栈拟最多一个固定模板变更集、一次执行，实际确认前停在可审阅状态。T+90 停止向前动作并转获准退出回读，T+120 停止发起新动作。平台环境新增 31 个资源及 19 个输出，Cell 新增 19 个输出并更新 3 个输出。 [专用网络差异](../outputs/t42-shared-dedicated-network-local/network-diffs.verified.json) | 待确认温尼伯日期和绝对起止时刻。发布与独立 ECR 回读、身份和现场新证据须先有精确范围及完成回执，才能开启试装窗口。需另锁变更集与独立回读次数、权限和目标。只允许环境及明确批准的现有来源验证。源码、两类 ECS 服务、IAM 更改、业务切库和客户任务均不在环境试装范围。 |
| 撤回与保留 | 离线合成回读复验环境留置为 `REVIEW_PARKED_SHARED_ENVIRONMENT`，零撤回写入，保留共享 ALB、RDS、网络依赖和 Cell 绑定。缺任一栈已确认回读为 `STOP_UNCONFIRMED_STACK`，在途或不明为 `WAIT_HOLD_AND_DRAIN`，两者均无后续写入。 [撤回渲染器](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L380) | 选择留置时须给出明确截止、累计预算和截止后的获准处置。选择恢复停费时，现有渲染器尚无本批共享环境完整撤回路径。须先验明无使用者并解除 Cell 输出引用和独立回读，再按具名资源处理本批 ALB／网关端点／应用网络，单列 RDS 停机和残余存储等费用。删除 RDS、变更删除保护及任何不明结果的清理另审。 |

<a id="t42-shared-trial-ecr-digests-verified"></a>

**2026-11-28 两仓 ECR 回执回填（温尼伯）。** 以下实际 GitHub 直发坐标替代上表历史归档候选作为试装镜像输入。

- 平台 `402010193138.dkr.ecr.ca-central-1.amazonaws.com/techlong-sandbox-platform-web@sha256:bda046d65b58a6978bb8a3fc5d0db562e5b570cdbc71105bb64b629553642bcd`，配置 `sha256:a77b5322831e8e025222148066ca36c1e3a20a5c892606ccbc929fbda5e21e6b`，严格扫描 HIGH 0、CRITICAL 0。 [独立回读](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.platform-readback-retry.result.json)
- 租户 `402010193138.dkr.ecr.ca-central-1.amazonaws.com/techlong-sandbox-speedfeast@sha256:e1a6a09958cd33d29dd9d73324781d11ee5d043cdcf6802499039376d9c5fd58`，配置 `sha256:5dbca1ff9f9c5f528373928de92c195692b422195d57912a2bcf55865dff3b0e`，HIGH 2、CRITICAL 0，已核准的两项仅适用于本次 Sandbox。 [独立回读](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.readback.result.json)

两份发布及独立读回已满足镜像输入核对。现场权限和物理绑定、新的准确试装窗口及停费／留存条件仍待核准。历史归档标签的处置范围不适用于这次直发标签。 [现场执行批次对照](#t42-shared-trial-live-binding)

**分段批准与范围对照。** 先本地封存平台发布原件、验证保摘要传输，再按确切两仓、标签和角色冻结发布动作及请求上限，分别绑定写入和逐仓独立回读。现场阶段复用原试装清单的栈、CIDR、角色和项，按新批准补指名对象的有效权限、租户绑定和退出条件。发布及现场实际动作必须分别具备准确批准，凭证、Secret 值和业务数据正文不进清单。本轮完成本地摘要、模拟 ECR 回读拒绝、封存费用及合成退出核对。外部请求、AWS 调用、数据库连接、IAM 变更、镜像发布、安装、撤回及真实领单均为 0。T4.2 保持**进行中**。唯一继续点是一次确认表中输入选择和允许的分段补证范围。

<a id="t42-shared-trial-platform-release-seal"></a>

**2026-11-27 平台原件封存回执（温尼伯）。** 用户要求开始下一步，先推进前表能在本地完成的平台发布原件封存。通过 VMware Guest Operations 在原 CentOS 来宾的隔离网络命名空间读取并复验原始 Docker V2 Schema 2 清单、配置和七个未压缩层。**14:00:37–14:02:26** 完成来宾封存。归档 **313,338,460 字节**，压缩 SHA-256 `c74367f697ff1aa239b7a2be733f4d4d40d274a70ccca5d1d9766231ca894e6e`。宿主已独立流式复算归档、原清单 `0d24d197…`、配置 `24a635d6…` 和有序七层的原媒体类型、字节数、SHA-256 与 diff ID，并重新核对该摘要对应的原运行回执和 HIGH 0／CRITICAL 0 原扫描。 [归档](../outputs/t42-platform-release-seal-20261127/platform.oci.tar.gz) · [来宾封存](../outputs/t42-platform-release-seal-20261127/seal.verified.json) · [宿主复核](../outputs/t42-platform-release-seal-20261127/host.verified.json)

**保摘要传输证据。** 平台封存清单引用 7 个未压缩 Docker 层和 1 个配置 blob，共 8 个 blob、994,539,095 字节。冻结租户仍为 39 个未压缩 OCI 层和 1 个配置 blob，共 40 个 blob、215,201,825 字节。该字节量用于确定发布输入。平台原清单的模拟 ECR 摘要回读通过，字节改写被拒绝，补齐前轮的租户模拟核对。实际 ECR 对两类未压缩层的接收、写入身份及调用上限、逐仓独立实读仍待准确批准和证据。若转换媒体类型或重压缩而改变清单摘要，按原表停止。 [平台原清单](../outputs/t42-platform-release-seal-20261127/native-manifest.json) · [租户组装回执](../outputs/t42-tenant-os-remediation/sandbox-candidate-20261127/assembly.verified.json) · [ECR 回读规则](#t42-shared-trial-sandbox-consolidated-decision)

**范围、剩余项与唯一下一步。** 本轮只在本地封存并复核已有平台镜像，试装清单的归档缺项已补。本轮外部请求、AWS 调用、数据库连接、重建、复扫、发布、安装、撤回及真实领单均为 0。两项 OpenSSL 例外仍只约束本次 Sandbox 租户。T4.2 保持**进行中**，仍暂不能批准安装。唯一继续点是在原试装清单一次确认保摘要发布与独立 ECR 回读的补证范围，以及 RDS 密钥、验证来源、权限、预算、温尼伯窗口和退出选择。 [原试装清单合批审定](#t42-shared-trial-sandbox-consolidated-decision)

<a id="t42-shared-trial-release-ecr-rehearsal"></a>

**2026-11-27 保摘要发布和独立回读离线演练（温尼伯）。** 用户要求开始下一步，先完成原清单内无需现场输入的传输核验。两份原始归档和各自的配置、清单保持已封存摘要。以原始字节模拟传输全部 48 个 blob，合计 1,209,740,920 字节，模拟接收端逐一复算大小和 SHA-256。保留平台 Docker V2 Schema 2 与租户 OCI 的原始媒体类型。现有读回校验器按两个原清单摘要各复核一次。另用本机 SDK 和内存处理器复验两仓原清单、指定媒体类型、配置分片的 Base64 往返以及 HTTP 500 零重试。可变仓、占用标签、超范围分片、回包偏移或摘要不符、回读字节改写均被拒绝。 [完整模拟回执](../outputs/t42-sandbox-release-rehearsal-20261127/rehearsal.verified.json) · [SDK 内存核验](../outputs/t42-sandbox-release-rehearsal-20261127/sdk-wire.verified.json)

| 待审对象 | 固定标签与摘要 | 拟定写入方 ECR 请求上限 |
|---|---|---:|
| `arn:aws:ecr:ca-central-1:402010193138:repository/techlong-sandbox-platform-web` | `t42-sandbox-0d24d19746776be3` ／ `sha256:0d24d19746776be396a881c977f1f5539d560811a114496cc2849619690a0ff3` | **216** |
| `arn:aws:ecr:ca-central-1:402010193138:repository/techlong-sandbox-speedfeast` | `t42-sandbox-a9fdabdca32e263d` ／ `sha256:a9fdabdca32e263d058602e126c321229478faaf9194e9aadfdb6ec07bfddc3f` | **161** |

**拟定执行约束。** 一名已就绪的写入身份先做区域 STS 核对一次，两仓各一次 `DescribeRepositories`、按准确标签的 `BatchGetImage` 和固定 blob 的 `BatchCheckLayerAvailability`。两仓都须确认标签不可变、无排除规则且目标标签不存在，随后只上传各仓确实缺失的 blob。当服务返回 `partSize` 在 5–20 MiB 内，才按该大小发送连续分片。上限按 5 MiB 且全缺失计算，两仓共 48 次开始、273 次分片、48 次完成及每仓一次带原始清单、媒体类型、预期摘要和固定标签的 `PutImage`，写入方合计 **377 次 ECR**。另一已就绪的只读身份拟做一次区域 STS，按两个准确摘要各做一次 `BatchGetImage`。包括两次 STS 和两次独立回读的整批上限为 **381 次**，未含角色获取，不使用容器推送或授权令牌接口。请求上限及绝对窗口须按最终身份和传输条件另批。

**实证仍缺与停止点。** ECR 对两类未压缩媒体及短尾段和配置 blob 的接收仍待现场证据。遇服务拒绝、结果不明、标签占用、媒体类型转换、摘要不符或已批准时限耗尽，按最后已确认请求停止。保留回包与原状态证据，独立回读仍限已获批的准确对象，无重试、替换标签、仓库设置修改和自动清理。符合条件的两仓实读回执才可登记到原试装清单。

**范围、剩余项与唯一下一步。** 此轮只有本地归档、模拟上传、独立回读和 SDK 序列化核验。外部请求、AWS 调用、实际上传、真实数据库连接、IAM 变更、发布、安装、撤回和真实领单为 0。T4.2 保持**进行中**，仍暂不能批准安装。唯一继续点是一次确认实际写入身份及其独立读取身份 ARN、允许的动作与绝对窗口，以及原表的 RDS 密钥选择、验证来源、权限补证、USD 总上限、温尼伯试装窗口和退出选择。两项 OpenSSL 例外只附本次 Sandbox 租户，正式发布门槛照常执行。 [原试装清单合批审定](#t42-shared-trial-sandbox-consolidated-decision)

<a id="t42-shared-trial-ecr-identity-decision"></a>

**2026-11-27 现有身份核对和本次决定（温尼伯）。** 仅查历史安全范围内的本地回执。两个镜像原件、固定标签、发布动作和读取条件沿用既有回执。本轮确认以下可供另审的身份，当前会话和有效权限仍待现场证明。

| 用途 | 已有历史证据 | 本次需要确认 |
|---|---|---|
| 平台发布 | `arn:aws:iam::402010193138:role/TechlongSandboxPlatformImagePublisherV2` 历史只覆盖平台仓。历次临时发布使用受保护 GitHub OIDC，已独立核验回锁，信任无 Allow 且存在显式 ECR 拒绝。 [平台回锁回执](aws-auto-deployment-w9o-recovery-image-publication-executed.md) · [角色证据](aws-platform-hosting-w7j-publication-verified.md#L71) | 需要本次已就绪的精确写入身份。若选择沿用历史角色，角色供给和必要的临时授权、撤权需另审。 |
| 租户发布 | `arn:aws:iam::402010193138:role/TechlongSandboxInstanceReleasePublisherRole` 的历史 ECR 权限只覆盖租户仓，供给绑定受保护 GitHub OIDC 和旧制品发布。 [历史角色回读](aws-instance-release-publication-preflight-verified-20261117.json) · [租户 ECR 边界](../ops/releases/promotion-identity.draft.template.json#L22) | 需要本次已就绪的精确写入身份。若选择两个单仓身份，分别核验，按所选供给收束操作范围。 |
| 两仓独立读取 | `arn:aws:iam::402010193138:user/techlong-sandbox-dev` 有旧平台和租户发布的独立回读及最近 T4.2 STS 历史证据，并有历史管理权限。旧 D2 Verifier 的 ECR 绑定只覆盖租户仓。 [平台历史回读](aws-platform-hosting-w7j-publication-verified.md#L71) · [租户历史回读](aws-auto-deployment-aurora-dual-mode-c5c-publication-executed.md#L19) · [T4.2 身份记录](../outputs/t42-shared-dedicated-read/execution-result.json) · [旧租户角色范围](../ops/releases/identity-completion.prepared.json#L174) | 需要与写入者不同的实际身份以及本次准确的只读执行约束。只读边界限身份核对、两个固定仓各一次按清单摘要的读取，并绑定原清单和配置。 |

**两组决定可同次回复，发布和现场动作各自明确批准。**

1. **ECR 发布与回读。** 一名已就绪的双仓写入者 ARN，或平台和租户各自已就绪写入者 ARN，外加独立读取者 ARN、温尼伯绝对起止和允许的分段范围。暂无就绪身份时，可确认先另审历史角色或其他精确身份的供给与只读证据。一名写入者上限 **381 次**，两个单仓写入者加一次写入身份 STS，上限 **382 次**。两种均假定一名独立读取者，会话取得动作另计。按现有 48 小时库龄门槛，已封存库的核验截止为温尼伯 **2026-11-29 07:04:37**，选定发布时间超出时需另行补库和同摘要复扫。 [离线请求模型](#t42-shared-trial-release-ecr-rehearsal) · [漏洞库回执](../outputs/t42-fresh-db-rescan/resumed-20261127/db-intake.verified.json)
2. **现场试装。** 获准的 RDS 存储密钥 ARN，或另审专用密钥。已有的私网验证来源和执行身份，或另审定向核对。发布、两小时试装和获准留置的合计 USD 上限、温尼伯两小时绝对起止、留置截止与后续处置，或另审恢复停费。现场权限、Cell 旧输出消费者和验证来源的实际连通由获准范围取证。此前没有实际 RDS 密钥、合格来源和本版 ECR 回执的状态继续保留。 [原试装清单](#t42-shared-trial-sandbox-consolidated-decision)

**范围与继续点。** 本轮完成历史身份及一或两名写入者的上限差异核对。外部请求、AWS、连库、角色会话取得、IAM 改动、发布、安装和真实领单均为 0，实际权限和试装条件仍待证。T4.2 保持**进行中**。唯一继续点是一次答复上述两组决定，已封存镜像和离线演练无需重做。两项 OpenSSL 例外只用于本次 Sandbox 租户。

<a id="t42-shared-trial-two-hour-stop-decision"></a>

**2026-11-27 两小时试装和恢复停费待确认（温尼伯）。** 用户选择 ECR 写入及独立读取身份、RDS 存储密钥、私网验证来源同批另审，并明确现场只试装两小时。身份沿用已封存历史范围供核对，密钥要绑定同一 Sandbox 账号和区域的实际 RDS 存储用途，验证来源要绑定实际资源、执行身份、ENI、源安全组与私网 TCP 5432 路径。本轮只审本地材料。 [身份与现场待证事项](#t42-shared-trial-ecr-identity-decision) · [原试装清单](#t42-shared-trial-sandbox-consolidated-decision)

**恢复停费顺序。**

1. 最晚 T+90 停止向前，留最后 30 分钟处理退出与独立回读。冻结新动作，排空并确认两栈、试装资源、使用者、在途操作和临时验证授权。遇状态不明或仍有使用者，停止后续改动，登记尚可能计费的对象。
2. 在确认无使用者后，先解除 Cell 对本批共享输出的引用，恢复准确的旧输出并独立回读。只撤销本批临时 5432 规则和为撤除边缘所需的准确安全组引用。
3. 用专用平台变更集撤除本批共享 ALB、443／8443 监听器、mTLS 关联、目标组及本批可撤的专用应用网络。回读 ALB 和公网 IPv4 已释放。保留原 VPC、主路由、在用子网、原入口和原停费状态。RDS、私网子网／子网组、数据库安全组及参数组和密钥保持在平台栈归属内，维持删除保护。先独立检查变更集中没有删除或替换这些保留资源。
4. 按批准仅停止本批新 RDS `techlong-sandbox-control-pg16`，独立回读实际 `stopped` 和可见的自动恢复时刻。原有数据库保持现状。T+120 停止发起新动作。任一回读未达终态，记录实际残留及继续计费可能。现有撤回器为 `REVIEW_PARKED_SHARED_ENVIRONMENT`，会保留 ALB、RDS 和 Cell 绑定。完整停费路径和两小时内的执行及回读时序仍须补齐并获批，旧停费入口只对应旧资源。 [现有撤回器](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L380) · [RDS 保留设置](../ops/aws-sandbox/first-open-rds-candidate.mjs#L61) · [旧停费边界](aws-environment-tool.md#L472)

**结束后仍可能计费的项目。** 按封存费率，本批 RDS 确认停机后，20 GiB gp3 **USD 2.54／月**、托管管理员 Secret **USD 0.40／月**，合计约 **USD 0.097／24 小时**。超额备份或快照、保留在两仓的镜像层、KMS 密钥或请求、传输和税另计。原有资源的费用仍按原状态。若 ALB／公网 IPv4 未撤完，或 RDS 尚未停机，相应运行费用仍可能继续。既有停费记录提示 RDS 停机约七天可能自动恢复，需回读本实例实际情况。 [封存费率](../ops/aws-sandbox/first-open-shared-install-cost.mjs) · [旧停机限制和留存费](aws-environment-tool.md#L472)

| 候选 | 温尼伯时间（CST） | 按整点开始的最迟退出转入时间 |
|---|---|---|
| A | **2026-11-28（周六）13:00–15:00** | 14:30 |
| B | **2026-11-28（周六）17:00–19:00** | 18:30 |

**建议总上限 USD 5。** 按本次新增发布、两小时环境试装和退出后最多 24 小时持久资源留存估算。两小时环境按平均 1 LCU 约 USD 0.13410，加试装期间与随后合计 26 小时的 gp3 和托管 Secret 后，已量化约 USD 0.239。建议额留给 ECR、KMS、额外用量和税。以新增总预算作开窗和执行边界，AWS 账单仍按实际使用计。超过 24 小时的留存及其处置需在开窗前有明确决定。发布时间另批，须在试装前完成独立 ECR 回读。候选为未预约时段，若身份、密钥、验证来源、预算和专用停费路径在所选时段前未齐，则该时段不启动。迟开始也沿用所选绝对结束时间和退出余量。

**范围与唯一继续点。** 本轮完成本地退出依赖核对、封存费率复算及两个候选时段核对。外部请求、AWS、连库、发布、安装、撤回和实际计费操作均为 0。T4.2 保持**进行中**。一次确认可回复 A 或 B、USD 5 总上限、两小时内恢复停费和随后最多 24 小时持久留存的审定边界。确认后按本轮已选的三项另审及专用退出证据继续，实际云端动作分别按准确范围另批。两项 OpenSSL 例外只用于本次 Sandbox 租户。

**用户确认（2026-11-27，温尼伯）。** 已选 A，试装窗口为 2026-11-28 13:00–15:00 CST（19:00–21:00 UTC），最迟 14:30 CST 开始撤回并在 15:00 CST 前完成独立停费回读。退出后仅获准的持久项目可留存最多 24 小时，从实际退出时间计，最迟至 2026-11-29 15:00 CST。USD 5 是本批获批发布、试装与残留费用合计的新增上限。开窗、发布、现场验证、撤回和留存到期处置须有各自的准确授权。T4.2 保持**进行中**。

**开窗前同批另审范围（本地拟定）。** 范围限定 Sandbox `402010193138`／`ca-central-1`。以下是供随后批准的元数据上限。实际读取、发布与试装分别授权。若采用历史 `techlong-sandbox-dev` 作元数据读取人，须绑定当前会话并核对区域 STS 一次。账号、身份或时限有误则整批停止。选择在 A 开窗前另留连续 10 分钟，待准确对象和绝对起止齐备后送审。所有分支合计最多 **18 次**，无重试、翻页、候补对象或资源扫描。某分支缺对象、拒绝或回包不明，停止依赖该项的查询，保留同批其余独立证据。

| 待审项 | 对象与最多读取次数 | 剩余决定与停止点 |
|---|---|---|
| ECR 身份 | 最多 8 次。历史候选 `TechlongSandboxPlatformImagePublisherV2`、`TechlongSandboxInstanceReleasePublisherRole` 各 `GetRole` 一次。只在前者身份匹配时读 `LockedDenyAllEcr` 一次。两名拟定写入者及独立读者各做最多一次准确仓和操作的 IAM 模拟。`techlong-sandbox-platform-web`、`techlong-sandbox-speedfeast` 各 `GetRepositoryPolicy` 一次。写入动作仅按两仓对应的 `DescribeRepositories`、`BatchGetImage`、`BatchCheckLayerAvailability`、分层上传三项和 `PutImage`。独立 ECR 读者只核 `BatchGetImage`。 | 平台历史角色已回锁，租户历史角色绑定旧制品和受保护 GitHub OIDC。`techlong-sandbox-dev` 只有历史双仓读取证据且带管理权限。本次仍须确定能就绪的准确写入者和独立读取者。如果改选身份，先按新 ARN 修订范围。IAM 模拟只作补证，实际信任、会话、SCP 及独立摘要回读仍须验证。实际发布维持原清单 381／382 次上限，另批。 [历史身份与回读范围](#t42-shared-trial-ecr-identity-decision) |
| RDS 存储密钥 | 最多 3 次。只在准确同账号同区域 key ARN 与拟定受托调用方齐备时，对该 key `DescribeKey`、`GetKeyPolicy`（`default`）各一次，针对该身份和 key 做一次 RDS KMS 使用／授权条件模拟。 | 当前没有该 ARN。旧 Secrets Manager 密钥证据仅属原用途。如需专用密钥，把选择及创建单列审批。没有 ARN 就跳过本分支，保留缺项。授权模拟仅作补证。密钥创建和 `CreateGrant` 由实际批准单列。 [实例与存储要求](../ops/aws-sandbox/first-open-rds-candidate.mjs) |
| 私网验证来源 | 最多 6 次。只在已有获准的准确资源及执行身份和关联 ID 齐备时，做一次该资源的绑定读取，并按准确 ID 各最多一次读取其 ENI、子网、安全组、路由表与 ACL。核对 VPC `vpc-011dab69fff93972b` 及到新实例私有 TCP 5432 的路径。若绑定读取会暴露超范围负载字段，先用已有脱敏回执，或为准确读取另明确范围。 | 旧 Web 缺失，已知 ENI 属服务管理，原 Express 公网回执无效。当前没有合格来源。获得该来源且确需临时 5432 放行时，安装审批须锁定精确源／目标 SG 和规则撤销回读。真实 RDS TLS 与逐库权限在获批试装中分别记证。 [来源回执](../outputs/t42-shared-trial-read-resume/read-result.json) |

**留存到期。** 预计持续计费需核对本批托管管理员 Secret、RDS gp3、超额备份或快照、两仓新增层和可能的 KMS 费用。开窗前要审定逐项归属、到期处置动作与权限、负责身份、截止前的独立回读，以及共享层和原有数据的保护范围。停机保留实例仍会产生存储费用。超过 24 小时继续留存不在已确认边界内。若在开窗前缺到期处置或执行时序证据，A 时段不启动。

**专用退出候选。** 退出按 Cell 一段、平台两段和准确 RDS 停机一段审核。Cell 恢复冻结 Original 的输出。独立核对 Cell 终态和相关导出的零引用后，先在平台断开两个应用安全组的 ALB／数据库规则，保留这两个已关闭的安全组归原栈管理。独立回读安全组解除后，才审核撤除本批 ALB、监听器、目标组、专用应用网络和两个仅关联该路由表的 Gateway。原资源、RDS、私有子网及路由归属、子网组、参数和删除保护继续保持。确认 ALB 及本批公网 IPv4 已释放后，最后才审核仅停 `techlong-sandbox-control-pg16`。独立核对此实例的准确物理 ID、`stopped` 和可见的自动恢复时间。上述阶段均为本地审阅候选，真实变更集及无替换回读须另审。平台或 Cell 部分成功、回包不明或时限不足时，冻结后续改动，按最后确认点核对，本地候选不推定可继续撤回。 [离线候选](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [合成回归](../tests/t42-first-open-shared-trial-exit.test.mjs)

**证据、范围与唯一继续点。** 本次 22 项定向离线回归全部通过，含 5 项专用退出测试。合成回执覆盖先后顺序、原资源和 RDS 私网依赖的模板定义保持一致、不同变更集、超出时段、错物理对象、回包不明时停止、独立终态回读与留存截止。现有环境留置分支继续通过。实际 AWS、连库、发布、安装、撤回、留存处置和领单均为 0。开窗仍缺 ECR 有效写读身份及两仓实读、实际存储密钥、私网来源、退出和独立回读能在 30 分钟预留内完成的可行时序，以及 24 小时到期处置授权和核对。部分成功情形的实际处置也须在现场权限和时序内确认。T4.2 继续**进行中**。唯一继续点是在原试装清单同批审定 ECR 身份、RDS 密钥、私网验证来源，以及现场退出时序和到期处置的准确范围。

<a id="t42-shared-trial-a-readiness"></a>

**2026-11-27 A 时段开窗前审查（温尼伯）。暂不能批准安装。** 预期仍为 Sandbox `402010193138`／`ca-central-1`，A 为 11 月 28 日 13:00–15:00 CST，USD 5 新增上限。实际仅复核封存库存、两栈 Original、现场历史时序和现有代码。下表覆盖上一轮 18 次条件式草案并补入 A 必须刷新的动态事实。正式发布仍按两个封存清单和独立回读原范围另批。 [本地核对回执](../outputs/t42-shared-dedicated-network-local/a-window-review.verified.json) · [保摘要发布范围](#t42-shared-trial-release-ecr-rehearsal)

| 开窗项 | 本地结论和可审批对象 | 仍待证据或决定 |
|---|---|---|
| ECR 写入及独立回读 | 沿用上表 **最多 8 次**定向读取，历史双角色分别锁定 `TechlongSandboxPlatformImagePublisherV2`（`AROAV3GNMXTZID6CJJBA2`）和 `TechlongSandboxInstanceReleasePublisherRole`（`AROAV3GNMXTZA2DT2FTQA`）。核对角色、平台回锁策略、三个精确主体的 IAM 模拟和两个固定仓策略。当前快照足以保留这两个单仓候选与独立读取人的分工。 | 平台历史信任回锁且拒绝 ECR，实际供给及撤权须另批。租户历史执行入口绑定旧制品和受保护发布环境，这次仍缺精确会话及制品绑定。历史双仓读者 `techlong-sandbox-dev` 带管理权限，独立实读仍须锁定本次受限会话。需要确定是否沿用这两个历史候选或换用已获准的准确身份。IAM 模拟不能证明实际会话、SCP 或注册表接受原始媒体类型。 [历史角色和上限](#t42-shared-trial-ecr-identity-decision) |
| RDS 存储密钥 | 两份封存库存独立一致，`alias/aws/rds` 的历史 ARN 为 `arn:aws:kms:ca-central-1:402010193138:key/637acceb-4c09-49d5-ac95-7ff8b22069a9`，历史记录为 AWS 管理且启用。以该 ARN 断网渲染确认实例仍为私有、加密、保护删除且 Retain。拟优先复用这把存储密钥，按**准确 ARN**做 `DescribeKey`、`GetKeyPolicy(default)` 各一次，再针对平台派生调用方做一次 KMS 权限模拟，最多 **3 次**。 | 待批准将此 ARN 用于只读核对及确认平台实际执行身份。核验状态和 `kms:ViaService=rds.ca-central-1.amazonaws.com`、调用账号及 RDS grant 条件。历史 Cell 证据不授予本次平台权限。托管管理员 Secret 的密钥与权限单列。开窗和实际创建 grant 另批。试装库名、归属和用途对应的固定 Secret 版本仍待实证。 [封存来源及 SHA](aws-auto-deployment-single-tenant-m1-cell-iam.md#L30) · [历史已安装策略回读](aws-auto-deployment-single-tenant-m1-cell-iam-installed.md#L16) |
| 私网验证来源 | 旧平台 Web 为 `MISSING`。已见的三条 ENI 均由 AWS 服务管理，旧 Express 5432 是不同路径。此分支当前 **0 次**可指名请求。若同批获得准确获准既有来源，才启用上表最多 **6 次**来源和关联网络元数据。 | 需要实际来源资源、执行身份、ENI、子网、源 SG 和路径证据。未来临时 TCP 5432 放行若确需，锁定源 SG、目标 SG、规则物理标识、撤销和独立回读另批。来源缺失时，实连、逐库权限和跨库拒绝待验。环境段仍不启动 Web／租户服务或隔离 ECS 验收任务。 [旧 Web 状态](../outputs/t42-shared-trial-read-resume/read-result.json#L197) · [ENI 观察结果](../outputs/t42-shared-trial-read-resume/read-result.json#L1471) |
| A 开窗动态事实 | 11 月 27 日两栈和网络批次于 10:27:33.665 CST 结束，按不足 5 小时口径，本批事实最迟当天约 15:27 失效。A 前需刷新 **12 次**。两栈各 `DescribeStacks`、`ListChangeSets`、`GetTemplate(Original)` 一次。按原准确 VPC／Gateway 服务名／主表／IGW 过滤复核原四项 EC2 读取。另以准确名称各读一次 `DescribeDBInstances`（`techlong-sandbox-control-pg16`）和 `DescribeLoadBalancers`（`techlong-sandbox-shared-v1`）核对目标名称占用，只接收对应缺失或明确已存在结果。 | 本地两份 Original 再验一致。旧 Cell 三个变更输出均无 `Export`，CloudFormation `ListImports` 无法覆盖通过 `DescribeStacks` 或参数绑定的消费者。已定位代码读取与参数消费路径，实际既有工作负载和自动化的归属及停用状态须独立确认。参数旧期限照实保留，准确试装参数、实际派生权限／SCP、证书有效期与在用消费者仍须过审。处理器声明、历史角色原件与镜像以已封存静态证据为基线。 [原批准确对象](#t42-shared-dedicated-read-scope) · [旧状态](#t42-shared-dedicated-read-result) |
| 现场退出与 24 小时处置 | 正常退出候选最多三份逐段变更集，Cell 恢复、平台解绑、平台撤除各一次创建和一次执行。Cell 终态后对 **17 个**候选导出逐一做最多一次准确单页 `ListImports`，核对零消费者后才继续。核对 ALB 与公网 IPv4 已释放，才对同一物理标识的 `techlong-sandbox-control-pg16` 审核一次 `StopDBInstance` 和独立终态回读。有先前不明请求时冻结。历史三段 CFN 约 10 分 29 秒，另一历史流程旧 Express 停机 ACK 到终态回读约 9 分 29 秒，均属于不同目标和步骤。 | 这些历史观察无法证明本批退出和独立回读能在最迟 14:30 转入后的 30 分钟内完成。仅平台已完成且 Cell 独立确认为原态时可复用原态核对，无需向 Cell 写入恢复，现有双栈候选对这个部分完成分支和不明终态保守停止，现场处置及余量须另审。保护原资源和共享密钥。对本批新 RDS 及托管 Secret、备份／快照、两仓新增镜像的到期处置须固定物理归属、动作、身份和回读，保护共享镜像层及现有数据。RDS 停机后的存储仍计费。按此前确认，独立停费回读须在 A 的 15:00 前完成，留存到期从实际退出算最多 24 小时。 [历史停费回执](aws-environment-tool.md#L42) · [退出脚本](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L474) |

**定向只读一次送审。** 拟用 `techlong-sandbox-user`，固定 `arn:aws:iam::402010193138:user/techlong-sandbox-dev` 和用户 ID `AIDAV3GNMXTZEO7SHLC2X`，建议 A 当日 **10:30–10:40 CST**（16:30–16:40 UTC）。当前可指名的对象最多 **24 次**，为区域 STS 1、ECR 身份与仓 8、准确 KMS 3、两栈 6、VPC 4、两资源名称 2。只有同次批准绑定了准确私网来源，才加最多 6 次，总上限 **30 次**。实际执行限原清单的读取类型和对象，身份不符或到期全停，分支证据有误只停其依赖，独立分支继续。排期和当前登录另确认。真实 ECR 上传／摘要回读、策略及创建 grant、环境创建、RDS 连通、退出和到期处置分别按准确批准。

**完成项、范围和唯一继续点。** 本轮完成两份封存密钥记录交叉核对、断网模板注入核验、两份 Original 保真复核、17 个导出／导入映射与 24／30 次请求上限复算。AWS／联网、连库、发布、安装、启停、撤回、清理、IAM 改动和领单均为 0。A 暂不开窗，T4.2 保持**进行中**。唯一继续点是一次审定原试装清单的身份、密钥、私网验证来源和定向只读范围。现场退出时序、部分成功处置和到期处置仍须在安装审批中落定。

<a id="t42-shared-trial-a-approved"></a>

**用户批准回执（2026-11-27，温尼伯）。** 已确认原清单两个历史 ECR 角色和准确 RDS 存储密钥仅作为候选。私网验证来源暂缺，本分支请求上限为 0。批准 2026-11-28 **10:30–10:40 CST**（16:30–16:40 UTC）最多 **24 次**定向只读。固定本机 `techlong-sandbox-user`、Sandbox `402010193138`、区域 `ca-central-1` 和清单中准确主体。请求分组为 STS 1、ECR 身份与仓 8、RDS 存储密钥 3、两栈 6、VPC 4 和两资源名称 2。最早发起时刻和最晚截止按绝对时间，登录须覆盖整窗，无重试、翻页或新增对象。批准仅涵盖上表查询，发布、安装、连库、IAM 改动及试装均在范围外。

**准备状态。** 本机当前登录已于 11 月 27 日 10:41:47 CST 到期，须在批准窗前刷新同一登录。本地对照发现批准表中的 `LockedDenyAllEcr` 是语句 SID，历史内联策略名为 `OnlyPlatformWebRepository`。本批跳过这一个查询，实际请求最多 23 次，其余独立分支照常。替换查询对象须有准确批准。本轮批准登记时 AWS 请求为 0。A 环境试装继续待审，T4.2 保持进行中。执行结果在本回执下追加。 [策略来源](../ops/platform-image-publication-v2/plan.mjs#L75) · [历史准确读取](../ops/platform-image-publication-v2/inspect-aws.mjs#L57)

**本地执行准备。** 24 个定义已按本机 AWS CLI 模型和断网检查核对，其中策略 SID 对应项固定跳过。当时入口只接受 `2026-11-28T16:30:00Z` 至 `2026-11-28T16:40:00Z` 内的单次执行，实测提前启动被拒，执行意图和 AWS 请求均为 0。Codex 本地一次性排程卡片曾以该 UTC 绝对时刻生成，未取得启用回执。本机登录当时待刷新。原时段后由下条改期回执取代。 [原断网检查](../outputs/t42-shared-a-approved/offline-check-20261128.json)

<a id="t42-shared-trial-a-rescheduled"></a>

**用户改期回执（2026-11-27，温尼伯）。** 最多 **24 次**定向只读改为 **11 月 27 日 15:45–15:55 CST**（21:45–21:55 UTC），替代 11 月 28 日的旧批准窗。对象不变，沿用 `techlong-sandbox-user`、Sandbox `402010193138`、区域 `ca-central-1` 和原记录主体。用户在 15:45 前刷新登录。来源分支仍为零，平台锁策略 SID 查询仍跳过，实际最多 23 次。原批的超时、禁重试、禁翻页、结果不明停止和独立分支规则继续适用。

**准备状态。** 两小时试装候选改为 11 月 27 日 18:00–20:00 CST（11 月 28 日 00:00–02:00 UTC），最迟 19:30 CST（01:30 UTC）转入撤回，20:00 CST 前完成独立停费核对。合计新增上限 USD 5。获准资源从实际退出起最多留存 24 小时，最迟 11 月 28 日 20:00 CST。仅在前置条件齐备和云端执行范围明确获批后开窗。本次批准仍仅涵盖定向只读。读取收尾在原清单合批记录 ECR 发布与独立读取、RDS 密钥、私网来源、退出及到期处置缺项和准确拟批范围。

**一次性执行已待时启动。** 旧卡片只有建议回执，本地未发现已启用的旧排程。改用本轮受监督的一次性执行，在绝对 UTC 门禁内读取同一登录和固定对象。入口已断网核验 24 个定义、旧 UTC 窗拒绝和本地单次锁。试装退出时钟已改并通过 16 项断网定向回归。本段准备动作的 AWS 请求、连库、发布和安装均为 0。 [当日模型核验](../outputs/t42-shared-a-approved/offline-check.json) · [只读入口](../outputs/t42-shared-a-approved/run.mjs) · [退出回归](../tests/t42-first-open-shared-trial-exit.test.mjs)

<a id="t42-shared-trial-a-today-result"></a>

**2026-11-27 当日定向只读回执（温尼伯）。暂不能批准 18:00–20:00 试装。** 用 `America/Winnipeg` 核对实际时钟。固定主体登录通过，**15:45:00.027–15:45:12.094 CST**（21:45:00.027–21:45:12.094 UTC）完成。**23 次**请求均获得响应，**22 项**形成有效投影。独立 ECR 读取身份的模拟响应未通过本地严格投影，回执为 `IAM_SIMULATION_RESULTS_UNCONFIRMED`。平台锁策略 SID 查询跳过，私网来源分支为 0。无重试、翻页、改查或超出时段。AWS 写入、IAM 改动、真实连库、发布、试装、启停和领单均为 0。 [执行结果](../outputs/t42-shared-a-approved/execution-result.json) · [逐次记录](../outputs/t42-shared-a-approved/execution-events.ndjson) · [批准和改期](#t42-shared-trial-a-rescheduled)

| 项目 | 实际回读 | 开窗仍缺 |
|---|---|---|
| ECR 发布与独立回读 | 历史两个 RoleId、边界和信任形状匹配。平台角色当前无信任 Allow，七项 ECR 动作模拟全部 `explicitDeny`。租户角色的七项动作模拟允许，仍绑定历史受保护的 OIDC 入口。两仓资源策略查询都返回 `RepositoryPolicyNotFoundException`。独立读者模拟没有可采信的结果。 | 平台限时授权、可用会话与独立撤权，租户会话及本版制品绑定，独立读者身份及两仓实读。本轮没有验证标签状态或注册表对原始媒体类型的接收。锁策略实际名称 `OnlyPlatformWebRepository` 不在本次读取范围。 |
| RDS 密钥 | `arn:aws:kms:ca-central-1:402010193138:key/637acceb-4c09-49d5-ac95-7ff8b22069a9` 当前启用、AWS 管理及对称加密。默认策略投影有匹配 RDS 服务和账号的 Allow，未见预期的 `kms:GrantIsForAWSResource` 条件。指定平台调用者的 `DescribeKey` 和 `CreateGrant` 模拟允许，SCP 未确认。 | 平台实际派生会话下的 RDS 使用和 grant 条件仍须核定。实际 grant、托管管理员 Secret 权限、租户稳定标识和库／登录／固定 Secret 版本仍待明确。 |
| 两栈与网络 | 平台及 Cell 均为 `UPDATE_COMPLETE`，现有 RoleARN 符合原方案，两份 Original 保真字节和固定 SHA 一致，两栈现存变更集均为零。三个旧子网、主路由、IGW、四段 CIDR 和两个 Gateway 状态通过。候选名只读返回 `LoadBalancerNotFound` 和 `DBInstanceNotFound`。 | 三个旧 Cell 输出的业务消费者、试装参数和证书的当前有效性、CloudFormation 实际权限及最终模板 SHA 待证。私网依赖仍缺已有获准执行主机／身份、ENI、子网、源安全组和到新 RDS TCP 5432 的路径。本轮未连库。 |
| 撤回、停费与留存 | 当日时间门禁和原资源保护离线通过。现场两栈只读结果可供后续审定，旧试装或停费回执不能证明新队列完成耗时。 | 最迟 19:30 开始撤回到 20:00 停费回读之间的真实余量、部分安装或结果未知的处置、独立验证身份和确切回读次数仍待审。24 小时内还需锁定本批 RDS／托管 Secret／备份／镜像处置及物理归属，明确独立回读和对原数据、现有密钥与共享镜像层的保护。 |

**一次提交的拟批范围。** 下列是本地已锁定的对象和动作边界。剩余实际身份、授权、起止时段及最终模板或变更集仍未齐，不产生可执行批准。

1. **发布与回读。** Sandbox `402010193138`／`ca-central-1`，平台仓 `techlong-sandbox-platform-web`，标签 `t42-sandbox-0d24d19746776be3`，清单 `sha256:0d24d19746776be396a881c977f1f5539d560811a114496cc2849619690a0ff3`。租户仓 `techlong-sandbox-speedfeast`，标签 `t42-sandbox-a9fdabdca32e263d`，清单 `sha256:a9fdabdca32e263d058602e126c321229478faaf9194e9aadfdb6ec07bfddc3f`。两名单仓写入者和一名独立读者就绪时，沿用两仓 216／161 次 ECR 写入方请求模型，三次区域 STS 和两次独立 `BatchGetImage`，合计最多 382 次。IAM／OIDC 供给和回锁另计另批。先核标签不可变、无排除且新标签未被占用，仅补传缺的原始 blob，每仓最多一次 `PutImage`。独立读取固定清单和配置，任何媒体类型变化、拒绝、摘要差异或结果不明均停止。两项 OpenSSL 例外仅用于本次 Sandbox。发布时间须在试装前并另批绝对窗口。 [原封存制品与请求模型](#t42-shared-trial-release-ecr-rehearsal)
2. **试装环境。** 有效窗口限当日 18:00–20:00 CST，USD 5。仅由平台环境栈先新增 31 个资源和 19 个输出，独立回读后才由原 Cell 栈新增 19 个输出及修改三个输出。每栈拟一份变更集、一次执行，逐阶段查完整摘要和无替换。VPC `vpc-011dab69fff93972b` 与现有主表保留，新四段专用子网及两 Gateway 只作用于专用候选；共享 ALB `techlong-sandbox-shared-v1` 用 443／8443，私有 `techlong-sandbox-control-pg16` 为 PostgreSQL 16.14／`db.t4g.micro`／20 GiB gp3，保留删除保护。租户库和控制库的独立配置及 TLS 验证只从明确批准的既有来源取得证据。真实写入、临时 5432 规则和验证 5432 的具体请求范围仍待精确绑定。此段 ECS 启动、业务切换、DNS 改动、真实开通和 Secret 值读取均为零。 [两栈及专用网络范围](#t42-shared-dedicated-read-scope)
3. **退出与到期处置。** 当日最迟 19:30 转入退出。正常路径最多三份准确变更集，依次恢复 Cell Original 输出、解绑平台应用规则、移除本批 ALB 和应用网络。恢复 Cell 后对候选的 17 个导出各查一次单页 `ListImports`，零消费者才继续。独立确认 ALB 和本批公网 IPv4 释放后，才审核对准确 DbiResourceId 的新 RDS 一次 `StopDBInstance`，20:00 前确认 `stopped`。部分成功或结果不明冻结后续变更。获准持久项目从实际退出计最多 24 小时，最迟 11 月 28 日 20:00 CST。删除保护、备份取舍、托管 Secret 与镜像到期动作只能在绑定独占物理资源和权限后各自审批。停 DB 后存储、Secret、备份和 ECR 仍可能计费。 [退出候选及 24 小时边界](#t42-shared-trial-two-hour-stop-decision)

**范围、剩余项及唯一下一步。** 同一已获批只读批次已完结，旧窗口不会再触发 AWS 请求。本次回读不触发发布和试装。T4.2 保持**进行中**。今晚的实际开窗受 ECR 可用会话与独立回读、私网来源、有效安装权限、退出余量和留存到期处置阻塞。唯一继续点是在本清单合批审定缺项，齐备后才批准实际执行。若 18:00 前未齐或未批，该候选不用，保持原停费状态。

<a id="t42-shared-trial-a-local-closure"></a>

**2026-11-27 开窗缺项的本地收口（温尼伯）。今晚 18:00–20:00 CST 暂不能批准试装。** 沿用当日只读回执和现行边界。本轮补齐两个具体的本地缺口，其余集中列于下方。 [当日实际回读与两仓／两栈拟批范围](#t42-shared-trial-a-today-result)

- **ECR 独立读取。** 原校验要求每个仓库在顶层有一条结果。本机 AWS CLI 模型也定义了 `ResourceSpecificResults` 分组，具体 ARN 由组内结果提供。新离线投影验证两种格式，并拒绝缺项、重复、未审 ARN、错误操作、分页和无效判定。显式拒绝、权限边界／组织拒绝或上下文不足均保留阻塞。15:45 的原回包正文未留存，当时失败的确切服务形状不能重建，真实独立读取资格仍未证。执行记录与当时入口保留，不重放读取。 [新投影及断网证据](../outputs/t42-shared-a-approved/ecr-reader-projection.verified.json) · [已封存当日结果](../outputs/t42-shared-a-approved/execution-result.json)
- **部分安装撤回。** 平台已确认安装、Cell 从未提交且独立核对仍为准确 Original 和零待处理变更集时，先独立核对本批 17 个导出零引用，只生成平台解绑及后续撤除候选。解绑的开始时间绑定零引用回执并不得晚于 19:30。无需写入 Cell，原资源、RDS 与私网依赖、Retain 和删除保护保留。Cell 已回滚、回包不明、证据不全、仍有消费者或临时 5432 规则时停止。这个特定分支已通过定向离线回归，实际平台变更集、ALB／公网 IPv4 释放、RDS 停机和 20:00 前独立回读耗时仍无现场证明。 [专用撤回候选](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L472) · [部分安装回归](../tests/t42-first-open-shared-trial-exit.test.mjs#L96)

| 须同批决策 | 已锁定的最小范围和阻塞 |
|---|---|
| 发布与回读 | 两个角色仍为用户已选候选。若沿用最小权限路径，平台只在 `techlong-sandbox-platform-image-publisher-v2/701257e0-cd89-11f1-be5e-02452f6c634b` 审一次限时 Grant、一次 Revoke 和独立回锁，只涉及原角色信任与 `OnlyPlatformWebRepository`。租户保留历史受保护 OIDC 信任，当前会话限租户仓七项动作。旧平台／租户入口都不接收本版封存档案。需锁定保摘要执行入口、受保护工作流的不可变版本与制品交接、两份写入和一份独立读取会话、绝对发布时间。已锁定两仓、标签和摘要、原模型最多 382 次及两个按摘要实读，IAM/OIDC 取得与回锁另计。GitHub environment 仍由用户本人批准。 [原平台栈与回锁](aws-platform-hosting-w7j-publication-verified.md#L73) · [原发布入口约束](../ops/platform-image-publication-v2/plan.mjs#L21) · [现行发布范围](#t42-shared-trial-a-today-result) |
| 私网来源、KMS 与安装权限 | 本地没有新的合格既有来源。原 Web 缺失、观察到的 ENI 由 AWS 管理，Express 路径属于另一环境。缺实际资源和执行身份、ENI／子网／源 SG 到新 RDS 的 5432 TLS 路径，本轮不创建实例或验收任务来补证。KMS 已启用、授权模拟通过，仍需确认真实派生会话下的 RDS grant、SCP、旧 Cell 输出使用方、证书和准确安装参数。 |
| 24 小时到期处置 | 试装前须审定仅处置本批新建且可证无业务数据的对象，明确是否跳过最终快照、是否删除本批自动备份，以及两个试装镜像到期处理。共享密钥、原有库和备份、已有数据及共享镜像引用不在处置范围。创建后以独立回读固定 DB ARN 与 DbiResourceId、托管 Secret ARN、备份物理 ID 和 ECR 引用归属。RDS 停机的 gp3／Secret 仍可能计费，Retain 与删除保护的实际变更或删除须准确授权。期限仍从实际退出起 24 小时，最迟 11 月 28 日 20:00 CST。 [RDS 保护配置](../ops/aws-sandbox/first-open-rds-candidate.mjs#L61) · [历史清理的授权和归属约束](aws-platform-hosting-w7r-cleanup-review.md#L3) |

**范围及唯一继续点。** 本地验证通过 23 项安装／撤回／IAM／RDS 回归，另有两种 ECR 投影形状和拒绝分支的断网证据。当日历史批次保持 23 请求、22 项有效投影。本轮的新 AWS 请求、连库、发布、安装、撤回、删除和领单均为 0。T4.2 保持**进行中**，USD 5 与 19:30／20:00 边界不变。唯一继续点是在原清单合批审定保摘要发布入口和会话、既有私网验证来源以及到期处置。安装前须能证明有效权限、现场退出余量并取得准确批准。缺项未齐前保持现有状态。

<a id="t42-shared-trial-a-raw-entry"></a>

**2026-11-27 两仓保摘要发布入口本地验收（温尼伯）。T4.2 进行中。** 本轮只补齐两份封存原件在固定仓的执行和独立回读代码。原平台和租户的 Docker 推送入口固定历史制品，无法直接承接本次未压缩原层和当前标签。保留旧流程及 15:45 只读、原发布演练和回执。 [原两个固定镜像与上限](#t42-shared-trial-release-ecr-rehearsal) · [本轮断网回执](../outputs/t42-sandbox-release-rehearsal-20261127/protected-entry.verified.json)

- **封存制品。** 固定两份归档本身的 SHA、Linux/amd64、原清单／配置、各层媒体类型和 diff IDs。断网复算平台 8 个与租户 40 个 blob，合计 48 个／1,209,740,920 字节。等长但摘要不符的归档在解包前被拒，临时目录清理通过。 [制品入口](../ops/releases/first-open-ecr-raw-artifacts.mjs)
- **真实 SDK 适配。** 发布端向固定区域 STS 和各自 ECR 仓发送准备好的调用。三份准确身份通过、两个仓同时完成不可变与空标签预检后，才以固定媒体类型转送缺失的原始 blob 和原始清单。每仓一次指定摘要的 `PutImage`，结果不明立即停止。按次数和绝对时段受控，传输仅向通过审核且已有效的明确凭据发请求，SDK 单次尝试。仍用平台／租户写入方 216／161 上限和三次 STS、两次独立读取，整批最多 382 次。既有旧 IAM 和发布入口保持。 [发布入口](../ops/releases/first-open-ecr-raw-publication.mjs) · [原始传输与回读](../ops/releases/first-open-ecr-raw-transfer.mjs)
- **独立读取。** 发布端拿不到读取凭据，单独的读取端先核对自己的准确身份，再向两仓各发一次按清单摘要的 `BatchGetImage`。核对返回字节、原摘要和配置描述符。发布和读取端各依赖外层受保护任务的一次性领取门禁，没有默认凭据链和直接脚本执行入口。断网通过 8 项传输回归，涵盖分片、尾段、占用标签、错仓、回读改写和回包丢失。另以实际封存原件和真实 SDK 的内存请求处理器复验 13 次合成请求与两个独立读回，两个仓的预检均发生在任何模拟写入之前。内存测试不代表实际 ECR 接受或实际身份可用。 [定向回归](../tests/t42-first-open-ecr-raw-transfer.test.mjs) · [SDK 内存回执](../outputs/t42-sandbox-release-rehearsal-20261127/protected-entry.verified.json)

| 下一次同批核准项 | 准确缺项和停止条件 |
|---|---|
| ECR 接入和会话 | 本地可调用入口已经就绪。仍须锁定受保护工作流的不可变调用版本、归档交接、已获准的持久一次性领取、两份写入会话及另一独立读取会话、完整发布时间窗。平台仍锁定，单次 Grant 和 Revoke、独立回锁核对另批。GitHub environment 仍由用户本人批准。ECR 接收原始未压缩媒体和分片尾段，以及两个固定摘要的真实回读须现场取证。超出库龄或时限先停止。 |
| 试装依赖 | 既有获准私网来源仍无，实际 RDS TLS、使用者账号和跨库拒绝待证。当前 KMS 及网络只读结果沿用，实际派生权限、准确安装参数和既有消费者仍待核定。不新增隔离验收任务。 |
| 退出与 24 小时到期 | 部分安装候选的离线结果沿用。开窗前须锁定可在绝对截止前完成的真实退出及独立回读时序，明确本批新 RDS、自动备份／最终快照、托管 Secret 和两个镜像的到期处置。现有库、数据、共享密钥和共享镜像层受保护。USD 5、19:30 最迟撤回及 20:00 前独立停费回读保持。 |

**范围及唯一继续点。** 本地源码和冻结归档验证完成。AWS、连库、IAM 或 GitHub 变更、真实发布、安装、撤回和领单均为 0。T4.2 保持**进行中**。唯一继续点是在原清单一次审定受保护运行入口和制品交接、实际会话、既有私网验证来源和到期处置。今晚试装仍暂不开窗。

<a id="t42-shared-trial-a-bound-job"></a>

**2026-11-27 受保护调用与制品交接本地验收（温尼伯）。** 本轮接通已验证的保摘要发布库和原审批门禁所需的本地调用适配。历史 hosted／recovery 固定旧制品及 Docker 推送，继续留档。复用其人工环境、不可变工作流和独立领取原则。 [原保摘要入口](#t42-shared-trial-a-raw-entry) · [历史人工门禁和固定源码](../.github/workflows/platform-image-hosted-publish-job-v2.yml#L14)

- **准确调用。** 入口绑定受审源摘要、审批摘要、仓库 ID、原环境 `techlong-sandbox-deploy`、主分支、调用和复用工作流的不可变 SHA、初次运行及真实运行 ID 与已验证 OIDC 声明。去掉对未来运行 ID 的预填依赖，实际发生的运行 ID 由 GitHub 上下文和声明共同确定。受保护工作流应提供经过验证的身份声明，仍由用户本人在 GitHub environment 批准。使用固定输入域且禁止环境凭据／端点覆盖，缺独立读取端即停在会话和制品实际执行前。 [受保护调用适配](../ops/releases/first-open-ecr-protected-job.mjs)
- **制品交接。** 本地校验经获准传输取得的仓库、原运行、原提交、制品 ID 和官方 ZIP 摘要，再只读取固定名称的两份封存归档，核对实际长度及 SHA-256。运行版不从任意链接取材，也不在适配器内上传制品。受审调用方仍须提供官方已验证的传输元数据和实际归档。 [固定制品校验](../ops/releases/first-open-ecr-protected-handoff.mjs)
- **独立端与持久执行记录。** 发布和读取分别使用准确批准的持久、访问受控且不同的载体，拒绝 GitHub checkout／临时目录回退。两个固定摘要及标签共同决定同一发布的永久槽，改签审批或源摘要也不会重放。原子领取后才发请求，记录经过筛选的事件和身份摘要，失败即停且无复位／清理入口。发布端只持读取调用端口，读取端身份和凭据留在独立作业。 [原子领取与事件白名单](../ops/releases/first-open-ecr-protected-ledger.mjs) · [已验证读取端](../ops/releases/first-open-ecr-protected-job.mjs)
- **离线证据。** 用真实两份封存归档与 AWS SDK 内存传输穿过本地受保护适配，共 13 次合成请求。发布端 34 条记录，读取端 10 条记录。七种拒绝用例包括错误来源摘要、重复 GitHub attempt、运行 ID 与声明不符、错误复用 SHA、临时领取目录、缺独立通道和错制品 ID。消耗后用新审批和源摘要均无法再领取，实际的 15:45 只读回执及上一轮 SDK 回执的摘要保持不变。传输定向回归维持 8 项通过。 [可重放的断网覆盖](../outputs/t42-sandbox-release-rehearsal-20261127/verify-bound-job.mjs) · [脱敏结果](../outputs/t42-sandbox-release-rehearsal-20261127/bound-job.verified.json)

| 实际阶段 | 仍待绑定或批准 |
|---|---|
| 发布 | 两份固定归档的获准实际传输、不可变调用／复用工作流、有效发布时间和实际写入会话。旧发布作业的制品和摘要仍按原范围。平台 Grant／Revoke 和独立回锁另批，租户七项 ECR 操作限制及两仓发布回读的 382 次边界沿用。 |
| 独立读取 | 现有合同依赖先核对读取者，再在每次 `PutImage` 成功后即时独立按摘要回读。现有 GitHub 托管作业之间没有已获准的双向可达通道，事后上传回执会改变停止顺序。仍须有实际读者、经审核的即时通道，以及两端访问受控、可跨次运行保留的载体。任何改为分阶段作业的会话与请求差异须一并另审。 |
| 私网与退出 | 既有获准的 RDS 私网验证源仍缺，实际派生权限、精确安装模板和 20:00 前独立停费时序仍待证。24 小时到期须授权仅本批新建、可证无业务数据的 RDS、自动备份／快照、托管 Secret 与试装镜像；原有对象按原状态。 |

**范围、剩余项及唯一继续点。** 仅完成本地代码和断网接入测试，未生成实际发布凭据或工作流运行。AWS、GitHub、上传、发布、安装、连库、撤回、清理和领单均为 0。此时没有可执行的真实发布或试装批准，T4.2 保持进行中。唯一继续点是在原清单一次审定实际制品传输与不可变工作流、可用会话、独立即时回读通道和持久载体，并锁定既有私网来源与到期处置。

<a id="t42-shared-trial-direct-ecr-preapproval"></a>

**2026-11-28 直发后两小时试装核对（温尼伯）。暂不能批准安装。** 复用本节既定的一次 CloudShell 验证例外、USD 5、两小时和实际退出后获准资源最多 24 小时。已结束的 11 月 27 日窗口、现场事实和旧发布处置范围留作历史。本地核对两仓独立回执、旧两栈 Original、私网和退出候选。重新运行安装、CloudShell、退出与到期渲染器共 **26 项离线测试**，全通过。其结果仍绑定旧窗口及合成数据。 [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-release-trial-bindings-offline.tap) · [两仓回执](#t42-shared-trial-ecr-digests-verified)

| 项目 | 本轮已固定 | 安装决定仍缺 | 证据位置 |
|---|---|---|---|
| I1 · 镜像与栈差异 | 两仓直发的固定清单摘要已独立核对。平台严格 0／0，租户两项例外只限本次 Sandbox。11 月 30 日 13:00:28 CST 为按现行 48 小时口径计算的库龄截止。环境候选历史为平台新增 31 资源／19 输出，Cell 无资源改动、新增 19 输出及改动 3 输出。 | 两栈原件、参数和变更集排他状态已过期。须重新实查并生成准确安装及撤回差异。三个旧 Cell 输出没有 Export，需以具名工作负载或自动化确认消费者。17 项新导出只用于退出阶段验证零引用。 | [双仓回执](#t42-shared-trial-ecr-digests-verified) · [栈差异](../outputs/t42-shared-dedicated-network-local/network-diffs.verified.json) |
| I2 · 执行权限 | 固定 Sandbox `402010193138`、`ca-central-1`、`techlong-sandbox-user` 对应 `techlong-sandbox-dev`。平台保持省略 RoleARN，Cell 保持 `TechlongSandboxFirstAcceptanceCellExecutionRole`。系统服务关联角色曾实见。 | 新窗口需核对有效 CloudFormation 派生权限、Cell 和 CloudShell 生命周期／回退权限、RDS grant 与组织限制。有改 IAM 才可执行的项保持阻塞。旧 IAM 模拟不代替上述证据。 | [实际只读](../outputs/t42-shared-a-approved/execution-result.json) · [绑定核对](#t42-shared-trial-live-binding) |
| I3 · RDS 与两套登录 | 固定 `techlong-sandbox-control-pg16`、PostgreSQL 16.14、db.t4g.micro、20 GiB gp3、私网 TLS 5432。存储密钥候选 `637acceb-4c09-49d5-ac95-7ff8b22069a9` 曾证实启用且模拟允许。拟两套只用于合成试装的登录为 `techlong_control`／`techlong_saas_first_open_reader` 和 `tenant_b723fed4866e0602_db`／`tenant_b723fed4866e0602_role`。 | 现代码要求两登录先存在才可创建来源，而新库还无两登录。建议批准同一个临时 CloudShell 会话增加 **1 次**受限管理员 TLS 引导。仅新实例的 `techlong_control` 上，以受审 SQL 准备准确合成库、两最小登录和库级 CONNECT 隔离，明确拒绝 PUBLIC／越库权限。随后维持原 **3 次**探针，分别正向两次及期望 42501 的跨库拒绝一次。实际 RDS 托管管理员 Secret ARN 及 DbiResourceId 创建后才可绑定，凭据使用不回显的安全交接。本轮不读取值，准确取用动作、SQL 和阶段门禁仍需封存并另批。 | [登录门禁](../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs#L136) · [数据库渲染器](../ops/aws-sandbox/first-open-shared-rds-databases.mjs#L65) |
| I4 · 私网来源、网络与入口 | 同 VPC `vpc-011dab69fff93972b`，一次 `techlong-t42-rds-verify` CloudShell VPC 环境／会话，现有 `subnet-023b1a81311709ed3`。源组零入站，只通过 RDS 目标组 TCP 5432，验证 `verify-full`。已固定区域 CA SHA-256。保留共享 ALB 443／8443、两个专用网关和原主路由。 | 需刷新子网及 NACL／DNS、源组同名占用、证书、Trust Store 和 DNS，确认真实入口和退出路径。环境模板当前会将指定媒体桶读写删加入 Gateway 策略，旧媒体桶无本合成目标的授权绑定。环境试装拟离线收窄至已有镜像层及基线只读，按正式用途保留原媒体路径，需先验证该试装增量。 | [来源回执](../outputs/t42-shared-a-approved/confirmed-boundary-inputs.verified.json) · [Gateway 策略](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L100) |
| I5 · 时间、停费与留存 | 候选温尼伯 **11 月 29 日 08:00–10:00 CST**，**08:20** 停止前向，**08:50** 前提交准确退役，**10:00** 前独立回读 RDS 不存在、ALB／公网 IPv4 及验证来源已释放。沿用 USD 5。封存费率的两小时环境和保守 26 小时存储／Secret 已计部分约 USD 0.239，额外备份、KMS、ECR、流量和税单列。 | 尚无证据证明前向与退役能在这一时序收尾。旧 CloudShell／退役／到期三个门禁均固定旧日期。新窗口需重新绑定并离线验证部分成功的退出。前向最多两个变更集，正常退役最多三个，独占私网附属项到期另限一个，每份一次创建和一次执行，均须另审。两次直发没有本摘要和标签的发布前双不存在证据，拟保留已发布输入并单列 ECR 存储，本试装和到期处置均无这两个删除权限。 | [退役门禁](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L417) · [到期门禁](../ops/aws-sandbox/first-open-shared-trial-expiry.mjs#L146) · [费用](../ops/aws-sandbox/first-open-shared-install-cost.mjs) |

**整批定向只读候选。** 建议温尼伯 **11 月 29 日 07:10–07:25 CST**（13:10–13:25 UTC），同一固定主体，最多 **34** 次。STS 1、两栈 6、VPC 及验证来源 8、证书／Trust Store／公有区及两条 Alias 5、固定 RDS 与 ALB 名称 2、RDS 规格与 KMS 4、Cell 角色与边界 6、两个服务关联角色 2。先通过 STS，条件依赖失败时跳过该支，其余独立项继续。各一次，无重试、翻页、秘密正文或可计费动作。候选只读结束至试装之间预留 35 分钟核对事实和提交审批，仍需各自有效会话。清单 SHA-256 `85396d66b6d64b6eb5601072e9b4e7c4758789323d51b56f84cd5e266bec5931`。 [准确对象、动作与停止点](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-local-review.json)

**该次提请确认的范围。** 当时只有本地回执核对、合成回归及清单更新，AWS 和 GitHub 请求、配置变更、连接、建库、读取 Secret 值、发布、试装及删除均为 0。一次审定同一 CloudShell 的受限合成库引导、两份直发镜像作为既有输入保留，以及新候选时段和上述定向只读范围。该确认仅用于完成现场前提和本地封存，实际管理员取用、连库、资源创建和停费退出按最终准确范围另批。条件不到位不启用候选时段。T4.2 **进行中**。

**2026-11-28 用户确认回执（温尼伯）。** 用户确认 SHA-256 `85396d66b6d64b6eb5601072e9b4e7c4758789323d51b56f84cd5e266bec5931` 所列三项，包含同一 CloudShell 内仅增一次管理员 TLS 引导的拟议边界、保留两份直发镜像、11 月 29 日 **07:10–07:25 CST** 最多 **34** 次只读及 **08:00–10:00 CST** 候选试装时段。确认只读和本地准备，实际管理员凭据、SQL、连库、建资源或退出仍待准确授权。来源批尚未开启。T4.2 **进行中**。 [确认回执](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-local-review.approved.json)

**本地落实与证据。** 同一 CloudShell 在新实例实际身份及另行批准的管理员 Secret ARN／版本、SQL 摘要和操作者匹配后，允许一次独立计数的管理员 TLS 引导。只准备两份合成登录和对应数据库权限，成功且管理员连接已关闭后才允许原三次探针。两套登录仅绑定本次合成对象。SQL SHA-256 `13c02a485b1503fc3f99db9a34aa631dcc13b21c89b7e87bdbdcdccdd2fd2398`，密码走不回显提示。代码不取凭据正文。 [引导 SQL](../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs) · [CloudShell 门禁](../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs)

**环境入口与退出回归。** 精确已确认摘要渲染环境段的 S3 Gateway 只允许固定镜像层与指定基线读取，两个 Gateway 都只关联专用应用路由表。旧环境与正式媒体路径保留。新时钟为 **08:00–10:00 CST**，**08:20** 冻结，**08:50** 停止提交退役。退出和留存须有本轮独立物理回读，未知或部分创建未获证明时冻结。到期处置对两份已发布镜像的删除次数为 **0**。原 24 小时自实际独立退出确认起算。本轮 **42 项** 定向离线测试全过，真实权限和停费耗时仍待现场证据。 [时钟绑定](../ops/aws-sandbox/first-open-shared-trial-timing.mjs) · [测试结果](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-confirmed-offline.tap)

**已批定向只读入口。** 按 `85396d66b6d64b6eb5601072e9b4e7c4758789323d51b56f84cd5e266bec5931` 精确确认，34 项本机 AWS 模型核对通过。只读窗口 **11 月 29 日 07:10–07:25 CST**，实际截止取确认截止与固定会话到期前余量的较早者。先验 STS 身份，一次消费，依赖失败跳过该组，尽量完成独立项。提前执行的断网门禁返回 `PREREAD_OUTSIDE_APPROVED_WINDOW`，未创建执行槽。 [只读入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-shared-trial-direct-ecr-preread.mjs) · [准确请求](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-local-review.json)

**范围、剩余项和唯一下一步。** 本轮 AWS、GitHub、真实数据库连接、凭据取用、创建、试装和撤回均为 0。窗口未开启。当时唯一下一步是在获批窗口内执行这一批定向只读并回填原表。现场有效权限、Cell 旧输出依赖、RDS 及登录的实际绑定、真实退出能力和最终试装动作仍待准确确认。08:00–10:00 仍为候选时段。T4.2 **进行中**，**暂不能批准安装**。

**2026-11-29 开窗前登录检查（温尼伯）。** 在 **06:10:36 CST** 核对到用户刷新后的 `techlong-sandbox-user` 会话，当时有效，到期 **06:23:14 CST**，早于已批 **07:10–07:25 CST** 只读窗口。精确清单和 34 项本机服务模型复核通过。本轮只看固定缓存到期元数据，AWS 请求 **0**，未创建单次执行槽。在 **06:12:06 CST** 再查，刷新已生效，新会话到期 **06:26:40 CST**，仍早于已批开窗。第二次核对亦无 AWS 请求或单次执行槽。用户指出本机时钟差异后，当时 Windows 终端报告 **07:14:45（UTC−05:00）**、UTC **12:14:45**，按 America/Winnipeg 换算 **06:14:45 CST**。桌面工具未能显示任务栏或时间设置页，用户屏幕时钟待确认。已批准只读仍固定 **13:10–13:25 UTC**。原批准及试装候选时间均保留。T4.2 **进行中**，当时仍待在批准窗口内用有效的固定登录执行。 [已批对象和时限](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-local-review.approved.json)

**2026-11-29 定向只读完成。** 用户明确按屏幕时间到 **7:25** 截止执行原最多 **34** 次 AWS 定向只读。仅变更本批时间，沿用原查询对象和单次执行名额。执行证据为 **12:22:32.884–12:23:17.936 UTC**，按用户确认的屏幕时标对应 **07:22:32.884–07:23:17.936**，截止 **12:25:00 UTC**。**34／34** 发送、响应并形成投影，原拟只读时段不再执行。AWS 写入、真实数据库连接、Secret 正文读取、安装及 GitHub 请求均为 **0**。 [时段确认](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-screen-clock.approved.json) · [只读回执](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-preread.result.json) · SHA-256 `60c7c19d79a151a4f04e87ab8c1eca392948c04d72e7935e8bcabc250ccd0067`

| 原清单项目 | 本批已确认 | 仍待确认 |
|---|---|---|
| I1 · 镜像和栈 | 两仓独立镜像回执原样复用。平台与 Cell 均为 UPDATE_COMPLETE、无变更集。两份 Original 原字节摘要继续匹配 `c57316d6…`／`42fc857c…`，各 7 和 12 个资源。 | 按原件渲染准确的阶段差异。三个旧 Cell 输出字段已存在，实际消费者和兼容仍缺具名证据。 |
| I2 · 执行身份 | 固定 Sandbox 身份匹配。平台无堆栈角色，Cell 固定时点的角色、CloudFormation 信任、原内联策略、v1 权限边界符合，未见附加托管策略。RDS 和 ELB 服务关联角色存在。 | 实际 CloudFormation 派生权限、组织限制、CloudShell 生命周期和精确安全组／ENI 撤回权限。 |
| I3 · 私有 RDS | RDS 与共享 ALB 准备用名均未占用。PostgreSQL 16.14 的 db.t4g.micro、gp3 20 GiB 和加密在候选两 AZ 可订购。具名 AWS 管理存储密钥为 Enabled，固定主体 DescribeKey／CreateGrant 模拟允许。 | 实际 RDS grant、管理员 Secret 的归属和固定版本、同源引导权限和两套最小登录仍须按准确资源另审。模拟没有证明组织限制或派生会话下的真实权限。 |
| I4 · 私网入口 | 四个候选 CIDR 均无占用，目标 Gateway 当前为 0，原主路由和 IGW 匹配。源子网使用原主路由，DNS 两项已开启，默认 IPv4 ACL 正反向允许，专用来源安全组名未占用。ACM 已签发，Trust Store Active，公共区匹配。控制台 A Alias 不存在，原买家 A Alias 仍指旧 Cell ALB。 | 实际 CloudShell 私有 ENI、组规则、私有 DNS 和 5432 的 TLS 路径留在获批试装现场回读。原买家 Alias 的回读只证明指向。 |
| I5 · 时段、退出及费用 | 本次只读在 7:25 截止前结束。已确认 USD 5、实际退出后最多 24 小时试装资源留存、两份 ECR 作为既有输入。 | 两小时试装窗口未授权。须单独锁定可用会话、实际阶段权限和准确变更集，证明退出时序以及部分成功时的停点。 |

**只读检查点收尾。** 通过并进入准确模板、实际权限定界和退出条件的本地收口。T4.2 **进行中**，**暂不能批准安装**。

**2026-11-29 平台试装模板现场绑定核对。暂不能批准安装。** 保留已核验的两份 ECR 摘要和 34 次只读回执。以回执重核两座 `Original` 字节、四个候选网段、当前 VPC 子网／路由／网关、证书、Trust Store、KMS 及合成库名。VPC 主 CIDR `172.31.0.0/16` 取自原历史回执，本批 34 项未重读该字段。 [现场绑定核验](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-field-bindings.verified.json) · SHA-256 `21646a4033fb544c4bf0d80c1999d18a97a5c541dad1318a282c99a062673094`

| 原清单 | 本地收口的结果 | 影响安装决定的缺项 |
|---|---|---|
| I1/I4 · 平台模板和网络 | 平台模板预览 SHA-256 `c1edb62d6c7077720eb93d3d5f2e2fc5b10fe77d2c65dc227d6fd9b5e57798f9`，新增 **31 个资源／19 个输出**，对应原来核过的 15 种类型，原资源和参数无差异。平台 `ControllerLease` 和 `HostingExpiresAt` 精确沿用旧值，实际 UPDATE 使用 `UsePreviousValue`，环境段省略 RoleARN。两个 Gateway 只挂新应用路由表，S3 仅读固定镜像层和基线。没有新增 ECS、DNS 或 IAM 资源。 | 真正的变更集需要准确范围另批并独立核对，替换、未知依赖或与预览不同即停止。 |
| I1/I2 · Cell 兼容与执行身份 | 具名的历史依赖 `techlong-sandbox-tenant-9c5ee9e64509dcad` 的停复机入口会从 Cell 接入 `VpcId`、`SubnetIds`、`TaskSecurityGroupId`。只读证明三个输出存在。平台主体、Cell 原角色及边界和两项服务关联角色已经匹配。 | 需要该旧租户当前栈／服务状态及其他已知读取方的明确兼容结论。完整渲染器在缺少消费者证据时继续拒绝渲染 Cell。固定用户的当前策略关联、CloudFormation 的实际派生权限及组织限制仍待证。 |
| I3/I4 · RDS 和 CloudShell | 固定一台私有 16.14、两套合成登录、同一 CloudShell 的 **1 次**管理员 TLS 引导及 **3 次**探针保持原确认。新库、源 SG 名称的现场只读状态可用于候选。 | CloudShell 有效权限和退出能力需要控制台／权限证据，物理 ENI、实际 RDS grant、准确管理员 Secret ARN／版本及 TLS 连接只在另批现场产生。 |
| I5 · 退出及费用 | 静态解绑／解保护预览 SHA-256 `9acb5194b2fc676153c33303d3907500b5f1f4abbc6a104f2045e3f532402cca`，只改本批三个资源并移除四条本批规则。直接退役预览 SHA-256 `6a42fd1dbe4dd4ccbca68b4121e7687d694e991bf6a2d5a6c795972bf4ec334f`，只删本批 RDS、ALB 和应用网络共 17 项。保留原资源及需单独实证处置的私网依赖。 | 现场须先撤销 CloudShell／ENI／5432 授权、验证 Cell 原件或恢复及 17 新导出零引用，之后才可对已确认可用、归属明确的本批 RDS 解保护并退役。部分创建或回包不明仍由原门禁停止，可能有残留计费。独立证实 RDS 不存在、ALB／公网 IPv4 和验证源均释放后才起算 24 小时。USD 5 与已发布镜像保留边界不变。试装及实际退出时段独立审批。 |

**只读补证已集中。** SHA-256 `2dcc68135edbad0524bc85e53fb5d203a88b90b635b46c308430df11bed795a1`，最多 **12 次**。固定身份 STS **1**，只核历史确定的操作者、`Administrators` 群组与现用托管策略 IAM **8**，只核具名旧租户堆栈及固定服务 **3**（两次 CloudFormation、一次条件式 ECS 读取）。前置返回不符只停止受影响分支，禁止重试、翻页及扩大对象。建议自用户准确批准起最多 **5 分钟**，亦受凭据更早到期约束。本地仅核对固定会话确已到期，须在开窗前刷新同一登录。该批只能补当前身份形态和一个已知消费者的事实。本机已核对 12 项 API 模型，7 项只读入口断网回归通过。未批准时执行入口拒绝且未占用单次名额。 [补证回归](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-permission-and-legacy-consumer-offline.tap) · [只读入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-shared-trial-permission-and-legacy-consumer-read.mjs) · [准确查询、上限及依赖](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-permission-and-legacy-consumer.review.json) · [已知消费者源码](../ops/temporary-idle/environment-lifecycle.mjs#L140)

**范围、剩余项与唯一下一步。** 本轮真实回执仅本地读取，渲染实际字段、核对退出差异并验证完整渲染仍拦截无证 Cell。**36 项断网回归通过**。AWS、GitHub、Secret 值、真实数据库连接、安装及退出均为 **0**。当时等待获批上述 12 项定向补证。此记录不授予云写入。T4.2 **进行中**。 [断网测试](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-field-bindings-offline.tap)

**2026-11-29 固定执行人与旧租户补证。** 用户已批准 `2dcc68135edbad0524bc85e53fb5d203a88b90b635b46c308430df11bed795a1`，固定账号、区域、IAM 用户、原查询对象均吻合。实际窗口内 **11 次请求、11 次响应、11 项可用投影**。具名旧租户未列出预期 ECS 服务资源，余下 1 次按前置门禁跳过。该批单次名额已消费。 [补证回执](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-permission-and-legacy-consumer.result.json) · SHA-256 `e96370d063b98bbdbf36cf81288e7e53aa6f61f4730752a4b2f3da07ab658836`

- **执行权限。** 固定 IAM 用户无权限边界、无内联策略，直属 `AWSBillingReadOnlyAccess`，唯一群组为历史同一 `Administrators`。其唯一托管权限为 AWS 管理 `AdministratorAccess` v1，策略投影为无条件允许。已补齐当前身份策略层证据。组织或会话限制、CloudFormation 派生实权、CloudShell 来源与撤回、RDS grant 仍按实际执行条件判断。保持原平台无服务角色，原 Cell 角色不变。

- **已知 Cell 使用方。** `techlong-sandbox-tenant-9c5ee9e64509dcad` 仍为 `UPDATE_COMPLETE`。固定输入为 VPC `vpc-0136b6ba92a72cbf9`、子网 `subnet-05b781276cc988b93`／`subnet-05729abe921410a75`、组 `sg-0df75af0d0661492a`。旧 VPC 与拟装共享 VPC 不同。旧栈共返回 3 个逻辑资源，未列预期 ECS 服务。现有停复机入口仍引用这些旧输出。当前回读不足以证明将 Cell 指向共享网络对恢复操作和其他消费者安全。

**当时的范围、剩余项与下一步。** AWS 写入、Secret 值读取、真实数据库连接、GitHub 和试装均为 **0**。建议将本次两小时试装限定为已核验的平台环境，Cell 保持现有 Original，等待用户确认该范围。确认后才在本地让试装及退出路径接受准确的 Cell 未尝试回执，继续逐项证明新增导出零引用。新试装的准确时段、实际执行／撤回授权和现场用户、安全组、合成库绑定均待单独确认。T4.2 **进行中**，**暂不能批准安装**。

<a id="t42-shared-platform-only-trial"></a>

**2026-11-29 仅平台环境试装范围已确认（温尼伯）。** 两小时试装只涉及平台环境，Cell 维持现有 Original。现场依赖原件回读、未创建任何 Cell 变更集、本轮从未尝试 Cell 写入及 17 项新增导出零引用。范围确认未绑定实际试装时段或云端执行。T4.2 **进行中**，这一范围的本地安装与退出门禁已验证。 [范围确认回执](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-platform-only.confirmed.json) · SHA-256 `ada6d05463f15ed8cc5014bda2e4d0dc25fc33670d6a535e16c4713254ccbf56`

- **I1／I4，平台差异与 Cell。** 渲染只生成一份平台前向变更集候选，固定模板摘要 `c1edb62d6c7077720eb93d3d5f2e2fc5b10fe77d2c65dc227d6fd9b5e57798f9`，新增 **31 项资源、19 项输出、其中 17 项导出**，原参数无差异。仅平台模式仍校验两栈 Original 原字节，拒绝携带 Cell 交接或 Web 安装输入。Cell 无前向或恢复阶段。两份现有 ECR 镜像继续保留。 [候选渲染与退出门禁](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [现场字段与原模板差异](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-field-bindings.verified.json)
- **I2／I3，现场权限和私网验证缺项。** 固定执行人的身份层证据已回填，实际组织限制、CloudFormation 派生权限、CloudShell 创建与退出所需的权限仍待核实。现场需绑定本批实际 RDS 的物理标识、固定管理员 Secret ARN／版本和独立 SQL 授权。原清单限一个私网验证来源、一次管理员 TLS 引导及三次探针。此轮只按合成回执验证逻辑。
- **I5，退出与费用。** 本地复用已核验的两份平台退役模板，依次解绑／解除 RDS 删除保护、退役本批平台资源。冻结后先核对 Cell Original、执行记录零尝试和零变更集，再逐项核对 17 个新导出。每项须有证据摘要、查询完整且零引用。部分成功、回包不明、任一导出仍有引用或回读不全时停止推进，计费残留继续如实登记，按资源归属另审处置。USD 5 上限、开始后第 20 分钟前冻结、第 50 分钟前提交退役、两小时内独立停费核对。只有独立核实本批 RDS 不存在、ALB／公网 IPv4 及验证来源均释放，才开始计算最长 24 小时的留存期。至多一份独占残留物清理变更集需另行准确批准。
- **证据和范围。** 40 项定向断网测试通过，其中新增 4 项以本地实际字段和合成现场回执覆盖仅平台前向、成功退出、Cell 变化／导出证据不全、平台结果不明或部分成功。所有本地结果保持 `installationAuthorized: false`。AWS／GitHub 请求、Secret 值读取、真实数据库连接、安装、撤回和订单领取均为 **0**。测试时钟只用于离线回归。 [断网测试结果](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-platform-only-offline.tap) · [回归入口](../outputs/t42-sandbox-release-rehearsal-20261127/test-shared-trial-platform-only.mjs)

**当时的剩余项与下一步。** 在原清单一次锁定新两小时窗口、平台执行与撤回、私网验证及管理员引导范围，提交审批。实际时段和上述动作仍待批准，原窗口与单次名额按各自历史结果保留。T4.2 **进行中**，**暂不能批准安装**。

<a id="t42-shared-platform-only-window-approval"></a>

**仅平台两小时 Sandbox 试装审查清单。结论为暂不能批准安装。** 固定输入、执行条件和用户确认的候选时段已回填。历史 34 次和 11 次读取结果保留。

**当时用户确认的候选时段。** 2026 年 11 月 29 日按用户本机屏幕显示，**08:05** 开窗，**08:25** 冻结前向，**08:55 前**提交最终退役，**10:05 前**完成独立停费核对。适用原 USD 5 和实际退出后最多 24 小时留存边界。该时段的本机偏移后续以 Get-Date 核对并记入未启动回执。该回执保留截止事实，未封存可执行窗口。 [屏幕时段确认回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/screen-window.confirmed.json) · SHA-256 `6d6fb38391a8c6b9c596dab3eb385f6f20290a9847780c0b9d09835458b12b1d`

| 原试装清单 | 已核实及拟批边界 | 开窗前缺项或现场判定 |
|---|---|---|
| I1 · 平台三份模板、两栈与镜像 | 固定 Sandbox `402010193138`／`ca-central-1` 和原平台栈 `techlong-sandbox-platform-hosting-v1`，按清单锁定的完整栈 ARN。用 `UPDATE`、现有标签不变、`ControllerLease` 和 `HostingExpiresAt` 使用原值，省略 RoleARN。平台前向、解绑解保护、直接退役各最多一次 CreateChangeSet、一次 ExecuteChangeSet。前向增加 31 个资源及 19 个输出（17 项导出），三份模板分别为 23,091／21,592／10,959 字节。Cell 保持 Original，变更集和写入均为零。保留已独立读回的两份 ECR 镜像。试装不启动 Web、ECS 或租户服务。 [模板、差异和导出名](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/materials.verified.json) · [镜像回执](#t42-shared-trial-ecr-digests-verified) | 实际每个变更集须先用独立读回对照准确 ARN、原模板、完整资源差异、无替换和无意外参数变更。只在匹配后执行一次，终态独立核对栈、Original、物理资源和输出。I1 不重跑 PostgreSQL 或镜像发布。 |
| I2 · 身份、执行和只读上限 | 固定 `techlong-sandbox-user` 登录及 `techlong-sandbox-dev` 主体。已核固定 IAM 策略层，保留原平台无堆栈服务角色。拟开窗前最多 **26 次**定向读，仅 STS 1、两栈 6、原 VPC／专用网段／私网来源 9、指定 ACM 和 Trust Store 2、两固定资源名称 2、RDS 规格和 KMS 4、两既有服务关联角色 2。见表后动作约束，旧批次原名额不复用。 [身份层回执](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-permission-and-legacy-consumer.result.json) | 待落实覆盖整个窗口的会话和实际执行路径。现有只读程序、渲染器和本地试装确认回执均无安装授权。新执行范围须绑定精确请求、单次尝试记录与独立读回，验证 CloudFormation 派生权限、组织限制和 CloudShell 撤回权限。需要扩 IAM 或新角色时暂停。 |
| I3 · RDS 与管理员引导 | 只试装 `techlong-sandbox-control-pg16`，私有 PostgreSQL 16.14／db.t4g.micro／20 GiB gp3，存储加密候选为 `637acceb-4c09-49d5-ac95-7ff8b22069a9`。在同一会话最多 **1 次**独立计数的管理员 TLS 引导，SQL 摘要 `13c02a485b1503fc3f99db9a34aa631dcc13b21c89b7e87bdbdcdccdd2fd2398`。成功并关连接后，最多 **3 次**探针。用 `techlong_saas_first_open_reader` 连 `techlong_control`、用 `tenant_b723fed4866e0602_role` 连 `tenant_b723fed4866e0602_db`，前两次各自通过库名、登录角色、证书及 TLS 核对。该合成租户登录连控制库须明确拒绝 CONNECT（SQLSTATE 42501）。 [固定引导](../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs) | 获批创建后独立绑定 RDS ARN、`DbiResourceId`、私有 DNS 端点和目标组。按该实例的托管 Secret ARN 拟一次定向 DescribeSecret 确认有效版本，管理员操作按准确 ARN／VersionId 和该 SQL 单独授权。只在获准时允许同一操作者最多一次固定版本取用，凭据通过不回显方式交接。管理员授权缺失时不建临时源组。引导部分提交或结果未知时不重跑，保留回执并走已批准的退出。 |
| I4 · 网络与私网来源 | 原 VPC `vpc-011dab69fff93972b`、主路由和在用子网保留。新增两应用公网、两 RDS 私网子网，两 Gateway 只关联专用路由表。共享 ALB `techlong-sandbox-shared-v1` 配 443／8443，买家公网入口和 DNS 写入均为零。主动连通仅使用原例外：在既有 `subnet-023b1a81311709ed3` 新建一个 `techlong-t42-rds-verify` CloudShell VPC 环境和一个会话。仅一个临时源 SG，建组、撤默认出站、授权目标 RDS TCP 5432 出站、授权目标组从源组 TCP 5432 入站，各最多一次。发布的区域 CA 已固定，要求 `sslmode=verify-full`。 [网络模板](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/01-platform-forward.template.json) · [来源和退出门禁](../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs) | 独立核对实际环境、非公网 ENI、源／目标安全组和精确规则。按顺序关闭会话、撤目标入站、删环境、独立确认 ENI 已释放，再删源组，各动作最多一次。正确私网连通和拒绝结果均以现场回读记录。错来源、错端点、超时、密码错误、缺库或未知结果均不能算通过。 |
| I5 · 两小时、预算和退出 | 用户本机屏幕 11 月 29 日 **08:05** 起算。**08:25** 冻结前向，停止所有验证连接和新增操作，**08:55 前**提交最终退役，**10:05 前**独立核对停费。新增合计上限 **USD 5**，沿用已封存约 USD 0.239 的已计部分，额外 KMS、ECR、流量、备份和税按实际费用。退役前验证 CloudShell、ENI、临时规则与组已退出，Cell Original 未变、零尝试、无变更集，逐项对 17 个准确导出执行一次完整 `ListImports` 并确认零引用。只对已证明为本批独占、可用且无连接的新 RDS 解除删除保护，退役时跳过最终快照并删除本批自动备份。托管 Secret 由 RDS 随库管理。 [退出模板](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/03-platform-direct-retirement.template.json) · [到期门禁](../ops/aws-sandbox/first-open-shared-trial-expiry.mjs) | 独立确认准确 RDS 不存在、ALB／公网 IPv4 和验证来源均已释放后，才起算获准资源最多 **24 小时**。直接退役保留 10 项本批私网附件及关闭的应用组。已离线锁定只调整这 10 项 `DeletionPolicy` 的替代退役模板。只有实际归属、物理 ID 和零其他引用独立核对通过才可选用。物理清理另按同一批实际对象批准，最多一份平台变更集。旧库、共享密钥、已有镜像和业务资料不处置。未知／部分成功停在最后确认证据，记录可能继续计费的物理对象。 |

**现行核验分工。** I3–I5 的历史行以上述原窗口为准。现场 RDS 由用户本人核验。 [当前交接](#t42-shared-trial-user-rds-verification) · [同一 CloudShell 历史补件](#t42-shared-trial-same-cloudshell-withdrawal-review)

**拟议只读对象和停止点。** 第 6.1 节 [原 34 项清单](../outputs/t42-sandbox-release-rehearsal-20261127/shared-trial-direct-ecr-local-review.json)中复用固定 STS、两栈三项（DescribeStacks、GetTemplate Original 和完整 ListChangeSets）、VPC／来源八项、ACM 和 Trust Store、固定名称、RDS／KMS、两服务关联角色的准确选择器。另拟一次 `DescribeVpcs(vpc-011dab69fff93972b)` 确认历史投影中的主 CIDR。三个 DNS 读取和六个 Cell IAM 读取退出本轮。仅刷新适用的过期动态事实，固定身份和起始防冲突必须匹配。身份错立即停，分支先决不符则不推进该分支。遇到多页且本批未封存分页额度、未知提交或新对象均停在准确已读位置。原 26 次拟议取证额度与 17 项退出零引用针对不同对象。开窗内阶段读上限和超时已合入下方同一执行清单。

**当时的开窗要求。** 屏幕候选已确认。现场时钟及有效会话待核对。已选用固定 CLI 请求和控制台私网来源的人工执行路径，须按下方清单确认实际执行与撤回权限并独立核对归属。管理员实际 Secret 版本及其独立授权只在新 RDS 创建后产生。若这一步无法在前向时限内完成，就停止验证并进入已批准退出。完整正反向连通和真实独立停费回读留在现场验收，本文的本地证据不能代替。 [现有时钟门禁](../ops/aws-sandbox/first-open-shared-trial-timing.mjs) · [已确认的范围](#t42-shared-platform-only-trial)

**上轮完成与实际范围。** 已按固定摘要重新生成三份可内联的模板原字节，核对 17 个导出、10 个保留逻辑项、SQL 和 CA，复跑 **18 项**断网回归全部通过。材料验收记录 SHA-256 `a9133198cadef1bd46d3634fff7e09dac78c2d743474753de9361a157dbc6ac1` 仅为本地留证。AWS／GitHub 请求、数据库连接、Secret 取用、云端创建、试装和退出均为 **0**。 [模板留证](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/materials.verified.json) · [测试回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/materials-offline.tap)

**此前时段确认范围。** 锁定本机屏幕时段并离线复算 +20／+50／+120 分钟，最终退役提交后至硬截止留 70 分钟。会话、真实执行、管理员引导和撤回授权均待按准确范围确认。排程、单次执行槽消费、AWS／GitHub 请求、数据库连接和实际试装均为 **0**。

<a id="t42-shared-platform-only-execution-review"></a>

**仅平台条件式执行与撤回范围已获批，本批未启动。** 清单 SHA-256 `f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5`。对应 Sandbox `402010193138`、`ca-central-1`、原平台栈、固定操作者。Cell 写入、IAM 变更、ECR 删除、订单领取均为零。用户本机屏幕仍以 **11 月 29 日 08:05–10:05** 为候选。获批并核完实际时钟与权限之前，保持原停费状态。 [逐请求清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json)

| 范围 | 本批拟批上限及核对 |
|---|---|
| 开窗前只读 | **最多 26 次**，逐项使用封存选择器。现行固定会话未证明覆盖硬截止。只允许匹配同一 `techlong-sandbox-user`／`techlong-sandbox-dev` 的 CLI 和控制台身份。按既有权限核对 CloudFormation 派生动作、CloudShell 和安全组／ENI 撤回。实际权限缺失或需要扩 IAM 时禁止推进。 |
| 平台执行和现场独立回读 | 同一平台栈最多 **3 次 CreateChangeSet、3 次 ExecuteChangeSet**，每阶段各一次。条件退役与直接退役共用第三个名额。现场标准读 **最多 129 次**（平台各阶段 77、Cell Original 等 3、17 项导出各一次、失败事件 1、RDS／ALB／私网来源和 Secret 元数据 31）。只在可能选用条件退役时加 **最多 7 次**专用附件检查。每次 CLI 单次尝试，禁止自动分页和重试，连接 5 秒、读取 15 秒、进程 20 秒上限并受各阶段硬截止约束。精确变更集与平台原状态先独立比对；执行后按实际物理对象回读。 |
| 私网和合成库 | 本批临时安全组最多 **6 次** AWS 写入，包含创建、删默认出站、加两向准确规则及撤准确入站、删组。CloudShell 控制台 **4 个动作**，一个环境和会话各创建／关闭或删除一次，独立确认受管 ENI 已释放。只从该源访问指定私有 RDS TCP 5432。RDS 托管管理员 Secret 先按实际 ARN 查版本元数据一次。读一次值、一次管理员 TLS 和固定 SQL 仍须按准确新 ARN／VersionId 另行批准，之后才运行三次合成探针。缺授权时不建临时源组。 |
| 退出与留存 | **08:25** 冻结前向，**08:55 前**提交最终 `ExecuteChangeSet`，**10:05 前**独立确认本批 RDS、ALB、关联公网 IPv4 和验证来源均已释放。回读未到或结果不明时保留最后确认点，暂停后续写，不重发。退出后另有 **3 次**只读核对准确托管 Secret、自动备份和快照。替代退役模板已锁定，只在十个附件的实际物理归属和零其他消费者均证实后择一使用。物理清理最多另一份平台变更集，按同一组已知物理 ID 另批，须在独立退出起 **24 小时**内完成，并独立回读实际缺失。直接退役后的保留策略无法通过这份清理模板绕过。USD 5 上限。 |

**完成与实际范围。** 按原清单核对固定调用、分段和上限，验证条件退役只改 10 项删除策略，且可选清理逐字节返回平台 Original。40 项定向断网回归通过，另核对本机 CLI 模型。computer-use 技能未取得可读取的 Windows 时间窗口，实际屏幕与执行入口的时钟映射仍未封存，未用终端时间代填。AWS／GitHub 请求、连库、Secret 取值、执行槽消费、实际安装及排程均为 **0**。 [条件退役证据](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/conditional-retirement.verified.json) · [断网测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-review-offline.tap)

**用户批准及未启动回执。** 用户明确批准 `f591e9410858067b50b73be889458d4b0e1b3340e7759638f8791829cb9c4cf5` 并指定 PowerShell `Get-Date` 为本机时间来源。收到批准后首次核对为本机 **11 月 29 日 08:11:36.831**（设备偏移 UTC−05:00）。候选预检只允许于 **08:05 前**执行，首次核对已超过该截止。已离线核对固定的 `techlong-sandbox-user` 登录缓存，实际到期为本机 **07:54:14**，既已过期，也未覆盖 **10:05**。有效的 CLI／控制台会话及现场执行和完整撤回权限仍待验证。 [批准与未启动回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.approved-not-started.json) · SHA-256 `ae42572c0743418f73d2e8b59d56ea1a8a7cb2ec3a1dc818c4afa472213b435c`

**实际范围。** 清单原字节与屏幕时段回执保留。26 次只读发送 **0**，单次执行名额未消费。AWS 写入、Secret 取值、真库连接、试装、撤回和排程均为 **0**。本批无试装资源和退出事件。旧窗口不顺延。

**当时的下一步。** 重新确认试装及开窗前只读窗口，并在开窗前核对同一登录覆盖硬截止与撤回权限。

<a id="t42-shared-platform-only-0830-session-check"></a>

**候选改为本机 08:30–10:30，固定登录预检未通过。** 用户将时段改为 11 月 29 日 **08:30–10:30**，指定本机 PowerShell `Get-Date`，沿用已批准的请求对象、次数及退役条件。新时段 **08:30 前**完成开窗预检，**08:50** 冻结前向，**09:20 前**提交最终退役，**10:30 前**完成独立停费回读。原 08:05 批次及回执保留。

**完成项和证据。** 本机 `Get-Date` 首次核对为 **08:15:10.703**（设备偏移 UTC−05:00）。固定 `techlong-sandbox-user` 缓存确已刷新，有效期由本机 **07:54:14** 更新至 **08:29:27**。新会话在开窗前 33 秒到期，且比停费硬截止短 2 小时 33 秒。当前传输使用单份固定缓存会话，原范围未包括窗口内续签。 [新时段及未启动回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-0830.approved-not-started.json) · SHA-256 `2e025e1acafc856f901fe4df5358f20fe6eb8986144deea5924e788bacf3c504`

**实际范围。** 保留原清单字节及批准，只登记用户确认的新时段。固定登录覆盖门槛未通过，开窗前 26 次只读实际发送 **0**，AWS 写入、真实数据库连接、Secret 取值、云端安装和自动排程均为 **0**，单次执行名额未消费。

**当时的下一步。** 先确认同一固定登录及控制台会话覆盖试装、独立回读和撤回硬截止，再做获批的开窗前预检。若在 08:30 前仍无覆盖，候选不启动。

<a id="t42-shared-platform-only-profile-continuation"></a>

**仅平台原生 profile 续期，现场核对一次待批。** 延续 Sandbox `402010193138`、`ca-central-1`、`techlong-sandbox-user` 固定 profile 和 `techlong-sandbox-dev` 的 ARN、稳定用户 ID。执行入口将 `login_session` 锁到原 ARN，直接使用 `--profile techlong-sandbox-user`，清除凭据与端点环境覆盖。凭据由原生 CLI 更新，日志只用代次和到期判断，不保存访问凭据。原清单及两次未启动回执原字节保留。 [原生传输](../ops/aws-sandbox/first-open-shared-trial-profile-cli.mjs) · [执行入口](../ops/aws-sandbox/first-open-shared-trial-profile-execution.mjs)

| 待批核对 | 对象、上限与停点 |
|---|---|
| CLI 续期覆盖 10:30 | 在开窗前用本机 `Get-Date` 核对时钟、同一原生登录的持续期限和互斥使用缓存，观察一次真实换代，并用 STS 验证换代后 Account／ARN／UserId。跨出批准窗口、权限不足、短凭据无法续期、身份不符或无法证明持续到硬截止时停止。拟批准原生 Sign-In `CreateOAuth2Token` 的刷新请求，**预检最多一次检查点，现场最多 16 次**。每检查点预留最多一次认证交换和一次 STS，共 2 个读取额度。原生内部是否符合单次交换仍须现场确认。 |
| 保留调用上限与撤回 | 预检 **26**、现场标准 **129**、附件 **7**、退出后元数据 **3** 上限均沿用。预检最多 24 次其他读取，须复用适用且仍有效的一项原证据，否则不缺项推进。现场最多 32 个续期／STS 额度只从可选轮询扣除。平台最多 3 次创建和 3 次执行，临时安全组最多 6 次写入。Cell Original、17 个导出的逐项零引用、离线已验证的退役门禁和独立停费回读保留。错代次、写入结果不明或超限时停在最后确认点，不重放。管理员取用及物理残留清理仍按实际对象另批。 |
| 控制台独立核对 | 开窗前一次现有浏览器控制台核对同一 Sandbox 账号、操作者和区域，独立证明会话及 CloudShell、临时规则、受管 ENI 的撤回能力覆盖硬截止。CLI 续期未提供浏览器续期证明。此检查只保留去敏身份、时间、覆盖及权限证据。CloudShell 环境和会话各一个的范围及最多四个动作上限保持。 |

**证据、实际范围与阻塞。** 53 项断网测试通过，其中 13 项新增测试覆盖 profile 锁定、续期后精确身份、上限、截止、一次性名额和撤回门禁。真实 CLI 续期、浏览器会话覆盖、AWS 请求、写入、真实数据库连接、Secret 取用和试装均为 **0**。材料生成后本机 PowerShell `Get-Date` 为 **11 月 29 日 08:30:41.169**（设备偏移 UTC−05:00），已过原候选预检截止。原两小时试装未启动。附表仍明确列出 10:30 覆盖所需的条件，旧时段不顺延。 [断网回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/profile-continuation-offline.tap) · [一次待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/profile-continuation.review.json) · SHA-256 `a5475daa8062869c6fe104601d70d106cc6872209315f2774798641493e9b9ed`

**当时的下一步。** 合批审定原生 profile 续期与控制台会话核对，并绑定新试装窗口后再做开窗前预检。

<a id="t42-shared-platform-only-profile-0835-result"></a>

**08:35 新窗口获批，真实续期和身份核对通过，试装未启动。** 用户批准 `a5475daa8062869c6fe104601d70d106cc6872209315f2774798641493e9b9ed`，使用 11 月 29 日本机 PowerShell `Get-Date` **08:35–10:35**，沿用原 Sandbox 和动作范围。08:35 前完成预检，08:55 冻结前向，09:25 前提交退役，10:35 前独立核对停费。首次本机时钟 **08:33:57.936**（设备 UTC−05:00）。 [开窗结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/profile-continuation-0835.preflight-closed.json) · SHA-256 `df6fd81ab113368ce71fe4b4f763e6b5c1cb9eb0163fe852dc353b5caa3fde9e`

| 核对 | 实际结果及范围 |
|---|---|
| CLI 真实续期及身份 | 本机 **08:34:34.590** 前完成一个原生 profile 检查点。缓存代次确实变化。STS 精确匹配 `402010193138`、`arn:aws:iam::402010193138:user/techlong-sandbox-dev` 和稳定用户 ID `AIDAV3GNMXTZEO7SHLC2X`。短凭据到期由本机 08:29:27 更新为 **08:49:34**。 [真实身份回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/profile-continuation-0835-identity.result.json) · SHA-256 `37b61ea2481aef7a1f196b1979ac6d548b35c985c840d7c58ac7b47ce8a0dfad` |
| CLI 与控制台覆盖 | 08:34:51.398 核到本地缓存存在可续期登录，但没有给出底层登录的总有效截止。一次成功换代仅证明当次，尚不能确认持续到 **10:35**。浏览器控制台的同身份、会话有效期和 CloudShell／临时安全组／ENI 撤回权限未取得独立回执。两项连续覆盖均未通过。 |
| 截止与实际调用 | 按一次 STS 和一次原生认证交换预留，计入原 26 次预检的 **2 个额度**。原生 CLI 内部交换未单独计数。其余 24 个预检额度未调用。PowerShell `Get-Date` **08:35:06.559** 已过预检截止。身份检查点名额已消费，平台实际执行名额未消费。AWS 资源写入、CloudShell 动作、数据库连接、Secret 取值、试装及排程均为 **0**。旧窗口不顺延。 |

**当时的下一步。** 集中补齐 CLI 与控制台覆盖停费硬截止的独立证据和撤回权限，材料齐后再定试装窗口。本批真实同一身份回执可引用。

<a id="t42-shared-platform-only-session-coverage-review"></a>

**会话覆盖及撤回权限的定向只读取证，暂不能批准安装。** 本轮把 CLI 正常续期与剩余登录时长分开。保留 08:35 真实同身份回执，使用一次最多 **10 分钟**的独立取证窗口，待批读取最多 **15 次**，另预留初次身份核验原生续期最多 **1 次**。这批只补证，原试装上限与历史未启动回执保持。 [逐请求及停止条件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.review.json) · SHA-256 `ce7486afa1d31c5dca15db0662ffef5711cb0b3e0c2e43f2ac040bd06364e891`

| 缺项 | 一次拟批核对及独立通过条件 |
|---|---|
| CLI 留存登录持续期 | 固定同一 Sandbox `techlong-sandbox-user`，先一次 STS 核对账号／ARN／稳定用户 ID。用已验续期事件的窄时间段，在加拿大中部查询一次 `CreateOAuth2Token`，限 13:34:30–13:34:38 UTC，匹配固定 IAM 主体、CLI 公开客户端、成功的授权类型和唯一会话 ARN。只对该准确 ARN 查询一次 `GetSession`，收集当前状态、签发时间和服务端 `expiresAt`。若没有唯一事件、本机登录已换为另一个底层会话、出现跨区域或被拒绝，记录缺证并停该分支。AWS 新模型提供了会话元数据路径，无需读取或传送刷新令牌。 [Sign-In 会话管理](https://docs.aws.amazon.com/signin/latest/userguide/oauth-sign-in-session-management.html) · [GetSession](https://docs.aws.amazon.com/signin/latest/APIReference/API_GetSession.html) |
| 浏览器控制台持续期 | 已看到一个加拿大中部 IAM Identity Center 标签页，未进入账号页面、未取会话信息。独立核对浏览器是否以同一直接 IAM 用户进入 Sandbox、当前区域和实际有效时限。优先取 AWS 可见的会话到期。若界面未提供，并且用户在准确的加拿大中部端点重新登录，可对该本机 `Get-Date` 登录时刻前后各 10 秒最多查一次 `ConsoleLogin`，确认同账号、ARN、稳定用户 ID、成功登录和未切换角色。默认时长只在能确认其适用、无较短时限时推算可用时段，明确标为推算。无可靠证据仍判未通过。 [CloudTrail 登录记录](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-aws-console-sign-in-events.html) · [控制台时长规则](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_switch-role-console.html#role-sessions) |
| 撤回权限 | 对固定 IAM 用户查询一次 `GetContextKeysForPrincipalPolicy`、账户状态一次 `DescribeOrganization`，加九组定向 `SimulatePrincipalPolicy`。覆盖 CloudShell 环境与会话、准确 VPC／子网、临时 SG 及目标入站规则、CloudShell 代办 ENI 清理，以及原平台栈变更集控制。模拟资源的 ID 均为明示夹具。仅在身份、上下文、适用的组织限制和实际有效撤回依据都齐备时通过。权限模拟通过不能单独证明真实撤回，受管 ENI 不在现行直接删除权限内。 [CloudShell VPC 权限](https://docs.aws.amazon.com/cloudshell/latest/userguide/aws-cloudshell-vpc-permissions-1.html) · [IAM 模拟边界](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_testing-policies.html) |

**本轮验证和实际范围。** 本机 AWS CLI 2.36.19 自带模型无 `GetSession`。已固定公开 Botocore 提交 `56fba55e9b185fdd21ecdcab60d582cc3df29f7c` 的两份模型，通过单进程 `AWS_DATA_PATH` 加载。首次未签名模拟中原模型忽略了命令行端点覆盖，工具报告无法连接公网 Sign-In 端点。复验改用仅回环的端点规则，真实本机 CLI 正确序列化 `GetSession` 并解析合成到期时间。系统 CLI 和配置未改，签名的账户请求、云写入、CloudShell 动作、真实连库和试装均为 **0**。仍需取证批准，且现有回环证据未验证服务端实际权限或会话可见性。 [模型本机验证](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/coverage-source/signin-model.verified.json) · SHA-256 `2c8f8f36fb39bcc0d49587315bdf7d449b9ba042ae2adcf7e58102523f4e99aa`

**当时的下一步。** 审定同一 Sandbox 的会话覆盖及撤回权限定向取证，核验通过后再定试装窗口。

<a id="t42-shared-platform-only-session-coverage-result"></a>

**会话覆盖只读取证已执行，控制台覆盖仍待证。** 用户批准清单 `ce7486afa1d31c5dca15db0662ffef5711cb0b3e0c2e43f2ac040bd06364e891`。本机 PowerShell `Get-Date` 核查后绑定独立 10 分钟窗口，11 月 29 日 **08:50:51.775–09:00:51.775**。实际请求在 **08:53:34.654–08:53:56.121**；**14／15 次定向请求**，另有一次原生 CLI 凭据换代并计入已批认证预留。只读批次名额已消费。试装窗口及试装写入名额均未使用。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.approved.json) · SHA-256 `75f9baf9562cdebc14858cb8fa9b918fce179bf51515d2ff8bec9cd2814df406` · [证据结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.result.json) · SHA-256 `9d6922943033653d640712593275756af1f4ae258ae14941464c1958ddb01a94`

| 核验项 | 本批实际结果 |
|---|---|
| CLI 登录会话 | 同一 `techlong-sandbox-user` 原生续期后，STS 再次精确匹配 Sandbox 账号、ARN、稳定用户 ID。CloudTrail 仅匹配一条 08:34 的成功续期记录，据其准确 ARN 以固定的官方补充模型查询 `GetSession`。结果为同一主体的 `ACTIVE`、`CLI`、`ca-central-1`，服务端到期 **11 月 29 日本机 19:08:14（11 月 30 日 00:08:14 UTC）**。这个时限用于同一登录后续窗口判断，重登或会话变化须重新绑定。 [会话字段语义](https://docs.aws.amazon.com/signin/latest/APIReference/API_GetSession.html) |
| 撤回权限依据 | `GetContextKeysForPrincipalPolicy` 为空，`DescribeOrganization` 返回明确的 `AWSOrganizationsNotInUseException`。九组权限模拟共 **29 个动作**，动作层均 `allowed`、无缺失上下文；CloudShell 删除环境、经 CloudShell 代办的 ENI 清理、临时组和入站撤回以及准确平台栈变更集操作均有适用资源允许。附带组合中 VPC 对组变更／删除和合成变更集 ARN 对栈操作为隐式拒绝，按 AWS 资源类型核对后保留原样。未来实际资源、浏览器同一身份和有效撤回、独立 ENI／组／规则回读仍按活动门禁确认。 [EC2 资源类型](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ec2.html) · [CloudFormation 资源类型](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudformation.html) |
| 控制台登录范围 | 没有可绑定的新鲜直接 IAM 浏览器登录事件及准确时间，`ConsoleLogin` 查询按条件跳过，未证明浏览器覆盖硬截止。CLI 到期不能代替浏览器。 |

**当时的范围与下一步。** 仅执行已批定向读取。没有读取 Secret 值、创建 CloudShell、启动 ECS、连接数据库或写入 AWS 资源。核对同一 Sandbox 直接 IAM 用户的控制台会话和现场撤回前提，齐备后再定试装窗口。

<a id="t42-shared-platform-only-direct-console-observation"></a>

**浏览器直接 IAM 身份已核，实际会话期限仍待证。** 用户表示刚以 `techlong-sandbox-dev` 直接登录 `402010193138`，区域 `ca-central-1`。收到后首次本机 PowerShell `Get-Date` 为 **11 月 29 日 09:00:17.124**。Edge 恢复可读后，以已保留的 Console Home 标签和账号菜单核实 **IAM user `techlong-sandbox-dev`、账号 `402010193138`、Canada (Central)**，未处于切换角色状态。观察结束后的 `Get-Date` 为 **09:03:37.169**（设备 UTC−05:00）。会话在观察时有效，菜单未显示签发或到期时间。浏览器显示的同账号同 IAM 用户与前批签名回执的 ARN／稳定用户 ID 一致。 [观察回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-observation.json) · SHA-256 `5c0a0f69a10b8c73921212f0cca9449fbea76f5c3a9280b3d88daa3999ecebcd`

| 核对项 | 已确认及保留门禁 |
|---|---|
| CLI 与控制台 | 浏览器可用及身份已现场确认。登录完成时刻和准确到期仍无提供者证据，当前浏览器的覆盖期限待证。CLI 的服务端会话到期 **19:08:14** 仍以已核 `GetSession` 回执为准。 |
| 撤回权限 | 复核前批签名的九组、29 个动作，适用资源授权模拟允许且无缺失上下文，组织状态 `NOT_IN_USE`。适用的 CloudShell 生命周期、临时安全组／规则、受管 ENI 和平台栈操作保留该证据。实际撤回仍必须绑定本批未来真实 ID，对准确会话关闭及环境、ENI、临时组、目标入站规则的消失独立回读。 |
| 单次待批证据 | 如需补证此次登录时刻，只向 `ca-central-1` 发一次 `cloudtrail:LookupEvents`，仅限 `ConsoleLogin`。采用前批结束到用户说明刚登录后首次本机读时钟的候选带 **08:53:56–09:00:17**；只保留唯一同主体成功事件的时间、区域和去敏身份。若无唯一事件、需查其他区域或实际适用期限仍不明，记录缺证。批准后最多 5 分钟，预留最多一次原生认证，不分页或重试。登录事件只核签发事实，覆盖还按实际适用时限判断。 [单次取证清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-event.review.json) · SHA-256 `f293aee5c21abd94c59c1d38c70b70039fbd7021c496791282343d0dce8bc018` |

**当时的范围与下一步。** 本轮只观察保留的浏览器和复核本地签名回执，未发起签名 CLI 调用、CloudTrail 查询、真实数据库连接、CloudShell 动作、AWS 资源写入或试装。审定一次准确的 ConsoleLogin 只读核对，确认控制台覆盖后再定试装窗口。

<a id="t42-shared-platform-only-direct-console-event-result"></a>

**加拿大中部单次 ConsoleLogin 已执行，登录时刻仍待证。** 用户明确批准清单 `f293aee5c21abd94c59c1d38c70b70039fbd7021c496791282343d0dce8bc018`。以本机 PowerShell `Get-Date` 锁定 11 月 29 日 **09:06:22.440–09:11:22.440** 的五分钟只读窗口（设备 UTC−05:00）。实际请求为本机 **09:07:18.943–09:07:21.581**。仅向 `ca-central-1` 的 CloudTrail 请求一次 `ConsoleLogin`，事件候选时间按原清单为本机 **08:53:56–09:00:17**。返回完整一页 **0 条**，匹配数 **0**。单次名额已消费。 [审批回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-event.approved.json) · SHA-256 `a6dc0f7a653c81822ab3df46f62cb4a60817a712d0539cbde23ebbf9ca53816d` · [尝试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-event.attempt.json) · SHA-256 `0c7d223c26d920144af0cf85b2563c26519964cc08f79a18273af5d6f4b8793c` · [实际结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-event.result.json) · SHA-256 `3171154634fcd29b48aed7018cf6888831ce4fed23c9506aa77e40bca81701f1`

| 核对项 | 结果与范围 |
|---|---|
| 登录时刻与控制台期限 | 所批区域和事件时间内未返回登录事件，无法核对实际签发时刻并推算控制台覆盖期限。原浏览器直接 IAM 用户、账号、区域和观察时会话有效的回执仍适用。 |
| 账户范围与副作用 | 实际签名只读 **1 次**，观察到一次原生短凭据换代。零重试、分页、其他区域读取、资源写入、CloudShell 动作、数据库连接及试装。CLI 服务端会话期限 **19:08:14** 沿用，撤回权限模拟结果不变，独立现场撤回证据仍按原门禁。 |

**当时的下一步。** 取得控制台会话签发与适用期限的独立证据，确认覆盖后再定试装窗口。原一次查询不可重放，跨区域或扩展事件时间范围须另行准确确认。T4.2 保持 **进行中**，本轮不开试装。

<a id="t42-shared-platform-only-regional-console-login-review"></a>

**当前检查点｜固定区域的直接 IAM 登录与覆盖取证。** 本机 Edge 历史显示 11 月 29 日 **08:58** 访问加拿大中部 Console Home。既有观察回执已确认账号、直接 IAM 用户及页面区域，浏览历史未提供与该次会话相绑定的认证入口或签发时间。原加拿大中部单次查空及原 CLI 和撤回权限回执继续适用。AWS 将区域 IAM 登录事件记在实际认证入口所属区域。控制台首页的区域只能确认页面位置。 [登录入口规则](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_users_sign-in.html) · [CloudTrail 记账区域](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-aws-console-sign-in-events.html)

| 核对项 | 完成项、范围与缺项 |
|---|---|
| 新会话 | 请本人在独立 InPrivate 窗口用 `techlong-sandbox-dev` 直接登录 Sandbox `402010193138`，从账号专用入口请求 `ca-central-1`。已有窗口保留。打开入口前及确认新控制台后各运行本机 PowerShell `Get-Date -Format o`，回报两条时间和认证主机名。预期认证主机为 `ca-central-1.signin.aws.amazon.com`。只记录主机名、账号、用户、区域和时刻。 [加拿大中部登录入口](https://402010193138.signin.aws.amazon.com/console?region=ca-central-1) |
| 一次只读待批 | 用 `techlong-sandbox-user`，仅在 `ca-central-1` 查 `cloudtrail:LookupEvents`／`ConsoleLogin` **最多一次**。事件时间由上列两条本机记录限定，按秒向外取整。查询窗至多五分钟，待明确批准且留出事件入库时间后使用，无重试、分页或跨区域，允许 AWS CLI 原生短凭据换代至多一次。仅接受精确 IAM 主体、账号、区域、时间及成功状态一致的唯一事件，若返回认证主机也须吻合。未找到或无法唯一匹配即停。 |
| 控制台与撤回 | 事件用于核实登录时刻。AWS 文档给出直接 IAM 控制台默认 **12 小时**。有可核的适用期限时按该证据计算覆盖，仅按默认值推算时登记为估算并注明适用条件。CLI 到期仍为本机 **19:08:14**，原撤回权限模拟仍适用，实际撤回的独立回读按原门禁。 [IAM 控制台会话期限](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_switch-role-console.html#role-sessions) |
| 本轮范围 | 已完成本机浏览历史核对和公开文档核对。新增登录、签名 AWS 请求、资源写入、CloudShell、数据库连接及试装均为 **0**。 [合并取证清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-regional-login.review.json) · SHA-256 `8dd1c6a40b80ff5110ba752242b3232b2c5775d28994df92a529feefc31c9f26` |

**当时的下一步。** 本人完成一次加拿大中部直接 IAM 登录，提供上述本机时间与认证主机，并可一并批准同范围单次读取。核实控制台覆盖后再定试装窗口。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-regional-console-login-approved"></a>

**本机事件时间已锁定，单次只读已获批。** 用户提供本机 PowerShell 时间 **09:22:23.2375336–09:23:14.0464209**（11 月 29 日，UTC−05:00），并批准仅查这段内的加拿大中部 `ConsoleLogin` 一次。用户报告的 `ca-central-1.console.aws.amazon.com` 是控制台页面主机。实际认证入口待事件证据核对。API 边界向内取整到微秒。预定本机 **09:28:14.046–09:33:14.046** 之间使用一个请求名额，先留约五分钟供事件入库。CLI 请求格式和六项合成过滤情形已离线验证。批准仅用于此项取证。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-regional-login.approved.json) · SHA-256 `a83953101537fa29da06434f6577ab8d5d58cc487121e42471c48833d7689468`

**当时的下一步。** 在获批区域和事件时段内发出一次只读并核对覆盖。T4.2 保持 **进行中**，试装未启动。

<a id="t42-shared-platform-only-regional-console-login-result"></a>

**新时段单次只读已完成，控制台覆盖仍待证。** 本机 PowerShell `Get-Date` 记录实际查询为 11 月 29 日 **09:28:14.512–09:28:16.965**（UTC−05:00）。使用 `techlong-sandbox-user`，只在 `ca-central-1` 查询一次 `ConsoleLogin`，事件范围按两条用户时间向内取整到微秒。结果为完整一页 **0 条**，匹配 **0 条**。单次名额已消费。 [尝试回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-regional-login.attempt.json) · SHA-256 `afab5602f1cb7b3c9545471e009172908a706cd4dbca5df382c6d869dcde8fa8` · [实际结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-regional-login.result.json) · SHA-256 `0091e29b822081d9fcfff18a839d970be85855bd64f418314c26d9f9867774a1`

| 核对项 | 实际结果与范围 |
|---|---|
| 签发和适用期限 | 在获批区域和时段内没有找到登录事件。用户提供的控制台页面主机尚不能核实认证入口。实际签发时间、适用期限和试装覆盖均未独立证实，未把 IAM 默认时长用于本会话定窗。 |
| CLI 与撤回 | 本机 **19:08:14** 的 CLI 服务端到期和原撤回权限模拟继续沿用。此次观察到一次原生短凭据换代。试装和实际撤回按原独立门禁另审。 |
| 实际范围 | AWS 定向只读调用 **1 次**，原生短凭据换代 **1 次**，重试、分页、其他区域、云资源写入、CloudShell、数据库连接及试装均为 **0**。 |

**当时的下一步。** 核实控制台实际认证入口及适用期限，确认覆盖试装和撤回后再确定新试装窗口。当前单次授权已消费。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-console-onsite-coverage"></a>

**既有 InPrivate 身份已核，现场覆盖办法待确认。** 本机 PowerShell `Get-Date` 记录浏览器观察落在 11 月 29 日 **09:29:40.653–09:31:33.258**（设备 UTC−05:00）。Edge InPrivate 的当前页面为 `ca-central-1.console.aws.amazon.com`，账户菜单显示 Sandbox `402010193138` 的直接 IAM 用户 `techlong-sandbox-dev`，标签页前序标题为 **Amazon Web Services Sign-In**。前序菜单未显示认证主机，账户菜单未显示控制台签发或到期。AWS 公开规则给出直接 IAM 默认 12 小时，CLI OAuth 时长设置适用于 CLI。此回执无法确认该控制台会话的准确到期，未据此计算新窗口。 [本机观察回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-inprivate-observation.result.json) · SHA-256 `81d79e3186bc34a75705005ad51411855a4fdea5cd113b18fd5c678e5ed9bab2` · [IAM 控制台时长](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_switch-role-console.html#role-sessions) · [CLI OAuth 时长](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_users_signin-duration.html)

| 项目 | 原清单补件与通过条件 |
|---|---|
| 开窗和重新认证 | 待用户明确同意用现场保障核对控制台覆盖。候选窗口开始前，本人以同一直接 IAM 用户从固定区域入口重新登录，登录前后以本机 `Get-Date` 留证，现场核对认证主机、账户、区域和活跃控制台。页面有到期值时登记实际值。操作者留在现场至独立停费回读完成，能用同一身份重新认证。第一笔写入前，核对上述条件和匹配的 CLI 服务端期限覆盖新的硬截止。现行固定会话覆盖门槛仍有效，直至用户明确批准这一替代证据。 |
| 退出与失败处置 | 控制台在前向期间失效时立即停止前向。由同一操作者恢复同一直接 IAM 控制台后按准确资源回执走已批撤回。沿用关闭 CloudShell 会话、撤准确目标入站、删准确环境、独立确认 ENI 已释放、删除源组的顺序。无法恢复时记最后确认点和未证实停费的资源。禁止重发结果不明的请求。既有九组 29 项 IAM 模拟继续引用，实际撤回独立回读仍须现场完成。 |
| 窗口和费用 | 新的两小时窗口由用户按本机 `Get-Date` 确认。继续使用开窗后 **20 分钟冻结前向、50 分钟前提交最终退役、120 分钟前完成独立回读**，新增费用上限 **USD 5**，独立退出后留存最多 **24 小时**。旧时段已关闭。本轮不创建排程或试装审批回执。 |
| 实际范围 | 原两次查询及其空结果保留。只查看现有标签页和本机菜单。新增签名 AWS 查询、资源写入、登录、CloudShell、数据库连接及试装均为 **0**。 |

**当时的下一步。** 用户一次确认是否接受上列现场覆盖办法及能在场的两小时本机时段，据此合入原清单的准确开窗和撤回审批。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-console-onsite-confirmed"></a>

**现场控制台覆盖办法已确认，试装窗口待定。** 用户接受在开窗前由本人登录，并在场到独立停费核对完成，必要时用同一身份重新登录。登录使用 `techlong-sandbox-dev`，对应 Sandbox `402010193138`、`ca-central-1`。第一笔云写入前仍须按新窗口记录本机时间，核对同一直接 IAM 身份、控制台可用、同一操作者在场及 CLI 覆盖撤回硬截止。控制台中断立即冻结前向，由本人恢复同一身份后按获批范围撤回。实际停费仍须独立回读准确 CloudShell 环境、ENI、临时网络规则及组，以及原清单的计费资源。 [办法确认回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-onsite-method.confirmed.json) · SHA-256 `87671161a7307ccd30c4da02c7048586a32e7b9614ab32e4fe680ef85bd452d0`

| 检查项 | 本轮结果与剩余项 |
|---|---|
| 时钟 | 以本机 PowerShell `Get-Date` 核对 11 月 29 日设备时钟（UTC−05:00）。以用户随后确认的开始时刻起算 **+20 分钟冻结前向、+50 分钟前提交最终退役、+120 分钟前独立核对停费**。沿用本次已核 CLI 时，硬截止需早于同日本机 **19:08:14**，因此该登录下开窗需早于 **17:08:14**。这是时钟边界，未选择实际时段。 |
| 原清单执行范围 | 已核回原清单及摘要。新窗口的预检、平台试装、准确撤回和停费回读按同一原清单重新绑定。新增费用上限 **USD 5**，独立确认退出后最多留存 **24 小时**。准确 Secret 版本及现场动作仍按原条件授权。 [原执行范围和上限](#t42-shared-platform-only-execution-review) |
| 本轮实际范围 | 完成现场办法确认及离线时钟核对。新增 AWS、GitHub、数据库连接、权限变更、云写入、排程和试装均为 **0**。 |

**当时的下一步。** 取得用户按本机 `Get-Date` 可全程在场的两小时时段，在同一原清单回填准确的预检、开窗、试装与撤回范围供审批。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-0950-execution-review"></a>

**11 月 29 日本机 09:50–11:50 候选已并入原清单，待审批。** 用户确认此在场时段。本机 PowerShell `Get-Date` 显示设备偏移 UTC−05:00。**09:50** 前完成预检，**10:10** 冻结前向，**10:40** 前提交最终退役，**11:50** 前完成独立停费回读。CLI 已核服务端期限本机 **19:08:14**，开窗前仍须核对实际同一会话和用户现场控制台登录。 [本窗口准确清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-0950.review.json) · SHA-256 `d9bb4a8ebd3ac9c0a395533a934cc550bfc944621898a1a60cac8796a3edda55`

| 项目 | 同一清单的准确范围 |
|---|---|
| 预检 | 固定账号、区域和原 26 个选择器，总计最多 **26 个请求单位**，原生续期计入该上限。本人在开窗前用同一直接 IAM 身份登录并在场。原单次入口有各自的旧时限和回执。本窗口的执行入口、身份与现场权限须在发出对应请求前核验，无重试或自动分页。 |
| 平台试装与撤回 | 仅平台原栈，最多 **3 次 CreateChangeSet／3 次 ExecuteChangeSet**，按原三阶段各一次。现场标准读取最多 **129 次**，仅触发条件退役时最多另 **7 次**，退出后 Secret 元数据、备份和快照最多 **3 次**。私网来源仅一个已知子网上的 CloudShell，原专用组规则最多 **6 次** EC2 写入、CloudShell 最多 **4 项**控制台动作。撤回前独立核对 Cell Original、零 Cell 变更以及 17 项导出零引用。 [原始准确请求和物理对象约束](#t42-shared-platform-only-execution-review) |
| 数据与费用 | 本批新增总额上限 **USD 5**，独立退出后留存最多 **24 小时**。管理员 Secret 取值和 TLS 引导按现场实际 ARN、版本和固定 SQL 另批，满足后方可按原清单执行三次合成探针。物理留存清理按准确对象另批。Cell、IAM、现有镜像和真实订单不纳入写入范围。 |
| 实际范围 | 当轮只做本机时钟、摘要、窗口和范围核对，AWS 请求、资源写入、实连、排程和试装为 **0**。 |

**当时的下一步。** 在本机 **09:50** 前获得这份范围的准确授权，并通过本窗口的执行入口、现场会话和整批预检。任何一项未通过则本窗口不开装，不挪动撤回截止。T4.2 保持 **进行中**。

<a id="t42-shared-platform-only-0950-not-started"></a>

**09:50 开窗门槛已过，本窗口未启动。** 本机 PowerShell `Get-Date` 检查为 `2026-11-29T09:50:30.1144756-05:00`。原 26 项选择器、时序与范围已绑定，原生 Profile 逐请求门禁 **13 项**和仅平台安装／退出 **4 项**断网测试通过。继续缺少把 26 项准确选择器接入本窗口、并完成独立结果核验的整批入口。原批处理绑定已关闭的窗口。开窗前未收到本清单的准确批准，现场控制台与预检也未完成。AWS 请求、执行名额、实际试装、实连和排程均为 **0**。 [未启动回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-0950.closed.json) · SHA-256 `8c08d21d1d7c52a2d91d86f1f307e0817ea6304277a6444485daa9103e4c5b02`

**当时的下一步。** 先复用原生 Profile 门禁，接好原 26 项的整批预检和结果回读并离线验证。备齐后再安排留足预检的两小时窗口并提交准确范围。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-preflight-batch-offline"></a>

**原 26 项整批预检及结果回读已离线验收。** 现有 Windows `techlong-sandbox-user` Profile 的身份、换代、时限和请求门禁接入同一个只读入口。复核精确清单、同一 Sandbox 的现场控制台身份、审批摘要和窗口后，按开窗时间占用一次本地执行名额。逐项只发封存选择器，记录尝试和独立回读。到期、分页不全、身份变化、请求结果不明或关键结果不符时停止。只保存摘要、状态和必要字段。 [整批入口](../ops/aws-sandbox/first-open-shared-trial-preflight.mjs) · [结果校验](../ops/aws-sandbox/first-open-shared-trial-preflight-results.mjs)

| 检查项 | 完成项、证据与范围 |
|---|---|
| 原范围和预算 | 完整模拟 **26 项**有序核验。原生 STS 和其他专用读取合计最多 **25 次 Profile 请求**，最多 **1 次**原生换代预留计入原 **26** 个单位。复用原清单内的 `AWSServiceRoleForRDS` 单条精确回执，验证原请求和历史身份，按原 5 小时证据上限核对。按本机 UTC−05:00，该回执支持到 **11 月 29 日 12:23:16.610** 开窗。若届时过期，先按该准确对象另批刷新。 |
| 结果回读 | 平台和 Cell 的 `Original` 均核对原字节摘要、长度及逻辑资源数。真实本机 AWS CLI 指向 **127.0.0.1** 的合成响应，验证固定只读模型使用同一 `GetTemplate` 动作、区域和 CloudFormation 签名范围，并保留正文。覆盖 VPC 主 CIDR、两栈及冲突检查、实例和负载均衡名称的明确未找到状态、证书、Trust Store、KMS 和权限。实际签发的短凭据时间与已核外层 CLI 到期分别记证。 |
| 验证与实际范围 | **36 项定向离线测试全部通过**，覆盖完整结果、同身份换代、过期和超时、错误身份、无副作用的拒绝、拒绝重放、保真和预算。实际 AWS／GitHub、云资源写入、真实连库、实际试装和排程均为 **0**。 [测试输出](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-batch-offline.tap) · [范围与摘要回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-batch-offline.verified.json) · SHA-256 `5ff10d4296fe2bad5743d98843d41a4fcd51a0259a8ddc034b21f121bd8516c9` |
| 后续执行入口 | 新窗口经用户确认后，使用 `node ops/aws-sandbox/first-open-shared-trial-preflight.mjs --prepare <本机ISO开始时刻>` 生成精确只读范围，绑定原清单提交审批。获批后，`--execute <范围文件> <批准回执> <现场控制台回执>` 才会进入一轮只读。实际预检通过、同一登录覆盖撤回硬截止及试装授权均须现场核对。 |

**当时的下一步。** 按本机 `Get-Date` 确认可在场的新两小时窗口，给原 26 单位预检及现场登录留足时间，并把新时段和准确范围合入原清单供审批。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-1010-closed-1030-review"></a>

**本机 10:10–12:10 候选未启动。** 用户报出时段后第一次本机 `Get-Date` 显示 **10:09:46.003**，距离开窗约 14 秒。复核时已超过 10:10，开窗前未完成准确授权、本人登录及整批预检。实际 AWS 请求、写入、数据库连接、排程、试装和执行名额消费均为 **0**。 [未启动回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1010.closed.json) · SHA-256 `9b54804f3cc71e4810d604cdb8b16506e40fa01c2f75e5834a26396d012a19f2`

**下一个候选待用户确认。** 11 月 29 日本机 **10:30–12:30**，设备 UTC−05:00。**10:30 前**完成已批预检和本人登录，**10:50** 冻结前向，**11:20 前**提交最终退役，**12:30 前**独立核对停费。建议在 10:20 前完成确认与现场登录，给整批预检及其结果核对留出时间。原定 12:10 以后能否在场由用户确认。本轮没有排程。 [本候选和准确范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1030.review.json) · SHA-256 `d283479ccf1f9e41fd871bd4787c073b9ca56d08747dd9fd590be621ff80d147` · [已生成的整批预检范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1030.review.json)

原清单的 Sandbox 身份、仅平台范围、Cell Original、CloudShell 撤回顺序及执行上限见原准确请求。预检最多 **26** 个单位，含原生续期预留，开窗时角色见证仍有效。新增费用上限 **USD 5**，独立退出后最多留存 **24 小时**。现场管理员取值／引导及实际留存清理按准确对象另批。 [原试装逐项范围](#t42-shared-platform-only-execution-review)

**当时的下一步。** 用户确认能否全程在场并批准新窗口的准确范围，之后完成本人登录及开窗前整批预检。未在 10:30 前完成则候选不开装。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-1030-approved"></a>

**本机 10:30–12:30 的仅平台清单已获批准。** 用户回复「批准」，绑定本段上一个候选清单 SHA-256 `d283479ccf1f9e41fd871bd4787c073b9ca56d08747dd9fd590be621ff80d147`。本机 PowerShell `Get-Date` 记录 `2026-11-29T10:12:48.9800665-05:00`。预检上限 **26** 个单位，试装仅在现场登录和预检完成后才可进入原获批范围。**10:50** 冻结前向，**11:20 前**提交最终退役，**12:30 前**独立停费回读。管理员 Secret 和留存清理仍按现场准确对象另批。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1030.approved.json) · SHA-256 `1a2e86b80106d6eae6c83f8ac6303bd6cf8f8932a5d4b1ce19376e0f00b5a4ec` · [绑定到预检程序的批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1030.approved.json) · SHA-256 `0623e62896748bd6e10269f95722981464f0529051b063083b96679e6ed78dd8`

**执行入口核对。** 10:30 的整批只读入口可独立执行。平台前向、CloudShell 见证、退役和独立停费门禁仍从既有时序解析器读取旧窗口，新清单摘要尚未接入同一试装和撤回路径。两项门槛独立记录，在新窗口执行与撤回入口能同时核实之前不创建平台变更集。 [现有时序解析器](../ops/aws-sandbox/first-open-shared-trial-timing.mjs) · [现有 Profile 门禁](../ops/aws-sandbox/first-open-shared-trial-profile-execution.mjs)

**当时的下一步。** 等待本人登录的两条本机时刻和实际认证主机，核对现场同一 Sandbox 和同一操作者，再在 **10:30 前**完成上述只读预检。本条登记时 AWS 请求、试装及排程均为 **0**。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-1030-preflight-stopped"></a>

**10:30–12:30 已批预检停止，本窗口未启动。** 本人完成区域登录，账号 `402010193138`、`techlong-sandbox-dev` 和加拿大中部控制台已在同一个 InPrivate 窗口核实。按本机 `Get-Date` 从 **10:19:04.098** 至 **10:19:31.553** 发出 **19 次**定向只读，另观察到 **1 次**原生短凭据换代，共计 **20/26** 个单位。前 **18** 项核验通过，其中平台与 Cell 的 `Original` 原字节摘要和长度均与固定证据吻合。第 **19** 项 `rdsName` 返回程序分类 `PROVIDER_READ_FAILED`，未取得可用的实际 AWS 错误码。因此 RDS 名称是否空闲仍待证，后续 **7** 项未执行。单次预检槽已消费。 [现场控制台回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1030.console.json) · [实际预检结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-20261129T153000000Z.result.json) · SHA-256 `00c38b94201f31122fe421192acf6a27af9a048d3e93ae6c4013d74aa149204f`

**本机诊断与修复。** 只用 `127.0.0.1` 回环复现合成 `DBInstanceNotFound`。现用 AWS CLI 版本的错误行含前缀和零重试标记，旧解析无法识别该格式。现已让 Profile 入口识别对应操作的错误码，结果回执仅记录码和状态。合成复现未证明真实 RDS 请求返回的码。修复后 **37 项离线测试通过**，未重发任何 AWS 请求。 [修复证据](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1030-cli-error-format.verified.json) · [离线测试输出](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1030-cli-error-format-offline.tap)

**范围与剩余项。** RDS 名称结果未知，试装与撤回仍绑定旧执行时序。云资源写入、CloudShell、连库、试装、排程均为 **0**。 [未启动回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1030.closed.json) · SHA-256 `d6f4299ea65216e042430507a949f4251ffdd2259f803263efe4768924d69fff`

**当时的下一步。** 先接通并离线验证固定范围内的前向、CloudShell 退出、退役和独立停费门禁共用同一新窗口，再安排有足够预检时间的时段及准确复核范围。当前只读批次不可重放。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-same-window-trial-offline"></a>

**同窗平台试装、撤回和独立停费入口已离线验收。** 新审查从同一份精确预检字节派生。要求本机 PowerShell `Get-Date`、匹配的新批准和同一窗口的完整预检，开窗后才领一次试装名额。按原边界 **+20 分钟冻结前向、+50 分钟前提交最终退役、+120 分钟前独立确认停费**。固定新窗口变更集名称和幂等令牌。原停用窗口、预检失败回执和原权限范围保留。 [同窗入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs) · [时钟绑定](../ops/aws-sandbox/first-open-shared-trial-timing.mjs)

| 阶段 | 本地已验收行为 |
|---|---|
| 平台前向 | 复用原生 Profile 门禁和固定的仅平台范围。同进程将成功预检的当前平台元数据交给创建入口。三阶段均核对准确变更集 ARN、Original、完整差异、参数保留、标签和无替换，然后才允许单次执行。用与执行分开的终态、模板和物理资源回读确认阶段。Cell 写入为 0。 [CloudFormation 校验](../ops/aws-sandbox/first-open-shared-trial-changeset.mjs) |
| 同窗撤回与退役 | CloudShell 仍走已批准的现场操作路径，完整撤回、已知部分撤回或确证未启动均须独立留证。没有同窗 ENI、源组和目标规则回读时停止。退役同时核对 Cell Original、17 项导出零引用和实际 RDS／ALB 归属，先解绑和解除保护，再提交固定退役差异。异常或未知回包保留最后确认阶段，禁止重发。 |
| 停费和留存 | 同窗确认准确 ALB 和公网 IPv4 已释放、CloudShell 已撤回、RDS 返回确切未找到后才固化停费回执。24 小时留存从独立确认退出起算，新增费用上限 **USD 5**。准确 Secret 取用及引导、留存物理清理仍分别按原现场授权条件。 |
| 离线证据及范围 | **78 项定向离线测试通过**。完整合成链执行三组模拟变更集创建／执行，并模拟独立 CloudShell、Cell、导出、RDS 和 ALB 回执。真实本机 CLI 使用未签名的 **127.0.0.1** 模拟响应验证变更集 ARN 和 Original 原文保真。AWS 账户请求、真实连库、权限与资源写入、CloudShell 行为、试装及排程均为 **0**。 [TAP](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-window-offline.tap) · [回环证据](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-window-original-wire.verified.json) · [本轮回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-window-offline.verified.json) · SHA-256 `0754fe5e9043291f0b6ecc8ecba7e02c2dafe9a329e75f5bd99355994c8a0c1c` |

**当时的下一步。** 按本机 `Get-Date` 定下有足够准备时间的两小时新窗口，一次合并批准准确范围。现场由本人登录，在新授权下完成预检，确认此前未证实的 RDS 名称以及后续对象。若原 RDS 服务关联角色的精确回执在开窗前过期，须另批刷新。T4.2 保持 **进行中**，暂不能批准安装。

<a id="t42-shared-platform-only-1040-reviewed-window"></a>

**11 月 29 日 10:40–12:40 同窗清单待批。** 用户选择该两小时窗口。按本机 PowerShell `Get-Date`（UTC−05:00）绑定 **10:40** 开窗、**11:00** 冻结前向、**11:30 前**提交最终退役、**12:40 前**独立确认停费。预检的同一窗口和原 26 单位选择器已散列绑定。 [本窗口准确清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1040.review.json) · SHA-256 `0f04eca9ffc5f5be75e06a176973d80101bfa432d5ac2f8bf2aba636e6a84e2b` · [只读预检](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1040.review.json) · SHA-256 `35d71541a4fe888488fecc4ee31b96e240e3977c25effeb213cbe68bfe723fdd`

本轮用原精确平台范围、模板和请求上限生成三个新的窗口变更集名称。试装只能在本窗口准确批准且本人登录、原范围预检于 10:40 前通过后进行。CloudShell 现场路径、原费用上限 **USD 5**、独立退出后最长 **24 小时**留存及实际 Secret 和留存物另批的条件沿用。准确请求见原清单。 [仅平台原约束](#t42-shared-platform-only-execution-review)

**当时的下一步。** 本窗口等待用户按摘要一次审批，现场本人登录，开窗前完成整批预检。若任何条件逾 10:40，本窗口不开装。实际 AWS 请求、连库、写入、试装和排程为 **0**。T4.2 保持 **进行中**。

<a id="t42-shared-platform-only-1040-closed-1100-review"></a>

**本机 10:40–12:40 的批准已绑定，窗口未启动。** 用户回复「批准」，本机第一次核对为 **10:38:56.422**。用户随后回报「登录完成」，按本机 `Get-Date` 为 **10:39:57.649**，距开窗约两秒，未完成同一控制台取证及整批预检。预检和试装一次性槽均未消费。AWS 请求、云写入、连库、试装与排程均为 **0**。 [批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1040.approved.json) · [预检授权](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1040.approved.json) · [未启动回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1040.closed.json) · SHA-256 `a077a4baa279d61ed9656a4677349ec4df0f28d62ad7b8a873b7962df14c3c2a`

**11:00–13:00 候选待用户一次确认。** 以本机 `Get-Date`（UTC−05:00）绑定 **11:00 前**完成本人登录、现场核对和预检，**11:20** 冻结前向，**11:50 前**提交退役，**13:00 前**独立确认停费。预检范围、平台原栈与 Cell Original、CloudShell 现场和原退役范围均对应本次摘要，费用上限 **USD 5**，留存从独立退出起最多 **24 小时**。准确 Secret 和留存处置仍另批。 [本窗口准确清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1100.review.json) · SHA-256 `cb28c7a6956c3ff05673438b0123f9a6504dc6ec0b9501fb0c7075a5b143676a` · [同窗预检](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1100.review.json)

**当时的下一步。** 用户确认在场至 13:00 并批准此摘要，再在本机 **11:00 前**完成本人登录回执和已批准预检。若逾时不开装，既有时段不挪用。T4.2 保持 **进行中**。

<a id="t42-shared-platform-only-1100-approved"></a>

**11:00–13:00 仅平台试装清单已获条件式批准。** 用户确认在场至 13:00，并批准 `cb28c7a6956c3ff05673438b0123f9a6504dc6ec0b9501fb0c7075a5b143676a`。本机 PowerShell `Get-Date` 首次核对 `2026-11-29T10:41:55.9809434-05:00`。记录原预检上限 **26 个单位**，现场预检和撤回准备为试装开窗前条件。准确 Secret 和物理留存清理仍属原独立审批。 [本窗口批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1100.approved.json) · SHA-256 `11efe843346884328e0767007bad17e4ccd66449c3db90f8b5a8bcbeed6095e2` · [预检批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1100.approved.json) · SHA-256 `4b1684693fb1555d4b732c91430e28098343f5e28b4f3974ab3706829850d3d6`

**现场动作前核对。** 原生窗口入口已连通平台变更集，但 CloudShell 撤回（包括确证未启动）、Cell 和 17 个导出、RDS／ALB／ENI 等停费证据仍须由同一已批限额下的独立现场读证提供。完整离线模拟里的上述对象均为合成。若限额内无法取得足以解除退役门槛的证据，停止在第一笔云写入前。预检的只读范围可先独立执行。

**当时的下一步。** 核实此次现场本人认证，于本机 **11:00 前**完成获批预检，记录实际结果与开窗判断。T4.2 保持 **进行中**，实际试装仍待门槛。

<a id="t42-shared-platform-only-1100-preflight-passed-hold"></a>

**11:00–13:00 已批现场预检全部通过，试装停在首笔写入前。** 已核本人直接登录同一 Sandbox `402010193138`、`techlong-sandbox-dev`、`ca-central-1`。本机 **10:45:11.988–10:45:47.150** 发送 **25 次**定向只读。预留 **1 个**原生续期额度，未观察到续期。复用 **1 条**仍适用的精确 RDS 服务关联角色已核回执，原 **26 项**全部通过，额度 **26/26**。两栈 Original 原字节一致；RDS 返回 `DBInstanceNotFound`，ALB 返回 `LoadBalancerNotFound`，两项固定名称均空闲。 [现场身份回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-1100.console.json) · [实际预检结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-20261129T160000000Z.result.json) · SHA-256 `114630b2a9586b113e9e566e0ad85c8657c7e6485a1b23fbe495ab21d613b1ea`

| 检查点 | 结果和决定 |
|---|---|
| 可保留的实际证据 | Sandbox 身份、两栈 Original、网络、固定名称空闲、KMS、RDS 规格和服务关联角色按本批实际范围保留。证据只在各自适用范围及时限内复用。 |
| 首笔写入门槛 | 现有原生 CloudFormation 入口已接通，但完整离线测试中 CloudShell／ENI／规则、Cell 与 17 项导出、实际 RDS 无连接和 ALB／公网 IPv4 释放是合成回执。现场仍缺同一限额内取得并绑定这些独立回执的入口，尤其是未启动 CloudShell 时的实际缺失证据、退役前 RDS 无连接证据及退役后的确切资源释放。由此终止本窗，未创建变更集。 |
| 实际范围 | **25 次 AWS 只读**，云资源写入、CloudShell、真实数据库连接、试装及排程均为 **0**。预检槽已消费，试装槽未消费。本窗口在首笔写入前结束。 [关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution-1100.closed.json) · SHA-256 `5a28fc49d0528c83808c8e13002b723ee53668dc4e77e91298fc13370405fb87` |

**当时的下一步。** 在本地把原限额内的实际 CloudShell、Cell／导出、RDS 和 ALB／ENI 回读接到同一门禁，离线验收真实响应形状、确证未启动分支和停费证据。原限额没有相应读证动作时一次列清，按准确范围另批。入口齐备后再约试装，不重放本批。T4.2 保持 **进行中**。

<a id="t42-shared-platform-only-withdrawal-readbacks-offline"></a>

**现场撤回回读已接通并通过离线验收（本机 2026-11-29）。** 检查点为 T4.2「安装候选」。同窗入口继续使用 `techlong-sandbox-user` Profile 和原响应回读门禁。已接入原限额内的四类现场回读。 [本地回执及源码摘要](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/withdrawal-readbacks-offline.result.json) · SHA-256 `17911abaef76749ef2646e62e5b13a95bb8b64ec47bbc8470c3408e7d0aa00b7` · [102 项离线测试 TAP](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/withdrawal-readbacks-offline.tap) · SHA-256 `efb39f3fe1a8e7dce9fe6c25c46ff184f512c7e745ea9fd8f371556bc94e8292` · [原精确请求表](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json)

| 检查点 | 完成项与证据 |
|---|---|
| CloudShell 退出 | 接入固定 VPC／名称的源安全组预查、按已观测 ID 的源组／服务托管 ENI 回读，以及准确目标 RDS 组规则回读。未启动分支要求同窗零尝试账本、组名预查、独立环境清册与独立托管 ENI 清册。测试覆盖有记录的完整、部分和从未启动路径，以及证据缺失、分页和作用域错误。 [收集器](../ops/aws-sandbox/first-open-shared-trial-source-readback.mjs) |
| Cell 与 17 项导出 | 冻结后仅对固定的 Cell 栈各读一次 `DescribeStacks`、`GetTemplate(Original)` 和 `ListChangeSets`，比对实际预检绑定的 Original 原字节、角色、标签及更新时间。对原清单 17 个导出各查一次 `ListImports`。全部返回完整空列表且 Cell 写入账本为零方可通过。 [收集器](../ops/aws-sandbox/first-open-shared-trial-cell-readback.mjs) |
| RDS 和 ALB／公网 IPv4 | 安装后先绑定本次新 RDS 的 ARN、`DbiResourceId`、删除保护与创建时间，以及该 ALB 的 ARN、两子网和当时看到的全部 ENI／公网 IPv4。退役前的两次可用性判断均要求独立的零客户端会话取证及观察连接已退出。退役后，必须同时满足 ALB 按原 ARN 明确不存在、同 VPC／描述的 ENI 完整结果为空、原 ENI ID 另核全部释放，以及 RDS 按名称返回明确不存在，方可记录独立停费。 [收集器](../ops/aws-sandbox/first-open-shared-trial-resource-readback.mjs) |
| 证据与范围 | **102／102** 定向测试通过，其中同窗严格测试用合成提供商响应及独立读证样本覆盖完整撤回。拒绝空白或错绑补充批准、读权限错误、分页、仅凭描述查空和受限会话可见性。原 **26** 项预检、**129** 个标准窗口 CLI 只读单位、**7** 个可选归属读证、**3** 个留存元数据读证、**4** 个 CloudShell 操作、**6** 个显式 EC2 写入及 Cell 写入 **0** 的边界保持。原生入口缺任何补充授权均在占用试装槽前停止。本轮 AWS 请求、真实数据库连接、CloudShell 操作、云资源写入、试装、排程均为 **0**。 [限额适配](../ops/aws-sandbox/first-open-shared-trial-readback-transport.mjs) · [同窗入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs) · [端到端测试](../tests/t42-first-open-shared-trial-window.test.mjs) |

**原清单未含的读取，集中待批。** 本次核对复用既有实际读取与 IAM 模拟、封存模板、本机 AWS CLI 服务模型和官方公开资料。拟执行批次仍限定 Sandbox `402010193138`、`ca-central-1`、新批准窗口及本窗实际资源。上限保持 **3 个云侧读证单位**（最多 **2 次 EC2 请求**）及 **2 次 PostgreSQL 只读连接**。前置来源未齐，目前整批未获批。

| 待批读取 | 已核定的对象、动作与上限 | 剩余项和停止点 |
|---|---|---|
| CloudShell 环境／会话及无 ID 的 ENI | 操作者为 `techlong-sandbox-dev`。对 `techlong-t42-rds-verify` 做 **一次**独立环境观察，有已绑定会话 ID 时另查 **一次**准确会话状态。未产生 ENI ID 时，环境观察后由 `techlong-sandbox-user` 最多调用 **一次** EC2 `DescribeNetworkInterfaces`，用 `vpc-id=vpc-011dab69fff93972b`、`subnet-id=subnet-023b1a81311709ed3`、`tag-key=ManagedByCloudShell`、`IncludeManagedResources:true`、`MaxResults:100`。有会话 ID 与无 ENI ID 两个分支各最多 **2 个**读证单位。 [AWS 数据读取动作](https://docs.aws.amazon.com/online-register/latest/data-formats/awscloudshell.html) · [AWS ENI 标签与权限](https://docs.aws.amazon.com/cloudshell/latest/userguide/sec-auth-with-identities.html) | AWS 列出环境的 `DescribeEnvironments` 和 `GetEnvironmentStatus`。历史 IAM 模拟确认后者获准。本机 CLI 无 CloudShell 模型，公开控制台入口会启动 Shell，未找到可独立查该环境及准确会话状态且不启动的受支持入口。禁止用普通启动入口验证缺失。EC2 响应有接口且无法排除属于本单，或结果分页、错误、超时，均冻结该项。 [启动方式](https://docs.aws.amazon.com/cloudshell/latest/userguide/getting-started.html) · [历史 IAM 模拟](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.result.json) |
| RDS 无客户端连接 | 仅查询本窗新建的 `techlong-sandbox-control-pg16`，绑定实际 ARN、`DbiResourceId` 与私有 TLS 端点。解除删除保护前后各 **一次**查询，执行已固定的 `pg_stat_activity` SQL，只记录计数及本次观察会话已关闭的回执。角色须能查看所有客户端会话的 `backend_type`，例如既有获准的 `pg_read_all_stats` 角色。 [固定 SQL](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/withdrawal-readbacks-offline.result.json) · [PostgreSQL 16.14 实现](https://github.com/postgres/postgres/blob/REL_16_14/src/backend/utils/adt/pgstatfuncs.c#L516-L608) | 已复核旧清册的 `eligiblePrivate: []`。封存模板关闭 IAM 数据库认证，仅允许两组本窗新建应用 SG 访问 5432，且本轮不启动这两类应用。原临时 CloudShell 必须在解除保护前撤回，固定引导仅有两个 `NOLOGIN` 角色。因此仍缺可达该目标的既有来源（资源、VPC／子网／ENI／SG 与 5432 路径）及已获准的 SQL 身份、角色证明。CloudWatch `DatabaseConnections` 每分钟采样且排除失去网络后尚未清理的会话，不能单独满足在线会话计数。 [既有清册](../outputs/t42-shared-trial-read-resume/read-result.json) · [原前向模板](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/01-platform-forward.template.json) · [引导 SQL](../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs) · [采样频率](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/metrics_dimensions.html) · [指标定义](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-metrics.html) |
| ALB 原 ENI ID 释放 | 退役确认后，用 `techlong-sandbox-user`（`arn:aws:iam::402010193138:user/techlong-sandbox-dev`）在 `ca-central-1` 最多执行 **一次** EC2 `DescribeNetworkInterfaces`。请求按 `network-interface-id` 筛选本窗首次独立回读绑定的全部 ALB ENI ID，设 `IncludeManagedResources:true`、`MaxResults:100`，禁用自动重试和翻页。前一轮同身份、同区域有一次该操作的成功实读，后一次模拟也返回允许。 [实际回执](../outputs/t42-shared-trial-read-resume/read-result.json) · [IAM 模拟](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.result.json) · [请求参数](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeNetworkInterfaces.html) | 身份依据与 API 形状已锁定，留待整批另批和新窗口内实际读取。仅接受 `NetworkInterfaces:[]` 且无 `NextToken` 的完整响应。任一 ID 仍存在或请求失败，停费保持待确认。 |

**本轮范围与证据。** 本机 CLI 的 EC2 2016-11-15 模型 SHA-256 为 `ce3cdb5d329b380286bf5ffb312cb02ad3728916228d08143971d2f62e10e5df`，本地核验输入包含 `Filters`、`IncludeManagedResources`、`MaxResults`，输出含 `NetworkInterfaces`、`NextToken`。复用权限与网络旧回执和原 102 项离线结果。未向 AWS 账户发出请求，真实数据库连接、IAM 变更、CloudShell 操作、云写入、试装与定窗均为 **0**。本轮仅更新此表及同步状态。

**当时的下一步。** 确认可独立读取 CloudShell 环境／会话且不启动的入口，以及撤回 CloudShell 后能访问新 RDS 的既有私网来源和角色。若缺任一来源，须由用户明确决定是否允许调整取证边界。两项齐备后在本表一次审批三组读取，再按本机 PowerShell `Get-Date` 另定两小时窗口。T4.2 保持 **进行中**，结论为 **暂不能批准安装**。

<a id="t42-shared-trial-same-cloudshell-withdrawal-review"></a>

**原试装清单 I3–I5 补件：复用同一个 CloudShell 完成撤回读证（本机 2026-11-29）。** 用户已确认可以调整撤回取证方式。本次仅将拟执行范围提交审批。固定 Sandbox `402010193138`、`ca-central-1`、Profile `techlong-sandbox-user` 及本人控制台 `techlong-sandbox-dev`。仅平台栈、原单个 RDS `techlong-sandbox-control-pg16`、原单个 CloudShell VPC 环境和会话。原冻结／提交／停费钟点换算为新窗口 **T+20／T+50／T+120**。新窗口待另定。 [原试装请求表](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json)

| 顺序与检查点 | 现行拟批动作及放行条件 |
|---|---|
| 冻结前沿用 I3／I4 | 按原清单创建并绑定单个 `techlong-t42-rds-verify` CloudShell VPC 环境及一个会话，仍用 `vpc-011dab69fff93972b`、`subnet-023b1a81311709ed3`、唯一临时源 SG、实际服务托管 ENI 和唯一目标入站规则。先按原额度完成管理员引导和三次 TLS 探针。T+20 冻结新增前向动作，关闭全部引导／探针连接，停止消费者。保留既有 CloudShell 会话与准确 5432 临时规则供下述两次退出读证。Cell Original、Cell 零写入和 17 项导出零引用检查照原范围。 |
| 解除保护前第一次计数 | 同一 CloudShell 仅连接本窗实例的 `techlong_control`，核实际数据库 ARN、`DbiResourceId`、私有 DNS、端口、TLS、角色和全会话可见性。拿到零客户端会话及该观察连接已退出的回执后，结合 RDS `available`、保护开启、独占归属、冻结及 Cell／导出读证，才允许原平台解绑解保护阶段一次。任何 SQL 连接均不得跨该阶段执行写入。 |
| 解除保护后第二次计数 | 独立回读平台终态、原变更集及同一 RDS `available`、保护关闭，确认数据库和目标 SG 的物理 ID 未变。原解绑模板撤去 Web 和租户两条 5432 入站并保留目标组。额外读取准确目标组规则一次，必须只剩本单 CloudShell 的原入站规则，源组、规则 ID 和 TCP 5432 全匹配。之后在同一会话做第二次独立 TLS 只读计数，要求零并确认连接关闭。 [已封存解绑模板](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/02-platform-detach-disarm.template.json) |
| 最终退役前完整撤回 | 第二次观察退出后，关闭准确 CloudShell 内部会话标签页一次，撤准确目标入站一次，删除准确环境一次。独立确认已绑定托管 ENI 不存在后，删本窗专用源组一次。再综合 CloudTrail 成功事件和独立 EC2 回读，确认会话、环境、ENI、源组和临时规则均已退出，目标 RDS 组入站为零。此证据绑定两次计数、解绑终态和最终退役请求。T+50 前证据齐备才提交原最终退役，仍只处理本窗独占且可删除资源。 [CloudShell 关闭标签页](https://docs.aws.amazon.com/cloudshell/latest/userguide/customizing-cshell.html) · [原退出动作](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json) |
| 独立停费与留存 | T+120 前按原名称和实际物理归属取得 RDS 明确不存在、原 ALB ARN 明确不存在、描述筛选的 ENI 完整空页及下列 ALB 原 ENI ID 补读。所有核对齐备后才记录实际退出和开始计算获准保留对象最多 24 小时。留存处置仍按实际 ID、归属、零引用与原独立批准执行。 |

**新增事项一次审批。** 仅申请以下顺序例外、两次只读 TLS 会话和定向读证。现场动作还需绑定新清单、新窗口、实际资源及用户登录覆盖，沿用原执行审批门槛。

| 审批项 | 准确范围、上限和证据 |
|---|---|
| A · 临时来源保留到第二次计数 | 仅复用已绑定的这一个环境／会话和同一组、ENI、5432 规则，允许其跨一次原解绑解保护阶段。T+20 后该来源只用于两次退出读证和已获准的退出动作。第二次统计或任一失败后立即进入准确对象撤回。CloudShell 创建、启动、关闭、删除合计仍最多 4 次。显式 EC2 写入仍为 6 次，IAM、Cell 写入和 ECR 删除仍为 0。 |
| B · 两次只读 RDS 连接与凭据用途 | 原管理员引导一次及三次探针保留。新增管理员 `techlongadmin` 在解除保护前后各一次 TLS 观察，管理员 TLS 上限因此为 **3**（1 次引导、2 次只读），总计最多 **6** 次连接。仅复用本窗 RDS 托管 Secret 的准确 ARN／VersionId，按原要求单独批准、在 CloudShell 外至多取值一次，以不回显方式交接。此次新审批覆盖同一凭据的两次额外使用。每次用已封存区域 CA、`sslmode=verify-full` 和显式只读事务。仅做库名、`session_user/current_user`、版本、端口、非恢复、`pg_stat_ssl` 及有效全会话可见性核对（如 `pg_has_role(current_user,'pg_read_all_stats','USAGE')` 为真），随后执行原计数 SQL，SHA-256 `76dbcc6da900fd9b4dcad70ea1a53eabc9fadaa606ae1b71ec56544c543ae83f`。只保存计数、时间和关闭证据，凭据不落盘、不打印。不新增数据库角色、授权、引导 SQL 或业务写入。角色可见性缺证、计数非零或关闭不明均停止。 [固定 SQL](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/withdrawal-readbacks-offline.result.json) · [RDS 管理员视图权限](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.Roles.rds_superuser.html) |
| C1 · 解保护后核对目标组 | 新增 **一次** `ec2:DescribeSecurityGroupRules`，`group-id` 仅实际 RDS 目标 SG，单页、无重试。预期唯一入站为已绑定临时规则。原目标组创建前、加规则后、撤规则后三个读取额度保留，最后一次预期由旧顺序的两条应用入站修订为零入站。 |
| C2 · CloudShell 独立退出读证 | 已启动分支新增 **一次** `cloudtrail:LookupEvents`，区域 `ca-central-1`，唯一属性 `EventSource=cloudshell.amazonaws.com`，`MaxResults:50`。先完成已知对象撤回与 EC2 回读，再查 CloudTrail。StartTime 取首个已获准关闭／删除请求实际发出时刻（向下取整到秒），EndTime 取本次查询时刻且早于 T+50，单页、无重试。要求同区域、账户和原操作者的唯一成功 `deleteSession`、`deleteEnvironment` 事件，各与本窗准确会话或环境 ID、动作和时间对应。只保存定向事件投影和摘要。事件 ID、实际对象字段和终态现场匹配；迟到、空页、缺 ID、失败或分页均不能放行。结合原额度内按已知 ID 的 ENI、源 SG 及目标规则读回独立确认物理退出。 [CloudShell 事件](https://docs.aws.amazon.com/cloudshell/latest/userguide/logging-and-monitoring.html) · [查找事件 API](https://docs.aws.amazon.com/awscloudtrail/latest/APIReference/API_LookupEvents.html) · [历史同区域读取回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-regional-login.result.json) |
| C3 · ALB 原 ENI ID 释放 | 仅在退役确认后 **一次** `ec2:DescribeNetworkInterfaces`，以本窗首次独立回读所得全部原 ALB ENI ID 作 `network-interface-id` 筛选，`IncludeManagedResources:true`、`MaxResults:100`，要求完整空页。和 ALB ARN 不存在及原描述筛选结果共同成立方可确认公网 IPv4 释放。 [EC2 参数](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeNetworkInterfaces.html) |
| C4 · 未产生源 ENI ID 的互斥分支 | 真正未启动时，以持久零尝试账本、组名预查、准确目标规则读回，加 **一次** `ec2:DescribeNetworkInterfaces`，限定原 VPC／子网、`tag-key=ManagedByCloudShell`、`IncludeManagedResources:true`、`MaxResults:100`，要求完整空页。它只证明撤回所需的无来源记录。若已发出环境创建且 ENI ID 不明，或对象归属不清，状态保持未确认。没有两次观察时，本清单不放行 RDS 解保护或最终退役，也不另启 CloudShell。C4 与完整启动路线的 C1／C2 互斥，C1–C4 整批仍最多 **3 个云侧读证单位**，其中至多 **2 次 EC2 请求**。 [ENI 标签和权限](https://docs.aws.amazon.com/cloudshell/latest/userguide/sec-auth-with-identities.html) |

**停止条件与范围核对。** 未获准确审批、登录不能覆盖窗口、无法为同一 CloudShell 的会话有效期、变更集收敛及 CloudTrail 事件可见性留足收尾时间时，首笔写入前停止。已发出动作后，遇到身份、资源、角色、规则、连接或结果不符，事件迟到或无法绑定，额度／时间不够，停止受影响阶段。只在原批准的各自期限内撤回已确证归属的临时项，记录最后确认点、实际删除保护状态、可能继续计费的物理 ID 和未获准的后续处置。不重开、不自动重放、不跨窗口补做，不声称停费。T+50 和 T+120 均不展延，试装含额外用量仍按 **USD 5** 开窗边界。原 26 项预检、129 个标准窗口 CLI 读单位、7 个可选归属读证、3 个留存元数据读证及平台三段变更集上限维持。原未启动回执、ECR 摘要、T1–T4.1 完成记录和旧 102 项测试均保留。 [CloudShell 会话限制](https://docs.aws.amazon.com/cloudshell/latest/userguide/limits.html) · [CloudTrail 交付时效](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/get-and-view-cloudtrail-log-files.html)

**当时完成与待批。** 本地核对了原解绑模板、固定 SQL、既有身份读回和新的只读请求边界。AWS 账户调用、真实数据库连接、云端写入、CloudShell 操作、试装和定窗均为 **0**。当前代码仍要求先撤 CloudShell，再进入解除保护，旧 102 项测试对应旧时序。现请一次审批 A／B／C 的准确补充范围。获批后先本地接好新时序、验证错绑／非零／未启动／缺事件／截止和停费分支，再按本机 PowerShell `Get-Date` 另定两小时窗口。T4.2 保持 **进行中**。 [原同窗入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs) · [原退役判定](../ops/aws-sandbox/first-open-shared-install-candidate.mjs)


<a id="t42-shared-trial-user-rds-verification"></a>

**用户接手 VPC 内 RDS 核验（T4.2，进行中）。** 用户明确由本人完成现场 RDS 核验。已交付手册，覆盖本窗新实例及 VPC 来源核对、5432／证书／TLS、控制库与合成租户库的正向连接、租户访问控制库拒绝，以及解除删除保护前后两次零会话和退出回执。封存 CA 与计数 SQL 沿用原件。现场可直接交接去敏的实读结果。代理自动执行数据库探针、继续寻找或接入代验来源、以及仅为此等待审批，退出当前待办。 [RDS 手工核验手册](saas-first-open-rds-verification-runbook.md)

**本轮范围和剩余项。** 只增加核验手册和同步当前状态。AWS 账户请求、数据库连接、程序修改和试装均为 **0**。用户回执用于现场阶段判定，原有临时规则、CloudShell／ENI 撤回和独立停费继续按现场批准的清单执行。保留两小时、T+20／T+50／T+120 及 USD 5 上限。旧补件、原门禁和旧验收沿革保留；手工核验结果本轮尚未产生。

**当时的下一步。** 确认剩余试装、撤回动作和窗口。窗口内由用户按手册核验 RDS 并回传结果。T4.2 保持 **进行中**。

<a id="t42-shared-trial-remaining-scope-for-approval"></a>

**剩余试装、撤回和停费，一次待批。** 仅限 Sandbox `402010193138`、`ca-central-1`，使用 `techlong-sandbox-user` 及同一控制台主体 `techlong-sandbox-dev`。沿用原平台栈、三份内联模板和正向／解绑解保护／最终退役三阶段。Cell 保持 Original。用户现在只需确认本表，现场 RDS 核验按手册衔接。 [原准确请求表](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json) · [RDS 手工核验手册](saas-first-open-rds-verification-runbook.md)

| 阶段与负责人 | 请求批准的剩余动作及上限 | 放行和停止条件 |
|---|---|---|
| 开窗前 · 执行者 | 获批后先在本地接入用户去敏回执及阶段顺序，离线核对第一、第二次回执、错实例或非零、缺退出证据及时限。通过后按用户本机 PowerShell `Get-Date` 定新两小时窗口。开窗前依原固定对象最多 **26** 个预检单位。 | 旧程序在解除保护前要求 CloudShell 已撤回，须先修正并离线通过。旧预检结果保留作历史，新窗口需固定身份、原件及动态事实有效，CLI 和所需控制台会话覆盖硬截止。只有实际需要登录时才通知用户。 |
| 试装 · 执行者，用户在现场核验 | 仅原平台 `UPDATE`。锁定平台前向模板，创建、执行各 **1 次**，独立读回准确变更集、Original、物理资源、输出及状态。固定共享 ALB `techlong-sandbox-shared-v1` 和私有试装 RDS `techlong-sandbox-control-pg16`。如用原 CloudShell 例外，限同名环境和一个会话，固定原 VPC／子网及本单临时 5432。原合成引导保持一次固定 SQL，实际 Secret ARN／VersionId 按原专门边界准确绑定，凭据由获准方经原安全路径处理。用户按手册做三次探针以及撤回时两个零会话观察。 | 仅使用本窗独占的新实例。合成引导、准确凭据和可达来源具备后才进行相应步骤。此次范围不授予代理额外或自动取用 Secret 值、自动执行用户的核验连接或建立第二个源。未知结果不重放。 **T+20** 冻结前向。 |
| 解绑解保护 · 执行者 | 冻结后原范围读取 Cell Original、状态和变更集，核对 Cell 零写入及 **17** 项导出逐一零引用。收到用户第一次零会话及其已退出的回执后，仅对本窗新 RDS 执行原解绑解保护，变更集创建、执行各 **1 次**，再独立回读同一 RDS 保护已关闭。 | 对不上实例 ARN、`DbiResourceId`、阶段、回执时刻、零会话或退出状态时停止。若使用同一 CloudShell，仅延用既有临时连接路径到第二次核验，解保护后额外一次准确规则读回须确认唯一剩余入站是本单临时规则。 |
| 撤回与退役 · 执行者 | 收到用户第二次零会话、观察连接已退出后，关闭准确会话、撤准确入站、删准确环境，独立确认原 ENI 已释放后删源组，确认临时项全部退出和目标入站为零。CloudShell 控制台动作合计最多 **4 次**，显式 EC2 写入合计最多 **6 次**。最终退役仅按原范围由平台变更集创建、执行各 **1 次**，三阶段合计最多 **3 次 Create / 3 次 Execute**。 | 已启动来源同时查独立 CloudTrail 成功事件与 EC2 物理退出。确证从未启动时只做原账本和源清册分支，两次 RDS 证据缺失时保持未确认。撤回有未知、归属不符、事件迟到或超出限额时停止对应阶段，只按已批准的动作及时收尾本窗已确证对象。证据齐备并在 **T+50 前**才提交最终退役。 [独立读取 C1–C4](#t42-shared-trial-same-cloudshell-withdrawal-review) |
| 独立停费与留存 · 执行者 | **T+120 前**读回准确新 RDS 明确不存在、原 ALB ARN 明确不存在、原描述和原 ENI ID 两类查询均返回完整空结果，确认公网 IPv4 及临时来源已释放。额外独立读取沿用 C1–C4，一轮最多 **3** 个云侧读证单位，其中 EC2 最多 **2 次**。保留原 **129** 个标准窗口 CLI 只读单位、最多 **7** 个条件归属读证、**3** 个留存元数据读证。 | 以独立回读为准。逾时、缺证或仍有资源则记录准确物理 ID、最后确认点和可能继续计费项。已获准保留的试装资源最多留存 **24 小时**，从独立确认退出起算。留存到期的物理清理须按实际对象另批，本表只覆盖核对。 |

**预算和边界。** 两小时，新增费用上限 **USD 5**。保持原部署范围、现有两仓镜像、现行生产和旧业务资源。Cell 写入、IAM 变更、ECR 发布或删除、启动 Web／ECS／租户服务、真实订单领取均为零。仅获批后续阶段可以执行清单内真实动作，本轮只汇总，AWS 账户调用、数据库连接、试装、定窗均为 **0**。

**当时的确认范围。** 确认本表后，执行者完成本地回执衔接和离线验收，随后按本机 PowerShell `Get-Date` 定窗。RDS 回执在现场需要时由用户按手册提供。T4.2 保持 **进行中**。

<a id="t42-shared-trial-manual-rds-handoff-verified-1220"></a>

**合并范围已确认，手工回执衔接离线通过。** 用户确认「确认这份清单，开始吧」。第一次由用户出具的零会话且已退出的回执与原 Cell／17 项导出读证绑定，放行同一实例的解除保护。第二次回执绑定解除保护终态和独立枚举的唯一临时 5432 规则。只有实际来源撤回与独立读证也完成，才准备最终退役。本地入口从不代为执行用户核验 SQL。 [同窗入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs) · [定向测试](../tests/t42-first-open-shared-trial-window.test.mjs)

| 核对项 | 结果 |
|---|---|
| 离线验收 | **118／118** 通过。完整测试以合成 provider 响应贯通同一 CloudShell、三项探针、两次手工回执、解绑、CloudShell／ENI／规则撤回、ALB 和 RDS 停费。验证非零、错实例、观察未退出、提前撤回、缺独立证据及截止时停止。补充读取最多 3 个单位，其中 EC2 最多 2 次，原 26／129／7／3 和写入限额保持。 [回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-handoff-offline.result.json) · SHA-256 `974fd559e5e6f06e83cff3c1352558a886bd7fa8aafa7cb17e128f0dee1eee11` · [TAP](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-handoff-offline.tap) |
| 时间和在场 | 本机 PowerShell `Get-Date` 观测为 `2026-11-29T12:06:45.1842855-05:00`。原候选 **12:20–14:20**（均为用户本机同日时刻，已撤下），12:40 冻结，13:10 前提交退役，14:20 前独立停费。既有在场确认只到 13:00，当前未覆盖候选硬截止。原候选没有取得现场登录和在场延长确认。 [预检候选](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-1220.preflight.review.json) · [试装候选](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-1220.window.review.json) · SHA-256 `ff2da0579ea8d68e724b43aa16ea5924fe69f9260b08b81554ebfddd00baaf15` |
| Profile 与原事实 | 本地访问缓存只取元数据。短期缓存到本机 10:54:45，已有续期元数据，真实自动续期和身份回读走获批预检。本窗复用的 RDS 服务关联角色事实至本机 **12:23:16.610**，候选起点在其内。若候选错过且事实过期，下一候选重核该原对象，用新窗口额度和批准。 [本地核对回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-handoff-offline.result.json) |
| 实际范围 | AWS 账户调用、数据库连接、云写入、试装、排程均为 **0**。用户现场仅按手册交付实际去敏结果。封存旧请求与测试回执保留，Secret 的准确使用及留存资源到期处置保留原边界。 [用户核验手册](saas-first-open-rds-verification-runbook.md) |

**当时的用户指示。** 用户回复「窗口待定吧，等我通知」。本机 12:20–14:20 候选撤下，未定窗且未启动预检或试装。已确认的范围、118 项离线验收和原回执保留。收到用户通知后再用本机 PowerShell `Get-Date` 核对新窗口和动态事实。T4.2 保持 **进行中**。

<a id="t42-shared-trial-nov30-0900-window"></a>

**本机 11 月 30 日 09:00–11:00 窗口已登记，待预检。** 用户指定「11-30 9:00-11:00」。本机 PowerShell `Get-Date` 实读 `2026-11-29T23:07:53.5009749-05:00`，按同一设备偏移把候选换算为 `2026-11-30T14:00:00Z–16:00:00Z`。本机 **09:00** 开窗、**09:20** 冻结、**09:50 前**提交最终退役、**11:00 前**独立核对停费，新增费用上限 **USD 5**。原 11 月 29 日候选保持撤下。 [已确认的合并范围](#t42-shared-trial-remaining-scope-for-approval) · [118 项离线验收](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-handoff-offline.result.json)

| 开窗前核对 | 本次结果和待办 |
|---|---|
| 镜像扫描时效 | 固定扫描证据覆盖至 11 月 30 日 19:00:28.355 UTC，覆盖本次候选的 16:00 UTC 截止。沿用两仓固定摘要和已有验收。 [原试装请求表](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/execution.review.json) |
| CLI 和控制台覆盖 | 旧 CLI 外层会话止于本机 11 月 29 日 19:08:14，旧在场确认也不能覆盖这次。开窗前核对原 Profile `techlong-sandbox-user` 的新同身份会话及续期覆盖，控制台仍用 `techlong-sandbox-dev`，在场覆盖到本机 11:00。现有预检入口用旧材料返回 `T42_PREFLIGHT_WINDOW_COVERAGE`，当前没有签发可执行 Review。 [旧控制台与 CLI 会话回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/session-coverage.console-onsite-method.confirmed.json) |
| 原批读证刷新 | 已复用的 `AWSServiceRoleForRDS` 旧读证到本机 11 月 29 日 12:23:16.610，需用新窗口的同一权限和准确对象重核。沿用原 26 项预检上限。只有新覆盖证明、角色和同窗预检均通过，才推进首笔写入。 [上次窗口和有效期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/manual-rds-handoff-offline.result.json) |

**登记时范围及待办。** 本轮只登记时间并本地检查旧证据实际有效期，AWS 账户调用、数据库连接、试装及自动排程均为 **0**。开窗前核对本机时钟、同一 Sandbox 的新登录和角色读证，再走准确时段的预检。任一前提未满足时保持未试装。用户在现场按手册完成 RDS 核验。T4.2 保持 **进行中**。 [RDS 手工核验手册](saas-first-open-rds-verification-runbook.md)

<a id="t42-shared-trial-nov30-0900-readiness-review"></a>

**11 月 30 日 09:00–11:00 开窗复盘。暂不具备开窗条件。** 本机 PowerShell 实读 `2026-11-29T23:15:59.4848425-05:00`。已确认的范围、窗口、固定镜像及扫描时效、原栈和模板、两小时和 USD 5 上限继续有效。旧预检与 118 项回执均保留。 [复盘回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-readiness-offline.result.json) · SHA-256 `ed67d6fd3fa6ac70969b1a005727325a57b64e7d55ce8f1b65a2ae310ee40bab`

| 核对点 | 实际缺项与开窗判断 |
|---|---|
| 1. 新窗口预检 | 本地用 11 月 30 日的准确输入复现 `T42_PREFLIGHT_WINDOW_COVERAGE`。预检生成器仍绑定旧 CLI 外层有效期和旧 `AWSServiceRoleForRDS` 回执，消费端只接受 25 次实读、1 个续期单位、1 条旧事实。刷新登录后仍需接入可验证的新外层时效及准确角色读取，保留总上限 26，生成并绑定同一个新窗口的 Review、批准、登录和预检回执。历史时效方式可作为素材，确需额外云侧读时单独按对象、次数及停止点集中审批。预检须在 09:00 前做完，26 次各最多 20 秒的请求本身可占到 8 分 40 秒。 [预检入口](../ops/aws-sandbox/first-open-shared-trial-preflight.mjs) · [原 CLI 时效取证入口](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/run-session-coverage.mjs) |
| 2. 现场执行、CloudShell 和引导 | 本地有 CloudFormation 调用以及 CloudShell 下一步渲染和回执检查。尚缺一条明确的、同一进程能贯通预检、试装、交接和撤回的现场执行入口，以及原安全组操作、CloudShell 操作、固定引导的具体执行与读回衔接。启动前先落实该路径和准确凭据用法。只有实际新 RDS 建成并独立绑定后才会有托管 Secret ARN／VersionId，按原专门批准边界执行一次不回显的安全使用。值、真实数据和账号密码均不进入回执。若现场还需该实际版本批准，须预留到 T+20 前，不能把用户手工核验当成引导。 [原生同窗入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs) · [CloudShell 和引导门禁](../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs) |
| 3. 前向失败时仍能退场 | 已修复一个本地问题。CloudShell 和 RDS 已准确绑定后，即使首次前向探针明确失败，仍可按原门禁接收两次零会话回执，完成独立退出、退役与停费。新增用例和原流程合计 **119／119** 通过。另一个硬缺口仍在。若 RDS 尚未就绪就到 09:20，或 CloudShell 从未启动、绑定或已不可用，现有退出门禁拿不到两次零会话，未启动清册只证明来源无残留。首笔计费写入前，须有获准且可执行的这种失败分支退出，或者保持未试装。 [离线测试](../tests/t42-first-open-shared-trial-window.test.mjs) · [TAP](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-readiness-offline.tap) · SHA-256 `aebaf0dd6ef70a726798c383b507640ff72365d356a24ce4c5da5cd8e3b4b5c7` |
| 4. 09:20–09:50 退役关键路径 | 30 分钟内要完成 Cell 及 17 项导出回读、两次用户零会话、解绑、临时来源撤回、独立 CloudTrail 与最后变更集提交。补充 CloudTrail 额度仅一次，真实事件的准确会话／环境 ID 和到达时机还未现场验证。及时看到并绑定才放行，迟到、字段不符或缺失走已批停止规则。11:00 前停费以 RDS 明确不存在、ALB 和公网 IPv4／ENI 释放为准；备份、Secret 元数据及留存资源按原准确边界核对。 [补充回读入口](../ops/aws-sandbox/first-open-shared-trial-supplemental-reads.mjs) · [停费核对](../ops/aws-sandbox/first-open-shared-trial-resource-readback.mjs) |

**复盘时的范围和欠项。** 本轮只做本地复盘、修复前向失败退出门禁并回归。AWS 调用、凭据读取、真实数据库连接、云写入、试装和排程均为 **0**。先补齐表内可执行路径及需要明确的失败退出批准，再核对开窗前新登录和用户在场；现场用户继续按手册做 RDS 核验。任一首笔写入前门槛未满足时保持未试装。T4.2 仍为 **进行中**。 [RDS 手工核验手册](saas-first-open-rds-verification-runbook.md)

<a id="t42-shared-trial-nov30-local-execution-ready"></a>

**T4.2 三项本地补齐，集中待批。** 实读本机 PowerShell `2026-11-29T23:58:46.6396091-05:00`。保留本机 11 月 30 日 **09:00–11:00**、**09:20** 冻结、**09:50 前**提交退役、**11:00 前**独立核对停费及 **USD 5** 上限。保留原两栈、镜像和历史回执。 **144／144** 项定向离线测试通过。 [本地回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-complete-execution-offline.result.json) · SHA-256 `243473fb72fa7079cc7d696bf1683796afe890f8c59db680bf0b7df30daf3e71` · [离线 TAP](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-complete-execution-offline.tap) · SHA-256 `7ea9b88f5eee7dd6acd6fb2cd6af0016d91257c8380d75c5494f3440064bc11e`

| 完成项 | 离线证据和边界 |
|---|---|
| 新会话及 RDS 角色预检 | 旧 Review 原字节保持。新分支消费同窗、同身份、同凭据代际的独立覆盖回执和对应尝试文件。原 **26** 项全部实读，包含准确 `AWSServiceRoleForRDS`，旧事实复用与预检内续期单位均为 **0**。固定本机 AWS CLI 2.36.19 摘要，短凭据有效期须超过预检截止 **6 分钟**，逐次核对代际和已观测到期。测试包含 15 分钟短凭据、刷新错绑、过期、AWS 返回异常及旧回执保真。 [会话入口](../ops/aws-sandbox/first-open-shared-trial-fresh-cli-coverage.mjs) · [预检](../ops/aws-sandbox/first-open-shared-trial-preflight.mjs) |
| CloudShell、临时安全组和合成库引导 | 新增本机同一 Node 进程入口。只接受明确预检、开窗、分阶段变更集、临时资源操作、手工回执和停费动作。安全组和独立读取由原 Profile 精确派发。CloudShell 和固定合成引导通过一次性操作者交接，截止或未知结果不重试。Secret 元数据只绑新 RDS 实际 ARN 和 `AWSCURRENT` 版本，引导端交接只返回去敏回执。测试覆盖 6 次原 EC2 写入、4 次原控制台操作、一次引导、错版本及未知结果。现场三次验证与两次零会话仍由用户执行。 [同一进程入口](../ops/aws-sandbox/first-open-shared-trial-operator.mjs) · [来源操作](../ops/aws-sandbox/first-open-shared-trial-source-execution.mjs) |
| CloudShell 未启动时退役 | 已验证 09:20 后才确认前向的合成场景。只在本窗 RDS 独占且可用、固定栈终态明确、启动与数据库操作账本全零、Cell Original 和 17 项导出零引用、CloudShell 临时来源不存在的情况下，走独立网络读证。解保护前后各查实际目标入站及两个本窗应用 SG 的托管可见 ENI，均符合后才解保护或提交原直接退役。最后独立确认同一 RDS 明确不存在、ALB 原 ARN 和 ENI／IPv4 释放。该分支的证据来源为账本和网络。存在 ENI、修改结果不明、实例未绑定或到期即停止。 [证据门禁](../ops/aws-sandbox/first-open-shared-trial-no-source.mjs) · [整窗定向测试](../tests/t42-first-open-shared-trial-window.test.mjs) |

**请一次确认以下三组现场范围。** 固定 Sandbox `402010193138`、`ca-central-1`、Profile `techlong-sandbox-user` 及同一控制台主体 `techlong-sandbox-dev`。下列范围须绑定本机窗口、新 Review、对应审批和实际对象，旧执行槽均保持封存。

| 待批项 | 只允许的动作、次数和停止点 |
|---|---|
| A · 新登录覆盖和同窗预检 | 另批最多 **3 次**同身份定向只读，在本机 09:00 前执行。一次 `sts:GetCallerIdentity` 核对固定 IAM 稳定身份。一次 `cloudtrail:LookupEvents`，仅 `ca-central-1`、`CreateOAuth2Token`、本次本机登录实际前后时刻换算的 UTC 区间，单页最多 50 事件，匹配唯一同一 IAM、CLI 客户端和登录代际的成功记录。仅据该准确会话 ARN 做一次该区域 `signin:GetSession`，需同主体、CLI、ACTIVE 且外层时效覆盖 11:00。三项各一次，无分页或重试。通过后按已确认原 **26 项**做实读，同窗查准确 `iam:GetRole(AWSServiceRoleForRDS)`，预检无隐式续期额度。任一证据缺失、登记或登录不符、短凭据余量不足或到 09:00 均停。 |
| B · 同一进程的来源与一次合成引导 | 确认启用原单个 `techlong-t42-rds-verify` 环境及一个会话，固定原 VPC 和子网，仅向本窗独占 RDS 临时开放 TCP 5432，合计原 **6** 次 EC2 写入和 **4** 次控制台动作，各准确步骤最多一次。引导只对实际新实例 `techlong-sandbox-control-pg16`。前置元数据是该 RDS 托管 ARN 的一次 `DescribeSecret`，计入原窗口 **129** 个标准读单位。仅在实际归属、ARN 和准确 `AWSCURRENT` VersionId 已按原专门授权绑定后，允许一次不回显的 `GetSecretValue` 与一条执行原封存合成引导的 TLS 连接。凭据不进入聊天、交接 JSON 或日志。引导结果不明或无法安全交接即停止该动作。用户按手册独立完成现场核验。 |
| C · 从未启动来源的直接退役分支 | 另批零操作取证及受限的原解绑和直接退役。仅在确认新 RDS 独占且可用、CloudShell、临时组／规则、工作负载和 SQL 尝试全部为零时使用。目标入站仍在原标准选择器内。两个实际应用 SG 的独立 ENI 清册合并成一次准确 VPC＋组集合查询，解绑前后各一次，**2 次计入原 7 个条件归属读取**。C4 托管来源清册和 C3 ALB 原 ENI 读证各一次，落在原最多 **3 次**补充额度内。只用原直接退役模板，不使用留存策略替代或额外变更集。任一来源操作已发生、证据不全、资源不符或超时禁止启用本分支。 |

**批准前的范围。** 本轮 AWS 账户调用、实际凭据读取、数据库连接、云写入、排程及试装均为 **0**。离线合成回执未证明实际会话时效、CloudShell 事件字段和到达或物理停费。真实运行前仍需同一身份的新登录、用户可在场到本机 11:00、A 组和同窗预检均通过。RDS 的实际 Secret 版本在实例建成后按原边界绑定。请一次确认 A／B／C 准确范围，届时按本机 PowerShell `Get-Date` 核对开窗条件。原标准写入、两小时、USD 5、Cell 与真实客户操作界限保持。T4.2 仍为 **进行中**。 [RDS 手工核验手册](saas-first-open-rds-verification-runbook.md)

<a id="t42-shared-trial-nov30-0900-abc-approved-awaiting-login"></a>

**11 月 30 日 09:00–11:00 范围已批准，等开窗前新登录。** 用户明确批准第 6.1 节 A／B／C，要求新登录和原 26 项预检通过后才试装，RDS 现场核验由用户完成。已按本机 PowerShell 记录 `2026-11-30T00:07:13.7282177-05:00`，复核本机 **09:00** 开窗、**09:20** 冻结、**09:50 前**提交退役、**11:00 前**独立停费和 **USD 5**。 [A／B／C 批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-0900-abc.scope-confirmed.json) · SHA-256 `8eea4ee96c8cdf45a0de412b6abc057227abc708f7d42f9401c6fb4f95a78b96`

| 检查点 | 复核结果及待办 |
|---|---|
| 静态执行材料 | 已核原范围、扫描时效、固定 AWS CLI 摘要和已有 144 项离线回执。准备好同一进程的前向 JSONL 输入，将两份 Original 作为 UTF-8 原文传入并验证原摘要一致，经合成操作入口回读后得到原前向模板摘要 `c1edb62d6c7077720eb93d3d5f2e2fc5b10fe77d2c65dc227d6fd9b5e57798f9`。 [前向输入](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-0900.render-forward.ndjson) · SHA-256 `3afea1c5e094a5a5b10e6b1d2951f95a16ab4d366ac18862cc93714ddf8f15df` |
| A 组新 CLI 登录 | 等用户在开窗前以 `techlong-sandbox-user` 完成真实新登录，记录登录前后本机 PowerShell `Get-Date -Format o`。短凭据必须实际有效到本机 **09:06 之后**。若本次仍为 15 分钟凭据，宜在本机 **08:52 左右**登录。取得真实时间与新凭据代际后才绑定精确读证 Review 并依序执行最多 3 次已批准只读。此时尚无当窗代际、会话 ARN 或实际网络回执。 [A 组范围](#t42-shared-trial-nov30-local-execution-ready) |
| 新 Review、控制台和预检 | A 组通过后生成共用同一时间与审批绑定的预检和窗口 Review。再用同一 Sandbox 控制台身份 `techlong-sandbox-dev` 实登，记录实际前后时刻并确认用户在场至本机 11:00。随后原 **26** 项须在 **09:00 前**通过，包括新 RDS 服务关联角色。记录真实批准和绑定时刻，合并范围已批准，旧登录、旧 Review 和旧预检均不重放。 |
| 条件式试装与结果 | 实际登录和预检通过后才提交首笔写入。B 组引导版次只能从新 RDS 实际 ARN 和版本绑定。C 组只用于原零尝试及独立读证满足的分支。用户按手册核验 RDS。按原冻结、提交及停费截止保留阶段证据。未满足写入前门槛时保持未试装。 [手工核验](saas-first-open-rds-verification-runbook.md) |

**当时的待办。** 截至上述本机时刻，AWS 账户请求、实际凭据读取、数据库连接、云写入、试装和自动排程均为 **0**。唯一下一步是开窗前取得真实的新 CLI 登录时间和代际，走已批 A 组再接同窗预检。T4.2 保持 **进行中**。

<a id="t42-shared-trial-nov30-0900-closed-before-preflight"></a>

**11 月 30 日 09:00–11:00 已在开窗前门槛关闭。** 用户报告刷新 `techlong-sandbox-user` 并确认在场至本机 11:00。收到的登录前、登录后值均为「[时间]」，无法绑定 A 组唯一事件查询范围。实际 PowerShell `Get-Date` 为 `2026-11-30T09:13:36.1816457-05:00`，已过本机 09:00 截止。本工作区无本窗会话覆盖、预检或试装的占位／尝试记录。 [关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-0900.window.closed.json) · SHA-256 `b7aa78f721da139172a54cd3d260ef7d943441269f03fb3f1da0e8aa4beac624`

**窗口关闭时的范围。** A 组 **0／3**，预检 **0／26**，AWS 账户调用、实际凭据读取、数据库连接、云写入、试装和自动排程均为 **0**。原范围和离线回执保留。已确认的在场覆盖只到本机 11:00，当前余量不足以容纳另一个完整两小时。等用户确认新窗口后再按本机 `Get-Date` 绑定当窗新登录、证据和批准。两小时及 **USD 5** 上限保持，T4.2 保持 **进行中**。

<a id="t42-shared-trial-nov30-stepwise-identity"></a>

**分步核对已实证 CLI 身份。** 根据用户要求「现在开始」并「走一步算一步」，先核对本机刷新缓存和同一个 CLI 身份。原 09:00 窗口及其预检槽继续保持关闭。核对时短凭据本机到期 `09:27:26`。本机 `2026-11-30T09:19:43.7044771-05:00` 到 `2026-11-30T09:19:45.7354719-05:00` 执行 **一次**精确 `sts:GetCallerIdentity`，确认 Sandbox `402010193138`、IAM `techlong-sandbox-dev` 和凭据代际未变。配置 Profile 仍为 `techlong-sandbox-user`、区域 `ca-central-1`。 [单次身份回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-sts-identity.result.json) · SHA-256 `ebc34cf23e24329f4a070aa3a11291be2ee8556320925c7e9cafdf02e179c0c2`

**当时的范围及待办。** 此次为独立一步，CloudTrail、SignIn 会话读证、正式预检、数据库连接、云写入、试装和排程均为 **0**。下一步只取得实际的登录事件区间，再按准确时段推进同身份会话读证。两小时窗口与在场覆盖留到实际试装前核对。原费用上限 USD 5、离线回执和关闭窗口记录保留。T4.2 继续 **进行中**。

<a id="t42-shared-trial-nov30-stepwise-cli-login-timed"></a>

**分步 CLI 登录已取得实际区间。** 由本机固定 Profile 启动一次 CLI 浏览器登录并自动计时。PowerShell `Get-Date` 实读 `2026-11-30T09:22:40.8532070-05:00` 至 `2026-11-30T09:22:57.3440455-05:00`。程序成功退出，新凭据代际与前一条不同，Profile 仍绑定 `techlong-sandbox-dev`。短凭据到期为本机 `09:37:57`。单次登录属于认证动作，当前该步尚未发出定向 AWS 资源读证。 [登录回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-cli-login-20261130092240.result.json) · SHA-256 `456688a5c213d9d7173b7dafa7fdc6efdde20d75d58e4ce12c83b7771cee9c82`

**当时的范围及待办。** 按准确区间推进分步 CLI 会话有效期核对。该步的正式预检、数据库连接、云资源写入、试装及自动排程均为 **0**。

<a id="t42-shared-trial-nov30-stepwise-cli-coverage-result"></a>

**分步 CLI 会话有效期核对。** 本机 PowerShell `Get-Date` 实读 `2026-11-30T09:28:37.4096960-05:00` 至 `2026-11-30T09:28:42.9954802-05:00`。固定 Profile `techlong-sandbox-user`、Sandbox `402010193138`、区域 `ca-central-1`。三次定向只读各执行一次。STS 确认 `techlong-sandbox-dev`，CloudTrail 在实测登录区间内匹配到唯一登录事件，SignIn `GetSession` 返回后未通过本地会话绑定及有效期校验，回执为 `T42_STEPWISE_CLI_SESSION_BINDING_OR_EXPIRY`。当前能确认的缓存短凭据到期为本机 `09:37:57`，CLI 登录会话到期仍待确认。 [三次只读回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-cli-coverage-20261130092240.result.json) · SHA-256 `3fde88922a58f5bad089ff2f5b2e05710be7960853eecc39f22eb56f0e377532`

**已查到的证据缺口。** 本次回执只保留合并失败码，无法确认实际失败字段。从已封存模型核对，`status`、`clientType`、`issuedInRegion` 和 `lastUsedAt` 是可选返回字段，本地校验要求其齐备。这个差异待离线验证。 [固定 SignIn 响应模型](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/coverage-source/models/signin/2023-01-01/service-2.json)

**当时的范围及待办。** AWS 定向只读 **3／3**，没有重试。正式预检 **0／26**，数据库连接、云资源写入、试装及自动排程均为 **0**。两小时与 USD 5 上限保持，原窗口及其执行槽继续关闭。当时待补逐字段脱敏诊断和离线验证。

<a id="t42-shared-trial-nov30-cli-session-diagnostics-offline"></a>

**GetSession 逐字段诊断已离线通过。** 沿用现有 CLI 会话取证入口。校验不通过时另写 `.session-diagnostics.json`，记录相应审批与清单摘要、已用请求数、字段名和固定失败原因。响应原文、用户与会话 ARN、令牌和值均不进入诊断。原成功回执、会话绑定、时序、覆盖期和单次执行条件保持。固定模型允许缺少的四项仍按原条件拒绝。本次没有旧响应原文，仍无法判断上次失败字段。 [实现](../ops/aws-sandbox/first-open-shared-trial-fresh-cli-coverage.mjs)

**离线证据。** `node --test tests/t42-first-open-shared-trial-preflight.test.mjs tests/t42-first-open-shared-trial-profile.test.mjs` 共 **34 项通过**。九组响应样本与旧判定等价，覆盖固定值不符、缺字段、类型错误、时间顺序、刚好到期和超过门槛。失败只留脱敏诊断，既不签发成功回执也不开放原执行槽。成功分支和原 26 项预检入口以模拟数据回归。 [预检和诊断测试](../tests/t42-first-open-shared-trial-preflight.test.mjs) · [Profile 测试](../tests/t42-first-open-shared-trial-profile.test.mjs)

**当时的范围及待办。** 当轮只改本地 JS、合成回归及文档。AWS 调用、认证启动、数据库连接、云资源写入、现场预检、试装和排程均为 **0**。当时待新批准定向复核同一 Sandbox 身份的 CLI 会话到期。

<a id="t42-shared-trial-nov30-cli-session-diagnostics-recheck"></a>

**获批的三次定向只读已完成。** 原短凭据已进入自动续期区间，按同一固定 Profile 完成一次新 CLI 登录，本机 PowerShell `Get-Date` 实读 `2026-11-30T09:38:32.4658651-05:00` 至 `2026-11-30T09:38:42.2068636-05:00`，新短凭据到期为本机 `09:53:41`。本机 `2026-11-30T09:43:48.5344650-05:00` 至 `2026-11-30T09:43:54.3783850-05:00` 按序执行 `sts:GetCallerIdentity`、`cloudtrail:LookupEvents`、`signin:GetSession` 各一次。固定 Sandbox `402010193138`、`ca-central-1`、`techlong-sandbox-user` 及原 IAM 身份。CloudTrail 在实测区间内匹配到唯一会话。 [新登录回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-cli-diagnostics-recheck.login.result.json) · SHA-256 `47c0e32969e3109d03044f1f92174ac2ebefbdc990d23aec89d70a03ab4f7121`

**实际阻塞。** GetSession 逐项诊断只报 `lastUsedAt: MISSING`，其余判定通过。封存模型将该字段定义为可选的上次刷新时间，现有校验要求返回。回执按该次批准只保留失败字段和原因，未留存提供者的 CLI 登录会话到期值，未生成通过证明。本次缺字段结论仅适用于这次回包。 [定向只读回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-cli-diagnostics-recheck.reads.result.json) · SHA-256 `0abd47f45470d4ae02b343fd22b3d38041ecac2568725d7d8e082f2d5bb5ec9c` · [固定响应模型](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/coverage-source/models/signin/2023-01-01/service-2.json)

**当时的范围及待办。** 同一 Profile 认证启动 **1**，已批准定向只读 **3／3**，重试、云资源写入、现场预检、数据库连接、试装及自动排程均为 **0**。当时待在本地按固定模型区分 `lastUsedAt` 缺省和时间矛盾，旧请求槽保持已消费。

<a id="t42-shared-trial-nov30-cli-last-used-optional-offline"></a>

**首次登录的可选刷新时间已适配。** 固定 SignIn 模型中 `lastUsedAt` 表示上次刷新。GetSession 完全省略该字段时仍按原入口核对固定 Sandbox IAM 身份和区域、唯一 CloudTrail 会话、`ACTIVE` CLI 状态、签发时刻和到期覆盖。签发时刻独立核对不晚于登录事件及观察时刻。字段返回时必须为整数秒，且不得早于签发或晚于观察。显式 `null`、类型不符和时序矛盾均拒绝。仍输出原成功回执或单独的脱敏失败诊断。 [实现](../ops/aws-sandbox/first-open-shared-trial-fresh-cli-coverage.mjs)

**离线证据。** `node --test tests/t42-first-open-shared-trial-preflight.test.mjs tests/t42-first-open-shared-trial-profile.test.mjs` 共 **34 项通过**。模拟省略刷新时间可生成原格式成功证据并由原 26 项预检入口消费。覆盖缺省同时签发时间不符、会话绑定错误或到期不足，以及显式空值、非法类型和时序矛盾。失败回执继续脱敏，同一槽不会重试。 [预检及诊断测试](../tests/t42-first-open-shared-trial-preflight.test.mjs) · [Profile 测试](../tests/t42-first-open-shared-trial-profile.test.mjs)

**当时的范围及待办。** 只改本地 JS、合成回归及文档。AWS 调用、认证启动、现场预检、数据库连接、云资源写入、试装和排程均为 **0**。当时待按新批准定向复核实际 CLI 会话到期。

<a id="t42-shared-trial-nov30-cli-actual-expiry-verified"></a>

**已实证 Profile 原生续期。** 本机 PowerShell `Get-Date` 实读 `2026-11-30T09:50:34.4489362-05:00` 至 `2026-11-30T09:50:36.7837306-05:00`，固定 `--profile techlong-sandbox-user` 调用一次 STS，确认 `techlong-sandbox-dev` 的账户、ARN 与稳定身份一致，区域为 `ca-central-1`。观测到一次原生续期换代，短凭据本机到期从 `09:53:41` 延至 `10:05:36`。本人重新登录次数为 **0**。 [续期及身份回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-cli-expiry-after-optional-fix.identity.result.json) · SHA-256 `e6a5cdfa6530b04c048d8e1f156bf7b70ac4d84c9a4d0e1c89d2177ac4d1bec9`

**实际 CLI 登录会话到期已确认。** 本机 `2026-11-30T09:55:46.7992518-05:00` 至 `2026-11-30T09:55:50.7316530-05:00` 查询一次 CloudTrail，匹配唯一成功的原生续期事件，再查一次同一会话的 SignIn GetSession。`ACTIVE` CLI 会话通过准确身份与会话、区域及时间校验。服务端报告的到期为本机 **11:48:36**，UTC 为 `2026-11-30T16:48:36.000Z`。回读时余量约 **1 小时 52 分 45 秒**，短于完整两小时试装。 [会话到期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-stepwise-cli-expiry-after-optional-fix.reads.result.json) · SHA-256 `df50f4068db65c4494df10ea032aa40d13a2fe9f76b1c4fee14824602810d714`

**当时的范围及待办。** 定向只读 **3／3**，另有同一 Profile 随 STS 原生续期 **1**。重试、现场 26 项预检、数据库连接、云资源写入、试装及排程均为 **0**。当时待确认新窗口和在场覆盖，原 09:00–11:00 窗口及已消费槽保持关闭。

<a id="t42-shared-trial-on-demand-start"></a>

**T4.2 改为就绪后启动。** 按用户 11 月 30 日的调整，取消提前挑选及凑满两小时的日历时段。由本机 PowerShell 实际时间与当次 CLI、控制台在场及依赖证据的有效期限锁定收尾截止。120 分钟只作为最长试装上限，覆盖不足时优先缩短前向阶段，保留原最迟提交退役与独立停费之间的 70 分钟预算。70 分钟为操作预算，现有证据没有证明实际退役耗时。控制台登录、RDS 现场核验及退出交接按既定责任执行。

**就绪启动入口已接通。** 预检程序使用 `--prepare-on-demand-coverage`，根据本机 `Get-Date`、当次会话有效期、控制台在场覆盖和固定证据有效期计算本次边界。内部按变更集名称所需的分钟粒度绑定同一次执行。收到准确会话回执后 `--prepare-from-coverage` 复用本次计算结果生成原 26 项预检清单。用户无需提供计划开始时间。前向最多 20 分钟，收尾截止可早于启动后 120 分钟，原退役准备 30 分钟、提交后独立停费 70 分钟的预算保持。旧清单可按原字节重建，原预检选择器、云写次数、预算、单次槽和禁止重放条件保持。 [入口](../ops/aws-sandbox/first-open-shared-trial-preflight.mjs) · [时序校验](../ops/aws-sandbox/first-open-shared-trial-timing.mjs)

**离线验收及现场缺项。** 预检、Profile、窗口、操作者、无验证来源退出、补充回读和到期七套定向测试共 **75 项通过**。模拟 110 分钟的完整时序，可留 10 分钟前向、30 分钟退役准备、70 分钟独立停费，原 26 项模拟预检通过。会话、退役或控制台覆盖不足、任一时限被篡改时停止。本机 `2026-11-30T10:04:57.9616288-05:00` 按已有证据离线代入，CLI 外层到期为 `11:48:36`，历史控制台在场只确认到 `11:00`，只余约 55 分钟，即使不计前向也不足原独立停费预算。入口返回 `T42_PREFLIGHT_ON_DEMAND_WITHDRAWAL_COVERAGE`。 [预检和时序测试](../tests/t42-first-open-shared-trial-preflight.test.mjs) · [撤回回归](../tests/t42-first-open-shared-trial-window.test.mjs)

**当时的范围及待办。** 当轮限本地 JS、文档和模拟验证，AWS 调用、数据库连接、云写入、现场预检、排程及试装均为 **0**。当时待取得可绑定当前场次的覆盖证据。

<a id="t42-shared-trial-on-demand-a-coverage-stopped"></a>

**本次现场准备及 A 组批准。** 用户要求当场开始。固定 Sandbox `402010193138`、`ca-central-1`、`techlong-sandbox-user` 完成一次 CLI 登录，本机 `2026-11-30T10:08:48.6831752-05:00` 至 `2026-11-30T10:08:56.8413499-05:00`，新短凭据到本机 `10:23:56`。本机 `2026-11-30T10:10:28.8165874-05:00` 记录用户批准本次 A 组及可在场到独立停费完成、最迟本机 `12:07`。本机计算的拟开始为 `10:17`，拟前向冻结为 `10:27`、退役提交为 `10:57`、独立停费截止为 `12:07`。 [A 组清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-field-start.cli-coverage.review.json) · SHA-256 `377cdd1044ac14ed3186cd5cd3e57499008859a0a5bd38f291999608384f8349` · [回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-field-start.cli-coverage.approved.json) · SHA-256 `70f8fc0752b10682e6d493daebc48dd4dc17fb323d6f269c1ba13c4add85cd5d` · [在场确认](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-field-start.console-availability.confirmed.json)

**会话覆盖失败，预检前关闭。** 本机 `2026-11-30T10:14:06.9278780-05:00` 至 `2026-11-30T10:14:12.5885324-05:00` 按已批准范围执行 STS、CloudTrail、GetSession 各一次。固定身份和唯一登录事件已匹配。GetSession 只有 `expiresAt: INSUFFICIENT_COVERAGE`，即提供者到期未越过本次本机 `12:07` 截止。失败诊断未保存当前会话到期值，先前 `11:48:36` 仅对应之前的回执。此次短凭据刷新或登录本身不能证明外层会话覆盖。 [本次 A 组结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-field-start.a.result.json) · SHA-256 `fe05a04cfcafd01e9922e80d682e584d717c05307d7f32204634787554e57d72` · [逐字段诊断](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/cli-coverage-20261130T151700000Z.session-diagnostics.json) · SHA-256 `bcbf984bf172fce06e9b7e6cc314409bb8aba75bba3e1503b2c52b5a150fc107`

**当时的范围及待办。** 一次 CLI 登录，A 组 **3／3**。正式控制台证据未消费，现场原 26 项预检 **0／26**，AWS 资源写入、数据库连接、试装及排程均为 **0**。本轮候选在收到不充分的会话证据后立即关闭，已用尝试槽保持封存。当时待同一 Sandbox 身份的新定向只读先记录实际 CLI 会话到期，再据已实测值自动计算启动时限。安排当次正式控制台交接及原 26 项实读需以可覆盖撤回为前提。两小时预约已取消，USD 5 上限保持，T4.2 继续 **进行中**。 [本次关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-field-start.window.closed.json) · SHA-256 `c638b2a07428d1c565c73ee5023fbd436500528884f0e4c63e6d04e8faf6ce43`

<a id="t42-shared-trial-on-demand-actual-expiry-too-short"></a>

**实际 CLI 会话到期已读回。** 同一短凭据代际复用已验证的 STS 身份，按原实测登录区间查询 CloudTrail 一次，唯一匹配后读取精准会话的 SignIn GetSession 一次。本机 `2026-11-30T10:17:37.3899266-05:00` 至 `2026-11-30T10:17:41.3470923-05:00` 完成。本次会话 ARN 摘要与上次不同，AWS 报告的外层到期仍为本机 **11:48:36**，UTC `2026-11-30T16:48:36.000Z`。本轮证据限实际到期，未作为正式试装覆盖回执。 [实际到期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-observe-exact-cli-expiry.result.json) · SHA-256 `2eb48c159a69023962565e37f495571bbe0ac00b0a93a5ab3de1dac615d6f57d`

**就绪时限实算。** 回读完成时余量约 **90 分 54 秒**。用户此次在场承诺至本机 `12:07`，目前先到的是 CLI 到期。即使不计前向和预检，也不足原退役准备 30 分钟与独立停费回读 70 分钟。使用本机 `2026-11-30T10:18:30.0943457-05:00` 代入真实值，入口返回 `T42_PREFLIGHT_ON_DEMAND_WITHDRAWAL_COVERAGE`。 [就绪时限回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-observe-exact-cli-expiry.readiness.result.json) · SHA-256 `011d2f8b3f428f10f797aa768f22267fdd579b3517230e2239bdaad3e71acab5`

**当时的范围及待办。** AWS 定向只读 **2／2**，新登录、新原生续期、正式控制台交接、现场 26 项预检、数据库连接、云资源写入、试装及排程均为 **0**。本次 A 组及其候选保持关闭。当时待核对同一身份独立登录能否取得新的外层有效期。

<a id="t42-shared-trial-on-demand-isolated-login-awaiting-user"></a>

**独立浏览器已启动，登录未完成。** 本机 PowerShell `Get-Date` 实读 `2026-11-30T10:21:32.3743484-05:00` 至 `2026-11-30T10:24:03.0596719-05:00`。固定 Sandbox Profile `techlong-sandbox-user` 和 `ca-central-1`，使用新 Edge InPrivate 专用资料目录及原生同设备 CLI 登录。已本地观察到新资料目录和独立 Edge 进程，固定 IAM 绑定仍为 `techlong-sandbox-dev`。等待本人完成的本地 CLI 请求达到超时并退出，短凭据代际未变。本人认证是否完成、此次外层期限均未得到证据。 [独立登录回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-isolated-login.result.json) · SHA-256 `7c3aae9a3a9e39c4c9fad25601e9565d0fbd70261804dfc4d70eee4f464b45b0`

**当时的范围及待办。** 认证发起 **1**，AWS 资源定向读写、现场 26 项预检、数据库连接、试装和排程均为 **0**。当时待本人完成独立登录并核对实际外层会话。

<a id="t42-shared-trial-on-demand-isolated-login-verified"></a>

**本人报告本机回调错误后，独立登录已完成。** 第一次重试的 Windows 浏览器参数含分号，独立资料目录未创建，该 CLI 进程于本机 `2026-11-30T10:28:52.2718819-05:00` 停止，未换代。修正参数后用新的独立 Edge InPrivate 资料目录重新发起一次请求，在本机 `2026-11-30T10:29:15.2198055-05:00` 至 `2026-11-30T10:30:21.3760311-05:00` 完成。实测 CLI 退出码为 0，固定 IAM 绑定和独立浏览器进程均确认，短凭据换代且本机到期为 `10:45:21`。被动监听快照未捕获回调端口，完成依据是同设备 CLI 正常退出与缓存换代。 [首次重试回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-isolated-login-retry.result.json) · [成功重试回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-isolated-login-retry-callback.result.json) · SHA-256 `ac11436f3d8bb42d452684c4314c1b4e8d20c9a0911d3dcd9367cc83f5d989ca`

**新外层有效期已实证。** 本机 `2026-11-30T10:35:32.8484532-05:00` 至 `2026-11-30T10:35:38.5656824-05:00` 在 `ca-central-1` 执行固定 STS、当前实际时段 CloudTrail、准确 SignIn GetSession 各一次，身份仍为 `techlong-sandbox-dev`。GetSession 确认新会话 ACTIVE，外层到期为本机 **22:30:20**，UTC `2026-12-01T03:30:20.000Z`。 [实际到期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-isolated-login-retry-callback.reads.result.json) · SHA-256 `04f965883301c047a8b33bbcedbd393b5a8ec2fd83b77946fa16fa4d0703eff2`

**当时的就绪时限。** 用户此前确认在场至本机 `12:07`，本次读回时剩 **91 分 21 秒**，即使不计前向或预检也少于原 30 分钟退役准备和 70 分钟独立停费核对。按真实期限代入就绪入口返回 `T42_PREFLIGHT_ON_DEMAND_WITHDRAWAL_COVERAGE`。本轮两次本地 CLI 发起中只有修正后的独立登录成功，AWS 资源定向只读 **3／3**，现场预检 **0／26**，数据库连接、资源写入、试装与排程均为 **0**。当时待确认当次控制台在场覆盖，按本机实测时间绑定准确试装范围和原预检。旧批准槽保持关闭，USD 5 保持，T4.2 继续 **进行中**。 [就绪时限回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-isolated-login-retry-callback.readiness.result.json) · SHA-256 `0b7434154ced1df564755946658ff3e0247bc00dd97b383e6c2a05f2fa1fb7a6`

<a id="t42-shared-trial-on-demand-current-field-a-review"></a>

**在场已确认和短凭据已续期。** 本机 `2026-11-30T10:39:25.4366541-05:00` 记录用户在场到独立停费核对完成，替代之前的 12:07。此次没有把在场确认作为正式控制台登录或试装范围批准。使用同一 `techlong-sandbox-user` Profile 在本机 `2026-11-30T10:40:36.1362499-05:00` 至 `2026-11-30T10:40:38.3523413-05:00` 观察到原生短凭据换代，本机到期 `10:55:38`。凭据输出丢弃，AWS 资源定向读写均为零。 [在场确认](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-current-field.console-availability.confirmed.json) · [自动续期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-current-field.renewal.result.json) · SHA-256 `df9dcd4227cac61df63f323fe9f40d9d35bc738cee10ec170f06f88d743fd260`

**此次 A 组清单。** 固定 Sandbox `402010193138`、`ca-central-1` 和稳定 IAM 身份。STS 一次，CloudTrail 对本次实测续期区间 UTC `2026-11-30T15:40:36.000Z` 至 `2026-11-30T15:40:38.000Z` 做一次 `CreateOAuth2Token` 查询（最多 50 项，无翻页），唯一匹配后同区域 GetSession 一次。程序计算开窗最早为本机 `10:49`，前向冻结 `11:09`、退役提交 `11:39`、独立停费最晚 `12:49`，实际可提前结束。本机 `10:49` 后本组及绑定预检关闭，已用槽不重用。 [A 组清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-current-field.cli-coverage.review.json) · SHA-256 `6f470d42a634d7dc6509bd08cfc3671e2b2240c05de383c59175f91fda7b1390`

**A 组实证通过，待正式控制台交接。** 获批后三次定向只读在本机 `2026-11-30T10:45:50.0485876-05:00` 至 `2026-11-30T10:45:55.8145956-05:00` 全部通过。正式 A 组证明已绑定本次实际续期代际及试装截止，CLI 外层到期仍为本机 `22:30:20`。认证原生续期 **1**，定向只读 **3／3**。 [A 组结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-current-field.a.result.json) · SHA-256 `48d50b782840f5737814a190ce23c77c9c99e889c86b972b5eba047266b0f631` · [正式覆盖证明](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/cli-coverage-20261130T154900000Z.result.json)

<a id="t42-shared-trial-on-demand-current-field-no-console-before-cutoff"></a>

**本次预检前关闭。** 已于本机 `2026-11-30T10:46:29.5545810-05:00` 发出正式控制台交接及合并清单。到本机 `10:49` 仍未收到本次登录完成及清单批准，本机 `2026-11-30T10:49:47.7530958-05:00` 登记关闭。本轮原生续期 **1**、A 组定向只读 **3／3**，正式预检 **0／26**，数据库连接、云写入、试装均为 **0**。保留 A 组通过的回执及旧时限，旧窗口不重放。 [当次试装合并清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-current-field.combined-scope.pending.json) · SHA-256 `89031d70e7c5d477b5212639bb730dcfe0f4e798b867d65f7ae08d7912384f7b` · [本次关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-current-field.window.closed.json) · SHA-256 `ecb22e65eefdb5c5107e6d63788927d0141afa16f1bff36be87411a958df1a43`

**当时的范围及待办。** 用户已确认可在场到独立停费核对完成。稳定身份及 CLI 外层到期已实证。当时待重新绑定正式控制台、准确批准与预检。

<a id="t42-shared-trial-on-demand-parallel-approval"></a>

**正式 A 组和控制台可并行准备。** 上轮在 CloudTrail 和 GetSession 完成后才出合并清单，给控制台及审批仅留约三分钟。现行入口先按准确 A 组清单、已实测的外层到期和原 26 项选择器生成本轮预检及试装合并范围。用户可在 A 组事件等待期间完成控制台和同一份清单的批准。实际预检仍在 A 组正式覆盖回执落盘后才领取当次执行槽，必须匹配当次 A 组清单及批准摘要、凭据代际、实际到期和原时限。旧清单仍可按原字节重建，原请求上限、USD 5、撤回和停费边界保持。 [预检入口](../ops/aws-sandbox/first-open-shared-trial-preflight.mjs) · [试装入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs)

**离线验收。** 预检、试装窗口、操作者入口和 Profile 共 **57 项通过**。覆盖控制台先完成且 A 后验、缺正式 A 回执、错误 A 清单或批准、凭据换代和旧封存原字节。 [定向回归](../tests/t42-first-open-shared-trial-preflight.test.mjs)

**当次在场交接、A 组及试装范围已合并。** 已记录短缓存先有代际变化，本机 `2026-11-30T11:01:17.5606180-05:00` 至 `2026-11-30T11:01:21.1365478-05:00` 在固定 Profile 实证一次原生续期，短凭据本机到期 `11:16:20`。准确合并清单在本机 `2026-11-30T11:01:33.2315687-05:00` 已生成，正式控制台交接在 `2026-11-30T11:01:44.0552084-05:00` 发出。清单包含本轮 A 组三项、原 26 项预检、平台试装、原撤回及停费，实际 Secret 版本后绑另批。计算的时限为 `11:10` 前完成预检、`11:30` 前冻结、`12:00` 前提交退役，最晚 `13:10` 独立停费。 [当次合并清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-parallel-field.combined-scope.pending.json) · SHA-256 `ee1d5a90d4f084afd6879de3496ebb0b2c3e1b473cf1c085480720cbff797f4f`

**当时的范围及待办。** 原生续期观察 **1**。云写入、预检、数据库连接和试装尚未启动，当时待当次控制台登录与合并批准。

<a id="t42-shared-trial-on-demand-parallel-live-preflight"></a>

**并行交接和正式预检通过。** 本机 `2026-11-30T11:05:14.7380609-05:00` 记录用户完成同身份控制台登录并批准合并清单。A 组三项在本机 `2026-11-30T11:06:28.5592349-05:00` 至 `2026-11-30T11:06:34.6255715-05:00` 执行，确认准确 Sandbox 身份、会话和截止覆盖。随后使用同一短凭据代际在本机 **11:07:31** 完成正式预检，原 **26／26** 项均通过，无隐式续期或历史事实复用。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-parallel-field.trial.approved.json) · [A 组回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-parallel-field.a.result.json) · [预检回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-20261130T161000000Z.result.json) · SHA-256 `00a04d0f488bf9e1fb9797e2714d0bf4eb5294748f954b30d673e1c9a9560419`

**当时的继续点。** 同一操作者进程获准在本机 `11:10` 后按范围试装，`11:30` 前冻结，`12:00` 前提交退役，`13:10` 前独立核对停费。

<a id="t42-shared-trial-on-demand-parallel-render-input-closed"></a>

**已开试装槽，停止在首笔云写入前。** 试装槽在本机 `11:10:14.616` 绑定已通过的 26 项回执。随后的终端工具安全审查因完整渲染输入约 18 KB 拒绝转发，操作者只收到打开槽与结束两条控制命令。本轮试装槽保留，其日志中无前向、撤回、资源读回或写入尝试。已关闭操作者进程。A 组 **3／3**、预检 **26／26**，预检后 AWS 资源读取、云写入、数据库连接、实际云端试装均为 **0**。 [试装槽回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1110.attempt.json) · SHA-256 `40935f31241a9002cd2c30441f4248052e52bef6d4bfa7eba2a7adf06a907b12` · [本次关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-parallel-field.window.closed.json) · SHA-256 `7d9a08787e97aae47c275ad395fe755fff651c128931936bd1684733db3fcad5`

**本地输入接入已修正。** 会话内短命令 `renderForward` 可读取同一份固定本地封存原件，核对原字节 SHA-256，再沿用现有模板、栈差异和当次批准核对。封存件原字节保持。验证缺试装槽时拒绝、准确封存入参直达渲染、原内联路径兼容。原四套定向测试共 **58 项通过**。该修正仅离线验证，未重用本次槽。 [操作者入口](../ops/aws-sandbox/first-open-shared-trial-operator.mjs) · [封存输入](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-0900.render-forward.ndjson) · [操作者测试](../tests/t42-first-open-shared-trial-operator.test.mjs)

**当时的待办。** 使用修正入口绑定当次试装和独立停费，旧槽和旧批准保持封存。

<a id="t42-shared-trial-on-demand-sealed-render-pending"></a>

**使用封存输入的当次合并清单已生成。** 固定 Profile 在本机 `2026-11-30T11:15:17.9659036-05:00` 至 `2026-11-30T11:15:19.9452927-05:00` 完成一次原生短凭据续期，实际到期 `11:30:19`。本机 `2026-11-30T11:15:41.0174764-05:00` 生成本轮合并范围，绑定本次 A 组、原 26 项预检、固定操作者源码摘要及封存原件。前向用短命令 `renderForward`。同身份控制台交接在 `2026-11-30T11:15:58.5194514-05:00` 发出。试装最早本机 `11:24`，冻结 `11:44`、退役提交 `12:14`、独立停费最迟 `13:24`。 [当次合并清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-sealed-render-field.combined-scope.pending.json) · SHA-256 `336f3a259221abe69d11f94365594ed59f23210e8ac98e2caa756d141bfd9ced`

**当时的待办。** 原生续期 **1**。当时待同一合并清单批准和当前本人控制台交接。

<a id="t42-shared-trial-on-demand-sealed-render-live"></a>

**合并清单获批并通过实测预检。** 本机 `2026-11-30T11:20:44.4546714-05:00` 记录用户进入固定 Sandbox 控制台、批准范围，确认在场至实际独立停费。A 组三次定向只读在本机 `2026-11-30T11:20:54.2218250-05:00` 至 `2026-11-30T11:20:59.6418162-05:00` 通过，外层到期 `22:30:20`。正式 **26／26** 项于本机 `11:21:51.994` 全通过，无隐式续期或历史事实复用。 [A 组结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-sealed-render-field.a.result.json) · [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-sealed-render-field.trial.approved.json) · [预检回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-20261130T162400000Z.result.json) · SHA-256 `6ec1d784f9d3f37c48fb56248b4a20d1aa2af290200c1290572cfdca27d15d8a`

**当时的范围。** 本机 `11:24` 后可按既定范围试装，`11:44` 冻结前向，`12:14` 前提交退役，最迟 `13:24` 独立核对停费。

<a id="t42-shared-trial-on-demand-sealed-render-credential-gap-closed"></a>

**短命令已走通，首次前向身份检查后停止。** 本轮 A 组 **3／3**、正式预检 **26／26**。本机 `11:24:17.405` 打开已批准试装槽。短命令成功读取并渲染封存输入，现有栈差异和模板摘要门禁通过。首次创建阶段在实际列举或创建变更集前执行同身份 STS 一次。短凭据有效时长在 5 至 6 分钟之间，固定 CLI 仍用原短凭据，并未续期，执行保护返回 `T42_TRIAL_PROFILE_FRESH_CREDENTIAL_REQUIRED`。已消费前向本地阶段状态，不能用同槽继续。操作者窗口已结束，预检后确切资源读、CloudFormation 创建或执行、云写入及数据库连接均为 **0**。窗口用量 **2** 含一次身份 STS 和一单位预留，但无实际续期。 [试装槽](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1124.attempt.json) · SHA-256 `f4965cfec84e69884d39dc2993137d0215b93ef7abfd0b45d8a47f9ab7a20a57` · [本次关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-sealed-render-field.window.closed.json) · SHA-256 `2fd1025fdeb65f64184af67eaf7914d917e34395de85888a4a013c77ff757f84`

**阶段开始前会等待原生续期。** 创建、执行和终态读回在变更集阶段尚未消耗时识别 5 至 6 分钟区间，返回准确的可重试时间。本阶段状态、请求计数和写入槽均未消费。短凭据达到原生续期条件后，仍用同一固定 Profile 做身份核对，继续使用原 6 分钟保护及原请求预算。原四组相关定向验证 **59 项通过**，包含三阶段等待、零调用及续期后单次创建和执行。真实云操作未在修正入口复跑。 [试装入口](../ops/aws-sandbox/first-open-shared-trial-window.mjs) · [身份门禁](../ops/aws-sandbox/first-open-shared-trial-profile-execution.mjs) · [回归](../tests/t42-first-open-shared-trial-window.test.mjs)

**当时的待办。** 按修正入口绑定新的准确合并清单及同一固定身份。旧批准与已用槽保持封存。

<a id="t42-shared-trial-on-demand-renewal-guard-pending"></a>

**新合并清单已锁定。** 同一 Sandbox Profile 在本机 `2026-11-30T11:31:49.8002349-05:00` 至 `2026-11-30T11:31:52.0353790-05:00` 完成一次原生短凭据续期。新短凭据本机到期 `11:46:51`，既有外层回执为 `22:30:20`。合并清单锁定实际续期区间、全 26 项选择器、修正后的操作者和阶段续期门禁源码摘要，以及原封存前向输入。对照上一轮，原试装、全部调用上限、撤回和停费读证不变。USD 5 上限保持，Cell Original、ECR 制品和实际 Secret 后绑范围保持。 [合并清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-renewal-guard-field.combined-scope.pending.json) · SHA-256 `f3272d69ded9ac8415a0eb1c3ed70d167614e182791a0b87e0082715013c332d` · [A 组选择器](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-renewal-guard-field.cli-coverage.review.json)

**交接与时限。** 本机 `2026-11-30T11:32:29.3789356-05:00` 发出同身份控制台交接，可与 A 组事件准备并行。程序按本机 `Get-Date` 计算预检截止 `11:40`、冻结 `12:00`、最迟退役提交 `12:30`、最迟独立停费 `13:40`。这早于原镜像扫描证据截止 `14:00:28.355`。实际可以提前完成。

**当时的待办。** 此次原生续期 **1**，当时待当次本人控制台交接及准确批准。

<a id="t42-shared-trial-on-demand-renewal-guard-a-passed-console-unconfirmed"></a>

**准确合并批准已记录，A 组通过。** 本机 `2026-11-30T11:39:13.1546405-05:00` 记录用户批准本次合并摘要。A 组三次精准只读在本机 `2026-11-30T11:39:21.7222006-05:00` 至 `2026-11-30T11:39:27.6042669-05:00` 完成。当前固定 Sandbox 身份、唯一续期事件及外层到期 `22:30:20` 均匹配。本次批准回执单独保存，当次控制台和在场确认尚未取得。 [合并批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-renewal-guard-field.trial.approved.json) · [A 组结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-renewal-guard-field.a.result.json) · SHA-256 `164e3418bb49649366e657529ecfb2befebbd6832350b351c97807e2f3e04f69`

**本轮在预检前关闭。** 本机 `2026-11-30T11:40:56.7294941-05:00` 确认过 `11:40` 截止且当次控制台回执未生成。A 组定向只读 **3／3**，原 26 项预检 **0／26**，数据库连接、云写入和实际试装均为 **0**。已批准本轮范围与当次 A 回执保留，关闭后的时间绑定及请求槽不复用。 [关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-renewal-guard-field.window.closed.json) · SHA-256 `79de4aeda44ce99eb350b3b6126cbdc82c0cb6b8d60c29d16b61f6231585a1e6`

**当时的待办。** 待以同一控制台身份和新的准确范围进行就绪试装。

<a id="t42-shared-trial-on-demand-console-confirmed-new-exact-scope"></a>

**已记录现有控制台和在场确认。** 本机 `2026-11-30T11:44:33.3749868-05:00` 记录用户明确已进入控制台、可在场至停费核对完成。原固定会话可继续使用，未将本次确认记成新的控制台认证。本机 `2026-11-30T11:44:21.7198263-05:00` 至 `2026-11-30T11:44:23.3533354-05:00` 同一 Sandbox Profile 原生续期一次，短凭据到本机 `11:59:23`。 [在场及控制台回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.console-observed.json) · [续期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.renewal.result.json)

**当前合并清单。** 本机 `2026-11-30T11:44:55.5020033-05:00` 生成。绑定现有控制台证据、当次 A 组准确范围、原 26 项预检、原模板、修正入口和原撤回和停费边界。预检在本机 `11:53` 前结束，前向冻结 `12:13`、退役提交 `12:43`，最迟 `13:53` 独立停费。新控制台交接复核在本机 `2026-11-30T11:45:14.5207382-05:00` 发出。本次仍为一次合并批准，USD 5 及全部实际调用上限保持。 [新合并清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.combined-scope.pending.json) · SHA-256 `fc00d29edba462c340222a2f7446eec0d717218c912242e6c1fefe8bc48f7d61`

<a id="t42-shared-platform-only-nov30-field-started"></a>

**2026-11-30 · 仅平台试装开窗与前向提交。** 本段时间取自用户本机 PowerShell Get-Date 及执行回执换算的同一本机 UTC−05:00。获准合并范围 SHA-256 fc00d29edba462c340222a2f7446eec0d717218c912242e6c1fefe8bc48f7d61。已在场的同一用户控制台身份沿用，本轮 A 组仅核对固定会话。[合并清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.combined-scope.pending.json) · [试装批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.trial.approved.json)

- **A 组。** 本机 11:51:58.439–11:52:05.448，发出并通过三项。调用是 STS GetCallerIdentity、CloudTrail LookupEvents 和 SignIn GetSession。回执为 EXACT_ACTIVE_CLI_SESSION，外层会话至本机 11 月 30 日 22:30:20，短凭据由原生 Profile 续期。[A 组结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.a.result.json) · [正式会话回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/cli-coverage-20261130T165300000Z.result.json)

- **原 26 项预检。** 本机 11:52:19.821–11:52:57.879，26 次只读全部通过，预检计费单位 26，复用 0，预检内原生认证续期计入 0。[实际预检回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/preflight-20261130T165300000Z.result.json)

- **本段实际试装。** 本机 11:54:34.125 消费唯一试装槽，准确范围 SHA-256 dfb2f62558515ea0a52f267a5e9ed2e9d4d911a33808b62b0f173c9c5f1f226c。已封存渲染输入校验通过，平台模板 SHA-256 c1edb62d6c7077720eb93d3d5f2e2fc5b10fe77d2c65dc227d6fd9b5e57798f9。完成一项平台 Change Set 创建及执行前模板、差异和栈核验。本机 11:55:15.542 提交一次 ExecuteChangeSet，操作返回 WAIT_INDEPENDENT_STAGE_READBACK。[开窗记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.attempt.json) · [现场操作结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.operator-events.ndjson) · [AWS 调用流水](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.events.ndjson)

- **范围核对与剩余项。** 至前向提交，实际 AWS 写入为批准的平台 CloudFormation 创建和执行 Change Set 各一次。租户 Cell 写入、IAM 直接变更、数据库连接尝试和成功、真实订单领取均为零。尚需读取前向最终状态和资源实况、由用户现场核验 RDS，再执行已批撤回和独立停费核对。下一步为读取平台前向阶段，保持 T4.2 进行中。

<a id="t42-shared-platform-only-nov30-field-forward-confirmed"></a>

**2026-11-30 · 前向独立回读通过，密钥元数据待读。** 本机 12:05:02.876，平台栈 UPDATE_COMPLETE。Change Set、当前平台栈、Original 模板和物理资源回读与批准的前向范围一致。用独立的 RDS、ALB 及 ENI 查询确认了本次资源。[前向回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.forward.readback.json) · [物理资源回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.forward-physical-resources.json)

- **实况及范围核对。** 本机 12:05:12.301 确认 techlong-sandbox-control-pg16 由本次平台栈创建，PostgreSQL 16.14、私有 5432、available、删除保护开启。12:05:15.467 确认共享 ALB 的实际 ARN、两个应用子网、两张 ENI 及分配的公网 IPv4。原平台前向 Change Set 创建及执行各一次，新增核对均为只读。到本回执，CloudShell／临时来源写入、实际 SQL 和数据库连接、Cell 写入及真实客户领取均为零。

- **受阻及唯一下一步。** 一次准确的 DescribeSecret 元数据请求在发出前因自动审批被拦截，实际请求为零。已请求用户明确确认从物理资源回执绑定的唯一 RDS 托管密钥 ARN 读取版本元数据，最多一次。现有批准不包含读取密钥值。本条记录尚缺密钥元数据、RDS 现场访问、撤回和独立停费结果。前向冻结、退役和停费期限仍为本机 12:13、12:43 和 13:53。

<a id="t42-shared-platform-only-nov30-field-withdrawal-started"></a>

**2026-11-30 · 撤回已开始，走 CloudShell 未启动路径。** 本机 12:06:08.649 已用批准的 VPC 和准确名称查明验证来源安全组不存在。一次指定 RDS 托管密钥的 DescribeSecret 元数据请求因自动审批拦截，AWS 端未发出。实际未创建来源组或临时规则、未创建或启动 CloudShell，数据库连接尝试和成功、SQL、Cell 写入及真实客户任务领取均为零。[来源安全组预查](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.source-group-precreate.json)

- **撤回及唯一下一步。** 本机 12:09:34.128 已在 12:13 冻结前登记撤回开始，关闭来源动作。沿用已批准的 C 组路径，核对 CloudShell 环境及托管 ENI 的独立清册、Cell Original 和 17 项导出零引用，再核对 RDS 无客户端证据并按原批准模板解绑和退役。用户无需再启动 CloudShell，本次 RDS 私网实连未验证。待原定本机 12:43 前提交退役，13:53 前独立确认停费。[撤回开始回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.withdrawal-start.json) · [C 组批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.withdrawal.approved.json)

<a id="t42-shared-platform-only-nov30-field-withdrawal-blocked"></a>

**2026-11-30 · 撤回停在导出引用回读。** 本机 12:13:17.107，C4 确认 CloudShell 环境、托管 ENI、临时来源组及其目标入站均不存在。Cell 的 DescribeStacks、Original 和 ListChangeSets 分别收到独立响应。随后第一次 ListImports 在本机 12:15:12.523 返回 ValidationError，执行入口记为 T42_TRIAL_CELL_READBACK_IMPORTS_READ_FAILED 并停止。尚无逐项零引用回执，错误也不能证明没有引用。[C4 实际回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.cloudshell-withdrawal.json) · [AWS 调用流水](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.events.ndjson) · [现场操作结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.operator-events.ndjson)

- **范围与下一步。** 至本检查点，平台解绑和退役 Change Set 创建及执行均为零，数据库连接、CloudShell 写入、Cell 写入及真实订单领取均为零。新 RDS 和共享 ALB 最后均确认存在，目前按可能持续计费跟踪，停费待独立确认。原期限仍为本机 12:43 前提交退役、13:53 前独立停费核对，USD 5 上限保留。唯一下一步是取得定向撤回恢复批准，使用可证的引用回读补齐前提后，再按批准范围继续撤回和停费核对。

- **定向撤回恢复清单。** 本机 12:17:40.5569239 封存 SHA-256 0ae74af9724966f2e2817e845c7399b8a781decf29943977b51c0a3cf7d16696。复用同一试装和原阶段模板，限定既有栈、准确的 17 项导出、原保留及停费边界。等待明确批准。原本机 12:43 退役提交和 13:53 停费核对期限、USD 5 上限保持。[定向撤回恢复待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.withdrawal-recovery.pending.json)

- **失败时实际用量。** 操作入口的窗口读取计量 28，含会话检查点预留。窗口会话检查点 3，归属读取 0，补充读取 1。平台 Change Set 创建和执行各 1，临时安全组写入 0。已执行写入结果明确，解绑和退役均未尝试。[操作入口用量回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.operator-events.ndjson)

<a id="t42-shared-platform-only-nov30-field-withdrawal-recovery-approved"></a>

**2026-11-30 · 定向撤回恢复已获批准。** 本机 2026-11-30T12:28:58.7366018-05:00 记录正式回执，准确清单 SHA-256 0ae74af9724966f2e2817e845c7399b8a781decf29943977b51c0a3cf7d16696，批准回执 SHA-256 f97b1942eb7933d3e3dec4ebe7fec189ec902526af83ba09c1aea23e8a4abed3。沿用同一平台试装槽、两阶段原模板、原时间及费用界限。八份既有回执、两份上级清单或批准与两份阶段模板已逐一核对摘要。[定向撤回恢复批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.withdrawal-recovery.approved.json)

- **范围与唯一下一步。** 仅按清单补齐两栈及 17 项导出引用回读，并在门槛通过后使用原解绑、退役模板及停费回读。前向重放、Cell 写入、CloudShell、密钥、数据库、IAM 及留存物理删除均不在该批准范围。当前继续执行恢复清单，实际恢复动作按后续回执登记。

<a id="t42-shared-platform-only-nov30-field-withdrawal-recovery-started"></a>

**2026-11-30 · 定向撤回恢复已开始。** 现场入口记录本机 12:29:11.3658201 开始，随后一次性恢复槽在 12:29:11.503 落盘。前向基线重建通过，重新独立确认 Cell 及 17 项导出，12:29:48.362 完成 17／17 零引用。原请求失败历史保留，本次只接受已知前向导出和准确名称绑定的无引用结果。[恢复槽](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.withdrawal-recovery.attempt.json) · [现场恢复流水](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.withdrawal-recovery.operator.ndjson) · [Cell 与导出回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.cell-and-exports.json)

- **范围与唯一下一步。** 本机 12:29:51.593 用 C 组零来源和网络证据确认无试装客户端，无数据库实连。12:29:53.160 独立确认原私有 RDS 可用、仍启用删除保护。12:29:56.158 收到平台原解绑 Change Set 创建回包。本检查点须继续执行并独立回读解绑，再按原批准退役和独立核对停费。[解绑前 C 组证据](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.no-source-rds-before-disarm.json) · [解绑前 RDS](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.rds-before-disarm.json) · [解绑创建记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.disarm-create.attempt.json)

<a id="t42-shared-platform-only-nov30-field-disarm-confirmed"></a>

**2026-11-30 · 平台解绑完成，进入退役。** 本机 12:30:33.732 收到解绑执行回包，12:31:41.023 独立回读 UPDATE_COMPLETE。12:31:46.017 确认同一 RDS 仍可用、删除保护关闭。C 组零来源和网络回读同时确认无试装客户端。[解绑独立回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.disarm.readback.json) · [解绑后 RDS 回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.rds-after-disarm.json)

- **退役及下一步。** 本机 12:31:49.086 收到原批准的退役 Change Set 创建回包。本机 12:32:26.463 收到一次退役 ExecuteChangeSet 回包，等待独立栈终态与停费回读。 域内未连接数据库，RDS 私网实连未验证。未开始新的前向、CloudShell、Cell 或真实订单。[现场恢复流水](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.withdrawal-recovery.operator.ndjson) · [退役创建记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.retire-create.attempt.json) · [退役执行记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.retire-execute.attempt.json)

<a id="t42-shared-platform-only-nov30-field-fee-stop"></a>

**2026-11-30 · 平台退役与独立停费回读完成。** 本机 12:36:35.632，操作入口确认平台退役栈 UPDATE_COMPLETE，且匹配原批准的退役模板与资源绑定。12:36:42.339 独立确认本次私有 RDS 返回 DBInstanceNotFound，准确共享 ALB 已消失，两张原 ALB 托管 ENI 及分配公网 IPv4 均已释放，CloudShell 无残留。停费回执 SHA-256 d18895e99e52ea5b5ab59c2d99f11d52d87a10a28c2062cd690d02990d95d21c。AWS 账单实际金额未查询。[退役栈回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.retire.readback.json) · [独立停费读取](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.fee-stop-independent-readbacks.json) · [准确 ALB ENI 释放](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.verified-alb-original-eni-release.json) · [停费及退出回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/trial-20261130-1153.fee-stop.json)

- **执行范围及限额。** A 组 3 项与原 26 项预检通过。窗口内读取 81／129（含检查点预留）、归属读取 2／7、补充读取 2／3、会话检查点 4／16。平台 CloudFormation 创建和执行 Change Set 各 3，均有确认，无结果不明的写入。临时安全组写入、CloudShell 启动、密钥值读取、实际数据库连接与 SQL、Cell 写入、IAM 变更、真实客户领取均为零。[现场操作及最终用量](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.withdrawal-recovery.operator.ndjson)

- **保留与下一步。** 退役模板和最终物理绑定共同确认 10 项试装支持资源保留，分别为 3 个安全组、1 个 DB 参数组、1 个 DB 子网组、1 张 RDS 私有路由表、2 个私有子网及 2 个路由表关联。两份原 ECR 镜像保持原有回执，本轮无镜像改动。此次退出起最多 24 小时，实际截止为本机 12 月 1 日 12:36:42.339，留存实物删除仍待另批。唯一下一步是在本地整理这些留存项的准确复核和到期处置范围，提交一次审批。RDS 私网连通与分库角色未经现场实连验证，仍属 T4.2 剩余项。

<a id="t42-shared-platform-only-nov30-field-retention-disposition-review"></a>

**2026-11-30 · 24 小时留存复核与处置清单待批。** 本机 12:45:17.363 锁定一份范围，SHA-256 `cf268b32244742feeb6d5575b7de081d179e2a683cb0b86b9b62518256b78df0`。对象限本次平台栈试装新增且仍由该栈管理的 10 个准确物理 ID。退役回执与停费终态已校验，实际留存截止为本机 **12 月 1 日 12:36:42.339**。沿用该截止和原 USD 5 上限，获批并就绪后随时开始。 [待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.pending.json) · [独立退出回执](#t42-shared-platform-only-nov30-field-fee-stop)

| 范围 | 已知和拟执行 |
| --- | --- |
| 10 项仍受栈管理 | Web、RDS 和租户应用的 3 个安全组，1 个 DB 参数组、1 个 DB 子网组、1 张 RDS 私有路由表、2 个私有子网及其 2 个非主路由表关联。均为本次新增，物理 ID 与前向回执一致，当前删除策略为 Retain。清单逐项绑定逻辑名、物理 ID、原模板和实际退出回执。 |
| 只读前提 | 固定 Sandbox `402010193138`／`ca-central-1` 和原生 Profile `techlong-sandbox-user`。核对平台栈、删除权限、组／子网的 ENI、跨 VPC 引用、路由关联以及 RDS 参数组和子网组消费者。RDS 实例与集群接口没有按组反查的筛选，分别只读取 Sandbox 区域首个完整响应，并只留这两个组及准确安全组的命中投影。只读的另三项用原 RDS 物理 ID 和托管 Secret ARN 核对密钥元数据、自动备份和快照。 |
| 两份条件变更集 | 原退役时未执行专用资源删除策略变更。直接提交原平台模板只会解除栈管理，实物仍按 Retain 保留。新范围先仅把 10 项的 DeletionPolicy 改为 Delete，确认原 10 个物理 ID 不变。随后重新核对依赖，只让平台栈移除这 10 项并独立回读原 Original 和逐类实物不存在。两段各最多创建、执行一次，均禁止替换。 |
| 限额及停止点 | 最多 81 次读取、2 次 CreateChangeSet、2 次 ExecuteChangeSet，共 85 次签名请求。响应需翻页、权限不足、外部引用、栈漂移或未知写入均停止该项后续依赖操作。若只完成删除策略变更，记录已确认的策略和物理 ID，移除或恢复留待准确授权。到期按最后状态登记。 |

- **本地证据与实际范围。** 两个原封存模板按实际退役态复核。第一份只改 10 项 DeletionPolicy，UpdateReplacePolicy 保持 Retain，第二份移除恰好这 10 项并返回原平台模板。25 项既有定向测试通过，5 个关键请求形状以本机 CLI 模型离线核对。实际 AWS 账户请求、云写入、数据库连接和销毁均为零。ECR 原镜像、Cell、IAM、Secret 值、备份和快照删除不在申请范围。 [仅删除策略模板](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/03-platform-retirement-conditional-policy-arm.template.json) · [恢复平台 Original 的候选](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/04-platform-conditional-residue-cleanup.template.json) · [CloudFormation 删除策略](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html) · [RDS 实例筛选](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBInstances.html) · [RDS 集群筛选](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBClusters.html)

- **剩余项与唯一下一步。** 申请一次批准。现有到期入口只接受已在退役时设置为 Delete 的资源。获批后先复用现有校验接入本次独立的策略变更回执和原 24 小时截止，经离线核验后按同一范围执行，不重开原试装槽。实际依赖、权限、存储残留和物理清理仍待取证。T4.2 保持进行中，实际 RDS 私网连通与分库角色仍待现场验证。






- **恢复入口离线核验。** 69 项定向测试通过。另用本次已落盘回执的隔离副本和模拟 AWS 响应重建前向基线，校验原 28 个窗口读取计量继续累计、前向和来源操作均不可用、恢复入口不可重复占用。读取只认完整响应或精确匹配该导出名的零引用诊断。恢复请求尚未发出，平台解绑与退役仍待批准。[撤回入口](../ops/aws-sandbox/first-open-shared-trial-nov30-withdrawal-recovery.mjs) · [导出响应校验](../ops/aws-sandbox/first-open-shared-trial-list-imports-proof.mjs)




**历史回执 · 本窗获批前的实际范围及当时下一步。** 认证续期 **1**，当时尚未执行 A 组、现场 26 项预检、数据库连接、云写入及试装。用户当时只需在保持现有同身份控制台的前提下确认生成的摘要，随后按准确时限顺序执行。T4.2 当时为 **进行中**。

<a id="t42-shared-platform-only-nov30-field-retention-disposition-approved"></a>

**2026-11-30 · 准确留存处置清单已获批准。** 本机 2026-11-30T12:51:47.6840135-05:00 登记用户批准。清单 SHA-256 cf268b32244742feeb6d5575b7de081d179e2a683cb0b86b9b62518256b78df0，批准回执 SHA-256 25c46d780a03ffc286253bf657ca530cce4d4d26e601cd285ef11773c899c330。范围限同一平台栈中本次试装的 10 项实体以及原清单的精确只读和两段条件变更集。最多 81 次读、2 次 CreateChangeSet、2 次 ExecuteChangeSet，停在原留存截止。[准确批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.approved.json)

- **本地执行检查点。** 原生 Profile CLI 的留存专用读取与两份固定变更集的 Original 回读已接入，20 项定向离线测试通过，默认透传范围保持原样。完整处置入口仍须离线验证它绑定独立删除策略回执并拒绝旧试装槽。唯一下一步是完成该本地验收，通过后按准确批准开始定向预检。本次留存处置实际 AWS 请求和云写入均为零。留存的最终处置与 RDS 私网实连仍待验证。

<a id="t42-shared-platform-only-nov30-field-retention-preflight-blocked"></a>

**2026-11-30 · 留存处置预检受阻。** 已核验原批准与本地输入，51 个定向离线用例通过。实际续期后一次 STS 核对同一 Sandbox 身份。本机 12:58:06.891，现场入口登记预检停止。20 个预检请求均收悉结果，16 项通过。实际合计 24 次只读，包含 1 次 STS、3 次独立存储核对、20 次预检。CreateChangeSet、ExecuteChangeSet 和结果不明的写入均为零。[实际结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.result.json) · [AWS 调用流水](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.events.ndjson)

- **四项缺证。** 安全组 VPC 关联回包未满足完整性校验。RDS 实例和集群两项消费者回包未通过清册结构校验。IAM SimulatePrincipalPolicy 返回 InvalidInput。上述结果尚未证明零引用或具有必要删除权限。平台附属资源保留原 Retain。[20 项预检及阻塞详情](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight.json)

- **已独立核实的存储。** 准确托管 Secret 返回 ResourceNotFoundException，准确 RDS 物理 ID 的自动备份返回 DBInstanceAutomatedBackupNotFound，快照返回完整空清册。没有 Secret 值、连库、SQL、Cell、IAM、资源写入或真实订单领取。AWS 实际账单未查询。[三项存储回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.storageMetadata.json)

- **剩余及唯一下一步。** 在本地合并四项失败的补证和必要基线重建的最小范围，一次提交恢复审批。保留已经获得的独立证据，原执行槽及已发送请求不重放。通过恢复前提才可进入原定的两段处置。留存截止本机 12 月 1 日 12:36:42.339，USD 5 上限保持。

<a id="t42-shared-platform-only-nov30-field-retention-preflight-recovery"></a>

**2026-11-30 · 留存预检定向恢复待批。** 本机 13:03:13.651 封存 SHA-256 `0b890419404c7a41a1d7c706f95701f51c2d3e580bad2df85835dda25ff523ad`。四项缺证合并一次处理，三个读取选择器的续页均仅在同一前页确有返回游标时执行一次。IAM 将原六项操作分别对其准确资源模拟，保留原权限校验。RDS 仅留准确目标引用计数或脱敏的缺字段类别。只有新回包明确确认 Aurora PostgreSQL Express 不使用 VPC，并证明实例与集群的准确关联，才解释其缺省子网组。其他缺证仍为未知。AWS 返回 InvalidInput 的具体原因未保留，拆分是下一轮核对方式。 [定向恢复待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.pending.json) · [原预检停止回执](#t42-shared-platform-only-nov30-field-retention-preflight-blocked)

- **复用和限额。** 已通过的 16 项预检中 13 项按原事实时效复用，另 3 项平台栈状态、Original、物理绑定用于重建执行基线。独立存储三项复用。该批初始补核最多 17 次，包含最多 2 次同身份核对。原 24 次读取继续计入 81 次总上限，剩余最多 57 次。两段变更集仍各最多一次创建及一次执行，并在写入前为独立回读保留请求额度。复用事实最早截止本机当日 17:57:34.777，资源留存总截止仍为本机 12 月 1 日 12:36:42.339。已消费槽和原回执均保留。 [AWS 元数据请求规范](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBInstances.html) · [IAM 模拟请求规范](https://docs.aws.amazon.com/IAM/latest/APIReference/API_SimulatePrincipalPolicy.html)

- **完成、剩余与唯一下一步。** 清单与原运行摘要、物理资源和请求计数已在本地核对。四项仍未实证，本次无处置写入。唯一下一步是取得上述定向恢复批准，再补齐专用一次性选择器、原计数续接和可回读的前提。原变更集只在恢复和新鲜依赖全部确认后执行。T4.2 保持进行中，私网实连与分库角色仍待验证。

<a id="t42-shared-platform-only-nov30-field-retention-preflight-recovery-approved"></a>

**2026-11-30 · 留存预检定向恢复获批。** 本机 2026-11-30T13:11:33.9977248-05:00 登记批准，准确清单 SHA-256 0b890419404c7a41a1d7c706f95701f51c2d3e580bad2df85835dda25ff523ad，批准回执 SHA-256 cd7ae7c880b13aa2586f41aeb03d0813ae3a821a645aa4cb3142f9909dbdecf2。复用原 13 项通过的预检和 3 项独立存储回执，只补四项缺证及必要的三个平台基线读取。已完成准确输入和恢复门禁核验，57 项定向离线测试通过。此回执时恢复批 AWS 请求和云写入均为零，上一批实际 24 次读取计入同一 81 次总上限。[恢复批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.approved.json)

- **范围及下一步。** 唯一下一步是执行本次已批准的定向恢复。只在新鲜的依赖回读与权限核验都通过后按原限额进入两段条件变更集。已消费的原槽保持原状，留存截止仍为本机 12 月 1 日 12:36:42.339，USD 5 上限保持。

<a id="t42-shared-platform-only-nov30-field-retention-preflight-recovery-blocked"></a>

**2026-11-30 · 留存定向恢复停在三项缺证。** 本机 13:16:28.957 的最终事件记载，本次新增 14 次读取，连同前序 24 次为 38／81。原生续期后确认同一 Sandbox 身份，重建平台栈状态、Original 和物理绑定三项基线均通过。原 13 项预检和 3 项存储不存在回执在原时效内复用。CreateChangeSet、ExecuteChangeSet 及结果不明写入均为零，十项附属资源仍为 Retain。[恢复执行结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.result.json) · [平台基线](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.rehydratedPredecessor.json) · [原始事件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.events.ndjson)

- **已确认。** RDS 实例和集群清册各一次完整回包，准确目标引用均为零。回读明确确认一个 Aurora PostgreSQL Express 集群无 VPC 绑定，且一项实例以准确父集群成员关系解析。IAM 对 DeleteRouteTable、DisassociateRouteTable、DeleteDBParameterGroup、DeleteDBSubnetGroup 的结果均通过。

- **三项缺证。** 安全组 VPC 关联在获批的第二页后仍返回游标，完整清册尚未取得。DeleteSecurityGroup 和 DeleteSubnet 的 IAM 模拟回包未通过结构判定，权限仍待证实。按原门槛停止。[逐项恢复回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-recovery.supplementalPreflight.json)

- **剩余及唯一下一步。** 在本地分析三项缺证，核定最小恢复范围。已消费槽和已获证据保留。留存截止本机 12 月 1 日 12:36:42.339，当前读取累积及 USD 5 上限保持。RDS 私网实连与分库角色保持 T4.2 待验。





<a id="t42-shared-platform-only-nov30-field-retention-final-review"></a>

**2026-11-30 · 三项缺证与读取额度合并待批。** 本机 13:19:34.225 封存清单 SHA-256 `35b452afd5f93455d31d7ed33043c843f67ba3a3de17df4233d38a6f4373aff6`。已独立证实三项存储无残留、RDS 引用零匹配和四项 IAM 模拟允许。附属资源仍由平台栈以 Retain 管理。后续原两份变更集和 10 个物理 ID 维持原审批边界。 [集中待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.pending.json) · [实际恢复回执](#t42-shared-platform-only-nov30-field-retention-preflight-recovery-blocked)

- **实际缺证与本地修正。** 同一安全组关联查询两页均返回下一页标记，完整清册未证实。两项 IAM 使用了旧版顶层逐资源结构，现已按官方格式核对汇总决策和 ResourceSpecificResults 内的准确 ARN。不采用回包摘要推断允许，需再读取原两项模拟。新旧回读投影定向离线测试 10 项通过。本地修正未调用 AWS。 [AWS IAM 汇总结构](https://docs.aws.amazon.com/IAM/latest/APIReference/API_EvaluationResult.html) · [逐资源决策](https://docs.aws.amazon.com/IAM/latest/APIReference/API_ResourceSpecificResult.html) · [安全组关联分页](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeSecurityGroupVpcAssociations.html)

- **总额度与限时。** 已消耗 38 次。在两个同样的关联查询各至少需要三页的情况下，即使变更和终态一次读回也累计至少 83 次。集中范围申请累计最多 117 次读取，含本次新增上限 79 次，两个关联查询各最多八页，仅使用前页当次返回的游标。创建、执行仍各最多两次。原证据按本机 17:57:34.777 最早失效，留存截止仍为本机 12 月 1 日 12:36:42.339，原 USD 5 上限保持。关联未完整、权限未证或任何依赖存在时停在可确认状态。

- **实际范围、剩余项与唯一下一步。** 至本检查点累计 AWS 38 次只读、CloudFormation 变更集写入零、数据库连接零。只编制本地补证和容量复核。唯一下一步是取得新摘要及读取额度批准，然后完成限额内补证与原两段的独立回读。T4.2 保持进行中，私网实连与分库角色仍待验证。

<a id="t42-shared-platform-only-nov30-field-retention-final-approved"></a>

**2026-11-30 · 三项缺证补核获批，执行槽已登记。** 本机 2026-11-30T13:22:41.0500610-05:00 登记用户批准。清单 SHA-256 35b452afd5f93455d31d7ed33043c843f67ba3a3de17df4233d38a6f4373aff6，批准回执 SHA-256 529455c4fcea56da5b2e36fd20e58a3f47a95c0a4cf096b0e6935e04f8aeba9e。61 项定向离线测试及 14 份本地输入摘要核验通过。现场执行槽于本机 2026-11-30T13:25:26.5833958-05:00 登记，入口已核验批准。定向本地验收阶段新增 AWS 请求和写入均为零，现场后继请求另按实际回执登记。[准确批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.approved.json) · [本次执行槽](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.attempt.json)

- **范围与唯一下一步。** 前序 38 次读计入本次获批的累计上限 117 次。当前执行已批准的安全组 VPC 关联和两项 IAM 补证，每轮关联最多八页，只用当轮前页游标。三项通过后才可推进原两段变更集，创建、执行仍各最多两次。原证据按实际时效使用，实际留存截止为本机 12 月 1 日 12:36:42.339，USD 5 上限保持。

<a id="t42-shared-platform-only-nov30-field-retention-final-passed"></a>

**2026-11-30 · 最后三项现场预检通过。** 本次凭据原生续期后核对同一 Sandbox 身份。平台栈、Original 及资源绑定三项前序基线独立回读全部匹配。本机 13:26:23.081，三页完整安全组关联回包证明新增关联为零，且无未知关联。IAM 模拟确认三个原安全组的 DeleteSecurityGroup 和两个原子网的 DeleteSubnet 逐资源允许。[准确基线](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.rehydratedPredecessor.json) · [三项预检回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.supplementalPreflight.json)

- **处置状态与唯一下一步。** 本机 13:26:26.130 收到原删除策略 Change Set 创建回包。本机 13:27:03.626 已收到执行回包，需独立确认删除策略及原物理 ID 后再核对依赖。 累计读取上限 117 次、创建与执行各最多两次。留存截至本机 12 月 1 日 12:36:42.339，其余授权边界不变。[现场事件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.events.ndjson) · [删除策略创建记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.arm-create.attempt.json) · [删除策略执行记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.arm-execute.attempt.json)

<a id="t42-shared-platform-only-nov30-field-retention-arm-confirmed"></a>

**2026-11-30 · 删除策略独立回读通过。** 本机 13:28:11.099 核对平台栈 UPDATE_COMPLETE，模板与原批准一致，SHA-256 e531dc2547967b26257ef328cdf6843270bdf8fb3c2bd6b7bb55024c3b5d95d6。原 10 个物理 ID 全部匹配，只修改其 DeletionPolicy 为 Delete。[策略变更独立回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.arm.confirmed.json)

- **依赖复核与唯一下一步。** 本机 13:28:21.845 完成组引用、ENI、路由关联与 VPC 端点等依赖复核，13:28:29.005 完成三页安全组关联及两个 RDS 清册共两页，关联与目标引用均为零。13:28:31.969 收到移除 Change Set 创建回包。本机 13:29:09.458 收到移除执行回包，唯一下一步是独立核对原平台模板及 10 项物理资源均不存在。[移除前依赖复核](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.afterArmDependencyRecheck.json) · [分页依赖复核](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.afterArmPagedDependencies.json) · [现场事件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.events.ndjson) · [移除创建记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.cleanup-create.attempt.json) · [移除执行记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.cleanup-execute.attempt.json)

<a id="t42-shared-platform-only-nov30-field-retention-closed"></a>

**2026-11-30 · 留存处置独立验收通过。** 本机 13:30:16.994，现场入口确认平台栈 UPDATE_COMPLETE，Original 恢复至封存摘要 c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27，原有平台实体绑定一致，10 项试装附属实体已退出栈。六次准确资源读取独立核对全部十项，结论于本机 13:30:26.059 落盘。三个安全组、两个子网、一个路由表和两个关联均返回完整空结果。DB 参数组返回 DBParameterGroupNotFound，DB 子网组返回 DBSubnetGroupNotFoundFault。已早于原本机 12 月 1 日 12:36:42.339 的留存截止完成。[原平台栈恢复](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.cleanup.confirmed.json) · [十项物理不存在证明](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.physicalAbsence.json) · [最终处置回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.result.json)

- **范围核对。** 最终批新增 47 次读取，含前序 38 次共 85／117，平台 CreateChangeSet 和 ExecuteChangeSet 各两次，均已独立回读，无不明写入。Cell 写入、CloudShell、连库和 SQL、IAM 变更、ECR 或 S3 写入、真实任务领取均为零。两份原 ECR 镜像保留。此前试装的 RDS、共享 ALB、托管 ENI 和原公网 IPv4 停费回执仍有效，准确托管密钥、自动备份和快照无残留。实际收费未查询。[现场与额度记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-on-demand-console-confirmed-field.retention-disposition.preflight-final.events.ndjson)

- **剩余及唯一下一步。** 本次平台试装的留存处置完成。T4.2 保持进行中，下一步只在本地锁定 RDS 私网实连的实际来源、准确目标与逐库角色核验范围，一次提交另审。实际私网 TLS、控制库和租户库角色隔离仍待验证。T4.3 仍等待 T4.2 通过。





<a id="t42-rds-private-verification-readiness"></a>

**2026-11-30 · RDS 私网与分库角色核验输入已锁定候选。** 本机 13:40:58.545 封存只读清单 SHA-256 `aaa35dab403aaaa8b00d326fa373aae4b5baff0acfd302508a4e3483da1adc54`。上次 RDS 实例已物理退役，验证来源从未启动，当前缺少已核实在线且适用的 RDS 或 CloudShell。原 VPC `vpc-011dab69fff93972b` 和原子网 `subnet-023b1a81311709ed3` 只作本次候选来源。 [批准待审清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-readiness.pending.json) · [原退役与停费](#t42-shared-platform-only-nov30-field-fee-stop) · [最终留存处置](#t42-shared-platform-only-nov30-field-retention-closed)

| 检查点 | 已锁定的本地候选和执行条件 |
| --- | --- |
| 来源、身份与网络 | 仅 Sandbox `402010193138`／`ca-central-1`。沿用 `techlong-sandbox-user` CLI 固定主体，控制台拟由同一 `techlong-sandbox-dev` 用户操作。拟用同 VPC／原子网内一次 `techlong-t42-rds-verify` CloudShell 环境和一个会话，独立绑定私有托管 ENI、临时源组、准确目标组及单条 5432 入站。源出站只到该目标组的 5432。现态、权限及 psql／CA 和凭据交接仍待证。 |
| 目标与撤回边界 | 同一原平台栈，拟试装一台私有 PostgreSQL 16.14、Single-AZ `db.t4g.micro`、20 GiB gp3，两个既定可用区的私有子网和专用路由。沿用历史验证的 RDS 存储 KMS。离线模板只加九项合成专用对象，原七项资源、参数和输出一致，零新增导出。拟按创建、解除保护、退役三阶段，只在独占归属和零使用者回读后退出，恢复 Original 并核对九项实物及存储。新增 ALB、ECS、Cell、镜像发布、真实订单和业务数据均为零。 |
| 实例与凭据交接 | 上次 DbiResourceId、托管 Secret 和会话不能复用。现场须先核对新实例 ARN、DbiResourceId、端点、5432、版本、平台归属和准确安全组。实例创建后才能读出物理 ID 和实际托管 Secret ARN；一次元数据读取、准确 AWSCURRENT 版本获批后方可不回显取值。开工前确认实际操作者可以安全交接及撤回。合成引导沿用封存 SQL，代理不代用户运行探针。 |
| 用户核验和停费 | 用户用同一来源做控制库只读角色和合成租户角色各一次 verify-full 正向，用租户角色访问控制库验证真实 CONNECT 拒绝。同一租户连接核对归属布尔值，无需增加连接。引导及撤回两次零客户端检查计入计划，总计最多六次 TLS 尝试。只有当次批准的来源活动和预算可执行，从实际就绪出发，无需预约固定两小时。拟沿用 USD 5 上限。当次真实费用和停止时限须在执行审批中锁定。 |

- **本地完成与证据。** 同一平台 Original 与三段模板差异、固定区域 CA、封存合成 SQL 和手工核验手册已核对。33 项原有定向离线测试通过。代理本轮 AWS 账户读取、环境启动、数据库连接和写入均为零。实连回执仍缺，候选尚无实际新资源。 [用户核验手册](saas-first-open-rds-verification-runbook.md) · [固定 SQL](../ops/aws-sandbox/first-open-shared-trial-bootstrap-sql.mjs) · [RDS 逐库命名和权限](../ops/aws-sandbox/first-open-shared-rds-databases.mjs)

- **当时封存的只读范围。** 清单请求最多 20 次同账户只读，核对身份、平台栈与 Original、当前 VPC／子网／路由／NACL／DNS、来源组及 ENI、拟用实例空闲名、版本规格、已知 KMS 与既有 RDS 服务角色。只批准该批不会授予资源创建、CloudShell 启动、密钥值或 SQL 权限。取得只读批准后进行一次定向核对，再按实际回执对准确执行和回退范围另审。T4.2 保持进行中，T4.3 仍待。 本批已执行完毕。 [定向只读回执](#t42-rds-private-verification-readiness-readback)

<a id="t42-rds-private-verification-readiness-readback"></a>

**2026-11-30 · RDS 私网核验定向只读完成。** 用户批准封存清单 `aaa35dab403aaaa8b00d326fa373aae4b5baff0acfd302508a4e3483da1adc54`，刷新同一 Profile 后按本机 13:50:27.409–13:50:55.666（UTC−05:00）完成最多 20 项中的全部 20 项。首项 STS 核对了 Sandbox `402010193138` 的 `techlong-sandbox-dev` 及原 UserId。回执 SHA-256 `6bbf31159716e569e867ee7bba0c7ad630132ac3a4f46d37031811f68d79f144`。 [脱敏回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-readiness.result.json) · [逐项调用记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-readiness.events.ndjson) · [原定范围](#t42-rds-private-verification-readiness)

| 检查点 | 已确认的实际结果 |
| --- | --- |
| 平台栈 | 原栈为 `UPDATE_COMPLETE`，RoleARN 空缺，参数、标签和输出匹配。Original 原文字节与规范化摘要均为 `c57316d6…`，共 7,876 字节。七项物理绑定全匹配，无变更集、无栈策略。 |
| VPC 与来源 | `vpc-011dab69fff93972b` 和 `subnet-023b1a81311709ed3` 匹配。当前三个既有子网与候选 `172.31.64.128/27`、`172.31.64.160/27` 无重叠，两个可用区、主路由本地路径、DNS、默认网络 ACL 通过。指定来源组名为空，指定子网内 `ManagedByCloudShell` ENI 为零。 |
| RDS 与密钥 | 查询拟用的 `techlong-sandbox-control-pg16` 返回 `DBInstanceNotFound`。PostgreSQL 16.14、`db.t4g.micro`、加密 gp3 20 GiB 在两个候选可用区可订购。固定 AWS 托管 KMS 已启用，策略匹配 RDS 区域服务条件，`DescribeKey` 和 `CreateGrant` 模拟获准。原 `AWSServiceRoleForRDS` 存在。 |

- **实际范围。** AWS 定向只读 20／20，每项一次，无重试和翻页。AWS 写、IAM 写、CloudShell 启动、密钥值读取、数据库连接、ALB／ECS 启动和真实订单领取均为零。本轮未读取实际账单。
- **当时的继续点。** 只读现态已齐。本地封存单次 RDS 核验的准确执行和撤回清单，集中提交审批，一次对齐实际 CloudShell 操作及撤回权限、RDS-only 本地执行入口、凭据安全交接、费用上限和停止条件。现场需绑定新的 DbiResourceId、端点及 Secret AWSCURRENT 版本，由用户完成逐库 TLS、跨库拒绝和归属核验，退役后独立确认停费。未开启试装，T4.2 仍为进行中。 [现场核验手册](saas-first-open-rds-verification-runbook.md) 本地清单现已封存。 [执行与撤回待批](#t42-rds-only-execution-withdrawal-review)

<a id="t42-rds-only-execution-withdrawal-review"></a>

**2026-11-30 · RDS 私网实连与撤回范围已封存，待审批。** 本机 14:02:55.694（UTC−05:00）封存 SHA-256 `499336d120a1e235d19a1fa17a6e321abe1349ab75d5f1f7a8ff31aee565d34a`。复用之前 20 项通过回执和精确平台 Original。开工按本机 `Get-Date` 就绪启动。此次未读写云端、未启动 CloudShell、未读取密钥值、未连接数据库。 [准确待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.review.pending.json) · [20 项只读回执](#t42-rds-private-verification-readiness-readback)

| 项目 | 本次待批范围与停止条件 |
| --- | --- |
| 账号及用量 | 仅 Sandbox `402010193138`／`ca-central-1`，CLI `techlong-sandbox-user` 和控制台同一 `techlong-sandbox-dev`。最多 137 次有名定向读取，其中平台三段 77 次，每个写入预约一次。平台三次创建及三次执行变更集，六项安全组写入，均为上限。控制台由用户完成同一环境和会话的创建、启动、退出与删除，各一次，另有三次限定状态观察。无自动重试或翻页。 |
| 执行和交接 | 当次来源组撤默认出站后，可先启动一次零出站 CloudShell 核对实际 `psql`、区域 CA、封存 SQL 和私有托管 ENI，通过才允许创建收费 RDS。新私有 PostgreSQL 16.14 只用于合成对象。新物理 ID、端点、目标组和实际 Secret ARN／AWSCURRENT 读回后绑定。用户另批一次准确版本的私下无回显取值，才打开唯一相互配对的 TCP 5432 安全组通路。用户最多六次 verify-full 连接，引导一次、验证三次，撤回前后各一次零会话核对。 |
| 退役与停费 | 冻结前向。正常分支两次零客户端会话之间解除该新库保护。无入站尝试和无连接尝试的分支用独立空规则及受管 ENI 回读证明从未开放。确认退出会话、撤入站、删环境、验 ENI、删源组，再以原模板退役九项。独立确认原七项、数据库和附属资源、托管 Secret、自动备份和快照。未知写入或未知连接不重放，不推定无客户端，告知已知状态和可能残留费用。 |
| 时间与预算 | 随时就绪开始，无预订时段。从实际启动计，来源最晚 12 分钟就绪，收费前向最晚第 16 分钟提交，最晚第 45 分钟冻结，第 75 分钟提交退役，第 110 分钟完成独立停费核对。总增量上限 USD 5。按已封存费率，两小时基础约 USD 0.0441，变量计费仍纳入上限，实际账单未查。核对退出后新增资源留存为零。 |

- **完成项与证据。** 三段模板及复用的变更集校验覆盖新增九项、只解除本次库保护、移除九项及恢复原七项。保留私有子网路由顺序，拒绝替换、保留策略和不完整退役。51 项定向离线测试通过。现有全量 ALB／Cell 入口不适用于本次专项。此次证据为本地模板、模拟回执及已通过的现场只读，未演练真实 CloudShell 或 RDS 专项编排。 [变更集代码](../ops/aws-sandbox/first-open-shared-trial-changeset.mjs) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.offline.tap) · [现场核验手册](saas-first-open-rds-verification-runbook.md)
- **当时的待批事项。** 批准此准确摘要并确认同一 Sandbox 操作者在场至停费核对完成及私下凭据交接。获批后先核对当次身份、权限和来源，固定专项执行及撤回入口和绝对截止，再按同一清单顺序推进。实际 Secret 版本仍须在准确绑定后另批。T4.2 保持进行中。 原清单已获批准。 [开工前回执](#t42-rds-only-prestart-cli-continuity)

<a id="t42-rds-only-prestart-cli-continuity"></a>

**2026-11-30 · 用户已批准 RDS 执行和撤回，开工前只读完成。** 用户确认由同一 Sandbox 身份在场至独立停费，并通过 `psql` 提示私下输入凭据。按本机 PowerShell 14:08:04.186–14:08:23.004（UTC−05:00）执行 13 项定向只读，全部通过。核对了实际 IAM 用户、Original 和原七项绑定、空栈策略、RDS 名及来源组和 ENI 清册，以及定向 CloudShell／EC2 权限模拟。实际控制台和 ENI 尚无启动回执。 [开工前回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.pre-start.result.json) · [原批准记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.review.approved.json)

- **完成项和证据。** 接好原准确选择器、单次领取门禁、三段栈变更、专用来源和撤回后独立读证。局部超时、未知变更、误匹配 ENI、保留或计划删除中的 Secret 均不判定为完成。69 项定向离线测试通过。 [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.entry-final.offline.tap) · [精确请求入口](../ops/aws-sandbox/first-open-rds-only-dispatch.mjs)
- **实际范围。** 已用原 137 项读取额度中的 13 项，余 124 项，其中原 STS 槽尚余 2 项。云写、CloudShell 操作、数据库连接、Secret 值读取和原生续期均为零。试装槽未开启。 [停止回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.pre-start-stop.json)
- **停止点。** 刷新后的短凭据本机 14:20:23 到期，缓存没有给出实际外层会话期限。已有授权最多允许一次同身份重新登录，当前证据不足以覆盖撤回和独立停费。来源组和 RDS 均未创建。
- **当时的待批范围。** 批准会话续期补件 SHA-256 `ab726aec1073b5ac564cf10321d16dfe5222544a46ad23fe128f3107c2847f2b`。仅核对同一 Sandbox 的一次身份、一次准确登录事件和一次底层会话期限，允许开窗后按需最多 12 次固定 Profile 原生续期与各一次 STS 身份核对，新增认证相关请求合计最多 27 次。原 124 个剩余元数据槽、12 个原写入槽、USD 5 和原停止门槛保持。外层期限和身份通过前停在首笔写入前。实际托管 Secret 版本仍单独审批。T4.2 保持进行中。 [续期补件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.cli-continuity.review.pending.json) 补件已获批准。 [当次会话回执](#t42-rds-only-cli-continuity-proven)

<a id="t42-rds-only-cli-continuity-proven"></a>

**2026-11-30 · CLI 外层会话已核实。** 获批补件 `ab726aec1073b5ac564cf10321d16dfe5222544a46ad23fe128f3107c2847f2b`，按本机 PowerShell 14:21:49.677–14:21:56.295（UTC−05:00）执行 STS、CloudTrail、SignIn GetSession 各一次，均通过。旧缓存最后观测在 14:15:48，14:16:38 已观察到新代际，用户给出 14:16:44.553 登录后读数。按已批的一次替换规定，用本机 14:15:48–14:16:44 的窄区间查询新代际登录。 [用户批准记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.cli-continuity.review.approved.json) · [请求范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.cli-continuity.proof.attempt.json)

- **实际覆盖。** AWS 回读的同一账号、ARN、UserId 和 CLI 会话匹配，状态 ACTIVE。底层到期为本机 **12 月 1 日 01:48:52**（UTC−05:00），短凭据为本机当日 **14:31:28** 到期。正式启动前仍按实际起点加 110 分钟校验底层截止。原生续期只在获批门槛内按需执行，由每次同账户 STS 核对。回执文件 SHA-256 `21cadfa7f325e64a4ecbd37c05f08737325cc17fdd1f1fac8a9bc8c8d594cdbb`。 [脱敏会话回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.cli-continuity.proof.result.json)
- **范围对照。** 本次仅新增认证读取 3 项，原试装业务读取仍用 13 项、余 124 项，续期及配对 STS 尚未使用。本次云写、CloudShell 操作、数据库连接和 Secret 值读取均为零，试装槽尚未开启。
- **当前继续点。** 确认原审批下的实际入口、命令预算、及时撤回和绝对截止后，推进唯一零出站来源。来源未通过本机工具／CA 验证时按清单撤回，RDS 首笔收费动作待来源通过及回退准备齐备。真正的 Secret 版本仍单独授权。T4.2 保持进行中。

<a id="t42-rds-only-field-source"></a>

**2026-11-30 · 专项现场已开，等待唯一 CloudShell 来源。** 本机 14:24:30.857 记录用户已进入同一 Sandbox 控制台，本机 14:29:18.189（UTC−05:00）使用唯一运行键 `20261130-1929` 开始。第一次原生续期及 STS 回读成功，短凭据续到本机 14:44:20，随后基线身份独立核验。 [现场开工](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.attempt.json) · [续期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.renewal-1.result.json)

- **完成项与范围。** 76 项专项与兼容离线测试通过，执行入口将已用 13 个请求、阶段权限、唯一来源及撤回绑定入同轮。现场新增原清单读取 8 项、EC2 写 2 次，创建 `sg-0ead40babcf6ea54b` 并准确撤去默认 IPv4 出站。独立读取确认零入站和零出站。RDS、数据库连接和 Secret 值读取均为零。 [来源准备](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.source-preparation.json) · [逐步证据](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.events.ndjson) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.entry.offline.tap)
- **时限和继续点。** 来源最晚本机 14:41:18 就绪，收费前向最晚 14:45:18，冻结 15:14:18，退役提交 15:44:18，独立停费核验 16:19:18。等用户确认唯一来源及工具和两份公开材料，独立核对私网 ENI。来源不合格先撤回。实际 Secret 取值仍需绑定准确版本并单独批准。

- **来源时限结果。** 用户现场回报 `psql (PostgreSQL) 16.15`。来源截止本机 14:41:18 前尚未取得环境／会话 ID 与两份材料摘要，执行器登记退出分支。收费资源创建、RDS 网络放行、数据库实连和 Secret 值读取均为零。等待用户退出并删除确切命名的环境，然后按已批准的范围做管理 ENI 清册和临时组独立退回。本机 15:44:18 退役提交、16:19:18 独立核对原时限不变。 [退出检查点](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.result.json) 用户后续确认退出并删除该环境。 [后续残留回执](#t42-rds-only-field-source-eni-pending)

<a id="t42-rds-only-field-source-eni-pending"></a>

**2026-11-30 · 已确认用户退出，独立撤回仍有一张 ENI。** 用户回报 `psql 16.15`，公开 CA 和合成 SQL 两份摘要匹配。准确环境与会话 ID 和摘要未在本机 14:41:18 截止前齐备。之后用户确认退出并删除 `techlong-t42-rds-verify`，RDS 阶段未开始。 [现场回报](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.user-closed-named-source.json)

- **实际残留。** 子网清册返回非空，首个精确组回读使用启动态绑定规则，未留足差异诊断。已按原补件未用额度改为同组脱敏观察，三次全部返回 `eni-02f8a6467254a9379`，均为 `in-use`、同 VPC／子网／账户／组 `sg-0ead40babcf6ea54b`，带 `ManagedByCloudShell` 标签。EC2 回读的 RequesterManaged 和 Operator.Managed 均未置真，故旧启动投影停在绑定校验。最后一次本机 14:53:13.205（UTC−05:00）。 [最后回读](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.group-poll-observation-3.json) · [完整现场账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.events.ndjson) · [撤回停止回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.group-poll-cleanup.result.json)
- **范围对照。** 原 137 个元数据槽累计使用 22 个，其余 115 个未用。该来源的增加回读共 4 项，补件额度耗尽。另有认证只读 3 项，以及两次原生续期及两次配对 STS。现场 EC2 写入两次，分别为独占组创建和默认出站规则撤除。没有执行安全组删除、ENI 解绑、IAM 变更、CloudFormation 写、RDS 创建、数据库连接、Secret 值读取、ALB 或 ECS 启动。实际账单未查。
- **当时的待批范围。** 批准 SHA-256 `82c626ddc58ab16ad13fb7927b6f063bb36f9ae31b49f7394dbb3ccd76090d0c`。对同一临时组最多两次定向终态读取，间隔至少 10 分钟，记录准确 ENI 和关联状况。只有完整关联清册为空，才用原已批准的一次组删除及独立回读；仍在用则保留资源与真实错误，原时限不延长。T4.2 保持进行中。 [终态待批范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.enirelease-final.review.pending.json) 用户已批准，已起同轮终态读取。 [当前回读](#t42-rds-only-field-source-eni-terminal)

<a id="t42-rds-only-field-source-eni-terminal"></a>

**2026-11-30 · 精确终态补件获批，第一次回读仍有依赖。** 用户批准 `82c626ddc58ab16ad13fb7927b6f063bb36f9ae31b49f7394dbb3ccd76090d0c`。本机 14:57:24.761（UTC−05:00）取得完整结果，唯一一张 `eni-02f8a6467254a9379` 匹配同一 Sandbox、VPC、子网和临时组 `sg-0ead40babcf6ea54b`，EC2 报告 `in-use` 与 `attached`。未调用删除。 [批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.enirelease-final.review.approved.json) · [第一次回读](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.enirelease-final.observation-1.json)
- **当时的时序。** 同一范围已用一次定向读取。最后一次不得早于本机 15:07:24，原安全组删除和独立核对截止不延长。只有完整关联清册为空，才触发已经批准的删除和独立读回。

- **终态结果。** 本机 15:07:29.051（UTC−05:00）完成补件读取 2／2。最后一次完整回读仍显示 `eni-02f8a6467254a9379` 为 `attached / in-use`，绑定临时组 `sg-0ead40babcf6ea54b`。 用户控制台确认已退出并删除 CloudShell。安全组删除次数为 0，来源撤回未标为完成。 [第 1 次回读](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.enirelease-final.observation-1.json) · [第 2 次回读](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.enirelease-final.observation-2.json) · [终态回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.enirelease-final.result.json)
- **当时的范围核对和继续点。** 本补件仅覆盖准确安全组的终态读取。临时组删除 0 次，删除后组独立读取 0 次。全轮原生续期 4 次，每次均经同一身份 STS 核对。ENI 直接解绑或删除、IAM 变更、CloudFormation 写、RDS 创建、数据库连接和 Secret 值读取均为零。实际账单未查询。唯一下一步是核实准确 ENI 的服务侧释放结果，再按准确授权继续撤回。原本机 15:44:18 撤回提交和 16:19:18 独立核验时限保持。 T4.2 保持进行中。 本项随后已完成。 [独立撤回](#t42-rds-only-field-source-release-closed)

<a id="t42-rds-only-field-source-release-closed"></a>

**2026-11-30 · CloudShell 临时来源撤回完成，T4.2 仍待 RDS 实连。** 用户已批准 `32425d7aab9d18dbfa2829c8fca1451bb0e1f667808b35cb33132f80bc564c27`。本机 15:12:24.207（UTC−05:00）按准确 ID 读到 `InvalidNetworkInterfaceID.NotFound`，15:12:25.876 的完整同 VPC 临时组清册为零关联。随后按原授权删除临时组一次，15:12:29.453 证实该组不存在。原 15:44:18.189 撤回提交与 16:19:18.189 独立核对时限保持。 [批准记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.service-release.review.approved.json) · [准确 ENI 回读](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.service-release.eni-1.json) · [组关联清册](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.service-release.group-dependencies.json) · [撤回结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.service-release.result.json)

- **实际范围。** 新增定向读取用 2／4 次。首次 EC2 精确回读已证明 ENI 缺失，条件性的 CloudTrail 与第二次 ENI 读取未使用。组删除和删除后独立读取各一次，均来自原额度，本轮新增原生续期为零。用户本人现场确认 CloudShell 环境已退出并删除，EC2 独立证明网络依赖已释放。具体服务内部释放事件未查询。ENI 直接解绑或删除、IAM 变更、CloudFormation 写、RDS 创建、数据库连接和 Secret 值读取均为零。账单实际值未查询。回执文件 SHA-256 `ba41d7bbb75f06dfe389478ec6ec7f22d418f4c6a1d44c86de83b72c0490f9a6`。 [全轮账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-execution.field.events.ndjson)
- **当时的继续点。** 用本次已验证的 `psql 16.15`、CA／SQL 材料结果和网络生命周期证据，补齐新现场环境／会话 ID 及 ENI 的绑定采集，再提交新的单次 RDS 现场范围审批。保留本次已消费时限、原件和失败经过。T4.2 保持进行中，T4.3 仍待。 新范围已封存。 [现行待批范围](#t42-rds-only-next-source-review)

<a id="t42-rds-only-next-source-review"></a>

**2026-11-30 · 下一次单次 RDS 现场范围待批。** 本机 15:26:22.625（UTC−05:00）封存 SHA-256 `b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2`。上次现场已完整撤回。新范围使用单独批准、实际起点和独占调用槽，旧主管理栈原件和历史证据继续保留。 [准确待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.review.pending.json) · [上次撤回](#t42-rds-only-field-source-release-closed)

| 项目 | 当前取证和执行条件 |
| --- | --- |
| 环境、会话和工具 | 由本人预先打开浏览器 Network 录制，记同一 CloudShell 创建环境的 `environmentId` 和连接原环境的 CloudShell `sessionId`。SSM ID 单列。用发布的公开文本从同一终端回传私网 IP、`psql` 版本和 CA／SQL SHA-256。只有明确字段可采用。CloudTrail 可在浏览器字段缺失时备用，要求同主体、同来源和唯一确切链。 |
| 独立 ENI、计费前准入 | EC2 对准确 VPC、子网、新组、标签和终端私网 IP 独立回读。一个准确账号拥有的私网 ENI、IP 相吻合且无公网地址，才完成来源绑定。managed 字段记录实际状态。来源还须零入出站，计费前保留至少 117 次已列的读取和 10 次剩余写入。缺任何一项就按当次计费前撤回条件处理。 |
| 待批云范围与时限 | 同一 Sandbox 一台合成专用私有 PostgreSQL 16.14。直接 AWS 元数据最多 143 次，较旧定义增 6 个槽，明细为正向 ENI 1、释放 ENI 2、VPC 内组关联 1、可选 CloudTrail 2。原同类更新范围最多 12 次，用户控制台四个单次动作，角色实连最多 6 次，准确 Secret 版本单独批准。认证另含按需 3 项底层证明和 12 次显式原生续期及同身份 STS。上限 USD 5，核验后零留存。就绪时起算，T+22 来源，T+27 付费提交，T+49 冻结，T+92 提交退役，T+120 独立停费核验。 |

- **完成项和证据。** 实现浏览器正向链和从同主体 CloudTrail 唯一显式事件恢复缺失 ID 的后备路径。已离线验证混入 SSM ID、私网 IP 不匹配、错误组、字段缺失、旧组／ENI、过期和撤回额度不足的拒绝。公开文本的 CA 和 SQL 已还原并比对摘要。84 项离线测试全过，实际封存字节也通过本地模拟审批校验。 [操作手册](saas-first-open-rds-verification-runbook.md) · [取证文本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.public-input.txt) · [来源校验](../ops/aws-sandbox/first-open-rds-only-source-binding.mjs) · [执行准入](../ops/aws-sandbox/first-open-rds-only-next-scope.mjs) · [离线记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.offline.tap)
- **范围和未决事项。** AWS 账户请求、云写、CloudShell 启动、RDS 创建、数据库实连和 Secret 值读取均为零。实际控制台是否显示两个 CloudShell ID 须现场确认，CloudTrail 的具体字段完整性也待证。新范围与原 AWS 执行与撤回入口的接线尚待开工前完成，当前交付为本地取证和准入门禁。
- **唯一下一步。** 批准该准确摘要，并确认实际启动时以同一 Sandbox 身份在场并能通过私下 `psql` 提示取用凭据。获批后先绑定新范围的执行和撤回入口与绝对时限，再按相同清单启动。仍以同环境、会话、私网 ENI 和工具证据齐全作为 RDS 创建前门槛。T4.2 保持进行中。

<a id="t42-rds-only-next-source-approved"></a>

**2026-11-30 · RDS 专项现场因 CloudShell 同名停止，来源撤回已核实。**

- **本次批准。** 本机 15:32:04.535（UTC−05:00）记录用户批准准确 SHA-256 b0a45883b46557bfda7cb1503290b2bee05e0e657dcc8006d1933bb16d1debb2，确认同一 Sandbox 身份在场至独立停费核对完成，并在本机私下输入 psql 凭据。上次已撤回的来源和调用槽应保留作历史。Secret 实际版本仍按清单单独确认。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.review.approved.json) · [封存范围](#t42-rds-only-next-source-review)
- **开工检查点。** 接入并校验当次执行、控制台交接、撤回与实际本机时钟。累计 AWS 请求、云写、CloudShell 启动、数据库实连和 Secret 值读取均为零。T4.2 继续进行中。
- **开工与续期。** 本机 15:35:00.759 记录控制台身份和已开启 Network 录制，15:40:34.490（UTC−05:00）开始现场。新入口核验 14 份材料，四次历史续期只用作连续性证据，随后按本次批准消耗一次原生续期及同行 STS，确认身份一致。87 项定向离线测试通过。来源、付费提交、前向冻结、退役提交、独立停费时限依次是本机 16:02:34、16:07:34、16:29:34、17:12:34、17:40:34。本段开始时云写、CloudShell 启动、RDS 创建、数据库实连和 Secret 值读取为零。 [启动与时限](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.attempt.json) · [现场记录](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.events.ndjson) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.offline.tap)
- **实际预检与来源组。** 本机 15:40:56.890（UTC−05:00）通过 13 项预检，AWS 实读确认 Sandbox 身份、平台栈 Original 字节和七项物理绑定不变、RDS 名空闲、既有来源名与标签清册为空。15:41:11.008 核实本次唯一新安全组 sg-0a2fffd6904dcb07b 零入站、零出站，交给同一主体的 Network 录制标签，并附公开取证文本。此时实际直接元数据 20 次、云写 2 次，均用于预检和来源隔离。RDS 创建、数据库实连、Secret 值读取和真实订单领取为零。 [实际账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.events.ndjson)
- **现场停止。** 用户回报的本机时间为 15:42:13.296（UTC−05:00）。一次 CloudShell 创建返回“Environment with provided name already exists for user”，未取得本次环境或会话 ID。15:47:06.537 执行程序关闭前向，未发起 CloudFormation 变更集或 RDS 创建。既有同名环境的身份和状态未归因，本轮保留现状。 [操作回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.input-1.json)
- **独立撤回与实际范围。** 本机 15:47:26.811 分别回读目标子网带标签 ENI 为零、整 VPC 本次新组的关联为零。执行一次批准的组删除，再按准确 ID 独立回读为不存在。本轮新建来源零留存。累计 23 次直接元数据读取、3 次云写，云写依次为创建新组、移除默认 IPv4 出站、删除新组。另用一次原生续期及配对 STS，认证补件 0 次。新 CloudShell 创建尝试 1 次、成功 0 次，会话启动、RDS 创建、数据库实连、Secret 值读取、IAM 变更、平台栈变更、Cell 变更、发布和真实订单领取均为零。未用额度随本次关闭，旧槽保持关闭。本次时限保持原值。 [现场账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.events.ndjson) · [收尾回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.result.json)
- **剩余项。** 实际 CloudShell 环境与会话、同源 ENI、RDS 合成角色核验及退役仍待完成。离线入口 88 项回归通过，包含无 CloudShell、拒绝 Secret 和正常私下输入三条路径。 [离线回归](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-next-source.field.offline-integrated.tap)
- **当时的继续点。** 准备使用一个新且唯一的 CloudShell 环境名，绑定新来源和原撤回门槛后提交准确现场范围供批准。 用户随后更正为沿用原名称。 [同名接续](#t42-rds-only-same-name-continuation)

<a id="t42-rds-only-same-name-continuation"></a>

**2026-11-30 · 沿用原 CloudShell 名称。**

- **当次报告。** 本机 15:51:31.938（UTC−05:00）登记用户已删除造成冲突的同名环境，并要求保留原名称 techlong-t42-rds-verify。该时间是登记时间。服务侧名称可用性待现场核对。 [上次同名失败及撤回](#t42-rds-only-next-source-approved)
- **预期范围。** 原 Sandbox 账户、身份、区域、VPC、子网、一个隔离源组及原名称均保持。重新执行前用新清单和新执行槽，先核对同名环境清单。计费前要绑定本轮环境、会话和独立 ENI，预算 USD 5，撤回后零留存，Secret 值仍只由用户按实际版本另批。若同名创建仍被 AWS 拒绝，按原路径撤回本轮来源。
- **实际范围。** 此检查点只登记用户的删除回报和名称更正。执行者 AWS 调用、云写、CloudShell 启动、RDS 创建和实连均为零。上次窗口、调用槽和结果原样保存。
- **清单及本地核对。** 封存原名称的待批清单，绑定上次准确请求定义、停止和撤回回执以及最近的 CLI 续期证据。当前本机缓存代次与该回执吻合，实际入场仍核验当时状态。清单保留 143 次 AWS 直接读取、12 次云写和 USD 5 上限，沿用原绝对最晚可启动时间和就绪后相对撤回时限。把已列的控制台名称清单观察移到新安全组创建之前，新增 AWS 读取额度为零。现场必须登记独立新槽并绑定当前 CLI 与控制台，才可发送请求。 [准确待批清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.review.pending.json)
- **当次授权和名称核对。** 本机 15:55:55.918（UTC−05:00）登记用户在准确同名清单后要求“接着验证”，并确认同一 Sandbox 控制台显示原名空闲和 Network 录制已就绪。用户确认在场至独立停费核对，私下输入 psql 凭据。该观察在任何新安全组写之前取得。新槽和当次 CLI 尚待入场绑定，AWS 请求、云写和 RDS 实连在此检查点均为零。 [授权回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.review.approved.json) · [控制台观察](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.console-ready.json)
- **开工与证据。** 本机 15:58:43.022（UTC−05:00）打开新槽 20261130-2058，原执行槽保留关闭。离线验证 95 项通过，五份历史续期只验证缓存连续性，新槽内另用一次原生续期及同行 STS 验证同一身份。来源、付费提交、前向冻结、退役提交和独立停费硬截止依次为本机 16:20:43、16:25:43、16:47:43、17:30:43、17:58:43。 [实际起点及窗口](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.attempt.json) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.offline.tap) · [实际账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.events.ndjson)
- **预检和来源组。** 本机 15:59:05.459（UTC−05:00）通过 13 项实际预检。确认同一身份、平台 Original 和七项物理绑定、RDS 名和来源网络清册。15:59:20.226 将零入出站临时组 sg-018b1585ae5f43343 交给同一控制台标签做首次原名 CloudShell 创建及启动。手工核验来源最迟本机 16:20:43。此时累计 20 次直接元数据读取、2 次云写，RDS 创建与实连均为零。 [实际账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.events.ndjson)
- **控制台部分取证。** 用户回报本机 16:00:59.355（UTC−05:00）及符合本次 VPC、子网和唯一新安全组的创建请求参数。已请用户回传响应中的环境／会话 ID 和终端输出。同一来源仍待证，保持计费门槛。 [创建请求范围回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.source.partial-console.json) 用户随后回报创建响应为 CREATING，环境 ID 44b743b7-4e67-414a-846b-daa3b87009aa。终端连接和实际会话仍待证。 [环境创建响应回报](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.source.environment-creating.json)
- **计费前停止。** 用户随后回报了会话的完整连接响应，包含取证规定禁止回传的临时连接材料。执行程序本机 16:14:09.763（UTC−05:00）停在来源绑定之前，RDS 创建、数据库实连和 Secret 值读取均为零。现场回执仅保留环境 ID 与停止原因。已请用户关闭并删除环境 44b743b7-4e67-414a-846b-daa3b87009aa。 [停止输入](/outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.input-1.json)
- **控制台撤回回报。** 本机 16:15:29.006（UTC−05:00）记录用户确认退出并删除本次环境，实际删除秒点未单独提供。按上一轮同类 ENI 服务侧释放耗时，预留至本机 16:44:29 后再使用剩余的一次终态子网清册读取。只有清册为空且整 VPC 本次组关联为空才删除新组。原 17:30:43 退役提交和 17:58:43 独立核对硬截止保持。 [控制台关闭回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.source.console-deleted.json)
- **独立撤回。** 本机 16:45:02.721（UTC−05:00）AWS 回读确认目标子网 CloudShell ENI 清册为空，整 VPC 本次组关联为零。只执行一次批准的组删除，随后按组 ID 独立回读不存在。本次已确认零留存，原窗口已关闭。 [账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.events.ndjson) · [收尾回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/nov30-rds-private-verification-same-name.field.result.json)
- **实际范围。** 23 次 AWS 直接元数据读取、3 次云写（创建临时组、移除默认 IPv4 出站、删除本次组），另有两次原生续期和同身份配对 STS。用户一次创建获 AWS 接受并回报退出和删除。RDS 和 CloudFormation 创建、数据库实连、Secret 值读取、IAM／Cell 变更、真实开通均为零。工作区的当次回执未保存临时连接令牌和签名地址。95 项定向离线测试通过。
- **剩余项。** 同环境与会话的可用来源绑定、私网 ENI 与终端比对、RDS 角色/TLS 和数据库退役仍待现场验证。本次清单已消费，保留完成回执。
- **当时的继续点。** 固定只提交环境 ID、连接请求环境 ID、CloudShell 会话 ID、时间和终端校验输出的取证方式，完成本地核对后准备下一次同名验证。 [本次刷新现场](#t42-rds-only-same-name-fresh-readiness)

<a id="t42-rds-only-same-name-fresh-readiness"></a>

**2026-11-30 · 同名 RDS 现场取证及刷新。**

- **本次情况。** 本机 PowerShell 23:06:46.327（UTC−05:00）接续时，旧清单最晚启动 18:50:29.165 已过。最近同一 CLI 主体的实读时刻为 16:44:55.649，五小时已过。上一轮源组、ENI 的独立撤回只作历史和新来源排除证据。
- **批准及范围。** 本机 23:14:22.682（UTC−05:00）登记用户批准清单 fcf3a0be880ac34afc6b90348f638a3847f3c9d60e265b11eea9f833d569ca11。新增的 11 次元数据读取是 VPC、子网、路由、NACL、两项 DNS，KMS 密钥、策略、限定模拟，PostgreSQL 16.14 指定规格和 RDS 服务关联角色。先核对新 CLI 和既有平台栈，再逐项核验，完整通过才创建源组。原 143 次直接读取中保留同类核验和撤回额度，合计最多 154 次。写入最多 12 次，USD 5 上限，撤回后零留存，实际 Secret 版本另批。新增授权含新登录定向身份取证最多三项及本轮按需配对续期。 [新准确清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.review.pending.json) · [聊天批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.review.chat-confirmed.json)
- **取证入口。** 原名保持 techlong-t42-rds-verify。普通路径只收创建返回的环境 ID、连接请求的环境 ID、连接返回的 CloudShell 会话 ID，以及相应本机时间、终端私网 IPv4、psql 版本、CA／SQL SHA-256。少字段时用已批准的同一来源 CloudTrail 准确时间区间。输入采用字段白名单。完整响应、签名连接地址、Cookie 或令牌进入输入时直接拒绝，凭据内容留在浏览器。 [本地校验](../ops/aws-sandbox/first-open-rds-only-console-report.mjs)
- **实际范围。** 已完成本地接线、封存及 112 项定向离线验证，覆盖字段白名单、精确清单、身份门禁、11 项刷新投影、付费预留和历史槽拒绝。AWS 请求、云写、CloudShell 启动、RDS 实连及 Secret 值读取均为零。现场仍待本机新登录的两条时间、现态同一控制台和在场确认。 [离线回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.offline.tap)
- **本次身份与时钟。** 用户报告新登录时间区间 23:15:40.546 至 23:18:54.368（UTC−05:00），并授权按这两个实测点查询一次登录事件。已确认原名空闲、录制就绪、同一主体在场及凭据私下输入。3 项当次 CLI 身份读取通过，实际外层会话覆盖 2026-12-01 01:22:04.041 的独立停费截止。实际开工 23:22:04.041，来源、付费提交、冻结、退役提交分别为本机 2026-11-30 23:44:04.041、2026-11-30 23:49:04.041、2026-12-01 00:11:04.041、2026-12-01 00:54:04.041。现场槽 20261201-0422 与前次不同。 [准确时间补件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.auth-bracket.supplement.pending.json) · [身份回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.auth-proof.result.json) · [现场起点](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.attempt.json)
- **原预检完成，新增读取在发送前停止。** 本机 23:22:24.488（UTC−05:00）通过原 13 项预检。新增首项的键名 vpcPrimaryCidr 含大写字母，旧本地请求回执文件名校验在写入占用回执之前拒绝。实际新增读取 0，云写 0。保留原始失败回执，修复只放行已封存的键名并核对原槽的 13 项计数，恢复入口从首次未发送的刷新读取开始。 [实际回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.result.json) · [原请求账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.events.ndjson)
- **原槽续接与来源组。** 本机 23:26:00.216（UTC−05:00）恢复已通过的 13 项账本，原预检一项未重发。在同一 20261201-0422 槽通过 11 项现态刷新，24 项全过。23:26:34.226 交接零入出站新组 sg-0e8fe84390fae3288 给原名 CloudShell。此时 AWS 直接读已用 31 次（含刷新 11），写入 2 次；RDS 创建和实连为零。来源门槛仍是本机 23:44:04。 [续接账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.continuation.events.ndjson) · [断点离线回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.offline-continuation.tap)
- **来源核验通过。** 用户回传的两项环境 ID 一致、CloudShell 会话 ID 和同终端私网 IPv4 经两次观察相符，psql 16.15 及 CA／SQL SHA-256 均匹配。首个辅助 CloudTrail 回包未给出可用完整链，保留其一次读取。同一槽核对并恢复 34 笔已占用读写，按浏览器字段执行首次独立 ENI 读证，本机 23:39:23.758（UTC−05:00）把当次环境 f4b976e4-56d3-4bab-9123-b1ae1cbcb83e 同新组 sg-0e8fe84390fae3288、私网 ENI eni-09525d7ae0359c2ad 及终端绑定。无公网地址。已进入原 CloudFormation 变更集预览。 [现场来源及账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.source-continuation.events.ndjson) · [浏览器字段回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.source.browser-ids-observed.json) · [同终端再观察](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.source.terminal-reobserved.json)
- **付费变更已提交。** 本机 23:40:03.133（UTC−05:00）AWS 确认接受准确的九个 Add 资源的单次 CloudFormation 执行。此前已比对变更集 Original、九项预览和当前原栈。原有七项仍受保护。实例可用、绑定与私网实连尚待独立确认。 [当次变更账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.source-continuation.events.ndjson)
- **终态续接。** 前向执行已经 AWS 确认。第 6 次实际轮询前发生显式续期，后续本地间隔检查停在第 7 次发送前。用同一槽恢复 49 笔已用请求，未重发创建或执行。第 7 次读到 UPDATE_COMPLETE，以四份独立读取验证九项新增、原有物理资源和 Original。诊断一次已消费。 [暂停回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.source-continuation.result.json) · [终态及续接账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.forward-continuation.events.ndjson)
- **RDS 实例与一次凭据审批。** 本机 23:49:17.556（UTC−05:00）独立确认私有实例 db-ZZEQGNKUGIQVBBHOJIAV4ZK7AM 可用、PostgreSQL 16.14、5432 和删除保护开启。托管 Secret 元数据及定向 IAM 模拟通过。用户已批准同一实例唯一的 AWSCURRENT 实际版本由本人私下读取一次。执行程序只读元数据，此检查点没有数据库连接。 [版本批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.input-3.json)
- **私下凭据和 5432 交接。** 用户回报已私下取得准确获批版本。执行者在唯一来源组和该 RDS 目标组之间分别添加一条 TCP 5432 规则，并逐项回读。本机 23:53:03.585（UTC−05:00）向用户交接利用已核定 CA 和 SQL 通过 verify-full 启动一次合成引导。管理员凭据留在本人输入路径。 [实际账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.forward-continuation.events.ndjson)
- **私网应答与认证失败。** 用户一次从已绑定 CloudShell 连接私网 172.31.64.151:5432，PostgreSQL 返回 techlongadmin 密码认证失败。合成 SQL 未运行，三个角色探针未启动，私网到数据库监听端口收到实际响应。下一阶段按已打开入站的原退出分支，从同一目标读取删除保护状态并尝试第一次已批准的零客户端检查。 [引导回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.input-5.json)
- **私网和管理员 TLS 已通过。** 同一 CloudShell 的第一次撤回检查成功登录 techlong_control，实际 PostgreSQL 160014、角色 techlongadmin、5432、ssl=t、in_recovery=f、stats_visible=t。原口径同时返回 2 条其他 client backend，归属未知，原零客户端门槛未通过。合成引导与三个角色探针未通过／未执行。 [未过滤的原回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.psql-zero-before-original-observation.json) · [本次结束输入](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.input-6.json)
- **用户要求暂缓撤回。** 用户选择继续保持删除保护，未批准仅分类 rdsadmin 回环连接的补件。执行程序本机 00:03:53.894（UTC−05:00）结束。解除保护、源组撤回、RDS 退役和独立停费未执行。按最后回读，私有 RDS db-ZZEQGNKUGIQVBBHOJIAV4ZK7AM 可用，删除保护开启。CloudShell、sg-0e8fe84390fae3288、eni-09525d7ae0359c2ad 和本次两条临时 5432 规则尚未撤回。RDS 仍有运行费用，USD 5 是原限时试装上限，暂停期间实际费用未核对。 [暂停回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.operator-hold.json) · [执行结果](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.forward-continuation.result.json)
- **实际范围。** AWS 直接元数据读取共 57（其中刷新 11），写入 6（源组创建和隔离、同一变更集创建和一次执行、两条 5432 规则）。另有认证读取 3、原生续期及同一身份 STS 各 4。用户私下取用 Secret 一次，执行者读取 Secret 值 0。用户实际 TLS 连接尝试 2 次，首次认证失败，第二次为只读退出检查。合成 SQL、IAM／Cell 变更、真实开通均为零。 [账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.forward-continuation.events.ndjson)
- **当时的继续点。** 等待用户明确恢复撤回，届时以同一实例和临时来源的实际状态、已用调用及原截止为基础确认可用的撤回范围。 [后续恢复](#t42-rds-only-resumed-classified-drain)

<a id="t42-rds-only-resumed-classified-drain"></a>

**2026-12-01 · 同一试装实例恢复撤回。**

- **用户恢复授权。** 本机 00:08:43.104（UTC−05:00）记录恢复撤回及批准同实例只读分类。恢复沿用槽 20261201-0422 和原截止，57 次直接 AWS 读取、6 次写入、4 对原生续期与 STS 保留计数。原停费目标与实例范围保持。 [恢复授权](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain-classification.supplement.approved.json) · [上次暂停](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.operator-hold.json)
- **第一个分类结果。** PostgreSQL 160014、5432、同一管理员和 TLS 均匹配。总计 2 条，满足登录、库名均为 rdsadmin 且为回环的为 0，剩余 2。原严格门槛未通过。此次 SQL 只读，返回 ROLLBACK，未收到 PSQL_EXIT。本轮 AWS 请求与写入在此检查点均为零，未解除保护。 [实际分类](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain-classification.before.json)
- **后续获准范围。** 本机 00:12:34.441 批准准确补件 da70e984ac88ff5a6b980956d83b95e03cbf6566e5bf82980f7af3f7725e835c，同一实例和原 CloudShell 仅增加一次只读分组，字段限登录、库和来源类别。同一可核实的 AWS 保留角色本机连接可归为管理会话，其余须为零。解除保护后按同样标准用原剩余的一次核对。原 AWS 读写与截止不增加。 [分组范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain-peer-metadata.review.pending.json) · [准确批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain-peer-metadata.review.approved.json)
- **原截止结果。** 本机 00:27:49.599（UTC−05:00）确认原前置截止 00:27:04.041 已过。到点未收到已批准分组的实际行结果或 PSQL_EXIT。此次分组是否实际在用户终端执行待确认，现有证据仍仅为 2 条未归属。没有解除删除保护、撤回网络／RDS 或核实停费。上次实际部署的受保护 RDS、CloudShell 来源及临时规则待撤回，最后运行状态仍对应上轮回读。 [本次止点回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain-cutoff.result.json)
- **本地验证及范围。** 135 项定向离线通过，覆盖分组未知或非服务行时拒绝、同一槽既有 63 笔请求恢复、真实副作用门槛和续期下轮询间隔。实际用户首次会话分类只读，云端 AWS API、云写、Secret 值读取和真实开通均为零。解除保护前的负面结果及原时限原样保留。 [离线回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-private-verification-same-name-fresh-readiness.field.drain.offline.tap)
- **唯一下一步。** 在新的有效撤回范围内完成同实例会话分组和零非内部会话证明，再执行解除保护、撤回和独立停费。 T4.2 继续进行中。

<a id="t42-rds-only-withdrawal-separate-scope"></a>

**2026-12-01 · T4.2 同一 RDS 的独立撤回范围，进行中。**

- **当前检查点。** 用户再次要求恢复同实例撤回并批准只读会话分类，非 RDS 内部会话为零后推进。原槽 20261201-0422 的实际截止和账本保留。首次分类仍为 2 条未归属，后续已获准分组的实际结果和 PSQL_EXIT 待回传。最后回读的实例删除保护为开启。 [原截止](#t42-rds-only-resumed-classified-drain)
- **一次提交。** 仅撤回准确 RDS、原 CloudShell 和临时网络。定向读取最多 81 次，撤回写入最多 6 次，必要时同身份 CLI 证明最多 3 次、原剩余续期和身份核对最多 8 对。两次分组均须证实非内部会话为零，由用户在原终端私下输入密码。以获批后的本机实际启动时刻计时，按清单阶段截止，完成即停。原 USD 5 上限和不增加付费资源的范围保留，试装资源的留存目标为零。 [待批原件 34b331522a2d6932d2d785d627bd1223d7e5eab3f1359e36eee4701653dd25e0](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.review.pending.json)
- **范围与剩余项。** 本检查点只整理本地回执和范围，新增 AWS 请求、云端写入和执行者取用 Secret 均为零。保留原 RDS 删除保护，等待分组证据和独立撤回授权。既有 RDS 仍有潜在费用，尚无独立停费证据。
- **唯一下一步。** 取得同一终端的分组和退出回执，在这份范围获批且核对通过后按序解除保护、撤回并独立核对停费。T4.2 保持进行中。

<a id="t42-rds-only-withdrawal-direct"></a>

**2026-12-01 · T4.2 同一试装 RDS 直退，进行中。**

- **已批准的变更。** 本机 2026-12-01T00:38:35.4811140-05:00 记录用户指令“允许跳过会话分类，删除这次 Sandbox 试装实例”。当前改用直退清单 0b03a6d8bbb0a746768fb9a8eef71c97a903b06bd466e1316ff595a233824aae。原会话分组清单保留，未执行的新 SQL 次数为零。 [直退清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.review.pending.json) · [用户批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.review.approved.json) · [上一步](#t42-rds-only-withdrawal-separate-scope)
- **范围与顺序。** 同一 Sandbox 账号、区域、平台栈和 RDS 实例。先确认并结束原 CloudShell、撤回准确 5432 入站和同一环境，单独核对 ENI 释放、原临时安全组无依赖及删除回读。再用平台栈解除同一实例的保护并退役九个本次试装新增项，核对原七项、RDS、备份、快照、托管密钥及临时网络。最多 81 次定向读取、6 次撤回写入、最多 3 次同身份认证取证和 8 对续期核对。沿用原 USD 5 上限，目标留存零。退出完成即停。
- **实际检查点。** 直退批准已记录。此时新增 AWS、数据库请求及云端写入均为零，旧槽与原回执保留。CLI 外层到期回执为本机 01:48:52，短凭据已到期，等待同一 Profile 刷新，并行核验复用的本地执行入口。删除保护最后回读为开启，停费尚待证。
- **本地核验。** 126 项 RDS 定向测试通过，包含规则已缺失和原来源先撤的分支，直退入口读过 63 份原调用回执并验证候选与阶段模板。全部用本地或模拟资料。 [离线测试回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.offline.tap)
- **实际认证止点。** 本机 00:41:21，先尝试复用原已验证外层会话，发现本机短凭据已换代。第一次报错发生在任何 AWS 调用之前。随后按本机缓存写入时刻限定已批准的三次认证取证。STS 身份和定向 CloudTrail 登录事件核对通过，本机 00:43:00.393 在 GetSession 的外层覆盖判定停止。该判定原先要求覆盖完整 120 分钟，失败回执没有记录实际到期或各字段原因，不能据此断言会话已失效。
- **实际范围。** 新增认证读取 3 次，资源元数据读取、写入、数据库请求、抄取密钥均为零，直退执行槽尚未打开。最后已知删除保护仍开启，原 CloudShell、ENI 和临时组未撤回，RDS 停费仍待独立确认。 [旧代次止点](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.field.result.json) · [本轮账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.cache-attested.field.events.ndjson) · [最后回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.cache-attested.field.result.json)
- **补读已批准。** 本机 2026-12-01T01:27:21.4561099-05:00 记录用户批准 721cba6eafc9780acd966c08043e0d0166c1581ee1bee2303a7b20bc067b5627，只核对原登录事件和同一 CLI 会话，沿用清单内已列明的续期条件。原直退动作最迟启动时间为本机 01:23:35.481（UTC−05:00），已过期且未开槽。保留原审批及截止。 [补读清单](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.session-lookback.review.pending.json) · [用户批准](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.session-lookback.review.approved.json)
- **实际完成。** 本机 01:28:46.243（UTC−05:00）完成两次获批定向只读，确认同一 Sandbox 身份、唯一登录事件和同一 CLI 会话。占用原续期储备中的一次原生续期及配对 STS。短凭据续至本机 01:43:42，外层会话仍于本机 01:48:52 到期。取证时距外层到期约 20 分钟，扣除请求余量后约 14 分钟。 [实际回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.session-lookback.field.result.json) · [调用账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.session-lookback.field.events.ndjson) · [续期回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.session-lookback.field.native-renewal-1.result.json)
- **范围与剩余项。** 两次元数据补读已全部消费，另有一次原储备配对。AWS 资源读取或写入、SQL、密钥读取及撤回槽启动均为零。认证补读与旧写入授权隔离，129 项定向离线测试通过。删除保护最后回读为开启，临时网络尚未撤回，RDS 停费未确认。 [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.session-lookback.offline.tap)
- **唯一下一步。** 用同一 Sandbox Profile 完成一次新登录，在重新批准同一实例与临时来源的撤回范围后，按实际会话余量就绪启动。继续跳过 SQL，保持原 USD 5 上限，完成时独立核对实例、保留项和临时网络。T4.2 保持进行中。

<a id="t42-rds-only-withdrawal-morning-restart"></a>

**2026-12-01 · T4.2 同一 Sandbox RDS 重新启动撤回，进行中。**

- **确认范围。** 本机 2026-12-01T08:36:35.7816302-05:00 记录用户要求按原范围重新启动撤回。继承原直退精确实例、平台栈、CloudShell 与临时网络选择器及顺序。读上限 81、写上限 6、固定同身份认证取证 3 次、原生续期和配对 STS 8 对，SQL 与 Secret 值均为零，原 USD 5 上限。新周期与两个旧已关窗口分别记账。 [本轮范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.review.pending.json) · [用户确认](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.review.approved.json) · [旧周期](#t42-rds-only-withdrawal-direct)
- **当前检查点。** 同一 Profile 的本机安全缓存于 08:34:37.681（UTC−05:00）换代，短凭据至 08:49:37。缓存只证明有新本地代次，当前尚待同一 IAM 身份、登录事件和实际外层到期回读。此检查点的 AWS 请求和写入均为零。
- **实际认证与启动。** 初次入口因本地默认时钟参数错误停止，AWS 请求为零。修正后保留原尝试记录。三次获批认证读取确认同一 Sandbox 身份和新的 CLI 会话，外层到期为本机 20:34:36（UTC−05:00）。本机 08:39:44.039 打开本轮撤回槽 20261201-1339。 [认证回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.verified-preflight.field.auth-result.json) · [实际账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.verified-preflight.field.events.ndjson)
- **当前止点。** 本机 08:39:46，第一次准确 RDS 查询已消费原序号 2，目标校验报告实例当时非 available，回执未保留具体 AWS 状态。资源读取 1 次、云写入 0 次，未向用户请求关闭 CloudShell，也未解除保护或撤回临时网络。 [当次回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.verified-preflight.field.result.json)
- **实际状态。** 本机 08:42:57.713（UTC−05:00）完成原序号 3。准确实例 techlong-sandbox-control-pg16 已为 available，删除保护开启，无待应用修改，托管 Secret 状态为 active。本轮资源读累计 2、写 0；身份认证仍为原 3 次。复核入口第一次因本地取证字段误读停止于 AWS 调用前，回执保留。 [实际 RDS 状态](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.status-verified.field.result.json)
- **来源准备截止。** 本机原定 08:49:44.039（UTC−05:00）截止前没有收到原 CloudShell 的当前状态或额外保护回读批准。本机 2026-12-01T08:50:19.6587059-05:00 核对后结束于来源读取前。实际为三次认证读取、两次实例读取、云写入零。最后 AWS 回读为 available、删除保护开启，独立停费未完成。同槽续接和请求计数相关的 135 项定向离线检查已通过。 [本轮截止回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-cutoff.result.json) · [离线检查](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.offline.tap)
- **唯一下一步。** 取得原 CloudShell 现况以及来源撤回后一次保护状态回核的批准，在有效的同一 Sandbox 会话下按准确范围重启撤回，保留本轮时限和账本。T4.2 进行中。 [已提出的补读范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.protected-target.review.pending.json)

<a id="t42-rds-only-withdrawal-source-confirmed"></a>

**2026-12-01 · T4.2 原 CloudShell 已删除，继续撤回同一 RDS。**

- **当前检查点。** 本机 2026-12-01T09:09:08.4920536-05:00 记录用户要求立即继续撤回，且确认原 techlong-t42-rds-verify 已删除。现有浏览器页面已核实原 Sandbox 账号、操作者及区域。旧槽保持关闭，两次实际 RDS 读取计数保留。 [当前范围](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.review.pending.json) · [确认回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.review.approved.json) · [原来源关停](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.console-closure.json)
- **范围。** 沿用既有两阶段平台模板、六次撤回写上限及原 USD 5 上限。仅在原入口规则、ENI 和临时组独立确认撤回后，对同一准确 RDS 补一次只读，核验其标识及删除保护。沿用已核实的 CLI 外层和按需续期储备，先以 STS 配对核对同一身份。当前检查点没有执行新的 AWS CLI 请求或写入。
- **网络已撤回。** 本机 2026-12-01T09:11:04.1932002-05:00 开始已核实的新撤回槽 20261201-1411。当前同身份续期成功。删除唯一临时 RDS 入站规则，核实原 ENI 已释放和临时组无依赖，删除专用临时组并独立确认不存在。此检查点云写入 2，均限原临时网络。 [实时账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.field.events.ndjson)
- **解除保护与退役提交。** 原平台栈的解除保护阶段达到 UPDATE_COMPLETE。独立回读同一实例保护为关闭。AWS 已接受一次经预览的退役变更，选择器只指向本轮新增九项，变更仍在运行。已记 6 次云端写入，未确认退役终态或停费。 [平台栈回执和账本](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.field.events.ndjson)
- **退役与独立停费已确认。** 本机 09:16:01，准确平台栈变更达到 UPDATE_COMPLETE，独立校验封存 Original、原先七项资源和九项试装新增资源的移除。09:16:17.836（UTC−05:00）十项独立读回均为 ABSENT，包括试装 RDS、专属网络和参数资源、托管 Secret、自动备份与快照。原 CloudShell、临时入站、原 ENI 与临时组也均已撤回核实。本次试装未保留目标资源。实际历史账单金额未读取。 [结果回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.field.result.json) · [独立读回与栈回执](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.field.events.ndjson)
- **实际范围。** 本次发送 AWS 资源读取 40、撤回写入 6，另含 1 次原生续期及配对同身份 STS。撤回读累计 42，含前一轮实际读取 2。本次新登录三项认证取证、连接数据库、SQL、读取 Secret 值与创建试装资源均为零。六次写入均已核实，无未知写入。137 项相关离线检查通过。 [离线检查](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.offline.tap)
- **当时的继续点。** 本次撤回和停费核对已完成，现场停止。T4.2 保持进行中，合成引导和控制库／租户角色隔离验收仍欠证，后续按原试装验收范围另行安排。 [后续免测决定](#t43-cutover-readiness-20261201)

<a id="t43-cutover-readiness-20261201"></a>

**2026-12-01 · T4.2 免测与 T4.3 逐库切换前置核对。**

- **用户决定。** 本机 2026-12-01T09:23:08.1288786-05:00 记录用户明确跳过 T4.2 双库现场测试并继续。合成引导、控制库与租户角色隔离保留实际结果，记按用户决定跳过。T4.2 私网 PostgreSQL 16.14 与管理员 TLS、试装退役和独立停费仍复用原实证。 [T4.2 实际回执](#t42-rds-only-resumed-classified-drain) · [试装撤回](#t42-rds-only-withdrawal-source-confirmed)
- **实际前置核对。** 用现有 0014 入口生成无目标绑定的本地计划，核验 CA、0001–0013 校验和与固定 0014 脚本，计划 SHA-256 为 ea8a865bbf5ed06b28cece54e3e946330923330552d4ae52af7d2e0a51049bf0。已有模拟回归 6/6 通过，覆盖账本和身份漂移拦截、事务回滚、独立回读及提交结果不明时禁止重放。云端执行还须绑定准确 Endpoint、数据库和迁移角色 OID。入口目前只接受已定义的 Sandbox RDS 主机命名，若新目标命名不同，切换前另行核对适配。本轮 AWS 账户调用、实际数据库连接、创建、停写、切换和客户任务领取均为零。 [本地入口](../scripts/apply-reviewed-first-open-rds-0014.ts) · [现有模拟回归](../tests/t42-first-open-rds-0014.test.mjs) · [原离线计划回执](../outputs/t42-web-only-install-local/native-0014-plan.verified.json)

| 切换材料 | 已有证据 | 待定或待核实 |
|---|---|---|
| 持久目标 | 原平台栈持有共享私有 RDS 的候选，目标候选为私有 PostgreSQL 16.14、Single-AZ db.t4g.micro、20 GiB gp3、加密、删除保护及 1 天备份，数据库子网组覆盖两个可用区。临时试装实例及其专用依赖已释放。 [已定稿规格](saas-first-open-shared-alb-rds-change.md#databases) | 先批准实际持久目标的安装范围及预算，再绑定新物理实例、实际私网来源和两个逻辑库的角色。 |
| 控制库 | 固定目标库 techlong_control，Web／支付／开通使用用途对应的角色。原生 0014 可在源数据及 0001–0013 账本已对账后按目标绑定执行。 | 绑定 AWS SaaS 的准迁移 Neon 项目、分支、版本和数据范围，列清 Web、支付及开通写入方、停写安排和回退点。T4.1 Neon 测试连接继续用于本地。 |
| 租户库 | 历史候选为 Sandbox Aurora Express techlong-sandbox-express-d001 的 tenant_a0da1748bc4d5419_db，历史版本为 17.9。 [既有源核验](../ops/aws-sandbox/reviews/aurora-dual-mode-k2a-initialization-audit.executed.json) | 实际迁移租户、源角色及版本、受影响应用写入端、目标归属、版本兼容处理和回退边界待准认。SpeedFeastMain 为既有本地测试库。 |

- **当时的继续点。** 一次锁定持久共享 RDS 的安装范围、首库的准确 AWS 业务源和写入方、切换顺序及回退边界，提交对应批准后再动云端。两库分别停写、迁移、对账并验证过渡状态。T4.3 前置核对进行中。 [首库确认](#t43-persistent-target-control-first-20261201)

<a id="t43-persistent-target-control-first-20261201"></a>

**2026-12-01 · T4.3 第一库准备及一次只读范围。**

- **实际完成。** 本机 2026-12-01T09:35:35.4306723-05:00 开始第一库准备。对照本机 09:16 的独立 AWS 退役回读、原平台栈 Original 和历史 RDS 专项模板。确认按原规格可继续核对同一 Sandbox 平台栈、私有 PostgreSQL 16.14、db.t4g.micro、20 GiB gp3、1 天备份、双可用区私有子网及原候选 KMS。按原件数比对七项原资源及九项历史 RDS 新增，后者仅用于复算候选。新实例的物理标识及常驻预算仍待批准后的实际绑定。 [原栈原件](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/04-platform-conditional-residue-cleanup.template.json) · [退役及独立回读](../outputs/t42-sandbox-release-rehearsal-20261127/platform-only-inline-review/t42-rds-only-withdrawal-resume-20261201.direct.morning-restart.source-closed.field.events.ndjson)
- **首库材料。** 已从恢复后的任务定义锁定 Web 与 Stripe 回调各自的固定 Secret 引用。原平台栈 Original 有任务定义而无 ECS Service 资源，服务现状需独立核实。现有元数据只到两个引用，没有足以绑定实际源的 Neon 项目、分支与库名。控制库源的停写方、唯一写入点、可回退点和版本须由实际证据确认。 [Web 引用元数据](../ops/aws-sandbox/reviews/platform-web-credential-w7m.observed.json)
- **单批待批范围。** 仅从固定 Sandbox Profile 读取最多 16 次 AWS 元数据。先做固定身份核对，再分别查平台栈与候选 RDS、区域版本规格、VPC 及候选子网与路由、DNS、存储 KMS 与 RDS 服务角色，以及准确 Web 服务和条件成立时的固定任务定义及两个 Secret 元数据。身份不符停止全批。各独立读项尽量完成，配置漂移、未绑定资源或截断按实际登记。AWS 写入、Neon API、Secret 值、数据库连接、资源启停及试切均为零。SHA-256 890e3f5c60c253c2de067abdad7a71c884d96454217760b8bb5b23fd1155ed45。 [准确请求清单](../outputs/t43-first-cutover-20261201/control-source-and-rds-metadata.review.pending.json)
- **顺序已确认。** 本机 2026-12-01T10:02:10.3511034-05:00 记录用户确认先切 SaaS 控制库。控制库与一新一旧过渡状态完成对账和应用回读后，再安排租户库。用户本次确认的是顺序，原只读清单仍待批准。
- **暂停前的继续点。** 批准本轮最多 16 次固定 Sandbox 元数据只读，用一次回执核对持久 RDS 输入、Web 和支付的实际写入方。 [只读清单](../outputs/t43-first-cutover-20261201/control-source-and-rds-metadata.review.pending.json)

<a id="t43-pause-20261201"></a>

**2026-12-01 · T4.3 暂停记录。**

- **暂停决定。** 本机 2026-12-01T13:36:29.0900350-05:00 记录用户要求暂停 T4.3。停在 SaaS 控制库切换前置核对，继续保留既定顺序。控制库切换、对账及过渡状态回读通过后再切租户库。 [顺序与审批材料](#t43-persistent-target-control-first-20261201)
- **已完成与实际范围。** 已核对持久 RDS 候选规格、Web 和 Stripe 回调的固定数据库引用，并封存最多 16 次 Sandbox AWS 元数据只读范围。该批未获批、未执行。T4.3 的 AWS 账户调用、连接数据库、停写、迁移、切换和资源安装均为零。实际 Neon 源、持久实例和写入方仍待核对。 [原待批清单](../outputs/t43-first-cutover-20261201/control-source-and-rds-metadata.review.pending.json)
- **恢复点。** 等用户明确恢复 T4.3。届时核对原只读清单及证据是否仍适用，获批后从控制库前置核对继续。

<a id="t43-control-preflight-resumed-20261201"></a>

**2026-12-01 · SaaS 部署控制库前置核对（历史回执）。**

- **目标与实际写入宿主。** 复用常驻部署终态绑定 `ca-central-1` 的 PostgreSQL `16.14` 私有实例 `techlong-sandbox-control-pg16`，物理 ID `db-EXHLJ6E3V3SQDJKMMAUPE4Z6IA`，目标库名 `techlong_control`。5 次定向 AWS 只读确认平台 ECS 当前服务和任务均为零，准确 Web 服务返回 `MISSING`。RDS 组只允许平台 Web 与租户 API 两组安全组上 TCP 5432，无已绑定的迁移执行来源。现有 AWS 平台上无 Web／Stripe 写入宿主，Neon 内其他写入方需独立核对。原 16 次候选清单保留历史，本轮按实际范围核对。 [现场元数据](../outputs/t43-first-cutover-20261201/control-current-platform-metadata.json) · [基础设施终态](../outputs/platform-live-deploy-20261201/permanent-foundation-apply-v2-cell-resume/independent-terminal.json)
- **离线完成项。** 重新运行未绑定目标的 `0014` 预览，摘要 `ea8a865bbf5ed06b28cece54e3e946330923330552d4ae52af7d2e0a51049bf0`，固定 CA、迁移 `0001–0013` 校验和和 `0014` 校验和。`0014` 与 Web 对账回执绑定的 9 项离线测试通过。执行 `0014` 仍需实测目标库 OID、迁移角色 OID、`0001–0013` 账本及准确获批截止。历史 T4.1 Neon 18.7 与 AWS Web／Stripe Secret 元数据缺准迁移项目、分支及库身份，不能替代当前绑定。 [0014 离线预览](../outputs/t43-first-cutover-20261201/0014-local-plan-after-foundation.json) · [离线测试回执](../outputs/t43-first-cutover-20261201/control-readback-offline.tap)
- **实际范围与唯一下一步。** AWS 账户 5 次只读、零写入，Neon 调用、Secret 值读取、数据库连接、停写、导出、数据或架构写入、Web 发布均为零。待确认准迁移 Neon 项目、分支及库名和获准的私网执行来源。绑定后拟同批只读各一次，核对源版本／架构和写入方及目标结构、迁移账本／角色 OID，无业务行读取。若用户明确批准从空库初始化，仅需目标前置。仍按控制库优先，租户库与本地 SaaS 或 SpeedFeastMain 的连接维持既有范围。 [当前前置回执](../outputs/t43-first-cutover-20261201/control-preflight-resumed.review.json)

- **用户已选定历史控制库。** 以上一次已有成功终态的旧租户 `9c5ee9e64509dcad` 为锚点，用户选择其 SaaS 控制库。独立就绪回执确认 Neon 库 `neondb`、数据库 OID `16396`、当时 PostgreSQL 18.6。`public.app_instances` 的实例 `app_e897a4377bce498b9c5ee9e64509dcad` 为 `active`，`public.app_instance_deployments` 的 `dep_7c99bd249470184852f0dc74` 为 `ready`，`public.deployment_jobs` 的 `job_202c8dc12a8bf379f3a7c693` 为 `succeeded`。旧租户业务库另属 Aurora Express `techlong-sandbox-express-d001` 内的 `tenant_a0da1748bc4d5419_db`。归档留有可核对的 Neon 端点指纹，实际项目和分支仍待匹配。本次只核对历史文件，AWS／Neon 调用、连接与写入均为零。 [历史控制库终态](../ops/aws-sandbox/reviews/aurora-dual-mode-k2c-ready-reconciliation.executed.json#L162) · [开通记录](aws-auto-deployment-aurora-dual-mode-k2c-ready-reconciliation-executed.md#L17) · [端点指纹](../ops/aws-sandbox/reviews/aurora-dual-mode-k2c-ready-reconciliation.prepared.json#L47)

- **测试库结构导入请求，待确认来源。** 用户提出导入本地测试库的 schema，按仅结构、无测试业务行记录。现有本地 SaaS 使用 Neon 测试控制库，匹配 RDS `techlong_control`。Windows 本机 `SpeedFeastMain.public` 是租户业务结构，既有空 `test` schema 用于隔离演练。若选择 `SpeedFeastMain`，目标应为单独获准的租户 RDS 业务库，T4.3 控制库回执仍待独立完成。待用户确认源与目标，之后核对指定 schema、目标空状态、角色与 `0014` 所需账本。原成功开通所用 Neon 控制库的历史证据保留，本轮数据库、AWS 调用、导出、写入均为零。 [控制库 `0014` 校验](../scripts/apply-reviewed-first-open-rds-0014.ts#L107)

<a id="t43-control-schema-only-verified-20261201"></a>

**2026-12-01 · SaaS 部署控制库纯结构导出和恢复演练通过（历史回执）。**

- **预期与实际来源。** 用户确认从 SaaS 开发用 Neon 测试库导入结构到常驻私有 RDS `techlong_control`。本地 `DATABASE_URL` 的去凭据指纹与 T4.1 测试目标一致，实连读回库 `neondb`、OID `16396`、PostgreSQL `18.7`，全程验证服务端证书。源 `public` 有 40 张表，`0001–0010` 的账本校验和全部匹配，`0011–0014` 未登记且两个开通执行表均不存在。另查明注册、Stripe 和发布目录使用独立 schema。[源目录与账本](../outputs/t43-first-cutover-20261201/control-schema-neon-inspection.json) · [schema 清册](../outputs/t43-first-cutover-20261201/control-schema-neon-namespaces.json)

- **导出和兼容证据。** 核验 EDB 便携二进制包 SHA-256 `ead0bbc27fb678fa24dcf86b738981323042abd073c744103bf7f3aed23f9a33` 后，使用 `pg_dump 18.7` 导出 `public`、`deployment_release`、`sandbox_first_purchase` 和 `sandbox_registration`。`deployment_control_v6`、`techlong_cloud_worker_v5` 两个旧执行器 schema 及 T4.1 演练 schema 排除。导出含 43 张表的定义，无表数据、源角色或 ACL。复用现有便携 PostgreSQL 16.14，在一次性回环实例去掉 PG18 的 `transaction_timeout` 预置并复用已有空 `public`。恢复验证 43 张表为空、`public` 的 482 个列定义与源目录一致。57 个函数由专用无登录角色拥有，其中 29 个为 `SECURITY DEFINER`，这些函数及其他已恢复函数对 `PUBLIC` 的执行权限均为零。故意触发 SQL 错误后回读无残留。四条后续迁移及 14 条账本在隔离事务演练，事务已回滚。验证完毕已结束临时进程并清理目录。真实目标的登录角色、ACL、账本和 Web 所需合成验收记录待各自执行确认。[结构导出](../outputs/t43-first-cutover-20261201/control-schema-neon-current-app-export.json) · [恢复回执](../outputs/t43-first-cutover-20261201/control-schema-pg16-rehearsal.json) · [PG16 纯结构 SQL](../outputs/t43-first-cutover-20261201/control-schema-neon-current-app-pg16.sql)

- **范围核对。** Neon 连接尝试 5 次，其中环境内 DNS 失败 1 次。成功 TLS 连接 4 次，用于 7 次明示目录或账本查询及两次结构导出。Neon 业务行读取、源写入、现有本机库连接、AWS 账户调用、RDS 连接或写入、密钥值读取、Web 发布、真实客户开通均为零。现有 `SpeedFeastMain` 及其订单未接触。

- **剩余项与唯一下一步。** 获得同一 Sandbox 的私网 SQL 来源批准后，先核对 `ca-central-1` 私有实例 `techlong-sandbox-control-pg16`／物理 ID `db-EXHLJ6E3V3SQDJKMMAUPE4Z6IA`，确认目标 `techlong_control` 的库身份、现有 `public` 无用户对象及三个目标 schema 尚未创建。允许使用已获批的现成私网来源时优先复用。当前记录没有合格来源，拟沿用一次 `techlong-t42-rds-verify` VPC CloudShell，复核原 VPC `vpc-011dab69fff93972b` 与子网 `subnet-023b1a81311709ed3`，仅在当次批准后创建专用临时安全组和一对定向 5432 规则。若需密码，由操作者私下输入，确需查询密钥时先核对本实例版本并限本人私取。固定 CA 和 `verify-full` 验证目标后，在一个事务中以不具备登录权限的专用对象所有者导入四个 schema，并防止 `PUBLIC` 获得函数执行权限。提交后用独立连接检查结构、空表和所有权，结束会话并撤回临时规则、环境和安全组，独立核销。在目标已有对象、身份不符或执行结果不明时停止并回查。现行待批范围仅限此导入及私网交接，未包含应用角色／Secret 配置、迁移账本写入、`0011–0014` 上线、网站发布或租户库。

<a id="t43-control-schema-import-approved-20261201"></a>

**2026-12-01（温尼伯）· SaaS 部署控制库纯结构导入和只读复核（历史回执）。**

- 范围沿用上一条提案。一次原名 `techlong-t42-rds-verify` 的 VPC CloudShell、单一专用临时安全组，批准 TCP 5432 定向规则及随后的独立撤回。只导入四个现行 schema，提交后用新连接回读。导入范围排除业务数据、迁移账本条目、`0011–0014` 上线、业务角色或 Secret 配置、Web 发布和租户库。
- 固定 CLI Profile 首次报告会话过期。本人刷新后，身份、实例、来源子网、RDS 现有规则与临时组原名五项定向回读通过。常驻物理实例 `db-EXHLJ6E3V3SQDJKMMAUPE4Z6IA` 可用、私有且开启删除保护，`techlong_control` PostgreSQL `16.14`。目标安全组 `sg-02ae89b4888a6c51b` 原 Web／租户入站各一条 `5432`，准确规则为 `sgr-00e96d5effc7c6ddc` 与 `sgr-030c8653f236a9514`。临时组原名在该 VPC 当前空闲。控制台显示相同 Sandbox 身份。
- 本检查点 AWS 写入、RDS 连接与 SQL 写入均为零。下一步仅在就绪后建立一次获批私网来源、导入和撤回。


- **私网执行点已接通。** 临时组 `sg-05cbbc3d7e8d6a558` 的默认出站已撤，独立回读仅允许至目标组 `5432` 出站、入站为空。组内唯一 ENI `eni-0b00d0640080832bc`，私网 `172.31.26.97`，服务说明与 `ManagedByCloudShell` 标签相符，附着时间晚于专用组创建，VPC 和子网匹配且没有公网关联。EC2 两个托管布尔字段为 `false`，第一次严格查验因此停止于规则写入前。按实际服务元数据重新绑定后，只添加临时入站 `sgr-06234bf7cc4b46a6f`，独立回读确认两条原规则未改动。[临时来源回执](../outputs/t43-first-cutover-20261201/control-schema-network-source.json) · [准确入站回执](../outputs/t43-first-cutover-20261201/control-schema-network-ingress.json)
- **SQL 交付。** 固定导入 SHA-256 `67ca2227f72dbdf2fa9d99dcd3c918fd787ac6df27e41405927273285f32b4f0`，本机真实 PostgreSQL `16.14` 的非超级用户 TLS 演练通过。已测身份、空状态、失败回滚、重复导入拒绝、提交后新连接读回及函数最小执行权限。已交接三段独立 `psql` 操作，密码仅由操作者私下输入。真实结果待回传。[锁定清单](../outputs/t43-first-cutover-20261201/control-rds-import-manifest.json) · [离线验收](../outputs/t43-first-cutover-20261201/control-rds-import-offline.json)

- **撤回检查点。** 尚未收到本次 SQL 的预检、提交或新连接回读。现有证据无法确认是否开始 SQL 或是否提交，不能把无回执当作数据库空状态，恢复时先只读核对。已精确撤销 `sgr-06234bf7cc4b46a6f`，独立回读该规则消失、Web 和租户原规则保持各一条。已通知操作者保留 SQL 结果后退出并删除本次 `techlong-t42-rds-verify`。撤规则后独立回读仍为 `eni-0b00d0640080832bc` 正附着。确认退出且 ENI 释放后才删除 `sg-05cbbc3d7e8d6a558` 并独立回读。未发布 Web、未动常驻 RDS 配置、未领取租户。[撤回检查点回执](../outputs/t43-first-cutover-20261201/control-schema-network-cleanup.ndjson)

- **连接超时补证。** 操作者报告已执行脚本，遇到 `psql` 连接超时。回传原文 `psql: error: connection to server at "techlong-sandbox-control-pg16.cn8aaekuqf1r.ca-central-1.rds.amazonaws.com" (172.31.64.141), port 5432 failed: timeout expired`。报错地址与当前 RDS 私有 ENI 一致，确认失败发生在该条会话的连接阶段。温尼伯时间 20:03:10 已读回临时 `5432` 入站，20:14:24 撤销获回执，20:14:25 独立回读确认规则已不存在。实际执行时间及前序 `T43_` 阶段未提供，暂不能确认发生在已撤规则之后或判断是否有更早的提交。脚本依次用三条独立连接执行，`T43_TARGET_PREFLIGHT_OK` 标记只读预检通过，`T43_SCHEMA_IMPORTED` 位于 `COMMIT` 后，`T43_SCHEMA_READBACK_OK` 标记新连接读回。首次连接超时会停止在导入前。未看见回执时不能据此断言是否提交。
- **拓扑定向只读及撤回。** 五次定向 AWS 只读确认常驻 RDS 可用，当前私网 ENI `eni-0f8b6233a79396a03` 地址 `172.31.64.141`。源与 RDS 私有子网的 `172.31.0.0/16` 走 VPC 本地路由，现有 ACL 双向 IPv4 允许。该证据反映当前配置，未进行 5432 实测。额外一次只读确认本次 CloudShell 的 ENI `eni-0b00d0640080832bc` 仍附着，临时组尚未删除。未恢复规则，无数据库连接、DDL 或其它写入。先按原回执定位并核销本次来源。若需要继续实库，按新获批范围先做同一 VPC 来源到准确端点的私网 TCP 探测和只读状态检查，再决定是否有必要执行 DDL。[拓扑回执](../outputs/t43-first-cutover-20261201/control-schema-timeout-topology.json)

- **最小只读复核已备好。** 在同一来源另批后只重新开放一条定向入站，依次核对当前端点解析、TCP 5432、TLS 及四个 schema 的系统目录与专用所有者。脚本仅在 TCP 成功后提示一次密码，随后回滚只读事务。语法与固定 CA 已本地核验，未执行真实连接，未重跑任何 DDL。SHA-256 `81a4caebabde9271ee3b1f6cff5f6ba1194c38db6bde00e3504193a93cf8761a`。[只读复核脚本](../outputs/t43-first-cutover-20261201/control-rds-cloudshell-readonly-probe.sh)

- **同一来源只读复核已开放。** 用户确认原 CloudShell 仍在并批准一次定向复核。重新核对 Sandbox 身份、常驻 RDS、原 ENI、临时组出站和目标组基线，只新增 `sgr-0d949eaa76dc72dd9` 并已独立回读。此次权限只覆盖 TCP 探测与一次 TLS 只读系统目录查询。未运行导入 SQL。收到结果立即撤回并核对原规则。[重开回执](../outputs/t43-first-cutover-20261201/control-schema-readonly-reopen.json)

- **实库只读复核通过。** 操作者回传 `T43_READ_ONLY_INVENTORY_OK`，CA 核验通过，实库 `techlong_control`、版本号 `160014`、SSL `true`、只读事务 `on`，最后 `ROLLBACK`。`public` 存在且 0 张表／0 个例程，`deployment_release`、`sandbox_first_purchase`、`sandbox_registration` 均不存在，专用 `NOLOGIN` 所有者未见。先前批准的四 schema 导入未落库，本次只读未运行导入 SQL。目录探针未运行完整空库保护检查，下次导入仍先走原获验预检和事务内目标保护。[实库目录回执](../outputs/t43-first-cutover-20261201/control-schema-readonly-inventory.json)
- **范围核对与唯一下一步。** 一次定向 TCP 探测配一次 TLS 连接，仅核对身份、系统目录和专用所有者。数据库 DDL、业务行、部署及真实客户开通均为零。已撤准确规则 `sgr-0d949eaa76dc72dd9`，独立回读原 Web 与租户入站各一条保留。下一步按原范围退出准确 CloudShell，等待 ENI 释放后核销临时组。实际实库 DDL 仍待重新绑定批准。[规则撤回回执](../outputs/t43-first-cutover-20261201/control-schema-network-cleanup.ndjson)

- **净退出已独立确认。** 用户确认已删除本次原名 CloudShell。首次读证 ENI 尚有绑定，未删除安全组。AWS 随后回读为 `available` 且无附着，最终独立确认 `eni-0b00d0640080832bc` 已消失、临时组 `sg-05cbbc3d7e8d6a558` 无关联且已删除，临时入站不存在，原 Web／租户两条规则保持。当前无本次临时资源待核销。下一步为按准确范围另批四 schema 的严格空状态预检、单事务导入、提交后新连接回读。[撤回终态](../outputs/t43-first-cutover-20261201/control-schema-network-cleanup.ndjson)

<a id="t42-shared-trial-rds-exit-expiry-approval"></a>

**2026-11-27 私网来源、现场停费及 24 小时处置的一次待批（温尼伯）。今晚暂不开窗。** 这是原清单同一份拟批的三个条件。第 5.2 节既有来源规则继续有效，当前没有可用且已获准的既有来源，历史 Web 缺失、服务管理 ENI 与原 Express 路径均不合格。以下 CloudShell 为一次性例外，只有获得明确批准并满足全部执行前提才能使用。 [当日网络读证](#t42-shared-trial-a-today-result) · [第 5.2 节](#private-network)

1. **RDS 私网来源。** 建议本批只允许一次创建名为 `techlong-t42-rds-verify` 的 CloudShell VPC 环境和一次会话。仅用 Sandbox `402010193138`、`ca-central-1`、`vpc-011dab69fff93972b` 和已观察的既有子网 `subnet-023b1a81311709ed3`。候选控制台操作者为 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`，须确认是同一账户、准确主体且具有环境、ENI 和退出所需权限。拟只创建一个同名专用 SG，零入站，先移除默认全放行出站，再只放行至本批 RDS SG TCP 5432，目标端只加一条来自该组的入站。实际环境 ID、绑定的受管 ENI／私有 IP、组 ID 和规则 ID 只能在独立回读后使用。核对所在 VPC、原子网 NACL 和原生私有 DNS；不改既有路由、NACL 或公网可达性，不新增 NAT、客户 VPC 端点、服务器、ECS 或 IAM。CloudShell 基础服务无附加费，底层管理网络为 AWS 所有，普通数据传输按实际费率，全部仍受 USD 5 边界。若权限需要新增，冻结该项。在退出前结束会话、撤准确 RDS 入站一次并独立回读、删除准确 CloudShell 环境一次、确认其 `ManagedByCloudShell` ENI 不存在后，仅删除本批专用 SG 一次。 [CloudShell VPC 限制](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html) · [CloudShell 和 ENI 权限](https://docs.aws.amazon.com/cloudshell/latest/userguide/sec-auth-with-identities.html) · [费用](https://aws.amazon.com/cloudshell/pricing/)
   - 使用 CloudShell 预装 `psql`。只传入已封存的公开加拿大中部 RDS CA，长度 4,604 字节，SHA-256 `7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f`。核对原生私有端点和 `DbiResourceId` 后以 `sslmode=verify-full` 验证 TCP 5432。拟最多三次真实数据库连接，批准的最小控制库和租户登录各一次正向，只回读库名、角色与 TLS，再一次租户登录连控制库，要求明确的数据库权限拒绝。超时、口令错误、错库或缺库均不能作为隔离证据。现有 RDS 渲染关闭 IAM 数据库认证，使用准确批准的最小登录和安全输入，不通过新增网络取 Secret 值或安装客户端。缺两个已有已获准的库和登录时不连库，完整 T4.2 仍需在本次试装审批里准确绑定一对合成对象及所需 SQL／密码交接权限，不能仅以 TCP 或 TLS 结果代替隔离。不开真实租户、不导入业务数据。 [封存公共 CA](../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt) · [预装软件](https://docs.aws.amazon.com/cloudshell/latest/userguide/vm-specs.html) · [证书校验](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)

2. **现场停费时序。** 建议以仍为 `available` 的本批空试装 RDS 直接退役取代原末尾先停库的路径。现行模板保存 `Retain` 和保护，AWS 不允许修改已停实例，文件中的旧先停方案无法按原样在 24 小时内解保护。需要一次明确批准变更退役终态，并按旧栈归属修改／验证渲染器。按当地 **18:00–20:00 CST**，建议最迟 **18:20 冻结前向**，不等 19:30。清除验证来源、排空连接、确认无使用者和未知提交。Cell 已安装则恢复准确的原输出一次，核对本批 17 个导出零引用。然后在平台一次解绑及处置准备变更集中仅为获准的准确 RDS 在 `available` 时关闭删除保护、设 `DeletionPolicy: Delete` 和 `DeleteAutomatedBackups: true`，明确不生成最终快照并禁止替换。见证该结果和新实例身份后，平台一次只移除本批 ALB／应用网络和这座试装 RDS。目标最迟 **18:50** 提交准确退役，留 **70 分钟** 至 **20:00**。独立确认 RDS 实例不存在以及本批 ALB／公网 IPv4 已释放，还要确认不留验证源。两小时绝对结束、USD 5 和历史 19:30 最迟边界仍在，提前退出是本次待批的新门槛。
   - 主路径最多三份退出变更集，每份一次创建和一次执行，平台独占私网依赖若需待 RDS 删除后处理，最多另一次精确平台变更集纳入下一项到期处置。未创建的 Cell 分支仅按已确认 Original／零引用证据跳过其写入。保留原栈、原主路由、共享密钥和原业务。AWS 标明停机可能耗时约一小时，删除耗时也可变，18:50 与 70 分钟只是执行门槛，不能从历史旧实例证明终态能如期。开窗前须有能收尾的实际权限和证据。变更回包不明或到时只见 `deleting` 时停在已确认点，记最后状态与可能残留费用，不重试、继续前向或延长窗口。今天尚无这套新退役路径的候选模板、实际执行证据或获批源，因此不开窗。 [历史时序](aws-environment-tool.md#L42) · [AWS 现行停止与时长](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html) · [AWS 删除与时长](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_DeleteInstance.html) · [CloudFormation 删除策略](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)

3. **24 小时到期处置授权。** 同份审批明确允许销毁仅本批创建、全程无业务数据、无使用者的 `techlong-sandbox-control-pg16` 及其自动备份，不取最后快照。所有动作以创建回执加独立读回绑定平台 `FirstOpenPostgresDatabase`、DB ARN 和不可变 `DbiResourceId`，同名旧库、手工快照、AWS Backup 恢复点、跨区备份和共享密钥排除。RDS 托管管理员 Secret 由 RDS 随实例删除，对实际回读的准确 Secret ARN 只查元数据确认，无独立强制删除。按 `DbiResourceId` 核对本批自动备份与手工／最终快照残留；有未知或超范围对象时独立记录，不能扩大清理。只允许移除严格证明是本批新建的、已无依赖的专用私网组、子网、路由及关联。
   - ECR 先逐仓固定两个已审摘要的发布前存在性与引用，处置只限本批实际新增的 `t42-sandbox-0d24d19746776be3` 和 `t42-sandbox-a9fdabdca32e263d`，各一次按标签删除并按精确对象独立回读。删最后一个标签会删除镜像，原来已存在、已有任何消费者、上层清单或未知归属时跳过并记残留，绝不按摘要或删仓。处置及其独立读回另列请求边界，不能计入发布 382 次权限。所有获准留存项目限实际退出后 **24 小时**，按当日晚窗口最迟 **11 月 28 日 20:00 CST**。不等留满才开始，终态以准确对象缺失或明确仍获准的保留状态独立证明。采用一次性库后，T4.3 的实际持久目标以后以新物理身份另行绑定。 [RDS 托管 Secret](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html) · [CloudFormation RDS 更新与备份](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-rds-dbinstance.html) · [精确备份回读](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBInstanceAutomatedBackups.html) · [ECR 标签删除语义](https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_BatchDeleteImage.html)

**范围及唯一继续点。** 本轮核对公开官方规则和本地结果，复算 20／30／70 分钟及 24 小时的绝对时钟，复核原子网、控制面目标名缺失及 CA 摘要。AWS 账户读取和写入、CloudShell 或 SG 创建、连库、IAM、GitHub 操作、发布、安装和清理均为 0。唯一继续点是用户一次审定上述三个同批边界。若获准，先按准确对象编制及审查台阶、权限、角色／库绑定和绝对执行范围，确认 ECR 实际回执、退役时序和权限后，只能在准确获批的窗口开工。T4.2 保持进行中。今天候选不因批准而重用或延长。

<a id="t42-shared-trial-rds-exit-expiry-confirmed"></a>

**用户一次确认回执（2026-11-27，温尼伯）。** 已确认上一条的单次 CloudShell VPC 验证例外、18:20 冻结前向／18:50 前提交退役／20:00 前独立回读 RDS 不存在且 ALB 与公网 IPv4 已释放，以及试装新建无业务数据无使用者对象的 24 小时到期处置边界。准许的拟批处置语义包含新 RDS 在仍为 available 时按原平台栈严格解除删除保护、退役时跳过最终快照且仅删除其自动备份，以及对确证新建且无旧引用的两枚试装 ECR 标签逐仓各处置一次。原有 RDS、业务数据及共享资源保护保持。真实执行须先绑定登录、权限、物理归属、ECR 及窗口并取得准确授权，今晚仍不开窗。确认范围不需要重复审批。 [三项合批范围和停止条件](#t42-shared-trial-rds-exit-expiry-approval)

**本地输入对照。** 保留 15:45 只读回执字节，复核候选控制台主体、VPC、子网、当时未占用的 RDS 名称、封存公共 CA 和三段时限。按已在仓库的角色渲染器核对测试夹具能够分别约束控制库、租户库和跨库拒绝。复核本机 19 项控制面操作的准确选择器名。CloudShell VPC 仍为控制台操作，本地 CLI 模型未提供该服务。以上只证明本地输入和模型，实际测试账户、凭据及云端有效权限仍没有回执。 [输入和 API 模型断网核对](../outputs/t42-shared-a-approved/confirmed-boundary-inputs.verified.json)

<a id="t42-shared-trial-rds-exit-expiry-local"></a>

**2026-11-27 已确认三项边界的本地候选验收（温尼伯）。** 一次确认已登记，无需再审同样的范围。此验收以断网测试验证选择器、台阶、停止点和否决场景。测试夹具使用合成角色和云返回，真正调用与有效权限仍需独立回执。 [用户一次确认回执](#t42-shared-trial-rds-exit-expiry-confirmed) · [35 项定向回归](../outputs/t42-shared-a-approved/confirmed-rds-retirement-local.tap)

| 已确认项 | 实际本地交付和门禁 |
|---|---|
| 一次性 RDS 私网来源 | 锁 Sandbox 控制台主体、`ca-central-1`、准确 VPC 和现有子网，先证实仅到本批 RDS TCP 5432 的专用 SG 和非公网 ENI。候选只允许一个环境和一个会话，两个已批准最小登录均存在后方可核对最多三次独立连接预期。18:20 CST 后禁止任何前向验证候选。能够比对完整路径、已确认部分完成及正面证明从未尝试的退出证据。源环境、ENI、精确入站规则或 SG 仍在、回包不明或归属模糊时冻结。未新增可调用的部署任务、登录或 SQL 写入。 [来源候选](../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs) · [断网测试](../tests/t42-first-open-shared-cloudshell-candidate.test.mjs) |
| 现场直接退役 | 仅接受 18:20 前冻结、排空、CloudShell 退出已独立证明和 Cell 输出零引用。新 RDS ARN、`DbiResourceId`、创建归属、无业务数据及现时 `available` 分别绑定。解绑阶段只为该实例解除删除保护，设置显式 Delete 策略与 `DeleteAutomatedBackups: true`，同时保留替换保护。读取确认后，最终变更集仅移除本批 RDS 和应用边缘，最迟 18:50 提交，20:00 前以准确 RDS typed absence、ALB／公网 IPv4 和验证源释放为终态。仅试装拥有、零其他消费者且经独立定位的私网附件才可在同一晚期变更集中预设 Delete 元数据，仍按物理存在保留至到期提案。不符合保留策略或未知状态，不生成越界动作。原 Stop 路径按历史入口留档。 [直接退役候选](../ops/aws-sandbox/first-open-shared-install-candidate.mjs#L749) · [断网测试](../tests/t42-first-open-shared-trial-exit.test.mjs) |
| 24 小时处置 | 从确证本批新 RDS 和应用边缘退出的时刻起算 24 小时。独立关联创建的同一物理 ID 和归属摘要。附属资源若仍为 Retain、归属未证或被引用就阻止物理清理。仅对证实已就绪且保持原栈的独占附属物渲染最多一份额外平台变更集。托管 Secret、自动备份和快照只生成残留核对，不强删。每仓只对当前唯一标签仍为本批准确标签、发布前摘要未存在、实际发布和独立回读已确认、引用全为零且未尝试过的对象给出一次标签级删除候选。截止或不明时记录残留，拒绝补发。 [24 小时候选](../ops/aws-sandbox/first-open-shared-trial-expiry.mjs) · [断网测试](../tests/t42-first-open-shared-trial-expiry.test.mjs) |

**范围、剩余项及唯一继续点。** 35 项定向断网测试、语法和 eslint 通过，15:45 实际只读回执摘要保持一致。本轮 AWS、GitHub、连库、创建、更新、删除、发布、安装、撤回、领单均为 0。尚缺真实控制台和 CloudFormation 有效权限、两个测试登录及其最小授权、物理归属和独立回读、实际可行的退役时序、受审 ECR 发布及回读和准确执行窗口。今晚暂不开窗，T4.2 保持进行中。唯一继续点是在现有回执内一次绑定上述现场前提和真实执行批次，确认过的三项边界无需重复审批。

<a id="t42-shared-trial-live-binding"></a>

**2026-11-27 现场执行批次绑定核对（温尼伯）。暂不能批准安装。** 温尼伯 17:14:34 CST（23:14:34 UTC）核对当前时钟，并用同一张清单区分可锁定的输入、开窗前的缺项及获批执行后产生的回执。保留 15:45 已消费的只读批次、三项用户确认和 35 项断网证据。 [实际只读结果](../outputs/t42-shared-a-approved/execution-result.json) · [确认边界](#t42-shared-trial-rds-exit-expiry-confirmed) · [离线验收](#t42-shared-trial-rds-exit-expiry-local)

| 检查 | 可锁定的输入和证据 | 开窗前缺项或现场验收 |
|---|---|---|
| I1 · 镜像与两栈 | 本地复算两份封存归档 SHA-256 均匹配，平台 313,338,460 字节，租户 65,226,217 字节。仍使用文中两个固定清单摘要与原仓新标签。漏洞库 48 小时门槛至温尼伯 11 月 29 日 07:04:37 CST。15:45 回执确认两栈 Original 保真，平台 7 资源，Cell 12 资源，均无待处理变更集。 [封存标识](../ops/releases/first-open-ecr-raw-artifacts.mjs#L15) · [库龄回执](../outputs/t42-fresh-db-rescan/resumed-20261127/db-intake.verified.json) · [两栈回执](../outputs/t42-shared-a-approved/execution-result.json) | 发布端缺实际固定调用与复用工作流 SHA、官方制品交接坐标、两份写入会话。读取端缺独立有效身份、每次 PutImage 后的即时通道及两端分别受控的持久记录位置。原平台角色七项显式拒绝，租户七项模拟允许，独立读取模拟未证实。受保护本地适配回执只有 13 次合成请求。发布上限仍为 382 次，Grant、Revoke、独立回锁及到期处置按准确动作另批。两仓真实按摘要读回须在试装前取得。 [受保护入口](#t42-shared-trial-a-bound-job) |
| I2 · 实际执行身份 | 15:45 身份为 `techlong-sandbox-dev`，对应批准的 `techlong-sandbox-user` 登录。平台栈无 RoleARN，Cell 沿用 `TechlongSandboxFirstAcceptanceCellExecutionRole` 且环境段只改输出。两个旧到期参数继续作为基线保留。 [两栈身份回执](../outputs/t42-shared-a-approved/execution-result.json) | 旧登录已于温尼伯 15:58:02 CST 到期。缺覆盖新绝对窗口的实际会话、平台派生有效权限、Cell 输出消费者兼容证据和独立验收身份。对准确两栈审核安装模板、参数和回退动作，现场独立核对实际变更集 ARN、差异、执行结果和无替换。 |
| I3 · 共享 RDS 与合成登录 | 存储密钥候选 `637acceb-4c09-49d5-ac95-7ff8b22069a9` 的状态、类型及指定 IAM 用户的两项模拟已核对。新实例 `techlong-sandbox-control-pg16` 的预期规格为 16.14、db.t4g.micro、20 GiB gp3，15:45 同名回读为不存在。CloudShell 只允许对该实例执行最多三次已确认的 TLS 验证。 [存储密钥与角色回执](../outputs/t42-shared-a-approved/execution-result.json) · [来源及登录门禁](../ops/aws-sandbox/first-open-shared-cloudshell-candidate.mjs) | 缺实际 RDS grant 所需权限、准确合成租户标识、两库最小登录的准备主体、允许的初始化 SQL 与安全凭据交接。实际 DB ARN、DbiResourceId、私有端点、宿主证明和目标 SG 只在获批创建后的独立读回填写。库与登录均就绪才允许两次成功登录及一次明确的跨库权限拒绝。 |
| I4 · 共享入口与私网来源 | 锁同 VPC `vpc-011dab69fff93972b`、现有 `subnet-023b1a81311709ed3` 和原主路由表。证书、Trust Store、公有 Hosted Zone 的准确标识已取证。其 09:35 CST 快照逾执行手册的五小时，15:45 批次未重复上述三项。 [专用网络差异](../outputs/t42-shared-dedicated-network-local/network-diffs.verified.json) · [入口来源回执](../outputs/t42-shared-trial-read-resume/read-result.json) | 新窗口只刷新影响安装判断的入口事实，核对同一 CloudShell 控制台身份及生命周期、SG、ENI 和退出权限。获批创建后才记录环境、专用 SG、非公网 ENI 与准确 5432 规则 ID，继而分别回读路径与退出。保留原主路由、在用子网及现有入口。 |
| I5 · 费用、退出和留存 | USD 5 上限及以实际独立退出确认起最多 24 小时已获确认。候选窗口从 18:00 到 20:00 CST，向前 20 分钟、冻结至提交退役 30 分钟、提交至独立回读 70 分钟。正常退出最多三份变更集，Cell 确证从未尝试且仍为 Original 时才可省去 Cell 回退，并仍核对全部 17 个导出零引用。 [直接退役门禁](#t42-shared-trial-rds-exit-expiry-local) · [历史停费取证](aws-environment-tool.md#L42) | 缺本批可行时序与完整实际回读权限。旧停费所涉及的是原 ECS、ALB 与库，无法证明本次新 RDS 创建、三段退出、ALB／公网 IPv4 释放会在相应时段完成。部分或未知的提交冻结，记录最后确认点和可能残留费用。独立确认本批新 RDS 不存在、应用边缘及验证来源已释放后才起算 24 小时。当前无起算事件。 |

**发布前还须补一项到期归属证据。** 原 382 次发布模型在发布前只按标签检查，按摘要的独立读取发生在写入后。本次处置候选还要求同一发布批次在写入前证明准确标签和摘要均不存在。拟在下一批中另列最多四次定向 `DescribeImages`，两固定仓各按准确标签、准确摘要各一次，由独立读取方在首个 `PutImage` 前完成，保留返回分类和回执摘要。旧镜像已存在或归属不明时保留原对象，缺该证据不得把试装标签视为可到期删除。四次读取不在原 382 次上限内，本轮未调用。 [发布入口的实际顺序](../ops/releases/first-open-ecr-raw-publication.mjs#L219) · [到期归属门禁](../ops/aws-sandbox/first-open-shared-trial-expiry.mjs#L146)

新的试装窗口须同次固定 CloudShell、退役和到期候选内的绝对时钟，复核登录覆盖、事实采样和库龄。沿用已确认的范围，保留原窗口及证据。

**范围、结论和唯一下一步。** 本轮完成本地输入与执行门禁对照，未重新运行只读批次，AWS、GitHub、真实连库、IAM、发布、安装、退役、到期销毁、领单均为 0。11 月 27 日 18:00–20:00 CST 候选不启用，保持现有停费，T4.2 进行中。唯一下一步是先绑定两仓受保护发布运行位置与独立即时回读来源，再在原清单里一次联同实际会话、合成库准备权限、需刷新的事实和撤回时序，以新的绝对窗口提交准确执行范围。已确认的源、直接退役和到期处置边界沿用。

<a id="t42-shared-trial-ecr-hosted-carrier"></a>

**2026-11-27 双仓发布和独立回读的来源核对（温尼伯）。** 选定同仓两个独立、固定版本的 GitHub 运行作为通道候选。沿用 `techlong-sandbox-deploy` 人工审批及旧发布端的固定提交启动。已有合成双运行证实对端仍在运行时能双向交接五份制品，本轮重跑的现有交接回归 5 项通过。GitHub 制品用于限时传递消息，永久领取和证据记录另由受控持久位置承载。 [本地来源及对象核对](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-transport-source.verified.json) · [本轮断网回归](../outputs/t42-sandbox-release-rehearsal-20261127/existing-handoff-offline.tap) · [历史合成通道](../.github/workflows/first-open-synthetic-artifacts.yml#L139) · [历史人工门禁](../.github/workflows/platform-image-hosted-publish-job-v2.yml#L14)

- **即时顺序。** 读取端先核验独立身份，再按已审范围准备首个 PutImage 前的四条标签及摘要归属回执。发布端才可启动两仓预检。平台 PutImage 成功后先从独立运行取得准确清单字节摘要与配置校验结果，才可发布租户仓。租户仓同样即时回读。两端校验仓库、实际 run、首个 attempt、固定工作流 SHA、制品 ID 和 ZIP 摘要。五份消息只传双方绑定标识和脱敏的输入／结果。复用已实现的限定来源 REST 下载及同一运行上传，遇超时、不明身份、缺失或重复消息即停止。发布模型 382 次保持。四次定向 ECR 归属读取另列，GitHub 运行、制品和完整请求上限待最终源绑定。 [复用的读取代码](../ops/aws-sandbox/first-open-github-handoff.ts#L42) · [同一运行上传](../ops/aws-sandbox/first-open-entry/runner-supply.ts#L43) · [当前逐仓调用顺序](../ops/releases/first-open-ecr-raw-publication.mjs#L219)
- **需审定的新增持久范围。** 现有版本化 Sandbox 证据桶 `techlong-sandbox-cloud-worker-evidence-402010193138` 为候选，根键为 `first-open/t42-ecr/1cd968541550efb68b15ea1cb047db3df6c906d9b5b3bf0f392c1859750be3a8`，两个固定一次性对象分别为其下 `publisher/claim.json` 和 `reader/claim.json`。两个主体只可条件创建各自本批领取和同侧审计记录，准确写入键及次数随代码封存。领取键跨新审批保持不变，必须使用 `If-None-Match: *` 并验证版本 ID。没有覆盖、删除、复位、列桶或读写其他前缀的许可。现有历史前缀的策略不授予本批权限。实际桶版本、策略和生命周期对精确键的保护须另获准后核对。领取标记是长期审计元数据，不纳入试装应用资源 24 小时处置。 [历史证据桶及保护声明](../ops/aws-sandbox/reviews/cloud-worker-w5d.prepared.json#L542) · [已存在的桶回执](../ops/aws-sandbox/reviews/cloud-worker-w5f-activation.executed.json#L48) · [原文件式领取门禁](../ops/releases/first-open-ecr-protected-ledger.mjs#L96)

**范围、剩余项和唯一下一步。** 现有交接路径与固定领取键的本地核对已完成。新工作流、两端实际持久记录、正式制品坐标和三份有效会话未绑定。AWS、GitHub、外传制品、凭据读取、IAM、发布、安装、数据库连接和真实领取均为 0。请一次审定是否允许为该现有桶的专属前缀准备分主体的条件创建权限及接入。确认后在本地接好两端固定入口，在原试装清单合并身份、制品、精确动作、计数及绝对时段。真实授权、操作和 GitHub environment 人工批准沿用原规则。T4.2 仍为进行中。

<a id="t42-shared-trial-ecr-hosted-carrier-approved"></a>

**用户确认回执（2026-11-27，温尼伯）。** 已确认复用现有 Sandbox 证据桶本批固定根键，为发布方和独立读方分别准备只能创建一次的领取和同侧审计记录。本轮只接入本地候选并断网核验。两个固定领取对象、写入隔离、不得覆盖或清除原记录的限制沿用。实际范围与时段另批，现时云端未执行。 [本批专用对象](#t42-shared-trial-ecr-hosted-carrier)

<a id="t42-shared-trial-ecr-hosted-local"></a>

**2026-11-27 双运行 ECR 与 S3 持久领取本地验收（温尼伯）。** 用户确认的证据桶两端条件创建范围已落实到本地入口。发布端及独立读取端分别核对准确批准摘要、固定仓库、主分支、环境、操作者、首个运行和调用与复用工作流 SHA，核对对端实际运行仍在进行。五份官方制品交接按固定顺序及前一消息摘要验证，限制 ZIP 大小与名称，回包或顺序异常即停止。读取端对两个固定仓各按准确标签和摘要读取一次，只接受 AWS SDK 的准确 `ImageNotFoundException` 分类。先保留四次归属回执，才允许平台写入。平台独立按摘要回读通过后才允许租户写入，租户同样即时独立回读。保留旧本地文件领取和 382 次入口。 [本地发布与读入口](../ops/releases/first-open-ecr-hosted-job.mjs) · [受保护运行绑定](../ops/releases/first-open-ecr-hosted-context.mjs) · [五次交接](../ops/releases/first-open-ecr-hosted-transport.mjs)

- **专用持久范围。** 发布和读取沿用已核准的固定 `claim.json` 且按侧条件创建编号审计对象。领取键不随审批变化。只向准确 Sandbox 桶发 `PutObject`，固定所有者、区域、`If-None-Match: *`、AES256 和摘要。缺有效版本回执、重复领取、写入冲突或结果不明均拒绝继续。归属回执、写入回执和独立回读摘要留在各侧持久审计。IAM 预览限每侧领取及自己三位编号事件键。实际数值由适配器限定在发布 784、读取 22 个，另含各一条领取，总上限 808 次 S3 请求，无覆盖、删除、读或跨侧写。桶级保护先保留为可审策略预览。 [领取与权限预览](../ops/releases/first-open-ecr-hosted-ledger.mjs)
- **离线证据。** 36 项定向测试全通过，0 失败、0 跳过，ESLint、语法和差异检查通过。用两份真实封存 OCI 原件及 AWS SDK 内存传输对接两端，模拟 AWS 17 次请求，包含读方 7 次、四次前置归属读取、两次写入及两次独立回读。单次领取并发、S3 回包丢失和版本异常、对端错运行、伪造或改写制品及未知写入停止均有单独断网用例。既有 15:45 实际只读回执摘要保持。 [断网 TAP](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-publication-offline.tap) · [摘要与范围回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-publication-offline.verified.json)
- **待绑定的实际范围。** 当前仅有可从受保护作业调用的 JS 入口，仓中未启用新工作流。实际 SHA、正式制品坐标、运行配对和有效会话仍缺。独立读取必须在 AWS 供给层证明不能取得两仓写入会话。GitHub 同一 environment 的身份声明及本地角色检查只作来源证据，旧按 subject 的信任还需按本批准确收束。还需核对证据桶版本、策略和生命周期不会造成领取键被清除，锁定平台 Grant／Revoke／回锁、新绝对窗口及有效漏洞库。新候选计数为原 382 加 4 个定向 ECR 读取，S3 808 另计。交接及两次对端预检最多 222 个 GitHub GET 和 5 次固定制品上传调用。OIDC、会话取得、正式制品传输及上传内部请求另按最终实际入口计入。上述为本地模型上限，当前无云端执行授权。

**范围、剩余项和唯一下一步。** 本轮实际 AWS、GitHub、IAM、凭据读取、制品传输、发布、试装、连库和领单均为 0。USD 5 与此前三项已确认边界沿用。T4.2 仍为进行中，原试装不开窗。唯一继续点是在同一清单一次绑定实际受保护入口、独立发布和读取会话、官方制品坐标、持久保护、费用与绝对窗口，提交准确执行范围。环境人工批准仍由用户本人操作。

<a id="t42-shared-trial-ecr-hosted-preflight"></a>

**2026-11-27 受保护 ECR 实际前置审定（温尼伯）。** 18:03 CST 复核旧候选已到起点且未开窗。15:45 只读凭据于同日 15:58:02 CST 到期。原 18:00–20:00 CST 窗口不再使用。现行结论为暂不能批准安装。以下是同一试装清单的发行前置核对，已确认的 S3 审计、私网、退役和 24 小时边界无需重审。 [旧批回执](../outputs/t42-shared-a-approved/execution-result.json) · [本地接入](#t42-shared-trial-ecr-hosted-local)

| 前提 | 已固定的输入或决定 | 尚缺的实际证据 |
|---|---|---|
| 源码和双运行 | 本地仓在 main，已记录的本地与远端跟踪参考各有一条独有提交。原候选发布流程绑定历史 Docker 制品。当前目标发布端保留 `techlong-sandbox-deploy`，用 JavaScript Action 承接 GitHub 制品运行时和固定版本的上传器。按同一审批摘要、准确工作流引用和首个运行发现实际配对，两端校验仍在运行。 | 真实 main 和两份最终 caller／reusable 提交、执行范围及实际 run ID 仍缺。先定向读取远端分支与 environment，再以准确发布变更单独审批。保留已有 main 历史。没有排程、新分支或推送。 [既有封存远端元数据](../outputs/t42-i1-i2-current-ci-scope/github-connector.read.json) · [已验证的 JS Action 入口](../.github/actions/first-open-launch/action.yml) |
| 两份封存 OCI | 已再次直接复算平台和租户两份封存原件，分别为 313,338,460 与 65,226,217 字节，SHA-256 均匹配。已观察的源仓为公开仓。现有 GitHub 双运行仅交换小型核对回执。本批建议在同一私有 Sandbox 桶的另一固定根键 `first-open/t42-ecr-input/1cd968541550efb68b15ea1cb047db3df6c906d9b5b3bf0f392c1859750be3a8` 暂存两具名原件。 | 目前无可读的正式制品版本。限定不公开的两个独立对象，正式上传后才可把版本 ID、长度和 SHA-256 写入发布绑定，且从准确版本重新核对原始字节。原已批准 S3 审计前缀不承载镜像。存入前须锁定实际写入身份、两个准确读版本及绝对清理期限，单独批准上传、精确版本读和到期动作。未开试装也有明确到期。 [归档与准确候选对象](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.pending.json) · [现有官方制品接入门槛](../ops/releases/first-open-ecr-protected-handoff.mjs#L20) |
| 独立 AWS 会话 | 旧租户 ECR 角色的 OIDC Allow 仅核 `aud` 和原 environment 的 `sub`。原平台角色权限边界只含 ECR，当前本地 S3 接线不能直接使用该角色。候选把读方放在独立受保护 environment `techlong-sandbox-ecr-read` 和 `TechlongSandboxT42EcrIndependentReaderRole`，仅准两仓 `DescribeImages`、`BatchGetImage` 与本侧条件审计。候选另用不含 ECR 权限的 `TechlongSandboxT42EcrPublicationCustodyRole` 承接发布端领取、审计和两份私有原件版本读取。继续沿用旧平台的限时 Grant／Revoke 方式。 | 需核对并审批两个专用候选角色及新读方 environment，验证 AWS 实际发行按各自准确 `sub` 和 `job_workflow_ref`，读方的令牌不能取得写入会话。旧租户信任和旧平台权限边界保持。旧平台实际临时 Grant 的模板、回锁证据及有效期仍须锁定。新增托管会话计入最终范围。 [原角色实际状态](../outputs/t42-shared-a-approved/execution-result.json) · [历史已验的固定工作流信任](aws-platform-hosting-w7j-publication-verified.md) |
| 证据桶保护与窗口 | 现有证据桶名、两个固定领取对象和同侧审计键继续沿用。只读覆盖两个精确根键历史版本与删除标记，各 `MaxKeys=1`。两个候选键空间须没有任何当前对象、历史版本或删除标记。版本化状态、所有权、公开访问阻止、策略和生命周期一起核对。 | 实际策略和空态待新只读。前缀命中、结果未知或生命周期可能让永久槽重新可写时停止。两小时试装新时段未设定。USD 5 上限保持，实际退出后最多 24 小时的获准试装留存边界保持。当前漏洞库时效截止温尼伯 11 月 29 日 07:04:37 CST。 [原 S3 审计接入](#t42-shared-trial-ecr-hosted-local) · [漏洞库回执](../outputs/t42-fresh-db-rescan/resumed-20261127/db-intake.verified.json) |

**一次待批的准备和定向读取。** 建议温尼伯 **2026-11-28 11:00–11:15 CST**（**17:00–17:15 UTC**）。这是只读候选时段，尚未安排执行。批准含前述私有制品及分主体会话的本地接入方向，并仅在该窗口允许运行下表只读。读取与接入的完整精确范围 SHA-256 为 `59801089633703ac8e6e3a10568fdb560043ab8a75f20e1f08e335821affe7bc`。 [机器核对范围及请求顺序](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.pending.json)

| 范围 | 上限和停止条件 |
|---|---|
| AWS 区域 STS | **1 次**。用户刷新 `techlong-sandbox-user` 后，先确认所核期覆盖整个窗口及准确账户、ARN、用户 ID。AWS 身份不匹配则 AWS 其余查询为零。 |
| S3 名定证据桶 | **7 次**。桶的版本化、所有权、公共访问阻止、策略、生命周期各一次。两个根键各一次 `ListObjectVersions`，精确前缀、所有者和 `MaxKeys=1`，不翻页、不读对象正文。 |
| IAM 与原平台 Grant／Revoke 栈 | **7 次**。现有确切 OIDC provider 一次、两旧角色与两新候选名各一次。既有平台发布角色栈描述一次，仅在准确归属、终态匹配时读取一次 `Original`。名称占用、策略不明分别停止依赖项。 |
| ECR | **3 次**。两固定仓的描述一次，逐仓资源策略各一次。仅 Sandbox 同账号、同区域。 |
| GitHub | **4 次 GET**。准确仓库、main、现有发布环境和候选读环境各一次。出错记录实际状态，独立范围继续。 |

<a id="t42-shared-trial-ecr-hosted-preflight-approved"></a>

**用户批准回执（2026-11-27，温尼伯）。** 用户批准 SHA-256 `59801089633703ac8e6e3a10568fdb560043ab8a75f20e1f08e335821affe7bc` 对应的私有交接与独立会话本地准备，以及 11 月 28 日 11:00–11:15 CST（17:00–17:15 UTC）最多 AWS 18、GitHub 4 次的整批定向只读。候选未执行，旧登录不能覆盖。没有实际 IAM／环境改动、归档收发、发布、安装或连接数据库。 [批准范围绑定](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.approved.json)

**登录刷新本地回执。** 温尼伯 11 月 27 日 18:13:39 CST 核对，固定登录当前可用至当日 18:27:16 CST（11 月 28 日 00:27:16 UTC）。本次会话无法覆盖 11 月 28 日 11:00–11:15 CST 候选窗口。候选与只读请求仍待确认，需在获准窗口前重新刷新。只读取本机到期元数据，未发 AWS 或 GitHub 请求。

**范围、状态与唯一继续点。** 本轮仅本地复算归档、核对历史供应链和 18 个 AWS 请求模型。AWS、GitHub、制品传输、S3 写入、IAM、环境变更、镜像发布、试装、数据库连接和领单均为 0。T4.2 保持进行中。下一步请一次确认本清单的候选方向、22 次定向只读及窗口，并在窗口前刷新 AWS 登录。授权后同批执行并回填缺项。实际新建 environment、IAM、桶策略改动、镜像上传或发布和试装均须准确执行审批。

<a id="t42-shared-trial-ecr-hosted-preflight-local-ready"></a>

**2026-11-27 已批准只读入口和私有接入的本地验收（温尼伯）。** 18:22 CST 时仍在绝对窗口之前。批准 SHA 与两个文件原始字节匹配，预检及受控执行入口均返回零 AWS、零 GitHub 请求。一次性执行记录未消费、未安排自动启动。 [读取入口](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight-run.mjs) · [批准回执](#t42-shared-trial-ecr-hosted-preflight-approved) · [本地回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-private-preflight-local.verified.json)

- **只读执行门禁。** 入口只认已批的 18 条 AWS 与 4 条 GitHub 准确选择器。窗口硬截、覆盖期检查、一次消费和逐请求落盘均通过本地验证。AWS 由固定本地会话先核 STS 身份，使用直接 SDK 单次请求。仅在原平台角色栈匹配且终态时读取原始模板并存摘要。GitHub 用同一本机固定身份的 WinCred 载体，令牌仅留内存。准确仓确认后才读分支和两个 environment。两端独立停损，任何回包不明只保留状态，不重发。两端投影不留原始敏感响应。 [AWS 范围](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-aws-reads.mjs) · [GitHub 范围](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-github-reads.mjs)
- **私有制品与分权接入。** 新候选只通过确名桶内两个固定归档的确切 S3 VersionId 读取，绑定所有者、区域、AES256 回执、长度和原始归档 SHA-256，失败清理本次私有暂存。发布保管会话与两仓写会话独立，负责本侧领取、审计和两对象版本读取。读方使用独立 `techlong-sandbox-ecr-read` environment 候选和精确复用工作流 SHA，只允许两仓读取及本侧条件审计。已生成两份 IAM 权限的本地可审预览，旧入口保留。真实 S3 VersionId、实际工作流与运行配对、发行信任和账户状态均没有预填。 [私有归档适配](../ops/releases/first-open-ecr-private-artifacts.mjs) · [独立权限预览](../ops/releases/first-open-ecr-hosted-authority.mjs) · [双端接入](../ops/releases/first-open-ecr-hosted-job.mjs)
- **证据和范围。** 59 项断网回归全通过，0 失败、0 跳过，定向 ESLint、语法与差异检查通过。私有读适配以两份真实封存归档通过模拟 SDK 流验证。只读批次以合成回包验证一次读取、作用域、独立失败和时间门禁。本轮 AWS、GitHub、当前会话提取、外传、IAM 及环境实际写入、发布、试装、连库和领单均为 0。 [断网 TAP](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-private-preflight-local.tap)

**再次刷新登录的本地回执。** 温尼伯 11 月 27 日 18:27:12 CST 核对，当前会话于当日 18:41:08 CST 到期（11 月 28 日 00:41:08 UTC），早于获准窗口。入口返回 `BEFORE_APPROVED_WINDOW`。AWS 和 GitHub 请求均为 0，一次性记录仍未消费，获准范围和时段保持。

**同日改期候选（待确认）。** 温尼伯 11 月 27 日 18:28:53 CST 时固定登录有效至 18:41:08。仅将已审的 22 次只读改到 **11 月 27 日 18:30–18:40 CST**（11 月 28 日 00:30–00:40 UTC），最迟 **18:32 CST** 开始。若获准则取消明天的窗口，沿用固定请求和同一一次性执行记录。新时段摘要为 `5fc183e06c5a0d4df855b8bc414fe7524904efcc0257e92f0d10337fc0d82818`，在独立批准文件出现前入口仍采用明天原批准窗。当日候选准备与 9 项断网验证均未发外部请求。 [同日候选](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.same-day.pending.json)

<a id="t42-shared-trial-ecr-same-day-approved"></a>

**同日改期批准回执。** 用户批准替代时段 SHA-256 `5fc183e06c5a0d4df855b8bc414fe7524904efcc0257e92f0d10337fc0d82818`，温尼伯 11 月 27 日 18:30–18:40 CST，最迟 18:32 开始。原 11 月 28 日 11:00–11:15 CST 取消。沿用原 22 次只读和同一一次性记录。实际发布、安装、外传和连库范围保持待批。 [改期批准](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.same-day.approved.json)

**原次日窗口继续点（已取消）。** 原批准的 2026-11-28 11:00–11:15 CST 窗口已经由同日批准替换。保留原批准、登录核对、只读入口和离线回执。已消费的同日批次不能在次日重复执行。

<a id="t42-shared-trial-ecr-same-day-result"></a>

**2026-11-27 同日 ECR 前置定向只读结果（温尼伯）。** 使用 `techlong-sandbox-user` 的刷新会话，实际执行窗口为 **18:31:47.035–18:31:52.982 CST**（11 月 28 日 00:31:47.035–00:31:52.982 UTC）。AWS 身份匹配，18 次请求全部获得响应并形成有效投影。GitHub 四次 GET 均有响应，三次观察及一项候选名 404。全部在准确对象、次数和时段内，未分页、重试或追加。一次性本地记录已消费，原 11 月 28 日窗口取消。 [实际批次回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.actual.json) · [逐项脱敏日志](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.events.ndjson) · [一次性记录](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-runtime-preflight.one-shot.json)

| 原前提 | 实际核对 | 仍须解决 |
|---|---|---|
| 证据桶和两个前缀 | 版本化 Enabled、BucketOwnerEnforced、四项公共访问阻止全部启用。桶策略 4 条，已有 TLS 保护。本批 5 条永久记录保护实际命中 0 条。无生命周期配置。审计根键及私有归档根键均为零版本、零删除标记、无截断。 | 用当前桶策略摘要作为基线，审定准确的五项本批审计保护与另根私有制品授权，保留旧策略。现无自动清理，归档上传前须锁定两个确切对象的到期清理、版本验证和费用。不能从本次空态推定正式 AWS 写读权限已生效。 |
| OIDC、两旧角色、两候选名 | 既有 GitHub provider 与 STS audience 匹配。平台角色原 ID、边界、无 Allow 信任保持。租户角色原 ID、边界与唯一旧 Allow 保持。专用读方和保管两个角色均回 `NoSuchEntityException`。 | 两个专用角色尚未建立，须审作业级信任、短会话、最小权限和反向否决。平台沿用原角色的限时授权及回锁，租户旧信任保持。 |
| 原平台发布角色栈 | 准确旧栈 `UPDATE_COMPLETE`，无 RoleARN。原始模板 2,605 字节，SHA-256 `1b3547cf2357a4409706c4f02d41d1b18024367ab7d765c55b2382e98ec2fa1e`。 | 先把准确模板基线与限时 Grant、回锁及独立终态回读绑定。当前回执未变更该栈，也未取得发布会话。 |
| 两固定 ECR 仓 | 平台与租户仓均为 IMMUTABLE，排除项为 0。两仓资源策略均为 `RepositoryPolicyNotFoundException`。 | 发布前四项固定标签和摘要归属仍按已审模型执行，正式镜像版本、写入及独立回读仍待批准。 |
| GitHub 固定仓与 environment | 公开仓和原发布 environment ID／人工审核者均匹配，分支策略存在。远端 main 为 `63f3a459d6ddd3f7a0d3e059af603740839389d8`，本地尚无该对象。本次候选读 environment 返回 404。 | 依现行审批先核远端提交来源和工作区差异，不凭本地旧跟踪引用推定祖先。两端实际 CI／工作流 SHA、独立读 environment 和运行配对尚缺。 |

**范围、状态和唯一下一步。** 已按批准完成仅限元数据的 22 次请求，实际云写、GitHub 写、凭据输出、镜像或归档收发、发布、安装、连库和真实领单均为 0。T4.2 仍为进行中。唯一继续点是在原清单合并准确工作流来源、两新角色和读方 environment、当前桶策略保护、两个私有归档版本以及回锁／清理条件，按实际影响一次提交配置及交接审批。正式发布和试装仍须独立批准。USD 5 上限、试装终态后的 24 小时边界及已确认的退役规则保持。

<a id="t42-shared-trial-ecr-config-handoff"></a>

**2026-11-27 配置与私有归档交接集中审批（温尼伯）。** 本轮沿用同日 22 次实读回执，无新增外部请求。已复算能够在本地确认的两份 AWS 基线和已封存远端源码。机器清单 SHA-256 为 `4e0aa4ed311d9719135e21d4129aba4221ea3d1277522c4335b0a02d68a8f749`。本页固定变更与撤回上限，正式写入还需在同一清单绑定工作流 SHA、操作窗口和清理截止。 [机器清单](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff.pending.json) · [18:31 实读](#t42-shared-trial-ecr-same-day-result)

| 组成 | 锁定改动、操作和证据 | 回退或停止 |
|---|---|---|
| GitHub 源码与审批环境 | 远端 main `63f3a459d6ddd3f7a0d3e059af603740839389d8` 已从本机封存对象验证，共同祖先 `3ba416ae…`。隔离合并两边**已提交**内容无冲突并只引入本地原有五个文档／准则路径。保留当前工作区全部已有修改。以后只对固定新主线源码评估一次普通快进，预先固定实际 push 触发的 CI。仅新增 `techlong-sandbox-ecr-read` 候选环境，一次 PUT、一次添加 main 分支规则，保留本人审核、禁用管理员绕过。Env 及分支规则分别独立读回。 [隔离源码证据](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-source.verified.json) | 未生成可推送的最终两个工作流提交。真实 main 变化、CI 范围变化或候选环境名称已占用则停。只在证明为本批创建、状态明确且无使用者时，按已批范围删除准确新 environment 并复核，原 `techlong-sandbox-deploy` 保留。 |
| 精确角色与原平台回锁 | 只准备 `TechlongSandboxT42EcrIndependentReaderRole`、`TechlongSandboxT42EcrPublicationCustodyRole` 两个新名字。配置阶段每名最多一次 CreateRole，初始信任无 Allow、权限为空，按名次查存在性及独立读回角色 ID、内联／托管策略均为空。发布阶段才依据真实工作流、短窗口和确切版本审时间约束。平台原始锁定模板重建为 2,605 字节，尾换行和 SHA-256 `1b3547cf2357a4409706c4f02d41d1b18024367ab7d765c55b2382e98ec2fa1e` 匹配实读。原平台 Grant／Revoke 留在发布批。 [现有权限渲染](../ops/releases/first-open-ecr-hosted-authority.mjs) | 任一名字占用、创建不明、实际身份或权限与精确范围不符则停止。删除回退只限本批各自确证的 RoleId，须仍锁定、无使用者，并独立核对不存在。历史两个 ECR 角色不在此配置变更内。 |
| 证据桶策略 | 在原管理栈只改 `EvidencePolicy.PolicyDocument`，候选不替换资源。精确重建当前四条策略，摘要 `708fc23df3ecf6da583ad5bece6e7953c116129827b1d0669f7ee12f3a9ebee0` 匹配实读，包含历史首开制品防删除保护。候选保留四条，追加本批五条审计保护和七条私有归档约束。候选模板规范摘要 `5a1a306c9a7435ab17970fd45fd5f21112b4ecd217873e5185626065822925fb`。每次获批应用或撤回最多 17 次 CFN 请求，另在前后各一次准确 GetBucketPolicy，核对原栈逐资源差异和两个精确根键。 [准确属性与请求上限](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff.pending.json) | live Original 或桶策略基线不同即停止。未尝试领取及独立证实两个根键无版本时才可恢复原四条。无论领取已成或未知，五条审计保护与历史四条继续保留。仅在归档已清、使用者退出后才撤七条临时归档约束。 |
| 私有归档交接和清理 | 仅 `platform.oci.tar.gz` 及 `candidate.oci.tar.gz`，共 378,564,677 字节。两个准确对象每个最多一次条件 PutObject，审核 `If-None-Match: *`、AES256、桶所有者、长度与 SHA-256。只读回两次精确版本 HeadObject，固化本次实际 VersionId 和校验。保管端真正读取两份定版原件属于已签准确版本的发布批。 | 上传前写明即使试装未开启也适用的绝对清理截止，总留存最多 24 小时。清理最多两次精确 Key＋VersionId 删除，再按准确前缀一次 `ListObjectVersions`，`MaxKeys=1`，核对零版本和零删除标记。回包不明或不能证明归属时保留现场。永久领取、审计和历史资料不在归档清理内。 |

**范围、结论与唯一下一步。** 本轮只在本地校对源码与策略、渲染并验证候选和两种撤回摘要。AWS、GitHub 请求、关联凭据读取、云端写入、归档上传、发布、安装、连库和领单均为 0。T4.2 仍为进行中。下一步只补齐真实的两端工作流源码及自动 CI 差异、绝对配置窗口与归档清理截止，回到这同一清单提交准确执行范围。现有 USD 5 上限及已确认的边界继续适用，11 月 28 日旧窗口保持取消，正式发布和试装另批。漏洞库到温尼伯 11 月 29 日 07:04:37 CST 截止，越过有效期需按原规则重新取证。

**用户确认配置与交接范围。** 审批清单摘要 `4e0aa4ed311d9719135e21d4129aba4221ea3d1277522c4335b0a02d68a8f749` 已确认。继续按批准边界完成两端源码、CI 和绝对时间绑定，本轮限本地准备。原清单的准确执行、云端变更和人工作业审批条件继续适用。

<a id="t42-shared-trial-ecr-formal-source"></a>

**2026-11-27 正式双工作流封存与时段绑定（温尼伯）。** 源码候选基于实读远端 main `63f3a459d6ddd3f7a0d3e059af603740839389d8`，隔离保存两个普通连续提交。可复用任务及 Node24 本地 Action 在 A `84ebfd4541c533331ef8fc44d76d6ba451c89c43`，两个只允许手动派发的 caller 在 B `3a0c178a20800d22bb06e1ba751c66e744eff323` 并固定引用 A。通过只导入独立 Git 对象的方式复验完整包，本地 main 和已有未提交变更保留。候选包含 27 个新路径。 [封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-workflow-source/source-seal.verified.json) · [准确执行范围](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-execution.pending.json)

- **实际源码和受影响验证。** 两端先核对本人环境、审批摘要及不可变工作流，再按同审批配对。发布侧取得两仓写与保管三份限定会话，读侧只取得专用读取会话。只有真实私有归档版本及新的准确发布批准都绑定时才允许启动。隔离解包 B 并用两份封存 OCI 运行 57 项断网测试，0 失败、0 跳过，语法和 ESLint 通过。当前仍无远端工作流运行或实际角色会话。 [精确源码断网回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-exact-sealed-source-offline.tap)
- **自动 CI。** 逐一核对 B 的 54 份工作流与 27 个准确变更路径，普通快进只匹配 `instance-release-checks.yml`。3 个 GitHub 托管作业，配置超时合计 30 分钟，包含 runner 临时 PostgreSQL 16 与 18。该工作流只有 contents:read，无 OIDC、环境、现有部署凭据、制品上传及级联运行定义。新发布与读取工作流只可手动派发。真实执行前直接核对现有 CI 的 active 状态。 [自动匹配](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-workflow-source/source-seal.verified.json)

| 执行或退出点 | 温尼伯时间及准确范围 |
|---|---|
| **待批源码批** | **11 月 27 日 19:15–19:40 CST（11 月 28 日 01:15–01:40 UTC）**，最迟 19:20 开始。核准确 main 和 CI 后最多对 `refs/heads/main` 作一次不强制的普通快进，带两个固定提交。独立核对新 ref 及该提交首次 CI。GitHub 定向 GET 总上限 13。原 ref、CI 或时限不符即停止，回包不明只核对一次原 ref。没有手动派发、重跑或 AWS 请求。 |
| 配置候选 | 11 月 27 日 **19:55–20:08 CST（11 月 28 日 01:55–02:08 UTC）**。本阶段仅在上述源和 CI 确认、AWS 准确身份及窗口复核通过、同清单执行范围获批后才可执行。范围仍为固定桶策略、锁定的两个准确角色及独立读取环境。 |
| 私有交接候选 | 11 月 27 日 **20:11–20:24 CST（11 月 28 日 02:11–02:24 UTC）**。仅在配置回读已通过且取得覆盖该段的固定会话后按两文件准确范围传输。正式发布另批。 |
| 归档清理候选 | 11 月 28 日 **19:50–20:05 CST（11 月 29 日 01:50–02:05 UTC）**。只处置确证的两个新版本，未开试装也按绝对 **20:05 CST** 截止，最早暂存到截止最多 23 小时 54 分。若有消费者或未知回包，按准确证据停并登记保留费用。本候选未安排自动执行。 |

**范围、状态与唯一下一步。** 此处提交范围 SHA-256 `c71b29391382a3a493cfc4b4c6c088dcfbf4da2acb3cfc57520cdb161484e537`。本轮本地隔离提交和验证，实际 Git push、外部读取、派发、权限或环境写入、AWS 请求、S3 上传、发布、试装、连库和领单均为 0。T4.2 仍为进行中。请仅批准本表的准确源码批，完成后在本清单回填该提交的远端和 CI 回执。后半段配置与归档只是候选时段，实际执行依准确范围另批。USD 5 及已确认的退役与留存边界保持。

**源码批批准与停止回执。** 用户批准准确源码范围 `c71b29391382a3a493cfc4b4c6c088dcfbf4da2acb3cfc57520cdb161484e537`。实际核对时间为温尼伯 11 月 27 日 **19:20:06.569 CST**（11 月 28 日 01:20:06.569 UTC），超过该范围 **19:20:00 CST** 最迟开始点。未启动，GitHub 和 AWS 请求、推送、派发均为 0；一次性记录未消费。保留这次批准，不能重用这个绝对时段。 [停止回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-execution.approved-expired.json)

<a id="t42-shared-trial-ecr-source-rescheduled"></a>

**替代源码窗（待批准）。** 温尼伯 **11 月 27 日 19:30–20:15 CST**（11 月 28 日 01:30–02:15 UTC），最迟 **19:55 CST** 启动。时段摘要 `0e7d3ac6294dc51fa3cec79c9e03eec8b9ae8f2796501d0eaad4fa158553f4a9`。保持两提交、准确旧 ref、新目标、新工作流来源及既有 CI 不动。仅限一次普通快进、原定最多 13 个准确 GET。前一源码批准留档，未发请求、未消费一次性记录。配置、私有交接、清理和试装时段均不随同启动。 [替代时段](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-window.pending.json) · [原准确范围](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-execution.pending.json)

**替代窗入口本地就绪。** 源码与 CI 范围沿用，新的运行入口增加实际 Git pre-push 本地校验，一次普通快进必须匹配准确旧值、新值与目标 ref。只读工作流会核对其首次运行和三个作业。9 项断网测试通过，包含实际 Git 调用本地 hook 的合成验证、过期拒绝及 13 次 GET 上限。试跑替代窗入口返回 `BEFORE_WINDOW`，没有读取凭据，未消费一次性记录、未推送、未发外部请求。 [本地准备回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-window-local.verified.json) · [断网 TAP](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-source-window-offline.tap)

**替代源码窗批准回执。** 用户批准摘要 `0e7d3ac6294dc51fa3cec79c9e03eec8b9ae8f2796501d0eaad4fa158553f4a9`，温尼伯 11 月 27 日 19:30–20:15 CST，最迟 19:55 启动。沿用两提交、同一 CI、一次普通快进、最多 13 次 GitHub GET。AWS、归档上传、发布和试装授权边界保持。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-window.approved.json)

**替代窗内的推送检查点。** 温尼伯 11 月 27 日 19:30:42.773 CST 取得当次普通快进回执，19:30:43.138 CST 独立确认 `refs/heads/main` 为 `3a0c178a20800d22bb06e1ba751c66e744eff323`。准确旧 ref 和 active CI 已核验，一次性记录已消费。19:31:14 CST 已确认首次 CI 运行 `46093466370`、attempt 1。首次 CI 继续在同一源码批窗口及次数内监控。 [逐项记录](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-push.events.ndjson)

<a id="t42-shared-trial-ecr-live-formal-source"></a>

**2026-11-27 准确源码快进及首次 CI 结果（温尼伯）。** 获准替代窗内，温尼伯 **19:30:39.572–19:33:16.016 CST**（11 月 28 日 01:30:39.572–01:33:16.016 UTC）完成。原 ref `63f3a459d6ddd3f7a0d3e059af603740839389d8` 和已启用的准确 CI 已读回。成功一次正常快进带两个固定提交，独立确认远端 `main` 为 `3a0c178a20800d22bb06e1ba751c66e744eff323`。本地 `main` 仍为 `696d1758d790237c0c40974dde990499824691b9`，已有工作区改动保留。 [执行回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-push.actual.json) · [一次性记录](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-push.one-shot.json) · [逐项日志](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-formal-source-push.events.ndjson)

- **首次 CI。** `instance-release-checks.yml` 工作流 ID `417638458`，首次 run `46093466370`、attempt 1，`offline`、`postgres`、`first-purchase-pg18` 均成功。动作用既有 GitHub 托管测试，PG16、PG18 为临时服务。两个 ECR 发布及读取 workflow 本批派发为 0。 [首次 CI](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46093466370)
- **范围核对。** 实际 GitHub 定向 GET **8／13** 次，八次有响应。普通推送一次、人工派发与重跑 0。AWS、IAM、配置、证据桶／私有归档写入、发布、安装、真实数据库连接和领单均为 0。旧窗口和本次已消费源码批均不再使用。机器回执 SHA-256 为 `8bb4e4eb0b72dd6dfcbc5c4124aff6b53491951ee29f3b821530a0522d02bd60`。

**剩余项与唯一继续点。** T4.2 保持进行中。使用实际 caller B、复用 A 和首次 CI 回执，按原集中清单绑定隔离读环境、锁定角色、桶修改和两份私有制品。只在准确执行、回读、撤回、保留费用及清理时限齐备时提交配置和交接批次审批。此前的配置与交接候选时段没有执行，不能沿用为自动操作。正式发布、试装和真实首开仍各按范围审批。USD 5 上限保持。

<a id="t42-shared-trial-ecr-config-execution"></a>

**2026-11-27 配置与私有归档交接执行清单（温尼伯，待审批）。** 本清单承接已确认的配置范围 `4e0aa4ed311d9719135e21d4129aba4221ea3d1277522c4335b0a02d68a8f749`。绑定已实际推送并独立回读的 caller B `3a0c178a20800d22bb06e1ba751c66e744eff323`、复用 A `84ebfd4541c533331ef8fc44d76d6ba451c89c43`、两侧工作流的路径和文件 SHA-256，以及 CI `46093466370` 首次尝试的三个成功作业。原 AWS、GitHub 定向读取截至温尼伯 11 月 27 日 18:31:52.982 CST，其五小时有效期覆盖配置与交接候选。历史试装及源码窗口继续留档。新执行清单 SHA-256 `adef4d8260a81d4d7f90bd9d486d15ab03366eb8cbdb82b17d184dc912c8cc67`。 [执行清单](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-execution.pending.json) · [真实推送与首次 CI](#t42-shared-trial-ecr-live-formal-source) · [原配置确认](#t42-shared-trial-ecr-config-handoff)

| 阶段 | 温尼伯时间与准确操作 | 必须看到的证据及停止点 |
|---|---|---|
| 配置 | **11 月 27 日 20:15–20:28 CST**，最迟 **20:17** 启动。即 11 月 28 日 02:15–02:28 UTC。AWS 上限 **30** 次（STS 1、IAM 10、CloudFormation 17、S3 策略读取 2），GitHub 上限 **8** 次（6 GET、1 PUT、1 POST）。固定 Source `techlong-sandbox-user` 与 GitHub 用户 `veinyyxy`；只新建 `TechlongSandboxT42EcrIndependentReaderRole`、`TechlongSandboxT42EcrPublicationCustodyRole` 两个无有效权限的锁定角色，新增 `techlong-sandbox-ecr-read` 环境及 `main` 分支规则，用户本人审批且禁止管理员绕过。证据桶只通过 `techlong-sandbox-cloud-worker-foundation-v5` 修改 `EvidencePolicy.PolicyDocument`。 | 核对 AWS 账号、ARN、UserId、GitHub 用户和准确远端 `main`。检查角色及环境名称空位，记录新 ID，独立核对锁定信任、空权限、环境规则。桶策略须核对原栈 Original 和当前四条，变更集只允许原属性修改且无需替换，执行后独立核对栈及 S3 实际策略。遇到漂移、权限不足、回包不明或时限不足即停止，保留已确认的资源和最后动作。 |
| 私有交接 | **11 月 27 日 20:32–20:45 CST**，最迟 **20:34** 启动。即 11 月 28 日 02:32–02:45 UTC。AWS 上限 **8** 次（STS、策略、版本控制及准确前缀盘点各 1，Put 与 Head 各 2）。只在同批配置读回通过及已安排清理人员时进入。既有版本化证据桶只接收 `first-open/t42-ecr-input/1cd968541550efb68b15ea1cb047db3df6c906d9b5b3bf0f392c1859750be3a8/` 下的 `platform.oci.tar.gz` 和 `candidate.oci.tar.gz`，共 378,564,677 字节。 | 校验桶策略、版本控制 `Enabled`、准确前缀零版本和零删除标记。每份只作一次指定所有者、`If-None-Match: *`、AES256、准确长度和 SHA-256 的单次上传。记录明确回包中的 VersionId，逐个独立做版本级 HEAD 回读。写入不明、版本或校验不符即停，保留已知残留，后续按准确证据处理。 |
| 归档清理 | **11 月 28 日 19:57–20:10 CST**，最迟 **20:00** 启动。即 11 月 29 日 01:57–02:10 UTC。AWS 上限 **4** 次（STS 1、最多 2 个精确版本删除、独立前缀回读 1）。绝对截止 **11 月 28 日 20:10 CST**，自最早可能暂存起最多 **23 小时 38 分**，即使试装未开始也要清理。 | 先证明全部读取者已退出且没有写入或未知会话，并取得同批完整暂存回执。只删除该回执的 Key＋VersionId，不创建删除标记。独立回读准确归档前缀，确认零版本和零删除标记。存在未退出会话、归属不明或未回读时，记录具体残留、费用和处置缺证。永久审计、领取及历史制品不在清理内。 |

**费用与撤回。** 延用既定合计 **USD 5** 上限。此批只可能增加两份归档短期存储和相关请求，不启动计时计算资源。配置成功后，两只锁定角色、独立审批环境和桶规则可保留供另批发布使用。配置撤回须另批，且只触及确认由本批创建、仍锁定且无人使用的新角色或环境。桶在确定未发生领取尝试、两个根均为空且无写入进行时才可恢复原四条；领取尝试发生或状态未知，须保留原四条及五条永久保护，仅可在归档清空且读取者退出后撤七条临时归档约束。GitHub 环境实际作业批准由用户本人操作。每段需同一 Source 登录覆盖各自关闭点，未安排自动任务。错过时段依实际状态处理，不续用旧窗。 [精确配置撤回条件](#t42-shared-trial-ecr-config-handoff)

**完成项、证据与实际范围。** 本地一次性入口已接入时间和审批检查、操作上限、持久记录和拒绝重放，30 项定向离线测试通过，包含两份真实封存归档的模拟 S3 传输和失败保留演练。定向 ESLint 与语法检查通过。未签发批准回执的实际入口预检返回 `T42_HOSTED_CONFIG_APPROVAL_MISSING`，未消费一次性记录。实际 AWS、GitHub、凭据读取、云端写入、归档上传或删除、ECR 发布、安装、连接数据库和领单均为 0。 [本地入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-t42-hosted-config-batch.mjs) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-handoff-offline.tap)

**用户批准回执。** 温尼伯 **11 月 27 日 19:56:19.123 CST** 登记用户回复「确认清单」。批准摘要 `adef4d8260a81d4d7f90bd9d486d15ab03366eb8cbdb82b17d184dc912c8cc67` 及表中三个温尼伯窗口，合计仍为 AWS 42 次、GitHub 8 次和 USD 5。各段启动仍需实际时间、同一登录覆盖和上游证据。登记时未发任何外部请求，未建立自动任务。批准回执 SHA-256 `4ba9e33ef0f1d9b6c921e9e3de921dcc0117c832cc2522fd106be16a31a95bc6`。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-execution.approved.json)

**批准批次实际结果（温尼伯）。** 11 月 27 日 **20:15:06.846 CST** 读取一次固定 `techlong-sandbox-user` 会话有效期。实际到期 **20:23:41 CST**，早于配置要求的 **20:28 CST**。截至 **20:16:54.818 CST** 同一本地缓存的修改时间仍为 **20:08:41.656 CST**。**20:17:10.166 CST** 复核已过最迟启动点，入口退出 2，返回 `T42_HOSTED_CONFIG_WINDOW`，未消费一次性记录。预期的 Sandbox `402010193138`／`ca-central-1` 无 STS、IAM、CFN、S3 或 GitHub 请求。私有交接缺上游配置回执，未启动。归档上传、删除、ECR 发布、安装、连库和领单均为 0，本批未产生定期清理对象。该批准仅用于原表时段，保留用户确认和本地结果。机器回执 SHA-256 `05ff6d56e7bbe23f13ea8e6ec1d32faf4cabb2fa2609f22b231ac8f55ad2cfe3`。 [实际预检与停止回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-execution.window-missed.json)

**剩余项与唯一继续点。** T4.2 仍为**进行中**。配置执行清单已获批。温尼伯 11 月 27 日 20:17 CST 最迟启动点已过，固定登录仅覆盖到 20:23:41 CST，未满足 20:28 CST 的要求。配置零请求结束，未上传归档，本批无归档版本待清理。同范围替代清单的配置已在温尼伯 11 月 27 日 20:25 CST 完成独立回读。20:38 CST 前未取得覆盖交接窗口的固定登录，交接零请求结束，本批无归档版本待清理。只含私有归档交接和清理的执行清单已绑定实际配置回执。私有归档交接已于温尼伯 11 月 27 日 20:58 CST 完成，两份固定版本独立回读均通过。用户已将对应清理改至温尼伯 11 月 28 日 08:00–09:00 CST，原晚间时段停用。用户随后确认以 Windows 实际显示时间为准。本机 UTC−05:00 的 08:00–09:00 对应温尼伯 07:00–08:00 CST。两份旧归档已于温尼伯 11 月 28 日 07:33 CST（本机 08:33）精确删除并独立回读。两仓直发源码与封存输入已完成本地逐文件核对。平台 81 项源码补件和旧 CI 上传门禁、租户 Distroless 固定值均已封存为本地候选。两仓最终源码候选已封存并离线核验。平台首次 `main` 推送预计只触发 2 个 CI 作业，启动 0 个临时 PostgreSQL 服务。租户保留 3 个作业。按公开仓规则，此次推送的 GitHub 制品只含扫描报告与必要回执。双仓正式源码推送范围已提交，待明确批准。该准备轮当时等待源码推送批准，远端读取、推送和 GitHub 实跑均为零。 [后续实际执行回执](#t42-direct-ecr-dual-source-push-result) · [最终本地候选及核验](#t42-direct-ecr-final-two-job-ci) 固定 Source 的配置写权限、基础栈和独立桶策略已现场核验。旧归档写入、两份 VersionId 和精确清理的独立回读均已完成，原回执保留。 [归档回执](#t42-shared-trial-ecr-archive-only)ECR 发布与独立回读、RDS 密钥和验证来源及两小时试装仍按原清单的准确范围另批。

**同范围替代时段（待确认）。** 用户在原最迟启动点之后回复「已刷新」。温尼伯 **11 月 27 日 20:18:41.504 CST** 核对固定 `techlong-sandbox-user` 本地登录，实际有效至 **20:32:23 CST**。替代执行清单 SHA-256 `f4d1a36ec17efde3e6820393877b86434dcdf7b7a25bf7a7d438b8d96fa4db74`。配置候选 **11 月 27 日 20:24–20:32 CST**（11 月 28 日 02:24–02:32 UTC），最迟 **20:26** 启动。条件性交接候选 **11 月 27 日 20:36–20:48 CST**（11 月 28 日 02:36–02:48 UTC），最迟 **20:38** 启动并须有新会话覆盖该段。清理候选仍为 **11 月 28 日 19:57–20:10 CST**，最迟 **20:00** 启动，截止时间维持。角色、仓库、桶、精确对象及动作保持原表，AWS 上限 42、GitHub 上限 8、总预算 USD 5。原窗批准留档，不授权替代窗。此次刷新后只读本地到期时间，外部请求及写入为 0。31 项定向离线测试及 ESLint 通过。替代入口核对旧批准无法使用，缺新批准时拒绝且未消费一次性记录。 [替代清单](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-replacement.pending.json) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-replacement-offline.tap)

**替代时段获批。** 温尼伯 **11 月 27 日 20:21:28.374 CST** 登记用户回复「确认清单」，对应替代清单 SHA-256 `f4d1a36ec17efde3e6820393877b86434dcdf7b7a25bf7a7d438b8d96fa4db74` 及上列三段时限。批准回执 SHA-256 `32e84d19b460270c2404860ce31c9156901550376e5fff2b242995a61ed5d669`。没有发出外部请求或设立自动任务。 [替代时段批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-replacement.approved.json)

**替代配置实际完成（温尼伯）。** 11 月 27 日 **20:24:15.629–20:25:10.568 CST**，用固定 Sandbox `402010193138`／`ca-central-1` 与 GitHub `veinyyxy` 完成，并独立核对远端 `main`。新建的读取角色 `AROAV3GNMXTZMPL533LJ6` 与保管角色 `AROAV3GNMXTZGI4K2ZJQN` 均已独立确认信任为锁定拒绝、内联和附加策略为空。新 GitHub `techlong-sandbox-ecr-read` 环境 ID `28818025737` 和 `main` 规则 `68577524` 独立回读通过。基础栈变更集 `96ca2b43-95ab-4708-ab21-3876353d6356` 只更新 `EvidencePolicy.PolicyDocument`，执行一次，栈 Original 规范摘要 `5a1a306c9a7435ab17970fd45fd5f21112b4ecd217873e5185626065822925fb`、独立 S3 策略 `0166510421b7a9f8f3aea3edbb6aba34febb71f2a4ba8130bba869c796620e65` 匹配。实际 AWS **26／30**（STS 1、IAM 10、CFN 13、S3 读取 2），GitHub **8／8**（GET 6、PUT 1、POST 1）。实际 AWS 写请求 4、GitHub 写请求 2，均在已批配置范围。归档上传与删除、角色激活、作业派发、ECR 发布、安装、连库和领单均为 0。配置回执 SHA-256 `79e4ddf01353ad1cc1a35f09cdef5ef56924885ec9efcc6a74e2a1141e495667`。 [配置回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-configure.f4d1a36ec17efde3e6820393877b86434dcdf7b7a25bf7a7d438b8d96fa4db74.actual.json) · [逐项日志](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-configure.f4d1a36ec17efde3e6820393877b86434dcdf7b7a25bf7a7d438b8d96fa4db74.events.ndjson)

**替代交接窗口结果（温尼伯）。** 11 月 27 日 **20:36:01.172 CST** 本地核对同一 `techlong-sandbox-user`，实际到期 **20:32:23 CST**，交接要求覆盖至 **20:48 CST**。截至 **20:37:53.462 CST** 缓存修改时间仍为 **20:17:23.982 CST**。**20:38:09.405 CST** 复核已过最迟启动，入口返回 `T42_HOSTED_CONFIG_WINDOW`，未消费交接一次性记录。交接 AWS、GitHub、S3 上传及 HEAD 均为 0，本批未产生归档版本，11 月 28 日原清理时段无需执行。已独立回读的两只锁定角色、新读取环境和修改后的证据桶策略保留。累计仅配置的 AWS **26** 次、GitHub **8** 次。ECR 发布、试装、连库与领单均为 0。回执 SHA-256 `13ae4a72063ccf75f5d8e90ab07f6b5a7389de6a3607628c50bb738dbd804093`。 [交接停止回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-replacement.stage-window-missed.json)

<a id="t42-shared-trial-ecr-archive-only"></a>

**2026-11-27 仅归档交接与清理执行清单（温尼伯，待确认）。** 复用 20:25 CST 独立通过的配置回执 SHA-256 `79e4ddf01353ad1cc1a35f09cdef5ef56924885ec9efcc6a74e2a1141e495667`。上一批交接和清理未启动，配置的角色、环境和证据桶策略均保留。仅对固定 Sandbox `402010193138`／`ca-central-1`、原两份归档申请本批新时段。准确清单 SHA-256 `232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344`。 [机器清单](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-archive-only.pending.json) · [已验证配置](#t42-shared-trial-ecr-config-execution)

| 阶段 | 温尼伯时段与请求上限 | 通过及停止条件 |
|---|---|---|
| 私有交接 | **11 月 27 日 20:52–21:12 CST** 可启动一次（11 月 28 日 02:52–03:12 UTC）。单次从实际开窗起 **12 分钟**，绝对最晚 **21:24 CST** 结束（03:24 UTC）。AWS 最多 **8** 次，含 STS、桶策略、版本控制及精确前缀列表各 1，条件 PUT 和指定版本 HEAD 各 2。 | 同一 `techlong-sandbox-user` 登录覆盖整个实际窗口后才占用一次性记录。桶策略须匹配配置回执，版本控制须为 `Enabled`，归档前缀须零版本及零删除标记。仅上传原 `platform.oci.tar.gz` 和 `candidate.oci.tar.gz`，共 378,564,677 字节，逐份核对 SHA-256、长度、AES256、`If-None-Match: *`、明确的 VersionId 和独立版本级 HEAD。回包不明或部分成功立即停止并记录残留。 |
| 对应归档清理 | **11 月 28 日 19:57–20:10 CST**（11 月 29 日 01:57–02:10 UTC），最迟 **20:03 CST** 启动。AWS 最多 **4** 次，含 STS 1、精确版本删除最多 2 和指定前缀列表 1。清理绝对截止 **20:10 CST**，自最早可能上传起最多 **23 小时 18 分**。 | 取得同批两份完整版本回执及实际无使用者、无写入和无未知活动的证据，再用覆盖截止的同一登录。未启用发布时，使用完整本地操作记录和清理窗内负责人明确确认无外部使用、授权或未明活动。只删除确定由本批写入并独立核验过的两个 `Key + VersionId`。最终独立确认精确前缀为空且没有删除标记。交接零写入时无需清理。若发生授权、派发或未知活动，现有证明入口拒绝，记录残留后按实际证据处理。 |

**预算与边界。** 原总上限 **USD 5**。本批 AWS 两段合计最多 **12** 次，GitHub 为 0。只可能增加归档短期存储及对应请求。当日已记录的其他事实仍按原 **23:31:52.982 CST** 到期。配置、IAM、发布、安装、连库、真实领单及自动调度均超出本批。原批准和已消费的配置一次性记录留档。

**本地实际范围。** 已接入配置原回执跨批校验、一次 12 分钟时限和实际清理证据校验。38 项定向离线测试通过，包含旧批准拒绝、固定作用域、未覆盖会话及缺少清理证据拒绝。缺新批准时入口返回 `T42_HOSTED_CONFIG_APPROVAL_MISSING`，未消费交接记录。本轮凭据读取、AWS、GitHub、归档上传或删除、发布和试装均为 0。 [离线证据](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-archive-only-offline.tap)

**本批批准与实际开窗。** 温尼伯 11 月 27 日 **20:55:00.807 CST** 登记用户回复「确认清单，却刷新了」，确认准确清单 `232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344`。本地确认同一登录有效至 **21:09:08 CST**。在 **20:55:17.607–21:07:17.607 CST**（11 月 28 日 02:55:17.607–03:07:17.607 UTC）的 12 分钟窗口只启动一次。批准回执 SHA-256 `e213db73e84c342f3885a4b66a831e2ddf44a0b5e88cf6f75f89d284478fd2ec`。清理时段按本清单保留。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-configuration-handoff-archive-only.approved.json) · [一次性记录](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-stage.232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344.one-shot.json)

**归档交接实际完成（温尼伯）。** 11 月 27 日 **20:55:17.609–20:58:38.622 CST**（11 月 28 日 02:55:17.609–02:58:38.622 UTC），固定 Sandbox `402010193138`／`ca-central-1`。独立读回当前证据桶策略与已验证配置摘要匹配，版本控制为 `Enabled`，原精确归档前缀为空。`platform.oci.tar.gz` 与 `candidate.oci.tar.gz` 各一次条件上传，共 **378,564,677 字节**。平台 **20:58:03.492 CST**、租户 **20:58:38.128 CST** 分别收到实际 VersionId，随后两次指定版本 HEAD 均独立核实长度、SHA-256 及 AES256。版本与完整键在回执内。实际回执 SHA-256 `6b705c101d23ae0380dbcf18461088b6eaa52d4f04d1876a309703a327eadb0e`，封存结果 `7203dee4c186ab4190dd54f86dc062bb235f2a15f05a7e3a79a87d2bf7ef2593`。 [交接回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-stage.232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344.actual.json) · [逐项日志](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-stage.232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344.events.ndjson)

**范围及已批清理。** 交接 AWS **8／8**（STS 1、桶策略 1、版本控制 1、精确前缀列表 1、条件 PUT 2、指定版本 HEAD 2），八次均有 HTTP 200。GitHub、配置或 IAM 变更、归档删除、ECR 发布、试装、连库和领单均为 0。两份归档仍在私有桶中。清理已在同批批准，温尼伯 **11 月 28 日 19:57–20:10 CST**，最迟 **20:03 CST** 启动。清理窗内需固定登录有效至 20:10，以及实际无使用者、外部授权、未知活动和在途写入的证明。满足后只删本次两个确认版本，核验该前缀无任何版本和删除标记。若期间另有发布或未知会话，须以实际退出证据核查，不凭旧证明删除。未设置自动执行。T4.2 保持进行中。

**清理开窗前核对（温尼伯）。** 用户回复「已刷新」。11 月 27 日 **21:07:37.915 CST** 核对已批准的清理入口，返回 `T42_HOSTED_CONFIG_WINDOW`，因清理在 11 月 28 日 **19:57 CST** 才开窗。交接回执 SHA-256 仍为 `6b705c101d23ae0380dbcf18461088b6eaa52d4f04d1876a309703a327eadb0e`，清理一次性记录未消费。此次凭据读取、AWS 请求及归档删除均为 0。原清理时段、同一登录覆盖和窗内无使用者证据要求保持。 温尼伯 11 月 27 日 **21:11:47.478 CST** 收到再次刷新后核对本机时间。此时 UTC 已是 11 月 28 日 03:11:47.478，温尼伯仍为 11 月 27 日，清理尚未开窗。未读取凭据、调用 AWS 或占用一次性记录。

**归档清理提前至周六上午（温尼伯）。** 温尼伯 11 月 27 日 **21:24:17.717 CST** 按用户要求登记改期。清理更改为 **11 月 28 日 08:00–09:00 CST**（当日 14:00–15:00 UTC），最迟 **08:52 CST** 启动，单次实际开窗限 **8 分钟**。原 19:57–20:10 CST 时段停用并留档。只复用两份已回读的 `Key + VersionId` 和原清理一次性记录，暂存回执、原内嵌截止和历史批准未改写。AWS 上限 4 次（STS 1、精确版本删除 2、精确前缀版本列表 1），GitHub 为 0，USD 5 总上限沿用。清理窗内先取得实际无使用者、外部授权、未知活动和在途写入的证明，且同一登录覆盖实际 8 分钟。通过后按两份既有 VersionId 删除并回读精确前缀为空。未设置自动任务，本轮未读取凭据、发出外部请求或删除归档。改期清单 SHA-256 `0010d1c1630734dcf704890146404a1b88d38eb324cc392b83ea6da2a965305e`，改期回执 `a42295999f705ca4c4588268d0b70afcc1757582eb6d901f40209a2286853cb9`。 45 项离线测试通过，含原晚间窗拒绝、上午单次 8 分钟、原版本和一次性记录复用。实际入口在开窗前返回 `T42_HOSTED_CONFIG_RETIRE_MORNING_WINDOW`，一次性记录未消费。 [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire-morning-offline.tap) [上午清理范围](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire-morning.pending.json) · [改期回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire-morning.approved.json)

**直发 ECR 接续核对（温尼伯）。** 11 月 27 日 **22:47:09.955 CST** 按直发变更定稿复核。上午清理批准、固定范围和交接回执的 SHA-256 均匹配，入口在未开窗时返回 `T42_HOSTED_CONFIG_RETIRE_MORNING_WINDOW`，未消费清理一次性记录。清理范围与无使用者证明要求保持原清单。11 项清理及证据门禁离线测试通过。实际凭据读取、AWS、GitHub、归档删除、镜像构建、推送及发布均为 0，未专门复验 PostgreSQL 16、18。温尼伯 11 月 28 日 **08:00–08:52 CST** 取得覆盖实际 8 分钟的固定登录和当时无使用者、外部授权、未知活动及在途写入证明后启动清理，最晚 09:00 完成。仅在取得两个版本的清理回读后，按定稿准备两仓固定源码、GitHub 构建扫描及本人审批后直发 ECR。 [清理离线门禁](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-direct-ecr-cleanup-preflight.tap) · [直发定稿](saas-first-open-direct-ecr-change.md)

**11 月 28 日开窗前核对（温尼伯）。** 用户于约 **07:25 CST** 回复已刷新并确认归档状态。**07:25:42.243 CST** 实际入口返回 `T42_HOSTED_CONFIG_RETIRE_MORNING_WINDOW`，一次性记录未消费。本次确认发生在开窗前，原窗口 **08:00–08:52 CST** 仍需现场覆盖会话及当时无使用者证据。补齐了 S3 精确版本删除 HTTP 204 可省略 VersionId 的兼容处理，真实完成仍以精确前缀零版本、零删除标记的独立回读为准。执行入口再次核对实际读取的暂存回执 SHA-256 与已批清单一致。26 项本地测试和定向 ESLint 通过。未读取凭据、调用 AWS 或 GitHub、删除归档、构建或发布镜像，未复验 PostgreSQL 16、18。 [离线回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire-ack-compatibility-offline.tap)

**11 月 28 日设备时间修正。** Windows 系统时钟实测 **08:28:51.496 UTC−05:00**，时区名 `Manitoba Standard Time`。既有清单 **08:00–09:00 CST** 以 UTC−06:00 固定。用户明确回复「按本机时间清理」，设备时段 **08:00–09:00 UTC−05:00** 固定为 **13:00–14:00 UTC**，对应温尼伯 **07:00–08:00 CST**。最迟设备 **08:52** 启动，实际限 8 分钟。原两套时段留档，继续用原 `232aeb…` 一次性记录、两个固定版本及 AWS 上限 4 次。改期清单 `5d3804baf6f080982562ffa67f5ffe6dc2df1b1d0bd6e7d0412c358aaf3a9479`，确认回执 `81c1cdac565ba5212abcde311d22495baa2261b0de7dbacf9264bc9bbc694af3`。设备 **08:32:42.678**（温尼伯 **07:32:42.678 CST**）登记实际登录和用户无外部使用、授权、未知活动或在途写入的确认，本机到期 **08:47:05**。本地受控记录检查和确认通过，待真实精确版本删除及回读。 [设备窗口](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire-windows-local.pending.json) · [设备改期确认](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire-windows-local.approved.json)

**两份旧归档实际清理完成（温尼伯）。** 11 月 28 日 **07:33:22.306–07:33:24.137 CST**（Windows 显示 **08:33:22.306–08:33:24.137 UTC−05:00**），状态 `ARCHIVES_RETIRED_INDEPENDENTLY_CONFIRMED`。原一次性记录成功消费一次。两次精确版本删除均返回 HTTP 204，均回显对应版本。独立的 `ListObjectVersions` 返回 HTTP 200，按原精确前缀确认零版本、零删除标记。AWS **4／4**（STS 1、版本删除 2、独立列表 1），GitHub 0。归档清理仅触及本批两份版本，发布领取、审计、租户数据库基线、IAM、ECR 和试装未触及。清理结果 SHA-256 `d3948becc2cb7d9f3ac5a8b871d865d3e915aa53154ed774d43f8262c9b01e2d`。T4.2 进入直发工作流本地准备，沿用 PostgreSQL 16 与 18 已有证据。 [清理回执](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire.232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344.actual.json) · [逐项证据](../outputs/t42-sandbox-release-rehearsal-20261127/hosted-config-retire.232aeb4612aea5b502c2ef3590a544b041ab971cd0f998b276ed8d55bc7b5344.events.ndjson)

<a id="t42-direct-ecr-source-candidate-readiness"></a>

**11 月 28 日两仓直发源码和制品接入核对（温尼伯）。** 清理后按直发定稿执行本地源码对照。逐一比对已观察 Git 提交的 blob 与历史封存构建输入，分别保留换行差异、实质改动和缺失路径。

| 仓库 | 实际核对 | 尚缺条件 |
|---|---|---|
| 平台 `techlong-sandbox-platform-web` | 以此前实际远端 B `3a0c178a20800d22bb06e1ba751c66e744eff323` 的封存 Git 对象逐项核对 **2,239** 个文件。**1,878** 原字节相同，**280** 仅换行，**52** 实质不同，**29** 缺失。核心差异含 Dockerfile、首开构建入口、审批 API；缺 Web 子进程、原生 RDS 目标模块、`0014` 及相应验收输入。保留每项 SHA-256。 [逐文件对照](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-platform-source-comparison.actual.json) | 当前本地 HEAD `696d1758d790237c0c40974dde990499824691b9` 也不能代表封存工作区。须先固定准确平台源码提交。源文件推送还会匹配既有 `platform-hosting-candidate.yml`，成功后会上传完整 `image.tar.gz` 至公开仓 Actions。须把该直接相关的上传效果纳入批准范围并核定受控制品承载。 [现有上传配置](../.github/workflows/platform-hosting-candidate.yml#L147) |
| 租户 `techlong-sandbox-speedfeast` | 本地 HEAD `b9ca2138738900afc23a6a2ddce141b37a1f0a31`；缓存 `origin/main` 是 `f1848d5fd74c2232d901b726218893155cd7aec8`。封存 **169** 个输入与缓存提交相较 **136** 原字节相同、**29** 仅换行、**4** 实质差异均在工作流或扫描代码。`routes/payments.js` 在缓存提交中已包含已验证的付款隔离变更，差别仅 CRLF/LF。 [逐文件对照](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-source-comparison.actual.json) | 需定向确认真实远端提交及当前可用的制品读取身份。缓存 Dockerfile 仍固定 Distroless `cb87acc5…`，历史 `a9fdabdc…` 是以官方 `29ee7076…` 离线重组，未执行完整 Dockerfile。须固定新构建的实际底层和 `linux/amd64` 清单，再扫描其同一摘要。历史 Sandbox 漏洞例外不得替代新摘要的证据。 [历史重组回执](../outputs/t42-tenant-os-remediation/sandbox-candidate-20261127/assembly.verified.json) |

**原发布门禁的接入结果。** 可复用原 S3 一次性领取与审计、按仓写入和独立读回。原发布入口绑定的是两份已退役 S3 归档或历史固定镜像，原小型 GitHub 审计回执通道也未获准承载完整镜像。直发实现须绑定各仓合规 GitHub 构建产物的确切运行、制品与扫描清单摘要。任何真实推送仍等本人审批，先平台发布及独立回读，再租户，同一清单摘要才交给 ECS。无需另行复验 PostgreSQL 16、18。

**本轮范围和下一步。** 两份归档现场清理以本节实际回执为准。此后的源码核对为离线，新增 AWS、GitHub、数据库连接、源码推送、托管镜像构建、ECR 写入和试装均为 0。两份源码对照回执 SHA-256 分别为 `d52cbf523d5feeb6d868bd0b78f61a5c81fd5094ad3c1657f75bd4b281f9bec4`（平台）及 `dd1b82d98ab4971dbf39d0cfb099866958bcff786ae05bfa2568ccfb72f229a5`（租户）。T4.2 仍为进行中。唯一步骤为收口两仓固定源码和可获批的 GitHub 制品范围，完成这些输入后接入直发工作流。

<a id="t42-direct-ecr-fixed-input-lock"></a>

**11 月 28 日两仓构建输入锁定（温尼伯）。** 本轮在精确本地 Git 对象中收口两仓构建输入。平台和租户原分支、引用、索引及已有工作目录改动保持。隔离对象已从实际 pack 独立解包核对，真实远端尚未动。

| 仓库 | 本地锁定结果 | 证据与待核 |
|---|---|---|
| 平台 | 以已观察的远端 B `3a0c178a20800d22bb06e1ba751c66e744eff323` 为父，锁定封存的 **52 修改＋29 新增**。2,239 个文件复核为 **1,959 字节相同、280 仅换行**，原仅换行文件沿用父树字节。另有 13 个从 B 继承、此前已封存的发布模块位于 Docker 上下文，未发现其他意外路径。工作区封存后变化的 `first-open-shared-install-candidate.mjs` 保留本地，隔离候选采用原验证版本。公开上传门禁和回归先纳入 `0cbc6d31337ec425094b9838062c44e5c6482271`，再纳入 81 项源码，最终 `2fc74639851e09e27727713dd68e3bae3066784c`。 | 83 项完整候选 pack SHA-256 `5abf47f502f83fa03b861527fe3d2523c41f03cdaa544cd891013ddf1de3ce22`。只有含门禁的最终提交可进入后续推送审批。 [81 项复核](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-platform-source-lock/candidate.verified.json) · [最终候选](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-platform-guarded-source-lock/candidate.verified.json) |
| 租户 | 缓存 `origin/main` `f1848d5fd74c2232d901b726218893155cd7aec8` 已包含付款修复。用原官方索引、唯一 `linux/amd64` 清单、配置及 4 个留存官方压缩层重新算摘要，另外 17 层按历史同 DiffID 证据核对。索引 `sha256:29ee70762214fe8190cea04ef1c0a84a8365879e047ce8f911ae5a5ab2355fa2`，amd64 清单 `sha256:183a1ca2168a459d8579d0cbaa83b70e85a574616c44bee6f923f740f945756c`。隔离候选 `ab4ac820df6944e4f173695311794bb17b8a0002` 只替换 Dockerfile 第 39 行的旧 `cb87acc5…`。 | Dockerfile 新内容 SHA-256 `23fdf31f3f218a9491c5cd67a545fe1fb79b2caa39259c95b502065e4d25818c`，候选 pack `256377d9413a31c9b1904a5958d37aa7c63b3b4478c6c07d2cb3b8d0689a877a`。远端实际仍需核对缓存父提交，待核对前不可视为已更新。新产物同摘要扫描，旧 Sandbox 例外按原摘要和范围。 [基础镜像证据](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-input-lock.verified.json) · [租户候选](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-source-pack/candidate.verified.json) |

**平台旧 CI 的实际修正。** 原首次 `main` 推送在扫描通过后仍需事件明确同时显示 `visibility=private` 和 `private=true` 才上传完整镜像。公开或未知时只上传现有 `platform-web-security-*` 扫描摘要。原扫描判定保留。22 项相关定向测试与 ESLint 通过。扩展测试遇本机沙箱阻断 `127.0.0.1`，同一合成回环用例隔离复测通过。 [工作流](../.github/workflows/platform-hosting-candidate.yml#L137) · [定向测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-public-ci-guard-offline.tap)

**11 月 28 日原封存候选的推送效果（变更前记录）。** 平台 83 项命中 `cloud-worker-candidate`、`instance-release-checks` 和 `platform-hosting-candidate`，合计 5 个既有作业，配置超时合计 62 作业分钟。包含自动平台候选镜像构建、三个 runner 内合成 PostgreSQL 服务。公开平台仓只留小型扫描／诊断证据。租户只改 `Dockerfile` 仍命中 `backend-ci` 和 `backend-image-candidate`，合计 3 个作业、配置超时合计 60 作业分钟。租户候选现有工作流会尝试上传全镜像，应先确认实际私有仓和制品权限。两个投影均无实际执行。 [逐工作流投影](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-source-push-effects.verified.json)

**原批次结果与当时的待办（历史）。** GitHub、AWS、GCR 联网请求、实际源码推送与 CI、镜像构建／发布、数据库连接和专门 PostgreSQL 复验均为零。以下保留该批次当时拟议的待办。用户随后确认两仓公开，并要求从平台自动推送移除三个 PostgreSQL 作业。 [当前结果和继续点](#t42-direct-ecr-final-two-job-ci)

| 待批事项 | 对象、次数与前提 |
|---|---|
| 旧七项定向读取清单（当时待办，现留档） | 固定 GitHub 身份 `veinyyxy`，最多 **7 个 GET**。包括 `/user` 一次，两仓元数据、各自 `refs/heads/main`、各自指定候选工作流各一次。每个请求最多一次、不翻页，从首请求起最多 8 分钟，只看元数据。源或归属不符就停止相应仓；身份不符全停。无 AWS、构建、下载私有制品正文或修改。清单 SHA-256 `d4cb454e8b9a1db5306e8b4de8ca2f23415544b11cfa5eb4285be11e25c01629`。 [准确 GET 清单](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-fixed-input-remote-review.pending.json) |
| 来源快进及自动 CI | 先在本地更新候选。平台移除三个 PostgreSQL 自动作业，预期仅余离线检查和镜像候选两个作业。租户按公开仓调整整包上传条件。正式推送前核对两仓父提交、最终源码和自动作业范围，旧候选投影不作新批次依据。[平台源码推送移除三个 PostgreSQL 作业](saas-first-open-ci-remove-postgresql-jobs-change.md) |
| 直发构建与 GitHub 制品权限 | 按公开仓固定两仓构建源码、新工作流及实际上传范围，再按原发布规则构建 Linux/amd64 镜像并扫描同一摘要。完整镜像直接推入私有 ECR，GitHub 保留扫描报告和必要回执。 |
| 真实 ECR 发布与独立回读 | 本人批准受保护的 GitHub 环境。另审每仓独立写入身份、限时授权及回锁、原 S3 领取及审计、批准的清单摘要和分层调用范围。加拿大中部固定两仓各最多一次清单发布，先平台再独立读回，才到租户及其独立读回。准确次数依实际清单锁定。ECS 试装按自身范围。 |

**11 月 28 日变更登记（历史）。** T4.2 进行中。登记当时完成三个作业及保留作业的范围对照。本地修订、按最终提交重算自动 CI 与制品上传范围，当时均待实施。平台 5→2、临时 PostgreSQL 3→0 为变更目标。实际推送、CI 与 ECR 发布待各自回执。[平台源码推送移除三个 PostgreSQL 作业](saas-first-open-ci-remove-postgresql-jobs-change.md)

<a id="t42-direct-ecr-final-two-job-ci"></a>

**11 月 28 日最终本地候选与 CI 触发核验（温尼伯）。** T4.2 保持**进行中**。在隔离 Git 对象中封存下列提交，并以封存的推送基线与候选顶端树之间的实际变更逐仓复算。源分支与索引保持，旧候选、历史回执和 T1–T3、T4.1 完成记录保留。

| 仓库 | 本轮最终候选 | 用于计算的推送基线及实际差异 |
|---|---|---|
| 平台 | `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd` | 已观察基线 `3a0c178a20800d22bb06e1ba751c66e744eff323`。共 85 个路径，含已封存的 83 项与本轮两个工作流文件。旧候选 `2fc74639851e09e27727713dd68e3bae3066784c` 保留。 [平台封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-platform-two-job-source-lock/candidate.verified.json) |
| 租户 | `874c057508decf1f3116b0beaf9eab92c62349c0` | 本地缓存基线 `f1848d5fd74c2232d901b726218893155cd7aec8`。恰好两条路径，`.github/workflows/backend-image-candidate.yml` 和 `Dockerfile`。旧候选 `ab4ac820df6944e4f173695311794bb17b8a0002` 及其 Distroless 固定值保留。 [租户封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-public-ci-lock/candidate.verified.json) |

平台删除 `instance-release-checks.yml` 的 `postgres` 与 `first-purchase-pg18` 两个作业。`cloud-worker-candidate.yml` 移除 `push`，保留原 `workflow_dispatch` 和原手动作业。该作业里的 Worker 生产依赖高危 npm 审计（`npm audit --prefix ops/cloud-worker --omit=dev --audit-level=high`）随整项退出自动推送。平台镜像的 `platform-hosting-candidate.yml / candidate` 仍用于构建和扫描。租户保留三个作业，移除自动候选工作流里用于生成和上传完整 `image.tar.gz` 的步骤及对应校验和条目，保留扫描、自检和元数据校验和。

| 仓库与工作流 / 作业 | 最终变更命中 | 临时 PostgreSQL 服务 | 首次公开仓 `main` 推送可上传至 GitHub 的文件 |
|---|---|---:|---|
| 平台 `instance-release-checks / offline` | 10 条，包括 `.github/workflows/instance-release-checks.yml` | 0 | 无 |
| 平台 `platform-hosting-candidate / candidate` | 50 条，包括 `.github/workflows/platform-hosting-candidate.yml` | 0 | 生成后可上传 `os-scan-summary.json`，保留 3 天 |
| 租户 `backend-ci / check` | `.github/workflows/backend-image-candidate.yml`、`Dockerfile` | 0 | 无 |
| 租户 `backend-ci / docker` | `.github/workflows/backend-image-candidate.yml`、`Dockerfile` | 0 | 无 |
| 租户 `backend-image-candidate / image`（`app`） | `.github/workflows/backend-image-candidate.yml`、`Dockerfile` | 0 | 生成后可上传 `os-scan.json`、`os-scan-summary.json`，保留 7 天。成功时另留 `candidate-receipt.json`、`self-check.json`、`SHA256SUMS`，保留 1 天 |

**本地推算与 GitHub 实跑。** 离线枚举平台 54 份、租户 8 份最终工作流配置。平台 2 个作业、0 个临时 PostgreSQL 服务，租户 3 个作业、0 个临时 PostgreSQL 服务。逐路径匹配、作业及上传条件均写入回执，重算与原回执逐字节一致。平台旧归档步骤在公开仓事件下跳过，租户自动候选上传清单只含上述报告和回执。平台归档门禁定向测试通过，租户回执 Bash 语法核对通过。两仓此次 GitHub 实跑均未发生，实际作业状态和制品待对应提交的首次 CI 回读。 [逐路径及文件核验，SHA-256 `21045f0f2c4365fe7ae6bfbbd836c475fb45a0565759a9a7a9d3e863f67fed9f`](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-ci-two-job-audit/first-main-push.actual.json) · [可重复核验入口](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-ci-two-job-audit/audit-push.mjs) · [租户回执语法](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-public-ci-lock/receipt-shell-syntax.verified.json)

**授权对照与剩余项。** 本轮做了本地工作流修订、候选提交封存和离线核验。远端读取、源码推送、GitHub Actions 派发或运行、镜像构建、ECR 发布或读取、AWS 调用、数据库连接及启停、安装、真实领取和 PostgreSQL 专项复验均为零。两份旧 S3 归档的精确清理和独立空前缀回读已完成，原回执留档。后续正式发布仍由 GitHub Actions 构建和扫描，经批准将同一镜像摘要推入对应私有 ECR，实际发布和独立读回按各自准确范围审定。 [旧归档清理原回执](#t42-shared-trial-ecr-archive-only) · [镜像直发范围](saas-first-open-direct-ecr-change.md)

**本地候选验收时的继续点。** 当时待提交双仓正式源码推送范围。原七项定向读取清单是历史待办。 [已提交的待批准范围](#t42-direct-ecr-dual-source-push-review)

<a id="t42-direct-ecr-dual-source-push-review"></a>

**11 月 28 日双仓正式源码推送范围（温尼伯，已执行并收尾）。** T4.2 保持**进行中**。本轮重新核对最终候选的封存包、完整提交链和源路径触发结果。平台 114 个新增可达对象，租户 8 个。分别对 85、2 个变更文件对象进行私密路径和已知凭据格式筛查，均无命中。实际公有仓状态按用户已确认的范围处理。 [本地触发和上传清单](#t42-direct-ecr-final-two-job-ci) · [已批准机器清单](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push-review.pending.json)

**批准与开窗状态。** 用户明确批准上述双仓源码推送清单，原始清单 SHA-256 `bfe5259ff91e57f669a73371724fa43394d6a501986b18ae23ce984afd5e8af7`。批准登记为 2026-11-28 15:10:03 UTC，对应温尼伯 09:10:03 CST，最迟 09:40:03 CST 开始一次。批准登记时尚未发出首个获准 GET，实际开窗、推送截止和收尾截止待该 GET 发生后按原规则计算。实际远端读取、普通推送、Actions 执行、AWS、ECR、RDS/数据库及试装均为零。

**实际开窗及快进。** 温尼伯 09:13:59.121 CST 开窗，首个 GET 事件为 09:13:59.153 CST，推送截止 09:21:59.121 CST，收尾截止 09:58:59.121 CST。7 次前置 GET 均为 HTTP 200，身份为 `veinyyxy / 14145707`，两仓原 `main` 摘要匹配且分支保护为 false，四个工作流均启用，租户 `backend-ci.yml` ID 绑定为 `316892132`。平台和租户各收到一次普通 Git 快进 ACK，随后分别于 09:14:04.369 和 09:14:06.702 CST 经独立 GET 确认上述新 `main`。截至两次独立回读，GitHub GET 计 9 次，普通推送计 2 次。当时继续观察自动启动的首次 CI。 [执行日志](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.events.ndjson)

**首次 CI 中间回执。** 温尼伯 09:15:36.987 CST，租户两项工作流的首次运行均结束。`backend-ci`（`46158785289`）的 `check` 失败、`docker` 成功，`backend-image-candidate`（`46158785287`）的 `Build and self-check app` 失败。仅观察到 OS 扫描制品元数据（ID `15269106479`），完整镜像归档和候选回执均未见。平台 `offline`（`46158782451`）成功，平台托管镜像候选作业仍待读回。 [执行日志](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.events.ndjson)

| 仅可快进的目标 | 远端 `main` 必须等于 | 唯一允许的新 `main` | 预期首次 CI |
|---|---|---|---|
| `veinyyxy/TechlongSoftware`，ID `1323312747` | `3a0c178a20800d22bb06e1ba751c66e744eff323` | `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd`，3 个连续提交，85 个变更路径 | `instance-release-checks / offline`、`platform-hosting-candidate / candidate`。2 作业、0 个临时 PostgreSQL 服务。可留 1 份 OS 扫描摘要。 |
| `veinyyxy/SpeedFeast_Backend_main`，ID `1064124445` | `f1848d5fd74c2232d901b726218893155cd7aec8` | `874c057508decf1f3116b0beaf9eab92c62349c0`，2 个连续提交，2 个变更路径 | `backend-ci / check`、`backend-ci / docker`、`backend-image-candidate / image`（实际名称 `Build and self-check app`）。3 作业、0 个临时 PostgreSQL 服务。可留 1 份 OS 扫描制品及 1 份必要回执。 |

| 动作 | 上限与条件 |
|---|---|
| 推送前 GitHub GET | **7 次**。当前凭据身份 `veinyyxy / 14145707` 一次，两仓准确 `main` 与分支保护各一次，四个准确工作流的状态各一次。两仓的实际旧 SHA 和工作流状态均通过后才允许第一笔推送，由租户 `backend-ci.yml` 的准确回读绑定尚缺的工作流 ID。 |
| 普通快进 | **每仓最多一次**，先平台。只从封存对象推送各自 `refs/heads/main`，在 Git 写入当下核对服务端通告的旧 SHA。平台结果独立确认后才尝试租户。 |
| 推送后 GitHub GET | **30 次**。每个已尝试的仓独立回读准确 `main` 一次。两仓按对应新 SHA、`main`、`push` 各查询最多 8 次。从匹配结果绑定四个首次运行 ID，每个最多各读取一次详情、attempt 1 作业、制品元数据。禁止翻页或下载制品。完整上限为 **37 次 GET**，与最多两次普通 Git 推送分别计数。 |

**窗口与停止点。** 明确批准本清单后在同轮准备就绪即可启动，最迟在批准后 30 分钟开始一次。以首个批准的 GET 为开窗实测点，前 8 分钟内完成推送，45 分钟内收尾。无定时任务，不沿用旧窗口。身份、基线、分支保护、工作流不符或任一前置请求失败即停在该动作。推送回包不明仍只回读准确 `main` 一次。只有发现准确候选才按已确认记录继续，其他结果停并保留已确认的部分。首次 CI 仅核对本批两仓各两个 `push/main` 工作流，共五份作业，按候选、仓库及运行身份和 attempt 1 绑定。发现额外工作流、重跑、作业失败、读取失败或超时记录实际状态，推送和 CI 重试、强推、自动回退均为零。

**完成项与授权对照。** 机器清单已封存，SHA-256 `bfe5259ff91e57f669a73371724fa43394d6a501986b18ae23ce984afd5e8af7`。清单封存和批准登记时只做本地核验、编制与回写。执行时已完成上述 7 次前置 GET、两次普通快进和两次独立 `main` 回读。首次 CI 作业及制品证据见下方实际终态。获批批次仅包含上述两次普通源码推送、它们自动启动的作业和有限只读回执。手动派发、environment 批准、ECR 直发、ECR 独立回读及试装各沿用自己的范围。

<a id="t42-direct-ecr-dual-source-push-result"></a>

**双仓源码与首次 CI 实际终态（温尼伯）。** 11 月 28 日 **09:21:03.516 CST** 收尾。两仓真实 `main` 各一次普通快进且独立回读相符。按准确 SHA、`main`、`push` 确认四个首次运行、共五个作业，均为 attempt 1。实际作业范围与本地投影一致。获批候选定义的临时 PostgreSQL 服务数仍为零。 [实际回执，SHA-256 `acf97b6b660138c9fb64b675933a1589367fd9dd2643472a1c997c568be81733`](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.actual.json) · [请求与回读事件](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.events.ndjson)

| 仓库 `main` | 实际首次运行 | 作业结果 | 实际制品元数据 |
|---|---|---|---|
| 平台 `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd` | [实例发布检查 46158782451](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46158782451) | `offline` 成功 | 无 |
| 同一平台提交 | [镜像候选 46158782441](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46158782441) | `candidate` 成功 | 仅 OS 扫描摘要，制品 `15268213421` |
| 租户 `874c057508decf1f3116b0beaf9eab92c62349c0` | [后端 CI 46158785289](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46158785289) | [`check` 失败](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46158785289/job/141021206475)，`docker` 成功 | 无 |
| 同一租户提交 | [后端镜像候选 46158785287](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46158785287) | [`Build and self-check app` 失败](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46158785287/job/141021206520) | 仅 OS 扫描制品 `15269106479` |

**范围对照。** GitHub GET **29／37**，29 次均有 HTTP 200。包括 7 次前置、2 次独立 ref、8 次按准确提交列运行和 12 次运行／作业／制品元数据回读。普通 Git 快进 **2／2**，原批次一次性记录已消费。两仓制品只观察到上表两个扫描制品。GitHub 手动派发、CI 重跑、制品正文下载、AWS、ECR 发布与回读、IAM、数据库、试装和真实领取均为零。

**剩余项与唯一下一步。** 租户首次 CI 两个作业失败，已获批回执只有作业结果和制品元数据，尚缺失败步骤与原因。经另批只读上述两个失败作业日志，定位阻断原因。保留实际已确认的两仓 `main` 和全部结果。T4.2 保持**进行中**，停在镜像发布和试装之前。

<a id="t42-direct-ecr-tenant-ci-diagnosis"></a>

**11 月 28 日租户 CI 定向诊断（温尼伯）。** 用户要求解决错误。通过 GitHub 连接器各读取上述两个失败作业日志一次。租户 `check` 的 `npm run check` 日志确认 `test/image_security_gate.test.js` 中两条旧断言失败。历史例外正向用例错误地读取当前 Dockerfile，工作流断言还要求已移除的 app 归档导出步骤。[定向诊断回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-ci-diagnosis.verified.json)

**候选镜像。** 实际日志确认镜像构建、npm 生产依赖审计和断网启动自检均成功。Trivy 0.75.0 扫描 Debian 13.8、配置摘要 `sha256:df67f029610ad2946d4cae16b5574d77d09c9517041033eed3cf154369c4183e`，结果为 2 HIGH、0 CRITICAL，按现行门禁拦截。该日志只列严重级别计数；相同基础镜像的历史本地候选曾有两项 `libssl3t64` 发现，可供比对。Debian 官方安全跟踪器各读取一次，两项 CVE 在 Trixie 和 Trixie-security 仍标为 vulnerable，未列出修复版本。[CVE-2026-107494](https://security-tracker.debian.org/tracker/CVE-2026-107494) · [CVE-2026-124709](https://security-tracker.debian.org/tracker/CVE-2026-124709)

<a id="t42-direct-ecr-tenant-ci-repair"></a>

**租户测试修复已封存（温尼伯 11 月 28 日）。** 以已确认的租户 `main` `874c057508decf1f3116b0beaf9eab92c62349c0` 为父，隔离封存 `27c95436c55867bb2d16e4b6b7a5f29658d815c2`。在准确父提交离线复现日志中的两条断言，同时复现 `test/container_artifact.test.js` 的同源失败。后者固定的 Distroless 摘要还停留在旧 `cb87acc…`。 [封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-ci-repair/candidate.verified.json)

| 唯一改动路径 | 修复与证据 |
|---|---|
| `test/image_security_gate.test.js` | 历史 Sandbox 例外用其原固定底座的测试样本，真实当前 Dockerfile 仍被排除。公开 app 工作流断言按扫描报告和必要回执校验。手动 lifecycle 工作流仍检查原归档安排。 |
| `test/container_artifact.test.js` | 断言更新到已核验并实际使用的 `29ee7076…`，继续要求准确摘要。 |

**定向验证与实际范围。** 本地 Node 22.19.0 的 16 项定向测试通过，0 失败、0 跳过。独立解包确认只有上述两份测试变更。Dockerfile、工作流和实际扫描门禁字节保持。针对这两条路径单独快进的本地投影只匹配租户 `backend-ci / check` 和 `backend-ci / docker`，镜像候选工作流无匹配。该候选未推送，原 GitHub CI 仍保留失败。实际读取两个固定 GitHub 作业日志及两个 Debian 官方页面。扫描制品下载、Git 推送、CI 重跑、本地镜像构建、AWS、ECR、数据库及试装均为零。 [离线测试回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-ci-repair/tests.verified.json) · [本地测试输出](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-ci-repair/after-all-targeted.tap)

**修复断言时的镜像取证记录。** 当时只确认托管镜像配置 `sha256:df67f029610ad2946d4cae16b5574d77d09c9517041033eed3cf154369c4183e` 的扫描计数。历史同底座候选的两项 `libssl3t64` 发现属于不同配置摘要。Debian 安全跟踪器当前仍未列出两项相关的 Debian 13 修复版本。下一步经另批仅读取租户 run `46158785287` 的 OS 扫描制品 `15269106479`。最多一次固定制品请求及 GitHub 返回的一次临时存储读取，核对原 ZIP SHA-256 `3e18963313a2604f9162efd0e9f206154bc90aedfc91423384b57ab6050d5a09`、报告和镜像配置摘要，再确认准确 CVE、包版本及修复条件。T4.2 保持**进行中**。

<a id="t42-direct-ecr-tenant-ci-sandbox-exception"></a>

**11 月 28 日 Sandbox 漏洞例外确认（温尼伯）。** 用户明确回复「忽略这两个漏洞」。授权限于本次 T4.2 Sandbox 租户候选的两项 HIGH，适用于从准确扫描报告核实的发现。原失败作业和原通过证据保留。正式镜像继续执行现有 HIGH 和 CRITICAL 门禁。登记时实际 CVE、包和版本待原扫描报告证实。

**原获准读取范围。** 仅取公开租户仓 `veinyyxy/SpeedFeast_Backend_main` 首次运行 `46158785287` 的 OS 扫描制品 `15269106479`，至多一次 GitHub 制品下载请求及一次其返回的临时存储读取。核对 ZIP SHA-256 `3e18963313a2604f9162efd0e9f206154bc90aedfc91423384b57ab6050d5a09`、镜像配置 `sha256:df67f029610ad2946d4cae16b5574d77d09c9517041033eed3cf154369c4183e` 及准确 CVE、包名、版本和严重级别。摘要、归属、实际发现或数量不符即停止。T4.2 保持**进行中**。登记时该制品读取尚未执行。Git 推送、CI 重跑、AWS、发布、连库和试装沿各自的既定范围执行。 [原扫描诊断](#t42-direct-ecr-tenant-ci-diagnosis) · [扫描制品元数据](#t42-direct-ecr-dual-source-push-result)

**实际核验和例外处置（温尼伯）。** 11 月 28 日 09:37:07.785 CST 核验租户 run `46158785287`、attempt 1 的制品 `15269106479`。一次 GitHub GET 返回 302，一次其返回的存储 GET 返回 200。ZIP 18,739 字节及原 SHA-256 匹配。ZIP 仅含 `os-scan.json` 和 `os-scan-summary.json`。原报告 SHA-256 `4b7a4783d7101e78c5bc259e792924589c2494a74a0a5a34f840a0e0b0648679` 与摘要吻合，确切绑定已推送租户源码 `874c057508decf1f3116b0beaf9eab92c62349c0` 和扫描配置 `sha256:df67f029610ad2946d4cae16b5574d77d09c9517041033eed3cf154369c4183e`。 [固定下载回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-hosted-os-scan.download.verified.json) · [下载事件](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-hosted-os-scan.read.ndjson)

| 本次 Sandbox 接受的发现 | 实际包 | 严重级别与数据源 |
|---|---|---|
| `CVE-2026-107494` | `libssl3t64 3.5.9-1~deb13u1` | HIGH，Debian，修复延后 |
| `CVE-2026-124709` | `libssl3t64 3.5.9-1~deb13u1` | HIGH，Debian，修复延后 |

**门槛与测试。** 原 Trivy 0.75.0 报告仍记录 **2 HIGH、0 CRITICAL**，覆盖 Debian 13.8 的 14 个 OS 包。包库存确认 `libzstd1` 为 `1.5.7+dfsg-1+deb13u1`。漏洞库更新时间按摘要确认在扫描时约 2 小时 11 分，制品只提供漏洞库摘要。两项按用户指示仅作本次 Sandbox 风险处置，余下阻塞发现为 0，例外到本次试装结束失效。13 项离线拒绝用例通过，覆盖额外 HIGH、CRITICAL、重复 CVE、配置或包信息不符、库过期和 ZIP 篡改。首次 CI 仍记录失败，正式门禁继续执行。 [Sandbox 扫描处置回执，SHA-256 `951791fa347e6bfb93105aa3e7826ea012972fc08a0e795a8b3d9bc93cfec852`](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-sandbox-two-high.verified.json) · [离线核验入口](../outputs/t42-sandbox-release-rehearsal-20261127/verify-direct-ecr-tenant-sandbox-two-high.mjs)

**范围、剩余项与唯一下一步。** 本轮外部读取仅为上述 GitHub 和返回存储各一次，CI 重跑、源码推送、镜像构建、AWS、ECR、数据库和试装均为零。本制品只有扫描 JSON，仍缺实际镜像的 OCI 清单和可交付镜像字节。旧本地候选对应其他配置摘要。在该例外轮次结束时，下一项为本地核定 OCI 交接。T4.2 保持**进行中**。 [后续核定](#t42-direct-ecr-oci-byte-continuity)

<a id="t42-direct-ecr-oci-byte-continuity"></a>

**历史记录。** 下文记录审批后重建方案当时的决定、核验和待批事项。现行发布方式见[保留首次扫描的原镜像](#t42-direct-ecr-preserve-scanned-image)。

**11 月 28 日 Sandbox 直发 OCI 交接核定（温尼伯）。** GitHub 托管 Linux job 使用独立 runner。environment 的人工批准在受保护 job 启动前完成，因此两个 job 之间只交接原始 OCI 清单与小型回执。镜像实际字节在受保护发布 job 中从同一固定输入复现，逐项验证后直接用该 job 私有工作目录的原件推 ECR。两仓公开 Actions 制品只留扫描报告、原始清单及必要回执。S3 沿用发布领取与审计用途。 [GitHub 托管 runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#standard-github-hosted-runners-for-public-repositories) · [GitHub environment 审批](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments#approving-or-rejecting-a-job)

| 步骤 | 留证、字节与停止条件 |
|---|---|
| 构建、断网自检与扫描 | 平台和租户各以准确源码生成单平台 `linux/amd64` OCI layout。固定导出器、媒体类型和压缩，取 layout 中的镜像清单原始字节。用同一 layout 做原自检与现行扫描。沿用 Docker 扫描入口时，导入后必须核对镜像配置摘要及有序 DiffID。小制品留原始清单及其 SHA-256、配置摘要、按序各层媒体类型／摘要／字节数／DiffID，以及构建输入、源码、run 和 attempt、报告摘要、库时效及自检结果。ZIP 或 OCI tar 的外包装可独立登记，发布身份以单平台清单为准。 [OCI Image Manifest](https://github.com/opencontainers/image-spec/blob/main/manifest.md#image-manifest) · [OCI exporter](https://docs.docker.com/build/exporters/oci-docker/) |
| 保护环境批准与同字节比对 | 用户按准确源码、原构建证据和清单摘要批准。发布 job 在私有目录复现 OCI，先比较原始清单字节和 media type，再逐个读配置及压缩层原件复算摘要与大小，验证解压层摘要匹配配置中同序 DiffID。任何不同均在 AWS 取会话、领取和写入前停止。新摘要须重新扫描和审批。构建与扫描子进程不接收 AWS 会话、OIDC 请求令牌、环境秘密或凭据挂载。 |
| ECR 直发和独立回读 | 新入口读取 runner 私有 OCI，不再要求 S3 镜像归档及其 `VersionId`。复用现有 ECR 原始字节传输与同仓不可变标签保护，只补缺少的 blob，以原始清单一次 `PutImage`。不同身份按 digest 执行 `BatchGetImage`，复算并比对原始清单字节、media type、配置摘要。先平台成功回读再发租户。保留 S3 一次性领取和审计的语义，准确新摘要、角色信任和槽按发布范围另审。 [传输和回读](../ops/releases/first-open-ecr-raw-transfer.mjs) · [旧 S3 输入绑定](../ops/releases/first-open-ecr-hosted-job.mjs) |

**现有证据与缺口。** 平台 `241c4baa…` 的 run `46158782441` 成功，公开仓只留 OS 扫描摘要，job 内 `docker save` 记录未核验 registry manifest。租户 `874c0575…` 的 run `46158785287` 只留 OS 扫描 ZIP，能绑定 `df67f029…` 配置与两个明确 HIGH。租户候选记录的 `registryManifestDigest` 仍为空。两仓均无这些 run 的原始清单与可推送镜像字节。租户写入源码 SHA 标签，若采用未推送测试修复 `27c95436…`，镜像配置会变化，本次 Sandbox 例外仍绑定原已核验配置。平台 APK、字体构建输入、租户 APT、构建和导出工具、时间戳及压缩参数的可复现性仍待固定和实测。固定 Git SHA 或 `SOURCE_DATE_EPOCH` 只能约束部分输入。 [实际 CI 回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.actual.json) · [两项例外](#t42-direct-ecr-tenant-ci-sandbox-exception) · [Docker 可重复构建说明](https://docs.docker.com/build/ci/github-actions/reproducible-builds/)

**本地证据和范围对照。** 现有 ECR 原样传输、独立回读和领取审计的 21 项模拟测试通过。用合成 gzip 数据确认，配置和解压层一致仍可生成不同压缩层和清单摘要，JSON 重排也会改变原始清单摘要。此证据覆盖比对门槛，尚无两仓同输入复现或发布实证。本轮只读取本地材料和公开官方说明并运行上述离线小测试。GitHub 账户查询、推送、Actions、实际镜像构建、AWS、ECR、数据库及试装均为零。 [本地核定回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-byte-boundary.local.verified.json) · [21 项测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-byte-boundary-offline.tap)

**核定后进入本地接入。** 交接方式核定时，OCI 留证和发布前字节比对尚待实施。 [本地接入及验证](#t42-direct-ecr-oci-local-implementation)

<a id="t42-direct-ecr-oci-local-implementation"></a>

**历史记录。** 下文记录审批后重建方案当时的决定、核验和待批事项。现行发布方式见[保留首次扫描的原镜像](#t42-direct-ecr-preserve-scanned-image)。

**11 月 28 日两仓 OCI 留证和会话前比对（温尼伯）。** 本轮按原 OCI 交接核定实施。完整镜像在 runner 私有工作区，公开制品限原始清单、回执和检查证据。既有自动推送仍使用原候选路径。两仓的新入口使用同字节的独立验证脚本，SHA-256 `2f177bf2374acfcefcf8675f8fd2a7064b00edb6566d6740328673bffb24fafd`。 [本轮核验回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-implementation.local.verified.json)

| 本地接入 | 实际动作与核验 |
|---|---|
| 平台候选 | 现有候选工作流新增手动 `oci_evidence`，限 `main` 首次运行尝试，接受固定 BuildKit 镜像摘要。一次 Buildx 调用输出单平台 OCI layout 和自检用的 Docker 镜像。现有三个断网自检和 Trivy 扫描按已核验的配置摘要执行。公开留原始清单、OCI 回执、扫描报告与摘要、自检。严格扫描失败保持失败，原报告齐备时仍可封存诊断回执。 [平台工作流](../.github/workflows/platform-hosting-candidate.yml) |
| 租户候选 | 已应用于租户本地仓的 `.github/workflows/backend-image-candidate.yml`、`scripts/ci/first-open-ecr-oci-evidence.mjs` 和定向工作流测试。现有 app job 手动启用 OCI 时使用同一 Buildx 调用双导出，核验加载镜像和扫描报告的配置、按序 DiffID，原自检和严格扫描保持。OCI 制品增加原始清单、OCI 回执及与其摘要绑定的自检回执，扫描 JSON 继续走原小制品。 [两仓文件摘要](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-implementation.local.verified.json) |
| 发布入口 | `direct-oci-preflight` 使用已审回执 SHA-256、配置摘要和准确清单核对两份 OCI。复算原始清单、配置及每个压缩层的摘要与大小，检查解压后 DiffID 顺序。两仓都符合才向新的 `direct-oci-publisher` 交付已核验的原始字节并进入会话端口。CLI 当前可独立执行本地预检，发布端只用注入的模拟端口验证，真实会话和独立 ECR 回读仍需在获批发布入口绑定。旧归档入口保留历史语义。 [预检及发布入口](../ops/releases/first-open-ecr-hosted-entry.mjs) · [本地比对](../ops/releases/first-open-ecr-direct-oci.mjs) |

**离线证据。** 平台及发布入口定向测试 **33 项通过**，租户工作流测试 **6 项通过**，合计 **39 项通过、0 失败、0 跳过**。合成 OCI 夹具从两仓各自的来源上下文经实际留证函数生成回执。正常结果仅调用一次模拟 AWS 会话。重排原始清单、重新生成不同配置、同尺寸篡改后续压缩层、替换已阅清单均在模拟 AWS 会话和发布调用之前停止。新候选的未处置 HIGH 同样在会话前被拒。本轮新增 Bash 片段的 6 次语法检查、内嵌 Node 的 3 次语法检查、定向 ESLint 和工作流上传白名单检查通过。 [平台及入口测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-local-integration.tap) · [租户工作流测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-tenant-oci-workflow.final.offline.tap)

**范围对照及剩余项。** 本轮仅本地代码、文档、合成 layout 和模拟会话。实际镜像构建、CI 派发或重跑、源码推送、AWS、ECR、数据库、试装和真实领取均为零。手动分支的真实 Buildx 双导出、Docker 导入后配置一致以及两个独立 runner 的逐字节复现尚待实测。新配置摘要仍需新的扫描及准确批准，原 `df67f029…` 的 Sandbox 例外保留原绑定。

**当轮继续点（历史）。** 固定两仓用于成对复现的源码、Buildx／BuildKit 和构建输入，提交无 AWS 的构建复现范围供审批。T4.2 保持**进行中**，实际构建、发布和试装按各自准确范围另批。

<a id="t42-direct-ecr-oci-replay-inputs"></a>

**历史记录。** 下文记录审批后重建方案当时的决定、核验和待批事项。现行发布方式见[保留首次扫描的原镜像](#t42-direct-ecr-preserve-scanned-image)。

**11 月 28 日两仓 OCI 复现输入核定（温尼伯）。** T4.2 **进行中**。已将上轮 OCI 留证代码和租户 CI 测试修复封存到隔离候选，核对了工具发布元数据和本地已有输入。两仓当前 `main`、索引和已有工作区改动均保留。

| 项目 | 已核定输入和证据 | 仍缺的门禁 |
|---|---|---|
| 平台源码 | `veinyyxy/TechlongSoftware` 候选 `fd8bf961042acfcf77b83bf02663d4102a4186e4`，tree `f974def571eee53b5d4263955021ea587ee82826`，唯一父提交是上次独立回读的 `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd`。6 个文件均与上轮回执逐字节匹配，隔离导入验证 3 新增、3 修改。 [源码和对象包回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-source/candidate.verified.json) | 接入固定输入后重新封存最终构建提交。获批推送前核对远端 `main` 仍等于准确基线。 |
| 租户源码 | `veinyyxy/SpeedFeast_Backend_main` 候选 `2482b9d10fec0f1e47e78b4c73a7ff06bf75986f`，tree `ef6a3b0110fe85a9e1bf45bae129605ba6034f8c`，唯一父提交是本地 `ae6c2a529ecb01640a38942f116d13e9937282e6`。后者相对上次独立回读的 `874c057508decf1f3116b0beaf9eab92c62349c0` 仅有用户的 `.gitignore` 修改。隔离封存 5 个文件，覆盖 OCI 接入与既有 CI 测试修复。安全门禁测试同步核对新增 OCI 小制品的 3 个允许路径，合并测试 16 项通过。 [源码和对象包回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-source/candidate.verified.json) · [合并测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-source/combined-offline.tap) | 接入固定输入后重新封存最终构建提交。获批推送前核对租户远端 `main`，本轮没有核实其当前是否已包含 `ae6c2a52…`。 |
| Buildx／BuildKit | 固定为 `linux/amd64`。Buildx `v0.39.0` 官方发布二进制 SHA-256 `5fb31a097304fbf6dd4038649a0decf32c2b9510e4047acd7d68b9d700c46194`。BuildKit `v0.35.0` 的独立 amd64 清单 `docker.io/moby/buildkit@sha256:a521fc1fd903a46c611c733dd692548512232fba2e0386d6055846a903d05a71`。本轮核对发布元数据。 [Buildx 官方文件](https://github.com/docker/buildx/releases/expanded_assets/v0.39.0) · [BuildKit 官方发布](https://github.com/moby/buildkit/releases/tag/v0.35.0) · [amd64 清单](https://hub.docker.com/layers/moby/buildkit/v0.35.0/images/sha256-a521fc1fd903a46c611c733dd692548512232fba2e0386d6055846a903d05a71) | 两仓现有 OCI 入口只记录客户端版本。备齐并核对二进制、BuildKit 清单和配置，在两仓强制校验后才允许 Buildx 启动。 |
| 平台构建输入 | Node Alpine 和 PostgreSQL 客户端基础镜像已有摘要。重新核对 2 个签名 Alpine 索引和 20 个 APK 的包档、585 个 npm tarball 的同平台缓存，以及已标准化的 11 个字体和 2 份 CSS。平台 npm 缓存与两份镜像安装锁一致。区域 CA 已随源码固定。 [构建输入核验与摘要](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-input-audit.local.verified.json) | 当前 Dockerfile 仍解析在线 APK、npm 和字体。复现入口须使用逐项校验的固定材料，平台 CI 宿主的 cloud-worker 检查另有 9 个 lockfile 缓存缺项。 |
| 租户构建输入 | Node Bookworm 和 Distroless 运行时已固定镜像摘要。锁文件在隔离来源保持同一 Git 字节，已从历史 OCI 验证提取所需的 RDS 公共 CA 原始字节和 SHA-256。Linux/x64/glibc 兼容 npm 清单 277 个唯一 tarball，已对 102 个本地对象核对 SRI。 [构建输入核验与清单](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-input-audit.local.verified.json) | 仍缺 175 个精确 tarball。复现入口使用同一 BuildKit 内置 Dockerfile 前端替代浮动 `docker/dockerfile:1.7`，以已验证 CA 字节替代在线 APT 和下载，变更后须核对镜像自检。 |

**待审范围和停止条件。** 合并补件只取 Buildx 的上述官方资产（含官方 CDN 跳转最多 2 次 GET）、Docker Hub 该 BuildKit amd64 清单及其唯一配置（同仓匿名 token、清单、配置及官方跳转最多 4 次 GET），以及回执中逐项列明的 npm tarball（租户 175 项、平台宿主 9 项，其中 1 项共用，合计 183 个唯一地址。同一 `registry.npmjs.org` 每地址最多一次 GET，校验锁文件 SRI）。总计上限 **189 次匿名 GET**。 [npm 请求及 SRI 白名单](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-npm-missing.allowlist.json)复用本地已校验 APK、字体和 CA。遇到不同摘要、额外缺包、重定向越界或既定上限用尽即停，记录缺项。随后仅做本地接线与断网输入校验。两仓需明确固定源码归档、同一锁输入、取自各自最终 Git 提交的 `SOURCE_DATE_EPOCH`、gzip 等级与 `rewrite-timestamp=true`，关闭跨运行构建缓存并在构建网络中拒绝浮动依赖。发布入口使用完全相同的输入锁。审批实际构建前须验证两个独立 GitHub runner 可取得相同的固定包和字体。本机缓存的存在不能证明 runner 已可取用。公开 GitHub 制品继续只留原始清单、扫描报告和必要回执。

**后续构建范围已测算，尚不可执行。** 完成输入门禁并锁定最终提交后，两仓 `main` 各至多一次普通快进和独立回读。按本轮封存路径推演，平台自动 `instance-release-checks / offline` 和 `platform-hosting-candidate / candidate` 两项，租户自动 `backend-ci / check`、`backend-ci / docker` 和 `backend-image-candidate / Build and self-check app` 三项，临时 PostgreSQL 服务为零。接线后的最终路径须复算这五项及公开制品。另在 `ubuntu-24.04` 手动各派发上述 OCI 候选两次，`oci_evidence=true`，固定 `buildkit_image`，各仅 attempt 1。平台 `.github/workflows/platform-hosting-candidate.yml` 每次最多 20 分钟，租户 `.github/workflows/backend-image-candidate.yml` 每次最多 25 分钟，手动合计最多 **4 个 job、90 runner 分钟**。先读回第一轮源码、工具、输入锁、镜像配置、自检和扫描，再允许同仓第二轮。两次须核对原始 OCI 清单字节、配置及所有按序压缩层摘要与大小，并要求各自实际复算 blob。出现不一致、门禁失败或产物缺失即停止该仓，保留证据，重试另审。两仓的源码推送和实际构建仍待最终 SHA 的准确批准。已有 `df67f029…` 的 Sandbox 例外不延用到新配置摘要。

**实际范围对照。** 本轮仅本地封存及读回、隔离测试、本地输入重算、官方公开说明及发布元数据核对。实际二进制和包下载、镜像构建、GitHub 仓库 API、源码推送、CI 派发、AWS 会话和调用、ECR、数据库、试装和真实领取均为零。

**批准边界（温尼伯 11 月 28 日）。** 用户批准本节一次性材料补齐及本地接线。取材最多 189 次匿名 GET，按列明的官方对象、摘要和停止条件。源码推送、实际镜像构建、CI 派发、AWS、ECR、数据库和试装仍待另批。

**当轮继续点（已执行）。** 按获准范围完成补件及两仓本地断网校验，结果见下。

<a id="t42-direct-ecr-oci-fixed-inputs-result"></a>

**历史记录。** 下文记录审批后重建方案当时的决定、核验和待批事项。现行发布方式见[保留首次扫描的原镜像](#t42-direct-ecr-preserve-scanned-image)。

**11 月 28 日固定输入补件回执（温尼伯）。** T4.2 **进行中**。10:28:52 至 10:29:04 CST 一次执行获准补件，实际 **189／189 次匿名 GET**。Buildx 2 次、BuildKit 4 次、npm 183 次。GitHub 官方资产与 Docker Hub 配置各有一次批准内的跳转。无重试或额外路径。独立复算了 Buildx、BuildKit 原始清单与配置、183 个 npm 包，全部通过 SHA-256 或锁文件 SRI。BuildKit 配置为 `sha256:04715b97f7210e7d3fa070701cc44fbd15b2bfceeecf060b2bbba8237c60a9fb`。 [实际请求回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-fetch.actual.json) · [有界请求日志](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-fetch.events.ndjson)

| 检查点 | 实际结果与证据 |
|---|---|
| 固定材料 | 平台材料清单 `56331df8f9ee49687f7804628b9f8c46878561520b1e5992594662188bca38cd`，1,205 个文件，包含签名 Alpine 索引和 APK、固定字体以及 musl npm 缓存。租户清单 `db4ad81135ab6d9be9cc5fc0df00da48540ff39929e826fd0bf2d40cde2ae67b`，555 个文件，包含已复算的 RDS 公共 CA 和 glibc npm 缓存。离线 npm 客户端读取并复验平台 585、租户 277 个 Tarball。43 个 Cloud Worker 宿主缓存条目独立留证，不进入成对构建材料。测试无网络尝试。 [材料清单回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-fixed-inputs/materials.local.verified.json) · [断网 npm 读回](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-fixed-inputs/materials-consumer.local.verified.json) |
| 平台复现入口 | 隔离候选 `c9bb49fa1703d342b62b7cc7827275fb09b19afa`，tree `8a5bff17afdbf16ce4d9847a01d0262da6064586`，9 个变更文件。手动入口使用已校验的 Buildx、与清单相符的 BuildKit 配置、锁定 APK／npm／字体。保留原自动 CI、默认 Web 自检及严格 OS 扫描。最终候选的 1,205 个文件通过输入门禁，平台与发布定向测试 70 项通过。既有无关回环测试曾被 Windows 沙箱拒绝，在本轮定向集范围之外。 [最终提交的输入回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-fixed-source/input-preflight/replay-inputs.json) · [定向离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-fixed-source/platform-and-publisher.offline.tap) [源码封存和 CI 投影](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-fixed-source/candidate.verified.json) · [本地核验](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-fixed-source/implementation.local.verified.json) |
| 租户复现入口 | 隔离候选 `9dd20ff70221c5d466dc095c010a108d6c8f6660`，tree `536f26505fe3b9490acc4b2d869954f756cdd79e`。手动入口使用同一 BuildKit 内置前端和完全固定的 npm／CA，原自动路径和严格扫描保留。最终候选 20 项隔离测试通过，实际 277 项 npm 内容和索引从本地固定材料验证通过。租户工作区已核对后写入 5 个复现相关路径，另一项原 CI 测试修复仍在封存候选内。 [最终提交的输入回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-final/verified-local-input-and-recipe/replay-inputs.json) [源码封存和 CI 投影](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-final/candidate.verified.json) · [本地定向测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-final/combined-offline.tap) |
| 复现与发布前门禁 | 两仓从最终 Git 提取源码归档与提交时间，要求 `linux/amd64`、gzip 6、重写时间、冷缓存、构建 RUN 断网。公开制品新增必要的 `replay-inputs.json`，其摘要绑定到已通过自检的同一配置。发布预检核对候选与受保护复现的输入回执原文，随后仍核对原始 OCI 清单、配置和全部有序层。11 项模拟测试通过，输入摘要、工具、输入与自检绑定、清单、配置或层不符均在模拟 AWS 会话前停止。 [发布门禁测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-publisher.offline.tap) |

**范围对照。** 实际联网限上述获批匿名 GET。工作完成后单独断网验证材料、源码和门禁。没有拉取 BuildKit 镜像层，也没有实际镜像构建、GitHub 仓库 API、推送、CI 派发、AWS 会话或调用、ECR、数据库、试装或真实领取。既有 Sandbox OpenSSL 例外继续绑定其历史配置。

**剩余项。** 两仓本地入口均要求固定的 `$RUNNER_TEMP/t42-replay-inputs`，输入清单摘要不符或目录缺失即停。当前 GitHub 托管 runner 无已获批的交付来源，无法直接读取本机材料。历史签名 APK 索引和已标准化字体没有核验过的固定远端来源。需要完成 runner 可重复取用同摘要的验证，再定实际源码快进和成对构建。最终源码路径本地投影仍为平台 2、租户 3 个自动作业，0 个临时 PostgreSQL 服务。后续手动复现上限仍为 4 个作业、90 runner 分钟，未实际派发。

**当轮继续点（历史）。** 锁定并核验 GitHub runner 可重复取得同摘要固定输入的交付方式，再按最终源码一次审批无 AWS 的成对构建。T4.2 保持**进行中**。

<a id="t42-direct-ecr-oci-carrier-local"></a>

**历史记录。** 下文记录审批后重建方案当时的决定、核验和待批事项。现行发布方式见[保留首次扫描的原镜像](#t42-direct-ecr-preserve-scanned-image)。

**11 月 28 日 runner 固定输入交付（温尼伯，本地验证）。** T4.2 **进行中**。复用已核定的文件清单，生成两份只含构建工具与固定依赖的 PAX `tar.gz`。每份用同一加载入口做两次独立本地读回，复验归档原始字节、角色、清单和逐文件 SHA-256。完整镜像、业务数据、Cloud Worker 备用缓存和凭据未进入这两份包。 [本地交付回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-carriers/delivery.local.verified.json)

| 输入包 | 精确大小 | 归档 SHA-256 | 本地读回 |
|---|---:|---|---:|
| 平台 | 239,137,057 字节 | `0c63bb4a756bb9d276d8c61fca5449783abc3c84d9c6541f191abc838cc13849` | 2／2，同一清单下 1,205 个材料文件 |
| 租户 | 43,814,002 字节 | `adc0e33e9cc7232bddbae4cf437c8e9d52e43f7d972ad00d888dc951f27ba267` | 2／2，同一清单下 555 个材料文件 |

**交付与验收入口。** 两仓使用字节相同的 JS 加载器。源码内固定经审批的 HTTPS 位置与归档摘要，手动输入只接受该配置的 SHA-256。加载器最多一次匿名 GET，要求精确路径和大小，不接受重定向、凭据或查询串，拒绝非公网 IPv4 解析。先复算归档再解包，拒绝额外文件、角色混用、链接与不符摘要。配置缺失或验收失败即停，现有工具和依赖校验紧随其后。同一入口供独立材料预检和后续 OCI 构建使用。 [加载器](../ops/releases/t42-replay-carrier.mjs) · [6 项离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-carrier.offline.tap)

材料预检与 OCI 构建互斥。两仓各自的 `ubuntu-24.04`、`linux/amd64` 托管预检限 `main`、attempt 1、每次 10 分钟，仅保留一份 `materials-preflight.json`，绑定仓库、运行号、源码、载体配置、归档和工具摘要，无构建与扫描步骤。自动 CI 投影仍是平台 2、租户 3 个作业，临时 PostgreSQL 服务为零。新预检只在手动选择时出现。

| 本地封存 | 结果 |
|---|---|
| 平台 | `35205108b0e97176fb294a2cdb00ba0182577985`，11 个变更路径，77 项隔离离线测试通过。既有回环测试曾被 Windows 沙箱拒绝，与交付预检无关。 [候选和 CI 投影](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-carrier-source/candidate.verified.json) · [测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-platform-carrier-source/platform-carrier-and-oci.offline.tap) |
| 租户 | `27c4d9900999d3e2995f3801e05b7f69bf904417`，22 项隔离离线测试通过，额外验证未配置载体时拒绝。共享加载器 SHA-256 与平台相同。已核对后应用到租户工作区的 5 个路径，Git 索引和引用保持原样。 [工作区应用回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-carrier/worktree-applied.verified.json) · [候选和 CI 投影](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-carrier/candidate.verified.json) · [测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-oci-replay-tenant-carrier/combined-offline.tap) |

**范围和剩余项。** 本轮只打包已获批材料、修改本地候选、离线测试和封存证据。公网请求、归档上传、源码推送、Actions 派发、镜像构建与扫描、AWS、ECR、连接数据库及试装均为零。历史 S3 只按已审领取和审计范围处理。现有证据未找到获批的可从 GitHub 托管 runner 访问的固定输入来源，两个生产载体配置均未登记，托管端读取尚未实证。

**首轮托管验收的待批边界。** 取得已有并获准使用的 HTTPS 基址后，核定两个含各自归档 SHA-256 的精确只读路径、一次性上载者、保留到期及删除责任、费用和准确时间窗。拟限两份对象各一次上载，然后每仓两个独立 GitHub 托管 `replay-materials` 首次运行，每次一个精确 GET，最多 **4 次输入 GET**，合计固定归档正文 **565,902,118 字节**，预检不构建、不扫描。现有远端基线尚无该预检入口，须在同一审批中列明含两个准确载体配置的最终源码快进。普通推送自动 CI 预计平台 2、租户 3 个作业，会按已有路径运行，其构建副作用单独列明。四份独立小回执一致后才审批手动成对 OCI 构建。若用户要求托管预检先于所有自动构建，需先确定独立的预检来源再锁推送范围。

**唯一下一步。** 确定一个获批的可撤回 HTTPS 来源，锁定两个精确对象和到期处置，提交首轮托管材料预检的准确范围。T4.2 保持**进行中**。

<a id="t42-direct-ecr-preserve-scanned-image"></a>

**历史记录。** 当前执行以[本人下载和查看](#t42-github-image-user-download)为准。

#### T4.2 保留首次扫描的原镜像，获批后直发 ECR（2026-11-28，温尼伯）

**决定依据。** 用户明确要求“第一次扫描的原镜像，获批后直接推送”。平台和租户各自从固定源码构建候选，对该次原始产物运行自检与扫描，并在审批期间保留同一份完整镜像。用户本人按该镜像摘要批准受保护的 GitHub environment 后，发布作业取回并直接推送首次扫描的原字节。每个获批候选的发布路径只使用产生该候选的那次构建。

| 追溯环节 | 应保留的可核验证据 |
|---|---|
| 首次构建、扫描 | 各仓提交、GitHub 工作流 run／attempt、原始单平台 OCI 清单及 SHA-256、配置摘要、有序压缩层的摘要、大小及媒体类型、自检和扫描报告摘要。若扫描入口使用 Docker 导入版，用配置及有序 DiffID 把扫描对象绑定到原始 OCI。 |
| 原镜像保管与批准 | 原件保管位置和不可变的对象标识、原件清单摘要、包装的 SHA-256 及大小（如使用包装）、保留截止、访问身份及到期处置。批准记录绑定各仓首次扫描的摘要、自检和扫描证据、受保护的 environment。公开 GitHub 制品限扫描报告、原始清单和必要回执。 |
| 原样发布与独立回读 | 发布前复核原始清单、配置和全部压缩层的尺寸与摘要，核对来源、扫描、自检及批准的一致性。先推平台，由独立只读身份读回原始清单并复算摘要通过后，再推租户并同样回读。保留已批准的目的仓库、发布及回读的运行编号和结果、确认的 `仓库@sha256:摘要` 及保管对象的到期处置回执。 |

**停止条件。** 原件缺失、过期或读取不完整，或对照发现来源、摘要、扫描门禁或批准不符，在取得 AWS 发布会话及领取前停止。若需要产生另一个候选，重新进行构建、扫描和审批。旧 Sandbox 漏洞例外仍以原绑定的配置摘要追溯。单侧发布已确认时，依现有领取及独立回读规则记录，按事实续办。

**旧方案可追溯。** [成对复现与字节核定](#t42-direct-ecr-oci-byte-continuity) · [原 OCI 接入和测试](#t42-direct-ecr-oci-local-implementation) · [189 次固定输入取材回执](#t42-direct-ecr-oci-fixed-inputs-result) · [原固定构建材料包及托管预检](#t42-direct-ecr-oci-carrier-local)。封存候选、测试及实际请求留在原记录，成对构建、四次托管材料预检及其可撤回 HTTPS 来源退出当前待办。旧 S3 镜像归档的实际清理仍见[原回执](#t42-shared-trial-ecr-archive-only)。

**本轮实际范围和状态。** 只登记用户决定，并同步执行手册、主线、总方案、直发变更及 CI 变更文档。源码／工作流改动、联网、上传、推送、CI 派发、实际构建或扫描、AWS／ECR 调用及试装均为零。原镜像的安全保管与交接方式待核定，既有领取及审计记录按原用途保留。T4.2 **进行中**。

**当轮继续点（已做本地核定）。** 核定首次已扫描镜像的私有保管与原字节交接见[下方回执](#t42-direct-ecr-first-scanned-custody)。实际上传、云权限变更、发布和试装按各自准确范围另批。[直发路径与验收表](saas-first-open-direct-ecr-change.md)

<a id="t42-direct-ecr-first-scanned-custody"></a>

**历史记录。** 当前执行以[本人下载和查看](#t42-github-image-user-download)为准。

#### T4.2 首扫原镜像的私有保管与交接候选（2026-11-28，温尼伯）

**核定结果。** 现有本地回执未确认可供新首扫原件使用的私有载体。两座公开源码仓仅保留小证据，旧同仓交接入口的 ZIP 上限 65,536 字节。历史只读凭据的核验只覆盖原仓和原端点。旧 S3 镜像归档已清空，既有 S3 领取和审计范围继续按原批准。 [公开仓交接回执](#t42-shared-trial-ecr-hosted-carrier) · [旧归档执行及清理](#t42-shared-trial-ecr-archive-only) · [历史只读凭据核验](aws-instance-release-d2-6-pat-verified-20261114.json)

**唯一候选。** 使用一个专用 GitHub 私有仓的 Actions 制品保管。两座公开仓的日常 CI 按原职责运行。用于发布的候选分别在两个私有作业中按已审的公开源码 SHA 构建、自检和扫描一次，保存在同一作业产出的完整 OCI 原件。构建和扫描仅用本仓最低权限及 Actions 自带上传能力，AWS 会话和跨仓写入均为零。完整镜像留在私有仓运行中。公开端审批及 ECR 独立读取沿用平台仓 `techlong-sandbox-deploy` 和 `techlong-sandbox-ecr-read` 的保护位置，当前角色和工作流的准确可用性仍按实际发布另审。GitHub 的保护规则会在作业取得 runner 前执行，因此独立批准后的发布作业需要私有存储。 [GitHub environment 规则](https://docs.github.com/en/actions/concepts/workflows-and-actions/deployment-environments) · [制品访问规则](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)

| 项目 | 候选范围与停止条件 |
|---|---|
| 写入 | 私有仓的固定 `main` 手动作业按真实私有仓 ID、工作流提交、run／attempt 及原公共源码 SHA 绑定。正式阶段每仓一个原件，`upload-artifact` 按制品 ID 绑定，禁止覆盖，建议 `retention-days: 1`。制品记录外层 ZIP SHA-256、大小、内层归档 SHA-256、原始 OCI 清单／配置／有序层及扫描、自检。扫描门禁失败时无可发布原件，旧 Sandbox 例外按原摘要。 [Actions 上传和保留选项](https://github.com/actions/upload-artifact#usage) |
| 读取与发布 | 受保护平台发布作业经用户批准，用只安装到这一个私有仓且限 `Actions: read`（及固有 Metadata 只读）的 GitHub App 安装令牌读取精准制品 ID。核 repo/run/配置/时间、ZIP 摘要与大小及唯一归档成员，复算原始 OCI 清单、配置和按序压缩层，并绑定原扫描和批准。仅限定一次 GitHub 下载重定向，凭据仅送 GitHub API，日志与回执省略令牌和签名 URL。验证后再请求 AWS OIDC 会话并领取，现有历史发布入口会提前取 OIDC，不能直接用来做这条路径。ECR 先平台发布及独立回读，再处理租户。 [制品 REST](https://docs.github.com/en/rest/actions/artifacts#download-an-artifact) · [GitHub App 安装令牌](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) · [历史入口顺序](../.github/workflows/t42-ecr-hosted-publisher-job.yml) |
| 保留与清理 | 建议读取门禁取 GitHub `expires_at` 与上传后 24 小时的较早者。发布及独立回读收尾、拒绝或到期时，由另批具删除权限的操作者按确切制品 ID 清理并核对结果。发布读取身份只读。记录实际过期和删除结果，删除异常保持待处理。 [制品删除权限](https://docs.github.com/en/rest/actions/artifacts#delete-an-artifact) |
| 费用 | 历史平台和租户归档复算合计 378,564,677 字节，仅供估量。真实原件大小须首次构建后按实记录。私有仓 Actions 计算和存储计入账单配额，先核对目标账单主体及剩余额度。建议小样预检每个作业最多 10 分钟，超额收费留待批准。 [GitHub Actions 计费](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |

**实现差异。** 现有 OCI 留证器把源码仓和运行仓视为同一公开仓。后续需明确绑定私有运行仓及工作流身份、对应公开源码 repo 和提交，复用自检、扫描和原字节传输。现有 65,536 字节回执下载器和重建专用比较入口各只对应原用途。 [OCI 留证入口](../ops/releases/first-open-ecr-oci-evidence.mjs) · [原样推送／读回](../ops/releases/first-open-ecr-raw-transfer.mjs)

**本轮本地证据。** 用现有封存读取器复验两份历史本地归档，平台 7 层、租户 39 层、两份配置及原始清单均通过，临时副本已清理。现有发布前拦截及原样传输 19 项模拟测试通过。另准备一份 894 字节合成 OCI 归档，SHA-256 `147309423b0158293e57844290c7900bb68f79d043d73e0aa54173c81fb82028`，本地复验原始清单、配置和层相同。历史证据和模拟测试均未验证新的私有仓、跨仓授权或实际首扫产物。 [历史字节复算](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-first-scanned-original.local.verified.json) · [19 项离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-first-scanned-transfer.offline.tap) · [合成探针回执](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-first-scan-custody-probe.local.json)

**待批的小样边界。** 确认一个已有的专用私有仓名或取得新建授权后，锁定仓库及 GitHub App 安装 ID、两个固定工作流提交、人工门禁和删除身份。只拟执行一次私有上传和一次受保护跨仓读取，同一份上述合成归档。读方限一个 GitHub App 安装令牌、一次精确制品元数据 GET、一次精确 ZIP GET、一个获批重定向。收尾按同一制品 ID 一次删除并独立回读一次。本轮未批准真实镜像、源码推送、Actions 派发、GitHub 权限变更、ECR 或 AWS。新载体不是历史 S3 归档恢复。

**范围、状态及唯一下一步。** 已完成本地核定、离线测试和官方公开文档核对。GitHub 账户读取或写入、实际上传、实际 CI、镜像构建或扫描、AWS／ECR 调用及试装均为零。T4.2 **进行中**。确认专用 GitHub 私有仓及只读身份，按上述边界提交一次合成保管、跨仓取回和清理验收。

<a id="t42-github-image-user-download"></a>

**历史记录。** 本轮另接入了[分支触发的 ECR 发布](#t42-github-configurable-branch-ecr)，下方自助下载路径可单独使用。

#### T4.2 GitHub 生成镜像后由用户本人下载和查看（2026-11-28，温尼伯）

**用户决定。** GitHub Actions 各生成一份 SaaS 平台镜像和一份租户后端镜像，交付给用户本人自行下载和查看。助手无需核对镜像或报告。当前流程止于本人查看，后续 ECR 推送、安装或继续推进由用户另行指示。

**追溯。** [首次扫描原镜像直发决定](#t42-direct-ecr-preserve-scanned-image)和[专用 GitHub 私有仓保管候选](#t42-direct-ecr-first-scanned-custody)保留历史。私人保管、跨仓小样、助手验收及自动发布已退出当前待办。

**本轮范围。** 仅更新流程与当前继续点。未改 GitHub 工作流或扩大制品访问范围，未触发构建或发布。镜像产出及下载本轮均未执行。T4.2 仍为**进行中**。

<a id="t42-github-image-user-download-implementation"></a>

#### T4.2 两仓镜像自助下载入口本地实现（2026-11-28，温尼伯）

**本轮实现。** SaaS 平台新增 `platform-image-download.yml`，租户后端新增 `backend-image-download.yml`。两者均由仓库所有者从 `main` 手动启动，从各自该次固定 Git 提交构建一份 `linux/amd64` 镜像。构建产物通过 `docker save` 流式压缩和加密后交给本人下载，两仓各提供一份 `.tar.gz.enc`，配置保留 3 天。两仓公开，手动入口只上传密文。用户本机保管私钥，GitHub 只接收公钥。这一路径止于下载，助手验收、私有仓交接及自动 ECR 发布均退出该步骤。 [平台工作流](../.github/workflows/platform-image-download.yml) · [租户工作流封存](../outputs/t42-sandbox-release-rehearsal-20261127/standalone-tenant-image-download/candidate.verified.json) · [租户工作区回执](../outputs/t42-sandbox-release-rehearsal-20261127/standalone-tenant-image-download/worktree-applied.verified.json) · [下载工具](../.github/scripts/github-image-download.mjs)

**验证范围。** 四项本地合成归档用例覆盖加解密往返、错误密钥或修改密文时无解密产物、空数据和非法公钥拒绝、既有文件保护。平台的本轮流程文件不匹配现有自动推送作业，租户源码若推送会命中原有 `Backend CI` 的 `check` 和 `docker` 两个作业。新增下载入口仅手动运行。此处离线检查验证的是下载能力，无真实镜像内容检查。 [本地测试](../outputs/t42-sandbox-release-rehearsal-20261127/github-image-download.offline.tap)

**范围与继续点。** 两仓本地代码和文档已更新。实际源码推送、GitHub Actions 派发、镜像构建、上传、下载、AWS 和 ECR 操作均为零。T4.2 **进行中**。实际触发前须先按用户确认的源码范围推送工作流，随后由用户本人手动生成、下载和查看。 [下载步骤](saas-first-open-direct-ecr-change.md#t42-self-download-instructions)

<a id="t42-github-configurable-branch-ecr"></a>

#### T4.2 由可配置的 GitHub 分支触发 ECR 发布（2026-11-28，温尼伯）

**本轮变更。** 用户要求 GitHub 自动推送 ECR，并可配置发布分支，当前选择 `main`。平台、租户各新增一个独立工作流，读取各自的仓库级 `ECR_RELEASE_BRANCH`，未设置或为空时使用 `main`。GitHub 可在其他分支推送时显示跳过的任务，实际发布作业只接受与配置逐字相同的分支和确切推送提交。已实现的手动加密下载入口仍可按需要单独使用。

| 仓库 | 新工作流 | 固定目标 |
|---|---|---|
| SaaS 平台 | `.github/workflows/platform-ecr-release.yml` | `techlong-sandbox-platform-web` |
| 租户后端 | `.github/workflows/backend-ecr-release.yml` | `techlong-sandbox-speedfeast` |

**执行方式。** 两仓各使用专用 GitHub environment `techlong-sandbox-ecr-publish`，保留用户本人审批，避免与原共享部署环境的分支配置耦合。审批在同一发布作业启动前完成。作业验证本次 GitHub 审批记录的用户和环境，随后从确切 Git 提交构建一次并应用原 HIGH／CRITICAL OS 门禁。扫描通过后才调用 OIDC 获取 900 秒会话，使用固定 ECR 账号 `402010193138`、区域 `ca-central-1` 和对应单仓策略。推送时使用该次扫描的 Docker 镜像 ID，标签为 `sha-<完整提交>-<运行号>`。同一作业按该标签回读 ECR 清单，复算清单摘要并核对配置摘要。这是标准 Docker 推送后的身份核对，清单摘要以 ECR 回读为准。 [GitHub 审批记录](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run) · [AWS 推送权限](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-push-iam.html) · [ECR 清单读回](https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_BatchGetImage.html)

**启用条件。** 目前两个新 environment 及其 IAM 信任没有实际核定。每仓须设置本人为 required reviewer，限制允许发布的分支，关闭管理员绕过。将环境变量 `ECR_RELEASE_ROLE_ARN` 绑定到经批准的同账号单仓角色。切换分支时，仓库级 `ECR_RELEASE_BRANCH`、environment 允许的分支和获准角色的来源范围须一致，所选分支须包含相同受审工作流。旧角色信任及锁定状态不能直接作为新入口授权。源码首次推送若落在选中分支，就可能排入本人审批。 [配置仓库变量](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables#creating-configuration-variables-for-a-repository) · [部署 environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

**离线证据与范围。** 六项共用检查通过，覆盖 `main` 默认、自选分支、同名不同大小写、删除与重跑、错误身份及审批、同一镜像的模拟 ECR 清单回读。平台另外通过 16 项现有扫描和工作流回归，租户通过 4 项扫描门禁测试。两仓工作流独立放置，沿用已实现的手动下载和原自动候选。未改 GitHub 设置、推送源码、触发实际构建或发布，AWS 调用为零。 [平台发布工作流](../.github/workflows/platform-ecr-release.yml) · [共用离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-release.offline.tap) · [租户候选](../outputs/t42-sandbox-release-rehearsal-20261127/standalone-tenant-ecr-release/candidate.verified.json) · [租户工作区核验](../outputs/t42-sandbox-release-rehearsal-20261127/standalone-tenant-ecr-release/worktree-applied.verified.json)

**当轮继续点（已做本地核定）。** 结果见[集中预检范围](#t42-github-ecr-enable-readonly)。T4.2 **进行中**，首个真实构建和发布待另批。

<a id="t42-github-ecr-enable-readonly"></a>

#### T4.2 两仓 `main` 发布启用前的集中只读审批（2026-11-28，温尼伯）

**本轮结果。** 已封存两仓 ECR 工作流源码、拟启用的审批环境和单仓权限。分支仍为 `main`。现有本地工作区未随候选扩大。正式快进以新一轮实际读回的远端父提交为准，每仓至多选一个候选。

| 仓库 | 精确来源与条件候选 | 选中 `main` 后预计的首轮作业 |
|---|---|---|
| SaaS 平台 | `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd` → `cc6f82a7eb8c3a95c766aa117532a91177b8fa87`。仅新增发布工作流、共用脚本及测试 3 项。 [封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-release-platform-source/candidate.verified.json) · [离线检查](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-release-platform-source/offline-checks.verified.json) | 新 `publish` 一项，待本人审批。 |
| 租户后端 | 若远端为本地已观察的 `ae6c2a529ecb01640a38942f116d13e9937282e6`，选 `45c057c0933f590c3407408aac6cc9b5266166cc`。若仍为上次独立观察的 `874c057508decf1f3116b0beaf9eab92c62349c0`，选同两文件、无 `.gitignore` 差异的 `63c45ff988deacee05cab87f0da59b45ddba47d9`。其他远端提交停在事实漂移。 [原候选](../outputs/t42-sandbox-release-rehearsal-20261127/standalone-tenant-ecr-release/candidate.verified.json) · [后备候选](../outputs/t42-sandbox-release-rehearsal-20261127/standalone-tenant-ecr-release-fallback/candidate.verified.json) | 原 `check`、`docker` 两项和新 `release` 一项。新发布作业待本人审批。 |

**拟启用的准确边界。** 两仓单独使用 `techlong-sandbox-ecr-publish`，允许精确 `main`，本人 ID `14145707` 审批，禁用管理员绕过。为允许同一用户审批自己发起的发布，`prevent_self_review` 候选为 `false`。仓库级 `ECR_RELEASE_BRANCH` 缺失或为空时使用 `main`，无需额外写变量。`ECR_RELEASE_ROLE_ARN` 只配置在对应的新 environment。新角色候选为 `TechlongSandboxT42PlatformEcrPublisherRole` 和 `TechlongSandboxT42TenantEcrPublisherRole`，仅能获取 `ca-central-1` 的 registry 登录授权并推送及回读各自的 `techlong-sandbox-platform-web` 或 `techlong-sandbox-speedfeast`。会话请求为 900 秒。角色信任候选使用确切 OIDC provider、`aud`、各仓实际 `sub`、仓库与所有者 ID、环境、`refs/heads/main` 和工作流名称。`sub` 仍待核实。工作流名称条件和受审源码各自绑定，AWS 信任候选不将名称称为代码 SHA。 [GitHub 环境配置](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) · [GitHub OIDC subject](https://docs.github.com/en/actions/reference/security/oidc) · [AWS GitHub OIDC 条件键](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html)

**只读批准范围（执行前记录）。** 本批获准在确认登录后使用一次最长 **12 分钟**的窗口，GitHub 最多 **17 次 GET**，AWS 最多 **9 次只读或权限模拟**。GitHub 只确认登录身份、两仓身份与固定 `main`、两个变量、专用 environment 的实际规则及 OIDC 配置。已存在的 environment 才读其分支策略和环境变量。AWS 限固定 Sandbox 执行身份、既有 GitHub OIDC provider、两个候选 IAM 角色和两座 ECR 仓及其策略。仅在固定身份和角色空缺查实后才进行一次候选角色权限模拟，结果仅供对照。签名令牌、Secrets、制品、日志及其他账号和资源均不在查询范围。遇漂移、权限不明或未证明的 404 停止受影响的点，保持其余独立查询在已批上限内。若环境 GET 无法证明管理员不能绕过，保留待验证。  [只读清单](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-readonly.pending.json) · SHA-256 `cd5563057bc32e33160b087cadaf5d7adf17de4a47e02294eec4874777dfebef` · [OIDC 元数据接口](https://docs.github.com/en/rest/actions/oidc)

**之后的写入另批。** 确认事实相符后，先设置并回读两个专用审批环境，再按精确范围准备两个初始锁定角色和单仓策略。角色 ARN、环境与分支限制已核验后，才审核开启对应信任与两仓普通快进。新角色、环境或源仅按证明创建／变更的精确对象撤回，实际 ECR 发布仍由用户在 GitHub environment 本人批准。此段登记时只完成本地封存、证据对照和公开文档查阅；之后的实际只读结果见下方。

**2026-11-28（温尼伯）批准及本机核验。** 用户批准上述 SHA-256 的集中只读范围。温尼伯 **13:57:56 CST**（Windows 当时显示 **14:57:56 UTC−05:00**）查实本机保存的 `techlong-sandbox-user` 会话到期于同日 **07:47:05 CST**。在原生 Windows 凭据库找到指定 GitHub 登录，尚未向 GitHub 确认远端身份。最长 12 分钟的单批窗口尚未启动。GitHub GET **0／17**，AWS **0／9**。GitHub 写入、Git 推送、OIDC 签发、CI 构建、ECR 发布、AWS 写入、数据库连接和部署均为 **0**。 [本机核验回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-readonly.local-check.json)

**离线复核。** 已复算原批准清单、平台及两份租户候选封存摘要。平台候选只新增三条路径，两份租户候选各只新增两条路径。新增应批只读执行入口，模拟验证审批清单摘要、两边错误身份时停止、环境 404 跳过子查询、分页停止、租户后备父提交绑定和两角色明确不存在才执行 IAM 模拟。此证据不包含实际 GitHub／AWS 响应。 [只读执行入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-ecr-branch-enable-readonly.mjs)

**2026-11-28（温尼伯）集中只读实跑。** 用户刷新登录后于 **14:41:18.446 CST** 开窗，**14:41:21.707 CST** 收尾，批准硬截止为 **14:53:18.446 CST**。固定 GitHub 所有者及 AWS Sandbox 操作员身份均确认。GitHub GET **13／17**，AWS **9／9**，其中 IAM 模拟 1 次。无补发或分页。此次批准已消费。GitHub 和 AWS 写入、Git 推送、OIDC 令牌签发、CI、构建、ECR 发布、数据库连接和安装均为 **0**。 [去敏实跑回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-readonly.result.json) · SHA-256 `794f149572d8f48edfa20d7db4576641b43d6fd5b8a2a2c25b06aa3c5d26ee37` · [逐次请求记录](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-readonly.events.ndjson)

| 检查项 | 已确认 | 影响启用的缺项 |
|---|---|---|
| 平台源码 | 实际 `main` 为 `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd`，选封存候选 `cc6f82a7eb8c3a95c766aa117532a91177b8fa87`。 | 源码快进前仍按实际 `main` 再绑定，快进另批。 |
| 租户源码 | 实际 `main` 为 `ae6c2a529ecb01640a38942f116d13e9937282e6`，选封存候选 `45c057c0933f590c3407408aac6cc9b5266166cc`。本次后备来源条件未触发。 | 源码快进前仍按实际 `main` 再绑定，快进另批。 |
| GitHub 两仓设置 | 两仓各有 3 项 GET 返回 404，分别为仓库级 `ECR_RELEASE_BRANCH`、仓库级 `ECR_RELEASE_ROLE_ARN` 和 `techlong-sandbox-ecr-publish`。按先决条件跳过两仓共 4 项环境子查询。 | 404 的读取权限或对象缺失待证。使用仓库所有者的设置视图一次核对两仓的 Actions Variables 与 Environments。若环境已存在，核实归属、唯一审核人 ID `14145707`、允许本人审批、禁止管理员绕过、仅精确 `main`、无标签规则，以及环境级对应角色 ARN。若证实空缺，获批创建后回读同组设置。 |
| AWS OIDC 与 ECR | 既有 GitHub provider 和唯一 `sts.amazonaws.com` audience 匹配。两仓 OIDC 设置均为 `use_default: true`。两座目标 ECR 匹配既定 ARN，均为 `IMMUTABLE`、标签例外 0、`AES256`，两条指定仓策略均由 AWS 明确返回不存在。 | 两个专用环境的实际签发 `sub` 及精确工作流来源仍待证明。等价性和 AWS 条件可用性须先核定，再开启角色信任。 |
| AWS 角色与操作员 | 两个拟建角色均由 IAM 明确返回 `NoSuchEntityException`。操作员对两个角色的 6 项指定动作共 12 个模拟结果均为 `allowed`，无缺失上下文或截断。 | 模拟用于审批判断，真实环境下的权限效力视实际执行。IAM 变更另批。 |

**后续启用边界。** 保持原顺序。先核定并按另批范围配置、回读两个专用 GitHub 审批环境和仅环境级的角色变量。可在同一份启用审批中列两个精确名称的初始锁定角色、各自的 `T42MainEcrPublisher` 单仓内联权限及独立回读，以两环境通过核验为执行前提。信任只在精确 OIDC 绑定证据齐备后按另批范围开启。两仓各一次普通快进以当时确认的同一父提交为条件。第一次发布作业由用户在 GitHub environment 本人批准。环境、角色或源码范围的失败处理仅涉及该次已证明变更的对象。

**当轮收尾。** 集中预检之后的 GitHub 读取独立执行。结果及准确启用配置见[两仓补证与待批清单](#t42-github-ecr-enable-locked-review)。

<a id="t42-github-ecr-enable-locked-review"></a>

#### T4.2 两仓 GitHub 设置补证与锁定配置待批（2026-11-28，温尼伯）

**实际动作与范围。** 原浏览器核验因 Windows 浏览器控制无法确认网址而结束。按用户指示切换到现有 `veinyyxy` 登录的只读 GitHub API。温尼伯 **14:58:37.486–14:58:39.179 CST** 共 **9 次 GET**，全部 200。核实登录及两仓 ID 和管理员权限，随后读取两仓完整 Actions 变量列表、完整环境列表及 OIDC 配置。各列表可见总数与实际条数一致，无后续页。GitHub 配置写入、Git 推送、AWS 请求、OIDC 令牌签发、CI、构建、ECR 发布及安装为 **0**。仅保留目标对象的去敏投影。 [本轮 API 回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-github-owner-read.result.json) · SHA-256 `35d053eaee337591cb391b9314b18c89f49b7b239d7133046615df3df65e8766`

| 仓库 | 上轮的三项 404 | 实际 OIDC 设置及按环境推导的准确 subject |
|---|---|---|
| 平台 `TechlongSoftware`（ID `1323312747`） | 仓库级 `ECR_RELEASE_BRANCH`、`ECR_RELEASE_ROLE_ARN` 均缺失。环境列表有 2 项，目标 `techlong-sandbox-ecr-publish` 缺失。 | 默认、不可变格式。预期 `repo:veinyyxy@14145707/TechlongSoftware@1323312747:environment:techlong-sandbox-ecr-publish`。 |
| 租户 `SpeedFeast_Backend_main`（ID `1064124445`） | 两个同名仓库变量均缺失。环境列表有 1 项，目标 `techlong-sandbox-ecr-publish` 缺失。 | 默认、旧式格式。预期 `repo:veinyyxy/SpeedFeast_Backend_main:environment:techlong-sandbox-ecr-publish`。 |

**OIDC 绑定证据。** API 分别给出实际 `use_immutable_subject=true/false` 和对应 `sub_claim_prefix`。结合 GitHub 默认环境 subject 规则推导上表两个精确值。两仓的后续信任候选均为固定 provider 与 `sts.amazonaws.com` audience，匹配各自精确 `sub`、仓库 ID、所有者 ID `14145707`、`refs/heads/main`、专用环境和各自工作流名称。租户虽用旧式 `sub`，候选仍以不可变仓库 ID 和所有者 ID 同时限制。平台和租户工作流名称分别为 `Platform branch release to ECR` 和 `Release tenant image to ECR`。工作流文件及封存提交另由 GitHub 源码和审批绑定，AWS 的工作流名称条件无法固定文件或提交。 [GitHub 默认 subject 规则](https://docs.github.com/en/actions/reference/security/oidc#example-subject-claims) · [AWS STS 条件键](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html)

**本次提交审批的准确配置范围。** 待批 SHA-256 `070136307b24335a0f35aaf39a100db988c4ea1b49316461c940288057fd777b`。温尼伯时区最长 12 分钟，以该摘要明确获批且两端登录就绪为开窗条件。上限 GitHub **19 读／6 写**、AWS **16 读／4 写**。逐项参数、前置条件与回读已核算，部分失败或响应不明按最后确认的状态停步。 [准确配置清单](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-locked-setup.pending.json)

1. 以既有两端执行身份复查各自的精确对象和平台 `241c4baa…`、租户 `ae6c2a52…` 两个基线。原状态漂移就停。两仓分别新建 `techlong-sandbox-ecr-publish`，只允许精确 `main` 分支、无标签规则，唯一审批人为本人 `14145707`，允许本人审批、关闭管理员绕过。分别用独立 GET 回读，记录环境 ID 和分支规则 ID。禁止管理员绕过未能明确回读时，停在该环境，不创建角色。两个仓库级变量保留缺失，发布分支沿用默认 `main`。
2. 两环境回读通过后，Sandbox 账号 `402010193138` 才各创建一个显式拒绝 GitHub OIDC 承担的锁定角色。平台 `TechlongSandboxT42PlatformEcrPublisherRole` 只对应 `techlong-sandbox-platform-web`，租户 `TechlongSandboxT42TenantEcrPublisherRole` 只对应 `techlong-sandbox-speedfeast`。每个角色只有一条 `T42MainEcrPublisher` 内联策略，限 `ca-central-1` 的 registry 登录授权与对应仓的层上传、manifest 提交及回读。独立核对角色 ID、信任、准确策略及零托管策略。
3. 确认角色仍锁定且环境级变量缺失后，各创建并独立回读一个 `ECR_RELEASE_ROLE_ARN`，准确值是各自角色 ARN。部分成功先保留锁定和事实回执。任何撤回另批，范围只限本批回读归属明确的新增对象和规则。工作流若已引用某环境，保留其保护配置。

**剩余项。** 两个专用环境当前还未创建，本轮无法实测它们的签名声明。上表是从实时设置可复算的预期值。开启 Allow 信任仍须取得对应新环境的实际签发及来源证据并另审。两仓源码快进、OIDC 令牌请求、实建和 ECR 发布均未纳入本次配置审批。首个发布须由用户本人在 GitHub environment 批准。

**2026-11-28（温尼伯）范围获批。** 用户批准上述唯一清单。初查时 AWS 会话到期于 **14:55:44 CST**，当时没有开窗。用户随后回复已刷新，**15:06:31 CST** 本机核验新会话可用，到期 **15:21:07 CST**。GitHub 本机凭据可用，远端操作员将通过清单首个 GET 再核。该本机核验 GitHub、AWS 远端请求均为 **0**。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-locked-setup.approved.json)

**2026-11-28（温尼伯）锁定配置实跑完成。** 开窗 **15:09:31.934 CST**，收尾 **15:09:42.347 CST**。因本机会话到期，实际硬截止为 **15:21:06.000 CST**，窗口小于批准的 12 分钟上限。批准清单已消费。GitHub **19 读／6 写**，AWS **16 读／4 写**，全部在该清单内验收通过，无重试、重定向或分页。GitHub 写入各为两个环境、两条分支规则和两个环境变量。AWS 写入为两次 `CreateRole` 和两次 `PutRolePolicy`。源码推送、OIDC 签发、开通信任、构建、ECR 镜像写入、连库和安装均为 **0**。 [实跑回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-locked-setup.result.json) · SHA-256 `8a4727bf09d0143e15b9423b9b577eea7732ff7df29b1a0b25fb10dbb4d71534` · [逐次记录](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-enable-locked-setup.events.ndjson)

| 仓库 | 实际审批环境与规则 | 实际锁定角色及变量回读 |
|---|---|---|
| `TechlongSoftware` | 环境 ID `28875929644`，分支规则 ID `68668833`，唯一 `main` 分支、零标签规则。 | `TechlongSandboxT42PlatformEcrPublisherRole`，RoleId `AROAV3GNMXTZLJDF3DYIR`。显式拒绝 GitHub OIDC 承担，唯一内联策略限 `techlong-sandbox-platform-web`，环境级 `ECR_RELEASE_ROLE_ARN` 回读匹配。 |
| `SpeedFeast_Backend_main` | 环境 ID `28875930889`，分支规则 ID `68668834`，唯一 `main` 分支、零标签规则。 | `TechlongSandboxT42TenantEcrPublisherRole`，RoleId `AROAV3GNMXTZL7WCDSR4M`。显式拒绝 GitHub OIDC 承担，唯一内联策略限 `techlong-sandbox-speedfeast`，环境级 `ECR_RELEASE_ROLE_ARN` 回读匹配。 |

**回读与验证。** 两个环境均确认唯一审批人为本人 `14145707`，允许本人审批、禁用管理员绕过。两个角色均为零托管策略，角色路径与会话上限符合清单，配置独立回读通过。两边仓库级变量继续缺失。开窗前离线验证通过 4 项，覆盖完整顺序与计数、已有环境时零写、绕过保护缺证时零 IAM 写，以及 IAM 写响应不明时零变量绑定。 [执行入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-ecr-branch-enable-locked-setup.mjs) · [断网用例](../outputs/t42-sandbox-release-rehearsal-20261127/test-ecr-branch-enable-locked-setup.mjs)

**剩余项。** 两仓 OIDC 预期 subject 已固定，专用环境下实际签发声明及精确工作流来源仍待取证。角色保持显式拒绝。开启 trust、两仓源码快进和真实发布均须分别满足原先决条件，首次 GitHub environment 继续由用户本人审批。撤回获批后仅处理本回执证明新建的角色、变量与环境规则。

**本检查点收尾。** 实装环境与角色已经作为下个检查点的固定对象。 [两仓 OIDC 取证与信任审批](#t42-github-ecr-oidc-enable-review)

<a id="t42-github-ecr-oidc-enable-review"></a>

#### T4.2 两仓首次 OIDC 取证与条件式信任启用待批（2026-11-28，温尼伯）

**实际核定。** 原封存的两个 ECR 工作流只有普通推送发布路径，即使角色已锁定，审批后也会进入构建和扫描，无法先取得所需签发证据。为保持同一工作流和真实 push 事件，本地新封候选只在各自指定父提交第一次普通快进到 `main` 时进入 OIDC 取证。复用同一受保护作业、唯一环境审批和固定 checkout。此次取证模式跳过四个平台发布步骤和三个租户发布步骤。后续普通推送仍按已配置分支触发原有构建、扫描与 ECR 直发。旧候选、现有工作区和远端引用均保留。

| 仓库 | 拟首次普通快进 | 本地推算的云端作业 |
|---|---|---|
| 平台 | `241c4baa2cd72bfd6b7ef93ca9c03bdf2e73e7bd` → `813bde87fb1c3f9887bd83cce19339d77ed0fb2c` | `platform-ecr-release / publish` 待本人审批，审批后只运行 OIDC 取证。 |
| 租户 | `ae6c2a529ecb01640a38942f116d13e9937282e6` → `a062a4d552ea76b8b24b09ab948954f69a4f8ef2` | 既有 `backend-ci / check`、`backend-ci / docker` 自动触发，后者运行常规镜像构建。 `backend-ecr-release / release` 待本人审批，审批后只运行 OIDC 取证。 |

**离线证据。** 两个完整候选包均隔离导入，核对唯一父提交、具体文件、内容摘要、首推工作流和服务。平台相对 `main` 变更 4 路径，租户 3 路径。两个首推均推算临时 PostgreSQL 服务为 0。11 项 OIDC 合成签名测试、8 个 Bash 分支用例通过。GitHub 账号请求、源码推送、工作流执行、真实 OIDC 令牌、AWS 调用、构建、ECR 推送和数据库连接为 **0**。 [候选封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-proof-source/candidate.verified.json) · [OIDC 离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-ecr-branch-oidc-proof.mjs)

**合并待批范围。** 待批 SHA-256 `7f5a62f8cf16efcb7adddc623989f5e1d1a91c255f1182c8bbe8819dc1facfa5`。按实装平台环境 ID `28875929644`、租户环境 ID `28875930889`，平台和租户 RoleId `AROAV3GNMXTZLJDF3DYIR`、`AROAV3GNMXTZL7WCDSR4M` 以及两个既有单仓策略摘要绑定。三个时段均由该清单约束。 [逐请求清单](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-enable.pending.json)

1. **快进窗口，最多 12 分钟。** 核对两端执行者、两个远端 `main` 父提交、OIDC 元数据、环境及变量、两角色的显式 Deny 和单仓策略。GitHub 最多 **17 GET**、AWS **9 读**，每仓 1 次普通快进及独立回读，源码漂移或失败停步。
2. **本人审批和取证，上限 45 分钟。** 只观察两次快进产生的唯一首次取证作业，GitHub 最多 **22 GET**。用户分别批准两个实际环境等待项。每个取证作业只申请一次 GitHub OIDC 令牌、读取一次固定颁发方 JWKS，验证 RS256、精确 issuer、audience、subject、仓库 ID、所有者、环境、分支、工作流路径和 SHA、运行及触发者。只保留明确选择的声明和 GitHub 注解。独立匹配环境审批 ID、run、check run、签名验证结果和发布步骤跳过证据。令牌及请求授权不留存，取证作业的 AWS 请求为 0。已有租户 `check` 与 `docker` 作业的实际结果不从取证作业推定。
3. **信任配置窗口，最多 12 分钟。** 两笔取证均通过，并重新回读两仓来源和既有配置后，才对两个原 RoleId 各写一次精确 `UpdateAssumeRolePolicy` Allow，并独立回读。GitHub 最多 **13 GET**，AWS 正向最多 **16 读／2 写**。若发生部分写入，仅对本批已确认写入的角色恢复原显式 Deny，另留最多 **6 读／2 写**，末态逐角色回读。原单仓策略、环境和变量不变。该回锁控制新会话，已签发 AWS 会话不因回锁立即作废。

**信任边界和剩余项。** 预期 Allow 匹配固定 provider 与 `sts.amazonaws.com`、各自精确 `sub`、仓库 ID、所有者 ID、`refs/heads/main`、正式环境和工作流名称。GitHub 已签声明和独立来源读回核对实际文件路径及提交。AWS 工作流名称条件本身不固定文件或代码。两个新环境仍没有正式签发回执。在两笔真实证据通过前两个角色都保持锁定。真实发布、ECR 镜像写入、安装与试装均不在此份审批内。后续正常发布需要新的发布运行并由用户本人审批。 [GitHub OIDC 声明](https://docs.github.com/en/actions/reference/security/oidc#oidc-token-claims) · [GitHub 颁发方元数据](https://token.actions.githubusercontent.com/.well-known/openid-configuration) · [AWS IAM 条件键](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html)

**2026-11-28（温尼伯）执行范围获批。** 用户批准上述唯一 SHA。初查本机 AWS 会话已过期，窗口未开。用户随后刷新登录，**15:27:42 CST** 本机核验 AWS 会话可用，实际到期 **15:42:15 CST**。GitHub 本机凭据可用。两端远程执行者将在批准窗口的首个请求验证。此本机核验的远端 GitHub／AWS 调用和配置写入均为 0。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-enable.approved.json)

**2026-11-28（温尼伯）两仓快进完成。** 温尼伯 **15:33:41.012–15:33:52.412 CST** 实跑，GitHub **17／17 GET**、AWS **9／9 读**。核对两仓远端父提交、现有环境、分支规则、变量和锁定角色，Git 发送前钩子两次均验证批准的远端旧 SHA，随后各一次未经强制的普通快进。平台最新 `813bde87fb1c3f9887bd83cce19339d77ed0fb2c`、租户最新 `a062a4d552ea76b8b24b09ab948954f69a4f8ef2`，两仓独立回读匹配。源码窗口 AWS 写入和 OIDC 签发均为 **0**。来源执行入口的 3 个断网用例通过。 [独立回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-enable.source.result.json) · SHA-256 `7c0607ef199daa6e5ff117d903933f6568f1a76ec13113cf1b8f694034eed484` · [来源窗口测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-ecr-branch-oidc-source.mjs)

**首次取证作业已进入等待。** 独立定向读取 GitHub **6／22 GET** 后，核实两笔候选提交的首次 push 工作流和专用环境实际均为等待。角色保留显式拒绝，取证观察截止温尼伯 **16:18:52.412 CST**。用户需在 GitHub 分别亲自批准。既有租户 CI 随推送触发，结果未在本次定向读取中核验。 [平台取证运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46192226774) · [租户取证运行](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46192231100) · [观察记录](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-enable.proof.events.ndjson)

**当轮等待已结束。** 用户本人批准两笔取证，并报告两笔运行出现错误。

**2026-11-28（温尼伯）失败定位。** 原观察器确认两笔均终态未成功，使用 **8 次 GET** 后封账。按同一批准的原截止，15:42:50.960–15:42:52.619 CST 对两笔原作业各补一次未使用的审批、jobs 和已绑定 check-run 注解读取，新增 **6 次 GET**，累计 GitHub **14／22**，无重读已用选择器。两笔本人审批与准确环境 ID 已独立核实。 [原观察回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-enable.proof.result.json) · [失败定位回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-enable.proof-diagnosis.result.json) · SHA-256 `369db5407098f92f3d260eaae12e845b783c93e3899360374c1c3b3ad3a4de6e`

| 仓库 | 实际作业 | 已核对结果 |
|---|---|---|
| 平台 | run `46192226774`，job `141125408497`，失败步骤 6。 | 保护门禁和首次分流已通过，`Verify signed GitHub OIDC source` 失败，4 个正式发布步骤全部跳过。 |
| 租户 | run `46192231100`，job `141125422748`，失败步骤 5。 | 保护门禁和首次分流已通过，同一 OIDC 步骤失败，3 个正式发布步骤全部跳过。 |

**范围和剩余项。** Check-run 注解只报 `Process completed with exit code 1`，两笔均无签名证据注解。当前无法从现有回执确定令牌申请或签名声明校验中的具体错误。信任配置窗口未开启。此次定位 AWS 请求、IAM 写入、GitHub 写入、重跑、源码推送和 ECR 发布均为 0。真实取证运行是否已签发短令牌待查，未取得可接受签名证据。两个 IAM 角色维持上次独立确认的显式拒绝。

**当轮诊断收尾。** 用户已直接提供两个固定步骤的错误码。完整日志无需读取。

<a id="t42-oidc-endpoint-repair-review"></a>

#### T4.2 两仓 OIDC 令牌端点修复待批（2026-11-28，温尼伯）

**实际原因与修复。** 平台 run `46192226774` 步骤 6 和租户 run `46192231100` 步骤 5 的用户日志均为 `T42_ECR_OIDC_TOKEN_ENDPOINT`。结合已封存脚本，确认两笔均在请求 GitHub OIDC 令牌前停止。旧代码在同一个错误码下检查地址格式、来源和固定 `/oidctoken` 后缀，原回执无法判断实际 URL 触发了哪一项。GitHub runner 直接提供请求 URL，官方 Toolkit 沿用该路径和查询。本轮移除固定路径后缀，保留 HTTPS、GitHub Actions 域名校验和禁止重定向，原查询编码继续保留，`audience` 仍精确为 `sts.amazonaws.com`。新增缺失、格式和来源的独立错误码。固定 issuer、JWKS、签名及逐项声明验证沿用原规则。 [GitHub Runner 源码](https://github.com/actions/runner/blob/main/src/Runner.Worker/Handlers/ScriptHandler.cs#L293-L298) · [GitHub Toolkit 源码](https://github.com/actions/toolkit/blob/main/packages/core/src/oidc-utils.ts#L35-L71) · [GitHub Actions 域名](https://docs.github.com/en/actions/reference/runners/larger-runners)

| 仓库 | 已回读 `main` → 修复候选 | 本地推算首推作业 |
|---|---|---|
| 平台 | `813bde87fb1c3f9887bd83cce19339d77ed0fb2c` → `c31c7b91aaf7745050b1ee5d6d241d3f30c7c5fc` | `platform-ecr-release/publish` 本人审批后只取证。 |
| 租户 | `a062a4d552ea76b8b24b09ab948954f69a4f8ef2` → `7fbe4a1c0a2c8e7ea128032024f82a31b2d601f3` | `backend-ecr-release/release` 本人审批后只取证。原 `backend-ci/check` 和 `backend-ci/docker` 自动触发，后者会构建常规镜像。 |

**离线验收。** 两仓各变更两条路径，共用取证脚本及现有工作流的精确父提交分流。两包严格导入回读，旧提交、旧审批和失败回执均保留。**13 项**合成 OIDC 测试及 **8 个**实际 Bash 分流用例通过。取证模式仍跳过正式构建、扫描、STS 和 ECR，预计临时 PostgreSQL 服务 0。本轮 GitHub 账号调用、AWS 调用、源码推送、重跑、构建及发布均为 **0**。 [修复脚本](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair/ecr-branch-oidc-proof.mjs) · [离线测试](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair/test-ecr-branch-oidc-proof.mjs) · [封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair-source/candidate.verified.json) · SHA-256 `ad8df2f7713769c0b2b73a20fd20417b806339eca4371b707a9a8e9cbc6d82bc`

**唯一待批范围。** 新 SHA-256 `a0db8eed59454942e482bd22db33c92da663eec59795819e09342253db9bcac4`。保留原正式分支、环境 ID、角色和单仓权限。两仓各一次新普通快进及独立回读，源码窗口最长 12 分钟，GitHub **17 GET**、AWS **9 读**。新取证运行仍由用户本人各自批准，观察最多 45 分钟、GitHub **22 GET**，两作业各一次令牌请求和一次 JWKS 读取。两笔均通过再开最长 12 分钟的信任窗口，GitHub **13 GET**，AWS 正向 **16 读／2 写**，必要回锁另留 **6 读／2 写**。实际发布仍另批，旧取证及推送批准不重放。 [逐请求修复清单](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.pending.json)

**2026-11-28（温尼伯）修复范围获批。** 用户批准上述唯一摘要。温尼伯 **16:28:34 CST** 本机只读检查确认 GitHub 凭据存在，固定 AWS 会话已于 **15:42:15 CST** 到期。来源窗口尚未启动，本轮此检查的 GitHub、AWS 远端请求和源码推送为 0。 [本轮批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.approved.json)

**已完成本地接线。** 修复批的执行入口已绑定新批准摘要和各自封存包，旧执行入口及账本保留。5 项模拟集成测试通过，覆盖两仓预检与独立快进回读、角色非锁定时零推送、不确定回包时停止第二仓，以及两角色信任验证及条件回锁。Windows Git 本地执行 6 次合成钩子验证，两仓均接受精确父提交并拒绝旧提交和零提交。温尼伯 **16:30:56 CST** 二次核验固定 AWS 会话仍已过期，快进、取证观察和信任窗口均未启动。本轮 GitHub 账号读取、AWS 调用、源码推送、重跑、构建及发布均为 0。 [执行入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-ecr-branch-oidc-repair-source.mjs) · [断网测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-ecr-branch-oidc-repair.mjs)

**2026-11-28（温尼伯）修复版两仓快进通过。** 用户刷新 AWS 后，本机 **16:40:05 CST** 确认固定会话到期 **16:54:22 CST**。来源窗口于 **16:40:16.398–16:40:24.393 CST** 实跑，GitHub **17／17 GET**、AWS **9／9 读**。两角色仍为显式 Deny，Git 发送前两次均确认准确旧 SHA。平台与租户各一次普通快进，远端独立回读分别为 `c31c7b91aaf7745050b1ee5d6d241d3f30c7c5fc`、`7fbe4a1c0a2c8e7ea128032024f82a31b2d601f3`。该窗口 AWS 写入、OIDC 签发及 ECR 发布均为 0。 [快进回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.source.result.json) · SHA-256 `59cd9a1b67e8b271170768a760ee0efb172e2982ddf6c4bb3c8f969bc277bf0e`

**两笔新取证等待本人审批。** 按原批准范围使用 GitHub **6／22 GET** 独立核对固定新作业均在目标环境等待。观察截止温尼伯 **17:25:24.393 CST**。已向用户提供两条准确运行链接。租户常规 CI 结果不在该观察范围。 [平台运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46197821947) · [租户运行](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46197825519) · [观察日志](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.proof.events.ndjson)

**2026-11-28（温尼伯）修复版取证验收通过。** 用户本人批准两笔新作业，GitHub 审批记录分别与环境 ID `28875929644` 和 `28875930889` 匹配。通过原观察窗口的精确 run、job 和 check-run 注解读取，两笔均核实签名有效、工作流路径、SHA 及来源分支与封存一致。温尼伯 **17:01:24.739 CST** 收尾，观察累计 GitHub **14／22 GET**。两张 GitHub OIDC 令牌的签发证据已回读，回执只保留验证后的声明。取证作业的 STS 和 ECR 步骤全部跳过，本轮源码推送、AWS 信任写入和 ECR 发布均为 **0**。 [取证实跑回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.proof.result.json) · SHA-256 `9aad3f2297ca0bee71efdbf0c5db4ebd4fd57237f629ead868f87dfbde5cc5f5` · [逐次记录](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.proof.events.ndjson)

| 仓库 | 独立核验的来源 | 正式步骤 |
|---|---|---|
| 平台 | 首次原生 push run `46197821947`，job `141142949800`，`platform-ecr-release.yml` at `c31c7b91…`，签名下的不可变平台 subject 匹配。 | 构建、扫描、STS 及 ECR 四步均跳过。 |
| 租户 | 首次原生 push run `46197825519`，job `141142960117`，`backend-ecr-release.yml` at `7fbe4a1c…`，签名下的旧式租户 subject 与独立仓库 ID、所有者 ID 均匹配。 | 构建及扫描、STS、ECR 三步均跳过。 |

**待固定登录刷新。** 温尼伯 **17:01:39 CST** 本机核验 AWS 会话已于 **16:54:22 CST** 到期，GitHub 凭据存在。信任窗口未开，两个角色继续保持上次确认的显式拒绝。取证用的 GitHub 令牌在签名验证步完成时有效，后续信任窗口只用去敏签名证据。真实 ECR 发布仍另批。

**2026-11-28（温尼伯）两角色信任启用通过。** 用户刷新固定 AWS 登录后，温尼伯 **17:03:05.166 CST** 开窗，**17:03:11.718 CST** 完成，硬截止 **17:15:05.166 CST**。绑定了两仓实际源码、本人审批和签名取证回执。实际 GitHub **13／13 GET**、AWS **16／16 读及 2／2 信任写入**，回锁条件未触发。先独立核对两仓远端 `main`、环境 ID、唯一 `main` 规则、本人审批保护、各自角色绑定、OIDC 元数据及锁定时的角色和原单仓权限。随后仅对两个固定 RoleId 各执行一次 `UpdateAssumeRolePolicy`，并分别以独立 `GetRole` 重新比对完整策略。两回读均为 `ALLOW_VERIFIED`。 [信任实跑回执](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.trust.result.json) · SHA-256 `7683d54fb78eb478f9b028b14371d54a6547ad0709b5aa5b6774df11f63459e7` · [逐次记录](../outputs/t42-sandbox-release-rehearsal-20261127/ecr-branch-oidc-endpoint-repair.trust.events.ndjson)

| 仓库 | 实际 RoleId | 独立回读的信任策略 SHA-256 |
|---|---|---|
| 平台 | `AROAV3GNMXTZLJDF3DYIR` | `337c13975bfa56f575799aabf7bb85cc02a24e38b397804991aa686d9bf1f0f1`。 |
| 租户 | `AROAV3GNMXTZL7WCDSR4M` | `ea94af1cdd36b04884a1d5e2a11459357dffd618e116c4803b7bdc5ea02ed132`。 |

**范围与剩余项。** 两条长期保留的 Allow 信任仍约束 GitHub provider、audience、对应 subject、仓库及所有者 ID、环境、精确 `main` 和工作流名称。对文件路径与提交的证据来自已核验的 GitHub 签名声明，AWS 的工作流条件核对名称。原单仓内联策略、环境、变量和 ECR 仓配置保持记录中的值。在此信任窗口，发布作业 AWS 会话、构建、ECR 写入、源码推送及部署均为 0。首次真实发布尚未验收。

**信任检查点收尾。** 两个角色的信任开启已经独立回读。首次真实发布继续按下方同一份清单待批。

<a id="t42-first-real-ecr-release-approval"></a>

#### T4.2 两仓首次真实 ECR 发布审批（2026-11-28，温尼伯）

**本地核定与修复。** 平台沿用已验证的 Git tree，新建本地单父同树提交用于下一次正常 `main` 推送。租户核对发现原发布工作流少写 `$scan/image-inspect.json`，原严扫验证器会在读取该文件时退出。修复仅在该工作流中加一行，将本次构建的确切 `image_id` 检查结果写入该文件，再调用扫描器。两候选包均独立严格导入并核对实际父提交、文件与触发范围。5 项断网回归通过，覆盖原来缺检查文件、配置摘要不符、严格 HIGH 拒绝以及零发现同一配置通过。

| 仓库 | 精确父提交 → 待批提交 | 本地预测作业及影响 |
|---|---|---|
| 平台 | `c31c7b91aaf7745050b1ee5d6d241d3f30c7c5fc` → `876589b185a59873039a2cb5755560304363c707`。同树，0 文件差异。 | `platform-ecr-release/publish` 1 个作业，待本人批准，至多构建 1 次。 |
| 租户 | `7fbe4a1c0a2c8e7ea128032024f82a31b2d601f3` → `421cee3da3299b95d0fcebd618e900b77b2fcfa0`。仅发布工作流增加检查文件的一行。 | `backend-ecr-release/release` 1 个作业，待本人批准。既有 `backend-ci/check`、`backend-ci/docker` 自动触发，最多另构建 1 次。 |

**触发与证据。** 两仓新提交的父 SHA 均会进入现有 `publish` 路径。平台发布工作流无文件路径过滤，普通同树提交适用 `push` 事件。租户最终实际变更路径不会增开其他路径匹配作业，预计两仓临时 PostgreSQL 服务 **0**。整个首发仍须回读实际 GitHub run 与 job。当前轮次 GitHub 账号访问、AWS 调用、推送、构建、扫描及 ECR 写入为 **0**。 [封存证据](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release-source/candidate.verified.json) · [租户原验证器回归](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release-input/test-tenant-scan-inspection.mjs) · [GitHub 推送过滤规则](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#git-diff-comparisons)

**一次待批范围。** SHA-256 `0c9f5a8b621559c35eb000382820b90ce6b9ce7646f57b6a1a1febcbb265676d`。本次拟将两个新正常发布运行所扫描的各一份镜像推向各自原有私有 Sandbox ECR，保留不可变标签及摘要。逐请求权限、条件、应留证据及不确定处置均在同一清单。 [逐请求清单](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.pending.json)

1. **来源窗口，至多 12 分钟。** 以已固定的 GitHub 所有者和 AWS 操作员核对两仓当前 `main`、环境、角色、信任正文、权限、仓策略及不可变标签。用同一独立操作员分别按明确的历史 digest 对两个原仓各做一次 `BatchGetImage`，验证当前只读路径。精确响应的 Manifest 或原仓已接受的类型化 `ImageNotFound` 可证明该次仓级请求已获准，历史镜像仍在与否单独登记。拒绝或未确认则停止。两仓各最多一次普通快进与独立回读。GitHub **17 GET**、AWS **16 读**，无配置写入。
2. **本人审批与发布观察，至多 60 分钟。** 仅观察两个新提交的准确首个 push 作业，用户分别在 GitHub 本人批准。每个受保护作业构建一次 `linux/amd64`，用固定 Trivy 0.75.0 扫同一镜像，要求严格 OS HIGH／CRITICAL 均为 0。旧 Sandbox 扫描例外不沿用。通过后各申请 900 秒单仓 AWS 会话，对已扫描镜像执行一次 Docker push，目标为平台 `techlong-sandbox-platform-web` 或租户 `techlong-sandbox-speedfeast` 的 `sha-<提交>-<runId>`。不覆盖标签。各作业先在写方回读 manifest，与扫描对应的 config digest 比对。仅从准确的两步日志提取扫描结果、配置摘要和最终镜像清单摘要。GitHub 最多 **24 GET**，其中最多四个指定步骤日志入口，可各一次 HTTPS 签名下载，保留去敏投影。镜像上传的分层协议请求数由 registry 判定。
3. **独立摘要回读，至多 12 分钟。** 新鲜 `techlong-sandbox-user` 先用 STS 核验身份，再对两个成功仓各最多一次 `BatchGetImage`。使用写方实际回读的 digest，独立复算原始 manifest SHA-256，并匹配扫描的 config digest。若精确作业的推送步骤已开始但结果不明，同一仓的唯一读取可以改为该 run 的确切不可变 tag，结果只用于确认可能的写入。AWS 最多 **3 读**，不拉镜像层。只有作业与独立摘要均通过才记该仓验收。

**执行边界。** 当前没有真实扫描、镜像摘要或发布回执。实际发布失败、摘要不符或任一请求不明时保留准确状态和已确认写入。源码重推、作业重跑、删除、IAM 变更、云端安装和数据库连接不属于本清单。

**2026-11-28（温尼伯）首次发布范围获批。** 用户批准上述唯一摘要。温尼伯 **17:30:07 CST** 本机检查确认 GitHub 凭据存在，固定 AWS 会话已于 **17:17:34 CST** 到期。来源窗口尚未启动，远端 GitHub／AWS 请求、新快进及 ECR 发布均为 0。 [新批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.approved.json)

**2026-11-28（温尼伯）首发来源实跑通过。** 本机于 **17:34:04 CST** 检测固定 AWS 新会话，实际到期 **17:46:47 CST**。三个来源集成断网用例、六次本机 Git 钩子检查及限定 GitHub 步骤日志和独立读回的合成校验已通过。实际执行 **17:35:10.186–17:35:20.263 CST**，GitHub **17／17 GET**、AWS **16／16 读**。源、保护环境、两角色信任与仓策略一致。独立操作员对平台历史摘要读到精确原始 manifest 并复算一致，对租户历史摘要收到同仓精确的 `ImageNotFound` 成功响应，两个仓级读路径均通过。两仓各执行一次普通 `main` 快进并独立回读，平台 `876589b185a59873039a2cb5755560304363c707`，租户 `421cee3da3299b95d0fcebd618e900b77b2fcfa0`。来源窗口 IAM 写入、ECR 发布及本机构建均为 0。 [实跑回执](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.source.result.json) · SHA-256 `397335d498245c2f8a6f1471d317adc14dd85a7f89ccf27df1b8c5915524ba3c` · [来源测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-first-real-ecr-release-source.mjs)

**两笔真实发布已进入等待。** 已用 **6／24 GitHub GET** 绑定新运行、源码和保护环境，均待本人环境审批。观察截止温尼伯 **18:35:20.263 CST**。只有严格扫描通过的同一镜像才会推入对应私有 Sandbox ECR。两笔当前没有受保护发布构建、扫描或 ECR 写入回执，租户自动触发的既有 CI 结果不在本次观察范围。 [平台发布作业](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46202323455) · [租户发布作业](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46202327281) · [观察账本](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.release.events.ndjson)

**2026-11-28（温尼伯）本人审批和两仓发布观察已完成。** 两个准确 run 均由 GitHub 核实为仓库所有者本人批准。观察于 **17:47:42.967 CST** 收尾，累计 **15／24 GitHub GET**、**3／4 签名步骤日志下载**。实际按各仓严格扫描判定，未应用历史例外。 [观察回执](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.release.result.json) · SHA-256 `789ffd179eeae40c3728ef14a5fae2e0d820a0cf3290a075a50560c044375861`

- **平台。** Trivy 0.75.0 严格 OS 扫描 HIGH **0**、CRITICAL **0**。写方于 **17:47:11 CST** 完成推送与回读。仓 `techlong-sandbox-platform-web`，标签 `sha-876589b185a59873039a2cb5755560304363c707-46202323455`，manifest `sha256:bda046d65b58a6978bb8a3fc5d0db562e5b570cdbc71105bb64b629553642bcd`，config `sha256:a77b5322831e8e025222148066ca36c1e3a20a5c892606ccbc929fbda5e21e6b`。已取得写方证据，独立回读待执行。 [平台发布作业](https://github.com/veinyyxy/TechlongSoftware/actions/runs/46202323455)
- **租户。** Debian 13.8 严格 OS 扫描于 **17:46:39 CST** 以 HIGH **2**、CRITICAL **0** 结束。申请 AWS 会话和推送步骤均跳过，无本单租户镜像或独立回读目标。当前回执只确认计数、扫描版本和报告 SHA-256 `ba7be7423eaab12e763795dd1d0afe74307ecf3dd30c9b3466a9195ee02be760`，发布工作流只在运行器临时目录写扫描报告，本次两项 CVE 的具体编号仍待确认。 [租户发布作业](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46202327281) · [封存的租户发布工作流](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release-input/backend-ecr-release.yml)

**范围对照。** 本轮没有源码重推、作业重跑、额外报告下载、IAM 改动、部署、数据库连接或订单领取。观察阶段本机 AWS 调用为 0。两仓写方阶段仅平台申请发布会话并推送。平台独立回读本机登录预检确认会话已于 **17:46:47 CST** 到期，AWS 窗口未开，独立调用为 0。

**2026-11-28（温尼伯）平台独立回读首次停止。** 固定会话于 **17:53:05 CST** 本机检查有效，独立回读于 **17:53:19.116–17:53:19.559 CST** 执行。STS 实际发送 **1** 次，身份与账户一致。平台 `BatchGetImage` 在本机请求检查处停止，实际 ECR 调用 **0**。旧回执的 **2** 次为尝试计数，包含这次未发送的 ECR 请求。诊断确认调用入口传了包含占位符的模板，传输层只允许填入实际摘要的请求。原回执已结账保留。 [原回执](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.readback.result.json) · SHA-256 `f51aba47c6c1bb5a1f006cf0a220716433890a480e6a092626e76ee5357c8715` · [原账本](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.readback.events.ndjson)

**已修正并离线验证。** 调用入口与传输层共用同一请求构造，均使用写方 manifest 摘要或经批准的不确定写入标签。4 项真实 SDK 传输层拦截测试通过，覆盖一次准确平台请求、清单原始字节不符、配置摘要不符和身份不符。恢复旧入口行为时 3 项 ECR 用例按预期失败。3 项既有来源回归也通过。本机校验新清单匹配，执行入口无新批准时在打开账本前停止。离线修正和回归的 AWS／GitHub 请求均为 0。 [回归](../outputs/t42-sandbox-release-rehearsal-20261127/test-first-real-ecr-release-readback.mjs) · [执行入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-first-real-ecr-release-readback.mjs)

**平台独立回读补证获批。** 用户批准 SHA-256 `24cacd5e09f70000b0be94538abaee192659763f39319f6fc770e54491c8aa5d`。单次窗口至多 **12 分钟**，限固定 AWS 身份 `techlong-sandbox-user` 的 **1 次 STS** 和 **1 次平台仓 BatchGetImage**。 [补证清单](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.platform-readback-retry.pending.json) · [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.platform-readback-retry.approved.json)

**2026-11-28（温尼伯）平台首次发布独立验收通过。** 补证实际执行 **18:01:53.218–18:01:54.087 CST**，新窗口受既有会话约束最晚 **18:07:39 CST**。STS **1** 次确认固定 Sandbox 身份，ECR **1** 次成功按 run `46202323455` 的写方摘要读取 `techlong-sandbox-platform-web`。复算原始 manifest 得 `sha256:bda046d65b58a6978bb8a3fc5d0db562e5b570cdbc71105bb64b629553642bcd`，与写方一致。原始清单的 config `sha256:a77b5322831e8e025222148066ca36c1e3a20a5c892606ccbc929fbda5e21e6b` 与严格扫描配置一致。 [补证回执](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.platform-readback-retry.result.json) · SHA-256 `f3a83541196223f5bfde2c6f7c82c08e4a274d986b461c445a4d5e2355c6c906` · [补证账本](../outputs/t42-sandbox-release-rehearsal-20261127/first-real-ecr-release.platform-readback-retry.events.ndjson)

**范围对照。** 本轮只有两次已批 AWS 读取。GitHub 调用、租户 ECR 调用、镜像层下载、AWS 写入、作业重跑、发布、部署与数据库连接均为 0。原失败回执和此前两仓发布观察回执保留。

**当时剩余项。** 本地核对现有 12 份候选扫描报告，均未匹配本次租户报告摘要。租户仍无本次 ECR 镜像，两个发现的编号尚未核定。下一步在本地固定当前租户源码的仅扫描取证范围，留存 CVE、受影响包及修复版本。新报告归属实际新候选，远端请求或作业另批。T4.2 **进行中**。

**2026-11-28（温尼伯）租户 Sandbox 准入调整。** 用户确认忽略本次 HIGH 并继续推送。根据已知两项历史 Sandbox OpenSSL 例外，本次新扫描须以当次报告逐项匹配允许项，其他 HIGH 或任一 CRITICAL 继续阻断。原租户作业和平台验收回执保留。本次沿用 GitHub 本人环境审批和扫描后推送同一镜像。T4.2 **进行中**。

**本地候选与证据。** 租户精确父 `421cee3da3299b95d0fcebd618e900b77b2fcfa0` → 候选 `96af7693d4c8593f2b044eb5385d538925958bc7`，只改发布工作流与扫描校验器。新增例外仅在固定父提交的首次普通 `main` 推送生效。原 Trivy、完整报告、漏洞库新鲜度和配置摘要校验保留。逐项匹配 `CVE-2026-107494`、`CVE-2026-124709` 中最多两项未修复的 Debian `libssl3t64` 3.5.9-1~deb13u1 HIGH，重复、其他 HIGH、任一 CRITICAL 或扫描错误阻断。当前扫描尚未确认这次命中哪些条目。6 项离线测试通过，涵盖实际校验器、例外范围漂移、旧行为和扫描后同镜像推送顺序。Git 对象包严格重新导入通过。 [封存回执](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release-source/candidate.verified.json) · [离线回归](../outputs/t42-sandbox-release-rehearsal-20261127/test-tenant-sandbox-high-release.mjs)

**触发与范围对照。** 本地预测 4 个租户作业。保护作业 `backend-ecr-release/release` 构建一次并扫描该镜像，后续直接推至 `techlong-sandbox-speedfeast`。自动作业为 `backend-ci/check`、`backend-ci/docker` 及由扫描校验器文件触发的 `backend-image-candidate/image (app)`。合计最多 3 次构建，临时 PostgreSQL 服务 0。旧失败作业未保留镜像，新运行需构建并扫描新的同一份发布镜像。平台及租户原工作树均保留。实际 GitHub 请求、推送、构建、AWS 请求、发布、部署、数据库连接和订单领取为 0。

**单仓提审范围。** 待批清单 SHA-256 `e4b11a73a07fea121cd2f97646ee95d5522c925f2ae7afd24040a9a930af2124`。来源阶段最多 12 分钟，GitHub GET **9**、AWS 读 **9**、一次租户 `main` 普通快进。保护阶段须本人在 GitHub 审批，观察最多 60 分钟，GitHub GET **12**、签名日志下载 **2**，一次同镜像推送至新不可变标签。写方证据成立后独立回读最多 12 分钟，AWS **1** 次 STS 和 **1** 次租户 ECR 读取。该清单不涉及平台、配置写入或安装。T4.2 **进行中**。 [单仓清单](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.pending.json)

**单仓执行入口离线验证。** 来源入口绑定固定父提交和候选，模拟核对 **9 GitHub GET／9 AWS 读／1 次租户快进**，真实本机 Git 预推送钩子拒绝错误旧提交。观察入口要求新作业、本人审批和当次已核对的两项例外。独立回读入口只接受写方准确摘要或已开始但结果不明的精确标签，并复算原始清单。33 项定向及兼容回归通过。本机核对不发远端请求。 [执行入口](../outputs/t42-sandbox-release-rehearsal-20261127/run-tenant-sandbox-high-release.mjs) · [推送测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-tenant-sandbox-high-release-source-push.mjs) · [观察测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-tenant-sandbox-high-observation.mjs) · [回读测试](../outputs/t42-sandbox-release-rehearsal-20261127/test-tenant-sandbox-high-release-readback.mjs)

**2026-11-28（温尼伯）租户单仓清单获批。** 用户批准 SHA-256 `e4b11a73a07fea121cd2f97646ee95d5522c925f2ae7afd24040a9a930af2124`。本机确认固定 AWS 会话已于 **18:07:40 CST** 到期，GitHub 固定本机凭据可读。来源窗口未开启，AWS 和 GitHub 远端请求、新快进、构建、发布均为 0。当时等待固定 AWS 登录刷新。 [批准回执](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.approved.json)

**2026-11-28（温尼伯）租户来源实跑通过。** 本机确认新 AWS 会话到期 **18:44:56 CST**，实跑 **18:30:40.905–18:30:46.511 CST**。实际 GitHub **9／9 GET**、AWS **9／9 读**，固定身份、环境、信任、仓策略、历史摘要读权限通过。预推送钩子确认服务器公告旧提交 `421cee3da3299b95d0fcebd618e900b77b2fcfa0`，执行一次普通租户 `main` 快进，独立回读 `96af7693d4c8593f2b044eb5385d538925958bc7` 一致。AWS 写入、ECR 发布、部署和数据库连接为 0，平台仓未操作。 [来源回执](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.source.result.json) · SHA-256 `222c45b950d281b4cc0fad9b66b036e34c71d01294c9905e1a1323bfefc4a69f`

**租户发布初次观察。** GitHub **3／12 GET** 定位保护作业 `46206737755`，初见等待本人环境审批。观察截止温尼伯 **19:30:46.511 CST**。当时未有该作业构建、扫描或 ECR 写入回执。自动兄弟作业结果未核定。 [租户发布作业](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/46206737755) · [观察账本](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.release.events.ndjson)

**2026-11-28（温尼伯）租户 Sandbox 发布通过。** GitHub 确认 `46206737755` 由 `veinyyxy` 本人审批。扫描于 **18:37:27 CST** 完成，Debian 13.8 的两项 HIGH 实际匹配 `libssl3t64` 3.5.9-1~deb13u1 的 `CVE-2026-107494` 与 `CVE-2026-124709`，CRITICAL **0**。当次结果为 `OS_SANDBOX_TWO_HIGH_ACCEPTED`。作业取得单仓角色后，于 **18:37:41 CST** 完成同镜像推送并核对 ECR 返回的配置摘要。观察于 **18:40:38.430 CST** 收尾。实际 GitHub **8／12 GET**、签名步骤日志 **2／2**、本机 AWS 调用 **0**。 [发布观察回执](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.release.result.json) · SHA-256 `35aa7f1291553a4058fd61000ca685837e428927a8ace61a4eb921eefbf07beb`

**租户独立 ECR 回读通过。** 实跑 **18:40:49.367–18:40:50.264 CST**，STS **1** 次匹配固定身份，租户 ECR **1** 次按确切摘要读取。复算原始清单得到 `sha256:e1a6a09958cd33d29dd9d73324781d11ee5d043cdcf6802499039376d9c5fd58`，与推送记录一致，配置摘要 `sha256:5dbca1ff9f9c5f528373928de92c195692b422195d57912a2bcf55865dff3b0e` 与当次扫描一致。准确标签 `sha-96af7693d4c8593f2b044eb5385d538925958bc7-46206737755`。 [独立回读回执](../outputs/t42-sandbox-release-rehearsal-20261127/tenant-sandbox-high-release.readback.result.json) · SHA-256 `7b95918a5ba9674d39dfc9d861a6959a8fb18ce80bfde3dde2f4306165b10346`

**范围对照。** 授权范围内的租户保护作业推送一次。独立回读只读上述两次。本轮无本机 AWS 写入、平台操作、源码再推、作业重跑、安装、连库、清理或真实订单领取。平台严格门槛依原回执，租户例外只用于本次 Sandbox。

**发布检查点收尾。** 两仓固定摘要已回填原试装清单，发布检查点已通过。原两小时试装另行核定实际权限、RDS 实参与两库测试登录、获准 CloudShell 私网来源、温尼伯新窗口和退出／留存可执行范围。沿用 USD 5 上限及实际退出后最多 24 小时的已确认边界。新标签的清理归属与权限仍待准确审查。已于本轮同一试装清单追加实际绑定核对和剩余事项。T4.2 **进行中**。 [原试装清单复核](#t42-shared-trial-direct-ecr-preapproval)

<a id="t42-shared-trial-offline-images"></a>

**2026-11-27 两仓源码与镜像离线验收（温尼伯）。** 用户确认手头暂时没有 RDS 密钥 ARN、既有验证来源或本版 ECR 回执。本检查点先冻结实际工作区，然后构建和扫描各自的 `linux/amd64` 候选。两仓原分支、原提交和用户未提交改动保留，源码锁以封存字节为准。CentOS Master 已按用户指示启动。登录原 `k8s.master` 后确认 Podman 5.5.1、Buildah 1.40.1，本机根分区可用约 2.2 GiB；按现有缓存和空间决定构建方式。

| 检查项 | 本轮源码锁和验证结果 |
|---|---|
| 平台 Web／开通子进程 | HEAD `696d1758d790237c0c40974dde990499824691b9`，冻结实际工作区的 2,239 个文件，源码归档 SHA-256 `2086ebe93a239f6743326a5ccfa8f2a6913a4e634cb85740b8604fd20964fc01`，逐文件清单 SHA-256 `e3ef34d10936f37e0c09ef9900810a95d3a58624a2ba17a6baaf59583b0443e5`。CentOS 内离线重编 Web 和开通 bundle，Buildah 复用已核验 Linux 基础层生成分层镜像。配置 `sha256:24a635d6d5a44138a9554cd1a80e981a09ffaa687f9b0372304b38ec91ec60e8`，清单 `sha256:0d24d19746776be396a881c977f1f5539d560811a114496cc2849619690a0ff3`。同镜像断网只读的 Web 默认入口和真实 Node 子进程 IPC 均通过，IPC 1/1。首轮校验器按 TAP 解析 Node spec 输出而停止，已在宿主结合原始 spec 的 1 通过、0 失败及容器退出 0 复核；同摘要补跑在 Podman 预检超时，未重建。 [实机镜像回执](../outputs/t42-current-platform-image/host-evidence.verified.json) [源码锁](../outputs/t42-current-platform-image/source.receipt.json) · [bundle 核对](../outputs/t42-current-platform-image/host-bundles.verified.json) |
| SpeedFeast 租户 API | HEAD `b9ca2138738900afc23a6a2ddce141b37a1f0a31`，冻结 169 个构建及验收文件，包含本地 `routes/payments.js` 改动。源码归档 SHA-256 `e45bde31f7d47b4a4c19253d49c49ce582284cf38ce073985242f108948f6a4e`，逐文件清单 SHA-256 `473e5d41a0cf33c3b0eaf2ac65cba46cc2eeadd11390c76b2e8a3874a71fb66e`。已用独立核验的 Linux 层复用方式生成 OCI 候选，配置 `sha256:7608ff3d29e57cc595318ce68e2098f3a27e2a4716e8f6c975358f160eb981de`，清单 `sha256:bf358228ba15d1fe9aa2d4973974072a50b44c1a35554daea09d91339dc44753`。核对保留层文件、LF 归一差异、RDS CA 和新增付款文件层。该候选复用已有 Linux 依赖层。来宾未找到两个准确基础镜像引用，Linux TypeScript 7.0.2 输入缺失，未完整重跑租户 Dockerfile。冻结源码鉴权回归 2/2 通过。CentOS 同摘要镜像检查通过，确认原生 bcrypt、合成 RDS TLS 配置和错执行拒绝，外部 socket 及数据库连接尝试均为 0。Trivy 同配置和清单摘要诊断 Debian 13.7 的 14 个 OS 包，HIGH 3、CRITICAL 0，涉及 `libssl3t64` 和 `libzstd1`。库龄约 51.79 小时。 [同摘要运行回执](../outputs/t42-current-tenant-image/guest-runtime.receipt.json) · [诊断结果](../outputs/t42-current-offline-scans/tenant/host.verified.json) [源码锁](../outputs/t42-current-tenant-image/source-receipt.json) · [OCI 回执](../outputs/t42-current-tenant-image/layered-candidate-receipt.json) · [冻结源码回归](../outputs/t42-current-tenant-image/frozen-receiver-offline.tap) |
| 扫描器与漏洞库 | 固定 Trivy 0.75.0 的本地归档、OCI 清单和漏洞库字节已验证。可用库 `UpdatedAt=2026-11-25T13:07:24.554567818Z`，本轮预检时约 51.55 小时，超过现有 48 小时限额。较新的历史 CI 压缩包只有扫描摘要，未包含库字节。以该库扫描本轮镜像仅可登记诊断。 [扫描输入](../outputs/t42-current-offline-scans/scanner-inputs.verified.json) · [二进制和漏洞库字节核对](../outputs/t42-current-offline-scans/scanner-expanded-inputs.verified.json) |

**同摘要扫描结论。** 两次诊断均在 CentOS 隔离网络内，以准确配置摘要选取本地镜像，扫描前后确认清单摘要一致。平台扫描报告识别 Alpine 3.24.1、29 个 OS 包，HIGH 0、CRITICAL 0；库龄约 51.89 小时。首轮平台扫描因 Podman 导出临时 TAR 磁盘不足而中断，重扫只将该临时导出移至新建内存目录，镜像未变。租户为 HIGH 3、CRITICAL 0。两组结果均为 `STALE_DB_DIAGNOSTIC_ONLY`，发布门槛未通过。 [双镜像扫描回执](../outputs/t42-current-offline-scans/dual-scan.verified.json) · [平台扫描回执](../outputs/t42-current-offline-scans/platform/host.verified.json) · [租户扫描回执](../outputs/t42-current-offline-scans/tenant/host.verified.json)

**同次待批事项。** 密钥目前无准确 ARN。待指定已获准的同账号同区域 RDS 用途密钥，或另审专用密钥。已有验证来源目前无准确对象。待明确实际来源、身份及私网 5432 路径，若需临时安全组规则，锁定准确两端和撤回。预算待确认温尼伯日期、两小时试装窗口、试装及留置合计 USD 支出上限；继续沿用封存的 USD 98.82/月、两小时环境已计项目约 USD 0.13410 及平均 1 LCU 留置 24 小时约 USD 1.71 的不同口径。退出待选择留置及费用截止，或先完成本批专用停费撤回。保留候选 T+90／T+120 与部分成功的独立回读条件。镜像正式 ECR 回读、实际执行权限、逐库身份和既有 Cell 输出消费者仍待证。 [同一试装清单的费用和退出条件](#t42-shared-trial-input-decision)

**范围对照与唯一继续点。** 实际完成两仓源码冻结、原来宾自行启动、两份 `linux/amd64` 分层镜像构建及同摘要断网检查和诊断。AWS 请求、数据库连接尝试和成功、镜像发布、现场安装和真实领单均为 0。T4.2 保持**进行中**，停在正式安全门槛及安装之前。唯一继续点是补齐符合 48 小时门槛的离线 Trivy v2 漏洞库，对这两个固定配置和清单摘要复扫。若租户 HIGH 仍存在，按回读结果处理相应包并对新摘要验收。新的外部取材、ECR 发布和试装需按原清单各自准确范围获批。

<a id="t42-shared-trial-fresh-rescan"></a>

**2026-11-27 新鲜库同摘要复扫检查点（温尼伯）。** 计划仅复扫本轮平台 `24a635d6…`／`0d24d197…` 和租户 `7608ff3d…`／`bf358228…` 的完整配置和清单摘要，固定 Trivy 0.75.0，沿用 48 小时门槛和 HIGH／CRITICAL OS 扫描。已复核所留漏洞库的 `UpdatedAt=2026-11-25T13:07:24.554567818Z`，处于过期状态。本地发现的较新 CI 文件仅保存扫描摘要，缺少可执行扫描的库字节。沿用已封存的旧库诊断，平台 HIGH 0、租户 HIGH 3、两者 CRITICAL 0，新鲜库复扫待执行。原 CentOS 来宾中两个配置和清单摘要已独立回读一致。根分区可用 1,467,662,336 字节，内存临时目录可用 1,849,749,504 字节。取得新材料后按实际展开大小确认缓存和 Podman 导出可用空间。 [来宾预检](../outputs/t42-fresh-db-rescan/guest-preflight.verified.json) · [双镜像旧库诊断](../outputs/t42-current-offline-scans/dual-scan.verified.json) · [本地库证据](../outputs/t42-current-offline-scans/scanner-inputs.verified.json) · [现有门槛](../ops/platform-hosting-v1/security-scan.mjs)

**本轮公开取材原批准范围。** 可使用用户已有的新鲜官方 OCI 清单和库归档。若需取材，申请单一 **5 分钟、最多 2 个匿名 HTTPS GET**。一次读取 `https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2`，清单上限 128 KiB。清单类型、SHA-256 和唯一数据库层描述符核对后，才读取同主机 `/v2/aquasec/trivy-db/blobs/<清单所列 sha256>` 一次，层上限 256 MiB。禁用跳转、重试、凭据和备用主机。响应不符、库成员异常或无法满足 48 小时门槛，即停止复扫分支。已有扫描器与应用镜像均沿用已封存版本。完成取材后，在原 CentOS 的无外部网络命名空间运行，核对报告前后两份配置与清单摘要，对正式判断保留包覆盖、库龄及实际 HIGH／CRITICAL。 [历史公开来源和校验口径](#t42-i1-os-scan) · [历史 OCI 清单](../outputs/t42-i1-os-scan-8642d408/db-oci-manifest.json)

**取材获批前的离线准备。** 输入校验和复扫入口已备好。入库离线校验 5/5，复扫门槛样例 4/4。两个镜像摘要均已在来宾重新读取。准备阶段公开请求和新扫描均为 0。RDS 密钥、验证来源、预算和撤回继续集中在同一原试装清单。 [入库校验](../outputs/t42-fresh-db-rescan/intake-offline-tests.tap) · [复扫校验](../outputs/t42-fresh-db-rescan/runner-fixtures.tap) [试装待批事项](#t42-shared-trial-input-decision)

**2026-11-27 获批取材停止回执（温尼伯）。** 在 **11:09:45 至 11:09:47** 发出获批的两次匿名 HTTPS GET。OCI 清单返回 200，内容和响应摘要一致，封存 SHA-256 `389a4761d41ffc0baf0612d7a4b0219256593bd864413e05424c640409f8bc19`。该清单标示 `2026-11-27T13:15:02Z` 创建，唯一数据库层为 `sha256:b5fa8d388546a7004502d82ef6b081ced70ef1ff9cc78a23c39e36f99c167fa7`，145,511,837 字节。数据库层请求返回同主机跳转。原批准禁止跳转，实际未跟随，未重试。新库字节及库龄尚未核验，两个固定摘要未开始新扫描。 [请求日志](../outputs/t42-fresh-db-rescan/input-20261127/fetch.attempt.ndjson) · [已核清单](../outputs/t42-fresh-db-rescan/input-20261127/db-oci-manifest.json.part)

**补充取材待批。** 只续取已锁定的 `sha256:b5fa8d388546a7004502d82ef6b081ced70ef1ff9cc78a23c39e36f99c167fa7` 数据库层，不重读清单。申请一次固定层路径 GET，若服务返回与 `https://mirror.gcr.io` 同源的 HTTPS 位置，允许跟随一次。合计最多 **2 次匿名 HTTPS GET，5 分钟**，只对当前内容摘要执行，不访问其他主机、不重试、不读取凭据、不记录跳转地址正文或查询参数。实际下载必须符合封存清单的字节数和 SHA-256，再验归档、库版本、`UpdatedAt` 和 48 小时门槛。取得合格库后只用原来宾在断网环境复扫两个固定摘要。补充范围尚未执行。AWS 调用、真实数据库连接、发布及安装为 0，T4.2 保持**进行中**。 [续取入口与限制](../outputs/t42-fresh-db-rescan/resume-trivy-db-layer.mjs) · [跳转控制校验](../outputs/t42-fresh-db-rescan/resume-redirect-controls.json)

**2026-11-27 补充取材回执（温尼伯）。** 用户批准续取范围后，**11:16:27–11:16:55** 实际执行两次匿名 HTTPS GET。已锁定层返回 302，同源 HTTPS 跟随一次返回 200。沿用原清单字节和摘要，未重查清单或访问其他主机。层为 **145,511,837 字节**，SHA-256 与已批固定值一致。依次验证归档中的 `metadata.json` 与 `trivy.db`，展开数据库 **1,847,861,248 字节**，SHA-256 `d6ed190cec7ab8af26e8179cd32978e985e0da3d5a02d04bca9596fe35365c6e`。`Version=2`，`UpdatedAt=2026-11-27T13:04:37.454241928Z`，入库时约 **4 小时 12 分**，符合 48 小时门槛。 [入库回执](../outputs/t42-fresh-db-rescan/resumed-20261127/db-intake.verified.json) · [续取请求日志](../outputs/t42-fresh-db-rescan/resumed-20261127/resume.attempt.ndjson)

**2026-11-27 新库断网复扫回执（温尼伯）。** 首批平台和租户扫描分别在 Podman 导出和 Trivy 客户端临时写入时耗尽空间，两边均无漏洞报告。改用一次读取的本地 tar 输入后，租户候选原配置、原清单和逐层内容均通过核对。平台首次本地导出的配置字节与原摘要不同，完整性检查停止了该次扫描。 [平台首次诊断](../outputs/t42-fresh-db-rescan/fresh-guest-evidence/platform/trivy.stderr) · [租户首次诊断](../outputs/t42-fresh-db-rescan/fresh-guest-evidence/tenant/trivy.stderr) · [平台导出差异](../outputs/t42-fresh-db-rescan/fresh-archive-evidence/platform/failed.json)

| 镜像 | 新库结果 | 实际证据 |
|---|---|---|
| 租户 `7608ff3d…` / `bf358228…` | Debian 13.7，14 个 OS 包，库龄约 4 小时 26 分。**HIGH 3，CRITICAL 0，未通过门槛**。`libssl3t64`（`3.5.7-1~deb13u3`）的 CVE-2026-107494、CVE-2026-124709 在本报告未列出修复版本。`libzstd1`（`1.5.7+dfsg-1`）的 CVE-2026-124851 标示修复版本 `1.5.7+dfsg-1+deb13u1`。 | [原始报告](../outputs/t42-fresh-db-rescan/fresh-archive-evidence/tenant/os-scan.json) · [宿主验收](../outputs/t42-fresh-db-rescan/fresh-archive-evidence/tenant/host.verified.json) |
| 平台 `24a635d6…` / `0d24d197…` | Alpine 3.24.1，29 个 OS 包，库龄约 4 小时 30 分。**HIGH 0，CRITICAL 0，通过本地 OS 扫描门槛**。重试直接核对原存储配置和清单字节，再逐层核对解压后的 SHA-256，由现行平台门槛验证扫描原文。 | [原始报告](../outputs/t42-fresh-db-rescan/fresh-platform-archive-evidence/platform/os-scan.json) · [宿主验收](../outputs/t42-fresh-db-rescan/fresh-platform-archive-evidence/platform/host.verified.json) |

**范围对照。** 本轮补充取材限获批的 2 个匿名 HTTPS GET，两批累计 4 个请求。两份应用镜像均沿用原配置及清单摘要，扫描前后回读一致。两份本地 tar 的配置和按序解压的镜像层均与原镜像匹配，Trivy 原始报告也回报相同配置摘要和有序层摘要。扫描用原 CentOS 的隔离网络命名空间，仅有关闭的回环接口，无 IPv4 或 IPv6 路由。四份临时移开的既有扫描副本已按原路径恢复并核对摘要、大小、属主和权限。AWS 请求、真实数据库连接尝试及成功、镜像发布、安装和真实领单均为 0。 [回执与归档校验](../outputs/t42-fresh-db-rescan/fresh-platform-archive-evidence/platform/archive.verified.json) · [断网证明](../outputs/t42-fresh-db-rescan/fresh-platform-archive-evidence/platform/network.json) · [临时副本恢复](../outputs/t42-fresh-db-rescan/guest-scratch-space.restored.json)

**剩余项与唯一下一步。** T4.2 保持**进行中**，当前暂不能批准安装。唯一继续点是核对租户三项 HIGH 的可用修复，离线重建并复扫修复后的租户候选。若修复输入需要联网，按准确对象另批。正式 ECR 回执、RDS 密钥和验证来源、执行权限和既有 Cell 输出消费者的现场证据，以及试装预算、窗口及撤回条件仍按原试装清单待证或待批。 [试装待批事项](#t42-shared-trial-input-decision)

<a id="t42-shared-trial-tenant-os-repair"></a>

**2026-11-27 租户 OS 修复输入核对（温尼伯）。** 用户要求开始下一步。核对现有 SpeedFeast 租户 Debian 13.7 镜像 `7608ff3d…`／`bf358228…`，实测构建目录及冻结租户 Dockerfile 字节一致，均固定 Distroless `cc-debian13:nonroot` 索引 `sha256:cb87acc574abe719b6e5c547384defa2f7b1f24af9605d3f618cf852495d8be2`。两仓、现有归档目录和自行启动的原 CentOS 来宾未找到可验的 Debian 13 修复包或新版基础镜像。来宾列出了原租户镜像，未列出带 Distroless 标签的新版基础镜像。复核现有报告 SHA-256 和两个实际安装版本。 [本地核对回执](../outputs/t42-tenant-os-remediation/local-inputs.verified.json) · [原扫描](../outputs/t42-fresh-db-rescan/fresh-archive-evidence/tenant/os-scan.json)

| 修复对象 | 本轮最后确认 | 缺证 |
|---|---|---|
| `libssl3t64`，CVE-2026-107494、CVE-2026-124709 | 新库报告均为 `fix_deferred`，已安装 `3.5.7-1~deb13u3`。11 月 21 日回执只确认当时 CVE-2026-124709 仍影响 Debian 13，12 月 1 日是当时 OpenSSL 上游计划。 | 两项在 Debian 13 的实际修复版本，以及包含修复包的官方 amd64 基础镜像。 |
| `libzstd1`，CVE-2026-124851 | 新库报告给出 `1.5.7+dfsg-1+deb13u1`，现有镜像安装 `1.5.7+dfsg-1`。 | 官方 Debian 修复状态及含修复包的可验证基础镜像。 |

**一次待批取材范围。** 8 分钟，最多 **30 次匿名 HTTPS GET**。先对 `security-tracker.debian.org` 的三个准确浏览路径 `/tracker/CVE-2026-107494`、`/tracker/CVE-2026-124709`、`/tracker/CVE-2026-124851` 各读取一次。若任何一项缺 Debian 13 修复版本证据，完成其余 Tracker 请求后停止。三项均有修复版本才读取 `gcr.io/v2/distroless/cc-debian13/manifests/nonroot` 一次。索引须有唯一 Linux/amd64 子清单且版本有变化，再读取其固定子清单一次、固定配置一次，并按该清单最多读取 24 个实际需要的固定层。先核对响应和清单的摘要及字节数，层须同一仓库、总计不超过 64 MiB。用包数据库和实际库文件核对三个修复，任一不符即停止。全批不携带凭据，不跟随跳转，不重试或更换来源。 [本地固定镜像核对的既有做法](aws-instance-release-app-zlib-fix-20261114.md#唯一运行修改)

**范围、剩余项与唯一下一步。** 本轮仅核对本地材料及原来宾，公开请求、AWS 调用、真实数据库连接、镜像重建、复扫、发布、安装和真实领单均为 0。当前停在输入证据，维持**进行中**。唯一继续点是审批并执行上述整批定向官方取材。拿到符合条件的基础镜像后，才固定新版租户输入并离线验证新摘要。完整 Dockerfile 重建仍需核对已锁定的构建基础镜像与 Linux TypeScript 7.0.2。保留现有安全门槛，原单次 Sandbox 例外不适用本候选。 [试装待批事项](#t42-shared-trial-input-decision)

<a id="t42-shared-trial-tenant-debian-result"></a>

**2026-11-27 获批的租户官方修复核对回执（温尼伯）。** 批准范围是 8 分钟、最多 30 次匿名 GET。实际在 **11:51:38–11:51:40** 对三个指定 Debian Tracker 路径各读一次，均 HTTP 200。初次解析未识别源包列留空的续行，三项请求均按原范围完成。保留原回执，修正本地解析后用已保存的三个原始响应离线重读，复核时间、次数、字节数和 SHA-256，无追加请求。 [原始请求日志](../outputs/t42-tenant-os-remediation/approved-20261127/requests.ndjson) · [原始取材回执](../outputs/t42-tenant-os-remediation/approved-20261127/intake.receipt.json) · [离线核验回执](../outputs/t42-tenant-os-remediation/approved-20261127/tracker.verified.json)

| CVE／Debian 源包 | Debian 13 trixie | Debian 13 trixie (security) | 本轮结果 |
|---|---|---|---|
| CVE-2026-107494／`openssl` | `3.5.9-1~deb13u1` 受影响 | `3.5.7-1~deb13u3` 受影响 | 无明确修复版本。 [官方页面](https://security-tracker.debian.org/tracker/CVE-2026-107494) · [原始响应](../outputs/t42-tenant-os-remediation/approved-20261127/CVE-2026-107494.html) |
| CVE-2026-124709／`openssl` | `3.5.9-1~deb13u1` 受影响 | `3.5.7-1~deb13u3` 受影响 | 无明确修复版本。 [官方页面](https://security-tracker.debian.org/tracker/CVE-2026-124709) · [原始响应](../outputs/t42-tenant-os-remediation/approved-20261127/CVE-2026-124709.html) |
| CVE-2026-124851／`libzstd` | `1.5.7+dfsg-1` 受影响 | `1.5.7+dfsg-1+deb13u1` 已修复 | 已确认 Debian 安全更新版本，尚未取得或安装至租户候选。 [官方页面](https://security-tracker.debian.org/tracker/CVE-2026-124851) · [原始响应](../outputs/t42-tenant-os-remediation/approved-20261127/CVE-2026-124851.html) |

**范围、剩余项与唯一下一步。** 三项全部有修复版本的前提未满足，本批在 Debian 阶段结束。实际 Debian GET 3 次，Distroless GET、跳转、重试、AWS 调用、真实数据库连接、候选重建、复扫、发布、安装和真实领单均为 0。T4.2 保持**进行中**，当前暂不能批准安装。唯一继续点是等两项 Debian 13 官方修复版本可核验后，另批同系列 Distroless 取材。后续取材仍须证明实际 amd64 包和库文件，取得后才可重建并复扫。试装前其它输入和现场证据继续保留在原清单。 [试装待批事项](#t42-shared-trial-input-decision)

<a id="t42-shared-trial-tenant-sandbox-ssl-exception"></a>

**2026-11-27 Sandbox 测试例外（温尼伯）。** 用户指示接受两项 OpenSSL 漏洞，以继续本次测试。例外限本次 T4.2 的 SpeedFeast 租户 Debian 13 `linux/amd64` Sandbox 测试候选，准确匹配 Debian 数据源、`libssl3t64`、`HIGH` 与 CVE-2026-107494 或 CVE-2026-124709。两项继续完整记录在原始扫描结果。仍以新鲜库扫描所有 OS 包，`libzstd1` 的 CVE-2026-124851、其他 HIGH 和全部 CRITICAL 仍须通过。正式发布继续应用现有门槛。测试例外随本次试装结束失效，现场动作仍须另批并固定实际候选摘要。 [Debian 官方核对回执](#t42-shared-trial-tenant-debian-result)

**下一批取材待批。** 复用前轮已封存的 Debian 13 安全仓 zstd 修复证据，目标版本为 `1.5.7+dfsg-1+deb13u1` 或经版本比较确认较新的相容 Debian 13 版本。申请 8 分钟、最多 **27 次匿名 HTTPS GET**，只访问 `gcr.io/v2/distroless/cc-debian13` 的同仓库对象。读 `/manifests/nonroot` 一次。索引和唯一 Linux/amd64 子清单须与当前固定镜像有变化，再读其固定子清单和配置各一次，并按清单最多读 24 个实际需要的固定层，层累计最多 64 MiB。核对摘要、大小、`65532` 非 root 配置以及 Debian 包库存和 amd64 库文件。若当前镜像摘要未更新、响应需跳转或 zstd 仍缺修复，就停止。不携带凭据，不跟随跳转，不重试或使用备用来源。前轮 8 分钟范围已经结束。 [既有取材回执](#t42-shared-trial-tenant-debian-result)

**本轮离线回执。** 对固定租户配置 `7608ff3d…`／清单 `bf358228…` 的扫描原文复算 SHA-256。原始结果仍为 HIGH 3／CRITICAL 0，正式门槛仍未通过。在本次 Sandbox 风险认定中准确接受两项 OpenSSL HIGH，剩余阻塞只有 `libzstd1` 的 CVE-2026-124851。离线检查证明同一 CVE 的 CRITICAL、其他 HIGH、错包及错源均不适用例外。源码、扫描器和发布门槛无改动。本轮公开请求、AWS 调用、真实数据库连接、镜像重建和复扫、发布、安装和真实领单均为 0。T4.2 保持**进行中**。唯一继续点是审批并取得含 zstd 修复的官方同系列 Distroless 镜像，之后再按新候选实际摘要验证。 [原始租户扫描](../outputs/t42-fresh-db-rescan/fresh-archive-evidence/tenant/os-scan.json) · [离线例外回执](../outputs/t42-tenant-os-remediation/sandbox-openssl-exception.verified.json)

<a id="t42-shared-trial-tenant-zstd-gcr-result"></a>

**2026-11-27 获批的 GCR 取材回执（温尼伯）。** **12:14:06–12:14:08** 实际发出 4 次匿名 GET。索引、唯一 Linux/amd64 子清单和配置均返回 200，按封存字节复核 SHA-256 和清单描述符。新版索引 `sha256:29ee70762214fe8190cea04ef1c0a84a8365879e047ce8f911ae5a5ab2355fa2`、子清单 `sha256:183a1ca2168a459d8579d0cbaa83b70e85a574616c44bee6f923f740f945756c`、配置 `sha256:ce91c97f8c172f1efc04b51484c1bf4a8ba828d8c1112dd2c96d530fcb252a6a`，配置为 Linux/amd64 和 UID 65532。第一个层返回 HTTP 302，立即停止。取材器未记录跳转目标，亦未跟随。 [请求日志](../outputs/t42-tenant-os-remediation/zstd-gcr-20261127/requests.ndjson) · [取材回执](../outputs/t42-tenant-os-remediation/zstd-gcr-20261127/intake.receipt.json)

**离线缩小续取范围。** 官方新配置描述 21 层。复算已有租户归档字节及逐层解压 SHA-256，与新配置的有序 diff ID 对照，17 层内容已有本地匹配，剩余四层合计 **8,663,859 字节**。本地复用以解压内容摘要为依据，官方压缩层摘要仍保留作原清单来源证明。当前未取得变化层中的 zstd 库文件和包版本。 [逐层核对](../outputs/t42-tenant-os-remediation/zstd-gcr-20261127/layer-comparison.verified.json)

| 层序号（从 0 起） | 待续取的 GCR 压缩层 SHA-256 | 字节 |
|---|---|---:|
| 0 | `47022ed985f76a5fc9035a24238b283fb1b3e1e27bee9de15b134cdbb39bcfea` | 124,560 |
| 13 | `2bbca3501723600c3ece1ece8f9cda2ba3247c78d36e247516a41915d07084c0` | 5,078,959 |
| 14 | `00918fc7517485eb1b11624634e4263b03fdb8468079f693d88a883e321eb631` | 3,087,287 |
| 15 | `7c99b5774dc0ec8700e207cadc616517b6e3b95913855c7a4d06ff36563bd5b3` | 373,053 |

**四层续取待批。** 申请 8 分钟、最多 **8 次匿名 HTTPS GET**，分别读取同仓库 `gcr.io/v2/distroless/cc-debian13/blobs/sha256:<表列摘要>` 一次。仅当准确层请求的响应给出 HTTPS 跳转，才允许跟随一次。目标限 `gcr.io` 同源，或由该响应直接指定的 `storage.googleapis.com` 对象交付地址。其它来源、第二次跳转或任一核验不符即停止。跳转地址的查询参数仅在该次请求中使用，回执只记来源和结果。无本机凭据、重试、备用源或索引／配置重读。用已锁定的压缩摘要、字节数及解压 diff ID 核对四层，再查 `libzstd1` 的 Debian 13 amd64 包库存和实际库文件。目标修复版为 `1.5.7+dfsg-1+deb13u1` 或经核对的更新相容版本。 [续取所用固定描述符](../outputs/t42-tenant-os-remediation/zstd-gcr-20261127/layer-comparison.verified.json)

**范围、剩余项与唯一下一步。** 本轮 GCR GET 4 次，Debian 请求、跟随跳转、重试、AWS 调用、真实数据库连接、镜像重建和复扫、发布、安装和真实领单均为 0。现有租户仍为 HIGH 3／CRITICAL 0，T4.2 保持**进行中**。唯一继续点是审批并续取已锁定的四个层。修复证据通过后再以合成运行和新鲜库断网扫描验证新租户候选，继续保留本次 Sandbox 例外及正式发布门槛。 [Sandbox 测试例外](#t42-shared-trial-tenant-sandbox-ssl-exception)

<a id="t42-shared-trial-tenant-zstd-layers-verified"></a>

**2026-11-27 四层续取回执（温尼伯）。** **12:33:33–12:33:38** 实际执行 8 次匿名 GET。四个固定层各发一次请求，均返回 302。各跟随一次至同源 `gcr.io` 后均返回 200。压缩字节合计 **8,663,859**，四层均通过压缩 SHA-256、压缩大小及解压后 diff ID 校验。续取沿用封存索引、Linux/amd64 子清单、配置及 17 层相同的解压内容。所有请求均留在 `gcr.io`。跳转查询参数只用于对应的请求，回执只记录来源主机和结果。 [请求日志](../outputs/t42-tenant-os-remediation/zstd-resumed-20261127/requests.ndjson) · [续取及分层回执](../outputs/t42-tenant-os-remediation/zstd-resumed-20261127/intake.receipt.json)

**修复验收。** 按新配置的全部 21 层顺序核验包状态和库文件，没有后续层覆盖该路径。第 15 层的 `var/lib/dpkg/status.d/libzstd1` 声明 `amd64` 和 `1.5.7+dfsg-1+deb13u1`，达到已封存的 Debian 13 安全修复版本。实际库文件为 amd64 ELF，SHA-256 `2b6086dc619ad12d716a5a6a6cec162b7ff9a71bd772b1d07b51751c503afefd`，`libzstd.so.1` 指向该文件。用已保存的层在无新增请求的情况下独立复算，结果一致。 [离线包核验](../outputs/t42-tenant-os-remediation/zstd-resumed-20261127/zstd-package.verified.json) · [已封存 Debian 修复证据](#t42-shared-trial-tenant-debian-result)

**范围、剩余项与唯一下一步。** 取材和输入核验已完成，T4.2 整体保持**进行中**。本轮索引、清单、配置重读、Debian 请求、重试、AWS 调用、真实数据库连接、镜像重建和复扫、发布、安装、真实领单均为 0。唯一继续点是用核验输入离线生成 Sandbox 租户候选，并对同一摘要做合成运行和新鲜漏洞库 OS 扫描。封存官方修复输入与最终租户镜像是两个验收点，原租户扫描继续对应原摘要。两项 OpenSSL 例外限本次 Sandbox；正式发布继续执行完整门槛。 [Sandbox 测试例外](#t42-shared-trial-tenant-sandbox-ssl-exception) · [试装待批事项](#t42-shared-trial-input-decision)

<a id="t42-shared-trial-tenant-sandbox-candidate-verified"></a>

**2026-11-27 Sandbox 租户同摘要验收回执（温尼伯）。** 用已封存 Distroless 的四个变化层及 17 个相同解压层内容重组基础镜像，原冻结租户的 18 个应用层、应用运行配置和源码归属保持。按有序 diff ID 核验全部 39 层，独立回读和重复计算均得到相同 OCI 结果。配置 `sha256:e5742b61e177e862ef1e9986aa20265366e841e5caa83f24c5ae3946a7cf0579`，清单 `sha256:a9fdabdca32e263d058602e126c321229478faaf9194e9aadfdb6ec07bfddc3f`，压缩归档 SHA-256 `43e3d3c30eb4483cf1a7f272ed0380aed797217be331af6d56e775a792bc60bd`。本地候选采用 OCI 分层重组，本轮完整 Dockerfile 构建次数为 0。 [组装回执](../outputs/t42-tenant-os-remediation/sandbox-candidate-20261127/assembly.verified.json) · [zstd 修复层回执](#t42-shared-trial-tenant-zstd-layers-verified)

**合成运行通过。** **12:52:00–12:53:54** 在原 CentOS 来宾本地加载候选，运行和扫描前后回读均与上述配置和清单一致。只读容器和禁拉取模式下通过 Linux/amd64 非 root、Node 24.18.0、原生 bcrypt、付款路由语法、合成 RDS TLS 配置及拒绝错误 TLS、租户错执行域拒绝和实际 zstd 版次／动态链接／库文件摘要核验。合成夹具网络连接尝试和数据库连接均为 0。 [合成运行回执](../outputs/t42-tenant-os-remediation/sandbox-checks-20261127/guest-evidence/runtime.verified.json) · [来宾同摘要回读](../outputs/t42-tenant-os-remediation/sandbox-checks-20261127/guest-evidence/isolated-result.json)

**新鲜库 OS 扫描通过本次 Sandbox 口径。** 固定 Trivy 0.75.0 和已封存 v2 漏洞库，扫描时库龄约 **5 小时 49 分**，扫描前后库摘要一致。原始报告为 Debian 13.8、14 个 OS 包、**HIGH 2／CRITICAL 0**，确认 `libzstd1=1.5.7+dfsg-1+deb13u1` 且 CVE-2026-124851 消失。两项 HIGH 均为 Debian `libssl3t64=3.5.9-1~deb13u1` 的 CVE-2026-107494、CVE-2026-124709，按本次 Sandbox 例外接受。原始报告保留两项，正式发布门槛未通过。宿主独立核对运行和扫描的配置、清单和归档摘要。 [原始扫描](../outputs/t42-tenant-os-remediation/sandbox-checks-20261127/guest-evidence/scan/os-scan.json) · [联合验收回执](../outputs/t42-tenant-os-remediation/sandbox-checks-20261127/guest-evidence/scan/host.verified.json) · [Sandbox 两项例外](#t42-shared-trial-tenant-sandbox-ssl-exception)

**范围、剩余项与唯一下一步。** 候选和证据经 VMware Guest Operations 本地传递，测试进程处于仅有关闭回环接口、无 IP 路由的网络命名空间。漏洞库临时挂载已卸载。外部请求、AWS 调用、真实数据库连接、发布、安装和真实领单均为 0。T4.2 整体保持**进行中**。唯一继续点是在原试装清单一次审定 Sandbox 候选发布和现场试装的剩余输入与批准范围。待证项仍含两仓固定 ECR 回执、RDS 密钥和验证来源、实际权限、预算及窗口和撤回选择。 [断网证据](../outputs/t42-tenant-os-remediation/sandbox-checks-20261127/guest-evidence/job-network.json) · [试装待批事项](#t42-shared-trial-input-decision)

<a id="private-network-history"></a>

<details>
<summary>2026-11-26 全私网方案原第 5.2、5.3 节（仅供追溯）</summary>

### 5.2 从实际工作负载核验私网路径

两套 RDS 部署在私有子网，关闭公开访问。控制库优先放在平台 VPC，租户库优先放在租户 API 所在的 Cell VPC。实例数量、规格与可用区配置按租户隔离、恢复目标和费用审定。跨 VPC 优先复用已验证的私网连接。采用对等连接时核对 CIDR 无重叠、双向路由、DNS 解析和适用的安全组规则。[RDS 私网接入](https://docs.aws.amazon.com/AmazonRDS/latest/gettingstartedguide/security-public-private.html) · [VPC 对等连接限制](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html) · [跨 VPC 安全组引用](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-security-groups.html)

本表按阶段取证。T4 从已批准、能代表实际宿主网络和身份的位置验证环境，分别记录配置和实连。T5 用正式子进程核验本单资源、租户接口和业务结果。

| 调用方 → 目标 | 私网路径 | 通过条件 |
|---|---|---|
| Web 主进程与开通子进程 → 控制库 | PostgreSQL TCP 5432。仅对应来源安全组可达控制库的 RDS 私有端点。 | T4 从已有获批位置验证私网解析、RDS CA、端点主机名、库名和角色权限。T5 记录本单在实际控制库中的领取及回读。[RDS PostgreSQL TLS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html) |
| 租户 API、开通子进程 → 对应租户库 | PostgreSQL TCP 5432。分别授予租户应用、开通管理、只读核验所需权限。 | T4 验证私有端点、TLS、数据库归属及授权边界，包括拒绝越权访问。T5 核验本单子进程实际初始化的租户库及本单租户身份。 |
| Web／租户 API 的 Fargate → ECR、S3 | 宿主部署和租户服务启动时按固定摘要拉镜像，镜像层走本区域 S3 网关。 | T4 验证拉取依赖。T5 记录 Web 宿主和实际租户镜像、本单子进程启动和退出。子进程复用现有 Web 镜像。 |
| 开通子进程 → 基线、证据和 AWS 服务 | 沿用 S3 固定版本对象、DynamoDB 归属核验及受控 CloudFormation 调用。Inspector 仍需定向查询租户 ECS、ECR、负载均衡、RDS 等。 | 从实际 Web 宿主核对所需端点、解析、TLS、IAM 和资源策略。Web 本地启动子模块不产生旧 Launcher 通知及开通专用 ECS 启动请求。 |
| Inspector → Route 53 API | 在加拿大中部区评估连接到美国东部（弗吉尼亚北部）Route 53 服务的跨区域接口端点 `com.amazonaws.route53`。 | T4 核对获准的私网端点、DNS、TLS 和指定托管区的读取权限。T5 由本单子进程内的 Inspector 执行本单的 `ListResourceRecordSets` 核验。[Route 53 私网 API](https://aws.amazon.com/about-aws/whats-new/2025/11/amazon-route-53-dns-service-aws-privatelink/) |
| 开通子进程 → 租户 API | 通过 Cell 私网入口做 HTTPS 443 健康检查和 mTLS 8443 配置下发。原监听器若仅公网可达，先评审可复用的私网入口及确需增加的内部负载均衡差异。 | T4 核对内部 ALB、监听器、DNS、证书及 Trust Store 的配置。T5 由 Management 经 8443 向本单租户下发配置，Inspector 经 443 查 `/health`、`/ready`，并独立核对配置生效及租户归属。客户公开业务入口及 SaaS Web 的 Stripe 收发按各自用途验证。[负载均衡器的访问范围](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html#load-balancer-scheme) |

父子进程共享 Web 任务的 ENI、子网和安全组。安装前把现行 Web 入站、Stripe 等既有出站、子进程允许的私网目的地和 GitHub 阻断逐项对照。所需环境证据必须来自适用位置。原开通专用子网无公网默认路由的证据不能转记给 Web，若共享宿主无法满足原限制，记待决定并停止云端安装。本次变更未批准新的公网路径。客户公开入口和内部 ALB 的 443／8443 仍按各自用途核验。

### 5.3 哪些公网配置退出

原 T4 公网候选已撤下，差异保留在历史提交 `f79dd080`。拟议资源在新模板中直接剔除。若发现已部署的专用资源，在两库切换、私网验收通过且确认无其他使用者后，按归属栈另审退役。

| 原配置 | 在新方案中如何处理 |
|---|---|
| 开通专用 NAT、EIP 和默认路由 | 从安装差异剔除 `FirstOpenZonalNat`、`FirstOpenEgressAddress`、`FirstOpenDefaultRoute` 及专用子网、路由表关联和回程路由。实际退役后核对 NAT 删除、EIP 单独释放、路由无失效目标。[NAT 删除和 EIP 释放](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-working-with.html) |
| 开通专用公网防火墙与旧放行规则 | 在候选模板中剔除仅供此路径的 Network Firewall、端点、专用子网和 Resolver DNS Firewall 关联。T4.3 核对 AWS 开通路径到 Neon HTTPS、Express 公网 writer 和旧公网控制入口的回退依赖。T4.4 只退役获批的 AWS 开通专用放行。本地 SaaS 的 Neon 连接、用户的租户本地数据库及其访问配置均保留。 |
| Web、Cell 共享资源与迁移回退资源 | 逐项记录归属、使用者、保留原因及复审条件。只清理已确认专用且获批的对象。T4.4 复查路由、实际环境连通和退役回执，账单可用时核对常驻费用。正式子进程的退出回执归 T5。 |

</details>

以下日期记录按当时模型保留。独立开通 ECS、双 VPC 全私网、两台 RDS、原报价、已用窗口及旧清单中的“当前”“待批”“唯一下一步”均为历史。续作以本节顶部、对应行及正式变更为准。

#### T1 本轮记录（2026-11-24，温尼伯）

- **完成项** [平台镜像](../ops/platform-hosting-v1/Dockerfile)保留原 Web 默认命令，构建时装入单一[开通入口](../ops/platform-hosting-v1/first-open.ts)。入口只接收执行编号，模拟资源下依次执行 Worker、Management、Inspector。复用原待开通任务与首版校验、领取 SQL、受租约约束的开通步骤及技术核验。Inspector 新读目标资源和应用配置，结果记为本进程技术自检。原 GitHub 首开工作流保留供追溯，本轮未派发或变更工作流。
- **证据** [同入口回归](../tests/deployment-s3-worker.test.ts)和[技术自检回归](../tests/ecs-first-open-inspector.test.ts)覆盖单次领取和顺序、无批准或依赖时停止、Management 失败即停止、自检不符时保持待开通。六个相关测试文件共 116 项，115 通过，1 项因历史私有回执未随源码提供而跳过。全量 TypeScript、定向 ESLint、[Dockerfile 合同测试](../tests/platform-hosting-v1.test.mjs)和差异检查通过。本机隔离构建同时产出 Web 和开通入口，Web 默认入口报告 `PLATFORM_HOSTING_READY loopback`。编译出的 `first-open.mjs` 在无 GitHub 配置的环境通过同入口的 3 项模拟回归，直接启动也已验证无效参数和缺依赖均退出。单独编译验证的开通产物 SHA-256 为 `6514037077722949131e43736f6fe27c4145a7b7f063827d53c7f3f1eb4a7edd`。当前证据来自本机工作区。
- **剩余项** 固定后端生命周期程序及其依赖、`pg_restore` 16.14、Python 和 CA 信任链尚未在镜像内封装核验。当前可执行入口在缺少镜像依赖或运行适配时关闭。本机无可用容器运行时，未取得同一镜像实际启动两个入口的证据。平台托管相关检查中，既有冻结闭包断言与当前 87 项基线不符，内容指纹核对与改动前一致。Web 本机回环检查受沙盒阻挡。
- **下一步** 只继续 T1，补齐固定依赖及镜像自检，在可用容器环境离线验证同一镜像摘要的 Web 默认启动和开通样例。AWS 调用、IAM 安装及真实任务领取均为 0。

#### T1 镜像依赖与双入口验收继续记录（2026-11-24，温尼伯）

- **完成项** 将后端提交 `b9ca2138738900afc23a6a2ddce141b37a1f0a31` 中生命周期程序所需的 28 个源码、固定迁移和校验文件收进[固定包](../ops/platform-hosting-v1/first-open-backend/manifest.json)。44 项 npm 依赖沿用同一提交的锁定版本和完整性摘要。[Dockerfile](../ops/platform-hosting-v1/Dockerfile)接入原生 Alpine `pg_restore` 16.14、匹配的 `libpq`、Python 及 CA 依赖，增加非 root、断网的镜像依赖自检。Web 默认启动命令沿用原入口。新增[同镜像验证入口](../ops/platform-hosting-v1/verify-first-open-image.mjs)，使用同一 Linux/amd64 镜像配置摘要，在断网容器内验证 Web、开通命令的依赖门槛和三个开通模拟用例。
- **证据** 28 个文件均与原 Git blob 字节一致，固定包清单 SHA-256 为 `e4b1d2a13741fdbf128e5690bc262128efb567cf947eb059dca3e97452828a01`。清洁安装的锁定包通过生命周期模块加载、固定 SQL 和 5 个 ATS 根校验。版本检查复用原后端谓词，本机 `pg_restore` 16.14 输出已核对。官方 Alpine 工具镜像索引摘要 `57c72fd2…` 逐字节复算通过，Linux/amd64 子摘要为 `sha256:7a396fd264a2067788b6551122b50f162bf6136312c7fc9d74381cb92c648382`。固定包回归 2/2、Dockerfile 合同 1/1、首开关联回归 115 通过／1 历史回执跳过，TypeScript、定向 ESLint 及入口编译通过。[官方工具镜像](https://hub.docker.com/layers/library/postgres/16.14-alpine3.24/images/sha256-7a396fd264a2067788b6551122b50f162bf6136312c7fc9d74381cb92c648382)
- **剩余项** 本机验收脚本在 `T1_LOCAL_DOCKER_ENOENT` 停止。自动审批拒绝启动用于验证的临时 Alpine 虚拟机，理由是未识别到这项主机操作的授权。尚未完成最终镜像构建、镜像内原生工具实测及同摘要双入口启动，当前没有最终镜像摘要。AWS 调用、IAM 安装、真实任务领取和开通均为 0。
- **下一步** 只继续 T1。在获得临时 Linux 构建环境授权或现有 Linux 容器环境后，构建同一镜像并执行断网双入口验证，将镜像配置摘要与两入口回执写回本节。
- **VMware 接续** `vmrun list` 报告运行中来宾为 0。清单记录的三台 CentOS 均指向当前不可访问的 `I:` 盘，宿主机只读复核也未找到登记的 `.vmx`。已准备并核验 2,148 个源码和测试文件的本地传输包，SHA-256 `533be84599e598133dc9d4b6d6f7cfce55d9f438d11a995bfb097a1d4632bb04`。待确认可用来宾及访问方式后继续构建和断网验收，T1 仍为进行中。

#### T1 完成记录（2026-11-24 16:45:42，温尼伯）

- **完成项** 在用户指定的 CentOS 10 VMware 来宾，用现有 Podman 5.5.1 和 Buildah 1.40.1 从已核验的源码包构建 Linux/amd64 镜像。镜像内非 root 用户的断网依赖自检通过。适配后的[验收脚本](../ops/platform-hosting-v1/verify-first-open-image.mjs)固定同一镜像配置摘要，所有验收容器均禁止联网和镜像拉取，根文件系统只读。
- **证据** 回执为 `T1_OFFLINE_SAME_IMAGE_PASSED`，镜像清单摘要为 `sha256:efd10bd4228bcc87ca6ef05e3822c019ae86b2594bc2a147b0ac1b04ca20fa1a`。Web 默认命令通过健康、登录页、管理和 API 防护及静态资源检查。开通入口加载固定后端、两份迁移程序和 5 个 ATS 根，核对 `pg_restore` 16.14 与 Python 3.14.10。直接命令通过依赖门槛后按预期返回 `ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE`。注入模拟资源的同进程开通回归 3/3 通过，覆盖单次领取和步骤顺序、缺少批准或依赖时停止、Management 失败时停止、自检失败时不激活。
- **原件** 构建源码包 SHA-256 `533be84599e598133dc9d4b6d6f7cfce55d9f438d11a995bfb097a1d4632bb04`。验收脚本的 Podman 适配、绝对模块路径和 TAP 输出修正用于来宾验收，源码 SHA-256 `f43aa4bffdbfff08aa4d37c52824e8669d9681a4b99cbf50459c71071db599a3`。镜像构建和两次验收工具停止记录保留。最终回执存于来宾 `/var/tmp/techlong-t1.1gSw4LMS/same-image.verified.json`，SHA-256 `26c8ffc168607f6fa8aa82f7f505fa57b9138036ba5d85a907aeccc591b134ac`。
- **剩余项与下一步** T1 的离线验收要求已满足，本轮在 T1 收尾。验收容器已清理，镜像及回执保留在来宾。AWS 调用、IAM 安装、GitHub 首开派发及真实开通均为 0。

#### T2 完成记录（2026-11-24，温尼伯）

- **完成项** 实例列表和详情按实例展示「批准并开通」、当前状态、执行编号和「查看开通过程日志」。审批只接收路径的实例 ID，按现有平台管理员权限与控制库里的已付款订单、工作区、待审任务和已验证版本核对。审批、单实例启动意图及首条日志在同一事务写入。日志仅投影当前实例的执行阶段、安全错误码和固定去敏原因。[管理页面](../app/admin/instances/page.tsx) · [审批接口](../app/api/admin/instances/[instanceId]/first-open/route.ts) · [增量迁移 0011](../db/postgres-migrations/0011_first_open_execution_approval.sql)
- **证据** 在本机临时回环 PostgreSQL 16.14 中先创建旧版 A、B 两条待开通实例，再应用迁移 0011。两名管理员用独立连接并发批准 A，只留下 1 条启动意图及 1 条审批日志，均返回同一执行编号。B 继续待开通，两条原任务均未领取。执行中和失败后再点返回原进度。未付款、版本撤回、普通客户、禁用管理员、跨源提交和篡改请求均被拦截。首日志插入失败会回滚意图。数据库只读事务内成功读取 A 的模拟部署失败日志，原始错误未外露，B 无 A 的日志，读取前后数据库快照一致。[原生 PostgreSQL 与 HTTP 回归](../tests/first-open-admin-postgres.test.mjs)
- **配套检查** 应用断网构建和真实入口的匿名 GET／POST 及跨源 POST 检查通过。离线 React 渲染覆盖等待调度、待开通、失败和空日志。TypeScript、定向 ESLint 与关联回归通过，关联回归 44 项通过、1 项原需专用 PostgreSQL 配置的旧购买测试跳过。Edge 未生成视口截图，页面证据采用实际组件离线渲染。
- **剩余项与下一步** T2 的离线验收条件已满足，本轮在 T2 收尾，等待后续指示。生产数据库迁移、生产授权、AWS 调用、IAM 安装、任务领取和真实开通均为 0。

#### T3 完成记录（2026-11-24，温尼伯）

- **完成项** 复用 T2 的实例审批和启动意图，调度器先在控制库保留唯一启动，再以执行编号作为 `clientToken` 向固定模拟 ECS 请求 `count=1`，保存对应 task ARN。开通入口核对 task ARN、审批、版本和持有任务后只领取一次，同一进程按 Worker、Management、Inspector 顺序执行。激活在一条 PostgreSQL 语句中写入实例与访问地址、部署、任务、首版 `revision=0`。新连接读回四项绑定后才记录确认事件，后台和客户页面按此显示结果。[启动迁移 0012](../db/postgres-migrations/0012_first_open_dispatch.sql) · [任务入口](../ops/platform-hosting-v1/first-open.ts) · [激活与回读](../lib/deployments/execution/ecs-first-open-completion.ts)
- **正常证据** 隔离的本机 PostgreSQL 16.14 使用合成付款和 A、B 两实例。A 的审批、唯一模拟启动、领取、迁移、API 部署、重新采样的同进程自检、原子激活和页面状态绑定到一个执行编号。后台回读「已开通」，客户页面的数据与入口判定均开放 A；首版摘要、实例、任务与执行编号匹配。B 的实例、部署和任务逐行保持原值。两个连接并发调度、再次点击、再次调度、重复进入任务和只读查日志均未产生第二次启动或开通。[原生 PostgreSQL 用例](../tests/first-open-t3.fixture.mjs)
- **故障证据** 启动回包丢失显示「结果未确认」，任务未领取。已知迁移失败和自检镜像摘要不符各自在当前步骤显示「失败」，后续阶段未执行。提交回包丢失和只读回包丢失时，四项原始写入实际已提交，后台仍显示「结果未确认」，客户仍待开通且没有访问地址。另注入部署更新被截断的故障，数据库回滚全部四项写入，页面保持「结果未确认」。所有场景的重复调用保持原执行与原结果；公开日志没有模拟私密值。
- **配套检查** 源码入口与离线构建产物均通过正常加六种故障轨迹；测试入口为 `FIRST_OPEN_T3_PG_BIN` 配合 `tests/deployment-s3-worker.test.ts` 的 `T3 offline` 用例，设置 `FIRST_OPEN_T3_COMPILED=1` 使用构建产物。开通产物 SHA-256 `13aa671af7189e8b3199b4851d66c59c879ee0685b6bb32093a0ebf05af5f59b`。T2 的原生 PostgreSQL 回归、TypeScript、定向 ESLint、断网应用构建及 Dockerfile 合同检查通过。关联回归 119 项通过、2 项跳过，其中 T3 原生用例已单独通过，另一项缺历史私有回执。历史平台冻结闭包用例仍因旧指纹断言失败；本轮及改动前均为相同摘要与 87 项源文件。
- **剩余项与下一步** T3 的离线验收已完成，本轮在 T3 收尾。面向 AWS 的运行适配、任务启动时序、安装及权限仍待另审。AWS 调用、生产数据库迁移、IAM 安装、真实任务领取和开通均为 0。T4 等用户另行确认。

#### T4 方案整合记录（2026-11-24，温尼伯）

- **完成项** 已将双库迁移、应用适配、私网访问、旧公网配置退役及验收顺序纳入第 4–6 节。本轮交付为文档整合。
- **证据** 对照合并前的提交 `e67b4d69`，T1–T3 的三行完成标记和本节全部原始过程记录逐字节一致。第 6 节与跟踪表的阶段编号和依赖已核对，总方案、原草案及两本主线文档当前段落的 62 处本地引用检查通过。[原始变更草案](saas-first-open-rds-postgresql-private-network-change.md)
- **剩余项** T4.1–T4.4 均待实施，尚无新库迁移、真实安装或私网验收回执。T5 待另审。
- **下一步** 待启动 T4.1 时，仅用合成数据完成双库适配与离线迁移验证，并将结果写回 T4.1 行。

#### T4 实施前的文档审查记录（2026-11-24，温尼伯）

- **范围与交付** 本轮只审查并修正工作区的四份文档，即 ECS 总方案、执行手册、主线状态及原始草案。T4.1 实施待开始。
- **完成项与证据** 第 6.1 节把安装准备与真实操作、两个库的切换、私网验证与退役分别列行。已对照第 6 节复核依赖，并与提交 `e67b4d69` 比对 T1–T3 的完成标记和原始记录。
- **实际影响与范围核对** 文档差异只涉及上述四个路径，业务代码改动、真实数据库连接、AWS 调用、IAM 变更及真实任务领取均为零。本轮在文档审查范围内。
- **剩余项与下一步** 两套源库的实际版本、目标区域能否提供既定版本、云资源差异、切库顺序和退役对象，均待相应步骤按实核对。当前只待启动 T4.1，在本地用合成数据验证两套库。

#### T4.1 启动前的数据库环境规则（2026-11-24，温尼伯）

- **完成项与证据** 按用户确认的规则更新第 4.2 节及第 6.1 节控制库、迁移演练检查点。SaaS 本地开发和数据库集成测试使用现有 Neon 测试库。前两条文档记录中的“离线迁移”是当时的表述。
- **范围与实际影响** 本轮仅更新文档。Neon 测试库连接、生产库连接、AWS 调用、IAM 变更和真实任务领取均为零。T2、T3 已经使用本机 PostgreSQL 的回执按当时事实保留。
- **剩余项与下一步** T4.1 待开始。启动后按实际运行环境分别登记断网检查与 Neon 联网集成结果，AWS 部署的 RDS 私网连接和恢复验收留在 T4.2。

**租户本地测试补充（同日）。** 已将用户现有本地数据库列为租户服务端测试的唯一数据库，并在租户库适配和迁移演练两行明确等待条件。服务未启动时由用户启动。部署到 AWS 的租户 ECS 使用该租户的私有 RDS。本次仅补充文档，数据库连接、服务启动、建库及 AWS 调用均为零。T4.1 仍待开始。

#### T4.1 启动前的范围复核（2026-11-24，温尼伯）

- **目的与范围** 按两条数据库环境规则复核总方案、执行手册、主线状态和原草案的现行说明。唯一交付为修正文档中的执行与记证口径。
- **完成项与证据** 第 4.2 节列出本地与 AWS 的对应库。第 6.1 节明确核对预期及实际目标，在两库各自有证据后才推进。源码核对发现历史 T2、T3 用例会启动临时 PostgreSQL，已注明本轮复验应沿用的业务断言和禁止重放的建库、启停流程。
- **实际影响与范围核对** 仅有四份文档改动。数据库连接尝试、数据库启停或创建、AWS 调用、IAM 变更和真实任务领取均为 0。本轮在文档审查范围内。
- **剩余项与唯一下一步** T4.1 待开始。收到启动指示后，按“控制库适配”和“租户库适配”两行分别记证，再做迁移演练。

#### T4.1 执行记录（2026-11-24，温尼伯）

- **控制库 · Neon 联网** 预期目标为 SaaS 本地配置的既有 Neon 测试库。实际为同一配置的池化端点 `956f88b7b5a63367`、库 `693fe5919fc229a2`（SHA-256 前 16 位）。连接尝试 1、成功 1。客户端验证端点 TLS 和主机名，池后 PostgreSQL 18.7（`180007`）、UTF8，登录及库名匹配。只读事务内完成一次身份／权限元数据查询并提交，写入 0，具备创建独立样本 schema 的权限。范围内。下一步仅运行隔离合成订单回归。
- **租户库 · 本地只读** 预期目标为租户服务端原配置库。实际为同一 `localhost:5432`、库 `e6d131e9cde5255f`。运行中的 PostgreSQL 进程监听该端口；使用租户运行时配置构建连接，尝试 1、成功 1。库与登录匹配，登录是库 owner，PostgreSQL 15.3（`150003`）、UTF8，沿用原本地非 TLS 配置。只读事务内完成一次身份／目录元数据查询并提交，查到 `public.stores` 存在，尚未验证可用隔离样本的生命周期归属，未读取业务行，写入 0。范围内。下一步用适配器核对原库目标和非空保护。
- **范围核对** 两项各有一次本机脚本语法错误，均发生于连接前，未计入数据库尝试。执行者启停服务、建库、生产库连接、RDS 实连、AWS 调用、IAM、云网络改动及真实领取均为 0。
- **租户库 · 适配器复验** 预期与实际均为同一已核对的原本地库。新增连接尝试 3、成功 3，完成 3 条身份和 2 条目录查询，业务行读取及写入均为 0。首次辅助脚本误将返回的非空状态当作异常，保留为未判定。按正式返回合同复验，正确归属的原库为非空，故不准初始化。故意传入错误 owner 时以 `TENANT_POSTGRES_OWNERSHIP` 停在身份核对，未执行后续目录查询。累计连接 4/4，全部只读，范围内。缺少类型明确的已有隔离业务样本和适用的隔离空目标，下一步在原库中核对该样本，初始化仍不得对原非空目标执行。
- **控制库 · Neon 合成回归首次结果** 实际为同一 PostgreSQL 18.7 池化测试目标，新增原生 TLS 尝试 1、成功 1，Neon HTTPS SQL 请求 30 次，28 次成功、2 次为故意触发的回滚错误。独占 schema 已提交，确认原生连接与 HTTPS 命中同一隔离样本、批量事务和付款写入均可整体回滚、重复付款仅留一个 held 任务、并发／重复审批只生成一个执行记录。用例在模拟启动／领取断言处停止，无提供方 SQLSTATE，独立回读和测试清理尚未到达。样本 schema `t41_neon_b7400f56b97e406b85f0af60791a09b6` 留存。读写限该样本，范围内。下一步只读核对该样本的启动与租约状态，再判定失败点。
- **控制库 · 原样本诊断** 对上述同一隔离样本新增验证 TLS 的连接 1/1，读取 1 次、写入 0。实际有唯一审批和唯一已确认的模拟启动，合成任务保持 `pending`、尝试 0。测试装配误将同一适配器同时传给写入和独立回读端，被既有防护在领取前拦截。已修正测试装配。保留原样本和回执，下一步仅用新隔离样本复验领取与读回。
- **控制库 · Neon 联网通过** 修正后的新合成 schema 验证批量语句失败、付款事务失败均整体回滚，同一事件并发重送和另一个同付款事件只产生一单一 held 任务，并发审批与重复批准返回同一执行编号，越权被拒。模拟启动 1 次，合成任务仅领取 1 次。另一条验证 TLS 的原生连接在只读事务中回读已提交的付款、唯一启动、租约和事件计数。复验原生尝试 2、成功 2，HTTPS SQL 37 次（35 成功、2 次预期失败）。新 schema 的归属及随机标识核验后清理成功，回读确认不存在。累计原生连接 5/5，HTTPS SQL 67 次（63 成功、4 次预期回滚）。除身份／目录核对外，读写限于两次隔离样本，原失败样本留存。范围内。[隔离合成回归](../tests/t41-control-neon.test.mjs)
- **控制库 · 无需数据库的断网检查** 本地 SaaS 沿用 Neon `DATABASE_URL`。仅显式 AWS ECS 分支启用原生 `pg`，要求准确的 RDS 实例和库、校验 CA 与主机名。测试覆盖拒绝错配环境和目标、正确绑定、同连接提交及语句失败回滚、不明提交丢弃连接。6 项适配测试和 16 项原数据库合同检查通过。断网阶段数据库连接 0。控制库适配通过，真实 RDS 端到端握手仍待 T4.2。[控制库适配回归](../tests/saas-control-postgres.test.mjs)
- **租户库与 T1–T3 · 无需数据库的断网检查** 租户原本地连接保留，标准 RDS 分支单独绑定批准的实例主机、登录、库、owner、OID 和归属标记，要求校验证书与主机名。初始化复用固定基线、目录校验和原迁移 SQL，只有既有且获准的隔离空目标才可进入。4 项租户适配、2 项固定包、2 项 Neon 目标／SQL 范围和 12 项受影响的 T1–T3 行为通过。共 42 项断网检查通过，TypeScript、定向 ESLint、平台 Web 及开通入口编译通过。Web 默认入口和单进程 Worker → Management → Inspector 顺序保留。未运行历史临时 PostgreSQL 流程。断网阶段数据库连接 0。[租户适配回归](../tests/first-open-tenant-postgres.test.mjs)
- **剩余项与唯一下一步** T4.1 保持进行中。原租户库已能连接，当前缺经确认的已有隔离业务样本定位和适用的隔离空目标，已请用户补充目标标识。只继续原环境内的租户适配检查；通过后才开始逐库导出、恢复、对账与失败回退。Neon 18.7 和本地租户库 15.3 的实测仅对应各自目标，正式目标仍为 16.14，历史 Sandbox 17.9 不计入本轮。T4.2 未开始。生产库、RDS 实连、执行者启停或建库、AWS、IAM、云网络安装和真实客户任务领取均为 0。

#### T4.1 租户样本与恢复范围续记（2026-11-24，温尼伯）

- **预期与实际目标** 用户指定原 `SpeedFeastMain` 的 `public."Order"` 作为只读样本，要求保留全部既有测试数据，并指定已创建的 `test` schema 可用作隔离目标。实际为原 `localhost:5432`、PostgreSQL 15.3。新增只读连接 2/2，完成 5 次身份／目录查询和 2 次精确样本主键读取，经租户适配器回读相同 UUID。结果不保存主键值或订单正文。累计原租户库连接 6/6，写入 0。
- **范围与下一步** `test` schema 已存在，归属匹配且目录对象数为 0，当前角色可创建，PUBLIC 无 CREATE。可供合成样本的 schema 级导出、恢复及回退。该库已有 `public` 应用表且为 15.3，固定整库初始化所需的空 PostgreSQL 16.14 目标仍待验证。租户适配通过本地适用项。下一步仅演练两套既有测试环境内的隔离合成数据，在租户库中只写 `test` 内本轮新建的对象。
- **租户库 · 合成迁移演练通过** 在 `SpeedFeastMain.test`（15.3）新增连接 2/2。核对原 schema OID、owner、空状态、权限及无启用的事件触发器后，在事务内仅创建 4 张独占合成表。导出合成订单、明细各 1 行，按 UUID、外键、金额及 SHA-256 `a4ed0f6fba7d6a4c4b92518fbb84b620f0552ed1904d02bf2d8cef2c304695b2` 恢复和对账。故意重复主键返回 `23505`，回退保存点后确认部分写入未残留。全部演练对象随外层事务回滚，新只读连接核对同一 `test` 仍为空。演练期间 `public` 业务读取／写入 0，原租户库累计连接 8/8。范围内。下一步仅完成控制库合成迁移演练。[租户迁移演练用例](../tests/t41-tenant-migration.test.mjs)
- **控制库 · 合成迁移演练通过** 在原 Neon 测试库 18.7 新增原生 TLS 连接 2/2。只读连接验证同一独占来源的 owner、nonce 与表清单，导出 10 行合成记录（付款、订单、实例、部署、任务、审批及启动日志等），共 2693 字节，SHA-256 `648fa18f30563ffc65bea212056a458efd5b6e1adfa70f3a45c19b690a0de8d8`。在另一个验证 TLS 的连接内恢复至一张临时表，对账记录数、关系和摘要。重复写入返回 `23505`，回退保存点后确认零部分写入。外层回滚后确认临时表消失，只读重查来源摘要相同。7 次身份／目录查询、2 次源投影查询、2 次目标对账查询、1 次临时建表及 3 次临时写入尝试（1 次预期失败），持久写入 0。累计原生连接 7/7，前次 HTTPS SQL 累计 67 次保持原记录。范围内。[控制库迁移演练用例](../tests/t41-control-migration.test.mjs)
- **范围核对与唯一下一步** T4.1 三项的本轮适用检查均通过。两次演练是选定合成记录的导出与事务恢复。租户 `public."Order"` 只读核验，原数据无删除或修改，`test` schema 保留且仍为空。固定租户整库初始化要求适用的空 PostgreSQL 16.14 目标，当前 `test` 空 schema 为 15.3 且同库已有业务表，只用于样本演练。完整固定基线、RDS 私网和正式备份恢复仍待其相应批准与验证。生产库连接、RDS 实连、服务启停、建库、AWS 调用、IAM、云网络安装和真实客户任务领取均为 0。Web 默认入口及同进程 Worker → Management → Inspector 顺序保留。停在 T4.2 开始之前。

#### T4.2 安装候选记录（2026-11-24，温尼伯）

- **检查点与范围** 用户确认 T4.1 已通过并开始 T4.2。本轮唯一交付是安装候选，允许本地代码、模拟端口、AWS 官方公开证书与文档，以及用户启动的原 CentOS 来宾内的镜像构建与断网验证。客户已有库及 AWS 停费环境保持原范围。发布、恢复、安装和目标 RDS 私网实连分别待审。
- **I1 · 镜像与资源归属** 以已记录的 `techlong-sandbox-platform-hosting-v1`、原平台集群 `techlong-sandbox-platform` 和 ECR 仓库 `techlong-sandbox-platform-web` 为归属候选。Web 使用镜像默认命令，开通任务使用固定执行定义 `techlong-sandbox-first-open-v1:<revision>`，512 CPU／1024 MiB、Linux/x86-64、单容器 `first-open`，日志组 `/ecs/techlong-sandbox/platform-first-open`，仅以开通编号覆盖命令。候选镜像固定加拿大中部区 RDS CA，验收读取证书、`pg_restore` 和固定后端包。模板应用前须用准确镜像清单摘要、原栈 Original 和已登记定义版本复核。独立启动器 Lambda 包与平台镜像分别锁定。[镜像与开通入口](../ops/platform-hosting-v1/Dockerfile) · [官方证书说明](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html#UsingWithRDS.SSL.CertificatesAllRegions)
- **I2 · 受限启动** Web 新批准持久提交后只向固定 Lambda 别名 `techlong-sandbox-first-open-launcher-v1:first-open` 发送执行编号。只有 RDS 模式及明确启用时使用此调用。原 Web 定义只有执行角色，待审差异包括独立的 Web 程序角色 `TechlongSandboxPlatformWebFirstOpenInvokeRole` 及 ECS 任务信任，程序权限仅该别名的 `lambda:InvokeFunction`，原拉镜像执行角色保持原用途。启动器单独使用 `TechlongSandboxFirstOpenLauncherRole` 及固定版本登录，读回固定 ECS 定义，按准确集群和版本调用一次 `RunTask`。仅两条准确角色可 `iam:PassRole`，服务条件为 ECS；`DescribeTaskDefinition` 需要 `Resource: "*"`，限制区域，程序仅发一次准确版本读取。关闭公网 IP 和 ECS Exec。数据库一次性保留及回执约束负责并发去重。若 Web 在启动器保留前失去通知回包，批准仍能回读，可能留在待调度，重复点击与 GET 均无新通知，此边界的只读回收判断仍须收口。Lambda 包封存、SQL 最小登录安装和有效 IAM 均需按当前结果核对。[启动候选实现](../ops/platform-hosting-v1/first-open-launcher.ts) · [ECS 权限资源类型](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonelasticcontainerservice.html) · [Lambda 调用合同](https://docs.aws.amazon.com/lambda/latest/api/API_Invoke.html)
- **I3 · 数据库与身份** 平台栈用私有标准 PostgreSQL 16.14 控制库，分别绑定 Web、启动器、开通写入及独立只读读回。Cell 栈用独立私有 PostgreSQL 16.14 租户库，分别绑定租户应用、管理及自检读身份。两套增量片段依赖已审子网与安全组，要求 RDS CA、端点主机名、加密、删除保护及保留策略，仅允许准确来源安全组的 5432。主密码由 RDS 管理，应用角色不读取。当前连接方案采用固定版本登录，若改用 IAM 数据库认证须另核 `DbiResourceId` 与用户名。Fargate 精确任务身份经本机读取，启动 ACK 匹配后才有资格进入原流程。新的任务角色与原持久管理角色门槛仍未互认，Management 的 RDS 生命周期、受控 CloudFormation、Inspector 的授权读取还缺经审的完整装配。[RDS 增量片段](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [任务候选](../ops/platform-hosting-v1/first-open-task-runtime.ts) · [RDS 私网要求](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_VPC.WorkingWithRDSInstanceinaVPC.html)
- **I4 · 目的地、私网与回退** 开通任务侧不配置 IPv4 或 IPv6 公网默认出口，独立安全组无入站。平台 VPC 预期复用或补齐 ECR API／DKR、Logs、Secrets Manager、Web 到 Lambda 及启动器到 ECS 的接口端点，ECR 层和固定版本证据通过 S3 网关端点。开通任务实际需要的 CFN、自检 AWS API、Route 53 跨区域端点及 Cell 内部 HTTPS 443／mTLS 8443 仍待准确绑定。平台至 Cell 先证明有可复用的私网路径、DNS、双向路由和安全组，随后才确定 Peering 或内部入口增量。安装以当前 Original 为基底，仅增量接入目标，原业务写入端留在源库。部分安装或回包不明时先按另审范围回读准确资源，核对变更是否已生效，保留原路由与备份，通过单独审查后才清理。旧开通专用公网候选不纳入。[ECR 端点](https://docs.aws.amazon.com/AmazonECR/latest/userguide/vpc-endpoints.html) · [Lambda 私网调用](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc-endpoints.html) · [Route 53 私网接口](https://aws.amazon.com/about-aws/whats-new/2025/11/amazon-route-53-dns-service-aws-privatelink/)
- **I5 · 成本与期限** 费用表需独列两套 RDS 实例小时、gp3／额外备份、接口端点的服务 × 可用区 × 小时及处理量、跨区传输、实际必要的内部入口、日志和单次 Fargate／Lambda。只按公开示例 USD 0.01／端点可用区小时估算，单区 6 个接口常驻 730 小时为 USD 43.80，双区为 USD 87.60。两数均只计这 6 个接口的时长，未计 RDS 和其他端点，也未以加拿大中部区实际选型报价。现有可复用端点、实际可用区、上限与清理期限在安装另审时锁定。临时任务退出与 RDS、端点、内部入口持续计费分别记证。旧公网候选费用确认不作为本轮安装授权。[PrivateLink 计费](https://aws.amazon.com/privatelink/pricing/) · [RDS PostgreSQL 计费](https://aws.amazon.com/rds/postgresql/pricing/) · [Fargate 计费](https://aws.amazon.com/fargate/pricing/)
- **已有离线证据** 重点回归 32 项、镜像及编译合同 4 项、T3 受影响回归 5 项通过，TypeScript、定向 ESLint 和差异检查通过。原冻结执行闭包 87 项的逐项字节摘要与本轮修改前一致，旧断言的 81 项期待仍未更新。启动器 Node 22 本地包 `index.handler` 可导入，含 3 个 RDS 根证书，ZIP SHA-256 `7bb9ee1b40af11e7d37c68fbd75ae01be577fde2813676d6d0ae16e4f7401b22`。源码包 SHA-256 `8a1ad5a2c576486eb4ef2cf6b664c6c49eb0dcc49f02f833473e7a582798521c`。首次 VM 构建停在非 root 固定包检查，断网诊断实际错误为固定包 `db` 目录 `EACCES`，`pg_restore` 16.14 和 Python 3.14.10 正常。本轮独占的解包目录模式修正为 0755，其余源码字节和原失败日志保留。便携 Node 24.18.0 按 T1 留存 SHA 校验，验收 npm 的 user/global 两份空配置已分开。
- **同镜像断网回执** 在用户启动的原 CentOS VMware 来宾用 Buildah 和两份已缓存的固定基础镜像重建通过。候选 Linux/amd64 镜像配置摘要 `sha256:c9c7932ca520026d6799a49b14522bfd25882be9b0414c0e6fd9a38aebf75a64`，本地清单摘要 `sha256:5b457c8779bc28524bdc62fd281c4a59808f6486e7717b55c0596326fddfd3820`。同一配置摘要的容器均禁用网络和拉取、使用只读根文件系统。Web 默认入口通过匿名冒烟，开通入口加载固定后端、`pg_restore` 16.14、Python 3.14.10 和 3 个 RDS 根证书，缺少真实资源工厂时以 `ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE` 停止。注入模拟端口的 Worker → Management → Inspector 同进程回归 3/3 通过。回执 `T42_OFFLINE_SAME_IMAGE_PASSED`，原件 `/var/tmp/techlong-t42-67c6fe8ea398/same-image.verified.json`，SHA-256 `13795161e12111c521731c46f0785b90ab7a40b4dda15db8a7ccb1ed05285099`，已复制到本地并比对原字节。[验收入口](../ops/platform-hosting-v1/verify-first-open-image.mjs)
- **范围核对、剩余项与唯一下一步** AWS 账户 API、GitHub 或 ECR 发布、IAM、RDS 实连、Neon 或租户原库连接、数据库服务启停／建库、安装、切库、真实客户任务或开通均为 0。安装候选保持进行中。先按本单私有 RDS、受控栈创建及新任务角色的准确授权，补齐可实例化的 Management 和 Inspector 端口及待调度回读边界。RDS Web 启用与历史固定 Sandbox Stripe 模式目前互斥，候选尚无该支付路径的切换证据。端口确定后锁定需要定向核对的 Original、实际私网目的地、费用和期限，再复验同镜像。安装和切库前验证尚未开始。

#### T4.2 安装候选续作（2026-11-25，温尼伯）

- **检查点与范围** 唯一交付为继续安装候选，预期运行身份为 `TechlongSandboxFirstOpenTaskRole`，预期数据路径为两套各自隔离的私有 PostgreSQL 16.14。实际使用本地模拟 SDK、单独的读写连接替身和用户启动的原 CentOS VMware 来宾。开通链保持单进程 Worker → Management → Inspector。
- **I2 · 待调度只读回查已验证** 目标为同一获批实例和执行编号。实际使用合成实例和执行记录验证管理 GET 接口，只接受当前有效的平台管理员，单次查询同时匹配两个编号，响应禁止缓存。回查区分未观察到保留、已保留、已确认、明确失败、结果未确认及记录不一致。未观察到保留只说明查询时的持久状态。通知失败、用户重复点击及回查均未重发通知，越权或错配被拦截。8 项模拟回归通过，AWS、真实数据库连接和回查写入均为 0。[只读查询](../lib/deployments/first-open-admin-store.ts) · [回归](../tests/first-open-web-invoke.test.ts)
- **I3 · Management 候选端口** 任务角色能力要求 ECS 本机元数据、准确任务 ARN 的持久 ACK、审批编号、实例、租约时限及关闭通用 Worker 与 Apply。真实 SDK 端口固定管理 Secret 的 ARN 与版本、原基线 S3 对象键及获审版本、租户库身份与 G1 活动围栏。仅允许准确租户栈的创建，校验已封装栈、模板、参数及围栏；创建结果不明不重试。恢复和迁移在同一事务检查空库及独立基线目录，提交前记录库级完成标记，提交后另开只读连接核对；提交结果未确认保留为未知。模拟验证了错租户、旧角色、错 Secret 版本、非空目标、坏基线及重复调用的拦截。实际固定基线恢复和精确栈创建仍缺适用的获批目标与证据。[管理端口](../ops/platform-hosting-v1/first-open-rds-management.ts) · [角色门槛](../lib/deployments/execution/gates.ts)
- **I3／I4 · Inspector 候选端口** 同一任务角色只读采样固定 CloudFormation、ECS、ECR、内部 ALB、RDS、Route 53、Secrets Manager 版本元数据和 S3 桶。沿获审 Route 53 私有端点核对精确记录，健康请求走内部 ALB，校验证书、私有地址和租户主机名。数据库自检用与库主及应用不同的只读角色验证所有权、基线完成标记及运行状态。实际连接均由模拟端口承担。云端端点、内部监听器、租户库及角色 ARN、Secret 版本、证据对象等具体值待准确原栈和按单输入核对。[自检端口](../ops/platform-hosting-v1/first-open-rds-inspector.ts)
- **定向离线证据** 29 项候选测试、7 项 Worker、Management、自检及提交关联回归、4 项平台编译与镜像合同均通过。模拟启动回包丢失后只保留一次调用，第二次领取被拒，错配的任务身份与回执无法进入领取，结果不明确时没有进入激活。TypeScript、定向 ESLint 与差异检查通过。原冻结执行闭包仍为 87 项，摘要 `ec3e5c221c9a18ec6d438cee28c2c3f920540a33c4593d189c855500a0ead212`，原 81 项断言出入另见历史回执。[单进程回归](../tests/deployment-s3-worker.test.ts) · [启动器回归](../tests/first-open-launcher.test.ts) · [自检回归](../tests/t42-first-open-rds-inspector.test.mjs)
- **I1 · 同镜像断网双入口已复验** 原 CentOS VMware 来宾以已缓存的固定基础镜像重新构建 Linux/amd64 候选。源码包 SHA-256 `afaddf1710ae7d408bed46244881490b2c295f43cea6ae8c2d4f815f1e732792`。同一镜像配置摘要 `sha256:3fff8467f35515f9309b6d0e0e71fc54f88cc0608abdf29d53b4ae1f0b71e241` 和本地清单摘要 `sha256:da6c81f75e88feb1ec81c281ee83d6972fb285114dea74fbb4d20385de28d52b`。验收容器关闭网络和拉取，根文件系统只读。Web 默认入口匿名冒烟通过。开通入口加载固定后端、`pg_restore` 16.14、Python 3.14.10 和 3 个区域 RDS 根证书，缺按单资源工厂时以 `ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE` 停止。同镜像模拟 Worker → Management → Inspector 测试 3/3 通过。回执 `T42_OFFLINE_SAME_IMAGE_PASSED`，原件 `/var/tmp/techlong-t42-refresh.fvIDLEb6/same-image.verified.json`，SHA-256 `33469f97f7727542c5f0ea6238b5bdf4a288f3972acaf5395454ed7752880b88`。[断网验收入口](../ops/platform-hosting-v1/verify-first-open-image.mjs)
- **回执复核** 原件已复制到本机 `outputs/techlong-t42-source-EMFpXV/same-image.verified.json`，本机与来宾逐字节 SHA-256 一致。候选仅见本地镜像存储，发布次数为 0。
- **范围核对、剩余项与唯一下一步** AWS 账户调用、真实 RDS／Neon／租户原库连接尝试和成功、数据库服务启停或建库、安装、IAM 变更、真实任务领取和实际开通均为 0。安装候选保持进行中。下一步先核对并封装按单资源工厂所需的批准材料，包括可信活动围栏、Shared Cell 安全与清理证据、原生控制库仓库、mTLS 配置通路及准确的 RDS／栈／私有端点。租户 ECS 现有模板仍用 `AWSCURRENT`，版本固定的 `DATABASE_URL` 选择器待接入并同本单栈核对。补完从入口装配两套端口的离线证据后，再核对 I1–I5 的 Original、权限、私网、费用、期限及回退。
- **接续核对 · 进行中** 本节记录 T4.2「安装候选」进行中，预期下一步为本地按单资源装配和固定版本数据库 Secret 离线验证。实际核对发现执行手册顶部「当前唯一继续点」和主线顶部「当前主线状态」仍标为停在 T4.2 开始前。按遇到继续点冲突先停的要求，本次止于文档核对，代码、测试、AWS、真实数据库连接、安装及开通均为 0。唯一下一步是由用户确认以本节安装候选为准并对齐两个顶部继续点，再恢复该项离线工作。既有完成标记和历史回执保留。[执行手册](aws-auto-deployment-execution-runbook.md) · [主线](aws-auto-deployment-mainline.md)
- **继续点已同步（2026-11-25，温尼伯）** 对照 11 月 24 日「检查点与范围」记载的用户指示，以及 11 月 25 日的离线回执，已将手册和主线顶部对齐到 T4.2「安装候选」进行中。本次仅修订文档。唯一下一步是在本地按本单资源装配 Management 和 Inspector，并离线验证租户 ECS 任务定义引用固定版本的 `DATABASE_URL` Secret。

#### T4.2 按单装配离线验收（2026-11-25，温尼伯）

- **检查点与范围** 三处继续点已核对一致。本轮唯一交付为现有开通入口按本单装配 Management 和 Inspector，并验证租户 ECS 的 `DATABASE_URL` 固定版本。预期绑定是获审任务定义、同一实例、发布、控制库读写角色及租户私有 PostgreSQL 16.14。实际使用一个合成实例、固定版本引用和模拟 SQL、ECS 元数据、AWS SDK、私有 DNS 与 HTTPS 响应。
- **I2／I3 · 入口和活动围栏** 现有镜像开通命令读取固定任务定义中的按单资源配置及 SHA-256。任务角色、版本、持久启动 ACK、审批、实例、已发布版本和 G1 租户归属匹配后，装入同一个进程的 Management 与 Inspector。专用原生控制库仓库检查准确租约，DynamoDB 端口只接受本单租户键的一次空位条件写入及强一致回读。该写入和真实租户管理步骤均在领取后。控制步骤绑定内部 ALB 的私有地址、租户 Host／SNI、固定版本证书及签名材料。领取前同时核对 Shared Cell Original、活动参数、私有 ALB／mTLS 监听器、RDS 目标及清理审查回执的范围与时效。[入口装配](../ops/platform-hosting-v1/first-open-rds-resources.ts) · [活动围栏](../ops/platform-hosting-v1/first-open-rds-ownership.ts) · [租户控制端口](../ops/platform-hosting-v1/first-open-rds-control.ts)
- **I3 · 固定版本工作负载** 本单 `DATABASE_URL` 使用 `SecretArn:database_url::VersionId`，应用 Secret 的其他键和独立控制公钥也固定版本。Management 以该版本校验应用 DSN 的目标实例、库和角色。模拟任务定义渲染及回读核对完整引用、TLS 和获审持久存储。Inspector 以准确 ARN、JSON 键和版本核对运行定义，并从独立只读租户身份检查库。回归覆盖批准版本仍保留且 `AWSCURRENT` 不同、批准版本缺失、同版本错误 JSON 键、浮动选择器和错租户绑定。[渲染与回读](../lib/deployments/execution/single-tenant-workload-strategy.ts) · [任务定义回归](../tests/deployment-s3-worker.test.ts) · [版本元数据回归](../tests/t42-first-open-rds-inspector.test.mjs)
- **实际证据** 54 项候选和关联端口测试、8 项 Worker 与工作负载回归通过。现有开通命令以匹配的合成资源装配两套端口，抵达一次模拟领取语句。测试模拟没有领取确认并验证停止。独立 Worker 模拟核对渲染的 ECS 定义及 Inspector 回读。缺配置、错任务定义版本、错工作区、错租户库或错公钥摘要均拦在领取前。开通入口本地 SSR 构建和导入、TypeScript、定向 ESLint、差异检查均通过。冻结执行闭包 87 项摘要仍为 `ec3e5c221c9a18ec6d438cee28c2c3f920540a33c4593d189c855500a0ead212`。[现有入口回归](../tests/t42-first-open-resource-entry.test.mjs) · [围栏回归](../tests/t42-first-open-rds-ownership.test.mjs) · [控制回归](../tests/t42-first-open-rds-control.test.mjs)
- **范围核对、剩余项与唯一下一步** AWS 调用、候选发布、真实 RDS／Neon／租户库连接尝试与成功、数据库服务启停或建库、IAM 变更、云端安装、真实领取和开通均为 0。安装候选保持进行中。准确任务定义、资源原像、权限和私网目的地以及 I1–I5 的费用、窗口和回退仍待核对。上轮同摘要回执归属上一份镜像，唯一下一步是用更新后的同一平台镜像摘要重新做 Web 默认入口和开通入口的断网验收。实际安装继续等待单独批准。

#### T4.2 更新镜像同摘要复验（2026-11-25，温尼伯）

- **检查点与范围** 唯一交付为更新后 `linux/amd64` 平台候选的同摘要断网双入口回执。实际目标为先前使用的 CentOS VMware `192.168.6.128`。按历史 DHCP 网卡绑定及固定 SSH ED25519 主机密钥核对来宾。首轮启动后，来宾在源码传输期间发起关机。一次重启后，同一目标成功接收源码及模拟用例，文件摘要均通过。启动范围仅该来宾。
- **首次构建记录** 源码包 SHA-256 `fa40cf47a49292f9fb3efb390ead26f42da7e0497b14f3d4e38eb0182e6b7c6e`，2,197 个文件的逐文件核对清单 SHA-256 `ccd58753ad8236693a163145a6e30fdacb0bdbd03418b726a87dc1bdcffc6c1c`。原 Dockerfile 在 `--network=none --pull=never` 下进入固定后端 `npm ci`，本地缺该锁文件的 31 个安装包。停止该次构建，保留现场日志，本次未产出镜像。前后两个源码包的根包定义、锁文件及固定后端共 34 个文件逐字节相同，依赖输入汇总 SHA-256 `57b2c05db8a3c0b6a662be8f21caffd21f17be12707f5307f784db9a66ad135b`。继续用上一份已验收镜像的固定依赖层进行断网重建，保持仓库 Dockerfile 原文件，单列临时离线构建差异。
- **首次停止证据** 06:27:02（温尼伯）停止已核对的本轮 Buildah 进程。来宾日志 `/var/tmp/techlong-t42-stage3-fa40cf47a492/build.log` 的 SHA-256 为 `2bcb77021b5d7f275740357518daf65aef7b1a884ce6c920f84765a1b23408f9`。
- **离线重建** 从前次验收镜像配置 `sha256:3fff8467f35515f9309b6d0e0e71fc54f88cc0608abdf29d53b4ae1f0b71e241`、本地清单 `sha256:da6c81f75e88feb1ec81c281ee83d6972fb285114dea74fbb4d20385de28d52b` 复用已安装的系统、根 npm 和固定后端依赖。在新构建阶段核对包定义及锁文件，执行原 Web 和开通入口编译，清除候选内旧生成物后复制本轮产物和原运行入口文件。临时 Dockerfile SHA-256 `ac1558270fe03f07e0335362150991e9b9a11e8bc6b1406e08613512467176b1`。构建禁网且仅用本地镜像。正式 Dockerfile 的全量依赖重装未获本轮回执。
- **同摘要断网验收** 新镜像配置摘要 `sha256:8b8bb0c413b39e346a0c34b2953ae76088a5de840e5cae1452ee7e4304ffa813`，本地清单摘要 `sha256:d426dbaa7bd45f7a62fa666a91e22a35388d37f5c666ba43cb75d2c1c2f0ac0d`。每个验收容器的摘要相同，均关闭网络与拉取，根文件系统只读。Web 默认入口匿名冒烟通过。开通入口缺资源时按预期停止，固定后端、`pg_restore` 16.14、Python 和区域 RDS CA 通过检查。同进程 Worker → Management → Inspector 既有模拟 3/3 通过，按单资源装配、绑定漂移及公钥摘要校验的补充模拟 3/3 通过。补充用例直接导入镜像内的开通模块。[标准验收入口](../ops/platform-hosting-v1/verify-first-open-image.mjs) · [按单用例](../tests/t42-first-open-resource-entry.test.mjs)
- **回执** 来宾合并回执 `/var/tmp/techlong-t42-stage3-fa40cf47a492-reuse2/stage3.reuse.verified.json`，SHA-256 `883e78ce580d8029dfd98f1a7d0f7913edc64ad74abba8e2b0c5bbb724efc5f5`。标准回执 SHA-256 `2409b6a4e2e4eec02bcc1c3560f8073ca719a981782d3fa7827a9c2fd3ad3ad9`，补充 TAP SHA-256 `29184cc567d2aa25d71ad3d8546649f24c3e6d1bc51d72d008d5d63d31ec1821`。合并回执、标准回执、补充 TAP、临时 Dockerfile 和依赖核对清单已复制到本机 `outputs/t42-stage3-source-3e631d4ef5e5/evidence/`，逐项摘要一致。
- **范围核对、剩余项与唯一下一步** AWS 账户调用、镜像发布、真实 RDS／Neon／租户库连接、IAM、云端安装和真实客户任务领取均为 0。安装候选保持进行中。唯一下一步是在本地用已有证据收口 I1–I5 准确安装材料，列出正式构建的依赖供给、原栈、权限、私网、费用、时限与回退的缺项。需新云上证据的对象和动作单独记录，等待准确批准。

<a id="t42-install-material-audit"></a>

#### T4.2 I1–I5 安装材料本地对照（2026-11-25，温尼伯）

本轮只核对已存非私密证据、仓库源码和历史 Git 对象。核对的 Sandbox 为 `402010193138`／`ca-central-1`。两座原栈以准确 ARN 定位。平台为 `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`，Cell 为 `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1`。11 月 24 日 11:26:43（温尼伯）的停费回执确认，两座栈保留，平台 Web Service、两座 ALB 和控制台 A Alias 已移除，外部旧 API Alias 与旧租户保持原值，两座旧库当时已停止。旧 Web 定义版本、ALB、监听器 ARN 和 DNS 只作追溯。若本轮以后需要恢复原平台或 Cell 的入口，必须在其归属栈的待审差异中明确列项；新物理标识以获批执行回执派生。[平台栈历史回执](../ops/deployment-baseline/platform-register-restore-executed-20261118.json) · [Cell 原栈](../ops/deployment-baseline/cell-a2-executed-20261107.json) · [停费与恢复记录](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复)

| 检查点 | 已核对的候选和证据 | 尚缺的准确输入 |
|---|---|---|
| I1 正式构建与承载 | 本地配置 `8b8bb0c4…`、本地清单 `d426dbaa…` 上双入口以及两组各 3 项模拟通过。候选复用 `techlong-sandbox-platform` 集群、`techlong-sandbox-platform-web` 仓库及原 Web 默认命令，新增 `techlong-sandbox-first-open-v1` 按单定义，单容器 `first-open`、Fargate Linux/x86-64、512 CPU／1024 MiB 和专用日志组。原 Dockerfile 与已核对依赖层重建分别有回执。 | 固定 `linux/amd64` 基础清单、根和固定后端两份 npm 锁文件的完整包供给、可追溯 Alpine 包和索引、源码版本、标准 Dockerfile 清洁构建与扫描。待固定产物再次做同摘要双入口检查。只在另批发布后锁定 ECR 真实清单和实际任务定义。Web Service 在上次停用后待核原像，恢复须另列准确差异。 |
| I2 批准与启动 | Web 持久批准后仅发执行编号到 `techlong-sandbox-first-open-launcher-v1:first-open`。启动器固定集群、版本、网络和两种角色，关闭公网 IP 与 ECS Exec，仅覆盖开通命令。重复点击和 GET 回查均无重发。候选任务核对持久 ACK、同一 task ARN 和本机身份后才领取。 | 执行编号和定义版本绑定有确定的时序阻塞，见下文。仍需当前源码的 Node 22 Lambda ZIP、代码摘要、别名数字版本和固定定义。别名版本与任务定义的环境摘要、版本 Secret 选择器、可写 `/tmp` 及任务元数据的 `ImageID` 对应关系须核实。历史 ZIP 和合成值不作实参。 |
| I3 双库与授权 | 两个原栈各有独立的添加片段，平台控制库 `techlong-sandbox-control-pg16`／`techlong_control` 添加 7 项资源，Cell `techlong-sandbox-tenant-pg16`／`tenant_<获审标识>_db` 添加 6 项。各输出主机名和 `DbiResourceId`，启用 TLS 和加密、删除保护、保留策略。候选为标准 PostgreSQL 16.14、私有 IPv4、固定版本登录，IAM 数据库认证关闭。 | 两个最新 Original 及物理归属，标准 16.14 的目标区域可用性、实例规格、KMS、子网和来源 SG。每个登录的准确角色、库、OID、归属、固定 Secret 版本、列级授权和负向测试。候选片段提供数据库资源，数据库角色和权限的安装材料仍缺。 |
| I4 私网数据路径 | 源码已列明本机元数据、私有 RDS、内部 ALB、区域服务 SDK、跨区域 Route 53，以及 S3／DynamoDB 网关调用方向。开通任务端点由批准材料固定，私有子网无公网 IP，旧专用公网 NAT／EIP／Firewall 退出候选。 | 两个 VPC 的当前路由、子网／AZ、SG、端点现状和策略、IP／DNS、双向互通和跨区 Route 53 端点实际 URL。新 ALB 及 DNS 归属待定。私网 CreateStack、HTTPS 443 和 mTLS 8443 的必要连通及 GitHub／其他公网阻断都待按位置验证。 |
| I5 费用、期限和回退 | 可按实际选型逐项计算两套 RDS、端点、私网流量、内部入口和每单 Fargate／Lambda 成本。历史 USD 50 为预算告警，现有停止回执给出历史回退来源。 | 无获批总金额、区域报价快照、准确地域／AZ 数、复用数、运行时长、安装开始和硬截止、部分执行时的保留成本。恢复对象、写入点、独立回读和回退分别锁定，实际变更另批。 |

- **I1 · 正式 CI 实际门槛** [平台候选 CI](../.github/workflows/platform-hosting-candidate.yml) 在原 Dockerfile 构建前执行冻结闭包检查。定向重跑失败。通过 Git 原件复算，已发布 V6 源 `ca2b38d8c756dd8fb800a88ded596c93687f278f` 为 81 项、`828491ecbb72054fd3098ebba837331bb587e5e4620bcbf9096bf25b4df63b2a`，与已安装声明相符。当前 `HEAD e67b4d697a92d5a0dc03a41718c83b8c14fb2856` 为 87 项、`593fa3596d5224d5820ac125f80034d60a9a942c33370e317050d2f5ae3e05de`，工作区为 87 项、`ec3e5c221c9a18ec6d438cee28c2c3f920540a33c4593d189c855500a0ead212`。工作区与 HEAD 同集合中仅根 `package.json` 和 `package-lock.json` 不同。前一轮的 87 项摘要是工作区结果，已安装的 81 项声明保留。正式构建须明确候选依赖与冻结云代码的供给边界并使准确检查通过。候选源仍含未提交内容，需锁定最终准确提交和包；CI 用 `git archive HEAD`。旧安装绑定、源码和工作流门槛原样保留。[定向断言](../tests/platform-hosting-v1.test.mjs#L233) · [原安装绑定回执](../ops/aws-sandbox/reviews/platform-binding-v6.executed.json)
- **I2 · 确定的时序阻塞** Web 在批准提交时随机生成 `executionId`，提交后立即通知一次固定别名，已记录批准的重复请求只读返回。当前任务定义的按单资源 JSON 在注册前就要求填入这次执行编号，并要求填入定义自身的 AWS revision。预装固定定义时没有这次批准生成的编号，先关通知取得编号也没有现有重发路径。须在本地使任务定义可预先绑定已审实例、任务和发布，让执行编号与精确任务定义从提交后持久回执核对。保持准确身份、版本、资源和单次语义，禁止以真实批准或重用旧批准试探编号。另有支付兼容缺项。Web 调度要求 RDS 且明确启用，旧 Sandbox Stripe 模式要求 Neon，两个配置组合会在 Web 启动拒绝；T4.2 保持源写入配置，RDS 支付路径在对应切换范围另验。[批准事务](../lib/deployments/first-open-admin-store.ts#L252) · [资源选择校验](../ops/platform-hosting-v1/first-open-rds-resources.ts#L128) · [任务定义与启动](../ops/platform-hosting-v1/first-open-launcher.ts#L120) · [Web 配置规则](../ops/platform-hosting-v1/contract.mjs)

##### I3／I4 调用方、权限和目的地核对

| 调用方 | 从候选代码核对到的最小动作和路径 |
|---|---|
| Web 任务程序 | `TechlongSandboxPlatformWebFirstOpenInvokeRole` 只调用固定 Lambda 别名的 `lambda:InvokeFunction`，走平台私有端点 `443`。控制库用 Web 登录经 TLS `5432`，保存既有业务和批准事务。无 ECS 启动、租户库管理或建栈权限。 |
| Lambda 启动器 | `TechlongSandboxFirstOpenLauncherRole` 私网访问固定版本启动器登录 Secret、`DescribeTaskDefinition` 固定区域和版本、`RunTask` 固定定义及集群，`iam:PassRole` 仅两条开通角色且服务为 ECS。`DescribeTaskDefinition` 的资源级粒度例外要在策略审查列明。启动器 `techlong_saas_first_open_launcher` 仅使用控制库准确资格、四个调度列和调度事件。VPC 连接的服务侧 ENI 及日志权限单列。 |
| 开通 ECS 任务执行角色 | `TechlongSandboxFirstOpenTaskExecutionRole` 仅获准 ECR 镜像元数据和层、ECR 授权令牌粒度例外、S3 镜像层路径、准确 Logs 流，以及 ECS 注入的两个独立控制库固定版本登录。若用客户 KMS，按具体密钥和调用用途核对。候选日志组 `/ecs/techlong-sandbox/platform-first-open`。 |
| 同进程开通程序角色 | `TechlongSandboxFirstOpenTaskRole` 通过链接本地 `169.254.170.2` 核对任务与凭据，区域 STS 核对角色。Management 读取两项准确 S3 键与版本、各自固定版本 Secret，调用准确租户栈的 `DescribeStacks`／`CreateStack`，仅传递固定 CFN 服务角色。DynamoDB `GetItem`／`PutItem` 仅指 `techlong-sandbox-tenant-external-epoch-authority` 及本单 `tenant:<stableIdentityHash>` 键，一次空位条件写入加独立强一致回读。Inspector 读取获审两原栈和一租户栈、Cell ECS 工作负载、ELBv2、一个租户 RDS、一个 ECR 后端镜像、两个 Secret 元数据和固定媒体桶，并用私有 Route 53 端点读准确托管区的单条 Alias。CFN 服务角色的创建权限、租户任务角色的传递及运行权限须单独核对。 |
| 两库角色和迁移 | 控制库的 Web、启动器、开通写入、独立只读核验分开。写入限审批、领取、租约、阶段和原子激活的对应权限，只读核验使用新 `BEGIN READ ONLY` 会话。锁语句涉及的关系须验证必要的窄列权限，避免为取得行锁授予通用写入。租户 Management 为本单隔离库的预绑定所有者，限基线恢复和迁移所需 DDL。租户 API 使用固定版本的独立登录，Inspector 使用另一个只读登录核对目录和本租户迁移证据。迁移管理身份和其授权窗口单列。RDS 主登录不下发运行进程。 |

- **私网候选输入与待证关系** 控制库在平台 VPC `vpc-011dab69fff93972b`，租户库在 Cell VPC `vpc-0136b6ba92a72cbf9`，这是渲染器固定范围。两边目标各需至少两个不同 AZ 的私有子网。渲染器要求两库规则引用同一个 FirstOpenTask SG，得先核对该引用、互通路由与 DNS。候选用到的区域接口类型为 ECR API、ECR DKR、Logs、Lambda、ECS、Secrets Manager、STS、CloudFormation、ELBv2、RDS，另有 Route 53 跨区域接口，实际每个 VPC 的复用和新增数仍缺。S3／DynamoDB 网关路由和端点策略单列。Inspector 对接口的 DNS 要求私有 IPv4，且校验目标租户 A Alias 指向获审内部 ALB，核对私有区与客户公网 DNS 布局。平台任务经 Cell 内部 ALB 保留租户 Host／SNI，分别访问 `443` 和 `8443`。Management SDK 与实际网络的无公网退路仍须验证。[候选 RDS 片段](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [Inspector SDK](../ops/platform-hosting-v1/first-open-inspector-sdk.ts) · [活动围栏](../ops/platform-hosting-v1/first-open-rds-ownership.ts) · [SQL 领取与事件](../lib/deployments/execution/ecs-first-open-runtime.ts)

##### I5 成本、时序及回退边界

- **计费单位** 两座 RDS 分别以批准的规格、AZ 模式和计费小时估算，另计 gp3 GiB 月、选定的 IOPS／吞吐、超出包含量的备份与快照、KMS 和托管 Secret。据实际新增接口数、每接口覆盖 AZ、启用小时和处理量汇总端点费。跨 VPC／区／区域传输、内部 ALB 小时／LCU 单列。Fargate 单次按 0.5 vCPU、1 GiB 和实际任务时长核算，另计一次 Lambda 请求及 GB 秒和日志。现有 Web／Cell、ECR、CDN、日志、数据库保留项和是否需要恢复停用组件分别记。六接口的既有示例不代表本轮选型或价格。[历史停费与保留项](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复)
- **窗口及失败处置** 当前无批准的安装起止、费用上限或绝对写入截止。运行代码的批准后一小时上限、25 秒 ACK 等待及清理证据时效只约束程序。安装须先录准确绝对窗口、最新有效事实、独立读回和收尾余量。保持源库唯一写入和恢复原件，RDS 加入与租户启动都按归属验收。变更或 RunTask 回包不明时保留 Change Set、任务 ARN、日志和最后确认阶段，停止后续写入，按另批范围独立回查。只允许批准操作自带的 CloudFormation 托管回滚。保留的 RDS、存储和备份可能继续计费。恢复和回切须按状态核对实际资源、备份和可能的差量，再分别决定。旧截止时间及执行槽留作历史。[任务时限](../ops/platform-hosting-v1/first-open-task-runtime.ts) · [清理证明时限](../ops/platform-hosting-v1/first-open-rds-cell.ts) · [数据库保留策略](../ops/aws-sandbox/first-open-rds-candidate.mjs)

- **待审原像的最小第一段** 本地阻塞闭合后，若需当前现场事实，先另审同一 Source 身份核对 1 次和两座准确原栈各一次 `DescribeStacks`、`GetTemplate(Original)`、`ListStackResources`、`ListChangeSets`，最多 9 次 API，单页缺失、归属不符或存在争用即停止。只保存去敏状态、物理归属、时间与模板摘要，原始有敏感字段的正文仅在另批规定位置保护。这段不含别名、角色、端点、数据库、S3 版本和媒体的新读取，也不含恢复；这些对象须根据准确 Original 或已有批准记录逐项锁定后再审。合成资源、旧网络和同名资源不能补填当前实参。
- **证据与范围对照** 本机重新校验双入口回执和依赖文件摘要，RDS 增量、启动器、Web 通知和回查 10 项定向模拟通过，冻结闭包定向测试 1 项失败且原因如上。AWS／GitHub API、候选发布、真实 RDS／Neon／租户库连接尝试和成功、凭据读取、恢复、IAM、安装和真实任务领取均为 0。工作仅写入本节、手册和主线顶部。
- **状态与唯一下一步** I1–I5 的本地对照已完成，安装候选仍为进行中。唯一下一步是本地修正 I2 的执行编号和任务定义版本绑定时序，复验批准提交后只启动一次、任务核对准确回执后只领取一次。I1 正式构建及现场只读均留待各自的后续范围。本轮停在云端安装之前。

<a id="t42-i2-dispatch-binding"></a>

#### T4.2 I2 执行编号与任务定义版本绑定回执（2026-11-25，温尼伯）

- **预期与实际目标** 本轮只改本地 Web 批准到开通入口的绑定时序，验证批准提交后一次启动、准确回执匹配后一次领取。实际使用两条合成已付款实例、固定别名和 ECS 已登记版本的内存模拟，以及注入的控制库 SQL 接口。租户实例、云端资源和控制库均未接触。
- **完成项** 注册前的 v2 资源清单固定 job、实例、工作区、发布、评审摘要和主机名。注册后的启动器配置固定准确任务定义 ARN 和资源清单摘要。Web 提交批准后只发送当次执行编号。启动器用六个字段与持久批准原子匹配并预留，读取该版本的清单及摘要，校验后执行一次仅覆盖命令的启动。迁移 `0013` 增加任务定义 ARN 字段。调度存储层将校验过的 ARN 随启动回执和事件在同一语句内保存。开通入口用本机任务 ARN、定义版本核对持久回执，领取和写入阶段日志时再次核对相同绑定。历史无定义版本的回执仍可读，无法进入当前领取路径。[清单](../ops/platform-hosting-v1/first-open-resources-binding.ts) · [启动器](../ops/platform-hosting-v1/first-open-launcher.ts) · [迁移](../db/postgres-migrations/0013_first_open_dispatch_task_definition.sql) · [任务运行时](../ops/platform-hosting-v1/first-open-task-runtime.ts)
- **证据** 44 项绑定、迁移静态检查、Web、启动器和 Inspector 定向测试及 7 项单进程业务回归通过。跨层用例在清单固定后生成批准编号，目标 A 启动、持久确认和领取各一次，错配 B 没有预留或启动，重复点击不通知。相同任务 ARN 的错误定义版本无法读回或领取。并发预留模拟只发一次启动，错误版本的启动回包或回包丢失保持未确认，缺少定义版本的历史回执在资源装配前拦截。TypeScript、改动文件 ESLint 和差异检查通过。[跨层回归](../tests/t42-first-open-i2-binding.test.mjs) · [调度回归](../tests/t42-first-open-dispatch-store.test.mjs) · [任务回执回归](../tests/t42-first-open-task-runtime.test.mjs) · [单进程回归](../tests/deployment-s3-worker.test.ts)
- **范围核对** 范围内。Neon、租户本地库、控制／租户 RDS 及生产库分别为连接尝试 0、成功 0、读写 0。本地数据库建库及启停、AWS／GitHub API、IAM 变更、云端安装、候选发布和真实任务领取均为 0。只运行内存模拟和静态检查。保留 Web 默认入口和单进程 Worker → Management → Inspector 顺序。未重建当前源码镜像，前轮双入口摘要是历史证据。
- **剩余项** `0013` 尚未在 PostgreSQL 执行，真实数据库并发、控制库登录列权和预留语句所用行锁权限待验证。部署次序须先具备迁移字段，再启用新版启动器和任务。当前源码对应的正式镜像和同摘要双入口、Node 22 Lambda ZIP 与代码摘要、准确别名版本、已登记任务定义及现场证据均待核对。
- **状态与唯一下一步** I2 本地绑定时序验收已通过。T4.2「安装候选」保持**进行中**。唯一下一步是本地修正 I1 正式构建门槛，区分已发布冻结闭包与本轮候选源码，并核对固定构建依赖供给。本轮停在云端安装之前。

<a id="t42-i1-build-inputs"></a>

#### T4.2 I1 正式构建门槛与离线依赖供给回执（2026-11-25，温尼伯）

- **预期与实际目标** 本轮唯一交付是本地修正 I1 正式构建门槛，区分已发布闭包与候选源码，核对固定依赖供给。实际使用当前工作区的候选工作流、两份 npm 锁文件、本机缓存和本地 Git 原件。未查询来宾、公开注册表或云端资源。
- **已发布闭包** 原断言把工作区 87 项摘要 `ec3e5c22…` 当作已安装的 81 项预期值，定向重跑复现失败。修正后从 `ca2b38d8c756dd8fb800a88ded596c93687f278f` 独立导出，在导出树内运行当时的闭包代码，V6 81 项 SHA-256 `828491ecbb72054fd3098ebba837331bb587e5e4620bcbf9096bf25b4df63b2a`，旧 V5 76 项 SHA-256 `70ee60eb7c5d3a7144a08c33587d81ef255a5f0126107f03b85541b7e7f961ac`。候选引用的已安装声明还须符合独立回执的归一化 LF SHA-256 `40348c45fbe39722190921ae6ce624d5c11b9c39010c2fff4f0d6510b2d3331f`。已安装声明、对应历史源码和旧发布工作流保持原件。[本地合同](../tests/platform-hosting-v1.test.mjs) · [独立安装回执](../ops/aws-sandbox/reviews/platform-binding-v6.executed.json)
- **候选归档与证据** 承载候选 CI 使用完整 Git 历史读冻结原件。构建前核对候选 HEAD、CI 提交与 tar 内提交相同，记录实际用于解包的 tar SHA-256，再从该归档按 `linux/amd64` 构建。原 Web／HTTPS／托管控制冒烟、无云权限、扫描及产物门槛保留。用原 HEAD `e67b4d697a92d5a0dc03a41718c83b8c14fb2856` 本地验证归档提交，树为 `50fb9943a3fb5181d241f8475dc502521d38a45f`，34,078,720 字节 tar SHA-256 为 `8904f7b308602630f67380a69aef9cc257ebb32829af34380f71348503ed24ce`，未纳入工作区未跟踪的 T4.2 源码。该摘要只证明原 HEAD 归档，当前候选仍待准确源码提交。57 项承载、发布合同及托管控制用例全部通过。原沙箱运行 56 项通过，剩余 1 项因 `127.0.0.1` 的 `EACCES` 阻塞，获准仅本机回环后定向复验通过。TypeScript、工作流同范围 ESLint、差异检查通过。[构建门槛](../.github/workflows/platform-hosting-candidate.yml)
- **npm 离线供给** 按锁文件图和 Linux/x64/musl 过滤后，根锁 SHA-256 `5bd3020275d3993dcc0b9ed81fafaf6cf0afc605908ca80def06ba6b5ce52194` 需 554 个不同 tarball，本机 539 个通过 SRI 校验，缺 15 个，完整性校验失败 0。固定后端锁 SHA-256 `7ddb138f8b5ea77753eb4d42abef454a90d1d22b30dc1467084c43702a9023fa`，本机 44/44 个通过 SRI 校验。两份锁文件与四份既有本地源码归档逐字节相同。历史缺 31 个包是 CentOS 来宾的记录，本机缓存可作供给来源，尚未复核来宾。
  - 根锁缺两个必需中间件 `@aws-sdk/middleware-sdk-rds@3.972.57` 和 `@aws-sdk/middleware-sdk-route53@3.972.25`。
  - 根锁缺 13 个目标平台原生包 `@cloudflare/workerd-linux-64@1.20260515.1`、`@esbuild/linux-x64` 的 0.18.20／0.25.12／0.27.3／0.28.0、`@img/sharp-libvips-linuxmusl-x64@1.2.4`、`@img/sharp-linuxmusl-x64@0.34.5`、`@next/swc-linux-x64-musl@16.2.6`、`@rolldown/binding-linux-x64-musl@1.0.1`、`@tailwindcss/oxide-linux-x64-musl@4.2.1`、`@unrs/resolver-binding-linux-x64-musl@1.11.1` 及 `lightningcss-linux-x64-musl` 的 1.31.1／1.32.0。
- **OCI、Alpine 与扫描供给** 两个基础索引与 Dockerfile 固定值相符，历史 `linux/amd64` 子清单分别为 Node `sha256:4ba75f835bb8802193e4c114572113d4b26f95f6f094f4b5229d2a77773e0afc` 和 PostgreSQL `sha256:7a396fd264a2067788b6551122b50f162bf6136312c7fc9d74381cb92c648382`。本机缺可导入的索引／子清单／配置／层原件及容器运行端。标准 Dockerfile 的 `apk upgrade` 与 `apk add` 需要签名索引、准确仓库、签名键、APK 版本和字节摘要，以及 `pg_restore` 的 SONAME 到包的对应表。本机无可核验的完整供给，也未取得这一候选的扫描回执。旧镜像可证明其自身的工具版本，不证明本轮干净重装所需的来源。[标准 Dockerfile](../ops/platform-hosting-v1/Dockerfile)
- **独立旧 CI** 定向复现 V5 激活测试的旧工作区断言失败，期望 76 项，实际 82 项。本轮开始前 HEAD 的 Git 归档也为 82 项。该断言属于独立的云 Worker CI，保留原失败与原门槛。正式 CI 尚未运行。[旧检查](../tests/cloud-worker-dns-release-v5.test.mjs#L41) · [独立工作流](../.github/workflows/cloud-worker-candidate.yml)
- **范围核对与唯一下一步** 范围内。外网、VM 连接、AWS／GitHub API、镜像构建或发布、IAM 变更、云端安装、数据库启停及建库、真实任务领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0。T4.2「安装候选」保持**进行中**。唯一下一步是补齐并校验 I1 的离线构建输入，供正式清洁构建使用。若须从公开构建源取材，先取得该范围的授权。当前源码的标准清洁构建、扫描及同摘要双入口待验证。

<a id="t42-i1-offline-supply"></a>

#### T4.2 I1 离线构建输入续记（2026-11-25，温尼伯）

- **预期与实际目标** 补齐并校验 I1 构建输入。实际使用宿主机的公开 npm 内容缓存和此前用于同一 T4.2 验收的 CentOS Master 来宾。宿主机 DHCP 记录和虚拟网卡 MAC 唯一匹配后，仅启动这一来宾，按已有 SSH ED25519 主机密钥严格核对 `192.168.6.128`。来宾为 x86_64，具备 Podman 和 Buildah。留同一来宾运行，供后续离线验收。
- **npm 供给** 本机缓存提供 570 个不同的锁定包。来宾的已知 npm 缓存找回缺少的 7 个，历史平台依赖层 `a11e88ef78df` 找回其余 8 个。逐个用两份锁文件的 SRI 校验原始 tarball。来宾传回两份原件的 SHA-256 分别为 `46ef608e1bdeedda4306ec7af2f5c4cf7dd89d0a1fe93aab6c2f481d11f8e21c` 和 `07b8503fcb553f92c26d4ccd8bdd6ed46edefc1e482ed29b55a7369dcf7078c8`。合并后根锁 554 个、固定后端锁 44 个，共 585 个不同 tarball，缺失及完整性失败均为 0。独立 URL 索引只包含锁文件内的公开 URL 与已核验包。忽略目录 `outputs/techlong-i1-npm-complete-3Dwl14/` 下的 `npm-cache-linux-amd64-musl.tar.gz` 为 207,526,690 字节，SHA-256 `5fc563993eb9e37107407019ae70b472e12950bcdac428b45ed8c5475a2b260b`。
- **npm 独立回验** 从成品归档另解出一份空白验证环境，禁止 DNS，逐项核对 HTTP URL 缓存和 Pacote 完整性读取，均为 585/585。回执 `cache-probe.json` SHA-256 `00496373a6a271dd428241a4b133247fbb6faa9f69d8f6ca95bd1efd3c4d7475`。两份锁文件在隔离目录执行禁脚本的 `npm ci --offline` 均通过，平台 562/562 个锁定安装记录、固定后端 44/44。验证由 Windows 上的 npm 显式指定 Linux/x64/musl 目标，未执行 Linux 原生二进制。合并回执 `consumer-proof.json` SHA-256 `9c0e71532c4329b64fadbf7be90bfe044b55e26bcc3589db52498e18441767d2`。
- **基础镜像供给** 两份固定 OCI 索引引用和 `linux/amd64` 子引用在同一来宾的本地存储均能解析。磁盘上的原始 Node 子清单复算 SHA-256 `4ba75f835bb8802193e4c114572113d4b26f95f6f094f4b5229d2a77773e0afc`，配置 ID `91d56b2d4e1cf23103d90b0b024c1f489c288f9c3aba1042dd7279503b367de6`。PostgreSQL 子清单复算 SHA-256 `7a396fd264a2067788b6551122b50f162bf6136312c7fc9d74381cb92c648382`，配置 ID `de3a4eab8fdfa507ea92aac488b916b08089e515db49b055fe71dfa271ba3a28`。各自以只读、断网、禁止拉取的容器加载。PostgreSQL 只调用 `pg_restore --version` 和 `ldd`，结果为 16.14 和 15 项 Dockerfile 所需的 SONAME，未启动数据库进程。该实测供给适用于原 CentOS 本地容器存储。
- **Alpine 阻塞** 只读 Node 容器确认 `/etc/apk/repositories` 指向 `dl-cdn.alpinelinux.org` 的 Alpine v3.24 `main` 与 `community`，当场核对 3 把 Alpine 公钥摘要。其 APK 缓存与已知来宾构建目录均未找到可验签的签名索引或 APK 原件。旧镜像和历史构建层只证明已装字节。尚缺两个仓库各自的 `x86_64/APKINDEX.tar.gz` 签名快照，以及该快照为 `apk upgrade`、`ca-certificates`、`python3` 和实测 SONAME 解析的包。公开取材批准请求已发出，当前只需要 Alpine 官方仓库范围。
  - 工具镜像实际依赖 `libc.musl-x86_64.so.1`、`libcom_err.so.2`、`libcrypto.so.3`、`libgssapi_krb5.so.2`、`libk5crypto.so.3`、`libkeyutils.so.1`、`libkrb5.so.3`、`libkrb5support.so.0`、`liblber.so.2`、`libldap.so.2`、`liblz4.so.1`、`libsasl2.so.3`、`libssl.so.3`、`libz.so.1` 和 `libzstd.so.1`。基础镜像的 3 个公钥文件 SHA-256 为 `9c102bcc376af1498d549b77bdbfa815ae86faa1d2d82f040e616b18ef2df2d4`、`12f899e55a7691225603d6fb3324940fc51cd7f133e7ead788663c2b7eecb00c` 和 `207e4696d3c05f7cb05966aee557307151f1f00217af4143c1bcaf33b8df733f`。
- **范围核对与唯一下一步** 本地 VMware 启动 1 次，SSH 尝试 6 次、认证成功 5 次。其中无交互凭据的探测先被拒绝，首次 7 文件转移在认证后因 ustar 路径长度停止，改用 GNU tar 并复核成员后成功。来宾读取限已知缓存、固定镜像和已知构建目录。临时容器无网络、无镜像拉取、根文件系统只读。公网、AWS／GitHub API、镜像构建或发布、IAM、云端安装及真实领取均为 0。Neon、租户本地数据库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0。保持 I1 和 T4.2「安装候选」**进行中**。唯一下一步是在获准后从 Alpine 官方 `main`／`community` 获取并验签准确索引与必要 APK，再作为离线构建输入。正式清洁构建、镜像扫描和当前源码的同摘要双入口仍待验证。

<a id="t42-i1-baseline-js"></a>

#### T4.2 I1 基线校验 JavaScript 迁移（2026-11-25，温尼伯）

- **检查点与授权** 用户确认将 I1 当前继续点调整为基线校验 JavaScript 迁移、Python 对照和移除镜像 Python 3 运行时依赖。只使用本地代码、现有 Python 和合成输入。材料齐备时以同一新镜像摘要验证双入口。正式安装候选仍按完整验收条件判断。
- **完成项与来源** 将清单、归档 TOC、表和行数校验及固定 schema profile 迁到 Node.js，使用内置模块。保留原表、seed 白名单、函数、触发器、扩展及拒绝规则，行数用 BigInt 校验。开通编译和独立工具直接调用同一个 JavaScript 校验器，移除解释器参数与镜像 Python 版本自检。Dockerfile 保留固定 `pg_restore` 16.14、`libpq`、CA 及所需系统库。独立同摘要验证入口增加容器内解释器缺失检查。上游基点仍为 `b9ca2138738900afc23a6a2ddce141b37a1f0a31`，平台改写文件按原文件列来源。旧两份 Python 和旧清单以原字节留在测试夹具。旧清单 SHA-256 `e4b1d2a13741fdbf128e5690bc262128efb567cf947eb059dca3e97452828a01`，新版运行时锁定清单 SHA-256 `7ca7b4e7a4907eedc7b35d163b4d1d090bbf61bc31c18776aca03d0b3edb0ba5`。[校验器](../ops/platform-hosting-v1/first-open-backend/scripts/render_tenant_baseline_verification.js) · [schema profile](../ops/platform-hosting-v1/first-open-backend/scripts/tenant_baseline_schema_profile.js) · [新版清单](../ops/platform-hosting-v1/first-open-backend/manifest.json) · [原件](../tests/fixtures/first-open-baseline-python/)
- **对照证据** 用 Node 22.19.0 分别对照原脚本在 CPython 3.14.6 和 3.12.14 上的行为，两轮各 38 项通过。涵盖正常多表模板、意外／缺失／重复表、函数正文漂移、触发器缺失、扩展不符、种子白名单、最大有符号 PostgreSQL bigint、保留名称拼写及 Unicode 大小写、CRLF／CR 和 LF 输出。接受用例 SQL 逐字节一致，拒绝用例未产生 SQL。另用 CPython 3.14.6 核对 Unicode 16.0 的全码点折叠，十个执行对象的 profile 校验 SQL 为 6,090 字节、SHA-256 `9922e0b6fd3b1c78716ed83a581b56d63eb9fde2eba4c0bf3bfc1d53f40a349c`。校验以两处实际调用方的 SHA-256 参数为边界。Python 曾可在非 SHA-256 的独立 CLI 参数中将 JSON 容器转为字符串进行比较，JS 会拒绝该非规范值。系统文件和 JSON 解析错误均拒绝，诊断文字由各解释器生成。[可重复离线对照](../tests/first-open-baseline-verification.test.mjs)
- **接线与构建核对** 23 项固定包、模拟恢复编译和按单资源回归、7 项模拟 Worker／Management／Inspector 与原子回读、3 项 Dockerfile／CA／CI 合同均通过。编译接线用合成 `pg_restore` 输出，验证仅发生版本、TOC 和 schema 三次工具调用。TypeScript、ESLint、差异检查通过。用既有离线缓存安装后端 44 项，实际加载新版固定包，回执 `outputs/t42-i1-baseline-js-backend-proof/backend-proof.json` SHA-256 `f238d9dfa0118e9eeefa5545ac0182ec1e92e3b37887c76ec0e2c20a1e7134e5`。开通 SSR 产物离线编译、导入并核对准确清单，回执 `outputs/t42-i1-baseline-js-ssr-DOb0Go/bundle-proof.json`。[打包及接线回归](../tests/first-open-backend.test.mjs) · [顺序回归](../tests/deployment-s3-worker.test.ts)
- **范围核对与唯一下一步** 数据库连接尝试及成功、数据库启停或建库、VM 连接、公网、AWS、IAM、候选发布、云端安装和真实开通均为 0。既有 npm 缓存和固定镜像证据可复用。仍缺 `apk upgrade`、CA 和工具系统库所需的 Alpine 3.24 x86_64 签名索引与 APK，正式镜像构建、扫描及当前源码的同摘要双入口为**待验证**。T4.2「安装候选」保持**进行中**。唯一下一步是按准确批准补齐并验签剩余 Alpine 输入，供正式清洁构建与同摘要双入口验收使用。本轮停在云端安装之前。

<a id="t42-i1-alpine-supply"></a>

#### T4.2 I1 Alpine 签名构建输入（2026-11-25，温尼伯）

- **检查点与授权** 用户要求继续上轮唯一下一步。本轮范围限固定基础镜像给出的 `dl-cdn.alpinelinux.org/alpine/v3.24/{main,community}/x86_64/`，获取两个签名索引和从固定镜像及索引求解所需的 APK。获准取材用于原 CentOS 来宾的断网验签与依赖验证。原镜像、安装或发布仍各按其适用范围验证。
- **官方输入与索引验签** 只向准确官方路径发出 22 次 HTTPS GET，全部 HTTP 200，均无重定向。原始 `main` 索引 `v3.24.4-197-ge3335f476c6` SHA-256 为 `6c21f1df071571b7893b33045cb708814a614ffa120f428bdc2b282bf0b17a1c`，`community` 索引 `v3.24.4-198-gd9c1cc61541` SHA-256 为 `a8af4d1c22366b4053509e3b5f60fcc1253a86e02d967b69a56933782c694eed`。来宾重算传输摘要后，在固定 Node 子清单 `4ba75f83…`、配置 ID `91d56b2d…` 的临时断网容器中以原三把公钥逐仓验签。空公钥目录的负向对照中，`apk update` 返回 0 且对两份索引均报告 `UNTRUSTED signature` 并排除它们，验收据仓库报告及诊断判定。首次只读根测试因 APK 日志文件无法写入停止，后续仅使用可写的临时容器根层，仓库挂载只读。
- **必要 APK 与断网复演** 原生求解先模拟升级并选出 9 个包，全部从同一 `main` 签名索引精确匹配版本和字节数。实际断网升级按 APK 工具预升级 2 个、主事务 7 个执行，版本与所选集合一致。用升级后的状态求解 `ca-certificates` 和固定 PostgreSQL 客户端的 15 个 SONAME，另选 11 个包。最终从干净的同一 Node 基础镜像复演，20 个 APK 逐一原生验签，篡改样本被拒。升级与安装两步均成功并读回全部版本，29 个已装包，CA 非空。取固定 PostgreSQL 子清单 `7a396fd2…` 内的 `pg_restore` 和 `libpq` 核验，`pg_restore` 为 16.14，15 个 SONAME 均有实际库路径及包归属。临时验证根文件系统无 Python 解释器。
- **证据位置** 宿主机离线包 `outputs/t42-i1-alpine-eIWvlL/alpine-3.24-x86_64-signed-inputs.tar.gz` 为 7,800,770 字节，SHA-256 `791fd5f84fc29c236d9d80c49f51f2a0a81d1242cb9d04e85e0f7cb84d0b87c9`。独立解包复算两份索引、20 个 APK 和供给回执通过。包内 `supply-receipt.json` SHA-256 `ca9e6700d07c8ece99dda75f334df5401127719aae107d2678b5417626c52c06`，记录固定基础镜像摘要、每包官方来源、签名索引记录和已核对版本。原生断网复演 `evidence/native-replay.txt` SHA-256 `113e158f2a88860e453a00e2930ef127516e9dca701dd97c44e8663023774b64`。来宾以 `/var/tmp/techlong-t42-i1-alpine-eIWvlL` 保存这份签名仓库。离线包附本地仓库配置供后续构建挂载使用，标准 Dockerfile 挂载复验尚未执行。
- **范围与唯一下一步** 范围内。只连接原 CentOS 来宾，验签、升级和运行库校验均在断网、禁止拉取的临时容器完成。数据库连接、服务启停与建库、AWS／GitHub API、标准候选镜像构建、候选发布、云端安装及真实开通均为 0。I1 的 Alpine 供给通过，T4.2「安装候选」保持**进行中**。唯一下一步是用固定输入在原 CentOS 来宾按标准 Dockerfile 做断网清洁构建，并以同一镜像摘要验收 Web 默认入口和开通入口。正式扫描和后续安装验收仍待其各自的回执。

<a id="t42-i1-clean-image"></a>

#### T4.2 I1 断网清洁镜像与双入口验收（2026-11-25，温尼伯）

- **检查点与范围** 用户要求开始上轮唯一下一步。只在原 CentOS Master 以当前工作区封存源码和既有固定输入进行标准 Dockerfile 断网构建。验收目标为该构建的同一镜像配置摘要，测试均使用无数据库或合成端口。已发布源码和云端环境继续按其适用范围验收。
- **实际构建输入** 来宾逐一核对当前工作区封存的 2,207 个文件，源码归档 SHA-256 为 `fb1b7d2807ee361f6805d0ad7a58f642024c860fc8b84f6f4a6db35ca7ce6dfd`，标准 Dockerfile 为 `d9b961b184ec149e91b40f9f3b65fd5c6e55ca3a33d6d8c2bcc8e11894964fbb`。已核对 Node 和 PostgreSQL 的固定 Linux/amd64 子清单 `4ba75f83…` 和 `7a396fd2…`，以及两份 npm 锁文件、npm 缓存归档 `5fc56399…` 和 22 份 Alpine 签名构建输入 `791fd5f8…`。构建前源码目录无 `node_modules`。源码快照包含当轮未提交的代码，证据对应这一工作区快照。[源码回执](../outputs/t42-i1-clean-HrBRQd/source-receipt.json)
- **构建通过** 原 CentOS Master 的 Buildah 1.40.1 用 `--no-cache --layers=false --network=none --pull=never --platform linux/amd64` 构建，npm 仅使用挂载缓存，APK 仅使用挂载的签名仓库。两次 `npm ci`、标准 Dockerfile 的 APK 升级和安装、Web 与开通编译、非 root 断网依赖自检均通过。构建于温尼伯 08:55:18 至 08:58:54，退出码为 0。镜像配置摘要为 `sha256:8642d4081c529ba9a93e70405835df1600ae9ca8adb838e68a4f4b3f02f5fa3e`，本地清单摘要为 `sha256:0fbf9f92f1131e1fccbde56e0a4c07802191facf9e1ef77655e71c1fd2076547`。[构建命令](../outputs/t42-i1-clean-HrBRQd/proof/build.request.json) · [构建日志](../outputs/t42-i1-clean-HrBRQd/proof/build.log) · [镜像标识](../outputs/t42-i1-clean-HrBRQd/proof/image.identity.json)
- **同摘要验收通过** 容器禁止联网和镜像拉取，根文件系统只读。Web 默认命令通过健康、登录页、管理和 API 防护、静态资源检查，镜像内找不到 `python3` 或 `python`。开通命令未给运行绑定时以 `ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE` 退出。合成开通测试 3/3 通过，覆盖单次领取和同进程 Worker → Management → Inspector 顺序，核对固定后端、两份迁移、5 个 ATS 根、`pg_restore` 16.14 及 3 个区域 RDS 根。按单资源装配测试 3/3 通过，覆盖准确绑定、缺失或漂移拒绝、版本固定的签名公钥不匹配时在领取前拦截。测试工具仅在构建完成后临时链接已有的 Vite 8.0.13 依赖，其根锁文件与本次一致，验收后已移除该链接并复核源码清单。[双入口回执](../outputs/t42-i1-clean-HrBRQd/proof/same-image.verified.json) · [按单绑定回执](../outputs/t42-i1-clean-HrBRQd/proof/configured-entry.verified.json)
- **证据与范围核对** 镜像仍保存在原来宾 `localhost/techlong-platform-t42-i1:clean-4f7cvh`。回执从来宾 `/var/tmp/techlong-t42-i1-clean.4f7cvh` 取回，宿主机复算归档及包内 21 项 SHA-256 均一致。归档摘要为 `6f8fc8b0c847a4ea5173090a8a7b35f9f33bc58478621c068c156364a51b6629`。仅使用原来宾和本机，VM 无启停，源码传输在 SSH 认证超时后的临时拒绝解除后重试成功。外网、AWS／GitHub API、镜像推送、候选发布、云端安装、IAM 和真实客户任务领取均为 0。Neon、租户本地库、RDS、生产库分别为连接尝试 0、成功 0、读写 0，数据库启停和建库为 0。[证据归档](../outputs/t42-i1-clean-HrBRQd/evidence.tar.gz) · [证据校验清单](../outputs/t42-i1-clean-HrBRQd/proof/evidence.sha256)
- **状态与唯一下一步** T4.2「安装候选」保持**进行中**。本轮完成 I1 的清洁构建和本地同摘要验收。当前唯一继续点是为该镜像准备现有 I1 OS 安全门槛所需的固定扫描器和新鲜漏洞库，在获准范围内按 HIGH／CRITICAL 门槛扫描同一配置摘要。若需外部取材，先锁定具体来源和范围。准确候选提交、同次正式 CI 的归档与扫描证据，以及 I2–I5 其余安装材料仍待回执。本轮停在候选发布和云端安装之前。[现有 OS 门槛](../.github/workflows/platform-hosting-candidate.yml#L119)

<a id="t42-i1-os-scan"></a>

#### T4.2 I1 同摘要 OS 安全扫描（2026-11-25，温尼伯）

- **检查点与范围** 用户授权准备固定扫描器及新鲜漏洞库，用现有 HIGH／CRITICAL OS 门槛检查原 CentOS 来宾的 `sha256:8642d4081c529ba9a93e70405835df1600ae9ca8adb838e68a4f4b3f02f5fa3e`。扫描器只从现有门槛的 GitHub 公开发行资产及其资产 CDN 获取。漏洞库使用 Trivy 官方配置列出的 `mirror.gcr.io/aquasec/trivy-db:2`，必要时使用 `ghcr.io/aquasecurity/trivy-db:2` 的公开匿名读取。其余工作限本机和原来宾。数据库连接、AWS、GitHub 仓库 API、候选发布和云端安装均在范围外。
- **固定扫描输入已备齐** Trivy 0.75.0 Linux x86-64 发行归档为 51,704,231 字节，SHA-256 `c6e65abddb348e25f10549df887045629cf28cc72453cd1c63acb717316b3f3f` 与现有 CI 固定值一致。官方镜像的 v2 OCI 清单 SHA-256 `5a6b2b3e836d409015147ead8520af8e8c69adb9d026b2daf7a3ff685d3f6fb7` 与 HTTP 摘要首部一致。唯一漏洞库层为 143,586,116 字节，复算 SHA-256 `8b608df07933eac030944adaa81f7aaba4772cd85d89b4086d83222ce998aa61` 与清单一致。归档只含原始 `trivy.db` 和 `metadata.json`，元数据显示版本 2，`UpdatedAt=2026-11-25T13:07:24.554567818Z`，主机核验时约两小时新鲜度。[现有扫描器固定值](../.github/workflows/platform-hosting-candidate.yml#L119) · [原始 OCI 清单](../outputs/t42-i1-os-scan-8642d408/db-oci-manifest.json)
- **同摘要 OS 门槛通过** 原 CentOS 来宾复算三份输入，再确认扫描对象配置摘要 `sha256:8642d4081c529ba9a93e70405835df1600ae9ca8adb838e68a4f4b3f02f5fa3e`、本地清单摘要 `sha256:0fbf9f92f1131e1fccbde56e0a4c07802191facf9e1ef77655e71c1fd2076547`。温尼伯 09:12:01 至 09:13:23，扫描器和临时 Podman Docker 兼容 Unix socket 同在仅有禁用回环的隔离网络命名空间。Trivy 按原配置摘要读取本地镜像，使用预置漏洞库、空忽略文件并纳入无修复版本的发现，退出码 0。原始报告的 `ArtifactName` 与 `Metadata.ImageID` 均等于本轮摘要。复用现有 `checkCandidateScan` 核验得到 `OS_HIGH_CRITICAL_ZERO`，HIGH 0、CRITICAL 0，漏洞库距扫描结束约 2 小时 6 分钟，符合 48 小时门槛。现有门槛定向回归 3/3 通过。[原始扫描报告](../outputs/t42-i1-os-scan-8642d408/proof/os-scan.json) · [本地判定回执](../outputs/t42-i1-os-scan-8642d408/proof/os-scan-local-summary.json) · [定向回归](../outputs/t42-i1-os-scan-8642d408/gate-tests.tap)
- **覆盖与版本回读** Trivy 报告 Alpine 3.24.1，按 Alpine 3.24 仓扫描。同摘要镜像内的 `/etc/alpine-release` 和两处 `os-release` 均读到 3.24.4，已装包读回为 `alpine-release-3.24.4-r0`。扫描列出的 29 个包名和版本与同摘要的原生 APK 清单逐项一致，无漏项或额外项，三处观测保留原值。首次特定包查询在禁网容器内出现 DNS 警告，改用 `apk --no-network` 读取已装版本，离线仓索引缓存缺失的警告一并保留。[版本回读](../outputs/t42-i1-os-scan-8642d408/proof/runtime.release.verified.txt) · [扫描日志](../outputs/t42-i1-os-scan-8642d408/proof/trivy.stderr)
- **证据与范围核对** 原来宾证据在 `/var/tmp/t42-i1-scan.OGMzZ2`，宿主机复算证据归档及包内 21 项 SHA-256 均一致，归档 SHA-256 `64ef11bdbb0f964a30086d3d03775a5439669bb6f11ea4428e67411ce6ed9f41`。公开取材三项均为 HTTP 200，发行归档和漏洞库层各经一次 HTTPS 重定向，未使用后备仓库。扫描过程未出网，临时 Unix 服务已正常退出。镜像重建、镜像拉取或推送、AWS／GitHub 仓库 API、IAM、候选发布、云端安装及真实客户任务领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0。[证据归档](../outputs/t42-i1-os-scan-8642d408/scan-evidence.tar.gz) · [逐项校验清单](../outputs/t42-i1-os-scan-8642d408/proof/scan-evidence.sha256)
- **状态与唯一下一步** I1 本地 OS 扫描通过，T4.2「安装候选」保持**进行中**。唯一下一步是核定 I1 正式候选的提交与归档文件清单，锁定可复算的源码输入供正式 CI 使用。本轮证据对应已封存工作区构建的本地镜像。正式 CI 的构建、归档与扫描回执及 I2–I5 其余验收项待完成，候选发布和云端安装另行审批。

<a id="t42-i1-source-lock"></a>

#### T4.2 I1 正式候选源码锁定（2026-11-25，温尼伯）

- **检查点与实际范围** 用户要求开始上轮唯一继续点。本轮只读核对上轮 2,207 项工作区封存内容和当前差异，再在隔离 Git 索引复算 87 个候选变更路径。包括已验收范围内的 85 项和两项正式供给控制，分别是固定原始字节的 `.gitattributes` 与验证归档提交和准确解包输入的候选工作流。最终为既有 39 项修改、46 项新增和两个删除的旧运行时 Python 路径。原 Python 回归对照和 CA 继续保留固定字节。已在本地 `main` 生成一个候选提交 `c4f73507cb95cc0e2afd1e47a5641a813fb31e15`，树为 `8c3ef14623674471c37205618d59f96702d74985`，与预览树一致。`AGENTS.md` 及四份原有未提交文档均未纳入提交，仍在工作区，暂存区为空。[候选路径清单](../outputs/t42-i1-candidate-source-lock/candidate.paths.txt) · [独立保留清单](../outputs/t42-i1-candidate-source-lock/excluded.paths.txt)
- **归档可复算** 用 Windows Git 2.45.2 以命令级 `core.autocrlf=false` 和 `core.eol=lf` 模拟 Linux CI 换行设置。初次按主机默认换行归档观察到 CRLF 输出差异，改以该设置复算，仓库配置保留原值。两次由该提交生成的 TAR 逐字节一致，`git get-tar-commit-id` 读回准确提交，2,909 个常规文件与 Git 树逐项一致。归档 34,170,880 字节，SHA-256 `3582fba75c81d26f571e64f25dc96f3e88d19f542e8d5a26e3fed02b4c86aef5`。与上轮构建输入重叠的 2,207 项中，1,914 项字节一致，293 项仅由 CRLF 规范为 LF，包括标准 Dockerfile。上轮本地镜像回执仍绑定原工作区封存，本轮归档等待正式 CI 从准确提交重建及扫描。[归档](../outputs/t42-i1-candidate-source-lock/candidate-source.tar) · [提交与逐文件差异回执](../outputs/t42-i1-candidate-source-lock/candidate-source-lock.json)
- **本地验证与范围核对** 现有候选门槛 57 项中 56 项初次通过，唯一的本机 HTTP 用例因沙箱拒绝 `127.0.0.1` 而停止，限本机回环定向复验通过。从候选树解包的 TypeScript 检查、工作流同范围 ESLint 与 Git 差异检查均通过。归档成员检查排除本地私密、AWS 配置和输出目录，候选变更的常见凭据模式核查只命中合成 URL 测试。只执行本地 Git、归档检验和合成测试，远端 Git、推送、正式 CI、候选发布、VM、镜像构建、AWS、云端安装、IAM、真实数据库连接及真实客户任务领取均为 0。[门槛回归](../outputs/t42-i1-candidate-source-lock/candidate-contracts.tap) · [回环复验](../outputs/t42-i1-candidate-source-lock/candidate-loopback.tap)
- **状态与唯一下一步** I1 的本地源码锁定完成，T4.2「安装候选」保持**进行中**。本地保存的 `github/main` 为 `8d6a639a…`，相对它已有 10 个待推送提交，包含历史上已撤销的旧 T4 中间记录，撤销内容未恢复进候选树。本地触发规则静态核对预计匹配九个工作流，包含 GitHub 临时测试数据库和候选产物上传，正式远端基线和实际触发结果仍待核对。唯一下一步是核定正式 CI 的一次 `main` 推送范围，包含待推送历史及全部匹配工作流，取得相应批准后再执行。本轮停在推送、候选发布和云端安装之前。

<a id="t42-i1-ci-push-scope"></a>

#### T4.2 I1 正式 CI 推送范围核定（2026-11-25，温尼伯）

- **检查点及实际目标** 用户要求开始正式 CI 的一次推送范围核定。仅执行 GitHub 目标仓库元数据、分支和工作流状态的只读核查，以及本地 Git 对象复算。GitHub 返回 `veinyyxy/TechlongSoftware`、仓库 ID `1323312747`、可见性公开，`main` 当前 SHA 为 `8d6a639a7af61d042d74e02f0476a80aa2488991`，与本地远端跟踪引用一致，分支保护标志为 false。审核对象为一次普通快进，由该 SHA 更新唯一的 `refs/heads/main` 至 `c4f73507cb95cc0e2afd1e47a5641a813fb31e15`。源树与本地锁定回执相同，归档复算 SHA-256 `3582fba75c81d26f571e64f25dc96f3e88d19f542e8d5a26e3fed02b4c86aef5`。[GitHub 只读回执](../outputs/t42-i1-ci-push-scope/github-readback.json) · [准确提交和路径清单](../outputs/t42-i1-ci-push-scope/push-scope.receipt.json)
- **公开历史范围** 目标更新会使十个提交成为公开 `main` 的可达历史，按顺序为 `6e899cf8`、`3e626f47`、`63180e18`、`b471149e`、`e6c001db`、`34768a05`、`f79dd080`、`c0035673`、`e67b4d69`、`c4f73507`。其中四个旧 T4 中间提交包含旧资源标识、权限范围、网络及费用记录，`c0035673` 是撤回。旧 T4 前至撤回点的树无净差异，候选顶端也未恢复旧公网出口实现。批准时仍须明确接受这些旧中间版本在公开仓库历史中可见。核对新增可达的 189 个文本 blob，常见凭据模式只命中测试中的合成连接串，未发现私钥或已知凭据格式。工作区五份未提交改动均在提交范围外。[完整历史与排除清单](../outputs/t42-i1-ci-push-scope/push-scope.receipt.json)
- **触发边界** 按既有分支推送的双点差异，`8d6a639a…` 至 `c4f73507…` 净变更 129 路径，100 项新增、29 项修改。用准确候选提交的 50 份工作流解析 `push` 分支和路径过滤，得到下列九项，GitHub 状态均为 `active`。共 11 个 GitHub 托管任务，配置超时合计 128 分钟。九项权限均仅声明 `contents: read`，未发现 job 追加权限、OIDC、environment、仓库 Secret 引用或可复用工作流调用。候选提交中无 `workflow_run` 或 `repository_dispatch` 级联触发器。ECR 发布、部署和旧首开工作流均不匹配该推送。[GitHub 分支和路径过滤规则](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#git-diff-comparisons) · [匹配路径、任务和产物](../outputs/t42-i1-ci-push-scope/push-scope.receipt.json)

| 匹配工作流 | 本次触发的任务和主要副作用 |
|---|---|
| `aws-environment-cfn` | 1 个任务，本地 CloudFormation 模板和合同检查 |
| `cloud-worker-candidate` | 1 个任务，GitHub runner 临时 PostgreSQL 18.6，公开 npm 审计，候选证明保留 7 天 |
| `cloud-worker-continuation` | 1 个任务，GitHub runner 临时 PostgreSQL 18.6，延续流程证明保留 7 天 |
| `cloud-worker-journal` | 1 个任务，回环内存 DynamoDB Local，证明保留 7 天 |
| `deployment-progress` | 1 个任务，本地进度状态和界面回归 |
| `instance-release-checks` | 3 个任务，离线回归及两套 GitHub runner 临时 PostgreSQL 16／18 |
| `platform-controller` | 1 个任务，GitHub runner 临时 PostgreSQL 18.6 和控制器回归 |
| `platform-hosting-candidate` | 1 个任务，标准 Dockerfile、匿名 Web、模拟 HTTPS、托管控制检查和新鲜 OS 扫描。首次推送运行最多上传两个三天产物 |
| `platform-image-recovery-candidate` | 1 个任务，本地恢复合同检查 |

- **CI 产物和验收边界** 合计 5 个 runner 临时 PostgreSQL、1 个回环 DynamoDB Local，使用公开 npm／容器及扫描来源和工作流缓存，最多生成 5 个 GitHub Actions 产物。正式候选的首个 `push/main` 运行保留安全摘要，只有构建、冒烟和 HIGH／CRITICAL OS 门槛通过后才上传镜像归档。具备该公开仓库读取权限并登录 GitHub 的用户可下载产物。正式工作流包含镜像内开通依赖自检，完整同摘要双入口仍需在正式 CI 镜像上独立取证。上轮工作区本地镜像继续对应原回执。[正式候选工作流](../.github/workflows/platform-hosting-candidate.yml#L69) · [GitHub 产物读取规则](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
- **状态、范围与唯一下一步** T4.2「安装候选」保持**进行中**。本轮远端目标只读核查 4 项，GitHub 写入、推送、CI 触发、数据库连接、AWS、IAM、镜像仓库发布、云端安装和真实客户任务领取均为 0。本轮只交付范围核定。唯一下一步是取得用户对十个提交的公开历史和九个匹配工作流全部副作用的明确批准，复核远端仍为获批基线后，执行至多一次普通快进推送并按固定 SHA 核对首次正式 CI。若基线或批准范围变化，暂停并重新核定。正式 CI 完成前不填写候选镜像的正式构建、扫描或上传已通过。

<a id="t42-i1-ci-execution"></a>

#### T4.2 I1 获批推送与首次正式 CI（2026-11-25，温尼伯）

- **批准及预期目标** 用户回复「批准」，对应上节已核定的一次普通快进，包括将十个提交及撤回的旧 T4 中间历史公开至 `veinyyxy/TechlongSoftware`，及九个匹配工作流的 CI 副作用。唯一写入为把 `refs/heads/main` 从 `8d6a639a7af61d042d74e02f0476a80aa2488991` 更新到 `c4f73507cb95cc0e2afd1e47a5641a813fb31e15`。后续只读核对该 SHA 的首次推送 CI。镜像仓库发布、云端安装及真实数据库仍在范围外。[批准范围](#t42-i1-ci-push-scope)
- **唯一快进已确认** 复核仓库 ID、公开可见性、远端基线及九个工作流启用状态一致。命令级预推送检查分别通过准确旧 SHA 和拒绝漂移的本地对照，实际推送只接受服务器通告的批准旧 SHA、一个 ref 和准确候选。温尼伯 09:45:33 发起、09:45:37 返回，Git 退出码 0 并报告 `8d6a639a..c4f73507`，独立 GitHub 回读确认 `main=c4f73507cb95cc0e2afd1e47a5641a813fb31e15`。本轮执行普通推送一次。[推送回执](../outputs/t42-i1-ci-execution/push.transport.json) · [远端回读](../outputs/t42-i1-ci-execution/post-push-readback.json)
- **首次正式平台候选通过** GitHub `push/main`、`run_attempt=1`、准确源提交 `c4f73507…` 的运行 `45648556364`、任务 `139326260818` 于温尼伯 09:48:21 成功。运行实际源码 TAR SHA-256 `3582fba75c81d26f571e64f25dc96f3e88d19f542e8d5a26e3fed02b4c86aef5` 与本地锁定一致。标准清洁构建、断网匿名 Web、模拟 HTTPS 及托管控制启动和关闭均通过。镜像配置摘要为 `sha256:b7dbb0d303dc5f8104ac20cb26366506fda978212ded7455c0a6160a81a351f6`，与历史工作区镜像不同。CI 封存的 `image.tar.gz` SHA-256 为 `e4801e3a0c48f61238664a46aaa4c20e63a03a2ec8170b6323023efa9c10bf85`。Trivy 0.75.0 对同一正式配置摘要扫描 29 个 OS 包，HIGH 0／CRITICAL 0，漏洞库约 2 小时 41 分钟新鲜度。[正式候选运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45648556364) · [本地对照回执](../outputs/t42-i1-ci-execution/formal-ci.receipt.json)
- **产物核对** Actions 正式镜像产物 ID `15039795774`，ZIP 为 313,922,810 字节，GitHub 摘要 `sha256:5c0f9ef3ff3bdd6015949979da11ae2abfdb434f9c0f5316b8cd99977c9bdc1a`，温尼伯 11 月 28 日 09:48:12 到期。镜像本轮核对了 CI 封存回执和产物元数据，原件字节验收待下一步。安全产物 ID `15037883369` 的 780 字节 ZIP 已取回，复算 SHA-256 与 GitHub 摘要一致，解包的 `os-scan-summary.json` 与正式扫描日志逐字段一致。实际共可见四个 Actions 产物，另两个为延续控制和 DynamoDB Local 回执。[产物元数据](../outputs/t42-i1-ci-execution/formal-ci.receipt.json) · [已复算安全摘要](../outputs/t42-i1-ci-execution/os-scan-summary.json)
- **相邻 CI 失败** 九个获批工作流为全部首次运行、全部终态，七通过、两失败，共三个失败任务。`cloud-worker-candidate` 的旧 V5 回归对当前源码计算出 82 项，却断言其冻结的 76 项。Git 对象回查确认推送前基线已有 82 项，冻结的 `ca2b38d8…` 复算仍为 76 项且摘要与原绑定一致。`instance-release-checks` 的 offline 和 PG16 两任务均因当前 `neon-repository.ts` 的整文件摘要偏离历史固定输入而报 `FIRST_OPEN_MIDDLE_REPOSITORY_SHA`。12 个固定 SQL 字面量的静态复算保持一致，PG16 的该用例在连接前即停止。保留原门槛和失败状态，本轮只定位，不改代码或重新触发。[所有运行终态](../outputs/t42-i1-ci-execution/first-ci-terminal.json) · [Cloud Worker 失败](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45648556281) · [实例发布失败](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45648556159) · [失败详情](../outputs/t42-i1-ci-execution/sibling-ci-failures.json)
- **范围、状态和唯一下一步** 普通快进 1 次，触发与审批一致的九个工作流，后续只读收集。额外推送、手动派发、重跑、AWS 调用、ECR 发布、云端安装、真实数据库连接、IAM 变更、真实客户任务领取均为 0。T4.2「安装候选」保持**进行中**。唯一下一步是在产物到期前校验正式运行 `45648556364` 的固定镜像原件，在原 CentOS 来宾以 `sha256:b7dbb0d3…` 完成断网 Web 默认入口和同进程 Worker → Management → Inspector 复验。两个相邻 CI 的冻结输入回归及 I2–I5 其余验收仍待收口。本轮停在镜像仓库发布和云端安装之前。

<a id="t42-i1-formal-offline-dual"></a>

#### T4.2 I1 正式产物断网双入口验收（2026-11-25，温尼伯）

- **检查点及授权范围** 用户要求开始上节唯一继续点。本轮只从 GitHub 取回首次 `push/main` 运行 `45648556364` 的准确产物 `15039795774`，并在原 CentOS 来宾离线验收该产物。宿主机收到的 ZIP 为 313,922,810 字节，SHA-256 `5c0f9ef3ff3bdd6015949979da11ae2abfdb434f9c0f5316b8cd99977c9bdc1a` 与 GitHub 元数据一致。预期镜像配置摘要为 `sha256:b7dbb0d303dc5f8104ac20cb26366506fda978212ded7455c0a6160a81a351f6`。原来宾 SSH 按固定主机密钥连通，已确认 Podman 5.5.1 和先前锁定的验收工具可用。[正式 CI 回执](#t42-i1-ci-execution)
- **原件校验通过** ZIP 的三个常规文件为 `image.tar.gz`、`image-receipt.json` 和 `SHA256SUMS`。宿主机复算文件清单、镜像归档及回执。内部镜像归档为 313,921,812 字节，SHA-256 `e4801e3a0c48f61238664a46aaa4c20e63a03a2ec8170b6323023efa9c10bf85`。原始配置成员的字节独立复算为获准配置摘要，源码提交 `c4f73507cb95cc0e2afd1e47a5641a813fb31e15`、运行号及首次运行均与 CI 回执一致。原来宾复算已传入的镜像、正式源码 TAR 和合成夹具，复用现有 `image-artifact.mjs verify` 通过。[宿主机原件回执](../outputs/t42-i1-formal-dual-entry/host-archive.verified.json)
- **正式镜像同摘要通过** 原 CentOS 在独立断网命名空间以 Podman 本地加载 `image.tar.gz`，退出码 0。按配置摘要读回 Linux/amd64、用户 `node` 和 Web 默认命令。Podman 本地清单摘要为 `sha256:8ae273c3775da1270269f3d00c4c34536fd20976a1eab9ed8a2e76fa64a94d87`，用于本地镜像识别。三组入口容器逐个核对同一配置摘要，禁止镜像拉取和联网，根文件系统只读。Web 默认入口通过健康、登录页、管理与 API 防护及 18 项浏览器资源检查，镜像内无 Python 解释器。开通命令无运行绑定时按预期返回 `ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE`。固定后端、两份迁移、5 个 ATS 根、区域 RDS CA 和 `pg_restore` 16.14 通过镜像内检查。正式源码的三项合成用例通过，验证同进程 Worker → Management → Inspector 顺序、单次领取及异常关闭。补充的按单资源绑定夹具三项也通过，覆盖缺失或漂移、签名公钥不符在领取前拦截。标准验证器于温尼伯 10:00:09 退出码 0。[加载身份](../outputs/t42-i1-formal-dual-entry/proof/image.identity.json) · [正式双入口回执](../outputs/t42-i1-formal-dual-entry/proof/same-image.verified.json) · [补充合成回执](../outputs/t42-i1-formal-dual-entry/proof/configured-entry.verified.json)
- **证据与范围核对** 标准验证器取自正式 CI 同字节源码 TAR `3582fba7…`。来宾复用 Node 24.18.0 以及根锁文件一致的 Vite 8.0.13，验收后已移除测试专用链接。补充夹具独立绑定 SHA-256 `fd437be2…`。原件保存在宿主机，正式镜像保留于原来宾。来宾回执路径为 `/var/tmp/t42-i1-formal.T1E6Vt`，宿主机复算归档及包内 19 项摘要通过，归档 SHA-256 为 `455d05207b17d49fda1a237d3a5152afc423917ed8b68e93674f774e8ce0acca`。只取回一个正式 GitHub 产物，只访问本机和原 CentOS 做本地传输和断网验收。镜像重建、远程镜像拉取、Git 推送、CI 重跑、AWS、IAM、ECR 发布、云端安装和真实客户任务领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0。[来宾证据归档](../outputs/t42-i1-formal-dual-entry/guest-evidence.tar.gz) · [校验清单](../outputs/t42-i1-formal-dual-entry/proof/guest-evidence.sha256)
- **状态与唯一下一步** I1 正式产物原件、同摘要双入口及合成开通已通过，T4.2「安装候选」保持**进行中**。唯一下一步是离线修正两项相邻 CI 的历史源码取材。Cloud Worker V5 的历史闭包用各项已冻结的 76 文件 Git 来源复算，实例发布的历史中段回归使用经原摘要核对的 Neon 文件。保留既有安装绑定、源码和 SQL 校验门槛，当前候选路径的回归覆盖另保留。两项相邻 CI 的结果以及 I2–I5 其余验收仍待收口。本轮停在镜像仓库发布和云端安装之前。

<a id="t42-i1-frozen-ci-sources"></a>

#### T4.2 I1 相邻 CI 冻结源码修复（2026-11-25，温尼伯）

- **检查点及授权范围** 用户要求开始上节唯一继续点。只修改两项相邻 CI 的历史测试和必要的 CI 取材，使用已经核对的 Git 原件离线复验。沿用原安装绑定及原源码、SQL 校验门槛。正式 CI 重跑、Git 推送、数据库、AWS、镜像仓库发布和云端安装在本轮范围外。[原失败回执](../outputs/t42-i1-ci-execution/sibling-ci-failures.json)
- **Cloud Worker V5** 历史测试从固定提交 `ca2b38d8c756dd8fb800a88ded596c93687f278f` 导出离线临时树，以该树原有计算器复算 76 文件闭包，与已冻结值 `70ee60eb7c5d3a7144a08c33587d81ef255a5f0126107f03b85541b7e7f961ac` 及原安装绑定对照。禁用 Git 替换对象及惰性网络取材，原件缺失会失败。原失败步骤相同的 11 文件用例 96/96 通过。现候选的独立闭包仍实测为 82 项、`a060848b4f93ad1eb2af868977118e00c6083cdf159bc2f77cdd30124e7d5bb2`。现有运行、包、闭包和候选根的四项离线检查均通过。[历史闭包回归](../tests/cloud-worker-dns-release-v5.test.mjs#L43) · [步骤回执](../outputs/t42-i1-ci-frozen-source/cloud-worker.json) · [当前候选闭包](../outputs/t42-i1-ci-frozen-source/cloud-current-closure.log)
- **实例发布历史回归** 离线及既有 PG16 测试通过同一测试专用 Git 读取入口取得历史中段编译器引入提交 `8d6a639a7af61d042d74e02f0476a80aa2488991` 的原 Neon 源码。Git blob 为 `d8a0d18146c205cb76a821a1e389ccee10e9ec0b`，LF SHA-256 为 `390e4f911056404a7c283c243143b51337dbbde422f6081f93a7bca37abe443a`。编译仍执行原整文件 SHA 和 SQL 校验，变更源码的拒绝断言通过。实例离线步骤 133 通过、2 跳过，后两项对应本轮未启用的 T3 原生 PostgreSQL 与历史私有回执缺席。PG16 两项在无数据库配置下按原测试守卫跳过，实际 PG16 验证待正式 CI。[固定源码入口](../tests/first-onboarding-middle-source.mjs) · [离线步骤](../outputs/t42-i1-ci-frozen-source/instance-offline.json) · [PG16 守卫回执](../outputs/t42-i1-ci-frozen-source/pg-guards.json)
- **范围与配套验证** 代码改动共六个路径，含两份 CI 配置、三个测试及一个共享测试源码入口。仅对读取固定 Git 来源的三个 CI checkout 启用完整历史，并纳入共享入口的既有路径触发和定向 lint。对照上一次正式候选，工作流权限、触发规则、服务和其余步骤校验一致，生产代码及安装和 SQL 门槛差异为 0。TypeScript、定向 ESLint、Git 差异检查均通过。Git 提交、推送、CI 触发或重跑、Git 惰性网络取材、数据库连接及启停、AWS、ECR 发布和云端安装均为 0。[源码及工作流核对](../outputs/t42-i1-ci-frozen-source/source-and-workflow.json) · [TypeScript 回执](../outputs/t42-i1-ci-frozen-source/typecheck.json) · [ESLint 回执](../outputs/t42-i1-ci-frozen-source/lint.json)
- **状态与唯一下一步** 两项相邻 CI 的源码取材本地修复及授权范围内的离线验证通过。首次正式 CI 的失败记录保留，后续正式工作流及其合成 PostgreSQL 作业待核。T4.2「安装候选」保持**进行中**。唯一下一步是核定六个修复路径的本地候选提交与后续 CI 触发范围，锁定准确的新 SHA。推送、镜像仓库发布和云端安装各按范围审批。

<a id="t42-i1-ci-fix-lock"></a>

#### T4.2 I1 相邻 CI 修复锁定与推送范围（2026-11-25，温尼伯）

- **本地候选锁定** 用户要求开始上节唯一继续点。隔离索引预览并按路径提交两份工作流、三个测试、一个新测试辅助模块。新本地 `main` 提交为 `3ba416ae5fa94141d23690439ea2cf1b460ce948`，父提交 `c4f73507cb95cc0e2afd1e47a5641a813fb31e15`，候选树 `6a00dafbf8551d3ffaaf179f0fe4982402c871a9` 与预览一致。六个提交路径为五项修改、一项新增，提交差异检查通过。进入本轮时 `AGENTS.md` 和四份文档已暂存，五个原暂存 Git 对象提交前后逐项一致，继续保留。两份冻结来源均是新提交祖先。原本地两组离线测试和静态核验回执继续对应这六路径。[六路径、源码和暂存回执](../outputs/t42-i1-ci-fix-lock/fix-commit.json) · [隔离预览](../outputs/t42-i1-ci-fix-lock/fix-tree-preview.json)
- **精确远端范围** GitHub 三项只读核查确认 `veinyyxy/TechlongSoftware` 为公开仓库，仓库 ID `1323312747`，远端 `main=c4f73507cb95cc0e2afd1e47a5641a813fb31e15`，分支保护标志为 false。拟批准的更新仅为一次这一基线至 `3ba416ae5fa94141d23690439ea2cf1b460ce948` 的普通快进，只新增该一个公开提交，净差异六个路径。按候选提交的 50 份工作流、其中 26 份适用 `push/main` 的过滤规则复算，只匹配 `cloud-worker-candidate` 和 `instance-release-checks`，两者都已启用。正式平台镜像候选、ECR 发布、云端安装和旧开通工作流均无匹配。[远端回执](../outputs/t42-i1-ci-fix-lock/github-readback.json) · [提交绑定的匹配清单](../outputs/t42-i1-ci-fix-lock/push-scope.verified.json)
- **待批准 CI 副作用** 两项工作流共 4 个 GitHub 托管任务，超时配置合计 42 分钟，使用公开依赖、容器镜像、npm 缓存，Cloud Worker 执行公开 npm 审计。三个 PostgreSQL 服务限 runner 的合成环境，分别为 Cloud Worker 18.6、实例发布 PG16 和 PG18。Cloud Worker 最多上传一份保留 7 天的 Actions 测试回执。声明权限均为 `contents: read`，无追加 job 权限、environment、OIDC、仓库 Secret 引用或远端可复用 workflow 调用，无级联派发触发器。首次 CI 的两项失败保留为其原 SHA 的历史结果，修复验证应读回新 SHA 的首次运行。[Cloud Worker 配置](../.github/workflows/cloud-worker-candidate.yml) · [实例发布配置](../.github/workflows/instance-release-checks.yml) · [副作用回执](../outputs/t42-i1-ci-fix-lock/push-scope.verified.json)
- **状态、范围和唯一下一步** T4.2「安装候选」保持**进行中**。本轮本地提交 1 次、GitHub 只读 3 项，推送、CI 触发、重跑、数据库连接或启停、AWS、ECR 发布和云端安装均为 0。唯一下一步是取得对准确 SHA 和两项 CI 全部副作用的明确批准。复核远端仍为批准基线后，至多执行一次普通快进，仅核对新 SHA 的首次两个 CI 及其 runner 合成 PostgreSQL 结果。基线或范围改变时停止并重新核定。I2–I5 其余安装候选项仍待验收。

<a id="t42-i1-ci-fix-execution"></a>

#### T4.2 I1 相邻 CI 获批复验（2026-11-25，温尼伯）

- **批准、预期目标与范围** 用户明确回复「批准」，对应上节一次普通快进，仅从 `c4f73507cb95cc0e2afd1e47a5641a813fb31e15` 更新远端 `refs/heads/main` 到 `3ba416ae5fa94141d23690439ea2cf1b460ce948`，并只读核对该 SHA 的两项首次 CI。用户随后确认本地直接子提交 `696d1758d790237c0c40974dde990499824691b9` 为其文档提交。该提交只改五个工作区准则和文档路径，本轮推送准确修复 SHA，文档提交保留在本地分支。[批准范围](#t42-i1-ci-fix-lock)
- **唯一快进已完成** 推送前复核目标仓库、分支基线及两项工作流启用状态。命令级钩子通过正确基线并拒绝偏移基线及用户文档 SHA，对实际服务器通告做同样核对。温尼伯 10:24:24 发起、10:24:26 成功返回 `c4f73507..3ba416ae`。GitHub 独立回读远端 `main=3ba416ae5fa94141d23690439ea2cf1b460ce948`，本地 HEAD 仍为 `696d1758…`，暂存区逐项一致。观测到两项获批首次运行 `45653518877`、`45653518722`。[推送回执](../outputs/t42-i1-ci-fix-execution/push.transport.json) · [远端回读](../outputs/t42-i1-ci-fix-execution/post-push-readback.json)
- **Cloud Worker 正式通过** `3ba416ae…` 的 `push/main` 首次运行 `45653518877` 于温尼伯 10:25:43 成功。冻结 76 文件闭包对应 TAP 用例通过，当前候选闭包仍为 82 项且摘要原值一致。runner 内 PostgreSQL 18.6 窄角色证明 15 项、恢复证明 10 项全部通过。恢复证明使用模拟 provider GUC，两份报告的正式 Neon 和 AWS 计数均为 0。唯一 Actions 产物 ID `15041393609`，7,583 字节，ZIP SHA-256 `3418f1fa00144bea9d6c8641020860d2bbf1e03d141eda759eb63aa4b3868195` 已与 GitHub 核对，六份报告原件已保留。[Cloud Worker 首次运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45653518877) · [产物校验回执](../outputs/t42-i1-ci-fix-execution/worker-proof.verified.json)
- **实例发布两过一失败** 同 SHA 首次运行 `45653518722` 于温尼伯 10:25:38 为失败。离线任务的固定中段源码校验和变更拒绝用例通过。PG18 的非超级用户部署、所有权、ACL 和登录核验实际执行，2/2 通过。PG16 原先的 `FIRST_OPEN_MIDDLE_REPOSITORY_SHA` 已通过，单次领取用例通过，固定中段 RPC 用例实际执行时在领取前拒绝，SQLSTATE `P0001`，错误 `FIRST_OPEN_MIDDLE_PRECLAIM`。合成夹具在调用 readiness 前即向该环境写入一条 `deployment_environment_bindings` 记录，原冻结 SQL 明确拒绝该环境存在任何绑定。已定位到这处确定冲突，其余前置条件仍应随修复复验。后续 PG16 串行用例缺少本次通过证据。[实例发布首次运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45653518722) · [任务日志证据](../outputs/t42-i1-ci-fix-execution/ci-job-evidence.json) · [失败提交的夹具输入](https://github.com/veinyyxy/TechlongSoftware/blob/3ba416ae5fa94141d23690439ea2cf1b460ce948/tests/first-onboarding-claim-postgres.test.mjs#L174) · [原前置条件](../ops/aws-sandbox/first-onboarding-middle-ddl.ts#L252)
- **状态、范围与唯一下一步** 按批准进行普通快进 1 次。两项首次工作流及四个任务全部终态，任务 3 通过、1 失败，范围内使用三个 runner 临时 PostgreSQL 并上传一份测试回执。额外推送、手动派发、重跑、本机数据库启停或连接、生产 Neon、AWS、IAM、ECR、云端安装和真实任务领取均为 0。T4.2「安装候选」保持**进行中**。唯一下一步是离线修正 PG16 合成夹具的领取前状态，令正例在空环境绑定下核对 readiness，并保留原 SQL 对已有绑定的拒绝检查。后续正式 CI 另按范围批准，I2–I5 其余验收仍待完成。[两项首次运行终态](../outputs/t42-i1-ci-fix-execution/first-ci-terminal.json)

<a id="t42-i1-pg16-preclaim-fixture"></a>

#### T4.2 I1 PG16 领取前夹具修复（2026-11-25，温尼伯）

- **检查点与范围** 用户要求开始上节唯一继续点。只修改 PG16 中段 RPC 的合成测试夹具并离线核对，保留历史 Git 源码输入、生产 SQL 领取前守卫和原时间窗。正式 CI 与数据库实际执行另行审批。[原失败任务](../outputs/t42-i1-ci-fix-execution/ci-job-evidence.json)
- **单文件修复** 中段 RPC 正例从无环境绑定开始检查 readiness。负例单独用保存点写入同一环境绑定，断言 PostgreSQL 精确返回 `P0001 FIRST_OPEN_MIDDLE_PRECLAIM`。负例在 `finally` 回滚并释放保存点，再对空绑定核对 readiness，随后沿用既有模拟 authority、领取及租约流程。唯一测试代码修改为 `tests/first-onboarding-claim-postgres.test.mjs`。[正负夹具序列](../tests/first-onboarding-claim-postgres.test.mjs#L207)
- **离线证据** 静态核对确认正例、独立负例、回滚和再次 readiness 均在领取前。用冻结 Neon 来源编译正式 DDL，确认其 LF SHA-256 `390e4f91…`，现有 readiness SQL 保留目标环境有绑定即拒绝的谓词。实例发布离线组 133 项通过、2 项按原守卫跳过。PG16 数据库文件可加载，两项数据库用例在无配置下按预期跳过。TypeScript、定向 ESLint、Git 差异检查均通过。实际正负 PG16 行为仍待 runner 验证。[序列与冻结 SQL 回执](../outputs/t42-i1-pg16-preclaim-fixture/fixture-sequence.json) · [离线测试回执](../outputs/t42-i1-pg16-preclaim-fixture/instance-offline.json) · [PG16 守卫回执](../outputs/t42-i1-pg16-preclaim-fixture/pg-guards.json)
- **状态与唯一下一步** 本轮数据库连接及服务启停、AWS、Git 提交或推送、CI 触发或重跑、ECR 和云端安装均为 0。用户文档提交 `696d1758…` 仍在本地，`3ba416ae…` 的失败回执保留。T4.2「安装候选」保持**进行中**。唯一下一步是核定该单文件修复的独立候选 SHA、远端基线及 CI 触发范围，保留用户现有文档提交在本地。正式 PG16 复验经其范围批准后再执行，I2–I5 其余验收仍待完成。

<a id="t42-i1-pg16-candidate-lock"></a>

#### T4.2 I1 PG16 单文件候选锁定与推送范围（2026-11-25，温尼伯）

- **独立候选锁定** 用户要求开始上节唯一继续点。隔离索引从 `3ba416ae5fa94141d23690439ea2cf1b460ce948` 载入基线，仅加入 `tests/first-onboarding-claim-postgres.test.mjs`。候选树 `338b70928dd9ac3c814599b24f11c3431a9c6633` 与独立树摘要复算一致，测试 blob 为 `2a3b5e4c4eee9c5cbb8ecbbe66408df3faec2755`，对应上节离线复验。生成的本地提交对象为 `cae78690220db760e2d9f3eb42d4b082a04b829c`，仅一个父提交且净差异一个文件，Git 差异检查通过。未创建或更新 Git 引用。隔离操作前后核对原暂存区、工作区和本地 `main=696d1758d790237c0c40974dde990499824691b9` 均一致。候选对象包 SHA-256 `aaea5e962c2254c35c2814b61d52bf06cf884dc197b4a8ae103d9e1442e695c4`。[提交及保留回执](../outputs/t42-i1-pg16-candidate-lock/fix-commit.json) · [候选对象包](../outputs/t42-i1-pg16-candidate-lock/candidate-objects.pack)
- **精确远端与 CI 范围** GitHub 三项只读核查确认目标为公开仓库 `veinyyxy/TechlongSoftware`、仓库 ID `1323312747`，远端 `refs/heads/main` 仍为 `3ba416ae5fa94141d23690439ea2cf1b460ce948`。拟批准的普通快进仅新增 `cae78690220db760e2d9f3eb42d4b082a04b829c`。候选与用户文档提交的共同祖先为远端基线。复算准确候选的 50 份工作流，其中 26 份适用于 `push/main`，唯一匹配为已启用的 `instance-release-checks`。包含 offline、postgres、first-purchase-pg18 共三个 GitHub 托管任务，各限时 10 分钟，使用公开依赖、容器镜像和 npm 缓存。两个 runner 内合成 PostgreSQL 为 PG16、PG18。权限 `contents: read`，无 OIDC、environment、仓库 Secret、Actions 产物或级联派发。Cloud Worker、正式镜像候选、ECR 发布和云端安装均无匹配。[GitHub 只读核对](../outputs/t42-i1-pg16-candidate-lock/github-readback.json) · [候选 CI 范围回执](../outputs/t42-i1-pg16-candidate-lock/push-scope.verified.json)
- **状态与唯一下一步** T4.2「安装候选」保持**进行中**。本轮只新增本地候选对象并核定源与触发范围。推送、CI 触发或重跑、数据库连接及启停、AWS、ECR 和云端安装均为 0。唯一下一步是取得对确切候选 SHA 的一次普通快进和上述实例发布 CI 副作用的明确批准，届时复核远端基线后按候选 SHA 至多推送一次，核对首次运行中实际 PG16 与其他任务。本地文档提交继续保留，旧失败回执保留在 `3ba416ae…`。

<a id="t42-i1-pg16-first-ci"></a>

#### T4.2 I1 PG16 候选获批快进与首次 CI（2026-11-25，温尼伯）

- **检查点与批准范围** 用户明确批准将公开仓库 `veinyyxy/TechlongSoftware` 的 `refs/heads/main` 从 `3ba416ae5fa94141d23690439ea2cf1b460ce948` 至多一次普通快进到 `cae78690220db760e2d9f3eb42d4b082a04b829c`，以及该提交自动触发的首次 `instance-release-checks`。只复核目标与远端基线、推送独立候选和只读核对首次运行。[准确候选及副作用范围](#t42-i1-pg16-candidate-lock)
- **快进与远端回读** 四项公开 REST 预检匹配，候选历史 `push` 运行数为 0。温尼伯 10:45:36 完成一次普通快进，Git 推送前检查确认服务器通告的准确旧 SHA。推送前后本地 `main=696d1758…`、原暂存区和跟踪文件差异一致。10:45:46 首次 REST 分支回读仍显示旧 SHA，原回执保留。10:46:08 独立使用 `git ls-remote --refs` 确认远端 `refs/heads/main` 已为准确候选。[预检](../outputs/t42-i1-pg16-first-ci/preflight.json) · [推送回执](../outputs/t42-i1-pg16-first-ci/push.transport.json) · [首次 REST 回读](../outputs/t42-i1-pg16-first-ci/post-push-readback.json) · [Git 引用回读](../outputs/t42-i1-pg16-first-ci/git-ref-readback.json)
- **首次 CI 结果** 对准确 SHA 只发现一次 `push/main` 运行。`instance-release-checks` 运行 `45657400768` 第 1 次尝试成功，offline、postgres、first-purchase-pg18 三项通过，Actions 产物 0。`postgres` 的 DDL／角色事务步骤通过。runner 的 PostgreSQL 实际为 **16.16**，`first-onboarding-claim-postgres.test.mjs` 通过 2 项、失败 0、跳过 0，其中含本轮的中段 RPC 夹具。PG18 runner 实际为 **18.7**，非超级用户安装及回读测试通过 2 项、失败 0、跳过 0。两套数据均为 CI 合成数据，正式迁移目标仍为 16.14。[首次 Actions 运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45657400768) · [作业及产物回读](../outputs/t42-i1-pg16-first-ci/first-ci-terminal.json) · [PostgreSQL 日志证据](../outputs/t42-i1-pg16-first-ci/postgres-job-log-evidence.json)
- **范围对照与唯一下一步** 一次普通快进和一次自动 CI，与批准一致。只读核对含 REST 预检 4 项、REST 分支回读 1 项、Git 引用回读 1 项、Actions 元数据 3 项、日志 2 项。手动派发、重跑、连接现有数据库、调用 AWS、发布镜像或 Lambda、云端安装和真实领取均为 0。保留上轮失败历史及本地用户文档提交。T4.2 保持**进行中**。下一步只在本地封装并验证当前源码对应的 I2 Node 22 Lambda ZIP，记录代码摘要。真实别名版本、任务定义及 I2–I5 其余候选验收待回执，云端发布和安装另审。

<a id="t42-i2-launcher-zip"></a>

#### T4.2 I2 启动器 Node 22 Lambda ZIP（2026-11-25，温尼伯）

- **检查点与范围** 用户要求开始上一回执的唯一下一步。本轮只使用当前源码、已有本地缓存与合成测试生成和验证启动器候选，记录 ZIP 代码摘要。第 6.1 节开头曾显示已完成的 I1 同摘要验收，依据上轮回执、对应行与手册、主线的 I2 继续点补齐同步，保留 I1 历史。[I1 收尾及 I2 入口](#t42-i1-pg16-first-ci)
- **准确来源与构建** 以本地已核对的远端提交 `cae78690220db760e2d9f3eb42d4b082a04b829c` 为输入。预检发现工作区安装的 `@aws-sdk/core` 为 `3.981.2`，锁定版本为 `3.977.8`。改用隔离的 Git 原件及已有离线缓存，首次安装超时后在同一隔离目标重新执行 `npm ci --offline --ignore-scripts` 并通过。锁文件 SHA-256 `5bd3020275d3993dcc0b9ed81fafaf6cf0afc605908ca80def06ba6b5ce52194`，共核对 59 个 Git 文件和 40 个实际打包依赖／工具。原项目依赖、暂存区、本地 `main` 和用户文档提交均保留。[输入核对](../outputs/t42-i2-launcher-zip/locked-inputs.json) · [离线安装日志](../outputs/t42-i2-launcher-zip/offline-npm-ci-retry.log)
- **产物与验收** Node **22.19.0** 下用 Vite／Rolldown 两次构建得到逐字节相同的 ZIP，共 201,939 字节、19 个成员。ZIP SHA-256 为 `35bca8e3c6fa90047b75ba7d98fc4f153784142a5e4f4ccf0965011ee871dbda`，Lambda `CodeSha256` 对应 `Nbyo48b6kAR7dbp9mPxPFTeEFCpeT0zPCWUBHuhx29o=`。从 ZIP 解包验证 `index.handler`、非法输入和未授权运行环境拒绝，以及 `certs/amazon-rds.pem` 的三个 `ca-central-1` 根证书。含启动器、Web 通知、调度与回执绑定的合成回归 19 通过、0 失败、0 跳过。[ZIP](../outputs/t42-i2-launcher-zip/launcher.zip) · [逐文件及摘要回执](../outputs/t42-i2-launcher-zip/launcher.verified.json) · [合成测试](../outputs/t42-i2-launcher-zip/synthetic-tests.tap)
- **范围对照、剩余项与唯一下一步** I2 本地打包检查点通过，T4.2 保持**进行中**。对控制库、租户本地库、两套 RDS 和生产库的连接尝试、成功与读写均为 0。数据库启停、建库、AWS／GitHub 调用、推送、IAM 变更、发布、真实调度、领取和云端安装均为 0。数字别名版本、实际任务定义、迁移 `0013` 和 I3–I5 的目标证据待核。唯一下一步是核定并另审两座准确原栈的首次定向只读范围，固定 Source 身份 1 次，两栈各四项状态及 Original，最多 9 次 AWS API。实际读取、别名和其他资源、发布、安装各按准确批准推进。[首次只读范围](#t42-install-material-audit)

<a id="t42-original-stacks-read-scope"></a>

#### T4.2 两座原栈的首次定向只读范围（2026-11-25，温尼伯）

- **检查点与实际目标** 用户要求开始上一回执的唯一下一步。本轮仅核对本地已有材料，固定 Sandbox `402010193138`／`ca-central-1` 的 Source `techlong-sandbox-user`、IAM ARN 与 UserId，以及平台 `techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7` 和 Cell `techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1` 两座完整 ARN。11 月 24 日停费回执中的保留资源 7／12 只作历史比对。以 `cae78690…` 和已验收的 I2 ZIP 固定本轮候选来源。[历史依据](#t42-install-material-audit) · [I2 打包回执](#t42-i2-launcher-zip)
- **已核定的请求** 一次窗口最多 5 分钟，拟先向区域 STS 核对身份 1 次，再以两栈完整 ARN 各调用 `DescribeStacks` 和 `ListChangeSets` 一次，仅两栈均核对通过后，各取 `GetTemplate(Original)` 和 `ListStackResources` 一次。总计最多 9 次，每请求最多一次。沿用已有有效的固定 Source 登录缓存，网络刷新、身份替换、重试、轮询和翻页均为零。身份或归属不符、响应缺页或不完整、存在可执行／在途／未知变更集、请求错误或到达截止时停止。云上观测时间、执行窗口起点和事实有效期均待实际读取。[九项只读清单](../outputs/t42-original-stacks-read/read-scope.review.json)
- **证据与范围对照** SHA-256 `a4d984758532edbfe87e1477efdff33877692ddfd63faca86d753553ec6c04fc`。7 份本地依据摘要复算一致，离线验证 9 项请求与 5 类 SDK 命令入参，并验证替换栈、改端点、翻页、重试、扩大调用和复用批准等 10 种变更均拒绝。获批读取仅留去敏状态、时间、物理归属及原模板摘要，完整模板、参数和输出值只进内存。AWS／GitHub 调用、凭据和私密配置读取、现有数据库连接及读写、建库、启停、IAM、发布、恢复、安装和真实领取均为 0。[离线验收回执](../outputs/t42-original-stacks-read/read-scope.verified.json)
- **状态、剩余项与唯一下一步** T4.2 保持**进行中**，审批准备已就绪，现场事实与其余 I2–I5 回执待取得。唯一下一步是取得对该准确 SHA 的明确批准，再在有效 Source 会话下执行一次定向只读核对。本次范围只到平台及 Cell 原栈，同名替代、第三栈、其它资源 API、AWS 写入、环境恢复和云端安装均须另审。

<a id="t42-original-stacks-read-execution"></a>

#### T4.2 两座原栈首次定向只读执行（2026-11-25，温尼伯）

- **检查点与批准范围** 用户明确批准清单 SHA-256 `a4d984758532edbfe87e1477efdff33877692ddfd63faca86d753553ec6c04fc` 的一次只读核对。只允许固定 Source 的区域 STS 一次，以及两座准确原栈各四项 CloudFormation 请求。窗口最长 5 分钟。离线用内存 XML 响应验证成功轨迹，以及身份、缺页、争用、Original 阶段和绑定不符的 5 条停止路径。[准确只读清单](#t42-original-stacks-read-scope) · [离线回执](../outputs/t42-original-stacks-read/reader-offline.verified.json)
- **实际动作与停止证据** 温尼伯 11:17:35.236 开始，固定原截止 11:22:35.236。只在内存读取一次按固定 Source ARN 派生的原登录缓存，记录 11:17:35.251 停在 `FIXED_SOURCE_CACHE_DOES_NOT_COVER_WINDOW`。当前材料无法覆盖截止时点，未得到 AWS 身份响应，也未取得两栈 Original、变更集或物理归属。观测时间和事实有效期均为空。去敏结果 SHA-256 `f9c80d1c3b89427ccdf5a2f629294f10cda0a0d393ab2b786230d5eae9e11afd`。[窗口回执](../outputs/t42-original-stacks-read/read-attempt.intent.json) · [停止回执](../outputs/t42-original-stacks-read/read-result.json)
- **范围对照、剩余项与唯一下一步** 区域 STS 尝试 0、CloudFormation 尝试 0。网络登录或刷新、重试、翻页、AWS 写入、数据库连接及读写、启停或建库、IAM、发布、恢复、安装和真实领取均为 0。T4.2 保持**进行中**。唯一下一步是用户刷新同一固定 Source `techlong-sandbox-user` 登录，再明确批准一次同范围只读核对。届时开独立的新回执和实际窗口，保留此次停止记录。I2–I5 的现场事实待核。

<a id="t42-original-stacks-source-refreshed"></a>

#### T4.2 原栈只读接续准备（2026-11-25，温尼伯）

- **实际目标与证据** 用户已确认刷新固定 Source `techlong-sandbox-user`。只准备独立回执目录，逐字节核对并复用原只读清单、读取器和 6 条离线验证结果。原执行意图、停止事件和回执的摘要均已核对。AWS 身份尚待当轮 STS 核实，新窗口未开始。AWS 调用、Source 缓存读取、数据库连接、云端写入、启停和安装均为 0。[新一轮准备回执](../outputs/t42-original-stacks-read-b/ready.json) · [原停止回执](#t42-original-stacks-read-execution)
- **状态与唯一下一步** T4.2 保持**进行中**。等待用户明确批准依据准确 SHA-256 `a4d984758532edbfe87e1477efdff33877692ddfd63faca86d753553ec6c04fc` 执行新一次同范围只读核对。仍限固定 Source 身份 1 次及两座原栈各四项 CloudFormation 请求，5 分钟、最多 9 次 AWS API。两座 Original 和归属仍待观察。[准确清单](../outputs/t42-original-stacks-read-b/read-scope.review.json)

<a id="t42-original-stacks-read-b"></a>

#### T4.2 原栈只读接续执行（2026-11-25，温尼伯）

- **检查点与批准范围** 用户明确批准刷新后按相同清单 `a4d984758532edbfe87e1477efdff33877692ddfd63faca86d753553ec6c04fc` 新开一次窗口。复用已核验读取器，校对既有只读范围及前一停止回执后，在独立目录执行。只限 5 分钟，区域 STS 一次与两座准确原栈各四次 CloudFormation 读取。[准确清单](../outputs/t42-original-stacks-read-b/read-scope.review.json) · [接续准备](#t42-original-stacks-source-refreshed)
- **实际动作与证据** 温尼伯 11:31:12.584 开始，固定截止 11:36:12.584。一次读取固定 Source ARN 派生的本机登录缓存，11:31:12.589 停在 `FIXED_SOURCE_CACHE_DOES_NOT_COVER_WINDOW`。此结果仅证明读取到的缓存有效期未覆盖截止点。记录刷新确认至实际开窗相隔约 9 分 8 秒，缓存刷新时刻和未覆盖原因仍未核实。STS 0、CloudFormation 0，原栈 Original、物理归属和变更集状态尚无观测。本轮结果 SHA-256 `fabf634bbfca3866c463ada337c3e2a210559a811e877e482b604e0bb42a45a6`，两轮独立回执均保留。[本轮窗口](../outputs/t42-original-stacks-read-b/read-attempt.intent.json) · [本轮停止回执](../outputs/t42-original-stacks-read-b/read-result.json)
- **范围对照、剩余项与唯一下一步** T4.2 保持**进行中**。网络登录刷新、重试、翻页、AWS 写入、数据库连接及读写、启停、建库、IAM、发布、恢复、安装和真实领取均为 0。唯一下一步是用户刷新同一固定 Source `techlong-sandbox-user` 并另行批准新的一次同范围只读。新一轮先用同一份固定缓存做一次本地覆盖检查，能覆盖紧接的 5 分钟窗口才开窗并执行原范围。刷新后可同时确认刷新并批准，以缩短间隔。保留本轮窗口和两份停止回执，原栈及其后 I2–I5 的现场事实待核。

<a id="t42-original-stacks-read-c"></a>

#### T4.2 原栈只读开窗前校验与执行（2026-11-25，温尼伯）

- **检查点与批准范围** 用户在同一条消息确认刷新 `techlong-sandbox-user` 并批准一次同范围核对。清单仍为 SHA-256 `a4d984758532edbfe87e1477efdff33877692ddfd63faca86d753553ec6c04fc`，区域 STS 一次、两座准确原栈各四项 CloudFormation 读取。六项请求序列与拒绝路径、四项窗口边界均经离线验证。固定缓存只在本机读一次，确认覆盖完整窗口后，以同一内存快照执行。[准确清单](../outputs/t42-original-stacks-read-c/read-scope.review.json) · [离线回执](../outputs/t42-original-stacks-read-c/reader-offline.verified.json)
- **实际动作与证据** 温尼伯 11:40:31.525 开窗、11:40:33.215 完成。区域 STS 核实固定账号、用户 ARN 和 UserId。两个准确栈均为 `UPDATE_COMPLETE`，各自完整的变更集列表为空。平台 Original 共 7,876 字节，SHA-256 `c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27`，与 7 项活跃资源的逻辑 ID、类型和物理归属核对通过。Cell Original 共 6,835 字节，SHA-256 `42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355`，与 12 项活跃资源核对通过。只留去敏归属、状态、时间和模板摘要。结果 SHA-256 `9e23004dd72c8dd9ecc975d26a0d005dfff9c784146adcd4892845f2bcc9981d`，两份早期停止回执保留。[去敏结果](../outputs/t42-original-stacks-read-c/read-result.json) · [逐次回执](../outputs/t42-original-stacks-read-c/read-events.ndjson)
- **范围与时效** STS 1 次、CloudFormation 8 次，9 条响应均验证。重试、翻页、登录网络刷新、AWS 写入、数据库连接及读写、启停、建库、IAM 变更、发布、恢复、安装和真实领取均为 0。按首次成功响应温尼伯 11:40:32.199 起算，事实须在同日 16:40:32.199 前使用。此期限只适用于本轮采样事实。[窗口回执](../outputs/t42-original-stacks-read-c/read-attempt.intent.json)
- **剩余项与唯一下一步** 原栈首次定向只读检查点通过，T4.2 保持**进行中**。下一步只在本地对照两栈去敏回执与 I1–I5 候选差异，核定并列出下一段需要另批的准确只读缺项。仍缺准确别名数字版本、任务定义、应用侧 RDS／私网证据及其它安装输入。需完整 Original 的差异以其缺件登记，并按受审范围补齐。发布、云端恢复、安装和实际验证分别审批。[待审输入](#t42-install-material-audit)

<a id="t42-originals-i1-i5-next-read"></a>

#### T4.2 两座原栈与 I1–I5 对照及下一段只读（2026-11-25，温尼伯）

本轮按用户要求仅使用两栈去敏回执、仓库原件和既有本地候选回执。仓库 Cell 模板按原工具格式序列化后为 6,835 字节，与现场 Original SHA-256 `42fc857c…` 完全一致，12 项逻辑 ID、类型与物理 ID 或其摘要逐项吻合。平台历史模板的停费变体与现场 `c57316d6…` 不同，完整原文及其参数／输出差异保留为缺件。本轮不重读两栈。[Cell 仓库原件](../ops/deployment-baseline/cell-detach-draft.template.json) · [两栈去敏回执](#t42-original-stacks-read-c)

| 检查点 | 本轮对照结果 | 待补的准确事实 |
|---|---|---|
| I1 承载 | 平台归属回执确认原 Web 定义 `techlong-sandbox-platform-web-v1:18`。候选本地配置摘要及同摘要双入口已验收。 | 对现有 Web 定义完整 ARN 和 `techlong-sandbox-platform-web` 仓库各取一份去敏元数据。平台完整 Original 通过准确摘要匹配的原件单独补齐。候选 ECR 清单摘要待获批发布及固定摘要回读。 |
| I2 启动 | Lambda `CodeSha256` 已核对，`:first-open` 为候选绑定。当前原 Web 的 `:18` 不可作为开通任务版本。 | 数字别名版本、准确开通任务 ARN/revision 及函数配置，待各自获批发布或登记回执后定向核对。此次清单只读原 Web。 |
| I3 双库 | 两库候选片段分别新增 7／6 个逻辑 ID，未与原栈活跃逻辑 ID 相撞；Cell 两个输出键也无冲突。平台输出键仍待完整 Original。 | 先定向核对 `ca-central-1` 标准 PostgreSQL `16.14` 可用性。实例规格、可用区、KMS、确切库和登录、固定 Secret 版本、迁移 `0013` 和授权回执待核。 |
| I4 私网 | Cell VPC `vpc-0136b6ba92a72cbf9` 及既有两条公有子网由现场摘要复算确认。平台 `vpc-011dab69fff93972b` 来自既有资料及渲染器，当前关联待精确核对。四个既有 SG 有原栈回执。 | 只按该两 VPC 及四 SG 核对归属、子网、路由和计划所需的服务端点。互通资源、DNS 属性、策略判定、内部 ALB 和应用实际路径按后续准确目标另核。 |
| I5 费用与回退 | 原栈停费形态可追溯。区域、已有端点复用数、RDS 规格和启用时长未闭合。 | I3／I4 数据回读后才可计算定向费用，并核定预算和窗口。恢复对象、回退点和实际云变更分别审批。 |

- **下一段准确范围** 拟以同一固定 Source 核对区域 STS 1 次，再读 EC2 5 次、RDS 1 次、ECS 1 次、ECR 1 次。EC2 请求固定上述两 VPC、四个现有 SG 及 13 个计划服务名称，读实际子网、主表／关联／默认路由和端点归属。RDS 固定 `postgres/16.14`，ECS 固定 Web `:18` 的全文 ARN，ECR 固定准确 registry 和仓库名。一次窗口最多 5 分钟，每请求一次、每列表一页。目标、归属或返回范围不符、要求翻页或请求失败即停止。[准确清单](../outputs/t42-originals-i1-i5-read-scope/next-read.review.json)
- **证据、范围与唯一下一步** 核对 10 项本地依据摘要、9 个准确请求，并离线拒绝扩大 VPC、翻页、替换版本、扩大仓库等 10 类变更。AWS／GitHub 调用、凭据及私密配置读取、现有数据库连接及读写、建库启停、AWS 写入、发布和开通均为 0。前次现场观测有效截止仍为同日温尼伯 16:40:32.199。T4.2 保持**进行中**，唯一下一步是取得对准确清单 SHA-256 `b2a6e68d0f238fda35deb9c365f46f19290c6492a4f2da5993eb9c064146f513` 的新一次明确只读批准。[离线核验](../outputs/t42-originals-i1-i5-read-scope/next-read.verified.json)

<a id="t42-second-metadata-read-execution"></a>

#### T4.2 第二段定向只读执行（2026-11-25，温尼伯）

- **检查点与批准范围** 用户批准清单 SHA-256 `b2a6e68d0f238fda35deb9c365f46f19290c6492a4f2da5993eb9c064146f513` 的一次定向只读，区域 STS 1 次、EC2 5 次、RDS、ECS 和 ECR 各 1 次。固定 Source 缓存覆盖完整五分钟后才开窗，最多 9 次 AWS API。先在断网夹具核对 9 项请求、5 条拒绝路径及 3 项窗口边界。[准确清单](../outputs/t42-originals-i1-i5-read-scope/next-read.review.json) · [离线验证](../outputs/t42-originals-i1-i5-read-scope/reader-offline.verified.json)
- **实际动作与证据** 温尼伯 11:55:28.703 进入本机预检。只读取一次固定 Source 缓存，11:55:28.707 确认已过期，结果为 `EXPIRED_AT_PRECHECK`。AWS 窗口起止与新观测时间均为空。STS、EC2、RDS、ECS 和 ECR 尝试各 0。结果 SHA-256 `ee11542e38773db2bb113beacf32afdfe925fcc4c94f9d1f337702074191597e`。上一段两座 Original 去敏回执及原有效截止保留。[本机预检意图](../outputs/t42-originals-i1-i5-read-scope/read-precheck.intent.json) · [停止回执](../outputs/t42-originals-i1-i5-read-scope/read-result.json)
- **接续离线核验** 固定 AWS CLI 本机生成的 STS 空入参模板与另外八项请求模板均通过。STS 返回夹具的身份错误另有断网回归。新回执目录保留可直接接续的范围与读取器，未读登录缓存也未调用 AWS。[本机 CLI 验证](../outputs/t42-originals-i1-i5-read-scope-b/native-cli-offline.verified.json)
- **范围对照、剩余项与唯一下一步** T4.2 保持**进行中**。网络登录刷新、重试、翻页、数据库连接／读写、建库启停、AWS 写入、安装、发布和领取均为 0。已在独立目录复验同一清单和九项请求，保留首次停止及对应读取器摘要。等待用户刷新 `techlong-sandbox-user` 并明确批准新一次同范围核对，仍先检查缓存能否覆盖完整窗口。两 VPC、区域 PostgreSQL 16.14、原 Web `:18` 和指定 ECR 仓库的现场事实均待核。[新一轮准备回执](../outputs/t42-originals-i1-i5-read-scope-b/ready.json) · [新一轮离线验证](../outputs/t42-originals-i1-i5-read-scope-b/reader-offline.verified.json)

<a id="t42-second-metadata-read-b"></a>

#### T4.2 第二段原清单只读接续（2026-11-25，温尼伯）

- **检查点与批准范围** 用户在同一条消息确认刷新固定 Source 并明确批准原清单 `b2a6e68d0f238fda35deb9c365f46f19290c6492a4f2da5993eb9c064146f513` 的新一次第二段定向只读。在独立目录复核停止回执、10 项本地依据与已验证读取器摘要后执行。一次本机缓存检查确认覆盖完整 5 分钟。范围为 STS 1 次、EC2 5 次与 RDS、ECS、ECR 各 1 次。[准确清单](../outputs/t42-originals-i1-i5-read-scope-b/next-read.review.json) · [准备回执](../outputs/t42-originals-i1-i5-read-scope-b/ready.json)
- **实际动作与网络证据** 温尼伯 12:02:18.003 开窗、12:02:30.378 完成。固定账号、用户 ARN、UserId 以及四个 SG 的归属通过。平台 `vpc-011dab69fff93972b` 为 `172.31.0.0/16`，Cell `vpc-0136b6ba92a72cbf9` 为 `10.88.0.0/16`。读到平台 3 个、Cell 2 个子网，都启用公网 IP 自动分配且有效路由有 IPv4 公网默认路由，合格私网子网数为 0。Cell 的无公网默认路由主表未服务这两个现有子网。两 VPC 的 13 个指定服务名端点筛选结果为空。应用侧连通性仍待验收。[去敏结果](../outputs/t42-originals-i1-i5-read-scope-b/read-result.json)
- **版本与承载证据** `ca-central-1` 返回标准 `postgres/16.14` 状态 `available`，参数组族 `postgres16`。实例规格、可用区可订购性和两座目标库的实际状态尚待核实。现有 Web 定义 `:18` 为 `ACTIVE`，使用 Fargate Linux/x86-64、512 CPU、1024 MiB，保留镜像摘要 `sha256:132ea36d7ad270eb5a20e33bf5f2c0e212fc0c4f53750b304dfd97657935b63d` 和覆盖 `command` 的标记。指定 ECR 仓库 `techlong-sandbox-platform-web` 存在，标签不可变、AES256、启用推送扫描。候选的真实 ECR 清单、Launcher 数字别名、开通任务准确版本和平台完整 Original 仍待证据。[去敏结果](../outputs/t42-originals-i1-i5-read-scope-b/read-result.json)
- **范围与时效** 按顺序核对 27 条事件，验证 STS 1、EC2 5、RDS 1、ECS 1、ECR 1 共 9 条响应，结果 SHA-256 `432f27eafc5d7640cfdb13617d67f750b94f9988609ed10387b5f53513e50b82`。登录网络刷新、重试、翻页、AWS 写入、数据库连接或读写、IAM、发布、恢复、安装和真实领取均为 0。两段合用事实仍按较早固定截止，同日温尼伯 16:40:32.199 前使用。早先开窗前停止回执保留。[逐次回执](../outputs/t42-originals-i1-i5-read-scope-b/read-events.ndjson) · [早先停止回执](#t42-second-metadata-read-execution)
- **状态、剩余项与唯一下一步** 第二段定向只读检查点通过，T4.2 保持**进行中**。唯一下一步是在本地按两 VPC 当前 CIDR 和可用区证据推导最小私网增量，核对每 VPC 至少两个不同区域可用区的私有子网、显式路由关联、无公网默认路由，以及按运行调用方所需的端点。费用、两 VPC 互通、真实 DNS、权限和实际连通仍待核。云端变更与验证分别审批。

<a id="t42-minimal-private-network"></a>

#### T4.2 两座 VPC 最小私网增量（2026-11-25，温尼伯）

本轮只依据两段去敏回执、Cell 现场摘要匹配的仓库原件和当前运行代码推导本地候选。两边均采用已观测的 `ca-central-1a`（`cac1-az1`）和 `ca-central-1b`（`cac1-az2`），在现有精确归属栈下各增加两个私有子网、一张专用路由表和两项显式关联。新子网关闭自动公网 IPv4 和 IPv6 分配。两张新表均无公网默认路由。旧子网、路由和 Cell 的 `SubnetIds` 输出按现有归属保留。[现场基础](#t42-second-metadata-read-b) · [增量候选](../outputs/t42-minimal-private-network/private-network.candidate.json)

| VPC | `ca-central-1a` 候选 | `ca-central-1b` 候选 | 两地互通获批时的精确对端私网段 |
|---|---|---|---|
| 平台 `vpc-011dab69fff93972b` | `172.31.48.0/27` | `172.31.48.32/27` | `10.88.2.0/26` |
| Cell `vpc-0136b6ba92a72cbf9` | `10.88.2.0/27` | `10.88.2.32/27` | `172.31.48.0/26` |

- **子网与路由证据** 四个 `/27` 均位于各自 VPC 内且与快照中五个子网无重叠。两个 `/26` 各自仅覆盖对端的两个新 `/27`。两条互通路由在准确互通 ID、状态、路由、DNS 和 SG 核准后再渲染，用于平台开通任务访问 Cell RDS `5432`、内部入口 HTTPS `443` 和 mTLS `8443` 及返回流量。目前未核准对等连接，现有公有子网和主表未纳入改动。按每子网预留 5 个地址的候选核算为 27 个可用地址。平台若有 11 个接口端点，每子网余 16 个，Cell 若有 4 个则余 23 个，均尚需按实际 ALB、RDS、Lambda、任务及增长核对余量。[核验](../outputs/t42-minimal-private-network/private-network.verified.json)
- **调用方与端点** 平台共 10 个区域接口端点，即 ECR API、ECR DKR、Logs、Secrets Manager、Lambda、ECS、STS、CloudFormation、ELBv2、RDS，另有 S3、DynamoDB 两个网关端点。平台 Web 调 Lambda，Launcher 调 ECS 与 Secrets Manager，临时 Fargate 启动和同进程 Management／Inspector 使用其余实际路径。Cell 私有租户 Fargate 启动核定 ECR API、ECR DKR、Logs、Secrets Manager 四个区域接口端点及本 VPC 的 S3 网关端点。两边共 14 个区域接口、双可用区放置共 28 项，另有 3 个网关。Inspector 的 `com.amazonaws.route53` 跨区域接口单列为待证，确认 `us-east-1` 的准确端点形式、私有 IPv4 解析和 TLS 后才计入，双可用区再增加 2 项。区域服务支持、策略粒度、端点 SG、网关表关联及实际连通均待核。[运行调用清单](../outputs/t42-minimal-private-network/private-network.candidate.json) · [Inspector 端点约束](../ops/platform-hosting-v1/first-open-inspector-sdk.ts#L45)
- **装配缺口与唯一下一步** 当前租户服务从基础模板继承 `SubnetIds` 和 `AssignPublicIp: ENABLED`，RDS 专用转换只固定容器 Secret 版本及环境，没有改动服务的网络。Cell 安全回读当前把同名输出与绑定比较。T4.2 保持**进行中**。下一步仅在本地为 T4.2 RDS 租户分支绑定本单批准的独立私有子网，关闭公网 IP，并增加 Inspector 对精确绑定和公网 IP 禁用的独立拒绝／通过验证。平台完整 Original、私网互通、实际端点、两库、费用和安装所需证据仍待后续范围。[基础模板](../lib/deployments/cloudformation/tenant-stack.ts#L612) · [RDS 转换](../lib/deployments/execution/single-tenant-workload-strategy.ts#L153) · [Cell 回读](../ops/platform-hosting-v1/first-open-rds-cell.ts#L75)
- **证据与范围** 候选 SHA-256 `89e578f8dac07e998a03bd89a79fe05bc033e286e65050816a6ff72d9bbe743c`。13 项依据摘要匹配，两份增量片段的 10 个资源逻辑 ID 无冲突，9 个差异越界夹具拒绝。启动器、RDS 候选与 Inspector 定向回归 13 项通过，未运行创建或启停数据库的旧测试。AWS、网络、凭据、数据库连接、写入、启停、IAM、发布、安装和实际领取均为 0。只读事实有效截止保留同日温尼伯 16:40:32.199。[离线回归](../outputs/t42-minimal-private-network/offline-regression.tap)

<a id="t42-tenant-ecs-private-subnets"></a>

#### T4.2 I4 租户 ECS 私网绑定与独立回读（2026-11-25，温尼伯）

- **预期与实际范围** 在本地修正 RDS 租户应用服务，目标为上一轮 Cell 两个已核对的 `/27` 子网。代码及离线回归使用合成物理 ID 和内存 provider 响应。Cell 独立输出候选 `FirstOpenTenantPrivateSubnetIds` 按 `ca-central-1a`、`ca-central-1b` 顺序引用上轮的两个资源逻辑 ID。与已复原的 Cell Original 合并核对，只新增一项输出，旧 `SubnetIds` 和其它输出相同。候选 SHA-256 `455ae397853fc56d89420c074462a297abf79bd643eeb2f4f3813fa4a012ea93`。[输出候选](../outputs/t42-tenant-ecs-private-subnets/cell-private-subnet-output.candidate.json) · [本地核验](../outputs/t42-tenant-ecs-private-subnets/cell-output.verified.json)
- **完成项** 本单资源绑定的摘要覆盖 `cell.privateSubnetIds`。入口与 Launcher 拒绝缺失、无效或重复的两个 ID。Cell 预检拒绝与旧绑定重叠的私有 ID，并核对新旧两个栈输出。仅 RDS 租户服务将固定 `SubnetIds` 参数改为该私有清单，明确渲染 `AssignPublicIp: DISABLED`，沿用租户应用任务安全组。固定版本 `DATABASE_URL`、旧租户渲染及同进程 Worker → Management → Inspector 顺序经回归复验。[RDS 渲染](../lib/deployments/execution/single-tenant-workload-strategy.ts) · [Cell 预检](../ops/platform-hosting-v1/first-open-rds-cell.ts)
- **独立回读** Inspector 用既有 CloudFormation 和 ECS 读取核对准确 Cell 输出、租户栈参数、服务／集群／任务定义版本和实际 `AssignPublicIp: DISABLED`。逐个确认正在运行的任务有一个 `ATTACHED` ENI，且其 `subnetId` 属于本单清单。回读漂移在 SQL 和健康探测前拒绝。在本地证据范围内，公网 IP 证明来自 ECS 服务配置，真实 ENI 的公网地址关联、可达性和路由仍待现场验证。[Inspector](../ops/platform-hosting-v1/first-open-rds-inspector.ts) · [离线夹具](../tests/t42-first-open-rds-inspector.test.mjs)
- **验证与范围核对** 加载网络阻断器后 105 项定向回归通过，失败 0。显式排除会启用本地 PostgreSQL 的旧 T3 用例。开通入口用既有构建器离线编译成功，bundle SHA-256 `bb03387853a5d82181dff6c6cd80f2a15d6587372a873432a8ffc5863707cf3d`。沿用项目 TypeScript 配置，排除 `outputs/` 的历史源码副本后类型检查通过，定向 ESLint 和差异检查通过。AWS、外部网络、真实数据库连接尝试／成功、启停／建库、IAM、发布、安装和客户任务领取均为 0。[测试回执](../outputs/t42-tenant-ecs-private-subnets/offline-regression.tap) · [开通 bundle 构建](../outputs/t42-tenant-ecs-private-subnets/opening-bundle.log) · [本轮类型检查范围](../outputs/t42-tenant-ecs-private-subnets/typecheck.json)
- **剩余项与唯一下一步** 本地私网绑定检查点通过，T4.2 保持**进行中**。唯一下一步是以更新后的源码和现有固定离线输入重建 I1 平台候选镜像，用同一摘要断网复验 Web 默认入口与开通入口。I2 Launcher ZIP 的现行源码锁定重新封装、更新镜像对应的 OS 扫描、平台完整 Original、实际子网 ID、私网互通、端点、两库、费用及安装审查仍待各自范围。本轮停在发布与云端安装前。

<a id="t42-i1-private-subnet-refresh"></a>

#### T4.2 I1 私网绑定后的同摘要双入口复验（2026-11-25，温尼伯）

- **预期与实际目标** 本轮只在原 CentOS Master 来宾断网重建并验证当前工作区镜像。关机状态下按 VMware 网卡、历史 DHCP 和既有 SSH ED25519 主机密钥核对后仅启动该来宾。当前源码封存与逐文件复核 2,210 项通过，包含新增的私网绑定模块与 Cell 回归。归档 SHA-256 `e91795d7ef6b5b82ae5bb8216408a018e08c7ab13da1cfe7977e17fd5daf3357`。两份 npm 锁、固定基础镜像、npm 缓存、22 项签名 Alpine 输入与前次已核准的范围相同。[源码回执](../outputs/t42-i1-private-subnet-refresh/source-receipt.json)
- **首次构建停止与恢复** 第一次标准 Dockerfile 构建已完成 Web 与开通入口编译，在切换到 `node` 用户后的镜像依赖自检以 `ECS_FIRST_OPEN_IMAGE_DEPENDENCIES` 停止。固定后端完整性检查通过。来宾实测解包后的后端根目录、`db` 和 `services/saas` 为 `0700`。保留首次失败归档，在新的隔离目录以 `umask 022` 重新解包同一份源码和固定输入，并重跑原 Dockerfile。[首次失败归档](../outputs/t42-i1-private-subnet-refresh/guest-evidence.initial-build.tar.gz) · [权限核对](../outputs/t42-i1-private-subnet-refresh/initial-build-diagnosis.json)
- **构建完成** Buildah 1.40.1 使用标准 Dockerfile，禁用缓存和镜像拉取，构建网络为 `none`，外层命名空间仅有回环接口。温尼伯 12:53:18 至 12:55:54 的重建退出码为 0，非 root 的镜像依赖自检通过，源码全量摘要再次匹配。配置摘要为 `sha256:9c42519222858465ddf0d63140305d0eb51c2d36ba48c6a408cdac4ad515bb76`，本地镜像清单摘要为 `sha256:6869cf9bbdaba05756655f5dd96a2b9f46c1c0ae88c46f85e0848f971dadbf80`。首次验收工具选择因锁文件不匹配停止。保留回执，改用锁摘要相符的现有 Vite 8.0.13 缓存后，仅续跑同一镜像的验收。来宾复查三个后端目录均为 `0755`。[构建命令](../outputs/t42-i1-private-subnet-refresh/proof/build.request.json) · [镜像身份](../outputs/t42-i1-private-subnet-refresh/proof/image.identity.json) · [验收接续](../outputs/t42-i1-private-subnet-refresh/proof/verification-setup.json)
- **同摘要验收通过** 所有验收容器固定同一配置摘要，禁止拉取和联网，根文件系统只读。Web 默认命令通过健康、登录、管理与 API 防护和 7 项浏览器资源检查，容器内无 Python。开通入口缺运行绑定时按预期退出。3 项合成开通测试通过，覆盖单次领取及同进程 Worker → Management → Inspector 顺序，固定后端、两份 SQL、5 个 ATS 根、3 个区域 RDS 根和 `pg_restore` 16.14 均通过镜像内检查。更新后的 3 项按单装配测试也在同摘要通过，覆盖 RDS 私网资源绑定、漂移和公钥版本拒绝以及模拟领取边界。[双入口回执](../outputs/t42-i1-private-subnet-refresh/proof/same-image.verified.json) · [按单装配回执](../outputs/t42-i1-private-subnet-refresh/proof/configured-entry.verified.json)
- **证据与范围核对** 镜像仍保存在原来宾 `localhost/techlong-platform-t42-i1:private-e91795d7ef6b5b82`。宿主机复算取回归档 SHA-256 `62baa640cfa0118d2ff222b3814d1f53ccfc9d8b526ce8874ca8e978853dbe16`，包内 14 项摘要均通过。原来宾启动 1 次，关闭 0 次，保留运行供续验。仅对该来宾的 SSH／SCP 连接尝试 11 次，认证成功 10 次，首次无可用公钥。外部网络、AWS／GitHub API、镜像发布、安装、IAM 和真实领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0，启停和建库为 0。[宿主机复核](../outputs/t42-i1-private-subnet-refresh/host-evidence.verified.json) · [来宾证据归档](../outputs/t42-i1-private-subnet-refresh/guest-evidence.tar.gz)
- **剩余项与唯一下一步** I1 的本地重建与双入口检查点完成，T4.2 保持**进行中**。唯一下一步是核对固定扫描器及本地漏洞库新鲜度，对新镜像同一配置摘要执行 HIGH／CRITICAL OS 扫描。外部取材另批，前版扫描回执仍归原摘要。I2 ZIP、完整平台 Original、真实私网及各项安装审查仍待续，本轮停在发布与云端安装之前。[现有 OS 门槛](../.github/workflows/platform-hosting-candidate.yml#L119)

<a id="t42-i1-os-scan-9c425192"></a>

#### T4.2 I1 私网候选同摘要 OS 扫描（2026-11-25，温尼伯）

- **预期与实际目标** 只使用原 CentOS Master 和本机已有材料，检查已通过双入口的本地镜像配置摘要 `sha256:9c42519222858465ddf0d63140305d0eb51c2d36ba48c6a408cdac4ad515bb76`。来宾读回本地清单摘要 `sha256:6869cf9bbdaba05756655f5dd96a2b9f46c1c0ae88c46f85e0848f971dadbf80`，两项均与宿主机此前的镜像回执一致。[双入口回执](#t42-i1-private-subnet-refresh) · [本轮独立回执](../outputs/t42-i1-os-scan-9c425192/host-evidence.verified.json)
- **固定输入与断网执行** 来宾和宿主机复算 Trivy 0.75.0 发行包、官方 OCI 清单和漏洞库层，均与封存摘要匹配。来宾的隔离缓存使用写时复制，并复算扫描器二进制和两项数据库成员。漏洞库 v2 更新时间 `2026-11-25T13:07:24.554567818Z`，距扫描结束 6 小时 31 分，符合现有 48 小时限额。温尼伯 13:37:30 至 13:38:39 仅经本地 Podman Unix socket 读取固定镜像。扫描命名空间仅有禁用的回环接口且无路由，禁用更新、遥测和版本查询，以空忽略文件扫描并纳入无修复版本的发现。Trivy 和临时 Podman 服务均退出 0，socket 已清理。[原 OCI 清单](../outputs/t42-i1-os-scan-8642d408/db-oci-manifest.json) · [扫描原件](../outputs/t42-i1-os-scan-9c425192/scan-evidence.tar.gz)
- **结果与覆盖** 原报告的 `ArtifactName`、`Metadata.ImageID` 均为本轮配置摘要。宿主机按实际结束时刻运行现有门槛得到 `OS_HIGH_CRITICAL_ZERO`，HIGH 0、CRITICAL 0。报告和同摘要原生 APK 清单的 29 项包名与版本逐项一致。Trivy 记录 Alpine 3.24.1，运行镜像内三个版本位置均为 3.24.4，原值保留。同一门槛的 3 项断网回归通过。[宿主机判定](../outputs/t42-i1-os-scan-9c425192/host-evidence.verified.json) · [门槛回归](../outputs/t42-i1-os-scan-9c425192/gate-tests.tap)
- **范围核对与下一步** 原来宾回执路径为 `/var/tmp/t42-i1-scan-9c.XEdFtAjw`。宿主机复算归档 SHA-256 `1fd4b1f3d8e4cba68af01813d7597d2f87e1c906d161f643943a588c895a0d23` 及其 13 项文件摘要，均匹配。原来宾 SSH／SCP 连接尝试 3 次、成功 3 次，来宾启停 0。外部网络、AWS／GitHub API、镜像重建、远程镜像拉取、发布、安装、IAM 和真实客户任务领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0，数据库启停及建库 0。T4.2 保持**进行中**。唯一下一步是按原锁定流程，用现行源码和固定离线依赖重新封装并复验 I2 Launcher Node 22 Lambda ZIP。现行正式源码／CI 回执、完整平台 Original、真实私网及安装审查仍待相应范围。[原 I2 封装回执](#t42-i2-launcher-zip)

<a id="t42-i2-launcher-private-subnets"></a>

#### T4.2 I2 私网绑定后的 Launcher ZIP 复验（2026-11-25，温尼伯）

- **预期与实际范围** 只在本机用当前 I1 已封存的工作区原字节及固定离线依赖重封装 I2。2,210 个工作区、归档和隔离目录文件逐项匹配，归档 SHA-256 `e91795d7ef6b5b82ae5bb8216408a018e08c7ab13da1cfe7977e17fd5daf3357`。复用原离线缓存，在新隔离目录以 Node 22.19.0 运行 `npm ci --offline --ignore-scripts`，561 个包安装通过，`@aws-sdk/core` 为锁定的 3.977.8。实际打包的 60 份源码输入及 40 项依赖／工具均逐项核对，包含新增私有子网校验模块。主线、暂存区和运行源码保留。[隔离输入回执](../outputs/t42-i2-launcher-private-subnets/locked-inputs.json) · [离线安装日志](../outputs/t42-i2-launcher-private-subnets/offline-npm-ci.log)
- **产物与独立回读** Vite／Rolldown 两次构建的 ZIP 与最终文件逐字节一致。产物为 202,236 字节、19 个成员，SHA-256 `f44532a57587d31b36f30dcf88369333ed76ff70004750fe8666427145ffc7aa`，Lambda `CodeSha256` 为 `9EUypXWH0xs28w3PiDaTM+12/3AAR1D+hmZCcUX/x6o=`。逐成员校验后，从隔离解包目录验证 `index.handler`、非法输入和未认证调用拒绝、三个 `ca-central-1` CA 根。[Launcher ZIP](../outputs/t42-i2-launcher-private-subnets/launcher.zip) · [成员与摘要回执](../outputs/t42-i2-launcher-private-subnets/launcher.verified.json)
- **解包行为及测试** 五组断网合成用例 19 项通过，失败及跳过均为 0。另直接运行解包入口的四项子网用例，有效绑定恰好产生一次模拟 `RunTask`，缺失、重复或格式错误均在 `RunTask` 前返回失败并记录终态，三项启动调用均为 0。每项都重算并同步资源绑定摘要。旧包负对照在三个错误用例中各发出一次模拟启动，证明测试能检出缺少新校验的包。[合成回归](../outputs/t42-i2-launcher-private-subnets/synthetic-tests.tap) · [新包解包测试](../outputs/t42-i2-launcher-private-subnets/extracted-subnet-smoke.json) · [旧包负对照](../outputs/t42-i2-launcher-private-subnets/legacy-negative-control.json)
- **范围核对与唯一下步** 本地重封装检查点通过，T4.2 保持**进行中**。外部网络尝试、AWS／GitHub 调用、推送、CI 派发、IAM、发布、安装、真实调度和领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0，启停和建库 0。唯一下一步是在本地锁定现行 I1／I2 正式候选的准确源码及可复算归档，逐项对照已验证的镜像源码和 ZIP 模块清单。现行正式 CI、平台完整 Original、数字别名版本、实际任务定义和私网验收仍待各自范围。本轮停在推送、发布和云端安装之前。[原源码锁定做法](#t42-i1-source-lock)

<a id="t42-i1-i2-current-source-lock"></a>

#### T4.2 I1／I2 现行正式候选源码锁定（2026-11-25，温尼伯）

- **预期与实际目标** 本轮只在本机从缓存的 `github/main=cae78690220db760e2d9f3eb42d4b082a04b829c` 构造直接子候选。隔离索引纳入 12 项修改、2 项新增、无删除。PG16 夹具与父提交的 blob 一致。当前本地 `main=696d1758d790237c0c40974dde990499824691b9` 的用户文档提交、工作区文档和实际暂存区保留。候选提交 `63f3a459d6ddd3f7a0d3e059af603740839389d8` 仅存于隔离对象库，树为 `5a99e776a3a302143e35db6267383fd327ccd8bd`，无新增 Git 引用。[14 项路径](../outputs/t42-i1-i2-current-source-lock/candidate.paths.txt) · [对象与出处回执](../outputs/t42-i1-i2-current-source-lock/source-lock.verified.json)
- **可复算归档** 用隔离对象库生成 TAR，再将候选对象包导入第二个隔离库重建，两份归档逐字节一致。TAR SHA-256 `5fc13cd06839b106b754e060286da62545165bc751d4973e7b7463cab51a686f`，34,201,600 字节。归档内提交 ID 和 2,912 个文件的 Git blob 均经独立回读匹配。固定后端完整性和三个区域 RDS CA 根重新验证通过。TAR 保留了历史已跟踪的公开 `.env.example`，本地配置、凭据和业务快照没有纳入。[候选归档](../outputs/t42-i1-i2-current-source-lock/candidate-source.tar) · [归档文件摘要](../outputs/t42-i1-i2-current-source-lock/candidate-source.sha256) · [候选对象包](../outputs/t42-i1-i2-current-source-lock/candidate-objects.pack)
- **产物输入对照及离线回归** I1 已验收的 2,210 项输入中 1,917 项原字节一致，293 项仅 CRLF 转 LF。I2 ZIP 的 60 项源码中 35 项原字节一致，25 项仅 CRLF 转 LF。两组均无其他差异，固定依赖锁、后端清单、CA 和历史对照文件原字节一致。从正式归档解包后进行 117 项断网回归，失败 0、跳过 0，类型检查和定向 ESLint 通过。显式排除会自行启用 PostgreSQL 的旧 T3 用例。首次创建测试依赖联接被沙箱拒绝，获准在本地创建只指向已验证依赖的临时联接，检查后已移除。[换行清单](../outputs/t42-i1-i2-current-source-lock/source-eol-only.json) · [I2 逐项回读](../outputs/t42-i1-i2-current-source-lock/i2-closure-comparison.json) · [归档验收](../outputs/t42-i1-i2-current-source-lock/archive-offline.verified.json)
- **范围核对与唯一下一步** 本轮外部网络、GitHub／AWS 调用、推送、正式 CI、发布、真实库连接、读写、启停、建库、IAM、云端安装和真实领取均为 0。T4.2 保持**进行中**。唯一下一步是只读核定该准确候选一次 `main` 普通快进和正式 CI 的触发范围，复核远端基线、工作流状态和副作用后另审实际推送。现行正式 CI 构建与扫描、平台完整 Original、实际私网和安装回执仍待后续范围。

<a id="t42-i1-i2-current-ci-scope"></a>

#### T4.2 I1／I2 现行候选正式 CI 范围核定（2026-11-25，温尼伯）

- **实际只读核对** 公开仓库为 `veinyyxy/TechlongSoftware`，ID `1323312747`，默认分支 `main`。远端现为 `cae78690220db760e2d9f3eb42d4b082a04b829c`，分支保护标志为 false，有效分支规则列表为空。工作流清单完整返回 50 项，预期匹配的三项均启用。仓库和分支经连接器读取；连接器未提供另外两个接口，改用匿名只读 REST 核对工作流清单与分支规则。成功 GitHub GET 4 次，清单与规则的服务端时间为 `2026-11-25T19:59:40Z`。[仓库及分支](../outputs/t42-i1-i2-current-ci-scope/github-connector.read.json) · [正式范围回执](../outputs/t42-i1-i2-current-ci-scope/push-scope.verified.json)
- **拟推送对象** 唯一允许申请的是一次普通快进，只将 `refs/heads/main` 从上述远端基线更新到其直接子提交 `63f3a459d6ddd3f7a0d3e059af603740839389d8`。复算锁定 TAR 和隔离对象包通过。新增公开可达历史为一个提交及其 14 个代码／测试文件的变更，含 12 项修改和 2 项新增。本地用户文档提交 `696d1758…`、工作区文档及原暂存区保留。执行前服务端通告的旧 SHA 必须精确匹配，其他分支、标签和强制更新均为 0。[源码锁定](#t42-i1-i2-current-source-lock) · [准确审批摘要](../outputs/t42-i1-i2-current-ci-scope/push-scope.sha256)
- **工作流与副作用** 按冻结候选中全部 50 份工作流和 14 项双点差异核定。预计 5 个 GitHub 托管任务，配置时限合计 62 分钟，3 个 runner 临时 PostgreSQL，最多 3 份 Actions 产物。匹配工作流均仅声明 `contents: read`，使用公开依赖、镜像、扫描输入及 Actions 缓存。无仓库 Secret、OIDC、environment、可复用工作流或级联触发匹配。平台正式 CI 会构建并扫描 I1 镜像；I2 ZIP 沿用已通过的本地封装回执。正式镜像的完整同摘要双入口需在 CI 产物上独立验收。[I2 封装回执](#t42-i2-launcher-private-subnets)

| 工作流 | 托管任务与可见影响 |
|---|---|
| `cloud-worker-candidate` | 1 个 12 分钟任务，固定 PostgreSQL 18.6 服务和公开 npm 审计，至多 1 份保留 7 天的证明产物。 |
| `instance-release-checks` | 3 个各 10 分钟任务，离线回归和 runner 内 PostgreSQL 16／18 两套合成测试，产物 0。 |
| `platform-hosting-candidate` | 1 个 20 分钟任务，正式镜像构建、断网冒烟和 HIGH／CRITICAL OS 扫描。首次运行最多 2 份保留 3 天的产物，镜像归档须通过门槛。 |

- **状态与唯一下一步** 本轮 GitHub 写入、推送、CI 触发、AWS、真实数据库连接、发布、IAM、安装和真实领取均为 0。T4.2 仍为**进行中**。等待用户批准范围 SHA-256 `7243d1ee628fb833af18c4ea6f3b8c8f0a6c2116a1061dfd3315659aecdc08e5`。获批后先核对远端基线与触发范围，匹配才执行至多一次普通快进，并核对准确 SHA 的首次 CI。状态漂移即停止。云端发布、恢复、安装及其它真实验证另审。[批准用原件](../outputs/t42-i1-i2-current-ci-scope/push-scope.verified.json)

<a id="t42-i1-i2-current-ci-execution"></a>

#### T4.2 I1／I2 现行候选获批快进与首次 CI（2026-11-25，温尼伯）

- **批准范围** 用户回复“批准范围”，对应范围 SHA-256 `7243d1ee628fb833af18c4ea6f3b8c8f0a6c2116a1061dfd3315659aecdc08e5`。仅复核公开仓库和候选边界，执行至多一次获批普通快进，随后只读核对准确 SHA 的首次 CI。候选 `63f3a459d6ddd3f7a0d3e059af603740839389d8` 必须仍是已核对远端基线 `cae78690220db760e2d9f3eb42d4b082a04b829c` 的直接子提交。[批准用原件](../outputs/t42-i1-i2-current-ci-scope/push-scope.verified.json)

- **快进及独立回读** 推送前五项公开 GET 复核通过，候选此前的 `push/main` 运行数为 0。温尼伯 14:13:10 完成一次普通快进，防护钩子核对了服务器通告的准确旧 SHA 和唯一目标引用。14:13:23 的独立 Git 引用回读确认远端已为准确候选，本地 HEAD、分支引用、暂存区及工作区快照均匹配。首次观察发现三项运行，Cloud Worker `45692819401`、实例发布 `45692819410`、平台镜像 `45692819262`，均为同一候选、`push/main` 第 1 次尝试，正在只读跟进。[预检](../outputs/t42-i1-i2-current-ci-execution/preflight.json) · [推送回执](../outputs/t42-i1-i2-current-ci-execution/push.transport.json) · [远端引用回读](../outputs/t42-i1-i2-current-ci-execution/git-ref-readback.json)

- **首次 CI 终态** 精确 SHA 的三个 `push/main` 运行均为第 1 次尝试并成功，合计五个任务成功、三份产物。Cloud Worker `45692819401` 有 1 份证明产物 `15059386675`。实例发布 `45692819410` 的 `offline`、`postgres`、`first-purchase-pg18` 均成功且产物 0。平台运行 `45692819262` 的构建、Web 冒烟、HTTPS 模拟、控制器核验、镜像导出及新鲜 OS HIGH／CRITICAL 门槛全部通过。实际镜像产物 `15059327674` 为 313,928,499 字节，GitHub 摘要 `sha256:6b8dd7ba137589c96d5cee10242bf95f53bb1c82885296b435a8b8f4394ac0b3`；安全回执产物 `15059312693` 为 780 字节，摘要 `sha256:747fdee0ac2b2c13cfca9cd36f9a4e38aa743c711f9b24fea18eb35ed89125ad`。主机收到的正式镜像字节、配置摘要和独立双入口证据待下一检查点。[首次终态和产物元数据](../outputs/t42-i1-i2-current-ci-execution/first-ci-terminal.json) · [平台运行](https://github.com/veinyyxy/TechlongSoftware/actions/runs/45692819262)
- **范围核对与唯一下一步** 实际一次普通快进，触发范围与批准一致。公开 REST 预检 5 次，独立 Git 引用回读 1 次，Actions 状态、任务及产物元数据 GET 11 次。重复推送、强制更新、手动派发、重跑、日志及产物下载、AWS、真实数据库、发布、IAM、安装和客户任务领取均为 0。实际推送用准确 HTTPS 地址，本地用户 `main`、暂存区和已有跟踪引用保留。T4.2 继续**进行中**。唯一下一步是取回上述平台运行的准确镜像和安全回执，核对归档、正式源码和镜像摘要，在原 CentOS 来宾以同一摘要断网复验 Web 默认入口及开通入口。镜像产物到期为温尼伯 2026-11-28 14:15:45，安全回执于同日 14:15:52 到期。[只读观察记录](../outputs/t42-i1-i2-current-ci-execution/ci-snapshots.ndjson)

<a id="t42-i1-i2-current-formal-dual-entry"></a>

#### T4.2 I1 现行正式镜像断网双入口（2026-11-25，温尼伯）

- **检查点与范围** 唯一交付是对照首次平台运行 `45692819262`、尝试 1、作业 `139482439819` 和提交 `63f3a459d6ddd3f7a0d3e059af603740839389d8`，取回准确镜像 `15059327674` 及安全回执 `15059312693`，在既有 CentOS Master 来宾用同一配置摘要断网复验。仅使用冻结源码、既有 Podman／Node／Vite 及合成输入。Cloud Worker 产物和本地 I2 Launcher ZIP 均沿用原回执。

- **正式归档与安全门槛** 仅取回两份指定 ZIP，313,928,499 字节、780 字节，两份外层 SHA-256 均与首次 CI 元数据匹配。宿主机验证内层文件清单和 SHA-256，复算镜像归档 SHA-256 `0cba3acfd50332f5f316b527d818abe95b2f528cac8c04dd0fc1ff2f119150a1` 和 52 个 OCI 数据块，核对 25 个镜像层及正式配置摘要 `sha256:cbbbf7019fca75c0cd3ffbbb3dbe911dac0e2ec961c037e6f6802b0ac05e4bc7`。本地冻结 TAR 重新确认 SHA-256 `5fc13cd06839b106b754e060286da62545165bc751d4973e7b7463cab51a686f` 及内嵌提交，与 CI 产物的提交和运行号一致。两份 ZIP 未提供 CI 侧源码 TAR 的摘要。安全回执绑定同一配置摘要，Trivy 0.75.0 检查 Alpine 的 29 个 OS 包，HIGH 0、CRITICAL 0。扫描时漏洞库约 1 小时 16 分钟，符合 48 小时门槛。回执覆盖该次扫描。[下载回执](../outputs/t42-i1-i2-current-formal-dual-entry/artifact-transfer.json) · [宿主机归档验算](../outputs/t42-i1-i2-current-formal-dual-entry/host-archive.verified.json) · [安全回执](../outputs/t42-i1-i2-current-formal-dual-entry/os-scan-summary.json)

- **原来宾同摘要复验** 正式镜像加载 1 次。Web 默认入口通过健康、登录页、管理／API 匿名拦截及 18 个浏览器资源检查，容器中无 Python。开通缺少运行绑定时退出码为 `1`，错误为 `ECS_FIRST_OPEN_RUNTIME_UNAVAILABLE`。3 个合成用例通过，覆盖同一开通进程内 Worker → Management → Inspector 顺序、单次模拟领取及失败停止。另有 3 个生产模块资源绑定用例通过，覆盖准确绑定、偏离拒绝及公私签名绑定不符拒绝。确认 `pg_restore` 16.14、3 张区域 RDS 根证书、5 张 ATS 根证书和 2 个 SQL 程序。来宾网络命名空间只有关闭的回环接口，IPv4／IPv6 路由均为 0，容器为 `--network none`、只读根文件系统及禁止拉取。来宾验证前后复算冻结源码 2,912 个文件，结束后移除临时依赖链接。宿主机复算回执归档 SHA-256 `487958a8502d55247b38773948fae9f7c6e70c6bdcfa6ae9f49f6ead67650302` 和 16 项文件摘要。[宿主机双入口验收](../outputs/t42-i1-i2-current-formal-dual-entry/host-dual-entry.verified.json) · [标准用例](../outputs/t42-i1-i2-current-formal-dual-entry/proof/same-image.verified.json) · [绑定用例](../outputs/t42-i1-i2-current-formal-dual-entry/proof/configured-entry.tap) · [断网证据](../outputs/t42-i1-i2-current-formal-dual-entry/proof/network.verified.json)

- **验收重试与范围对照** 首次来宾缺 `git`，源码校验停止于镜像加载前。将来宾工具改为用 Node.js 从冻结 TAR 读取提交记录。第二次加载 1 次并通过 Web，Podman 一度返回 `stopped 1`，冻结验证器因此在开通终态检查退出。第三次复用同一已加载镜像，交叉核对进程停止、PID 0、退出时间、退出码及准确错误文本，Podman 原生回读为 `exited 1`，状态转换次数 0。冻结验证器及应用源码保持原字节。两次失败证据保留在来宾 `/var/tmp/t42-current-formal.URUecVCK` 和 `/var/tmp/t42-current-formal.Vdrqdh4y`。原来宾 SSH／SCP 连接尝试 8 次、连接 8 次，来宾启停 0。下载句柄请求 2 次成功，受限工作进程的 2 次解析失败后，宿主机仅对该两份产物下载成功。GitHub 写入、CI 派发或重跑、远程镜像拉取、镜像重建、发布、AWS 调用、IAM、安装及真实客户任务领取均为 0。Neon、租户本地库、RDS 和生产库分别为连接尝试 0、成功 0、读写 0，数据库启停及建库 0。[原生退出状态](../outputs/t42-i1-i2-current-formal-dual-entry/proof/direct-exit.verified.json) · [镜像复用](../outputs/t42-i1-i2-current-formal-dual-entry/proof/image.load-reused.json) · [范围回执](../outputs/t42-i1-i2-current-formal-dual-entry/proof/scope.verified.json)

- **剩余项与唯一下一步** I1 现行正式镜像离线验收已完成，T4.2 保持**进行中**。唯一下一步是从有可追溯来源的既有本地材料核验平台栈 `techlong-sandbox-platform-hosting-v1`（UUID `c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`）完整 `Original`。须与平台只读回执匹配，7,876 字节、7 项逻辑资源及其类型、SHA-256 `c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27`。缺匹配原件时在该点另审单栈定向读取。逐栈差异、真实私网与两套 RDS、权限、费用、期限及回退仍需各自证据。云端发布、恢复和安装另审。[原栈只读回执](../outputs/t42-original-stacks-read-c/read-result.json)

<a id="t42-platform-original-local"></a>

#### T4.2 平台栈完整 Original 本地核验（2026-11-25，温尼伯）

- **检查点与范围** 按既有继续点，仅核验平台栈 `techlong-sandbox-platform-hosting-v1`（`ca-central-1`，UUID `c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`）的 `Original`。输入限 11 月 24 日停费的既有保存材料、原停费模板转换代码和 11 月 25 日定向只读回执。[停费与恢复记录](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复) · [既有原栈只读回执](#t42-original-stacks-read-c)

- **实际动作与证据** 核对停费观察快照、恢复清单、批准清单、执行快照和完成日志的摘要与栈标识。停前模板含 11 项资源。按当次已批准并完成的 `platform-drain` 与 `platform-idle` 复算，停费差异对应移除 `Service`、`DnsRecord`、`HttpsListener` 和 `LoadBalancer`，复算结果与独立阶段回执相符。按原提交方式输出排序键的紧凑 UTF-8 字节，并以 11 月 25 日的 `Original` 回执独立核对：7,876 字节、7 项逻辑资源的 ID 和类型、SHA-256 `c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27` 均一致。公开旧模板的停费变体为 6,339 字节、摘要 `cd0a8293…`，已排除。[去敏核验回执](../outputs/t42-platform-original-local/local-original.verified.json)

- **原件与范围对照** 原件仅写入本机受保护的 `.local-secrets/t42-platform-original-local/platform.original.json`，核验独占新建、继承访问权限和写后 SHA-256，仓库未跟踪该文件。仅用去敏回执登记来源指纹与资源类型。原观察时间及原事实截止温尼伯 16:40:32.199 保留。AWS／STS、GitHub、凭据和 Secret 值读取、数据库连接及读写、数据库启停及建库、IAM、镜像发布、恢复、安装和真实任务领取均为 0。

- **剩余项与唯一下一步** 平台完整 `Original` 核验已完成，T4.2 保持**进行中**。唯一下一步是在本地使用这份平台原件和已验真的 Cell `Original`，汇总 I1–I5 逐栈候选差异，明确资源、参数、输出及应保留的绑定，并登记仍缺的准确输入。实际任务定义与别名版本、私网和两库权限、费用、期限、回退及现场验收仍按各自范围核对。云端发布、恢复和安装另审。[Cell 已复原证据](#t42-originals-i1-i5-next-read)

<a id="t42-i1-i5-stack-diff"></a>

#### T4.2 I1–I5 逐栈候选差异与缺项（2026-11-25，温尼伯）

按用户指示，在本地用平台栈 `techlong-sandbox-platform-hosting-v1/c4bf36b0…` 和 Cell 栈 `techlong-sandbox-cell-sandbox-1/b64a20f0…` 的准确 `Original` 对照现行候选 `63f3a459…`。重新复算平台 7,876 字节／`c57316d6…`、Cell 6,835 字节／`42fc857c…`，其 7／12 项逻辑资源 ID 和类型逐项匹配既有只读回执。证据固定正式镜像与 I2 ZIP 的现行摘要。[原栈只读回执](#t42-original-stacks-read-c) · [逐栈验算回执](../outputs/t42-i1-i5-stack-diff/stack-diff.verified.json)

| 归属栈 | 既有参数、输出和保留项 | 本地内存叠加结果 |
|---|---|---|
| 平台 | 参数 `ControllerLease`、`HostingExpiresAt`。输出 `HostingExpiresAt`、`Url`。保留 `Cluster`、`LogGroup`、`TaskDefinition`、`TargetGroup` 及现有 SG／入站规则的原定义。停费移除的 `Service`、`DnsRecord`、`HttpsListener`、`LoadBalancer` 单列恢复，仍须另审。 | 7 项 RDS 资源、5 项私网资源、2 个 RDS 输出，参数新增 0。总量 19 资源／2 参数／4 输出。 |
| Cell | 参数 `AvailabilityZoneA`、`AvailabilityZoneB`、`CertificateArn`、`ControlTrustStoreArn`。输出 `CellExpiresAt`、`ClusterName`、`SubnetIds`、`TaskSecurityGroupId`、`VpcId`。保留原 VPC、集群、公共子网及其路由、SG。原件没有 `HttpsListenerArn`、`ControlListenerArn`。 | 6 项 RDS 资源、5 项私网资源、2 个 RDS 输出及 `FirstOpenTenantPrivateSubnetIds`，参数新增 0。总量 23 资源／4 参数／8 输出。新增子网输出按 A、B 顺序引用两个新子网，旧 `SubnetIds` 保留。 |

叠加仅纳入已有 RDS 渲染、私网骨架和 Cell 子网输出片段。两栈的原资源、参数、输出定义逐项相同。两个命名空间相互独立，同名 RDS 逻辑键和输出各自引用本栈。四项反例分别拒绝资源、参数、输出重名和悬空输出引用。RDS 只以合成子网／SG、KMS 与规格渲染形状。安装所需的物理绑定留在下方缺项。[私网骨架](#t42-minimal-private-network) · [Cell 输出回执](#t42-tenant-ecs-private-subnets) · [RDS 渲染器](../ops/aws-sandbox/first-open-rds-candidate.mjs)

| 检查点 | 当前逐栈差异或运行合同 | 准确缺项 |
|---|---|---|
| I1 镜像与承载 | 平台复用原集群、ECR 仓库和 Web 任务执行身份。原 `TaskDefinition` 有执行角色、无程序角色，显式 `Command` 与新镜像 Web 默认入口相同。开通候选是独立 Fargate 定义 `techlong-sandbox-first-open-v1`，512 CPU／1,024 MiB、Linux/x86-64、单容器与专用日志组。正式镜像配置摘要 `sha256:cbbbf701…` 已通过双入口。 | 待形成 Web 与开通任务定义／日志资源的实际模板差异，核对 Web 默认启动、源库配置和既有 Web 恢复边界。待发布另审后取得真实 ECR `repo@sha256`、两条准确任务定义和开通容器实际 `ImageID` 对应证据。租户后端镜像单独固定。 |
| I2 审批与受限启动 | 平台 Web 程序只调用 Launcher 的 `first-open` 别名，发送一次执行编号。Launcher 固定定义版本、两条角色和私网，仅覆盖开通命令。待调度回查只读。新增 Web 调用角色、Launcher 角色、函数、版本和别名属于待渲染平台差异。当前 Node 22 ZIP `f44532a5…` 已核验。 | 待锁实际 Lambda 代码对象键／版本、函数数字版本和别名、独立 Launcher `VpcConfig`、ENI 与 Logs 权限、固定控制库登录 Secret 版本、准确启动配置摘要及 ECS 开通版本。目标控制库需按窗口应用及回读 `0013`，核验行锁所需窄权限、并发和启动 ACK。既有 Sandbox Stripe 回调与 RDS 启用互斥的兼容项按切库范围处理，候选阶段保持源写入配置。 |
| I3 双库、权限与 SQL | 平台控制库和 Cell 租户库分别新增 `FirstOpenPostgresSubnetGroup`、`FirstOpenPostgresSecurityGroup`、`FirstOpenPostgresParameters`、`FirstOpenPostgresDatabase`。5432 入站来源分别为 Web／Launcher／FirstOpenTask 和 TenantApi／FirstOpenTask。各输出 `FirstOpenPostgresHost`、`FirstOpenPostgresResourceId`。标准 PostgreSQL 16.14、强制 TLS、保留与删除保护。两库固定版本登录，管理员登录由 RDS 管理。 | 渲染器目前接收物理子网、路由表、SG ID。需锁定私网先验、读回顺序及准确 ID，落实同一 FirstOpenTask SG 到两库的边界。待核实例规格/AZ、gp3 和备份、KMS、库与 OID／空库归属、固定 Secret 版本以及 Web、Launcher、开通执行、开通程序四种角色的信任与有效策略。需补两库迁移与分离 SQL 权限，包括租户管理／应用／自检、控制库独立读回和固定版本证据访问。 |
| I4 私网与目的地 | 两栈各添加 `FirstOpenPrivateRouteTable`、`FirstOpenPrivateSubnetA/B`、`FirstOpenPrivateRouteAssociationA/B`，无公网默认路由。平台片段绑定原 VPC，Cell 片段引用 `CellVpc`。租户 RDS 分支使用新子网输出、`AssignPublicIp: DISABLED` 及固定版本 `DATABASE_URL`。开通任务须独立无入站 SG。区域接口端点候选分平台 10、Cell 4，另有 3 个网关。 | 待核准确子网／ENI、两 VPC 双向路径和 SG、端点服务及 AZ／DNS／策略、网关关联、跨区 Route 53 目标及实际连通。明确客户业务 Alias 与内部 HTTPS 443／mTLS 8443 的各自归属。现候选把写回客户的主机名与内部 ALB Alias 绑定，租户业务监听规则也取同一 `HttpsListenerArn`。两份现有片段未补监听器输出。须先收口这组本地合同，再锁定实际内部 ALB、监听器、证书、Trust Store、DNS 与独立回读。 |
| I5 成本、时限与回退 | 14 个区域接口端点若各跨两 AZ，计 28 个端点可用区单元，跨区域 Route 53 适用时再计 2 个。3 个网关关联单列。两套 RDS 受保护保留，沿用停费原件及源库写入路径。 | 尚缺地区报价与复用数、两库等级／存储／备份、端点处理量、跨区流量、内部 ALB 小时及 LCU、每单 Fargate／Lambda／日志和保留项合计。须另锁费用上限、绝对窗口与收尾余量。按同一 task ARN 核对启动、`STOPPED`、停止原因及退出码。安装或启动结果不明时保留最后回执，另审独立回读。恢复、回切和清理各自审查。 |

**范围、状态与唯一下一步。** 本轮只读两份准确模板与已封存材料，保存去敏结构和校验结果。AWS／GitHub、发布、安装、恢复、IAM、真实数据库连接与读写、建库启停和真实领取均为 0。原现场采样期限仍为 11 月 25 日温尼伯 16:40:32.199。逐栈汇总检查点已完成，T4.2 保持**进行中**。唯一下一步是在本地收口 I4 的客户公开业务入口与 Cell 内部 HTTPS／mTLS 绑定，明确各 DNS、监听器和目标组的归属及独立回读，保持客户访问地址可用于公开业务。现场读取及实际变更另审。[Cell 绑定](../ops/platform-hosting-v1/first-open-rds-cell.ts#L58) · [资源校验](../ops/platform-hosting-v1/first-open-rds-resources.ts#L93) · [Inspector DNS 回读](../ops/platform-hosting-v1/first-open-rds-inspector.ts#L274) · [客户访问地址](../lib/deployments/execution/ecs-first-open-completion.ts#L135)

<a id="t42-i4-ingress-separation"></a>

#### T4.2 I4 客户公开入口与 Cell 私网入口绑定（2026-11-25，温尼伯）

- **检查点与范围** 在同一开通入口内收口客户公开业务入口和内部 HTTPS／mTLS 的绑定、租户工作负载渲染及独立回读。预期使用同一 Cell、同一租户 ECS 服务和两组归属明确的监听规则。实际使用合成的 CloudFormation、ELB、Route 53、ECS 和数据库回执。

| 路径 | 候选绑定 | 独立回读 |
|---|---|---|
| 客户公开业务 | 客户主机名及页面访问地址沿用批准值。Route 53 A Alias 绑定指定公开 ALB。现有 `HttpsListenerArn` 和 `TenantTargetGroup` 承载公开业务。公开 443 的租户主机 `/api/saas` 及子路径规则优先返回 404。 | 匹配准确托管区、记录名、公开 ALB DNS 与 ALB 规范托管区。核对公开 ALB 的方案、VPC、公开 443 的监听器归属及两条租户业务规则的匹配条件、动作与顺序。 |
| Cell 内部技术 | 私网 HTTP 客户端直连固定内部 ALB DNS，TLS SNI 与 HTTP Host 沿用租户主机名。新增固定参数和对应 Cell 输出 `FirstOpenPrivateHttpsListenerArn`、`FirstOpenPrivateControlListenerArn`。私网 443 只按租户主机转发 `/health` 和 `/ready`，8443 按租户主机和控制路径转发，要求固定 Trust Store 的 mTLS 验证。两个私有监听器默认均返回 404。 | 核对两条私有监听器的 Cell 输出、ALB 归属、端口、默认动作、Trust Store 与四条租户规则。私网健康读回只使用已固定内部地址和租户 Host／SNI。 |
| 同一租户工作负载 | RDS 专用租户栈原七项扩为九项，新增 `TenantPrivateTargetGroup`、`TenantPrivateHealthListenerRule`。公开和私网目标组分别归属各自 ALB，同一服务的同一 `speedfeast-backend:3000` 注册两组。沿用私有子网、关闭公网 IP 和固定版本 `DATABASE_URL`。 | 根据租户栈逻辑 ID 逐一核对两组及四条规则的物理归属。两个健康目标 IP 集和端口均与运行中的同一 ECS 任务匹配。现有 Express 单目标组运行和实例发布回归继续通过。 |

- **流程与证据** Launcher 和资源工厂对公开／私有 ALB 与 Alias 不匹配的清单拒绝放行。Cell 预检在领取前核对公开与私有监听器的归属和独立输出。Inspector 拒绝错误 Alias 区域、监听器、优先级、默认转发、mTLS、混合目标组及 ECS 注册／健康目标漂移，异常发生在激活前。保留 Web 默认入口、同进程 Worker → Management → Inspector 和现有任务领取边界。断网定向回归 174 项通过，排除会启动 PostgreSQL 的旧 T3 用例。离线开通入口 bundle SHA-256 `1e4f4c0ca02d98171799b22389534299bb2a7178830d44d78b49bbcd9b3440f5`。TypeScript、定向 ESLint、差异检查通过，旧冻结闭包 87 项逐项相同。[断网回归](../outputs/t42-i4-ingress-separation/offline-regression.tap) · [本地打包](../outputs/t42-i4-ingress-separation/opening-bundle-final.log) · [冻结闭包核验](../outputs/t42-i4-ingress-separation/closure.verified.json)

- **范围核对** 历史 GitHub 交接模拟的初验、锁定旧源码对照及一次现行隔离复验通过，另两次出现 `databaseSessions` 计数差异，回执保留。旧 Web 实际回环测试被本机隔离限制拒绝，回环结果待验证。AWS、GitHub 实际 API、外网调用、发布、安装、恢复、IAM、真实数据库连接／读写／启停／建库、真实客户任务领取均为 0。[交接复验](../outputs/t42-i4-ingress-separation/legacy-paired-diagnostic.tap) · [旧源码对照](../outputs/t42-i4-ingress-separation/legacy-paired-baseline.tap) · [回环停止回执](../outputs/t42-i4-ingress-separation/web-loopback.tap)

- **剩余项与唯一下一步** 本地绑定检查点完成，T4.2 保持**进行中**。唯一下一步是在本地以已核验的 Cell `Original` 补齐内部 ALB、443／8443 两个私有监听器、两个准确输出及只允许获审负载均衡器访问租户任务端口的安全组差异。旧公开入口恢复另审。现场仍需核对共享监听器上栈外规则、真实公开可达性、私网 TLS／mTLS 与 SG、DNS 及两 VPC 路由。此轮仅验证开通版本的双目标组读回，双目标组租户后续 D2 发版兼容另核。上一轮正式镜像和 Launcher ZIP 的回执归属上一版源码，新源码的同摘要双入口及封装待复验。[资源工厂](../ops/platform-hosting-v1/first-open-rds-resources.ts) · [Cell 预检](../ops/platform-hosting-v1/first-open-rds-cell.ts) · [Inspector](../ops/platform-hosting-v1/first-open-rds-inspector.ts) · [租户渲染](../lib/deployments/execution/single-tenant-workload-strategy.ts)

<a id="t42-i4-cell-private-ingress"></a>

#### T4.2 I4 Cell 内部 ALB 与安全组候选模板（2026-11-25，温尼伯）

- **检查点与范围** 固定 Cell `techlong-sandbox-cell-sandbox-1/b64a20f0…` 的完整 `Original`（6,835 字节，SHA-256 `42fc857c…`），复算已有两可用区私网候选及 `FirstOpenTenantPrivateSubnetIds` 输出。仅针对该栈构造本地增量。三个输入文件按原字节校验，渲染器另核对 Cell 片段与原件的规范摘要。[原件回执](#t42-original-stacks-read-c) · [本轮渲染器](../ops/aws-sandbox/first-open-cell-ingress-candidate.mjs)

- **新增资源和绑定** 内部 IPv4 应用型 ALB 的候选名称为 `techlong-sandbox-cell-private-v1`。它依赖 `FirstOpenPrivateRouteAssociationA/B`，仅接两个已审本地候选私有子网并保留租户 Host 头。新增 HTTPS 443 和 mTLS 8443，各只有固定 404 默认动作。两者引用现有 `CertificateArn`，8443 以 `verify` 模式引用 `ControlTrustStoreArn` 并拒绝过期客户端证书。新输出 `FirstOpenPrivateHttpsListenerArn`、`FirstOpenPrivateControlListenerArn` 分别直接引用这两个监听器。

- **安全组差异** 专用内部 ALB 安全组仅接收 `FirstOpenPlatformTaskSecurityGroupId` 引用的开通任务 SG 到 TCP 443／8443，出站仅指向现有 `TaskSecurityGroup` 的 TCP 3000。该参数无默认值，物理 ID 待核。对原租户任务 SG 单独增加一条来自新内部 ALB 安全组的 TCP 3000 入站，原公开 ALB 来源规则及原资源属性逐项保留。

- **结果与验证** 本轮入口片段增加 5 项资源、1 个参数和 2 个输出。与已验私网骨架和子网输出合并后共 22 资源／5 参数／8 输出，既有条目修改或移除均为 0。新增引用检查无悬空或循环。组合模板规范 UTF-8 为 11,342 字节，SHA-256 `151c48b021dbbfafe5e54a634af03592307db9bd55a179d8628dcfeb1cd4f2b6`。断网回归 29 项通过，涵盖原件、子网、归属和输出漂移拒绝，以及 Cell／Inspector 的现有路由绑定。定向 ESLint 与差异检查通过，原冻结闭包 87 项摘要相同。[模板候选](../outputs/t42-i4-cell-private-ingress/cell-private-ingress.candidate.json) · [渲染验算](../outputs/t42-i4-cell-private-ingress/cell-private-ingress.rendered.json) · [断网回归](../outputs/t42-i4-cell-private-ingress/offline-regression.tap)

- **范围核对、剩余项与唯一下一步** 本地模板检查点完成，T4.2 保持**进行中**。AWS 调用、真实数据库连接／读写／启停、GitHub、发布、安装、恢复、IAM 变更和实际开通均为 0。历史 Cell 执行策略仅允许原名称的 `internet-facing` ALB，新内部 ALB 及监听器的有效执行权限须另审。实际名称占用、证书租户域名覆盖与有效期、Trust Store、路由、SG、公开入口恢复及真实 TLS／mTLS 仍待相应证据。原 `HttpsListenerArn` 仍待另审恢复。唯一下一步是在本地锁定平台专用开通任务安全组及两 VPC 双向路由对 Cell 入口和两套 RDS 的准确绑定，列出必要的定向现场证据。新源码双入口镜像与 Launcher 封装复验、真实网络验证和安装仍待后续范围。[历史权限合同](../lib/deployments/execution/single-tenant-cell-iam.ts#L47)

<a id="t42-i4-task-network-bindings"></a>

#### T4.2 I4 开通任务专用安全组与双向私网路由（2026-11-25，温尼伯）

- **范围与证据** 本轮只读核对已封存的两 VPC 元数据、私网候选、Cell 内部 ALB 候选和现行 Launcher／调度／RDS 渲染器。固定六项材料的原字节摘要。已核对的是本地绑定和合成样本，原始事实的有效截止保留温尼伯 16:40:32.199。[旧元数据回执](#t42-second-metadata-read-b) · [本地绑定验算](../outputs/t42-i4-task-network-bindings/network-bindings.verified.json)

| 方向 | 候选专用路由表与精确目的段 | 核对结果 |
|---|---|---|
| 平台 → Cell | 平台 `vpc-011dab69fff93972b` 的 `FirstOpenPrivateRouteTable` → `10.88.2.0/26` | 恰好覆盖 Cell 保留候选 `10.88.2.0/27`、`10.88.2.32/27`，供 Cell 内部 ALB 的 TCP 443／8443 与租户 RDS 的 TCP 5432。 |
| Cell → 平台 | Cell `vpc-0136b6ba92a72cbf9` 的 `FirstOpenPrivateRouteTable` → `172.31.48.0/26` | 恰好覆盖平台保留候选 `172.31.48.0/27`、`172.31.48.32/27`，用于跨 VPC 流量返回。平台控制 RDS 5432 保持同 VPC 路径。 |

两个 `/26` 均无旧五个子网重叠。两端各使用 `ca-central-1a`／`ca-central-1b` 各一个候选子网、独立路由表和明确关联。历史三张表与五个旧子网保持原归属。两条拟议路由须指向同一条经核验的直连，当前连接 ID 与实际路由均未核实，未渲染跨 VPC 路由。

- **专用安全组绑定** Launcher 审核材料 `securityGroupId` 应等于 `RunTask` 唯一安全组、Cell 参数 `FirstOpenPlatformTaskSecurityGroupId` 和两套 RDS 渲染器的 `applicationSecurityGroups.FirstOpenTask`。该组须归平台 VPC，入站规则 0。四个既有已观测组均有入站，排除作为该专用组。控制 RDS 保留 Web、Launcher 和开通任务三个独立来源，Cell 租户 RDS 保留 TenantApi 和开通任务两个独立来源。内部 ALB 的 3000 出站及租户任务入站仍由各自安全组限定。

- **任务出站与验证边界** 仅允许到内部 ALB 安全组的 TCP 443／8443、两库安全组的 TCP 5432，以及开通任务自身所需的私有服务端点 TCP 443。平台接口端点对应 ECR API／DKR、Logs、Secrets Manager、STS、CloudFormation、ECS、ELBv2、RDS。Route 53 需核定准确的跨区域私有端点。S3 和 DynamoDB 使用获审网关端点及对应前缀列表。Web 调用 Lambda 和 Launcher 的连接归各自调用方。安装顺序须避免两栈 SG 循环引用，在任务绑定前核实实装出站与上述目标一致。现有 Launcher 和 Cell 输入各自固定，RDS 渲染器只强制两库的开通来源彼此相同。四处配置的同一物理组、启动任务 ENI 及真实出站规则仍缺独立回读。

- **离线复验** 合成绑定在实际请求构造中产生一次带单一 SG、两个候选子网、`AssignPublicIp: DISABLED` 的模拟请求。两库实际渲染分别得到三条、两条 5432 来源规则。18 项负向验算覆盖借用旧组、入站非空、跨栈绑定漂移、错 VPC／账号／区域、非活动或错连接、过宽或缺少返回路由、旧表／旧子网和公网默认路由。Launcher、调度、RDS 候选、Cell 模板断网回归 21 项通过。AWS、外网、凭据读取、真实数据库连接、IAM、发布、安装和真实领取均为 0。[断网回归](../outputs/t42-i4-task-network-bindings/offline-regression.tap)

- **现场证据与唯一下一步** 首段候选仅核验固定 Source 及这对 VPC 的 `DescribeVpcPeeringConnections`。按请求方、接受方两端限定准确 VPC 集，核对精确异侧配对、双方账号／区域／CIDR、连接状态和 DNS 选项。分页、多个匹配、任何漂移均停止。先核实有无可复用的唯一活动连接。新建或其它连接类型另审。后续只有取得实际 ID 后，才定向核对四个新子网、两张表、同一连接的有效双向 `/26`、无 IPv4／IPv6 公网默认路由、NACL／DNS、SG 明细及实际 ENI，随后按范围做 TLS／mTLS 现场验收。T4.2 保持**进行中**。唯一下一步是本地封装并校验上述首段定向只读范围，实际读取等新批准。

<a id="t42-i4-peering-read-scope"></a>

#### T4.2 I4 对等连接定向只读范围离线核验（2026-11-25，温尼伯）

- **预期与实际目标** 平台 `vpc-011dab69fff93972b`（`172.31.0.0/16`）和 Cell `vpc-0136b6ba92a72cbf9`（`10.88.0.0/16`）均限定账号 `402010193138`、区域 `ca-central-1`。清单锁定既有两 VPC 元数据、本地绑定回执、两个请求、CLI 与服务模型的摘要。实际执行范围为本地材料和合成样本。[已锁定清单](../outputs/t42-i4-peering-read-scope/peering-read.review.json)

- **待批请求及停止条件** 固定 Source `techlong-sandbox-user`。先在区域 STS 调用 `GetCallerIdentity` 一次，账号、ARN 和用户 ID 全部吻合才在区域 EC2 调用 `DescribeVpcPeeringConnections` 一次。请求方和接受方分别只允许上述两个 VPC，返回必须是分属两端的准确配对。`MaxResults=5`，含所有状态，每项最多一页。空结果、单一非活动、单一活动分别记录，DNS 字段缺省记未知。身份不符、分页、多个结果、归属不符或响应格式错误即停止。[身份请求](../outputs/t42-i4-peering-read-scope/requests/01.json) · [连接请求](../outputs/t42-i4-peering-read-scope/requests/02.json)

- **完成项、证据与范围核对** 33 个合成响应样本全部通过，含双方向、空结果、非活动和停止条件。两个本机 CLI 无签名结构检查、6 个范围篡改拒绝、3 个凭据有效期边界模拟均通过。模拟身份不符仅触发第一步。实际 AWS、凭据读取、登录刷新、RDS／其他数据库连接、IAM、发布、恢复、安装和真实领取均为 0。单次执行意图及真实结果文件尚未生成。[离线证据](../outputs/t42-i4-peering-read-scope/offline.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。待实证有无唯一可复用的活动连接，实际专用安全组 ID、生效双向路由和私网连通性仍待后续核实。当前唯一继续点是取得对清单 SHA-256 `cde56a43aa4df796560fef3f49189279d2b9d75439840b316f11bc79d02055c8` 的新批准。获批后仍须在温尼伯 **2026-11-25 16:35:32.199 前**开窗，旧事实于 **16:40:32.199** 到期，时限保持原值。只预检一次固定本机登录缓存且剩余有效期须覆盖完整五分钟窗口。缺失、有效期不足或已超时即停止，重试、续页及刷新均为 0。

<a id="t42-i4-peering-source-expired"></a>

#### T4.2 I4 对等连接只读预检停止（2026-11-25，温尼伯）

- **目标与批准范围** 用户批准清单 SHA-256 `cde56a43aa4df796560fef3f49189279d2b9d75439840b316f11bc79d02055c8`。预期目标为 `ca-central-1` 账号 `402010193138` 的平台 `vpc-011dab69fff93972b` 与 Cell `vpc-0136b6ba92a72cbf9`。只预检 `techlong-sandbox-user` 固定缓存一次，覆盖完整五分钟才开窗。开窗后仅允许区域 `GetCallerIdentity` 一次，身份匹配才允许 `DescribeVpcPeeringConnections` 一次。[原清单与离线核验](#t42-i4-peering-read-scope)

- **实际完成项与证据** 温尼伯 15:40:56.969 创建该次本地预检记录。15:40:57.026 封存结果为 `STOPPED`，实际本地缓存读取 1 次并确认 `EXPIRED_AT_PRECHECK`。实际开窗、截止和首次云响应字段均为空，未产生实际调用意图。结束后复核两份本机 AWS CLI 服务模型与原清单摘要一致。[预检记录](../outputs/t42-i4-peering-read-scope/read-precheck.intent.json) · [事件](../outputs/t42-i4-peering-read-scope/read-events.ndjson) · [实际结果](../outputs/t42-i4-peering-read-scope/read-result.json)

- **范围核对及新清单** AWS STS、EC2 调用和成功响应各为 0，登录刷新、重试、续页、云写、IAM、真实数据库连接、发布、恢复、安装及真实领取均为 0。保留此次停止记录和已使用的预检位置。已在独立目录封存同一身份、请求字节和原时限的新清单，33 个合成样本、2 个本机无签名结构检查、6 个范围篡改拒绝及 3 个有效期边界模拟通过。新清单的预检尚未开始。[新待批清单](../outputs/t42-i4-peering-read-scope-b/peering-read.review.json) · [新离线核验](../outputs/t42-i4-peering-read-scope-b/offline.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。活动连接、专用安全组 ID、生效路由和私网连通性仍待核实。用户已确认刷新同一 `techlong-sandbox-user` 登录。此次只登记确认并校验本地清单摘要，新清单预检、凭据读取和 AWS 调用均为 0。唯一下一步是批准新清单 SHA-256 `a109e6dc363b3621e5bf8ee617bb1d9a5449a1744664566d09f4447003f41563`。仍须在温尼伯 **2026-11-25 16:35:32.199 前**开窗，原事实 **16:40:32.199** 到期。新批准后先复核固定材料和一次缓存覆盖，再按原顺序最多各读一次。超过原时限即停止。

<a id="t42-i4-peering-read-result"></a>

#### T4.2 I4 对等连接获批定向只读回执（2026-11-25，温尼伯）

- **预期与实际目标** 用户已刷新固定 `techlong-sandbox-user` 登录并批准 SHA-256 `a109e6dc363b3621e5bf8ee617bb1d9a5449a1744664566d09f4447003f41563`。实际在 `ca-central-1` 核对账号 `402010193138`、IAM 用户 ARN 及用户 ID，与清单一致。EC2 请求只包含平台 `vpc-011dab69fff93972b` 与 Cell `vpc-0136b6ba92a72cbf9`，两端各按这对 ID 筛选且包含所有状态。[获批清单](../outputs/t42-i4-peering-read-scope-b/peering-read.review.json)

- **完成项与证据** 开窗前复核获批清单和两个本机 CLI 模型摘要，固定登录缓存只读一次且覆盖完整窗口。实际开窗 **15:45:03.835**，窗口截止 **15:50:03.835**，于 **15:45:07.129** 封存结果。区域 STS `GetCallerIdentity` 和 EC2 `DescribeVpcPeeringConnections` 各尝试 1 次且各通过 1 次。EC2 响应为无续页的完整空页，`NO_MATCH_IN_SCOPED_RESPONSE`、`matchedCount=0`、`connection=null`。本次观察未见两座指定 VPC 间可复用的对等连接。独立原事实的 **16:40:32.199** 截止保持原值。[开窗记录](../outputs/t42-i4-peering-read-scope-b/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-read-scope-b/read-events.ndjson) · [实际结果](../outputs/t42-i4-peering-read-scope-b/read-result.json)

- **范围核对** 实际 AWS 只读 2 次，已完成本次单次位置。执行者登录刷新、重试、续页、其他 AWS 读取、云写、IAM、真实数据库连接、发布、恢复、安装及真实领取均为 0。首次预检停止位置及回执保留。实际结果 SHA-256 `c1bf04337bba5cfe561401123025cef358b11e928bd67aff213088a06587d32f`。[首次预检回执](#t42-i4-peering-source-expired)

- **剩余项与唯一下一步** T4.2 保持**进行中**。实际连接 ID 仍为空，专用安全组 ID、四个候选子网和两张实际路由表、同一连接上的双向生效 `/26`、公网默认路由缺失、NACL／DNS、ENI 和 TLS／mTLS 仍待证。唯一下一步是本地整理这对 VPC 的最小对等连接增量，固定双方归属、方向和双向 `/26` 的接入前提。云端创建、额外读取和安装各自另审。

<a id="t42-i4-peering-candidate"></a>

#### T4.2 I4 最小对等连接增量与路由接入前提（2026-11-25，温尼伯）

- **目标与实际候选** 以获批查询的完整空页、两份已核验 `Original` 和现有私网候选为依据。选择平台栈 `techlong-sandbox-platform-hosting-v1` 单独管理 `FirstOpenCellVpcPeeringConnection`（`AWS::EC2::VPCPeeringConnection`）。平台 `vpc-011dab69fff93972b` 为请求方，Cell `vpc-0136b6ba92a72cbf9` 为接受方，双方锁定账号 `402010193138` 和区域 `ca-central-1`。候选显式固定 `PeerOwnerId`，由平台栈所在区域确定同区域对端。仅新增此一项资源，平台参数和输出新增 0，Cell 增量 0，两栈原资源、参数和输出修改或移除 0。以实际栈资源回读取得 `pcx-*` 后再绑定，当前连接 ID 为空。原元数据的 16:40:32.199 截止及空结果观察时间保持原值。[实际只读回执](#t42-i4-peering-read-result) · [增量候选](../outputs/t42-i4-peering-candidate/peering-addition.candidate.json)

| 各栈独立管理的候选路由表 | 精确目的段 | 实际接入门槛 |
|---|---|---|
| 平台 `FirstOpenPrivateRouteTable` | `10.88.2.0/26` | 只关联平台两座新私有子网。双向核验同一条活动连接后指向其实际 `pcx-*`。 |
| Cell `FirstOpenPrivateRouteTable` | `172.31.48.0/26` | 只关联 Cell 两座新私有子网。返回流量指向同一实际 `pcx-*`。 |

- **路由与安全组前提** 后续独立回读须证实连接处于 `active`，双方 VPC、归属、区域和完整 CIDR 相符。核对四个子网物理 ID、各自可用区、两张专用路由表及准确关联，两个 `/26` 均生效，且这些表无 IPv4／IPv6 公网默认路由。DNS 选项、实际名称解析和 NACL 分别核对。跨栈通过验证过的物理 ID 分阶段绑定。平台开通任务使用同一专用 SG，入站为 0，且与 Launcher、Cell 内部 ALB 和两套 RDS 的来源绑定一致。跨 VPC 只允许规定的 HTTPS／mTLS 及租户 RDS 端口，平台控制库保持同 VPC。路由、DNS 选项和 SG 规则暂未渲染。后续若结果不明，保留归属与最后状态并暂停接入。另审撤回时先核对依赖路由和 SG 引用，再处理连接。

- **完成项与范围核对** 锁定 9 项输入，复验两栈原件和已有增量键无冲突。断网校验连跑两次输出一致，13 项负向检查覆盖方向、账号／区域、跨账号角色、额外路由或输出、键冲突、过宽目的段、旧路由表和回执或时限漂移。候选 SHA-256 `11f15217e6bc98e61f2a64fdfc31ad6eea7cbe0ea3682973c9592242d9520e9e`。本轮为本地结构校验。AWS、凭据读取、IAM、发布、恢复、真实数据库连接、安装和领取均为 0。[离线证据](../outputs/t42-i4-peering-candidate/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-candidate/verify-peering-candidate.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。CloudFormation 服务端验证、实际执行角色及对等连接生命周期权限、活动连接 ID、专用安全组、生效路由和私网连通性仍待证。唯一下一步是本地封装该对等连接的执行角色和生命周期权限核对范围，覆盖创建、同账户接受、独立回读和受控回退。新增 AWS 查询、费用、实际创建和安装另审。

<a id="t42-i4-peering-role-scope"></a>

#### T4.2 I4 执行角色与对等连接生命周期权限核对范围（2026-11-25，温尼伯）

- **预期和实际目标** 固定平台栈 `techlong-sandbox-platform-hosting-v1`（UUID `c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`）中候选 `FirstOpenCellVpcPeeringConnection`，账号 `402010193138`，区域 `ca-central-1`。11 月 8 日的独立回执确认当时未设 CloudFormation 服务角色。最近的原栈去敏回执只在 `RoleARN` 匹配同账号角色格式时保留该字段，所以当前状态仍为未知。Cell 栈角色、ECS 执行角色和本次只读 Source 各有独立用途。现阶段的实际动作仅为核对已封存本地资料及模型。[历史独立回执](../ops/deployment-baseline/platform-idle-followup-observed-20261108.json#L48) · [最近回执的投影](../outputs/t42-original-stacks-read-c/read-original-stacks.mjs#L132) · [最小增量](#t42-i4-peering-candidate)

- **第一段待批只读** 固定 `techlong-sandbox-user` 本机缓存和区域 STS `GetCallerIdentity` 一次。账号、ARN、用户 ID 全部相符后，对区域 CloudFormation `DescribeStacks` 使用完整平台栈 ARN 一次。只接受一条准确记录、原栈状态和最近更新时间均吻合、无续页。结果明确记录字段缺失或有效同账号角色。角色字段为空值、格式不符、归属异常，或出现栈漂移、请求失败即停止。只保留栈 ID、状态、更新时间和角色判定，参数、输出及标签正文不落盘。本次清单最多两次只读，IAM 和资源类型读取均为 0。[待批清单](../outputs/t42-i4-peering-role-scope/stack-role-read.review.json) · [身份请求](../outputs/t42-i4-peering-role-scope/requests/01.json) · [平台栈请求](../outputs/t42-i4-peering-role-scope/requests/02.json)

- **后续权限证据** 若 `RoleARN` 缺失，下轮须锁定实际变更调用者及其派生会话。若存在，先固定实际角色、身份、信任、权限边界和策略默认版本。操作人针对变更集的权限、CloudFormation 执行主体的 EC2 权限、独立回读方的只读权限分别核对。EC2 能力包括创建、同账号接受、描述和受控回退删除，仅作为核对项。区域资源类型的实际处理器要求、标签所需动作、策略条件、SCP 与会话等有效约束仍待证。`DescribeType` 或 IAM 查询须另定准确范围。模拟仅提供辅助证据。固定候选会继续排除角色替换或传递、路由／SG／DNS 写入和人工兜底删除。

- **完成项、范围与唯一下一步** 锁定本机 CLI 和 4 份服务或分页模型，复验 2 份请求、2 类合成通过响应及 12 个拒绝用例。拒绝用例含错栈、分页、状态或更新时间漂移、异常角色字段。AWS、外网、凭据读取、IAM、数据库连接、发布、恢复、安装和真实领取均为 0。T4.2 保持**进行中**。唯一下一步是取得对角色只读清单 SHA-256 `def8c3aed9b02d37450e31ba847f7e6e8cf202c83aeff65a8b13665bfda75065` 的新批准。获批后仍须在温尼伯 **2026-11-25 16:35:32.199 前**开窗。原事实 **16:40:32.199** 到期。固定缓存仅预检一次且须覆盖完整五分钟，重试、翻页及刷新均为 0。实际角色、有效权限和物理网络仍待核。[离线证据](../outputs/t42-i4-peering-role-scope/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-role-scope/verify-role-scope.mjs)

<a id="t42-i4-peering-role-source-expired"></a>

#### T4.2 I4 平台栈角色只读预检停止（2026-11-25，温尼伯）

- **预期目标和已批准范围** 用户批准 SHA-256 `def8c3aed9b02d37450e31ba847f7e6e8cf202c83aeff65a8b13665bfda75065`。只在 `ca-central-1` 核对 `techlong-sandbox-user` 的准确身份一次，匹配后用完整 ARN 读取平台栈 `techlong-sandbox-platform-hosting-v1`（UUID `c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`）的 `RoleARN` 一次。[原核对范围](#t42-i4-peering-role-scope)

- **实际动作和证据** 温尼伯 **16:04:02.765** 记录本机预检。只读取一次固定登录缓存，确认 `EXPIRED_AT_PRECHECK`，**16:04:02.770** 封存 `STOPPED`。开窗、截止和 AWS 观察均为空，未生成调用意图。实际结果 SHA-256 `665eaaca3ecbe9a52d2acd237328563333d5c7fc9393537f0cb95262407c9f45`。[预检记录](../outputs/t42-i4-peering-role-scope/read-precheck.intent.json) · [停止回执](../outputs/t42-i4-peering-role-scope/read-result.json)

- **范围核对和新清单** STS、CloudFormation、IAM 和其他 AWS 调用均为 0，执行者登录刷新、重试、续页、写入、数据库连接、发布、恢复、安装和真实领取均为 0。保留已使用的预检位置和停止回执。已用独立目录封存同范围的新清单，两份请求及原时限一致，2 个通过和 12 个拒绝样本复验通过。新清单预检尚未开始。[新待批清单](../outputs/t42-i4-peering-role-scope-b/stack-role-read.review.json) · [新离线验证](../outputs/t42-i4-peering-role-scope-b/offline.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。实际 `RoleARN`、执行主体及有效权限仍待证。唯一下一步是用户刷新 `techlong-sandbox-user` 登录并批准新清单 SHA-256 `849872801be805c1a98870278a31ac8e8173c27df7a6bc75dcdf3773700459c4`，可在同一条消息中确认。仍须在温尼伯 **2026-11-25 16:35:32.199 前**开窗，原事实 **16:40:32.199** 到期。获批后只预检一次新缓存并核对完整五分钟覆盖，随后最多按原顺序各读一次。IAM 权限查询、写入和安装另审。

<a id="t42-i4-peering-role-read-result"></a>

#### T4.2 I4 平台栈 RoleARN 获批只读回执（2026-11-25，温尼伯）

- **预期和实际目标** 用户确认已刷新 `techlong-sandbox-user` 并批准清单 SHA-256 `849872801be805c1a98870278a31ac8e8173c27df7a6bc75dcdf3773700459c4`。实际先在 `ca-central-1` 核对账号 `402010193138`、ARN 及用户 ID，随后以完整 ARN 查询平台栈 `techlong-sandbox-platform-hosting-v1`（UUID `c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`）。结果与预期栈 ID、`UPDATE_COMPLETE`、`2026-11-24T17:19:01.907Z` 最后更新时间一致。[获批清单](../outputs/t42-i4-peering-role-scope-b/stack-role-read.review.json)

- **完成项、窗口与证据** 固定本机登录缓存读取 1 次且覆盖完整五分钟。实际开窗 **16:08:50.708**，截止 **16:13:50.708**，于 **16:08:53.870** 封存结果。区域 STS 和 CloudFormation 各尝试 1 次且各核验通过 1 次。`DescribeStacks` 完整返回一条，现场 `RoleARN` 字段缺失，投影 `STACK_SERVICE_ROLE_ABSENT`、`roleArn=null`。去敏结果 SHA-256 `99abe76cf5774e8442a081e243219405f26d57231ba531fcc463e81fcb31dbfa`。既有事实的 **16:40:32.199** 截止保持原值。[开窗记录](../outputs/t42-i4-peering-role-scope-b/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-role-scope-b/read-events.ndjson) · [实际回执](../outputs/t42-i4-peering-role-scope-b/read-result.json)

- **范围核对** 已完成本次单次位置。执行者登录刷新、重试、续页、IAM 查询、资源类型查询、其他 AWS 读取、云写、数据库连接、发布、恢复、安装和真实领取均为 0。已保留首次停止回执。本轮只读 Source 已核实，未来写入的执行主体及权限尚未确定。[首次停止回执](#t42-i4-peering-role-source-expired)

- **剩余项与唯一下一步** T4.2 保持**进行中**。按保持 `RoleARN` 省略的候选路径，CloudFormation 使用适用调用者的派生临时会话。唯一下一步是在本地锁定创建与执行候选变更集的实际调用者及其派生会话，封装该主体的对等连接生命周期权限核对范围。有效策略、区域资源处理器、实际连接、路由、安全组及私网连通性仍待证。额外读取、角色关联、`iam:PassRole`、云端创建和安装均另审。

<a id="t42-i4-peering-permission-scope"></a>

#### T4.2 I4 变更调用者与对等连接权限证据范围（2026-11-25，温尼伯）

- **预期与实际目标** 候选只覆盖平台栈 `techlong-sandbox-platform-hosting-v1`（UUID `c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`）的 `FirstOpenCellVpcPeeringConnection`。复算两份历史审查摘要并与同一平台栈的实际创建和执行回执比对。结合新近 `RoleARN` 只读，选择 `techlong-sandbox-user` 对应的 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`（用户 ID `AIDAV3GNMXTZEO7SHLC2X`）同时作为创建与执行的候选调用者。保持省略 `RoleARN`，由 CloudFormation 使用调用者派生的临时会话。未来每个获批窗口仍须核对账号、ARN、用户 ID 及栈角色缺失，同一窗口只用一份固定快照。尚无实际候选会话、执行批准或 `iam:PassRole`。历史写入保留原范围。[历史创建回执](../ops/deployment-baseline/platform-idle-created-20261108.json) · [历史执行回执](../ops/deployment-baseline/platform-idle-executed-20261108.json) · [实际角色回执](#t42-i4-peering-role-read-result)

- **待批首段只读** 最多依次执行三次。先在 `ca-central-1` 调用区域 STS `GetCallerIdentity`，身份三项完全吻合后，经 IAM 全局端点（签名区 `us-east-1`）按 `UserName=techlong-sandbox-dev` 调用 `GetUser`。只保留精确身份与权限边界 ARN 是否存在。再在 `ca-central-1` 调用 CloudFormation `DescribeType`，输入锁定 `Type=RESOURCE` 与 `TypeName=AWS::EC2::VPCPeeringConnection`，只保留准确默认公开类型、版本、Schema 摘要与声明的 `create/read/delete` 动作。版本或处理器动作未暴露时记录证据不完整。请求失败、目标漂移或分页即停止。用户标签、Schema 正文与策略正文不落盘。该段不含 IAM 列表、策略正文、上下文枚举、模拟或 EC2 直接调用。[待批清单](../outputs/t42-i4-peering-permissions-scope/permission-evidence-read.review.json)

- **生命周期权限边界** 候选操作人仅按准确平台栈和后续返回的变更集 ID 核对创建、预览与另批执行。执行主体保留 `CreateVpcPeeringConnection`、`AcceptVpcPeeringConnection`、`DescribeVpcPeeringConnections`、`DeleteVpcPeeringConnection` 作为待核能力，按实际区域处理器和标签行为补证。独立验收只按准确逻辑资源与实际 `pcx-*` 定向读取。处理器声明只证明动作需求，权限边界、策略默认版本、资源与上下文、SCP、实际派生会话授权仍待分别核对。当前没有实际连接 ID、受控回退授权、角色关联或直接清理授权。

- **完成项、范围与唯一下一步** 复验 8 项仓库资料和 4 项本机工具摘要、两份历史执行方回执、3 个准确请求、5 个可分类响应和 11 个拒绝样本。AWS、外网、凭据读取、IAM、数据库连接、写入、发布、恢复、安装和真实领取均为 0。T4.2 保持**进行中**。唯一下一步是批准首段权限证据清单 SHA-256 `ccb49c8bf765ed9f4af520370571b0f182d07c19bafc49f93e83eed395b66ce8`。仍须在温尼伯 **2026-11-25 16:35:32.199 前**开窗，既有事实的 **16:40:32.199** 截止保持原值。固定本机缓存仅预检一次且须覆盖完整五分钟，重试、续页及刷新均为 0。额外读取、有效权限验证、云端创建和安装另审。[离线证据](../outputs/t42-i4-peering-permissions-scope/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-permissions-scope/verify-permissions-scope.mjs)

<a id="t42-i4-peering-permission-read-result"></a>

#### T4.2 I4 对等连接首段权限证据获批只读回执（2026-11-25，温尼伯）

- **预期和实际目标** 用户批准 SHA-256 `ccb49c8bf765ed9f4af520370571b0f182d07c19bafc49f93e83eed395b66ce8`。固定缓存只预检一次且覆盖五分钟。实际依次核对 `ca-central-1` 的 STS Source、IAM 全局端点的 `techlong-sandbox-dev`、`ca-central-1` 的 `AWS::EC2::VPCPeeringConnection` 默认公开资源类型。STS 和 IAM 的准确账号、ARN、用户 ID 相符。`GetUser` 响应未含 `PermissionsBoundary`，记 `boundaryArn=null`。[获批清单](../outputs/t42-i4-peering-permissions-scope/permission-evidence-read.review.json)

- **窗口、证据与准确缺项** 温尼伯 **16:18:08.631** 开窗，窗口截止 **16:23:08.631**，**16:18:12.760** 封存。STS `GetCallerIdentity`、IAM `GetUser`、CloudFormation `DescribeType` 各尝试并核验通过 1 次。准确原生类型的 Schema SHA-256 为 `5a7b3edfece977d3e46c021badbdb3fb0f86d28c6b7f4df50696987636787a4d`。`DefaultVersionId`、`PublicVersionNumber` 均未返回，保留 `PROVIDER_PERMISSION_EVIDENCE_INCOMPLETE`。原事实的 **16:40:32.199** 截止保持原值。[开窗记录](../outputs/t42-i4-peering-permissions-scope/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-permissions-scope/read-events.ndjson) · [实际回执](../outputs/t42-i4-peering-permissions-scope/read-result.json)

| 处理器 | 本次区域公开 Schema 的声明动作 |
|---|---|
| `create` | `ec2:CreateVpcPeeringConnection`、`ec2:AcceptVpcPeeringConnection`、`ec2:DescribeVpcPeeringConnections`、`ec2:CreateTags`、`ec2:ModifyVpcPeeringConnectionOptions`、`sts:AssumeRole` |
| `read` | `ec2:DescribeVpcPeeringConnections`、`sts:AssumeRole` |
| `delete` | `ec2:DeleteVpcPeeringConnection`、`ec2:DescribeVpcPeeringConnections` |

- **范围核对** 本轮完成获批的单次位置。策略读取、模拟、登录刷新、重试、续页、`AssumeRole` 调用、EC2 调用、写入、IAM 变更、数据库连接、发布、恢复、安装和真实领取均为 0。结果仅保留去敏投影，SHA-256 `e05e9620399eb8a6b7aca4ef937370bc943e5ce97727af1c416b3c1c23b44ddd`。动作声明涵盖资源类型支持的情形，具体动作对同账户候选的适用条件与派生会话授权仍待核。

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地核对该原生类型两项版本字段的适用性，定位与区域、类型和已观察 Schema 摘要相符的可验证版本证据。资源级和条件级权限、派生会话和私网仍待核实。其他查询、策略模拟、云端变更和安装均另审。

<a id="t42-i4-peering-native-type-evidence"></a>

#### T4.2 I4 原生类型版本字段与处理器声明证据（2026-11-25，温尼伯）

- **预期与实际目标** 只复核 `ca-central-1` 的 `AWS::EC2::VPCPeeringConnection` 默认公开原生类型。固定本机 AWS CLI 所带 CloudFormation API `2010-05-15` 服务模型、原获批清单、去敏回执和事件。模型说明 `DefaultVersionId` 适用于账户注册的私有扩展，`PublicVersionNumber` 适用于公开第三方扩展。两者均不适用于本案。原请求省略 `VersionId`，按 API 定义读取区域默认定义。将至少返回一个版本字段作为完成条件是上一轮本地判定过严，现已更正。原 `PROVIDER_PERMISSION_EVIDENCE_INCOMPLETE` 状态及原回执字节保留。[原只读回执](#t42-i4-peering-permission-read-result) · [本地模型及摘要索引](../outputs/t42-i4-peering-native-type-evidence/native-type-evidence.verified.json)

- **完成项和证据边界** 以区域原生类型 ARN `arn:aws:cloudformation:ca-central-1::type/resource/AWS-EC2-VPCPeeringConnection`、温尼伯 **16:18:12.759** 观察及 Schema SHA-256 `5a7b3edfece977d3e46c021badbdb3fb0f86d28c6b7f4df50696987636787a4d` 固定当时的 `create/read/delete` 声明。原读取按返回的 `Schema` 字符串 UTF-8 字节计算摘要。本轮复核去敏回执和原已记录摘要，Schema 正文未落盘，未独立重新散列 Schema。该证据标识当时观察到的定义内容，服务端处理器实现修订和生效权限仍待证。`CreateTags`、`ModifyVpcPeeringConnectionOptions`、`AssumeRole` 对本单条件路径的适用性仍待核。无需为了补齐两个不适用字段重复查询或列举版本。

- **范围核对** 4 份来源摘要复算一致。7 项负向检查覆盖错区域、显式版本、错 ARN、摘要漂移、虚构版本、缺处理器和宽泛动作。证据 SHA-256 `9163305c48ce25d7c285c2c688d235bff62a4524cb09f2ae26c6ea4e2a5c8f8b`。本轮 AWS、联网、凭据读取、版本查询、IAM、策略模拟、写入、发布、恢复、数据库连接、安装和真实领取均为 0。原事实的 **16:40:32.199** 截止保持原值。[离线证据](../outputs/t42-i4-peering-native-type-evidence/native-type-evidence.verified.json) · [复验入口](../outputs/t42-i4-peering-native-type-evidence/verify-native-type-evidence.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地封装 `techlong-sandbox-dev` 的身份策略上下文键定向只读范围，拟在匹配固定身份后仅调用 `GetContextKeysForPrincipalPolicy` 对准确用户 ARN 读取键名。返回值、策略效果、SCP 条件、实际派生会话权限及新连接仍待证。该读、其他权限核对和云端变更均另审。

<a id="t42-i4-peering-context-scope"></a>

#### T4.2 I4 身份策略上下文键定向只读范围（2026-11-25，温尼伯）

- **预期目标与实际范围** 固定 `techlong-sandbox-user` 对应的 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`，用户 ID `AIDAV3GNMXTZEO7SHLC2X`。实际只使用已封存的原生类型声明、IAM 用户回执、候选主体和本机服务模型。没有发生新云读取。[调用者范围](#t42-i4-peering-permission-scope) · [原生类型证据](#t42-i4-peering-native-type-evidence)

- **待批请求与停止条件** 区域 STS `GetCallerIdentity` 一次，账号、ARN、用户 ID 完全吻合后，仅向 IAM 全局端点（签名区 `us-east-1`）发送一次 `GetContextKeysForPrincipalPolicy`。输入只有准确 `PolicySourceArn`，省略 `PolicyInputList`。模型无分页项，任一请求失败、身份不符、意外分页或键名字段缺失／格式错误即停止。只保留键名原大小写及标点，显式空数组表示未报告键名。覆盖该用户及其群组关联身份策略的键名，键值、SCP 条件、策略效果和 CloudFormation 实际会话权限仍待证。[待批清单](../outputs/t42-i4-peering-context-scope/context-key-read.review.json) · [IAM 请求](../outputs/t42-i4-peering-context-scope/requests/02.json)

- **完成项与范围核对** 锁定两份请求、本机执行入口、4 项仓库来源和 4 项本机工具。2 个可分类响应与 11 个拒绝样本离线复验通过，包括显式空数组、大小写和标点原样、缺失、长度不符及意外续页。AWS、联网、凭据读取、IAM 查询、策略模拟、策略正文读取、写入、发布、恢复、数据库连接、安装和真实领取均为 0。[离线证据](../outputs/t42-i4-peering-context-scope/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-context-scope/context-key-read.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是批准 SHA-256 `b622988cd81496ed67857b84c54c413aaf315fc7845fd226de22b01d0d5495bd` 的上下文键只读清单。仍须在温尼伯 **2026-11-25 16:35:32.199 前**开窗，原事实 **16:40:32.199** 到期。获批后仅预检一次固定缓存，须覆盖完整五分钟。其他 IAM 读取、策略模拟及云端变更另审。实际上下文键、有效权限与私网仍待证。

<a id="t42-i4-peering-context-window-expired"></a>

#### T4.2 I4 上下文键只读在开窗前因原时限到期停止（2026-11-25，温尼伯）

- **预期与实际范围** 用户批准上下文键只读清单 SHA-256 `b622988cd81496ed67857b84c54c413aaf315fc7845fd226de22b01d0d5495bd`，预期在固定 STS 身份相符后读取 `techlong-sandbox-dev` 的身份策略上下文键名一次。实际仅核对本机时钟、清单摘要及执行记录。原清单要求在 **16:35:32.199 前**开窗，关联事实于 **16:40:32.199** 到期。首次核对时钟为 **16:44:15**，两个原截止均已过。状态为 `STOPPED_BEFORE_PRECHECK_APPROVED_WINDOW_EXPIRED`。[原清单](../outputs/t42-i4-peering-context-scope/context-key-read.review.json) · [本地停止回执](../outputs/t42-i4-peering-context-scope/approval-window-expired.verified.json)

- **范围核对与证据** 窗口未开启，固定缓存读取、STS、IAM、其他 AWS、重试、续页、刷新、写入、安装、恢复、发布、真实数据库连接和真实领取均为 0。无执行位置标记。停止回执 SHA-256 `c6537d1fe8bac37a16b401a687d51e8a3f2917acc73b7bb35c379ec01a4e1359`。保留原清单、批准和事实时间。

- **剩余项与唯一下一步** T4.2 保持**进行中**，实际键名、有效权限和私网证据仍待核。唯一下一步是在本地封装独立新周期的最小上下文键只读范围，仍限固定身份和准确用户，明确与旧栈及私网事实的有效期分开。已到期的现场事实在后续实际使用前，按必要对象另审刷新。新清单、新窗口及新增读取另审。

<a id="t42-i4-peering-context-new-cycle"></a>

#### T4.2 I4 独立新周期上下文键只读范围（2026-11-25，温尼伯）

- **预期与实际目标** 以原清单和超时停止回执追溯固定 Source。独立封存 `techlong-sandbox-user` 对应的准确 IAM 用户 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`（用户 ID `AIDAV3GNMXTZEO7SHLC2X`）。两份请求字节与旧范围一致，仍只允许区域 STS `GetCallerIdentity` 一次，三项身份吻合后通过 IAM 全局端点（签名区 `us-east-1`）对准确 `PolicySourceArn` 调用 `GetContextKeysForPrincipalPolicy` 一次。实际只做本地准备。键名按响应保留，省略 `PolicyInputList`，无策略、键值、SCP、模拟或其他云读取。[新清单](../outputs/t42-i4-peering-context-new-cycle/context-key-read.review.json) · [原超时停止回执](#t42-i4-peering-context-window-expired)

- **独立窗口及历史事实** 只接受新清单的明确批准。获批后仅预检一次固定缓存，确认覆盖完整五分钟后按实际时间开窗，最长五分钟。未匹配身份、缓存不覆盖窗口、响应异常及超时即停止。重试、续页和执行者刷新均为 0。旧开窗截止 **16:35:32.199** 与旧事实到期 **16:40:32.199** 保持原值。旧平台栈、角色、VPC、对等连接、处理器及相关观察仅作历史证据，键名新读取不会使其恢复有效。后续实际使用须按必要对象另审刷新。

- **完成项、证据和范围核对** 两条准确请求的字节摘要与旧清单一致。2 个可分类响应和 11 个拒绝样本断网复验通过，并确认旧批准摘要在任何凭据预检前被拒。新位置无任何执行记录。AWS、联网、凭据读取、IAM、策略模拟、写入、发布、恢复、真实数据库连接、安装和领取均为 0。[离线证据](../outputs/t42-i4-peering-context-new-cycle/offline.verified.json) · [旧批准拒绝证据](../outputs/t42-i4-peering-context-new-cycle/old-approval-rejection.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。实际键名、有效权限、派生会话和私网仍待核。唯一下一步是取得对新清单 SHA-256 `50b0bdc56aa7a8ec26a903c3ce20fec490b0fe991b45cb6626d4eae5c5cc2853` 的批准，随后在单次窗口只按清单读取。其他 IAM 查询和云端变更仍须另审。

<a id="t42-i4-peering-context-new-cycle-source-expired"></a>

#### T4.2 I4 独立新周期上下文键预检停止（2026-11-25，温尼伯）

- **预期与实际目标** 用户批准清单 SHA-256 `50b0bdc56aa7a8ec26a903c3ce20fec490b0fe991b45cb6626d4eae5c5cc2853`。预期固定 `techlong-sandbox-user` 缓存覆盖完整五分钟后，依次核对一次区域 STS 身份与一次准确用户的 IAM 上下文键名。实际于 **16:50:18.957** 记本机预检，读取固定缓存一次并确认 `EXPIRED_AT_PRECHECK`，**16:50:18.960** 封存 `STOPPED`。开窗、截止及实际键名观察均为空。[获批清单](../outputs/t42-i4-peering-context-new-cycle/context-key-read.review.json) · [本机预检](../outputs/t42-i4-peering-context-new-cycle/read-precheck.intent.json) · [停止回执](../outputs/t42-i4-peering-context-new-cycle/read-result.json)

- **范围核对与新清单** AWS、STS、IAM、刷新、重试、续页、策略正文、模拟、写入、安装、发布、恢复、数据库连接、真实领取均为 0。保留本次已使用的单次预检位置。停止回执 SHA-256 `7195c255fdf38344a9dba20d2ae12cdb594db33cd1b39e1486ec3e8476b5f599`。已在独立目录封存同范围的新清单。2 个可分类响应及 11 个拒绝样本断网通过；将本次批准摘要输入新入口在预检前被拒，新位置无执行记录。旧事实的 **16:40:32.199** 到期保持原值。[新清单](../outputs/t42-i4-peering-context-new-cycle-b/context-key-read.review.json) · [离线证据](../outputs/t42-i4-peering-context-new-cycle-b/offline.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。实际键名、有效权限和私网仍待核。唯一下一步是用户刷新 `techlong-sandbox-user` 登录并批准新清单 SHA-256 `09c0d61197a5bce2ee892962226085f119efd7ac1aaa5fa9320efd35482f11e8`。可在同一条消息确认刷新和批准。新批准后仅核对一次固定缓存，覆盖完整五分钟才开窗，仍只按原顺序各读取一次。其他 IAM 查询和云端变更另审。

<a id="t42-i4-peering-context-read-result"></a>

#### T4.2 I4 独立新周期上下文键获批只读回执（2026-11-25，温尼伯）

- **预期与实际目标** 用户确认刷新 `techlong-sandbox-user` 并批准新清单 SHA-256 `09c0d61197a5bce2ee892962226085f119efd7ac1aaa5fa9320efd35482f11e8`。先经 `ca-central-1` 区域 STS 核对账号 `402010193138`、IAM 用户 ARN 和用户 ID，三项均吻合。随后经 IAM 全局端点对准确 `PolicySourceArn=arn:aws:iam::402010193138:user/techlong-sandbox-dev` 调用 `GetContextKeysForPrincipalPolicy`。`PolicyInputList` 省略。[获批新清单](../outputs/t42-i4-peering-context-new-cycle-b/context-key-read.review.json)

- **完成项、时限和证据** 固定缓存预检 1 次并覆盖五分钟。温尼伯 **16:53:45.909** 开窗，窗口截止 **16:58:45.909**，于 **16:53:48.611** 封存。STS 与 IAM 各尝试并核验通过 1 次。IAM 明确返回 `ContextKeyNames: []`，记录 `NO_CONTEXT_KEYS_REPORTED`、`keyCount=0`。结果 SHA-256 `8eec2c178820d9ce3dd2477eea19cd33961f7627281699f6045b76ee60d8d6c9`。[开窗记录](../outputs/t42-i4-peering-context-new-cycle-b/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-context-new-cycle-b/read-events.ndjson) · [实际回执](../outputs/t42-i4-peering-context-new-cycle-b/read-result.json)

- **范围核对** 本次仅观察该用户及其群组身份策略报告的上下文键名。策略正文、权限模拟、EC2、其他 AWS 读取、执行者刷新、重试、续页、AWS 写入、IAM 变更、真实数据库连接、发布、恢复、安装和真实领取均为 0。实际策略及其效果、请求条件值、SCP 或 CloudFormation 派生会话权限仍待证。原 **16:40:32.199** 截止及旧栈、VPC、对等连接和区域资源类型事实均未刷新。[此前停止回执](#t42-i4-peering-context-new-cycle-source-expired)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地封装该用户直属托管策略标识、内联策略名称和群组成员关系的定向元数据只读范围，为后续锁定确切策略对象及其版本提供依据。实际新增读取、策略正文、权限模拟和云端变更另审。

<a id="t42-i4-peering-user-metadata-scope"></a>

#### T4.2 I4 指定用户直属策略与群组成员关系元数据只读范围（2026-11-25，温尼伯）

- **预期与实际目标** 固定 `techlong-sandbox-user` 对应的 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`（用户 ID `AIDAV3GNMXTZEO7SHLC2X`）。以获批上下文键实际回执、对应清单和本机 IAM 服务及分页模型为依据。实际仅做本地封装和合成验证。旧栈、VPC、对等连接和区域处理器事实保留原 **16:40:32.199** 到期。[上下文键回执](#t42-i4-peering-context-read-result) · [待批清单](../outputs/t42-i4-peering-user-metadata-scope/user-metadata-read.review.json)

| 顺序及请求 | 准确目标 | 仅保留 |
|---|---|---|
| 1 · `GetCallerIdentity` | `ca-central-1` 区域 STS，空输入 | 账号、IAM 用户 ARN、用户 ID |
| 2 · `ListAttachedUserPolicies` | IAM 全局端点，`UserName=techlong-sandbox-dev`，`MaxItems=100` | 直属托管策略名称与 ARN |
| 3 · `ListUserPolicies` | IAM 全局端点，同一用户名与 `MaxItems` | 直属内联策略名称 |
| 4 · `ListGroupsForUser` | IAM 全局端点，同一用户名与 `MaxItems` | 群组名称、ARN、稳定 ID |

- **待批边界** 账号、ARN、用户 ID 全部吻合后才执行三项 IAM 读取。IAM 使用 `us-east-1` 签名，每列表只读一页，省略 `Marker` 和 `PathPrefix`。只接受显式结果数组。`IsTruncated` 省略或为 `false` 时可接受，截断、出现续页标记、外部归属、身份或路径异常即停止。三个列表各自保留观察时点。策略版本、策略正文、群组策略、其他主体、权限模拟和云端变更均不在清单范围。

- **完成项、证据与范围核对** 四份准确请求及本机执行入口均已固定摘要。断网复验中 6 个可分类样本和 17 个拒绝样本通过，含三个显式空页、同名不同归属的托管策略、截断、续页、外部归属及冲突 ID。上下文键读取的旧批准摘要在本轮预检前被拒。实际 AWS、凭据读取、IAM、联网、策略正文、模拟、写入、数据库连接、发布、恢复、安装和真实领取均为 0。[离线证据](../outputs/t42-i4-peering-user-metadata-scope/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-user-metadata-scope/user-metadata-read.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是取得对此清单 SHA-256 `5f3219e6b1cc0e64b1fe0f430d082a671c06d8d675a789f76e224c435ce06126` 的批准。获批后只预检一次固定缓存，覆盖完整五分钟才开窗，最多按上述顺序各读取一次。实际元数据、确切策略版本及内容、派生会话权限、私网均待证。额外读取和实际云端变更另审。

<a id="t42-i4-peering-user-metadata-source-expired"></a>

#### T4.2 I4 用户策略与群组元数据只读预检停止（2026-11-25，温尼伯）

- **预期与实际目标** 用户批准 SHA-256 `5f3219e6b1cc0e64b1fe0f430d082a671c06d8d675a789f76e224c435ce06126`，预期在固定身份吻合后，对 `techlong-sandbox-dev` 各读取一次直属托管策略、内联策略名称和群组成员关系。实际于 **17:17:03.418** 记录本机预检，只读一次 `techlong-sandbox-user` 登录缓存，确认 `EXPIRED_AT_PRECHECK`。**17:17:03.422** 封存 `STOPPED`。窗口起止和实际观察均为空。[获批清单](../outputs/t42-i4-peering-user-metadata-scope/user-metadata-read.review.json) · [预检记录](../outputs/t42-i4-peering-user-metadata-scope/read-precheck.intent.json) · [停止回执](../outputs/t42-i4-peering-user-metadata-scope/read-result.json)

- **范围核对与新清单** STS、IAM、其他 AWS、刷新、重试、续页、策略正文、权限模拟、写入、发布、恢复、数据库连接、安装和真实领取均为 0。停止回执 SHA-256 `26c39fdaec5145b1427197107b3feceae23de5e880bd4cdbe52a7496a0983c58`，原单次预检位置和原事实到期时间保留。已在独立目录复验同范围新清单，6 个可分类和 17 个拒绝样本通过，旧摘要在任何预检前被拒。新位置尚未执行。[新清单](../outputs/t42-i4-peering-user-metadata-scope-b/user-metadata-read.review.json) · [断网证据](../outputs/t42-i4-peering-user-metadata-scope-b/offline.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。三类实际元数据及有效权限仍待证。唯一下一步是用户刷新 `techlong-sandbox-user` 登录并批准新清单 SHA-256 `e806a13740c9b92a4e0c580538ec19ea73112220bbc27ef20562c5174cb1f7e8`，可在同一条消息确认。获批后仅预检一次固定缓存，覆盖完整五分钟才开窗。身份吻合后按原顺序读取三类元数据，每类一次、每份列表一页。其他读取、权限模拟和云端变更另审。

<a id="t42-i4-peering-user-metadata-result"></a>

#### T4.2 I4 指定用户策略与群组元数据获批只读回执（2026-11-25，温尼伯）

- **预期与实际目标** 用户确认刷新 `techlong-sandbox-user` 并批准 SHA-256 `e806a13740c9b92a4e0c580538ec19ea73112220bbc27ef20562c5174cb1f7e8`。区域 STS 核对账号 `402010193138`、IAM 用户 ARN 和用户 ID，三项均与清单相符。仅经 IAM 全局端点读取 `UserName=techlong-sandbox-dev` 的三份列表，`MaxItems=100`，每项完整一页。[获批清单](../outputs/t42-i4-peering-user-metadata-scope-b/user-metadata-read.review.json)

| 对象 | 本次实测结果 |
|---|---|
| 直属托管策略 | 1 项 `AWSBillingReadOnlyAccess`，ARN `arn:aws:iam::aws:policy/AWSBillingReadOnlyAccess` |
| 直属内联策略 | 0 项，`PolicyNames` 显式空数组 |
| 群组成员关系 | 1 个 `Administrators`，ARN `arn:aws:iam::402010193138:group/Administrators`，稳定 ID `AGPAV3GNMXTZLTAIGGXLD` |

- **完成项、时限和证据** 本机固定缓存预检一次并覆盖完整五分钟。温尼伯 **17:19:19.010** 开窗，截止 **17:24:19.010**，于 **17:19:24.155** 封存。STS 1 次、IAM 3 次，各自尝试和核验成功均为 1 次。三份列表分别在窗口中核验。结果 SHA-256 `8ebba20b6d3bf839d5158152cf44d119136547fef208c4de425175d3edea8eae`。[开窗记录](../outputs/t42-i4-peering-user-metadata-scope-b/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-user-metadata-scope-b/read-events.ndjson) · [实际回执](../outputs/t42-i4-peering-user-metadata-scope-b/read-result.json)

- **范围核对** 本次单次位置已使用。群组策略、其他 IAM 列表、策略正文、版本、模拟、执行者刷新、重试、续页、EC2、云端写入、IAM 变更、数据库连接、发布、恢复、安装和真实领取均为 0。群组成员关系只提供归属，群组实际授予权限、策略版本及 CloudFormation 派生会话权限仍待证。旧环境事实的 **16:40:32.199** 到期保持原值。[此前停止回执](#t42-i4-peering-user-metadata-source-expired)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地封装已观察的 `Administrators` 群组直属托管策略标识和内联策略名称的定向元数据只读范围，固定账号、群组 ARN 和稳定 ID。避免扩展至群组成员名单或其他群组。新增读取、策略正文、权限模拟和云端变更均另审。

<a id="t42-i4-peering-group-policy-scope"></a>

#### T4.2 I4 指定群组托管与内联策略元数据只读范围（2026-11-25，温尼伯）

- **预期与实际目标** 以最近用户元数据回执固定 `Administrators`，账号 `402010193138`、ARN `arn:aws:iam::402010193138:group/Administrators`、稳定 ID `AGPAV3GNMXTZLTAIGGXLD`。固定 Source 为 `techlong-sandbox-user` 对应的 `techlong-sandbox-dev`。本轮只用本机服务模型、分页模型、既有回执及合成输入。旧平台栈、VPC、对等连接与区域处理器事实仍按原 **16:40:32.199** 到期。[用户元数据回执](#t42-i4-peering-user-metadata-result) · [待批清单](../outputs/t42-i4-peering-group-policy-scope/group-policy-read.review.json)

| 顺序及请求 | 准确目标及只保留的字段 |
|---|---|
| 1 · `GetCallerIdentity` | `ca-central-1` 区域 STS。核对账号、IAM 用户 ARN、用户 ID。 |
| 2 · `ListGroupsForUser` | IAM 全局端点，`UserName=techlong-sandbox-dev`，`MaxItems=100`。只接受并保留上述唯一群组的名称、ARN、稳定 ID。 |
| 3 · `ListAttachedGroupPolicies` | IAM 全局端点，`GroupName=Administrators`，`MaxItems=100`。只保留托管策略名称和 ARN。 |
| 4 · `ListGroupPolicies` | 同一群组与 `MaxItems`。只保留内联策略名称。 |

- **绑定和停止边界** 两项策略请求只接受群组名称，响应不回显群组 ARN 或 ID。先以该用户的单页关系复核准确群组，名称、归属、路径、ARN 或稳定 ID 漂移、移除或新增关系即停止。使用 IAM `us-east-1` 签名，各列表一页，每项一次，省略 `Marker` 和 `PathPrefix`。只接受显式数组，`IsTruncated` 省略或为 `false`，截断或续页标记均停止。顺序观察分别记时，群组策略列表的实际观察仍需独立记录。清单排除 `GetGroup`、群组成员名单、其他群组、策略版本或正文、权限模拟和写入。

- **完成项与范围核对** 固定四份准确请求及执行入口，复用已锁定的分页投影。离线复验中 5 个可分类样本与 19 个拒绝样本均通过，含同名但 ID 变动、额外关系、缺少关系、截断和归属异常。上次用户元数据批准摘要在任何预检前被拒。AWS、凭据读取、联网、IAM、云写、策略模拟、数据库连接、发布、恢复、安装和真实领取均为 0。[断网证据](../outputs/t42-i4-peering-group-policy-scope/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-group-policy-scope/group-policy-read.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。实际群组策略元数据、策略版本和内容、派生会话权限及私网仍待证。唯一下一步是批准 SHA-256 `93e7d03a1cd13d62117c373bfb7ba465c386bb9b0d872515acbbed095bf88219` 的群组元数据只读清单。获批后只预检一次固定登录缓存，覆盖完整五分钟才开窗。其他查询、正文、模拟和云端变更另审。

<a id="t42-i4-peering-group-policy-source-expired"></a>

#### T4.2 I4 群组策略元数据只读预检停止（2026-11-25，温尼伯）

- **预期与实际目标** 用户批准 SHA-256 `93e7d03a1cd13d62117c373bfb7ba465c386bb9b0d872515acbbed095bf88219`。预期核对区域 STS 身份，再对 `techlong-sandbox-dev` 复核 `Administrators` ARN 与稳定 ID，吻合后各读取一次该群组托管及内联策略列表。实际温尼伯 **17:51:11.832** 记录预检，读取固定登录缓存一次并确认 `EXPIRED_AT_PRECHECK`，**17:51:11.835** 封存 `STOPPED`。窗口起止与实际观察均为空。[获批清单](../outputs/t42-i4-peering-group-policy-scope/group-policy-read.review.json) · [预检记录](../outputs/t42-i4-peering-group-policy-scope/read-precheck.intent.json) · [实际停止回执](../outputs/t42-i4-peering-group-policy-scope/read-result.json)

- **范围核对与新清单** STS、IAM、其他 AWS、执行者刷新、重试、续页、策略正文、权限模拟、写入、数据库连接、发布、恢复、安装和真实领取均为 0。停止回执 SHA-256 `be34e61fe66693496c85171ece9b6399fd4df6318dd60162707ab81284d51d53`，保留此次已用预检位置、旧观察和旧到期。独立目录已复验同范围新清单，5 个可分类与 19 个拒绝样本通过，旧批准在新入口的凭据预检前被拒，新位置未执行。[新清单](../outputs/t42-i4-peering-group-policy-scope-b/group-policy-read.review.json) · [离线证据](../outputs/t42-i4-peering-group-policy-scope-b/offline.verified.json)

- **剩余项与唯一下一步** T4.2 保持**进行中**。实际群组策略元数据、确切版本和内容、有效权限及私网仍待证。唯一下一步是用户刷新 `techlong-sandbox-user` 登录并批准新清单 SHA-256 `e3c9492679c01e9486fbac33d751fb4c24b7096efbc7171e6b292510166cf230`，可在同一条消息确认。获批仅预检一次固定缓存，覆盖完整五分钟才开窗，仍只按原顺序各读取一次。其他查询和云端变更另审。

<a id="t42-i4-peering-group-policy-result"></a>

#### T4.2 I4 指定群组策略元数据获批只读回执（2026-11-25，温尼伯）

- **预期与实际目标** 用户确认刷新 `techlong-sandbox-user` 并批准同范围新清单 SHA-256 `e3c9492679c01e9486fbac33d751fb4c24b7096efbc7171e6b292510166cf230`。区域 STS 核对账号 `402010193138`、IAM 用户 ARN 和用户 ID，三项均吻合。IAM 复核 `techlong-sandbox-dev` 恰有 `Administrators` 一个群组，ARN `arn:aws:iam::402010193138:group/Administrators` 和稳定 ID `AGPAV3GNMXTZLTAIGGXLD` 均与先前回执相符。仅对该群组读取两份策略元数据列表，各完整一页。[获批新清单](../outputs/t42-i4-peering-group-policy-scope-b/group-policy-read.review.json)

| 关联来源 | 本次及既有已核验元数据 |
|---|---|
| `Administrators` 托管策略 | 本次 1 项 `AdministratorAccess`，ARN `arn:aws:iam::aws:policy/AdministratorAccess` |
| `Administrators` 内联策略 | 本次 0 项，`PolicyNames` 显式空数组 |
| `techlong-sandbox-dev` 直属托管策略 | 既有 1 项 `AWSBillingReadOnlyAccess`，ARN `arn:aws:iam::aws:policy/AWSBillingReadOnlyAccess` |

- **完成项、窗口和证据** 固定本机缓存预检一次并覆盖完整五分钟。温尼伯 **18:10:36.372** 开窗，截止 **18:15:36.372**，于 **18:10:41.524** 封存。STS 1 次、IAM 3 次，各项尝试及核验成功均为 1 次。结果 SHA-256 `87cf217aa384e644bac84888cae0dcca840cac80f132a8f6f0dbf54fbb6f705a`。[开窗记录](../outputs/t42-i4-peering-group-policy-scope-b/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-group-policy-scope-b/read-events.ndjson) · [实际回执](../outputs/t42-i4-peering-group-policy-scope-b/read-result.json)

- **范围核对** 单次位置已使用。`GetGroup`、群组成员名单、其他群组、策略版本、策略正文、模拟、重试、续页、执行者刷新、EC2、写入、IAM 变更、数据库连接、发布、恢复、安装和真实领取均为 0。观察到的关联支持锁定策略对象。默认版本、策略内容、SCP 与派生 CloudFormation 会话的有效权限仍待证。旧事实的 **16:40:32.199** 到期保持原值。[既有用户回执](#t42-i4-peering-user-metadata-result) · [此前停止回执](#t42-i4-peering-group-policy-source-expired)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地封装 `AdministratorAccess` 和 `AWSBillingReadOnlyAccess` 两个准确 AWS 托管策略 ARN 的默认版本及对应版本正文定向只读范围。新增读取另审，实际权限和私网仍待验证。

<a id="t42-i4-peering-managed-policy-scope"></a>

#### T4.2 I4 指定 AWS 托管策略默认版本及正文只读范围（2026-11-25，温尼伯）

- **预期与实际目标** 固定 `techlong-sandbox-user` 对应的 `techlong-sandbox-dev`，并以用户、群组实际去敏回执固定两个唯一 AWS 托管策略 ARN。群组关联 `arn:aws:iam::aws:policy/AdministratorAccess`，用户直属关联 `arn:aws:iam::aws:policy/AWSBillingReadOnlyAccess`。本轮仅用本机服务和分页模型、已封存回执及合成输入，旧栈、VPC、对等连接和区域处理器事实保留原 **16:40:32.199** 到期。[用户回执](#t42-i4-peering-user-metadata-result) · [群组回执](#t42-i4-peering-group-policy-result) · [待批清单](../outputs/t42-i4-peering-managed-policy-scope/managed-policy-read.review.json)

| 顺序及调用 | 请求绑定 |
|---|---|
| 1 · `GetCallerIdentity` | `ca-central-1` 区域 STS，空输入。账号、ARN、用户 ID 三项须吻合。 |
| 2、3 · `GetPolicy` → `GetPolicyVersion` | 固定 `AdministratorAccess` 完整 ARN，第二项仅用第 2 步返回并核验的 `DefaultVersionId`。 |
| 4、5 · `GetPolicy` → `GetPolicyVersion` | 固定 `AWSBillingReadOnlyAccess` 完整 ARN，第二项仅用第 4 步返回并核验的 `DefaultVersionId`。 |

- **待批读取边界** IAM 使用全局端点与 `us-east-1` 签名。`GetPolicy` 核对 ARN、名称、路径和稳定 ID 格式。版本响应必须匹配准确 `VersionId`，且 `IsDefaultVersion=true`。两类 IAM 接口均无分页，遇到续页标记、ARN／版本漂移、正文格式异常或请求失败即停止。只保留准确请求、策略 ID、匹配版本、分别观察的时间及对应正文。正文按保留数组次序、排序对象键的 JSON 计算 SHA-256。实际拼入的版本号及请求摘要按次记证。范围排除其他策略和版本、关联复查、模拟、云端写入和安装。

- **完成项与范围核对** 五个请求步骤、两项条件版本读取、执行入口和本机模型均已锁定。离线复验 7 个可分类样本、14 个拒绝样本通过，含对象／JSON 字符串／URL 编码、两份策略版本绑定、错 ARN、非默认版本和异常正文。旧群组读取摘要在预检前被拒。本轮 AWS、凭据读取、IAM、联网、正文实读、模拟、写入、发布、恢复、数据库连接、安装和真实领取均为 0。[断网证据](../outputs/t42-i4-peering-managed-policy-scope/offline.verified.json) · [复验入口](../outputs/t42-i4-peering-managed-policy-scope/managed-policy-read.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是批准 SHA-256 `3eb8e94bd602db27ac86412cd0d6512baf0f371fe2227cee12fb173d9d9ba2cb` 的默认版本及正文只读清单。获批后只预检一次固定登录缓存，覆盖完整五分钟才开窗。实际两份策略版本和内容、组织及派生会话层的限制、有效权限和私网仍待证。其他读取和云端变更另审。

<a id="t42-i4-peering-managed-policy-result"></a>

#### T4.2 I4 指定 AWS 托管策略默认版本及正文获批只读回执（2026-11-25，温尼伯）

- **预期与实际目标** 用户批准 SHA-256 `3eb8e94bd602db27ac86412cd0d6512baf0f371fe2227cee12fb173d9d9ba2cb`。固定缓存预检一次且覆盖五分钟。区域 STS 账号、IAM 用户 ARN 和用户 ID 均与 `techlong-sandbox-user` 清单吻合。仅在 IAM 全局端点对两个准确 AWS 托管策略 ARN 各读一次 `GetPolicy`，再用实际 `DefaultVersionId` 各读一次 `GetPolicyVersion`。两份正文的版本均匹配并返回 `IsDefaultVersion=true`。[获批清单](../outputs/t42-i4-peering-managed-policy-scope/managed-policy-read.review.json)

| AWS 托管策略 | 稳定策略 ID | 默认版本 | 规范 JSON SHA-256 |
|---|---|---|---|
| `arn:aws:iam::aws:policy/AdministratorAccess` | `ANPAIWMBCKSKIEE64ZLYK` | `v1` | `113496d8f8dd96a266c613bbe29e56385781f6c9323dab4dc33b9b64e27750e8` |
| `arn:aws:iam::aws:policy/AWSBillingReadOnlyAccess` | `ANPAZKAPJZG4LJ3OSZ5SX` | `v30` | `4dd54f38c2e00a10b13948d31ebc8d376874f81a504ed1d13cb873e4488afc8a` |

- **完成项、窗口和证据** 温尼伯 **18:17:58.306** 开窗，截止 **18:22:58.306**，**18:18:04.912** 封存。STS 1 次，IAM 4 次，五步尝试和核验均通过。`AdministratorAccess v1` 的正文包含一项 `Allow` 声明，`Action` 和 `Resource` 均为 `*`。保留两份精确正文与各自实际请求摘要。结果 SHA-256 `95272d9b6f131a697d6f67e9352d0a6bc2bc28351460f3e89fa57501ab4b1dd9`。[开窗记录](../outputs/t42-i4-peering-managed-policy-scope/read-attempt.intent.json) · [执行事件](../outputs/t42-i4-peering-managed-policy-scope/read-events.ndjson) · [实际回执及策略正文](../outputs/t42-i4-peering-managed-policy-scope/read-result.json)

- **范围核对** 单次位置已使用。其他策略、版本、关联复查、模拟、重试、续页、刷新、EC2、其他服务读取、写入、IAM 变更、数据库连接、发布、恢复、安装和真实领取均为 0。所见正文是身份策略层证据。组织限制、请求时条件和 CloudFormation 派生会话决定实际有效权限，仍待核对。旧栈、VPC、连接和处理器事实的 **16:40:32.199** 到期保持原值。

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地逐项对照候选 CloudFormation 操作者动作、区域处理器声明及独立回读动作与两份已观察策略，登记准确资源、请求条件和派生会话的权限缺证。新增读取、模拟、云端变更及安装均另审。

<a id="t42-i4-peering-permission-matrix"></a>

#### T4.2 I4 候选操作与身份策略的本地权限对照（2026-11-25，温尼伯）

- **预期与实际目标** 固定候选写入调用者 `techlong-sandbox-dev` 及历史关联的 `AdministratorAccess v1`、`AWSBillingReadOnlyAccess v30`。对照平台现有栈 `techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7` 的单一新增 `FirstOpenCellVpcPeeringConnection`。请求方 `vpc-011dab69fff93972b`、接受方 `vpc-0136b6ba92a72cbf9`，账号 `402010193138`、区域 `ca-central-1`。只用原始回执、候选、本机服务模型和历史候选变更集实现参考。实际变更集 ARN、`pcx-*` 和派生会话标识均为空。[两份策略正文回执](#t42-i4-peering-managed-policy-result) · [完整权限对照](../outputs/t42-i4-peering-permission-matrix/permission-matrix.verified.json)

| 核对范围 | 记录行 | 准确请求对象及未证边界 |
|---|---:|---|
| CloudFormation 操作人 | 8 | 固定身份、平台栈完整 ARN、原模板及物理绑定、现有变更集。拟用标准 `UPDATE`，仅一项 `Add`。返还的变更集 ARN 和实际令牌待证，创建与执行分别授权，保持省略 `RoleARN`。 |
| 区域处理器声明 | 10 | 完整保留 `create/read/delete` 的声明。创建锁定两 VPC，接受、回读和托管回退绑定实际新连接。标签传播及调用方式仍待证。候选未配置 DNS 选项和对端角色，`ModifyVpcPeeringConnectionOptions` 与 `sts:AssumeRole` 在本单的实际执行分支仍待证。 |
| 独立回读 | 7 | 观察者的准确身份尚未选定。仅按平台栈、实际变更集、准确逻辑资源读取，再用该资源实际返回的连接 ID 核对连接归属和状态。 |
| 到期事实的后续核验 | 2 | 两座准确 VPC 和这一对连接的定向选择器已登记。现场重新核验须另定范围。 |

- **身份策略对照与缺证** 27 行覆盖 17 个不同动作。`AdministratorAccess v1` 的无条件 `Allow`、`Action=*`、`Resource=*` 在已读取正文中匹配全部动作，`AWSBillingReadOnlyAccess v30` 匹配 0 项。STS `GetCallerIdentity` 本身不要求相应授权，成功只用于身份核对。参数、过滤器、账号和区域属于 API 请求边界。当前本机模型不足以确认各动作的 IAM 资源类型、条件键及依赖动作。历史用户权限边界未返回、上下文键数组为空。组织限制、请求上下文、标签与资源关系，以及实际 CloudFormation 派生临时会话的有效权限均未证。托管回退只涉及获批后的新连接，当前无手动删除或角色传递动作。

- **完成项与范围核对** 14 项来源摘要、两份已观察正文摘要、区域处理器声明和 27 行请求字段均已复算或断网核对。证据 SHA-256 `bbbdbc9be13785b61baf6574a1328d7bda6dd17cf42316865bedcd4998d34c91`。联网、AWS、凭据读取、IAM 查询、模拟、写入、IAM 变更、发布、恢复、数据库连接、安装和真实领取均为 0。旧栈、VPC、连接和处理器事实的原 **16:40:32.199** 到期保持原值。[离线复验入口](../outputs/t42-i4-peering-permission-matrix/verify-permission-matrix.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是只针对这 17 个动作核对 AWS 官方公开服务授权参考，确定支持的资源类型、条件键及依赖动作，保持策略正文证据与实际有效权限分开记录。AWS 账户查询、模拟、实际现场事实刷新、变更集和安装均另审。

<a id="t42-i4-peering-service-authorization-reference"></a>

#### T4.2 I4 候选动作官方服务授权参考核对（2026-11-25，温尼伯）

- **预期与实际目标** 针对既有 17 个不同动作，核对 AWS 公开服务授权参考的动作行、资源类型表和 API 操作映射。保留必需与可选资源的标记，按具体动作和资源行记录支持的条件键。API 额外授权映射包含可能分支，实际请求上下文和下游派生会话仍需独立证据。[既有权限对照](#t42-i4-peering-permission-matrix) · [AWS 表格解释](https://docs.aws.amazon.com/service-authorization/latest/reference/reference_policies_actions-resources-contextkeys.html) · [逐项证据](../outputs/t42-i4-peering-service-authorization-reference/service-authorization.verified.json)

- **CloudFormation 八项** 八个动作均列 `stack`，`DescribeStacks` 为可选栈资源，本单请求仍传准确原栈 ARN。变更集相关动作的实际请求固定变更集名称或回包 ARN，IAM 资源仍使用栈，适用时另核 `cloudformation:ChangeSetName`。官方操作映射为 `CreateChangeSet` 列出 `TagResource`、`UntagResource` 和 `iam:PassRole`，为 `ExecuteChangeSet` 列出两项标签授权。实际标签检查仍待证。候选保持省略 `RoleARN`，执行前须复核栈未关联角色。`DescribeStacks` 的无 `StackName` 分支有 `ListStacks` 依赖，本单准确栈请求排除该分支。[CloudFormation 授权参考](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudformation.html) · [创建变更集 API](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html) · [描述栈 API](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeStacks.html)

- **EC2 七项** 创建需要请求方 VPC 与对等连接两类授权资源，接受需要接受方 VPC 与对等连接。对等角色条件 `ec2:RequesterVpc`、`ec2:AccepterVpc` 可用 ARN 值，尚未分配连接 ID。删除及选项变更要求对等连接资源。创建时传标签才触发附加 `ec2:CreateTags` 授权，本单实际标签传播和执行分支仍待证。`DescribeVpcs` 与 `DescribeVpcPeeringConnections` 的 IAM `Resource` 均为 `*`，以 `ec2:Region` 和准确 API 参数分别约束区域与请求对象，不使用账号枚举。连接选项及独立删除仍在候选之外。[EC2 授权参考](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ec2.html) · [VPC 对等 IAM 指南](https://docs.aws.amazon.com/vpc/latest/peering/security-iam.html) · [创建时标签授权](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/supported-iam-actions-tagging.html)

- **STS 两项** `GetCallerIdentity` 只核对实际身份且无需策略许可。`AssumeRole` 支持必需 IAM `role` 资源，并在 API 映射中列出视输入而定的 `SetContext`、`SetSourceIdentity` 和 `TagSession`。本单无对端角色 ARN，区域处理器是否进入该分支仍待证。若未来出现明确角色目标，信任策略及会话条件须另核。[STS 授权参考](https://docs.aws.amazon.com/service-authorization/latest/reference/list_sts.html) · [GetCallerIdentity API](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetCallerIdentity.html) · [AssumeRole API](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html)

- **完成项与范围核对** 逐项记录 17 个动作，复算既有权限对照摘要并核验清单覆盖。公开资料投影 SHA-256 `c59aa005f4c6c4b92a50f7e5910ba42711c78fa1449a46f60bebf31b899e7820`。AWS 账户 API、凭据读取、IAM 查询或变更、模拟、云写、发布、恢复、数据库连接、安装和真实领取均为 0。结果支持区分文档列出的权限与实际派生会话，未刷新旧栈、VPC、连接及处理器事实，原 **16:40:32.199** 到期保持原值。[逐项记录及来源](../outputs/t42-i4-peering-service-authorization-reference/service-authorization.verified.json) · [本地复验入口](../outputs/t42-i4-peering-service-authorization-reference/verify-service-authorization.mjs)

- **剩余项与唯一下一步** T4.2 保持**进行中**。唯一下一步是在本地封装 I4 写入前的最小到期事实刷新只读范围，只针对准确平台栈及 `RoleARN`、两座已绑定 VPC、这对 VPC 的连接和相关区域处理器指纹。实际现场读取、模拟、变更集创建与执行、安装均各自另审。实际有效权限和私网仍待证。

<a id="t42-i4-peering-facts-refresh-scope"></a>

#### T4.2 I4 写入前最小事实刷新只读清单（2026-11-25，温尼伯）

- **预期与实际目标** 为 I4 单资源对等连接候选封装独立的新事实读取。实际只使用已封存本地去敏证据、区域服务模型与合成响应。固定 `techlong-sandbox-user` 对应的账号 `402010193138`、区域 `ca-central-1`、IAM 用户 ARN 和用户 ID。旧事实的温尼伯 **16:40:32.199** 到期保持原值，七项历史材料仅作为范围、预期和来源对照。新清单 SHA-256 `a7a3c0c4997f38e63b07eecda9e63b01412c5f37ddbf61bd33443c040649238c`，待批准。[待批清单](../outputs/t42-i4-peering-facts-refresh/facts-refresh.review.json)

| 顺序 | 固定请求 | 继续条件 |
|---|---|---|
| 1 | 区域 STS `GetCallerIdentity` | 账号、用户 ARN 和用户 ID 均与清单吻合。 |
| 2 | `DescribeStacks`，只传完整原平台栈 ARN | 单条完整结果。栈 ID、名称、`UPDATE_COMPLETE` 和最近更新时间匹配，`RoleARN` 字段缺失。 |
| 3 | `DescribeVpcs`，同时指定 `vpc-011dab69fff93972b` 和 `vpc-0136b6ba92a72cbf9` | 只返回这两座可用 VPC，账号归属、主 CIDR `172.31.0.0/16` 和 `10.88.0.0/16` 及原 IPv4／IPv6 关联投影一致。 |
| 4 | `DescribeVpcPeeringConnections`，只筛选同一对 VPC 双方向和全部状态，`MaxResults=5` | 仅接受无续页的完整空页。任何匹配连接或意外结果均停止当前新增连接候选。 |
| 5 | `DescribeType`，仅区域默认公开原生 `AWS::EC2::VPCPeeringConnection` | ARN、原始 Schema 摘要 `5a7b3edfece977d3e46c021badbdb3fb0f86d28c6b7f4df50696987636787a4d` 和 `create/read/delete` 声明吻合。两项不适用的版本字段允许缺失。 |

- **完成项和证据** 复算历史证据与工具模型摘要，锁定五份请求、执行入口及响应校验。断网通过 50 项响应样例、9 项顺序和窗口样例。旧批准摘要在缓存预检前被拒，无执行意图或实际回执。离线证据 SHA-256 `17e795d2e8cc9ecae9bd1a4c3f919076899a02927ea5745007155f343a7839e7`。[离线证据](../outputs/t42-i4-peering-facts-refresh/offline.verified.json) · [本地复验入口](../outputs/t42-i4-peering-facts-refresh/refresh-read.mjs)

- **范围核对** 实际凭据读取、网络、AWS、IAM、模拟、写入、发布、恢复、真实数据库连接、安装和真实领取均为 0。未来明确批准后，只预检固定登录缓存一次。缓存须覆盖完整五分钟，窗口内依序最多尝试五次。每项一次、一页，无重试、翻页或自动刷新。请求失败、响应异常、漂移或超时即停止，记录各项实际响应时刻和去敏投影，部分结果不能作为整轮刷新。栈参数、输出、标签、Schema 正文和凭据不落盘。

- **剩余项与唯一下一步** T4.2 仍为**进行中**。唯一下一步是批准本次五项定向只读清单 SHA-256 `a7a3c0c4997f38e63b07eecda9e63b01412c5f37ddbf61bd33443c040649238c`。获批后的实际读取仍受该清单限制。生效权限和派生会话、变更集创建与执行、实际连接与私网以及安装分别待证或另审。

<a id="t42-i4-peering-facts-refresh-source-expired"></a>

#### T4.2 I4 五项定向只读在固定登录预检停止（2026-11-25，温尼伯）

- **预期与实际目标** 用户批准清单 SHA-256 `a7a3c0c4997f38e63b07eecda9e63b01412c5f37ddbf61bd33443c040649238c`，范围为 `ca-central-1` 固定身份、原平台栈及 `RoleARN`、两座 VPC、精确对等连接范围及默认区域资源类型。实际止于本机 `techlong-sandbox-user` 固定登录缓存的一次预检。温尼伯 **19:10:30.446** 登记预检，确认 `EXPIRED_AT_PRECHECK`，**19:10:30.450** 封存 `STOPPED`。未开窗，窗口起止为空，未产生云调用意图。[原清单](#t42-i4-peering-facts-refresh-scope) · [预检记录](../outputs/t42-i4-peering-facts-refresh/read-precheck.intent.json) · [停止回执](../outputs/t42-i4-peering-facts-refresh/read-result.json)

- **证据与范围核对** 停止回执 SHA-256 `b6b6d83229911994b4ad81e63a77cbdfa08e388f244c789a3c157f3f4b11dde9`，原一次预检位置已用。AWS 请求、返回、核验均为 0，登录刷新、重试、续页、IAM、模拟、云写、数据库连接、发布、恢复、安装和真实领取均为 0。旧事实的温尼伯 **16:40:32.199** 到期保持原值，五项现场事实未刷新。[执行事件](../outputs/t42-i4-peering-facts-refresh/read-events.ndjson)

- **新清单离线封装** 在独立目录封存同范围的未批准清单 SHA-256 `5a764ac8d594174016b5bde90d5256620bbf48e99e47f366b107b26f569d9362`。五份请求逐字节一致，代码摘要、目标、停止条件和五分钟上限一致。59 项断网测试通过，旧批准在新目录的缓存预检前被拒。新清单的凭据读取、云调用和执行意图均为 0。[新待批清单](../outputs/t42-i4-peering-facts-refresh-b/facts-refresh.review.json) · [断网证据](../outputs/t42-i4-peering-facts-refresh-b/offline.verified.json)

- **剩余项与唯一下一步** T4.2 仍为**进行中**。用户刷新 `techlong-sandbox-user` 登录并批准新清单 SHA-256 `5a764ac8d594174016b5bde90d5256620bbf48e99e47f366b107b26f569d9362`，可在同一条消息中确认。获批后才预检一次新缓存并按原五项范围执行。实际有效权限、变更集创建与执行、私网验收及安装仍待证或另审。

<a id="t42-i4-peering-facts-refresh-result"></a>

#### T4.2 I4 五项定向事实刷新获批回执（2026-11-25，温尼伯）

- **预期与实际目标** 用户确认刷新 `techlong-sandbox-user` 登录并批准新清单 SHA-256 `5a764ac8d594174016b5bde90d5256620bbf48e99e47f366b107b26f569d9362`。只使用固定本机缓存一次，确认覆盖完整五分钟。在 `ca-central-1` 实际按清单执行五项，每项尝试、返回及核验均为 1 次。温尼伯 **19:14:10.833** 开窗，窗口截止 **19:19:10.833**，于 **19:14:18.404** 封存 `SCOPED_FACTS_REFRESHED`。[获批清单](../outputs/t42-i4-peering-facts-refresh-b/facts-refresh.review.json) · [预检记录](../outputs/t42-i4-peering-facts-refresh-b/read-precheck.intent.json) · [开窗记录](../outputs/t42-i4-peering-facts-refresh-b/read-attempt.intent.json)

| 请求 | 观察时刻（温尼伯） | 核验结果 |
|---|---|---|
| 区域 STS `GetCallerIdentity` | 19:14:12.148 | 账号 `402010193138`、固定 IAM 用户 ARN 和用户 ID 完全匹配。 |
| `DescribeStacks` | 19:14:13.502 | 原平台栈完整 ARN、`UPDATE_COMPLETE`、原最近更新时间均匹配。`RoleARN` 字段缺失。 |
| `DescribeVpcs` | 19:14:15.260 | 仅返回指定平台与 Cell 两座 VPC。账号、`available`、主 CIDR 和 IPv4／IPv6 关联投影匹配。 |
| `DescribeVpcPeeringConnections` | 19:14:17.108 | 仅核对指定 VPC 对的双方向和全部状态。返回完整空页，`matchedCount=0`，连接 ID 为空。 |
| `DescribeType` | 19:14:18.403 | 默认区域公开原生类型 ARN、原始 Schema SHA-256 `5a7b3edfece977d3e46c021badbdb3fb0f86d28c6b7f4df50696987636787a4d` 和 `create/read/delete` 声明匹配。两项不适用版本字段缺失。 |

- **完成项、证据和范围核对** 复算回执摘要及 15 条事件，逐项确认尝试、返回和核验顺序，且均在窗口内。结果 SHA-256 `1bba592f99368995153f21e24756e261415c52900eaa36defd3daeeeaf575d43`，已使用本次单次位置。执行者登录刷新、重试、续页、IAM 查询或变更、模拟、云端写入、发布、恢复、数据库连接、安装及真实领取均为 0。保留[前次停止回执](#t42-i4-peering-facts-refresh-source-expired)和原事实的温尼伯 **16:40:32.199** 到期。新事实使用表中实际观察时刻，后续按执行手册核验时效。[实际回执](../outputs/t42-i4-peering-facts-refresh-b/read-result.json) · [执行事件](../outputs/t42-i4-peering-facts-refresh-b/read-events.ndjson)

- **剩余项与唯一下一步** T4.2 仍为**进行中**。唯一下一步是在本地封装 I4 单资源候选的最小有效权限复核范围，锁定变更调用者、准确请求条件与可核资源。已见身份策略与现场元数据，组织限制、条件值、实际标签分支及 CloudFormation 派生会话有效权限仍待证。实际补读或模拟、变更集创建与执行、实际连接及私网验收、安装分别待证或另审。

<a id="t42-i4-peering-effective-permission-scope"></a>

#### T4.2 I4 单资源候选有效权限复核范围（2026-11-25，温尼伯）

- **预期与实际目标** 用已封存的 [五项现场事实](#t42-i4-peering-facts-refresh-result)、身份策略证据和 [授权参考](#t42-i4-peering-service-authorization-reference) 限定有效权限缺证。固定 `ca-central-1` 账号 `402010193138` 的 `techlong-sandbox-dev`，准确平台栈 ARN、逻辑资源 `FirstOpenCellVpcPeeringConnection` 和同账号平台／Cell 两座 VPC。栈 `RoleARN` 缺失及配对完整空页沿用实际观察时刻。候选限平台栈新增该一项连接。[本地范围](../outputs/t42-i4-peering-effective-permission-scope/effective-permission-scope.verified.json)

| 权限面 | 已锁定范围与当前缺证 |
|---|---|
| 变更调用者创建 | 首要复核 `cloudformation:CreateChangeSet`，IAM 资源为准确原栈 ARN，直接请求区域为 `ca-central-1`。原栈 `UPDATE`，省略 `RoleARN`，不使用嵌套或自动导入。准确名称、客户端令牌、完整模板及传输方式、参数保留和标签处理仍待锁。标签的额外授权分支按实际请求核对。 |
| 变更调用者执行 | `ExecuteChangeSet` 使用同一 IAM 栈资源。实际请求需要创建回执的准确变更集 ARN、独立预览仅一项 `Add`、执行令牌和单独批准。当前 ARN 为空，保留 CloudFormation 托管回退。 |
| CloudFormation 派生会话 | `CreateVpcPeeringConnection` 对应准确请求方 VPC 与新连接资源，`AcceptVpcPeeringConnection` 对应准确接受方 VPC 与同一连接资源。连接 ID、会话身份及实际标签分支待证。无对端角色和 DNS 选项，相关处理器声明分支待证。回退仅限其托管的实际资源。 |
| 已观察读与独立回读 | 两项已完成的区域 EC2 描述请求无需重复模拟。独立读者和创建后的 `pcx` 尚待绑定；按准确逻辑资源及实际回包另审。 |

- **证据边界** 既有 `AdministratorAccess v1` 身份策略中的 `Allow`、早期未见用户权限边界及空身份上下文键列表均保留为对应观察的证据。后者不含 SCP 键。若后续另审模拟，仅对准确用户、栈和已知请求条件提供辅助判断。缺失条件或适用的组织判定仍待证，RCP 与实际派生会话授权不由该模拟证明。当前没有可执行的模拟清单或云端写入批准。[IAM 模拟指南](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_testing-policies.html) · [上下文键 API](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetContextKeysForPrincipalPolicy.html)

- **完成项、证据与范围核对** 复算七份固定证据，断网拒绝十二项范围漂移或误判样例，包含错调用者、假变更集／连接 ID、假标签条件、仅按 VPC 计算处理器权限和提前标记通过。范围 SHA-256 `b11bc7f1175984241e6d3e190bf2799c8545ed5f75d15853aa02ab37d8cedd2e`。公开文档用于复核模拟边界。AWS 账户调用、凭据读取、IAM 查询或变更、模拟、云端写入、数据库连接、发布、安装和领取均为 0。原事实到期与新事实观察时刻保留。[复验入口](../outputs/t42-i4-peering-effective-permission-scope/verify-effective-permission-scope.mjs)

- **剩余项与唯一下一步** T4.2 仍为**进行中**。唯一下一步是在本地锁定 I4 单资源 `CreateChangeSet` 的准确请求和已知条件，绑定已核验平台 `Original` 的单项新增模板、名称、请求令牌、参数和标签处理，登记仍未知的实际条件。生效权限、真实查询或模拟、变更集创建与执行、私网验收及安装仍待证或另审。

<a id="t42-i4-network-install-decision"></a>

#### T4.2 I4 原独立开通任务的双栈私网核对（历史，2026-11-25，温尼伯）

下表完整保留独立任务模型下的现场事实、原来源与费用示例。子进程共享 Web 宿主，原专用任务 SG、来源和试装条件须按[现行环境试装清单](#t42-i4-consolidated-trial-approval)重新绑定。

| 项目 | 已确认什么 | 还缺什么 | 是否影响安装决定 | 证据位置 |
|---|---|---|---|---|
| 1. 改什么 | 平台 `vpc-011dab69fff93972b`（`172.31.0.0/16`）请求连接 Cell `vpc-0136b6ba92a72cbf9`（`10.88.0.0/16`）。平台栈 `techlong-sandbox-platform-hosting-v1` 管 `FirstOpenCellVpcPeeringConnection`。两栈各建专用 `FirstOpenPrivateRouteTable`：平台专用表只加 `10.88.2.0/26 → 同一 pcx`，Cell 专用表只加 `172.31.48.0/26 → 同一 pcx`。分别只关联平台 `172.31.48.0/27`、`172.31.48.32/27` 与 Cell `10.88.2.0/27`、`10.88.2.32/27`，各跨两可用区，无 IPv4／IPv6 公网默认路由。平台开通任务专用 SG 入站为零，跨 VPC 出站仅到 Cell 内部 ALB SG 的 TCP 443／8443 和获审租户 RDS SG 的 TCP 5432。Cell ALB SG 仅接收该任务 SG 的 443／8443，出站仅到现有租户任务 SG `sg-0df75af0d0661492a` 的 3000；该组只追加来自新内部 ALB SG 的 3000。Cell 租户 RDS SG 保留租户应用来源，另准开通任务 SG 的 5432；平台控制库 5432 仍为同 VPC，原 Web／Launcher 来源保留。 现场五个旧子网与三张既有路由表及关联匹配，四个候选 `/27` 无冲突，两端默认 NACL 的计划端口和 TCP 回包检查通过。两 VPC、指定对等连接空页与原生类型 Schema 均复用仍有效的 19:14 回执。 本地已以两份既有原始字节封存四段模板。P1 平台只增对等连接，P2 增平台私网、专用路由与未附着的隔离 SG，C1 增 Cell 私网／回程路由与内部入口，P3 平台 SG 仅开放到已核 Cell ALB SG 的 443／8443。两条 `/26` 指向同一个经独立回读的 `pcx`。 新增 I3／P4 本地绑定器，沿用原双库渲染，实际回读绑定后只加两条到准确 RDS SG 的 TCP 5432 出站，保留 443／8443 两条入口规则。未附着门槛仍成立。 平台与 Cell 的现场 `Original` 原始长度和 SHA-256 现均与这两份变更模板所锚定的基线一致。 | 安装顺序和请求模板已固定。实际实例、分配和 CloudFormation 物理 ACK 仍须按统一范围逐段绑定，安装后回读完整出站规则。其在正式任务上的实际挂载记在 T5。 | **模板基线已通过**。两栈保真复核完成，实例、权限与未来阶段实证仍属安装门槛。 | [对等连接候选](#t42-i4-peering-candidate) · [路由及 SG](#t42-i4-task-network-bindings) · [Cell 模板](#t42-i4-cell-private-ingress) · [AWS 对等路由](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-routing.html) · [跨 VPC SG 条件](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-security-groups.html) · [本批结果](#t42-i4-network-read-batch-result) · [分段变更与回退](../outputs/t42-i4-network-completion/stacks/stack-stages.verified.json) · [双库出站绑定](../outputs/t42-i4-network-completion/rds-binding/rds-binding.candidate.json) · [双栈保真回执](#t42-i4-network-original-recheck-result) |
| 2. 谁来改 | 固定操作者 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`，在准确归属栈上依次创建、核验和另批执行变更集。平台栈最近实读无 `RoleARN`，保持省略；由 CloudFormation 派生会话执行单对连接的创建、接受、描述、条件标签和托管回退。Cell 原栈已观察到现有关联角色 `TechlongSandboxFirstAcceptanceCellExecutionRole`，需覆盖本次专用子网／路由／SG 规则的创建、回读、撤回，以及准确 `internal` ALB、443／8443 监听器和 Trust Store 关联所需动作。独立回读须在准确对象上有只读权限。 现场核实 Cell 角色 ARN、稳定 ID、CloudFormation 信任、边界 `v1`，无附加托管策略，唯一内联策略 `FirstAcceptanceCellResourcesV1`。该策略唯一 `CreateLoadBalancer` Allow 同时限定原名称和 `internet-facing`，对 `techlong-sandbox-cell-private-v1` 的 `internal` 请求匹配数为 0。 本地按仓库旧策略编译器重建内联策略、边界及信任，三份 SHA 均与现场一致。已封存专用身份策略候选 `TechlongSandboxFirstOpenCellPrivateIngressV1`，六项 ELB 动作全在原 `v1` 边界上限内，限定准确内部 ALB 名称、协议／TLS、创建标签及归属撤回。原内联、信任和边界内容保持。 统一清单已封存准确策略名、角色、单次创建／附加、独立回读及按归属单次解除附加／删除。I3 新标准租户 RDS 需独立核准其确切角色权限，ELB 补件只增加其已列 ELB 动作。 | 真实操作待批准，沿用原 `v1` 边界和旧内联。须核验同名策略未占用、原角色与边界未漂移、旧观察器不在本窗口运行。RDS I3 另须确切授权标准实例、子网／参数组、KMS 与托管 Secret，既有 Aurora 权限仍归原资源。 | **阻塞**。现行角色仍缺内部 ALB 匹配授权；批准并回读补件及另行准确的 I3 权限后才能执行对应阶段。 | [权限复核范围](#t42-i4-peering-effective-permission-scope) · [五项现场事实](#t42-i4-peering-facts-refresh-result) · [Cell 原栈](#t42-original-stacks-read-c) · [Cell 角色合同](../lib/deployments/execution/single-tenant-cell-iam.ts#L57) · [本批结果](#t42-i4-network-read-batch-result) · [权限补件](../outputs/t42-i4-network-completion/role/role-supplement.candidate.json) · [统一审批](#t42-i4-consolidated-trial-approval) |
| 3. 影响什么 | 目标只接入专用子网／表／组，平台 Web、旧租户资源与原公网规则保留。保留旧 API Alias、买家 `buyer.sandbox.techlong.cloud` 的 CloudFront 与当前停费状态，公开路径可用性仍归已有环境。对等连接、路由及 SG 无固定小时增量；同 AZ 流量免费，同区跨 AZ 入／出各 USD 0.01/GB，同账号两侧合计约 USD 0.02/GB（例：跨 AZ 10 GB 约 USD 0.20）。若同次批准新增一台 Cell 内部 ALB 并关联一份 Trust Store，按已有官方区域费率 USD 0.02475/ALB 小时 + USD 0.00550/关联小时，730 小时约 USD 22.08；再按 USD 0.00880/LCU 小时计量，若平均 1 LCU 约 USD 28.51/月，另加传输和税。停放 ECS 不停止 ALB 计时。 现场原公开 ALB SG 端口 443／8443、原租户任务 SG 的公开 ALB 来源 3000 及两组规则计数匹配。拟用内部 ALB 名称返回 `LoadBalancerNotFound`，当时未发现同名资源。 本地固定一台内部 ALB、关联一份既有 Trust Store、无公网 IPv4 或 NAT 的试装候选。2 个计费小时固定 USD 0.06050；含平均 1 LCU 和 1 GB 跨 AZ 流量示例 USD 0.09810。拟从获准执行内部 ALB 的首个请求计时，最多 120 分钟，90 分钟前进入撤回，保留 30 分钟。按实际归属和删除回读结束本次计费观察。 原费用候选含隔离 ECS 示例。现行试装只计环境资源和实际用量。两小时只锁本次内部 ALB／Trust Store 窗口，两套受保护 RDS 费用与保留期限单独明示。 | 确认温尼伯时区的实际起止、费用范围和撤回权限。按已有区域价目，固定 USD 0.06050、含示例 LCU 及跨 AZ 约 USD 0.09810，原含两项隔离任务的 USD 0.11167 示例留作历史。实际流量、日志、税及 RDS 保留费按各自批准范围列明。 | **待批准**。两个小时与撤回边界已量化，实际窗口和持续费用范围待确认。 | [停费回执](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复) · [买家 CloudFront 回执](aws-buyer-web-domain-install-observed.md) · [区域价目留存](../ops/deployment-baseline/cell-a2-cost-estimate.json) · [AWS 对等计费](https://aws.amazon.com/vpc/pricing/) · [ALB 计费](https://aws.amazon.com/elasticloadbalancing/pricing/) · [本批结果](#t42-i4-network-read-batch-result) · [费用与撤回](../outputs/t42-i4-network-completion/cost-and-withdrawal.candidate.json) · [统一审批](#t42-i4-consolidated-trial-approval) |
| 4. 怎么验 | 已实读两座 VPC 启用 DNS，Cell 证书当时为 `ISSUED` 且覆盖租户通配域，Trust Store 为 `ACTIVE`。当时两套候选 RDS 均返回 `DBInstanceNotFound`。 | 安装获批后，回读两侧专用子网、同一活动 `pcx` 的往返路由、无公网默认路由及安全组。核对内部 ALB 的 DNS 与归属子网、443／8443 监听器、后端 3000 规则、证书和 Trust Store。分别确认实际 RDS 的私有端点、所属安全组，并从已有获批位置验证 5432 TLS。只把实际观测到的连接记为通过。 | **待安装及环境实证**。T4 不注册、启动隔离 ECS 验收任务，不绑定模拟租户。租户 API 就绪、配置生效及正式任务实际连接由 T5 按单验收。 | [公开／私网分流与验收](#t42-i4-ingress-separation) · [候选监听器](#t42-i4-cell-private-ingress) · [实际连接绑定](../ops/platform-hosting-v1/first-open-rds-control.ts#L61) · [RDS 目标候选](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [本批结果](#t42-i4-network-read-batch-result) · [历史隔离绑定](../outputs/t42-i4-network-completion/acceptance/acceptance-binding.candidate.json) · [RDS 前置](../outputs/t42-i4-network-completion/rds-prerequisites.verified.json) · [历史隔离 ECS 任务包](../outputs/t42-i4-network-completion/acceptance-runtime/ecs-acceptance-package.candidate.json) |
| 5. 怎么退 | 写入异常保留各栈 CloudFormation 托管回退。结果不明，停止后续栈，按准确名称、变更集回包 ARN、逻辑资源和已知 `pcx` 独立回读，保留最后状态。若已部分成功或连通失败，另审退出时先停止本次新增入口的使用，确认没有旧业务依赖；由所属栈撤本次专用目标／引用、安全组规则及双向 `/26`，核对双方无剩余引用，再由平台归属栈撤连接，最后清理仅本次创建且无引用的 ALB／监听器、组、专用表与子网。保留已有路由／SG 公网规则、数据库和保护策略。 现场两栈均为 `UPDATE_COMPLETE`，身份、更新时间、角色、参数及标签投影已封存，两个变更集列表均为空。两次 `GetTemplate(Original)` 的 AWS CLI 请求均成功返回。 四段逆序回退已封存并断网验证。先停本次验收和新增消费，再按 P3→C1→P2→P1 撤新跨栈引用、路由、入口及对等连接，只处理实际完成的阶段。两份历史 `Original` 通过 SDK Query XML 原始字符串验证，9 项拒绝用例含仅格式差异、对象正文、错阶段和重试。 已补齐 RDS 存在时的两个撤回模板渲染器。先撤 P4 并停本次验收、去掉目标引用，独立比对 I3 后准确原件，只撤平台到内部 ALB 的 SG 引用与 Cell ALB、监听器和专用资源。两库及依赖 SG、子网、同一对等连接和双向路由保留。 实读平台 7,876 字节、7 项资源，Cell 6,835 字节、12 项资源，两份原始 SHA 均与历史回退材料一致。 | 执行退出时仍须读取实际阶段和准确 ACK，核实依赖对象与保库撤回模板；有 I3 依赖时使用专用保库撤回，四段 I4 原逆序仅在无依赖时适用。 | **现场原件已通过**。可作为当前变更及回退的字节基线；未来变更、实际回退权及独立回读仍另审。 | [路由与回退边界](#t42-i4-peering-candidate) · [历史真实栈原件](#t42-original-stacks-read-c) · [AWS SG 过期引用](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-security-groups.html) · [本批结果](#t42-i4-network-read-batch-result) · [保真读取](../outputs/t42-i4-network-completion/originals/original-transport.verified.json) · [逆序回退](../outputs/t42-i4-network-completion/stacks/stack-stages.verified.json) · [保留 RDS 的撤回](../outputs/t42-i4-network-completion/retained-exit/retained-exit.verified.json) · [双栈保真回执](#t42-i4-network-original-recheck-result) |

<a id="t42-i4-network-read-precheck-stop"></a>

**获批整批的实际回执**　用户已批准下列同一批范围。温尼伯 **20:58:49.860** 对固定 `techlong-sandbox-user` 缓存预检一次，确认 `EXPIRED_AT_PRECHECK`，**20:58:49.872** 封存停止。开窗和截止均为空。AWS 读取尝试、返回、核验均为 **0**，27 个列出的位置均未运行，原因是公用固定身份窗口未成立。原槽与旧事实观察时刻保留。原执行材料 SHA-256 `c8829df2a437a6adb033a12c9fe3e01c14d918da17c4a794f5a73eafddcfcedd`，停止回执 SHA-256 `2940b98218f8d127541a175dac423a6505d60b1a42bfe714ef28d61e87d67bc6`。[预检记录](../outputs/t42-i4-network-install-read/read-precheck.intent.json) · [停止回执](../outputs/t42-i4-network-install-read/read-result.json)

**仍可独立完成的本地检查**　核对原 27 个调用定义与本机 AWS 服务模型。断网复验栈与 TLS 投影的 17 项及网络投影的 18 项断言，另用仓库历史角色策略编译器确认旧限制能被准确识别。均未生成新的现场权限或连通结论。独立目录内的待继续入口与原已审核范围逐项一致，旧授权摘要在缓存预检前被拒。待继续材料 SHA-256 `6b65f9a7e5af08c3838d4f2610c58d08661154cba141c21516df59090a82553e`。[同一批执行材料](../outputs/t42-i4-network-install-read-b/read-scope.verified.json)

**第二次执行回执**　用户已确认刷新固定登录并继续原范围。温尼伯 **21:10:31.588** 预检一次，确认缓存有效但剩余时长不足原整窗，结果为 `INSUFFICIENT_FOR_APPROVED_15_MINUTES`。**21:10:31.593** 封存停止，窗口起止为空，27 个位置均未运行，AWS 尝试、返回、核验均为 0。保留两个已用预检位置与旧观测时效。结果 SHA-256 `1ce24409602f94a3018f8a7526a07890f8a6dab22b054e6ee15d24892a1bb345`。[第二次预检](../outputs/t42-i4-network-install-read-b/read-precheck.intent.json) · [第二次停止回执](../outputs/t42-i4-network-install-read-b/read-result.json)

固定 AWS Sign-In 缓存使用有效期最多 900 秒的临时凭据。原执行器在读取缓存后才要求再覆盖完整 900 秒，该门槛无法通过刷新稳定满足。复算本机 AWS CLI Sign-In 模型 SHA-256 `06c2ba0d3c74b024aba1ffecdff7bb81cf8a31d7841ae1af1574f726ccc839f6`，与 AWS 公布的该令牌期限一致。[AWS Sign-In 令牌 API](https://docs.aws.amazon.com/signin/latest/APIReference/API_dataplane-signin_CreateOAuth2Token.html)

**断网复验**　27 个调用和原范围文本摘要与上一轮完全一致。模拟核对缓存过期／余量边界、身份失败停止、四并行上限、依赖顺序及窗口余量耗尽。新范围 SHA-256 `f5c0ef5ad4a04ab52e870e7f11a527016de551642154cb7e922ea652f962ca3c`，尚未进行缓存预检或 AWS 调用。[同一整批的时序调整材料](../outputs/t42-i4-network-install-read-c/read-scope.verified.json)

<a id="t42-i4-network-original-recheck"></a>

**双栈 Original 保真复核授权（2026-11-25，温尼伯）**　用户批准只向平台和 Cell 两个准确栈 ARN 各发一次 `GetTemplate(TemplateStage=Original)`。用已知固定身份、本机固定登录缓存和区域 SDK Query API，响应在内存比对原始 UTF-8 字节及 SHA。实际 AWS 上限 2，沿用已核身份及相同固定缓存绑定，额外 STS、配置查询、重试和写入均在本次范围之外。隔离 ECS、RDS、Cell IAM 与两小时试装的本地材料同时收口。

**本轮首次预检**　温尼伯 **21:52:21.183** 核对固定缓存，**21:52:21.187** 封存 `FIXED_CACHE_EXPIRED`。未开窗，两个 AWS 请求均未发出。已用本地预检位置及原实际观测时间保留。等待同一固定登录刷新，原批准仍仅覆盖两个未发出请求。后继入口复算本次零 AWS 回执，并继续固定同样两个请求。回执 SHA-256 `d7eb287c1be86168d5133955b64a3463e130320e412989ad6609c194c748bc19`。[停止回执](../outputs/t42-i4-network-completion/originals/original-read-result.json) · [保留请求范围](../outputs/t42-i4-network-completion/originals/original-resume.review.json)

<a id="t42-i4-network-original-recheck-result"></a>

**已批准的双栈 Original 保真复核结果（2026-11-25，温尼伯）**　用户确认已刷新 `techlong-sandbox-user` 后，固定缓存预检一次，**22:03:25.745** 开窗，截止 **22:04:10.745**，于 **22:03:26.414** 封存。通过 SDK 只向平台和 Cell 各发一次 `GetTemplate(Original)`，两项均收到并验证，无其他 AWS API。范围复核包含 4 条事件与两份准确请求。原登录过期的零 AWS 停止回执保持原值，当前实际回执 SHA-256 `ad433b2d48ffb195a14632d8cb2a8a87f495c69c59a81d8f84547dc13aa99d8e`，事件 SHA-256 `61a45344eebb2d2eeb378350059daea1f4328663e3a38be40ea6a91286819bd6`。[实际回执](../outputs/t42-i4-network-completion/originals/original-resume-read-result.json) · [原始事件](../outputs/t42-i4-network-completion/originals/original-resume-events.ndjson)

- 平台 `techlong-sandbox-platform-hosting-v1`，**22:03:26.413** 观察。7,876 字节、7 项资源，原始 SHA-256 `c57316d6e584fd1a6e31e6f21fe0ddd5b920ec30e4e98324a70d7521ab0a1c27`，与既有基线一致。
- Cell `techlong-sandbox-cell-sandbox-1`，**22:03:26.198** 观察。6,835 字节、12 项资源，原始 SHA-256 `42fc857cbbce881c411ff03997805e2d38635bd498f5d2c6ba695fc884a1e355`，与既有基线一致。

本次完成前批两项本地投影未通过的现场核验。新事实按实际观察时刻单独判断时效。模板正文落盘、AWS STS 补查、重试、登录刷新、IAM 变更、资源创建、数据库连接与两小时试装均为 0。该次封存的旧清单仅更新两栈实读证据，候选 SHA-256 `537a77e4592139163fdf7bf6f0a2a87b097b0789b5a16648b798d9056e5a0dc9`。[绑定实读的历史候选](../outputs/t42-i4-network-completion/integrated-trial.originals-verified.candidate.json)

**实读前封存的历史候选（2026-11-25，温尼伯）**　封存单份候选 SHA-256 `766da3de11fd591642f076194beef078b12752143e1e9ab369897d149dea7d8a`，准入与执行顺序保留条件。隔离 ECS 包 20 项断网测试、双库渲染和 P4 绑定 37 项、保库撤回 8 项拒绝夹具通过。真实 AWS 请求、数据库连接／SQL、IAM 变更、发布、安装和领取均为 0。原件预检为一次固定缓存读取，当时尚未发出两个已批准的 AWS 请求。其后两项均已完成。[双栈实际回执](#t42-i4-network-original-recheck-result) · [实读前候选](../outputs/t42-i4-network-completion/integrated-trial.candidate.json) · [逐栈请求与回读清单](../outputs/t42-i4-network-completion/trial/trial-approval.candidate.json) · [ECS 断网回执](../outputs/t42-i4-network-completion/acceptance-runtime/offline.verified.json)

<a id="t42-i4-consolidated-trial-approval"></a>

##### Web 子进程版环境试装清单（2026-11-26，温尼伯，Web-only 本地候选已回填）

历史提示：本清单属于 11 月 26 日全私网、双实例候选，当时的对象、预算和批准问题已归档。新版材料以[共享 ALB 与 RDS 定稿](saas-first-open-shared-alb-rds-change.md)及[当前继续点](#first-open-current)为准。

适用范围为 Sandbox 账户 `402010193138`、`ca-central-1`。按现行 Web 子进程模型对照本地镜像、代码和封存 AWS 证据。**材料已回填供审，实际试装暂不具备执行条件。** 11 月 24 日停费回执确认平台 Web Service、控制台 A Alias 和两台 ALB 已移除。本轮没有观测到复启后的 Web 运行位置。平台 7 项、Cell 12 项的保真 Original 是归属及差异基线，原观察时刻和时效分别保留，开窗时按各事实有效性另批定向刷新。[Web 子进程变更方案](saas-first-open-web-child-process-change.md) · [双栈保真回执](#t42-i4-network-original-recheck-result) · [停费回执](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复)

| 检查点 | 已确认的依据和差异 | 缺证及审批影响 |
|---|---|---|
| **I1 · Web 承载和镜像** | 保真原件分别保留平台 7 项和 Cell 12 项。现行渲染器以两份原件与已封存分段模板的原始字节 SHA-256 为基线。停费前提段只准备准确两栈的私网环境。Web-only 定义保留默认 Web 命令及原规格，只渲染一个 Web 任务定义，使用固定 ECR 摘要、版本化 Secret 和专用私网 SG，省略日志驱动。平台与 Cell 公网恢复分别由明确输入绑定。此前同摘要双入口是在旧源码上验证。 [新版逐栈渲染](../ops/aws-sandbox/first-open-web-install-candidate.mjs) · [平台 Original](../outputs/t42-i4-network-completion/stacks/platform-original.template.json) · [历史镜像验收](../outputs/t42-web-child-image/host-evidence.verified.json) | **待现场输入与发布。** 缺当前源码固定提交、正式镜像构建及 OS 扫描、ECR `repo@sha256` 独立回执、实际 Web Service 和 TaskDefinition revision。恢复、原公网入口和 Alias 范围另批。单副本容量、滚动及 Web 与迁移并行仍待运行证据。 |
| **I2 · 本地启动与切换** | 单笔批准事务授予一次启动权，Web 按 `executionId` 在同一容器启动子进程。原生 `0014` 工具默认离线计划，核对 `0001–0013` 已应用账本与 `0014` 校验和，拟用独立迁移角色，在一个事务中只改 `0014`，提交后以新只读事务回读。Web-only 模板省略 Launcher、独立开通 ECS 和 GitHub 派发配置。 [子进程回执](#t42-web-child-implementation) · [原生迁移入口](../scripts/apply-reviewed-first-open-rds-0014.ts) · [兼容迁移](../db/postgres-migrations/0014_first_open_web_child_dispatch.sql) | **阻塞启用。** T4.2 业务写入仍用源库。目标实际 PostgreSQL `16.14`、固定 CA、迁移角色／库 OID、账本及独立回读待证。T4.3 另批切库。须在启用前确认旧 Launcher／独立 ECS／GitHub 的在途与领取权，并对宿主、单笔资源绑定及 Secret 版本取证。 |
| **I3 · 执行身份与双库权限** | 双库已确认 `PostgreSQL 16.14`、`db.t4g.micro`、20 GiB gp3、Single-AZ、备份 1 天，继续用私有 `5432`、TLS、加密和保留保护。控制库仅准新版 Web SG，租户库仅准新版 Web SG 与准确 Tenant API SG。本地生成 Web 执行、共享 Web 任务及租户执行角色的候选权限，以及 Web、Worker 写入、Inspector 只读、迁移和 Stripe webhook 的 SQL 分工。Stripe 原 Neon 路径保留，原生 RDS 路径验证同库两登录、TLS 以及签名回调去重。 [双库渲染](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [共享 IAM](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) · [SQL 分角色授权](../ops/aws-sandbox/first-open-rds-control-grants.mjs) · [Stripe 回归](../tests/first-onboarding-purchase.test.mjs) | **待有效权限。** 平台派生会话与 Cell 标准 RDS 参数组／KMS／托管 Secret 权限、既有执行角色的实际策略、版本化 Secret、原生 Stripe 支付例程及其 ACL 恢复均须获批并独立核对。Web 与子进程仍共享 ECS 任务凭据，业务子进程环境白名单用于收窄传入项。 |
| **I4 · 实际 Web 网络和端点** | 平台 `vpc-011dab69fff93972b` 与 Cell `vpc-0136b6ba92a72cbf9` 以双向 `/26` 覆盖专用两对 `/27`。候选 Web SG 出站按固定接口端点 SG、S3／DynamoDB 网关前缀、跨区 Route 53、两库 `5432`、Cell 内部 ALB `443/8443`、专用 Stripe 私网目的组渲染。开通运行时代码对固定 AWS HTTPS 目的地主机和内部 ALB 目标做校验，断网模拟验证 GitHub、其 API／内容域名及非准许 Stripe 目的地在接触网络前被拒绝。Stripe Web 仍发往 `api.stripe.com:443` 且拒绝重定向。 [出站运行时回归](../tests/first-open-https-scope.test.mjs) · [第 5.2 节](#52-从实际工作负载核验私网路径) | **待实际网络证据。** 需锁 Web 运行位置、两侧回程、端点／SG 有效策略、Web 专用 Stripe 私网 DNS 到单用途 TLS 转发及 GitHub 拒绝。候选地形和出站模拟尚无实际 ECS ENI 连通证据。复用端点、恢复公网 Web 和新增设备各按准确范围另批。 |
| **I5 · 费用、窗口和撤回** | 原基准双库 **USD 32.16/月**。按留存区域费率、全新增、双 AZ、730 小时，若 Lambda 端点只供旧 Launcher，11 个区域接口约 **USD 176.66/月**，加两库 **USD 208.82/月**。仍需该端点时 12 个约 **USD 192.72/月**，加两库 **USD 224.88/月**。单个原规格 Web 0.5 vCPU／1 GiB 约 **USD 19.82/月** 或两小时 **USD 0.05429**，独立按单 Fargate 时长退出费用。内部 ALB 和现有 Trust Store 新关联按两个计费小时固定 **USD 0.06050**，平均 1 LCU 和 1 GB 同区跨 AZ 示例 **USD 0.09810**。以首个会创建内部 ALB 的获批 C1 执行为 T0，第 90 分钟前开始撤回，留 30 分钟，T+120 硬停。 [Web 区域价目留存](../ops/aws-sandbox/reviews/platform-hosting-w7b.prices.json) · [ALB 费用窗口](../outputs/t42-i4-network-completion/cost-and-withdrawal.candidate.json) | **待预算及退出证据。** 接口费加两库的报价单列 Web／部署重叠、公开入口恢复、跨区域 Route 53、流量、处理量、KMS／Secret、备份及税，按实际启停、复用与保留重估。原 11 月 27 日候选与 7 日保留复审未批准。需在同窗证明真实阶段及逆序读回可落在截止内。新版撤回模板已本地覆盖 ACK 不明、停止和清点子进程、移除本批公网／私网入口、最后收回任务角色并保库。现场须按实际 ACK 生成和预览。任何结果不明保留确认点、跟踪依赖和持续计费，后续按批准范围处理。 [旧保库撤回](../outputs/t42-i4-network-completion/retained-exit/retained-exit.verified.json) |

**角色与数据库权限核对。** 开通共享任务角色由同一 Web 宿主与子进程使用，按单租户 CloudFormation、指定 CloudFormation 角色传递、固定 S3 基线版本、单租户 DynamoDB 键、固定 Secret 与 Inspector 的定向读取编译。ECR 拉取与任务注入 Secret 分别交给平台 Web 和租户执行角色。控制库中，Web 使用审批及启动权／ACK／退出，Worker 写入领取、业务日志与激活，Inspector 用独立只读登录做提交后回读。PostgreSQL 对锁定读取所需的最小列更新权限单列。`0014` 迁移登录独立，仅在审核对象所有权、目标及期限后使用。Stripe Web 结账与 webhook 的例程按角色分权，原例程及所属角色恢复仍待核准。 [IAM 候选](../ops/aws-sandbox/first-open-web-iam-candidate.mjs) · [SQL 授权候选](../ops/aws-sandbox/first-open-rds-control-grants.mjs) · [固定基线对象](../lib/deployments/execution/first-onboarding-baseline-versions.ts)

**上线顺序与会影响现有 Web 的兼容性。** 新版管理员查询在开通入口关闭时也依赖 `0014`。T4.2 私网／双库前置段保持现有 Web 定义与业务源库。任何新版 Web 引用目标库前须先证明 `0014` 与账户、数据已就绪。原生 runner 默认只出本地计划，审批后才可针对准确 RDS 绑定执行。原生 Stripe 继续用固定 Sandbox 配置与测试凭据，校验 TLS、同一库不同登录，旧 Neon 入口按原模式可用。T4.3 切换前仍须评估环境中的角色授权、历史例程、付款连续性、已付款订单及旧执行来源。 [管理员查询](../lib/deployments/first-open-admin-store.ts#L143) · [原生迁移](../scripts/apply-reviewed-first-open-rds-0014.ts) · [Stripe 环境校验](../lib/purchases/sandbox-first-purchase-config.ts)

**端点和退回边界。** 平台所需区域接口为 `ecr.api`、`ecr.dkr`、`secretsmanager`、`ecs`、`sts`、`cloudformation`、`elasticloadbalancing`、`rds`，Cell 为 `ecr.api`、`ecr.dkr`、`secretsmanager`，另有平台 S3／DynamoDB、Cell S3 网关。Inspector 的跨区域 Route 53 路径单列。Lambda 端点移除须先证明其用途仅为旧 Launcher。回退先关闭新 Web 启动，再按 `executionId` 核对在途子进程、租约、已提交和外部资源。保留 `0014`、历史账本和已受保护的两库及依赖。消除新增入口的引用且无依赖后，按实际归属撤内部 ALB／监听器／新关联和确属本轮的资源。原共享 Trust Store、旧公网资源及试装前停费基线按现场范围保留。逐栈核对实际 ACK 后再撤本次 IAM 补件。结果不明或试装阶段未齐时，按独立读取到的准确状态处理，禁止把同一执行改交旧来源重跑。[历史端点按调用方](../outputs/t42-minimal-private-network/private-network.candidate.json#L213) · [旧撤回顺序及保护](../outputs/t42-i4-network-completion/retained-exit/retained-exit.verified.json)

**宿主改绑前的拓扑核对。** 历史 Web 的 `subnet-023b1a81311709ed3` 和 `subnet-059d0bb14c42ff523` 继承含 IGW 的 `rtb-006fb14f444eec219`。旧平台专用子网为 `172.31.48.0/27`、`172.31.48.32/27`，旧 Cell 子网为 `10.88.2.0/27`、`10.88.2.32/27`。旧双向对等路由目的仅为 `172.31.48.0/26`、`10.88.2.0/26`。因此旧 Cell 回程不覆盖历史 Web 来源。重渲染的控制库拟收准确 Web SG，租户库拟收准确 Web SG 及 Tenant API SG，原 `Launcher` 与独立 `FirstOpenTask` 引用退出。Web 与 Cell 的实装路由、SG、应用及对等连接的精确引用须从同一版核准材料绑定。[原子网和路由观测](../outputs/t42-i4-network-install-read-c/read-result.json) · [双向路由及旧 SG](../outputs/t42-i4-network-completion/stacks/stack-stages.verified.json)

**费用口径。** 按 11／12 个区域接口和双库基准、再加一个历史规格 Web 常驻副本，示例小计分别为 **USD 228.64／244.70 每月**。容量升为两个同规格 Web 或等效总规格时，Web 项约 USD 39.63/月。原公开 Web ALB 若获批并常驻，按留存区域费率固定约 USD 18.07/月，另按 LCU、公网地址及实际配置计。端点、Web 及双库保留费用按各自生命周期计。原隔离 ECS 验收费及 11 月 27 日日历候选按历史证据保留。[原 Web 费率](../ops/aws-sandbox/reviews/platform-hosting-w7b.prices.json) · [原两小时试装与费用](../outputs/t42-i4-network-completion/cost-and-withdrawal.candidate.json)

**本次集中待审。** 用户已确认共享 Web 最小权限、保留 Stripe 和开通路径 GitHub 拒绝，以及本轮模板、迁移、分角色的本地实施。恢复范围、保留期限与退出边界、费用和实际试装统一另批。准确 ECR 回执、两库及角色绑定、端点和 Stripe 专用路径、已有获批验证位置与真实窗口缺证见表。原已确认的两库规格与基准、Cell 六项 ELB 补件和两栈网络用途沿用。真实读取与连接、发布、IAM、栈更新、试装和撤回按准确对象、动作、上限与时段另批。

<a id="t42-web-trial-decision"></a>

**本轮一次审批（2026-11-26，温尼伯）**

历史提示：以下问题与范围按原文留存，现行试装须依据新版候选另行列明。[现行阶段标准](saas-first-open-shared-alb-rds-change.md#acceptance)

**暂不能批准安装。** 当前可以决定试装边界并审定下列单批元数据读取。已确认的双库规格、Cell 六项 ELB 补件及两栈范围沿用。缺件补齐前，AWS 继续维持停费安排。选择恢复或预算方案只确定待审边界。

| 审批项 | 本轮建议及沿用的证据 | 请一次确认 |
|---|---|---|
| 恢复范围 | 只准备平台与 Cell 私网、两套新 RDS 和按需试装 Cell 内部 ALB／既有 Trust Store 新关联。保留业务源库与现有停费安排。新版公网 Web 分支要求正式 ECR、`0014` 回读及切库回执，即使禁用开通也须满足。平台公网 ALB／HTTPS／控制台 Alias／Web Service 和 Cell 公网 ALB／HTTPS／拒绝规则各有明确归属。旧 Express 与独立 RDS 保持停费，原租户和买家入口沿用原配置。 [停费与保留资源](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复) · [安装条件](../ops/aws-sandbox/first-open-web-install-candidate.mjs#L208) | 确认仅试装私网和双库、两侧公网继续停费。若需要在切库前恢复原公网业务，明确仅哪一侧和哪些旧服务，作为准确恢复范围另审。 |
| 费用与保留 | 以已封存的加拿大中部费率复算。内部 ALB 和现有 Trust Store 新关联两计费小时固定 **USD 0.06050**，加平均 1 LCU 和 1 GB 同区跨 AZ 传输按两侧计费的示例 **USD 0.09810**。11／12 个区域接口全新、双 AZ、恰计两小时，另 **USD 0.484／0.528**，网络示例小计 **USD 0.58210／0.62610**。两套 RDS **约 USD 32.16/月**，七天约 **USD 7.40**。区域接口若连续保留，每月另 **USD 176.66／192.72**，七天另 **USD 40.66／44.35**。Web 一副本和一台公网 ALB 若后来另批恢复，两小时各 **USD 0.05429／0.04950**，公网 IP、LCU 及用量另计。数值为历史费率下的估算。Stripe 专用路径、跨区 Route 53、端点处理、流量、KMS、额外 Secret、备份及税待绑定后计入。 [试装价目依据](../outputs/t42-i4-network-completion/cost-and-withdrawal.candidate.json) · [Web 区域价目](../ops/aws-sandbox/reviews/platform-hosting-w7b.prices.json) | 确认两库创建后七个日历日复审，给出试装和保留预算上限。接口端点只在确认归属、复用和撤回依赖后纳入准确费用。两小时结束时仍在运行的资源按实际状态计费。 |
| 试装与撤回 | 沿用尚未批准的温尼伯 **11 月 27 日 19:30–22:00 CST（UTC−06:00）**。19:30 起做已批准的前置核对，首个执行内部 ALB 创建的 C1 只能在 19:50–20:00 发出。以该请求为 T0，在 **T0+90 分钟与 21:30 中的较早时刻**进入撤回，**T0+120 分钟与 22:00 中的较早时刻**硬停。开窗前须证明前置已齐并留足至少 30 分钟，实装时间不能覆盖就不开窗。按准确 ACK 撤本批入口／新关联，零引用后撤本批补件，保留两库及依赖和共享 Trust Store。若有 Web，则先冻结批准、清点并排空子进程。结果不明时停止后续并独立回读，记录遗留资源。 [保库撤回证据](../outputs/t42-i4-network-completion/retained-exit/retained-exit.verified.json) · [新版撤回模板](../ops/aws-sandbox/first-open-web-install-candidate.mjs#L372) | 确认此时段或提供带同等撤回余量的替代时段。确认双库和依赖的保留边界，以及仅凭已确认归属撤除本批试装项。 |
| 现场取证 | 下方整批只读覆盖平台、Cell、Web Service、双库、端点及必要身份。旧平台公网 Web 的子网带公网默认路由，旧隔离任务已退出待办。现有证据尚未锁定可代表新版 Web 或 Cell 的运行位置，也未锁定 `api.stripe.com:443` 专用受控路径。缺位置时分别记录配置结果与待证实连。最终 GitHub 出口从实际宿主在 T4.4 验证，T5 单笔开通另批。 [第 5.2 节](#52-从实际工作负载核验私网路径) · [本地拒绝测试](../tests/first-open-https-scope.test.mjs) | 审定下方只读范围，并提供已有观察资源的 ARN／ID、两侧网络和执行身份，以及已知 Stripe 专用端点 ID、DNS 与提供方绑定。暂无法提供的对象保持缺证，可先审已知对象的读取。 |

**本次拟批准的整批只读。** 固定 `techlong-sandbox-user` 登录，身份应为账户 `402010193138` 的 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`，同时核对已封存稳定 ID。服务请求限 `ca-central-1` 与下列已绑定对象。核心最多 **32 次**，若仍须刷新平台派生会话使用者策略，只增同一表中最多 **10 次**，全批最多 **42 次**。拟在获批并刷新固定登录后用一个 **10–12 分钟**新窗口，同批最多 4 并发，每请求最多 22 秒，另留 4 秒写回执和至少 15 秒凭据余量。每个请求一次、最多一页，旧许可及窗口保留作历史。 [原身份、对象与筛选参数](../outputs/t42-i4-network-install-read-c/read-scope.verified.json) · [已封存 Original](../outputs/t42-i4-network-completion/originals/original-resume-read-result.json)

| 对象 | 动作与上限 | 条件及用途 |
|---|---|---|
| 固定来源 | 1 次 `STS GetCallerIdentity` | 凭据覆盖整窗并匹配账户、ARN 和稳定 ID 才发送后续请求。 |
| 两栈与原平台 Web | 两个封存栈 UUID 各 `DescribeStacks`、`ListChangeSets` 一次。过期且确有必要时各 `GetTemplate(Original)` 一次。只对集群 `techlong-sandbox-platform` 下旧服务 `techlong-sandbox-platform-web` 执行一次 `ECS DescribeServices`。共最多 7 次。 | 核对存续、执行角色、变更集、停费与恢复归属。Original 仅保存去敏摘要。意外 Web 状态或栈漂移阻断对应变更范围。 |
| 两座 VPC | `DescribeVpcs`、`DescribeSubnets`、`DescribeRouteTables`、`DescribeNetworkAcls`、`DescribeSecurityGroups`、`DescribeVpcPeeringConnections` 各一次。每 VPC 各读 `enableDnsSupport`、`enableDnsHostnames`，各做一次 `DescribeVpcEndpoints`。共最多 12 次。 | 对等连接按两 VPC 精确双向筛选，ACL 限两 VPC 默认 ACL，SG 仅 `sg-0df75af0d0661492a`／`sg-0c6090493d3e41653`。端点过滤器同时限定 VPC 与服务名。平台只查 `com.amazonaws.ca-central-1.{ecr.api,ecr.dkr,secretsmanager,ecs,sts,cloudformation,elasticloadbalancing,rds,s3,dynamodb,lambda}` 和 `com.amazonaws.route53`，Cell 只查同区 `{ecr.api,ecr.dkr,secretsmanager,s3}`。Lambda 只核对既存复用和费用。目的是确认 CIDR 空位、路由、DNS、端点复用及后续依赖。缺物理 ID 的 Stripe 专线留待绑定。 |
| Cell 内部入口 | `ELB DescribeLoadBalancers` 对 `techlong-sandbox-cell-private-v1` 一次。Cell 证书和 Trust Store 参数仍与封存值一致时，各按原准确 ARN `ACM DescribeCertificate`、`ELB DescribeTrustStores` 一次。最多 3 次。 | 核对命名、证书和现有 mTLS Trust Store 资格。 |
| 两套 RDS | `DescribeDBInstances` 对 `techlong-sandbox-control-pg16` 和 `techlong-sandbox-tenant-pg16` 各一次。区域订购证据过期且影响决定时仅 `DescribeOrderableDBInstanceOptions` 一次，限 PostgreSQL `16.14`、`db.t4g.micro`、VPC。最多 3 次。 | 回读目标是否存在，以及现有目标的网络、选型和保护；只查元数据。 |
| Cell 执行角色 | 仅 `TechlongSandboxFirstAcceptanceCellExecutionRole` 的 `GetRole`、`ListRolePolicies`、`ListAttachedRolePolicies` 各一次。名称核对通过才 `GetRolePolicy(FirstAcceptanceCellResourcesV1)`，边界一致才按准确 `TechlongSandboxFirstAcceptanceCellExecutionBoundary` 做 `GetPolicy` 和该默认 `GetPolicyVersion`。最多 6 次。 | 核对角色信任、原有效权限形状和六项 ELB 补件前提。标准 RDS 所需 IAM／KMS 补件仍待准确对象及审批。 |
| 平台执行者策略（条件项） | 只在平台仍省略 `RoleARN` 且源身份有效策略旧证不足时，准确 `techlong-sandbox-dev` 的 `GetUser`、`ListAttachedUserPolicies`、`ListUserPolicies`、`ListGroupsForUser` 各一次。成员关系仍匹配才对 `Administrators` 的 `ListAttachedGroupPolicies`、`ListGroupPolicies` 各一次，集合一致才对准确 AWS 托管 `AdministratorAccess`／`AWSBillingReadOnlyAccess` 的 `GetPolicy` 及默认 `GetPolicyVersion` 各一次。最多 10 次。 | 核对栈派生会话基线。出现额外策略或边界时记录漂移，留该分支待核。 [原执行者策略回执](#t42-i4-peering-managed-policy-result) |

身份不符或全批窗口余量不足即封存已确认进度。单项过期、缺页、权限失败或依赖不符只停该项及其依赖，继续已获准的独立检查。真实 ENI、Stripe 专用 DNS/TLS、KMS 键、固定 Secret 版本及新 ECR 摘要缺准确对象时留待绑定。这次拟批的请求限元数据。环境实连、Stripe 请求、GitHub 现场拒绝、数据库 TLS／SQL、任何创建或附加权限、发布、试装、撤回和实际开通按准确范围另批。

**开窗前的阻塞项。** 缺新版正式镜像和固定 ECR 回执；缺两侧准备阶段的有效 IAM、标准 RDS/KMS/Secret 绑定和实际私网端点；缺获批的已有观察位置与 Stripe 专用路径；缺确定的预算、保留时限、试装及按归属撤回范围。原专用隔离 ECS 验收任务保持退出待办。实际只读结果须回填本表，仍缺适用运行位置时保留实连待验。

<details>
<summary>历史清单及当时的部分确认（独立开通 ECS 方案）</summary>

##### 环境试装统一审批清单（2026-11-26，温尼伯，已部分确认）

仅限 Sandbox 账户 `402010193138`、区域 `ca-central-1`。用户已确认两库拟选规格及费用基准、Cell 最小 ELB 补件和两栈网络范围。专用隔离 ECS 的代码、角色、测试包及费用留作历史。新增 AWS 读取、IAM 和栈写入、付费资源、数据库实连及试装撤回均按准确范围另批。

| 两套 RDS | 已确认的目标及配置 | 拟选规格和持续基准费用 |
|---|---|---|
| 平台控制库 | 平台栈 `techlong-sandbox-platform-hosting-v1`，实例 `techlong-sandbox-control-pg16`，数据库 `techlong_control`。平台两座专用 `/27`，TCP 5432 仅接受 Web、Launcher、FirstOpenTask 的准确 SG。 | `db.t4g.micro`、gp3 20 GiB、Single-AZ、备份保留 1 天。约 USD 16.08/月。 |
| Cell 租户库 | Cell 栈 `techlong-sandbox-cell-sandbox-1`，实例 `techlong-sandbox-tenant-pg16`。若用户选原 Sandbox 验收租户作为 T4.3 的迁移对象，拟沿用该租户的 `tenant_a0da1748bc4d5419_db`。实际绑定见下方一次确认项。Cell 两座专用 `/27`，TCP 5432 仅接受 TenantApi、FirstOpenTask 的准确 SG。 | 同上。约 USD 16.08/月。 |

- **两库规格和费用。** 两库为标准 PostgreSQL 16.14、私有 IPv4、强制 TLS、KMS 存储加密、删除保护及 CloudFormation `Retain`，管理员凭据由 RDS 管理。上表选型取自本地合成夹具，供 Sandbox 审批，容量、恢复要求和可订购性仍待确认。封存的加拿大中部 RDS 价目发布于 2026-10-06，计算 USD 0.018/小时、gp3 USD 0.127/GB 月。按 730 小时、每库 20 GiB 和各一份 USD 0.40/月的托管管理员 Secret，**两库持续基准约 USD 32.16/月**。超额备份 USD 0.105/GB 月，T4g 超额 CPU USD 0.075/vCPU 小时，Secret 请求 USD 0.05/万次。应用 Secret、KMS、端点、传输、日志和税另计。区域接口端点留存参考为 USD 0.011/端点可用区小时（730 小时约 USD 8.03），首档处理量 USD 0.010/GB，实际复用或新增数量待核。两库保留期限、费用上限和当前适用报价待确认。[I3 渲染器](../ops/aws-sandbox/first-open-rds-candidate.mjs) · [拟选规格夹具](../outputs/t42-i4-network-completion/rds-binding/verify-and-render-rds-binding.test.mjs#L52) · [封存区域价目索引](../ops/aws-sandbox/reviews/aurora-dual-mode-c5d-compute.prepared.json#L345)

- **两库权限。** 平台与 Cell 的 I3 执行权限分别绑定准确实例、子网组、参数组、SG 和归属标签，按提供者所需动作限定 KMS 使用和服务 Grant、RDS 托管 Secret 及确需的服务关联角色。应用使用固定版本的登录 Secret。Web 和 Launcher 只访问控制库，TenantApi 只访问本租户库，开通管理、迁移和只读核验账号按库与角色分开授权。现用 Cell 角色只覆盖旧 Aurora writer 与集群 Secret；其 `v1` 边界缺少 `rds:CreateDBParameterGroup` 等参数组动作。I3 须确认获准的独立执行权限及准确角色，旧 Aurora 权限和下面的 ELB 补件均无法满足该缺口。上次两实例均返回 `DBInstanceNotFound`。实际 ARN、资源 ID、端点和 SG 待创建后独立回读。[I3/P4 绑定](../outputs/t42-i4-network-completion/rds-binding/rds-binding.candidate.json) · [Cell 旧权限合同](../lib/deployments/execution/single-tenant-cell-iam.ts#L73)

- **Cell 最小 IAM 补充。** 固定操作者 `arn:aws:iam::402010193138:user/techlong-sandbox-dev`，平台栈保持省略 `RoleARN`，Cell 暂用原 `TechlongSandboxFirstAcceptanceCellExecutionRole` 执行内部 ALB 段。管理策略 `TechlongSandboxFirstOpenCellPrivateIngressV1` 仅增加针对准确 `internal` ALB `techlong-sandbox-cell-private-v1` 及其监听器的六项动作。分别为 `CreateLoadBalancer`、`CreateListener`、`ModifyLoadBalancerAttributes`、`DeleteLoadBalancer`、`DeleteListener` 和创建时 `AddTags`。按策略适用处限定 HTTPS、`ELBSecurityPolicy-TLS13-1-2-2021-06` 及归属标签。保持原信任、边界 `v1` 和旧内联。创建、附加各最多一次，前提为同名策略空闲、角色和策略摘要一致、旧观察器不在同窗，创建回执和策略摘要准确才附加，独立回读后才继续 C1。撤回资格确认后解除附加、删除各最多一次。[权限补件及动作正文](../outputs/t42-i4-network-completion/role/role-supplement.candidate.json)

- **两栈网络。** 平台 `vpc-011dab69fff93972b` 对等连接 Cell `vpc-0136b6ba92a72cbf9`。P1 由平台栈增加一个连接。P2 增平台 `172.31.48.0/27`、`172.31.48.32/27`、专用表和未挂载的开通任务 SG。C1 增 Cell `10.88.2.0/27`、`10.88.2.32/27`、专用表和一台内部 ALB。两表分别增加 `10.88.2.0/26`、`172.31.48.0/26` 到同一连接的路由，无 IPv4／IPv6 公网默认路由。C1 设置 443／8443、复用现有 Trust Store，ALB SG 仅收开通任务 SG 的 443／8443，只向既有租户任务 SG `sg-0df75af0d0661492a` 开 3000，后者对应追加一个入站来源。P3 增开通任务到该 ALB SG 的两条出站。两栈 I3 各更新一次，实际端点和 SG 独立回读后，P4 仅增到两套 RDS SG 的两条 5432。每阶段各最多创建一次更新变更集、执行一次，按准确预览、已批准动作、实际 ACK 和独立回读推进。原公网入口和规则保留。第 5.2 节必需的服务端点尚未纳入本次四段模板和 P4，复用、增量、端点策略、归属及常驻费用待绑定。正式安装也须有准确 ECR `repo@sha256` 发布回执。[四段模板及原件](../outputs/t42-i4-network-completion/stacks/stack-stages.verified.json) · [双栈保真回执](#t42-i4-network-original-recheck-result) · [第 5.2 节](#52-从实际工作负载核验私网路径)

- **环境取证。** 配置单列独立回读两栈归属、`pcx`、路由和 SG、端点及策略、内部 ALB DNS／子网、443／8443、3000 规则、证书和 Trust Store。实连按两库分别绑定已有获批来源的 ARN、VPC、子网／ENI、SG 和身份，记录目标、私网 DNS、RDS CA／主机名、5432 TLS、获准的角色权限及结果。备份恢复和迁移通路还需准确的隔离恢复目标和允许的读写范围。既有证据未锁定符合条件的实际运行位置。缺少位置或授权时，对应实连标待验证，配置证据单独登记。试装不恢复现有停费服务或部署额外验收后端。切换后的最终私网归 T4.4，租户实际开通、配置、健康、提交回读和退出归 T5。[五项验收表](#t42-i4-network-install-decision) · [停费回执](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复)

- **两小时与撤回。** 首次获准执行会创建内部 ALB 的 C1 请求为 T0，最迟 **T+90 分钟**进入撤回，预留 **30 分钟**，**T+120 分钟**硬截止。两计费小时的内部 ALB 与新增 Trust Store 关联固定 **USD 0.06050**，加平均 1 LCU 和 1 GB 同区跨 AZ 流量示例为 **USD 0.09810**。对等连接、路由和 SG 无固定小时增量。RDS 保留费、端点及其余实际用量单列。C1 同时建 Cell 私网子网与计费 ALB，开窗前核定后续 I3、P4、环境检查及撤回能落在各自截止内。无 I3 或其他保留依赖时，按已完成的 P3 → C1 → P2 → P1 逆序。有完整 I3 时，先撤已执行的 P4，再按独立回读的 I3 基线先移除平台 ALB 出站引用，后撤 Cell 内部 ALB、监听器、本次 Trust Store 关联、SG、3000 规则及相应输出，两栈各至多一次保库退出更新。保留两库及删除保护、归属栈、子网组、参数组、SG、依赖子网与路由、对等连接、共享 Trust Store 和原公网入口。只确认一库提交、ACK 不明、漂移或余量不足即停止依赖阶段，按实际回读的已知状态处理获准撤回。ALB 和新增关联确认撤销后才解除策略附加，确认本批所有权及零引用后才删除。登记撤回后的实际依赖及计费状态，供 T4.3／T4.4 使用。[费用与计时证据](../outputs/t42-i4-network-completion/cost-and-withdrawal.candidate.json) · [保库撤回证据](../outputs/t42-i4-network-completion/retained-exit/retained-exit.verified.json)

**调用边界。** 复用已封存逐栈清单的准确 ARN、变更集预览和终态回读，按新窗口获准后使用其中适用的请求。原候选 Cell 补件的 IAM 元数据读取上限为 25 次，原 P1、P2、C1、P3 逐段读取上限分别为 28、30、32、29 次，原四段逆序分别为 28、31、29、27 次。这些上限含各段适用的身份、预览、终态和独立回读，既有有效结果直接复用。旧候选的隔离任务和测试目标分支不适用。I3、P4、保库撤回、实际端点和数据库实连的请求、来源与预算按实际绑定准确确认。试装两小时包含多个分段。每段只用覆盖该段和收尾的固定凭据，保留各自实际观察时刻。[既有逐栈请求和回读上限](../outputs/t42-i4-network-completion/trial/trial-approval.candidate.json)

**剩余绑定与待确认项（同一清单）。**

| 对象 | 本轮补齐的候选和证据 | 一次确认或后续定向核验 |
|---|---|---|
| I3 执行身份 | 平台拟沿用固定操作者 `arn:aws:iam::402010193138:user/techlong-sandbox-dev` 的 CloudFormation 派生会话，保持省略 `RoleARN`。Cell 拟保持现有关联 `arn:aws:iam::402010193138:role/TechlongSandboxFirstAcceptanceCellExecutionRole`，保留同一角色和信任。现有 `v1` 只覆盖旧 Aurora 路径的相应权限，缺标准参数组创建、修改和回读动作。当前最小候选是对原固定 Cell 角色另审仅 I3 的资源限定身份权限及边界增量，避免更换栈关联角色。C1 仍按已确认的六项 ELB 补件及原边界核算。 [现场角色和策略回执](#t42-i4-network-read-batch-result) · [原权限合同](../lib/deployments/execution/single-tenant-cell-iam.ts#L73) | 确认是否采用该 Cell I3 权限路径。准确请求须限定标准实例、选定的子网组／参数组、SG、KMS Grant 及 RDS 托管实例 Secret，明确权限回读、保库撤回所需权限和何时恢复原边界。缺准确策略、KMS／Secret 绑定、受限服务权限以及独立回读身份，Cell I3 仍阻塞。平台执行权限亦待独立核验。 |
| 必需私网端点 | 平台 9 个区域接口 `ecr.api`、`ecr.dkr`、`secretsmanager`、`lambda`、`ecs`、`sts`、`cloudformation`、`elasticloadbalancing`、`rds`，以及 S3 和 DynamoDB 网关。Cell 三个区域接口 `ecr.api`、`ecr.dkr`、`secretsmanager`，以及 S3 网关。平台和 Cell 各一个原供容器使用的 `logs` 接口退出候选。区域接口对应 `com.amazonaws.ca-central-1.<服务>`，接口入口只给批准调用方 SG 的 443，网关只关联批准的来源路由表。Inspector 另需核对 `com.amazonaws.route53` 到 `us-east-1` 的跨区域私网路径。两库 5432 属于 RDS 数据路径。 [按调用方的历史端点原件](../outputs/t42-minimal-private-network/private-network.candidate.json#L213) | 历史筛选为空，待两座指定 VPC 定向核对现有端点、实际 AZ、DNS、SG、资源策略和撤回依赖。12 个区域接口全部新增并各跨两 AZ，按 730 小时和 USD 0.011/端点可用区小时，端点约 **USD 192.72/月**，加两库 USD 32.16 合计 **USD 224.88/月**。历史口径为 14 个区域接口、端点 USD 224.84/月、加两库 USD 257.00/月。两套估算均单列跨区域 Route 53、处理量及其他费用。新增与保留预算待确认。端点共享、限时开通和 NAT 另审。 |
| 已有验证位置 | 最近停费回执显示旧平台 Web ECS Service 已移除，旧租户栈当时只保留原资源。五个旧子网都有公网默认路由，历史连接属于本机到旧 Aurora。现有材料未证实一个同时符合新路径、身份和当前授权的运行位置。可用已有资源做配置独立回读，实际两库 5432 路径保持待证。 [停费回执](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复) · [定向网络盘点](#t42-second-metadata-read-execution) | 如有可用的既有平台或 Cell 来源，请一次指定资源 ARN／ID、VPC／子网／ENI、SG、身份和允许验证的目标。运行状态及准确连接限额随后按范围核验。当前驻留位置缺证，配置结果与实际连通分别登记，既有停费和移除隔离 ECS 任务的边界继续适用。 |
| 租户库名与两库保留 | 旧 Sandbox 验收实例 `app_e897a4377bce498b9c5ee9e64509dcad` 与部署 `dep_7c99bd249470184852f0dc74` 的历史归属有 `tenant_a0da1748bc4d5419_db`。同一旧租户是候选迁移对象。若选其他租户，则由已审实例、工作区、产品、环境和 Cell 的稳定身份派生库名。拟在每套新 RDS 的创建回执后保留至第 **7 个日历日复审**，两库各按运行 168 小时估算的基准约 **USD 7.40**。备份保留仍为已确认的 1 天。 [旧租户归属](../ops/aws-sandbox/reviews/aurora-dual-mode-k2a-initialization-audit.executed.json#L68) · [正式身份派生](../lib/deployments/execution/tenant-database.ts#L115) | 请确认迁移租户和候选库名，或指定另一已知租户。请确认 7 日保留复审及费用。复审点不触发自动停止、删除或更改保护，继续保留或停止另按实际资源和费用审查。 |
| 温尼伯试装与撤回窗口 | 日历候选为 **11 月 27 日 19:30 至 22:00 CST（UTC−06:00）**。19:30 起用于另获批准的先决核对。首个可启动 C1 的时段为 **19:50 至 20:00**。以实际 C1 执行为 T0，须在 **T0+90 分钟与 21:30 两者中较早时间**开始撤回，在 **T0+120 分钟与 22:00 两者中较早时间**硬停。若 20:00 发出 C1，请求对应最迟 21:30 撤回、22:00 截止，分别为 11 月 28 日 03:30、04:00 UTC。 | 请确认该候选时段或给出同样留足时间的替代时段。开窗前须已绑定 I3、ECR 固定摘要、已获批的观测来源及回退模板，证明先决阶段、后续 I3/P4、环境检查和撤回可完成。准确权限和分段凭据覆盖待核，超过最晚 C1 时间或余量不足即不开窗。日历候选不占用资源或消费执行窗口。 |

**一次确认范围。** 已确认的规格、费用基准、Cell ELB 补件和两栈网络不再重复确认。剩余请共同确认 Cell I3 权限路径、端点新增与保留预算、既有验证来源、T4.3 拟迁移租户、两库保留复审及日历窗口。实际 AWS 只读、写入、实连和试装各按其准确对象、动作、上限及窗口另批。

</details>

<a id="t42-i4-network-local-completion"></a>

**本地补缺回执（2026-11-25，温尼伯）**　已按原表对齐两栈模板与角色入口的 ALB 名称、HTTPS TLS 策略、监听端口、Trust Store、两侧子网、RDS 标识和逆序回退，复验范围与原历史回执一致。两栈清单 SHA-256 `56ad4ff0d94167a79698f2915790c57d13b68d700c266f2d4c772af31f1f0980`，四段精确正向与四段逆序均通过，10 个负向夹具通过。Cell 策略候选 SHA-256 `9c68dda6070bcfe6563318bb6009effb7e26918ded2fce36d9ffac92bf64e70c`，旧三份策略来源复算匹配，28 项断网用例通过。固定角色的现行有效权限仍以获批现场回执为准。[两栈变更](../outputs/t42-i4-network-completion/stacks/stack-stages.verified.json) · [Cell 权限候选](../outputs/t42-i4-network-completion/role/role-supplement.candidate.json)

原件保真读取复验两份 7,876／6,835 字节历史原件的准确 SHA，接受 2 份、拒绝 9 类错误。隔离验证 30 项、两套 RDS 合成渲染 2 项及 5 项拒绝通过。费用和撤回候选复算通过。真实 AWS、凭据读取、IAM、发布、数据库连接和 SQL、恢复、云端写入、安装及领取均为 0。原 24 次现场只读回执及两份未核验原件结果保留。[保真原件读取](../outputs/t42-i4-network-completion/originals/original-transport.verified.json) · [隔离验证回执](../outputs/t42-i4-network-completion/acceptance/offline.verified.json) · [RDS 前置](../outputs/t42-i4-network-completion/rds-prerequisites.verified.json) · [费用](../outputs/t42-i4-network-completion/cost-and-withdrawal.candidate.json)

<a id="t42-i4-network-read-batch-result"></a>

**获批合并只读结果**　用户确认刷新 `techlong-sandbox-user` 并批准 5 至 8 分钟时序。温尼伯 **21:17:10.959** 预检一次，**21:17:10.962** 开窗，实际窗口 8 分钟，截止 **21:25:10.962**，结果于 **21:17:23.097** 封存。身份核对后共尝试并收到 **24 次**，其中 **22 项**完成校验（含三个有明确含义的 `NotFound`）。复用 19:14 仍有效的 `DescribeVpcs`、指定对等连接空页及 `DescribeType` 三项。两个 `GetTemplate(Original)` 均记录 AWS 返回成功、本地校验未通过。复核 72 条事件，准确请求与批准清单匹配，边界默认返回 `v1` 并按同版本读取。回执 SHA-256 `91f2becb6c6d7c8b008305b445df4abc663440f18c8aa63b68d5f8c5d7e835c9`，事件 SHA-256 `da6fcd79b94e2c7b052c7c820dba6ae466a4cda3366232ed74b5ac53898c07cc`。[原批准清单](../outputs/t42-i4-network-install-read-c/read-scope.verified.json) · [开窗](../outputs/t42-i4-network-install-read-c/read-attempt.intent.json) · [去敏回执](../outputs/t42-i4-network-install-read-c/read-result.json) · [逐项事件](../outputs/t42-i4-network-install-read-c/read-events.ndjson)

**原件校验说明**　AWS CLI 的 `get-template` JSON 输出示例把 `TemplateBody` 展开为对象，本次读取器只接收保留原始字节的字符串。这可解释本地拒绝，实际响应正文和类型未留存，无法补算本次 SHA 或判断原件漂移。保留两栈历史原始字节，后续原件核对可复用先前保留原始字符串的读取路径。批次严格保留已用位置。[CLI 输出示例](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/get-template.html#examples) · [API 响应字段](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_GetTemplate.html#API_GetTemplate_ResponseElements) · [原始字节历史读取器](../outputs/t42-original-stacks-read-c/read-original-stacks.mjs#L155)

以下两段保留冻结时的时序调整和原始请求范围。本批已按用户批准的调整执行一次。

**该批执行前的时序申请（历史）**

下面原已批清单及 15 分钟历史条件保留追溯。新一次只调整执行时序，27 个请求的对象、动作、输入、依赖与上限一致。固定身份和一次缓存预检继续适用。

只有缓存能覆盖至少 5 分钟再加 **15 秒**余量才开窗。实际窗口取 8 分钟上限与缓存剩余时间扣除该余量后的较小值，因此为 **5 至 8 分钟**。先独立完成并验证区域 STS，再按依赖最多四项并行。每项硬限 **22 秒**，另留 4 秒记账余量。身份加八批的最坏调用与每批预留合计 234 秒，低于最短 300 秒。余量不足即停止发新请求，逐项记录未执行、错误与回读。个别读取失败仅影响相依项，已失败项目不重试、不续页、不自动刷新。实际观察时刻与新窗口分别记录。

**该批已执行的定向 AWS 只读清单（历史范围）**

固定 `techlong-sandbox-user`，账号 `402010193138`、用户 ID `AIDAV3GNMXTZEO7SHLC2X`。两栈仅指以下完整 ARN，所有 EC2／CFN／ELB／ACM／RDS 请求在 `ca-central-1`，IAM 走全局端点。以下上限合计 **27 次**，其中已有证据过期才触发的最多 5 次。

- **固定身份 1 次**。区域 STS `GetCallerIdentity` 1 次。账号、ARN、用户 ID 全匹配才启动各分支。
- **两栈基线与争用最多 6 次**。`DescribeStacks`、`ListChangeSets` 对每栈各 1 次。平台 `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-platform-hosting-v1/c4bf36b0-cf13-11f1-b94e-06ffda9fc5c7`；Cell `arn:aws:cloudformation:ca-central-1:402010193138:stack/techlong-sandbox-cell-sandbox-1/b64a20f0-c8a0-11f1-8aeb-02f47cc20dc1`。只投影状态、时刻、RoleARN、Cell 的 CertificateArn／ControlTrustStoreArn、指定参数／标签保留所需字段和变更集状态。对身份和状态均匹配的栈，若其原模板现场回执已过期，分别只发 1 次 `GetTemplate(TemplateStage=Original)`，在内存复算摘要并匹配现有本地原件，模板正文不另存。已有可用回执直接复用。出现基线漂移则标记该栈阻塞，提交候选保持已核的版本。
- **两座 VPC 现有网络 6 次**。`DescribeSubnets`、`DescribeRouteTables` 各 1 次，`vpc-id` 仅两个已列 VPC，`MaxResults=100`，核对所有现有网段是否挤占四个新 `/27`，以及旧主表、显式关联和公网路由基线。`DescribeNetworkAcls` 1 次，仅同一 VPC 集、`default=true`、`MaxResults=100`，核对原方案默认继承的 ACL 及无状态回包。`DescribeSecurityGroups` 1 次，仅 `sg-0df75af0d0661492a`、`sg-0c6090493d3e41653`，核对租户原公网来源规则。`DescribeVpcAttribute(enableDnsSupport)` 每 VPC 各 1 次，核对两侧使用私有 AWS 端点名称的 VPC DNS 先决条件。
- **内部入口与信任 3 次**。用 `Names=[techlong-sandbox-cell-private-v1]` 的 ELBv2 `DescribeLoadBalancers` 1 次核对名额，准确名称的 `LoadBalancerNotFound` 记为名称空闲观测。Cell 参数与已锁历史 ARN 吻合后，ACM `DescribeCertificate` 1 次仅 `arn:aws:acm:ca-central-1:402010193138:certificate/6d1f2880-9f83-449c-930a-6b17516ef49d`，核验签发状态、期限和域名覆盖；ELBv2 `DescribeTrustStores` 1 次仅 `arn:aws:elasticloadbalancing:ca-central-1:402010193138:truststore/techlong-sandbox-control-v1/aa1771fd0469cc44`，核对状态及 CA 数。参数不符时记录缺项，停止该依赖项。
- **Cell 角色 6 次**。IAM `GetRole`、`ListRolePolicies`、`ListAttachedRolePolicies` 各 1 次，仅 `TechlongSandboxFirstAcceptanceCellExecutionRole`，核对 ARN、稳定 ID `AROAV3GNMXTZESNMKM56K`、CloudFormation 信任及策略集合。身份匹配且名称清单含历史策略时，`GetRolePolicy` 1 次仅原角色的 `FirstAcceptanceCellResourcesV1`。边界绑定吻合时，`GetPolicy` 1 次仅 `arn:aws:iam::402010193138:policy/TechlongSandboxFirstAcceptanceCellExecutionBoundary`，然后 `GetPolicyVersion` 1 次仅刚返回的同一准确边界默认版本。策略值仅以相关动作、限制及摘要记录；其他或漂移的策略记缺项，保持该批对象范围。
- **两套已命名的候选 RDS 元数据 2 次**。`DescribeDBInstances` 各 1 次，仅 `techlong-sandbox-control-pg16`、`techlong-sandbox-tenant-pg16`，核对若已存在的 VPC、子网／SG、私有端点、端口与可用状态；不存在时登记对应安装依赖。数据库 TCP、SQL 和凭据读取均为零。
- **定向到期刷新最多 3 次**。如待用的 19:14 实际 VPC、精确连接或处理器观察按手册不足以覆盖本批窗口，仅对已到期或将到期且仍需的项目各刷新 1 次。`DescribeVpcs` 同一组两个完整 VPC ID；`DescribeVpcPeeringConnections` 请求方和接受方均筛选同一两个精确 ID、所有状态、双方向、`MaxResults=5`；`DescribeType` 仅 `Type=RESOURCE`、`TypeName=AWS::EC2::VPCPeeringConnection` 的区域默认版本。任何连接或其他意外目标停止新建候选的相依判断。保留每个旧观察时刻和原到期。

批次在批准并一次预检固定登录缓存后开窗 **15 分钟**，缓存须覆盖完整窗口。每个准确请求只尝试一次、最多一页，`AccessDenied`、错误、漂移及未完整返回分别登记。同一身份下的无依赖项继续。身份不符或剩余时间不足则停止受影响操作，窗口截止全停。固定调用上限涵盖全部依赖分支，未用额度不挪作重试、翻页、模拟或其他枚举。只读批准不含登录刷新、Secret 值、IAM 变更、写 AWS、安装、还原服务、真实连接或领取。

**当时的安装决定（历史）。** 下述双栈 Original 读取及原待确认事项归属独立任务阶段。最近一次现场复核只向两栈各读一次 `Original`，原始字节和 SHA-256 均通过。用户已确认两库拟选规格和费用基准、Cell 最小补件和两栈网络范围。剩余候选和适用范围见同一清单。RDS 安装、环境实连及试装仍待批准。[现行试装范围](#t42-i4-consolidated-trial-approval) 现行入口见[第 6.1 节](#first-open-current)。

<a id="t42-environment-t5-first-open"></a>

#### T4.2 调整验收边界，T5 按单验证开通（2026-11-25，温尼伯）

**完成项及证据。** 按用户本轮决定，从 T4.2 试装清单和 T4.4 通过条件移除专用隔离 ECS 验收任务。既有代码、任务包和离线测试回执留作历史，后续无需为它补写代码、任务定义、测试或角色。T5 复用正式开通流程完成一单验收。[原任务包及离线回执](#t42-i4-network-local-completion) · [五项环境核对表](#t42-i4-network-install-decision)

**范围与剩余。** 本轮只同步执行手册、主线和本节的验收口径。业务代码改动、AWS 调用、数据库连接和任务领取均为零。T4.2 安装候选仍为**进行中**，待核准环境清单并在批准后取得安装和环境实证。T4.3 保留逐库切换与对账，T4.4 复核最终私网及出站阻断。T5 待 T4 通过及一单单独批准。

当轮继续点为将环境试装清单一次提交审批。当前状态见本节顶部。[环境试装清单](#t42-i4-consolidated-trial-approval)

**同日文档复核。** 已对照执行手册、主线状态、总方案和原草案。三处当前阶段、安装决定和唯一下一步逐字一致。四份文档现行段落的 139 处本地引用均可定位，`git diff --check` 通过。切库前后的环境回执、试装撤回后的实际状态和 T5 的正式任务回执分别归入对应检查点。原草案保留原文并标出现行规则。本次只修订文档，AWS 调用、数据库连接、IAM 变更及 ECS 任务启动均为 0。T4.2 安装候选仍为进行中，唯一下一步见本节顶部。[当前检查点](#first-open-current)

**统一清单提交回执（2026-11-25，温尼伯）。** T4.2「安装候选」继续进行。已在本节提交单份环境试装清单，核对两份 Original、双库渲染、Cell 最小补件、分段网络模板、封存区域价目和保库撤回。已集中登记拟选规格、持续费用、权限缺口、环境验证位置缺证及两小时窗口和撤回条件。已同步执行手册与主线顶部，本地整理符合本轮范围。AWS 调用、IAM 变更、数据库连接尝试与成功、数据库读写、发布、试装、ECS 启动和任务领取均为 0。剩余审批项见清单。唯一下一步是等待用户一次确认选型、授权、环境验证位置、费用及试装和撤回窗口。[统一审批清单](#t42-i4-consolidated-trial-approval) · [当前检查点](#first-open-current)

**部分确认及补齐回执（2026-11-26，温尼伯）。** 用户确认两库拟选规格和费用基准、Cell 最小 ELB 补件及两栈网络范围。已在同一清单回填平台 I3 身份候选、Cell 角色权限缺口和拟议路径、端点逐 VPC 清单及预算、既有运行位置缺证、旧 Sandbox 租户归属、两库 7 日复审和具体试装时段。本地证据只用于 Sandbox 账户 `402010193138`、`ca-central-1` 的计划核对，AWS 调用、数据库连接尝试与成功、SQL、IAM 变更、发布、试装、ECS 启动和任务领取均为 0。保留 T4 环境验收和 T5 单笔正式开通边界。已同步执行手册、主线顶部及本节候选行。T4.2 保持进行中。唯一下一步是等待用户一次确认 I3 权限路径、端点预算、既有验证来源、租户和保留期限以及试装撤回窗口。云端读取、写入、实连和试装按准确范围另批。[统一清单](#t42-i4-consolidated-trial-approval) · [当前检查点](#first-open-current)

<a id="t42-ecs-console-logging"></a>

#### T4.2 三类 ECS 容器日志转发调整（2026-11-26，温尼伯）

- **完成项。** T4.2 平台 Web 和临时开通任务的候选渲染，以及租户 API 的原生 RDS 渲染，均省略 ECS 日志配置。Launcher 和 Inspector 的相关校验接受字段缺省，拒绝配置的日志驱动和 FireLens；继续核对镜像摘要、命令、角色、网络、固定登录及本单资源。旧定义、已有云端日志组及 Lambda 自身日志按原范围保留。Worker → Management → Inspector 继续用原控制库接口写入按实例和执行编号关联的步骤、结果和失败原因，管理员入口仍调用同一实例查询。 [平台任务定义](../ops/platform-hosting-v1/first-open-task-definitions.ts) · [Launcher 校验](../ops/platform-hosting-v1/first-open-launcher.ts#L146) · [租户渲染及核验](../lib/deployments/execution/single-tenant-workload-strategy.ts)
- **离线证据。** 现有 I2 绑定测试使用生成的两类平台定义，核对 Web 其余字段一致，并由模拟 DescribeTaskDefinition 将开通定义交给真实 Launcher 校验，命令和网络参数保持原绑定。租户渲染测试核对生成定义省略日志配置，Inspector 的拒绝用例覆盖 `awslogs`、FireLens 及额外日志目的地。模拟成功和迁移失败均经原写入接口及管理员 GET 按实例回读，核对执行编号、步骤顺序、失败原因、其他实例无匹配及查看操作的只读性。定向结果 125 通过、0 失败、1 项需 PostgreSQL 的旧测试未运行。定向 ESLint 和差异检查通过。使用原 TS 配置对 865 个当前源码文件类型检查通过。归档 `outputs` 中复制的旧 SDK 类型冲突会影响未过滤的全工作区 `tsc`，本次源码范围的类型检查排除归档目录。 [I2 离线试例](../tests/t42-first-open-i2-binding.test.mjs#L75) · [租户生成](../tests/deployment-s3-worker.test.ts#L597) · [Inspector 拒绝试例](../tests/ecs-first-open-inspector.test.ts#L88) · [原接口模拟回读](../tests/deployment-s3-worker.test.ts#L731)
- **费用和范围。** 统一清单按平台 9 个、Cell 3 个区域接口端点重算，双 AZ、730 小时、全部新建时端点约 USD 192.72/月，加两库约 USD 224.88/月。旧 14 个端点估算保留。端点共享、限时开通、NAT 保留为另案。实际 AWS 调用、数据库连接尝试及成功、ECS 启动、IAM 变更、发布和订单领取均为 0。证据来自本机渲染、模拟 SDK 和模拟数据库语句适配器。 [现行统一清单](#t42-i4-consolidated-trial-approval)
- **当轮收尾及原下一步（历史）。** 本地日志检查点通过，T4.2 安装候选仍为**进行中**。回到原环境试装清单，等待一次确认 I3 权限路径、端点预算、既有验证来源、租户和保留期限以及试装撤回窗口。实际云端动作按准确范围另批。 [当前检查点](#first-open-current)

<a id="dedicated-first-open-history"></a>

#### 原方案留档：每单启动一个临时 ECS 任务

此处保留变更前的执行方式、模块、安装边界、阶段标准及安装候选证据索引。原方案当时的继续点与批准只供追溯。[Web 子进程变更方案](saas-first-open-web-child-process-change.md)

<details>
<summary>展开原独立开通 ECS 方案及原 T4.2 候选记录</summary>

**原第 2. 一个开通任务，内部按顺序执行三个步骤**

**同一份平台镜像有两个入口：一个运行常驻的 SaaS 网页服务，另一个只处理管理员已批准的单个实例。** 两者在同一个 ECS 集群中运行，但不是同一个容器。

1. **付款时不启动开通容器。** 客户付款成功，平台只登记「待开通」实例；管理员没点批准，这一单就继续等待。
2. **点击批准后才启动。** 管理员在该实例记录上点击「批准并开通」，服务端确认批准成功后，调度器才启动一个临时 ECS 任务：一个容器、一个进程，只处理这一单。重复点击不会再启动一个。
3. **处理结束，退出的是开通容器。** 成功时先记录「已开通」再退出；失败或结果不明时记录最后确认的进度，停止执行，不自动重跑。SaaS 网页保持运行，成功开通的租户 API 也继续提供服务。客户以后访问网页或 API，不会再次触发开通。

以下三个名称只是临时开通进程内部的代码步骤，不是三个任务、三个入口或三个 IAM 身份：

| 顺序 | 内部步骤 | 工作 |
|---|---|---|
| 1 | Worker：领取 | 核对批准、实例归属、首版和执行条件，原子领取这条任务，取得并维护租约。 |
| 2 | Management：开通 | 确认该实例获分配的租户库归属正确且为空，恢复固定基线、执行架构迁移并启用租户登录。准备首代 Secret，通过受控 CloudFormation 入口部署租户 API，等待就绪并下发配置。 |
| 3 | Inspector：技术自检 | 同一进程重新读取数据库、栈、运行镜像、API 就绪和配置，与本单期望值比较。自检通过才原子激活并读回结果；不通过则记录原因，不报成功。 |

三个步骤通过本地函数传参和返回值衔接，使用同一执行编号；阶段进度和已确认的资源引用持久化到 SaaS 控制库。**不启动独立 Inspector 或 Management，不等待跨任务就绪信号、邮箱或第三方签名回执。** 自检仍须读取实际状态，不能把上一步的成功返回当作核验，也不把自检记录标为“独立核验通过”。开通容器退出后，租户 API 继续运行。

**原第 3. 一单怎样完成**

1. **付款 → 登记任务。** 复用验签、订单／会话／金额绑定和去重逻辑。Sandbox 复用既有待审任务；普通购买路径须单独证明“付款已提交但任务交接失败”可按原订单补齐，不能要求再次付款。浏览器回跳不作为付款证明。
2. **点击该行「批准并开通」→ 判断是否已在执行。** 服务端先校验审批权限和实例归属，再在同一数据库事务内按实例判断：已有待调度或执行中的记录，返回其执行编号和当前步骤，不创建新执行；没有活动执行，且订单已付款、实例待开通、任务仍可领取，才记录批准人、时间、目标版本和执行编号，登记启动意图及首条日志。不能靠页面禁用按钮代替服务端判断；两名管理员同时点击也只允许一次启动。
3. **调度 → 启动一个开通任务。** 只处理按钮批准后已提交的启动意图；每个执行编号对应一个稳定的 ECS `clientToken`，一次 `RunTask` 请求的 `count=1`。保存 task ARN 和状态。客户不能指定镜像、命令、角色或网络；Web 重启、多副本或按钮重复提交不能产生第二次开通。
4. **单进程执行：Worker → Management → Inspector。** 按第 2 节的顺序直接调用。每个新副作用前核对租约和资源归属；前一步失败不进入下一步。沿用原属栈管理 AWS 资源，不新增第二套直接创建器。
5. **自检通过 → 原子激活。** 用本次实际观测的结果绑定任务、执行编号和首版；原子写入实例 `active` 和访问地址、部署 `ready`、任务 `succeeded`、首版 `revision=0`。由同一开通任务读回提交结果，并核对客户页面所用状态来源。

| 编号／落点 | 输入 → 处理 → 输出 | 可以查什么来确认已接好 |
|---|---|---|
| M1 管理后台：[实例列表](../app/admin/instances/page.tsx)、[实例详情](../app/admin/instances/[instanceId]/page.tsx) | 每条待开通记录显示「批准并开通」「查看开通过程日志」。前者只提交实例 ID；后者只读取该实例日志。批准成功后显示执行编号、状态、当前步骤。失败后仍能从同一实例查看日志。 | 付款不点按钮时没有执行；执行中再点返回原进度；查看日志没有写入或调度。 |
| M2 服务端批准处理＋控制库 | 从登录会话取得管理员身份，从数据库读取订单、工作区、任务和版本，不信任浏览器传入的付款状态、镜像或权限。按实例串行判断是否已有活动执行。有则返回原编号；无则在同一事务写入批准、启动意图和首条日志。 | 并发批准同一实例只产生一条活动执行；事务中断时不会留下“已批准但找不到执行”的半条记录。 |
| M3 调度器＋ECS 适配 | 读取 M2 已提交的启动意图，以执行编号作为稳定去重依据，向固定任务定义请求一个 task。持久化确认返回的 task ARN；明确被拒时记失败，结果不明时记最后已知状态，不以新编号再启动。 | 用模拟 ECS 检查实际发送的参数、调用次数，以及调度器重启后同一执行能否被找回。 |
| M4 镜像＋开通入口 | 默认命令仍启动 Web。后台入口仅接收执行编号，装载固定配置并核对批准，再按 Worker → Management → Inspector 顺序调用同一进程内的函数。不得依赖本机源码目录、GitHub 凭据或 runner 注入的文件。 | 用同一镜像摘要分别启动两个入口。记录实际加载的迁移程序、基线版本、证书及 `pg_restore` 版本；缺依赖在触碰租户资源前失败。 |
| M5 数据库过程日志＋查询接口 | 复用能表达实例、执行编号、步骤、发生时间和结果的现有记录；不足才补字段。关键阶段结束记结果，失败追加去敏错误码和一句原因。查询按实例授权，再按本次执行编号与事件顺序显示，不混入其他单。 | 注入“建库成功、建栈被拒”故障，从后台能看到最后成功步骤及首个失败步骤；日志不含凭据、SQL 正文或客户数据。 |
| M6 技术自检＋完成回写 | 对比本单期望值与实际数据库身份、栈、ECS 镜像摘要、API 就绪和配置，再原子写入实例、部署、任务及初始版本绑定。提交后读回；管理页面与客户页面使用一致的最终状态。 | 注入错误镜像或健康检查失败，不能显示「已开通」；正常时实例 ID、可访问地址、版本和执行编号均能对应同一单。 |

**原第 5 节的权限和基础设施边界**

- **不新增集群、不新增常驻 worker、不改变客户 API 的运行位置。** 每单唯一的临时开通任务按运行时间产生计算等费用，成功或失败均按本次任务的退出条件结束。任务超时不是自动删库、删客户栈的许可。
- ECS 拉取镜像和注入固定版本登录凭据所用的**任务执行角色**，与容器内程序调用 AWS 所用的 **IAM 任务角色**分开。Web 不获得直接建库、建栈或读取租户私密材料的能力。单一后台任务拥有三个步骤所需权限的最小并集，管理会话仅在需要时建立并关闭。管理员密码不得嵌入镜像，Web 不得转授这些操作的通用能力。
- **调度权限不能成为间接管理员权限。** 不给 Web 任意 `iam:PassRole`，也不能只限制任务定义却允许通过 ECS overrides 任意换命令、环境或角色。安装前要证明启动入口只接受执行编号和固定启动方式，任务内部再次验证批准与领取；如直接授予 Web 的权限不能保证边界，复用或增加一个只接受固定输入的启动入口，不向公网 Web 开放通用 `RunTask`。
- 沿用原 CloudFormation 栈的资源归属和私有证据位置。按第 5.2 节分别记录环境验证和 T5 正式开通任务的实际访问。数据库切换在获批的迁移窗口执行。日常版本发布（D2）、节费工具和买卖双方业务功能沿用既有范围。[私网连接清单](#private-network)

**原第 5.1 安装前逐项对照：谁调用谁、能做什么**

| 编号／对象 | 允许的用途 | 明确禁止／核验依据 |
|---|---|---|
| I1 原平台集群、Web 服务、任务定义 | 复用集群、ECR 仓库和 Web 服务。Web 和开通任务均固定到已发布的平台镜像摘要。Web 用原默认命令，临时任务用固定开通命令。租户 API 使用单独批准的后端镜像摘要。 | 新增按单运行的任务定义。核对模板差异、两个入口、CPU／内存、网络及目标摘要。三类新容器定义均省略 `LogConfiguration`，禁止日志路由器或日志转发目的地。 |
| I2 Web／受限启动入口 | 验证本条批准；只允许在原集群运行固定任务定义及传递明确列出的角色。若必须用受限启动入口，Web 只交执行编号，由该入口组装固定参数。 | 负向核验：不能任意换命令、镜像、角色、子网，不能直接建库或改租户栈。若无法证明这些限制，不能把通用启动权限直接发给 Web。 |
| I3 ECS 任务执行角色、程序角色和数据库登录 | 执行角色负责拉镜像和注入获批的固定版本凭据。程序角色只访问本单基线、配置和受控 CFN 等必要 API。Web、租户 API、开通管理、只读核验及迁移管理按用途取得各自的数据库权限。在 RDS DB 实例启用 IAM 数据库认证时，将 `rds-db:connect` 绑定到该实例的 `DbiResourceId` 和授权的数据库用户名。 | 从真实调用身份核验实例、库、用户、允许动作及拒绝其他目标的结果。Web 只获取其业务所需权限，迁移管理身份仅在获批窗口使用。三个代码步骤共用一个任务角色。[RDS IAM 数据库权限](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.IAMPolicy.html) |
| I4 数据路径与存储 | Web 和调度器访问控制库，租户 API 访问自己的租户库。临时任务按本单访问两库、必要 AWS API、固定证据存储和租户 API。 | 按第 5.2 节分阶段核对目的地、端口、DNS、TLS 和调用身份。开通任务使用私有子网，关闭公网 IP，安全组入站留空。 |
| I5 成本与退出 | T4 核对正式任务的退出条件和预计费用，T5 记录本单实际开始、退出时间、原因和状态。审批材料列出两套 RDS、存储与备份、接口端点的数量和可用区、跨区传输及必要内部入口的费用。 | 对比原公网候选与私网方案的常驻费和用量费。专用 NAT、EIP 及防火墙按第 5.3 节核对，客户 Web 和 Cell 的共享费用单列。[PrivateLink 计费](https://aws.amazon.com/privatelink/pricing/) |

**原 T4.2、T4.4 和 T5 通过条件**

| 阶段 | 唯一交付 | 怎样算通过 |
|---|---|---|
| T4.2 安装目标环境并验证切库前置条件 | 在获批范围内交付可供各应用连接、可恢复的目标 RDS 环境。 | 先接好 ECS 启动、任务内数据库／AWS 适配和 task ARN 绑定，离线验证含 RDS CA 的候选镜像以同一摘要启动两个入口。核准 I1–I5 的差异、费用、期限和回退点后，安装目标 RDS、任务定义、角色和必要私网。从已有且获批的适用位置验证两库的私网连接、TLS、权限、备份恢复及迁移通路，业务写入端仍指向源库。此阶段只验环境，专用隔离 ECS 验收任务退出范围。 |
| T4.4 切库后私网环境验收 | 在最终子网、路由、安全组和角色配置下复核开通依赖的私网环境。 | 按第 5.2 节从已有获批位置验证允许的连接及 GitHub 等出站拒绝项，记录实际来源。按第 5.3 节核对旧配置，获准退役的专用资源清理后复验。客户任务领取数为零。 |
| T5 单实例真实技术验收 | T4 通过后，另批一条已付款且仍可领取的 Sandbox 任务，走正式流程完成首开。 | 关闭该单旧执行来源，管理员批准一次。一个开通容器依次运行 Worker → Management → Inspector，一次领取。核对实际租户 RDS、后端镜像、配置生效及 API 就绪，原子激活后回读首版和客户页面，记录实际 task ARN 和退出结果。 |

**变更前第 6.1 节的安装候选行及证据链接**

| 里程碑／检查点 | 进入条件和本步允许范围 | 通过时应填的证据 | 当前状态／证据 |
|---|---|---|---|
| T4.2 · 安装候选 | T4.1 通过。在本地完成 AWS 运行适配、准备 I1–I5 差异。本地编制候选，可引用已获准的 CI、发布及定向只读回执。新增现场读取按当轮批准范围执行。真实 RDS 实连归入下方“切库前验证”。 | 同摘要镜像双入口回执、按调用方列明两套 RDS 的预期绑定，以及逐栈变更、权限、私网、费用、时限和回退点。 | **进行中**。前版 I1 正式镜像、OS 门槛及断网双入口和 I2 Launcher ZIP 已验收。`3ba416ae…` 首次 Cloud Worker 通过。`cae78690…` 首次实例发布 CI 三项通过。两座原栈两段定向只读及 I1–I5 本地对照通过，平台与 Cell 的完整 `Original` 都已按既有只读回执离线核验。区域 PostgreSQL 16.14 可用，现有 5 个子网均不合格，指定端点筛选结果为空。两 VPC 最小私网增量已离线核对。I4 RDS 租户 ECS 私网绑定和独立回读通过 105 项定向离线回归。新 I1 镜像 `sha256:9c425192…` 双入口及本地 OS 门槛通过，HIGH 0、CRITICAL 0。新 I2 Launcher ZIP `f44532a5…` 通过解包和私有子网验证。正式源码候选 `63f3a459…` 已锁定且正式 CI 范围只读核对通过。一次普通快进与准确 SHA 的首次 CI 已完成，3 个工作流、5 个任务全部成功。上一轮 I1 正式镜像 `sha256:cbbbf701…` 通过归档核验、同摘要 OS 门槛与原来宾断网双入口。两份准确原件的 I1–I5 逐栈对照完成，已渲染的增量无资源、参数、输出键冲突。I4 已通过公开业务入口与私网 HTTPS／mTLS 分别绑定的本地验收。Cell 内部 ALB、两个监听器、输出和任务安全组的最小本地片段已验算。平台开通任务专用安全组与双向 `/26` 绑定已本地核对，物理安全组、互通连接和实际路由待证。I4 首次预检在开窗前因登录缓存过期停止。用户刷新后，第二份获批清单完成 STS 1 次和 EC2 1 次，两座指定 VPC 的对等连接查询完整返回 0 条。平台栈单项对等连接增量及双向 `/26` 接入前提通过离线结构核验。执行角色与生命周期权限核对范围已离线封装。首次角色读取因固定缓存过期在开窗前停止。刷新后另获批准完成 STS 1 次与 CloudFormation 1 次，证实当前平台栈未关联服务角色。已离线锁定同一 IAM 用户为创建和执行的候选调用者，保持省略 `RoleARN`。获批首段三项只读完成，指定 IAM 用户未关联权限边界，区域资源类型有声明动作但缺版本字段。本地确认两个版本字段不适用于原生公开类型，已固定区域默认 Schema 的观察证据。固定调用者的身份策略上下文键只读清单已离线封装。原上下文键清单获批后核对时已超出原开窗截止，本轮凭据与 AWS 调用均为 0。独立上下文键清单获批后在开窗前因固定缓存过期停止，AWS 调用 0。用户刷新并新批准后，独立 STS 与 IAM 各读取 1 次，明确返回 0 个上下文键名。已离线封装该用户的直属策略与群组成员关系定向元数据范围。首次因固定缓存过期仅做本机预检。用户刷新并新批准后，指定用户元数据四项只读完成，结果为 1 项直属托管策略、0 项内联、1 个群组。已离线封装准确群组托管与内联策略元数据只读清单。获批群组策略元数据首次因固定缓存过期在开窗前停止。用户刷新并新批准后四项只读均完成，确认 `Administrators` 关联 `AdministratorAccess` 1 项、内联策略 0 项。已离线封装两份已确认托管策略的默认版本及对应正文只读清单。获批五项只读均完成，核验 `AdministratorAccess v1` 与 `AWSBillingReadOnlyAccess v30` 的默认标记及正文。已离线逐项对照 17 个动作及权限缺证。17 个动作的公开服务授权参考已核对。用户刷新后，I4 获批五项事实刷新均通过。单资源候选的最小有效权限复核范围已离线封装。I4 获批整批实读 24 次，22 项完成校验，3 项复用。现场 Cell 角色缺少拟建内部 ALB 的匹配授权，两份 Original 原始字节尚未核验，两套候选 RDS 不存在。本地四段变更及回退、角色补件、原件保真读取、隔离验收与费用期限候选已封存。隔离 ECS 任务包、双库 SG 绑定、保留 RDS 的撤回与统一待批范围已封存。平台与 Cell 各一次 Original 保真复核均通过。既有隔离 ECS 包及离线回执留作历史。租户开通结果转入 T5 正式流程验收。用户已确认两库规格和费用基准、Cell 最小 ELB 补件及两栈网络范围。已回填 I3 权限路径、两侧必需端点和预算、既有验证来源缺证、租户库名及保留复审和具体日历候选。本地 ECS 日志调整已通过离线验收。控制库业务日志保留，三类新容器省略日志驱动，区域接口端点预算按 12 个核算。安装仍待批准。唯一下一步是回到原环境试装清单，等待一次确认 I3 权限路径、端点预算、既有验证来源、租户和保留期限以及试装撤回窗口。云动作按准确范围另批。[日志调整回执](#t42-ecs-console-logging) · [统一审批清单](#t42-i4-consolidated-trial-approval) · [本轮范围调整](#t42-environment-t5-first-open) · [双栈保真回执](#t42-i4-network-original-recheck-result) · [统一待批事项](#t42-i4-consolidated-trial-approval) · [本地补缺回执](#t42-i4-network-local-completion) · [合并实读回执](#t42-i4-network-read-batch-result) · [预检停止回执](#t42-i4-network-read-precheck-stop) · [合并验收](#t42-i4-network-install-decision) · [有效权限复核范围](#t42-i4-peering-effective-permission-scope) · [五项现场回执](#t42-i4-peering-facts-refresh-result) · [预检停止和新清单](#t42-i4-peering-facts-refresh-source-expired) · [事实刷新待批回执](#t42-i4-peering-facts-refresh-scope) · [服务授权参考回执](#t42-i4-peering-service-authorization-reference) · [权限对照回执](#t42-i4-peering-permission-matrix) · [托管策略实际回执](#t42-i4-peering-managed-policy-result) · [原托管策略版本及正文范围](#t42-i4-peering-managed-policy-scope) · [群组策略元数据实际回执](#t42-i4-peering-group-policy-result) · [群组预检停止及新清单](#t42-i4-peering-group-policy-source-expired) · [原群组策略元数据范围](#t42-i4-peering-group-policy-scope) · [用户元数据实际回执](#t42-i4-peering-user-metadata-result) · [元数据预检停止及新清单](#t42-i4-peering-user-metadata-source-expired) · [原用户元数据只读范围](#t42-i4-peering-user-metadata-scope) · [上下文键实际回执](#t42-i4-peering-context-read-result) · [固定缓存过期及新清单](#t42-i4-peering-context-new-cycle-source-expired) · [独立的新只读清单](#t42-i4-peering-context-new-cycle) · [超时停止回执](#t42-i4-peering-context-window-expired) · [原上下文键清单](#t42-i4-peering-context-scope) · [原生类型声明复核](#t42-i4-peering-native-type-evidence) · [权限证据实际回执](#t42-i4-peering-permission-read-result) · [调用者与权限证据范围](#t42-i4-peering-permission-scope) · [角色实际回执](#t42-i4-peering-role-read-result) · [角色预检停止及新清单](#t42-i4-peering-role-source-expired) · [角色核对范围](#t42-i4-peering-role-scope) · [最小对等连接增量](#t42-i4-peering-candidate) · [实际只读回执](#t42-i4-peering-read-result) · [预检停止及新清单](#t42-i4-peering-source-expired) · [原只读范围](#t42-i4-peering-read-scope) · [专用安全组与双向路由回执](#t42-i4-task-network-bindings) · [Cell 私网入口模板回执](#t42-i4-cell-private-ingress) · [I4 双入口回执](#t42-i4-ingress-separation) · [逐栈差异与缺项](#t42-i1-i5-stack-diff) · [平台 Original 核验](#t42-platform-original-local) · [上一轮 I1 正式复验](#t42-i1-i2-current-formal-dual-entry) · [PG16 推送与 CI](#t42-i1-pg16-first-ci) · [原 I2 打包](#t42-i2-launcher-zip) · [原栈只读回执](#t42-original-stacks-read-c) · [第二段只读回执](#t42-second-metadata-read-b) · [最小私网增量](#t42-minimal-private-network) · [租户 ECS 私网回执](#t42-tenant-ecs-private-subnets) · [同摘要双入口回执](#t42-i1-private-subnet-refresh) · [同摘要 OS 扫描](#t42-i1-os-scan-9c425192) · [新 I2 封装](#t42-i2-launcher-private-subnets) · [当前源码锁定](#t42-i1-i2-current-source-lock) · [正式 CI 只读范围](#t42-i1-i2-current-ci-scope) · [获批执行](#t42-i1-i2-current-ci-execution) |

</details>

<a id="t42-web-child-change"></a>

#### T4.2 安装候选变更记录（2026-11-26，温尼伯）

- **完成项与证据。** 已将管理员批准后在 Web 容器内按单启动一个 Node.js 子进程写入第 2、3 节，M3／M4、I1–I5、T4 至 T5 的验收条件及本节跟踪行按同一执行方式对齐。执行手册、主线顶部和原数据库草案已互相指向当前口径。[Web 子进程变更方案](saas-first-open-web-child-process-change.md) · [现行试装清单](#t42-i4-consolidated-trial-approval) · [执行手册](aws-auto-deployment-execution-runbook.md) · [主线](aws-auto-deployment-mainline.md)

- **范围与状态。** 本轮只修改文档。最后确认的动作是登记新方案、保留旧回执并核对三处继续点。T1–T3 和 T4.1 按原范围结案。T4.2 安装候选保持**进行中**，子进程启动、并发领取、异常中断与提交回读均待新证据。当前没有新版安装或正式开通回执。

- **剩余项与下一步。** 唯一下一步是由主线在获准的本地实现轮次接入 Web 子进程，并离线验证单次领取、异常中断及结果回读。 云端安装前另核 Web 共享角色、实际私网来源及费用，真实一单归 T5。[当前继续点](#first-open-current)

**判断进度。** T1–T4.1 和容器日志调整已取得各自原范围的证据。Web 子进程的本地实测归 T4.2。T4.2–T4.4 分别记录环境、逐库切换与最终私网，T5 整单通过才可记录该实例已在 AWS 开通。

**切换与退回。** 对同一单只保留一种执行来源。启用 Web 子进程前，核对旧开通 Lambda／独立 ECS 及 GitHub 路径的在途状态和领取权。中断或回退时保留原执行编号、租约、资源和回执，不自动切回旧入口重跑。GitHub 软件交付和租户 API 本身的 ECS 生命周期仍按各自流程执行。

<a id="t42-web-child-implementation"></a>

#### T4.2 Web 子进程代码与候选镜像离线验收（2026-11-26，温尼伯）

- **完成项。** 管理员按实例的批准事务提交后，由在控制库获得一次启动权的 Web 副本在自身容器启动固定 Node.js 子模块。给子模块的命令行仅含服务端 `executionId`。子进程核对宿主、持久启动回执和本单绑定，复用原租约、控制库日志及 Worker → Management → Inspector，同一进程内顺序执行和提交后回读。兼容迁移 `0014` 增加 Web 宿主、进程启动证明和退出记录，同一宿主可关联多笔执行。`0012`／`0013` 与旧 ARN 唯一约束和旧记录保留。生效的新单执行来源为 Web 子进程，租户 API 沿用其 CloudFormation → ECS 服务部署路径。[管理审批入口](../app/api/admin/instances/[instanceId]/first-open/route.ts) · [Web 进程监督](../ops/platform-hosting-v1/first-open-web-child.ts) · [固定子程序](../ops/platform-hosting-v1/first-open-child.ts) · [兼容迁移](../db/postgres-migrations/0014_first_open_web_child_dispatch.sql)

- **候选镜像证据。** 原 CentOS 来宾使用 VMware 启动。完整断网构建在镜像层写入时遇到空间不足，三次停止回执保留。以原已核验、Dockerfile 和两份 npm 锁一致的 `sha256:9c42519222858465ddf0d63140305d0eb51c2d36ba48c6a408cdac4ad515bb76` 镜像为底层，从本轮封存的 2,221 个源码文件重新断网构建 Web 和开通产物，生成新 Linux/amd64 候选。源码归档 SHA-256 `440e15cf9027bd1cc4dc95d95eb7a598457972f3b6113f175083af7099bc2f56`，镜像配置 `sha256:2709206362d919ee284a2cbc5f6e640ce49c356f4153d8676742438fe6a815a7`，本地清单 `sha256:b8066c4c75b32588039277cc4b06f53952987e5caf3299e7f4ecec7364ff9c52`，固定子包 SHA-256 `404795509c2c931f762f1519d54bd5bbc39a225537446ef70505f0ace53232eb`。同摘要 Web 默认 CMD 冒烟通过，覆盖健康、登录页、管理员及 API 门禁和 7 项浏览器资源。验收容器为 `--network none`、只读根，原始证据封包 SHA-256 `4cef59591f779216478a7656deaa6c3e2a32af643fa0dd6d3380a8728ae86ae7`，温尼伯 12:19:45.114 完成。[镜像与范围核验](../outputs/t42-web-child-image/host-evidence.verified.json) · [默认 Web 回执](../outputs/t42-web-child-image/proof/web-smoke.verified.json)

- **真实进程与模拟证据。** 同一镜像的合成验收加载默认 `start.mjs`、真实 HTTP 入口和管理员路由，挂载仅测试用的应用适配器，使用镜像内编译的子程序实现 IPC 启动证明与中断处理。核对真实 Web／子进程的 PID 和父子关系，未批准零启动，两个 Web 副本与并发点击同一单只启动和领取一次，同一宿主两单按 `executionId` 区分。合成依赖核对步骤顺序、迁移失败停在当前步骤、成功提交后回读和子进程退出后 Web 仍响应。实际 OS 创建失败、信号中断与 Web 重启用例保留最后确认点，重复请求未重跑。AWS、控制数据库、认证和业务资源由测试适配器模拟。镜像合成 TAP 1/1 通过，本机受影响定向回归 125 通过、0 失败、1 项需真实 PostgreSQL 的旧用例跳过。当前 868 个源码文件类型检查和定向 ESLint 通过。 [镜像 TAP](../outputs/t42-web-child-image/proof/web-child.tap) · [进程断言](../tests/first-open-web-child-process.test.mjs) · [旧新记录及持久绑定](../tests/t42-first-open-dispatch-store.test.mjs) · [运行门槛及双单](../tests/t42-first-open-task-runtime.test.mjs)

- **实际范围与剩余项。** 本轮为本地实现、原来宾离线镜像及合成验收。AWS 调用、真实数据库连接和写入、IAM 或云网络变更、ECS 云端启动、旧开通 Lambda 调用、专用开通 `RunTask`、GitHub 客户开通派发、镜像发布及真实订单领取均为 0。`0014` 的实际应用、精确数据库授权、Web 宿主共享角色与凭据、私网目的地、成本及退出仍在安装评审范围内。T4.2 整体仍为**进行中**。唯一下一步是按实际 Web 宿主复核 I1–I5 的安装差异、权限、私网、费用和回退，整理试装清单供审批。[当前继续点](#first-open-current)

<a id="t42-web-host-install-review"></a>

#### T4.2 Web 宿主 I1–I5 本地安装复核（2026-11-26，温尼伯）

- **完成项及证据。** 按 Sandbox 账户 `402010193138`／`ca-central-1` 的现行 Web 子进程模型复核原两栈、当前承载和目标双库。已把停费状态、镜像和旧任务模板差异、`0014` 迁移门槛、共享 IAM 和实际调用范围、Stripe／RDS 兼容、Web 真实网络缺证、两种端点费用和可保库撤回边界回填同一清单。候选镜像离线证据和旧资源历史回执分别登记。[原试装清单](#t42-i4-consolidated-trial-approval) · [子进程镜像证据](../outputs/t42-web-child-image/host-evidence.verified.json) · [双栈 Original](#t42-i4-network-original-recheck-result)
- **范围对照。** 实际仅查阅本地源码、模板、价目和封存回执，更新本节、执行手册及主线顶部。AWS 调用、真实数据库连接和读写、IAM 变更、镜像发布、安装、真实订单领取均为 0。保留旧审批、停费状态、历史方案及未提交代码。
- **剩余项和唯一下一步。** 新版逐栈安装及撤回模板、共享角色及 `0014` 有效权限、支付与私网兼容、ECR 发布回执和准确运行位置仍缺。T4.2 保持**进行中**，暂不能执行安装。唯一下一步是等待用户一次审定清单中的共享 Web 权限、支付与私网边界，以及恢复、预算和撤回范围。实际云端动作按准确范围另批。[待审清单](#t42-i4-consolidated-trial-approval) · [当前继续点](#first-open-current)

<a id="t42-web-only-install-local"></a>

#### T4.2 Web-only 安装模板、原生迁移和分角色授权本地回执（2026-11-26，温尼伯）

- **批准范围与目标。** 用户确认共享 Web 角色按最小权限收口，保留 Stripe，并验证开通路径的 GitHub 拒绝。预期目标为 Sandbox `402010193138`／`ca-central-1` 的平台和 Cell 两栈以及 `techlong_control` 迁移结构。实际只用本地封存模板、合成网络和模拟数据库。恢复范围、费用、发布、现场读取及实际试装另审。
- **逐栈和撤回。** 从已核验的双栈字节生成停费下的 Web 私网前置和按条件生成的 Cell 路径、双库、原生 Web 及公网恢复候选。原生 Web 仍以默认 Web 命令运行，只有 Web 获得开通共享角色和固定的单笔子进程入口。当前本地已生成无服务启动的平台前置回执。模拟撤回在 ACK 不明时停住。确认审批冻结、子进程和不确定项归零后才滚动停用，按确认的 Web 任务和 Cell 监听依赖依次撤除本批入口，最后移除共享任务角色，保留双库及支撑路由。具体恢复、保留和撤回动作待另批。 [渲染与撤回](../ops/aws-sandbox/first-open-web-install-candidate.mjs) · [平台前置回执](../outputs/t42-web-only-install-local/platform-anchor.verified.json) · [合成配置回归](../tests/t42-first-open-web-install-candidate.test.mjs)
- **原生迁移和权限。** 离线固定 `0001–0013` 账本与现行 `0014`（SHA-256 `058745b05fba75c5a92823a816a71dfc8545d57fb929f10c53cbb4d115dd80dd`），保留 SQL 原字节。迁移入口模拟验证准确目标、PostgreSQL 16.14／TLS、对象归属、事务失败回滚、提交结果不明及新事务只读回读。Web、写入子进程、独立读者、Stripe webhook 和迁移者分角色授权，旧 Web 支付基线及 Stripe 例程恢复单独核对。IAM 候选把 Web／租户执行角色与共享 Web 任务角色分开，并锁定共享角色的按单栈、Secret 版本和归属动作。 [迁移计划回执](../outputs/t42-web-only-install-local/native-0014-plan.verified.json) · [SQL 授权回执](../outputs/t42-web-only-install-local/role-grants.verified.json) · [IAM 候选](../ops/aws-sandbox/first-open-web-iam-candidate.mjs)
- **支付及网络证据。** 原生 Stripe 用同一目标库的两个独立 TLS 登录。模拟结账只发起一次 Stripe 请求，有效签名回调完成并去重，无效签名在连接池前拒绝，旧 Neon 路径回归通过。Stripe Web 出站固定到 `api.stripe.com:443` 并拒绝重定向，子进程对 GitHub、内容域、Stripe 和其他非固定目的在出站前拒绝。候选还禁止公网默认路由及公网 IP，并要求单用途 Stripe 私网 DNS 和 TLS 转发证据。实际 ECS ENI、该私网路径和外部连通性均待核验。 [Stripe 回归](../tests/first-onboarding-purchase.test.mjs) · [运行时目的地回归](../tests/first-open-https-scope.test.mjs)
- **验证与范围对照。** 定向断网回归 94 通过、0 失败，1 项需真实 PostgreSQL 的旧用例按范围跳过。源码类型检查 871 个文件零诊断，定向 ESLint 通过，两个开通入口的本地 bundle 构建通过。此前真实子进程的同摘要镜像回执归其原源码，本轮未构建或发布整镜像。AWS、Stripe 实际调用、IAM／网络变更、ECS 启动、安装、恢复和真实订单领取均为 0。Neon、本地租户库、两套 RDS 和生产库的连接尝试、成功和实际读写均为 0，数据库启停和建库为 0。 [TAP](../outputs/t42-web-only-install-local/targeted-offline.tap) · [类型检查](../outputs/t42-web-only-install-local/typecheck.log) · [编译摘要](../outputs/t42-web-only-install-local/first-open-bundle-digests.json)
- **剩余项与唯一下一步。** 待补正式镜像／OS 门槛和 ECR 固定摘要回执、真实 `0014` 与 ACL、标准 RDS 执行身份和目标、实际 Web 与 Stripe 私网绑定、GitHub 现场拒绝及撤回依赖回读。T4.2 保持**进行中**。唯一下一步是等待用户一次审定原试装清单的恢复范围、费用、试装和撤回窗口，并确定可获批的现场取证范围。正式发布、现场验证和实际试装另批。 [原试装清单](#t42-i4-consolidated-trial-approval) · [当前继续点](#first-open-current)

<a id="t42-web-trial-decision-local"></a>

#### T4.2 原试装清单集中送审回执（2026-11-26，温尼伯）

- **完成项与证据。** 对照已封存双栈 Original、停费回执、现行 Web-only 安装与撤回条件和原区域价目。复算内网两小时、双库七日及接口持续费用，把恢复、预算、窗口和现场取证上限一次写入原表。候选范围为 Sandbox `402010193138`／`ca-central-1`，实际目标为本地文档和已有回执。 [集中待审](#t42-web-trial-decision) · [双栈原件回执](../outputs/t42-i4-network-completion/originals/original-resume-read-result.json)
- **范围对照。** 本轮仅本地读取、估算和同步文档。AWS 调用、真实数据库连接与读写、配置、IAM／网络变更、镜像发布、安装、启停、恢复和订单领取均为 0。原私网范围、两库规格、已确认 Cell 补件和历史批准保留。
- **剩余项与唯一下一步。** 安装材料仍缺正式镜像及 ECR 回执、有效权限与实际网络、现有验证来源、预算及完整退出证据。T4.2 保持**进行中**。唯一下一步是由用户一次确认原试装清单中的恢复、预算、时段与保留条件，并批准有上限的环境元数据只读范围。 云写及实际试装另批。 [当前继续点](#first-open-current)
