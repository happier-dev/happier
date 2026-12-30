import { isDeepStrictEqual } from 'node:util';

import { PluginError } from '@happier-dev/plugin-sdk';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { SessionSpawnNewHomeActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { SessionSpawnNewHomeActionSuccessV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { coerceSessionUserPromptV1 } from '@happier-dev/protocol/sessions/messages/coerceSessionUserPromptV1';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { BROKER_SESSIONS_PATH, privateBrokerSessionAcceptedSchema, privateBrokerStartRetryReadSchema } from '@/app/deployments/privateBroker/privateBrokerSessionContract';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readSessionOrganizationPlacementInTx } from '@/app/session/organization/organizationMutations';
import { readHomeCloudPendingRequester } from '@/app/session/pending/homeCloudPendingRequester';
import { updatePendingRequestedAction } from '@/app/session/pending/pendingMessageService';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import { db } from '@/storage/db';

import { bindHomeCloudMetadataPublication, readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';
import type { HomeCloudRequester } from './homeCloudRequester';
import { prepareAdmittedHomeCloudRuntime, readRetainedHomeCloudSelection } from './prepareAdmittedHomeCloudRuntime';
import type { OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';

type OwnerMetadata = Awaited<ReturnType<typeof readAdmittedHomeCloudOwnerMetadata>>;
type OpenStart = Readonly<{
    metadata: OwnerMetadata;
    signal: AbortSignal;
    openPublisher: OpenHomeCloudPublisher;
    reportCleanupFailure(error: unknown): void;
}>;

async function readRetainedStart(metadata: OwnerMetadata) {
    const { sessionId, accountId } = metadata.placement;
    const runtime = metadata.ownerEnvelope.v.runtime;
    const launch = runtime?.cloudBrokerStartLaunchV1;
    if (!launch || !runtime.cloudBrokerStartOperationId) return undefined;
    const { localId } = launch;
    const row = await db.sessionPendingMessage.findUnique({
        where: { sessionId_localId: { sessionId, localId } },
        select: { status: true, content: true, requesterBootstrap: true },
    });
    const requester = readHomeCloudPendingRequester(row?.requesterBootstrap);
    const job = requester?.brokerJob;
    if (row?.status !== 'queued' || !requester || !job || requester.accountId !== accountId
        || job.press.request.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) return undefined;
    return { localId, row, requester, job };
}

type RetainedStart = NonNullable<Awaited<ReturnType<typeof readRetainedStart>>>;

async function openRetainedStart(params: OpenStart, retained: RetainedStart, job: BrokerJobV1, requester: HomeCloudRequester, admit: boolean) {
    const { metadata, signal, reportCleanupFailure } = params;
    const { sessionId, accountId } = metadata.placement;
    const { operationId, expiresAt } = job.press.request;
    const previousOperationId = retained.job.press.request.operationId;
    const selection = readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, false);
    if (!selection) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
    const prepared = await prepareAdmittedHomeCloudRuntime({
        ...selection, ownerAccountId: accountId, accountEncryptionMode: metadata.accountEncryptionMode,
        brokerStartOperationId: operationId, ...(!admit ? { continuingAdmittedBrokerWork: true } : {}),
        startingOnBroker: true, signal, reportCleanupFailure,
    });
    let publisherOwnsPrepared = false;
    try {
        if (admit) {
            const result = await submitPrivateBrokerRequest(BROKER_SESSIONS_PATH, {
                kind: 'admit-start-retry', job, previousJob: retained.job,
            }, privateBrokerSessionAcceptedSchema, signal);
            if (!result.ok) throw new PluginError({ code: result.errorCode, message: result.error, effectAttempted: result.effectAttempted });
        }
        publisherOwnsPrepared = true;
        await params.openPublisher({
            placement: metadata.placement, expectedPublisherGeneration: metadata.publisherGeneration,
            metadata, prepared, requester,
            async beforeOpen(authority) {
                if (previousOperationId === operationId) return;
                const publication = bindHomeCloudMetadataPublication({
                    publisher: authority, agentId: prepared.agent.identity.agentId, reportPublicationFailure: reportCleanupFailure,
                });
                await publication.replaceBrokerStartOperation(previousOperationId, operationId, expiresAt);
                const result = await updatePendingRequestedAction({
                    actorUserId: accountId, sessionId, localId: retained.localId, authentication: requester.authentication,
                    requestedAction: { v: 1, kind: 'send_now' },
                    admittedBrokerStartRetry: { requester, previousOperationId },
                });
                if (!result.ok) throw new PluginError({ code: result.error, effectAttempted: false });
                await emitPendingChanged({ sessionId, changedByAccountId: accountId, ...result }).catch(reportCleanupFailure);
            },
        });
    } finally {
        if (!publisherOwnsPrepared) await prepared.agent.dispose().catch(reportCleanupFailure);
    }
}

async function recoverRetainedStart(params: OpenStart, retained: RetainedStart, readOnlyUnlessAdmitted = false): Promise<boolean> {
    const { metadata, signal } = params;
    const { sessionId } = metadata.placement;
    const reply = await submitPrivateBrokerRequest(BROKER_SESSIONS_PATH, {
        kind: 'read', sessionId, startOperationId: retained.job.press.request.operationId, after: null,
        startRetry: { previousJob: retained.job },
    }, privateBrokerStartRetryReadSchema, signal);
    if (readOnlyUnlessAdmitted && (!reply.ok || reply.result?.state !== 'admitted')) return false;
    if (!reply.ok) throw new PluginError({ code: reply.errorCode, message: reply.error, effectAttempted: reply.effectAttempted });
    if (!reply.result) return false;
    if (reply.result.state === 'started') return reply.result.operationId !== retained.job.press.request.operationId;
    if (reply.result.state === 'refused') {
        const { errorCode, error, effectAttempted } = reply.result.failure;
        throw new PluginError({ code: errorCode, message: error, effectAttempted });
    }
    if (reply.result.state !== 'admitted') throw new PluginError({ code: 'broker_operation_outcome_uncertain' });
    const { job, operationId } = reply.result;
    // The Broker admitted this press for the retained Start's owner, pin, Session and first input.
    await openRetainedStart(params, retained, job, { ...retained.requester, requestId: operationId, brokerJob: job }, false);
    return true;
}

/** Opening the Session can adopt a Retry whose admission reply never reached this Home. */
export async function recoverAdmittedHomeCloudStart(params: OpenStart): Promise<boolean> {
    const retained = await readRetainedStart(params.metadata);
    return retained ? await recoverRetainedStart(params, retained) : false;
}

/** A Session screen reads Pending. Only an already-admitted Retry can continue from this read. */
export async function recoverAdmittedHomeCloudStartOnPendingRead(params: Omit<OpenStart, 'metadata' | 'signal'> & Readonly<{
    sessionId: string;
    accountId: string;
    candidateLocalIds: readonly string[];
}>) {
    const { sessionId, accountId, candidateLocalIds } = params;
    const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId }).catch(error => {
        if (error instanceof PluginError && (error.code === 'session_access_session_not_found'
            || error.code === 'encryption_material_unavailable')) return undefined;
        throw error;
    });
    const runtime = metadata?.ownerEnvelope.v.runtime;
    const launch = runtime?.cloudBrokerStartLaunchV1;
    if (!metadata || metadata.active || !launch || !candidateLocalIds.includes(launch.localId)
        || resolveSessionAutoResumeAdmissionV1({ metadata: runtime, machineAvailable: true, authorityAvailable: true }) !== 'eligible') return;
    const retained = await readRetainedStart(metadata);
    if (!retained) return;
    const { signal } = new AbortController();
    await recoverRetainedStart({ ...params, signal, metadata }, retained, true);
}

