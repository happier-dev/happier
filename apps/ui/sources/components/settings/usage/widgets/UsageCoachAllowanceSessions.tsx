import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { UsageCoachFinding } from '@happier-dev/protocol/usage/coach/coachFinding';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Item } from '@/components/ui/lists/Item';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { resolveSessionUsageAccount } from '@/sync/domains/connectedServices/resolveSessionUsageAccount';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { hasNewerObservedSessionMetadata } from '@/sync/domains/session/sessionDocumentAdmission';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { compareSessionMetadataRevisions } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { useSessionListRowsByServerId } from '@/sync/store/hooks';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { accountKeyOf } from './plans/useUsagePlans';
import { joinUsageCaption, usageAgentTitle } from './usageBodyKit';

export function UsageCoachAllowanceSessions(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  allowance: NonNullable<UsageCoachFinding['allowance']>;
  testID: string;
}>) {
  const { lifetime, allowance } = props;
  const { serverId } = lifetime.scope;
  const router = useRouter();
  const candidates = useSessionListRowsByServerId([serverId], React.useCallback(rows => {
    const bucket = readSessionListRowsForServerId(rows, serverId);
    return Object.values(bucket ?? {}).flatMap(row => {
      if (row.archivedAt != null || row.metadataUnavailable || hasNewerObservedSessionMetadata(row)
        || !isSessionAccessOwner(row.access, row.accessLevel)) return [];
      const waiting = row.openApprovalObservedAt != null || row.hasPendingUserActionRequests === true
        || (row.hasPendingPermissionRequests === true && row.canApprovePermissions !== false);
      const progress = row.workDisplay?.taskProgress;
      const reason = waiting ? t('session.transcriptNavigation.waitingForYou')
        : progress && progress.done < progress.total
          ? t('usage.board.coach.sessionStepsOpen', { open: progress.total - progress.done, total: progress.total })
          : row.workDisplay?.hasActiveGoal ? t('usage.board.coach.sessionGoalOpen') : null;
      const agentId = reason ? readSessionRowPresentationAgentId(row) : null;
      return reason && agentId ? [{ row, waiting, reason, agentId }] : [];
    }).sort((left, right) => Number(right.waiting) - Number(left.waiting)
      || resolveSessionListRenderableMeaningfulActivityAt(right.row) - resolveSessionListRenderableMeaningfulActivityAt(left.row));
  }, [serverId]));
  const candidateIds = React.useMemo(() => candidates.map(({ row }) => row.id), [candidates]);
  // The list owns unfinished work. Only an already-held, same-Home owner view can supply the private binding.
  const heldSessions = useStorage(useShallow(state => (
    areServerAccountScopesEqual(state.sessionLocalStateScope, lifetime.scope)
      ? candidateIds.map(id => selectHomeQualifiedSession(state, id, serverId, serverId))
      : []
  )), { sessions: candidateIds, sessionLocalStateScope: true });

  if (!lifetime.isCurrent()) return null;
  const planKey = accountKeyOf(allowance.account.service, allowance.account.accountId);
  const rows: React.ReactNode[] = [];
  for (const [index, { row, reason, agentId }] of candidates.entries()) {
    const session = heldSessions[index];
    if (!session || hasNewerObservedSessionMetadata(session) || compareSessionMetadataRevisions({
      incomingLayoutVersion: row.metadataLayoutVersion, incomingMetadataVersion: row.metadataVersion,
      storedLayoutVersion: session.metadataLayoutVersion, storedMetadataVersion: session.metadataVersion,
    }) !== 0) continue;
    const usage = resolveSessionUsageAccount({ metadata: readSessionOwnerMetadataView(session), agentId });
    if (usage.status !== 'known' || usage.groupId !== null || accountKeyOf(usage.account.service, usage.account.accountId) !== planKey) continue;
    rows.push(<Item key={row.id} testID={`${props.testID}.${row.id}`} title={getSessionName(row, serverId, { snapshotOnly: true })}
      subtitle={joinUsageCaption(usageAgentTitle(agentId), reason) ?? undefined} onPress={() => {
        if (lifetime.isCurrent()) router.push(buildScopedSessionRouteHref({ sessionId: row.id, serverId }) as Parameters<typeof router.push>[0]);
      }} />);
    if (rows.length === 3) break;
  }
  return <>{rows}</>;
}
