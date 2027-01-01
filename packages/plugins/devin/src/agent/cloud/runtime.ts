import { createHash } from 'node:crypto';

import { isPluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import {
    buildAgentProviderLimitDiagnostic,
    buildAgentResumeStateMissingDiagnostic,
    createCloudTurnRuntime,
    describeCloudInputCustodyUnknown,
    publishAgentSessionInputCustody,
    type AgentRuntime,
    type AgentRuntimeFactory,
    type AgentSessionRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { createDevinRestSessionClient, DEVIN_REST_ORIGIN } from './rest.js';
import {
    buildDevinCloudDescriptor, DEVIN_CLOUD_CREDENTIAL_PURPOSE, DEVIN_REST_PURPOSE,
    readDevinCloudDescriptor, readDevinCloudEnvironment,
} from './selection.js';

type RestSession = Awaited<ReturnType<ReturnType<typeof createDevinRestSessionClient>['read']>>;
type MessageHistory = Awaited<ReturnType<ReturnType<typeof createDevinRestSessionClient>['readMessages']>>;
type TurnEnd = Parameters<typeof describeTurnEnd>[1];
type ReplyPhase = 'before' | 'ours' | 'later-prompt' | 'later-reply';

type TurnPrompt = {
    /** The last event before the POST and Devin's cursor directly after it, when supplied. */
    afterEventId: string | null;
    afterCursor: string | null;
    /** The input boundary at the cursor already scanned. */
    scanned?: { cursor: string; phase: ReplyPhase };
};

type ActiveTurn = {
    id: string;
    submittedAt: number;
    /** A reply to this prompt was seen on this or an earlier read. */
    replied: boolean;
    /**
     * Devin's receipt for a follow-up. A terminal state or input wait that agrees with it may still be the previous turn's.
     * Null for a Session's first prompt, and once Devin has shown anything of this turn.
     */
    endedBefore: Pick<RestSession, 'status' | 'statusDetail'> | null;
    /** Timestamp-only IDs from earlier versions lack a prompt boundary. */
    prompt?: TurnPrompt;
    /** The pool member that sent this prompt. */
    sentBy: string | null;
    /** Devin may still show the used-up limit of the key before this one. */
    staleKeyLimit: boolean;
    end?: TurnEnd;
    /** Devin accepted Stop, so a subsequent pause ends this turn. */
    stopAccepted?: boolean;
};

/** Devin's reasons for pausing a Session that no message can lift. Only the first belongs to one key; the others hold for its organization. */
const KEY_USED_UP = 'user_usage_limit_exceeded';
const USED_UP = new Set([KEY_USED_UP, 'usage_limit_exceeded', 'out_of_credits', 'out_of_quota', 'no_quota_allocation', 'payment_declined',
    'org_usage_limit_exceeded', 'total_session_limit_exceeded', 'contract_expired']);

function formatAgentTurnId({ submittedAt, endedBefore, prompt, sentBy, staleKeyLimit }: ActiveTurn): string {
    return [submittedAt, endedBefore?.status ?? '', endedBefore?.statusDetail ?? '',
        encodeURIComponent(JSON.stringify([prompt?.afterEventId ?? null, sentBy, staleKeyLimit]))].join(':');
}

/** Earlier versions saved the time, optionally followed by the POST status and detail. */
function parseAgentTurnId(agentTurnId: string): Omit<ActiveTurn, 'id' | 'replied'> {
    const [submittedAt, status, statusDetail, boundary] = agentTurnId.split(':');
    const state = { submittedAt: Number(submittedAt), endedBefore: status ? { status, statusDetail: statusDetail || null } : null };
    if (boundary) {
        try {
            const fields: unknown = JSON.parse(decodeURIComponent(boundary));
            if (Array.isArray(fields)) {
                const [event, account, stale] = fields;
                return { ...state, prompt: { afterEventId: typeof event === 'string' ? event : null, afterCursor: null },
                    sentBy: typeof account === 'string' ? account : null, staleKeyLimit: stale === true };
            }
        } catch { /* Older IDs still have the timestamp prefix. */ }
    }
    return { ...state, sentBy: null, staleKeyLimit: false };
}

function readTurnReplies(active: ActiveTurn, history: MessageHistory, after: string | null): { replyIds: Set<string>; phase: ReplyPhase } {
    const replyIds = new Set<string>();
    const { prompt } = active;
    if (!prompt) {
        active.replied ||= history.messages.some(message => message.source === 'devin' && message.createdAt >= active.submittedAt);
        return { replyIds, phase: 'before' };
    }

    const scanned = after !== null && after === prompt.scanned?.cursor ? prompt.scanned : undefined;
    let phase = scanned?.phase ?? 'before';
    const afterBoundary = scanned || (after !== null && after === prompt.afterCursor) || prompt.afterEventId === null;
    const start = afterBoundary ? 0 : history.messages.findIndex(message => message.eventId === prompt.afterEventId) + 1;
    if (!afterBoundary && start === 0) return { replyIds, phase };
    for (let index = start; index < history.messages.length; index += 1) {
        const message = history.messages[index]!;
        if (message.source === 'user') {
            if (phase === 'ours') phase = 'later-prompt';
            else if (phase === 'before' && message.throughApi) phase = 'ours';
        } else if (phase === 'ours') {
            replyIds.add(message.eventId);
        } else if (phase === 'later-prompt') {
            phase = 'later-reply';
        }
        // Devin lists a message only after it has woken for it (seen 2026-12-26), so a limit it shows now isn't the old key's.
        if (phase !== 'before') active.staleKeyLimit = false;
    }
    active.replied ||= replyIds.size > 0;
    if (history.tailCursor) prompt.scanned = { cursor: history.tailCursor, phase };
    return { replyIds, phase };
}

const issue = (code: string, message: string): PluginDiagnosticData => ({ code, message, severity: 'error' });
/** The HTTP status of Devin's own answer. */
const readVendorStatus = (error: unknown): number | null => {
    const status = isPluginError(error) ? (error.data.details as { status?: unknown } | undefined)?.status : undefined;
    return typeof status === 'number' ? status : null;
};
const providerFailure = (error: unknown) => isPluginError(error)
    ? issue(error.code, error.message)
    : issue('devin_cloud_observation_unavailable', 'Devin Cloud could not be reached.');

const describePause = (reason: string | null) => `Devin paused this Session${reason ? `: ${reason.replaceAll('_', ' ')}` : ''}.`;

function readSessionState(session: RestSession) {
    switch (session.statusDetail) {
        case 'waiting_for_approval':
            return { kind: 'action-needed', message: 'Devin is waiting for approval. Open Devin to respond.' } as const;
        case 'waiting_for_user':
            return { kind: 'waiting', message: 'Devin is waiting for input. Open Devin to respond.' } as const;
    }
    if (session.statusDetail && USED_UP.has(session.statusDetail)) {
        return { kind: 'terminal', outcome: 'used-up', reason: session.statusDetail } as const;
    }
    if (session.status === 'error' || session.statusDetail === 'error') return { kind: 'terminal', outcome: 'failed' } as const;
    if (session.status === 'suspended') {
        return { kind: 'terminal', outcome: 'paused', reason: session.statusDetail, message: describePause(session.statusDetail) } as const;
    }
    if (session.status === 'exit' || session.statusDetail === 'finished') return { kind: 'terminal', outcome: 'complete' } as const;
    return { kind: 'pending' } as const;
}

function describeTurnEnd(turnId: string, end: Readonly<{ outcome: 'failed' | 'complete' | 'stopped' } | { outcome: 'used-up'; reason: string } | { outcome: 'paused' | 'without-answer'; message: string }>) {
    if (end.outcome === 'used-up') return {
        kind: 'turn-failed', turnId,
        diagnostic: buildAgentProviderLimitDiagnostic({ limitCategory: 'usage_limit', quotaScope: end.reason === KEY_USED_UP ? 'account' : 'unknown',
            message: describePause(end.reason) }),
    } as const;
    if (end.outcome === 'stopped') return { kind: 'turn-cancelled', cause: 'user', turnId } as const;
    if (end.outcome === 'paused') return { kind: 'turn-failed', turnId, diagnostic: issue('devin_session_paused', end.message) } as const;
    if (end.outcome === 'without-answer') return { kind: 'turn-failed', turnId, diagnostic: issue('devin_cloud_turn_without_answer', end.message) } as const;
    return end.outcome === 'failed' ? {
        kind: 'turn-failed', turnId,
        diagnostic: issue('provider_request_rejected', 'Devin reported an error. Open Devin to see the Session status.'),
    } as const : { kind: 'turn-complete', turnId } as const;
}

export const createDevinCloudRuntime: AgentRuntimeFactory = () => ({
    sessions: {
        cloudCredentialPurpose: DEVIN_CLOUD_CREDENTIAL_PURPOSE,
        resolveCloudSourceDescriptor(selection) {
            if (selection.kind !== 'environment') return null;
            const environment = readDevinCloudEnvironment(selection.selection);
            return environment ? buildDevinCloudDescriptor(environment) : null;
        },
        async resolveTerminalPresentation(selection) {
            return { kind: 'none', runtimeDescriptorV1: selection.runtimeDescriptorV1, compaction: null };
        },
        async open(request, context): Promise<AgentSessionRuntime> {
            const environment = readDevinCloudDescriptor(request.runtimeDescriptorV1);
            if (!environment || request.kind === 'fork') {
                throw new PluginError({ code: 'devin_cloud_environment_required', message: 'Choose a Devin organization and repository.' });
            }
            const turn = createCloudTurnRuntime(request, context.signal);
            const named = request.connectedAccounts?.find(selection => selection.purpose === DEVIN_REST_PURPOSE)?.account;
            const organizationId = environment.organizationId;
            async function acquireHeaders(signal: AbortSignal) {
                // The request names no account for a pool, whose current key can change between turns.
                const account = named ?? (await context.services.connectedAccounts.getBinding(DEVIN_REST_PURPOSE, { signal }))?.account;
                if (!account) throw new PluginError({ code: 'credential_unavailable',
                    message: 'Connect a Devin Cloud service-user key for this Session.', effectAttempted: false });
                const material = await context.services.connectedAccounts.materialize(DEVIN_REST_PURPOSE, {
                    kind: 'httpHeaders', origin: DEVIN_REST_ORIGIN, headerNames: ['authorization'],
                }, { expectedAccount: account, signal });
                if (material.kind !== 'httpHeaders' || !material.headers.authorization) {
                    throw new PluginError({ code: 'credential_unavailable', message: 'The admitted Devin Cloud credential is unavailable.', effectAttempted: false });
                }
                if (material.facts?.organizationId !== organizationId) {
                    throw new PluginError({ code: 'devin_cloud_organization_mismatch', message: 'The selected Devin Cloud key belongs to a different organization.', effectAttempted: false });
                }
                return { headers: material.headers, account };
            }
            await acquireHeaders(context.signal);

            // The Open check leaves no credential in the long-lived Session.
            async function clientForEffect(signal: AbortSignal) {
                const { headers, account } = await acquireHeaders(signal);
                return { client: createDevinRestSessionClient({ orgId: organizationId, http: context.services.http, headers }), account };
            }
            async function leaveRefusedKey(error: unknown, account: ConnectedAccountRef | undefined, signal: AbortSignal, whileReading?: true) {
                return !named && account !== undefined && readVendorStatus(error) === 401 && await turn.leaveRefusedAccount(context,
                    { purpose: DEVIN_REST_PURPOSE, account, refusal: { kind: 'auth_expired' }, ...(whileReading ? { whileReading } : {}) }, signal);
            }
            async function leaveUsedUpKey(ended: ActiveTurn, end: TurnEnd, account: ConnectedAccountRef, signal: AbortSignal) {
                if (end.outcome !== 'used-up' || end.reason !== KEY_USED_UP || ended.sentBy !== account.accountId) return;
                lastKeyLimit = account.accountId;
                await turn.leaveRefusedAccount(context, { purpose: DEVIN_REST_PURPOSE, account, refusal: { kind: 'usage_limit' } }, signal);
            }
            const { emit } = turn;
            const { explicitTurnCancellationSupported: _, ...runtime } = turn.runtime;
            let providerSessionId = request.kind === 'resume' ? request.providerSessionId : null;
            let activeTurn: ActiveTurn | null = null;
            let lastKeyLimit: string | null = null;
            let transcriptTail: { cursor: string; eventId: string | null } | null = null;

            function rememberTranscriptTail(after: string | null, history: MessageHistory) {
                if (history.tailCursor && (after === null || after === transcriptTail?.cursor)) {
                    transcriptTail = { cursor: history.tailCursor, eventId: history.messages.at(-1)?.eventId ?? (after === null ? null : transcriptTail?.eventId ?? null) };
                }
            }

            return {
                runtimeDescriptorV1: buildDevinCloudDescriptor(environment),
                ...runtime,
                // Devin's own polling example: docs.devin.ai/api-reference/common-flows, step 4.
                cloudTranscriptReadingIntervalMs: 10_000,
                async send(input, options) {
                    const signal = turn.signalFor(options?.signal);
                    const reject = (diagnostic: PluginDiagnosticData) => turn.reject(input, diagnostic);
                    const refusal = turn.readTurnRefusal(input, signal,
                        issue('provider_request_rejected', 'Devin Cloud requires a text message in the admitted Session.'));
                    if (refusal) return reject(refusal);
                    let account: ConnectedAccountRef | undefined;
                    let sending = false;
                    try {
                        const effect = await clientForEffect(signal);
                        const { client } = effect;
                        account = effect.account;
                        const followsUp = providerSessionId !== null;
                        let prompt: TurnPrompt = { afterEventId: null, afterCursor: null };
                        if (providerSessionId) {
                            // POST returns a Session, with no message receipt. Record the end of
                            // Devin's existing conversation before the follow-up can appear.
                            const tail = transcriptTail;
                            const before = await client.readMessages(providerSessionId, tail?.cursor ?? null, signal);
                            prompt = { afterEventId: before.messages.at(-1)?.eventId ?? tail?.eventId ?? null, afterCursor: before.tailCursor };
                            rememberTranscriptTail(tail?.cursor ?? null, before);
                        }
                        const submittedAt = Math.floor(Date.now() / 1000);
                        sending = true;
                        const session = providerSessionId
                            ? await client.send(providerSessionId, input.input.text, signal)
                            : await client.start({ text: input.input.text, repo: environment.repo }, signal);
                        if (!providerSessionId) {
                            providerSessionId = session.sessionId;
                            emit({ kind: 'provider-session-id', providerSessionId });
                        }
                        const state = readSessionState(session);
                        // The POST has no individual vendor message receipt. A Session that had
                        // already failed or exited doesn't tell whether it took this message.
                        if (followsUp && (session.status === 'error' || session.status === 'exit')) {
                            activeTurn = null;
                            publishAgentSessionInputCustody(input, { kind: 'unknown',
                                diagnostic: issue('custody_unknown', 'Check Devin before sending this message again.') }, emit);
                            return { status: 'admitted' };
                        }
                        publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
                        const id = input.delivery.turnId;
                        activeTurn = {
                            id, submittedAt, replied: false, prompt,
                            endedBefore: followsUp ? { status: session.status, statusDetail: session.statusDetail } : null,
                            sentBy: named ? null : account.accountId,
                            staleKeyLimit: session.status === 'suspended' && lastKeyLimit !== null && lastKeyLimit !== account.accountId,
                        };
                        emit({ kind: 'turn-start', startedBy: 'host', turnId: id, agentTurnId: formatAgentTurnId(activeTurn) });
                        // A new Session has only this prompt, so its end is this turn's end.
                        if (!followsUp && state.kind === 'terminal' && !(state.outcome === 'paused' && state.reason === null)) {
                            activeTurn.end = state;
                            // Publish a successful end through the reader so the host saves the reply first.
                            if (state.outcome !== 'complete') {
                                await leaveUsedUpKey(activeTurn, state, account, signal);
                                emit(describeTurnEnd(id, state));
                            }
                        }
                    } catch (error) {
                        const unsent = turn.readUnsentPrompt(error);
                        if (unsent) return reject(unsent);
                        const refusal = sending ? turn.readPromptHttpRefusal(error) : undefined;
                        if (refusal) return reject(refusal);
                        const missingTask = providerSessionId !== null ? turn.readMissingTaskForPrompt(error) : undefined;
                        if (missingTask) return reject(missingTask);
                        const status = readVendorStatus(error);
                        if (!sending || (isPluginError(error) && (error.data.effectAttempted === false
                            || (status !== null && status >= 400 && status < 500 && status !== 408)))) {
                            await leaveRefusedKey(error, account, signal);
                            return reject(!named && providerSessionId !== null && isPluginError(error) && error.code === 'devin_cloud_organization_mismatch'
                                ? buildAgentResumeStateMissingDiagnostic({ providerErrorCode: error.code,
                                    message: "The pool's current key belongs to another Devin organization, which can't open this Session. Start a new Session to go on." })
                                : providerFailure(error));
                        }
                        publishAgentSessionInputCustody(input, {
                            kind: 'unknown',
                            diagnostic: describeCloudInputCustodyUnknown(
                                issue('custody_unknown', 'Check Devin before sending this message again.'),
                                providerSessionId !== null, 'Devin'),
                        }, emit);
                    }
                    return { status: 'admitted' };
                },
                async cancel({ turnId, reason }, options) {
                    if (reason !== 'user') return { status: 'unsupported' };
                    const stopped = activeTurn;
                    if (!stopped || stopped.id !== turnId || !providerSessionId) return { status: 'notRunning' };
                    if (stopped.end?.outcome === 'complete') {
                        // The observer commits the completed turn after it can read the reply.
                        return { status: 'requested', turnId, outcomeReportedByRuntime: true };
                    }
                    if (stopped.end) return { status: 'notRunning' };
                    const signal = turn.signalFor(options?.signal);
                    let account: ConnectedAccountRef | undefined;
                    try {
                        const effect = await clientForEffect(signal);
                        account = effect.account;
                        const session = await effect.client.sleep(providerSessionId, signal);
                        stopped.stopAccepted = true;
                        stopped.endedBefore = null;
                        // Otherwise the next reading that finds Devin paused ends the turn.
                        if (session.status === 'suspended' && stopped === activeTurn && !stopped.end) {
                            activeTurn = null;
                            emit(describeTurnEnd(turnId, { outcome: 'stopped' }));
                        }
                        return { status: 'requested', turnId, providerStopAccepted: true };
                    } catch (error) {
                        await leaveRefusedKey(error, account, signal);
                        if (stopped !== activeTurn || stopped.end) return { status: 'requested', turnId };
                        const diagnostic = isPluginError(error) ? {
                            ...issue(error.code, error.message), details: error.details,
                        } : issue('outcome_unknown', 'Devin did not confirm the Stop. Open Devin to check this turn.');
                        return { status: 'unavailable', diagnostic };
                    }
                },
                takeUpCloudTurn({ turnId, agentTurnId, providerStopAccepted }) {
                    activeTurn = { id: turnId, ...parseAgentTurnId(agentTurnId), replied: false,
                        ...(providerStopAccepted ? { stopAccepted: true, endedBefore: null } : {}) };
                    emit({ kind: 'turn-start', startedBy: 'provider', turnId, agentTurnId });
                },
                async readCloudTranscript({ after, signal: demand }) {
                    if (!providerSessionId) return { status: 'replay', events: [], nextCursor: after };
                    const sessionId = providerSessionId;
                    const observedTurn = activeTurn;
                    const signal = turn.signalFor(demand);
                    let account: ConnectedAccountRef | undefined;
                    try {
                        const effect = await clientForEffect(signal);
                        const { client } = effect;
                        account = effect.account;
                        const [session, history] = await Promise.all([
                            client.read(sessionId, signal),
                            client.readMessages(sessionId, after, signal),
                        ]);
                        turn.readingAnswered();
                        rememberTranscriptTail(after, history);
                        // readMessages drains the vendor pages before the reply window is classified.
                        const replies = observedTurn && observedTurn === activeTurn ? readTurnReplies(observedTurn, history, after) : null;
                        const observed = readSessionState(session);
                        const keyLimit = observed.kind === 'terminal' && observed.outcome === 'used-up' && observed.reason === KEY_USED_UP;
                        if (observedTurn?.staleKeyLimit && (observedTurn.replied || (!keyLimit && (session.status === 'running' || session.statusDetail !== null)))) {
                            observedTurn.staleKeyLimit = false;
                            lastKeyLimit = null;
                        }
                        if (observedTurn?.endedBefore) {
                            // Devin documents the detail only for reads, so without one in the receipt its status decides.
                            const { status, statusDetail } = observedTurn.endedBefore;
                            const sameInputWait = observed.kind === 'waiting'
                                && (statusDetail === null || session.statusDetail === statusDetail);
                            if (observedTurn.replied || replies?.phase === 'later-reply' || (observed.kind !== 'terminal' && !sameInputWait) || session.status !== status
                                || (statusDetail !== null && session.statusDetail !== statusDetail)) observedTurn.endedBefore = null;
                        }
                        const paused = observed.kind === 'terminal' && observed.outcome === 'paused' ? observed : null;
                        // An idle Devin falls asleep by itself, also when it answered before anybody looked.
                        const idle = observed.kind === 'waiting' || paused?.reason === 'inactivity';
                        const answered = idle && observedTurn?.replied === true;
                        const usedUp = observed.kind === 'terminal' && observed.outcome === 'used-up';
                        const state = (keyLimit && observedTurn?.staleKeyLimit) || (!usedUp && observedTurn?.endedBefore) ? { kind: 'pending' } as const
                            : observedTurn?.stopAccepted && paused ? { kind: 'terminal', outcome: 'stopped' } as const
                            : answered ? { kind: 'terminal', outcome: 'complete' } as const
                            : idle && replies?.phase === 'later-reply' ? {
                                kind: 'terminal', outcome: 'without-answer', message: 'Devin ended this turn without an answer. Open Devin to see why.',
                            } as const
                            : idle && replies?.phase === 'later-prompt' ? { kind: 'pending' } as const
                            : observed;
                        const end = observedTurn && observedTurn === activeTurn ? observedTurn.end ?? (state.kind === 'terminal' ? state : null) : null;
                        const resultMessages: Array<{ text: string; turnId?: string }> = [];
                        if (state.kind === 'waiting' || state.kind === 'action-needed'
                            || (state.kind === 'terminal' && state.outcome === 'paused' && end)) {
                            resultMessages.push({ text: state.message });
                        }
                        if (state.kind !== 'pending') {
                            const pullRequestUrls = [...new Set(session.pullRequests.map(({ url }) => url))].sort();
                            resultMessages.push(...pullRequestUrls.map(url => ({
                                text: `<${url}>`, turnId: observedTurn?.id,
                            })));
                        }
                        const emittedAtMs = session.updatedAt === null ? Date.now() : Math.trunc(session.updatedAt * 1000);
                        // Happier sends through the API and already holds what it sent, also from before this runtime opened.
                        const events = [...history.messages.filter(message => message.source === 'devin' || !message.throughApi).map(message => ({
                            ...turn.stamp({
                                kind: 'transcript-message-committed',
                                messageId: message.eventId, text: message.text,
                                role: message.source === 'devin' ? 'assistant' : 'user',
                                ...(observedTurn && replies?.replyIds.has(message.eventId) ? { turnId: observedTurn.id } : {}),
                            }),
                            emittedAtMs: Math.trunc(message.createdAt * 1000),
                        })),
                        ...resultMessages.map(({ text, turnId }) => ({
                            ...turn.stamp({
                                kind: 'transcript-message-committed',
                                messageId: `devin-result:${createHash('sha256').update(text).digest('hex')}`,
                                role: 'assistant', text, ...(turnId ? { turnId } : {}),
                            }),
                            emittedAtMs,
                        }))];
                        if (end && observedTurn && !observedTurn.end) {
                            observedTurn.end = end;
                            await leaveUsedUpKey(observedTurn, end, account, signal);
                        }
                        const terminalTurn = end && observedTurn ? {
                            ...turn.stamp(describeTurnEnd(observedTurn.id, end)),
                            emittedAtMs,
                        } : null;
                        return {
                            status: 'replay',
                            events,
                            nextCursor: history.nextCursor,
                            ...(terminalTurn ? { terminalTurn } : {}),
                        };
                    } catch (error) {
                        const left = await leaveRefusedKey(error, account, signal, true);
                        // A successful vendor end still needs a history read before the host can settle the turn.
                        return turn.readingFailed(error, left
                            ? issue('connected_account_refused', 'Devin declined this key. The next reading uses the current key of the pool.')
                            : providerFailure(error), observedTurn && observedTurn === activeTurn
                                && (!observedTurn.end || observedTurn.end.outcome === 'complete') ? {
                                turnId: observedTurn.id,
                                finish: () => { activeTurn = null; },
                            } : undefined, signal);
                    }
                },
            };
        },
    },
} satisfies AgentRuntime);
