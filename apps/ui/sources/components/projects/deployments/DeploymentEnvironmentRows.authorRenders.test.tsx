import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { HappierText } from '@happier-dev/plugin-ui/presentation';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { createServiceColumnSource } from '../../../../../../packages/plugin-sdk/fixtures/external-targeted-packages/list-extension-source';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const routing = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routing.module);
// Instrumentation only: each Services row draws its Environment mark once per render; the real mark still renders.
const marks = vi.hoisted(() => ({ renders: 0 }));
vi.mock('./rows/DeploymentEnvironmentRow', async (importOriginal) => {
  const original = await importOriginal<typeof import('./rows/DeploymentEnvironmentRow')>();
  const Mark = original.DeploymentEnvironmentMark;
  return { ...original, DeploymentEnvironmentMark: (props: React.ComponentProps<typeof Mark>) => {
    marks.renders += 1;
    return <Mark {...props} />;
  } };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { AllDeploymentsGroups } = await import('./AllDeploymentsGroups');
const { SERVICES_APPS_COLLECTION_ID } = await import('./DeploymentEnvironmentRows');
const { ServiceBylineFact } = await import('./ServiceColumnCell');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const declarations = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const previous = storage.getState();
beforeEach(async () => { await homes.reset(); });
afterEach(async () => { await standardCleanup(); await homes.reset(); storage.setState(previous); marks.renders = 0; });

type EnvironmentItem = DeploymentEnvironmentCollectionV1['items'][number];

it('keeps Machine What runs here independent of the Apps column preference', async () => {
  const items: EnvironmentItem[] = [
    { environment: createDeploymentEnvironmentHeaderV1({ id: 'machine-app', serverId: 'services' }),
      title: 'Machine app', currentDeployment: createDeploymentReceiptHeaderV1({ state: 'succeeded' }) },
  ];
  const preference = settingsParse({ collectionColumnPreferencesV1: {
    [SERVICES_APPS_COLLECTION_ID]: { orderedIds: [], placements: { lastDeploy: 'hidden' } },
  } });
  storage.setState({ settings: preference });
  const subscription = vi.spyOn(storage, 'subscribe');
  try {
    const screen = await renderScreen(<AllDeploymentsGroups items={items} serverId="services" lifetime={null} hereMachine />);
    expect(screen.findByTestId('all-deployments.row.machine-app:column:lastDeploy')).not.toBeNull();
    expect(subscription.mock.calls.filter(([, scope]) => Array.isArray(scope?.settings)
      && scope.settings.includes('collectionColumnPreferencesV1'))).toHaveLength(0);

    await screen.unmount();
    const apps = await renderScreen(<AllDeploymentsGroups items={items} serverId="services" lifetime={null}
      columns={{ collectionId: SERVICES_APPS_COLLECTION_ID }} />);
    expect(apps.findByTestId('all-deployments.row.machine-app:column:lastDeploy')).toBeNull();
    expect(subscription.mock.calls.filter(([, scope]) => Array.isArray(scope?.settings)
      && scope.settings.includes('collectionColumnPreferencesV1'))).toHaveLength(1);
  } finally {
    subscription.mockRestore();
  }
});

it('draws Services Apps columns in the saved order', async () => {
  const items: EnvironmentItem[] = [
    { environment: createDeploymentEnvironmentHeaderV1({ id: 'ordered-app', serverId: 'services' }),
      title: 'Ordered app', currentDeployment: createDeploymentReceiptHeaderV1({ state: 'succeeded' }) },
  ];
  storage.setState({ settings: settingsParse({ collectionColumnPreferencesV1: {
    [SERVICES_APPS_COLLECTION_ID]: { orderedIds: ['state', 'lastDeploy', 'runsOn'], placements: {} },
  } }) });
  const screen = await renderScreen(<AllDeploymentsGroups items={items} serverId="services" lifetime={null}
    columns={{ collectionId: SERVICES_APPS_COLLECTION_ID }} />);

  const prefix = 'all-deployments.row.ordered-app:column:';
  const columns = screen.findAll(node => typeof node.type === 'string'
    && typeof node.props.testID === 'string' && node.props.testID.startsWith(prefix));
  expect(columns.map(node => node.props.testID.slice(prefix.length))).toEqual(['state', 'lastDeploy', 'runsOn']);
});

it('hides a contributed phone byline only when its column was explicitly hidden', async () => {
  const serverId = await homes.addHome({ name: 'Services', serverUrl: 'https://services-byline.test', accountId: 'viewer' });
  storage.setState({ profileScope: { serverId, accountId: 'viewer' } });
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });

  const authored = createServiceColumnSource().manifest;
  const manifest = PluginManifestV2Schema.parse({
    ...authored,
    contributes: { ...authored.contributes, ui: { ...authored.contributes?.ui,
      listExtensions: authored.contributes?.ui?.listExtensions?.map(extension => ({
        ...extension, filterFields: extension.filterFields?.map(field => ({
          ...field, byline: true, ...(field.column ? { column: { ...field.column, width: 260 } } : {}),
        })),
      })),
    } },
  });
  const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined, {
    id: manifest.id, version: manifest.version, displayName: 'Requests', enabled: true,
    source: { kind: 'bundled', locator: manifest.id },
  });
  const field = 'com.acme.requests/requests';
  const columns = { collectionId: SERVICES_APPS_COLLECTION_ID };
  const setPlacement = (placement: 'pinned' | 'hidden') => storage.setState({ settings: settingsParse({
    collectionColumnPreferencesV1: {
      [SERVICES_APPS_COLLECTION_ID]: {
        orderedIds: ['state', field],
        placements: placement === 'hidden'
          ? { [field]: placement, state: 'hidden', runsOn: 'hidden', lastDeploy: 'hidden' }
          : { [field]: placement },
      },
    },
  }) });
  setPlacement('pinned');
  const items: EnvironmentItem[] = [{
    environment: createDeploymentEnvironmentHeaderV1({ id: 'release-app', serverId }),
    title: 'Release App',
    currentDeployment: createDeploymentReceiptHeaderV1({ state: 'succeeded' }),
  }];
  function Rows() {
    const lifetime = useServerCredentialAccountScopeBindings([serverId]).get(serverId) ?? null;
    const fallback = declarations.useAppShellPluginUiProjection(value => value);
    return lifetime ? <declarations.AppShellPluginUiProjectionValueProvider
      value={{ ...fallback, phase: 'current', accountLifetime: lifetime, pluginUiProjection: projection }}>
      <AllDeploymentsGroups items={items} serverId={serverId} lifetime={lifetime} columns={columns} />
    </declarations.AppShellPluginUiProjectionValueProvider> : null;
  }

  const screen = await renderScreen(<Rows />);
  const base = 'all-deployments.row.release-app';
  const stage = screen.findHostByTestId('all-deployments.table:stage');
  expect(stage).not.toBeNull();
  const resize = (width: number) => act(async () => {
    stage!.props.onLayout({ nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } } });
  });
  const column = () => screen.findByTestId(`${base}:column:${field}`);
  // The mounted consumer opens scalar demand. The live replay supplies its real collector value.
  const byline = () => screen.findAllByType(ServiceBylineFact).filter(node => node.props.testID === `${base}:byline:${field}`);
  await resize(1440);
  expect(column()).not.toBeNull();
  expect(byline()).toHaveLength(0);

  await act(async () => setPlacement('hidden'));
  const preference = storage.getState().settings.collectionColumnPreferencesV1;
  expect(column()).toBeNull();
  await resize(390);
  expect(byline()).toHaveLength(0);
  await act(async () => storage.getState().applyLocalSettings({ uiFontScale: 1.5 }, { persist: false }));
  expect(byline()).toHaveLength(0);
  await resize(1440);
  expect(column()).toBeNull();
  expect(byline()).toHaveLength(0);
  expect(storage.getState().settings.collectionColumnPreferencesV1).toEqual(preference);

  await act(async () => storage.getState().applyLocalSettings({ uiFontScale: 1 }, { persist: false }));

  await act(async () => setPlacement('pinned'));
  await resize(600);
  expect(screen.findByTestId(`${base}:column:state`)).not.toBeNull();
  expect(column()).toBeNull();
  expect(byline()).toHaveLength(1);

  await resize(390);
  expect(column()).toBeNull();
  expect(byline()).toHaveLength(1);
  await resize(1100);
  expect(column()).not.toBeNull();
  expect(byline()).toHaveLength(0);
});

