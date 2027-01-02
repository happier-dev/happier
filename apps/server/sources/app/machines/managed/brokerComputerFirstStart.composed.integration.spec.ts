import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import tweetnacl from 'tweetnacl';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { subscribeHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as requestHttp, type IncomingMessage } from 'node:http';
import { PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { createServer } from 'node:https';
import type { LookupFunction } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { Readable } from 'node:stream';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import Fastify, { type FastifyInstance } from 'fastify';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici/index.js';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { BrokerRentalStartV1Schema, deriveHomeBrokerRentalManagedIdV1, digestBrokerRentalPresetLaunchV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_JOBS_PATH_V1, BrokerEntrySuccessV1Schema, computeBrokerSealedSecretDigestV1,
    createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1, type BrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_OAUTH_CALLBACK_PATH_V1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1 } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { buildMachineScopedSocketAuth } from '@happier-dev/protocol/machines/ownership/daemonOwnership';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_CANCEL_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_RETENTION_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED } from '@happier-dev/protocol/testing/accountScopedCipherFixtures';
import { MACHINE_RENTAL_WAKE_OWNER_QUERY_V1, MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY, AutomationV3RunDetailSchema, HostedRestrictedRunDeliveryV2Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WORKFLOW_RUN_MACHINE_ENDED_V1, WORKFLOW_RUN_MACHINE_HOURS_USED_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORK_SPENDING_LIMIT_REACHED_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { resolveWorkSpendingLimitPeriodV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationScheduleTriggerInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { requireAccountSealCurrentnessProofV1, projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1, ManagedBootstrapRegistrationV1Schema, ManagedBrokerRentalEnrollmentActionV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import {
    createPrivateProvisionBrokerArmSigningInputV1,
    derivePrivateProvisionBrokerIdsV1,
    digestPrivateProvisionBrokerSetupV1,
    type PrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { createSavedSecretResourceInTx, listHostedCredentialResourcesInTx, updateSavedSecretResourceInTx, withdrawHomeCloudCredentialCopiesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { mutateQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredentialHealth } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealHeldRunSignIns } from '@/app/automations/heldRunSignIns';
import { readStoppedComputerFilesDeletionWarningAt } from '@/app/activity/managedComputerNoticeEpisodes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { startSocket } from '@/app/api/socket';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createSimpleCacheHomeConnectionDescriptorContinuityStore } from '@/app/features/homeConnectionDescriptorContinuity';
import { readHomeConnectionDescriptor } from '@/app/features/homeConnectionDescriptorPublication';
import { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1,
    HomeComputeReadV1Schema } from '@happier-dev/protocol/home/governance';
import { registerHomeComputeRoutes } from '@/app/sandboxes/registerHomeComputeRoutes';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { admitDueAutomationScheduleTriggerTx } from '@/app/automations/automationRunQueueService';
import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { createBrokerTestDatabase, signBrokerSignerChange } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { adoptBrokerSignerChangeInTx, deliverBrokerSignerChange } from '@/app/encryption/brokerSignerChange';
import { createPrivateProvisionBrokerReceipt } from '@/app/deployments/privateBroker/privateProvisionBrokerEffect';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { computeProviderSettings } from '@/app/deployments/privateBroker/privateProvisionBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import type { AutomationOverlapPolicyV1 } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { BrokerWebhookEventResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { BrokerRentalEventProofV1Schema, deriveBrokerRentalEventIdsV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectArmedWorkflowLaunchFactsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { loadInstallationRecipientV1, verifyRestrictedSpawnSessionRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectWorkflowRequesterConfirmationInputV1, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { readExplicitResourceRecipientAccountsInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { admitWorkflowRun, WorkflowRunServiceError } from '@/app/workflows/workflowRunService';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { buildSep3415EventSourceInstanceIdV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { registerPluginWebhookEndpointRoutes } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes';
import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { processMachineWebhookDelivery } from '@/app/plugins/webhooks/machineWebhookDelivery.composed.testkit';
import { signStandardWebhook } from '@/app/plugins/webhooks/sep3415WebhookIngress.testkit';
import { sealBrokerEntrySecret } from '@/app/deployments/privateBroker/privateBrokerEntrySecret';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { BROKER_RENTAL_HOME_PATH_V1, BrokerRentalHomeControlSuccessV1Schema } from '@/app/deployments/privateBroker/privateBrokerRentalWire';
import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { hostedServerProviders } from '@/app/workers/hostedServerProviderWeb.testkit';
import { startDockerServers } from '../../../../../../packages/tests/src/testkit/dockerServers';
import { createTempDirHandle } from '../../../../../../packages/tests/src/testkit/fs/tempDir';
import { startHttpRequestRecordingProxy } from '../../../../../../packages/tests/src/testkit/httpRequestRecordingProxy';
import { createHostedPlainGuest } from '@/app/workers/hostedPlainGuest.testkit';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { areHostedSandboxHoursUsedUpInTx, extendHostedSandboxLeaseInTx, readHomeComputeSpendInTx, readSandboxWalletInTx, recordSandboxCreditEntryInTx, sandboxCreditsForAwakeSeconds } from '@/app/sandboxes/sandboxLedger';
import { sweepHomeBrokerRentalLeases } from '@/app/deployments/privateBroker/homeBrokerRentalLifecycle';
import { destroyHostedPresetMachine } from './hostedMachineCleanup';
import { readBrokerComputersOfEndedRuns, startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db, initDbSqlite, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { auth } from '@/app/auth/auth';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { listDaemonAssignments } from '@/app/automations/automationAssignmentService';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { writeSessionRuntimeMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { registerAndPersistRestrictedBootstrapEnrollment, verifyRestrictedBootstrapEnrollment } from '../../../../../cli/src/auth/restrictedBootstrapEnrollment';
import { encrypt } from '../../../../../cli/src/api/encryption';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';
import { runRemoteTerminalEnrollment } from '../../../../../cli/src/auth/remoteTerminalEnrollment';
import { readManagedEnrollmentInputFromStdin } from '../../../../../cli/src/cli/commands/auth/enrollRemote';
import { resolveCliHomeTarget } from '../../../../../cli/src/server/homeTarget';
import { getDirectHttpAgents } from '../../../../../cli/src/utils/proxy/agents';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { configuration } from '../../../../../cli/src/configuration';
import { readStoredCredentialCustodyForServerId } from '../../../../../cli/src/persistence';
import { createAutomationClaimClient } from '../../../../../cli/src/daemon/automation/automationClaimClient';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '../../../../../cli/src/daemon/identity/store';
import { readInstallationXWingPublicKey } from '../../../../../cli/src/daemon/identity/readInstallationXWingPublicKey';
import { withConfiguredDaemonTestHome } from '../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { runInstalledRestrictedWorkflowFirstStart } from '../../../../../cli/src/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';

import { admitHostedPresetSandbox, enrollHostedPresetSandboxInTx } from './hostedPresetController';
import { readManagedAdmissionState, storeOpaquePresetLaunch } from './managedRows';
import { getMachinePreset } from './machinePresetService';

const appSocketTransport = vi.hoisted(() => ({ home: undefined as { origin: string; loopback: string } | undefined }));
vi.mock('socket.io-client', async original => {
    const { createSocketIoClientBoundary } = await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
    const cold = await createSocketIoClientBoundary(original);
    const { io } = await original<typeof import('socket.io-client')>();
    const dial = (...args: Parameters<typeof io>) => {
        const [origin, options] = args;
        const home = appSocketTransport.home;
        return home && typeof origin === 'string' && new URL(origin).origin === home.origin
            ? io(home.loopback, options) : cold.io(...args);
    };
    const factory = Object.assign(dial, cold.io, { io: dial, connect: dial });
    return { ...cold, io: factory, connect: factory, default: factory };
});

const embeddedApp = vi.hoisted(() => ({ config: undefined as object | undefined }));
vi.mock('expo-modules-core', async original => {
    const native = await original<typeof import('expo-modules-core')>();
    return {
        ...native,
        requireOptionalNativeModule: (name: string) => name === 'ExponentConstants' && embeddedApp.config
            ? { manifest: { extra: { app: embeddedApp.config } } } : native.requireOptionalNativeModule(name),
    };
});

const base64 = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');

async function startHttpsTestTransport(app: Pick<FastifyInstance, 'listen' | 'server'>,
    cleanups: Array<() => void | Promise<void>>, hostname = '127.0.0.1',
    dropAnswer?: (path: string, status: number) => boolean | Promise<boolean>, dropRequest?: (path: string) => boolean,
    observeAnswer?: (path: string, incoming: IncomingMessage) => void) {
    const existing = app.server.address();
    const upstreamOrigin = existing && typeof existing !== 'string'
        ? `http://127.0.0.1:${existing.port}`
        : await app.listen({ host: '127.0.0.1', port: 0 });
    const tls = await createEphemeralTlsServerFixture({ additionalDnsNames: hostname === '127.0.0.1' ? [] : [hostname] });
    cleanups.push(() => tls.cleanup());
    const [cert, key, ca] = await Promise.all([
        readFile(tls.leafCertificatePath), readFile(tls.privateKeyPath), readFile(tls.caCertificatePath, 'utf8'),
    ]);
    const previousCas = getCACertificates('default');
    setDefaultCACertificates([...previousCas, ca]);
    cleanups.push(() => setDefaultCACertificates(previousCas));
    const proxy = createServer({ cert, key }, async (request, response) => {
        const path = request.url;
        if (!path) { response.destroy(); return; }
        let body: Buffer | undefined;
        let standingLookup = false;
        if (path === BROKER_RENTAL_HOME_PATH_V1 && (dropRequest || dropAnswer)) {
            try {
                const chunks: Buffer[] = [];
                for await (const chunk of request) chunks.push(chunk);
                body = Buffer.concat(chunks);
                standingLookup = JSON.parse(body.toString()).managedIds?.length === 0;
            } catch {
                response.destroy();
                return;
            }
        }
        if (!standingLookup && dropRequest?.(path)) {
            request.resume();
            response.writeHead(502, { 'content-type': 'application/json' });
            response.end('{}');
            return;
        }
        const upstream = requestHttp(new URL(path, upstreamOrigin), { method: request.method, headers: request.headers }, async incoming => {
            if (!standingLookup && await dropAnswer?.(path, incoming.statusCode ?? 503)) {
                incoming.resume();
                response.writeHead(502, { 'content-type': 'application/json' });
                response.end('{}');
                return;
            }
            response.writeHead(incoming.statusCode ?? 503, incoming.headers);
            observeAnswer?.(request.url!, incoming);
            incoming.pipe(response);
        });
        upstream.on('error', () => response.destroy());
        if (body) upstream.end(body);
        else request.pipe(upstream);
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    cleanups.push(() => {
        proxy.closeAllConnections();
        return new Promise<void>(resolve => proxy.close(() => resolve()));
    });
    const address = proxy.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local Broker TLS listener');
    return `https://${hostname}:${address.port}`;
}

function mapAppHomeTransport(homeHost: string, closeBroker: Array<() => void | Promise<void>>, homeAddress = '127.0.0.1') {
    // Map the fixture hostname to the listener at the transport boundary, preserving the signed TLS origin.
    const previousDispatcher = getGlobalDispatcher();
    const resolveFixtureAddress: LookupFunction = (hostname, options, callback) =>
        lookup(hostname === homeHost ? homeAddress : hostname, options, callback);
    const transport = new Agent({ connect: { ca: getCACertificates('default'), lookup: resolveFixtureAddress } });
    const { httpsAgent } = getDirectHttpAgents();
    const connect = httpsAgent.createConnection.bind(httpsAgent);
    const nativeDns = vi.spyOn(httpsAgent, 'createConnection').mockImplementation((options, callback) =>
        connect({ ...options, lookup: resolveFixtureAddress }, callback));
    vi.stubEnv('NO_PROXY', `${homeHost},127.0.0.1`);
    vi.stubEnv('no_proxy', `${homeHost},127.0.0.1`);
    setGlobalDispatcher(transport);
    closeBroker.push(async () => {
        setGlobalDispatcher(previousDispatcher);
        nativeDns.mockRestore();
        httpsAgent.destroy();
        await transport.destroy();
    });
}

/**
 * A computer the private Broker made for an encrypted Account's Workflow. The arm, the Broker's signed box, enrollment,
 * the guest's sign-in, its claim at the Home and its reader are real. Only the provider that makes the sandbox isn't there.
 */
describe('a Broker-made computer\'s first start', () => {
    async function onBrokerGuest(exercise: (guest: Readonly<{
        accountId: string;
        contentRoot: Uint8Array;
        /** The daemon takes its Run. Reaching the coordinator is the first step starting. */
        run(): Promise<Readonly<{ directory?: unknown; result: unknown; accounts?: unknown }>>;
    }>) => Promise<void>, stepAccounts: readonly QualifiedConnectedAccountRef[] = [], mode: 'legacy' | 'event' | 'event-overlap' | 'event-moved' | 'schedule' | 'schedule-delete' | 'schedule-spending-skip' | 'manual' | 'manual-signer-restored' | 'manual-signer-cut' | 'manual-renew' | 'manual-input-wake' | 'manual-gone-running' | 'manual-gone-parked' | 'manual-start-interrupted' | 'manual-pending-deadline' | 'manual-pending-pause-reply' | 'manual-pending-unused' | 'manual-chosen-stop' | 'manual-idle-stop' | 'manual-delete' | 'manual-delete-absent' | 'manual-delete-absent-lost-reply' | 'manual-long' | 'manual-early' | 'manual-restored-home' | 'manual-lost' | 'manual-lost-computer' | 'manual-lost-computer-expired' | 'manual-recovered-start-gone' | 'manual-two-paid-wakes' | 'manual-lost-computer-canceled' | 'manual-unanswered-start' | 'manual-unanswered-start-and-pause' | 'manual-refused' | 'manual-ordinary' | 'manual-wake-absent' | 'manual-wake-unconfirmed' | 'manual-wake-interrupted' | 'manual-review-wake-reply' | 'manual-expired-wake-reply' | 'manual-late-wake-confirmation' | 'manual-stop-lost-wake' | 'manual-deadline-lost-wake' | 'manual-delete-lost-wake' | 'manual-delete-lost-wake-usable' | 'manual-review-stale-stop' | 'manual-review-start-reply' | 'manual-review-fallback' | 'manual-review-provider-archived-get' | 'manual-recovered-start-absent' | 'manual-repeat-wake-cut' | 'manual-repeat-wake-delivered' | 'manual-repeat-wake-absent' | 'manual-wake-provider-reply-lost' | 'manual-wake-provider-unapplied' | 'manual-terms' | 'manual-ssh-restart' | 'manual-provider-refusal' | 'manual-cancel-bound' | 'manual-early-lost-pause' | 'schedule-hours' | 'schedule-spend' | 'schedule-plan-lapsed' | 'schedule-hours-absent' | 'schedule-hours-absent-after-lost-pause' | 'schedule-spend-absent' | 'schedule-absent-first' | 'schedule-absent-after-failure' = 'legacy', accountMode: 'e2ee' | 'plain' = 'e2ee', interruptRunNow: boolean | 'refused-start' = false) {
        await withConfiguredDaemonTestHome({ prefix: 'happier-broker-creation-setup-guest-' }, async () => {
            const homeId = `srv_${'r'.repeat(32)}`;
            const harness = await createLightSqliteHarness({
                tempDirPrefix: 'broker-creation-setup-',
                initAuth: true,
                initEncrypt: true,
                env: {
                    ...(mode === 'manual-terms' || mode === 'manual-ssh-restart' ? {} : computeProviderSettings(['first'], 'e2b')),
                    HAPPIER_SERVER_IDENTITY_ID: homeId,
                    // The Account explicitly allows a Home-managed copy for the scheduled account handoff.
                    ...(stepAccounts.length > 0 || accountMode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } : {}),
                },
            });
            const recoverySecret = new Uint8Array(32).fill(93);
            const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
            const delegateSigningSeed = randomBytes(32);
            const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
            const closeBroker: Array<() => void | Promise<void>> = [];
            let guestEnrollmentFailure: string | undefined;
            let guestStage = 'allocation';
            let guestPublicKeyReads = 0;
            let completionRefusal: string | undefined;
            const spendingSkip = mode === 'schedule-spending-skip';
            const absenceAfterLostPause = mode === 'schedule-hours-absent-after-lost-pause';
            const finiteAbsence = absenceAfterLostPause || mode === 'schedule-hours-absent' || mode === 'schedule-spend-absent'
                || mode === 'schedule-absent-first' || mode === 'schedule-absent-after-failure';
            const planLapsed = mode === 'schedule-plan-lapsed';
            const finiteFundingStop = mode === 'schedule-hours' || mode === 'schedule-spend' || planLapsed || finiteAbsence;
            const scheduled = mode === 'schedule' || mode === 'schedule-delete' || spendingSkip || finiteFundingStop;
            const manual = mode.startsWith('manual');
            const signerChangePending = mode === 'manual-signer-restored' || mode === 'manual-signer-cut';
            let cutSignerChange = signerChangePending;
            const brokerRequests: string[] = [];
            const deleteMissing = mode === 'manual-delete-absent' || mode === 'manual-delete-absent-lost-reply';
            const manualDelete = mode === 'manual-delete' || deleteMissing;
            const signedEvent = mode === 'event' || mode === 'event-overlap' || mode === 'event-moved';
            let subscribeOnMachine: ForwardManagedPluginWebhookOperation | undefined;
            const interruptedStart = mode === 'manual-start-interrupted';
            let daemonStartAttempts = 0;
            const realSsh = mode === 'manual-ssh-restart';
            let droppedAnswer = false;
            let cutRentalPressReply = false;
            let cutProviderWake: 'before' | 'after' | 'inspection' | undefined;
            let beforeReadyWakeReply: (() => Promise<void>) | undefined;
            let stopReplyCut = false;
            let providerStoppedAt: number | undefined;
            let delayReplyFor: string | undefined;
            const replyArrived = Promise.withResolvers<void>();
            const releaseReply = Promise.withResolvers<void>();
            let cutRenewal: 'request' | 'reply' | undefined;
            let readProviderRenewals = () => 0;
            const rejectedRentalStatuses: number[] = [];
            let restoreFirstClock = () => {};
            let removeScheduledComputer: ((id: string) => void) | undefined;
            let readScheduledPause: ((id: string) => Promise<number>) | undefined;
            let readNativeTtl: (id: string) => number | undefined = () => undefined;
            let readNativeState: (id: string) => string | undefined = () => undefined;
            let announceGuestAvailable: (() => void) | undefined;
            let advanceFirstClock = (_at: number) => {};
            closeBroker.push(() => restoreFirstClock());
            try {
                const { accountId: encryptedAccountId, currentRecipient, rotatedRoot } = await createRotatedE2eeAccount({ seed: 81 });
                const accountId = accountMode === 'plain'
                    ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id : encryptedAccountId;
                const plainSigningSeed = accountMode === 'plain' ? randomBytes(32) : undefined;
                if (plainSigningSeed) closeBroker.push(() => { plainSigningSeed.fill(0); });
                const [presetId, automationId, armingGrantId] = [randomUUID(), randomUUID(), randomUUID()];
                let scheduledAt = Date.now();
                const legacyIds = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: armingGrantId }, scheduledAt);
                let { runId } = legacyIds;
                const brokerId = 'private-broker';
                const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
                const spendingLimit = { basis: 'tokens', unit: 'total_tokens', amount: '20', response: 'pause',
                    period: { kind: 'month', timeZoneOffsetMinutes: 0 } } as const;
                const rentalManagedId = (scheduledFor: number, entryIndex: number) => deriveHomeBrokerRentalManagedIdV1(homeId, accountId,
                    deriveBrokerScheduledJobOperationIdV1({ brokerId, homeId, accountId, permissionId: armingGrantId,
                        triggerId, triggerRevision: 0, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, scheduledFor }), entryIndex);
                let managedId = scheduled ? rentalManagedId(scheduledAt, 1) : legacyIds.managedId;
                const maxLeaseSeconds = scheduled || manual || signedEvent ? 7_200 : 300;
                const everyMs = (maxLeaseSeconds + 30) * 1_000;
                const funding = { kind: 'home', size: 'small' } as const;
                const recipe = { v: 2 as const, templateVersion: 1, workflow: { t: 'encrypted' as const, c: 'sealed-definition' },
                    presetTarget: { homeId, presetId }, triggerEvidence: null };
                const launch = { schemaVersion: 1, ...hostedServerProviders.hetzner };
                const content = { v: 1 as const, name: 'Funded sandbox', funding, ...(realSsh ? { launch: { name: 'Funded SSH server', ...launch } } : {}) };
                const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
                    ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [] }));
                const presetLaunch = accountMode === 'plain'
                    ? storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: { t: 'plain', v: content }, recipients: [] })
                    : await (async () => {
                        const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId, mode: 'e2ee', content, recipientCensus: census.recipients,
                            randomBytes, actor: { accountId, readXWingPublicKey: async () => currentRecipient.publicKey,
                                sealOwnDataKey: manual || signedEvent ? async dataKey => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                                    dataKey, contentRoot: rotatedRoot, purpose: 'machine-preset', randomBytes,
                                })) : undefined } });
                        return storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] });
                    })();
                await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId, name: content.name,
                    launch: presetLaunch } });
                const { revision, setupRevision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });

                const resources = stepAccounts.map(ref => ({ kind: 'connectedService' as const, ownerAccountId: accountId, ref }));
                const accountSigningPublicKey = base64(await deriveAccountMlDsa65PublicKey(signingSeed));
                const delegation = await signRestrictedArmingDelegationV1({ scope: { v: 1, homeId, accountId, automationId, templateVersion: 1,
                    armingGrantId, presetId, resources, capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'home', keyId: armingGrantId,
                        mlDsa65Pk: base64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed)) } },
                    accountMlDsa65Pk: accountSigningPublicKey, recoverySecret, randomBytes });
                if (!delegation) throw new Error('Expected the signed Account standing delegation');
                const material = ArmedWorkflowRunMaterialV1Schema.parse({
                    v: 1, scope: { homeId, accountId, automationId, templateVersion: 1, armingGrantId, presetId },
                    definition: { workspace: { directory: '/work' }, executionTarget: { kind: 'session' }, inlineDefinition: { version: 1,
                        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Look at the report', references: [], attachments: [] } }] },
                        ...(spendingSkip ? { spendingLimits: { [triggerId]: spendingLimit } } : {}) },
                    launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                    runKeySeed: encodeBase64(randomBytes(32)),
                    runKeyCensus: { ownerAccountId: accountId,
                        ownerAccountCurrentness: await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, encryptedAccountId)),
                        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(currentRecipient.publicKey),
                            bindingFingerprint: computeContentPublicKeyFingerprint(currentRecipient.publicKey) } },
                    scopedPreset: { homeId, id: presetId, revision, setupRevision, content, copyDataKey: encodeBase64(randomBytes(32)) },
                });
                const unsigned = { v: 1 as const, homeId, accountId, automationId, templateVersion: 1, brokerId: 'private-broker', armId: armingGrantId,
                    startsAt: scheduledAt, home: { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                        endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] },
                    accountSigningPublicKey, withdrawalPublicKey: delegation.delegate.mlDsa65Pk, presetId, triggerId,
                    trigger: { kind: 'schedule' as const, enabled: true, schedule: { kind: 'once' as const, scheduledAt } },
                    funding, maxLeaseSeconds, setupDigest: digestPrivateProvisionBrokerSetupV1(material.scopedPreset!), issuedAt: scheduledAt - 1000,
                    armingDelegation: delegation, envelope: { keyId: 'broker-wrap', ciphertext: 'AA' } };
                let identity = await readOrCreateInstallationIdentity();
                const guestInstallation = async () => ({ installationId: identity.installationId, installationMlDsa65Pk: encodeBase64(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(identity.privateKey, 'base64url')), 'base64url'),
                    installationXWingPk: await readInstallationXWingPublicKey(identity) });
                let installation = await guestInstallation();
                const guestMachineId = () => deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId: installation.installationId });
                let machineId = guestMachineId();
                enableSchemaValidation(app);
                enableErrorHandlers(app);
                enableAuthentication(app);
                registerExternalActionRoutes(app);
                registerHomeBrokerRoutes(app);
                if (mode === 'manual-terms') registerHomeComputeRoutes(app);
                if (realSsh || mode === 'manual-input-wake') registerKeyChallengeAuthRoute(app);
                const continuityStore = createSimpleCacheHomeConnectionDescriptorContinuityStore();
                machinesRoutes(app, { resolveHomeConnectionDescriptor: async () => await readHomeConnectionDescriptor({
                    env: await readHomeConfigEnv(), continuityStore, visibility: 'authenticated',
                }) });
                accountRoutes(app);
                if (mode === 'manual-ordinary' || mode === 'manual-wake-interrupted') artifactsRoutes(app);
                if (mode === 'manual-input-wake') {
                    changesRoutes(app);
                    sessionRoutes(app);
                    sessionPendingRoutes(app);
                }
                automationRoutes(app);
                if (signedEvent) {
                    const plugins = { HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' };
                    for (const [name, value] of Object.entries(plugins)) vi.stubEnv(name, value);
                    app.decorate('forwardManagedPluginWebhookToMachine', async (request: Parameters<ForwardManagedPluginWebhookOperation>[0]) =>
                        subscribeOnMachine?.(request) ?? { kind: 'unavailable', code: 'mcp_sign_in_required' });
                    registerPluginWebhookIngressRoute(app, { env: process.env });
                    registerPluginWebhookEndpointRoutes(app, undefined, plugins);
                }
                featuresRoutes(app, { homeConnectionDescriptorContinuityStore: continuityStore });
                if (manual) closeBroker.push(startSocket(app));
                const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
                const registerGuest = async (registration: NonNullable<Awaited<ReturnType<typeof enrollHostedPresetSandboxInTx>>['nativeRegistration']>,
                    expectedIntentRevision: number) => {
                    if (registration.kind !== 'hosted') throw new Error('Expected the Restricted guest sign-in');
                    await registerAndPersistRestrictedBootstrapEnrollment({ verified: await verifyRestrictedBootstrapEnrollment({ registration,
                        enrollment: { homeId, managedId, requestId: runId, expectedIntentRevision } }),
                        runtimeOrigin: serverHttpBaseUrl, serverId: configuration.activeServerId, timeoutMs: () => 10_000 });
                };
                let scheduledRegistration: Extract<NonNullable<Awaited<ReturnType<typeof enrollHostedPresetSandboxInTx>>['nativeRegistration']>,
                    { kind: 'hosted' }> | undefined;
                const nativeToken = randomUUID();
                const docker = realSsh ? await (async () => {
                    const scratch = await createTempDirHandle({ prefix: 'broker-ssh-restart-' });
                    closeBroker.push(() => scratch.cleanup());
                    const servers = await startDockerServers(scratch.path, nativeToken);
                    closeBroker.push(() => servers.dispose());
                    return servers;
                })() : undefined;
                const recoveredStartAbsent = mode === 'manual-recovered-start-absent';
                const repeatedWake = mode === 'manual-repeat-wake-cut' || mode === 'manual-repeat-wake-delivered'
                    || mode === 'manual-repeat-wake-absent';
                const unconfirmedProviderWake = mode === 'manual-wake-provider-reply-lost' || mode === 'manual-wake-provider-unapplied';
                const provider = { ...(recoveredStartAbsent || repeatedWake || unconfirmedProviderWake ? { standardHourUsd: 1 } : {}), id: mode === 'manual-terms' ? randomUUID() : 'first',
                    state: 'active' as const, provider: realSsh ? launch.provider : { pluginId: 'happier.machine.boat', localId: 'boat' } };
                const fallbackProvider = { ...provider, id: mode === 'manual-terms' ? randomUUID() : 'second' };
                const attemptedProviders: string[] = [];
                let readProviderCreations: (() => number) | undefined;
                const recoveryLocator = base64(tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(81)).publicKey);
                const appCredentials = async () => {
                    const provenance = { kind: 'account', authority: 'present_user', signIn: 'new' } as const;
                    const signIn = scheduled || mode === 'manual-input-wake'
                        ? await inTx(tx => auth.createRefreshableTokenInTx(tx, accountId, undefined, provenance))
                        : { token: await createAccountTokenForTests(accountId, provenance) };
                    return { ...signIn, ...(accountMode === 'plain' ? {} : { secret: base64(recoverySecret), recoveryLocator }) };
                };
                const guestMachineRegistrations: string[] = [];
                let guestProfileId: string | undefined;
                async function prepareBrokerProviders() {
                    const operatorRecovery = signerChangePending ? new Uint8Array(32).fill(81) : randomBytes(32);
                    const operatorSeed = deriveAccountSigningSeedV2(operatorRecovery);
                    const operatorPublicKey = await deriveAccountMlDsa65PublicKey(operatorSeed);
                    const operator = signerChangePending ? { id: accountId } : await db.account.create({ data: { encryptionMode: 'e2ee',
                        ...(mode === 'manual-terms' ? { homeRole: 'owner', pqSigningPublicKey: Buffer.from(operatorPublicKey) } : {}) } });
                    const operatorSigningPublicKey = base64(operatorPublicKey);
                    closeBroker.push(() => { operatorRecovery.fill(0); operatorSeed.fill(0); });
                    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
                    closeBroker.push(() => { wrapping.secretKey.fill(0); });
                    const key = { keyId: 'broker-wrap', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
                    const rentalReceiptSeed = randomBytes(32);
                    closeBroker.push(() => { rentalReceiptSeed.fill(0); });
                    const receiptPublicKey = base64(await deriveAccountMlDsa65PublicKey(rentalReceiptSeed));
                    const web = createBoatWeb(homeId, () => Date.now(), () => {
                        const guest = createHostedPlainGuest(homeId, undefined, installation);
                        return { ...guest, async run(command, stdin) {
                            if (manual && command.includes('installation-public-key')) guestPublicKeyReads += 1;
                            if (manual && command.includes('enroll-remote')) {
                                guestStage = 'stdin';
                                if (!stdin) throw new Error('Expected the sealed registration on private stdin');
                                const packet = await readManagedEnrollmentInputFromStdin(Readable.from([stdin]));
                                expect(packet.bootstrapRegistration).toMatchObject({ kind: 'sealed-registration',
                                    homeId, installationId: installation.installationId });
                                expect(packet.bootstrapRegistration).not.toHaveProperty('token');
                                expect(command).not.toContain('sealedContent');
                                const { homeTarget, ...enrollment } = packet;
                                const enrolled = await runRemoteTerminalEnrollment({
                                    ...enrollment, target: await resolveCliHomeTarget(homeTarget), timeoutMs: 20_000,
                                    onPairingRequest: () => { throw new Error('Unexpected interactive pairing'); },
                                }).catch((error: unknown) => {
                                    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                                    const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
                                    guestEnrollmentFailure = [error instanceof Error ? error.name : 'unknown', code, status].join(' ');
                                    throw error;
                                });
                                guestStage = 'registered';
                                guestProfileId = enrolled.remoteProfileId;
                                guestMachineRegistrations.push(enrolled.machineId);
                                return JSON.stringify({ kind: 'remote_home_enrollment_result', protocolVersion: 1, ...enrolled });
                            }
                            if (manual && /\bdaemon\b/.test(command)) {
                                guestStage = 'daemon start';
                                const enrolled = guestMachineRegistrations.at(-1);
                                const credentials = guestProfileId && await readStoredCredentialCustodyForServerId(guestProfileId);
                                if (!enrolled || !credentials) throw new Error('The caller started a daemon before enrollment');
                                const privateKey = decodeBase64(identity.privateKey, 'base64url');
                                const installationProof = signMachineInstallationProof({ privateKey,
                                    payload: { version: 1, accountId, machineId: enrolled, installationId: identity.installationId },
                                });
                                privateKey.fill(0);
                                const { io } = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
                                const socket = io(serverHttpBaseUrl, { path: '/v1/updates', transports: ['websocket'],
                                    autoConnect: false, reconnection: false, timeout: 5_000,
                                    auth: {
                                        ...buildMachineScopedSocketAuth({ token: credentials.token, machineId: enrolled,
                                            installationId: identity.installationId, installationProof }),
                                        ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                                    },
                                });
                                closeBroker.push(() => { socket.disconnect(); });
                                await new Promise<void>((resolve, reject) => {
                                    socket.once('connect', resolve);
                                    socket.once('connect_error', reject);
                                    socket.connect();
                                });
                                guestStage = 'socket connected';
                                announceGuestAvailable = () => socket.emit('machine-alive', { machineId: enrolled, time: Date.now() });
                                announceGuestAvailable();
                                await expect.poll(async () => (await db.machine.findUniqueOrThrow({ where: { id: enrolled } })).active)
                                    .toBe(true);
                                guestStage = 'online';
                                return JSON.stringify({ ok: true });
                            }
                            if (command.includes('enroll-remote')) {
                                if (!stdin) throw new Error("Expected the Broker's guest enrollment payload");
                                const packet = JSON.parse(stdin);
                                const registration = ManagedBootstrapRegistrationV1Schema.parse(packet.bootstrapRegistration);
                                if (!('kind' in registration) || registration.kind !== 'hosted') throw new Error('Expected hosted registration');
                                expect(packet.managedEnrollment).toMatchObject({ homeId, managedId, requestId: runId });
                                await registerGuest(registration, packet.managedEnrollment.expectedIntentRevision);
                                scheduledRegistration = registration;
                            }
                            return await guest.run(command, stdin);
                        } };
                    });
                    readProviderCreations = () => web.state.created;
                    readProviderRenewals = () => web.calls.filter(call => call.startsWith('PATCH /api/v1/sandboxes/')).length;
                    const native = (id: string) => [...web.sandboxes.values()].find(sandbox => sandbox.managedId === id);
                    readNativeTtl = id => native(id)?.ttlSeconds;
                    readNativeState = id => native(id)?.state;
                    const store = await createBrokerTestDatabase();
                    closeBroker.push(() => store.close());
                    const submitToken = randomBytes(32).toString('base64url');
                    const broker = await createPrivateDeploymentBroker({
                        databaseUrl: store.url, brokerId, key, proofLifetimeMs: 55_000,
                        submissionTokens: [{ homeId, token: submitToken }], rentalReceiptSeed,
                        ...(signerChangePending ? {} : { rentalOperatorSigningPublicKey: operatorSigningPublicKey }),
                        fetchProvider: async (url, init) => {
                            if (docker) {
                                return new URL(String(url)).hostname === 'api.hetzner.cloud'
                                    ? docker.web.fetch(url, init) : fetch(url, init);
                            }
                            const path = new URL(String(url)).pathname;
                            if (interruptedStart && init?.method === 'POST' && path.endsWith('/commands')) {
                                const command = JSON.parse(await new Response(init.body).text()).command;
                                if (/service\W+install\b|daemon\W+start\b/.test(command) && ++daemonStartAttempts === 1) {
                                    return Response.json({ ok: true, exitCode: 1, signal: null, stdout: '', stderr: 'Service installation failed' });
                                }
                            }
                            if (init?.method === 'POST' && path === '/api/v1/sandboxes') {
                                const token = new Headers(init.headers).get('authorization');
                                if (token === `Bearer key-of-${provider.id}`) {
                                    attemptedProviders.push(provider.id);
                                    return Promise.resolve(Response.json({ ok: false, code: 'billing_required' }, { status: 402 }));
                                }
                                if (token === `Bearer key-of-${fallbackProvider.id}`) {
                                    attemptedProviders.push(fallbackProvider.id);
                                    if (mode === 'manual-provider-refusal') {
                                        return Response.json({ ok: false, code: 'billing_required' }, { status: 402 });
                                    }
                                }
                            }
                            if (cutProviderWake && init?.method === 'POST' && path.endsWith('/resume')) {
                                if (cutProviderWake === 'before') {
                                    cutProviderWake = undefined;
                                    throw new TypeError('Connection closed before the provider received Wake');
                                }
                                const response = await web.request(url, init);
                                // The first GET moves the stand-in from provisioning to ready.
                                // Lose that answer inside the adapter, before it can confirm Wake.
                                cutProviderWake = 'inspection';
                                return response;
                            }
                            const response = await web.request(url, init);
                            if (cutProviderWake === 'inspection' && (!init?.method || init.method === 'GET')
                                && /^\/api\/v1\/sandboxes\/[^/]+$/u.test(path)) {
                                cutProviderWake = undefined;
                                throw new TypeError('Connection closed after the provider applied Wake');
                            }
                            if (beforeReadyWakeReply && (!init?.method || init.method === 'GET')
                                && /^\/api\/v1\/sandboxes\/[^/]+$/u.test(path) && response.ok
                                && (await response.clone().json()).sandbox?.state === 'ready') {
                                const beforeReply = beforeReadyWakeReply;
                                beforeReadyWakeReply = undefined;
                                await beforeReply();
                            }
                            if (mode === 'manual-review-provider-archived-get' && (!init?.method || init.method === 'GET')
                                && /^\/api\/v1\/sandboxes\/[^/]+$/u.test(path) && response.ok && !stopReplyCut) {
                                const body = await response.clone().json();
                                if (body.sandbox?.state === 'archived' && typeof body.sandbox.stoppedAt === 'string') {
                                    providerStoppedAt = Date.parse(body.sandbox.stoppedAt);
                                    stopReplyCut = true;
                                    throw new TypeError('Connection closed after the provider archived the computer');
                                }
                            }
                            return response;
                        },
                        resolveProviderAddresses: async () => ['1.1.1.1'],
                    });
                    closeBroker.push(() => broker.close());
                    const unansweredStart = mode === 'manual-unanswered-start' || mode === 'manual-unanswered-start-and-pause';
                    if (unansweredStart) {
                        // Model an interruption at the Broker's result write after the native Start.
                        await store.database.query(`CREATE FUNCTION lose_start_result() RETURNS trigger LANGUAGE plpgsql AS $$
                            BEGIN
                                IF EXISTS (SELECT 1 FROM broker_rental WHERE start_operation_id = NEW.operation_id AND native_result->>'kind' = 'bound') THEN
                                    RETURN OLD;
                                END IF;
                                RETURN NEW;
                            END
                        $$`);
                        await store.database.query(`CREATE TRIGGER lose_start_result BEFORE UPDATE OF result ON broker_operation
                            FOR EACH ROW EXECUTE FUNCTION lose_start_result()`);
                    }
                    const webhookAnswers: Record<string, unknown>[] = [];
                    let beforeWebhookAnswer: (() => Promise<void>) | undefined;
                    const origin = await startHttpsTestTransport(broker.app, closeBroker, '127.0.0.1', async (path, status) => {
                        if (path === PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 && status === 200) {
                            await beforeWebhookAnswer?.();
                        }
                        if (path === delayReplyFor && status === (mode === 'manual-review-fallback' ? 409 : 200)) {
                            delayReplyFor = undefined;
                            replyArrived.resolve();
                            await releaseReply.promise;
                        }
                        if (cutRentalPressReply && path === BROKER_JOBS_PATH_V1 && status === 200) {
                            cutRentalPressReply = false;
                            return true;
                        }
                        if (path === BROKER_RENTAL_HOME_PATH_V1 && cutRenewal === 'reply' && status === 200) {
                            cutRenewal = undefined;
                            return true;
                        }
                        if (path === BROKER_JOBS_PATH_V1 && status === 403) rejectedRentalStatuses.push(status);
                        if ((!unansweredStart && !recoveredStartAbsent && mode !== 'manual-lost' && mode !== 'manual-lost-computer' && mode !== 'manual-lost-computer-expired' && mode !== 'manual-recovered-start-gone' && mode !== 'manual-lost-computer-canceled')
                            || droppedAnswer || path !== BROKER_JOBS_PATH_V1 || status !== 200) return false;
                        droppedAnswer = true;
                        return true;
                    }, path => {
                        if (signerChangePending && (path === BROKER_ENTRIES_PATH_V1 || path === BROKER_JOBS_PATH_V1)) {
                            brokerRequests.push(path);
                            if (cutSignerChange && path === BROKER_ENTRIES_PATH_V1) return true;
                        }
                        if (path !== BROKER_RENTAL_HOME_PATH_V1 || cutRenewal !== 'request') return false;
                        cutRenewal = undefined;
                        return true;
                    }, (path, incoming) => {
                        if (!signedEvent || path !== PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 || incoming.statusCode !== 200) return;
                        const chunks: Buffer[] = [];
                        incoming.on('data', chunk => chunks.push(chunk));
                        incoming.on('end', () => webhookAnswers.push(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
                    });
                    if (!docker) for (const [name, value] of Object.entries(homeGuestCliEnv())) vi.stubEnv(name, value);
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
                    const sendBroker = (url: string, payload: object) => broker.app.inject({
                        method: 'POST', url, headers: { authorization: `Bearer ${submitToken}` }, payload,
                    });

                    const enrolledEntries = [];
                    let editTerms: (() => Promise<{ entryDigest: string; setDailySpendLimit(): Promise<void>; withdraw(): Promise<void> }>) | undefined;
                    if (mode === 'manual-terms') {
                        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
                        const { prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal } = await import(
                            '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
                        const token = await createAccountTokenForTests(operator.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                        const authority = { homeId, accountId: operator.id, isCurrent: () => true,
                            credentials: { token, secret: base64(operatorRecovery) }, encryptionMode: 'e2ee' as const };
                        const post = async (path: string, value: object) => {
                            const answer = await fetch(new URL(path, serverHttpBaseUrl), { method: 'POST',
                                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                                body: JSON.stringify(value) });
                            const body: unknown = await answer.json();
                            expect(answer.status, JSON.stringify(body)).toBe(200);
                            return HomeComputeReadV1Schema.parse(body);
                        };
                        const save = async (offered: typeof provider, expectedRevision: number,
                            previous?: { entryDigest: string; version: number }) => {
                            const prepared = await prepareInstalledBrokerEntry(authority, {
                                brokerId, wrappingKey: { keyId: key.keyId, publicKey: base64(key.publicKey) },
                                entry: { entryId: offered.id, entryVersion: previous ? previous.version + 1 : 1,
                                    ref: { service: { pluginId: offered.provider.pluginId, localId: 'boat-account' }, accountId: offered.id },
                                    authenticationModeId: 'token', destination: null, settings: { rental: { authority: 'operator',
                                        provider: { ...offered, allowedSizes: ['small'], standardHourUsd: previous ? 2 : 1,
                                            ...(previous ? { machinesAtOnce: 3 } : {}) } } } },
                                secret: { credentialValues: { token: `key-of-${offered.id}` }, configurationValues: {} },
                            });
                            if (!prepared) throw new Error('Expected the App to prepare the reviewed provider entry');
                            const job = await prepareInstalledBrokerPress(authority, { brokerId, entries: [prepared], proofLifetimeMs: 55_000,
                                actionId: previous ? HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 : HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1,
                                input: { kind: 'rental-entry-save', enrollment: prepared.enrollment,
                                    ...(previous ? { previousEntryDigest: previous.entryDigest } : {}) } });
                            if (!job) throw new Error('Expected the App to sign the provider save');
                            const updated = await post(previous ? '/v1/home/compute/providers/key/replace' : '/v1/home/compute/providers/connect', {
                                expectedRevision, includeProviderPolicy: true, brokerJob: job,
                                ...(previous ? { providerId: offered.id } : { provider: offered.provider }),
                            });
                            const entry = updated.providers.find(item => item.entry.id === offered.id)?.entry;
                            if (!entry?.broker) throw new Error('Expected the Home to retain the signed entry');
                            return { updated, entry: { ...entry, broker: entry.broker }, prepared };
                        };
                        const initial = await post('/v1/home/compute/get', { includeProviderPolicy: true });
                        const first = await save(provider, initial.revision);
                        const next = await save(fallbackProvider, first.updated.revision);
                        const open = await post('/v1/home/compute/access/set', {
                            expectedRevision: next.updated.revision, access: { who: 'everyone' },
                        });
                        enrolledEntries.push(first.entry, next.entry);
                        editTerms = async () => {
                            const { entryDigest, signedEntry } = next.entry.broker;
                            const replacement = await save(fallbackProvider, open.revision, { entryDigest, version: signedEntry.entry.entryVersion });
                            expect(replacement.entry).toMatchObject({ machinesAtOnce: 3, standardHourUsd: 2 });
                            expect(replacement.entry.broker.entryDigest).not.toBe(entryDigest);
                            let expectedRevision = replacement.updated.revision;
                            return {
                                entryDigest: replacement.entry.broker.entryDigest,
                                setDailySpendLimit: async () => {
                                    const limited = await post('/v1/home/compute/providers/set', { expectedRevision, dailySpendUsd: 0 });
                                    expectedRevision = limited.revision;
                                },
                                withdraw: async () => {
                                    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                                        brokerId, proofLifetimeMs: 55_000, entry: replacement.prepared,
                                        wrappingKey: { keyId: key.keyId, publicKey: base64(key.publicKey) },
                                    });
                                    if (!withdrawal) throw new Error('Expected the App to sign withdrawal of the current entry');
                                    await post('/v1/home/compute/providers/remove', {
                                        expectedRevision, providerId: fallbackProvider.id, withdrawal, includeProviderPolicy: true,
                                    });
                                },
                            };
                        };
                    } else for (const offered of signerChangePending ? [fallbackProvider] : realSsh ? [provider] : [provider, fallbackProvider]) {
                        const header = { v: 1, brokerId, homeId, accountId: operator.id, entryId: randomUUID(), entryVersion: 1,
                            ref: { service: { pluginId: offered.provider.pluginId, localId: realSsh ? 'hetzner-account' : 'boat-account' }, accountId: offered.id },
                            authenticationModeId: 'token', destination: null, ownerSigningPublicKey: operatorSigningPublicKey,
                            settings: { rental: { authority: mode === 'manual-refused' ? 'team' : 'operator', provider: offered, maxRunMs: maxLeaseSeconds * 1_000,
                                maxStorageMs: mode === 'manual-ordinary' || mode === 'manual-wake-interrupted' || unconfirmedProviderWake ? 3 * 24 * 60 * 60_000 : maxLeaseSeconds * 1_000,
                                ...(realSsh ? { presetLaunches: [{ size: 'small', digest: digestBrokerRentalPresetLaunchV1(launch) }] } : {}) } } } satisfies BrokerEntryHeaderV1;
                        const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId),
                            { credentialValues: { token: realSsh ? nativeToken : `key-of-${offered.id}` }, configurationValues: {} });
                        const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
                        const signature = base64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(entry), operatorSeed, randomBytes));
                        const saved = await sendBroker(BROKER_ENTRIES_PATH_V1, { entry, signature, sealedSecret });
                        expect(saved.statusCode).toBe(201);
                        const { entryDigest } = BrokerEntrySuccessV1Schema.parse(saved.json());
                        enrolledEntries.push({ ...offered, broker: { entryDigest, signedEntry: { entry, signature } } });
                    }
                    if (!editTerms) {
                        vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify(enrolledEntries));
                        vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone' }));
                        vi.stubEnv('HAPPIER_COMPUTE_PROVIDER_KEYS', '{}');
                    }
                    const leaveSignerChangePending = async () => {
                        const { signerChange } = await signBrokerSignerChange({ brokerId, homeId, accountId,
                            signingPublicKey: operatorSigningPublicKey, nextSigningPublicKey: accountSigningPublicKey, issuedAt: Date.now(),
                        }, async bytes => base64(await signAccountMlDsa65(bytes, operatorSeed, randomBytes)));
                        await inTx(async tx => {
                            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
                            await adoptBrokerSignerChangeInTx(tx, { accountId, change: signerChange });
                        });
                        expect(await deliverBrokerSignerChange(accountId, new AbortController().signal)).toMatchObject({
                            delivery: { status: 'undelivered' },
                            response: { status: 409, body: { ok: false, errorCode: 'broker_operation_outcome_uncertain' } },
                        });
                        expect(brokerRequests.splice(0)).toEqual([BROKER_ENTRIES_PATH_V1]);
                    };
                    const loseProviderComputer = (id: string) => {
                        const sandbox = [...web.sandboxes].find(([, candidate]) => candidate.managedId === id);
                        if (!sandbox) throw new Error('Expected the provider to have the computer');
                        web.sandboxes.delete(sandbox[0]);
                    };
                    if (scheduled) {
                        removeScheduledComputer = loseProviderComputer;
                        readScheduledPause = async id => {
                            const { rows: [rental] } = await store.database.query<{ paused_at: string }>(
                                'SELECT paused_at FROM broker_rental WHERE managed_id = $1', [id],
                            );
                            return Number(rental?.paused_at);
                        };
                    }
                    return { key, origin, receiptPublicKey, enrolledEntries, operatorId: operator.id, store, editTerms, webhookAnswers, leaveSignerChangePending,
                        setBeforeWebhookAnswer: (update?: () => Promise<void>) => { beforeWebhookAnswer = update; },
                        providerResourceIds: () => [...web.sandboxes.keys()],
                        loseProviderComputer,
                        loseProviderConnection: () => { web.state.isDown = true; },
                        readProviderCalls: () => web.calls.length,
                        readProviderPauses: () => web.calls.filter(call => call.startsWith('POST /api/v1/sandboxes/') && call.endsWith('/stop')).length,
                        readProviderWakes: () => web.calls.filter(call => call.startsWith('POST /api/v1/sandboxes/') && call.endsWith('/resume')).length,
                    };
                }
                const rentalControls = async (
                    account: import('../../../../../ui/sources/sync/ops/actions/actionAccountContext').LazyActionAccountContext, managedId: string,
                ) => {
                    const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                    const { createManagedMachineActionClient } = await import('../../../../../ui/sources/sync/api/machines/managedMachineActions');
                    const read = () => createManagedMachineActionClient({ request: account.request }).execute(MANAGED_GET_ACTION_ID_V1, { homeId, managedId });
                    const press = async (actionId: typeof MANAGED_POWER_SET_ACTION_ID_V1 | typeof MANAGED_DELETE_ACTION_ID_V1, intent: 'stop' | 'resume' | 'delete') =>
                        executeManagedMachineNativeAction({
                            account, actionId, context: { surface: 'ui', authority: 'present_user', actionRequestId: randomUUID() },
                            input: { homeId, managedId, expectedRevision: (await read()).machine.intentRevision,
                                when: 'now', intent, ...(intent === 'delete' ? { reviewedDependencies: true } : {}) },
                        });
                    return { read, press };
                };
                async function proveManualAppStart() {
                    const { key, origin, receiptPublicKey, enrolledEntries, store, providerResourceIds, editTerms, operatorId,
                        loseProviderComputer, loseProviderConnection, readProviderCalls, readProviderPauses, readProviderWakes, leaveSignerChangePending } = await prepareBrokerProviders();
                    const homeHost = 'home.example.test';
                    const homeOrigin = docker ? await (async () => {
                        const tls = await createEphemeralTlsServerFixture({ additionalDnsNames: [homeHost] });
                        closeBroker.push(() => tls.cleanup());
                        const [key, cert, ca] = await Promise.all([
                            readFile(tls.privateKeyPath), readFile(tls.leafCertificatePath), readFile(tls.caCertificatePath, 'utf8'),
                        ]);
                        const previousCas = getCACertificates('default');
                        setDefaultCACertificates([...previousCas, ca]);
                        closeBroker.push(() => setDefaultCACertificates(previousCas));
                        const ingress = await startHttpRequestRecordingProxy({
                            targetBaseUrl: serverHttpBaseUrl, listenHost: docker.homeHost, tls: { key, cert },
                        });
                        closeBroker.push(() => ingress.stop());
                        const origin = new URL(ingress.baseUrl);
                        origin.hostname = homeHost;
                        for (const [name, value] of Object.entries(await docker.env(tls.caCertificatePath, origin.origin))) vi.stubEnv(name, value);
                        return origin.origin;
                    })() : await startHttpsTestTransport(app, closeBroker, homeHost);
                    mapAppHomeTransport(homeHost, closeBroker, docker?.homeHost);
                    vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', homeOrigin);
                    vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', homeOrigin);
                    const { Platform } = await import('react-native');
                    const originalPlatform = Platform.OS;
                    Object.assign(Platform, { OS: 'ios' });
                    closeBroker.push(() => { Object.assign(Platform, { OS: originalPlatform }); embeddedApp.config = undefined; });
                    embeddedApp.config = { happierCloudBrokerPin: { v: 1, homeId, homeOrigin, brokerId,
                        wrappingKey: { keyId: key.keyId, publicKey: base64(key.publicKey) }, rentalReceiptPublicKey: receiptPublicKey,
                        proofLifetimeMs: 55_000, callbackUrl: origin + BROKER_OAUTH_CALLBACK_PATH_V1,
                        appCallbackUrl: homeOrigin + CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1 } };
                    const { loadAppConfig } = await import('../../../../../ui/sources/sync/runtime/appConfig');
                    expect(loadAppConfig().happierCloudBrokerPin).toMatchObject({ homeId, rentalReceiptPublicKey: receiptPublicKey });
                    if (plainSigningSeed) {
                        const { plainInstalledBrokerSignerKey } = await import('../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner');
                        const { writeDeviceLocalStorageString } = await import('../../../../../ui/sources/auth/storage/deviceLocalStorage');
                        await writeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(homeId, accountId), base64(plainSigningSeed));
                    }
                    await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                        accountId, kind: 'purchased', credits: 10_000, key: 'broker-manual-start-credit',
                    }));
                    const { restoreServerAccountForTest, settleInitialHomeReadsForTest } = await import(
                        '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
                    const { captureLazyActionAccountContext } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
                    const { executeUiManagedAccountAcquire } = await import('../../../../../ui/sources/sync/api/machines/managedMachineAccountAcquire');
                    const { settleUiBrokerRentalEnrollment } = await import('../../../../../ui/sources/sync/api/machines/brokerRentalAccountEnrollment');
                    const { createManagedMachineActionClient } = await import('../../../../../ui/sources/sync/api/machines/managedMachineActions');
                    let wakeAdmissionCut = false;
                    let cutWakeAdmission = false;
                    const interruptedEnrollments: string[] = [];
                    let beforeRentalAdmission: (() => Promise<void>) | undefined;
                    const restore = async () => await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId,
                        credentials: await appCredentials(), request: async (url, init) => {
                            if (beforeRentalAdmission && String(url).endsWith('/v1/machines/managed/controller/admit')) {
                                const stageSignerChange = beforeRentalAdmission;
                                beforeRentalAdmission = undefined;
                                await stageSignerChange();
                            }
                            const response = await fetch(url, init);
                            if (cutWakeAdmission && response.ok && String(url).endsWith('/admit-control')) {
                                cutWakeAdmission = false;
                                wakeAdmissionCut = true;
                                throw new TypeError('Connection closed after Wake admission');
                            }
                            if (interruptRunNow === true && response.ok && String(url).endsWith('/enrollment-context')) {
                                const enrollment = ManagedBrokerRentalEnrollmentActionV1Schema.parse(JSON.parse(String(init?.body)));
                                interruptedEnrollments.push(enrollment.managedId);
                                throw new TypeError('Connection closed during guest enrollment');
                            }
                            if (String(url).endsWith('/enrollment-context') && !response.ok) {
                                const body: unknown = await response.clone().json().catch(() => null);
                                completionRefusal = `${response.status} ${body && typeof body === 'object' && 'code' in body ? body.code : 'unknown'}`;
                            }
                            return response;
                        } });
                    const first = await restore();
                    await settleInitialHomeReadsForTest();
                    const firstAccount = await captureLazyActionAccountContext(first.serverId);
                    const requestId = randomUUID();
                    const hearingSince = Date.now();
                    let slotsFreed = 0;
                    let scheduledSweep: { now: number; nextAt: number | undefined } | undefined;
                    const sweep = async () => {
                        const errors: unknown[] = [];
                        const now = new Date();
                        const nextAt = await sweepHomeBrokerRentalLeases({ homeId, signal: new AbortController().signal,
                            now, hearingSince, retryDelayMs: 1_000, onSlotFreed: () => { slotsFreed += 1; },
                            onError: error => errors.push(error), readRunEnds: readBrokerComputersOfEndedRuns });
                        scheduledSweep = { now: now.getTime(), nextAt };
                        return errors;
                    };
                    const realNow = Date.now.bind(Date);
                    let clock: ReturnType<typeof vi.spyOn<typeof Date, 'now'>> | undefined;
                    const advance = (at: number) => {
                        if (!clock) {
                            vi.useFakeTimers({ toFake: ['Date'] });
                            clock = vi.spyOn(Date, 'now');
                            closeBroker.push(() => {
                                clock?.mockRestore();
                                vi.useRealTimers();
                            });
                        }
                        const offset = at - realNow();
                        vi.setSystemTime(at);
                        // Provider transitions poll against Date.now(). Keep elapsed time moving at each test instant.
                        clock.mockImplementation(() => realNow() + offset);
                    };
                    const currentHolds = async () => await db.hostedSandboxLease.count({ where: {
                        accountId, status: { in: ['reserved', 'running', 'hibernated'] },
                    } });
                    const readWallet = async () => await inReadSnapshot(tx => readSandboxWalletInTx(
                        tx, { accountId, teamId: null }, { kind: 'disabled' },
                    ));
                    const readWalletBalance = async () => {
                        const wallet = await readWallet();
                        return wallet.availableIncluded + wallet.availablePurchased;
                    };
                    if (interruptRunNow) {
                        try {
                            const terms = await firstAccount.request('/v1/account/legal/terms-acceptance', { method: 'POST',
                                headers: { 'content-type': 'application/json' },
                                body: JSON.stringify({ context: 'cloud_machine', termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } }) });
                            expect(terms.status).toBe(200);
                            const { setHostedWorkflowCustody } = await import('../../../../../ui/sources/sync/ops/settings/hostedWorkflowCustody');
                            expect(await setHostedWorkflowCustody(firstAccount, { enabled: true }, async () => {})).toEqual({ enabled: true });
                            const { createUiWorkflowAction } = await import('../../../../../ui/sources/sync/ops/actions/workflowActionDeps');
                            let startOnGuest: import('../../../../../ui/sources/sync/ops/actions/accountActionTransport').AccountActionTransport;
                            let transportFailure: unknown;
                            const action = createUiWorkflowAction({ account: firstAccount,
                                ...(interruptRunNow === 'refused-start' ? { transport: async input => await startOnGuest(input).catch(error => { transportFailure = error; throw error; }) } : {}) });
                            const ownMachineId = randomUUID();
                            await db.machine.create({ data: { id: ownMachineId, accountId, metadata: '{}',
                                active: false, lastActiveAt: new Date() } });
                            const context = () => ({ surface: 'ui' as const, authority: 'present_user' as const,
                                serverId: firstAccount.serverId, runtimeAccountId: accountId, actionRequestId: randomUUID(), actionCaller: { kind: 'host' as const } });
                            const save = await action({ actionId: WORKFLOW_TRIGGER_ADD_ACTION_ID, context: context(), input: {
                                target: { kind: 'inline', definition: material.definition.inlineDefinition! },
                                project: { machineId: ownMachineId, directory: '/work', sessionPlacement: { kind: 'preset', homeId, presetId } },
                                executionTarget: { kind: 'session' }, armingCustody: 'hosted', armingIssuer: 'private_provision_broker',
                                trigger: { kind: 'schedule', enabled: true,
                                    schedule: { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } },
                            } });
                            if (isActionExecuteFailure(save)) throw new Error(JSON.stringify(save));
                            const saved = WorkflowTriggerWriteResultV1Schema.parse(save);
                            expect(saved).not.toHaveProperty('postWriteFailure');
                            const initialBalance = await readWalletBalance();
                            if (mode === 'manual-provider-refusal') {
                                const runNow = () => action({ actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
                                    context: context(), input: { automationId: saved.set.automationId, idempotencyKey: 'same-request' } });
                                const first = await runNow();
                                expect(first, JSON.stringify(first)).toMatchObject({ ok: false, errorCode: 'native_billing_required' });
                                const repeated = await runNow();
                                expect(repeated).toEqual(first);
                                const { deriveBrokerWorkflowRunNowOperationIdV1 } = await import('@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1');
                                const { managedMachineActionEndpointPathV1 } = await import('@happier-dev/protocol/machines/managed/actionsV1');
                                const creationRequestId = deriveBrokerWorkflowRunNowOperationIdV1({
                                    brokerId, homeId, accountId, automationId: saved.set.automationId, idempotencyKey: 'same-request',
                                });
                                const other = await createAccountTokenForTests(operatorId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                                const privateResult = await app.inject({ method: 'POST',
                                    url: managedMachineActionEndpointPathV1(MANAGED_GET_ACTION_ID_V1),
                                    headers: { authorization: `Bearer ${other}` }, payload: { homeId, creationRequestId },
                                });
                                expect(privateResult.statusCode, privateResult.body).toBe(404);
                                expect(privateResult.json()).toMatchObject({ code: 'managed_not_found' });
                                expect(attemptedProviders).toEqual([provider.id, fallbackProvider.id]);
                                expect(await currentHolds()).toBe(0);
                                expect(await readWalletBalance()).toBe(initialBalance);
                                return;
                            }
                            if (interruptRunNow === 'refused-start') {
                                let acceptedReplyLost = false;
                                let firstRunId: string | undefined;
                                let refusedManagedId: string | undefined;
                                let acceptedManagedId: string | undefined;
                                startOnGuest = async ({ machineId, target, requestId, actionId, payload }) => {
                                    const start = WorkflowRunStartRequestV1Schema.parse(payload);
                                    const brokerRental = start.brokerRental;
                                    if (!brokerRental) throw new Error('Expected the manual rental');
                                    const runId = brokerRental.operationId;
                                    const installationNow = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
                                    expect(installationNow.active).toBe(true);
                                    const confirmation = projectWorkflowRequesterConfirmationInputV1({ actionId, target, requestId }, start);
                                    const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                                    const machineKey = randomBytes(32);
                                    const envelope = sealExternalActionRequestV2({
                                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                                        binding: { serverIdentityId: homeId, accountId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch },
                                            actionId, requestId, target },
                                        input: start, material: { type: 'dataKey', machineKey, contentRoot: rotatedRoot }, randomBytes,
                                    });
                                    const issued = await firstAccount.request('/v1/actions/workflow.run.start/execution-authorization', {
                                        method: 'POST', headers: { 'content-type': 'application/json' },
                                        body: JSON.stringify({ v: 1, machineId, envelope,
                                            workflowRequesterConfirmation: { ...confirmation, stepActionIds: [],
                                                requesterDisclosure: { custodianAccountId: accountId, effectiveAccessClass: 'restricted' } } }),
                                    });
                                    const raw: unknown = await issued.json();
                                    expect(issued.status, JSON.stringify(raw)).toBe(200);
                                    const signed = ExternalActionExecutionAuthorizationV1Schema.parse(raw);
                                    const installationRecipient = signed.installationRecipient
                                        && await verifyRestrictedSpawnSessionRecipientV1({ binding: signed.binding, installation: signed.installationRecipient });
                                    if (!installationRecipient) throw new Error('Expected the signed installation recipient');
                                    const runDataKey = randomBytes(32);
                                    const encryptedDataKey = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                                        purpose: 'workflow-run', contentRoot: rotatedRoot, dataKey: runDataKey, randomBytes }));
                                    const proof = sealManagedControllerActionCodecV1({ authorization: signed,
                                        ...await loadInstallationRecipientV1(installationRecipient), material: { type: 'dataKey', machineKey }, randomBytes,
                                        restrictedWorkflowBirth: {
                                            accountXWingPublicKey: encodeBase64(currentRecipient.publicKey),
                                            accountXWingPublicKeyFingerprint: computeContentPublicKeyFingerprint(currentRecipient.publicKey),
                                            birth: { runDataKey: encodeBase64(runDataKey), dataEncryptionKey: encryptedDataKey,
                                                launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({})) },
                                        },
                                    });
                                    const origin = { kind: 'direct' } as const;
                                    const accepted = await materializeWorkflowAcceptedSnapshotV1({
                                        definition: material.definition.inlineDefinition!, admission: { kind: 'user' },
                                        context: { source: { kind: 'inline' }, machineId, executionTarget: { kind: 'session' },
                                            workspaceTarget: { project: { machineId, directory: '/work', checkoutRootPath: '/work' } },
                                            origin, authorization: { principal: { kind: 'host' } } },
                                        effects: { resolveTargetAvailability: async () => true, resolveSessionTarget: async () => null,
                                            readActionContract: async () => null },
                                    });
                                    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
                                    const accountCurrentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, accountId));
                                    if (!accountCurrentness) throw new Error('Expected the Account currentness');
                                    if (mode !== 'manual-lost' && !acceptedReplyLost && !refusedManagedId) {
                                        refusedManagedId = brokerRental.managedId;
                                        firstRunId = runId;
                                        await db.automationTrigger.update({ where: { id: saved.triggerId }, data: { enabled: false } });
                                    }
                                    const [recipientRow] = await inTx(tx => readExplicitResourceRecipientAccountsInTx(tx, [accountId], {}));
                                    const recipientContentPublicKeyFingerprint = recipientRow?.currentRecipient?.recipient.bindingFingerprint;
                                    if (!recipientContentPublicKeyFingerprint) throw new Error('Expected the current Run owner recipient');
                                    try {
                                        await admitWorkflowRun({ accountId, runId, origin, machineId, accountCurrentness, brokerRental,
                                            pressedWorkflowStart: { token: proof.token, binding: proof.binding, requesterAccountContext: proof.requesterAccountContext },
                                            recipientKeyEnvelopes: [{ recipientAccountId: accountId,
                                                recipientContentPublicKeyFingerprint, encryptedDataKey }],
                                            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                                                mode: 'e2ee', runDataKey, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
                                                acceptedSnapshot: accepted.snapshot })),
                                        });
                                    } catch (error) {
                                        if (!(error instanceof WorkflowRunServiceError) || refusedManagedId !== brokerRental.managedId) throw error;
                                        return { ok: false, errorCode: error.code, error: error.code };
                                    }
                                    acceptedManagedId = brokerRental.managedId;
                                    acceptedReplyLost = true;
                                    return { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };
                                };
                                const runNow = (idempotencyKey: string) => action({ actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
                                    context: context(), input: { automationId: saved.set.automationId, idempotencyKey } });
                                if (mode === 'manual-lost') {
                                    const interrupted = await runNow('same-request');
                                    expect(isActionExecuteFailure(interrupted), JSON.stringify(interrupted)).toBe(true);
                                    expect(droppedAnswer).toBe(true);
                                    const hold = await db.hostedSandboxLease.findFirstOrThrow({ where: { accountId, status: 'reserved' } });
                                    const managedId = hold.managedMachineId;
                                    const { rows: [savedStart] } = await store.database.query<{ retention: { endsAt: number } }>(
                                        'SELECT retention FROM broker_rental WHERE managed_id = $1', [managedId],
                                    );
                                    expect(savedStart?.retention.endsAt).toBeGreaterThan(Date.now());
                                    expect(await sweep()).toEqual([]);
                                    const { brokerRental } = await createManagedMachineActionClient({ request: firstAccount.request })
                                        .execute(MANAGED_GET_ACTION_ID_V1, { homeId, managedId });
                                    expect(brokerRental?.answer).toMatchObject({ managedId, endsAt: savedStart!.retention.endsAt });
                                    const lost = await runNow('same-request');
                                    if (transportFailure) throw transportFailure;
                                    expect(lost, JSON.stringify(lost)).toMatchObject({ ok: false, errorCode: 'server_unreachable' });
                                    expect(acceptedReplyLost).toBe(true);
                                    expect(acceptedManagedId).toBe(managedId);
                                    const joined = await runNow('same-request');
                                    expect(isActionExecuteFailure(joined), JSON.stringify(joined)).toBe(false);
                                    expect(await db.automationRun.count({ where: { managedCreationId: managedId } })).toBe(1);
                                    expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })))
                                        .toMatchObject({ id: hold.id, status: 'running', expiresAt: hold.expiresAt });
                                    expect(providerResourceIds()).toHaveLength(1);
                                    return;
                                }
                                const refused = await runNow('refused');
                                if (transportFailure) throw transportFailure;
                                expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
                                expect(refusedManagedId).toBeDefined();
                                expect(await db.automationRun.count({ where: { id: firstRunId } })).toBe(0);
                                expect(readNativeState(refusedManagedId!)).toBe('ready');
                                const running = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: refusedManagedId! } });
                                advance(running.startedAt!.getTime() + 5 * 60_000);
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(refusedManagedId!)).toBe('archived');
                                expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: running.id } })).status).toBe('hibernated');
                                expect(slotsFreed).toBe(1);
                                const afterStop = await readWalletBalance();
                                expect(afterStop).toBeGreaterThan(initialBalance - running.reservedCredits);
                                expect(afterStop).toBe(initialBalance);
                                expect(await sweep()).toEqual([]);
                                expect(await readWalletBalance()).toBe(afterStop);
                                restoreFirstClock();
                                await db.automationTrigger.update({ where: { id: saved.triggerId }, data: { enabled: true } });
                                const lost = await withConfiguredDaemonTestHome({ prefix: 'happier-manual-workflow-rejoined-' }, async () => {
                                    identity = await readOrCreateInstallationIdentity();
                                    installation = await guestInstallation();
                                    return runNow('accepted');
                                });
                                if (transportFailure) throw transportFailure;
                                expect(lost, JSON.stringify(lost)).toMatchObject({ ok: false, errorCode: 'server_unreachable' });
                                expect(acceptedReplyLost).toBe(true);
                                expect(await db.automationRun.findFirstOrThrow({ where: { managedCreationId: acceptedManagedId! } }))
                                    .toMatchObject({ state: 'queued' });
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(acceptedManagedId!)).toBe('ready');
                                const candidatesBeforeReplay = attemptedProviders.length;
                                const joined = await runNow('accepted');
                                expect(isActionExecuteFailure(joined), JSON.stringify(joined)).toBe(false);
                                expect(await db.automationRun.count({ where: { managedCreationId: acceptedManagedId! } })).toBe(1);
                                expect(attemptedProviders).toHaveLength(candidatesBeforeReplay);
                                return;
                            }
                            const counts = [];
                            for (const idempotencyKey of ['first', 'first', 'second']) {
                                const result = await action({ actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, context: context(),
                                    input: { automationId: saved.set.automationId, idempotencyKey } });
                                expect(isActionExecuteFailure(result), JSON.stringify(result)).toBe(true);
                                counts.push([await currentHolds(), providerResourceIds().length]);
                            }
                            expect(counts).toEqual([[1, 1], [1, 1], [2, 2]]);
                            expect(interruptedEnrollments).toHaveLength(3);
                            expect(interruptedEnrollments[1]).toBe(interruptedEnrollments[0]);
                            expect(interruptedEnrollments[2]).not.toBe(interruptedEnrollments[0]);
                            expect(await db.automationRun.count({ where: { automationId: saved.set.automationId } })).toBe(0);
                            const { rows: signedPresses } = await store.database.query<{ press_operation_id: string }>(
                                'SELECT DISTINCT press_operation_id FROM broker_rental WHERE account_id = $1', [accountId],
                            );
                            expect(signedPresses).toHaveLength(2);
                            const { rows: rentals } = await store.database.query<{ retention: { endsAt: number } }>(
                                "SELECT retention FROM broker_rental WHERE account_id = $1 AND native_result->>'kind' = 'bound'", [accountId],
                            );
                            expect(rentals).toHaveLength(2);
                            const balanceWithHolds = await readWalletBalance();
                            expect(balanceWithHolds).toBeLessThan(initialBalance);
                            advance(Math.max(...rentals.map(({ retention }) => retention.endsAt)) + 1);
                            expect(await sweep()).toEqual([]);
                            expect([await currentHolds(), providerResourceIds().length, await readWalletBalance()]).toEqual([0, 0, balanceWithHolds]);
                            expect(await sweep()).toEqual([]);
                            expect(await readWalletBalance()).toBe(balanceWithHolds);
                            return;
                        } finally {
                            firstAccount.dispose();
                            await first.dispose();
                        }
                    }
                    const lateFirstSweep = mode === 'manual-lost-computer-expired';
                    const lostComputer = mode === 'manual-lost-computer' || mode === 'manual-lost-computer-canceled' || lateFirstSweep || mode === 'manual-recovered-start-gone'
                        || recoveredStartAbsent || mode === 'manual-unanswered-start' || mode === 'manual-unanswered-start-and-pause';
                    const balanceBeforeStart = lostComputer ? await readWalletBalance() : undefined;
                    const isChosenStop = mode === 'manual-pending-deadline' || mode === 'manual-pending-pause-reply' || mode === 'manual-review-provider-archived-get';
                    const chosenStop = isChosenStop ? Date.now() + 45 * 60_000 : undefined;
                    const snapshot = mode === 'manual-restored-home' ? join(harness.baseDir, 'home-snapshot.sqlite') : undefined;
                    const snapshotBalance = snapshot ? await readWalletBalance() : undefined;
                    if (snapshot) {
                        const source = new DatabaseSync(harness.dbPath);
                        try {
                            source.prepare('VACUUM INTO ?').run(snapshot);
                        } finally {
                            source.close();
                        }
                    }
                    let signedEnd: number | undefined;
                    let pressedManagedId: string;
                    try {
                        const { prepareUiBrokerRentalStart } = await import('../../../../../ui/sources/sync/api/machines/brokerRentalAccountStart');
                        const requestedRun = manualDelete || mode === 'manual-long' || mode === 'manual-early' || mode === 'manual-early-lost-pause' || mode === 'manual-restored-home' || mode === 'manual-lost';
                        const job = requestedRun || mode === 'manual-provider-refusal' || signerChangePending ? await prepareUiBrokerRentalStart({ account: firstAccount, operationId: requestId, funding,
                            ...(requestedRun ? { retention: { kind: 'run', endsAt: Date.now() + 7_200_000 } as const } : {}) }) : null;
                        const start = job && BrokerRentalStartV1Schema.parse(job.input);
                        signedEnd = start && start.retention.kind === 'run' ? start.retention.endsAt : undefined;
                        const input = {
                            selection: { kind: 'preset' as const, homeId, id: presetId, revision },
                            homeFunding: funding,
                            ...(job ? { brokerRental: job } : {}),
                        };
                        if (signerChangePending) {
                            expect(start && start.renterSigningPublicKey).toBe(accountSigningPublicKey);
                            const readPendingChange = async () => (await db.account.findUniqueOrThrow({
                                where: { id: accountId }, select: { brokerSignerChange: true },
                            })).brokerSignerChange;
                            // The App's encrypted rental preflight reads Account currentness and can redeliver the change.
                            // Leave it pending at the admission boundary to exercise the Home's first-press delivery.
                            beforeRentalAdmission = async () => {
                                await leaveSignerChangePending();
                                expect(await readPendingChange()).toMatchObject([{ statement: { nextSigningPublicKey: accountSigningPublicKey } }]);
                                cutSignerChange = mode === 'manual-signer-cut';
                            };
                            const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                            const result = await executeManagedMachineNativeAction({
                                account: firstAccount, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, input,
                                context: { surface: 'ui', authority: 'present_user', actionRequestId: requestId },
                            });
                            const holds = await db.hostedSandboxLease.count({ where: { accountId } });
                            const rentals = await store.database.query('SELECT managed_id FROM broker_rental WHERE account_id = $1', [accountId]);

                            if (cutSignerChange) {
                                expect.soft(brokerRequests).toEqual([BROKER_ENTRIES_PATH_V1]);
                                expect.soft(result).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                                expect([holds, rentals.rows.length, providerResourceIds().length, readProviderCalls()]).toEqual([0, 0, 0, 0]);
                                expect(await readPendingChange()).toMatchObject([{ statement: { nextSigningPublicKey: accountSigningPublicKey } }]);
                            } else {
                                expect.soft(brokerRequests).toEqual([BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1]);
                                expect.soft(result).toMatchObject({ ok: true });
                                expect([holds, await currentHolds(), rentals.rows.length, providerResourceIds().length, readProviderCreations?.()])
                                    .toEqual([1, 1, 1, 1, 1]);
                                expect(await readPendingChange()).toBeNull();
                            }
                            return;
                        }
                        const acquire = async () => {
                            if (mode === 'manual' || (mode === 'manual-review-start-reply' || mode === 'manual-review-fallback') || interruptedStart || isChosenStop || lostComputer || mode === 'manual-pending-unused') {
                                const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                                const result = await executeManagedMachineNativeAction({
                                    account: firstAccount, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, input,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId: requestId },
                                });
                                if (!result.ok) throw new Error(`The App refused the paid Start: ${result.errorCode}`);
                                return ManagedMachineActionOutputSchemasV1[MANAGED_ACQUIRE_ACTION_ID_V1].parse(result.result);
                            }
                            return executeUiManagedAccountAcquire({
                                account: firstAccount, requestId, context: { surface: 'ui', authority: 'present_user' }, input,
                            });
                        };
                        if (mode === 'manual-provider-refusal') {
                            await expect(acquire()).rejects.toMatchObject({ code: 'native_billing_required' });
                            const id = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, requestId, 1);
                            expect(attemptedProviders).toEqual([provider.id, fallbackProvider.id]);
                            expect(await db.managedMachine.findUniqueOrThrow({ where: { id } }))
                                .toMatchObject({ creationState: 'canceled', allocation: 'confirmed-absent' });
                            await expect(acquire()).rejects.toMatchObject({ code: 'native_billing_required' });
                            expect(attemptedProviders).toEqual([provider.id, fallbackProvider.id]);
                            expect([await currentHolds(), providerResourceIds().length]).toEqual([0, 0]);
                            const inventory = await createManagedMachineActionClient({ request: firstAccount.request })
                                .execute('machines.managed.list', { homeId });
                            expect(inventory.machines.filter(machine => machine.creationRequestId === requestId && machine.brokerRentalPending)).toEqual([]);
                            return;
                        }
                        if (mode === 'manual-lost' || mode === 'manual-refused') {
                            await expect(acquire()).rejects.toThrow();
                            if (mode === 'manual-refused') expect(rejectedRentalStatuses).toContain(403);
                            const id = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, requestId, mode === 'manual-lost' ? 1 : 0);
                            const hold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: id } });
                            if (mode === 'manual-lost') {
                                expect(droppedAnswer).toBe(true);
                                expect([await currentHolds(), providerResourceIds().length]).toEqual([1, 1]);
                                expect(hold.status).toBe('reserved');
                                advance(hold.expiresAt.getTime() + 1);
                                expect(await sweep()).toEqual([]);
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(id)).toBe('archived');
                                expect(providerResourceIds()).toHaveLength(1);
                                expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: hold.id } }))
                                    .toMatchObject({ status: 'hibernated', settledCredits: 0 });
                                expect(slotsFreed).toBe(1);
                                advance(signedEnd! - 1_000);
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(id)).toBe('archived');
                                advance(signedEnd! + 1);
                                expect(await sweep()).toEqual([]);
                            } else {
                                expect([await currentHolds(), providerResourceIds().length]).toEqual([1, 0]);
                                advance(hold.expiresAt.getTime() + 1);
                                expect(await sweep()).toEqual([]);
                                expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: hold.id } }))
                                    .toMatchObject({ providerResourceId: null, settledCredits: 0 });
                                expect(await db.sandboxCreditEntry.count({
                                    where: { key: { startsWith: `sandbox:provider-spend:${hold.id}:` } },
                                })).toBe(0);
                            }
                            expect([await currentHolds(), providerResourceIds().length]).toEqual([0, 0]);
                            return;
                        }
                        if (lostComputer) {
                            await expect(acquire()).rejects.toThrow();
                            expect(droppedAnswer).toBe(true);
                            pressedManagedId = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, requestId, 1);
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            expect(guestMachineRegistrations).toEqual([]);
                        } else {
                            if (mode === 'manual-review-start-reply' || mode === 'manual-review-fallback') {
                                delayReplyFor = BROKER_JOBS_PATH_V1;
                                const admission = acquire();
                                try {
                                    await Promise.race([replyArrived.promise, admission.then(() => { throw new Error('Start reply was not held'); })]);
                                    expect(await sweep()).toEqual([]);
                                } finally {
                                    releaseReply.resolve();
                                }
                                const { managedId } = await admission;
                                expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                                    .toMatchObject({ status: 'running' });
                                expect(await currentHolds()).toBe(1);
                                expect(providerResourceIds()).toHaveLength(1);
                                return;
                            }
                            ({ managedId: pressedManagedId } = await acquire());
                            const retained = await createManagedMachineActionClient({ request: firstAccount.request })
                                .execute(MANAGED_GET_ACTION_ID_V1, { homeId, managedId: pressedManagedId });
                            expect(retained).toMatchObject({ machine: { brokerRentalPending: true, creationRequestId: requestId },
                                brokerRental: { job: { press: { request: { operationId: requestId } } },
                                    answer: { managedId: pressedManagedId, sealedAnswer: expect.any(String) } } });
                            expect(guestMachineRegistrations).toEqual([]);
                            if (mode === 'manual-cancel-bound') {
                                const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                                expect(readNativeState(pressedManagedId)).toBe('ready');
                                const reserved = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: pressedManagedId } });
                                const balanceBeforeCancel = await readWalletBalance();
                                expect(reserved.reservedCredits).toBeGreaterThan(0);
                                advance(reserved.startedAt!.getTime() + 60_000);
                                expect(await executeManagedMachineNativeAction({ account: firstAccount, actionId: MANAGED_CANCEL_ACTION_ID_V1,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId: randomUUID() },
                                    input: { homeId, managedId: pressedManagedId, expectedIntentRevision: retained.machine.intentRevision } }))
                                    .toMatchObject({ ok: true, result: { machine: { creationState: 'canceled' } } });
                                expect(readNativeState(pressedManagedId)).toBeUndefined();
                                expect(await sweep()).toEqual([]);
                                const settled = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: pressedManagedId } });
                                const used = sandboxCreditsForAwakeSeconds(60, reserved.resourceTier);
                                expect(settled).toMatchObject({ status: 'settled', settledCredits: used });
                                expect(await currentHolds()).toBe(0);
                                const refundedBalance = balanceBeforeCancel + reserved.reservedCredits - used;
                                expect(await readWalletBalance()).toBe(refundedBalance);
                                const reopened = await createManagedMachineActionClient({ request: firstAccount.request })
                                    .execute('machines.managed.list', { homeId });
                                expect(reopened.machines.filter(machine => machine.id === pressedManagedId && machine.brokerRentalPending)).toEqual([]);
                                expect(await sweep()).toEqual([]);
                                expect(await readWalletBalance()).toBe(refundedBalance);
                                expect(guestMachineRegistrations).toEqual([]);
                                return;
                            }
                            if (interruptedStart) {
                                const startFailure = await settleUiBrokerRentalEnrollment({ account: firstAccount, managedId: pressedManagedId })
                                    .catch((error: unknown) => error);
                                expect(startFailure).toMatchObject({ code: expect.any(String) });
                                expect(daemonStartAttempts, `App failed at ${guestStage}: ${String(startFailure)} (${completionRefusal ?? 'no HTTP refusal'}; ${guestEnrollmentFailure ?? 'no enrollment error'})`).toBe(1);
                                expect(guestMachineRegistrations).toHaveLength(1);
                                expect(await db.machine.findUniqueOrThrow({ where: { id: guestMachineRegistrations[0] } }))
                                    .toMatchObject({ active: false });
                            }
                            if (chosenStop !== undefined) {
                                const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                                expect(await executeManagedMachineNativeAction({ account: firstAccount,
                                    actionId: MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId: randomUUID() },
                                    input: { homeId, managedId: pressedManagedId, expectedIntentRevision: retained.machine.intentRevision,
                                        retention: { kind: 'deadline', at: chosenStop, effect: 'stop' }, wakeOnAcceptedMessage: false } }))
                                    .toMatchObject({ ok: true });
                            }
                        }
                    } finally {
                        firstAccount.dispose();
                        await first.dispose();
                    }

                    if (snapshot) {
                        if (signedEnd === undefined) throw new Error('Expected the signed end of the rental');
                        expect(await currentHolds()).toBe(1);
                        expect(providerResourceIds()).toHaveLength(1);
                        await shutdownDbClient();
                        vi.stubEnv('DATABASE_URL', renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: snapshot, platform: process.platform }));
                        await initDbSqlite();
                        expect(await currentHolds()).toBe(0);
                        expect(await db.managedMachine.findUnique({ where: { id: pressedManagedId } })).toBeNull();
                        expect(await readWalletBalance()).toBe(snapshotBalance);
                        advance(signedEnd + 1);
                        expect(await sweep()).toEqual([]);
                        expect(providerResourceIds()).toEqual([]);
                        const calls = readProviderCalls();
                        expect(await sweep()).toEqual([]);
                        expect(readProviderCalls()).toBe(calls);
                        expect(await currentHolds()).toBe(0);
                        expect(await readWalletBalance()).toBe(snapshotBalance);
                        return;
                    }

                    if (isChosenStop || mode === 'manual-pending-unused' || mode === 'manual') {
                        const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: pressedManagedId } });
                        const firstHold = await readHold();
                        const before = await readWallet();
                        const balanceBefore = before.availableIncluded + before.availablePurchased;
                        expect(firstHold.status).toBe('running');
                        expect(firstHold.startedAt).not.toBeNull();
                        const firstExpiry = firstHold.expiresAt.getTime();
                        if (mode === 'manual') {
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toEqual(firstHold);
                            expect(await readWallet()).toEqual(before);
                        } else {
                            let activeHold = firstHold;
                            if (chosenStop === undefined) {
                                const graceEnds = Date.now() + DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1
                                    + resolvePresenceTimeoutConfig().machineTimeoutMs;
                                advance(firstExpiry - 15 * 60_000);
                                expect(await sweep()).toEqual([]);
                                activeHold = await readHold();
                                expect(activeHold.expiresAt.getTime()).toBeGreaterThan(firstExpiry);
                                expect(activeHold.reservedCredits).toBeGreaterThan(firstHold.reservedCredits);
                                expect(await readWalletBalance()).toBe(
                                    balanceBefore + firstHold.reservedCredits - activeHold.reservedCredits,
                                );
                                advance(firstExpiry + 1);
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(pressedManagedId)).toBe('ready');
                                advance(graceEnds + 1);
                            } else {
                                expect(chosenStop).toBeLessThan(firstExpiry);
                                advance(chosenStop + 1);
                            }

                            const resources = providerResourceIds();
                            const renewals = readProviderRenewals();
                            expect(resources).toHaveLength(1);
                            const readPausedAt = async () => {
                                const { rows: [rental] } = await store.database.query<{ paused_at: string }>(
                                    'SELECT paused_at FROM broker_rental WHERE managed_id = $1', [pressedManagedId]);
                                expect(rental?.paused_at).not.toBeNull();
                                return Number(rental?.paused_at);
                            };
                            let pausedAt: number | undefined;
                            if (mode === 'manual-review-provider-archived-get') {
                                expect(await sweep()).toHaveLength(1);
                                expect(stopReplyCut).toBe(true);
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                expect((await readHold()).status).toBe('running');
                                pausedAt = providerStoppedAt!;
                                advance(pausedAt + 20 * 60_000);
                            }
                            if (mode === 'manual-pending-pause-reply') {
                                cutRenewal = 'reply';
                                expect(await sweep()).toHaveLength(1);
                                expect(cutRenewal).toBeUndefined();
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                expect((await readHold()).status).toBe('running');
                                pausedAt = await readPausedAt();
                                advance(pausedAt + 20 * 60_000);
                            }
                            expect(await sweep()).toEqual([]);
                            pausedAt ??= await readPausedAt();
                            expect(guestMachineRegistrations).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect(providerResourceIds()).toEqual(resources);
                            expect(slotsFreed).toBe(1);
                            const parked = await readHold();
                            expect(parked).toMatchObject({ status: 'hibernated', expiresAt: activeHold.expiresAt });
                            const awakeSeconds = Math.ceil((pausedAt - firstHold.startedAt!.getTime()) / 1000);
                            const debit = sandboxCreditsForAwakeSeconds(awakeSeconds, firstHold.resourceTier);
                            const balanceAfter = balanceBefore + firstHold.reservedCredits - debit;
                            expect(await readWalletBalance()).toBe(balanceAfter);
                            expect(parked.endedAt).toEqual(new Date(pausedAt));
                            expect(parked.settledCredits).toBe(debit);
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toEqual(parked);
                            expect(await readWalletBalance()).toBe(balanceAfter);
                            expect(slotsFreed).toBe(1);
                            expect(readProviderRenewals()).toBe(renewals);
                            return;
                        }
                    }

                    if (interruptedStart) {
                        const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } });
                        const enrollment = readManagedAdmissionState(machine.admittedInput).brokerRentalEnrollment;
                        if (!enrollment) throw new Error('Expected the retained rental enrollment');
                        const hold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: pressedManagedId } });
                        expect(enrollment.expiresAt).toBeLessThan(hold.expiresAt.getTime());
                        advance(enrollment.expiresAt + 1);
                    }
                    if (mode === 'manual-input-wake') {
                        // The fixture TLS proxy forwards HTTP. Route the resumed App's push connection to the same Home listener.
                        appSocketTransport.home = { origin: homeOrigin, loopback: serverHttpBaseUrl };
                        closeBroker.push(() => { appSocketTransport.home = undefined; });
                    }
                    const second = await restore();
                    await settleInitialHomeReadsForTest();
                    const secondAccount = await captureLazyActionAccountContext(second.serverId);
                    try {
                        const expectDeletionWarning = async (deleteAt: number, failFirstWrite = false) => {
                            const { readAccountNoticeListHeader } = await import('../../../../../ui/sources/sync/domains/artifacts/usageNoticeArtifacts');
                            const readDeletionUpdates = async () => {
                                const page = await secondAccount.readOpenedArtifactListPage({ kinds: [ACCOUNT_NOTICE_ARTIFACT_KIND_V1] });
                                return page.items.flatMap(artifact => {
                                    const header = readAccountNoticeListHeader(artifact, accountId);
                                    if (header?.source.kind !== 'host' || header.source.topic !== 'managed_computer'
                                        || header.source.cause !== 'stopped_files_delete') return [];
                                    const item = projectAccountNoticeInboxItemV1({ artifactId: artifact.id,
                                        serverId: second.serverId, createdAt: artifact.createdAt, header, pageRoute: '/inbox' });
                                    return [{ id: artifact.id, source: header.source, view: item?.view }];
                                });
                            };
                            const warnAt = readStoppedComputerFilesDeletionWarningAt(deleteAt);
                            advance(warnAt - 1);
                            expect(await sweep()).toEqual([]);
                            expect(await readDeletionUpdates()).toEqual([]);
                            advance(warnAt);
                            if (failFirstWrite) {
                                await db.$executeRawUnsafe(`CREATE TRIGGER "fail_deletion_warning" BEFORE INSERT ON "Artifact"
                                    BEGIN SELECT RAISE(ABORT, 'injected notice write failure'); END`);
                                try {
                                    await sweep();
                                    expect(await readDeletionUpdates()).toEqual([]);
                                    expect(scheduledSweep?.nextAt).toBe(scheduledSweep!.now + 1_000);
                                } finally {
                                    await db.$executeRawUnsafe('DROP TRIGGER "fail_deletion_warning"');
                                }
                                advance(scheduledSweep!.nextAt!);
                            }
                            expect(await sweep()).toEqual([]);
                            const updates = await readDeletionUpdates();
                            expect(updates).toEqual([{
                                id: expect.any(String), view: 'updates', source: {
                                    kind: 'host', topic: 'managed_computer', cause: 'stopped_files_delete',
                                    target: { kind: 'managed_machine', id: pressedManagedId }, deleteAt,
                                },
                            }]);
                            expect(await sweep()).toEqual([]);
                            expect(await readDeletionUpdates()).toEqual(updates);
                        };
                        if (lostComputer) {
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: pressedManagedId } });
                            const hold = await readHold();
                            expect(hold.status).toBe('reserved');
                            expect(await readWalletBalance()).toBeLessThan(balanceBeforeStart!);
                            const read = () => createManagedMachineActionClient({ request: secondAccount.request })
                                .execute(MANAGED_GET_ACTION_ID_V1, { homeId, managedId: pressedManagedId });
                            if (mode === 'manual-unanswered-start' || mode === 'manual-unanswered-start-and-pause') {
                                const { rows } = await store.database.query<{ result: unknown }>(
                                    'SELECT operation.result FROM broker_operation AS operation JOIN broker_rental AS rental'
                                    + ' ON operation.operation_id = rental.start_operation_id WHERE rental.managed_id = $1', [pressedManagedId],
                                );
                                expect(rows).toEqual([{ result: null }]);
                                advance(hold.expiresAt.getTime() + 1);
                                if (mode === 'manual-unanswered-start-and-pause') cutRenewal = 'reply';
                                expect(await sweep()).toHaveLength(mode === 'manual-unanswered-start-and-pause' ? 1 : 0);
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                if (mode === 'manual-unanswered-start-and-pause') {
                                    expect(cutRenewal).toBeUndefined();
                                    expect((await readHold()).status).toBe('reserved');
                                    const { rows: [rental] } = await store.database.query<{ paused_at: string; retention: { storageMs: number } }>(
                                        'SELECT paused_at, retention FROM broker_rental WHERE managed_id = $1', [pressedManagedId],
                                    );
                                    const pausedAt = Number(rental?.paused_at);
                                    expect(pausedAt).toBeGreaterThan(hold.createdAt.getTime());
                                    loseProviderComputer(pressedManagedId);
                                    // The stored stop must survive the later visit that discovers the loss.
                                    advance(pausedAt + rental!.retention.storageMs + 20 * 60_000);
                                    expect(await sweep()).toEqual([]);
                                    expect(await readHold()).toMatchObject({ status: 'failed', endedAt: new Date(pausedAt), settledCredits: 0 });
                                    const measured = await db.sandboxCreditEntry.aggregate({
                                        where: { accountId, kind: 'provider_spend', bucket: hold.provider }, _sum: { credits: true },
                                    });
                                    const credits = sandboxCreditsForAwakeSeconds(
                                        Math.ceil((pausedAt - hold.createdAt.getTime()) / 1000), hold.resourceTier,
                                    );
                                    expect(measured._sum.credits ?? 0).toBeGreaterThanOrEqual(credits);
                                    expect(measured._sum.credits).toBeLessThanOrEqual(credits + 1);
                                } else {
                                    expect(await readHold()).toMatchObject({ status: 'hibernated', settledCredits: 0 });
                                }
                                if (mode === 'manual-unanswered-start') {
                                    const inventory = await createManagedMachineActionClient({ request: secondAccount.request })
                                        .execute('machines.managed.list', { homeId });
                                    expect(inventory.machines.filter(machine => machine.creationRequestId === requestId && machine.brokerRentalPending)).toEqual([]);
                                    expect(await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } }))
                                        .toMatchObject({ creationState: 'canceled', allocation: 'confirmed-absent' });
                                }
                                expect(await readWalletBalance()).toBe(balanceBeforeStart);
                                return;
                            }
                            if (mode === 'manual-lost-computer-canceled') {
                                const row = await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } });
                                expect(row.allocation).toBe('unsubmitted');
                                await destroyHostedPresetMachine(row, { fetch: globalThis.fetch, signal: new AbortController().signal });
                                advance(hold.expiresAt.getTime() + 1);
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                expect(await readHold()).toMatchObject({ status: 'hibernated', settledCredits: 0 });
                                expect(await readWalletBalance()).toBe(balanceBeforeStart);
                                advance(scheduledSweep!.nextAt! + 1);
                                expect(await sweep()).toEqual([]);
                                expect(providerResourceIds()).toHaveLength(0);
                                expect((await readHold()).status).toBe('settled');
                                return;
                            }
                            if (lateFirstSweep) advance(hold.expiresAt.getTime() + 1);
                            expect(await sweep()).toEqual([]);
                            const { rows: [saved] } = await store.database.query<{ result: { result: unknown } }>(
                                'SELECT operation.result FROM broker_operation AS operation JOIN broker_rental AS rental'
                                + ' ON operation.operation_id = rental.start_operation_id WHERE rental.managed_id = $1', [pressedManagedId],
                            );
                            expect(saved?.result.result).toMatchObject({
                                managedId: pressedManagedId, endsAt: null, sealedAnswer: expect.any(String),
                            });
                            const admitted = { job: { press: { request: { operationId: requestId } } },
                                answer: saved!.result.result };
                            expect(await read()).toMatchObject({ brokerRental: admitted });
                            expect(guestMachineRegistrations).toEqual([]);
                            if (recoveredStartAbsent) {
                                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } }))
                                    .toMatchObject({ allocation: 'bound', enrolledMachineId: null });
                                expect(await readHold()).toMatchObject({ status: 'reserved', providerResourceId: null, startedAt: null });
                                advance(hold.expiresAt.getTime() + 1);
                                cutRenewal = 'reply';
                                expect(await sweep()).toHaveLength(1);
                                expect(cutRenewal).toBeUndefined();
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                expect((await readHold()).status).toBe('reserved');
                                const { rows: [rental] } = await store.database.query<{ paused_at: string; retention: { storageMs: number } }>(
                                    'SELECT paused_at, retention FROM broker_rental WHERE managed_id = $1', [pressedManagedId],
                                );
                                const end = Number(rental?.paused_at);
                                const start = hold.createdAt.getTime();
                                expect(end).toBeGreaterThan(start);
                                loseProviderComputer(pressedManagedId);
                                advance(end + rental!.retention.storageMs + 20 * 60_000);
                                expect(await sweep()).toEqual([]);
                                const settled = await readHold();
                                expect(settled).toMatchObject({
                                    status: 'failed', endedAt: new Date(end), settledCredits: 0, providerResourceId: pressedManagedId,
                                });
                                expect(await readWalletBalance()).toBe(balanceBeforeStart);
                                const entries = () => db.sandboxCreditEntry.findMany({
                                    where: { key: { startsWith: `sandbox:provider-spend:${hold.id}:${hold.fenceToken}:` } }, orderBy: { key: 'asc' },
                                });
                                const measured = await entries();
                                const billed = sandboxCreditsForAwakeSeconds(Math.ceil((end - start) / 1000), hold.resourceTier);
                                expect(measured.reduce((sum, entry) => sum + entry.credits, 0)).toBeGreaterThanOrEqual(billed);
                                expect(measured.reduce((sum, entry) => sum + entry.credits, 0)).toBeLessThanOrEqual(billed + 1);
                                expect(await inTx(tx => readHomeComputeSpendInTx(tx, [], new Date(end), {
                                    entries: [], limits: { monthlySpendUsd: 0.001 },
                                }))).toMatchObject({ refusal: { code: 'spend_limit_reached', spendingLimit: { period: 'month' } } });
                                expect(slotsFreed).toBe(1);
                                expect(await sweep()).toEqual([]);
                                expect(await readHold()).toEqual(settled);
                                expect(await entries()).toEqual(measured);
                                expect(await readWalletBalance()).toBe(balanceBeforeStart);
                                return;
                            }
                            if (mode === 'manual-recovered-start-gone') {
                                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } }))
                                    .toMatchObject({ allocation: 'bound', enrolledMachineId: null });
                                advance(hold.expiresAt.getTime());
                                loseProviderComputer(pressedManagedId);
                                advance(hold.expiresAt.getTime() + 1_000);
                                expect(await sweep()).toEqual([]);
                                const settled = await readHold();
                                expect(settled).toMatchObject({ status: 'failed', settledCredits: 0 });
                                expect(await readWalletBalance()).toBe(balanceBeforeStart);
                                const readEntries = (kind: 'provider-spend' | 'customer-debit') => db.sandboxCreditEntry.findMany({
                                    where: { key: { startsWith: `sandbox:${kind}:${hold.id}:${hold.fenceToken}` } }, orderBy: { key: 'asc' },
                                });
                                expect(await readEntries('customer-debit')).toEqual([]);
                                const measured = await readEntries('provider-spend');
                                const start = hold.createdAt.getTime();
                                const end = settled.endedAt!.getTime();
                                expect(end).toBeGreaterThan(start);
                                expect(measured.reduce((sum, entry) => sum + entry.credits, 0), 'measured operator use')
                                    .toBeGreaterThanOrEqual(sandboxCreditsForAwakeSeconds(Math.ceil((end - start) / 1000), hold.resourceTier));
                                expect(await sweep()).toEqual([]);
                                expect(await readHold()).toEqual(settled);
                                expect(await readEntries('provider-spend')).toEqual(measured);
                                expect(await readEntries('customer-debit')).toEqual([]);
                                expect(await readWalletBalance()).toBe(balanceBeforeStart);
                                return;
                            }
                            if (!lateFirstSweep) {
                                advance(hold.expiresAt.getTime() + 1);
                                expect(await sweep()).toEqual([]);
                            }
                            expect(await read()).toMatchObject({ brokerRental: admitted,
                                machine: { hostedLifecycle: { state: 'stopped', deleteAt: expect.any(Number) } } });
                            expect(await readHold()).toMatchObject({ status: 'hibernated', settledCredits: 0 });
                            expect(await readWalletBalance()).toBe(balanceBeforeStart);
                            expect(slotsFreed).toBe(1);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect(providerResourceIds()).toHaveLength(1);
                            return;
                        }
                        const { rows: proof } = await store.database.query(
                            'SELECT account_id, installation, press_operation_id FROM broker_rental WHERE managed_id = $1', [pressedManagedId],
                        );
                        if (docker) {
                            expect(proof).toEqual([{ account_id: accountId, installation: expect.objectContaining({
                                installationId: expect.any(String),
                            }), press_operation_id: requestId }]);
                            installation = proof[0]!.installation as typeof installation;
                        } else {
                            expect(proof).toEqual([{ account_id: accountId, installation, press_operation_id: requestId }]);
                        }
                        if (interruptedStart) {
                            const { resumeUiBrokerRentals } = await import('../../../../../ui/sources/sync/api/machines/brokerRentalAccountResume');
                            await resumeUiBrokerRentals({ serverId: second.serverId, accountId });
                            expect(await db.machine.findUniqueOrThrow({ where: { id: guestMachineRegistrations[0] } }))
                                .toMatchObject({ active: true });
                        }
                        const enrolled = await settleUiBrokerRentalEnrollment({ account: secondAccount, managedId: pressedManagedId })
                            .catch((error: unknown) => {
                                throw new Error(`App completion failed at ${guestStage} after ${guestPublicKeyReads} public key reads (${completionRefusal ?? 'no HTTP refusal'}; ${guestEnrollmentFailure ?? 'no enrollment error'})`,
                                    { cause: error });
                            });
                        const wantedMachineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId,
                            managedId: pressedManagedId, installationId: installation.installationId });
                        expect(enrolled).toEqual({ kind: 'ready', machineId: wantedMachineId });
                        if (docker) {
                            const [native] = [...docker.web.servers.values()];
                            expect(native).toMatchObject({ managedId: pressedManagedId, userData: expect.stringMatching(/^#cloud-config/) });
                            const { signInstalledBrokerPress } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
                            const { broker: { entryDigest } } = enrolledEntries[0]!;
                            const restart = async () => {
                                const issuedAt = Date.now();
                                const job = await signInstalledBrokerPress(signingSeed, { v: 1, brokerId, homeId,
                                    requester: { accountId, sessionId: null }, operationId: randomUUID(), issuedAt,
                                    expiresAt: issuedAt + 55_000, actionId: MACHINE_REPAIR_ACTION_IDS_V1.restart },
                                { kind: 'rental-control', command: 'repair', managedIds: [pressedManagedId] }, [entryDigest]);
                                const response = await secondAccount.request(HOME_BROKER_JOBS_PATH_V1, { method: 'POST',
                                    headers: { 'content-type': 'application/json' }, body: JSON.stringify(job) });
                                return await response.json();
                            };
                            const userSystemctl = 'runuser -u happier -- env XDG_RUNTIME_DIR=/run/user/$(id -u happier) systemctl --user';
                            const daemon = await docker.inside(`${userSystemctl} list-units --plain --no-legend --type=service 'happier-daemon*.service' | awk '{ print $1 }'`);
                            expect(daemon).toMatch(/^happier-daemon[^\s]*\.service$/);
                            const state = () => docker.inside(`${userSystemctl} is-active ${daemon} || true`);
                            const observeConnectedAfter = async (after: number) => expect.poll(async () => {
                                const guest = await db.machine.findUniqueOrThrow({ where: { id: wantedMachineId } });
                                return guest.active && guest.lastActiveAt.getTime() > after;
                            }, { timeout: 60_000, interval: 500 }).toBe(true);
                            await observeConnectedAfter(0);
                            for (const cut of [false, true]) {
                                await docker.inside(`${userSystemctl} stop ${daemon}`);
                                expect(await state()).toBe('inactive');
                                const stoppedAt = Date.now();
                                if (cut) {
                                    await docker.inside('iptables -I INPUT -p tcp --dport 22 -j REJECT --reject-with tcp-reset');
                                    try {
                                        expect(await restart()).toMatchObject({ ok: false, errorCode: 'native_ssh_host_key_unavailable' });
                                        expect(await state()).toBe('inactive');
                                    } finally {
                                        await docker.inside('iptables -D INPUT -p tcp --dport 22 -j REJECT --reject-with tcp-reset');
                                    }
                                }
                                expect(await restart()).toMatchObject({ ok: true, result: {
                                    rentals: [{ managedId: pressedManagedId, outcome: 'service_active' }],
                                } });
                                await observeConnectedAfter(stoppedAt);
                            }
                            expect(docker.web.creates()).toBe(1);
                            return;
                        }
                        expect(guestMachineRegistrations).toEqual([wantedMachineId]);
                        if (interruptedStart) expect(daemonStartAttempts).toBe(2);
                        expect(attemptedProviders).toEqual([provider.id, fallbackProvider.id]);
                        expect(readProviderCreations?.()).toBe(1);
                        const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } });
                        const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: pressedManagedId } });
                        expect(machine).toMatchObject({ id: pressedManagedId, homeId, custodianAccountId: accountId, allocation: 'bound',
                            creationState: 'active', desired: 'start', enrolledMachineId: wantedMachineId, admittedActionRequestId: requestId,
                            admittedInput: { homeFunding: funding } });
                        expect(lease).toMatchObject({ accountId, teamId: null, managedMachineId: pressedManagedId,
                            provider: fallbackProvider.id, status: 'running', providerResourceId: pressedManagedId,
                            resource: { kind: 'broker-rental', homeId } });
                        expect(lease.expiresAt.getTime()).toBeGreaterThan(Date.now());
                        const { rows } = await store.database.query(
                            'SELECT managed_id, account_id, entry_digest, provider, native_result, installation, lease_id, hold_id FROM broker_rental WHERE managed_id = $1',
                            [pressedManagedId],
                        );
                        expect(rows).toEqual([expect.objectContaining({ managed_id: pressedManagedId, account_id: accountId,
                            entry_digest: enrolledEntries[1].broker.entryDigest, provider: enrolledEntries[1].provider,
                            lease_id: lease.id, hold_id: lease.fenceToken,
                            native_result: expect.objectContaining({ kind: 'bound', resource: expect.objectContaining({
                                value: { sandboxId: providerResourceIds()[0] },
                            }) }),
                            installation: expect.objectContaining({ installationId: installation.installationId }),
                        })]);
                        expect(pressedManagedId).toBe(deriveHomeBrokerRentalManagedIdV1(homeId, accountId, requestId, 1));
                        expect(await db.machine.findUniqueOrThrow({ where: { id: wantedMachineId } })).toMatchObject({ active: true,
                            accountId, installationId: installation.installationId });
                        if (manualDelete) {
                            let replayDelete: (() => Promise<Response>) | undefined;
                            const captureDelete: import('../../../../../ui/sources/sync/http/client').ServerFetch = (path, init, options) => {
                                if (path === HOME_BROKER_JOBS_PATH_V1) replayDelete = () => secondAccount.request(path, init, options);
                                return secondAccount.request(path, init, options);
                            };
                            const { press } = await rentalControls(
                                deleteMissing ? { ...secondAccount, request: captureDelete } : secondAccount, pressedManagedId,
                            );
                            await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                            const balanceWithHold = await readWalletBalance();
                            advance(lease.startedAt!.getTime() + 10 * 60_000);
                            if (deleteMissing) loseProviderComputer(pressedManagedId);
                            const beforeDelete = Date.now();
                            expect(beforeDelete).toBeLessThan(signedEnd!);
                            const lostReply = mode === 'manual-delete-absent-lost-reply';
                            cutRentalPressReply = lostReply;
                            expect(await press(MANAGED_DELETE_ACTION_ID_V1, 'delete')).toMatchObject({ ok: !lostReply });
                            const afterDelete = Date.now();
                            expect(cutRentalPressReply).toBe(false);
                            expect(providerResourceIds()).toEqual([]);
                            if (deleteMissing) {
                                if (!replayDelete) throw new Error('Expected the App to send a signed Broker Delete');
                                const providerCalls = readProviderCalls();
                                advance(afterDelete + 1_000);
                                cutRentalPressReply = lostReply;
                                expect((await replayDelete()).ok).toBe(!lostReply);
                                expect(cutRentalPressReply).toBe(false);
                                expect(readProviderCalls()).toBe(providerCalls);
                            }
                            advance(afterDelete + 20 * 60_000);
                            expect(await sweep()).toEqual([]);
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            const settled = await readHold();
                            expect(settled.status).toBe('settled');
                            const endedAt = settled.endedAt!.getTime();
                            expect(endedAt).toBeGreaterThanOrEqual(beforeDelete);
                            expect(endedAt).toBeLessThanOrEqual(afterDelete);
                            const credits = sandboxCreditsForAwakeSeconds(Math.ceil((endedAt - lease.startedAt!.getTime()) / 1000), lease.resourceTier);
                            expect(settled.settledCredits).toBe(credits);
                            const finalBalance = balanceWithHold + lease.reservedCredits - credits;
                            expect(await readWalletBalance()).toBe(finalBalance);
                            const settlementEntries = () => db.sandboxCreditEntry.findMany({
                                where: { OR: [
                                    { key: { startsWith: `sandbox:provider-spend:${lease.id}:${lease.fenceToken}:` } },
                                    { key: { startsWith: `sandbox:customer-debit:${lease.id}:${lease.fenceToken}:` } },
                                ] },
                                orderBy: { key: 'asc' },
                            });
                            const entries = await settlementEntries();
                            const providerSpend = entries.filter(entry => entry.kind === 'provider_spend');
                            const startedAt = lease.startedAt!.getTime();
                            for (const { createdAt, credits: measured } of providerSpend) {
                                const day = createdAt.getTime();
                                const overlap = Math.min(endedAt, day + 24 * 60 * 60_000) - Math.max(startedAt, day);
                                expect(measured).toBe(sandboxCreditsForAwakeSeconds(Math.ceil(overlap / 1000), lease.resourceTier));
                            }
                            expect(providerSpend.map(entry => entry.createdAt.toISOString().slice(0, 10))).toEqual(
                                [...new Set([lease.startedAt!.toISOString().slice(0, 10), new Date(endedAt - 1).toISOString().slice(0, 10)])],
                            );
                            expect(entries.filter(entry => entry.kind === 'adjustment').reduce((total, entry) => total - entry.credits, 0)).toBe(credits);
                            advance(signedEnd! + 1);
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toEqual(settled);
                            expect(await settlementEntries()).toEqual(entries);
                            expect(await readWalletBalance()).toBe(finalBalance);
                            expect(providerResourceIds()).toEqual([]);
                        } else if (mode === 'manual-chosen-stop' || mode === 'manual-idle-stop' || mode === 'manual-renew') {
                            const firstExpiry = lease.expiresAt.getTime();
                            const at = Date.now();
                            const stopAt = at + 5 * 60_000;
                            const idle = mode === 'manual-idle-stop';
                            await db.machine.update({ where: { id: wantedMachineId }, data: {
                                active: true, lastActiveAt: new Date(at), managedActivityKind: idle ? 'idle' : 'busy',
                                managedActivityIdleSince: idle ? new Date(at) : null,
                            } });
                            if (mode !== 'manual-renew') {
                                const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                                expect(await executeManagedMachineNativeAction({ account: secondAccount,
                                    actionId: MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId: randomUUID() },
                                    input: { homeId, managedId: pressedManagedId, expectedIntentRevision: machine.intentRevision,
                                        retention: idle ? { kind: 'unused', afterMs: stopAt - at, effect: 'stop' }
                                            : { kind: 'deadline', at: stopAt, effect: 'stop' }, wakeOnAcceptedMessage: false } })).toMatchObject({ ok: true });
                                expect(stopAt).toBeLessThan(firstExpiry);
                                advance(stopAt - 60_000);
                                await db.machine.update({ where: { id: wantedMachineId }, data: { lastActiveAt: new Date() } });
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(pressedManagedId)).toBe('ready');
                                advance(stopAt + 1);
                                await db.machine.update({ where: { id: wantedMachineId }, data: { lastActiveAt: new Date() } });
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } }))
                                    .toMatchObject({ status: 'hibernated', expiresAt: lease.expiresAt });
                                return;
                            }
                            const hearBusyComputerAt = async (now: number) => {
                                advance(now);
                                await db.machine.update({ where: { id: wantedMachineId }, data: { lastActiveAt: new Date() } });
                            };
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            const readBrokerEnd = async () => {
                                const { rows } = await store.database.query('SELECT ends_at FROM broker_rental WHERE managed_id = $1', [pressedManagedId]);
                                return Number(rows[0]?.ends_at);
                            };
                            const renewalsBefore = readProviderRenewals();
                            expect(await readBrokerEnd()).toBe(firstExpiry);
                            await hearBusyComputerAt(firstExpiry - 15 * 60_000);
                            cutRenewal = 'request';
                            expect(await sweep()).toEqual([expect.objectContaining({ code: 'broker_operation_outcome_uncertain' })]);
                            const renewed = await readHold();
                            const renewedExpiry = renewed.expiresAt.getTime();
                            expect(renewedExpiry).toBeGreaterThan(firstExpiry);
                            expect(renewed.reservedCredits).toBeGreaterThan(lease.reservedCredits);
                            expect(await readBrokerEnd()).toBe(firstExpiry);
                            expect(readProviderRenewals()).toBe(renewalsBefore);

                            await hearBusyComputerAt(firstExpiry + 1);
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            cutRenewal = 'reply';
                            expect(await sweep()).toEqual([expect.objectContaining({ code: 'broker_operation_outcome_uncertain' })]);
                            expect(await readBrokerEnd()).toBe(renewedExpiry);
                            expect(readProviderRenewals()).toBe(renewalsBefore + 1);

                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toEqual(renewed);
                            expect(readProviderRenewals()).toBe(renewalsBefore + 1);
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'nobody' }));
                            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                                accountId, kind: 'refund', credits: -10_000, key: 'broker-manual-start-refund',
                            }));
                            await hearBusyComputerAt(renewedExpiry - 15 * 60_000);
                            expect(await inTx(tx => areHostedSandboxHoursUsedUpInTx(tx, { managedMachineId: pressedManagedId, now: new Date() })))
                                .toBe(true);
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toMatchObject({ status: 'running', expiresAt: renewed.expiresAt });
                            await hearBusyComputerAt(renewedExpiry + 1);
                            const pausesBefore = readProviderPauses();
                            cutRenewal = 'reply';
                            expect(await sweep()).toEqual([expect.objectContaining({ code: 'broker_operation_outcome_uncertain' })]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect((await readHold()).status).toBe('running');
                            expect(readProviderPauses()).toBe(pausesBefore + 1);
                            await hearBusyComputerAt(renewedExpiry + 120_000);
                            expect(await sweep()).toEqual([]);
                            const stopped = await readHold();
                            expect(stopped.status).toBe('hibernated');
                            expect(slotsFreed).toBe(1);
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            expect((await read()).machine).toMatchObject({
                                startRefusal: 'insufficient_credits', hostedLifecycle: { state: 'stopped' },
                            });
                            const wallet = await readWallet();
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toEqual(stopped);
                            expect(await readWallet()).toEqual(wallet);
                            expect(slotsFreed).toBe(1);
                            expect(readProviderPauses()).toBe(pausesBefore + 1);
                            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                                accountId, kind: 'purchased', credits: 10_000, key: 'broker-manual-start-restored-credit',
                            }));
                            vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone' }));
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({ ok: true });
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                        } else if (mode === 'manual-long') {
                            const firstExpiry = lease.expiresAt.getTime();
                            expect(firstExpiry).toBeLessThan(signedEnd!);
                            advance(firstExpiry - 15 * 60_000);
                            expect(await sweep()).toEqual([]);
                            const extended = await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            expect(extended.expiresAt.getTime()).toBeGreaterThan(firstExpiry);
                            expect(extended.expiresAt.getTime()).toBeLessThanOrEqual(signedEnd!);
                            expect(readNativeTtl(pressedManagedId)).toBeGreaterThan(15 * 60);
                            advance(firstExpiry + 1);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            advance(signedEnd! + 1);
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect([await currentHolds(), providerResourceIds().length]).toEqual([0, 0]);
                        } else if (mode === 'manual-terms') {
                            if (!editTerms) throw new Error('Expected provider administration');
                            const { entryDigest: nextDigest, setDailySpendLimit, withdraw } = await editTerms();
                            const firstExpiry = lease.expiresAt.getTime();
                            advance(firstExpiry - 15 * 60_000);
                            expect(await sweep()).toEqual([]);
                            expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } })).expiresAt.getTime())
                                .toBeGreaterThan(firstExpiry);
                            advance(firstExpiry + 1);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            const { press } = await rentalControls(secondAccount, pressedManagedId);
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({ ok: true });
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            const nextOperation = randomUUID();
                            const nextRental = await withConfiguredDaemonTestHome({ prefix: 'happier-broker-edited-terms-guest-' }, async () => {
                                identity = await readOrCreateInstallationIdentity();
                                installation = await guestInstallation();
                                return executeUiManagedAccountAcquire({ account: secondAccount, requestId: nextOperation,
                                    context: { surface: 'ui', authority: 'present_user' },
                                    input: { selection: { kind: 'preset', homeId, id: presetId, revision }, homeFunding: funding } });
                            });
                            expect(nextRental.managedId).not.toBe(pressedManagedId);
                            const bindings = await store.database.query<{ managed_id: string; entry_digest: string }>(
                                'SELECT managed_id, entry_digest FROM broker_rental WHERE managed_id IN ($1, $2)',
                                [pressedManagedId, nextRental.managedId]);
                            expect(new Map(bindings.rows.map(row => [row.managed_id, row.entry_digest]))).toEqual(new Map([
                                [pressedManagedId, nextDigest], [nextRental.managedId, nextDigest],
                            ]));
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            expect([await currentHolds(), providerResourceIds().length]).toEqual([2, 2]);
                            const { read } = await rentalControls(secondAccount, pressedManagedId);
                            const wakingHold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            await setDailySpendLimit();
                            const hearRunningComputer = () => db.machine.update({ where: { id: wantedMachineId }, data: {
                                active: true, lastActiveAt: new Date(), managedActivityKind: 'busy', managedActivityIdleSince: null,
                            } });
                            advance(wakingHold.expiresAt.getTime() - 15 * 60_000);
                            await hearRunningComputer();
                            expect(await sweep()).toEqual([]);
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } }))
                                .toMatchObject({ status: 'running', expiresAt: wakingHold.expiresAt });
                            advance(wakingHold.expiresAt.getTime() + 1);
                            await hearRunningComputer();
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect((await read()).machine.startRefusal).toBe('spend_limit_reached');
                            const refused = await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume');
                            expect(refused).toMatchObject({ ok: false, errorCode: 'spend_limit_reached' });
                            await withdraw();
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect(providerResourceIds()).toEqual([]);
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } })).toMatchObject({ status: 'settled' });
                        } else if (unconfirmedProviderWake) {
                            const applied = mode === 'manual-wake-provider-reply-lost';
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            const readRental = async () => {
                                const { rows: [rental] } = await store.database.query<{
                                    paused_at: string | number | null; wake_confirmation: { fenceToken: string; startedAt: number } | null;
                                }>('SELECT paused_at, wake_confirmation FROM broker_rental WHERE managed_id = $1', [pressedManagedId]);
                                return rental;
                            };
                            const readLedger = () => db.sandboxCreditEntry.findMany({
                                where: { OR: ['customer-debit', 'provider-spend'].map(kind => ({
                                    key: { startsWith: `sandbox:${kind}:${lease.id}:` },
                                })) }, orderBy: { key: 'asc' },
                            });

                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            const parked = await readHold();
                            expect(parked.status).toBe('hibernated');
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            const oldPause = await readRental();
                            expect(Number(oldPause?.paused_at)).toBeGreaterThan(0);
                            expect(oldPause?.wake_confirmation).toBeNull();
                            await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                            const ledger = await readLedger();
                            const wallet = await readWalletBalance();
                            const stops = readProviderPauses();
                            const wakes = readProviderWakes();
                            advance(Date.now() + 10_000);
                            cutProviderWake = applied ? 'after' : 'before';
                            const unknown = { ok: false, errorCode: 'broker_operation_outcome_uncertain' };
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject(unknown);
                            expect(cutProviderWake).toBeUndefined();
                            const reserved = await readHold();
                            expect(reserved).toMatchObject({ status: 'reserved', startedAt: null });
                            expect(reserved.reservedCredits).toBeGreaterThan(0);
                            expect(await readWalletBalance()).toBeLessThan(wallet);
                            expect(await readRental()).toEqual(oldPause);
                            expect(readNativeState(pressedManagedId)).toBe(applied ? 'ready' : 'archived');

                            if (applied) {
                                advance(Date.now() + 10 * 60_000);
                                expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume'),
                                    'A running observation cannot time the Wake whose provider reply was lost').toMatchObject(unknown);
                                expect(await readHold()).toMatchObject({ status: 'reserved', startedAt: null,
                                    fenceToken: reserved.fenceToken, expiresAt: reserved.expiresAt });
                                expect(await readRental()).toEqual(oldPause);
                                expect(readNativeState(pressedManagedId)).toBe('ready');
                            }

                            advance(reserved.expiresAt.getTime() + 1);
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect(readProviderPauses()).toBe(stops + Number(applied));
                            expect(readProviderWakes()).toBe(wakes + Number(applied));
                            expect(await read()).toMatchObject({ machine: { hostedLifecycle: { state: 'stopped' } } });
                            expect(await readRental()).toMatchObject({ wake_confirmation: null });
                            expect(await readHold()).toMatchObject({ status: 'hibernated', startedAt: null,
                                fenceToken: reserved.fenceToken, settledCredits: parked.settledCredits });
                            // Both the applied-but-unconfirmed Wake and the never-woken control
                            // release the hold with the same zero change to customer and operator entries.
                            expect(await readLedger()).toEqual(ledger);
                            expect(await readWalletBalance()).toBe(wallet);
                        } else if (repeatedWake) {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                            const wakePress = async () => {
                                const actionRequestId = randomUUID();
                                const projection = await read();
                                if (!('machine' in projection)) throw new Error('Expected the managed machine view');
                                const expectedRevision = projection.machine.intentRevision;
                                let replay: (() => Promise<Response>) | undefined;
                                const request: import('../../../../../ui/sources/sync/http/client').ServerFetch = (path, init, options) => {
                                    if (path === HOME_BROKER_JOBS_PATH_V1) replay = () => secondAccount.request(path, init, options);
                                    return secondAccount.request(path, init, options);
                                };
                                const send = () => executeManagedMachineNativeAction({
                                    account: { ...secondAccount, request }, actionId: MANAGED_POWER_SET_ACTION_ID_V1,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId },
                                    input: { homeId, managedId: pressedManagedId, expectedRevision, when: 'now', intent: 'resume' },
                                });
                                const readBrokerStart = async () => {
                                    const { rows: [operation] } = await store.database.query<{ result: { result: { rentals: [{ startedAt: number }] } } }>(
                                        'SELECT result FROM broker_operation WHERE operation_id = $1', [actionRequestId],
                                    );
                                    return operation?.result?.result.rentals[0]?.startedAt;
                                };
                                return { send, readBrokerStart, replay: async () => {
                                    if (!replay) throw new Error('Expected the App to send a signed Broker Wake');
                                    return await replay();
                                } };
                            };
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            const parked = await readHold();
                            expect(parked.status).toBe('hibernated');
                            await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                            const wallet = await readWalletBalance();
                            const wakes = readProviderWakes();
                            advance(Date.now() + 10_000);
                            const first = await wakePress();
                            if (mode === 'manual-repeat-wake-cut') {
                                cutWakeAdmission = true;
                                await expect(first.send()).rejects.toThrow('Connection closed after Wake admission');
                            } else {
                                cutRentalPressReply = true;
                                expect(await first.send()).toMatchObject({ ok: false });
                            }
                            const reserved = await readHold();
                            expect(reserved.status).toBe('reserved');
                            const firstStart = await first.readBrokerStart();
                            advance(Date.now() + 10 * 60_000);
                            const second = await wakePress();
                            const delivered = mode === 'manual-repeat-wake-delivered';
                            cutRentalPressReply = !delivered;
                            expect(await second.send()).toMatchObject({ ok: delivered });
                            expect(cutRentalPressReply).toBe(false);
                            const secondStart = await second.readBrokerStart();
                            const start = firstStart ?? secondStart;
                            expect(start).toEqual(expect.any(Number));
                            const { rows: [confirmedRental] } = await store.database.query<{ wake_confirmation: unknown }>(
                                'SELECT wake_confirmation FROM broker_rental WHERE managed_id = $1', [pressedManagedId],
                            );
                            expect(confirmedRental).toMatchObject({ wake_confirmation: { fenceToken: reserved.fenceToken, startedAt: start } });
                            expect(firstStart).toEqual(mode === 'manual-repeat-wake-cut' ? undefined : expect.any(Number));
                            if (delivered) {
                                expect((await second.replay()).ok).toBe(true);
                                expect((await readHold()).startedAt).toEqual(new Date(start!));
                            }
                            expect(readProviderWakes()).toBe(wakes + 1);
                            if (delivered) {
                                const scope = { id: reserved.id, endsAt: reserved.expiresAt.getTime(), fenceToken: reserved.fenceToken };
                                const lookup = (lease: typeof scope, targetHome = homeId, managedId = pressedManagedId) => submitPrivateBrokerRequest(
                                    BROKER_RENTAL_HOME_PATH_V1, { homeId: targetHome, managedIds: [managedId], command: 'due', wake: { lease } },
                                    BrokerRentalHomeControlSuccessV1Schema, new AbortController().signal,
                                );
                                expect(await lookup(scope)).toMatchObject({ ok: true, result: { rentals: [{ startedAt: start }] } });
                                for (const other of [{ ...scope, id: randomUUID() }, { ...scope, fenceToken: parked.fenceToken },
                                    { ...scope, fenceToken: parked.fenceToken, endsAt: Date.now() - 1 },
                                    { ...scope, endsAt: Date.now() - 1 }]) {
                                    const result = await lookup(other);
                                    expect(result).toMatchObject({ ok: true, result: { rentals: [{ managedId: pressedManagedId }] } });
                                    expect(result.ok && result.result.rentals[0]).not.toHaveProperty('startedAt');
                                    expect(readNativeState(pressedManagedId)).toBe('ready');
                                }
                                expect(await lookup(scope, `srv_${'s'.repeat(32)}`)).toMatchObject({ ok: false });
                                expect(await lookup(scope, homeId, randomUUID())).toMatchObject({ ok: false });
                            }
                            const deleted = mode === 'manual-repeat-wake-absent';
                            const stopAt = (deleted ? reserved.expiresAt.getTime() : start!) + 20 * 60_000;
                            advance(stopAt);
                            expect(await (deleted ? press(MANAGED_DELETE_ACTION_ID_V1, 'delete')
                                : press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop'))).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            const settled = await readHold();
                            expect(settled).toMatchObject({ status: deleted ? 'settled' : 'hibernated',
                                fenceToken: reserved.fenceToken, startedAt: new Date(start!) });
                            const end = settled.endedAt!.getTime();
                            expect(end).toBeGreaterThanOrEqual(stopAt);
                            const creditFor = (ms: number) => sandboxCreditsForAwakeSeconds(Math.ceil(ms / 1000), settled.resourceTier);
                            const entries = (kind: 'provider-spend' | 'customer-debit') => db.sandboxCreditEntry.findMany({
                                where: { key: { startsWith: `sandbox:${kind}:${lease.id}:${reserved.fenceToken}:` } }, orderBy: { key: 'asc' },
                            });
                            const operator = await entries('provider-spend');
                            const renter = await entries('customer-debit');
                            expect(operator.length).toBeGreaterThan(0);
                            for (const { createdAt, credits } of operator) {
                                const day = createdAt.getTime();
                                expect(credits).toBe(creditFor(Math.min(end, day + 24 * 60 * 60_000) - Math.max(start!, day)));
                            }
                            expect(operator.reduce((total, entry) => total + entry.credits, 0)).toBeGreaterThanOrEqual(creditFor(end - start!));
                            const accrued = creditFor(end - start!);
                            if (deleted) expect(accrued).toBeGreaterThan(reserved.reservedCredits);
                            const debit = Math.min(accrued, reserved.reservedCredits);
                            expect(renter.reduce((total, entry) => total - entry.credits, 0)).toBe(debit);
                            expect(await readWalletBalance()).toBe(wallet - debit);
                            const month = new Date(end).toISOString().slice(0, 7);
                            const monthlyCredits = creditFor(end - Math.max(start!, Date.parse(`${month}-01T00:00:00.000Z`)));
                            expect(await inTx(tx => readHomeComputeSpendInTx(tx, [], new Date(end), {
                                entries: [], limits: { monthlySpendUsd: monthlyCredits / 1000 },
                            }))).toMatchObject({ refusal: { code: 'spend_limit_reached', spendingLimit: { period: 'month' } } });
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toEqual(settled);
                            expect(await entries('provider-spend')).toEqual(operator);
                            expect(await entries('customer-debit')).toEqual(renter);
                            expect(readProviderWakes()).toBe(wakes + 1);
                            if (delivered) {
                                advance(Date.now() + 10_000);
                                const woke = await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume');
                                expect(woke).toMatchObject({ ok: true });
                                const newer = await readHold();
                                expect(newer).toMatchObject({ id: reserved.id, status: 'running', startedAt: expect.any(Date) });
                                expect(newer.fenceToken).not.toBe(reserved.fenceToken);
                                const oldEnd = reserved.expiresAt.getTime();
                                const paidEnd = newer.expiresAt.getTime();
                                expect(paidEnd).toBeGreaterThan(oldEnd);
                                const stale = () => submitPrivateBrokerRequest(BROKER_RENTAL_HOME_PATH_V1, {
                                    homeId, managedIds: [pressedManagedId], command: 'due',
                                    wake: { lease: { id: reserved.id, endsAt: oldEnd, fenceToken: reserved.fenceToken } },
                                }, BrokerRentalHomeControlSuccessV1Schema, new AbortController().signal);
                                const stops = readProviderPauses();
                                advance(Math.max(Date.now(), oldEnd + 1));
                                expect(Date.now()).toBeLessThan(paidEnd);
                                expect(await stale(), 'An expired Wake should schedule the newer paid end').toEqual({
                                    ok: true, result: { rentals: [{ managedId: pressedManagedId, nextAt: paidEnd }] },
                                });
                                expect(readProviderPauses()).toBe(stops);
                                expect(readNativeState(pressedManagedId)).toBe('ready');
                                advance(paidEnd + 1);
                                for (let sweep = 0; sweep < 2; sweep += 1) {
                                    const result = await stale();
                                    expect(result).toMatchObject({ ok: true, result: { rentals: [{
                                        managedId: pressedManagedId, availability: 'present', power: 'stopped',
                                    }] } });
                                    expect(result.ok && result.result.rentals[0]).not.toHaveProperty('startedAt');
                                }
                                expect(readProviderPauses()).toBe(stops + 1);
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                            }
                        } else if (mode === 'manual-review-wake-reply' || mode === 'manual-expired-wake-reply'
                            || mode === 'manual-late-wake-confirmation' || mode === 'manual-stop-lost-wake' || mode === 'manual-deadline-lost-wake'
                            || mode === 'manual-delete-lost-wake' || mode === 'manual-delete-lost-wake-usable' || mode === 'manual-review-stale-stop') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            if (mode === 'manual-review-stale-stop') {
                                delayReplyFor = BROKER_RENTAL_HOME_PATH_V1;
                                const older = sweep();
                                try {
                                    await Promise.race([replyArrived.promise, older.then(() => { throw new Error('Stop reply was not held'); })]);
                                    expect(await sweep()).toEqual([]);
                                    expect((await readHold()).status).toBe('hibernated');
                                    advance(Date.now() + 10_000);
                                    expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({ ok: true });
                                    expect((await readHold()).status).toBe('running');
                                } finally {
                                    releaseReply.resolve();
                                }
                                expect(await older).toEqual([]);
                            } else {
                                expect(await sweep()).toEqual([]);
                                const parkedBeforeWake = await readHold();
                                expect(parkedBeforeWake.status).toBe('hibernated');
                                const balanceBeforeWake = await readWalletBalance();
                                cutRentalPressReply = true;
                                advance(Date.now() + 10_000);
                                const wokeAt = Date.now();
                                if (mode === 'manual-late-wake-confirmation') {
                                    beforeReadyWakeReply = async () => {
                                        const pending = await readHold();
                                        expect(pending.status).toBe('reserved');
                                        expect(Date.now()).toBeLessThan(pending.expiresAt.getTime());
                                        advance(pending.expiresAt.getTime() + 1);
                                    };
                                }
                                expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({ ok: false });
                                expect(cutRentalPressReply).toBe(false);
                                const reservedWake = await readHold();
                                const replyReturnedAt = Date.now();
                                expect(reservedWake.status).toBe('reserved');
                                if (mode === 'manual-delete-lost-wake' || mode === 'manual-delete-lost-wake-usable') {
                                    const usable = mode === 'manual-delete-lost-wake-usable';
                                    if (usable) await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                                    // Let the usable guest run past the hold to exercise the debit cap.
                                    advance((usable ? reservedWake.expiresAt.getTime() : wokeAt) + 20 * 60_000);
                                    const deletingAt = Date.now();
                                    expect(await press(MANAGED_DELETE_ACTION_ID_V1, 'delete')).toMatchObject({ ok: true });
                                    const deletedBy = Date.now();
                                    expect(providerResourceIds()).toEqual([]);
                                    advance(deletedBy + 60_000);
                                    expect(await sweep()).toEqual([]);
                                    const settled = await readHold();
                                    expect(settled).toMatchObject({ status: 'settled', fenceToken: reservedWake.fenceToken });
                                    expect(settled.startedAt?.getTime()).toBeGreaterThanOrEqual(wokeAt);
                                    expect(settled.startedAt?.getTime()).toBeLessThanOrEqual(replyReturnedAt);
                                    const start = settled.startedAt!.getTime();
                                    const end = settled.endedAt!.getTime();
                                    expect(end).toBeGreaterThanOrEqual(deletingAt);
                                    expect(end).toBeLessThanOrEqual(deletedBy);
                                    const credits = (ms: number) => sandboxCreditsForAwakeSeconds(Math.ceil(ms / 1000), settled.resourceTier);
                                    const entries = (kind: 'provider-spend' | 'customer-debit') => db.sandboxCreditEntry.findMany({
                                        where: { key: { startsWith: `sandbox:${kind}:${lease.id}:${reservedWake.fenceToken}:` } },
                                        orderBy: { key: 'asc' },
                                    });
                                    const providerSpend = await entries('provider-spend');
                                    expect(providerSpend.length).toBeGreaterThan(0);
                                    for (const { createdAt, credits: measured } of providerSpend) {
                                        const day = createdAt.getTime();
                                        expect(measured).toBe(credits(Math.min(end, day + 24 * 60 * 60_000) - Math.max(start, day)));
                                    }
                                    const customerDebit = await entries('customer-debit');
                                    const accrued = usable ? credits(end - start) : 0;
                                    const debit = usable ? reservedWake.reservedCredits : 0;
                                    if (usable) expect(accrued).toBeGreaterThan(debit);
                                    expect(settled.settledCredits - parkedBeforeWake.settledCredits).toBe(accrued);
                                    expect(customerDebit.reduce((total, entry) => total - entry.credits, 0)).toBe(debit);
                                    expect(await readWalletBalance()).toBe(balanceBeforeWake - debit);
                                    expect(await sweep()).toEqual([]);
                                    expect(await readHold()).toEqual(settled);
                                    expect(await entries('provider-spend')).toEqual(providerSpend);
                                    expect(await entries('customer-debit')).toEqual(customerDebit);
                                    expect(await readWalletBalance()).toBe(balanceBeforeWake - debit);
                                    return;
                                }
                                if (mode === 'manual-late-wake-confirmation') {
                                    expect(beforeReadyWakeReply).toBeUndefined();
                                    expect(replyReturnedAt).toBeGreaterThan(reservedWake.expiresAt.getTime());
                                    expect(readNativeState(pressedManagedId)).toBe('ready');
                                    expect(await sweep()).toEqual([]);
                                    expect(readNativeState(pressedManagedId)).toBe('archived');
                                    expect(await read()).toMatchObject({ machine: { hostedLifecycle: { state: 'stopped' } } });
                                    const settled = await readHold();
                                    expect(settled).toMatchObject({ status: 'hibernated', startedAt: null, fenceToken: reservedWake.fenceToken,
                                        expiresAt: reservedWake.expiresAt, settledCredits: parkedBeforeWake.settledCredits });
                                    expect(await readWalletBalance()).toBe(balanceBeforeWake);
                                    expect(await sweep()).toEqual([]);
                                    expect(await readHold()).toEqual(settled);
                                    expect(await readWalletBalance()).toBe(balanceBeforeWake);
                                    return;
                                }
                                if (mode === 'manual-stop-lost-wake' || mode === 'manual-deadline-lost-wake') {
                                    await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                                    const expectedStopAt = mode === 'manual-stop-lost-wake'
                                        ? wokeAt + 20 * 60_000 : reservedWake.expiresAt.getTime() + 1;
                                    if (mode === 'manual-stop-lost-wake') {
                                        advance(expectedStopAt);
                                        expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                                    } else {
                                        const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                                        expect(await executeManagedMachineNativeAction({ account: secondAccount,
                                            actionId: MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
                                            context: { surface: 'ui', authority: 'present_user', actionRequestId: randomUUID() },
                                            input: { homeId, managedId: pressedManagedId, expectedIntentRevision: (await read()).machine.intentRevision,
                                                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } })).toMatchObject({ ok: true });
                                        advance(expectedStopAt);
                                    }
                                    const { readManagedAdmissionState } = await import('./managedRows');
                                    const afterControl = await db.managedMachine.findUniqueOrThrow({ where: { id: pressedManagedId } });
                                    const current = readManagedAdmissionState(afterControl.admittedInput).currentAdmission;
                                    expect(current?.request).toMatchObject(mode === 'manual-stop-lost-wake'
                                        ? { action: MANAGED_POWER_SET_ACTION_ID_V1, input: { intent: 'stop' } }
                                        : { action: MANAGED_RETENTION_UPDATE_ACTION_ID_V1 });
                                    // A due reconciliation can recover the admission before it visits the provider to park.
                                    expect(await sweep()).toEqual([]);
                                    expect(await sweep()).toEqual([]);
                                    expect(readNativeState(pressedManagedId)).toBe('archived');
                                    const settled = await readHold();
                                    expect(settled).toMatchObject({ status: 'hibernated', fenceToken: reservedWake.fenceToken });
                                    expect(settled.startedAt?.getTime()).toBeGreaterThanOrEqual(wokeAt);
                                    expect(settled.startedAt?.getTime()).toBeLessThanOrEqual(replyReturnedAt);
                                    expect(settled.endedAt?.getTime()).toBeGreaterThanOrEqual(expectedStopAt);
                                    const credits = sandboxCreditsForAwakeSeconds(
                                        Math.ceil((settled.endedAt!.getTime() - settled.startedAt!.getTime()) / 1000), settled.resourceTier,
                                    );
                                    expect(settled.settledCredits - parkedBeforeWake.settledCredits).toBe(credits);
                                    const wallet = balanceBeforeWake - Math.min(credits, reservedWake.reservedCredits);
                                    expect(await readWalletBalance()).toBe(wallet);
                                    const settlements = () => db.sandboxCreditEntry.findMany({ where: {
                                        key: { startsWith: `sandbox:provider-spend:${lease.id}:${reservedWake.fenceToken}:` },
                                    } });
                                    const entries = await settlements();
                                    const crossesUtcDay = settled.startedAt!.toISOString().slice(0, 10) !== settled.endedAt!.toISOString().slice(0, 10);
                                    expect(entries).toHaveLength(crossesUtcDay ? 2 : 1);
                                    expect(await sweep()).toEqual([]);
                                    expect(await settlements()).toEqual(entries);
                                    expect(await readHold()).toEqual(settled);
                                    expect(await readWalletBalance()).toBe(wallet);
                                    return;
                                }
                                if (mode === 'manual-expired-wake-reply') {
                                    const renewals = readProviderRenewals();
                                    advance(reservedWake.expiresAt.getTime() + 1);
                                    expect(await sweep()).toEqual([]);
                                    expect((await read()).machine.hostedLifecycle).toMatchObject({ state: 'stopped' });
                                    expect(await sweep()).toEqual([]);
                                    expect(readNativeState(pressedManagedId)).toBe('archived');
                                    const settled = await readHold();
                                    expect(settled).toMatchObject({
                                        status: 'hibernated', fenceToken: reservedWake.fenceToken,
                                        expiresAt: reservedWake.expiresAt,
                                    });
                                    expect(settled.startedAt?.getTime()).toBeGreaterThanOrEqual(wokeAt);
                                    expect(settled.startedAt?.getTime()).toBeLessThanOrEqual(replyReturnedAt);
                                    // This guest never reported ready after enrollment, so its time is operator-funded.
                                    expect(settled.settledCredits).toBe(parkedBeforeWake.settledCredits);
                                    const wallet = await readWalletBalance();
                                    expect(wallet).toBe(balanceBeforeWake);
                                    expect(await sweep()).toEqual([]);
                                    expect(await readHold()).toEqual(settled);
                                    expect(await readWalletBalance()).toBe(wallet);
                                    expect(readProviderRenewals()).toBe(renewals);
                                    return;
                                }
                                advance(wokeAt + 20 * 60_000);
                                expect(await sweep()).toEqual([]);
                                const recoveredWake = await readHold();
                                expect(recoveredWake).toMatchObject({
                                    status: 'running', fenceToken: reservedWake.fenceToken,
                                    expiresAt: reservedWake.expiresAt,
                                });
                                expect(recoveredWake.startedAt?.getTime()).toBeGreaterThanOrEqual(wokeAt);
                                expect(recoveredWake.startedAt?.getTime()).toBeLessThanOrEqual(replyReturnedAt);
                            }
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            expect((await read()).machine.hostedLifecycle).toMatchObject({ state: 'running' });
                            expect((await readHold()).status).toBe('running');
                        } else if (mode === 'manual-two-paid-wakes') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            const stop = async () => {
                                expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                                expect(await sweep()).toEqual([]);
                                const ended = await readHold();
                                expect(ended.status).toBe('hibernated');
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                return ended;
                            };
                            const readEntries = (id: string, fenceToken: string) => db.sandboxCreditEntry.findMany({
                                where: { OR: ['provider-spend', 'customer-debit'].map(kind => ({
                                    key: { startsWith: `sandbox:${kind}:${id}:${fenceToken}` },
                                })) }, orderBy: { key: 'asc' },
                            });
                            const readBrokerStart = async (id: string) => {
                                const { rows: [operation] } = await store.database.query<{ result: { result: { rentals: [{ startedAt: number }] } } }>(
                                    'SELECT result FROM broker_operation WHERE operation_id = $1', [id],
                                );
                                return operation?.result?.result?.rentals[0]?.startedAt;
                            };
                            const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                            const wake = async (id: string, lost: boolean) => {
                                advance(Date.now() + 60_000);
                                cutRentalPressReply = lost;
                                const found = await read();
                                if (!('machine' in found)) throw new Error('Expected the managed machine');
                                const expectedRevision = found.machine.intentRevision;
                                const answer = await executeManagedMachineNativeAction({
                                    account: secondAccount, actionId: MANAGED_POWER_SET_ACTION_ID_V1,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId: id },
                                    input: { homeId, managedId: pressedManagedId, expectedRevision, when: 'now', intent: 'resume' },
                                });
                                expect(answer).toMatchObject({ ok: !lost });
                                expect(cutRentalPressReply).toBe(false);
                                expect(readNativeState(pressedManagedId)).toBe('ready');
                                const startedAt = await readBrokerStart(id);
                                expect(startedAt).toEqual(expect.any(Number));
                                return startedAt!;
                            };
                            await stop();
                            await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                            const wallet = await readWalletBalance();
                            const wakes = readProviderWakes();

                            const settle = async (start: number) => {
                                advance(Date.now() + 5 * 60_000);
                                const ended = await stop();
                                expect(ended.startedAt).toEqual(new Date(start));
                                const end = ended.endedAt!.getTime();
                                const credits = (ms: number) => sandboxCreditsForAwakeSeconds(Math.ceil(ms / 1000), ended.resourceTier);
                                const entries = await readEntries(ended.id, ended.fenceToken);
                                const spend = entries.filter(entry => entry.kind === 'provider_spend');
                                expect(spend.length).toBeGreaterThan(0);
                                for (const { createdAt, credits: measured } of spend) {
                                    const day = createdAt.getTime();
                                    expect(measured).toBe(credits(Math.min(end, day + 24 * 60 * 60_000) - Math.max(start, day)));
                                }
                                const debit = entries.filter(entry => entry.key.startsWith('sandbox:customer-debit:'))
                                    .reduce((sum, entry) => sum - entry.credits, 0);
                                expect(debit).toBe(credits(end - start));
                                expect(debit).toBeGreaterThan(0);
                                expect(await sweep()).toEqual([]);
                                expect(await readHold()).toEqual(ended);
                                expect(await readEntries(ended.id, ended.fenceToken)).toEqual(entries);
                                return { ended, entries, debit };
                            };

                            const first = await wake(randomUUID(), true);
                            const firstFence = (await readHold()).fenceToken;
                            // A second press sees the first Wake running before Home receives its result.
                            await wake(randomUUID(), false);
                            expect((await readHold()).fenceToken).toBe(firstFence);
                            const a = await settle(first);

                            const second = await wake(randomUUID(), true);
                            const pending = await readHold();
                            expect(pending.status).toBe('reserved');
                            expect(pending.fenceToken).not.toBe(a.ended.fenceToken);
                            expect(await sweep()).toEqual([]);
                            expect(await readHold()).toMatchObject({ status: 'running', startedAt: new Date(second) });
                            const b = await settle(second);
                            expect(await readEntries(a.ended.id, a.ended.fenceToken)).toEqual(a.entries);
                            expect(await readWalletBalance()).toBe(wallet - a.debit - b.debit);
                            expect(readProviderWakes()).toBe(wakes + 2);
                        } else if (mode === 'manual-wake-interrupted') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            const parked = await readHold();
                            expect(parked.status).toBe('hibernated');
                            expect((await read()).machine).toMatchObject({ hostedLifecycle: { state: 'stopped' } });
                            const wallet = await readWallet();

                            cutWakeAdmission = true;
                            await expect(press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume'))
                                .rejects.toThrow('Connection closed after Wake admission');
                            expect(wakeAdmissionCut).toBe(true);
                            const hold = await readHold();
                            expect(hold.status).toBe('reserved');
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect(await readWallet()).not.toEqual(wallet);
                            advance(hold.expiresAt.getTime() + 1);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect((await readHold()).status).toBe('hibernated');
                            expect(await readWallet()).toEqual(wallet);
                            const lifecycle = (await read()).machine.hostedLifecycle;
                            expect(lifecycle).toMatchObject({ state: 'stopped', deleteAt: expect.any(Number) });
                            await expectDeletionWarning(lifecycle!.deleteAt!, true);
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({ ok: true });
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                        } else if (mode === 'manual-wake-absent' || mode === 'manual-wake-unconfirmed') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect((await read()).machine).toMatchObject({ hostedLifecycle: { state: 'stopped' } });
                            const gone = mode === 'manual-wake-absent';
                            if (gone) loseProviderComputer(pressedManagedId);
                            else loseProviderConnection();
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({
                                ok: false, errorCode: gone ? 'managed_not_found' : 'broker_operation_outcome_uncertain',
                            });
                            const rental = await store.database.query<{ gone: boolean }>(
                                'SELECT gone FROM broker_rental WHERE managed_id = $1', [pressedManagedId]);
                            expect(rental.rows).toEqual([{ gone }]);
                            expect((await read()).machine.allocation).toBe(gone ? 'confirmed-absent' : 'bound');
                            const hold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                            expect(hold.status).toBe(gone ? 'settled' : 'reserved');
                            expect(await currentHolds()).toBe(gone ? 0 : 1);
                        } else if (mode === 'manual-gone-running' || mode === 'manual-gone-parked') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            if (mode === 'manual-gone-parked') {
                                expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                                expect(await sweep()).toEqual([]);
                                const { deleteAt } = (await read()).machine.hostedLifecycle!;
                                advance(deleteAt! + 1);
                            } else {
                                loseProviderComputer(pressedManagedId);
                                advance(lease.expiresAt.getTime() + 1);
                            }
                            expect(await sweep()).toEqual([]);
                            expect((await read()).machine.allocation).toBe('confirmed-absent');
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } })).toMatchObject({ status: 'settled' });
                            expect([await currentHolds(), providerResourceIds().length, slotsFreed]).toEqual([0, 0, 1]);
                            const calls = readProviderCalls();
                            expect(await sweep()).toEqual([]);
                            expect([readProviderCalls(), slotsFreed]).toEqual([calls, 1]);
                        } else if (mode === 'manual-input-wake') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect((await read()).machine).toMatchObject({ hostedLifecycle: { state: 'stopped' } });
                            await db.machine.update({ where: { id: wantedMachineId }, data: { active: false, lastActiveAt: new Date(0) } });

                            const { sync } = await import('../../../../../ui/sources/sync/sync');
                            const { apiSocket } = await import('../../../../../ui/sources/sync/api/session/apiSocket');
                            let appConnection: string | undefined;
                            const stopWatchingAppConnection = apiSocket.onStatusChange(status => { appConnection = status; });
                            closeBroker.push(stopWatchingAppConnection);
                            await expect.poll(() => appConnection, { timeout: 15_000 }).toBe('connected');
                            const { storage } = await import('../../../../../ui/sources/sync/domains/state/storage');
                            const { submitUiSessionMessage } = await import('../../../../../ui/sources/sync/ops/actions/submitSessionMessage');
                            const { createSyncBackedSubmitPort } = await import('../../../../../ui/sources/sync/domains/session/input/syncBackedSubmitPort');
                            const dataKey = randomBytes(32);
                            const store = (value: object) => Buffer.from(encrypt(dataKey, 'dataKey', value)).toString('base64');
                            const owner = second.credentials;
                            const ownerHeaders = { authorization: `Bearer ${owner.token}`,
                                ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
                            const metadata = createTestMetadata({ machineId: wantedMachineId, path: '/work', flavor: 'claude',
                                claudeSessionId: randomUUID(), lifecycleState: 'running' });
                            const agentState = { controlledByUser: false, requests: {}, completedRequests: {} };
                            const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
                            if (!ownerMetadata.ok) throw new Error('The Session fixture must supply supported owner metadata');
                            const created = await app.inject({ method: 'POST', url: '/v1/sessions', headers: ownerHeaders, payload: {
                                tag: randomUUID(), encryptionMode: 'e2ee', metadataLayoutVersion: 1,
                                sharedMetadata: { ciphertext: store(projectSessionSharedMetadataV1({ metadata, agentState })) },
                                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: ownerMetadata.ownerMetadata,
                                    material: { type: 'contentRoot', contentRoot: rotatedRoot }, randomBytes,
                                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }),
                                }),
                                agentState: store(agentState),
                                dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ dataKey, contentRoot: rotatedRoot,
                                    purpose: 'session', randomBytes })),
                            } });
                            expect(created.statusCode, created.body).toBe(200);
                            const sessionId: string = created.json().session.id;
                            const pendingPath = `/v2/sessions/${sessionId}/pending`;
                            expect(await inTx(tx => writeSessionRuntimeMachineTargetInTx(tx, { id: sessionId }, {
                                homeId, accountId, sessionId, machineId: wantedMachineId, installationId: installation.installationId,
                            }))).toBe(true);
                            await db.accessKey.create({ data: { accountId, sessionId, machineId: wantedMachineId, data: 'test-key' } });
                            await sync.refreshMachines({ serverId: second.serverId, machineId: wantedMachineId });
                            const tokenId = randomUUID();
                            const unattended = await auth.createApiToken({ accountId, tokenId,
                                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Pending input'),
                                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                                    actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1] },
                                    targets: { sessions: [sessionId], machines: [] },
                                }),
                            });
                            const request = async (method: 'GET' | 'POST', payload?: object) => await app.inject({
                                method, url: pendingPath, ...(payload ? { payload } : {}),
                                headers: { ...ownerHeaders, authorization: `Bearer ${unattended.token}` },
                            });
                            const queued = await request('POST', { localId: 'without-device', messageRole: 'user', content: { t: 'encrypted',
                                c: store({ role: 'user', content: { type: 'text', text: 'Without a device' } }) },
                                requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
                            expect(queued.statusCode, queued.body).toBe(200);
                            const listed = await request('GET');
                            expect(listed.statusCode, listed.body).toBe(200);
                            expect.soft(listed.json()).toMatchObject({ pending: [expect.objectContaining({
                                localId: 'without-device', activationHoldReason: 'managed_rental_owner_wake_required',
                            })] });
                            expect(readNativeState(pressedManagedId)).toBe('archived');

                            const admittedAt = new Date();
                            const dueAt = new Date(admittedAt.getTime() - 1_000);
                            const scheduled = await db.automation.create({ data: {
                                id: randomUUID(), accountId, name: 'Scheduled rental work', enabled: true,
                                targetType: 'existing_session', templateVersion: 3,
                                templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
                                assignments: { create: { machineId: wantedMachineId, enabled: true } },
                                triggers: { create: { id: randomUUID(), kind: 'schedule', enabled: true,
                                    scheduleKind: 'interval', everyMs: 60_000, nextRunAt: dueAt } },
                            }, select: { id: true, triggers: { select: { id: true, revision: true } } } });
                            const assignments = await listDaemonAssignments({ accountId, machineId: wantedMachineId, includeAssignmentResidency: true });
                            expect.soft(assignments).toEqual(expect.arrayContaining([
                                expect.objectContaining({ automation: expect.objectContaining({ id: scheduled.id }), keepsMachineInUse: true }),
                            ]));
                            const trigger = scheduled.triggers[0]!;
                            const occurrence = await inTx(tx => admitDueAutomationScheduleTriggerTx({ tx, triggerId: trigger.id,
                                expectedRevision: trigger.revision, expectedNextRunAt: dueAt, now: admittedAt }));
                            expect(occurrence).toMatchObject({ kind: 'admitted', run: { state: 'queued', attempt: 0 } });
                            if (occurrence?.kind !== 'admitted') throw new Error('Expected the scheduled Run');
                            const detailPath = `/v3/automations/${scheduled.id}/runs/${occurrence.run.id}`;
                            const readAsOwner = async (path: string) => await app.inject({ method: 'GET', url: path,
                                headers: ownerHeaders });
                            const legacyDetail = await readAsOwner(detailPath);
                            expect(legacyDetail.statusCode, legacyDetail.body).toBe(200);
                            expect(AutomationV3RunDetailSchema.parse(legacyDetail.json())).not.toHaveProperty('retainedReadinessHold');
                            const scheduleDetail = await readAsOwner(`${detailPath}?${AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY}=1`);
                            expect(scheduleDetail.statusCode, scheduleDetail.body).toBe(200);
                            expect(AutomationV3RunDetailSchema.parse(scheduleDetail.json())).toMatchObject({ state: 'queued',
                                retainedReadinessHold: { reason: 'managed_rental_owner_wake_required', ownerAccountId: accountId, machineId: wantedMachineId } });
                            expect(readProviderWakes()).toBe(0);

                            const machinePath = `/v1/machines/${wantedMachineId}`;
                            const legacyMachine = await readAsOwner(machinePath);
                            expect(legacyMachine.statusCode, legacyMachine.body).toBe(200);
                            const legacyMachineRow = MachinePublishedRowWireV1Schema.parse(legacyMachine.json().machine);
                            expect(legacyMachineRow).not.toHaveProperty('rentalWakeOwnerAccountId');
                            const currentMachine = await readAsOwner(`${machinePath}?${MACHINE_RENTAL_WAKE_OWNER_QUERY_V1}=1`);
                            expect(currentMachine.statusCode, currentMachine.body).toBe(200);
                            const projectedMachine = MachinePublishedRowWireV1Schema.parse(currentMachine.json().machine);
                            expect(projectedMachine).toMatchObject({ rentalWakeOwnerAccountId: accountId, managedInputRuntime: { wakeState: 'asleep' } });
                            expect(projectedMachine.managedInputRuntime).toEqual(legacyMachineRow.managedInputRuntime);

                            await sync.refreshMachines({ serverId: second.serverId, machineId: wantedMachineId });
                            const opened = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                                serverId: second.serverId, hydrateMessages: false, forceRefresh: true,
                            });
                            expect(opened).toMatchObject({ kind: 'available' });
                            const session = storage.getState().sessions[sessionId];
                            expect(session?.ownerMetadataView).toMatchObject({ machineId: wantedMachineId });
                            if (!session) throw new Error('Expected the App to open the rental Session');
                            const inputLifetime = new AbortController();
                            closeBroker.push(() => inputLifetime.abort());
                            const send = (localId: string) => submitUiSessionMessage(createSyncBackedSubmitPort(), {
                                sessionId, session, serverId: second.serverId, accountLifetime: secondAccount.accountLifetime,
                                localId, text: 'Continue', configuredMode: 'server_pending', callerSurface: 'session_composer',
                                actionContext: { surface: 'ui', signal: inputLifetime.signal },
                                sessionInactiveResumePolicy: 'online_only', resumeCapabilityOptions: { accountSettings: storage.getState().settings },
                            });
                            expect(readProviderWakes()).toBe(0);
                            let settled: PromiseSettledResult<Awaited<ReturnType<typeof send>>> | undefined;
                            const sent = send('sent-from-app').then(
                                value => settled = { status: 'fulfilled', value },
                                reason => settled = { status: 'rejected', reason },
                            );
                            await expect.poll(async () => Promise.race([sent, Promise.resolve(readNativeState(pressedManagedId))]), { timeout: 15_000 })
                                .toBe('ready');
                            expect(readProviderWakes()).toBe(1);
                            expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: 'sent-from-app' } })).toBe(0);
                            expect(announceGuestAvailable).toBeTypeOf('function');
                            announceGuestAvailable!();
                            await expect.poll(async () => (await db.machine.findUniqueOrThrow({ where: { id: wantedMachineId } })).active).toBe(true);
                            await expect.poll(async () => (await read()).machine.observation?.power, { timeout: 15_000 }).toBe('running');
                            await sync.refreshMachines({ serverId: second.serverId, machineId: wantedMachineId });
                            await expect.poll(() => settled !== undefined, { timeout: 15_000 }).toBe(true);
                            const outcome = await sent;
                            if (outcome.status === 'rejected') throw outcome.reason;
                            if (outcome.value.type !== 'success') throw new Error(JSON.stringify(outcome.value));
                            expect(outcome.value).toMatchObject({ persistence: 'pending', localId: 'sent-from-app' });
                            expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: 'sent-from-app' } })).toBe(1);
                            expect(readProviderWakes()).toBe(1);
                            const afterWake = await readAsOwner(`${detailPath}?${AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY}=1`);
                            expect(afterWake.statusCode, afterWake.body).toBe(200);
                            expect(AutomationV3RunDetailSchema.parse(afterWake.json())).not.toHaveProperty('retainedReadinessHold');

                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect((await read()).machine).toMatchObject({ hostedLifecycle: { state: 'stopped' } });
                            const { executeManagedMachineNativeAction } = await import('../../../../../ui/sources/sync/api/machines/managedMachineOrigination');
                            const updateWakePreference = async (wakeOnAcceptedMessage: boolean) => {
                                const current = (await read()).machine;
                                expect(await executeManagedMachineNativeAction({ account: secondAccount,
                                    actionId: MANAGED_RETENTION_UPDATE_ACTION_ID_V1,
                                    context: { surface: 'ui', authority: 'present_user', actionRequestId: randomUUID() },
                                    input: { homeId, managedId: pressedManagedId, expectedIntentRevision: current.intentRevision,
                                        retention: current.retention, wakeOnAcceptedMessage },
                                })).toMatchObject({ ok: true });
                                await sync.refreshMachines({ serverId: second.serverId, machineId: wantedMachineId });
                            };
                            await updateWakePreference(false);
                            await expect(send('without-auto-wake')).resolves.toMatchObject({ type: 'success', persistence: 'pending', localId: 'without-auto-wake' });
                            expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: 'without-auto-wake' } })).toBe(1);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            expect(readProviderWakes()).toBe(1);
                            await updateWakePreference(true);
                            loseProviderComputer(pressedManagedId);
                            await expect(send('app-wake-refused')).rejects.toMatchObject({ code: 'managed_not_found' });
                            expect(await db.sessionPendingMessage.count({ where: { sessionId, localId: 'app-wake-refused' } })).toBe(0);
                        } else if (mode === 'manual-ordinary') {
                            const { read, press } = await rentalControls(secondAccount, pressedManagedId);
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'stop')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            const { rows: [stopped] } = await store.database.query<{ paused_at: string; retention: { storageMs: number } }>(
                                'SELECT paused_at, retention FROM broker_rental WHERE managed_id = $1', [pressedManagedId]);
                            expect(stopped?.paused_at).not.toBeNull();
                            const deleteAt = Number(stopped?.paused_at) + stopped!.retention.storageMs;
                            expect((await read()).machine).toMatchObject({ hostedLifecycle: { state: 'stopped', deleteAt } });
                            expect(await db.accountPushToken.count({ where: { accountId } })).toBe(0);
                            await expectDeletionWarning(deleteAt);
                            expect(await press(MANAGED_POWER_SET_ACTION_ID_V1, 'resume')).toMatchObject({ ok: true });
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('ready');
                            expect(Date.now()).toBeLessThan(deleteAt);
                            expect(await press(MANAGED_DELETE_ACTION_ID_V1, 'delete')).toMatchObject({ ok: true });
                            // Bring the frozen Home clock forward to the time already seen by the Broker.
                            advance(Date.now());
                            expect(await sweep()).toEqual([]);
                            expect([await currentHolds(), providerResourceIds().length]).toEqual([0, 0]);
                        } else if (mode === 'manual-early' || mode === 'manual-early-lost-pause') {
                            const stored = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipe);
                            if (stored.kind !== 'available') throw new Error('Expected the stored definition');
                            await db.automation.create({ data: { id: automationId, accountId, name: content.name,
                                enabled: false, templateVersion: 1, templateCiphertext: stored.serialized } });
                            await db.automationRun.create({ data: { id: requestId, accountId, linkedAccountId: accountId, automationId,
                                causeKind: 'manual', originKind: 'automation', causeOccurredAt: new Date(),
                                state: 'cancelled', scheduledAt: new Date(), dueAt: new Date() } });
                            if (mode === 'manual-early-lost-pause') {
                                await db.machine.update({ where: { id: wantedMachineId }, data: { daemonStateVersion: 1 } });
                                const balanceBefore = await readWalletBalance();
                                expect(lease.startedAt).not.toBeNull();
                                advance(lease.startedAt!.getTime() + 5 * 60_000);
                                cutRenewal = 'reply';
                                expect(await sweep()).toHaveLength(1);
                                expect(cutRenewal).toBeUndefined();
                                expect(readNativeState(pressedManagedId)).toBe('archived');
                                const { rows: [rental] } = await store.database.query<{ paused_at: string }>(
                                    'SELECT paused_at FROM broker_rental WHERE managed_id = $1', [pressedManagedId]);
                                const pausedAt = Number(rental?.paused_at);
                                expect(pausedAt).toBeGreaterThan(lease.startedAt!.getTime());
                                expect(pausedAt).toBeLessThan(signedEnd!);
                                const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
                                expect((await readHold()).status).toBe('running');
                                advance(signedEnd! + 1_000);
                                expect(await sweep()).toEqual([]);
                                expect(readNativeState(pressedManagedId)).toBeUndefined();
                                const settled = await readHold();
                                const credits = sandboxCreditsForAwakeSeconds(
                                    Math.ceil((pausedAt - lease.startedAt!.getTime()) / 1000), lease.resourceTier);
                                expect(settled).toMatchObject({ status: 'settled', endedAt: new Date(pausedAt), settledCredits: credits });
                                const measured = await db.sandboxCreditEntry.aggregate({
                                    where: { accountId, kind: 'provider_spend', bucket: lease.provider }, _sum: { credits: true },
                                });
                                expect(measured._sum.credits).toBeGreaterThanOrEqual(credits);
                                expect(measured._sum.credits).toBeLessThanOrEqual(credits + 1);
                                const finalBalance = balanceBefore + lease.reservedCredits - credits;
                                expect(await readWalletBalance()).toBe(finalBalance);
                                expect(await sweep()).toEqual([]);
                                expect(await readHold()).toEqual(settled);
                                expect(await readWalletBalance()).toBe(finalBalance);
                                return;
                            }
                            expect(await sweep()).toEqual([]);
                            expect(await sweep()).toEqual([]);
                            expect(readNativeState(pressedManagedId)).toBe('archived');
                            const stopped = await createManagedMachineActionClient({ request: secondAccount.request })
                                .execute(MANAGED_GET_ACTION_ID_V1, { homeId, managedId: pressedManagedId });
                            expect(stopped).toMatchObject({ machine: { hostedLifecycle: { state: 'stopped', deleteAt: signedEnd } } });
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } })).toMatchObject({ status: 'hibernated' });
                            advance(signedEnd! + 1);
                            expect(await sweep()).toEqual([]);
                            expect([await currentHolds(), providerResourceIds().length]).toEqual([0, 0]);
                        }
                    } finally {
                        secondAccount.dispose();
                        await second.dispose();
                    }
                }
                let pressScheduledDelete: (() => Promise<unknown>) | undefined;
                async function prepareRentalSchedule() {
                    const { key, receiptPublicKey, enrolledEntries, operatorId } = await prepareBrokerProviders();
                    const { restoreServerAccountForTest, settleInitialHomeReadsForTest } = await import(
                        '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
                    const { captureLazyActionAccountContext } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
                    const { bindUiBrokerAccountCustody } = await import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker');
                    const { prepareBrokerRentalSchedule } = await import('../../../../../ui/sources/sync/ops/actions/actionBrokerRentalSchedule');
                    const { createAutomationDefinition, setAutomationHostedEscrowSetting } = await import('../../../../../ui/sources/sync/api/automations/apiAutomations');
                    const credentials = await appCredentials();
                    const homeHost = new URL(unsigned.home.canonicalServerUrl).hostname;
                    const serverUrl = await startHttpsTestTransport(app, closeBroker, homeHost);
                    mapAppHomeTransport(homeHost, closeBroker);
                    vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', serverUrl);
                    vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', serverUrl);
                    const appAccount = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials,
                        request: (url, init) => fetch(url, init),
                    });
                    closeBroker.push(() => appAccount.dispose());
                    await settleInitialHomeReadsForTest();
                    const { serverId } = appAccount;
                    const account = await captureLazyActionAccountContext(serverId);
                    closeBroker.push(() => account.dispose());
                    if (mode === 'schedule-delete') {
                        const { Platform } = await import('react-native');
                        const originalPlatform = Platform.OS;
                        Object.assign(Platform, { OS: 'ios' });
                        closeBroker.push(() => { Object.assign(Platform, { OS: originalPlatform }); embeddedApp.config = undefined; });
                        embeddedApp.config = { happierCloudBrokerPin: { v: 1, homeId, homeOrigin: serverUrl, brokerId,
                            wrappingKey: { keyId: key.keyId, publicKey: base64(key.publicKey) }, rentalReceiptPublicKey: receiptPublicKey,
                            proofLifetimeMs: 55_000, callbackUrl: 'https://private-broker.test' + BROKER_OAUTH_CALLBACK_PATH_V1,
                            appCallbackUrl: serverUrl + CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1 } };
                        pressScheduledDelete = async () => (await rentalControls(account, managedId)).press(MANAGED_DELETE_ACTION_ID_V1, 'delete');
                    }
                    const automationContext = { serverId, request: (path: string, init?: RequestInit) => fetch(new URL(path, serverHttpBaseUrl), init) };
                    expect(await setAutomationHostedEscrowSetting(credentials, { enabled: true }, automationContext)).toEqual({ enabled: true });
                    const bound = bindUiBrokerAccountCustody(account, undefined, { v: 1, homeId, homeOrigin: serverUrl, brokerId,
                        wrappingKey: { keyId: key.keyId, publicKey: base64(key.publicKey) }, rentalReceiptPublicKey: receiptPublicKey });
                    if (!bound) throw new Error('Expected the App to bind its private Broker pin');
                    const trigger = AutomationScheduleTriggerInputSchema.parse({ kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } });
                    const { readAccountResourceSealCurrentness } = await import('../../../../../ui/sources/sync/api/account/readAccountResourceSealRecipient');
                    const witness = await readAccountResourceSealCurrentness({ request: account.request, accountId, homeId });
                    const recipient = projectVerifiedOtherResourceRecipientV1(requireAccountSealCurrentnessProofV1(witness).binding);
                    const authoredMaterial = { ...material, runKeyCensus: { ...material.runKeyCensus,
                        ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(recipient.publicKey),
                            bindingFingerprint: recipient.bindingFingerprint } } };
                    const armed = await account.prepareAutomationArmingGrant({ kind: 'hosted-workflow', material: authoredMaterial, resources,
                        brokerRental: prepareBrokerRentalSchedule(bound, { ...unsigned.home, canonicalServerUrl: serverUrl,
                            endpoints: [{ kind: 'https', url: serverUrl }] }, {
                            triggerId, triggerRevision: AutomationTriggerRevisionSchema.parse(0), trigger,
                            withdrawalPublicKey: delegation.delegate.mlDsa65Pk,
                        }, enrolledEntries.map(entry => ({ providerId: entry.id, sizes: ['small'],
                            entryDigest: entry.broker.entryDigest, signedTerms: entry.broker.signedEntry }))) });
                    const grant = armed?.grant;
                    if (grant?.issuerMode !== 'private_provision_broker' || !grant.brokerRental?.intervalStartsAt) {
                        throw new Error('Expected the App to author a Broker rental interval');
                    }
                    scheduledAt = grant.brokerRental.intervalStartsAt;
                    runId = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: armingGrantId }, scheduledAt).runId;
                    managedId = rentalManagedId(scheduledAt, 1);
                    machineId = guestMachineId();
                    const sealedRecipe = { ...recipe, workflow: { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                        kind: 'automation_template_payload', payload: authoredMaterial.definition, randomBytes,
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }),
                        material: { type: 'contentRoot', contentRoot: rotatedRoot },
                    }) } };
                    const save = () => createAutomationDefinition(credentials, { automationId, name: content.name, enabled: true,
                        executionRecipe: sealedRecipe, restrictedArmingGrant: grant, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                        triggers: [{ triggerId, trigger }], assignments: [] },
                        automationContext);
                    const team = await db.team.create({ data: { name: 'Shared rental preset' } });
                    await db.teamMembership.createMany({ data: [
                        { teamId: team.id, accountId: operatorId, role: 'owner' },
                        { teamId: team.id, accountId, role: 'member' },
                    ] });
                    await db.managedMachinePreset.update({ where: { id: presetId },
                        data: { custodianAccountId: null, teamId: team.id } });
                    expect(await getMachinePreset({ accountId, input: { homeId, id: presetId } })).toMatchObject({
                        kind: 'found', preset: { owner: { kind: 'team', teamId: team.id } },
                    });
                    await expect(save()).rejects.toMatchObject({ code: 'automation_rearm_required' });
                    expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();
                    expect(await db.hostedSandboxLease.count()).toBe(0);
                    expect(attemptedProviders).toEqual([]);
                    await db.managedMachinePreset.update({ where: { id: presetId }, data: { custodianAccountId: accountId, teamId: null } });
                    const saved = await save();
                    expect(saved.triggers).toMatchObject([{ id: triggerId, revision: 0 }]);
                    expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).toMatchObject({
                        nextRunAt: new Date(scheduledAt),
                    });
                }
                async function proveSignedEventStart() {
                    const { key, origin, receiptPublicKey, enrolledEntries, store, webhookAnswers, setBeforeWebhookAnswer } = await prepareBrokerProviders();
                    const homeHost = new URL(unsigned.home.canonicalServerUrl).hostname;
                    const serverUrl = await startHttpsTestTransport(app, closeBroker, homeHost);
                    mapAppHomeTransport(homeHost, closeBroker);
                    vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', serverUrl);
                    vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', serverUrl);
                    const { Platform } = await import('react-native');
                    const originalPlatform = Platform.OS;
                    Object.assign(Platform, { OS: 'ios' });
                    closeBroker.push(() => { Object.assign(Platform, { OS: originalPlatform }); embeddedApp.config = undefined; });
                    embeddedApp.config = { happierCloudBrokerPin: { v: 1, homeId, homeOrigin: serverUrl, brokerId,
                        wrappingKey: { keyId: key.keyId, publicKey: base64(key.publicKey) }, rentalReceiptPublicKey: receiptPublicKey,
                        proofLifetimeMs: 55_000, callbackUrl: origin + BROKER_OAUTH_CALLBACK_PATH_V1,
                        appCallbackUrl: serverUrl + CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1 } };
                    await inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId, kind: 'purchased', credits: 10_000, key: 'broker-event-start-credit' }));

                    const source = { serverId: 'linear-server', eventName: 'issues.opened', delivery: 'webhook', input: { team: 'ENG' } } as const;
                    const { cliRoot, declareMachineMcpEvents } = await import('../../../../../cli/scripts/testkit/sep3415Events');
                    const pluginVersion = '1.0.0';
                    const declaration = declareMachineMcpEvents({
                        sources: [{ id: source.serverId, title: 'Linear', descriptors: [{ name: source.eventName, delivery: ['poll', 'webhook'] }] }],
                        cliRoot, version: pluginVersion, readHistoryGapTransport: () => null, acknowledgeHistoryGap: async () => ({ kind: 'stale' }),
                    });
                    const manifest = declaration?.module.manifest;
                    const event = manifest?.contributes.events.find(candidate => candidate.automation?.eligible === true);
                    if (!manifest || !event) throw new Error('Expected the eligible event of the connected server');
                    const eventRef = { pluginId: manifest.id, localId: event.id };
                    const [ownMachineId, ownInstallationId, materializationId] = [randomUUID(), randomUUID(), randomUUID()];
                    await db.machine.create({ data: { id: ownMachineId, accountId, metadata: '{}', installationId: ownInstallationId,
                        active: true, lastActiveAt: new Date(), pluginMaterializationRevision: 1n,
                        operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
                    await db.pluginMachineMaterialization.create({ data: { accountId, serverIdentityId: homeId, machineId: ownMachineId,
                        materializationId, pluginId: manifest.id, version: pluginVersion, sourceClass: 'bundledFirstParty', portableRelease: false,
                        uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
                    await createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) }).claimCollectionWriters({
                        accountId, input: { manifest }, publisher: { machineId: ownMachineId, installationId: ownInstallationId } });
                    let subscription: { signingSecret: string; callbackUrl: string } | undefined;
                    // The person's computer registers with the outside event server once, while the Workflow is saved.
                    subscribeOnMachine = async ({ operation }) => {
                        if (operation.kind !== 'subscribeSep3415') return { kind: 'removed' };
                        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', binding: operation.binding,
                            envelope: operation.storedDefinitionEnvelope, material: { type: 'contentRoot', contentRoot: new Uint8Array(rotatedRoot) },
                            sep3415WebhookSigningSecretFor: 'machineSubscribe' });
                        const definition = opened.kind === 'available' ? opened.definition : undefined;
                        if (!definition || typeof definition !== 'object' || !('sep3415WebhookSigningSecret' in definition)
                            || typeof definition.sep3415WebhookSigningSecret !== 'string') throw new Error('Expected the sealed signing secret');
                        subscription = { signingSecret: definition.sep3415WebhookSigningSecret, callbackUrl: operation.publicUrl };
                        return { kind: 'subscribedSep3415', requiresMachineOnlySecret: true,
                            subscription: { id: 'sub_rental', refreshBefore: new Date(Date.now() + 24 * 60 * 60_000).toISOString() } };
                    };

                    const { restoreServerAccountForTest, settleInitialHomeReadsForTest } = await import(
                        '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
                    const { captureLazyActionAccountContext } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
                    const { createUiWorkflowAction } = await import('../../../../../ui/sources/sync/ops/actions/workflowActionDeps');
                    const { setHostedWorkflowCustody } = await import('../../../../../ui/sources/sync/ops/settings/hostedWorkflowCustody');
                    const appAccount = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId,
                        credentials: await appCredentials(), request: (url, init) => fetch(url, init) });
                    closeBroker.push(() => appAccount.dispose());
                    await settleInitialHomeReadsForTest();
                    const account = await captureLazyActionAccountContext(appAccount.serverId);
                    closeBroker.push(() => account.dispose());
                    const terms = await account.request('/v1/account/legal/terms-acceptance', { method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ context: 'cloud_machine', termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } }) });
                    expect(terms.status).toBe(200);
                    expect(await setHostedWorkflowCustody(account, { enabled: true }, async () => {})).toEqual({ enabled: true });
                    const workflowAction = createUiWorkflowAction({ account });
                    const write = async (actionId: 'workflow.trigger.add' | 'workflow.trigger.update', input: object) => {
                        const result = await workflowAction({ actionId, input: input as never, context: { surface: 'ui', authority: 'present_user',
                            serverId: account.serverId, runtimeAccountId: accountId, actionRequestId: randomUUID() } });
                        if (isActionExecuteFailure(result)) throw new Error(JSON.stringify(result));
                        return WorkflowTriggerWriteResultV1Schema.parse(result);
                    };
                    const startsOnOwnComputer = mode === 'event-moved';
                    const ownComputer = { machineId: ownMachineId, directory: '/work' };
                    const rentedComputer = { ...ownComputer, sessionPlacement: { kind: 'preset', homeId, presetId } } as const;
                    const rental = { armingCustody: 'hosted', armingIssuer: 'private_provision_broker' } as const;
                    const filterThreshold = Date.now();
                    if (!startsOnOwnComputer) {
                        vi.useFakeTimers({ toFake: ['Date'] });
                        vi.setSystemTime(filterThreshold - 1_000);
                        restoreFirstClock = () => vi.useRealTimers();
                    }
                    const maximumObservationAgeMs = 60 * 60_000;
                    const eventDefinition = {
                        kind: 'pluginEvent', eventRef, sourceInstanceId: buildSep3415EventSourceInstanceIdV1(source),
                        sourceConfig: source, sourceContractVersion: 1, displayLabel: 'Opened issues', maximumObservationAgeMs,
                    } as const;
                    const saved = await write('workflow.trigger.add', {
                        target: { kind: 'inline', definition: material.definition.inlineDefinition },
                        project: startsOnOwnComputer ? ownComputer : rentedComputer,
                        executionTarget: { kind: 'session' }, ...(startsOnOwnComputer ? {} : rental),
                        trigger: { ...eventDefinition, enabled: true,
                            observationTransport: { kind: 'checkpointedPull',
                                watcherMaterializationRef: { machineId: ownMachineId, pluginId: manifest.id, materializationId } },
                            filter: { v: 1, all: [
                                { field: '/data/issueId', op: 'eq', value: 'ENG-777' },
                                ...(startsOnOwnComputer ? [] : [{ field: '/receivedAtMs', op: 'gte', value: filterThreshold }]),
                            ] } },
                    });
                    expect(saved).not.toHaveProperty('postWriteFailure');
                    expect(JSON.stringify(saved)).not.toContain('brokerEventRental');
                    if (!subscription) throw new Error('Expected the save to register the event');
                    const { signingSecret, callbackUrl } = subscription;
                    const eventTriggerId = saved.triggerId;
                    const savedAutomationId = saved.set.automationId;
                    if (!startsOnOwnComputer) await db.machine.updateMany({ where: { accountId }, data: { active: false } });

                    // A source repeats the same event, so every delivery of one id carries the same time.
                    const timestamp = new Date().toISOString();
                    const makeDelivery = (eventId: string, secret: string | null = signingSecret, issueId = 'ENG-777',
                        eventTime = timestamp, cursor?: string) => {
                        const rawBody = Buffer.from(JSON.stringify({ eventId, name: source.eventName, timestamp: eventTime,
                            data: { issueId }, cursor }));
                        const webhookId = randomUUID();
                        const webhookTimestamp = String(Math.ceil(Date.now() / 1_000));
                        return { method: 'POST' as const, url: new URL(callbackUrl).pathname, payload: rawBody, headers: {
                            'content-type': 'application/json', 'webhook-id': webhookId, 'webhook-timestamp': webhookTimestamp,
                            ...(secret === null ? {} : { 'webhook-signature': signStandardWebhook({ webhookId, webhookTimestamp, rawBody,
                                keyBytes: Buffer.from(secret.slice('whsec_'.length), 'base64') }) }) } };
                    };
                    const deliver = (...args: Parameters<typeof makeDelivery>) => app.inject(makeDelivery(...args));
                    const readRuns = () => db.automationRun.findMany({ where: { accountId, automationId: savedAutomationId } });
                    const workerErrors: unknown[] = [];
                    const sweep = () => runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                        const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error), now: () => new Date(),
                            provisionSandbox: async () => { throw new Error('Only the Broker makes this computer'); } });
                        try { await worker.settled(); } finally { await worker.stop(); }
                        expect(workerErrors.map(error => error instanceof Error ? error.stack : error)).toEqual([]);
                    });

                    for (const secret of [null, `whsec_${randomBytes(32).toString('base64')}`]) {
                        expect((await deliver('evt_unverified', secret, 'OTHER-123')).statusCode).toBe(401);
                    }
                    await sweep();
                    expect([await readRuns(), readProviderCreations?.()]).toEqual([[], 0]);

                    const { listAutomationTriggerDispositionsInSnapshot } = await import('@/app/automations/automationTriggerDispositionStore');
                    const readHistory = () => listAutomationTriggerDispositionsInSnapshot(db, { accountId, triggerId: eventTriggerId });
                    const readBrokerOperations = async () => (await store.database.query(
                        'SELECT operation_id FROM broker_operation ORDER BY operation_id')).rows;
                    const brokerOperations = await readBrokerOperations();
                    const readWallet = () => inReadSnapshot(tx => readSandboxWalletInTx(tx, { accountId, teamId: null }, { kind: 'disabled' }));
                    const walletBeforeDelivery = await readWallet();
                    const editEvent = async (previous: Pick<typeof saved, 'set'>, patch: {
                        filter: { v: 1; all: { field: string; op: 'eq' | 'gte'; value: string | number }[] } | null;
                    } | { overlapPolicy: AutomationOverlapPolicyV1 }, project?: typeof ownComputer | typeof rentedComputer) => {
                        const savedTrigger = previous.set.triggers.find(trigger => trigger.id === eventTriggerId);
                        if (savedTrigger?.kind !== 'pluginEvent' || savedTrigger.observation.kind !== 'durablePush') {
                            throw new Error('Expected the saved webhook trigger');
                        }
                        const { webhookEndpointId, endpointMaterializationRef } = savedTrigger.observation;
                        const endpoint = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: webhookEndpointId } });
                        if (!endpoint.sourceInstanceId) throw new Error('Expected the webhook routing source');
                        const edited = await write('workflow.trigger.update', {
                            automationId: savedAutomationId, triggerId: eventTriggerId, expectedRevision: previous.set.revision,
                            ...(project && !('sessionPlacement' in project) ? {} : rental),
                            patch: { ...(project ? { project } : {}), trigger: { ...eventDefinition,
                                observationTransport: { kind: 'durablePush', webhookEndpointId,
                                    ...(endpointMaterializationRef ? { endpointMaterializationRef } : {}),
                                    webhookRoutingSourceInstanceId: endpoint.sourceInstanceId },
                                filter: { v: 1, all: [
                                    { field: '/data/issueId', op: 'eq', value: 'ENG-777' },
                                    { field: '/receivedAtMs', op: 'gte', value: filterThreshold },
                                ] }, ...patch } },
                        });
                        expect(edited).not.toHaveProperty('postWriteFailure');
                        const editedTrigger = edited.set.triggers.find(trigger => trigger.id === eventTriggerId);
                        expect(editedTrigger).toMatchObject({
                            revision: expect.any(Number), observation: { kind: 'durablePush', webhookEndpointId },
                        });
                        expect(editedTrigger!.revision).toBeGreaterThan(savedTrigger.revision);
                        return { set: edited.set, expectedRevision: edited.set.revision, triggerRevision: editedTrigger!.revision };
                    };

                    if (startsOnOwnComputer) {
                        const sentTo = (subscribed: { signingSecret: string; callbackUrl: string }, eventId: string, issueId = 'ENG-777') => ({
                            ...makeDelivery(eventId, subscribed.signingSecret, issueId), url: new URL(subscribed.callbackUrl).pathname });
                        const accept = async (request: ReturnType<typeof makeDelivery>) => {
                            const answer = await app.inject(request);
                            expect(answer.statusCode, answer.body).toBe(202);
                        };
                        const acceptOnOwnComputer = async (...args: Parameters<typeof makeDelivery>) => {
                            await accept(makeDelivery(...args));
                            await processMachineWebhookDelivery({
                                accountId, machine: { machineId: ownMachineId, machineInstallationId: ownInstallationId },
                                credentials: { token: 'own-computer-token', encryption: { type: 'rotatedContent',
                                    contentRoot: new Uint8Array(rotatedRoot), recoveryLocator: decodeBase64(recoveryLocator, 'base64url') } },
                                pluginId: manifest.id, activate: api => declaration.module.activate(api),
                            });
                        };
                        const readRejections = async () => (await readHistory()).filter(entry => entry.disposition === 'filter_rejected');
                        const readRunIds = async () => (await readRuns()).map(run => run.id).sort();
                        const acceptsEverything = { filter: null };

                        // The person's own computer makes both first decisions with the source it alone can read.
                        await acceptOnOwnComputer('evt_run');
                        await acceptOnOwnComputer('evt_filtered', signingSecret, 'ENG-888');
                        const [ownRun, ...moreRuns] = await readRuns();
                        expect([ownRun?.triggerId, moreRuns]).toEqual([eventTriggerId, []]);
                        const ownRejections = await readRejections();
                        expect(ownRejections).toMatchObject([{ reasonCode: 'filtered', filterRuleIndex: 0 }]);

                        // The same trigger now rents a computer and accepts both events.
                        const rented = await editEvent(saved, acceptsEverything, rentedComputer);
                        const brokerOperationsAfterMove = await readBrokerOperations();
                        await accept(makeDelivery('evt_run'));
                        expect(webhookAnswers.at(-1)).toMatchObject({ workflowTriggers: [], rentalEvents: [{}] });
                        expect.soft(await readRunIds(), 'the Run of the own computer is the one decision').toEqual([ownRun!.id]);
                        const runsBeforeFiltered = await readRunIds();
                        await accept(makeDelivery('evt_filtered', signingSecret, 'ENG-888'));
                        expect.soft(await readRunIds(), 'the filter rejection of the own computer is the one decision').toEqual(runsBeforeFiltered);
                        expect.soft(await readRejections()).toEqual(ownRejections);
                        await sweep().catch((error: unknown) => expect.soft(error, 'no computer is rented').toBeUndefined());
                        expect.soft([attemptedProviders, readProviderCreations?.(), await db.hostedSandboxLease.count()]).toEqual([[], 0, 0]);
                        expect.soft(await readBrokerOperations()).toEqual(brokerOperationsAfterMove);

                        // Another event and a rejected one are decided once by the rented placement.
                        const beforeNew = await readRunIds();
                        for (const repeat of [1, 2]) {
                            await accept(makeDelivery('evt_new'));
                            expect(await readRunIds(), String(repeat)).toHaveLength(beforeNew.length + 1);
                        }
                        const narrowed = await editEvent(rented, { filter: { v: 1, all: [{ field: '/data/issueId', op: 'eq', value: 'ENG-777' }] } });
                        await accept(makeDelivery('evt_rental_filtered', signingSecret, 'ENG-999'));
                        const rentalRejections = await readRejections();
                        expect(rentalRejections).toHaveLength(ownRejections.length + 1);
                        const merging = await editEvent(narrowed, { overlapPolicy: 'skip_duplicate' });
                        // The edit ended the queued Runs, so a new one has to be active for the next event to overlap.
                        await accept(makeDelivery('evt_rental_active'));
                        await accept(makeDelivery('evt_rental_overlap'));
                        expect((await readHistory()).filter(entry => entry.reasonCode === 'overlap_coalesced')).toHaveLength(1);

                        // Back on the own computer, its worker meets the decisions of the rented placement.
                        const runsBeforeReturn = await readRunIds();
                        const returned = await editEvent(merging, acceptsEverything, ownComputer);
                        await acceptOnOwnComputer('evt_new').catch(error => expect.soft(String(error), 'rented Run met again').toBe('settled'));
                        expect.soft(await readRunIds(), 'the Run of the rented placement is the one decision').toEqual(runsBeforeReturn);
                        const runsBeforeRentalFiltered = await readRunIds();
                        await acceptOnOwnComputer('evt_rental_filtered', signingSecret, 'ENG-999');
                        expect.soft(await readRunIds(), 'the filter rejection of the rented placement is the one decision').toEqual(runsBeforeRentalFiltered);
                        expect.soft(await readRejections()).toEqual(rentalRejections);
                        const runsBeforeOverlap = await readRunIds();
                        await acceptOnOwnComputer('evt_rental_overlap');
                        expect.soft(await readRunIds(), 'the overlap of the rented placement is the one decision').toEqual(runsBeforeOverlap);

                        // Another source is another event, also under the same provider event id.
                        const changedSource = { ...source, input: { team: 'OPS' } } as const;
                        const firstSubscription = subscription;
                        const changed = await write('workflow.trigger.update', {
                            automationId: savedAutomationId, triggerId: eventTriggerId, expectedRevision: returned.expectedRevision, ...rental,
                            patch: { project: rentedComputer, trigger: { ...eventDefinition, sourceConfig: changedSource,
                                sourceInstanceId: buildSep3415EventSourceInstanceIdV1(changedSource), filter: null,
                                observationTransport: { kind: 'checkpointedPull',
                                    watcherMaterializationRef: { machineId: ownMachineId, pluginId: manifest.id, materializationId } } } },
                        });
                        expect(changed).not.toHaveProperty('postWriteFailure');
                        if (subscription === firstSubscription) throw new Error('Expected the changed source to register its event');
                        const beforeChangedSource = await readRunIds();
                        await accept(sentTo(subscription, 'evt_run'));
                        expect(await readRunIds()).toHaveLength(beforeChangedSource.length + 1);
                        return;
                    }

                    const oldTime = new Date(Date.parse(timestamp) - maximumObservationAgeMs - 1).toISOString();
                    const oldDelivery = await deliver('evt_old', signingSecret, 'OTHER-123', oldTime);
                    expect(oldDelivery.statusCode, oldDelivery.body).toBe(202);
                    expect(webhookAnswers.at(-1)).not.toHaveProperty('filterRejectedTriggers');
                    expect(await readHistory()).toEqual([]);
                    const liveTrigger = await db.automationTrigger.findUniqueOrThrow({
                        where: { id: eventTriggerId },
                        select: {
                            revision: true, enabled: true, definitionEnvelope: true,
                            observationTransport: true, webhookEndpointId: true, observationStartsAt: true,
                        },
                    });
                    const { revision } = liveTrigger;
                    const rejection = [{ automationId: savedAutomationId, triggerId: eventTriggerId, triggerRevision: revision }];
                    const expectRejectedAnswer = (filterRuleIndex: number) => expect(webhookAnswers.at(-1)).toEqual({
                        ok: true, occurrenceId: expect.any(String), signedAt: expect.any(Number),
                        workflowTriggers: [], filterRejectedTriggers: [{ ...rejection[0], filterRuleIndex }],
                        triggerOccurrences: [{ triggerId: eventTriggerId, occurrenceKey: expect.any(String) }],
                    });
                    const signedDelivery = makeDelivery('evt_filtered', signingSecret, 'ENG-777', timestamp, 'filtered-rental-position');
                    for (const delivery of [1, 2]) {
                        const accepted = await app.inject(signedDelivery);
                        expect(accepted.statusCode, `${delivery}: ${accepted.body}`).toBe(202);
                        expectRejectedAnswer(1);
                    }
                    if (!liveTrigger.webhookEndpointId) throw new Error('Expected the filtered webhook endpoint');
                    await expect.soft(db.pluginWebhookEndpoint.findUniqueOrThrow({
                        where: { id: liveTrigger.webhookEndpointId }, select: { routingPolicy: true },
                    })).resolves.toHaveProperty('routingPolicy.sep3415ReplayCursor', 'filtered-rental-position');
                    await sweep();
                    expect([await readRuns(), attemptedProviders, readProviderCreations?.(), await db.hostedSandboxLease.count()])
                        .toEqual([[], [], 0, 0]);
                    expect(await readBrokerOperations()).toEqual(brokerOperations);
                    const receiptTimeHistory = await readHistory();
                    expect(receiptTimeHistory).toMatchObject([{ disposition: 'filter_rejected', reasonCode: 'filtered', filterRuleIndex: 1 }]);
                    await expect(db.automationTriggerDisposition.findMany({
                        where: { triggerId: eventTriggerId },
                        select: { missedIssueEvidenceEnvelope: true, runId: true },
                    })).resolves.toEqual([{ missedIssueEvidenceEnvelope: null, runId: null }]);

                    // The Broker has already selected the saved revision when Home changes or removes it.
                    for (const [eventId, data] of [
                        ['evt_changed_trigger', { revision: { increment: 1 } }],
                        ['evt_deleted_trigger', {
                            revision, deletedAt: new Date(), enabled: false, definitionEnvelope: null,
                            observationTransport: null, webhookEndpointId: null, observationStartsAt: null,
                        }],
                    ] as const) {
                        setBeforeWebhookAnswer(async () => {
                            await db.automationTrigger.update({ where: { id: eventTriggerId }, data });
                        });
                        expect((await deliver(eventId, signingSecret, 'OTHER-123')).statusCode).toBe(202);
                        setBeforeWebhookAnswer();
                        expectRejectedAnswer(0);
                        expect(await readHistory()).toEqual(receiptTimeHistory);
                        await db.automationTrigger.update({
                            where: { id: eventTriggerId }, data: { ...liveTrigger, deletedAt: null },
                        });
                    }

                    // The same event now passes the receipt-time filter and the Broker issues a rental proof.
                    restoreFirstClock();
                    restoreFirstClock = () => {};
                    const replay = await app.inject(signedDelivery);
                    expect(replay.statusCode, replay.body).toBe(202);
                    expect(webhookAnswers.at(-1)).toMatchObject({
                        workflowTriggers: [], rentalEvents: [{ occurrence: { trigger: rejection[0] } }],
                    });
                    expect((await readRuns()).map(run => run.state)).toEqual([]);
                    await sweep();
                    expect([await readRuns(), attemptedProviders, readProviderCreations?.(), await db.hostedSandboxLease.count()])
                        .toEqual([[], [], 0, 0]);
                    expect(await readWallet()).toEqual(walletBeforeDelivery);
                    expect(await readBrokerOperations()).toEqual(brokerOperations);
                    expect(await readHistory()).toEqual(receiptTimeHistory);

                    if (mode === 'event-overlap') {
                        const editOverlap = (previous: Pick<typeof saved, 'set'>, overlapPolicy: AutomationOverlapPolicyV1) =>
                            editEvent(previous, { overlapPolicy });
                        const readProof = (answer: unknown) => BrokerWebhookEventResultV1Schema.parse(answer).rentalEvents?.[0];

                        // Keep a real Broker answer in flight while the person saves a new choice.
                        let changed: Awaited<ReturnType<typeof editOverlap>> | undefined;
                        setBeforeWebhookAnswer(async () => {
                            setBeforeWebhookAnswer();
                            changed = await editOverlap(saved, 'skip_duplicate');
                        });
                        const old = await deliver('evt_old_permission');
                        expect(old.statusCode, old.body).toBe(202);
                        if (!changed) throw new Error('Expected the save before forwarding the old proof');
                        expect(await readRuns()).toEqual([]);
                        const oldProof = readProof(webhookAnswers.at(-1));
                        expect(oldProof?.occurrence.trigger.triggerRevision).toBe(revision);
                        expect((await store.database.query(`
                            SELECT withdrawn FROM broker_credential_binding
                            WHERE target #>> '{permission,permissionId}' = $1
                        `, [oldProof?.occurrence.permission.permissionId])).rows).toEqual([{ withdrawn: true }]);

                        const arrivals = ['evt_overlap_first', 'evt_overlap_second'];
                        const results = await Promise.all(arrivals.map(id => deliver(id)));
                        expect(results.map(result => result.statusCode)).toEqual([202, 202]);
                        const runs = await readRuns();
                        expect(runs.map(run => run.state)).toEqual(['queued']);
                        expect(oldProof?.occurrence.overlapPolicy).toBe('queue_all');
                        const proofs = webhookAnswers.slice(-2).map(readProof);
                        expect(proofs.map(proof => proof?.occurrence)).toMatchObject([
                            { overlapPolicy: 'skip_duplicate', trigger: { triggerRevision: changed.triggerRevision } },
                            { overlapPolicy: 'skip_duplicate', trigger: { triggerRevision: changed.triggerRevision } },
                        ]);
                        expect(proofs.map(proof => proof?.occurrence.permission.permissionId))
                            .not.toContain(oldProof?.occurrence.permission.permissionId);
                        const skippedHistory = (await readHistory()).filter(entry => entry.reasonCode === 'overlap_coalesced');
                        expect(skippedHistory).toMatchObject([{ disposition: 'no_matching_event' }]);
                        await expect(db.automationTriggerDisposition.findMany({
                            where: { triggerId: eventTriggerId, reasonCode: 'overlap_coalesced' }, select: { runId: true },
                        })).resolves.toEqual([{ runId: null }]);
                        expect(await readWallet()).toEqual(walletBeforeDelivery);
                        const run = runs[0]!;
                        const admittedProof = BrokerRentalEventProofV1Schema.parse(
                            (run.admittedPresetPlacement as { brokerRentalEvent?: unknown }).brokerRentalEvent);
                        const ids = deriveBrokerRentalEventIdsV1(admittedProof.occurrence);
                        expect(run.id).toBe(ids.runId);
                        runId = run.id;
                        managedId = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, ids.operationId, 1);
                        machineId = guestMachineId();
                        await sweep();
                        expect(readProviderCreations?.()).toBe(1);
                        expect(attemptedProviders).toEqual([provider.id, fallbackProvider.id]);
                        await expect(db.hostedSandboxLease.findMany({
                            where: { status: { not: 'failed' } }, select: { managedMachineId: true, status: true },
                        })).resolves.toEqual([{ managedMachineId: managedId, status: 'running' }]);

                        const registration = scheduledRegistration;
                        if (!registration) throw new Error('Expected the Restricted guest sign-in');
                        const firstStart = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => {
                            const claims = createAutomationClaimClient({ token: registration.token });
                            return runInstalledRestrictedWorkflowFirstStart({
                                serverId: configuration.activeServerId, homeId, accountId, machineId,
                                installationId: installation.installationId, managedEnrollment: { managedId, requestId: runId },
                                leaseDurationMs: 120_000, hostedDelegation: registration.installationBinding.delegation,
                                installationPublicFacts: installation,
                                loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(identity),
                                claimRun: claims.claimRun, heartbeatRun: claims.heartbeatRun, failRun: claims.failRun,
                                coordinate: async () => {
                                    const latest = await editOverlap(changed, 'keep_latest');
                                    expect((await deliver('evt_latest')).statusCode).toBe(202);
                                    expect(readProof(webhookAnswers.at(-1))?.occurrence.overlapPolicy).toBe('keep_latest');
                                    expect((await readRuns()).map(run => run.id)).toEqual(runs.map(run => run.id));

                                    const overlapHistory = (await readHistory()).filter(entry => entry.reasonCode === 'overlap_coalesced');
                                    expect(overlapHistory).toHaveLength(2);
                                    const queued = await editOverlap(latest, 'queue_all');
                                    // Re-sign the same events for delivery under the newly armed revision.
                                    for (const [index, id] of arrivals.entries()) {
                                        const result = await deliver(id);
                                        expect({ statusCode: result.statusCode, body: result.body })
                                            .toEqual({ statusCode: results[index]!.statusCode, body: results[index]!.body });
                                        expect(readProof(webhookAnswers.at(-1))?.occurrence)
                                            .toMatchObject({ overlapPolicy: 'queue_all', trigger: { triggerRevision: queued.triggerRevision } });
                                    }
                                    expect((await readRuns()).map(run => run.id)).toEqual(runs.map(run => run.id));
                                    expect((await readHistory()).filter(entry => entry.reasonCode === 'overlap_coalesced')).toEqual(overlapHistory);
                                    expect((await deliver('evt_queue')).statusCode).toBe(202);
                                    expect(readProof(webhookAnswers.at(-1))?.occurrence.overlapPolicy).toBe('queue_all');
                                    expect(await readRuns()).toHaveLength(2);
                                    expect(readProviderCreations?.()).toBe(1);
                                    return { state: 'succeeded' };
                                },
                            });
                        });
                        expect(firstStart).toEqual({ state: 'succeeded' });
                        return;
                    }

                    const editIssueFilter = (previous: Pick<typeof saved, 'set'>, issueId: string) =>
                        editEvent(previous, { filter: { v: 1, all: [{ field: '/data/issueId', op: 'eq', value: issueId }] } });
                    const rejectedBeforeEdit = await deliver('evt_filter_edit', signingSecret, 'ENG-888');
                    expect(rejectedBeforeEdit.statusCode, rejectedBeforeEdit.body).toBe(202);
                    expectRejectedAnswer(0);
                    const history = await readHistory();
                    expect(history).toHaveLength(2);
                    expect(history).toEqual(expect.arrayContaining(receiptTimeHistory));
                    expect(history).toEqual(expect.arrayContaining([0, 1].map(filterRuleIndex =>
                        expect.objectContaining({ disposition: 'filter_rejected', reasonCode: 'filtered', filterRuleIndex }))));

                    const updated = await editIssueFilter(saved, 'ENG-888');
                    // The same event is signed for a new delivery after the new permission was issued.
                    const replayAfterEdit = await deliver('evt_filter_edit', signingSecret, 'ENG-888');
                    expect(replayAfterEdit.statusCode, replayAfterEdit.body).toBe(202);
                    expect(webhookAnswers.at(-1)).toMatchObject({
                        workflowTriggers: [], rentalEvents: [{ occurrence: {
                            trigger: { automationId: savedAutomationId, triggerId: eventTriggerId, triggerRevision: updated.triggerRevision },
                        } }],
                    });
                    expect((await readRuns()).map(run => run.state)).toEqual([]);
                    await sweep();
                    expect([await db.hostedSandboxLease.count(), readProviderCreations?.()]).toEqual([0, 0]);
                    expect(await readWallet()).toEqual(walletBeforeDelivery);
                    expect(await readHistory()).toEqual(history);

                    const { webhookEndpointId } = await db.automationTrigger.findUniqueOrThrow({
                        where: { id: eventTriggerId }, select: { webhookEndpointId: true },
                    });
                    if (!webhookEndpointId) throw new Error('Expected the webhook endpoint');
                    const readReplayPosition = async () => (await db.pluginWebhookEndpoint.findUniqueOrThrow({
                        where: { id: webhookEndpointId }, select: { routingPolicy: true },
                    })).routingPolicy;
                    const previousPosition = await readReplayPosition();
                    const rentalDelivery = () => makeDelivery('evt_rental', signingSecret, 'ENG-888', timestamp, 'rental-position');
                    await db.$executeRaw`
                        CREATE TRIGGER reject_test_replay_position
                        BEFORE UPDATE OF "routingPolicy" ON "PluginWebhookEndpoint"
                        WHEN json_extract(NEW."routingPolicy", '$.sep3415ReplayCursor') = 'rental-position'
                        BEGIN SELECT RAISE(ABORT, 'replay position write failed'); END
                    `;
                    try {
                        const refused = await app.inject(rentalDelivery());
                        expect.soft(refused.statusCode, refused.body).toBe(503);
                        expect(await readReplayPosition()).toEqual(previousPosition);
                        expect.soft(await readRuns()).toEqual([]);
                        expect.soft(await readHistory()).toEqual(history);
                    } finally {
                        await db.$executeRaw`DROP TRIGGER reject_test_replay_position`;
                    }

                    const accepted = await app.inject(rentalDelivery());
                    expect(accepted.statusCode, accepted.body).toBe(202);
                    await expect.soft(readReplayPosition()).resolves.toHaveProperty('sep3415ReplayCursor', 'rental-position');
                    const [acceptedRun] = await readRuns();
                    if (!acceptedRun) throw new Error('Expected one accepted rental');
                    await shutdownDbClient();
                    await initDbSqlite();
                    const restartedIngress = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
                    enableSchemaValidation(restartedIngress);
                    registerPluginWebhookIngressRoute(restartedIngress, { env: process.env });
                    try {
                        await expect.soft(readReplayPosition()).resolves.toHaveProperty('sep3415ReplayCursor', 'rental-position');
                        const repeated = await restartedIngress.inject(
                            makeDelivery('evt_rental', signingSecret, 'ENG-888', timestamp, 'repeated-rental-position'));
                        expect(repeated.statusCode, repeated.body).toBe(202);
                        expect((await readRuns()).map(run => run.id)).toEqual([acceptedRun.id]);
                        await expect.soft(readReplayPosition()).resolves.toHaveProperty('sep3415ReplayCursor', 'repeated-rental-position');
                    } finally {
                        await restartedIngress.close();
                    }
                    const [run, ...otherRuns] = await readRuns();
                    expect(otherRuns).toEqual([]);
                    if (!run || !eventTriggerId) throw new Error('Expected the Run of the signed event');
                    expect(run).toMatchObject({ causeTriggerKind: 'pluginEvent', triggerId: eventTriggerId });
                    const proof = BrokerRentalEventProofV1Schema.parse(
                        (run.admittedPresetPlacement as { brokerRentalEvent?: unknown }).brokerRentalEvent);
                    const ids = deriveBrokerRentalEventIdsV1(proof.occurrence);
                    expect(run.id).toBe(ids.runId);
                    runId = run.id;
                    managedId = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, ids.operationId, 1);
                    machineId = guestMachineId();

                    // The Home's own word starts nothing: neither the stored reference nor a changed occurrence.
                    const stored = await db.automation.findUniqueOrThrow({ where: { id: savedAutomationId } });
                    const { brokerRental } = stored.armedWorkflowGrant as { brokerRental: { input: unknown } };
                    const submit = (job: object) => fetch(new URL(BROKER_JOBS_PATH_V1, origin), { method: 'POST', headers: {
                        'content-type': 'application/json', authorization: `Bearer ${process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}`,
                    }, body: JSON.stringify(job) });
                    const rentalRouting = { entryDigest: enrolledEntries[1]!.broker.entryDigest, managedId, holdId: randomUUID(),
                        lease: { id: randomUUID(), endsAt: proof.occurrence.verifiedAt + maxLeaseSeconds * 1_000 } };
                    const { permission } = proof.occurrence;
                    for (const job of [
                        { occurrence: proof.occurrence },
                        { occurrence: { ...proof.occurrence, eventId: 'another-event' }, signature: proof.signature },
                        { occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId, permission,
                            actionId: MANAGED_ACQUIRE_ACTION_ID_V1, scheduledFor: Date.now() } },
                    ]) {
                        expect((await submit({ ...job, input: brokerRental.input, rentalRouting })).status).toBe(403);
                    }
                    expect(readProviderCreations?.()).toBe(0);

                    await sweep();
                    expect(readProviderCreations?.()).toBe(1);
                    expect(attemptedProviders).toEqual([provider.id, fallbackProvider.id]);
                    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                        .toMatchObject({ provider: fallbackProvider.id, status: 'running' });
                    expect((await readRuns())[0]?.admittedPresetPlacement)
                        .toMatchObject({ brokerRentalEndsAt: proof.occurrence.verifiedAt + maxLeaseSeconds * 1_000 });

                    // The source repeats an event that started a Run before the person changed the filter.
                    const editAndReplay = async () => {
                        const edited = await editIssueFilter(updated, 'ENG-777');
                        const replay = await deliver('evt_rental', signingSecret, 'ENG-888');
                        expect(replay.statusCode, replay.body).toBe(202);
                        expect(webhookAnswers.at(-1)).toEqual({
                            ok: true, occurrenceId: expect.any(String), signedAt: expect.any(Number), workflowTriggers: [],
                            filterRejectedTriggers: [{ automationId: savedAutomationId, triggerId: eventTriggerId,
                                triggerRevision: edited.triggerRevision, filterRuleIndex: 0 }],
                            triggerOccurrences: [{ triggerId: eventTriggerId, occurrenceKey: expect.any(String) }],
                        });
                        expect((await readRuns()).map(existing => existing.id)).toEqual([runId]);
                        expect((await readHistory()).filter(entry => entry.disposition === 'filter_rejected')).toEqual(history);
                        return edited;
                    };

                    // The person ends the rule while the computer works on this Run.
                    const withdraw = async ({ expectedRevision, triggerRevision }: Awaited<ReturnType<typeof editAndReplay>>) => {
                        const off = await write('workflow.trigger.update', { automationId: savedAutomationId, triggerId: eventTriggerId,
                            expectedRevision, patch: { enabled: false } });
                        expect(off).not.toHaveProperty('postWriteFailure');
                        expect((await store.database.query(`
                            SELECT withdrawn FROM broker_credential_binding
                            WHERE target #>> '{permission,subject,trigger,triggerId}' = $1
                                AND target #>> '{permission,subject,trigger,triggerRevision}' = $2
                        `, [eventTriggerId, String(triggerRevision)])).rows).toEqual([{ withdrawn: true }]);
                        await deliver('evt_after_withdrawal', signingSecret, 'OTHER-123');
                        await deliver('evt_rental', signingSecret, 'ENG-888');
                        expect((await readHistory()).filter(entry => entry.disposition === 'filter_rejected')).toEqual(history);
                        await sweep();
                        expect(await readRuns()).toMatchObject([{ id: runId, state: 'claimed', errorCode: null }]);
                        expect(readProviderCreations?.()).toBe(1);
                    };

                    const registration = scheduledRegistration;
                    if (!registration) throw new Error('Expected the Restricted guest sign-in');
                    expect(registration.installationBinding.machineId).toBe(machineId);
                    let started: unknown;
                    const result = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => {
                        const claims = createAutomationClaimClient({ token: registration.token });
                        return runInstalledRestrictedWorkflowFirstStart({
                            serverId: configuration.activeServerId, homeId, accountId, machineId,
                            installationId: installation.installationId, managedEnrollment: { managedId, requestId: runId }, leaseDurationMs: 120_000,
                            hostedDelegation: registration.installationBinding.delegation, installationPublicFacts: installation,
                            loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(identity),
                            claimRun: claims.claimRun, heartbeatRun: claims.heartbeatRun, failRun: claims.failRun,
                            coordinate: async (_claim, start) => {
                                started = start.definition.workspace;
                                await withdraw(await editAndReplay());
                                return { state: 'succeeded' };
                            } });
                    });
                    expect({ started, result }).toMatchObject({ started: { directory: '/work' }, result: { state: 'succeeded' } });
                }
                if (signedEvent) {
                    await proveSignedEventStart();
                    return;
                }
                if (manual) {
                    await proveManualAppStart();
                    return;
                }
                const arm: PrivateProvisionBrokerArmV1 = { ...unsigned, accountSignature: base64(await signAccountMlDsa65(
                    createPrivateProvisionBrokerArmSigningInputV1(unsigned), signingSeed, randomBytes)) };
                if (scheduled) {
                    await prepareRentalSchedule();
                    const now = Date.now.bind(Date);
                    let offset = scheduledAt - now();
                    vi.useFakeTimers({ toFake: ['Date'] });
                    vi.setSystemTime(scheduledAt);
                    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + offset);
                    advanceFirstClock = at => {
                        vi.setSystemTime(at);
                        offset = at - now();
                        clock.mockImplementation(() => now() + offset);
                    };
                    restoreFirstClock = () => {
                        clock.mockRestore();
                        vi.useRealTimers();
                        restoreFirstClock = () => {};
                    };
                } else {
                    const stored = serializeAutomationStoredWorkflowDefinitionRecipeV2(recipe);
                    if (stored.kind !== 'available') throw new Error('Expected the stored definition');
                    await db.automation.create({ data: { id: automationId, accountId, name: content.name, enabled: true, templateVersion: 1,
                        templateCiphertext: stored.serialized, armedWorkflowGrant: { v: 1, homeId, accountId, automationId, templateVersion: 1,
                            armingGrantId, resources, issuerMode: 'private_provision_broker', brokerArm: arm, tokenEpoch: 0,
                            recipientBindingDigest: base64(randomBytes(32)) } } });
                }
                const endsAt = scheduledAt + maxLeaseSeconds * 1_000;
                const secondScheduledAt = scheduledAt + everyMs;
                const admitDueRun = async (scheduledFor: number) => {
                    const admitted = await inTx(tx => admitDueAutomationScheduleTriggerTx({ tx, triggerId, expectedRevision: 0,
                        expectedNextRunAt: new Date(scheduledFor), now: new Date() }));
                    expect(admitted).toMatchObject({ kind: 'admitted', run: { id: runId } });
                };
                if (scheduled) {
                    if (planLapsed) {
                        await db.account.update({ where: { id: accountId }, data: {
                            plan: 'pro', planSource: 'polar', planEndsAt: new Date(scheduledAt + 10 * 60_000), planRenews: false,
                        } });
                    }
                    await admitDueRun(scheduledAt);
                } else {
                    await db.automationRun.create({ data: { id: runId, accountId, linkedAccountId: accountId, automationId,
                        causeKind: 'trigger', scheduledAt: new Date(scheduledAt), dueAt: new Date(scheduledAt), triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1,
                        causeScheduledFor: new Date(scheduledAt), causeOccurredAt: new Date(scheduledAt),
                        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledAt } }),
                        originKind: 'automation', workflowCustodyState: 'pending', executionInputEnvelope: createCanonicalJsonSigningInput(recipe.workflow),
                        admittedPresetPlacement: { kind: 'hosted', homeId, presetId, templateVersion: 1 } } });
                }

                const job = { kind: 'hosted_runtime_controller_job' as const, homeId, requesterAccountId: accountId, requestId: runId, presetId,
                    privateProvision: { arm, scheduledFor: scheduledAt } };
                await inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId, kind: 'purchased', credits: 10_000, key: 'broker-setup-test-credit' }));
                const nativeResource = { sandboxId: 'exact-native-guest' };
                const receipt = await createPrivateProvisionBrokerReceipt({ arm, installation,
                    operation: { scheduledFor: scheduledAt, expiresAt: scheduledAt + maxLeaseSeconds * 1_000 },
                    material: { material, delegateSigningSeed: base64(delegateSigningSeed) }, nativeResult: { kind: 'bound', resource: {
                        contributionRef: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, value: nativeResource } } });
                if (!receipt) throw new Error('Expected the Broker to sign for the computer it made');
                if (!scheduled) {
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
                    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'worker-submit-token');
                    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
                        const body = JSON.parse(String(init.body));
                        if (url.pathname === BROKER_RENTAL_HOME_PATH_V1 && body.command === 'due' && body.managedIds.length === 0) {
                            return Response.json({ ok: true, result: { standingManagedIds: [] } });
                        }
                        if (body.operation === 'managed.provision') return Response.json(receipt);
                        await db.machine.updateMany({ where: { accountId }, data: { active: true, lastActiveAt: new Date() } });
                        return Response.json({ state: 'completed' });
                    });
                } else {
                    const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                    const refused = await app.inject({ method: 'POST', url: `/v3/automations/${automationId}/run-now`,
                        headers: { authorization: `Bearer ${token}` } });
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toMatchObject({ error: 'automation_rearm_required' });
                }
                if (scheduled) {
                    const occupied = await admitHostedPresetSandbox({ job: { ...job, requestId: randomUUID() } });
                    await db.managedMachinePreset.update({ where: { id: presetId }, data: { simultaneousMaximum: 1 } });
                    const waiting: unknown[] = [];
                    const blocked = startHostedPresetWorker({ serverRole: 'all', onError: error => waiting.push(error) });
                    try { await blocked.settled(); } finally { await blocked.stop(); }
                    expect(waiting).toMatchObject([{ code: 'preset_limit_reached' }]);
                    expect(attemptedProviders).toEqual([]);
                    expect(readProviderCreations?.()).toBe(0);
                    expect(await db.hostedSandboxLease.findMany({ where: { managedMachineId: {
                        in: [rentalManagedId(scheduledAt, 0), managedId],
                    } } })).toEqual([]);
                    await db.managedMachine.update({ where: { id: occupied.machine.id }, data: { allocation: 'confirmed-absent' } });
                }
                const workerErrors: unknown[] = [];
                const sweepRental = async () => {
                    const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error), now: () => new Date() });
                    try { await worker.settled(); } finally { await worker.stop(); }
                    expect(workerErrors).toEqual([]);
                };
                const runDueGuest = (slot: number, expectedCutoff: number, expectedProviderCreations: number) =>
                    runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                    const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error), now: () => new Date(),
                        provisionSandbox: async () => { throw new Error('Only the Broker makes this computer'); } });
                    try { await worker.settled(); } finally { await worker.stop(); }
                    expect(workerErrors.map(error => error instanceof Error ? error.stack : error)).toEqual([]);
                    if (scheduled) {
                        expect(readProviderCreations?.()).toBe(expectedProviderCreations);
                        expect(attemptedProviders).toEqual(Array.from({ length: expectedProviderCreations },
                            () => [provider.id, fallbackProvider.id]).flat());
                        const failedId = rentalManagedId(slot, 0);
                        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: failedId } }))
                            .toMatchObject({ provider: provider.id, status: 'failed' });
                        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: failedId } }))
                            .toMatchObject({ allocation: 'confirmed-absent', enrolledMachineId: null });
                        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                            .toMatchObject({ provider: fallbackProvider.id, status: 'running' });
                        const run = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                        expect(run.admittedPresetPlacement).toMatchObject({ brokerRentalEndsAt: expectedCutoff });
                        if (slot === scheduledAt && mode !== 'schedule-delete' && !spendingSkip && !finiteFundingStop) {
                            const firstHold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
                            const firstDeadline = firstHold.expiresAt.getTime();
                            expect(firstDeadline).toBeLessThan(expectedCutoff);
                            advanceFirstClock(firstDeadline - 15 * 60_000);
                            const beforeRenewal = Date.now();
                            await sweepRental();
                            const afterRenewal = Date.now();
                            const renewed = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
                            const renewedDeadline = renewed.expiresAt.getTime();
                            expect(renewedDeadline).toBeGreaterThan(firstDeadline);
                            expect(renewedDeadline).toBeLessThanOrEqual(expectedCutoff);
                            expect(readNativeTtl(managedId)).toBeGreaterThanOrEqual(Math.ceil((renewedDeadline - afterRenewal) / 1000));
                            expect(readNativeTtl(managedId)).toBeLessThanOrEqual(Math.ceil((renewedDeadline - beforeRenewal) / 1000));
                            advanceFirstClock(firstDeadline + 1);
                            await sweepRental();
                            expect(readNativeState(managedId)).toBe('ready');
                        }
                    } else {
                        vi.unstubAllGlobals();
                        const enrollment = await inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId, nativeResource,
                            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(identity.privateKey, 'base64url')), privateProvision: { arm, scheduledFor: scheduledAt, receipt } }));
                        if (!enrollment.nativeRegistration || enrollment.nativeRegistrationIntentRevision === undefined) {
                            throw new Error('Expected Home enrollment from the due worker');
                        }
                        await registerGuest(enrollment.nativeRegistration, enrollment.nativeRegistrationIntentRevision);
                        if (enrollment.nativeRegistration.kind === 'hosted') scheduledRegistration = enrollment.nativeRegistration;
                    }
                    const nativeRegistration = scheduledRegistration;
                    if (!nativeRegistration) throw new Error('Expected the Restricted guest sign-in');
                    expect(nativeRegistration.installationBinding.machineId).toBe(machineId);
                    const claims = createAutomationClaimClient({ token: nativeRegistration.token });
                    if (spendingSkip) {
                        const claim = await claims.claimRun({ machineId, scope: 'workflow', leaseDurationMs: 120_000 });
                        expect(claim.run).toMatchObject({ id: runId });
                        if (!claim.run) throw new Error('Expected the scheduled Run claim');
                        const period = resolveWorkSpendingLimitPeriodV1(spendingLimit, Date.now());
                        if (!period) throw new Error('Expected the monthly spending limit period');
                        const rentalWorker = startHostedPresetWorker({
                            serverRole: 'all', onError: error => workerErrors.push(error), now: () => new Date(),
                        });
                        try {
                            await rentalWorker.settled();
                            expect(readNativeState(managedId)).toBe('ready');
                            expect(Date.now()).toBeLessThan(expectedCutoff);
                            await claims.failRun({
                                protocol: claim.protocol, runId, machineId, attempt: claim.run.attempt,
                                accountCurrentness: claim.accountCurrentness, terminalState: 'skipped',
                                errorCode: WORK_SPENDING_LIMIT_REACHED_V1, errorDetailEnvelope: null,
                                spendingLimitPausedUntil: period.endMs,
                            });
                            await rentalWorker.settled();
                            expect(workerErrors).toEqual([]);
                            expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
                                state: 'skipped', startedAt: null, errorCode: WORK_SPENDING_LIMIT_REACHED_V1,
                            });
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                                .toMatchObject({ status: 'hibernated' });
                            expect(['archiving', 'archived']).toContain(readNativeState(managedId));
                        } finally {
                            await rentalWorker.stop();
                        }
                        return;
                    }
                    await exercise({
                        accountId, contentRoot: rotatedRoot,
                        run: async () => {
                            let directory: unknown;
                            let accounts: unknown;
                            const result = await runInstalledRestrictedWorkflowFirstStart({ serverId: configuration.activeServerId, homeId, accountId, machineId,
                                installationId: installation.installationId, managedEnrollment: { managedId, requestId: runId }, leaseDurationMs: 120_000,
                                hostedDelegation: nativeRegistration.installationBinding.delegation, installationPublicFacts: installation,
                                loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(identity),
                                claimRun: claims.claimRun, heartbeatRun: claims.heartbeatRun, failRun: claims.failRun,
                                coordinate: async (_claim, start) => {
                                    directory = start.definition.workspace;
                                    accounts = start.signIns?.accounts;
                                    if (finiteFundingStop) {
                                        const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
                                        const first = await readHold();
                                        const fundedUntil = first.expiresAt.getTime();
                                        expect(fundedUntil).toBeLessThan(expectedCutoff);
                                        const hoursExhausted = absenceAfterLostPause || mode === 'schedule-hours' || mode === 'schedule-hours-absent'
                                            || mode === 'schedule-absent-after-failure';
                                        const absenceFirst = mode === 'schedule-absent-first';
                                        const refusalCode = planLapsed ? 'plan_lapsed' : hoursExhausted ? 'insufficient_credits' : 'spend_limit_reached';
                                        const expectedRunCode = absenceFirst ? WORKFLOW_RUN_MACHINE_ENDED_V1
                                            : hoursExhausted ? WORKFLOW_RUN_MACHINE_HOURS_USED_V1 : refusalCode;
                                        if (!absenceFirst) {
                                            advanceFirstClock(fundedUntil - 15 * 60_000);
                                            if (hoursExhausted) {
                                                vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'nobody' }));
                                                await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                                                    accountId, kind: 'refund', credits: -10_000, key: 'broker-scheduled-funding-refund',
                                                }));
                                            } else if (planLapsed) {
                                                await expect(inTx(tx => extendHostedSandboxLeaseInTx(tx, {
                                                    managedMachineId: managedId, now: new Date(),
                                                }))).rejects.toMatchObject({ code: refusalCode });
                                            } else {
                                                vi.stubEnv('HAPPIER_COMPUTE_DAILY_SPEND_USD', '0');
                                            }
                                            await sweepRental();
                                            const renewing = await readHold();
                                            expect(renewing).toMatchObject({ status: 'running', expiresAt: first.expiresAt });
                                            if (!planLapsed) {
                                                expect(renewing.resource).toMatchObject({ renewalRefusal: { code: refusalCode, heldUntil: fundedUntil } });
                                            }
                                            expect(readNativeState(managedId)).toBe('ready');
                                        }
                                        if (mode === 'schedule-absent-after-failure') {
                                            await inTx(async tx => {
                                                const { state } = await tx.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { state: true } });
                                                if (state !== 'claimed' && state !== 'running') throw new Error(`Unexpected Run state ${state}`);
                                                const ended = await failAutomationRunWithoutContentInTx({ tx, accountId, runId,
                                                    previousState: state, where: { claimedByMachineId: machineId }, errorCode: 'command_failed',
                                                    settleWorkflowCustody: true, now: new Date() });
                                                expect(ended.changed).toBe(true);
                                            });
                                        }
                                        advanceFirstClock(fundedUntil + 1_000);
                                        if (finiteAbsence) {
                                            let pausedAt: number | undefined;
                                            const reconcileOnce = async () => {
                                                const errors: unknown[] = [];
                                                const now = new Date();
                                                await sweepHomeBrokerRentalLeases({
                                                    homeId, now, hearingSince: now.getTime(), retryDelayMs: 1_000,
                                                    signal: new AbortController().signal, scope: { runIds: [runId], machineIds: [machineId] },
                                                    onError: error => errors.push(error), onSlotFreed: () => {},
                                                    readRunEnds: readBrokerComputersOfEndedRuns,
                                                });
                                                return errors;
                                            };
                                            if (absenceAfterLostPause) {
                                                cutRenewal = 'reply';
                                                expect(await reconcileOnce()).toEqual([expect.objectContaining({ code: 'broker_operation_outcome_uncertain' })]);
                                                expect(cutRenewal).toBeUndefined();
                                                expect(readNativeState(managedId)).toBe('archived');
                                                pausedAt = await readScheduledPause?.(managedId);
                                                expect(pausedAt).toBeGreaterThan(fundedUntil);
                                                expect((await readHold()).status).toBe('running');
                                                expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } }))
                                                    .toMatchObject({ state: expect.stringMatching(/^(claimed|running)$/), errorCode: null });
                                                advanceFirstClock(expectedCutoff + 60_000);
                                            }
                                            if (!removeScheduledComputer) throw new Error('Expected the scheduled provider');
                                            removeScheduledComputer(managedId);
                                            if (absenceAfterLostPause) expect(await reconcileOnce()).toEqual([]);
                                            else await sweepRental();
                                            const ended = await readHold();
                                            const persisted = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
                                            expect(persisted).toMatchObject({ allocation: 'confirmed-absent' });
                                            expect(ended.status).toBe('settled');
                                            expect(ended.endedAt!.getTime()).toBeGreaterThan(fundedUntil);
                                            if (pausedAt !== undefined) expect(ended.endedAt).toEqual(new Date(pausedAt));
                                            expect(ended.endedAt!.getTime()).toBeLessThanOrEqual(Date.now());
                                            const readDebit = () => db.sandboxCreditEntry.findMany({
                                                where: { key: { startsWith: `sandbox:customer-debit:${first.id}:${first.fenceToken}` } },
                                                orderBy: { key: 'asc' },
                                            });
                                            const debit = await readDebit();
                                            expect(debit.reduce((sum, entry) => sum - entry.credits, 0)).toBe(first.reservedCredits);
                                            const code = mode === 'schedule-absent-after-failure' ? 'command_failed' : expectedRunCode;
                                            const readRun = () => db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                                            expect(await readRun()).toMatchObject({ errorCode: code });
                                            if (absenceFirst) {
                                                vi.stubEnv('HAPPIER_COMPUTE_DAILY_SPEND_USD', '0');
                                                await expect(inTx(tx => extendHostedSandboxLeaseInTx(tx, {
                                                    managedMachineId: managedId, now: new Date(),
                                                }))).rejects.toMatchObject({ code: 'lease_unavailable' });
                                            }
                                            await sweepRental();
                                            expect(await readHold()).toEqual(ended);
                                            expect(await readDebit()).toEqual(debit);
                                            expect(await readRun()).toMatchObject({ errorCode: code });
                                            return { state: 'succeeded' };
                                        }
                                        await sweepRental();
                                        await sweepRental();
                                        expect(['archiving', 'archived']).toContain(readNativeState(managedId));
                                        expect(await readHold()).toMatchObject({ status: 'hibernated' });
                                        if (planLapsed) {
                                            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                                            const view = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                                                headers: { authorization: `Bearer ${token}` },
                                                payload: { operation: 'summaries', request: { runIds: [runId] },
                                                    pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } });
                                            expect(view.statusCode, view.body).toBe(200);
                                            expect(view.json()).toMatchObject({ runs: [{ id: runId, errorCode: expectedRunCode }] });
                                        }
                                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
                                            errorCode: expectedRunCode,
                                        });
                                        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).toMatchObject({
                                            desired: 'stop',
                                            admittedInput: { refusedStart: { errorCode: refusalCode } },
                                        });
                                    } else if (scheduled && slot === scheduledAt) {
                                        // This fixture stops at the coordinator. End its claim through the Home's
                                        // terminal owner so the next slot uses the ordinary one-open-Run schedule.
                                        const stopped: string[] = [];
                                        const unsubscribe = subscribeHostedPresetWake(hint => {
                                            if (hint?.kind === 'run-stopped') stopped.push(hint.runId);
                                        });
                                        try {
                                            const finished = await inTx(async tx => {
                                                const { state } = await tx.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { state: true } });
                                                if (state !== 'claimed' && state !== 'running') throw new Error(`Unexpected claimed Run state ${state}`);
                                                return await failAutomationRunWithoutContentInTx({ tx, accountId, runId,
                                                    previousState: state, where: { claimedByMachineId: machineId }, errorCode: 'machine_offline',
                                                    settleWorkflowCustody: true, now: new Date() });
                                            });
                                            expect(finished.changed).toBe(true);
                                            expect(stopped).toContain(runId);
                                        } finally {
                                            unsubscribe();
                                        }
                                    }
                                    return { state: 'succeeded' };
                                } });
                            return { directory, result, ...(accounts ? { accounts } : {}) };
                        },
                    });
                });
                await runDueGuest(scheduledAt, endsAt, 1);
                if (spendingSkip || finiteFundingStop) return;
                if (pressScheduledDelete) {
                    expect(Date.now()).toBeLessThan(endsAt);
                    const deleted = await pressScheduledDelete();
                    expect(deleted, JSON.stringify(deleted)).toMatchObject({ ok: true });
                    expect(readNativeState(managedId)).toBeUndefined();
                    await sweepRental();
                    const readHold = () => db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
                    const settled = await readHold();
                    expect(settled.status).toBe('settled');
                    advanceFirstClock(endsAt + 1);
                    await sweepRental();
                    expect(await readHold()).toEqual(settled);
                    expect(readNativeState(managedId)).toBeUndefined();
                    restoreFirstClock();
                    return;
                }
                if (scheduled) {
                    await sweepRental();
                    await sweepRental();
                    expect(readNativeState(managedId)).toBe('archived');
                    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                        .toMatchObject({ status: 'hibernated' });
                }
                restoreFirstClock();
                if (scheduled) {
                    const realNow = Date.now.bind(Date);
                    const clockOffset = endsAt + 1 - realNow();
                    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
                    const expiry = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error),
                        now: () => new Date(Date.now()) });
                    try {
                        await expiry.settled();
                        // Boat confirms stop asynchronously. Retry from the same existing lifecycle wake.
                        expiry.wake();
                        await expiry.settled();
                    } finally {
                        await expiry.stop();
                        clock.mockRestore();
                    }
                    expect((await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })).allocation).toBe('confirmed-absent');
                    expect((await db.machine.findUniqueOrThrow({ where: { id: machineId } })).active).toBe(false);
                    expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).status).toBe('settled');
                    expect(workerErrors).toEqual([]);

                    const first = { runId, machineId, managedId };
                    runId = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: armingGrantId }, secondScheduledAt).runId;
                    managedId = rentalManagedId(secondScheduledAt, 1);
                    scheduledRegistration = undefined;
                    await withConfiguredDaemonTestHome({ prefix: 'happier-broker-second-guest-' }, async () => {
                        identity = await readOrCreateInstallationIdentity();
                        installation = await guestInstallation();
                        machineId = guestMachineId();
                        expect(runId).not.toBe(first.runId);
                        expect(managedId).not.toBe(first.managedId);
                        expect(machineId).not.toBe(first.machineId);
                        vi.useFakeTimers({ toFake: ['Date'] });
                        vi.setSystemTime(secondScheduledAt);
                        const secondClockOffset = secondScheduledAt - realNow();
                        const secondClock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + secondClockOffset);
                        try {
                            await admitDueRun(secondScheduledAt);
                            await runDueGuest(secondScheduledAt, endsAt + everyMs, 2);
                            const hold = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } });
                            const paidEnd = hold.expiresAt.getTime();
                            // The payer loses their remaining allowance and their unused purchased time is refunded.
                            vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'nobody' }));
                            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                                accountId, kind: 'refund', credits: -10_000, key: 'broker-setup-test-refund',
                            }));
                            const advance = (at: number) => {
                                vi.setSystemTime(at);
                                const offset = at - realNow();
                                secondClock.mockImplementation(() => realNow() + offset);
                            };
                            advance(paidEnd - 15 * 60_000);
                            expect(await inTx(tx => areHostedSandboxHoursUsedUpInTx(tx, { managedMachineId: managedId, now: new Date() })))
                                .toBe(true);
                            await sweepRental();
                            expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } })).expiresAt)
                                .toEqual(hold.expiresAt);
                            expect(readNativeState(managedId)).toBe('ready');
                            advance(paidEnd + 1);
                            await sweepRental();
                            await sweepRental();
                            expect(readNativeState(managedId)).toBe('archived');
                            expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: managedId } }))
                                .toMatchObject({ status: 'hibernated' });
                        } finally {
                            secondClock.mockRestore();
                            vi.useRealTimers();
                        }
                    });
                }
            } finally {
                vi.unstubAllGlobals();
                vi.unstubAllEnvs();
                recoverySecret.fill(0);
                signingSeed.fill(0);
                delegateSigningSeed.fill(0);
                try {
                    for (const close of closeBroker.reverse()) await close();
                } finally {
                    await app.close();
                    await harness.close();
                }
            }
        });
    }

    it('takes its due Run from the Home and reads the start the Broker sealed for it', async () => {
        await onBrokerGuest(async guest => {
            expect(await guest.run()).toEqual({ directory: { directory: '/work' }, result: { state: 'succeeded' } });
        });
    }, 120_000);

    it('lets a second App finish the first App’s paid Start with the real guest reader', async () => {
        await onBrokerGuest(async () => {}, [], 'manual');
    }, 120_000);

    it.each(['e2ee', 'plain'] as const)('finishes starting a registered %s computer from a Home-owned provider in a second App after the sign-in expires', async accountMode => {
        await onBrokerGuest(async () => {}, [], 'manual-start-interrupted', accountMode);
    }, 120_000);

    it.each(['manual-pending-deadline', 'manual-pending-unused'] as const)('parks a rental before enrollment when its retention ends (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it('reconciles a lost pause reply after the original hold expires', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-pending-pause-reply');
    }, 120_000);

    it('releases the expired hold when a parked rental Wake was interrupted before signing', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-wake-interrupted');
    }, 120_000);

    it.skipIf(process.env.HAPPIER_TEST_BROKER_SSH !== '1')('restarts its rented daemon through signed Home-to-Broker SSH, including after a cut', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-ssh-restart');
    }, 420_000);

    it('renews a manual rental Run up to its own signed cutoff and deletes the computer there', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-long');
    }, 120_000);

    it('retires the creation when the last provider refuses the rental', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-provider-refusal');
    });

    it('signs immediate deletion when Cancel finds an already bound rental', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-cancel-bound');
    });

    it('bills to the recorded stop when a lost pause reply is followed by deletion', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-early-lost-pause');
    }, 120_000);

    it.each(['schedule-hours', 'schedule-spend'] as const)(
        'reports the funding refusal when a finite scheduled rental stops (%s)', async mode => {
            await onBrokerGuest(async guest => { await guest.run(); }, [], mode);
        }, 120_000,
    );

    it('reports plan lapse on the Run after the paid rental stops', async () => {
        await onBrokerGuest(async guest => { await guest.run(); }, [], 'schedule-plan-lapsed');
    }, 120_000);

    it.each(['schedule-hours-absent', 'schedule-hours-absent-after-lost-pause', 'schedule-spend-absent', 'schedule-absent-first', 'schedule-absent-after-failure'] as const)(
        'settles a provider-confirmed absence with the right Run reason (%s)', async mode => {
            await onBrokerGuest(async guest => { await guest.run(); }, [], mode);
        }, 120_000,
    );

    it('ends a rental from the Broker when the restored Home has no lease for it', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-restored-home');
    }, 120_000);

    it('pauses a finished manual rental Run and displays its signed deletion date until cleanup', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-early');
    }, 120_000);

    it.each(['manual-review-wake-reply', 'manual-review-stale-stop', 'manual-review-start-reply'] as const)('independent rental review (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it.each(['manual-stop-lost-wake', 'manual-deadline-lost-wake'] as const)('settles a lost Wake after a newer control (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it.each(['manual-delete-lost-wake', 'manual-delete-lost-wake-usable'] as const)('settles the confirmed Wake interval when Delete follows a lost reply (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it('counts the recovered, never enrolled First Start on the first observation of absence', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-recovered-start-absent');
    }, 120_000);

    it.each(['manual-wake-provider-reply-lost', 'manual-wake-provider-unapplied'] as const)(
        'releases an unconfirmed Wake without charging an interval (%s)', async mode => {
            await onBrokerGuest(async () => {}, [], mode);
        }, 120_000,
    );

    it.each(['manual-repeat-wake-cut', 'manual-repeat-wake-delivered', 'manual-repeat-wake-absent'] as const)(
        'settles one original Wake interval across two presses (%s)', async mode => {
            await onBrokerGuest(async () => {}, [], mode);
        }, 120_000,
    );

    it('cancels the unanswered first Start after the Broker parks it at expiry', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-unanswered-start');
    }, 120_000);

    it('measures operator spend when an unanswered first Start and Pause are followed by absence', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-unanswered-start-and-pause');
    }, 120_000);

    it('settles a Wake with a lost reply after the paid cutoff without showing it as running', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-expired-wake-reply');
    }, 120_000);

    it('parks and releases a Wake the provider confirms after the paid cutoff', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-late-wake-confirmation');
    }, 120_000);

    it.each(['manual-review-fallback', 'manual-review-provider-archived-get'] as const)('independent rental boundary (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it('independent rental review releases a lost finite Start hold at the provider pause', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-lost');
    }, 120_000);

    it.each(['manual-wake-absent', 'manual-wake-unconfirmed'] as const)('reports a signed App Wake immediately (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it.each([
        ['manual-gone-running', 'plain'], ['manual-gone-parked', 'plain'], ['manual-gone-running', 'e2ee'], ['manual-gone-parked', 'e2ee'],
    ] as const)('settles a rental once when its computer is gone at the end (%s, %s)', async (mode, accountMode) => {
        await onBrokerGuest(async () => {}, [], mode, accountMode);
    }, 120_000);

    it('holds a rental message from an unattended client and signs one Wake from the App Send', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-input-wake');
    }, 120_000);

    it('stops, wakes and deletes an ordinary rental from the App and shows its Broker retention', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-ordinary');
    }, 120_000);

    it.each(['manual-chosen-stop', 'manual-idle-stop'] as const)('uses the ordinary retention choice before renewal (%s)', async mode => {
        await onBrokerGuest(async () => {}, [], mode);
    }, 120_000);

    it('delivers a funded renewal past the old end once and pauses when the hours run out', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-renew');
    }, 120_000);

    it.each(['manual-delete', 'schedule-delete', 'manual-delete-absent', 'manual-delete-absent-lost-reply'] as const)(
        'deletes a %s Run from the App before its signed end and settles once', async mode => {
            await onBrokerGuest(async () => {}, [], mode);
        }, 120_000);

    it('starts on newly reviewed provider terms while the old rental renews, stops and wakes on its signed digest', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-terms');
    }, 120_000);

    it('delivers the pending signer change before the first manual rental signed with the new key', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-signer-restored');
    }, 120_000);

    it('returns the signer delivery refusal without a hold when the first manual rental cannot send the change', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-signer-cut');
    }, 120_000);

    it('releases the hold when the Broker refuses before ordering a rental', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-refused');
    }, 120_000);

    it('authors a Broker interval in the App, then takes two due Runs and retains both cutoffs', async () => {
        await onBrokerGuest(async guest => {
            expect(await guest.run()).toEqual({ directory: { directory: '/work' }, result: { state: 'succeeded' } });
        }, [], 'schedule');
    }, 120_000);

    it('records a signed filter rejection once and starts one computer for a matching event', async () => {
        await onBrokerGuest(async () => {}, [], 'event');
    }, 120_000);

    it('rearms overlap edits and settles concurrent rented events with the ordinary overlap policy', async () => {
        await onBrokerGuest(async () => {}, [], 'event-overlap');
    }, 120_000);

    it('keeps one decision for a provider event when its trigger moves between the own and a rented computer', async () => {
        await onBrokerGuest(async () => {}, [], 'event-moved');
    }, 120_000);

    it('ends the Restricted computer rented for a scheduled Run after a signed spending skip', async () => {
        await onBrokerGuest(async () => {}, [], 'schedule-spending-skip');
    }, 120_000);

    it('hands over the accounts the signed start names, as the person allows them when the Run is due', async () => {
        const account = (accountId: string) => ({ service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId });
        const [work, renewed, withdrawn, neverAllowed, signedOut, unreadable, unnamed] = ['work', 'renewed', 'withdrawn', 'never-allowed', 'signed-out', 'unreadable', 'unnamed'].map(account);
        await onBrokerGuest(async guest => {
            const { accountId, contentRoot } = guest;
            const signIn = async (ref: typeof work, expectedCredentialRevision: string | null) => {
                const written = await mutateQualifiedConnectedServiceCredential({ accountId, ref, expectedCredentialRevision,
                    ...(expectedCredentialRevision ? { expectedConfigurationRevision: null } : {}),
                    authenticationModeId: 'api-key', content: sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'e2ee',
                        kind: 'credential', payload: { v: 1, values: { apiKey: 'made-up-key-only-the-person-can-open' } }, randomBytes,
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }),
                        material: { type: 'contentRoot', contentRoot: new Uint8Array(contentRoot) } }),
                    metadata: { kind: 'token', scopes: [], displayName: `My ${ref.accountId}` } });
                if (written.status !== 'written') throw new Error(`Expected the sign-in: ${written.status}`);
                return written.credentialRevision;
            };
            const copy = (ref: typeof work, credentialRevision: string, key: string) => ({
                accountId, displayName: 'Cursor', kind: 'token' as const, homeCloudCredentialConsentByOwner: true as const,
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                storedContent: { t: 'plain' as const, v: {
                    v: 3 as const, name: 'Cursor', kind: 'token' as const, source: { kind: 'qualified-connected-account' as const, ref },
                    hostedWorkerConsents: [{ service: 'always_on' as const, purpose: 'cloud_session' as const }],
                    cloudSessionCredential: { credentialRevision, values: { apiKey: key } },
                } },
            });
            const allow = async (ref: typeof work, credentialRevision: string, key: string) => {
                const allowed = await inTx(tx => createSavedSecretResourceInTx(tx, {
                    ...copy(ref, credentialRevision, key), resourceId: randomUUID(), encryptionMode: 'plain',
                }));
                if (!allowed.ok) throw new Error(`Expected the Allow: ${allowed.error}`);
                return allowed.value.resourceId;
            };
            const workRevision = await signIn(work, null);
            await allow(work, workRevision, 'made-up-work-key');
            const before = await signIn(renewed, null);
            const permissionId = await allow(renewed, before, 'made-up-old-key');
            const renewedRevision = await signIn(renewed, before);
            const { resources } = await inReadSnapshot(tx => listHostedCredentialResourcesInTx(tx, {
                ref: renewed, purpose: 'cloud_session', requesterAccountId: accountId,
            }));
            expect(resources).toEqual([expect.objectContaining({ resourceId: permissionId, source: 'qualified_connected_account' })]);
            const [permission] = resources;
            if (!permission) throw new Error('Expected the retained Cursor Cloud permission');
            const refreshed = await inTx(tx => updateSavedSecretResourceInTx(tx, {
                ...copy(renewed, renewedRevision, 'made-up-new-key'), resourceId: permission.resourceId,
                expectedRevision: permission.revision, toMode: 'plain',
            }));
            expect(refreshed).toMatchObject({ ok: true });
            await allow(withdrawn, await signIn(withdrawn, null), 'made-up-withdrawn-key');
            await inTx(tx => withdrawHomeCloudCredentialCopiesInTx(tx, { ownerAccountId: accountId, ref: withdrawn }));
            await signIn(neverAllowed, null);
            // The provider refused this one since; the other can't be read any more. Allowing them again would change nothing.
            const signedOutRevision = await signIn(signedOut, null);
            await allow(signedOut, signedOutRevision, 'made-up-refused-key');
            expect(await mutateQualifiedConnectedServiceCredentialHealth({ accountId, ref: signedOut, expectedCredentialRevision: signedOutRevision,
                expectedConfigurationRevision: null, health: { v: 1, status: 'needs_reauth', reconnectRequired: true } })).toMatchObject({ status: 'written' });
            await allow(unreadable, await signIn(unreadable, null), 'made-up-unreadable-key');
            await db.serviceAccountToken.updateMany({ where: { accountId, connectedAccountId: unreadable.accountId }, data: { metadata: {} } });
            await allow(unnamed, await signIn(unnamed, null), 'made-up-unnamed-key');

            const lent = (ref: typeof work, credentialRevision: string, apiKey: string) => ({ account: ref, content: {
                kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision, payload: { v: 1, values: { apiKey } } } });
            const refused = (ref: typeof work) => ({ account: ref, content: { refusal: 'hosted_worker_use_not_allowed', label: `My ${ref.accountId}` } });
            expect(await guest.run()).toEqual({ directory: { directory: '/work' }, result: { state: 'succeeded' }, accounts: [
                lent(work, workRevision, 'made-up-work-key'), lent(renewed, renewedRevision, 'made-up-new-key'),
                refused(withdrawn), refused(neverAllowed),
                { account: signedOut, content: { refusal: 'connected_service_credential_reconnect_required', label: 'My signed-out' } },
                { account: unreadable, content: { refusal: 'connected_service_credential_reconnect_required' } }] });

            // Another Run of the same person is not the one this computer holds.
            const run = await db.automationRun.findFirstOrThrow({ where: { accountId },
                select: { id: true, assignments: { select: { restrictedRunGrant: true } } } });
            const grant = HostedRestrictedRunDeliveryV2Schema.parse(run.assignments[0]?.restrictedRunGrant);
            expect(await sealHeldRunSignIns(grant)).toEqual(expect.any(String));
            expect(await sealHeldRunSignIns({ ...grant, runId: randomUUID() })).toBeUndefined();
            await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
            expect(await sealHeldRunSignIns(grant)).toBeUndefined();
        }, [work, renewed, withdrawn, neverAllowed, signedOut, unreadable]);
    }, 120_000);
    it('recovers the lost first Start reply when another App opens and keeps the files after expiry', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-lost-computer');
    }, 120_000);

    it('records operator use for a recovered Start whose computer disappears before enrollment', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-recovered-start-gone');
    }, 120_000);

    it('settles two Wake intervals after interrupted responses', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-two-paid-wakes');
    }, 120_000);

    it('stops and deletes a canceled computer whose first Start reply was lost', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-lost-computer-canceled');
    }, 120_000);

    it('joins a keyed Workflow Run now after the Broker Start reply is lost', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-lost', 'e2ee', 'refused-start');
    }, 120_000);

    it('keeps one paid Workflow computer when Run now is repeated before enrollment', async () => {
        await onBrokerGuest(async () => {}, [], 'manual', 'e2ee', true);
    });

    it('returns the original provider refusal when a keyed Workflow Run now is repeated', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-provider-refusal', 'e2ee', true);
    }, 120_000);

    it('ends a manual Workflow rental after definitive Start refusal', async () => {
        await onBrokerGuest(async () => {}, [], 'manual', 'e2ee', 'refused-start');
    }, 120_000);

    it('recovers the lost first Start reply and preserves storage on the first sweep after expiry', async () => {
        await onBrokerGuest(async () => {}, [], 'manual-lost-computer-expired');
    }, 120_000);

});
