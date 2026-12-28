import { createRequire } from 'node:module';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup, reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit';
import { createManagedControllerMachineFixture as createControllerMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { CustomModalChromeConfig } from '@/modal/types';
import { ActionOperationActionInputSchemasV1 } from '@happier-dev/protocol/actions/specs/actionOperations';
import { readMachineProvisionerSessionPlacementV1, MachineProvisionersListResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

type MachineRpc = typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')['machineRpcWithServerScope'];
const controllerRpc = vi.hoisted(() => ({ respond: null as ((request: Parameters<MachineRpc>[0]) => Promise<unknown>) | null }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importActual => {
  const actual = await importActual<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>();
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return { ...actual, ...createServerScopedMachineRpcBoundaryMock(request =>
    controllerRpc.respond ? controllerRpc.respond(request) : actual.machineRpcWithServerScope(request)) };
});

// The JS host the app runs in is a platform boundary. The shared runtime-fetch owner is loaded by the global
// test setup against the node stub, so a test that is a browser says so here; every other test keeps the real answer.
const runtimeHost = vi.hoisted(() => ({
  current: null as 'browser' | 'native' | null,
  deferred: vi.fn<(input: RequestInfo | URL) => Promise<'browser' | 'native'> | undefined>(),
  reads: vi.fn(),
}));
vi.mock('@/utils/system/runtimeFetch', async (importActual) => {
  const actual = await importActual<typeof import('@/utils/system/runtimeFetch')>();
  return { ...actual, readRuntimeFetchHost: (input: RequestInfo | URL) => {
    runtimeHost.reads(input);
    return runtimeHost.deferred(input) ?? (runtimeHost.current ? Promise.resolve(runtimeHost.current) : actual.readRuntimeFetchHost(input));
  } };
});
// Navigation is the app shell's boundary: the picker's ways out are observed as the routes they open.
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});

vi.doUnmock('@/text');
installApprovalCommonModuleMocks({
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush } }).module;
  },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Prepare the real owner graph after installing boundaries, outside per-operation test budgets.
await import('./useManagedControllerScope');
const { resetScopedHomeActionExecutorsForTests } =
  await import('@/sync/ops/actions/scopedHomeActionExecutor');
beforeEach(async () => {
  await harness.reset();
  resetScopedHomeActionExecutorsForTests();
  const { storage } = await import('@/sync/domains/state/storage');
  storage.setState({ machines: {}, machineDisplayById: {}, machinePresenceById: {}, machinePresenceByServerId: {},
    machineListByServerId: {}, machineRecordsByServerId: {}, machineListStatusByServerId: {} });
});
afterEach(async () => {
  standardCleanup();
  // Retire the real Home/credential lifetimes before global setup clears their storage backing.
  await harness.reset();
});

// The Add route owns page presentation; without it the grouped-menu header intentionally omits page actions.
function renderPicker(element: React.ReactElement) {
  return renderScreen(
    <ListPresentationProvider value="page">{element}</ListPresentationProvider>,
  );
}

// Keep each scenario's daemon answer behind the shared installed-Machine and Home issuer boundary.
// The selector receives the real opened envelope, rather than the authorization carrier on the wire.
async function answerControllerAction(serverId: string, path: string, answer: Readonly<{
  select(value: unknown): { body: unknown } | Promise<{ body: unknown }>;
}>) {
  const { storage } = await import('@/sync/domains/state/storage');
  const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
  const scopeId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
  const controllers = (storage.getState().machineListByServerId[scopeId] ?? [])
    .map(machine => ({ machineId: machine.id, installationId: machine.installationId ?? undefined }));
  const [controller, ...additionalMachines] = controllers;
  if (!controller) throw new Error('Expected a published provisioner controller');
  const actionId = ActionIdSchema.parse(path.replace('/v1/actions/', ''));
  await answerExternalActionAccountForHome(harness, serverId, {
    ...controller, additionalMachines, actionId, tokenEpoch: 0, requesterInvocation: 'optional',
    execute: async (_input, context) => {
      const { body } = await answer.select(context.envelope);
      const { execution } = ExternalActionResponseEnvelopeV1Schema.parse(body);
      return execution.ok ? execution.result : execution;
    },
    failure: result => {
      const response = ExternalActionResponseEnvelopeV1Schema.safeParse({ v: 1, actionId, execution: result });
      return response.success && !response.data.execution.ok ? response.data.execution : null;
    },
  });
}

// The daemon boundary answers the protocol's singular or batched check, keeping each provider's typed result.
async function checkExecution(input: unknown, read: (contribution: { pluginId: string; localId: string }) => unknown | Promise<unknown>) {
  const request = ManagedMachineActionInputSchemasV1['machines.provisioners.check'].parse(input);
  return 'contributions' in request
    ? { ok: true, result: { checks: await Promise.all(request.contributions.map(read)) } }
    : read(request.contribution);
}

// The bundled machine plugins the Account catalog reads. The Account reader loads the bundled set once per
// test file, so every test installs the same set.
async function installBundledMachinePlugins(cold = false) {
  const { PLUGIN } = await import('../../../../../../../packages/plugins/machine-vercel/src/manifest');
  const { LIMA_PLUGIN } = await import('../../../../../../../packages/plugins/machine-lima/src/manifest');
  const { PLUGIN: E2B_PLUGIN } = await import('../../../../../../../packages/plugins/machine-e2b/src/manifest');
  const { PLUGIN: FREESTYLE_PLUGIN } = await import('../../../../../../../packages/plugins/machine-freestyle/src/manifest');
  const { PLUGIN: MARITIME_PLUGIN } = await import('../../../../../../../packages/plugins/machine-maritime/src/manifest');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
  const vercel = PluginPortableReleaseManifestV1Schema.parse(PLUGIN.manifest);
  const lima = PluginPortableReleaseManifestV1Schema.parse(LIMA_PLUGIN.manifest);
  const e2b = PluginPortableReleaseManifestV1Schema.parse(E2B_PLUGIN.manifest);
  const freestyle = PluginPortableReleaseManifestV1Schema.parse(FREESTYLE_PLUGIN.manifest);
  const maritime = PluginPortableReleaseManifestV1Schema.parse(MARITIME_PLUGIN.manifest);
  onTestFinished(installBundledPluginUiDeclarationsForTests([
    { pluginId: vercel.id, pluginVersion: vercel.version, packageName: '@happier-dev/plugins-machine-vercel', displayName: 'Vercel Machines', entriesById: {}, normalizedManifest: vercel },
    { pluginId: lima.id, pluginVersion: lima.version, packageName: '@happier-dev/plugins-machine-lima', displayName: 'Lima Machines', entriesById: {}, normalizedManifest: lima },
    { pluginId: e2b.id, pluginVersion: e2b.version, packageName: '@happier-dev/plugins-machine-e2b', displayName: 'E2B Machines', entriesById: {}, normalizedManifest: e2b },
    { pluginId: freestyle.id, pluginVersion: freestyle.version, packageName: '@happier-dev/plugins-machine-freestyle', displayName: 'Freestyle Machines', entriesById: {}, normalizedManifest: freestyle },
    { pluginId: maritime.id, pluginVersion: maritime.version, packageName: '@happier-dev/plugins-machine-maritime', displayName: 'Maritime Machines', entriesById: {}, normalizedManifest: maritime },
  ].map(entry => cold ? {
    ...entry, normalizedManifest: undefined, hasMachineProvisioners: true as const,
    presentationManifest: PluginPortableReleaseManifestV1Schema.parse({ ...entry.normalizedManifest, contributes: {} }),
    loadDeclaration: async () => entry,
  } : entry)));
  return { vercel, lima, e2b, freestyle, maritime };
}

// Controller-only empty/loading states require a settled Account catalog with
// no offers; a missing Account answer is an availability failure instead.
async function publishNoAccountProvisioners(serverId: string, accountId = 'owner', availabilityCursor = 1) {
  const { vercel, lima, e2b, freestyle, maritime } = await installBundledMachinePlugins();
  const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
  const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
  onTestFinished(clearPluginAccountAvailabilityProjection);
  replacePluginAccountAvailabilityProjection({
    scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId },
    snapshot: {
      // This fixture settles Account offers, not the selected daemon's plugin census.
      availabilityCursor, inventoryComplete: false, materializations: [], snapshots: [],
      intentReads: [vercel, lima, e2b, freestyle, maritime].map(({ id: pluginId }) => ({
        pluginId,
        response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
          availabilityCursor, hostingCapability: { enabled: false },
          intent: { pluginId, desiredVersion: null, enabled: false, offlineUiHosting: 'disabled', writableCollections: [], revision: 'disabled' },
          release: null, packageAssets: [], uiArtifacts: [],
        }),
      })),
    },
  });
}