it.each([true, false])('keeps the failure cause visible and respects built-in column choices on phones (hide all: %s)', async hideAll => {
  const machineName = 'Studio';
  storage.getState().applyMachines([createMachineFixture({
    id: 'machine-a', installationId: 'installation-a', metadata: createMachineMetadataFixture({ displayName: machineName }),
  })], true);
  const items: EnvironmentItem[] = [{
    environment: createDeploymentEnvironmentHeaderV1({ id: 'plain-app', serverId: 'services' }),
    runtimeTargetLink: createDeploymentTargetLinkHeaderV1({ environmentId: 'plain-app', activeDeploymentId: 'previous-deploy' }),
    title: 'Plain App',
    currentDeployment: createDeploymentReceiptHeaderV1({ state: 'failed', operation: 'deploy' }),
  }];
  const placeColumns = () => storage.setState({ settings: settingsParse({ collectionColumnPreferencesV1: {
    [SERVICES_APPS_COLLECTION_ID]: { orderedIds: [], placements: {
      state: 'hidden', runsOn: 'hidden', ...(hideAll ? { lastDeploy: 'hidden' } : {}),
    } },
  } }) });
  const screen = await renderScreen(
    <AllDeploymentsGroups items={items} serverId="services" lifetime={null} columns={{ collectionId: SERVICES_APPS_COLLECTION_ID }} />,
  );
  const base = 'all-deployments.row.plain-app';
  const stage = screen.findHostByTestId('all-deployments.table:stage');
  expect(stage).not.toBeNull();
  const resize = (width: number) => act(async () => {
    stage!.props.onLayout({ nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } } });
  });
  const state = () => screen.findByTestId(`${base}:column:state`);
  const lastDeploy = () => screen.findByTestId(`${base}:column:lastDeploy`);
  const byline = () => screen.findByTestId(`${base}.byline`);
  await resize(1440);
  expect(lastDeploy()).not.toBeNull();
  const cause = screen.getTextContent().match(/Couldn.t deploy/u)?.[0];
  expect(cause).toBeTruthy();
  expect(screen.getTextContent()).toContain(machineName);
  await resize(390);
  const phoneRowText = () => byline()?.findAll(node => typeof node.type === 'string'
    && typeof node.props.children === 'string').map(node => node.props.children).join(' ');
  const defaultPhoneByline = phoneRowText();
  expect(defaultPhoneByline).toContain(machineName);
  expect(state()).not.toBeNull();

  await resize(1440);
  await act(async () => placeColumns());
  const preference = storage.getState().settings.collectionColumnPreferencesV1;
  await resize(390);
  expect(lastDeploy()).toBeNull();
  expect(screen.getTextContent()).not.toContain(machineName);
  expect(screen.getTextContent()).toContain(cause);
  expect(state()).toBeNull();
  await act(async () => storage.getState().applyLocalSettings({ uiFontScale: 1.5 }, { persist: false }));
  expect(lastDeploy()).toBeNull();
  expect(screen.getTextContent()).not.toContain(machineName);
  expect(screen.getTextContent()).toContain(cause);
  expect(state()).toBeNull();
  await resize(1440);
  expect(lastDeploy() !== null).toBe(!hideAll);
  expect(state()).toBeNull();
  expect(screen.getTextContent()).toContain(cause);
  expect(screen.getTextContent()).not.toContain(machineName);
  await resize(390);
  expect(screen.getTextContent()).toContain(cause);
  expect(state()).toBeNull();
  expect(storage.getState().settings.collectionColumnPreferencesV1).toEqual(preference);

  await screen.pressByTestIdAsync(base);
  expect(routing.spies.push).toHaveBeenLastCalledWith({
    pathname: '/deployments/[projectSourceId]',
    params: {
      projectSourceId: items[0]!.environment.projectSourceId,
      serverId: 'services',
      deploymentEnvironment: 'plain-app',
    },
  });
});

