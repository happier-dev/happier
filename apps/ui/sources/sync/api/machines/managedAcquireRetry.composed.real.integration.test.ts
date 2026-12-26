import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionDaemonDispatchRequestSchema, createExternalActionDaemonDispatchResponse } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, type ExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationXWingKeyV1 } from '@happier-dev/protocol/machines/identity/installationXWingKeySignatureV1';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { isManagedMachineCreationEnded } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { readManagedMachineCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import type { UiActionSentRequest } from '@/sync/api/externalActionAccountTransport';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';
import { db } from '../../../../../server/sources/storage/db';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerExternalActionRoutes } from '../../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher } from '../../../../../server/sources/app/api/socket/externalActionDispatcher';
import { createReleaseLessDeclarationV1 } from '../../../../../server/sources/app/plugins/availability/currentDeclaration';
import { createExternalActionAuthorizedRequestHeaders } from '../../../../../cli/src/api/externalActionExecutionAuthorization';
import { encryptLegacy } from '../../../../../cli/src/api/encryption';
import { fixture as nativeProvisioner } from '../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit';

describe('asking an encrypted Account\'s Home again for a computer whose first Start failed', () => {
    const homeId = `srv_${'b'.repeat(32)}`;
    const acquireId = 'machines.managed.acquire' as const;
    const admitPath = '/v1/machines/managed/controller/admit';
    let database: LightSqliteHarness;
    beforeAll(async () => {
        database = await createLightSqliteHarness({ tempDirPrefix: 'happier-acquire-retry-e2ee-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    }, 180_000);
    afterAll(async () => { if (database) await database.close(); });

    it('takes the same Start again on the same computer, and refuses a changed one under its request id', async () => {
        const secret = new Uint8Array(32).fill(47);
        const contentKey = deriveAccountMachineKeyFromRecoverySecret(secret);
        const account = await db.account.create({ data: {
            ...createSignedAccountContentBinding(nacl.box.keyPair.fromSecretKey(contentKey).publicKey), encryptionMode: 'e2ee' } });
        const installation = nacl.sign.keyPair();
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        const { publicKey: installationXWingPublicKey } = await createXWingDraft11Recipient(nacl.randomBytes(32));
        const installationXWingKeySignature = signMachineInstallationXWingKeyV1({
            installationId: controller.installationId,
            installationXWingPublicKey: encodeBase64(installationXWingPublicKey, 'base64url'),
        }, installation.secretKey);
        const installationKeySelfBindingV1 = sealMachineInstallationKeySelfBindingV1({
            contentRoot: deriveAccountContentRootV2(secret),
            randomBytes: nacl.randomBytes,
            target: { homeId, accountId: account.id, ...controller, installationPublicKey: installation.publicKey, installationXWingPublicKey },
        });
        await db.machine.create({ data: { id: controller.machineId, accountId: account.id, active: true,
            metadata: encodeBase64(encryptLegacy({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier',
                installationPublicKey: encodeBase64(installation.publicKey, 'base64url') }, secret)),
            dataEncryptionKey: null, installationId: controller.installationId,
            installationPublicKey: new Uint8Array(installation.publicKey),
            installationXWingPublicKey: new Uint8Array(installationXWingPublicKey),
            installationXWingKeySignature: Uint8Array.from(decodeBase64(installationXWingKeySignature, 'base64url')),
            installationKeySelfBindingV1: Uint8Array.from(decodeBase64(installationKeySelfBindingV1)),
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
        const manifest = PluginManifestV2Schema.parse(nativeProvisioner({ privateNative: true, nativeCommandArgs: [],
            supportedIntents: ['start', 'stop', 'delete'] }).manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id, enabled: true,
            writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId,
            machineId: controller.machineId, materializationId: randomUUID(), pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const received: Array<{ envelope: unknown; proof: string; text: string | undefined; managedId: string }> = [];
        // Only delivery to the daemon and its own work are substituted. Its admission call goes to the real Home.
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as never, forwardRpc: async call => {
            const { envelope, executionAuthorization: authorization } = ExternalActionDaemonDispatchRequestSchema.parse(call.callParams);
            if (envelope.v !== 2 || !authorization || !('authentication' in authorization.binding)) throw new Error('Expected the sealed, admitted start');
            const root = authorization.binding;
            const target = { kind: 'machine' as const, machineId: controller.machineId };
            const binding: ExternalActionEncryptionBindingV2 = { serverIdentityId: homeId, accountId: account.id,
                authentication: root.authentication, actionId: acquireId, requestId: envelope.requestId, target };
            const material = { type: 'dataKey' as const, machineKey: contentKey };
            const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding, envelope, material });
            const { agentStart, ...input } = ManagedAcquireInputV1Schema.parse(opened?.input);
            const body = { requestId: envelope.requestId, input, continuationPresent: true };
            const admitted = await app.inject({ method: 'POST', url: admitPath, payload: body,
                headers: createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: acquireId, target,
                    installationId: controller.installationId, method: 'POST', path: admitPath, body, privateKey: installation.secretKey }) });
            if (admitted.statusCode !== 200) throw new Error(admitted.body);
            const { machine } = admitted.json();
            received.push({ envelope, proof: authorization.token, text: agentStart?.initialInput?.text, managedId: machine.id });
            const prepared = prepareExternalActionResponseV2({ binding, request: envelope, material, randomBytes: nacl.randomBytes,
                executedMachineId: controller.machineId, execution: received.length === 1
                    ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }
                    : { ok: true, result: { managedId: machine.id } } });
            return { ok: true, result: createExternalActionDaemonDispatchResponse(prepared) };
        } }) });
        machinesRoutes(app);
        await app.ready();
        const credentials = { token, secret: encodeBase64(secret, 'base64url') };
        const homeResponses: Array<{ path: string; status: number }> = [];
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://acquire-retry-e2ee.test', serverIdentityId: homeId,
            accountId: account.id, accountMode: 'e2ee', credentials, currentAccount: true,
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) }],
            route: async request => {
                const response = await app.inject({ method: request.method as 'GET', url: request.url.pathname + request.url.search,
                    headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body as object }) });
                homeResponses.push({ path: request.path, status: response.statusCode });
                return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            } });
        const requestId = randomUUID();
        const start = (text: string) => ({ enrollmentIdentity: { kind: 'existingUser' as const, role: 'adopted' as const },
            selection: { kind: 'one-off' as const, homeId, controller,
                launch: { provider: { pluginId: manifest.id, localId: 'vm' }, schemaVersion: 1, name: 'Retry guest', choices: {} },
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false },
            agentStart: { creationKey: 'manual:retry', directory: { kind: 'managed' as const }, initialInput: { text },
                agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } } } });
        const sent: UiActionSentRequest = {};
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: homes.homes.home!.id, expectedAccountId: account.id };
        const press = (text: string, managedAcquireSentRequest: UiActionSentRequest, actionRequestId = requestId) => createFrontDoorActionExecute()
            .confirmed(acquireId, start(text), { ...context, actionRequestId, managedAcquireSentRequest });
        const readEarlier = (creationRequestId: string) => readManagedMachineCreation(createFrontDoorActionExecute(), { homeId, creationRequestId }, context);
        try {
            const fromRequest = homes.httpRequests.length;
            const fromResponse = homeResponses.length;
            const first = await press('Fix the build', sent);
            expect(first, JSON.stringify({
                requests: homes.httpRequests.slice(fromRequest).map(({ method, path }) => `${method} ${path}`),
                responses: homeResponses.slice(fromResponse),
                daemonCalls: received.length,
            })).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            expect(received).toMatchObject([{ text: 'Fix the build' }]);
            const managedId = received[0]!.managedId;

            const again = await press('Fix the build', sent);
            expect(again, JSON.stringify(again)).toMatchObject({ ok: true, result: { managedId } });
            expect(received).toHaveLength(2);
            expect(received[1]).toMatchObject({ envelope: received[0]!.envelope, managedId });
            // The Home admits each try by itself; only the sealed request is the same.
            expect(received[1]!.proof).not.toBe(received[0]!.proof);

            const changed = await press('Something else', sent);
            expect(changed, JSON.stringify(changed)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            expect(received).toHaveLength(2);
            expect((await db.managedMachine.findMany({ where: { custodianAccountId: account.id } })).map(row => row.id)).toEqual([managedId]);

            // A reopened draft no longer holds the sealed request: Home says which computer that request left.
            expect(await readEarlier(randomUUID())).toBeNull();
            const left = await readEarlier(requestId);
            expect(left).toMatchObject({ id: managedId, creationState: 'active' });
            expect(isManagedMachineCreationEnded(left!)).toBe(false);
            // Its end spends the request: Home refuses even the original, and takes the Start under another one.
            await db.managedMachine.update({ where: { id: managedId }, data: { creationState: 'canceled', allocation: 'confirmed-absent',
                desired: 'delete', intentRevision: { increment: 1 } } });
            expect(isManagedMachineCreationEnded((await readEarlier(requestId))!)).toBe(true);
            expect(await press('Fix the build', sent)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            const fresh = await press('Fix the build', {}, randomUUID());
            expect(fresh, JSON.stringify(fresh)).toMatchObject({ ok: true });
            expect(received).toHaveLength(3);
            expect(received[2]!.managedId).not.toBe(managedId);
        } finally {
            await homes.dispose();
            await app.close();
        }
    }, 240_000);
});
