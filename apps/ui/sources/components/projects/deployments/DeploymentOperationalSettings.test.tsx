// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentReadControllerV1, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import {
  AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS,
  AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY,
  AutomationDefinitionDetailsRequestSchema,
  AutomationSavedHealthWatchersRequestV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { resetSavedSecretCatalogEngineForTests, refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { createPluginUiPrivatePresentationHost } from '@/components/plugins/surfaces/pluginUiPrivatePresentationHost';
import { Item } from '@/components/ui/lists/Item';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { settingsParse } from '@/sync/domains/settings/settings';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const CARRIED_REVIEW_DIGEST = 'S'.repeat(43);
// Test Renderer paints the real menu at the external DOM renderer boundary.
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
// Load the real Settings and sync graphs during collection, before a focused case starts its clock.
await loadSyncSingletonForTests();
const { isUnfilteredAccountDetailCensusRequest } = await import('@/sync/ops/actions/workflowActionDeps');
const { DeploymentEnvironmentSettingsPanel } = await import('./DeploymentEnvironmentSettingsPanel');

let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | null = null;
beforeEach(() => { resetSavedSecretCatalogEngineForTests(); resetSavedSecretCatalogSnapshotsForTests(); });
afterEach(async () => {
  standardCleanup();
  (await import('./inlineAddDraft')).forgetInlineAddDraftsForTest();
  await home?.dispose();
  home = null;
});
const prefix = 'project-deployments.environment.settings.migration';
// These authoring cases exercise a manager's waived write; approval presentation has its own owner tests.
const authoringSettings = settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
  'deployments.environments.update': ['ui'], 'deployments.bindings.set': ['ui'],
} } });
const authoringToken = createAccountTokenForTests('account-a', { currentAccount: true });

it('saves Environment database editing and agent access in one reviewed revision update', async () => {
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  let detail = createDeploymentEnvironmentDetailV1();
  const writes: unknown[] = [];
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId: `srv_${'a'.repeat(32)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { createDeploymentActions } = await import('./deploymentActions');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
    serverId: context.serverIdentityId!, dataEditorMode: 'off', dataAgentAccess: 'read',
  }) });
  const revision = detail.environment.revision;
  boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
    serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: detail.environment.controllerMachineId,
    actionId: 'deployments.environments.update', tokenEpoch: 0, execute: raw => {
      const input = DeploymentActionInputSchemasV1['deployments.environments.update'].parse(raw);
      if (input.expectedRevision !== detail.environment.revision) return { ok: false, error: 'deployment_conflict' };
      writes.push({ expectedRevision: input.expectedRevision, patch: input.patch });
      detail = { ...detail, environment: { ...detail.environment, revision: detail.environment.revision + 1,
        dataEditors: input.patch?.dataEditors ?? detail.environment.dataEditors,
        dataEditorMode: input.patch?.dataEditorMode ?? detail.environment.dataEditorMode,
        dataAgentAccess: input.patch?.dataAgentAccess ?? detail.environment.dataAgentAccess } };
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision };
    } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const onChanged = vi.fn();
  const actions = createDeploymentActions(context.accountLifetime, detail.environment.projectSourceId);
  const editing = { actions, serverId: home.scope.serverId, review: { pendingId: null, request() {}, open() {} }, onChanged };
  const element = () => <ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel
    detail={{ ...detail, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail), memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
    controller={controller} definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} lifetime={context.accountLifetime}
    demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
    databaseWorkbenchAvailable focusSection="database-access" editing={editing} /></ListPresentationProvider>;
  const section = 'project-deployments.environment.settings.database-access';
  try {
    const screen = await renderScreen(element());
    expect(screen.findByTestId(`${section}.save`)?.props.disabled).toBe(true);
    const field = (name: 'editors' | 'agents') => screen.findAllByType(DropdownMenu)
      .find(node => node.props.testID === `${section}.${name}`)!;
    expect(field('editors').props.selectedId).toBe('off');
    await act(async () => { field('editors').props.onSelect('managers'); });
    expect(field('editors').props.selectedId).toBe('managers');
    const agents = () => field('agents');
    expect((agents().props.items as readonly { id: string }[]).map(item => item.id))
      .toEqual(['none', 'read', 'readWriteAsk', 'readWriteNoApproval']);
    expect(agents().props.selectedId).toBe('read');
    await act(async () => { agents().props.onSelect('none'); });
    expect(agents().props.selectedId).toBe('none');
    expect(writes).toHaveLength(0);
    expect(screen.findByTestId(`${section}.save`)?.props.disabled).toBe(false);
    await act(async () => { screen.pressByTestId(`${section}.save`); });
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(writes).toEqual([{ expectedRevision: revision, patch: { dataEditorMode: 'managers', dataAgentAccess: 'none' } }]);
    await screen.update(element());
    expect(field('editors').props.selectedId).toBe('managers');
    expect(agents().props.selectedId).toBe('none');
    expect(screen.findByTestId(`${section}.save`)?.props.disabled).toBe(true);

    const people = ['account-ana', 'account-bea', 'account-cora'].map(accountId => ({ kind: 'account' as const, accountId }));
    const [ana, bea, cora] = people;
    const personRow = (accountId: string) => `project-deployments.environment.permissions.chosen.account.${accountId}`;
    detail = { ...detail, environment: { ...detail.environment, revision: revision + 2, dataEditorMode: 'chosen', dataEditors: people } };
    await screen.update(element());
    await screen.pressByTestIdAsync(`${personRow(bea.accountId)}.remove`);
    expect(screen.findByTestId(personRow(ana.accountId))).not.toBeNull();
    expect(screen.findByTestId(personRow(bea.accountId))).toBeNull();

    // Someone else removes Ana while the first editor's changes are still a draft.
    detail = { ...detail, environment: { ...detail.environment, revision: revision + 3, dataEditors: [bea, cora] } };
    await screen.update(element());
    await screen.pressByTestIdAsync(`${section}.save`);
    const conflict = 'project-deployments.outcome.refused.other';
    await vi.waitFor(() => expect(screen.findByTestId(conflict)).not.toBeNull());
    expect(writes).toHaveLength(1);
    expect(detail.environment.dataEditors).toEqual([bea, cora]);

    await screen.pressByTestIdAsync(`${conflict}.action`);
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(screen.findByTestId(conflict)).toBeNull();
    expect(screen.findByTestId(personRow(ana.accountId))).toBeNull();
    expect(screen.findByTestId(personRow(bea.accountId))).not.toBeNull();
    expect(screen.findByTestId(`${section}.save`)?.props.disabled).toBe(true);

    await screen.pressByTestIdAsync(`${personRow(bea.accountId)}.remove`);
    await screen.pressByTestIdAsync(`${section}.save`);
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ expectedRevision: revision + 3, patch: { dataEditors: [cora] } }));
  } finally { controller.retire(); context.dispose(); }
});

it('marks an existing Environment as production and takes the mark off again with one press each', async () => {
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  let detail = createDeploymentEnvironmentDetailV1();
  const patches: unknown[] = [];
  // No waived surface: the person's own press is the yes, so nothing may ask a second time.
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: settingsParse({}), token: authoringToken,
    serverIdentityId: `srv_${'f1'.repeat(16)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { createDeploymentActions } = await import('./deploymentActions');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
    serverId: context.serverIdentityId!, protection: 'nonProduction',
  }) });
  boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
    serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: detail.environment.controllerMachineId,
    actionId: 'deployments.environments.update', tokenEpoch: 0, execute: raw => {
      const input = DeploymentActionInputSchemasV1['deployments.environments.update'].parse(raw);
      patches.push(input.patch);
      detail = { ...detail, environment: { ...detail.environment, revision: detail.environment.revision + 1,
        protection: input.patch?.protection ?? detail.environment.protection } };
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision };
    } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const onChanged = vi.fn();
  const request = vi.fn();
  const actions = createDeploymentActions(context.accountLifetime, detail.environment.projectSourceId);
  const element = (editable: boolean) => <ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel
    detail={{ ...detail, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail), memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
    controller={controller} definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} lifetime={context.accountLifetime}
    demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
    editing={editable ? { actions, serverId: home!.scope.serverId, review: { pendingId: null, request, open() {} }, onChanged } : null} />
  </ListPresentationProvider>;
  const row = 'project-deployments.environment.settings.production';
  try {
    const screen = await renderScreen(element(true));
    const control = () => screen.findAllByType(Item).find(node => node.props.testID === row)!.props;
    expect(control().rightElement.props.value).toBe(false);
    await screen.pressByTestIdAsync(row);
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    await screen.update(element(true));
    expect(control().rightElement.props.value).toBe(true);
    await screen.pressByTestIdAsync(row);
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    expect(patches).toEqual([{ protection: 'production' }, { protection: 'nonProduction' }]);
    expect(request).not.toHaveBeenCalled();
    // Someone who can't manage it reads the mark and has no switch to press.
    await screen.update(element(false));
    expect(control()).toMatchObject({ mode: 'info' });
    expect(control().rightElement).toBeUndefined();
  } finally { controller.retire(); context.dispose(); }
});

