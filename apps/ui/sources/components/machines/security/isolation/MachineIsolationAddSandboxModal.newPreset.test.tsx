import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionResponseEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  MachineSetupPlanInputV1Schema,
  MachineSetupPlanResultV1Schema,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineProvisionersListResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createManagedControllerMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import {
  clearPluginAccountAvailabilityProjection,
  replacePluginAccountAvailabilityProjection,
} from '@/sync/domains/plugins/availability/projection';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

// test-policy-boundary: Metro's lazy module loader is substituted; the actual Action executor stays real.
vi.mock(
  '@/sync/ops/actions/frontDoorRuntimeActionExecutor',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')
      >();
    const { createFrontDoorActionExecuteForVitest } =
      await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return {
      ...original,
      createFrontDoorActionExecute:
        createFrontDoorActionExecuteForVitest(original),
    };
  },
);
installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetScopedHomeActionExecutorsForTests } =
  await import('@/sync/ops/actions/scopedHomeActionExecutor');
beforeEach(async () => {
  await harness.reset();
  resetScopedHomeActionExecutorsForTests();
});
afterEach(async () => {
  standardCleanup();
  await harness.reset();
});


it('creates a new preset inside the sheet with one footer, then returns to the Preset step with it chosen', async () => {
  onTestFinished(installBundledPluginUiDeclarationsForTests([]));
  onTestFinished(clearPluginAccountAvailabilityProjection);
  const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://sandbox-new-preset.example.test',
    serverIdentityId: 'srv_sandbox_new_preset', accountId: 'owner', currentAccount: true });
  replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
    snapshot: { availabilityCursor: 1, inventoryComplete: true, materializations: [], snapshots: [], intentReads: [] } });
  const controller = { machineId: 'devbox', installationId: 'installation' };
  const machine = createManagedControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId,
    activeAt: Date.now(), kind: 'persistent', isShared: false });
  await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{ ...machine, metadata: { ...machine.metadata!, platform: 'linux' } }]);
  const descriptor = { id: 'ready', title: 'Ready kind', icon: 'server', resourceKind: 'Container', schemaVersion: 1,
    launchSchema: { type: 'object', properties: { local: { type: 'boolean' } }, additionalProperties: false },
    resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
    billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
    sessionPlacement: { kind: 'controller-local', when: { op: 'eq', path: 'local', value: true } },
    actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } };
  const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{
    contribution: { pluginId: 'sandbox.kinds', localId: 'ready' }, occurrenceId: 'occurrence-ready', credentialPurposes: [],
    acquireExecutionTarget: 'daemon', descriptor,
  }] });
  const presetRows = [
    { id: 'team-preset', owner: { kind: 'team', teamId: 'team' } },
    { id: 'remote-preset', owner: { kind: 'account', accountId: 'owner' } },
    { id: 'owner-preset', owner: { kind: 'account', accountId: 'owner' } },
  ].map(preset => ({ ...preset, homeId: 'srv_sandbox_new_preset', revision: 1, setupRevision: 1,
    contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: {
      v: 1, name: preset.id, launch: { provider: { pluginId: 'sandbox.kinds', localId: 'ready' },
        schemaVersion: 1, name: preset.id, choices: { local: preset.id !== 'remote-preset' } },
    } } }));
  harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: presetRows } });
  let listReads = 0;
  let readinessChecks = 0;
  await answerExternalActionAccountForHome(harness, serverId, { ...controller, actionId: 'machines.provisioners.list', tokenEpoch: 0,
    requesterInvocation: 'optional', execute: async () => { listReads++; return list; }, failure: () => null });
  await answerExternalActionAccountForHome(harness, serverId, { ...controller, actionId: 'machines.provisioners.check', tokenEpoch: 0,
    requesterInvocation: 'optional', execute: async () => { readinessChecks++; return { available: true }; }, failure: () => null });
  const { MachineIsolationAddSandboxModal } = await import('./MachineIsolationAddSandboxModal');
  const { useManagedProvisioners } = await import('@/components/settings/machines/managed/useManagedProvisioners');
  const { ManagedMachineConfigurationView } = await import('@/components/settings/machines/managed/ManagedMachineConfigurationView');
  const parentCatalog = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
  await waitForHomeGovernance(() => expect(parentCatalog.getCurrent().current).toBe(true));
  expect(readinessChecks).toBe(0);
  const setChrome = vi.fn();
  const onClose = vi.fn();
  const onAdded = vi.fn();
  const screen = await renderScreen(<ListPresentationProvider value="page">
    <MachineIsolationAddSandboxModal onClose={onClose} setChrome={setChrome} serverId={serverId} controller={controller} machineName="devbox" onAdded={onAdded} />
  </ListPresentationProvider>);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-isolation-add.kind:sandbox.kinds/ready')).not.toBeNull());
    await screen.pressByTestIdAsync('machine-isolation-add.kind:sandbox.kinds/ready');
    const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    try {
      await waitForHomeGovernance(async () => {
        await footer.update(setChrome.mock.calls.at(-1)![0].footer);
        expect(footer.findByTestId('machine-isolation-add.continue')?.props.disabled).not.toBe(true);
      });
      expect(listReads).toBe(1);
      expect(readinessChecks).toBe(1);
      await footer.pressByTestIdAsync('machine-isolation-add.continue');
    } finally { await footer.unmount(); }
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-isolation-add.new-preset')).not.toBeNull());
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-isolation-add.preset:owner-preset')).not.toBeNull());
    expect(screen.findByTestId('machine-isolation-add.preset:team-preset')).toBeNull();
    const presetRow = (id: string) => screen.tree.root.findAll(node => node.props.testID === `machine-isolation-add.preset:${id}`);
    await waitForHomeGovernance(() => {
      expect(presetRow('remote-preset').some(row => row.props.disabled === true)).toBe(true);
      expect(presetRow('owner-preset').some(row => row.props.accessibilityChecked === true || row.props['aria-checked'] === true)).toBe(true);
    });
    const flatMap = Array.prototype.flatMap;
    let projectedCards = 0;
    const observe = vi.spyOn(Array.prototype, 'flatMap').mockImplementation(function (this: unknown[], project, thisArg) {
      const first = this[0] as { provisioner?: { contribution?: { pluginId?: string } } } | undefined;
      if (first?.provisioner?.contribution?.pluginId === 'sandbox.kinds') projectedCards += this.length;
      return flatMap.call(this, project, thisArg);
    });
    try {
      await screen.pressByTestIdAsync('machine-isolation-add.new-preset');
      await waitForHomeGovernance(() => expect(screen.findAllByType(ManagedMachineConfigurationView).length).toBe(1));
      expect(projectedCards).toBe(0);
    } finally { observe.mockRestore(); }
    // The configurator publishes its own Save and Cancel as the sheet footer once its form reads; until then the
    // sheet drops the earlier steps' footer, so there is never a second set of actions.
    expect(setChrome.mock.calls.some(([chrome]) => chrome.screenKey === 'author' && chrome.footer === null)).toBe(true);
    await waitForHomeGovernance(() => {
      const latest = setChrome.mock.calls.at(-1)![0];
      expect(latest.screenKey).toBe('author');
      expect(latest.footer?.props?.testID).toBe('managed-config');
    });
    // Saving the new preset brings the sheet back to its Preset step with that preset chosen; nothing is added yet.
    const configurator = screen.findAllByType(ManagedMachineConfigurationView)[0]!;
    await act(async () => { configurator.props.onPresetSaved({ id: 'new-preset' }); });
    expect(onClose).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-isolation-add.new-preset')).not.toBeNull());
    const confirm = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    try {
      expect(confirm.findByTestId('machine-isolation-add.confirm')?.props.disabled).not.toBe(true);
      await confirm.pressByTestIdAsync('machine-isolation-add.back');
      await waitForHomeGovernance(() => expect(screen.findByTestId('machine-isolation-add.kind:sandbox.kinds/ready')).not.toBeNull());
      await confirm.update(setChrome.mock.calls.at(-1)![0].footer);
      expect(confirm.findByTestId('machine-isolation-add.continue')?.props.disabled).not.toBe(true);
    }
    finally { await confirm.unmount(); }
  } finally { await screen.unmount(); await parentCatalog.unmount(); }
});