it('registers Requests only for the Apps viewport and releases them on scroll and hide', async () => {
  const serverId = await homes.addHome({ name: 'Services', serverUrl: 'https://services-window.test', accountId: 'viewer' });
  storage.setState({ profileScope: { serverId, accountId: 'viewer' } });
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });

  const manifest = PluginManifestV2Schema.parse(createServiceColumnSource().manifest);
  const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined, {
    id: manifest.id, version: manifest.version, displayName: 'Requests', enabled: true,
    source: { kind: 'bundled', locator: manifest.id },
  });
  const requests = 'com.acme.requests/requests';
  const columns = { collectionId: SERVICES_APPS_COLLECTION_ID };
  const setRequests = (placement: 'pinned' | 'hidden') => storage.setState({ settings: settingsParse({
    collectionColumnPreferencesV1: {
      [SERVICES_APPS_COLLECTION_ID]: { orderedIds: ['state', requests, 'lastDeploy'], placements: { [requests]: placement } },
    },
  }) });
  setRequests('pinned');
  const items: EnvironmentItem[] = Array.from({ length: 60 }, (_, index) => ({
    environment: createDeploymentEnvironmentHeaderV1({
      id: `window-app-${index}`, serverId, projectSourceId: 'window-project', telemetryMachineId: 'collector',
    }),
    title: `Window App ${index}`,
    currentDeployment: createDeploymentReceiptHeaderV1({ state: 'succeeded' }),
  }));
  const listeners = new Set<() => void>();
  let window = { top: 0, bottom: 160 };
  const tracker = {
    onScroll() {}, onLayout() {}, onContentSizeChange() {},
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getWindow: () => window, measureSpan: async () => ({ top: 0 }), invalidateLayout() {}, getLayoutRevision: () => 0,
  };

  function Rows() {
    const lifetime = useServerCredentialAccountScopeBindings([serverId]).get(serverId) ?? null;
    const fallback = declarations.useAppShellPluginUiProjection(value => value);
    return lifetime ? <declarations.AppShellPluginUiProjectionValueProvider
      value={{ ...fallback, phase: 'current', accountLifetime: lifetime, pluginUiProjection: projection }}>
      <PluginUiScrollActivityProvider tracker={tracker}>
        <AllDeploymentsGroups items={items} serverId={serverId} lifetime={lifetime} columns={columns} />
      </PluginUiScrollActivityProvider>
    </declarations.AppShellPluginUiProjectionValueProvider> : null;
  }

  const demands = await import('@/components/plugins/surfaces/pluginMountedResourceDemand');
  const createDemand = demands.createPluginMountedResourceDemand;
  const mounted = new Set<string>();
  const instrument = vi.spyOn(demands, 'createPluginMountedResourceDemand').mockImplementation(<Demand, Value>() => {
    const owner = createDemand<Demand, Value>();
    return { ...owner, mount(key: string, demand: Demand) {
      const dispose = owner.mount(key, demand);
      if (key.includes(requests)) mounted.add(key);
      return () => { dispose(); mounted.delete(key); };
    } };
  });
  try {
    const screen = await renderScreen(<Rows />);
    const renderedRows = () => screen.findAll(node => typeof node.type === 'string'
      && /^all-deployments\.row\.window-app-\d+$/.test(node.props.testID ?? ''))
      .map(node => String(node.props.testID).slice('all-deployments.row.'.length));
    const requestedIds = () => [...mounted].map(key => JSON.parse(key)[2]).sort();
    await vi.waitFor(() => expect(mounted.size).toBeGreaterThan(0));
    const first = renderedRows();
    expect(first).toContain('window-app-0');
    expect(first).not.toContain('window-app-59');
    expect(requestedIds()).toEqual([...first].sort());
    expect(first).toEqual(items.map(item => item.environment.id).filter(id => first.includes(id)));
    const columnsOfFirst = screen.findAll(node => typeof node.type === 'string'
      && node.props.testID?.startsWith('all-deployments.row.window-app-0:column:'))
      .map(node => node.props.testID.split(':column:')[1]);
    expect(columnsOfFirst.slice(0, 3)).toEqual(['state', requests, 'lastDeploy']);
    expect(screen.findByTestId('all-deployments.row.window-app-0')?.props.onPress).toBeTypeOf('function');

    await act(async () => { window = { top: 1600, bottom: 1760 }; for (const listener of listeners) listener(); });
    const afterScroll = renderedRows();
    expect(afterScroll.some(id => !first.includes(id))).toBe(true);
    // The roving tab stop stays mounted even after the visible window moves.
    expect(afterScroll).toContain('window-app-0');
    expect(requestedIds()).not.toContain('window-app-0');
    expect(requestedIds()).toEqual(afterScroll.filter(id => id !== 'window-app-0').sort());
    expect(afterScroll).toEqual(items.map(item => item.environment.id).filter(id => afterScroll.includes(id)));
    await act(async () => setRequests('hidden'));
    expect(mounted.size).toBe(0);
    expect(renderedRows()).toEqual(afterScroll);
    await screen.unmount();
  } finally { instrument.mockRestore(); }
});

