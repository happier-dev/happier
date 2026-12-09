import * as React from 'react';
import { teamSetupRepositoryRequestIdV1 } from '@happier-dev/protocol/teams';
import type { ProjectSourceIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { teamSetupStepId, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { openTeamSetupFirstTask, prepareTeamSetupPlan, runTeamSetupPlan, TeamSetupActionContext, TeamSetupTarget, TeamSetupRunResult } from './teamSetupPlan';

let teamSetupPlanModulePromise: Promise<typeof import('./teamSetupPlan')> | null = null;
function loadTeamSetupPlanModule(): Promise<typeof import('./teamSetupPlan')> {
    return teamSetupPlanModulePromise ??= import('./teamSetupPlan').catch((error) => {
        teamSetupPlanModulePromise = null;
        throw error;
    });
}

export type TeamSetupBatchSelection = Readonly<{
    team: TeamAddress;
    lifetime: ServerAccountScopeLifetime;
    sources: readonly ProjectSourceIdentityV1[];
    retireOffer?: boolean;
    isReviewPresented?: () => boolean;
}>;
export type TeamSetupBatch = Readonly<{
    selection: Readonly<{
        team: TeamAddress;
        lifetime: ServerAccountScopeLifetime;
        target: TeamSetupTarget;
        repositories: readonly Readonly<{ repositoryId: string; source: ProjectSourceIdentityV1; requestId: string }>[];
        isReviewPresented?: () => boolean;
    }>;
    machine?: NonNullable<TeamSetupRunResult['machine']>;
    approvalArtifactId?: string | null;
    dispatched: ReadonlySet<string>;
    running: boolean;
    completed: boolean;
    settlement: TeamSetupRunResult | null;
}>;

export type TeamSetupCompletionState = {
    selection: TeamSetupBatch['selection'];
    pending: Set<string>;
    retireOffer: boolean;
    submitted: boolean;
};

export type TeamSetupPrepareInput = Omit<Parameters<typeof prepareTeamSetupPlan>[0], 'executeAction' | 'context'>;
export type TeamSetupRunInput = Omit<Parameters<typeof runTeamSetupPlan>[0], 'executeAction' | 'context' | 'actionRequestId'>
    & Readonly<{ selection?: TeamSetupBatchSelection }>;
export type TeamSetupOpenFirstTaskInput = Omit<Parameters<typeof openTeamSetupFirstTask>[0], 'executeAction' | 'context'>;

export function retireTeamSetupHomeOffer(
    executeAction: FrontDoorActionExecute,
    context: TeamSetupActionContext,
    selection: TeamSetupBatch['selection'],
): Promise<unknown> {
    return executeAction('home.hub.layout.update', {
        intent: { kind: 'setup_visibility', stepId: teamSetupStepId(selection.lifetime.scope, selection.team), hidden: true },
    }, context);
}

export async function executeTeamSetupPrepare(
    executeAction: FrontDoorActionExecute,
    context: TeamSetupActionContext,
    input: TeamSetupPrepareInput,
) {
    return (await loadTeamSetupPlanModule()).prepareTeamSetupPlan({ ...input, executeAction, context });
}

export async function executeTeamSetupOpenFirstTask(
    executeAction: FrontDoorActionExecute,
    context: TeamSetupActionContext,
    input: TeamSetupOpenFirstTaskInput,
) {
    return (await loadTeamSetupPlanModule()).openTeamSetupFirstTask({ ...input, executeAction, context });
}

export async function executeTeamSetupRun(params: Readonly<{
    executeAction: FrontDoorActionExecute;
    context: TeamSetupActionContext;
    input: TeamSetupRunInput;
    setBatch: React.Dispatch<React.SetStateAction<TeamSetupBatch | null>>;
    setCompletion: (next: TeamSetupCompletionState | null) => void;
    complete: (selection: TeamSetupBatch['selection'], requestId?: string) => boolean;
}>): Promise<TeamSetupRunResult> {
    const { executeAction, context, input, setBatch, setCompletion, complete } = params;
    const { selection: selected, ...run } = input;
    const { runTeamSetupPlan } = await loadTeamSetupPlanModule();
    if (!selected) return runTeamSetupPlan({ ...run, executeAction, context });
    const sourcesById = new Map(selected.sources.map(source => [source.id, source]));
    const actionRequestId = randomUUID();
    const repositoryRequestIds = new Map<string, string>();
    const repositories = run.plan.repositories.flatMap((repository, index) => {
        const requestId = teamSetupRepositoryRequestIdV1(actionRequestId, index);
        repositoryRequestIds.set(repository.id, requestId);
        const inputSource = repository.input.source;
        // An adopted existing clone opens as a Folder attach; its row still belongs to the Team Source.
        const source = sourcesById.get(inputSource.kind === 'source' ? inputSource.id : repository.id);
        if (!source) {
            if (inputSource.kind !== 'source') return [];
            throw new Error('Selected Team repository is missing its Source identity');
        }
        const revision = inputSource.kind === 'source' ? inputSource.revision : source.revision;
        return [{ repositoryId: repository.id, source: { id: source.id, revision, name: source.name, ...(source.owner ? { owner: source.owner } : {}) }, requestId }];
    });
    const selection: TeamSetupBatch['selection'] = {
        team: selected.team, lifetime: selected.lifetime, target: run.plan.target, repositories,
        isReviewPresented: selected.isReviewPresented,
    };
    setCompletion({
        selection,
        pending: new Set(repositoryRequestIds.values()),
        retireOffer: selected.retireOffer !== false && repositories.length === selected.sources.length,
        submitted: false,
    });
    setBatch({ selection, dispatched: new Set(), running: true, completed: false, settlement: null });
    let settlement: TeamSetupRunResult | null = null;
    try {
        settlement = await runTeamSetupPlan({ ...run, executeAction, context,
            actionRequestId,
            onMachineApplied: result => {
                setBatch(current => current?.selection === selection ? { ...current, machine: result } : current);
                run.onMachineApplied?.(result);
            },
            onChildApproval: artifactId => {
                setBatch(current => current?.selection === selection ? { ...current, approvalArtifactId: artifactId } : current);
                run.onChildApproval?.(artifactId);
            },
            onRepositoryOpening: id => {
                setBatch(current => current?.selection === selection ? {
                    ...current, dispatched: new Set([...current.dispatched, id]),
                } : current);
                run.onRepositoryOpening?.(id);
            },
        });
        if (settlement.completed) {
            complete(selection);
        } else {
            for (const { id, result } of settlement.repositories) {
                const requestId = repositoryRequestIds.get(id);
                if (requestId && result.ok && 'kind' in result.result
                    && result.result.kind === 'opened' && result.result.setup === 'notRequired') {
                    complete(selection, requestId);
                }
            }
        }
        return settlement;
    } finally {
        setBatch(current => current?.selection === selection ? { ...current, running: false, settlement } : current);
    }
}

/** Hoist one controller to the Home/Account workspace owner; native operations own all execution status. */
export function useTeamSetupPlan(executeAction: FrontDoorActionExecute, context: TeamSetupActionContext) {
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
        setBatch(current => current && (current.selection.lifetime.scope.serverId !== context.serverId
            || current.selection.lifetime.scope.accountId !== context.expectedAccountId) ? null : current);
    }, [context.serverId, context.expectedAccountId]);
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
                void retireTeamSetupHomeOffer(executeAction, context, selection).catch(() => {
                    // The Home offer can still be dismissed manually if its update fails.
                });
            }
            return true;
        };
        return {
            complete,
            prepare: (input: TeamSetupPrepareInput) => executeTeamSetupPrepare(executeAction, context, input),
            run: (input: TeamSetupRunInput) => executeTeamSetupRun({
                executeAction,
                context,
                input,
                setBatch,
                setCompletion: (next) => { completion.current = next; },
                complete,
            }),
            openFirstTask: (input: TeamSetupOpenFirstTaskInput) => executeTeamSetupOpenFirstTask(executeAction, context, input),
        };
    }, [executeAction, context]);
    return React.useMemo(() => ({ ...actions, batch }), [actions, batch]);
}

export type TeamSetupPlanController = ReturnType<typeof useTeamSetupPlan>;
