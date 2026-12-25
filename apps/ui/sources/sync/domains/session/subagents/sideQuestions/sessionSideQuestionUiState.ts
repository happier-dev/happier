import { z } from 'zod/mini';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, UiStatePersistenceError, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';

const RunRefSchema = z.object({ runId: z.string(), sidechainId: z.string(), question: z.string(),
    /** Set when the Session belongs to another person: the Run is on this computer and never in the Session. */
    machineId: z.optional(z.string()) });
const RefusalSchema = z.object({ question: z.string(), failure: ActionExecuteFailureSchema });
const StateSchema = z.object({
    presentation: z.enum(['open', 'collapsed', 'dismissed']),
    run: z.nullable(RunRefSchema),
    unread: z.boolean(),
    refusal: z.optional(RefusalSchema),
});
export type SessionSideQuestionRunRef = Readonly<z.infer<typeof RunRefSchema>>;
export type SessionSideQuestionRefusal = Readonly<{ question: string; failure: ActionExecuteFailure }>;
export type SessionSideQuestionPresentation = Readonly<Omit<z.infer<typeof StateSchema>, 'refusal'> & {
    refusal?: SessionSideQuestionRefusal | undefined;
}>;
export type SessionSideQuestionTarget = Readonly<{ scope: ServerAccountScope; sessionId: string }>;

const closed = { presentation: 'dismissed', run: null, unread: false } satisfies SessionSideQuestionPresentation;
const state = createPersistentUiState<SessionSideQuestionPresentation>('session-side-question-presentation-v1',
    value => z.catch(StateSchema, closed).parse(value), { syncWebKeys: true });
const keyFor = ({ scope, sessionId }: SessionSideQuestionTarget) => serverAccountScopedResourceKey(scope, sessionId);

function write(target: SessionSideQuestionTarget, next: SessionSideQuestionPresentation): void {
    try {
        state.set(keyFor(target), next);
    } catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[side-question] Device presentation could not be persisted.');
    }
}

export function readSessionSideQuestionState(target: SessionSideQuestionTarget): SessionSideQuestionPresentation {
    return state.read(keyFor(target)) ?? closed;
}

export function openSessionSideQuestion(target: SessionSideQuestionTarget, run: SessionSideQuestionRunRef | null): void {
    write(target, { presentation: 'open', run, unread: false });
}

export function openSessionSideQuestionRefusal(target: SessionSideQuestionTarget, refusal: SessionSideQuestionRefusal): void {
    const { run } = readSessionSideQuestionState(target);
    write(target, { presentation: 'open', run, unread: false, refusal });
}

export function setSessionSideQuestionRefusalPresentation(
    target: SessionSideQuestionTarget,
    presentation: SessionSideQuestionPresentation['presentation'],
): boolean {
    const previous = readSessionSideQuestionState(target);
    if (!previous.refusal) return false;
    if (presentation === 'dismissed') {
        // A refused replacement leaves the earlier admitted Run available.
        write(target, previous.run ? { presentation: 'collapsed', run: previous.run, unread: false } : closed);
    } else {
        write(target, { ...previous, presentation });
    }
    return true;
}

export function collapseSessionSideQuestion(target: SessionSideQuestionTarget, runId: string): void {
    const previous = readSessionSideQuestionState(target);
    if (previous.run?.runId !== runId || previous.presentation !== 'open') return;
    write(target, { ...previous, presentation: 'collapsed' });
}

export function dismissSessionSideQuestion(target: SessionSideQuestionTarget, runId: string | null): void {
    const previous = readSessionSideQuestionState(target);
    if ((previous.run?.runId ?? null) !== runId) return;
    write(target, closed);
}

export function markSessionSideQuestionUnread(target: SessionSideQuestionTarget, runId: string): void {
    const previous = readSessionSideQuestionState(target);
    if (previous.presentation !== 'collapsed' || previous.run?.runId !== runId || previous.unread) return;
    write(target, { ...previous, unread: true });
}

export function useSessionSideQuestionState(sessionId: string, scope: ServerAccountScope | null) {
    const target = scope ? { scope, sessionId } : null;
    const presentation: SessionSideQuestionPresentation = usePersistentUiStateValue(state, target ? keyFor(target) : null) ?? closed;
    const activeRunId = presentation.refusal ? null : presentation.run?.runId ?? null;
    return { ...presentation, activeRunId, target };
}