it('omits Database access when Database Workbench is disabled and mounts it when enabled', async () => {
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId: `srv_${'0'.repeat(32)}` });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
    serverId: context.serverIdentityId!, dataEditorMode: 'off', dataAgentAccess: 'read',
  }) });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const section = 'project-deployments.environment.settings.database-access';
  const renderSettings = (databaseWorkbenchAvailable: boolean) => (
    <ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel
      detail={{ ...detail, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail), memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
      controller={controller} definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} lifetime={context.accountLifetime}
      demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
      databaseWorkbenchAvailable={databaseWorkbenchAvailable} focusSection="database-access" /></ListPresentationProvider>
  );
  try {
    const screen = await renderScreen(renderSettings(false));
    expect(screen.findByTestId(section)).toBeNull();
    await screen.update(renderSettings(true));
    expect(screen.findByTestId(section)).not.toBeNull();
  } finally { controller.retire(); context.dispose(); }
});

it('names a linked database in Settings backups and leads to its page, where its backups run', async () => {
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId: `srv_${'b'.repeat(32)}`,
    handleRequest: async path => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment, targetLinks: [targetLink] }) : null });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId!,
    owner: { kind: 'account', accountId: context.accountId }, runtimeTargetLinkId: undefined });
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'data-link', environmentId: environment.id, role: 'data',
    source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } },
    targetKind: 'example', machines: [], members: [], activeDeploymentId: undefined });
  const { content } = createDeploymentEnvironmentDetailV1({ environment });
  await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify({ ...content, backup: {
      configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 's3' }, occurrenceId: 'occ-1',
      config: { bucket: 'test-backups' }, credentialBindings: [], retention: { kind: 'keep', daily: 7 },
      ownership: { environmentId: environment.id, prefix: `env/${environment.id}` },
      sources: [{ kind: 'dump', sourceId: 'dump:data-link', service: targetLink.id, managedTargetLinkId: targetLink.id, consistency: 'logical' }] } }) });
  await context.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Linked' }, body: JSON.stringify({ data: { engine: 'postgres', version: '17' } }) });
  const transport = createDeploymentReadTransport(context.accountLifetime);
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: environment.projectSourceId }, transport });
  // The page's own read opens the runtime link's body only; the linked database arrives as its header.
  const read = await transport.readEnvironment({ ...home.scope, projectSourceId: environment.projectSourceId }, environment.id,
    { signal: new AbortController().signal });
  if (!read.ok) throw new Error(read.failure.code);
  const onOpenDatabase = vi.fn();
  const section = 'project-deployments.environment.settings.backups';
  try {
    const screen = await renderScreen(<ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel
      detail={{ ...read.value, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(read.value), memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
      controller={controller} definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} lifetime={context.accountLifetime}
      demand={{ mounted: true, visible: true, focused: true }} machineName={id => id} environmentTitle={() => null}
      onOpenDatabase={onOpenDatabase} databaseWorkbenchAvailable focusSection="backups" /></ListPresentationProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.deployments.backupSourceDump', { service: 'PostgreSQL 17' })));
    await screen.pressByTestIdAsync(`${section}.database.${targetLink.id}`);
    expect(onOpenDatabase).toHaveBeenCalledExactlyOnceWith(targetLink.id);
  } finally { controller.retire(); context.dispose(); }
});

