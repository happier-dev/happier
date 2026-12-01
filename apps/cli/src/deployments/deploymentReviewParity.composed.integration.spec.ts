import { createHash, randomUUID } from 'node:crypto';
import { delimiter, join } from 'node:path';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { resolveApprovalRequestApproveAdmission } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, parseExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { PluginConnectedAccountAuthenticationV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { DeploymentEnvironmentCreateResultV1Schema, DeploymentEnvironmentGetResultV1Schema, DeploymentTargetLinkResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentEnvironmentContentV1Schema, DeploymentTargetLinkContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN, startRequesterAccountMcpSession } from '@/agent/runtime/session/loop/requesterAccountMcpSession.composed.testkit';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { ApiClient } from '@/api/api';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { prepareExternalActionRequesterAccountAuthorizationResult } from '@/api/externalActionExecutionAuthorization';
import { projectSessionActionIssuerRefusal } from '@/api/externalActionIssuerRefusal';
import { mutateQualifiedConnectedAccountCredentialV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration, reloadConfiguration } from '@/configuration';
import * as installationStore from '@/daemon/identity/store';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { projectAdmittedExternalActionMachineContext } from '@/daemon/externalActions/execution';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { encodeRequesterCredentials } from '@/persistence';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { updateAccountSettingsV2WithRetry } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { manifest as vercelManifest } from '../../../../packages/plugins/deploy-vercel/src/manifest';
import { PLUGIN_MANIFEST as vercelAccountManifest } from '../../../../packages/plugins/machine-vercel/src/manifest';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerAutomationActionIndexRoutes } from '../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { sessionRoutes } from '../../../server/sources/app/api/routes/session/sessionRoutes';
import { db } from '../../../server/sources/storage/db';
import { createDeploymentSocketHome } from '../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { createAccountTokenForTests } from '../../../server/sources/testkit/lightSqliteHarness';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0ControllerCredentials, readS0Installation } from './deploymentDaemonIngress.composed.testkit';
import { createOwnServerDockerBoundary } from './targets/ownServer/ownServerDeployment.testkit';
import { createOwnServerDeploymentRuntimeForHost } from './targets/ownServer/ownServerDeploymentHostRuntime';

const repository = {
    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 's0/app', cloneUrl: 'https://github.com/s0/app.git' }, protocol: 'https',
};