it('subscribes to extension declarations only when the Environment rows opt in', async () => {
  const items: EnvironmentItem[] = [
    { environment: createDeploymentEnvironmentHeaderV1({ id: 'machine-app', serverId: 'services' }), title: 'Machine app' },
  ];
  const subscribe = vi.spyOn(declarations, 'useAppShellPluginUiDeclarationSources');
  try {
    const machine = await renderScreen(<AllDeploymentsGroups items={items} serverId="services" lifetime={null} hereMachine />);
    expect(machine.findByTestId('all-deployments.row.machine-app')).not.toBeNull();
    expect(subscribe).not.toHaveBeenCalled();
    await machine.unmount();

    await renderScreen(<AllDeploymentsGroups items={items} serverId="services" lifetime={null}
      columns={{ collectionId: SERVICES_APPS_COLLECTION_ID }} />);
    expect(subscribe).toHaveBeenCalled();
  } finally {
    subscribe.mockRestore();
  }
});

it.each([4, 40])('a Workflow name arriving for one latest deploy redraws that row only (%i rows)', async (count) => {
  const serverId = await homes.addHome({ name: 'Services', serverUrl: 'https://services-authors.test', accountId: 'viewer' });
  const scope = { serverId, accountId: 'viewer' };
  storage.setState({ profileScope: scope, users: {}, workflowRunsById: {}, sessionListRowsByServerId: {} });
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
  const runs = Array.from({ length: count }, (_, index) => createWorkflowRunSummaryFixture({ id: `run-${index}`, ownerAccountId: 'viewer' }));
  homes.answer(serverId, '/v3/automations/runs/workflow-storage', { body: await createWorkflowRunListStorageFixture({ runs,
    definition: createWorkflowDefinitionFixture({
    blocks: [{ kind: 'wait', id: 'approve', document: { text: 'Approve deploy', references: [], attachments: [] } }] }), metadata: { title: 'Nightly deploy' } }) });
  const items: EnvironmentItem[] = runs.map((run, index) => ({
    environment: createDeploymentEnvironmentHeaderV1({ id: `environment-${index}`, serverId, projectSourceId: 'storefront' }),
    title: `Environment ${index}`,
    projectSourceName: 'Storefront',
    currentDeployment: { ...createDeploymentReceiptHeaderV1({ state: 'succeeded' }), actor: { actorKind: 'workflow', runId: run.id } },
  }));
  function Rows() {
    const lifetime = useServerCredentialAccountScopeBindings([serverId]).get(serverId) ?? null;
    return lifetime ? <AllDeploymentsGroups items={items} serverId={serverId} lifetime={lifetime} /> : null;
  }
  const screen = await renderScreen(<Rows />);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('Nightly deploy'), { timeout: 15_000 });
  marks.renders = 0;

  await act(async () => storage.getState().upsertWorkflowRuns([
    workflowRunRowFromSummary({ ...runs[0]!, revision: 2 }, { kind: 'available', value: { title: 'Renamed deploy' } }),
  ], scope));

  expect(screen.getTextContent()).toContain('Renamed deploy');
  expect(marks.renders).toBe(1);
});