describe('provisioner picker demand', () => {
  // First in this file: the App keeps one task runner, and only its first acquisition picker builds it.
  it('lets a preset choose local descriptors without a controller or acquisition prerequisites', async () => {
    // The native SDK is the platform boundary. Keep the real runner/bridge construction path beneath this observer.
    const nativeSsh = await import('@happier-dev/ssh-native');
    const sshAvailability = vi.spyOn(nativeSsh, 'getNativeSshAvailability');
    onTestFinished(() => sshAvailability.mockRestore());
    vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'native');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { lima, e2b } = await installBundledMachinePlugins();
    // Before an authenticated catalog can create the shared Action executor, the real
    // authoring scope and signed-out Add leave this computer's native runner cold.
    const coldPreset = await renderPicker(<MachineProvisionerPicker serverId="signed-out-native-home" presetOnly />);
    try { expect(sshAvailability).not.toHaveBeenCalled(); }
    finally { await coldPreset.unmount(); }
    const coldAcquisition = await renderPicker(<MachineProvisionerPicker serverId="signed-out-native-home" />);
    try { expect(sshAvailability).not.toHaveBeenCalled(); }
    finally { await coldAcquisition.unmount(); }
    const serverId = await harness.addHome({ name: 'Preset authoring', serverUrl: 'https://preset-authoring.example.test',
      serverIdentityId: 'srv_preset_authoring', accountId: 'owner', currentAccount: true });
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const selected = vi.fn();
    runtimeHost.reads.mockClear();
    routerPush.mockClear();
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} presetOnly onSelectProvisioner={selected} />);
    try {
      for (const manifest of [lima, e2b]) {
        const descriptor = manifest.contributes.machineProvisioners[0]!;
        const key = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: descriptor.id });
        await waitForHomeGovernance(() => {
          const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
          expect(cards?.find((card: { id: string }) => card.id === key), screen.getTextContent()).toMatchObject({
            action: { kind: 'choose' }, status: { tone: 'none', label: '' },
          });
        });
        const group = readMachineProvisionerSessionPlacementV1(descriptor, {})?.kind === 'controller-local' ? 'local' : 'cloud-sandboxes';
        const row = `managed-picker.provisioners.${group}.${key}`;
        await act(async () => screen.pressByTestId(screen.findByTestId(`${row}.action`) ? `${row}.action` : row));
        expect(selected).toHaveBeenLastCalledWith({ serverId, provisioner: key });
      }
      expect(runtimeHost.reads).not.toHaveBeenCalled();
      expect(routerPush).not.toHaveBeenCalled();
      expect(harness.requests.filter(request => /machines\.provisioners\.(check|options)|machines\.managed\.acquire/.test(request.path))).toHaveLength(0);
      expect(harness.requestsFor('/v4/connect/qualified/accounts')).toHaveLength(0);
    } finally { await screen.unmount(); }
    const { ManagedMachineConfigurationView } = await import('./ManagedMachineConfigurationView');
    const editor = await renderPicker(<ManagedMachineConfigurationView serverId={serverId}
      provisioner={buildQualifiedPluginContributionKey({ pluginId: lima.id, localId: lima.contributes.machineProvisioners[0]!.id })} presetOnly />);
    try { expect(sshAvailability).not.toHaveBeenCalled(); }
    finally { await editor.unmount(); }
    // An authenticated acquisition still demands this computer's real runner.
    const acquisition = await renderPicker(<MachineProvisionerPicker serverId={serverId} />);
    try { expect(sshAvailability).toHaveBeenCalledOnce(); }
    finally { await acquisition.unmount(); }
  });

  it('opens the Coder workspace chooser when the controller answers and Account plugin availability fails', () => withPopoverWebGlobals(async () => {
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const homeId = 'srv_project_workspace';
    const serverId = await harness.addHome({ name: 'Project workspaces', serverUrl: 'https://project-workspaces.example.test',
      serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const { clearPluginAccountAvailabilityProjection, failPluginAccountAvailabilityProjection, readPluginAccountAvailability } =
      await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);

    const controller = { machineId: 'controller', installationId: 'installation' };
    const { PLUGIN } = await import('../../../../../../../packages/plugins/machine-coder/src/manifest');
    const { ACCOUNT_SERVICE, ACCOUNT_PURPOSE, CONTRIBUTION } =
      await import('../../../../../../../packages/plugins/machine-coder/src/machine/schemas');
    const value = { service: ACCOUNT_SERVICE, accountId: 'coder-account' };
    const purpose = { consumer: CONTRIBUTION, purpose: ACCOUNT_PURPOSE };
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{
      contribution: CONTRIBUTION, occurrenceId: 'coder-installation', acquireExecutionTarget: 'daemon',
      descriptor: PLUGIN.manifest.contributes.machineProvisioners?.[0],
      credentialPurposes: [{ purpose, options: [{ label: 'Coder account', value }] }],
    }] });
    const { machine } = await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.provisioners.list', tokenEpoch: 0, requesterInvocation: 'optional', execute: () => list,
    });
    await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.provisioners.options', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
        expect(input).toMatchObject({ homeId, controller, contribution: CONTRIBUTION, selectors: { attachExisting: true },
          credentials: [{ purpose, account: value }] });
        return { base: { launch: {} }, dimensions: { size: [], location: [], network: [], duration: [],
          image: [{ id: 'outside-id', title: 'Outside Coder workspace',
            assignments: [{ path: 'existingWorkspaceId', value: 'outside-id' }] }] } };
      },
    });
    harness.answer(serverId, '/v1/machines', { body: [machine] });
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
      await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previousRuntime = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable));
    publishAppliedActiveServerSnapshot({ ...previousRuntime, serverId, serverUrl: 'https://project-workspaces.example.test' }, true);
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
      [createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now() })]);
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected active Project Home Account');
    failPluginAccountAvailabilityProjection({ scope, code: 'plugin_availability_unavailable' });
    await expect(readPluginAccountAvailability(scope).ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' }))
      .resolves.toMatchObject({ code: 'plugin_availability_unavailable' });
    const { ProjectsAddMenu } = await import('@/components/projects/ProjectsAddMenu');
    const screen = await renderScreen(<ProjectsAddMenu testID="add-project" machines={[]} onAdd={vi.fn()}
      remote={{ serverId, onAdd: vi.fn() }} />, {
      createNodeMock: () => ({
        offsetTop: 48,
        offsetHeight: 32,
        getBoundingClientRect: () => ({ x: 48, y: 48, width: 160, height: 32, left: 48, top: 48, right: 208, bottom: 80 }),
        measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(48, 48, 160, 32),
      }),
    });
    try {
      expect(harness.requestsFor('/v1/actions/machines.provisioners.list')).toHaveLength(0);
      await screen.pressByTestIdAsync('add-project');
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('A folder on a server'));
      await act(async () => reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }));
      await screen.pressByTestIdAsync('add-project:remote');
      await act(async () => reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }));
      await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.provisioners.list'),
        screen.getTextContent()).toHaveLength(1));
      await waitForHomeGovernance(() => expect(screen.root.findAll(node => typeof node.type === 'string'
        && node.props.testID?.startsWith('add-project:remote:workspace:')
        && node.props.testID.endsWith('\u0000outside-id')), screen.getTextContent()).toHaveLength(1));
      expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1);
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await screen.unmount(); }
  }));

  it.each([
    ['answers chooser Trust before settling the Linux probe', 'linux', 'chooser'],
    ['keeps the Windows fallback after chooser Trust', 'windows', 'chooser'],
    ['uses the admitted guest after Inbox Accept without waiting for another Trust click or browsing the provisional guest', 'linux', 'inbox'],
    ['continues into the attached workspace when chooser Decline follows Inbox Accept', 'linux', 'decline'],
  ] as const)('%s', (_description, platform, decision) => withPopoverWebGlobals(async () => {
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const homeId = `srv_add_project_hosts_${platform}_${decision}`;
    const serverId = await harness.addHome({ name: 'Project hosts', serverUrl: `https://project-hosts-${platform}-${decision}.example.test`,
      serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostRecordV1Schema } = await import('@happier-dev/protocol/remoteHosts/remoteHostRecordV1');
    const host = RemoteHostRecordV1Schema.parse({ id: 'host-a', name: 'Build host', createdAt: 1, updatedAt: 1, lastUsedAt: null,
      ssh: { target: 'builder@example.test', authMode: 'password', passwordSecretRef: 'happier:shared-secret:v1:host-password' } });
    harness.answer(serverId, `GET ${REMOTE_HOST_ROWS_ROUTE_V1}`, {
      body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, hosts: [host] } } },
    });
    const controller = { machineId: 'controller', installationId: 'installation' };
    const ssh = await import('../../../../../../../packages/plugins/machine-ssh/src/manifest');
    const { REMOTE_HOST_SSH_PROVISIONER } = await import('@happier-dev/plugin-sdk/machine-provisioners/ssh');
    const coder = await import('../../../../../../../packages/plugins/machine-coder/src/manifest');
    const { ACCOUNT_SERVICE, ACCOUNT_PURPOSE, CONTRIBUTION } =
      await import('../../../../../../../packages/plugins/machine-coder/src/machine/schemas');
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{
      contribution: REMOTE_HOST_SSH_PROVISIONER, occurrenceId: 'ssh-installation', acquireExecutionTarget: 'daemon',
      descriptor: ssh.PLUGIN_MANIFEST.contributes.machineProvisioners?.[0], credentialPurposes: [],
    }, {
      contribution: CONTRIBUTION, occurrenceId: 'coder-installation', acquireExecutionTarget: 'daemon',
      descriptor: coder.PLUGIN.manifest.contributes.machineProvisioners?.[0],
      credentialPurposes: [{ purpose: { consumer: CONTRIBUTION, purpose: ACCOUNT_PURPOSE },
        options: [{ label: 'Coder account', value: { service: ACCOUNT_SERVICE, accountId: 'coder-account' } }] }],
    }] });
    const { machine } = await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.provisioners.list', tokenEpoch: 0, requesterInvocation: 'optional', execute: () => list,
    });
    const optionContributions: unknown[] = [];
    await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.provisioners.options', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
        const { contribution } = ManagedMachineActionInputSchemasV1['machines.provisioners.options'].parse(input);
        optionContributions.push(contribution);
        if (contribution.pluginId === CONTRIBUTION.pluginId) {
          expect(input).toMatchObject({ homeId, controller, contribution: CONTRIBUTION, selectors: { attachExisting: true } });
          return { base: { launch: {} }, dimensions: { size: [], location: [], network: [], duration: [], image: [] } };
        }
        expect(input).toEqual({ homeId, controller, contribution: REMOTE_HOST_SSH_PROVISIONER, selectors: { remoteHostId: host.id } });
        return ssh.options({ remoteHostId: host.id });
      },
    });
    const { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { Modal } = await import('@/modal');
    const accepted = { managedId: 'attached-host', operation: { operationId: 'attach-operation' } };
    const admitted = decision === 'chooser' ? accepted : { ...accepted, managedId: 'retained-host' };
    const prompt = { kind: 'ssh.trustHost', message: 'Trust this SSH host?', host: 'example.test',
      keyType: 'ssh-ed25519', fingerprint: 'SHA256:fixture', existingFingerprint: null } as const;
    const scope = { accountId: 'owner', machineId: controller.machineId };
    const running = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: accepted.operation.operationId,
      revision: 1, actionId: 'machines.managed.acquire', state: 'running', scope, title: 'Attach workspace',
      createdAt: 1, startedAt: 2, cancellation: 'supported',
      domainRef: { kind: 'systemTask', id: 'trust-task', taskKind: 'remote.ssh.bootstrapMachine.v1', prompt } });
    const { domainRef: _question, ...operation } = running;
    const settled = ActionOperationSnapshotV1Schema.parse({ ...operation, revision: 2, settledAt: 3,
      ...(platform === 'linux' ? { state: 'succeeded', result: admitted, domainRef: {
        kind: 'managedMachine', id: admitted.managedId, bootstrapTask: { id: 'trust-task', taskKind: 'remote.ssh.bootstrapMachine.v1' },
      } }
        : { state: 'failed', error: { errorCode: 'session_holder_unavailable', error: 'session_holder_unavailable' } }) });
    const trustAnswers: unknown[] = [];
    const terminalDelivery = createDeferred<void>();
    await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.managed.acquire', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
        expect(input).toMatchObject({ selection: { kind: 'one-off', homeId, controller, attachWorkspace: true,
          launch: { provider: REMOTE_HOST_SSH_PROVISIONER, choices: { remoteHostId: host.id } } } });
        expect(input).not.toHaveProperty('selection.launch.credentials');
        return accepted;
      },
    });
    await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'action.operations.get', tokenEpoch: 0, requesterInvocation: 'none', execute: async input => {
        expect(input).toMatchObject({ operationId: accepted.operation.operationId, machineId: controller.machineId,
          waitForTerminal: true });
        if (ActionOperationActionInputSchemasV1['action.operations.get'].parse(input).includeManagedPrompt) return { kind: 'found', operation: running };
        await terminalDelivery.promise;
        return { kind: 'found', operation: settled };
      },
    });
    controllerRpc.respond = async request => {
      expect(request.machineId).toBe(controller.machineId);
      if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
        expect(request.payload).toEqual({ operationId: accepted.operation.operationId });
        if (decision === 'decline' && trustAnswers.length > 0) terminalDelivery.resolve();
        return { kind: 'found', operation: trustAnswers.length > 0 ? settled : running };
      }
      expect(request.method).toBe(RPC_METHODS.CAPABILITIES_INVOKE);
      trustAnswers.push(request.payload);
      expect(request.payload).toEqual({ id: 'tool.systemTasks', method: 'respond',
        params: { taskId: 'trust-task', expectedPromptKind: 'ssh.trustHost', answer: { trusted: true } } });
      if (decision !== 'decline') terminalDelivery.resolve();
      return { ok: true, result: null };
    };
    onTestFinished(() => { controllerRpc.respond = null; });
    harness.answer(serverId, '/v1/machines', { body: [machine] });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
      [createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now() })]);
    const { ProjectsAddMenu } = await import('@/components/projects/ProjectsAddMenu');
    const attached = vi.fn();
    const onAdd = vi.fn<import('@/components/projects/useRemoteWorkspaceAddItem').ProjectsAddMenuRemote['onAdd']>(async input => {
      attached(await input.attach({ signal: new AbortController().signal, onApprovalPending: vi.fn() }));
    });
    const screen = await renderScreen(<ProjectsAddMenu testID="add-project" machines={[]} onAdd={vi.fn()} remote={{ serverId, onAdd }} />, {
      createNodeMock: () => ({
        offsetTop: 48, offsetHeight: 32,
        getBoundingClientRect: () => ({ x: 48, y: 48, width: 160, height: 32, left: 48, top: 48, right: 208, bottom: 80 }),
        measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(48, 48, 160, 32),
      }),
    });
    try {
      vi.mocked(Modal.show).mockClear();
      expect(harness.requestsFor(REMOTE_HOST_ROWS_ROUTE_V1)).toHaveLength(0);
      await screen.pressByTestIdAsync('add-project');
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('A folder on a server'));
      await act(async () => reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }));
      await screen.pressByTestIdAsync('add-project:remote');
      await act(async () => reportPopoverContentLayout(screen.tree, { width: 320, height: 400 }));
      await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.provisioners.list')).toHaveLength(1));
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(host.name));
      expect(screen.getTextContent()).toContain('Coder account');
      expect(harness.requestsFor(REMOTE_HOST_ROWS_ROUTE_V1)).toHaveLength(1);
      expect(optionContributions).toEqual([CONTRIBUTION]);
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
      const hostOption = screen.find(node => typeof node.type === 'string' && node.props.testID?.startsWith('add-project:remote:host:')
        && typeof node.props.onPress === 'function');
      await screen.pressByTestIdAsync(hostOption.props.testID);
      await waitForHomeGovernance(() => expect(Modal.show, JSON.stringify(attached.mock.calls)).toHaveBeenCalledWith(expect.objectContaining({
        chrome: expect.objectContaining({ testID: 'ssh-host-key-modal' }),
        props: expect.objectContaining({ request: expect.objectContaining({ fingerprint: prompt.fingerprint }) }),
      })));
      expect(attached).not.toHaveBeenCalled();
      const trustModal = vi.mocked(Modal.show).mock.calls.find(([config]) =>
        config.chrome?.testID === 'ssh-host-key-modal')?.[0];
      if (decision !== 'chooser') {
        const { submitActionOperationTaskAnswer } = await import('@/components/inbox/actionOperations/useActionOperationTaskQuestion');
        await act(async () => {
          expect(await submitActionOperationTaskAnswer({ serverId, snapshot: running }, { trusted: true })).toEqual({ ok: true });
        });
      }
      await act(async () => {
        if (decision === 'decline') trustModal?.onRequestClose?.();
        if (decision === 'chooser') {
          const resolve = trustModal?.props?.onResolve;
          if (typeof resolve !== 'function') throw new Error('Expected an SSH trust decision');
          resolve(true);
        }
      });
      await waitForHomeGovernance(() => expect(attached).toHaveBeenCalledWith(platform === 'linux'
        ? { kind: 'attached', managedId: admitted.managedId, controller } : { kind: 'unsupported_platform' }));
      if (decision === 'decline') {
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const notice = readPresentationNotice();
        if (notice) onTestFinished(() => retirePresentationNotice(notice.key));
        const { t } = await import('@/text');
        expect(notice).toMatchObject({ severity: 'info', message: t('files.pane.serverFolderTrustAlreadyAnswered') });
      }
      if (decision === 'inbox') expect(Modal.hide).toHaveBeenCalled();
      expect(trustAnswers).toEqual([{ id: 'tool.systemTasks', method: 'respond',
        params: { taskId: 'trust-task', expectedPromptKind: 'ssh.trustHost', answer: { trusted: true } } }]);
      expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ name: host.name, controllerMachineId: controller.machineId }));
      expect(optionContributions).toEqual([CONTRIBUTION, REMOTE_HOST_SSH_PROVISIONER]);
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);
    } finally { terminalDelivery.resolve(); await screen.unmount(); }
  }));

  it('offers a saved Remote Host through its SSH provisioner with no account choice, then attaches it', async () => {
    const homeId = 'srv_remote_host_folders';
    const serverId = await harness.addHome({ name: 'Remote host folders', serverUrl: 'https://remote-host-folders.example.test',
      serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const { clearPluginAccountAvailabilityProjection, failPluginAccountAvailabilityProjection } =
      await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    failPluginAccountAvailabilityProjection({ scope: { serverId, accountId: 'owner' }, code: 'plugin_availability_unavailable' });
    const controller = { machineId: 'controller', installationId: 'installation' };
    const ssh = await import('../../../../../../../packages/plugins/machine-ssh/src/manifest');
    const descriptor = ssh.PLUGIN_MANIFEST.contributes.machineProvisioners?.[0];
    const contribution = { pluginId: ssh.PLUGIN_MANIFEST.id, localId: descriptor!.id };
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{
      contribution, occurrenceId: 'ssh-installation', acquireExecutionTarget: 'daemon', descriptor, credentialPurposes: [],
    }] });
    const { machine } = await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.provisioners.list', tokenEpoch: 0, requesterInvocation: 'optional', execute: () => list,
    });
    await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.provisioners.options', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
        // The saved host's id selects it; its SavedSecret stays with the controller, never in the Action input.
        expect(input).toEqual({ homeId, controller, contribution, selectors: { remoteHostId: 'host-a' } });
        return ssh.options({ remoteHostId: 'host-a' });
      },
    });
    await answerExternalActionAccountForHome(harness, serverId, {
      ...controller, actionId: 'machines.managed.acquire', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
        expect(input).toMatchObject({ selection: { kind: 'one-off', homeId, controller, attachWorkspace: true,
          launch: { provider: contribution, choices: { remoteHostId: 'host-a' } } } });
        expect(JSON.stringify(input)).not.toContain('credentials');
        return { managedId: 'attached-ssh' };
      },
    });
    harness.answer(serverId, '/v1/machines', { body: [machine] });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
      [createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now() })]);
    const { useAttachableRemoteWorkspaces } = await import('./useAttachableRemoteWorkspaces');
    const hook = await renderHook((bindingId: string | undefined) => useAttachableRemoteWorkspaces({
      serverId, open: true, remoteHost: { id: 'host-a', name: 'Build host' }, bindingId }), { initialProps: undefined });
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent(), JSON.stringify(hook.getCurrent())).toMatchObject({ kind: 'choose_account', accounts: [{}] }));
      const state = hook.getCurrent();
      if (state.kind !== 'choose_account') throw new Error('Expected the SSH provisioner as the one choice');
      await hook.rerender(state.accounts[0]!.bindingId);
      await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ kind: 'ready',
        accounts: [{ workspaces: [{ id: 'host-a' }] }] }));
      const ready = hook.getCurrent();
      if (ready.kind !== 'ready') throw new Error('Expected the saved host listing');
      const outcome = await ready.attach({ bindingId: state.accounts[0]!.bindingId, workspaceId: 'host-a',
        signal: new AbortController().signal, onApprovalPending: () => { throw new Error('Unexpected approval request'); } });
      expect(outcome).toEqual({ kind: 'attached', managedId: 'attached-ssh', controller });
      expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1);
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);
    } finally { await hook.unmount(); }
  });

  it('returns to Home selection when the parent clears its target instead of retaining the previous Home', async () => {
    const homeId = await harness.addHome({ name: 'Picker target', serverUrl: 'https://picker-target.example.test',
      serverIdentityId: 'srv_picker_target', accountId: 'owner', currentAccount: true });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={homeId} presetOnly />);
    expect(screen.findByTestId(`managed-picker.home:${homeId}`)).toBeNull();
    await screen.update(<ListPresentationProvider value="page"><MachineProvisionerPicker serverId="" presetOnly /></ListPresentationProvider>);
    expect(screen.findByTestId(`managed-picker.home:${homeId}`)).not.toBeNull();
    await screen.pressByTestIdAsync(`managed-picker.home:${homeId}`);
    expect(screen.findByTestId(`managed-picker.home:${homeId}`)).toBeNull();
  });
  it('chooses a provisioner on the parent current Home after that target changes', async () => {
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { lima } = await installBundledMachinePlugins();
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const first = await harness.addHome({ name: 'First', serverUrl: 'https://picker-first.example.test',
      serverIdentityId: 'srv_picker_first', accountId: 'owner', currentAccount: true });
    const second = await harness.addHome({ name: 'Second', serverUrl: 'https://picker-second.example.test',
      serverIdentityId: 'srv_picker_second', accountId: 'owner', currentAccount: true });
    for (const serverId of [first, second]) {
      replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
      await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
    }
    const selected = vi.fn();
    const screen = await renderPicker(<MachineProvisionerPicker serverId={first} presetOnly onSelectProvisioner={selected} />);
    await screen.update(<ListPresentationProvider value="page"><MachineProvisionerPicker serverId={second} presetOnly onSelectProvisioner={selected} /></ListPresentationProvider>);
    const provisioner = buildQualifiedPluginContributionKey({ pluginId: lima.id, localId: lima.contributes.machineProvisioners[0]!.id });
    const group = readMachineProvisionerSessionPlacementV1(lima.contributes.machineProvisioners[0]!, {})?.kind === 'controller-local' ? 'local' : 'cloud-sandboxes';
    const row = `managed-picker.provisioners.${group}.${provisioner}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    await screen.pressByTestIdAsync(screen.findByTestId(`${row}.action`) ? `${row}.action` : row);
    expect(selected).toHaveBeenCalledExactlyOnceWith({ serverId: second, provisioner });
    expect(harness.requests.filter(request => /machines\.provisioners\.(check|options)|machines\.managed\.acquire/.test(request.path))).toHaveLength(0);
  });
  it('in the one-off flow, a tile chooses and the sheet footer’s Continue takes that kind’s step once (lab machine-pick-1204 o-1v)', async () => {
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { lima } = await installBundledMachinePlugins();
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const home = await harness.addHome({ name: 'Flow', serverUrl: 'https://picker-flow.example.test',
      serverIdentityId: 'srv_picker_flow', accountId: 'owner', currentAccount: true });
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(home), accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId: home, accountId: 'owner' }, []);
    const selected = vi.fn();
    const footers: React.ReactNode[] = [];
    const flow = { setFooter: (footer: React.ReactNode | null) => { if (footer) footers.push(footer); }, onLeave: vi.fn() };
    const screen = await renderPicker(<MachineProvisionerPicker serverId={home} presetOnly onSelectProvisioner={selected} flow={flow} />);
    const provisioner = buildQualifiedPluginContributionKey({ pluginId: lima.id, localId: lima.contributes.machineProvisioners[0]!.id });
    const group = readMachineProvisionerSessionPlacementV1(lima.contributes.machineProvisioners[0]!, {})?.kind === 'controller-local' ? 'local' : 'cloud';
    const tile = `managed-picker.provisioners.${group}.${provisioner}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(tile)).not.toBeNull());
    await screen.pressByTestIdAsync(tile);
    expect(selected).not.toHaveBeenCalled();
    const published = footers.length;
    const footer = await renderScreen(<>{footers.at(-1)}</>);
    await footer.pressByTestIdAsync('managed-picker.flow.continue');
    expect(selected).toHaveBeenCalledExactlyOnceWith({ serverId: home, provisioner });
    // Choosing publishes the footer once more, not on every render of the catalog.
    expect(footers.length).toBe(published);
  });

  it('back from the one-off flow\'s step two, the kind chosen before stays chosen and Continue takes it again', async () => {
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { lima } = await installBundledMachinePlugins();
    const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const home = await harness.addHome({ name: 'Flow back', serverUrl: 'https://picker-flow-back.example.test',
      serverIdentityId: 'srv_picker_flow_back', accountId: 'owner', currentAccount: true });
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(home), accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId: home, accountId: 'owner' }, []);
    const provisioner = buildQualifiedPluginContributionKey({ pluginId: lima.id, localId: lima.contributes.machineProvisioners[0]!.id });
    const selected = vi.fn();
    const footers: React.ReactNode[] = [];
    const flow = { setFooter: (footer: React.ReactNode | null) => { if (footer) footers.push(footer); }, onLeave: vi.fn(), chosen: provisioner };
    const screen = await renderPicker(<MachineProvisionerPicker serverId={home} presetOnly onSelectProvisioner={selected} flow={flow} />);
    const group = readMachineProvisionerSessionPlacementV1(lima.contributes.machineProvisioners[0]!, {})?.kind === 'controller-local' ? 'local' : 'cloud';
    await waitForHomeGovernance(() => expect(screen.findByTestId(`managed-picker.provisioners.${group}.${provisioner}`)).not.toBeNull());
    const footer = await renderScreen(<>{footers.at(-1)}</>);
    await footer.pressByTestIdAsync('managed-picker.flow.continue');
    expect(selected).toHaveBeenCalledExactlyOnceWith({ serverId: home, provisioner });
  });

  it('offers contributed controller-local types regardless of billing and leaves remote types unchecked in Isolation', async () => {
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const serverId = await harness.addHome({ name: 'Isolation', serverUrl: 'https://isolation-picker.example.test',
      serverIdentityId: 'srv_isolation_picker', accountId: 'owner', currentAccount: true });
    await publishNoAccountProvisioners(serverId);
    const controller = { machineId: 'controller', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent' }),
    ]);
    const descriptor = { id: 'local-template', title: 'Third-party local template', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
      launchSchema: { type: 'object', properties: { local: { type: 'boolean' } }, additionalProperties: false },
      resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['darwin'], prerequisites: [],
      billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
      sessionPlacement: { kind: 'controller-local', when: { op: 'eq', path: 'local', value: true } },
      actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } };
    const entries = [
      { contribution: { pluginId: 'third.party.compute', localId: 'local-template' }, descriptor },
      { contribution: { pluginId: 'third.party.compute', localId: 'unconditional' }, descriptor: { ...descriptor, id: 'unconditional', sessionPlacement: { kind: 'controller-local' } } },
      { contribution: { pluginId: 'third.party.compute', localId: 'attachment-only' }, descriptor: {
        ...descriptor, id: 'attachment-only',
        bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file', stream: 'stream' },
        launchSchema: { ...descriptor.launchSchema, required: ['local'] },
        workspaceAttachment: { when: { op: 'truthy', path: 'local' } },
      } },
      { contribution: { pluginId: 'third.party.compute', localId: 'remote' }, descriptor: { ...descriptor, id: 'remote', sessionPlacement: { kind: 'remote' } } },
      { contribution: { pluginId: 'third.party.compute', localId: 'undeclared' }, descriptor: { ...descriptor, id: 'undeclared', sessionPlacement: undefined,
        billing: { location: 'local', stoppedBilling: 'not-billed' } } },
    ].map(entry => ({ ...entry, occurrenceId: `occurrence-${entry.contribution.localId}`, credentialPurposes: [], acquireExecutionTarget: 'daemon' }));
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: entries });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId, execution: { ok: true, result: list } } };
    } });
    const checked: string[] = [];
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return checkExecution(request.input, contribution => {
        checked.push(contribution.localId);
        return { ok: true, result: { available: false, code: 'setup_required' } };
      }).then(execution => ({ body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId, execution } }));
    } });
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId}
      {...{ controller, sessionPlacement: 'controller-local' as const }} onSelectProvisioner={() => {}} />);
    try {
      const readCards = () => [...new Map(screen.tree.findAll(node => Array.isArray(node.props.cards))
        .flatMap(node => node.props.cards as { id: string; location: string }[]).map(card => [card.id, card])).values()];
      await waitForHomeGovernance(() => expect(checked).toContain('unconditional'));
      const cards = readCards();
      expect.soft(cards.map(card => card.id)).toEqual(['third.party.compute/local-template', 'third.party.compute/unconditional']);
      expect.soft(cards.find(card => card.id === 'third.party.compute/unconditional')?.location).toBe('local');
      expect.soft(cards.find(card => card.id === 'third.party.compute/local-template')?.location).toBe('cloud');
      expect(checked).toEqual(['local-template', 'unconditional']);
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await screen.unmount(); }
  });
  it.each([
    { status: 'connected', checkedWith: [[expect.objectContaining({ purpose: { consumer: { pluginId: 'third.party.compute', localId: 'needs-project' }, purpose: 'cloud-account' } })]], label: 'needsSetup' },
    // Step two selects nothing for a signed-out account and asks the person to sign in again; step one reads it the same way (REREVIEW-H F1).
    { status: 'needs_reauth', checkedWith: [undefined], label: 'ready' },
  ] as const)('checks a card with its one $status connected account as step two selects it (REREVIEW-H P2-4)', async ({ status, checkedWith: expectedChecks, label }) => {
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const serverId = await harness.addHome({ name: 'Sole account', serverUrl: 'https://sole-account-picker.example.test',
      serverIdentityId: 'srv_sole_account_picker', accountId: 'owner', currentAccount: true });
    await publishNoAccountProvisioners(serverId);
    const controller = { machineId: 'controller', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent' }),
    ]);
    const contribution = { pluginId: 'third.party.compute', localId: 'needs-project' };
    const account = { service: { pluginId: 'third.party.compute', localId: 'account' }, accountId: 'only-account' };
    const descriptor = { id: 'needs-project', title: 'Needs a project', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
      launchSchema: { type: 'object', properties: {}, additionalProperties: false },
      resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
      billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['delete'] },
      sessionPlacement: { kind: 'remote' },
      actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } };
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{ contribution, descriptor, occurrenceId: 'occurrence-needs-project',
      acquireExecutionTarget: 'daemon',
      credentialPurposes: [{ purpose: { consumer: contribution, purpose: 'cloud-account' }, options: [{ label: 'Only account', value: account }] }] }] });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId, execution: { ok: true, result: list } } };
    } });
    const checkedWith: unknown[] = [];
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return checkExecution(request.input, () => {
        // The check sees the account the card would be configured with; without it, the kind reads Ready.
        const credentials = (request.input as { credentials?: unknown }).credentials;
        checkedWith.push(credentials);
        return { ok: true, result: credentials ? { available: false, code: 'vercel_project_required' } : { available: true } };
      }).then(execution => ({ body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId, execution } }));
    } });
    const { storage } = await import('@/sync/domains/state/storage');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    storage.setState({ profileScope: scope, profile: { ...storage.getState().profile, id: 'owner', connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
      ref: account, status, kind: 'token', authenticationModeId: 'token', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null, scopes: [],
    })] } });
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} controller={controller} onSelectProvisioner={() => {}} />);
    try {
      const { t } = await import('@/text');
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards as { status: { label: string } }[]);
        expect(cards[0]?.status.label).toBe(t(`managedMachines.add.status.${label}`));
      });
      expect(checkedWith).toEqual(expectedChecks);
    } finally { await screen.unmount(); }
  });
  it('retries the check of a kind with its one connected account', async () => {
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const serverId = await harness.addHome({ name: 'Sole account retry', serverUrl: 'https://sole-account-retry.example.test',
      serverIdentityId: 'srv_sole_account_retry', accountId: 'owner', currentAccount: true });
    await publishNoAccountProvisioners(serverId);
    const controller = { machineId: 'controller', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent' }),
    ]);
    const contribution = { pluginId: 'third.party.compute', localId: 'retried' };
    const account = { service: { pluginId: 'third.party.compute', localId: 'account' }, accountId: 'only-account' };
    const descriptor = { id: 'retried', title: 'Retried', icon: 'server', resourceKind: 'VM', schemaVersion: 1,
      launchSchema: { type: 'object', properties: {}, additionalProperties: false },
      resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
      billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['delete'] },
      sessionPlacement: { kind: 'remote' },
      actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } };
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{ contribution, descriptor, occurrenceId: 'occurrence-retried',
      acquireExecutionTarget: 'daemon',
      credentialPurposes: [{ purpose: { consumer: contribution, purpose: 'cloud-account' }, options: [{ label: 'Only account', value: account }] }] }] });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId, execution: { ok: true, result: list } } };
    } });
    let failed = true;
    const checkedWith: unknown[] = [];
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return checkExecution(request.input, () => {
        checkedWith.push((request.input as { credentials?: unknown }).credentials);
        return failed ? { ok: false, errorCode: 'action_failed', error: 'action_failed' } : { ok: true, result: { available: true } };
      }).then(execution => ({ body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId, execution } }));
    } });
    const { storage } = await import('@/sync/domains/state/storage');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    storage.setState({ profileScope: scope, profile: { ...storage.getState().profile, id: 'owner', connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
      ref: account, status: 'connected', kind: 'token', authenticationModeId: 'token', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null, scopes: [],
    })] } });
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} controller={controller} onSelectProvisioner={() => {}} />);
    const card = () => screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { action: { kind: string; onPress: () => void } }[])[0];
    try {
      await waitForHomeGovernance(() => expect(card()?.action.kind).toBe('retry'));
      failed = false;
      await act(async () => card()!.action.onPress());
      await waitForHomeGovernance(() => expect(card()?.action.kind).toBe('choose'));
      const selected = [expect.objectContaining({ purpose: { consumer: contribution, purpose: 'cloud-account' } })];
      expect(checkedWith).toEqual([selected, selected]);
    } finally { await screen.unmount(); }
  });
  it.each([
    { name: 'agent37', group: 'cloud-sandboxes', load: () => import('../../../../../../../packages/plugins/machine-agent37/src/manifest') },
    { name: 'maritime', group: 'cloud', load: () => import('../../../../../../../packages/plugins/machine-maritime/src/manifest') },
    { name: 'boat', group: 'cloud', load: () => import('../../../../../../../packages/plugins/machine-boat/src/manifest') },
  ])('offers the browser-blocked $name Account action on the selected controller', async ({ name, group, load }) => {
    const { PLUGIN } = await load();
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN.manifest);
    await installBundledMachinePlugins();
    const serverId = await harness.addHome({ name: 'Build', serverUrl: `https://${name}-daemon.example`,
      serverIdentityId: `srv_${name}_daemon`, accountId: 'owner', currentAccount: true });
    await publishNoAccountProvisioners(serverId);
    const controller = { machineId: 'controller', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent' }),
    ]);
    const { MachineProvisionersListResultV1Schema } = await import('@happier-dev/protocol/plugins/contributions/machineProvisioners');
    const result = MachineProvisionersListResultV1Schema.parse({ controller,
      provisioners: manifest.contributes.machineProvisioners?.map(descriptor => ({
        contribution: { pluginId: manifest.id, localId: descriptor.id }, occurrenceId: `occurrence-${descriptor.id}`,
        acquireExecutionTarget: manifest.contributes.actions?.find(action => action.id === descriptor.actions.acquire)?.execution.target,
        credentialPurposes: [], descriptor,
      })),
    });
    const reply = (actionId: string, requestId: string | undefined, value: unknown) =>
      ({ body: { v: 1, actionId, requestId, execution: { ok: true, result: value } } });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', {
      select: value => { const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        return reply('machines.provisioners.list', request.requestId, result); },
    });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', {
      select: async value => { const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        return { body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId,
          execution: await checkExecution(request.input, () => ({ ok: true, result: { available: true } })) } }; },
    });
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const onSelectProvisioner = vi.fn();
    function SelectedControllerPicker() {
      return <MachineProvisionerPicker serverId={serverId} onSelectProvisioner={onSelectProvisioner} />;
    }
    const screen = await renderPicker(<SelectedControllerPicker />);
    try {
      const key = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: name });
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
        expect(cards.find(card => card.id === key)).toMatchObject({ action: { kind: 'choose' } });
      });
      const row = `managed-picker.provisioners.${group}.${key}`;
      await act(async () => screen.pressByTestId(screen.findByTestId(`${row}.action`) ? `${row}.action` : row));
      expect(onSelectProvisioner).toHaveBeenCalledWith({ serverId, provisioner: key, controller });
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await screen.unmount(); }
  });

  it.each(['home-payload', 'public-release'] as const)('retains Account offers and chooses their existing configuration path for a %s Home without a controller', async source => {
    await installBundledMachinePlugins();
    const serverId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://cloud-empty.example.test',
      serverIdentityId: 'srv_cloud_empty', accountId: 'owner', currentAccount: true });
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    const features = FeaturesResponseSchema.parse(await (await harness.request('https://cloud-empty.example.test/v1/features')).json());
    features.capabilities.guestCli = { source, line: '0.3', channel: 'stable' };
    harness.answer(serverId, '/v1/features', { body: features });
    const { CONTRIBUTION: contribution } = await import('../../../../../../../packages/plugins/machine-vercel/src/machine/schemas');
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const profileScope = { serverId, accountId: 'owner' };
    storage.getState().activateProfileScope(profileScope);
    storage.getState().applyProfileForScope(profileScope, { ...profileDefaults, id: 'owner' });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const selected = vi.fn();
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={selected} />);
    try {
      // The Account catalog's first read is still loading: no Machine is needed, so the page never says one is (D21).
      expect(screen.findByTestId('managed-picker.no-controller')).toBeNull();
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Vercel'));
      expect(screen.findByTestId('managed-picker.no-controller')).toBeNull();
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
        const card = cards?.find((card: { id: string }) => card.id === buildQualifiedPluginContributionKey(contribution));
        expect(card).toMatchObject({ action: { kind: 'choose' } });
        expect(card.action.disabled).not.toBe(true);
      });
      const { ACCOUNT_ID } = await import('../../../../../../../packages/plugins/machine-vercel/src/account');
      const requestsBeforeConnection = harness.requestsFor('/v1/account/profile').length;
      await act(async () => storage.getState().applyProfileForScope(profileScope, { ...profileDefaults, id: 'owner', connectedAccountsV4: [{
        ref: { service: { pluginId: contribution.pluginId, localId: ACCOUNT_ID }, accountId: 'connected-vercel' },
        displayName: 'Vercel', status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [],
      }] }));
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
        expect(cards?.find((card: { id: string }) => card.id === buildQualifiedPluginContributionKey(contribution)))
          .toMatchObject({ readiness: 'needsSetup', status: { label: 'Needs setup' }, action: { kind: 'choose' } });
      });
      expect(harness.requestsFor('/v1/account/profile')).toHaveLength(requestsBeforeConnection);
      const key = buildQualifiedPluginContributionKey(contribution);
      const action = screen.tree.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(`.${key}.action`))[0];
      expect(action).toBeDefined();
      await screen.pressByTestIdAsync(action.props.testID);
      expect(selected).toHaveBeenCalledWith(expect.objectContaining({ serverId, provisioner: key }));
      expect(selected.mock.calls[0]?.[0].controller).toBeUndefined();
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await screen.unmount(); }
  });
  it.each([
    { provider: 'e2b' as const, withController: false }, { provider: 'e2b' as const, withController: true },
    { provider: 'freestyle' as const, withController: false }, { provider: 'freestyle' as const, withController: true },
    { provider: 'vercel' as const, withController: false }, { provider: 'vercel' as const, withController: true },
  ])('promotes a newly connected $provider in the mounted picker with controller=$withController', async ({ provider, withController }) => {
    const bundled = await installBundledMachinePlugins(true);
    const manifest = bundled[provider];
    const serverId = await harness.addHome({ name: 'Connected cloud', serverUrl: 'https://connected-cloud.example.test',
      serverIdentityId: 'srv_connected_cloud', accountId: 'owner', currentAccount: true });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const controller = { machineId: 'controller', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, withController
      ? [createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent' })] : []);
    const refreshedCatalog = createDeferred<void>();
    let rereadingCatalog = false;
    onTestFinished(() => refreshedCatalog.resolve());
    if (withController) {
      const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
      // Real neighboring declarations put both connected kinds beyond the initial six cloud tiles.
      const neighbors = await Promise.all([
        import('../../../../../../../packages/plugins/machine-agent37/src/manifest'),
        import('../../../../../../../packages/plugins/machine-boat/src/manifest'),
        import('../../../../../../../packages/plugins/machine-crabbox/src/manifest'),
        import('../../../../../../../packages/plugins/machine-cua/src/manifest'),
        import('../../../../../../../packages/plugins/machine-daytona/src/manifest'),
        import('../../../../../../../packages/plugins/machine-digitalocean/src/manifest'),
      ]).then(modules => modules.map(module => PluginPortableReleaseManifestV1Schema.parse(module.PLUGIN_MANIFEST)));
      await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', {
        select: async value => { const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
          if (rereadingCatalog) await refreshedCatalog.promise;
          return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId, execution: { ok: true,
            result: { controller, provisioners: [...neighbors, ...Object.values(bundled)].flatMap(manifest => manifest.contributes.machineProvisioners.map(descriptor => ({
              contribution: { pluginId: manifest.id, localId: descriptor.id }, occurrenceId: `controller-${descriptor.id}`,
              acquireExecutionTarget: manifest.contributes.actions.find(action => action.id === descriptor.actions.acquire)!.execution.target, descriptor,
            }))) } } } }; },
      });
      await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', {
        select: async value => { const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
          return { body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId,
            execution: await checkExecution(request.input, contribution => contribution.pluginId === bundled.lima.id
              ? { ok: true, result: { available: true } }
              : { ok: false, errorCode: 'credential_unavailable', error: 'credential_unavailable' }) } }; },
      });
    }
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const profileScope = { serverId, accountId: 'owner' };
    storage.getState().activateProfileScope(profileScope);
    const connectedAccountsV4 = [{
      ref: { service: { pluginId: manifest.id, localId: manifest.contributes.connectedAccountDescriptors[0]!.id }, accountId: `connected-${provider}` },
      displayName: provider, status: 'connected' as const, authenticationModeId: 'token', revisionSemantics: 'revisioned' as const,
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [],
    }];
    storage.getState().applyProfileForScope(profileScope, { ...profileDefaults, id: 'owner', connectedAccountsV4: [] });
    runtimeHost.current = provider === 'freestyle' && !withController ? 'native' : 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const flow = { setFooter: vi.fn(), onLeave: vi.fn() };
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} flow={flow}
      {...(withController ? { controller } : {})} />);
    try {
      const key = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: manifest.contributes.machineProvisioners[0]!.id });
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
        expect(cards?.find((card: { id: string }) => card.id === key)).toMatchObject({ readiness: 'needsAccount' });
        if (withController && provider !== 'vercel') {
          const cloudTiles = screen.tree.findAll(node => node.props.testIdPrefix === 'managed-picker.provisioners.cloud')[0];
          expect(cloudTiles?.props.options.map((option: { id: string }) => option.id)).not.toContain(key);
        }
      });
      await act(async () => storage.getState().applyProfileForScope(profileScope,
        { ...profileDefaults, id: 'owner', connectedAccountsV4 }));
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
        expect(cards?.find((card: { id: string }) => card.id === key))
          .toMatchObject({ readiness: provider === 'vercel' ? 'needsSetup' : 'ready',
            status: { label: provider === 'vercel' ? 'Needs setup' : 'Ready' }, action: { kind: 'choose' } });
        const cloudTiles = screen.tree.findAll(node => node.props.testIdPrefix === 'managed-picker.provisioners.cloud')[0];
        expect(cloudTiles?.props.options[0]?.id).toBe(key);
      });
      if (withController) {
        // Reconnecting refreshes the Account credential binding. Its last readiness stays visible while
        // the replacement catalog reads; disabling admission must not move connected kinds behind the fold.
        rereadingCatalog = true;
        await act(async () => { await harness.switchAccount(serverId, 'owner', { currentAccount: true }); });
        await waitForHomeGovernance(() => {
          const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
          expect(cards?.find((card: { id: string }) => card.id === key))
            .toMatchObject({ readiness: provider === 'vercel' ? 'needsSetup' : 'ready', action: { disabled: true } });
          const cloudTiles = screen.tree.findAll(node => node.props.testIdPrefix === 'managed-picker.provisioners.cloud')[0];
          expect(cloudTiles?.props.options[0]?.id).toBe(key);
        });
        await act(async () => refreshedCatalog.resolve());
        await waitForHomeGovernance(() => {
          const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards;
          expect(cards?.find((card: { id: string }) => card.id === key)?.action.disabled).not.toBe(true);
        });
      }
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await act(async () => refreshedCatalog.resolve()); await screen.unmount(); }
  });

  it('projects the same browser handoff on a directly opened configurator instead of asking for a hidden account (R8-9)', async () => {
    await installBundledMachinePlugins();
    const serverId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://cloud-config.example.test',
      serverIdentityId: 'srv_cloud_config', accountId: 'owner', currentAccount: true });
    const { CONTRIBUTION: contribution } = await import('../../../../../../../packages/plugins/machine-maritime/src/machine/schemas');
    const { ACCOUNT_ID } = await import('../../../../../../../packages/plugins/machine-maritime/src/account');
    harness.answer(serverId, '/v4/connect/qualified/accounts', {
      body: { service: { pluginId: contribution.pluginId, localId: ACCOUNT_ID }, accounts: [] },
    });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show');
    onTestFinished(() => show.mockRestore());
    const { ManagedMachineConfigurationView } = await import('./ManagedMachineConfigurationView');
    const screen = await renderPicker(<ManagedMachineConfigurationView serverId={serverId} provisioner={buildQualifiedPluginContributionKey(contribution)} />);
    try {
      await waitForHomeGovernance(() => {
        const model = screen.tree.findAll(node => node.props.testID === 'managed-config' && node.props.receipt)[0]?.props;
        expect(model?.blocker).toMatchObject({ kind: 'needsApp', title: 'Needs the app', action: { label: 'Get the app' } });
        expect(model?.receipt.primary.disabled).toBe(true);
        expect(model?.summary.spec).toBe(model?.blocker.title);
      });
      const model = screen.tree.findAll(node => node.props.testID === 'managed-config' && node.props.blocker)[0]!.props;
      await act(async () => { model.blocker.action.onPress(); });
      expect(show).toHaveBeenCalledTimes(1);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(0);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(0);
    } finally { await screen.unmount(); }
  });
  it('says a browser-blocked provider needs the app and hands off without opening its configurator (58d AF8)', async () => {
    await installBundledMachinePlugins();
    const serverId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://cloud-web.example.test',
      serverIdentityId: 'srv_cloud_web', accountId: 'owner', currentAccount: true });
    const { CONTRIBUTION: contribution } = await import('../../../../../../../packages/plugins/machine-maritime/src/machine/schemas');
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    // Maritime declares browserReachable: false; Vercel and E2B support browser recipes.
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
    // This device is a browser: provider calls without a controller would run in the page itself.
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show');
    onTestFinished(() => show.mockRestore());
    const selected = vi.fn();
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={selected} />);
    try {
      const id = buildQualifiedPluginContributionKey(contribution);
      type Card = { id: string; status: { label: string }; action: { label: string; disabled?: boolean; onPress(): void } };
      let card: Card | undefined;
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards as Card[] | undefined;
        card = cards?.find(candidate => candidate.id === id);
        // The app-only provider stays visible with a handoff instead of prompting for credentials.
        expect(card?.status.label).toBe('Needs the app');
      });
      expect(card?.action.label).toBe('Get the app');
      expect(card?.action.disabled).not.toBe(true);
      await act(async () => { card!.action.onPress(); });
      expect(selected).not.toHaveBeenCalled();
      expect(show).toHaveBeenCalledTimes(1);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(0);
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await screen.unmount(); }
  });
  it('keeps a closed named controller scope idle for another Machine publication and follows its own record', async () => {
    const serverId = await harness.addHome({ name: 'Controller locality', serverUrl: 'https://controller-locality.example.test',
      serverIdentityId: 'srv_controller_locality', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const selected = createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId,
      metadata: { ...createControllerMachineFixture().metadata!, displayName: 'Build computer' } });
    const other = createControllerMachineFixture({ id: 'other', installationId: 'other-installation',
      metadata: { ...createControllerMachineFixture().metadata!, displayName: 'Other computer' } });
    const publicationScope = { sourceServerId: serverId, sourceAccountId: 'owner' };
    const previousMachines = storage.getState().machineListByServerId[scopeServerId] ?? [];
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [selected, other]);
    expect(storage.getState().machineRecordsByServerId[scopeServerId]?.controller?.installationId).toBe(controller.installationId);
    try {
    const renders = vi.fn();
    const hook = await renderHook(() => {
      const scope = useManagedControllerScope({ serverId, preferred: controller, testIDPrefix: 'locality.scope' });
      renders();
      return scope;
    });
    expect(hook.getCurrent().controller).toEqual(controller);
    renders.mockClear();
    await act(async () => storage.getState().applyMachines([{ ...other, metadataVersion: 2,
      metadata: { ...other.metadata!, displayName: 'Renamed other computer' } }], false, publicationScope));
    expect(storage.getState().machineRecordsByServerId[scopeServerId]?.other?.metadata?.displayName).toBe('Renamed other computer');
    expect(renders).not.toHaveBeenCalled();
    await act(async () => storage.getState().applyMachines([{ ...selected, metadataVersion: 2,
      metadata: { ...selected.metadata!, displayName: 'Renamed build computer' } }], false, publicationScope));
    expect(renders.mock.calls.length).toBeGreaterThan(0);
    expect(hook.getCurrent().machine?.metadata?.displayName).toBe('Renamed build computer');
    await hook.unmount();
    } finally {
      await act(async () => storage.getState().applyMachines(previousMachines, true, publicationScope));
    }
  });

  it('defaults to a controller whose pushed protocol can execute provisioner Actions instead of a remembered incompatible daemon', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
      await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previousRuntime = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable));
    publishAppliedActiveServerSnapshot({ ...previousRuntime, serverId, serverUrl: 'https://build.example' });
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'old', installationId: 'old-installation', activeAt: Date.now(), operationProtocolCapabilitiesRevision: 3,
        operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } } }),
      createControllerMachineFixture({ id: 'ready', installationId: 'ready-installation', activeAt: Date.now() }),
    ]);
    const { rememberMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
    rememberMachineAdministrationTargetObservation({ serverId: 'srv_build', accountId: 'owner' }, 'machines.managed', { serverIdentityId: 'srv_build', machineId: 'old' });
    const baselineRequests = harness.requests.length;
    const automatic = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'protocol.scope' }));
    expect(automatic.getCurrent().controller?.machineId).toBe('ready');
    expect(harness.requests.length - baselineRequests).toBe(0);
    await automatic.unmount();
    const explicit = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'protocol.scope',
      preferred: { machineId: 'old', installationId: 'old-installation' } }));
    expect(explicit.getCurrent().controller).toEqual({ machineId: 'old', installationId: 'old-installation' });
    expect(explicit.getCurrent().selection?.resolveExecutionTarget()).toBeNull();
    await explicit.unmount();
    const ready = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'protocol.scope',
      preferred: { machineId: 'ready', installationId: 'ready-installation' } }));
    const captured = ready.getCurrent().selection!.resolveExecutionTarget;
    expect(captured()?.machine.id).toBe('ready');
    await act(async () => {
      const current = storage.getState().machineListByServerId.srv_build ?? [];
      storage.getState().applyMachines(current.map(machine =>
        machine.id === 'ready' ? { ...machine, operationProtocolCapabilitiesRevision: 2, operationProtocolCapabilities: {} } : machine), false,
        { sourceServerId: 'srv_build', sourceAccountId: 'owner' });
      expect(captured()).toBeNull();
    });
    await ready.unmount();
  });

  // QA-MANAGED2.md's 01:23–01:29 live default and the FIX-REVB2 continuation
  // instruction require an admitted provisioner controller, beyond protocol support.
  it('defaults to the admitted provisioner controller 58f6 instead of remembered online 10a7 without reads or renewal renders', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    const { PluginMachineMaterializationV1Schema, PluginPortableReleaseManifestV1Schema,
      projectPluginMachineMaterializationReportFactsV1 } = await import('@happier-dev/protocol/plugins/availability');
    const { CRABBOX_PLUGIN } = await import('../../../../../../../packages/plugins/machine-crabbox/src/manifest');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const manifest = PluginPortableReleaseManifestV1Schema.parse(CRABBOX_PLUGIN.manifest);
    const materializations = ['controller-126', '58f6'].map(machineId => PluginMachineMaterializationV1Schema.parse({
      serverIdentityId: 'srv_build', machineId, materializationId: `installed-${machineId}`, pluginId: manifest.id,
      version: manifest.version, sourceClass: 'localPath', portableRelease: false, declaredManifest: manifest,
      enabled: true, trustState: 'trusted', observedAt: 1, uiArtifacts: [],
    }));
    const machines = Array.from({ length: 128 }, (_, index) => createControllerMachineFixture({ id: index === 0 ? '10a7' : index === 127 ? '58f6' : `controller-${String(index).padStart(3, '0')}`,
      installationId: `installation-${index}`, activeAt: Date.now() }));
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, machines);
    replacePluginAccountAvailabilityProjection({ scope, snapshot: {
      availabilityCursor: 1, intentReads: [], materializations, snapshots: [],
    } });
    const installed = readPluginAccountAvailability(scope).readInstalledPlugins();
    expect(installed.kind).toBe('available');
    expect(installed.kind === 'available' && installed.plugins.some(plugin => plugin.installations.some(installation =>
      installation.declarationState === 'known' && (installation.declaration?.contributes.machineProvisioners?.length ?? 0) > 0))).toBe(true);
    const { rememberMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
    rememberMachineAdministrationTargetObservation(scope, 'machines.managed', { serverIdentityId: 'srv_build', machineId: '10a7' });
    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useManagedControllerScope({ serverId, testIDPrefix: 'capable.scope' });
    });
    expect(hook.getCurrent().controller?.machineId).toBe('58f6');
    const baselineRequests = harness.requests.length;
    const baselineRenders = renders;
    await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: {
      availabilityCursor: 2, intentReads: [], materializations, snapshots: [],
    } }));
    expect(renders - baselineRenders).toBe(0);
    await act(async () => rememberMachineAdministrationTargetObservation(scope, 'machines.managed', { serverIdentityId: 'srv_build', machineId: 'controller-126' }));
    // Re-entering Create one restores a last-used controller that supports provisioners.
    await hook.unmount();
    const restored = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'capable.scope' }));
    expect(restored.getCurrent().controller?.machineId).toBe('controller-126');
    expect(harness.requests.length - baselineRequests).toBe(0);
    await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: {
      availabilityCursor: 3, intentReads: [], materializations: materializations.map(row => row.machineId === 'controller-126' ? { ...row, enabled: false } : row), snapshots: [],
    } }));
    // R2: once resolved, changing declarations does not choose another controller.
    expect(restored.getCurrent().controller?.machineId).toBe('controller-126');
    // A settled source-bound declaration failure is unknown support, never a
    // negative capability fact. The real report strips the inline manifest.
    await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: {
      availabilityCursor: 4, intentReads: [], materializations: materializations.map(row =>
        projectPluginMachineMaterializationReportFactsV1(row.machineId === 'controller-126' ? { ...row, enabled: false } : row)), snapshots: [],
    } }));
    expect(restored.getCurrent().controller?.machineId).toBe('controller-126');
    await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: {
      availabilityCursor: 5, intentReads: [], materializations: [], snapshots: [],
    } }));
    expect(restored.getCurrent().controller?.machineId).toBe('controller-126');
    expect(harness.requests.length - baselineRequests).toBe(0);
    await restored.unmount();
    const explicit = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'capable.scope',
      preferred: { machineId: '10a7', installationId: 'installation-0' } }));
    expect(explicit.getCurrent().controller).toEqual({ machineId: '10a7', installationId: 'installation-0' });
    await explicit.unmount();
  });

  it('orders controllers by availability and removes confirmed-absent resources without redirecting the retained draft', () => withPopoverWebGlobals(async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const absent = ManagedMachineV1Schema.parse({ id: 'ended-resource', homeId: 'srv_build', custodianAccountId: 'owner', enrolledMachineId: 'ghost',
      launch: { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Old guest', choices: {} },
      controller: { machineId: 'live', installationId: 'live-installation' }, allocation: 'confirmed-absent', creationState: 'active',
      desired: 'delete', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const listPath = '/v1/machines/managed/actions/list';
    const firstRead = createDeferred<void>();
    onTestFinished(() => firstRead.resolve());
    let managedMachines = [absent];
    harness.answer(serverId, `POST ${listPath}`, { select: () => ({ body: { machines: managedMachines }, respondAfter: firstRead.promise }) });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'ghost', installationId: 'ghost-installation', active: false, activeAt: 0 }),
      createControllerMachineFixture({ id: 'live', installationId: 'live-installation', activeAt: Date.now() }),
    ]);
    const onSelect = vi.fn();
    let current: ReturnType<typeof useManagedControllerScope> | undefined;
    function ControllerPicker() {
      current = useManagedControllerScope({ serverId, testIDPrefix: 'absent.scope', onSelect,
        preferred: { machineId: 'ghost', installationId: 'ghost-installation' } });
      return current.chip;
    }
    const screen = await renderScreen(<ControllerPicker />);
    expect(harness.requestsFor(listPath)).toHaveLength(0);
    await screen.pressByTestIdAsync('absent.scope.chip');
    await act(async () => reportPopoverContentLayout(screen.tree, { width: 400, height: 500 }));
    await waitForHomeGovernance(() => expect(harness.requestsFor(listPath)).toHaveLength(1));
    const orderedOptions = () => screen.root.findAll(node => typeof node.type === 'string'
      && /^absent\.scope\.picker-option:/.test(String(node.props.testID ?? ''))).map(node => node.props.testID);
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(orderedOptions()).toEqual(['absent.scope.picker-option:live', 'absent.scope.picker-option:ghost']);
    });
    await act(async () => firstRead.resolve());
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('absent.scope.picker-option:ghost')).toBeNull());
    expect(orderedOptions()).toEqual(['absent.scope.picker-option:live']);
    expect(screen.findHostByTestId('absent.scope.picker-option:live')).not.toBeNull();
    expect(current?.controller).toEqual({ machineId: 'ghost', installationId: 'ghost-installation' });
    expect(current?.selection?.resolveExecutionTarget()).toBeNull();
    await act(async () => current?.selection?.selectTarget({ serverIdentityId: 'srv_build', machineId: 'ghost' }));
    expect(onSelect).not.toHaveBeenCalled();
    managedMachines = [absent, { ...absent, id: 'ended-live-resource', enrolledMachineId: 'live' }];
    await act(async () => publishHomeAccountChange(serverId));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('absent.scope.picker-option:live')).toBeNull());
    expect(screen.findHostByTestId('absent.scope.chip')).not.toBeNull();
    expect(harness.requestsFor(listPath)).toHaveLength(2);
    expect(orderedOptions()).toEqual([]);
    expect(current?.controller).toEqual({ machineId: 'ghost', installationId: 'ghost-installation' });
    await screen.unmount();
  }));

  it('keeps the real provisioner picker open when its last controller is confirmed absent', () => withPopoverWebGlobals(async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    // The App keeps an answered list for its signed-in Account while the picker's rows come and go.
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
      await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { storage } = await import('@/sync/domains/state/storage');
    const previousRuntime = getAppliedActiveServerSnapshot(), previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const { profileScope: previousScope } = storage.getState();
    onTestFinished(() => {
      publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable);
      storage.setState({ profileScope: previousScope });
    });
    publishAppliedActiveServerSnapshot({ ...previousRuntime, serverId, serverUrl: 'https://build.example' });
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const controller = { machineId: 'ghost', installationId: 'ghost-installation' };
    const absent = ManagedMachineV1Schema.parse({ id: 'ended-resource', homeId: 'srv_build', custodianAccountId: 'owner', enrolledMachineId: 'ghost',
      launch: { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Old guest', choices: {} },
      controller, allocation: 'confirmed-absent', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const listPath = '/v1/machines/managed/actions/list';
    harness.answer(serverId, `POST ${listPath}`, { body: { machines: [absent] } });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [createControllerMachineFixture({ id: 'ghost',
      installationId: controller.installationId, active: false, activeAt: 0 })]);
    await publishNoAccountProvisioners(serverId);
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} />);
    // The chip sits on the folded computer-run offers once the catalog answers.
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('managed-picker.controller.chip')).not.toBeNull());
    await screen.pressByTestIdAsync('managed-picker.controller.chip');
    await act(async () => reportPopoverContentLayout(screen.tree, { width: 400, height: 500 }));
    await waitForHomeGovernance(() => {
      expect(screen.findHostByTestId('managed-picker.controller.picker-option:ghost')).toBeNull();
      expect(harness.requestsFor(listPath)).toHaveLength(1);
    });
    expect(screen.findHostByTestId('managed-picker.controller.chip')).not.toBeNull();
    expect(screen.findHostByTestId('managed-picker.no-controller')).toBeNull();
    expect(harness.requestsFor(listPath)).toHaveLength(1);
    await screen.unmount();
  }));

  it('follows activity-only controller withdrawal across 128 machines without rerendering or reading on heartbeat renewal', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { useMachineAdministrationTargetSelection } = await import('@/sync/domains/machines/administration/useTargetSelection');
    const machines = Array.from({ length: 128 }, (_, index) => createControllerMachineFixture({ id: `controller-${String(index).padStart(3, '0')}`,
      installationId: `installation-${index}`, activeAt: Date.now() }));
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, machines);
    const publishedMachines = storage.getState().machineListByServerId.srv_build ?? [];
    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return { managed: useManagedControllerScope({ serverId, testIDPrefix: 'activity.scope' }),
        administration: useMachineAdministrationTargetSelection('agents', { allowSoleCandidate: false, rows: 'choices' }) };
    });
    expect(hook.getCurrent().managed.controller?.machineId).toBe('controller-000');
    const originalRows = hook.getCurrent().managed.selection!.pickerRows;
    const originalAdministrationRows = hook.getCurrent().administration.pickerRows;
    const baselineRenders = renders;
    const baselineRequests = harness.requests.length;
    await act(async () => {
      for (let beat = 1; beat <= 4; beat++) for (const machine of publishedMachines) {
        publishMachineActivityForTest([machine], { active: true, activeAt: Date.now() + beat });
      }
    });
    expect(renders - baselineRenders).toBe(0);
    expect(hook.getCurrent().managed.selection!.pickerRows).toBe(originalRows);
    const firstPublishedMachine = publishedMachines.find(machine => machine.id === machines[0]!.id);
    if (!firstPublishedMachine) throw new Error('Expected the first published controller');
    await act(async () => publishMachineActivityForTest([firstPublishedMachine], { active: false, activeAt: 0 }));
    // R2: keep the resolved target and publish its offline state instead of redirecting.
    expect(hook.getCurrent().managed.controller?.machineId).toBe('controller-000');
    expect(hook.getCurrent().managed.selection?.state.kind).toBe('offline');
    expect(hook.getCurrent().managed.selection!.pickerRows.at(-1)!.candidate.availability).toBe('offline');
    expect(hook.getCurrent().administration.pickerRows.find(row => row.candidate.target.machineId === machines[0]!.id)
      ?.candidate.availability).toBe('offline');
    expect(hook.getCurrent().administration.pickerRows[0]).toBe(originalAdministrationRows[1]);
    expect(hook.getCurrent().managed.selection!.pickerRows[0]).toBe(originalRows[1]);
    expect(harness.requests.length - baselineRequests).toBe(0);
    await hook.unmount();
  });

  it('keeps the open controller list ordered and shows canonical offline presence after an activity-only update', () => withPopoverWebGlobals(async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { t } = await import('@/text');
    const { formatLastSeen } = await import('@/utils/sessions/sessionUtils');
    const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
    const asleep = ManagedMachineV1Schema.parse({ id: 'sleeping-resource', homeId: 'srv_build', custodianAccountId: 'owner', enrolledMachineId: 'sleeping',
      launch: { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Studio', choices: {} },
      controller: { machineId: 'z', installationId: 'z-installation' }, allocation: 'bound', creationState: 'active',
      resource: { contributionRef: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, value: { nativeId: 'studio' } },
      desired: 'stop', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' } });
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    let managedMachines = [asleep];
    harness.answer(serverId, 'POST /v1/machines/managed/actions/list', { select: () => ({ body: { machines: managedMachines } }) });
    const machines = [
      ...['a', 'z'].map(id => createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now() })),
      createControllerMachineFixture({ id: 'b', installationId: 'b-installation', active: false, activeAt: 100 }),
      createControllerMachineFixture({ id: 'd', installationId: 'd-installation', active: false, activeAt: 200 }),
      createControllerMachineFixture({ id: 'sleeping', installationId: 'sleeping-installation', active: false, activeAt: 50,
        managedMachineRef: { homeId: 'srv_build', managedId: asleep.id },
        managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep' } }),
    ];
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, machines);
    function ControllerPicker() { return useManagedControllerScope({ serverId, testIDPrefix: 'presence.scope' }).chip; }
    const screen = await renderScreen(<ControllerPicker />);
    await screen.pressByTestIdAsync('presence.scope.chip');
    await act(async () => reportPopoverContentLayout(screen.tree, { width: 400, height: 500 }));
    const orderedOptions = () => screen.root.findAll(node => typeof node.type === 'string'
      && /^presence\.scope\.picker-option:/.test(String(node.props.testID ?? ''))).map(node => node.props.testID);
    // The shared roster puts its state word beside the title, outside the row's subtitle label.
    const optionText = (id: string) => screen.findHostByTestId(`presence.scope.picker-option:${id}`)
      ?.findAll(node => typeof node.type === 'string').flatMap(node => node.children)
      .filter(child => typeof child === 'string').join(' ');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(orderedOptions()).toEqual(['a', 'z', 'sleeping'].map(id => `presence.scope.picker-option:${id}`));
    });
    await screen.pressByTestIdAsync('presence.scope.picker-list:machine-root:option:offline:all');
    await waitForHomeGovernance(() => {
      expect(optionText('sleeping')).toContain(t('managedPower.asleep'));
    });
    expect(orderedOptions()).toEqual(['a', 'z', 'sleeping', 'd', 'b'].map(id => `presence.scope.picker-option:${id}`));
    const firstPublishedMachine = storage.getState().machineListByServerId.srv_build?.find(machine => machine.id === machines[0]!.id);
    if (!firstPublishedMachine) throw new Error('Expected the first published controller');
    await act(async () => publishMachineActivityForTest([firstPublishedMachine], { active: false, activeAt: 0 }));
    expect(orderedOptions()).toEqual(['z', 'sleeping', 'd', 'b', 'a'].map(id => `presence.scope.picker-option:${id}`));
    expect(optionText('a')).toContain(t('machineDetailPage.offline'));
    expect(optionText('a')).toContain(formatLastSeen(0, false));
    expect(screen.findHostByTestId('presence.scope.picker-readiness:a')?.props['data-state']).toBe('offline');
    managedMachines = [{ ...asleep, wakeOnAcceptedMessage: false }];
    await act(async () => publishHomeAccountChange(serverId));
    await waitForHomeGovernance(() => {
      expect(orderedOptions()).toEqual(['z', 'sleeping', 'd', 'b', 'a'].map(id => `presence.scope.picker-option:${id}`));
      expect(optionText('sleeping')).toContain(t('managedPower.asleep'));
    });
    managedMachines = [{ ...asleep, wakeOnAcceptedMessage: false,
      observation: { observedAt: 11, availability: 'present', power: 'running', storage: 'retained' } }];
    await act(async () => {
      // The Home publishes native lifecycle on the enrolled Machine independently of the protected resource receipt.
      const sleeping = storage.getState().machineListByServerId.srv_build?.find(machine => machine.id === 'sleeping');
      if (!sleeping) throw new Error('Expected the enrolled sleeping Machine');
      storage.getState().applyMachines([{ ...sleeping, managedInputRuntime: { nativeReady: true, wakeState: null, state: null } }],
        false, { sourceServerId: 'srv_build', sourceAccountId: 'owner' });
      publishHomeAccountChange(serverId);
    });
    await waitForHomeGovernance(() => expect(orderedOptions()).toEqual(
      ['z', 'd', 'b', 'sleeping', 'a'].map(id => `presence.scope.picker-option:${id}`),
    ));
    await screen.unmount();
  }));

  it('prefers this computer only while it is an installed online controller, without demanding local status', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
    const { publishLocalDaemonStatus, readLocalDaemonSharedState } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
    const runner = getSystemTasksRunner();
    const previous = readLocalDaemonSharedState(runner).status;
    onTestFinished(() => publishLocalDaemonStatus(runner, previous));
    publishLocalDaemonStatus(runner, { serviceInstalled: true, daemonRunning: true, needsAuth: false, machineId: 'z' });
    const online = (id: string) => createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now() });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [online('a'), online('z')]);
    const local = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe' }));
    expect(local.getCurrent().controller?.machineId).toBe('z');
    await local.unmount();
    const z = storage.getState().machineListByServerId.srv_build?.find(machine => machine.id === 'z');
    if (!z) throw new Error('Expected the seeded z controller');
    await act(async () => publishMachineActivityForTest([z], { active: false, activeAt: 0 }));
    const remote = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe' }));
    expect(remote.getCurrent().controller?.machineId).toBe('a');
    await remote.unmount();
  });
  it('keeps a deterministic online controller across inventory order and presence changes, and retains explicit draft choice', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const online = (id: string) => createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now(), metadata: null });
    const asleep = createControllerMachineFixture({ id: 'ghost', installationId: 'ghost-installation', active: false, activeAt: 0 });
    const retired = createControllerMachineFixture({ id: 'retired', installationId: 'retired-installation', activeAt: Date.now(), replacedByMachineId: 'a' });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [asleep, retired, online('z'), online('a')]);
    const onSelect = vi.fn();
    const scope = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe', onSelect }));
    expect(scope.getCurrent().controller?.machineId).toBe('a');
    await act(async () => publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [online('z'), asleep, online('a'), retired]));
    expect(scope.getCurrent().controller?.machineId).toBe('a');
    const a = storage.getState().machineListByServerId.srv_build?.find(machine => machine.id === 'a');
    if (!a) throw new Error('Expected the seeded a controller');
    await act(async () => publishMachineActivityForTest([a], { active: false, activeAt: 0 }));
    // R2: an unavailable resolved default stays selected until the person chooses.
    expect(scope.getCurrent().controller?.machineId).toBe('a');
    expect(scope.getCurrent().selection?.state.kind).toBe('offline');
    const target = scope.getCurrent().selection?.pickerRows.find(row => row.candidate.target.machineId === 'z')?.candidate.target;
    expect(target).toBeDefined();
    await act(async () => scope.getCurrent().selection?.selectTarget(target!));
    expect(onSelect).toHaveBeenCalledWith({ machineId: 'z', installationId: 'z-installation' });
    await scope.rerender();
    expect(scope.getCurrent().controller?.machineId).toBe('z');
    await act(async () => publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [online('a'),
      createControllerMachineFixture({ id: 'z', installationId: 'z-installation', activeAt: Date.now(), replacedByMachineId: 'a' })]));
    expect(scope.getCurrent().controller?.machineId).toBe('z');
    expect(scope.getCurrent().selection?.state.kind).toBe('replaced');
    expect(scope.getCurrent().selection?.resolveExecutionTarget()).toBeNull();
    await scope.unmount();
  });
  it('PAR-R1 starts the next Add visit from its local observation without changing settings or a deliberate default', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const online = (id: string) => createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now(), metadata: null });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [online('a'), online('z')]);
    // A navigation observation never becomes a deliberate default, even when Settings writes are refused.
    const syncRuntime = await import('@/sync/syncEngine');
    (createRequire(import.meta.url)('../../../../sync/sync.ts') as typeof import('@/sync/sync')).registerSyncRuntime(syncRuntime);
    const previousSettings = storage.getState().settings;
    onTestFinished(() => storage.setState({ settings: previousSettings, settingsScope: null }));
    await act(async () => storage.setState({ settingsScope: { serverId, accountId: 'owner' } }));
    await harness.setActionPolicy(serverId, 'settings.set', 'ui', 'off');
    const { readMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
    const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
    const device = getPersistenceStorage();
    const settingsBytes = () => device.getAllKeys().filter(key => key.includes('settings'))
      .map(key => [key, device.getString(key)] as const).sort(([a], [b]) => a.localeCompare(b));
    const first = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe' }));
    expect(first.getCurrent().controller?.machineId).toBe('a');
    const settingsBeforePick = storage.getState().settings;
    const beforePick = settingsBytes();
    const target = first.getCurrent().selection?.pickerRows.find(row => row.candidate.target.machineId === 'z')?.candidate.target;
    await act(async () => first.getCurrent().selection?.selectTarget(target!));
    expect(readMachineAdministrationTargetObservation({ serverId: 'srv_build', accountId: 'owner' }, 'machines.managed')).toEqual(target);
    expect(storage.getState().settings).toBe(settingsBeforePick);
    expect(settingsBytes()).toEqual(beforePick);
    await first.unmount();
    const second = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe' }));
    expect(second.getCurrent().controller?.machineId).toBe('z');
    await second.unmount();
  });
  it('starts a later Add visit on an online controller when the last picked one has gone offline', async () => {
    await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const machine = (id: string, online: boolean) => createControllerMachineFixture({ id, installationId: `${id}-installation`,
      active: online, activeAt: online ? Date.now() : 0, metadata: null });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [machine('a', true), machine('z', true)]);
    const first = await renderHook(() => useManagedControllerScope({ serverId: 'srv_build', testIDPrefix: 'scope-probe' }));
    const target = first.getCurrent().selection?.pickerRows.find(row => row.candidate.target.machineId === 'z')?.candidate.target;
    await act(async () => first.getCurrent().selection?.selectTarget(target!));
    await first.unmount();
    // The remembered pick is a preference among online machines, not a reason to land on one that is away.
    const z = storage.getState().machineListByServerId.srv_build?.find(machine => machine.id === 'z');
    if (!z) throw new Error('Expected the seeded z controller');
    await act(async () => publishMachineActivityForTest([z], { active: false, activeAt: 0 }));
    const second = await renderHook(() => useManagedControllerScope({ serverId: 'srv_build', testIDPrefix: 'scope-probe' }));
    expect(second.getCurrent().controller?.machineId).toBe('a');
    await second.unmount();
  });
  it('reopens the chooser with each controller\u2019s current presence after one went offline while it was closed', async () => {
    await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const machine = (id: string, online: boolean) => createControllerMachineFixture({ id, installationId: `${id}-installation`,
      active: online, activeAt: online ? Date.now() : 0, metadata: null });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [machine('a', true), machine('b', true)]);
    const scope = await renderHook(() => useManagedControllerScope({ serverId: 'srv_build', testIDPrefix: 'scope-probe' }));
    expect(scope.getCurrent().controller?.machineId).toBe('a');
    // 'b' goes away while the chooser is closed; opening it must show that, not the presence it had when it closed.
    const b = storage.getState().machineListByServerId.srv_build?.find(machine => machine.id === 'b');
    if (!b) throw new Error('Expected the seeded b controller');
    await act(async () => publishMachineActivityForTest([b], { active: false, activeAt: 0 }));
    const availability = () => scope.getCurrent().selection?.pickerRows
      .find(row => row.candidate.target.machineId === 'b')?.candidate.availability;
    const chip = scope.getCurrent().chip as React.ReactElement<{ onChipOpenChange(open: boolean): void }>;
    await act(async () => chip.props.onChipOpenChange(true));
    expect(availability()).not.toBe('online');
    await scope.unmount();
  });
  it('retains a resolved controller after a failed request proves it unreachable', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
    onTestFinished(clearMachineRequestReachabilityForTest);
    const online = (id: string) => createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now(), metadata: null });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [online('a'), online('z')]);
    const scope = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe' }));
    expect(scope.getCurrent().controller?.machineId).toBe('a');

    // Request observations use the Home's canonical scope, not its device-local route profile id.
    await act(async () => recordMachineRequestFailed({ serverId: 'srv_build', accountId: 'owner', machineId: 'a' }));

    expect(scope.getCurrent().controller?.machineId).toBe('a');
    expect(scope.getCurrent().selection?.state.kind).toBe('offline');
    await scope.unmount();
  });
  it('lets the person switch controller while the Home\u2019s machine list is being re-read after a failure', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { storage } = await import('@/sync/domains/state/storage');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const online = (id: string) => createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now(), metadata: null });
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [online('a'), online('z')]);
    storage.setState({ machineListStatusByServerId: { srv_build: 'error' } });
    const onSelect = vi.fn();
    const scope = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe', onSelect,
      preferred: { machineId: 'a', installationId: 'a-installation' } }));
    const rows = scope.getCurrent().selection?.pickerRows ?? [];
    const target = rows.find(row => row.candidate.target.machineId === 'z')?.candidate.target;
    expect(target).toBeDefined();
    await act(async () => scope.getCurrent().selection?.selectTarget(target!));
    expect(onSelect).toHaveBeenCalledWith({ machineId: 'z', installationId: 'z-installation' });
    await scope.unmount();
  });
  it('leaves automatic scope unselected when only offline or retired controllers exist', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://build.example', serverIdentityId: 'srv_build', accountId: 'owner', currentAccount: true });
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    await publishMachineInventoryForTest({ serverId: 'srv_build', accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'ghost', installationId: 'ghost-installation', active: false, activeAt: 0 }),
      createControllerMachineFixture({ id: 'retired', installationId: 'retired-installation', activeAt: Date.now(), replacedByMachineId: 'next' }),
    ]);
    const scope = await renderHook(() => useManagedControllerScope({ serverId, testIDPrefix: 'scope-probe' }));
    expect(scope.getCurrent().controller).toBeUndefined();
    await scope.unmount();
  });
  it('identifies New preset before a Home is selected, without demanding a provisioner catalog', async () => {
    const homeId = await harness.addHome({ name: 'Build', serverUrl: 'https://preset-build.example', serverIdentityId: 'srv_preset_build', accountId: 'owner', currentAccount: true });
    const { NewMachinePresetRoute } = await import('@/app/(app)/settings/machines/presets/new');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { t } = await import('@/text');
    const screen = await renderScreen(<DestinationInstanceHost tabId="preset-new" ref={{ kind: 'settings', params: { pageId: 'machines/presets/new' } }}
      pathname="/settings/machines/presets/new" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
      <NewMachinePresetRoute />
    </DestinationInstanceHost>);
    expect(screen.root.findAll(node => node.props.accessibilityRole === 'header')
      .some(node => node.children.join('') === t('machinePresets.newPreset'))).toBe(true);
    expect(screen.findByTestId(`managed-picker.home:${homeId}`)).not.toBeNull();
    await screen.unmount();
  });
  it('names each Home through the Home label owner, never by its address', async () => {
    const homeId = await harness.addHome({ name: 'preset-home.example:3011', serverUrl: 'https://preset-home.example:3011', serverIdentityId: 'srv_preset_home', accountId: 'owner', currentAccount: true });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { resolveHomeDisplayLabel } = await import('@/components/settings/server/homeDisplayName');
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const screen = await renderPicker(<MachineProvisionerPicker serverId="" presetOnly />);
    const row = screen.root.findAll(node => node.props.testID === `managed-picker.home:${homeId}` && node.props.title !== undefined)[0];
    expect(row?.props.title).toBe(resolveHomeDisplayLabel(getServerProfileById(homeId), homeId));
    expect(String(row?.props.title)).not.toContain('preset-home.example');
  });
  it.each([
    { location: 'cloud', credentialFailure: false },
    { location: 'unknown', credentialFailure: false },
    { location: 'cloud', credentialFailure: true },
    { location: 'cloud', credentialFailure: true, optionalCredential: true },
    { location: 'cloud', credentialFailure: false, checkFailure: true },
    { location: 'local', credentialFailure: false, caveat: true },
    { location: 'local', credentialFailure: false, nativeStatus: true },
  ] as const)(
    'retains completed provider status without acquiring ($location, credential failure=$credentialFailure, caveat=$caveat)',
    async ({ location, credentialFailure, ...rest }) => {
      const checkFailure = 'checkFailure' in rest;
      const caveat = 'caveat' in rest;
      const nativeStatus = 'nativeStatus' in rest;
      const optionalCredential = 'optionalCredential' in rest;
      const serverId = await harness.addHome({
        name: 'Build',
        serverUrl: 'https://build.example',
        serverIdentityId: 'srv_build',
        accountId: 'owner',
        currentAccount: true,
      });
      await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
        createControllerMachineFixture({
          id: 'controller',
          installationId: 'installation',
          activeAt: Date.now(),
          kind: 'persistent',
        }),
      ]);
      const contribution = { pluginId: 'custom.compute', localId: 'native' };
      await publishNoAccountProvisioners(serverId);
      const provisioner = {
        contribution,
        occurrenceId: 'occurrence',
        ...(credentialFailure ? { credentialPurposes: [{ purpose: { consumer: contribution, purpose: 'compute' }, options: [] }] } : {}),
        acquireExecutionTarget: 'daemon' as const,
        descriptor: {
          id: 'native',
          title: 'Custom compute',
          icon: 'server',
          resourceKind: 'native-compute-vm',
          schemaVersion: 1,
          kindTitle: { key: 'native.kind', fallback: 'VM' },
          description: {
            key: 'native.description',
            fallback: 'A custom native guest.',
          },
          launchSchema: {
            type: 'object',
            properties: optionalCredential ? { cpu: { type: 'integer' } } : {},
            additionalProperties: false,
          },
          ...(optionalCredential ? { credentialPurposeRequirements: [{ purpose: 'cloud-account',
            optionalWhen: { op: 'eq', path: 'cpu', value: 2 } }] } : {}),
          resourceSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
          platforms: ['linux'],
          prerequisites: [],
          sessionPlacement: { kind: location === 'local' ? 'controller-local' : 'remote' },
          billing: { location, stoppedBilling: 'billed' },
          retention: { supportedIntents: ['delete'] },
          actions: {
            check: 'check',
            options: 'options',
            acquire: 'acquire',
            bootstrap: 'bootstrap',
            inspect: 'inspect',
            destroy: 'destroy',
          },
        },
        credentialPurposes: [{ purpose: { consumer: contribution, purpose: 'cloud-account' }, options: [] }],
      };
      const { MachineProvisionersListResultV1Schema } =
        await import('@happier-dev/protocol/plugins/contributions/machineProvisioners');
      MachineProvisionersListResultV1Schema.parse({
        controller: { machineId: 'controller', installationId: 'installation' },
        provisioners: [provisioner],
      });
      for (const [actionId, result] of [
        ['machines.provisioners.list', { controller: { machineId: 'controller', installationId: 'installation' }, provisioners: [provisioner] }],
        [
          'machines.provisioners.check',
          caveat
            ? { available: true, code: 'home_not_guest_reachable', status: { key: 'native.home', fallback: 'This Home only offers a connection on the controller.' } }
            : nativeStatus ? { available: true, code: 'native_cache_enabled', status: { key: 'native.cache', fallback: 'Image cache enabled' } }
            : {
              available: false,
              code: 'license_required',
              status: { key: 'native.license', fallback: 'License required' },
            },
        ],
      ] as const) {
        await answerControllerAction(serverId, `/v1/actions/${actionId}`, {
          select: (value) => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
            return {
              body: {
                v: 1,
                actionId,
                requestId: request.requestId,
                execution: credentialFailure && actionId === 'machines.provisioners.check'
                  ? { ok: false, errorCode: 'credential_unavailable', error: 'credential_unavailable' }
                  : checkFailure && actionId === 'machines.provisioners.check'
                    ? { ok: false, errorCode: 'controller_unavailable', error: 'controller_unavailable' }
                    : { ok: true, result },
              },
            };
          },
        });
      }
      const onSelectProvisioner = vi.fn();
      const { MachineProvisionerPicker } =
        await import('./MachineProvisionerPicker');
      const { t } = await import('@/text');
      const { buildQualifiedPluginContributionKey } =
        await import('@happier-dev/protocol/plugins/contribution-identity');
      const screen = await renderPicker(
        <MachineProvisionerPicker
          serverId={serverId}
          onSelectProvisioner={onSelectProvisioner}
        />,
      );
      const row = `managed-picker.provisioners.${location === 'local' ? 'local' : 'cloud'}.${buildQualifiedPluginContributionKey(contribution)}`;
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId(`${row}.action`) ??
            screen.findByTestId(row) ??
            screen.findByTestId('managed-picker.unavailable'),
        ).not.toBeNull(),
      );
      if (checkFailure) {
        // ecbff42f759 (UISYS-ONEOFF-E-FIXES-1208): a single failed check says its cause
        // and offers Retry on its own tile, without a duplicate page-wide failure.
        await waitForHomeGovernance(() => {
          const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
          expect(cards[0]?.action.kind).toBe('retry');
        });
        const unreadable = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
        expect(unreadable[0].status.label).not.toBe('');
        expect(unreadable[0].action.label).toBe(t('common.retry'));
        expect(unreadable[0].action.disabled).not.toBe(true);
        const { describeManagedProvisionerFailure } = await import('./useManagedProvisionerPresentation');
        expect(unreadable[0].hint).toBe(describeManagedProvisionerFailure('controller_unavailable'));
        expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
        expect(onSelectProvisioner).not.toHaveBeenCalled();
        await act(async () => screen.pressByTestId(`${row}.action`));
        expect(onSelectProvisioner).not.toHaveBeenCalled();
        await screen.unmount();
        return;
      }
      if (caveat) {
        // The Home's caveat is the page's one line; the card only asks for setup and is no longer ready.
        // It says the outcome in the app's words (never the daemon's "controller"/"endpoint" sentence) and names the fix.
        await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.caveat')).not.toBeNull());
        expect(screen.getTextContent().split(t('managedMachines.add.homeUnreachable')).length - 1).toBe(1);
        expect(screen.getTextContent()).not.toContain('This Home only offers a connection on the controller.');
        const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
        expect(cards[0].status).toEqual({ tone: 'attention', label: t('managedMachines.add.status.needsSetup') });
        expect(cards[0].action.kind).toBe('repair');
        routerPush.mockClear();
        await act(async () => cards[0].action.onPress());
        expect(routerPush).toHaveBeenCalledWith(`/settings/home/${serverId}/reach`);
        routerPush.mockClear();
        await act(async () => screen.pressByTestId('managed-picker.caveat-action'));
        expect(routerPush).toHaveBeenCalledWith(`/settings/home/${serverId}/reach`);
        await screen.unmount();
        return;
      }
      if (nativeStatus) {
        await waitForHomeGovernance(() => {
          const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
          expect(cards[0].status.tone).not.toBe('none');
        });
        const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
        // A ready card says Ready; the provider's own note adds nothing the floor needs.
        expect(cards[0].status).toEqual({ tone: 'ready', label: t('managedMachines.add.status.ready') });
        expect(cards[0].hint).toBeUndefined();
        expect(screen.findByTestId('managed-picker.caveat')).toBeNull();
        await screen.pressByTestIdAsync(screen.findByTestId(`${row}.action`) ? `${row}.action` : row);
        expect(onSelectProvisioner).toHaveBeenCalledWith(expect.objectContaining({ provisioner: buildQualifiedPluginContributionKey(contribution) }));
        expect(harness.requests.some(request => request.path.includes('machines.managed.acquire'))).toBe(false);
        await screen.unmount();
        return;
      }
      await waitForHomeGovernance(() => {
        const cards = screen.tree
          .findAll((node) => Array.isArray(node.props.cards))
          .flatMap((node) => node.props.cards);
        if (credentialFailure && screen.findByTestId('managed-picker.unavailable')) return;
        expect(cards).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              description: 'A custom native guest.',
              ...(credentialFailure ? {} : { hint: 'License required' }),
              status: expect.objectContaining({
                label:
                  // Unknown billing is not a state: the slot says the next step only.
                  credentialFailure ? t('managedMachines.add.status.noAccount') : t('managedMachines.add.status.needsSetup'),
              }),
            }),
          ]),
        );
      });
      if (credentialFailure) {
        const cards = screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
        expect(cards[0].status.label).toBe(t('managedMachines.add.status.noAccount'));
        // An optional service nobody connected yet does not need the person: no amber dot (lab m-add).
        expect(cards[0].status.tone).toBe('none');
        expect(cards[0].action.label).toBe(t(optionalCredential ? 'managedMachines.add.action.choose' : 'managedMachines.add.action.connect'));
      }
      expect(screen.findByTestId('managed-picker.unavailable')?.props.diagnosticCode).toBeUndefined();
      await act(async () =>
        screen.pressByTestId(
          screen.findByTestId(`${row}.action`) ? `${row}.action` : row,
        ),
      );
      expect(onSelectProvisioner).toHaveBeenCalledWith({
        serverId,
        provisioner: buildQualifiedPluginContributionKey(contribution),
        controller: { machineId: 'controller', installationId: 'installation' },
        ...(credentialFailure && !optionalCredential ? { connectPurpose: 'cloud-account' } : {}),
      });
      expect(
        harness.requests.some((request) =>
          request.path.includes('machines.managed.acquire'),
        ),
      ).toBe(false);
      await screen.unmount();
    },
  );
  /** One Home whose catalog answers with two provisioners; `hold` decides which later reads stay pending. */
  async function arrangeCatalog(hold: Readonly<{
    list?: (read: number, machineId: string) => boolean;
    check?: (read: number, localId: string) => boolean;
    /** Declared `[localId, title, kindTitle, location?, acquire target?]` per provisioner; defaults to Alpha and Beta local VMs. */
    declared?: readonly (readonly [string, string, string, ('local' | 'cloud')?, ('account' | 'daemon')?])[];
    /** A Home of its own, so no earlier controller choice carries over. */
    home?: string;
  }>) {
    const serverId = await harness.addHome({
      name: 'Build', serverUrl: `https://${hold.home ?? 'build'}.example`, serverIdentityId: `srv_${hold.home ?? 'build'}`, accountId: 'owner', currentAccount: true,
    });
    const descriptor = (localId: string, title: string, kind = 'VM', location: 'local' | 'cloud' = 'local', acquire: 'account' | 'daemon' = 'daemon') => ({
      contribution: { pluginId: 'custom.compute', localId }, occurrenceId: `occurrence-${localId}`, credentialPurposes: [],
      acquireExecutionTarget: acquire,
      descriptor: {
        id: localId, title, icon: 'server', resourceKind: 'native-compute-vm', schemaVersion: 1,
        kindTitle: { key: `${localId}.kind`, fallback: kind }, description: { key: `${localId}.description`, fallback: `${title} guest.` },
        launchSchema: { type: 'object', properties: {}, additionalProperties: false },
        resourceSchema: { type: 'object', properties: {}, additionalProperties: false },
        // These Account-created fixture guests support calls from the browser itself.
        ...(acquire === 'account' ? { browserReachable: true } : {}),
        platforms: ['linux'], prerequisites: [], billing: { location, stoppedBilling: 'not-billed' },
        sessionPlacement: { kind: location === 'local' ? 'controller-local' : 'remote' },
        retention: { supportedIntents: ['delete'] },
        actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
      },
    });
    const provisioners = (hold.declared ?? [['alpha', 'Alpha', 'VM'], ['beta', 'Beta', 'VM']] as const)
      .map(([localId, title, kind, location, acquire]) => descriptor(localId, title, kind, location, acquire));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, ['controller', 'other'].map(id =>
      createControllerMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now(), kind: 'persistent' })));
    const reads = { list: 0, check: new Map<string, number>() };
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const reply = (actionId: string, requestId: string | undefined, execution: unknown) => ({ body: { v: 1, actionId, requestId, execution } });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', {
      select: async (value) => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        const controller = (request.input as { controller: { machineId: string; installationId: string } }).controller;
        reads.list += 1;
        if (hold.list?.(reads.list, controller.machineId)) await gate;
        return reply('machines.provisioners.list', request.requestId, { ok: true, result: { controller, provisioners } });
      },
    });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', {
      select: async (value) => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        const execution = await checkExecution(request.input, async ({ localId }) => {
          const read = (reads.check.get(localId) ?? 0) + 1;
          reads.check.set(localId, read);
          if (hold.check?.(read, localId)) await gate;
          return localId === 'alpha'
            ? { ok: true, result: { available: false, code: 'license_required', status: { key: 'alpha.license', fallback: 'License required' } } }
            : localId === 'beta' ? { ok: false, errorCode: 'controller_unavailable', error: 'controller_unavailable' }
            : { ok: true, result: { available: true } };
        });
        return reply('machines.provisioners.check', request.requestId, execution);
      },
    });
    await publishNoAccountProvisioners(serverId);
    return { serverId, reads, release, provisioners };
  }

  it.each(['ready', 'unavailable'] as const)('checks computer offers while the Account host is pending, then %s', async hostResult => {
    const home = `mixed-offers-${hostResult}`;
    const { serverId, provisioners } = await arrangeCatalog({
      home, declared: [['local', 'Local VM', 'VM'], ['account', 'Cloud server', 'Server', 'cloud', 'account']],
    });
    const [local, account] = provisioners;
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    // This Account recipe needs the host answer to decide placement. A browser places it on the computer.
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [
      local, { ...account, descriptor: { ...account!.descriptor, browserReachable: false } },
    ] });
    await answerExternalActionAccountForHome(harness, serverId, { ...controller, tokenEpoch: 0,
      requesterInvocation: 'optional', actionId: 'machines.provisioners.list', execute: () => list });
    const checked: string[] = [];
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', {
      select: async value => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        const execution = await checkExecution(request.input, contribution => {
          checked.push(contribution.localId);
          return { ok: true, result: contribution.localId === 'local' ? { available: false, prerequisites: [{
            requirement: { kind: 'systemTool', id: 'vm-tool' }, status: 'unavailable',
            repairAction: { action: { pluginId: 'custom.compute', localId: 'install' }, input: {} },
          }] } : { available: true } };
        });
        return { body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId, execution } };
      },
    });
    const host = createDeferred<'browser'>();
    runtimeHost.deferred.mockImplementation(input => input === `https://${home}.example` ? host.promise : undefined);
    onTestFinished(() => { runtimeHost.deferred.mockReset(); host.resolve('browser'); });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { t } = await import('@/text');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} controller={controller} />);
    const card = (id: string) => screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]
      ?.props.cards.find((candidate: { id: string }) => candidate.id === `custom.compute/${id}`);
    const repair = { readiness: 'needsInstall', action: { kind: 'repair', disabled: false } };
    try {
      await waitForHomeGovernance(() => expect(card('account')).toMatchObject({ checking: true, action: { disabled: true } }));
      await waitForHomeGovernance(() => expect(card('local')).toMatchObject(repair));
      expect(checked).toEqual(['local']);
      expect(card('account')).toMatchObject({ checking: true, action: { disabled: true } });

      await act(async () => {
        if (hostResult === 'ready') host.resolve('browser');
        else host.reject(new Error('Host detection failed'));
      });
      await waitForHomeGovernance(() => expect(card('account')).toMatchObject(hostResult === 'ready'
        ? { readiness: 'ready', action: { kind: 'choose' } }
        : { readiness: 'unavailable', status: { label: t('managedMachines.add.status.unavailable') }, action: { kind: 'retry' } }));
      expect(card('account').checking).toBeUndefined();
      expect(card('local')).toMatchObject(repair);
      expect(checked).toEqual(hostResult === 'ready' ? ['local', 'account'] : ['local']);
      expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('keeps the attachment accounts loading until the catalog settles and never shows a retained controller id', async () => {
    const home = 'attachment-controller-label';
    const { serverId, provisioners } = await arrangeCatalog({ home });
    const controller = createControllerMachineFixture({ id: 'controller', installationId: 'controller-installation',
      activeAt: Date.now(), kind: 'persistent' });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [controller]);
    const offer = provisioners[0]!;
    const { PLUGIN_MANIFEST: coder } = await import('../../../../../../../packages/plugins/machine-coder/src/manifest');
    const attachment = coder.contributes.machineProvisioners?.[0];
    if (!attachment) throw new Error('Expected the Coder provisioner contribution');
    const catalog = createDeferred<void>();
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', {
      select: async value => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        await catalog.promise;
        return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
          execution: { ok: true, result: { controller: { machineId: controller.id, installationId: controller.installationId },
            provisioners: [{ ...offer, credentialPurposes: [{ purpose: { consumer: offer.contribution, purpose: 'native-session' },
              options: [{ label: 'Saved workspace account', value: { service: offer.contribution, accountId: 'workspace-account' } }] }],
              descriptor: { ...attachment, id: offer.contribution.localId } }] } } } };
      },
    });
    const { getMachineDisplayName } = await import('@/utils/sessions/machineDisplayNames');
    const { t } = await import('@/text');
    const { useAttachableRemoteWorkspaces } = await import('./useAttachableRemoteWorkspaces');
    const hook = await renderHook(() => useAttachableRemoteWorkspaces({ serverId, open: true }));
    try {
      expect(hook.getCurrent()).toEqual({ kind: 'loading' });
      await act(async () => catalog.resolve());
      await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ kind: 'choose_account',
        accounts: [{ title: 'Saved workspace account', controller: { name: getMachineDisplayName(controller) } }] }));
      await act(async () => publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []));
      await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ kind: 'choose_account',
        accounts: [{ title: 'Saved workspace account', controller: { name: t('machine.unlistedMachine') } }] }));
    } finally { catalog.resolve(); await hook.unmount(); }
  });

  it('keeps Account creation offers when the selected controller catalog fails', async () => {
    const { serverId } = await arrangeCatalog({ home: 'failed-controller-account-offers' });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    // An omitted intent retains the disabled answer installed by arrangeCatalog.
    clearPluginAccountAvailabilityProjection();
    replacePluginAccountAvailabilityProjection({
      scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
      snapshot: { availabilityCursor: 2, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
    });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
        execution: { ok: false, errorCode: 'controller_unavailable', error: 'controller_unavailable' } }) };
    } });
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const hook = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
    try {
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().reading).toBe(false);
        expect(hook.getCurrent().error).toBe('controller_unavailable');
        expect(hook.getCurrent().provisioners.some(row => row.contribution.pluginId === 'happier.machine.vercel')).toBe(true);
        expect(hook.getCurrent().current).toBe(false);
        const accountOffer = hook.getCurrent().provisioners.find(row => row.contribution.pluginId === 'happier.machine.vercel')!;
        expect(hook.getCurrent().isCurrentFor(buildQualifiedPluginContributionKey(accountOffer.contribution))).toBe(true);
        expect(hook.getCurrent().isCurrentFor('custom.compute/alpha')).toBe(false);
      });
    } finally { await hook.unmount(); }
  });

  it('keeps the controller catalog failure on its one page line, not as a Retry on every card', async () => {
    const { serverId } = await arrangeCatalog({ home: 'failed-controller-card-actions' });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    clearPluginAccountAvailabilityProjection();
    replacePluginAccountAvailabilityProjection({
      scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
      snapshot: { availabilityCursor: 2, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
    });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
        execution: { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } }) };
    } });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    const cards = () => [...new Map(screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { id: string; action: { kind: string } }[]).map(card => [card.id, card])).values()];
    try {
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('managed-picker.unavailable-action')).not.toBeNull();
        expect(cards().some(card => card.id.startsWith('happier.machine.vercel/'))).toBe(true);
      });
      // The Account offer answered for itself: the controller's failure is said once, by the page line and its Retry.
      const accountOffer = cards().find(card => card.id.startsWith('happier.machine.vercel/'))!;
      expect(accountOffer.action.kind).not.toBe('retry');
    } finally { await screen.unmount(); }
  });

  it('recovers a cold controller catalog when Account availability arrives without Retry', async () => {
    const { serverId, reads } = await arrangeCatalog({});
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } =
      await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    clearPluginAccountAvailabilityProjection();
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const hook = await renderHook(({ contributionKey }: { contributionKey?: string }) =>
      useManagedProvisioners(serverId, undefined, controller, { contributionKey }), { initialProps: {} });
    try {
      // Account availability that has not loaded yet is readiness, not a failure: the catalog keeps loading.
      await waitForHomeGovernance(() => expect(reads.list).toBeGreaterThan(0));
      await flushHookEffects();
      expect(hook.getCurrent().error).toBeNull();
      const publish = () => replacePluginAccountAvailabilityProjection({
        scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
        snapshot: { availabilityCursor: 1, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
      });
      await act(async () => publish());
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().error).toBeNull();
        expect(hook.getCurrent().current).toBe(true);
        expect(hook.getCurrent().provisioners.some(row => row.contribution.pluginId === 'happier.machine.vercel')).toBe(true);
      });
      const settledReads = reads.list;
      await act(async () => { for (let index = 0; index < 3; index++) publish(); });
      await flushHookEffects();
      expect(reads.list).toBe(settledReads);
      await hook.rerender({ contributionKey: 'custom.compute/alpha' });
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().reading).toBe(false);
        expect(hook.getCurrent().current).toBe(true);
      });
      const selectedReads = reads.list;
      const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
      const pluginId = 'happier.machine.vercel';
      await act(async () => replacePluginAccountAvailabilityProjection({
        scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
        snapshot: { availabilityCursor: 2, inventoryComplete: false, materializations: [], snapshots: [], intentReads: [{ pluginId,
          response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 2, hostingCapability: { enabled: false },
            intent: { pluginId, desiredVersion: null, enabled: false, offlineUiHosting: 'disabled', writableCollections: [], revision: 'disabled' },
            release: null, packageAssets: [], uiArtifacts: [] }) }] },
      }));
      await flushHookEffects();
      expect(reads.list).toBe(selectedReads);
    } finally { await hook.unmount(); }
  });

  it.each([false, true])('updates settled Account offers while open (controller=%s)', async (withController) => {
    const { serverId, reads } = await arrangeCatalog({ home: 'live-account-offers' });
    const otherHome = await harness.addHome({ name: 'Other', serverUrl: 'https://other-live-offers.example',
      serverIdentityId: 'srv_other_live_offers', accountId: 'owner', currentAccount: true, active: false });
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const publishOffers = (home: string) => replacePluginAccountAvailabilityProjection({
      scope: { serverId: resolveServerProfileScopeIdForIdentifier(home), accountId: 'owner' },
      snapshot: { availabilityCursor: 2, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
    });
    const controller = withController ? { machineId: 'controller', installationId: 'controller-installation' } : undefined;
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const hook = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
    const hasVercel = () => hook.getCurrent().provisioners.some(row => row.contribution.pluginId === 'happier.machine.vercel');
    try {
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().current).toBe(true);
        expect(hasVercel()).toBe(false);
      });
      await act(async () => publishOffers(otherHome));
      await flushHookEffects();
      expect(hasVercel()).toBe(false);
      expect(reads.list).toBe(withController ? 1 : 0);

      await act(async () => publishOffers(serverId));
      await waitForHomeGovernance(() => expect(hasVercel()).toBe(true));
      await act(async () => publishNoAccountProvisioners(serverId, 'owner', 3));
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().current).toBe(true);
        expect(hasVercel()).toBe(false);
      });
      expect(reads.list).toBe(withController ? 1 : 0);
    } finally { await hook.unmount(); }
  });

  it('keeps a Machine-less Account catalog loading until Account availability arrives, never reporting it as a failure', async () => {
    const { serverId } = await arrangeCatalog({ home: 'not-loaded' });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } =
      await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    clearPluginAccountAvailabilityProjection();
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const hook = await renderHook(() => useManagedProvisioners(serverId));
    try {
      await flushHookEffects();
      await flushHookEffects();
      expect(hook.getCurrent().error).toBeNull();
      expect(hook.getCurrent().loading).toBe(true);
      await act(async () => replacePluginAccountAvailabilityProjection({
        scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' },
        snapshot: { availabilityCursor: 1, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
      }));
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().loading).toBe(false);
        expect(hook.getCurrent().error).toBeNull();
        expect(hook.getCurrent().provisioners.some(row => row.contribution.pluginId === 'happier.machine.vercel')).toBe(true);
      });
    } finally { await hook.unmount(); }
  });

  it('puts "Managed from" on the section of offers a Machine runs, and shows none for Account-placed offers', async () => {
    const { serverId } = await arrangeCatalog({ declared: [['alpha', 'Alpha', 'VM', 'local', 'daemon'], ['gamma', 'Gamma', 'Server', 'cloud', 'account']] });
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    // The section that carries the "Managed from" chip, read from the composed page (its header action).
    const sectionAction = (screen: Awaited<ReturnType<typeof renderPicker>>, title: string) =>
      screen.tree.findAll(node => node.props.title === title && 'action' in node.props)[0]?.props.action;
    const onSelect = vi.fn();
    const online = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={onSelect} />);
    try {
      await waitForHomeGovernance(() => expect(online.findByTestId('managed-picker.provisioners.local.custom.compute/alpha.action'), online.getTextContent()).not.toBeNull());
      // The computer that runs Alpha is chosen on Alpha's section; the Account creates Gamma, whose section names none.
      expect(sectionAction(online, t('managedMachines.add.onThisComputer'))).toBeTruthy();
      expect(sectionAction(online, t('managedMachines.add.cloudTitle'))).toBeUndefined();
      expect(online.tree.findAll(node => node.props.title === t('managedMachines.config.managedFrom'))).toHaveLength(0);
      expect(online.findByTestId('managed-picker.provisioners.local.collapsed')).toBeNull();
      // Alpha is checked on the computer; the Account creates Gamma, so the computer is never asked about it.
      const checks = (localId: string) => harness.requestsFor('/v1/actions/machines.provisioners.check')
        .filter(request => JSON.stringify(request).includes(`"localId":"${localId}"`));
      await waitForHomeGovernance(() => expect(checks('alpha')).not.toHaveLength(0));
      expect(checks('gamma')).toEqual([]);
      await act(async () => online.pressByTestId('managed-picker.provisioners.local.custom.compute/alpha.action'));
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ provisioner: 'custom.compute/alpha', controller: expect.anything() }));
    } finally { await online.unmount(); }

    // Only Account-created offers: no Machine runs anything here, so the page asks for none.
    const accountOnly = await arrangeCatalog({ home: 'cloud-only', declared: [['gamma', 'Gamma', 'Server', 'cloud', 'account']] });
    const cloud = await renderPicker(<MachineProvisionerPicker serverId={accountOnly.serverId} onSelectProvisioner={vi.fn()} />);
    try {
      await waitForHomeGovernance(() => expect(cloud.tree.findAll(node => node.props.title === t('managedMachines.add.cloudTitle')).length).toBeGreaterThan(0));
      expect(sectionAction(cloud, t('managedMachines.add.cloudTitle'))).toBeUndefined();
      expect(cloud.findByTestId('managed-picker.controller.chip')).toBeNull();
      expect(cloud.getTextContent()).not.toContain(t('managedMachines.config.managedFrom'));
    } finally { await cloud.unmount(); }
  });
  it('folds computer-run VMs into one row that adds a computer to the picker Home, without checking them', async () => {
    const { lima } = await installBundledMachinePlugins();
    await harness.addHome({ name: 'Active Home', serverUrl: 'https://active.example.test',
      serverIdentityId: 'srv_fold_active', accountId: 'active-owner', currentAccount: true });
    // The picker Home differs from the active Home.
    const serverId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://cloud-fold.example.test',
      serverIdentityId: 'srv_cloud_fold', accountId: 'fold-owner', currentAccount: true, active: false });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'fold-owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId, accountId: 'fold-owner' }, []);
    runtimeHost.current = 'native';
    onTestFinished(() => { runtimeHost.current = null; });
    const pushAddRoute = vi.fn();
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(
      <DestinationInstanceHost tabId="picker-home" ref={{ kind: 'settings', params: { pageId: 'machines/add' } }}
        pathname="/settings/machines/add" focused visible
        navigation={{ push: pushAddRoute, replace: vi.fn(), back: vi.fn() }}>
        <MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />
      </DestinationInstanceHost>,
    );
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.provisioners.local.collapsed'), screen.getTextContent()).not.toBeNull());
      const cards = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners')[0]?.props.cards as { title: string; location: string }[];
      // The Account creates the cloud machine without a computer; the computer-run VM is not a card of its own.
      expect(cards.some(card => card.location === 'cloud')).toBe(true);
      expect(cards.some(card => card.location === 'local')).toBe(false);
      expect(screen.findByTestId('managed-picker.controller.chip')).toBeNull();
      await act(async () => screen.pressByTestId('managed-picker.provisioners.local.collapsed.action'));
      expect(pushAddRoute).toHaveBeenCalledWith(`/settings/machines/add?path=thisComputer&serverId=${encodeURIComponent(serverId)}`);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.check')
        .filter(request => JSON.stringify(request).includes(lima.id))).toHaveLength(0);
    } finally { await screen.unmount(); }
  });

  it('says the folded computer-run kinds wait for an added computer to come online, without offering to add one (F29)', async () => {
    await installBundledMachinePlugins();
    const serverId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://cloud-fold-offline.example.test',
      serverIdentityId: 'srv_cloud_fold_offline', accountId: 'fold-offline-owner', currentAccount: true });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'fold-offline-owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await publishMachineInventoryForTest({ serverId, accountId: 'fold-offline-owner' }, [
      createControllerMachineFixture({ id: 'desk', installationId: 'desk-installation', active: false, activeAt: 0 }),
    ]);
    runtimeHost.current = 'native';
    onTestFinished(() => { runtimeHost.current = null; });
    const addComputer = vi.fn();
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} onSetUpThisComputer={addComputer} />);
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.provisioners.local.collapsed'), screen.getTextContent()).not.toBeNull());
      const row = screen.tree.findAll(node => node.props.testID === 'managed-picker.provisioners.local.collapsed' && typeof node.props.subtitle === 'string')[0];
      const names = String(row?.props.subtitle).split(' run on ')[0]!;
      expect(row?.props.subtitle).toBe(t('managedMachines.add.localCollapsedOfflineBody', { names }));
      expect(screen.getTextContent()).not.toContain(t('managedMachines.add.action.addComputer'));
      expect(screen.findByTestId('managed-picker.provisioners.local.collapsed.action')).toBeNull();
      expect(addComputer).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
  });

  it('offers a Machine-run Account card the same short Choose as a ready one, never the Machine prompt as its status and button', async () => {
    await installBundledMachinePlugins();
    const serverId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://machine-less.example.test',
      serverIdentityId: 'srv_machine_less', accountId: 'owner', currentAccount: true });
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    const features = FeaturesResponseSchema.parse(await (await harness.request('https://machine-less.example.test/v1/features')).json());
    features.capabilities.guestCli = { source: 'home-payload', line: '0.3', channel: 'stable' };
    harness.answer(serverId, '/v1/features', { body: features });
    const { CONTRIBUTION: contribution } = await import('../../../../../../../packages/plugins/machine-vercel/src/machine/schemas');
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []);
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    try {
      const key = buildQualifiedPluginContributionKey(contribution);
      await waitForHomeGovernance(() => expect(screen.tree.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.endsWith(`.${key}.action`))).not.toHaveLength(0));
      const action = screen.tree.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(`.${key}.action`))[0]!;
      // Its configurator asks for the Machine; the card says nothing it cannot act on and its button stays one word.
      expect(action.props.title).toBe(t('managedMachines.add.action.choose'));
      expect(screen.getTextContent()).not.toContain(t('managedMachines.add.chooseController'));
    } finally { await screen.unmount(); }
  });
  it('tells two provisioners of one product apart by their declared kind and says a pending check in a word', async () => {
    const { serverId, release } = await arrangeCatalog({
      declared: [['alpha', 'Cua', 'sandbox'], ['beta', 'Cua', 'space']],
      check: () => true,
    });
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    const cards = () => [...new Map(screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { id: string; title: string; status: { label: string } }[])
      .map(card => [card.id, card])).values()];
    try {
      await waitForHomeGovernance(() => {
        // Two provisioners of one product read as one phrase each; the group says what they share.
        expect(cards().map(card => card.title)).toEqual(['Cua sandbox', 'Cua space']);
      });
      // The catalog's own line owns "Checking available provisioners"; a card still waiting says only that it is checking.
      expect(cards().map(card => card.status.label)).toEqual([t('managedMachines.add.status.checking'), t('managedMachines.add.status.checking')]);
    } finally {
      release();
    }
    await screen.unmount();
  });

  it('keeps admitted provisioner cards and their answers from the first remount frame', async () => {
    const { serverId, release } = await arrangeCatalog({ home: 'retained-create', list: read => read > 1, check: read => read > 1 });
    const { storage } = await import('@/sync/domains/state/storage');
    const { setActiveServerId, getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
    const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const previous = storage.getState();
    await setActiveServerId(serverId);
    storage.getState().activateProfileScope({ serverId, accountId: 'owner' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const first = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    await waitForHomeGovernance(() => expect(first.getTextContent()).toContain('License required'));
    await first.unmount();
    const frames: string[][] = [];
    const resumed = await renderHook(() => {
      const catalog = useManagedProvisioners(serverId, undefined, { machineId: 'controller', installationId: 'controller-installation' });
      frames.push(catalog.provisioners.map(item => item.descriptor.title as string));
      return catalog;
    });
    try {
      expect(frames[0]).toEqual(['Alpha', 'Beta']);
      const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
      try { expect(screen.getTextContent()).toContain('License required'); }
      finally { await screen.unmount(); }
      retireActiveServerAccountScopeLifetime();
      await resumed.rerender();
      expect(resumed.getCurrent().provisioners).toEqual([]);
      await resumed.unmount();
      const nextLifetime = await renderHook(() => useManagedProvisioners(serverId, undefined,
        { machineId: 'controller', installationId: 'controller-installation' }));
      try { expect(nextLifetime.getCurrent().provisioners).toEqual([]); }
      finally { await nextLifetime.unmount(); }
    } finally {
      release(); await resumed.unmount();
      publishAppliedActiveServerRuntimeAvailability(false);
      storage.setState(previous);
    }
  });

  it.each(['page', 'flow'] as const)('keeps one kind\'s failed check on its own tile and retries only that check in the %s', async (presentation) => {
    const homeId = 'srv_provisioner_check_failure';
    const serverId = await harness.addHome({ name: 'Provider check', serverUrl: 'https://provider-check.example.test',
      serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const controller = { machineId: 'controller', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createControllerMachineFixture({
      id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent',
    })]);
    await publishNoAccountProvisioners(serverId);
    const { PLUGIN_MANIFEST: coder } = await import('../../../../../../../packages/plugins/machine-coder/src/manifest');
    const { PLUGIN_MANIFEST: ssh } = await import('../../../../../../../packages/plugins/machine-ssh/src/manifest');
    const descriptor = coder.contributes.machineProvisioners![0]!;
    const sshDescriptor = ssh.contributes.machineProvisioners![0]!;
    const sshProvider = { pluginId: ssh.id, localId: sshDescriptor.id };
    const provider = { pluginId: coder.id, localId: descriptor.id };
    const sibling = { ...provider, localId: 'sibling-host' };
    const siblingOffer = 'A healthy sibling offers access to another existing host.';
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [{
      contribution: provider, occurrenceId: 'provider-installation', acquireExecutionTarget: 'daemon',
      descriptor, credentialPurposes: [],
    }, {
      contribution: sibling, occurrenceId: 'provider-sibling-installation', acquireExecutionTarget: 'daemon',
      descriptor: { ...descriptor, id: sibling.localId, title: 'Sibling host', description: siblingOffer }, credentialPurposes: [],
    }, {
      contribution: sshProvider, occurrenceId: 'ssh-installation', acquireExecutionTarget: 'daemon',
      descriptor: sshDescriptor, credentialPurposes: [],
    }] });
    await answerExternalActionAccountForHome(harness, serverId, { ...controller,
      actionId: 'machines.provisioners.list', tokenEpoch: 0, requesterInvocation: 'optional', execute: () => list });
    let failed = true;
    await answerExternalActionAccountForHome(harness, serverId, { ...controller,
      actionId: 'machines.provisioners.check', tokenEpoch: 0, requesterInvocation: 'optional',
      execute: input => {
        const request = ManagedMachineActionInputSchemasV1['machines.provisioners.check'].parse(input);
        const refuses = (contribution: Parameters<typeof buildQualifiedPluginContributionKey>[0]) =>
          failed && buildQualifiedPluginContributionKey(contribution) === buildQualifiedPluginContributionKey(provider);
        if ('contributions' in request) {
          return { checks: request.contributions.map(contribution => refuses(contribution)
            ? { ok: false, errorCode: 'action_failed', error: 'action_failed' }
            : { ok: true, result: { available: true } }) };
        }
        return refuses(request.contribution)
          ? { ok: false, errorCode: 'action_failed', error: 'action_failed' }
          : { available: true };
      },
      failure: result => result && typeof result === 'object' && 'errorCode' in result
        ? { errorCode: 'action_failed', error: 'action_failed' } : null });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const flow = presentation === 'flow' ? { setFooter: vi.fn(), onLeave: vi.fn() } : undefined;
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} controller={controller} flow={flow} />);
    const id = buildQualifiedPluginContributionKey(provider);
    const cards = () => screen.tree.findAll(node => Array.isArray(node.props.cards)).flatMap(node => node.props.cards);
    const card = () => cards().find(card => card.id === id);
    try {
      await waitForHomeGovernance(() => expect(card()?.action.kind).toBe('retry'));
      expect(card()?.hint).toBeTruthy();
      expect(cards().some(card => card.id === buildQualifiedPluginContributionKey(sshProvider))).toBe(false);
      if (flow) {
        const { managedProvisionerCardBody } = await import('./managedMachineDisplay');
        const failedCard = card()!;
        const reason = managedProvisionerCardBody({ description: '', hint: failedCard.hint });
        const reasonText = screen.findByTestId(`managed-picker.provisioners.${id}.retry.reason`);
        expect(reasonText?.props.children).toBe(reason);
        expect(reasonText?.props.numberOfLines).toBeUndefined();
        expect(screen.tree.root.findAll(node => typeof node.type === 'string'
          && node.props.children === siblingOffer)
          .some(node => node.props.numberOfLines === 2)).toBe(true);
      }
      expect(screen.findByTestId('managed-picker.unavailable') !== null).toBe(false);
      const catalogReads = harness.requests.filter(request => request.path.includes('machines.provisioners.list')).length;
      failed = false;
      if (flow) await screen.pressByTestIdAsync(`managed-picker.provisioners.${id}.retry`);
      else await act(async () => card()?.action.onPress());
      await waitForHomeGovernance(() => expect(card()?.action.kind).toBe('choose'));
      // Retry asked that kind again; the catalog and the other kinds' answers stand.
      expect(harness.requests.filter(request => request.path.includes('machines.provisioners.list')).length).toBe(catalogReads);
    } finally { await screen.unmount(); }
  });

  it.each(['list', 'check'] as const)('settles one-off rows when the Home refuses %s on a Use-only computer', async (read) => {
    const { serverId, provisioners } = await arrangeCatalog({
      home: `one-off-manage-${read}`,
      declared: [['gamma', 'Gamma', 'VM'], ['delta', 'Delta', 'Server', 'cloud', 'daemon']],
    });
    const first = { machineId: 'controller', installationId: 'controller-installation' };
    const shared = { machineId: 'other', installationId: 'other-installation' };
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    const hasAlternative = read === 'check';
    const sharedName = 'Shared computer';
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { projectExternalActionHttpError } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { MACHINE_MANAGE_REQUIRED } = await import('@happier-dev/protocol/machines/machineAccessV1');
    const { t } = await import('@/text');
    const onSelect = vi.fn();
    const footers: React.ReactNode[] = [];
    const flow = { chosen: 'custom.compute/gamma', onLeave: vi.fn(),
      setFooter: (footer: React.ReactNode | null) => { if (footer) footers.push(footer); } };
    const onSelectController = vi.fn();
    const picker = (controller: typeof first) =>
      <MachineProvisionerPicker serverId={serverId} flow={flow} onSelectProvisioner={onSelect}
        draftControllerSelection={{ choice: { scope, controller }, select: onSelectController }} />;
    const pendingList = createDeferred<void>();
    const screen = await renderPicker(picker(first));
    const localTile = 'managed-picker.provisioners.local.custom.compute/gamma';
    const cloudTile = 'managed-picker.provisioners.cloud.custom.compute/delta';
    const continueId = 'managed-picker.flow.continue';
    const footerEnabled = () => {
      const footer = footers.at(-1);
      return React.isValidElement<{ children: React.ReactElement<{ disabled: boolean }> }>(footer) && !footer.props.children.props.disabled;
    };
    try {
      await waitForHomeGovernance(() => expect(footerEnabled()).toBe(true));
      const sharedMachine = createControllerMachineFixture({ id: shared.machineId, installationId: shared.installationId,
        activeAt: Date.now(), kind: 'persistent',
        metadata: { ...createControllerMachineFixture().metadata!, displayName: sharedName } });
      await publishMachineInventoryForTest({ serverId, accountId: scope.accountId }, hasAlternative
        ? [createControllerMachineFixture({ id: first.machineId, installationId: first.installationId, activeAt: Date.now(), kind: 'persistent' }), sharedMachine]
        : [sharedMachine]);
      const foreign = { ...shared, tokenEpoch: 0, requesterInvocation: 'optional' as const,
        custodian: { accountId: 'another-owner', displayName: 'Another owner' }, sharedMachineRole: 'use' as const,
        accessClass: 'full' as const, machine: sharedMachine };
      await answerExternalActionAccountForHome(harness, serverId, { ...foreign,
        actionId: 'machines.provisioners.list', execute: () => ({ controller: shared, provisioners }) });
      await answerExternalActionAccountForHome(harness, serverId, { ...foreign,
        actionId: 'machines.provisioners.check', execute: input => checkExecution(input, () => ({ ok: true, result: { available: true } })) });
      const refusal = projectExternalActionHttpError('credential_scope_denied', undefined, undefined, undefined, undefined, undefined,
        { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: MACHINE_MANAGE_REQUIRED });
      const authorizationPath = `/v1/actions/machines.provisioners.${read}/execution-authorization`;
      const previouslyAdmitted = harness.requestsFor(authorizationPath).length;
      harness.answer(serverId, `POST ${authorizationPath}`, { status: refusal.statusCode, body: refusal.payload });
      await screen.update(<ListPresentationProvider value="page">{picker(shared)}</ListPresentationProvider>);
      await waitForHomeGovernance(() => expect(harness.requestsFor(authorizationPath).length).toBeGreaterThan(previouslyAdmitted));
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId(localTile)).not.toBeNull();
        expect(screen.findByTestId(cloudTile)).not.toBeNull();
        const text = (value: string) => screen.tree.root.findAll(node =>
          typeof node.type === 'string' && node.children.includes(value));
        expect(text(t('managedMachines.add.status.checking'))).toHaveLength(0);
        const notice = screen.tree.root.findAll(node =>
          node.props.testID === 'managed-picker.unavailable' && node.props.diagnosticCode === MACHINE_MANAGE_REQUIRED);
        expect(notice.length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('managed-picker.controller.chip') !== null).toBe(hasAlternative);
        const nextStep = hasAlternative
          ? 'Choose another computer under Managed from.'
          : 'Ask someone with Manage access to grant it to you.';
        const guidance = `You can use ${sharedName}, but not create computers from it. ${nextStep}`;
        expect(text(guidance), `Expected chooser guidance: ${guidance}`).toHaveLength(1);
        expect(text(t('toolView.actionOutcome.cause.machineManageRequired'))).toHaveLength(0);
      });
      const footer = await renderScreen(<>{footers.at(-1)}</>);
      try {
        expect(footer.findByTestId(continueId)?.props.disabled).toBe(true);
        expect(onSelect).not.toHaveBeenCalled();
      } finally { await footer.unmount(); }

      const next = { machineId: 'next', installationId: 'next-installation' };
      await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [first, shared, next].map(({ machineId, installationId }) =>
        createControllerMachineFixture({ id: machineId, installationId, activeAt: Date.now(), kind: 'persistent' })));
      await answerExternalActionAccountForHome(harness, serverId, { ...next, actionId: 'machines.provisioners.list',
        tokenEpoch: 0, requesterInvocation: 'optional', execute: async () => {
          await pendingList.promise;
          return { controller: next, provisioners };
        } });
      const path = '/v1/actions/machines.provisioners.list';
      const previousReads = harness.requestsFor(path).length;
      await screen.update(<ListPresentationProvider value="page">{picker(next)}</ListPresentationProvider>);
      await waitForHomeGovernance(() => expect(harness.requestsFor(path).length).toBeGreaterThan(previousReads));
      expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
      expect(screen.findByTestId(localTile)).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('managedMachines.add.status.checking'));
    } finally { pendingList.resolve(); await screen.unmount(); }
  });

  it('explains transient catalog and check failures and recovers through Retry without remounting the named controller', async () => {
    const { serverId, provisioners } = await arrangeCatalog({});
    const code = 'project_requester_home_unavailable';
    let listUnavailable = true;
    let checkUnavailable = true;
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      const controller = (request.input as { controller: { machineId: string; installationId: string } }).controller;
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
        execution: listUnavailable ? { ok: false, errorCode: code, error: code }
          : { ok: true, result: { controller, provisioners } } }) };
    } });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', { select: async value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId,
        execution: checkUnavailable ? { ok: false, errorCode: code, error: code }
          : await checkExecution(request.input, () => ({ ok: true, result: { available: true } })) }) };
    } });
    const { readTransientAvailabilityFailure } = await import('@/utils/errors/transientAvailability');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const onSelect = vi.fn();
    const preferred = { machineId: 'controller', installationId: 'controller-installation' };
    function FixedPicker() {
      return <MachineProvisionerPicker serverId={serverId} onSelectProvisioner={onSelect} />;
    }
    const screen = await renderPicker(<FixedPicker />);
    const failureCard = () => screen.tree.findAll(node => node.props.testID === 'managed-picker.unavailable' && 'diagnosticCode' in node.props)[0];
    try {
      await waitForHomeGovernance(() => expect(failureCard()?.props.diagnosticCode).toBe(code));
      expect(failureCard()?.props.diagnosticDetail).toBe(readTransientAvailabilityFailure(code)?.message);
      listUnavailable = false;
      await act(async () => screen.pressByTestId('managed-picker.unavailable-action'));
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('managed-picker.provisioners')).not.toBeNull();
        expect(failureCard()?.props.diagnosticCode).toBe(code);
      });
      expect(failureCard()?.props.diagnosticDetail).toBe(readTransientAvailabilityFailure(code)?.message);
      checkUnavailable = false;
      await act(async () => screen.pressByTestId('managed-picker.unavailable-action'));
      await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.unavailable')).toBeNull());
      await act(async () => screen.pressByTestId('managed-picker.provisioners.local.custom.compute/alpha.action'));
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ provisioner: 'custom.compute/alpha', controller: preferred }));
      // One initial catalog read and one per explicit Retry; recovery does not start a background retry loop.
      expect(harness.requestsFor('/v1/actions/machines.provisioners.list')).toHaveLength(3);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(2);
    } finally { await screen.unmount(); }
  });

  it('keeps the other answered checks on screen while a failed kind is rechecked', async () => {
    const { serverId, reads, release } = await arrangeCatalog({ check: (read) => read > 1 });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    // Nested layout nodes repeat the same card objects; one entry per card.
    const cards = () => [...new Map(screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { title: string; hint?: string; status: { label: string }; action: { kind: string; disabled?: boolean } }[]).map(card => [card.title, card])).values()];
    try {
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
        expect(cards().find(card => card.title === 'Alpha')?.hint).toBe('License required');
        expect(cards().find(card => card.title === 'Beta')?.action).toMatchObject({ kind: 'retry' });
      });
      await act(async () => screen.pressByTestId('managed-picker.provisioners.local.custom.compute/beta.action'));
      await waitForHomeGovernance(() => expect(reads.check.get('beta')).toBe(2));
      // The failed kind's re-check is pending; the other kind keeps its answer.
      expect(cards().map(card => card.title)).toEqual(['Alpha', 'Beta']);
      expect(cards().find(card => card.title === 'Alpha')?.hint).toBe('License required');
    } finally {
      release();
    }
    await screen.unmount();
  });
  it('keeps controller checks pending until their batch answers, then presents each provider result', async () => {
    const { serverId, reads, release } = await arrangeCatalog({ check: (_read, localId) => localId === 'beta' });
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    const cards = () => [...new Map(screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { title: string; hint?: string; status: { label: string }; action: { kind: string; disabled?: boolean } }[]).map(card => [card.title, card])).values()];
    try {
      await waitForHomeGovernance(() => expect(reads.check.get('beta')).toBe(1));
      // One controller request carries both providers; its incomplete result is not a failure.
      expect(cards().map(card => card.status.label)).toEqual([
        t('managedMachines.add.status.checking'), t('managedMachines.add.status.checking'),
      ]);
      expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
      await act(async () => release());
      await waitForHomeGovernance(() => {
        expect(cards().find(card => card.title === 'Alpha')?.hint).toBe('License required');
        expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
        expect(cards().find(card => card.title === 'Beta')?.action).toMatchObject({ kind: 'retry' });
      });
    } finally {
      release();
      await screen.unmount();
    }
  });
  it('says each card’s state in one word and moves the provider’s own status into its hint (lab m-add)', async () => {
    const { serverId } = await arrangeCatalog({});
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} onSelectProvisioner={vi.fn()} />);
    const cards = () => [...new Map(screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { title: string; hint?: string; status: { label: string } }[]).map(card => [card.title, card])).values()];
    try {
      // Alpha's check answers "License required" without a missing prerequisite: the floor says the state, the hint the reason.
      await waitForHomeGovernance(() => expect(cards().find(card => card.title === 'Alpha')?.hint).toBe('License required'));
      expect(cards().find(card => card.title === 'Alpha')?.status.label).toBe(t('managedMachines.add.status.needsSetup'));
    } finally { await screen.unmount(); }
  });
  it('keeps retained checks display-only when the replacement catalog fails, and enables Choose after recovery', async () => {
    const { serverId, provisioners } = await arrangeCatalog({});
    const onSelect = vi.fn();
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    function FixedPicker() {
      return <MachineProvisionerPicker serverId={serverId} onSelectProvisioner={onSelect} />;
    }
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', { select: async value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId,
        execution: await checkExecution(request.input, () => ({ ok: true,
          result: { available: false, code: 'license_required', status: { key: 'alpha.license', fallback: 'License required' } } })) }) };
    } });
    const screen = await renderPicker(<FixedPicker />);
    const cards = () => screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { title: string; hint?: string; status: { label: string }; action: { disabled?: boolean; onPress(): void } }[]);
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(cards().find(card => card.title === 'Alpha')?.hint, 'initial check').toBe('License required'); });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
        execution: { ok: false, errorCode: 'unavailable', error: 'unavailable' } }) };
    } });
    // A refreshed credential for the same Account retires the binding; an unrelated Home publication does not.
    await act(async () => { await harness.switchAccount(serverId, 'owner', { currentAccount: true }); });
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('managed-picker.unavailable'), 'failed catalog').not.toBeNull(); });
    expect(screen.findByTestId('managed-picker.unavailable')).not.toBeNull();
    const retained = cards().find(card => card.title === 'Alpha');
    expect(retained?.hint).toBe('License required');
    // The failed catalog is said once, by the page line and its Retry: the retained card offers no step of its own.
    expect(retained?.action.disabled).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      const controller = request.input && typeof request.input === 'object' && 'controller' in request.input ? request.input.controller : undefined;
      if (!controller) throw new Error('Expected the requested controller');
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
        execution: { ok: true, result: { controller, provisioners } } }) };
    } });
    await act(async () => screen.pressByTestId('managed-picker.unavailable-action'));
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(cards().find(card => card.title === 'Alpha')?.action.disabled, 'recovered catalog').not.toBe(true); });
    await act(async () => cards().find(card => card.title === 'Alpha')?.action.onPress());
    expect(onSelect).toHaveBeenCalledOnce();
    await screen.unmount();
  });
  it('says an offline controller once from its pushed presence, and its cards say Offline with no Choose until it is back', async () => {
    const { serverId } = await arrangeCatalog({ home: 'offline-cards' });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { t } = await import('@/text');
    const { storage } = await import('@/sync/domains/state/storage');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    function FixedPicker() {
      return <MachineProvisionerPicker serverId={serverId} />;
    }
    const screen = await renderPicker(<FixedPicker />);
    const cards = () => screen.tree.findAll(node => Array.isArray(node.props.cards))
      .flatMap(node => node.props.cards as { title: string }[]);
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(cards().some(card => card.title === 'Alpha')).toBe(true); });
    expect(screen.findByTestId('managed-picker.offline')).toBeNull();
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    const machine = storage.getState().machineListByServerId[scopeId]!.find(entry => entry.id === 'controller')!;
    const beta = () => (cards() as unknown as { title: string; status: { label: string }; action: { label: string; disabled?: boolean } }[])
      .find(card => card.title === 'Beta');
    await waitForHomeGovernance(() => expect(beta()?.status.label).not.toBe(t('managedMachines.add.status.checking')));
    const online = beta()!.status.label;
    expect(online).not.toBe(t('status.offline'));
    await act(async () => publishMachineActivityForTest([machine], { active: false, activeAt: 0 }));
    // F29: the open catalog follows the pushed presence at once; no "Ready · Choose" from the last check.
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.controller-offline')).not.toBeNull());
    expect(screen.findByTestId('managed-picker.unavailable')).toBeNull();
    expect(beta()?.status.label).toBe(t('status.offline'));
    expect(beta()?.action.disabled).toBe(true);
    expect(cards().some(card => card.title === 'Alpha')).toBe(true);
    await act(async () => publishMachineActivityForTest([machine], { active: true, activeAt: Date.now() }));
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.controller-offline')).toBeNull());
    expect(beta()?.status.label).toBe(online);
    await screen.unmount();
  });
  it('shares one running controller catalog with a second surface and both see its refreshed declarations', async () => {
    const declared = Array.from({ length: 100 }, (_, index) => [`perf-${index}`, `Kind ${index}`, 'VM'] as const);
    const { serverId, reads, provisioners } = await arrangeCatalog({ declared });
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const parent = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
    await waitForHomeGovernance(() => expect(parent.getCurrent().current).toBe(true));
    const dialog = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
    await waitForHomeGovernance(() => expect(dialog.getCurrent().current).toBe(true));
    expect(reads.list).toBe(1);
    expect(dialog.getCurrent().provisioners).toEqual(parent.getCurrent().provisioners);
    const includes = Array.prototype.includes;
    const has = Set.prototype.has;
    let arrayComparisons = 0;
    let indexedReads = 0;
    const observeArray = vi.spyOn(Array.prototype, 'includes').mockImplementation(function (this: unknown[], key, fromIndex) {
      if (typeof key === 'string' && key.startsWith('custom.compute/perf-') && this.length === 100) {
        const index = this.indexOf(key);
        arrayComparisons += index < 0 ? this.length : index + 1;
      }
      return includes.call(this, key, fromIndex);
    });
    const observeSet = vi.spyOn(Set.prototype, 'has').mockImplementation(function (this: Set<unknown>, key) {
      if (typeof key === 'string' && key.startsWith('custom.compute/perf-') && this.size === 100) indexedReads++;
      return has.call(this, key);
    });
    try {
      const current = dialog.getCurrent();
      const ready = current.provisioners.map(entry => current.isCurrentFor(buildQualifiedPluginContributionKey(entry.contribution)));
      expect(ready.every(Boolean)).toBe(true);
      expect(arrayComparisons).toBe(0);
      expect(indexedReads).toBe(100);
    } finally { observeArray.mockRestore(); observeSet.mockRestore(); }
    provisioners[0] = { ...provisioners[0]!, descriptor: { ...provisioners[0]!.descriptor, title: 'Updated compute' } };
    await act(async () => dialog.getCurrent().refresh());
    await waitForHomeGovernance(() => expect(parent.getCurrent().provisioners[0]?.descriptor.title).toBe('Updated compute'));
    expect(dialog.getCurrent().provisioners).toEqual(parent.getCurrent().provisioners);
    expect(reads.list).toBe(2);
    await dialog.unmount();
    await parent.unmount();
  });

  it('publishes no loading or replacement cards for an equal catalog refresh, and publishes changed cards once', async () => {
    const { serverId, reads, provisioners } = await arrangeCatalog({});
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const publications: { loading: boolean; provisioners: ReturnType<typeof useManagedProvisioners>['provisioners'] }[] = [];
    const hook = await renderHook(() => {
      const catalog = useManagedProvisioners(serverId, undefined, controller);
      React.useEffect(() => { publications.push({ loading: catalog.loading, provisioners: catalog.provisioners }); },
        [catalog.loading, catalog.provisioners]);
      return catalog;
    });
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
      await waitForHomeGovernance(() => expect(hook.getCurrent().provisioners).toHaveLength(2));
      const settled = hook.getCurrent().provisioners;
      publications.length = 0;
      const before = reads.list;
      await act(async () => hook.getCurrent().refresh());
      await waitForHomeGovernance(() => expect(reads.list).toBeGreaterThan(before));
      await flushHookEffects();
      await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
      expect(publications).toHaveLength(0);
      expect(hook.getCurrent().provisioners).toBe(settled);
      provisioners[0] = { ...provisioners[0]!, descriptor: { ...provisioners[0]!.descriptor, title: 'Changed native compute' } };
      await act(async () => hook.getCurrent().refresh());
      await waitForHomeGovernance(() => expect(hook.getCurrent().provisioners[0]?.descriptor.title).toBe('Changed native compute'));
      expect(publications).toHaveLength(1);
      expect(publications[0]?.loading).toBe(false);
      expect(hook.getCurrent().provisioners[1]).toBe(settled[1]);
    } finally { await hook.unmount(); }
  });
  it('keeps the last catalog across a refreshed credential binding while the replacement reads', async () => {
    const { serverId, release } = await arrangeCatalog({ list: (read) => read > 1 });
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const hook = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().provisioners).toHaveLength(2));
      const firstBinding = hook.getCurrent().binding;
      // A refreshed credential retires the binding and binds the same Account again.
      await harness.switchAccount(serverId, 'owner', { currentAccount: true });
      await waitForHomeGovernance(() => expect(hook.getCurrent().binding).not.toBe(firstBinding));
      expect(hook.getCurrent().reading).toBe(true);
      expect(hook.getCurrent().loading).toBe(false);
      expect(hook.getCurrent().current).toBe(false);
      expect(hook.getCurrent().provisioners).toHaveLength(2);
    } finally {
      release();
    }
  });
  it('reserves the catalog layout while the first catalog reads, without a lone loading line or a controller prompt', async () => {
    const { serverId, release } = await arrangeCatalog({ list: read => read === 1 });
    const { t } = await import('@/text');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={serverId} />);
    try {
      expect(screen.findByTestId('managed-picker.loading')).not.toBeNull();
      expect(screen.getTextContent()).not.toContain(t('managedMachines.providers.loading'));
      expect(screen.getTextContent()).not.toContain(t('managedMachines.add.chooseController'));
      expect(screen.getTextContent()).not.toContain(t('managedMachines.config.managedFrom'));
      release();
      await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.provisioners')).not.toBeNull());
      expect(screen.findByTestId('managed-picker.loading')).toBeNull();
      expect(screen.findByTestId('managed-picker.controller.chip')).not.toBeNull();
    } finally { release(); await screen.unmount(); }
  });

  it('keeps the last catalog while another controller is being read', async () => {
    const { serverId, release } = await arrangeCatalog({ list: (_read, machineId) => machineId === 'other' });
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const first = { machineId: 'controller', installationId: 'controller-installation' };
    const hook = await renderHook(({ controller }) => useManagedProvisioners(serverId, undefined, controller), { initialProps: { controller: first } });
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().provisioners).toHaveLength(2));
      await hook.rerender({ controller: { machineId: 'other', installationId: 'other-installation' } });
      expect(hook.getCurrent().reading).toBe(true);
      expect(hook.getCurrent().loading).toBe(false);
      expect(hook.getCurrent().current).toBe(false);
      expect(hook.getCurrent().provisioners).toHaveLength(2);
    } finally {
      release();
    }
  });
  it('does not read one controller\u2019s checks as another\u2019s while the new controller answers', async () => {
    const { serverId, release } = await arrangeCatalog({ list: (_read, machineId) => machineId === 'other' });
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const first = { machineId: 'controller', installationId: 'controller-installation' };
    const hook = await renderHook(({ controller }) => useManagedProvisioners(serverId, undefined, controller), { initialProps: { controller: first } });
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().provisioners).toHaveLength(2));
      await act(async () => hook.getCurrent().setChecks({ alpha: { kind: 'succeeded', value: { available: true } } }));
      expect(Object.keys(hook.getCurrent().checks)).toEqual(['alpha']);
      await hook.rerender({ controller: { machineId: 'other', installationId: 'other-installation' } });
      // The cards stay; their answers belonged to the previous computer.
      expect(hook.getCurrent().provisioners).toHaveLength(2);
      expect(hook.getCurrent().checks).toEqual({});
    } finally {
      release();
    }
  });
  it('keeps Account offers beside controller-installed cards and when the controller catalog is empty', async () => {
    const { vercel, lima, e2b } = await installBundledMachinePlugins();
    const { serverId, provisioners } = await arrangeCatalog({});
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } =
      await import('@/sync/domains/plugins/availability/projection');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    const publishAccount = () => {
      // An omitted intent retains its prior read. Start this fixture's enabled
      // bundled Account source after arrangeCatalog's deliberately disabled one.
      clearPluginAccountAvailabilityProjection();
      replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 1, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] } });
    };
    onTestFinished(clearPluginAccountAvailabilityProjection);
    publishAccount();
    const { useManagedProvisioners } = await import('./useManagedProvisioners');
    const controller = { machineId: 'controller', installationId: 'controller-installation' };
    const { MachineProvisionersListResultV1Schema } = await import('@happier-dev/protocol/plugins/contributions/machineProvisioners');
    const nativeAccountEntry = { contribution: { pluginId: e2b.id, localId: e2b.contributes.machineProvisioners![0]!.id },
      occurrenceId: 'controller-e2b', acquireExecutionTarget: 'account', descriptor: e2b.contributes.machineProvisioners![0]! };
    const nativeCatalog = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [...provisioners, nativeAccountEntry] });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
        execution: { ok: true, result: nativeCatalog } } };
    } });
    const hook = await renderHook(() => useManagedProvisioners(serverId, undefined, controller));
    const accountKey = buildQualifiedPluginContributionKey({ pluginId: vercel.id, localId: vercel.contributes.machineProvisioners![0]!.id });
    const keys = () => hook.getCurrent().provisioners.map(row => buildQualifiedPluginContributionKey(row.contribution));
    try {
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().loading).toBe(false);
        expect(keys()).toContain(accountKey);
      });
      expect(hook.getCurrent().provisioners).toEqual(expect.arrayContaining(provisioners));
      expect(hook.getCurrent().provisioners.filter(row => row.contribution.pluginId === e2b.id)).toEqual([
        expect.objectContaining({ occurrenceId: 'controller-e2b' }),
      ]);
      // Daemon-target bundled declarations remain filtered by the selected daemon's catalog/OS.
      expect(hook.getCurrent().provisioners.some(row => row.contribution.pluginId === lima.id)).toBe(false);
      const replyEmpty = (value: unknown) => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId,
          execution: { ok: true, result: { controller, provisioners: [] } } } };
      };
      await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: replyEmpty });
      await act(async () => hook.getCurrent().refresh());
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().loading).toBe(false);
        expect(keys()).toContain(accountKey);
        expect(keys()).not.toContain(buildQualifiedPluginContributionKey(provisioners[0]!.contribution));
      });
      // An Account projection that is loading again is readiness, not a failure: the last declared cards stay.
      clearPluginAccountAvailabilityProjection();
      await act(async () => hook.getCurrent().refresh());
      await flushHookEffects();
      expect(hook.getCurrent().error).toBeNull();
      expect(keys()).toContain(accountKey);
      publishAccount();
      await act(async () => hook.getCurrent().refresh());
      await waitForHomeGovernance(() => {
        expect(hook.getCurrent().loading).toBe(false);
        expect(hook.getCurrent().error).toBeNull();
        expect(keys()).toContain(accountKey);
      });
      expect(harness.requests.some(request => request.path.includes('/connect/qualified/accounts'))).toBe(false);
    } finally { await hook.unmount(); }
  });
  it('asks for an explicit Home, then reads preset descriptors without consulting its controller', async () => {
    const first = await harness.addHome({
      name: 'Build',
      serverUrl: 'https://build.example',
      serverIdentityId: 'srv_build',
      accountId: 'owner',
      currentAccount: true,
    });
    await publishNoAccountProvisioners(first);
    const second = await harness.addHome({
      name: 'Other',
      serverUrl: 'https://other.example',
      serverIdentityId: 'srv_other',
      accountId: 'other',
    });
    const signedOut = await harness.addHome({
      name: 'Signed out',
      serverUrl: 'https://signed-out.example',
      serverIdentityId: 'srv_signed_out',
      accountId: null,
    });
    await harness.selectHomes([first, second, signedOut]);
    await publishMachineInventoryForTest({ serverId: first, accountId: 'owner' }, [
      createControllerMachineFixture({
        id: 'build-controller',
        installationId: 'build-installation',
        activeAt: Date.now(),
        kind: 'persistent',
      }),
    ]);
    await answerControllerAction(first, '/v1/actions/machines.provisioners.list', {
      select: (value) => {
        const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
        return {
          body: {
            v: 1,
            actionId: 'machines.provisioners.list',
            requestId: request.requestId,
            execution: { ok: true, result: { provisioners: [] } },
          },
        };
      },
    });
    const { MachineProvisionerPicker } =
      await import('./MachineProvisionerPicker');
    const screen = await renderPicker(
      <MachineProvisionerPicker serverId="" presetOnly />,
    );
    expect(
      harness.requestsFor('/v1/actions/machines.provisioners.list'),
    ).toHaveLength(0);
    expect(screen.findByTestId('managed-picker.controller.chip')).toBeNull();
    await waitForHomeGovernance(() => expect(screen.findByTestId(`managed-picker.home:${signedOut}`)).toBeNull());
    expect(screen.findByTestId(`managed-picker.home:${second}`)).not.toBeNull();
    await screen.pressByTestIdAsync(`managed-picker.home:${first}`);
    // A known controller is future execution placement, not a prerequisite or catalog authority for authoring.
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('managed-picker.empty'), screen.getTextContent()).not.toBeNull(),
    );
    expect(screen.findByTestId('managed-picker.controller.chip')).toBeNull();
    expect(screen.findByTestId('managed-picker.no-controller')).toBeNull();
    expect(
      harness.requestsFor('/v1/actions/machines.provisioners.list'),
    ).toHaveLength(0);
    expect(
      harness.requests.some((request) => request.path.endsWith('/acquire')),
    ).toBe(false);
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await act(async () => { await TokenStorage.removeCredentialsForServerUrl('https://build.example', { serverId: first }); });
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId(`managed-picker.home:${first}`)).toBeNull();
      expect(screen.findByTestId(`managed-picker.home:${second}`)).not.toBeNull();
    });
    await publishNoAccountProvisioners(second, 'other');
    await screen.pressByTestIdAsync(`managed-picker.home:${second}`);
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.empty'), screen.getTextContent()).not.toBeNull());
    await screen.unmount();
  });
  it.each(['profile', 'portable'] as const)('keeps a named offline controller while the machine list loads for a %s Home identifier, and offers setup when nothing can manage', async (identifierKind) => {
    const serverId = await harness.addHome({
      name: 'Build',
      serverUrl: 'https://build.example',
      serverIdentityId: 'srv_build',
      accountId: 'owner',
      currentAccount: true,
    });
    const scopeId = identifierKind === 'portable' ? 'srv_build' : serverId;
    await publishNoAccountProvisioners(scopeId);
    await publishMachineInventoryForTest({ serverId: scopeId, accountId: 'owner' }, [
      createControllerMachineFixture({
        id: 'asleep',
        installationId: 'installation',
        active: false,
        activeAt: 0,
        kind: 'persistent',
      }),
    ]);
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({ machineListStatusByServerId: { srv_build: 'loading' } });
    const { MachineProvisionerPicker } =
      await import('./MachineProvisionerPicker');
    const { useManagedControllerScope } = await import('./useManagedControllerScope');
    const { useMachineListStatusForServer } = await import('@/sync/domains/state/storage');
    const controllerScope = await renderHook(() => ({
      scope: useManagedControllerScope({ serverId: scopeId, preferred: { machineId: 'asleep', installationId: 'installation' }, testIDPrefix: 'scope-probe' }),
      status: useMachineListStatusForServer(scopeId),
    }));
    expect(controllerScope.getCurrent().status).toBe('loading');
    expect(controllerScope.getCurrent().scope.controller).toEqual({ machineId: 'asleep', installationId: 'installation' });
    await act(async () => { storage.setState({ machineListStatusByServerId: { srv_build: 'idle' } }); });
    expect(controllerScope.getCurrent().status).toBe('idle');
    await controllerScope.unmount();
    await publishMachineInventoryForTest({ serverId: scopeId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'plain', installationId: null }),
    ]);
    const onSetUpThisComputer = vi.fn();
    const empty = await renderPicker(
      <MachineProvisionerPicker
        serverId={scopeId}
        onSetUpThisComputer={onSetUpThisComputer}
      />,
    );
    await waitForHomeGovernance(() =>
      expect(empty.findByTestId('managed-picker.no-controller')).not.toBeNull(),
    );
    await act(async () =>
      empty.pressByTestId('managed-picker.no-controller-action'),
    );
    expect(onSetUpThisComputer).toHaveBeenCalledTimes(1);
    await empty.unmount();
  });
  it('says why nothing is listed when every controller is offline, instead of an empty page under the chip', async () => {
    const homeId = await harness.addHome({ name: 'Build', serverUrl: 'https://offline-picker.example', serverIdentityId: 'srv_offline_picker', accountId: 'owner', currentAccount: true });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'studio', installationId: 'studio-installation', active: false, activeAt: 0 }),
    ]);
    await publishNoAccountProvisioners(homeId);
    const screen = await renderPicker(<MachineProvisionerPicker serverId={homeId} />);
    expect(screen.findByTestId('managed-picker.no-controller')).toBeNull();
    await waitForHomeGovernance(() => expect(screen.findByTestId('managed-picker.no-online-controller')).not.toBeNull());
    await screen.unmount();
  });
  it('reports an offline controller to the remote-workspace attachment chooser', async () => {
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://offline-attachment.example',
      serverIdentityId: 'srv_offline_attachment', accountId: 'owner', currentAccount: true });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'studio', installationId: 'studio-installation', active: false, activeAt: 0 }),
    ]);
    await publishNoAccountProvisioners(serverId);
    const { useAttachableRemoteWorkspaces } = await import('./useAttachableRemoteWorkspaces');
    const hook = await renderHook(() => useAttachableRemoteWorkspaces({ serverId, open: true }));
    try {
      const { t } = await import('@/text');
      await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ kind: 'failed', code: 'target_unavailable',
        message: t('errors.machineNotAnswering') }));
      await act(async () => publishMachineInventoryForTest({ serverId, accountId: 'owner' }, []));
      await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual({ kind: 'choose_account', accounts: [] }));
    } finally { await hook.unmount(); }
  });
  it('offers the Account providers with every machine offline, never saying nothing is online (D21)', async () => {
    await installBundledMachinePlugins();
    const homeId = await harness.addHome({ name: 'Cloud', serverUrl: 'https://offline-cloud.example', serverIdentityId: 'srv_offline_cloud', accountId: 'owner', currentAccount: true });
    const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    onTestFinished(clearPluginAccountAvailabilityProjection);
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    replacePluginAccountAvailabilityProjection({ scope: { serverId: resolveServerProfileScopeIdForIdentifier(homeId) || homeId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    runtimeHost.current = 'browser';
    onTestFinished(() => { runtimeHost.current = null; });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'studio', installationId: 'studio-installation', active: false, activeAt: 0 }),
    ]);
    const screen = await renderPicker(<MachineProvisionerPicker serverId={homeId} onSelectProvisioner={() => {}} />);
    try {
      // Loading, and then settled: an Account provider needs no Machine, so the page never says one must be online.
      expect(screen.findByTestId('managed-picker.no-online-controller')).toBeNull();
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Vercel'));
      expect(screen.findByTestId('managed-picker.no-online-controller')).toBeNull();
    } finally { await screen.unmount(); }
  });
  it('asks for a choice instead of saying nothing is online when a machine is online but none was preselected', async () => {
    const homeId = await harness.addHome({ name: 'Build', serverUrl: 'https://unpicked-picker.example', serverIdentityId: 'srv_unpicked_picker', accountId: 'owner', currentAccount: true });
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const { t } = await import('@/text');
    // Online, but a shared machine is never the page's automatic default.
    await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: 'teammate', installationId: 'teammate-installation', activeAt: Date.now(), isShared: true }),
    ]);
    await publishNoAccountProvisioners(homeId);
    const screen = await renderPicker(<MachineProvisionerPicker serverId={homeId} />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('managedMachines.add.chooseController')));
    expect(screen.getTextContent()).not.toContain(t('managedMachines.add.noOnlineController'));
    await screen.unmount();
  });
  it('waits for the Home\u2019s machine list instead of saying no machine can create machines', async () => {
    const homeId = await harness.addHome({ name: 'Build', serverUrl: 'https://unsynced-picker.example', serverIdentityId: 'srv_unsynced_picker', accountId: 'owner', currentAccount: true });
    await publishNoAccountProvisioners(homeId);
    const { storage } = await import('@/sync/domains/state/storage');
    const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
    const screen = await renderPicker(<MachineProvisionerPicker serverId={homeId} />);
    expect(screen.findByTestId('managed-picker.no-controller')).toBeNull();
    expect(screen.findByTestId('managed-picker.loading')).not.toBeNull();
    await act(async () => publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, []));
    expect(screen.findByTestId('managed-picker.no-controller')).not.toBeNull();
    await act(async () => storage.setState({ machineListStatusByServerId: { [homeId]: 'error' }, machineListByServerId: { [homeId]: null } }));
    expect(screen.findByTestId('managed-picker.no-controller')).toBeNull();
    expect(screen.findByTestId('managed-picker.machines-unavailable')).not.toBeNull();
    await screen.unmount();
  });
  it('settles a signed-out Home without an endless provisioning spinner or reading a different Home', async () => {
    const signedOut = await harness.addHome({
      name: 'Signed out',
      serverUrl: 'https://signed-out.example',
      serverIdentityId: 'srv_signed_out',
      accountId: null,
    });
    const other = await harness.addHome({
      name: 'Other',
      serverUrl: 'https://other.example',
      serverIdentityId: 'srv_other',
      accountId: 'other',
    });
    const { MachineProvisionerPicker } =
      await import('./MachineProvisionerPicker');
    const screen = await renderPicker(
      <MachineProvisionerPicker serverId={signedOut} />,
    );
    await waitForHomeGovernance(() =>
      expect(
        screen.tree.findAll(
          (node) => node.props.testID === 'managed-picker.unavailable',
        ).length,
      ).toBeGreaterThan(0),
    );
    const failure = screen.tree.findAll(node => node.props.testID === 'managed-picker.unavailable' && 'diagnosticCode' in node.props)[0];
    expect(failure?.props.diagnosticDetail).toBeTruthy();
    expect(failure?.props.diagnosticDetail).not.toBe(failure?.props.diagnosticCode);
    const provisionerRequests = harness.requestsFor('/v1/actions/machines.provisioners.list');
    expect(provisionerRequests.filter(request => request.serverId === signedOut)).toEqual([]);
    expect(provisionerRequests.filter(request => request.serverId === other)).toEqual([]);
    await screen.unmount();
  });
});

