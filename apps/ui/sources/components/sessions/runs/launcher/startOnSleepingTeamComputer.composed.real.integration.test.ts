import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { createExternalActionDaemonDispatchResponseV1, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { MANAGED_FINITE_WAKE_RPC_METHOD, ManagedFiniteWakeRequestV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../../../server/sources/storage/db';
import { inTx } from '../../../../../../server/sources/storage/inTx';
import { auth } from '../../../../../../server/sources/app/auth/auth';
import { createSessionMachineAccessKeyInTx } from '../../../../../../server/sources/app/accessKeys/sessionMachineAccessKeyMutations';
import { machinesRoutes } from '../../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerExternalActionRoutes } from '../../../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher } from '../../../../../../server/sources/app/api/socket/externalActionDispatcher';
import { prepareManagedPolicy } from '../../../../../../server/sources/app/machines/managed/managedMutations';
import { createReleaseLessDeclarationV1 } from '../../../../../../server/sources/app/plugins/availability/currentDeclaration';
import { fixture as nativeProvisioner } from '../../../../../../cli/src/plugins/runtime/invocation/actions/managedCustody.testkit';
import { ensureExecutionRunHostSessionActive } from './ensureExecutionRunHostSessionActive';

describe('starting a task on the sleeping computer a Team Preset made for a member', () => {
    const homeId = `srv_${'c'.repeat(32)}`;
    let database: LightSqliteHarness;
    beforeAll(async () => {
        database = await createLightSqliteHarness({ tempDirPrefix: 'happier-asleep-start-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 180_000);
    afterAll(async () => { if (database) await database.close(); });

    // The App's press, its signed request and the Home's decision are real. Only the two computers are substituted.
    it.each([
        { who: 'the member', wakes: true, computers: ['starts by itself', 'resumes'] },
        { who: 'the member, with starts for new messages and runs switched off', wakes: false, computers: [] },
        { who: 'a colleague in the Team', wakes: true, computers: [] },
    ] as const)('brings the Session back for $who only as the Home decides ($computers)', async ({ who, wakes, computers }) => {
        const [owner, member, colleague] = [await db.account.create({ data: { encryptionMode: 'plain' } }),
            await db.account.create({ data: { encryptionMode: 'plain' } }), await db.account.create({ data: { encryptionMode: 'plain' } })];
        const createMachine = (accountId: string, active: boolean) => db.machine.create({ data: { id: randomUUID(), accountId,
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey), active,
            ...(active ? { pluginMaterializationRevision: 1n } : { lastActiveAt: new Date(0) }),
            metadata: encodePlainMachineStoredContent({ host: 'harbour', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/harbour', happyHomeDir: '/home/harbour/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')), operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] }, sessionInputAdmission: { protocolVersions: [1, 2] } } } });
        const controller = await createMachine(owner.id, true);
        const guest = await createMachine(member.id, false);
        const manifest = PluginManifestV2Schema.parse(nativeProvisioner({ privateNative: true, nativeCommandArgs: [],
            supportedIntents: ['start', 'stop', 'delete'] }).manifest);
        const declaration = createReleaseLessDeclarationV1(manifest);
        await db.accountPluginIntent.create({ data: { accountId: owner.id, pluginId: manifest.id, enabled: true,
            writableCollections: [], releaseLessDeclaration: declaration } });
        await db.pluginMachineMaterialization.create({ data: { accountId: owner.id, serverIdentityId: homeId, machineId: controller.id,
            materializationId: randomUUID(), pluginId: manifest.id, version: manifest.version, sourceClass: 'bundledFirstParty',
            portableRelease: false, archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true,
            trustState: 'trusted', observedAt: new Date() } });
        const team = await db.team.create({ data: { name: 'Harbour works' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' }, { teamId: team.id, accountId: colleague.id, role: 'member' }] });
        const provider = { pluginId: manifest.id, localId: 'vm' };
        const launch: Prisma.InputJsonValue = { provider, schemaVersion: 1, name: 'Build computer', choices: {} };
        const preset = await db.managedMachinePreset.create({ data: { id: randomUUID(), homeId, teamId: team.id, name: 'Build computer', launch,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId, teamAcquireDelegated: true } });
        const managed = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id, presetId: preset.id, launch,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId, admittedActionRequestId: randomUUID(),
            admittedInput: { enrollmentAccountId: member.id }, allocation: 'bound', creationState: 'active', enrolledMachineId: guest.id,
            resource: { contributionRef: provider, schemaVersion: 1, value: {} }, desired: 'stop', retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: wakes, observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' } } });
        const presser = who === 'a colleague in the Team' ? colleague : member;
        const metadata = { machineId: guest.id, path: '/workspace', host: 'harbour', flavor: 'claude', claudeSessionId: 'native-session' };
        const stored = await db.session.create({ data: { accountId: presser.id, tag: randomUUID(), metadata: JSON.stringify(metadata),
            encryptionMode: 'plain', active: false } });
        if (presser === member) await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: member.id, sessionId: stored.id,
            machineId: guest.id, data: 'private-key-ciphertext' }));

        const reached: string[] = [];
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: {} as never, forwardRpc: async call => {
            if (call.method === `${controller.id}:${MANAGED_FINITE_WAKE_RPC_METHOD}`) {
                const wake = ManagedFiniteWakeRequestV1Schema.parse(call.callParams);
                const policy = await prepareManagedPolicy({ custodianAccountId: owner.id, actionOrigin: wake.actionOrigin, input: { homeId,
                    managedId: managed.id, controller: { machineId: controller.id, installationId: controller.installationId! },
                    expectedIntentRevision: managed.intentRevision, requestId: randomUUID(),
                    purpose: { kind: 'accepted-input-start', target: wake.target } } });
                reached.push('acceptedWork' in policy ? 'starts by itself' : 'asks its owner');
                return { ok: true, result: { ok: true, result: { kind: 'accepted', managedId: managed.id, intentRevision: 1,
                    operation: { operationId: 'power' } } } };
            }
            expect(call.method).toBe(`${guest.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`);
            const { envelope } = ExternalActionDaemonDispatchRequestSchema.parse(call.callParams);
            expect(envelope).toMatchObject({ v: 1, input: { sessionId: stored.id, intent: 'resume' } });
            reached.push('resumes');
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId: 'session.open', requestId: envelope.requestId, execution: { ok: true, result: { ok: true, status: 'opened',
                    sessionId: stored.id, serverId: homeId, address: { serverId: homeId, sessionId: stored.id } } } })) };
        } }) });
        machinesRoutes(app);
        await app.ready();
        const token = await auth.createToken(presser.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://asleep-start.test', serverIdentityId: homeId,
            accountId: presser.id, accountMode: 'plain', credentials: { token }, currentAccount: true }],
            route: async request => {
                const response = await app.inject({ method: request.method as 'GET', url: request.url.pathname + request.url.search,
                    headers: Object.fromEntries(request.headers), ...(request.body === undefined ? {} : { payload: request.body as object }) });
                return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            } });
        try {
            const session = createSessionFixture({ id: stored.id, serverId: homes.homes.home!.id, active: false, metadata });
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('The App has no signed-in Account');
            const result = await ensureExecutionRunHostSessionActive({ sessionId: stored.id, session, machineReachable: true, startsAsleepMachine: true,
                resumeCapabilityOptions: { accountSettings: settingsDefaults }, sessionActionDefaultBackend: resolveSessionActionDefaultBackend({ session }),
                agentId: 'claude', settings: settingsDefaults, serverId: accountLifetime.scope.serverId, accountLifetime,
                machineTarget: { machineId: guest.id, basePath: '/workspace' }, readinessOperationId: randomUUID() });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: computers.length > 0 });
            expect(reached).toEqual(computers);
        } finally {
            await homes.dispose();
            await app.close();
        }
    }, 240_000);
});
