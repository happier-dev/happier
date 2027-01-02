import { machineMetadataKeysFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentTargetLinkProviderIntentInputV1Schema, DeploymentTargetLinkCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION, DEPLOYMENT_TARGETS_TEST_SERVICE, answerDeploymentTargetInspectForHome } from './deploymentPlatformTargetPlugin.testFixture';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const receiverRpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(receiverRpc.call));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { createDeploymentActions } = await import('./deploymentActions');
const { showDeploymentPlatformTargetSheet, useDeploymentPlatformTargets, useDeploymentTargetDeclarations } = await import('./DeploymentPlatformTargetSheet');
const { ModalProvider, Modal } = await import('@/modal');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { Item } = await import('@/components/ui/lists/Item');

afterEach(async () => {
  await act(async () => Modal.hideAll());
  standardCleanup();
});

it.each(['Vercel', 'Cloudflare'])('renders the personal %s connection and its owner separately', async platform => {
  const { DeploymentPlatformCredentialPrincipal } = await import('./DeploymentPlatformCredentialDisclosure');
  const screen = await renderScreen(<DeploymentPlatformCredentialPrincipal
    principal={{ kind: 'account', accountId: 'owner',
      purpose: { consumer: { pluginId: 'com.example.deploy', localId: 'deploy' }, purpose: 'deploy.manage' },
      target: { kind: 'account', account: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'token' } } }}
    scope={null} lifetime={null} serverId="deployment-home" platform={platform} />);
  const row = screen.findByType(Item);
  expect(row.props.detail).toBeTruthy();
  expect(row.props.title).toBe(`Deploys use this ${platform} connection`);
});

it('settles when Account availability arrives between the first read and its result', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Target availability', serverUrl: 'https://target-availability.test',
    serverIdentityId: 'srv_target_availability', accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } =
    await import('@/sync/domains/plugins/availability/projection');
  clearPluginAccountAvailabilityProjection();
  const hook = await renderHook(() => {
    // This effect queues publication before the picker reads. The microtask runs after that read and before its result
    // handler. The projection publishes only once, so another update cannot wake a late subscriber.
    React.useEffect(() => {
      queueMicrotask(() => replacePluginAccountAvailabilityProjection({ scope: context.accountLifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } }));
    }, []);
    return useDeploymentPlatformTargets(context.accountLifetime);
  });
  try {
    await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
  } finally {
    await hook.unmount();
    clearPluginAccountAvailabilityProjection();
    context.dispose();
  }
});

it.each([false, true, 'git-grant', 'pages-permission', 'builds-permission', 'branch-set', 'branch-kept', 'branch-unconfirmed', 'branch-permission'] as const)('finishes an acknowledged created resource by exact association without creating it again; ambiguous create stays uncertain (%s)', async ambiguous => {
  const pluginId = 'com.example.create-cloud';
  const providerUrl = 'https://console.provider.test/exact-created-beta';
  const browserOpen = vi.fn();
  vi.stubGlobal('open', browserOpen);
  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true, upload: true });
  const serverId = await homes.addHome({ name: 'Create cloud', serverUrl: 'https://create-cloud.test',
    serverIdentityId: `srv_${'c'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  try {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'create-environment', revision: 4, projectSourceId: 'source-app',
      serverId: context.serverIdentityId ?? serverId, controllerMachineId: 'controller', owner: { kind: 'account', accountId: 'owner' } });
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
      id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
    } } });
    const branchOutcome = ambiguous === 'branch-set' ? { status: 'set', branch: 'release' }
      : { status: ambiguous === 'branch-kept' ? 'defaultKept' : 'unconfirmed',
        ...(ambiguous === 'branch-kept' ? { branch: 'main' } : { previousBranch: 'main' }), requestedBranch: 'release',
        failureCause: ambiguous === 'branch-permission' ? { phase: 'deployment.cloudflare.link', errorClass: 'Error',
          errorCode: 'cloudflare_builds_configuration_edit_required', httpStatus: 403, nativeErrorCode: '10000' }
          : ambiguous === 'branch-unconfirmed' ? { phase: 'deployment.cloudflare.link', errorClass: 'Error',
            errorCode: null, httpStatus: 503 }
            : { phase: 'deployment.provider.branch', errorClass: 'Error', errorCode: 'branch_missing', httpStatus: 400 } };
    const creates: unknown[] = [];
    const associations: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.targets.link',
      machineId: environment.controllerMachineId, installationId: 'controller-installation', tokenEpoch: 0,
      execute: raw => {
        if (raw !== null && typeof raw === 'object' && 'providerCreate' in raw) {
          const input = DeploymentTargetLinkCreateIntentInputV1Schema.parse(raw);
          creates.push(input);
          if (ambiguous === 'git-grant') return { ok: false, error: 'needsGitAccess', details: { phase: 'link',
            reason: 'vercel_github_app_required', grantUrl: 'https://github.com/apps/vercel/installations/new' } };
          if (ambiguous === 'pages-permission') return { ok: false, error: 'credential_unavailable',
            details: { phase: 'link', requiredPermission: 'Pages Write' } };
          if (ambiguous === 'builds-permission') return { ok: false, error: 'cloudflare_builds_configuration_edit_required',
            details: { requiredPermission: 'Workers Builds Configuration (Edit)' } };
          if (typeof ambiguous === 'string' && ambiguous.startsWith('branch-')) return { ok: true,
            environmentId: environment.id, revision: 5, targetLinkId: 'created-link', targetLinkRevision: 1,
            productionBranchOutcome: branchOutcome };
          if (ambiguous) return { ok: false, error: 'action_outcome_unknown' };
          const { providerCreate, ...intent } = input;
          return { ok: false, error: 'deployment_link_incomplete', recovery: { ...intent, provisioned: true,
            provider: { credentialPrincipal: providerCreate.credentialPrincipal,
              providerIdentity: { providerAccountId: providerCreate.providerAccountId, providerResourceId: 'created-beta', providerEnvironment: 'production' },
              providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, providerUrl } } };
        }
        const input = DeploymentTargetLinkProviderIntentInputV1Schema.parse(raw);
        associations.push(input);
        if (associations.length === 1) return { ok: false, error: 'action_outcome_unknown' };
        return { ok: true, environmentId: environment.id, revision: 5, targetLinkId: 'created-link', targetLinkRevision: 1 };
      },
      failure: result => result !== null && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
        ? { errorCode: result.error, error: result.error, details: 'details' in result ? result.details : result, effectAttempted: true } : null,
    });
    // Variables saved before the link go out by the bindings Save, unchanged: accepted with a created branch, partly refused otherwise.
    const variableSaves: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.bindings.set',
      machineId: environment.controllerMachineId, installationId: 'controller-installation', tokenEpoch: 0,
      execute: raw => {
        variableSaves.push(raw);
        return { ok: true, environmentId: environment.id, revision: 6, providerVariables: { v: 1, variables: [], persisted: true,
          failures: ambiguous ? [] : [{ key: 'MODE', code: 'deployment_conflict' }] } };
      } });
    const onLinked = vi.fn();
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { ...environment, definition: { kind: 'repository' } }, ownerAccountId: 'owner',
      lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, environment.projectSourceId), onApproval: () => {},
      initialTargetKey: `${pluginId}/beta`, hasSavedVariables: true, onLinked }));
    const mode = () => screen.root.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(mode()).toBeDefined(); });
    const chooser = () => screen.root.findByType(ConnectedAccountPurposeTargetChooser);
    const selection = { kind: 'account', account: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'cloud-account' } } as const;
    expect(mode()!.props.value).toBe('existing');
    await act(async () => chooser().props.onChange(selection, null));
    await act(async () => mode()!.props.onChange('create'));
    expect(chooser().props.value).toEqual(selection);
    expect(screen.root.findAllByType(SegmentedChoiceItem).some(node => node.props.testID === 'project-deployments.platform.sourceMethod')).toBe(false);
    const patch = async (value: Record<string, unknown>) => act(async () => screen.root.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
    await patch({ providerAccountId: 'organization' });
    await patch({ resourceName: 'new-project' });
    await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    const disclosed = screen.findAllByType(Item);
    expect({ mode: mode()!.props.value, controller: disclosed.find(node => node.props.testID === 'project-deployments.platform.controller')?.props.detail,
      createAvailable: screen.findByTestId('project-deployments.platform.create') !== null }).toEqual({ mode: 'create', controller: environment.controllerMachineId, createAvailable: true });
    // The connection's caveat is said once, as the Connection row's description, not as a row of its own (PAGE-ACCEPT-176 R8-D4).
    expect({ principalRow: disclosed.some(node => node.props.testID === 'project-deployments.platform.access.principal'),
      connectionCaveat: chooser().props.description }).toEqual({ principalRow: false,
      connectionCaveat: 'Yours · deploys stop if you remove it or lose access' });
    await screen.pressByTestIdAsync('project-deployments.platform.create');
    if (ambiguous === 'git-grant') {
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId('project-deployments.platform.needsGitAccess')).not.toBeNull(); });
      const card = screen.root.findAllByType(SurfaceStateCard)
        .find(node => node.props.testID === 'project-deployments.platform.needsGitAccess');
      await act(async () => { await surfaceAction(card).onPress(); });
      expect(browserOpen.mock.calls.map(call => call[0])).toEqual(['https://github.com/apps/vercel/installations/new']);
      expect(associations).toHaveLength(0);
      return;
    }
    if (ambiguous === 'pages-permission' || ambiguous === 'builds-permission') {
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        const card = screen.root.findAllByType(SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.platform.linkRefused');
        const pages = ambiguous === 'pages-permission';
        expect(card?.props.diagnosticCode).toBe(pages ? 'credential_unavailable' : 'cloudflare_builds_configuration_edit_required');
        expect(card?.props.reason).toContain(pages ? 'Pages Write' : 'Workers Builds Configuration (Edit)');
        if (pages) expect(surfaceAction(card).label).toBe((await import('@/text')).t('settings.connectedServices'));
      });
      expect(associations).toHaveLength(0);
      return;
    }
    if (typeof ambiguous === 'string' && ambiguous.startsWith('branch-')) {
      await waitForHomeGovernance(async () => { await act(async () => {});
        const card = screen.root.findAllByType(SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.platform.productionBranch');
        expect(card).toBeDefined();
        expect(card?.props.kind).toBe(ambiguous === 'branch-set' ? 'success' : 'warning');
        expect(card?.props.reason).toContain(ambiguous === 'branch-kept' ? 'main' : 'release');
        if (ambiguous === 'branch-permission') {
          expect(card?.props.diagnosticCode).toBe('cloudflare_builds_configuration_edit_required');
          expect(screen.getTextContent()).toContain('Workers Builds Configuration (Edit)');
        }
        if (ambiguous === 'branch-unconfirmed') {
          expect(card?.props.diagnosticCode).toBeUndefined();
          expect(screen.getTextContent()).not.toContain('Workers Builds Configuration (Edit)');
          expect(screen.findByTestId('project-deployments.platform.needsGitAccess')).toBeNull();
        }
      });
      expect(creates).toHaveLength(1);
      expect(screen.findByTestId('project-deployments.platform.create')).toBeNull();
      expect(screen.findByTestId('project-deployments.platform.done')).not.toBeNull();
      const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
      const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
      await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [ActionOperationSnapshotV1Schema.parse({
        version: 1, operationId: `branch-result-${ambiguous}`, requestId: `branch-request-${ambiguous}`, revision: 2,
        actionId: 'deployments.targets.link', state: 'succeeded', title: 'Create runtime target',
        scope: { accountId: 'owner', machineId: environment.controllerMachineId }, createdAt: 1, startedAt: 2, settledAt: 3,
        cancellation: 'unsupported', domainRef: { kind: 'deploymentTargetLink', serverId, environmentId: environment.id,
          requestKey: DeploymentTargetLinkCreateIntentInputV1Schema.parse(creates[0]).requestKey, purpose: 'create' },
        result: { ok: true, environmentId: environment.id, revision: 5, targetLinkId: 'created-link', targetLinkRevision: 1,
          productionBranchOutcome: branchOutcome },
      })] }));
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId('project-deployments.platform.productionBranch')).not.toBeNull();
        expect(screen.findByTestId('project-deployments.platform.create')).toBeNull(); });
      await screen.pressByTestIdAsync('project-deployments.platform.done');
      expect(screen.findByTestId('project-deployments.platform')).toBeNull();
      expect(variableSaves).toEqual([expect.objectContaining({ environmentId: environment.id, expectedRevision: 5, set: [], remove: [] })]);
      expect(onLinked).toHaveBeenCalledWith({ variablesLeft: false });
      await act(async () => actionOperationStore.reset());
      return;
    }
    const recovery = () => screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === (ambiguous
      ? 'project-deployments.platform.outcomeUnknown' : 'project-deployments.platform.provisioned'));
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(recovery()).toBeDefined(); });
    expect(creates).toHaveLength(1);
    expect(mode()!.props.disabled).toBe(true);
    expect(DeploymentTargetLinkCreateIntentInputV1Schema.parse(creates[0]).providerCreate.sourceMethod).toBe('upload');
    expect(screen.findByTestId('project-deployments.platform.create')).toBeNull();
    if (ambiguous) {
      await act(async () => mode()!.props.onChange('existing'));
      await act(async () => mode()!.props.onChange('create'));
      expect(screen.findByTestId('project-deployments.platform.create')).toBeNull();
      expect(associations).toHaveLength(0);
      return;
    }
    await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'off');
    await screen.pressByTestIdAsync('project-deployments.platform.openProvider');
    expect(browserOpen).not.toHaveBeenCalled();
    await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'allowed');
    await screen.pressByTestIdAsync('project-deployments.platform.openProvider');
    expect(browserOpen.mock.calls.map(call => call[0])).toEqual([providerUrl]);
    await act(async () => { await surfaceAction(recovery()).onPress(); });
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(associations).toHaveLength(1); });
    expect(creates).toHaveLength(1);
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(recovery()).toBeDefined();
      expect(screen.findByTestId('project-deployments.platform.outcomeUnknown')).toBeNull();
      const refusal = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.platform.linkRefused');
      expect(refusal?.props.diagnosticCode).toBe('action_outcome_unknown');
    });
    await act(async () => { await surfaceAction(recovery()).onPress(); });
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(associations).toHaveLength(2); });
    expect(creates).toHaveLength(1);
    expect(associations.map(value => DeploymentTargetLinkProviderIntentInputV1Schema.parse(value).requestKey)).toEqual([
      (creates[0] as { requestKey: string }).requestKey, (creates[0] as { requestKey: string }).requestKey,
    ]);
    const associated = DeploymentTargetLinkProviderIntentInputV1Schema.parse(associations[1]);
    expect(associated).toMatchObject({
      provisioned: true,
      requestKey: (creates[0] as { requestKey: string }).requestKey,
      provider: { providerIdentity: { providerResourceId: 'created-beta' } },
    });
    // The platform kept one of its own values: the sheet closes and hands the page to Variables, where that is chosen.
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(onLinked).toHaveBeenCalledWith({ variablesLeft: true }); });
    expect(variableSaves).toEqual([expect.objectContaining({ environmentId: environment.id, expectedRevision: 5, set: [], remove: [] })]);
    expect(screen.findByTestId('project-deployments.platform')).toBeNull();
  } finally { await installed.dispose(); context.dispose(); }
});

it.each(['provisioned', 'unknown', 'unavailable', 'missingPlugin', 'staleRevision', 'revisionConflict', 'branchResult', 'branchResultAdvanced'] as const)('recovers the latest dismissed link operation on cold return without repeating native create (%s)', async outcome => {
  const ambiguous = outcome === 'unknown';
  const unavailable = outcome === 'unavailable';
  const missingPlugin = outcome === 'missingPlugin';
  const branchResult = outcome === 'branchResult' || outcome === 'branchResultAdvanced';
  const branchResultAdvanced = outcome === 'branchResultAdvanced';
  const staleRevision = outcome === 'staleRevision';
  const revisionConflict = outcome === 'revisionConflict';
  const pluginId = 'com.example.cold-create-cloud';
  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true });
  const serverId = await homes.addHome({ name: 'Cold create cloud', serverUrl: 'https://cold-create-cloud.test',
    serverIdentityId: `srv_${'b'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = missingPlugin ? null : await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const { ActionOperationSnapshotV1Schema, ACTION_OPERATION_RPC_METHODS_V2, projectActionOperationListSnapshotV1 } = await import('@happier-dev/protocol/actions/operations/v1');
  const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
  try {
    // An Environment edit can advance the revision while a Pages project is still waiting for its Link.
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'cold-create-environment', revision: branchResultAdvanced ? 6 : branchResult || staleRevision || revisionConflict ? 5 : 4, projectSourceId: 'source-app',
      serverId: context.serverIdentityId ?? serverId, controllerMachineId: 'current-controller', owner: { kind: 'account', accountId: 'owner' } });
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
      id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
    } } });
    const recovery = { serverId, environmentId: environment.id, expectedRevision: 4, requestKey: 'retained-create-key',
      targetId: 'beta', role: 'runtime', targetKind: 'beta', machines: [], provisioned: true,
      source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } },
      provider: { credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId, localId: 'create-beta' }, purpose: 'beta.manage' },
        target: { kind: 'account', account: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'cloud-account' } } },
      providerIdentity: { providerAccountId: 'organization', providerResourceId: 'cold-created-beta', providerEnvironment: 'production' },
      providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } };
    const result = branchResult ? { ok: true, environmentId: environment.id, revision: 5,
      targetLinkId: 'cold-link', targetLinkRevision: 1, productionBranchOutcome: { status: 'defaultKept', branch: 'main', requestedBranch: 'release',
        failureCause: { phase: 'deployment.provider.branch', errorClass: 'Error', errorCode: 'branch_missing', httpStatus: 400 } } }
      : ambiguous ? { ok: false, error: 'outcome_unknown' }
      : { ok: false, error: 'deployment_link_incomplete', recovery,
        ...(revisionConflict ? { failure: { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' } } : {}) };
    const full = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'cold-created-operation', revision: 2,
      actionId: 'deployments.targets.link', state: branchResult ? 'succeeded' : 'failed', scope: { accountId: 'owner', machineId: 'cold-controller' },
      title: 'Create runtime target', requestId: 'cold-created-request', createdAt: 1, startedAt: 2, settledAt: 3,
      cancellation: 'unsupported', domainRef: { kind: 'deploymentTargetLink', serverId, environmentId: environment.id, purpose: 'create', requestKey: recovery.requestKey },
      result: ambiguous ? undefined : result, error: branchResult ? undefined : { errorCode: result.error, error: result.error, effectAttempted: true } });
    actionOperationStore.mergeSnapshots({ serverId, snapshots: [projectActionOperationListSnapshotV1(full)] });
    actionOperationStore.dismissOperation({ serverId, operationId: full.operationId });
    const unrelated = ActionOperationSnapshotV1Schema.parse({ ...full, operationId: 'unrelated-linked-operation', requestId: 'unrelated-linked-request',
      state: 'succeeded', createdAt: 4, startedAt: 5, settledAt: 6, error: undefined,
      domainRef: { ...full.domainRef, purpose: 'associate', requestKey: 'another-create-key' },
      result: { ok: true, environmentId: environment.id, revision: 5, targetLinkId: 'another-link', targetLinkRevision: 1 } });
    const failedAssociation = ActionOperationSnapshotV1Schema.parse({ ...full, operationId: 'failed-association-operation', requestId: 'failed-association-request',
      state: 'failed', createdAt: 7, startedAt: 8, settledAt: 9, domainRef: { ...full.domainRef, purpose: 'associate' },
      result: undefined, error: { errorCode: 'deployment_conflict', error: 'deployment_conflict' } });
    actionOperationStore.mergeSnapshots({ serverId, snapshots: branchResult ? [] : [unrelated, failedAssociation], snapshotComplete: true });
    let resolveRead: ((value: unknown) => void) | undefined;
    const ownerRead = new Promise(resolve => { resolveRead = resolve; });
    receiverRpc.call.mockClear();
    receiverRpc.call.mockImplementation(async () => await ownerRead);
    const associations: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.targets.link',
      machineId: 'current-controller', installationId: 'current-controller-installation', tokenEpoch: 0,
      execute: raw => {
        // A repeated create cannot satisfy this assertion or be silently treated as recovery.
        const associated = DeploymentTargetLinkProviderIntentInputV1Schema.parse(raw);
        associations.push(associated);
        return { ok: true, environmentId: environment.id, revision: 5, targetLinkId: 'cold-link', targetLinkRevision: 1 };
      } });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const open = async () => act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { ...environment, definition: { kind: 'repository' } }, ownerAccountId: 'owner',
      lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, environment.projectSourceId), onApproval: () => {},
      initialTargetKey: `${pluginId}/beta` }));
    await open();
    const mode = () => screen.root.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('project-deployments.platform.pending')).not.toBeNull(); });
    if (!missingPlugin) {
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(mode()).toBeDefined(); });
      await act(async () => mode()!.props.onChange('create'));
    }
    expect(screen.findByTestId('project-deployments.platform.create')).toBeNull();
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(receiverRpc.call).toHaveBeenCalledWith(expect.objectContaining({ serverId, method: ACTION_OPERATION_RPC_METHODS_V2.get,
        machineId: 'cold-controller', payload: expect.objectContaining({ operationId: full.operationId, waitForTerminal: true }) }));
    });
    await act(async () => resolveRead!(unavailable ? { error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' } : { kind: 'found', operation: full }));
    if (staleRevision || branchResultAdvanced) {
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(screen.findByTestId('project-deployments.platform.create')).not.toBeNull();
      });
      expect(screen.findByTestId('project-deployments.platform.provisioned')).toBeNull();
      expect(screen.findByTestId('project-deployments.platform.productionBranch')).toBeNull();
      expect(screen.findByTestId('project-deployments.platform.linkRefused')).toBeNull();
      expect(associations).toHaveLength(0);
      return;
    }
    if (branchResult) {
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId('project-deployments.platform.productionBranch')).not.toBeNull();
        expect(screen.findByTestId('project-deployments.platform.done')).not.toBeNull();
        expect(screen.findByTestId('project-deployments.platform.create')).toBeNull(); });
      expect(associations).toHaveLength(0);
      await screen.pressByTestIdAsync('project-deployments.platform.done');
      expect(screen.findByTestId('project-deployments.platform')).toBeNull();
      return;
    }
    const card = () => screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === (unavailable
      ? 'project-deployments.platform.recoveryUnavailable' : ambiguous
        ? 'project-deployments.platform.outcomeUnknown' : 'project-deployments.platform.provisioned'));
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(card()).toBeDefined(); });
    expect(screen.findByTestId('project-deployments.platform.create')).toBeNull();
    expect(screen.findByTestId('project-deployments.platform.openProvider')).toBeNull();
    if (!ambiguous && !unavailable) {
      const previousFailure = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.platform.linkRefused');
      expect(previousFailure?.props.diagnosticCode).toBe('deployment_conflict');
    }
    if (unavailable) {
      expect(card()!.props.diagnosticCode).toBe('RPC_FORBIDDEN');
      expect(screen.findByTestId('project-deployments.platform.pending')).toBeNull();
      expect(associations).toHaveLength(0);
      return;
    }
    if (ambiguous) { expect(associations).toHaveLength(0); return; }
    await act(async () => { await surfaceAction(card()).onPress(); });
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(associations).toHaveLength(1); });
    expect(associations[0]).toMatchObject({ provisioned: true, requestKey: recovery.requestKey, expectedRevision: environment.revision,
      provider: { providerIdentity: { providerResourceId: recovery.provider.providerIdentity.providerResourceId } } });
    const later = ActionOperationSnapshotV1Schema.parse({ ...full, operationId: 'cold-linked-operation', requestId: 'cold-linked-request',
      state: 'succeeded', scope: { accountId: 'owner', machineId: 'current-controller' }, createdAt: 10, startedAt: 11, settledAt: 12, error: undefined,
      domainRef: { ...full.domainRef, purpose: 'associate' },
      result: { ok: true, environmentId: environment.id, revision: 5, targetLinkId: 'cold-link', targetLinkRevision: 1 } });
    await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [later], snapshotComplete: true }));
    await open();
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('project-deployments.platform.provisioned')).toBeNull(); });
  } finally {
    await act(async () => actionOperationStore.reset());
    await installed?.dispose();
    context.dispose();
  }
});

