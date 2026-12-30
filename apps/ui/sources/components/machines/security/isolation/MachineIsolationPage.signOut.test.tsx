import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { MachineProvisionerCheckResultV1Schema, MachineProvisionersListResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';

import { createDeferred, createMachineFixture, findTestInstanceByTypeWithProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineProvisionerEditorManifestFixture, createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { Item } from '@/components/ui/lists/Item';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { createActionApprovalContinuation, type ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';

installApprovalCommonModuleMocks();
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const PLUGIN_ID = 'custom.sandbox-provider';
const PROVISIONER_REF = { pluginId: PLUGIN_ID, localId: 'local-sandbox' };
const SIGN_OUT_KEY = buildQualifiedPluginContributionKey({ pluginId: PLUGIN_ID, localId: 'sign-out' });
const HOME_ID = 'srv_isolation_sign_out';
const CONTROLLER = { machineId: 'm-1', installationId: 'inst-1' };
const CONFIGURED_POLICY: MachineIsolationPolicyV1 = {
  configuredSandboxes: { sbx1: { provisioner: PROVISIONER_REF, presetId: 'preset-1' } },
  workKinds: {
    sessions: { kind: 'sandbox', configuredSandboxId: 'sbx1', lifecycle: 'fresh' },
    botsChannels: { kind: 'directly' },
    automationsWorkflows: { kind: 'directly' },
  },
};

function preset(transport = 'direct', accountId = 'account-a') {
  return createPlainManagedMachinePresetFixture({ id: 'preset-1', homeId: HOME_ID, revision: 1,
    name: 'Custom Sandbox', owner: { kind: 'account', accountId },
    launch: { provider: PROVISIONER_REF, schemaVersion: 1, name: 'Custom Sandbox',
      choices: { transport, image: 'base' }, credentials: [{
        purpose: { consumer: PROVISIONER_REF, purpose: 'coordinator' },
        account: { service: { pluginId: PLUGIN_ID, localId: 'account' }, accountId },
      }] },
  }).opened;
}
const presetState = { byEntry: new Map([['sbx1', preset()]]) };
const repairMock = vi.hoisted(() => vi.fn());
const readCatalogMock = vi.hoisted(() => vi.fn());
const readCheckMock = vi.hoisted(() => vi.fn());
const isolationState = vi.hoisted(() => ({ policy: null as MachineIsolationPolicyV1 | null, savePolicy: vi.fn() }));
const presentationState = vi.hoisted(() => ({ actionsById: {} as Record<string, unknown> }));

vi.mock('@/hooks/machine/useMachineIsolationPolicy', () => ({
  useMachineIsolationPolicy: () => ({ policy: isolationState.policy,
    snapshot: { status: 'ready', policy: isolationState.policy },
    preparePolicySave: (policy: MachineIsolationPolicyV1) => ({ expectedMetadataVersion: 1, expectedPolicy: isolationState.policy, policy }),
    savePolicy: isolationState.savePolicy, saving: false, targetKey: 'isolation:m-1' }),
}));
vi.mock('./useMachineIsolationSummary', () => ({ useMachineIsolationPresets: () => presetState }));
vi.mock('@/components/settings/machines/managed/useHostMachineSandboxes', () => ({
  useHostMachineSandboxes: () => ({ entry: { status: 'ready' }, sandboxes: [] }),
}));
// Only the provisioner transport is replaced: catalog scope/lifecycle, exact check sharing and page demand run real.
vi.mock('@/components/settings/machines/managed/managedProvisionerClient', async importOriginal => {
  const original = await importOriginal<typeof import('@/components/settings/machines/managed/managedProvisionerClient')>();
  return { ...original, createManagedProvisionerClient: (...args: Parameters<typeof original.createManagedProvisionerClient>) => ({
    ...original.createManagedProvisionerClient(...args),
    read: (...args: unknown[]) => readCatalogMock(...args),
    readCheck: (...args: unknown[]) => readCheckMock(...args),
  }) };
});
vi.mock('@/components/settings/machines/managed/useManagedProvisionerPresentation', () => ({
  MANAGED_PROVISIONER_MARK_SIZE: { header: 28, receipt: 22, tile: 22, row: 17, rail: 15 },
  ManagedPresetMark: () => null,
  useManagedPresetFacts: () => ({ provider: 'Custom Sandbox', place: [], size: [], keep: null }),
  useManagedProvisionerRuntimeHost: () => null,
  useManagedProvisionerPresentation: () => ({ localized: (_pluginId: string, text: string) => text,
    projection: { actionsById: presentationState.actionsById }, projectionReady: true, projectionFailed: false, repair: repairMock }),
}));

const { MachineIsolationPage } = await import('./MachineIsolationPage');
const { MachineIsolationPageView } = await import('./MachineIsolationPageView');
const { Modal } = await import('@/modal');
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const machine = createMachineFixture({ id: CONTROLLER.machineId, installationId: CONTROLLER.installationId, active: true });
let serverId: string;
let signedIn: boolean;
function page() { return <MachineIsolationPage serverId={serverId} machine={machine} machineName="devbox" online={true} />; }
function signOutRow(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return findTestInstanceByTypeWithProps(screen, Item, { testID: `machine-isolation-provider-sign-out-${PLUGIN_ID}` });
}

beforeEach(async () => {
  await harness.reset();
  resetScopedHomeActionExecutorsForTests();
  readCatalogMock.mockReset();
  readCheckMock.mockReset();
  repairMock.mockReset().mockImplementation(async () => { signedIn = false; return { ok: true }; });
  signedIn = true;
  isolationState.policy = CONFIGURED_POLICY;
  isolationState.savePolicy.mockReset().mockResolvedValue(null);
  vi.mocked(Modal.confirm).mockReset().mockResolvedValue(false);
  presetState.byEntry = new Map([['sbx1', preset()]]);
  serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://isolation-sign-out.example.test',
    serverIdentityId: HOME_ID, accountId: 'acct-1', currentAccount: true });
  replacePluginAccountAvailabilityProjection({
    scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'acct-1' },
    snapshot: { availabilityCursor: 1, inventoryComplete: true, intentReads: [], materializations: [], snapshots: [] },
  });
  const schema = defineProtocolObject({}, { policy: 'closed' });
  const manifest = createMachineProvisionerEditorManifestFixture({ pluginId: PLUGIN_ID, descriptor: {
    id: PROVISIONER_REF.localId, title: 'Custom Sandbox', icon: 'server', resourceKind: 'Sandbox', schemaVersion: 1,
    launchSchema: defineProtocolObject({ transport: defineProtocolString(), image: defineProtocolString() }, { policy: 'closed' }).jsonSchema,
    resourceSchema: schema.jsonSchema, platforms: ['linux'], prerequisites: [],
    billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
    sessionPlacement: { kind: 'controller-local', supportsAgentNativeSandbox: false },
    credentialPurposeRequirements: [{ purpose: 'coordinator', optionalWhen: { op: 'eq', path: 'transport', value: 'direct' } }],
    actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' },
  } });
  const descriptor = manifest.contributes.machineProvisioners[0]!;
  const list = MachineProvisionersListResultV1Schema.parse({ controller: CONTROLLER, provisioners: [
    { contribution: PROVISIONER_REF, descriptor, occurrenceId: 'installed-provider', acquireExecutionTarget: 'daemon', credentialPurposes: [] },
    { contribution: { pluginId: PLUGIN_ID, localId: 'unconfigured' }, descriptor: { ...descriptor, id: 'unconfigured' },
      occurrenceId: 'installed-unconfigured', acquireExecutionTarget: 'daemon', credentialPurposes: [] },
  ] });
  readCatalogMock.mockResolvedValue({ kind: 'succeeded', value: list });
  readCheckMock.mockImplementation(async () => ({ kind: 'succeeded', value: MachineProvisionerCheckResultV1Schema.parse(
    signedIn ? { available: true } : { available: false, code: 'credential_unavailable' },
  ) }));
  presentationState.actionsById = { [SIGN_OUT_KEY]: {
    id: 'sign-out', pluginId: PLUGIN_ID, title: 'Sign out of Custom Sandbox', available: true,
  } };
});

