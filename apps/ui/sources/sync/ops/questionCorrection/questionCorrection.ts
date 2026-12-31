import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1, QUESTION_CORRECTION_META_KIND_V1, readStoredHappierMetaEnvelope } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { StructuredQuestionAnswerDetailsV1Schema } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import type { DecisionHistoryRow, SessionDecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { readDecisionRunTranscript } from '@/activity/history/readDecisionRunTranscript';
import { describeRecordedAnswers, isRecord } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { readAddressedSessionInputs, type DeliveredQuestionCorrectionInput } from '@/sync/api/session/sessionMessageInvocationApi';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readSessionPresentationTranscriptPage } from '@/sync/ops/sessionPendingNavigationDetails';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import type {
    QuestionCorrection, QuestionCorrectionDelivery, QuestionCorrectionDraft, QuestionCorrectionEligibility,
    QuestionCorrectionFailureReason, QuestionCorrectionsResult, QuestionCorrectionTarget, RetainedSentenceCorrection, UseLatestQuestionCorrection,
} from './questionCorrectionTypes';

const EMPTY: readonly QuestionCorrection[] = [];
const NO_HOMES: readonly string[] = [];
const known = new Map<string, Readonly<{ home: string; corrections: readonly QuestionCorrection[]; runEnded?: boolean }>>();
const observers = new Map<string, Set<() => void>>();

const compareCorrections = (a: Pick<QuestionCorrection, 'at' | 'localId'>, b: Pick<QuestionCorrection, 'at' | 'localId'>) =>
    a.at - b.at || a.localId.localeCompare(b.localId);

function publish(key: string, home: string, updates: readonly QuestionCorrection[], runEnded?: boolean) {
    const saved = known.get(key);
    const current = saved?.corrections ?? EMPTY;
    const terminal = saved?.runEnded || runEnded;
    const merged = new Map(current.map(entry => [entry.localId, entry]));
    let changed = false;
    for (const update of updates) {
        const previous = merged.get(update.localId);
        if (previous?.status === update.status && previous.at === update.at
            && (previous.status !== 'failed' || (update.status === 'failed'
                && previous.reason.kind === update.reason.kind && previous.reason.code === update.reason.code))) continue;
        merged.set(update.localId, update);
        changed = true;
    }
    if (!changed && terminal === saved?.runEnded) return;
    const corrections = changed ? [...merged.values()].sort(compareCorrections) : current;
    known.set(key, { home, corrections, runEnded: terminal });
    observers.get(key)?.forEach(listener => listener());
}

subscribeHomeCredentialChange(({ serverId }) => {
    for (const [key, entry] of known) {
        if (entry.home !== normalizeCredentialScopeServerId(serverId)) continue;
        known.delete(key);
        observers.get(key)?.forEach(listener => listener());
    }
});

const keyFor = (row: Pick<DecisionHistoryRow, 'occurrence'>) => pendingRequestOccurrenceKey(row.occurrence);
const digest = (value: string) => bytesToHex(sha256(utf8ToBytes(value)));
const prefixFor = (key: string) => `${QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1}${digest(key)}-`;

export function questionCorrectionLocalId(row: Pick<DecisionHistoryRow, 'occurrence'>, draft: QuestionCorrectionDraft,
    retainedSentence?: RetainedSentenceCorrection): string {
    return prefixFor(keyFor(row)) + digest(stableJsonStringify(retainedSentence ? { draft, factId: retainedSentence.factId } : draft));
}

export function canCorrect(row: QuestionCorrectionTarget): QuestionCorrectionEligibility {
    if (row.workflowReview) return { ok: false, reason: 'work_over' };
    const { askingSession, occurrence } = row;
    // A correction is an ordinary message; a secret must not be typed into one.
    if (row.questions?.some(question => question.isSecret)) return { ok: false, reason: 'secret_answer' };
    if (row.kind !== 'question' || !row.questions?.length || !row.answer
        || (!occurrence.turnId && occurrence.requestCreatedAt == null)) return { ok: false, reason: 'source_unknown' };
    if (askingSession.archivedAt != null || askingSession.workEnded || ('runId' in occurrence && known.get(keyFor(row))?.runEnded)) {
        return { ok: false, reason: 'work_over' };
    }
    if (askingSession.canWrite === false) return { ok: false, reason: 'write_forbidden' };
    if (!askingSession.machineId) return { ok: false, reason: 'computer_unknown' };
    if (askingSession.canWrite !== true) return { ok: false, reason: 'source_unknown' };
    return { ok: true };
}

