import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, expect, it, onTestFinished } from 'vitest';
import nacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

import { standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createMachineMetadataFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';

// Only authenticated HTTP and device credential IO leave this process.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { executeOriginalAccountActionTransport } = await import('./externalActionAccountTransport');
const { storage } = await import('@/sync/domains/state/storageStore');

beforeEach(() => homes.reset());
afterEach(async () => { await standardCleanup(); });

const homeId = 'srv_own_sign_in';
const accountId = 'owner';
const actionId = 'projects.script.run';
const actionPath = `/v1/actions/${actionId}`;

type Computer = Readonly<{ id: string; keys: nacl.SignKeyPair; seal?: 'full' | 'restricted'; namesKeyInContent: boolean; offline?: true }>;

/** This person's encrypted Home, which answers "full" for every computer of theirs whatever they were made as. */
async function openOwnHome(input: Readonly<{ enrolled: boolean; replacedKeys?: true; computers: readonly Computer[] }>) {
    const secret = new Uint8Array(32).fill(71);
    const contentRoot = deriveAccountContentRootV2(input.replacedKeys ? new Uint8Array(32).fill(72) : secret);
    const token = createAccountTokenForTests(accountId);
    const legacy = { token, secret: encodeBase64(secret, 'base64url') };
    const recoveryLocator = nacl.sign.keyPair.fromSeed(secret).publicKey;
    const serverId = await homes.addHome({ name: 'Own sign-in', serverUrl: 'https://own-sign-in.test', serverIdentityId: homeId, accountId,
        currentAccount: true, accountEncryptionMode: 'e2ee', credentials: input.replacedKeys
            ? { token, rotatedContent: { contentRoot: encodeBase64(contentRoot), recoveryLocator: encodeBase64(recoveryLocator) } } : legacy });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(legacy),
        accountScopedWriteV2At: input.replacedKeys ? 1 : null, ...(input.enrolled ? { pqEnrollmentAvailable: true } : {}),
        ...(input.replacedKeys ? { signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recoveryLocator),
            rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)) } : {}) } });
    const rows = await Promise.all(input.computers.map(async ({ id, keys, seal, offline }) => {
        const xWingPublicKey = installationXWingPublicKeyFixture(keys.publicKey);
        const installationId = `installation-${id}`;
        return { ...createPlainMachineRowFixture({ id, accountId }), accessClass: 'full' as const, installationId,
            ...(offline ? { active: false, presenceProtocolVersion: 1 as const } : {}),
            installationPublicKey: encodeBase64(keys.publicKey), installationXWingPublicKey: encodeBase64(xWingPublicKey, 'base64url'),
            access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const },
            ...(seal ? { installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot, randomBytes: getRandomBytes,
                ...(seal === 'restricted' ? { restricted: true as const } : {}),
                target: { homeId, accountId, machineId: id, installationId, installationPublicKey: keys.publicKey, installationXWingPublicKey: xWingPublicKey } }) } : {}) };
    }));
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => rows.find(row => row.id === id) ?? null).json() }) });
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    storage.setState({ profileScope: account.accountLifetime.scope });
    storage.getState().applyMachines(input.computers.map(({ id, keys, namesKeyInContent }) => createMachineFixture({ id, installationId: `installation-${id}`,
        storageMode: 'e2ee', metadata: createMachineMetadataFixture(namesKeyInContent
            ? { installationPublicKey: encodeBase64(keys.publicKey, 'base64url') } : {}) })));
    return { account, serverId };
}

/** One reviewed Action on the person's own computer, which `controller` first has to start when given. */
async function actOnOwnComputer({ account, serverId }: Awaited<ReturnType<typeof openOwnHome>>, computer: Computer, controller?: Computer,
    named = installationRecipientAnswerFixture(computer.keys, `installation-${computer.id}`)) {
    const authentication = { kind: 'account' as const, tokenEpoch: 0 };
    const binding = { serverIdentityId: homeId, accountId, authentication, actionId, requestId: 'own-action',
        target: { kind: 'machine' as const, machineId: computer.id } } as const;
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        const sync = envelope.v === 2 ? envelope.workspaceSyncAdmission : undefined;
        return { body: { v: 1, token: 'home-proof', installationRecipient: named, binding: { ...binding, machineId: computer.id, installationId: `installation-${computer.id}`,
            custodianAccountId: accountId, accountEncryptionMode: 'e2ee', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
            ...(sync ? { workspaceSyncAdmission: { relationshipId: sync.relationshipId ?? deriveWorkspaceSyncRelationshipId(binding.requestId),
                sourceWorkspaceRefId: sync.sourceWorkspaceRefId, source: { actorAccountId: accountId, custodianAccountId: accountId,
                    machineId: sync.sourceMachineId, installationId: `installation-${computer.id}`, role: 'manage', encryptionMode: 'e2ee' } } } : {}) },
            ...(controller ? { managedFiniteWake: { ...installationKeysAnswerFixture(controller.keys, `installation-${controller.id}`),
                target: { homeId, managedId: 'managed', enrolledMachineId: computer.id, expectedIntentRevision: 0,
                    controller: { machineId: controller.id, installationId: `installation-${controller.id}` },
                    reason: 'admitted-work', origin: { kind: 'finite-command', actionRequestId: binding.requestId } } } } : {}) } };
    } });
    homes.answer(serverId, actionPath, { body: { v: 1, actionId, requestId: binding.requestId, execution: { ok: true, result: {} } } });
    return await executeOriginalAccountActionTransport({ account, accountMode: 'e2ee', binding, authority: 'present_user',
        input: { workspace: { serverId, workspaceId: 'workspace', machineId: computer.id, rootPath: '/tmp' }, selection: { kind: 'named', name: 'test' } },
        invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
        machineCustody: { accountMode: 'e2ee', installationId: `installation-${computer.id}`, installationPublicKey: computer.keys.publicKey,
            custodian: { accountId } } });
}

