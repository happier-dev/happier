import * as React from 'react';

import { useAuth } from '@/auth/context/AuthContext';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import type { TeamSetupActionContext } from './teamSetupPlan';
import type { TeamSetupBatchRepositoryProgress } from './useTeamSetupBatchProgress';
import type {
    TeamSetupBatch,
    TeamSetupCompletionState,
    TeamSetupOpenFirstTaskInput,
    TeamSetupPlanController,
    TeamSetupPrepareInput,
    TeamSetupRunInput,
} from './useTeamSetupPlan';

let teamSetupPlanRuntimePromise: Promise<typeof import('./useTeamSetupPlan')> | null = null;
function loadTeamSetupPlanRuntime(): Promise<typeof import('./useTeamSetupPlan')> {
    return (teamSetupPlanRuntimePromise ??= import('./useTeamSetupPlan').catch((error) => {
        teamSetupPlanRuntimePromise = null;
        throw error;
    }));
}

type UseTeamSetupBatchProgress = typeof import('./useTeamSetupBatchProgress')['useTeamSetupBatchProgress'];
let cachedUseTeamSetupBatchProgress: UseTeamSetupBatchProgress | null = null;
let teamSetupBatchProgressPromise: Promise<UseTeamSetupBatchProgress> | null = null;
function loadUseTeamSetupBatchProgress(): Promise<UseTeamSetupBatchProgress> {
    if (cachedUseTeamSetupBatchProgress) return Promise.resolve(cachedUseTeamSetupBatchProgress);
    return (teamSetupBatchProgressPromise ??= import('./useTeamSetupBatchProgress')
        .then((module) => {
            cachedUseTeamSetupBatchProgress = module.useTeamSetupBatchProgress;
            return module.useTeamSetupBatchProgress;
        })
        .catch((error) => {
            teamSetupBatchProgressPromise = null;
            throw error;
        }));
}

const TeamSetupPlanContext = React.createContext<TeamSetupPlanController | null>(null);
const INACTIVE_CONTEXT: TeamSetupActionContext = { surface: 'ui', serverId: '', expectedAccountId: '' };

export function AuthenticatedTeamSetupPlanProvider({ children }: React.PropsWithChildren) {
    const { isAuthenticated } = useAuth();
    const lifetime = useActiveServerAccountScopeLifetime(isAuthenticated);
    const [execute] = React.useState(() => createFrontDoorActionExecute());
    const context = React.useMemo<TeamSetupActionContext | null>(() => lifetime && {
        surface: 'ui', serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
    }, [lifetime]);
    return <TeamSetupPlanProvider execute={execute} context={context}>{children}</TeamSetupPlanProvider>;
}

export function useRetainedTeamSetupPlan(): TeamSetupPlanController {
    const controller = React.useContext(TeamSetupPlanContext);
    if (!controller) throw new Error('Team Setup requires its authenticated layout');
    return controller;
}

export function TeamSetupPlanProvider({ children, execute, context }: React.PropsWithChildren<Readonly<{
    execute: FrontDoorActionExecute;
    context: TeamSetupActionContext | null;
}>>) {
    const activeContext = context ?? INACTIVE_CONTEXT;
    const [batch, setBatch] = React.useState<TeamSetupBatch | null>(null);
    const completion = React.useRef<TeamSetupCompletionState | null>(null);
    React.useEffect(() => {
        if (!batch) return;
        const retire = () => setBatch(current => current?.selection === batch.selection ? null : current);
        if (!batch.selection.lifetime.isCurrent()) { retire(); return; }
        const subscription = batch.selection.lifetime.onRetire(retire);
        return () => subscription.dispose();
    }, [batch?.selection]);
    React.useEffect(() => {
        setBatch(current => current && (current.selection.lifetime.scope.serverId !== activeContext.serverId
            || current.selection.lifetime.scope.accountId !== activeContext.expectedAccountId) ? null : current);
    }, [activeContext.serverId, activeContext.expectedAccountId]);
    const actions = React.useMemo(() => {
        const complete = (selection: TeamSetupBatch['selection'], requestId?: string) => {
            const candidate = completion.current;
            if (!candidate || candidate.selection !== selection || !selection.lifetime.isCurrent()) return false;
            if (requestId) candidate.pending.delete(requestId);
            else candidate.pending.clear();
            if (candidate.pending.size !== 0) return false;
            setBatch(current => current?.selection === selection && !current.completed
                ? { ...current, completed: true } : current);
            if (candidate.retireOffer && !candidate.submitted) {
                candidate.submitted = true;
                void loadTeamSetupPlanRuntime()
                    .then(runtime => runtime.retireTeamSetupHomeOffer(execute, activeContext, selection))
                    .catch(() => {
                        // The Home offer can still be dismissed manually if its update fails.
                    });
            }
            return true;
        };
        return {
            complete,
            prepare: async (input: TeamSetupPrepareInput) =>
                (await loadTeamSetupPlanRuntime()).executeTeamSetupPrepare(execute, activeContext, input),
            run: async (input: TeamSetupRunInput) =>
                (await loadTeamSetupPlanRuntime()).executeTeamSetupRun({
                    executeAction: execute,
                    context: activeContext,
                    input,
                    setBatch,
                    setCompletion: (next) => { completion.current = next; },
                    complete,
                }),
            openFirstTask: async (input: TeamSetupOpenFirstTaskInput) =>
                (await loadTeamSetupPlanRuntime()).executeTeamSetupOpenFirstTask(execute, activeContext, input),
        };
    }, [execute, activeContext]);
    const controller = React.useMemo<TeamSetupPlanController>(() => ({ ...actions, batch }), [actions, batch]);
    const { complete, openFirstTask } = controller;
    return <TeamSetupPlanContext.Provider value={controller}>
        {children}
        {context && batch ? <LazyTeamSetupBatchReadinessObservers batch={batch} complete={complete} openFirstTask={openFirstTask} /> : null}
    </TeamSetupPlanContext.Provider>;
}