afterEach(async () => {
  standardCleanup();
  clearPluginAccountAvailabilityProjection();
  await harness.reset();
});

describe('MachineIsolationPage Remove', () => {
  it('removes a sandbox no work uses at once, and asks only before work would run directly on the machine', async () => {
    const directly = { kind: 'directly' } as const;
    const removed = { configuredSandboxes: {}, workKinds: { sessions: directly, botsChannels: directly, automationsWorkflows: directly } };
    const remove = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
      const view = screen.tree.findByType(MachineIsolationPageView);
      await React.act(async () => { view.props.onRemove(view.props.entries[0]!); });
    };
    isolationState.policy = { ...CONFIGURED_POLICY, workKinds: removed.workKinds };
    await remove(await renderScreen(page()));
    expect(Modal.confirm).not.toHaveBeenCalled();
    expect(isolationState.savePolicy).toHaveBeenCalledExactlyOnceWith({
      expectedMetadataVersion: 1, expectedPolicy: isolationState.policy, policy: removed });

    isolationState.savePolicy.mockClear();
    isolationState.policy = CONFIGURED_POLICY;
    const used = await renderScreen(page());
    await remove(used);
    expect(Modal.confirm).toHaveBeenCalledOnce();
    expect(isolationState.savePolicy).not.toHaveBeenCalled();
    vi.mocked(Modal.confirm).mockResolvedValue(true);
    await remove(used);
    expect(isolationState.savePolicy).toHaveBeenCalledExactlyOnceWith({
      expectedMetadataVersion: 1, expectedPolicy: CONFIGURED_POLICY, policy: removed });
  });
});