/** The action a rendered state card offers; a missing card or action fails the step. */
function surfaceAction(card: { props: Partial<React.ComponentProps<typeof SurfaceStateCard>> } | undefined) {
  const action = card?.props.action;
  if (!action || !action.onPress) throw new Error('Expected the state card to offer an action');
  return { ...action, onPress: action.onPress };
}

it.each(['empty provider choices', 'out-of-date Account relay', 'out-of-date relay in the inline editor'] as const)('offers one recovery for %s', async scenario => {
  const guided = scenario === 'out-of-date relay in the inline editor';
  const stale = scenario !== 'empty provider choices';
  const openRecovery = vi.fn();
  const { router } = await import('expo-router');
  const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
  const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
  const pluginId = stale ? 'com.example.stale-deploy' : 'com.example.empty-deploy';
  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { emptyChoices: true });
  const serverId = await homes.addHome({ name: 'Target options', serverUrl: stale ? 'https://stale-choices.test' : 'https://empty-choices.test',
    serverIdentityId: `srv_${'e'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const producer = await createPluginTestkit({ manifest: authored.manifest, module: authored });
  try {
  const definition = authored.manifest.contributes.inputTypes?.[0];
  if (!definition) throw new Error('Expected the declared input type');
  const typeRef = { pluginId, localId: definition.id };
  const resourceRef = qualifyPluginContributionReferenceV1(definition.options!.resource, pluginId);
  const resource = authored.manifest.contributes.resources?.find(entry => entry.id === resourceRef.localId);
  if (resource?.source !== 'dynamic') throw new Error('Expected the declared dynamic options Resource');
  const runtime = producer.registration('resources', resource.id);
  if (!runtime) throw new Error('Expected the authored options Resource registration');
  const machineId = 'empty-options-controller';
  // The remote daemon publishes these admitted declarations. UI routing and input normalization stay real.
  const receiverProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { inputTypes: { family: 'inputTypes', entriesById: {
      [buildQualifiedPluginContributionKey(typeRef)]: { id: buildQualifiedPluginContributionKey(typeRef), pluginId,
        pluginVersion: authored.manifest.version, definition },
    } } }, resourcesById: stale ? {} : { [buildQualifiedPluginContributionKey(resourceRef)]: {
      pluginId, id: resource.id, resourceKind: resource.kind, scope: resource.scope,
      execution: resource.execution, accountRuntimeDeclared: true,
    } } });
  receiverRpc.call.mockImplementation(async request => {
    expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    return { protocolVersion: 1, projection: receiverProjection };
  });
  await publishMachineInventoryForTest(context, [createMachineFixture({ id: machineId, activeAt: Date.now(), access: {
    custodian: { accountId: context.accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
  } })]);
  let optionReads = 0;
  await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.options.resolve', machineId,
    installationId: 'empty-options-installation', tokenEpoch: 0, execute: async raw => {
      const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
      const bytes = await runtime.read(createTestResourceInvocationContext());
      optionReads++;
      const page: unknown = JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes));
      return getActionSpec('action.options.resolve').outputSchema!.parse({ actionId: input.actionId ?? null,
        fieldPath: input.fieldPath ?? null, optionsSourceId: input.optionsSourceId ?? null,
        ...(page !== null && typeof page === 'object' ? page : {}) });
    } });
    const editor = { name: 'Site', environment: { id: 'environment', revision: 4, definition: { kind: 'repository' as const }, projectSourceId: '' },
      ownerAccountId: 'owner', lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''),
      onApproval: () => {}, initialTargetKey: `${pluginId}/beta` };
    const screen = await renderScreen(<ModalProvider>{guided
      ? <DeploymentPlatformTargetEditor {...editor} onPrepared={() => {}} onClose={() => {}} /> : null}</ModalProvider>);
    if (!guided) await act(async () => showDeploymentPlatformTargetSheet({ ...editor, onOpenRecoveryDestination: openRecovery }));
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1); });
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.onChange({ kind: 'account',
      account: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'cloud-account' } }, null));
    const failure = () => screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.platform.choicesFailed');
    const expectedCode = stale ? 'plugin_options_declaration_absent' : 'provider_options_empty';
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(failure()?.props.diagnosticCode).toBe(expectedCode); });
    if (!guided) expect(screen.findByTestId('project-deployments.platform.check')?.props.disabled).toBe(true);
    if (stale) {
      await act(async () => { await surfaceAction(failure()).onPress(); });
      if (guided) expect(router.push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.machines);
      else expect(openRecovery).toHaveBeenCalledExactlyOnceWith('machines');
      expect(optionReads).toBe(0);
      return;
    }
    const readsBeforeRetry = optionReads;
    await act(async () => { await surfaceAction(failure()).onPress(); });
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(optionReads).toBeGreaterThan(readsBeforeRetry);
      expect(failure()?.props.diagnosticCode).toBe('provider_options_empty'); });
  } finally {
    await producer.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('selects independent third-party targets before resolving their account, fields, options and Inspect Action', async () => {
  const pluginId = 'com.example.independent-deploy';
  const projectSourceId = 'source-independent-deploy';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const execution = DEPLOYMENT_TARGETS_TEST_EXECUTION;
  const inspections: { target: string; input: JsonValue }[] = [];
  let finishInspection = () => {};
  const inspecting = new Promise<void>(resolve => { finishInspection = resolve; });
  const authored = createDeploymentTargetsTestPlugin(pluginId, async (target, input) => { inspections.push({ target, input }); await inspecting; }, { upload: true });
  const serverId = await homes.addHome({ name: 'Independent targets', serverUrl: 'https://independent-targets.test',
    serverIdentityId: `srv_${'5'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, execution.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const actions = createDeploymentActions(context.accountLifetime, projectSourceId);
  const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'owner', machineId: 'runtime', plugin: authored });
  try {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', revision: 4, projectSourceId,
      serverId: context.serverIdentityId ?? serverId, controllerMachineId: 'runtime', owner: { kind: 'account', accountId: 'owner' } });
    homes.answer(serverId, 'GET /v1/deployments/environments/environment', { body: { ok: true, environment, targetLinks: [] } });
    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
      id: projectSourceId, revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' },
      audience: [], createdByAccountId: 'owner',
    } } });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { id: 'environment', revision: 4, definition: { kind: 'repository' }, projectSourceId, controllerMachineId: 'runtime' },
      ownerAccountId: 'owner', lifetime: context.accountLifetime, actions, onApproval: () => {} }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.root.findAllByType(DropdownMenu).some(node => node.props.testID === 'project-deployments.platform.choice')).toBe(true);
    });
    const picker = () => screen.root.findAllByType(DropdownMenu).find(node => node.props.testID === 'project-deployments.platform.choice')!;
    expect(picker().props.items.filter((item: { id: string }) => item.id.startsWith(pluginId)).map((item: { id: string }) => item.id))
      .toEqual([`${pluginId}/alpha`, `${pluginId}/beta`]);
    await act(async () => picker().props.onSelect(`${pluginId}/beta`));
    const chooser = () => screen.root.findByType(ConnectedAccountPurposeTargetChooser);
    expect(chooser().props.declaration).toMatchObject({ purpose: 'beta.manage', service });
    await act(async () => chooser().props.onChange({ kind: 'account', account: { service, accountId: 'cloud-account' } }, null));
    const method = () => screen.root.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.sourceMethod')!;
    expect(method().props.options.map((option: { id: string }) => option.id)).toEqual(['gitIntegration', 'upload']);
    expect(method().props.value).toBe('gitIntegration');
    await act(async () => method().props.onChange('upload'));
    const field = () => screen.root.findAllByType(ActionInputFields)[0]!;
    expect(field().props.fields.map((entry: { path: string }) => entry.path)).toEqual(['beta']);
    expect(field().props.resolveFieldOptions(field().props.fields[0])).toEqual([{ value: 'beta-west', label: 'beta West' }]);
    await act(async () => field().props.onPatch({ beta: 'beta-west' }));
    await act(async () => field().props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => field().props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    await screen.pressByTestIdAsync('project-deployments.platform.check');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(inspections).toMatchObject([{ target: 'beta', input: { beta: 'beta-west', sourceMethod: 'upload',
        credentialPrincipal: { purpose: { consumer: { pluginId, localId: 'inspect-beta' }, purpose: 'beta.manage' } } } }]);
    });
    expect(picker().props.itemTrigger?.itemProps?.disabled).toBe(true);
    expect(chooser().props.disabled).toBe(true);
    await act(async () => finishInspection());
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.platform.link')).not.toBeNull();
    });
    await act(async () => method().props.onChange('gitIntegration'));
    expect(screen.findByTestId('project-deployments.platform.link')).toBeNull();
    await screen.pressByTestIdAsync('project-deployments.platform.check');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(inspections[1]).toMatchObject({ target: 'beta', input: { sourceMethod: 'gitIntegration', beta: 'beta-west' } });
      expect(screen.findByTestId('project-deployments.platform.link')).not.toBeNull();
    });
    await act(async () => picker().props.onSelect(`${pluginId}/alpha`));
    expect(chooser().props.declaration.purpose).toBe('alpha.manage');
    expect(chooser().props.value).toBeNull();
    expect(screen.root.findAllByType(SegmentedChoiceItem).some(node => node.props.testID === 'project-deployments.platform.sourceMethod')).toBe(false);
    expect(screen.root.findAllByType(ActionInputFields)).toHaveLength(0);
    expect(screen.findByTestId('project-deployments.platform.check')?.props.disabled).toBe(true);
    // The actual selected resource label becomes the private Link Artifact's title.
    // The declaration title and the provider's opaque resource id are different facts.
    await act(async () => picker().props.onSelect(`${pluginId}/beta`));
    await act(async () => chooser().props.onChange({ kind: 'account', account: { service, accountId: 'cloud-account' } }, null));
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(field()).toBeDefined(); });
    await act(async () => field().props.onPatch({ beta: 'beta-west' }));
    await act(async () => field().props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => field().props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    await screen.pressByTestIdAsync('project-deployments.platform.check');
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(screen.findByTestId('project-deployments.platform.link')).not.toBeNull(); });
    let linkedResourceTitle: string | undefined;
    await answerExternalActionAccountForHome(homes, serverId, { machineId: environment.controllerMachineId, installationId: 'runtime-installation',
      actionId: 'deployments.targets.link', tokenEpoch: 0, execute: raw => {
        const linked = DeploymentTargetLinkProviderIntentInputV1Schema.parse(raw);
        linkedResourceTitle = linked.title;
        return { ok: true, environmentId: environment.id, revision: 5, targetLinkId: 'platform-link', targetLinkRevision: 1 };
      } });
    await screen.pressByTestIdAsync('project-deployments.platform.link');
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(linkedResourceTitle).toBe('beta West'); });
  } finally {
    await receiver.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('shows the existing association when Check finds the same provider scope in another Environment', async () => {
  const pluginId = 'com.example.duplicate-platform';
  const projectSourceId = 'source-duplicate-platform';
  const owner = { kind: 'account', accountId: 'owner' } as const;
  const plugin = createDeploymentTargetsTestPlugin(pluginId);
  const serverId = await homes.addHome({ name: 'Duplicate platform', serverUrl: 'https://duplicate-platform.test',
    serverIdentityId: `srv_${'e'.repeat(32)}`, accountId: owner.accountId, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const execution = DEPLOYMENT_TARGETS_TEST_EXECUTION.account;
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: api => plugin.activateAccount(api, execution), accountLifetime: account.accountLifetime, publishProjection: true });
  const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: owner.accountId, machineId: 'runtime', plugin });
  try {
    const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol');
    const artifact = await account.createArtifactDocument({
      header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Beta West' },
      body: JSON.stringify({ providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' } }),
    });
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'linked-environment', projectSourceId, owner,
      serverId: account.serverIdentityId ?? serverId, controllerMachineId: 'runtime' });
    homes.answer(serverId, 'GET /v1/deployments/environments/another-environment', { body: {
      ok: true, environment: { ...environment, id: 'another-environment' }, targetLinks: [],
    } });
    const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'platform-link', environmentId: environment.id,
      machines: [], members: [], targetKind: 'beta', source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } },
      contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.revision.headerVersion, contentBodyVersion: artifact.revision.bodyVersion });
    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
      id: projectSourceId, revision: 1, name: 'App', owner, audience: [], createdByAccountId: owner.accountId,
    } } });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: {
      ok: true, items: [{ environment, targetLink }], nextCursor: null, coverage: 'complete',
    } });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => showDeploymentPlatformTargetSheet({ name: 'Another site',
        environment: { id: 'another-environment', revision: 1, definition: { kind: 'repository' }, projectSourceId, controllerMachineId: 'runtime' },
        ownerAccountId: owner.accountId, lifetime: account.accountLifetime,
        actions: createDeploymentActions(account.accountLifetime, projectSourceId), onApproval: () => {}, initialTargetKey: `${pluginId}/beta` }));
      const chooser = () => screen.root.findByType(ConnectedAccountPurposeTargetChooser);
      await waitForHomeGovernance(() => expect(chooser()).toBeDefined());
      await act(async () => chooser().props.onChange({ kind: 'account', account: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'cloud-account' } }, null));
      const field = () => screen.root.findAllByType(ActionInputFields)[0]!;
      await act(async () => field().props.onPatch({ beta: 'beta-west' }));
      await act(async () => field().props.onPatch({ providerAccountId: 'cloud' }));
      await act(async () => field().props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
      await screen.pressByTestIdAsync('project-deployments.platform.check');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.platform.duplicate')
        ?? screen.findByTestId('project-deployments.platform.link')).not.toBeNull());
      expect(screen.findByTestId('project-deployments.platform.duplicate')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.platform.link')).toBeNull();
    } finally { await screen.unmount(); }
  } finally { await receiver.dispose(); await installed.dispose(); account.dispose(); }
});

