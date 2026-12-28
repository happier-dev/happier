import { prepareCloudTranscriptProjection } from '@happier-dev/agent-session-host/cloudTranscriptObservation';
import { createRuntimeTranscriptProjector } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { publishRuntimeSessionEvent } from '@happier-dev/agent-session-host/publishRuntimeSessionEvent';
import type { AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSessionTurnLifecycle, type SessionTurnLifecycleParams } from '@happier-dev/agent-session-host/sessionTurnLifecycle';
import { createSessionTurnBeginPublication } from '@happier-dev/agent-session-host/sessionTurnPublication';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { BundledAgentId } from '@happier-dev/agents';
import type { SessionTurnProgressV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/turnProgress';

import { writeRuntimeTranscriptObservation } from '@/app/session/messages/runtimeTranscriptObservation';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';

import { createHomeCloudTranscriptPort, readHomeCloudCommittedTranscriptLocalIds } from './homeCloudTranscriptPort';
import { createHomeCloudTurnPort, readHomeCloudRecoveryTurn } from './homeCloudTurnPort';
import type { HomeCloudRequester } from './homeCloudRequester';
import type { openHomeCloudNativeSession } from './openHomeCloudNativeSession';

type HomeCloudRuntime = Awaited<ReturnType<typeof openHomeCloudNativeSession>>['runtime'];
type TranscriptProvider = NonNullable<Parameters<ReturnType<typeof createRuntimeTranscriptProjector>>[0]['provider']>;

/** Bind the portable live and recovered transcript projectors to the same committed Home stream. */
export function createHomeCloudPublication(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    agentId: BundledAgentId;
    provider: TranscriptProvider;
    publishProviderSessionId(providerSessionId: string): Promise<void>;
    publishTurnProgress(progress: SessionTurnProgressV1 | null): Promise<void>;
    reopensRetainedSession: boolean;
    signal: AbortSignal;
    protectProviderContent(value: unknown): unknown;
    readAdmittedRequester(): HomeCloudRequester | undefined;
    classifyTurnFailure: SessionTurnLifecycleParams['classifyTurnFailure'];
    onRuntimeEnded(): void;
}>) {
    const { publisher, agentId, provider, signal } = params;
    const session = createHomeCloudTranscriptPort({
        sessionId: publisher.sessionId,
        protectProviderContent: params.protectProviderContent,
        write: observation => writeRuntimeTranscriptObservation({
            observation, actorUserId: publisher.accountId, publisherAuthority: publisher,
        }),
    });
    const project = createRuntimeTranscriptProjector();
    const publishSessionEvent: AgentSessionHostServices['transcripts']['publishSessionEvent'] = event =>
        publishRuntimeSessionEvent({ session, agentId, event });
    return {
        publishSessionEvent,
        createCloudTranscriptProjection: () => prepareCloudTranscriptProjection({
            session, provider,
            ...(params.reopensRetainedSession ? { readTurns: (signal: AbortSignal) => readHomeCloudRecoveryTurn(publisher, signal) } : {}),
            loadCommittedLocalIds: options => readHomeCloudCommittedTranscriptLocalIds(publisher, options),
        }),
        bind(runtime: HomeCloudRuntime) {
            let transcriptTail = Promise.resolve();
            let turnFailure: Readonly<{ error: unknown }> | undefined;
            let unannouncedTurnId: string | undefined;
            const turnPort = createHomeCloudTurnPort(publisher, params.readAdmittedRequester);
            const turnBegins = createSessionTurnBeginPublication();
            const lifecycle = createSessionTurnLifecycle({
                session: {
                    ...turnPort,
                    async enqueueSessionTurnMutation(mutation) {
                        try {
                            const publication = turnPort.enqueueSessionTurnMutation(mutation);
                            if (mutation.action === 'begin') turnBegins.record(mutation.turnId, publication);
                            return await publication;
                        } catch (error) {
                            turnFailure ??= { error };
                            throw error;
                        }
                    },
                },
                agentId,
                classifyTurnFailure: params.classifyTurnFailure,
                readStartingInput(turnId) {
                    const inputId = runtime.readTurnStartingInputId?.(turnId);
                    return inputId ? { turnId, inputId } : null;
                },
                readCurrentTurnInput: () => runtime.readCurrentTurnAuthorityInput?.() ?? null,
                onTurnProgressChanged: ({ progress }) => { void params.publishTurnProgress(progress); },
            });
            const unsubscribe = runtime.subscribeRuntimeEvents(event => {
                if (signal.aborted || event.sessionId !== publisher.sessionId) return;
                if (event.kind === 'provider-session-id') {
                    transcriptTail = transcriptTail.then(async () => {
                        await params.publishProviderSessionId(event.providerSessionId);
                    });
                } else {
                    transcriptTail = project({ session, provider, event, priorProjection: transcriptTail,
                        admission: { signal, requireDelivery: true } }).then(() => undefined);
                }
                // The enclosing admitted effect joins this ordered publication before leaving credential scope.
                void transcriptTail.catch(() => undefined);
                lifecycle.observeRuntimeEvent(event);
                if (event.kind === 'turn-start') unannouncedTurnId = undefined;
                if (event.kind === 'turn-complete') unannouncedTurnId = event.turnId;
                if (event.kind === 'runtime-ended') params.onRuntimeEnded();
            });
            return {
                confirmOpened: lifecycle.confirmSessionOpened,
                async awaitTurnBegin(turnId: string, signal: AbortSignal) {
                    await turnBegins.waitUntilOffered(turnId, signal);
                    const begin = turnBegins.read(turnId);
                    if (!begin) throw new PluginError({ code: 'turn-publication-pending' });
                    try { await begin; }
                    finally { turnBegins.forget(turnId); }
                },
                /** The Session has answered and nothing more waits. */
                async announceReady() {
                    const turnId = unannouncedTurnId;
                    unannouncedTurnId = undefined;
                    if (turnId) await session.commitReady(turnId);
                },
                async drain() {
                    await Promise.all([transcriptTail, lifecycle.drainAcceptedLifecycle()]);
                    if (turnFailure) throw turnFailure.error;
                },
                dispose() {
                    unsubscribe();
                    lifecycle.retireAcceptedLifecyclePublication();
                    lifecycle.dispose();
                },
            };
        },
    };
}