it('lets the row title wrap at narrow phone widths and keeps one line beside desktop columns', async () => {
  const items: EnvironmentItem[] = [
    {
      environment: createDeploymentEnvironmentHeaderV1({ id: 'acme-prod', serverId: 'services', projectSourceId: 'acme' }),
      title: 'Production',
      projectSourceName: 'Acme Web App',
      currentDeployment: createDeploymentReceiptHeaderV1({ state: 'succeeded' }),
    },
  ];
  const screen = await renderScreen(<AllDeploymentsGroups items={items} serverId="services" lifetime={null} />);
  const table = screen.findHostByTestId('all-deployments.table:stage');
  expect(table).not.toBeNull();

  expect(screen.getTextContent()).toContain('Acme Web App · Production');
  const title = () => screen.findAllByType(HappierText).find(node => node.props.variant === 'label');
  // The title truncates to one line when it shares the row with fitted columns.
  await act(async () => {
    table!.props.onLayout?.({ nativeEvent: { layout: { width: 960, height: 100, x: 0, y: 0 } } });
  });
  expect(title()?.props.numberOfLines).toBe(1);

  // The resting phone row gives an authored name room to wrap.
  await act(async () => {
    table!.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 100, x: 0, y: 0 } } });
  });
  expect(title()).toBeDefined();
  expect(title()?.props.numberOfLines).not.toBe(1);
  await screen.unmount();
});

