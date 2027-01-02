import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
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
    const stops = new WeakMap<Publisher, Promise<SessionStopResult>>();
    const opening = new Map<Promise<void>, HomeSessionRuntimePlacement>();
    const unsubscribePending = replyChanges.onSessionInputReplyChange(change => {
        if (change === null) {
            for (const publisher of active.values()) publisher.wakePending();
        } else if (change.queuedPending) {
            active.get(change.sessionId)?.wakePending();
        }
    });

    async function release(publisher: Publisher, mutationId: string,
        reason: Parameters<Publisher['close']>[0] = 'runtime_recovery', publisherDisconnected?: true, finishCancellation?: Promise<void>) {
        try {
            return await publisher.close(reason, mutationId, publisherDisconnected, finishCancellation);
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
                isStopping(authority) {
                    const publisher = active.get(sessionId);
                    return publisher?.authority === authority && stops.has(publisher);
                },
                onRuntimeEnded(recoverReply) {
                    void registration.then(async publisher => {
                        await publisher.opened.publication.drain().catch(params.reportCleanupFailure);
                        const closed = await release(publisher, input.requester.requestId);
                        if (recoverReply && closed.status === 'closed') await takeUpRunningTurns([sessionId]);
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
        opening.set(pending, input.placement);
        return pending.finally(() => opening.delete(pending));
    };

    function takeUpRunningTurns(sessionIds?: readonly string[]) {
        return takeUpRunningHomeCloudTurns({
            sessionIds, openPublisher, signal: lifetime.signal, reportCleanupFailure: params.reportCleanupFailure,
        });
    }

    function readLocalPublisher(placement: HomeSessionRuntimePlacement): Publisher | undefined {
        const publisher = active.get(placement.sessionId);
        if (publisher?.authority.homeId === placement.homeId && publisher.authority.accountId === placement.accountId) {
            return publisher;
        }
    }

    async function readActive(placement: HomeSessionRuntimePlacement, signal?: AbortSignal,
        publisher = readLocalPublisher(placement)): Promise<Publisher | undefined> {
        if (!publisher || publisher.signal.aborted || signal?.aborted) return undefined;
        const current = await inReadSnapshot(tx => hasExactCurrentPublisherAuthorityInTx(
            tx, publisher.authority, placement.accountId, placement.sessionId, undefined, { admittedWork: true },
        ), { signal, transactionClass: 'home-cloud-active-publisher' });
        return current && !publisher.signal.aborted ? publisher : undefined;
    }

    function beginCancellation(publisher: Publisher, requester: HomeCloudRequester, signal: AbortSignal,
        scope: 'turn' | 'session', options?: Parameters<Publisher['opened']['runtime']['cancelTurn']>[1]) {
        const { opened } = publisher;
        // A lifecycle Stop needs the vendor's reply before it can retire the publisher.
        const dispatched = opened.canObserveStopDispatch && !options?.settleOnProviderAcceptance
            ? Promise.withResolvers<void>() : undefined;
        let providerStopAccepted = false;
        let reply: 'acknowledged' | 'answered' | undefined;
        const cancellation = opened.runAdmittedEffect(requester, signal, async () => {
            const turnId = opened.runtime.readActiveTurnId();
            try {
                if (scope === 'turn') publisher.stopPendingInput();
                await opened.runtime.cancelTurn('user', options);
            } catch (error) {
                const late = reply === 'acknowledged';
                reply = 'answered';
                if ((scope === 'session' || late) && isPluginError(error)
                    && error.code !== 'session_publisher_authority_lost') {
                    // The invocation still owns the credentials used to redact the vendor's reply.
                    if (turnId && opened.runtime.readActiveTurnId() === turnId) {
                        await opened.publication.publishStopRefusal(error, requester.requestId).catch(params.reportCleanupFailure);
                    }
                    // Session-wide Stop for pause-based vendors retires Home and lets the next publisher observe the turn.
                    if (scope === 'turn' || !opened.stopTargetsRun) return;
                }
                throw error;
            }
        }, dispatched && {
            onHttpDispatch: dispatched.resolve,
            onProviderStopAccepted: () => { providerStopAccepted = true; },
        }).then(
            () => {
                reply = 'answered';
                return { status: 'answered' } as const;
            },
            (error: unknown) => {
                reply = 'answered';
                return { status: 'failed', error } as const;
            },
        );
        return {
            // The direct transport reports when Stop reaches the vendor. The Broker reports its result.
            dispatched: dispatched ? Promise.race([dispatched.promise, cancellation]) : cancellation,
            async outcome() {
                // Once accepted, finish the local receipt write.
                if (!dispatched || providerStopAccepted || reply === 'answered') return await cancellation;
                reply = 'acknowledged';
                return { status: 'pending' } as const;
            },
            async finish() {
                const outcome = await cancellation;
                if (outcome.status === 'failed') params.reportCleanupFailure(outcome.error);
            },
        };
    }

    async function stopAndClose(publisher: Publisher, requester: HomeCloudRequester, stop?: SessionExplicitStopV1): Promise<SessionStopResult> {
        if (publisher.retainedTurnReady) await publisher.retainedTurnReady;
        if (stop) await publisher.opened.recordStopHold(stop);
        const { opened } = publisher;
        const { sessionId } = publisher.authority;
        // Closing the Session would lose a person's Stop that still waits for its turn to start.
        const cancellation = beginCancellation(publisher, requester, publisher.signal, 'session', {
            waitForStart: stop !== undefined,
            settleOnProviderAcceptance: !stop && opened.stopTargetsRun,
        });
        await cancellation.dispatched;
        await opened.publishTurnProgress(null);
        await opened.publication.drain().catch(params.reportCleanupFailure);
        const outcome = await cancellation.outcome();
        if (outcome.status === 'failed') {
            const { error } = outcome;
            // Losing the publisher fence still bars the close.
            if (publisher.signal.aborted || !isPluginError(error) || error.code === 'session_publisher_authority_lost') throw error;
            params.reportCleanupFailure(error);
        }
        const finishCancellation = outcome.status === 'pending' ? cancellation.finish() : undefined;
        // A session-wide Stop may still be ending this turn. Leave it for the next publisher to observe.
        const disconnected = outcome.status === 'failed' || (finishCancellation && opened.stopTargetsRun);
        const closed = await release(publisher, requester.requestId, 'session_closed',
            disconnected ? true : undefined, finishCancellation);
        if (closed.status === 'closed' || closed.status === 'closed_replay') return { sessionId, stopped: true };
        if (closed.status === 'already_inactive') {
            return { sessionId, stopped: false, stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } };
        }
        return { sessionId, stopped: false, stopOutcome: {
            status: 'stopped_projection_unconfirmed', reason: 'relay_inactive_not_observed',
        } };
    }

    return {
        openPublisher,
        takeUpRunningTurns,
        async stopPublisher(input: Readonly<{
            placement: HomeSessionRuntimePlacement;
            requester: HomeCloudRequester;
            stop?: SessionExplicitStopV1;
            signal: AbortSignal;
        }>): Promise<SessionStopResult> {
            const { placement, requester, signal, stop } = input;
            const { sessionId } = placement;
            signal.throwIfAborted();
            const observedPublisher = readLocalPublisher(placement);
            const underway = observedPublisher && stops.get(observedPublisher);
            if (underway) return await underway;

            let publisher = observedPublisher && await readActive(placement, signal, observedPublisher);
            // The checked generation may have closed while its concurrent Stop was underway.
            const joined = observedPublisher && stops.get(observedPublisher);
            if (joined) return await joined;
            const opensToStop = !publisher;
            if (!publisher) {
                const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: placement.accountId });
                if (metadata.active) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
                const runtime = metadata.ownerEnvelope.v.runtime;
                if (!metadata.runningTurnId || runtime?.cloudStopAcceptedTurnId === metadata.runningTurnId) {
                    return { sessionId, stopped: false, stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } };
                }
                await takeUpRunningHomeCloudTurns({
                    sessionIds: [sessionId], openPublisher, signal, reportCleanupFailure: params.reportCleanupFailure, stopRequester: requester,
                });
                // Opened a moment ago for this Stop. From here on only the release below may end it, also when the request goes away.
                publisher = readLocalPublisher(placement);
                if (!publisher) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
                const recoveredStop = stops.get(publisher);
                if (recoveredStop) return await recoveredStop;
            }
            const stopping = publisher;
            const operation = Promise.resolve().then(() => stopAndClose(stopping, requester, stop));
            stops.set(stopping, operation);
            try {
                return await operation;
            } catch (error) {
                stops.delete(stopping);
                // Nothing else may use what this Stop opened for itself.
                if (opensToStop) await release(stopping, requester.requestId).catch(params.reportCleanupFailure);
                throw error;
            }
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
                    const cancellation = beginCancellation(publisher, input.requester, input.signal ?? signal, 'turn');
                    await cancellation.dispatched;
                    await opened.publication.drain().catch(params.reportCleanupFailure);
                    const outcome = await cancellation.outcome();
                    if (outcome.status === 'failed') throw outcome.error;
                    if (outcome.status === 'pending') void cancellation.finish();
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
            const { placement, signal } = input;
            if (!readLocalPublisher(placement) && !signal?.aborted) {
                // Reachability can be published while the admitted native Open is still settling.
                const pending = [];
                for (const [registration, target] of opening) {
                    if (target.sessionId === placement.sessionId && target.homeId === placement.homeId
                        && target.accountId === placement.accountId) pending.push(registration);
                }
                if (pending.length) await raceWithAbort(Promise.allSettled(pending), signal);
            }
            const publisher = await readActive(placement, signal);
            if (!publisher) return { status: 'unavailable', code: 'target_unavailable' };
            return await publisher.opened.observeAdmittedTranscript(input.requester, input.signal ?? publisher.signal);
        },
        async close() {
            unsubscribePending();
            lifetime.abort();
            await Promise.allSettled(opening.keys());
            await Promise.all([...active.values()].map(publisher =>
                release(publisher, publisher.authority.publisherGeneration.toString()).catch(params.reportCleanupFailure)));
        },
    };
}
