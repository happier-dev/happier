import type { Message } from '@happier-dev/session-core/messages';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SIDE_QUESTION_PROMOTE_ACTION_ID, SIDE_QUESTION_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SessionComposerActionExecutor } from '@/sync/domains/input/slashCommands/executeSessionComposerResolution';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { appendMountedComposerDraft } from '@/sync/ops/actions/appendMountedComposerDraft';
import { deriveLastSessionSideQuestion, hasSessionSideQuestionPromotion } from './deriveLastSessionSideQuestion';
import {
    collapseSessionSideQuestion,
    dismissSessionSideQuestion,
    openSessionSideQuestion,
    openSessionSideQuestionRefusal,
    readSessionSideQuestionState,
    setSessionSideQuestionRefusalPresentation,
    type SessionSideQuestionRunRef,
    type SessionSideQuestionTarget,
} from './sessionSideQuestionUiState';

function readSyncedSideQuestion(transcript: SessionMessages | undefined, accountId: string) {
    if (!transcript) return null;
    const { messagesById, executionRunSignalMessageIds, reducerState } = transcript;
    if (reducerState.sidechains.size === 0 || !executionRunSignalMessageIds) return null;
    function* signals(ids: ReadonlySet<string>) {
        for (const id of ids) yield messagesById[id];
    }
    return deriveLastSessionSideQuestion(signals(executionRunSignalMessageIds), reducerState.sidechains, accountId);
}

export function readLastSessionSideQuestion(target: SessionSideQuestionTarget) {
    const { presentation, run, refusal } = readSessionSideQuestionState(target);
    const transcript = storage.getState().sessionMessages[target.sessionId];
    if (presentation !== 'dismissed' && (refusal || !run || !hasSessionSideQuestionPromotion(transcript, run))) return null;
    return readSyncedSideQuestion(transcript, target.scope.accountId);
}

export function openSessionSideQuestionFromComposer(target: SessionSideQuestionTarget): void {
    if (setSessionSideQuestionRefusalPresentation(target, 'open')) return;
    const { run } = readSessionSideQuestionState(target);
    const transcript = storage.getState().sessionMessages[target.sessionId];
    if (run && !hasSessionSideQuestionPromotion(transcript, run)) {
        openSessionSideQuestion(target, run);
        return;
    }
    const recalled = areServerAccountScopesEqual(target.scope, getActiveServerAccountScope())
        ? readSyncedSideQuestion(transcript, target.scope.accountId)
        : null;
    openSessionSideQuestion(target, recalled);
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
    const read = ExecutionRunGetResponseSchema.safeParse(result.result);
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

export async function startSessionSideQuestion(
    target: SessionSideQuestionTarget,
    question: string,
    executor: SessionComposerActionExecutor,
    options: StartSideQuestionOptions,
): Promise<StartSideQuestionOutcome> {
    if (!options.isCurrent()) return { kind: 'retired' };
    const previous = readSessionSideQuestionState(target).run;
    const context: ActionExecutorContext = options.context ?? { ...actionContext(target), placement: 'agent_input_chips' };
    const result = await executor.execute(SIDE_QUESTION_START_ACTION_ID, { sessionId: target.sessionId, question }, context);
    if (!options.isCurrent()) return { kind: 'retired' };

    const started = result.ok ? ExecutionRunStartResponseSchema.safeParse(result.result) : null;
    if (!started?.success) {
        const failure: ActionExecuteFailure = result.ok
            ? { ok: false, errorCode: 'invalid_response', error: 'invalid_response' }
            : result;
        openSessionSideQuestionRefusal(target, { question, failure });
        return { kind: 'refused', failure };
    }

    const { runId, sidechainId, machineId } = started.data;
    const stopPrevious = previous && previous.runId !== runId && options.isRunRunning?.(previous.runId) === true;
    openSessionSideQuestion(target, { runId, sidechainId, question, ...(machineId ? { machineId } : {}) });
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
): Promise<ActionExecuteResult> {
    const result = running
        ? await stopSessionSideQuestion(target, run, executor)
        : { ok: true as const, result: null };
    if (result.ok && areServerAccountScopesEqual(target.scope, getActiveServerAccountScope())) {
        dismissSessionSideQuestion(target, run.runId);
    }
    return result;
}

export async function promoteSessionSideQuestion(
    target: SessionSideQuestionTarget,
    runId: string,
    executor: SessionComposerActionExecutor,
    openDetails: (runId: string) => void,
): Promise<ActionExecuteResult> {
    const result = await executor.execute('execution.run.action', {
        sessionId: target.sessionId, runId, actionId: SIDE_QUESTION_PROMOTE_ACTION_ID,
    }, actionContext(target));
    if (result.ok && areServerAccountScopesEqual(target.scope, getActiveServerAccountScope())
        && readSessionSideQuestionState(target).run?.runId === runId) {
        dismissSessionSideQuestion(target, runId);
        openDetails(runId);
    }
    return result;
}
