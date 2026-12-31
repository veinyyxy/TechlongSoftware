import { platformStripeDrainSql } from "../../../../../../lib/payments/platform-stripe-drain.mjs";
import { readStripeDrainIdentity } from "@/ops/platform-hosting-v1/stripe-drain-identity";
import { apiError, apiSuccess } from "@/lib/api/response";
import { env } from "cloudflare:workers";
import { managementErrorResponse } from "@/lib/admin/http";
import { getApiAccount } from "@/lib/auth/account";
import { StripeGatewayError } from "@/lib/payments/stripe";
import {
  cancelWorkspacePurchaseOrder,
  getWorkspacePurchaseOrder,
} from "@/lib/purchases/management";

interface RouteContext {
  params: Promise<{ workspaceId: string; orderId: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  const account = await getApiAccount();
  if (!account) {
    return Response.json(
      apiError("UNAUTHORIZED", "请先登录后查看购买订单。"),
      { status: 401 },
    );
  }
  const { workspaceId, orderId } = await context.params;
  if (account.workspace.id !== workspaceId) {
    return Response.json(
      apiError("WORKSPACE_FORBIDDEN", "不能查看其他工作区的购买订单。"),
      { status: 403 },
    );
  }
  if (request.headers.get("x-techlong-stripe-drain") === "readback-v1") {
    const runtime: Record<string, string | undefined> = typeof process === "undefined" ? {} : process.env;
    const fixture = runtime.TECHLONG_PLATFORM_STRIPE_DRAIN_FIXTURE ?? "";
    const mode = runtime.TECHLONG_PLATFORM_STRIPE_MODE;
    const headers = { "cache-control": "no-store" };
    const enabled = runtime.TECHLONG_PLATFORM_STRIPE_ENABLED === "true" ||
      runtime.TECHLONG_PLATFORM_STRIPE_ENABLED === undefined && runtime.TECHLONG_PLATFORM_FIRST_PURCHASE === "enabled-v1";
    if (!/^[a-f0-9]{24}$/.test(fixture) || workspaceId !== "wsp_" + fixture || orderId !== "ord_" + fixture ||
        account.user.id !== "usr_" + fixture || account.membership.role !== "owner" ||
        !enabled ||
        runtime.TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS !== "false" || !["test", "live"].includes(mode ?? "")) {
      return Response.json({ ready: false }, { status: 403, headers });
    }
    const db = env.TECHLONG_SANDBOX_FIRST_PURCHASE_NATIVE_WEBHOOK_DB as ApplicationDatabase | undefined;
    if (!db) return Response.json({ ready: false }, { status: 503, headers });
    // The control setup has already verified ownership of the acceptance order.
    // Recheck the billing facts from the dedicated webhook database identity.
    const identity = await readStripeDrainIdentity(runtime).catch(() => null);
    if (!identity) return Response.json({ ready: false }, { status: 503, headers });
    const row = await db.prepare(platformStripeDrainSql).bind(orderId, workspaceId, "pay_" + fixture,
      account.user.id, fixture + "@acceptance.invalid", 100, "CAD")
      .first<{ acceptanceVerified: boolean; purchaseOrders: number; checkouts: number; webhooks: number }>();
    const ready = row?.acceptanceVerified === true && row.purchaseOrders === 0 && row.checkouts === 0 && row.webhooks === 0;
    return Response.json({ ready, mode, ...identity }, { status: ready ? 200 : 409, headers });
  }
  const order = await getWorkspacePurchaseOrder(workspaceId, orderId);
  if (!order) {
    return Response.json(
      apiError("PURCHASE_ORDER_NOT_FOUND", "没有找到购买订单。"),
      { status: 404 },
    );
  }
  return Response.json(apiSuccess(order), {
    headers: { "cache-control": "no-store" },
  });
}

export async function PATCH(_request: Request, context: RouteContext) {
  const account = await getApiAccount();
  if (!account) {
    return Response.json(
      apiError("UNAUTHORIZED", "请先登录后管理购买订单。"),
      { status: 401 },
    );
  }
  const { workspaceId, orderId } = await context.params;
  if (
    account.workspace.id !== workspaceId ||
    account.membership.role !== "owner"
  ) {
    return Response.json(
      apiError(
        "WORKSPACE_BILLING_FORBIDDEN",
        "只有当前工作区 Owner 可以取消待付款订单。",
      ),
      { status: 403 },
    );
  }
  try {
    const order = await cancelWorkspacePurchaseOrder(workspaceId, orderId);
    if (!order) {
      return Response.json(
        apiError("PURCHASE_ORDER_NOT_FOUND", "没有找到购买订单。"),
        { status: 404 },
      );
    }
    return Response.json(apiSuccess(order), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof StripeGatewayError) {
      return Response.json(apiError(error.code, error.message), {
        status: error.status,
      });
    }
    return managementErrorResponse(error);
  }
}
