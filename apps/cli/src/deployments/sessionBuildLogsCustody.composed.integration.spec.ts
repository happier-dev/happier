import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions';
import { parseExternalActionResponseEnvelopeV1, readExternalActionResponseExecutionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readAuthorizationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { MACHINE_SERVICE_LOGS_READ_ACTION_ID } from '@happier-dev/protocol/local/services/actionIdsV1';
import { createMachineServicesRuntime } from '@/daemon/local/services/launch/machineServices';
import { createDeploymentSourceMaterializationPort } from '@/deployments/targets/ownServer/exactCommitRelease';
import { createScmBackendRegistry } from '@/scm/registry';
import { installationXWingFixture, installationXWingPublicKeyFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createDaemonExternalActionExecution, createRequesterAccountOperationContext } from '@/daemon/externalActions/execution';
import { createDaemonExternalActionContributedDefinitionLister, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { mkdir } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodeBase64,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    sealEncryptedDataKeyEnvelopeV1,
    type ActionExecutorContext,
} from '@happier-dev/protocol';
import { DeploymentOwnServerContentV1Schema, OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { ExternalActionDaemonDispatchRequestSchema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema,
    type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { DaemonExternalActionExecutorFactory } from '@/daemon/externalActions/execution';
import { createDeploymentSocketHome } from '../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { registerSessionListingRoutes } from '../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionLookupByTagsRoute } from '../../../server/sources/app/api/routes/session/registerSessionLookupByTagsRoute';
import { auth } from '../../../server/sources/app/auth/auth';
import { createArtifact } from '../../../server/sources/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '../../../server/sources/app/projects/sources/projectSourceService';
import { db } from '../../../server/sources/storage/db';
import { storePlainAccountSettingsDbValue } from '../../../server/sources/app/encryption/accountSettingsStorage';
import { inTx } from '../../../server/sources/storage/inTx';
import { configuration } from '@/configuration';
import * as installationStore from '@/daemon/identity/store';
import { decodeStoredCredentials, encodeStoredCredentials, writeStoredCredentialsForServerId } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { io } from 'socket.io-client';
import { callSocketRpc } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentArtifactForHost } from './createArtifactForHost';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { installationRecipientFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createEnrolledE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from '../../../server/sources/testkit/accountEncryption';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0ControllerCredentials, readS0Installation } from './deploymentDaemonIngress.composed.testkit';
import { openOwnServerDeploymentStageLog } from './targets/ownServer/stageLog';
import { resolveOwnServerDeploymentIdentityForHost } from './targets/ownServer/paths';
import { createDaemonSessionAccountActionAuthorizationPreparer } from '@/daemon/startup/createDaemonSessionAccountActionAuthorizationPreparer';
import { createExternalActionAuthorizedRequestHeaders, deliverAdmittedExternalActionRoot } from '@/api/externalActionExecutionAuthorization';
import * as relayDelivery from '@/api/deliverExternalActionRequest';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

import { installVitestRnShim } from '../../../ui/sources/dev/vitestRnShim';

installVitestRnShim();
vi.mock('expo-updates', async () => (await import('../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (await import('../../../ui/sources/dev/testkit/runtime/unistylesRuntime')).createUnistylesRuntime());
vi.mock('@shopify/react-native-skia', async () => (await import('../../../ui/sources/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('expo-file-system', async () => (await import('../../../ui/sources/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
vi.mock('react-native-typography', async () => (await import('../../../ui/sources/dev/testkit/mocks/reactNativeTypography')).createReactNativeTypographyMock());

afterEach(() => vi.restoreAllMocks());

const serverId = `srv_${randomUUID().replaceAll('-', '')}`;

async function createMachineForAccount(input: Readonly<{
    accountId: string;
    hostName: string;
    e2eePublicKey?: Uint8Array | null;
}>) {
    const keys = installationKeyPairFixture();
    const installationId = randomUUID();
    const machineId = randomUUID();
    const metadata = MachinePublishedMetadataV1Schema.parse({
        host: input.hostName,
        platform: 'linux',
        happyCliVersion: 'test',
        homeDir: '/home/session',
        happyHomeDir: '/home/session/.happier',
        ...machineMetadataKeysFixture(keys.publicKey),
    });
    const machineEncryptionKey = input.e2eePublicKey ? nacl.randomBytes(32) : null;
    await db.machine.create({
        data: {
            id: machineId,
            accountId: input.accountId,
            metadata: machineEncryptionKey
                ? createMachineContentCodec({
                    encryptionMode: 'e2ee',
                    encryptionKey: machineEncryptionKey,
                    encryptionVariant: 'dataKey',
                }).encodeStored(metadata)
                : encodePlainMachineStoredContent(metadata),
            dataEncryptionKey: input.e2eePublicKey && machineEncryptionKey
                ? sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'session',
                    suite: 'legacy',
                    dataKey: machineEncryptionKey,
                    recipientPublicKey: input.e2eePublicKey,
                    randomBytes: nacl.randomBytes,
                })
                : privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            active: true,
            lastActiveAt: new Date(),
            installationId,
            installationPublicKey: new Uint8Array(keys.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(keys.publicKey)),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        },
    });
    const installation = {
        version: 1 as const,
        installationId,
        createdAt: 1,
        publicKey: encodeBase64(keys.ed25519PublicKey, 'base64url'),
        privateKey: encodeBase64(keys.secretKey, 'base64url'),
    };
    return { machineId, installationId, keys, installation };
}

async function createAccountWithMachine(input: Readonly<{
    hostName: string;
}>) {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await createMachineForAccount({ accountId: account.id, hostName: input.hostName });
    const token = await auth.createToken(account.id, undefined, {
        kind: 'account',
        authority: 'present_user',
        signIn: 'new',
    });
    const credentials = decodeStoredCredentials(encodeStoredCredentials({ token, encryption: null }));
    if (!credentials) throw new Error('Expected valid stored credentials');
    return { account, ...machine, token, credentials };
}

describe('R14: Session-originated cross-Machine deployments.logs.read build log custody', () => {
    it('seals requesterAccountContext for same-Account cross-Machine Session build logs, refuses foreign callers (including readAdmittedRootRelay replay), and skips/strips requesterAccountContext for runtime logs', async () => withConfiguredDaemonTestHome({
        prefix: 'happier-r14-build-logs-',
        env: { HAPPIER_ACTIVE_SERVER_ID: serverId },
    }, async () => {
        let activeSessionBId: string | null = null;
        let activeSourceMachineBId: string | null = null;
        const home = await createDeploymentSocketHome({
            encryptionMode: 'plain',
            serverId,
            configureApp: app => {
                registerSessionListingRoutes(app);
                (app as unknown as { resolveCurrentSessionMachine: unknown }).resolveCurrentSessionMachine = async ({ sessionId }: Readonly<{ sessionId: string }>) =>
                    sessionId === activeSessionBId ? activeSourceMachineBId : null;
            },
        });
        let targetDaemon: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        try {
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact',
                createIfMissing: true,
                expectedProfileId: configuration.activeServerId,
                descriptor: {
                    v: 1,
                    homeServerIdentityId: home.serverId,
                    canonicalServerUrl: home.baseUrl,
                    revision: 1,
                    endpoints: [{ kind: 'https', url: home.baseUrl }],
                },
            });
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
                () => installationBoundary.getStore() ?? readS0Installation(home),
            );

            // Target Machine (owned by Account A / custodian = home.accountId)
            const targetObservedAuthorizations: ExternalActionExecutionAuthorizationV1[] = [];
            targetDaemon = await createS0DeploymentDaemonIngress({
                home,
                observeReceivedRequest: async request => {
                    const params = request.params as Record<string, unknown> | undefined;
                    const authObj = params && typeof params === 'object' ? params.executionAuthorization : undefined;
                    const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(authObj);
                    if (parsed.success) targetObservedAuthorizations.push(parsed.data);
                },
                createDeploymentActionDeps: (requester, operations) => createDaemonDeploymentActionDeps({
                    credentials: requester?.credentials ?? readS0ControllerCredentials(home),
                    ...(requester ? { accountArtifacts: createCredentialedAccountArtifactStore(requester.credentials) } : {}),
                    serverId: home.serverId,
                    serverHttpBaseUrl: home.baseUrl,
                    machineId: home.machineId,
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    readOperation: async () => null,
                    runtime: { async acquire() { throw new Error('Build logs read must not acquire compose runtime'); } },
                }),
            });

            const credentialsA = readS0ControllerCredentials(home);
            // Source Machine (separate Machine & installation owned by Account A, hosting the Investigation Session)
            const sourceMachineA = await createMachineForAccount({
                accountId: home.accountId,
                hostName: 'account-a-session-host',
            });

            // Foreign Account B (different Account from target Machine custodian, even with Machine view grant)
            const foreignB = await createAccountWithMachine({ hostName: 'foreign-b-session-host' });
            await db.machineGrant.create({
                data: {
                    machineId: home.machineId,
                    principalKind: 'account',
                    accountId: foreignB.account.id,
                    accessLevel: 'view',
                    createdByAccountId: home.accountId,
                },
            });

            // Account C (unauthorized third person — no Machine access, no Environment access)
            const foreignC = await createAccountWithMachine({ hostName: 'foreign-c-host' });

            // Create an active Session for Account A on Source Machine (sourceMachineA.machineId)
            const sessionA = await db.session.create({
                data: {
                    id: randomUUID(),
                    accountId: home.accountId,
                    tag: `r14-session-${randomUUID()}`,
                    metadata: JSON.stringify({ host: 'account-a-session-host', path: '/tmp', machineId: sourceMachineA.machineId }),
                    encryptionMode: 'plain',
                    active: true,
                    lastActiveAt: new Date(),
                },
            });
            activeSessionBId = sessionA.id;
            activeSourceMachineBId = sourceMachineA.machineId;
            await db.accessKey.create({
                data: {
                    sessionId: sessionA.id,
                    machineId: sourceMachineA.machineId,
                    accountId: home.accountId,
                    data: 'opaque-r14-session-source-key',
                },
            });

            // Create Environment, TargetLink, and Receipt owned by Account A targeting remote Machine (home.machineId)
            const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
                serverId: home.serverId,
                requestKey: randomUUID(),
                name: 'R14 Build Logs App',
                audience: [],
                repository: {
                    protocol: 'https',
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'r14/app', cloneUrl: 'https://github.com/r14/app.git' },
                },
            }));
            if (!source.ok) throw new Error(source.error);

            const createPlainArtifactForA = async (kind: string, body: unknown) => {
                const res = await createArtifact({
                    actorUserId: home.accountId,
                    artifactId: randomUUID(),
                    kind: `v1:other:${kind}`,
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'R14' })),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(body) })),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                });
                if (!res.ok) throw new Error(res.error);
                return { contentArtifactId: res.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            };

            const environment = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: home.accountId,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    controllerMachineId: home.machineId,
                    ...await createPlainArtifactForA('deployment-environment.v1', {}),
                },
            });
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: environment.id,
                    createdByAccountId: home.accountId,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'deployed',
                    ...await createPlainArtifactForA('deployment-target-link.v1', {}),
                    machines: {
                        create: [{ machineId: home.machineId, installationId: home.installationId, position: 0, state: 'active' }],
                    },
                },
            });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

            // Write a real build stage log file on the target Machine's deployment root
            const deploymentId = randomUUID();
            const nativeIdentity = await resolveOwnServerDeploymentIdentityForHost({
                happierHomeDir: configuration.happyHomeDir,
                serverId: home.serverId,
                environmentId: environment.id,
            });
            await mkdir(nativeIdentity.deploymentRoot, { recursive: true });
            const stageLog = await openOwnServerDeploymentStageLog({
                deploymentRoot: nativeIdentity.deploymentRoot,
                environmentInstanceId: nativeIdentity.environmentInstanceId,
                deploymentId,
                machineId: home.machineId,
                installationId: home.installationId,
            });
            await stageLog.beginStep({ stepId: 'build' });
            stageLog.appendRedacted('stdout', Buffer.from('R14-BUILD-STAGE-LOG-LINE-OK\n'));
            await stageLog.close();

            const sourceIntent = {
                kind: 'repository' as const,
                projectSourceId: source.source.id,
                sourceRevision: 1,
                sha: 'a'.repeat(40),
                compose: { path: 'docker-compose.yml', profiles: [], services: ['app'] },
            };
            const receiptContent = DeploymentOwnServerContentV1Schema.parse({
                sourceIntent,
                sourceMethod: 'gitIntegration',
                buildMachineId: home.machineId,
                machines: [home.machineId],
                onFailure: 'rollbackAll',
                images: [],
                machineResults: [{
                    machineId: home.machineId,
                    installationId: home.installationId,
                    actionOperationId: randomUUID(),
                    currentDeploymentId: deploymentId,
                    steps: [],
                    activation: 'succeeded',
                    health: 'healthy',
                }],
                steps: [],
                ownServer: {
                    approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
                        v: 1,
                        environmentId: environment.id,
                        environmentRevision: 1,
                        targetLinkId: link.id,
                        targetLinkRevision: 1,
                        sourceIntent,
                        manifestFingerprint: 'fixture',
                        configInputDigests: [],
                        physicalProjectName: nativeIdentity.projectName,
                        toolVersion: '2.40.1',
                        services: ['app'],
                        profiles: [],
                        bindings: [],
                        images: [],
                        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: false },
                        members: [{ machineId: home.machineId, installationId: home.installationId }],
                    }),
                    stageLogs: [stageLog.provenance],
                },
            });

            const receiptArtifact = await createPlainArtifactForA(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, receiptContent);
            await db.deployment.create({
                data: {
                    id: deploymentId,
                    environmentId: environment.id,
                    targetLinkId: link.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    requestedByAccountId: home.accountId,
                    actionOperationId: randomUUID(),
                    ...receiptArtifact,
                },
            });

            // 1) Cross-Machine Session-originated `deployments.logs.read` (kind: 'build')
            const buildLogsInput = {
                serverId: home.serverId,
                environmentId: environment.id,
                deploymentId,
                targetLinkId: link.id,
                machineId: home.machineId,
                installationId: home.installationId,
                kind: 'build' as const,
                ref: 'build',
            };
            const buildRequestId = randomUUID();
            await writeStoredCredentialsForServerId(home.serverId, credentialsA);
            const sourceOriginResolver = createCurrentMachineExecutionOriginContextResolver({
                serverUrl: home.baseUrl,
                resolveCurrentMachineId: () => sourceMachineA.machineId,
                resolveCurrentServerIdentityId: () => home.serverId,
            });
            const requesterRuntimeForA = {
                bootstrap: {
                    attribution: {
                        serverId: home.serverId,
                        accountId: home.accountId,
                        machineId: sourceMachineA.machineId,
                        installationId: sourceMachineA.installationId,
                    },
                    credentials: credentialsA,
                    serverHttpBaseUrl: home.baseUrl,
                    isCurrent: async () => true,
                    getBoundSessionId: () => sessionA.id,
                    projectExternalActionAuthorization: (authorization: ExternalActionExecutionAuthorizationV1, serverIdentityId: string, signal?: AbortSignal) =>
                        projectRequesterAccountActionAuthorization({
                            authorization,
                            serverIdentityId,
                            bootstrap: {
                                credentials: credentialsA,
                                attribution: {
                                    serverId: home.serverId,
                                    accountId: home.accountId,
                                    machineId: sourceMachineA.machineId,
                                    installationId: sourceMachineA.installationId,
                                },
                                serverHttpBaseUrl: home.baseUrl,
                                isCurrent: async () => true,
                                getBoundSessionId: () => sessionA.id,
                            },
                            ...(signal ? { signal } : {}),
                        }),
                },
            } as unknown as Parameters<typeof createDaemonSessionAccountActionAuthorizationPreparer>[0]['requesterRuntime'];
            const preparer = createDaemonSessionAccountActionAuthorizationPreparer({
                credentials: credentialsA,
                requesterRuntime: requesterRuntimeForA,
                serverHttpBaseUrl: home.baseUrl,
                machineId: sourceMachineA.machineId,
                serverId: home.serverId,
                externalActionAccountId: home.accountId,
                resolveCurrentMachineExecutionOriginContext: sourceOriginResolver,
                isSessionCallerCurrent: async () => true,
                isRuntimeCurrent: () => true,
                readTrackedSessionAttribution: () => ({
                    serverId: home.serverId,
                    accountId: home.accountId,
                    machineId: sourceMachineA.machineId,
                    installationId: sourceMachineA.installationId,
                }),
            });

            const preparedBuild = await installationBoundary.run(sourceMachineA.installation, () => preparer({
                operation: {
                    kind: 'action.execute',
                    actionId: 'deployments.logs.read',
                    input: buildLogsInput,
                    requestId: buildRequestId,
                    surface: 'agent',
                    witness: { kind: 'session', sessionId: sessionA.id, turnId: 'turn-1' },
                },
                authority: {
                    sessionId: sessionA.id,
                    isCurrent: async () => true,
                },
                isCallerCurrent: async () => true,
                sessionActionOrigin: {
                    v: 1,
                    requestId: buildRequestId,
                    caller: { kind: 'session', sessionId: sessionA.id, starterDepth: 0, turnDepth: 0 },
                    sourceTurnId: 'turn-1',
                    callerPermissionMode: 'default',
                },
                admittedSessionOwnerRead: true,
            }));

            expect(preparedBuild && !('ok' in preparedBuild), JSON.stringify(preparedBuild)).toBe(true);
            if (!preparedBuild || 'ok' in preparedBuild) throw new Error('Expected prepared build logs authorization');

            // Execute through deliverAdmittedExternalActionRoot -> Home relay -> target Machine!
            const buildResult = await installationBoundary.run(sourceMachineA.installation, () => deliverAdmittedExternalActionRoot({
                authorization: preparedBuild.authorization,
                envelope: preparedBuild.originalActionEnvelope!,
                actionInput: buildLogsInput,
                credentials: credentialsA,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            }));

            expect(buildResult, JSON.stringify(buildResult)).toMatchObject({
                ok: true,
                result: {
                    ok: true,
                    kind: 'build',
                    environmentId: environment.id,
                    deploymentId,
                    logs: {
                        kind: 'page',
                        page: {
                            text: expect.stringContaining('R14-BUILD-STAGE-LOG-LINE-OK'),
                        },
                    },
                },
            });
            // Verify target Machine received sealed requesterAccountContext from remote source Machine
            const observedBuild = targetObservedAuthorizations.find(a => a.binding.requestId === buildRequestId);
            expect(observedBuild?.binding.sessionActionSource?.machineId).toBe(sourceMachineA.machineId);
            expect(observedBuild?.binding.machineId).toBe(home.machineId);
            expect(observedBuild?.requesterAccountContext).toBeDefined();

            // 2) Cross-person refusal:
            // (a) Unauthorized foreign Account C trying to replay Account A's admitted root
            const foreignReplay = await deliverAdmittedExternalActionRoot({
                authorization: preparedBuild.authorization,
                envelope: preparedBuild.originalActionEnvelope!,
                actionInput: buildLogsInput,
                credentials: foreignC.credentials,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            });
            expect(foreignReplay.ok).toBe(false);
            expect(JSON.stringify(foreignReplay)).not.toContain('R14-BUILD-STAGE-LOG-LINE-OK');

            // (a2) Foreign Account B (holding a Machine `view` grant on home.machineId) replaying
            // the sealed authorization directly against Home's `readAdmittedRootRelay`
            const observedCountBeforeForeignBReplay = targetObservedAuthorizations.length;
            const foreignBRelayReplay = await deliverAdmittedExternalActionRoot({
                authorization: {
                    ...preparedBuild.authorization,
                    requesterAccountContext: observedBuild!.requesterAccountContext,
                },
                envelope: preparedBuild.originalActionEnvelope!,
                actionInput: buildLogsInput,
                credentials: foreignB.credentials,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            });
            expect(foreignBRelayReplay.ok).toBe(false);
            expect(targetObservedAuthorizations.length).toBe(observedCountBeforeForeignBReplay);
            expect(JSON.stringify(foreignBRelayReplay)).not.toContain('R14-BUILD-STAGE-LOG-LINE-OK');

            // (b) Foreign Account B (even with Machine view grant) trying Session-originated Home relay
            const sessionForeignB = await db.session.create({
                data: {
                    id: randomUUID(),
                    accountId: foreignB.account.id,
                    tag: `r14-foreign-b-${randomUUID()}`,
                    metadata: JSON.stringify({ host: 'foreign-b-session-host', path: '/tmp', machineId: foreignB.machineId }),
                    encryptionMode: 'plain',
                    active: true,
                    lastActiveAt: new Date(),
                },
            });
            await db.accessKey.create({
                data: {
                    sessionId: sessionForeignB.id,
                    machineId: foreignB.machineId,
                    accountId: foreignB.account.id,
                    data: 'opaque-foreign-b-key',
                },
            });
            activeSessionBId = sessionForeignB.id;
            activeSourceMachineBId = foreignB.machineId;
            await writeStoredCredentialsForServerId(home.serverId, foreignB.credentials);
            const foreignPreparer = createDaemonSessionAccountActionAuthorizationPreparer({
                credentials: foreignB.credentials,
                requesterRuntime: null,
                serverHttpBaseUrl: home.baseUrl,
                machineId: foreignB.machineId,
                serverId: home.serverId,
                externalActionAccountId: foreignB.account.id,
                resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
                    serverUrl: home.baseUrl,
                    resolveCurrentMachineId: () => foreignB.machineId,
                    resolveCurrentServerIdentityId: () => home.serverId,
                }),
                isSessionCallerCurrent: async () => true,
                isRuntimeCurrent: () => true,
                readTrackedSessionAttribution: () => ({
                    serverId: home.serverId,
                    accountId: foreignB.account.id,
                    machineId: foreignB.machineId,
                    installationId: foreignB.installationId,
                }),
            });
            const foreignPrepared = await installationBoundary.run(foreignB.installation, () => foreignPreparer({
                operation: {
                    kind: 'action.execute',
                    actionId: 'deployments.logs.read',
                    input: buildLogsInput,
                    requestId: randomUUID(),
                    surface: 'agent',
                    witness: { kind: 'session', sessionId: sessionForeignB.id, turnId: 'turn-foreign' },
                },
                authority: { sessionId: sessionForeignB.id, isCurrent: async () => true },
                isCallerCurrent: async () => true,
                sessionActionOrigin: {
                    v: 1,
                    requestId: randomUUID(),
                    caller: { kind: 'session', sessionId: sessionForeignB.id, starterDepth: 0, turnDepth: 0 },
                    sourceTurnId: 'turn-foreign',
                    callerPermissionMode: 'default',
                },
                admittedSessionOwnerRead: true,
            }));
            expect(foreignPrepared && 'ok' in foreignPrepared && !foreignPrepared.ok).toBe(true);
            expect(JSON.stringify(foreignPrepared)).not.toContain('R14-BUILD-STAGE-LOG-LINE-OK');

            // Restore Account A session & credentials for runtime logs check
            activeSessionBId = sessionA.id;
            activeSourceMachineBId = sourceMachineA.machineId;
            await writeStoredCredentialsForServerId(home.serverId, credentialsA);

            // 3) `kind: 'runtime'` does NOT demand or seal `requesterAccountContext`
            const runtimeLogsInput = {
                serverId: home.serverId,
                environmentId: environment.id,
                deploymentId,
                targetLinkId: link.id,
                machineId: home.machineId,
                installationId: home.installationId,
                kind: 'runtime' as const,
                service: {
                    kind: 'deployment' as const,
                    machineId: home.machineId,
                    environmentId: environment.id,
                    environmentInstanceId: nativeIdentity.environmentInstanceId,
                    composeService: 'app',
                    serviceId: `${nativeIdentity.environmentInstanceId}/app`,
                },
            };
            const runtimeRequestId = randomUUID();
            const preparedRuntime = await installationBoundary.run(sourceMachineA.installation, () => preparer({
                operation: {
                    kind: 'action.execute',
                    actionId: 'deployments.logs.read',
                    input: runtimeLogsInput,
                    requestId: runtimeRequestId,
                    surface: 'agent',
                    witness: { kind: 'session', sessionId: sessionA.id, turnId: 'turn-2' },
                },
                authority: {
                    sessionId: sessionA.id,
                    isCurrent: async () => true,
                },
                isCallerCurrent: async () => true,
                sessionActionOrigin: {
                    v: 1,
                    requestId: runtimeRequestId,
                    caller: { kind: 'session', sessionId: sessionA.id, starterDepth: 0, turnDepth: 0 },
                    sourceTurnId: 'turn-2',
                    callerPermissionMode: 'default',
                },
                admittedSessionOwnerRead: true,
            }));
            expect(preparedRuntime && !('ok' in preparedRuntime), JSON.stringify(preparedRuntime)).toBe(true);
            if (!preparedRuntime || 'ok' in preparedRuntime) throw new Error('Expected prepared runtime logs authorization');

            // Pass a pre-existing requesterAccountContext to prove non-consuming actions omit/strip it rather than forwarding
            await installationBoundary.run(sourceMachineA.installation, () => deliverAdmittedExternalActionRoot({
                authorization: {
                    ...preparedRuntime.authorization,
                    requesterAccountContext: observedBuild!.requesterAccountContext,
                },
                envelope: preparedRuntime.originalActionEnvelope!,
                actionInput: runtimeLogsInput,
                credentials: credentialsA,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            }));
            const observedRuntime = targetObservedAuthorizations.find(a => a.binding.requestId === runtimeRequestId);
            expect(observedRuntime).toBeDefined();
            expect(observedRuntime?.requesterAccountContext).toBeUndefined();
        } finally {
            try { await targetDaemon?.close(); } finally { await home.close(); }
        }
    }), 60_000);

    it('preserves requesterAccountEncryptionMode on artifactAuthorization signed headers even when requesterHttpProjection omits the symbol', async () => withConfiguredDaemonTestHome({
        prefix: 'happier-r14-artifact-mode-',
        env: { HAPPIER_ACTIVE_SERVER_ID: serverId },
    }, async () => {
        let activeSessionBId: string | null = null;
        let activeSourceMachineBId: string | null = null;
        const home = await createDeploymentSocketHome({
            encryptionMode: 'plain',
            serverId,
            configureApp: app => {
                registerSessionListingRoutes(app);
                (app as unknown as { resolveCurrentSessionMachine: unknown }).resolveCurrentSessionMachine = async ({ sessionId }: Readonly<{ sessionId: string }>) =>
                    sessionId === activeSessionBId ? activeSourceMachineBId : null;
            },
        });
        try {
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact',
                createIfMissing: true,
                expectedProfileId: configuration.activeServerId,
                descriptor: {
                    v: 1,
                    homeServerIdentityId: home.serverId,
                    canonicalServerUrl: home.baseUrl,
                    revision: 1,
                    endpoints: [{ kind: 'https', url: home.baseUrl }],
                },
            });
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
                () => readS0Installation(home),
            );
            const credentials = readS0ControllerCredentials(home);
            const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
                serverId: home.serverId,
                requestKey: randomUUID(),
                name: 'R14 Mode App',
                audience: [],
                repository: {
                    protocol: 'https',
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'r14/mode', cloneUrl: 'https://github.com/r14/mode.git' },
                },
            }));
            if (!source.ok) throw new Error(source.error);
            const envArtifact = await home.createContentArtifact({}, 'deployment-environment.v1');
            const environment = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: home.accountId,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    controllerMachineId: home.machineId,
                    ...envArtifact,
                },
            });
            const linkArtifact = await home.createContentArtifact({}, 'deployment-target-link.v1');
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: environment.id,
                    createdByAccountId: home.accountId,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'deployed',
                    ...linkArtifact,
                    machines: {
                        create: [{ machineId: home.machineId, installationId: home.installationId, position: 0, state: 'active' }],
                    },
                },
            });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

            const deploymentId = randomUUID();
            const nativeIdentity = await resolveOwnServerDeploymentIdentityForHost({
                happierHomeDir: configuration.happyHomeDir,
                serverId: home.serverId,
                environmentId: environment.id,
            });
            await mkdir(nativeIdentity.deploymentRoot, { recursive: true });
            const stageLog = await openOwnServerDeploymentStageLog({
                deploymentRoot: nativeIdentity.deploymentRoot,
                environmentInstanceId: nativeIdentity.environmentInstanceId,
                deploymentId,
                machineId: home.machineId,
                installationId: home.installationId,
            });
            await stageLog.beginStep({ stepId: 'build' });
            stageLog.appendRedacted('stdout', Buffer.from('R14-ARTIFACT-MODE-OK\n'));
            await stageLog.close();

            const sourceIntent = {
                kind: 'repository' as const,
                projectSourceId: source.source.id,
                sourceRevision: 1,
                sha: 'b'.repeat(40),
                compose: { path: 'docker-compose.yml', profiles: [], services: ['app'] },
            };
            const receiptContent = DeploymentOwnServerContentV1Schema.parse({
                sourceIntent,
                sourceMethod: 'gitIntegration',
                buildMachineId: home.machineId,
                machines: [home.machineId],
                onFailure: 'rollbackAll',
                images: [],
                machineResults: [{
                    machineId: home.machineId,
                    installationId: home.installationId,
                    actionOperationId: randomUUID(),
                    currentDeploymentId: deploymentId,
                    steps: [],
                    activation: 'succeeded',
                    health: 'healthy',
                }],
                steps: [],
                ownServer: {
                    approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
                        v: 1,
                        environmentId: environment.id,
                        environmentRevision: 1,
                        targetLinkId: link.id,
                        targetLinkRevision: 1,
                        sourceIntent,
                        manifestFingerprint: 'fixture',
                        configInputDigests: [],
                        physicalProjectName: nativeIdentity.projectName,
                        toolVersion: '2.40.1',
                        services: ['app'],
                        profiles: [],
                        bindings: [],
                        images: [],
                        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: false },
                        members: [{ machineId: home.machineId, installationId: home.installationId }],
                    }),
                    stageLogs: [stageLog.provenance],
                },
            });
            const receiptArtifact = await home.createContentArtifact({ body: JSON.stringify(receiptContent) }, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1);
            await db.deployment.create({
                data: {
                    id: deploymentId,
                    environmentId: environment.id,
                    targetLinkId: link.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    requestedByAccountId: home.accountId,
                    actionOperationId: randomUUID(),
                    ...receiptArtifact,
                },
            });

            // Mint a real authorization on Home via prepareExternalActionRequesterAccountAuthorizationResult,
            // then wrap requesterHttpProjection.createRequestHeaders so it omits the [requesterAccountEncryptionMode] symbol
            // (returning only plain string headers, while projection.accountEncryptionMode remains 'plain').
            const target = { kind: 'machine' as const, machineId: home.machineId };
            const input = {
                serverId: home.serverId,
                environmentId: environment.id,
                deploymentId,
                targetLinkId: link.id,
                machineId: home.machineId,
                installationId: home.installationId,
                kind: 'build' as const,
                ref: 'build',
            };
            const { prepareExternalActionRequesterAccountAuthorizationResult } = await import('@/api/externalActionExecutionAuthorization');
            const installation = readS0Installation(home);
            const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({
                actionId: 'deployments.logs.read',
                input,
                requestId: randomUUID(),
                target,
                machineId: home.machineId,
                accountId: home.accountId,
                accountEncryptionMode: 'plain',
                tokenEpochHint: 0,
                token: credentials.token,
                serverId: home.serverId,
                serverIdentityId: home.serverId,
                serverHttpBaseUrl: home.baseUrl,
                installationId: installation.installationId,
                privateKey: installation.privateKey,
            });
            expect('authorization' in prepared, JSON.stringify(prepared)).toBe(true);
            if (!('authorization' in prepared)) throw new Error('Expected minted authorization');

            const realHttp = prepared.authorization.requesterHttpProjection!;
            const authorization: ExternalActionExecutionAuthorizationV1 = { ...prepared.authorization };
            Object.defineProperty(authorization, 'requesterAccountProjection', {
                enumerable: false,
                value: {
                    accountId: home.accountId,
                    serverId: home.serverId,
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                },
            });
            Object.defineProperty(authorization, 'requesterHttpProjection', {
                enumerable: false,
                value: {
                    ...realHttp,
                    accountEncryptionMode: 'plain' as const,
                    createRequestHeaders: async (req: Parameters<typeof realHttp.createRequestHeaders>[0]) => {
                        const raw = await realHttp.createRequestHeaders(req);
                        if (!raw) return null;
                        // Strip symbol keys to simulate a projection returning only string HTTP headers
                        return Object.fromEntries(Object.entries(raw));
                    },
                },
            });

            const store = createCredentialedAccountArtifactStore(credentials);
            const observedModes: Array<'plain' | 'e2ee' | undefined> = [];
            const wrappedStore: typeof store = {
                ...store,
                read: async (id, options) => {
                    if (options?.authorizationHeaders) {
                        const hdrs = await options.authorizationHeaders({
                            method: 'GET',
                            path: '/v1/account/encryption/currentness',
                        });
                        observedModes.push(hdrs[requesterAccountEncryptionMode]);
                    }
                    return store.read(id, options);
                },
            };
            const deps = createDaemonDeploymentActionDeps({
                credentials,
                accountArtifacts: wrappedStore,
                serverId: home.serverId,
                serverHttpBaseUrl: home.baseUrl,
                machineId: home.machineId,
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                readOperation: async () => null,
                runtime: { async acquire() { throw new Error('unused'); } },
            });

            const context: ActionExecutorContext = {
                surface: 'agent',
                authority: 'account_automation',
                runtimeAccountId: home.accountId,
                externalActionTarget: target,
                externalActionExecutionAuthorization: authorization,
            };
            const result = await deps.deploymentAction('deployments.logs.read', input, context);
            expect(observedModes).toEqual(['plain']);
            expect(result, JSON.stringify(result)).toMatchObject({
                ok: true,
                kind: 'build',
                logs: {
                    kind: 'page',
                    page: { text: expect.stringContaining('R14-ARTIFACT-MODE-OK') },
                },
            });
        } finally {
            await home.close();
        }
    }), 60_000);

    it('enforces E2EE executor key-pin and fail-closed session custody for same-Account cross-Machine build logs', async () => withConfiguredDaemonTestHome({
        prefix: 'happier-r14-e2ee-build-logs-',
        env: { HAPPIER_ACTIVE_SERVER_ID: serverId },
    }, async () => {
        let activeSessionId: string | null = null;
        let activeSourceMachineId: string | null = null;
        const home = await createDeploymentSocketHome({
            encryptionMode: 'e2ee',
            enrollPqAccount: true,
            credentialVariant: 'dataKey',
            serverId,
            prepareMachineContent: (key, metadata) =>
                createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey' }).encodeStored(metadata),
            configureApp: app => {
                registerSessionListingRoutes(app);
                (app as unknown as { resolveCurrentSessionMachine: unknown }).resolveCurrentSessionMachine = async ({ sessionId }: Readonly<{ sessionId: string }>) =>
                    sessionId === activeSessionId ? activeSourceMachineId : null;
            },
        });
        let targetDaemon: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        try {
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact',
                createIfMissing: true,
                expectedProfileId: configuration.activeServerId,
                descriptor: {
                    v: 1,
                    homeServerIdentityId: home.serverId,
                    canonicalServerUrl: home.baseUrl,
                    revision: 1,
                    endpoints: [{ kind: 'https', url: home.baseUrl }],
                },
            });
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
                () => installationBoundary.getStore() ?? readS0Installation(home),
            );

            const targetObservedAuthorizations: ExternalActionExecutionAuthorizationV1[] = [];
            targetDaemon = await createS0DeploymentDaemonIngress({
                home,
                observeReceivedRequest: async request => {
                    const params = request.params as Record<string, unknown> | undefined;
                    const authObj = params && typeof params === 'object' ? params.executionAuthorization : undefined;
                    const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(authObj);
                    if (parsed.success) targetObservedAuthorizations.push(parsed.data);
                },
                createDeploymentActionDeps: (requester) => createDaemonDeploymentActionDeps({
                    credentials: requester?.credentials ?? readS0ControllerCredentials(home),
                    ...(requester ? { accountArtifacts: createCredentialedAccountArtifactStore(requester.credentials) } : {}),
                    serverId: home.serverId,
                    serverHttpBaseUrl: home.baseUrl,
                    machineId: home.machineId,
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    readOperation: async () => null,
                    runtime: { async acquire() { throw new Error('Build logs read must not acquire compose runtime'); } },
                }),
            });

            const credentialsA = readS0ControllerCredentials(home);
            const sourceMachineA = await createMachineForAccount({
                accountId: home.accountId,
                hostName: 'account-a-e2ee-session-host',
                e2eePublicKey: home.encryption?.publicKey ?? null,
            });
            const sessionDataKey = nacl.randomBytes(32);
            const sessionA = await db.session.create({
                data: {
                    id: randomUUID(),
                    accountId: home.accountId,
                    tag: `r14-e2ee-session-${randomUUID()}`,
                    metadata: createMachineContentCodec({
                        encryptionMode: 'e2ee',
                        encryptionKey: sessionDataKey,
                        encryptionVariant: 'dataKey',
                    }).encodeStored({ host: 'account-a-e2ee-session-host', path: '/tmp', machineId: sourceMachineA.machineId }),
                    dataKeyEnvelopes: {
                        create: [{
                            recipientAccountId: home.accountId,
                            encryptedDataKey: Uint8Array.from(sealEncryptedDataKeyEnvelopeV1({
                                purpose: 'session',
                                suite: 'legacy',
                                dataKey: sessionDataKey,
                                recipientPublicKey: home.encryption!.publicKey,
                                randomBytes: nacl.randomBytes,
                            })),
                        }],
                    },
                    encryptionMode: 'e2ee',
                    active: true,
                    lastActiveAt: new Date(),
                },
            });
            activeSessionId = sessionA.id;
            activeSourceMachineId = sourceMachineA.machineId;
            await db.accessKey.create({
                data: {
                    sessionId: sessionA.id,
                    machineId: sourceMachineA.machineId,
                    accountId: home.accountId,
                    data: 'opaque-r14-e2ee-session-source-key',
                },
            });

            const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
                serverId: home.serverId,
                requestKey: randomUUID(),
                name: 'R14 E2EE Build Logs App',
                audience: [],
                repository: {
                    protocol: 'https',
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'r14/e2ee-app', cloneUrl: 'https://github.com/r14/e2ee-app.git' },
                },
            }));
            if (!source.ok) throw new Error(source.error);

            const artifactStoreA = createCredentialedAccountArtifactStore(credentialsA);
            const createE2eeArtifactForA = async (kind: string, body: unknown) => {
                const artifact = await runWithServerHttpBaseUrl(home.baseUrl,
                    () => artifactStoreA.create({ header: { kind, title: 'R14 E2EE' }, body: JSON.stringify(body) }));
                return {
                    contentArtifactId: artifact.artifactId,
                    contentHeaderVersion: artifact.revision.headerVersion,
                    contentBodyVersion: artifact.revision.bodyVersion,
                };
            };

            const environment = await db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: home.accountId,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    controllerMachineId: home.machineId,
                    ...await createE2eeArtifactForA('deployment-environment.v1', {}),
                },
            });
            const link = await db.deploymentTargetLink.create({
                data: {
                    environmentId: environment.id,
                    createdByAccountId: home.accountId,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'deployed',
                    ...await createE2eeArtifactForA('deployment-target-link.v1', {}),
                    machines: {
                        create: [{ machineId: home.machineId, installationId: home.installationId, position: 0, state: 'active' }],
                    },
                },
            });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

            const deploymentId = randomUUID();
            const nativeIdentity = await resolveOwnServerDeploymentIdentityForHost({
                happierHomeDir: configuration.happyHomeDir,
                serverId: home.serverId,
                environmentId: environment.id,
            });
            await mkdir(nativeIdentity.deploymentRoot, { recursive: true });
            const stageLog = await openOwnServerDeploymentStageLog({
                deploymentRoot: nativeIdentity.deploymentRoot,
                environmentInstanceId: nativeIdentity.environmentInstanceId,
                deploymentId,
                machineId: home.machineId,
                installationId: home.installationId,
            });
            await stageLog.beginStep({ stepId: 'build' });
            stageLog.appendRedacted('stdout', Buffer.from('R14-E2EE-BUILD-STAGE-LOG-OK\n'));
            await stageLog.close();

            const sourceIntent = {
                kind: 'repository' as const,
                projectSourceId: source.source.id,
                sourceRevision: 1,
                sha: 'c'.repeat(40),
                compose: { path: 'docker-compose.yml', profiles: [], services: ['app'] },
            };
            const receiptContent = DeploymentOwnServerContentV1Schema.parse({
                sourceIntent,
                sourceMethod: 'gitIntegration',
                buildMachineId: home.machineId,
                machines: [home.machineId],
                onFailure: 'rollbackAll',
                images: [],
                machineResults: [{
                    machineId: home.machineId,
                    installationId: home.installationId,
                    actionOperationId: randomUUID(),
                    currentDeploymentId: deploymentId,
                    steps: [],
                    activation: 'succeeded',
                    health: 'healthy',
                }],
                steps: [],
                ownServer: {
                    approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
                        v: 1,
                        environmentId: environment.id,
                        environmentRevision: 1,
                        targetLinkId: link.id,
                        targetLinkRevision: 1,
                        sourceIntent,
                        manifestFingerprint: 'fixture',
                        configInputDigests: [],
                        physicalProjectName: nativeIdentity.projectName,
                        toolVersion: '2.40.1',
                        services: ['app'],
                        profiles: [],
                        bindings: [],
                        images: [],
                        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: false },
                        members: [{ machineId: home.machineId, installationId: home.installationId }],
                    }),
                    stageLogs: [stageLog.provenance],
                },
            });

            const receiptArtifact = await createE2eeArtifactForA(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, receiptContent);
            await db.deployment.create({
                data: {
                    id: deploymentId,
                    environmentId: environment.id,
                    targetLinkId: link.id,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    requestedByAccountId: home.accountId,
                    actionOperationId: randomUUID(),
                    ...receiptArtifact,
                },
            });

            const buildLogsInput = {
                serverId: home.serverId,
                environmentId: environment.id,
                deploymentId,
                targetLinkId: link.id,
                machineId: home.machineId,
                installationId: home.installationId,
                kind: 'build' as const,
                ref: 'build',
            };
            await writeStoredCredentialsForServerId(home.serverId, credentialsA);
            const sourceOriginResolver = createCurrentMachineExecutionOriginContextResolver({
                serverUrl: home.baseUrl,
                resolveCurrentMachineId: () => sourceMachineA.machineId,
                resolveCurrentServerIdentityId: () => home.serverId,
            });
            const requesterRuntimeForA = {
                bootstrap: {
                    attribution: {
                        serverId: home.serverId,
                        accountId: home.accountId,
                        machineId: sourceMachineA.machineId,
                        installationId: sourceMachineA.installationId,
                    },
                    credentials: credentialsA,
                    serverHttpBaseUrl: home.baseUrl,
                    isCurrent: async () => true,
                    getBoundSessionId: () => sessionA.id,
                    projectExternalActionAuthorization: (authorization: ExternalActionExecutionAuthorizationV1, serverIdentityId: string, signal?: AbortSignal) =>
                        projectRequesterAccountActionAuthorization({
                            authorization,
                            serverIdentityId,
                            bootstrap: {
                                credentials: credentialsA,
                                attribution: {
                                    serverId: home.serverId,
                                    accountId: home.accountId,
                                    machineId: sourceMachineA.machineId,
                                    installationId: sourceMachineA.installationId,
                                },
                                serverHttpBaseUrl: home.baseUrl,
                                isCurrent: async () => true,
                                getBoundSessionId: () => sessionA.id,
                            },
                            ...(signal ? { signal } : {}),
                        }),
                },
            } as unknown as Parameters<typeof createDaemonSessionAccountActionAuthorizationPreparer>[0]['requesterRuntime'];
            const preparer = createDaemonSessionAccountActionAuthorizationPreparer({
                credentials: credentialsA,
                requesterRuntime: requesterRuntimeForA,
                serverHttpBaseUrl: home.baseUrl,
                machineId: sourceMachineA.machineId,
                serverId: home.serverId,
                externalActionAccountId: home.accountId,
                resolveCurrentMachineExecutionOriginContext: sourceOriginResolver,
                isSessionCallerCurrent: async () => true,
                isRuntimeCurrent: () => true,
                readTrackedSessionAttribution: () => ({
                    serverId: home.serverId,
                    accountId: home.accountId,
                    machineId: sourceMachineA.machineId,
                    installationId: sourceMachineA.installationId,
                }),
            });

            const prepareBuildForA = async (requestId: string, turnId: string) => {
                const prepared = await installationBoundary.run(sourceMachineA.installation, () => preparer({
                    operation: {
                        kind: 'action.execute',
                        actionId: 'deployments.logs.read',
                        input: buildLogsInput,
                        requestId,
                        surface: 'agent',
                        witness: { kind: 'session', sessionId: sessionA.id, turnId },
                    },
                    authority: { sessionId: sessionA.id, isCurrent: async () => true },
                    isCallerCurrent: async () => true,
                    sessionActionOrigin: {
                        v: 1,
                        requestId,
                        caller: { kind: 'session', sessionId: sessionA.id, starterDepth: 0, turnDepth: 0 },
                        sourceTurnId: turnId,
                        callerPermissionMode: 'default',
                    },
                    admittedSessionOwnerRead: true,
                }));
                expect(prepared && !('ok' in prepared), JSON.stringify(prepared)).toBe(true);
                if (!prepared || 'ok' in prepared) throw new Error('Expected prepared E2EE build logs authorization');
                return prepared;
            };

            // (a) Real E2EE same-Account cross-Machine Session build logs read succeeds end-to-end
            const e2eeRequestId = randomUUID();
            const preparedE2ee = await prepareBuildForA(e2eeRequestId, 'turn-e2ee-1');
            const e2eeResult = await installationBoundary.run(sourceMachineA.installation, () => deliverAdmittedExternalActionRoot({
                authorization: preparedE2ee.authorization,
                envelope: preparedE2ee.originalActionEnvelope!,
                actionInput: buildLogsInput,
                credentials: credentialsA,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            }));
            expect(e2eeResult, JSON.stringify(e2eeResult)).toMatchObject({
                ok: true,
                result: {
                    ok: true,
                    kind: 'build',
                    environmentId: environment.id,
                    deploymentId,
                    logs: {
                        kind: 'page',
                        page: { text: expect.stringContaining('R14-E2EE-BUILD-STAGE-LOG-OK') },
                    },
                },
            });
            const observedE2ee = targetObservedAuthorizations.find(a => a.binding.requestId === e2eeRequestId);
            expect(observedE2ee?.requesterAccountContext).toBeDefined();

            // (b) Compromised-Home root claiming custodianAccountId !== accountId with sessionActionOrigin
            // MUST fail closed (`target_unavailable`) WITHOUT sealing or sending credentials
            const observedBeforeCompromised = targetObservedAuthorizations.length;
            const sealSpy = vi.fn(async () => {
                throw new Error('sealRequesterAccountContext must not be called for foreign-custodian session root');
            });
            const forgedForeignCustodianAuth: ExternalActionExecutionAuthorizationV1 = {
                ...preparedE2ee.authorization,
                binding: {
                    ...preparedE2ee.authorization.binding,
                    custodianAccountId: `acc_forged_${randomUUID()}`,
                },
            };
            Object.defineProperty(forgedForeignCustodianAuth, 'requesterAccountProjection', {
                enumerable: false,
                value: {
                    accountId: home.accountId,
                    serverId: home.serverId,
                    accountEncryptionMode: 'e2ee' as const,
                    isCurrent: async () => true,
                    sealRequesterAccountContext: sealSpy,
                },
            });
            const compromisedResult = await installationBoundary.run(sourceMachineA.installation, () => deliverAdmittedExternalActionRoot({
                authorization: forgedForeignCustodianAuth,
                envelope: preparedE2ee.originalActionEnvelope!,
                actionInput: buildLogsInput,
                credentials: credentialsA,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            }));
            expect(compromisedResult, JSON.stringify(compromisedResult)).toMatchObject({
                ok: false,
                errorCode: 'target_unavailable',
            });
            expect(sealSpy).toHaveBeenCalledTimes(0);
            expect(targetObservedAuthorizations.length).toBe(observedBeforeCompromised);

            // (c) Rogue installationPublicKey on /v1/machines/:id MUST be refused fail-closed (`installation_key_unbound`)
            // because the binding that the Account key sealed for this computer names another key
            const observedBeforeRogueKey = targetObservedAuthorizations.length;
            const rogueKeyPair = installationKeyPairFixture();
            await db.machine.update({
                where: { id: home.machineId },
                data: { installationPublicKey: new Uint8Array(rogueKeyPair.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(rogueKeyPair.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(rogueKeyPair.publicKey)) },
            });
            const rogueRequestId = randomUUID();
            const preparedRogue = await prepareBuildForA(rogueRequestId, 'turn-e2ee-rogue');
            const rogueResult = await installationBoundary.run(sourceMachineA.installation, () => deliverAdmittedExternalActionRoot({
                authorization: preparedRogue.authorization,
                envelope: preparedRogue.originalActionEnvelope!,
                actionInput: buildLogsInput,
                credentials: credentialsA,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
            }));
            expect(rogueResult, JSON.stringify(rogueResult)).toMatchObject({
                ok: false,
                errorCode: 'installation_key_unbound',
            });
            expect(targetObservedAuthorizations.length).toBe(observedBeforeRogueKey);
            expect(JSON.stringify(rogueResult)).not.toContain('R14-E2EE-BUILD-STAGE-LOG-OK');
        } finally {
            try { await targetDaemon?.close(); } finally { await home.close(); }
        }
    }), 60_000);
});

