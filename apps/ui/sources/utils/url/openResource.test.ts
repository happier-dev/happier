import { createWorkspaceActionAdapter } from '@/components/appShell/workspace/workspaceActions';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router } from 'expo-router';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { createPluginSurfaceLocalHostHandlers } from '@/components/plugins/surfaces/pluginSurfaceLocalHostHandlers';
import { readPluginSurfaceHostApiErrorPayload } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { PLUGIN_MANIFEST as AUTHORED_TRIAGE_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { createStablePluginDeclarativeModel, projectPluginUiDeclarationEntriesV1, projectPluginReactNativeArtifactEntryV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { TRIAGE_APP_PAGE_DESTINATION_V1 } from '@happier-dev/triage-protocol/v1';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { createPluginUiResourceProjection } from '@/dev/testkit/fixtures/pluginUiResourceProjection';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { selectPluginDestinationSurfacePlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { storage } from '@/sync/domains/state/storageStore';
import { hasInAppResourceHandler, requestOpenResource, requestOpenResourceUrl } from './openResource';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

// Normalized like a daemon-admitted manifest, so `contributes.ui` carries its parsed defaults.
const PLUGIN_MANIFEST = PluginManifestV2Schema.parse(AUTHORED_TRIAGE_MANIFEST);
const initialSettings = storage.getState().settings;
const initialLocalSettings = storage.getState().localSettings;
afterEach(() => storage.setState({ settings: initialSettings, localSettings: initialLocalSettings }));

function triageResourceProjection(contributor?: typeof PLUGIN_MANIFEST) {
  const pluginId = PLUGIN_MANIFEST.id;
  const declarations = <T extends { id: string }>(pluginId: string, definitions: readonly T[]) => definitions.map(definition => ({
    pluginId, identity: { pluginId, localId: definition.id }, definition,
  }));
  const entries = projectPluginUiDeclarationEntriesV1({ registry: {
    uiViewsV2: [
      ...declarations(pluginId, PLUGIN_MANIFEST.contributes.ui.views),
      ...(contributor ? declarations(contributor.id, contributor.contributes.ui.views) : []),
    ],
    uiRenderersV2: [
      ...declarations(pluginId, PLUGIN_MANIFEST.contributes.ui.renderers),
      ...(contributor ? declarations(contributor.id, contributor.contributes.ui.renderers) : []),
    ],
  }, modelsByRendererKey: Object.fromEntries(contributor?.contributes.ui.renderers.flatMap(renderer =>
    renderer.kind === 'declarative' ? [[`${contributor.id}\0${renderer.id}`, createStablePluginDeclarativeModel({
      pluginId: contributor.id, renderer, settings: [], actions: [], destinations: [],
    })]] : []) ?? []), artifactEntries: PLUGIN_MANIFEST.contributes.ui.renderers.flatMap(renderer => renderer.kind === 'reactNative'
    // Executable bytes are outside this routing contract; the daemon's admitted loadable facts are the boundary fixture.
    ? [projectPluginReactNativeArtifactEntryV1({ pluginId, pluginVersion: PLUGIN_MANIFEST.version,
      contributionId: renderer.id, artifactId: renderer.artifact, generatedOwnerKind: 'renderer',
      requiredHostMethods: renderer.requiredHostMethods ?? [], runtime: { state: 'loadable', diagnostics: [],
        decision: { state: 'load', reason: 'compatible', diagnostics: [] } } })] : []) });
  return normalizePluginUiProjection({ v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {},
    resourcesById: {}, settingsById: {}, diagnostics: [], familiesById: { pluginUi: { family: 'pluginUi',
      entriesById: Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, { ...entry, occurrenceId: 'triage-install',
        executionOrigin: { serverIdentityId: 'srv_home', materializationRef: {
          pluginId: entry.pluginId, machineId: 'machine', materializationId: 'triage-install',
        } },
      }])) } } });
}