type CorrectionMessage = Readonly<{ question: string; first: string; next: string }>;

export function describeQuestionCorrection(
    row: QuestionCorrectionTarget, draft: QuestionCorrectionDraft, previous?: QuestionCorrectionDraft,
): readonly CorrectionMessage[] {
    const questions = row.questions ?? [];
    const first = describeRecordedAnswers(questions, { answers: row.answer?.values ?? {}, answerDetails: row.answer?.details });
    const current = previous ? describeRecordedAnswers(questions, previous) : first;
    const next = describeRecordedAnswers(questions, draft);
    return questions.flatMap(question => {
        const answer = next?.[question.answerKey];
        if (!answer || answer === current?.[question.answerKey]) return [];
        return [{ question: question.question, first: first?.[question.answerKey] ?? '', next: answer }];
    });
}

export function questionCorrectionMessageMeta(row: Pick<DecisionHistoryRow, 'occurrence'>, draft: QuestionCorrectionDraft) {
    return { happier: { kind: QUESTION_CORRECTION_META_KIND_V1, payload: { occurrence: row.occurrence, draft } } };
}

export function readQuestionCorrectionDraft(row: Pick<DecisionHistoryRow, 'occurrence'>, meta: unknown): QuestionCorrectionDraft | undefined {
    const envelope = isRecord(meta) ? readStoredHappierMetaEnvelope(meta.happier) : null;
    const payload = envelope?.kind === QUESTION_CORRECTION_META_KIND_V1 ? envelope.payload : undefined;
    if (!isRecord(payload) || !sameStrictJsonValue(payload.occurrence, row.occurrence)) return undefined;
    const draft = payload.draft;
    if (!isRecord(draft) || !isRecord(draft.answers)) return undefined;
    const entries: [string, readonly string[]][] = [];
    for (const [key, values] of Object.entries(draft.answers)) {
        if (!Array.isArray(values) || !values.every((value): value is string => typeof value === 'string')) return undefined;
        entries.push([key, values]);
    }
    const answers = Object.fromEntries(entries);
    if (draft.answerDetails === undefined) return { answers };
    const details = StructuredQuestionAnswerDetailsV1Schema.safeParse(draft.answerDetails);
    return details.success ? { answers, answerDetails: details.data } : undefined;
}

export function indexDeliveredQuestionCorrections(inputs?: readonly DeliveredQuestionCorrectionInput[]) {
    if (!inputs?.length) return undefined;
    const byPrefix = new Map<string, DeliveredQuestionCorrectionInput[]>();
    for (const input of inputs) {
        const prefix = input.localId.slice(0, input.localId.lastIndexOf('-') + 1);
        const items = byPrefix.get(prefix);
        if (items) items.push(input);
        else byPrefix.set(prefix, [input]);
    }
    return byPrefix;
}

export function readLatestDeliveredQuestionCorrection(
    occurrence: DecisionHistoryRow['occurrence'],
    byPrefix: ReadonlyMap<string, readonly DeliveredQuestionCorrectionInput[]> | undefined,
): QuestionCorrection | undefined {
    const inputs = byPrefix?.get(prefixFor(pendingRequestOccurrenceKey(occurrence)));
    let latest: QuestionCorrection | undefined;
    for (const input of inputs ?? []) {
        if (latest && compareCorrections(input, latest) <= 0) continue;
        const draft = readQuestionCorrectionDraft({ occurrence }, input.meta);
        if (draft) latest = { status: 'arrived', draft, localId: input.localId, at: input.at };
    }
    return latest;
}

function laterCorrection(a?: QuestionCorrection, b?: QuestionCorrection) {
    if (!a || (b && compareCorrections(a, b) <= 0)) return b;
    return a;
}