describe('Add a sandbox sheet (the catalog as Kind → Set up → Preset)', () => {
  it('lists this Machine’s kinds as one choice, goes straight to presets for a ready kind and through Set up for one that is not', async () => {
    const { MachineIsolationAddSandboxModal } = await import('@/components/machines/security/isolation/MachineIsolationAddSandboxModal');
    const serverId = await harness.addHome({ name: 'Add sandbox', serverUrl: 'https://add-sandbox.example.test',
      serverIdentityId: 'srv_add_sandbox', accountId: 'owner', currentAccount: true });
    await publishNoAccountProvisioners(serverId);
    const controller = { machineId: 'devbox', installationId: 'installation' };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId, activeAt: Date.now(), kind: 'persistent' }),
    ]);
    const descriptor = { id: 'ready', title: 'Dev container', icon: 'server', resourceKind: 'Container', schemaVersion: 1,
      launchSchema: { type: 'object', properties: {}, additionalProperties: false },
      resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], prerequisites: [],
      billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['start', 'stop', 'delete'] },
      sessionPlacement: { kind: 'controller-local' },
      actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', power: 'power', destroy: 'destroy' } };
    const list = MachineProvisionersListResultV1Schema.parse({ controller, provisioners: [
      { contribution: { pluginId: 'sbx.kinds', localId: 'ready' }, descriptor },
      { contribution: { pluginId: 'sbx.kinds', localId: 'missing' }, descriptor: { ...descriptor, id: 'missing', title: 'Lima VM' } },
      { contribution: { pluginId: 'sbx.kinds', localId: 'gone' }, descriptor: { ...descriptor, id: 'gone', title: 'macOS VM' } },
      { contribution: { pluginId: 'sbx.kinds', localId: 'remote' }, descriptor: { ...descriptor, id: 'remote', title: 'Cloud', sessionPlacement: { kind: 'remote' } } },
    ].map(entry => ({ ...entry, occurrenceId: `occurrence-${entry.contribution.localId}`, credentialPurposes: [], acquireExecutionTarget: 'daemon' })) });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.list', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return { body: { v: 1, actionId: 'machines.provisioners.list', requestId: request.requestId, execution: { ok: true, result: list } } };
    } });
    await answerControllerAction(serverId, '/v1/actions/machines.provisioners.check', { select: value => {
      const request = ExternalActionRequestEnvelopeV1Schema.parse(value);
      return checkExecution(request.input, ({ localId: kind }) => {
        // Lima has its own install step; the macOS VM has none here, so nothing on this Machine can set it up.
        const result = kind === 'ready' ? { available: true } : { available: false,
          prerequisites: [{ requirement: { kind: 'systemTool', id: kind }, status: 'unavailable',
            ...(kind === 'missing' ? { repairAction: { action: { pluginId: 'sbx.kinds', localId: 'install' }, input: {} } } : {}) }] };
        return { ok: true, result };
      }).then(execution => ({ body: { v: 1, actionId: 'machines.provisioners.check', requestId: request.requestId, execution } }));
    } });
    // The modal host's chrome is a boundary: the sheet hands it the footer, which this host draws beneath. Like
    // CustomModal, the host keeps the sheet's element stable, so drawing a new footer never re-renders the sheet.
    function Host() {
      const [footer, setFooter] = React.useState<React.ReactNode>(null);
      const setChrome = React.useCallback((chrome: CustomModalChromeConfig | null) => setFooter(chrome?.kind === 'card' ? chrome.footer ?? null : null), []);
      const sheet = React.useMemo(() => <MachineIsolationAddSandboxModal onClose={() => {}} setChrome={setChrome}
        serverId={serverId} controller={controller} machineName="devbox" useFor="sessions" onAdded={() => {}} />, [setChrome]);
      return <>{sheet}{footer}</>;
    }
    const screen = await renderPicker(<Host />);
    try {
      await waitForHomeGovernance(() => {
        expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.kind:sbx.kinds/ready').length).toBeGreaterThan(0);
        expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.kind:sbx.kinds/missing').length).toBeGreaterThan(0);
        expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.elsewhere')
          .some(group => group.findAll(node => node.props.testID === 'machine-isolation-add.kind:sbx.kinds/gone').length > 0)).toBe(true);
      });
      // A remote kind is never offered as a sandbox here, and nothing is acquired by choosing.
      expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.kind:sbx.kinds/remote')).toHaveLength(0);
      const press = async (testID: string) => {
        const [node] = screen.tree.findAll(candidate => candidate.props.testID === testID && typeof candidate.props.onPress === 'function');
        await act(async () => { node!.props.onPress(); });
        await flushHookEffects();
      };
      // The ready kind is picked to start with: Continue goes to its presets, past Set up.
      await press('machine-isolation-add.continue');
      await waitForHomeGovernance(() => {
        expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.presets').length).toBeGreaterThan(0);
      });
      await press('machine-isolation-add.back');
      await press('machine-isolation-add.kind:sbx.kinds/missing');
      await press('machine-isolation-add.continue');
      await waitForHomeGovernance(() => {
        expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.setup:sbx.kinds/missing').length).toBeGreaterThan(0);
        expect(screen.tree.findAll(node => node.props.testID === 'machine-isolation-add.presets')).toHaveLength(0);
      });
      expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    } finally { await screen.unmount(); }
  });
});
