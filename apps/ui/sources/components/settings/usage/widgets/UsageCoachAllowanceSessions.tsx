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
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { hasNewerObservedSessionMetadata, readLatestSessionMetadataRevision } from '@/sync/domains/session/sessionDocumentAdmission';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { compareSessionMetadataRevisions } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useSessionListRowsByServerId } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { accountKeyOf } from './plans/useUsagePlans';
import { joinUsageCaption, usageAgentTitle } from './usageBodyKit';

const MAX_ALLOWANCE_SESSIONS = 3;

function readCurrentOwnerMetadata(revision: ReturnType<typeof readLatestSessionMetadataRevision>, session: Session | null | undefined) {
  if (!session || hasNewerObservedSessionMetadata(session) || compareSessionMetadataRevisions({
    incomingLayoutVersion: revision.metadataLayoutVersion, incomingMetadataVersion: revision.metadataVersion,
    storedLayoutVersion: session.metadataLayoutVersion, storedMetadataVersion: session.metadataVersion,
  }) !== 0) return null;
  const metadata = readSessionOwnerMetadataView(session);
  const agentId = metadata && readSessionPresentationAgentId(session);
  return metadata && agentId ? { metadata, agentId } : null;
}

function selectHeldSession(state: StorageState, id: string, scope: ServerAccountScope) {
  return areServerAccountScopesEqual(state.sessionLocalStateScope, scope)
    ? selectHomeQualifiedSession(state, id, scope.serverId, scope.serverId)
    : null;
}

type AllowanceCandidate = Readonly<{
  row: NonNullable<ReturnType<typeof readSessionListRowsForServerId>>[string];
  waiting: boolean;
  reason: string;
  revision: ReturnType<typeof readLatestSessionMetadataRevision>;
}>;

type AllowanceSuggestion = Readonly<{
  row: AllowanceCandidate['row'];
  reason: string;
  agentId: NonNullable<ReturnType<typeof readSessionPresentationAgentId>>;
}>;

const AllowanceSessions = React.createContext<ReadonlyMap<string, readonly AllowanceSuggestion[]> | null>(null);

export function UsageCoachAllowanceSessionScope({ lifetime, children }: React.PropsWithChildren<{
  lifetime: ServerAccountScopeLifetime | undefined;
}>) {
  const scope = lifetime?.scope;
  const serverId = scope?.serverId;
  const candidates = useSessionListRowsByServerId(serverId ? [serverId] : [], React.useCallback((rows): AllowanceCandidate[] => {
    if (!serverId) return [];
    const bucket = readSessionListRowsForServerId(rows, serverId);
    return Object.values(bucket ?? {}).flatMap(row => {
      if (row.archivedAt != null || row.metadataUnavailable || !isSessionAccessOwner(row.access, row.accessLevel)) return [];
      const waiting = row.openApprovalObservedAt != null || row.hasPendingUserActionRequests === true
        || (row.hasPendingPermissionRequests === true && row.canApprovePermissions !== false);
      // Runtime approvals can already be current when the shared display is unopened.
      const work = !waiting && !hasNewerObservedSessionMetadata(row) ? row.workDisplay : null;
      const progress = work?.taskProgress;
      const reason = waiting ? t('session.transcriptNavigation.waitingForYou')
        : progress && progress.done < progress.total
          ? t('usage.board.coach.sessionStepsOpen', { open: progress.total - progress.done, total: progress.total })
          : work?.hasActiveGoal ? t('usage.board.coach.sessionGoalOpen') : null;
      return reason ? [{ row, waiting, reason, revision: readLatestSessionMetadataRevision(row) }] : [];
    }).sort((left, right) => Number(right.waiting) - Number(left.waiting)
      || resolveSessionListRenderableMeaningfulActivityAt(right.row) - resolveSessionListRenderableMeaningfulActivityAt(left.row));
  }, [serverId]));
  const candidateIds = React.useMemo(() => candidates.map(({ row }) => row.id), [candidates]);
  const heldSessions = useStorage(useShallow(state => scope ? candidateIds.map(id => selectHeldSession(state, id, scope)) : []),
    { sessions: candidateIds, sessionLocalStateScope: true });
  const canReadHeldSessions = useStorage(state => areServerAccountScopesEqual(state.sessionLocalStateScope, scope),
    { sessionLocalStateScope: true });

  // Publication can replace or reorder a display row without changing its owner-view demand.
  const candidateDemand = React.useMemo(() => JSON.stringify(candidates.map(({ row, revision }) =>
    [row.id, revision.metadataLayoutVersion, revision.metadataVersion] as const)
    .sort(([left], [right]) => left.localeCompare(right))), [candidates]);
  const readMissingSessions = React.useEffectEvent(async (lifetime: ServerAccountScopeLifetime, signal: AbortSignal) => {
    const state = getStorage().getState();
    const missingIds = candidates.flatMap(({ row, revision }) =>
      readCurrentOwnerMetadata(revision, selectHeldSession(state, row.id, lifetime.scope)) ? [] : [row.id]);
    await getSyncSingleton().hydrateSessionSnapshots(missingIds, lifetime, signal);
  });
  React.useEffect(() => {
    if (!canReadHeldSessions || !lifetime?.isCurrent()) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    void readMissingSessions(lifetime, controller.signal).catch(() => {});
    return () => {
      controller.abort();
      retirement.dispose();
    };
  }, [canReadHeldSessions, candidateDemand, lifetime]);
  const suggestions = React.useMemo(() => {
    const byPlan = new Map<string, AllowanceSuggestion[]>();
    for (const [index, { row, reason, revision }] of candidates.entries()) {
      const owner = readCurrentOwnerMetadata(revision, heldSessions[index]);
      if (!owner) continue;
      const usage = resolveSessionUsageAccount(owner);
      if (usage.status !== 'known' || usage.groupId !== null) continue;
      const planKey = accountKeyOf(usage.account.service, usage.account.accountId);
      const rows = byPlan.get(planKey) ?? [];
      if (rows.length === MAX_ALLOWANCE_SESSIONS) continue;
      rows.push({ row, reason, agentId: owner.agentId });
      byPlan.set(planKey, rows);
    }
    return byPlan;
  }, [candidates, heldSessions]);
  return <AllowanceSessions.Provider value={lifetime ? suggestions : null}>{children}</AllowanceSessions.Provider>;
}

export function UsageCoachAllowanceSessions(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  allowance: NonNullable<UsageCoachFinding['allowance']>;
  testID: string;
}>) {
  const { lifetime, allowance } = props;
  const { serverId } = lifetime.scope;
  const router = useRouter();
  const data = React.useContext(AllowanceSessions);
  if (!data || !lifetime.isCurrent()) return null;
  const planKey = accountKeyOf(allowance.account.service, allowance.account.accountId);
  return <>{data.get(planKey)?.map(({ row, reason, agentId }) => (
    <Item key={row.id} testID={`${props.testID}.${row.id}`} title={getSessionName(row, serverId, { snapshotOnly: true })}
      subtitle={joinUsageCaption(usageAgentTitle(agentId), reason) ?? undefined} onPress={() => {
        if (lifetime.isCurrent()) router.push(buildScopedSessionRouteHref({ sessionId: row.id, serverId }) as Parameters<typeof router.push>[0]);
      }} />
  ))}</>;
}
