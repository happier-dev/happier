import type { Message } from '@happier-dev/session-core/messages';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SIDE_QUESTION_PROMOTE_ACTION_ID, SIDE_QUESTION_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunStartResponseAnswerSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SessionComposerActionExecutor } from '@/sync/domains/input/slashCommands/executeSessionComposerResolution';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { sessionExecutionRunList } from '@/sync/ops/sessionExecutionRuns';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { appendMountedComposerDraft } from '@/sync/ops/actions/appendMountedComposerDraft';
import { deriveLastSessionSideQuestion, hasSessionSideQuestionPromotion } from './deriveLastSessionSideQuestion';
import {
    collapseSessionSideQuestion,
    dismissSessionSideQuestion,
    openSessionSideQuestion,
    openSessionSideQuestionRefusal,
    readSessionSideQuestionState,
    setSessionSideQuestionRefusalPresentation,
    type SessionSideQuestionPresentation,
    type SessionSideQuestionRunRef,
    type SessionSideQuestionTarget,
} from './sessionSideQuestionUiState';

function readSyncedSideQuestion(transcript: SessionMessages | undefined, accountId: string, sidechainId?: string) {
    if (!transcript) return null;
    const { messagesById, executionRunSignalMessageIds, reducerState } = transcript;
    if (reducerState.sidechains.size === 0 || !executionRunSignalMessageIds) return null;
    function* signals(ids: ReadonlySet<string>) {
        for (const id of ids) yield messagesById[id];
    }
    if (sidechainId === undefined) {
        return deriveLastSessionSideQuestion(signals(executionRunSignalMessageIds), reducerState.sidechains, accountId);
    }
    const rows = reducerState.sidechains.get(sidechainId);
    return rows ? deriveLastSessionSideQuestion(signals(executionRunSignalMessageIds), new Map([[sidechainId, rows]]), accountId) : null;
}

export function readLastSessionSideQuestion(target: SessionSideQuestionTarget) {
    const { presentation, run, refusal } = readSessionSideQuestionState(target);
    const transcript = storage.getState().sessionMessages[target.sessionId];
    if (presentation !== 'dismissed' && (refusal || !run || !hasSessionSideQuestionPromotion(transcript, run))) return null;
    return readSyncedSideQuestion(transcript, target.scope.accountId);
}

async function recallHostedSideQuestion(target: SessionSideQuestionTarget, canReplaceField: () => boolean): Promise<void> {
    const { scope, sessionId } = target;
    const listed = await sessionExecutionRunList(sessionId, {}, { scope });
    if (!('runs' in listed) || !canReplaceField()) return;

    let sidechainId: string | undefined;
    let latestStartedAtMs = -Infinity;
    for (const run of listed.runs) {
        if (run.intent !== 'side_question' || !run.sidechainId || run.promoted || run.startedAtMs <= latestStartedAtMs) continue;
        sidechainId = run.sidechainId;
        latestStartedAtMs = run.startedAtMs;
    }
    if (!sidechainId) return;

    const { sync } = await import('@/sync/sync');
    if (!canReplaceField()) return;
    await sync.ensureSidechainMessagesLoaded(sessionId, sidechainId);
    if (!canReplaceField()) return;
    const recalled = readSyncedSideQuestion(storage.getState().sessionMessages[sessionId], scope.accountId, sidechainId);
    if (recalled) openSessionSideQuestion(target, recalled);
}