it('opens on the platform the person already chose in the draft', async () => {
  const pluginId = 'com.example.preselected-deploy';
  const authored = createDeploymentTargetsTestPlugin(pluginId);
  const serverId = await homes.addHome({ name: 'Chosen target', serverUrl: 'https://chosen-target.test', accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  try {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { id: 'environment', revision: 4, definition: { kind: 'repository' }, projectSourceId: '' },
      ownerAccountId: 'owner', lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''), onApproval: () => {},
      initialTargetKey: `${pluginId}/beta` }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1);
    });
    expect(screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.declaration.purpose).toBe('beta.manage');
  } finally {
    await installed.dispose();
    context.dispose();
  }
});

it('offers the owner’s brokered Team connection beside the personal deployment connection', async () => {
  const pluginId = 'com.example.owner-team-deploy';
  const accountId = 'owner';
  const teamId = 'team-1';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const authored = createDeploymentTargetsTestPlugin(pluginId);
  const serverId = await homes.addHome({ name: 'Team deploy', serverUrl: 'https://owner-team-deploy.test',
    accountId, currentAccount: true, serverIdentityId: 'srv_owner_team_deploy', teamsEnabled: true, credentialResourcesEnabled: true });
  const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
  const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
  const features = createRootLayoutFeaturesResponse({ capabilities: { connectedServices: {
    qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false },
  } } });
  tryWriteServerEnabledBitInPlace(features, 'teams', true);
  tryWriteServerEnabledBitInPlace(features, 'teams.credentialResources', true);
  for (const path of ['/v1/features', '/v1/features/authenticated']) homes.answer(serverId, path, { body: features });
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  const { teamSummaryFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
  const { answerTeamCredentialDiscoveryForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { TeamCredentialResourceCatalogEntryV1Schema } = await import('@happier-dev/protocol/teams');
  const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
  const { storage } = await import('@/sync/domains/state/storageStore');
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
    accountLifetime: context.accountLifetime, publishProjection: true });
  const previous = storage.getState();
  const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: 'owners-team-share', teamId,
    displayName: { content: { t: 'plain', v: 'Shared cloud connection' }, recipientEnvelope: null },
    resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
    mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
    sessionUsePolicy: 'personal_allowed', providerModels: [],
    connectedServiceSelections: [{ source: 'team_resource', resourceId: 'owners-team-share', deliveryMode: 'brokered' }],
    sourcePresentation: { kind: 'connected_service', service },
  });
  homes.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: teamId })], nextCursor: null } });
  answerTeamCredentialDiscoveryForTests(homes, serverId, input => ({
    resources: input.includeOwnBrokeredTeamShares === true ? [resource] : [], nextCursor: null, failures: [],
  }));
  const profile = AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [{
    ref: { service, accountId: 'personal-token' }, status: 'connected', authenticationModeId: 'token',
    revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
    configurationReady: true, configurationRevision: null, displayName: 'Personal cloud connection', scopes: [],
  }] });
  homes.answer(serverId, '/v1/account/profile', { body: profile });
  try {
    storage.setState({ profile, profileScope: context.accountLifetime.scope });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site',
      environment: { id: 'environment', revision: 4, definition: { kind: 'repository' }, projectSourceId: '' },
      ownerAccountId: accountId, lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''),
      onApproval: () => {}, initialTargetKey: pluginId + '/beta' }));
    const menu = () => screen.root.findAllByType(DropdownMenu)
      .find(node => node.props.testID === 'project-deployments.platform.account:menu');
    const choices = () => menu()?.props.items.map((item: { title: string; disabled?: boolean }) =>
      ({ title: item.title, disabled: item.disabled === true }));
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('project-deployments.platform.account')).not.toBeNull();
      expect(screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.teamCredentialCatalog?.resources).toHaveLength(1);
    });
    await screen.pressByTestIdAsync('project-deployments.platform.account');
    await waitForHomeGovernance(() => {
      expect(choices()?.map(({ title }) => title)).toContain('Personal cloud connection');
      expect(choices()?.map(({ title }) => title)).toContain('Shared cloud connection');
    });
  } finally {
    storage.setState({ profile: previous.profile, profileScope: previous.profileScope });
    await installed.dispose();
    context.dispose();
  }
});

it.each(['push', 'retry'] as const)('continues with an acknowledged platform token after profile %s', async delivery => {
  const pluginId = 'com.example.connect-deploy';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const authored = createDeploymentTargetsTestPlugin(pluginId);
  const serverId = await homes.addHome({ name: 'Connect target', serverUrl: 'https://connect-target.test', accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
  const { ConnectSheetContent } = await import('@/components/settings/connectedServices/setup/ConnectSheetContent');
  const { profile: previous, profileScope: previousScope } = storage.getState();
  try {
    // The Account's own inventory has no account for this platform's service.
    storage.setState({ profile: { ...previous, id: 'owner', connectedAccountsV4: [] }, profileScope: context.accountLifetime.scope });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { id: 'environment', revision: 4, definition: { kind: 'repository' }, projectSourceId: '' },
      ownerAccountId: 'owner', lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''), onApproval: () => {},
      initialTargetKey: `${pluginId}/beta` }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.platform.connect')).not.toBeNull();
    });
    expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(0);
    // Nothing that needs the account stands before it: no Check, no project mode, no source method (DESIGN-ACCEPT C1).
    expect(screen.findByTestId('project-deployments.platform.check')).toBeNull();
    expect(screen.findByTestId('project-deployments.platform.mode')).toBeNull();
    expect(screen.findByTestId('project-deployments.platform.sourceMethod')).toBeNull();
    // Add a token opens the one shared connect flow for this service, never a deployment-local form.
    await screen.pressByTestIdAsync('project-deployments.platform.connect.add');
    const sheet = () => screen.root.findAllByType(ConnectSheetContent)[0];
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(sheet()).toBeDefined(); });
    expect(sheet()!.props.request).toMatchObject({ service, intent: 'add' });
    const profileReadsBeforeConnect = homes.requestsFor('/v1/account/profile').length;
    const ref = { service, accountId: 'new-token' };
    await act(async () => sheet()!.props.onResult({ kind: 'connected', account: ref }));
    expect(screen.findByTestId('project-deployments.platform.connect')).toBeNull();
    expect(screen.findByTestId('project-deployments.platform.check')).toBeNull();
    const profile = AccountProfileSchema.parse({ id: 'owner', connectedAccountsV4: [{
      ref, status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
      displayName: 'New cloud connection', scopes: [],
    }] });
    if (delivery === 'push') {
      await act(async () => storage.setState({ profile }));
    } else {
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(screen.findByTestId('project-deployments.platform.connectionRetry')).not.toBeNull();
      });
      expect.soft(homes.requestsFor('/v1/account/profile')).toHaveLength(profileReadsBeforeConnect);
      homes.answer(serverId, '/v1/account/profile', { body: profile });
      await screen.pressByTestIdAsync('project-deployments.platform.connectionRetry');
    }
    // The new account is chosen; the platform's own choices and its Check (the permission probe) follow.
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.value)
        .toEqual({ kind: 'account', account: ref });
    });
    expect(screen.findByTestId('project-deployments.platform.connect')).toBeNull();
    expect(screen.findByTestId('project-deployments.platform.check')).not.toBeNull();
    expect(homes.requestsFor('/v1/account/profile')).toHaveLength(profileReadsBeforeConnect + (delivery === 'retry' ? 1 : 0));
  } finally {
    storage.setState({ profile: previous, profileScope: previousScope });
    await installed.dispose();
    context.dispose();
  }
});

