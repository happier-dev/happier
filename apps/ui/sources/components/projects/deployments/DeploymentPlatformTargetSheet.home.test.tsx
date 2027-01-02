import * as React from 'react';
import { Platform } from 'react-native';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentHostedTargetLinkInputV1Schema, DeploymentTargetHostedCheckInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION } from './deploymentPlatformTargetPlugin.testFixture';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
// No Machine is asked anything on the Home's path; the Machine RPC boundary records any attempt.
const machineRpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineRpc.call));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { createDeploymentActions } = await import('./deploymentActions');
const { useServerCredentialAccountScopeDisplayBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { showDeploymentPlatformTargetSheet } = await import('./DeploymentPlatformTargetSheet');
const { ModalProvider, Modal } = await import('@/modal');
const { DeploymentHostedCredentialField } = await import('./DeploymentHostedCredentialField');
const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');

afterEach(async () => {
  await act(async () => Modal.hideAll());
  standardCleanup();
});

const CHECK = '/v1/deployments/targets/check';
const CONSENTED = '/v1/account/saved-secrets/resources?includeHostedWorkerConsents=true';
const TOKEN = { resourceId: 'deploy-token', resourceRevision: 2 };

async function openEditor(controllerMachineId: string | null, {
  homeOrigin, hasSavedVariables = false, closeDraft = false, checkRefusal,
}: { homeOrigin?: string; hasSavedVariables?: boolean; closeDraft?: boolean; checkRefusal?: string } = {}) {
  await homes.reset();
  const pluginId = `com.example.home-${controllerMachineId ?? 'zero'}`;
  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { emptyChoices: true, upload: true });
  const serverId = await homes.addHome({ name: 'Deploy Home', serverUrl: homeOrigin ?? `https://deploy-home-${controllerMachineId ?? 'zero'}.test`,
    serverIdentityId: `srv_${'d'.repeat(32)}`, accountId: 'owner', currentAccount: true });
  homes.answer(serverId, 'GET /v1/account/plan', { body: {
    plan: null, limits: { sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3, artifactStorageBytes: null }, usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null }, supporterRing: false,
    offers: { baseLimits: null, graceDays: 0, plans: [], teams: null, supporter: null, portalUrl: null,
      deploymentCredentialCustody: 'home' },
  } });
  const context = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account), accountLifetime: context.accountLifetime, publishProjection: true });
  homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
    id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner',
  } } });
  homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
  const finishTokenRead = createDeferred<void>();
  homes.answer(serverId, `GET ${CONSENTED}`, closeDraft ? { select: async () => {
    await finishTokenRead.promise;
    return { body: { resources: [] } };
  } } : { body: { resources: [{ ref: `happier:shared-secret:v1:${TOKEN.resourceId}`,
    source: 'shared_resource', relationship: 'owner', name: 'Beta deploy token', kind: 'token', revision: TOKEN.resourceRevision,
    materialStatus: 'ready', encryptionMode: 'plain', hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }] } });
  const checks: unknown[] = [];
  const onOpenRecoveryDestination = vi.fn();
  const optionReads: unknown[] = [];
  const principal = { kind: 'account', accountId: 'owner',
    purpose: { consumer: { pluginId, localId: 'inspect-beta' }, purpose: 'beta.manage' },
    target: { kind: 'hosted', hostedCredential: TOKEN } };
  const provider = { credentialPrincipal: principal, sourceMethod: 'gitIntegration' as const,
    providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' },
    providerEnvironment: { kind: 'native', selection: { kind: 'production' } } };
  homes.answer(serverId, `POST ${CHECK}`, { select: payload => {
    if (payload !== null && typeof payload === 'object' && 'fieldPath' in payload) {
      optionReads.push(payload);
      return { body: { options: [{ value: 'beta-west', label: 'Beta West' }] } };
    }
    checks.push(payload);
    if (checkRefusal) return {
      status: checkRefusal === 'deployment_access_denied' ? 403 : 400,
      body: { ok: false, errorCode: checkRefusal, error: checkRefusal },
    };
    return { body: { kind: 'ready', provider } };
  } });
  const links: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/environments/home-env/targets', { select: async payload => {
    links.push(payload);
    if (hasSavedVariables) {
      const link = DeploymentHostedTargetLinkInputV1Schema.parse(payload);
      if (link.hostedProvider?.t !== 'plain') throw new Error('Expected the Home link to store its reviewed provider');
      await context.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
        header: { kind: 'deployment-target-link.v1', title: 'Beta West' }, body: JSON.stringify(link.hostedProvider.v) });
    }
    return { body: { ok: true, environmentId: 'home-env', revision: 5, targetLinkId: 'home-link', targetLinkRevision: 1 } };
  } });
  const onLinked = vi.fn();
  const binding = createDeploymentVariableBindingV1({ name: 'REGION', phase: 'build', source: { kind: 'value', value: 'west' } });
  const path = '/v1/deployments/environments/home-env';
  const base = createDeploymentEnvironmentDetailV1();
  const environment = { ...base.environment, id: 'home-env', serverId: context.serverIdentityId!, controllerMachineId,
    revision: 5, runtimeTargetLinkId: 'home-link' };
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'home-link', environmentId: environment.id,
    source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } }, targetKind: 'beta',
    state: 'configured', activeDeploymentId: undefined, machines: [], members: [], machineId: undefined, installationId: undefined });
  if (hasSavedVariables) {
    const content = DeploymentEnvironmentContentV1Schema.parse({
      ...base.content, definition: { kind: 'repository', ref: 'main' }, bindings: [binding],
    });
    await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: 'deployment-environment.v1', title: 'Production' },
      body: JSON.stringify(content) });
    homes.answer(serverId, `GET ${path}`, { select: () => links.length > 0
      ? { body: { ok: true, environment, targetLinks: [targetLink] } }
      : { body: { ok: true, environment: { ...environment, revision: 4, runtimeTargetLinkId: undefined }, targetLinks: [] } } });
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [] } });
    homes.answer(serverId, `POST ${path}/bindings`, { body: { ok: true, environmentId: environment.id,
      revision: 6, providerVariables: { v: 1, variables: [], failures: [], persisted: true } } });
  }
  const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const draft = closeDraft ? await renderHook(() => useServerCredentialAccountScopeDisplayBinding(serverId)) : null;
  let lifetime = context.accountLifetime;
  if (draft) {
    await settle(() => expect(draft.getCurrent().displayBinding?.isCurrent()).toBe(true));
    lifetime = draft.getCurrent().displayBinding!;
  }
  await act(async () => showDeploymentPlatformTargetSheet({ name: 'Production',
    environment: { id: 'home-env', revision: 4, projectSourceId: 'source-app', definition: { kind: 'repository' }, controllerMachineId },
    ownerAccountId: 'owner', lifetime, initialTargetKey: `${pluginId}/beta`,
    ...(closeDraft ? { teamId: 'team-acme' } : {}),
    actions: createDeploymentActions(lifetime, 'source-app'), hasSavedVariables, onLinked, onApproval: () => {}, onOpenRecoveryDestination }));
  if (draft) {
    await settle(() => expect(homes.requestsFor(CONSENTED)).toHaveLength(1));
    expect(screen.findByTestId('project-deployments.platform.homeToken.loading')).not.toBeNull();
    await draft.unmount();
    expect(lifetime.isCurrent()).toBe(false);
    finishTokenRead.resolve();
  }
  const dispose = async () => {
    await screen.unmount();
    await installed.dispose();
    context.dispose();
  };
  return { screen, settle, checks, optionReads, links, provider, pluginId, serverId, binding, onLinked, onOpenRecoveryDestination, dispose };
}