it.each(['single link', 'multiple links', 'retired mount'] as const)('sets up a managed database writer from staged review with %s', async links => {
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  const writes: unknown[] = [];
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const { PluginUiHostPresentationScope } = await import('@happier-dev/plugin-ui/advanced');
  const { projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
  const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
  const { ModalProvider } = await import('@/modal');
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId: `srv_${({ 'single link': '6', 'multiple links': '7', 'retired mount': '8' }[links]).repeat(32)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment, targetLinks })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId!,
    owner: { kind: 'account', accountId: context.accountId }, runtimeTargetLinkId: undefined });
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'data-link', environmentId: environment.id, role: 'data',
    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } },
    targetKind: 'neon', machines: [], members: [], activeDeploymentId: undefined });
  const single = links !== 'multiple links';
  const targetLinks = single ? [targetLink] : [targetLink, { ...targetLink, id: 'other-data-link', contentArtifactId: 'other-artifact' }];
  try {
    const { entry: chosen } = await home.addOwnerResource();
    const installedRef = single ? chosen.ref : 'happier:shared-secret:v1:other-database';
    const { content } = createDeploymentEnvironmentDetailV1();
    await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name },
      body: JSON.stringify({ ...content, bindings: [{ purpose: 'variable', name: 'DIRECT_URL', phase: 'runtime',
        source: { kind: 'secret', ref: installedRef, resourceRevision: chosen.revision } }] }) });
    boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
      serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: environment.controllerMachineId,
      actionId: 'deployments.bindings.set', tokenEpoch: 0, execute: raw => {
        const input = DeploymentActionInputSchemasV1['deployments.bindings.set'].parse(raw);
        if (!('set' in input)) throw new Error('Expected a binding patch');
        writes.push({ environmentId: input.environmentId, expectedRevision: input.expectedRevision, set: input.set, remove: input.remove });
        return { ok: true, environmentId: environment.id, revision: environment.revision + 1 };
      } });
    let mountCurrent = true;
    const presentationHost = createPluginUiPrivatePresentationHost(undefined, { automations: {
      accountLifetime: context.accountLifetime, target: { kind: 'app' }, isCurrent: () => mountCurrent,
    } });
    const setup = presentationHost.databaseWorkbench?.renderWriteSetup?.({
      code: 'write_connection_setup_required', target: {
        kind: 'managed_deployment', environment: { serverId: environment.serverId,
          environmentId: environment.id, projectSourceId: environment.projectSourceId },
        targetLinkId: targetLink.id, contribution: { pluginId: 'happier.deploy.neon', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'main', database: 'shop',
      }, onConfigured: () => {},
    });
    const screen = await renderScreen(<ModalProvider><PluginUiHostPresentationScope
      environment={projectHappierUiEnvironment(createSurfaceContextFixture())} presentationHost={presentationHost}>
      {setup}
    </PluginUiHostPresentationScope></ModalProvider>);
    const setupId = 'database-workbench.write-setup';
    await vi.waitFor(() => expect(screen.findByTestId(`${setupId}.save`)?.props.disabled).toBe(!single));
    expect(writes).toHaveLength(0);
    if (!single) {
      await screen.pressByTestIdAsync(`${setupId}.secret`);
      await act(async () => refreshSavedSecretCatalog(context.accountLifetime.scope, { includeMaterial: false }));
      await measureMountedCollections(screen);
      await screen.pressByTestIdAsync(`saved-secret-picker:saved:${chosen.ref}`);
      expect(writes).toHaveLength(0);
    }
    if (links === 'retired mount') {
      // The already-rendered callback must honor the captured mount's retirement.
      mountCurrent = false;
      await screen.pressByTestIdAsync(`${setupId}.save`);
      expect(writes).toHaveLength(0);
      return;
    }
    await screen.pressByTestIdAsync(`${setupId}.save`);
    await vi.waitFor(() => expect(writes).toEqual([{ environmentId: environment.id, expectedRevision: environment.revision,
      set: [{ purpose: 'dataRole', targetLinkId: targetLink.id, role: 'write',
        source: { kind: 'secret', ref: chosen.ref, resourceRevision: chosen.revision } }], remove: [] }]));
    expect(home.request.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/resources/materials'))).toHaveLength(0);
  } finally { context.dispose(); }
});

it.each([
  { code: 'write_role_setup_required', role: 'write', testId: 'database-workbench.write-setup.save', homeIdentity: '9' },
  { code: 'read_role_setup_required', role: 'readOnlyPassword', testId: 'database-workbench.read-setup.save', homeIdentity: 'f' },
] as const)('creates and binds an own-server $role login from Workbench setup', async ({ code, role, testId, homeIdentity }) => {
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  const writes: unknown[] = [];
  const onConfigured = vi.fn();
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const { PluginUiHostPresentationScope } = await import('@happier-dev/plugin-ui/advanced');
  const { projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
  const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
  const { formatSharedSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId: `srv_${homeIdentity.repeat(32)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment, targetLinks: [targetLink] })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId!,
    owner: { kind: 'account', accountId: context.accountId }, runtimeTargetLinkId: 'runtime-link' });
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'runtime-link', environmentId: environment.id,
    activeDeploymentId: 'deployment' });
  const { content: defaultContent } = createDeploymentEnvironmentDetailV1({ environment });
  const content = { ...defaultContent, name: 'Billing and revenue reconciliation for independent QA environments in the East region' };
  try {
    await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
    boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
      serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: environment.controllerMachineId,
      actionId: 'deployments.bindings.set', tokenEpoch: 0, execute: raw => {
        const input = DeploymentActionInputSchemasV1['deployments.bindings.set'].parse(raw);
        if (!('set' in input)) throw new Error('Expected a binding patch');
        writes.push({ environmentId: input.environmentId, expectedRevision: input.expectedRevision, set: input.set, remove: input.remove });
        return { ok: true, environmentId: environment.id, revision: environment.revision + 1 };
      } });
    const presentationHost = createPluginUiPrivatePresentationHost(undefined, { automations: {
      accountLifetime: context.accountLifetime, target: { kind: 'app' }, isCurrent: () => true,
    } });
    const setup = presentationHost.databaseWorkbench?.renderWriteSetup?.({ code, target: {
      kind: 'deployment_service', environment: { serverId: environment.serverId,
        environmentId: environment.id, projectSourceId: environment.projectSourceId },
      targetLinkId: targetLink.id, deploymentId: 'deployment', serviceId: 'database', database: 'shop',
    }, onConfigured });
    const screen = await renderScreen(<PluginUiHostPresentationScope
      environment={projectHappierUiEnvironment(createSurfaceContextFixture())} presentationHost={presentationHost}>
      {setup}
    </PluginUiHostPresentationScope>);
    await vi.waitFor(() => expect(screen.findByTestId(testId)?.props.disabled).toBe(false));
    expect(home.request.mock.calls.filter(([url]) =>
      new URL(String(url)).pathname === '/v1/account/saved-secrets/resources')).toHaveLength(0);
    expect(home.creations).toHaveLength(0);
    expect(writes).toHaveLength(0);
    expect(onConfigured).not.toHaveBeenCalled();
    await act(async () => { screen.pressByTestId(testId); });
    await vi.waitFor(() => {
      const refusal = screen.findByTestId('project-deployments.outcome.refused.other');
      if (!refusal) expect(onConfigured).toHaveBeenCalledTimes(1);
    });
    expect(home.creations).toHaveLength(1);
    expect(onConfigured).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([{ environmentId: environment.id, expectedRevision: environment.revision,
      set: [{ purpose: 'dataRole', service: 'database', role,
        source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(home.creations[0]!.resourceId), resourceRevision: 1 } }], remove: [] }]);
  } finally { context.dispose(); }
});

