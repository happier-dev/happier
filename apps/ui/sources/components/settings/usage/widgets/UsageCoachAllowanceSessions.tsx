import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { UsageCoachFinding } from '@happier-dev/protocol/usage/coach/coachFinding';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Item } from '@/components/ui/lists/Item';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { resolveSessionUsageAccount } from '@/sync/domains/connectedServices/resolveSessionUsageAccount';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { hasNewerObservedSessionMetadata } from '@/sync/domains/session/sessionDocumentAdmission';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { compareSessionMetadataRevisions } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { serverFetch } from '@/sync/http/client';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { captureServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { useSessionListRowsByServerId } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { accountKeyOf } from './plans/useUsagePlans';
import { joinUsageCaption, usageAgentTitle } from './usageBodyKit';

const MAX_ALLOWANCE_SESSIONS = 3;

function readCurrentOwnerMetadata(row: SessionListRenderableSession, session: Session | null | undefined) {
  if (!session || hasNewerObservedSessionMetadata(session) || compareSessionMetadataRevisions({
    incomingLayoutVersion: row.metadataLayoutVersion, incomingMetadataVersion: row.metadataVersion,
    storedLayoutVersion: session.metadataLayoutVersion, storedMetadataVersion: session.metadataVersion,
  }) !== 0) return null;
  return readSessionOwnerMetadataView(session);
}

function matchesAllowance(metadata: NonNullable<ReturnType<typeof readCurrentOwnerMetadata>>, agentId: string, planKey: string) {
  const usage = resolveSessionUsageAccount({ metadata, agentId });
  return usage.status === 'known' && usage.groupId === null
    && accountKeyOf(usage.account.service, usage.account.accountId) === planKey;
}

function selectHeldSession(state: StorageState, id: string, scope: ServerAccountScope) {
  return areServerAccountScopesEqual(state.sessionLocalStateScope, scope)
    ? selectHomeQualifiedSession(state, id, scope.serverId, scope.serverId)
    : null;
}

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
  const heldSessions = useStorage(useShallow(state => candidateIds.map(id => selectHeldSession(state, id, lifetime.scope))),
    { sessions: candidateIds, sessionLocalStateScope: true });
  const canReadHeldSessions = useStorage(state => areServerAccountScopesEqual(state.sessionLocalStateScope, lifetime.scope),
    { sessionLocalStateScope: true });
  const planKey = accountKeyOf(allowance.account.service, allowance.account.accountId);

  // Publication can replace a display row without changing its owner-view demand.
  const candidateDemand = React.useMemo(() => JSON.stringify(candidates.map(({ row }) =>
    [row.id, row.metadataLayoutVersion, row.metadataVersion])), [candidates]);
  const readMissingSessions = React.useEffectEvent(async (signal: AbortSignal) => {
    const isCurrent = () => !signal.aborted && lifetime.isCurrent();
    const readHeld = (id: string) => selectHeldSession(getStorage().getState(), id, lifetime.scope);
    let authority: ServerAccountRequestAuthority | undefined;
    let matched = 0;
    try {
      for (const { row, agentId } of candidates) {
        if (!isCurrent()) return;
        let metadata = readCurrentOwnerMetadata(row, readHeld(row.id));
        if (!metadata) {
          authority ??= await captureServerRequestAuthorityForServerAccountScope({
            scope: lifetime.scope, signal, activeRequest: (path, init) => serverFetch(path, init),
          });
          if (!isCurrent()) return;
          await getSyncSingleton().ensureSessionVisibleForMessageRoute(row.id, {
            serverId, authority, scopeCurrentness: isCurrent, signal, forceRefresh: true, hydrateMessages: false,
          }).catch(() => {});
          if (!isCurrent()) return;
          metadata = readCurrentOwnerMetadata(row, readHeld(row.id));
        }
        if (metadata && matchesAllowance(metadata, agentId, planKey)) {
          matched += 1;
          if (matched === MAX_ALLOWANCE_SESSIONS) return;
        }
      }
    } finally { await releaseCompletedServerRequest(authority); }
  });
  React.useEffect(() => {
    if (!canReadHeldSessions || !lifetime.isCurrent()) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    void readMissingSessions(controller.signal).catch(() => {});
    return () => {
      controller.abort();
      retirement.dispose();
    };
  }, [canReadHeldSessions, candidateDemand, lifetime, planKey]);

  if (!lifetime.isCurrent()) return null;
  const rows: React.ReactNode[] = [];
  for (const [index, { row, reason, agentId }] of candidates.entries()) {
    const metadata = readCurrentOwnerMetadata(row, heldSessions[index]);
    if (!metadata || !matchesAllowance(metadata, agentId, planKey)) continue;
    rows.push(<Item key={row.id} testID={`${props.testID}.${row.id}`} title={getSessionName(row, serverId, { snapshotOnly: true })}
      subtitle={joinUsageCaption(usageAgentTitle(agentId), reason) ?? undefined} onPress={() => {
        if (lifetime.isCurrent()) router.push(buildScopedSessionRouteHref({ sessionId: row.id, serverId }) as Parameters<typeof router.push>[0]);
      }} />);
    if (rows.length === MAX_ALLOWANCE_SESSIONS) break;
  }
  return <>{rows}</>;
}