function lastMatchingCorrection(corrections: readonly QuestionCorrection[], matches: (entry: QuestionCorrection) => boolean) {
    for (let index = corrections.length - 1; index >= 0; index--) {
        const entry = corrections[index];
        if (entry && matches(entry)) return entry;
    }
}

export const send = async (row: QuestionCorrectionTarget, draft: QuestionCorrectionDraft, retainedSentence?: RetainedSentenceCorrection,
    execute?: (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>): Promise<QuestionCorrectionDelivery> => {
    const eligibility = canCorrect(row);
    const localId = questionCorrectionLocalId(row, draft, retainedSentence);
    const failure = (reason: QuestionCorrectionFailureReason): QuestionCorrectionDelivery => ({ status: 'failed', localId, reason });
    if (!eligibility.ok) return failure({ kind: 'refusal', code: eligibility.reason });
    const key = keyFor(row);
    const { scope, sessionId } = row.source;
    const home = normalizeCredentialScopeServerId(scope.serverId);
    if (!home || !sessionId) return failure({ kind: 'refusal', code: 'source_unknown' });
    const corrections = known.get(key)?.corrections ?? EMPTY;
    const same = corrections.find(entry => entry.localId === localId)
        ?? (row.currentCorrection?.localId === localId ? row.currentCorrection : undefined);
    if (same && (same.status === 'sending' || same.status === 'waiting_for_computer' || same.status === 'arrived')) return same;
    const previous = laterCorrection(lastMatchingCorrection(corrections,
        entry => entry.status === 'arrived' || entry.status === 'waiting_for_computer'), row.currentCorrection);
    const messages = describeQuestionCorrection(row, draft, previous?.draft)
        .map(params => t('inbox.work.history.correctionMessage', params));
    if (retainedSentence?.text) messages.push(retainedSentence.text);
    if (messages.length === 0) return failure({ kind: 'unchanged', code: 'answer_unchanged' });
    const message = messages.join('\n\n');
    const at = same?.at ?? Date.now();
    const entry: QuestionCorrection = { status: 'sending', localId, draft, at };
    publish(key, home, [entry]);
    let delivery: QuestionCorrectionDelivery;
    try {
        const result = await (execute ?? createFrontDoorActionExecute())(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
            sessionId, localId, message, reply: 'none',
            messageMeta: questionCorrectionMessageMeta(row, draft),
            requestedAction: { v: 1, kind: 'send_now' },
            ...('runId' in row.occurrence ? { recipient: { kind: 'execution_run', runId: row.occurrence.runId } } : {}),
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: scope.serverId, expectedAccountId: scope.accountId });
        if (!result.ok) {
            delivery = isActionOutcomeUnknownErrorCodeV1(result.errorCode)
                ? { status: 'not_confirmed', localId } : failure({ kind: 'action', code: result.errorCode });
        } else {
            const admission = readSessionComposerMessageAdmission(result.result);
            const receipt = admission.receipt;
            if (receipt?.status === 'rejected' || receipt?.status === 'cancelled'
                || (receipt?.status === 'failed' && receipt.code !== 'resume_failed')) delivery = failure({ kind: 'admission', code: receipt.code });
            else if (receipt?.status === 'replied') delivery = { status: 'arrived', localId };
            else if (admission.kind === 'accepted') delivery = { status: 'waiting_for_computer', localId };
            else delivery = { status: 'not_confirmed', localId };
        }
    } catch {
        delivery = { status: 'not_confirmed', localId };
    }
    if (known.get(key)?.corrections.includes(entry)) publish(key, home, [{ ...delivery, draft, at }]);
    return delivery;
};

function useKnownCorrections(key: string): readonly QuestionCorrection[] {
    const subscribe = useCallback((listener: () => void) => {
        if (!key) return () => {};
        const listeners = observers.get(key) ?? new Set();
        observers.set(key, listeners);
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) observers.delete(key);
        };
    }, [key]);
    const read = useCallback(() => known.get(key)?.corrections ?? EMPTY, [key]);
    return useSyncExternalStore(subscribe, read, read);
}

