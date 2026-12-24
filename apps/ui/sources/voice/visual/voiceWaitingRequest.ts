import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { VoiceApprovalGuidance } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type VoiceWaitingRequest = Readonly<{ artifactId: string; actionId: ActionId; scope: ServerAccountScope }>;

/** Reports the approval an Action asked for. */
export type AskVoiceApproval = (artifactId: string, scope: ServerAccountScope) => void;

export type VoiceRequestEnd = Readonly<{ actionId: ActionId; input: unknown; result: ActionExecuteResult;
    /** The person said yes and has not stopped the work since, so Voice goes on with what they asked for. */
    continues(): boolean }>;

type VoiceRequest = Readonly<{
    actionId: ActionId;
    input: unknown;
    /** The open tool call. It ends with its answer, so it only matters until then. */
    signal?: AbortSignal;
    /** The person stopped the reply this call belongs to. */
    stopSignal?: AbortSignal;
    /** What the request speaks of, such as the share: once that is gone, nobody can approve it any more. */
    subject: AbortSignal;
    /** Draws the request on the Voice card, where it replaces an earlier one with the same key. A step that is drawn with its work has none. */
    cardKey?: string;
    run(asking: Readonly<{ signal: AbortSignal; ask: AskVoiceApproval; isWanted(): boolean }>): Promise<ActionExecuteResult>;
}>;

export type VoiceWaitingRequests = Readonly<{
    /** What the Voice card draws. */
    read(): readonly VoiceWaitingRequest[];
    subscribe(listener: () => void): () => void;
    isWaiting(artifactId: unknown): boolean;
    /** Takes back one request, or, when the person stops the work, all of them. One that was already approved still ends as it does. */
    withdraw(artifactId?: string): void;
    /** Runs an Action that may ask the person first. */
    follow(request: VoiceRequest): Promise<ActionExecuteResult & Readonly<{ voiceApprovalGuidance?: VoiceApprovalGuidance }>>;
}>;

const TAKEN_BACK: ReadonlySet<string> = new Set(['approval_canceled', 'cancelled', 'tool_cancelled']);

/**
 * The requests of one call that wait for the person's own tap. An Action that asks answers its tool call at once with
 * the open request, so the person can go on talking; how it ended is told once, when it ended. Every request lives
 * with the call and with what it speaks of.
 */
export function createVoiceWaitingRequests(host: Readonly<{
    signal: AbortSignal;
    /** Bring the Voice card in front of the person. */
    present(): void;
    tell(end: VoiceRequestEnd): void;
}>): VoiceWaitingRequests {
    const listeners = new Set<() => void>();
    const waiting = new Map<string, () => void>();
    let stops = 0;
    let cards: readonly (VoiceWaitingRequest & Readonly<{ key: string }>)[] = [];
    const draw = (next: typeof cards) => {
        cards = next;
        for (const listener of [...listeners]) listener();
    };
    const work: VoiceWaitingRequests = {
        read: () => cards,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        isWaiting: artifactId => typeof artifactId === 'string' && waiting.has(artifactId),
        withdraw(artifactId) {
            if (artifactId === undefined) stops++;
            for (const [id, withdraw] of [...waiting]) if (artifactId === undefined || id === artifactId) withdraw();
        },
        follow({ actionId, input, signal, stopSignal, subject, cardKey, run }) {
            const call = new AbortController();
            const endCall = () => call.abort();
            if (signal?.aborted) endCall();
            else signal?.addEventListener('abort', endCall, { once: true });
            const stopsBefore = stops;
            let answered = false;
            let withdrawn = false;
            /** Ends the request here: off the card, and nothing left that would take it back. */
            let forget = () => {};
            let stopRetrying = () => {};
            const isGone = () => call.signal.aborted || !!stopSignal?.aborted || subject.aborted || host.signal.aborted;
            return new Promise((resolve, reject) => {
                const ask: AskVoiceApproval = (artifactId, scope) => {
                    const withdraw = () => {
                        if (withdrawn) return;
                        withdrawn = true;
                        forget();
                        const cancel = async () => {
                            const result = await createFrontDoorActionExecute()('approval.request.decide', { artifactId, decision: 'cancel' }, {
                                surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
                            });
                            if (result.ok) stopRetrying();
                        };
                        // A Home that is away, which can be why the call ended, hears it when it is back.
                        stopRetrying = subscribeHomeAccountChange(event => {
                            if (event.source === 'connected') fireAndForget(cancel(), { tag: 'Voice.approval.withdraw' });
                        }, { serverIds: [scope.serverId], reconnect: 'refresh' });
                        fireAndForget(cancel(), { tag: 'Voice.approval.withdraw' });
                    };
                    // Nobody waits for it any more: this tool call still hears how it ends.
                    if (isGone()) return withdraw();
                    signal?.removeEventListener('abort', endCall);
                    if (cardKey !== undefined) for (const card of cards) if (card.key === cardKey) waiting.get(card.artifactId)?.();
                    waiting.set(artifactId, withdraw);
                    const lives = [subject, host.signal];
                    for (const life of lives) life.addEventListener('abort', withdraw, { once: true });
                    forget = () => {
                        for (const life of lives) life.removeEventListener('abort', withdraw);
                        waiting.delete(artifactId);
                        if (cards.some(card => card.artifactId === artifactId)) draw(cards.filter(card => card.artifactId !== artifactId));
                    };
                    answered = true;
                    resolve({ ok: true, result: { kind: 'approval_request_created', artifactId, actionId }, voiceApprovalGuidance: 'tap_required' });
                    if (cardKey !== undefined) {
                        draw([...cards, { artifactId, actionId, scope, key: cardKey }]);
                        host.present();
                    }
                };
                const settle = (result: ActionExecuteResult) => {
                    if (!answered) return resolve(result);
                    if (host.signal.aborted || (!result.ok && TAKEN_BACK.has(result.errorCode))) return;
                    host.tell({ actionId, input, result, continues: () => result.ok && !withdrawn && stops === stopsBefore });
                };
                run({ signal: call.signal, ask, isWanted: () => !withdrawn && !call.signal.aborted }).finally(() => {
                    signal?.removeEventListener('abort', endCall);
                    stopRetrying();
                    forget();
                }).then(settle, error => answered
                    ? settle({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' }) : reject(error));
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
    scope: ServerAccountScope;
    ask: AskVoiceApproval;
}>): Promise<ActionExecuteResult> {
    const { result, scope } = input;
    const outcome = classifyHomeActionOutcome(result);
    if (outcome.kind !== 'approval_pending') return result;
    // Without a signal: a tap can still win from the withdrawal, and what it did must be found.
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        input.ask(outcome.artifactId, scope);
        return await waitForDeferredActionResult({ result, actionId: input.actionId, requestId: input.requestId,
            lifetime: account.accountLifetime,
            fetchArtifact: (id, reading) => account.fetchArtifact(id, { signal: reading, prepareRecipientKeys: false }),
        });
    } finally {
        account.dispose();
    }
}
