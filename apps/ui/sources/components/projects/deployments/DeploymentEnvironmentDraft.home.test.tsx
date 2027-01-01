import * as React from 'react';
import { randomBytes } from 'node:crypto';
import { Platform } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { BrokerEntrySubmissionV1Schema, computeBrokerEntryDigestV1, HOME_BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveDeploymentTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { DeploymentHostedBrokerTargetReadV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentSchemaV1';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { LookedAfterByField, lookedAfterByChoiceId } from '@happier-dev/plugin-ui/components';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installPortableAccountPluginReleaseForTest } from '@/dev/testkit/harness/portableAccountPlugin';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION } from './deploymentPlatformTargetPlugin.testFixture';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/platform/cryptoRandom', () => ({ getRandomBytes: (length: number) => randomBytes(length) }));
const native = vi.hoisted(() => ({ manifest: undefined as unknown }));
vi.mock('expo-modules-core', async importOriginal => {
  const actual = await importOriginal<typeof import('expo-modules-core')>();
  return { ...actual, requireOptionalNativeModule: (name: string) => name === 'ExponentConstants'
    ? { manifest: native.manifest } : actual.requireOptionalNativeModule(name) };
});
// The Home's path asks no Machine anything; the Machine RPC boundary records any attempt.
const machineRpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineRpc.call));

