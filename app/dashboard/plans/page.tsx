import type { Metadata } from "next";
import Link from "next/link";
import { listPlans } from "@/lib/admin/management";
import { formatMoney } from "@/lib/admin/presentation";
import { getDashboardAccount } from "@/lib/auth/account";
import { getWorkspaceBillingSummary } from "@/lib/billing/management";
import { subscriptionStatusLabels } from "@/lib/billing/presentation";
import { hasStripePaymentConfiguration, platformStripeConfiguration, stripePaymentDiagnostic } from "@/lib/payments/stripe";
import { reconcileWorkspaceExpiredSubscriptions } from "@/lib/purchases/management";
import { getDeploymentProfile } from "@/lib/deployments/profiles";
import { sandboxFirstPurchaseConfig, sandboxFirstPurchaseSelected } from "@/lib/purchases/sandbox-first-purchase-runtime";
import { portableFirstPurchaseConfig, portableFirstPurchaseSelected } from "@/lib/purchases/portable-first-purchase-runtime";
import { SANDBOX_PURCHASE_PRODUCT } from "@/lib/purchases/sandbox-first-purchase-config";

export const metadata: Metadata = { title: "购买套餐" };
export const dynamic = "force-dynamic";

export default async function CustomerPlansPage() {
  const account = await getDashboardAccount();
  const stripe = platformStripeConfiguration();
  const sandbox = stripe.status === "legacy" && sandboxFirstPurchaseSelected();
  const portable = portableFirstPurchaseSelected();
  const scoped = sandboxFirstPurchaseConfig();
  if (!sandbox) await reconcileWorkspaceExpiredSubscriptions(account.workspace.id);
  const [plans, billing] = await Promise.all([
    listPlans({ status: "active" }),
    getWorkspaceBillingSummary(account.workspace.id),
  ]);
  const availablePlans = plans.filter(
    (plan) =>
      plan.productStatus === "active" &&
      plan.templateStatus === "active" &&
      plan.templateVersionStatus === "published" &&
      plan.priceAmount > 0,
  );
  const products = new Map<
    string,
    { name: string; plans: typeof availablePlans }
  >();
  for (const plan of availablePlans) {
    const group = products.get(plan.productId) ?? {
      name: plan.productName,
      plans: [],
    };
    group.plans.push(plan);
    products.set(plan.productId, group);
  }
  const currentByProduct = new Map(
    billing.currentSubscriptions.map((subscription) => [
      subscription.productId,
      subscription,
    ]),
  );
  const fulfillment = portableFirstPurchaseConfig();
  const onlinePaymentEnabled = sandbox ? scoped?.workspaceId === account.workspace.id :
    hasStripePaymentConfiguration() || Boolean(fulfillment);
  const requiresRelease = portable || (stripe.status === "ready" && stripe.native);
  const fulfillmentReady = !requiresRelease || Boolean(fulfillment);

  return (
    <>
      <header className="page-header">
        <p className="page-kicker">PRODUCTS & PLANS</p>
        <h1>选择套餐</h1>
        <p>
          套餐价格、功能和实例参数均来自平台配置。付款成功后系统会创建或续期订阅、自动生成应用实例和 AWS 部署计划。
        </p>
      </header>

      {!onlinePaymentEnabled ? (
        <div className="notice notice-warning billing-alert">
          <strong>在线付款当前不可用</strong>
          <span>请联系平台管理员办理人工付款（{stripePaymentDiagnostic()}）。</span>
        </div>
      ) : null}

      {[...products.entries()].map(([productId, product]) => {
        const current = currentByProduct.get(productId);
        return (
          <section className="data-panel plan-purchase-panel" key={productId}>
            <div className="data-panel-heading">
              <div>
                <h2>{product.name}</h2>
                <p>
                  {current
                    ? `当前订阅：${current.planName} · ${subscriptionStatusLabels[current.status]}`
                    : "尚未订阅，可选择一个套餐购买"}
                </p>
              </div>
              {current ? (
                <Link
                  className="button button-ghost button-small"
                  href="/dashboard/billing"
                >
                  管理当前订阅
                </Link>
              ) : null}
            </div>
            <div className="plan-purchase-grid">
              {product.plans.map((plan) => {
                const isCurrentPlan = current?.planId === plan.id;
                return (
                  <article
                    className={`plan-purchase-card${isCurrentPlan ? " plan-purchase-card-current" : ""}`}
                    key={plan.id}
                  >
                    <div>
                      <p className="page-kicker">
                        {plan.templateName} · v{plan.templateVersion}
                      </p>
                      <h3>{plan.name}</h3>
                      <p>{plan.description || "平台配置的标准服务套餐。"}</p>
                    </div>
                    <strong className="plan-purchase-price">
                      {formatMoney(plan.priceAmount, plan.currency)}
                      <small>/{plan.billingInterval === "year" ? "年" : "月"}</small>
                    </strong>
                    <span className="muted-copy">
                      部署档位：{getDeploymentProfile(plan.deploymentProfileKey).label}
                    </span>
                    {plan.features.length ? (
                      <ul className="value-list compact-list">
                        {plan.features.map((feature) => (
                          <li key={feature}>{feature}</li>
                        ))}
                      </ul>
                    ) : null}
                    <div className="plan-card-actions">
                      {isCurrentPlan && current ? (
                        <>
                          <span className="status-pill status-active">
                            当前订阅套餐
                          </span>
                          <span className="muted-copy">
                            状态：{subscriptionStatusLabels[current.status]}
                          </span>
                        </>
                      ) : current ? (
                        <>
                          <span className="status-pill status-neutral">
                            未订阅此套餐
                          </span>
                          <span className="muted-copy">
                            当前订阅的是 {current.planName}，暂不支持直接切换套餐。
                          </span>
                        </>
                      ) : account.membership.role !== "owner" ? (
                        <span className="muted-copy">
                          仅工作区 Owner 可以购买
                        </span>
                      ) : onlinePaymentEnabled && requiresRelease && (!fulfillmentReady ||
                        plan.productId !== SANDBOX_PURCHASE_PRODUCT || plan.deploymentProfileKey !== "standard-v1") ? (
                        <span className="muted-copy">该套餐尚缺少经核验的开通配置，暂不能购买。</span>
                      ) : onlinePaymentEnabled && (!sandbox || plan.id === scoped?.planId) ? (
                        <Link
                          className="button button-dark button-small"
                          href={`/dashboard/plans/${plan.id}/purchase`}
                        >
                          选择并配置
                        </Link>
                      ) : (
                        <span className="muted-copy">在线付款尚未启用</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}

      {!products.size ? (
        <section className="empty-state standalone-empty">
          <strong>暂无可购买套餐</strong>
          <p>平台管理员尚未发布可在线购买的产品套餐。</p>
        </section>
      ) : null}
    </>
  );
}