export const useLatestQuestionCorrection: UseLatestQuestionCorrection = row =>
    laterCorrection(lastMatchingCorrection(useKnownCorrections(!row.workflowReview && row.kind === 'question' ? keyFor(row) : ''),
        entry => entry.status === 'arrived'), row.currentCorrection);

export function useQuestionCorrections(row: SessionDecisionHistoryRow, enabled = true): QuestionCorrectionsResult {
    const { scope, sessionId } = row.source;
    const active = enabled && row.kind === 'question';
    const key = active ? keyFor(row) : '';
    const prefix = useMemo(() => key ? prefixFor(key) : '', [key]);
    const homes = useMemo(() => active ? [scope.serverId] : NO_HOMES, [active, scope.serverId]);
    const bindings = useServerCredentialAccountScopeStates(homes);
    const home = normalizeCredentialScopeServerId(scope.serverId);
    const binding = home ? bindings.get(home)?.binding : undefined;
    const currentScope = home && binding && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;
    const corrections = useKnownCorrections(key);
    const [readRevision, refresh] = useState(0);
    const [settled, setSettled] = useState<{ key: string; binding: typeof currentScope }>();
    const rowRef = useMemo(() => ({ occurrence: row.occurrence }), [key]);
    const throughAt = row.completedAt ?? row.occurrence.requestCreatedAt ?? 0;
    useEffect(() => {
        if (!currentScope) return;
        return subscribeHomeAccountChange(event => {
            if (event.entityIds?.includes(sessionId)) refresh(value => value + 1);
        }, { serverIds: [scope.serverId], sessionListRows: true });
    }, [currentScope, scope.serverId, sessionId]);
    const sending = corrections.some(entry => entry.status === 'sending');
    useEffect(() => {
        if (!key || !home || !currentScope || sending) return;
        const controller = new AbortController();
        const isCurrent = () => !controller.signal.aborted && currentScope.isCurrent();
        const query = { scope: currentScope.scope, sessionId, signal: controller.signal, isCurrent };
        void (async () => {
            const transcript = await readSessionPresentationTranscriptPage(query.scope, sessionId, { ...query, throughAt });
            if (!isCurrent()) return;
            const localIds = new Set(known.get(key)?.corrections.map(entry => entry.localId));
            if (transcript.kind === 'available') {
                const run = 'runId' in rowRef.occurrence
                    ? readDecisionRunTranscript(transcript.messages, rowRef.occurrence.runId) : undefined;
                if (run?.terminal) publish(key, home, EMPTY, true);
                const messages = run ? [...transcript.messages, ...run.messages] : transcript.messages;
                for (const message of messages) {
                    if (message.kind === 'user-text' && message.localId?.startsWith(prefix)
                        && readQuestionCorrectionDraft(rowRef, message.meta)) localIds.add(message.localId);
                }
            }
            const results = await readAddressedSessionInputs({
                ...query, localIds: [...localIds], matchesPendingId: localId => localId.startsWith(prefix),
                ...('runId' in rowRef.occurrence ? { recipient: { kind: 'execution_run', runId: rowRef.occurrence.runId } } : {}),
            });
            if (!isCurrent()) return;
            const updates = results.flatMap<QuestionCorrection>(result => {
                const draft = readQuestionCorrectionDraft(rowRef, result.meta);
                if (!draft) return [];
                const { delivery, localId, at } = result;
                return [{ localId, draft, at, ...(delivery.status === 'failed'
                    ? { status: 'failed', reason: { kind: 'delivery', code: delivery.reason } } : delivery) }];
            });
            publish(key, home, updates);
        })().catch(() => {
            // Keep the last observed messages when the Home cannot answer.
        }).finally(() => {
            if (isCurrent()) setSettled({ key, binding: currentScope });
        });
        return () => controller.abort();
    }, [currentScope, home, key, prefix, readRevision, rowRef, sending, sessionId, throughAt]);
    const fromHistory = row.currentCorrection;
    return {
        corrections: fromHistory && !corrections.some(entry => entry.localId === fromHistory.localId)
            ? [...corrections, fromHistory].sort(compareCorrections) : corrections,
        eligibility: canCorrect(row),
        pending: Boolean(currentScope && (settled?.key !== key || settled.binding !== currentScope)),
    };
}
