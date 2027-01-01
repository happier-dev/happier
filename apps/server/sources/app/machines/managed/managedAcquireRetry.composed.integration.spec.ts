import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, MachineOperationProtocolCapabilitiesV1Schema, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { createReleaseLessDeclarationV1 } from '@/app/plugins/availability/currentDeclaration';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('asking again for a computer whose first Start failed', () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const origin = 'https://acquire-retry.test';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-acquire-retry-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('starts on the same computer without asking the vendor for a second one', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        const keys = installationKeyPairFixture();
        const machineRow = (host: string) => ({ accountId: account.id, active: true,
            metadata: encodePlainMachineStoredContent({ host, platform: 'linux', happyCliVersion: 'test',
                homeDir: `/home/${host}`, happyHomeDir: `/home/${host}/.happier` }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ externalActionExecutionAuthorization: { protocolVersions: [1] } }) });
        await db.machine.create({ data: { ...machineRow('controller'), id: controller.machineId,
            installationId: controller.installationId, installationMlDsa65PublicKey: keys.publicKey, pluginMaterializationRevision: 1n } });

        const { fixture } = await import('../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit');
        const { installAxiosFastifyAdapter } = await import('../../../../../cli/src/testkit/http/axiosAdapter');
        const { createManagedMachineAcquisitionDriver } = await import('../../../../../cli/src/machines/managed/acquire');
        const { createHostActionOperationRuntime } = await import('../../../../../cli/src/daemon/actionOperations/createHostActionOperationRuntime');
        const { createManagedProviderOperationAuthority } = await import('../../../../../cli/src/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority');
        const { createConnectedAccountPurposeBindingOwner } = await import('../../../../../cli/src/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner');
        const { createConnectedAccountRequestAuthSubjectRegistry } = await import('../../../../../cli/src/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry');

        const guestId = randomUUID();
        const vendorEffects: string[] = [];
        // The vendor is the only substituted owner. Its new computer joins the Home while it is being created.
        const native = fixture({ privateNative: true, nativeCommandArgs: [], supportedIntents: ['start', 'stop', 'delete'],
            nativeRoleResults: { acquire: { kind: 'bound', resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} } },
                inspect: { availability: 'present', power: 'running', storage: 'retained', observedAt: 10 } },
            onNativeRole: async role => {
                vendorEffects.push(role);
                if (role !== 'acquire') return;
                await db.machine.create({ data: { ...machineRow('guest'), id: guestId } });
                await db.managedMachine.updateMany({ where: { custodianAccountId: account.id }, data: { enrolledMachineId: guestId } });
            } });
        const manifest = PluginManifestV2Schema.parse(native.manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id,
            enabled: true, writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId,
            machineId: controller.machineId, materializationId: randomUUID(), pluginId: manifest.id, version: manifest.version,
            sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });

        const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app as Parameters<typeof enableAuthentication>[0]);
        enableErrorHandlers(app as Parameters<typeof enableErrorHandlers>[0]);
        registerExternalActionRoutes(app as Parameters<typeof registerExternalActionRoutes>[0]);
        machinesRoutes(app as Parameters<typeof machinesRoutes>[0]);
        const unavailable = async (): Promise<never> => { throw new Error('Unexpected credential transport'); };
        const driver = createManagedMachineAcquisitionDriver({ token, credentials: { token, encryption: null },
            serverUrl: origin, homeId, controller, externalActionMachineRequestPrivateKey: keys.secretKey,
            guestCliFetch: async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId },
                guestCli: { source: 'public-release', line: '0.3', channel: 'publicdev' } } }),
            managedProviderOperationAuthority: createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
                purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                    store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
                    selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
                    projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
                }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
                createRedactionLease: () => ({ add() {}, close() {} }) }),
            runtimeRegistry: native.runtimeRegistry,
            homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
                canonicalServerUrl: origin, revision: 1, endpoints: [{ kind: 'https', url: origin }] }, authority: 'current_connection' }) });
        const operations = createHostActionOperationRuntime({ machineId: controller.machineId, resolveAccountId: async () => account.id });
        const restoreHttp = installAxiosFastifyAdapter({ app, origin });

        const requestId = randomUUID();
        const input = { enrollmentIdentity: { kind: 'existingUser' as const, role: 'adopted' as const },
            selection: { kind: 'one-off' as const, homeId, controller,
                launch: { provider: { pluginId: manifest.id, localId: 'vm' }, schemaVersion: 1, name: 'Retry guest', choices: {} },
                retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false },
            agentStart: { creationKey: 'manual:retry', directory: { kind: 'managed' as const },
                agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } } } };
        const startedOn: Array<string | null | undefined> = [];
        const acquire = async () => {
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('machines.managed.acquire'),
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: controller.machineId,
                    envelope: { v: 1, requestId, target: { kind: 'machine', machineId: controller.machineId }, input } } });
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            return await operations.observeExecution({ actionId: 'machines.managed.acquire', input, actionRequestId: requestId, response: 'terminal',
                execute: async operation => ({ ok: true, result: await driver.execute('machines.managed.acquire', input, { requestId, signal: operation.signal,
                    context: { ...operation, surface: 'cli', externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target },
                    runAgentStart: async ({ machine }) => {
                        operation.operationOwnerUpdate?.update({ progress: { phase: 'machines.managed.agentStart', label: 'Starting Session' } });
                        startedOn.push(machine.enrolledMachineId);
                        if (startedOn.length === 1) throw Object.assign(new Error('outcome_unknown'), { code: 'outcome_unknown' });
                    } }) }),
            }).catch((error: unknown) => ({ ok: false as const, error: String(error), cause: error instanceof Error ? error.stack : undefined }));
        };
        try {
            const first = await acquire();
            expect(first, JSON.stringify(first)).toMatchObject({ ok: false });
            expect(startedOn, JSON.stringify({ first, vendorEffects })).toEqual([guestId]);
            const [created] = await db.managedMachine.findMany({ where: { custodianAccountId: account.id } });

            const again = await acquire();
            expect(again, JSON.stringify(again)).toMatchObject({ ok: true, result: { managedId: created!.id } });
            expect(startedOn).toEqual([guestId, guestId]);
            expect(vendorEffects.filter(role => role === 'acquire')).toEqual(['acquire']);
            expect((await db.managedMachine.findMany({ where: { custodianAccountId: account.id } })).map(row => row.id)).toEqual([created!.id]);
        } finally { restoreHttp(); await app.close(); }
    }, 120_000);
});
