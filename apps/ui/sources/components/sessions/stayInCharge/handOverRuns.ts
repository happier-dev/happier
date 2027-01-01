import {
    EXECUTION_RUN_ACTION_ACTION_ID_V1,
    EXECUTION_RUN_GET_ACTION_ID_V1,
    EXECUTION_RUN_HANDOVER_ACTION_ID_V1,
    WORKFLOW_RUN_HANDOVER_ACTION_ID_V1,
    WORKFLOW_RUN_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema, isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowResultRecipientEncryptionRequiredDetailsV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { WORKER_KIND_GLYPHS } from '@/components/sessions/work/workerKindGlyphs';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { readSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import type { HandOverGood } from './HandOverBoard';
import { countGoing } from './handOverHelpers';

export type HandOverRun = Readonly<{
    key: string;
    title: string;
    runId: string;
    kind: 'workflow' | 'execution';
    recipientSessionId: string;
    reachable: boolean;
    machineName?: string | null;
}>;

export type RunHandOver =
    | Readonly<{ state: 'moving' | 'over' | 'asked' }>
    | Readonly<{ state: 'failed' | 'maybe'; failure: ActionExecuteFailure; retry?: { recipientSessionId?: string } }>;

const execute = createFrontDoorActionExecute();

export function readHandOverRuns(projection: WorkProjection | null, sessionId: string): readonly HandOverRun[] {
    if (!projection) return [];
    return [...projection.workflows, ...projection.backgroundRuns].flatMap(({ key, title, open, resultHandover }) => {
        if (resultHandover?.recipientSessionId !== sessionId) return [];
        const kind = open.kind === 'workflow_run' ? 'workflow' : open.kind === 'agent_activity' ? 'execution' : null;
        if (!kind || !('runId' in open) || !open.runId) return [];
        return [{ key, title, runId: open.runId, kind, ...resultHandover }];
    });
}

async function readRecipient(run: HandOverRun, sessionId: string, context: Parameters<typeof execute>[2]): Promise<string | undefined> {
    if (run.kind === 'workflow') {
        const response = await execute(WORKFLOW_RUN_LIST_ACTION_ID_V1, { runIds: [run.runId] }, context);
        if (!response.ok) return;
        const parsed = WorkflowRunListResultV1Schema.safeParse(response.result);
        return parsed.success ? parsed.data.runs.find(item => item.id === run.runId)?.resultRecipientSessionId : undefined;
    }
    const response = await execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId, runId: run.runId }, context);
    if (!response.ok) return;
    const parsed = ExecutionRunGetResponseSchema.safeParse(response.result);
    return parsed.success && parsed.data.run.runId === run.runId ? parsed.data.run.resultRecipientSessionId : undefined;
}

type RunFailure = Extract<RunHandOver, { failure: ActionExecuteFailure }>;