it.each(['workers', 'pages'] as const)('keeps the %s resource and Account rows in place while choices load', async target => {
  const accountId = `${target}-owner`;
  const serverId = await homes.addHome({ name: 'Cloudflare target', serverUrl: `https://${target}-preselection.test`,
    serverIdentityId: `srv_${'c'.repeat(32)}`, accountId, currentAccount: true });
  const { manifest, activateAccount } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/index');
  const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
  const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
  const cloudflare = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS['happier.deploy.cloudflare/cloudflare'];
  if (!cloudflare) throw new Error('Expected the Cloudflare connection declaration');
  const features = createRootLayoutFeaturesResponse({
    capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false } } },
  });
  for (const path of ['/v1/features', '/v1/features/authenticated']) homes.answer(serverId, path, { body: features });
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount,
    accountLifetime: context.accountLifetime, publishProjection: true });
  const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
  const previous = storage.getState();
  const ref = { service: cloudflare.service, accountId: 'pages-token' };
  const machineId = 'pages-options-controller';
  const projectSourceId = 'pages-source';
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'Display title', owner: { kind: 'account', accountId },
    audience: [], createdByAccountId: accountId, defaultRef: 'master',
    repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, protocol: 'https',
      repository: { nameWithOwner: 'octocat/Rye_Orders', cloneUrl: 'https://github.com/octocat/Rye_Orders.git' } },
  } } });
  const prepared = vi.fn();
  const qualified = (localId: string) => buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId });
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { inputTypes: { family: 'inputTypes', entriesById: Object.fromEntries(
      (manifest.contributes.inputTypes ?? []).map(definition => [qualified(definition.id), {
        id: qualified(definition.id), pluginId: manifest.id, pluginVersion: manifest.version, definition,
      }]),
    ) } },
    resourcesById: Object.fromEntries((manifest.contributes.resources ?? [])
      .filter(resource => resource.source === 'dynamic')
      .map(resource => [qualified(resource.id), { pluginId: manifest.id, id: resource.id, resourceKind: resource.kind,
        scope: resource.scope, execution: resource.execution, accountRuntimeDeclared: true }])),
  });
  const resourcePath = target === 'workers' ? 'providerEnvironment' : 'preparedNative.projectName';
  const resourceLabel = target === 'workers' ? 'rye-orders-worker' : 'rye-orders';
  const resource = target === 'workers' ? { kind: 'native', selection: { kind: 'script', scriptName: resourceLabel } } : resourceLabel;
  const answeredAccounts: unknown[] = [];
  const accountChoices = createDeferred<void>();
  const projectChoices = createDeferred<void>();
  receiverRpc.call.mockImplementation(async request => {
    expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    return { protocolVersion: 1, projection };
  });
  try {
    await publishMachineInventoryForTest(context, [createMachineFixture({ id: machineId, installationId: 'pages-options-installation', activeAt: Date.now(), access: {
      custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
    } })]);
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.options.resolve', machineId,
      installationId: 'pages-options-installation', tokenEpoch: 0, execute: async raw => {
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        // The provider resource choices are read through the answered account (R8-D4).
        if (input.fieldPath !== 'providerAccountId') answeredAccounts.push(input.draftInput?.providerAccountId);
        if (input.fieldPath === 'providerAccountId') await accountChoices.promise;
        if (input.fieldPath === resourcePath) await projectChoices.promise;
        return getActionSpec('action.options.resolve').outputSchema!.parse({
          actionId: input.actionId ?? null, fieldPath: input.fieldPath ?? null, optionsSourceId: input.optionsSourceId ?? null,
          options: input.fieldPath === 'providerAccountId' ? [{ value: 'provider-cloudflare', label: 'Cloudflare Account' }]
            : [{ value: resource, label: resourceLabel }],
        });
      } });
    storage.setState({ profileScope: context.accountLifetime.scope, profile: AccountProfileSchema.parse({ id: '' }) });
    const draftEnvironment = { projectSourceId, definition: { kind: 'repository' as const },
      controllerMachineId: machineId, repositoryBranch: 'master' };
    const screen = await renderScreen(<ModalProvider><DeploymentPlatformTargetEditor
      name="Site" environment={draftEnvironment} ownerAccountId={accountId}
      // Cloudflare can read the repository: Git access is checked before a new project is offered (0c386f0d1a0).
      lifetime={context.accountLifetime} actions={{ ...createDeploymentActions(context.accountLifetime, projectSourceId),
        inspectPlatformTarget: async () => ({ ok: true, value: {} }) }}
      initialTargetKey={`${manifest.id}/${target}`} presentation="card" onClose={() => {}} onApproval={() => {}} onPrepared={prepared} /></ModalProvider>);
    const chooser = () => screen.root.findByType(ConnectedAccountPurposeTargetChooser);
    const expectSetupRows = () => {
      expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1);
      expect(screen.findByTestId(`project-deployments.platform.row:${resourcePath}`)).not.toBeNull();
      expect(screen.findByTestId('project-deployments.platform.row:providerAccountId')).toBeNull();
    };
    await waitForHomeGovernance(() => expect(chooser().props.value).toBeNull());
    expectSetupRows();
    expect(answeredAccounts).toHaveLength(0);
    await act(async () => {
      storage.setState({ profile: AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [{ ref,
        status: 'connected', authenticationModeId: cloudflare.descriptor.authentication.defaultModeId,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        configurationReady: true, configurationRevision: null, displayName: 'Pages connection', scopes: [],
      }] }) });
    });
    await waitForHomeGovernance(() => expect(chooser().props.value).toEqual({ kind: 'account', account: ref }));
    expectSetupRows();
    expect(answeredAccounts).toHaveLength(0);
    await act(async () => accountChoices.resolve());
    // A required choice with one option is answered for the person and not drawn as a second row of the same account
    // (PAGE-ACCEPT-176 R8-D4); the draft still carries it.
    const expectProviderAccount = () => {
      const drawn = screen.root.findAllByType(ActionInputFields);
      expect(drawn.some(node => node.props.fields[0]?.path === 'providerAccountId')).toBe(false);
      expect(answeredAccounts.at(-1), screen.getTextContent()).toBe('provider-cloudflare');
    };
    await waitForHomeGovernance(expectProviderAccount);
    expectSetupRows();
    await act(async () => projectChoices.resolve());
    const existingProjectField = () => screen.root.findAllByType(ActionInputFields)
      .find(node => node.props.fields[0]?.path === resourcePath);
    await waitForHomeGovernance(() => {
      const field = existingProjectField();
      expect(field?.props.resolveFieldOptions(field.props.fields[0])).toContainEqual(
        expect.objectContaining({ value: resource, label: resourceLabel }));
    });
    expectSetupRows();
    if (target === 'workers') return;
    const field = existingProjectField()!;
    const createNew = field.props.resolveChoiceAction?.(field.props.fields[0]);
    expect(createNew).toBeDefined();
    await act(async () => createNew!.run());
    expect(chooser().props.value).toEqual({ kind: 'account', account: ref });
    await waitForHomeGovernance(expectProviderAccount);
    await waitForHomeGovernance(() => {
      expect(screen.root.findAllByType(ActionInputFields)
        .some(node => node.props.fields.some((field: { path: string }) => field.path === 'productionBranch'))).toBe(false);
      expect(prepared.mock.lastCall?.[0]).toEqual(expect.objectContaining({ kind: 'create', providerCreate: expect.objectContaining({
        productionBranch: 'master', resourceName: 'rye-orders-2',
      }) }));
    });
    await act(async () => screen.changeTextByTestId('project-deployments.platform.field:resourceName', ''));
    expect(prepared).toHaveBeenLastCalledWith(null);
  } finally {
    accountChoices.resolve();
    projectChoices.resolve();
    storage.setState({ profile: previous.profile, profileScope: previous.profileScope });
    await installed.dispose();
    context.dispose();
  }
});

it.each(['vercel', 'pages'] as const)('opens the %s existing-project choices through its mounted Resource and read Action', async provider => {
  await homes.reset();
  const isVercel = provider === 'vercel';
  const plugin = isVercel ? await import('../../../../../../packages/plugins/deploy-vercel/src/index')
    : await import('../../../../../../packages/plugins/deploy-cloudflare/src/index');
  const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
  const { createPluginHttpFixture } = await import('@happier-dev/plugin-sdk/testing');
  const { isPluginError } = await import('@happier-dev/plugin-sdk/errors');
  const accountId = 'options-owner';
  const providerAccountId = isVercel ? 'team_captured' : 'pages-account';
  const account = { service: isVercel ? { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }
    : { pluginId: plugin.manifest.id, localId: 'cloudflare' }, accountId: 'connected-profile' };
  const installationId = 'project-options-installation';
  const projectField = isVercel ? 'projectId' : 'preparedNative.projectName';
  const target = plugin.manifest.contributes.deploymentTargets?.find(entry => entry.id === (isVercel ? 'runtime' : 'pages'));
  if (!target || target.role !== 'runtime') throw new Error('Expected the runtime target declaration');
  // Vercel names are from the successful Action capture. Vendor envelopes use the provider test fixtures' shapes.
  const projects = (isVercel ? ['qa-sweep-177-traffic-1118', 'qa-sweep-176-r4-observe-1118', 'qa-fid-1115-acme-site',
    'happier-qa-deploy', 'v0-react-native-design'] : ['saved-pages', 'another-pages-project']).map((name, index) => ({ id: `project-${index}`, name }));
  const httpReads: URL[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    const url = new URL(request.url);
    httpReads.push(url);
    const team = { id: providerAccountId, name: 'Selected connection', slug: 'selected-connection' };
    const body = isVercel ? (url.pathname === `/v2/teams/${providerAccountId}` ? team
      : { projects: projects.map(project => ({ ...project, accountId: providerAccountId })), pagination: { next: null } })
      : { success: true, result: url.pathname.endsWith('/accounts') ? [team] : projects, result_info: { page: 1, total_pages: 1 } };
    return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
  } });
  let redactResult = (value: JsonValue): JsonValue => value;
  if (isVercel) {
    const { vercelOAuthMode } = await import('../../../../../../packages/plugins/machine-vercel/src/oauth');
    const { manifest } = await import('../../../../../../packages/plugins/machine-vercel/src/index');
    const { createConnectedAccountCredentialRedaction } = await import('../../../../../../packages/cli-common/src/connectedAccounts/credentialRedaction');
    const { redactPluginInvocationResultData } = await import('@happier-dev/cli-common/plugins/registration');
    const descriptor = manifest.contributes.connectedAccountDescriptors?.find(entry => entry.id === account.service.localId);
    const auth = descriptor?.authentication;
    const mode = auth && typeof auth === 'object' && 'modes' in auth && Array.isArray(auth.modes)
      ? (auth.modes as readonly Parameters<typeof createConnectedAccountCredentialRedaction>[0]['mode'][]).find(entry => entry.id === 'oauth')
      : undefined;
    if (!mode) throw new Error('Expected the Vercel OAuth mode declaration');
    const signal = new AbortController().signal;
    const values = { teamId: providerAccountId };
    // The person is at the optional project prompt and chooses to skip it.
    const staged = new Map([['token', 'oauth-fixture-access-token'], ['subject', 'provider-user'],
      ['expiresAtMs', String(Date.now() + 60_000)], ['projectChoiceTeamId', providerAccountId]]);
    const attempt = { kind: 'connect' as const, attemptId: 'vercel-sign-in' };
    expect(await vercelOAuthMode.reconcile!({
      plugin: { id: account.service.pluginId, version: manifest.version },
      contribution: { id: account.service.localId, qualifiedId: `${account.service.pluginId}/${account.service.localId}` },
      service: account.service, surface: 'background', invokedAtMs: Date.now(), attempt, signal,
      services: { http } as Parameters<NonNullable<typeof vercelOAuthMode.reconcile>>[0]['services'],
      configuration: { target: { kind: 'attempt', attemptId: attempt.attemptId, service: account.service, modeId: 'oauth' },
        revision: 'selected-team', values, async getSecret() { return null; } },
      attemptCredentials: { async get(key) { return staged.get(key) ?? null; },
        async set(key, value) { staged.set(key, value); }, async delete(key) { staged.delete(key); } },
    })).toMatchObject({ status: 'connected' });
    const custody = createConnectedAccountCredentialRedaction({ mode, configuration: values,
      credential: { v: 1, values: Object.fromEntries(staged) } });
    // Mimic the host boundary's exact redaction of the materialized Team ID.
    if (!custody.readPublicValues().includes(providerAccountId)) {
      redactResult = result => redactPluginInvocationResultData(result, value => value === providerAccountId ? '[REDACTED]' : value);
    }
  }
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { http,
    connectedAccounts: {
      async getBinding(purpose: string) { return { purpose, service: account.service, account,
        target: { kind: 'account', displayName: 'Selected connection' } }; },
      async materialize() { return { kind: 'environment', env: { VERCEL_TEAM_ID: providerAccountId } }; },
    } as unknown as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']>['connectedAccounts'],
  } });
  const serverId = await homes.addHome({ name: provider, serverUrl: `https://${provider}-project-options.test`,
    serverIdentityId: `srv_${(isVercel ? 'e' : 'f').repeat(32)}`, accountId, currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: plugin.activateAccount, accountLifetime: context.accountLifetime, publishProjection: true });
  const qualified = (localId: string) => buildQualifiedPluginContributionKey({ pluginId: plugin.manifest.id, localId });
  const receiverProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { inputTypes: { family: 'inputTypes', entriesById: Object.fromEntries(
      (plugin.manifest.contributes.inputTypes ?? []).map(definition => [qualified(definition.id), {
        id: qualified(definition.id), pluginId: plugin.manifest.id, pluginVersion: plugin.manifest.version, definition,
      }]),
    ) } },
    resourcesById: Object.fromEntries((plugin.manifest.contributes.resources ?? [])
      .filter(resource => resource.source === 'dynamic')
      .map(resource => [qualified(resource.id), { pluginId: plugin.manifest.id, id: resource.id, resourceKind: resource.kind,
        scope: resource.scope, execution: resource.execution, accountRuntimeDeclared: true }])),
  });
  receiverRpc.call.mockImplementation(async request => {
    expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    return { protocolVersion: 1, projection: receiverProjection };
  });
  const machineId = 'project-options-controller';
  const projectRequests: unknown[] = [];
  try {
    await publishMachineInventoryForTest(context, [createMachineFixture({ id: machineId, installationId, activeAt: Date.now(), access: {
      custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
    } })]);
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.options.resolve', machineId,
      installationId, tokenEpoch: 0,
      failure: result => isPluginError(result) ? { errorCode: result.code, error: result.message } : null,
      execute: async raw => {
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        if (input.fieldPath === projectField) projectRequests.push(input);
        const runtime = kit.registration('resources', isVercel ? 'target-options' : 'pages-target-options');
        if (!runtime) throw new Error('Expected the declared project options Resource');
        try {
          const bytes = await runtime.read(createTestResourceInvocationContext({
            query: input, readAction: async (ref, payload) => {
              try { return { ok: true, result: redactResult(await kit.invokeAction(ref.localId, payload)) }; }
              catch (error) {
                if (isPluginError(error)) return { ok: false, errorCode: error.code, error: error.message };
                throw error;
              }
            },
          }));
          return getActionSpec('action.options.resolve').outputSchema!.parse({
            actionId: input.actionId ?? null, fieldPath: input.fieldPath ?? null, optionsSourceId: input.optionsSourceId ?? null,
            ...JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)),
          });
        } catch (error) {
          if (isPluginError(error)) return error;
          throw error;
        }
      } });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { id: '', revision: 1, definition: { kind: 'repository' }, projectSourceId: '' },
      ownerAccountId: accountId, lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''), onApproval: () => {},
      initialTargetKey: qualified(target.id) }));
    await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.onChange({ kind: 'account', account }, null));
    await waitForHomeGovernance(() => {
      const row = screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === projectField);
      expect(row?.props.resolveFieldOptions.state?.(row.props.fields[0]), screen.getTextContent()).toMatchObject({ status: 'ready',
        options: projects.map(project => ({ value: isVercel ? project.id : project.name, label: project.name })) });
    });
    expect(projectRequests).toEqual([expect.objectContaining({ actionId: formatQualifiedPluginActionId({ pluginId: plugin.manifest.id, localId: target.actions.inspect }),
      fieldPath: projectField, draftInput: expect.objectContaining({ providerAccountId, credentialRef: account,
        credentialPrincipal: expect.objectContaining({ kind: 'account', accountId, target: { kind: 'account', account } }) }) })]);
    expect(projectRequests[0]).not.toHaveProperty('cursor');
    expect(httpReads.filter(url => url.pathname.endsWith('/projects')).map(url => url.pathname + url.search)).toEqual([
      isVercel ? `/v10/projects?teamId=${providerAccountId}` : `/client/v4/accounts/${providerAccountId}/pages/projects`,
    ]);
  } finally {
    await installed.dispose();
    await kit.dispose();
    context.dispose();
  }
});

