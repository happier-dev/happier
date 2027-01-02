import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readSessionMessageModelSelectionV1, resolveOwnerMessageModelPrecedence } from '@happier-dev/protocol/providers/model-selection';
import { isSessionModelRefSourceBound, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import {
    SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1,
    SESSION_MODEL_CHOICE_BY_OWNER_V1,
} from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import type { SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionStoredMessageContent } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { AsyncLocalStorage } from 'node:async_hooks';

import { createNativeAgentSessionPublications } from '@happier-dev/agent-session-host/nativeAgentSessionPublications';
import type { PluginInvocationLogSink } from '@happier-dev/agent-session-host/pluginLogger';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { AgentSessionHostServices, AgentSessionInputFilesService, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { ingestUsageEvent } from '@/app/usage/ingestUsageEvent';
import { createEmptyUsageCost } from '@happier-dev/protocol/usage/usageAggregation';
import { usageAccountingProjectionKey } from '@/app/usage/query/usageAccountingProjectionKey';

import { createAdmittedHomeCloudInvocation } from './createAdmittedHomeCloudInvocation';
import { createHomeCloudInvocationServices, type HomeCloudStopObservation } from './homeCloudInvocationServices';
import { bindHomeCloudMetadataPublication, readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import { createHomeCloudPublication } from './homeCloudPublication';
import type { HomeCloudRequester } from './homeCloudRequester';
import { openHomeBrokerCloudRuntime, type ReadBrokerPictureBytes } from './openHomeBrokerCloudRuntime';
import { openHomeCloudNativeSession } from './openHomeCloudNativeSession';
import type { prepareAdmittedHomeCloudRuntime } from './prepareAdmittedHomeCloudRuntime';
import { projectHomeCloudOpenConfiguration } from './projectHomeCloudOpenConfiguration';

type NativePublisherOptions = Parameters<typeof openHomeCloudNativeSession>[0];
type PublicationOptions = Parameters<typeof createHomeCloudPublication>[0];
type OpenRequest = NativePublisherOptions['request'];

/** Attach the shared native Session lifecycle to an already registered Home publisher. */
export async function openAdmittedHomeCloudPublisher(params: Readonly<{
    authority: HomeSessionPublisherAuthority;
    prepared: Awaited<ReturnType<typeof prepareAdmittedHomeCloudRuntime>>;
    metadata: Awaited<ReturnType<typeof readAdmittedHomeCloudOwnerMetadata>>;
    requester: HomeCloudRequester;
    signal: AbortSignal;
    openSignal: AbortSignal;
    resumedStopRequestId?: string;
    onlyToStop?: true;
    operations: NativePublisherOptions['operations'];
    features: AgentSessionHostServices['features'];
    logSink: PluginInvocationLogSink;
    classifyTurnFailure: PublicationOptions['classifyTurnFailure'];
    poolTransport?: PublicationOptions['poolTransport'];
    onRuntimeEnded(recoverReply?: true): void;
    reportCleanupFailure(error: unknown): void;
}>) {
    const { authority, prepared, metadata, signal } = params;
    const { agent, descriptor, connectedAccounts } = prepared;
    let credentialSelection = prepared.credentialSelection;
    const { brokerStartOperationId } = prepared;
    const brokerInvocation = brokerStartOperationId
        ? new AsyncLocalStorage<{ requester: HomeCloudRequester; readPictureBytes?: ReadBrokerPictureBytes }>()
        : undefined;
    const { localId, identity } = agent;
    const contribution = { pluginId: identity.pluginId, localId };
    const occurrenceId = authority.sessionId + ':' + authority.publisherGeneration.toString();
    const invocationServices = createHomeCloudInvocationServices({
        plugin: { id: identity.pluginId, version: identity.pluginVersion },
        contribution: { id: localId, qualifiedId: buildQualifiedPluginContributionKey(contribution) },
        occurrenceId,
        signal,
        logSink: params.logSink,
    });
    const runAdmittedEffect = <T>(requester: HomeCloudRequester, effectSignal: AbortSignal,
        effect: () => T | Promise<T>, stop?: HomeCloudStopObservation,
        readVerifiedImage?: AgentSessionInputFilesService['readVerifiedImage'], readPictureBytes?: ReadBrokerPictureBytes): Promise<T> => {
        if (brokerInvocation) return brokerInvocation.run({ requester, readPictureBytes }, async () => await effect());
        if (!credentialSelection) throw new Error('Expected admitted Home Cloud credential');
        return invocationServices.run(createAdmittedHomeCloudInvocation({
            agent, publisher: authority, credentialSelection, requester, occurrenceId,
            onCredentialRenewed: (pin) => { if (credentialSelection) credentialSelection = { ...credentialSelection, ...pin }; },
            signal: AbortSignal.any([signal, effectSignal]),
            logger: invocationServices.services.logger,
        }), effect, stop, readVerifiedImage);
    };
    const metadataPublication = bindHomeCloudMetadataPublication({
        publisher: authority, agentId: identity.agentId, reportPublicationFailure: params.reportCleanupFailure,
    });
    const publication = createHomeCloudPublication({
        publisher: authority,
        agentId: identity.agentId,
        publishProviderSessionId: metadataPublication.publishProviderSessionId,
        reportPublicationFailure: params.reportCleanupFailure,
        publishTurnProgress: metadataPublication.publishTurnProgressBestEffort,
        reopensRetainedSession: prepared.providerSessionId !== undefined,
        provider: identity.agentId,
        signal,
        protectProviderContent: brokerStartOperationId ? value => value : invocationServices.protectProviderContent,
        readAdmittedRequester: brokerInvocation ? () => brokerInvocation.getStore()?.requester : invocationServices.readAdmittedRequester,
        poolTransport: params.poolTransport,
        classifyTurnFailure: params.classifyTurnFailure,
        onRuntimeEnded: params.onRuntimeEnded,
    });
    const publications = createNativeAgentSessionPublications({
        session: metadataPublication,
        isCurrent: () => !signal.aborted,
        signal,
        supportsInFlightSteer: agent.capabilities.sessions.delivery.includes('steer'),
    });
    if (!brokerStartOperationId) publications.modesSource.subscribe(metadataPublication.publishModeObservation);
    let openStarted = false;
    let runtime: Awaited<ReturnType<typeof openHomeCloudNativeSession>>['runtime'] | undefined;
    let binding: ReturnType<typeof publication.bind> | undefined;
    try {
        // The vendor owns this workspace. The Cloud request has no host filesystem path.
        const { modelRef: _modelRef, ...configuration } = projectHomeCloudOpenConfiguration(
            metadata, contribution, agent.capabilities.cloudModels === true,
        );
        const options = {
            sessionId: authority.sessionId,
            cwd: '',
            sessionDirectoryKind: 'managed',
            runtimeDescriptorV1: descriptor,
            configuration,
            connectedAccounts,
        } satisfies Pick<AgentSessionOpenRequest, 'sessionId' | 'cwd' | 'sessionDirectoryKind' | 'runtimeDescriptorV1' | 'configuration' | 'connectedAccounts'>;
        const request: OpenRequest = prepared.providerSessionId
            ? { ...options, kind: 'resume', providerSessionId: prepared.providerSessionId }
            : { ...options, kind: 'create' };
        return await runAdmittedEffect(params.requester, params.openSignal, async () => {
            openStarted = true;
            const opened = await openHomeCloudNativeSession({
                agent, request, signal, openSignal: params.openSignal, invocationServices,
                ...(brokerStartOperationId ? { openRuntime: () => openHomeBrokerCloudRuntime({
                    sessionId: authority.sessionId, startOperationId: brokerStartOperationId, signal,
                    starting: prepared.startingOnBroker,
                    readRequester: () => brokerInvocation?.getStore()?.requester,
                    publishModeObservation: metadataPublication.publishModeObservation,
                    readPictureBytes: () => brokerInvocation?.getStore()?.readPictureBytes,
                }) } : {}),
                publications,
                features: params.features,
                operations: {
                    ...params.operations,
                    cloudTranscriptOwnerAccountId: authority.accountId,
                    onProviderStopAccepted(turnId) {
                        invocationServices.notifyProviderStopAccepted();
                        return metadataPublication.recordProviderStopAccepted(turnId);
                    },
                    usagePublisher: params.onlyToStop ? undefined : {
                        observe: isCurrent => (event, attribution) => {
                            if (!isCurrent() || event.scope !== 'turn_delta' || !event.turnId || !event.tokens) return;
                            void ingestUsageEvent(authority.accountId, {
                                sessionId: authority.sessionId,
                                turnId: event.turnId,
                                agentId: identity.agentId,
                                source: event.source,
                                scope: event.scope,
                                externalKey: usageAccountingProjectionKey([authority.sessionId, event.observationId]),
                                observedAt: event.emittedAtMs,
                                isCumulative: false,
                                tokens: event.tokens,
                                cost: event.cost ?? createEmptyUsageCost(),
                                attribution,
                                metadata: { usageAccounting: {
                                    path: 'runtime',
                                    status: 'unknown',
                                    asOfMs: event.emittedAtMs,
                                    inputIncludesCache: event.accounting?.inputIncludesCache,
                                } },
                            }, params.poolTransport).then(result => {
                                if (result.status !== 200) params.reportCleanupFailure(new Error('Home turn usage could not be saved.'));
                            }).catch(params.reportCleanupFailure);
                        },
                    },
                },
                publisher: publication,
                reportCleanupFailure: params.reportCleanupFailure,
            });
            runtime = opened.runtime;
            binding = publication.bind(runtime);
            await binding.confirmOpened();
            await binding.drain();
            const { explicitTurnCancellationSupported, stopTargetsRun } = opened;
            await metadataPublication.updateAgentStateBestEffort(state => {
                const capabilities = state.capabilities ?? {};
                if ('explicitTurnCancellationSupported' in capabilities
                    && capabilities.explicitTurnCancellationSupported === explicitTurnCancellationSupported) return state;
                return { ...state, capabilities: { ...capabilities, explicitTurnCancellationSupported } };
            });
            if (params.resumedStopRequestId) {
                await metadataPublication.clearStopHold(params.resumedStopRequestId).catch(params.reportCleanupFailure);
            }
            if (brokerStartOperationId && agent.capabilities.cloudModes && !metadata.ownerEnvelope.v.runtime?.sessionModesV2) {
                metadataPublication.publishModeObservation({ modes: agent.capabilities.cloudModes });
            }
            const openedRuntime = runtime;
            const openedPublication = binding;
            return {
                runtime: openedRuntime, publication: openedPublication, publications, runAdmittedEffect,
                explicitTurnCancellationSupported, stopTargetsRun,
                canObserveStopDispatch: !brokerStartOperationId,
                recordStopHold: metadataPublication.recordStopHold,
                publishTurnProgress: metadataPublication.publishTurnProgressBestEffort,
                /** Reads a turn on that an ended process started, with the rights of the person who opened this for it. */
                async takeUpTurn(turn: Readonly<{ turnId: string; agentTurnId: string }>) {
                    const takeUp = openedRuntime.takeUpCloudTurn;
                    // A vendor with a live path of its own isn't read by Home: leave the Session as it was.
                    if (!takeUp) return params.onRuntimeEnded();
                    await runAdmittedEffect(params.requester, signal, async () => {
                        const transcriptCheckpoint = await openedPublication.restoreTurnTranscript(turn);
                        const ended = openedRuntime.waitForTurnCompletion();
                        // The Session's Stop hold is independent of the vendor's acknowledgement for this turn.
                        takeUp({
                            ...turn,
                            ...(metadata.ownerEnvelope.v.runtime?.cloudStopAcceptedTurnId === turn.turnId ? { providerStopAccepted: true } : {}),
                            ...(transcriptCheckpoint ? { transcriptCheckpoint } : {}),
                        });
                        try {
                            await ended;
                        } catch (error) {
                            await openedPublication.drain().catch(params.reportCleanupFailure);
                            throw error;
                        }
                        await openedPublication.drain();
                    });
                },
                permissionCeiling: options.configuration.permissionIntent.value ?? 'default',
                async readDispatchSelection(
                    admission?: HomeCloudRequester['brokerSendAdmission'],
                    content?: SessionStoredMessageContent,
                    inputAdmissionReceipt?: SessionInputAdmissionReceiptV1 | null,
                    sentAgainAfterRefusal = false,
                    requester?: HomeCloudRequester,
                ) {
                    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: contribution });
                    const meta = content?.t === 'plain' && isRecord(content.v) && isRecord(content.v.meta) ? content.v.meta : undefined;
                    const structured = readSessionMessageModelSelectionV1(meta);
                    const legacy = typeof meta?.model === 'string' ? meta.model.trim() : meta?.model;
                    const messageModel: SessionModelSelection | null | undefined = structured.status === 'valid' ? structured.selection
                        : legacy === null || legacy === 'default' ? null
                        : typeof legacy === 'string' && legacy ? {
                            v: 1, updatedAt: 0, ref: { agentTargetKey, modelId: legacy, providerConnectionId: null },
                        } : undefined;
                    if (structured.status === 'invalid' || (messageModel && (
                        messageModel.ref.agentTargetKey !== agentTargetKey || isSessionModelRefSourceBound(messageModel.ref)
                    ))) {
                        return { ok: false as const, code: 'model_selection_invalid',
                            preview: 'Choose a model from this Home Cloud Agent.' };
                    }
                    if (messageModel && agent.capabilities.cloudModels !== true) {
                        return { ok: false as const, code: 'native_agent_configuration_unsupported',
                            preview: 'This Home Cloud Agent does not support choosing a model.' };
                    }
                    if (brokerStartOperationId) {
                        const sessionSelection = admission?.sessionSelection;
                        const modelId = sessionSelection?.model.value;
                        const modelRef = sessionSelection
                            ? modelId ? { source: 'native' as const, modelId, agentTargetKey } : 'automatic' as const
                            : _modelRef;
                        if (messageModel !== undefined
                            && (messageModel?.ref.modelId ?? null) !== (modelRef === 'automatic' ? null : modelRef.modelId)) {
                            return { ok: false as const, code: 'model_selection_invalid',
                                preview: 'The message model differs from the model signed for this Cloud Send.' };
                        }
                        return { ok: true as const, modelRef, sessionSelection };
                    }
                    const current = await readAdmittedHomeCloudOwnerMetadata({
                        sessionId: authority.sessionId, ownerAccountId: authority.accountId,
                    });
                    const ownerChooses = inputAdmissionReceipt?.sessionRelationship !== undefined
                        && inputAdmissionReceipt.sessionRelationship !== 'owner'
                        && inputAdmissionReceipt.callerInputConstraints?.models == null;
                    const { mode, model, options, modelRef } = projectHomeCloudOpenConfiguration(
                        current, contribution, agent.capabilities.cloudModels === true, sessionModel => {
                            if (ownerChooses || messageModel === undefined) return sessionModel;
                            if ((structured.status === 'valid' || messageModel === null)
                                && requester && inputAdmissionReceipt?.issuer === 'authenticatedAccount'
                                && inputAdmissionReceipt.actorAccountId === requester.accountId
                                && inputAdmissionReceipt.sessionRelationship === 'owner'
                                && inputAdmissionReceipt.verifiedPresentUser === true
                                && !inputAdmissionReceipt.sentByEmbedVisitor && !inputAdmissionReceipt.callerInputConstraints
                                && !requester.brokerJob && !requester.brokerSendAdmission
                                && !requester.sessionActionOrigin && !requester.workflowInvocation) {
                                const precedence = resolveOwnerMessageModelPrecedence(messageModel, sessionModel, sentAgainAfterRefusal);
                                if (precedence !== 'message') return sessionModel;
                            }
                            return messageModel;
                        },
                    );
                    if (ownerChooses && messageModel !== undefined && (messageModel?.ref.modelId ?? null) !== model.value) {
                        return { ok: false as const, code: SESSION_MODEL_CHOICE_BY_OWNER_V1,
                            preview: SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1 };
                    }
                    if (modelRef !== 'automatic' && isSessionModelRefSourceBound(modelRef)) {
                        return { ok: false as const, code: 'model_selection_invalid',
                            preview: 'Choose a model from this Home Cloud Agent.' };
                    }
                    return { ok: true as const, modelRef, sessionSelection: { mode, model, options } };
                },
                async observeAdmittedTranscript(requester: HomeCloudRequester, effectSignal: AbortSignal) {
                    const observe = openedRuntime.observeCloudTranscript;
                    if (!observe) return { status: 'unsupported', code: 'unsupported_operation' } as const;
                    return await runAdmittedEffect(requester, effectSignal, async () => {
                        const observed = await observe(AbortSignal.any([signal, effectSignal]));
                        await openedPublication.drain().catch(params.reportCleanupFailure);
                        return observed;
                    });
                },
            };
        });
    } catch (error) {
        const report = params.reportCleanupFailure;
        await Promise.resolve().then(() => binding?.dispose()).catch(report);
        await Promise.resolve().then(() => publications.dispose()).catch(report);
        if (runtime) {
            const openedRuntime = runtime;
            await Promise.resolve().then(() => openedRuntime.resetOrDisposeRuntime('runtime_recovery')).catch(report);
        } else if (!openStarted) {
            // Once it enters the open port, that port owns a failed open's disposal.
            await Promise.resolve().then(() => agent.dispose()).catch(report);
        }
        throw error;
    }
}
