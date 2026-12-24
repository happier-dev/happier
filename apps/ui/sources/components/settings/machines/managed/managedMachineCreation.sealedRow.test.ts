import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectManagedMachinePresetForRecipientV1, replaceManagedMachinePresetLaunchNameV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installApprovalCommonModuleMocks();
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { settleEarlierManagedCreation } = await import('./managedMachineCreation');

beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await homes.reset(); });

const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Guest', choices: {} };
const controller = { machineId: 'controller', installationId: 'installation' };

it.each([
    { recipient: 'this Account', expected: 'installation' },
    // What it holds stays unknown, so it is a computer that goes on, never none.
    { recipient: 'nobody here', expected: 'continues' },
] as const)('reads what the earlier computer is from a row sealed to $recipient: $expected', async ({ recipient, expected }) => {
    const homeId = `srv_sealed_row_${expected}`;
    const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(59), 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name: 'Sealed rows', serverUrl: `https://sealed-row-${expected}.test`,
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true, credentials });
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const dataKey = new Uint8Array(32).fill(8);
    const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId: 'owner', encryption, preset: {
        presetId: 'preset', content: { v: 1, name: 'Private name', launch },
        recipientCensus: [createManagedPresetRecipientCensusFixture({ accountId: 'owner', contentPublicKey: encryption.contentDataKey, currentness })],
        randomBytes: length => new Uint8Array(length).fill(7), copyDataKey: dataKey } });
    const content = replaceManagedMachinePresetLaunchNameV1({ presetId: 'preset', mode: 'e2ee', content: sealed.content, dataKey, launchName: launch.name,
        nativeResult: { kind: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { nativeId: 'made' } } },
        randomBytes: length => new Uint8Array(length).fill(11) });
    homes.answer(serverId, '/v1/machines/managed/actions/get', { body: {
        machine: { id: 'half-installed', homeId, custodianAccountId: 'owner', preset: { id: 'preset', revision: 1, contentEncryptionMode: 'e2ee' }, controller,
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        presetContent: { ...projectManagedMachinePresetForRecipientV1({ content, recipients: sealed.recipients, recipientAccountId: 'owner' }),
            ...(recipient === 'this Account' ? {} : { recipientEnvelope: null }) },
    } });

    await expect(settleEarlierManagedCreation(createFrontDoorActionExecute(),
        { requestId: 'earlier-send', selection: { kind: 'preset', homeId, id: 'preset', revision: 1 } },
        { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'owner' }))
        .resolves.toEqual({ kind: expected, managedId: 'half-installed' });
});
