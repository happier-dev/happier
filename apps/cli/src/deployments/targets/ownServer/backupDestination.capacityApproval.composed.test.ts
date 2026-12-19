import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, type ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { resolveDeploymentCreationDefaultsV1, RESTIC_RUNTIME_V1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentSocketHome } from '../../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { db } from '../../../../../server/sources/storage/db';
import { plugin } from '../../../../../../packages/plugins/backup-destinations/src/manifest';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as externalActionAuthorization from '@/api/externalActionExecutionAuthorization';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import type { RpcHandlerMap } from '@/api/rpc/types';
import { configuration as cliConfiguration } from '@/configuration';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '@/daemon/externalActions/approvalExecutionAuthorization';
import * as installationStore from '@/daemon/identity/store';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDeploymentBackupConfigureActionForHost } from '@/deployments/actions/backupConfigure';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0Installation } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { createDaemonStorageRoutes, registerDaemonStorageRpcHandlers } from '@/rpc/handlers/storage';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider, createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createStoragePolicyFixture } from '@/storage/storagePolicy.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { StoredCredentials } from '@/persistence';
import { executeDeploymentBackupConfigurationNativeForHost } from './backupConfigurationNative';
import { createPrepareDeploymentBackupConfigurationDestinationForHost } from './backupDestination';
import { installRestoreBoundary } from './nativeRestore.testkit';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';

afterEach(() => vi.restoreAllMocks());

// The fixtures share the server process's canonical Home identity cache.
const serverId = `srv_${randomUUID().replaceAll('-', '')}`;

