import { installationRecipientFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { ActionIdSchema, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { resolveApprovalRequestApproveAdmission } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { projectDeploymentReviewedCandidateV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, parseExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { EnvironmentSecretLaunchAdmissionInputV1Schema, computeEnvironmentSecretLaunchAdmissionDigestV1 } from '@happier-dev/protocol/deployments/environmentSecretLaunchAdmissionV1';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { PluginConnectedAccountAuthenticationV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { DeploymentEnvironmentCreateResultV1Schema, DeploymentEnvironmentGetResultV1Schema, DeploymentTargetLinkResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentEnvironmentContentV1Schema, DeploymentPlatformContentV1Schema, DeploymentTargetLinkContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { buildCatalogAppTemplateBindings } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN, startRequesterAccountMcpSession } from '@/agent/runtime/session/loop/requesterAccountMcpSession.composed.testkit';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { isOtherComputerSignIn, requestOtherComputerSignIn } from '@/api/accountSignInForOtherComputer';
import { ApiClient } from '@/api/api';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createExternalActionAuthorizedRequestHeaders, dispatchOriginalAccountAction, prepareExternalActionRequesterAccountAuthorizationResult } from '@/api/externalActionExecutionAuthorization';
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
import { manifest as railwayManifest } from '../../../../packages/plugins/deploy-railway/src/manifest';
import { PLUGIN_MANIFEST as railwayAccountManifest } from '../../../../packages/plugins/machine-railway/src/manifest';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_PROMOTE_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { manifest as vercelManifest } from '../../../../packages/plugins/deploy-vercel/src/manifest';
import { PLUGIN_MANIFEST as vercelAccountManifest } from '../../../../packages/plugins/machine-vercel/src/manifest';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerAutomationV3Routes } from '../../../server/sources/app/api/routes/automations/registerAutomationV3Routes';
import { registerAutomationActionIndexRoutes } from '../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { sessionRoutes } from '../../../server/sources/app/api/routes/session/sessionRoutes';
import { auth } from '../../../server/sources/app/auth/auth';
import { db } from '../../../server/sources/storage/db';
import { createDeploymentSocketHome } from '../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { createAccountTokenForTests } from '../../../server/sources/testkit/lightSqliteHarness';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0ControllerCredentials, readS0Installation } from './deploymentDaemonIngress.composed.testkit';
import { createOwnServerDockerBoundary } from './targets/ownServer/ownServerDeployment.testkit';
import { createOwnServerDeploymentRuntimeForHost } from './targets/ownServer/ownServerDeploymentHostRuntime';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

const repository = {
    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 's0/app', cloneUrl: 'https://github.com/s0/app.git' }, protocol: 'https',
};

it.skipIf(process.platform !== 'linux').each([
    ['own-server', 'deployments.deploy', 'distinct'],
    ['vercel', 'deployments.deploy', 'distinct'],
    ['railway', DEPLOYMENT_ROLLBACK_ACTION_ID_V1, 'same'],
    ['own-server', 'deployments.templates.instantiate', 'same'],
    ['own-server', 'deployments.environments.create', 'same'],
    ['own-server', 'deployments.templates.instantiate', 'distinct'],
    ['own-server', 'deployments.environments.create', 'distinct'],
] as const)('reviews %s %s with a %s-Account requester', (target, actionId, accountCase) =>
    exerciseReviewParity(target, actionId, accountCase));

it.skipIf(process.platform !== 'linux')('returns review on the same initial Own Server Deploy POST replay',
    () => exerciseReviewParity('own-server', DEPLOYMENT_DEPLOY_ACTION_ID_V1, 'distinct', 'initial'), 120_000);

it.skipIf(process.platform !== 'linux').each([
    ['Deploy', DEPLOYMENT_DEPLOY_ACTION_ID_V1],
    ['Promote', DEPLOYMENT_PROMOTE_ACTION_ID_V1],
    ['Rollback', DEPLOYMENT_ROLLBACK_ACTION_ID_V1],
] as const)('joins the same approved POST replay during and after Own Server %s',
    (_label, actionId) => exerciseReviewParity('own-server', actionId, 'distinct', 'approved'), 120_000);

async function exerciseReviewParity(
    target: 'own-server' | 'vercel' | 'railway',
    actionId: ActionId,
    accountCase: 'same' | 'distinct',
    replayCase?: 'initial' | 'approved',
) {
    const replay = replayCase === 'approved' ? {
        reachedTransition: Promise.withResolvers<void>(),
        releaseTransition: Promise.withResolvers<void>(),
        verified: Promise.withResolvers<void>(),
        holdNextTransition: false,
        verifyingToken: undefined as string | undefined,
    } : undefined;
    const railway = target === 'railway';
    const combined = actionId === 'deployments.templates.instantiate' || actionId === 'deployments.environments.create';
    const targetManifest = railway ? railwayManifest : vercelManifest;
    const accountManifest = railway ? railwayAccountManifest : vercelAccountManifest;
    let signedRoot: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
    let signedReview: { path: string; input: ReturnType<typeof EnvironmentSecretLaunchAdmissionInputV1Schema.parse> } | undefined;
    let reviewScopeRefusals: Array<{ status: number; phase: unknown }> | undefined;
    const checkWrongReviewScope = combined && accountCase === 'same';
    let actorAccountId: string | undefined;
    let activeSession: { id: string; machineId: string } | undefined;
    let sessionBootstrap: import('@/daemon/sessionEncryption/requesterSessionCredentials').AdmittedRequesterSessionBootstrap | undefined;
    const deploymentReads: Array<{ method: string; route: string; requester: boolean; signed: boolean; status: number; review?: true }> = [];
    // What the Home answered to work that signed in with the sign-in it made for this Machine.
    const machineSignInRequests: Array<{ method: string; route: string; status: number }> = [];
    const home = await createDeploymentSocketHome({
        configureApp: app => {
            app.resolveCurrentSessionMachine = async ({ accountId, sessionId }: { accountId: string; sessionId: string }) =>
                accountId === actorAccountId && sessionId === activeSession?.id ? activeSession.machineId : null;
            app.addHook('preHandler', async request => {
                if (replay?.holdNextTransition && request.method === 'POST'
                    && request.routeOptions.url === '/v1/deployments/environments/:environmentId/deployments/:deploymentId/transitions') {
                    replay.holdNextTransition = false;
                    replay.reachedTransition.resolve();
                    await replay.releaseTransition.promise;
                }
                const authorization = signedRoot;
                if (!combined || signedReview || !authorization || request.method !== 'POST'
                    || !request.routeOptions.url?.endsWith('/secret-launch-admission')
                    || request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== authorization.token) return;
                const review = EnvironmentSecretLaunchAdmissionInputV1Schema.safeParse(request.body);
                if (!review.success || review.data.materialization.kind !== 'review') return;
                signedReview = { path: request.url, input: review.data };
                if (!checkWrongReviewScope) return;
                // Exercise each operand with valid fixture signatures before the real review can submit a receipt.
                reviewScopeRefusals = [];
                const { proof: _originalProof, ...body } = review.data;
                for (const wrong of [
                    { ...body, materialization: { ...review.data.materialization, contentArtifactId: randomUUID() } },
                    { ...body, machineId: randomUUID() },
                    { ...body, installationId: randomUUID() },
                ]) {
                    const payload = { ...wrong, proof: signMachineInstallationProof({ payload: { version: 1,
                        accountId: authorization.binding.accountId, machineId: wrong.machineId, installationId: wrong.installationId,
                        deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(wrong) },
                    }, privateKey: home.keys.secretKey }) };
                    const response = await app.inject({ method: 'POST', url: request.url, payload,
                        headers: createExternalActionAuthorizedRequestHeaders({
                            authorization, effectActionId: actionId, target: authorization.binding.target,
                            installationId: home.installationId, method: 'POST', path: request.url, body: payload, privateKey: home.keys.secretKey,
                        }) });
                    reviewScopeRefusals.push({ status: response.statusCode, phase: readRecord(response.json()).authorizationRefusal });
                }
            });
            app.addHook('onResponse', (request, reply, done) => {
                const route = request.routeOptions.url;
                if (replay?.verifyingToken && request.method === 'POST'
                    && route === '/v1/actions/:actionId/execution-authorization/verify' && reply.statusCode === 200
                    && request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === replay.verifyingToken) {
                    replay.verified.resolve();
                }
                const signIn = (request.headers.authorization ?? '').replace(/^Bearer /, '');
                if (route && signIn && isOtherComputerSignIn(signIn))
                    machineSignInRequests.push({ method: request.method, route, status: reply.statusCode });
                if (route && /^\/v1\/(deployments|projects)\/[a-z\/:A-Z-]+$/.test(route))
                    deploymentReads.push({ method: request.method, route, requester: request.userId === actorAccountId,
                        signed: request.externalActionExecutionAuthorized === true, status: reply.statusCode,
                        ...(route.endsWith('/secret-launch-admission')
                            && readRecord(readRecord(request.body).materialization).kind === 'review' ? { review: true as const } : {}) });
                done();
            });
            sessionRoutes(app);
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerAutomationActionIndexRoutes(app);
            if (replay) registerAutomationV3Routes(app);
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
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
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
        const actor = accountCase === 'same' ? { id: home.accountId }
            : await db.account.create({ data: { encryptionMode: 'plain' } });
        actorAccountId = actor.id;
        const credentials = accountCase === 'same' ? installed : readS0ControllerCredentials({ ...home,
            token: await auth.createToken(actor.id, undefined, { kind: 'account', authority: 'present_user',
                signIn: { none: 'readiness' }, authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] }),
        });
        // Work on the other person's Machine runs with the sign-in the Home makes for it; the requester's own
        // client keeps its own sign-in.
        const machineCredentials = accountCase === 'same' ? credentials : { ...credentials,
            token: await requestOtherComputerSignIn(credentials.token, { machineId: home.machineId, serverHttpBaseUrl: home.baseUrl }) };
        const team = await db.team.create({ data: { name: 'Deployment operators' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: home.accountId, role: 'owner' },
            ...(actor.id === home.accountId ? [] : [{ teamId: team.id, accountId: actor.id, role: 'member' as const }]),
        ] });
        const ownerSignIn = await createAccountTokenForTests(home.accountId, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        });
        const grant = await fetch(`${home.baseUrl}/v1/machines/${home.machineId}/access`, {
            method: 'PUT', headers: { Authorization: `Bearer ${ownerSignIn}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ principal: { kind: 'team', teamId: team.id }, level: 'admin' }),
        });
        expect(grant.status).toBe(200);
        const granted = MachineAccessMutationResultV1Schema.parse(await grant.json());
        if (granted.kind === 'refused') throw new Error(`Machine access: ${granted.code}`);
        expect(granted.kind).toBe('saved');
        let approvalPolicy = (railway ? ['cli'] as const : ['ui', 'agent'] as const).reduce((settings, surface) => setActionApprovalOverride({
            settings, actionId, surface, approvalRequired: true,
        }), normalizeActionsSettingsV1(undefined));
        if (replay && actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) {
            approvalPolicy = setActionApprovalOverride({ settings: approvalPolicy, actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                surface: 'ui', approvalRequired: true });
        }
        const settingsUpdate = await runWithServerHttpBaseUrl(home.baseUrl, () => updateAccountSettingsV2WithRetry({ credentials,
            mutation: { operations: [{ op: 'set', key: 'actionsSettingsV1', value: projectNativeJsonValueForTransport(approvalPolicy) }] },
        }));
        expect(settingsUpdate.status).toBe('applied');
        await runWithServerHttpBaseUrl(home.baseUrl, () => ensureCliActionPolicySettings(credentials, home.baseUrl));
        const snapshot = getActiveAccountSettingsSnapshot();
        if (!snapshot) throw new Error('Requester account settings unavailable');

        const provider = target !== 'own-server';
        const mounted = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            plugins: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN], runtimeOptions: {
                pluginIds: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN.manifest.id, 'happier.scm.backend.git',
                    ...(provider ? [targetManifest.id, accountManifest.id] : []),
                    ...(combined ? ['happier.deployment.templates'] : [])],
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
            isSessionCallerCurrent: async ({ caller, signal }) => !signal?.aborted && activeSession?.id === caller.sessionId,
            resolveRequesterSessionBootstrap: async sessionId => {
                const bootstrap = sessionBootstrap;
                return bootstrap?.getBoundSessionId() === sessionId ? { ...bootstrap, release: async () => {} } : null;
            },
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
        const save = async (kind: typeof DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 | typeof DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1
            | typeof DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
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
        const createEnvironment = async (name: string) => {
            const createdResponse = await post('/v1/deployments/environments', {
                serverId: home.serverId, projectSourceId: source.source.id, requestKey: randomUUID(),
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: home.machineId,
                ...await save(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DeploymentEnvironmentContentV1Schema.parse({
                    name, retainPreviousDeployments: 1, definition, bindings: [],
                })),
                ...(!provider ? {
                    buildMachineId: home.machineId,
                    firstTargetLink: { machines: [{ machineId: home.machineId, installationId: home.installationId }],
                        ...await save(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {}) },
                } : {}),
            });
            const created = DeploymentEnvironmentCreateResultV1Schema.parse(await createdResponse.json());
            if (!created.ok) throw new Error(created.error);
            return created;
        };
        const created = await createEnvironment('Deploy parity');
        const address = { serverId: home.serverId, environmentId: created.environmentId };
        const railwayScope = { projectId: 'railway-project', environmentId: 'railway-env', serviceId: 'railway-service' };
        const railwayVersions: Array<{ id: string; snapshotId: string; status: string; meta: { commitHash: string; reason?: string } }> = [];
        const railwayRollbacks: string[] = [];
        let rollbackReads = 0;
        let railwayPriorDeploymentId: string | undefined;
        if (provider) {
            const descriptor = accountManifest.contributes.connectedAccountDescriptors?.[0];
            if (!descriptor) throw new Error('Provider connection declaration unavailable');
            const credentialRef = { service: { pluginId: accountManifest.id, localId: descriptor.id }, accountId: randomUUID() };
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
                        replacementContentEnvelope: seal('configuration', { values: railway ? {} : { teamId: providerAccountId, projectId }, secretRefs: {} }) },
                    metadata: { displayName: 'Provider parity', scopes: [],
                        providerIdentity: { accountId: null, email: null, organizationId: providerAccountId } },
                } }));
            const fetch = globalThis.fetch;
            stubUndiciFetch(async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
                const request = new URL(typeof url === 'object' && 'url' in url ? url.url : String(url));
                if (request.origin === home.baseUrl) return fetch(url, init);
                if (railway) {
                    expect(request.origin).toBe('https://backboard.railway.com');
                    expect(new Headers(init?.headers).get('authorization') === `Bearer ${token}`).toBe(true);
                    const { query, variables } = JSON.parse(await new Response(init?.body).text()) as {
                        query: string; variables: { id: string; commitSha: string };
                    };
                    const latest = railwayVersions.at(-1);
                    const selected = railwayVersions.find(version => version.id === variables.id);
                    const serviceInstance = { ...railwayScope, service: { projectId: railwayScope.projectId },
                        serviceName: 'Deploy parity', source: { repo: 's0/app' },
                        latestDeployment: latest && { ...railwayScope, ...latest },
                        activeDeployments: latest ? [{ id: latest.id }] : [],
                        domains: { serviceDomains: [{ domain: 'app.example.test', syncStatus: 'ACTIVE' }] } };
                    if (query.includes('InspectRepository')) return Response.json({ data: {
                        serviceInstance, gitHubRepoAccessAvailable: { hasAccess: true, isPublic: false },
                    } });
                    if (query.includes('RollbackDeployment')) {
                        if (!selected) throw new Error('Railway requested an unrecognized rollback source');
                        railwayRollbacks.push(selected.id);
                        railwayVersions.push({ ...selected, id: 'restored', status: 'DEPLOYING',
                            meta: { ...selected.meta, reason: 'rollback' } });
                        return Response.json({ data: { deploymentRollback: true } });
                    }
                    if (query.includes('ReadLatestDeployment')) {
                        rollbackReads++;
                        return Response.json({ data: { serviceInstance } });
                    }
                    if (query.includes('ObserveDeployment') && selected?.id === 'restored') {
                        selected.status = 'SUCCESS';
                    }
                    if (query.includes('ReadDeploymentForRollback') || query.includes('ObserveDeployment')) {
                        return Response.json({ data: { deployment: selected && { ...railwayScope, ...selected }, serviceInstance } });
                    }
                    throw new Error('Unexpected Railway request');
                }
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
            const action = { pluginId: targetManifest.id, localId: 'targets-inspect-v1' };
            const prepared = DeploymentTargetLinkContentV1Schema.parse({
                credentialPrincipal: { kind: 'account', accountId: actor.id, purpose: { consumer: action, purpose: railway ? 'cloud-api' : 'deploy.manage' },
                    target: { kind: 'account', account: credentialRef } },
                providerIdentity: railway ? { providerAccountId: railwayScope.projectId, providerResourceId: railwayScope.serviceId,
                    providerEnvironment: railwayScope.environmentId } : { providerAccountId, providerResourceId: projectId, providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: railway ? railwayScope : { kind: 'production' } },
                ...(railway ? { preparedNative: { projectName: 'Deploy parity' }, sourceMethod: 'gitIntegration' } : {}),
                repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 's0/app' } },
            });
            const linkedResponse = await post(`/v1/deployments/environments/${address.environmentId}/targets`, { ...address,
                expectedRevision: created.revision, requestKey: randomUUID(), targetId: `${targetManifest.id}/runtime`,
                role: 'runtime', targetKind: target, source: { kind: 'plugin', contribution: { pluginId: targetManifest.id, localId: 'runtime' } },
                machines: [], ...await save(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, prepared),
            });
            const link = DeploymentTargetLinkResultV1Schema.parse(await linkedResponse.json());
            if (!link.ok) throw new Error(link.error);
            if (railway) {
                // Both earlier releases already served before the rollback journey begins.
                const targetLinkId = link.targetLinkId;
                const targetLinkRevision = link.targetLinkRevision;
                for (const [index, sha] of ['f'.repeat(40), 'e'.repeat(40)].entries()) {
                    const id = `deploy-${index + 1}`;
                    railwayVersions.push({ id, snapshotId: id, status: 'SUCCESS', meta: { commitHash: sha } });
                    const content = DeploymentPlatformContentV1Schema.parse({
                        sourceIntent: { kind: 'repository', projectSourceId: source.source.id, sourceRevision: source.source.revision, sha },
                        sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [],
                        platform: { targetLinkRevision, credentialPrincipal: prepared.credentialPrincipal,
                            providerIdentity: prepared.providerIdentity, providerEnvironment: prepared.providerEnvironment,
                            repositoryAccess: prepared.repositoryAccess, preparedNative: prepared.preparedNative,
                            observation: { v: 1, state: 'succeeded', observedAtMs: Date.now(), providerDeploymentId: id, builtSha: sha } },
                    });
                    const settledAt = new Date();
                    const receipt = await db.deployment.create({ data: { environmentId: address.environmentId, targetLinkId,
                        operation: 'deploy', state: 'succeeded', requestKey: randomUUID(), requestedByAccountId: actor.id,
                        actionOperationId: randomUUID(), requestedAt: settledAt, startedAt: settledAt, settledAt,
                        acceptedControllerMachineId: home.machineId, acceptedControllerInstallationId: home.installationId,
                        ...await save(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, content) } });
                    if (index === 0) railwayPriorDeploymentId = receipt.id;
                    else await db.deploymentTargetLink.update({ where: { id: targetLinkId },
                        data: { activeDeploymentId: receipt.id, state: 'deployed' } });
                }
            }
        }
        const detail = DeploymentEnvironmentGetResultV1Schema.parse(await execute('deployments.environments.get', address));
        if (!detail.ok) throw new Error(detail.error);
        let input: Record<string, unknown> = { ...address, targetLinkId: detail.environment.runtimeTargetLinkId, requestKey: randomUUID(),
            ...(provider ? { sha: 'f'.repeat(40), sourceMethod: 'gitIntegration' } : {}) };
        if (railway) {
            const receipts = () => db.deployment.findMany({ where: { environmentId: address.environmentId } });
            const approve = async (artifactId: string) => dispatchOriginalAccountAction({
                actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, authority: 'present_user', credentials: { ...credentials, token: ownerSignIn },
                target: { kind: 'machine', machineId: home.machineId }, requestId: randomUUID(),
                input: { artifactId, decision: 'approve', serverIdentityId: home.serverId, originServerId: home.serverId },
                invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
                serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId,
            });
            if (!railwayPriorDeploymentId) throw new Error('The original Railway deployment was not recorded');
            const proposal = await executor.execute(DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
                { ...address, deploymentId: railwayPriorDeploymentId, requestKey: randomUUID() },
                { surface: 'cli', authority: 'present_user', serverId: home.serverId, actionRequestId: randomUUID() });
            if (!proposal.ok) throw new Error(JSON.stringify(proposal));
            const approval = ActionApprovalRequestCreatedResultSchema.parse(proposal.result);
            const approvals = createCliApprovalsArtifactStore({ credentials, serverId: home.serverId, serverHttpBaseUrl: home.baseUrl });
            expect(await approvals.approvalsGet({ artifactId: approval.artifactId, serverId: home.serverId }))
                .toMatchObject({ status: 'open', requestedSurface: 'cli', actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1 });
            expect(railwayRollbacks).toEqual([]);
            const decision = await approve(approval.artifactId);
            expect(railwayRollbacks, JSON.stringify({ decision, rollbackReads })).toEqual(['deploy-1']);
            const rollback = (await receipts()).find(receipt => receipt.operation === 'rollback');
            expect(rollback, JSON.stringify({ decision, rollbackReads }))
                .toMatchObject({ state: 'succeeded', rollbackOfDeploymentId: railwayPriorDeploymentId });
            if (!rollback) throw new Error('The Railway rollback receipt was not recorded');
            const terminal = { status: 'executed', execution: { ok: true, result: { deploymentId: rollback.id, state: 'succeeded' } } };
            expect(decision).toMatchObject({ ok: true, result: terminal });
            expect(await approvals.approvalsGet({ artifactId: approval.artifactId, serverId: home.serverId })).toMatchObject(terminal);
            const { contentArtifactId } = rollback;
            if (!contentArtifactId) throw new Error('The Railway rollback receipt has no recorded content');
            const artifact = await runWithServerHttpBaseUrl(home.baseUrl, () => store.read(contentArtifactId));
            if (typeof artifact?.body !== 'string') throw new Error('Expected the plain Railway rollback receipt content');
            expect(DeploymentPlatformContentV1Schema.parse(JSON.parse(artifact.body)).platform?.observation).toMatchObject({
                state: 'succeeded', providerDeploymentId: 'restored', builtSha: 'f'.repeat(40),
            });
            return;
        }
        if (combined) {
            const catalogCreate = actionId === 'deployments.environments.create';
            const itemId = catalogCreate ? 'telemetry-collector' : 'postgresql';
            const catalog = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(
                await execute('registries.sources.list', { kind: 'app' })).sources
                .find(source => 'packageContent' in source && source.origin.pluginId === 'happier.deployment.templates');
            if (!catalog) throw new Error('Packaged deployment catalog unavailable');
            const app = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(
                await execute('registries.items.read', { kind: 'app', sourceId: catalog.id, itemId })).item;
            if (app.payload.kind !== 'app' || app.payload.state !== 'ready' || !app.summary.version)
                throw new Error('Packaged app is not ready');
            const templateRef = { sourceId: catalog.id, itemId, version: app.summary.version, ref: app.payload.ref };
            const appImage = await docker.registerImage(itemId, 'review',
                catalogCreate ? { volumes: ['/home/happier'] } : { volumes: ['/var/lib/postgresql/data'] });
            execFileSync(docker.executablePath, ['image', 'tag', appImage.registryReference,
                catalogCreate ? 'happierdev/dev-box:preview' : 'postgres:17']);
            const common = { serverId: home.serverId, projectSourceId: source.source.id, mode: 'apply' };
            const environment = { name: app.payload.app.title, requestKey: randomUUID(), protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: home.machineId, buildMachineId: home.machineId };
            const bindings = buildCatalogAppTemplateBindings(app.payload.app, catalogCreate
                ? [{ purpose: 'variable', name: 'HAPPIER_SERVER_URL', phase: 'runtime',
                    source: { kind: 'value', value: 'https://home.example.test' } }] : []);
            input = actionId === 'deployments.templates.instantiate'
                ? { ...common, ...bindings, templateRef, machineId: home.machineId, environment: { kind: 'create', ...environment },
                    target: { kind: 'new', installationId: home.installationId }, destination: { kind: 'stored' },
                    deploy: { requestKey: randomUUID() } }
                : { ...common, ...environment, ...bindings, definition: { from: 'catalogApp', templateRef },
                    domainBindings: [{ templateDomainId: 'TELEMETRY', hostname: 'telemetry.example.test' }],
                    firstTargetLink: { machines: [{ machineId: home.machineId, installationId: home.installationId }] } };
        }
        const machine = { kind: 'machine', machineId: home.machineId } as const;
        const pressMountedDeployment = async (
            requestId: string, mountedActionId = actionId, mountedInput = input,
        ) => {
            // Use the mounted press's plain Home envelope and signed requester
            // carrier. The real daemon builds the review the browser presents.
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target: machine, input: mountedInput });
            const mint = await post(bindExternalActionExecutionAuthorizationHttpPathV1(mountedActionId), { v: 1, machineId: home.machineId, envelope });
            expect(mint.status).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(await mint.json());
            const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                runtimeAccountId: actor.id, serverId: home.serverId, serverIdentityId: home.serverId,
                actionRequestId: requestId, externalActionTarget: machine } as const;
            const executionAuthorization = sealExternalActionRequesterAccountContextV1({ authorization,
                credentials: await encodeRequesterCredentials(machineCredentials), purpose: { kind: 'external_action' },
                ...installationRecipientFixture(home.keys), randomBytes: nacl.randomBytes,
                invocation: { surface: context.surface, caller: context.actionCaller, authority: context.authority },
            });
            const send = async () => {
                const response = await post(`/v1/actions/${mountedActionId}`, { v: 1, machineId: home.machineId, envelope, executionAuthorization });
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                const opened = parseExternalActionResponseEnvelopeV1(body);
                if (opened?.requestId !== requestId || opened.actionId !== mountedActionId) throw new Error('Unbound mounted press response');
                return opened.execution;
            };
            return { envelope, authorization, context, press: await send(), send };
        };

        const isReview = { ok: false, errorCode: 'action_interactive_review_required' };
        if (replayCase === 'initial') {
            const mounted = await pressMountedDeployment(randomUUID());
            expect(mounted.press).toMatchObject(isReview);
            expect(await mounted.send()).toMatchObject(isReview);
            expect(await db.deployment.count({ where: { environmentId: address.environmentId } })).toBe(0);
            return;
        }

        const approveMountedDeployment = async (
            mountedActionId: ActionId,
            mountedInput: typeof input,
            mountedPress: Awaited<ReturnType<typeof pressMountedDeployment>>,
        ) => {
            const { envelope, authorization, context, press } = mountedPress;
            expect(press).toMatchObject(isReview);
            if (press.ok) throw new Error('Mounted press omitted the review');
            const { review, reviewDigest } = readRecord(press.details);
            const reviewedDeploymentInput = readRecord(review).actionArgs;
            const candidate = projectDeploymentReviewedCandidateV1(reviewedDeploymentInput);
            if (!candidate || typeof reviewDigest !== 'string') throw new Error('Mounted press omitted the reviewed candidate');
            const approvedRequestId = randomUUID();
            const approvedEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({ ...envelope, requestId: approvedRequestId });
            const approvedMint = await post(bindExternalActionExecutionAuthorizationHttpPathV1(mountedActionId), {
                v: 1, machineId: home.machineId, envelope: approvedEnvelope,
                deploymentReview: { candidate, originalAuthorizationToken: authorization.token },
            });
            const approvedMintBody = await approvedMint.json();
            expect(approvedMint.status, JSON.stringify(approvedMintBody)).toBe(200);
            const approvedAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(approvedMintBody);
            const confirmed = bindPresentUserActionConfirmationV1(mountedActionId, mountedInput, { ...context, actionRequestId: approvedRequestId },
                reviewDigest, reviewedDeploymentInput);
            const invocation = projectExternalActionRequesterInvocationV1({ actionId: mountedActionId, context: confirmed, target: machine,
                account: { accountId: actor.id, serverId: home.serverId, serverIdentityId: home.serverId } });
            if (!invocation?.presentUserConfirmation) throw new Error('The approved request omitted its confirmation');
            const approvedPost = { v: 1, machineId: home.machineId, envelope: approvedEnvelope,
                executionAuthorization: sealExternalActionRequesterAccountContextV1({ authorization: approvedAuthorization,
                    credentials: await encodeRequesterCredentials(machineCredentials), purpose: { kind: 'external_action' },
                    ...installationRecipientFixture(home.keys), randomBytes: nacl.randomBytes, invocation,
                }),
            };
            const sendApprovedPost = async () => {
                const response = await post(`/v1/actions/${mountedActionId}`, approvedPost);
                const body = await response.json();
                expect(response.status, JSON.stringify(body)).toBe(200);
                const opened = parseExternalActionResponseEnvelopeV1(body);
                if (!opened) throw new Error('The approved POST returned an invalid response envelope');
                return opened;
            };
            return { approvedRequestId, approvedAuthorization, sendApprovedPost };
        };

        if (replay) {
            let rolloutInput = input;
            let rolloutAddress = address;
            if (actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) {
                const deploy = async (requestKey: string) => {
                    const deployInput = { ...input, requestKey };
                    const mountedPress = await pressMountedDeployment(randomUUID(), DEPLOYMENT_DEPLOY_ACTION_ID_V1, deployInput);
                    const { sendApprovedPost } = await approveMountedDeployment(DEPLOYMENT_DEPLOY_ACTION_ID_V1, deployInput, mountedPress);
                    const { execution } = await sendApprovedPost();
                    expect(execution).toMatchObject({ ok: true, result: { ok: true, state: 'succeeded' } });
                    if (!execution.ok) throw new Error('Prerequisite Deploy did not succeed');
                    const { deploymentId } = readRecord(execution.result);
                    if (typeof deploymentId !== 'string') throw new Error('Prerequisite Deploy did not return its receipt');
                    return deploymentId;
                };
                const originalDeploymentId = await deploy(randomUUID());
                if (actionId === DEPLOYMENT_PROMOTE_ACTION_ID_V1) {
                    const destination = await createEnvironment('Promote destination');
                    rolloutAddress = { ...address, environmentId: destination.environmentId };
                    rolloutInput = { ...rolloutAddress, sourceEnvironmentId: address.environmentId,
                        sourceDeploymentId: originalDeploymentId, artifact: 'image', requestKey: randomUUID() };
                } else {
                    await deploy(randomUUID());
                    rolloutInput = { ...address, deploymentId: originalDeploymentId, requestKey: randomUUID() };
                }
            }

            const receipts = () => db.deployment.findMany({ where: { environmentId: rolloutAddress.environmentId },
                orderBy: { id: 'asc' }, select: { id: true, requestKey: true, state: true } });
            const previous = await receipts();
            const mountedPress = await pressMountedDeployment(randomUUID(), actionId, rolloutInput);
            let approvalPress = mountedPress;
            if (actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) {
                expect(mountedPress.press).toMatchObject(isReview);
                approvalPress = { ...mountedPress, press: await mountedPress.send() };
                expect(await receipts()).toEqual(previous);
            }
            const { approvedRequestId, approvedAuthorization, sendApprovedPost } = await approveMountedDeployment(actionId, rolloutInput, approvalPress);
            replay.holdNextTransition = true;
            const first = sendApprovedPost();
            let receiptId: string;
            let during: ReturnType<typeof sendApprovedPost>;
            try {
                await Promise.race([replay.reachedTransition.promise, first.then(result => {
                    throw new Error(`The first approved POST returned before the receipt transition: ${JSON.stringify(result)}`);
                })]);
                const running = await receipts();
                const added = running.filter(receipt => !previous.some(previousReceipt => previousReceipt.id === receipt.id));
                expect(running).toEqual(expect.arrayContaining(previous));
                expect(added).toEqual([{ id: expect.any(String), requestKey: rolloutInput.requestKey, state: 'queued' }]);
                receiptId = added[0].id;

                // Verify the second request at the daemon's signed Home boundary while the first is still held.
                replay.verifyingToken = approvedAuthorization.token;
                during = sendApprovedPost();
                await Promise.race([replay.verified.promise, during.then(result => {
                    throw new Error(`The concurrent POST returned before its authorization was verified: ${JSON.stringify(result)}`);
                })]);
                expect(await receipts()).toEqual(running);
            } finally {
                replay.releaseTransition.resolve();
            }

            const [settled, concurrentReplay] = await Promise.all([first, during]);
            expect(settled).toMatchObject({ requestId: approvedRequestId, actionId,
                execution: { ok: true, result: { ok: true, environmentId: rolloutAddress.environmentId, deploymentId: receiptId, state: 'succeeded' } } });
            expect(concurrentReplay).toEqual(settled);
            expect(await sendApprovedPost()).toEqual(settled);
            const final = await receipts();
            expect(final).toHaveLength(previous.length + 1);
            expect(final).toEqual(expect.arrayContaining([...previous,
                { id: receiptId, requestKey: rolloutInput.requestKey, state: 'succeeded' }]));
            return;
        }

        const agentId = `${REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN.manifest.id}/reader`;
        const api = await runWithServerHttpBaseUrl(home.baseUrl, () => ApiClient.create(machineCredentials));
        const row = await runWithServerHttpBaseUrl(home.baseUrl, () => api.getOrCreateSession({
            tag: randomUUID(), ...createSessionMetadata({ machineId: home.machineId, directory: home.baseDir,
                flavor: agentId, permissionMode: 'default', runtimeDescriptorV1: { v: 1, agentId, agent: {} },
                launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) }),
        }));
        if (!row) throw new Error('Home did not create the requester Session');
        activeSession = { id: row.id, machineId: home.machineId };
        cleanup.push(() => { activeSession = undefined; });
        await db.accessKey.create({ data: { sessionId: row.id, accountId: actor.id, machineId: home.machineId, data: 'fixture' } });
        const lease = await acquirePluginRuntimeRegistryLease();
        cleanup.push(() => lease.release());
        const session = await startRequesterAccountMcpSession({ credentials: machineCredentials, snapshot, serverId: home.serverId, homeServerIdentityId: home.serverId,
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
        const requester = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, machineAdmission: admittedRole, credentials: machineCredentials,
            attribution: { serverId: home.serverId, accountId: actor.id, machineId: home.machineId, installationId: home.installationId },
            homeServerIdentityId: home.serverId, boundSessionId: row.id,
            boundary: { serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, happyHomeDir: home.baseDir },
            verifyMachineAdmissionCurrent: async () => activeSession?.id === row.id,
        });
        if (!requester) throw new Error('The daemon did not admit its requester Session bootstrap');
        sessionBootstrap = requester.admitted;
        cleanup.push(() => requester.admitted.dispose());
        const requestId = randomUUID();
        let mountedRole: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['binding']['admittedMachineRole'];
        let press: NonNullable<ReturnType<typeof parseExternalActionResponseEnvelopeV1>>['execution'] | undefined;
        if (!combined) {
            const mounted = await pressMountedDeployment(requestId);
            const { authorization } = mounted;
            press = mounted.press;
            mountedRole = authorization.binding.admittedMachineRole;
            if (!press.ok && press.errorCode === 'action_interactive_review_required') {
                // Compare fresh preparations of the same invocation in this
                // disposable Home. The first call staged a draft candidate but
                // no receipt. Otherwise the second call spends the next CAS head.
                const candidateId = authorization.binding.deploymentCandidatePublication?.contentArtifactId;
                if (!candidateId) throw new Error('Mounted review did not have a bound candidate');
                await db.artifact.delete({ where: { id: candidateId, accountId: actor.id, deployments: { none: {} } } });
            }
        }
        const sessionDeployment = createRequesterBoundDeploymentActionDeps({ credentials: requester.admitted.credentials, installedCredentials: installed,
            serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
            runtime, resolveRequesterIdentity, acquirePluginRuntimeRegistryLease,
            runActionOperation: daemon.actionOperations.runActionOperation });
        let issuerRefusal: { phase: string; requiredFact: string } | undefined;
        let sessionRole: typeof mountedRole;
        const issuer = createDaemonSessionAccountActionExecutor({ token: machineCredentials.token, credentials: machineCredentials,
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
                    tokenEpochHint: 0, token: machineCredentials.token, serverId: home.serverId, serverIdentityId: home.serverId,
                    serverHttpBaseUrl: home.baseUrl, installationId: home.installationId, privateKey: home.keys.secretKey,
                    sessionActionOrigin, isCurrent: isCallerCurrent, signal: authority.signal });
                if ('ok' in issued) {
                    issuerRefusal = { phase: issued.phase, requiredFact: issued.requiredFact };
                    return projectSessionActionIssuerRefusal(issued, home.machineId, authority.signal);
                }
                sessionRole = issued.authorization.binding.admittedMachineRole;
                signedRoot = issued.authorization;
                const authorization = await requester.admitted.projectExternalActionAuthorization(issued.authorization, home.serverId, authority.signal);
                return authorization && { authorization, target: machine, originalActionEnvelope: issued.envelope,
                    verifyMachineAdmissionCurrent: isCallerCurrent };
            },
        });
        const proposal = await issuer({ kind: 'action.execute', surface: 'agent', actionId, input, requestId, witness },
            { sessionId: row.id, isCurrent: async () => activeSession?.id === row.id });
        const observations = JSON.stringify({ mountedRole, sessionRole, issuerRefusal, deploymentReads });
        expect(proposal.ok ? 'ok' : proposal.errorCode, observations).toBe('ok');
        if (!proposal.ok) throw new Error('Session omitted the review');
        const approval = ActionApprovalRequestCreatedResultSchema.parse(proposal.result);
        expect(approval.actionId).toBe(actionId);
        const approvals = createCliApprovalsArtifactStore({ credentials, serverId: home.serverId, serverHttpBaseUrl: home.baseUrl });
        const opened = ApprovalRequestV2Schema.parse(await approvals.approvalsGet({ artifactId: approval.artifactId, serverId: home.serverId }));
        expect(opened).toMatchObject({ status: 'open', requestedSurface: 'agent', actionId });
        expect(resolveApprovalRequestApproveAdmission(opened).status).toBe('available');
        if (combined) {
            const readsBeforeDecision = deploymentReads.length;
            const rpcBeforeDecision = daemon.readReceivedMethods().length;
            const machineSignInsBeforeDecision = machineSignInRequests.length;
            const decision = await executor.execute('approval.request.decide', { artifactId: approval.artifactId, decision: 'approve' },
                { surface: 'cli', authority: 'present_user', serverId: home.serverId, actionRequestId: randomUUID(),
                    presentUserConfirmation: { actionId: 'approval.request.decide' } });
            const settled = await approvals.approvalsGet({ artifactId: approval.artifactId, serverId: home.serverId });
            const reviewAdmissions = deploymentReads.filter(read => read.review);
            const outcome = decision.ok ? { status: settled?.status, code: settled?.execution?.ok === false
                ? settled.execution.errorCode : undefined, reason: settled?.execution?.ok === false
                ? readRecord(settled.execution.details).reason : undefined } : { code: decision.errorCode };
            expect(reviewAdmissions, JSON.stringify({ outcome, deploymentReads: deploymentReads.slice(readsBeforeDecision),
                daemonRequests: daemon.readReceivedMethods().length - rpcBeforeDecision })).toContainEqual(
                expect.objectContaining({ requester: true, signed: true, status: 200 }));
            // The daemon carries out the approved Ask with that sign-in, and the Home refuses it nothing.
            expect(machineSignInRequests.length > machineSignInsBeforeDecision).toBe(accountCase === 'distinct');
            if (checkWrongReviewScope) {
                expect(reviewScopeRefusals).toEqual([
                    { status: 401, phase: 'verification_purpose' },
                    { status: 401, phase: 'verification_purpose' },
                    { status: 401, phase: 'verification_purpose' },
                ]);
            }
        }
        expect(machineSignInRequests.filter(({ status }) => status === 401 || status === 403)).toEqual([]);
        if (press) {
            expect(press.ok ? 'ok' : press.errorCode, observations).toBe('action_interactive_review_required');
            const details = press.ok ? undefined : press.details;
            if (!details || typeof details !== 'object' || !('reviewDigest' in details)
                || typeof details.reviewDigest !== 'string') throw new Error('Mounted press omitted the review digest');
            expect(computeActionReviewDigestV1(actionId, { actionArgs: opened.actionArgs, preview: opened.preview })
                === details.reviewDigest, 'Same reviewed operands and preview through both callers').toBe(true);
        }
        if (!provider) {
            const unrelated = await db.account.create({ data: { encryptionMode: 'plain' } });
            // Share only the Machine. The Source and Environment belong to the requester.
            await db.teamMembership.create({ data: { teamId: team.id, accountId: unrelated.id, role: 'member' } });
            const unrelatedCredentials = { token: await createAccountTokenForTests(unrelated.id, { kind: 'account', authority: 'present_user' }), encryption: null };
            if (combined) {
                if (!signedReview) throw new Error('The combined Action never sent its signed Own Server review');
                const { proof: _originalProof, ...body } = signedReview.input;
                // A valid installation signature for this Account cannot grant access to the requester's Environment.
                const proof = signMachineInstallationProof({ payload: { version: 1, accountId: unrelated.id,
                    machineId: body.machineId, installationId: body.installationId,
                    deploymentSecretLaunch: { requestBodyDigest: computeEnvironmentSecretLaunchAdmissionDigestV1(body) },
                }, privateKey: home.keys.secretKey });
                const refused = await fetch(`${home.baseUrl}${signedReview.path}`, { method: 'POST',
                    headers: { Authorization: `Bearer ${unrelatedCredentials.token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...body, proof }),
                });
                expect({ status: refused.status, code: readRecord(await refused.json()).error })
                    .toEqual({ status: 404, code: 'deployment_unavailable' });
            } else {
                const unrelatedExecutor = createCliActionExecutorFromCredentials({
                    credentials: unrelatedCredentials, readCredentials: async () => unrelatedCredentials,
                    externalActionClient: true, machineId: home.machineId, serverId: home.serverId,
                    serverIdentityId: home.serverId, serverApiUrl: home.baseUrl,
                });
                const refused = await unrelatedExecutor.execute(actionId, input, { surface: 'cli', authority: 'present_user',
                    serverId: home.serverId, actionRequestId: randomUUID(), presentUserConfirmation: { actionId } });
                expect(refused.ok ? 'ok' : refused.errorCode).toBe('deployment_unavailable');
            }
            const writes = await Promise.all([
                db.artifact.count({ where: { accountId: unrelated.id } }),
                db.projectSource.count({ where: { createdByAccountId: unrelated.id } }),
                db.deploymentEnvironment.count({ where: { createdByAccountId: unrelated.id } }),
                db.deploymentTargetLink.count({ where: { createdByAccountId: unrelated.id } }),
                db.deployment.count({ where: { requestedByAccountId: unrelated.id } }),
            ]);
            expect(writes).toEqual([0, 0, 0, 0, 0]);
        }
    } finally {
        try { for (const dispose of cleanup.reverse()) await dispose(); }
        finally { vi.unstubAllEnvs(); reloadConfiguration(); }
    }
}
