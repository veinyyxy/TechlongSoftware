# SaaS 平台 AWS 部署工具通用化修改清单

**交给主线程的目标**：同一版本的工具和平台 Web 镜像，换一份目标环境配置，就能为另一个 AWS 商业区域账号准备基础设施、发布 Web、核对结果，并预览整套删除。本文列的是待实施修改；当前部署状态仍以[部署与删除手册](saas-platform-aws-deploy-and-delete.md)为准。

## 1. 操作者需要提供什么

建议保留“一个材料目录”的短命令。每个环境维护一份可读配置，首次安装后继续用于更新和删除。

| 来源 | 内容 |
|---|---|
| 操作者指定 | 预期账号、区域、环境名、资源名前缀、执行身份、平台域名、租户域名后缀、镜像仓库，以及要复用的 VPC、DNS 区、证书、信任存储和 KMS 密钥。AWS Profile 继续从命令行选择。 |
| 工具派生或核实 | 从前缀派生默认名称，允许已有环境显式覆盖。按目标环境读取实际身份、可用区、栈物理 ID、资源归属、RDS 端点、网络关联和当前模板摘要。将结果绑定到本轮计划。 |
| 每次发布提供 | 本版镜像摘要、固定版本 Secret 引用和目标控制库就绪回执。环境配置中只保存引用，密码由运行身份按已有机制取得。 |

保留现有职责划分：`foundation:config` 离线生成配置，`deploy.mjs plan` 只读核对现网，`apply` 按本轮批准的计划执行。当前 Sandbox 应成为一份可回归测试的环境配置。

## 2. 主线程需要修改什么

| 修改点 | 当前具体限制 | 预期改动与代码入口 |
|---|---|---|
| 账号、区域、身份与资源命名 | 生成器固定账号、区域、平台栈、Cell 栈和协调表。执行器另有固定栈名和物理 ID 比较。换 Profile 后仍会在下游失败。 | 配置生成、模板渲染、执行、验收及删除都使用同一个目标范围。用实际 STS 身份核对预期账号及角色；将平台和 Cell 各自的实际栈 ID 绑定到本轮计划。协调表名称可配，维持部署与删除互斥。[生成器](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [云端执行](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) · [命令行与协调锁](../ops/platform-hosting-deploy-v1/permanent-cli.mjs) |
| 首次安装与更新 | 生成配置必需平台和 Cell 两份 Original 模板及旧 Cell 退役交接材料；首次安装的账号没有这些材料。协调表也要先存在。 | 首次安装使用仓库内版本化模板，确认目标栈名空闲。已有环境使用现场 Original 和归属证据，涉及旧资源时才走退役交接。逐项说明协调表、执行角色、证书等前置资源由谁准备，缺项在预览中一次列清。[配置输入](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) · [安装模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) |
| 可用区与 VPC | 模板固定加拿大中部两个可用区。生成器要求主路由表已有默认公网路由，并要求所查 S3、DynamoDB Gateway 端点均不存在。 | 从目标区域选择两个实际可用区，按专用应用路由表验证公网出站，按数据库子网验证私网边界。对已有端点区分可复用、需新增关联和冲突；登记既有资源与本次新增关联的归属。[网络模板](../ops/aws-sandbox/first-open-shared-dedicated-network.mjs) · [网络检查](../ops/platform-hosting-deploy-v1/build-permanent-foundation-config.mjs) |
| 域名、TLS 与 Web 镜像 | 生成器核对固定 Sandbox DNS 区和通配符；Web 入口、发布器、验收器均引用固定公开地址。仅改 Route 53 会留下运行时错误。 | 同一目标配置驱动证书覆盖检查、平台和租户 ALB 路由、DNS、Web 公开地址及 HTTPS 验收。用同一镜像分别测试两套域名及错误 Host 的拒绝行为。[Web 入口](../ops/platform-hosting-v1/ingress.mjs) · [云端发布](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) · [网站验收](../ops/platform-hosting-deploy-v1/permanent-acceptance.mjs) |
| ECR、IAM 与 Secret | Web 镜像 URI 校验固定旧账号、区域和仓库。模板中还有独立的 ARN、集群和服务名校验。 | 按目标仓库和摘要验证镜像。按目标角色、区域、Secret 版本及 KMS 密钥核对权限。若镜像仍由 GitHub Actions 直推，发布环境变量与 OIDC 角色要指向同一目标仓库。[镜像与模板](../ops/aws-sandbox/first-open-shared-install-candidate.mjs) · [发布回读](../ops/platform-hosting-deploy-v1/permanent-cloud.mjs) |
| RDS 与控制库首次初始化 | 实例标识、区域、端点规则绑定 Sandbox；删除排空使用加拿大中部 CA 文件。首次初始化到生成完整就绪回执尚缺正式入口。 | 从目标栈输出绑定实例、端点和适用 CA，保持 TLS 主机名验证。补齐首次初始化、迁移、分角色 Secret、独立回读及回执生成；已有有效回执可继续 Web 发布。逻辑库名 `techlong_control`、迁移顺序、已验证的 PostgreSQL 版本可继续作为产品约定。[RDS 规则](../lib/deployments/execution/first-open-shared-rds.mjs) · [删除排空](../ops/platform-hosting-deploy-v1/platform-delete-drain.mjs) · [初始化现状](saas-platform-aws-deploy-and-delete.md#53-准备私有控制库就绪回执) |
| 整套删除与资源所有权 | 新环境可能借用已有 VPC、DNS 区、桶或端点。环境前缀相同也不足以证明物理资源归属。 | 删除预览使用部署时的归属记录和现场清册，分别列出本平台独占资源、共享资源中本平台的对象或关联、归属未核实项。沿用独立删除入口和单独批准；部署失败时保持共享 RDS 及租户数据。[删除入口](../ops/platform-hosting-deploy-v1/delete-platform.mjs) · [删除清册](../ops/platform-hosting-deploy-v1/platform-delete-inventory.mjs) |

## 3. 如何判断改造完成

使用本地 AWS 替身和合成控制库回执，从正式配置生成、部署和删除命令入口验收。

1. **当前 Sandbox 回归**：原配置仍生成预期资源、域名和镜像绑定，旧回执的历史内容保持可追溯。
2. **第二环境首次安装**：使用不同账号、区域、可用区、栈名、域名、ECR 与 RDS 标识；没有旧 Original 或交接回执也能走完基础设施和 Web 发布的模拟流程。检查生成的模板、IAM 资源和验收目标均指向第二环境。
3. **更新与重复执行**：已有环境按实际栈 ID 更新；同一发布重复执行返回已就绪。模拟发布失败后核对共享 RDS 和租户数据仍在，整套删除调用数为零。
4. **跨环境误用**：分别混入另一环境的身份、栈 ID、域名、镜像、Secret 或数据库回执，工具在写入前指出不匹配的字段，AWS 写入计数为零。
5. **删除边界**：两个环境共用资源时，模拟删除其一，独立回读确认另一环境及外部共享资源仍在，只移除获批对象和关联。

优先扩展[配置生成测试](../tests/platform-permanent-foundation-config.test.mjs)、[部署入口测试](../tests/platform-permanent-deploy-cli.test.mjs)、[云端适配测试](../tests/platform-permanent-cloud.test.mjs)、[Web 验收测试](../tests/platform-permanent-acceptance.test.mjs)和[删除入口测试](../tests/platform-permanent-delete-cli.test.mjs)。离线通过记录为离线证据，云端实装与真实删除分别授权。
