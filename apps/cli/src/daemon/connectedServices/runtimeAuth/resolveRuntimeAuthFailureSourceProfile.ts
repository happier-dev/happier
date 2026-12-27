import type { ConnectedServiceRuntimeFailureClassification } from './types';
import { logger } from '@/ui/logger';
import { resolveConnectedServiceGroupMemberByProviderAccountId, type ConnectedServiceGroupMemberProviderAccountIdentity } from '../shared/resolveConnectedServiceGroupMemberByProviderAccountId';

type RuntimeAuthFailureGroupMember = Readonly<{ profileId: string }>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export async function resolveRuntimeAuthFailureSourceProfile(input: Readonly<{
  classification: ConnectedServiceRuntimeFailureClassification;
  getGroupMembers: (groupId: string) => Promise<readonly RuntimeAuthFailureGroupMember[] | null>;
  resolveProviderAccountIdentity: (profileId: string) => Promise<ConnectedServiceGroupMemberProviderAccountIdentity | null>;
}>): Promise<ConnectedServiceRuntimeFailureClassification> {
  const groupId = readNonEmptyString(input.classification.groupId);
  if (!groupId) return input.classification;
  const capturedProfileId = readNonEmptyString(input.classification.profileId);
  const capturedOrganizationId = readNonEmptyString(input.classification.sourceProviderOrganizationId);
  const providerReportedOrganizationId = readNonEmptyString(input.classification.providerReportedOrganizationId);
  const contradictsCapturedOrganization = providerReportedOrganizationId !== null && capturedOrganizationId !== null
    && providerReportedOrganizationId !== capturedOrganizationId;
  // The issuer captured the credential before sending this request.
  if (capturedProfileId && !contradictsCapturedOrganization) return input.classification;

  const sourceProviderAccountId = readNonEmptyString(input.classification.sourceProviderAccountId);
  const hasProviderEvidence = input.classification.providerReportedOrganizationId !== undefined;
  if (!sourceProviderAccountId && !hasProviderEvidence) return input.classification;

  const unattributed = { ...input.classification, profileId: null, groupGeneration: null, expectedCredentialRevision: null };
  const unproven = (reason: string) => {
    logger.warnLocalFile('[CONNECTED SERVICE] Runtime failure account attribution unproven; quota probe required', {
      serviceId: input.classification.serviceId, groupId, reportedProfileId: input.classification.profileId,
      sourceProviderOrganizationId: capturedOrganizationId, providerReportedOrganizationId, reason,
    });
    return unattributed;
  };
  if (hasProviderEvidence && !providerReportedOrganizationId) return unproven('provider_organization_unknown');
  let members: readonly RuntimeAuthFailureGroupMember[] | null;
  try {
    members = await input.getGroupMembers(groupId);
  } catch {
    return unproven('group_read_failed');
  }
  if (!members?.length) return unproven('group_members_unavailable');

  const sourceProfileId = await resolveConnectedServiceGroupMemberByProviderAccountId({
    providerAccountId: hasProviderEvidence ? null : sourceProviderAccountId,
    providerOrganizationId: providerReportedOrganizationId ?? capturedOrganizationId,
    members,
    resolveProviderAccountIdentity: input.resolveProviderAccountIdentity,
  });
  if (!sourceProfileId) return unproven('member_identity_ambiguous_or_unknown');
  if (sourceProfileId === capturedProfileId) return input.classification;
  return {
    ...input.classification,
    profileId: sourceProfileId,
    groupGeneration: null,
    expectedCredentialRevision: null,
  };
}