it.each([true, false])('offers the read-only login setup to whoever may finish it (%s)', async manageBindings => {
  const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId: `srv_${(manageBindings ? 'a8' : 'b8').repeat(16)}`,
    handleRequest: async path => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment, targetLinks: [targetLink] }) : null });
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const header = createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId! });
  const environment = { ...header, capabilities: { ...header.capabilities, manageBindings } };
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'data-link', environmentId: environment.id, role: 'data',
    source: { kind: 'plugin', contribution: { pluginId: 'happier.neon', localId: 'database' } },
    targetKind: 'neon', machines: [], members: [], activeDeploymentId: undefined });
  const { content } = createDeploymentEnvironmentDetailV1({ environment });
  try {
    await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
    const setup = createPluginUiPrivatePresentationHost(undefined, { automations: {
      accountLifetime: context.accountLifetime, target: { kind: 'app' }, isCurrent: () => true,
    } }).databaseWorkbench?.renderReadAccessSetup?.({
      target: { kind: 'managed_deployment', environment: { serverId: environment.serverId, environmentId: environment.id,
        projectSourceId: environment.projectSourceId }, targetLinkId: targetLink.id,
        contribution: { pluginId: 'happier.neon', contributionId: 'database' }, platformProjectId: 'project', branchId: 'main', database: 'shop' },
      setup: 'choices', askManager: 'ask a manager',
    });
    const screen = await renderScreen(<>{setup}</>);
    await vi.waitFor(() => expect(JSON.stringify(screen.tree.toJSON())).toContain(manageBindings ? 'choices' : 'ask a manager'));
    expect(JSON.stringify(screen.tree.toJSON())).not.toContain(manageBindings ? 'ask a manager' : 'choices');
  } finally { context.dispose(); }
});

