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
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { dockerEngine } from '../../../../../../packages/plugins/machine-recipes/src/dockerEngine';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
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

it.each(['unknown', 'unavailable', 'offline-target'] as const)('keeps unknown hosting readiness out of recipe inputs and opens the Machine setup owner (%s)', async outcome => {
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
        details: { diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } } : null,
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

it.each(['satisfied', 'drifted'] as const)('uses the reviewed Docker %s fact after a confirmed setup need', async status => {
  const serverId = await homes.addHome({ name: 'Host facts', serverUrl: `https://deploy-host-${status}.test`,
    accountId: 'alice', serverIdentityId: `srv_${(status === 'satisfied' ? '1' : '2').repeat(32)}`, currentAccount: true });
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
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        modes.push(target.mode);
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision: 0, sources: target.sources ?? [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
          support: [{ sourceIndex: 0, itemIndex: 0, status: target.mode === 'effects' ? status : 'drifted' }],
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

it('says a fresh Machine\'s setup in Setup as one line with its action, and opens the recipe questions only behind it', async () => {
  const serverId = await homes.addHome({ name: 'Host fresh', serverUrl: 'https://deploy-host-fresh.test',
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
  let frame: { step: string; press: () => void } | null = null;
  try {
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0,
      nextRetryAt: null, lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: 'host', installationId: 'host-installation',
      actionId: 'machines.setup.plan', tokenEpoch: 0, requesterInvocation: 'none', execute: raw => {
        const input = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
        if (!('targets' in input)) throw new Error('Expected the production combined Plan request');
        const target = input.targets[0]!;
        return { targets: [{ homeId: target.homeId, machineId: target.machineId, plan: {
          desiredRevision: 0, sources: target.sources ?? [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }], exclusions: [],
          support: [{ sourceIndex: 0, itemIndex: 0, status: 'drifted' }],
        } }], review: { machineId: 'host', machines: [{ machineId: 'host', online: true }] } };
      } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: 'host', installationId: 'host-installation', activeAt: Date.now(),
    })]);
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
      definitionKind="compose" phone={false} actions={null}
      steps={{ onFrame: next => { frame = next as typeof frame; }, onExit: () => {} }}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      await waitForHomeGovernance(() => expect(frame?.step).toBe('where'));
      await waitForHomeGovernance(async () => {
        await act(async () => frame?.press());
        expect(frame?.step).toBe('configure');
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
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});
