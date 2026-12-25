import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { projectManagedMachinePresetForRecipientV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installApprovalCommonModuleMocks();
const { resolveWorkflowRunPoolMachine } = await import('./resolveWorkflowRunPresetMachine');

beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await homes.reset(); });

it('asks for the computer of an encrypted Account from the sealed setup its Pool names, and finds that computer again at the next press', async () => {
    const homeId = 'srv_encrypted_pool';
    const poolId = '00000000-0000-4000-8000-0000000000af';
    const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Guest', choices: {} };
    const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(59), 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name: 'Encrypted', serverUrl: 'https://encrypted-pool.test',
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true, credentials });
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true }, machines: { pools: { enabled: true } } } });
    features.capabilities.guestCli = { source: 'public-release', line: '0.3', channel: 'stable' };
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    await getServerFeaturesSnapshot({ serverId, force: true });
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId: 'owner', encryption, preset: {
        presetId: 'preset', content: { v: 1, name: 'Private name', launch },
        recipientCensus: [createManagedPresetRecipientCensusFixture({ accountId: 'owner', contentPublicKey: encryption.contentDataKey, currentness })],
        randomBytes: length => new Uint8Array(length).fill(7), copyDataKey: new Uint8Array(32) } });
    const recipientProjection = projectManagedMachinePresetForRecipientV1({ content: sealed.content, recipients: sealed.recipients, recipientAccountId: 'owner' });
    homes.answer(serverId, 'POST /v1/machines/pools/resolve', { body: { kind: 'start_preset', poolId, priorityTier: 0,
        preset: { homeId, id: 'preset', revision: 1 } } });
    homes.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: ManagedMachinePresetV1Schema.parse({ id: 'preset', homeId,
        revision: 1, owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'e2ee', retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: true, ...sealed }) } });
    const asked: { requestId: string; input: unknown }[] = [];
    const machine = { id: 'made', homeId, custodianAccountId: 'owner', enrolledMachineId: 'guest', preset: { id: 'preset', revision: 1, contentEncryptionMode: 'e2ee' },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true };
    homes.answer(serverId, '/v1/machines/managed/controller/admit', { select: (input) => {
        asked.push(input as typeof asked[number]);
        return { body: { machine, presetContent: { content: sealed.content, recipients: sealed.recipients }, replayed: false } };
    } });
    homes.answer(serverId, '/v1/machines/managed/actions/get', { select: (input) => {
        const target = input as { creationRequestId?: string; managedId?: string };
        return asked[0] && (target.managedId === machine.id || target.creationRequestId === asked[0].requestId) ? { body: { machine, presetContent: recipientProjection } } : { status: 404, body: { code: 'managed_not_found' } };
    } });
    const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } as never;
    const waits: unknown[] = [];
    const press = () => resolveWorkflowRunPoolMachine({ kind: 'pool', homeId, poolId }, { runId: 'run-1', computers: new Map(), onRequest: computer => waits.push(computer),
        start: { workflowRun: { runId: '00000000-0000-4000-8000-0000000000b1', source: { kind: 'inline', definition: { blocks: ['Private words'] } } } } }, lifetime);

    // This app makes the computer itself, which is the creation owner's own journey; here only what it asks the Home for.
    await press().catch(() => undefined);
    // The Pool counts it, and the setup's own content stays sealed on the way.
    expect(asked).toMatchObject([{ input: { selection: { kind: 'preset', homeId, id: 'preset', revision: 1, poolId } } }]);
    expect(JSON.stringify(asked)).not.toContain('Private name');
    // Only a Home that can read the setup keeps a Run for its computer.
    expect(JSON.stringify(asked)).not.toContain('Private words');
    // Until then the person reads that this page has to stay open.
    expect(waits).toMatchObject([{ keepOpenFor: 'Private name' }]);
    // Reopened, the app remembers nothing, but the same Run still finds the computer that was made for it.
    await expect(press()).resolves.toMatchObject({ project: { machineId: 'guest', directory: '~' } });
    expect(asked).toHaveLength(1);
});