it.each(['empty', 'denied', 'missing project', 'new project'] as const)('settles the Railway picker for %s', async scenario => {
  const plugin = await import('../../../../../../packages/plugins/deploy-railway/src/index');
  const { createPluginHttpFixture } = await import('@happier-dev/plugin-sdk/testing');
  const { isPluginError } = await import('@happier-dev/plugin-sdk/errors');
  const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
  const { resolveInputTypeOptions } = await import('@happier-dev/protocol/inputs/inputTypeRuntime');
  const { readActionFailureEnvelope } = await import('@happier-dev/protocol/actions/executor/actionFailureEnvelope');
  const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
  const { createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { readDeploymentPlatformTargets } = await import('./platformTargetLink');
  const accountId = 'railway-picker-owner';
  const projectId = 'new-project';
  const environmentId = 'default-environment';
  const projectSourceId = 'railway-picker-source';
  const workspaceId = 'railway-team';
  const account = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'railway-token' };
  const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
    secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') };
  const serverId = await homes.addHome({ name: 'Railway', serverUrl: `https://railway-${scenario.replace(' ', '-')}.test`,
    serverIdentityId: `srv_${'b'.repeat(32)}`, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
  if (scenario === 'new project') {
    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
      id: projectSourceId, revision: 1, name: 'Cedar Invoicing', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
      repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'example/cedar-invoicing' }, protocol: 'https' },
    } } });
  }
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: plugin.activateAccount, accountLifetime: context.accountLifetime, publishProjection: true });
  const { manifest } = plugin;
  const qualified = (localId: string) => buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId });
  const definitions = plugin.manifest.contributes.inputTypes ?? [];
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { inputTypes: { family: 'inputTypes', entriesById: Object.fromEntries(definitions.map(definition =>
      [qualified(definition.id), { id: qualified(definition.id), pluginId: manifest.id, pluginVersion: manifest.version, definition }])) } },
    resourcesById: Object.fromEntries((plugin.manifest.contributes.resources ?? []).filter(resource => resource.source === 'dynamic')
      .map(resource => [qualified(resource.id), { pluginId: manifest.id, id: resource.id, resourceKind: resource.kind,
        scope: resource.scope, execution: resource.execution, accountRuntimeDeclared: true }])) });
  receiverRpc.call.mockResolvedValue({ protocolVersion: 1, projection });
  const pageInfo = { hasNextPage: false, endCursor: null };
  const vendorQueries: string[] = [];
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
    connectedAccounts: {
      async getBinding(purpose: string) { return { purpose, account, service: account.service,
        target: { kind: 'account', displayName: 'Cedar Invoicing' } }; },
      async materialize() { return { kind: 'environment', env: { RAILWAY_PROJECT_ID: projectId } }; },
    } as unknown as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']>['connectedAccounts'],
    http: createPluginHttpFixture({ async request(raw) {
      const { query, variables } = JSON.parse(new TextDecoder().decode(raw.body));
      vendorQueries.push(query);
      if (query.includes('me { workspaces')) {
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          data: { me: { workspaces: [{ id: workspaceId, name: 'Cedar Team' }, { id: 'personal', name: 'Personal' }] } },
        })) };
      }
      if (query.includes('serviceInstances')) {
        expect(variables).toEqual({ projectId, environmentId, after: null });
        return { status: scenario === 'denied' ? 403 : 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          data: { environment: { id: environmentId, projectId, serviceInstances: { edges: [], pageInfo } } },
        })) };
      }
      expect(query).toContain('environments');
      if (scenario === 'missing project' || variables.projectId === workspaceId) {
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          errors: [{ message: 'Project not found', extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
        })) };
      }
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
        data: { project: { environments: { edges: [{ node: { id: environmentId, name: 'production' } }], pageInfo } } },
      })) };
    } }),
  } });
  try {
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const target = readDeploymentPlatformTargets([{ manifest: PluginPortableReleaseManifestV1Schema.parse(plugin.manifest) }])[0]!;
    const optionsActionId = getActionSpec('action.options.resolve').id;
    const machineId = 'railway-options-controller';
    const installationId = 'railway-options-installation';
    const boundary = await answerExternalActionAccountForHome(homes, serverId, { actionId: optionsActionId, machineId, installationId,
      tokenEpoch: 0, requesterInvocation: 'required',
      failure: result => readActionFailureEnvelope(result),
      execute: async raw => {
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        const fields = input.actionId === target.inspectActionId ? target.fields
          : input.actionId === target.create?.actionId ? target.create?.fields : undefined;
        const identity = fields?.find(field => field.path === input.fieldPath)?.inputType;
        if (!identity || 'hostType' in identity || !input.fieldPath) throw new Error('Expected the declared Railway field');
        const result = await resolveInputTypeOptions({ identity, ctx: {},
          query: { fieldPath: input.fieldPath, draftInput: input.draftInput }, readFailure: readActionFailureEnvelope,
          deps: {
            async resolveInputType(ref) {
              const definition = definitions.find(entry => entry.id === ref.localId);
              return definition ? { identity: ref, occurrenceId: installationId, definition } : null;
            },
            async readInputTypeResource({ resource, query }) {
              const runtime = kit.registration('resources', resource.localId);
              if (!runtime) throw new Error('Expected the Railway options Resource');
              try {
                const value = await runtime.read(createTestResourceInvocationContext({ query,
                  async readAction(ref, payload) {
                    try { return { ok: true, result: await kit.invokeAction(ref.localId, payload, { surface: 'plugin' }) }; }
                    catch (error) {
                      if (!isPluginError(error)) throw error;
                      return { ok: false, errorCode: error.code, error: error.message };
                    }
                  },
                }));
                return JSON.parse(typeof value === 'string' ? value : new TextDecoder().decode(value));
              } catch (error) {
                if (!isPluginError(error)) throw error;
                return { ok: false, errorCode: error.code, error: error.message };
              }
            },
          },
        });
        return result.ok ? { actionId: input.actionId, fieldPath: input.fieldPath, optionsSourceId: null, options: result.result } : result;
      },
    });
    const { encryption } = await context.resolveAccountEncryption();
    const installationMlDsa65PublicKey = boundary.machine.installationMlDsa65PublicKey;
    if (!encryption || !installationMlDsa65PublicKey) throw new Error('Expected the encrypted Account and Machine');
    const encryptor = await encryption.openEncryption(null);
    const metadata = createMachineMetadataFixture(machineMetadataKeysFixture(installationMlDsa65PublicKey));
    boundary.machine.metadata = encodeBase64((await encryptor.encrypt([metadata]))[0]!, 'base64');
    await publishMachineInventoryForTest(context.accountLifetime.scope, [createMachineFixture({ id: machineId, installationId,
      installationMlDsa65PublicKey, metadata, activeAt: Date.now(), storageMode: 'e2ee',
      dataEncryptionKey: boundary.machine.dataEncryptionKey, access: boundary.machine.access })]);

    const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
    const prepared = vi.fn();
    const editorProps = { name: 'Cedar Invoicing',
      environment: { id: '', revision: 1, definition: { kind: 'repository' as const },
        projectSourceId: scenario === 'new project' ? projectSourceId : '', repositoryBranch: 'main' },
      ownerAccountId: accountId, lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, projectSourceId),
      onApproval: () => {}, initialTargetKey: target.key,
    };
    const screen = await renderScreen(<ModalProvider>{scenario === 'new project' ? <DeploymentPlatformTargetEditor
      {...editorProps} presentation="card" onPrepared={prepared} onClose={() => {}}
      renderSetup={(content, more) => <>{content}{more}</>} /> : null}</ModalProvider>);
    try {
      if (scenario !== 'new project') await act(async () => showDeploymentPlatformTargetSheet(editorProps));
      await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
      await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.onChange({ kind: 'account', account }, null));
      if (scenario === 'new project') {
        const projectField = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'providerAccountId');
        await waitForHomeGovernance(() => {
          const project = projectField();
          expect(project?.props.resolveFieldOptions.state?.(project.props.fields[0]).status).toBe('ready');
        });
        const project = projectField()!;
        const action = project.props.resolveChoiceAction?.(project.props.fields[0]);
        if (!action) throw new Error('Expected the inline New Project action');
        prepared.mockClear();
        await act(async () => action.run());
        const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
        const projectName = () => screen.root.findAllByType(FieldTextInput).find(node => node.props.accessibilityLabel === 'Project');
        expect(projectName()).toBeDefined();
        await act(async () => projectName()!.props.onChangeText('Cedar Projects'));
        await waitForHomeGovernance(() => {
          const workspace = projectField()!;
          expect(workspace.props.fields[0].title).toBe('Workspace');
          expect(workspace.props.resolveFieldOptions(workspace.props.fields[0])).toContainEqual(
            expect.objectContaining({ value: workspaceId, label: 'Cedar Team' }));
        });
        expect(prepared).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'create' }));
        await act(async () => projectField()!.props.onPatch({ providerAccountId: workspaceId }));
        await waitForHomeGovernance(() => expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({
          kind: 'create', reviewNotice: expect.stringMatching(/Cedar Projects.*Cedar Team/),
          providerCreate: expect.objectContaining({ providerAccountId: workspaceId,
            providerEnvironment: { kind: 'native', selection: { kind: 'newProject', projectName: 'Cedar Projects' } },
            resourceName: 'cedar-invoicing', productionBranch: 'main',
          }),
        })));
        expect(vendorQueries.slice(vendorQueries.findIndex(query => query.includes('me { workspaces')))
          .every(query => query.includes('me { workspaces'))).toBe(true);
        return;
      }
      const refusal = () => screen.root.findAllByType(SurfaceStateCard).find(card =>
        card.props.testID === 'project-deployments.platform.choicesFailed');
      if (scenario === 'denied') {
        await waitForHomeGovernance(() => expect(refusal()?.props.diagnosticCode, screen.getTextContent()).toBe('deployment_platform_key_refused'));
        expect(screen.getTextContent()).toContain("The platform didn't accept this key for this step.");
        expect(refusal()?.props.action).toBeUndefined();
      } else if (scenario === 'missing project') {
        await waitForHomeGovernance(() => expect(refusal()?.props.diagnosticCode, screen.getTextContent()).toBe('deployment_unavailable'));
        expect(refusal()?.props.action).toBeUndefined();
      } else {
        await waitForHomeGovernance(() => {
          expect(refusal()?.props.diagnosticCode, screen.getTextContent()).toBeUndefined();
          const fields = screen.root.findAllByType(ActionInputFields);
          const service = fields.find(field => field.props.fields[0]?.path === 'providerEnvironment');
          expect(service?.props.resolveFieldOptions.state?.(service.props.fields[0]), screen.getTextContent())
            .toMatchObject({ status: 'ready', options: [] });
          expect(service?.props.input).toMatchObject({ providerAccountId: projectId, railwayEnvironmentId: environmentId });
        });
      }
      expect(screen.findByTestId('project-deployments.platform.check')?.props.disabled).toBe(true);
    } finally {
      await screen.unmount();
    }
  } finally {
    await kit.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('offers New Project in the non-card Railway editor New mode for a broker-only Account with 0 projects', async () => {
  const plugin = await import('../../../../../../packages/plugins/deploy-railway/src/index');
  const { createPluginHttpFixture } = await import('@happier-dev/plugin-sdk/testing');
  const { isPluginError } = await import('@happier-dev/plugin-sdk/errors');
  const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
  const { resolveInputTypeOptions } = await import('@happier-dev/protocol/inputs/inputTypeRuntime');
  const { readActionFailureEnvelope } = await import('@happier-dev/protocol/actions/executor/actionFailureEnvelope');
  const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
  const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
  const { createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { readDeploymentPlatformTargets } = await import('./platformTargetLink');
  const accountId = 'railway-regular-owner';
  const projectSourceId = 'railway-regular-source';
  const workspaceId = 'railway-team';
  const account = { service: { pluginId: 'happier.machine.railway', localId: 'railway-account' }, accountId: 'railway-broker-token' };
  const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
    secret: encodeBase64(new Uint8Array(32).fill(19), 'base64url') };
  const serverId = await homes.addHome({ name: 'Railway Regular', serverUrl: 'https://railway-regular-new.test',
    serverIdentityId: `srv_${'c'.repeat(32)}`, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'Cedar Invoicing', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
    repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/cedar-invoicing' }, protocol: 'https' },
  } } });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: plugin.activateAccount, accountLifetime: context.accountLifetime, publishProjection: true });
  const { manifest } = plugin;
  const qualified = (localId: string) => buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId });
  const definitions = plugin.manifest.contributes.inputTypes ?? [];
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { inputTypes: { family: 'inputTypes', entriesById: Object.fromEntries(definitions.map(definition =>
      [qualified(definition.id), { id: qualified(definition.id), pluginId: manifest.id, pluginVersion: manifest.version, definition }])) } },
    resourcesById: Object.fromEntries((plugin.manifest.contributes.resources ?? []).filter(resource => resource.source === 'dynamic')
      .map(resource => [qualified(resource.id), { pluginId: manifest.id, id: resource.id, resourceKind: resource.kind,
        scope: resource.scope, execution: resource.execution, accountRuntimeDeclared: true }])) });
  receiverRpc.call.mockResolvedValue({ protocolVersion: 1, projection });
  const pageInfo = { hasNextPage: false, endCursor: null };
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
    connectedAccounts: {
      async getBinding(purpose: string) { return { purpose, account, service: account.service,
        target: { kind: 'account', displayName: 'Cedar Team Broker' } }; },
      async materialize() { return { kind: 'environment', env: {} }; },
    } as unknown as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']>['connectedAccounts'],
    http: createPluginHttpFixture({ async request(raw) {
      const { query } = JSON.parse(new TextDecoder().decode(raw.body));
      if (query.includes('me { workspaces')) {
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          data: { me: { workspaces: [{ id: workspaceId, name: 'Cedar Team' }] }, externalWorkspaces: [] },
        })) };
      }
      if (query.includes('projects(')) {
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          data: { projects: { edges: [], pageInfo } },
        })) };
      }
      throw new Error(`Unexpected Railway GraphQL query: ${query}`);
    } }),
  } });
  try {
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const target = readDeploymentPlatformTargets([{ manifest: PluginPortableReleaseManifestV1Schema.parse(plugin.manifest) }])[0]!;
    const optionsActionId = getActionSpec('action.options.resolve').id;
    const machineId = 'railway-regular-controller';
    const installationId = 'railway-regular-installation';
    const boundary = await answerExternalActionAccountForHome(homes, serverId, { actionId: optionsActionId, machineId, installationId,
      tokenEpoch: 0, requesterInvocation: 'required',
      failure: result => readActionFailureEnvelope(result),
      execute: async raw => {
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        const fields = input.actionId === target.inspectActionId ? target.fields
          : input.actionId === target.create?.actionId ? target.create?.fields : undefined;
        const identity = fields?.find(field => field.path === input.fieldPath)?.inputType;
        if (!identity || 'hostType' in identity || !input.fieldPath) throw new Error('Expected the declared Railway field');
        const result = await resolveInputTypeOptions({ identity, ctx: {},
          query: { fieldPath: input.fieldPath, draftInput: input.draftInput }, readFailure: readActionFailureEnvelope,
          deps: {
            async resolveInputType(ref) {
              const definition = definitions.find(entry => entry.id === ref.localId);
              return definition ? { identity: ref, occurrenceId: installationId, definition } : null;
            },
            async readInputTypeResource({ resource, query }) {
              const runtime = kit.registration('resources', resource.localId);
              if (!runtime) throw new Error('Expected the Railway options Resource');
              try {
                const value = await runtime.read(createTestResourceInvocationContext({ query,
                  async readAction(ref, payload) {
                    try { return { ok: true, result: await kit.invokeAction(ref.localId, payload, { surface: 'plugin' }) }; }
                    catch (error) {
                      if (!isPluginError(error)) throw error;
                      return { ok: false, errorCode: error.code, error: error.message };
                    }
                  },
                }));
                return JSON.parse(typeof value === 'string' ? value : new TextDecoder().decode(value));
              } catch (error) {
                if (!isPluginError(error)) throw error;
                return { ok: false, errorCode: error.code, error: error.message };
              }
            },
          },
        });
        return result.ok ? { actionId: input.actionId, fieldPath: input.fieldPath, optionsSourceId: null, options: result.result } : result;
      },
    });
    const { encryption } = await context.resolveAccountEncryption();
    const installationMlDsa65PublicKey = boundary.machine.installationMlDsa65PublicKey;
    if (!encryption || !installationMlDsa65PublicKey) throw new Error('Expected the encrypted Account and Machine');
    const encryptor = await encryption.openEncryption(null);
    const metadata = createMachineMetadataFixture(machineMetadataKeysFixture(installationMlDsa65PublicKey));
    boundary.machine.metadata = encodeBase64((await encryptor.encrypt([metadata]))[0]!, 'base64');
    await publishMachineInventoryForTest(context.accountLifetime.scope, [createMachineFixture({ id: machineId, installationId,
      installationMlDsa65PublicKey, metadata, activeAt: Date.now(), storageMode: 'e2ee',
      dataEncryptionKey: boundary.machine.dataEncryptionKey, access: boundary.machine.access })]);

    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => showDeploymentPlatformTargetSheet({
        name: 'Cedar Invoicing',
        environment: { id: 'env-railway-1', revision: 1, definition: { kind: 'repository' as const },
          projectSourceId },
        ownerAccountId: accountId,
        lifetime: context.accountLifetime,
        actions: createDeploymentActions(context.accountLifetime, projectSourceId),
        onApproval: () => {},
        initialTargetKey: target.key,
      }));
      await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
      await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.onChange({ kind: 'account', account }, null));
      const modeChoice = () => screen.root.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
      await waitForHomeGovernance(() => expect(modeChoice()).toBeDefined());
      await act(async () => modeChoice()!.props.onChange('create'));
      const fieldByPath = (path: string) => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
      await waitForHomeGovernance(() => {
        const project = fieldByPath('providerAccountId');
        expect(project?.props.resolveFieldOptions.state?.(project.props.fields[0])).toMatchObject({ status: 'ready', options: [] });
      });
      const project = fieldByPath('providerAccountId')!;
      const action = project.props.resolveChoiceAction?.(project.props.fields[0]);
      expect(action).toMatchObject({ presentation: 'dropdown' });
      await act(async () => action!.run());
      await waitForHomeGovernance(() => {
        const workspace = fieldByPath('providerAccountId');
        expect(workspace?.props.fields[0].title).toBe('Workspace');
        expect(workspace?.props.input).toMatchObject({ providerAccountId: workspaceId });
        expect(fieldByPath('providerEnvironment.selection.projectName')).toBeDefined();
        expect(fieldByPath('resourceName')).toBeDefined();
      });
      const projectName = fieldByPath('providerEnvironment.selection.projectName')!;
      await act(async () => projectName.props.onPatch({
        providerEnvironment: { kind: 'native', selection: { kind: 'newProject', projectName: 'Cedar Projects' } },
      }));
      // This Project has no default branch and a saved environment carries no draft branch, so the person names it here.
      await act(async () => fieldByPath('productionBranch')!.props.onPatch({ productionBranch: 'main' }));
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('project-deployments.platform.create')?.props.disabled).toBe(false);
      });
    } finally {
      await screen.unmount();
    }
  } finally {
    await kit.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('explains why a stored Compose Environment under a repository Project cannot use a platform', async () => {
  const { manifest, activateAccount } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/index');
  const { manifest: vercel, activateAccount: activateVercel } = await import('../../../../../../packages/plugins/deploy-vercel/src/index');
  const serverId = await homes.addHome({ name: 'Stored Compose Environment', serverUrl: 'https://stored-compose.test',
    accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount,
    accountLifetime: context.accountLifetime, publishProjection: true });
  const installedVercel = await installPortableAccountPluginReleaseForTest({ manifest: vercel, activate: activateVercel,
    accountLifetime: context.accountLifetime, publishProjection: true });
  const projectSourceId = 'source-with-repository';
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'Repository project', owner: { kind: 'account', accountId: 'owner' },
    audience: [], createdByAccountId: 'owner', repository: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/site' }, protocol: 'https',
    },
  } } });
  const inspectPlatformTarget = vi.fn();
  const link = vi.fn();
  try {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'App',
      environment: { id: 'stored-environment', revision: 1, projectSourceId, definition: { kind: 'stored' } },
      lifetime: context.accountLifetime, ownerAccountId: 'owner', actions: { checkPlatformTarget: vi.fn(), inspectPlatformTarget, link }, onApproval: () => {} }));
    await waitForHomeGovernance(() =>
      expect(screen.findHostByTestId('project-deployments.platform.sourceRefused'), screen.getTextContent()).not.toBeNull());
    expect(screen.getTextContent()).toMatch(/repository.*own server/i);
    expect(screen.findHostByTestId('project-deployments.platform.choice')).toBeNull();
    expect(screen.findHostByTestId('project-deployments.platform.check')).toBeNull();
    expect(inspectPlatformTarget).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  } finally {
    await installedVercel.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('says a repository refusal with the shared remedy after another target was inspected in this module', async () => {
  const pluginId = 'com.example.repository-deploy';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const { PluginError } = await import('@happier-dev/plugin-sdk');
  const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
  const inspections: string[] = [];
  let refuse = () => {};
  const refused = new Promise<void>(resolve => { refuse = resolve; });
  const authored = createDeploymentTargetsTestPlugin(pluginId, async target => {
    inspections.push(target);
    await refused;
    throw new PluginError({ code: 'repository_required' });
  });
  const serverId = await homes.addHome({ name: 'Repository target', serverUrl: 'https://repository-target.test',
    serverIdentityId: `srv_${'6'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const opened: string[] = [];
  const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'owner', machineId: 'runtime', plugin: authored });
  try {
    const projectSourceId = 'source-without-repository';
    const owner = { kind: 'account', accountId: 'owner' } as const;
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', revision: 4, projectSourceId,
      serverId: context.serverIdentityId ?? serverId, controllerMachineId: 'runtime', owner });
    homes.answer(serverId, 'GET /v1/deployments/environments/environment', { body: { ok: true, environment, targetLinks: [] } });
    homes.answer(serverId, 'GET /v1/projects/sources/' + projectSourceId, { body: { ok: true, canManage: true, source: {
      id: projectSourceId, revision: 1, name: 'App', owner, audience: [], createdByAccountId: owner.accountId,
    } } });
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { ...environment, definition: { kind: 'repository' } },
      ownerAccountId: 'owner', lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, projectSourceId), onApproval: () => {},
      initialTargetKey: `${pluginId}/beta`, onOpenRecoveryDestination: destination => opened.push(destination) }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1);
    });
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.onChange({ kind: 'account', account: { service, accountId: 'cloud-account' } }, null));
    const field = () => screen.root.findAllByType(ActionInputFields)[0]!;
    await act(async () => field().props.onPatch({ beta: 'beta-west' }));
    await act(async () => field().props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => field().props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.platform.check')?.props.disabled).toBe(false);
    });
    await screen.pressByTestIdAsync('project-deployments.platform.check');
    const recovery = readDeploymentRefusalRecoveryV1('repository_required')!;
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(inspections, screen.getTextContent()).toEqual(['beta']);
    });
    await act(async () => refuse());
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.platform.refused.next')).not.toBeNull();
    });
    expect(screen.getTextContent()).toContain(recovery.remedy);
    expect(screen.getTextContent()).toContain(recovery.nextAction.label);
    await screen.pressByTestIdAsync('project-deployments.platform.refused.next');
    expect(opened).toEqual([recovery.nextAction.destination]);
  } finally {
    await receiver.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('keeps loading until the Account\'s plugin availability first arrives, and never calls that a failure', async () => {
  const pluginId = 'com.example.late-deploy';
  const authored = createDeploymentTargetsTestPlugin(pluginId);
  const serverId = await homes.addHome({ name: 'Late targets', serverUrl: 'https://late-targets.test', accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  let installed: Awaited<ReturnType<typeof installPortableAccountPluginReleaseForTest>> | null = null;
  try {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    // The sheet opens before this Account's availability has loaded.
    await act(async () => showDeploymentPlatformTargetSheet({ name: 'Site', environment: { id: 'environment', revision: 4, definition: { kind: 'repository' }, projectSourceId: '' },
      ownerAccountId: 'owner', lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''), onApproval: () => {} }));
    await act(async () => {});
    expect(screen.findByTestId('project-deployments.platform.failed')).toBeNull();
    expect(screen.findByTestId('project-deployments.platform.loading')).not.toBeNull();
    installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
      activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.root.findAllByType(DropdownMenu).some(node => node.props.testID === 'project-deployments.platform.choice')).toBe(true);
    });
    expect(screen.findByTestId('project-deployments.platform.failed')).toBeNull();
  } finally {
    await installed?.dispose();
    context.dispose();
  }
});

it.each([
  { target: 'vercel', load: () => import('../../../../../../packages/plugins/deploy-vercel/src/manifest') },
  { target: 'cloudflare-pages', load: () => import('../../../../../../packages/plugins/deploy-cloudflare/src/manifest') },
])('renders the $target Create environment as its typed Production option without a Machine', async ({ target, load }) => {
  const { manifest } = await load();
  const { drawPlatformFields, readDeploymentPlatformTargets } = await import('./platformTargetLink');
  const { useInputFieldOptions } = await import('@/components/sessions/actions/useInputFieldOptions');
  const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
  const { resolveEffectiveActionInputFields } = await import('@happier-dev/protocol/actions/actionInputHintsRuntime');
  const { seedInputByFieldHints } = await import('@happier-dev/protocol/inputs/inputFieldRuntime');
  const release = PluginPortableReleaseManifestV1Schema.parse(manifest);
  const platform = readDeploymentPlatformTargets([{ manifest: release }]).find(entry => entry.targetKind === target);
  const create = platform?.create;
  if (!create) throw new Error('Expected the provider Create Action');
  const action = { inputHints: { fields: [...create.fields] } };
  const input = seedInputByFieldHints(action, {});
  const fields = resolveEffectiveActionInputFields(action, input).filter(field =>
    field.path === 'providerEnvironment' || field.path.startsWith('providerEnvironment.'));
  const requests = fields.map(field => ({ field, actionId: create.actionId, draftInput: input }));
  const observedOptions = vi.fn<(states: ReturnType<typeof useInputFieldOptions>['snapshot']) => void>();
  function ProductionField() {
    const options = useInputFieldOptions({ requests, declaredInputTypes: platform?.declaredInputTypes, enabled: true });
    const drawn = drawPlatformFields(fields, input, options.state, () => false);
    observedOptions(options.snapshot);
    return <ActionInputFields fields={drawn.fields} input={input} editable busy={false}
      resolveFieldOptions={options.resolveOptions} onPatch={() => {}} />;
  }
  const screen = await renderScreen(<ProductionField />);
  expect(observedOptions).toHaveBeenLastCalledWith([]);
  expect(screen.getTextContent()).toContain('Production');
  const production = { kind: 'native', selection: { kind: 'production' } };
  expect(fields[0]?.options?.map(option => option.value)).toEqual([production]);
  expect(input.providerEnvironment).toEqual(production);
});

it('does not republish the modal footer after an unrelated editor render', async () => {
  const serverId = await homes.addHome({ name: 'Footer', serverUrl: 'https://deployment-footer.test',
    accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
  const setChrome = vi.fn();
  const props = { environment: { definition: { kind: 'repository' as const }, projectSourceId: '' },
    ownerAccountId: 'owner', lifetime: context.accountLifetime, actions: createDeploymentActions(context.accountLifetime, ''),
    onClose: () => {}, onApproval: () => {}, setChrome };
  try {
    const screen = await renderScreen(<DeploymentPlatformTargetEditor {...props} name="Site" />);
    await waitForHomeGovernance(() => expect(setChrome).toHaveBeenCalled());
    setChrome.mockClear();
    await screen.update(<DeploymentPlatformTargetEditor {...props} name="Renamed site" />);
    expect(setChrome).not.toHaveBeenCalled();
    await screen.unmount();
  } finally {
    context.dispose();
  }
});

it.each(['vercel', 'pages', 'pages-checkout', 'pages-git', 'pages-git-setup', 'workers', 'workers-upload-card', 'workers-settings'] as const)('reads the declared pre-Create fields for %s', async fixture => {
  const settings = fixture === 'workers-settings';
  const uploadCard = fixture === 'workers-upload-card';
  const card = settings || uploadCard;
  const pagesCheckout = fixture === 'pages-checkout';
  const pagesGitSetup = fixture === 'pages-git-setup';
  const pagesGit = fixture === 'pages-git' || pagesGitSetup;
  const provider = pagesCheckout || pagesGit ? 'pages' : fixture === 'vercel' || fixture === 'pages' ? fixture : 'workers';
  const plugin = provider === 'vercel' ? await import('../../../../../../packages/plugins/deploy-vercel/src/index')
    : await import('../../../../../../packages/plugins/deploy-cloudflare/src/index');
  const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
  const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
  const target = plugin.manifest.contributes.deploymentTargets?.find(entry => entry.id === (provider === 'vercel' ? 'runtime' : provider));
  if (target?.role !== 'runtime') throw new Error('Expected the provider target');
  const accountId = `${provider}-notice-owner`;
  const machineId = `${provider}-notice-machine`;
  const installationId = `${provider}-notice-installation`;
  const serverIdentity = { vercel: 'd', pages: 'e', workers: 'f' }[provider];
  const account = { service: provider === 'vercel' ? { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }
    : { pluginId: plugin.manifest.id, localId: 'cloudflare' }, accountId: 'notice-connection' };
  const serverId = await homes.addHome({ name: 'Create notice', serverUrl: `https://${provider}-create-notice.test`,
    serverIdentityId: `srv_${serverIdentity.repeat(32)}`, accountId, currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const projectSourceId = settings ? 'workers-source' : pagesCheckout || pagesGit ? 'pages-source' : '';
  if (projectSourceId) homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'Worker', owner: { kind: 'account', accountId }, audience: [],
    createdByAccountId: accountId, defaultRef: 'main', repository: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, protocol: 'https',
      repository: { nameWithOwner: 'example/worker', cloneUrl: 'https://github.com/example/worker.git' },
    },
  } } });
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: plugin.activateAccount, accountLifetime: context.accountLifetime, publishProjection: true });
  const qualified = (localId: string) => buildQualifiedPluginContributionKey({ pluginId: plugin.manifest.id, localId });
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { inputTypes: { family: 'inputTypes', entriesById: Object.fromEntries(
      (plugin.manifest.contributes.inputTypes ?? []).map(definition => [qualified(definition.id), {
        id: qualified(definition.id), pluginId: plugin.manifest.id, pluginVersion: plugin.manifest.version, definition,
      }]),
    ) } },
    resourcesById: Object.fromEntries((plugin.manifest.contributes.resources ?? [])
      .filter(resource => resource.source === 'dynamic')
      .map(resource => [qualified(resource.id), { pluginId: plugin.manifest.id, id: resource.id, resourceKind: resource.kind,
        scope: resource.scope, execution: resource.execution, accountRuntimeDeclared: true }])),
  });
  receiverRpc.call.mockResolvedValue({ protocolVersion: 1, projection });
  const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
  const noticeReply = createDeferred<void>();
  const { isPluginError } = await import('@happier-dev/plugin-sdk/errors');
  const inspectPlatformTarget = vi.fn<ReturnType<typeof createDeploymentActions>['inspectPlatformTarget']>(async (_id, input) => {
    if (uploadCard) await noticeReply.promise;
    try { return { ok: true, value: await kit.invokeAction(target.actions.inspect, input as JsonValue) }; }
    catch (error) {
      if (!isPluginError(error)) throw error;
      return { ok: false, code: error.code, details: error.data?.details };
    }
  });
  const prepared = vi.fn();
  const { storage } = await import('@/sync/domains/state/storage');
  const { profileScope, projectAccountRows } = storage.getState();
  const inspectedOutput: unknown[] = [];
  try {
    await publishMachineInventoryForTest(context, [createMachineFixture({ id: machineId, installationId, activeAt: Date.now(), access: {
      custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
    } })]);
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.options.resolve', machineId, installationId,
      tokenEpoch: 0, execute: async raw => {
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        const value = input.fieldPath === 'providerAccountId' ? 'team_test'
          : input.fieldPath === 'providerEnvironment.selection.scriptName' ? 'notice-site' : null;
        return { actionId: input.actionId ?? null, fieldPath: input.fieldPath ?? null, optionsSourceId: input.optionsSourceId ?? null,
          options: settings && input.fieldPath?.endsWith('.buildTokenChoice')
            ? [{ value: 'a'.repeat(43), label: 'Production' }, { value: 'b'.repeat(43), label: 'Alternate' }]
            : value ? [{ value, label: value }] : [] };
      } });
    if (pagesCheckout) {
      const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
      const { ProjectDefinitionInspectOutputSchema } = await import('@happier-dev/protocol/actions/projectDefinitionActionFamily');
      const { readProjectManifestDocument } = await import('@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument');
      const source = { sourceId: projectSourceId, revision: 1 };
      storage.setState({ profileScope: context.accountLifetime.scope });
      applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        { id: 'pages-checkout', serverId, machineId: 'pages-checkout-machine', rootPath: '/pages',
          createdAtMs: 1, lastOpenedAtMs: 1, source },
        { id: 'managed-pages', serverId, rootPath: '/guest-pages', createdAtMs: 2, lastOpenedAtMs: 2,
          source, v: 2, kind: 'managed', managedId: 'managed-pages',
          controller: { machineId: 'managed-controller', installationId: 'managed-installation' } },
      ] });
      await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'projects.inspect', machineId: 'pages-checkout-machine', installationId: 'pages-checkout-installation',
        additionalMachines: [{ machineId, installationId }], tokenEpoch: 0, requesterInvocation: 'none',
        execute(input) {
          inspectedOutput.push(input);
          return ProjectDefinitionInspectOutputSchema.parse({
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: readProjectManifestDocument('{ "version": 1 }\n') },
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [],
              applications: [
                { file: 'tools/package.json', framework: null, runtime: null, port: null, start: null,
                  build: { kind: 'native', tool: 'package_script', file: 'tools/package.json', target: 'build' } },
                { file: 'package.json', framework: null, runtime: null, port: null, start: null,
                  build: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'build' } },
              ], staticOutputDirectory: 'dist/app' },
            importCandidates: [],
          });
        },
      });
    }
    const { View } = await import('react-native');
    const { createHappierNodeOutlet, HappierNodeOutletView } = await import('@happier-dev/plugin-ui/presentation');
    const place = createHappierNodeOutlet();
    const renderEditor = (where: boolean) => <DeploymentPlatformTargetEditor name="Site"
      environment={{ projectSourceId, definition: { kind: 'repository' }, controllerMachineId: machineId, repositoryBranch: 'main',
        ...(pagesGit && !pagesGitSetup ? { id: 'existing-environment', revision: 1 } : {}) }}
      ownerAccountId={accountId} lifetime={context.accountLifetime} initialTargetKey={qualified(target.id)}
      actions={{ ...createDeploymentActions(context.accountLifetime, projectSourceId), inspectPlatformTarget }}
      {...(card ? { sourceMethod: settings ? 'gitIntegration' as const : 'upload' as const, presentation: 'card' as const,
        renderSetup: (content: React.ReactNode, moreSettings: React.ReactNode) => <>
          <View testID="regular-setup">{content}</View><View testID="more-settings">{moreSettings}</View>
        </>,
      } : {})}
      {...(pagesGit && !pagesGitSetup ? {} : { onPrepared: prepared })}
      {...(pagesGitSetup ? { placeSlot: place,
        renderSetup: (content: React.ReactNode, _moreSettings: React.ReactNode, repositoryAccessNotice?: React.ReactNode) =>
          where ? <HappierNodeOutletView outlet={place} /> : <View testID="pages-setup">{repositoryAccessNotice}{content}</View>,
      } : {})} onClose={() => {}} onApproval={() => {}} />;
    const screen = await renderScreen(renderEditor(true));
    await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props.onChange({ kind: 'account', account }, null));
    if (card) {
      // The account has no Worker to pick, so Setup's card opens on New by itself (R3 D8); nothing to press.
    } else {
      const mode = () => screen.root.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
      await waitForHomeGovernance(() => expect(mode()).toBeDefined());
      await act(async () => mode()!.props.onChange('create'));
    }
    if (card) {
      // Setup's card draws the new name as one field holding the mark, the name and its New badge.
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const newName = () => screen.root.findAllByType(FieldTextInput).find(node => node.props.testID === 'project-deployments.platform.field:resourceName');
      await waitForHomeGovernance(() => expect(newName(), screen.getTextContent()).toBeDefined());
      await act(async () => newName()!.props.onChangeText('notice-site'));
    } else {
      const nameField = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'resourceName');
      await waitForHomeGovernance(() => expect(nameField(), screen.getTextContent()).toBeDefined());
      await act(async () => nameField()!.props.onPatch({ ...nameField()!.props.input, resourceName: 'notice-site' }));
    }
    if (pagesCheckout) {
      const sourceMethodField = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'sourceMethod');
      await waitForHomeGovernance(() => expect(sourceMethodField()).toBeDefined());
      await act(async () => {
        const field = sourceMethodField()!;
        field.props.onPatch({ ...field.props.input, sourceMethod: 'upload' });
      });
      const outputFolder = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'outputDirectory');
      await waitForHomeGovernance(() => {
        expect(outputFolder(), screen.getTextContent()).toBeDefined();
        expect(outputFolder()?.props.input.outputDirectory, screen.getTextContent()).toBe('dist/app');
      });
      const buildCommand = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'buildCommand');
      expect(buildCommand()?.props.input.buildCommand).toBe('npm run build');
      // Emptied by the person, the suggestion stays away.
      await act(async () => buildCommand()!.props.onPatch({ ...buildCommand()!.props.input, buildCommand: '' }));
      expect(buildCommand()?.props.input.buildCommand).toBe('');
      expect(inspectedOutput).toEqual([expect.objectContaining({ workspace: expect.objectContaining({
        workspaceId: 'pages-checkout', machineId: 'pages-checkout-machine', rootPath: '/pages',
      }), read: { kind: 'applications' } })]);
      await screen.unmount();
      return;
    }
    if (pagesGit) {
      const choice = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'sourceMethod');
      await waitForHomeGovernance(() => expect(choice()).toBeDefined());
      await act(async () => choice()!.props.onPatch({ ...choice()!.props.input, sourceMethod: 'gitIntegration' }));
      if (pagesGitSetup) {
        await waitForHomeGovernance(() => expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({
          kind: 'create', providerCreate: expect.objectContaining({ sourceMethod: 'gitIntegration' }),
        })));
        await screen.update(renderEditor(false));
      }
      await waitForHomeGovernance(() => {
        if (!pagesGitSetup) expect(screen.findByTestId('project-deployments.platform.create')?.props.disabled).toBe(false);
        const notice = screen.root.findAllByType(SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.platform.repositoryAccessUnobservable');
        expect(notice?.props.kind).toBe('warning');
        expect(notice?.props.action?.label).toBe('Give access');
      });
      const notice = screen.root.findAllByType(SurfaceStateCard)
        .find(node => node.props.testID === 'project-deployments.platform.repositoryAccessUnobservable');
      const browserOpen = vi.fn();
      vi.stubGlobal('open', browserOpen);
      await act(async () => { await surfaceAction(notice).onPress(); });
      await waitForHomeGovernance(() => expect(browserOpen.mock.calls.map(call => call[0]))
        .toEqual(['https://dash.cloudflare.com/?to=/:account/workers-and-pages']));
      await screen.unmount();
      return;
    }
    if (provider === 'pages') {
      const outputFolder = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'outputDirectory');
      await waitForHomeGovernance(() => expect(outputFolder()).toBeDefined());
      expect(prepared).toHaveBeenLastCalledWith(null);
      const field = outputFolder()!;
      await act(async () => field.props.onPatch({ ...field.props.input, outputDirectory: 'site' }));
    }
    if (uploadCard) {
      try {
        await waitForHomeGovernance(() => expect(inspectPlatformTarget).toHaveBeenCalledOnce());
        expect(prepared).toHaveBeenLastCalledWith(null);
      } finally {
        await act(async () => noticeReply.resolve());
      }
    }
    if (settings) {
      const path = 'providerEnvironment.selection.builds.buildTokenChoice';
      const choices = (section: string) => screen.root.findAllByProps({ testID: section })[0]?.findAllByType(ActionInputFields)
        .filter(node => node.props.fields[0]?.path === path) ?? [];
      await waitForHomeGovernance(() => expect(choices('more-settings')).toHaveLength(1));
      expect(choices('regular-setup')).toHaveLength(0);
      const field = choices('more-settings')[0];
      const providerEnvironment = field.props.input.providerEnvironment as Readonly<{ selection?: Readonly<{ builds?: Readonly<{ buildTokenChoice?: string }> }> }> | undefined;
      expect(providerEnvironment?.selection?.builds?.buildTokenChoice).toBeUndefined();
      await act(async () => field.props.onPatch({ ...field.props.input, providerEnvironment: {
        ...providerEnvironment, selection: { ...providerEnvironment?.selection,
          builds: { buildTokenChoice: 'b'.repeat(43) } },
      } }));
      await waitForHomeGovernance(() => expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'create',
        providerCreate: expect.objectContaining({ providerEnvironment: { kind: 'native', selection: {
          kind: 'script', scriptName: 'notice-site', builds: { buildTokenChoice: 'b'.repeat(43) },
        } } }),
      })));
      await screen.unmount();
      return;
    }
    await waitForHomeGovernance(() => expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'create',
      providerCreate: expect.objectContaining({
        sourceMethod: 'upload', resourceName: 'notice-site', ...(provider === 'pages' ? { outputDirectory: 'site' } : {}),
      }) })));
    if (provider === 'vercel') {
      expect(inspectPlatformTarget).not.toHaveBeenCalled();
      expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({ reviewNotice: null }));
    } else {
      const { cloudflareReviewNotice } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/platform/reviewNotice');
      await waitForHomeGovernance(() => expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({
        reviewNotice: cloudflareReviewNotice(provider, 'upload'),
      })));
      expect(inspectPlatformTarget).toHaveBeenCalledTimes(1);
      expect(inspectPlatformTarget).toHaveBeenLastCalledWith(
        formatQualifiedPluginActionId({ pluginId: plugin.manifest.id, localId: target.actions.inspect }),
        expect.not.objectContaining({ providerAccountId: expect.anything() }),
        { externalActionTarget: { kind: 'machine', machineId } },
      );
    }
    await screen.unmount();
  } finally {
    await kit.dispose();
    await installed.dispose();
    context.dispose();
    if (pagesCheckout) storage.setState({ profileScope, projectAccountRows });
  }
});