it.each(['plain', 'e2ee'] as const)('saves and removes a literal candidate migration through Environment Settings and its real Action (%s)', async mode => {
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  const writes: unknown[] = [];
  home = await createSecretSettingsTestHarness({ mode, settings: authoringSettings, token: authoringToken, serverIdentityId: `srv_${(mode === 'plain' ? 'd9' : 'b9').repeat(16)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { encryption } = await context.resolveAccountEncryption();
  const { createDeploymentActions } = await import('./deploymentActions');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const { DeployOutcomeBanner } = await import('./DeploymentEnvironmentDetail');
  const { ModalProvider } = await import('@/modal');
  const initial = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId! }) });
  let detail = { ...initial, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(initial), memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
    serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: detail.environment.controllerMachineId,
    actionId: 'deployments.environments.update', tokenEpoch: 0, ...(encryption ? { encryption } : {}), execute: raw => {
      const input = DeploymentActionInputSchemasV1['deployments.environments.update'].parse(raw);
      // The Home admits an update only for the revision it was made from.
      if (input.expectedRevision !== detail.environment.revision) return { ok: false, error: 'deployment_conflict' };
      writes.push(input.patch?.ownServer);
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 };
    } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const actions = createDeploymentActions(context.accountLifetime, detail.environment.projectSourceId);
  const onChanged = vi.fn();
  const editing = { actions, serverId: home.scope.serverId, review: { pendingId: null, request() {}, open() {} }, onChanged };
  const element = () => <ModalProvider><ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
    definitionDocument={{ document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', changed: false, change() {}, readDraft: () => null }}
    demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
    editing={editing} lifetime={context.accountLifetime} /></ListPresentationProvider></ModalProvider>;
  try {
    const screen = await renderScreen(element());
    await screen.pressByTestIdAsync(`${prefix}.edit`);
    await act(async () => {
      screen.findHostByTestId(`${prefix}.service.input`)!.props.onChangeText('app');
      screen.findHostByTestId(`${prefix}.argv.input`)!.props.onChangeText('migrate\n--all');
      screen.findHostByTestId(`${prefix}.pending.input`)!.props.onChangeText('pending\n--check');
    });
    await screen.pressByTestIdAsync(`${prefix}.save`);
    await vi.waitFor(() => expect(writes, `${screen.getTextContent()} ${JSON.stringify(screen.findAllByType(DeployOutcomeBanner).map(node => node.props.controller.outcome))}`).toEqual([{ migration: { service: 'app', argv: ['migrate', '--all'], pendingCheck: { argv: ['pending', '--check'] } },
      backupBeforeMigration: true }]));
    const migration = { service: 'app', argv: ['migrate', 'first\nsecond'], pendingCheck: { argv: ['pending', 'one\ntwo'] } };
    detail = { ...detail, content: { ...detail.content, ownServer: { ...detail.content.ownServer!, migration } } };
    await screen.update(element());

    await screen.pressByTestIdAsync(`${prefix}.edit`);
    const backup = screen.findAllByType(Item).find(node => node.props.title === t('projects.deployments.settingsSections.migrationBackup'))!;
    await act(async () => backup.props.rightElement.props.onValueChange(false));
    await screen.pressByTestIdAsync(`${prefix}.save`);
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    expect.soft(writes[1]).toEqual({ backupBeforeMigration: false });

    await screen.pressByTestIdAsync(`${prefix}.edit`);
    await act(async () => screen.findHostByTestId(`${prefix}.argv.input`)!.props.onChangeText('migrate\n--new'));
    await screen.pressByTestIdAsync(`${prefix}.save`);
    await vi.waitFor(() => expect(writes).toHaveLength(3));
    expect.soft(writes[2]).toEqual({ migration: { ...migration, argv: ['migrate', '--new'] }, backupBeforeMigration: true });

    await screen.pressByTestIdAsync(`${prefix}.edit`);
    await act(async () => screen.findHostByTestId(`${prefix}.pending.input`)!.props.onChangeText('pending\n--new'));
    await screen.pressByTestIdAsync(`${prefix}.save`);
    await vi.waitFor(() => expect(writes).toHaveLength(4));
    expect.soft(writes[3]).toEqual({
      migration: { ...migration, pendingCheck: { argv: ['pending', '--new'] } }, backupBeforeMigration: true,
    });

    // Another manager saves a newer command while this editor is open: the open draft must not replace it.
    await screen.pressByTestIdAsync(`${prefix}.edit`);
    await act(async () => screen.findHostByTestId(`${prefix}.argv.input`)!.props.onChangeText('migrate\n--older-draft'));
    detail = { ...detail, environment: { ...detail.environment, revision: detail.environment.revision + 1 },
      content: { ...detail.content, ownServer: { ...detail.content.ownServer!, migration: { service: 'app', argv: ['migrate', '--newer'] } } } };
    await screen.update(element());
    await screen.pressByTestIdAsync(`${prefix}.save`);
    await vi.waitFor(() => expect(screen.findAllByType(DeployOutcomeBanner).map(node => node.props.controller.outcome?.code))
      .toContain('deployment_conflict'));
    expect(writes).toHaveLength(4);
    const refreshed = onChanged.mock.calls.length;
    expect(screen.findHostByTestId(`${prefix}.argv.input`)!.props.value).toBe('migrate\n--older-draft');
    // "Review latest changes" leaves the draft for the saved command; repeating the refused revision could only fail again.
    await screen.pressByTestIdAsync('project-deployments.outcome.refused.other.action');
    expect(screen.findByTestId(`${prefix}.argv.input`)).toBeNull();
    expect(screen.getTextContent()).toContain('migrate · --newer');
    expect(onChanged).toHaveBeenCalledTimes(refreshed + 1);
    // The conflict is settled: its button must not be left to throw away the next draft.
    expect(screen.findByTestId('project-deployments.outcome.refused.other')).toBeNull();
    await screen.pressByTestIdAsync(`${prefix}.edit`);
    expect(screen.findHostByTestId(`${prefix}.argv.input`)!.props.value).toBe('migrate\n--newer');
    await screen.pressByTestIdAsync(`${prefix}.cancel`);

    await screen.pressByTestIdAsync(`${prefix}.remove`);
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ migration: null }));
  } finally { controller.retire(); context.dispose(); }
});

it.each(['plain', 'e2ee'] as const)('edits and removes registry access through the same binding Action without opening secret material (%s)', async mode => {
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  const writes: unknown[] = [];
  home = await createSecretSettingsTestHarness({ mode, settings: authoringSettings, token: authoringToken, serverIdentityId: `srv_${(mode === 'plain' ? 'e' : 'c').repeat(32)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const { entry } = await home.addOwnerResource();
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { encryption } = await context.resolveAccountEncryption();
  const { createDeploymentActions } = await import('./deploymentActions');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const { DeployOutcomeBanner } = await import('./DeploymentEnvironmentDetail');
  const { ModalProvider } = await import('@/modal');
  const { EnvironmentSecretBindingV1Schema } = await import('@happier-dev/deployments/contracts/v1');
  const initial = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId! }) });
  const binding = EnvironmentSecretBindingV1Schema.parse({ purpose: 'registry', targetLinkId: initial.environment.runtimeTargetLinkId,
    registryOrigin: 'https://registry.example', access: 'pull', source: { kind: 'secret', ref: entry.ref, resourceRevision: 1 } });
  if (binding.purpose !== 'registry') throw new Error('Expected a registry binding');
  let detail = { ...initial, content: { ...initial.content, bindings: [...initial.content.bindings, binding] },
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(initial), memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
    serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: detail.environment.controllerMachineId,
    actionId: 'deployments.bindings.set', tokenEpoch: 0, ...(encryption ? { encryption } : {}), execute: raw => {
      const input = DeploymentActionInputSchemasV1['deployments.bindings.set'].parse(raw);
      if (!('set' in input)) throw new Error('Expected a binding patch');
      writes.push({ set: input.set, remove: input.remove });
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 };
    } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const actions = createDeploymentActions(context.accountLifetime, detail.environment.projectSourceId);
  const editing = { actions, serverId: home.scope.serverId, review: { pendingId: null, request() {}, open() {} }, onChanged() {} };
  const element = () => <ModalProvider><ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
    definitionDocument={{ document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', changed: false, change() {}, readDraft: () => null }}
    demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
    editing={editing} lifetime={context.accountLifetime} /></ListPresentationProvider></ModalProvider>;
  try {
    const screen = await renderScreen(element());
    const registry = 'project-deployments.environment.settings.registry';
    await screen.pressByTestIdAsync(`${registry}.edit`);
    await screen.pressByTestIdAsync(`${registry}.access:pushPull`);
    await screen.pressByTestIdAsync(`${registry}.save`);
    await vi.waitFor(() => expect(writes, `${screen.getTextContent()} ${JSON.stringify(screen.findAllByType(DeployOutcomeBanner).map(node => node.props.controller.outcome))}`).toEqual([{ set: [{ ...binding, access: 'pushPull' }], remove: [] }]));
    const changed = { ...binding, access: 'pushPull' as const, registryOrigin: 'https://renamed.registry' };
    detail = { ...detail, content: { ...detail.content, bindings: [{ ...binding, access: 'pushPull' }] } };
    await act(async () => screen.update(element()));
    await screen.pressByTestIdAsync(`${registry}.edit`);
    await act(async () => screen.findHostByTestId(`${registry}.origin.input`)!.props.onChangeText(changed.registryOrigin));
    await screen.pressByTestIdAsync(`${registry}.save`);
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ set: [changed],
      remove: [{ purpose: 'registry', targetLinkId: binding.targetLinkId, registryOrigin: binding.registryOrigin }] }));
    detail = { ...detail, content: { ...detail.content, bindings: [changed] } };
    await act(async () => screen.update(element()));
    await screen.pressByTestIdAsync(`${registry}.remove`);
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ set: [],
      remove: [{ purpose: 'registry', targetLinkId: binding.targetLinkId, registryOrigin: changed.registryOrigin }] }));
    detail = { ...detail, content: { ...detail.content, bindings: [] } };
    await act(async () => screen.update(element()));
    await screen.pressByTestIdAsync(`${registry}.add`);
    await act(async () => screen.findHostByTestId(`${registry}.origin.input`)!.props.onChangeText('other.registry'));
    expect(screen.getTextContent()).not.toContain('ownServer');
    await screen.pressByTestIdAsync(`${registry}.secret`);
    await act(async () => refreshSavedSecretCatalog(context.accountLifetime.scope, { includeMaterial: false }));
    await measureMountedCollections(screen);
    await screen.pressByTestIdAsync(`saved-secret-picker:saved:${entry.ref}`);
    await screen.pressByTestIdAsync(`${registry}.save`);
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ set: [{ ...binding, registryOrigin: 'https://other.registry',
      source: { ...binding.source, resourceRevision: entry.revision } }], remove: [] }));
    // The list opens an encrypted secret's content only for its name.
    if (mode === 'plain') {
      expect(home.request.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/resources/materials'))).toHaveLength(0);
    }
  } finally { controller.retire(); context.dispose(); }
});