it.skipIf(process.platform !== 'linux').each(['own-server', 'vercel'] as const)('reviews %s Deploy through a different Account’s agent Session', async target => {
    let actorAccountId: string | undefined;
    let activeSession: { id: string; machineId: string } | undefined;
    const deploymentReads: Array<{ method: string; route: string; requester: boolean; signed: boolean; status: number }> = [];
    const home = await createDeploymentSocketHome({
        configureApp: app => {
            app.resolveCurrentSessionMachine = async ({ accountId, sessionId }: { accountId: string; sessionId: string }) =>
                accountId === actorAccountId && sessionId === activeSession?.id ? activeSession.machineId : null;
            app.addHook('onResponse', (request, reply, done) => {
                const route = request.routeOptions.url;
                if (route && /^\/v1\/(deployments|projects)\/[a-z\/:A-Z-]+$/.test(route))
                    deploymentReads.push({ method: request.method, route, requester: request.userId === actorAccountId,
                        signed: request.externalActionExecutionAuthorized === true, status: reply.statusCode });
                done();
            });
            sessionRoutes(app);
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerAutomationActionIndexRoutes(app);
        },
        dbProvider: process.env.HAPPIER_DB_PROVIDER === 'postgres' ? 'postgres' : 'sqlite',
    });
    const cleanup: Array<() => void | Promise<void>> = [home.close];
    try {
        vi.stubEnv('HAPPIER_SERVER_URL', home.baseUrl);
        vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', home.serverId);
        vi.stubEnv('HAPPIER_HOME_DIR', join(home.baseDir, 'requester-home'));
        reloadConfiguration();
        const installed = readS0ControllerCredentials(home);
        const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
            () => installationBoundary.getStore() ?? readS0Installation(home));
        cleanup.push(() => { identity.mockRestore(); });
        await adoptServerProfileHomeConnectionDescriptor({
            descriptor: { v: 1, homeServerIdentityId: home.serverId, canonicalServerUrl: home.baseUrl,
                revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
            expectedProfileId: configuration.activeServerId, createIfMissing: true, observation: 'exact',
        });
        await updateMachineRegistration(registration => ({ ...registration, accountId: home.accountId,
            machineIdByAccountId: { ...registration.machineIdByAccountId, [home.accountId]: home.machineId } }));
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        actorAccountId = actor.id;
        const credentials = { token: await createAccountTokenForTests(actor.id, { kind: 'account', authority: 'present_user' }), encryption: null };
        expect(actor.id).not.toBe(home.accountId);
        const team = await db.team.create({ data: { name: 'Deployment operators' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: home.accountId, role: 'owner' },
            { teamId: team.id, accountId: actor.id, role: 'member' },
        ] });
        const grant = await fetch(`${home.baseUrl}/v1/machines/${home.machineId}/access`, {
            method: 'PUT', headers: { Authorization: `Bearer ${home.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ principal: { kind: 'team', teamId: team.id }, level: 'admin' }),
        });
        expect(grant.status).toBe(200);
        const granted = MachineAccessMutationResultV1Schema.parse(await grant.json());
        if (granted.kind === 'refused') throw new Error(`Machine access: ${granted.code}`);
        expect(granted.kind).toBe('saved');
        const approvalPolicy = (['ui', 'agent'] as const).reduce((settings, surface) => setActionApprovalOverride({
            settings, actionId: 'deployments.deploy', surface, approvalRequired: true,
        }), normalizeActionsSettingsV1(undefined));
        const settingsUpdate = await runWithServerHttpBaseUrl(home.baseUrl, () => updateAccountSettingsV2WithRetry({ credentials,
            mutation: { operations: [{ op: 'set', key: 'actionsSettingsV1', value: projectNativeJsonValueForTransport(approvalPolicy) }] },
        }));
        expect(settingsUpdate.status).toBe('applied');
        await runWithServerHttpBaseUrl(home.baseUrl, () => ensureCliActionPolicySettings(credentials, home.baseUrl));
        const snapshot = getActiveAccountSettingsSnapshot();
        if (!snapshot) throw new Error('Requester account settings unavailable');

        const provider = target === 'vercel';
        const mounted = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            plugins: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN], runtimeOptions: {
                pluginIds: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN.manifest.id, 'happier.scm.backend.git',
                    ...(provider ? [vercelManifest.id, vercelAccountManifest.id] : [])],
                resolveCurrentMachineId: () => home.machineId,
                deploymentAccountExecution: { credentials: installed, serverUrl: home.baseUrl,
                    serverId: home.serverId, serverIdentityId: home.serverId, machineId: home.machineId, isCurrent: async () => true },
                scopedActionRuntime: { credentials: installed, actionsSettingsProvider: createActionSettingsProvider() },
            } });
        cleanup.push(mounted.dispose);
        const acquirePluginRuntimeRegistryLease = () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry });
        const dockerDir = join(home.baseDir, 'docker');
        const docker = await createOwnServerDockerBoundary(dockerDir);
        vi.stubEnv('PATH', `${dockerDir}${delimiter}${process.env.PATH ?? ''}`);
        const image = await docker.registerImage('web', 'A');
        const lifetime = new AbortController();
        cleanup.push(() => lifetime.abort());
        const identityOwner = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => home.serverId,
            resolveHostIdentity: async () => ({ custodianAccountId: home.accountId, machineId: home.machineId, installationId: home.installationId }) });
        const resolveRequesterIdentity: NonNullable<Parameters<typeof createOwnServerDeploymentRuntimeForHost>[0]['resolveRequesterIdentity']> = async context => {
            const requester = await identityOwner.resolveActionRequester!(context);
            try { return requester.identity; } finally { await requester.dispose(); }
        };
        const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: installed, resolveRequesterIdentity,
            serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
            acquirePluginRuntimeRegistryLease, signal: lifetime.signal });
        const daemon = await createS0DeploymentDaemonIngress({ home, resolveDeploymentRequesterIdentity: resolveRequesterIdentity,
            createDeploymentActionDeps: (requester, operations) => createDaemonDeploymentActionDeps({
                credentials: requester?.credentials ?? installed, serverId: home.serverId,
                serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? home.baseUrl, machineId: home.machineId,
                resolveRequesterIdentity, runtime, acquirePluginRuntimeRegistryLease, runActionOperation: operations.runActionOperation,
                ...(requester ? { savedSecretOperationContext: requester.savedSecretOperationContext } : {}),
            }) });
        cleanup.push(daemon.close);
        const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
            externalActionClient: true, machineId: home.machineId, serverId: home.serverId,
            serverIdentityId: home.serverId, serverApiUrl: home.baseUrl });
        const execute = async (name: string, input: unknown) => {
            const actionId = ActionIdSchema.parse(name);
            const execution = await executor.execute(actionId, input, { surface: 'cli', authority: 'present_user',
                serverId: home.serverId, actionRequestId: randomUUID(), presentUserConfirmation: { actionId } });
            if (!execution.ok) throw new Error(`${name}: ${execution.errorCode}`);
            return execution.result;
        };
        const post = (path: string, body: unknown) => fetch(`${home.baseUrl}${path}`, { method: 'POST',
            headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const store = createCredentialedAccountArtifactStore(credentials);
        const save = async (kind: typeof DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 | typeof DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
            content: unknown) => {
            const artifact = await runWithServerHttpBaseUrl(home.baseUrl, () => store.create({
                header: { kind, title: 'Deploy parity fixture' }, body: JSON.stringify(content),
            }));
            return { contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.revision.headerVersion,
                contentBodyVersion: artifact.revision.bodyVersion };
        };
        const sourceResponse = await post('/v1/projects/sources', { serverId: home.serverId, requestKey: randomUUID(),
            name: 'Deploy parity', audience: [], ...(provider ? { repository } : {}) });
        expect(sourceResponse.status).toBe(200);
        const source = ProjectSourcesCreateOutputV1Schema.parse(await sourceResponse.json());
        if (!source.ok) throw new Error(source.error);
        const document = JSON.stringify({ services: { web: { image: image.registryReference } } });
        const compose = { document, services: ['web'], profiles: [],
            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}` };
        const definition = provider ? { kind: 'repository', ref: 'f'.repeat(40),
            compose: { path: 'compose.yaml', services: ['web'], profiles: [] } }
            : { kind: 'stored', contentRevision: 1, ...compose };
        const createdResponse = await post('/v1/deployments/environments', {
            serverId: home.serverId, projectSourceId: source.source.id, requestKey: randomUUID(),
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: home.machineId,
            ...await save(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DeploymentEnvironmentContentV1Schema.parse({
                name: 'Deploy parity', retainPreviousDeployments: 1, definition, bindings: [],
            })),
            ...(!provider ? {
                buildMachineId: home.machineId,
                firstTargetLink: { machines: [{ machineId: home.machineId, installationId: home.installationId }],
                    ...await save(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {}) },
            } : {}),
        });
        const created = DeploymentEnvironmentCreateResultV1Schema.parse(await createdResponse.json());
        if (!created.ok) throw new Error(created.error);
        const address = { serverId: home.serverId, environmentId: created.environmentId };
        if (provider) {
            const descriptor = vercelAccountManifest.contributes.connectedAccountDescriptors?.[0];
            if (!descriptor) throw new Error('Vercel connection declaration unavailable');
            const credentialRef = { service: { pluginId: vercelAccountManifest.id, localId: descriptor.id }, accountId: randomUUID() };
            const providerAccountId = 'team_parity';
            const projectId = 'prj_parity';
            const token = randomUUID();
            const seal = (kind: 'credential' | 'configuration', payload: unknown) => sealQualifiedConnectedAccountContentEnvelope({
                kind, accountMode: 'plain', payload, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
            });
            await runWithServerHttpBaseUrl(home.baseUrl, () => mutateQualifiedConnectedAccountCredentialV4({ token: credentials.token,
                mutation: { ref: credentialRef, authenticationModeId: PluginConnectedAccountAuthenticationV2Schema.parse(descriptor.authentication).defaultModeId,
                    expectedCredentialRevision: null, content: seal('credential', { v: 1, values: { token } }),
                    initialConfiguration: { expectedConfigurationRevision: null,
                        replacementContentEnvelope: seal('configuration', { values: { teamId: providerAccountId, projectId }, secretRefs: {} }) },
                    metadata: { displayName: 'Vercel parity', scopes: [],
                        providerIdentity: { accountId: null, email: null, organizationId: providerAccountId } },
                } }));
            const fetch = globalThis.fetch;
            stubUndiciFetch(async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
                const request = new URL(typeof url === 'object' && 'url' in url ? url.url : String(url));
                if (request.origin !== 'https://api.vercel.com') return fetch(url, init);
                expect(new Headers(init?.headers).get('authorization') === `Bearer ${token}`).toBe(true);
                expect(init?.method ?? 'GET').toBe('GET');
                if (request.pathname === `/v9/projects/${projectId}`) return Response.json({ id: projectId,
                    accountId: providerAccountId, name: 'deploy-parity',
                    link: { type: 'github', org: 's0', repo: 'app', repoId: '123', productionBranch: 'main' } });
                if (request.pathname === '/v1/integrations/search-repo') return Response.json({
                    repos: [{ id: '123', provider: 'github', namespace: 's0', slug: 'app' }],
                });
                throw new Error('Unexpected Vercel review request');
            });
            const action = { pluginId: vercelManifest.id, localId: 'targets-inspect-v1' };
            const prepared = DeploymentTargetLinkContentV1Schema.parse({
                credentialPrincipal: { kind: 'account', accountId: actor.id, purpose: { consumer: action, purpose: 'deploy.manage' },
                    target: { kind: 'account', account: credentialRef } },
                providerIdentity: { providerAccountId, providerResourceId: projectId, providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 's0/app' } },
            });
            const linkedResponse = await post(`/v1/deployments/environments/${address.environmentId}/targets`, { ...address,
                expectedRevision: created.revision, requestKey: randomUUID(), targetId: `${vercelManifest.id}/runtime`,
                role: 'runtime', targetKind: 'vercel', source: { kind: 'plugin', contribution: { pluginId: vercelManifest.id, localId: 'runtime' } },
                machines: [], ...await save(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, prepared),
            });
            const link = DeploymentTargetLinkResultV1Schema.parse(await linkedResponse.json());
            if (!link.ok) throw new Error(link.error);
        }
        const detail = DeploymentEnvironmentGetResultV1Schema.parse(await execute('deployments.environments.get', address));
        if (!detail.ok) throw new Error(detail.error);
        const input = { ...address, targetLinkId: detail.environment.runtimeTargetLinkId, requestKey: randomUUID(),
            ...(provider ? { sha: 'f'.repeat(40), sourceMethod: 'gitIntegration' } : {}) };
        const agentId = `${REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN.manifest.id}/reader`;
        const api = await runWithServerHttpBaseUrl(home.baseUrl, () => ApiClient.create(credentials));
        const row = await runWithServerHttpBaseUrl(home.baseUrl, () => api.getOrCreateSession({
            tag: randomUUID(), ...createSessionMetadata({ machineId: home.machineId, directory: home.baseDir,
                flavor: agentId, runtimeDescriptorV1: { v: 1, agentId, agent: {} },
                launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) }),
        }));
        if (!row) throw new Error('Home did not create the requester Session');
        activeSession = { id: row.id, machineId: home.machineId };
        cleanup.push(() => { activeSession = undefined; });
        await db.accessKey.create({ data: { sessionId: row.id, accountId: actor.id, machineId: home.machineId, data: 'fixture' } });
        const lease = await acquirePluginRuntimeRegistryLease();
        cleanup.push(() => lease.release());
        const session = await startRequesterAccountMcpSession({ credentials, snapshot, serverId: home.serverId,
            serverHttpBaseUrl: home.baseUrl, accountId: actor.id, custodianAccountId: home.accountId,
            machineId: home.machineId, installationId: home.installationId, sessionId: row.id,
            happyHomeDir: home.baseDir, pluginRuntimeRegistryLease: lease });
        cleanup.push(session.stop);
        const activeWitness = session.mcpSession.getActiveTurnAdmissionWitness?.();
        if (!activeWitness) throw new Error('The active agent Session lost its turn witness');
        // The fixture sends directly to the Agent SDK and skips Prompt Loop
        // admission. Supply the root turn depth at that boundary.
        const witness = projectAgentRuntimeDaemonServiceTurnWitnessV1({ ...activeWitness,
            agentStartCaller: { kind: 'session', sessionId: row.id, starterDepth: 0, turnDepth: 0 } });
        const admittedRole = { actorAccountId: actor.id, custodianAccountId: home.accountId, role: 'manage' } as const;
        const requester = await prepareRequesterSessionBootstrap({ machineAdmission: admittedRole, credentials,
            attribution: { serverId: home.serverId, accountId: actor.id, machineId: home.machineId, installationId: home.installationId },
            homeServerIdentityId: home.serverId, boundSessionId: row.id,
            boundary: { serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, happyHomeDir: home.baseDir },
            verifyMachineAdmissionCurrent: async () => activeSession?.id === row.id,
        });
        if (!requester) throw new Error('The daemon did not admit its requester Session bootstrap');
        cleanup.push(() => requester.admitted.dispose());
        // Use the mounted press's plain Home envelope and signed requester
        // carrier. The real daemon builds the review the browser presents.
        const actionId = 'deployments.deploy';
        const requestId = randomUUID();
        const machine = { kind: 'machine', machineId: home.machineId } as const;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target: machine, input });
        const mint = await post(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { v: 1, machineId: home.machineId, envelope });
        expect(mint.status).toBe(200);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(await mint.json());
        const mountedRole = authorization.binding.admittedMachineRole;
        const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            runtimeAccountId: actor.id, serverId: home.serverId, serverIdentityId: home.serverId,
            actionRequestId: requestId, externalActionTarget: machine } as const;
        const executionAuthorization = sealExternalActionRequesterAccountContextV1({ authorization,
            credentials: encodeRequesterCredentials(credentials), purpose: { kind: 'external_action' },
            installationPublicKey: home.keys.publicKey, randomBytes: nacl.randomBytes,
            invocation: { surface: context.surface, caller: context.actionCaller, authority: context.authority },
        });
        const response = await post(`/v1/actions/${actionId}`, { v: 1, machineId: home.machineId, envelope, executionAuthorization });
        expect(response.status).toBe(200);
        const openedPress = parseExternalActionResponseEnvelopeV1(await response.json());
        if (openedPress?.requestId !== requestId || openedPress.actionId !== actionId) throw new Error('Unbound mounted press response');
        const press = openedPress.execution;
        if (!press.ok && press.errorCode === 'action_interactive_review_required') {
            // Compare fresh preparations of the same invocation in this
            // disposable Home. The first call staged a draft candidate but
            // no receipt. Otherwise the second call spends the next CAS head.
            const candidateId = authorization.binding.deploymentCandidatePublication?.contentArtifactId;
            if (!candidateId) throw new Error('Mounted review did not have a bound candidate');
            await db.artifact.delete({ where: { id: candidateId, accountId: actor.id, deployments: { none: {} } } });
        }
        const sessionDeployment = createRequesterBoundDeploymentActionDeps({ credentials: requester.admitted.credentials, installedCredentials: installed,
            serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
            runtime, resolveRequesterIdentity, acquirePluginRuntimeRegistryLease,
            runActionOperation: daemon.actionOperations.runActionOperation });
        let issuerRefusal: { phase: string; requiredFact: string } | undefined;
        let sessionRole: typeof mountedRole;
        const issuer = createDaemonSessionAccountActionExecutor({ token: credentials.token, credentials,
            serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
            createExecutor: () => {
                const executor = createCliActionExecutorFromCredentials({
                    credentials: requester.admitted.credentials, readCredentials: async () => requester.admitted.credentials,
                    serverId: home.serverId, serverIdentityId: home.serverId, serverApiUrl: home.baseUrl, machineId: home.machineId,
                    externalActionMachineInstallationId: home.installationId, externalActionMachineRequestPrivateKey: home.keys.secretKey,
                    savedSecretOperationContext: requester.admitted.savedSecretOperationContext,
                    ...sessionDeployment,
                });
                return { prepare: executor.prepare, execute: (action, actionInput, actionContext) => executor.execute(action, actionInput,
                    projectAdmittedExternalActionMachineContext(actionContext, home.machineId, 'plain')) };
            },
            prepareExternalActionAuthorization: async ({ operation, authority, isCallerCurrent, sessionActionOrigin }) => {
                const issued = await prepareExternalActionRequesterAccountAuthorizationResult({ ...operation, target: machine,
                    sourceMachineId: home.machineId, machineId: home.machineId, accountId: actor.id, accountEncryptionMode: 'plain',
                    tokenEpochHint: 0, token: credentials.token, serverId: home.serverId, serverIdentityId: home.serverId,
                    serverHttpBaseUrl: home.baseUrl, installationId: home.installationId, privateKey: home.keys.secretKey,
                    sessionActionOrigin, isCurrent: isCallerCurrent, signal: authority.signal });
                if ('ok' in issued) {
                    issuerRefusal = { phase: issued.phase, requiredFact: issued.requiredFact };
                    return projectSessionActionIssuerRefusal(issued, home.machineId, authority.signal);
                }
                sessionRole = issued.authorization.binding.admittedMachineRole;
                const authorization = await requester.admitted.projectExternalActionAuthorization(issued.authorization, home.serverId, authority.signal);
                return authorization && { authorization, target: machine, originalActionEnvelope: issued.envelope,
                    verifyMachineAdmissionCurrent: isCallerCurrent };
            },
        });
        const proposal = await issuer({ kind: 'action.execute', surface: 'agent', actionId, input, requestId, witness },
            { sessionId: row.id, isCurrent: async () => activeSession?.id === row.id });
        expect({ press: press.ok ? 'ok' : press.errorCode, proposal: proposal.ok ? 'ok' : proposal.errorCode,
            ...(issuerRefusal ? { issuerRefusal } : {}) },
            JSON.stringify({ mountedRole, sessionRole, deploymentReads })).toEqual({ press: 'action_interactive_review_required', proposal: 'ok' });
        const pressDetails = press.ok ? undefined : press.details;
        if (!pressDetails || typeof pressDetails !== 'object' || !('reviewDigest' in pressDetails)
            || typeof pressDetails.reviewDigest !== 'string') throw new Error('Mounted press omitted the review digest');
        const { reviewDigest } = pressDetails;
        if (!proposal.ok) throw new Error(`Session Deploy: ${proposal.errorCode}`);
        const approval = ActionApprovalRequestCreatedResultSchema.parse(proposal.result);
        expect(approval.actionId).toBe('deployments.deploy');
        const approvals = createCliApprovalsArtifactStore({ credentials, serverId: home.serverId, serverHttpBaseUrl: home.baseUrl });
        const opened = ApprovalRequestV2Schema.parse(await approvals.approvalsGet({ artifactId: approval.artifactId, serverId: home.serverId }));
        expect(opened).toMatchObject({ status: 'open', requestedSurface: 'agent', actionId });
        expect(resolveApprovalRequestApproveAdmission(opened).status).toBe('available');
        expect(computeActionReviewDigestV1(actionId, { actionArgs: opened.actionArgs, preview: opened.preview })
            === reviewDigest, 'Same reviewed operands and preview through both callers').toBe(true);
        if (!provider) {
            const unrelated = await db.account.create({ data: { encryptionMode: 'plain' } });
            // Share only the Machine. The Source and Environment belong to the requester.
            await db.teamMembership.create({ data: { teamId: team.id, accountId: unrelated.id, role: 'member' } });
            const unrelatedCredentials = { token: await createAccountTokenForTests(unrelated.id, { kind: 'account', authority: 'present_user' }), encryption: null };
            const unrelatedExecutor = createCliActionExecutorFromCredentials({
                credentials: unrelatedCredentials, readCredentials: async () => unrelatedCredentials,
                externalActionClient: true, machineId: home.machineId, serverId: home.serverId,
                serverIdentityId: home.serverId, serverApiUrl: home.baseUrl,
            });
            const refused = await unrelatedExecutor.execute(actionId, input, { surface: 'cli', authority: 'present_user',
                serverId: home.serverId, actionRequestId: randomUUID(), presentUserConfirmation: { actionId } });
            expect(refused.ok ? 'ok' : refused.errorCode).toBe('deployment_unavailable');
        }
    } finally {
        try { for (const dispose of cleanup.reverse()) await dispose(); }
        finally { vi.unstubAllEnvs(); reloadConfiguration(); }
    }
});
