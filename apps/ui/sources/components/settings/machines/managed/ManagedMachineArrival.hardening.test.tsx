import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { defineProtocolNumber, defineProtocolObject } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { MachineProvisionerOptionsResultV1Schema, type MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { MachinesDoorProvider } from '@/components/machines/page/machinesDoor';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

const route = vi.hoisted(() => ({
  params: {} as Record<string, string>, push: vi.fn(), replace: vi.fn(), dispatch: vi.fn(), getState: vi.fn(),
}));
const controllerRpc = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(controllerRpc);
});

installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  reactNative: async () => {
    const [{ createCapturingFlatListMock }, { createReactNativeWebMock, createMeasuredViewMock }] = await Promise.all([
      import('@/dev/testkit/mocks/virtualizedList'),
      import('@/dev/testkit/mocks/reactNative'),
    ]);
    return createReactNativeWebMock({
      ...createCapturingFlatListMock({ renderItems: true }).module,
      View: createMeasuredViewMock({ width: 960, height: 600 }, testID => testID.endsWith(':stage')),
    });
  },
  router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: route, navigation: route, params: () => route.params,
  }).module,
  modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true,
  }).module,
});
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true });
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { WorkspaceRouteBody } = await import('@/app/(app)/settings/machines/add/[provisioner]');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { ManagedMachineDetailScreen } = await import('./ManagedMachineDetail');
const { MachinePageScreen } = await import('@/components/machines/page/MachinePageScreen');
const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');