it.each([
  ['action_interactive_review_required', false],
  ['approval_stale', false],
  ['machine_unavailable', false],
  ['action_interactive_review_required', true],
] as const)('opens recovery from Settings after %s (Railpack: %s)', async (code, railpack) => {
  const mode = 'plain';
  let boundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  const writes: unknown[] = [];
  home = await createSecretSettingsTestHarness({ mode, settings: authoringSettings, token: authoringToken, serverIdentityId: `srv_${(railpack ? 'd' : { action_interactive_review_required: '1', approval_stale: '2', machine_unavailable: '3' }[code]).repeat(32)}`,
    handleRequest: async (path, init) => path.startsWith('/v1/deployments/environments/')
      ? Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink) })
      : boundary?.handle(new URL(path, context.endpointUrl), init) ?? null });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { encryption } = await context.resolveAccountEncryption();
  const { createDeploymentActions } = await import('./deploymentActions');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const recovered: string[] = [];
  const requested: string[] = [];
  const { ModalProvider } = await import('@/modal');
  const initial = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId! }) });
  const detail = { ...initial,
    content: railpack ? { ...initial.content, definition: { kind: 'repository' as const, ref: 'main', railpack: {} },
      ownServer: { ...initial.content.ownServer!, rollout: 'startFirst' as const } } : initial.content,
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(initial), memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  boundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl,
    serverIdentityId: context.serverIdentityId!, accountId: context.accountId, machineId: detail.environment.controllerMachineId,
    actionId: 'deployments.environments.update', tokenEpoch: 0, ...(encryption ? { encryption } : {}), execute: (raw, invocationContext) => {
      const input = DeploymentActionInputSchemasV1['deployments.environments.update'].parse(raw);
      writes.push(input.patch?.ownServer);
      // A controller without a presenter carries its review back and admits only a confirmation of that review.
      if (code === 'action_interactive_review_required'
        && invocationContext.invocation.presentUserConfirmation?.reviewDigest === CARRIED_REVIEW_DIGEST) {
        return { ok: true, environmentId: input.environmentId, revision: input.expectedRevision + 1 };
      }
      return { ok: false, error: code, input };
    }, failure: result => typeof result === 'object' && result !== null && 'ok' in result && result.ok === true ? null
      : { errorCode: code, error: code, ...(code === 'action_interactive_review_required' ? { details: {
        review: { actionArgs: (result as { input: unknown }).input, preview: { summary: 'Start the new release first' } },
        reviewDigest: CARRIED_REVIEW_DIGEST } } : {}) } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const actions = createDeploymentActions(context.accountLifetime, detail.environment.projectSourceId);
  const editing = { actions, serverId: home.scope.serverId, review: { pendingId: null, request(artifactId: string) { requested.push(artifactId); }, open() {}, openRecovery(destination: string) { recovered.push(destination); } }, onChanged() {} };
  const element = () => <ModalProvider><ListPresentationProvider value="page"><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
    definitionDocument={{ document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', changed: false, change() {}, readDraft: () => null }}
    demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
    editing={editing} lifetime={context.accountLifetime} /></ListPresentationProvider></ModalProvider>;
  try {
    const screen = await renderScreen(element());
    const rollout = 'project-deployments.environment.settings.rollout.rollout';
    if (railpack) {
      expect(screen.findByTestId(`${rollout}:startFirst`)?.props.accessibilityState).toMatchObject({ disabled: true });
      await screen.pressByTestIdAsync(`${rollout}:recreate`);
    } else {
      await screen.pressByTestIdAsync(`${rollout}:startFirst`);
    }
    const refused = `project-deployments.outcome.refused.${code === 'machine_unavailable' ? 'machine' : 'other'}`;
    if (code === 'action_interactive_review_required') {
      // The person confirms the controller's own review natively; the exact Save runs once more with it,
      // never a self-approval Artifact and never a failure banner.
      await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
      expect(writes).toEqual([{ rollout: railpack ? 'recreate' : 'startFirst' }]);
      await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      expect(requested).toEqual([]);
      expect(screen.findByTestId(refused)).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(screen.findByTestId(refused)).not.toBeNull());
    const banner = screen.find(node => node.props.testID === refused && node.props.tone !== undefined);
    // The outcome shows inside the section whose control was pressed, not at the page lead.
    let section = banner.parent;
    while (section && section.props.testID !== 'project-deployments.environment.settings.rollout') section = section.parent;
    expect(section).not.toBeNull();
    // A refusal that needs a fresh review is "needs you" (amber) with its review, never a rose failure.
    if (code === 'approval_stale') {
      expect(banner.props).toMatchObject({ tone: 'warning', title: 'Waiting for your review' });
    }
    await screen.pressByTestIdAsync(`${refused}.action`);
    if (code === 'machine_unavailable') expect(recovered).toEqual(['machines']);
    else await vi.waitFor(() => expect(writes).toHaveLength(2));
  } finally { controller.retire(); context.dispose(); }
});


it('opens Environment alert setup before its first deployment instead of showing an unavailable placeholder', async () => {
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings,
    token: authoringToken, serverIdentityId: `srv_${'4'.repeat(32)}`,
    handleRequest: async path => path === '/v3/automations/query'
      ? Response.json({ automations: [], nextCursor: null }) : null });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { createDeploymentActions } = await import('./deploymentActions');
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const { ModalProvider } = await import('@/modal');
  const initial = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId! }) });
  const detail = { ...initial, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const actions = createDeploymentActions(context.accountLifetime, detail.environment.projectSourceId);
  try {
    const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
      definitionDocument={{ document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', changed: false, change() {}, readDraft: () => null }}
      demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
      editing={{ actions, serverId: home.scope.serverId, review: { pendingId: null, request() {}, open() {} }, onChanged() {} }}
      lifetime={context.accountLifetime} /></ModalProvider>);
    await screen.pressByTestIdAsync('project-deployments.environment.settings.checks-alerts.alerts');
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.settings.checks-alerts.setup')).not.toBeNull());
  } finally { controller.retire(); context.dispose(); }
});