async function runAgentSessionConfigureScenario(options: Readonly<{
    grantRuntimeMachineAccess: boolean;
    requireStorageCapacityAsk: boolean;
    /** When true, parent admission captures an allowing snapshot before Home updates to Ask. */
    enableAskAfterParentAdmission?: boolean;
    intent: 'test' | 'save';
}>) {
    return await withConfiguredDaemonTestHome({
        prefix: 'happier-backup-capacity-single-owner-',
    }, async () => {
        let agentSessionOrigin: { accountId: string; sessionId: string; machineId: string } | undefined;
        const home = await createDeploymentSocketHome({
            encryptionMode: 'plain',
            serverId,
            configureApp(app) {
                sessionRoutes(app);
                app.resolveCurrentSessionMachine = async request => request.accountId === agentSessionOrigin?.accountId
                    && request.sessionId === agentSessionOrigin?.sessionId ? agentSessionOrigin.machineId : null;
            },
        });
        let daemon: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
        const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{
                manifest: plugin.manifest,
                files: { [requireDaemonEntrypoint(plugin.manifest)]: 'export function activate() {}', 'package.json': '{"type":"module"}' },
                instantiateCommittedModule: () => ({ activate: plugin.activate }),
            }],
            async resolveContributes(happyHomeDir) {
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
                }));
            },
        });
        const nativeEnvironment = createEnvKeyScope(['PATH']);
        const daemonWorkLifetime = new AbortController();
        const storageIdentity = {
            serverId: home.serverId,
            machineId: home.machineId,
            installationId: home.installationId,
            custodianAccountId: home.accountId,
        };
        const storageRoutes = createDaemonStorageRoutes({
            target: () => storageIdentity,
            readOwnSessionIds: () => new Set(),
            deps: async () => ({
                resourcesPolicy: await createStoragePolicyFixture(),
                catalog: { happyHomeDir: home.baseDir, activeServerDir: home.baseDir },
                readVolumes: () => [],
                nowMs: () => 1700000000000,
                readFilesystemCapacity: async () => ({ bavail: 1024, bsize: 4096 }),
            }),
        });
        const storageHandlers: RpcHandlerMap = new Map();
        registerDaemonStorageRpcHandlers({ registerHandler(method, handler) { storageHandlers.set(method, handler); } }, storageRoutes);
        try {
            await adoptServerProfileHomeConnectionDescriptor({
                observation: 'exact',
                createIfMissing: true,
                expectedProfileId: cliConfiguration.activeServerId,
                descriptor: {
                    v: 1,
                    homeServerIdentityId: serverId,
                    canonicalServerUrl: home.baseUrl,
                    revision: 1,
                    endpoints: [{ kind: 'https', url: home.baseUrl }],
                },
            });
            const controllerSeed = new Uint8Array(32).fill(71);
            const controllerKeys = nacl.sign.keyPair.fromSeed(controllerSeed);
            const controllerInstallation = {
                version: 1 as const,
                installationId: 'controller-installation',
                publicKey: Buffer.from(controllerKeys.publicKey).toString('base64url'),
                privateKey: Buffer.from(controllerKeys.secretKey).toString('base64url'),
                createdAt: 1,
            };
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
                () => installationBoundary.getStore() ?? readS0Installation(home));

            const resolveCurrentMachineExecutionOriginContext = createCurrentMachineExecutionOriginContextResolver({
                serverUrl: home.baseUrl,
                resolveCurrentMachineId: () => home.machineId,
                resolveCurrentServerIdentityId: () => home.serverId,
            });
            daemon = await createS0DeploymentDaemonIngress({
                home,
                createExternalActionExecutor: ({ credentials: scopedCredentials, requester, ingress }) =>
                    createCliActionExecutorFromCredentials({
                        credentials: scopedCredentials,
                        readCredentials: async () => scopedCredentials,
                        machineId: home.machineId,
                        serverId: home.serverId,
                        serverIdentityId: home.serverId,
                        serverApiUrl: home.baseUrl,
                        externalActionMachineInstallationId: home.installationId,
                        externalActionMachineRequestPrivateKey: home.keys.secretKey,
                        prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
                            machineId: home.machineId,
                            serverId: home.serverId,
                            serverBaseUrl: home.baseUrl,
                            resolveCurrentMachineExecutionOriginContext,
                            requesterAccountContext: requester,
                            prepareRequesterAccountContext: ingress.prepareRequesterAccountContext,
                            daemonWorkSignal: daemonWorkLifetime.signal,
                        }),
                        machineActionDirectTargetTransport: {
                            machineId: home.machineId,
                            invoke: async (method, request, invokeOptions) => {
                                const handler = storageHandlers.get(method);
                                if (!handler) throw new Error(`Unexpected direct RPC method: ${method}`);
                                return await handler(request, {
                                    signal: invokeOptions?.signal ?? new AbortController().signal,
                                    callerAuthority: 'account_automation',
                                    machineAdmission: {
                                        ...storageIdentity,
                                        actorAccountId: requester?.authorization.binding.accountId ?? home.accountId,
                                        role: 'manage',
                                        encryptionMode: 'plain',
                                    },
                                });
                            },
                        },
                        ...(requester ? {
                            actionsSettingsProvider: createSnapshotActionSettingsProvider(
                                () => {
                                    const snapshot = requester.savedSecretOperationContext.readSnapshot();
                                    if (!snapshot) throw new Error('requester_account_context_retired');
                                    return snapshot;
                                },
                                requester.savedSecretOperationContext,
                            ),
                        } : {}),
                    }),
            });

            // Distinct requester Account with a named agent Session (different from installed Account `home.accountId`).
            const requesterAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
            expect(requesterAccount.id).not.toBe(home.accountId);
            const requesterToken = await auth.createToken(requesterAccount.id, undefined, {
                kind: 'terminal', authority: 'account_automation',
                signIn: { none: 'readiness' },
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            });
            if (options.grantRuntimeMachineAccess) {
                await db.machineGrant.create({
                    data: {
                        machineId: home.machineId,
                        principalKind: 'account',
                        accountId: requesterAccount.id,
                        accessLevel: 'admin',
                        createdByAccountId: home.accountId,
                    },
                });
            }
            const agentSession = await db.session.create({
                data: { accountId: requesterAccount.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            agentSessionOrigin = { accountId: requesterAccount.id, sessionId: agentSession.id, machineId: home.machineId };
            await db.accessKey.create({
                data: { accountId: requesterAccount.id, machineId: home.machineId, sessionId: agentSession.id, data: 'source' },
            });
            const requesterSettingsHeaders = {
                Authorization: `Bearer ${requesterToken}`,
                'Content-Type': 'application/json',
                ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            };
            const writeRequesterActionsSettings = async (actions: Readonly<Record<string, { approvalRequiredSurfaces: ('agent')[] }>>) => {
                const currentSettings = AccountSettingsV2GetResponseSchema.parse(await (await fetch(
                    `${home.baseUrl}/v2/account/settings`, { headers: requesterSettingsHeaders })).json());
                const preferences = { actionsSettingsV1: { v: 1 as const, actions } };
                const settingsWrite = await fetch(`${home.baseUrl}/v2/account/settings`, {
                    method: 'POST',
                    headers: requesterSettingsHeaders,
                    body: JSON.stringify({
                        expectedVersion: currentSettings.version,
                        content: { t: 'plain', v: preferences },
                    }),
                });
                expect(AccountSettingsV2UpdateResponseSchema.parse(await settingsWrite.json())).toMatchObject({ success: true });
                return preferences;
            };
            const initialPreferences = await writeRequesterActionsSettings(
                options.requireStorageCapacityAsk && !options.enableAskAfterParentAdmission
                    ? { 'machines.storage.path.capacity.get': { approvalRequiredSurfaces: ['agent'] } }
                    : {},
            );

            const requesterCredentials: StoredCredentials = { token: requesterToken, encryption: null };
            const daemonCredentials: StoredCredentials = { token: home.token, encryption: null };

            const password = randomUUID();
            const secretResourceId = randomUUID();
            const secretContent = { v: 1 as const, name: 'Backup password', kind: 'token' as const, value: password };
            const requesterExecutor = createCliActionExecutorFromCredentials({
                credentials: requesterCredentials,
                readCredentials: async () => requesterCredentials,
                externalActionClient: true,
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse(initialPreferences) }),
                serverId, serverIdentityId: serverId, serverApiUrl: home.baseUrl,
            });
            const savedSecret = await runWithServerHttpBaseUrl(home.baseUrl, () => requesterExecutor.execute('secrets.shared.create', {
                resourceId: secretResourceId,
                displayName: secretContent.name,
                kind: secretContent.kind,
                encryptionMode: 'plain',
                storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: secretResourceId, mode: 'plain', content: secretContent }),
                keyEnvelopes: [],
            }, { surface: 'cli', serverId, serverIdentityId: serverId, actionRequestId: randomUUID(), bypassApprovals: true }));
            expect(savedSecret.ok, savedSecret.ok ? '' : savedSecret.errorCode).toBe(true);

            const docker = await createOwnServerDockerBoundary(join(home.baseDir, 'tools'));
            const tools = dirname(docker.executablePath);
            await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
            const detail = createDeploymentEnvironmentDetailV1();
            await installRestoreBoundary(tools, 'repositoryOnly', {
                toolDirectory: tools,
                environmentId: detail.environment.id,
                repositoryPasswordDigest: createHash('sha256').update(password).digest('hex'),
            });
            nativeEnvironment.patch({ PATH: `${tools}${delimiter}${process.env.PATH ?? ''}` });

            const repositoryPath = join(home.baseDir, 'remote-backup-repo');
            await mkdir(join(repositoryPath, detail.environment.id), { recursive: true });
            const configuration = DeploymentBackupConfigurationV1Schema.parse({
                configRevision: 1,
                destinationRef: { pluginId: plugin.manifest.id, localId: 'local' },
                occurrenceId: 'candidate',
                config: { path: repositoryPath },
                credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
                ownership: { environmentId: detail.environment.id, prefix: '' },
                retention: { kind: 'keepEverything' },
                sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
            });
            const bindings = configuration.credentialBindings.map(binding => ({
                ...binding,
                source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(secretResourceId), resourceRevision: 1 },
            }));
            const runtimeLink = {
                ...detail.targetLinks[0]!.targetLink,
                members: [{ machineId: home.machineId, installationId: home.installationId, state: 'active' as const }],
            };
            const environment = {
                ...detail,
                environment: {
                    ...detail.environment,
                    controllerMachineId: 'controller',
                    runtimeTargetLinkId: runtimeLink.id,
                },
                content: { ...detail.content, bindings },
                targetLinks: [runtimeLink],
            };
            delete environment.content.backup;

            const configureInput = {
                serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                intent: options.intent,
                configuration,
            };
            const agentCaller = { kind: 'session' as const, sessionId: agentSession.id, starterDepth: 0, turnDepth: 0 };
            const admitted = await admitRequesterAccountActionContext({
                credentials: requesterCredentials,
                serverId,
                serverIdentityId: serverId,
                serverHttpBaseUrl: home.baseUrl,
                isCurrent: async () => true,
                invocation: {
                    caller: agentCaller,
                    surface: 'agent',
                    authority: 'account_automation',
                },
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1,
                    token: 'agent-requester-configure-root',
                    binding: {
                        accountId: requesterAccount.id,
                        custodianAccountId: home.accountId,
                        accountEncryptionMode: 'plain',
                        serverIdentityId: serverId,
                        machineId: 'controller',
                        installationId: controllerInstallation.installationId,
                        actionId: 'deployments.backups.configure',
                        environmentId: detail.environment.id,
                        requestId: 'agent-requester-configure-req',
                        requestEnvelopeDigest: 'a'.repeat(43),
                        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1('deployments.backups.configure', configureInput),
                        target: { kind: 'machine', machineId: 'controller' },
                        authentication: { kind: 'terminal', tokenEpoch: 1 },
                    },
                }),
            });
            if (!admitted) throw new Error('Expected admitted agent requester custody');
            try {
                // Flip Home's persisted requester policy to Ask AFTER parent admission (without invalidating the
                // parent's live socket) so the parent snapshot still allows the read while the canonical child
                // Action admission owner on the runtime daemon loads current policy and evaluates Ask.
                if (options.requireStorageCapacityAsk && options.enableAskAfterParentAdmission) {
                    await db.account.update({
                        where: { id: requesterAccount.id },
                        data: {
                            settings: JSON.stringify({
                                actionsSettingsV1: {
                                    v: 1,
                                    actions: {
                                        'machines.storage.path.capacity.get': { approvalRequiredSurfaces: ['agent'] },
                                    },
                                },
                            }),
                            settingsVersion: { increment: 1 },
                        },
                    });
                }

                const authorization = await projectExternalActionRequesterHttpAuthorization({
                    authorization: admitted.authorization,
                    serverId,
                    serverIdentityId: serverId,
                    serverHttpBaseUrl: home.baseUrl,
                    target: admitted.authorization.binding.target,
                    installationId: controllerInstallation.installationId,
                    privateKey: controllerKeys.secretKey,
                    rootAdmitted: true,
                });
                if (!authorization) throw new Error('Expected admitted agent requester HTTP projection');

                const actionContext: ActionExecutorContext = {
                    surface: 'agent',
                    authority: 'account_automation',
                    actionCaller: agentCaller,
                    runtimeAccountId: requesterAccount.id,
                    serverId,
                    serverIdentityId: serverId,
                    externalActionExecutionAuthorization: authorization,
                    operationAcceptance: {
                        operationId: `op_${randomUUID()}`,
                        actionId: 'deployments.backups.configure',
                        requestId: 'agent-requester-configure-req',
                    },
                };

                let saveBackupCalls = 0;
                const configure = createDeploymentBackupConfigureActionForHost({
                    serverId,
                    async readEnvironment() { return environment; },
                    async acquirePluginRuntimeRegistryLease() {
                        return { registry: runtime.registry, async release() {} };
                    },
                    async executeNative(request, registry) {
                        const authorCustody = resolveRequesterSavedSecretActionCustody({
                            authorization: request.context.externalActionExecutionAuthorization,
                            credentials: daemonCredentials,
                        });
                        const prepareDestination = createPrepareDeploymentBackupConfigurationDestinationForHost({
                            credentials: daemonCredentials,
                            serverId,
                            serverHttpBaseUrl: home.baseUrl,
                            machineId: 'controller',
                            authorCustody,
                            async acquirePluginRuntimeRegistryLease() { return { registry, async release() {} }; },
                        });
                        return await executeDeploymentBackupConfigurationNativeForHost(request, {
                            serverId,
                            prepareDestination,
                        });
                    },
                    async resolveCreationDefaults(_environment, explicit) {
                        return resolveDeploymentCreationDefaultsV1({
                            projectOwner: { kind: 'account', accountId: requesterAccount.id },
                            target: { kind: 'ownServer', machines: [home.machineId] },
                            explicit,
                        });
                    },
                    async readActiveBackupAutomationIds() { return []; },
                    async saveBackup() {
                        saveBackupCalls++;
                        return { ok: true as const, environmentId: detail.environment.id, revision: detail.environment.revision + 1 };
                    },
                });

                const artifactsBefore = await db.artifact.count({
                    where: { accountId: { in: [requesterAccount.id, home.accountId] } },
                });
                const dispatchSpy = vi.spyOn(externalActionAuthorization, 'dispatchOriginalAccountAction');
                const rawResult = await installationBoundary.run(controllerInstallation, () =>
                    runWithServerHttpBaseUrl(home.baseUrl, () => configure(configureInput, actionContext)),
                );
                const artifactsAfter = await db.artifact.count({
                    where: { accountId: { in: [requesterAccount.id, home.accountId] } },
                });
                const dispatchedOutcome = dispatchSpy.mock.results[0]?.value
                    ? await dispatchSpy.mock.results[0].value
                    : undefined;
                return {
                    rawResult,
                    repositoryPath,
                    saveBackupCalls,
                    dispatchCalls: dispatchSpy.mock.calls.length,
                    dispatchedOutcome,
                    createdArtifactCount: artifactsAfter - artifactsBefore,
                };
            } finally {
                admitted.dispose();
            }
        } finally {
            daemonWorkLifetime.abort();
            storageRoutes.dispose();
            await daemon?.close();
            await runtime.dispose();
            nativeEnvironment.restore();
            await home.close();
        }
    });
}