describe('open resource intent', () => {
  it('opens an ordinary external link using the existing external URL boundary', async () => {
    const resource = { kind: 'external_url', url: 'https://preview.example.com/' } as const;
    const openExternal = vi.fn(async () => true);
    expect(await requestOpenResource(resource, { openExternal })).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(resource.url);
  });

  it('routes a contributor URL to the qualified Triage destination and withdraws the offer with the contributor', async () => {
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: 'happier' } });
    const destination = TRIAGE_APP_PAGE_DESTINATION_V1;
    const contributor = definePlugin({
      id: 'acme.forge', version: '0.1.0', displayName: 'Acme Forge',
      ui: {
        renderers: [{ id: 'settings-content', kind: 'declarative', root: { kind: 'text', text: 'Forge settings' } }],
        views: [{
          id: 'settings', renderer: 'settings-content', container: 'appPage', target: { kind: 'app' }, title: 'Forge',
          resourceLinks: [{ kind: 'issue', urlPattern: '^https://forge\\.example/issues/[0-9]+$', destination }],
        }],
      },
    });
    const projection = triageResourceProjection(PluginManifestV2Schema.parse(contributor.manifest));
    const launches: unknown[] = [];
    const external: string[] = [];
    const resource = { kind: 'issue', url: 'https://forge.example/issues/42' } as const;
    const navigation = createPluginSurfaceDestinationNavigationBinding({
      placements: selectPluginDestinationSurfacePlacements(projection), projection, targetKind: 'app',
      accountLifetime: { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) },
      scopedLaunchFacts: { serverId: 'home', machineId: 'machine', interactionEnabled: true },
    });
    navigation.registerOwner({ container: 'appPage', handler: resolution => {
      launches.push(resolution.request);
      return { ok: true };
    } });
    const openExternal = async (url: string) => { external.push(url); return true; };
    expect(await requestOpenResourceUrl(resource.url, { navigation, openExternal })).toBe(true);
    expect(launches).toEqual([{ destination, input: { resource } }]);
    expect(external).toEqual([]);

    expect(await requestOpenResourceUrl(resource.url, { navigation, projection: triageResourceProjection(), openExternal })).toBe(true);
    expect(launches).toHaveLength(1);
    expect(external).toEqual([resource.url]);
  });
  const openResourceSurface: PluginUiSurfaceContextV1 = {
    pluginId: PLUGIN_MANIFEST.id, contributionId: 'triage', surfaceId: 'triage-surface',
    placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
  };
  it('opens a Discussion from a plugin page using the link Home', async () => {
    const surface = openResourceSurface;
    const host = createPluginSurfaceLocalHostHandlers({ surfaceContext: surface,
      deviceScope: { serverId: 'task-home', accountId: 'person' } });
    expect(await host.openResource!({ version: 1, requestId: 'open-discussion', surface, method: 'openResource',
      payload: { kind: 'discussion', serverId: 'discussion-home', discussionId: 'thread/one' } })).toBeNull();
    expect(router.push).toHaveBeenCalledWith('/discussions/thread%2Fone?serverId=discussion-home');
  });
  it('opens an Artifact in the bound Home through the canonical Artifact viewer', async () => {
    const surface = openResourceSurface;
    const host = createPluginSurfaceLocalHostHandlers({ surfaceContext: surface,
      deviceScope: { serverId: 'home', accountId: 'person' } });
    expect(await host.openResource!({ version: 1, requestId: 'open-review', surface, method: 'openResource',
      payload: { kind: 'artifact', artifactId: 'review/one' } })).toBeNull();
    expect(router.push).toHaveBeenCalledWith('/artifacts/review%2Fone?serverId=home');
  });
  it('refuses a shared folder outside its share sheet instead of opening an address it does not have', async () => {
    const openExternal = vi.fn(async () => true);
    expect(await requestOpenResource({ kind: 'artifact_shared_folder', presentation: 'share', folder: { id: 'folder', name: 'Folder' } },
      { openExternal })).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });
  it('opens the selected Saved Secret in the invoking Home through the existing Credentials route', async () => {
    const surface = openResourceSurface;
    const host = createPluginSurfaceLocalHostHandlers({ surfaceContext: surface,
      deviceScope: { serverId: 'home', accountId: 'person' } });
    expect(await host.openResource!({ version: 1, requestId: 'open-secret', surface, method: 'openResource',
      payload: { kind: 'saved_secret', ref: 'happier:shared-secret:v1:reporting-login' } })).toBeNull();
    expect(router.push).toHaveBeenCalledWith(
      '/(app)/settings/connected-services/secrets?secret=happier%3Ashared-secret%3Av1%3Areporting-login&serverId=home',
    );
  });
  it('opens an Automation in the bound Home through its trigger editor route', async () => {
    const surface = openResourceSurface;
    const host = createPluginSurfaceLocalHostHandlers({ surfaceContext: surface,
      deviceScope: { serverId: 'home', accountId: 'person' } });
    expect(await host.openResource!({ version: 1, requestId: 'open-automation', surface, method: 'openResource',
      payload: { kind: 'automation', automationId: 'review prs' } })).toBeNull();
    expect(router.push).toHaveBeenCalledWith('/automations/review%20prs?serverId=home');
  });
  it('opens Source Control for the exact checkout in the mounted Account', async () => {
    const scope = { serverId: 'home', accountId: 'person' };
    const workspace = { id: 'release checkout', machineId: 'machine-2', serverId: scope.serverId,
      rootPath: '/release', projectKey: 'project', createdAtMs: 1 };
    const { profileScope, projectAccountRows } = storage.getState();
    storage.setState({ profileScope: scope, projectAccountRows: createProjectAccountRowsFixture(scope, { workspaceRefs: [
      { ...workspace, id: 'main checkout', machineId: 'machine-1', rootPath: '/main' },
      workspace,
    ] }) });
    vi.mocked(router.push).mockClear();
    const surface = openResourceSurface;
    const request = { version: 1, requestId: 'open-source-control', surface, method: 'openResource',
      // The Machine cannot answer here: Source Control still opens and shows that itself.
      payload: { kind: 'workspace_source_control', workspaceId: workspace.id, machineId: workspace.machineId,
        folderPath: '.happier/designs/launch' } } as const;
    const host = createPluginSurfaceLocalHostHandlers({ surfaceContext: surface, deviceScope: scope });
    try {
      expect(await host.openResource!(request)).toBeNull();
      const scopedHref = vi.mocked(router.push).mock.calls[0]?.[0];
      expect(typeof scopedHref).toBe('string');
      const scopedRoute = new URL(String(scopedHref), 'https://app.test');
      expect(scopedRoute.pathname).toBe('/projects/release%20checkout/changes');
      expect(Object.fromEntries(scopedRoute.searchParams)).toEqual({
        commitFolder: '.happier/designs/launch', worktreeId: '@root', serverId: 'home',
      });
      const wrongMachine = await host.openResource!({ ...request, payload: { ...request.payload, machineId: 'machine-1' } });
      expect(readPluginSurfaceHostApiErrorPayload(wrongMachine)).toMatchObject({ code: 'unavailable' });
      const other = createPluginSurfaceLocalHostHandlers({ surfaceContext: surface, deviceScope: { ...scope, accountId: 'other' } });
      expect(readPluginSurfaceHostApiErrorPayload(await other.openResource!(request))).toMatchObject({ code: 'unavailable' });
      expect(router.push).toHaveBeenCalledTimes(1);
    } finally {
      storage.setState({ profileScope, projectAccountRows });
    }
  });
  it.each(['happier', 'github', 'unavailable'] as const)('phone person and agent report the %s destination outcome', async scenario => {
    const preference = scenario === 'github' ? 'github' : 'happier';
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: preference } });
    const projection = triageResourceProjection();
    const opened: unknown[] = [];
    const external: string[] = [];
    const navigation = createPluginSurfaceDestinationNavigationBinding({
      placements: selectPluginDestinationSurfacePlacements(projection), projection, targetKind: 'session',
      runtimeAdmission: { platform: 'web', formFactor: 'phone' },
      scopedLaunchFacts: { serverId: 'home', machineId: 'machine', interactionEnabled: true },
      accountLifetime: { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) },
    });
    if (scenario !== 'unavailable') navigation.registerOwner({ container: 'detailsTab', handler: resolution => {
      opened.push(resolution.request); return { ok: true };
    } });
    const resource = { kind: 'pullRequest' as const, url: 'https://github.com/happier-dev/triage-qa-sandbox/pull/54' };
    const context = { navigation, openExternal: async (url: string) => { external.push(url); return true; } };
    expect(await requestOpenResource(resource, context)).toBe(true);
    const personOpened = [...opened]; const personExternal = [...external];
    opened.length = 0; external.length = 0;
    storage.setState({ localSettings: { ...initialLocalSettings, chatLinkOpenLocation: 'browser' } });
    expect(await requestOpenResourceUrl(resource.url, { ...context, chatLink: true })).toBe(true);
    expect(opened).toEqual(personOpened);
    expect(external).toEqual(personExternal);
    opened.length = 0; external.length = 0;
    const state = createWorkspaceState({ id: 'session', target: { kind: 'session', params: { id: 's' } }, pinned: false, preview: false });
    const workspace = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => [],
      dispatch: () => { throw new Error('Resource intent must use the incumbent plugin destination'); },
      transport: { commit: () => {} }, createId: () => 'new', onChange: () => {} });
    const execute = createWorkspaceActionAdapter({ getState: () => state, navigation: workspace,
      readCanvas: () => null, createId: () => 'new', readResourceContext: () => context });
    expect(await execute('workspace.tabs.open', { resource })).toEqual(scenario === 'happier'
      ? { ok: true }
      : { ok: false, errorCode: 'workspace_resource_opened_external', error: 'workspace_resource_opened_external' });
    expect(opened).toEqual(personOpened);
    expect(external).toEqual(personExternal);
    expect(scenario === 'happier' ? opened : external).toHaveLength(1);
  });

  it('does not turn a refused resource handoff into an external open', async () => {
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: 'happier' } });
    const projection = triageResourceProjection();
    const navigation = createPluginSurfaceDestinationNavigationBinding({
      placements: selectPluginDestinationSurfacePlacements(projection), projection, targetKind: 'session',
      accountLifetime: { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) },
      scopedLaunchFacts: { serverId: 'home', machineId: 'machine', interactionEnabled: true },
    });
    navigation.registerOwner({ container: 'detailsTab', handler: () => ({ ok: false, code: 'denied', reason: 'navigation_cancelled' }) });
    const external: string[] = [];
    expect(await requestOpenResource({ kind: 'pullRequest', url: 'https://github.com/happier-dev/triage-qa-sandbox/pull/54' }, {
      navigation, openExternal: async url => { external.push(url); return true; },
    })).toBe(false);
    expect(external).toEqual([]);
  });

  it('prefers the real Triage Session handler over the app-only catalog with the happier preference', async () => {
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: 'happier' } });
    const pluginId = PLUGIN_MANIFEST.id;
    const projection = triageResourceProjection();
    const appProjection = { ...projection, surfacePlacementsById: Object.fromEntries(Object.entries(projection.surfacePlacementsById)
      .filter(([, entry]) => entry.binding.targetKind === 'app')) };
    let appCatalogReads = 0;
    const detach = publishCommittedAppShellPluginUiProjection(() => { appCatalogReads++; return appProjection; });
    const opened: unknown[] = [];
    const external: string[] = [];
    const navigation = createPluginSurfaceDestinationNavigationBinding({
      placements: selectPluginDestinationSurfacePlacements(projection), projection,
      targetKind: 'session', scopedLaunchFacts: { serverId: 'home', machineId: 'machine', interactionEnabled: true },
      accountLifetime: { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) },
    });
    navigation.registerOwner({ container: 'detailsTab', handler: resolution => {
      opened.push({ destination: resolution.placement.binding.destination, request: resolution.request });
      return { ok: true };
    } });
    const resource = { kind: 'pullRequest' as const, url: 'https://github.com/happier-dev/triage-qa-sandbox/pull/54' };
    try {
      const details = PLUGIN_MANIFEST.contributes.ui.views.find(view => view.container === 'detailsTab' && view.target.kind === 'session')!;
      expect(await navigation.openSurface({ destination: { pluginId, localId: details.id }, instanceKey: resource.url, input: { resource } })).toEqual({ ok: true });
      opened.length = 0;
      expect(await requestOpenResource(resource, { navigation, openExternal: async url => { external.push(url); return true; } })).toBe(true);
      expect(opened).toEqual([{ destination: { pluginId, localId: details.id }, request: {
        destination: { pluginId, localId: details.id }, instanceKey: resource.url, input: { resource },
      } }]);
      expect(external).toEqual([]);
      expect(appCatalogReads).toBe(0);
    } finally { detach(); }
  });

  // A Session scope's catalog holds that Session's handlers only (live READY147: empty or not yet loaded); the
  // app handler lives in the app catalog, which the Session binding reaches through its enclosing app navigation.
  it.each([
    ['happier', 'empty'], ['happier', 'unloaded'], ['github', 'empty'],
  ] as const)('routes a Session-origin Triage resource using the %s preference (Session catalog %s)', async (preference, sessionCatalog) => {
    const projection = triageResourceProjection();
    const appProjection = { ...projection, surfacePlacementsById: Object.fromEntries(Object.entries(projection.surfacePlacementsById)
      .filter(([, entry]) => entry.binding.targetKind === 'app')) };
    const sessionProjection = sessionCatalog === 'empty' ? { ...projection, surfacePlacementsById: {} } : null;
    const detach = publishCommittedAppShellPluginUiProjection(() => appProjection);
    const resource = { kind: 'pullRequest' as const, url: 'https://github.com/happier-dev/triage-qa-sandbox/pull/63' };
    const opened: unknown[] = [];
    const external: string[] = [];
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: preference } });
    const appNavigation = createPluginSurfaceDestinationNavigationBinding({
      placements: selectPluginDestinationSurfacePlacements(appProjection), projection: appProjection, targetKind: 'app',
      scopedLaunchFacts: { serverId: 'home', machineId: 'machine', interactionEnabled: true },
      accountLifetime: { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) },
    });
    appNavigation.registerOwner({ container: 'appPage', handler: resolution => {
      opened.push(resolution.request);
      return { ok: true };
    } });
    const navigation = createPluginSurfaceDestinationNavigationBinding({
      placements: [], projection: sessionProjection, targetKind: 'session',
      enclosingOpenSurface: appNavigation.openSurface,
      scopedLaunchFacts: { serverId: 'home', machineId: 'machine', interactionEnabled: true },
      accountLifetime: { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) },
    });
    try {
      expect(await requestOpenResource(resource, { navigation,
        openExternal: async url => { external.push(url); return true; } })).toBe(true);
      expect(opened).toEqual(preference === 'github' ? [] : [{
        destination: { pluginId: PLUGIN_MANIFEST.id, localId: 'triage' }, input: { resource },
      }]);
      expect(external).toEqual(preference === 'github' ? [resource.url] : []);
    } finally { detach(); }
  });

  it('keeps an unavailable scoped catalog unavailable instead of borrowing the app catalog', async () => {
    const projection = createPluginUiResourceProjection(true, 'app');
    const detach = publishCommittedAppShellPluginUiProjection(() => projection);
    const external: string[] = [];
    const launches: unknown[] = [];
    const resource = { kind: 'pullRequest' as const, url: 'https://forge.example/acme/repo/pull/42' };
    try {
      await requestOpenResource(resource, { navigation: { targetKind: 'app', projection: null,
        openSurface: request => { launches.push(request); return { ok: true }; } },
        openExternal: async url => { external.push(url); return true; } });
      expect(external).toEqual([resource.url]);
      expect(launches).toEqual([]);
    } finally { detach(); }
  });

  it.each(['session', 'app'] as const)('opens resources declared on a real %s destination without occupying the SCM slot', async targetKind => {
    const projection = createPluginUiResourceProjection(true, targetKind, 'destination');
    const launches: unknown[] = [];
    const external: string[] = [];
    const resource = { kind: 'pullRequest' as const, url: 'https://forge.example/acme/repo/pull/42' };
    expect(hasInAppResourceHandler(projection)).toBe(true);
    await requestOpenResource(resource, { projection,
      navigation: { targetKind, openSurface: request => { launches.push(request); return { ok: true }; } },
      openExternal: async url => { external.push(url); return true; } });
    expect(launches).toEqual([{ destination: { pluginId: 'acme.forge', localId: 'details' },
      ...(targetKind === 'session' ? { instanceKey: resource.url } : {}), input: { resource } }]);
    expect(external).toEqual([]);
    expect(hasInAppResourceHandler(createPluginUiResourceProjection(false, targetKind, 'destination'))).toBe(false);
  });

  it('recognizes integration-owned URLs and preserves the exact resource in the destination launch', async () => {
    const launches: unknown[] = [];
    const external: string[] = [];
    const resource = { kind: 'pullRequest' as const, url: 'https://forge.example/acme/repo/pull/42' };
    expect(await requestOpenResourceUrl(resource.url, { projection: createPluginUiResourceProjection(),
      navigation: { targetKind: 'session', openSurface: request => { launches.push(request); return { ok: true }; } },
      openExternal: async url => { external.push(url); return true; } })).toBe(true);
    expect(launches).toEqual([{ destination: { pluginId: 'acme.forge', localId: 'details' },
      instanceKey: resource.url, input: { resource } }]);
    expect(external).toEqual([]);
  });

  it('opens externally for the preference, missing handler, or unavailable destination', async () => {
    const external: string[] = [];
    let launches = 0;
    const resource = { kind: 'pullRequest' as const, url: 'https://forge.example/acme/repo/pull/42' };
    const context = { projection: createPluginUiResourceProjection(), navigation: { targetKind: 'session' as const,
      openSurface: () => { launches++; return { ok: false as const, code: 'unavailable' as const, reason: 'unavailable' }; } },
      openExternal: async (url: string) => { external.push(url); return true; } };
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: 'github' } });
    await requestOpenResource(resource, context);
    expect(launches).toBe(0);
    storage.setState({ settings: { ...initialSettings, scmResourceOpenLocation: 'happier' } });
    await requestOpenResource(resource, context);
    await requestOpenResource({ ...resource, kind: 'issue' }, context);
    await requestOpenResource(resource, { ...context, projection: null });
    expect(launches).toBe(1);
    expect(external).toEqual([resource.url, resource.url, resource.url, resource.url]);
  });

  it.each(['app', 'project'] as const)('opens the app resource destination from %s without a singleton instance key', async targetKind => {
    const launches: unknown[] = [];
    const external: string[] = [];
    const resource = { kind: 'pullRequest' as const, url: 'https://forge.example/acme/repo/pull/42' };
    await requestOpenResource(resource, { projection: createPluginUiResourceProjection(true, 'app'),
      navigation: { targetKind, openSurface: request => { launches.push(request); return { ok: true }; } },
      openExternal: async url => { external.push(url); return true; } });
    expect(launches).toEqual([{ destination: { pluginId: 'acme.forge', localId: 'details' }, input: { resource } }]);
    expect(external).toEqual([]);
  });
});
