import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { expect, it, vi, beforeEach } from 'vitest';
import { ActionsSettingsV1Schema, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { encrypt, decrypt } from '../../../../../../cli/src/api/encryption';
import { configuration } from '../../../../../../cli/src/configuration';
import { fetchServerFeaturesSnapshot } from '../../../../../../cli/src/features/serverFeaturesClient';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readAdmittedManagedWakeTargetsInTx } from '@/app/machines/managed/managedWake';
import { hasManagedWakeAuthority } from '@/app/machines/managed/managedWakeBinding';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

it('starts a computer for the message, terminal or Run of somebody with Use only while its owner lets it, never for another command', () => {
    expect(hasManagedWakeAuthority('use', true, 'finite-command', 'session.message.send')).toBe(true);
    expect(hasManagedWakeAuthority('use', false, 'finite-command', 'session.message.send')).toBe(false);
    expect(hasManagedWakeAuthority('use', true, 'finite-command', 'execution.run.start')).toBe(true);
    expect(hasManagedWakeAuthority('use', false, 'finite-command', 'execution.run.start')).toBe(false);
    expect(hasManagedWakeAuthority('use', true, 'finite-command', 'projects.script.run')).toBe(false);
});

it.each([
    ...[true, false].flatMap(managed => (['default', 'enqueue', 'send_now'] as const)
        .map(kind => ({ managed, kind, wakeOnAcceptedMessage: true, selected: true }))),
    { managed: true, kind: 'default' as const, wakeOnAcceptedMessage: false, selected: true },
    // Without a chosen computer a person's own words wait in Home Pending; nothing is sent to a Machine.
    ...[true, false].map(managed => ({ managed, kind: 'default' as const, wakeOnAcceptedMessage: true, selected: false })),
    { managed: true, kind: 'default' as const, wakeOnAcceptedMessage: false, selected: false },
])(
    'queues an owner’s Session Send and exposes a wake only for an opted-in managed guest (managed=$managed, input=$kind, wake=$wakeOnAcceptedMessage, computer selected=$selected)', async ({ managed, kind, wakeOnAcceptedMessage, selected }) => {
    const material = { type: 'dataKey' as const, machineKey: tweetnacl.randomBytes(32) };
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey;
    const forwardRpc = vi.fn(async () => ({ ok: false as const, error: 'target_unavailable' as const }));
    const server = await startWorkflowApprovedOperationServer({ workflowSessions: true, requireE2ee: true,
        e2ee: { contentPublicKey: publicKey,
            encodeMachine: (key, value) => encodeBase64(encrypt(key, 'dataKey', value)),
            decodeMachine: (key, value): unknown => decrypt(key, 'dataKey', decodeBase64(value)) },
        forwardRpc });
    try {
        const [controller, guest] = server.machines;
        const sessionKey = tweetnacl.randomBytes(32);
        const session = await db.session.create({ data: { accountId: server.accountId, tag: randomUUID(),
            active: false, encryptionMode: 'e2ee',
            metadata: encodeBase64(encrypt(sessionKey, 'dataKey', { machineId: guest.id, path: '/workspace' })),
            dataKeyEnvelopes: { create: { recipientAccountId: server.accountId,
                encryptedDataKey: Uint8Array.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
                    recipientPublicKey: publicKey, dataKey: sessionKey, randomBytes: tweetnacl.randomBytes })) } } } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: server.accountId,
            sessionId: session.id, machineId: guest.id,
            data: encodeBase64(encrypt(material.machineKey, 'dataKey', Array.from(sessionKey))) }))).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
            homeId: server.homeId, accountId: server.accountId, sessionId: session.id,
            machineId: guest.id, installationId: guest.installationId,
        } } });
        const row = managed ? await db.managedMachine.create({ data: { homeId: server.homeId, custodianAccountId: server.accountId,
            controllerMachineId: controller.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: randomUUID(), admittedInput: {}, enrolledMachineId: guest.id,
            allocation: 'bound', creationState: 'active', desired: 'stop', intentRevision: 2,
            launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Send-now guest', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native' } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage,
            observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: Date.now() } } }) : null;
        await db.machine.update({ where: { id: guest.id }, data: {
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] } } } });
        await server.setMachineOnline(guest.id, false);
        await withConfiguredDaemonTestHome({ prefix: 'managed-send-now-' }, async () => {
            const credentials = { token: server.token, credentialProvenance: 'stored_session' as const,
                encryption: { ...material, publicKey } };
            const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: server.baseUrl, token: server.token });
            const settings = setActionApprovalOverride({ settings: ActionsSettingsV1Schema.parse({ v: 1 }),
                actionId: 'session.message.send', surface: 'cli', approvalRequired: false });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl,
                resolveServerFeaturesSnapshot: () => snapshot,
                actionsSettingsProvider: { getActionsSettings: () => settings } });
            const input = { sessionId: session.id, message: 'Keep this input while the computer sleeps', localId: 'stopped-computer-input',
                ...(kind === 'default' ? {} : { requestedAction: { v: 1, kind } }), reply: 'none' };
            const result = await runWithServerHttpBaseUrl(server.baseUrl,
                () => executor.execute('session.message.send', input, { surface: 'cli',
                    ...(selected ? { externalActionTarget: { kind: 'machine' as const, machineId: guest.id } } : {}) }));
            expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: input.localId } });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
                .toMatchObject([{ localId: input.localId, status: 'queued', deliveryState: null }]);
            expect(forwardRpc).not.toHaveBeenCalled();
            expect(await db.machine.findUniqueOrThrow({ where: { id: guest.id }, select: { active: true } }))
                .toEqual({ active: false });

            const { targets } = await inTx(tx => readAdmittedManagedWakeTargetsInTx(tx, {
                actorAccountId: server.accountId, request: { homeId: server.homeId,
                    controller: { machineId: controller.id, installationId: controller.installationId } },
            }));
            if (row && wakeOnAcceptedMessage) {
                expect(targets).toMatchObject([{ managedId: row.id, enrolledMachineId: guest.id,
                    origin: { kind: 'session-input', session: { sessionId: session.id } } }]);
            } else {
                expect(targets).toEqual([]);
            }
        });
    } finally { await server.close(); }
});