it.each(['backups', 'checks-alerts'] as const)('brings the addressed Settings section into view, not Servers & build (%s)', async section => {
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings,
    token: authoringToken, serverIdentityId: `srv_${(section === 'backups' ? '5' : '7e').repeat(section === 'backups' ? 32 : 16)}`,
    handleRequest: async path => path === '/v3/automations/query'
      ? Response.json({ automations: [], nextCursor: null }) : null });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const { ModalProvider } = await import('@/modal');
  const initial = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: context.serverIdentityId! }) });
  const detail = { ...initial, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(context.accountLifetime) });
  const revealed: string[] = [];
  try {
    // The scroll boundary: a section host reports which section it holds when the page scrolls it into view.
    await renderScreen(<ModalProvider><DeploymentEnvironmentSettingsPanel detail={detail} controller={controller}
      definitionDocument={{ document: detail.content.definition.kind === 'stored' ? detail.content.definition.document : '', changed: false, change() {}, readDraft: () => null }}
      demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
      focusSection={section} /></ModalProvider>, {
      createNodeMock: (element) => {
        const testID = (element.props as { children?: { props?: { testID?: unknown } } }).children?.props?.testID;
        return typeof testID === 'string' && testID.startsWith('project-deployments.environment.settings.')
          ? { scrollIntoView: () => { revealed.push(testID); } } : null;
      },
    });
    await vi.waitFor(() => expect(revealed).toEqual([`project-deployments.environment.settings.${section}`]));
  } finally { controller.retire(); context.dispose(); }
});

it.each([
  { hasDatabasePage: true, reader: false },
  { hasDatabasePage: false, reader: false },
  { hasDatabasePage: false, reader: true, history: 'entries' },
  { hasDatabasePage: false, reader: true, history: 'empty' },
  { hasDatabasePage: false, reader: true, history: 'refused' },
])('opens configured Backups ($hasDatabasePage Database page, $reader read-only, $history history)', async ({ hasDatabasePage, reader, history }) => {
  let historyBoundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  let historyReads = 0;
  const serverIdentityId = `srv_${(history === 'refused' ? 'e3' : history === 'empty' ? 'e2' : reader ? 'e1' : hasDatabasePage ? 'b1' : 'c1').repeat(16)}`;
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId });
  const base = createDeploymentEnvironmentDetailV1({ environment: reader ? { ...environment,
    capabilities: { ...environment.capabilities, role: 'reader', deploy: false, manage: false,
      manageBindings: false, manageTargets: false, delete: false, editData: false } } : environment });
  const environmentId = base.environment.id;
  const detail = createDeploymentEnvironmentDetailV1({ ...base, content: { ...base.content,
    backup: { configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 'open' },
      occurrenceId: 'nightly', config: {}, credentialBindings: [], ownership: { environmentId, prefix: 'backup/' },
      sources: [hasDatabasePage ? { kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }
        : { kind: 'volume', sourceId: 'app-files', service: 'app', volume: 'files', consistency: 'stopDuringCopy' }],
      retention: { kind: 'keepEverything' } },
    ...(hasDatabasePage ? { template: {
      templateRef: { sourceId: 'apps', itemId: 'postgres', version: '17', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
      services: ['postgres'], data: [{ engine: 'postgres', service: 'postgres', port: 5432 }],
    } } : {}),
  } });
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId, handleRequest: async (path, init) => {
      if (path === `/v1/deployments/environments/${environmentId}`) {
        return Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(row => row.targetLink) });
      }
      // The hosted Workflow details ask the same route with a query string.
      if (path.split('?', 1)[0] === '/v3/automations/query') {
        const watchers = AutomationSavedHealthWatchersRequestV1Schema.safeParse(JSON.parse(String(init?.body)));
        return Response.json(watchers.success ? { savedHealthWatchers: [], nextCursor: null } : { automations: [], nextCursor: null });
      }
      return historyBoundary?.handle(new URL(path, context.endpointUrl), init) ?? null;
    } });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { ModalProvider } = await import('@/modal');
  const runtimeTargetLink = selectDeploymentRuntimeTargetLinkV1(detail)!;
  const member = runtimeTargetLink.members[0]!;
  historyBoundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl, serverIdentityId,
    accountId: context.accountId, machineId: member.machineId, installationId: member.installationId,
    actionId: 'deployments.backups.history', tokenEpoch: 0,
    failure: result => result === 'refused' ? { errorCode: 'action_forbidden', error: 'action_forbidden' } : null,
    execute: () => {
      historyReads++;
      if (history === 'refused') return 'refused';
      if (reader) return { kind: 'history', audience: 'reader', environmentId, history: { entries: history === 'empty' ? [] : [
        { action: 'backup', completedAt: 12345, state: 'succeeded' },
      ] } };
      return { kind: 'history', environmentId, configRevision: 1, history: { entries: [] } };
    } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
    } });
  const section = 'project-deployments.environment.settings.backups';
  const openDatabase = vi.fn();
  try {
    const screen = await renderScreen(<ModalProvider><DeploymentEnvironmentSettingsPanel
      detail={{ ...detail, runtimeTargetLink, memberVersions: {}, secretRevisions: [], builtInUrls: [] }} controller={controller}
      definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} demand={{ mounted: true, visible: true, focused: true }}
      machineName={id => id} environmentTitle={() => null} focusSection="backups" lifetime={context.accountLifetime}
      review={{ pendingId: null, request() {}, open() {} }} onOpenDatabase={hasDatabasePage ? openDatabase : null}
    /></ModalProvider>);
    try {
      if (!reader) await waitForHomeGovernance(() => expect(screen.findByTestId(`${section}.schedule.on`)).not.toBeNull());
      if (hasDatabasePage) {
        await screen.pressByTestIdAsync(`${section}.database.postgres`);
        expect(openDatabase).toHaveBeenCalledWith('postgres');
        expect(screen.findByTestId(`${section}.status`)).toBeNull();
      } else {
        await vi.waitFor(() => expect(historyReads).toBe(1));
        expect(screen.findByTestId(`${section}.status`) !== null).toBe(!reader);
        if (reader) {
          expect(screen.findByTestId(`${section}.history.reader.0`) !== null).toBe(history === 'entries');
          expect(screen.findByTestId(`${section}.history.empty`) !== null).toBe(history === 'empty');
          expect(screen.findByTestId(`${section}.history.unavailable`) !== null).toBe(history === 'refused');
          expect(screen.findByTestId(`${section}.operations.run`)).toBeNull();
          expect(screen.findByTestId(`${section}.operations.restore`)).toBeNull();
        }
      }
      await flushHookEffects();
      expect(historyReads).toBe(hasDatabasePage ? 0 : 1);
    } finally { await screen.unmount(); }
  } finally { controller.retire(); context.dispose(); }
});

