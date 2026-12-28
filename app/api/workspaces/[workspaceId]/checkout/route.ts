import { apiError, apiSuccess } from "@/lib/api/response";
import { managementErrorResponse, readJsonBody } from "@/lib/admin/http";
import { getApiAccount } from "@/lib/auth/account";
import { createPaymentCheckout } from "@/lib/payments/management";
import { hasStripePaymentConfiguration, stripeCheckoutOrigin, stripePaymentDiagnostic, StripeGatewayError } from "@/lib/payments/stripe";
import { validateCheckoutInput } from "@/lib/payments/validation";

interface RouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const account = await getApiAccount();
  if (!account) {
    return Response.json(apiError("UNAUTHORIZED", "请先登录后再发起在线付款。"), { status: 401 });
  }

  const { workspaceId } = await context.params;
  if (
    account.workspace.id !== workspaceId ||
    account.membership.role !== "owner"
  ) {
    return Response.json(
      apiError("WORKSPACE_BILLING_FORBIDDEN", "只有当前工作区 Owner 可以发起在线付款。"),
      { status: 403 },
    );
  }
  if (!hasStripePaymentConfiguration()) {
    return Response.json(
      apiError(stripePaymentDiagnostic(), "在线支付当前不可用，请联系平台管理员。"),
      { status: 503 },
    );
  }
  const origin = stripeCheckoutOrigin(request);
  if (!origin) return Response.json(apiError("INVALID_CHECKOUT_ORIGIN", "在线付款必须从平台发起。"), { status: 403 });

  try {
    const result = validateCheckoutInput(await readJsonBody(request));
    if (!result.data) {
      return Response.json(
        apiError("VALIDATION_ERROR", "请先选择平台配置的待付款订阅。", result.errors),
        { status: 400 },
      );
    }
    const checkout = await createPaymentCheckout({
      workspaceId,
      subscriptionId: result.data.subscriptionId,
      initiatedByUserId: account.user.id,
      customerEmail: account.user.email,
      origin,
    });
    return Response.json(
      apiSuccess({
        checkoutUrl: checkout.checkoutUrl,
        checkoutId: checkout.checkout.id,
        reused: checkout.reused,
      }),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof StripeGatewayError) {
      return Response.json(apiError(error.code, error.message), { status: error.status });
    }
    return managementErrorResponse(error);
  }
}
