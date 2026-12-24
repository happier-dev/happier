import { createHash } from 'node:crypto';

import { isPluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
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
type RestMessage = Awaited<ReturnType<ReturnType<typeof createDevinRestSessionClient>['readMessages']>>['messages'][number];

type ActiveTurn = {
    id: string;
    submittedAt: number;
    /** Devin has said something since this prompt, so its wait for the person ends the turn. */
    replied: boolean;
    /** The finished state Devin gave with this prompt's receipt. It may still be the previous turn's. */
    endedBefore: Pick<RestSession, 'status' | 'statusDetail'> | null;
    echo: { kind: 'pending'; text: string; submittedAt: number; acceptedAt: number }
        | { kind: 'matched'; eventId: string }
        | null;
};

function correlatePromptEcho(turn: ActiveTurn, history: readonly RestMessage[]): void {
    const echo = turn.echo;
    if (echo?.kind !== 'pending') return;
    // Devin returns Session state on submit. With no message receipt, match only
    // a unique prompt within the accepted request's vendor timestamp resolution.
    const matches = history.filter(message => message.source === 'user' && message.text === echo.text
        && message.createdAt >= echo.submittedAt && message.createdAt <= echo.acceptedAt);
    if (matches.length === 0) return;
    turn.echo = matches.length === 1 ? { kind: 'matched', eventId: matches[0].eventId } : null;
}

const issue = (code: string, message: string): PluginDiagnosticData => ({ code, message, severity: 'error' });
const providerFailure = (error: unknown) => isPluginError(error)
    ? issue(error.code, error.message)
    : issue('devin_cloud_observation_unavailable', 'Devin Cloud could not be reached.');

function renderVendorResult(session: RestSession, organizationId: string, state: ReturnType<typeof readSessionState>): string {
    const status = (session.statusDetail ?? session.status).replace(/[^a-z_]/gi, '');
    const pullRequests = [...new Set(session.pullRequests.map(({ url }) => url))].sort();
    const provenance = `${encodeURIComponent(organizationId)} / ${encodeURIComponent(session.sessionId)}`;
    return [
        ...(state.kind === 'action-needed' || state.kind === 'waiting' ? [state.message] : []),
        `Devin reported ${status || 'an unknown status'} for ${provenance}.`,
        `${session.acusConsumed} ACUs consumed, as reported by Devin.`,
        ...pullRequests.map(url => `Pull request <${url}>`),
    ].join('\n\n');
}

function readSessionState(session: RestSession) {
    switch (session.statusDetail) {
        case 'waiting_for_approval':
            return { kind: 'action-needed', message: 'Devin is waiting for approval. Open Devin to respond.' } as const;
        case 'waiting_for_user':
            return { kind: 'waiting', message: 'Devin is waiting for input. Open Devin to respond.' } as const;
    }
    if (session.status === 'error') return { kind: 'terminal', outcome: 'failed' } as const;
    if (session.status === 'exit' || session.statusDetail === 'finished') return { kind: 'terminal', outcome: 'complete' } as const;
    return { kind: 'pending' } as const;
}

function describeTurnEnd(turnId: string, outcome: 'failed' | 'complete') {
    return outcome === 'failed' ? {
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
            const account = request.connectedAccounts?.find(selection => selection.purpose === DEVIN_REST_PURPOSE)?.account;
            if (!account) throw new PluginError({ code: 'credential_unavailable', message: 'Connect a Devin Cloud service-user key for this Session.' });
            const organizationId = environment.organizationId;
            async function acquireHeaders(signal: AbortSignal) {
                const material = await context.services.connectedAccounts.materialize(DEVIN_REST_PURPOSE, {
                    kind: 'httpHeaders', origin: DEVIN_REST_ORIGIN, headerNames: ['authorization'],
                }, { expectedAccount: account, signal });
                if (material.kind !== 'httpHeaders' || !material.headers.authorization) {
                    throw new PluginError({ code: 'credential_unavailable', message: 'The admitted Devin Cloud credential is unavailable.', effectAttempted: false });
                }
                if (material.facts?.organizationId !== organizationId) {
                    throw new PluginError({ code: 'devin_cloud_organization_mismatch', message: 'The selected Devin Cloud key belongs to a different organization.', effectAttempted: false });
                }
                return material.headers;
            }
            await acquireHeaders(context.signal);

            // The Open check leaves no credential in the long-lived Session.
            async function clientForEffect(signal: AbortSignal) {
                const headers = await acquireHeaders(signal);
                return createDevinRestSessionClient({ orgId: organizationId, http: context.services.http, headers });
            }
            const { emit } = turn;
            let providerSessionId = request.kind === 'resume' ? request.providerSessionId : null;
            let activeTurn: ActiveTurn | null = null;
            // A later read repeats earlier messages, so every prompt found once stays left out.
            const echoedEventIds = new Set<string>();

            return {
                runtimeDescriptorV1: buildDevinCloudDescriptor(environment),
                ...turn.runtime,
                async send(input, options) {
                    const signal = turn.signalFor(options?.signal);
                    const reject = (diagnostic: PluginDiagnosticData) => turn.reject(input, diagnostic);
                    const refusal = turn.readTurnRefusal(input, signal,
                        issue('provider_request_rejected', 'Devin Cloud requires a text message in the admitted Session.'));
                    if (refusal) return reject(refusal);
                    try {
                        const client = await clientForEffect(signal);
                        const submittedAt = Math.floor(Date.now() / 1000);
                        const followsUp = providerSessionId !== null;
                        const session = providerSessionId
                            ? await client.send(providerSessionId, input.input.text, signal)
                            : await client.start({ text: input.input.text, repo: environment.repo }, signal);
                        const acceptedAt = Math.floor(Date.now() / 1000);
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
                            endedBefore: followsUp && state.kind === 'terminal' ? session : null,
                            echo: { kind: 'pending', text: input.input.text, submittedAt, acceptedAt },
                        };
                        emit({ kind: 'turn-start', startedBy: 'host', turnId: id });
                        // A new Session has only this prompt, so its end is this turn's end.
                        if (!followsUp && state.kind === 'terminal') emit(describeTurnEnd(id, state.outcome));
                    } catch (error) {
                        if (isPluginError(error) && (error.data.effectAttempted === false
                            || error.code === 'credential_unavailable' || error.code === 'permission_denied')) {
                            return reject(providerFailure(error));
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
                async readCloudTranscript({ after, signal: demand }) {
                    if (!providerSessionId) return { status: 'replay', events: [], nextCursor: after };
                    const sessionId = providerSessionId;
                    const observedTurn = activeTurn;
                    const signal = turn.signalFor(demand);
                    try {
                        const client = await clientForEffect(signal);
                        const [session, page] = await Promise.all([
                            client.read(sessionId, signal),
                            client.readMessages(sessionId, after ?? undefined, signal),
                        ]);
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
                        const state = observed.kind === 'waiting' && observedTurn?.replied
                            ? { kind: 'terminal', outcome: 'complete' } as const : observed;
                        if (observedTurn?.endedBefore && (observedTurn.replied || session.status !== observedTurn.endedBefore.status
                            || session.statusDetail !== observedTurn.endedBefore.statusDetail)) observedTurn.endedBefore = null;
                        const text = renderVendorResult(session, environment.organizationId, state);
                        const emittedAtMs = session.updatedAt === null ? Date.now() : Math.trunc(session.updatedAt * 1000);
                        if (observedTurn && observedTurn === activeTurn) correlatePromptEcho(observedTurn, history);
                        const echo = observedTurn?.echo;
                        if (echo?.kind === 'matched') echoedEventIds.add(echo.eventId);
                        const events = [...history.filter(message => !echoedEventIds.has(message.eventId)).map(message => ({
                            ...turn.stamp({
                                kind: 'transcript-message-committed',
                                messageId: message.eventId, text: message.text,
                                role: message.source === 'devin' ? 'assistant' : 'user',
                            }),
                            emittedAtMs: Math.trunc(message.createdAt * 1000),
                        })), {
                            ...turn.stamp({
                                kind: 'transcript-message-committed',
                                messageId: `devin-result:${createHash('sha256').update(text).digest('hex')}`,
                                role: 'assistant', text,
                            }),
                            emittedAtMs,
                        }];
                        const terminalTurn = state.kind === 'terminal' && observedTurn && observedTurn === activeTurn && !observedTurn.endedBefore ? {
                            ...turn.stamp(describeTurnEnd(observedTurn.id, state.outcome)),
                            emittedAtMs,
                        } : null;
                        return {
                            status: 'replay',
                            events,
                            nextCursor: cursor,
                            ...(terminalTurn ? { terminalTurn } : {}),
                        };
                    } catch (error) {
                        return { status: 'unavailable', diagnostic: providerFailure(error) };
                    }
                },
            };
        },
    },
} satisfies AgentRuntime);
