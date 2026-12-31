type Env = Readonly<Record<string, string | undefined>>;

export async function readStripeDrainIdentity(env: Env, send = fetch) {
  const endpoint = env.ECS_CONTAINER_METADATA_URI_V4 ?? "";
  if (env.AWS_EXECUTION_ENV !== "AWS_ECS_FARGATE" ||
      !/^http:\/\/169\.254\.170\.2\/v4\/[a-zA-Z0-9-]{1,128}$/.test(endpoint)) {
    throw Error("STRIPE_DRAIN_METADATA_SCOPE");
  }
  const response = await send(endpoint + "/task", { redirect: "error", signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw Error("STRIPE_DRAIN_METADATA_UNAVAILABLE");
  const metadata = await response.json();
  const task = /^(arn:aws:ecs:([a-z0-9-]+):[0-9]{12}):task\/([A-Za-z0-9_-]{1,255})\/[a-f0-9]{32}$/.exec(metadata?.TaskARN ?? "");
  if (!task || task[2] !== env.AWS_REGION || metadata.Cluster !== task[1] + ":cluster/" + task[3] ||
      metadata.LaunchType !== "FARGATE" || !/^[A-Za-z0-9_-]{1,255}$/.test(metadata.Family ?? "") ||
      !/^[1-9][0-9]{0,8}$/.test(String(metadata.Revision ?? ""))) {
    throw Error("STRIPE_DRAIN_METADATA_SCOPE");
  }
  return { taskArn: task[0], taskDefinitionArn: task[1] + ":task-definition/" + metadata.Family + ":" + metadata.Revision };
}
