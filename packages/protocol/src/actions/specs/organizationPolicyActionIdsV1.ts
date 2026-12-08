export const ORGANIZATION_POLICY_CLI_ROOT = 'policy';
export const ORGANIZATION_POLICY_SHOW_ACTION_ID = 'policy.show';
export const ORGANIZATION_POLICY_CHECK_ACTION_ID = 'policy.check';
export const ORGANIZATION_POLICY_TEMPLATES_ACTION_ID = 'policy.templates';
export const ORGANIZATION_POLICY_ACTION_IDS = [
  ORGANIZATION_POLICY_SHOW_ACTION_ID,
  ORGANIZATION_POLICY_CHECK_ACTION_ID,
  ORGANIZATION_POLICY_TEMPLATES_ACTION_ID,
] as const;
export type OrganizationPolicyActionId = typeof ORGANIZATION_POLICY_ACTION_IDS[number];
export function isOrganizationPolicyActionId(id: string): id is OrganizationPolicyActionId {
  return ORGANIZATION_POLICY_ACTION_IDS.some(actionId => actionId === id);
}
