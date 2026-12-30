import * as React from 'react';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import type { SkillListItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { resolveSkillReachV1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import type { FeatureLocalPolicySettings } from '@/sync/domains/features/featureLocalPolicy';
import { resolveRuntimeFeatureDecisionFromSnapshot, useServerFeaturesSnapshotForServerId,
  type ServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';

export function createSkillFeatureEnabled(
  serverId: string | null | undefined,
  settings: FeatureLocalPolicySettings,
  snapshot: ServerFeaturesRuntimeSnapshot,
) {
  const scope = { scopeKind: 'spawn' as const, ...(serverId ? { serverId } : {}) };
  return (featureId: FeatureId) => resolveRuntimeFeatureDecisionFromSnapshot({ featureId, settings, snapshot, scope })?.state === 'enabled';
}

const libraryReachContext = { machineId: '', machinePlatform: null, directory: null, projectKey: null, agentId: null };

export function filterAvailableSkillLibraryItems(items: readonly SkillListItemV1[], isFeatureEnabled: (featureId: FeatureId) => boolean) {
  const available = items.filter(item => resolveSkillReachV1(item.skillId, [], libraryReachContext, isFeatureEnabled).available);
  return available.length === items.length ? items : available;
}

/** The library and reach views consume the same scoped feature-decision owner. */
export function useSkillFeatureEnabled(serverId: string | null | undefined) {
  const settings = useFeatureLocalPolicySettings();
  const snapshot = useServerFeaturesSnapshotForServerId(serverId ?? '', { enabled: Boolean(serverId) });
  return React.useMemo(() => createSkillFeatureEnabled(serverId, settings, snapshot), [serverId, settings, snapshot]);
}