const computer = (id: string, fill: number, facts: Omit<Computer, 'id' | 'keys'>): Computer =>
    ({ id, keys: nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(fill)), ...facts });

it.each([
    { name: 'a Full computer', enrolled: true, seal: 'full', namesKeyInContent: true, sent: true },
    { name: 'a Restricted computer the Home calls Full', enrolled: true, seal: 'restricted', namesKeyInContent: true, sent: false },
    { name: 'a computer nothing confirms', enrolled: true, seal: undefined, namesKeyInContent: true, sent: false },
    { name: 'a computer nothing confirms, when only this device knows the Account has its new keys', enrolled: false, replacedKeys: true, seal: undefined, namesKeyInContent: true, sent: false },
    { name: 'a computer paired before 0.3, while the Account waits for its new keys', enrolled: false, seal: undefined, namesKeyInContent: true, sent: true },
    // A 0.2 computer publishes no key at all, so nobody could send it this work before either.
    { name: 'a 0.2 computer, while the Account waits for its new keys', enrolled: false, seal: undefined, namesKeyInContent: false, sent: false },
] as const)('sends the sign-in only to the person\'s confirmed computer: $name', async ({ sent, seal, namesKeyInContent, ...account }) => {
    const target = computer('own-computer', 23, { seal, namesKeyInContent });
    const result = await actOnOwnComputer(await openOwnHome({ ...account, computers: [target] }), target);
    expect(homes.requestsFor(actionPath)).toHaveLength(sent ? 1 : 0);
    if (!sent) expect(result).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', effectAttempted: false,
        details: { machineId: 'own-computer', recovery: 'restart_daemon' } });
});

it('says that the person\'s own computer is offline when it can\'t confirm its key', async () => {
    const target = computer('own-computer', 23, { namesKeyInContent: true, offline: true });
    const result = await actOnOwnComputer(await openOwnHome({ enrolled: true, computers: [target] }), target);
    expect(homes.requestsFor(actionPath)).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        details: { reason: 'machine_offline', remedy: 'reconnect_machine' } });
});

it.each(['full', 'restricted'] as const)('gives the sign-in to the computer that starts a sleeping one only when it is Full (%s)', async seal => {
    const target = computer('own-computer', 23, { seal: 'full', namesKeyInContent: true });
    const controller = computer('own-controller', 24, { seal, namesKeyInContent: true });
    const result = await actOnOwnComputer(await openOwnHome({ enrolled: true, computers: [target, controller] }), target, controller);
    expect(homes.requestsFor(actionPath)).toHaveLength(seal === 'full' ? 1 : 0);
    if (seal !== 'full') expect(result).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', details: { machineId: 'own-controller' } });
});

it.each([
    { name: 'another key, which the Account confirmed otherwise', seal: 'full', change: 'key', errorCode: 'installation_key_mismatch' },
    { name: 'another key beside the computer\'s own signature', seal: undefined, change: 'key', errorCode: 'installation_key_mismatch' },
    { name: 'a key without the computer\'s signature', seal: undefined, change: 'signature', errorCode: 'installation_key_unbound' },
] as const)('sends nothing when the Home names $name for the person\'s computer', async ({ seal, change, errorCode }) => {
    const target = computer('own-computer', 23, { seal, namesKeyInContent: true });
    const { installationXWingKeySignature, ...keys } = installationRecipientAnswerFixture(target.keys, 'installation-own-computer');
    const other = installationRecipientAnswerFixture(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(25)));
    const result = await actOnOwnComputer(await openOwnHome({ enrolled: seal === 'full', computers: [target] }), target, undefined,
        change === 'key' ? { ...keys, installationXWingPublicKey: other.installationXWingPublicKey, installationXWingKeySignature } : keys);
    expect(homes.requestsFor(actionPath)).toEqual([]);
    expect(result).toMatchObject({ ok: false, errorCode, effectAttempted: false });
});