it('reuses preloaded platforms in DeploymentPlatformTargetEditor without duplicating declaration reads, and DeploymentEnvironmentDraft keeps the editor mounted across Machine changes', async () => {
  await homes.reset();
  const pluginId = 'com.example.reuse-platforms';
  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true });
  const serverId = await homes.addHome({ name: 'Reuse platforms', serverUrl: 'https://reuse-platforms.test',
    serverIdentityId: `srv_${'9'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const availabilityModule = await import('@/sync/domains/plugins/availability/projection');
  const readAvailabilitySpy = vi.spyOn(availabilityModule, 'readPluginAccountAvailability');
  const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
  try {
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
      id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
    } } });
    const hook = await renderHook(() => useDeploymentPlatformTargets(context.accountLifetime));
    try {
      await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
      const preloaded = hook.getCurrent();
      readAvailabilitySpy.mockClear();
      const screen = await renderScreen(
        <DeploymentPlatformTargetEditor
          name="Production"
          environment={{ projectSourceId: 'source-app', definition: { kind: 'repository' }, controllerMachineId: 'machine-a' }}
          ownerAccountId="owner"
          lifetime={context.accountLifetime}
          actions={createDeploymentActions(context.accountLifetime, 'source-app')}
          platforms={preloaded}
          initialTargetKey={preloaded.state.status === 'ready' ? preloaded.state.targets[0]?.key : undefined}
          onPrepared={() => {}}
          onApproval={() => {}}
          onClose={() => {}}
        />,
      );
      try {
        // Reusing preloaded platforms must not trigger a second readPluginAccountAvailability declaration read.
        expect(readAvailabilitySpy).not.toHaveBeenCalled();
      } finally {
        await screen.unmount();
      }
    } finally {
      await hook.unmount();
    }
  } finally {
    readAvailabilitySpy.mockRestore();
    await installed.dispose();
    context.dispose();
  }
});

it('reads a chosen existing resource in Setup\'s card on its own: no Check press, the provider answer prepares Deploy', async () => {
  const pluginId = 'com.example.setup-existing';
  const projectSourceId = 'source-setup-existing';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const inspections: { target: string; input: JsonValue }[] = [];
  const authored = createDeploymentTargetsTestPlugin(pluginId, async (target, input) => { inspections.push({ target, input }); }, { upload: true });
  const serverId = await homes.addHome({ name: 'Setup existing', serverUrl: 'https://setup-existing.test',
    serverIdentityId: `srv_${'6'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'owner', machineId: 'runtime', plugin: authored,
    additionalMachines: [{ machineId: 'replacement' }] });
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
    repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/setup' }, protocol: 'https' } } } });
  homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
  const prepared = vi.fn();
  try {
    const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
    const editor = (machineId: string) => <DeploymentPlatformTargetEditor name="Site"
      environment={{ projectSourceId, definition: { kind: 'repository' }, controllerMachineId: machineId, repositoryBranch: 'main' }}
      ownerAccountId="owner" lifetime={context.accountLifetime} initialTargetKey={`${pluginId}/beta`}
      actions={createDeploymentActions(context.accountLifetime, projectSourceId)} sourceMethod="upload" presentation="card"
      renderSetup={(content: React.ReactNode, more: React.ReactNode) => <>{content}{more}</>}
      onPrepared={prepared} onClose={() => {}} onApproval={() => {}} />;
    const screen = await renderScreen(editor('runtime'));
    await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props
      .onChange({ kind: 'account', account: { service, accountId: 'cloud-account' } }, null));
    const field = () => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === 'beta')!;
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(field()).toBeDefined(); });
    await act(async () => field().props.onPatch({ beta: 'beta-west' }));
    await act(async () => field().props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => field().props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(inspections.at(-1)).toMatchObject({ target: 'beta', input: { beta: 'beta-west' } });
      expect(prepared, JSON.stringify([inspections, screen.root.findAllByType(SurfaceStateCard).map(c => c.props.diagnosticCode)])).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'existing' }));
    });
    expect(screen.findByTestId('project-deployments.platform.check')).toBeNull();
    // The answer is the outcome line's to say; the card draws no second "ready" notice.
    expect(screen.findByTestId('project-deployments.platform.ready')).toBeNull();
    // The card shows no "Deployment access" group with the provider's raw ids at rest (R4 N6): the Account field names
    // the connection, and the linked Environment's access section keeps the recorded ids.
    expect(screen.findByTestId('project-deployments.platform.access')).toBeNull();
    const completedChecks = inspections.length;
    prepared.mockClear();
    await screen.update(editor('replacement'));
    await waitForHomeGovernance(() => {
      expect(inspections).toHaveLength(completedChecks + 1);
      expect(inspections.at(-1)?.input).toMatchObject({ sourceMethod: 'upload' });
      const dispatch = homes.requests.filter(request => request.path === '/v1/actions/action.invoke').at(-1);
      const admitted = ExternalActionExecutionAuthorizationRequestV1Schema.parse(dispatch?.input);
      expect(admitted.envelope.target).toEqual({ kind: 'machine', machineId: 'replacement' });
      expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'existing' }));
    });
    await screen.unmount();
  } finally {
    await receiver.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it.each([
  { name: 'asks the declared choice in the card', choices: ['main', 'release'] },
  { name: 'answers a sole declared choice for the person', choices: ['main'] },
])('turns a refusal with a declared Create recovery into the reviewed Create: $name', async ({ choices }) => {
  const pluginId = `com.example.setup-recovery-${choices.length}`;
  const projectSourceId = `source-setup-recovery-${choices.length}`;
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const authored = createDeploymentTargetsTestPlugin(pluginId, async () => {}, { create: true, createSourceMethod: 'gitIntegration',
    recoveryChoices: choices });
  const serverId = await homes.addHome({ name: 'Setup recovery', serverUrl: `https://setup-recovery-${choices.length}.test`,
    serverIdentityId: `srv_${String(choices.length).repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'owner', machineId: 'runtime', plugin: authored });
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
    repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/setup' }, protocol: 'https' } } } });
  homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
  const prepared = vi.fn();
  try {
    const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
    const screen = await renderScreen(<DeploymentPlatformTargetEditor name="Site"
      environment={{ projectSourceId, definition: { kind: 'repository' }, controllerMachineId: 'runtime', repositoryBranch: 'main' }}
      ownerAccountId="owner" lifetime={context.accountLifetime} initialTargetKey={`${pluginId}/beta`}
      actions={createDeploymentActions(context.accountLifetime, projectSourceId)} sourceMethod="gitIntegration" presentation="card"
      renderSetup={(content: React.ReactNode, more: React.ReactNode) => <>{content}{more}</>}
      onPrepared={prepared} onClose={() => {}} onApproval={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props
      .onChange({ kind: 'account', account: { service, accountId: 'cloud-account' } }, null));
    const field = (path: string) => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(field('beta')).toBeDefined(); });
    await act(async () => field('beta')!.props.onPatch({ beta: 'beta-west' }));
    await act(async () => field('beta')!.props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => field('beta')!.props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    // The declared Create field shows in the same card; the sheet reads no refusal code.
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(field('productionBranch')).toBeDefined(); });
    if (choices.length > 1) {
      expect(prepared).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'create' }));
      await act(async () => field('productionBranch')!.props.onPatch({ productionBranch: 'release' }));
    }
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(prepared).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'create', providerCreate: expect.objectContaining({
        existingResource: true, resourceName: 'beta-west', productionBranch: choices.at(-1), providerAccountId: 'cloud',
        providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' },
        credentialPrincipal: expect.objectContaining({ purpose: expect.objectContaining({
          consumer: { pluginId, localId: 'create-beta' } }) }) }) }));
    });
    await screen.unmount();
  } finally {
    await receiver.dispose();
    await installed.dispose();
    context.dispose();
  }
});

// R3 D8 (lab dt10-rw-setup): an empty existing list leaves New as the only answer, so Setup's card opens on New with its
// name suggested instead of "Choose…" and a disabled Deploy; the person's own way back to Existing stays put.
// A Project that is only created with this deploy can't take an existing resource yet, so its card opens on New too.
it.each(['the existing resource list is settled and empty', 'the Project is not saved yet'] as const)('opens Setup\'s card on New when %s', async scenario => {
  const unsaved = scenario === 'the Project is not saved yet';
  await homes.reset();
  const pluginId = 'com.example.setup-only-new';
  const projectSourceId = 'source-setup-only-new';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const authored = createDeploymentTargetsTestPlugin(pluginId, async () => {}, { emptyChoices: true, create: true,
    createResourceField: true, sharedResourceAndEnvironmentPath: true, createSourceMethod: 'gitIntegration' });
  const serverId = await homes.addHome({ name: 'Setup only new', serverUrl: `https://setup-only-new${unsaved ? '-unsaved' : ''}.test`,
    serverIdentityId: `srv_${'7'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  const producer = await createPluginTestkit({ manifest: authored.manifest, module: authored });
  const reactErrors = vi.spyOn(console, 'error');
  try {
    const definition = authored.manifest.contributes.inputTypes?.[0];
    if (!definition) throw new Error('Expected the declared input type');
    const typeRef = { pluginId, localId: definition.id };
    const resourceRef = qualifyPluginContributionReferenceV1(definition.options!.resource, pluginId);
    const resource = authored.manifest.contributes.resources?.find(entry => entry.id === resourceRef.localId);
    if (resource?.source !== 'dynamic') throw new Error('Expected the declared dynamic options Resource');
    const runtime = producer.registration('resources', resource.id);
    if (!runtime) throw new Error('Expected the authored options Resource registration');
    const machineId = 'only-new-controller';
    const receiverProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
      familiesById: { inputTypes: { family: 'inputTypes', entriesById: {
        [buildQualifiedPluginContributionKey(typeRef)]: { id: buildQualifiedPluginContributionKey(typeRef), pluginId,
          pluginVersion: authored.manifest.version, definition },
      } } }, resourcesById: { [buildQualifiedPluginContributionKey(resourceRef)]: {
        pluginId, id: resource.id, resourceKind: resource.kind, scope: resource.scope,
        execution: resource.execution, accountRuntimeDeclared: true,
      } } });
    receiverRpc.call.mockImplementation(async () => ({ protocolVersion: 1, projection: receiverProjection }));
    await publishMachineInventoryForTest(context, [createMachineFixture({ id: machineId, activeAt: Date.now(), access: {
      custodian: { accountId: context.accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
    } })]);
    const repository = { provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'example/field-guide' }, protocol: 'https' as const };
    let optionReads = 0;
    await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.options.resolve', machineId,
      installationId: 'only-new-installation', tokenEpoch: 0, execute: async raw => {
        optionReads++;
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        const bytes = await runtime.read(createTestResourceInvocationContext());
        const page: unknown = unsaved ? { options: [{ value: 'site', label: 'Site' }, { value: 'shop', label: 'Shop' }] }
          : JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes));
        return getActionSpec('action.options.resolve').outputSchema!.parse({ actionId: input.actionId ?? null,
          fieldPath: input.fieldPath ?? null, optionsSourceId: input.optionsSourceId ?? null,
          ...(page !== null && typeof page === 'object' ? page : {}) });
      } });
    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
      id: projectSourceId, revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
      repository } } });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
    const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
    const screen = await renderScreen(<DeploymentPlatformTargetEditor name="Site"
      environment={{ definition: { kind: 'repository' }, controllerMachineId: machineId, repositoryBranch: 'main', ...(unsaved ? {
        newProject: { name: 'field-guide', requestKey: 'new-field-guide', owner: { kind: 'account', accountId: 'owner' }, repository },
      } : { projectSourceId }) }}
      ownerAccountId="owner" lifetime={context.accountLifetime} initialTargetKey={`${pluginId}/beta`}
      actions={createDeploymentActions(context.accountLifetime, projectSourceId)} sourceMethod="gitIntegration" presentation="card"
      renderSetup={(content: React.ReactNode, more: React.ReactNode) => <>{content}{more}</>}
      onPrepared={() => {}} onClose={() => {}} onApproval={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
    await act(async () => screen.root.findByType(ConnectedAccountPurposeTargetChooser).props
      .onChange({ kind: 'account', account: { service, accountId: 'cloud-account' } }, null));
    const field = (path: string) => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(optionReads).toBeGreaterThan(0); expect(field('providerAccountId')).toBeDefined(); });
    await act(async () => field('providerAccountId')!.props.onPatch({ providerAccountId: 'cloud' }));
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.platform.field:resourceName'), screen.getTextContent()).not.toBeNull();
    });
    expect(screen.findByTestId('project-deployments.platform.chooseExisting') === null).toBe(unsaved);
    await act(async () => field('providerAccountId')!.props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => screen.changeTextByTestId('project-deployments.platform.field:resourceName', 'New project'));
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(field('providerEnvironment')).toBeDefined(); });
    expect(reactErrors.mock.calls.some(args => typeof args[0] === 'string' && args[0].includes('two children with the same key')
      && args.includes('providerEnvironment'))).toBe(false);
    // The person goes back to Existing: the empty list does not throw them onto New again.
    if (!unsaved) await screen.pressByTestIdAsync('project-deployments.platform.chooseExisting');
    await act(async () => {});
    await act(async () => {});
    expect(screen.findByTestId('project-deployments.platform.chooseExisting')).toBeNull();
    await screen.unmount();
  } finally {
    reactErrors.mockRestore();
    await producer.dispose();
    await installed.dispose();
    context.dispose();
  }
});

it('registers and releases Account availability demand for active lifetimes and transitions cold declarations to ready', async () => {
  await homes.reset();
  const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
  const syncBridge = await loadSyncSingletonForTests();
  const serverId = await homes.addHome({ name: 'Cold target declarations', serverUrl: 'https://cold-target-declarations.test',
    serverIdentityId: 'srv_cold_target_declarations', accountId: 'owner', currentAccount: true });
  const context = await captureLazyActionAccountContext(serverId);
  const [{ clearPluginAccountAvailabilityProjection, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection }, { sync }, { storage }, { getActiveServerSnapshot }, { publishAppliedActiveServerSnapshot }] =
    await Promise.all([
      import('@/sync/domains/plugins/availability/projection'),
      import('@/sync/sync'),
      import('@/sync/domains/state/storageStore'),
      import('@/sync/domains/server/serverRuntime'),
      import('@/sync/runtime/orchestration/appliedActiveServerRuntime'),
    ]);
  storage.getState().activateProfileScope(context.accountLifetime.scope);
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  clearPluginAccountAvailabilityProjection();
  const release = vi.fn();
  const acquireSpy = vi.spyOn(sync, 'acquirePluginAccountAvailability').mockImplementation(() => release);
  try {
    await expect(
      readPluginAccountAvailability(context.accountLifetime.scope).ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' }),
    ).resolves.toMatchObject({ kind: 'unavailable', code: 'account_availability_not_loaded' });

    const inactive = await renderHook(() => useDeploymentTargetDeclarations(null));
    try {
      expect(acquireSpy).not.toHaveBeenCalled();
      expect(inactive.getCurrent().state.status).toBe('loading');
    } finally {
      await inactive.unmount();
    }

    const active = await renderHook(() => useDeploymentTargetDeclarations(context.accountLifetime));
    try {
      expect(acquireSpy).toHaveBeenCalledTimes(1);
      expect(acquireSpy).toHaveBeenCalledWith(expect.objectContaining({ scope: context.accountLifetime.scope }), undefined);
      expect(active.getCurrent().state.status).toBe('loading');
      expect(release).not.toHaveBeenCalled();

      await act(async () => {
        replacePluginAccountAvailabilityProjection({
          scope: context.accountLifetime.scope,
          snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] },
        });
      });
      await vi.waitFor(() => expect(active.getCurrent().state.status).toBe('ready'));
      expect(release).not.toHaveBeenCalled();
    } finally {
      await active.unmount();
    }
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    acquireSpy.mockRestore();
    clearPluginAccountAvailabilityProjection();
    context.dispose();
    syncBridge.dispose();
  }
});