// The Home (plan, saved secrets, hosted check, create, link and deploy) is the HTTP boundary; the draft, its editor,
// the token field and the deployment Actions run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
const { NewAppDeploySteps } = await import('../starters/NewAppDeploySteps');
const { NewAppScreen } = await import('../starters/NewAppScreen');
type DeploymentDraftFrame = import('./DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { bindUiBrokerAccount } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
const { consentDeploymentSavedSecretWithBroker } = await import('@/sync/ops/settings/deploymentSavedSecretBroker');
const { storage } = await import('@/sync/domains/state/storageStore');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { createDeploymentActions } = await import('./deploymentActions');
const { readDeploymentReadRefusalRecovery } = await import('./deploymentPresentation');
const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
const { DeploymentPlatformInspectState } = await import('./DeploymentPlatformInspectState');
const { DeploymentHostedCredentialField } = await import('./DeploymentHostedCredentialField');
const { DeploymentFirstDeployCard } = await import('./DeploymentFirstDeployCard');
const { DeploymentServingReceipt } = await import('./DeploymentServingReceipt');
const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
const { ProjectRefSelect } = await import('@/components/projects/ProjectRefSelect');
const { DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreatePreviewV1Schema,
  DeploymentHostedDeployAdmissionInputV1Schema, DeploymentHostedEnvironmentCreateInputV1Schema, DeploymentHostedTargetLinkInputV1Schema,
  DeploymentTargetHostedCheckInputV1Schema, DeploymentTargetLinkStorageInputV1Schema } =
  await import('@happier-dev/protocol/deployments/deploymentActionsV1');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

/** The band between the hand-off card's steps and its log. */
const captionOf = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllByType(DeploymentServingReceipt)[0]?.props.run?.caption?.text;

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
const TARGET_CLAIM = { v: 1, signature: 'confirmed-target' };
const REPOSITORY = {
  provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git', defaultBranch: 'main' },
  protocol: 'https',
} as const;

async function openDraft(machines: readonly string[], options: Readonly<{ create?: boolean; pasted?: boolean; fresh?: boolean; discard?: Promise<void>; custody?: 'broker'; signed?: 'available' | 'refused';
  team?: 'manager' | 'member' }> = {}) {
  const suffix = options.team ? `team-${options.team}-${options.custody ?? 'home'}-${machines.length}-${Platform.OS}` : options.signed ? `signed-${options.signed}` : options.custody ? `broker-${machines.length}` : options.discard ? 'discard' : options.fresh ? 'fresh' : options.pasted ? 'pasted' : String(machines.length);
  const homeOrigin = `https://deploy-from-home-${suffix}.test`;
  const homeId = `srv_${(options.signed === 'available' ? '8' : options.signed ? '9' : '7').repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Deploy from Home', serverUrl: homeOrigin, accountId: 'alice',
    serverIdentityId: homeId, currentAccount: true, accountEncryptionMode: 'plain' });
  if (options.signed) {
    const wrappingKey = await createXWingDraft11Recipient(randomBytes(32));
    wrappingKey.secretKey.fill(0);
    native.manifest = { extra: { app: { happierCloudBrokerPin: {
      v: 1, homeOrigin, homeId, brokerId: 'broker', proofLifetimeMs: 60_000,
      wrappingKey: { keyId: 'broker-wrap', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') },
      callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
      appCallbackUrl: `${homeOrigin}/oauth/connected-account/callback`,
    } } } };
  }
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const pluginId = options.team ? 'happier.deploy.vercel' : `com.example.home-draft-${suffix}`;
  const plugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: options.create, emptyChoices: options.fresh,
    ...(options.team ? { betaTargetKind: 'vercel' } : {}) });
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
    accountLifetime: account.accountLifetime, publishProjection: true });
  homes.answer(serverId, '/v1/account/plan', { body: options.custody || options.signed
    ? { ...PLAN, offers: { ...PLAN.offers!, deploymentCredentialCustody: 'broker' } } : PLAN });
  const sourceWrites: unknown[] = [];
  for (const route of ['POST /v1/projects/sources', 'PATCH /v1/projects/sources/source-app']) {
    homes.answer(serverId, route, { select: input => {
      sourceWrites.push(input);
      return { status: 500, body: { error: 'unexpected_source_write' } };
    } });
  }
  let sourceReads = 0;
  homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
  homes.answer(serverId, 'GET /v1/projects/sources/source-app', { select: () => {
    sourceReads += 1;
    return { body: { ok: true, canManage: options.team !== 'member', source: {
      id: 'source-app', revision: 3, name: 'App', owner: options.team ? { kind: 'team', teamId: 'team-acme' } : { kind: 'account', accountId: 'alice' }, audience: [],
      createdByAccountId: 'alice', repository: REPOSITORY, defaultRef: options.pasted ? 'previous-default' : 'main',
    } } };
  } });
  homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
  const savedKey = {
    ref: `happier:shared-secret:v1:${TOKEN.resourceId}`, source: 'shared_resource', relationship: 'owner', name: 'Beta deploy token',
    kind: 'token', revision: TOKEN.resourceRevision, materialStatus: 'ready', encryptionMode: 'plain',
    hostedWorkerConsents: [HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1],
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
  };
  homes.answer(serverId, 'GET /v1/account/saved-secrets/resources?includeHostedWorkerConsents=true', { body: { resources: [savedKey] } });
  let hostedBrokerEntry: unknown;
  if (options.signed) {
    const custody = bindUiBrokerAccount(account);
    if (custody.kind !== 'bound') throw new Error(`Action custody is ${custody.kind}`);
    homes.answer(serverId, `POST ${HOME_BROKER_ENTRIES_PATH_V1}`, { select: input => ({
      status: 201, body: { ok: true, entryDigest: computeBrokerEntryDigestV1(BrokerEntrySubmissionV1Schema.parse(input).entry) },
    }) });
    const content = await consentDeploymentSavedSecretWithBroker(custody.broker, { mode: 'plain', resourceId: TOKEN.resourceId,
      revision: TOKEN.resourceRevision, name: savedKey.name, kind: 'token', value: 'synthetic-provider-token',
      consent: HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 });
    const storedContent = sealSavedSecretResourceStoredContentV1({ mode: 'plain', resourceId: TOKEN.resourceId, content });
    const entry = { ...savedKey, ownerAccountId: account.accountId, storage: storedContent.storage };
    const entryMaterial = { resourceId: TOKEN.resourceId, entry, encryptionMode: 'plain', storedContent, recipientEnvelope: null };
    hostedBrokerEntry = { accountCurrentness: createPlainAccountEncryptionCurrentnessFixture(), entryMaterial };
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources?includeHostedWorkerConsents=broker', { body: { resources: [entry] } });
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [entryMaterial] } });
  }
  const provider = { credentialPrincipal: { kind: 'account', accountId: 'alice',
    purpose: { consumer: { pluginId, localId: 'inspect-beta' }, purpose: 'beta.manage' },
    target: { kind: 'hosted', hostedCredential: TOKEN } },
  providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } } };
  const checks: unknown[] = [];
  const optionReads: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/targets/check', { select: input => {
    const payload = options.signed
      ? DeploymentHostedBrokerTargetReadV1Schema.parse((input as { brokerJob: { input: unknown } }).brokerJob.input).selection : input;
    if (payload !== null && typeof payload === 'object' && 'fieldPath' in payload) {
      optionReads.push(payload);
      return { body: { options: [{ value: 'beta-west', label: 'Beta West' }] } };
    }
    checks.push(payload);
    return { body: { kind: 'ready', provider } };
  } });
  const created: unknown[] = [];
  const projectSourceId = options.fresh ? 'new-source' : 'source-app';
  homes.answer(serverId, 'POST /v1/deployments/environments', { select: payload => {
    created.push(payload);
    return { body: { ok: true, environmentId: 'home-env', projectSourceId, revision: 1 } };
  } });
  const linked: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/environments/home-env/targets', { select: payload => {
    linked.push(payload);
    if (options.signed) {
      const link = DeploymentTargetLinkStorageInputV1Schema.parse(payload);
      if (!('hostedProvider' in link) || !link.requestKey) throw new Error('Expected a signed target link');
      return { body: { ok: true, environmentId: 'home-env', revision: 2, targetLinkRevision: 1,
        targetLinkId: deriveDeploymentTargetLinkIdV1(link.environmentId, link.requestKey), targetClaim: link.hostedProvider?.v.targetClaim,
        hostedBrokerEntry } };
    }
    return { body: { ok: true, environmentId: 'home-env', revision: 2, targetLinkId: 'home-link', targetLinkRevision: 1, targetClaim: TARGET_CLAIM } };
  } });
  homes.answer(serverId, 'GET /v1/projects/sources/new-source', { select: () => options.signed === 'refused'
    ? { status: 403, body: { ok: false, error: 'source_access_denied' } }
    : { body: { ok: true, canManage: true, source: {
      id: 'new-source', revision: 3, name: 'fresh-app', owner: { kind: 'account', accountId: 'alice' }, audience: [],
      createdByAccountId: 'alice', defaultRef: 'main', repository: { ...REPOSITORY,
        repository: { nameWithOwner: 'alice/fresh-app', cloneUrl: 'https://github.com/alice/fresh-app.git', defaultBranch: 'main' } },
    } } } });
  const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
  const homeEnvironment = { ...createDeploymentEnvironmentHeaderV1({ id: 'home-env', projectSourceId, serverId: homeId,
    owner: { kind: 'account', accountId: 'alice' } }), controllerMachineId: null };
  homes.answer(serverId, 'GET /v1/deployments/environments/home-env', { body: { ok: true, targetLinks: [], environment: homeEnvironment } });
  // What the hand-off's card reads once the Environment exists: its content, and no attempt recorded yet.
  const { createDeploymentEnvironmentDetailV1: createHomeEnvironmentDetail } = await import('@happier-dev/deployments/testing/v1');
  await account.createArtifactDocument({ artifactId: homeEnvironment.contentArtifactId,
    header: { kind: 'deployment-environment.v1', title: 'Production' }, body: JSON.stringify(createHomeEnvironmentDetail().content) });
  homes.answer(serverId, 'GET /v1/deployments/environments/home-env/deployments', { body: { ok: true, items: [], nextCursor: null } });
  if (options.discard) {
    const homeId = `srv_${'7'.repeat(32)}`;
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ id: 'machine-env',
      projectSourceId: 'machine-source', serverId: homeId, controllerMachineId: 'runtime', owner: { kind: 'account', accountId: 'alice' } }) });
    const saved = detail.environment;
    const machine = { machineId: 'runtime', installationId: 'runtime-installation', tokenEpoch: 0 };
    homes.answer(serverId, 'GET /v1/projects/sources/machine-source', { body: { ok: true, canManage: true, source: {
      id: 'machine-source', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
      createdByAccountId: 'alice', repository: REPOSITORY, defaultRef: 'main',
    } } });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({
      workspaceRefs: [{ id: 'checked-out-app', serverId, machineId: machine.machineId, rootPath: '/work/app', createdAtMs: 1,
        source: { sourceId: saved.projectSourceId, revision: 1 } }],
    }) });
    homes.answer(serverId, `GET /v1/deployments/environments/${saved.id}`, { body: { ok: true, environment: saved,
      targetLinks: detail.targetLinks.map(item => item.targetLink) } });
    homes.answer(serverId, `POST /v1/deployments/environments/${saved.id}/delete`, { select: async () => {
      await options.discard;
      return { body: { ok: true, environmentId: saved.id, revision: 2, detached: false } };
    } });
    await answerExternalActionAccountForHome(homes, serverId, { ...machine, actionId: 'deployments.environments.create', execute: input => {
      if (typeof input === 'object' && input !== null && 'mode' in input) {
        const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
          DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
        return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: machine.machineId,
          contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 }, review: {
          creationDefaults: { values: { controllerMachineId: machine.machineId, retainPreviousDeployments: 1 },
            sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
      }
      return { ok: true, environmentId: saved.id, projectSourceId: saved.projectSourceId, revision: 1, runtimeTargetLinkId: detail.targetLinks[0]!.targetLink.id };
    } });
    await answerExternalActionAccountForHome(homes, serverId, { ...machine, actionId: 'deployments.deploy',
      deploymentSource: { id: saved.projectSourceId, revision: 1 }, execute: input => input,
      failure: input => {
        const review = { actionId: 'deployments.deploy', actionArgs: input, preview: { actionId: 'deployments.deploy', actionArgs: input,
          deploymentReview: { inspection: 'complete', environment: { id: saved.id, name: 'Production' },
            revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` }, machineId: machine.machineId,
            services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: null,
              healthcheck: 'absent', ports: [], mounts: [] }], risks: [{ kind: 'privileged', service: 'web' }],
            target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } } } };
        return { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required', effectAttempted: false,
          details: { review, reviewDigest: computeActionReviewDigestV1('deployments.deploy', review) } };
      },
    });
  }
  const deployed: unknown[] = [];
  homes.answer(serverId, 'POST /v1/deployments/environments/home-env/deploy', { select: payload => {
    deployed.push(payload);
    return { body: { ok: true, environmentId: 'home-env', revision: 3, deploymentId: 'home-deploy', deploymentRevision: 1, state: 'running' } };
  } });
  await publishMachineInventoryForTest(account.accountLifetime.scope,
    machines.map(id => createMachineFixture({ id, installationId: `${id}-installation`, activeAt: Date.now() })));
  const actions = createDeploymentActions(account.accountLifetime, 'source-app');
  const deploy = vi.spyOn(actions, 'deploy');
  const frames: DeploymentDraftFrame[] = [];
  const saved = vi.fn();
  const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
  const screen = await renderScreen(options.fresh ? <NewAppScreen serverId={serverId} onClose={() => {}} /> : options.discard ? (
    <NewAppDeploySteps serverId={serverId} lifetime={account.accountLifetime}
      source={{ kind: 'pastedRepository', repository: REPOSITORY }} machine={{ serverId, machineId: 'runtime' }}
      phone={false} setupActive={false} steps={steps} onLeave={() => {}} />
  ) : options.pasted ? (
    <NewAppDeploySteps serverId={serverId} lifetime={account.accountLifetime} projectSourceId="source-app"
      source={{ kind: 'pastedRepository', attachProjectSourceId: 'source-app', repository: {
        ...REPOSITORY, repository: { ...REPOSITORY.repository, nameWithOwner: 'Alice/App', cloneUrl: 'https://github.com/Alice/App' },
      } }}
      phone={false} setupActive={false} steps={steps} onLeave={() => {}} />
  ) : (
    <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app" phone={false} platformAvailable
      initialTargetKey={`${pluginId}/beta`} actions={actions}
      steps={steps} onApprovalRequested={() => {}} onSaved={saved} onDiscard={() => {}} />
  ));
  const frame = () => frames[frames.length - 1]!;
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const editor = () => screen.findAllByType(DeploymentPlatformTargetEditor)[0];
  const dispose = async () => {
    await screen.unmount();
    await installed.dispose();
    account.dispose();
    storage.setState(previous);
  };
  return { screen, frame, settle, editor, checks, optionReads, created, saved, linked, deployed, deploy, provider, pluginId, sourceWrites,
    scope: account.accountLifetime.scope,
    get sourceReads() { return sourceReads; }, dispose };
}

