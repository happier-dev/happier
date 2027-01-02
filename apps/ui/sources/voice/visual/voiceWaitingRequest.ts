import { SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ShownApprovalRequest } from '@/sync/ops/actions/targetActionApprovalReplay';
import { isVoiceActionApprovalPending, type VoiceApprovalAsk, type VoiceApprovalGuidance, type VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readVoiceSendFailurePresentation } from '@/voice/context/spokenActionOutcome';
import { readVoiceActionNestedFailure } from '@/voice/tools/voiceActionResult';

type LocalDecision = 'approve' | 'reject' | 'cancel';

export type VoiceWaitingRequest = Readonly<{ artifactId: string; actionId: ActionId; scope: ServerAccountScope;
    /** Whether a spoken yes decides it too, or only the person's tap. */
    guidance: VoiceApprovalGuidance;
    /** The person said yes, here or on another device, and it is on its way: nothing waits for them any more. */
    sending?: true;
    local?: Readonly<{ title: string; body: string; decide(decision: LocalDecision): void }>;
}>;

/** What is asked aloud, and the one sentence that names the request. */
export type SpokenApprovalQuestion = Readonly<{
    full: string;
    /** None when the sentence may not say what happens and where. */
    short: string | null;
    /** The stored request used to prepare the question. */
    request?: ShownApprovalRequest['request'];
}>;

/** Reports the approval an Action asked for and returns the lifetime of its observation, if registered. */
export type AskVoiceApproval = (artifactId: string, scope: ServerAccountScope, spokenQuestion?: SpokenApprovalQuestion,
    local?: Readonly<{ title: string; body: string; decide(decision: LocalDecision): Promise<ActionExecuteResult> }>) => AbortSignal | void;

export type VoiceRequestEnd = Readonly<{ actionId: ActionId; input: unknown; result: ActionExecuteResult;
    /** The person said yes and has not stopped the work since, so Voice goes on with what they asked for. */
    continues(): boolean }>;

type VoiceRequest = Readonly<{
    actionId: ActionId;
    input: unknown;
    target?: SessionAddress | null;
    /** The open tool call. It ends with its answer, so it only matters until then. */
    signal?: AbortSignal;
    /** The person stopped the reply this call belongs to. */
    stopSignal?: AbortSignal;
    /** What the request speaks of, such as the share: once that is gone, nobody can approve it any more. Ordinary saved requests need no subject. */
    subject?: AbortSignal;
    /** Draws the request on the Voice card, where it replaces an earlier one with the same key. A step that is drawn with its work has none. */
    cardKey?: string;
    /** A compound operation consumes the approved result itself and presents its next step. */
    onEnd?(end: VoiceRequestEnd): void;
    /** The same Action with the same input and target reuses its pending request. */
    once?: boolean;
    onSessionReplyAwaited?(address: SessionAddress): void;
    run(asking: Readonly<{ signal: AbortSignal; ask: AskVoiceApproval; isWanted(): boolean; onSending(): void;
        onSessionReplyAwaited(address: SessionAddress): void;
    }>): Promise<ActionExecuteResult>;
}>;

type FailedSendCard = Readonly<{ explanation: string; dismiss(): void }>;

export type VoiceWaitingCards = Readonly<{
    waiting: readonly VoiceWaitingRequest[];
    failedSend: FailedSendCard | null;
}>;

export type VoiceWaitingRequests = Readonly<{
    /** Requests that still need a decision or are on their way. */
    read(): readonly VoiceWaitingRequest[];
    readCards(): VoiceWaitingCards;
    subscribe(listener: () => void): () => void;
    /** What Voice was answered when it asked for this request, while that still waits: who decides it and what is asked aloud. */
    readAsked(artifactId: unknown): (ActionExecuteResult & VoiceApprovalAsk) | null;
    readShownApprovalRequest(artifactId: unknown): ShownApprovalRequest | undefined;
    /** Voice decided this request itself. How it ended is the answer to that call, so it isn't told again. */
    decided(artifactId: unknown, answer: Promise<ActionExecuteResult>, stopSignal?: AbortSignal): boolean;
    decideLocal(artifactId: string, decision: LocalDecision): Promise<ActionExecuteResult> | undefined;
    /** Takes back one request, or, when the person stops the work, all of them. One that was already approved still ends as it does. Answers whether the one named was taken back. */
    withdraw(artifactId?: string): Promise<ActionExecuteResult | null>;
    /** Runs an Action that may ask the person first. */
    follow(request: VoiceRequest): Promise<ActionExecuteResult & VoiceApprovalAsk>;
}>;

