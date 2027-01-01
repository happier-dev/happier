import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from 'fastify';
import nacl from 'tweetnacl';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { AccountSettingsSchema, encodePlainArtifactStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import type { ClientToServerEvents } from '@/api/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { configuration } from '@/configuration';
import { writeDaemonState } from '@/persistence';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp, registerAccountArtifactRoutes, registerMachineActionAuthorizationHomeHttp } from './widgetApproval.testkit';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions';
import { prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

afterEach(() => vi.restoreAllMocks());

it.each([
    { target: 'local daemon', machineId: undefined, liveDaemon: true },
    { target: 'explicit Machine', machineId: 'own-machine', liveDaemon: false },
    { target: 'missing local daemon', machineId: undefined, liveDaemon: false },
    { target: 'unbound Account', machineId: undefined, liveDaemon: false },
] as const)('routes a controllerless CLI Check with $target', async ({ target, machineId, liveDaemon }) => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-managed-check-' }, async () => {
        const accountId = 'check-owner';
        const origin = 'https://check-home.test';
        const homeId = 'srv_home';
        const accountBearer = target === 'unbound Account';
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
            provenance: accountBearer ? { v: 1, kind: 'account', authority: 'present_user' }
                : { v: 2, kind: 'terminal', authority: 'account_automation',
                    evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] } })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null, ...(!accountBearer ? { credentialProvenance: 'stored_session' as const } : {}) };
        const installationKeys = installationKeyPairFixture();
        const installation = { version: 1 as const, installationId: 'installation', createdAt: 1,
            publicKey: encodeBase64(installationKeys.ed25519PublicKey, 'base64url'),
            privateKey: encodeBase64(installationKeys.secretKey, 'base64url') };
        const settings = AccountSettingsSchema.parse({});
        const app = Fastify();
        const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, encryptionMode: 'plain' });
        const { issued } = registerMachineActionAuthorizationHomeHttp(app, { accountId, machineId: 'own-machine',
            serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: origin,
            credentials, accountEncryptionMode: 'plain', installation, actionId: 'machines.managed.inspect' });
        const managed = { id: 'controllerless', homeId, custodianAccountId: accountId,
            launch: { provider: { pluginId: 'test.provider', localId: 'cloud' }, schemaVersion: 1, name: 'Cloud', choices: {} },
            allocation: 'confirmed-absent', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 0,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } as const;
        app.post(managedMachineActionEndpointPathV1('machines.managed.get'), async () => managed);
        app.post('/v1/machines/managed/controller/context', async (request, reply) => {
            if (!accountBearer) return reply.code(403).send({ code: 'permission_denied' });
            expect(request.headers.authorization).toBe(`Bearer ${token}`);
            return { machine: managed, requestId: 'retained-check' };
        });
        const receiver = { id: 'own-machine', kind: 'persistent', active: true, installationId: installation.installationId,
            installationPublicKey: encodeBase64(installationKeys.ed25519PublicKey, 'base64'), installationMlDsa65PublicKey: Buffer.from(installationKeys.publicKey).toString('base64url'), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            revokedAt: null, replacedByMachineId: null,
            metadataVersion: 1, metadata: createMachineContentCodec({ encryptionMode: 'plain' }).encodeStored({
                host: 'own-machine', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
            access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
        app.get('/v1/machines/own-machine', async () => ({ machine: receiver }));
        app.get('/v1/machines', async () => [receiver]);
        app.post('/v1/actions/machines.managed.inspect', async request => {
            const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(body.executionAuthorization);
            expect(issued.get(authorization.token)?.binding).toEqual(authorization.binding);
            expect(authorization.binding).toMatchObject({ machineId: 'own-machine', actionId: 'machines.managed.inspect' });
            return ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.managed.inspect',
                requestId: body.envelope.requestId, execution: { ok: true, result: { machine: managed } } });
        });
        const restore = installAxiosFastifyAdapter({ app, origin });
        try {
            if (liveDaemon) {
                const controlToken = 'check-daemon-fixture';
                app.post('/ping', async request => {
                    expect(request.headers['x-happier-daemon-token']).toBe(controlToken);
                    return { status: 'ok' };
                });
                app.post('/actions/root/execute', async request => {
                    expect(request.headers['x-happier-daemon-token']).toBe(controlToken);
                    expect(request.body).toMatchObject({ actionId: 'machines.managed.inspect', input: { homeId, managedId: managed.id } });
                    return { ok: true, result: { machine: managed } };
                });
                const address = await app.listen({ port: 0, host: '127.0.0.1' });
                writeDaemonState({ pid: process.pid, httpPort: Number(new URL(address).port), startedAt: Date.now(),
                    startedWithCliVersion: 'test-cli', controlToken, accountId, machineId: 'own-machine' });
            }
            const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
                serverId: configuration.activeServerId, serverApiUrl: origin, serverIdentityId: homeId,
                ...(machineId ? { machineId } : {}),
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
                actionsSettingsProvider: { getActionsSettings: () => settings.actionsSettingsV1, getAccountSettings: () => settings } });
            const result = await executor.execute('machines.managed.inspect', { homeId, managedId: managed.id },
                { surface: 'cli', authority: accountBearer ? 'present_user' : 'account_automation', actionRequestId: 'controllerless-check' });
            expect(result, JSON.stringify(result)).toMatchObject(machineId || liveDaemon || accountBearer
                ? { ok: true, result: { machine: { id: managed.id } } }
                : { ok: false, errorCode: 'daemon_unavailable', details: { remedy: expect.any(String) } });
        } finally {
            restore();
            await app.close();
        }
    });
});

