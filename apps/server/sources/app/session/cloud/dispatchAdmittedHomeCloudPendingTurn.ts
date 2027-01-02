import {
    bindSessionProviderInputOutcome,
    createSessionProviderInputOutcomeNormalizer,
    projectSessionProviderInputRuntimeIssue,
    readSessionProviderAcceptedDeliveryFacts,
    resolveSessionProviderInputBlockReason,
    type SessionProviderInputOutcome,
} from '@happier-dev/agent-session-host/providerInputOutcome';
import type { AgentSessionInputFilesService } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';
import { INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { projectUsageSessionMessageTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';

import { readAdmittedHomeSessionInputPicture, readAdmittedHomeSessionInputPictureBytes } from '@/app/session/inputPictures/homeSessionInputPictures';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { blockPendingDelivery, resolveAcceptedPendingDelivery } from '@/app/session/pending/pendingMessageService';
import { publishAcceptedPendingSettlement, publishBlockedPendingDelivery } from '@/app/session/pending/publishPendingSettlement';

import type { HomeCloudPendingInput } from './drainHomeCloudPendingInputs';
import type { openAdmittedHomeCloudPublisher } from './openAdmittedHomeCloudPublisher';
import type { prepareProtectedHomeCloudPendingTurn } from './prepareProtectedHomeCloudPendingTurn';

type OpenedPublisher = Awaited<ReturnType<typeof openAdmittedHomeCloudPublisher>>;
type AdmittedTurn = Extract<ReturnType<typeof prepareProtectedHomeCloudPendingTurn>, { kind: 'admit' }>;

async function persistHomeCloudProviderInputOutcome(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    outcome: Exclude<SessionProviderInputOutcome, { kind: 'custody_observed' }>;
    reportPublicationFailure(error: unknown): void;
    awaitTurnBegin(turnId: string): Promise<void>;
}>): Promise<void> {
    const { publisher, outcome, reportPublicationFailure } = params;
    const { sessionId, accountId: actorUserId } = publisher;
    const target = { actorUserId, sessionId, publisherAuthority: publisher, localId: outcome.localId };
    if (outcome.kind === 'accepted') {
        const accepted = readSessionProviderAcceptedDeliveryFacts(outcome);
        if (accepted?.delivery.kind === 'newTurn') await params.awaitTurnBegin(accepted.delivery.turnId);
        const result = await resolveAcceptedPendingDelivery({
            ...target,
            ...(accepted ? {
                acceptedTurn: accepted.delivery,
                acceptedDelivery: { t: 'plain', v: accepted },
                usageTimingV1: projectUsageSessionMessageTimingV1({
                    sessionId, message: { id: outcome.localId, localId: outcome.localId, acceptedDelivery: accepted },
                }),
            } : {}),
        });
        if (result.ok || result.error !== 'turn-publication-pending') {
            await publishAcceptedPendingSettlement({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
            if (!result.ok) throw new PluginError({ code: result.error });
            return;
        }
    }
    // An accepted input whose Turn cannot be recorded keeps its existing Send as New recovery.
    const reason = outcome.kind === 'accepted' ? 'delivery_outcome_uncertain' : resolveSessionProviderInputBlockReason(outcome);
    const runtimeIssueV1 = projectSessionProviderInputRuntimeIssue(outcome, Date.now());
    const result = await blockPendingDelivery({ ...target, reason, runtimeIssueV1 });
    await publishBlockedPendingDelivery({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
    if (!result.ok) throw new PluginError({ code: result.error });
}

export async function settleStoppedHomeCloudPendingInput(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    localId: string;
    reportPublicationFailure(error: unknown): void;
}>): Promise<void> {
    await persistHomeCloudProviderInputOutcome({
        publisher: params.publisher, reportPublicationFailure: params.reportPublicationFailure,
        awaitTurnBegin: async () => {},
        outcome: {
            kind: 'rejected_before_effect', localId: params.localId, userMessageSeq: null,
            reason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE, retryable: false,
            diagnostic: { code: INPUT_STOPPED_BEFORE_READ, severity: 'warning' },
        },
    });
}

/** Run one settled input with its own requester and the current publisher's native lifecycle. */
export async function dispatchAdmittedHomeCloudPendingTurn(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    opened: OpenedPublisher;
    turn: AdmittedTurn;
    sessionSelection: Awaited<ReturnType<OpenedPublisher['readDispatchSelection']>>['sessionSelection'];
    localId: string;
    userMessageSeq: number;
    signal: AbortSignal;
    pendingInput?: HomeCloudPendingInput;
    wakePendingMaterialization(): void;
    reportPublicationFailure(error: unknown): void;
}>): Promise<void> {
    const { publisher, opened, turn, localId, userMessageSeq, signal, pendingInput, reportPublicationFailure } = params;
    const { runtime, publication } = opened;
    const { pictureUploadIds } = turn;
    const readCustodiedPicture = <T>(read: (input: Parameters<typeof readAdmittedHomeSessionInputPicture>[0]) => Promise<T>,
        uploadId: string, pictureSignal?: AbortSignal) => pictureUploadIds?.includes(uploadId)
        ? read({
            actorAccountId: turn.requester.accountId, sessionId: publisher.sessionId,
            localId: turn.pictureCustodyLocalId ?? localId,
            uploadId, signal: pictureSignal,
        })
        : Promise.resolve(null);
    const readVerifiedImage: AgentSessionInputFilesService['readVerifiedImage'] | undefined = pictureUploadIds
        && ((input, options) => input.kind === 'localImage' && input.path === input.id
            ? readCustodiedPicture(readAdmittedHomeSessionInputPicture, input.id, options?.signal)
            : Promise.resolve(null));
    await opened.runAdmittedEffect(turn.requester, signal, async () => {
        signal.throwIfAborted();
        pendingInput?.signal.throwIfAborted();
        const configuration = params.sessionSelection
            ? await runtime.updateSessionRuntimeConfig({ sessionSelection: params.sessionSelection })
                .finally(() => pendingInput?.signal.throwIfAborted())
            : undefined;
        if (configuration && configuration.status !== 'applied') {
            await persistHomeCloudProviderInputOutcome({
                publisher, reportPublicationFailure, awaitTurnBegin: async () => {},
                outcome: {
                    kind: 'rejected_before_effect', localId, userMessageSeq,
                    reason: 'runtime_config_blocked', retryable: true,
                    diagnostic: configuration.diagnostic ?? {
                        code: configuration.reason ?? 'native_agent_configuration_unsupported', severity: 'error',
                    },
                },
            });
            return;
        }
        const turnEnded = new AbortController();
        const publicationSignal = AbortSignal.any([signal, turnEnded.signal]);
        let settlementTail = Promise.resolve();
        let settlementFailure: Readonly<{ error: unknown }> | undefined;
        const observe = createSessionProviderInputOutcomeNormalizer({
            getTarget: () => ({
                sessionId: publisher.sessionId,
                hasPendingProviderInput: candidate => candidate === localId,
                observeProviderInputSettlement(outcome) {
                    if (outcome.kind === 'custody_observed' || outcome.userMessageSeq !== userMessageSeq) return;
                    settlementTail = settlementTail.then(() => persistHomeCloudProviderInputOutcome({
                        publisher, outcome, reportPublicationFailure,
                        awaitTurnBegin: turnId => publication.awaitTurnBegin(turnId, publicationSignal),
                    })).catch(error => {
                        settlementFailure ??= { error };
                    });
                    return settlementTail;
                },
            }),
        });
        const unsubscribe = bindSessionProviderInputOutcome({
            runtime, observe, wakePendingMaterialization: params.wakePendingMaterialization,
        });
        try {
            signal.throwIfAborted();
            pendingInput?.signal.throwIfAborted();
            // The native runtime takes custody synchronously when sendTurnPrompt starts.
            pendingInput?.release();
            let turnFailure: Readonly<{ error: unknown }> | undefined;
            try {
                await runtime.sendTurnPrompt(turn.text, {
                    localId, userMessageSeq, causalPermissionAuthority: turn.causalPermissionAuthority,
                    ...(pictureUploadIds ? { structuredInput: { v: 1, imageInputs: pictureUploadIds.map(id => ({
                        kind: 'localImage' as const, id, path: id,
                    })) } } : {}),
                });
                await runtime.waitForTurnCompletion();
            } catch (error) {
                turnFailure = { error };
            }
            // Join any begin that the lifecycle already received, even when its write is still queued.
            const projection = await Promise.allSettled([publication.drain()]);
            turnEnded.abort();
            await settlementTail;
            const projectionFailure = projection[0]?.status === 'rejected' ? { error: projection[0].reason } : undefined;
            const failure = turnFailure ?? settlementFailure ?? projectionFailure;
            if (turnFailure && settlementFailure) reportPublicationFailure(settlementFailure.error);
            if ((turnFailure || settlementFailure) && projectionFailure) {
                reportPublicationFailure(projectionFailure.error);
            }
            if (failure) throw failure.error;
        } finally {
            unsubscribe();
        }
    }, undefined, readVerifiedImage, pictureUploadIds && (async (id, signal) =>
        (await readCustodiedPicture(readAdmittedHomeSessionInputPictureBytes, id, signal))?.bytes ?? null));
}
