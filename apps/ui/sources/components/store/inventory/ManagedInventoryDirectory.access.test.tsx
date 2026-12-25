import * as React from 'react';
import { act } from 'react-test-renderer';
import { Pressable, Text } from 'react-native';
import { afterEach, expect, it } from 'vitest';
import { DOCKER_ENGINE_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { createPluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { patchInboxArtifactOrder, projectInboxArtifactItems, readInboxArtifactEntry } from '@/sync/domains/artifacts/inboxArtifacts';
import { collectManagedInventoryAttention } from './inventoryAttention';
import { inventoryKindWord } from './inventoryRows';
import type { InstalledPluginRow } from '../catalog/storeKinds';
import { t } from '@/text';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSkillsSurfaceItem } from '@/dev/testkit/harness/skillsSurfaceHarness';
import { DestinationInstanceContext, type DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';
import { storage } from '@/sync/domains/state/storageStore';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ManagedInventorySections } from './ManagedInventorySections';
import { ManagedInventoryDirectory } from './ManagedInventoryDirectory';
import type { ManagedInventoryView } from './useManagedInventory';
import type { InstalledSoftwareRow } from '../catalog/storeSoftwareInstalled';
import type { InstalledAppsResult } from '../catalog/storeApps';
import { PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { projectThemeLibraryEntry } from '@/theme/profiles/themeProfilePresentation';
import { projectInstalledStoreThemeRows } from '../catalog/storeThemes';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';

afterEach(() => standardCleanup());

it('names Review attention by its decision and subject in Installed Needs you', async () => {
  const scope = { serverId: 'inventory-home', accountId: 'viewer' };
  const input = { scope, machine: null, projectKey: null };
  const installed = createPluginAccountAvailabilityReader({ scope, snapshot: {
    availabilityCursor: 1, intentReads: [], snapshots: [], materializations: [{
      serverIdentityId: scope.serverId, machineId: 'desktop', materializationId: 'local-review',
      pluginId: 'acme.review', version: '1.0.0', sourceClass: 'localPath', portableRelease: false,
      enabled: true, trustState: 'trusted', observedAt: 1, uiArtifacts: [],
    }], inventoryComplete: true,
  } }).readInstalledPlugins();
  if (installed.kind !== 'available' || !installed.plugins[0]) throw new Error('Expected the installed plugin');
  const plugin = installed.plugins[0];
  const rows: readonly InstalledPluginRow[] = [{ kind: 'plugin', key: 'plugin:review', scope,
    native: plugin, installations: plugin.installations }];
  const artifacts = [
    createAccountNoticeArtifactFixture({ id: 'review', ownerAccountId: scope.accountId, sourceServerId: scope.serverId,
      header: { title: 'Review the totals', type: 'decision', reviewAttention: { requestedVerdict: true, subjectKind: 'pull_request' } } }),
    createAccountNoticeArtifactFixture({ id: 'decision', ownerAccountId: scope.accountId, sourceServerId: scope.serverId,
      header: { title: 'Choose a revision', type: 'decision', reviewAttention: { requestedVerdict: false, subjectKind: 'comparison' } } }),
    createAccountNoticeArtifactFixture({ id: 'plugin', ownerAccountId: scope.accountId, sourceServerId: scope.serverId,
      header: { title: 'Check the source', type: 'blocked', body: 'Check the connection' } }),
  ];
  const noticeEntries = artifacts.map(artifact => ({ next: readInboxArtifactEntry(artifact)! }));
  const { openAccountNotices } = projectInboxArtifactItems(patchInboxArtifactOrder([], noticeEntries), scope.accountId);
  const attention = collectManagedInventoryAttention({ query: input, rows, notices: openAccountNotices, machines: [], capabilities: [] });
  const empty = { rows: [], coverage: 'available' } as const;
  const navigation: InstalledAppsResult['navigation'] = { hasNextPage: false, hasPreviousPage: false,
    nextPage() {}, previousPage() {}, refresh: async () => {} };
  const inventory: ManagedInventoryView = {
    rows, attention, coverage: 'complete', loading: false, noticeSource: null,
    families: { app: { ...empty, navigation }, theme: { ...empty, appliesToScope: true },
      asset: { ...empty, appliesToScope: true }, browserExtension: empty, mcpServer: empty, skill: empty,
      agent: empty, provider: empty, plugin: { ...empty, rows }, software: empty },
    operationalFamilies: { watchedService: empty, setup: empty, configuredCheck: empty,
      configuredBackup: { ...empty, navigation } },
  };
  const screen = await renderScreen(
    <ManagedInventorySections inventory={inventory} input={input} groupBy="kind" openKey={null} onOpenChange={() => {}}>
      {state => <ItemList><ManagedInventoryDirectory state={state} input={input} groupBy="kind"
        columns={1} preview={4} testIDPrefix="installed" /></ItemList>}
    </ManagedInventorySections>,
  );
  const notice = (id: string) => screen.findAllByTestId(`installed.needs.notice:${scope.serverId}:${id}`)
    .find(node => 'qualifier' in node.props)?.props;
  expect(notice('review')).toMatchObject({ title: 'Review the totals', qualifier: undefined,
    description: `${t('reviewWalkthrough.detail.requestedFromYou')} · ${t('reviewWalkthrough.collection.subjectPullRequest')}` });
  expect(notice('decision')).toMatchObject({ title: 'Choose a revision', qualifier: undefined,
    description: `${t('reviewWalkthrough.collection.needsYourDecision')} · ${t('reviewWalkthrough.collection.subjectComparison')}` });
  expect(notice('plugin')).toMatchObject({ title: 'Check the source', qualifier: inventoryKindWord('plugin'),
    description: 'Check the connection' });
});

it('returns from a Skill detail to the expanded Installed row after releasing hidden inventory', async () => {
  const scope = { serverId: 'inventory-home', accountId: 'viewer' };
  const input = { scope, machine: null, projectKey: null };
  const rows = Array.from({ length: 5 }, (_, index) => {
    const key = `phone-skill-${index + 1}`;
    return { kind: 'skill' as const, scope, key, reach: [], native: createSkillsSurfaceItem(key) };
  });
  const empty = { rows: [], coverage: 'available' } as const;
  const pagination: InstalledAppsResult['navigation'] = { hasNextPage: false, hasPreviousPage: false,
    nextPage() {}, previousPage() {}, refresh: async () => {} };
  const inventory: ManagedInventoryView = {
    families: { app: { ...empty, navigation: pagination }, theme: { ...empty, appliesToScope: true },
      asset: { ...empty, appliesToScope: true }, browserExtension: empty, mcpServer: empty,
      skill: { ...empty, rows }, agent: empty, provider: empty, plugin: empty, software: empty },
    operationalFamilies: { watchedService: empty, setup: empty, configuredCheck: empty,
      configuredBackup: { ...empty, navigation: pagination } },
    rows, coverage: 'complete', loading: false, attention: [], noticeSource: null,
  };
  const coveredInventory: ManagedInventoryView = {
    ...inventory, rows: [], families: { ...inventory.families, skill: empty },
  };
  function PhoneNavigationHost() {
    const [detail, setDetail] = React.useState<{ href: string; retain: boolean } | null>(null);
    // At the navigation boundary, a regular push replaces the mounted preview.
    const navigation: DestinationNavigation = {
      push: href => setDetail({ href: String(href), retain: false }),
      pushRetainingCurrent: href => setDetail({ href: String(href), retain: true }),
      replace: href => setDetail({ href: String(href), retain: false }),
      back: () => setDetail(null),
    };
    return <>
      {(!detail || detail.retain) && <DestinationInstanceContext.Provider value={{
        tabId: 'installed', ref: { kind: 'plugins', params: {} }, pathname: '/plugins',
        visible: detail === null, focused: detail === null, isFocused: () => detail === null, navigation,
      }}>
        <ManagedInventorySections inventory={detail ? coveredInventory : inventory}
          input={input} groupBy="kind" openKey={null} onOpenChange={() => {}}>
          {state => <ItemList><ManagedInventoryDirectory state={state} input={input} groupBy="kind"
            columns={1} preview={4} testIDPrefix="installed" /></ItemList>}
        </ManagedInventorySections>
      </DestinationInstanceContext.Provider>}
      {detail && <Pressable testID="detail.back" onPress={() => navigation.back()}><Text>{detail.href}</Text></Pressable>}
    </>;
  }
  const screen = await renderScreen(<PhoneNavigationHost />);
  const selected = 'installed.section.skill.row.phone-skill-5';
  expect(screen.findHostByTestId('installed.section.skill.all')).not.toBeNull();
  await screen.pressByTestIdAsync('installed.section.skill.all');
  await screen.pressByTestIdAsync(selected);
  expect(screen.findHostByTestId('detail.back')).not.toBeNull();
  expect(screen.getTextContent()).toContain('/settings/skills/phone-skill-5');
  expect(screen.findHostByTestId(selected)).toBeNull();
  await screen.pressByTestIdAsync('detail.back');
  expect(screen.findHostByTestId(selected)).not.toBeNull();
});

it.each([false, true])('offers Docker removal only for manageable installations (Machine door: %s)', async (machineDoor) => {
  const scope = { serverId: 'inventory-home', accountId: 'viewer' };
  const previous = storage.getState();
  const publish = (role: 'use' | 'manage' | null) => {
    const machines = role ? [createMachineFixture({ id: 'shared-machine', isShared: true,
      access: { role, resourceMode: 'plain', accessState: 'ready', custodian: { accountId: 'owner', displayName: 'Owner' } } })] : [];
    storage.setState({ machineListByServerId: { [scope.serverId]: machines } });
  };
  const row: InstalledSoftwareRow = { kind: 'software', subject: 'recipe', key: 'docker', scope,
    presentation: { title: 'Docker Engine' }, native: { ref: DOCKER_ENGINE_RECIPE_REF_V1, inputs: {} },
    installations: [{ machineId: 'shared-machine', observation: null }] };
  const empty = { rows: [], coverage: 'available' } as const;
  const appNavigation: InstalledAppsResult['navigation'] = { hasNextPage: false, hasPreviousPage: false,
    nextPage: () => undefined, previousPage: () => undefined, refresh: async () => {} };
  const inventory: ManagedInventoryView = {
    families: { app: { ...empty, navigation: appNavigation }, theme: { ...empty, appliesToScope: !machineDoor }, asset: { ...empty, appliesToScope: !machineDoor }, browserExtension: empty, mcpServer: empty, skill: empty, agent: empty,
      provider: empty, plugin: empty, software: { rows: [row], coverage: 'available' } },
    operationalFamilies: { watchedService: empty, setup: empty, configuredCheck: empty, configuredBackup: { ...empty, navigation: appNavigation } },
    rows: [row], coverage: 'complete', loading: false, attention: [], noticeSource: null,
  };
  const input = { scope, projectKey: null,
    machine: machineDoor ? { serverIdentityId: scope.serverId, machineId: 'shared-machine' } : null };
  publish('use');
  const screen = await renderScreen(
    <ManagedInventorySections inventory={inventory} input={input} groupBy="kind" openKey={null} onOpenChange={() => {}}>
      {state => <ItemList><ManagedInventoryDirectory state={state} input={input} groupBy="kind"
        columns={machineDoor ? 1 : 2} preview={4} testIDPrefix="inventory" /></ItemList>}
    </ManagedInventorySections>,
  );
  try {
    // Removal sits behind the row's "…" menu, offered only to a manager of an installed Machine.
    const remove = () => screen.findAllByTestId('inventory.section.software.row.docker.more')
      .filter(node => typeof node.type === 'string');
    expect(screen.getTextContent()).toContain('Docker Engine');
    expect(remove()).toHaveLength(0);
    await act(async () => publish('manage'));
    expect(remove().length).toBeGreaterThan(0);
    await act(async () => publish('use'));
    expect(remove()).toHaveLength(0);
    await act(async () => publish(null));
    expect(remove()).toHaveLength(0);
  } finally {
    await screen.unmount();
    storage.setState({ machineListByServerId: previous.machineListByServerId });
  }
});

it.each([1, 2] as const)('windows all installed theme listings in the physical page (%s columns)', async (columns) => {
  const scope = { serverId: 'theme-inventory', accountId: 'viewer' };
  const entries = Array.from({ length: 200 }, (_, index) => {
    const parsed = parseThemeProfileDocument({ schemaVersion: 1, id: `store-window-${index}`, name: `Theme ${index}`,
      createdAt: '2026-11-17', updatedAt: '2026-11-17', base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} },
      source: { kind: 'store', contributionId: 'dark', provenance: { sourceId: 'catalog', format: 'happier-catalog',
        sourceUrl: 'https://catalog.example.test', itemId: `theme-${index}`, ref: { kind: 'version', version: '1' }, importedAt: 0 } } });
    if (!parsed.ok) throw new Error('Invalid theme fixture');
    return projectThemeLibraryEntry(parsed.document);
  });
  const rows = projectInstalledStoreThemeRows(entries, scope);
  const empty = { rows: [], coverage: 'available' } as const;
  const navigation: InstalledAppsResult['navigation'] = { hasNextPage: false, hasPreviousPage: false,
    nextPage() {}, previousPage() {}, refresh: async () => {} };
  const inventory: ManagedInventoryView = {
    families: { app: { ...empty, navigation }, theme: { rows, coverage: 'available', appliesToScope: true }, asset: { ...empty, appliesToScope: true }, browserExtension: empty,
      mcpServer: empty, skill: empty, agent: empty, provider: empty, plugin: empty, software: empty },
    operationalFamilies: { watchedService: empty, setup: empty, configuredCheck: empty, configuredBackup: { ...empty, navigation } },
    rows, coverage: 'complete', loading: false, attention: [], noticeSource: null,
  };
  const input = { scope, machine: null, projectKey: null };
  // Coordinates are the platform boundary: the actual directory and page windowing stay real.
  let window = { top: 0, bottom: 240 };
  const listeners = new Set<() => void>();
  const tracker: PluginUiScrollActivityTracker = { onScroll() {}, onLayout() {}, onContentSizeChange() {},
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getWindow: () => window, measureSpan: async () => ({ top: 0 }), invalidateLayout() {}, getLayoutRevision: () => 0 };
  const screen = await renderScreen(
    <ManagedInventorySections inventory={inventory} input={input} groupBy="kind" openKey={null} onOpenChange={() => {}}>
      {state => <ItemList><PluginUiScrollActivityProvider tracker={tracker}>
        <ManagedInventoryDirectory state={state} input={input} groupBy="kind" columns={columns} preview={4} testIDPrefix="themes" />
      </PluginUiScrollActivityProvider></ItemList>}
    </ManagedInventorySections>,
  );
  const id = (key: string) => `themes.section.theme.row.${key}`;
  const mounted = () => rows.filter(row => screen.findAllHostsByTestId(id(row.key)).length > 0);
  expect(mounted()).toHaveLength(4);
  await screen.pressByTestIdAsync('themes.section.theme.all');
  expect(screen.findHostByTestId('themes.section.theme.paging.fewer')).not.toBeNull();
  await reportCollectionLayout(screen.root, 'themes.section.theme.rows', { width: 900, height: 240 });
  expect(mounted()).toHaveLength(columns === 1 ? 5 : 8);
  const lastLine = Math.floor((rows.length - 1) / columns);
  const offset = lastLine * (HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight + (columns === 2 ? 16 : 0));
  await act(async () => { window = { top: offset, bottom: offset + 240 }; listeners.forEach(listener => listener()); });
  expect(mounted().length).toBeLessThan(rows.length);
  expect(screen.findAllHostsByTestId(id(rows.at(-1)!.key)).length).toBeGreaterThan(0);
  await act(async () => { window = { top: 0, bottom: 240 }; listeners.forEach(listener => listener()); });
  await screen.pressByTestIdAsync('themes.section.theme.fewer');
  expect(mounted()).toHaveLength(4);
});

