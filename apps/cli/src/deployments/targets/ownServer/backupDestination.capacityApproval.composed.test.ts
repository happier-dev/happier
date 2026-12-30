import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, type ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { resolveDeploymentCreationDefaultsV1, RESTIC_RUNTIME_V1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentSocketHome } from '../../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { db } from '../../../../../server/sources/storage/db';
import { plugin } from '../../../../../../packages/plugins/backup-destinations/src/manifest';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { configuration as cliConfiguration } from '@/configuration';
import * as installationStore from '@/daemon/identity/store';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDeploymentBackupConfigureActionForHost } from '@/deployments/actions/backupConfigure';
import { installationBoundary, readS0Installation } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { StoredCredentials } from '@/persistence';
import { executeDeploymentBackupConfigurationNativeForHost } from './backupConfigurationNative';
import { createPrepareDeploymentBackupConfigurationDestinationForHost } from './backupDestination';
import { installRestoreBoundary } from './nativeRestore.testkit';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';

afterEach(() => vi.restoreAllMocks());

// The fixtures share the server process's canonical Home identity cache.
const serverId = `srv_${randomUUID().replaceAll('-', '')}`;

it('opens and saves a repository on the native Machine with the named agent Session requester', async () => {
    await withConfiguredDaemonTestHome({
        prefix: 'happier-backup-configure-runtime-',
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
            vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
                () => installationBoundary.getStore() ?? readS0Installation(home));

            // Distinct requester Account with a named agent Session (different from installed Account `home.accountId`).
            const requesterAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
            expect(requesterAccount.id).not.toBe(home.accountId);
            const requesterToken = await auth.createToken(requesterAccount.id, undefined, {
                kind: 'terminal', authority: 'account_automation',
                signIn: { none: 'readiness' },
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            });
            await db.machineGrant.create({
                data: {
                    machineId: home.machineId,
                    principalKind: 'account',
                    accountId: requesterAccount.id,
                    accessLevel: 'admin',
                    createdByAccountId: home.accountId,
                },
            });
            const agentSession = await db.session.create({
                data: { accountId: requesterAccount.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            agentSessionOrigin = { accountId: requesterAccount.id, sessionId: agentSession.id, machineId: home.machineId };
            await db.accessKey.create({
                data: { accountId: requesterAccount.id, machineId: home.machineId, sessionId: agentSession.id, data: 'source' },
            });
            const requesterCredentials: StoredCredentials = { token: requesterToken, encryption: null };
            const daemonCredentials: StoredCredentials = { token: home.token, encryption: null };

            const password = randomUUID();
            const secretResourceId = randomUUID();
            const secretContent = { v: 1 as const, name: 'Backup password', kind: 'token' as const, value: password };
            const requesterExecutor = createCliActionExecutorFromCredentials({
                credentials: requesterCredentials,
                readCredentials: async () => requesterCredentials,
                externalActionClient: true,
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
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
                intent: 'save' as const,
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
                        machineId: home.machineId,
                        installationId: home.installationId,
                        actionId: 'deployments.backups.configure',
                        environmentId: detail.environment.id,
                        requestId: 'agent-requester-configure-req',
                        requestEnvelopeDigest: 'a'.repeat(43),
                        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1('deployments.backups.configure', configureInput),
                        target: { kind: 'machine', machineId: home.machineId },
                        authentication: { kind: 'terminal', tokenEpoch: 1 },
                    },
                }),
            });
            if (!admitted) throw new Error('Expected admitted agent requester custody');
            try {
                const authorization = await projectExternalActionRequesterHttpAuthorization({
                    authorization: admitted.authorization,
                    serverId,
                    serverIdentityId: serverId,
                    serverHttpBaseUrl: home.baseUrl,
                    target: admitted.authorization.binding.target,
                    installationId: home.installationId,
                    privateKey: home.keys.secretKey,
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
                            machineId: home.machineId,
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
                const rawResult = await installationBoundary.run(readS0Installation(home), () =>
                    runWithServerHttpBaseUrl(home.baseUrl, () => configure(configureInput, actionContext)),
                );
                const artifactsAfter = await db.artifact.count({
                    where: { accountId: { in: [requesterAccount.id, home.accountId] } },
                });
                expect(DeploymentActionOutputSchemasV1['deployments.backups.configure'].parse(rawResult)).toMatchObject({
                    kind: 'configured',
                    review: { capacity: { status: 'known', path: repositoryPath, freeBytes: expect.any(Number) } },
                });
                expect(saveBackupCalls).toBe(1);
                expect(artifactsAfter - artifactsBefore).toBe(0);
            } finally {
                admitted.dispose();
            }
        } finally {
            await runtime.dispose();
            nativeEnvironment.restore();
            await home.close();
        }
    });
}, 60_000);

