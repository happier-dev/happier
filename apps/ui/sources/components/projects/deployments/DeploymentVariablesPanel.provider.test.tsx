// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { environmentSecretBindingIdentityV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/jsonSchemaValidation';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const routing = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routing.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
// Test Renderer paints the real menu inline at the external DOM renderer boundary.
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async importOriginal => (await import('@/dev/testkit/mocks/popover'))
  .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));



const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { createDeploymentActions } = await import('./deploymentActions');
const { DeploymentVariablesPanel } = await import('./DeploymentVariablesPanel');
const { useEnvironmentSecretBindingsDraft } = await import('./useEnvironmentSecretBindingsDraft');
await import('@/sync/ops/actions/defaultActionExecutor');
let restoreLocks: (() => void) | null = null;
beforeEach(async () => { restoreLocks = installBrowserStorageLockBoundary(); await homes.reset(); resetSavedSecretCatalogEngineForTests(); resetSavedSecretCatalogSnapshotsForTests(); });
afterEach(async () => { await standardCleanup(); restoreLocks?.(); restoreLocks = null; });

it.each(['allowed', 'managed'] as const)('removes selected variables through the atomic draft editor with %s outcome and shared keyboard selection', async outcome => {
  const serverId = await homes.addHome({ name: 'Variables', serverUrl: 'https://variables-selection.test',
    serverIdentityId: `srv_${'d'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const source = { kind: 'value' as const, value: 'production' };
  const bindings = (['build', 'runtime'] as const).map(phase => ({ purpose: 'variable' as const, name: 'MODE', phase, source }));
  const detail = { ...base, environment: { ...base.environment, serverId }, content: { ...base.content,
    bindings: [...bindings, { purpose: 'variable' as const, name: 'TOKEN', phase: 'runtime' as const, source },
      { purpose: 'variable' as const, name: 'KEEP', phase: 'runtime' as const, source }] } };
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  let current: readonly EnvironmentSecretBindingV1[] = detail.content.bindings;
  function Page() {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: null,
      managedIdentities: outcome === 'managed' ? new Set([environmentSecretBindingIdentityV1(bindings[0]!)]) : undefined });
    current = draft.editor.rows.map(row => row.binding);
    return <DeploymentVariablesPanel draft={draft} phone={false} environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>);
  await measureMountedCollections(screen);
  const { Collection } = await import('@happier-dev/plugin-ui');
  const collection = screen.findAllByType(Collection).find(node => node.props.testID === 'project-deployments.environment.variables.table')!;
  const store = collection.props.selection?.multiple?.store;
  expect(store, 'Variables opts into shared selection').toBeDefined();
  const pressKey = async (name: string, key: string, modifiers = {}) => {
    const id = `project-deployments.environment.variable.${name}`;
    await act(async () => screen.findHostByTestId(id)!.props.onFocus?.({}));
    await act(async () => screen.findHostByTestId(id)!.props.onKeyDown({
      key, preventDefault() {}, stopPropagation() {}, ...modifiers,
    }));
  };
  await pressKey('MODE', 'x');
  expect([...store.getSnapshot().selectedKeys]).toEqual([collection.props.model.keys[0]]);
  await pressKey('MODE', 'ArrowDown', { shiftKey: true });
  expect(store.getSnapshot().selectedKeys.size).toBe(2);
  await pressKey('TOKEN', ' ');
  expect(store.getSnapshot().selectedKeys.size).toBe(1);
  await pressKey('MODE', 'a', { ctrlKey: true });
  expect(store.getSnapshot().selectedKeys.size).toBe(3);
  await pressKey('MODE', 'Escape');
  expect(store.getSnapshot().selectedKeys.size).toBe(0);
  await pressKey('MODE', 'x');
  await pressKey('MODE', 'ArrowDown', { shiftKey: true });
  expect(screen.findAllHostsByTestId('project-deployments.environment.variables.selection')).toHaveLength(1);
  expect(screen.findByTestId('happier-list-selection-bar')).toBeNull();
  // Removing only edits the unsaved draft; Save is the person's one decision.
  await screen.pressByTestIdAsync('project-deployments.environment.variables.remove-selected');
  if (outcome === 'allowed') {
    expect(current.map(binding => binding.purpose === 'variable' ? binding.name : '')).toEqual(['KEEP']);
    expect(screen.findByTestId('project-deployments.environment.variables.save')).not.toBeNull();
  } else {
    expect(current).toHaveLength(4);
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    for (const name of ['MODE', 'TOKEN']) expect(screen.findAllByType(SurfaceStateCard)
      .find(node => node.props.testID === `project-deployments.environment.variable.${name}.remove.failed`)?.props.diagnosticCode).toBe('managed');
  }
});

it('shows a phase collision without replacing either value and allows a retry', async () => {
  const serverId = await homes.addHome({ name: 'Variable phases', serverUrl: 'https://variable-phases.test',
    serverIdentityId: `srv_${'f'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const bindings = (['build', 'runtime'] as const).map(phase => ({ purpose: 'variable' as const, name: 'MODE', phase,
    source: { kind: 'value' as const, value: phase } }));
  const detail = { ...base, environment: { ...base.environment, serverId }, content: { ...base.content, bindings } };
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  let draft!: ReturnType<typeof useEnvironmentSecretBindingsDraft>;
  function Page() {
    draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: null });
    return <DeploymentVariablesPanel draft={draft} phone={false} environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>);
  const id = 'project-deployments.environment.variable.MODE.phase';
  const { t } = await import('@/text');
  const tryBoth = async () => {
    const build = screen.findAllHostsByTestId(id).find(node => node.props.accessibilityLabel.endsWith(t('projects.deployments.phaseBuild')))!;
    await act(async () => { build.props.onPress(); });
    await vi.waitFor(() => expect(screen.findByTestId(`${id}.both`)).not.toBeNull());
    await screen.pressByTestIdAsync(`${id}.both`);
    await vi.waitFor(() => expect(screen.findByTestId(`${id}.both`)).toBeNull());
  };
  try {
    await measureMountedCollections(screen);
    await tryBoth();
    expect(draft.editor.rows.map(row => row.binding)).toEqual(bindings);
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const card = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === `${id}.failed`);
    await vi.waitFor(() => expect(card()?.props.diagnosticCode).toBe('duplicate_identity'));
    await act(async () => { draft.editor.putMany([], [environmentSecretBindingIdentityV1(bindings[1]!)]); });
    await tryBoth();
    await vi.waitFor(() => expect(draft.editor.rows.map(({ binding }) =>
      binding.purpose === 'variable' ? { phase: binding.phase, source: binding.source } : binding))
      .toEqual(bindings.map(({ phase }) => ({ phase, source: bindings[0]!.source }))));
    expect(card()).toBeUndefined();
  } finally { await screen.unmount(); }
});