it('does not reserve empty family sections while the cold inventory is unknown or after it settles', async () => {
  const scope = { serverId: 'cold-inventory', accountId: 'viewer' };
  const input = { scope, machine: null, projectKey: null };
  const empty = { rows: [], coverage: 'available' } as const;
  const navigation: InstalledAppsResult['navigation'] = { hasNextPage: false, hasPreviousPage: false,
    nextPage() {}, previousPage() {}, refresh: async () => {} };
  const inventory = (loading: boolean): ManagedInventoryView => ({
    families: { app: { ...empty, navigation },
      theme: { rows: [], coverage: loading ? 'loading' : 'available', appliesToScope: true },
      asset: { rows: [], coverage: loading ? 'loading' : 'available', appliesToScope: true },
      browserExtension: { ...empty, continuation: async () => {} },
      mcpServer: empty, skill: empty, agent: empty, provider: empty, plugin: empty, software: empty },
    operationalFamilies: { watchedService: empty, setup: empty, configuredCheck: empty, configuredBackup: { ...empty, navigation } },
    rows: [], coverage: loading ? 'partial' : 'complete', loading, attention: [], noticeSource: null,
  });
  const render = (loading: boolean) => <ManagedInventorySections inventory={inventory(loading)} input={input}
    groupBy="kind" openKey={null} onOpenChange={() => {}}>
    {state => <ItemList><ManagedInventoryDirectory state={state} input={input} groupBy="kind" columns={2}
      preview={4} testIDPrefix="cold" /></ItemList>}
  </ManagedInventorySections>;
  const screen = await renderScreen(render(true));
  for (const kind of ['theme', 'asset', 'browserExtension']) {
    expect(screen.findHostByTestId(`cold.section.${kind}`)).toBeNull();
  }
  await screen.update(render(false));
  for (const kind of ['theme', 'asset', 'browserExtension']) {
    expect(screen.findHostByTestId(`cold.section.${kind}`)).toBeNull();
  }
});

