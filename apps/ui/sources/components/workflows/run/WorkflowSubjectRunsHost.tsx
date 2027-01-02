import * as React from 'react';
import { useRouter, type Href } from 'expo-router';
import type { WorkflowRunsForSubjectProps } from '@happier-dev/plugin-ui/components';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowRunSubjectWindowId } from '@/sync/domains/workflows/workflowRunListActions';
import { createWorkflowInvocationRoute, createWorkflowRunListRowRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';
import { useWorkflowRunWindow } from '../library/workflowLibraryReads';
import { useWorkflowCardModal } from './useWorkflowCardModal';
import { WorkflowSubjectRuns } from './WorkflowSubjectRuns';
import { WorkflowTaskTakeRun } from './WorkflowTaskTakeRun';
import type { WorkflowSubjectStart } from './WorkflowSubjectStart';

const LazyWorkflowSubjectStart = retryableLazy(async () => ({
    default: (await import('./WorkflowSubjectStart')).WorkflowSubjectStart,
}));

function WorkflowSubjectStartModal(props: React.ComponentProps<typeof WorkflowSubjectStart>) {
    return <React.Suspense fallback={null}><LazyWorkflowSubjectStart {...props} /></React.Suspense>;
}

type WorkflowSubjectRunsHostProps = WorkflowRunsForSubjectProps & Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
}>;

type SubjectRead = React.ComponentProps<typeof WorkflowSubjectRuns>['read'];

export function WorkflowSubjectRunsHost(props: WorkflowSubjectRunsHostProps) {
    return 'runId' in props
        ? <WorkflowTaskTakeRunHost runId={props.runId} accountLifetime={props.accountLifetime} />
        : <WorkflowSubjectRunWindowHost {...props} />;
}

function WorkflowTaskTakeRunHost({ runId, accountLifetime }: Extract<WorkflowSubjectRunsHostProps, { runId: string }>) {
    const presented = useLayoutPresentationActive();
    return presented && accountLifetime.isCurrent()
        ? <WorkflowTaskTakeRun key={runId} runId={runId} accountLifetime={accountLifetime} /> : null;
}

function WorkflowSubjectRunWindowHost({ subject, start, accountLifetime }: Extract<WorkflowSubjectRunsHostProps, { subject: unknown }>) {
    const presented = useLayoutPresentationActive();
    const router = useRouter();
    const windowId = workflowRunSubjectWindowId(subject);
    const window = useWorkflowRunWindow(windowId, {
        accountLifetime, enabled: presented, demanded: presented,
    });
    const windowRows = window.rows;
    const serverId = accountLifetime.scope.serverId;
    const page = React.useMemo(() => ({
        runs: windowRows.flatMap(row => row.summary ? [row.summary] : []),
        metadataByRunId: Object.fromEntries(windowRows.map(row => [row.id, row.metadata])),
        activeWaits: window.activeWaits,
        hasMore: window.hasMore,
    }), [windowRows, window.activeWaits, window.hasMore]);
    const onOpenRun = React.useCallback((runId: string) => {
        const row = windowRows.find(row => row.id === runId);
        if (row && accountLifetime.isCurrent()) router.push(createWorkflowRunListRowRoute(row, serverId, accountLifetime.scope.accountId) as Href);
    }, [accountLifetime, router, serverId, windowRows]);
    const onOpenWait = React.useCallback((runId: string, invocationId: string) => {
        if (accountLifetime.isCurrent()) router.push(createWorkflowInvocationRoute(runId, invocationId, serverId) as Href);
    }, [accountLifetime, router, serverId]);
    const [startIntent, setStartIntent] = React.useState<Readonly<{
        windowId: string;
        connection: string;
        subject: NonNullable<React.ComponentProps<typeof WorkflowSubjectStart>['subject']>;
    }> | null>(null);
    const connection = start ? JSON.stringify([start.sourceInstanceId, start.sourceInstanceRowId]) : null;
    const closeStart = React.useCallback(() => setStartIntent(null), []);
    const onStarted = React.useCallback<React.ComponentProps<typeof WorkflowSubjectStart>['onStarted']>((result, home) => {
        closeStart();
        if (accountLifetime.isCurrent()) router.push(createWorkflowRunRoute(result.run.id, home) as Href);
    }, [accountLifetime, closeStart, router]);
    const onStart = React.useCallback(() => {
        if (start && connection && accountLifetime.isCurrent()) setStartIntent({
            windowId, connection, subject: { ...start, entryRef: subject },
        });
    }, [accountLifetime, connection, start, subject, windowId]);
    const activeStart = presented && accountLifetime.isCurrent() && startIntent?.windowId === windowId
        && startIntent.connection === connection ? startIntent.subject : null;
    React.useEffect(() => accountLifetime.onRetire(closeStart).dispose, [accountLifetime, closeStart]);
    const startProps = React.useMemo(() => activeStart
        ? { accountLifetime, subject: activeStart, onClose: closeStart, onStarted } : null,
    [accountLifetime, activeStart, closeStart, onStarted]);
    useWorkflowCardModal({ open: activeStart !== null, component: WorkflowSubjectStartModal, props: startProps,
        title: t('workflows.destination.thenRunWorkflow'), testID: 'workflow-subject-start', onRequestClose: closeStart,
        identity: windowId });
    if (!presented) return null;

    const read: SubjectRead = window.status === 'failed'
        ? window.knownAt !== null ? { kind: 'offline', ...page }
            : window.failure ? { kind: 'unavailable', problem: window.failure, onRepair: window.retry } : { kind: 'offline' }
        : window.knownAt === null ? { kind: 'loading' } : { kind: 'ready', ...page };

    return <WorkflowSubjectRuns read={read} loadingMore={window.loadingMore} onLoadMore={window.loadMore}
        onOpenRun={onOpenRun} onOpenWait={onOpenWait} onStart={start ? onStart : undefined} />;
}