it.each([{ settlement: 'saved', choice: 'useOurs' }, { settlement: 'saved', choice: 'keepTheirs' },
  { settlement: 'storage conflict', choice: 'useOurs' }, { settlement: 'custody refused', choice: 'useOurs' }] as const)('reads masked provider metadata and saves $choice with $settlement visible through the public Variables owner', async ({ settlement, choice }) => {
  const serverId = await homes.addHome({ name: 'App Home', serverUrl: `https://variables-${settlement.replace(' ', '-')}-${choice.toLowerCase()}.test`,
    serverIdentityId: `srv_${(settlement === 'storage conflict' ? '9' : choice === 'keepTheirs' ? '8' : '7').repeat(32)}`, accountId: 'owner', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const detail = { ...base, environment: { ...base.environment, serverId }, content: { ...base.content,
    bindings: [{ purpose: 'variable' as const, name: 'MODE', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'production' } }] } };
  const targetLink = detail.targetLinks[0]!.targetLink;
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
  const metadata = { v: 1 as const, variables: [
    { key: 'MODE', providerId: 'env-mode', present: true,
      secret: true, owned: true, drift: 'changed' as const, providerRevision: 'provider-revision' },
    { key: 'REMOVED', providerId: 'env-removed', present: false, secret: true, owned: true, drift: 'changed' as const },
    { key: 'EXTERNAL', providerId: 'env-external', present: true, secret: true, owned: false, drift: 'unknown' as const },
  ] };
  const providerResponse = createDeferred<void>();
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: async raw => {
      const input = DeploymentActionInputSchemasV1['deployments.observation.get'].parse(raw);
      reads.push(input);
      expect(input).toMatchObject({ environmentId: detail.environment.id, targetLinkId: targetLink.id, variables: true });
      await providerResponse.promise;
      return { ok: true, environment: detail.environment, targetLink, providerVariables: metadata,
        credentialPrincipal: { kind: 'account', accountId: 'owner',
          purpose: { consumer: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, purpose: 'manage' },
          target: { kind: 'account', account: { service: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, accountId: 'credential' } } } };
    } });
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.bindings.set',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0,
    failure: () => settlement === 'storage conflict' ? { errorCode: 'deployment_conflict', error: 'deployment_conflict',
      effectAttempted: true, details: { providerVariables: { ...metadata, failures: [], persisted: false } } }
      : settlement === 'custody refused' ? { errorCode: 'secret_missing', error: 'secret_missing',
        effectAttempted: false, details: { key: 'PRIVATE_TOKEN' } } : null,
    execute: raw => {
      const input = DeploymentActionInputSchemasV1['deployments.bindings.set'].parse(raw);
      writes.push(input);
      const providerVariables = { ...metadata, failures: [], persisted: settlement === 'saved' };
      return settlement === 'saved'
        ? { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1, providerVariables }
        : { ok: false, error: 'deployment_conflict', effectAttempted: true, details: { providerVariables } };
    } });
  const actions = createDeploymentActions(lifetime, detail.environment.projectSourceId);
  const desktop = settlement === 'saved' && choice === 'useOurs';
  function Page({ visible }: Readonly<{ visible: boolean }>) {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: actions.setBindings });
    return <DeploymentVariablesPanel draft={draft} phone={!desktop} environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={targetLink.id} providerVariablesActive={visible}
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const render = (visible: boolean) => <ListPresentationProvider value="page"><Page visible={visible} /></ListPresentationProvider>;
  const screen = await renderScreen(render(false), {
    createNodeMock: () => ({ offsetTop: 0, offsetHeight: 44, scrollTo() {}, getBoundingClientRect: () => new DOMRect(0, 0, 320, 44) }),
  });
  expect(reads).toHaveLength(0);
  try {
    await act(async () => { screen.update(render(true)); });
    await measureMountedCollections(screen, { width: desktop ? 704 : 320 });
    if (desktop) {
      expect(screen.getTextContent()).toContain('Value from');
      expect(screen.getTextContent()).not.toContain('Changed on the platform');
    }
  } finally {
    providerResponse.resolve();
  }
  const key = 'project-deployments.environment.variables.provider.MODE';
  await vi.waitFor(() => {
    if (desktop) {
      expect(screen.getTextContent()).toContain('Value from');
      expect(screen.getTextContent()).toContain('Changed on the platform');
    }
    expect(screen.findByTestId(key)).not.toBeNull();
  });
  expect(reads).toHaveLength(1);
  expect(screen.getTextContent()).toContain('EXTERNAL');
  expect(screen.getTextContent()).not.toContain('REMOVED');
  expect(screen.getTextContent()).not.toContain('provider-revision');
  await screen.pressByTestIdAsync(`${key}.${choice}`);
  await screen.pressByTestIdAsync('project-deployments.environment.variables.save');
  if (settlement === 'custody refused') {
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.variables.refused.other')).not.toBeNull());
    expect(screen.getTextContent()).toContain('A required secret is missing. Add it to this Environment before deploying again.');
    await screen.pressByTestIdAsync('project-deployments.environment.variables.refused.other.details');
    expect(screen.getTextContent()).toContain('PRIVATE_TOKEN');
    expect(screen.getTextContent()).toContain('secret_missing');
    expect(screen.findByTestId('project-deployments.environment.variables.save')).not.toBeNull();
    expect(reads).toHaveLength(1);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ providerVariables: { useOurs: ['MODE'], keepTheirs: [] } });
    return;
  }
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ providerVariables: { useOurs: choice === 'useOurs' ? ['MODE'] : [], keepTheirs: choice === 'keepTheirs' ? ['MODE'] : [] }, set: [], remove: [] });
  if (settlement === 'storage conflict') {
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.variables.provider.unpersisted')).not.toBeNull());
    expect(screen.findByTestId('project-deployments.environment.variables.save')).not.toBeNull();
  } else {
    // Clean save with providerVariables and zero failures accepts metadata in place without a redundant observation refresh.
    await act(async () => { await Promise.resolve(); });
    expect(reads).toHaveLength(1);
  }
});