it.each([
  { entry: 'the saved repository', pasted: false },
  { entry: 'an already resolved paste matching the Project repository', pasted: true },
])('deploys $entry from the Home with no Machine', async ({ pasted }) => {
  machineRpc.call.mockReset();
  const view = await openDraft([], { pasted });
  try {
    if (pasted) {
      const targetId = `${view.pluginId}/beta`;
      const targets = () => view.screen.findAllByType(HappierRadioChoiceList)
        .find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
      await view.settle(() => expect(targets()?.props.options).toContainEqual(expect.objectContaining({ id: targetId })));
      await act(async () => targets()!.props.onChange(targetId));
    }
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
    expect(view.checks[0]).toMatchObject({ controllerMachineId: null, hostedCredential: TOKEN, projectSourceId: 'source-app' });
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => view.frame().press());
    await view.settle(() => expect(view.frame().step).toBe('configure'));
    expect(view.created).toHaveLength(0);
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
    if (!pasted) expect(view.deploy.mock.calls[0]?.[0]).toMatchObject({ hostedReview: {
      target: `${view.pluginId}/${DeploymentHostedTargetLinkInputV1Schema.parse(view.linked[0]).targetKind}`, targetLocalId: 'beta',
      claim: { ...view.provider, targetClaim: TARGET_CLAIM } } });
    // Until the platform reports its build, the card says the Home deploys it (f-e8).
    await view.settle(() => expect(captionOf(view.screen), view.screen.getTextContent())
      .toBe(t('newApp.deploy.liveHomeCaption', { home: 'Deploy from Home' })));
    expect(view.sourceWrites).toHaveLength(0);
    if (pasted) expect(view.sourceReads).toBeGreaterThan(0);
    expect(machineRpc.call).not.toHaveBeenCalled();
  } finally {
    await view.dispose();
  }
});

