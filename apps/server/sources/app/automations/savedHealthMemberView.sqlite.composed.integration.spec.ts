import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { expect, it, vi, beforeEach } from 'vitest';
import nacl from 'tweetnacl';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { executeDeploymentAction } from '@happier-dev/protocol/actions/executor/deploymentAction';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { projectSourceShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { DeploymentActionInputSchemasV1, DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { WorkflowTriggerAddRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AccountKvEntry, AccountKvService } from '@happier-dev/plugin-sdk/storage';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountEncryptionCurrentness';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { registerPluginAvailabilityRoutes } from '@/app/plugins/availability/routes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { readAutomationEventStoredDefinitionsV1 } from '@/app/automations/automationEventStoredDefinitionService';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from '../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost';
import { createSavedHealthChecksHost } from '../../../../cli/src/deployments/healthChecks/savedHealthChecks';
import { createCliDeploymentActionDeps } from '../../../../cli/src/deployments/createCliDeploymentActionDeps';
import { createPrepareEnvironmentContentForHost } from '../../../../cli/src/deployments/prepareEnvironmentContentForHost';
import { createAutomationAccountEncryptionMaterialSnapshotV1 } from '../../../../cli/src/plugins/runtime/automations/automationAccountCurrentness';
import { createUnavailablePluginServices } from '../../../../cli/src/plugins/runtime/invocation/services/unavailable';
import type { PluginInvocationServicesSeed } from '../../../../cli/src/plugins/runtime/invocation/services/types';
import { executeExternalAction } from '../../../../cli/src/daemon/externalActions/executeExternalAction';
import { prepareRequesterAccountActionContext } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { createCredentialedAccountArtifactStore } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { requesterAccountEncryptionMode } from '../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import { installRealActionExecutorModuleLoader } from '../../../../ui/sources/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '../../../../ui/sources/dev/testkit';
import { plugin } from '../../../../../packages/plugins/machine-services/src/manifest';
import { createHealthCheckSourceAdapter } from '../../../../../packages/plugins/machine-services/src/healthObserver';
import { createRotatedE2eeAccount, type RotatedE2eeAccountFixture } from '@/testkit/rotatedAccount';

import { seedSavedChecksEnvironment } from './savedHealthEnvironment.testkit';
import * as installationStore from '../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '../../../../cli/src/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

vi.mock('socket.io-client', async importOriginal =>
    (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../ui/sources/modal', async () => (await import('../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);

it.each([
    { mode: 'Plain', scope: '', checkSessionIsolation: false },
    { mode: 'E2EE', scope: '', checkSessionIsolation: false },
    { mode: 'Plain', scope: ' without access to the reader’s Session', checkSessionIsolation: true },
] as const)('reads the author’s saved Environment check through App → Home → watcher as another $mode Account$scope',
async ({ mode, checkSessionIsolation }) => {
    const encrypted = mode === 'E2EE';
    const serverId = `srv_${'e'.repeat(32)}`;
    const serverHttpBaseUrl = 'https://member-health.test';
    const sql = await createLightSqliteHarness({ tempDirPrefix: 'saved-health-member-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: serverId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const abort = new AbortController();
    const { signal } = abort;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let restoreLoader: (() => void) | undefined;
    // The rotated Account's history read requires a persisted App sign-in.
    const token = (id: string) => auth.createToken(id, undefined, { kind: 'account', authority: 'present_user',
        signIn: encrypted ? 'new' : { none: 'readiness' } });
    const bearer = (value: string) => ({ authorization: `Bearer ${value}`, ...currentAccountStoredContentCompatibilityHeaders });
    try {
        const team = await db.team.create({ data: { name: 'Shared production' } });
        const installation = installationKeyPairFixture();
        const authorAccount = encrypted ? await createRotatedE2eeAccount() : null;
        const readerAccount = encrypted ? await createRotatedE2eeAccount() : null;
        const reader = await seedSavedChecksEnvironment(serverId, undefined, undefined, false,
            readerAccount ? { owner: readerAccount } : undefined);
        await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.owner.id, role: 'member' } });
        const author = await seedSavedChecksEnvironment(serverId, team.id, undefined, false, authorAccount && readerAccount ? {
            owner: authorAccount, watcherInstallationPublicKey: installation.publicKey, teammate: readerAccount,
        } : undefined);
        const [authorToken, readerToken] = await Promise.all([token(author.owner.id), token(reader.owner.id)]);
        function createContentMaterial(account: RotatedE2eeAccountFixture) {
            return { type: 'dataKey' as const, publicKey: account.retiredContent.publicKey,
                machineKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot };
        }
        const authorMaterial = authorAccount ? createContentMaterial(authorAccount) : null;
        const readerMaterial = readerAccount ? createContentMaterial(readerAccount) : null;
        const ownerCredentials = { token: authorToken, encryption: authorMaterial };
        const sourceCustody = { kind: 'bundled_first_party', packagedRuntime: {
            kind: 'source_declaration', packageName: '@happier-dev/plugins-machine-services',
        } } as const;
        const machineId = author.controller.id;
        const installationId = author.controller.installationId;
        if (!installationId) throw new Error('Expected installed watcher');
        const recipient = installationRecipientFixture(installation, installationId);
        const installationXWingPublicKey = new Uint8Array(recipient.installationXWing.publicKey);
        await db.machine.update({ where: { id: machineId }, data: { installationMlDsa65PublicKey: installation.publicKey, installationXWingPublicKey,
            // The author's own daemon confirms its key with the Account's current root.
            ...(authorAccount ? {
                installationKeySelfBindingV1: new Uint8Array(Buffer.from(sealMachineInstallationKeySelfBindingV1({
                    contentRoot: authorAccount.rotatedRoot, randomBytes: nacl.randomBytes, target: { homeId: serverId, accountId: author.owner.id,
                        machineId, installationId, installationMlDsa65PublicKey: installation.publicKey, installationXWingPublicKey } }), 'base64')) } : {}),
            active: true, lastActiveAt: new Date(), operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        registerAccountProfileRoute(app);
        registerAutomationV3Routes(app);
        registerDeploymentRoutes(app);
        artifactsRoutes(app);
        machinesRoutes(app);
        featuresRoutes(app);
        kvRoutes(app);
        registerPluginAvailabilityRoutes(app);
        const readerSession = checkSessionIsolation ? await db.session.create({ data: {
            accountId: reader.owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        }, select: { id: true } }) : undefined;
        if (readerSession) {
            registerSessionListingRoutes(app);
            // The test app supplies the reader's live publisher at the socket boundary.
            app.decorate('resolveCurrentSessionMachine', async ({ accountId, sessionId }: { accountId: string; sessionId: string }) =>
                accountId === reader.owner.id && sessionId === readerSession.id ? reader.controller.id : null);
        }
        const occurrenceId = randomUUID();
        const materializationId = 'daemon-selected:happier.machine.services';
        const materialization = { pluginId: plugin.manifest.id, machineId, materializationId };
        const pluginIdentity = { id: plugin.manifest.id, version: plugin.manifest.version };
        const owner = createAutomationEventAdoptedDefinitionSetHostV1({ credentials: ownerCredentials,
            caller: materialization, occurrenceId, sourceCustody, transport: { kind: 'checkpointedPull' },
            occurrenceSignal: signal, isOccurrenceCurrent: () => !signal.aborted,
            revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            resolveAccountEncryptionMaterial: async () => createAutomationAccountEncryptionMaterialSnapshotV1(ownerCredentials),
            resolveAccountEncryptionCurrentness: async () => {
                if (!encrypted) return { mode: 'plain', version: 1, signingKeyFingerprint: 'aemk1_signing',
                    contentKeyFingerprint: null, updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } };
                const account = await db.account.findUniqueOrThrow({ where: { id: author.owner.id }, select: accountEncryptionCurrentnessSelect });
                const current = projectAccountEncryptionCurrentnessFromRow(account);
                if (!current) throw new Error('Expected the author’s Account encryption currentness');
                return current;
            },
            readStoredDefinitions: ({ input }) => readAutomationEventStoredDefinitionsV1({ accountId: author.owner.id, input,
                caller: { ...materialization, machineInstallationId: installationId, sourceCustody } }),
        });
        const rows = new Map<string, AccountKvEntry>();
        const unavailable = async (): Promise<never> => { throw new Error('Unexpected Account KV operation'); };
        const kv: AccountKvService = {
            async get<TValue extends JsonValue = JsonValue>(key: string) {
                // Both read and write cross this in-memory Account KV boundary.
                // Match the generic host storage API, where the reader validates the JSON.
                return (rows.get(key) as AccountKvEntry<TValue> | undefined) ?? null;
            },
            async set(key, value, options) {
                const prior = rows.get(key);
                expect(options?.expectedVersion).toBe(prior?.version ?? 'absent');
                const version = (prior?.version ?? 0) + 1;
                rows.set(key, { version, value });
                return { version };
            },
            list: unavailable, delete: unavailable,
            async transaction(operation) { return operation(kv); },
        };
        const baseServices = createUnavailablePluginServices();
        const actions = { ...baseServices.actions, execute: (async (ref, raw) => {
            if (ref !== 'deployments.environments.get') throw new Error('Unexpected watcher Action');
            const args = DeploymentActionInputSchemasV1['deployments.environments.get'].parse(raw);
            const response = await app.inject({ method: 'GET',
                url: `/v1/deployments/environments/${args.environmentId}?${new URLSearchParams({ serverId: args.serverId })}`,
                headers: bearer(authorToken) });
            expect(response.statusCode, response.body).toBe(200);
            return DeploymentEnvironmentGetResultV1Schema.parse(response.json());
        }) as typeof baseServices.actions.execute };
        const probeUrls: string[] = [];
        const http = { ...baseServices.http, async requestStream(input) {
            probeUrls.push(input.url);
            return { status: 503, headers: {}, chunks: (async function* () {})(), finalUrl: input.url, dispose: async () => {} };
        } } satisfies HttpService;
        const host = createSavedHealthChecksHost({ serverId, homeServerIdentityId: serverId, sourceAccountId: author.owner.id,
            resolveAdoptedDefinitionSet: () => owner, readObserver: () => ({ machineId, installationId }),
            openDomainArtifact: async () => null,
            async readEnvironmentSavedResults(request, _seed, requestSignal) {
                const { createCliSavedEnvironmentHealthCheckDefinitionsReader } = await import('../../../../cli/src/session/actions/workflowTriggers');
                const { readSavedEnvironmentHealthResults } = await import('../../../../../packages/plugins/machine-services/src/healthResultProjection');
                const read = createCliSavedEnvironmentHealthCheckDefinitionsReader({ credentials: ownerCredentials,
                    serverHttpBaseUrl, signal: requestSignal });
                const definitions = await read(request);
                expect(definitions).toHaveLength(request.triggerIds.length);
                return readSavedEnvironmentHealthResults(kv, { environmentId: request.environmentId, definitions }, requestSignal);
            },
        });
        const watcherSeed = (id: string, surface: PluginInvocationServicesSeed['surface']) => ({
            plugin: pluginIdentity, contribution: { id, qualifiedId: `${pluginIdentity.id}/${id}` },
            occurrenceId, correlationId: randomUUID(), surface, signal, isOccurrenceCurrent: () => !signal.aborted,
            resolveCurrentPluginMaterializationRef: () => materialization,
        }) satisfies PluginInvocationServicesSeed;
        const resolveRequestHeaders = async (context: ActionExecutorContext, effectActionId: string,
            request: Readonly<{ method: string; path: string; body?: unknown }>) => {
            const projection = context.externalActionExecutionAuthorization?.requesterHttpProjection;
            if (projection) {
                const headers = await projection.createRequestHeaders({ ...request, effectActionId });
                const mode = projection.accountEncryptionMode ?? context.externalActionExecutionAuthorization?.binding.accountEncryptionMode;
                return headers ? { ...currentAccountStoredContentCompatibilityHeaders,
                    ...(mode === undefined ? {} : { [requesterAccountEncryptionMode]: mode }), ...headers } : null;
            }
            // The test daemon has only the author's own Account credential.
            return context.externalActionExecutionAuthorization?.binding.accountId === author.owner.id ? bearer(authorToken) : null;
        };
        const deployment = createCliDeploymentActionDeps({ serverHttpBaseUrl, admitAccount: () => null, resolveRequestHeaders,
            prepareEnvironment: createPrepareEnvironmentContentForHost({ credentials: ownerCredentials, serverHttpBaseUrl, resolveRequestHeaders,
                accountArtifacts: createCredentialedAccountArtifactStore(ownerCredentials, { serverIdentityId: serverId }),
            }),
            async dispatchReceipt() { throw new Error('Publishing a watcher pin must not dispatch a deployment'); } });
        let watcherDispatches = 0;
        const delivered: { authorization?: ActionExecutorContext['externalActionExecutionAuthorization'] } = {};
        const executor: Parameters<typeof executeExternalAction>[0]['executor'] = { async execute(id, raw, context) {
            if (id === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1) {
                if (!context) throw new Error('The deployment update must have admitted context');
                return executeDeploymentAction(id, DeploymentActionInputSchemasV1[id].parse(raw), context, deployment);
            }
            const invoked = ActionInvokeInputSchema.parse(raw);
            watcherDispatches++;
            if (checkSessionIsolation) delivered.authorization = context?.externalActionExecutionAuthorization;
            const seed = { ...watcherSeed(invoked.action.localId, 'ui'), ...(context ? { approvalContext: context } : {}) };
            const healthChecks = host.bind(seed, { actions, http });
            if (!healthChecks) throw new Error('Expected bound watcher');
            const kit = await createPluginTestkit({ manifest: plugin.manifest, module: { activate: plugin.activate },
                services: { healthChecks } });
            try {
                const result = await kit.invokeAction(invoked.action.localId, invoked.input, { surface: 'ui' });
                return { ok: true, result };
            } finally { await kit.dispose(); }
        } };
        registerExternalActionRoutes(app, { dispatch: async request => executeExternalAction({
            receivingCustody: testAccountActionCustody,
            actionId: request.actionId, envelope: request.envelope, principal: request.principal,
            ...(request.executionAuthorization ? { executionAuthorization: request.executionAuthorization } : {}),
            ...(request.admittedMachine ? { machineAdmission: request.admittedMachine } : {}),
            currentMachineId: machineId, currentInstallationId: installationId, currentAccountId: author.owner.id,
            currentServerId: serverId, currentServerHttpBaseUrl: serverHttpBaseUrl, surface: 'ui',
            externalActionMachineRequestPrivateKey: installation.secretKey,
            ...(authorMaterial ? { resolveEncryption: async () => ({ serverIdentityId: serverId, material: authorMaterial }) } : {}),
            verifyExecutionAuthorization: proof => verifyExternalActionExecutionAuthorizationCurrent({
                ...proof, installationId, privateKey: installation.secretKey, serverHttpBaseUrl,
            }),
            resolveTarget: async ({ target }) => target?.kind === 'machine' && target.machineId === machineId ? target : null,
            executor,
            ...(encrypted ? { prepareRequesterAccountContext: preparation => prepareRequesterAccountActionContext({
                ...preparation, purpose: preparation.purpose ?? { kind: 'external_action' },
                machineId, installationId, installationPrivateKey: installation.secretKey,
                ownCredentials: ownerCredentials, serverId, serverIdentityId: serverId, serverHttpBaseUrl,
                isCurrent: () => verifyExternalActionExecutionAuthorizationCurrent({
                    authorization: preparation.authorization, effectActionId: preparation.authorization.binding.actionId,
                    target: preparation.authorization.binding.target, installationId,
                    privateKey: installation.secretKey, serverHttpBaseUrl, signal: preparation.signal,
                }),
                createExecutor: () => executor,
            }) } : {}),
        }) });
        await app.ready();
        const readerMachine = await app.inject({ method: 'GET', url: `/v1/machines/${machineId}`, headers: bearer(readerToken) });
        expect(readerMachine.statusCode, readerMachine.body).toBe(404);

        const authorSave = author.create(machineId, 'checkout-author', true);
        const readerSave = reader.create(reader.controller.id, 'build-reader', true);
        restoreLoader = await installRealActionExecutorModuleLoader();
        const { captureActiveServerAccountScopeLifetime } = await import('../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
        const { addWorkflowTrigger } = await import('../../../../ui/sources/sync/domains/workflows/workflowTriggerActions');
        const { readSharedEnvironmentSavedHealth } = await import('../../../../ui/sources/components/projects/deployments/readEnvironmentSavedHealth');
        const { publishSavedHealthWatcherPin } = await import('../../../../ui/sources/components/projects/deployments/publishSavedHealthWatcherPin');
        async function restoreAccount(accountId: string, value: string, material: typeof authorMaterial) {
            await connection?.dispose();
            connection = await restoreServerAccountForTest({ serverUrl: serverHttpBaseUrl, serverIdentityId: serverId,
                accountId, credentials: { token: value, ...(material ? { encryption: {
                    publicKey: encodeBase64(material.publicKey), machineKey: encodeBase64(material.machineKey),
                    contentRoot: encodeBase64(material.contentRoot),
                } } : {}) }, configureSocket: configureConnectedServerSocketBoundary,
                request: async (url, init) => {
                    const parsed = new URL(String(url));
                    const response = await app.inject({ method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
                        url: parsed.pathname + parsed.search, headers: Object.fromEntries(new Headers(init?.headers)),
                        ...(init?.body ? { payload: String(init.body) } : {}) });
                    return new Response([204, 304].includes(response.statusCode) ? null : response.body,
                        { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
                } });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime || lifetime.scope.accountId !== accountId) throw new Error('Expected the addressed Account lifetime');
            return lifetime;
        }
        let authorAutomationId = authorSave.automationId;
        let authorTriggerId = authorSave.triggers[0]!.triggerId;
        if (encrypted) {
            const authorLifetime = await restoreAccount(author.owner.id, authorToken, authorMaterial);
            // The fixture shares the Project with the Team at the Home; on an encrypted Account the author's own record says so too.
            const { recordItemShare } = await import('../../../../ui/sources/sync/ops/teams/shareRecordTransport');
            await recordItemShare(authorLifetime.scope, 'artifact', { id: projectSourceShareIdV1(author.reference.projectSourceId),
                audience: { accountIds: [], teamIds: [team.id], groupIds: [] } });
            const receipt = await addWorkflowTrigger(WorkflowTriggerAddRequestV1Schema.parse({ trigger: authorSave.triggers[0]!.trigger, name: authorSave.name,
                observationOnly: { kind: 'observationOnly', deploymentEnvironment: author.reference } }), { accountLifetime: authorLifetime });
            if (!receipt.triggerId) throw new Error('Expected the saved encrypted trigger receipt');
            authorAutomationId = receipt.set.automationId;
            authorTriggerId = receipt.triggerId;

            const readerLifetime = await restoreAccount(reader.owner.id, readerToken, readerMaterial);
            await addWorkflowTrigger(WorkflowTriggerAddRequestV1Schema.parse({ trigger: readerSave.triggers[0]!.trigger, name: readerSave.name,
                observationOnly: { kind: 'observationOnly', deploymentEnvironment: reader.reference } }), { accountLifetime: readerLifetime });
            const unpinned = await readSharedEnvironmentSavedHealth(readerLifetime, author.environment.environmentId, signal);
            expect(unpinned.items).toEqual([]);
            expect(unpinned.unavailable).toMatchObject([{ code: 'installation_key_unbound', triggerIds: [authorTriggerId] }]);
            expect(watcherDispatches).toBe(0);

            const editingLifetime = await restoreAccount(author.owner.id, authorToken, authorMaterial);
            const { sync } = await import('../../../../ui/sources/sync/syncEngine');
            await sync.refreshMachines({ serverId: editingLifetime.scope.serverId });
            // The refreshed rows arrive first; the App opens their encrypted content right after.
            const { storage } = await import('../../../../ui/sources/sync/domains/state/storageStore');
            await vi.waitFor(() => expect(storage.getState().machineListByServerId[editingLifetime.scope.serverId]
                ?.find(machine => machine.id === machineId)?.metadata).toMatchObject({ installationKeyFingerprint: expect.any(String) }));
            await publishSavedHealthWatcherPin(editingLifetime, { receipt }, signal);
        } else {
            for (const [credentials, payload] of [[authorToken, authorSave], [readerToken, readerSave]] as const) {
                const response = await app.inject({ method: 'POST', url: '/v3/automations', headers: bearer(credentials), payload });
                expect(response.statusCode, response.body).toBe(200);
            }
        }
        await owner.refresh();
        const adopted = owner.readPublicProjection();
        if (adopted.kind !== 'available' || adopted.definitions.length !== 1) throw new Error('Expected the author’s saved check');
        const definition = adopted.definitions[0]!;
        const producer = createHealthCheckSourceAdapter();
        const source = producer.decode(definition);
        if (!source) throw new Error('Expected a runnable check');
        const seed = watcherSeed('health-observer', 'background');
        const healthChecks = host.bind(seed, { actions, http });
        if (!healthChecks) throw new Error('Expected bound health observer');
        const producerContext: BackgroundServiceContext = { ...seed, surface: 'background', invokedAtMs: Date.now(),
            materialization, services: { ...baseServices, actions, http, healthChecks, storage: { ...baseServices.storage,
                account: { kv, collection() { throw new Error('Unexpected Account Collection read'); } } } } };
        const attempt = { context: producerContext, definition, definitions: adopted.definitions, source, isCurrent: async () => true };
        const observation = await producer.observe(attempt);
        if (!observation.checkpoint) throw new Error('Expected the real observer to produce a retained check result');
        await producer.save({ ...attempt, checkpoint: observation.checkpoint });
        expect(probeUrls).toHaveLength(1);

        const lifetime = await restoreAccount(reader.owner.id, readerToken, readerMaterial);
        const shared = await readSharedEnvironmentSavedHealth(lifetime, author.environment.environmentId, signal);
        expect(shared.unavailable).toEqual([]);
        expect(shared.items).toMatchObject([{ automationId: authorAutomationId, triggerId: authorTriggerId,
            checkId: 'checkout-author', authorAccountId: author.owner.id, retained: { result: { status: 'down' } } }]);
        expect(JSON.stringify(shared)).not.toContain('build-reader');
        expect(probeUrls).toHaveLength(1);
        expect(watcherDispatches).toBe(1);

        if (readerSession) {
            const path = `/v2/sessions/${readerSession.id}?projection=status`;
            const ownRead = await app.inject({ method: 'GET', url: path, headers: bearer(readerToken) });
            expect(ownRead.statusCode).toBe(200);
            const authorization = delivered.authorization;
            expect(authorization?.binding).toMatchObject({
                accountId: reader.owner.id, custodianAccountId: author.owner.id, machineId,
                deploymentReadAdmission: { savedHealthWatcher: { environmentId: author.environment.environmentId } },
            });
            const projection = authorization?.requesterHttpProjection;
            if (!authorization || !projection) throw new Error('Expected the admitted watcher HTTP projection');
            const headers = await projection.createRequestHeaders({ method: 'GET', path, effectActionId: authorization.binding.actionId });
            if (!headers) throw new Error('Expected Home to decide the admitted watcher read purpose');
            const refusal = await app.inject({ method: 'GET', url: path,
                headers: { ...currentAccountStoredContentCompatibilityHeaders, ...headers } });
            expect(refusal.statusCode).toBe(401);
            expect(refusal.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'deployment_native_read_purpose' });
        }

        if (encrypted) {
            // The Home now offers a different public key for the same installation. The member
            // must keep the pin written into Environment content by the author.
            await db.machine.update({ where: { id: machineId }, data: { installationMlDsa65PublicKey: installationKeyPairFixture().publicKey } });
            const changedKey = await readSharedEnvironmentSavedHealth(lifetime, author.environment.environmentId, signal);
            expect(changedKey.items).toEqual([]);
            expect(changedKey.unavailable).toMatchObject([{ code: 'installation_key_mismatch', triggerIds: [authorTriggerId] }]);
            expect(watcherDispatches).toBe(1);
        }
    } finally {
        abort.abort();
        await connection?.dispose();
        restoreLoader?.();
        restoreHttp();
        await standardCleanup();
        await app.close();
        await sql.close();
    }
}, 180_000);