describe('Team deployment build log custody', () => {
    it('ends a running build log follow when access through the current Link is withdrawn', async () => withConfiguredDaemonTestHome({
        prefix: 'happier-chosen-deployer-logs-',
        env: { HAPPIER_ACTIVE_SERVER_ID: serverId },
    }, async () => {
        const home = await createDeploymentSocketHome({
            serverId, encryptionMode: 'e2ee', enrollPqAccount: true, credentialVariant: 'dataKey',
            prepareMachineContent: (key, metadata) =>
                createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey' }).encodeStored(metadata),
        });
        let daemon: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            const installed = readS0ControllerCredentials(home);
            if (!installed.encryption) throw new Error('Expected installed Account encryption');
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact', createIfMissing: true, expectedProfileId: configuration.activeServerId,
                descriptor: { v: 1, homeServerIdentityId: home.serverId, canonicalServerUrl: home.baseUrl,
                    revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
            });
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(() =>
                installationBoundary.getStore() ?? readS0Installation(home));
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            const chosen = await createEnrolledE2eeFixtureAccount();
            const other = await createEnrolledE2eeFixtureAccount();
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: 'Team with a chosen deployer' } });
            const teamOwner = { kind: 'team' as const, teamId: team.id };
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: home.accountId, role: 'owner' },
                { teamId: team.id, accountId: chosen.id, role: 'member' },
                { teamId: team.id, accountId: other.id, role: 'member' },
            ] });
            const projectAudience = [chosen.id, other.id].map(accountId =>
                ({ principal: { kind: 'account' as const, accountId }, level: 'view' as const }));
            const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
                serverId, requestKey: randomUUID(), name: 'Team App', owner: teamOwner, audience: projectAudience,
            }));
            if (!source.ok) throw new Error(source.error);
            const artifacts = createCredentialedAccountArtifactStore(installed);
            const environmentId = randomUUID();
            const publishContent = async (kind: string) => {
                const artifact = await runWithServerHttpBaseUrl(home.baseUrl, () => createDeploymentArtifactForHost({
                    artifacts, owner: teamOwner, projectSourceId: source.source.id, environmentId,
                    content: { header: { kind, title: 'Team App' }, body: '{}' },
                    assertCurrent: async () => {},
                }));
                return { contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.revision.headerVersion,
                    contentBodyVersion: artifact.revision.bodyVersion };
            };
            const environment = await db.deploymentEnvironment.create({ data: {
                id: environmentId, projectSourceId: source.source.id, createdByAccountId: home.accountId,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'chosen',
                controllerMachineId: home.machineId, buildMachineId: home.machineId,
                ...await publishContent('deployment-environment.v1'),
                principals: { create: { purpose: 'deploy', principalKind: 'account', principalId: chosen.id,
                    createdByAccountId: home.accountId } },
            } });
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: home.accountId, role: 'runtime',
                sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
                ...await publishContent('deployment-target-link.v1'),
                machines: { create: { machineId: home.machineId, installationId: home.installationId, position: 0, state: 'active' } },
            } });
            const currentLink = await db.deploymentTargetLink.create({ data: {
                environmentId: environment.id, createdByAccountId: home.accountId, role: 'runtime',
                sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
                predecessorTargetLinkId: link.id,
                ...await publishContent('deployment-target-link.v1'),
            } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: currentLink.id } });
            const restrictedMachine = await db.machine.update({
                where: { id: home.machineId }, data: { accessClass: 'restricted' },
            });
            if (!home.machineEncryptionKey || !restrictedMachine.dataEncryptionKey) throw new Error('Expected the Machine key');
            const recipientKey = await sealResourceRecipientEnvelopeFixture(other.id, 'machine', home.machineEncryptionKey);
            await db.machineGrant.create({ data: { machineId: home.machineId, accountId: other.id,
                principalKind: 'account', accessLevel: 'view', createdByAccountId: home.accountId } });
            await db.machineKeyEnvelope.create({ data: { machineId: home.machineId, recipientAccountId: other.id,
                encryptedDataKey: privacyKit.decodeBase64(recipientKey.encryptedDataKey),
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(restrictedMachine.dataEncryptionKey),
                recipientContentPublicKeyFingerprint: recipientKey.recipientContentPublicKeyFingerprint,
            } });
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: currentLink.contentArtifactId!,
                accountId: chosen.id, accessLevel: 'view', createdByAccountId: home.accountId } });
            const unrelated = await publishContent('deployment-environment.v1');
            await db.artifactGrant.createMany({ data: [
                { principalKind: 'account', artifactId: link.contentArtifactId!, accountId: other.id,
                    accessLevel: 'view', createdByAccountId: home.accountId },
                { principalKind: 'account', artifactId: unrelated.contentArtifactId, accountId: chosen.id,
                    accessLevel: 'view', createdByAccountId: home.accountId },
            ] });
            const readOnlyCredentials = async (accountId: string) => ({
                token: await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }),
                encryption: null,
            });
            const chosenCredentials = await readOnlyCredentials(chosen.id);
            const otherCredentials = await readOnlyCredentials(other.id);
            const receipts = createCredentialedAccountArtifactStore(chosenCredentials, { serverIdentityId: serverId,
                deploymentReceipts: { accountId: home.accountId, encryption: installed.encryption, environmentId: environment.id } });
            const deploymentId = randomUUID();
            const identity = await resolveOwnServerDeploymentIdentityForHost({
                happierHomeDir: configuration.happyHomeDir, serverId, environmentId: environment.id,
            });
            await mkdir(identity.deploymentRoot, { recursive: true });
            const sink = await openOwnServerDeploymentStageLog({ deploymentRoot: identity.deploymentRoot,
                environmentInstanceId: identity.environmentInstanceId, deploymentId,
                machineId: home.machineId, installationId: home.installationId });
            try {
                await sink.beginStep({ stepId: 'prepare' });
                sink.appendRedacted('stdout', Buffer.from('Outside the build step\n'));
                await sink.beginStep({ stepId: 'build' });
                sink.appendRedacted('stdout', Buffer.from('Building images [REDACTED]\n'));
                const sourceIntent = {
                    kind: 'repository' as const, projectSourceId: source.source.id, sourceRevision: 1,
                    sha: 'c'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: ['app'] },
                };
                const content = DeploymentOwnServerContentV1Schema.parse({
                    sourceIntent, buildMachineId: home.machineId, machines: [home.machineId],
                    onFailure: 'rollbackAll', images: [], machineResults: [], steps: [],
                    ownServer: { stageLogs: [sink.provenance], approvedInputBasis: {
                        v: 1, environmentId: environment.id, environmentRevision: 1, targetLinkId: link.id, targetLinkRevision: 1,
                        sourceIntent, manifestFingerprint: 'fixture', configInputDigests: [], physicalProjectName: identity.projectName,
                        toolVersion: '2.40.1', services: ['app'], profiles: [], bindings: [], images: [],
                        members: [{ machineId: home.machineId, installationId: home.installationId }],
                    } },
                });
                const artifact = await runWithServerHttpBaseUrl(home.baseUrl, () => receipts.create({
                    artifactId: randomUUID(), header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, environmentId: environment.id, title: 'Deployment' },
                    body: JSON.stringify(content), receiptEnvironmentOwner: teamOwner,
                }));
                await db.artifactGrant.create({ data: { principalKind: 'team', teamId: team.id,
                    artifactId: artifact.artifactId, accessLevel: 'admin', createdByAccountId: chosen.id } });
                await db.deployment.create({ data: {
                    id: deploymentId, environmentId: environment.id, targetLinkId: link.id, operation: 'deploy', state: 'running',
                    requestedByAccountId: chosen.id, requestKey: randomUUID(), actionOperationId: randomUUID(),
                    contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.revision.headerVersion,
                    contentBodyVersion: artifact.revision.bodyVersion,
                } });
                runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir, controller: pluginReloadController });
                const settledFollows: string[] = [];
                daemon = await createS0DeploymentDaemonIngress({ home, hostResourceFollow: true,
                    observeCompletedRequest(request) {
                        if (request.method.endsWith(RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW)) {
                            const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(request.params);
                            settledFollows.push(dispatch.principal.accountId);
                        }
                    },
                    createDeploymentActionDeps: () => createRequesterBoundDeploymentActionDeps({
                        credentials: installed, installedCredentials: installed, serverId, serverHttpBaseUrl: home.baseUrl,
                        machineId: home.machineId, readOperation: async () => null,
                        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                        runtime: { async acquire() { throw new Error('Build log reads do not need a Compose runtime'); } },
                    }),
                });
                const actionId = DEPLOYMENT_LOGS_READ_ACTION_ID_V1;
                const admit = async (accountId: string, token: string, sourceRevision?: string) => {
                    const target = { kind: 'machine' as const, machineId: home.machineId };
                    const binding = { serverIdentityId: serverId, accountId, actionId, requestId: randomUUID(), target,
                        authentication: { kind: 'account' as const, tokenEpoch: 0 } };
                    const input = { serverId, environmentId: environment.id, deploymentId, targetLinkId: link.id,
                        machineId: home.machineId, installationId: home.installationId, kind: 'build' as const, ref: 'build', tail: true as const };
                    const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
                    const envelope = sealExternalActionRequestV2({ writePolicy: 'invocation',
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material,
                        randomBytes: nacl.randomBytes, deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input),
                        ...(sourceRevision ? { resourceContinuation: { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
                            params: { machineId: home.machineId, subscriptionId: randomUUID(),
                                resource: { hostRead: 'deployments.logs', input, sourceRevision } } } } : {}),
                    });
                    const post = (path: string, body: unknown) => fetch(home.baseUrl + path, { method: 'POST',
                        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                    const mint = await post(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), {
                        v: 1, machineId: home.machineId, envelope,
                    });
                    const minted: unknown = await mint.json();
                    if (accountId === outsider.id) {
                        expect(mint.status).toBe(409);
                        expect(minted).toMatchObject({ code: 'target_unavailable' });
                        return null;
                    }
                    expect(mint.status, JSON.stringify(minted)).toBe(200);
                    const root = ExternalActionExecutionAuthorizationV1Schema.parse(minted);
                    expect(root.binding).toMatchObject({ accountId, custodianAccountId: home.accountId });
                    const authorization = sealManagedControllerActionCodecV1({ authorization: root, material,
                        ...installationRecipientFixture(home.keys), randomBytes: nacl.randomBytes });
                    return { request: { v: 1, machineId: home.machineId, envelope, executionAuthorization: authorization },
                        decode: (payload: unknown) => openExternalActionResponseV2({ envelope: payload, binding, request: envelope, material }) };
                };
                const read = async (token: string, accountId = chosen.id) => {
                    const admitted = await admit(accountId, token);
                    if (!admitted) throw new Error('Expected the Home to admit the chosen deployer');
                    const response = await fetch(home.baseUrl + `/v1/actions/${actionId}`, {
                        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(admitted.request),
                    });
                    const payload: unknown = await response.json();
                    expect(response.status, JSON.stringify(response.ok ? null : payload)).toBe(200);
                    return admitted.decode(payload);
                };
                const beforeRefusal = daemon.readReceivedMethods().length;
                await admit(outsider.id, (await readOnlyCredentials(outsider.id)).token);
                expect(daemon.readReceivedMethods()).toHaveLength(beforeRefusal);
                const running = await read(chosenCredentials.token);
                expect.soft(running, JSON.stringify(running)).toMatchObject({ ok: true, result: { ok: true, logs: {
                    kind: 'page', page: { text: 'Building images [REDACTED]\n' },
                } } });
                expect(daemon.readReceivedMethods().length).toBeGreaterThan(beforeRefusal);

                const logs = running?.ok && DeploymentActionOutputSchemasV1[actionId].parse(running.result);
                if (!logs || !logs.ok || logs.logs.kind !== 'page') throw new Error('Expected a running build log page');
                const sourceRevision = logs.logs.page.sourceRevision;
                const sockets: ReturnType<typeof io>[] = [];
                const open = async (accountId: string, token: string) => {
                    const watch = await admit(accountId, token, sourceRevision);
                    if (!watch) throw new Error('Expected the Home to admit the watch');
                    const socket = io(home.baseUrl, { path: '/v1/updates', transports: ['websocket'], reconnection: false,
                        auth: { token, clientType: 'user-scoped',
                            ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
                    sockets.push(socket);
                    await new Promise<void>((resolve, reject) => {
                        socket.once('connect', resolve);
                        socket.once('connect_error', reject);
                    });
                    const opened = Promise.withResolvers<void>();
                    const frames: unknown[] = [];
                    let acknowledgement: unknown;
                    const closed = callSocketRpc({ socket,
                        target: { kind: 'machine', id: home.machineId }, method: RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW,
                        params: watch.request, content: { mode: 'plain' }, timeoutMs: null,
                        onResponse: response => { acknowledgement = response; },
                        onContinuation: async raw => {
                            const frame = watch.decode(raw);
                            frames.push(frame);
                            if (frame?.ok && frame.result && typeof frame.result === 'object' && 'digest' in frame.result) opened.resolve();
                            return null;
                        },
                    });
                    let ended = false;
                    void closed.then(() => { ended = true; }, () => { ended = true; });
                    await Promise.race([opened.promise, closed.then(result => { throw new Error(JSON.stringify(result)); })]);
                    return { frames, ended: () => ended, acknowledgement: () => acknowledgement };
                };
                const invalidation = expect.objectContaining({ ok: true, result: expect.objectContaining({
                    ok: true, status: 'event', event: expect.objectContaining({ kind: 'invalidated' }),
                }) });
                const withdrawArtifact = async (artifactId: string, accountId: string) => {
                    const response = await fetch(home.baseUrl + `/v1/artifacts/${artifactId}/access/grants`, {
                        method: 'DELETE', headers: { Authorization: `Bearer ${installed.token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ artifactId, principal: { kind: 'account', accountId } }),
                    });
                    expect(response.status, await response.text()).toBe(200);
                };
                const { allowRealServerSocketBoundary, restoreServerAccountForTest } = await import(
                    '../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
                const { renderHook } = await import('../../../ui/sources/dev/testkit/hooks/renderHook');
                const { useDeploymentStepLog } = await import('../../../ui/sources/components/projects/deployments/useDeploymentStepLog');
                const { createDeploymentActions } = await import('../../../ui/sources/components/projects/deployments/deploymentActions');
                const { createNativeLogView } = await import('../../../ui/sources/components/machines/services/MachineServiceLogs');
                const { useServerCredentialAccountScopeBinding } = await import(
                    '../../../ui/sources/sync/domains/scope/useServerCredentialAccountScopes');
                const { useMemo } = await import('react');
                const { installLocalStorageMock } = await import('../../../ui/sources/auth/storage/tokenStorage.web.testHelpers');
                const browserStorage = installLocalStorageMock();
                const realSocket = allowRealServerSocketBoundary(home.baseUrl);
                let app: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
                const view = createNativeLogView();
                const reference = { environmentId: environment.id, deploymentId, targetLinkId: link.id, machineId: home.machineId,
                    installationId: home.installationId, kind: 'build', ref: 'build' } as const;
                const useLog = (appServerId: string) => {
                    const { binding: lifetime } = useServerCredentialAccountScopeBinding(appServerId);
                    const actions = useMemo(() => lifetime ? createDeploymentActions(lifetime) : null, [lifetime]);
                    return useDeploymentStepLog({ view, lifetime, serverId: appServerId, reference, readLogs: actions?.readLogs ?? null,
                        active: true, ended: false, followable: true, surfaceId: 'build-log', fileName: 'build.log',
                        containsFocus: () => true, isInputFocused: () => false });
                };
                let hook: Awaited<ReturnType<typeof renderHook<ReturnType<typeof useLog>>>> | undefined;
                let appAuthorizationRequests = 0;
                try {
                    const credentials = other.cliEncryption;
                    app = await restoreServerAccountForTest({ serverUrl: home.baseUrl, serverIdentityId: serverId,
                        retainFailedColdRestore: true, accountId: other.id, credentials: { token: otherCredentials.token, encryption: {
                            publicKey: encodeBase64(credentials.publicKey), machineKey: encodeBase64(credentials.machineKey),
                            contentRoot: encodeBase64(credentials.contentRoot),
                        } },
                        request: async (url, init) => {
                            const target = new URL(String(url));
                            if (target.pathname === bindExternalActionExecutionAuthorizationHttpPathV1(actionId)) appAuthorizationRequests++;
                            return fetch(url, init);
                        },
                    });
                    const appServerId = app.serverId;
                    hook = await renderHook(() => useLog(appServerId));
                    const viewer = hook;
                    const appLines = () => viewer.getCurrent().viewer?.lines.map(line => line.plainText);
                    await expect.poll(() => ({ lines: appLines(), failure: viewer.getCurrent().followed?.error?.code }), { timeout: 10_000 })
                        .toMatchObject({ lines: expect.arrayContaining(['Building images [REDACTED]']) });
                    await expect.poll(() => viewer.getCurrent().followed?.subscription, { timeout: 8_000 }).toBe('live');
                    let reader = await open(chosen.id, chosenCredentials.token);
                    let otherReader = await open(other.id, otherCredentials.token);
                    const custodian = await open(home.accountId, installed.token);
                    for (const watch of [reader, otherReader, custodian]) watch.frames.length = 0;
                    await withdrawArtifact(unrelated.contentArtifactId, chosen.id);
                    sink.appendRedacted('stderr', Buffer.from('Build failed: base image unavailable\n'));
                    for (const watch of [reader, otherReader, custodian]) {
                        await expect.poll(() => watch.frames).toContainEqual(invalidation);
                        expect(watch.ended()).toBe(false);
                        watch.frames.length = 0;
                    }
                    const authorizationsBeforeMachineWithdrawal = appAuthorizationRequests;
                    const machineWithdrawal = await fetch(home.baseUrl + `/v1/machines/${home.machineId}/access`, {
                        method: 'DELETE', headers: { Authorization: `Bearer ${installed.token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ principal: { kind: 'account', accountId: other.id } }),
                    });
                    expect(machineWithdrawal.status).toBe(200);
                    expect(await machineWithdrawal.json()).toMatchObject({ kind: 'removed', effectiveAccess: 'none' });
                    await expect.poll(otherReader.ended, { timeout: 2_000 }).toBe(true);
                    otherReader = await open(other.id, otherCredentials.token);
                    await expect.poll(() => appAuthorizationRequests, { timeout: 8_000 }).toBeGreaterThan(authorizationsBeforeMachineWithdrawal);
                    await expect.poll(() => viewer.getCurrent().followed?.subscription, { timeout: 8_000 }).toBe('live');
                    expect(appLines()).toContain('Building images [REDACTED]');
                    const projectChange = await fetch(home.baseUrl + `/v1/projects/sources/${source.source.id}`, {
                        method: 'PATCH', headers: { Authorization: `Bearer ${installed.token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ serverId, sourceId: source.source.id, expectedRevision: source.source.revision,
                            patch: { audience: projectAudience.slice(1) } }),
                    });
                    expect(projectChange.status, await projectChange.text()).toBe(200);
                    await expect.poll(reader.ended, { timeout: 2_000 }).toBe(true);
                    reader = await open(chosen.id, chosenCredentials.token);
                    if (otherReader.ended()) otherReader = await open(other.id, otherCredentials.token);
                    const updated = await read(chosenCredentials.token);
                    expect(updated).toMatchObject({ ok: true, result: { ok: true, logs: {
                        kind: 'page', page: { text: 'Building images [REDACTED]\nBuild failed: base image unavailable\n' },
                    } } });
                    const authorizationsBeforeChange = appAuthorizationRequests;
                    await withdrawArtifact(currentLink.contentArtifactId!, chosen.id);
                    await expect.poll(reader.ended, { timeout: 2_000 }).toBe(true);
                    expect(reader.acknowledgement()).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
                    await expect.poll(() => settledFollows.filter(accountId => accountId === chosen.id)).toHaveLength(2);
                    expect(settledFollows).not.toContain(home.accountId);
                    // An already-sent invalidation is content-free. Check the next append after closure.
                    reader.frames.length = 0;
                    await expect.poll(otherReader.ended, { timeout: 2_000 }).toBe(true);
                    const reopened = await open(other.id, otherCredentials.token);
                    await expect.poll(() => appAuthorizationRequests, { timeout: 8_000 }).toBeGreaterThan(authorizationsBeforeChange);
                    await expect.poll(() => viewer.getCurrent().followed?.subscription, { timeout: 8_000 }).toBe('live');
                    expect(appLines()).toContain('Building images [REDACTED]');
                    sink.appendRedacted('stdout', Buffer.from('After share change\n'));
                    await expect.poll(appLines, { timeout: 5_000 }).toContain('After share change');
                    for (const watch of [reopened, custodian]) {
                        await expect.poll(() => watch.frames).toContainEqual(invalidation);
                        expect(watch.ended()).toBe(false);
                    }
                    expect(await read(otherCredentials.token, other.id)).toMatchObject({ ok: true, result: { ok: true, logs: {
                        kind: 'page', page: { text: expect.stringContaining('After share change\n') },
                    } } });
                    expect(reader.frames).toEqual([]);
                    await expect(admit(chosen.id, chosenCredentials.token, sourceRevision))
                        .rejects.toThrow('target_unavailable');
                    await withdrawArtifact(link.contentArtifactId!, other.id);
                    await expect.poll(reopened.ended, { timeout: 2_000 }).toBe(true);
                    await expect(admit(other.id, otherCredentials.token, sourceRevision)).rejects.toThrow('target_unavailable');
                    expect(custodian.ended()).toBe(false);
                    await expect.poll(() => viewer.getCurrent().followed?.error?.code, { timeout: 8_000 }).toBe('target_unavailable');
                    const authorizationsAfterRefusal = appAuthorizationRequests;
                    await new Promise(resolve => setTimeout(resolve, 1_100));
                    expect(appAuthorizationRequests).toBe(authorizationsAfterRefusal);
                    expect(appLines()).toContain('After share change');
                } finally {
                    await hook?.unmount();
                    await app?.dispose();
                    realSocket.dispose();
                    browserStorage.restore();
                    for (const socket of sockets) socket.disconnect();
                }
                await sink.close();
                await db.deployment.update({ where: { id: deploymentId }, data: { state: 'failed' } });
                const failed = await read(installed.token, home.accountId);
                expect(failed, JSON.stringify(failed)).toMatchObject({ ok: true, result: { ok: true, logs: {
                    kind: 'page', page: { text: 'Building images [REDACTED]\nBuild failed: base image unavailable\nAfter share change\n' },
                } } });
            } finally {
                await sink.close();
            }
        } finally {
            try { await daemon?.close(); } finally {
                try { await runtime?.dispose(); } finally { await home.close(); }
            }
        }
    }), 150_000);
});

describe('Environment service log follow', () => {
    it('releases the service log follow when Project access is withdrawn', async () => withConfiguredDaemonTestHome({
        prefix: 'happier-service-logs-', env: { HAPPIER_ACTIVE_SERVER_ID: serverId },
    }, async () => {
        const home = await createDeploymentSocketHome({ serverId, encryptionMode: 'plain' });
        let daemon: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            const ownerAccountId = home.accountId;
            const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
            const principal = { kind: 'account' as const, accountId: requester.id };
            await db.userRelationship.createMany({ data: [
                { fromUserId: ownerAccountId, toUserId: requester.id, status: 'friend' },
                { fromUserId: requester.id, toUserId: ownerAccountId, status: 'friend' },
            ] });
            const target = { serverId, machineId: home.machineId };
            const authentication = { kind: 'account' as const, authority: 'present_user' as const, signIn: 'new' as const };
            const ownerToken = await auth.createToken(ownerAccountId, undefined, authentication);
            const requesterToken = await auth.createToken(requester.id, undefined, authentication);
            const call = (path: string, method: string, body: unknown, token = ownerToken) => fetch(home.baseUrl + path, { method,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const machineAccess = `/v1/machines/${home.machineId}/access`;
            const granted = await call(machineAccess, 'PUT', { principal, level: 'view' });
            expect(granted.status, await granted.text()).toBe(200);
            const source = await inTx(tx => createProjectSourceInTx(tx, ownerAccountId, {
                serverId, requestKey: randomUUID(), name: 'Project', audience: [{ principal, level: 'view' }],
            }));
            if (!source.ok) throw new Error(source.error);
            const env = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: ownerAccountId, controllerMachineId: home.machineId,
                purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            const actionId = MACHINE_SERVICE_LOGS_READ_ACTION_ID;
            for (const accountId of [ownerAccountId, requester.id]) {
                const actionsSettingsV1 = setScopedActionApprovalPreference({
                    actionId, scope: { kind: 'environment', environmentId: env.id }, surface: 'ui',
                    mode: 'waived', settings: normalizeActionsSettingsV1(undefined),
                });
                await db.account.update({ where: { id: accountId }, data: { settingsVersion: 1,
                    settings: storePlainAccountSettingsDbValue({ accountId, content: { t: 'plain', v: { actionsSettingsV1 } } }),
                } });
            }
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact', createIfMissing: true, expectedProfileId: configuration.activeServerId,
                descriptor: { v: 1, homeServerIdentityId: home.serverId, canonicalServerUrl: home.baseUrl,
                    revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
            });
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(() =>
                installationBoundary.getStore() ?? readS0Installation(home));
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
            const document = 'services:\n  web:\n    image: example/web\n';
            const deploymentId = randomUUID();
            const installationId = home.installationId;
            const deploymentRoot = join(runtime.happyHomeDir, 'deployments');
            const artifactDirectory = join(runtime.happyHomeDir, 'artifacts');
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
                return { environmentId: env.id, environmentInstanceId: env.id, deploymentId, ...target,
                    installationId, deploymentRoot, artifactDirectory, definition: { kind: 'stored' as const,
                        contentRevision: 1, document, composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
                        profiles: [], services: ['web'] }, async assertCurrent() {} };
            } });
            const release = await materializer.materialize({ environmentId: env.id, deploymentId });
            await release.commit();
            const serviceId = `${env.id}/web`;
            const sourceRevision = 'web';
            let text = 'initial output\n';
            const native = () => ({ kind: 'page' as const, page: { sourceRevision, text,
                nextCursor: { sourceRevision, token: String(text.length) }, truncated: false } });
            let watcher: ((event: ManagedServiceNativeLogResultV1) => void) | undefined;
            let disposals = 0;
            const handle = await runtime.registry.projectManagedServices.superviseProject({ kind: 'environment', ...target,
                environmentId: env.id, environmentInstanceId: env.id, deploymentId, release, composeService: 'web', serviceId,
                specIdentity: serviceId, isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [] },
                processSpec: { mode: { kind: 'native', builtinLifecycle: {
                    async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
                    async stop() { return { status: 'stopped' }; },
                    async logs(request) {
                        if (request.kind !== 'watch') return native();
                        watcher = request.emit;
                        return { async dispose() { disposals++; watcher = undefined; } };
                    },
                } } } });
            const metadata = { status: 'ready' as const, metadataVersion: 1, metadata: { serviceWatchesV1: { v: 1 as const, watches: [] } } };
            const services = createMachineServicesRuntime({ target, readMetadata: () => metadata,
                captureMetadataPort: () => ({ read: async () => metadata, compareAndSwap: async () => ({ status: 'unavailable' }) }) });
            daemon = await createS0DeploymentDaemonIngress({ home, hostResourceFollow: true, machineServiceAction: services.execute });
            const mint = async (accountId: string, token: string, observe: boolean) => {
                const input = { ...target, serviceId };
                const binding = { serverIdentityId: home.serverId, accountId, actionId, requestId: randomUUID(),
                    target: { kind: 'machine' as const, machineId: home.machineId },
                    authentication: { kind: 'account' as const, tokenEpoch: 0 } };
                const envelope = { v: 1, requestId: binding.requestId, target: binding.target, input,
                    ...(observe ? { resourceContinuation: { method: RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN,
                        params: { machineId: home.machineId, subscriptionId: randomUUID(),
                            resource: { hostRead: 'machines.services.logs', input, expectedGeneration: handle.instanceId, sourceRevision } } } } : {}),
                };
                const request = { v: 1, machineId: home.machineId, envelope };
                const response = await call(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), 'POST', request, token);
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                const signed = ExternalActionExecutionAuthorizationV1Schema.parse(body);
                const { installationRecipient: _mintOnly, ...authorization } = signed;
                let executionAuthorization = authorization;
                if (accountId !== ownerAccountId) {
                    const portable = await call('/v1/account/sign-ins/other-computer', 'POST', { machineId: home.machineId }, token);
                    const credentials = await portable.json();
                    expect(portable.status).toBe(200);
                    const recipient = await readAuthorizationRecipientV1(signed);
                    if (!recipient) throw new Error('Missing admitted recipient');
                    executionAuthorization = sealExternalActionRequesterAccountContextV1({ ...recipient, authorization,
                        credentials: { token: credentials.token }, purpose: { kind: 'external_action' },
                        randomBytes: nacl.randomBytes });
                }
                return { request: { ...request, executionAuthorization }, decode: (payload: unknown) => {
                    const response = parseExternalActionResponseEnvelopeV1(payload);
                    if (!response) throw new Error('Expected a service log response');
                    return readExternalActionResponseExecutionV1(response);
                } };
            };
            const read = async (accountId: string, token: string) => {
                const invocation = await mint(accountId, token, false);
                const response = await call(`/v1/actions/${actionId}`, 'POST', invocation.request, token);
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                return invocation.decode(body);
            };
            const initial = await read(requester.id, requesterToken);
            expect(initial, JSON.stringify(initial)).toMatchObject({ ok: true, result: { kind: 'page', page: { text } } });
            const request = await mint(requester.id, requesterToken, true);
            const socket = io(home.baseUrl, { path: '/v1/updates', transports: ['websocket'], reconnection: false,
                auth: { token: requesterToken, clientType: 'user-scoped',
                    ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
            try {
                await new Promise<void>((resolve, reject) => {
                    socket.once('connect', resolve);
                    socket.once('connect_error', reject);
                });
                const opened = Promise.withResolvers<void>();
                const frames: unknown[] = [];
                const active = callSocketRpc({ socket, target: { kind: 'machine', id: home.machineId },
                    method: RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW, params: request.request, content: { mode: 'plain' }, timeoutMs: null,
                    onContinuation: async raw => {
                        const frame = request.decode(raw);
                        frames.push(frame);
                        if (frame?.ok && frame.result && typeof frame.result === 'object' && 'digest' in frame.result) opened.resolve();
                        return null;
                    },
                });
                let ended = false;
                void active.then(() => { ended = true; }, () => { ended = true; });
                await Promise.race([opened.promise, active.then(result => { throw new Error(JSON.stringify(request.decode(result))); })]);
                text = 'before withdrawal\n';
                watcher?.(native());
                await expect.poll(() => JSON.stringify(frames)).toContain('invalidated');
                const before = await read(requester.id, requesterToken);
                expect(before, JSON.stringify(before)).toMatchObject({ ok: true, result: { kind: 'page', page: { text } } });
                const revoked = await call(`/v1/projects/sources/${source.source.id}`, 'PATCH', {
                    serverId, sourceId: source.source.id, expectedRevision: source.source.revision, patch: { audience: [] },
                });
                expect(revoked.status, await revoked.text()).toBe(200);
                await expect.poll(() => ({ ended, disposals }), { timeout: 2_000 }).toEqual({ ended: true, disposals: 1 });
                expect(watcher).toBeUndefined();
                frames.length = 0;
                text = 'after follow ended\n';
                expect(await read(ownerAccountId, ownerToken)).toMatchObject({ ok: true, result: { kind: 'page', page: { text } } });
                expect(frames).toEqual([]);
            } finally { socket.disconnect(); }
        } finally {
            try { await daemon?.close(); } finally {
                try { await runtime?.dispose(); } finally { await home.close(); }
            }
        }
    }), 60_000);
});

describe('D39: a Team member’s Agent Session reads Environment telemetry from another person’s collector', () => {
    it('withholds the collector read until the requester approves and refuses a different Environment', async () => withConfiguredDaemonTestHome({
        prefix: 'happier-d39-telemetry-',
        env: { HAPPIER_ACTIVE_SERVER_ID: serverId },
    }, async () => {
        let memberSession: Readonly<{ id: string; machineId: string }> | null = null;
        const home = await createDeploymentSocketHome({
            encryptionMode: 'plain',
            serverId,
            configureApp: app => {
                registerSessionListingRoutes(app);
                registerSessionLookupByTagsRoute(app);
                (app as unknown as { resolveCurrentSessionMachine: unknown }).resolveCurrentSessionMachine = async ({ sessionId }: Readonly<{ sessionId: string }>) =>
                    sessionId === memberSession?.id ? memberSession.machineId : null;
            },
        });
        let collector: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
        const sessionLifetime = new AbortController();
        try {
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact', createIfMissing: true, expectedProfileId: configuration.activeServerId,
                descriptor: { v: 1, homeServerIdentityId: home.serverId, canonicalServerUrl: home.baseUrl, revision: 1,
                    endpoints: [{ kind: 'https', url: home.baseUrl }] },
            });
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
                () => installationBoundary.getStore() ?? readS0Installation(home),
            );

            const member = await createAccountWithMachine({ hostName: 'member-session-host' });
            const terminal = await auth.createToken(member.account.id, undefined, {
                kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const memberCredentials = decodeStoredCredentials(encodeStoredCredentials({ token: terminal, encryption: null }));
            if (!memberCredentials) throw new Error('Expected valid stored credentials');
            await writeStoredCredentialsForServerId(home.serverId, memberCredentials);
            const settings = storePlainAccountSettingsDbValue({ accountId: member.account.id,
                content: { t: 'plain', v: { actionsSettingsV1: { v: 1, actions: {
                    [DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] },
                } } } } });
            await db.account.update({ where: { id: member.account.id }, data: { settings, settingsVersion: 1 } });
            const session = await db.session.create({ data: { accountId: member.account.id, tag: `d39-${randomUUID()}`,
                metadata: JSON.stringify({ host: 'member-session-host', path: '/tmp', machineId: member.machineId }),
                encryptionMode: 'plain', active: true, lastActiveAt: new Date() } });
            await db.accessKey.create({ data: { sessionId: session.id, machineId: member.machineId,
                accountId: member.account.id, data: 'opaque-d39-session-key' } });
            memberSession = { id: session.id, machineId: member.machineId };

            const team = await db.team.create({ data: { name: 'Telemetry readers' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: home.accountId, role: 'owner' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: member.account.id, role: 'member' } });
            const createEnvironment = async (name: string, audience: Parameters<typeof createProjectSourceInTx>[2]['audience']) => {
                const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
                    serverId: home.serverId, requestKey: randomUUID(), name, audience }));
                if (!source.ok) throw new Error(source.error);
                return await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                    createdByAccountId: home.accountId, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                    controllerMachineId: home.machineId, telemetryMachineId: home.machineId,
                    ...await home.createContentArtifact({}, 'deployment-environment.v1') } });
            };
            const shared = await createEnvironment('Shared', [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }]);
            const unshared = await createEnvironment('Unshared', []);

            const action = parseQualifiedPluginActionId(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1);
            if (!action) throw new Error('Expected the published collector Action identity');
            const executed: Array<Readonly<{ input: unknown; installationId: string | undefined }>> = [];
            const received: ExternalActionExecutionAuthorizationV1[] = [];
            let olderHomeRequestId: string | undefined;
            let omittedSourceFromOlderHome = false;
            const plugin = definePlugin({ id: action.pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
                actions: { [action.localId]: { title: 'Read captured queries', scopes: ['global'], surfaces: ['agent'],
                    dangerLevel: 'safe', readOnly: true, confirmation: { title: 'Read captured queries?' },
                    inputSchema: { type: 'object', required: ['source', 'page'],
                        properties: { source: { type: 'object' }, page: { type: 'object' } } },
                    resultSchema: { type: 'object', required: ['ok', 'items'],
                        properties: { ok: { type: 'boolean' }, items: { type: 'array', items: { type: 'object' } } } },
                    run: async input => {
                        executed.push({ input, installationId: installationBoundary.getStore()?.installationId });
                        return { ok: true, items: [{ id: 'shared-query' }] };
                    },
                } },
            });
            const readRuntimeMachineId = () => installationBoundary.getStore()?.installationId === member.installationId
                ? member.machineId : home.machineId;
            const sourceOrigin = async () => ({ machineId: member.machineId, serverIdentityId: home.serverId });
            runtime = await createAuthoredAdmittedPluginRuntimeFixture({
                happyHomeDir: configuration.happyHomeDir, controller: pluginReloadController,
                plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
                    instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
                resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
                runtimeOptions: { scopedActionRuntime: { credentials: memberCredentials, actionsSettingsProvider: createActionSettingsProvider() },
                    resolveCurrentMachineId: readRuntimeMachineId,
                    resolveCurrentMachineExecutionOriginContext: async () => ({
                        machineId: readRuntimeMachineId(), serverIdentityId: home.serverId }) },
            });
            collector = await createS0DeploymentDaemonIngress({
                home,
                observeReceivedRequest: async request => {
                    const params = request.params as Record<string, unknown> | undefined;
                    const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(params?.executionAuthorization);
                    if (!parsed.success) return;
                    received.push(parsed.data);
                    if (params && parsed.data.binding.requestId === olderHomeRequestId && params.sessionCollectorSource !== undefined) {
                        // Previous Home versions omitted this field from otherwise authenticated frames.
                        omittedSourceFromOlderHome = delete params.sessionCollectorSource;
                    }
                },
            });

            const attribution = { serverId: home.serverId, accountId: member.account.id,
                machineId: member.machineId, installationId: member.installationId };
            const bootstrap = { credentials: memberCredentials, attribution, serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true, getBoundSessionId: () => session.id };
            const prepare = createDaemonSessionAccountActionAuthorizationPreparer({
                credentials: memberCredentials,
                requesterRuntime: { bootstrap: { ...bootstrap,
                    projectExternalActionAuthorization: (authorization: ExternalActionExecutionAuthorizationV1, serverIdentityId: string, signal?: AbortSignal) =>
                        projectRequesterAccountActionAuthorization({ authorization, serverIdentityId, bootstrap, ...(signal ? { signal } : {}) }),
                } } as unknown as Parameters<typeof createDaemonSessionAccountActionAuthorizationPreparer>[0]['requesterRuntime'],
                serverHttpBaseUrl: home.baseUrl, machineId: member.machineId, serverId: home.serverId,
                externalActionAccountId: member.account.id,
                resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
                    serverUrl: home.baseUrl, resolveCurrentMachineId: () => member.machineId,
                    resolveCurrentServerIdentityId: () => home.serverId }),
                isSessionCallerCurrent: async () => true, isRuntimeCurrent: () => true,
                readTrackedSessionAttribution: () => attribution,
            });
            const outsideJourney = <T,>(): T => {
                const refuse = () => { throw new Error('D39 crossed an unrelated process boundary'); };
                return new Proxy(refuse, { get: refuse }) as T;
            };
            const isSessionCallerCurrent = async () => !sessionLifetime.signal.aborted;
            const makeExecutor = createDaemonExternalActionExecution({
                params: { credentials: memberCredentials, machineId: member.machineId, serverId: home.serverId,
                    serverBaseUrl: home.baseUrl, getApiMachineForSessions: () => null,
                    resolveCurrentMachineExecutionOriginContext: sourceOrigin },
                requiresPortableSessionSpawnServerIdentity: () => false,
                requesterAccountOperationContext: createRequesterAccountOperationContext({ machineId: member.machineId,
                    custodianAccountId: member.account.id, installationIdentity: member.installation }),
                acquireDaemonPluginRuntimeRegistryLease: () => pluginReloadController.acquireRuntimeRegistry(),
                shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
                isSessionCallerCurrent,
                externalActionApprovalExecutionOriginCurrentness: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
                    credentials: memberCredentials, machineId: member.machineId, serverId: home.serverId, serverApiUrl: home.baseUrl,
                    resolveCurrentMachineExecutionOriginContext: sourceOrigin, isSessionCallerCurrent }),
                externalActionIngressOwner: undefined, externalActionContributedApprovalReplay: null,
                observeContributedPluginExecution: outsideJourney(), relayDiscussionAgentPublication: outsideJourney(),
                externalActionInstallationIdentity: member.installation, ownerRemainder: outsideJourney(),
                isRuntimePublicationQuiescing: () => false, pluginRuntimeController: pluginReloadController,
                connectedAccountRequestAuthRegistry: outsideJourney(), requireConnectedAccountRequestAuthHttpPort: outsideJourney(),
                localServicesActionFeatureGate: outsideJourney(), localServicesRuntimeActionRoutes: outsideJourney(),
                localServicesRuntime: outsideJourney(),
                externalActionContributedInvoker: createDaemonExternalActionContributedInvoker(),
                externalActionContributedDefinitionLister: createDaemonExternalActionContributedDefinitionLister(),
                externalActionTranscriptFollowLeaseRegistry: null,
            });
            const issuer = createDaemonSessionAccountActionExecutor({
                credentials: memberCredentials, token: terminal, machineId: member.machineId,
                serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, readAccountEncryptionMode: async () => 'plain',
                prepareExternalActionAuthorization: prepare,
                createExecutor: (depth, current, publication, placement) => makeExecutor(
                    memberCredentials, depth, current, undefined, null, undefined, undefined, undefined, publication, placement),
            });
            const caller = { kind: 'session' as const, sessionId: session.id, starterDepth: 0, turnDepth: 0 };
            const read = (environmentId: string) => {
                const requestId = randomUUID();
                const input = { source: { kind: 'environment', serverId: home.serverId, environmentId }, page: { limit: 3 } };
                const result = installationBoundary.run(member.installation, () => runWithServerHttpBaseUrl(home.baseUrl,
                    () => issuer({ kind: 'action.execute', actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action, input },
                        requestId, surface: 'agent', witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1,
                            userMessageSeqs: [1], workDepth: 0, agentStartCaller: caller, callerPermissionMode: 'read-only' } },
                    { sessionId: session.id, isCurrent: isSessionCallerCurrent, signal: sessionLifetime.signal })));
                return { requestId, input, result };
            };

            const refused = await read(unshared.id).result;
            expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            expect(received).toHaveLength(0);

            // Before the approved relay leaves, deliver its exact body signed by the collector Machine's own
            // key instead of the Session's installation. Home stamps no collector source, so nothing runs.
            const deliver = relayDelivery.deliverExternalActionRequest;
            let targetSignedRelay: Readonly<{ result: unknown; delivered: number; executed: number }> | undefined;
            // Changes Home state after approval, immediately before a new source-signed relay leaves.
            let beforeSourceRelay: (() => Promise<void>) | undefined;
            vi.spyOn(relayDelivery, 'deliverExternalActionRequest').mockImplementation(async input => {
                const body = input.body as { executionAuthorization?: ExternalActionExecutionAuthorizationV1 };
                const authorization = body.executionAuthorization;
                if (!targetSignedRelay && authorization?.binding.telemetryCollectorCodec && authorization.binding.sessionActionOrigin) {
                    const root = authorization.binding;
                    const [delivered, ran] = [received.length, executed.length];
                    const result = await deliver({ ...input, headers: { ...input.headers,
                        ...createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: root.actionId, target: root.target,
                            installationId: home.installationId, method: 'POST', path: `/v1/actions/${root.actionId}`, body: input.body,
                            privateKey: encodeBase64(home.keys.secretKey, 'base64url') }) } });
                    targetSignedRelay = { result, delivered: received.length - delivered, executed: executed.length - ran };
                }
                if (authorization?.binding.telemetryCollectorCodec && beforeSourceRelay) {
                    const change = beforeSourceRelay;
                    beforeSourceRelay = undefined;
                    await change();
                }
                return await deliver(input);
            });
            const admitted = read(shared.id);
            const store = createCliApprovalsArtifactStore({ credentials: member.credentials,
                serverId: home.serverId, serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl });
            const waitForApproval = (pending: ReturnType<typeof read>) => Promise.race([
                pending.result.then(result => ({ kind: 'settled' as const, result })),
                vi.waitFor(async () => {
                    const rows = await db.artifact.findMany({ where: { accountId: member.account.id }, select: { id: true } });
                    for (const row of rows) {
                        const request = await runWithServerHttpBaseUrl(home.baseUrl, () => store.targetActionApprovalsGet({ artifactId: row.id }));
                        if (request?.status === 'open' && request.executionOriginV1?.requestId === pending.requestId)
                            return { kind: 'approval' as const, artifactId: row.id };
                    }
                    throw new Error('Waiting for the requester’s qualified Action approval');
                }, { timeout: 15_000 }),
            ]);
            const waiting = await waitForApproval(admitted);
            expect(received, JSON.stringify(waiting)).toHaveLength(0);
            expect(executed).toHaveLength(0);
            expect(waiting, JSON.stringify(waiting)).toMatchObject({ kind: 'approval' });
            if (waiting.kind !== 'approval') throw new Error('Missing requester approval');

            const decide = createTargetActionApprovalDecision({
                read: artifactId => runWithServerHttpBaseUrl(home.baseUrl, () => store.targetActionApprovalsGet({ artifactId })),
                update: args => runWithServerHttpBaseUrl(home.baseUrl, () => store.targetActionApprovalsUpdate(args)),
            });
            const approve = async (artifactId: string) => {
                expect(await decide({ artifactId, decision: 'approve',
                    context: { surface: 'ui', authority: 'present_user', runtimeAccountId: member.account.id } }))
                    .toMatchObject({ ok: true });
            };
            await approve(waiting.artifactId);
            const result = await admitted.result;
            expect(targetSignedRelay, JSON.stringify(targetSignedRelay)).toMatchObject({
                result: { ok: false, errorCode: 'action_forbidden' }, delivered: 0, executed: 0 });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true, items: [{ id: 'shared-query' }] } });
            expect(executed).toEqual([{ input: admitted.input, installationId: home.installationId }]);
            expect(received).toHaveLength(1);
            expect(received[0]?.binding).toMatchObject({ accountId: member.account.id, requestId: admitted.requestId,
                sessionActionOrigin: { caller }, sessionActionSource: { machineId: member.machineId, installationId: member.installationId } });
            expect(openExternalActionRequesterAccountContextV1({ authorization: received[0]!, machineId: home.machineId,
                installationId: home.installationId, serverIdentityId: home.serverId, installationXWing: installationXWingFixture(home.keys.secretKey),
                purpose: { kind: 'external_action' } })).toBeNull();

            const olderHomeRead = read(shared.id);
            olderHomeRequestId = olderHomeRead.requestId;
            const olderHomeApproval = await waitForApproval(olderHomeRead);
            if (olderHomeApproval.kind !== 'approval') throw new Error('Missing approval for the older Home control');
            await approve(olderHomeApproval.artifactId);
            const olderHomeResult = await olderHomeRead.result;
            expect(olderHomeResult, JSON.stringify(olderHomeResult)).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
            expect(omittedSourceFromOlderHome).toBe(true);
            expect(received).toHaveLength(2);
            expect(executed).toHaveLength(1);

            // Each new relay is admitted at Home. A Session that stopped after it asked keeps the request its
            // person approves; signing out everywhere stops it before dispatch.
            const approvedAfter = async (change: () => Promise<void>) => {
                const pending = read(shared.id);
                const approval = await waitForApproval(pending);
                if (approval.kind !== 'approval') throw new Error('Missing approval for the admission control');
                beforeSourceRelay = change;
                await approve(approval.artifactId);
                return { result: await pending.result, delivered: received.length, executed: executed.length };
            };
            const liveSession = memberSession;
            const disconnected = await approvedAfter(async () => { memberSession = null; });
            memberSession = liveSession;
            expect(disconnected, JSON.stringify(disconnected)).toMatchObject({ result: { ok: true }, delivered: 3, executed: 2 });
            const revoked = await approvedAfter(async () => { await auth.signOutEverywhere(member.account.id); });
            expect(revoked, JSON.stringify(revoked)).toMatchObject({ result: { ok: false }, delivered: 3, executed: 2 });
        } finally {
            sessionLifetime.abort();
            try { await collector?.close(); } finally {
                try { await runtime?.dispose(); } finally { await home.close(); }
            }
        }
    }), 60_000);
});
