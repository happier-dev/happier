import * as React from 'react';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import {
    MemoryDocReadResultV1Schema, MemoryMutationResultV1Schema,
} from '@happier-dev/protocol/prompts/library/memoryActionsV1';
import type { PromptDocArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import {
    readBotSessionMemoryAttachmentV1, readSessionMemoryEnabledV1,
} from '@happier-dev/protocol/sessions/context/sessionContextV1';

import type { GroupedQuestionResult } from './QuestionSendGroup';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    memoryDocumentActions, readMemoryActionOutcome, type createQuestionMemoryDocumentActions, type MemoryDocumentRevision,
} from '@/sync/ops/promptLibrary/memoryDocuments';
import { canCorrect, send } from '@/sync/ops/questionCorrection/questionCorrection';
import type {
    QuestionCorrectionDelivery, QuestionCorrectionDraft, QuestionCorrectionRefusal, QuestionCorrectionTarget, SendQuestionCorrection,
} from '@/sync/ops/questionCorrection/questionCorrectionTypes';

export type BotQuestionMemorySource = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    messageId: string;
}>;

export type BotQuestionMemoryDestination =
    | Readonly<{ kind: 'new' }>
    | Readonly<{ kind: 'attached'; ref: PromptDocArtifactRefV1 }>
    | Readonly<{ kind: 'unavailable'; reason: 'not_bot' | 'memory_off' | 'invalid_context' }>;

export function readBotQuestionMemoryDestination(
    metadata: Readonly<Record<string, unknown>> | null,
): BotQuestionMemoryDestination {
    const attachment = readBotSessionMemoryAttachmentV1(metadata);
    if (attachment.kind === 'not_bot' || attachment.kind === 'invalid_context') {
        return { kind: 'unavailable', reason: attachment.kind };
    }
    if (!readSessionMemoryEnabledV1(metadata)) return { kind: 'unavailable', reason: 'memory_off' };
    return attachment.kind === 'attached' ? attachment : { kind: 'new' };
}

export type BotQuestionMemoryDecision = Readonly<{
    /** A sentence the person agreed to keep, and its reviewed reason. */
    text: string;
    reason: string;
}>;

export type RememberQuestionAnswer = Readonly<{
    destination: Exclude<BotQuestionMemoryDestination, { kind: 'unavailable' }>;
    send: (decision: BotQuestionMemoryDecision, onSettled: (result: ActionExecuteResult) => void) => Promise<GroupedQuestionResult>;
}>;

type Document = Readonly<{ ref: PromptDocArtifactRefV1; title: string; revision: MemoryDocumentRevision }>;

export type SavedBotQuestionMemory = Readonly<{
    kind: 'saved';
    source: BotQuestionMemorySource;
    document: Document;
    factId: string;
    text: string;
}>;

export type BotQuestionMemoryRead =
    | SavedBotQuestionMemory
    | Readonly<{ kind: 'not_saved'; document: Document | null }>
    | Extract<BotQuestionMemoryDestination, { kind: 'unavailable' }>
    | Readonly<{ kind: 'refused'; failure: ActionExecuteFailure }>
    | Readonly<{ kind: 'invalid_output' }>;

export type BotQuestionMemoryChange =
    | Readonly<{ kind: 'refused'; reason: QuestionCorrectionRefusal }>
    | Readonly<{ kind: 'memory_unsettled'; result: ActionExecuteResult }>
    | Readonly<{ kind: 'corrected'; memory: SavedBotQuestionMemory; delivery: QuestionCorrectionDelivery }>;

type SourceMessage = Extract<CoordinationMessageRefV1, { kind: 'session' }>;

function sourceMessage(source: BotQuestionMemorySource): SourceMessage {
    return { kind: 'session', session: { serverId: source.scope.serverId, sessionId: source.sessionId }, messageId: source.messageId };
}

function target(source: BotQuestionMemorySource, ref: PromptDocArtifactRefV1) {
    return { ...source.scope, ref };
}

