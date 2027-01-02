import { apiError } from "@/lib/api/response";
import { ManagementError } from "./management";
import { postgresErrorCode } from "@/db/postgres-error";

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ManagementError(
      "INVALID_JSON",
      "请求内容不是有效的 JSON。",
      400,
    );
  }
}

export function managementErrorResponse(error: unknown): Response {
  if (error instanceof ManagementError) {
    return Response.json(apiError(error.code, error.message), {
      status: error.status,
    });
  }
  const sqlstate = postgresErrorCode(error);
  if (sqlstate === "42501") {
    if (error instanceof Error && error.message === "PLATFORM_WEB_INSTANCE_ACTIVATION_FORBIDDEN") {
      return Response.json(apiError("INSTANCE_ACTIVATION_REQUIRES_APPROVAL", "开通状态和受保护的租户地址须通过实例审批流程更新。"), { status: 409 });
    }
    console.error("[PLATFORM_DATABASE_PERMISSION]", { sqlstate });
    return Response.json(apiError("DATABASE_PERMISSION_DENIED", "当前部署的数据库权限不足，无法完成此操作。请联系平台运维。"), { status: 500 });
  }

  return Response.json(
    apiError("INTERNAL_ERROR", "操作没有完成，请稍后重试。"),
    { status: 500 },
  );
}