const pluginId = 'happier.machine.recipes';
const presetId = 'secure-web-host-v1';
const journalRef = { pluginId, recipeId: 'bounded-journal', revision: '1' } as const;
const manifest = PluginPortableReleaseManifestV1Schema.parse({
  schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Machine Recipes',
  runtime: { apiVersion: 1 }, entrypoints: { daemon: './dist/index.js' },
  hostAccess: { required: [], optional: [] },
  contributes: {
    machineRecipes: [{ id: 'bounded-journal', revision: '1', title: 'Bounded journal',
      inputSchema: { type: 'object', properties: { maximumUse: { type: 'string', minLength: 1 } },
        required: ['maximumUse'], additionalProperties: false },
      inputHints: { fields: [{ path: 'maximumUse', title: 'Maximum disk use', widget: 'text', required: true }] },
      steps: [] }],
    machineSetupPresets: [{ id: presetId, revision: '1', title: 'Secure web host',
      description: 'Configure the server firewall',
      setup: { items: [{ kind: 'setupRecipe', selection: { ref: journalRef, inputs: {} } }] } }],
  },
});
const { installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
const declaration = { pluginId, pluginVersion: manifest.version, packageName: '@test/machine-recipes',
  displayName: 'Machine Recipes', entriesById: projectPluginPortableUiDeclarationsV1(manifest), normalizedManifest: manifest };
const loadDeclaration = vi.fn(async () => declaration);
beforeAll(() => installBundledPluginUiDeclarationsForTests([{ ...declaration,
  entriesById: {}, normalizedManifest: undefined, presentationManifest: { ...manifest, contributes: {
    ...manifest.contributes, machineRecipes: [], machineSetupPresets: [],
  } },
  hasMachineRecipes: true, loadDeclaration }]));

beforeEach(() => route.replace.mockClear());

afterEach(async () => {
  standardCleanup();
  await harness.reset();
});

const defaultController = { machineId: 'host', installationId: 'installation' };
const provisioner: MachineProvisionersListResultV1['provisioners'][number] = {
  contribution: { pluginId: 'custom.compute', localId: 'vm' },
  occurrenceId: 'occurrence',
  credentialPurposes: [],
  acquireExecutionTarget: 'daemon' as const,
  descriptor: {
    id: 'vm',
    title: 'Virtual machine',
    icon: 'server',
    resourceKind: 'VM',
    schemaVersion: 1,
    launchSchema: defineProtocolObject({ cpu: defineProtocolNumber({ integer: true, minimum: 1 }) }, { policy: 'closed' }).jsonSchema,
    resourceSchema: defineProtocolObject({}, { policy: 'closed' }).jsonSchema,
    platforms: ['linux'],
    prerequisites: [],
    billing: { location: 'cloud', stoppedBilling: 'billed' },
    retention: { supportedIntents: ['start', 'stop', 'delete'] },
    actions: {
      check: 'check',
      options: 'options',
      acquire: 'acquire',
      bootstrap: 'bootstrap',
      inspect: 'inspect',
      power: 'power',
      destroy: 'destroy',
    },
  },
};

it.each(['eligible', 'already applied', 'non-Linux', 'Use access'] as const)('only offers hardening on eligible managed arrival (%s)', async arrival => {
  const controllerAction = PluginProjectedActionV2Schema.parse({
    id: 'options', pluginId: provisioner.contribution.pluginId, occurrenceId: provisioner.occurrenceId,
    title: 'Native options', scopes: ['machine'], surfaces: ['cli', 'plugin'],
    execution: { target: 'daemon' }, available: true, dangerLevel: 'safe',
  });
  const controllerProjection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
    protocolVersion: 1, projection: {
      ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE,
      agentsById: {}, diagnostics: [], installedPackagesById: {
        [controllerAction.pluginId]: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.installedPackagesById['acme.review'],
          id: controllerAction.pluginId },
      },
      actionsById: {
        [buildQualifiedPluginContributionKey({ pluginId: controllerAction.pluginId, localId: controllerAction.id })]: controllerAction,
      },
    },
  });
  controllerRpc.mockImplementation(async ({ method }: { method: string }) => {
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return controllerProjection;
    if (method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
      return { ok: true, inputSchema: { type: 'object', properties: {}, additionalProperties: false } };
    }
    return { ok: false, code: 'unsupported' };
  });
  const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://arrival-hardening.example',
    serverIdentityId: 'srv_add_server', accountId: 'owner', currentAccount: true });
  harness.answer(serverId, '/v1/machines/presets/recipient-census', {
    body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] },
  });
  const homeId = resolveServerProfileScopeIdForIdentifier(serverId);
  const scope = { serverId: homeId, accountId: 'owner' };
  const managedId = 'new-managed-server';
  const machineId = 'new-linux-server';
  const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } =
    await import('@/sync/domains/plugins/availability/projection');
  onTestFinished(clearPluginAccountAvailabilityProjection);
  const { storage } = await import('@/sync/domains/state/storage');
  const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
  const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
  const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
  const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  const features = createRootLayoutFeaturesResponse({
    features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true },
      reactNativeBundles: { enabled: true } } } },
    capabilities: { serverIdentity: { serverIdentityId: homeId },
      guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } },
  });
  harness.answer(serverId, '/v1/features', { body: features });
  harness.answer(serverId, '/v1/features/authenticated', { body: features });
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  storage.setState({ profileScope: scope, settingsScope: scope });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  replacePluginAccountAvailabilityProjection({ scope,
    snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
  route.params = { serverId, provisioner: buildQualifiedPluginContributionKey(provisioner.contribution), ...defaultController };
  await publishMachineInventoryForTest(scope, [createMachineFixture({
    id: defaultController.machineId, installationId: defaultController.installationId,
    operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
  })]);
  harness.answer(serverId, '/v1/actions/machines.provisioners.list', {
    select: body => {
      const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
      const { requestId } = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
      return { body: { v: 1, actionId: 'machines.provisioners.list', requestId,
        execution: { ok: true, result: { controller: defaultController, provisioners: [{
          ...provisioner, descriptor: { ...provisioner.descriptor, enrollmentRole: 'server' },
        }] } } } };
    },
  });
  const options = MachineProvisionerOptionsResultV1Schema.parse({
    base: { launch: {}, guestPlatform: 'linux' },
    dimensions: {
      size: [{ id: 'small', title: 'Small server', assignments: [{ path: 'cpu', value: 2 }],
        nativeFacts: { size: { id: 'small', title: 'Small server', cpuCores: 2 } } }],
      image: [], location: [], network: [], duration: [],
    },
  });
  for (const [actionId, result] of [
    ['machines.provisioners.check', { available: true }],
    ['machines.provisioners.options', options],
  ] as const) {
    await answerExternalActionAccountForHome(harness, serverId, {
      actionId, ...defaultController, tokenEpoch: 0, execute: () => result,
    });
  }
  await answerExternalActionAccountForHome(harness, serverId, {
    actionId: 'machines.managed.acquire', ...defaultController, tokenEpoch: 0,
    execute: () => { throw new Error('The scenario answers Acquire with a retained managed receipt'); },
  });
  harness.answer(serverId, 'POST /v1/actions/machines.managed.acquire', {
    select: value => {
      const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(value);
      return { status: 409, body: { error: 'invalid_request', code: 'target_unavailable',
        requestId: envelope.requestId, managedAdmission: { managedId } } };
    },
  });
  const { ManagedMachinePublicFullV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
  const managed = ManagedMachinePublicFullV1Schema.parse({
    id: managedId, homeId, custodianAccountId: 'owner',
    launch: { provider: provisioner.contribution, schemaVersion: 1, name: 'New Linux server', choices: { cpu: 2 } },
    controller: defaultController, allocation: 'bound', creationState: 'active', enrolledMachineId: machineId,
    resource: { contributionRef: provisioner.contribution, schemaVersion: 1, value: {} },
    desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
  });
  harness.answer(serverId, '/v1/machines/managed/actions/get', { body: managed });
  harness.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [managed] } });
  const { createHydratedPlainMachineFixture, createMachineMetadataFixture } =
    await import('@/dev/testkit/fixtures/machineFixtures');
  const createScreen = await renderScreen(<WorkspaceRouteBody />);
  await waitForHomeGovernance(() => expect({
    sizePresent: createScreen.findByTestId('managed-config.sizes:small') !== null,
    failures: createScreen.tree.findAll(node => typeof node.props?.diagnosticCode === 'string').map(node => node.props.diagnosticCode),
  }).toEqual({ sizePresent: true, failures: [] }));
  await act(async () => createScreen.pressByTestIdAsync('managed-config.sizes:small'));
  await waitForHomeGovernance(() => expect(createScreen.findByTestId('managed-config.create')?.props.disabled).toBe(false));
  await createScreen.pressByTestIdAsync('managed-config.create');
  await waitForHomeGovernance(() => expect(route.replace).toHaveBeenCalledOnce());
  const creationHref = route.replace.mock.lastCall?.[0];
  if (typeof creationHref !== 'string') throw new Error('Expected the managed destination from Create');
  expect(new URL(creationHref, 'https://arrival.test').searchParams.get('arrival')).toBe('1');
  await createScreen.unmount();
  const direct = { kind: 'direct', setup: {} } as const;
  const attached = { kind: 'bundledPreset', ref: { pluginId, localId: presetId, revision: '1' },
    setup: { items: [{ kind: 'setupRecipe', selection: { ref: journalRef, inputs: {} } }] } } as const;
  const effectsInputs: unknown[] = [];
  const { machine: installed } = await answerExternalActionAccountForHome(harness, serverId, {
    actionId: 'machines.setup.plan', machineId, installationId: 'enrolled-installation', tokenEpoch: 0, requesterInvocation: 'none',
    execute: input => {
      const parsed = input as { mode?: string; sources?: Array<{ kind?: string; setup?: { items?: Array<{ selection?: { inputs?: unknown } }> } }> };
      if (parsed.mode === 'effects') {
        const bundled = parsed.sources?.find(source => source.kind === 'bundledPreset');
        const recipeInput = bundled?.setup?.items?.[0]?.selection?.inputs;
        effectsInputs.push(recipeInput);
        if (!recipeInput || typeof recipeInput !== 'object' || !('maximumUse' in recipeInput)) {
          return { ok: false, errorCode: 'invalid_machine_recipe_inputs', error: 'invalid_machine_recipe_inputs' };
        }
        return { desiredRevision: 0, sources: parsed.sources ?? [direct], exclusions: [], support: [], recipePlans: [],
          review: { target: { homeId, machineId }, administratorRequired: false, downtime: 'none',
            presetUpdateEffects: { toolchain: false, scripts: [] } } };
      }
      return { desiredRevision: 0, sources: arrival === 'already applied' ? [direct, attached] : [direct],
        exclusions: [], support: [], recipePlans: [] };
    },
  });
  const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: scope.accountId, machine: {
    activeAt: Date.now(), metadata: createMachineMetadataFixture({ platform: arrival === 'non-Linux' ? 'darwin' : 'linux' }),
    ...(arrival === 'Use access' ? { access: { custodian: { accountId: 'other-owner', displayName: 'Owner' },
      role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}),
    installationId: installed.installationId, installationPublicKey: installed.installationPublicKey,
  } });

  const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
  await prepareSessionDraftPersistenceStorage();
  // The app retains decoded bundled declarations across Accounts. Start the eligible case cold.
  if (arrival === 'eligible') {
    expect(readPluginAccountAvailability(scope).readCurrentAccountExecution(pluginId)).toMatchObject({
      kind: 'unavailable', code: 'plugin_ui_declaration_pending',
    });
  }
  const replaceManagedHref = vi.fn();
  const consumeArrival = vi.fn();
  function ManagedArrival() {
    const [href, replace] = React.useState<string>(creationHref);
    const url = new URL(href, 'https://arrival.test');
    const id = decodeURIComponent(url.pathname.split('/').pop()!);
    const isManaged = url.pathname.includes('/machines/managed/');
    const navigation = React.useMemo<React.ComponentProps<typeof DestinationInstanceHost>['navigation']>(() => ({ push: vi.fn(), back: vi.fn(),
      replace: destination => {
        if (typeof destination !== 'string') throw new Error('Expected the enrolled Machine destination');
        replaceManagedHref(destination);
        replace(destination);
      },
      setParams: changes => {
        consumeArrival(changes);
        replace(current => {
          const next = new URL(current, 'https://arrival.test');
          for (const [key, value] of Object.entries(changes)) {
            if (value === undefined) next.searchParams.delete(key);
            else next.searchParams.set(key, String(value));
          }
          return next.pathname + next.search;
        });
      } }), []);
    return <DestinationInstanceHost tabId="arrival" pathname={url.pathname}
      ref={{ kind: 'machines', params: { id, ...Object.fromEntries(url.searchParams) } }}
      focused visible navigation={navigation}>
      {isManaged ? <ManagedMachineDetailScreen /> : <MachinePageScreen />}
    </DestinationInstanceHost>;
  }
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <AppShellPluginUiProjectionProvider>
      <ModalProvider>
        <MachinesDoorProvider door="rail"><ManagedArrival /></MachinesDoorProvider>
      </ModalProvider>
    </AppShellPluginUiProjectionProvider>
  </InjectedAuthProvider>);
  await waitForHomeGovernance(() => expect(screen.findByTestId('managed-machine.detail')).not.toBeNull());
  await act(async () => publishMachineInventoryForTest(scope, [machine]));
  await waitForHomeGovernance(() => expect(screen.findByTestId('machine-page-tabs')).not.toBeNull());
  expect(replaceManagedHref).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^/machines/${machineId}\\?.*\\barrival=1\\b`)));
  await waitForHomeGovernance(() => expect(consumeArrival).toHaveBeenCalledWith({ arrival: undefined }));

  const planRequests = () => harness.requestsFor('/v1/actions/machines.setup.plan');
  const offer = () => screen.findByTestId('machine-page.arrival-hardening.review');
  if (arrival === 'eligible') {
    await waitForHomeGovernance(() => expect({ shown: offer() !== null, checks: planRequests().length }).toEqual({ shown: true, checks: 1 }));
    expect(loadDeclaration).toHaveBeenCalledOnce();
    // Clicking Review on a fresh arrival (before any daemon contribution registry) must collect required recipe inputs
    // from the admitted Account declaration instead of sending empty inputs to machines.setup.plan.
    await screen.pressByTestIdAsync('machine-page.arrival-hardening.review');
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-setup-inputs.confirm')).not.toBeNull());
    expect(screen.findByTestId('machine-setup-inputs.confirm')?.props.disabled).toBe(true);
    expect(effectsInputs).toEqual([]);
    const field = screen.tree.findAll(node => node.props?.testID === 'machine-setup-inputs.0.maximumUse'
      && typeof node.props.onChangeText === 'function')[0];
    expect(field).toBeDefined();
    await act(async () => { field!.props.onChangeText('2G'); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-setup-inputs.confirm')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('machine-setup-inputs.confirm');
    await waitForHomeGovernance(() => expect(effectsInputs).toEqual([{ maximumUse: '2G' }]));
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-setup-review-cancel')).not.toBeNull());
    await screen.pressByTestIdAsync('machine-setup-review-cancel');
    await waitForHomeGovernance(() => expect(offer()).not.toBeNull());
    await screen.pressByTestIdAsync('machine-page.arrival-hardening.skip');
    expect(offer()).toBeNull();
  } else if (arrival === 'already applied') {
    await waitForHomeGovernance(() => expect(planRequests()).toHaveLength(1));
    expect(offer()).toBeNull();
  } else {
    expect(planRequests()).toHaveLength(0);
    expect(offer()).toBeNull();
  }
});