it.each(([
    ['machines.managed.delete', 'plain'], ['machines.managed.power.set', 'plain'],
    ['machines.managed.inspect', 'plain'], ['machines.managed.acquire', 'plain'],
    ['deployments.teardown', 'plain'], ['deployments.teardown', 'e2ee'],
    ['deployments.environments.update', 'plain'], ['deployments.environments.update', 'e2ee'],
    ['deployments.environments.create', 'plain'], ['deployments.environments.create', 'e2ee'],
    ['deployments.environments.create', 'plain', 'existing-source-first-link'],
    ['deployments.environments.create', 'plain', 'new-project-first-link'],
    ['machines.managed.delete', 'e2ee', 'admission-refused'],
    ['machines.managed.delete', 'plain', 'terminal-own-replay'],
    ['machines.command.run', 'plain', 'terminal-own-replay'],
] as const).map(([actionId, encryptionMode, createShape]) => [actionId, encryptionMode, createShape ?? ''] as const))
('settles public CLI %s approval replay at its origin (%s) %s', async (actionId, encryptionMode, createShape) => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-delete-replay-' }, async () => {
        const accountId = 'delete-owner';
        const admissionRefused = createShape === 'admission-refused';
        const workflowCommand = actionId === 'machines.command.run';
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
            provenance: admissionRefused || createShape === 'terminal-own-replay'
                ? { v: 2, kind: 'terminal', authority: 'account_automation', evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] }
                : { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const machineKey = new Uint8Array(32).fill(37);
        const credentials = { token, encryption: encryptionMode === 'e2ee' ? { type: 'dataKey' as const,
            machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey } : null, credentialProvenance: 'stored_session' as const };
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode: encryptionMode });
        const detail = createDeploymentEnvironmentDetailV1();
        const environment = { ...detail.environment, serverId: 'srv_home', controllerMachineId: 'controller',
            owner: { kind: 'account' as const, accountId } };
        const installationKeys = installationKeyPairFixture(new Uint8Array(32).fill(41));
        const target = { kind: 'machine' as const, machineId: 'controller' };
        // Captured #48 shape: the explicit controller target survives a public
        // approval read even when private execution authorization is absent.
        const preparedCreate = actionId === 'deployments.environments.create';
        const signedEnvironment = preparedCreate || actionId === 'deployments.environments.update';
        const freshDecision = !signedEnvironment && !admissionRefused && createShape !== 'terminal-own-replay';
        const firstLink = detail.targetLinks[0]!;
        const actionArgs = preparedCreate ? { serverId: configuration.activeServerId,
            ...(createShape === 'new-project-first-link'
                ? { newProject: { owner: { kind: 'account', accountId }, name: 'New compose project', requestKey: 'create-project' } }
                : { projectSourceId: 'source' }),
            requestKey: 'create-environment', protection: createShape ? 'nonProduction' : 'production', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: 'controller', contentArtifactId: environment.contentArtifactId,
            contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
            ...(createShape ? { buildMachineId: 'controller', firstTargetLink: {
                contentArtifactId: firstLink.targetLink.contentArtifactId,
                contentHeaderVersion: firstLink.targetLink.contentHeaderVersion, contentBodyVersion: firstLink.targetLink.contentBodyVersion,
                machines: [{ machineId: 'controller', installationId: 'installation' }],
            } } : {}) }
            : actionId === 'deployments.environments.update' ? { serverId: configuration.activeServerId, environmentId: environment.id,
            expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
            contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
            patch: { ingress: { kind: 'cloudflareTunnel' } } }
            : actionId === 'deployments.teardown' ? { serverId: 'srv_home', environmentId: 'environment',
            expectedRevision: 3, targetLinkId: 'own-server', expectedTargetLinkRevision: 2, requestKey: 'teardown', reason: 'manual' }
            : workflowCommand ? { command: 'printf approved' }
            : actionId === 'machines.managed.inspect' ? { homeId: 'srv_home', managedId: 'lima-leaf' }
            : actionId === 'machines.managed.acquire' ? { enrollmentIdentity: { kind: 'existingUser', role: 'personal' },
                selection: { kind: 'one-off', homeId: 'srv_home', controller: { machineId: 'controller', installationId: 'installation' },
                    launch: { provider: { pluginId: 'compute.example', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } }
            : { homeId: 'srv_home', managedId: 'lima-leaf', when: 'now', expectedRevision: 0,
                ...(actionId === 'machines.managed.delete' ? { intent: 'delete', reviewedDependencies: true } : { intent: 'stop' }) };
        // Signed Environment approvals retain the Account root and installation
        // proof over the reviewed input; this terminal has no machine signer.
        const authorization = signedEnvironment
            ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-ingress-root', binding: {
                accountId, custodianAccountId: accountId, serverIdentityId: 'srv_home', machineId: 'controller',
                installationId: 'installation', actionId, authentication: { kind: 'account', tokenEpoch: 1 },
                accountEncryptionMode: encryptionMode, ...(!preparedCreate ? { environmentId: environment.id } : {}),
                requestId: 'original-delete', requestEnvelopeDigest: 'a'.repeat(43),
                target, deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, actionArgs),
            } }) : undefined;
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: workflowCommand ? 'agent' : 'cli' }, requestedSurface: workflowCommand ? 'agent' : 'cli', actionId,
            actionArgs, summary: 'Control managed machine.',
            approval: { flow: 'deferred', result: 'required' },
            executionOriginV1: { v: 1, authority: authorization || workflowCommand ? 'account_automation' : 'present_user', surface: workflowCommand ? 'agent' : 'cli',
                caller: workflowCommand ? { kind: 'workflowRun', runId: 'native-workflow', authorization: {
                    principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
                }, authenticatedStarterV1: { requestRef: 'accepted-start', requester: { serverId: 'srv_home', accountId } } } : { kind: 'host' },
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', accountId,
                machineId: 'controller', target: { kind: 'machine', machineId: 'controller', ...(workflowCommand ? {
                    project: { machineId: 'controller', directory: '/workspace' },
                } : {}) },
                actionId, requestId: 'original-delete', ...(authorization ? {
                    externalActionExecutionAuthorization: authorization,
                    externalActionInputSignature: signExternalActionApprovalInputV1({ authorizationToken: authorization.token,
                        actionId, input: actionArgs, target, privateKey: installationKeys.secretKey }),
                } : {}) } });
        const app = Fastify();
        const { data: { contentKeyFingerprint } } = await createAccountEncryptionCurrentnessRequestFixture(credentials)();
        const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_home', encryptionMode,
            ...(contentKeyFingerprint ? { contentKeyFingerprint } : {}),
            // Another person's Machine receives this Account's own Action choices, read from its sealed settings.
            ...(credentials.encryption ? { settingsContent: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
                material: credentials.encryption, payload: {}, randomBytes: nacl.randomBytes }) } } : {}) });
        const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode });
        const seal = (value: unknown) => resource.mode === 'e2ee'
            ? encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64') : encodePlainArtifactStoredContent(value);
        artifacts.seed('delete-approval', seal(buildApprovalRequestArtifactHeaderV1(request)),
            seal({ body: JSON.stringify(request) }), resource.dataEncryptionKey ?? undefined);
        if (signedEnvironment) {
            artifacts.seed(environment.contentArtifactId,
                seal({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }),
                seal({ body: JSON.stringify(detail.content) }), resource.dataEncryptionKey ?? undefined);
            if (createShape) artifacts.seed(firstLink.targetLink.contentArtifactId,
                seal({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'First own-server target' }),
                seal({ body: JSON.stringify(firstLink.content) }), resource.dataEncryptionKey ?? undefined);
            app.get(`/v1/deployments/environments/${environment.id}`, async () => ({ ok: true, environment,
                targetLinks: detail.targetLinks.map(item => item.targetLink) }));
        }
        const paths: string[] = [];
        const environmentPatches: string[] = [];
        const environmentCreates: string[] = [];
        app.addHook('onRequest', async request => {
            paths.push(request.url);
            if (request.method === 'POST' && request.url === '/v1/deployments/environments') environmentCreates.push(request.url);
            if (request.method === 'PATCH' && request.url.startsWith('/v1/deployments/environments/')) environmentPatches.push(request.url);
        });
        const machineCodec = createMachineContentCodec(resource.mode === 'plain' ? { encryptionMode: 'plain' }
            : { encryptionKey: resource.dataKey, encryptionVariant: 'dataKey' });
        const machine = { id: 'controller', kind: 'persistent', active: true,
            installationId: 'installation', installationPublicKey: encodeBase64(installationKeys.ed25519PublicKey, 'base64'), installationMlDsa65PublicKey: Buffer.from(installationKeys.publicKey).toString('base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: resource.dataEncryptionKey, runnerContentKeyBinding: null,
            metadata: machineCodec.encodeStored(MachinePublishedMetadataV1Schema.parse({ host: 'controller', platform: 'linux',
                happyCliVersion: '0.3', homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier',
                ...machineMetadataKeysFixture(encodeBase64(installationKeys.publicKey, 'base64url')) })), metadataVersion: 1,
            access: { custodian: { accountId: admissionRefused ? 'foreign-machine-owner' : accountId, displayName: 'Owner' }, role: 'manage', resourceMode: encryptionMode, accessState: 'ready' } };
        app.get('/v1/machines/controller', async () => ({ machine }));
        app.get('/v1/machines', async () => [machine]);
        if (admissionRefused || createShape === 'terminal-own-replay') app.post('/v1/actions/approval.request.decide/execution-authorization', async (request, reply) => {
            // Home refuses a paired terminal's fresh reviewer root. Keep the
            // real CLI decision, Artifact lifecycle, codecs and replay routing.
            const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
            expect(body.envelope.v).toBe(encryptionMode === 'e2ee' ? 2 : 1);
            return reply.code(403).send({ error: 'credential_scope_denied' });
        });
        const origin = 'https://delete-home.test';
        if (freshDecision) {
            const { issued } = registerMachineActionAuthorizationHomeHttp(app, { accountId, machineId: 'controller',
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverHttpBaseUrl: origin,
                credentials, accountEncryptionMode: encryptionMode,
                installation: { version: 1, installationId: 'installation', createdAt: 1,
                    publicKey: encodeBase64(installationKeys.ed25519PublicKey, 'base64url'),
                    privateKey: encodeBase64(installationKeys.secretKey, 'base64url') } });
            // The remote receiver acknowledgement is a network boundary, as
            // the legacy Socket.IO acknowledgement below is for retained roots.
            app.post('/v1/actions/approval.request.decide', async request => {
                expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
                const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
                expect(body.machineId).toBe('controller');
                expect(body.envelope.target).toEqual(target);
                expect(body.envelope.v).toBe(encryptionMode === 'e2ee' ? 2 : 1);
                const admitted = ExternalActionExecutionAuthorizationV1Schema.parse(body.executionAuthorization);
                expect(issued.get(admitted.token)?.binding).toEqual(admitted.binding);
                expect(admitted.binding).toMatchObject({ accountId, custodianAccountId: accountId,
                    serverIdentityId: 'srv_home', machineId: 'controller', installationId: 'installation',
                    actionId: 'approval.request.decide', requestId: body.envelope.requestId, accountEncryptionMode: encryptionMode });
                const execution = actionId === 'deployments.teardown'
                    ? { ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN', effectAttempted: false }
                    : { ok: true, result: outcome };
                if (body.envelope.v === 2) {
                    if (!credentials.encryption) throw new Error('Encrypted Home response requires Account material');
                    return prepareExternalActionResponseV2({
                        material: credentials.encryption, randomBytes: nacl.randomBytes,
                        binding: projectExternalActionEncryptionBindingV2(admitted.binding),
                        request: body.envelope, executedMachineId: 'controller', execution,
                    }).response;
                }
                return ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'approval.request.decide',
                    requestId: body.envelope.requestId, execution });
            });
        }
        const restore = installAxiosFastifyAdapter({ app, origin });
        const sockets = await createRequesterCurrentnessSocketHarness();
        type Call = Parameters<ClientToServerEvents[typeof SOCKET_RPC_EVENTS.CALL]>[0];
        const calls: Call[] = [];
        const accountSettings = AccountSettingsSchema.parse({});
        const deleted = workflowCommand ? { exitCode: 0, stdout: 'approved', stderr: '' }
            : preparedCreate ? { ok: true, environmentId: environment.id, revision: 1 }
            : actionId === 'deployments.environments.update'
            ? { ok: true, environmentId: environment.id, revision: environment.revision + 1 }
            : { kind: 'accepted', managedId: 'lima-leaf', intentRevision: 1,
                operation: { operationId: 'native-delete-operation' } };
        const outcome = { ok: true, status: 'executed', execution: { executedAtMs: 2,
            ok: true, effectAttempted: true, result: deleted } };
        const rpcContent: SocketRpcContent = machineCodec.mode === 'plain' ? { mode: 'plain' } : { mode: 'e2ee', cipher: {
            encryptRaw: async value => machineCodec.encodeRpc(value),
            decryptRaw: async value => machineCodec.decodeRpc(value),
        } };
        // Home HTTP and the remote controller's Socket.IO acknowledgement are
        // boundaries; the CLI, Artifact reader, decision and replay owner are real.
        sockets.server.on('connection', socket => {
            socket.on(SOCKET_RPC_EVENTS.CALL, async (call: Call, acknowledge: (result: unknown) => void) => {
                calls.push(call);
                if (actionId === 'deployments.teardown') {
                    acknowledge({ ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' });
                    return;
                }
                const request = await socketRpcCodec.decodeRequestParams(rpcContent, call.params, call.method);
                acknowledge({ ok: true, result: await socketRpcCodec.encodeResponse(rpcContent,
                    { ok: true, result: outcome }, request.callId) });
            });
        });
        try {
            const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverApiUrl: origin, serverIdentityId: 'srv_home',
                resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }),
                actionsSettingsProvider: { getActionsSettings: () => accountSettings.actionsSettingsV1,
                    getAccountSettings: () => accountSettings },
                });
            const result = await executor.execute('approval.request.decide', { artifactId: 'delete-approval', decision: 'approve' },
                { surface: 'cli', authority: 'present_user', actionRequestId: 'approve-delete' });
            if (admissionRefused) {
                expect(paths, JSON.stringify(result)).toContain('/v1/actions/approval.request.decide/execution-authorization');
                expect(paths).not.toContain('/v1/actions/approval.request.decide');
                expect(calls).toEqual([]);
                expect(result, JSON.stringify(result)).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'credential_scope_denied' });
                const persisted = await runWithServerHttpBaseUrl(origin, () =>
                    createCredentialedAccountArtifactStore(credentials).read('delete-approval'));
                expect(persisted && approvalArtifactBodyMatchesHeaderV1(persisted.header, typeof persisted.body === 'string' ? persisted.body : null)).toMatchObject({
                    // Nothing ran, so the person can answer this Ask again.
                    family: 'built_in', request: { status: 'open' },
                });
                return;
            }
            if (freshDecision) {
                expect(paths.filter(path => path.startsWith('/v1/actions/approval.request.decide'))).toEqual([
                    '/v1/actions/approval.request.decide/execution-authorization', '/v1/actions/approval.request.decide',
                ]);
                expect(calls).toEqual([]);
            }
            if (actionId === 'deployments.teardown') {
                // #59: a relay admission refusal reaches the person and leaves their Ask to answer again,
                // without admitting a teardown receipt or advertising unknown effects.
                expect(result, JSON.stringify({ result, paths })).toMatchObject({ ok: false, effectAttempted: false, errorCode: 'RPC_FORBIDDEN' });
                const persisted = await runWithServerHttpBaseUrl(origin, () =>
                    createCredentialedAccountArtifactStore(credentials).read('delete-approval'));
                expect(persisted).not.toBeNull();
                expect(persisted && approvalArtifactBodyMatchesHeaderV1(persisted.header, typeof persisted.body === 'string' ? persisted.body : null)).toMatchObject({
                    family: 'built_in', request: { status: 'open' } });
                expect(paths.some(path => path.endsWith('/teardown'))).toBe(false);
                return;
            }
            expect(result, JSON.stringify({ result, paths, calls })).toMatchObject({ ok: true, result: { ok: true, status: 'executed',
                execution: { ok: true, effectAttempted: true, result: deleted } } });
            if (!freshDecision) expect(calls).toMatchObject([{ method: `controller:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}` }]);
            if (createShape === 'terminal-own-replay') {
                // Consent was committed by the local CLI decision owner. The
                // paired credential delivers replay without minting a new reviewer.
                expect(paths).not.toContain('/v1/actions/approval.request.decide/execution-authorization');
                expect(paths).not.toContain('/v1/actions/approval.request.decide');
            }
            if (signedEnvironment) {
                expect(calls).toHaveLength(1);
                expect(environmentPatches).toEqual([]);
                expect(environmentCreates).toEqual([]);
            } else if (!workflowCommand) {
                expect(paths).not.toContain(managedMachineActionEndpointPathV1(actionId));
            }
        } finally {
            restore();
            await sockets.close();
            await app.close();
        }
    });
});
