import type { FirstOpenEnvironmentScope } from "../../ops/platform-hosting-v1/first-open-environment.ts";

export type FirstOpenPaymentMode = "test" | "tenant-authorized";
export type FirstOpenPaymentPin = { arn: string; versionId: string };

export async function readFirstOpenPaymentPin(db: ApplicationDatabase, environment: FirstOpenEnvironmentScope,
  workspaceId: string, approvedAt: number | null = null): Promise<FirstOpenPaymentPin | null> {
  if (!/^wsp_[a-f0-9]{24}$/.test(workspaceId)) return null;
  const pin = await db.prepare(`SELECT arn, version_id AS "versionId"
    FROM public.read_current_tenant_payment_authorization($1, $2,
      coalesce($3::bigint, floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint))`)
    .bind(environment.environmentId, workspaceId, approvedAt).first<FirstOpenPaymentPin>();
  const prefix = `arn:aws:secretsmanager:${environment.region}:${environment.account}:secret:techlong/${environment.environmentKey}/tenant-payment/${workspaceId}-`;
  return pin && typeof pin.arn === "string" && pin.arn.startsWith(prefix) &&
    /^[A-Za-z0-9]{6}$/.test(pin.arn.slice(prefix.length)) && typeof pin.versionId === "string" &&
    /^[A-Za-z0-9-]{32,64}$/.test(pin.versionId) ? pin : null;
}