it.each([4, 40])('one Environment health arrival redraws that row only (%i rows)', async (count) => {
  const items: EnvironmentItem[] = Array.from({ length: count }, (_, index) => ({
    environment: createDeploymentEnvironmentHeaderV1({ id: `environment-${index}`, serverId: 'services', projectSourceId: 'storefront' }),
    title: `Environment ${index}`,
    projectSourceName: 'Storefront',
  }));
  const tree = (rows: readonly EnvironmentItem[]) => <AllDeploymentsGroups items={rows} serverId="services" lifetime={null} />;
  const screen = await renderScreen(tree(items));
  const first = items[0]!;
  const changed: EnvironmentItem = { ...first, healthAggregate: {
    v: 1, environmentId: first.environment.id, targetLinkId: 'runtime-link', protection: first.environment.protection,
    status: 'down', n: 1, down: 1, degraded: 0, unknown: 0, members: [], affectedMachineIds: ['machine-0'],
    edgeUnreachable: false, authoritativeRecovery: false,
  } };
  expect(marks.renders).toBeGreaterThan(1);
  marks.renders = 0;

  await screen.update(tree([changed, ...items.slice(1)]));

  expect(screen.findByTestId('all-deployments.row.environment-0')?.props.accessibilityLabel).toContain('Down');
  expect(marks.renders).toBe(1);
});
