import { createHash } from 'node:crypto';

import { isPluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    publishAgentSessionInputCustody,
    type AgentRuntime,
    type AgentRuntimeFactory,
    type AgentSessionRuntime,
    type AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { createDevinRestSessionClient, DEVIN_REST_ORIGIN } from './rest.js';
import {
    buildDevinCloudDescriptor, DEVIN_CLOUD_CREDENTIAL_PURPOSE, DEVIN_REST_PURPOSE,
    readDevinCloudDescriptor, readDevinCloudEnvironment,
} from './selection.js';

type RuntimeEventInput<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> : never;
type RestSession = Awaited<ReturnType<ReturnType<typeof createDevinRestSessionClient>['read']>>;

const issue = (code: string, message: string): PluginDiagnosticData => ({ code, message, severity: 'error' });
const providerFailure = (error: unknown) => isPluginError(error)
    ? issue(error.code, error.message)
    : issue('devin_cloud_observation_unavailable', 'Devin Cloud could not be reached.');

function renderVendorResult(session: RestSession, organizationId: string): string {
    const status = (session.statusDetail ?? session.status).replace(/[^a-z_]/gi, '');
    const pullRequests = [...new Set(session.pullRequests.map(({ url }) => url))].sort();
    const provenance = `${encodeURIComponent(organizationId)} / ${encodeURIComponent(session.sessionId)}`;
    return [
        `Devin reported ${status || 'an unknown status'} for ${provenance}.`,
        `${session.acusConsumed} ACUs consumed, as reported by Devin.`,
        ...pullRequests.map(url => `Pull request <${url}>`),
    ].join('\n\n');
}

function readTerminalState(session: RestSession): 'complete' | 'failed' | null {
    if (session.status === 'error') return 'failed';
    if (session.status === 'exit' || session.statusDetail === 'finished'
        || session.statusDetail === 'waiting_for_user' || session.statusDetail === 'waiting_for_approval') return 'complete';
    return null;
}

export const createDevinCloudRuntime: AgentRuntimeFactory = () => ({
    sessions: {
        cloudCredentialPurpose: DEVIN_CLOUD_CREDENTIAL_PURPOSE,
        resolveRetainedSourceDescriptor(selection) {
            if (!('source' in selection) || selection.source !== 'cloud') return null;
            if (!('savedEnvironmentId' in selection)) return null;
            const environment = readDevinCloudEnvironment(selection.savedEnvironmentId);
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
            const account = request.connectedAccounts?.find(selection => selection.purpose === DEVIN_REST_PURPOSE)?.account;
            if (!account) throw new PluginError({ code: 'credential_unavailable', message: 'Connect a Devin Cloud service-user key for this Session.' });
            const material = await context.services.connectedAccounts.materialize(DEVIN_REST_PURPOSE, {
                kind: 'httpHeaders', origin: DEVIN_REST_ORIGIN, headerNames: ['authorization'],
            }, { expectedAccount: account, signal: context.signal });
            if (material.kind !== 'httpHeaders' || !material.headers.authorization) {
                throw new PluginError({ code: 'credential_unavailable', message: 'The admitted Devin Cloud credential is unavailable.' });
            }
            if (material.facts?.organizationId !== environment.organizationId) {
                throw new PluginError({ code: 'devin_cloud_organization_mismatch', message: 'The selected Devin Cloud key belongs to a different organization.' });
            }

            const client = createDevinRestSessionClient({ orgId: environment.organizationId, http: context.services.http, headers: material.headers });
            const lifetime = new AbortController();
            const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
            let providerSessionId = request.kind === 'resume' ? request.providerSessionId : null;
            let sequence = 0;
            let activeTurnId: string | null = null;

            function emit(event: RuntimeEventInput) {
                const published = { ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs: Date.now() };
                for (const listener of listeners) listener(published);
            }

            return {
                runtimeDescriptorV1: buildDevinCloudDescriptor(environment),
                skillsDelivered: false,
                functionToolsDelivered: false,
                inFlightSteerSupported: false,
                nativeGoalControlsSupported: false,
                runtimeCapabilities: {
                    localControl: null,
                    sessionStorage: null,
                    tools: null,
                    handoff: null,
                    executionRun: { supported: false },
                    backend: { session: { media: { acceptsImageInput: { supported: false } } } },
                    sessionCapabilities: {
                        sessionListing: 'unsupported', compaction: null,
                        sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
                        sessionRollback: { conversation: 'unsupported' }, usageReporting: 'unsupported',
                    },
                },
                watch(listener) {
                    listeners.add(listener);
                    return { dispose() { listeners.delete(listener); } };
                },
                dispose() { lifetime.abort(); },
                async send(input, options) {
                    const signal = AbortSignal.any([context.signal, lifetime.signal, ...(options?.signal ? [options.signal] : [])]);
                    const reject = (diagnostic: PluginDiagnosticData) => {
                        publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
                        return { status: 'rejected' as const, diagnostic, retryable: false };
                    };
                    if (signal.aborted || input.delivery.kind === 'steer' || input.causalPermissionAuthority?.sourceAuthority
                        || input.input.structuredInput !== undefined || input.input.outputSchema !== undefined || !input.input.text.trim()) {
                        return reject(issue('provider_request_rejected', 'Devin Cloud requires a text message in the admitted Session.'));
                    }
                    try {
                        const session = providerSessionId
                            ? await client.send(providerSessionId, input.input.text, signal)
                            : await client.start({ text: input.input.text, repo: environment.repo }, signal);
                        if (!providerSessionId) {
                            providerSessionId = session.sessionId;
                            emit({ kind: 'provider-session-id', providerSessionId });
                        }
                        publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
                        // The POST has no individual vendor message receipt. Only
                        // a nonterminal response gives a later terminal read a transition to observe.
                        activeTurnId = readTerminalState(session) === null ? input.delivery.turnId : null;
                        if (activeTurnId) emit({ kind: 'turn-start', startedBy: 'host', turnId: activeTurnId });
                    } catch (error) {
                        if (isPluginError(error) && (error.code === 'credential_unavailable' || error.code === 'permission_denied')) {
                            return reject(providerFailure(error));
                        }
                        publishAgentSessionInputCustody(input, {
                            kind: 'unknown', diagnostic: issue('custody_unknown', 'Check Devin before sending this message again.'),
                        }, emit);
                    }
                    return { status: 'admitted' };
                },
                async readCloudTranscript({ after, signal: demand }) {
                    if (!providerSessionId) return { status: 'replay', events: [], nextCursor: after };
                    const sessionId = providerSessionId;
                    const observedTurnId = activeTurnId;
                    const signal = AbortSignal.any([context.signal, lifetime.signal, demand]);
                    try {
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
                        const text = renderVendorResult(session, environment.organizationId);
                        const terminalState = observedTurnId && observedTurnId === activeTurnId ? readTerminalState(session) : null;
                        const emittedAtMs = session.updatedAt === null ? Date.now() : Math.trunc(session.updatedAt * 1000);
                        const events = [...history.map(message => ({
                            kind: 'transcript-message-committed', sessionId: request.sessionId,
                            sequence: ++sequence, emittedAtMs: Math.trunc(message.createdAt * 1000),
                            messageId: message.eventId, text: message.text,
                            role: message.source === 'devin' ? 'assistant' : 'user',
                        } as const)), {
                            kind: 'transcript-message-committed' as const, sessionId: request.sessionId,
                            sequence: ++sequence, emittedAtMs,
                            messageId: `devin-result:${createHash('sha256').update(text).digest('hex')}`,
                            role: 'assistant' as const, text,
                        }];
                        const terminalTurn = terminalState && observedTurnId ? {
                            turnId: observedTurnId, sessionId: request.sessionId, sequence: ++sequence, emittedAtMs,
                            ...(terminalState === 'failed' ? {
                                kind: 'turn-failed' as const,
                                diagnostic: issue('provider_request_rejected', 'Devin reported an error. Open Devin to see the Session status.'),
                            } : { kind: 'turn-complete' as const }),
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
