import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PLUGIN as E2B_PLUGIN } from '../../../../../../packages/plugins/machine-e2b/src/manifest';
import { E2B_BASE_TEMPLATE } from '../../../../../../packages/plugins/machine-e2b/src/machine/schemas';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installApprovalCommonModuleMocks();
const { resolveWorkflowRunPoolMachine } = await import('./resolveWorkflowRunPresetMachine');

beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await homes.reset(); });

it('refuses before asking Home to make a computer for an encrypted Workflow from the sealed Preset its Pool names', async () => {
    const homeId = 'srv_encrypted_pool';
    const poolId = '00000000-0000-4000-8000-0000000000af';
    const manifest = PluginPortableReleaseManifestV1Schema.parse(E2B_PLUGIN.manifest);
    const [provisioner] = manifest.contributes.machineProvisioners!;
    const launch = { provider: { pluginId: manifest.id, localId: provisioner.id }, schemaVersion: provisioner.schemaVersion,
        name: 'Guest', choices: { templateId: E2B_BASE_TEMPLATE } };
    const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(59), 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name: 'Encrypted', serverUrl: 'https://encrypted-pool.test',
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true, credentials });
    onTestFinished(installBundledPluginUiDeclarationsForTests([{
        pluginId: manifest.id, pluginVersion: manifest.version, packageName: '@happier-dev/plugins-machine-e2b',
        displayName: 'E2B', normalizedManifest: manifest, hasMachineProvisioners: true,
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, []),
    }]));
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const lifetime = account.accountLifetime;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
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
    homes.answer(serverId, 'POST /v1/machines/pools/resolve', { body: { kind: 'start_preset', poolId, priorityTier: 0,
        preset: { homeId, id: 'preset', revision: 1 } } });
    homes.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: ManagedMachinePresetV1Schema.parse({ id: 'preset', homeId,
        revision: 1, owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'e2ee', retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: true, ...sealed }) } });
    const acquire = vi.fn(() => ({ status: 503, body: { code: 'managed_request_failed' } }));
    homes.answer(serverId, '/v1/machines/managed/controller/admit', { select: acquire });
    homes.answer(serverId, '/v1/machines/managed/actions/get', { status: 404, body: { code: 'managed_not_found' } });
    const waits: unknown[] = [];
    const press = () => resolveWorkflowRunPoolMachine({ kind: 'pool', homeId, poolId }, { runId: 'run-1', computers: new Map(), onRequest: computer => waits.push(computer),
        start: { workflowRun: { runId: '00000000-0000-4000-8000-0000000000b1', source: { kind: 'inline', definition: { blocks: ['Private words'] } } } } }, lifetime);

    await expect(press()).rejects.toMatchObject({ rawCode: 'full_access_required', rawDetails: { startsWithoutAccountKey: true } });
    expect(acquire).not.toHaveBeenCalled();
});
