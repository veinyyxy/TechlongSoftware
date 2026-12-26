# 通过 VPC CloudShell 管理私有 RDS

`prepare-rds-access.mjs` 独立准备和撤销 `Techlong-RDS-Admin`，供操作者手动创建 VPC CloudShell。工具只管理带有本工具和环境归属标签的安全组及 PostgreSQL 规则。安全组本身没有新增固定月费。现有 RDS 和其他平台资源按原方式计费。

## 准备和确认

从仓库根目录执行。使用已登录且与 `target.json` 中部署身份一致的 AWS CLI v2 Profile。准备访问会读取 `target.json`、`deploy-control.json`、`control-readiness.json` 和 `foundation-control.receipt.json`，然后用 STS、CloudFormation、VPC 和 RDS 元数据复核目标。适用对象为平台栈绑定的私有 PostgreSQL 实例，端口为 TCP 5432。

```powershell
node .\ops\rds-admin-access\prepare-rds-access.mjs .\aws_deploy_materials\ --profile techlong-sandbox-user
node .\ops\rds-admin-access\prepare-rds-access.mjs .\aws_deploy_materials\ --profile techlong-sandbox-user --apply
```

第一条仅查询 AWS 元数据，在材料目录的 `.rds-admin-access/plan.json` 保存当前计划及 SHA-256。核对账号、区域、VPC、RDS 物理 ID、专用数据库安全组、推荐子网和计划差异，再运行第二条确认。变更和撤销共用一个最新计划位置，操作类型和 Profile 必须与预览一致。计划、成功回执和失败回执全部保存在独立目录。原部署材料和部署协调锁由原工具管理。

执行先移除管理安全组的 IPv4／IPv6 默认出站，再建立两条带归属标签的规则。管理组只出站至准确 RDS 安全组的 TCP 5432，管理组入站为零。RDS 安全组只新增来自管理组的 TCP 5432 入站。RDS 回包由安全组的有状态连接处理。正常重复执行会独立回读并复用原资源。请求回包丢失或部分成功时，可在目标保持不变的情况下重跑原 `--apply` 接续。

RDS 安全组换绑时，生成并确认新预览。工具会撤销以前由其添加的管理规则，再绑定新安全组。同一 VPC 内，若 RDS 实例被替换，先使用该环境的新一轮控制库材料，让三个控制库引用指向同一新物理实例，再重新预览。若 VPC 被更换，先使用旧材料撤销旧 VPC 的管理组。发现同名安全组归属不符或有未授权规则时，工具会停止并列出相关 ID。

## 在控制台使用 CloudShell

1. 在工具显示的账号和区域打开 AWS Console，创建一个 **VPC CloudShell**。选择输出中的 VPC、推荐子网及唯一的 `Techlong-RDS-Admin` 安全组 ID。
2. 在 CloudShell 复制运行工具输出的 TCP 测试。看到 `TCP_OK` 后继续。可用 `psql --version` 查看终端客户端。
3. 本地准备与部署材料 SHA-256 相同的 AWS RDS 区域 CA PEM。在 Windows PowerShell 执行工具输出的复制代码，输入本地 CA 文件路径。将剪贴板内容粘贴到同一个 CloudShell 终端，看到 `sha256sum` 的 `OK` 后继续。CA 校验和文件传输使用本地文件及剪贴板。
4. 在同一区域打开工具输出的 Secrets Manager ARN，私下取得 RDS 管理员密码。复制终端输出的 `psql` 命令，在 `Password:` 提示中输入密码。该命令使用实际 RDS 主机名和 `sslmode=verify-full` 核验证书。工具只获取 Secret 元数据。
5. 在 `psql` 里可用 `\conninfo`、`\l`、`\dn`、`\dt public.*` 查看连接、数据库、schema 和数据表。工具也会打印一个 `BEGIN READ ONLY` 到 `ROLLBACK` 的查询示例。用 `\q` 退出后，可在 CloudShell 运行 `rm -f -- "$RDS_CA_FILE"` 清理本次复制的 CA 文件。

## 独立撤销

整套平台删除前，先用本工具撤销管理访问。工具可凭原目标材料及 AWS 中的安全组归属标签撤销，即使数据库已停机。

```powershell
node .\ops\rds-admin-access\prepare-rds-access.mjs .\aws_deploy_materials\ --profile techlong-sandbox-user --remove
node .\ops\rds-admin-access\prepare-rds-access.mjs .\aws_deploy_materials\ --profile techlong-sandbox-user --remove --apply
```

预览列出当前 ENI 和安全组引用。确认后先撤回工具创建的 RDS 入站，再检查安全组是否仍被使用。如果报告 `ADMIN_GROUP_IN_USE`，退出并从控制台删除使用该管理组的 CloudShell VPC 环境。待 AWS 释放 ENI 或资源所有者处理其他关联后，重跑原 `--remove --apply`。最终回读确认管理组和本工具规则均查无时，输出 `ADMIN_ACCESS_REMOVED`。

## 权限和离线验收

AWS 读取用到 `sts:GetCallerIdentity`、`cloudformation:DescribeStacks`、`cloudformation:ListStackResources`、`rds:DescribeDBInstances`、`secretsmanager:DescribeSecret`、`ec2:DescribeVpcs`、`ec2:DescribeSubnets`、`ec2:DescribeSecurityGroups`、`ec2:DescribeSecurityGroupRules` 和 `ec2:DescribeNetworkInterfaces`。确认执行另需 EC2 创建及删除安全组、授权及撤销入出站、随创建请求打标签的权限。控制台创建 CloudShell 和操作者取得管理员密码使用各自的 AWS 授权。

```powershell
node --test tests/rds-admin-access.test.mjs
```

测试从正式 Node.js 命令入口运行，覆盖双账号双区域、精准 TCP 规则、原业务规则保留、预览绑定、部分失败续跑、换绑及有依赖时撤销停止。AWS 服务和数据均由本地替身提供。实际 AWS 权限、区域 CloudShell 可用性、ENI 释放和 TCP／TLS 连通需在现场操作时确认。
