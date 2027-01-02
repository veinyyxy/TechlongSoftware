export function postgresErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error) || typeof error.code !== "string") return;
  return /^[A-Z0-9]{5}$/.test(error.code) ? error.code : undefined;
}