it('refreshes provider variables only when save reports partial provider sync failures', async () => {
  const serverId = await homes.addHome({ name: 'Partial Provider Save', serverUrl: 'https://variables-provider-partial.test',
    serverIdentityId: `srv_${'e'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const detail = { ...base, environment: { ...base.environment, serverId }, content: { ...base.content,
    bindings: [{ purpose: 'variable' as const, name: 'MODE', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'production' } }] } };
  const targetLink = detail.targetLinks[0]!.targetLink;
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
  const metadata = { v: 1 as const, variables: [{ key: 'MODE', providerId: 'env-mode', present: true,
    secret: true, owned: true, drift: 'changed' as const, providerRevision: 'provider-revision' }] };
  const reads: unknown[] = [];
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: async raw => {
      reads.push(DeploymentActionInputSchemasV1['deployments.observation.get'].parse(raw));
      return { ok: true, environment: detail.environment, targetLink, providerVariables: metadata,
        credentialPrincipal: { kind: 'account', accountId: 'owner',
          purpose: { consumer: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, purpose: 'manage' },
          target: { kind: 'account', account: { service: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, accountId: 'credential' } } } };
    } });
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.bindings.set',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: raw => {
      DeploymentActionInputSchemasV1['deployments.bindings.set'].parse(raw);
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1,
        providerVariables: { ...metadata, failures: [{ key: 'MODE', code: 'provider_request_failed' }], persisted: true } };
    } });
  const actions = createDeploymentActions(lifetime, detail.environment.projectSourceId);
  function Page() {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: actions.setBindings });
    return <DeploymentVariablesPanel draft={draft} phone environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={targetLink.id} providerVariablesActive
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>, {
    createNodeMock: () => ({ offsetTop: 0, offsetHeight: 44, scrollTo() {}, getBoundingClientRect: () => new DOMRect(0, 0, 320, 44) }),
  });
  await measureMountedCollections(screen, { width: 320 });
  const key = 'project-deployments.environment.variables.provider.MODE';
  await vi.waitFor(() => expect(screen.findByTestId(key)).not.toBeNull());
  expect(reads).toHaveLength(1);
  await screen.pressByTestIdAsync(`${key}.useOurs`);
  await screen.pressByTestIdAsync('project-deployments.environment.variables.save');
  await vi.waitFor(() => expect(reads).toHaveLength(2));
  await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.variables.provider.partial')).not.toBeNull());
});


it('says who can read the platform variables when the computer refuses a member', async () => {
  const serverId = await homes.addHome({ name: 'Member Variables', serverUrl: 'https://variables-provider-member.test',
    serverIdentityId: `srv_${'f'.repeat(32)}`, accountId: 'member', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const detail = { ...base, environment: { ...base.environment, serverId } };
  const targetLink = detail.targetLinks[0]!.targetLink;
  const lifetime = { scope: { serverId, accountId: 'member' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: () => null,
    failure: () => ({ errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: 403 } }) });
  const actions = createDeploymentActions(lifetime, detail.environment.projectSourceId);
  function Page() {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: actions.setBindings });
    return <DeploymentVariablesPanel draft={draft} phone environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={targetLink.id} providerVariablesActive
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>);
  const unavailable = 'project-deployments.environment.variables.provider.unavailable';
  await vi.waitFor(() => expect(screen.findByTestId(unavailable)).not.toBeNull());
  expect(screen.getTextContent()).toContain('Only someone who can manage the computer that deploys this Environment can do this.');
});


it.each(['hydrated', 'header-only'] as const)('adds a scoped Railway database reference from %s links to the reviewed Variables draft', async linkRead => {
  const serverId = await homes.addHome({ name: 'Railway Variables', serverUrl: `https://railway-variables-${linkRead}.test`,
    serverIdentityId: `srv_${(linkRead === 'hydrated' ? 'a' : 'c').repeat(32)}`, accountId: 'owner', currentAccount: true });
  const { plugin: railwayData } = await import('../../../../../../packages/plugins/deployment-railway/src/manifest');
  const { manifest: railwayRuntime } = await import('../../../../../../packages/plugins/deploy-railway/src/manifest');
  const runtimeTitle = 'Connected Railway';
  const runtimeTarget = railwayRuntime.contributes.deploymentTargets![0]!;
  const declarations = [{ manifest: railwayData.manifest }, { manifest: { ...railwayRuntime,
    contributes: { ...railwayRuntime.contributes, deploymentTargets: [{ ...runtimeTarget, title: runtimeTitle }] } },
  }];
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
  const context = await captureLazyActionAccountContext(serverId);
  const lifetime = context.accountLifetime;
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: railwayData.manifest,
    activate: api => railwayData.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' }),
    accountLifetime: lifetime, publishProjection: true });
  const base = createDeploymentEnvironmentDetailV1();
  const environment = { ...base.environment, serverId };
  const connectedAccount = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'railway-account' };
  const projectId = 'shop-project';
  const railwayEnvironmentId = 'staging-id';
  const adopted = (role: 'runtime' | 'data', linkId: string, localId: string, pluginId: string, serviceId: string, environmentId: string) => ({
    targetLink: createDeploymentTargetLinkHeaderV1({ id: linkId, environmentId: environment.id, role,
      targetKind: role === 'runtime' ? 'railway' : 'railway-postgresql', machines: [], members: [], contentArtifactId: `artifact-${linkId}`,
      source: { kind: 'plugin', contribution: { pluginId, localId } } }),
    content: { providerIdentity: { providerAccountId: projectId, providerResourceId: serviceId, providerEnvironment: environmentId },
      providerEnvironment: { kind: 'native' as const, selection: { projectId, environmentId, serviceId } },
      preparedNative: { projectName: linkId },
      credentialPrincipal: { kind: 'account' as const, accountId: 'owner',
        purpose: { consumer: { pluginId, localId: role === 'runtime' ? 'service-link' : 'postgresql-link' }, purpose: 'cloud-api' },
        target: { kind: 'account' as const, account: connectedAccount } },
    },
  });
  const app = adopted('runtime', 'railway-app', 'runtime', 'happier.deploy.railway', 'app-service', railwayEnvironmentId);
  const other = adopted('data', 'other-database', 'postgresql', railwayData.manifest.id, 'other-service', 'production-id');
  const selected = adopted('data', 'orders-database', 'postgresql', railwayData.manifest.id, 'orders-service', railwayEnvironmentId);
  const detached = { targetLink: createDeploymentTargetLinkHeaderV1({
    ...selected.targetLink, id: 'detached-database', contentArtifactId: 'artifact-detached-database', state: 'detached', detachedAtMs: 1,
  }) };
  const databaseLinks = [other, selected];
  if (linkRead === 'header-only') {
    for (const { targetLink, content } of databaseLinks) {
      await context.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
        header: { kind: 'deployment-target-link.v1', title: content.preparedNative.projectName }, body: JSON.stringify(content) });
    }
  }
  const detail = { ...base, environment: { ...environment, runtimeTargetLinkId: app.targetLink.id },
    targetLinks: [app, detached, ...databaseLinks.map(row => linkRead === 'hydrated' ? row : { targetLink: row.targetLink })],
    content: { ...base.content, bindings: [] }, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const observations: unknown[] = [];
  const admissionFailures: string[] = [];
  const writes: unknown[] = [];
  const reference = '${{Orders.DATABASE_URL}}';
  const referenceAction = railwayData.manifest.contributes.actions?.find(action => action.id === 'postgresql-connection-reference')!;
  const validReferenceInput = compilePluginJsonSchema(referenceAction.inputSchema!);
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(row => row.targetLink) } });
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.invoke', requesterInvocation: 'required',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0,
    failure: output => typeof output === 'object' && output !== null && 'code' in output && typeof output.code === 'string'
      ? { errorCode: output.code, error: output.code } : null,
    execute: raw => {
      const invocation = getActionSpec('action.invoke').inputSchema.parse(raw);
      observations.push(invocation);
      const input = invocation.input;
      if (!validReferenceInput(input)) {
        admissionFailures.push('invalid_parameters');
        return { code: 'invalid_parameters' };
      }
      const stored = input && typeof input === 'object' && 'targetLinkId' in input
        ? databaseLinks.find(row => row.targetLink.id === input.targetLinkId) : undefined;
      if (!stored || !input || typeof input !== 'object' || !('preparedNative' in input)
        || !sameStrictJsonValue(input.preparedNative, stored.content.preparedNative)) {
        admissionFailures.push('deployment_access_denied');
        return { code: 'deployment_access_denied' };
      }
      if (stored !== other) return { reference };
      admissionFailures.push('target_mismatch');
      return { code: 'target_mismatch' };
    } });
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.bindings.set',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: raw => {
      writes.push(DeploymentActionInputSchemasV1['deployments.bindings.set'].parse(raw));
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1 };
    } });
  const actions = createDeploymentActions(lifetime, detail.environment.projectSourceId);
  function Page() {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: actions.setBindings });
    return <DeploymentVariablesPanel draft={draft} phone environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={app.targetLink.id} providerVariablesActive={false}
      scope={lifetime.scope} lifetime={lifetime} providerDatabase={{ detail, declarations: declarations.map(d => ({ manifest: PluginPortableReleaseManifestV1Schema.parse(d.manifest) })), inspect: actions.inspectPlatformTarget }} />;
  }
  const databaseArtifactIds = new Set([...databaseLinks, detached].map(row => row.targetLink.contentArtifactId));
  const databaseReads = () => homes.requestsFor('/v1/artifacts/read').map(request => request.input)
    .filter(input => input && typeof input === 'object' && 'artifactIds' in input
      && Array.isArray(input.artifactIds) && input.artifactIds.some(id => databaseArtifactIds.has(id)));
  const beforeReads = databaseReads().length;
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>, {
    createNodeMock: element => element.type === 'div' ? document.createElement('div')
      : ({ offsetTop: 0, offsetHeight: 44, scrollTo() {}, getBoundingClientRect: () => new DOMRect(0, 0, 320, 44) }),
  });
  try {
    const add = 'project-deployments.environment.variables.add';
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    expect(observations).toEqual([]);
    expect(databaseReads()).toHaveLength(beforeReads);
    await screen.pressByTestIdAsync(add);
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.items?.some((item: { id: string }) => item.id === 'providerDatabase'));
    await vi.waitFor(() => expect(menu()?.props.open).toBe(true));
    expect(menu()!.props.items.find((item: { id: string }) => item.id === 'providerDatabase')?.title).toContain(runtimeTitle);
    await act(async () => menu()!.props.onSelect('providerDatabase'));
    await act(async () => screen.changeTextByTestId(`${add}.name`, 'APP_DATABASE'));
    const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
    const selector = () => screen.findAllByType(ValueFieldSelect).find(node => node.props.testID === `${add}.railwayDatabase.source`)!;
    expect(selector().props.selectedId).toBeNull();
    expect(selector().props.items.map(({ id }: { id: string }) => id)).toEqual(databaseLinks.map(row => row.targetLink.id));
    expect(databaseReads().slice(beforeReads)).toEqual(
      linkRead === 'header-only' ? [{ artifactIds: databaseLinks.map(row => row.targetLink.contentArtifactId) }] : [],
    );
    expect(observations).toEqual([]);
    await act(async () => selector().props.onSelect(other.targetLink.id));
    await screen.pressByTestIdAsync(`${add}.save`);
    await vi.waitFor(() => expect(screen.findByTestId(`${add}.railwayDatabase.failed`)).not.toBeNull());
    expect(admissionFailures).toEqual(['target_mismatch']);
    expect(writes).toEqual([]);
    await act(async () => selector().props.onSelect(selected.targetLink.id));
    await screen.pressByTestIdAsync(`${add}.save`);
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.variables.save')).not.toBeNull());
    expect(writes).toEqual([]);
    expect(observations).toEqual([expect.objectContaining({ input: expect.objectContaining({ targetLinkId: other.targetLink.id }) }),
      expect.objectContaining({ action: { pluginId: railwayData.manifest.id, localId: 'postgresql-connection-reference' },
        input: expect.objectContaining({ targetLinkId: selected.targetLink.id, providerIdentity: selected.content.providerIdentity,
          preparedNative: selected.content.preparedNative,
          runtimeProviderIdentity: app.content.providerIdentity, runtimeProviderEnvironment: app.content.providerEnvironment }) })]);
    await screen.pressByTestIdAsync('project-deployments.environment.variables.save');
    await vi.waitFor(() => expect(writes).toEqual([expect.objectContaining({ environmentId: detail.environment.id,
      set: [{ purpose: 'variable', name: 'APP_DATABASE', phase: 'runtime', grantRef: expect.any(String),
        source: { kind: 'value', value: reference } }], remove: [] })]));
  } finally { await screen.unmount(); await installed.dispose(); context.dispose(); }
});

