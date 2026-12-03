import {
  ORGANIZATION_POLICY_CHECK_ACTION_ID,
  ORGANIZATION_POLICY_SHOW_ACTION_ID,
  type OrganizationPolicyActionId,
} from '../actions/specs/organizationPolicyActionIdsV1.js';
import { projectOrganizationPolicy } from './organizationPolicyProjection.js';
import { serializeOrganizationPolicyTemplates, type OrganizationPolicyTemplateFormat } from './organizationPolicyTemplates.js';
import { parseOrganizationPolicyV1, projectOrganizationPolicyDiagnostic, type OrganizationPolicyLoadResult } from './organizationPolicyV1.js';

export function executeOrganizationPolicyAction(
  actionId: OrganizationPolicyActionId,
  input: Readonly<{ draftJson?: string; format?: OrganizationPolicyTemplateFormat }>,
  installed: () => OrganizationPolicyLoadResult,
  draft?: OrganizationPolicyLoadResult,
) {
  if (actionId === ORGANIZATION_POLICY_SHOW_ACTION_ID) return projectOrganizationPolicy(installed());
  const parsed = draft ?? (input.draftJson === undefined ? undefined : parseOrganizationPolicyV1(input.draftJson));
  if (actionId === ORGANIZATION_POLICY_CHECK_ACTION_ID) {
    return parsed ? projectOrganizationPolicy(parsed, true) : projectOrganizationPolicy(installed());
  }
  if (parsed?.status === 'invalid') {
    return { status: 'invalid' as const, error: projectOrganizationPolicyDiagnostic(parsed.error) };
  }
  return serializeOrganizationPolicyTemplates(parsed?.status === 'loaded' ? parsed.policy : undefined, input.format);
}
