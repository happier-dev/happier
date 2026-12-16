import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { lookedAfterByChoiceId } from '@happier-dev/plugin-ui/components';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installPortableAccountPluginReleaseForTest } from '@/dev/testkit/harness/portableAccountPlugin';
import { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION } from './deploymentPlatformTargetPlugin.testFixture';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
// The Home's path asks no Machine anything; the Machine RPC boundary records any attempt.
const machineRpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineRpc.call));

// The Home (plan, saved secrets, hosted check, create, link and deploy) is the HTTP boundary; the draft, its editor,
// the token field and the deployment Actions run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
type DeploymentDraftFrame = import('./DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { createDeploymentActions } = await import('./deploymentActions');
const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
const { DeploymentHostedCredentialField } = await import('./DeploymentHostedCredentialField');
const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
const { DeploymentHostedEnvironmentCreateInputV1Schema, DeploymentHostedTargetLinkInputV1Schema } =
  await import('@happier-dev/protocol/deployments/deploymentActionsV1');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(() => {
  standardCleanup();
  resetAccountPlanResourceForTests();
});

const LIMITS = { sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null } satisfies AccountPlanResponseV1['limits'];
const PLAN: AccountPlanResponseV1 = { plan: null, limits: LIMITS, usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null }, supporterRing: false,
  offers: { baseLimits: LIMITS, graceDays: 0, teams: null, supporter: null, portalUrl: null, billingReference: 'account', plans: [],
    alwaysOn: { homeKind: 'cloud', homeName: 'Fathom Cloud', alwaysOn: { status: 'available', monthlyPriceCents: 1900, currency: 'USD' },
      managedServers: { active: 0, included: 3, addOnUnits: 0, unitPriceCents: 400, enrolledMachines: [] },
      serverMonitors: { active: 0, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 } } } };
const TOKEN = { resourceId: 'deploy-token', resourceRevision: 2 };

