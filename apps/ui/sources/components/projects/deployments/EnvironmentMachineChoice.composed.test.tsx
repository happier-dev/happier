import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import { createDeploymentActions } from './deploymentActions';
import type { DeploymentDraftFrame } from './DeploymentEnvironmentDraft';
import { dockerEngine } from '../../../../../../packages/plugins/machine-recipes/src/dockerEngine';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const native = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(native.rpc));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { SoftwareInputFields } = await import('@/components/store/StoreSoftwareInputs');
const { MachineSetupRecipeInputs } = await import('@/components/settings/machines/managed/MachineSetupRecipeInputs');
const { DEPLOY_HOST_DOCKER_ITEM } = await import('@happier-dev/protocol/deployments/deployHostReadiness');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');

it.each(['absent', 'present'] as const)('renders the inspected repository Compose fact in Where (%s)', async compose => {
  const serverIdentityId = `srv_${'6'.repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Static app', serverUrl: 'https://deploy-host-static-app.test',
    accountId: 'alice', serverIdentityId, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  try {
    storage.setState({ profileScope: account.accountLifetime.scope });
    homes.answer(serverId, 'GET /v1/projects/sources/static-app', { body: { ok: true, canManage: true, source: {
      id: 'static-app', revision: 3, name: 'Bakery', owner: { kind: 'account', accountId: 'alice' }, audience: [],
      createdByAccountId: 'alice', defaultRef: 'main', repository: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'alice/bakery', cloneUrl: 'https://github.com/alice/bakery.git' }, protocol: 'https',
      },
    } } });
    const source = { sourceId: 'static-app', revision: 3 };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'bakery-checkout', serverId: serverIdentityId,
      machineId: 'host', rootPath: '/work/bakery', createdAtMs: 1, source, repositoryObservation: {
        source, observedAtMs: 2, coverage: 'complete', rootFiles: { dockerfile: 'absent', compose }, applications: [],
      },
    }] });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'host',
      installationId: 'host-installation', activeAt: Date.now() })]);
    const onFrame = vi.fn();
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="static-app"
      phone={false} actions={null} steps={{ onFrame, onExit: () => {} }}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      await waitForHomeGovernance(() => expect(onFrame).toHaveBeenLastCalledWith(expect.objectContaining({
        step: 'where', source: expect.objectContaining({ title: 'Bakery' }),
      })));
      if (compose === 'absent') {
        expect(screen.getTextContent()).toMatch(/no Compose file at its root, so Happier builds/i);
      } else {
        expect(screen.getTextContent()).not.toMatch(/no Compose file at its root/i);
      }
      // Ask an agent says what it sets up, and only while the repository has no Compose file (PAGE-ACCEPT-176 R8-D7).
      await act(async () => { onFrame.mock.lastCall![0].press(); });
      await waitForHomeGovernance(() => expect(onFrame).toHaveBeenLastCalledWith(expect.objectContaining({ step: 'configure' })));
      const { Item } = await import('@/components/ui/lists/Item');
      const { t } = await import('@/text');
      const agent = screen.findAllByType(Item).find(node => node.props.testID === 'project-deployments.draft.agent');
      expect(agent ? agent.props.subtitle : 'hidden').toBe(compose === 'absent' ? t('projects.deployments.preparation.askAgentBody') : 'hidden');
      // The build that fits what was seen starts chosen, and a press still changes it.
      const composeFile = () => screen.findByTestId('project-deployments.draft.compose');
      expect(composeFile() === null).toBe(compose === 'absent');
      await screen.pressByTestIdAsync(`project-deployments.draft.buildStrategy:${compose === 'absent' ? 'compose' : 'railpack'}`);
      expect(composeFile() === null).toBe(compose === 'present');
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each([
  ['catalogTemplate', 'The catalog template supplies a Compose file.'],
  ['generatedFromImage', 'Happier creates a Compose file from the image.'],
] as const)('shows the %s Compose source in Where', async (kind, fact) => {
  const serverId = await homes.addHome({ name: 'Prepared app', serverUrl: `https://deploy-host-${kind}.test`,
    accountId: 'alice', serverIdentityId: `srv_${'7'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const source = kind === 'catalogTemplate' ? { catalogApp: { title: 'Bakery',
    template: { schemaVersion: 1 as const, title: 'Bakery', compose: { document: 'services:\n  app:\n    image: nginx:1\n', services: ['app'], profiles: [] },
      domains: [], variables: [], generatedSecrets: [], volumes: [] },
    templateRef: { sourceId: 'catalog', itemId: 'bakery', version: '1', ref: { kind: 'version' as const, version: '1' } } } }
    : { definitionKind: 'image' as const };
  const onFrame = vi.fn();
  try {
    storage.setState({ profileScope: account.accountLifetime.scope });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft {...source} lifetime={account.accountLifetime} sourceId={null}
      phone={false} actions={null} steps={{ onFrame, onExit: () => {} }}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      await waitForHomeGovernance(() => expect(onFrame).toHaveBeenLastCalledWith(expect.objectContaining({ step: 'where' })));
      expect(screen.getTextContent()).toContain(fact);
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each(['saved recipe', 'externally installed'] as const)('says a ready Machine with Docker %s is ready to host deploys', async installed => {
  const serverId = await homes.addHome({ name: `Host ready ${installed}`, serverUrl: `https://deploy-host-ready-${installed.replace(/\s+/g, '-')}.test`,
    accountId: 'alice', serverIdentityId: `srv_${(installed === 'saved recipe' ? '3' : 'a').repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
  const { t } = await import('@/text');
  native.rpc.mockImplementation(async () => ({ ok: false, code: 'unsupported' }));
  let planCalls = 0;
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    // On #211 the current Plan was empty, while Docker was installed outside Machine Setup.
    // With candidateCheckRecipes, a modern daemon settles readiness in 1 machines.setup.plan RPC.
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
        planCalls++;
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        if (installed === 'saved recipe') {
          return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
            desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
            support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
          } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
        }
        expect(target.candidateCheckRecipes).toEqual([{
          ref: DEPLOY_HOST_DOCKER_ITEM.selection.ref,
          inputs: { daemonConfig: {} },
        }]);
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], exclusions: [],
          support: [],
          candidateCheckSupport: [{ ref: DEPLOY_HOST_DOCKER_ITEM.selection.ref, status: 'satisfied' }],
        } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
      } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
      definitionKind="compose" phone={false} actions={null}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine');
      await waitForHomeGovernance(() => {
        expect(machine()).toBeDefined();
        expect(planCalls).toBe(1);
      });
      expect(screen.findByTestId('project-deployments.draft.hostNeedsSetup')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.hostUnchecked')).toBeNull();
      expect(homes.requestsFor('/v1/actions/machines.setup.plan').filter(request => request.serverId === serverId && request.method === 'POST')).toHaveLength(1);
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each(['strict-reject', 'omit-field'] as const)('falls back cleanly when an older daemon does not support candidateCheckRecipes (%s)', async compatMode => {
  const serverId = await homes.addHome({ name: `Host legacy ${compatMode}`, serverUrl: `https://deploy-host-legacy-${compatMode}.test`,
    accountId: 'alice', serverIdentityId: `srv_${(compatMode === 'strict-reject' ? '8' : '9').repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
  const { t } = await import('@/text');
  native.rpc.mockImplementation(async () => ({ ok: false, code: 'unsupported' }));
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none',
      failure: result => (result as { __rejectUnknownField?: boolean } | null)?.__rejectUnknownField
        ? { errorCode: 'invalid_parameters', error: 'invalid_parameters' }
        : null,
      execute: raw => {
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        if (compatMode === 'strict-reject' && target.candidateCheckRecipes !== undefined) {
          return { __rejectUnknownField: true };
        }
        const sources: NonNullable<typeof target.sources> = target.mode === 'check'
          ? target.sources ?? []
          : [{ kind: 'direct', setup: {} }];
        const hasDocker = sources.some(source => source.kind === 'direct' && source.setup.items?.some(item =>
          item.kind === 'softwareRecipe' && item.selection.ref.recipeId === DEPLOY_HOST_DOCKER_ITEM.selection.ref.recipeId));
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision: 0, sources, exclusions: [],
          support: hasDocker ? [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }] : [],
        } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
      } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
      definitionKind="compose" phone={false} actions={null}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine');
      await waitForHomeGovernance(() => {
        expect(machine()).toBeDefined();
        expect(homes.requestsFor('/v1/actions/machines.setup.plan').filter(request => request.serverId === serverId && request.method === 'POST')).toHaveLength(
          compatMode === 'strict-reject' ? 3 : 2,
        );
      });
      expect(screen.findByTestId('project-deployments.draft.hostNeedsSetup')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.hostUnchecked')).toBeNull();
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each(['unknown', 'unavailable', 'offline-target', 'owner-share'] as const)('keeps unknown hosting readiness out of recipe inputs and opens the Machine setup owner (%s)', async outcome => {
  const { t } = await import('@/text');
  const serverIdentityId = `srv_${(outcome === 'unknown' ? '4' : outcome === 'unavailable' ? '5' : '6').repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Host unchecked', serverUrl: `https://deploy-host-${outcome}.test`,
    accountId: 'alice', serverIdentityId, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const ref = DEPLOY_HOST_DOCKER_ITEM.selection.ref;
  const key = `${ref.pluginId}/${ref.recipeId}`;
  const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
    projection: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
      familiesById: { machineRecipes: { family: 'machineRecipes', entriesById: {
        [key]: { id: key, pluginId: ref.pluginId, pluginVersion: '1', definition: { id: ref.recipeId, ...dockerEngine } },
      } } } } });
  native.rpc.mockImplementation(async (request: { method: string }) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
    ? projection : { ok: false, code: 'unsupported' });
  const modes: unknown[] = [];
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none',
      failure: () => outcome === 'unavailable' ? { errorCode: 'target_unavailable', error: 'target_unavailable',
        details: { diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } }
        : outcome === 'owner-share' ? { errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
          failureCause: { phase: 'rpc.admission', errorClass: 'RpcError', errorCode: MACHINE_OWNER_SHARE_REQUIRED, httpStatus: 409 } }
        : null,
      execute: raw => {
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        modes.push(target.mode);
        const { homeId, machineId } = target;
        return { targets: [outcome === 'offline-target'
          ? { homeId, machineId, status: 'unavailable', reason: 'offline', errorCode: 'machine_offline' }
          : { homeId, machineId, plan: {
              desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], exclusions: [], support: [],
            } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: outcome !== 'offline-target' }] } };
      } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const retainDraftAndOpenSetup = vi.fn();
    const screen = await renderScreen(<DestinationInstanceHost tabId="deploy-draft" ref={{ kind: 'plugins', params: {} }}
      pathname="/plugins" focused visible navigation={{ push: vi.fn(), pushRetainingCurrent: retainDraftAndOpenSetup,
        replace: () => {}, back: () => {} }}>
      <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        definitionKind="compose" phone={false} actions={null} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />
    </DestinationInstanceHost>);
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostUnchecked')).not.toBeNull());
      expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(0);
      expect(screen.findAllByType(SoftwareInputFields)).toHaveLength(0);
      if (outcome === 'owner-share') {
        expect(screen.getTextContent()).toContain(t('errors.machineOwnerShareRequired', { owner: null }));
        expect(screen.getTextContent()).not.toContain(t('projects.deployments.platformLink.hostUnchecked'));
        expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')).toBeNull();
        return;
      }
      expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')?.props.disabled).toBe(false);
      await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.prepare');
      expect(retainDraftAndOpenSetup).toHaveBeenCalledWith(machinePageHref({ door: 'rail',
        target: { machineId: 'host', serverId: serverIdentityId }, tab: { id: 'setup' } }));
      expect(modes).toEqual(outcome === 'unknown' ? [undefined, 'check'] : [undefined]);
      if (outcome === 'unavailable' || outcome === 'offline-target') {
        const reason = outcome === 'offline-target' ? t('errors.daemonUnavailableBody') : t('errors.machineNotAnswering');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(reason));
        expect(screen.getTextContent()).not.toContain('reconnect_machine');
      }
      expect(homes.requestsFor('/v1/actions/machines.setup.plan').filter(request => request.serverId === serverId && request.method === 'POST')).toHaveLength(outcome === 'unknown' ? 2 : 1);
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each(['Home reconnects', 'Machine reconnects', 'reconnects before the read fails', 'Try again'] as const)('checks the Machine again after the connection dropped (%s)', async way => {
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  const { clearMachineRequestReachabilityForMachine } = await import('@/sync/domains/machines/reachability/machineReachability');
  const planPath = 'POST /v1/actions/machines.setup.plan';
  const slug = way.toLowerCase().replaceAll(' ', '-');
  const serverId = await homes.addHome({ name: 'Host dropped', serverUrl: `https://deploy-host-dropped-${slug}.test`,
    accountId: 'alice', serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  native.rpc.mockImplementation(async () => ({ ok: false, code: 'unsupported' }));
  let planCalls = 0;
  const answerPlan = () => answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
    actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
      planCalls++;
      const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
      if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
      const target = input.targets[0]!;
      return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
        desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
        support: [{ sourceIndex: 0, itemIndex: 0, status: 'drifted' }],
      } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
    } });
  const reconnect = () => act(async () => {
    if (way === 'Machine reconnects') clearMachineRequestReachabilityForMachine(account.accountLifetime.scope, 'host');
    else publishHomeAccountChange(serverId, undefined, { source: 'connected' });
  });
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerPlan();
    let dropped = 0;
    let failRead = () => {};
    const held = new Promise<void>(resolve => { failRead = resolve; });
    homes.answer(serverId, planPath, { select: async () => {
      dropped++;
      if (way === 'reconnects before the read fails') await held;
      return { dispatchThenFail: true };
    } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
      definitionKind="compose" phone={false} actions={null}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      const unchecked = () => screen.findByTestId('project-deployments.draft.hostUnchecked');
      const compose = () => screen.findAllByType(FieldTextInput).find(node => node.props.testID === 'project-deployments.draft.composeDocument')!;
      await waitForHomeGovernance(() => expect(dropped).toBeGreaterThan(0));
      await act(async () => { compose().props.onChangeText('services:\n  web:\n    image: nginx\n'); });
      if (way === 'reconnects before the read fails') {
        await answerPlan();
        await reconnect();
        await act(async () => { failRead(); });
      } else {
        await waitForHomeGovernance(() => expect(unchecked()).not.toBeNull());
        // Nothing asks again by itself while the connection is away.
        const askedWhileAway = dropped;
        await act(async () => { await Promise.resolve(); });
        expect(dropped).toBe(askedWhileAway);
        await answerPlan();
        if (way === 'Try again') await screen.pressByTestIdAsync('project-deployments.draft.hostUnchecked.retry');
        else await reconnect();
      }
      // The answer is a real one: Docker is missing. It replaces the failed check and offers no second read.
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostNeedsSetup')).not.toBeNull());
      expect(unchecked()).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.hostUnchecked.retry')).toBeNull();
      expect(compose().props.value).toBe('services:\n  web:\n    image: nginx\n');
      const answered = planCalls;
      await reconnect();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(planCalls).toBe(answered);
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each(['satisfied', 'drifted', 'changed elsewhere'] as const)('uses the reviewed Docker %s fact after a confirmed setup need', async status => {
  const serverId = await homes.addHome({ name: 'Host facts', serverUrl: `https://deploy-host-${status.replace(' ', '-')}.test`,
    accountId: 'alice', serverIdentityId: `srv_${({ satisfied: '1', drifted: '2', 'changed elsewhere': '3' }[status]).repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const ref = DEPLOY_HOST_DOCKER_ITEM.selection.ref;
  const key = `${ref.pluginId}/${ref.recipeId}`;
  // The remote daemon's projection and Plan responses are network boundaries.
  // Input rendering, validation, preparation, and the draft consume them through production owners.
  const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
    projection: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
      familiesById: { machineRecipes: { family: 'machineRecipes', entriesById: {
        [key]: { id: key, pluginId: ref.pluginId, pluginVersion: '1', definition: { id: ref.recipeId, ...dockerEngine } },
      } } } } });
  native.rpc.mockImplementation(async (request: { method: string }) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
    ? projection : { ok: false, code: 'unsupported' });
  const modes: unknown[] = [];
  let setupRevision = 0;
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        modes.push(target.mode);
        const desiredRevision = setupRevision;
        if (status === 'changed elsewhere') setupRevision = 1;
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision, sources: target.sources ?? [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
          support: [{ sourceIndex: 0, itemIndex: 0, status: target.mode === 'effects' && status === 'satisfied' ? 'satisfied' : 'drifted' }],
          ...(target.mode === 'effects' ? { recipePlans: [] } : {}),
        } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
      } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
      definitionKind="compose" phone={false} actions={null} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('project-deployments.draft.hostNeedsSetup')).not.toBeNull();
        expect(screen.findAllByType(SoftwareInputFields)).toHaveLength(1);
      });
      // One message for an unready Machine (lab d1d notready): its callout carries the one Review action.
      const callout = screen.findByTestId('project-deployments.draft.hostNeedsSetup')!;
      expect(callout.findAll((node: { props: Record<string, unknown> }) =>
        node.props.testID === 'project-deployments.draft.hostSetup.prepare').length).toBeGreaterThan(0);
      await act(async () => screen.findAllByType(SoftwareInputFields)[0]!.props.onPatch({ daemonConfig: {} }));
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.prepare');
      await waitForHomeGovernance(() => expect(modes).toEqual([undefined, 'effects']));
      if (status === 'changed elsewhere') {
        // The Machine's setup moved on since this draft read it: Retry reads it again, and the next Review holds.
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostSetup.failed.retry')).not.toBeNull());
        await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.failed.retry');
        await waitForHomeGovernance(() => {
          expect(modes).toEqual([undefined, 'effects', undefined]);
          expect(screen.findByTestId('project-deployments.draft.hostSetup.failed')).toBeNull();
        });
        await act(async () => screen.findAllByType(SoftwareInputFields)[0]!.props.onPatch({ daemonConfig: {} }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.prepare');
      }
      await waitForHomeGovernance(() => {
        if (status === 'satisfied') {
          expect(screen.findByTestId('project-deployments.draft.hostSetup')).toBeNull();
          expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(0);
          expect(screen.findByTestId('project-deployments.draft.hostUnchecked')).toBeNull();
        } else {
          expect(screen.findByTestId('project-deployments.draft.hostSetup')).not.toBeNull();
          expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(1);
        }
      });
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it('preserves settled host readiness by (lifetime, machineId) across target toggles without re-running machines.setup.plan', async () => {
  const { useDeployHostReadiness } = await import('./EnvironmentMachineChoice');
  const serverId = await homes.addHome({ name: 'Host cache', serverUrl: 'https://deploy-host-cache.test',
    accountId: 'alice', serverIdentityId: `srv_${'5'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  let planCalls = 0;
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
        planCalls++;
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected combined Plan request');
        const target = input.targets[0]!;
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
          support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
        } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
      } });
    let latestReadiness: string | null = null;
    function Probe(props: Readonly<{ lifetime: typeof account.accountLifetime | null; machineId: string | null }>) {
      latestReadiness = useDeployHostReadiness(props.lifetime, props.machineId).readiness;
      return null;
    }
    const screen = await renderScreen(<Probe lifetime={account.accountLifetime} machineId="host" />);
    try {
      await waitForHomeGovernance(() => expect(latestReadiness).toBe('ready'));
      expect(planCalls).toBe(1);
      // Toggle to a platform tile -> null lifetime / null machineId
      await screen.update(<Probe lifetime={null} machineId={null} />);
      expect(latestReadiness).toBeNull();
      // Toggle back to Own Server -> must reuse settled readiness immediately with 0 extra RPCs
      await screen.update(<Probe lifetime={account.accountLifetime} machineId="host" />);
      expect(latestReadiness).toBe('ready');
      expect(planCalls).toBe(1);
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

it.each(['succeeded', 'failed', 'switched Machine'] as const)('settles Docker setup inside the draft (%s)', async outcome => {
  const serverId = await homes.addHome({ name: 'Host fresh', serverUrl: `https://deploy-host-fresh-${outcome === 'switched Machine' ? 'switched' : outcome}.test`,
    accountId: 'alice', serverIdentityId: `srv_${'b'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const ref = DEPLOY_HOST_DOCKER_ITEM.selection.ref;
  const key = `${ref.pluginId}/${ref.recipeId}`;
  const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
    projection: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
      familiesById: { machineRecipes: { family: 'machineRecipes', entriesById: {
        [key]: { id: key, pluginId: ref.pluginId, pluginVersion: '1', definition: { id: ref.recipeId, ...dockerEngine } },
      } } } } });
  native.rpc.mockImplementation(async (request: { method: string }) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
    ? projection : { ok: false, code: 'unsupported' });
  const frames: DeploymentDraftFrame[] = [];
  const frame = () => frames.at(-1)!;
  const operationId = `docker-install-${outcome.replaceAll(' ', '-')}`;
  const otherMachine = { machineId: 'other-host', installationId: 'other-installation' };
  const observations: string[] = [];
  let installed = false;
  let applied = false;
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.apply', tokenEpoch: 0, requesterInvocation: 'optional', execute: raw => {
        ManagedMachineActionInputSchemasV1['machines.setup.apply'].parse(raw);
        applied = true;
        return { operationId };
      } });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      additionalMachines: [otherMachine],
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        if (target.mode !== 'effects') observations.push(target.machineId);
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision: 0, sources: target.sources ?? [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
          support: [{ sourceIndex: 0, itemIndex: 0, status: installed && target.machineId === 'host' ? 'satisfied' : 'drifted' }],
          ...(target.mode === 'effects' ? { recipePlans: [] } : {}),
        } }], review: { machineId: target.machineId, machines: [{ machineId: target.machineId, online: true }] } };
      } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
      createMachineFixture({ id: 'host', installationId: 'host-installation', activeAt: Date.now() }),
      createMachineFixture({ id: otherMachine.machineId, installationId: otherMachine.installationId, activeAt: Date.now() }),
    ]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
      initialMachineId="host" definitionKind="compose" phone={false} actions={createDeploymentActions(account.accountLifetime)}
      steps={{ onFrame: next => frames.push(next), onExit: () => {} }}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
      const enterSetup = async () => {
        await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
        await act(async () => frame().press());
        await waitForHomeGovernance(() => expect(frame()?.step).toBe('configure'));
      };
      const chooseMachine = async (id: string) => {
        await act(async () => frame().toWhere());
        const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
        await act(async () => machine().props.onSelectMachine({ id }));
        await enterSetup();
      };
      await enterSetup();
      await act(async () => {
        field('project-deployments.draft.nameField').props.onChangeText('Staging');
        field('project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n');
      });
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostSetup.open'), screen.getTextContent()).not.toBeNull());
      // At rest: the one line and its action; no recipe form under the map.
      expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(0);
      expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.open');
      await waitForHomeGovernance(() => {
        expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(1);
        expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')).not.toBeNull();
      });
      const applyId = 'project-deployments.draft.hostSetup.apply';
      const applyButton = () => screen.findAllByType(RoundButton).find(node => node.props.testID === applyId);
      await act(async () => screen.findAllByType(SoftwareInputFields)[0]!.props.onPatch({ daemonConfig: {} }));
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.hostSetup.prepare')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('project-deployments.draft.hostSetup.prepare');
      await waitForHomeGovernance(() => expect(screen.findByTestId(applyId)?.props.disabled, screen.getTextContent()).toBe(false));
      const { Modal } = await import('@/modal');
      vi.mocked(Modal.show).mockClear();
      await screen.pressByTestIdAsync(applyId);
      await waitForHomeGovernance(() => expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
        props: expect.objectContaining({ serverId: account.accountLifetime.scope.serverId, operationId }),
      })));
      expect(applied).toBe(true);
      expect(frame().primary.disabled).toBe(true);
      await waitForHomeGovernance(() => expect(applyButton()?.props.loading).toBe(true));
      if (outcome === 'switched Machine') {
        await chooseMachine(otherMachine.machineId);
        await waitForHomeGovernance(() => expect(observations).toContain(otherMachine.machineId));
      }
      const observedBeforeSettlement = [...observations];
      installed = outcome !== 'failed';
      const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
      await act(async () => actionOperationStore.mergeSnapshots({ serverId: account.accountLifetime.scope.serverId, snapshotComplete: true, snapshots: [{
        version: 1, revision: 1, operationId, actionId: 'machines.setup.apply', title: 'Install Docker',
        scope: { accountId: account.accountLifetime.scope.accountId, machineId: 'host' },
        state: installed ? 'succeeded' : 'failed', createdAt: 1, settledAt: 2, cancellation: 'unsupported',
      }] }));

      if (outcome === 'failed') {
        await waitForHomeGovernance(() => expect(applyButton()?.props).toMatchObject({ loading: false, disabled: false }));
        expect(frame().primary.disabled).toBe(true);
        expect(observations).toEqual(observedBeforeSettlement);
      } else {
        if (outcome === 'switched Machine') {
          expect(frame().primary.disabled).toBe(true);
          expect(observations.filter(id => id === otherMachine.machineId))
            .toEqual(observedBeforeSettlement.filter(id => id === otherMachine.machineId));
          await chooseMachine('host');
        }
        await waitForHomeGovernance(() => {
          expect(observations.slice(observedBeforeSettlement.length)).toEqual(['host']);
          expect(frame().primary.disabled).toBe(false);
          expect(screen.findByTestId(applyId)).toBeNull();
        });
      }
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});