describe('MachineIsolationPage contributed provider sign-out action', () => {
  it('demands the configured provider on a cold page, renders Sign out after its check, and refreshes after signing out', async () => {
    const answer = createDeferred<{ kind: 'succeeded'; value: { available: boolean } }>();
    readCheckMock.mockReturnValueOnce(answer.promise);
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(readCheckMock).toHaveBeenCalledOnce());
    expect(signOutRow(screen)).toBeUndefined();
    expect(readCheckMock.mock.calls[0]?.[0]).toEqual({ homeId: HOME_ID, controller: CONTROLLER,
      contribution: PROVISIONER_REF, credentials: preset().launch?.credentials, selectors: { transport: 'direct' } });
    await React.act(async () => { answer.resolve({ kind: 'succeeded', value: { available: true } }); });
    await waitForHomeGovernance(() => expect(signOutRow(screen)).toBeDefined());
    await React.act(async () => { signOutRow(screen)?.props.onPress?.(); });
    await waitForHomeGovernance(() => {
      expect(repairMock).toHaveBeenCalledWith({ action: { pluginId: PLUGIN_ID, localId: 'sign-out' }, input: {} },
        expect.objectContaining({ accountId: 'acct-1' }), expect.any(AbortSignal));
      expect(readCheckMock).toHaveBeenCalledTimes(2);
      expect(signOutRow(screen)).toBeUndefined();
    });
    expect(readCatalogMock.mock.calls.every(([action]) => action === 'machines.provisioners.list')).toBe(true);
  });

  it('offers the existing approval review when the configured provider check waits for approval', async () => {
    const answer = createDeferred<{ kind: 'succeeded'; value: { available: boolean } } | { kind: 'failed'; code: string }>();
    readCheckMock.mockImplementationOnce((input: unknown, options: {
      signal: AbortSignal; onApprovalPending(registration: ActionApprovalRegistration): void;
    }) => {
      options.onApprovalPending(createActionApprovalContinuation({ artifactId: 'isolation-check-approval',
        actionId: 'machines.provisioners.check', scope: { serverId, accountId: 'acct-1' }, expectedInput: input,
        signal: options.signal,
        onSucceeded: value => answer.resolve({ kind: 'succeeded', value: MachineProvisionerCheckResultV1Schema.parse(value) }),
        onFailed: code => answer.resolve({ kind: 'failed', code }),
      }));
      return answer.promise;
    });
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(findTestInstanceByTypeWithProps(screen, AttentionBanner, {
      testID: 'machine-isolation-provider-check-approval',
    })).toBeDefined());
    expect(signOutRow(screen)).toBeUndefined();
    expect(readCheckMock).toHaveBeenCalledOnce();
    await React.act(async () => { screen.unmount(); });
    expect(readCheckMock.mock.calls[0]?.[1].signal.aborted).toBe(true);
  });

  it('does not render sign-out when the provider check reports signed out', async () => {
    signedIn = false;
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(readCheckMock).toHaveBeenCalledOnce());
    await React.act(async () => { await readCheckMock.mock.results[0]!.value; });
    expect(signOutRow(screen)).toBeUndefined();
  });

  it('does not demand a provider that contributes no executable sign-out action', async () => {
    presentationState.actionsById = {};
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(readCatalogMock).toHaveBeenCalled());
    await React.act(async () => { await Promise.all(readCatalogMock.mock.results.map(result => result.value)); });
    expect(readCheckMock).not.toHaveBeenCalled();
    expect(signOutRow(screen)).toBeUndefined();
  });

  it('retires the prior result when the configured credential and qualifier change, and ignores a late answer', async () => {
    const oldAnswer = createDeferred<{ kind: 'succeeded'; value: { available: boolean } }>();
    readCheckMock.mockReturnValueOnce(oldAnswer.promise);
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(readCheckMock).toHaveBeenCalledOnce());
    signedIn = false;
    presetState.byEntry = new Map([['sbx1', preset('coordinator', 'account-b')]]);
    await React.act(async () => { screen.update(page()); });
    await waitForHomeGovernance(() => expect(readCheckMock).toHaveBeenCalledTimes(2));
    expect(readCheckMock.mock.calls[1]?.[0]).toEqual({ homeId: HOME_ID, controller: CONTROLLER,
      contribution: PROVISIONER_REF, credentials: preset('coordinator', 'account-b').launch?.credentials, selectors: { transport: 'coordinator' } });
    await React.act(async () => { oldAnswer.resolve({ kind: 'succeeded', value: { available: true } }); });
    expect(signOutRow(screen)).toBeUndefined();
  });
});
