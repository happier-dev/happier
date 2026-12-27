import { expect, it, vi } from 'vitest';
import { UI_DATABASE_OPEN_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { normalizePluginUiSubPathV1, type PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { invokeOpenWorkbench } from './openWorkbench.js';
import { openEnvironmentWorkbenchPage } from './openWorkbenchPage.js';
import { decodeWorkbenchSubPath } from './subPath.js';
import { WORKBENCH_PAGE_ARTIFACT_ID, WORKBENCH_PAGE_VIEW_ID } from './views.js';

it('registers the default SQLite viewers on singleton Workbench destinations', () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('Invalid Workbench manifest');
  for (const kind of ['project', 'session']) {
    const viewer = parsed.manifest.contributes.openableContentViewers?.find(item => item.destination === `sqlite-${kind}-file`);
    expect(viewer).toMatchObject({ extensions: ['.sqlite', '.db', '.sqlite3'], defaultForExtensions: true });
    const view = parsed.manifest.contributes.ui?.views?.find(item => item.id === viewer?.destination);
    expect(view).toMatchObject({ container: 'detailsTab', instancePolicy: 'singleton', target: { kind } });
  }
});

it('declares a safe client Action for opening a discovered database', () => {
  const declaration = PLUGIN_MANIFEST.contributes.actions?.find(
    action => action.id === databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1),
  );
  expect(declaration).toMatchObject({
    execution: { target: 'client', client: { artifactId: WORKBENCH_PAGE_ARTIFACT_ID, exportName: 'activate' } },
    dangerLevel: 'safe',
    readOnly: true,
    surfaces: expect.arrayContaining(['agent', 'ui']),
    inputSchema: expect.any(Object),
    resultSchema: expect.any(Object),
  });
});

it('opens the selected deployment database in the declared Environment scope without an installation address', async () => {
  const parsed = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsed.ok) throw new Error('Invalid Workbench manifest');
  const views = parsed.manifest.contributes.ui?.views ?? [];
  const target = {
    kind: 'deployment_service',
    environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
    deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'database', database: 'app',
  } as const;
  const descriptor = { ...createDatabaseDescriptorV1Fixture(), target };
  const openSurface: PluginUiHostApi['openSurface'] = async (id, _input, options) => {
    expect(views.find(view => view.id === id)).toMatchObject({
      container: 'appPage',
      target: { kind: 'deploymentEnvironment' },
      renderer: views.find(view => view.id === WORKBENCH_PAGE_VIEW_ID)?.renderer,
    });
    expect(decodeWorkbenchSubPath(options?.subPath)).toMatchObject({
      target, place: { mode: 'console' }, root: false,
    });
  };
  await expect(openEnvironmentWorkbenchPage({ openSurface }, descriptor, { mode: 'console' }))
    .resolves.toMatchObject({ status: 'opened' });
});

it('opens the addressed database and relation through the existing navigation host', async () => {
  const descriptor = createDatabaseDescriptorV1Fixture();
  const place = { mode: 'data', relation: { schema: 'public', name: 'orders/archived' } };
  const openSurface = vi.fn<PluginUiHostApi['openSurface']>().mockResolvedValue(undefined);
  const signal = new AbortController().signal;
  const result = await invokeOpenWorkbench({ descriptor, place }, { ui: { openSurface }, signal });
  expect(result.status).toBe('opened');
  if (result.status !== 'opened') throw new Error('Workbench did not open');
  const { serverId, machineId, installationId } = descriptor.placement;
  const prefix = `~run-on/${serverId}/${machineId}/${installationId}/`;
  expect(result.subPath.startsWith(prefix)).toBe(true);
  // The address names the database, so a page that cannot reach it still says which one it is (lab dbFind/offline).
  expect(decodeWorkbenchSubPath(result.subPath.slice(prefix.length))).toEqual({
    target: descriptor.target, display: { engine: 'postgresql', label: 'Database', origin: 'api' }, place, root: false,
  });
  const options = openSurface.mock.calls[0]?.[2];
  expect(openSurface.mock.calls[0]).toEqual([WORKBENCH_PAGE_VIEW_ID, undefined, { subPath: result.subPath, backLocation: expect.any(String), signal }]);
  // Back from the place reaches the same database's root, the rail a phone shows.
  expect(decodeWorkbenchSubPath(options!.backLocation!.slice(prefix.length))).toMatchObject({ target: descriptor.target, root: true });
  expect(() => invokeOpenWorkbench({ descriptor, place: { mode: 'other' } }, { ui: { openSurface }, signal })).toThrow();
  await expect(invokeOpenWorkbench({ descriptor }, { ui: { openSurface }, signal: AbortSignal.abort() })).resolves.toEqual({ status: 'unavailable' });
  expect(openSurface).toHaveBeenCalledTimes(1);
});

it('opens a database found in a checkout with a long path at an address the host accepts', async () => {
  const target = {
    kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
    workspace: { serverId: 'home', workspaceId: 'worktree', machineId: 'machine', rootPath: `/${'a'.repeat(479)}` },
    source: { kind: 'service', serviceId: `project-service:${'b'.repeat(64)}`, variable: 'DATABASE_URL' },
  } as const;
  const openSurface = vi.fn<PluginUiHostApi['openSurface']>().mockResolvedValue(undefined);
  const result = await invokeOpenWorkbench({ descriptor: { ...createDatabaseDescriptorV1Fixture(), target } },
    { ui: { openSurface }, signal: new AbortController().signal });
  if (result.status !== 'opened') throw new Error('Workbench did not open');
  expect(normalizePluginUiSubPathV1(result.subPath)).toBe(result.subPath);
  expect(decodeWorkbenchSubPath(result.subPath.split('/').slice(4).join('/'))).toMatchObject({ target, display: { label: 'Database' } });
});

it('opens an addressed SQLite file through the same Workbench page without a discovered descriptor', async () => {
  const target = {
    kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
    workspace: { serverId: 'home', workspaceId: 'worktree', machineId: 'machine', rootPath: '/worktree' },
    source: { kind: 'sqlite_file', path: 'fixtures/sample.db' },
  } as const;
  const openSurface = vi.fn<PluginUiHostApi['openSurface']>().mockResolvedValue(undefined);
  const signal = new AbortController().signal;
  const result = await invokeOpenWorkbench({ target }, { ui: { openSurface }, signal });
  expect(result.status).toBe('opened');
  if (result.status !== 'opened') throw new Error('Workbench did not open');
  const prefix = '~run-on/home/machine/installation/';
  expect(result.subPath.startsWith(prefix)).toBe(true);
  expect(decodeWorkbenchSubPath(result.subPath.slice(prefix.length))).toEqual({
    target: { ...target, source: { ...target.source, readOnly: true } }, place: { mode: 'overview' }, root: true,
  });
  expect(openSurface).toHaveBeenCalledWith(WORKBENCH_PAGE_VIEW_ID, undefined, { subPath: result.subPath, signal });
});