it.each([{ machines: [] }, { machines: ['runtime'] }])('deploys a platform the Broker does not take from a Machine only ($machines)', async ({ machines }) => {
  machineRpc.call.mockReset();
  const view = await openDraft(machines, { custody: 'broker' });
  try {
    if (machines.length === 0) {
      await view.settle(() => expect(view.screen.findByTestId('project-deployments.draft.platformNeedsMachine')).not.toBeNull());
      expect(view.frame().primary.disabled).toBe(true);
    } else {
      await view.settle(() => expect(view.editor()?.props.environment.controllerMachineId).toBe('runtime'));
      expect(view.screen.findByTestId('project-deployments.draft.platformNeedsMachine')).toBeNull();
      // The Home isn't offered as the place it deploys from.
      expect(view.screen.getTextContent()).not.toContain('Fathom Cloud');
    }
    expect(view.screen.findAllByType(DeploymentHostedCredentialField)).toHaveLength(0);
    expect(view.created).toHaveLength(0);
  } finally {
    await view.dispose();
  }
});

it.each([
  { name: 'a Home key', signed: undefined },
  { name: 'a saved key in the private service', signed: 'available' },
  { name: 'a saved key in the private service and a refused Source read', signed: 'refused' },
] as const)('pastes an unsaved GitHub repository into New app without a Machine using $name', async ({ signed }) => {
  machineRpc.call.mockReset();
  const originalPlatform = Platform.OS;
  if (signed) Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  let view: Awaited<ReturnType<typeof openDraft>> | undefined;
  try {
    const draft = await openDraft([], { fresh: true, signed });
    view = draft;
    const addressField = () => draft.screen.root.findAll(node => node.props.testID === 'newApp.code.address'
      && typeof node.props.onChangeText === 'function')[0];
    await draft.settle(() => expect(addressField()).toBeDefined());
    await act(async () => addressField()!.props.onChangeText('https://github.com/alice/fresh-app.git'));
    await act(async () => addressField()!.props.onSubmitEditing());
    const press = async (testID: string) => {
      const button = () => draft.screen.findByTestId(testID);
      await draft.settle(() => expect(button()?.props.disabled, draft.screen.getTextContent()).toBe(false));
      await act(async () => { void button()!.props.onPress(); });
    };
    await press('newApp.continue');
    const targets = () => draft.screen.findAllByType(HappierRadioChoiceList)
      .find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
    const targetId = `${draft.pluginId}/beta`;
    await draft.settle(() => expect(targets()?.props.options).toContainEqual(expect.objectContaining({ id: targetId })));
    await act(async () => targets()!.props.onChange(targetId));
    await draft.settle(() => expect(draft.editor()?.props.environment.controllerMachineId).toBeNull());
    await draft.settle(() => expect(draft.optionReads.length).toBeGreaterThan(0));
    // The only eligible resource is selected from the Home options by the editor.
    await draft.settle(() => expect(draft.screen.findAllByType(ActionInputFields)[0]?.props.input)
      .toMatchObject({ beta: 'beta-west' }));
    const fill = async (path: string, value: unknown) => {
      const field = () => draft.screen.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
      await draft.settle(() => expect(field(), draft.screen.getTextContent()).toBeDefined());
      await act(async () => field()!.props.onPatch({ [path]: value }));
    };
    await fill('providerAccountId', 'cloud');
    await fill('providerEnvironment', { kind: 'native', selection: { kind: 'production' } });
    await draft.settle(() => {
      const observed = draft.screen.findAllByType(DeploymentPlatformInspectState)[0]?.props.outcome;
      const refusal = observed?.kind === 'refused' ? observed.code : observed?.kind;
      expect(draft.checks, `${refusal ?? 'No Check outcome'}\n${draft.screen.getTextContent()}`).toHaveLength(1);
    });
    const check = DeploymentTargetHostedCheckInputV1Schema.parse(draft.checks[0]);
    const newProject = { name: 'fresh-app', requestKey: expect.any(String), owner: { kind: 'account', accountId: 'alice' },
      repository: { provider: { id: 'happier.scm.forge.github/github', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'alice/fresh-app', cloneUrl: 'https://github.com/alice/fresh-app.git' }, protocol: 'https' } };
    expect(check).toMatchObject({ controllerMachineId: null, hostedCredential: TOKEN, fields: { beta: 'beta-west' }, newProject });
    expect(check).not.toHaveProperty('projectSourceId');
    expect(draft.optionReads[0]).toMatchObject({ controllerMachineId: null, hostedCredential: TOKEN, fieldPath: 'beta', newProject: check.newProject });
    expect(draft.optionReads[0]).not.toHaveProperty('projectSourceId');
    await press('project-deployments.draft.continue');
    await draft.settle(() => expect(draft.screen.findAllByType(ProjectRefSelect)).toHaveLength(1));
    await act(async () => draft.screen.findAllByType(ProjectRefSelect)[0]!.props.onChange('release'));
    expect(draft.sourceWrites).toHaveLength(0);
    expect(draft.created).toHaveLength(0);
    expect(draft.linked).toHaveLength(0);
    expect(draft.deployed).toHaveLength(0);
    await press('project-deployments.draft.deploy');
    if (signed === 'refused') {
      await draft.settle(() => {
        const refusal = draft.screen.root.findAllByType(SurfaceStateCard)
          .find(card => card.props.testID === 'project-deployments.draft.refused');
        expect(refusal?.props.diagnosticCode, draft.screen.getTextContent()).toBe('source_access_denied');
        const remedy = readDeploymentReadRefusalRecovery('source_access_denied')?.remedy;
        expect(remedy).toBeDefined();
        expect(draft.screen.getTextContent()).toContain(remedy);
      });
      expect(draft.deployed).toHaveLength(0);
    } else {
      await draft.settle(() => expect(draft.screen.findAllByType(DeploymentFirstDeployCard)[0]?.props, draft.screen.getTextContent())
        .toMatchObject({ environmentId: 'home-env', projectSourceId: 'new-source' }));
      expect(draft.deployed).toHaveLength(1);
      const submission = DeploymentHostedDeployAdmissionInputV1Schema.parse(draft.deployed[0]);
      expect(submission).toMatchObject({ environmentId: 'home-env', branch: 'release', hostedCredential: TOKEN });
      if (signed) {
        const job = submission.brokerJob;
        if (!job || !('input' in job)) throw new Error('Expected the Broker entry job');
        expect(job.input).toMatchObject({ role: 'deploy', operands: { sourceIntent: {
          kind: 'repositoryRef', projectSourceId: 'new-source', sourceRevision: 3, branch: 'release',
        } } });
      } else {
        expect(submission.targetLinkId).toBe('home-link');
      }
    }
    expect(draft.created).toHaveLength(1);
    const create = DeploymentHostedEnvironmentCreateInputV1Schema.parse(draft.created[0]);
    expect(create).toMatchObject({ controllerMachineId: null, newProject: check.newProject, definition: { from: 'repository', ref: 'release' } });
    expect(create).not.toHaveProperty('projectSourceId');
    expect(draft.linked).toHaveLength(1);
    expect(draft.linked[0]).toMatchObject({ environmentId: 'home-env', hostedProvider: { t: 'plain', v: draft.provider } });
    expect(draft.sourceWrites).toHaveLength(0);
    expect(machineRpc.call).not.toHaveBeenCalled();
  } finally {
    await view?.dispose();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
    native.manifest = undefined;
  }
});