it('defers backup schedule and history reads while Settings Backups is hidden and coalesces them to one workflow.trigger.list when presented', async () => {
  let historyBoundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  let historyReads = 0;
  let backupScheduleQueries = 0;
  const unexpectedAutomationQueries: unknown[] = [];
  const automationQueryPath = '/v3/automations/query';
  const hostedDetailsPath = `${automationQueryPath}?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`;
  const serverIdentityId = `srv_${'d1'.repeat(16)}`;
  const base = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId }) });
  const environmentId = base.environment.id;
  const detail = createDeploymentEnvironmentDetailV1({ ...base, content: { ...base.content,
    backup: { configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 'open' },
      occurrenceId: 'nightly', config: {}, credentialBindings: [], ownership: { environmentId, prefix: 'backup/' },
      sources: [{ kind: 'volume', sourceId: 'app-files', service: 'app', volume: 'files', consistency: 'stopDuringCopy' }],
      retention: { kind: 'keepEverything' } },
  } });
  home = await createSecretSettingsTestHarness({ mode: 'plain', settings: authoringSettings, token: authoringToken,
    serverIdentityId, handleRequest: async (path, init) => {
      if (path === `/v1/deployments/environments/${environmentId}`) {
        return Response.json({ ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(row => row.targetLink) });
      }
      if (path.split('?', 1)[0] === automationQueryPath) {
        const query: unknown = JSON.parse(String(init?.body));
        const watchers = AutomationSavedHealthWatchersRequestV1Schema.safeParse(query);
        if (path === automationQueryPath && watchers.success && watchers.data.savedHealthWatchers.serverId === serverIdentityId
          && watchers.data.savedHealthWatchers.environmentId === environmentId && watchers.data.cursor === undefined) {
          return Response.json({ savedHealthWatchers: [], nextCursor: null });
        }
        const details = AutomationDefinitionDetailsRequestSchema.safeParse(query);
        if (path === hostedDetailsPath && details.success && details.data.limit === AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS) {
          // The HTTP codec inserts the first-page size even when the caller supplied no selection.
          const { details: _details, limit: _defaultPageSize, ...selection } = details.data;
          if (isUnfilteredAccountDetailCensusRequest(selection)) {
            backupScheduleQueries++;
            return Response.json({ automations: [], nextCursor: null });
          }
          const { healthCheckSources, ...otherSelection } = selection;
          if (healthCheckSources && 'environmentId' in healthCheckSources
            && healthCheckSources.environmentId === environmentId && isUnfilteredAccountDetailCensusRequest(otherSelection)) {
            return Response.json({ automations: [], nextCursor: null });
          }
        }
        unexpectedAutomationQueries.push({ path, query });
        return new Response(null, { status: 400 });
      }
      return historyBoundary?.handle(new URL(path, context.endpointUrl), init) ?? null;
    } });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const context = await captureLazyActionAccountContext(home.scope.serverId);
  const { ModalProvider } = await import('@/modal');
  const runtimeTargetLink = selectDeploymentRuntimeTargetLinkV1(detail)!;
  const member = runtimeTargetLink.members[0]!;
  historyBoundary = await createExternalActionAccountHttpBoundary({ serverUrl: context.endpointUrl, serverIdentityId,
    accountId: context.accountId, machineId: member.machineId, installationId: member.installationId,
    actionId: 'deployments.backups.history', tokenEpoch: 0, execute: () => {
      historyReads++;
      return { kind: 'history', environmentId, configRevision: 1, history: { entries: [] } };
    } });
  const controller = createDeploymentReadControllerV1({ scope: { ...home.scope, projectSourceId: detail.environment.projectSourceId },
    transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
    } });
  const panel = (demand: { mounted: boolean; visible: boolean; focused: boolean }) => (
    <ModalProvider><DeploymentEnvironmentSettingsPanel
      detail={{ ...detail, runtimeTargetLink, memberVersions: {}, secretRevisions: [], builtInUrls: [] }} controller={controller}
      definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} demand={demand}
      machineName={id => id} environmentTitle={() => null} focusSection="backups" lifetime={context.accountLifetime}
      review={{ pendingId: null, request() {}, open() {} }} onOpenDatabase={null}
    /></ModalProvider>
  );
  try {
    const screen = await renderScreen(panel({ mounted: true, visible: false, focused: false }));
    try {
      await flushHookEffects();
      expect(historyReads).toBe(0);
      expect(backupScheduleQueries).toBe(0);
      expect(unexpectedAutomationQueries).toEqual([]);
      await screen.update(panel({ mounted: true, visible: true, focused: true }));
      await vi.waitFor(() => {
        expect(unexpectedAutomationQueries).toEqual([]);
        expect({ historyReads, backupScheduleQueries }).toEqual({ historyReads: 1, backupScheduleQueries: 1 });
      });
      await flushHookEffects();
      expect({ historyReads, backupScheduleQueries }).toEqual({ historyReads: 1, backupScheduleQueries: 1 });
      expect(unexpectedAutomationQueries).toEqual([]);
    } finally { await screen.unmount(); }
  } finally { controller.retire(); context.dispose(); }
});
