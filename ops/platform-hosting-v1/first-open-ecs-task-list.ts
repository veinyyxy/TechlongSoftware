export const ecsServiceTaskPageSize = 100;
export const ecsServiceTaskPageLimit = 20;

type TaskListProblem = "" | "_PAGE_TOKEN" | "_PAGE_LIMIT" | "_COUNT_LIMIT";
type TaskPage = { taskArns?: string[]; nextToken?: string };

/** Read a complete ECS service task inventory within the caller's task capacity. */
export async function readFirstOpenEcsTaskArns({
  readPage, taskArnPrefix, pageSize, taskLimit, signal, invalid,
}: {
  readPage: (nextToken: string | undefined) => Promise<TaskPage>;
  taskArnPrefix: string;
  pageSize: number;
  taskLimit: number;
  signal: AbortSignal;
  invalid: (problem: TaskListProblem) => never;
}): Promise<string[]> {
  const arns = new Set<string>();
  const seenTokens = new Set<string>();
  let nextToken: string | undefined;
  for (let page = 1; page <= ecsServiceTaskPageLimit; page++) {
    signal.throwIfAborted();
    const listed = await readPage(nextToken);
    signal.throwIfAborted();
    const pageArns = listed.taskArns;
    if (!Array.isArray(pageArns) || pageArns.length > pageSize) return invalid("");
    for (const arn of pageArns) {
      if (typeof arn !== "string" || !arn.startsWith(taskArnPrefix) ||
        !/^[a-f0-9]{32}$/.test(arn.slice(taskArnPrefix.length)) || arns.has(arn)) invalid("");
      arns.add(arn);
    }
    if (arns.size > taskLimit) invalid("_COUNT_LIMIT");
    nextToken = listed.nextToken;
    if (nextToken === undefined) return [...arns];
    if (typeof nextToken !== "string" || !nextToken.trim() || seenTokens.has(nextToken)) invalid("_PAGE_TOKEN");
    if (page === ecsServiceTaskPageLimit) invalid("_PAGE_LIMIT");
    seenTokens.add(nextToken);
  }
  return invalid("_PAGE_LIMIT");
}