async function openDraft(machines: readonly string[], options: Readonly<{ create?: boolean }> = {}) {
  const serverId = await homes.addHome({ name: 'Deploy from Home', serverUrl: `https://deploy-from-home-${machines.length}.test`,
    accountId: 'alice', serverIdentityId: `srv_${'7'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const pluginId = `com.example.home-draft-${machines.length}`;
  const plugin = createDeploymentTargetsTestPlugin(pluginId, undefined, options.create ? { create: true } : {});
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
    accountLifetime: account.accountLifetime, publishProjection: true });
  homes.answer(serverId, '/v1/account/plan', { body: PLAN });
  homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
    id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
    createdByAccountId: 'alice', repository: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https' },
    defaultRef: 'main' } } });
  homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
  homes.answer(serverId, 'GET /v1/account/saved-secrets/resources?includeHostedWorkerConsents=true', { body: { resources: [{
    ref: `happier:shared-secret:v1:${TOKEN.resourceId}`, source: 'shared_resource', relationship: 'owner', name: 'Beta deploy token',
    kind: 'token', revision: TOKEN.resourceRevision, materialStatus: 'ready', encryptionMode: 'plain',
    hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }] } });
  const provider = { credentialPrincipal: { kind: 'account', accountId: 'alice',
    purpose: { consumer: { pluginId, localId: 'inspect-beta' }, purpose: 'beta.manage' },
    target: { kind: 'hosted', hostedCredential: TOKEN } },
  providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } } };
  const checks: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/targets/check', { select: payload => {
    checks.push(payload);
    return { body: { kind: 'ready', provider } };
  } });
  const created: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/environments', { select: payload => {
    created.push(payload);
    return { body: { ok: true, environmentId: 'home-env', projectSourceId: 'source-app', revision: 1 } };
  } });
  const linked: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/environments/home-env/targets', { select: payload => {
    linked.push(payload);
    return { body: { ok: true, environmentId: 'home-env', revision: 2, targetLinkId: 'home-link', targetLinkRevision: 1 } };
  } });
  const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
  homes.answer(serverId, 'GET /v1/deployments/environments/home-env', { body: { ok: true, targetLinks: [],
    environment: { ...createDeploymentEnvironmentHeaderV1({ id: 'home-env', projectSourceId: 'source-app', serverId: `srv_${'7'.repeat(32)}`,
      owner: { kind: 'account', accountId: 'alice' } }), controllerMachineId: null } } });
  const deployed: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/environments/home-env/deploy', { select: payload => {
    deployed.push(payload);
    return { body: { ok: true, environmentId: 'home-env', revision: 3, deploymentId: 'home-deploy', deploymentRevision: 1, state: 'running' } };
  } });
  await publishMachineInventoryForTest(account.accountLifetime.scope,
    machines.map(id => createMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now() })));
  const frames: DeploymentDraftFrame[] = [];
  const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
    phone={false} platformAvailable initialTargetKey={`${pluginId}/beta`}
    actions={createDeploymentActions(account.accountLifetime, 'source-app')}
    steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
    onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
  const frame = () => frames[frames.length - 1]!;
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const editor = () => screen.findAllByType(DeploymentPlatformTargetEditor)[0];
  const dispose = async () => {
    await screen.unmount();
    await installed.dispose();
    account.dispose();
    storage.setState(previous);
  };
  return { screen, frame, settle, editor, checks, created, linked, deployed, provider, pluginId, dispose };
}

it('deploys a platform from the Home with no Machine: create, link and deploy all go to the Home', async () => {
  machineRpc.call.mockReset();
  const view = await openDraft([]);
  try {
    // No Machine is needed: the Home deploys, and the platform's row on Where asks for the Home's saved token and the
    // resource (deploy-flow-final-1203 f-c7); the editor checks at the Home.
    await view.settle(() => expect(view.editor()?.props.environment.controllerMachineId).toBeNull());
    expect(view.frame().step).toBe('where');
    expect(view.screen.findHostByTestId('project-deployments.draft.platformNeedsMachine')).toBeNull();
    await view.settle(() => expect(view.screen.findAllByType(DeploymentHostedCredentialField)).toHaveLength(1));
    // The editor's place rows are drawn in the Where row (or Setup's re-ask), outside the editor element.
    const fields = () => view.screen.findAllByType(ActionInputFields)[0];
    const patch = async (value: Record<string, unknown>) => act(async () => fields()!.props.onPatch(value));
    await view.settle(() => expect(fields()).toBeDefined());
    await patch({ beta: 'beta-west' });
    await patch({ providerAccountId: 'cloud' });
    await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    // The answered place reads the chosen resource at the Home once, on Where, before Continue and before anything exists.
    await view.settle(() => expect(view.checks).toHaveLength(1));
    expect(view.checks[0]).toMatchObject({ controllerMachineId: null, hostedCredential: TOKEN });
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => view.frame().press());
    await view.settle(() => expect(view.frame().step).toBe('configure'));
    expect(view.screen.getTextContent()).toContain('Fathom Cloud');
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => { void view.frame().press(); });
    await view.settle(() => expect(view.created, view.screen.getTextContent()).toHaveLength(1));
    const create = DeploymentHostedEnvironmentCreateInputV1Schema.parse(view.created[0]);
    expect(create).toMatchObject({ controllerMachineId: null, projectSourceId: 'source-app', purpose: 'standard',
      definition: { from: 'repository', ref: 'main' } });
    expect(view.created[0]).not.toHaveProperty('mode');
    expect(view.created[0]).not.toHaveProperty('firstTargetLink');
    await view.settle(() => expect(view.linked).toHaveLength(1));
    expect(DeploymentHostedTargetLinkInputV1Schema.parse(view.linked[0])).toMatchObject({ environmentId: 'home-env', role: 'runtime',
      machines: [], hostedProvider: { t: 'plain', v: view.provider } });
    await view.settle(() => expect(view.deployed, view.screen.getTextContent()).toHaveLength(1));
    expect(view.deployed[0]).toMatchObject({ environmentId: 'home-env', targetLinkId: 'home-link', hostedCredential: TOKEN, branch: 'main' });
    expect(machineRpc.call).not.toHaveBeenCalled();
  } finally {
    await view.dispose();
  }
});

it('keeps an answering Machine as the place a platform deploys from, with the Home one choice away; choosing the Home asks for its token on Setup and keeps it there', async () => {
  const view = await openDraft(['runtime'], { create: true });
  try {
    // Where: the platform's row asks for the account and the new resource, deploying from the answering Machine.
    await view.settle(() => expect(view.editor()?.props.environment.controllerMachineId).toBe('runtime'));
    expect(view.frame().step).toBe('where');
    const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
    const { DEPLOYMENT_TARGETS_TEST_SERVICE } = await import('./deploymentPlatformTargetPlugin.testFixture');
    const cloudRef = { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'cloud-account' };
    await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'alice', connectedAccountsV4: [{
      ref: cloudRef, status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
      displayName: 'Beta connection', scopes: [] }] }) }));
    const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
    const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
    const mode = () => view.screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
    await view.settle(() => expect(mode(), view.screen.getTextContent()).toBeDefined());
    await act(async () => mode()!.props.onChange('create'));
    await act(async () => view.screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account', account: cloudRef }, null));
    // The editor's place rows are drawn in the Where row (or Setup's re-ask), outside the editor element.
    const fields = () => view.screen.findAllByType(ActionInputFields)[0];
    const patch = async (value: Record<string, unknown>) => act(async () => fields()!.props.onPatch(value));
    await patch({ providerAccountId: 'organization' });
    await patch({ resourceName: 'storefront' });
    await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => view.frame().press());
    await view.settle(() => expect(view.frame().step).toBe('configure'));
    // Setup asks for neither the account nor the resource.
    expect(view.screen.findHostByTestId('project-deployments.platform.place')).toBeNull();
    expect(view.screen.findAllByType(DeploymentHostedCredentialField)).toHaveLength(0);
    const { LookedAfterByField } = await import('@happier-dev/plugin-ui/components');
    const field = () => view.screen.findAllByType(LookedAfterByField)[0]!;
    expect(lookedAfterByChoiceId(field().props.value)).toBe(lookedAfterByChoiceId({ kind: 'machine', machineId: 'runtime' }));
    // Deploys from the Home: the platform now needs the Home's saved token, so Setup shows the place in place.
    await act(async () => field().props.onChange({ kind: 'home' }));
    await view.settle(() => expect(view.editor()?.props.environment.controllerMachineId).toBeNull());
    await view.settle(() => expect(view.screen.findAllByType(DeploymentHostedCredentialField)).toHaveLength(1));
    expect(view.frame().step).toBe('configure');
    await patch({ beta: 'beta-west' });
    await patch({ providerAccountId: 'cloud' });
    await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    // Its Check runs at the Home; the answered rows stay on Setup through it and after it.
    await view.settle(() => expect(view.checks).toHaveLength(1));
    expect(view.screen.findAllByType(DeploymentHostedCredentialField)).toHaveLength(1);
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    expect(view.screen.findAllByType(DeploymentHostedCredentialField)).toHaveLength(1);
    expect(view.screen.findHostByTestId('project-deployments.platform.place')).not.toBeNull();
  } finally {
    await view.dispose();
  }
});
