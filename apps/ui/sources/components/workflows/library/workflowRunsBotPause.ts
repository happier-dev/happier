import * as React from 'react';
import { WORKFLOW_RUN_STATES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useAppShellPluginUiProjectionSubscription } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readNativeTaskItemsForSessions } from '@/components/boards/model/readNativeTaskItemsForSessions';
import { buildBotsRosterQueryHomes } from '@/components/sessions/bots/botsRosterQueryHomes';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { confirmBotPauseBatch, readBotPauseNames } from '@/components/sessions/work/useBotPause';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
  resolveSessionListHomeKey, resolveSessionListHomeSubscriptionKeys,
} from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { useSessionListQuerySourceState } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { useStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { listAllWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import type { SessionListBotRowsByServerId } from '@/sync/store/domains/sessionListBotSelection';
import { t } from '@/text';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { fireAndForget } from '@/utils/system/fireAndForget';

const ACTIVE_RUN_STATES = WORKFLOW_RUN_STATES_V1.filter(state => !isTerminalWorkflowRunState(state));

function readAdmittedBotRuns(sessionId: string, accountLifetime: ServerAccountScopeLifetime, signal: AbortSignal) {
  return listAllWorkflowRuns({ filter: { workSessionId: sessionId, states: ACTIVE_RUN_STATES }, accountLifetime, signal });
}

type WorkflowRunsBotPause = Readonly<{
  ownCount: number;
  pauseIds: readonly string[];
  resumeIds: readonly string[];
}>;

const EMPTY: WorkflowRunsBotPause = Object.freeze({ ownCount: 0, pauseIds: [], resumeIds: [] });
function isOwnedBot(row: SessionListRenderableSession): boolean {
  return row.owner === undefined && isSessionAccessOwner(row.access, row.accessLevel);
}

export function projectWorkflowRunsBotPause(
  rows: SessionListBotRowsByServerId[string] | null,
  addresses: readonly Readonly<{ sessionId: string }>[],
  previous: WorkflowRunsBotPause = EMPTY,
): WorkflowRunsBotPause {
  let ownCount = 0;
  const pauseIds: string[] = [];
  const pausedByTime = new Map<number, string[]>();
  let latestPauseTime = -Infinity;
  for (const { sessionId } of addresses) {
    const row = rows?.[sessionId];
    if (!row || !isOwnedBot(row)) continue;
    ownCount += 1;
    const pausedAt = row.botPausedAt;
    if (pausedAt == null) {
      pauseIds.push(sessionId);
      continue;
    }
    const group = pausedByTime.get(pausedAt);
    if (group) group.push(sessionId);
    else pausedByTime.set(pausedAt, [sessionId]);
    latestPauseTime = Math.max(latestPauseTime, pausedAt);
  }

  // A bulk press writes one timestamp. Prefer the latest shared time over an individual pause.
  let latestSharedPauseTime = -Infinity;
  for (const [time, ids] of pausedByTime) {
    if (ids.length > 1) latestSharedPauseTime = Math.max(latestSharedPauseTime, time);
  }
  const resumeIds = pausedByTime.get(latestSharedPauseTime === -Infinity ? latestPauseTime : latestSharedPauseTime) ?? [];
  pauseIds.sort();
  resumeIds.sort();
  return previous.ownCount === ownCount
    && sameIds(previous.pauseIds, pauseIds) && sameIds(previous.resumeIds, resumeIds)
    ? previous
    : { ownCount, pauseIds, resumeIds };
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function useWorkflowRunsBotPause(
  serverId: string | null,
  lifetime: ServerAccountScopeLifetime | null,
  showPauseAll: boolean,
) {
  const addressedHome = lifetime === null ? null : serverId;
  const rowScope = React.useMemo(() => ({
    sessionListBotRowsByServerId: resolveSessionListHomeSubscriptionKeys(addressedHome),
  }), [addressedHome]);
  const rows = useStorage(state => {
    const home = resolveSessionListHomeKey(state.sessionListBotRowsByServerId, addressedHome);
    return home === null ? null : state.sessionListBotRowsByServerId[home] ?? null;
  }, rowScope);
  // A quiet Runs page only needs a complete roster when the loaded rows could show a Resume banner.
  const enabled = addressedHome !== null && (showPauseAll
    || (rows !== null && Object.values(rows).some(row => row.botPausedAt != null && isOwnedBot(row))));
  const homes = React.useMemo(() => serverId === null ? [] : buildBotsRosterQueryHomes([serverId]).map(home => ({
    ...home, readMode: 'complete' as const, queryMembership: 'rowOnly' as const,
  })), [serverId]);
  const query = useSessionListQuerySourceState({ enabled, homes });
  const key = resolveSessionListHomeKey(query.statesByServerId, serverId);
  const home = key ? query.statesByServerId[key] : undefined;
  const addresses = enabled && query.coverageComplete ? home?.addresses : undefined;
  const previous = React.useRef(EMPTY);
  const state = React.useMemo(() => {
    previous.current = addresses ? projectWorkflowRunsBotPause(rows, addresses, previous.current) : EMPTY;
    return previous.current;
  }, [addresses, rows]);

  const appShell = useAppShellPluginUiProjectionSubscription();
  const [pending, setPending] = React.useState<'pause' | 'resume' | null>(null);
  const apply = useEventCallback(async (intent: 'pause' | 'resume') => {
    const ids = intent === 'pause' ? state.pauseIds : state.resumeIds;
    if (pending !== null || !lifetime?.isCurrent() || serverId === null || ids.length === 0) return;
    setPending(intent);
    try {
      if (intent === 'pause') {
        const controller = new AbortController();
        const { signal } = controller;
        const retirement = lifetime.onRetire(() => controller.abort());
        try {
          const tasks = readNativeTaskItemsForSessions({ appShell, lifetime, sessionIds: ids, signal }).catch(() => null);
          const groups = await Promise.all(ids.map(async sessionId => ({
            sessionId,
            name: sessionDisplayTitle(rows?.[sessionId] ?? null, serverId) ?? t('session.untitled'),
            preview: await readBotPauseNames({
              sessionId, lifetime, signal,
              runs: readAdmittedBotRuns(sessionId, lifetime, signal).catch(() => null),
              tasks: tasks.then(items => items && { items, sessionId, scope: lifetime.scope }),
            }),
          })));
          if (signal.aborted || !await confirmBotPauseBatch({
            groups, signal, confirmText: t('workflows.destination.now.botsPauseAll'),
          }) || !lifetime.isCurrent()) return;
        } finally {
          retirement.dispose();
        }
      }
      const pausedAt = intent === 'pause' ? Date.now() : null;
      const results = await Promise.all(ids.map(sessionId =>
        sessionDisplayActions.setBotPausedAt(sessionId, pausedAt, { serverId }).catch(() => ({ ok: false }))));
      if (results.some(result => !result.ok)) {
        publishPresentationNotice({
          key: 'workflow-runs:bots-pause',
          message: intent === 'pause'
            ? t('workflows.destination.now.botsPauseFailed')
            : t('workflows.destination.now.botsResumeFailed'),
          severity: 'error',
        });
      }
    } finally {
      setPending(null);
    }
  });
  const pauseAll = useEventCallback(() => { void apply('pause'); });
  const resume = useEventCallback(() => { void apply('resume'); });
  const retry = useEventCallback(() => fireAndForget(query.retry(), { tag: 'WorkflowRuns.bots.retry' }));
  const partial = enabled && !query.coverageComplete
    && (home?.phase === 'error' || home?.phase === 'offline' || home?.phase === 'not_selected' || home?.phase === 'ready');
  return { state, pending, pauseAll, resume, partial, retry };
}
