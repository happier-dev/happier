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

type ActiveTurn = {
    id: string;
    submittedAt: number;
    /** Devin has said something since this prompt, so its wait for the person ends the turn. */
    replied: boolean;
    /**
     * Devin's receipt for a follow-up. A finished or paused state that agrees with it may still be the previous turn's.
     * Null for a Session's first prompt, and once Devin has shown anything of this turn.
     */
    endedBefore: Pick<RestSession, 'status' | 'statusDetail'> | null;
    /** The pool's account that sent this prompt, until the pool has heard that it is used up. */
    sentBy: ConnectedAccountRef | null;
    /** The person asked to stop, so a pause is their Stop. */
    stopAsked?: boolean;
};

/** Devin's reasons for pausing a Session that no message can lift. Only the first belongs to one key; the others hold for its organization. */
const KEY_USED_UP = 'user_usage_limit_exceeded';
const USED_UP = new Set([KEY_USED_UP, 'usage_limit_exceeded', 'out_of_credits', 'out_of_quota', 'no_quota_allocation', 'payment_declined',
    'org_usage_limit_exceeded', 'total_session_limit_exceeded', 'contract_expired']);

/** Devin names no turn, so a later runtime goes on from when the prompt was sent and, for a follow-up, what Devin's receipt said. */
function formatAgentTurnId({ submittedAt, endedBefore }: Pick<ActiveTurn, 'submittedAt' | 'endedBefore'>): string {
    return [submittedAt, ...(endedBefore ? [endedBefore.status, endedBefore.statusDetail ?? ''] : [])].join(':');
}