it('returns real remote Storage capacity and saves once when admitted for a named agent Session requester', async () => {
    const outcome = await runAgentSessionConfigureScenario({
        grantRuntimeMachineAccess: true,
        requireStorageCapacityAsk: false,
        intent: 'save',
    });

    expect(outcome.dispatchCalls).toBe(1);
    expect(outcome.dispatchedOutcome).toMatchObject({
        ok: true,
        result: {
            status: 'known',
            path: outcome.repositoryPath,
            freeBytes: 4_194_304,
            observedAt: 1700000000000,
        },
    });
    const parsed = DeploymentActionOutputSchemasV1['deployments.backups.configure'].parse(outcome.rawResult);
    expect(parsed).toMatchObject({
        kind: 'configured',
        review: {
            capacity: {
                status: 'known',
                path: outcome.repositoryPath,
                freeBytes: 4_194_304,
                observedAt: 1700000000000,
            },
        },
    });
    expect(outcome.saveBackupCalls).toBe(1);
    expect(outcome.createdArtifactCount).toBe(0);
}, 60_000);

it('settles terminal Configure via the canonical child Ask owner with zero unused artifacts even when parent snapshot allows', async () => {
    const outcome = await runAgentSessionConfigureScenario({
        grantRuntimeMachineAccess: true,
        requireStorageCapacityAsk: true,
        enableAskAfterParentAdmission: true,
        intent: 'save',
    });

    // Real handoff ran to the canonical Action admission owner on the runtime daemon (no local early skip).
    expect(outcome.dispatchCalls).toBe(1);
    expect(outcome.dispatchedOutcome, JSON.stringify(outcome.dispatchedOutcome)).toMatchObject({
        ok: false,
        errorCode: 'approval_required',
        effectAttempted: false,
    });
    const parsed = DeploymentActionOutputSchemasV1['deployments.backups.configure'].parse(outcome.rawResult);
    expect(parsed).toMatchObject({
        kind: 'configured',
        review: {
            capacity: {
                status: 'unknown',
                path: outcome.repositoryPath,
                reason: 'approval_required',
            },
        },
    });
    expect(outcome.saveBackupCalls).toBe(1);
    expect(outcome.createdArtifactCount).toBe(0);
}, 60_000);

it('preserves the cross-person Home refusal as typed capacity reason without falling back to the installed Account', async () => {
    const outcome = await runAgentSessionConfigureScenario({
        grantRuntimeMachineAccess: false,
        requireStorageCapacityAsk: false,
        intent: 'test',
    });

    expect(outcome.dispatchCalls).toBe(1);
    expect(outcome.dispatchedOutcome).toMatchObject({ ok: false, errorCode: 'access_denied' });
    const parsed = DeploymentActionOutputSchemasV1['deployments.backups.configure'].parse(outcome.rawResult);
    expect(parsed).toMatchObject({
        kind: 'tested',
        test: { kind: 'reachable' },
        review: {
            capacity: {
                status: 'unknown',
                path: outcome.repositoryPath,
                reason: 'access_denied',
            },
        },
    });
    expect(outcome.saveBackupCalls).toBe(0);
    expect(outcome.createdArtifactCount).toBe(0);
}, 60_000);
