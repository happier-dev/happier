import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionExplicitStopV1FromMetadata, resolveSessionAutoResumeAdmissionV1, resolveSessionResumeControlIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { eventRouter } from '@/app/events/eventRouter';
import { readSessionManagerInTx } from '@/app/session/follow/sessionManagerService';
import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { blockPendingDelivery } from '@/app/session/pending/pendingMessageService';
import { publishBlockedPendingDelivery } from '@/app/session/pending/publishPendingSettlement';
import { db } from '@/storage/db';

import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import { projectHomeCloudActionContext, type HomeCloudRequester } from './homeCloudRequester';
import { readHomeCloudRunningTurns } from './homeCloudTurnPort';
import { prepareAdmittedHomeCloudRuntime, readRetainedHomeCloudSelection } from './prepareAdmittedHomeCloudRuntime';
import { recoverAdmittedHomeCloudStart } from './retryAdmittedHomeCloudStart';
import type { OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';

/** Reopen after Session admission using the committed Session's runtime and credential selection. */
export async function reopenAdmittedHomeCloudSession(params: Readonly<{
    placement: HomeSessionRuntimePlacement;
    requester: HomeCloudRequester;
    context: ActionExecutorContext;
    manager: Readonly<{ sessionId: string }> | null;
    continuingAdmittedBrokerWork?: true;
    signal: AbortSignal;
    openPublisher: OpenHomeCloudPublisher;
    reportCleanupFailure(error: unknown): void;
}>) {
    const { placement, requester, signal, reportCleanupFailure } = params;
    const { sessionId, accountId: ownerAccountId, homeId } = placement;
    signal.throwIfAborted();
    const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId });
    const runtimeMetadata = metadata.ownerEnvelope.v.runtime ?? {};
    const control = resolveSessionResumeControlIntent({
        rawSession: { id: sessionId, manager: params.manager,
            share: requester.accountId === ownerAccountId ? null : 'another person' },
        metadata: runtimeMetadata,
        actionContext: projectHomeCloudActionContext(requester, params.context),
        admittedSessionCaller: requester.sessionActionOrigin?.caller,
    });
    if (control === 'held_by_person' || control === 'session_archived') {
        return { ok: false, errorCode: control, error: control } as const;
    }
    // Only these go on; any other answer refuses.
    if (control !== 'person' && control !== 'manager' && control !== 'automatic') {
        return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${SESSION_OPEN_ACTION_ID_V1}`,
            details: { cause: 'action_scope_restricted' } } as const;
    }
    const opened = { ok: true, result: { ok: true, status: 'opened', sessionId, serverId: homeId,
        address: { sessionId, serverId: homeId } } } as const;
    if (metadata.active) {
        eventRouter.announceSessionInputReplyChange({ sessionId, queuedPending: true });
        return opened;
    }
    if (await recoverAdmittedHomeCloudStart({ ...params, metadata })) return opened;
    const selection = readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, metadata.hasTurn);
    if (!selection) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
    const [runningTurn] = metadata.runningTurnId
        ? await readHomeCloudRunningTurns([{ sessionId, turnId: metadata.runningTurnId }])
        : [];
    const prepared = await prepareAdmittedHomeCloudRuntime({
        ...selection, ownerAccountId, signal, reportCleanupFailure,
        accountEncryptionMode: metadata.accountEncryptionMode,
        continuingAdmittedBrokerWork: params.continuingAdmittedBrokerWork,
    });
    // The publisher owns the prepared Agent when Open starts, including on failure.
    const stop = readSessionExplicitStopV1FromMetadata(runtimeMetadata);
    await params.openPublisher({
        placement, expectedPublisherGeneration: metadata.publisherGeneration, prepared,
        metadata, requester, openSignal: signal,
        runningTurn: runningTurn && { turnId: runningTurn.turnId, agentTurnId: runningTurn.agentTurnId },
        ...(stop && 'requestId' in stop ? { resumedStopRequestId: stop.requestId } : {}),
    });
    return opened;
}

/** The saved Pending row outlives the HTTP request that released it. */
export function scheduleIdleHomeCloudWake(params: Omit<Parameters<typeof wakeIdleHomeCloudSession>[0], 'signal'>): void {
    const { signal } = new AbortController();
    void wakeIdleHomeCloudSession({ ...params, signal, context: { ...params.context, signal } }).catch(params.reportCleanupFailure);
}

/**
 * A waiting message starts a cloud Session whose runtime ended without anybody stopping it, as when Home restarted.
 * Opening drains the waiting message. A Session somebody stopped keeps it until they resume.
 * When the start fails, the message stays and says why.
 */
export async function wakeIdleHomeCloudSession(
    params: Omit<Parameters<typeof reopenAdmittedHomeCloudSession>[0], 'manager'> & Readonly<{ localId: string }>,
): Promise<void> {
    const { sessionId, accountId: ownerAccountId } = params.placement;
    const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId });
    if (metadata.active || resolveSessionAutoResumeAdmissionV1({
        metadata: metadata.ownerEnvelope.v.runtime ?? {}, machineAvailable: true, authorityAvailable: true,
    }) !== 'eligible') return;
    if (!readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, metadata.hasTurn)) {
        await sayWhyItWaits({ reason: 'session_input_target_unavailable' });
        return;
    }
    // Another person's Agent starts it only when its Session leads this one.
    const manager = params.requester.sessionActionOrigin ? await readSessionManagerInTx(db, sessionId) : null;
    const reopened = await reopenAdmittedHomeCloudSession({ ...params,
        manager: manager?.destinationSessionId ? { sessionId: manager.destinationSessionId } : null,
    }).catch(async (error: unknown) => {
        // When another start won, its publisher sends the message.
        if (!(await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId })).active) {
            await sayWhyItWaits({ reason: 'provider_rejected_before_acceptance', runtimeIssueV1: isPluginError(error) ? {
                v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: Date.now(), code: error.code,
            } : undefined }).catch(params.reportCleanupFailure);
        }
        throw error;
    });
    if (!reopened.ok && reopened.errorCode === 'unsupported_action') {
        await sayWhyItWaits({ reason: 'provider_rejected_before_acceptance', runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            occurredAt: Date.now(), code: reopened.errorCode,
        } });
    }

    async function sayWhyItWaits(why: Pick<Parameters<typeof blockPendingDelivery>[0], 'reason' | 'runtimeIssueV1'>) {
        const result = await blockPendingDelivery({
            actorUserId: ownerAccountId, sessionId, localId: params.localId, onlyIfUnclaimed: true, ...why,
        });
        if (!result.ok && (result.error === 'delivery-settlement-conflict' || result.error === 'not-found')) return;
        await publishBlockedPendingDelivery({ actorUserId: ownerAccountId, sessionId, result });
        if (!result.ok) throw new PluginError({ code: result.error, effectAttempted: false });
    }
}