/** Earlier versions saved only the time. */
function parseAgentTurnId(agentTurnId: string): Pick<ActiveTurn, 'submittedAt' | 'endedBefore'> {
    const [submittedAt, status, statusDetail] = agentTurnId.split(':');
    return { submittedAt: Number(submittedAt), endedBefore: status ? { status, statusDetail: statusDetail || null } : null };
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

function renderVendorResult(session: RestSession, organizationId: string, state: ReturnType<typeof readSessionState> | Readonly<{ kind: 'terminal'; outcome: 'stopped' }>): string {
    const status = (session.statusDetail ?? session.status).replace(/[^a-z_]/gi, '');
    const pullRequests = [...new Set(session.pullRequests.map(({ url }) => url))].sort();
    const provenance = `${encodeURIComponent(organizationId)} / ${encodeURIComponent(session.sessionId)}`;
    return [
        ...('message' in state ? [state.message] : []),
        `Devin reported ${status || 'an unknown status'} for ${provenance}.`,
        `${session.acusConsumed} ACUs consumed, as reported by Devin.`,
        ...pullRequests.map(url => `Pull request <${url}>`),
    ].join('\n\n');
}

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

function describeTurnEnd(turnId: string, end: Readonly<{ outcome: 'failed' | 'complete' | 'stopped' } | { outcome: 'used-up'; reason: string } | { outcome: 'paused'; message: string }>) {
    if (end.outcome === 'used-up') return {
        kind: 'turn-failed', turnId,
        diagnostic: buildAgentProviderLimitDiagnostic({ limitCategory: 'usage_limit', quotaScope: end.reason === KEY_USED_UP ? 'account' : 'unknown',
            message: describePause(end.reason) }),
    } as const;
    if (end.outcome === 'stopped') return { kind: 'turn-cancelled', cause: 'user', turnId } as const;
    if (end.outcome === 'paused') return { kind: 'turn-failed', turnId, diagnostic: issue('devin_session_paused', end.message) } as const;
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
            async function leaveUsedUpKey(ended: ActiveTurn, end: Parameters<typeof describeTurnEnd>[1], signal: AbortSignal) {
                const account = ended.sentBy;
                if (end.outcome !== 'used-up' || end.reason !== KEY_USED_UP || !account) return;
                ended.sentBy = null;
                await turn.leaveRefusedAccount(context, { purpose: DEVIN_REST_PURPOSE, account, refusal: { kind: 'usage_limit' } }, signal);
            }
            const { emit } = turn;
            const { explicitTurnCancellationSupported: _, ...runtime } = turn.runtime;
            let providerSessionId = request.kind === 'resume' ? request.providerSessionId : null;
            let activeTurn: ActiveTurn | null = null;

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
                    try {
                        const effect = await clientForEffect(signal);
                        const { client } = effect;
                        account = effect.account;
                        const submittedAt = Math.floor(Date.now() / 1000);
                        const followsUp = providerSessionId !== null;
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
                            id, submittedAt, replied: false,
                            endedBefore: followsUp ? { status: session.status, statusDetail: session.statusDetail } : null,
                            sentBy: named ? null : account,
                        };
                        emit({ kind: 'turn-start', startedBy: 'host', turnId: id, agentTurnId: formatAgentTurnId(activeTurn) });
                        // A new Session has only this prompt, so its end is this turn's end.
                        if (!followsUp && state.kind === 'terminal') {
                            await leaveUsedUpKey(activeTurn, state, signal);
                            emit(describeTurnEnd(id, state));
                        }
                    } catch (error) {
                        const unsent = turn.readUnsentPrompt(error);
                        if (unsent) return reject(unsent);
                        const status = readVendorStatus(error);
                        if (isPluginError(error) && (error.data.effectAttempted === false
                            || (status !== null && status >= 400 && status < 500 && status !== 408))) {
                            await leaveRefusedKey(error, account, signal);
                            return reject(!named && providerSessionId !== null && error.code === 'devin_cloud_organization_mismatch'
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
                    const signal = turn.signalFor(options?.signal);
                    try {
                        const { client } = await clientForEffect(signal);
                        const session = await client.sleep(providerSessionId, signal);
                        stopped.stopAsked = true;
                        stopped.endedBefore = null;
                        // Otherwise the next reading that finds Devin paused ends the turn.
                        if (session.status === 'suspended' && stopped === activeTurn) {
                            activeTurn = null;
                            emit(describeTurnEnd(turnId, { outcome: 'stopped' }));
                        }
                    } catch {
                        // Closing the Session here must still work.
                        emit({ kind: 'transcript-message-committed', messageId: `devin-stop:${turnId}`, role: 'assistant',
                            text: 'Devin did not confirm the Stop. Open Devin to check this turn.', turnId });
                    }
                    return { status: 'requested', turnId };
                },
                takeUpCloudTurn({ turnId, agentTurnId }) {
                    activeTurn = { id: turnId, ...parseAgentTurnId(agentTurnId), replied: false, sentBy: null };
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
                        const [session, page] = await Promise.all([
                            client.read(sessionId, signal),
                            client.readMessages(sessionId, after ?? undefined, signal),
                        ]);
                        turn.readingAnswered();
                        const history = page.messages.slice();
                        let cursor = page.nextCursor ?? after;
                        let hasMore = page.hasMore;
                        while (hasMore && cursor !== null) {
                            const next = await client.readMessages(sessionId, cursor, signal);
                            if (next.hasMore && next.nextCursor === cursor) {
                                return { status: 'unavailable', diagnostic: issue('devin_cloud_cursor_stalled', 'Devin did not advance its transcript cursor.') };
                            }
                            history.push(...next.messages);
                            cursor = next.nextCursor ?? cursor;
                            hasMore = next.hasMore;
                        }
                        if (observedTurn) observedTurn.replied ||= history.some(message => message.source === 'devin' && message.createdAt >= observedTurn.submittedAt);
                        // Devin waits for the person after every reply. The next message goes to the same Session, so
                        // the turn is over; an approval is given only in Devin.
                        const observed = readSessionState(session);
                        if (observedTurn?.endedBefore) {
                            // Devin documents the detail only for reads, so without one in the receipt its status decides.
                            const { status, statusDetail } = observedTurn.endedBefore;
                            if (observedTurn.replied || observed.kind !== 'terminal' || session.status !== status
                                || (statusDetail !== null && session.statusDetail !== statusDetail)) observedTurn.endedBefore = null;
                        }
                        const paused = observed.kind === 'terminal' && observed.outcome === 'paused' ? observed : null;
                        // An idle Devin falls asleep by itself, also when it answered before anybody looked.
                        const answered = observedTurn?.replied === true && (observed.kind === 'waiting' || paused?.reason === 'inactivity');
                        const state = observedTurn?.endedBefore ? { kind: 'pending' } as const
                            : observedTurn?.stopAsked && paused ? { kind: 'terminal', outcome: 'stopped' } as const
                            : answered ? { kind: 'terminal', outcome: 'complete' } as const : observed;
                        const end = state.kind === 'terminal' && observedTurn && observedTurn === activeTurn ? state : null;
                        const text = renderVendorResult(session, environment.organizationId, state);
                        const emittedAtMs = session.updatedAt === null ? Date.now() : Math.trunc(session.updatedAt * 1000);
                        // Happier sends through the API and already holds what it sent, also from before this runtime opened.
                        const events = [...history.filter(message => message.source === 'devin' || !message.throughApi).map(message => ({
                            ...turn.stamp({
                                kind: 'transcript-message-committed',
                                messageId: message.eventId, text: message.text,
                                role: message.source === 'devin' ? 'assistant' : 'user',
                            }),
                            emittedAtMs: Math.trunc(message.createdAt * 1000),
                        })),
                        // While Devin works its state and usage change with every reading; only a result is worth a message.
                        // A pause is one only for the turn it ends without an answer.
                        ...(state.kind === 'pending' || (state.kind === 'terminal' && state.outcome === 'used-up')
                            || (state.kind === 'terminal' && state.outcome === 'stopped') || (paused && (answered || !end)) ? [] : [{
                            ...turn.stamp({
                                kind: 'transcript-message-committed',
                                messageId: `devin-result:${createHash('sha256').update(text).digest('hex')}`,
                                role: 'assistant', text,
                            }),
                            emittedAtMs,
                        }])];
                        if (end && observedTurn) await leaveUsedUpKey(observedTurn, end, signal);
                        const terminalTurn = end && observedTurn ? {
                            ...turn.stamp(describeTurnEnd(observedTurn.id, end)),
                            emittedAtMs,
                        } : null;
                        return {
                            status: 'replay',
                            events,
                            nextCursor: cursor,
                            ...(terminalTurn ? { terminalTurn } : {}),
                        };
                    } catch (error) {
                        const left = await leaveRefusedKey(error, account, signal, true);
                        return turn.readingFailed(error, left
                            ? issue('connected_account_refused', 'Devin declined this key. The next reading uses the current key of the pool.')
                            : providerFailure(error), observedTurn?.id, signal);
                    }
                },
            };
        },
    },
} satisfies AgentRuntime);