export function openSessionSideQuestionFromComposer(
    target: SessionSideQuestionTarget,
    recall?: Readonly<{
        isCurrent: () => boolean;
        editedAsk: Readonly<{ current: SessionSideQuestionPresentation | null }>;
    }>,
): void {
    if (setSessionSideQuestionRefusalPresentation(target, 'open')) return;
    const state = readSessionSideQuestionState(target);
    const transcript = storage.getState().sessionMessages[target.sessionId];
    if (state.run && !hasSessionSideQuestionPromotion(transcript, state.run)) {
        openSessionSideQuestion(target, state.run);
        return;
    }
    const isActiveAccount = () => areServerAccountScopesEqual(target.scope, getActiveServerAccountScope());
    const recalled = isActiveAccount() ? readSyncedSideQuestion(transcript, target.scope.accountId) : null;
    if (recall?.editedAsk.current !== state) openSessionSideQuestion(target, recalled);
    if (recalled || !recall?.isCurrent() || !isActiveAccount()) return;

    const opening = readSessionSideQuestionState(target);
    fireAndForget(recallHostedSideQuestion(target, () => recall.isCurrent() && isActiveAccount()
        && recall.editedAsk.current !== opening && readSessionSideQuestionState(target) === opening),
    { tag: 'sideQuestion.recall' });
}

export function reopenLastSessionSideQuestion(target: SessionSideQuestionTarget): boolean {
    if (!areServerAccountScopesEqual(target.scope, getActiveServerAccountScope())) return false;
    const run = readLastSessionSideQuestion(target);
    if (!run) return false;
    openSessionSideQuestion(target, run);
    return true;
}

export function readSideQuestionAnswer(messages: readonly Message[]): string {
    return messages.flatMap(message => message.kind === 'agent-text' && message.text.trim() ? [message.text] : []).join('\n\n');
}

export async function addSessionSideQuestionToMessage(
    target: SessionSideQuestionTarget,
    runId: string,
    answer: string,
    selectedText?: string,
): Promise<boolean> {
    const text = selectedText?.trim() || answer.trim();
    if (!text) return false;
    const appended = await appendMountedComposerDraft({
        scope: target.scope, ref: { kind: 'session', sessionId: target.sessionId }, text,
    });
    if (appended) collapseSessionSideQuestion(target, runId);
    return appended;
}

const actionContext = ({ scope, sessionId }: SessionSideQuestionTarget) => ({
    surface: 'ui' as const, defaultSessionId: sessionId, serverId: scope.serverId, expectedAccountId: scope.accountId,
});

/** How one question's Run is reached: through its Session, or on the computer it runs on outside that Session. */
export function sideQuestionRunAddress(
    { sessionId }: SessionSideQuestionTarget, run: Pick<SessionSideQuestionRunRef, 'runId' | 'machineId'>,
) {
    return run.machineId ? { sessionId: null, runId: run.runId } : { sessionId, runId: run.runId };
}

export function stopSessionSideQuestion(
    target: SessionSideQuestionTarget,
    run: Pick<SessionSideQuestionRunRef, 'runId' | 'machineId'>,
    executor: SessionComposerActionExecutor,
    context: ActionExecutorContext = actionContext(target),
): Promise<ActionExecuteResult> {
    return executor.execute('execution.run.stop', { ...sideQuestionRunAddress(target, run), sideQuestion: true },
        run.machineId ? { ...context, executionRunTargetMachineId: run.machineId } : context);
}

/** The finished answer of a question outside its Session. Its text is in the Run alone, never in the transcript. */
export async function readPrivateSideQuestionAnswer(
    target: SessionSideQuestionTarget,
    run: Pick<SessionSideQuestionRunRef, 'runId' | 'machineId'>,
    executor: SessionComposerActionExecutor,
): Promise<Readonly<{ ok: true; text: string }> | ActionExecuteFailure> {
    const result = await executor.execute('execution.run.get', sideQuestionRunAddress(target, run),
        { ...actionContext(target), ...(run.machineId ? { executionRunTargetMachineId: run.machineId } : {}) });
    if (!result.ok) return result;
    const read = ExecutionRunGetResponseAnswerSchema.safeParse(result.result);
    return read.success && read.data.run.runId === run.runId && typeof read.data.latestToolResult === 'string'
        ? { ok: true, text: read.data.latestToolResult }
        : { ok: false, errorCode: 'invalid_response', error: 'invalid_response' };
}

type StartSideQuestionOptions = Readonly<{
    isCurrent: () => boolean;
    context?: ActionExecutorContext;
    isRunRunning?: (runId: string) => boolean;
}>;

