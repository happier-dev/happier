import { expect, it, vi } from 'vitest';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { createServiceColumnSource } from '../../../../../../packages/plugin-sdk/fixtures/external-targeted-packages/list-extension-source';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { resolveHappierCollectionTableColumns } from '@happier-dev/plugin-ui/presentation';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { deploymentEnvironmentColumns } = await import('./deploymentEnvironmentColumns');

it('Services admits public service columns under qualified field identity without acquiring their Resource', () => {
  let reads = 0;
  const source = createServiceColumnSource(() => reads++);
  const manifest = PluginManifestV2Schema.parse(source.manifest);
  const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined, {
    id: manifest.id, displayName: resolvePluginLocalizedStringV2Text(manifest.displayName), version: manifest.version, enabled: true,
    source: { kind: 'bundled', locator: manifest.id },
  });
  const columns = deploymentEnvironmentColumns(false, projection);
  expect(columns.map(column => column.key)).toEqual(['lastDeploy', 'runsOn', 'com.acme.requests/requests', 'state']);
  expect(columns.at(2)).toMatchObject({ title: 'Requests', subtitle: '24 h', source: resolvePluginLocalizedStringV2Text(manifest.displayName),
    minWidth: 112, align: 'end', priority: 20, defaultHidden: true });
  expect(deploymentEnvironmentColumns(false, normalizePluginInstalledUiDeclarations({})).map(column => column.key))
    .toEqual(['lastDeploy', 'runsOn', 'state']);
  expect(reads).toBe(0);
});

it('keeps State ahead of Requests when the Services columns narrow', () => {
  const manifest = PluginManifestV2Schema.parse(createServiceColumnSource(() => {}).manifest);
  const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined, {
    id: manifest.id, displayName: resolvePluginLocalizedStringV2Text(manifest.displayName), version: manifest.version, enabled: true,
    source: { kind: 'bundled', locator: manifest.id },
  });
  const columns = [
    { key: 'title', minWidth: 200, priority: 0, flex: true },
    ...deploymentEnvironmentColumns(false, projection),
  ];
  const gap = 8;
  const visible = (availableWidth: number) => resolveHappierCollectionTableColumns({
    columns, availableWidth, gap,
  }).map(column => column.key);
  expect(visible(850)).toContain('com.acme.requests/requests');
  expect(visible(350)).toEqual(['title', 'state']);
});

it('fits a service contribution with omitted width and priority using the Collection column defaults', () => {
  const authored = createServiceColumnSource().manifest;
  const manifest = PluginManifestV2Schema.parse(authored);
  const declarations = projectPluginPortableUiDeclarationsV1(manifest);
  const projection = normalizePluginInstalledUiDeclarations(declarations);
  const extension = Object.values(projection.listExtensionsById)[0]!;
  const field = extension.listExtension.filterFields![0]!;
  const withoutLayout = {
    ...projection,
    listExtensionsById: {
      [extension.id]: { ...extension, listExtension: { ...extension.listExtension, filterFields: [{
        ...field, column: { title: 'Requests' },
      }] } },
    },
  };
  const columns = [
    { key: 'title', minWidth: 200, priority: 0, flex: true },
    ...deploymentEnvironmentColumns(true, withoutLayout),
  ];
  const visible = (availableWidth: number) => resolveHappierCollectionTableColumns({
    columns, availableWidth, gap: 8,
  }).map(column => column.key);
  expect(visible(700)).toContain('com.acme.requests/requests');
  expect(visible(350)).toEqual(['title', 'state']);
});

it('keeps built-in desktop columns compact so the Environment name keeps room without dead space before State (AP2)', () => {
  const builtin = deploymentEnvironmentColumns(false);
  const byKey = new Map(builtin.map(column => [column.key, column.minWidth]));
  const totalFixedWidth = builtin.reduce((sum, column) => sum + column.minWidth, 0);
  // Built-in Last deploy + Runs on + State columns stay compact instead of claiming ~472 px of mostly empty air.
  expect(byKey.get('lastDeploy')).toBeLessThanOrEqual(124);
  expect(byKey.get('runsOn')).toBeLessThanOrEqual(120);
  expect(byKey.get('state')).toBeLessThanOrEqual(112);
  expect(totalFixedWidth).toBeLessThanOrEqual(356);
});