it('rechecks the hosted target when a pending Machine discard replaces the reviewed Project request', async () => {
  let finishDiscard!: () => void;
  const discard = new Promise<void>(resolve => { finishDiscard = resolve; });
  const view = await openDraft(['runtime'], { discard });
  try {
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => view.frame().press());
    await view.settle(() => expect(view.frame().step).toBe('configure'));
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => { void view.frame().press(); });
    await view.settle(() => expect(view.frame().secondary?.testID, view.screen.getTextContent()).toBe('project-deployments.draft.deployAsk.discard'));
    await act(async () => view.frame().secondary!.press());
    await view.settle(() => expect(view.frame().secondary).toBeNull());
    await act(async () => view.frame().back());
    await view.settle(() => expect(view.frame().step).toBe('where'));
    await publishMachineInventoryForTest(view.scope, []);
    const targetId = `${view.pluginId}/beta`;
    const targets = () => view.screen.findAllByType(HappierRadioChoiceList)
      .find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
    await view.settle(() => expect(targets()?.props.options).toContainEqual(expect.objectContaining({ id: targetId })));
    await act(async () => targets()!.props.onChange(targetId));
    await view.settle(() => expect(view.editor()?.props.environment.controllerMachineId).toBeNull());
    const field = (path: string) => view.screen.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
    const fill = async (path: string, value: unknown) => {
      await view.settle(() => expect(field(path), view.screen.getTextContent()).toBeDefined());
      await act(async () => field(path)!.props.onPatch({ [path]: value }));
    };
    const fillTarget = async () => {
      await fill('beta', 'beta-west');
      await fill('providerAccountId', 'cloud');
      await fill('providerEnvironment', { kind: 'native', selection: { kind: 'production' } });
    };
    await fillTarget();
    await view.settle(() => expect(view.checks, view.screen.getTextContent()).toHaveLength(1));
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    const oldRequestKey = DeploymentTargetHostedCheckInputV1Schema.parse(view.checks[0]).newProject?.requestKey;
    expect(oldRequestKey).toEqual(expect.any(String));
    await act(async () => finishDiscard());
    await view.settle(() => {
      const current = view.editor()?.props.environment.newProject;
      expect(current?.repository).toEqual(REPOSITORY);
      expect(current?.requestKey).not.toBe(oldRequestKey);
    });
    const newRequestKey = view.editor()!.props.environment.newProject!.requestKey;
    await fillTarget();
    await view.settle(() => expect(view.checks, view.screen.getTextContent()).toHaveLength(2));
    expect(DeploymentTargetHostedCheckInputV1Schema.parse(view.checks[1]).newProject?.requestKey).toBe(newRequestKey);
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
  } finally {
    finishDiscard();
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

const deploysFrom = (view: Awaited<ReturnType<typeof openDraft>>) => view.screen.findAllByType(LookedAfterByField)
  .find(node => node.props.testID === 'project-deployments.draft.deploysFrom');
const homeCanRead = (view: Awaited<ReturnType<typeof openDraft>>) => view.screen.findHostByTestId('project-deployments.draft.homeCanRead');

it('creates a Team Environment without a Machine only after the person chose the Home, then links it from the Environment', async () => {
  const originalPlatform = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  const { Modal } = await import('@/modal');
  const sheet = vi.spyOn(Modal, 'show').mockReturnValue('sheet');
  const view = await openDraft([], { team: 'manager', custody: 'broker' });
  try {
    // Nothing is chosen for the Team: the place asks, and its platform isn't checked before the Environment exists.
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    expect(view.editor()).toBeUndefined();
    await act(async () => view.frame().press());
    await view.settle(() => expect(view.frame().step).toBe('configure'));
    await view.settle(() => expect(deploysFrom(view)?.props.value).toBeNull());
    expect(homeCanRead(view)).toBeNull();
    expect(view.frame().primary.disabled).toBe(true);
    expect(view.screen.findHostByTestId('project-deployments.platform.place')).toBeNull();

    await act(async () => deploysFrom(view)!.props.onChange({ kind: 'home' }));
    expect(homeCanRead(view)).not.toBeNull();
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => view.frame().press());
    await view.settle(() => expect(view.saved, view.screen.getTextContent()).toHaveBeenCalledWith('home-env', expect.objectContaining({ projectSourceId: 'source-app' })));
    expect(view.created).toHaveLength(1);
    expect(DeploymentHostedEnvironmentCreateInputV1Schema.parse(view.created[0])).toMatchObject({ projectSourceId: 'source-app', controllerMachineId: null,
      intendedPlatform: { pluginId: view.pluginId, localId: 'beta' } });
    expect(view.checks).toEqual([]);
    expect(view.linked).toEqual([]);
    expect(sheet.mock.calls.at(-1)?.[0].props).toMatchObject({ initialTargetKey: `${view.pluginId}/beta`,
      environment: { id: 'home-env', revision: 1, projectSourceId: 'source-app', controllerMachineId: null } });
  } finally {
    await view.dispose();
    sheet.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
  }
});