it.each([
  ['deployment_platform_key_refused',
    "The platform didn't accept this key for this step. Check the key for typing mistakes and its permissions, or choose another key.", null],
  ['deployment_access_denied',
    'You do not have permission to change this Environment. Ask its owner for deployment access.', 'permissions'],
] as const)('shows the recovery for %s with the token chooser in the sheet', async (checkRefusal, remedy, destination) => {
  const view = await openEditor(null, { checkRefusal });
  try {
    await view.settle(() => expect(view.optionReads.length).toBeGreaterThan(0));
    const fields = view.screen.root.findAllByType(ActionInputFields);
    await act(async () => fields[0]!.props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => fields[0]!.props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    await view.settle(() => expect(view.screen.findHostByTestId('project-deployments.platform.check')?.props.disabled).toBe(false));
    await view.screen.pressByTestIdAsync('project-deployments.platform.check');
    await view.settle(() => expect(view.screen.getTextContent()).toContain(remedy));
    expect(view.screen.findByTestId('project-deployments.platform.homeToken')).not.toBeNull();
    const next = 'project-deployments.platform.refused.next';
    if (destination) {
      await view.screen.pressByTestIdAsync(next);
      expect(view.onOpenRecoveryDestination).toHaveBeenCalledWith(destination);
    } else {
      expect(view.screen.findByTestId(next)).toBeNull();
    }
  } finally {
    await view.dispose();
  }
});

it('links a platform resource and sends its first saved variables from Home without asking a Machine', async () => {
  machineRpc.call.mockReset();
  const view = await openEditor(null, { hasSavedVariables: true });
  try {
    const fields = () => view.screen.root.findAllByType(ActionInputFields);
    // The Home's token replaces the Machine's connected account.
    await view.settle(() => expect(view.screen.root.findAllByType(DeploymentHostedCredentialField)).toHaveLength(1));
    expect(view.screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(0);
    expect(view.screen.findHostByTestId('project-deployments.platform.sourceMethod')).toBeNull();
    // Choices come from the Home, with the chosen token pinned at its revision.
    await view.settle(() => expect(view.optionReads.length).toBeGreaterThan(0));
    for (const read of view.optionReads) expect(read).toMatchObject({ controllerMachineId: null, hostedCredential: TOKEN, projectSourceId: 'source-app',
      environmentId: 'home-env', target: { pluginId: view.pluginId, localId: 'beta' }, fieldPath: 'beta' });
    await act(async () => fields()[0]!.props.onPatch({ providerAccountId: 'cloud' }));
    await act(async () => fields()[0]!.props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } }));
    await view.settle(() => expect(
      view.screen.findHostByTestId('project-deployments.platform.check')?.props.disabled,
      view.screen.getTextContent(),
    ).toBe(false));
    await view.screen.pressByTestIdAsync('project-deployments.platform.check');
    await view.settle(() => expect(view.checks).toHaveLength(1));
    const check = DeploymentTargetHostedCheckInputV1Schema.parse(view.checks[0]);
    // The region's only choice, read from the Home with the token, answers the field.
    expect(check).toMatchObject({ controllerMachineId: null, hostedCredential: TOKEN, projectSourceId: 'source-app',
      environmentId: 'home-env', target: { pluginId: view.pluginId, localId: 'beta' }, fields: { beta: 'beta-west' } });
    expect(view.checks[0]).not.toHaveProperty('credentialRef');
    await view.settle(() => expect(view.screen.findByTestId('project-deployments.platform.link')).not.toBeNull());
    await view.screen.pressByTestIdAsync('project-deployments.platform.link');
    await view.settle(() => expect(view.links).toHaveLength(1));
    // The link carries the checked provider content as the Home's disclosed plain content, never a Machine artifact.
    const link = DeploymentHostedTargetLinkInputV1Schema.parse(view.links[0]);
    expect(link).toMatchObject({ environmentId: 'home-env', expectedRevision: 4, role: 'runtime', machines: [],
      source: { kind: 'plugin', contribution: { pluginId: view.pluginId, localId: 'beta' } },
      hostedProvider: { t: 'plain', v: view.provider } });
    await view.settle(() => expect(view.onLinked).toHaveBeenCalledExactlyOnceWith({ variablesLeft: false }));
    const writes = homes.requestsFor('/v1/deployments/environments/home-env/bindings');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.input).toMatchObject({ environmentId: 'home-env', expectedRevision: 5,
      targetLinkId: 'home-link', expectedTargetLinkRevision: 1, variables: [view.binding] });
    expect(machineRpc.call).not.toHaveBeenCalled();
  } finally {
    await view.dispose();
  }
});

