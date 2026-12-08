import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';

import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { selectConnectedServiceAuthGroupCandidate } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { buildQualifiedConnectedAccountAuthGroupSwitchState, readActiveTeamCredentialGroupMember } from '../accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import {
  resolveAuthGroupSwitchPolicyResult,
  resolveEarliestRetryAtMs,
  type ConnectedServiceAuthGroupSwitchResult,
} from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import type { PinnedTeamPoolRecoverySelection } from './resolveConnectedServiceRuntimeAuthRecoverySelection';
import type { ConnectedServiceRuntimeFailureClassification } from './types';

export function assessPinnedTeamPoolExhaustion(input: Readonly<{
  group: QualifiedConnectedAccountGroupV4;
  selection: PinnedTeamPoolRecoverySelection;
  classification: ConnectedServiceRuntimeFailureClassification;
  sourceMetadata: Record<string, unknown>;
  nowMs: number;
}>): ConnectedServiceAuthGroupSwitchResult | 'switch_coordinator_unavailable' | null {
  const { group, selection, classification } = input;
  if (group.ref.groupId !== selection.groupId
    || buildQualifiedPluginContributionKey(group.ref.service) !== selection.serviceId) return null;
  const teamMember = readActiveTeamCredentialGroupMember(group);
  if (!teamMember || !('teamCredential' in teamMember)
    || teamMember.teamCredential.resourceId !== selection.binding.resourceId) return null;

  const state = buildQualifiedConnectedAccountAuthGroupSwitchState({ group, profiles: [], includeBorrowedForSelectionRead: true });
  const policyResult = resolveAuthGroupSwitchPolicyResult({
    trigger: 'classified_failure', request: { reason: classification.kind, resetsAtMs: classification.resetsAtMs }, loaded: state,
  });
  if (policyResult) return policyResult;

  const target = resolveBackendTargetFromSessionMetadata(input.sourceMetadata);
  const modelId = target
    ? resolveSessionModelSelectionFromMetadata(input.sourceMetadata, buildBackendTargetKeyV2(target))?.ref.modelId
    : undefined;
  const candidates = selectConnectedServiceAuthGroupCandidate({
    ...state, nowMs: input.nowMs, modelId, providerLimitId: classification.providerLimitId ?? modelId,
    reason: classification.kind,
    // The failed request proved exhaustion of the admitted source, regardless of its reset time.
    allowCurrentProfileRetry: false,
  });
  if (candidates.reason === 'manual_strategy') return { status: 'manual_strategy', generation: state.generation };
  if (candidates.selected) {
    // A borrowed source has no owned credential revision for the same-provider switch CAS.
    return 'switch_coordinator_unavailable';
  }
  const excluded = candidates.excluded.map(member => member.reason === 'current_active'
    ? { ...member, reason: 'quota_exhausted' as const, retryAtMs: classification.resetsAtMs }
    : member);
  return {
    status: 'no_eligible_member', generation: state.generation, groupExhausted: true,
    activeProfileId: state.activeProfileId, retryAtMs: resolveEarliestRetryAtMs(excluded), excluded,
  };
}
