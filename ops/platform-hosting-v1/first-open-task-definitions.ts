import { RDS_CONTROL_DATABASE_MODE, SAAS_CONTROL_DATABASE_MODE } from "../../db/postgres-rds.ts";
import { firstOpenLauncherScope } from "./first-open-launcher.ts";
import { FIRST_OPEN_RESOURCE_BINDING_ENV, FIRST_OPEN_RESOURCE_BINDING_SHA_ENV,
  readFirstOpenRdsResourceBinding, type FirstOpenResourceSecretPin } from "./first-open-resources-binding.ts";
import { FIRST_OPEN_TASK_ACCOUNT, FIRST_OPEN_TASK_CONTAINER, FIRST_OPEN_TASK_REGION,
  readFirstOpenTaskBinding } from "./first-open-task-identity.ts";

type WebContainer = { Name: string; Image: string; LogConfiguration?: { LogDriver: string }; FirelensConfiguration?: unknown };
type WebTask = {
  Type: "AWS::ECS::TaskDefinition";
  Properties: { ContainerDefinitions: readonly WebContainer[] };
};
type OpeningBinding = { json: string; sha256: string };
type LoginSecret = FirstOpenResourceSecretPin & { jsonKey?: string };

const secretArn = new RegExp(`^arn:aws:secretsmanager:${FIRST_OPEN_TASK_REGION}:${FIRST_OPEN_TASK_ACCOUNT}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$`);

function secretReference(secret: LoginSecret) {
  if (!secretArn.test(secret.arn) || !/^[A-Za-z0-9-]{32,64}$/.test(secret.versionId) ||
      (secret.jsonKey !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(secret.jsonKey))) {
    throw Error("FIRST_OPEN_TASK_DEFINITION_SECRET_SCOPE");
  }
  return `${secret.arn}:${secret.jsonKey ?? ""}::${secret.versionId}`;
}

/** Renders the T4.2 task definitions without changing the approved Web input or its stack log group.
 * Network bindings are owned by the Web service and the opening Launcher. */
export function renderFirstOpenPlatformTaskDefinitions<T extends WebTask>({ web, identity, resources, writeLogin, readLogin }: {
  web: T; identity: OpeningBinding; resources: OpeningBinding; writeLogin: LoginSecret; readLogin: LoginSecret;
}) {
  const identityEnv = { TECHLONG_FIRST_OPEN_TASK_BINDING_JSON: identity.json, TECHLONG_FIRST_OPEN_TASK_BINDING_SHA256: identity.sha256 };
  const resourceEnv = { [FIRST_OPEN_RESOURCE_BINDING_ENV]: resources.json, [FIRST_OPEN_RESOURCE_BINDING_SHA_ENV]: resources.sha256 };
  const binding = readFirstOpenTaskBinding(identityEnv);
  if (!readFirstOpenRdsResourceBinding(resourceEnv) || writeLogin.arn === readLogin.arn) {
    throw Error("FIRST_OPEN_TASK_DEFINITION_RESOURCE_SCOPE");
  }
  const [webContainer] = web.Properties.ContainerDefinitions;
  if (web.Type !== "AWS::ECS::TaskDefinition" || web.Properties.ContainerDefinitions.length !== 1 ||
      webContainer?.Name !== "web" || webContainer.Image !== binding.image || webContainer.FirelensConfiguration !== undefined ||
      (webContainer.LogConfiguration !== undefined && webContainer.LogConfiguration.LogDriver !== "awslogs")) {
    throw Error("FIRST_OPEN_WEB_TASK_DEFINITION_SCOPE");
  }
  const webWithoutLogs = structuredClone(web);
  delete webWithoutLogs.Properties.ContainerDefinitions[0].LogConfiguration;
  const { executionRoleArn, cpu, memory } = firstOpenLauncherScope;
  const environment = {
    ...identityEnv, ...resourceEnv,
    [SAAS_CONTROL_DATABASE_MODE]: RDS_CONTROL_DATABASE_MODE,
    TECHLONG_SAAS_CONTROL_RDS_HOST: binding.controlHost,
    TECHLONG_SAAS_CONTROL_RDS_DATABASE: binding.controlDatabase,
  };

  return {
    TaskDefinition: webWithoutLogs,
    FirstOpenTaskDefinition: {
      Type: "AWS::ECS::TaskDefinition" as const,
      Properties: {
        Family: binding.family, RequiresCompatibilities: ["FARGATE"], NetworkMode: "awsvpc", Cpu: cpu, Memory: memory,
        ExecutionRoleArn: executionRoleArn, TaskRoleArn: binding.taskRoleArn,
        RuntimePlatform: { CpuArchitecture: "X86_64", OperatingSystemFamily: "LINUX" },
        ContainerDefinitions: [{
          Name: FIRST_OPEN_TASK_CONTAINER, Image: binding.image, Essential: true,
          Environment: Object.entries(environment).map(([Name, Value]) => ({ Name, Value })),
          Secrets: [
            { Name: "TECHLONG_SAAS_CONTROL_RDS_URL", ValueFrom: secretReference(writeLogin) },
            { Name: "TECHLONG_FIRST_OPEN_CONTROL_READ_RDS_URL", ValueFrom: secretReference(readLogin) },
          ],
        }],
      },
    },
  };
}
