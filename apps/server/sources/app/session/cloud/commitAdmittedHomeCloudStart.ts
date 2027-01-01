import { PluginError } from '@happier-dev/plugin-sdk';
import { ActionExecuteFailureSchema, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    projectSessionMessageCollectBirthV1, projectStoredAccountLeveledSettingsV1,
    resolveSessionBirthSettingsV1,
} from '@happier-dev/protocol/teams/managedDefaults';
import { SESSION_MESSAGE_COLLECT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { isModelRefGrantedV1, isPermissionModeGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { readAccountSettingValueForBackendTarget } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveSessionSpawnCreationIdentity, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import {
    admitSessionSpawnNewActionInputV2,
    type SessionSpawnNewHomeActionInputV2,
} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { canCloudAgentFollowPermissionV1, parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { CLOUD_SESSION_START_SETTINGS_UNSUPPORTED } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { hasSessionInputContentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAuthoringV1';
import type { SessionSpawnNewHomeActionSuccessV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { readHomeGovernancePolicy } from '@/app/home/governance/governancePolicy';
import { readRetainedProviderSessionIdV1 } from '@happier-dev/protocol/runtime';
import { retireUnboundHomeSessionInputPictures } from '@/app/session/inputPictures/homeSessionInputPictures';
import { projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';
import { db } from '@/storage/db';

import { createHomeCloudSessionBirth } from './createHomeCloudSessionBirth';
import { enqueueAdmittedHomeCloudInput } from './enqueueAdmittedHomeCloudInput';
import { readHomeCloudAgentInputPictures } from './homeCloudAgentCatalog';
import { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import { projectHomeCloudActionContext, type HomeCloudRequester } from './homeCloudRequester';
import { prepareAdmittedHomeCloudRuntime, readHomeCloudStartSelection, readRetainedHomeCloudSelection } from './prepareAdmittedHomeCloudRuntime';
import type { OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';
import { wakeIdleHomeCloudSession } from './reopenAdmittedHomeCloudSession';
import { retryAdmittedHomeCloudStart } from './retryAdmittedHomeCloudStart';

/** Retain the new Session at Home before admitting its first input or opening its publisher. */
export async function commitAdmittedHomeCloudStart(params: Readonly<{
    homeId: string;
    requester: HomeCloudRequester;
    context: ActionExecutorContext;
    input: SessionSpawnNewHomeActionInputV2;
    encryptionPolicy: Pick<Parameters<typeof createHomeCloudSessionBirth>[0]['birth'], 'storagePolicy' | 'defaultAccountMode'>;
    accountEncryptionMode: Parameters<typeof createHomeCloudSessionBirth>[0]['birth']['accountEncryptionMode'];
    /** The requester's saved Settings; null when Home can't read them. */
    accountSettings: Readonly<Record<string, unknown>> | null;
    signal: AbortSignal;
    reportCleanupFailure(error: unknown): void;
}>) {
    const { homeId, requester, context, encryptionPolicy, signal, reportCleanupFailure } = params;
    const authored = admitSessionSpawnNewActionInputV2(params.input);
    const savedPermissionMode = readAccountSettingValueForBackendTarget(
        params.accountSettings, 'sessionDefaultPermissionModeByTargetKey', authored.agentTarget);
    const permissionMode = authored.permissionMode ?? authored.configuration?.permissionIntent.value
        ?? (savedPermissionMode === undefined && params.accountSettings !== null
            ? 'default' : parseAgentPermissionIntentV1Alias(String(savedPermissionMode ?? '')) ?? undefined);
    const input = { ...authored, permissionMode };
    const identity = resolveSessionSpawnCreationIdentity(input, projectHomeCloudActionContext(requester, context));
    const firstInputText = input.initialInput?.text;
    const uploadIds = input.homePictureUploadIds;
    if (!identity || (!input.deferInitialInput && (firstInputText === undefined
        || !hasSessionInputContentV1({ text: firstInputText, attachmentCount: uploadIds?.length ?? 0 })))) {
        throw new PluginError({ code: 'invalid_parameters', effectAttempted: false });
    }
    const origin = requester.sessionActionOrigin;
    const brokerProof = requester.brokerJob?.press.request;
    if (input.deferInitialInput && (!requester.authentication.verifiedPresentAccountCredential || origin || brokerProof)) {
        throw new PluginError({ code: 'present_user_required', effectAttempted: false });
    }
    if (brokerProof && (origin || requester.authentication.authority !== 'present_user'
        || brokerProof.requester.accountId !== requester.accountId || brokerProof.homeId !== homeId
        || !brokerProof.requester.sessionId
        || (input.initialTriggers?.preparedFinalSessionId && input.initialTriggers.preparedFinalSessionId !== brokerProof.requester.sessionId))) {
        throw new PluginError({ code: 'broker_signer_unavailable', effectAttempted: false });
    }
    if (origin && !origin.agentStartAdmission) {
        throw new PluginError({ code: 'session-origin-forbidden', effectAttempted: false });
    }
    // A repeated start gets the Session it already made. What a new one needs isn't asked again.
    const existing = await db.session.findUnique({
        where: { accountId_tag: { accountId: requester.accountId, tag: identity.sessionCreationTag } }, select: { id: true },
    });
    if (!existing && Object.keys(input.startSettings ?? {}).some(id => id !== SESSION_MESSAGE_COLLECT_SETTING_ID && id !== 'coordinationWorkAtOnce')) {
        throw new PluginError({ code: CLOUD_SESSION_START_SETTINGS_UNSUPPORTED, effectAttempted: false,
            message: 'One-start work settings are unavailable for Cloud Sessions.' });
    }
    if (!existing && input.initialTriggers?.definitions.length
        && (!requester.authentication.verifiedPresentAccountCredential || origin)) {
        throw new PluginError({ code: 'present_user_required', effectAttempted: false });
    }
    const retained = existing && await readAdmittedHomeCloudOwnerMetadata({ sessionId: existing.id, ownerAccountId: requester.accountId });
    if (retained && brokerProof && (existing.id !== brokerProof.requester.sessionId
        || !retained.ownerEnvelope.v.runtime?.cloudBrokerStartOperationId)) {
        throw new PluginError({ code: 'broker_operation_unavailable', effectAttempted: false });
    }
    const sessionBirthSettings = existing ? undefined : await resolveFreshSessionSettings();
    const scope = { kind: 'creation' as const, creationKey: identity.creationKey };
    if (!input.deferInitialInput) {
        await retireUnboundHomeSessionInputPictures({
            actorAccountId: requester.accountId, authentication: requester.authentication, scope, keepUploadIds: uploadIds,
        });
    }
    const selection = retained ? readRetainedHomeCloudSelection(retained.ownerEnvelope.v, retained.hasTurn) : readHomeCloudStartSelection(input);
    const pictureLimits = uploadIds && selection ? await readHomeCloudAgentInputPictures(selection.identity) : undefined;
    if (uploadIds && !pictureLimits) throw new PluginError({ code: 'unsupported_action', effectAttempted: false });
    if (uploadIds && pictureLimits && uploadIds.length > pictureLimits.maxCount) {
        throw new PluginError({ code: 'invalid_parameters', effectAttempted: false });
    }
    const descriptor = retained?.ownerEnvelope.v.nativeSession?.runtimeDescriptorV1;
    const source = descriptor ? { descriptor } : await prepareNewSession();
    const prepared = 'agent' in source ? source : null;
    let retainPrepared = false;
    try {
        signal.throwIfAborted();
        const limits = requester.authentication.callerInputConstraints;
        if (prepared && limits) {
            const modelId = prepared.agent.capabilities.cloudModels ? input.configuration?.model.value : undefined;
            if (!isModelRefGrantedV1(limits, modelId == null ? 'automatic' : {
                agentTargetKey: buildBackendTargetKeyV2(input.agentTarget), providerConnectionId: null, modelId,
            })) {
                throw new PluginError({ code: 'model_not_granted', effectAttempted: false });
            }
        }
        const birth = await createHomeCloudSessionBirth({
            homeId, input: existing ? { ...input, initialTriggers: undefined } : input, authentication: requester.authentication,
            descriptor: source.descriptor, providerSessionId: prepared?.providerSessionId,
            preparedSessionId: brokerProof?.requester.sessionId ?? undefined,
            brokerStart: brokerProof && { operationId: brokerProof.operationId, expiresAt: brokerProof.expiresAt,
                localId: buildSessionSpawnInitialInputLocalIdV1(identity) },
            accountSettings: params.accountSettings ?? undefined, ...sessionBirthSettings,
            birth: {
                ...encryptionPolicy,
                accountId: requester.accountId, tag: identity.sessionCreationTag, accountEncryptionMode: params.accountEncryptionMode,
                ...(origin?.agentStartAdmission ? {
                    originKind: 'session', originSessionId: origin.caller.sessionId, workDepth: origin.agentStartAdmission.workDepth,
                } : {}),
            },
        });
        if (birth.kind === 'rejected') return birth;
        const initialInput = firstInputText === undefined ? null : {
            text: firstInputText, localId: buildSessionSpawnInitialInputLocalIdV1(identity),
            pictures: uploadIds && pictureLimits ? { scope, uploadIds, maxFileBytes: pictureLimits.maxFileBytes } : undefined,
        };
        if (birth.kind === 'rejoined' || !prepared) {
            // A rejoin continues from the committed Session's selection. This invocation's
            // incoming environment and credential selection belong to a fresh birth only.
            return { kind: 'rejoined', birth, initialInput } as const;
        }
        retainPrepared = true;
        return { kind: 'created', birth, initialInput, prepared } as const;
    } finally {
        if (!retainPrepared) await prepared?.agent.dispose().catch(reportCleanupFailure);
    }

    async function resolveFreshSessionSettings() {
        const defaultsUnavailable = {
            ok: false, errorCode: 'defaults_unavailable', error: 'defaults_unavailable', effectAttempted: false,
        } as const;
        const home = await readHomeGovernancePolicy().then(
            policy => ({ defaults: policy.sessionDefaults, failure: undefined }),
            (error: unknown) => ({ defaults: undefined,
                failure: ActionExecuteFailureSchema.parse(parseActionExecuteFailure(error) ?? defaultsUnavailable) }),
        );
        const { accountEncryptionMode, accountSettings } = params;
        const settings = accountEncryptionMode === 'plain'
            ? projectStoredAccountLeveledSettingsV1(accountSettings ?? undefined)
            : input.sessionMessageCollect && { [SESSION_MESSAGE_COLLECT_SETTING_ID]: input.sessionMessageCollect };
        const requested = input.startSettings?.[SESSION_MESSAGE_COLLECT_SETTING_ID];
        const decision = resolveSessionBirthSettingsV1({
            homeDefaults: home.defaults,
            nearer: [{ source: 'request', settings: input.startSettings }],
            memberDefaults: { settings },
            readFailures: {
                home: home.failure,
                member: accountEncryptionMode === 'plain' && accountSettings === null ? defaultsUnavailable : undefined,
            },
        }, readRetainedProviderSessionIdV1(input.configuration?.providerSessionResume) === undefined
            ? {} : { workCapacity: null }, { record: { admitted: input.startSettingsApplied } });
        const collectRecord = requested && decision.startSettingsApplied?.[SESSION_MESSAGE_COLLECT_SETTING_ID];
        const capacityRecord = decision.startSettingsApplied?.coordinationWorkAtOnce;
        return {
            sessionMessageCollect: projectSessionMessageCollectBirthV1(decision.sessionMessageCollect),
            ...(collectRecord || capacityRecord ? { startSettingsApplied: {
                ...(collectRecord ? { [SESSION_MESSAGE_COLLECT_SETTING_ID]: collectRecord } : {}),
                ...(capacityRecord ? { coordinationWorkAtOnce: capacityRecord } : {}),
            } } : {}),
        };
    }

    async function prepareNewSession() {
        // The Cloud guard would refuse the first message, so refuse the start while there is no Session and no setup yet.
        if (!canCloudAgentFollowPermissionV1(permissionMode)) {
            throw new PluginError({ code: 'cloud_permission_policy_unsupported', effectAttempted: false,
                message: 'No Session was created. Set permissionMode to "yolo", or to "default" for the cloud Agent’s own rules. This cloud Agent can’t follow any other permission.' });
        }
        const limits = requester.authentication.callerInputConstraints;
        if (limits && permissionMode && !isPermissionModeGrantedV1(limits, permissionMode)) {
            throw new PluginError({ code: 'permission_mode_not_granted', effectAttempted: false,
                message: `No Session was created. This API token doesn’t allow the permission "${permissionMode}" that this start needs. Use a token that allows it.` });
        }
        if (!selection) throw new PluginError({ code: 'invalid_parameters', effectAttempted: false });
        return await prepareAdmittedHomeCloudRuntime({
            ...selection, ownerAccountId: requester.accountId, accountEncryptionMode: params.accountEncryptionMode,
            brokerStartOperationId: brokerProof?.operationId, startingOnBroker: Boolean(brokerProof),
            signal, reportCleanupFailure,
        });
    }
}

type AdmittedStart = Parameters<typeof commitAdmittedHomeCloudStart>[0];

/** Complete birth, then deliver to a publisher only when Start also holds the first input. */
export async function startAdmittedHomeCloudSession(params: AdmittedStart & Readonly<{
    openPublisher: OpenHomeCloudPublisher;
}>) {
    if (params.input.brokerRetryOf) {
        return await retryAdmittedHomeCloudStart({ ...params, retryOf: params.input.brokerRetryOf });
    }
    const committed = await commitAdmittedHomeCloudStart(params);
    if (committed.kind === 'rejected') return committed;
    const { birth, initialInput } = committed;
    const { session, organizationPlacement } = birth;
    const placement = { kind: 'home', homeId: params.homeId, accountId: session.accountId, sessionId: session.id } as const;
    const result = {
        type: 'success',
        disposition: birth.kind,
        sessionId: session.id,
        executionTarget: { kind: 'home', homeId: placement.homeId },
        organizationPlacement: { sectionId: organizationPlacement.folderId, tagIds: organizationPlacement.tagIds },
    } as const satisfies Omit<SessionSpawnNewHomeActionSuccessV1, 'initialInput'>;
    let cleanupPrepared = committed.kind === 'created';
    try {
        if (!initialInput) {
            return { kind: 'committed', result: { ...result, initialInput: { status: 'notRequested' } } } as const;
        }
        const pending = await enqueueAdmittedHomeCloudInput({
            requester: params.requester,
            placement,
            localId: initialInput.localId,
            text: initialInput.text,
            pictures: initialInput.pictures,
            reportPublicationFailure: params.reportCleanupFailure,
        });
        const admission = projectPendingInputAdmissionResult(initialInput.localId, pending);
        if (committed.kind === 'created' && (admission.status === 'accepted' || admission.status === 'alreadyAccepted')) {
            // The publisher owns this prepared Agent when Open begins, including on failure.
            cleanupPrepared = false;
            await params.openPublisher({
                placement,
                expectedPublisherGeneration: session.publisherGeneration,
                prepared: committed.prepared,
                requester: params.requester,
            });
        } else if (committed.kind === 'rejoined' && pending.ok && !pending.terminal && !pending.suppressed
            && pending.pending.deliveryStatus.status === 'queued') {
            // The first input is saved. Its wake outlives the Start request, as it does for Send.
            const { signal } = new AbortController();
            void wakeIdleHomeCloudSession({
                placement,
                continuingAdmittedBrokerWork: true,
                localId: initialInput.localId,
                requester: params.requester,
                signal,
                context: { ...params.context, signal },
                openPublisher: params.openPublisher,
                reportCleanupFailure: params.reportCleanupFailure,
            }).catch(params.reportCleanupFailure);
        }
        return { kind: 'committed', result: {
            ...result,
            initialInput: admission.status === 'rejected' ? { status: admission.status, code: admission.code } : admission,
        } } as const;
    } finally {
        if (cleanupPrepared && committed.kind === 'created') {
            await committed.prepared.agent.dispose().catch(params.reportCleanupFailure);
        }
    }
}