it('keeps what was chosen on the platform when the same key comes back shared with the Team', async () => {
  const view = await openEditor(null);
  try {
    const key = () => view.screen.root.findByType(DeploymentHostedCredentialField);
    const check = () => view.screen.findHostByTestId('project-deployments.platform.check');
    await view.settle(() => expect(view.optionReads.length).toBeGreaterThan(0));
    const patch = (value: Record<string, unknown>) => act(async () => view.screen.root.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
    await patch({ providerAccountId: 'cloud' });
    await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    await view.settle(() => expect(check()?.props.disabled).toBe(false));
    await act(async () => key().props.onChange({ ...TOKEN, teamCredentialResourceId: 'team-deploy-key' }));
    await view.settle(() => expect(check()?.props.disabled).toBe(false));
    await view.screen.pressByTestIdAsync('project-deployments.platform.check');
    await view.settle(() => expect(view.checks).toHaveLength(1));
    expect(view.checks[0]).toMatchObject({ hostedCredential: { ...TOKEN, teamCredentialResourceId: 'team-deploy-key' },
      fields: { beta: 'beta-west', providerAccountId: 'cloud' } });
  } finally {
    await view.dispose();
  }
});

it('shows a new token field in the Team platform sheet after the draft route closes', async () => {
  const view = await openEditor(null, { closeDraft: true });
  try {
    await view.settle(() => expect(view.screen.findHostByTestId('project-deployments.platform.homeToken.value'),
      view.screen.getTextContent()).not.toBeNull());
    expect(view.screen.findByTestId('project-deployments.platform.homeToken.loading')).toBeNull();
  } finally {
    await view.dispose();
  }
});

it('keeps a Machine-backed Environment on its connected account, with no Home token read', async () => {
  const view = await openEditor('runtime');
  try {
    await view.settle(() => expect(view.screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
    await view.settle(() => expect(view.screen.findHostByTestId('project-deployments.platform.sourceMethod')).not.toBeNull());
    expect(view.screen.root.findAllByType(DeploymentHostedCredentialField)).toHaveLength(0);
    expect(homes.requests.filter(request => request.path.startsWith('/v1/account/saved-secrets/resources'))).toHaveLength(0);
    expect(view.optionReads).toHaveLength(0);
  } finally {
    await view.dispose();
  }
});

it.each(['ios', 'web'] as const)('keeps Cloud deploy credentials off Home on %s even when Home advertises custody', async (platform) => {
  const previous = Platform.OS;
  Object.defineProperty(Platform, 'OS', { value: platform, configurable: true });
  try {
    const view = await openEditor(null, { homeOrigin: HAPPIER_CLOUD_ORIGIN });
    try {
      // Wait until target declarations are onscreen, so an empty loading sheet cannot satisfy the refusal.
      await view.settle(() => expect(view.screen.getTextContent()).toContain('Beta runtime'));
      // Only Vercel goes through the Broker: another platform says that it needs a Machine.
      expect(view.screen.findByTestId('project-deployments.platform.needsMachine')).not.toBeNull();
      expect(view.screen.root.findAllByType(DeploymentHostedCredentialField)).toHaveLength(0);
      expect(homes.requests.filter(request => request.path.startsWith('/v1/account/saved-secrets/resources'))).toHaveLength(0);
      expect(view.optionReads).toHaveLength(0);
    } finally { await view.dispose(); }
  } finally { Object.defineProperty(Platform, 'OS', { value: previous, configurable: true }); }
});
