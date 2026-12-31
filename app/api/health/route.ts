import { apiSuccess } from "@/lib/api/response";
import { platformConfig } from "@/config/platform";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

export async function GET() {
  const hosted = typeof process !== "undefined" && process.env.TECHLONG_PLATFORM_WEB_READINESS === "v1";
  const headers = { "cache-control": "no-store" };
  if (hosted) {
    const ready = env.TECHLONG_PLATFORM_WEB_READY as (() => Promise<boolean>) | undefined;
    if (!ready || !await ready().catch(() => false)) {
      return Response.json({ data: { status: "unavailable", service: "saas-platform" } }, { status: 503, headers });
    }
  }
  return Response.json(
    apiSuccess({
      status: "ok",
      service: "saas-platform",
      phase: platformConfig.phase,
      timestamp: new Date().toISOString(),
    }),
    { headers: { ...headers, ...(hosted && { "x-techlong-web-readiness": "v1" }) } },
  );
}
