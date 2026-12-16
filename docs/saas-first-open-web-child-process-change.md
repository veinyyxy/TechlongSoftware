# SaaS 首开变更方案：由 Web 容器按单启动 Node.js 子进程

2026-11-26（温尼伯），用户已选定本方案，取代按单启动独立开通 ECS 任务的设计。本轮交付文档。源码适配、离线验收及云端安装分别记证。阶段状态和唯一下一步统一登记在[总方案第 6.1 节](saas-first-open-ecs-migration-plan.md#first-open-current)。[原独立任务方案及回执](saas-first-open-ecs-migration-plan.md#dedicated-first-open-history)

**2026-11-27 网络与数据库更新。** 本文规定 Web 按单启动子进程的执行方式。当前基础设施采用同一 VPC、共享公网 ALB 和单 RDS 实例双业务库。下文 11 月 26 日的内部 ALB、私网出站和端点费用留作历史，现行访问、费用和阶段边界见[正式变更](saas-first-open-shared-alb-rds-change.md)。

**生命周期分离已离线验收。** 付款登记待审批作业。管理员批准时固化同环境审批快照，事务提交后的 Web 启动权只对一个执行编号生效。领取后自动准备实际资源，按本单绑定执行角色及固定版本。两环境均从正式 CLI 零客户订单安装，各自用同一 Web 进程完成三单。 [生命周期变更](saas-platform-deployment-tenant-opening-separation-change.md) · [本轮检查点](saas-first-open-ecs-migration-plan.md#tenant-opening-lifecycle-separation)

## 一笔订单怎样执行

| 对象 | 执行方式 |
|---|---|
| SaaS Web | ECS 服务照常运行平台镜像的默认 Web 入口。管理员批准哪条实例，Web 就在控制库事务中为该实例登记批准、执行编号（`executionId`）、启动意图和首条日志。付款或查看日志都不触发开通。 |
| 启动子进程 | 事务成功提交后，由取得该执行启动权的 Web 副本在**自身正在运行的容器**中用 Node.js 启动固定子模块，例如 `child_process.fork()`。只传服务端执行编号，子进程重新读取批准与固定运行配置。网页返回执行编号和状态，HTTP 请求无需等待整单完成。客户不能传命令、模块路径、角色或环境覆盖值。 |
| 处理订单 | 一个子进程只处理这一单。**Worker → Management → Inspector** 是这个子进程内三个依次调用的步骤。Worker 原子领取并维护租约。Management 核验租户库归属和空库、恢复基线、迁移、通过原归属栈部署租户 API 并下发配置。Inspector 自行回读本单的 RDS、栈、租户任务镜像、API 就绪及配置。前一步失败就停止。 |
| 完成与退出 | 自检通过才原子激活，并用新连接回读结果。子进程把业务步骤和结果写回 SaaS 控制库。Web 监听子进程的创建错误和退出，按同一执行编号记录。宿主本身中断时以最后持久记录为准。每单退出的是子进程，Web 和已部署的租户 API 继续服务。平台及租户 ECS 容器沿用关闭 CloudWatch 容器转发的决定。 |

平台镜像在 **Web 部署时**按摘要拉取，子程序及其所需固定版本工具随同该镜像交付。每次批准直接使用正在运行的版本。租户 API 仍有自己的 ECS 服务和固定后端镜像。每单获批应出现一个开通子进程，按单开通专用 ECS `RunTask`、旧 Launcher 派发和 GitHub 客户开通派发均为零。

## 调度、进程中断与历史数据

- **并发批准和多副本。** 复用现有按实例事务及启动意图。多个 Web 副本必须在控制库原子争取同一执行的启动权，再创建子进程。子进程独立核对实例、付款、审批有效期和租约，原子领取一次后才可产生副作用。刷新页面、重复点击、HTTP 断开均按原执行编号查询。
- **进程身份。** 订单执行和日志以实例、任务及 `executionId` 关联。操作系统 PID 可能重用，Web 的 ECS task ARN 可以被多单共用，两者只用于定位。租户 API 的 task ARN 和运行镜像仍是 Inspector 的观测对象。
- **意外中断。** 已提交但尚未取得启动权的意图可由 Web 按原编号处理。明确创建失败记录失败。创建或副作用结果不明、子进程崩溃、Web 重启或滚动替换时，保留最后确认的步骤，按原编号核对租约、业务提交及已产生资源。仅凭 PID 消失、超时或子进程退出码不得重跑或报成功。若提交已成功而回读未确认，先回读该提交。
- **历史兼容。** 旧表有 `dispatch_task_arn UNIQUE`，旧确认约束还要求专用任务定义 ARN。实施时使旧 ECS 记录与新子进程记录可区分，保留原 ARN、日志和约束对旧记录的含义。禁止为新单伪造 ARN、复用 Web ARN 填旧唯一列或重写已应用迁移。若需演进存储，使用兼容的后续迁移并验证两类记录可读。[旧启动约束](../db/postgres-migrations/0012_first_open_dispatch.sql) · [旧任务定义约束](../db/postgres-migrations/0013_first_open_dispatch_task_definition.sql)

## 主线程应改哪些关联处

| 位置 | 主线实施范围 |
|---|---|
| 审批提交后的通知和调度 | 将 Web → Launcher Lambda → 开通专用 ECS 的调用换为本机固定子模块启动及持久回执。保留审批事务、去重、授权、阶段记录和日志查询。旧捆绑包和启动器只作历史参考。[审批运行入口](../lib/deployments/first-open-admin-runtime.ts) · [旧 Web 通知](../ops/platform-hosting-v1/first-open-web-invoke.ts) · [调度存储](../lib/deployments/execution/ecs-first-open-dispatch-store.ts) |
| 单进程业务及身份绑定 | 复用三个步骤、按单资源装配、自检和完成事务。将要求独立任务族、容器名、角色及每单 task ARN 的校验改为实际 Web 宿主镜像／版本、固定子入口和控制库中的批准、执行及租约绑定。保留错单、错目标、错摘要、越权和拒绝 GitHub 的检查。[旧身份绑定](../ops/platform-hosting-v1/first-open-task-identity.ts) · [现有业务入口](../lib/deployments/execution/ecs-first-open.ts) · [Inspector 的 ECS 查询](../ops/platform-hosting-v1/first-open-inspector-sdk.ts) |
| 安装差异 | 从新单启动清单排除专用开通任务定义、每单集群启动回执、Launcher 的 ZIP／别名及仅供该启动调用的授权。按 Web 宿主和租户服务核对执行角色、应用角色、数据库登录、镜像和实际网络。不得删除历史资源或移除其他使用者的权限。[旧启动器](../ops/platform-hosting-v1/first-open-launcher.ts) · [候选任务定义](../ops/platform-hosting-v1/first-open-task-definitions.ts) |

<details>
<summary>2026-11-26 安装边界和费用原文（历史）</summary>

**云端安装仍有两项边界待定。** 父子进程共享同一 ECS 任务角色、网络接口、安全组及容器资源。子进程拥有独立内存，但单靠进程拆分无法保证 Web 拿不到开通凭据，也无法落实原方案中 Web 无权直接建库、改租户栈或读取租户私密材料的限制。按原最小权限要求列清两库、固定 Secret 和受控栈的调用者，提交共享权限影响及拟采取的限制供确认。Web 的公开入口和 Stripe 通路也不能当作已批准的开通出口。按实际宿主核验 RDS 5432、Cell 内部 HTTPS 443／mTLS 8443、必要 AWS 服务和 GitHub 出站阻断。若原来的独立角色或无公网默认路由要求无法在共享宿主兑现，将差异标为待决定并停在云端安装前。本变更未授权扩大 Web 权限、增加公网出口或恢复旧公网候选。

**费用。** 每单不再新增 Fargate 任务计时，Web 的 CPU、内存和并发能力需按实际负载估算。区域端点按服务、可用区和保留时间计费。只有确认 Lambda 端点唯一用途是旧 Launcher，且其他假设均不变时，旧 12 个可调整为 11 个。Inspector 仍访问 ECS 管理 API。端点复用、常驻时长、跨区域 Route 53 和 Web 公网出站都需分别核实。[现行试装清单](saas-first-open-ecs-migration-plan.md#t42-i4-consolidated-trial-approval)

</details>

## 验收及切换

1. **T4.2 本地。** 从候选镜像的默认 Web 入口触发一笔合成批准，观察不同于 Web 的真实本地子进程、同一子进程内三个步骤的先后、一次领取、提交后回读、子进程退出及 Web 继续响应。验证未批准不启动、双击／两个 Web 副本不重复处理、创建失败、子进程中断和 Web 重启时的持久状态。再用同一 Web 宿主处理两笔不同的合成执行，确认各单可区分、旧记录可读。使用合成单和模拟依赖，分别标明真实子进程及模拟 AWS、数据库回执的证据。真实数据库集成遵守总方案第 4.2 节，连接现有 Neon 的测试单记为联网。
2. **T4 云端。** 按[正式变更](saas-first-open-shared-alb-rds-change.md#acceptance)重核 I1–I5 的安装及撤回差异。T4.2 只验获批环境依赖，T4.3 对同一 RDS 实例的两个业务库逐库切换与对账，T4.4 复核最终公网入口、出站和私有数据库。环境实连仅用已有且获批的适用来源，缺证记待验。
3. **T5 正式一单。** T4 通过且另批一条已付款、可领取的 Sandbox 订单后，先核对旧独立 ECS 和 GitHub 来源均无在途或领取权，再批准这一个实例。按执行编号取得一次子进程启动、一次领取、实际配置生效／就绪、原子激活及独立连接回读、子进程退出和 Web 可用的证据。失败或状态不明保留原执行和现场。退回时停止新启动，核对在途执行，由另行批准的处置决定后续动作，同一单不得切给旧路径重跑。

原 T1–T3 和 T4.1 的完成标记、旧 Launcher 构建以及先前的云端只读回执按当时模型保留。上述子进程验收只在新证据取得后记录。
