# SaaS 平台 AWS 部署工具通用化修改清单

同一版本的工具、平台镜像和租户镜像应能用于不同 AWS 商业区域和账号。每个环境维护一份 `target.json`。四项输入准备、可移植部署和完整开通的各自验收结果见部署手册。 [部署与删除手册](saas-platform-aws-deploy-and-delete.md) · [当前继续点](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-4)

已有环境的后台数据库权限及字段保护已通过离线验收和用户确认的最终独立审核。目标绑定有效时，`foundation:init` 复用已验证的固定 ECR 镜像运行本地打包的兼容迁移，按私网账本决定追加范围。应用代码随独立发布的 Web 镜像交付，Web 发布须验证当前 0031 就绪回执。实际控制库升级待批，T4.3 正式切换继续暂停。 [已有环境升级至 0031](saas-platform-aws-deploy-and-delete.md#existing-control-upgrade-0031)

## 1. 操作者需要提供什么

每个环境维护一个材料目录。首次安装的 `target.json`、`deploy.json`、准备和部署回执继续用于更新及平台基础设施删除。删除使用 `npm.cmd run foundation:delete -- <材料目录> --profile <Profile>` 默认只读预览，确认同一摘要后追加 `--apply`。物理归属由删除入口内部发现。该删除工具供开发测试环境止费，已批准 RDS 整实例及内部全部数据直接通过 AWS API 删除；SaaS 的独立租户资源先走自身退役，外部依赖仍阻塞平台删除。 [现行删除入口](saas-platform-aws-deploy-and-delete.md#3-删除平台基础设施)

准备工具在预览和相关写入前核对目标的实际栈和 Web。无目标栈的空环境使用 `install`。已有平台使用 `update` 和实际栈 ID。显式的旧 `install` 材料遇到同名栈或占用的 Web 服务时停止，原已批准部署继续使用自己的续跑证明。 [部署与更新流程](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)

| 来源 | 内容 |
|---|---|
| 操作者指定 | 一个由用户预先授权的 AWS 管理员 Profile、区域、平台域名和租户域名后缀。已有目标配置可继续使用并明确覆盖既有资源绑定。 |
| 工具派生或核实 | STS 实际账号和身份、经云资源归属与实际绑定确认的历史环境或稳定新命名、协调表、ECR、Web 任务执行角色及运行权限边界、RDS 加密模式和区域 CA、DNS 区、证书，以及两区四子网网络方案。按同一计划回填资源引用；部署阶段回读栈物理 ID、RDS 端点、实际加密密钥 ARN 和资源绑定。 |
| 每次发布提供 | 本版镜像摘要、固定版本 Secret 引用和目标控制库就绪回执。环境配置中只保存引用，密码由运行身份按已有机制取得。 |

首次安装可从不存在的材料目录开始。`foundation:prepare` 将 STS 身份、DynamoDB、私有 ECR、Web 执行角色及运行权限边界、RDS 加密密钥、VPC、网关、两区四子网、目标域名、ACM 公共证书和区域 RDS CA 绑定到同一计划。已有目标的明确绑定优先。执行后备份及回填，`foundation:config` 离线生成配置，`deploy.mjs plan` 核实资源及实际 RoleId，`apply` 按获批计划执行。数据库就绪、镜像发布及真实租户开通维持各自授权。删除以准确准备回执和依赖证据区分独占与共享资源，协调表、加密密钥和角色的最终退役仍有依赖核查与时序待补。 [短命令和人工材料](saas-platform-aws-deploy-and-delete.md#第-0-步准备域名证书和区域-ca)

基础设施部署成功后，以原材料目录和同一 Profile 执行 `foundation:control` 预览及 `--apply`，按已审计划自动接通控制库固定凭据、目标栈 ID 和执行权限。原始配置及基础设施计划备份保留，当前 `target.json` 与 `deploy.json` 一同更新，生成 `deploy-control.json`。随后从私网来源调用 `prepare-platform-control.mjs plan/apply`，自动读取区域 CA、RDS 托管管理员凭据并管理四小时验收会话。两套不同账号和区域使用相同绑定逻辑，实际 SQL 配置独立核验。新增固定费用按缺失标准 Secret 每个 USD 0.40/月计。[操作命令](saas-platform-aws-deploy-and-delete.md#50-目标配置部署和删除) · [验收回执](saas-first-open-ecs-migration-plan.md#foundation-control-automation)

资源复用以账号、区域、平台域名、租户域名和实际归属为依据。空材料目录可恢复具有一致证据的历史环境标识和名称；实际栈 ID、角色、VPC、子网及数据库绑定用于已有环境的更新。旧资源标签不足或候选冲突时预览显示具体受阻对象，需要操作者明确选择。托管区优先复用已委派且能够管理目标域名的父区；ACM 优先使用覆盖两项域名的有效区域公共证书；区域 CA 必须匹配官方 SHA-256、公开证书内容及精确 Secret 版本。共享资源依原有删除保护处理。

同一材料目录留存的 `delete/target.json` 可作为无标签历史资源的可选明确物理引用，必须与当前身份、区域、两项域名和独立云端环境证据一致，并在预览中绑定原文件摘要。仅有历史文件而无云端环境证据时停止。新安装使用同一管理员 Profile 的临时会话执行 CloudFormation，省略平台、Cell 服务角色 ARN 和删除专用身份。既有栈按准确物理 ID 与实际 RoleARN 保留服务角色，核查信任与必要的运行 PassRole，其余授权以实际 API 结果为准。已退役的历史角色保持原状，单独盘点后才可退役。Web 执行角色独立限定 ECR 和固定版本 Secret（含区域 CA）。已有运行角色和租户开通权限边界继续核验。若未安装环境的旧共享 Web 执行角色无法读取固定材料，则在同一批准计划中创建或复用专用运行角色，原角色保留。整套删除始终使用目标管理员；旧单租户退役仍使用既有 cleanupCallerArn。

RDS 新环境默认采用 `aws-managed-default`，首先只读查询 `alias/aws/rds` 的别名清册，并且仅按实际绑定的物理 KeyId 获取密钥信息。首次尚无实际别名绑定时允许 `kmsKeyArn: null`，模板使用 RDS 原生默认存储加密，创建后独立核查实际密钥 ARN；已部署实例及原模板密钥必须保持一致。已有显式客户管理密钥继续按原 ARN 处理，特殊需求可另行提供已获准的现有密钥。默认客户管理密钥的 USD 1.00/月费用已取消，公有托管区与 CA Secret 全新准备的固定新增费用按原基准为 USD 0.90/月，完整复用为 USD 0/月；已有资源费用及按量费用单列。 [实际准备操作和费用](saas-platform-aws-deploy-and-delete.md#第-0-步准备域名证书和区域-ca) · [本轮离线验收](../outputs/platform-foundation-legacy-iam/offline-acceptance.md)

开通输入在同一份 `target.json` 的 `firstOpen` 下登记。操作者提供拟用角色、租户镜像和既有外部资源的引用。平台与 Cell 的栈 ID、集群、VPC、ALB、RDS 实际端点与资源 ID 来自部署回读。运行时将部署绑定与控制库 `deployment_environments.policy.firstOpenEnvironment` 精确对照，审批、单次领取与原子激活沿用同一绑定。环境配置完整性、已验证发布目录和逐单资源交接属于独立验收条件。 [环境配置校验](../ops/platform-hosting-deploy-v1/permanent-target.mjs) · [开通绑定](../ops/platform-hosting-v1/first-open-environment.ts)

每个环境在同一份 `target.json` 顶层填写 `stripe.enabled`、`stripe.mode`、`stripe.publishableKey`。`foundation:prepare` 以当前账号、区域和环境归属准备两个独立 Secret，回填用途、固定版本和适用的客户管理 KMS 绑定。同一 Web 镜像在各环境使用自己的域名、控制库和 Stripe 账号。`firstOpen.installation` 继续保存环境级履约材料，支付就绪与自动开通分别判断。`firstOpen.stripe` 用于兼容既有部署。 [部署、轮换与停用](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment) · [当前检查点](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-update-web-guard)

已有环境使用 `mode=update`、已绑定的两个物理栈 ID 和本环境 Profile。当前目标、候选输出和上次验收版本各有路径。工具用原审批计划、当时的 Web 配置、成功回执和摘要接管历史，独立回读通过后才推进成功版本。相同模板、运行任务定义、控制库迁移和 Secret 固定版本复用同一历史版本。整套删除核对现场资源及归属。审核修正的实际 Web 配置比对、开通保护及关联业务数据逐表对账已通过离线联合验收。爱尔兰模拟环境停用支付、三户退役及整套删除后，加拿大及外部共享资源写入为零。 [历史与命令](saas-platform-aws-deploy-and-delete.md#已有环境增量升级和部署历史) · [本轮验收](../outputs/platform-stripe-phase2-audit/verification.md)

平台模板缺少 Web 声明时，`install` 与 `update` 共用目标 ECS 服务和任务检查。查询绑定本环境账号、区域、集群、服务名及任务定义系列。发现栈外同名服务、尚未退出的相关任务或无法证实清册完整时，准备工具停止执行。其他租户及平台的服务和任务不在查询范围。Stripe 第二阶段全部离线验收及独立审核通过。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-update-web-guard)

支付库使用相同的迁移顺序和列级授权适配各环境。0026 保留首次购买的唯一订阅绑定，允许同一订阅保存多条续费历史。0027 保存经独立核验的结算确认摘要。0028 补齐原始 Stripe 事件列级权限和人工核对原因。0029 在首次付款事务内固定已验签的事件 ID、事件类型和原始载荷摘要。空库与旧库通过正式入口校验账本、有效部分索引、支付列级权限和原生首购函数权限。续费和已有订阅付款只依赖本环境的控制库及平台支付配置。

两份 IAM 边界随环境配置。部署计划回读 Web 的实际身份、信任及托管策略版本。每单领取后只为本租户固定 Secret 版本配置专属 ECS 执行角色，Management、Inspector、轮换和单租户退役均核对同一物理角色。正式租户支付授权查找同环境、同工作区的批准版本，轮换和退役的资源归属也来自本环境独立回读。 [操作与审核](saas-platform-aws-deploy-and-delete.md#单租户退役)

后台控制库权限按本环境的迁移账本追加 0030 和 0031。各环境继续使用一份目标材料、实际栈及 RDS 绑定。新连接核对有效权限、授予来源、保护触发器及权益归属后签发新回执。发布工具将摘要与环境、数据库身份、角色及固定 Secret 版本绑定。历史回执继续供接管、盘点、回退核对及删除预览使用。 [部署操作](saas-platform-aws-deploy-and-delete.md#platform-stripe-deployment)

证书轮换继续使用该环境已核验的平台域名、Web 角色和租户资源绑定。操作者从本机调用相同入口，由现有 Web 核验本环境租户任务的私网 TLS 9443。过期恢复和最终权限回读无需往 `target.json` 添加任何租户数据。 [轮换操作](saas-platform-aws-deploy-and-delete.md#租户管理-tls-固定版本轮换)

## 2. 主线程需要修改什么

| 修改点 | 当前具体限制 | 预期改动与代码入口 |
|---|---|---|
| 账号、区域、身份与资源命名 | 生成器固定账号、区域、平台栈、Cell 栈和协调表。执行器另有固定栈名和物理 ID 比较。换 Profile 后仍会在下游失败。 | 配置生成、模板渲染、执行、验收及删除都使用同一个目标范围。用实际 STS 身份核对预期账号及角色；将平台和 Cell 各自的实际栈 ID 绑定到本轮计划。协调表名称可配，维持部署与删除互斥。[生成器](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [云端执行](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) · [命令行与协调锁](../ops/platform-hosting-deploy-v1/permanent-cli.mjs) |
| 首次安装与更新 | 生成配置必需平台和 Cell 两份 Original 模板及旧 Cell 退役交接材料；首次安装的账号没有这些材料。协调表也要先存在。 | 首次安装使用仓库内版本化模板，确认目标栈名空闲。已有环境使用现场 Original 和归属证据，涉及旧资源时才走退役交接。逐项说明协调表、执行角色、证书等前置资源由谁准备，缺项在预览中一次列清。[配置输入](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [安装模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) |
| 可用区与 VPC | 早期模板固定加拿大中部两个可用区。生成器曾要求主路由表已有默认公网路由，并要求所查 S3、DynamoDB Gateway 端点均不存在。 | 首次规划从目标区域选两个标准可用区，优先沿用已核验 VPC。自动创建时优先选择无冲突的 RFC 1918 `/16`，必要时尝试 `/17` 至 `/24`，规划两个 `/26` 应用和两个 `/27` 数据库子网。已有环境由实际栈绑定固定网络。按专用应用路由表和数据库子网验证公网及私网边界，登记端点及新增关联的归属。 [网络模板](../ops/aws-sandbox/first-open-shared-dedicated-network.mjs) · [网络检查](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) |
| 域名、TLS 与 Web 镜像 | 生成器核对固定 Sandbox DNS 区和通配符；Web 入口、发布器、验收器均引用固定公开地址。仅改 Route 53 会留下运行时错误。 | 同一目标配置驱动证书覆盖检查、平台和租户 ALB 路由、DNS、Web 公开地址及 HTTPS 验收。用同一镜像分别测试两套域名及错误 Host 的拒绝行为。[Web 入口](../ops/platform-hosting-v1/ingress.mjs) · [云端发布](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) · [网站验收](../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs) |
| ECR、IAM 与 Secret | Web 镜像 URI 校验固定旧账号、区域和仓库。模板中还有独立的 ARN、集群和服务名校验。 | 按目标仓库和摘要验证镜像。按目标角色、区域、Secret 版本及 KMS 密钥核对权限。若镜像仍由 GitHub Actions 直推，发布环境变量与 OIDC 角色要指向同一目标仓库。[镜像与模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [发布回读](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) |
| RDS 与控制库首次初始化 | 实例标识、区域、端点规则绑定 Sandbox；历史删除排空曾使用加拿大中部 CA 文件。现行开发测试整套删除只使用 AWS API。首次初始化到生成完整就绪回执尚缺正式入口。 | 从目标栈输出绑定实例、端点和适用 CA，保持 TLS 主机名验证。补齐首次初始化、迁移、分角色 Secret、独立回读及回执生成；已有有效回执可继续 Web 发布。逻辑库名 `techlong_control`、迁移顺序、已验证的 PostgreSQL 版本可继续作为产品约定。[RDS 规则](../lib/deployments/execution/first-open-shared-rds.mjs) · [删除排空](../ops/platform-hosting-deploy-v1/platform-delete-drain.mjs) · [初始化现状](saas-platform-aws-deploy-and-delete.md#53-准备私有控制库就绪回执) |
| 整套删除与资源所有权 | 新环境可能借用已有 VPC、DNS 区、桶或端点。环境前缀相同也不足以证明物理资源归属。 | 删除预览使用部署时的归属记录和现场清册，分别列出本平台独占资源、共享资源中本平台的对象或关联、归属未核实项。沿用独立删除入口和单独批准；部署失败时保持共享 RDS 及租户数据。[删除入口](../ops/platform-hosting-deploy-v1/delete-platform.mjs) · [删除清册](../ops/platform-hosting-deploy-v1/platform-delete-inventory.mjs) |

## 3. 如何判断改造完成

使用本地 AWS 替身和合成控制库回执，从正式配置生成、部署和删除命令入口验收。

1. **当前 Sandbox 回归**：原配置仍生成预期资源、域名和镜像绑定，旧回执的历史内容保持可追溯。
2. **第二环境首次安装与开通**：使用不同账号、区域、可用区、栈名、域名、ECR 与 RDS 标识，复用相同镜像摘要。由正式命令建立基础设施及 Web，再经合成已付款订单、实例审批、真实子进程、私网 TLS 下发和独立自检走到原子激活、提交后回读及页面查询。仅基础设施与 Web 验收通过时，分别记证。
3. **更新与重复执行**：已有环境按实际栈 ID 更新；同一发布重复执行返回已就绪。模拟发布失败后核对共享 RDS 和租户数据仍在，整套删除调用数为零。
4. **跨环境误用**：分别混入另一环境的身份、栈 ID、域名、镜像、Secret 或数据库回执，工具在写入前指出不匹配的字段，AWS 写入计数为零。
5. **删除边界**：两个环境共用资源时，模拟删除其一，独立回读确认另一环境及外部共享资源仍在，只移除获批对象和关联。

优先扩展[配置生成测试](../tests/platform-permanent-foundation-config.test.mjs)、[部署入口测试](../tests/platform-permanent-deploy-cli.test.mjs)、[云端适配测试](../tests/platform-permanent-cloud.test.mjs)、[Web 验收测试](../tests/platform-permanent-acceptance.test.mjs)和[删除入口测试](../tests/platform-permanent-delete-cli.test.mjs)。离线通过记录为离线证据，云端实装与真实删除分别授权。