export async function moveHandOverRun({ run, from, to, lifetime, previous }: Readonly<{
    run: HandOverRun;
    from: string;
    to: string;
    lifetime: ServerAccountScopeLifetime;
    /** How the last try went, when this is another one. */
    previous?: RunFailure;
}>): Promise<RunHandOver> {
    const { serverId, accountId } = lifetime.scope;
    const context = { surface: 'ui' as const, serverId, expectedAccountId: accountId };
    const readAgain = () => readRecipient(run, from, context).catch(() => undefined);
    const expectedRecipientSessionId = previous ? previous.retry?.recipientSessionId ?? await readAgain() : run.recipientSessionId;
    if (previous && expectedRecipientSessionId === to) return { state: 'over' };
    // Nothing new was learned, so the last answer still holds.
    if (!expectedRecipientSessionId && previous) return previous;
    if (!expectedRecipientSessionId || !lifetime.isCurrent()) {
        return { state: 'failed', failure: { ok: false, errorCode: 'action_not_admitted', error: 'action_not_admitted' }, retry: {} };
    }
    const input = { recipientSessionId: to, expectedRecipientSessionId };
    const result = await (run.kind === 'workflow'
        ? execute.confirmed(WORKFLOW_RUN_HANDOVER_ACTION_ID_V1, { runId: run.runId, ...input }, context)
        : execute.confirmed(EXECUTION_RUN_ACTION_ACTION_ID_V1, { sessionId: from, runId: run.runId, actionId: EXECUTION_RUN_HANDOVER_ACTION_ID_V1, input }, context))
        .catch((): ActionExecuteFailure => ({ ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' }));
    if (result.ok) {
        return { state: ActionApprovalRequestCreatedResultSchema.safeParse(result.result).success ? 'asked' : 'over' };
    }
    const unknown = isActionOutcomeUnknownErrorCodeV1(result.errorCode);
    if (unknown || result.errorCode === 'currentness_conflict') {
        const recipientSessionId = await readAgain();
        if (recipientSessionId === to) return { state: 'over' };
        return { state: unknown ? 'maybe' : 'failed', failure: result, retry: { recipientSessionId } };
    }
    return { state: 'failed', failure: result, ...(result.errorCode === 'target_unavailable' || result.errorCode === 'action_not_admitted' ? { retry: {} } : {}) };
}

function describeFailedRun({ state, failure, retry }: RunFailure, from: string, serverId: string): string {
    if (state === 'maybe') return t('stayInCharge.handMaybe');
    // Somebody moved it meanwhile: who has it now is what a second press would take it from.
    const now = failure.errorCode === 'currentness_conflict' ? retry?.recipientSessionId : undefined;
    const lead = now && now !== from ? readSessionDisplayTitle({ sessionId: now, serverId }) : null;
    if (lead) return t('sessionWork.row.reportsTo', { lead });
    if (failure.errorCode === 'run_access_denied') {
        return resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, rawDetails: failure.details, actionFailure: failure,
        }), 'run').message;
    }
    return failure.errorCode === 'content_unavailable' && WorkflowResultRecipientEncryptionRequiredDetailsV1Schema.safeParse(failure.details).success
        ? t('workflows.problem.resultRecipientEncryptionRequired')
        : resolveActionExecutionErrorMessage(failure, t('common.requestFailed'));
}

/** The Runs as things on a side, like the helpers: those that fare alike are one card, and a card names each Run once. */
export function describeHandOverRuns({ runs, stays, readMove, onTryAgain, serverId }: Readonly<{
    runs: readonly HandOverRun[];
    stays: ReadonlySet<string>;
    readMove: (key: string) => RunHandOver | undefined;
    onTryAgain: (run: HandOverRun, outcome: RunFailure) => void;
    serverId: string;
}>): readonly HandOverGood[] {
    const piles = new Map<string, { runs: HandOverRun[]; good: Pick<HandOverGood, 'state' | 'line' | 'fixed'>; again: (() => void)[] }>();
    for (const run of runs) {
        const outcome = readMove(run.key);
        const failed = outcome && 'failure' in outcome ? outcome : null;
        const away = !outcome && !run.reachable;
        const good: Pick<HandOverGood, 'state' | 'line' | 'fixed'> = failed
            ? { state: failed.state === 'maybe' ? 'waiting' : 'failed', line: describeFailedRun(failed, run.recipientSessionId, serverId) }
            : outcome?.state === 'asked' ? { state: 'waiting', line: t('toolView.outcome.waiting') }
            : outcome?.state === 'moving' || outcome?.state === 'over' ? { state: outcome.state }
            : away ? { state: 'here', fixed: true, line: run.machineName
                ? t('workflows.run.waitsForMachineOnline', { machine: run.machineName })
                : t('workflows.run.waitsForMachineOnlineUnknown') }
            : { state: 'here' };
        const alike = JSON.stringify([good, Boolean(failed?.retry)]);
        const pile = piles.get(alike) ?? { runs: [], good, again: [] };
        pile.runs.push(run);
        if (failed?.retry) pile.again.push(() => onTryAgain(run, failed));
        piles.set(alike, pile);
    }
    return [...piles.values()].map(({ runs: alike, good, again }) => {
        const helpers = alike.map(run => ({ key: run.key, title: run.title, stays: good.fixed === true || (stays.has(run.key) && good.state === 'here') }));
        return {
            // Named after its first Run, so the card itself crosses over once that Run has.
            key: alike[0]!.key,
            icon: WORKER_KIND_GLYPHS[alike.every(run => run.kind === 'execution') ? 'execution_run' : 'workflow_run'],
            title: t('sessionWork.subtitle.runs', { count: countGoing(helpers) }),
            helpers,
            ...good,
            ...(again.length ? { onTryAgain: () => again.forEach(retry => retry()) } : {}),
        };
    });
}
