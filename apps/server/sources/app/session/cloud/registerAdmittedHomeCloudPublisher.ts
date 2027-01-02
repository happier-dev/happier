import { describeCloudInitialReceiptUnknown } from '@happier-dev/agent-session-host/providerInputOutcome';
import { PluginError } from '@happier-dev/plugin-sdk';

import { publishSessionPublisherReachability } from '@/app/presence/publishSessionPublisherReachability';
import type { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';

import { dispatchAdmittedHomeCloudPendingTurn } from './dispatchAdmittedHomeCloudPendingTurn';
import { drainHomeCloudPendingInputs } from './drainHomeCloudPendingInputs';
import type { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import { openAdmittedHomeCloudPublisher } from './openAdmittedHomeCloudPublisher';

type Presence = Pick<ReturnType<typeof createSessionPublisherPresence>, 'registerHomePublisher' | 'closeHomePublisher'>;

type RegisteredOpenInput = Parameters<typeof openAdmittedHomeCloudPublisher>[0];
export type OpenHomeCloudPublisher = (params: Pick<RegisteredOpenInput, 'prepared' | 'requester' | 'resumedStopRequestId'>
    & Readonly<{
        openSignal?: AbortSignal;
        placement: HomeSessionRuntimePlacement;
        expectedPublisherGeneration: bigint;
        metadata?: Awaited<ReturnType<typeof readAdmittedHomeCloudOwnerMetadata>>;
        beforeOpen?(authority: HomeSessionPublisherAuthority): Promise<void>;
        /** The retained vendor turn this requester is admitted to take up. */
        runningTurn?: Readonly<{
            turnId: string; agentTurnId: string;
            /** Opened by a Stop, which also closes it. What waits stays where it is until somebody resumes the Session. */
            onlyToStop?: true;
        }>;
    }>) => Promise<void>;

/** Adopt the registered generation before the admitted Open reaches the vendor. */
export async function registerAdmittedHomeCloudPublisher(params: Omit<Parameters<typeof openAdmittedHomeCloudPublisher>[0], 'authority'> & Readonly<{
    presence: Presence;
    isStopping(authority: HomeSessionPublisherAuthority): boolean;
    beforeOpen?: Parameters<OpenHomeCloudPublisher>[0]['beforeOpen'];
    placement: HomeSessionRuntimePlacement;
    expectedPublisherGeneration: bigint;
    runningTurn?: Parameters<OpenHomeCloudPublisher>[0]['runningTurn'];
}>) {
    const { presence, placement, expectedPublisherGeneration, runningTurn, beforeOpen, isStopping, ...open } = params;
    const { sessionId, accountId: publisherAccountId } = placement;
    const { signal: hostSignal, openSignal, requester, reportCleanupFailure } = open;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([hostSignal, lifetime.signal]);
    let authority: HomeSessionPublisherAuthority | undefined;
    let openOwnsCleanup = false;
    try {
        signal.throwIfAborted();
        openSignal.throwIfAborted();
        const registered = await presence.registerHomePublisher({
            ...placement, expectedPublisherGeneration,
            ...(open.prepared.providerSessionId === undefined
                ? { uncertainInputIssueV1: describeCloudInitialReceiptUnknown(Date.now()) } : {}),
        }, {
            state: 'unknown', activeCount: 0,
        });
        if (registered.status === 'rejected') throw new PluginError({ code: registered.reason, effectAttempted: false });
        authority = { ...placement, publisherGeneration: registered.publisherGeneration };
        if (beforeOpen) await beforeOpen(authority);
        void publishSessionAfterCommit(sessionId, 'Runtime registered', () => publishSessionPublisherReachability({
            sessionId, publisherAccountId, result: registered,
        }));
        // The native Open now owns prepared plugin cleanup, including partial Open failure.
        openOwnsCleanup = true;
        const opened = await openAdmittedHomeCloudPublisher({
            ...open, authority, signal, onlyToStop: runningTurn?.onlyToStop,
        });
        const publisher = authority;
        let closing: Promise<Awaited<ReturnType<Presence['closeHomePublisher']>>> | undefined;
        function close(
            reason: Parameters<typeof opened.runtime.resetOrDisposeRuntime>[0], mutationId: string, publisherDisconnected?: true,
            finishCancellation?: Promise<void>,
        ) {
            closing ??= Promise.resolve().then(async () => {
                if (!finishCancellation) lifetime.abort();
                try {
                    return await presence.closeHomePublisher(publisher, mutationId, publisherDisconnected);
                } finally {
                    await Promise.resolve().then(() => opened.publication.dispose()).catch(reportCleanupFailure);
                    await Promise.resolve().then(() => opened.publications.dispose()).catch(reportCleanupFailure);
                    const dispose = async () => {
                        lifetime.abort();
                        await opened.runtime.resetOrDisposeRuntime(reason).catch(reportCleanupFailure);
                    };
                    // Retire publication now. An already dispatched Stop may finish under the Home's lifetime.
                    if (finishCancellation) void finishCancellation.finally(dispose).catch(reportCleanupFailure);
                    else await dispose();
                }
            });
            return closing;
        }
        // Wait for the recovered turn to reach the native runtime before asking it to cancel.
        const retainedTurnReady = runningTurn && (runningTurn.onlyToStop || open.prepared.brokerStartOperationId)
            ? Promise.withResolvers<void>() : undefined;
        if (retainedTurnReady) {
            const unsubscribe = opened.runtime.subscribeRuntimeEvents(event => {
                if (event.kind === 'runtime-ended'
                    || (event.kind === 'turn-start' && event.turnId === runningTurn?.turnId)) retainedTurnReady.resolve();
            });
            const onAbort = () => retainedTurnReady.resolve();
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
            void retainedTurnReady.promise.then(() => {
                unsubscribe();
                signal.removeEventListener('abort', onAbort);
            });
        }
        // Only the turn itself goes to the runtime; `onlyToStop` stays in this Home.
        let turnToTakeUp = runningTurn && { turnId: runningTurn.turnId, agentTurnId: runningTurn.agentTurnId };
        let pendingWake = false;
        let drainingPending = false;
        let pendingInput: AbortController | undefined;
        function beginPendingInput() {
            const input = new AbortController();
            pendingInput = input;
            return {
                signal: input.signal,
                release() {
                    if (pendingInput === input) pendingInput = undefined;
                },
            };
        }
        const canDrainPending = () => !runningTurn?.onlyToStop && !closing && !signal.aborted && !isStopping(publisher);
        function wakePending() {
            if (closing || signal.aborted) return;
            pendingWake = true;
            if (drainingPending) return;
            drainingPending = true;
            void (async () => {
                try {
                    // What waits is sent after the running turn, as ever.
                    const takesUp = turnToTakeUp;
                    turnToTakeUp = undefined;
                    if (takesUp) await opened.takeUpTurn(takesUp).catch(error => {
                        if (!signal.aborted) reportCleanupFailure(error);
                    }).finally(() => retainedTurnReady?.resolve());
                    while (pendingWake && canDrainPending()) {
                        pendingWake = false;
                        await drainHomeCloudPendingInputs({
                            publisher, signal, canClaimNext: canDrainPending, beginPendingInput,
                            dispatchTurn: turn => dispatchAdmittedHomeCloudPendingTurn({
                                ...turn, publisher, opened, signal, wakePendingMaterialization: wakePending,
                                reportPublicationFailure: reportCleanupFailure,
                            }),
                            readPermissionCeiling: () => opened.permissionCeiling,
                            readDispatchSelection: opened.readDispatchSelection,
                            reportPublicationFailure: reportCleanupFailure,
                        }).then(async () => {
                            if (!pendingWake && canDrainPending()) await opened.publication.announceReady();
                        }).catch(error => {
                            if (!signal.aborted) reportCleanupFailure(error);
                        });
                    }
                } finally {
                    drainingPending = false;
                }
            })();
        }
        // Open reconciles accepted input even when its wake happened while stopped.
        wakePending();
        return {
            authority, opened, signal, close, wakePending, retainedTurnReady: retainedTurnReady?.promise,
            stopPendingInput: () => pendingInput?.abort(),
        };
    } catch (error) {
        lifetime.abort();
        if (authority) await presence.closeHomePublisher(authority, requester.requestId).catch(reportCleanupFailure);
        if (!openOwnsCleanup) await open.prepared.agent.dispose().catch(reportCleanupFailure);
        throw error;
    }
}