function LazyTeamSetupBatchReadinessObservers({ batch, complete, openFirstTask }: Readonly<{
    batch: TeamSetupBatch;
    complete: TeamSetupPlanController['complete'];
    openFirstTask: TeamSetupPlanController['openFirstTask'];
}>) {
    const [useBatchProgress, setUseBatchProgress] = React.useState<UseTeamSetupBatchProgress | null>(
        () => cachedUseTeamSetupBatchProgress,
    );
    React.useEffect(() => {
        if (useBatchProgress !== null) return;
        let cancelled = false;
        void loadUseTeamSetupBatchProgress().then((loaded) => {
            if (!cancelled) setUseBatchProgress(() => loaded);
        }, () => {});
        return () => { cancelled = true; };
    }, [useBatchProgress]);
    if (useBatchProgress === null) return null;
    return <>
        {batch.selection.repositories.map(({ source, requestId }) =>
            <TeamSetupRepositoryReadiness key={requestId} sourceId={source.id} batch={batch} requestId={requestId}
                complete={complete} openFirstTask={openFirstTask} useBatchProgress={useBatchProgress} />)}
    </>;
}

/** One observer owns each selected native request across navigation. Page rows read its pushed snapshots. */
function TeamSetupRepositoryReadiness({ batch, complete, openFirstTask, requestId, sourceId, useBatchProgress }: Readonly<{
    batch: TeamSetupBatch;
    complete: TeamSetupPlanController['complete'];
    openFirstTask: TeamSetupPlanController['openFirstTask'];
    requestId: string;
    sourceId: string;
    useBatchProgress: UseTeamSetupBatchProgress;
}>) {
    const { selection } = batch;
    const key = `team-setup-repository-ready:${requestId}`;
    const onReady = React.useCallback(({ readyProject, source }: TeamSetupBatchRepositoryProgress) => {
        if (!readyProject || selection.isReviewPresented?.() !== false || !selection.lifetime.isCurrent()) return;
        publishPresentationNotice({
            key, severity: 'info',
            message: t('teams.join.setupPage.repositoryReadyNotice', { repository: source.name }),
            emphasis: source.name,
            action: {
                label: t('teams.join.setupPage.repositoryReadyStart', { repository: source.name }),
                run: async () => {
                    await openFirstTask({ project: readyProject, machineId: selection.target.machineId,
                        prompt: '', lifetime: selection.lifetime });
                },
            },
        });
    }, [key, openFirstTask, selection]);
    const progress = useBatchProgress(batch, sourceId, onReady);
    // The immediate Open settlement already completes no-setup repositories.
    const setupCompleted = !!progress?.readyProject && progress.readyProject.setup !== 'notRequired';
    React.useEffect(() => {
        if (setupCompleted) complete(selection, requestId);
    }, [complete, requestId, selection, setupCompleted]);
    React.useEffect(() => () => retirePresentationNotice(key), [key]);
    return null;
}