/** Relay a signed Start or recover the Broker's already-admitted replacement. */
export async function retryAdmittedHomeCloudStart(params: Readonly<{
    homeId: string;
    input: SessionSpawnNewHomeActionInputV2;
    retryOf: NonNullable<SessionSpawnNewHomeActionInputV2['brokerRetryOf']>;
    requester: HomeCloudRequester;
}> & Omit<OpenStart, 'metadata'>) {
    const { homeId, input, retryOf, requester } = params;
    const { sessionId, localId, operationId: previousOperationId } = retryOf;
    const { accountId, authentication, brokerJob: job } = requester;
    const proof = job?.press.request;
    if (!job || !authentication.verifiedPresentAccountCredential || requester.sessionActionOrigin || requester.workflowInvocation
        || proof?.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || proof.requester.accountId !== accountId
        || proof.requester.sessionId !== sessionId || proof.homeId !== homeId) {
        throw new PluginError({ code: 'broker_signer_unavailable', effectAttempted: false });
    }
    const [metadata, organization] = await Promise.all([
        readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: accountId }),
        readSessionOrganizationPlacementInTx(db, { accountId, sessionId }),
    ]);
    const retained = await readRetainedStart(metadata);
    const content = retained?.row.content;
    const prompt = content?.t === 'plain' ? coerceSessionUserPromptV1(content.v) : null;
    if (metadata.placement.homeId !== homeId || retained?.localId !== localId
        || !prompt || prompt.text !== input.initialInput?.text
        || !isDeepStrictEqual(readRecord(readRecord(content?.t === 'plain' ? content.v : null).meta)[HOME_PICTURE_UPLOAD_IDS_META_KEY], input.homePictureUploadIds)) {
        throw new PluginError({ code: 'broker_operation_unavailable', effectAttempted: false });
    }
    if (!await recoverRetainedStart({ ...params, metadata }, retained)) {
        if (retained.job.press.request.operationId !== previousOperationId
            || metadata.ownerEnvelope.v.runtime?.cloudBrokerStartOperationId !== previousOperationId) {
            throw new PluginError({ code: 'broker_operation_unavailable', effectAttempted: false });
        }
        await openRetainedStart({ ...params, metadata }, retained, job, requester, true);
    }
    const result: SessionSpawnNewHomeActionSuccessV1 = {
        type: 'success', disposition: 'rejoined', sessionId, executionTarget: { kind: 'home', homeId },
        organizationPlacement: { sectionId: organization.folderId, tagIds: organization.tagIds },
        initialInput: { status: 'alreadyAccepted', localId },
    };
    return { kind: 'committed', result } as const;
}