const TAKEN_BACK: ReadonlySet<string> = new Set(['approval_canceled', 'cancelled', 'tool_cancelled']);

/**
 * The requests of one call that wait for the person, for a spoken answer or a tap. An Action that asks answers its tool call at once with
 * the open request, so the person can go on talking; how it ended is told once, when it ended. At call end, Voice detaches from saved requests.
 * A local request ends with the call, and a request about a share ends when the share does.
 */
export function createVoiceWaitingRequests(host: Readonly<{
    signal: AbortSignal;
    /** Bring the Voice card in front of the person. False when they can't see it. */
    present(): boolean;
    tell(end: VoiceRequestEnd): void;
    beginSessionReply(address: SessionAddress): ((result: unknown) => void) | undefined;
}>): VoiceWaitingRequests {
    const listeners = new Set<() => void>();
    const waiting = new Map<string, Readonly<{
        actionId: ActionId; input: unknown; target: VoiceRequest['target']; once: VoiceRequest['once'];
        answer: ActionExecuteResult & VoiceApprovalAsk;
        shownApprovalRequest: ShownApprovalRequest | undefined;
        decideLocal?(decision: LocalDecision, spoken: boolean): Promise<ActionExecuteResult>;
        withdraw(): Promise<ActionExecuteResult>; decided(answer: Promise<ActionExecuteResult>, stopSignal?: AbortSignal): boolean;
    }>>();
    let stops = 0;
    // Not `key`: the card draws an entry by spreading it, and React keeps that name for itself.
    let cards: Readonly<{
        waiting: readonly (VoiceWaitingRequest & Readonly<{ cardKey: string }>)[];
        failedSend: (FailedSendCard & Readonly<{ cardKey: string }>) | null;
    }> = { waiting: [], failedSend: null };
    const draw = (waiting: typeof cards.waiting, failedSend = cards.failedSend) => {
        cards = { waiting, failedSend };
        for (const listener of [...listeners]) listener();
    };
    const work: VoiceWaitingRequests = {
        read: () => cards.waiting,
        readCards: () => cards,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        readAsked: artifactId => waiting.get(String(artifactId))?.answer ?? null,
        readShownApprovalRequest: artifactId => waiting.get(String(artifactId))?.shownApprovalRequest,
        decided: (artifactId, answer, stopSignal) => waiting.get(String(artifactId))?.decided(answer, stopSignal) ?? false,
        decideLocal: (artifactId, decision) => waiting.get(artifactId)?.decideLocal?.(decision, true),
        async withdraw(artifactId) {
            if (artifactId !== undefined) return await waiting.get(artifactId)?.withdraw() ?? null;
            stops++;
            for (const { withdraw } of [...waiting.values()]) void withdraw();
            return null;
        },
        follow({ actionId, input, target, signal, stopSignal, subject, cardKey, onEnd, once, onSessionReplyAwaited, run }) {
            const open = once && [...waiting].find(([, request]) => request.once && request.actionId === actionId
                && ((!target && !request.target) || areSessionAddressesEqual(target, request.target))
                && sameStrictJsonValue(request.input, input));
            if (open) return Promise.resolve(open[1].answer);
            let call = new AbortController();
            const endCall = () => call.abort();
            if (signal?.aborted) endCall();
            else signal?.addEventListener('abort', endCall, { once: true });
            const stopsBefore = stops;
            let answered = false;
            let settleReply: ReturnType<typeof host.beginSessionReply>;
            let withdrawn: Promise<ActionExecuteResult> | undefined;
            let decided: Readonly<{ answer: Promise<ActionExecuteResult>; isTold(): Promise<boolean> }> | undefined;
            /** Detaches the request and optionally leaves its refusal on the card. */
            let forget = (_explanation?: string) => {};
            let stopRetrying = () => {};
            return new Promise((resolve, reject) => {
                const ask: AskVoiceApproval = (artifactId, scope, spokenQuestion, local) => {
                    const decideLocal = local ? (decision: LocalDecision, spoken: boolean) => {
                        if (!waiting.has(artifactId)) return Promise.resolve({ ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' } as const);
                        forget();
                        const answer = local.decide(decision);
                        decided = { answer, isTold: async () => spoken };
                        return answer;
                    } : undefined;
                    const withdraw = (): Promise<ActionExecuteResult> => withdrawn ??= takeBack();
                    const takeBack = () => {
                        forget();
                        if (local) return local.decide('cancel');
                        const cancel = async () => {
                            const result = await createFrontDoorActionExecute()('approval.request.decide', { artifactId, decision: 'cancel' }, {
                                surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
                            });
                            if (result.ok) stopRetrying();
                            return result;
                        };
                        // A share may end while its Home is away. Retry its withdrawal on reconnect.
                        stopRetrying = subscribeHomeAccountChange(event => {
                            if (event.source === 'connected') fireAndForget(cancel(), { tag: 'Voice.approval.withdraw' });
                        }, { serverIds: [scope.serverId], reconnect: 'refresh' });
                        return cancel().catch(() => ({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' }) as const);
                    };
                    const endWith = () => { void withdraw(); };
                    const endWithCall = () => {
                        if (local) return endWith();
                        // The share owns withdrawal, including when ending the call ends the share.
                        if (subject) return;
                        forget();
                        endCall();
                        return call.signal;
                    };
                    if (stopSignal?.aborted || subject?.aborted || stops !== stopsBefore) return endWith();
                    if (host.signal.aborted) {
                        if (local || !subject) return endWithCall();
                    }
                    if ((local || subject) && call.signal.aborted) return endWith();
                    signal?.removeEventListener('abort', endCall);
                    // A saved approval can arrive after its tool was interrupted. Keep watching it until the call or its subject ends.
                    if (call.signal.aborted) call = new AbortController();
                    if (cardKey !== undefined) for (const card of cards.waiting) if (card.cardKey === cardKey) void waiting.get(card.artifactId)?.withdraw();
                    const guidance = spokenQuestion === undefined ? 'tap_required' : 'spoken_decision';
                    const answer = { ok: true, result: { kind: 'approval_request_created', artifactId, actionId }, voiceApprovalGuidance: guidance,
                        ...(spokenQuestion ? { voiceApprovalQuestion: spokenQuestion.full } : {}) } as const;
                    const shownApprovalRequest = spokenQuestion?.request ? { artifactId, request: spokenQuestion.request } : undefined;
                    waiting.set(artifactId, { actionId, input, target, once, answer, shownApprovalRequest, withdraw, decideLocal, decided(answer, stopSignal) {
                        if (decided?.answer === answer || stopSignal?.aborted) return false;
                        // An approval that still runs ends later, and only then is there something to tell.
                        const told = answer.then(result => result.ok && !isVoiceActionApprovalPending(result.result)
                            && readRecord(result.result).status !== 'approved', () => false);
                        decided = { answer, isTold: async () => await told && !stopSignal?.aborted };
                        return true;
                    } });
                    const lives = [subject, local ? stopSignal : undefined].filter(life => life !== undefined);
                    for (const life of lives) life.addEventListener('abort', endWith, { once: true });
                    host.signal.addEventListener('abort', endWithCall, { once: true });
                    forget = explanation => {
                        host.signal.removeEventListener('abort', endWithCall);
                        for (const life of lives) life.removeEventListener('abort', endWith);
                        waiting.delete(artifactId);
                        const card = cards.waiting.find(card => card.artifactId === artifactId);
                        if (!card) return;
                        const remaining = cards.waiting.filter(item => item !== card);
                        if (explanation === undefined) {
                            draw(remaining);
                            return;
                        }
                        const failedSend = {
                            cardKey: card.cardKey, explanation,
                            dismiss() {
                                if (cards.failedSend === failedSend) draw(cards.waiting, null);
                            },
                        };
                        draw(remaining, failedSend);
                    };
                    answered = true;
                    resolve(answer);
                    if (cardKey !== undefined && !host.signal.aborted) {
                        draw([...cards.waiting, { artifactId, actionId, scope, guidance, cardKey,
                            ...(local && decideLocal ? { local: { title: local.title, body: local.body,
                                decide: decision => fireAndForget(decideLocal(decision, false), { tag: 'Voice.approval.local' }) } } : {}) }],
                            cards.failedSend?.cardKey === cardKey ? null : cards.failedSend);
                        host.present();
                    }
                    return call.signal;
                };
                const detach = (explanation?: string) => {
                    signal?.removeEventListener('abort', endCall);
                    stopRetrying();
                    forget(explanation);
                };
                const settle = async (result: ActionExecuteResult) => {
                    const outcome = answered && result.ok ? readVoiceActionNestedFailure(actionId, result.result) ?? result : result;
                    const failure = answered && !host.signal.aborted && actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
                        ? readVoiceSendFailurePresentation(outcome) : null;
                    detach(failure?.notSent ? failure.explanation : undefined);
                    settleReply?.(result);
                    if (!answered) return resolve(result);
                    if (host.signal.aborted || (!result.ok && TAKEN_BACK.has(result.errorCode))) return;
                    const end = { actionId, input, result: outcome, continues: () => outcome.ok && !withdrawn && stops === stopsBefore };
                    if (onEnd) onEnd(end);
                    else if (!await decided?.isTold()) host.tell(end);
                };
                run({ signal: call.signal, ask, isWanted: () => !withdrawn && !call.signal.aborted,
                    onSessionReplyAwaited: address => {
                        // Once the tool has returned the card, only this Action can settle its wait.
                        if (!answered) onSessionReplyAwaited?.(address);
                        else if (!host.signal.aborted) settleReply ??= host.beginSessionReply(address);
                    },
                    onSending: () => { draw(cards.waiting.map(card => card.cardKey === cardKey ? { ...card, sending: true } : card)); } }).then(settle, error => {
                    if (answered) return settle({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' });
                    detach();
                    reject(error);
                });
            });
        },
    };
    return work;
}

/** Follows an Action past its own approval to what was done. The Machine that asked also replays it. */
export async function settleAskedAction(input: Readonly<{
    result: ActionExecuteResult;
    actionId: ActionId;
    requestId: string;
    /** The Account that asked, or only its Home: the Account signed in there. */
    scope: ServerAccountScope | Readonly<{ serverId: string; accountId?: undefined }>;
    ask: AskVoiceApproval;
    decisionLedger?: VoiceSpokenDecisionLedger;
    /** The person's answer is in, wherever it was given. What they approved can still run for a while. */
    onAnswered(): void;
    /** How the approved Action ended on the Machine that ran it, before anybody is told. */
    onSettled?(result: ActionExecuteResult, account: LazyActionAccountContext['accountOnlyLifetime']): ActionExecuteResult;
    /** What to ask aloud, when the person's spoken yes is enough for this request. */
    readSpokenQuestion?(artifactId: string, account: LazyActionAccountContext): Promise<SpokenApprovalQuestion>;
}>): Promise<ActionExecuteResult> {
    const { result, readSpokenQuestion } = input;
    const expected = input.scope.accountId === undefined ? undefined : input.scope;
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind !== 'approval_pending') return result;
    const account = await captureLazyActionAccountContext(input.scope.serverId, undefined, undefined, expected);
    const scope = expected ?? account.accountLifetime.scope;
    try {
        const question: SpokenApprovalQuestion | undefined = await readSpokenQuestion?.(outcome.artifactId, account)
            .catch(() => ({ full: t('voiceSurface.approvalDetailsOnScreen'), short: null }));
        const signal = input.ask(outcome.artifactId, scope, question);
        if (question?.request) {
            input.decisionLedger?.recordRequestObserved(`approval:${outcome.artifactId}`, {
                shownApprovalRequest: { artifactId: outcome.artifactId, request: question.request },
            });
        }
        const settled = await waitForDeferredActionResult({ result, actionId: input.actionId, requestId: input.requestId,
            lifetime: account.accountLifetime, signal: signal || undefined,
            async fetchArtifact(id, reading) {
                const artifact = await account.fetchArtifact(id, { signal: reading, prepareRecipientKeys: false });
                if (typeof artifact?.body === 'string'
                    && approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body)?.request.status !== 'open') input.onAnswered();
                return artifact;
            },
        });
        return input.onSettled?.(settled, account.accountOnlyLifetime) ?? settled;
    } finally {
        account.dispose();
    }
}
