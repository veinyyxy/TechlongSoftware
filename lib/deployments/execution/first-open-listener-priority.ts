/** Keep the management deny rule immediately ahead of this tenant's 443 rule.
 * CloudFormation's listener priority constraint rejects an occupied pair.
 */
export function portableTenantListenerPriority(instanceId: string): number {
  if (!/^app_[a-f0-9]{24}$/.test(instanceId)) throw Error("FIRST_OPEN_LISTENER_PRIORITY_SCOPE");
  return 100 + 2 * (Number.parseInt(instanceId.slice(4, 12), 16) % 24_950);
}