it('creates nothing for a Team where this device could not link the platform afterwards', async () => {
  const view = await openDraft([], { team: 'manager', custody: 'broker' });
  try {
    await view.settle(() => expect(view.frame().primary.disabled, view.screen.getTextContent()).toBe(false));
    await act(async () => view.frame().press());
    await view.settle(() => expect(deploysFrom(view)).toBeDefined());
    await act(async () => deploysFrom(view)!.props.onChange({ kind: 'home' }));
    await view.settle(() => expect(view.frame().waitingFor).toBe(t('projects.deployments.platformLink.brokerPilot.nativeOnly')));
    expect(view.frame().primary.disabled).toBe(true);
    expect(view.created).toEqual([]);
  } finally { await view.dispose(); }
});

it.each([
  { who: 'a member who does not manage the Project', team: 'member', custody: 'broker' },
  { who: 'a manager on a Home that only keeps tokens itself', team: 'manager', custody: undefined },
] as const)('offers $who of a Team no deploys without a Machine', async ({ team, custody }) => {
  const view = await openDraft(['runtime'], { team, custody });
  try {
    await view.settle(() => expect(view.editor()?.props.environment.controllerMachineId, view.screen.getTextContent()).toBe('runtime'));
    await act(async () => view.frame().press());
    expect(deploysFrom(view)).toBeUndefined();
    expect(homeCanRead(view)).toBeNull();
  } finally { await view.dispose(); }
});