function refusal(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

export function createBotQuestionMemory(
    memory: ReturnType<typeof createQuestionMemoryDocumentActions> = memoryDocumentActions,
    sendCorrection: SendQuestionCorrection = send,
) {
    return {
        async read(source: BotQuestionMemorySource, destination: BotQuestionMemoryDestination, signal?: AbortSignal): Promise<BotQuestionMemoryRead> {
            if (destination.kind === 'unavailable') return destination;
            if (destination.kind === 'new') return { kind: 'not_saved', document: null };
            let result: ActionExecuteResult;
            try {
                result = await memory.read(target(source, destination.ref), signal);
            } catch (error) {
                return { kind: 'refused', failure: { ok: false, ...normalizeActionExecutorThrownError(error) } };
            }
            if (!result.ok) return { kind: 'refused', failure: result };
            const parsed = MemoryDocReadResultV1Schema.safeParse(result.result);
            if (!parsed.success || !('body' in parsed.data)) return { kind: 'invalid_output' };
            const { artifactId, header, revision, body } = parsed.data;
            const document = { ref: { ...destination.ref, artifactId }, title: header.title, revision };
            const fact = body.index.find(({ decision }) => {
                const ref = decision?.sourceMessageRef;
                return ref?.kind === 'session' && ref.messageId === source.messageId && ref.session.sessionId === source.sessionId
                    && areServerProfileIdentifiersEquivalent(ref.session.serverId, source.scope.serverId);
            });
            return fact ? { kind: 'saved', source, document, factId: fact.id, text: fact.text } : { kind: 'not_saved', document };
        },
        async save(source: BotQuestionMemorySource, reviewed: BotQuestionMemoryRead, decision: BotQuestionMemoryDecision,
            expectedMetadataRevision?: number, signal?: AbortSignal): Promise<ActionExecuteResult> {
            if (reviewed.kind === 'saved') return refusal('memory_decision_already_saved');
            if (reviewed.kind === 'refused') return reviewed.failure;
            if (reviewed.kind !== 'not_saved') return refusal(reviewed.kind === 'unavailable' ? reviewed.reason : reviewed.kind);
            const draft = { ...decision, sourceMessageRef: sourceMessage(source) };
            const { document } = reviewed;
            return memory.saveDecisionInSession({
                ...source.scope, sessionId: source.sessionId, expectedMetadataRevision,
            }, {
                ...draft, expectedMemoryScope: 'bot',
                reviewedTarget: document ? { ref: document.ref, expectedRevision: document.revision } : null,
            }, signal);
        },
        async change(saved: SavedBotQuestionMemory, card: BotQuestionMemorySource, correction: QuestionCorrectionTarget,
            draft: QuestionCorrectionDraft, text: string, isCurrent: () => boolean, signal?: AbortSignal): Promise<BotQuestionMemoryChange> {
            const { source, document } = saved;
            if (!isCurrent() || !areServerAccountScopesEqual(source.scope, card.scope)
                || !areServerAccountScopesEqual(card.scope, correction.source.scope)
                || source.messageId !== card.messageId || source.sessionId !== card.sessionId
                || card.sessionId !== correction.source.sessionId
                || !('sessionId' in correction.occurrence) || card.sessionId !== correction.occurrence.sessionId) {
                return { kind: 'refused', reason: 'source_unknown' };
            }
            const eligibility = canCorrect(correction);
            if (!eligibility.ok) return { kind: 'refused', reason: eligibility.reason };
            let next = saved;
            const retainedText = redactBugReportSensitiveText(text);
            if (retainedText !== saved.text) {
                let result: ActionExecuteResult;
                try {
                    result = await memory.update({
                        ...target(source, document.ref), expectedRevision: document.revision, isCurrent,
                    }, { factId: saved.factId, text }, signal);
                } catch (error) {
                    return { kind: 'memory_unsettled', result: { ok: false, ...normalizeActionExecutorThrownError(error) } };
                }
                if (!result.ok || readMemoryActionOutcome(result) !== 'applied') return { kind: 'memory_unsettled', result };
                const updated = MemoryMutationResultV1Schema.safeParse(result.result);
                if (!updated.success || !updated.data.revision) {
                    return { kind: 'memory_unsettled', result: refusal('invalid_action_output') };
                }
                next = { ...saved, factId: updated.data.factId, text: retainedText, document: { ...document, revision: updated.data.revision } };
            }
            return { kind: 'corrected', memory: next, delivery: await sendCorrection(correction, draft, { factId: next.factId, text: next.text }) };
        },
    };
}

export const botQuestionMemory = createBotQuestionMemory();

export type BotQuestionMemoryCardState = BotQuestionMemoryRead | Readonly<{ kind: 'idle' | 'reading' }>;

/** The original card reads and edits the exact retained decision after the answer. */
export function useBotQuestionMemory(
    source: BotQuestionMemorySource | null,
    destination: BotQuestionMemoryDestination,
    answered: boolean,
    correction: QuestionCorrectionTarget | null,
) {
    const artifactId = destination.kind === 'attached' ? destination.ref.artifactId : null;
    const serverId = destination.kind === 'attached' ? destination.ref.serverId : undefined;
    const [opened, setOpened] = React.useState<Readonly<{
        source: BotQuestionMemorySource; artifactId: string; serverId?: string; state: BotQuestionMemoryRead;
    }> | null>(null);
    const [revision, setRevision] = React.useState(0);
    const refresh = React.useCallback(() => setRevision(current => current + 1), []);
    React.useEffect(() => {
        if (!answered || !source || !artifactId) return;
        const controller = new AbortController();
        const ref = { kind: 'doc' as const, artifactId, ...(serverId ? { serverId } : {}) };
        void botQuestionMemory.read(source, { kind: 'attached', ref }, controller.signal).then(state => {
            if (!controller.signal.aborted) setOpened({ source, artifactId, serverId, state });
        });
        return () => controller.abort();
    }, [answered, source, artifactId, serverId, revision]);
    let state: BotQuestionMemoryCardState;
    if (!source || !answered) state = { kind: 'idle' };
    else if (destination.kind === 'unavailable') state = destination;
    else if (destination.kind === 'new') state = { kind: 'not_saved', document: null };
    else if (opened?.source === source && opened.artifactId === artifactId && opened.serverId === serverId) state = opened.state;
    else state = { kind: 'reading' };
    const current = React.useRef({ source, state });
    current.current = { source, state };
    const change = async (draft: QuestionCorrectionDraft, text: string, signal?: AbortSignal): Promise<BotQuestionMemoryChange> => {
        if (!source || !correction || state.kind !== 'saved') return { kind: 'refused', reason: 'source_unknown' };
        const isCurrent = () => current.current.source === source && current.current.state === state;
        const result = await botQuestionMemory.change(state, source, correction, draft, text, isCurrent, signal);
        if (result.kind === 'corrected' && isCurrent()) {
            setOpened(entry => entry ? { ...entry, state: result.memory } : entry);
        }
        return result;
    };
    return { state, refresh, change };
}