it('keeps an additive continuation in place and shows progress until its page settles', async () => {
  const scope = { serverId: 'pending-inventory-page', accountId: 'viewer' };
  const input = { scope, machine: null, projectKey: null };
  const empty = { rows: [], coverage: 'available' } as const;
  const navigation: InstalledAppsResult['navigation'] = { hasNextPage: false, hasPreviousPage: false,
    nextPage() {}, previousPage() {}, refresh: async () => {} };
  let settle!: () => void;
  const pending = new Promise<void>(resolve => { settle = resolve; });
  const inventory: ManagedInventoryView = {
    families: { app: { ...empty, navigation }, theme: { ...empty, appliesToScope: true }, asset: { ...empty, appliesToScope: true },
      browserExtension: empty, mcpServer: empty, skill: empty, agent: empty, provider: empty, plugin: empty, software: empty },
    operationalFamilies: { watchedService: empty, setup: empty,
      configuredCheck: { rows: [], coverage: { partial: 'automation_page' }, continuation: () => pending },
      configuredBackup: { ...empty, navigation } },
    rows: [], coverage: 'partial', loading: false, attention: [], noticeSource: null,
  };
  const screen = await renderScreen(<ManagedInventorySections inventory={inventory} input={input}
    groupBy="kind" openKey={null} onOpenChange={() => {}}>
    {state => <ItemList><ManagedInventoryDirectory state={state} input={input} groupBy="kind" columns={2}
      preview={4} testIDPrefix="pending" /></ItemList>}
  </ManagedInventorySections>);
  const more = () => screen.findAllByTestId('pending.section.configuredCheck.more').find(node => 'title' in node.props)!;
  expect(more().props.destination).not.toBe(true);
  await act(async () => { more().props.onPress(); });
  expect(more().props.loading).toBe(true);
  expect(more().props.disabled).toBe(true);
  await act(async () => { settle(); });
  expect(more().props.loading).toBe(false);
});
