# T4.2 VPC 内 RDS 手工核验

由用户在获批的 Sandbox 窗口内操作。试装、解除删除保护、撤回和停费核对由现场执行者按当次获批清单衔接。 [当前继续点](saas-first-open-ecs-migration-plan.md#t42-rds-only-next-source-review)

上次来源核验确认 `psql 16.15`、CA 和 SQL 摘要，环境和会话 ID 未能在时限内绑定。该 CloudShell、ENI 和临时组均已撤回，RDS 阶段留待新轮次。以下命令只用于当次已批准并交接的新 Sandbox 目标。 [上次来源撤回](saas-first-open-ecs-migration-plan.md#t42-rds-only-field-source-release-closed)

## 1. 创建 RDS 前核对唯一来源

1. 在开启 CloudShell 前，确认控制台是账户 `402010193138`、区域 `ca-central-1`、用户 `techlong-sandbox-dev`。在同一标签页打开浏览器开发者工具的 **Network**，确认正在录制，再打开 **Preserve log**。等执行者交接本轮新安全组后，只创建一次 `techlong-t42-rds-verify` VPC 环境和一次会话。使用 `vpc-011dab69fff93972b`、`subnet-023b1a81311709ed3` 和交接的唯一零入出站安全组。 [Chrome Network](https://developer.chrome.com/docs/devtools/network/reference) · [AWS 创建环境](https://docs.aws.amazon.com/cloudshell/latest/userguide/creating-vpc-environment.html)
2. 从 **已录制** 的 CloudShell 创建请求和连接请求取值。记录创建成功所见 `environmentId`，再记录连接请求里的环境 ID 和连接成功所见的 CloudShell `sessionId`。两个环境 ID 须一致。取每步的本机 PowerShell `Get-Date -Format o` 实测时间。字段只有界面或记录确实显示时才填写。SSM WebSocket 路径的 ID 单独注明为 SSM ID。只回传 ID、时间和成功状态。凭据、请求标头、Cookie、完整响应、连接 URL 和 HAR 留在浏览器。保持原会话，刷新或重连会影响绑定。 [CloudShell 事件和会话操作](https://docs.aws.amazon.com/cloudshell/latest/userguide/logging-and-monitoring.html) · [SSM 连接路径](https://docs.aws.amazon.com/cloudshell/latest/userguide/troubleshooting.html)
3. 在这个终端运行执行者交接的公开取证文本，回传它显示的 `CLOUDSHELL_PRIVATE_IPV4`、`psql --version` 和两份 SHA-256。此步骤只准备本地材料并计算摘要，区域 CA 为 4,604 字节。 [CloudShell 私有 IP](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html)
4. 执行者独立读取 EC2，只接受一张属于本轮新组、账户、VPC 和子网的 ENI。它的私网 IP 须等于终端回报，具有 `ManagedByCloudShell` 标签和唯一组，且无公网地址。EC2 的两个 managed 布尔字段留作诊断。本轮获批的 CloudTrail 备用读取仅用于浏览器字段缺失时，从同一操作者、同一时间和同一环境的唯一匹配事件恢复确切 ID。日志缺失、字段未返回或对象冲突时，来源核验停在 RDS 创建前，退出并撤回本次来源。 [AWS CloudShell ENI 标签](https://docs.aws.amazon.com/cloudshell/latest/userguide/sec-auth-with-identities.html)

### 收到 RDS 就绪交接后核对目标

在 RDS 控制台确认账户 `402010193138`、区域 `ca-central-1`，打开本窗新建的 `techlong-sandbox-control-pg16`。记录实例 ARN、`DbiResourceId`、实际端点、目标安全组、`Available`、`Publicly accessible: No`、端口 `5432` 和版本 `16.14`。同时核对本次获批的 VPC 内来源及其安全组。若使用本次 CloudShell，记录同一个环境和会话、实际 ENI、源安全组及准确的临时 5432 入站规则。

在该来源的 Bash 终端设置以下参数。`PGHOST` 填 RDS 显示的 DNS 端点，`PGSSLROOTCERT` 填已封存证书在该终端上的实际路径。证书的 SHA-256 应为 `7e458e5489c48a92217efbe527da1203dc0fddebd802261fae9eed85fedb1e9f`。 [区域 CA](../ops/platform-hosting-v1/amazon-rds-ca-central-1.crt) · [RDS TLS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html)

```bash
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGPASSWORD
export PGHOST='填入实际 RDS DNS 端点'
export PGSSLROOTCERT='填入本机证书路径'
export PGPORT=5432 PGSSLMODE=verify-full PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
sha256sum "$PGSSLROOTCERT"
```

后续命令用 `-W` 让 `psql` 在密码提示框接收对应角色的密码。只留核验结果，凭据和 Secret 值留在原获准交接路径。 [psql 参数](https://www.postgresql.org/docs/16/app-psql.html)

新实例的托管 Secret 版本须先按当次清单准确授权。只由你在独立的受控本机窗口使用该版本一次，核验端只在 `psql -W` 的无回显密码提示中接收手工输入。不要把密码发给执行者或放到聊天、命令参数、环境变量、共享剪贴板或日志。两个合成登录的密码由你通过固定 SQL 的 `\password` 提示设置并保管到会话退出。

执行者确认新实例、唯一来源和批准版本已经绑定后，先执行一次合成引导。把封存 SQL 材料放到当前环境的临时目录，以清单给出的摘要核对后运行以下命令。执行结束须回到终端。若失败，记录最后确认的动作并冻结后续探针。

```bash
sha256sum "$T42_BOOTSTRAP_SQL"
psql -X -W -v ON_ERROR_STOP=1 -U techlongadmin -d techlong_control -f "$T42_BOOTSTRAP_SQL"
```

## 2. 在冻结前做三次连接验证

等现场执行者确认合成库和测试登录已引导完成。以下三条按序各执行一次。第一、二次成功进入 `psql` 后执行下方查询并退出，再做下一次。

```bash
psql -X -W -v ON_ERROR_STOP=1 -U techlong_saas_first_open_reader -d techlong_control
psql -X -W -v ON_ERROR_STOP=1 -U tenant_b723fed4866e0602_role -d tenant_b723fed4866e0602_db
psql -X -W -v ON_ERROR_STOP=1 -U tenant_b723fed4866e0602_role -d techlong_control
```

```sql
BEGIN READ ONLY;
SELECT current_database() AS db, session_user AS login, current_user AS role,
       current_setting('server_version_num') AS server_version_num,
       inet_server_port() AS port, ssl, version AS tls_version
FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid();
ROLLBACK;
\q
```

第二条连接登录合成租户库后，在同一只读事务内、`ROLLBACK` 和退出前，再执行一次下方查询。回传 `tenant_owner_matches = t` 即可。 [PostgreSQL 共享对象注释](https://www.postgresql.org/docs/16/functions-info.html)

```sql
SELECT COALESCE(
  (pg_catalog.shobj_description(oid, 'pg_database')::jsonb ->> 'ownershipMarker')
    = 'tl_owner_b723fed4866e0602638a228f5542bee9_g1',
  false
) AS tenant_owner_matches
FROM pg_catalog.pg_database
WHERE datname = current_database();
```

| 连接 | 通过条件 |
|---|---|
| 控制库 | 一条结果，库名、登录和当前角色均与命令一致，版本号 `160014`、端口 `5432`、`ssl = t`。 |
| 合成租户库 | 库名、登录和当前角色均与命令一致，版本号 `160014`、端口 `5432`、`ssl = t`，`tenant_owner_matches = t`。 |
| 合成租户登录访问控制库 | 服务端明确返回 `permission denied for database "techlong_control"` 和 `User does not have CONNECT privilege`，或客户端明确显示该拒绝的 SQLSTATE `42501`。保留原错误文字。若意外连接成功，立即 `\q` 并记录未通过。 |

连接超时、证书错误、密码错误和库不存在均记为未通过。任一正向探针异常时停止后续探针，记录实际错误。 [PostgreSQL 连接权限判定](https://github.com/postgres/postgres/blob/REL_16_14/src/backend/utils/init/postinit.c#L333-L343)

## 3. 撤回时做两次零会话检查

等现场执行者确认已冻结前向，且此前的测试连接全部退出。第一次在同一 RDS 的删除保护仍开启时做。交回零会话及本次连接已退出的结果后，等待执行者按获批顺序解除保护。执行者确认同一实例保护已关闭、原临时来源仍获准使用后，再做第二次。每次开一条独立连接，用本窗获准的 `techlongadmin` 登录。

```bash
psql -X -W -v ON_ERROR_STOP=1 -U techlongadmin -d techlong_control
```

先执行核对查询。结果应为 `techlong_control`、`techlongadmin` 登录和角色、`160014`、`5432`、`ssl = t`、`in_recovery = f`、`stats_visible = t`。

```sql
BEGIN READ ONLY;
SELECT current_database() AS db, session_user AS login, current_user AS role,
       current_setting('server_version_num') AS server_version_num,
       inet_server_port() AS port, ssl,
       pg_catalog.pg_is_in_recovery() AS in_recovery,
       pg_catalog.pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS stats_visible
FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid();
```

上述结果全部匹配后执行计数。两次计数均须为 `0`，且 `psql` 须各自退出到终端。若角色可见性不符或任一次计数非零，仍执行 `ROLLBACK` 和 `\q`，报告未通过并停止相关阶段。 [PostgreSQL 会话可见性](https://www.postgresql.org/docs/16/monitoring-stats.html)

```sql
SELECT count(*) AS open_client_sessions FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid();
ROLLBACK;
\q
```

第二次退出后把结果交给现场执行者。若本次使用了 CloudShell，执行者按当次批准顺序撤回会话、临时规则、环境、ENI 和源组，完成独立回读后再提交退役。以执行者交接的当次时限安排这两次核查。

## 4. 回传核验结果

每项完成后当场回报。时间填你本机 PowerShell `Get-Date -Format o` 的实读值，保留时区偏移。提供以下信息即可。

| 项目 | 记录 |
|---|---|
| 目标与来源 | 账户／区域、实例 ARN、`DbiResourceId`、DNS 端点／5432、VPC 和来源安全组／ENI。 |
| 三次探针 | 各自时间、目标库、角色、TLS 和结果。租户库附归属比较的布尔值。拒绝项附原错误或客户端实际显示的 SQLSTATE。 |
| 两次会话检查 | 各自时间、保护状态、全会话可见性、计数以及 `psql` 是否退出。 |
| 失败项 | 最后确认的步骤、原错误及停在哪一项。 |
