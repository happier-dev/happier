import tweetnacl from 'tweetnacl';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { encodeBase64 } from 'privacy-kit';
import { expect, it, vi } from 'vitest';

import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { projectExternalActionEncryptionBindingV2, openExternalActionRequestV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MANAGED_GET_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { projectManagedOpaquePresetObservationV1, ProviderObservationV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { storeOpaquePresetLaunch } from './managedRows';

vi.mock('socket.io-client', async original => {
    const { createSocketIoClientBoundary } = await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
    return await createSocketIoClientBoundary(original);
});

it.each([{ restart: false }, { restart: true }])('resizes encrypted App reads across reports and an unfinished press (new controller: $restart)', async ({ restart }) => {
    const homeId = `srv_${'e'.repeat(32)}`;
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-opaque-resize-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    const app = fastify({ logger: { level: 'warn' } }).withTypeProvider<ZodTypeProvider>();
    const cleanup: Array<() => void | Promise<void>> = [];
    try {
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        enableErrorHandlers(app);
        accountRoutes(app);
        registerAuthPingRoute(app);
        featuresRoutes(app);
        machinesRoutes(app);
        registerExternalActionRoutes(app);
        let cutAdmission = false;
        app.addHook('onSend', async (request, reply, payload) => {
            if (!cutAdmission || request.url !== '/v1/machines/managed/controller/admit-control' || reply.statusCode !== 200) return payload;
            cutAdmission = false;
            // Lose the answer after Home has stored this press. The provider has not run.
            reply.code(503);
            return JSON.stringify({ code: 'admission_unavailable' });
        });
        const loopback = await app.listen({ port: 0, host: '127.0.0.1' });
        const origin = 'https://opaque-resize.test';

        const { accountId, rotatedRoot, currentRecipient, tokenEpoch } = await createRotatedE2eeAccount({ seed: 81 });
        const token = await createAccountTokenForTests(accountId, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        const installation = installationKeyPairFixture();
        const machineKey = randomBytes(32);
        await db.machine.create({ data: { id: controller.machineId, accountId, active: true, lastActiveAt: new Date(),
            installationId: controller.installationId, installationPublicKey: installation.ed25519PublicKey, installationMlDsa65PublicKey: installation.publicKey,
            metadata: encodeBase64(await sealSessionDataKeyBundleV0({ host: 'resize-controller', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }, machineKey)),
            dataEncryptionKey: sealOwnResourceDataKeyEnvelopeV1({
                dataKey: machineKey, contentRoot: rotatedRoot, purpose: 'machine', randomBytes,
            }),
            contentRootUpgradeV1: await createReadyMachineContentRootSlot({ accountId, ...controller, installation, currentRecipient }),
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });

        const { fixture } = await import('../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit');
        const gib = 1024 ** 3;
        const initialSize = { cpuCores: 2, memoryBytes: 4 * gib };
        const results = { resize: { kind: 'confirmed' }, inspect: ProviderObservationV1Schema.parse({
            availability: 'present', power: 'running', storage: 'retained', observedAt: 10, size: initialSize,
        }) };
        const nativeCalls: unknown[] = [];
        const native = fixture({ privateNative: true, nativeCommandArgs: [], supportedIntents: ['start', 'stop', 'delete'],
            nativeRoleResults: results, onNativeRole: async (role, input) => {
                if (role !== 'resize') return;
                const change = input as { size: Partial<typeof initialSize> };
                nativeCalls.push(change.size);
                results.inspect = { ...results.inspect, observedAt: results.inspect.observedAt + 1,
                    size: { ...results.inspect.size, ...change.size } };
            } });
        const presetId = randomUUID();
        const provider = { pluginId: native.manifest.id, localId: 'vm' };
        const launch = { provider, schemaVersion: 1, name: 'Resize guest', choices: {} };
        const nativeResult = { kind: 'bound' as const, resource: { contributionRef: provider, schemaVersion: 1, value: {} } };
        const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
            ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
        }));
        const dataKey = new Uint8Array(32);
        const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId, mode: 'e2ee',
            content: { v: 1, name: 'Encrypted resize', launch }, recipientCensus: census.recipients, randomBytes, copyDataKey: dataKey,
            actor: { accountId, readXWingPublicKey: async () => currentRecipient.publicKey,
                sealOwnDataKey: async key => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                    dataKey: key, contentRoot: rotatedRoot, purpose: 'machine-preset', randomBytes,
                })) } });
        const admitted = replaceManagedMachinePresetLaunchNameV1({ presetId, mode: 'e2ee', content: sealed.content,
            launchName: launch.name, dataKey, nativeResult, observation: results.inspect, randomBytes });
        dataKey.fill(0);
        if (!admitted) throw new Error('Expected the initial encrypted controller report');
        await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId, name: 'Encrypted resize',
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }) } });
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: accountId, presetId,
            presetRevision: 0, presetConfigurationRevision: 0, presetSetupRevision: 0,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: admitted, recipients: [...sealed.recipients] }),
            observation: projectManagedOpaquePresetObservationV1(results.inspect), desired: 'start', desiredWhen: 'now',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });

        const { restoreServerAccountForTest, settleInitialHomeReadsForTest } = await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureLazyActionAccountContext } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
        const { createManagedMachineActionClient } = await import('../../../../../ui/sources/sync/api/machines/managedMachineActions');
        const { openManagedMachineReadSnapshots, prepareManagedMachineResizeInputForSnapshot } = await import(
            '../../../../../ui/sources/sync/ops/machines/machinePresetCollectionClient');
        const recoveryLocator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(81)).publicKey;
        const restored = await restoreServerAccountForTest({ serverUrl: origin, serverIdentityId: homeId, accountId,
            credentials: { token, secret: Buffer.alloc(32, 93).toString('base64url'),
                recoveryLocator: Buffer.from(recoveryLocator).toString('base64url') },
            request: (url, init) => fetch(String(url).replace(origin, loopback), init) });
        cleanup.push(() => restored.dispose());
        await settleInitialHomeReadsForTest();
        const account = await captureLazyActionAccountContext(restored.serverId);
        cleanup.push(() => account.dispose());
        const scope = { serverId: restored.serverId, accountId };
        const reader = createManagedMachineActionClient({ request: account.request });
        const read = async () => {
            const projection = await reader.execute(MANAGED_GET_ACTION_ID_V1, { homeId, managedId: row.id });
            const [opened] = await openManagedMachineReadSnapshots(scope, [projection]);
            if (!opened || !('launch' in opened)) throw new Error('The App could not open the managed row');
            return opened;
        };

        const { createManagedMachineAcquisitionDriver } = await import('../../../../../cli/src/machines/managed/acquire');
        const { installAxiosFastifyAdapter } = await import('../../../../../cli/src/testkit/http/axiosAdapter');
        const { createManagedProviderOperationAuthority } = await import('../../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority');
        const { createConnectedAccountPurposeBindingOwner } = await import('../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner');
        const { createConnectedAccountRequestAuthSubjectRegistry } = await import('../../../../../cli/src/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry');
        const unavailable = async (): Promise<never> => { throw new Error('Unexpected credential transport'); };
        const newDriver = () => createManagedMachineAcquisitionDriver({ token,
            credentials: { token, encryption: { type: 'rotatedContent', contentRoot: rotatedRoot, recoveryLocator } },
            serverUrl: origin, homeId, controller, externalActionMachineRequestPrivateKey: installation.secretKey,
            runtimeRegistry: native.runtimeRegistry,
            managedProviderOperationAuthority: createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
                    projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
                }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
                createRedactionLease: () => ({ add() {}, close() {} }),
            }),
            homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
                canonicalServerUrl: origin, revision: 1, endpoints: [{ kind: 'https', url: origin }] }, authority: 'current_connection' }) });
        cleanup.push(installAxiosFastifyAdapter({ app, origin }));
        let driver = newDriver();

        const resize = async (snapshot: Awaited<ReturnType<typeof read>>, size: Partial<typeof initialSize>, requestId = randomUUID()) => {
            const press = await prepareManagedMachineResizeInputForSnapshot(scope, snapshot, size);
            expect(press).toMatchObject({ kind: 'ready', input: { presetContentOverride: { content: { t: 'encrypted' } } } });
            if (press.kind !== 'ready') throw new Error('Expected the App to prepare the encrypted Resize input');
            const target = { kind: 'machine' as const, machineId: controller.machineId };
            const material = { type: 'contentRoot' as const, contentRoot: rotatedRoot };
            const envelope = sealExternalActionRequestV2({
                binding: { serverIdentityId: homeId, accountId, actionId: MANAGED_RESIZE_ACTION_ID_V1, requestId,
                    target, authentication: { kind: 'account', tokenEpoch } },
                input: press.input, material, randomBytes, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: Date.now() }),
            });
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(MANAGED_RESIZE_ACTION_ID_V1),
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: controller.machineId,
                    envelope } });
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            const opened = openExternalActionRequestV2({ envelope, material,
                binding: projectExternalActionEncryptionBindingV2(authorization.binding),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            expect(opened?.input).toEqual(press.input);
            const output = await driver.execute(MANAGED_RESIZE_ACTION_ID_V1, opened?.input, { requestId, context: {
                operationAcceptance: { operationId: requestId, accept() {} }, operationOwnerUpdate: { update() {} },
                surface: 'ui', externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
            } });
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).admittedInput)
                .toMatchObject({ currentAdmission: { request: { requestId }, resizeSettled: true } });
            return output;
        };

        const beforeReport = await read();
        expect(beforeReport.observation?.size).toEqual(initialSize);
        await expect(resize(beforeReport, { cpuCores: 3 })).resolves.toMatchObject({ result: { kind: 'confirmed' } });
        const afterReport = await read();
        expect(afterReport.observation?.size).toEqual({ ...initialSize, cpuCores: 3 });
        if (restart) driver = newDriver();
        await expect(resize(beforeReport, { cpuCores: 4, memoryBytes: 5 * gib })).resolves.toMatchObject({ result: { kind: 'confirmed' } });
        expect((await read()).observation?.size).toEqual({ cpuCores: 4, memoryBytes: 5 * gib });

        const current = await read();
        if (restart) driver = newDriver();
        await expect(resize(current, { cpuCores: 6 })).resolves.toMatchObject({ result: { kind: 'confirmed' } });
        const beforeUnfinished = await read();
        expect(beforeUnfinished.observation?.size).toEqual({ cpuCores: 6, memoryBytes: 5 * gib });
        cutAdmission = true;
        const unfinished = randomUUID();
        await expect(resize(beforeUnfinished, { cpuCores: 7 }, unfinished)).rejects.toMatchObject({ code: 'admission_unavailable', status: 503 });
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).admittedInput)
            .toMatchObject({ currentAdmission: { request: { requestId: unfinished } } });
        expect(nativeCalls).toHaveLength(3);
        await expect(resize(beforeUnfinished, { cpuCores: 8 })).resolves.toMatchObject({ result: { kind: 'confirmed' } });
        expect(await read()).toMatchObject({ launch, resource: nativeResult.resource,
            observation: { size: { cpuCores: 8, memoryBytes: 5 * gib }, observedAt: 14 } });
        expect(nativeCalls.at(-1)).toEqual({ cpuCores: 8 });
    } finally {
        for (const dispose of cleanup.reverse()) await dispose();
        await setImmediate();
        await app.close();
        await harness.close();
    }
}, 120_000);
