import { PluginError } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import type { SessionStopResult } from '@happier-dev/protocol/sessions/control/contract';
import type { SessionExplicitStopV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { isFeatureId } from '@happier-dev/protocol/features/catalog';
import type { SessionCloudTranscriptObservationResultV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { eventRouter } from '@/app/events/eventRouter';
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { hasExactCurrentPublisherAuthorityInTx } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { inReadSnapshot } from '@/storage/inTx';

import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import type { HomeCloudRequester } from './homeCloudRequester';
import { registerAdmittedHomeCloudPublisher, type OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';
import { takeUpRunningHomeCloudTurns } from './takeUpRunningHomeCloudTurns';

type RegistrationOptions = Parameters<typeof registerAdmittedHomeCloudPublisher>[0];
type Publisher = Awaited<ReturnType<typeof registerAdmittedHomeCloudPublisher>>;

/** Hold the native operations for the publishers this process successfully registers. */
export function createHomeCloudPublisherHost(
    params: Pick<RegistrationOptions, 'presence' | 'operations' | 'logSink' | 'classifyTurnFailure' | 'reportCleanupFailure' | 'poolTransport'>,
    replyChanges: Pick<typeof eventRouter, 'onSessionInputReplyChange'> = eventRouter,
) {
    const lifetime = new AbortController();
    const active = new Map<string, Publisher>();
    const opening = new Set<Promise<void>>();
    const unsubscribePending = replyChanges.onSessionInputReplyChange(change => {
        if (change === null) {
            for (const publisher of active.values()) publisher.wakePending();
        } else if (change.queuedPending) {
            active.get(change.sessionId)?.wakePending();
        }
    });

    async function release(publisher: Publisher, mutationId: string,
        reason: Parameters<Publisher['close']>[0] = 'runtime_recovery', publisherDisconnected?: true) {
        try {
            return await publisher.close(reason, mutationId, publisherDisconnected);
        } finally {
            const { sessionId } = publisher.authority;
            if (active.get(sessionId) === publisher) active.delete(sessionId);
        }
    }

    async function open(input: Parameters<OpenHomeCloudPublisher>[0]) {
        const { sessionId, accountId: ownerAccountId } = input.placement;
        let adopted = false;
        try {
            const [metadata, env] = await Promise.all([
                input.metadata ?? readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId }),
                readHomeEffectiveEnv(),
            ]);
            adopted = true;
            const registration = registerAdmittedHomeCloudPublisher({
                ...params,
                ...input,
                metadata,
                features: { isEnabled: featureId => isFeatureId(featureId) && isServerFeatureEnabledForRequest(featureId, env) },
                signal: lifetime.signal,
                openSignal: input.openSignal ?? lifetime.signal,
                onRuntimeEnded() {
                    void registration.then(async publisher => {
                        await publisher.opened.publication.drain().catch(params.reportCleanupFailure);
                        await release(publisher, input.requester.requestId);
                    }, () => undefined).catch(params.reportCleanupFailure);
                },
            });
            active.set(sessionId, await registration);
        } finally {
            if (!adopted) await input.prepared.agent.dispose().catch(params.reportCleanupFailure);
        }
    }

    const openPublisher: OpenHomeCloudPublisher = input => {
        const pending = open(input);
        opening.add(pending);
        return pending.finally(() => opening.delete(pending));
    };

    async function readActive(placement: HomeSessionRuntimePlacement, signal?: AbortSignal): Promise<Publisher | undefined> {
        const publisher = active.get(placement.sessionId);
        if (!publisher || publisher.signal.aborted || signal?.aborted || publisher.authority.homeId !== placement.homeId
            || publisher.authority.accountId !== placement.accountId) return undefined;
        const current = await inReadSnapshot(tx => hasExactCurrentPublisherAuthorityInTx(
            tx, publisher.authority, placement.accountId, placement.sessionId, undefined, { admittedWork: true },
        ), { signal, transactionClass: 'home-cloud-active-publisher' });
        return current && !publisher.signal.aborted ? publisher : undefined;
    }

    return {
        openPublisher,
        /** After a restart, and when the Session of a process that crashed has expired. */
        takeUpRunningTurns: (sessionIds?: readonly string[]) => takeUpRunningHomeCloudTurns({
            sessionIds, openPublisher, signal: lifetime.signal, reportCleanupFailure: params.reportCleanupFailure,
        }),
        async stopPublisher(input: Readonly<{
            placement: HomeSessionRuntimePlacement;
            requester: HomeCloudRequester;
            stop?: SessionExplicitStopV1;
            signal: AbortSignal;
        }>): Promise<SessionStopResult> {
            const { placement, requester, signal, stop } = input;
            const { sessionId } = placement;
            signal.throwIfAborted();
            const publisher = await readActive(placement, signal);
            if (!publisher) {
                const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: placement.accountId });
                if (metadata.active) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
                return { sessionId, stopped: false, stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } };
            }
            if (stop) await publisher.opened.recordStopHold(stop);
            let publisherDisconnected: true | undefined;
            try {
                await publisher.opened.runAdmittedEffect(requester, signal, () => publisher.opened.runtime.cancelTurn('user'));
            } catch (error) {
                // Requester admission has already succeeded. Losing the publisher fence still bars the close.
                if (signal.aborted || publisher.signal.aborted || !isPluginError(error)
                    || error.code === 'session_publisher_authority_lost') throw error;
                publisherDisconnected = true;
                params.reportCleanupFailure(error);
            }
            // The vendor's end no longer comes here, so nothing else would take back "Can't reach".
            await publisher.opened.publishTurnProgress(null);
            await publisher.opened.publication.drain().catch(params.reportCleanupFailure);
            const closed = await release(publisher, requester.requestId, 'session_closed', publisherDisconnected);
            if (closed.status === 'closed' || closed.status === 'closed_replay') return { sessionId, stopped: true };
            if (closed.status === 'already_inactive') {
                return { sessionId, stopped: false, stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } };
            }
            return { sessionId, stopped: false, stopOutcome: {
                status: 'stopped_projection_unconfirmed', reason: 'relay_inactive_not_observed',
            } };
        },
        async cancelAdmittedTurn(input: Readonly<{
            placement: HomeSessionRuntimePlacement;
            requester: HomeCloudRequester;
            exactInput?: Readonly<{ localId: string; acceptedTurnId: string | null }>;
            signal?: AbortSignal;
        }>) {
            const publisher = await readActive(input.placement, input.signal);
            if (!publisher) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } as const;
            const { opened, signal } = publisher;
            if (!opened.explicitTurnCancellationSupported) {
                return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' } as const;
            }
            try {
                const exact = input.exactInput;
                if (exact) {
                    await opened.runAdmittedEffect(input.requester, input.signal ?? signal, async () => {
                        const turnId = opened.runtime.readActiveTurnId();
                        if (!turnId || (exact.acceptedTurnId
                            ? turnId !== exact.acceptedTurnId
                            : opened.runtime.readActiveTurnInputId?.() !== exact.localId)) return;
                        await opened.runtime.cancelTurnById(turnId, undefined, { preserveWaitingWork: true });
                    });
                    await opened.publication.drain().catch(params.reportCleanupFailure);
                } else {
                    await opened.runAdmittedEffect(input.requester, input.signal ?? signal, () => opened.runtime.cancelTurn('user'));
                }
            } catch (error) {
                if (!isPluginError(error)) throw error;
                return { ok: false, errorCode: error.code, error: error.code } as const;
            }
            return { ok: true } as const;
        },
        async observeAdmittedTranscript(input: Readonly<{
            placement: HomeSessionRuntimePlacement;
            requester: HomeCloudRequester;
            signal?: AbortSignal;
        }>): Promise<SessionCloudTranscriptObservationResultV1> {
            const publisher = await readActive(input.placement, input.signal);
            if (!publisher) return { status: 'unavailable', code: 'target_unavailable' };
            return await publisher.opened.observeAdmittedTranscript(input.requester, input.signal ?? publisher.signal);
        },
        async close() {
            unsubscribePending();
            lifetime.abort();
            await Promise.allSettled(opening);
            await Promise.all([...active.values()].map(publisher =>
                release(publisher, publisher.authority.publisherGeneration.toString()).catch(params.reportCleanupFailure)));
        },
    };
}
