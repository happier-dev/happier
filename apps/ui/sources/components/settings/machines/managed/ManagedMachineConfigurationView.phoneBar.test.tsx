import * as React from 'react';
import { Dimensions } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { defineProtocolNumber, defineProtocolObject } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createEnabledMachinePluginIntentReadFixture, createMachineProvisionerEditorManifestFixture, createManagedControllerMachineFixture,
  createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

const route = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), dispatch: vi.fn(), getState: vi.fn(),
  params: {} as Record<string, string> }));
const nativeBoundary = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(nativeBoundary.rpc));
installApprovalCommonModuleMocks({
  router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: route, navigation: route, params: () => route.params }).module,
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { t } = await import('@/text');
const { describeRetention } = await import('./managedRetentionPresentation');
await loadSyncSingletonForTests();

const controller = { machineId: 'host', installationId: 'installation' };
/** A provider on the person's own machine: it bills nobody and names no size or place, only launch fields. */
const provisioner: MachineProvisionersListResultV1['provisioners'][number] = {
  contribution: { pluginId: 'custom.compute', localId: 'vm' }, occurrenceId: 'occurrence', credentialPurposes: [],
  acquireExecutionTarget: 'daemon',
  descriptor: {
    id: 'vm', title: 'Virtual machine', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
    launchSchema: defineProtocolObject({ cpu: defineProtocolNumber({ integer: true, minimum: 1 }) }, { policy: 'closed' }).jsonSchema,
    resourceSchema: defineProtocolObject({}, { policy: 'closed' }).jsonSchema, platforms: ['linux'], prerequisites: [],
    billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
    actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
  },
};

beforeEach(async () => {
  await harness.reset();
  route.params = {};
  nativeBoundary.rpc.mockReset().mockResolvedValue({ ok: false, code: 'unsupported' });
  const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  onTestFinished(() => viewport.mockRestore());
});
afterEach(() => { standardCleanup(); });

/** The routed page as Edit choices and Edit setup open it. */
type PresetRetention = NonNullable<ManagedMachinePresetV1['retention']>;

async function openPresetEditor(retention: PresetRetention) {
  const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://phone-bar.example.test', serverIdentityId: 'srv_phone_bar',
    accountId: 'owner', currentAccount: true });
  harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
  await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createManagedControllerMachineFixture({
    id: controller.machineId, installationId: controller.installationId })]);
  const manifest = createMachineProvisionerEditorManifestFixture({ pluginId: provisioner.contribution.pluginId, descriptor: provisioner.descriptor });
  const { installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
  onTestFinished(installBundledPluginUiDeclarationsForTests([{ pluginId: manifest.id, pluginVersion: manifest.version,
    packageName: '@test/preset-editor', displayName: 'Virtual machine', hasMachineProvisioners: true, entriesById: {}, normalizedManifest: manifest }]));
  const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
  onTestFinished(clearPluginAccountAvailabilityProjection);
  replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
    snapshot: { availabilityCursor: 1, intentReads: [{ pluginId: manifest.id, response: createEnabledMachinePluginIntentReadFixture(manifest) }],
      materializations: [], snapshots: [] } });
  route.params = { serverId, provisioner: buildQualifiedPluginContributionKey(provisioner.contribution), presetId: 'saved', presetOnly: 'true' };
  harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: createPlainManagedMachinePresetFixture({
      id: 'saved', homeId: 'srv_phone_bar', revision: 1, name: 'Nightly tests', owner: { kind: 'account', accountId: 'owner' }, controller,
      launch: { provider: provisioner.contribution, schemaVersion: 1, name: 'Nightly tests', choices: { cpu: 2 } },
      retention,
  }) } });
  const { WorkspaceRouteBody } = await import('@/app/(app)/settings/machines/add/[provisioner]');
  const screen = await renderScreen(<WorkspaceRouteBody />);
  onTestFinished(() => screen.unmount());
  await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.summary')).not.toBeNull());
  return screen;
}

describe('a saved preset edited on a phone', () => {
  it.each([
    { kind: 'unused', afterMs: 30 * 60_000, effect: 'delete' },
    { kind: 'until-delete' },
  ] satisfies PresetRetention[])('names the Keep rule in force ($kind) in the pinned bar when nothing is billed', async retention => {
    const screen = await openPresetEditor(retention);
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-config.summary')?.props.accessibilityLabel)
      .toBe(`${t('managedMachines.price.noBill')}, ${describeRetention(retention)}`));
    expect(screen.getTextContent()).toContain(describeRetention(retention));
  });
});
