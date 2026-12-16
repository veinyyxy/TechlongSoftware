# SaaS 首开变更定稿 · 共享公网 ALB 与单 RDS 实例双业务库

**现行架构。** 共享 ALB 承载业务 HTTPS 443。开通子进程在同一 VPC 内直连指定租户任务的私网 IPv4 和 TLS 9443。租户服务端证书使用独立密钥，随原租户运行 Secret 一并固定版本，Web 核对证书指纹。T4.2 已按历史记录收尾，双库现场测试跳过，T4.3 正式切换保持暂停。 [独立改造验收](saas-first-open-ecs-migration-plan.md#independent-tls-portable-first-open) · [私网直连](saas-first-open-ecs-migration-plan.md#platform-private-tenant-control-20261215)

**生命周期分离已离线验收。** 平台与 Cell 部署只绑定共享基础设施。租户任务、固定版本运行 Secret、逻辑库和共享 S3 桶中的专属前缀在领取后按单确定。专属执行角色只获准读取本租户运行 Secret 的固定版本。整套删除前盘点后增租户，存在待退役项时保护共享 RDS 和桶。 [本轮检查点](saas-first-open-ecs-migration-plan.md#tenant-opening-lifecycle-separation)

**2026-11-27（温尼伯）｜T4.2 本地安装候选历史回执。** 平台和 Cell 共用一个 VPC、一台跨两个可用区的公网 ALB 和一个私有 PostgreSQL 实例。平台 Web、每个租户 API 分别运行独立的 Fargate 服务。一笔获批订单仍由 Web 容器内的一个 Node.js 子进程依次执行 Worker → Management → Inspector。开通日志写 SaaS 控制库。 [原试装清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-checklist) · [Web 子进程变更](saas-first-open-web-child-process-change.md)

## 1. 本轮替换哪些约束

| 11 月 26 日的安装候选 | 本次定稿 | 归属与边界 |
|---|---|---|
| 平台、Cell 分居两个 VPC，开通依赖对等连接和双向路由 | 平台和 Cell 位于同一个 VPC。ALB 用两个可用区的公网子网，Web 和租户任务分别使用公网子网、安全组和公网 IPv4，任务设 `AssignPublicIp: ENABLED`，公网子网 `0.0.0.0/0` 指向 Internet Gateway。RDS 使用私有数据库子网组，设 `PubliclyAccessible: false`。 | 本地候选列明拟复用的既有 VPC、子网、两个原栈及输出的映射。原两个 VPC 的 ID 属历史输入。本次定稿不指定未经核实的现网 ID。 |
| 平台公网入口、Cell 公网入口及开通用内部 ALB 分别管理 | 唯一的公网 ALB 以 HTTPS 443 为平台和各租户转发业务。平台 Web 与每个租户 API 各有独立的 IP 目标组。 | 平台基础设施持有共享 ALB 与 443 监听器。Cell 引用业务入口和安全组输出。租户栈管理自己的业务路由、目标组和服务。 |
| ECS 任务禁用公网 IP，AWS 与 Stripe 依赖付费私网接口端点或转发 | Web 与租户各用自身任务公网 IP 出站。AWS 按实际用途访问官方 HTTPS 服务端点，Stripe 出站由平台支付功能发起。区域 S3、DynamoDB 复用网关端点。 | 候选计入的 NAT、独占 EIP、区域接口端点、Route 53 跨区端点、Stripe 专用端点及内部 ALB 数量均为零。已存在资源依其归属和使用者另审处置。 |
| 平台栈、Cell 栈各建一台 RDS | 平台基础设施栈持有一台私有 Amazon RDS for PostgreSQL 16.14。一个平台加一个租户时，实例内有两个独立的业务 database。 | Cell 和租户栈只引用共享实例与本租户逻辑库绑定。租户生命周期无权停止、删除或恢复共享实例。 |

旧公网 NAT／防火墙候选、旧全私网方案、两套 RDS 的回执及停费事实继续留档。此次文档定稿没有启动资源或沿用旧试装批准。[原数据库与私网草案](saas-first-open-rds-postgresql-private-network-change.md) · [11 月 26 日原试装清单](saas-first-open-ecs-migration-plan.md#t42-web-trial-decision)

<a id="traffic"></a>

## 2. 谁访问谁

```mermaid
flowchart LR
  Users[平台用户和 Stripe] -->|HTTPS 443| ALB[共享公网 ALB]
  Buyers[租户买家] -->|HTTPS 443| ALB
  subgraph VPC[同一 VPC]
    ALB -->|平台域名| Web[SaaS Web]
    ALB -->|租户域名 · 业务 3000| Tenant[租户 API Task]
    Web --> Child[开通子进程]
    Child -->|租户任务私网 IPv4 · TLS 9443| Tenant
    Child -->|通过买家入口核验 health 和 ready| ALB
    Web -->|私网 PostgreSQL TLS 5432| RDS[共享 RDS]
    Tenant -->|本租户库 · TLS 5432| RDS
  end
```

| 调用方 → 目标 | 路径 | 应取得的证据 |
|---|---|---|
| 平台用户、管理员、Stripe webhook → SaaS Web | 平台域名 → 公网 ALB HTTPS 443 → Web 目标组。 | 域名和证书匹配，Stripe 回调验签、原事件去重。未知 Host 默认拒绝。 |
| 买家 Android App／Web、Inspector → 租户 API | 租户域名 → 同一 ALB HTTPS 443 → 对应租户目标组。Inspector 从买家使用的入口读 `/health`、`/ready`。买家 Web 的静态资源仍按原 CDN 路径交付。 | 租户 Host 匹配。优先拒绝该域名下 `/api/saas` 及 `/api/saas/*`，返回 404。规则放在租户业务转发之前。 |
| Management／Inspector → 租户管理接口 | SaaS Web 子进程 → 租户 ECS 任务私网 IPv4 → 同一容器的 TCP 9443 TLS。每次读取已审租户栈、ECS 服务、现行任务定义、运行任务及 ENI。 | 检查账号、区域、VPC、Cell、服务、任务、ENI 和本单归属。TLS 私钥与域名证书独立生成，同一租户运行 Secret 的固定版本向任务提供材料。客户端按已审指纹、域名、有效期及连接对端核验。租户校验 JWT 签名、实例及 `executionId`。 |
| ALB → Web／租户 Fargate 任务 | ALB 经 VPC 内部的私有任务地址转发。各任务业务端口仅允许共享 ALB 的安全组入站。 | 公网 IP 用于任务出站。验证从外部直连任务业务端口被拒，任务替换后新私有地址进入正确目标组。 |
| Web 安全组 → 租户安全组 | Web 出站允许目的为租户安全组的 TCP 9443。租户 9443 入站只允许 Web 安全组。租户业务端口 3000 仍只允许 ALB 安全组。 | 精确回读安全组引用和规则，跨租户来源无管理端口入站权限。公网 ALB 443 对租户管理路径返回 404。 |
| Fargate、Web 或开通子进程 → 外部依赖 | ECS 执行角色拉私有 ECR 中的固定摘要并注入固定版本 Secret。按组件职责访问 ECR API／DKR、Secrets Manager、区域 STS、CloudFormation、ECS、ELB、RDS 和 Route 53 等官方服务端点。S3 镜像层／固定基线和 DynamoDB 走区域网关端点。仅 Web 支付功能使用 `api.stripe.com:443`。 | 分别核对调用方、TLS 主机名、DNS 目标、IAM 操作和资源。开通子进程拒绝 Stripe、GitHub、其 API 与内容域及其他未批准目的地。开通过程日志写控制库，平台及租户容器关闭 CloudWatch 日志转发。 |
| Web、开通子进程、租户 API → PostgreSQL | 同一 VPC 内的 RDS 私有端点 TCP 5432，按库名、用途和独立角色建立 TLS 连接。 | 验证 RDS CA 与端点主机名、实际库名与当前角色。RDS 安全组只接受 Web 与获准租户任务的安全组，数据库端另验跨库拒绝。 |

公网路由和安全组无法按域名拦截 GitHub。开通程序在联网前拒绝未授权目的地，单独记录应用层证据。原要求中的**宿主网络层**阻断需在 T4.4 从实际适用来源验证。现有规则不能提供后者时记为缺证，T4.4 保持进行中。确需新增过滤设施或调整该要求时另审范围和费用。GitHub 继续只参与软件交付。[Fargate 网络](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-task-networking.html) · [ALB 规则](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-rules.html) · [监听器 mTLS](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/configuring-mtls-with-elb.html) · [网关端点](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html)

<a id="databases"></a>

## 3. 一个实例怎样承载两个业务库

| AWS 目标 | 迁移来源与使用者 | 隔离及验收 |
|---|---|---|
| `techlong_control` | 获批的 SaaS 控制数据来自 Neon。Web、Stripe 回调、开通写入、Inspector 只读和迁移按原用途分角色。 | 对账订单、付款事件、审批、租约、进度与激活结果。提交后用独立连接回读。租户 API 登录不可连接此库。 |
| `tenant_<稳定标识>_db` | 已有租户数据来自获批的 Aurora PostgreSQL 源。租户 API 使用该租户登录。新租户首开另用受限 Management 与 Inspector 登录。 | 核对实例、库名、租户归属、所有者与角色。空库检查、固定基线恢复和架构迁移只作用于本单获准的空业务库。已有数据可读，非空、错库、错租户均须拒绝初始化。 |

数据库子网组覆盖两个可用区，报价采用一台 Single-AZ `db.t4g.micro`，两业务库合计 20 GiB gp3，备份保留 1 天。启用 TLS、存储加密、删除保护和栈保留策略。一台实例只有一个网络端点，一条 5432 安全组规则不能区分库名。按库收回 `PUBLIC` 的默认 `CONNECT`，只向所需角色授予连接与库内权限。逐库核对角色成员关系和实际登录，独立回读 `current_database()`、`current_user` 及租户归属标记。应用 Secret 分开并固定版本，主账号仅用于受控管理。实例用一个栈创建一次，第二个业务库由获批的数据库管理步骤创建或核对，租户任务不取得实例管理权。归属校验同时绑定实例、逻辑库和角色。[PostgreSQL 权限](https://www.postgresql.org/docs/16/ddl-priv.html)

T4.3 仍按两个业务库分开停写、导入、对账、切换和回退。一个库完成时，另一个库可以继续使用获准源。RDS 快照及时间点恢复的单位是整个实例。若仅需要恢复一个库，另批临时恢复实例，从中逻辑导出该库、对账后只回补该库。实例或单可用区故障会同时影响两个库，两个库共用 CPU、内存、连接和磁盘容量。[RDS 时间点恢复](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html)

本地 SaaS 只用现有 Neon 测试库。租户服务端只用用户已有的本地库。确认原租户库未启动时通知用户启动并等待，不自行启停或另建库。正式目标 16.14 和历史 Sandbox 17.9 分开记证。已有租户迁移和 T5 首开分别绑定自己的目标。已导入数据的库不能当空库。以后增加租户可在同实例内分配独立业务库，本次费用与范围按一个租户计算。[总方案第 4.2 节](saas-first-open-ecs-migration-plan.md#rds-migration)

<a id="cost"></a>

## 4. 基础运行月费

加拿大中部 `ca-central-1`、每月 730 小时、一个平台和一个标准租户。每个 ECS 服务常驻一个 Linux x86 副本，各 0.5 vCPU／1 GiB。金额为 USD。

| 项目 | 数量与费率口径 | USD/月 |
|---|---|---:|
| Web＋租户 API 的 Fargate | 2 × 730 × (0.5 × 0.04456 ＋ 1 × 0.004865) | 39.63 |
| 私有 RDS 实例 | 730 × 0.018 ＋ 20 × 0.127 gp3 ＋ 0.40 托管管理员 Secret | 16.08 |
| 共享公网 ALB 固定费 | 1 × 730 × 0.02475 | 18.07 |
| ALB 用量 | 所有流量合计平均 1 LCU × 730 × 0.0088 | 6.42 |
| ALB 的公网 IPv4 | 双可用区估算 2 个 × 730 × 0.005 | 7.30 |
| ECS 任务的公网 IPv4 | 两个服务各 1 个 × 730 × 0.005 | 7.30 |
| NAT、开通专用 EIP、付费接口端点、内部 ALB | 新方案数量 0。S3／DynamoDB 网关端点无端点小时费。 | 0.00 |
| **现行基础小计** | **一个平台、一个标准租户** | **94.80** |

历史双 RDS 小计为 **USD 114.90/月**。历史单 RDS、8443 管理监听器方案为 **USD 98.82/月**，其中信任库关联 `730 × USD 0.0055` 约 **USD 4.02/月**。现行直连移除该关联，在同一容器增加管理监听器，证书使用既有固定版本 Secret，新增常驻组件费用为 **USD 0**。1 LCU 仍按平均值假设。额外副本、应用 Secret 与请求、KMS、超额备份或 CPU、ECR、DNS、CDN／S3、数据传输、Stripe、税和临时并行费用单列。 [现行计算器](../ops/aws-sandbox/first-open-shared-install-cost.mjs) · [历史信任库费率](../ops/deployment-baseline/cell-a2-cost-estimate.json) · [AWS 关联计费](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/trust-store-sharing.html) · [ALB 计费](https://aws.amazon.com/elasticloadbalancing/pricing/)

<a id="acceptance"></a>

## 5. 按既有阶段实施和验收

T1–T3、T4.1 的完成记录及 Web 子进程离线证据仍归原轮次。T4.2 继续使用 I1–I5，合为一份安装及撤回清单。每轮在总方案第 6.1 节登记实际资源／动作、通过或缺证、证据、与授权的差异及唯一下步。

| 阶段 | 交付与通过条件 |
|---|---|
| **T4.2 安装候选** | I1–I5 的本地候选、权限、费用和撤回验证已登记在[新版试装清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-checklist)。现场绑定及后续批准按[唯一继续点](saas-first-open-ecs-migration-plan.md#first-open-current)执行。 |
| **T4.2 安装及切库前环境** | 新候选与固定摘要发布回执具备后，由主线一次列明另批的对象、读取／安装范围、费用上限、时段及撤回顺序。仅从已有、适用且获批的来源核验模板配置和实际环境连接、数据库角色及恢复能力。业务写入仍指各自源。缺少来源或证据即记待验，不新设隔离 ECS 验收任务。 |
| **T4.3 逐库迁移（已暂停）** | 先核对两个源与共享实例内两个目标库及获批顺序。逐库停写、最终同步、对账，在新连接及过渡状态通过后切第二库。差量或提交不明时停在该库。 |
| **T4.4 切换后环境** | 从最终获批位置核对共用 ALB 443、管理端口私网 TLS、任务入站与公网出站、私有 5432 与跨库拒绝。记录实际连通、GitHub 阻断层级、旧资源及回退依赖。T4 仅验环境。 |
| **T5 单笔正式首开** | T4 通过后另批一条已付款、可领取的 Sandbox 实例。一个子进程一次领取。Management 初始化获准空库，并经私网 9443 下发配置。Inspector 独立解析当前任务和回读配置，并经买家 HTTPS 443 验证 `/health` 和 `/ready`。激活提交后以新连接回读。 |

2026-12-01，用户决定跳过本次 T4.2 双库合成引导和角色隔离现场测试，试装已撤回。持久目标、实际迁移源和 T4.3 切换范围按当前回执核定。 [本次决定与继续点](saas-first-open-ecs-migration-plan.md#t43-cutover-readiness-20261201)

落地时并查[Web 安装候选](../ops/aws-sandbox/first-open-web-install-candidate.mjs)、[双实例渲染器](../ops/aws-sandbox/first-open-rds-candidate.mjs)、[Cell 入口](../ops/aws-sandbox/first-open-cell-ingress-candidate.mjs)、[管理连接](../ops/platform-hosting-v1/first-open-rds-control.ts)及 [Inspector](../ops/platform-hosting-v1/first-open-rds-inspector.ts)。这些旧实现分别绑定两个 VPC、禁用任务公网 IP、两台 RDS 或内部 ALB。新版用已审栈输出绑定共享 VPC、ALB、监听器和目标组，按实际公开 DNS 目标校验 Host、SNI 和证书。数据库仍校验私有端点，并须拒绝同端点的错库、错角色。Inspector 分别证明共享资源身份与本单租户归属。

**撤回与扩展。** 冻结新批准、核清在途与结果未知的执行。按实际已生效的差异先撤本批租户路由、任务或专用关联，再按剩余使用者核对共享入口。保留共享 RDS、两库数据和所需网络、密钥、备份。一个租户的回退只处置其绑定和数据。共享入口或实例的整体处置另列全部使用者和回退证据。未知写入先独立回读。旧时段、旧批准及旧云价上限只供追溯。

**增长、更新与后续改网。** 平台访问上涨只扩 Web，单个租户访问上涨只扩该租户，先核对共享 RDS 的连接和容量。现有安装模板只装一份已审订单资源。连续开通新租户的目标是按订单选取已审配置，避免每加一家就替换 Web。本轮 T5 仍只验一单。现有租户模板允许先停旧副本，单副本异常或更新会有服务空窗。平滑滚动需发布期间临时容纳第二个副本，就绪后排空旧连接。Web 发布前核对在途开通。常驻双副本、自动扩缩和 Multi-AZ 另按负载与预算决定。[按单配置落点](../ops/aws-sandbox/first-open-web-install-candidate.mjs#L255) · [租户发布设置](../lib/deployments/cloudformation/tenant-stack.ts#L602)

日后迁入私网子网，可保留客户域名与公网 ALB，先备齐 ECR、Secret 和 Stripe 等出站路径，再逐服务切换。拆分 VPC 或入口时，先在新路径验证路由、证书、目标组及私有数据库连通，再按租户切换。新资源和短期并行费用另审。[运行进度](saas-first-open-ecs-migration-plan.md#first-open-current)
