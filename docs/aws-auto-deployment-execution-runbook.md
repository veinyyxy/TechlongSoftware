# AWS 自动部署与整套上线执行手册

2026-10-27，America/Winnipeg。本手册将用户已确认的讨论固化为后续工作的执行准则；不是新的生产读取、数据库写入、权限安装、调度、部署或删除许可。未来明确的用户指示可调整主线，但必须先记录调整，不静默扩展范围。

## 当前工作：已有 SaaS 平台控制库兼容升级前准备

**验收结案｜SaaS 平台后台管理数据库权限修正及数据库替身字段存在性保护已完成，全部离线验收及独立审核通过。** 主线程 401 项，侧线程独立专项 81 项和额外反例分别登记。14 项历次发现均已核销。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-4)

**唯一继续点｜已有 AWS SaaS 控制库无损增量升级至 0031，等待真实环境操作批准。** 当前只备妥现场命令和分批授权，实际数据库版本及锁状态待获准回读。T4.2 维持收尾，T4.3 正式切换继续暂停。 [0031 操作步骤](saas-platform-aws-deploy-and-delete.md#existing-control-upgrade-0031)

**历史验收｜后台管理数据库权限第三轮修正。** 369 项离线验收通过，用户确认第三轮既有修复通过独立复核并核销。 [第三轮记录](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-3)

**历史验收｜后台管理数据库权限第二轮修正。** 同一最终版本通过原 295 项及新增 54 项。 [历史记录](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix-2)

**历史验收｜后台管理数据库权限第一轮修正。** 原 288 项逐名通过，合计 295 项，失败、跳过和取消均为零。 [历史记录](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl-review-fix)

**历史验收｜SaaS 平台后台管理数据库权限初版。** 0030 管理权限迁移的原 288 项离线结果和双环境回执保留。独立审核发现四项遗漏，本次重新验收。 [原第 6.1 节记录](saas-first-open-ecs-migration-plan.md#platform-admin-database-acl)

**历史验收｜`foundation:init` 0029 权限验收回滚已修复，离线验收通过。** 121 项通过。旧 Web 整表 `SELECT` 在同一迁移事务内改为 17 列读取，签名摘要权限仍由 Webhook 角色持有。已核实清理的回滚批次支持归档后重新预览。当时的继续点为另行授权后生成新的 `foundation:init` 预览。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-0029-web-acl)

**历史验收｜Stripe 第二阶段全部离线验收及独立审核通过。** 用户已确认审核结论。原 249 项全部匹配，新增 2 项独立测试含 31 个参数化场景，共 251 项通过。三条审核反例均阻断写入，原固定版本权限保留。真实部署另行授权，T4.3 继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-update-web-guard)

**上一轮侧线程四项审核修正记录。** 原 246 项按名称及出现次数全部匹配，新增 3 项，共 249 项通过。A01–A20、S01–S32 和三组双环境业务联测通过。 [第 6.1 节历史记录](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-side-review)

**上一轮第二阶段验收记录。** 原 244 项和新增 2 项均通过，A01–A20、S01–S32 全部通过。加拿大同批完成旧 Web 接管及已有订阅付款。两套环境各完成三单开通和三次续费。 [第 6.1 节历史记录](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2-followup)

**第二阶段第一部分历史回执。** S01–S20、原 165 项及另 46 项定向测试通过，两套模拟环境各完成三单开通和原订阅三次续费。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-phase2)

### 第一阶段历史回执

**当前检查点｜第一阶段 SaaS 平台 Stripe 独立支付离线验收通过。** E09 和 E12 修复完成，E01–E15、M01–M12、H01–H15、原 157 个测试及两套环境完整开通和续费均重新通过。合计 165 项通过，失败、跳过和取消均为零。唯一下一步是等待独立审核。T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-independence)

以下保留上一轮 157 项通过回执。

**当前检查点｜SaaS 平台 Stripe 独立支付第一阶段结算证据审核修正完成，全部离线验收通过。** 原事件关联和人工核对修复完成，E01–E15、M01–M12、H01–H15 及双环境完整业务链均通过。157 项通过，失败、跳过和取消均为零。唯一下一步是等待用户确认是否进入第二阶段 AWS Stripe 配置改造。T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-independence)

以下保留 151 项、145 项及 116 项历史回执。

**当前检查点｜SaaS 平台 Stripe 独立支付第一阶段最终离线验收通过。** H01–H15、新版双环境各三单开通及各三次连续续费均通过，最终 151 项通过，失败、跳过和取消均为零。下一步等待用户确认是否进入第二阶段 AWS Stripe 配置改造。T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-independence)

以下保留 145 项及 116 项历史回执。

**当前检查点｜SaaS 平台 Stripe 独立支付第一阶段审核修正完成，离线验收通过。** 四项审核反例已修正，最终 145 项通过，失败、跳过和取消均为零。唯一下一步是第二阶段改造 AWS 部署工具，接入独立的平台 Stripe 配置、Secrets Manager 固定版本、IAM 权限及 ECS Web 部署注入。T4.3 正式数据库切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-independence)

以下为本轮审核前的回执。

**当前检查点｜SaaS 平台 Stripe 独立支付功能已实现，第一阶段离线验收通过。** 加拿大和爱尔兰均复验新购、已有订阅付款、续费与原开通链路。最终 116 项通过，失败、跳过与取消均为零。唯一下一步是第二阶段改造 AWS 部署工具，接入独立的平台 Stripe 配置、Secrets Manager 固定版本、IAM 权限和 ECS Web 部署注入。真实部署材料保持原样，T4.3 正式数据库切换继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-stripe-independence)

## 历史：部署工具与租户开通架构独立改造

**当前检查点｜原 Web 验收恢复，离线验收通过。** `deploy.mjs recover-acceptance` 沿原计划和协调锁续发同一合成订单会话，独立回读后自动释放锁。10 项通过、0 失败，模拟 Web 发布写入为零。现场锁未变更。唯一下一步是在获准范围运行原恢复命令，成功释放锁后继续导入预览。T4.3 继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#control-test-data-import-fargate)

**交付基线｜通过一次性 Fargate 导入 Neon 测试数据，离线验收通过。** `foundation:import-data` 复用控制库初始化的固定镜像、临时资源和清理机制，支持只读逐表预览、计划绑定、单事务导入及独立回读。39 项通过、0 失败，当轮 43 份真实部署材料摘要一致。真实导入使用通过审查的当次预览计划，T4.3 继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#control-test-data-import-fargate)

**历史交付｜通用控制库测试数据直连导入。** 原工具的只读计划、事务和新连接回读通过 7 项本地测试。原直连接口继续供获准私网来源使用。[第 6.1 节](saas-first-open-ecs-migration-plan.md#control-test-data-import-tool)

**此前检查点｜复用初始化镜像生成 Web 发布配置，离线验收通过。** 用户的控制库独立回读和 Web 门禁已确认。新初始化记录 ECR 发布标签，旧初始化沿原批准对固定摘要补证，随后 `foundation:config` 离线补齐 Web 配置。58 项通过、0 失败，39 份真实材料摘要一致。当时的继续点是用户沿原批准 `4013e2aa91eefa634c03954e232834f7df9a8aba10cd3b3311ea6afe912a6435` 执行 `foundation:init --apply`。T4.3 继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-web-release)

**此前检查点｜控制库就绪与 ECS 任务定义核销分离，离线验收通过。** 原初始化回执、SQL 计划、journal 和批准摘要已本地核对。数据库独立回读通过且任务正常退出，仅原任务定义处于 `DELETE_IN_PROGRESS` 时释放协调锁并允许 Web 预览。35 份真实材料摘要一致，真实 AWS 和数据库操作均为零。用户随后完成续跑，已生成控制库就绪回执。T4.3 继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-init-readiness)

**此前检查点｜控制库一次性私网初始化，离线验收通过。** `foundation:init` 接续已完成的 `foundation:control --apply`，可从本机预览一次性 Fargate 私网初始化，执行后独立回读并核销临时资源。两套离线环境及相关回归 106 项通过、0 失败，31 份真实材料摘要一致。用户随后已执行初始化并获得独立数据库回读，旧版在 ECS 任务定义异步删除期间阻塞了 Web 交接。T4.3 继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-init-private)

**此前检查点｜基础设施到控制库的自动准备，离线验收通过。** 用户真实部署的两栈 39 项完成回执已在本地准确匹配。`foundation:control` 自动发现物理绑定、准备和复用运行 Secret、补齐独占 Web 执行权限、备份并回填配置。现有控制库入口自动取区域 CA 和托管管理员凭据、独立初始化及四小时会话续发。双环境正式入口及相关回归 104 项通过、0 失败，另有一次重叠复验通过。22 份真实材料前后 SHA-256 一致，真实 AWS、数据库、云写、删除工具、业务代码、镜像和 GitHub 操作均未发生。当时继续 `foundation:control` 的真实只读预览，用户随后已完成该步骤和控制面执行。T4.3 继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-control-automation)

**此前检查点｜平台已完成栈的同计划部署续跑修复，离线验收通过。** 用户报告原批准平台 38 项创建完成、Cell 未创建。完整 ChangeSet ARN 及缺失变更集的原写入意图、根栈事件、Original、资源和环境回读已接通。正式入口合成复现续跑平台 Create/Execute 各 0、Cell 各 1、两栈 39 项独立回读、占用释放、自动删除 0；最终 34 项通过、0 失败。原配置、批准摘要和 20 份真实材料逐项校验一致；真实 AWS、数据库、资源变更、模板和删除工具修改、业务代码修改、镜像及 GitHub 操作均为零。唯一下一步为用户自行执行原 `deploy.mjs apply` 命令，现场结果待用户回执；T4.3 继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#permanent-install-changeset-recovery)

**此前检查点｜开发测试环境删除工具审核问题 3、4、5，离线验收通过。** AWS-only RDS 整实例永久删除、自动解除保护、跳过最终快照并删除自动备份；平台 ALB/RDS/ECS 托管 ENI 在同一摘要内等服务释放，再退役独占网络。独立生成完整准备及部署材料，39/39 项模板资源与已确认独占准备资源全部合成核销，外部资源保留。专用 28/28、原定向 178/178，失败 0；所有删除测试数据库连接为零。19 份真实材料校验一致，部署和业务代码未改，真实 AWS/数据库/资源写入、镜像及 GitHub 操作为零。唯一继续点为等待真实操作另行授权，T4.3 继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#development-delete-review-345)

**此前检查点｜平台基础设施删除工具职责收口，脚本已实现、离线验收通过。** 同材料目录的只读预览、准确摘要批准、创建来源证明、未初始化库与部分失败撤回、Web 排空、租户依赖阻塞及身份漂移门禁通过。两栈实际计划 39/39 项在合成正式入口完成独立核销；新增 26 个专用场景通过（完整 25 项加 IAM 边界补测，6 项定向复验全部通过），既有 178 项回归经本机 OpenSSL 补证通过、最终核心复验 135 项通过。真实材料中独占复用的 CA Secret、托管区及证书缺原创建回执，按规则保留；未知/待释放资源和费用仍须现场读证。19 份真实材料末次校验一致，AWS、真实数据库、部署、资源变更、镜像发布及 GitHub 操作均为零。唯一继续点为另行授权后真实材料只读删除预览，实际删除另批。T4.3 继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-foundation-delete-materials)

**此前检查点｜单管理员 Profile 部署工具，本地实现及离线验收通过。** 新安装省略平台/Cell CloudFormation 服务角色，整套删除沿用同一管理员并独立批准；历史实际栈角色及运行身份保持绑定。旧 v8 计划的 28 implicit-deny、24 missing-context 对应退役部署角色，v9 新安装不再模拟该角色。固定 RDS CA Secret 授权、默认托管密钥续跑、阻塞状态和准确错误回报已验证。核心回归 181 项、运行和单租户退役 13 项、定向复验 51 项，合计 245 次通过、0 失败（含重叠复验）。14 个真实材料文件摘要一致，实际 AWS、IAM、数据库、GitHub、镜像和部署均为零。唯一继续点为离线交付，真实 v9 预览待另行批准。T4.3 继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-single-admin-deploy)

**此前检查点｜独立部署工具的基础资源复用与费用策略，本地实现及离线验收通过。** 历史绑定、受限信任、准确权限补件候选及托管 RDS 别名只读发现已修复。正式准备 57 项、部署删除 110 项、双环境正式入口 12 项通过，合计 179 项通过、0 失败；完整复用新增固定 USD 0/月，全新区和 CA 新增 USD 0.90/月。14 个真实材料文件逐项摘要一致，真实 AWS 请求（含只读预览）、IAM 变更、数据库、GitHub、镜像及部署均为零。唯一继续点为离线交付，真实 v8 预览待用户另行授权。T4.2 历史阶段已收尾，T4.3 正式切换继续暂停。[第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-prepare-managed-reuse)

**此前真实只读记录｜Sandbox v6 基础资源预览已完成。** 实物核对 8 项资源可复用，固定新增 USD 0/月，原区和 CA 继续 USD 0.90/月。原材料与 v5 计划保持原样；隔离 v6 预览存在平台及 Web 信任校验阻塞，平台角色权限模拟另有 248 个未满足动作/资源组合。当时唯一继续点为本地修正历史环境归属和受限信任兼容，按精确差异核定最小权限补件并复验新版预览。实际云端写入及部署未获批准，T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-prepare-managed-reuse)

**上轮记录｜平台基础资源复用与费用策略调整，本地实现及离线验收通过。** AWS 托管 RDS 加密、历史环境恢复、权威 DNS 父区、ACM 与 CA 复用已验证。完整复用固定新增 USD 0/月，全新区和 CA 固定新增 USD 0.90/月。13 个真实材料文件保持一致，原应用及镜像保留，实际 AWS 操作为零，T4.3 正式切换继续暂停。

以下为本轮前的验收记录。

**当前状态｜平台首次安装四项输入与基础资源统一准备，基础准备离线通过，最终退役改造进行中。** 从空目录或部分配置生成同一审批计划、准备基资源并回填，正式部署预览及新建空 ECR 的删除回归通过。最终 150 项定向测试通过，0 失败。唯一继续点为补齐独占协调表操作锁结束后的核销，以及 KMS、IAM 角色和边界的消费者及恢复期验证后的自动最终退役。真实材料保留，AWS 操作未发生，T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-prepare-four-inputs)

以下为本轮前的验收记录。

**当前状态｜平台前置网络自动规划，已实现并通过离线验收。** `foundation:prepare` 支持省略整个网络，自动规划两个标准可用区、VPC CIDR 和四段专用子网，按审核预览执行及回填，部署和删除边界复验通过。真实材料保持原样，165 项定向回归及另 4 次复验通过，0 失败。唯一下一步为获批后用真实材料执行新版 `foundation:prepare` 只读预览。T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-prepare-network-planning)

以下为本轮前的验收记录。

**当前状态｜ECS 任务分页及租户 TLS 证书恢复修复完成，平台部署与租户开通生命周期分离离线验收通过。** 固定源码及测试后重验 19 组，490 次通过、0 失败、0 跳过、0 取消。加拿大及爱尔兰分别完整开通三单，B 租户分别恢复 101、301 条历史停止任务。唯一继续点为离线验收交付。真实启用须另行授权，T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#tenant-opening-ecs-task-pagination)

**上轮记录｜租户 TLS 证书过期恢复与实际管理接口就绪核验已完成，平台部署与租户开通生命周期分离离线复验通过。** 第 7、8 节重新验收通过，双环境各三单开通及各一次 B 租户过期恢复通过，19 组命令合计 430 次通过、0 失败、0 跳过。本轮停在离线验收完成点。实际启用需另批现有 Web 发布和按单限定的 CloudFormation 事件读取权限。T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#tenant-opening-tls-recovery-readiness)

以下为本轮前的前置网络准备记录。

**当前状态｜平台部署前置网络准备，已实现并通过离线验收。** `foundation:prepare` 可准备 VPC 和互联网网关，正式入口验证了续跑、配置回填、部署网络检查及独占资源删除。真实材料保持原样。本轮 AWS、真实数据库、GitHub 推送、部署及资源删除均为零。唯一下一步是获批后使用真实材料执行新版 `foundation:prepare` 只读预览。T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#foundation-prepare-vpc-igw)

以下为本轮前已完成的检查点。

**当前状态｜平台部署与租户开通生命周期分离，离线验收通过。** 已修复单租户 TLS 证书过期后的受控恢复及数据库替身的建表 CHECK 校验。新增反例、R01–R15、双环境完整开通及两次单租户过期恢复均通过。当前停在本地离线验收完成点，真实云端操作和 T4.3 正式切换继续暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#tenant-opening-expired-tls-and-ddl)

本次审核只依据生命周期分离变更文档。此前 Sandbox 基础资源准备已单独登记，沿用最后核实状态。 [部署准备暂停台账](saas-first-open-ecs-migration-plan.md#sandbox-live-preparation-paused)

以下为历史回执。Sandbox SaaS Web、Cell 和控制库已退役的记录保留，历史继续点及审批均已归档。

**2026-12-15（温尼伯）｜11 个旧 Sandbox Secret 已安排删除。** AWS 逐项回读确认，7 天恢复窗口预计于温尼伯 12 月 22 日结束。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-legacy-secret-retirement-20261215)

**2026-12-15（温尼伯）｜旧 Cell Lambda CA-28 至 CA-30 已删除。** AWS 逐项回读确认三个函数均已查无。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-legacy-cell-lambda-retirement-20261215)

**2026-12-15（温尼伯）｜11 个旧 CloudFormation 栈均已删除。** 最后一座空试验栈 CA-04 回读为 `DELETE_COMPLETE`，仅供该栈使用的临时角色也已撤除。两座 ECR 及原镜像摘要已回读。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-legacy-cloudformation-retirement-20261215)

**2026-12-15（温尼伯）｜Sandbox 旧证据桶 CA-37 已退役。** 旧栈已解除该桶及其桶策略的绑定，98 个对象版本已清空，物理桶已独立回读查无。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-ca37-retirement-20261215)

**2026-12-15（温尼伯）｜租户私网 TLS 直连的本地安装候选已验证。** 公网共享 ALB 仅保留 HTTPS 443，开通以 TLS 9443 访问本单租户任务。当时的继续点为取得明确授权后预览指定环境的两仓固定版本、角色与旧管理路径依赖。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-private-tenant-control-20261215)

**2026-12-13（温尼伯）｜SaaS `foundation:prepare` 已实现并通过离线验收。** 默认预览，获批后按同一计划准备域名、TLS 和区域 RDS CA，回填原材料并交接删除预览。当前唯一继续点是收到明确的真实 AWS 操作授权后，为指定环境生成首次只读预览。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-foundation-prepare-20261213)

**2026-12-10（温尼伯）｜美东默认 VPC 及附属网络资源已删除并独立回读。** 本批无待删除项。下一步等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-virginia-default-vpc-retirement-20261210)

**2026-12-10（温尼伯）｜东京默认 VPC 及附属网络资源已删除并独立回读。** 本批无待删除项。下一步等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-tokyo-default-vpc-retirement-20261210)

**2026-12-10（温尼伯）｜孟买默认 VPC 及附属网络资源已删除并独立回读。** 本批无待删除项。下一步等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-mumbai-default-vpc-retirement-20261210)

**2026-12-10（温尼伯）｜加拿大中部默认 VPC 与五项依赖已删除并独立回读。** 旧 API 容器及公网域名映射仍在。本批退役已核销，下一步等待用户指定其他资源的处置范围。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-default-vpc-retirement-20261209)

**2026-12-08（温尼伯）｜可移植性六项审核修复已完成，离线验收通过。** 两条反例在写入前拦截，控制库、会话续发和双环境 ECR 门禁已回归。唯一继续点为收到目标环境及实际操作授权后生成该环境的计划。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-portability-review-fixes-20261208)

**2026-12-08（温尼伯）｜常驻部署及整套删除工具可移植化已实现，离线验收通过。** 每个环境使用一份目标配置，五组命令行验收及控制库就绪回执演练通过。唯一继续点为收到环境及实际操作授权后按新入口生成该环境的计划。T4.3 正式切换保持暂停。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#platform-deployment-portability-20261208)

**2026-12-06（温尼伯）｜AWS 盘点工具已纳入正式运维目录。** 后续使用 `inventory-resources.mjs` 盘点 AWS 或从已有证据离线生成审核表。新清册和审核表放入独立的输出目录，同批编号可交给统一删除入口。历史回执保留，本轮 AWS 调用为零。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-resource-inventory-tool-20261206)

**2026-12-04（温尼伯）｜残留资源统一删除入口已离线验收。** 后续按原审核清单编号调用 `delete-platform.mjs resources`。默认只读，用户已明确指定删除范围时用 `--apply`。角色、策略、参数及其回读共用适配器，之前的临时脚本只作为历史记录。AWS 调用为零。继续等待其余清册项目的处置决定。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-residual-unified-retirement-20261204)

**2026-12-04（温尼伯）｜CA-58 至 CA-65 已删除并独立回读。** 旧 SpeedFeast 的八个 SSM 参数由一次批量请求删除，按名回读剩余零项，参数值读取为零。继续等待其余清册项目的处置决定。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-residual-ca58-ca65-20261204)

**2026-12-04（温尼伯）｜CA-66 已核销。** 旧租户 ECS 集群 `cell-sandbox-1` 按准确 ARN 回读为 `INACTIVE`，活跃服务、运行和等待任务、注册实例均为零。本次 AWS 写入为零。继续等待其余项目的处置决定。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-residual-ca66-20261204)

**2026-12-04（温尼伯）｜GL-45 已核销。** 同一 Sandbox 登录恢复后，两次按精确 ARN 回读旧 Cell 权限边界均返回 `NoSuchEntity`。AWS 写入为零。继续按残留清册等待其他项目的处置决定。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-residual-gl45-20261204)

**2026-12-03（温尼伯）｜GL-18 已删除并独立回读。** 四区无存续栈引用后，移除旧 Cell IAM 角色及其两项内联策略。GL-45 权限边界仍在，使用数回读为零。其余项目继续按残留清册等待用户决定。 [第 6.1 节](saas-first-open-ecs-migration-plan.md#aws-residual-gl18-20261203)

**2026-12-03（温尼伯）｜AWS 四区残留清册已提交审核。** 东京、孟买、加拿大中部、弗吉尼亚北部及全局服务合计完成 400 条 AWS CLI 资源查询并列出 126 个审核编号。已绑定旧 SpeedFeast API、两座 ECR 所属栈、共享 Worker 资源、计划删除中的 Secret 与未核实项均单列。没有 AWS 资源写入。本轮唯一继续点为等待用户按编号决定处置范围。T4.3／T4.4／T5 状态不变。 [第 6.1 节盘点记录](saas-first-open-ecs-migration-plan.md#aws-residual-inventory-20261203)

**2026-12-03（温尼伯）｜正式删除入口补强。** `delete-platform.mjs apply` 已接入上次退役使用的定向清单和资源处理逻辑。下次有明确下线授权时，用最新环境配置生成一次 `plan`，确认摘要后执行 `apply`。本轮只做本地代码和离线验收。T4.3 正式逐库切换与 T4.4／T5 继续暂停。 [第 6.1 节回执](saas-first-open-ecs-migration-plan.md#platform-delete-scoped-apply-20261203)

**2026-12-02（温尼伯）｜Sandbox SaaS 已核销本套环境的已确认余项，两座 ECR 保留。** 平台基础栈、ALB、旧媒体和 Buyer CDN、专属 S3 与网络、Sandbox 子域、Cell 配套、Aurora 最终快照及已核定旧 Bootstrap 配套均已删除。两座 ECR 各保留两个镜像。跨流程的共享证据和协调资源、默认 VPC 与注册根域保留。旧任务定义和两个 Secret 继续由 AWS 异步完成。当前没有剩余可提交的已核定删除。T4.3 正式逐库切换与 T4.4／T5 保持暂停。 [扩围删除及费用资源回读](saas-first-open-ecs-migration-plan.md#platform-permanent-delete-old-entry-stop-20261202)

**2026-12-01（温尼伯）｜SaaS 常驻部署第 2 步已完成。** 同一私有控制库已完成 `0011–0014` 并独立回读 14 条账本。Web 与 Stripe 两套运行身份和固定 Secret、一笔合成订单及付款均已独立回读。部署入口已验证控制库就绪回执，临时 CloudShell、ENI、安全组及入站均已核销。第 3 步进行中。本地 Web 预览已生成。访问栈 IAM 补件已执行并独立回读，现有角色及权限边界准确更新，两份固定版本 RDS Secret 的读取模拟均通过。Web 云端只读发布预览已独立核对。平台仅三项 Web 变更，平台基础设施与 Cell 均为零。实际发布和现场验收清单已封存。12 月 2 日同范围只读刷新通过，IAM 固定版本权限和云端预览重新核对，原 PowerShell 私密验收会话已匹配。12 月 2 日 SaaS Web 已发布且现场验收通过。ECS 固定摘要、健康目标、域名和同一控制库已独立回读。浏览器健康与登录通过，匿名订单访问返回未授权。用户已明确恢复 T4.3 的 SaaS 控制库测试数据迁移一项。修正后的 Neon 只读盘点已通过。源库和 Sandbox RDS 只读盘点均已通过，临时访问已撤回。用户再次暂停 T4.3。两库盘点回执保留，测试数据导入及租户库切换暂停。本轮 CloudShell、ENI 和临时安全组已核销，原私有 RDS 保持。用户已明确恢复 Neon 测试数据导入。原 Neon 至当前 Sandbox RDS 的一次性数据导入、独立回读和临时入口撤回已封存并离线验收。准确导入清单已获批准。原 Neon 导出的一次尝试已用尽，停在只读阶段，未生成加密包。Neon 的 11 条只读查询已完成，套餐引用的模板版本未通过新增计划约束。保留原模板状态的修正已通过 PostgreSQL 16.14 合成演练。单条新模板状态补件已获批准。本机加密包已重封存并验证。预检第一次 STS 请求返回通用错误，本机 CLI 缓存先前已到期。操作者已刷新原 Sandbox 登录，缓存有效。准确 STS 补核与五项原预检已通过，新临时安全组就绪。导入命令在私密输入阶段停止，尚未启动 psql。临时 RDS 入站与出站已撤回。CloudShell、ENI 和临时安全组均已核销，RDS 未连接或写入。私密输入前移修正已通过离线校验。前移私密输入的新一轮清单已获批准，Sandbox 预检与临时安全组准备通过。Sandbox SaaS 控制库的 38 条旧测试记录和一条管理员凭据已提交并独立回读。本轮临时入站、出站、CloudShell、ENI 和安全组已全部核销。T4.3 正式逐库切换与 T4.4／T5 仍暂停。该导入批次已无待执行的云操作。 [迁移检查点](saas-first-open-ecs-migration-plan.md#t43-sandbox-control-test-data-20261202) [SaaS 部署检查点](saas-first-open-ecs-migration-plan.md#platform-live-deploy-web-step3-local-preview-20261201)

**2026-12-01 · T4.3 原暂停记录。** 原 16 次读证清单仍未执行，保留供追溯。12 月 2 日仅恢复 SaaS 控制库测试数据迁移。 [暂停记录](saas-first-open-ecs-migration-plan.md#t43-pause-20261201)

**此前进度与历史回执。**

**2026-11-28（温尼伯）分支发布变更。** T4.2「安装候选」**进行中**。两仓 ECR 发布入口已本地实现，仓库变量 `ECR_RELEASE_BRANCH` 默认 `main`，由 GitHub Actions 在本人批准后自动推送。两仓源码候选和启用边界已封存。一次性集中只读已完成，GitHub 13／17、AWS 9／9。两仓 `main` 已选定封存候选，两座目标 ECR 和既有 OIDC provider 匹配，两个新角色名空缺。补证批 GitHub 9 次 GET 全部成功，两个专用环境与四个仓库变量均确认缺失，两仓 OIDC subject 已根据实时前缀推导。两仓专用审批环境、锁定 IAM 角色及环境级变量已配置并独立回读通过。两仓首次 OIDC 取证源码已离线封存并核验。两仓首次取证均在令牌端点检查时停止。端点修复及新父提交绑定已离线验证与封存，IAM 信任继续锁定。两仓修复版取证、角色信任开启及独立回读均已通过。两仓首次真实 ECR 发布已锁定本地候选、严格扫描和独立回读范围。平台首次真实发布与独立 ECR 摘要回读已通过。租户因 2 项 HIGH 停在扫描。用户确认继续本次租户 Sandbox 发布并接受两项 HIGH。一次性租户候选已封存并离线通过，租户一次性 Sandbox 发布已通过同镜像推送和独立 ECR 回读，两仓固定摘要已回填原试装清单。合成库引导、环境入口与退出时钟已离线验证，直发镜像保留。原试装清单的 34 次定向只读已在用户确认的屏幕 7:25 截止前全部完成。平台试装及退役模板已完成本地核对。定向补证实际完成 11 项，已确认执行人的 IAM 身份权限及具名旧租户的原网络绑定。用户已确认两小时试装只涉及平台环境，Cell 保持 Original。本地安装及退出门禁已通过 40 项断网测试。仅平台两小时试装审查清单已回填，三个内联模板已核验。T4.2 本机 11 月 29 日 11:00–13:00 的历史现场预检 26 项全通过，试装停在第一笔写入前。原限额内的撤回和停费回读已接通，102 项定向离线测试通过。本机 11 月 30 日 09:00–11:00 已关闭且未试装。分步三次只读已确认同一 Sandbox IAM 身份及唯一 CLI 登录事件，GetSession 返回后未通过本地校验，CLI 会话到期仍待确认。GetSession 逐字段脱敏诊断已接入，34 项定向离线测试通过。获批复核已完成三次定向只读，确认本次只缺模型可选的 lastUsedAt，到期值未留存。lastUsedAt 缺省适配已通过 34 项定向离线测试。获批的三次定向只读已确认自动续期后仍是同一 Sandbox 身份，CLI 登录会话本机到期为 11:48:36，本次回读时余量不足两小时。用户已取消预约两小时窗口。就绪启动和撤回时序已接通，75 项定向离线测试通过。本次现场 A 组三次只读均已执行，CLI 真实会话未覆盖本机 12:07 停费截止，已在预检前关闭。已在同代身份下用两次定向只读查明本次 CLI 会话实际到期为本机 11:48:36，不足原 30 分钟退役准备及 70 分钟停费回读。独立登录重试成功，三次定向只读确认同一 Sandbox CLI 外层会话本机 22:30:20 到期。用户已确认在场到独立停费核对完成，当次 A 组三次只读已通过。控制台登录回执和合并批准在本机 10:49 前未收到，本次在预检前关闭。本轮 A 组及 26 项正式预检全通过，试装槽已打开。终端审查拦截渲染输入，本次停止在首笔云写入前。当次 A 组、26 项预检和封存输入渲染均通过，首次前向身份核对遇到短凭据续期时间差，本次停止于首笔云写入前。本轮合并清单获批，A 组三次只读通过。本机 11:40 前没有当次控制台和在场确认，本轮在预检前关闭。已记录用户同身份控制台和在场确认，新准确合并清单已绑定。当前唯一继续点是在现有控制台会话下确认当次摘要，再执行 A 组与原 26 项预检。预检截止本机 11:53，USD 5 上限保持。 [当次控制台及合并清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-console-confirmed-new-exact-scope) [本轮 A 组及关闭回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-renewal-guard-a-passed-console-unconfirmed) [新合并清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-renewal-guard-pending) [本次身份检查关闭回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-sealed-render-credential-gap-closed) [当次正式预检](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-sealed-render-live) [当次封存输入清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-sealed-render-pending) [试装槽关闭及输入修正](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-parallel-render-input-closed) [本轮正式预检回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-parallel-live-preflight) [交接预绑定回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-parallel-approval) [本次预检前关闭](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-current-field-no-console-before-cutoff) [当次 A 组清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-current-field-a-review) [独立登录及到期确认](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-isolated-login-verified) [独立登录回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-isolated-login-awaiting-user) [实际到期及就绪时限](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-actual-expiry-too-short) [本次 A 组关闭回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-a-coverage-stopped) [就绪启动变更](saas-first-open-ecs-migration-plan.md#t42-shared-trial-on-demand-start) [CLI 实际到期回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-cli-actual-expiry-verified) [可选刷新时间离线回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-cli-last-used-optional-offline) [会话定向复核回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-cli-session-diagnostics-recheck) [会话诊断离线回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-cli-session-diagnostics-offline) [分步会话回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-stepwise-cli-coverage-result) [分步登录回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-stepwise-cli-login-timed) [分步 STS 回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-stepwise-identity) [09:00 窗口关闭回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-0900-closed-before-preflight) [11 月 30 日已批准范围及开窗门槛](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-0900-abc-approved-awaiting-login) [11 月 30 日本地验收和集中待批](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-local-execution-ready) [11 月 30 日开窗复盘](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-0900-readiness-review) [11 月 30 日窗口](saas-first-open-ecs-migration-plan.md#t42-shared-trial-nov30-0900-window) [离线验收及候选窗口](saas-first-open-ecs-migration-plan.md#t42-shared-trial-manual-rds-handoff-verified-1220) [一次待批范围](saas-first-open-ecs-migration-plan.md#t42-shared-trial-remaining-scope-for-approval) [用户核验交接](saas-first-open-ecs-migration-plan.md#t42-shared-trial-user-rds-verification) [同一 CloudShell 历史补件](saas-first-open-ecs-migration-plan.md#t42-shared-trial-same-cloudshell-withdrawal-review) [撤回与停费离线回执及合并待批范围](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-withdrawal-readbacks-offline) [11:00 预检及停在写入前的回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1100-preflight-passed-hold) [11:00 批准及现场门槛](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1100-approved) [10:40 未启动和 11:00 候选](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1040-closed-1100-review) [10:40 准确清单](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1040-reviewed-window) [同窗试装及撤回离线回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-same-window-trial-offline) [10:30 实际预检与停止](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1030-preflight-stopped) [10:30 批准回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1030-approved) [10:10 结果与候选](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-1010-closed-1030-review) [26 项预检离线回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-preflight-batch-offline) [09:50 未启动回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-0950-not-started) [09:50 原清单补件](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-0950-execution-review) [现场覆盖办法已确认](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-console-onsite-confirmed) [InPrivate 实际观察和现场覆盖待确认](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-console-onsite-coverage) [本次单次只读结果](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-regional-console-login-result) [固定区域登录及一次只读](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-regional-console-login-review) [单次 ConsoleLogin 结果](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-direct-console-event-result) [直接 IAM 控制台观察回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-direct-console-observation) [会话覆盖定向取证结果](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-session-coverage-result) [会话覆盖及撤回权限取证](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-session-coverage-review) [08:35 续期核对回执](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-profile-0835-result) [原生 profile 续期审批清单](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-profile-continuation) [08:30 登录覆盖核对](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-0830-session-check) [条件式执行清单](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-execution-review) [两小时试装审查清单](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-window-approval) [仅平台试装与退出门禁](saas-first-open-ecs-migration-plan.md#t42-shared-platform-only-trial) [首次真实 ECR 发布执行](saas-first-open-ecs-migration-plan.md#t42-first-real-ecr-release-approval)。 [本地实现与分支配置](saas-first-open-ecs-migration-plan.md#t42-github-configurable-branch-ecr) · [手动下载记录](saas-first-open-ecs-migration-plan.md#t42-github-image-user-download-implementation)

2026-11-28（温尼伯），T4.2「安装候选」进行中，11 月 27 日试装未开窗。实际入口核对确认公开仓制品和现有发布角色的边界不能承接全部输入。原清单已锁定私有交接、独立会话候选及整批定向只读范围。获准的 22 次只读入口与私有制品、独立会话本地接入已完成，59 项断网测试通过。温尼伯 11 月 27 日 18:31 已完成原 AWS 18 次、GitHub 4 次定向只读，一次性记录已消费，11 月 28 日旧窗口已取消。配置与私有交接已合并成同一份待审范围，桶策略与平台回锁基线已按实际摘要复算。用户已确认配置及交接候选边界。两端正式工作流已隔离封存并通过 57 项断网验证。原源码批已获批准，温尼伯 19:20:06 CST 核对时已过最迟启动点，零请求结束。本地推送与首次 CI 核对入口已通过 9 项断网验证。温尼伯 11 月 27 日 19:33 已验收一次普通快进及该固定提交首次 CI，3 个作业通过。配置、私有归档交接和到期清理的准确执行范围与温尼伯窗口已锁定，30 项离线测试通过。配置执行清单已获批。温尼伯 11 月 27 日 20:17 CST 最迟启动点已过，固定登录仅覆盖到 20:23:41 CST，未满足 20:28 CST 的要求。配置零请求结束，未上传归档，本批无归档版本待清理。同范围替代清单的配置已在温尼伯 11 月 27 日 20:25 CST 完成独立回读。20:38 CST 前未取得覆盖交接窗口的固定登录，交接零请求结束，本批无归档版本待清理。只含私有归档交接和清理的执行清单已绑定实际配置回执。私有归档交接已于温尼伯 11 月 27 日 20:58 CST 完成，两份固定版本独立回读均通过。用户已将对应清理改至温尼伯 11 月 28 日 08:00–09:00 CST，原晚间时段停用。用户随后确认以 Windows 实际显示时间为准。本机 UTC−05:00 的 08:00–09:00 对应温尼伯 07:00–08:00 CST。两份旧归档已于温尼伯 11 月 28 日 07:33 CST（本机 08:33）精确删除并独立回读。两仓直发源码与封存输入已完成本地逐文件核对。平台 81 项源码补件和旧 CI 上传门禁、租户 Distroless 固定值均已封存为本地候选。两仓最终源码候选已封存并离线核验。平台首次 `main` 推送预计只触发 2 个 CI 作业，启动 0 个临时 PostgreSQL 服务。租户保留 3 个作业。按公开仓规则，此次推送的 GitHub 制品只含扫描报告与必要回执。双仓源码已各一次普通快进并独立回读，平台 `241c4baa…`、租户 `874c0575…`。四个首次 CI 运行及五个作业均已回读，平台 2 个全部成功，租户 `docker` 成功、`check` 和 `Build and self-check app` 失败。本批于温尼伯 11 月 28 日 09:21:03.516 CST 收尾，GitHub GET 29／37。租户 CI 测试修复已封存为 `27c95436…`，两份测试文件更新，16 项定向离线测试通过。已核验同次扫描报告，本次 Sandbox 接受 `df67f029…` 上两项明确的 OpenSSL HIGH。正式门禁和首次 CI 结果按原记录。先前的审批后重建方案曾完成交接本地核定。公开作业留原始单平台清单和必要回执，受保护发布作业持同输入复现，原始清单、配置和各层全部一致才可直发。两仓复现尚未实证。两仓的手动 OCI 留证与直发前字节核对已在本地接入。39 项定向测试通过，清单、配置或后续层变化均在模拟 AWS 会话前停止。真实成对复现仍待实测。两仓 OCI 源码候选已隔离封存，工具版本和已有输入已核定。两仓固定材料已补齐，本地复现入口及发布前门禁已离线核验。先前已完成的成对复现材料包与预检入口仅供追溯。 [旧交付包和预检记录](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-oci-carrier-local) [本地接入及验证](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-oci-local-implementation) · [OCI 交接核定](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-oci-byte-continuity) · [Sandbox 例外核验](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-tenant-ci-sandbox-exception) · [本地修复和镜像阻塞](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-tenant-ci-repair) · [租户 CI 定向诊断](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-tenant-ci-diagnosis) [实际 CI 回执](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-dual-source-push-result) · [源码批执行日志](../outputs/t42-sandbox-release-rehearsal-20261127/direct-ecr-dual-source-push.events.ndjson) · [最终本地候选及核验](saas-first-open-ecs-migration-plan.md#t42-direct-ecr-final-two-job-ci) 发布和试装仍依同一清单的各自准确范围另批。USD 5 上限、已确认的 S3 记录范围、私网和退役边界、Sandbox 专用 OpenSSL 例外保持。[仅归档交接与清理清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-archive-only) · [配置与私有归档执行清单](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-config-execution) · [源码快进及首次 CI](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-live-formal-source) · [正式源码与窗口](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-formal-source) · [配置与交接审批](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-config-handoff) · [同日实际结果](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-same-day-result) · [已批入口本地验收](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-hosted-preflight-local-ready) · [实际前置审定](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-hosted-preflight) · [本地接入回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-hosted-local) · [ECR 通道和领取对象](saas-first-open-ecs-migration-plan.md#t42-shared-trial-ecr-hosted-carrier) · [现场绑定回执](saas-first-open-ecs-migration-plan.md#t42-shared-trial-live-binding) · [三项候选离线验收](saas-first-open-ecs-migration-plan.md#t42-shared-trial-rds-exit-expiry-local) · [两小时试装与停费边界](saas-first-open-ecs-migration-plan.md#t42-shared-trial-two-hour-stop-decision) · [第 6.1 节](saas-first-open-ecs-migration-plan.md#first-open-current)

**11 月 27 日变更。** 本次只调整镜像发布路径。GitHub Actions 构建、扫描平台与租户镜像，经批准后按已审摘要直接推送到各自的私有 ECR 仓库。两份旧 S3 归档已独立回读确认清理完成。11 月 28 日已完成两仓最终候选与公开制品范围的本地核验。原七项远端只读清单留作历史，远端 `main` 核对并入正式源码推送阶段。PostgreSQL 16 和 18 沿用已有通过记录。[GitHub Actions 直发 ECR](saas-first-open-direct-ecr-change.md)

11 月 26 日的双 VPC、全私网和双 RDS 实例试装清单已归档。其预算、读取范围与时段仅适用于当时方案。原停费状态和历史回执见[旧清单](saas-first-open-ecs-migration-plan.md#t42-web-trial-decision)。

2026-11-24（温尼伯），T1–T3 已按原范围完成离线验收。T4.1 的双库适配和合成数据导出、恢复、对账、回退均通过，控制库使用现有 Neon 18.7 测试库，租户使用现有本地 `SpeedFeastMain` 15.3。租户 `public."Order"` 只读，演练写入限原 `test` schema 的合成对象，回滚后核对仍为空。固定整库基线需在适用的 PostgreSQL 16.14 隔离目标验证。**本地开发和测试时，SaaS 控制库使用现有 Neon 测试库，租户服务端使用用户已有的本地数据库。** 租户本地库未启动时，暂停依赖它的测试，通知用户启动，待原库可连接后继续。执行者不得自行启动数据库服务或新建替代库。SaaS 部署到 AWS 后，其控制库使用私有 Amazon RDS for PostgreSQL；租户 ECS 部署到 AWS 后，其业务库也使用私有 Amazon RDS for PostgreSQL。RDS 私网实连在获批的 T4.2 验证。[SaaS 首开 ECS 总方案](saas-first-open-ecs-migration-plan.md#rds-migration) · [T4 顺序与完成标准](saas-first-open-ecs-migration-plan.md#t4-sequence)

每轮开始说明当前 T 编号、检查点、目的及允许的对象和动作。涉及数据库时，按“组件、运行环境、目标库”核对本轮连接。收尾在同一行记录实际目标、动作、证据、范围差异、剩余项及下一步。连错目标或目标身份不明时停止该项，按实登记。旧测试中自动建库、启停服务的入口只供历史追溯。各检查点统一记在[总方案第 6.1 节](saas-first-open-ecs-migration-plan.md#first-open-current)。检查点、状态、批准范围、阻塞条件或唯一下一步变化时，在同一次文档更新中对齐本节、总方案第 6.1 节和主线顶部。阶段边界有改动时，一并核对总方案的阶段通过条件和现行待批清单。用户调整主线时先在本节登记范围与继续点，再执行获准动作。AWS 继续按既有安排停费。真实读取、安装、逐库切换、公私网环境验收和退役按各自批准范围执行，T5 单实例真实开通另审。

原独立开通 ECS 方案的 T1 镜像、T2 实例审批与日志、T3 模拟 ECS 验收均已完成。子进程在 Web 容器内的实际启动、去重和退出另在 T4.2 取得新证据。[T1 完成记录](saas-first-open-ecs-migration-plan.md#t1-完成记录2026-11-24-164542温尼伯) · [T2 完成记录](saas-first-open-ecs-migration-plan.md#t2-完成记录2026-11-24温尼伯) · [T3 完成记录](saas-first-open-ecs-migration-plan.md#t3-完成记录2026-11-24温尼伯)

## 历史：D2 日常版本发布已结案（2026-11-17，温尼伯）

下方为本次主线调整前的现场状态与历史记录。旧首开安装、补核、排期、审批及继续点仅供追溯，旧窗口与永久槽保留。

**云动作当前先等用户通知恢复。** 11 月 24 日完成[本轮停费及独立核验](aws-environment-tool.md#11-月-24-日更新两台-alb-与平台控制台-dns-纳入停用及恢复)：平台 ECS、两台 ALB、控制台 DNS 和两数据库均按约定停用，旧 API 记录和数据未删除。恢复清单与停前原件已经封存；不自动恢复、不开首开窗口或领取任务。本轮停费未改首开残留权限或证据桶保护。

**当前唯一继续点（11 月 24 日）：** [同任务的真实本机安装入口已离线接通](aws-sandbox-fc41597f-owner-transition-review.md#统一安装审批草案保护安装恢复)。原窗口已关闭，约 90 分钟安装及收尾另留发布时间，和实际首开至少隔 10 分钟；只重排可用时段及集中补核新时段确需的过期动态事实，齐备后合为一份真实安装审批，不重盘点或扩 IAM。安装前仍由 Inspector 独立核对固定版本；安装终态为同一 Source 的只读子进程，正式独立技术验收不变。GitHub environment 由用户本人批准，安装与正式首开分别授权，未签发实际 SHA、推送、安装、调度或领取。

**已完成的首开前置源码：** [首开前置收口](aws-sandbox-fc41597f-owner-transition-review.md)：正式保护包固定准确 Grant 执行 ACK，由同一正式 Inspect 在领取前独立回读并经 `01-inspector-ready` 交接。RunOnce 只有核对通过才可领取，不新增运行，不把安装回执或 Source ACK 当成独立证明。148 项离线回归通过，原候选与回执不改。

原安装续件仍需锁定超限模板新暂存键的既有独立读取来源，并把该键的写入、固定版本读取、保留和 CFN 取版缺证一次并入原到期事实补核另审。已记录的锁定 Inspector、旧桶策略或模拟不能当作实际权限。原三栈状态范围 `STS 1＋元数据最多 20`，有明确既有读者后暂存增量最多 4 项（读者尚缺身份元数据再精确加 1 项）。不重查 GitHub、ECR、静态安装或支付。历史 **23:10 至次日 00:00** 候选晚于旧事实 **19:24:12.527**，不延长、不预约。该离线阶段未联网、上传、安装、推送、签发、调度或领取；无执行 SHA。

本地已接通[安装阶段的固定版本暂存回读](aws-sandbox-fc41597f-owner-transition-review.md#超限模板的准确供给)：先内联启用既有 Inspector，再用同一次 `install-readback` 从实际 PUT ACK 指向的安装对象版本读取并交回执，才允许 Provisioner 变更；回锁恢复原权限。仅覆盖安装段，不改变正式执行／撤权边界。真实窗口、准确键和权限尚未冻结或启用。

**共享栈前置已合并进[原安装清单的续件](../ops/aws-sandbox/reviews/fc41597f-one-window-shared-predecessor.prepared.json)。** 只接受两改一增、单次固定版本变更集、执行前 Original 比对和执行后同一 Inspector 的独立回读。失败或不明停止后续 Grant，不重试、不自动撤销共享栈；只允许原 CloudFormation 托管回滚。158 项源码与 81 项相关离线测试复用。已有 50 分钟仅为安装候选排期；原时效不延，正式首开批准与绝对窗口未绑定，不能生成准确键。新读只按续件 `STS 1＋最多 24 项元数据` 在准确输入齐备后另批；本轮不改运行代码、不调用提供者，无执行 SHA。

**只拆开安装与正式证明的循环依赖。** 同一任务显式使用 `deferred-cleanup-proof/v1` 时，安装摘要只排除晚到的清理权限证据摘要；其他字段（含来源／版本／真实时序）及完整模板、固定版本门槛不变。正式启动另以受保护记录校验完整批准摘要，仍认证实际只读 SQL 回执与清理权限证据，缺失或不符不得领取；三个角色绑定同一正式启动记录。旧格式语义不改，旧清理会话入口不重放。下一步只定稿真实安装意图和键，不调用 AWS、不延长期限或改变审批范围。

**安装定稿核对：** [合并续件的输入核对](../ops/aws-sandbox/reviews/fc41597f-one-window-shared-predecessor.prepared.json)已从封存原件复算全 13 项参数摘要，不重读私密配置。剩余不可代填的是本租户的图片 CDN 与持久化证据、同一正式窗口。11 月 19 日准确桶曾返回 404，仅为历史。只先在另批后定向核对这个桶，不额外盘点或启用资源，不在同一 50 分钟内强塞正式首开。未得到准确字段，不生成安装键、批准 SHA 或开窗。

**图片桶定向回执：** 温尼伯 11 月 23 日 18:16 刷新后，固定 Source STS 身份匹配；准确桶的一次 `HeadBucket` 返回 HTTP 404。原凭据加载失败保留。未证明可用桶、CDN 或持久化，未查询分发、列桶或写入，不重复同一查询。下一只准备本任务已列入的图片持久化前置，实际创建、更新或其它读取另审；不启动首开。

**图片持久化审批草案已就绪：** [同租户五资源草案](../ops/aws-sandbox/reviews/fc41597f-tenant-media.prepared.json)只替换原模板的准确租户、名称、CORS；复用私有版本化桶、OAC 和 `products/*` 边界。实际操作另审：仅准确新栈、最多一次 `CreateStack`，独立确认五项资源、私有桶保护和实际 `Deployed` CDN 输出后才写入首开证据。沿用终止保护、Retain 及失败保留，不改 IAM/DNS，不上传图片。新栈占用未查，无执行 SHA、创建或首开；不代填 URL 或持久化证明。

**同名栈定向核对通过，等待实际创建批准：** 温尼伯 11 月 23 日 18:24 固定 Source STS 1 次和准确 `DescribeStacks` 1 次，CloudFormation 明确报告拟建栈不存在；复用原 18:16 桶 HEAD 404，不重查。两次结果不预留名称。[一次创建及独立核验清单](../ops/aws-sandbox/reviews/fc41597f-tenant-media-create.review.json)原始文件 SHA-256 `02d02540867c2801878c5b7cf5f6b46b693f01bcd754c66996049a42e9cabcb0`，尚未批准。只能在温尼伯 22:41:03.870 前开始，AWS 调用于 23:16:03.870 停止；不执行安装或正式首开、不延长时效，不重试或清理。过期不复用这份 SHA。

**图片栈已创建，独立核验未完成（温尼伯 11 月 23 日 18:42）：** 刷新 Source 后按原 SHA 执行，保留原零调用失败。固定身份 1 次、`CreateStack` 1 次，准确栈 `techlong-sandbox-media-e9fdccd5d8c7685c-v1/57fc39c0-e79f-11f1-b6c9-02ffd0008b79` 经 5 次查询达到 `CREATE_COMPLETE`，永久创建槽已用。独立进程通过栈、Original、五项归属及三条 CloudFront 配置核对，止于 `HeadBucket` 的本地 `TypeError`（已计一次尝试，无 AWS 响应；离线复现为跨进程凭据到期字段字符串未恢复为 Date）。[建栈回执](../.local-secrets/fc41597f-tenant-media-create-v1/run-after-source-refresh-result.json)与[独立停止回执](../.local-secrets/fc41597f-tenant-media-create-v1/inspect-result.json)保留。未签媒体输出、未生成持久化摘要、未安装或领取。后续只另审准确原栈与原桶的只读补核；不再建栈、不清理、不启用首开。资源已存在，可能计费。

**同租户图片前置验收通过（温尼伯 11 月 23 日 19:08）：** 保留原停止回执；刷新 Source 后仅做 STS 1、原栈读取 2 和原桶读取 8，AWS 写入及 CloudFront 补查均为 0。从同一未更新的栈重新确认五项资源归属，复用原 CloudFront 配置核验，八项原桶保护全部通过。已把[实际 CDN 输出及持久化摘要](../.local-secrets/fc41597f-tenant-media-create-v1/verified-media-outputs.json)绑定进[合并续件](../ops/aws-sandbox/reviews/fc41597f-one-window-shared-predecessor.prepared.json)。不重复创建或盘点；这不证明应用已上传图片，也不授权安装、调度或领取。正式窗口、必要事实时限及安装键仍未定稿。

**排期核对（本机）：** 原 23:10–次日 00:00 只能作安装候选。候选五段最后写入截止 23:58，仅余两分钟，无法兼作要求领取后至少十分钟的正式首开。若本人可连贯配合两小时，同一[合并续件](../ops/aws-sandbox/reviews/fc41597f-one-window-shared-predecessor.prepared.json)列候选：温尼伯 11 月 23 日 23:10–次日 00:00 安装、00:00–00:10 交接、00:10–01:10 正式首开。该排期未确认；只有实际安装已回锁并独立回读、正式批准和正常／失败撤权余量齐备才推进。旧事实截止 19:24:12.527 不覆盖安装；若按候选覆盖至 01:10，最多五小时的新事实只能在 20:10 或之后实采且另批。仅在正式时限和真实 Inspect 输入锁定后派生准确键；首开及安装批准仍分开。预计补核仍为 STS 1＋最多 24 项已指定 AWS 元数据，不重查图片、GitHub、ECR、支付或已完成静态安装。未联网，不执行、不预约、无新增批准 SHA。

**本人可配合时段已确认，未批准开窗：** 温尼伯 11 月 23 日 **23:00–23:50** 安装、**23:50–00:00** 交接、次日 **00:00–01:00** 正式首开；**01:00 硬截止**。原五段安装等长平移、正式分钟表仅离线候选；00:50 后预留撤权与完成核验，不用于重试。若真实建栈、运行检查和撤权不能保证落在批准边界内，不启动；不可用时间覆盖证据。要覆盖到 01:00，五小时事实最早在 20:00 实采。现有任务和版本回执只保留摘要，不能代替独立 Inspect 输入；集中补核另审，拟新增一次现有 `.env.local`、一条验证 TLS 的 Neon READ ONLY 连接、最多 7 条 SQL，仅准确任务、发布模板、原环境策略和容量投影，匹配后才按原 STS 1＋AWS 元数据最多 24 的范围。复用真实图片回执、原发行和已安装静态材料；不查 Stripe、不重做已通过项。未开窗、无执行 SHA。

**20:00 集中只读补核停止（温尼伯 11 月 23 日）：** [Neon 回执](../.local-secrets/fc41597f-first-open-consolidated-preflight-v1/neon-result.json)记录配置 1 次、验证 TLS 的只读连接 1 条、SQL 6 条，准确待审任务、当前版本绑定及已发布模板在进入第六条前均匹配。第六条返回后触发 `BINDING_PRESENT_OR_CAPACITY_UNAVAILABLE`；原回执未区分共享环境绑定、容量或数值校验，不能断定其中任何一项。未提交只读事务、未封存完整 Inspect 输入；关闭连接，无 SQL 写入。AWS STS/读取/写入、调度及领取均 0，不继续、重跑或改共享绑定。本机同时确认已封存的 Management 桥与 Express 入口仍固定旧发布的操作摘要 `499bc72e…`，当前同任务、同计划、绑定发布应派生 `4c587b83…`；不以旧摘要替代真实 epoch。下一只解决已定位的旧版本引用，并明确第六条结果需要何种最小定向区分；新读另审。未获可执行计划，不因 23:00 到点启动，不改变 01:00 硬截止。

**两项离线修正已完成：** [Management 桥](../ops/aws-sandbox/first-open-management-bridge.ts)与[受保护 Express 入口](../ops/aws-sandbox/first-open-express-runtime.ts)从已验证的准确任务发布、原计划及配置派生同一操作摘要；与 Neon 围栏一致，当前发布查旧摘要则停止，历史无任务发行路径保留。回归验证正确围栏到达受限入口、错误围栏及篡改发布被拒绝。[Neon 离线判定](../.local-secrets/fc41597f-first-open-consolidated-preflight-v1/neon-capacity-diagnostic.mjs)分别报告有效共享绑定和容量已满两个标志，并拒绝无效投影或计数；未更改历史查询脚本和停止回执。下次定向只读查因才可判明第六条，不重做已通过项、不把原失败改成通过。新事实、源码封存及执行审批尚未完成；未连库、未调用 AWS、未推送或调度，任务未领取。

**定向补核确认当前容量已满（温尼伯 11 月 23 日 20:13）：** [只读回执](../.local-secrets/fc41597f-first-open-consolidated-preflight-v1/capacity-readback-result.json)：现有配置 1 次、一条验证 TLS 的 Neon READ ONLY 连接、SQL 4 条（业务 SELECT 1），原 Sandbox 环境无共享绑定；排除待审部署后按原状态口径计入租户 **1 / 上限 1**，结果 `CAPACITY_FULL`。本次是新快照，原合并错误回执不改；未读占位实例的身份、任务或模板，计数不证明占位租户的 ECS 在运行。无数据库写入、AWS 调用、安装、调度或领取。不提高容量、不改已有租户状态；下一只在另批后定位这一条占位记录并确认能否按既有停用或退役流程释放。没有可执行 SHA，23:00 不自动开窗。

**唯一容量占位已定位（温尼伯 11 月 23 日 20:17）：** [精确只读回执](../.local-secrets/fc41597f-first-open-consolidated-preflight-v1/occupancy-readback-result.json)显示原验收实例 `app_e897a4377bce498b9c5ee9e64509dcad` 为 `active`，唯一计入部署 `dep_7c99bd249470184852f0dc74` 为 `ready`；同部署的资源账本仍为 `verified`、未标销毁，无清理排程。仅配置 1 次、验证 TLS 只读连接 1 条、SQL 4 条（SELECT 1）；不查账户、订阅或业务内容。节费工具只处理 AWS，不改变上述平台状态；既有受围栏保护的清理须证明工作负载、数据库和 Secret 三阶段完成，才会把部署变为 `rolled_back` 并释放名额。现无环境执行绑定，不能直接跑普通清理；也不删库或手改状态释放名额。保留旧验收租户与正式退役是不同决定，先由用户选方向，再另审。不写库、不调用 AWS、不扩大容量、不调度或领取，不自动开窗。

**原只读记录（温尼伯 11 月 23 日）：** [GitHub 定向只读核对](../ops/aws-sandbox/reviews/fc41597f-tenant-authority-and-cleanup-install.github-origin.prepared.json)已在 15:01:18 按第五项不符停止。[原回执](../.local-secrets/fc41597f-install-readback-source-seal-v1/github-origin.20261123.observed.json)显示当前 `main=add46555…`、现有 dispatcher、本人 environment 门禁和唯一 `main` 分支规则均通过；OIDC subject GET 返回 HTTP 200，但不满足封存预期，未保存具体不符字段或原始响应。不能据此断言配置漂移，也不能判通过。未重试、未调用 AWS 或数据库，无推送、签发、安装、调度或领取。

经另批，[字段诊断](../.local-secrets/fc41597f-install-readback-source-seal-v1/github-oidc.20261123.diagnostic.json)于 15:04:28 完成：同一端点 GET 1 次，HTTP 200，仅缺 `include_claim_keys`。原清单误把这项当成必返字段；[GitHub REST 说明](https://docs.github.com/en/rest/actions/oidc?apiVersion=2022-11-28#set-the-customization-template-for-an-oidc-subject-claim-for-a-repository)明确默认模板忽略这个自定义字段。经明确要求，已在[本地预检](../ops/aws-sandbox/first-open-github-oidc-preflight.mjs)只修这一点：默认模板、不可变 subject、准确仓库前缀仍须完全匹配，拒绝非空或畸形 claim 列表。

[离线修正回执](../.local-secrets/fc41597f-install-readback-source-seal-v1/github-oidc.20261123.reconciled.json)绑定原清单、停止和诊断回执，保留原字节和观测时间。既有 GitHub 来源及门禁元数据可按修正规则使用；不等于签发了 token 或证明 AWS 角色可用。下一只复用既有观测、[封存源码](../.local-secrets/fc41597f-install-readback-source-seal-v1/result.json)和[离线重建的首版发布记录](../.local-secrets/fc41597f-install-readback-source-seal-v1/task-release.offline-derived.json)收口正式首开准确审批及本人窗口，不重查仓库、ECR 或其他已经通过的项目。本次没有云写、GitHub 改动、签发或调度；不是执行批准。

独立时间窗及受保护计划的派生约束已并入上述封存：最多 55 分钟，且须于正式首开开始和原事实截止（温尼伯 11 月 23 日 19:24:12.527）之前结束。仍须绑定正式首开的准确审批、本人可配合的时间，以及准确 Provisioner／Inspector 原栈目标和观察期间的桶策略；只读核对不启动窗口。缺件时不编造可运行计划或执行 SHA；真实 run ID 只在另批单次派发 ACK 后绑定。独立 Inspector 撤回保留专用会话的显式 Deny；以后正式身份变更须以撤回后的实际原像为基底，不静默恢复旧模板。实际 G1 授权验证仍另审。

[独立安装回读入口](../ops/aws-sandbox/first-open-install-readback.ts)不查 RunOnce、不加载业务运行包、不领取。预定两个时点各取一次快照，每阶段最多 10 项元数据，两阶段共用 1 次 STS 签发与 1 次 STS 身份核对。额外内联/附加或边界漂移在展开正文前停止。Grant 未通过仍核对 Relock；入口不执行撤回，工件须与准确执行回执比对。

**新一轮已确认的限定只读补核已通过（温尼伯 11 月 23 日 14:24:15）：** [只读原回执](../.local-secrets/fc41597f-scoped-authority-refresh-20261123-after-login-1.result.json) SHA-256 `3abf23cef29b72f7283f8e36492df040e1863ba99bb5229d92a99c58299b67a5`。固定 Source STS 1＋CFN 9／IAM 8／S3 2／Secrets Manager 1；三栈原模板、参数布局和未决变更集核对通过，Provisioner／Inspector 仍是原关闭布局，默认边界 v6、证据桶版本化和策略匹配，准确 G1 名称不存在。没有写入、私钥／Secret 值读取、会话签发、GitHub 调用或领取。

**当前唯一继续点（温尼伯 11 月 23 日）：** [原合并审批的单任务补核段](../ops/aws-sandbox/reviews/fc41597f-tenant-authority-and-cleanup-install.prepared.json)已列清本次确认范围：固定 Source STS 1 次＋AWS 元数据最多 20 次，仅核原归属栈、Provisioner／Inspector、原 ProvisionerBoundary、原证据桶和同任务 G1 名称。事实过期不延，读到漂移或 G1 已存在就停。安装独立回读仍需同一 Inspector 的单独只读会话：现有正式 Inspect 依赖 RunOnce 对端，不冒称可独立签发；执行前必须锁定唯一内联和唯一边界／附加策略，才能兑现每阶段最多 10 次元数据。当前没有同策略的 G1 真实授权证据；真实创建和直接 TagResource 拒绝只可作为另批首开的停止门禁，后者虽仅提交相同标签，仍是写 API；若要求首开前实证则停止。此确认只开只读补核，不批准会话签发、安装、推送、调度或领取，不重做静态安装；仍无可执行 SHA。

**本次确认的尝试已停止（温尼伯 11 月 23 日 14:22:20）：** [本机去敏回执](../.local-secrets/fc41597f-scoped-authority-refresh-20261123.result.json)为 `STOPPED_NO_RETRY / CredentialsProviderError`，停在读取固定 Source 登录快照。STS 0、元数据 0、写入 0；未判断 G1 是否存在，未生成新事实或启动会话。原尝试保留，不重跑；需要本人先刷新固定 Source 并明确批准同范围的新次读取。

权限回读新回执只声明已安装策略文档匹配，不接收旧的“已允许 CreateStack”布尔回执；固定版本 GetObject 及真实提交结果仍单独核验。准备有效权限投影时，只解析已锁定的 `ProvisionerPrincipalArn`，从真实原件按当前核验器的同一 canonical JSON 口径重建摘要，不把旧预检的排序摘要直接抄入，也不改写旧回执。

**当前唯一继续点（温尼伯 11 月 22 日 09:14:03）：** [Neon 单项静态绑定](aws-sandbox-fc41597f-static-neon-only-review.md) SHA `6e6c0ad3aa660a5c55fb9203c04715238708afc072fa3236613620e1ed2e82ee` 获批后已单次成功。[最终回执](../.local-secrets/fc41597f-static-neon-only-v1/result.json)为 `STATIC_INSTALL_VERIFIED_NOT_LAUNCHED`；固定 S3 GET 1、Neon 验证 TLS 2 连接／32 次 SQL、一次持久 COMMIT，独立回读通过且临时授权回滚已核对。任务仍待审、未领取，现绑定 `release_c77f6f23434ce878a0254f1c8869ed6a`；新待审摘要 `73e289352ae8feb39b8cb9ba4e0df1dc7c72868f617dee9a388acd99c9df9fcd`。未重做 Aurora/发布，未建租户库或部署。只可另批准备同任务真实首开；不复用旧窗口、重跑已办理阶段或移除待审门禁。

**当前唯一继续点（温尼伯 11 月 22 日）：** 用户确认 Aurora v2 独立只读回读 COMMIT，七项均 true，[新回执](../.local-secrets/fc41597f-aurora-readback-v2/observed.json)单独封存；旧安装未重放，旧 `memberships=false` 和停止槽原样保留。只准备同一待审任务剩余的 Neon 静态版本绑定和独立回读；前次窗口已过，不重开、不重启旧接续，不重复 Aurora 或买家验收。任何新增读取、执行仍另审；Neon 未连接或写入，任务未领取、实例未开通。

**当前唯一继续点：** 本人定向只读回报确认三个固定角色均仅有正确的 `rds_iam` 记录；Definer 唯一入向记录属于 DBA，`ADMIN/INHERIT/SET` 均关闭，且不是 DBA 自授。已仅新增[回读 SQL v2](../ops/aws-sandbox/first-open-fc41597f-aurora-readback-v2.sql)：允许这一种单条非自授无选项记录，另外保留无入向记录或单条原准 DBA admin-only，并拒绝多条、额外成员或激活 SET/INHERIT。十个本机内存 PostgreSQL 合成用例通过，其他六项及原版字节/失败回执不变。本轮不连库、不重跑安装、不改授权或进入 Neon；只待另批按新版进行独立只读回读后决定剩余 Neon 接续，不重开旧槽或期限。

**当前唯一继续点（温尼伯 11 月 22 日 00:11）：** 数据库静态接续已核验[固定版本后端证明](../.local-secrets/fc41597f-static-db-continuation-v1/backend-proof-verified.json)。用户确认 Aurora 固定安装与独立只读事务均 COMMIT，但[实际去敏回执](../.local-secrets/fc41597f-static-db-continuation-v1/aurora-attestation.json)为 `memberships=false`，其余六项 true。本机按清单在 Aurora 门禁[停止](../.local-secrets/fc41597f-static-db-continuation-v1/stopped.json)，不是安装未写，也没有把回读记为通过。Neon 配置读取、连接、SQL 和槽均未开始；不重跑安装、不撤回、不领取、不部署。只在另批后对原 writer 的三条角色及 definer 的成员关系做定向只读查因（仅计数与标记），不自动修权限；原期限不延。

**当前唯一继续点：** [剩余数据库静态接续](aws-sandbox-fc41597f-static-db-continuation-review.md)已离线封存回读，SHA `997896a819618c71bb0e8ee4d69e0471623fc5a012dee8f5bab99a6fe9239f14`，待批准。复用此前买家验收及已完成资源；只取一个固定版本后端 S3 证明，然后本人一次固定 Aurora 安装及独立只读复核，凭两次 COMMIT 和去敏回执继续同任务一次 Neon 原子换绑及独立核验。原温尼伯 01:35:32 启动／03:20:32 完成不延，DBA 回执最迟 03:00:32。20 项离线测试及定向 lint 通过；未联网、读配置、连库、执行 SQL、领取或启用实际首开。无需旧取证角色、A/B 或 OID/SHA。

**当前唯一继续点（温尼伯 11 月 21 日 23:40:21）：** [已有买家变更集单次清单](aws-sandbox-fc41597f-buyer-alias-execute-existing-review.md) SHA `1e187c2bba9e60cebc7214bc7388d41af3e1c835ac8e0fe13f26a328b1bb2f41` 已完成。[独立验收回执](../.local-secrets/fc41597f-buyer-alias-execute-existing-v1/result.json)为 `BUYER_ALIAS_VERIFIED_NOT_LAUNCHED`：原栈终态、原物理 ID、两个域名和新租户运行配置通过；实际 CFN STS 2／元数据 31／Create 0／Execute 1。未重发、改 IAM、操作数据库、领取或部署。静态安装下一步仅准备剩余的 Aurora DBA 权限安装与独立回读、Neon 同任务版本换绑及独立回读，实际另审；不回到已取消取证流程。实例未开通，真实首开另审。

**当前唯一继续点（温尼伯 11 月 21 日 23:26:26）：** [买家域名单次接续](aws-sandbox-fc41597f-buyer-alias-continuation-review.md) SHA `81e7b3f0842d9da99e3b66a37c02c0a0e363ee66c8768df93fd067368c6cef82` 已获批并单次启动。[原栈的新 Change Set](../.local-secrets/fc41597f-buyer-alias-continuation-v1/buyer-create-ack.json) 已创建，ARN 尾段 `208614f5-5343-4bc4-b1e9-ec2e95a6f4ac`；在 AWS 报为可执行后，程序因差异未满足固定四项合同以 `FIRST_OPEN_STATIC_CFN_CHANGE_SET_DIFF` 原样[停止](../.local-secrets/fc41597f-buyer-alias-continuation-v1/stopped.json)。未 Execute，未改域名，未做 DBA、Neon、领取或首开。只在另批后用 STS 一次和该 ARN 一次 DescribeChangeSet（不翻页），投影动作、替换和属性范围以区分返回形状与真实超范围；不查旧失败、不重建、执行、清理或复位。原期限不延；以下旧继续点保留追溯。

**当前唯一继续点：** [同范围接续审批](aws-sandbox-fc41597f-source-refresh-continuation-review.md) `1968d9a8…` 已获批，限定补核通过。平台由普通 PowerShell 单次启动，用户批准 [44985089399](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44985089399)；[独立回执](../.local-secrets/fc41597f-publish-static-refresh-v4/platform.result.json)为 `PUBLISHED_AND_INDEPENDENTLY_LOCKED`。实际 STS 7／AWS 元数据 72／CFN 写 2（Grant/Revoke）／GitHub GET 21／POST 1，未替换 ECS。接原范围后端一次快进和调度，只有其真实证明通过才进入静态段；不重复旧发布、安装或领取。

**后端运行已成功：** [非强推确认](../.local-secrets/fc41597f-publish-static-refresh-v4/backend.push.ack.json)匹配 `add46555…`；用户批准 [唯一 run 44985475148](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44985475148)，[运行回执](../.local-secrets/fc41597f-publish-static-refresh-v4/backend.result.json)记录温尼伯 11 月 21 日 22:34:39 `success`，实际宿主 GitHub GET 17、push 1、dispatch 1。静态入口先独立核对审批、制品、固定 S3 证据及 ECR；未核验不写静态资源，不重跑，不领取。

**最新唯一继续点：** 后端[独立证明](../.local-secrets/fc41597f-static-install/backend-publication-observed.json)已匹配 GitHub 原审批、制品及绑定固定 S3 版本；平台与后端真实 ECR 摘要均已核对。静态段温尼伯 22:35:33 在 `FIRST_OPEN_STATIC_BUYER_CERTIFICATE_VALIDATION_RECORD` [停止](../.local-secrets/fc41597f-publish-static-refresh-v4/static-phase.stopped.json)。已发生一次 ACM 申请，精确[服务器回执](../.local-secrets/fc41597f-static-install/buyer-certificate-ack.json)为 us-east-1 `7f7eea2c-846c-410c-a1e6-900942439f12`；校验拦截某条返回的记录形状，没保留原值也不知道哪条谓词不符。DNS、signer、CFN、买家调度、DBA、Neon 写及领取均 0。静态槽保留已使用；只可另批对这张证书一次精确 DescribeCertificate，判断现有证书是否可按原范围接续。不重发证书、镜像、清单或改 DNS，不自动清理。

**ACM 单次核对已完成（温尼伯 22:38:22）：** [去敏回执](../.local-secrets/fc41597f-static-install/acm-readback-1.result.json)确认同一 ARN、准确两域和 CNAME 记录名均匹配。这张证书未签发；旧买家域已验证，新租户域仍待验证。两条 ACM CNAME **目标值**在 `_` 加 32 位十六进制令牌与 `.acm-validations.aws` 之间各有一个 10 位字母数字标签，当前代码只接受无该标签的形式。仅 DescribeCertificate 1，STS、其他 AWS 调用和写入均 0，未保存令牌。只离线修这一个目标值格式及回归；未来另审引用同一证书的接续，不重发镜像、证书或写 DNS。

**单点格式修复已完成：** [CNAME 目标校验](../ops/aws-sandbox/first-open-static-buyer.ts)兼容原格式及本次观察到的单个 10 位字母数字标签；保留固定记录名、两域与目标后缀校验。8 项定向离线回归通过（未知／多余标签或后缀仍在 DNS 写前拒绝）。没有调用 AWS、改 DNS 或重跑已消费的静态槽。下一步只准备使用同一 ARN 的静态接续，实际 DNS 和安装仍另审；不重发镜像或重申证书。

**当前唯一执行点（待明确批准）：** [同一证书静态接续](aws-sandbox-fc41597f-static-acm-continuation-review.md) SHA `b13fd063f299e8ac16d3d3f119eb02e6326df6039223b5f3730639ef751b2b5f` 已封存，离线校验原七份回执、旧发布和新源码匹配。使用新专用槽，既有发布仅需固定 S3 证明 1 次＋ECR 当前摘要，禁止重申证书、发镜像或重读 GitHub 发布制品。最多只新增新租户一条验证 CNAME，不改旧域；其他仅同一份原静态范围。沿用原时间：温尼伯 01:35:32 前开始，03:20:32 前写完；首开另审。本轮无联网或执行。

**静态接续已获批并单次启动（温尼伯 11 月 21 日 22:53:31）：** [现有证书复用](../.local-secrets/fc41597f-static-install-acm-continuation/buyer-certificate-reuse-intent.json)和[唯一新租户验证 CNAME 回执](../.local-secrets/fc41597f-static-install-acm-continuation/buyer-validation-dns-ack.json)均已记录。等待原证书签发，未见后续安装结果，不开首开、不重跑或复位。

**最新唯一继续点（温尼伯 11 月 21 日 23:04:01）：** 原证书已签发，签名材料、Access 和 Hosting 已独立核验；用户批准的[买家发布 44987520965](https://github.com/veinyyxy/speedfeast/actions/runs/44987520965)已核验并记录 CDN 缓存失效。静态段在买家别名栈 `techlong-sandbox-buyer-web-v1` 的 [CreateChangeSet 尝试](../.local-secrets/fc41597f-static-install-acm-continuation/buyer-create-attempt.json)后[停止](../.local-secrets/fc41597f-static-acm-continuation-v1/static-phase.stopped.json)：`FIRST_OPEN_STATIC_CFN_APPLY_STOP_NO_RETRY`，无创建 ACK、不曾执行该变更集，是否留下未执行变更集仍未知。DBA 和 Neon 未到达；未取得首开窗口、未领取、未建租户库或部署。只在另批后按精确名称只读核对该变更集和必要时同次创建的失败原因。已完成动作与两轮旧记录全部保留，不重发、重跑、复位或自动清理。

**当前唯一继续点：** 已批准的[条件式合并审批](aws-sandbox-fc41597f-static-continuation-review.md) `c19dad38…` 在温尼伯 11 月 21 日 22:11 的首次 Source STS 停止：[回执](../.local-secrets/fc41597f-publish-static-refresh-v3/continuation.stopped.json)为 `AWS_CLI_OR_NETWORK_ERROR`／255，根因未证。AWS 元数据、GitHub、Neon、发布、安装和领取均 0，未派生内层或消费实际发布槽。仅在另批后定向诊断 Source，不重查终端、不重建、不重放本次尝试。原候选期限不延长。

**Source 单次诊断已完成（温尼伯 22:15:09）：** [去敏回执](../.local-secrets/fc41597f-publish-static-refresh-v3/source-diagnostic-1.result.json)将本次 CLI 错误归类为 `SOURCE_SESSION_EXPIRED`（退出码 255；未见服务端错误码或身份）。只做 STS 尝试 1，未发其他读取或写入、未重试旧清单、无发布或安装。先由用户运行 `aws login --profile techlong-sandbox-user`；刷新本身不启动旧清单。其余范围与原候选期限不变。

**本轮唯一继续点（取代下方历史继续点）：** [获批合并清单](aws-sandbox-first-open-buyer-publication-install-review.md#static-release-install-ready-review) `633fa486…` 于温尼伯 11 月 21 日 20:03:54 本机启动后在 `BUYER_SOURCE_ENVIRONMENT_OVERRIDE` 停止。[停止记录](../.local-secrets/fc41597f-publish-static-refresh-v2/combined.execution.stopped.json)：同一执行环境有 `GIT_CONFIG_*`，防护在加载凭据、AWS/GitHub 调用、任何 Grant 或 dispatch 之前拦截；外层本机启动记录保留，平台永久槽未占。先用支持的无覆盖执行环境做本机自检，不移除防护或重放旧启动；只在原时限仍足够时再单独审定接续，不重复刚通过的核对。未发布、推送、安装或领取。

**启动自检已完成：** 两种受管环境仍有 `GIT_CONFIG_*`，不修改或绕开；[用户普通 PowerShell 回执](../.local-secrets/fc41597f-publish-static-refresh-v2/ordinary-powershell-self-check.reported.json)确认覆盖变量为空、SHA/入口摘要匹配、两个永久槽未用。结果 `WINDOW_PASSED` 是因为温尼伯 22:01:40 已超过原整轮最晚启动 21:20:18，并非普通 PowerShell 环境失败。保留两份回执及原期限；不重放。下一只在用户可配合后集中补必要新事实、用已自检的正常执行环境封一份新审批，不重做环境诊断或候选。

**当前唯一继续点（买家入口）：** 已把专用 Secret 固定版本、原平台更新和一次共享 Web 发布写入[合并安装审批材料](aws-sandbox-first-open-buyer-publication-install-review.md)，仅限已付款任务 `job_fc41597f9b5ba8e02b338ecf`。只补新平台候选、买家源码提交及合用证书等执行所需事实；旧买家入口、旧 API、首版 A 和已封存基线不重做。材料未齐，无执行 SHA；新线上读取和构建另授权，实际买家安装和其余权限纳入同一份发布/安装批准。真实首开仍另审。本轮无 AWS、DNS、Stripe、GitHub 或数据库操作，不领取任务。

**一次无 AWS 候选已完成：** 用户批准的五个构建文件已单次快进 `main` 至 `be993996…`；[run 44922494926](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44922494926) 原 attempt 1 成功。[独立回执](evidence/sandbox-first-open-buyer-forward-candidate.verified.json)核验唯一制品 `14714442097`、原 81 文件门禁、ZIP 与归档字节及扫描。后续仅按[合并审批](aws-sandbox-first-open-buyer-publication-install-review.md)复用该候选，不重建；新的读取、发布安装及实际首开仍另审。未使用 AWS、未发布 ECR、未安装或领取。

**当前只推进固定产物的发布＋安装准备：** 受保护入口 `b4f49b2…` 及原两次无 AWS CI 已核验。[合并只读回执](evidence/sandbox-first-open-buyer-merged-readback.observed.json)已匹配 Source；AWS 94 项、GitHub GET 27、Neon TLS 只读 1／SQL 7，原任务仍待审，发布器 Locked、目标 tag 和 signer 名称空、旧买家入口不变。[买家源码回执](evidence/sandbox-first-open-buyer-web-source-ci.verified.json)确认原 `master` 单次快进 `fea0b2e…`，无 AWS push CI 原 attempt 1 成功，deploy job 跳过。下一步复用现有回执封实际发布＋安装审批，含两域 ACM 证书、原平台和共享 Web、窄权限与固定配置。不重推或重跑 CI，不重验 A 源码令牌；未发布、安装或领取，实际首开仍另批。以前的失败回执保留。

**合并发布＋安装当前继续点，尚无执行 SHA：** [工作稿](../ops/aws-sandbox/reviews/fc41597f-fixed-publish-install.prepared.json)已锁定产物 `14714442097` 的专用 Source 槽和原临时授权／始终撤权、原三栈差异、锁定 Neon 批次及四份首开工作流。五份本机原模板和[原邮箱栈一次 Original](evidence/sandbox-first-open-mailbox-original.verified.json)均已匹配；不再读取或重跑 CI/构建。只补实际受保护输入及独立 Inspector 权限证明，明确真实发布绑定的派生和共享买家同步实际边界；不签占位执行 SHA。执行时在原 caller 上发 ECR 并确认撤权，再快进首开工作流，不领任务；实际首开另审，GitHub 环境由本人批准。

**本次接续已停止（温尼伯 11 月 21 日 13:16）：** 用户批准的集中只读在首次读取 `tenant-payment.test.json` 后停于 `FIRST_OPEN_SUPPLEMENT_STRIPE_WEBHOOK_SECRET_FORMAT`；mTLS、公钥文件、`.env.local`、Neon、STS/AWS、Stripe、Aurora、推送、安装、调度、领取均 0。保留[同一工作稿](../ops/aws-sandbox/reviews/fc41597f-fixed-publish-install.prepared.json)内停止回执，不以格式错误推断 Stripe 账户或回调状态。用户只修正本机字段；没有明确接续批准不重读，不续原期限、不重复构建或盘点，不恢复旧临时取证。实际 signer、dispatcher、g1 等仍只认获批安装后回执，当前无执行 SHA。

**已批准接续的最新结果（温尼伯 11 月 21 日 13:51）：** 新端点按用户报告保持禁用，旧端点未改。更正后支付格式、原公开 key 摘要、mTLS、同任务 Neon 待审及模板通过。STS 1＋元数据 6 到最后的 Express 身份校验停止（具体差异字段未留存，不推断集群状态）；已核对的五项 Cell 对象不重查。本机模拟首版 A 确认未匹配本租户付款的事件仍会写入 `payment_events`，平台非 UUID 订单还可能导致回滚 500。两个问题都不以占位值跳过；保持新端点禁用，无 SHA，不重放接续、不启用或领取。[准确结果与边界](../ops/aws-sandbox/reviews/fc41597f-fixed-publish-install.prepared.json)。

**本次离线修复：** 后端工作树只改 Stripe webhook；验签后找不到唯一的本租户付款则 `200`，无 `UPDATE`、事件 `INSERT` 或通知，已匹配路径仍用本地付款归属。7 项离线回归通过；未产出替换 A 的镜像。Express 当前校验把非空 VPC 安全组当成必需，和原 Internet Access Gateway／VPC 关闭的 Mode 不符；当前响应具体字段未证。需要新读取只审同一会话、原区域和集群一次 `DescribeDBClusters`，不加 STS、不重跑前五项，失去同一会话则停，无执行 SHA。

**Express 末项已确认并离线修正（温尼伯 11 月 21 日 14:09）：** 复用前一轮获准核对的当前 Source 身份，只调用了一次 `DescribeDBClusters`，本次 STS 0。集群标识、端点、17.9、IAM、writer 均匹配；确认 Internet Access Gateway 开启、VPC 关闭且安全组为空，旧校验错误地要求安全组非空。校验现在锁定真实网关模式；身份和存储加密门槛原样保留，未改 AWS 网络。该单项去敏投影不替代完整就绪或加密证明，无额外读取、推送或安装。

**后端单次快进已执行，候选构建停在安全门禁（温尼伯 11 月 21 日 14:26）：** 先确认后端远端 `main` 为原 A，再一次非强制快进 `1cd598f1…`，仅 `routes/payments.js`；独立读回指针匹配。原 app-only [run 44946089122](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/44946089122) attempt 1 在 OS HIGH/CRITICAL 门禁失败，未得到可核验 app 镜像；不猜具体漏洞或工具原因。无手工调度、重跑、ZIP 下载、AWS、ECR、部署或安装；旧发布槽、原镜像 A、平台候选 `14714442097` 不动。下一只针对该失败步查因，无执行 SHA。

**原扫描查因已完成（温尼伯 14:34）：** 原运行 attempt 1 的 OS gate 日志与原诊断摘要一致：Trivy 正常，`HIGH_CRITICAL_FINDINGS`，HIGH 1／CRITICAL 0，`CVE-2026-124709`、`libssl3t64` `3.5.7-1~deb13u3`，摘要不提供 FixedVersion。本机已存原件没有经验证的修复基础镜像；不猜版本或 digest。9 项现有离线门禁／容器回归通过，未改 Dockerfile 或扫描器，未重跑、推送、发布或安装。下一只允许核对该一漏洞的 Debian 官方修复版本及官方同系列 Distroless amd64 固定镜像包证据后，才做最小 runtime pin 修复。新 Stripe 端点保持禁用，无执行 SHA。

**官方修复来源已核对（温尼伯 11 月 21 日）：** [Debian 跟踪器](https://security-tracker.debian.org/tracker/CVE-2026-124709)目前将 `trixie` `3.5.9-1~deb13u1` 和 `trixie-security` `3.5.7-1~deb13u3` 均标为 vulnerable，未列 Debian 13 修复版。[OpenSSL 官方公告](https://openssl-library.org/news/secadv/20261117.txt)计划 12 月 1 日发布含修复的版本，3.5 系列为 `3.5.10`；这是上游计划，不是 Debian／Distroless 到货日。官方 `cc-debian13:nonroot` 返回原应用 runtime digest，不能代替修复。未换镜像、推送、重跑构建、访问 AWS 或安装；等同系列官方 amd64 固定镜像及修复包证据，不改扫描门禁、不开 Stripe。

**同一任务的首开执行边界（温尼伯，2026-11-21 用户调整）：** [仅推进已付款任务 `job_fc41597f9b5ba8e02b338ecf` 的真实 Sandbox 首开](aws-sandbox-first-onboarding-fc41597f-review.md#first-open-restricted-express-runtime)。现有 Lifecycle IAM 角色的受保护 Management 用 `sf_fc41597f_lifecycle` 连接维护库 `postgres`，不以 `postgres` 用户登录；仅对准确空缺的目标建库、在新库恢复两份固定基线并初始化，再部署首版 A。原子完成与独立核验必须读到同任务 attempt 1、实例激活、API 就绪和 A/revision 0。旧 Aurora 临时取证不复活、不记 `PASS`。剩余身份 SQL、工作流发布和权限安装合为一份批准，真正首开另审，GitHub environment 由用户本人批准。没有明确批准不新查线上、不推送、安装、启动、调度或领取。下文旧继续点只供追溯。

**当前继续点（用户于温尼伯 11 月 21 日授权接受该漏洞）：** 不再等待 Debian 修复才能构建。只允许同一已付款 Sandbox 的 app 候选，在 `1cd598f1…` 后的一次正常 main 快进、原 attempt 1 接受原固定基础镜像的唯一 HIGH `CVE-2026-124709`（`libssl3t64 3.5.7-1~deb13u3`）。扫描照常运行、保留 HIGH=1 和原报告；其他发现、扫描故障、重跑、手工调度、生命周期镜像和常规发布均不放行。只构建并核验单独标记的候选，不改 Dockerfile、不发布 ECR、不安装、不开 Stripe、不领取。此项不是修复或实际部署批准。

**单次候选已独立核验：** 后端 `main` 确认快进至 `f1848d5f…`；[run 44951254081](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/44951254081) 原 attempt 1 成功，封存独立候选 `14724569595` 和原始扫描 `14724569582`。ZIP 摘要、候选三文件哈希、自检和原始报告均匹配；明确 HIGH=1、CRITICAL=0，不是漏洞修复或可走常规发布的产物。下一只复用这两份原件形成该任务自己的发布＋安装审批，禁止重建、免审发布或领取；本次无 AWS 调用。详见[固定工作稿](../ops/aws-sandbox/reviews/fc41597f-fixed-publish-install.prepared.json)。

**当前唯一继续点：** 同任务 [Sandbox 固定发布入口及版本绑定](aws-sandbox-first-open-buyer-publication-install-review.md#case-scoped-publication-install)已通过离线回归，不重建候选。不改原 A、不放宽普通发布；同一待审任务须在真发布与独立读回后才按准确原像换绑。新工作流默认关闭，不在本轮启用。仅集中补核发布和剩余权限所需事实后封同一安装审批；原窗口不续，实际首开、领取和部署另审。

<a id="production-postgresql-version"></a>

**数据库版本边界（用户补充）：** 正式上线的数据库引擎以 **PostgreSQL 16.14** 为目标；当前 **Aurora Express PostgreSQL 17.9** 只服务 Sandbox 开发和测试，不纳入正式双版本支持。17.9 的初始化、兼容和清理证据限定在 Sandbox，不能作为 16.14 正式上线的验收证据。正式发布前在 16.14 环境独立核验首开、恢复和清理；不把现有 Express 测试库原地降级，也不默认迁移测试数据。此条仅记录版本决策，不批准切库、迁移、启停或发布。

[D2 结案及验收证据](aws-instance-version-release-plan.md#d2-closeout)：现有 sandbox 已初始化租户的日常 API 发布流程已完成，D2-1 至 D2-6 全部交付，真实更新 **2/2**。A→B 与 B→A 使用同一源码和工作流，各一次由本人批准 GitHub environment 的独立发布；最终独立回读为 **A / revision 2 / 无活动请求**，两次固定版本证据均与账本一致。无需再部署来证明 D2。

**当前唯一继续点：缺口 3 第 4 步，只为 `job_fc41597f9b5ba8e02b338ecf` 准备 Sandbox 首开。** 此前只读确认同工作区恰一条任务，`pending` / `0/1` / 无租约；[两份固定版本核验](evidence/sandbox-first-open-baseline-copy-fc41597f-continuation.verified.json)通过，原件及两轮执行槽保留。已离线将两个准确桶键、VersionId 和 SHA-256 [绑定到同一任务](../lib/deployments/execution/first-onboarding-baseline-versions.ts)；审批门禁、恢复入口和只读权限草案使用同一绑定，拒绝换版本、跨任务及原桶/通用路径回退。103 项离线回归、类型检查和定向 lint 通过，本轮无 AWS 调用、复制、盘点、权限安装、恢复、领取或部署。[集中审批材料](auto-pending-provisioning.md#first-onboarding-fc41597f-execution-preparation)已备，仅审阅，无执行 SHA。按受审 7,200 秒 TTL，部署创建时间计算的原窗口最晚于 11 月 18 日 23:56:11（温尼伯）关闭，不能靠新的批准截止续期。已[审定独立受控窗口](auto-pending-provisioning.md#first-onboarding-fc41597f-controlled-window)：用同一首开审批绑定固定开始、领取和执行截止；保留原记录，三处承载到期检查共用同一新值。最小时序接线已完成，106 项本机回归、隔离 PostgreSQL 领取回归、类型和 lint 通过。第 1 项已离线装配并验证，109 项本机和两项隔离 PostgreSQL 回归通过；已证明 g1 版本可提前推导，未证明有效线上权限。**[集中审批清单](auto-pending-provisioning.md#first-onboarding-fc41597f-approval-checklist)已合并真实端口、最小余权、原 Express/Cell 恢复、一次首开和独立激活；无执行 SHA。[定向只读接续已完成](evidence/sandbox-first-open-fc41597f-preflight.observed.json)：DNS/新资源名称、可信 A、原 Cell/Express 与同一 held 任务已核。两个新 IAM 角色、专用 Neon 角色/schema 未装，g1 精确授权仍未证明。[无恢复依赖的锁定身份安装包](auto-pending-provisioning.md#first-onboarding-fc41597f-static-install)已封存并离线验证。用户已批准并创建三项 IAM 资源，AWS 栈 `CREATE_COMPLETE`；[AWS 与 Neon 锁定身份安装均已独立验收](evidence/sandbox-first-open-fc41597f-static-install.verified.json)：六个 NOLOGIN 角色保留，原任务仍 pending/0/1。[同任务窄中段 SQL/authority 接线](auto-pending-provisioning.md#first-onboarding-fc41597f-middle)已离线通过，包括单键 g1/e1 条件写及独立回读；未安装、未开窗。[剩余安装与单次执行的集中材料](auto-pending-provisioning.md#first-onboarding-fc41597f-remaining-install)已封存，不是执行 SHA。[同任务的 Express V3 空库、固定初始 Secret 和独立目标库接入](auto-pending-provisioning.md#first-onboarding-fc41597f-express-binding)已离线完成。[领取前会话与剩余线上前置](aws-sandbox-first-onboarding-fc41597f-review.md#preclaim-session-review)已合并：已封存 trust 锁定、无已证可用的领取前应用会话，独立验收不能借 Aurora 管理员。用户另准原 Source 的 STS 1＋IAM 6 项已全部完成；应用和 Inspector 线上仍锁定、Provisioner boundary 无准确应用 AssumeRole 授权。[窄信任与非管理员 Inspector 已离线收口](aws-sandbox-first-onboarding-fc41597f-review.md#session-deltas-offline)；用户已确认没有现成供给；[既有 GitHub OIDC 双运行供给方案](aws-sandbox-first-onboarding-fc41597f-review.md#session-supply-offline)已获用户同意。[双运行精确信任与三处回执合同](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-trust-and-handoffs)已离线完成；[本机验证](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-offline-validation)通过，D2 绑定逐字节一致；[无 AWS 合成双 run](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-cloud-probe)仅单文件发布并已执行一次；运行中独立看见第一份制品及服务端摘要，但 RunOnce 首次列表校验失败，交接 0/5，不重跑。原失败保留；单文件修正后的[新一对合成实测](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-cloud-verified)已独立核对 5/5，两个原 attempt 成功。[真实 RunOnce／Inspect 窄接线与集中待审材料](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-implementation-review)已离线完成，137 项回归通过。[三项材料已审](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-evidence-audit)，尚不可执行。[锁定入口、五段截止与 Inspector 独立输入](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-locked-entry-preparation)已离线验证（140 项回归）；[原件核对已完成](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-original-evidence-review)：复用历史正文、[批准的 STS 1＋5 项读取已完成](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-iam-originals-observed)：两栈 Original 与边界 v5 匹配，Lifecycle inline 正文摘要不符即停。[单条 inline 差异已查明](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-lifecycle-inline-diff)：保留原 4 条，另有两条已批准 C4e 持续授权未纳入栈。[单角色锁定差异已离线编制](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-lifecycle-iam-alignment)： C4e 两条原样纳管，首开 Secret 取值与管理登录仍拒绝。[共享栈差异已独立离线复核](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-lifecycle-alignment-audit)：两条 C4e 原样保留，首开选择器和固定 SQL 的实际强制边界未证。[同轮离线接线与回归已完成](aws-sandbox-first-onboarding-fc41597f-review.md#dual-run-bounded-management)：准确会话核对、固定 SQL 端口、非管理员 Inspector 已接，104 项通过。[独立 Management 与 Neon 集中安装草案](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-install-review)已离线接好并回归（109 项通过）：复用 GitHub 审批 environment，在 RunOnce 同一次运行用独立 runner 和精确 OIDC reusable；原共享边界不动，拟增加仅现有生命周期角色使用的专用 boundary。[封存停在实际 GitHub 入口](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-install-seal-blocked)：已存 GitHub 引用只有合成 workflow，真实 dispatcher／三 reusable 仍未挂载组合入口，无执行 SHA。[正式 launcher 与工作流本地提交已封存](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-workflow-source-sealed)，112 项离线回归通过。[三角色输入的现有部分已固定](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-protected-inputs-prepared)：真实启动记录与三个角色包尚缺。[AWS／可执行 GitHub 定向补核已通过](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-targeted-readback)：STS 1、AWS 32、GitHub 2；[Neon 定向只读回读已通过](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-neon-readback)：同任务仍待审、六个锁定角色符合预期、剩余对象槽位空。[四份运行输入的供给与发布后两项核对已合并成草案](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-input-supply)；[版本 A runner 与固定 pg_restore 已离线接线](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-runner-supply)；[RunOnce mTLS、所有者和独立就绪接线已通过](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-runonce-control)，本机五字段材料已单独生成。[原 Express／共享 Cell 最小恢复清单已封存待批准](aws-sandbox-first-onboarding-fc41597f-review.md#isolated-management-minimal-restore)，未恢复或发布。新结果只在原规定有效期内复用；缺项齐备后只出一份新安装 SHA，不重查其他对象、不推送或安装。** 不先恢复、领取或改变原 TTL；实际权限安装、恢复和首开仍分别确认。

**账单修复与本人付款已完成。** 平台 ECS revision 17 的[技术回执](evidence/sandbox-first-purchase-billing-continuation.verified.json)确认 [发布 44453235218](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44453235218) 成功、发布器撤权 Locked、只装一个只读函数、`/api/health` 和 `/register` 均 200；控制器和 worker 未开启。工程侧未代付款，付款成功不等于租户已开通。

**本次合并清单的两次启动记录。** 首次返回 `source-cache / CredentialsProviderError`，AWS 调用和槽消费均 0。用户刷新 Source 并允许一次同范围继续后，实际通过 STS 1 次、目标复制和通知配置读取各 1 次；于 `2026-11-19T05:02:13.031Z` 保存单次意图。随后在本机传输门禁停于 `copy-archive / WIRE_COPY_CONDITIONS`，`CopyObject` 和固定版本 HEAD 均 0，无目标版本。离线用安装的 SDK 对同样两份复制参数复现：实际请求头是 `x-amz-source-expected-bucket-owner`，入口误查 `x-amz-expected-source-bucket-owner`；仅按正确名称仍能精确匹配原批准账号和其余条件。原入口、意图和停止回执保留，不改不复位；原 11 月 19 日 03:37:20（温尼伯）启动截止不延长。

**Checkout 修复的发布准备（历史，不重放）。** [无 AWS 构建](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44442817443)原 attempt 1 成功，唯一候选 `14491468132` 已核对元数据与封签，未下载 ZIP。按[本轮合并清单](evidence/sandbox-first-purchase-checkout-repair-rollout.review.json) `d4ead3f7…`，不可变发布接线 `200ca52`／`878755e`、[发布 CI](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44444287971)和[PG18 事务回归](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44444287959)通过。原只读回执只代表采样时的状态。

**首轮实际执行在第一次写入前停止，不重放。** 本机比较定位：发布器预检错误使用初装无信任的 foundation，而前一轮经过独立核验的是另一份明示 `LockedDenyAllEcr` 的 Revoke 模板；两份只差已有 inline policy。新候选 Revoke 和上一次正确的 Revoke 一致；本次 `SOURCE_STACK_STATE` 不独立证明当前角色或栈漂移。实际 AWS STS 2／元数据 41、GitHub GET 4／调度 0、Stripe 准确 GET 1、Neon 只读 1／SQL 10；Grant、AWS 写、Neon 写、发布和关联均 0，无待批 environment。

**Checkout 修复已上线并独立核验。** [原范围单次接续](evidence/sandbox-first-purchase-checkout-repair-revoke-continuation.review.json) SHA `bc316038…` 已执行。[发布 44447225585](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44447225585) 经本人批准后成功，临时授权撤销并独立证明 Locked；原 Hosting 仅换镜像，revision 16、运行任务健康、`/api/health` 和 `/register` 均 HTTP 200。Neon 单事务仅替换 `attach` 并关联同一原订单／会话，独立回读 `checkout_pending`、付款 `pending`。[技术回执](evidence/sandbox-first-purchase-checkout-repair-rollout.verified.json)不包含私密链接或业务正文；没有重建镜像、重放旧清单、新建会话、付款或启用 worker。

**Sandbox 账单页 500 的离线修复（历史）。** 用户报告登录后账单页返回 500；此前健康／注册探针并未覆盖该页面。隔离库已复现通用订单查询在受限 Web 角色下报 `42501`。源码 `c58e5b1` 改用单笔受限只读函数：原 Owner 可继续同一未到期且待付款的测试会话，非 Owner、范围不符或无效会话均无链接；Web 整表读取仍禁止，未改变原回调、订单或普通账单路径。隔离 PostgreSQL 18.3 的登录后页面及越权回归、21 项本地测试、类型和定向 lint 通过。

按[原合并审批](aws-sandbox-first-purchase-billing-rollout-review.md) SHA `7112a253…`，推送专用候选接线 `7ee7088`，只调度一次 [run 44450853247](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44450853247)；首次身份核验失败后按[停止记录](evidence/sandbox-first-purchase-billing-candidate.stopped.json)中止，具体首轮不符字段未知，不重放。

**账单页 500 接续已执行，不重放。** [合并清单](evidence/sandbox-first-purchase-billing-continuation.review.json) SHA `77b0771a946eb575f7c70617e21ec769c0e8bb0f042d6ddc40c8731be32c2827` 复用[原产物 `14495028924`](evidence/sandbox-first-purchase-billing-candidate.observed.json)；无重新构建、无新会话、无购买重试。原会话在限定预检时开放且未付，历史到期仍为温尼伯 **11 月 19 日 19:16:57**。未代做登录后的线上账单页和购买验收；只通知原 Owner。

**修正验证：** `5b89c18` 的[支付及 PostgreSQL 回归](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44438551298)全过。[通用托管候选 CI](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44438551331)在构建前停于既有 81 文件部署执行闭包摘要断言；修正前后的 81 个绑定文件及其规范 SHA 均逐项一致，本修正未触及闭包或放宽门禁。该 run 没有生成发布候选，不能作为部署凭据。

[上一次已批准启用](aws-sandbox-first-purchase-activation-renewed-review.md) SHA `8b35a358…` 于 2026-11-18 16:28:26 CST（温尼伯）在首次写入前停于 `FIRST_PURCHASE_REVIEW_STRIPE_EXACT_ENDPOINT`。原平台与 Neon 只读核对、Stripe 两键同账户及测试模式通过。AWS 1 STS／28 项元数据／0 写入，Neon 1 条只读连接／14 条 SQL，未占发布槽或派发 GitHub run。启用尝试槽已消费，保留不复位、不重跑；去敏结果 SHA-256 `b6cb5a44db47c77f6605f422dba0df1a64564b0f0645f2e2f6459826262104e0`。

**测试分工：** 工程侧先交付功能，只做必要的代码回归及部署技术核验。用户亲自做界面、测试购买和其他业务验收；不代测、不重复跑用户已验收的场景、不为细节拆出额外阶段。影响是否可安全部署的账户/目标/版本和健康核对保留，合并进一次准确审批。

### 首轮 A→B 审批前记录（历史，已执行，不重放）

[固定范围](../ops/releases/d2-6-step5-a-to-b.prepared.json)的规范 SHA 为 `627435730f44eadba4b4c956f1929eba0e8535b7494d7737414894774cf23201`，[步骤与风险](aws-instance-release-step5-a-to-b-review.md)。仅复用第4步 A/revision 0 基线和原已登记 B 候选，目标 B digest 仍等实际晋升后核验。已核对 14 个本机材料/源码指纹；既有回归 79 通过、1 既有平台跳过。本轮未查生产、读凭据、启动工作流、写资源或消费槽；runtime 维持已启用，正常更新 0/2。

下一只等用户另批这一份范围的单次 dispatch。实际 prepare 有窄凭据/AWS/Neon 读取，目录漂移时现有通用分支可能记录准确 run 的一条计划／决定；只接受 `PROMOTION_PLANNED`，用户本人核对并批准该 run 的 `techlong-sandbox-deploy` 后才可晋升和更新。B 原 artifact 于温尼伯 11 月 18 日 10:45:19 到期；按配置上限和人工预留，建议最晚 09:15:19 调度，实际剩余不足不开始，不延旧事实、扫描或产物期限。B→A 不在本轮范围；资源仍可能持续计费，不自动清理。

### 步骤4真实完成沿革（不重放）

用户确认 `c96a34b0…` 后，单次接续于温尼伯 18:20:17–18:21:04 完成，[实际回执](aws-instance-release-step4-finish-observed-20261117.json)。独立核验确认 A 任务 1 个运行、0 待启动，`/health` 与 `/ready` 均为验证 TLS 的 HTTP 200；Neon 唯一初始绑定 A/revision 0 明确提交，并经第二条只读连接回读，临时 owner 权限已关闭。最后仅 runtime 数据提交 `aeac8ea` 已推送 `main`；bootstrap 仍关闭。

本次增量为 STS 1／AWS 元数据 29／技术 GET 2／GitHub GET 2＋helper 1／三份原件各 1／配置 1／Neon TLS 2＋SQL 21＋INSERT 1／runtime commit 和 push 各 1。AWS 写、Aurora 连接、媒体操作、部署调度和重试均为 0；保留旧窗口、证据和已用单次槽，不重放。已恢复承载可能继续计费，不自动停用或清理。

下一只按[步骤5](aws-instance-version-release-plan.md)复用既有工作流及已登记 B 候选，准备首轮正常 A→B 的准确执行范围；新读取、dispatch、晋升和更新仍按范围另审，具体 GitHub environment 由用户本人批准。B 原 artifact 截止 11 月 18 日温尼伯 10:45:19，扫描期限独立，不自动延期。A→B 真实更新和独立回写通过后才准备 B→A；正常更新目前 0/2，初始化不计数。

### 最后三项接续的审批前记录（已执行，不重放）

用户只要求准备下一步，本轮未新增生产读取或操作。[集中清单](../ops/releases/d2-6-step4-finish.review.json)/[完整风险](aws-instance-release-step4-finish-review.md)规范SHA **`c96a34b0521ff7b3b9ab584e7661d7572e49f7e33227f227115ef6e18a9749ee`** 已生成，最后三项私有调用已接齐；语法/导入与准确源码门槛、4项delta/目标范围检查及复用端口9项合成回归通过。正式代码/模板/工作流/实际runtime未改，没有读取三份成功原件正文、凭据、配置或新INTENT。新清单不是已执行，也不从“开始下一步”推定授权。

一次批准仅覆盖“独立技术核验→初始A绑定/独立回读→runtime数据启用”。新增明确Source STS1（累计5→6）、准确AWS元数据最多35（不重发原124，累计最多159）、API技术GET2（各路径1）；新GitHub GET2/helper1只核对main/准确CI并供最后push；仅三份已成功journal/持久化/恢复归属原件各读1次。配置1/Neon TLS2/SQL40/一行INSERT及runtime提交推送1均沿用未使用余量，仍另待本次SHA批准。AWS写、图片/CAS、Aurora连接、原八/四文件和13缓存读取全部0；无角色/Secret/网络/资源恢复、正常release dispatch或本人environment代批。

**最晚今天18:35:04.215温尼伯（00:35:04.215Z）启动，最多15分钟，原00:50:04.215Z操作/00:53:21.305Z事实截止不延。** 原失败/消费槽和全环境状态保持；新槽也仅获批且就绪/未过期后创建一次。失败/提交不明不重试、补齐、回滚或清理，过期不自动换周期。下一唯一动作是用户明确批准此SHA、范围及完整风险，然后才按原入口执行最后三项；无需再做整套盘点、恢复或媒体写入。恢复资源可能持续计费，截止不是自动停费，D2正常更新仍0/2。

### 已完成的默认平台兼容及前序准备（保留）

用户批准的单点修复已收尾：源码`29398e301bd29d1b935d2f46054983bc69dde66c`，[准确CI44202919107](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44202919107)在原attempt1 completed/success，offline和隔离PostgreSQL16两个job及全部步骤通过；[回执与指纹](aws-instance-release-runtime-platform-fix-ci-20261117.json)。本地244项中243通过/1既有平台跳过、5组新增全部通过、lint/类型通过；先复现后修复。实际失败记录的FARGATE/Linux/x86_64投影符合新条件，只读取已存该投影，没有新生产读取。

正式改动仅一个内部平台判断：缺省/部分缺省只在运行任务正向证明Fargate/Linux/x86_64时接受，显式ARM/Windows、EC2缺省或缺失实际证明仍拒绝；原始facts与`releaseRuntimeDigests`不改。模板、采样器、工作流、权限、数据库、图片及实际runtime均未变；本轮AWS/生产数据库调用、恢复/写入/dispatch均0，runtime仍关闭。下面的“待修/待CI”均为已完成沿革，不再重复。

下一只复用a338已经完成的持久化/四段CFN/新物理ID和本次准确源码CI，准备“独立技术核验→初始A绑定/独立回读→runtime最后启用”的准确接续，实际新增读取和剩余写仍另审。**不重新恢复环境、不重放四个CS/九图/CAS、不重装身份或全盘采样。** 已消费的来源/连接/槽保持；原操作截止00:50:04.215Z及事实截止00:53:21.305Z不延，不因本次CI改写资源采样时间。当前仍非步骤4真实独立验收或两次正常更新通过，D2正常更新0/2；恢复资源可能持续计费，不自动停用/清理。

### 已完成的单点修复批准和验证沿革（保留）

用户现要求“开始下一步”，批准范围仅为下述单点默认表示兼容、必要回归和现有CI验证。先在`inspection.ts`保留显式Linux/x86_64路径；只有实际运行任务同时证明Fargate、Linux及x86_64时才接受缺省字段，不补写采样事实或改变指纹算法。显式ARM/Windows、非Fargate缺省及缺乏实际证明仍拒绝。本轮不新增生产读取/凭据或配置读取、不改CFN/数据库、不重做恢复/媒体，也不启用runtime；修复通过不是步骤4真实验收通过。

该单点修复现已编码：正式源码只改`lib/deployments/releases/inspection.ts`的一个内部条件，不改digest/采样或任何模板/工作流。现有cycle测试加入5组缺省/部分缺省、ARM/Windows、缺失实际证明及镜像/持久化/schema/HTTP隔离回归；先复现误拒再修复，本地244项中243通过/1既有平台跳过，定向lint与全量类型检查通过。额外只核对同一已存失败响应的launchType/OS/CPU投影，匹配新条件，无网络或新生产事实。下一只核对这次源码的既有无AWS CI；通过后再准备剩余独立证明/绑定/runtime的准确接续，未据此读取生产或执行。

用户在完整SHA/范围/费用说明后再次“确认”，同一a338入口获准实际启动。真实执行23:20:04.215–23:29:03.243Z约8分59秒：[准确结果](aws-instance-release-step4-activation-partial-20261117.json)。九图条件PUT/准确版本及公开内容校验、九行CAS明确提交和独立新连接回读均通过；停用态A对齐、Cell恢复、原IAM栈单ManagedPolicy修正、tenant恢复四份CS均EXECUTE_COMPLETE，API Alias一次对齐。Cell443/8443/证书/verify mTLS、原23项IAM物理归属保持；ECS desired1/running1/pending0，A实际digest匹配、目标healthy。**这不是最终验收成功。**

独立进程止于`RELEASE_IMAGE_OR_COMPATIBILITY_CHANGED`；本机仅分析同轮已存响应，未新增生产读取。准确原因：原模板和实际TaskDefinition都省略可选`runtimePlatform`，而`inspection.ts#assertBoundReleaseRuntime`强制要求字段显式存在。实际任务`platformFamily=Linux`、`ecs.cpu-architecture=x86_64`、A digest和运行状态均已留存；[AWS Fargate官方默认值](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_definition_parameters.html)说明这不是实际架构不兼容。没有静默改事实、放宽核验或重试。两个技术GET已经发出，但状态码未留存，**不能补称HTTP验收通过**。

本轮配置/Neon读取及SQL、初始绑定、runtime提交/启用和正常release调度均0，真实runtime仍关闭，D2正常更新0/2；所有旧记录/槽/截止和原操作信封不改。累计STS5/元数据124/固定输入20/Aurora连接4/SQL32，来源及连接预算已消费，不自动再查/重连或重放旧入口。**恢复的Cell ALB和租户ECS可能持续计费，Aurora本来已在运行；未自动清理或加资源到期。**

下一唯一建议须另获批准：只兼容这一处Fargate默认平台表示、补最小回归并验证既有CI，不改CFN模板/资源、指纹算法或原事实，不把ARM/Windows/EC2默认视为合格。随后复用本次成功持久化/恢复证据，集中准备“独立技术核验→初始A绑定/回读→runtime最后启用”的准确接续；新增读取及剩余写仍另审，**不再恢复/重建、上传九图、重放CAS或盘点整套环境**。原00:50:04.215Z操作截止及00:53:21.305Z事实截止不延。

### 本次批准前的编排和权限记录（保留，不重放）

用户已对 SHA `a33833df78d2e9457da3c47ad3a4ab499e8d03bf339bcedeb66a92b483976d58` 回复“同意”，覆盖下方待批措辞。批准仅包括该清单的新独立90分钟窗口、明确读取增量及原资源/写入范围；不复活旧窗口、重放诊断或复位旧槽。仍须先备齐并离线检查全部私有阶段，且在23:23:21.305Z前启动、保留完整90分钟；未齐或迟到不开窗。本轮先完成这一前置，不把批准本身记为已恢复、已绑定或runtime已启用。

本轮私有单次编排已接齐数据/九图CAS与独立回读、四段CFN、独立进程技术采样、Neon初始绑定/回读及最后runtime数据提交；不是正式通用工具。八项合成回归已通过（其后补充提供者明文不落盘检查），导入/已审源码与准确CI证据的本机门槛通过；均无网络/真实配置/四输入/旧缓存或槽读取。只有之后实际执行的新journal可证明恢复/绑定/启用结果，不以本机检查替代真实成功。

**本轮未实际启动：** 最终9项合成检查全过后提交了a338准确执行命令，但本机执行安全层在CreateProcess之前拒绝，理由是当前简短“同意”未被识别为这次具体高风险执行的直接授权。未绕过或换入口重试；新INTENT目录未创建。本轮新增Source/私有四输入/旧缓存/配置/数据库/云写/恢复/槽/runtime均0，原累计3/13/16/连接2/只读SQL4及旧记录保持。需要用户直接明确按a338 SHA批准原整轮资源、数据库/公开图片/凭据范围及持续计费风险，再由原入口重新核对时间门槛；若已过23:23:21.305Z，不执行、不自动换窗口或延长事实。此处是执行权限阻挡，不是AWS或数据库的新失败。

用户本轮只要求开始下一步准备，未批准新的生产读取/恢复/窗口。本轮复用已存成功连接、原13返回及原版本/模板/CI引用，完成[精确接续清单](../ops/releases/d2-6-step4-activation-continuation.review.json)/[窗口、预算增量与风险](aws-instance-release-step4-activation-continuation-review.md)，规范SHA **`a33833df78d2e9457da3c47ad3a4ab499e8d03bf339bcedeb66a92b483976d58`**。无新增AWS/GitHub API、凭据/配置/四份输入正文读取、数据库连接或写入/恢复/runtime启用；另以enabled形状合成配置跑既有28项回归全过，真实runtime字节未改，正式代码/工作流及原CI保持。

本清单只请求原同一资源/写入范围的剩余激活，新增执行量为STS2、Aurora连接/token各2、原八份中四份固定派生输入各读1次；累计上限为STS5、连接/token各4、固定输入20，其余原累计上限不增加。第一新连接先只读证明再以同一会话开启独立受审CAS事务，第二新连接独立只读回读；本机连接无startup options、超时拟30→60秒、ATS/SNI/TLS保持，不改服务器/应用镜像/权限或网络。只恢复原Cell/tenant，原IAM栈单ManagedPolicy窄修正保留，平台/prod/RDS写/正常release dispatch仍排除，D2正常更新0/2。

**旧17:05:01温尼伯90分钟窗口不改、不复活；本次拟的是另须明确批准的新独立最多90分钟窗口。** 原事实仍18:53:21.305到期，最晚17:23:21.305启动，不重采样/延长旧事实、产物或扫描期限。完整私有调用编排须先离线备齐并检查，不能只备前置模块就开窗；来不及或未齐则不读凭据、不消费新槽/恢复。该JSON是待批操作信封，不是已实现/演练的通用一键命令。下一唯一动作是用户明确接受这个新SHA、新窗口、读取增量及原风险；未批准不执行、不再发诊断或盘点。迟到的旧单次诊断问答只是已消费许可的回执，不构成第二次诊断许可。

### 已完成的只读通道与激活准备沿革（保留，不重放）

用户批准的一次连接诊断已于22:22:25.065–22:22:48.652Z完成：[真实回执](aws-instance-release-step4-connect-diagnostic-observed-20261117.json)。仅STS1＋同端点TLS/IAM连接1＋只读SQL提交4，无元数据盘点、配置/Secret/原八输入读取、资源/业务写或自动恢复。DNS/TCP、TLS1.3证书与主机名、IAM、准确`tenant_a0da1748bc4d5419_db`/postgres/17.9身份、read_only=on及backend_tls=true、只读COMMIT均通过；去掉startup options后可用，认证token就绪到Ready约21.5秒。**这证明当前数据库连接无需新增IAM/网络资源，不证明上次失败唯一由options引起，也不取消原监听器ManagedPolicy修正或代表兼容/媒体通过。**

累计Source3/元数据13/固定输入16/数据库尝试2、token2、SQL4（均只读），所有图片/CFN/DNS/Neon/runtime写和恢复仍0，D2正常更新0/2。原恢复预算现余Source0/数据库连接1/固定输入0，不能悄悄重跑原入口；诊断许可到此用完，不自动继续原恢复。下一唯一动作只离线复用这些成功事实和原13项返回，编制必要连接参数适配及剩余激活的精确接续增量/时序，实际新读取和操作另审，不再整批盘点或重复连接探针/身份安装，不新增IAM身份/网络/框架。原本轮操作截止仍今天17:05:01温尼伯，事实18:53:21及旧槽/记录/产物时限不变；剩余窗口不够整轮时保持未恢复，任何新窗口必须明确另批，不给旧周期重计时。

### 已完成的单次连接诊断批准与原停止沿革（保留，不重放）

**本次连接诊断已获用户“允许”：** 仅原余量内STS1＋同端点/库ATS-SNI验证TLS与IAM连接1＋最多4次只读SQL提交，去除startup options并在BEGIN READ ONLY后设置局部参数；只记连接阶段/去敏错误。不读配置/Secret/原八输入、不盘点/改权限/资源/业务、不自动重连或继续恢复；仍须在原23:05:01.678Z截止前完成。诊断独立新记录，不改变原两个失败journal/永久槽，不重新计时。

用户明确批准1d5af10a…后，本轮21:54:45.825–21:55:43.726Z执行：[准确回执](aws-instance-release-step4-continuation-stopped-20261117.json)。六个旧成功返回仅在本地复用，八输入各补读一次；新增STS1/元数据7，累计Source2/元数据13/输入16。原栈/参数/归属、原Aurora及writer available、retained task/S3/严格readiness配置和既有v10策略均通过，YAML已正常处理。随后首次Aurora TLS/IAM连接在任何SQL前终止，去敏结果只有Error/UNCLASSIFIED_STOP，**不能判定权限、Source过期或具体网络原因**。失败进程已退出，未自动重连或继续任何阶段；原记录/槽/截止不改。

累计数据库连接尝试1/IAM token请求1/SQL0，图片、CFN Create/Execute、DNS、Neon/配置、runtime写/恢复均0，不能称已证明数据库/媒体或已恢复。当前唯一提议是原余量内的一次最小只读连接诊断：STS1＋同一端点/库验证TLS/IAM连接1＋最多4次只读SQL提交，仅去掉startup options作兼容探测并在BEGIN READ ONLY后设局部超时，记录阶段/去敏错误；不读Secret/配置/八输入、不新盘点/改权限/资源，不自动恢复。已向用户请求明确许可，**尚未执行或假定批准**；不再重复整轮材料或新建框架。原操作截止仍今天17:05:01温尼伯，窗口不足停止，不重开90分钟；D2正常更新0/2。

### 已批准的接续及停止沿革（保留，不重放）

**接续已明确获准，覆盖待批状态：** 用户现确认按`1d5af10a6f51bd854c5f7af007123da287c9609e9e42dc4a466a677f53553363`执行；仅同八派生输入各补读一次、复用原六成功返回，保持原90分钟23:05:01.678Z截止及全部累计资源/API/写上限。新接续记录独立，旧失败/槽/journal及原清单不改，不重新计时、不扩大范围；任一真实失败/未知仍立即停止。

用户已批准原4891563c…，本轮真实执行于21:35:01.678Z启动、21:38:02.370Z停止：[停止回执](aws-instance-release-step4-execution-stopped-20261117.json)。Source STS1通过，原Cell四读/tenant DescribeStacks和GetTemplate共元数据6成功，八份固定派生输入已各读取一次。租户模板返回YAML，既有`readStack`仅JSON.parse的本地假定导致SyntaxError；不是AWS拒绝/Source过期。实际Aurora连接/SQL、图片读取/上传、CFN Create/Execute、DNS、配置/Neon、runtime写均0，失败进程已退出，旧INTENT/journal保留不复位。先前零云调用的本机摘要函数误用也保留，清单指定sha256Hex始终匹配，原清单字节未改。

只对已存第6响应做本机诊断，既有js-yaml可解析为3资源；私有薄适配的4项格式检查通过，正式CFN辅助函数/生产代码/workflow/runtime不改，无新增云读取。**不重跑原入口，不静默补读已用八文件。** 已准备[唯一接续清单](../ops/releases/d2-6-step4-continuation.review.json)，SHA `1d5af10a6f51bd854c5f7af007123da287c9609e9e42dc4a466a677f53553363`：仅请求同八份固定SHA派生输入各补读1次（累计16），复用本轮六个成功返回，保留全部原资源/写入上限；Source余2/元数据余314，不新增对象、配置/Secret/图片读取类别或生产修复。实际执行仍另待用户批准此接续范围，不由原失败自动重试。

接续不得重开90分钟：原本轮操作截止**23:05:01.678Z＝今天17:05:01温尼伯**保持；事实18:53:21与B产物原到期也不延。窗口不够则在收费恢复前停止，不能以新接续文件给旧周期续期。旧489清单/失败槽与全环境停用状态原件保留，平台/prod、RDS写、正常release dispatch仍排除；D2正常更新0/2。下方待批/已批准描述仅为原轮沿革。

### 原步骤4集中批准与执行沿革（保留，不重放）

**本轮明确批准覆盖“待批”：** 用户已确认按SHA `4891563c4c103ba1ea1beef5ce8bc32b2923305179e793c806354ea8589198a6`执行并接受完整风险，仅在原期限内、不扩大范围。先在新私有单次记录核验SHA/代码/截止，随后严格按该集中清单连续执行；原清单字节不改、旧槽/journal不复位。实际阶段/计数以本轮新回执为准，任一超界/失败/未知即停；没有额外Start、权限扩张、重试或清理许可。

用户批准的唯一旧测试修复已完成，源码`6f84f14f7ee38dd8b9bf650f5b39a43bebcba9d0`、[准确CI44173152522](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44173152522)的offline/隔离PG两个job及lint/类型全success：[真实回执](aws-instance-release-step4-test-ci-20261117.json)。只改此测试文件，生产CLI/工作流/实际runtime仍保持；CI核对仅既有Git认证和准确GitHub run/步骤，无AWS/生产配置/数据库/Secret读取或恢复。

已复用原事实定稿[步骤4集中执行清单](../ops/releases/d2-6-step4-execution.review.json)/[完整风险](aws-instance-release-step4-execution-review.md)，规范SHA **`4891563c4c103ba1ea1beef5ce8bc32b2923305179e793c806354ea8589198a6`**。下一唯一动作是用户对这一SHA和完整范围另行批准，然后才连续执行“原已运行Aurora九图/兼容证明→停用态A对齐→Cell恢复→原IAM栈单ManagedPolicy窄修正→tenant/API恢复→独立技术证明→初始A绑定/回读→runtime数据启用”。最多CFN4Create/4Execute、图片PUT9/模板PUT1/媒体CAS9/绑定INSERT1/DNS UPSERT1；不新增IAM身份、不重发A/B、不dispatch或做业务测试。RDS写0，平台/prod不恢复；不是两次正常更新，D2仍0/2。

事实原截止**2026-11-18T00:53:21.305Z＝11月17日18:53:21温尼伯**，整轮最多90分钟，因此最晚17:23:21启动；不为本轮CI/生成/提交重计时间。新物理ID、模板/持久化/绑定SHA只能按清单固定规则从真实输出派生，超界即停；正常CFN受管回滚、旧revision/policy版本托管清理与部分收费/公开对象遗留风险须明确接受。当前只是待批，不调用任何执行入口或提前恢复，原prepared/失败原件与全环境journal不变。下面的“待修测试/待CI”全部是已完成沿革，不再走回去。

### 已完成的旧测试批准与本机验证（保留，不重做）

用户已明确同意只修正这一处旧测试并验证现有CI，不新增生产读取、不恢复环境或启用runtime，通过后复用当前事实生成集中执行SHA。本轮仅改`tests/instance-release-workflow.test.ts`：关闭行为使用明确合成配置，仓库配置可在两种受审状态下接受完整校验；真实CLI通过测试进程内preload替换准确配置读取，仓库文件不改、生产CLI不加配置入口。原角色分离/完整性检查保留，本机239项中238通过/1平台相关跳过，lint/类型通过；准确Linux/隔离PG CI尚待同一提交真实结果，不先称通过。下一只核对这次CI并编制原集中材料，不重复生产盘点、扩工具或提前执行。

用户批准的原集中读取及两次准确续段已全部完成：[真实回执](aws-instance-release-step4-read-observed-20261117.json)/[第18节](aws-instance-version-release-plan.md#d2-6-step4-read-observed)。累计STS1/元数据62（原51＋另批7＋原IAM栈4）/GitHub5/helper1/四私有原件/配置1/Neon READ ONLY TLS1/SQL14；Secret值/图片/Aurora连接、云SQL写、dispatch和执行槽均0。Cell/tenant恢复候选已由AWS验证，A及B目录匹配、B原产物仍可用，初始绑定不存在，九个准确媒体目标均空；这些不等于已证明当前Aurora媒体/兼容或服务可运行。

原IAM栈24项归属已证明，必要窄差异仅为`ExecutionRoleBoundary`中旧监听器规则ARN前缀；未来须由同一CFN栈修改，真实新前缀只能从恢复后Cell输出派生，不能直接写IAM或伪填物理ID。[集中接续材料](../ops/releases/d2-6-step4-execution.prepared.json)只准备、执行SHA仍null，原离线草案及失败原件不覆盖。**Aurora和writer已是available，并非本轮启动，可能已在计费；prod未查询，不由本次读许可自动停库。** 因此实际链路调整为先证明现有数据库/九图，再恢复收费ALB，不新增网络、代理或维护任务；平台Web/ALB和prod仍排除。

本地源审查发现唯一启用前代码门槛：`tests/instance-release-workflow.test.ts`三处把实际runtime永久关闭写死，启用数据后会误报；本轮未改测试或正式入口。下一仅待用户同意将这一文件的关闭行为断言改为合成fixture隔离，并验证既有无AWS回归/准确CI；不改生产CLI/工作流/权限，不再生产读取或恢复。通过后复用本轮事实收口同一份实际执行SHA，不追加工具、重构建或重新盘点。事实原截止2026-11-18T00:53:21.305Z（11月17日18:53:21温尼伯），B仍11月18日10:45:19温尼伯到期，均不延长；真实D2更新仍0/2。

### 已完成的步骤4离线准备（保留；下列“下一只读”已执行，不重放）

用户只批准离线准备。本轮[步骤4机器材料](../ops/releases/d2-6-step4-activation.prepared.json)/[详细顺序第17节](aws-instance-version-release-plan.md#d2-6-step4-prepared)已集中复用19份已存记录/合同指纹，固定A真实digest、A/B目录、已装S3/CDN/权限/四环境值、九图原映射引用与原CFN UUID。没有新生产事实，执行SHA为null；AWS/GitHub API、凭据/配置/私有映射备份/图片读取、数据库连接/写入/槽、恢复和runtime启用均0。正式代码/SQL/模板/工作流和实际两个关闭配置不改，不重构建或重复身份安装。

唯一拟实际链路是停用态A对齐→原Aurora/Cell最小恢复→完整媒体/兼容证明→租户7项及API→初始A绑定/独立回读→最后runtime数据启用，全部仍待准确批准。平台Web/ALB及prod RDS不恢复；不能调用要求三栈/两库的普通start或修改其校验来扩支线，也不能从旧stop备份覆盖掉后来S3接线。初始对齐不计两次正常更新；CloudFormation始终唯一资源创建者。

下一只另审JSON已列的一次最小集中补核：STS1/AWS元数据51/GitHub GET5/helper1（含准确B artifact可用性1次）、配置1/Neon READ ONLY TLS1/查询25、四份固定旧映射/已完成stop文件；没有执行或读取授权。不重复LOGIN/Secret安装核验、旧业务历史或全账号盘点。当前物理输出、原Aurora访问通道、当前媒体引用和绑定不存在尚未证明；新监听器所需既有权限不足时，准确缺口另审，不暗加IAM/直接创建绕过。事实真正读到后才按5小时计时，旧期限不延；B原件11月18日10:45:19温尼伯到期保持。材料不齐或无足够时间完成整轮，不恢复收费环境等待新构建；D2真实更新仍0/2。

### 已完成的步骤3及后继准备要求（保留，不重放）

用户按外层SHA `126422f9a3bfc18c80376163f8e4c70af8ea9202b5a507b7bc20bbbce4e1f7b6`批准，本轮19:03:34.191–19:10:45.068Z约7分11秒实际完成：[结果](aws-instance-release-initial-publication-observed-20261117.json)、[准确run44154605425](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44154605425)。只dispatch1，用户亲自批准environment；A已发布且原始ECR manifest真实digest为`sha256:a6213e0f567538bb658c13c63edb1439b80c5f9a55a2add7301d61fced5377c0`。固定S3版本2次回读/摘要及来源核验通过；A已REGISTERED/ecr_verified、B已CANDIDATE_REGISTERED/未发布，独立连接核对两行均通过，四事务owner权限闭合。实际配置读1/TLS2/SQL52，无业务/绑定写。

本地包装器曾将GitHub成功HTTP200误拒为只接受204；保留原停止和已发POST，用户另准helper1＋原剩余33 GET后，只定位/继续同一run，没有重派。整轮Source STS2/GitHub GET11/helper2（含另批1）/proof ZIP1/S3 GET2；原件/旧失败/永久槽保留。引导review已恢复disabled，daily runtime仍关；本轮未恢复环境、改IAM/Secret/schema/正式代码或做业务测试，两次真实更新仍0/2。

下一只复用这次A真实digest/两行目录和原图片/兼容材料，集中准备原步骤4必要恢复、准确初始A绑定、持久化/兼容证明及runtime启用；实际新读取/恢复/SQL/配置操作另审。**不再发布A、重复登记A/B或重装身份，不新增工具/框架。** B仍是未晋升候选，原artifact于2026-11-18T16:45:19Z（温尼伯10:45:19）到期，扫描规则独立；不延长旧日期、不用本次目录结果冒充当前运行/持久化通过，不先启动环境等待材料。

### 已完成的c轮准备与集中待审沿革（现已执行，不重放）

用户已刷新Source并明确准许新c轮；[真实结果](aws-instance-release-publication-preflight-verified-20261117.json)于18:46:21.274–18:46:40.789Z完成STS1/元数据11/GitHub GET10/helper1，准确身份、原publisher权限/ECR/固定token版本/S3及本人门禁通过，A tag/push槽未占用。配置/Secret值/PAT/PEM/ZIP/数据库/写入/槽/dispatch/恢复0；a/b保留，不重试旧记录。新事实仅覆盖本次实际读取对象，至23:46:21.276Z（温尼伯17:46:21），旧构建/扫描/数据库期限不延。

已复用两原件及准确CI完成[集中执行范围](../ops/releases/d2-6-publication-catalog.review.json)和[完整风险/时序](aws-instance-release-initial-publication-review.md)。原15项代码不变、纯合同通过；下一唯一动作是另批这一份准确外层SHA，然后单次A发布→真实manifest证明→A verified/B candidate两行登记及独立核验。外层明确包括准确bootstrap数据main激活/关闭、一次本人GitHub门禁及固定规则内部SQL清单派生；**尚未批准/执行**。不追加工具/编码/盘点，不恢复环境、写绑定或开daily runtime，真实更新仍0/2。新轮最晚温尼伯16:46:21启动，总计最多60分钟；不为等待聊天延长。

### a/b停止与刷新沿革（现已由成功c轮取代，不重放）

用户另准一次去敏STS诊断及成功后继续原未用11/10；新b于18:39:35.477–18:39:36.808Z停在Source，安全类别`LOGIN_REFRESH_REQUIRED`、退出255，无STS身份响应，[诊断回执](aws-instance-release-publication-source-diagnostic-20261117.json)。两轮累计Source尝试2/身份0，AWS元数据/GitHub/helper/私密或数据库读取/写槽/发布/恢复均0；a原件保留，b不重跑，原始stderr/凭据未保存。此次诊断没有调用后继对象或修代码。

下一只待用户自行`aws login --profile techlong-sandbox-user`并明确允许新一轮STS1＋原元数据11/GitHub10只读；不要发送验证码/凭据。刷新不延旧事实/产物期限，不授权发布/登记/恢复；新轮只在新记录核对准确IAM用户，再继续原未用对象，失败即停。原代码/CI已完成，不重构建/重测试或新建框架。

### 已保留的首次停止及诊断提案（现已诊断，不重放）

用户已准STS1/AWS元数据11/GitHub GET10，本轮新a于18:32:10.083–18:32:11.495Z停止：[回执](aws-instance-release-publication-preflight-stopped-20261117.json)。Source尝试1/成功身份0、元数据/GitHub/helper/Secret值/配置/PAT/PEM/ZIP/SQL/写入/执行槽/dispatch/恢复均0；原四停止记录及私有operator保留，不重跑a。仅本机命令解析/`aws --version`证明CLI可用（2.36.19），没有追加STS或网络诊断，不能把通用AWS_CLI_UNAVAILABLE认定为登录过期。

未取得新生产事实、未生成发布/登记执行SHA；旧事实/原件/代码/CI/关闭态保持。下一仅提议另准一次固定官方Source STS去敏诊断（只保存错误类别/code/cause、退出状态，不存原始错误或凭据）；若准确身份成功，再继续原未用11/10范围，不新增对象/读取配置/改代码/重构建或恢复。诊断仍另批，不先要求用户重复登录或自动重试；最终仍只收口一份集中真实操作审批。

### 已完成的代码/CI收尾（保留，不重做）

[第13节](aws-instance-version-release-plan.md#d2-6-bootstrap-implementation)/[CI回执](aws-instance-release-bootstrap-code-ci-20261117.json)：代码b1e1ebd已完成，准确main/push/attempt1 [CI44139556595](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44139556595) success，Linux239＋临时PG16十项全过/无skip，lint/类型通过。只新增薄的manual-only受本人门禁保护入口与候选事务分支，复用既有publisher/校验/不可变INSERT；默认BootstrapReview=false，daily runtime/workflow不变。两处代码缺口已闭合，不重复实现/重跑相同回归；实际生产/私密原件读取、发布/登记/绑定/恢复0，真实更新仍0/2。

本轮止于代码/CI收尾。下一只复用已验证原件和本CI更新同一集中草案的新代码指纹，必要当轮事实与真实操作SHA准确另审；不重复身份/全环境盘点、不先恢复或实际dispatch。旧草案的“入口待实现”和旧指纹仅作追溯，不作为新代码执行许可；没有给原事实、扫描/产物或执行期限续期。

### 已完成的最小代码批准（保留，不重做）

用户已明确批准本轮仅编码与验证：复用单app发布器、原构建/ECR校验、不可变目录端口和owner事务，补齐受本人environment保护且默认关闭的初始A发布入口，以及原目录CLI的A/B候选批次适配。只允许合成API/命令/SQL与全新CI PostgreSQL测试，不读生产配置/凭据、AWS/既有数据库或真实构建原件，不发布/登记、恢复、启用runtime或新增权限/schema。正常main推送及准确无AWS CI结果核对在本轮代码验收内；不调度发布workflow，实际新生产读取与云/SQL写仍按最终SHA另审。下方草案“待确认代码”保留为沿革，不覆盖本次明确许可。

用户本轮只要求准备，已完成[第12节](aws-instance-version-release-plan.md#d2-6-publication-catalog-prepared)/[集中JSON](../ops/releases/d2-6-publication-catalog.prepared.json)：A单app发布并登记ecr_verified、B只登记candidate，保留以后A→B同审批晋升，不多推B/造digest。两原验证回执raw SHA及本地ZIP大小复核，原candidate纯端口对拟议版本/兼容策略通过；未重读ZIP/图片、未新读云/GitHub/凭据/数据库，不发布/登记或恢复，正式代码/模板/SQL/workflow/runtime不改。

草案明确真实缺口：现有daily入口要求已运行绑定，不能无环境发布初始A；现有目录事务/CLI只支持ecr_verified，没有B candidate及有界批次接线。只拟薄的受本人environment保护引导入口和原事务candidate分支，不新部署框架/权限/schema，不用旧app+lifecycle Grant发布器或伪造active绑定。入口代码/CI/当前事实未齐，可执行SHA为null；下一仅待用户确认这项最小编码/测试方向，实际限定补核、发布/登记仍准确另审，不重复盘点或先恢复环境。

### 已完成的两次真实构建（保留，不重放）

用户已按原7a435073…批准，本轮A/B两次构建及原产物全部真实通过：[第11节](aws-instance-version-release-plan.md#d2-6-build-observed)/[去敏回执](aws-instance-release-d2-6-build-observed-20261117.json)。16:41:09.402–16:47:26.228Z约6分钟；run44128576107/artifact14347858874、run44129167654/artifact14349965129均同b9ca…/main/attempt1/app-only/success，两个真实config digest不同。实用GitHub GET18/dispatch2/blob2/helper1/原ZIP2共145,323,945字节，原四文件/校验和/自检/扫描及本地再次验证通过；无失败日志/第三构建/重试，68份私有JSON/脚本指纹保留。原清单不改、不重放dispatch。

AWS/ECR/SQL/配置PAT私钥Secret/目录绑定写/恢复/runtime启用0，部署workflow/runtime原摘要保持。两原件不是已发布ECR版本或完整持久化/兼容验收，真实更新仍0/2；本轮只记录提交，不继续云操作。下一只复用这两份原件准备必要ECR发布与可信目录的集中范围，实际新读取/发布/登记仍另审，不恢复环境等材料或重装身份。新事实5小时截止2026-11-17T21:41:09.565Z；原件最早2026-11-18T16:42:02Z到期，扫描48小时独立，不改日期/续旧事实，后续过期只处理真实缺项。

### 已完成的原构建批准与准备沿革（保留，不重放）

用户现明确批准SHA `7a4350731179972bcd7695203a8f763aee09033abde2df68f0b4cd5f1cfce773`及原清单风险，仅执行A后B两次app构建/原产物核验。复用原认证helper、工作流、解包与证据验证器，以新私有记录保存准确INTENT/ACK/run和原件；A未通过不启动B，失败/提交不明不重试。新窗口从本轮实际批准/启动记录计时，原清单字节及旧证据不改；不调用AWS、不发布ECR、不写目录/绑定、不恢复环境或启用runtime，不扩代码/工作流。下方“待批”是原准备沿革，不覆盖本次明确批准。

用户本轮仅批准步骤3构建准备，不批准实际dispatch、凭据/新生产读取、ECR发布或环境恢复。只复用服务端main已存源码、原app-only `backend-image-candidate.yml`、步骤2兼容/九图输入；从本地Git对象固定真实源码/工作流/校验脚本字节，拟两次独立正常构建并用真实产物摘要判定A/B，不保证重复构建必然不同、不捏造manifest/release ID。此轮只编制原工作流调度/跟进/原包取证的准确待审范围及离线校验，不修改工作流/业务代码/SQL或扩框架；新GitHub调用/构建须另批，不查旧产物/云资源、不读取图片或重复历史导出。

已交付[原方案第10节](aws-instance-version-release-plan.md#d2-6-build-prepared)/[构建范围JSON](../ops/releases/d2-6-build.review.json)，审批SHA `7a4350731179972bcd7695203a8f763aee09033abde2df68f0b4cd5f1cfce773`。本地85断言通过，后端/部署workflow与实际runtime保持；本轮GitHub/AWS/凭据/下载/构建/写槽均0。拟同一b9ca…顺序app构建2次、GET67（含两run监测）/dispatch2/原ZIP2，首失败日志准确1份≤4MiB；原workflow无environment，不改变后继发布的本人门禁。下一仅待这个实际构建范围及风险另批，不开启窗口/恢复收费资源；ECR、目录/绑定、媒体或runtime操作仍不在本SHA内，不重做已完成盘点。

### 已完成的步骤2输入（保留，不重做）

[步骤2真实结果第9节](aws-instance-version-release-plan.md#d2-6-step2-observed) / [回执](aws-instance-release-d2-6-step2-observed-20261117.json)：同SHA补读已另获明确批准，b成功解析JSON字符串行；累计源读2，准确原图读9/1,233,239字节，全9存在，根测试图5/上传图4，store_id全NULL保持不推归属。a无效投影/停止保留，14项合成检查通过，无额外源重读或目录枚举。服务端本地main仍b9ca…；与旧10fe…的routes/services/db/bin/public五树相同，启动与迁移入口分离；原readiness mock8项、存储注入断言7项及既有候选纯合同检查通过，不是云验收。

[兼容提案](../ops/releases/d2-6-compatibility.prepared.json)仅沿用source-owned schema contract及源树派生API契约标识，未登记/写绑定、不是发现的当前云版本号，不造版本表或新API。私有9项迁移输入已按实际文件SHA派生，全部目标在既有products/*内，尚无PUT/SQL/current-cloud读；实际云媒体引用/NULL归属、冲突及variants须在另批首次启用时准确核对，不拿本机映射SHA当完整持久化通过。源码/图片/数据库/Secret/IAM/runtime/部署工作流保持，AWS/GitHub/DB连接/云SQL写/恢复/发布0。

下一仅按步骤3复用这些固定输入准备正常app-only新构建/可信目录与必要首次启用的集中操作范围，实际构建/读取/上传/CAS/恢复仍另审。不再查旧产物、重装图片栈/身份或扩Full/媒体工具，PERSISTENCE_NOT_READY不绕过；所有当前云证明在两次ImageUri更新前必须完成，旧事实/槽不改。

### 已完成的步骤2限定批准与失败沿革（保留，不重放）

用户已要求实施步骤2，随后明确批准固定历史导出`source-data-v2.json`（SHA3089ec…）一次，只投影9条media_assets及其准确本地原图最多9个/单个5MiB/合计45MiB的大小SHA核对。只在已给images根下按引用定位，不枚举/预览/联网取图，不读.env/Secret/PAT/PEM、不连库或调用AWS，不复制/迁移/改业务数据。与源码/既有文档形成兼容及存储契约；不新建正式工具、Full实现、版本表或媒体框架。实际当前云引用/持久化及后续上传SQL写仍另审，runtime保持关闭。步骤1已结束、不重放，所有旧事实和槽保持。

首a读取SHA通过，但媒体行包装未解导致无效空字段投影，已保留停止记录，图片读取0、不改标成功；随后用户明确另准一次同文件补读（累计源读取最多2），继续原未用9图/45MiB范围，不复位a。九项合成解包/拒绝检查已通过，补读须新b记录，仅读取同SHA一次，映射验证前不丢弃媒体行包装；异常不再自动重读或扩搜。

### 已完成的步骤1结果（保留，不重读）

[步骤1真实结果第8小节](aws-instance-version-release-plan.md#d2-6-step1-observed) / [回执](aws-instance-release-d2-6-evidence-observed-20261117.json)：用户批准原9e0db5…后，15:19:29.756–15:19:38.874Z实际完成STS1/GitHub GET15/helper1/准确旧回执1。两所选原run均无匹配app artifact，因此ECR/ZIP/blob0；不再查这些旧产物，不用未用预算补请求。12源码文件hash通过，四指定应用文件两版字节相同；不能据此推定所有启动依赖/数据库兼容。旧导入回执SHA匹配，但未形成媒体文件映射，完整持久化仍未过。所有配置/Secret/PAT/PEM/连接/云DB写/恢复/发布/dispatch0，runtime/workflow不改；只封存新证据，不重装身份或重复取证。

下一只按原步骤2基于现有证据明确schema/API产品策略和旧图来源/必要映射，已向用户询问图片准确目录，不因此读取目录。材料阻塞明确后集中审批正常新构建/登记，避免新产物等到再次过期；无现成合格版本不再扩成寻找旧原件的只读循环。新目录/媒体/SQL读取或操作仍另审，不启动收费环境。新准备事实15:19:29.756Z起5小时，不给旧事实/原件期限续期，未来重复读取须新范围批准。

用户已补充步骤2图片来源：`E:/NodejsProject/SpeedFeast_Backend_main/images`下的直接图片为早期测试用；其`products`子目录是后来通过卖家端上传的图片。这是用户提供的来源说明，不是已读取/核验文件清单，不证明历史9条记录必然都对应根目录。后续只按准确媒体引用映射必要文件，两类分开保留；不整目录迁移/清理、不默认把products当无用测试数据。本轮仅记录路径，目录元数据/内容、数据库及云均未读取或写入；必要新读取仍另审，不续旧窗口。

### 已完成的步骤1准确批准（保留，不重放）

用户现明确批准原SHA `9e0db5b519509022613279e0ff0adda620655bd85b001d87252515191b6d6de8`。本轮只执行该一轮STS1/ECR5/GitHub API17、条件app ZIP2/blob2及准确历史导入回执1，不重制清单；只在私有目录组合现有读取运输/验证器，无新正式读取框架。任何鉴权/完整性/意外错误按原范围停止，不追加诊断/重试；未用次数不是新调用授权。不读.env/Secret/PAT/PEM、不连库、不构建/ECR写/恢复/启用/dispatch，原准备/runtime/workflow及永久槽保持。步骤2及以后实际操作仍另审，不以本次批准扩成首次启用或两次发布。

### 已完成的详细路线与步骤0（保留，不重做）

用户要求写明详细步骤并依次执行。本轮将原D2-6剩余工作集中为[执行路线第7小节](aws-instance-version-release-plan.md#d2-6-execution-route)，不另搭工具/工作流或重复编制准备清单；步骤0仅复用已验收身份、原代码及关闭态配置。步骤1直接复用既有读取清单9e0db5…，该实际读取此前明确另审，当前已集中请求用户确认，未获准不读取。后续构建/ECR、目录/绑定写入、必要持久化处理、初始镜像对齐/恢复及runtime启用仍须按真实输入集中明确范围，不从“按步骤执行”推定未知资源写授权；GitHub两次environment始终用户本人批准。首次验收仍限原Express实例，未证Full不默认扩大兼容声明或扩支线；旧期限/槽不变。

### 已完成的上轮只读清单编制（保留，不重做）

用户本轮仅批准编制准确只读核对清单，实际读取另审；不恢复环境、不发布版本、不扩支线。复用上轮A/B及绑定信封、身份验收和图片接线证据，只为版本原件可用性、准确源码兼容声明和有限持久化元数据列范围，不重查LOGIN/Secret/IAM或整批承载。不得因清单编制而获取Source/Git凭据、读取生产配置/Secret、连接数据库、下载产物或调用云。原runtime/工作流、已有期限和缺项保持，正式版本及初始绑定仍未登记。

[原D2-6第6小节](aws-instance-version-release-plan.md#d2-6-evidence-read-review)及[准确只读清单](../ops/releases/d2-6-evidence-read.review.json)已编好：仅拟STS1/ECR5/GitHub API GET17、条件ZIP最多2及官方blob GET2、固定旧导入回执1；不读.env/Secret/PAT/PEM、不连库、不盘点已验收身份/承载、不写或恢复/发布。持久化已有9条记录未迁文件的历史依据，不重查桶/IAM来替代缺失媒体证明，完整门槛保持未过。原准备信封/runtime/workflow摘要和上限求和离线通过，只增文档/JSON、无新reader/执行入口或实际读取/槽。下一只待该准确范围与完整风险另审；未批准不试凭据或开始窗口，不由本清单自动登记、启用或部署。

### 已完成的上轮离线准备（保留，不重做）

用户本轮明确只准备真实版本A/B、实例初始绑定及运行配置，优先复用已存证据；必要新读取和实际操作另审，不恢复环境、不发布版本、不扩支线。一次性身份安装已经收口，不重装Secret/IAM或重放SQL。原事实于2026-11-17T08:24:36.704Z到期，只供历史定位，不续期或当作当前健康证明；真实版本、持久化/兼容和恢复后基线缺项不得填占位值。先在原D2-6执行卡及非执行材料中集中列出可用项、缺项和依赖顺序，实际runtime保持关闭，不开短窗口、不生成可执行发布SHA。

[本轮集中材料第5小节](aws-instance-version-release-plan.md#d2-6-offline-inputs)、[A/B及绑定信封](../ops/releases/d2-6.prepared.json)、[未加载的关闭态候选配置](../ops/releases/d2-6-runtime.disabled.json)已完成；原ZIP/archive/receipt重算一致，候选字段/关闭态纯合同检查通过，原runtime/workflow摘要保持。A0缺构建原件、已存候选产物/扫描过期，兼容/完整持久化和恢复后运行摘要仍未齐，不编造A/B或种子；若需新A，初始镜像对齐必须另审，不计入两次正常更新、不夹进noImageChange启停。仅文档/JSON变更，不主动调度或重跑CI，新生产/凭据读取、连接、写槽/构建/恢复/发布/dispatch均0。下一只就这些明确缺项准备准确读取/操作范围，未经另批不继续，不重复已验收安装或扩盘点。

### 已完成的身份安装结项（保留，不重做）

用户已刷新Source并明确批准新一次同范围只读；[第30节最终收口](aws-instance-release-activation.md#30-新一轮七项只读全部通过一次性身份安装正式收口) / [验收回执](aws-instance-release-identity-installation-accepted-20261116.json)。b使用与原程序逐字节相同副本，仅新记录目录；05:00:56.933–05:00:59.207Z，实际STS1/元数据7全过，三栈毫秒/参数/CFN归属/租户Original相同。保留a失败及Source尝试，原件/旧槽/期限不变，零Secret/配置/私钥/数据库/云写或重装，runtime关。

合并原五Secret/两SQL提交、四LOGIN独立认证及新IAM26项证明，四CFN栈13项身份资源的一次性安装/核验正式通过，不再提议重装/重读身份。本轮在收口止步；下一只按原D2-6执行卡准备真实版本A/B、准确初始绑定与关闭态运行配置，复用已存可用证据、过期产物/扫描/持久化或兼容缺项如实列出。没有新构建/发布/SQL种子/生产读取/恢复/runtime启用/dispatch批准，不开启环境或扩支线。两次真实更新仍0，不将身份收口混称D2-6/整套上线完成。

### 以下为保留的a轮停止与刷新提案（现已获新批准完成，不重放）

用户已明确批准273d8d05…的STS1＋原三栈7读；[第29节](aws-instance-release-activation.md#29-最后只读获准后停在source凭据获取资源读取仍为零) / [停止回执](aws-instance-release-original-stacks-inspection-stopped-20261116.json)。本次Source尝试1在标准AWS CLI凭据导出失败，尚无STS身份响应，元数据/Secret值/配置/私钥/生产数据库/写槽/恢复/发布全0；不追加诊断或重试，不唯一断言登录过期。原六份停止证据和read-started保留，不覆盖或重跑原命令。

下一仅等用户`aws login --profile techlong-sandbox-user`并明确“Source已刷新，允许新一次STS1＋同范围7项只读核验”，才另建记录继续未用7项，不复位已用Source计数/旧记录，不改修复代码或重做已通过LOGIN/IAM。原scope最晚温尼伯11月17日02:19:36.704开始、02:24:36.704事实到期均不延；登录刷新不刷新事实，过期不执行/自动盘点。runtime关、最终原三栈保护仍未完，真实版本更新0。

### 以下为已获准且停止的只读范围（不再待批或重跑）

用户现要求开始下一步，本轮只落实上一提案的单点毫秒精确比较修正、对应离线回归和原三栈7项只读材料；不将“开始下一步”当作新STS/AWS读取批准。旧检查器/清单、全部原件与五新/七旧fences保留；不重装IAM、不再读取Secret/配置/私钥或数据库，不恢复环境/发布。实际STS1＋七项元数据仍单独确认，不复位槽或延长事实期限，不扩通用框架。

[第28节修复/材料已完成](aws-instance-release-activation.md#28-毫秒比较修正与准确ci完成最后七项只读清单待批)：纯Date/ISO毫秒比较与4项新回归，31项定向全过；源码e3666c4/[CI44018475190](https://github.com/veinyyxy/TechlongSoftware/actions/runs/44018475190) main/push/attempt1 success，Linux231＋隔离PG16九项全过/skip0，lint/类型通过。仅原无AWS检查追加测试/lint，无新workflow/权限/依赖，实际部署workflow/runtime/原执行文件与所有已消费槽保持。

下一只待[准确只读清单](aws-instance-release-original-stacks-inspection-review-20261116.json)SHA `273d8d05a34dad9a289336bd75d7847565622bc1c0beddd88b58554495b394f3`的新批准：STS1＋原三栈7读，先保存实际毫秒/摘要再比较，不重做已通过新IAM26读，不读配置/Secret/PAT/PEM或数据库，不写云/恢复/发布。新入口仅语法/材料/check-local，尚无云调用或read-started；本轮AWS/生产私密/DB/写槽0，仅GitHub5次只读CI及正常push。原事实温尼伯11月17日02:24:36.704到期不延，最晚02:19:36.704启动5分钟只读；未获准或过期不执行，不扩盘点/框架。

### 以下为已真实执行并停止的安装记录（不重放）

用户已批准2cd402…并实际执行；[第27节](aws-instance-release-activation.md#27-获准接续已完成四login与八iam资源最后三栈时间比较停止) / [真实回执](aws-instance-release-identity-completion-executed-20261116.json)。04:08:42.837Z开始、04:11:30.581Z停止：四LOGIN/原目录/函数权限全部独立通过，两IAM栈8资源CREATE_COMPLETE且新角色/策略/归属26读通过；最后原platform时间比较报ORIGINAL_STACK_TIME_CHANGED，原三栈完整保护未完，不标总验收通过。实际Source1/元数据45/Secret值4/配置1/TLS5/SQL34/Create2 Execute2，Secret/SQL写及密码/PAT/PEM/恢复/发布/dispatch0。34新原件/五新fences、38旧原件/七旧槽保留，不能重装或重放执行。

仅离线重现Date.parse(SDK Date)会丢失毫秒，而CLI ISO保留；同一基准时间也会误拒。实际失败返回时间未留，不能据此证明真实未变。当前没有修代码或新增生产调用；下一仅提议这一处精确比较修正/离线回归，及另批STS1＋原三栈7次元数据收尾，不再读Secret/配置/数据库或重做新IAM26读，不扩盘点。未经新明确批准不继续；原05:08:42.837Z轮次/08:24:36.704Z事实终点不延，runtime关、真实更新0，不恢复/发布或清理。

### 以下为本次已执行的准确批准（不再待批或重放）

用户已单独批准STS1＋AWS元数据37＋GitHub GET4，本轮全部完成且无重试；[新事实/原件指纹](aws-instance-release-identity-completion-preflight-20261116.json)证明两IAM栈名称空闲、五Secret固定元数据/两原栈、三idle栈和必需CFN/Key/OIDC/GitHub人工门禁匹配。配置/Secret值/PAT/PEM/数据库/写槽/恢复/发布均0。当前只交付[第26节范围/完整风险](aws-instance-release-activation.md#26-最小补核完成剩余身份安装只待新sha另审)及[准确接续JSON](aws-instance-release-identity-completion-review-20261116.json)，规范SHA `2cd402ae5b952942b85b16fce3af6e3618d1873d8c918fab8ebf8538e053929b`，尚未获安装批准。

剩余固定为四LOGIN独立READ ONLY核验＋两IAM栈6/2项Add，不重建五Secret/重放两SQL提交。新待批Source1/元数据81/配置1/四固定Secret正文/连接5/SQL34/Create2 Execute2；原计数/七旧槽保留。私有接续仅复用原流程并绑定新事实，五文件语法/离线差异/check-local通过，无实际run-started或新mutation槽，公开代码/模板/SQL/runtime/workflow未改。新事实截止温尼伯11月17日02:24:36.704 CST，最晚01:24:36.704启动60分钟；旧事实/周期不延。下一仅等新SHA及准确范围/完整风险另批，未批准不再读生产或执行，runtime关、真实更新0，不恢复/发布或扩支线。

### 以下为本次补核前的离线范围（现已获准完成补核，不重读）

用户已明确重新回到D2原计划：本轮只集中准备四LOGIN独立核验及余下两IAM栈接续，不重做已建Secret或已提交SQL，实际读取/安装另审，不恢复环境/发布或扩支线。这不是恢复已取消的误编号草稿。旧事实已于2026-11-17T00:51:38.241Z（温尼伯11月16日18:51:38.241 CST）过期，只能作历史证据；本轮不自动补读或生成可执行安装批准SHA，先列最小新鲜事实缺项与准确待审范围。

本次[集中材料/完整风险第25节](aws-instance-release-activation.md#25-按d2原计划集中准备四login核验与两iam栈仅离线)及[离线JSON](../ops/releases/identity-completion.prepared.json)已完成。余项固定为四现有LOGIN独立核验、两原IAM栈6/2项Add，已建Secret/SQL不重做；原七草案/38安装证据/七fences与诊断证据指纹保持。仅同步文档/JSON，不改模板/SQL/runtime/workflow，不重跑CI；生产/凭据读取/连接/写槽全0，无执行入口/安装SHA或新窗口。下一只提议另批Source STS1＋AWS元数据37＋GitHub GET4最小新鲜补核，不查ECS/ALB/RDS/DNS/ECR整批、不读配置/Secret值/PEM或数据库；成功才形成真实5小时事实并另审准确接续SHA。新元数据范围独立计数，不复位原160上限；runtime关、真实更新0，不自动恢复/发布/安装或复活误编号草稿。

### 以下为已撤销的误编号准备（保留取消记录）

用户已明确撤销因编号理解产生的“C2–6”和“C4–6”准备，本次不再继续这些准备、生成接续清单或执行生产调用。期间只有本地源码/已存证据阅读及一份未执行私有草稿`c4-6-db-inspect.mjs`（7108字节）；已按撤销删除，保留原脚本可重新生成，未产生C2–6文件、安装调用或新执行槽。已完成的比较器修复/CI、38份安装证据、诊断原件、原七永久fences与既有AWS/数据库状态均不变；本次不是云资源清理、SQL回滚或撤销已生效LOGIN。四LOGIN独立认证与余8项IAM仍未完成，不改标成功，也不由下方历史“下一步”自动恢复准备。后续只等用户明确新的范围；正式D2主线并未因本次取消而判定完成。

[原启用材料第13节](aws-instance-release-activation.md#13-接线完成后的原d2-6启用输入与缺项)已离线填入真实UploadBucketArns、`:13`/S3四值、当前两模板摘要及原CFN/IAM归属，并把其余参数和安装/登记/恢复/两次更新缺项分开。复用[媒体结果](aws-instance-release-persistence-media-installed-20261115.json)和[接线结果](aws-instance-release-persistence-wiring-installed-20261115.json)，没有新生产/凭据读取、数据库/云写或槽消费；原七份草案/runtime/工作流/已存原件不改，不重跑CI。此输入表不是安装SHA，不重放已消费的5写。

[第18节停止/最小接续范围](aws-instance-release-activation.md#18-安装获准后停在本地acl读取未发生任何安装)：08ceb8…已获准且Source/写前20项通过，但21:03:48.314Z停于旧PowerShell ACL模块读取误判，PAT/配置/Secret值/密码/云SQL写/槽全0。[原件与回执](aws-instance-release-activation-installation-stopped-20261116.json)保留，当前ACL仍三主体，只验证了pwsh本地元数据修正，没有改权限/依赖或重跑安装。仅待[接续JSON](aws-instance-release-activation-installation-continuation-review-20261116.json)SHA `b15b45561c94b8801085bb85ef6bb928f574763714298dbc2d4bfcd8c07b721f`新批准：保留20项、不重复盘点，额外Source1使累计STS3，原140剩余元数据及8云写/2事务等额度不加；新journal不改旧程序或槽。原失败轮次16:03:41.314终点保留；新批准才可开始一次至多60分钟接续，仍须温尼伯11月16日17:51:38.241前启动、最晚18:51:38.241结束，父事实不延。未批准不续跑；runtime关、真实更新0，未创建新资源。

**最新覆盖上述待批状态：** 用户已批准b15接续，21:29:29.395Z有效期内启动；Source/ACL/PAT认证通过，不重读原20项。首次Neon连接报08P01，21:29:33.724Z停止，本次配置1/PAT1/GitHub2/连接尝试1、SQL/Secret值/密码/云写/槽0。[第19节及下一最小范围](aws-instance-release-activation.md#19-接续获准后neon连接停止仍未安装) / [去敏回执](aws-instance-release-activation-continuation-stopped-20261116.json)。仅本地比对定位启动options与成功预检不同，符合官方池化参数限制的候选原因，未留原错误不能唯一确诊；未修连接或再次生产读取。下一只提议连接启动参数最小修正/离线回归，须用户同意；不重连、重读凭据或安装，新接续实际范围仍另审，旧期限/程序/记录/槽保持，runtime关、真实更新0。

**最新代码收尾覆盖上段修复待批：** 用户仅准单点修正/离线回归，[第20节](aws-instance-release-activation.md#20-连接启动参数最小修正与离线回归完成未重连)已完成：不传锁/语句超时startup参数，既有BEGIN后SET LOCAL保留1秒锁/15秒事务内语句超时及验证TLS；无新框架/工作流/权限。14新增全过，相关214项213pass/1原Windows skip、类型/lint/YAML/diff通过，原17证据/七草案/runtime/部署工作流不改。promotion提交正文现为精确派生文本，不再称原文件逐字提交；事务外仅原20秒客户端超时，未来准确接续须披露并另批，不自动安装。此轮无凭据/生产读取或数据库连接、槽/云SQL写0，未生成新执行入口/清单；只正常main提交推送，后继实际读取/安装仍另审，旧期限不延、runtime关。

**当前材料结项：** 用户仅准核对CI及准备接续。[第21节范围/完整风险](aws-instance-release-activation.md#21-准确ci通过新的安装接续清单仅待另审) / [准确JSON](aws-instance-release-activation-installation-continuation-c-review-20261116.json)规范SHA `26246abec9dc219d6276c4cbb1985ab8487049a254512f73a958729aebf53a5d`；准确源码4cd621f/[CI43962796707](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43962796707) main/push/attempt1 success，214＋9全部pass、无skip，lint/类型成功。GitHub只读4次、AWS/凭据正文/生产DB/写槽0；17旧证据/七草案保持，不重做盘点。拟议仍四栈13资源/两事务，复用20项，另批Source2（累计4）、配置1/PAT1/认证GET2（累计2/2/4）、连接6加旧失败1（累计7），元数据140/累计160及写8/SQL120不增。BEGIN及promotion派生正文/事务外仅客户端超时差异显式纳入批准；私有一次性入口只做离线语法/差异/绑定核验。新批准才可开启至多60分钟，仍限温尼伯11月16日17:51:38.241前开始、最晚18:51:38.241结束，不延事实或旧失败轮次。当前不执行安装、恢复或发布，runtime关；下一仅待新SHA及准确额外范围/风险批准，逾期即停不自动补读。

**最新实际执行覆盖上段待批：** 用户已批准26246…，[第22节](aws-instance-release-activation.md#22-获准接续已部分安装独立catalog比较失败后停止) / [部分执行回执](aws-instance-release-activation-installation-partial-20261116.json)：21:59:59.141Z启动，22:01:44.450Z停在独立`OLD_PROTECTED_CATALOG_CHANGED`。两Secret栈五资源/五固定版本已独立核验，两SQL事务均确认提交，四LOGIN已提交但未独立认证；IAM两栈/余8资源未创建，不称安装通过。实用STS2/元数据27/SQL36/连接2/新Secret值5/配置PAT各1/认证GET2/四密码/CFN Create2 Execute2/SQL两已知提交；加旧失败累计Source4/元数据47/连接3。七永久fences及38原件保留，runtime关、未恢复/发布，五Secret可能计费。实际差异字段未保存，不能臆判误报或越权；停止后仅本地核对，没有额外生产调用。下一只提议另准配置全文1＋验证TLS Neon READ ONLY连接1/最多20查询，核对同11类catalog及准确新增元数据并保存私有字段差异；不AWS/Secret/PAT/PEM、不改基准/写云DB/重放事务/补IAM，失败停。不因未用额度或旧22:59终点尚余而自动续跑，不扩支线。

**最新诊断覆盖上段待读：** 用户已准且本次只读完成，[第23节](aws-instance-release-activation.md#23-限定只读核对完成当前差异仅为授权记录行序) / [诊断回执](aws-instance-release-protected-catalog-diagnosis-20261116.json)。22:22:42.817Z快照仅配置1/验证TLS READ ONLY连接1/SQL14，无AWS/Secret/PAT/持久写/新mutation槽。原查询仅按role/member排序，同一owner/member的两个不同grantor行互换下标，形成4处admin_option/grantor表面差异；保留全部字段及重复次数比较，原12行完整集合和其余10类catalog均相同，不改基准或忽略权限。原38安装证据保持，原失败快照未留不能倒造。本轮只定位、不修比较器或继续安装；下一仅提议该category稳定完整行比较和离线回归，须用户同意，不新读生产/扩框架/重放SQL/Secret栈/补IAM。runtime关、窄LOGIN认证及IAM8资源仍未完成，五Secret可能收费，旧期限与槽不变。

**最新单点修复结项：** 用户已同意，[第24节](aws-instance-release-activation.md#24-membership顺序比较单点修正离线回归通过)完成单一纯比较模块及原新私有适配器两处相等判断接入；只处理membership顺序，完整字段/类型/重复次数和其他catalog数组顺序仍严格，基准/旧源/原件不改。13新增全过，相邻227项226pass/1原Windows skip，类型/lint/YAML/diff过；已存快照离线旧失败/新通过，故意改真实SET权限仍拒绝。没有新生产/凭据读取、连接、写入、槽或安装入口，原38证据/诊断原件/七fences保持。本轮只正常main提交推送并核对准确无AWS CI；不重放事务/Secret栈/补IAM，四LOGIN独立认证和IAM8资源仍另审，runtime关，旧期限/预算不重置，不扩支线。

**准确CI已完成，不再等待或重跑：** 源码007199d/[CI43973628548](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43973628548) 原main/push/attempt1 success，Linux227＋隔离PG16九项全过/skip0，lint/类型及全部步骤成功；[回执](aws-instance-release-catalog-order-fix-ci-20261116.json)。代码任务仅GitHub6次只读、生产/AWS/凭据/写槽0。修复阶段在此结束；后续若用户要求继续，只准备四LOGIN独立核验及剩余两IAM栈的集中准确接续材料，已建Secret/已提交SQL与原槽不得重放，原事实不续期，必要读取/实际执行仍另审。不再扩修或借CI恢复环境、发布版本、开启runtime。

### 以下为已解决的Source停止与原接线批准（不重跑）

[本轮准确停止点](aws-instance-release-persistence-plan.md#18-接线批准后停在source尚无任何写入) / [去敏回执](aws-instance-release-persistence-wiring-source-stopped-20261115.json)：79314f…已获用户接受；17:19:04.866Z唯一STS取凭据失败，身份响应/元数据/PUT/Create/Execute/写槽均0，未自动重试或追加诊断，不是IAM/模板拒绝。原清单/私有脚本/日志原字节保留，不重做派生、模型或CI。

下一仅待用户`aws login --profile techlong-sandbox-user`刷新，并明确“Source已刷新，允许新一轮同清单预检”，才另建记录补STS最多1，继续原未用84元数据/1 PUT/2创建/2执行；不扩大资源、权限或请求，不复位原写槽。新周期按原40分钟及19:44:49.040Z绝对截止约束，旧停止周期17:59:04.867Z仅留追溯，不改事实或原绝对期限；过期停，不自动刷新/恢复。图片栈仍可能计费；runtime关、PERSISTENCE_NOT_READY保持、D2-6真实更新0。

### 以下为已获准的集中接线范围（未执行写入，不重跑旧预检）

[本次离线交付](aws-instance-release-persistence-plan.md#17-原iamidle租户接线的离线材料已齐实际操作另审)：原函数用真实输出派生完整两候选，只改原IAM两资源及idle租户四环境值，其他资源/根字段/参数/镜像/角色/数据库保持；模板往返/差异及5项CLI模型通过，无运行代码或工作流改动、不重跑CI，AWS/SQL/凭据/媒体读取/云写/槽0。完整候选和请求只私有存放，不伪造CSet ARN。

下一唯一动作仅审[风险](aws-instance-release-persistence-wiring-review-20261115.md)/[准确JSON](aws-instance-release-persistence-wiring-review-20261115.json)规范SHA `79314fb548053a17c3853a3e920bd0a7728fb466de18316429b7c8042f93ef33`：最多条件模板PUT1、CS创建2/严格核验、Execute2及独立核验，STS1/元数据84；不启动服务/数据库或改版本。IAM保留成功资源但失败仍可能回退C4e；租户正常回滚并允许旧TaskDefinition托管注销/清理，非跨栈原子。源桶新D2前缀非强不可变、原生CFN清理及费用/部分遗留风险均明确，失败/ACK不明停、不自动补偿/重试/清理。当前没有该写入确认；19:44:49.040Z期限不延，runtime关、旧图未迁、PERSISTENCE_NOT_READY保持、D2-6真实更新0。

### 以下为已完成的图片栈创建及原接线范围（不重做）

[本次真实创建及独立核验](aws-instance-release-persistence-plan.md#16-五资源已真实创建独立技术核验通过) / [结果证据](aws-instance-release-persistence-media-installed-20261115.json)：用户确认fc8b…后，仅CreateStack1创建准确五项S3/CloudFront资源，栈333757a0…CREATE_COMPLETE；独立进程已核对完整模板/归属、实际四输出、CDN Deployed/OAC/CORS及私有版本化加密桶。STS1/元数据19，没有IAM/租户写、图片/业务测试、数据库或Secret值读取、恢复/清理；永久槽已消费，不重放该批准。真实输出仅用于下一离线派生，不伪造值。

下一唯一动作：用已存完整原IAM/租户模板、最新权限投影及真实媒体输出，离线准备原IAM两资源/租户四环境值的准确变更、模板存放/条件上传/非强不可变风险及失败策略；保持其他资源/参数、镜像/数据库/角色和idle形态，不新建框架或重读整批事实/跑CI。实际上传/Change Set创建执行/权限配置写仍另批，不扩旧B5 grant或修改桶策略。19:44:49.040Z较早终点不延；新持久资源持续计费、不自动清理，runtime关、旧图未迁、PERSISTENCE_NOT_READY保持、D2-6真实更新0。

### 以下为已执行的五资源批准与前置准备（不重做）

[最终补核与待审材料](aws-instance-release-persistence-plan.md#15-集中补核已完成下一仅审批固定五资源创建) / [去敏事实](aws-instance-release-persistence-install-preflight-observed-20261115.json)：用户另准b后，26项剩余查询全完成；复用原STS/两项成功读取，a+b仅STS1/元数据尝试29，不重读原IAM全文，不增加生产配置/数据库/Secret/媒体读取，云写/槽0。当前IAM与完整对齐候选匹配，图片名称空闲，租户3资源/no Service/:12/local保持；模板桶未版本化且B5保护不适用于新D2键，不冒称不可变。

下一唯一动作是审[固定五资源创建及完整风险](aws-instance-release-persistence-media-install-review-20261115.md)与同名JSON SHA，不再补读或改代码：原候选6398 bytes，请求已离线验证，最多CreateStack1、启用终止保护及DisableRollback，独立只读核验，不含IAM/租户配置/模板S3上传/迁图/恢复。真实输出后才另批原IAM/租户变更。19:44:49.040Z较早截止不延，过期不执行；资源不会自动到期停止，可能遗留费用。无新安装框架/工作流或重复CI，runtime关、D2-6真实更新0。

本次唯一待审规范SHA：`fc8b164fbcef03c209f92b758b63eafab2cbce92941d2ac62c1dc6fc643a6f3f`，[准确JSON](aws-instance-release-persistence-media-install-review-20261115.json)已绑定风险/请求/模板指纹，尚未收到写入确认、未消费尝试槽。不要重跑a/b读取或沿用它们的只读批准创建资源。

### 以下为a停止及b提案（b现已另批完成，不重跑）

[集中读取a结果与修正续段](aws-instance-release-persistence-plan.md#14-集中读取a停止于本地参数仅修正续段待批) / [去敏回执](aws-instance-release-persistence-install-preflight-stopped-20261115.json)：Source STS1成功，原栈状态/参数/归属两读取成功，第三项ListChangeSets误传MaxResults发生本地ParamValidation即停。CLI本地模型/loopback无签名校验已证实去掉该字段可通过；不归咎Source、不要求再登录，无云写/数据库/槽。

下一唯一动作仅另准新b完成未用范围：复用已成功STS与两项原栈元数据，不再STS或重读原栈/完整Original，两处ListChangeSets只删MaxResults，最多26项剩余白名单读取，a+b尝试最多29不扩原30。b仅私有准备/语法检查，未执行；a原字节保留，19:44:49.040Z较早截止不延，失败再停不自动重试。正式代码/模板/CI保持，不新增框架、安装或恢复。

### 以下为本次集中范围提案（已批准，a已停止，不能重跑）

[唯一下一范围](aws-instance-release-persistence-plan.md#13-实际安装材料的集中最小补核范围待单独批准)已离线列清：Source官方STS1＋AWS元数据最多30（固定表28项，只有准确既有服务引用时可多1项），仅原IAM/租户状态与当前权限、图片名称、既有模板桶。完整IAM Original不重取，不读Neon/Aurora、Secret值、配置/PAT/PEM/ZIP/媒体，不GitHub读取或重复CI；本节尚未调用AWS/写云或占槽，需用户另准才启动。

已存原19条boundary与历史实际v4逐Sid逐值一致，无需新增intrinsic解析器；不把历史比较当新有效权限证明。审批提案明确五项图片资源→原IAM两资源与私有TemplateURL→真实输出后的租户四环境值，实际S3/CFN/IAM/配置写及迁图/恢复仍另审。完整Original单项19:44:49.040Z截止不延，新读取不替它或其他旧事实续期；runtime关、D2-6真实更新0，不扩工具/框架或业务测试。

### 以下为完整Original补件与整栈候选（不重做）

[完整Original结果与整栈离线候选](aws-instance-release-persistence-plan.md#12-完整original已单次补齐整栈离线候选已生成) / [去敏回执](aws-instance-release-persistence-original-observed-20261115.json)：用户另准STS1＋准确GetTemplate(Original)1，两次成功，其余读取/云写/数据库/槽0。全文规范SHA仍ccf14717…、24资源；现有纯函数已将原两资源已审补丁合入完整模板，其他22资源及根字段/参数完整不变。JSON/YAML仅私有保存，不伪造媒体输出、不改运行源码，不再补读该全文或重复回归。

下一仅集中编制图片持久化实际安装精确清单：完整原件已取得，只对实际安装必需且已过期的状态/有效IAM/名称与模板存放位置另审最小补核，不重做整批准备。模板当前YAML51848 bytes，实际S3模板对象/TemplateURL写入必须在准确审批内，不删声明或扩渲染框架。新模板单项截至19:44:49.040Z（温尼伯13:44:49.040），旧其他事实09:47:35.203Z不续；没有实际安装SHA或权限/图片就绪证明。云修改、迁图、恢复、运行仍另批，runtime关、D2-6真实更新0。

### 以下为声明对齐代码与CI结项记录（不重做）

[本次最小交付](aws-instance-release-persistence-plan.md#11-原两资源声明对齐已编码未执行云修改)：在原纯派生模块补原1份C4e inline/3条边界语句；图片入口必填已审当前权限投影，先对齐后追加，其他声明表达式不改，未知/冲突不自动接纳。仅原模块/原测试/指纹变化，无新框架或执行入口；新增7回归，持久化20项全过，相关本地200项199pass/1原Windows解包skip。真实已存两资源投影也已本地派生，私有片段不入Git且不是完整CFN模板/安装授权。

源码850ba8d626946188fe3547a95e5ea280623c5472已推main；[准确CI43681618329](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43681618329)为原push/main/attempt1 success，Linux200与隔离PG16九项全过/skip0，lint/类型成功。已核对run/head、两job/步骤和测试日志；[去敏回执](aws-instance-release-persistence-iam-alignment-ci-20261115.json)。原私有两资源片段也与最终模块重算一致；本轮没有新增生产读取或云修改，代码/回归在此结项，不继续扩展。

当时下一范围为另审补齐完整Original，现已按顶部记录完成；不能以旧两资源片段或工程bootstrap替代。其余实际CDN输出/有效权限与安装范围仍另审，原b/c事实不续；不据代码CI自动读云或安装。文档收尾HEAD不冒称新的运行源码CI。

### 以下为已完成的事实准备与本轮编码范围（不重做）

[新b/c只读结果](aws-instance-release-persistence-plan.md#10-新只读事实名称与模板已核对原iam声明需先保留现有运行授权) / [去敏回执](aws-instance-release-persistence-preflight-observed-20261114.json)：Source已通过，b元数据21（20结果保存，第21提供者成功/本地JSON-only处理失败），另准c仅GetTemplate1，复用已有解析器确认Original为YAML；不再要求登录或重读整批。名称空位、候选ValidateTemplate、当前租户idle三资源/local无挂载、原应用IAM及其共同CFN归属已核对，生产私密/媒体/SQL/云写/槽0。事实截止09:47:35.203Z＝温尼伯11月15日03:47:35.203 CST，不续旧/新事实。

真正待收口是原TaskRole声明缺已生效的ConnectExactExpressTenantC4e，原ServiceRoleBoundary声明缺实际v4中的3个C4e语句；直接套旧声明加图片可能覆盖数据库连接授权。下一只离线准备**原这两资源的最小声明对齐补丁/回归**，保留现有授权后再加图片，其他资源/参数/身份不动，不扩整个IAM基线；当前尚未编码或云修改。实际24资源Original与仓库bootstrap全文不一致，不拿旧文件覆盖。runtime关、真实更新0；新读取/安装/恢复/迁图仍具体另审。

### 以下为前置读取与停止记录（已保留，不重跑）

**本次只读准备停在Source：** 用户已另准STS1＋元数据30的本存储前置范围；新a记录唯一官方STS于04:37:31.984Z以CLI255/CREDENTIALS_UNAVAILABLE停止，身份未验证，其他AWS元数据/配置/图片/ZIP/Secret/数据库/写入/槽均0。[停止回执](aws-instance-release-persistence-preflight-stopped-20261114.json)。未重试或取得可用新快照，旧事实不续；不据分类声称已还原唯一提供者根因。当前只待用户登录刷新并另允新一轮同范围后另建记录，不重跑a、不增加诊断或安装；代码/CI保持已完成，不重新测试或构建。

源码6d49bec58b520d6f092cd808b2febe093e3ddbdf已推main，[准确无AWS CI43676484668](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43676484668)原push/attempt1 completed/success；run/head/两job/步骤及测试日志匹配，Linux193与原生隔离PG16九项全过/skip0，lint/类型成功。[去敏回执](aws-instance-release-persistence-ci-20261114.json)。本轮中断只影响未执行的push，恢复后复用原提交完成，不重做或扩大源码。

持久化离线编码到此结项，不重复测试/构建或完善工具。下一唯一动作仅另审一次本存储前置所需的集中限定事实准备：拟议名称、准确原IAM/边界归属、租户Original及必要媒体来源，用来形成实际安装材料；当前尚无此读取或安装许可。不重读旧ZIP/Neon基座/重跑55次大盘点，不据CI恢复环境或自动迁图。原生产快照00:18:33.301Z已过期且不续，runtime关闭、真实更新0；仅候选通过，不称实际S3/CloudFront已建或D2-6完成。文档HEAD不是新的运行源码CI。

### 以下为本次已完成的代码与CI范围（不重做）

[本次交付](aws-instance-release-persistence-plan.md#9-已批准的离线编码交付)：五资源CFN候选、原IAM两处精确追加及租户四环境值的纯派生/指纹已实现；新增13回归，相关本地193项192pass/1 Windows原包skip，lint/类型通过。原IAM/租户现场模板仍须新核对，不把纯函数当现场归属或实际输出证明。未修改后端、发布合同、原安装材料或临时工具；无生产读取/云或DB写/安装/恢复，runtime关闭、实际更新0。

当前只main提交推送并核对对应原无AWS CI（Linux/原生PG16），完成后结项，不自动补读/安装或恢复。没有新工作流或权限，原检查命令只加入本次测试；之后才按原方案准确另审必要事实/真实绑定，不续旧事实或下载/构建原包。

### 以下为本次编码的方案与批准范围（已执行，不重做）

[上传桶最小离线方案](aws-instance-release-persistence-plan.md) / [机器摘要](aws-instance-release-persistence-prepared-20261114.json)已完成，不是安装授权：原后端候选b9ca213已有S3写/删及URL能力，但无私有桶读取代理，/images仍本地。拟独立五资源图片栈（私有桶/策略、CloudFront/OAC/CORS），用默认CDN HTTPS域名，不改买家端、DNS/证书或后端代码，不重复构建。保留原TaskRoleArn/Express数据库绑定；原IAM所属声明只拟加准确图片写权限及带准确应用主体条件的boundary Allow，不扩权到其他共享消费者。旧图片来源/URL迁移单独列准确数据范围，不猜测或隐藏写入。

下一唯一动作是按该方案离线准备**五资源CFN候选、原IAM两处最小差异规格、四个存储环境值派生和必要回归**；不搭安装器/工作流或新阶段。当前方案/源码核对未调用AWS账号、生产配置/Secret/私钥或数据库，未扫描图片/下载原包；只有本地源码/已存去敏资料及公开规范。新云读取与实际桶/IAM/配置/迁移/身份安装/恢复仍另审，不改runtime或ImageUri-only发布合同、不绕过PERSISTENCE_NOT_READY。新事实和artifact原终点均不延长。

### 以下为角色补核与安装输入收口记录（已完成，不重读）

[最新结果与参数收口](aws-instance-release-activation.md#12-单角色补核完成安装输入按来源收口) / [单角色去敏回执](aws-instance-release-d2-6-role-supplement-20261114.json)。另准j段STS1/IAM5已成功，准确原租户CFN角色ID/信任/附件/边界/空inline及策略v10规范摘要均与正式基线一致；缺失策略事实已闭合，不再读取该角色。h原55次/原件与i的配置1/TLS READ ONLY1/SQL22结果复用，g/h/i停止记录不改；真实app原ZIP已验证、未登记或发布，新增身份/实例基准仍未安装。

下一只准备**原持久化门槛及必填UploadBucketArns的最小离线对齐方案**，复用既有S3能力，不扩产品功能或框架。原IAM模板要求现有上传桶，无默认，而租户模板仍local，不能伪填证据桶/旧ARN或把角色核对成功当全部安装参数已齐。新读取、桶/权限/迁移/配置和一次性安装仍各列准确范围另审，不混入ImageUri-only发布；不重复55次/ZIP/Neon。runtime关闭，安装/恢复/ECR/dispatch/云或DB写/真实更新均0；未查本轮数据库/ECS运行，不保证零费。事实终点2026-11-15T00:18:33.301Z＝温尼伯今天18:18:33.301 CST不延；artifact原截止11月15日19:07Z单列保留。

### 以下为本轮已执行的集中只读批准范围（不重跑）

用户现已明确批准本轮集中范围：既有GitHub连接GET最多8/准确run43630231572与artifact14128140862原ZIP下载一次（≤500MiB）/复用原解包与验证器；固定Source官方STS1＋AWS元数据55，仅原三栈/新四栈五Secret四角色及策略名称、相关OIDC/Key/桶/权限及固定Secret版本；配置读取1/验证TLS Neon READ ONLY连接1/SQL45，仅原结构/角色/保护、准确实例与版本绑定。新私有记录，失败即停不重试，必要投影/摘要与原包私有封存，不读PAT/PEM/Secret值或业务正文，不连Aurora/写云或DB/生成凭据/占执行槽/调度/恢复。准备事实从真实新读取起最多5小时，不续旧事实；实际安装/原件登记/发布仍另审。只执行本轮已准范围，不重跑历史脚本或重复构建。

### 以下为已完成的构建前置（不重做）

[按清单编码与最终证据](aws-instance-release-candidate-isolation-plan.md#准确ci最终结果隔离完成)已收尾。后端main b9ca2138738900afc23a6a2ddce141b37a1f0a31的[CI43630231573](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43630231573) success（322/14 Python/容器smoke），同源码[app候选43630231572](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43630231572)整个run success、唯一app job、OS HIGH0/CRITICAL0及候选保存成功。平台main 4dfb7cee3695be92e22f8a51f3702fdf0dd61dc8的[无AWS CI43630305302](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43630305302) success，Linux180/原生PG16九项均全过/skip0、lint/类型通过。[去敏机器回执](aws-instance-release-candidate-isolation-ci-20261114.json)。

该构建前置收尾时，checked-app artifact14128140862（到期2026-11-15T19:07:00Z）只核对元数据；其后已另批取得并验证原包，以上最新结果为准，目录/ECR仍未写入。新lifecycle手动工作流不曾调度，61项未改；两workflow执行步骤与原稿一致，production.ts/import-source.ts/runtime/发布workflow/旧双发布器保持，失败run及lifecycle来源继续拒绝。此隔离缺口完成，不再扩构建框架/工具链。

下一唯一动作是沿原D2-6准备新成功app候选的真实原件验证及既有启用清单，不重复构建/恢复环境或大盘点。必要ZIP/私密读取、目录及身份安装、恢复/实际发布仍须准确范围另审；当前未获执行许可。本轮AWS/生产配置/Secret/PAT/生产库/手动dispatch/安装/恢复/ECR0，runtime关闭、实际更新0；新构建不续旧AWS/Neon事实，文档收尾HEAD不冒充上述源码CI。

### 以下为本次已完成的实施范围（不重做）

用户已明确要求按清单编码并验证CI。本轮仅实施后端原app工作流裁剪、新独立手动lifecycle工作流、原两测试及平台原错误来源表的一条拒绝例，正常main提交推送/准确无AWS CI。原执行步骤/脚本/门槛、平台production.ts/import-source.ts和旧双发布器保持，不放宽失败run，不读PAT/.env/Secret或调用AWS/生产库，不手动dispatch lifecycle、ECR/安装/恢复/部署。保留用户.vscode文件；旧事实/失败原件不改，runtime关闭，真实更新仍0。按[已确认方案](aws-instance-release-candidate-isolation-plan.md)一次实现，不扩框架或工具链。

### 以下为已确认的离线方案记录（不重复准备）

用户同意继续“准备最小app/lifecycle构建隔离方案”；本轮仅本地只读及文档，不改工作流/运行合同，不主动调度CI或调用AWS。[精确方案](aws-instance-release-candidate-isolation-plan.md)：保留原backend-image-candidate.yml路径/名称只构建app，新lifecycle独立手动工作流，双方原安全/自检/回执门槛全保留。平台仍只接受准确原路径整个run success，production.ts/import-source.ts等运行代码不改；不放行旧失败run或增加来源白名单。

方案明确旧双镜像发布器不能消费新app-only run，保留其原同run双产物拒绝；D2单app晋升不依赖该旧入口，故不扩发布器/权限。后继仅拟改后端两工作流（新增一个）及原两测试、平台原错误来源测试加一例/文档，正常main提交和准确无AWS CI；新增lifecycle不在本轮调度、不修61项或工具链。当前仅方案收尾，编码尚未执行；AWS/生产读取/私密值/生产库/API/手动dispatch/安装/恢复/ECR0，runtime关闭、真实更新0、旧事实不续期。

### 以下为本次方案的前置排错结果（不重做）

后端main fe8273899d4251267666807cf965ce52970a13e9已推，仅app最终基础层digest及原两测试文件（10行增加/2行删除）。原报告ZIP/内层SHA已核对，两HIGH均zlib1g；官方同系列nonroot新digest的真实库和dpkg修复版本已核对。原扫描门槛/库存/工具版本、工作流及lifecycle源码保持。[准确CI43627155472](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43627155472) push/attempt1 success，320测试/14 Python/容器build与smoke成功；[候选43627155229](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43627155229)的app job全成功，OS HIGH0/CRITICAL0，并保存checked-app（到11月15日18:33:13Z）。[去敏证据](aws-instance-release-app-zlib-fix-ci-20261114.json)、[最小变更/来源](aws-instance-release-app-zlib-fix-20261114.md)。

整个候选run仍failure，因未改的lifecycle HIGH61；production.ts原合同要求整个run成功，当前app归档因此仍不可导入，不伪称已取得可发布版本。为定位此必要耦合，另仅核对同run准确lifecycle扫描ZIP/报告SHA并归并：四Kerberos包各14条共56、SQLite3、旧zlib2；前59条报告FixedVersion空，不等同于已证明整个生态无修复。没有裁剪功能、改生命周期工具链或放松合同。

本轮到此收尾。下一只建议另确认离线最小app/lifecycle构建隔离方案，使API版本更新只依赖自身严格检查而非数据库工具镜像；保留各自安全门槛，不默认新工作流/改导入合同或继续生命周期修复。若用户选择继续工具链方案，也先明确功能/兼容边界，不自行扩大。AWS/私密值/生产配置/生产库/手动dispatch/安装/恢复/ECR0，runtime关闭、真实更新0，旧事实不续。

### 以下为本次app排错的原范围（已完成，不重做）

用户要求继续排除错误。本轮只读取准确app扫描诊断原件、绑定原SHA/镜像后定位两个HIGH，并在有官方修复且不扩大运行/权限范围时做必要基础镜像/对应回归最小修改，正常main提交及准确无AWS CI。保持扫描门槛/库存与原失败，不新建框架、不读PAT/.env/Secret或调用AWS/恢复/部署；暂不扩lifecycle其余61项修复。若是共同基础镜像自然一并消除仅记录，不借此改生命周期工具链或放行其失败。原快照不续，实际更新仍0。

### 以下为三项依赖修复收尾（不重做）

后端main 11ec9bbdef4b76a2f7824afdd3d3fabcb505c8a9已推送，仅package.json/lock及一个隔离回归文件。body-parser2.4.0/follow-redirects1.16.3/multer2.5.0；补丁必需content-type/qs两锁项同改，无其他依赖或生产逻辑/工作流变化。新增8回归及相关20项/类型检查本地通过，原high audit退出0（0 high/critical，余1 moderate/4 low不扩修）。[准确Backend CI43625892859](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43625892859)原push/attempt1 completed/success，319测试/14 Python检查/容器构建与启动smoke成功；[去敏证据](aws-instance-release-backend-dependency-fix-ci-20261114.json)、[范围与回归说明](aws-instance-release-backend-dependency-fix-20261114.md)。用户.vscode文件保持未提交。

同源码[候选43625892768](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43625892768)已越过原依赖阻塞，两镜像build/隔离及运行自检成功，但OS门槛失败（app HIGH2、lifecycle HIGH61，均critical0），只保留两份扫描诊断，无checked-app归档。三项依赖修复任务完成，不把候选整体说成通过；不修改Dockerfile/忽略项/门槛或重跑，不扩生命周期镜像修复。当前只建议另审准确app扫描报告的最小只读诊断以确定两项OS阻塞，尚未批准下载ZIP或OS修复。本轮AWS/生产配置/Secret/PAT读取、生产库、手动dispatch/安装/恢复/ECR0，runtime关闭、D2-6实际更新0；旧事实不续期。

### 以下为本次三项修复的原批准范围（已完成，不重做）

用户已批准body-parser、follow-redirects、multer三项及必要回归。本轮只更新后端兼容范围内的依赖/锁文件、现有测试入口下的隔离回归与文档，正常main提交推送并核对其无AWS代码/候选CI；不降低audit门槛、不改业务逻辑/权限/部署流程，不读PAT/.env/Secret或连接生产数据库，不调用AWS/ECR/安装/恢复/dispatch，不Re-run旧失败。保留后端原用户未跟踪的.vscode/settings.json；不新建框架或分支。必要本地测试只使用合成输入/回环地址，不替用户重新业务验收。D2-6真实更新仍0，旧资源事实不续期。

### 以下为三项修复的批准前记录（不重复请求）

已批准构建只POST一次：[43624344472](https://github.com/veinyyxy/SpeedFeast_Backend_main/actions/runs/43624344472)，main a79ed89c…、原attempt1、工作流字节一致。app和lifecycle均在npm audit生产依赖门槛失败，尚未构建镜像/自检或保留候选；artifact为0。准确app日志显示9项（3 high/2 moderate/4 low），high为body-parser、follow-redirects、multer。未重跑、改代码/门槛/权限、发布ECR或部署；只保存去敏[构建停止回执](aws-instance-release-d2-6-backend-build-20261114.json)。当前唯一建议是另准后端这三项high及必要直接关联依赖/回归的最小修复，不执行npm audit fix --force、不新建框架或恢复收费环境；当前尚无该代码批准。原AWS/Neon快照已过18:00:57.231Z，不续期、不自动重新大盘点；D2-6实际更新仍0。

### 以下为本次构建及PAT验证的原批准记录（已结束，不重跑）

PAT只读验证已完成：一次文件读取/两次GitHub GET均成功，GitHub返回到期时间2027-02-12T16:04:56Z；最新成功main构建38803364109的artifact列表为空。仅证明两条读取端点可用，不声称独立证明了token全部权限/单仓范围；不再读取PAT。用户现另准一次既有backend-image-candidate.yml的main构建：用既有Git凭据仅进内存，最多30次GitHub GET核对main/工作流字节及准确run/步骤/产物，只在远端与已审本地工作流一致时POST一次，最多跟进35分钟。原app＋lifecycle矩阵保持，只使用app，不改源码或权限、不下载ZIP、不运行迁移，不AWS/ECR/部署/.env/Secret或重跑；失败即停。先查本地调度记录，ACK不明不重发。此项是D2-6真实来源前置，不扩构建框架，收费环境不恢复。原资源事实18:00:57.231Z到期后不再用于安装，不被新PAT/构建事实续期；实际Secret/IAM/SQL、版本登记、恢复和两次更新仍另批。

### 以下为已完成PAT验证的原批准记录（不重跑）

用户已报告PAT保存至建议私密文件、到期日2027-02-12；本地仅元数据核对93字节、非重解析点、Git忽略，ACL仅本人/Administrators/SYSTEM。用户另允一次文件内容读取（仅内存）和最多两次api.github.com认证GET，核对准确后端最新成功main及其artifact元数据/到期header（若有）。失败即停不重试，不下载ZIP/读.env或AWS Secret、不调用AWS/Neon、不写GitHub/Secret或构建/dispatch。到期日先记用户声明，不假定精确时刻或只读验证能证明全部token权限；旧资源事实仍18:00:57.231Z不延长。验证后才准备准确私密供给/安装审批，不借此授权写入。

c补核已完成准确IAM/DNS/3固定Secret版本/Source组及原CFN inline读取；首份模板验证因CLI传参失败停止，未重跑。用户另准后，d仅以本地file://引用执行两次ValidateTemplate，均通过，未再STS或重读资源。[两段去敏事实及原件SHA](aws-instance-release-d2-6-minimal-preflight-20261114.json)，[PAT供给说明与安装边界](aws-instance-release-activation.md#9-d2-6最小补核已完成等待pat安全供给不先恢复环境)。c/d原件全部保持；合计STS1/元数据操作14（13成功＋1本机失败）、所有生产私密/数据库/GitHub读取和云写/槽/安装/恢复/dispatch0，原18:00:57.231Z＝今天温尼伯12:00:57.231 CST事实终点不延长。

本地同长度参数已复现ENAMETOOLONG，d使用官方文件传输规避；原异常code/HTTP尝试数没有保存，不冒称已还原唯一提供者根因。两修正IAM草案当前SHA及CAPABILITY_NAMED_IAM已验证，但不等于安装参数/有效权限实测。Source是Administrators组/AdministratorAccess v1；DNS仍旧ALB目标，不是后端已恢复。三个引用版本均存在且AWSCURRENT，无Secret值或解密调用。

用户已选单后端仓库Actions只读fine-grained PAT；尚未创建/读取/写入Secret。下一唯一动作是用户自行保存到指定私密文件并仅报告路径/到期日，之后再准确批准私密供给与一次性安装。当前不调用补核脚本、重读Neon/大盘点、不生成假的安装SHA或恢复资源等token。真实版本/实例/持久化兼容和恢复/两次发布仍按原执行卡集中落实，不扩框架或业务测试。

### 以下为本轮已执行范围（不重跑）

用户现明确允许这一次最小补核，并选择backend单仓Actions只读fine-grained PAT供给方式。本轮仅新记录官方Source STS1/AWS元数据16，补准确DNS、3旧Secret固定版本元数据、Source组/原CFN inline、2修正模板ValidateTemplate；复用旧成功事实，18:00:57.231Z原终点保持。新配方对IAM/Route53明确使用各自正确全球签名区域，不改/重跑旧失败脚本。失败即停、不重试，不重读Neon/.env/GitHub或读Secret/PEM/HMAC，不生成/读取PAT，不写资源/安装/恢复/调度。token方式确认不等于已获创建、私密文件读取或Secret供给许可；实际安装仍待准确范围另审。

用户明确要求下一步执行D2-6两次真实更新。本轮回到既有执行卡的真实前置，不再扩代码：先复用已存成功事实，只请求STS1/AWS元数据16的未完成项补核（准确DNS、三个旧Secret固定版本、Source组/原CFN inline、两份修正模板验证）及backend单仓Actions只读token供给方式。提案尚待答复，不将这次目标指令当作新增IAM/Secret/SQL、目录/配置、恢复或dispatch的具体批准。旧只离线选择与所有旧读取/执行批准不自动重用，事实仍至18:00:57.231Z＝今天温尼伯12:00:57.231 CST。先集中备齐一次性启用和真实版本/实例绑定的准确材料，再另批执行；不启动环境等材料，不重开Web窗口或重做业务验收。

源码7c80b9817bb95d2607b9adbe96a7641a8cee7b01已推main，[准确无AWS CI43602498436](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43602498436) attempt1 completed/success；head/两job/步骤与日志匹配，Linux180及PG16原生9项全通过、fail0/skip0，lint/类型通过。[去敏验证回执](aws-instance-release-runtime-arn-fix-ci-20261114.json)。运行源码仅handoff两处/sampling一处分隔符，fixture两处字符串及3新回归；还原三处分隔符后的整文件恰等于旧源码，其他检查不变。

本轮AWS/Neon/生产配置/Secret/PEM/后端产物读取、权限/SQL安装、恢复/dispatch全部0，runtime仍false/environments={}。只完成D2-6开跑前代码阻塞，不是实际双更新已验收；当前收尾，不自动继续曾被选择“只离线”的补核或启动收费环境。唯一后继仍为原D2-6执行卡的真实身份/版本/实例绑定前置，必要新读取与安装须用户另准准确范围；不复用旧读取许可、旧事实或扩框架。后续文档HEAD不是新的运行源码CI。

### 以下为本次已完成的修复阶段记录（不重做）

用户已同意上轮提出的最小范围：仅改handoff.ts两处/sampling.ts一处Secret ARN分隔符及现有fixture/必要回归，正常main提交推送并核对准确无AWS CI。不改IAM/SQL/模板/工作流/运行配置，不新增框架或通用验证器；不读取生产/.env/Secret/PEM、不调用AWS/Neon/后端产物，不安装/恢复/dispatch。默认关闭及原账号/区域/固定版本/用户名/角色分离检查保持，错误旧斜杠拒绝，不兼容放行。旧事实/失败记录不改，不把原提议的STS1/元数据16当已获准；代码CI完成即收尾。下方为前置离线记录。

三处运行修改和两处合成fixture字符串已完成；新增3项现有测试，旧实现先复现拒绝、修正后本地180项为179pass/1 Windows ZIP skip，lint/全项目类型通过。错误输入的采样元数据/健康调用0，原默认关闭/版本/账号/区域/用户名/角色分离保持；只有原两文件三字符分隔符变化，无模板/SQL/权限/工作流改动。当前只main提交及准确无AWS CI验证，不追加生产读取或进入真实更新。

用户要求开始D2-6，随后对最小补核明确选择“本轮只离线准备”。当前仅复用仓库源码/已提交去敏回执，整理[原方案内D2-6执行卡](aws-instance-version-release-plan.md#d2-6-readiness)及一次性启用依赖；不运行所提STS1/元数据16，不读取.env/Secret/PEM/旧ZIP、不连接Neon/Aurora、不安装或恢复收费环境、不生成凭据/消费槽/dispatch。旧读取许可不延用，旧事实18:00:57.231Z不延长。只文档main提交，不为文档重复跑CI或创建新框架/入口。

离线发现运行代码handoff.ts两处、sampling.ts一处仍用`:secret/`，会拒绝真实`:secret:`引用；此前仅批准五处模板修复，没有改这三处。当前只记录其精确最小修复范围及对应现有fixture/回归需求，不擅自改运行代码。D2-6的真实双更新尚未开跑；须先闭合此处、一次性LOGIN/Secret/IAM/增量SQL、真实版本/实例种子和持久化兼容证明，才另审恢复与每次发布。业务测试仍由用户负责，GitHub environment仍本人批准，不重开Web短窗口。

离线执行卡已完成：复用原单审批job和启停工具，按“入口/一次性启用→两个合格版本及绑定→一次必要恢复→同代码两次新请求更新→结果回写/另审停费”推进。三个运行拒绝已用纯合成输入本地重现，mock调用0；没有运行代码或材料模板修改，没有生成执行SHA/新版本或请求。当前仅文档提交收尾；下一唯一建议是另准三处分隔符与既有fixture/回归的最小代码修复，不先补读或开收费窗口。

### 以下为已完成的前置修复收尾（不重做）

仅五参数修复源码501b7f128fddd7f529c19e5af003c95fb32b0900已推main，[准确无AWS CI43600705621](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43600705621) attempt1 completed/success；head/两job/步骤及原日志匹配，Linux177及PG16原生9项全过/fail0/skip0，lint/类型通过。[修复及验证回执](aws-instance-release-arn-pattern-fix-ci-20261114.json)。新增测试先复现旧拒绝，再证明五处之外整模板字节不变；旧/新SHA分别保留，SQL、策略Resources/Action/trust、运行代码/配置与工作流未改。

本轮AWS/Neon/生产配置/Secret/PEM/后端产物读取、安装/恢复/dispatch全部0，只有正常main提交/推送和该准确CI读取。旧预检/失败回执及事实原期限不变；修正稿未在线ValidateTemplate或安装，不能说真实发布已启用。当前到此结束，不自动补核、安装、停启数据库或运行D2-6；后继只按用户新明确范围处理剩余真实缺项，不重复大盘点或扩功能。后续纯文档提交不是新的已测运行源码。

### 以下为本次已完成的修复阶段记录（不再作为待执行项）

用户明确批准本轮只修两份IAM草案五个Secret ARN分隔符、对应必要测试及准确无AWS CI。本轮不修改Action/Resource/trust或运行代码，不新增框架/权限/工作流，不读取生产配置、AWS/Neon/后端产物，不安装/恢复/调度；仅正常main提交推送及该提交的无AWS CI run/job/log核验。同步当前材料指纹并保留旧指纹/事实/失败回执，不能把旧ValidateTemplate/CI说成修正稿实测；runtime保持关闭。完成后收尾，不自动进入补核或安装。下段“提请修复”为本次批准前记录。

五处已修，新增一项标准ARN正/反例与整模板还原旧SHA的回归；旧稿先复现失败，修正稿本地177项中176pass/1 Windows ZIP skip，lint/全项目类型通过。当前只提交main并核验准确无AWS CI的Linux177项及原生PG16结果，不改CI/运行代码，不生产读取/安装；旧事实/回执/指纹历史保持，当前索引显式保留previousSha256。

另批b官方STS诊断已返回准确IAM；随后累计STS1/AWS元数据63/GitHub GET12/配置1/验证TLS Neon READ ONLY连接1/SQL22，远端写/Secret值/PEM/HMAC/ZIP/新凭据/执行槽/恢复/dispatch全部0。主段读取完成，补核第一条GetHostedZone因SignatureDoesNotMatch停止，没有重试或继续使用剩余预算。原a和b全部原件保留，不重跑。成功事实至18:00:57.231Z（温尼伯11月14日12:00:57.231 CST），只部分可复用，不是完整安装预检或安装能力证明。[完整事实、缺项和唯一修复](aws-instance-release-activation.md#7-新诊断及集中核对的实际结果2026-11-14停止后只整理材料) / [去敏回执](aws-instance-release-activation-preflight-observed-20261114.json)。

新名称空位、Neon原OID/ACL/保护及空目录保持、本人GitHub门禁已确认；最新合格后端38803364109的artifact列表为空，不能仅用ECR冒充原ZIP。原两ALB缺失/准确旧服务MISSING，但两数据库现在available，不是仍stopped，本轮没有启动或查询其启动原因，可能持续计费，不在只读许可下自动停库。DNS/既有三个Secret版本独立元数据及Source组策略等补核未完成；不恢复环境来填缺项。

本地证明两IAM草案共五个Secret ARN AllowedPattern误写`:secret/`，真实格式`:secret:`；ValidateTemplate通过不验证实际参数值。**当前只建议另准两份草案五处分隔符、对应必要回归、指纹/文档与无AWS CI的最小代码修复**；尚未修改模板或获新代码批准，不扩权限Action/Resource、安装框架或生产读取。之后只另审未完成小范围，不重读整个AWS/Neon；token供给、新产物、实际安装/目录绑定/恢复和D2-6仍准确另审。runtime.json保持false/environments={}，无可执行安装SHA。

### 以下为本轮执行前及分段记录（已结束，不重放或据旧文字继续读取）

用户另允一次新记录官方STS去敏诊断及成功后的原未用范围。私有b于13:00:57.231Z—13:00:58.768Z仅一次STS提交成功返回准确IAM用户，未要求重复登录，a原件保持。当前可继续该b的AWS元数据75/GitHub GET12/配置1/TLS只读1/SQL45，不再提交STS；不读Secret/PEM/HMAC/ZIP/业务正文、不安装/恢复/调度。成功并不证明a失败的唯一根因或所有安装权限；后续结果统一记录。本次事实最晚18:00:57.231Z（温尼伯12:00:57.231 CST），原a不续期。

用户明确允许本轮集中只读范围：固定Source身份STS最多1＋AWS元数据75、GitHub GET12、现有.env.local读取1/验证TLS Neon READ ONLY连接1/含事务最多45查询。只绑定总启用材料中的现有布局/新名称/准确实例与release目录/保护元数据；不读Secret值/PEM/HMAC/ZIP或业务正文、不连Aurora、不生成凭据、不写资源/数据库、不占执行槽、恢复或dispatch。使用新私有记录，不重跑旧读取配方；身份失败/分页不完整/超预算停止，不擅自重试或追加许可。事实5小时从真实开始算，不给旧事实续期。本轮先一次官方STS核对，再继续其余已批范围，实际次数及结果完成后追加。

本次12:54:17.908Z—12:54:21.108Z在唯一官方STS CLI提交处停止：exit255、SOURCE_READ_FAILED、未返回可用身份；尚不能判定凭据过期、网络或具体提供者根因。STS提交1，AWS元数据/GitHub/配置/Neon/SQL/写/执行槽全部0；没有新的可用五小时快照，失败记录内的attempt时间上限不构成事实期限。[去敏停止回执](aws-instance-release-activation-preflight-stopped-20261114.json)。本地只核对了CLI可解析、无显式AWS配置/credential文件环境覆盖和无HTTP(S)_PROXY；不能用这些证明外网或登录正常。原私有a记录/原件保留，不修改或重跑。

当前唯一建议是另准一次新记录的官方STS去敏诊断，明确记录安全的错误类别/退出状态（必要网络执行权限），不先要求反复刷新；若身份准确，才继续原未使用的75 AWS元数据/12 GitHub/配置1/TLS只读1/SQL45。没有追加STS或新调用许可，当前不诊断、不重取凭据、不继续生产读取；更不生成安装SHA、安装或恢复资源。

用户要求开始下一步。本轮仅汇总已测D2-4/D2-5与原三身份材料，补publisher LOGIN、两Secret及角色/boundary的独立草案、集中对象/时序/缺项清单和必要隔离回归；不重放原schema/grants，不改旧身份原件，不新建安装器或扩业务/启停工具。先复用已存材料，真实新读取、密码/token生成或使用、SQL/IAM/Secret/目录安装、启用/恢复/发布均未授权；运行保持关闭。旧快照原期限不延长，缺失当前物理ID及Secret版本如实留空，不能凭历史ARN生成可执行安装SHA。材料与准确无AWS CI完成后，只请求一轮集中限定只读核对以绑定真实缺项，不自行恢复收费环境或循环盘点。

[集中启用材料](aws-instance-release-activation.md)与[七份指纹/缺项索引](../ops/releases/activation.prepared.json)已备：四CFN栈13项（5Secret/4角色/4策略）、增量SQL和四LOGIN两事务。原三身份材料原字节保持；新增publisher固定权限、LOGIN与两Secret草案，暂无实际token供给或Secret版本/当前物理ID。材料不等于可执行清单，executionAuthorized=false、安装SHA=null；停止状态只核对不恢复。本地176项中175pass/1 Windows ZIP skip，lint/类型通过；PG16原子子测试改为实际执行publisher草案，准确CI待核对。当前无生产读取/凭据/安装/启用，下一只按文档统一范围请求STS1＋AWS元数据75/GitHub GET12、配置1/TLS只读1/SQL45的集中准备，不默认获准或重用旧读取。

材料阶段收尾：源码375b0e20db3297b842d36ce5e61044f43814cf9c的[准确CI43596568223](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43596568223) attempt1 completed/success，head/两job/步骤及原生日志已核对；176回归、实际LinuxZIP和PG16的9测试全过/fail0/skip0，含非超级用户执行publisher LOGIN片段、重复密码事务拒绝且不建角色、真实LOGIN与权限关闭。[证据](aws-instance-release-activation-ci-20261114.json)。未在线ValidateTemplate或验证AWS权限，不把JSON/隔离库等同Neon/IAM实装。生产读取/密码与token生成/安装/恢复/dispatch0，旧材料及runtime保持；当前只请求前段统一范围的新只读许可，不重复实现或先开环境。

### 以下为同审批晋升代码/CI收尾记录

用户明确要求开始同审批自动晋升。本轮只复用既有构建原件校验、不可变目录、单一GitHub environment、CFN仅ImageUri更新和独立核验/回写，增加候选批准意图→同一受保护job发布准确app归档→回读ECR→窄目录确认→按原意图派生更新计划的接线与回归。不伪造审批前未知的registry digest，不调用旧两镜像发布工作流或增加第二个environment审批，不重建发布/恢复框架。默认仍关闭；正常main提交/无AWS CI允许，真实产物采集、跨仓库凭据、SQL/LOGIN/Secret/IAM安装、ECR写/工作流调度及部署/恢复均未获本条授权。需要的窄权限只交付独立草案，不改已安装SQL或原身份材料；不重做买卖家业务测试。

[同审批晋升接线与启用缺项](aws-instance-release-promotion.md)已编码：原三输入/唯一门禁不变，候选原件与基线意图先批准，真实ECR结果后派生计划，原期限不增长；S3条件审计/候选push槽、单app push、目录确认、原CFN/独立核验/CAS串联。新增7项离线回归，本地171中170pass/1 WindowsZIP skip，lint/类型通过；新增PG16子测试验证独立publisher真实LOGIN及意图窄准备函数。当前只正常main提交与准确无AWS CI核验；没有真实来源/配置/Secret/PEM读取、SQL/IAM安装、发布/调度或恢复。原runtime仍false、身份三材料未动，CI之后只收尾，不自动盘点/安装。

收尾完成：源码2659d7a9c4f1d6ba589f8e596ffef463ca457d1f的[准确CI43561305617](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43561305617) attempt1 completed/success，head/两job/步骤和日志一致；171回归/实际LinuxZIP及原生PG16的9项全过、fail0/skip0，lint/类型通过。[去敏证据](aws-instance-release-promotion-ci-20261113.json)。原43561098564的offline通过、native仅因测试漏导入异常类而失败，保留原记录，仅补导入后新push验证，未重跑旧run/槽。Docker/GitHub/ECR transport为注入响应，未实际推送；生产源读取/配置/SQL/Secret/IAM、dispatch、ECR写/恢复/部署均0，runtime仍false。当前代码/CI工作结束，不自动进入安装/读取；后继只在用户要求时集中准备真实候选准入及原三身份＋publisher/增量SQL的缺项，实际安装、发布和D2-6技术验收另审，不扩UI/旧工具或重新搭框架。

### 以下为上一轮真实来源入口代码与CI收尾记录

用户已明确要求先补齐真实证据接入＋可信版本登记；同审批自动晋升现在是明确后继需求，不再以“可选”名义跳过，但先完成本轮底座。本轮复用原产物验证/ECR回读/不可变INSERT，补固定GitHub真实GET/原ZIP下载、Source只读ECR、可执行的只读采集/受审登记入口和必要回归，不再只增加合同/通用框架。默认不开启、不调度/发布/恢复收费环境，不扩UI或旧启停工具。代码/main提交与无AWS CI先行；真实源数据采集已单独请求限定许可，未获准前不调用。数据库配置读取、临时owner授权、目录INSERT及独立核验须在实际材料绑定后按新准确SHA另批，不以本条实现指令授权写生产；不重放旧SHA或延长旧事实。

本轮用户对真实证据采集提案选择“先只完成代码与CI”：当前仅完善入口、合成来源回归与隔离PG验证，并正常提交/推送和核验准确无AWS CI。不获取GitHub源凭据、不调用Source/ECR或后端仓库产物API、不下载真实ZIP、不读取.env/PEM/Secret、不连接Neon或登记真实版本；不生成可执行生产批准或启动窗口。实际采集及随后目录登记仍各按新准确范围另审。

[具体入口与风险](aws-instance-release-import.md)已编写：单命令collect/prepare/register，原ZIP/不可变ECR真实读取适配、显式产品绑定、受审单行INSERT和独立连接核验。核验事务也含临时owner成员写，明确非纯只读；提交前关闭SET/INHERIT，未知不重试。新增8项回归，本地相关164项中163通过/1项Windows解包skip，lint/全项目类型通过；只待准确无AWS CI的LinuxZIP与非超级用户PG16结果，不把代码通过当真实采集或登记已完成。runtime/已安装SQL/身份材料未改。

收尾完成：源码b6ed643fc9a74a54a544d39162d11ab05619c5d1的[准确CI43558430448](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43558430448) attempt1 completed/success，两job/head/各步骤及日志匹配；164回归pass/skip0、原生PG16共8pass/fail0/skip0，真实Python ZIP与非超级用户目录事务/独立连接均通过。[去敏摘要](aws-instance-release-import-ci-20261113.json)。真实源凭据/后端元数据/产物下载、Source/ECR、生产配置/Neon/目录写、身份安装、发布/恢复/调度均0，runtime保持false。实际采集与产品绑定/登记未完成，不声称全部D2-5生产启用。当前按用户选择到此结束，只有用户后续另准真实采集范围才继续，不复用已过期事实、自动补读或启用；同审批自动晋升是底座之后明确的后继需求。

### 以下为上一轮离线交付记录，不等于真实接入已启用

用户明确要求开始D2-5。本轮仅复用已有后端构建/自检/发布接口，实现不可变候选版本到SoftwareRelease的来源绑定、受审晋升端口和必要离线回归；产品构建与实例配置分离，不复制固定sandbox材料、不重写构建器或另建部署引擎。先核实既有产物合同，不能把固定历史发布器改成任意命令入口。实际跨仓库凭据/权限、ECR晋升/云写、目录导入/数据库安装、启用runtime/派发和承载恢复都不在本次授权内；正常main提交与无AWS CI核验允许。D2-4代码已结项，LOGIN/Secret/IAM材料已备但尚未安装，不为D2-5重新盘点生产或延长旧事实。

核对原代码后选择原方案允许的已有ECR路线：[正常构建产物接入](aws-instance-release-production.md)实现成功构建/原ZIP及四文件/receipt/OS扫描→产品候选→原始ECR manifest/config回读→管理员不可变目录INSERT，再复用原ImageUri计划。旧后端发布器仍固定两镜像及独立审批，未将它泛化或接成同审批晋升；上段“晋升端口”在本轮收缩为已发布结果验证，同轮晋升仍未实现且不是已有ECR路径的必经步骤。新模块不加载生产凭据、不增加SQL对象/运行角色DML，不改部署job或启用；当前只回归/准确CI收尾，不进入生产采集/导入或D2-6。

本地相关156项中155通过/1个真实Python解包在Windows明确skip，定向lint和全项目类型通过。既有无AWS CI增加Linux原ZIP实测和PG16管理员不可变目录登记子测试，尚须准确源码run证明；不以skip/内存模型代替。旧已安装SQL/身份材料、runtime和部署job未改，生产读取/写入/镜像发布/目录导入0。当前只正常main提交及准确CI核验，之后本轮收尾；后继启用依赖、真实版本来源/导入和恢复/技术更新仍另审。

收尾已完成：源码5f697ff3e7ee85a7033ecc198021c109105493b3的[准确CI43547953988](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43547953988) attempt1 completed/success，head/两job/步骤匹配；156离线全过/skip0（含真实Python ZIP处理），原生PG16日志8pass/fail0/skip0（含不可变目录导入）。[去敏摘要](aws-instance-release-production-ci-20261113.json)。这是合成来源/registry响应＋真实隔离文件/PG验证，不是实际后端下载、ECR回读或Neon导入；生产读写/凭据安装/恢复/部署0、runtime关闭。package变更自动触发其他原有无AWS push候选CI，未改其权限或扩修，不能说所有镜像候选CI都未触发；未主动调度后端镜像/ECR发布或AWS部署。本轮到此结束，已有ECR路线离线交付不等于全部D2-5生产启用。唯一后继是用户需要继续实际路径时，另审集中准备必要身份/目录写权限和真实版本来源/导入，再按原D2-6受审恢复与技术更新；不为可选同轮晋升另开框架或自动补读过期事实。

### 以下为已收尾的身份材料与旧安装记录，非本轮执行许可

用户明确要求本轮仅准备剩余LOGIN、Secret、IAM精确材料，实际安装另审。D2-4单审批工作流及离线代码交付已结项；下述空结构/NOLOGIN实际安装属于另批的一次性启用依赖，不继续算作D2-4功能编码。当前只复用已保存事实及源码，编制三窄LOGIN的SQL、Secret/角色/boundary/trust模板与准确缺项、安装顺序/风险和离线回归；不读取.env/Secret/PEM、不连接生产数据库、不调用AWS或GitHub部署/配置API（只允许常规无AWS CI的准确run/job/log只读核验），不生成生产密码/消费安装槽/应用模板，不启用runtime或调度。不扩D2-5、UI、恢复框架或新工作流；旧事实过期也不自动补读，不把未来生成的Secret ARN/VersionId写成既有事实。

已交付[剩余身份材料](aws-instance-release-identity-installation.md)及[文件指纹/真实缺项](../ops/releases/identity-installation.prepared.json)：三个LOGIN的单一事务片段，三Secret CFN模板，三IAM角色＋三独立托管策略模板（每份同时作身份授权/boundary，无另三inline）。范围/顺序和跨服务失败/NoEcho/PUBLIC/宽只读风险均列明；Secret ARN/VersionId/Key及资源allowlist未绑定，executionAuthorized=false，无可执行安装SHA。新增5项静态材料回归，相关142本地通过、lint/类型通过；原生LOGIN测试只加入既有隔离PG16 CI，本地skip，不把静态检查说成真实认证通过。当前只正常main提交、核对准确无AWS CI和文档收尾；不执行身份安装或请求新的生产读取。

本轮收尾完成：源码407ddab2f2a3c780acf21ac503204545d57b3d3f的[准确CI43540624913](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43540624913) attempt1 completed/success，head SHA/两job/步骤已匹配；142离线及lint/类型通过，原生PG16日志7pass/fail0/skip0，含三真实LOGIN认证。[去敏证据摘要](aws-instance-release-identity-materials-ci-20261113.json)。此证明只针对临时CI库，不是Neon或AWS安装证明；本轮生产读取/写入/密码生成0、runtime关闭、旧原件保持。当前到此停止，不新开读取/安装窗口；唯一后继是用户需要实际执行时另审集中最小核对并将缺项绑定成准确外层安装清单，不扩大D2-4或自动续事实。

用户明确确认a79ea11b…及完整范围/风险后，本轮于2026-11-14T00:52:42.954Z—00:52:47.734Z（温尼伯11月13日18:52）唯一执行：已有schema独立核验通过，00:52:45.761Z取得原grants事务COMMIT ACK，再由另一READ ONLY连接完成最终核验。状态SCHEMA_NOLOGIN_INSTALLATION_INDEPENDENTLY_VERIFIED；实际配置1/TLS2/SQL44/DDL1/ACK1，AWS/GitHub/Secret值/私钥/调度0。没有重建schema/表/函数，只新增三NOLOGIN。[完成摘要与原件SHA](aws-instance-release-schema-install-completed-20261113.json)。本轮此前的安全拒绝没有启动命令或消费槽，不算一次数据库调用。

三表仍为零字节普通heap且无继承，原schema/三表/九函数OID和函数体/owner/SECURITY DEFINER/search_path不变；四NOLOGIN及准确ACL通过，PUBLIC无函数执行权，三操作角色无表/列DML或owner成员，有效安装者SET/INHERIT均关闭，原旧目录逐项保持。安装者创建者ADMIN管理能力仍在，不把本次说成已消除管理员权。两个旧attempt及本次attempt/原件全部保留，不重放已消费a79…或再运行其check-local。本轮仅本地核对已保存回执和文档收尾，不再读取生产。

此完成仅是D2-4控制库空结构及NOLOGIN授权，不是日常发布已启用。runtime仍false/environments={}；没有LOGIN/密码/Secret/IAM、实例/版本种子、工作流派发或收费环境恢复。唯一后继是沿[同一总安装差异表](aws-instance-release-workflow.md#schema-install-review)，复用已存事实本地准备三个窄LOGIN/固定Secret和三类IAM的精确材料；不新增框架/分支或进入D2-5。新读取/安装仍另审，原事实02:10:40.091Z不延长，过期材料不能直接执行。本轮至此收尾，不自动安装后继对象。

### 以下为本次剩余授权的执行前准备，已完成且不得重放

用户批准2a0cd179…后，于22:39:02.337Z唯一调用；schema事务在22:39:04.967Z收到COMMIT ACK，随后独立核验在成员数组校验处停止，22:39:06.818Z结束。实际配置1/TLS2/SQL38/DDL1/ACK1，AWS/GitHub/Secret值/私钥/调度0。新schema、三表九函数及owner已有提交记录，三操作角色及grants事务未提交；完整独立核验和空heap证明尚未完成，不能声称安装成功。[部分提交回执与原件SHA](aws-instance-release-schema-partial-20261113.json)。两份旧attempt已消费且原字节保持，不重放任一旧命令或重建schema。

仅本地重现并修正私有元数据配方：pg将name[]空值返回为字符串"{}"，原length===0会误拒；只将ARRAY内rolname转text，零父角色/有效SET与INHERIT关闭等检查保持。已存两条显式owner成员的SET/INHERIT都false，但原有效权限查询结果未保存，不能据此排除其他线上差异。空/非空数组及额外权限拒绝回归通过，新配方仅grants一次提交、本地校验通过；本轮新增配置/连接/SQL均0，无运行SQL或工作流修改。

唯一下一动作是批准[仅剩余授权清单](aws-instance-release-grants-install-review.json) SHA `a79ea11bac284f2d949ca15ac22dca214b228aa528787a5f1928db6b9ecb2e0b`及[完整风险/顺序](aws-instance-release-workflow.md#grants-install-continuation)：新连接先独立证明已提交schema的准确OID/函数体/ACL/空heap与旧目录，再只提交原grants.draft.sql一次，最后另一只读连接核验。最多配置1/TLS2/SQL50/DDL1，仅新增三NOLOGIN；不重建schema/表/函数，不LOGIN/Secret/IAM/AWS/启用runtime或派发，不失败补齐/重试/down。新attempt9ce8f77a…未消费，当前无新连接许可；不需要Source刷新。最晚开始仍2026-11-14T02:00:40.091Z＝温尼伯11月13日20:00:40.091 CST，原终点02:10:40.091Z不延长。

### 以下为旧两次尝试的准备沿革，非当前执行许可

本次已批准9dfad976…于2026-11-13T22:23:32.751Z—22:23:33.842Z唯一调用，在CONFIG/连接握手以POSTGRES_08P01停止。实际配置1/连接1、SQL0/DDL0/COMMIT0、AWS/GitHub/Secret值/私钥/调度0；没有提交建库/建表/角色语句，也没有取得新目录快照。[停止摘要与原件SHA](aws-instance-release-schema-install-stopped-20261113.json)。原attempt已消费，原manifest/execute/result及原事实原字节保持，不重放原SHA/原命令，不需要AWS Source刷新；原错误正文未保存，不能认定唯一提供者原因或把此错误说成SQL安装失败。

本地仅对照成功reader与本次客户端配置：新增了启动时default_transaction_read_only/statement_timeout/lock_timeout options，尚未在线证明其为唯一原因。已只在新的私有配方中改为既有URL＋验证TLS、取消startup options；preflight/独立检查仍用明确READ ONLY事务和原SET LOCAL，写前要求既有default_transaction_read_only=off，不改全局/角色设置。原两份SQL、九函数、权限、全部上限和原终点均不改；DDL保持准确文件，只用客户端响应超时，不能将超时当服务端取消/回滚证明。去敏错误只保存SQLSTATE及白名单分类，不保存原文。

已本地备新[续接清单](aws-instance-release-schema-install-continuation-review.json)，新批准SHA `2a0cd1794b6437de66fb44ad2549b70d72a3c8546aaad483cc56bdf8f2ab9217`，绑定原0SQL/0DDL回执及新调用文件SHA；独立attempt5162f4e3…尚未消费，只在新明确批准后允许这一次尝试。每轮仍配置1/TLS3/SQL90/DDL批次2，合计原失败保守配置2/TLS4/SQL90/DDL2，AWS/GitHub等始终0；不借旧剩余额度或新记录自动续跑。新连接方式仅离线对象构造/源码差异/字节校验通过，没有新生产连接。唯一下一动作只等这个新SHA与[完整接续风险](aws-instance-release-workflow.md#schema-install-continuation)确认，当前不重读/写生产或追加功能。原最晚开始02:00:40.091Z、原终点02:10:40.091Z不延长。下段已批准9df…为旧执行前记录，不再等待或使用该批准。

用户已对准确SHA9dfad976…及完整风险回复“确认”。本轮只执行该新清单一次：原两份727affe SQL，各自身BEGIN/COMMIT；配置最多1、TLS连接3、客户端SQL90，AWS/STS/GitHub/Secret值/私钥/调度0。已完成本地SHA/两批SQL/11条原目录SELECT/九函数体解析、runtime关闭及新attempt缺失检查，尚未读取配置或消费attempt。独立空表核验使用准确三张普通heap的零字节存储且无继承关系证明无存储行，不为安装者补SELECT权限；安装后SET/INHERIT仍必须关闭。失败/未知停止后续写，保留原件，不重发、重放读取或自动down；执行与实际结果在本次完成后追加，不把本段当已成功。

离线材料已完成：[机器清单](aws-instance-release-schema-install-review.json)，批准SHA为`9dfad9765217b835d95708ef5358b48d3c3d0008bf0bff2b687f0b589479b9cb`（SHA256/规范JSON，不是文件换行字节SHA）。固定727affe两份已测SQL、原真实回执/目录摘要、两事务/1schema/3表/9函数/4NOLOGIN及完整停止规则/风险；配置读1、TLS连接3、客户端SQL提交90（含两份多语句DDL批次），AWS/STS/GitHub/Secret值/私钥/调度0。没有LOGIN/密码或实例/版本种子，不启用runtime、安装云权限或恢复资源。原artifact/九签名/四角色/窗口及361条本地链接核对通过，SQL/运行代码未改，执行槽未消费；本轮没有新生产读取/写入，只正常main文档提交。

唯一下一动作是用户对该SHA和[完整风险](aws-instance-release-workflow.md#schema-install-review)的新确认，再按两事务及独立只读核验执行；尚未授权执行或应用SQL。最晚开始2026-11-14T02:00:40.091Z＝温尼伯11月13日20:00:40.091 CST，核验终点仍原02:10:40.091Z，不续事实或开新资源TTL。过期不重放/重计，确有必要才另审补读；不在等待期间追加功能或盘点。下段为本轮准备范围，后续LOGIN/Secret/IAM仍按同一总安装差异表另审。

用户要求下一步。本轮只复用已存读取结果、727affe源码/准确CI及原两份SQL，准备[精确安装范围与完整风险](aws-instance-release-workflow.md#schema-install-review)及机器清单；不重读生产或实现新的安装框架。实际可绑定到已测字节的本次执行范围限定为两个独立DDL事务：新deployment_release schema、三表九函数、owner及三操作NOLOGIN角色。三LOGIN/密码、三个Secret、三类IAM/boundary/OIDC最终材料尚未完成，列入同一安装差异表但明确不在本次执行批准内，不用候选名代替已审模板或悄悄扩大权限。当前仅准备，不应用SQL、不创建收费资源、不启用runtime/派发或恢复环境；实际两事务仍按本轮新SHA另批，原事实02:10:40.091Z截止不变。

最小修正已完成并推送main，源码`727affe9b5736e3c52f744cde92d14c29a14af52`的[准确无AWS CI43513493163](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43513493163) attempt1 completed/success，head SHA已匹配。137项本地及CI offline回归、lint/全项目类型通过；原临时PG16中非超级用户真实登录安装、临时owner SET关闭、原ACL/双连接锁/CAS及失败围栏共6测试通过、skip0。三表/九函数正文及运行角色原授权未改，没有新增工作流或依赖。不是Neon18实装或生产身份已验证的证明。

本轮额外生产读取/数据库或AWS写入/调度/恢复均0，runtime保持false。安装者原ADMIN管理能力保留，SET/INHERIT关闭，不将创建者管理员身份误说成日常窄身份。下一仅复用已封存事实与新源码/CI，在本地准备准确一次性安装对象、SQL/成员/Secret/IAM差异与完整风险；不重跑只读脚本、不新增盘点或提前安装/恢复。原快照仅至2026-11-14T02:10:40.091Z，不因CI或文档结案延长；不足/缺事实时如实标缺口，必要新读取仍另审。本轮到此收尾，不自动进入D2-5或部署。

用户已明确同意上轮建议。本轮仅修改原schema/grants两份草案的安装者新owner授权/切换/收尾，以及既有SQL合同和隔离PG CI回归；不改九函数、三表、运行角色能力或全局PG设置，不新增安装器/框架/探针，不读取生产/.env/Secret或调用AWS，不实际安装或恢复环境。使用独立CI登录安装者（CREATEROLE但非SUPERUSER、owner SET/INHERIT初态false）验证两份原草案，不以超级用户代执行；原实际读取和快照截止保持，代码/文档正常main提交推送。下面“建议批准”已获本条同意，不重复征求同一代码范围。

用户明确允许上轮集中读取后，本轮于21:10:40.091Z—21:14:08.892Z完成：STS1/AWS元数据29/GitHub GET10、配置读取1/验证TLS Neon只读连接1/含事务控制16查询；全部远端写、Secret值/PEM/业务行读取、执行槽和dispatch为0。新角色/boundary/Secret名称、deployment_release schema及7个数据库角色均未占用；证据桶版本化/加密/公共保护及本人GitHub门禁已核对。固定源码CI仍成功、Instance API release运行数0，runtime保持false；没有读取承载状态或恢复收费环境。[集中事实、原件摘要及唯一最小缺口](aws-instance-release-workflow.md#installation-readonly-result)。

实际Neon为18.7，安装者neondb_owner有CREATEROLE/CREATE schema但非超级用户，同类既有自建角色对安装者仅ADMIN=true、SET/INHERIT=false。原草案未显式取得新owner的SET资格即CREATE SCHEMA AUTHORIZATION/SET ROLE，grants事务也未切owner；隔离CI以超级用户执行，不能证明这段能在当前安装身份下成功。本轮没有尝试CREATE/SET或证明新角色必然失败，也未读取createrole_self_grant；这是需消除的安装前提缺口，不是线上安装失败。尚不生成可执行安装SHA、不改SQL或扩大读取。

下一只建议用户批准最小代码范围：补齐原两份草案对新owner的显式授权/切换顺序与收尾，使用既有隔离PG CI增加非超级用户CREATEROLE、无SET/INHERIT初态的回归；不改变九函数/运行角色能力、旧保护或全局PG设置，不新建框架/探针、不读生产或安装。完成后复用本轮未过期事实准备精确安装清单；五小时仅到2026-11-14T02:10:40.091Z（温尼伯11月13日20:10:40.091 CST），不重计原时刻或自动补读。下方“待读取批准”为本轮执行前记录，不重复核对或重跑私有脚本。

### 本轮集中核对前的范围（已完成，不重放）

用户要求开始下一步。本轮先从已交付源码整理[一次性安装对象及集中只读核对提案](aws-instance-release-workflow.md#installation-preflight)，只改文档；尚无新生产读取或安装许可。下一只请求一轮STS1/AWS元数据40/GitHub GET12、现有.env.local读取1/验证TLS Neon只读连接1/含事务控制最多30查询：核对安装者与schema/角色/旧保护目录、现有worker/CFN身份及拟用名称、证据桶/OIDC和本人environment门禁。不读取业务行、Secret值/PEM/HMAC，不查询承载健康或启动收费环境，不写数据库/AWS/GitHub、不消费执行槽或调度。通过后据真实事实准备精确安装SHA；当前离线对象表/文件指纹不是执行批准，不能直接启用runtime或跳入D2-5。后继安装与实例/版本导入、恢复和实际更新仍按准确范围另审。

用户要求开始D2-4。本轮只实现普通实例/版本入口、准确run/源码/计划摘要绑定、唯一受保护部署job、生产元数据采样接线及单独verifier子进程；复用D2-3闭环。默认配置关闭，新增工作流仅发布不调度；不在既有控制库安装schema/LOGIN，不创建Secret/IAM/OIDC或修改GitHub审批设置，不读取生产凭据/调用AWS或恢复环境，不构建/晋升镜像，不扩临时工具。合成/内存SDK/子进程回归及常规无AWS CI后正常main提交推送。实际启用前须另审精确资源、固定Secret与权限及人工门禁布局，不能把工作流文件视为安装/部署授权。

已实现单一environment job、真实review history GET/人类ID校验、OIDC/run/workflow_ref/源码绑定、元数据CLI白名单、固定控制Secret/窄数据库身份和清除执行/OIDC/GitHub凭据的真实子进程接线。默认runtime.json关闭、无真实部署派发；新增14项及相关137项本地通过，lint/类型检查收尾。普通无AWS CI新增临时PostgreSQL16服务测试草案DDL/ACL/双连接锁/CAS，不连接现有数据库、不需要本地Docker；当前本地该测试skip，只有准确CI运行后才能认定原生验证通过。[D2-4接口与安装边界](aws-instance-release-workflow.md)。本轮不启用；后继唯一方向是另审最小只读核实并准备一次性精确安装清单，不直接启动环境或扩镜像生产支线。

源码68a3b603…已推送；准确无AWS CI43498845469的offline回归/lint/类型成功，临时PG测试在草案DDL解析时报42601（record_operation的IF条件内CASE缺少括号）。原run保留失败，不Re-run；仅对该一处补括号，137回归仍通过，提交新源码自动验证。没有在现有库安装、没有云调用/真实槽消费。当前仍是本阶段CI收尾，不扩其他功能或越过关闭配置。

收尾完成：修正源码fa2c97ed92515831cb51e5a7985ddcb36468bf5a已推送main，[准确CI43501418601](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43501418601) attempt1 completed/success，head SHA匹配。offline回归/lint/类型成功；临时PG16真实DDL/ACL/两连接锁/CAS/回滚与失败围栏共5测试通过、skip0。此证明仅针对隔离CI服务，不证明目标Neon安装者/LOGIN权限或AWS实际身份已启用。runtime.json保持disabled，未调度Instance API release，无生产Secret/SQL/AWS调用。本轮结束；下一唯一继续点是另审最小只读核实现有控制库/权限/Secret/GitHub门禁后，准备一次性精确安装清单，不自动安装、恢复或进入D2-5。

### D2-3已完成记录

用户明确批准D2-3：复用D2-1计划/D2-2状态及CFN/证据端口，串联准确请求领取、仅ImageUri更新、独立事实重读/技术核验和结果回写；补齐NO_CHANGE、拒绝、失败回滚及提交不明分支。仅编码、SQL草案必要增补与合成/真实SDK内存回归，不创建新worker/UI/恢复框架，不构建或晋升镜像，不进入D2-4工作流。本轮不读取生产配置/Secret/PEM或调用AWS，不应用SQL/安装权限，不恢复收费环境，不重复买卖家业务测试；代码/文档正常main提交推送。后继实际身份隔离接线/安装/部署仍另审。

已完成update/inspection及原仓库/适配必要增补，持久意图先于云调用、准确CS参数/模板审查、源状态复核、独立证明先于CAS；失败不推进新版本、不重发。三表草案增至九函数，仍未安装。新增18项整轮回归，连同原计划/状态/基线123项本地通过，lint/类型通过；普通无AWS CI随main推送运行，无environment/id-token/Secret，不是部署工作流。当前只收尾，不进入D2-4或恢复环境。[D2-3交付及限制](aws-instance-version-release-plan.md#d2-3-delivered)：真实资源采样器/新进程凭据隔离尚未生产接线，原生PG行锁/ACL仍未验证，不能将SDK内存模拟或CI说成实际部署成功。

收尾已核对：源码0ec8acbd7d704c360aefe7db5bc5020e975a3f1e已推送main，[准确无AWS CI43489154147](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43489154147) attempt1 completed/success，head SHA匹配且回归/lint/类型各步成功。本轮不继续D2-4、不读取生产或启动环境；未来用户要求下一阶段时，唯一继续点是单审批工作流及必要正式采样/隔离运行接线的离线实现，实际安装/权限/元数据读取/部署仍另审。

### D2-2已完成记录

用户已要求进入D2-2。本轮仅实现独立release三表/窄函数及授权草案、请求原子领取/CAS与提交不明锁定、注入式CFN/证据适配和离线回归；不实现D2-3执行编排，不新建worker/UI/通用恢复框架，不修改旧账本或临时节费工具。草案放在非自动迁移目录，不应用SQL、不安装角色或权限、不读取生产配置/私钥/Secret、不调用AWS或恢复收费环境。正常main提交推送；本地/内存SDK测试不等于数据库权限或实际部署验证。D2-1下述已完成记录保留追溯。

已交付repository/adapters两个模块及[三表/七函数/窄授权草案](../ops/releases/README.md)，请求等待不占执行锁，领取及意图一次性，提交不明保留占用；仅独立验收证据可驱动最终CAS。CFN正常回滚/不改角色或漂移模式，证据条件写与固定版本SHA；没有整轮执行器。新增17项合同模型/SDK内存测试，连同原计划/基线共105通过，定向lint/全项目类型检查通过，新测试并入既有npm test；不新建工作流/依赖。原生PG语法、双连接行锁及ACL仍须安装前在隔离库验证，不能把模型测试说成已验证真实数据库。[D2-2交付与复验](aws-instance-version-release-plan.md#d2-2-delivered)。本轮至此收尾，后续用户要求继续时只进入D2-3离线执行闭环；当前不安装、不读取生产、不启动收费环境。

### D2-1已完成记录

用户明确批准D2-1，并要求不扩支线、不过度防守编程。本轮仅两个release模块和既有部署计划测试：类型合同、确定性ImageUri计划/摘要及必要业务拒绝分支；复用现有hash工具，不新建通用验证器/状态机/执行框架。不增加数据库/SQL/队列/工作流/IAM/配置或临时启停逻辑，不读生产凭据/私有状态、不调用AWS或执行业务验收。编码回归后正常main提交推送；有效计划也只是离线草案，不能触发部署，后续状态/执行适配另阶段推进。

已实现[`contract.ts`](../lib/deployments/releases/contract.ts)及[`planning.ts`](../lib/deployments/releases/planning.ts)，只接收类型化目录/绑定/观察数据，输出PLANNED/NO_CHANGE/阻断结果，统一executionAuthorized=false/requiresLivePreflight=true。计划只改ImageUri，其余参数UsePreviousValue；固定实例/源目标版本/配置及CAS revision/兼容状态/原观察五小时期限与确定性SHA，保留TaskDefinition正常替换语义。不含网络/文件/数据库/执行端口，生产权威来源与真实验证仍未接线。

既有deployment-plan测试加入16项必要回归，部署计划共20项及基线68项合计88通过，定向lint/全项目类型检查通过；无新增测试框架、工作流、package脚本或数据库对象。[方案内阶段1交付说明](aws-instance-version-release-plan.md#d2-1-delivered)。本轮不继续D2-2、不恢复环境/改门禁或用合成输入冒充线上状态，保持收费环境停止。

用户明确要求先写第二个主线缺口的详细方案。本轮只核对仓库源码、已存成功记录和官方公开文档，形成可复用发布流程的范围、数据合同、一次GitHub人工门禁设计、CFN更新/技术核验/回写/失败处置及分步验收方案；不实现运行代码、不调用AWS/GitHub部署API、不读生产配置/Secret/PEM或数据库，不启动收费环境、不重复买卖家业务验收，不扩临时节费工具。新方案仅是待审设计，不自动修改既有冻结工作流、批准规则、数据库或IAM；后续编码与安装/部署分别按明确范围推进。

[详细方案已编写](aws-instance-version-release-plan.md)：第一版是运行中已初始化租户的tenant_api镜像更新，先已有ECR版本，再正常候选产物晋升；一处受保护job覆盖准确更新/独立技术核验/回写，不改旧工作流门禁。包含版本与客户模板分离、独立三表建议、CAS/提交不明处理、停用态零写阻断、图片持久化/无迁移硬门槛、费用/权限/安装边界和D2-1至D2-6验收标准。当前仅文档完成，不等于功能已实现；若用户接受方向，下一唯一建议只实现D2-1合同/纯计划器/无AWS回归。正式编码未在本轮开始，云保持停止，恢复另审。

用户确认d9d0cf7f…后，14:29:24.394Z—14:39:47.717Z同根新attempt完成reuse-tenant-drain/tenant-idle/platform-idle/cell-idle：首次Execute原准确CS，另外Create3/总Execute4、停库0/其他云写0，合计7写，无重试/回滚/补齐。原CFN所属两ALB、两个服务及关联监听器/规则、平台DNS由所属栈移除，保留三栈及平台7/Cell12/租户3项原物理资源；没有直接写ELB/ECS或DeleteStack/删库/改IAM/镜像/Secret/业务。

14:40:43.412Z—14:41:17.310Z另一进程独立核验STOPPED：两个原ALB准确ARN均LoadBalancerNotFound，原两ECS服务INACTIVE且desired/running/pending均0，准确两库stopped，保留资源物理ID/角色/标签/参数匹配。执行＋独立核验总读取142（STS3/元数据139）、写7，均在新外层预算内。秘密值/PEM/.env/SQL0，没有新增到期/自动启停或费用守护。[成功回执](../ops/temporary-idle/stop-continuation-execution-20261113.json)。

14:42:02.100Z只按已批准成功条件本地结案：原root journal字节归档，旧plan/attempt等五个非root-journal文件保持原字节、旧失败仍NEEDS_INSPECTION/已消费；追加不可改写结案引用，根completedPlanId指向新390534a1…/stopped，pending=null。14:42:40.310Z另一进程仅本地回读新plan/attempt SHA、三新journal STOPPED、旧失败/归档原字节、结案摘要及无锁通过。没有将旧失败冒改成功、换根或复位attempt。

本轮至此结束，不再读取/写入云或自动恢复。动态平台/API已停用，静态买家站、数据库/数据、网络、镜像/日志等保留，可按受审模板恢复（重建物理ID会变）。RDS停止仍有存储/备份费且约7天可能原生自动启动，其他持久资源仍收费，不保证全账号零费。用户要求恢复时，再以本新成功周期为原工具基线准备准确start/IAM新ARN审查；当前持久配置仍disabled、恢复review=false，不提前启动或扩工具。

### 以下为本次执行前授权与准备记录

用户已确认接续外层d9d0cf7f…及完整范围/风险，包含成功独立验证后的本地结案。本轮只执行该一次编排：先新鲜复核并首次Execute原准确CS，后续至多Create3/总Execute4/停库2/总写9/读1561，旧18:30:41.674Z截止不变。旧失败/attempt/pending保留，只有成功独立回读后才按清单推进新成功指针并结案；未知/失败停下，不自动重试/补齐/清理，不扩CLI/权限或读秘密值/SQL。

用户要求调用停费工具后，已明确批准本轮STS最多1＋原白名单元数据40，仅核对原资源、准确未执行CS及工具记录，保留旧失败/pending并生成新接续SHA；不写AWS、不重试旧命令。仅准备同一停用的受审一次性编排，复用既有导出校验/CFN编排，不扩CLI/框架/权限，不生成可绕过旧pending的新状态根。原8045fffc…及attempt仍不可重放/复位；现存CS如仍从未执行，未来须新审批才允许首次Execute，剩余阶段也须绑定新材料。准备或核验失败即保留记录停止，不自动补齐或重试。

14:16:37.485Z—14:17:24.924Z新核对通过，实际STS1/元数据34，AWS写/秘密值/SQL/执行槽消费0；两ALB active、两ECS0/0/0、两库stopped。原三栈UUID/模板/角色/参数/物理绑定/更新时间/服务/DNS仍匹配，三栈完整单页仅原租户准确CS AVAILABLE；准确CS的ID、标签、参数、候选模板及原Create输入摘要均通过修复后的合同。旧root/plan/attempt六文件原字节保持，pending仍为4f1edc31…，没有再次本地结案或换根。

新接续外层SHA `d9d0cf7f3c2a5bde1940bfcaf5faa51fec22e72f17c9b22f0e1617bd1dc5fb41`，绑定同根新plan390534a1…/已验证27b7a02闭包、原准确CS和剩余三阶段；14:18:14.112Z另一进程独立本地回读通过。批准对象是外层manifest，不是内层plan SHA527f8ef6…或公开摘要文件SHA。[准确摘要](../ops/temporary-idle/stop-continuation-approval-20261113.json)，[执行范围及完整风险](aws-environment-tool.md#stop-continuation-20261113)。预计首次执行原CS1＋新建/执行3组；强制Create3/Execute4/停库2，总直接写9、读取1561。两库已停预计无停库写，不启动/删除。

新鲜准备本可至19:17:17.526Z，但本接续上限仍取原18:30:41.674Z＝温尼伯11月13日12:30:41.674 CST，不延长旧期限。未来仅获新外层批准后在同一状态根消费新接续attempt，旧失败保持；成功且独立验证STOPPED后才追加审计结案/将根成功指针指向新plan并清旧pending，失败保持现场。此受审一次性编排复用既有导出函数，不扩CLI/框架，不是运行旧stop或绕过pending。当前只等这一批准，不继续云读取、写入或修工具；尚未停费。

用户已同意本轮仅修这一处接口校验并测试：不再要求DescribeChangeSet返回不存在的RoleARN，保留创建请求不传新角色、准确原栈角色及执行前UUID/标签/更新时间检查；纠正合成响应并补回归和文档。仅代码/无AWS测试及正常main提交推送，不读生产配置/私有状态或凭据，不调用AWS、不改IAM、不处理现存CS/失败attempt/pending，不生成或执行新云清单。后继接续仍须单独受审，不能重跑8045fffc…。

已仅删除变更集回读中的错误角色比较，保留准确CS ID/标签及所有原栈角色/时间/UUID检查；没有新传RoleARN或增加API/权限。夹具不再虚构RoleARN；新真实SDK内存HTTP解码贯穿原停用路径的回归先准确复现旧错误，修复后162项相关回归/lint/类型通过。另覆盖原栈角色新增/移除/更换、ID/标签/时间/状态变化及CS ID/标签变化仍拦截Execute。仅余正常main提交/推送与准确无AWS CI核验，不dispatch任何部署。当前云状态仍以上次13:52Z观察为准，不能把本地修复说成停费完成；现存CS/失败attempt/pending未读取或改写，原计划既已消费又因实现变更不能重放。

收尾已完成：源码`27b7a028533aaa5568c1a8fe6eee65f428886478`已推送main，[准确无AWS CI43439591040](https://github.com/veinyyxy/TechlongSoftware/actions/runs/43439591040) completed/success，核对head SHA及回归/lint/类型各步骤成功。本轮不再修改工具、读取生产或准备新的云清单；若用户要求下一步，只另审现存未执行CS与失败pending的准确接续范围，保留原件，不重放旧SHA/复位attempt/删除锁或换根。

用户确认8045fffc…清单后，原入口于13:49:25.862Z—13:50:49.350Z单次执行：写前核验通过，首个tenant-drain Change Set创建成功/CREATE_COMPLETE，但CHANGE_SET_ROLE_TAGS_OR_ID_CHANGED保护停止。实际Create1/ACK1，Execute0、数据库及其他云写0；原plan/attempt均NEEDS_INSPECTION，根pending准确指向4f1edc31…，不可因原期限尚未到而重跑、复位或直接执行未完成审查的CS。

按原批准范围，另一进程13:52:11.304Z—13:52:26.118Z独立读取准确三栈/新CS/两ALB/ECS/数据库：三栈UPDATE_COMPLETE，原栈角色与标签仍匹配；CS仅TenantService Modify、ID及标签均匹配，CREATE_COMPLETE/AVAILABLE、RoleARN字段缺失，而租户原栈角色仍为TechlongSandboxCloudFormationExecutionRole。两ALB仍active，两ECS0/0/0、两库stopped。执行＋独立核验合计STS2/元数据45/读47、Create1、其他写0，均在原上限内；原失败/根journal未因核验改写。[执行及独立回执](../ops/temporary-idle/stop-execution-20261113.json)。

根因已由本次原件和官方接口定位：DescribeChangeSet响应结构不含RoleARN，原工具却将该缺失字段与原栈角色比较，属于本地契约误拒，不是已证明的云角色/标签/权限变化。CreateChangeSet未传新RoleARN；官方说明省略时沿用既有栈角色。没有修改代码、IAM、原attempt或执行CS；没有完成停费，ALB仍可能收费。

唯一下一建议是仅修正此处角色回读契约、保持准确原栈角色与执行前状态复核，补回归和文档；待用户批准该代码范围再做。现存未执行CS/旧attempt保留，修复不等于允许重跑原stop，后继接续须单独受审。不扩框架或绕过CFN直接删资源。下方新清单待批文字为执行前历史。

### 以下为本次执行前准备记录

本地恢复已确认：11月8日准备b仍为PREPARED且没有执行attempt，但其23:19:08.358Z写截止已过，原SHA/事实时间不改、不执行；旧失败attempt的审计结案已完成，根pending和最后成功指针均为null、无运行锁，不再结案或复位。实现与已验证源码df5d476完全相同，159回归及准确CI42508461523成功事实沿用，不为文档变更重复改工具或测试。上次自动批准审核额度中断前仅保存了b摘要/文档，Git收尾尚未执行；本次补录过期状态并正常提交。

用户本轮另允一次只读准备：既有Source身份STS最多1、原白名单AWS元数据最多40，核对原三栈/变更集、ALB/ECS、两数据库及DNS，读取现有私有工具记录，并由原plan-stop保存新五小时计划。不读Secret值/PEM/.env/SQL、不写AWS/创建变更集、不消费执行attempt或改旧结案。实际停用仍按新SHA另批；未重新观察前，不将11月8日两ALB active/两ECS0/两库stopped称为11月13日现状。若凭据或事实核对失败，保留新记录即停，不自动重试。

本轮于13:29:56.108Z—13:30:42.609Z通过：实际STS1/元数据32，三栈各一完整页均无变更集，两个ALB active、两ECS0/0/0、两库stopped；所有云写/秘密值/SQL/执行attempt0。新plan `4f1edc31-e860-4321-aff3-70a49dac25fd`，SHA `8045fffc95ec1c9e1c6240ca9da5aa0a98730c345c4a483d7914acbef7a4602a`；13:31:05.596Z独立本地进程核对plan/journal/当前闭包、旧文件未改、根pending为空/无锁/未消费新attempt通过。无需刷新凭据或重复旧结案。

[新摘要](../ops/temporary-idle/stop-approval-20261113.json)及[准确范围、完整风险](aws-environment-tool.md#stop-approval-20261113)。新计划13:30:41.674Z起5小时，写截止18:30:41.674Z＝温尼伯11月13日12:30:41.674 CST，不自动延期；预计4组CFN创建/执行、停库写0，强制各5＋两库停止2/总12、读取1561。仅待用户按新SHA批准后执行并独立回读，不自动停用/恢复/续租；尚未消除ALB费用。下方过期b及失败准备仅为历史。

### 以下11月8日准备b仅作历史，不再等待其SHA批准

用户新同范围授权后，b于18:17:45.492Z—18:19:08.991Z完成STS2/元数据61，AWS写/CS创建/Secret值/PEM/.env/SQL0；原准确三栈/角色/模板/绑定/参数/时间、服务/数据库/ALB/DNS通过，三栈各一完整单页的变更集列表无原目标或可执行/处理中项。18:18:29.913Z按明确授权只一次本地关闭旧pending并追加审计；五旧文件原字节/旧失败attempt消费/最后成功指针保持，独立本地回读通过。不是重跑或复位03d52073…，a停止原件不改。

原plan-stop已生成新UUID `eac98465-b570-4f41-b267-4d8eac5bd964`，新SHA `8b70421a3325b6b4dded3abc123969911d827033ab7b0e74ec36dbb88cd59426`；[新清单、完整风险与结案证据](aws-environment-tool.md#stop-approval-20261108-b)，[摘要](../ops/temporary-idle/stop-approval-20261108-b.json)。独立本地核对实现闭包48683ce4…、plan SHA/未消费新attempt通过，代码df5d476/CI42508461523/159回归通过。预计4组CFN创建/执行、两库已停跳过写；强制各5＋停库2/总12、读1561。正常CFN回滚可能恢复任务/费用风险保留，不DeleteStack、不直接ELB/ECS/IAM或删库/网络，不恢复/续租。

新实际preparedAt18:19:08.358Z起5小时，写截止23:19:08.358Z＝温尼伯11月8日17:19:08.358 CST；旧事实/窗口不延期。当前两ECS0/两库stopped但两ALB仍active，本次尚未停费，持久配置disabled、恢复review=false。唯一下一动作只等待新SHA执行批准，不自动开窗/重复读取或改状态；下方准备a等均为前置记录。

用户另允后的准备a于18:12:42.640Z—18:13:14.930Z在准确平台ALB的DescribeListeners返回ExpiredToken后停止。实际STS1/元数据24（含失败1），CloudTrail/云写/Secret值/PEM/.env/SQL0；旧计划/journal已按原scope只读检查，但尚未完成整组资源核验，未创建结案目录、未关闭pending、未生成新plan/SHA或消费新执行attempt。只有本进程正常锁/临时请求文件的创建释放，没有清残留锁或重置旧状态。[完整停止记录](../ops/temporary-idle/stop-continuation-preflight-stopped-20261108-a.json)。

代码契约修复已真正完成：源码df5d476/准确CI42508461523成功，159回归/lint/类型通过；不要继续修同一API或重跑旧03d52073…。下一只等用户`aws login --profile techlong-sandbox-user`后明确新一轮同范围准备与本地结案（STS最多2/既有元数据70、原私有计划检查、全部谓词匹配才一次本地结案＋新只读plan）。保留a/原失败attempt，不自动沿用未用预算或以a开始时间作为有效五小时新快照；实际停用仍新SHA另批。下方已批准准备文字是a的范围，不是自动重试许可。

源码df5d476/准确无AWS CI42508461523成功，159项回归/lint/类型通过。用户随后明确允许[离线草案](../ops/temporary-idle/stop-continuation-offline-20261108.json)中的一次准备：最多STS2/既有白名单元数据70及原私有计划/journal读取；仅在三栈/依赖仍原状、无原CS/ACK/执行、根pointer仍准确旧plan等全部条件匹配时，追加独立审计/保留旧文件原字节，一次关闭根pending引用，最后成功指针不变，再由原plan-stop生成新SHA并本地回读。不删锁、复位旧attempt或换根；失败不补齐/重试。AWS写/Change Set/Secret值/PEM/.env/SQL为0，内存/日志/本地迁移/并发风险已接受；实际新停用仍须新SHA另批。该新授权不复活03d52073…，只在本轮内按准确谓词执行。

用户以“开始下一步”确认上一条最小建议。本轮仅修原创建请求/适配器/回读校验及fixture/SDK回归：普通请求省略DeploymentMode，不改传REVERT_DRIFT；回读接受字段缺失，DeploymentConfig仅接纳官方普通默认值而拒绝EXPRESS/禁用回滚/未知字段，避免混淆两个枚举。使用真实SDK序列化/反序列化与内存HTTP handler验证，不调用AWS或读取凭据。旧attempt/原SHA/root pending不修改；不重试停用、改IAM或云资源，实际新接续/读取仍另审。本轮交付限代码CI和离线具体继续材料，不把源码通过当停费完成。

用户允许的限定CloudTrail查因已于17:51:20.990Z—17:57:23.959Z结束：实际STS1/LookupEvents3、三次完整单页均返回0，间隔均≥2分钟、总等待不足10分钟；未扩大事件/名称/时间范围、不翻页，没有其他资源查询或云写/Secret值/PEM/.env/SQL。**未恢复本次AWS错误原文，不能声称CloudTrail已证实唯一历史根因，也不能因查不到事件推断请求未发送。** [去敏诊断记录](../ops/temporary-idle/stop-cloudtrail-diagnostic-20261108.json)。

同时确认一个确定的本地契约错误：原CFN创建器/适配器发送`DeploymentMode=STANDARD`，而[AWS CreateChangeSet API](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html)及本地SDK3.1106.0枚举仅接受REVERT_DRIFT；普通变更集应省略该字段。[DescribeChangeSet API](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeChangeSet.html)说明该字段只在drift-aware响应中出现，但原回读和fixture也错误强制STANDARD，故155项合成检查没有发现真实API错误。不要将其误报为用户登录/权限问题或为了绕过而切REVERT_DRIFT。

下一只提议修正原请求/回读/适配器/fixture的同一契约并加入真实SDK枚举回归，不扩权限/资源/模式；本轮未修运行代码或重试写入。原03d52073…和attempt已消费、root仍pending，修复后不能重跑旧SHA，须另审保留原记录的状态接续和新计划，不能清锁/复位或换目录绕过。资源最后独立观察仍17:37Z两ALB active、两ECS0、两库stopped，本轮没有重查，ALB可能持续收费；不要冒称已停费。下方待查因段仅为先前记录。

用户已在准确SHA及完整风险请求后回复“我确认”。原plan5625988f…于17:33:38.936Z—17:34:24.296Z单次调用，写前核对通过，首个tenant-drain CreateChangeSet返回ValidationError；ACK0、Execute0、停库/其他直接写0，工具NEEDS_INSPECTION，attempt/原SHA已消费，不重放或复位。原适配器只保留错误code，具体AWS原因尚未知，不猜IAM或模板根因。[完整执行及独立状态](../ops/temporary-idle/stop-execution-20261108.json)。

17:37:23.316Z—17:37:37.973Z另一进程按原批准范围独立只读核对：三栈UPDATE_COMPLETE，完整单页没有本次准确名称变更集；两个ALB仍active，两ECS0/0/0、两库stopped且resource ID匹配。执行＋核对合计STS2/元数据43/Create提交1、其他直接写0。**没有停费成功，ALB可能继续收费。** 原私有attempt/root pending指针保持，没有主动回滚/清理、Source权限或代码更改，不把未到期清单当可再次执行。

下一仅已向用户请求一次限定CloudTrail查因范围：官方STS最多1、准确CreateChangeSet事件/本次时间段/准确name，LookupEvents最多3次、间隔≥2分钟、最多等10分钟，只保存去敏原因/摘要，不保存模板/参数正文；未获新许可前不调用CloudTrail或额外读取。不重试Create、不新增权限/另建执行器或绕过CFN直接删ALB，取得真实原因后再定最小处置。下方待批准/已准备文字为执行前事实，不覆盖当前失败。

逐项获准的最小兼容已完成，最终源码d60e190/准确无AWS CI42504572554成功，155回归/lint/类型通过。新原工具只读规划于17:23:12.125Z—17:23:51.530Z通过覆盖项，实际STS1/元数据29/全部云写和Secret值/PEM/.env/SQL0。两ECS0/0/0、两库stopped、两个CFN所属ALB仍active。私有plan `5625988f-48eb-4052-b41f-bce4202e635d`已由另一进程本地核对SHA/当前闭包/未消费attempt；不是实际stop/start验收。

下一只等停用SHA `03d52073ebec4788ea4133f847656a7e4e386d74fc0a56a17a6d26046361e618`批准：[准确范围、上限与完整风险](aws-environment-tool.md#stop-approval-20261108)，[公开摘要](../ops/temporary-idle/stop-approval-20261108.json)。当前预计4组CFN创建/执行、0次停库写；保守强制上限各5组＋准确两库停止2，总12直接写、只读1561。正常CFN回滚/部分遗留和旧声明1可能恢复任务的风险明确保留；不DeleteStack、不直接写ELB/ECS/IAM、不删数据库/网络、不恢复或续租。实际执行及独立云回读仍未获批，不自动调用。

计划2026-11-08T17:23:50.824Z起5小时，写截止22:23:50.824Z＝温尼伯11月8日16:23:50.824 CST；不是资源到期/自动停费，不重计旧失败事实。持久local仍disabled，恢复权限review仍false，首次实际权限效果未证明；旧失败/私有根/槽不改，执行或过期前不重复准备。以下修复和失败沿革仅追溯。

FARGATE兼容源码92f65a0/准确CI42504043779成功，153项回归通过；新只读规划已过两处表示检查，随后在租户网络比较停止。限定三次诊断证明真实子网集合/安全组/公网IP与模板一致，原解析器未把`List<AWS::EC2::Subnet::Id>`当数组，故误按字符比较，不是云网络漂移。[不可重放停止记录](../ops/temporary-idle/stop-readiness-after-capacity-fix-20261108.json)：STS1/元数据18、所有写/私密值/SQL/执行attempt0，无新SHA。

用户随后明确批准**仅补这一种列表参数类型**并测试，再继续原只读规划；不改云网络、不放宽任何网络匹配、不增加API/IAM/框架。准确代码CI后重新准备五小时SHA，旧失败/目录保持，实际停用仍另批；下面上一阶段继续点保留追溯。

用户已明确允许此项最小兼容修复：在原liveService内识别模板与实际均为唯一FARGATE capacity provider且base/weight准确一致的表示；继续拒绝EC2/混合/Spot/策略差异和同时声明launchType。原直接launchType路径、准确CFN/任务/标签/目标/网络保护不放宽，不增API/权限/云写。仅修改原模块及测试/必要文档，准确CI后用原入口新建只读停用计划；实际停用仍另批新SHA。旧标签/策略失败记录保持，不重放或复位旧尝试。下方待方向文字为本次批准前记录。

仅标签兼容已按用户批准完成：源码2c76428/准确CI42499624616成功，149项回归/lint/类型通过。新只读规划通过平台原标签关卡，随后租户服务原`launchType==='FARGATE'`检查拒绝AWS的capacity-provider表示；准确CFN服务ARN/任务定义匹配，实际provider仅FARGATE、weight1/base1、任务0/0/0。[诊断与停止记录](aws-environment-tool.md#本轮标签修复已通过新的只读规划停在租户fargate表示检查2026-11-08)。本轮STS1/元数据17/全部云写和私密值/SQL0，无新planId/SHA或执行attempt；默认配置仍关闭，剩余依赖未验证。已询问是否只补该等价表示及回归，未获答复前不改另一条件、不再准备或读取；旧失败记录保留，不将标签修复当实际停费完成。

用户已明确批准本轮仅修复原liveService归属校验并测试，随后生成新的停用审批清单。准确栈UUID/CFN物理ARN、任务定义/目标组/网络及冲突归属拒绝保持；无系统标签时验证真实模板声明的字面量/非NoEcho参数标签，只比较已有参数摘要。只修改原模块和对应测试/文档，不补写AWS标签、扩IAM或改启停顺序。准确代码/CI通过后，用既有入口限定只读重新准备三栈/两数据库/ALB及DNS计划，保存新的私有五小时SHA；不读取Secret值/PEM/.env、不连接数据库、不创建/执行云Change Set或实际停启。旧阻塞/草案保持，不把修复当真实云停费验收。下方“待修复方向”已获本条批准，不重复询问同一代码范围。

本轮检验结果已明确：[诊断与不可执行停费草案](aws-environment-tool.md#2026-11-08-首次真实只读接入结果未通过不能执行停费)。144项合成/私有文件/基线回归及lint/类型检查通过；真实只读plan-stop在平台服务标签处拒绝，准确CFN物理ARN匹配但ECS只返回业务标签，没有工具假定的CFN系统标签。实际STS1/元数据13（含单次准确服务诊断），全部云写/Secret值/PEM/.env/数据库连接0，未生成执行SHA或消费执行attempt；持久配置仍关闭，云资源未停费，剩余依赖/角色核验尚未通过。不能把合成成功称工具已真实可用。

下一只在用户同意最小修复后处理原liveService标签检查及对应回归：保留准确UUID/CFN物理绑定、任务定义/目标/网络及冲突归属拒绝，按真实模板标签核对，不为此补写云标签/扩IAM或绕过保护。运行代码本轮未改。修复后用现有入口另建新的只读计划，实际4组预计CFN停费及独立回读仍需新SHA批准；不扩启停框架、业务测试或主线版本更新。下方准备范围保留为本轮经过，不是已完成云计划。

用户在只读盘点后要求按建议准备停费变更并检验启停工具效果。本轮只复用现有v2入口：运行合成回归、按准确三栈/两数据库/外部API Alias做只读规划并核对所用角色范围；生成私有五小时整轮SHA。配置/模板/任务定义只作现有基础设施核验，可能含环境元数据，仅内存和私有计划保存；不读Secret值/PEM/.env、不连接数据库、不扩IAM、不创建或执行云端Change Set、不启动任务或数据库。实际停用仍须批准该新SHA；不能把本轮准备或合成成功称为真实stop/start已验收。

前轮2026-11-08T15:10:34.621Z（温尼伯09:10 CST）盘点：三栈UPDATE_COMPLETE、两ECS均0/0/0，两数据库stopped、两个ALB仍active；两项目VPC无NAT/端点。本轮复用这项动机，不把它当全属性/权限证明。按CFN移除ALB需要先移除租户服务/三规则、平台服务/监听器/console记录等依赖，不是仅两个DeleteLoadBalancer调用。数据库已停时跳过写，不删库、不删除整栈或免费网络骨架。旧v1路径、历史批准/槽及当前云资源保持。

### 已完成前置：启停工具v2代码改造（2026-11-08）

用户要求的[CFN归属一致临时启停v2](aws-environment-tool.md#cfn-lifecycle-implementation)代码已完成：沿用原入口，三栈精确UUID/私有周期/5小时整轮SHA，CFN归零、移除服务/路由/ALB再恢复，使用同栈实际输出重接租户参数及外部API Alias；console DNS仍只由平台栈管理。数据库独立保留/仅停启，网络骨架/目标组/日志/任务定义保留。旧CFN所属ALB/ECS/网络直接操作及旧CFN备份恢复已阻断；旧配置/备份未迁移或覆盖，不新建生产依赖/通用恢复框架。

143项本地合成/私有文件/原组件及基线回归、定向lint/TypeScript/语法检查通过；已增加仅测试、无AWS/OIDC权限的CI，远端结果以对应提交运行记录为准。本轮AWS/数据库/凭据/Secret值/PEM/.env调用0，未新建实际云计划或启停，v2 local配置仍enabled:false/角色review:false。旧事实与云资源未因代码改变，不能称实际stop→start→stop或现有权限已适配。

本轮到此收尾。下一仅在用户明确要求后，另批首次受限只读接入及所用角色权限核验，再准备准确stop或start整轮SHA；不自动读取云资源/私密配置或开短窗口。新监听器ARN可能不在现有精确授权中，工具不会改IAM或切换大角色绕过，恢复必须先另审该布局。真实云变更/正常CFN回滚/服务对象删除重建及运行费须按新范围确认；不自动触发启停、清理、部署、镜像更新或业务测试。

代码0251a13的[无AWS CI 42454426128](https://github.com/veinyyxy/TechlongSoftware/actions/runs/42454426128)已completed/success，143项回归、lint及类型检查通过；未调度云发布、真实启停或权限修改。

### 已完成前置：平台最后一段独立核验（2026-11-07 CST）

用户确认59b9b261…清单及完整风险后，原45588046…已单次Execute，最终于2026-11-08T05:03:19.699Z（温尼伯11月7日23:03:19.699 CST）独立核验通过：[最终物理基线、分段记录与边界](aws-deployment-baseline.md#platform-idle-verified)。UPDATE_COMPLETE/EXECUTE_COMPLETE、REVERT_DRIFT、候选47ae4923…已应用，平台11项归属及六项保留物理ID匹配；新ALB c06cdf93979f2406、443监听器8db555e0348e379b和console Alias对齐，Service与CFN同为新:13、desired/running/pending=0/0/0，控制器关闭。

首次独立检查因根栈仍UPDATE_IN_PROGRESS而停止；用户另允准确栈查因及集中只读跟进后，原ECS部署自行COMPLETED并完成核验，没有补写/重试/回滚命令。三段分别为STS2/元数据43/Execute1、STS1/元数据3/写0、STS2/元数据19/写0；合计STS5/元数据65/Execute1，所有其他直接写0。旧待定回执保留，执行批准/永久槽已消费，不重放。本轮到此完成，不再查询AWS或自动开始镜像更新、任务/数据库启动、清理及临时工具改造。

前置历史：用户以“开始”确认25abd212…后，单次创建的45588046…变更集于2026-11-08T02:57:29.262Z独立回读通过：[当时结果](aws-deployment-baseline.md#platform-idle-created)。当时CREATE_COMPLETE/AVAILABLE、REVERT_DRIFT，两Add＋三Modify，STS2/元数据14/Create1；原栈保持、平台ALB仍缺失、ECS仍0/:12。这不是现在仍未执行的描述；当前以顶部最终结果为准。创建记录及已消费槽保持。

用户确认cca2bc44…只读范围后，已于2026-11-08T00:13:41.732Z—00:14:08.034Z（温尼伯11月7日18:13—18:14 CST）完成准确平台栈核对：[实际差异表与证据](aws-deployment-baseline.md#platform-ownership-observed)。实际STS1/元数据17/云写0，11项CFN记录中9项实体仍在，ALB与443监听器缺失；console Alias保留旧目标，Service实况0/0/0且引用控制器关闭的:12，而CFN仍记:11/声明1。原模板SHA匹配，未修复、启动环境或改动旧配置。

用户明确确认0e2ad8ca…清单后，仅提交一次准确API A Alias UPSERT，并于21:37:50.709Z由另一进程独立核验通过。[实际结果](../ops/deployment-baseline/tenant-api-alias-updated-20261107.json)：变更/change/C006498723VT6A7LZFY4W为INSYNC，准确Alias指向当前729e Cell ALB，差异0。实际STS2/元数据11/DNS写1（写前3＋状态4＋独立4），其他直接写0；更新槽1/批准已消费，不重放。

只改AliasTarget.DNSName为当前1581133878，名称/类型/所属zone/目标zone/EvaluateTargetHealth=false保持。三规则归属在21:09已独立验收，本次DNS又独立匹配，组成特定Cell—租户—API Alias引用链的收口证据，不是同一时刻原子快照。最后服务观察仍为21:09的0/0/0/:12，本阶段没有重查或启动服务；INSYNC不证明公网缓存、API健康或产品验收。ALB实际active、可能持续收费，没有新增自动停机或续租。

DnsRecord的UNSUPPORTED及旧创建回执fullExecutionScopeAccepted=false未改写。用户另批的窄范围原生回退比较已按写前准确记录、写后独立新ALB/DNS匹配收口，没有切STANDARD或放宽其他未知差异。CFN正常回滚及旧版本托管清理曾获本次明确批准，不等于主动调用回滚或已查证所有旧版本注销；额外:12未直接导入/删除。没有改IAM/镜像/数据库/临时工具或代测业务。

68项本地检查及定向lint通过，旧审批/模板/回执和历史折叠正文保持；无Secret值、PEM/.env或数据库读取，元数据属性正文只在内存投影、不保存原文。实际预检约28秒、唯一提交在新阶段期限前，最终核验在原09:53Z读取终点前；旧00:13事实及05:13Z终点不修改，也没有资源续租或新自动停止。平台ALB已active并可能持续收费，固定费用情景约25.37USD/月另加LCU等，50USD不是硬上限。此处完成的是平台停用归属段；Cell/租户/API使用各自分段证据，租户声明1/实况0和旧启停工具债务仍明确保留，不冒称三个栈同时全属性无漂移、服务已运行或新业务验收通过。

初版基线只授权离线；A1/A2、最小IAM修正、B执行/回滚及本次只读均为用户后来逐项批准的独立范围，不能由文档追加反向授权。旧JSON、失败记录、回滚批准/token及配方保持，已消费槽不复位或重放。

**临时工具原则及落实状态：** 2026-11-07用户确认的[原原则](aws-environment-tool.md#future-lifecycle-principle)于11-08另启v2代码任务落实：CFN资源只由所属栈创建/删除/恢复，临时层只编排；数据库独立停启，ECS声明与实际统一，恢复检查真实输出/租户引用/DNS。正式上线移除临时编排，正式归属基线保留。代码已改而云端尚未运行，首次权限/当前资源及启停验证仍按顶部另审；不能继续将“仅记录、未实施”当作当前代码状态，也不能反过来据代码提交授权云操作。

<details>
<summary>历史阶段记录：基线、A1/A2、B 与临时环境工具（只追溯，不执行）</summary>

以下原阶段文字按原顺序保留。旧SHA、时限和“当前/最新/下一步”不构成新许可；最新事实和唯一继续点只看本页顶部。

### 历史：既有实例标准版本更新基线的阶段进展（2026-11-06 至 11-07）

**当前最新：B已按1096…单次执行，但UPDATE_FAILED/未验收，停止写入。** 两监听器参数已变729e，三规则仍旧物理ID/UPDATE_ROLLBACK_COMPLETE，当前未验收到新租户规则，目标组未关联；服务独立回读仍0/:12，其余四ID和IAM v10保持。[部分状态与下一范围](aws-cell-listener-ownership-repair.md#当前结果b-已单次执行但失败且未验收停止写入)。STS2/元数据36/Execute1、其他直接写0，未重试/主动回滚/清理；提供者资源级恢复已观察到，原始错误未取，不能臆断根因。执行槽已消费，原SHA即使未到期也不再可用。当前只申请STS1＋准确OperationId的DescribeEvents1、FailedEvents=true、一页只投影原因元数据；CLI可能在内存接收ResourceProperties但不输出/落盘，须新明确许可。不得用剩余预算扩事件API或重建/执行/改IAM/DNS/模板/镜像；取得真实原因后另审最小恢复，不扩支线。35项本地检查及定向lint通过；ALB可能仍收费、无自动停止，下面待执行文字仅为前置历史。

**当前最新：另批B只读刷新已通过，只等待新执行SHA确认。** [真实新采样及清单](aws-cell-listener-ownership-repair.md#当前最新b-限定只读刷新通过等待新执行-sha-确认)：13:46:46.440Z起五小时、STS1/元数据28、所有写/秘密/连接/执行槽0；原95855d02…仍三规则AVAILABLE，租户0/:12、Cell16项/729e、IAM v10及网络证书匹配。不重建/重装，旧7ec…和过期停止记录原样保留。新文件tenant-b-execution-review-refreshed-20261107.json，SHA `109627ceccdbe813ebbbf2b80c176c9a1e60ed16dfc75cb1f740a04af2dd69c9`，仍仅Execute原ARN1/DisableRollback=true，原范围/风险/失败策略不变；用户已接受风险的原记录指纹保留，无需重谈方向，但新执行仍须确认。有效至温尼伯11月7日12:46:46.440 CST，最晚12:31:46.440启动；不是资源到期。33项本地检查及定向lint通过，ALB仍运行收费，不改DNS/镜像/服务声明，不直接启动或停回任务。下方旧“待只读”已由本轮结果接续。

**当前停止点：用户风险接受已记录，但旧B执行清单过期，未调用AWS。** 本地时钟13:36:26Z（温尼伯11月7日07:36 CST）已超过旧7ec8…最晚09:03:42.258Z及事实09:18Z终点；STS/元数据/写/私密读取/数据库/执行槽全部0，不运行过期命令。[停止记录及准确刷新范围](aws-cell-listener-ownership-repair.md#当前停止点b-执行清单已过期未调用-aws)。同一95855d02…计划保留、不重建/删除，旧事实和槽不改；现状与Source凭据尚未查询。当前只请求新一轮STS1＋元数据30的同目标只读刷新，不读秘密/配置/任务环境、不连库、不写或占槽；通过后新执行SHA仍另确认。保留已接受风险，不重装IAM/扩分支，新事实五小时但不重计旧时刻。ALB可能继续收费，无自动停用；下方待执行SHA仅为已过期历史。

**当前最新：租户B计划仅创建并独立核验通过，尚未执行。** 准确尾ID95855d02-9903-4d56-b042-959fb66cb232为CREATE_COMPLETE/AVAILABLE，STANDARD，恰三规则Modify/Replacement=True、仅ListenerArn，无Service等变化；原栈/七CFN记录/参数/17标签/角色及服务0/0/0/:12保持。STS2/元数据24/Create1、其他云写0，创建槽已消费、不重建。[结果与下一审批](aws-cell-listener-ownership-repair.md#最新结果租户-b-change-set-已创建并独立核验未执行)。已存原件备执行SHA `7ec89ebe5ae3b2852f3ac8246b3cf7695274cc9b180a7c0c74d8ad8251201858`，拟仅Execute原ARN1/DisableRollback=true；必须新明确接受模板Service=1/实况0的依赖协调风险，不能承诺执行后不启动任务，可能产生计算/托管Secret/数据库启动活动。仅Source直接写受限，若偏离0则不验收、不自动停用或扩Service修复。当前只等执行及该风险批准，不直接执行/改DNS/镜像/业务测试。最晚11月7日03:03:42.258 Winnipeg CST启动，旧事实不重计；30项本地检查及定向lint通过。ALB持续收费、无新自动停止，下方待创建文字为前置记录。

**当前最新：B最小IAM修正已按e6b6…单次安装并独立核验。** 默认v10/受审SHA匹配，v7/v8/v9保留、角色/trust/附加/boundary/使用计数保持；STS2/元数据14/CreatePolicyVersion1、其他写0，槽已消费、不重放。[结果及后继清单](aws-cell-listener-ownership-repair.md#最新结果b-最小-iam-修正已安装并独立核验)。已存原件已备创建SHA `517850bfaaab521db0acff869dba7cac8759ff59dfee25be239115b111723f02`：仅CreateChangeSet1，独立核对恰三规则Modify/Replacement=True，仍不执行、改IAM/DNS、启ECS/RDS或更新镜像。两参数替换/18保留、原角色/私有标签保持；Service声明1/实况0与DependsOn风险不隐去。当前只等“仅创建”新批准，不提前调云。最晚11月7日03:08:42.258 Winnipeg CST启动，原事实终点不延期；27项本地检查及定向lint通过，ALB持续收费、无新自动停止。下方“待IAM批准”已完成，仅供追溯。

**当前最新：B限定只读已完成，只等待最小IAM修正新SHA批准。** [事实与准确审批](aws-cell-listener-ownership-repair.md#当前事实b-只读核对完成仅待最小-iam-修正审批)：实际STS1/元数据22、所有写/秘密/数据库/槽0。CFN与服务任务定义均:12，服务0/0/0而Original=1；三旧规则缺失、新优先级空闲，其他四绑定/目标组保持。执行policy v9标签读取仍绑旧241081；API Alias仍指旧ALB。已准备SHA `e6b6b5fd1d391e7e28550210e03b30d1d8a03487a2acb53bdad5c008992f8e5b`，仅一次CreatePolicyVersion设默认：保留旧两路径、追加新两路径；为6144字符限额移除五个可选Sid说明（映射保留），其余授权不变，v7/v8/v9不删除。不是临时grant，不自动撤权；并发/无CAS/传播/提交不明不重试等风险详见清单。尚未写IAM或获写授权，不先创建CFN计划/改DNS/启动服务或更新镜像。最晚温尼伯11月7日03:08:42.258 CST启动，复用依赖原09:18Z终点不延期，ALB持续收费、无新自动停止。24项本地检查及定向lint通过，下方“待读取”已被本轮结果替代。

**最新继续点（B离线材料已完成）：仅另审一次限定只读收敛核对，尚未获准读取。** [B两参数／三规则候选](aws-cell-listener-ownership-repair.md#当前准备b-两参数三规则离线方案已完成)已固定到A2真实729e输出，UsePreviousTemplate、其余18参数保留。账号AWS/私密读取/数据库/云写/新槽0，21项本地检查及定向lint通过。归档Service DesiredCount=1、实况0/0/0且服务引用:12，CFN任务定义物理ID未知；保留DependsOn，不自行修服务/定义或暗放宽三规则门禁。下一最多STS1＋AWS元数据35，准确核对租户/Cell归属、规则/目标组、服务引用、现行IAM及API DNS；不读Secret值/PEM/.env或任务定义环境，不连库、不创建/执行Change Set或安装权限，须另获限定读取许可。实际IAM/租户/DNS变更仍另审，镜像不动。ALB已运行持续收费，无新自动到期/停止；原事实时刻不重计。下方A1/A2沿革仅供追溯，不重放。

用户已自行确认买家商品清单、登录、查看订单及卖家端所测功能正常；业务验收由用户负责，工程侧只做代码回归和部署技术核验。本阶段只用已存模板与历史元数据明确平台、共享 Cell、租户三栈归属和引用差异，形成下一次镜像更新可复用的离线检查。不运行启停工具、不修锁、不访问 AWS/数据库、不创建 Change Set，不把历史 ARN 当作当前值，不重做业务验收。详见[正式部署基线](aws-deployment-baseline.md)。

当前继续点已收窄为[独立 Cell/租户监听器修复草案](aws-cell-listener-ownership-repair.md)。上轮在线核对确认共享 ALB 缺失；本轮仅离线准备方案，未恢复资源。下次先另审 A 阶段的新鲜只读前置核对，不执行镜像更新。

后继A只读预检已完成：STS1/元数据24、四项实际缺失、原证书/trust store/两SG/两子网可用、租户0/0/0；Cell计划关闭、tenant扫描开启且该租户无ExpiresAt标签。已从实际Original派生四Remove/两Output移除的A1模板，六项离线检查通过；未写AWS或修复归属。当前唯一继续点改为另审**只创建不执行A1 Change Set**，不再重复本轮预检、不创建A2/恢复ALB、不更新镜像；事实变化/过期时仅补必要项。细节、限制与候选SHA见上述方案，候选摘要不是执行批准。

用户随后批准仅创建，A1现已实际创建并独立回读为CREATE_COMPLETE/AVAILABLE、四Remove且无Add/Modify，栈未执行更新；准确变更集尾ID `2e95d3a1-8cdf-4948-a779-eff36394f627`，完整ARN/时间/副作用见[结果](../ops/deployment-baseline/cell-a1-created-20261106.json)。仅一次CreateChangeSet，Execute/Delete均0。当前唯一继续点改为另审**只执行这一份A1及其失败策略**，不得重建A1/创建A2、恢复收费资源或更新镜像。下文“待创建”保留为前置记录。

准确执行审批材料现已准备，SHA `87a80dc7abd91501820ac1d48333613dc283429f40bbba4e0e8a974b7e5b3ed9`：[单次A1及失败策略](aws-cell-listener-ownership-repair.md)。显式DisableRollback=true、失败保留现场/不重发或主动回滚，接受AWS资源级恢复及部分完成风险；未执行，待用户确认新策略。最晚启动11月6日18:23:02.749 Winnipeg CST（原依赖UTC不延期），不创建A2。前文时区显示快一小时已纠正，原UTC事实保持。

**最新执行结果：A1 已按上述 SHA 单次执行并独立核验通过。** Cell `UPDATE_COMPLETE`、Change Set `EXECUTE_COMPLETE`、`DisableRollback=true`；Original 为12资源A1模板，十二项保留物理ID、其余五输出/标签/角色保持，四旧声明与两监听器输出移除，ALB仍不存在。实际STS2/元数据19/Execute1、其他云写0，无自动重试/主动回滚；[结果与原件索引](aws-cell-listener-ownership-repair.md#最新结果a1-已执行并独立核验2026-11-06)。原审批/创建记录保持不改，执行槽已消费，不能重放。**当前唯一继续点为仅离线准备A2四Add候选及审批材料**；实际新鲜读取、A2创建/执行和收费ALB恢复仍另审，不进入租户规则/DNS/镜像更新，也不声称归属已全部修复。

**A2 离线准备已完成：** [四Add候选及分段审批](aws-cell-listener-ownership-repair.md#当前准备a2-四项-add-离线候选已完成2026-11-06)从封存Original精确恢复原四声明/两输出，全文SHA与修复前基线相同；其余十二项及四参数定义、历史到期/标签不改。12项本地检查通过，AWS/数据库/私密读取/新槽/Change Set/dispatch均0，没有新增执行框架。当前唯一继续点改为**另审必要的限定只读核对，以生成仅创建未执行A2的准确审批材料**；候选指纹不是执行SHA，实际创建、执行及收费ALB恢复仍分开审批，不先进入B/DNS或镜像。旧A1/依赖采样不重计期限。

**A2 只读准备本轮已停止：** 用户允许后，a记录于2026-11-07T02:14:12.366Z在首次官方STS凭据获取处以 `CREDENTIALS_UNAVAILABLE` 停止。STS尝试1，元数据/云写/秘密值/数据库/新槽/Change Set均0；未确认身份或取得新资源事实，未生成新审批SHA。只等待用户刷新Source并另允新一轮同范围只读核对，保留a、不重跑或沿用未用预算；[停止记录](aws-cell-listener-ownership-repair.md#当前停止点a2-只读准备在身份核对处停止)。不创建/执行A2或启动收费环境，下方“待核对”均以此停止点为准。

**A2 新一轮只读核验已完成，当前只等待“仅创建”批准：** b/c合计STS1/元数据22（含IAM签名失败1次），云写/秘密值/数据库/执行槽均0；A1十二项、ALB缺失、原依赖/角色、租户0/0/0和清理状态匹配。IAM补读只修正本机全局签名区，保留b，不重读已通过资源或修改AWS配置。新事实从04:18:42.258Z起五小时、不因补读重计；准确创建SHA `23ee54ae7fdcd573f4895baa425276d0d8779c47f1a2b2341a69d8056f1dd0ac`，最晚温尼伯11月7日03:08:42.258 CST启动，[范围、风险及原件](aws-cell-listener-ownership-repair.md#当前审批a2-仅创建未执行清单已准备)。最多CreateChangeSet1＋独立核对，Execute/ALB恢复/IAM/DNS/镜像均0，仍未获创建批准。13项本地检查通过；不重复预检或把旧a停止点当当前阻塞。

**最新：A2仅创建已实际完成并独立核验，未执行。** 准确尾ID `c51436f8-6086-413d-9b5e-a4897b8522c2` 为CREATE_COMPLETE/AVAILABLE，恰四Add/零Modify、Remove、Import；候选正文/参数/标签匹配。栈仍为A1十二资源、原物理ID及五输出保持、ALB仍缺失。本阶段STS2/元数据19/Create1，Execute/Delete/其他云写0；[结果与原件](aws-cell-listener-ownership-repair.md#最新结果a2-已创建并独立核验未执行)。创建槽已消费、不重建或复位，原04:18事实不重新计时。当前唯一继续点改为**单独审核执行这一份A2及ALB费用、历史标签/清理风险与失败策略**；尚无执行批准，不恢复ALB或进入B/DNS/镜像。

**A2执行审批已准备，尚未执行：** 仅用已存原件及公开官方价格，账号AWS调用/私密读取/云写/新槽0。准确SHA `a4c1b41b6b5d9fa3a9a1883994aeebbc4b514390e8b392964bf93b25f59512a9`：[仅执行原A2、完整费用及失败策略](aws-cell-listener-ownership-repair.md#待批准仅执行既有-a2恢复-cell-四项声明)。Execute1、DisableRollback=true、失败保留/不重发或自动清理、独立核验16项归属与443/8443；不改IAM/租户/DNS/镜像、不启ECS/RDS。固定费用场景约29.38 USD/月另加LCU/流量/税，非50 USD硬上限；旧到期标签及清理风险明确保留，不新增自动停止。最晚11月7日03:03:42.258 Winnipeg CST启动，原04:18采样五小时不重计。16项本机检查通过，当前只等待该新执行SHA批准，不重复创建或先恢复ALB。

**最新实际结果：A2已单次执行并独立核验通过。** 同一Cell为UPDATE_COMPLETE/16项，原十二物理ID保持，新ALB代729e0854244ceff6及443/8443/共享规则由Cell管理，两个输出等于新实际监听器；mTLS、TLS、默认404、网络/属性/标签匹配。[新物理基线与原件](aws-cell-listener-ownership-repair.md#最新结果a2-已执行并独立核验cell-四项归属恢复)。实际STS2/元数据50/Execute1、其他云写0，未启动RDS/ECS或更新租户/DNS/镜像，不重试/回滚/自动清理。ALB已运行会产生费用，无新到期/自动停止；旧标签/清理风险保持。当前唯一继续点改为**仅离线准备B同租户两参数/三规则收敛材料**，用新Cell实际输出，不读新生产或直接改云；必要新权限、实际租户/DNS变更仍另审。租户预检参数仍241081，A2不等于API恢复或三栈全部无漂移，原04:18事实不重计。

### 已完成：把现有临时启停代码固化为统一工具（2026-11-06）

用户明确要求将现有AWS整套测试环境的节约费用启停代码收入工程，以后固定命令调用，不再临时编写大量脚本。本轮只实现现有临时工具的统一stop/start/status入口、已验证ALB输入修正、准确DNS绑定、新旧ARN持久化及必要合成回归/文档；复用现有ECS/网络闲置和ALB/RDS工具，不扩正式部署内核或数据迁移框架。与正式运行代码隔离、正式上线前可移除，默认离线预览/关闭，显式执行及账号确认后才可调用AWS。保留数据库/数据/镜像/必要网络骨架，保持平台控制器关闭；不自动导入数据、不新增到期/watch/持续停库守护，不扩IAM/CFN修复或其他Region资源。本轮不调用AWS或读取凭据/业务快照，不改变下方已恢复环境；代码/文档沿用main提交推送授权。

**工具已交付，当前无待执行云动作。** 统一入口 `scripts/aws-environment.mjs <stop|start|status>`，本地已备默认关闭配置、自动独立周期备份及新ALB/DNS续接；68项离线合成回归、lint/typecheck/语法检查通过，正式部署闭包未改。具体固定命令、资源清单、备份路径、费用/失败/移除边界见[工具手册](aws-environment-tool.md)。后续只等待用户手工测试或明确启停通知，再调用现成工具，不重写临时代码、不自行调云或扩展支线。

### 已完成方向：恢复原AWS测试环境并导入本地测试数据（2026-11-06）

用户现在明确要求重新启动原AWS环境，并将本地服务端数据库中的测试数据导入AWS服务端数据库，供本人手工测试。先核对最新停用备份与当前同一账号/ca-central-1资源，恢复原两数据库、两ALB/监听器/规则、DNS和两ECS服务；沿用不设置新自动到期、由用户通知后停用、平台部署控制器关闭的方式。只恢复原环境，不在其他Region新建VPC/业务承载，不重放旧Review或业务任务，不新增IAM；发现必要的新权限时另报具体差异。

**本轮已完成，当前唯一继续点为用户自行测试或明确通知停用。** 两数据库available、两ALB active；两ECS均1/1/0、rollout COMPLETED且目标healthy，两DNS INSYNC。准确sandbox租户库已原子新增40表/1,331行业务数据及3业务序列对齐，随后独立读回；原云默认店铺/管理员和33张保护表保持。用户明确选择基础数据加历史买家/订单/支付记录，未调用支付/消息/打印，不导入令牌、验证码、待执行队列、SaaS或运行配置；本地数据库无写入。最终2店铺、17商品、5买家、117订单、113支付、3商家（原云1+导入2）。图片只迁数据库记录，9条本地媒体记录对应的文件未同步，不冒称已做产品图片/登录测试。

恢复根F:/ChatGPT_workshop/manual-environment-restore-20261106-b；最终独立结果independent/result.json raw SHA `399faf4b40c49fff26f926b21e5c664acb85449509e8603938c51ab2167d9c94`。导入根F:/ChatGPT_workshop/test-data-import-20261106-b，独立结果raw SHA `62671074927b2d71db8acd18e70a2a3281820a14198e8f8bfe7e07de58082ab5`。两a失败记录保留、无重放；新manual-stop.config.json默认关闭并已换为当前ALB ARN，不运行停用/恢复程序或旧业务任务。持续收费，不设到期；父/子CFN物理ID和Outputs drift仍须未来正式部署前另行收敛。完整范围、原件、导入映射及后继边界见[本轮实际交付](aws-manual-test-environment-20261106.md)。

数据方向为SpeedFeast本地PostgreSQL到准确sandbox租户应用库，不能把Neon平台控制库或名称含prod的独立RDS误作导入目标。允许为此读取本地服务端连接配置、只读盘点结构/行数/外键和目标现状；凭据及业务正文仅进必要进程内存/本地私有备份，不输出聊天或提交Git。先确认表集合、租户/店铺身份映射、冲突语义及备份，再执行受限数据事务并独立回读；不默认DROP/TRUNCATE全库、不重置云端SaaS初始化/控制权限/租约/账本，也不重设密钥或代做产品测试。若本地包含真实个人数据、目标冲突或超出测试业务数据的破坏性覆盖，先列清并请用户选择。持续费用恢复，50USD/月仍仅为目标。下方历史成功不能替代本轮真实结果。

### 原方向：按通知停用测试环境，等待下次明确启动（2026-11-01）

用户已明确要求现在清理AWS运行资源，并动用额外临时止费工具，待下次通知才恢复。当前唯一动作是：核对最新手工恢复的准确目标及备份，使用新的独立周期将平台/租户ECS归零、停止原Aurora和speedfeast-postgres-prod（不删除数据库）、删除本次恢复的两ALB及其监听器/规则，并核对项目VPC中的NAT/接口端点/独立EIP。保留必要网络骨架、目标组、镜像、Secret和业务数据，不删除CFN栈、不改DNS/业务账本、不新增IAM、不启动watch或恢复资源。只处理已核对的项目资源；未知写不重试，凭据失败先停止并报告，不将未执行说成已停费。后续真实结果和新备份入口在完成后补记；下方恢复完成状态保留为停用前历史。

**本轮已完成并独立核验，当前只等待用户下次明确启动。** 临时idle入口实际执行UpdateService2、StopDBCluster1、StopDBInstance1、DeleteLoadBalancer2，无其他云写；平台/租户均0/0/0，两原task STOPPED，两原数据库stopped且resource ID保持，两准确ALB缺失。额外工具核对项目NAT/接口端点均0；4个ALB托管公网EIP随删除自动释放，区域已分配EIP0、原task网卡无公网IP残留，未强删托管网络。

最新恢复备份是F:/ChatGPT_workshop/aws-temporary-idle-20261101-b（嵌套power保存最新3监听器/4非默认规则），不是旧10月31日或本日恢复脚本的重放根。独立证明F:/ChatGPT_workshop/aws-idle-independent-20261101-b/result.json，18:10:10.267Z完成，raw SHA `49284f9fae5f070ecf5401cf9d5ca41d79aa9ac7cf4f5f73e93fae52921fe2fd`；详细范围/摘要/后继顺序见[本轮停用记录](aws-temporary-idle.md#2026-11-01按用户通知再次停用已独立核验)。不启动watch/产品测试/后继部署；RDS原生7天自动启动限制仍适用，存储等费用不归零。下次按用户新通知先恢复依赖并处理ALB新ARN、DNS/listener/CFN绑定，再恢复计算，不丢弃最新备份或擅自重建数据库/密钥。

### 原方向：恢复AWS环境，由用户测试并手工通知停止（2026-11-01）

**最新结果：获准的手工恢复已完成，当前唯一继续点是等待用户自行测试或通知停用，不再代做产品测试/继续扩工具。** 两数据库available、两ALB/原三监听器已恢复、两条DNS绑定INSYNC；租户新七资源栈5867e9c0…CREATE_COMPLETE，服务1/1/0及目标healthy；平台已按用户另批的关闭部署控制器模式切换同镜像TaskDefinition:12，服务1/1/0且rollout COMPLETED，两个控制器Secret挂载已移除，网页登录/普通管理保留，批准/调度AWS按钮保持关闭。没有设置新资源到期或watch；登录/JWT/MFA时限不改。持续收费，用户通知后再停。

恢复先读F:/ChatGPT_workshop/manual-environment-restore-20261101-a/handoff-stepwise.json，raw SHA `6bdce23bcd8f91261ec80a1a1bf611cb68821b7db7f7092884801e469c871e01`。这是分步真实AWS部署回读汇总，不是产品验收；最后额外聚合读取在STS ExpiredToken即停、未读资源或写入，不能冒称额外独立汇总已通过，也不因此重做恢复。已运行资源不依赖本机Source登录保持有效。手工停用配置manual-stop.config.json默认关闭，届时按用户新通知核对新资源后执行；不用旧ALB ARN配置/旧永久槽。父CFN的旧物理ID/Outputs和平台TaskDefinition声明存在已披露的手工恢复drift，正式部署前再收敛，不为本次手工测试扩分支或改写业务账本。

用户明确要求产品测试由本人进行，代理仅恢复原项目AWS环境，不新增过期时间，待用户通知后再停用。当前唯一继续点改为：核对两份停用备份和现有RDS/ALB/ECS、已删除租户栈的恢复差异及既有自动清理触发条件，集中落实恢复所需的准确资源/引用/权限范围。只做必要的AWS状态回读，不再代做店铺/菜单/下单或浏览器业务测试，不扩部署工具、UI、探针或恢复框架。

不重放旧Review/任务/永久槽，不改写历史facts/批准/TTL来冒充新授权；不启动watch或设置新到期清理。实际重新创建已删资源、ALB新ARN/DNS及CFN/目标组绑定、取消现有清理条件或新增权限的准确差异须先列清，超出既有启动范围时另请确认。不读取Secret值/PEM/业务配置或改数据库业务状态，不为“全部环境”启动无关资源。原50USD/月为预算目标而非硬停费线，持续运行会收费，恢复前明确说明；下方旧准备点仅保留追溯。

用户已集中确认原两数据库、两ALB/监听器、平台ECS恢复1任务、原七项租户资源及对应DNS/引用的无自动到期恢复范围，允许清除本次恢复配置中的到期标签及必要定向清理条件；不改JWT/MFA期限、不改业务数据、不新增IAM、不做产品测试，接受持续计费/50USD目标不保证。新私有恢复根F:/ChatGPT_workshop/manual-environment-restore-20261101-a，原两份停用备份保持；本次从原ALB备份派生去除6项到期标签的新副本，不改原历史。

**本轮部分恢复后已停止，下一只等新的精确IAM范围确认，不重跑原恢复命令。** StartDBCluster1/StartDBInstance1均ACK，最新状态两者均available；新Cell ALB241081ab25c73320已创建并active，但ModifyLoadBalancerAttributes1返回ValidationError，原journal保留NEEDS_INSPECTION。未创建其监听器/第二ALB，未启动ECS/重建租户/改DNS；未新增IAM或产品测试。只读对照确认新ALB与备份仅idle timeout 60→30及drop invalid header false→true两项不同，旧请求还带有Describe返回的空日志桶字段，原始报错正文未保存，不能宣称唯一根因或直接重发整批属性。

既有租户CFN角色附加并以boundary使用TechlongSandboxCloudFormationExecutionBoundary默认v8；C5gExactListenerRulesTags的DescribeTags仍只允许旧ALB/两监听器下的规则。需要另批将这两条资源路径替换为本次重建的新ALB/对应监听器路径，其余Action/Statement/条件保持；现有仅v7/v8，新增版本无需删除旧版本。不得改用无执行角色的Source创建路径绕过边界。恢复入口F:/ChatGPT_workshop/manual-environment-restore-20261101-a/checkpoint.json，实际模板/DNS/角色元数据inputs.json、部分写power/journal.json均保留。继续时只接续未完成动作，不重发RDS Start/已成功ALB Create、不复位旧尝试；已启动资源会持续收费，不自动回滚或清理。详细记录见[临时恢复状态](aws-temporary-idle.md#2026-11-01无自动到期恢复部分完成)。

用户随后明确“同意这项调整”，已批准仅将C5gExactListenerRulesTags的两条DescribeTags资源前缀替换为本次新Cell ALB下对应新监听器规则前缀，其他权限/条件不变，保留旧策略版本；同时接续原已批准的剩余恢复。新接续使用独立动作记录，原ValidationError和已成功动作保持，不重放旧restore-power、不重置失败journal。不增加产品测试、业务写入或资源到期时间；其他新增权限仍另审。

该IAM调整已实际完成为v9、v7/v8保留。后续规则创建首次因Values与PathPatternConfig双字段被拒；准确CloudTrail d8f743a2…与空非默认规则只读核对证明未创建，只规范同一规则输入后创建，保留失败动作。租户首次在本地NoEcho ARN引用缺失时停止、CreateStack0；只从原TaskDefinition:11/模板恢复两个Secret引用、不读Secret值，随后唯一CreateStack成功。启动时曾503后由AWS调度恢复healthy，未改readiness/业务数据。平台旧hosted-controller租约过期使容器退出，用户另批关闭控制器常驻模式后才注册/切换v12，未延长特权租约；详见[完整恢复记录](aws-temporary-idle.md#2026-11-01手工测试环境已恢复)。以下旧“待批准/下一步”只保留前置和失败沿革。

### 当前用户指定任务：独立、可移除的临时闲置止费工具（2026-10-31）

用户已同意“保留数据库及必要免费网络骨架，测试期间按需开关运行资源”的方案，要求文档追溯并只完成剩余临时措施。既有ALB/RDS工具保留；本轮离线实现ECS/Fargate归零/恢复、明确的自动拉起来源暂停/恢复，以及可恢复的NAT/接口端点/独立EIP清理。RDS网络骨架和被部署材料引用的ECR镜像不删除，独立一次性任务不自动重放。代码隔离在临时目录/入口，正式运行模块、部署workflow与Janitor不导入它；默认关闭，不创建永久后台服务，正式上线后整体移除。

本轮只改代码、合成测试和文档/main提交推送，不调用AWS、读取凭据或业务数据、不实际停止/删除/创建/安装调度。现有原主线目标不变，临时工具不延长旧事实/TTL。具体启用、到期收尾、恢复依赖、非原子失败及移除步骤见[临时止费方案](aws-temporary-idle.md)。不要把“实现完成”说成“云端自动清理已生效”。

本轮代码交付已完成：独立入口支持idle/watch、恢复网络、复用ALB/RDS恢复及最后恢复计算；默认关闭、一次性任务不重放，不删除VPC/数据库/镜像。54项合成测试、定向零警告lint、typecheck和语法检查通过，111文件正式部署闭包9f6ceb7c…不变。watch只是尚未启动的本地独立进程，不是云端已安装定时器。实际目标配置/启用/云安装或恢复仍另审；本轮到此收尾，不自动开始任何生产读取或主线部署。

用户随后明确要求“调用一次停止后面两项收费，试是否成功”。当前转为一次实际人工停用验证：仅核对账号402010193138 / ca-central-1中的本项目ECS/Fargate和VPC收费组件，选定准确目标并保存新备份后调用临时idle入口一次，独立回读结果。必要的项目资源/来源元数据读取属于这次停用；不读Secret/配置秘密或业务数据库，不删除VPC/RDS网络骨架/数据库/ECR，不重跑已完成的ALB/RDS停止，不新增IAM或安装watch，不恢复或部署。未知写不重试，非项目/共享边界不明目标先排除并报告；具体目标、真实效果及残余费用据本轮实际记录更新。

本次实际停用已独立通过：仅UpdateService1，将techlong-sandbox-platform-web从1归零；租户集群已空闲，本区域NAT/端点/EIP为空，无网络删除。原入口如实记录公网IP残留；随后准确task/ENI只读3轮于19:19:47.973 CDT确认任务STOPPED、三项数量0、公网IP释放，不改原journal或重发写。新恢复备份F:/ChatGPT_workshop/aws-temporary-idle-20261031-a，独立证明raw SHA 1ca27b62…；[完整实际记录](aws-temporary-idle.md#随后单次实际停用2026-10-31已独立核验)。无新代码/权限/后台安装或RDS/ALB操作，不宣称全账号零费用，本轮到此收尾，未来恢复须另定准确范围。

### 2026-10-31用户单独指定的离线工具交付（不暂停主线）

用户最新澄清：不暂停部署/验收主线；本次仅编写停止指定RDS并删除指定ELB、以及启动RDS并重建ELB的工具，**不要调用这些程序或AWS**。仅做代码、合成端口测试和文档/main提交推送，不查询账号、配置/凭据/私密材料，不实际停止/删除/创建或改变现有云流程。数据库不得删除；删除ELB前的配置备份、不可保留的ARN/DNS和CloudFormation差异须在工具文档明确。该辅助交付完成后，原第3节继续点不变；旧事实/批准/槽/期限不延期，不代表任何实际清理或费用已停止。

该辅助交付已完成：[两个入口、完整用法与限制](aws-resource-power-tools.md)。22项合成AWS/本地文件测试、入口语法检查、定向零警告lint及typecheck通过；未调用两个实际入口/AWS CLI/账号API，不读凭据或业务材料。工具默认离线预览，显式execute/账号确认才可运行，RDS写白名单无删除API；ELB先备份，重建后回读及输出映射，不改CFN/DNS。既有111部署闭包9f6ceb7c…保持，未改部署workflow/权限或暂停主线；不是实际停止、恢复或费用验证。

用户随后要求“先执行停止工具，我自己查看效果”。本轮转为单次人工停止：先核对原配置中准确两Aurora集群及共享ALB，目标/身份一致、保护项得到确认后才执行；只停止RDS、不删除库/快照，只删除准确ALB及其监听器/规则，不删除父Cell栈、不扩IAM、不改DNS/ECS/业务数据，不执行恢复或安装尚未实现的自动联动。必须保存完整备份及真实journal，不能将提交ACK当已停费，CFN漂移/删除保护不绕过；原主线未被设置暂停状态，旧事实不延期。

本轮新只读现状发现样例中的techlong-sandbox-cell-sandbox-1数据库集群已不存在，未对该目标写入；实际剩余Aurora为techlong-sandbox-express-d001，并有一个原先明确排除的speedfeast-postgres-prod独立实例。用户本轮再次明确批准也暂停该prod实例。实际停止清单仅这两个现存数据库及两个已核对标签/ARN的techlong-sandbox-cell-sandbox-1与techlong-sandbox-platform ALB；两ALB删除保护均为false，不修改保护。明确实际删除ALB的范围包含既已披露的CFN漂移/新ARN/DNS恢复影响，但不更新或删除CFN栈/DNS/ECS；本地配置F:/ChatGPT_workshop/techlong-aws-cost-stop-20261031-a.config.json，备份目录F:/ChatGPT_workshop/aws-cost-backup-20261031-a。自动到期联动仍未接入，本轮不得据此声称它已生效。

</details>

## 1. 唯一主线与完成标准

按以下顺序交付，不以新增模块数量或测试数量代替结果：

1. **整轮真实部署闭环**：T4 取得获批环境的安装、逐库切换和最终公网入口与私有数据路径回执。T5 才把实际租户资源、服务健康、配置和激活回读与正式开通的同一笔订单对齐。Inspector 在本单 Web 子进程内独立回读资源，记录为技术自检。历史 Sandbox 路径的完成标准为准确任务的 Review → RunOnce → 独立 Inspect，该标准及其证据继续用于追溯原执行。
2. **完整产品验收**：客户端、服务端和数据库连通，覆盖所选交付场景的真实业务流程。固定 sandbox、已初始化租户的恢复成功不能替代新租户首次部署、版本更新或完整产品验收。
3. **整套系统 AWS 正式交付**：落实平台/租户应用及最终数据库承载、域名与 HTTPS、登录/支付回调、日志、备份恢复和整体费用。GitHub Actions 沿用已确定的软件构建和发布方案，SaaS 首开按新方案在 ECS 执行。不安装本地 Docker Desktop，不用 Sites 上线。

AWS 部署由平台基础设施栈持有一个私有 Amazon RDS for PostgreSQL 16.14 实例。控制库与租户库在同一实例内使用独立业务数据库和角色。各源库按批准范围分别切换，保留历史兼容记录及回退依据。AWS 切换后，SaaS 本地开发和测试继续使用现有 Neon 测试库。既有预算目标为 50 USD/月。现行基础小计按正式变更及实际获批用量核对，并单列与预算目标的差额。限时验收结束后，按实际在用资源核对常驻费用并按准确范围审核清理。[现行费用口径](saas-first-open-shared-alb-rds-change.md#cost)

## 2. 历史：2026-10-27 轮次收尾

<details>
<summary>展开原收尾记录（不作为当前执行指令）</summary>

本节保留原结果与时序，已不是当前阶段；唯一继续点见本页顶部。

| 事实 | 结论与边界 |
| --- | --- |
| Review `40607422851` | GitHub completed/success；仅两份固定版本结果/manifest的SHA核对通过，未重建完整Review证明、未写后继账本 |
| 原窗口 | 温尼伯10月27日19:16:17生成；claimBy 19:31:17；保留8分钟执行及2分钟发布启动预留，最晚衔接19:21:17；原时间不改 |
| 后继处理 | 因窗口不足停止，未读取配置/连接Neon做后继准备，未发布或调度RunOnce；旧Review槽保留占用，不重跑 |
| 最小连续衔接修复 | 提交 `b4fc2dfdef9b3a2de010dfeb7b01cdfd4c53f5f2` 已推送main；76项本机相关测试、类型/lint及[准确CI40610066977](https://github.com/veinyyxy/TechlongSoftware/actions/runs/40610066977)通过 |
| 修复实际能力 | 新的预先外层SHA批准后，可单次调度Review，等待本人GitHub批准，再同进程核验并执行原三写与独立回读；**不自动调度RunOnce，不复活旧周期** |
| 本次手册收尾 | 只整理准则、状态和证据索引；不再追加运行时功能、离线模拟或生产操作 |

历史原件继续保存在本地私有目录，不复制业务正文/私密值到Git：

- 停止证明：`F:/ChatGPT_workshop/techlong-a604-review-timing-stopped-verified-20261027-a.json`，原始字节SHA `64609e78be6c76bd5f70e98380692263c6b6fa793c08c925955adc34f721a5ff`。
- 代码验证：`F:/ChatGPT_workshop/techlong-a604-continuous-review-code-verified-20261027-a.json`，原始字节SHA `753ec16ae096f10d9615e7928dfe9dbb733d5870f1f66f145448c2a00638fe1c`。
- [连续衔接实现、预算及完整风险](aws-auto-deployment-a604-continuous-review.md)。旧失败、原件和全部永久槽保留，文档归档不代表删除、撤权或云资源清理。

</details>

## 3. 历史：后端恢复、部署与验收准备沿革（2026-10-27 至 10-31）

<details>
<summary>展开原阶段记录（旧当前/待批/下一步均不再生效）</summary>

以下为原阶段原文与证据索引，不构成当前读取、修复或部署许可，不重放旧命令/批准。唯一继续点见本页顶部。

用户已明确同意按此方向准备。**本轮仅检查本地代码与已保存真实原件，准备一次最小后端恢复及其后的单设备租约/店铺菜单验收顺序**；优先复用原数据库、镜像、共享Cell、域名和现有受审执行合同，不新增部署框架/探针/UI/F3c9，不重做已经证明的自动部署能力。缺少的新现状、合法请求/来源或云副作用先列清，不猜值、不创建新固定任务分支，也不重放成功job或旧批准。

这次方向批准不包含生产读取、配置/私密使用、数据库连接、创建任务/上传包/来源发布、调度或恢复部署。先形成可追溯的具体复用清单/最小缺口与集中时序；新增事实读取、必要请求/绑定及实际恢复均准确另审。材料未齐不启动资源短窗口，不把新材料/新任务号当作新授权或声称无需执行安全合同。

本轮[最小恢复方案、七资源复用表、时序和最新结果](aws-backend-integration-preparation.md#当前最小后端恢复准备2026-10-31)已备齐。用户另允后，新a已完成STS1/AWS元数据62/GitHub GET9、配置1/验证TLS Neon只读连接1/SQL18：准确七资源全退役/ECS空闲，角色/镜像/固定版本元数据和14任务22计划17批准17尝试完整基线/保护保持。没有秘密值/PEM/HMAC/S3正文/DDB项/Aurora、业务/云写或新任务/调度；新事实准备只到今天15:00:54.601 CDT，旧时间不延，部署窗口未启动。

用户另允后，已用Source STS1＋固定VersionId S3 GET1补齐1704字节provider-after原件（SHA061de4bc…），原assertRetirement及continueCloudContextV5的最新成功续接均真实通过；无其他生产读取或写入，不修代码/放宽guard。已仅本地生成725384字节canonical待审包数据候选aed6bd22…，PENDING/未上传/VersionId=null，运行编译仍待事实批准，不代表已创建请求或执行能力。

**最新c补核已另批并通过，下一唯一动作只在本地装配原调用并封存请求/包写入审批，不再读取生产。** 11:22:44.161–11:22:50.922 CDT，官方CLI凭据解析1、准确Source STS1/HTTP1、准确HEAD1/HTTP1、配置1/验证TLS只读连接1/SQL19：包键404且无delete marker、候选6fb9…/去重键全库计数0，14/22/17/17完整业务/保护不变。无Secret值/PEM/HMAC/S3正文/DDB项/Aurora/GitHub或业务HTTP、所有写/新job/槽/上传/来源/dispatch；不推断旧SDK错误的唯一原因。原factsAt和今天15:00:54.601 CDT终点不重计，部署短窗口未开。

恢复 `F:/ChatGPT_workshop/techlong-backend-restore-target-readonly-20261031-c/checkpoint.json`，raw SHA `e26874d808214dc83d8a8cc32ca814078253c2280e44aad4538df0d9d0527799`；七记录/实际完整基线、原包/四空槽/111闭包已本地独立核对。**仅纯本地复用原单INSERT→独立完整回读→条件PUT→固定版本GET，绑定这份候选/事实/字节/停止规则，才封存准确写入SHA；实际SQL/S3写另批。** 事实批准/实际新job/VersionId/执行SHA仍null，不重跑c、不生成假APPROVED或开新执行器/分支。具体结果见[补核c实测](aws-backend-integration-preparation.md#最新补核c已通过只准备写入审批)。以下候选/a/b的“待允/下一步”均为已完成沿革，不再作为当前读取指令。

**本地候选已固定，下一唯一动作只等待一次最小空位补核许可**，具体准确目标、上限及风险见[本轮候选和补核范围](aws-backend-integration-preparation.md#本轮候选已固定仍缺一次最小空位补核)。候选 `job_6fb9d85ee3c3d0b9642d67df` 仅为数据绑定，不是已创建任务或新的固定任务执行分支；原单INSERT编译及PENDING拒绝校验通过，包仍725384字节/aed6bd22…/未上传。尚未观察全库候选/去重键缺失和准确新包键HEAD，不能封存可执行SHA。

拟另批Source STS1＋准确S3 HEAD1、配置1/验证TLS Neon只读连接1/SQL最多45，核对候选空位及完整14/22/17/17基线保持；无S3正文/Secret值/PEM/HMAC、写入/槽/上传/来源/调度或部署。本轮纯本地准备上述实际副作用均0，事实批准/实际新job/执行SHA仍null；原五小时截止今天15:00:54.601 CDT不因候选生成延长，不开短资源窗口。恢复 `F:/ChatGPT_workshop/techlong-backend-restore-write-material-20261031-a/data/checkpoint.json`，前置事实/固定原件/全部旧记录保持，不重跑准备或读取。

用户已允许该补核，但a在LOCAL_INPUTS的临时本地断言停止：旧保护查询以WITH开头，配方错误要求首词SELECT；**STS/HEAD/配置/TLS/SQL及写/槽均0**，未取得空位事实、不重跑a。仅本地已改为既有查询文件和两条查询的准确SHA，SQL/工程运行代码/只读事务不改；b只语法和差异核对，未执行。下一唯一动作只请求新b同范围读取许可，不先调用生产或要求刷新。恢复 `F:/ChatGPT_workshop/techlong-backend-restore-target-readonly-stopped-20261031-a.json`；完整范围/原件见[补核停止记录](aws-backend-integration-preparation.md#补核a本地停止未调用生产)。候选/包/全部旧记录及原15:00:54.601截止保持。

用户另允后，新b于11:16:36–11:16:37 CDT在SOURCE_STS的CredentialsProviderError停止：STS尝试1/HTTP0，HEAD/配置/TLS/SQL及所有写/槽/调度0。不能据此断言登录已过期或profile变化；a和b均保留、不重跑。恢复 `F:/ChatGPT_workshop/techlong-backend-restore-target-readonly-20261031-b/checkpoint.json`，raw SHA `c6a51f68781c789d881d2d28c02e6bbfaff87bfe33066350b84d5268acbcd8fd`。**下一唯一动作只请求新记录同上限、用官方CLI解析同一Source的读取许可**，不盲目重复SDK或刷新登录；具体凭据内存/端点边界见[本轮凭据停止及下一范围](aws-backend-integration-preparation.md#补核b凭据提供器停止未发出sts-http)。目前没有空位证明/事实批准/新job/写入SHA，不先读生产或改工程运行代码，原15:00:54.601截止不延长。

用户刷新Source并另允新一轮同范围后，**新b于温尼伯10月31日09:29:53实际确认准确Stack UUID64fe0920…为DELETE_COMPLETE**，已在栈查询后立即停止。实际STS1/元数据1，ECS/HTTPS/Secret或配置/数据库/业务与云写均0，不使用剩余4次元数据或两次GET继续排查。仅证明准确栈状态，不证明ECS/全账号资源全无或零费用，未查询删除操作者/原因。

当前无法生成或执行有效的设备租约清单；租约草案保留，用户已同意只准备最小后端恢复方案，仍须按具体资源/新窗口另审。原数据库/镜像/域名的当前状态未重新验证，不自动重建/续期、不重放已成功job或旧Review/整轮、不为此扩工具/F3c9/UI。此前部署成功事实不改写为失败，产品验收仍未完成。

恢复证据 `F:/ChatGPT_workshop/techlong-buyer-device-state-20261031-b/run/result.json` raw SHA `f133996048ecf494e53924b6e0e1309245ab1285c564d8017e40327285c1bb84`，3份本地记录摘要已重建核对；旧a失败和已取消保留提案均保持。AWS DeletionTime字段06:53:37.771Z不当作删除完成时间/操作者证明。以下租约准备及读取停止记录保留追溯，不是旧许可的重放入口。

用户最新明确取消改时间，回到原主线。**不执行09:00保留方案或SHA `65f52068c4fdcd06c1e00a4ac7f9e829a17dca4ca94eb7618590f5899520ef4a`**，不再等待该批准。它从未获准写入；CreateChangeSet/ExecuteChangeSet/标签续期均0，原件只作追溯、不删除或覆盖。原01:34:42.313事实和01:47:54工作负载期限保持，准备草案不延长它们。

原定仅用本地已存材料准备[单设备访问租约审批草案](aws-product-acceptance.md#单一测试设备正常访问租约审批草案)，草案本身不授权生产读取、私密使用、业务请求或云写。先批准并验证同一个正常测试设备的访问租约，再另定店铺/菜单验收范围；不把其余请求暗中并入租约批准。无需修代码、扩大并发配额、扩工具/探针/UI/F3c9或自行新建任务。

截至本次恢复，原事实/意图已过期；此前栈稳定的观察不是当前可用证明。未来实际执行前须另获限定现状读取及有效执行窗口；若旧承载已删除/正在删除则停止报告，不自动恢复/重部署/续期。**本地草案不启动短窗口，也不是可执行新SHA**，待用户额度恢复并准备好后才绑定新事实；不得重放5353d319、整轮或已取消的65f52068。

用户随后以“开始”批准一次STS1＋元数据最多5＋health/ready各1的最小现状核对。新a在首次身份核对报告CREDENTIALS_EXPIRED即停止：STS尝试1，资源元数据/HTTPS/私密值/数据库/所有写均0；没有取得当前资源事实，不能判定仍在或已删。原件 `F:/ChatGPT_workshop/techlong-buyer-device-state-20261031-a/run/result.json` raw SHA `f4bd01ffff26fe988a63da3e3cfa0f5ef6418c1036e22195bb0198a3f2e5fc8c`。下一只请用户刷新Source并允许新一轮同范围读取；不重跑a、不沿用未用预算或追加诊断，不扩租约/云写范围。

### 已取消的09:00保留方案（仅追溯，不执行）

用户明确确认目标为**今天2026-10-31 09:00 America/Winnipeg（CDT，14:00 UTC）**。现已按其新许可完成STS1＋AWS元数据12，无重复请求、私密值/数据库读取或云写。准确栈CREATE_COMPLETE、七资源稳定、模板匹配，ECS revision11/1任务；旧ExpiresAt仍01:47:54，租户清理计划ENABLED/15分钟、Cell计划DISABLED。一次租户并发响应未成功保存，限制保持未知，不追加读取或假定清理器不会执行。**尚未续期。** 不开新部署周期，不扩执行器、UI、探针或F3c9。

当时准备了[标签延续清单与完整风险](aws-product-acceptance.md#保留至09点的最小准备2026-10-31)，SHA `65f52068c4fdcd06c1e00a4ac7f9e829a17dca4ca94eb7618590f5899520ef4a`；现已由用户取消，从未执行。以下原范围/时序只供追溯，不再等待批准或读取/写入：最多CreateChangeSet1＋ExecuteChangeSet1，额外STS2/元数据65；栈及四处资源ExpiresAt、20参数UsePreviousValue；原最晚启动01:27:54 CDT、写截止01:42:54均不复活。

原SOURCE事实01:34:42.313、原执行批准和完成回执中的01:47:54意图均保留，不把旧事实/批准延长到09:00。新的保留操作须独立记录，不修改旧任务/回执/私密包/来源。09:00恢复业务验收仍需当时的新事实及准确业务范围批准，不重放5353d319或整轮。

纠正“TTL不会自动销毁”可能造成的误解：`ops/aws-sandbox/lambda/janitor.cjs` 的既有清理路径会检查栈ExpiresAt并可DeleteStack；本次已实际核对租户函数Active、扫描计划ENABLED，历史也观察到其删除。**旧01:47:54到期后可能自动删除；保留变更未执行前不能保证保留到09:00，也不能保证自动清理/停费。** 不以关闭全局Janitor或改IAM规避期限。

仅本地准备的[保留范围、原只读核对与停止规则](aws-product-acceptance.md#保留至09点的最小准备2026-10-31)已经取消，不是当前继续入口；下方已完成部署/验收记录仍是历史事实。

用户批准整轮 `2cb0a046744fadf20bbc3aa7060934c0f11adc3e96c5e283ede35fd0566785bf` 并本人完成三次GitHub环境审批后，同一 `job_36735d0b9201afabd681b061` 的 Review `41169905634` → RunOnce `41170142255` → 独立Inspect `41170837582` 已真实通过，最终 `WHOLE_CYCLE_INDEPENDENTLY_VERIFIED`。执行源码b79615cd、准确CI41167545929、reusable981c3af及111闭包9f6ceb7c…保持；没有新增IAM、重试、删除或再发布来源。

本地从59份真实原件重建最终attestation、固定版本对象、完成业务及完整历史通过。恢复入口 `F:/ChatGPT_workshop/techlong-reviewed-cycle-run-2cb0a046744fadf20bbc3aa7060934c0f11adc3e96c5e283ede35fd0566785bf/executed-verified.json`，raw SHA `93b96f9ac012cb2ecac3696e2ea598dd490aeaf2e05d3340f96fc51d7313bec8`；[准确runs、资源、次数与费用边界](aws-auto-deployment-reviewed-cycle-observed.md#2026-10-31买家来源后端整轮已独立通过)。七个整轮槽永久消费，禁止再RunReviewed/重跑准备或旧读取、不复位槽。源码冻结在进程退出、最终证明及本地重建后结束，本轮后续仅正常记录文档；文档HEAD不是新的执行源码或CI。

一次CreateStack/7资源、两次认证GET、同一任务succeeded/attempts1/max1且租约清空，13条旧任务/原19计划14批准14尝试及其他业务/保护保持。Inspect无云写、数据库写或控制私密包读取；最终证明未额外导入Inspect账本，`finalLedgerProofImported=false`。不为ACK标签扩UI或proof导入支线，`wholeProductAccepted=false`。

**下一唯一动作：准备现有买家客户端、准确后端及租户数据库的有限店铺/菜单业务验收，并单独安排准确资源清理审核。** 复用buyer.sandbox.techlong.cloud与first-acceptance.sandbox.techlong.cloud，不新建任务/镜像/来源/部署框架，不重做已经通过的整轮。任何新HTTPS/认证、Secret或配置使用、数据库连接/业务写、清理仍按准确范围另审，不沿用整轮未用预算。订单、支付和完整产品上线尚未验收。

本轮5353d319…已按另批范围实际读取后停止：静态/健康200和CORS204通过，店铺400与源码BUYER_DEVICE_ID_REQUIRED完整响应长度/SHA精确匹配，菜单未调用；签名验证尚未到达。实际STS1/Secret1/GitHub公有参数1/HTTPS6，租约写分支未进入，没有重试。恢复 `F:/ChatGPT_workshop/techlong-buyer-business-read-20261031-a/stopped-verified.json` raw SHA0224e353…，22原件已封存。下一只[准备单一正常测试设备租约及店铺/菜单范围](aws-product-acceptance.md)，新的私密使用/请求及租约写须新批准；不改并发额度/绕门禁或重部署，不重放535及其未用预算，不扩代码或UI。

原工作负载意图至 **2026-10-31 01:47:54 America/Winnipeg（CDT）**；源事实仍至01:34:42.313，两者不互相延期。已有清理器可能按标签删除，但TTL/标签不保证及时销毁或停费，资源可能持续计费；50 USD/月不是硬上限。09:00保留目标已取消、从未执行；若准确栈已删除/正在删除则停止业务执行准备，不自动重建、续租或假定停费。

### 来源发布前准备沿革（下方均已完成，不重放）

本轮仅从d3379c83…实际请求/包执行证明重建36735d的来源草案和发布范围，无生产/凭据/配置读取、连接、Git对象/ref写入、来源选择、槽或dispatch。新SOURCE仍UNPUBLISHED/PENDING、publication authority/factsApproval/发布SHA均null，三文件/trust未改。候选材料只认 `F:/ChatGPT_workshop/techlong-buyer-accepted-publication-material-20261030-a/checkpoint.json` raw SHA `907e0b15423160438e451699f9121eec92d2368cbf0b01d4edf926f4ec5cb147`。

原编译器以REAL_REQUEST_EVIDENCE证明：20:36的请求前事实不能覆盖21:09的请求后独立回读；accepted路径又要求profile与acceptedContinuation的事实一致。**不改代码或guard**：另提明确待批的事实衔接证书，保留20:34:42.313事实起点与10月31日01:34:42.313 CDT五小时终点，只将databaseCheckedAt/observedBy绑定已保存的真实独立DB采样21:09:41.071。旧request/upload authority39a06e95…和已上传字节/版本不改，不把旧2bff批准当本次事实批准；PENDING新证书仍被原适配器拒绝。

下一仅等[来源事实衔接＋发布前只读准备](aws-auto-deployment-reviewed-cycle-source-publication.md#本轮36735d只批准事实衔接和只读准备)的准确SHA确认：最多STS1＋AWS元数据12＋GitHub GET20、无.env/Secret值/PEM/HMAC/S3正文或SQL、无云/数据库写、无Git对象/ref写、槽或调度。实际读取全部通过后，才由该新SHA在本地派生两项事实批准并用原编译器重建不同的publication authority；原request authority不可重写，元数据新采样也不能延长原有效事实。

准确待批准备SHA只认 `F:/ChatGPT_workshop/techlong-buyer-accepted-publication-preflight-20261030-a/prepared-verified.json` 实际生成并匹配。封存后冻结main/本机入口；当前源码/CI只是a221a24/41141437220，最终parent的准确无AWS CI尚待该许可中的GET核对。事实绑定及只读通过后，才生成原三文件未引用Git对象及唯一trust pin的**另一份实际发布清单**，仍另批；不提前发布、部署或扩功能。

### 请求/包完成及来源准备沿革（不重放）

用户明确批准2bff9ccd…后，执行来源e7ff6e4（工程运行代码a221a24/准确CI41141437220）已完成同一候选36735d的单次held请求及不可变buyer包。实际请求requestedAt为21:09:34.875 CDT，COMMIT明确成功；另一验证TLS连接于21:09:41.071采样独立回读通过。只有一条新pending/attempts0/max1/MAX_SAFE_INTEGER hold且无lease的请求，全部13旧任务/部署outputs/19计划14批准14尝试/保护保持，无新成功部署回执或控制账本写。

随后一次IfNoneMatch条件PUT及独立准确版本GET通过：621945字节5485a0c9…包，真实VersionId `B_vILxjLmVVu_WKDnoXmPDdq3HyndeZS`。新能力SHA39a06e95…不同于历史basis，来源approved字段仅按已批准外层SHA明确派生；历史basis/事实/TTL不延期，新事实仍仅至10月31日01:34:42.313 CDT。

实际STS4/桶安全元数据6/准确HEAD2、配置2/TLS2/SQL77（writer56＋独立21）、原INSERT1/PUT1/固定版本GET1、四个永久槽已消费；旧行更新、IAM/Secret/工作流改变、Secret值/PEM/HMAC读取、承载创建、dispatch及重试均0。运行时/BUYER_SOURCE/BUYER_PUBLICATION_SOURCE未启用，没有实际部署或整套产品验收；私有对象及既有资源可能计费，不自动清理。

恢复只认 `F:/ChatGPT_workshop/techlong-buyer-accepted-request-upload-20261030-a/executed-verified.json`，raw SHA `d3379c834f474a5c100ed368557820b2a52d0a9c2529e43b68b50ca784709eba`，绑定实际writer/完整独立state/ACK/Inspector/四槽及本地approved来源重建。已批准风险原字节另存同目录approved-risk.md，与e7ff6e4版本一致。执行成功证据重建后结束本轮来源冻结，仅正常记录结果；不重放准备器、执行命令或验证器，不复位槽。

**下一唯一动作只准备必要的原caller/reusable/operator来源和既有角色唯一trust pin发布清单**：使用实际请求/新authority/准确包VersionId及原111闭包，复用原发布器，不追加功能或权限。先从本地已存真实原件备齐材料；新增云/数据库读取、实际受保护发布、后续同任务Review→RunOnce→独立Inspect及有限买家验收均准确另审。当前不调度、不部署、不延长现有事实/TTL，wholeProductAccepted=false。

### 请求/上传批准与执行前的沿革（已完成，不重放）

Source刷新并另允同范围后，新独立b于20:34:42.313–20:36:25 CDT完成：STS1/HTTP1、AWS元数据73（含准确HEAD）、GitHub GET9、配置1/验证TLS1/只读SQL21，所有写/槽/调度0。候选36735d和去重键、准确包键仍缺失，完整13任务/19计划14批准14尝试/业务准入/保护与原完整基线一致；共享Cell、角色/固定Secret版本元数据/镜像/DNS/前端匹配，未证明全账号零费用或产品验收。

本次是新许可下的真实新观察：事实20:34:42.313 CDT起5小时，仅到10月31日01:34:42.313；最晚写启动01:19:42.313。旧14:43事实/旧basis/claim/TTL不延期，a失败和全部旧槽保留。恢复 `F:/ChatGPT_workshop/techlong-buyer-accepted-facts-readonly-20261030-b/checkpoint.json` raw SHA `34a67ae565e2e2834615f2df59e538e8dd3b490b233fd7e83b6f101db5e61da1`；新PENDING来源复用同一候选及621945字节5485a0c9…包，原适配器仍拒绝PENDING，没有创建实际APPROVED事实/能力或请求。

最终本机调用仅装配原单INSERT/完整reader/条件上传器和独立Inspector，不新增工程运行模块或固定任务分支。21项本地调用边界检查通过（合成端口，不是线上验收）；明确新authority而非过期basis、pg_catalog/UTC、单调30秒、DB绝对时序、未知不继续。准确执行SHA只认[受限执行包](aws-backend-integration-accepted-request-upload-review.md#本轮准确执行包待批)对应 `F:/ChatGPT_workshop/techlong-buyer-accepted-request-upload-20261030-a/prepared-verified.json` 实际生成并匹配；不存在即尚未封存。封存后冻结main及本机调用，只等用户新SHA批准，不再追加读、开短部署窗口、扩兼容功能或自动执行。运行代码仍a221a24/准确CI41141437220，后续纯文档HEAD与本地调用检查分别记录，不冒称新HEAD已跑该CI。

### 本轮新事实取得前的沿革（不重放）

当前先读[受限调用配方、完整风险及停止规则](aws-backend-integration-accepted-request-upload-review.md)，下方旧“下一步/尚未”保留追溯，不重放。最小兼容源码a221a24及准确无AWS CI41141437220已通过；仅本地保存候选job_36735d0b9201afabd681b061与621945字节bundle（5485a0c9…），无真实请求/上传/来源选定。

另批b于19:40 CDT只读证明准确候选/去重键和对象当时缺失，完整13任务/19计划14批准14尝试/准入保护保持；实际STS1/HEAD1/配置1/TLS1/SQL17，零写/槽/调度。原14:43事实仍19:43:48.735截止，15分钟预留后的最晚写启动19:28:48.735早已错过；b补核不重计完整观察，不延期历史basis或TTL。恢复b检查点raw SHA 28cff80bfbef9db6a9aa11b34436e954c3a6f034b837421435b2db64129c0691。

本轮只封存既有编译器/reader/条件上传器的调用合同和风险，不新增执行器/固定任务分支、不读生产或凭据、不创建APPROVED facts/能力/任务、占槽、上传或dispatch。下一唯一动作是材料真实封存后，在用户准备好继续时另审一次新限定事实采样；完全保持才绑定最终本机调用/准确执行SHA。材料摘要不当执行SHA，历史本机b236脚本不可直接用于新候选。后续请求/包、必要来源发布、同任务整轮和有限业务验收仍依序准确另审，不先开短窗。

用户随后允许一次新限定只读（STS1/AWS元数据75/GitHub GET10/配置1/TLS1/SQL45）。新a于10月30日19:54:27.758 CDT在首次Source凭据提供器即停止：CredentialsProviderError、STS尝试1/HTTP0，其余读取全部0；所有写/新槽/调度0。尚不能证明具体原因或会话一定过期，没有取得新事实，也不沿用未用预算。恢复 `F:/ChatGPT_workshop/techlong-buyer-accepted-facts-readonly-20261030-a/checkpoint.json` raw SHA `173f0f8ff9c3b3489f818e05e8437a2c5bc3a943ce08658ad67eb105f737d637`，绑定scope/result/配方三原件。result中按启动时刻计算的候选五小时日期不是有效新快照，检查点有效事实截止为null，旧事实不延期。

下一只请用户完成Source登录并另允新一轮同范围只读；不重跑a、不猜凭据内容、不追加诊断请求或生产读取。本次运行HEAD103b9ff、准确代码CI仍a221a24/41141437220；后续文档提交不是新的运行代码CI。新事实、执行SHA和写入继续保持未产生。

### 已完成沿革（不作为当前执行指令）

用户批准88851603…的新独立b尝试后，执行HEAD d3b1bd2（仅文档；运行源码1df93f6/准确CI41110332862）于温尼伯14:03:25.788用真实DB时钟单次提交退役；另一TLS READ ONLY连接及本地原件重建均通过。准确b236已canceled、三lease=NULL、updated_at/completed_at=实际退役时刻；仅一行六字段，payload/attempts/错误字段/dedupe、部署/outputs、其余12任务、19/14/14账本和保护摘要全保持，无新成功回执/任务。该部署13任务均终态、无租约；原失败不会被改写为部署成功。

实际STS1/元数据4、配置2/TLS2/SQL40、UPDATE尝试1且COMMIT成功、AWS写/dispatch0。写前准确栈DELETE_COMPLETE、服务INACTIVE/0任务、目标组缺失；本轮没有删除云资源或新增权限。旧a目录/两个消费槽、全部旧记录及b的两个新消费槽永久保留，不重放/复位。恢复 `F:/ChatGPT_workshop/techlong-buyer-retirement-execution-20261030-b/executed-verified.json`，raw SHA `0b90ec1515f5a311e44a46a75a7e089727101e2a9565d8cae37b37bf05cffc14`；真实结果重建后结束来源冻结，仅正常记录结果，后续文档HEAD不冒称新代码CI。

下一唯一动作回到主线：集中准备新的合法后端联调请求、原镜像/数据库/域名复用与必要来源绑定（含已写但未发布的buyer任务摘要阶段修正）、Review→RunOnce→独立Inspect及有限业务验收的范围和时序。当前不创建请求/资源、不读取生产、安装权限或部署；新的必要事实读取、业务写、来源发布和整轮仍准确另审。不再追加退役/时钟/探针/通用恢复框架或固定任务分支；不能复活已取消b236、使用已删UUID或把本次17:47退役窗口当新部署事实授权。旧deadline/TTL/basis不延长，新部署需新的受审事实/请求/来源和TTL。

本轮已将[集中顺序、复用点与硬No-Go](aws-backend-integration-preparation.md)收拢到原准备文档：旧buyer originalProfile硬截10:08，代码取min不会因新外层facts自动续期；退役指纹不是新完整准入/历史snapshot。先获得一次新限定只读事实，再由既有受审编译器证明新合法basis/上下文可用，过不了就在请求INSERT前停止给最小差异，不放宽旧expiry。当前执行SHA/新候选/请求/VersionId/发布证明均未产生，没有新运行代码或生产调用。

用户已允许上述一次限定只读准备，10月30日14:30:28 CDT在首次官方SDK STS核对即返回CredentialsProviderError并停止；实际STS尝试1，其余AWS元数据/GitHub/配置/TLS/SQL全部0，未取得新的完整快照或合法basis，所有写/新槽/dispatch0。失败记录不重跑，未用预算不自动延用；恢复 `F:/ChatGPT_workshop/techlong-buyer-next-cycle-readonly-20261030-a/checkpoint.json`，raw SHA `1fd4f1c0f38e6688884d86732293a77579387625438a81aae376a4af12a905c1`。仅证明本次凭据提供器失败，不推断具体失效原因。

Source刷新后，另批新b仍在首次STS以通用Error停止；只有STS尝试1，其他读取/写/槽0，具体原因未保存，不能断言仍过期。用户随后明确允许独立一次官方STS诊断并在成功后继续剩余范围：新c于14:43:48–14:45:35 CDT通过准确IAM身份，实际STS1/STS HTTP1、AWS元数据72/75、GitHub GET7/10、配置1/TLS1/只读SQL20/45。b与c合计STS尝试2，不隐去失败、不重放a/b；c在获准的沙箱外网络环境运行，仍不推断此前错误的唯一原因。

新完整13任务及19/14/14账本、准入与保护已核验，b236退役/其余旧记录指纹保持；准确两个旧UUID均DELETE_COMPLETE、同名栈不存在、ECS空闲，原Cell/角色策略/三固定Secret版本元数据/镜像及前端CDN匹配。没有Secret值/PEM/HMAC/S3正文/DDB项/Aurora读取，云/业务写、新槽、dispatch0。恢复 `F:/ChatGPT_workshop/techlong-buyer-next-cycle-readonly-20261030-c/checkpoint.json`，raw SHA `39265446c789e878858776f6586b2b0c6f8b95c35f004bd2f3d2ca4a278458d2`；14原件仅本地私有保留。真实观察准备5小时至今天19:43:48.735 CDT，不延长旧basis/TTL。

**下一唯一动作先取得最小兼容代码范围的同意，不再追加在线核对或创建请求。** 本地旧genuine basis归档重建通过，但当前真实DB时刻被原expiry guard拒绝；完整已验收a00后继链及当前最新成功回执匹配，而将新完整状态交给旧9db锚编译器被LATEST_EXPIRED_RECEIPT拒绝。现有buyer路径强依赖仍有效的“未验收恢复basis”，不能合法承接已验收后继的新周期。只提议在现有buyer适配及必要composition/publication校验中区分“历史溯源”与“新已验收续接事实”，加对应现有回归；不删旧expiry/min保护、不重计原件、改冻结110或新增执行器。具体最小范围/停止条件见[集中附表](aws-backend-integration-preparation.md#新事实已取得但已验收续接仍no-go10月30日1445-cdt)。未获同意前不改运行代码；新候选/合法basis/请求/执行SHA仍null，后继实际副作用及三次本人GitHub审批另审，不提前开窗。

**本轮用户已明确同意上述最小兼容修复与测试。** 仅改原buyer适配、必要composition/publication校验及对应现有回归/文档，保留旧basis/冻结110；不读取生产或私密材料、不创建新事实批准/请求/执行槽、不发布来源或部署。上段“先取得同意”现为批准前记录，不再次征求同一代码范围。准确源码/CI完成后只准备后继受审材料，不自动使用已过期快照。

本轮已在原三个模块实现独立的 `buyer-accepted-continuation-authority/v1`，旧basis只重建历史溯源且原expiry保持；新能力有不同摘要、明确另批的五小时事实、完整终态基线/最新成功回执、原独立验收链和七资源准确退役校验。原组合把新能力传给既有发布器，不伪造旧basis的新expiry，不改冻结110、单INSERT或整轮执行器。缺批准/过期、篡改基线/验收/退役/来源或用旧摘要冒充新能力均拒绝；默认SOURCE与publication selection仍null。

本机167项相关检查（149项buyer/整轮/包/发布/退役等＋18项旧云来源归档）、类型和六文件零警告lint通过，新增7项为合成回归，含原三模式整轮及真实SDK类的受限mock入口；不是线上部署验收。准确源码/无AWS CI只在实际通过后封存 `F:/ChatGPT_workshop/techlong-buyer-accepted-continuity-code-verified-20261030-a.json`，不存在/不匹配即尚未完成CI核验。下一只核对该CI并准备新的合法请求/材料的准确范围，不追加功能；尚无真实新facts approval/能力/候选/执行SHA，14:43准备快照至19:43仍不重计，实际读取/请求/上传/来源发布/整轮另审。

该结果仅完成阻断收尾，未证明买家/后端真实业务连通或整套AWS上线，wholeProductAccepted=false；共享Cell、数据库、前端等保留，账号费用归零未证明。

下方独立b准备、时钟修正及a轮停止全部保留追溯，不再是待执行或待修复任务。

时钟最小修正1df93f6及准确CI41110332862已封存，88项相关检查/类型/lint通过；检查点 `F:/ChatGPT_workshop/techlong-buyer-retirement-clock-fix-code-verified-20261030-a.json` raw SHA `cbc26cba387586b3d0d0be78c7bd619a09dad474d40f56b24f7883d3e4ca6acb`。用户已要求开始下一步，本轮只准备独立尝试b的准确审批清单，不读取生产或执行。旧2cddec6d清单、失败原件、目录和两个已消费槽全部保留，不重放或复位。

仅派生本地固定配方的准备/证据根a→b一个字面量；原四条SQL/reader、真实DB指纹、准确资源及全部预算保持。工程运行代码仍为1df93f6，后续仅文档HEAD通过字节/pin及仅文档差异核对复用该代码CI，不冒称新HEAD已跑CI。本轮不重建云来源或扩框架，不先创建writer/inspect执行槽。

准确新SHA只认 `F:/ChatGPT_workshop/techlong-buyer-retirement-execution-20261030-b/prepared-verified.json` 实际生成且绑定原件/修正源码/CI/配方后才有效；此前仍为null。范围仍STS1/AWS元数据4/云写0、配置2/TLS2/SQL最多80、最多原任务一行六字段canceled/清lease、独立只读回读。新一次独立永久尝试与所有实际读取/写入须用户对新SHA另批；旧批准及未用预算不延用。原12:47事实仍17:47:00.026 CDT硬截，最晚17:42启动，独立只读最多至17:52；13:38未变回读和13:53代码验证均不重计事实新鲜度或延期旧deadline/TTL/basis。生成后冻结main/本地配方，只等待新SHA确认。

以下时钟修正和已停止a轮的事实保留追溯，不是再次执行指令。

用户已明确批准2cddec6d…后，准确来源3925f5c（CI41107784637通过）于温尼伯13:38单次运行。STS1/元数据4证明准确e992栈DELETE_COMPLETE、准确ECS服务INACTIVE/desired/running/pending均0、任务空、目标组准确缺失。配置2/TLS2/SQL27；事务在BEGIN阶段取DB时钟后、进入LOCKED_STATE前停止，UPDATE提交0、写事务COMMIT提交0、云写/dispatch0。独立READ ONLY回读完整行、其余12任务、部署/outputs、19/14/14账本和保护摘要全部匹配原基准；b236仍running/1/1、旧lease未改、无成功回执。没有退役成功，不重跑清单或复位两个已消费新槽。

已存本地证据显示DB查询时刻18:38:21.435Z，比后续本机writer-result文件落盘18:38:21.215Z还晚约220.35ms，符合跨时钟比较误拒；原具体异常未单独记录，不冒称唯一错误分类或精确NTP偏移。只核对已保存证据，没有追加生产调用。恢复 `F:/ChatGPT_workshop/techlong-buyer-retirement-execution-20261030-a/stopped-verified.json`，raw SHA `7b0b7e0404f0fbf74f6f405cad98f04b495af41adcb83cc4750be1ce848c818f`；写前来源冻结已结束，仅允许正常收尾文档，旧批准/目录/槽保持不可重放。

用户已确认仅实施“本地经过时长与数据库绝对时刻分离”的最小修正与回归。本轮只改原retirement.mjs、原handoff测试及本手册等必要文档，不读生产/配置/Secret/PEM、不生成新清单或尝试槽、不执行/重跑退役。30秒从准确资源停止核对开始以performance.now单调计时；保存的DB采样原时刻不变，进入事务后用真实DB时刻重验五小时新鲜度、原lease/deadline及写截止，快照/回读的DB时序独立校验，不再拿DB epoch减本机UTC。原UPDATE SQL、行CAS、六字段限制、锁及未知提交不重试不变。

本机21项定向及完整88项相关检查、类型/零警告lint已通过（新增4项覆盖正负220ms、本机时钟跳变、单调30秒及DB倒退/超时/过期拒绝）；准确新CI仍按实际核验封存。恢复只认 `F:/ChatGPT_workshop/techlong-buyer-retirement-clock-fix-code-verified-20261030-a.json` 实际存在且源码/CI/原件匹配；旧3925f5c的CI不冒充修正后CI。该代码阶段完成后，下一只准备新的准确单行退役清单；任何新槽/读取/实际写另审，不能复用2cddec6d批准、原17:47事实不重计，原deadline/TTL/basis不延期。本轮不扩探针/恢复框架或启动部署。

下方为已完成的准备及历史，不能据其“待审/下一步”重放本轮清单。CFN/ECS停止不是账号费用归零证明，原deadline/TTL/basis仍不延长。

本轮已批准补核于温尼伯12:46–12:47完成：准确e992…栈及原七物理资源的CFN状态均DELETE_COMPLETE，完整Original模板与受审版本一致；本轮DeleteStack为0，不追查或推断删除操作者。原删栈草案必须从后继范围移除，不重发删除。未进行新的ECS/目标组缺失核对，不据此声称账号零费用。

准确b236仍running/1/1、旧lease过期且无成功回执，payload/dedupe/lease owner匹配原受审plan；其余12任务无活跃/租约。已取得服务器端完整行/六字段屏蔽行、部署/outputs、其他任务/账本/保护摘要，九控制函数及jobs保护函数摘要匹配。实际STS1/CFN3/配置1/TLS1/只读SQL14、零云或DB写/槽/dispatch。私有检查点 `F:/ChatGPT_workshop/techlong-buyer-retirement-cleanup-supplement-readonly-20261030-a/checkpoint.json` raw SHA `acab79a91cb7caf62411739a1754d2cbe54f6b0d004e9fc651a47aa5dec17b6e`。

单行退役小配方已仅在本地实现/绑定已存指纹，83项相关测试（含10项退役回归）、类型/零警告lint通过；没有生产连接、AWS读取写入或槽消费。新增模块无CLI/凭据/连接器，旧110、转移器/provider/云来源均不改。准确源码CI只以 `F:/ChatGPT_workshop/techlong-buyer-retirement-recipe-code-verified-20261030-a.json` 实际封存为准，未存在或不匹配不算通过；不得使用旧90e7174的CI冒充本轮。

本轮仅装配[固定执行包和完整风险](aws-buyer-backend-retirement-cleanup-review.md#本次待审执行包与完整风险)，不执行。发现原事务会误拒正常前进的快照时钟，只修原校验并增加1项回归，原30秒起算及事实时刻不改；84项相关测试/类型/lint及6项本地绑定检查通过，实际新CI另据真实原件核对，不冒用22476fb。原四条SELECT、TLS/身份检查器和小配方复用，无新云执行根/任务/框架。

下一唯一动作是封存准确新SHA后等待用户批准：STS1/AWS元数据4/云写0，配置2/TLS2/SQL最多80，最多改原任务一行六字段为canceled/清lease；五表短暂锁、规则检查、一次提交和独立只读回读均按新清单。准确恢复读 `F:/ChatGPT_workshop/techlong-buyer-retirement-execution-20261030-a/prepared-verified.json`；不存在或不匹配时执行SHA仍null。生成后冻结main/本地配方；不调度、不补成功、不改其他业务/账本/旧槽。当前只读许可和代码批准不能当写授权。已存事实温尼伯17:47:00.026硬截，最晚17:42启动；独立只读余量到17:52不延长写入或旧deadline/TTL/basis，不开新部署窗口。

### 已完成集中准备（旧删栈范围已移除，不重放）

用户已同意进入这一准备方向。本阶段只准备[集中审核材料](aws-buyer-backend-retirement-cleanup-review.md)，不修改任务、不删除资源、不新建任务、重放旧整轮或扩恢复框架。已有09:22限定只读证明：准确b236任务running、attempts/max=1/1、lease于08:27:46.265过期且无成功回执；准确e992…栈CREATE_COMPLETE、一个健康任务、目标healthy、health/ready均200。私有检查点 `F:/ChatGPT_workshop/techlong-buyer-existing-workload-state-readonly-20261030-a/checkpoint.json` raw SHA `2720ce4b1c9a7e05d92185bf2f747f98043d5cff65401eccab935fbe6d164029`。

摘要修复90e7174已推送，准确CI41067648595/41067648696成功；云端修复未发布。后续纯文档提交不能冒称跑过新HEAD的代码CI。原任务完成deadline09:00:41.818、TTL10:00:41、basis10:08:09.592均不延长；TTL不保证停止计费。

当前草案最多一次准确ARN标准DeleteStack，独立证明移除后才允许一次准确单行退役事务（目标canceled、清空旧lease、用真实数据库时钟记录退役，不写成功回执）；保留部署业务行、旧账本/永久槽、数据库、共享Cell、前端、镜像和历史证据。AWS删除与数据库提交非原子，任一步失败/未知不自动补齐、重试或回滚；实际写入及删除仍需新的准确SHA批准。此草案不是写授权。

现有pending转移器会插入新任务且拒绝running行，旧ready对账器还会改三行业务/写成功回执，均不能套用或放宽。仅复用其准确目标、服务器端SHA256指纹、锁、一次提交及独立回读模式来准备本清单的小配方；不新增通用执行器/接管入口。09:22快照不含整行/保护摘要及最新七资源模板，正式执行SHA仍为null。下一只等待另批一次必要只读补核（STS1/CFN4、配置1/TLS1/SQL20），完成窄配方验证后再给执行清单；不先开窗口。

### 本轮已完成摘要修复（保留追溯）

用户已明确要求“修复”，本轮只做阻断主线的最小摘要兼容修复、回归测试、文档、main提交/推送及无AWS CI；不读取生产、不发布workflow/trust、不安装权限、不恢复或重跑旧整轮。原b236整轮在provider阶段停止，不能复用旧批准或复位槽。

最新限定只读已证明：准确新栈CREATE_COMPLETE、7资源完成；ECS运行1个健康任务，镜像匹配。新任务恰为受审三来源CORS，但冻结provider仍将新任务与旧两来源投影SHA比较；仅在内存还原CORS后摘要完全等于旧pin。目标健康查询失败且未重试，原具体异常未保存，因此不宣称唯一历史根因或完整验收通过。私有检查点 `F:/ChatGPT_workshop/techlong-buyer-ecs-readonly-20261030-a/checkpoint.json`，raw SHA `490dc15ed4296641e625363315fe9ef9fd81be638f74034edcfe4924b5e88ae0`。

最小实现限定在现有buyer适配层：给原provider显式区分predecessor/created校验阶段，旧前驱继续使用原pin，新任务只使用上述准确CORS差异已证明的新pin；不改写旧110文件、历史capsule或通用执行器，不跳过摘要、健康、权限及租约检查，不增加AWS调用。新pin只能随准确源码接受后继发布审核，代码/CI成功不代表已上线或可续跑原任务。若最小修复不能保留这些边界则停止，不扩框架。

下方旧测试、来源准备和历史阶段全部保留追溯，已不是当前继续指令。修复通过后唯一后继是据真实已创建资源与未完成任务准备准确继续/处置方案，生产读取、来源发布及任何业务/云副作用仍另审；不自动新建任务或再次CreateStack。原事实/TTL不延期，资源仍可能持续计费。

本机167项相关检查（82 buyer/归档/准入、73整轮、12原SDK/provider）及类型/零警告lint已通过，新增7项只用合成投影验证阶段与失败边界。旧110摘要仍0c6f119d…，新候选仍111文件；已安装52ae2ee3…闭包不被改写。Windows沙箱使旧OpenSSL合成测试首次失败，原件/源码未改，沙箱外同12项已通过。准确提交与CI只按 `F:/ChatGPT_workshop/techlong-buyer-task-hash-fix-verified-20261030-a.json` 实际封存；不存在或失败时不能进入后继准备或声称CI通过。

### 已完成沿革（不重放）

**当前仅收尾一个旧CI测试兼容修复，不扩展发布支线。** 用户已明确同意只改 `tests/platform-recovery-cloud-v1.test.mjs`、必要文档并验证CI，撤回此前“太长就删除”的指令；不删除任何历史、资源或分支。原第186行强制当前来源等于旧a00模板，且硬接恢复信封校验/renderer，会拒绝新的b236/buyer来源。现在只在该测试中识别原生buyer协议，调用原六项绑定/来源事实校验，并用原基础workflow重建准确全文；旧历史发布断言和最终两个文件的逐字节比较全部保留。仅新增一个合成元数据回归，验证native路径及篡改事实期限拒绝，不改运行代码、权限或执行器。

18项该文件检查及37项相邻发布回归均已通过（共55项），类型与该文件零警告lint通过；旧110/111摘要保持0c6f119d…/52ae2ee3…。准确CI只按实际结果封存。恢复读F:/ChatGPT_workshop/techlong-buyer-legacy-source-test-fix-verified-20261029-a.json；**文件未真实生成或不匹配时不能声称准确CI通过**。本次用户授权允许仅为这个测试/文档更新一次main；最终提交后重新冻结，不再追加文档使准确CI失效。旧658feef/CI40971833829及AWS读取仍保留为历史，不能冒称新HEAD已经核对。

原事实绑定及限定只读已实际通过：检查点F:/ChatGPT_workshop/techlong-buyer-publication-preflight-20261029-a/capture/verified.json（raw SHA 0f2fe0e4d8d6010ab11ecacb6abadcc6fefda96e3aa1e29d5275a3cdf7e55773），实际STS1/其他AWS元数据9/GitHub15、无云写/配置/数据库读取；本地facts批准SHA27672b25…保持。只复用18:18 CDT实际AWS快照，不重计时间或重读；本次CI/main/双工作流核验最多6次GitHub GET，不调用AWS或Neon。准确CI完成即结束本测试修复，回到原三文件/单项trust发布清单准备；尚不生成或执行云变更，不重建请求/上传或开窗口。需要运行代码修改即停止另问，不借此扩功能。

**最新完成（10月29日17:47–17:48 CDT）：请求登记＋材料上传已按a8393ad2…实际执行并独立核验成功。** 来源cc52401，准确COMMIT后新b236为pending/attempt0/max1、永久审核挂起、lease为空；独立TLS回读证明12条旧任务、17/12/12账本及业务/保护完全保持。原私有桶615808字节条件PUT1及固定版本GET1通过，真实VersionId ywA1SETga2C.2JIxiHXvTcLbXimP0n_4，bundle SHA f01f9489…。实际配置2/TLS2/SQL72/STS3/桶元数据6/HEAD2；IAM/工作流/秘密值/HMAC/PEM/DDB项/Aurora/续租/dispatch/承载/重试/清理均0。[去敏完成记录](../ops/aws-sandbox/reviews/backend-integration-v1.request-upload-observed.json)。

恢复F:/ChatGPT_workshop/techlong-buyer-request-upload-executed-verified-20261029-a.json，raw SHA 4af3c72085a367a601120646fc4832315bd43946252be311585ab5d6df534a30；23份原件已本地重建，四个永久槽已消费，不再RunReviewed、重新登记/上传或复位。首次工具因额度无法完成自动审批而明确未启动；用户要求继续后核对全部槽/目录空缺，才唯一实际执行，未绕过审批。独立复核后本次来源冻结结束，允许正常记录结果，不重放已批准命令。

**本轮来源材料已用真实请求/版本重建，下一只等待[本地事实绑定＋原发布前限定只读](aws-auto-deployment-reviewed-cycle-source-publication.md#固定复用与最小差异)的准确准备SHA确认。** cycle d1fdfd0e…/profile f9319902…经原编译器/完整历史投影校验，本地SOURCE仍UNPUBLISHED、factsApproval及新Git引用为null；不把a839上传许可变成来源许可。[去敏候选摘要](../ops/aws-sandbox/reviews/backend-integration-v1.publication-material-20261029.json)只存索引，完整原件在F:/ChatGPT_workshop/techlong-buyer-publication-material-20261029-b/result.json（raw SHA f49a8945a82d28642051546d83a52714e18caa7f7af28b227574087adfcc816b）。无生产/私密读取、Git候选对象、执行槽或应用代码改动。

新准备组合仅显式批准原basis内的本地事实绑定，以及STS1/元数据12/GitHub20的现有worker/foundation/准确CI/双workflow/本人门禁/OIDC读取；配置/私钥/Secret/S3正文/数据库/云写/来源选择/dispatch均0。准确清单以F:/ChatGPT_workshop/techlong-buyer-publication-preflight-20261029-a/prepared-verified.json真实生成并匹配为准，生成后冻结main/入口；这不是发布或部署批准。随后才按真正facts/新layout准备原三文件及唯一trust pin发布的另审SHA，不重复请求/上传或扩框架。原basis明天10:08:09.592 CDT保持；后继整轮及三次本人GitHub审批另审，wholeProductAccepted=false。下方“待批准/尚无请求和VersionId”仅为本次完成前沿革，不是重复执行指令。

**本次获同意的两处代码接线及准确无AWS CI已完成**：源码cfb1408/[CI40940078691](https://github.com/veinyyxy/TechlongSoftware/actions/runs/40940078691) completed/success，16报告步骤全过。三处既有源码接入buyer真实SDK端口和原发布器SOURCE/template/prestate选择；默认BUYER_SOURCE/BUYER_PUBLICATION_SOURCE仍null，旧110与默认恢复保持。本机57定向/122相关检查（重叠）、类型/lint和--check通过；外部SDK响应为明确合成，不是生产验收。111现为52ae2ee3…。恢复F:/ChatGPT_workshop/techlong-buyer-sdk-publication-wiring-code-verified-20261029-a.json，raw SHA 84cb3a8627dffaa50047e45d9259276afa1b87b83f3a86e3df6e821f66d8db42；旧材料和失败记录保留，不重跑代码或补件。

**最新只读阶段已完成（10月29日14:39–14:41 CDT）**：另获用户限定许可后，新d记录完成STS1/AWS元数据64/GitHub9/配置1/验证TLS1/只读SQL16；完整12任务及17/12/12账本、业务/保护摘要未变，候选b236及去重键不存在，准确拟上传键HEAD404，角色/策略/三Secret固定版本元数据及本人门禁匹配。独立本地核验和原单INSERT重新投影通过，未写业务或云资源；[公开去敏摘要](../ops/aws-sandbox/reviews/backend-integration-v1.readiness-20261029-d.json)不含业务正文。恢复F:/ChatGPT_workshop/techlong-buyer-backend-readiness-20261029-d/verified.json，raw SHA 0aa14e355472379e04400d1a47f77e7972ade773cbf094303faa41b280befe55。

**本轮下一步已收拢为[同一b236请求登记/独立回读及准确材料上传的审核范围](aws-backend-integration-request-upload-review.md)**：原请求CLI是两行handoff，不用于全终态历史；固定本地配方仅编排原单INSERT/TLS读取器和原条件PUT/版本GET，不新增工程应用代码或云执行根。17项合成客户端检查通过，真实配置/数据库/AWS读取写入及槽仍0。本页及普通文档提交不是执行批准；精确SHA只以F:/ChatGPT_workshop/techlong-buyer-request-upload-20261029-a/prepared-verified.json真实生成并匹配为准。生成后冻结main/配方，下一只请求该SHA批准，不再生产读取或加功能。

新准备事实仅至今天10月29日19:39:51.491 CDT（UTC次日00:39:51.491）；本次清单最长24小时且不超过原basis明天10:08:09.592 CDT，最晚启动保留15分钟至明天09:53:09.592 CDT。执行仍实时核验完整数据库/目标桶，失败或未知停止更多写；真实请求、上传VersionId和发布回执仍null，两个源码选择仍null。请求/上传成功后才准备原双workflow/SOURCE/唯一trust pin及整轮，不开短窗口、不重复代码/补件或新增框架。以下旧快照期限及“先读取”的记录仅为沿革，不能重放；后续纯文档HEAD不是上述CI源码。

**用户现已同意仅实施下述两处最小接线与定向测试。** 本轮范围为现有buyer SDK装配、publication/publication-local来源选择及对应测试/文档；保留旧110和默认恢复路径。不读取生产、私密配置或凭据，不执行发布/部署/调度；正常代码提交及无AWS CI按既有授权继续。下方“先取得同意”是本次批准前的停止记录，不重复征求同一代码范围。

**最新13:36 CDT（10月29日）：固定provider原件已另批补齐，真实buyer后继链和来源材料已本地重建，仍不可执行。** 新记录仅STS1＋准确版本S3 GET1/1703字节，版本/完整大小/SHA全部匹配；54原件、11固定对象和原basis重建通过。完整报告用已有`providerPublicV5`投影后经原后继链校验通过，未改原件、旧110或应用代码；本地B格式停止和旧STS失败均保留，无云重试。原b236请求身份保持，仅本地SQL编译，未创建/占槽/上传/发布/调度。[真实材料、缺口及下一范围](aws-backend-integration-preparation.md#固定原件及真实buyer材料已重建10月29日1336-cdt)。恢复F:/ChatGPT_workshop/techlong-buyer-real-material-verified-20261029-a.json，raw SHA 16b1a0dff9deed74ee41d0a1e880fb7e412c6d675527bc3f13e4e2a68a9b9fb2。

**发布候选差异核对现已完成，但生产装配证明未通过，不能生成可执行发布SHA。** 原双workflow、六项SOURCE派生及唯一trust claim的本地差异已核对；旧live仍调用固定恢复application，原publication/local仍固定旧周期/信封/before hash，不能直接拿buyer材料发布。恢复F:/ChatGPT_workshop/techlong-buyer-publication-candidate-verified-20261029-a.json，raw SHA 95ada491ca4658d480f9f72d0132f7d97a2a37e8880fc5d375502b8e80150ea1。本轮生产调用、私密读取、应用代码/受保护workflow/IAM改动、Git候选对象、槽和dispatch均0。

**下一唯一动作先取得仅两处既有入口最小接线及定向测试的同意**：在现有buyer模块装配原SDK/窄数据库/provider/evidence能力，以及在原publication/local选择真实buyer SOURCE/模板/prestate；限三处现有源码加对应测试，旧110/默认路径、权限和执行根不改，不建执行器/框架。[具体差异与停止条件](aws-backend-integration-preparation.md#发布候选差异与两处最小接线缺口)。真实请求/独立回读、上传VersionId、事实批准及发布证明仍为空；具体生产读取/写入继续另审。09:07事实仍只至今天14:07:12.204 CDT、原basis至10月30日10:08:09.592 CDT，不重计或先开窗。以下为已完成沿革，不是重复执行指令。

**最新08:37 CDT（10月29日）：buyer自定义域名安装及独立静态验收已通过，下一只准备新的合法后端请求/准确buyer CORS材料、必要来源绑定和Review→RunOnce→独立Inspect的集中范围。** [完整结果](aws-buyer-web-domain-install-observed.md)。实际STS3/AWS元数据53/公开DNS4/HTTPS2/直接写3，原六物理ID/IAM模板保持；证书ISSUED、原栈UPDATE_COMPLETE、CDN Deployed，CNAME/A/AAAA与两条静态HTTPS200/TLS均匹配。无私密读取、SQL、IAM写、上传、dispatch、后端或代理重试/清理；未执行JS/业务，wholeProductAccepted=false。

恢复读F:/ChatGPT_workshop/techlong-buyer-domain-install-20261029-a/executed-verified.json，raw SHA bf5a03fc9687e67084acff917c8eb8b980eb6844bde20d00e3ae9b977dff52f7；149原件已本地重建，永久槽消费，独立验收/重建后main结束冻结。不再按下方历史待审段申请证书、写DNS或执行原Change Set，不重发前端/HMAC。后端/Neon旧事实已过期，新的必要读取、请求/材料/来源与云部署仍准确另审，不先开短窗口、不重放旧成功任务或已删栈UUID。

**当前后端事实准备已完成（10月29日09:07–09:08 CDT）**：用户另允官方STS诊断成功后，c记录取得STS1/AWS元数据57/GitHub9/配置1/验证TLS1/SQL15；角色/策略/固定Secret版本和完整12任务/17/12/12账本、业务/保护均匹配，无活跃任务/lease。写/任务/槽/Secret值/PEM/HMAC/DDB项/dispatch均0，a/b失败保留不重跑，也不倒推其原因。恢复F:/ChatGPT_workshop/techlong-backend-integration-readiness-20261029-c/verified.json，raw SHA 0febbdba1fd957cb1d24a5f88d0b03d2b6e4536d6430d32125cc9fe449b95eeb；仅5小时准备至今天14:07:12.204 CDT，不是新执行/TTL批准。

下一只做[既有单INSERT请求与精确buyer CORS材料/SOURCE的最小兼容接线和定向测试](aws-backend-integration-preparation.md)。旧110闭包、原历史body/pin保持；新body仅增buyer一来源。实际V5 Review/模板重建和云端绑定必须通过、默认仍关闭，不能只测字符串后声称已接通。未通过准确CI前，不创建任务或新建运行时/通用框架；必要材料/来源/trust、请求及整轮实际副作用后继集中另审，不先开短窗口。

该项现已编码为原目录内单个buyer组合候选：复用原单INSERT、genuine恢复锚/accepted后继链、V5根与V6 mode bridge；35项定向检查通过，完整模板/七资源不变，旧110/body/pin保持，新增文件另计111闭包，默认SOURCE仍null。只提交无AWS CI，不更新线上旧recovery-envelope/v1绑定。准确CI通过后下一只准备真实原件支撑的请求/后继链/准确buyer材料与必要发布组合差异；先证明原发布/整轮可承载，不把合成Review当已发布或整轮通过，不复制执行器、不提前开窗。详见同一[准备文档的当前候选与未完成项](aws-backend-integration-preparation.md)。

**该代码阶段已收尾**：ed4d15d/准确[CI40894623180](https://github.com/veinyyxy/TechlongSoftware/actions/runs/40894623180)成功，16报告步骤全部通过；本机35定向＋81旧回归及类型/lint通过。恢复F:/ChatGPT_workshop/techlong-buyer-compatibility-code-verified-20261029-a.json，raw SHA 9beba5a3bd1fa7954df2ebc68935b81843669e9ad739d5524ac6ce8b69e67254。下一只按上段准备真实请求/后继链/材料与必要发布组合，不重复代码阶段或先做生产读取/任务写；本轮生产调用/私密读取/槽/调度为0，旧事实期限不重计。

**集中草案与No-Go已核实（09:57 CDT）**：54封存原件/11固定对象记录及原basis已本地核对，新单INSERT和准确buyer body草案已编译，候选b236只是私有草案、未创建或占槽。旧package仍要求取消handoff，原发布/整轮/云运输仍固定恢复信封；即使换原native publisher也会读取旧capsule，不能直接发布111候选。下一唯一代码动作只修原发布/整轮组合接线，不新建执行器或改旧110；[准确差异与集中范围草案](aws-backend-integration-preparation.md)。唯一缺失provider原件的另批补件在10:03官方STS尝试1/CLI255停止，GET0/其他读写槽0，原因未知、不重跑或盲刷，必要时重新准确另批。恢复F:/ChatGPT_workshop/techlong-buyer-backend-material-prepared-20261029-a.json，raw SHA a362f39693f14d80d8f59fa788b0aa8b986f179fa16c02e0dd13b8f555a40223；准备14:07:12.204、原basis明日10:08:09.592均不延期，无部署SHA/新任务/窗口。

该组合缺口已按同一[准备文档的代码阶段](aws-backend-integration-preparation.md)修复并准确收尾：4a62d74/[CI40926305909](https://github.com/veinyyxy/TechlongSoftware/actions/runs/40926305909)成功、16报告步骤全过；genuine buyer能力接入原publisher/continuous/whole/capture与本地SOURCE选择，原两次三写、完整历史核验和独立Inspect保持。46定向＋81旧回归及类型/lint通过，旧110不动，没有新执行器/运行框架或生产操作；当前111闭包caeca1f9…。新原生manifest不伪装成旧信封；SOURCE保留原四项并额外明确派生buyer code/context hash两项，未来须新SHA审。恢复F:/ChatGPT_workshop/techlong-buyer-publication-composition-code-verified-20261029-a.json，raw SHA 1d75807adc81ba7a9c50b9ca228410f2b62ac576afbc5e96d0644208b2768512。下一只补齐已知固定原件、重建真实来源并集中准备原双workflow/trust候选，不重复代码阶段；生产装配未发布、缺件/CLI255不重试、旧期限不延长，不把组合测试当已部署。

用户批准外层913ea70a…并本人完成三次环境审批后，同一a00任务已连续完成Review40751073822、RunOnce40751515012和独立Inspect40752434574，最终 `WHOLE_CYCLE_INDEPENDENTLY_VERIFIED`。执行源码284f6ad/准确CI40748831700；一次CreateStack/受审7资源、两次认证GET、同任务成功及租约清空，旧11job/14旧plan/9批准/9尝试及保护保持。Inspect没有云写、DB写或控制私密包读取；没有自动重试、清理、新IAM或agent代批。[完整实测与次数](aws-auto-deployment-reviewed-cycle-observed.md)。

恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-whole-executed-verified-20261028-a.json`（原始字节SHA `51d1896f6075d07646ce62d3d2f350d99754a5c5ad13cdead6a470b002f94359`），其54原件和最终proof已本地重建核对，7个永久槽已消费，不再RunReviewed或重做来源/包/任务。最终证明未额外导入Inspect账本，wholeProductAccepted=false，不为页面标签扩UI支线。

下一只准备现有客户端、服务端、租户数据库的有限真实业务验收和整套AWS交付，明确具体场景与读取/登录/业务写范围；不继续扩部署基础设施。工作负载意图为今天10月28日16:06:01（温尼伯），不是自动停费/销毁；当前资源可能持续计费，清理按准确资源另审。若恢复时已过期，先另审现状/清理，不自动延期、重新部署或假设费用已停止。

产品阶段的[当前最小继续点与副作用边界](aws-product-acceptance.md)：客户端源码3ad0ea8仅对齐两workflow三处SDK pin，准确CI40755064679全部通过、deploy跳过。随后用户允许的限定核对已确认租户revision9/运行1、health/ready均200；仓库配置的旧S3/CloudFront分别NoSuchBucket/NoSuchDistribution，API仍指向旧api.techlong.cloud，不是本次sandbox。检查点 `F:/ChatGPT_workshop/techlong-product-online-check-verified-20261028-a.json`（原始字节SHA `3258c70b983e0354e4e15eac50327eaa9de77ab0923cf24195ae62894976187a`），实际预算占用GitHub10/STS1/AWS元数据7/无身份HTTP2，无写或私密读取。对应最小独立sandbox买家Web承载/发布及准确API/CORS/输入来源候选现已按下述完成，真实变更另审；不自动重建旧目标、不续窗口或重做租户部署，也不将会写访问租约的买家页面当纯只读。

上述候选现已完成，[六资源模板、准确差异、门禁/私密边界和费用](aws-buyer-web-sandbox-plan.md)均为DRAFT_NOT_EXECUTABLE。本次另允元数据实用GitHub9/STS1/AWS11，无写或私密值读取，发现旧production无required reviewers、旧publisher只信任production且绑定已删目标、revision9的准确CORS尚未允许新来源。对应现有客户端workflow的sandbox选择/独立Secret名称/无delete适配已按下方完成；仍不安装六资源、新环境或HMAC，不续旧窗口、不扩部署控制面。

恢复先读 `F:/ChatGPT_workshop/techlong-buyer-web-candidate-verified-20261028-a.json`（原始字节SHA `aca73213e1aac68293c5f4fae43b1df752a6aa91eab6eb3c443d19f0cee70ce7`）；10组本地候选检查/162链接已通过，没有AWS模板验证或安装。18:23恢复时原窗口已过期，只做本地收尾，不重跑已用元数据许可，不假设停费或当前健康。

最新代码阶段已收尾：客户端602e543/准确CI40789471388全部通过，23项本机定向测试和原production10步投影保持，deploy skipped；只复用原workflow接入sandbox、独立Secret/no-delete和900秒账号限定认证，没有AWS调用、Secret值、GitHub设置或dispatch。恢复读 `F:/ChatGPT_workshop/techlong-buyer-web-workflow-code-verified-20261028-a.json`（原始字节SHA `2a2febf19e922faae7b1906490069479debcf9edf9d239f9133eef1139e62a63`）。代码成功不是已安装发布门禁、客户端上线或整套验收。

**最新事实与唯一继续点（10月28日18:54限定只读核对后）：原租户栈已DELETE_COMPLETE、ECS INACTIVE/运行0，health/ready均404。** 根事件16:08:39开始删除、16:16:37完成；通用“User Initiated”不能确定操作者，本轮未删除资源或查询CloudTrail。不能再UpdateStack旧UUID/CORS、重放a00任务或用14:41健康替代现状；原整轮成功保留为历史事实，整体费用未核清，不宣称停费。

本轮另允读取实际为GitHub9/STS1/AWS元数据16（含一次ValidateTemplate）/无身份GET2，云/配置写、私密值、数据库、续租和dispatch均0。模板AWS验证通过；新role/policy/stack不存在，OAC名称无冲突，桶HEAD404不保证全球可用；新environment404，未创建。

**前端承载与本人门禁已真实安装通过**：用户随后确认[清单](../ops/aws-sandbox/reviews/buyer-web-sandbox-v1.bootstrap-execution.json) SHA `e66544260e91a60af62e7275dd69522e406c27aa70f1a5ebb033b066b02570ae`，19:19:28–19:24:25执行两次GitHub配置写，独立证明门禁后一次CreateStack/六项前端资源；最终原模板、UUID/资源/策略/输出与门禁均独立核验通过。新栈UUID71751190…，CloudFront EDJYJUKAZ12BO；新窄IAM持久保留，不是临时Grant。实际GitHub GET11/配置写2、STS2/AWS元数据32（9次观察）/CreateStack1，私密值、DB、发布/dispatch、后端/CORS/TTL、重试及清理均0。[完整实测及后继边界](aws-buyer-web-sandbox-bootstrap-observed.md)。

恢复先读 `F:/ChatGPT_workshop/techlong-buyer-web-bootstrap-20261028-a/executed-verified.json`（raw SHA `6b174ae265ac4b2d9dda45ebcf5002d267654912b28a824d51df510fd1ee69fc`），绑定9原件；48条提供者调用与本地证据已重建核对。永久标记已消费，不再运行安装脚本/CreateStack、不重跑准备器或复位标记，原PENDING准备材料保持不改写。原后端16:06意图不延长，整套仍未验收。

以下为**已完成的客户端准备与发布沿革**，不再作为待办：新CDN来源为https://d3a0kml1xanzgt.cloudfront.net；准备范围、私密使用和单次发布均另按下方准确批准执行，没有新增运行器或固定任务代码分支。当前唯一继续点见下方真实完成记录后的后端联调/CORS准备，不重复开客户端窗口。

[最小发布准备表](aws-buyer-web-sandbox-publication-plan.md)与原机器草案保留。用户另允的新元数据核对已于19:46:35–19:47:02完成，实用STS1/AWS元数据16/GitHub GET17；承载/IAM/门禁和602e543/CI匹配，五变量为空、目标Secret不存在，两个公有变量摘要匹配、无冲突发布运行，固定runtime版本仍AWSCURRENT，旧准确backend UUID仍DELETE_COMPLETE。私密值、DB、配置/云写、dispatch及执行槽消费均0。

**客户端真实静态发布及独立核验已完成**：用户随后确认[清单](../ops/aws-sandbox/reviews/buyer-web-sandbox-v1.publication-execution.json) SHA `abf867cc61e01a9450763aec66fa7c5e27236b71967c5e39f966a0f73067ace7`，本人批准准确run40799958045环境，20:21:09–20:26:05完成五变量/一个环境Secret及单次sandbox发布；326对象/51,149,344字节，准确invalidation Completed、三份静态文件200且ETag/大小与S3相符。源码602e543不变，production步骤全部跳过；未执行JS或调用API/DB/后端/CORS/TTL，没有新基础设施/IAM、重试或清理。[完整实测](aws-buyer-web-sandbox-publication-observed.md)。

恢复先读 `F:/ChatGPT_workshop/techlong-buyer-web-publication-20261028-a/executed-verified.json`（raw SHA `379c64cbe93ff4fd7fd824476c4da791f1e001f8c7aa419c5ce826c950e4be80`），绑定10原件，72条提供者记录已本地重建核对。实际GitHub GET35/写7、Source STS3/AWS元数据23/固定版本秘密GET1、静态HTTPS3；不是云端上传内部API次数。Secret/密文正文未保存，HMAC按已接受设计进入公开JS可被提取，持久配置/Secret/IAM和对象版本保留；不自动撤权或清理。永久标记已消费，不再运行发布脚本、重读秘密或dispatch，原PENDING/准备材料保留，不restamp或复位。

**当前唯一动作：准备新的真实后端联调/CORS与有限业务验收窗口。** 复用现有请求/Review→RunOnce→Inspect能力、镜像/数据库和已发布客户端；先核对新合法请求/来源/期限及当前资源，实际读取/恢复/业务写仍准确另审。不更新已删旧UUID、不重放已消费job，不再改前端、扩执行器/探针/UI或复制固定任务代码分支；旧backend意图未延长、wholeProductAccepted=false。

[本轮后端准备与停止点](aws-backend-integration-preparation.md)已记录：旧两项CORS固定在capsule哈希/冻结源码中，需受审地只追加真实CloudFront来源，不能绕过参数校验或改旧pin；原部署代码/材料/工作流未改，候选差异哈希不是执行批准。20:39的Source失败A原件保留，未重放。

Source刷新及新同范围许可后，20:56–20:59的B记录取得AWS/GitHub部分事实：旧UUID删除、同名栈不存在、ECS空闲，原镜像/固定Secret版本和本人门禁保持；文档提交未触发CI，只核对未变运行时代码对应的成功CI40748831700，不冒称当前HEAD跑过。累计STS1/AWS57/GitHub9/配置1/TLS1/SQL4，持久写/秘密值/槽/调度0。Neon在身份/只读/数据库侧TLS组合检查停止并回滚，未取得业务/保护快照，不能生成执行SHA。原B停止及未用额度继续记录均保留，后者raw SHA f60aa42991df400518a698fbc498ca717c9ccd6f19d8827c0a919128fce134c4，路径 F:/ChatGPT_workshop/techlong-backend-integration-readiness-20261028-b-continuation/result.json。原准备期限10月29日01:56:03 CDT不重计。

**数据库补核已完成（23:29 CDT）**：用户确认下一步后，独立C记录配置1/TLS1/SQL15、AWS/GitHub及持久写均0。客户端TLSv1.3/证书验证及身份/只读全部匹配，本次唯一诊断差异为数据库侧TLS视图false；沿用原显式证书及完整catalog/准入/保护校验，没有改线上或降低身份/证书要求。12任务、17/12/12完整账本、deployment/admission及保护与上一轮封存Inspect snapshot逐字段完全一致，任务均终态/lease清空；纯投影可准备新held请求，但未编译或提交写入。

恢复读 F:/ChatGPT_workshop/techlong-backend-integration-database-supplement-20261028-c/verified.json，raw SHA 21ac8c94e8cb851564e4923f6d4d81627a0a90ee113a2e92e84b6fa4bfefaae8；业务正文只在本地，原A/B不覆盖，AWS/GitHub原准备期限10月29日01:56:03 CDT不延长。

**用户已明确调整当前方向：先准备给已部署CDN绑定buyer.sandbox.techlong.cloud的方案。** 本地实际V5 Review测试发现除capsule固定哈希外，parameters.ts还强制CORS为techlong.cloud域内；直接追加cloudfront.net仍被拒绝，不能宣称最小接线已接通。未接通原型已撤回，没有改旧110文件内核、放宽校验或发布源码。新边界及既有单INSERT请求19项定向回归通过，已加入原无AWS CI，不新增部署工作流。

**当前唯一继续点：完成[自定义域名候选](aws-buyer-web-custom-domain-plan.md)的准确CDN/证书/DNS差异、测试与待审材料。** 本地候选和原请求合计23项检查已通过，精确CI结果另据真实run封存。当前不批准ACM申请、DNS/CDN写入、新IAM或后端部署，不为绕过校验创建新执行器。复用原CDN/桶/角色、原请求编译器及7资源后端，后继CORS只追加准确buyer域名；新合法请求/材料/来源发布与整轮执行仍集中准备并另审，不取消成功a00、不走旧pending两行handoff或复制固定任务分支。

该候选源码aad23fa/准确CI40820296477全部成功；23项定向检查、类型/lint/YAML及原110闭包保持。代码检查点F:/ChatGPT_workshop/techlong-buyer-domain-code-verified-20261028-a.json保留，不当云安装证明。用户随后允许本轮域名元数据预检，于10月29日00:05–00:06 CDT实用STS1/AWS11、零写/秘密值/SQL/GitHub/执行槽；原模板一致、CDN Deployed无alias、准确buyer DNS空、没有可覆盖buyer的现有证书。IPv6字段映射造成的本地停止原件保留，只用未用额度继续，没有重发已获AWS返回，不改真实采样时间。公开事实见[预检摘要](../ops/aws-sandbox/reviews/buyer-web-sandbox-v1.domain-preflight.json)。

**证书单写及独立回读已完成（10月29日00:28 CDT）**：用户确认8b2a6ab9…后，仅一次RequestCertificate，准确ARN68a43688…及唯一buyer域名/DNS/RSA2048/不可导出/六标签均通过，实际CNAME已返回，状态PENDING_VALIDATION。实际STS2/AWS元数据5/申请1，DNS/CDN/CFN/IAM、私密读取/SQL/调度/后端/重试均0。[结果和完整边界](aws-buyer-web-certificate-observed.md)。恢复读F:/ChatGPT_workshop/techlong-buyer-domain-certificate-20261029-a/executed-verified.json，raw SHA 66f44538329211818525cb446f401d0fe160e0395d7a1b7dbf1eaa7ecd7f996f；26份原件已本地重建，永久槽已消费，不重新申请/回读、复位或改写原准备记录。独立核验与重建后main结束冻结，仅正常记录结果。

**下一唯一动作：准备准确验证CNAME、证书签发等待及现有CDN栈更新的集中审批清单。** 复用原CDN/桶/角色，不扩IAM、不重发客户端；实际新鲜读取和DNS/CDN/CFN写仍另审，不自动进入后端恢复。原00:05:04.864至05:05:04.864 CDT准备期限不重计，PENDING_VALIDATION不是域名可用或产品验收，wholeProductAccepted=false。

10月29日早间仅展开[集中草案](aws-buyer-web-domain-install-review.md)：完整八资源模板等于原已测试差异、验证批次仅CREATE真实CNAME，25项定向检查及类型/lint/YAML/177相对链接/旧110闭包通过，不新增执行器。准确源码d869f47/CI40875734305全部成功；代码检查点F:/ChatGPT_workshop/techlong-buyer-domain-install-code-verified-20261029-a.json，raw SHA 306390108b9ac4aa5c9f6604833ba5fb2c18aa7c84fd148badbf93637ab9efbd。当前只等本轮限定只读许可，实际GitHub GET4、AWS/公开DNS/私密读取/SQL/云写/槽/dispatch均0；新事实真实通过后才生成5小时审批SHA，不重申证书或复用凌晨快照。

该新许可已由用户确认，07:57主快照及08:07:17原剩余额度一次验证名补核完成：累计STS1/AWS元数据14/公共DNS2，补查从A类型起覆盖验证名全部类型，不重发原调用或重计原事实时间。原栈/六资源/模板、空Change Set、CDN/证书/标签和DNS空缺均匹配，两公共递归NS与zone一致，完整候选模板AWS验证成功；写/私密/SQL/槽/dispatch均0。只读检查点F:/ChatGPT_workshop/techlong-buyer-domain-install-readonly-20261029-a/verified-with-validation-name.json，raw SHA 02650c15d096cf5de702258852329ab00f5aed493077bf184154f994b01b760f，38原件已本地重建；不冒称全局alias或权威父区逐跳已证明。**下一只等[集中范围](aws-buyer-web-domain-install-review.md)的新SHA确认**，准确原件F:/ChatGPT_workshop/techlong-buyer-domain-install-20261029-a/prepared-verified.json未生成/不匹配即未准备完成。原事实至12:57:00.563 CDT、最晚12:12:00.563启动，main在清单真实生成后冻结；不先写DNS、CFN、恢复后端或占永久槽。

### 本轮旧测试与整轮准备历史（保留，不重复执行）

发布后CI40747653765的旧来源比较问题已仅在 `tests/platform-recovery-cloud-v1.test.mjs` 最小修复：保留历史发布SHA/a604 provenance，再识别已安装reviewed-cycle SOURCE、准确模板与原observedBy，完整比较workflow全文、reusable pin和本人门禁。352项相关本机回归、类型/lint/diff与110闭包核验通过；不改线上workflow/云代码/IAM、不重做发布，本轮生产调用/私密读取/SQL/云写/dispatch均0。原失败诊断 `F:/ChatGPT_workshop/techlong-reviewed-cycle-publication-post-ci-20261028-a.json` 保留；准确源码/CI只在真实成功后封存 `F:/ChatGPT_workshop/techlong-reviewed-cycle-legacy-test-fix-verified-20261028-a.json`，未封存前先查同一提交CI，不开始生产准备。

用户批准42a33afc…后，现有双workflow/SOURCE绑定和角色一项trust pin已发布，独立核验为 `APP_PUBLICATION_INDEPENDENTLY_VERIFIED_NO_DISPATCH`，原栈UPDATE_COMPLETE；原权限/RoleId/门禁/110云闭包不变，没有调度或部署。reusable为1120f510…，caller为5b98b362…。执行源码573bdb5的准确CI40745969505全部15步骤通过，实际push/Create/Execute/快进各1，writer AWS元数据含STS53/GitHub43＋CI3、独立10/11；私密内容、SQL、包上传、承载或租约变更均0。

恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-publication-executed-verified-20261028-a.json`（原始字节SHA `812544109e02b2e70715e66ce3044828788498cb00de9ce9178328c22ed58441`）；15原件及完整reconcile已核对，两发布槽永久消费，不再Publish/Inspect或改写准备记录。完成后main冻结已结束，仅正常记录结果，不重新发布工作流。

下一只按已安装整轮入口准备同一a00任务的外层SHA：先准确CI，再另征当轮必要只读范围，用真实状态集中绑定Review→RunOnce→独立Inspect的材料、累计副作用、期限及三次本人GitHub审批。当前不读配置/私钥/Secret值、不连生产数据库、不调度或部署，不新增接线/身份/任务或重传包。原facts10月30日10:08:09.592到期不延长；来源发布不能替代真实整轮验收，最终通过后立即转向产品与AWS交付。

### 本轮来源发布准备历史（保留，不重复执行）

来源发布的最小接线已完成：原Git三文件对象准备器仅增加SOURCE能力复用，原Git/CFN发布器不变；新本机operator绑定在110云闭包外，云端默认selection仍null，受审reusable携带准确SOURCE和原四项自引用规则。新旧相关115项检查（新周期73＋旧发布42、含15新增）和类型/lint通过；冻结0e18a25内核、包原件与角色/权限均未改变。[完整发布范围与风险](aws-auto-deployment-reviewed-cycle-source-publication.md)。

用户已允许准确CI通过后一次限定核对（1STS＋12AWS元数据＋20GitHub GET），不读私密配置/Secret/PEM、不连数据库或写资源。恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-publication-20261028-ready-a/prepared-verified.json`；它只在该次真实Capture及Prepare成功后生成。不存在时检查准确CI/readonly-a原件及是否已用许可，不自动重新Capture。准备只创建未引用Git对象/私有候选，不改受保护workflow、refs或分支。

新的metadata观测从Capture真正开始计时，准备5小时、审批24小时及20分钟执行预留仍受固定10月30日10:08:09.592（温尼伯）facts到期约束，不restamp或延长旧窗口。生成准确清单后main冻结，下一只请求用户确认新SHA；实际一次push/CreateChangeSet/Execute及独立核验另审，不调度或部署。

本次P4包上传已按用户确认的ce3a497b…准确清单完成：一次403623字节条件PUT＋独立一次准确版本GET，大小/SHA/checksum/AES256/版本和原basis重建全部通过；VersionId `PCD4J0_Ydp1lpa1BzFeKhDbNIEiUK1HC`，包SHA `e908e74b0de03ae61a2f36bfe1e9f0423ce3850e341a1a3cdf5f9676553b0700`。新basis facts批准固定至2026-10-30 10:08:09.592（温尼伯），旧basis/Review不延期，SOURCE和运行时仍关闭。

恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-package-executed-verified-20261028-a.json`（原始字节SHA `044bae2e914647b6b479c35f5be6c33345eb8d5aef96cabaf50aa3372bc14706`），不重放旧上传或Inspect。执行源码0e18a25/准确CI40721151594通过；实际Source STS3、桶元数据6、HEAD2、PUT1、GET1、候选内容1/readiness4/CI GET3；无SQL、私密配置/PEM/Secret值、IAM写、workflow发布或dispatch。两永久槽已消费；仅本地领取时刻可追溯，不声称AWS创建时间。writer/Inspect和本地核验完成后main才结束冻结，原件与原NOT_APPROVED准备记录均保留。

该项必要来源接线已按顶部实现，不重复上传、新建任务/镜像/身份或扩权限；实际来源/trust变更与整轮执行仍分别准确审批，不先发布或部署。包成功不是完整Review或部署验收，更不是整套AWS上线。

以下为本轮代码与准备阶段记录，保留追溯，不构成再次上传或读取许可。

本次包上传接线已实现，复用原 `packageUploadRunner` / `createPackageIo`，新旧上传47项本机测试及真实封存body/四原件核对通过；不修改旧上传器或新增AWS执行器。只拟新key一次条件PUT、独立一次固定版本GET及准确新basis事实批准，不发布来源或部署。[完整风险和边界](aws-auto-deployment-reviewed-cycle-package-upload.md)。

最终准确CI通过后，在原五小时准备截止前PrepareSaved生成清单；恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-upload-20261028-a/prepared-verified.json` 并核对实际源码/CI/原件/SHA。它只在准备真实成功后封存，不存在时不能靠本手册声称已获准。新清单最长24小时，最晚启动提前2分钟；新facts仅按真实10月28日10:08:09.592起至10月30日同一时刻，不给旧basis延期。

生成清单后main冻结，不追加文档提交或重写原件；下一只请求用户对准确SHA及新事实/上传范围确认。本轮尚无AWS、SQL或私密配置读取、上传、新槽或dispatch。Prepare不调用AWS；真正获批上传前仍实时核验IAM用户/桶/目标，不因准备完成预先要求Source刷新。包VersionId必须来自真实ACK和独立核验，后继来源发布及整轮执行仍另审。

完整历史最小兼容已完成：源码d8c3de1的准确CI40717621406通过，本机121项（新周期45＋旧入口76、含12新增）及类型/lint/diff通过。新周期仅复用原核验后的现有只读reader，一次固定SOURCE范围SELECT替代12行显示RPC；53行合同不变、54行只作溢出拒绝；status/runStatus显式冲突停止。旧安装函数、权限、保护、入口、包和事实时刻不变，110云闭包保持。每次仍仅一条status查询，计入原单次100/整轮635预算，不增连接或读取配置。

恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-history-fix-verified-20261028-a.json`（原始字节SHA `14ce5f3744cab426296719fcb163f1dd38579da2bf88f595a89d65a8d5b32247`）；它绑定准确源码/CI和本地归档映射结果，不是生产观测。本轮无AWS、生产配置/SQL连接、私钥/Secret值、权限安装、上传、槽消费或dispatch，仅6次GitHub只读GET核验CI。

P4本地包候选已从真实handoff和七份历史原证据完整重建：11旧job/14历史plan保留，canonical包403623字节；未上传/启用来源。源码630fcf4的准确CI40715649202全部15报告步骤及本机33项定向测试、类型/lint通过。恢复先读 `F:/ChatGPT_workshop/techlong-reviewed-cycle-package-20261028-a/verified.json`（原始字节SHA `056168741efc03aa93bf528e455f5b0aa6223aa40f0fa5366d4ff4266f71f84a`）；它绑定candidate/source/result原件及SHA。该阶段无AWS/生产配置/SQL/私钥/Secret值/新槽/上传/dispatch，仅GitHub只读CI核验。

该项上传接线现已按顶部实现，不重建包/改历史基准或新建任务。实际上传另按新SHA批准；真实VersionId只有经ACK和独立核验后才能填入后继来源；现有双workflow/SOURCE/trust-only发布及整轮执行仍另审。原准备发现的12行/状态字段问题已最小修复，旧阻塞记录保留不覆盖。当前selection仍null，没有上传、事实窗口、来源发布或整轮批准。[总清单当前P4](aws-auto-deployment-next-cycle-plan.md)。

P2只读事实及P3[两行原子任务衔接](aws-auto-deployment-reviewed-cycle-handoff-v1.md)已完成。用户批准 `89bf6dcd…` 后，执行源码 `a87d2fe`（准确CI40704097228通过）于2026-10-28温尼伯10:08:09.592提交、10:08:21.656独立回读通过：旧a604原行保留为canceled，新 `job_a00fc18c13a5d6c6616c8039` 为pending/attempt0/max1、永久held、无lease或云执行授权；其他10旧job、14/9/9完整控制账本、业务与保护保持。实际配置读取2/TLS2/SQL79/CI GET6，AWS/Secret值/PEM/控制表写/dispatch/部署均0。写与Inspect两槽永久消费，绝不重放或复位。

P3原件仍在 `F:/ChatGPT_workshop/techlong-reviewed-cycle-handoff-executed-verified-20261028-a.json`（原始字节SHA `c5b365acc3d812b7102f282a6cc3302aa42fb3e67a3a75d8cf538f594cf954bf`）；它索引真实writer/Inspect原件及SHA，不含私密配置或业务正文。P4只排除新held行，保留canceled a604及完整旧历史；原成功前驱9db不变。原最早事实时间及13:42:18准备截止不改，不自动赋予新事实窗口，不重复生产读取、不建固定任务分支或新执行器。

G1受审新周期接入与G2整轮衔接的[最小接线与累计执行上限](aws-auto-deployment-reviewed-cycle-v1.md)已编码并通过准确CI，复用原编译器、单次调度和独立三写核验；默认云周期source仍为null。新事实窗口、包上传、必要来源发布及整轮SHA仍须另审，不先开Review或部署，不扩运行时框架或调度平台。真实请求已按准确批准完成，后续按总清单P4–P5集中落实材料与执行范围。

该项的[准备总清单、时序及开窗阻塞](aws-auto-deployment-next-cycle-plan.md)现已落地；其[机器摘要](aws-auto-deployment-next-cycle-plan.json)明确不可执行。它只是本节附表，不另建平行手册；后续以其中No-Go条件和最小范围提案继续，不把草案摘要当批准SHA。

新SOURCE/包及必要来源发布尚未完成，当前仍**不启动Review、不新建业务任务、不做云写入**。需要新的生产事实时，先取得当轮明确的限定只读许可；旧读取批准和旧快照不自动延用。

总清单必须在开窗前覆盖：

- 新周期所需准确任务、必要请求衔接和来源绑定；不能只替换job ID、自动新建任务或复制一套固定任务分支来绕过旧槽。
- 现有镜像、角色、Secret版本元数据和承载模板的复用关系；仅列出主线确实必需且另待批准的差异，不默认重建平台或扩权限。
- 连续Review及后继发布、RunOnce、独立Inspect的全部读取/写入/私密使用范围、资源与次数上限、源/CI/版本引用、风险和独立核验方式。
- 运行时派生SHA的固定规则与批准边界；若现有入口不覆盖某步，必须先明确该缺口，不能声称已经全程自动化或用旧Review-only批准扩权。
- 每个实际期限、剩余预留、本人GitHub审批点、失败/未知停止点，以及已知收费资源的清理审核安排；清理不自动执行。

材料和授权都齐备后，再按获批范围连续执行 Review → RunOnce → 独立 Inspect。能合并的准备与审批集中完成，避免在短执行窗口内来回聊天；**合并审批不等于省略资源边界、证据校验或本人GitHub审批**。整轮通过后立即转向完整产品与AWS交付，不继续扩部署基础设施。

</details>

## 4. 禁止偏离与最小修复门槛

默认不再推进 F3c9、窄屏退出/UI美化、身份探针、更多离线模拟、通用恢复/补偿框架、新的调度平台、无关重构或“先搭底座”的旁支。不重复已完成的包上传、镜像发布、工作流/trust发布或历史成功验收。

遇到阻塞，只先做安全、在范围内的诊断。任何额外修复都要说明：阻塞当前哪项验收、为何不能复用现有能力、最小文件/资源差异、验证及停止条件；需要扩大范围时先请求明确方向。只处理阻断主线的最小问题，不借修复扩大权限或功能。

## 5. 时间、授权与证据规则

- 准备快照按真实观测后不足5小时核验，不改写采样时间；这不是Review/claim/workload/事实窗口延期。旧执行时限及8+2分钟预留不因额度中断或本手册延长。
- 保留每次已批准的不可重复写入与原始回执。写入结果不明时先在当批回读边界内独立查实，必要的写入补齐、回滚或重新提交另审。永久槽及历史期限依原记录保留。
- 同一已批准 AWS 操作的账户、执行身份、已绑定资源及读取边界内，可以在整批次数与时间上限内按需复核身份、续期同一 Profile、查询状态和独立回读。每批开工前记录总上限，逐笔记证。只有单项读次数耗尽时，继续使用当批余额。续期后先比对账户与原身份，再进行资源请求。总额度、时限、对象、执行身份或数据范围超出时停在边界，所需补件集中核定。
- 资源创建与变更、权限变更、新增费用、私密内容读取、数据库写入、部署、删除等按准确范围集中审批。既有用户本人 GitHub environment 审批继续执行。
- 代码/文档提交和推送沿用既有授权，直接main，不新建本地分支；允许必要Account ID/ARN/状态摘要，禁止提交凭据、PEM、Secret值、业务快照正文、签名URL或原始私密日志。
- CI通过、GitHub运行成功、固定对象SHA通过、完整受信证明、独立部署验收和整套系统上线是不同层级，分别记录，不混称。历史资源事实不冒充当前健康或费用。

## 6. 每阶段交付与恢复

开工先读本手册和主线顶部，只做当前唯一继续点。每个小阶段交付一份简洁状态：源码/准确CI、已完成与未完成、实际副作用、原始证据位置、停止原因及下一唯一动作。额度或进程中断时保存最小检查点，恢复先读它，不重做已验证工作、不重放已消费槽，也不再建立一套平行手册/历史基准。

本轮文档收尾后，下一次工作只从本页顶部“当前唯一继续点”及其链接的基线状态继续。第2、3节和折叠记录保留历史。已批准操作的必要同范围读取按第5节的当批总限额完成，新范围仍须相应准确授权。
