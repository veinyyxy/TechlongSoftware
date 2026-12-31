import { apiError, apiSuccess } from "@/lib/api/response";
import {
  managementErrorResponse,
  readJsonBody,
} from "@/lib/admin/http";
import { getApiAccount } from "@/lib/auth/account";
import {
  createCustomerPurchaseCheckout,
  listPurchaseOrders,
} from "@/lib/purchases/management";
import { validateCustomerPurchaseInput } from "@/lib/purchases/validation";
import { readSandboxPurchaseOrder, sandboxFirstPurchaseConfig, sandboxFirstPurchaseSelected,
  sandboxPurchaseCheckout } from "@/lib/purchases/sandbox-first-purchase-runtime";
import { SANDBOX_PURCHASE_ORIGIN } from "@/lib/purchases/sandbox-first-purchase-config";
import { portableFirstPurchaseConfig, portableFirstPurchaseSelected, portablePurchaseCheckout, readPortablePurchaseOrder } from "@/lib/purchases/portable-first-purchase-runtime";
import {
  hasStripePaymentConfiguration,
  platformStripeConfiguration,
  stripeCheckoutOrigin,
  stripePaymentDiagnostic,
  StripeGatewayError,
} from "@/lib/payments/stripe";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const account = await getApiAccount();
  if (!account) {
    return Response.json(
      apiError("UNAUTHORIZED", "请先登录后查看购买订单。"),
      { status: 401 },
    );
  }
  const { workspaceId } = await context.params;
  if (account.workspace.id !== workspaceId) {
    return Response.json(
      apiError("WORKSPACE_FORBIDDEN", "不能查看其他工作区的购买订单。"),
      { status: 403 },
    );
  }
  if (platformStripeConfiguration().status === "legacy" && portableFirstPurchaseSelected()) {
    const order = await readPortablePurchaseOrder(workspaceId, account.user.id);
    return Response.json(apiSuccess(order ? [order] : []), { headers: { "cache-control": "no-store" } });
  }
  if (sandboxFirstPurchaseSelected()) {
    const order = await readSandboxPurchaseOrder(workspaceId, account.user.id);
    return Response.json(apiSuccess(order ? [order] : []), { headers: { "cache-control": "no-store" } });
  }
  return Response.json(
    apiSuccess(await listPurchaseOrders({ workspaceId })),
    { headers: { "cache-control": "no-store" } },
  );
}

export async function POST(request: Request, context: RouteContext) {
  const account = await getApiAccount();
  if (!account) {
    return Response.json(
      apiError("UNAUTHORIZED", "请先登录后购买套餐。"),
      { status: 401 },
    );
  }
  const { workspaceId } = await context.params;
  if (
    account.workspace.id !== workspaceId ||
    account.membership.role !== "owner"
  ) {
    return Response.json(
      apiError(
        "WORKSPACE_BILLING_FORBIDDEN",
        "只有当前工作区 Owner 可以购买或续费套餐。",
      ),
      { status: 403 },
    );
  }
  const stripe = platformStripeConfiguration();
  if (stripePaymentDiagnostic() === "STRIPE_CHECKOUT_DRAINING") {
    return Response.json(apiError("STRIPE_CHECKOUT_DRAINING", "平台正在停用在线支付，暂时无法创建付款会话。"), { status: 503 });
  }
  const sandbox = stripe.status === "legacy" && sandboxFirstPurchaseSelected();
  const portable = portableFirstPurchaseSelected();
  if (sandbox && (sandboxFirstPurchaseConfig()?.workspaceId !== workspaceId ||
      new URL(request.url).origin !== SANDBOX_PURCHASE_ORIGIN)) {
    return Response.json(apiError("SANDBOX_PURCHASE_SCOPE", "不在本次 Sandbox 测试购买范围内。"), { status: 403 });
  }
  if (!sandbox && !hasStripePaymentConfiguration() && !(stripe.status === "legacy" && portableFirstPurchaseConfig())) {
    return Response.json(
      apiError(
        stripePaymentDiagnostic(),
        "在线支付当前不可用，请联系平台管理员。",
      ),
      { status: 503 },
    );
  }
  const origin = stripeCheckoutOrigin(request);
  if (!origin) return Response.json(apiError("INVALID_CHECKOUT_ORIGIN", "在线付款必须从平台发起。"), { status: 403 });
  const fulfillment = portable ? portableFirstPurchaseConfig() : null;
  if (fulfillment && (origin !== `https://${fulfillment.environment.platformHost}` || request.headers.get("origin") !== origin)) {
    return Response.json(apiError("INVALID_CHECKOUT_ORIGIN", "在线付款必须从平台发起。"), { status: 403 });
  }

  try {
    const result = validateCustomerPurchaseInput(
      await readJsonBody(request),
    );
    if (!result.data) {
      return Response.json(
        apiError("VALIDATION_ERROR", "请检查套餐和实例配置。", result.errors),
        { status: 400 },
      );
    }
    if (stripe.status === "legacy" && portable && result.data.renewalSubscriptionId) {
      return Response.json(apiError("STRIPE_PLATFORM_CONFIGURATION_REQUIRED", "请先启用独立的平台在线支付配置，再从原订阅续费。"), { status: 503 });
    }
    if (!result.data.renewalSubscriptionId && stripe.status === "ready" && stripe.native && !portable) {
      return Response.json(apiError("PURCHASE_FULFILLMENT_NOT_READY", "该套餐尚缺少经核验的履约配置，暂不能收款。"), { status: 409 });
    }
    if (sandbox || (portable && !result.data.renewalSubscriptionId)) {
      const start = portable ? portablePurchaseCheckout : sandboxPurchaseCheckout;
      const checkout = await start({
        workspaceId, actor: account.user.id, customerEmail: account.user.email, purchase: result.data,
      });
      return checkout
        ? Response.json(apiSuccess(checkout), { status: checkout.reused ? 200 : 201, headers: { "cache-control": "no-store" } })
        : Response.json(portable
          ? apiError("FIRST_PURCHASE_UNAVAILABLE", "该套餐缺少有效发布或已有订阅或订单，请核对购买条件。")
          : apiError("SANDBOX_PURCHASE_UNAVAILABLE", "本次 Sandbox 购买不可开始，请先核对原订单。"), { status: 409 });
    }
    const checkout = await createCustomerPurchaseCheckout({
      workspaceId,
      initiatedByUserId: account.user.id,
      customerEmail: account.user.email,
      origin,
      purchase: result.data,
    });
    return Response.json(
      apiSuccess({
        purchaseOrderId: checkout.order.id,
        checkoutUrl: checkout.checkoutUrl,
        reused: checkout.reused,
      }),
      {
        status: checkout.reused ? 200 : 201,
        headers: { "cache-control": "no-store" },
      },
    );
  } catch (error) {
    if (error instanceof StripeGatewayError) {
      return Response.json(apiError(error.code, error.message), {
        status: error.status,
      });
    }
    return managementErrorResponse(error);
  }
}
