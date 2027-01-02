import * as React from 'react';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useWorkflowRunDetailRead } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storage';
import { storage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { createWorkflowRunRoute, resolveWorkflowRunOccurrenceTarget } from '@/sync/domains/workflows/workflowRunRoute';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useCanOpenWorkerSession, WorkerDeliverables, WorkerUpdateCard } from './WorkerUpdateCard';

type RetainedRunReport = Readonly<{
  messageId: string;
  update: WorkerUpdateV1;
  at: number;
}>;
type RunReportSelection = Readonly<{
  loaded: boolean;
  report: RetainedRunReport | null;
}>;
const NOT_LOADED: RunReportSelection = Object.freeze({
  loaded: false,
  report: null,
});

/**
 * The retained report of one Execution Run, as its host Session's transcript holds it (the `worker-update`
 * the Run posted on settling), drawn by the one `WorkerUpdateCard`. The transcript's own latest-report
 * projection names the row. A Session this device has not read starts its ordinary first transcript read.
 * A Task with a managed Workflow Run can open that Run from the fallback.
 */
type RunReportCardProps = Readonly<{
  serverId: string;
  run: Readonly<{ sessionId: string; runId: string }>;
  fallback?: React.ReactNode;
  testID?: string;
  taskResult?: 'files' | 'run';
  accountLifetime?: ServerAccountScopeLifetime;
}>;

export function RunReportCard(props: RunReportCardProps): React.ReactElement {
  if (props.taskResult === 'run') return <>
    {props.accountLifetime ? <TaskWorkflowRunLink runId={props.run.runId} lifetime={props.accountLifetime} /> : props.fallback}
  </>;
  return <ExecutionRunReportCard {...props} />;
}

function ExecutionRunReportCard(props: RunReportCardProps): React.ReactElement {
  const activeServerId = useActiveServerSnapshot(true).serverId;
  const sameHome =
    Boolean(activeServerId) &&
    areServerProfileIdentifiersEquivalent(activeServerId, props.serverId);
  const { sessionId, runId } = props.run;
  // One stable selection: the store re-runs it on each notification and compares by identity.
  const selector = React.useMemo(() => {
    const address = normalizeSessionAddress(props.serverId, sessionId);
    let last = NOT_LOADED;
    return (state: StorageState): RunReportSelection => {
      const transcript = sameHome
        ? readStoredSessionTranscriptForAddress(state, address, {
            activeServerId,
          })
        : null;
      const messageId =
        transcript?.latestWorkerUpdates?.execution_run?.[runId]?.messageId;
      const message = messageId
        ? transcript?.messagesById?.[messageId]
        : undefined;
      const update =
        message?.kind === 'agent-event' &&
        message.event.type === 'worker-update'
          ? message.event.update
          : null;
      const loaded = transcript?.isLoaded === true;
      const report =
        update && messageId
          ? last.report?.messageId === messageId &&
            last.report.update === update
            ? last.report
            : { messageId, update, at: message?.createdAt ?? 0 }
          : null;
      if (last.loaded !== loaded || last.report !== report)
        last = { loaded, report };
      return last;
    };
  }, [activeServerId, props.serverId, runId, sameHome, sessionId]);
  const { loaded, report } = useStorage(selector, {
    sessionMessages: [sessionId],
  });
  React.useEffect(() => {
    if (!sameHome || loaded) return;
    const session = storage.getState().sessions[sessionId];
    if (session && areServerProfileIdentifiersEquivalent(session.serverId ?? activeServerId, props.serverId)) {
      sync.onSessionOpenRequested(sessionId, props.serverId);
      return;
    }
    fireAndForget(sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId: props.serverId }), {
      tag: 'RunReportCard.hydrateSession',
    });
  }, [activeServerId, loaded, sameHome, sessionId, props.serverId]);
  if (!report) return <>
    {props.fallback ?? null}
    {props.accountLifetime && props.taskResult !== 'files'
      ? <TaskWorkflowRunLink runId={runId} lifetime={props.accountLifetime} />
      : null}
  </>;
  return (
    <AppSessionTranscriptSourceProvider
      sessionId={sessionId}
      serverId={props.serverId}
    >
      {props.taskResult === 'files'
        ? <TaskReturnedFiles update={report.update} serverId={props.serverId} sessionId={sessionId} />
        : <WorkerUpdateCard update={report.update} serverId={props.serverId} at={report.at} />}
    </AppSessionTranscriptSourceProvider>
  );
}

function TaskWorkflowRunLink({ runId, lifetime }: Readonly<{ runId: string; lifetime: ServerAccountScopeLifetime }>) {
  const router = useRouter();
  const { detail } = useWorkflowRunDetailRead(runId, lifetime);
  if (!detail || !lifetime.isCurrent()) return null;

  const target = resolveWorkflowRunOccurrenceTarget(runId, detail.run, lifetime.scope.accountId) ?? runId;
  return (
    <TextLinkButton testID="task-result-open-workflow-run" label={t('workflows.run.open')} size="meta"
      onPress={() => {
        if (lifetime.isCurrent()) router.push(createWorkflowRunRoute(target, lifetime.scope.serverId));
      }} />
  );
}

function TaskReturnedFiles({ update, serverId, sessionId }: Readonly<{ update: WorkerUpdateV1; serverId: string; sessionId: string }>) {
  const allowed = useCanOpenWorkerSession(sessionId, '', serverId);
  const files = React.useMemo(() => update.deliverables?.filter(file => file.kind === 'workspace_file'), [update.deliverables]);
  return allowed && files?.length ? <WorkerDeliverables deliverables={files} serverId={serverId} enabled pictures={false} /> : null;
}
