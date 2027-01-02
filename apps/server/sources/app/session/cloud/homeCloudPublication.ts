import { hasAcceptedEphemeralSendOutcome } from '@happier-dev/agent-session-host/ephemeralSendOutcome';
import {
    createKeyedStreamedTranscriptBridge, createStreamedTranscriptWriter,
} from '@happier-dev/agent-session-host/streamedTranscriptWriter';
import { prepareCloudTranscriptProjection } from '@happier-dev/agent-session-host/cloudTranscriptObservation';
import {
    buildForegroundStreamKey,
    commitRequiredRuntimeTranscriptMessage,
    createRuntimeTranscriptProjector,
    RuntimeTranscriptForegroundAnswerSaveError,
} from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { publishRuntimeSessionEvent } from '@happier-dev/agent-session-host/publishRuntimeSessionEvent';
import type { AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSessionTurnLifecycle, type SessionTurnLifecycleParams } from '@happier-dev/agent-session-host/sessionTurnLifecycle';
import { createSessionTurnBeginPublication } from '@happier-dev/agent-session-host/sessionTurnPublication';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { runtimeFailureDiagnosticLocalId, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { BundledAgentId } from '@happier-dev/agents';
import type { SessionTurnProgressV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/turnProgress';
import { SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { debug } from '@/utils/logging/log';
import { writeRuntimeTranscriptObservation } from '@/app/session/messages/runtimeTranscriptObservation';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';

import { createHomeCloudTranscriptPort, readHomeCloudCommittedTranscriptLocalIds, readHomeCloudTranscriptCheckpoints } from './homeCloudTranscriptPort';
import { createHomeCloudTurnPort, readHomeCloudRecoveryTurn } from './homeCloudTurnPort';
import type { HomeCloudRequester } from './homeCloudRequester';
import { HOME_BROKER_REPLY_STREAM_LOST } from './openHomeBrokerCloudRuntime';
import type { openHomeCloudNativeSession } from './openHomeCloudNativeSession';

type HomeCloudRuntime = Pick<Awaited<ReturnType<typeof openHomeCloudNativeSession>>['runtime'],
    'subscribeRuntimeEvents' | 'readTurnStartingInputId' | 'readCurrentTurnAuthorityInput'>;
type TranscriptProvider = NonNullable<Parameters<ReturnType<typeof createRuntimeTranscriptProjector>>[0]['provider']>;

/** Bind the portable live and recovered transcript projectors to the same committed Home stream. */
export function createHomeCloudPublication(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    agentId: BundledAgentId;
    provider: TranscriptProvider;
    publishProviderSessionId(providerSessionId: string): Promise<void>;
    reportPublicationFailure(error: unknown): void;
    publishTurnProgress(progress: SessionTurnProgressV1 | null): Promise<void>;
    reopensRetainedSession: boolean;
    signal: AbortSignal;
    protectProviderContent(value: unknown, omitUnfinishedTail?: boolean): unknown;
    readAdmittedRequester(): HomeCloudRequester | undefined;
    poolTransport?: Parameters<typeof createHomeCloudTurnPort>[1];
    classifyTurnFailure: SessionTurnLifecycleParams['classifyTurnFailure'];
    onRuntimeEnded(recoverReply?: true): void;
}>) {
    const { publisher, agentId, provider, signal } = params;
    const session = createHomeCloudTranscriptPort({
        publisher, signal,
        protectProviderContent: params.protectProviderContent,
        write: observation => writeRuntimeTranscriptObservation({
            observation, actorUserId: publisher.accountId, publisherAuthority: publisher,
        }),
    });
    const project = createRuntimeTranscriptProjector();
    let reply: Readonly<{ turnId: string; sequence: number | null }> | undefined;
    const recordReply = (turnId: string, sequence: number) => {
        if (reply?.turnId === turnId && reply.sequence === null) return;
        reply = { turnId, sequence };
    };
    const publishSessionEvent: AgentSessionHostServices['transcripts']['publishSessionEvent'] = event =>
        publishRuntimeSessionEvent({ session, agentId, event });
    return {
        publishSessionEvent,
        createCloudTranscriptProjection: () => prepareCloudTranscriptProjection({
            session, provider, onReplyCommitted: recordReply,
            ...(params.reopensRetainedSession ? { readTurns: (signal: AbortSignal) => readHomeCloudRecoveryTurn(publisher, signal) } : {}),
            loadCommittedLocalIds: options => readHomeCloudCommittedTranscriptLocalIds(publisher, options),
        }),
        bind(runtime: HomeCloudRuntime) {
            const runtimeMessageDeltaBridge = createKeyedStreamedTranscriptBridge({
                provider, createSessionForStream: () => session,
                // Foreground streams can adopt the same open row when Home takes the turn up.
                durableCommitsRequireExplicitEnable: args => !args.foregroundTurnId || args.messageId !== undefined,
            }, input => createStreamedTranscriptWriter(input, {
                createEphemeralSendFailure: reason => ({ accepted: false, epoch: 0, reason }),
                normalizeEphemeralSendOutcome: outcome => hasAcceptedEphemeralSendOutcome(outcome)
                    ? outcome : { accepted: false, epoch: 0, reason: 'transport_unavailable' },
                readEnvironment: () => undefined,
                serializeError: error => ({ name: error instanceof Error ? error.name : 'Error' }),
                logger: {
                    debug: (message, details) => debug({ module: 'home-cloud-transcript', ...details }, message),
                    infoFile: (message, details) => debug({ module: 'home-cloud-transcript', ...details }, message),
                },
            }));
            let transcriptTail = Promise.resolve();
            let publicationFailure: Readonly<{ error: unknown }> | undefined;
            let unannouncedTurnId: string | undefined;
            const recordPublicationFailure = (error: unknown) => {
                if (publicationFailure) params.reportPublicationFailure(error);
                else publicationFailure = { error };
            };
            const turnPort = createHomeCloudTurnPort(publisher, params.poolTransport);
            const turnBegins = createSessionTurnBeginPublication();
            let failedBegin: Readonly<{ turnId: string; publish(): Promise<void> }> | undefined;
            let recoverDisconnectedBegin: Promise<void> | undefined;
            const recoverBegin = async (turnId: string): Promise<void> => {
                if (failedBegin?.turnId !== turnId) return;
                const begin = failedBegin;
                failedBegin = undefined;
                // The native Turn already exists. Reuse its original mutation and requester under the publisher fence.
                await transcriptTail;
                await begin.publish().catch(() => undefined);
            };
            const lifecycle = createSessionTurnLifecycle({
                session: {
                    ...turnPort,
                    async enqueueSessionTurnMutation(mutation) {
                        if (mutation.action === 'begin') {
                            const begin = mutation;
                            const requester = params.readAdmittedRequester();
                            const publish = async () => { await turnPort.enqueueSessionTurnMutation(begin, requester); };
                            const publication = publish();
                            turnBegins.record(begin.turnId, publication);
                            try {
                                await publication;
                            } catch (error) {
                                // Only an internal write failure can use the existing native run as recovery evidence.
                                if (begin.agentTurnId && isPluginError(error) && error.code === 'internal') {
                                    failedBegin = { turnId: begin.turnId, publish };
                                }
                                params.reportPublicationFailure(error);
                            }
                            return;
                        }
                        try {
                            if ((mutation.action === 'complete' || mutation.action === 'fail' || mutation.action === 'cancel')
                                && mutation.turnId) {
                                await recoverBegin(mutation.turnId);
                            }
                            if (mutation.action === 'complete') {
                                await transcriptTail;
                                const receipt = reply?.turnId === mutation.turnId ? reply : undefined;
                                if (receipt) reply = undefined;
                                if (receipt?.sequence === null) {
                                    if (unannouncedTurnId === mutation.turnId) unannouncedTurnId = undefined;
                                    const { transcriptAnchors: _transcriptAnchors, ...terminal } = mutation;
                                    // The vendor completed its run. Only Home's record of saving the answer failed.
                                    await turnPort.enqueueSessionTurnMutation({ ...terminal, action: 'fail', issue: {
                                        v: 1, scope: 'primary_session', source: 'dependency_failure', status: 'failed',
                                        code: SESSION_CLOUD_ANSWER_SAVE_FAILED_TURN_ISSUE_CODE,
                                        occurredAt: terminal.observedAt, agentId, agentTurnId: terminal.agentTurnId,
                                    } });
                                    return;
                                }
                                const result = await session.readCommittedTurnResult(mutation.turnId);
                                if (!result && !publicationFailure) {
                                    if (unannouncedTurnId === mutation.turnId) unannouncedTurnId = undefined;
                                    const { transcriptAnchors: _transcriptAnchors, ...terminal } = mutation;
                                    const issue = {
                                        v: 1, scope: 'primary_session', source: 'agent_session_error', status: 'failed',
                                        code: 'empty_provider_response', occurredAt: terminal.observedAt,
                                        agentId, agentTurnId: terminal.agentTurnId,
                                    } satisfies SessionRuntimeIssueV1;
                                    await commitRequiredRuntimeTranscriptMessage({
                                        session, provider, body: { type: 'message', message: 'The agent finished without returning an answer.' },
                                        localId: runtimeFailureDiagnosticLocalId(terminal.turnId),
                                        meta: { source: 'runtime', runtimeIssueV1: issue, runtimeIssueHasNativeReason: true },
                                        provenance: { kind: 'non_dependent', source: 'background' },
                                        createdAt: terminal.observedAt, updatedAt: terminal.observedAt,
                                        eventKind: 'turn-failed', admission: { signal, requireDelivery: true },
                                    });
                                    await turnPort.enqueueSessionTurnMutation({ ...terminal, action: 'fail', issue });
                                    return { terminalStatusOverride: 'failed' as const };
                                }
                                const sequence = result?.assistantSequence;
                                if (sequence !== undefined) {
                                    mutation = { ...mutation, transcriptAnchors: {
                                        ...mutation.transcriptAnchors,
                                        startSeqInclusive: sequence, endSeqInclusive: sequence, finalAssistantMessageSeq: sequence,
                                    } };
                                }
                            }
                            const result = await turnPort.enqueueSessionTurnMutation(mutation);
                            if (mutation.action === 'complete' && unannouncedTurnId === mutation.turnId
                                && result.reason === 'no-current-turn') {
                                unannouncedTurnId = undefined;
                            }
                        } catch (error) {
                            recordPublicationFailure(error);
                            throw error;
                        }
                    },
                },
                agentId,
                cloudTranscript: true,
                classifyTurnFailure: params.classifyTurnFailure,
                readStartingInput(turnId) {
                    const inputId = runtime.readTurnStartingInputId?.(turnId);
                    return inputId ? { turnId, inputId } : null;
                },
                readCurrentTurnInput: () => runtime.readCurrentTurnAuthorityInput?.() ?? null,
                onTurnProgressChanged: ({ progress }) => { void params.publishTurnProgress(progress); },
            });
            const unsubscribe = runtime.subscribeRuntimeEvents(observed => {
                if (signal.aborted || observed.sessionId !== publisher.sessionId) return;
                let event = observed;
                // Factory saw the turn end without a message. Home may already hold a reply or a pull request.
                if (observed.kind === 'turn-failed' && observed.diagnostic?.code === 'factory_cloud_turn_without_answer') {
                    const { diagnostic: _diagnostic, ...completion } = observed;
                    event = { ...completion, kind: 'turn-complete' };
                }
                const write = event.kind === 'provider-session-id'
                    ? transcriptTail.then(() => params.publishProviderSessionId(event.providerSessionId))
                    : project({ session, provider, event, runtimeMessageDeltaBridge, priorProjection: transcriptTail,
                        admission: { signal, requireDelivery: true } }).then(result => {
                            if (event.kind === 'transcript-message-committed' && event.turnId
                                && result.projected && result.finalAssistantMessageSeq !== undefined) {
                                recordReply(event.turnId, result.finalAssistantMessageSeq);
                            }
                        });
                // Keep later writes ordered while the enclosing effect owns reporting this failure.
                transcriptTail = write.catch(error => {
                    if (error instanceof RuntimeTranscriptForegroundAnswerSaveError && 'turnId' in event && event.turnId) {
                        reply = { turnId: event.turnId, sequence: null };
                    }
                    recordPublicationFailure(error);
                });
                if (event.kind === 'runtime-ended' && event.diagnostic?.code === HOME_BROKER_REPLY_STREAM_LOST) {
                    // The reply stream ended. Give the usual take-up path the accepted vendor handle before closing.
                    recoverDisconnectedBegin = lifecycle.drainAcceptedLifecycle().then(async () => {
                        if (failedBegin) await recoverBegin(failedBegin.turnId);
                    });
                    void params.publishTurnProgress(null);
                    params.onRuntimeEnded(true);
                    return;
                }
                lifecycle.observeRuntimeEvent(event);
                if (event.kind === 'turn-start') unannouncedTurnId = undefined;
                if (event.kind === 'turn-complete') unannouncedTurnId = event.turnId;
                if (event.kind === 'runtime-ended') params.onRuntimeEnded();
            });
            return {
                confirmOpened: lifecycle.confirmSessionOpened,
                async publishStopRefusal(error: Readonly<{ code: string; message: string }>, requestId: string) {
                    const runtimeIssue = {
                        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                        code: error.code, occurredAt: Date.now(), agentId,
                    } satisfies SessionRuntimeIssueV1;
                    await commitRequiredRuntimeTranscriptMessage({
                        session, provider, body: { type: 'message', message: error.message },
                        localId: runtimeFailureDiagnosticLocalId(`stop:${requestId}`),
                        meta: { source: 'runtime', runtimeIssueV1: runtimeIssue, runtimeIssueHasNativeReason: true },
                        provenance: { kind: 'non_dependent', source: 'background' },
                        eventKind: 'stop-refusal', admission: { signal, requireDelivery: true },
                    });
                },
                async restoreTurnTranscript({ turnId, agentTurnId }: Readonly<{ turnId: string; agentTurnId: string }>) {
                    const { open, closed, tools } = await readHomeCloudTranscriptCheckpoints(publisher, turnId, signal);
                    for (const checkpoint of Object.values(open)) {
                        const channel = checkpoint.kind === 'assistant' ? 'assistant' : 'reasoning';
                        runtimeMessageDeltaBridge.restoreCheckpoint({
                            streamKey: buildForegroundStreamKey(turnId, channel),
                            sidechainId: null, foregroundTurnId: turnId,
                            kind: checkpoint.kind, checkpoint,
                            ...(channel === 'assistant' ? { streamMessageId: agentTurnId } : {}),
                        });
                    }
                    const assistant = open.assistant?.text;
                    const closedAssistant = closed.assistant.join('');
                    const reasoning = closed.thinking.join('') + (open.thinking?.text ?? '');
                    if (assistant || closedAssistant || reasoning || tools.size) {
                        const toolCheckpoints = Array.from(tools, ([callId, tool]) => {
                            if (tool.status === 'running') {
                                project.restoreForegroundToolCall(session, {
                                    turnId, toolCallId: callId, toolName: tool.toolName, createdAtMs: tool.createdAtMs,
                                });
                            }
                            return { callId, status: tool.status };
                        });
                        return { assistant, closedAssistant, reasoning, tools: toolCheckpoints };
                    }
                },
                async awaitTurnBegin(turnId: string, signal: AbortSignal): Promise<void> {
                    await turnBegins.waitUntilOffered(turnId, signal);
                    try {
                        await turnBegins.read(turnId);
                    } catch {
                        // Let the admitted Turn finish its recovery before Pending settles against the stored Turn.
                        if (!signal.aborted) {
                            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
                        }
                    } finally {
                        turnBegins.forget(turnId);
                    }
                },
                /** The Session has answered and nothing more waits. */
                async announceReady() {
                    const turnId = unannouncedTurnId;
                    unannouncedTurnId = undefined;
                    if (turnId) await session.commitReady(turnId);
                },
                async drain() {
                    await Promise.all([transcriptTail, lifecycle.drainAcceptedLifecycle(), recoverDisconnectedBegin]);
                    const failure = publicationFailure;
                    publicationFailure = undefined;
                    if (failure) throw failure.error;
                },
                dispose() {
                    unsubscribe();
                    runtimeMessageDeltaBridge.clear();
                    session.dispose();
                    lifecycle.retireAcceptedLifecyclePublication();
                    lifecycle.dispose();
                },
            };
        },
    };
}