it('says nothing about the platform in the rows when the provider read failed, only the retryable notice (RAILWAY-VISUAL-ACCEPT D3)', async () => {
  const serverId = await homes.addHome({ name: 'Failed Provider Read', serverUrl: 'https://variables-provider-failed.test',
    serverIdentityId: `srv_${'b'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const detail = { ...base, environment: { ...base.environment, serverId }, content: { ...base.content,
    bindings: [{ purpose: 'variable' as const, name: 'MODE', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'production' } }] } };
  const targetLink = detail.targetLinks[0]!.targetLink;
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0,
    failure: () => ({ errorCode: 'provider_unavailable', error: 'provider_unavailable' }),
    execute: () => { throw new Error('The failed read has no result'); } });
  const actions = createDeploymentActions(lifetime, detail.environment.projectSourceId);
  function Page() {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: actions.setBindings });
    return <DeploymentVariablesPanel draft={draft} phone={false} environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={targetLink.id} providerVariablesActive
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>, {
    createNodeMock: () => ({ offsetTop: 0, offsetHeight: 44, scrollTo() {}, getBoundingClientRect: () => new DOMRect(0, 0, 1200, 44) }),
  });
  await measureMountedCollections(screen);
  await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.variables.provider.unavailable')).not.toBeNull());
  await measureMountedCollections(screen);
  const text = screen.getTextContent();
  expect(text).toContain('Value from');
  expect(text).not.toMatch(/on the platform|not there yet/iu);
});

it.each(['vercel', 'cloudflare-workers'] as const)('names saved variables %s does not have and sends them with the same Save', async targetKind => {
  const workers = targetKind === 'cloudflare-workers';
  const serverId = await homes.addHome({ name: 'Unsent variables', serverUrl: `https://unsent-${targetKind}.test`,
    serverIdentityId: `srv_${(workers ? '7' : '8').repeat(32)}`, accountId: 'owner', currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const value = { kind: 'value' as const, value: 'production' };
  const targetLink = { ...base.targetLinks[0]!.targetLink, targetKind, machines: [], members: [], source: { kind: 'plugin' as const,
    contribution: { pluginId: 'happier.deploy-vercel', localId: 'vercel' } } };
  const detail = { ...base, environment: { ...base.environment, serverId, runtimeTargetLinkId: targetLink.id },
    targetLinks: [{ targetLink }], content: { ...base.content, bindings: [
      { purpose: 'variable' as const, name: 'MODE', phase: 'runtime' as const, source: value },
      { purpose: 'variable' as const, name: 'BUILD_ID', phase: 'build' as const, source: value },
      { purpose: 'variable' as const, name: 'THEIRS', phase: 'runtime' as const, source: value }] } };
  const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
  const fact = (key: string, owned: boolean) => ({ key, providerId: `env-${key}`, present: true, secret: false, owned, drift: 'unknown' as const });
  let atPlatform = [fact('THEIRS', false)];
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: async () => ({ ok: true, environment: detail.environment, targetLink,
      providerVariables: { v: 1, variables: atPlatform },
      credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, purpose: 'manage' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, accountId: 'credential' } } } }) });
  const saves: unknown[] = [];
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.bindings.set',
    machineId: detail.environment.controllerMachineId, tokenEpoch: 0, execute: raw => {
      saves.push(raw);
      atPlatform = [fact('THEIRS', false), fact('MODE', true), ...(workers ? [] : [fact('BUILD_ID', true)])];
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1, providerVariables: { v: 1, persisted: true,
        variables: atPlatform,
        failures: workers ? [{ key: 'BUILD_ID', code: 'deployment_content_unavailable' }] : [] } };
    } });
  const actions = createDeploymentActions(lifetime, detail.environment.projectSourceId);
  function Page() {
    const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
      snapshot: { status: 'ready', value: detail, failure: null }, setBindings: actions.setBindings });
    return <DeploymentVariablesPanel draft={draft} phone environmentName={() => null} sealedOn={null}
      review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
      projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={targetLink.id} providerTargetKind={targetKind} providerVariablesActive
      scope={lifetime.scope} lifetime={lifetime} />;
  }
  const screen = await renderScreen(<ListPresentationProvider value="page"><Page /></ListPresentationProvider>, {
    createNodeMock: () => ({ offsetTop: 0, offsetHeight: 44, scrollTo() {}, getBoundingClientRect: () => new DOMRect(0, 0, 320, 44) }),
  });
  await measureMountedCollections(screen, { width: 320 });
  const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
  const notice = (name: string) => screen.findAllByType(AttentionBanner)
    .find(node => node.props.testID === `project-deployments.environment.variables.provider.${name}`)?.props;
  await vi.waitFor(() => expect(notice('notSent')?.details).toEqual(workers ? ['MODE'] : ['MODE', 'BUILD_ID']));
  const neverTaken = () => screen.findAllHostsByTestId('project-deployments.environment.variables.provider.buildUnsupported').length;
  expect(neverTaken()).toBe(workers ? 1 : 0);
  // The row says what the person has to know; what can't be compared is no status, and the choice is explained once.
  const said = (name: string) => screen.findAllHostsByTestId(`project-deployments.environment.variables.provider.${name}`)
    .map(host => screen.getTextContent(host));
  expect(said('MODE')).toEqual(['Not there yet']);
  expect(said('BUILD_ID')).toEqual(workers ? [] : ['Not there yet']);
  expect(said('THEIRS')).toEqual([expect.stringMatching(/^The platform has its own value\s*Use ours\s*Keep theirs$/u)]);
  expect(screen.findAllHostsByTestId('project-deployments.environment.variables.provider.choice')).toHaveLength(1);
  await act(async () => notice('notSent')!.action!.onPress());
  await vi.waitFor(() => expect(notice('notSent')).toBeUndefined());
  expect(saves).toEqual([expect.objectContaining({ environmentId: detail.environment.id, expectedRevision: detail.environment.revision, set: [], remove: [] })]);
  // What the platform never takes is said once, by the standing line.
  expect(notice('partial')).toBeUndefined();
  expect(neverTaken()).toBe(workers ? 1 : 0);
  expect(said('MODE')).toEqual(['On the platform']);
});