type StartSideQuestionOutcome =
    | Readonly<{ kind: 'started'; stopPrevious: Promise<ActionExecuteResult> | null }>
    | Readonly<{ kind: 'refused'; failure: ActionExecuteFailure }>
    | Readonly<{ kind: 'retired' }>;

/** Admits a question independently of where its Run is presented. */
export async function admitSessionSideQuestion(
    target: SessionSideQuestionTarget,
    question: string,
    executor: SessionComposerActionExecutor,
    context: ActionExecutorContext = actionContext(target),
): Promise<Readonly<{ ok: true; run: SessionSideQuestionRunRef }> | ActionExecuteFailure> {
    const result = await executor.execute(SIDE_QUESTION_START_ACTION_ID, { sessionId: target.sessionId, question }, context);
    if (!result.ok) return result;
    const started = ExecutionRunStartResponseAnswerSchema.safeParse(result.result);
    if (!started.success) return { ok: false, errorCode: 'invalid_response', error: 'invalid_response' };
    const { runId, sidechainId, machineId } = started.data;
    return { ok: true, run: { runId, sidechainId, question, ...(machineId ? { machineId } : {}) } };
}

export async function startSessionSideQuestion(
    target: SessionSideQuestionTarget,
    question: string,
    executor: SessionComposerActionExecutor,
    options: StartSideQuestionOptions,
): Promise<StartSideQuestionOutcome> {
    if (!options.isCurrent()) return { kind: 'retired' };
    const previous = readSessionSideQuestionState(target).run;
    const context: ActionExecutorContext = options.context ?? { ...actionContext(target), placement: 'agent_input_chips' };
    const started = await admitSessionSideQuestion(target, question, executor, context);
    if (!options.isCurrent()) return { kind: 'retired' };
    if (!started.ok) {
        const failure = started;
        openSessionSideQuestionRefusal(target, { question, failure });
        return { kind: 'refused', failure };
    }

    const { runId } = started.run;
    const stopPrevious = previous && previous.runId !== runId && options.isRunRunning?.(previous.runId) === true;
    openSessionSideQuestion(target, started.run);
    return {
        kind: 'started',
        stopPrevious: stopPrevious
            ? stopSessionSideQuestion(target, previous, executor, context)
            : null,
    };
}

export async function retrySideQuestion(
    target: SessionSideQuestionTarget,
    executor: SessionComposerActionExecutor,
    options: StartSideQuestionOptions,
): Promise<StartSideQuestionOutcome | null> {
    const { refusal } = readSessionSideQuestionState(target);
    if (!refusal) return null;
    return startSessionSideQuestion(target, refusal.question, executor, options);
}

export async function stopAndDismissSessionSideQuestion(
    target: SessionSideQuestionTarget,
    run: Pick<SessionSideQuestionRunRef, 'runId' | 'machineId'>,
    running: boolean,
    executor: SessionComposerActionExecutor,
    isCurrent: () => boolean,
): Promise<ActionExecuteResult> {
    const result = running
        ? await stopSessionSideQuestion(target, run, executor)
        : { ok: true as const, result: null };
    if (result.ok && isCurrent()) {
        dismissSessionSideQuestion(target, run.runId);
    }
    return result;
}

export async function promoteSessionSideQuestion(
    target: SessionSideQuestionTarget,
    runId: string,
    executor: SessionComposerActionExecutor,
    openDetails: (runId: string) => void,
    isCurrent: () => boolean,
): Promise<ActionExecuteResult> {
    const result = await executor.execute('execution.run.action', {
        sessionId: target.sessionId, runId, actionId: SIDE_QUESTION_PROMOTE_ACTION_ID,
    }, actionContext(target));
    if (result.ok && isCurrent()
        && readSessionSideQuestionState(target).run?.runId === runId) {
        dismissSessionSideQuestion(target, runId);
        openDetails(runId);
    }
    return result;
}
