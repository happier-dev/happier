import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentStateV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { act, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { createDeploymentActions } = await import('./deploymentActions');
const { t } = await import('@/text');

const OBSERVE = '/v1/actions/deployments.receipts.observe';
const NOTICE = 'project-deployments.receipt.notice.outcome_unknown';
const CHECK = `${NOTICE}.action`;
const ACCOUNT = 'account-owner';

afterEach(async () => {
  await standardCleanup();
  await homes.reset();
});

type Answer = Readonly<{ receipt: DeploymentStateV1; platform: DeploymentStateV1 }> | Readonly<{ refused: string; details?: unknown }>;

/** The receipt page over one Home whose controller answers each check in turn and records it on the receipt. */
async function openUnknownReceipt(target: 'platform' | 'ownServer', answers: readonly Answer[]) {
  const homeId = `srv_${'a'.repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://check-status.test', serverIdentityId: homeId,
    accountId: ACCOUNT, currentAccount: true });
  const scope = { serverId, accountId: ACCOUNT };
  const header = createDeploymentEnvironmentHeaderV1({ serverId, controllerMachineId: 'deployer' });
  const base = createDeploymentReceiptDetailV1();
  const plugin = { pluginId: 'acme.alpha', localId: 'deploy' };
  const link = {
    credentialPrincipal: { kind: 'account' as const, accountId: ACCOUNT, purpose: { consumer: plugin, purpose: 'deploy' },
      target: { kind: 'account' as const, account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
    providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
    providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } },
  };
  const [runtime] = createDeploymentEnvironmentDetailV1().targetLinks;
  const environment = createDeploymentEnvironmentDetailV1({ environment: header, ...(target === 'platform' ? { targetLinks: [{
    targetLink: { ...runtime!.targetLink, targetKind: 'acme', machines: [], members: [], source: { kind: 'plugin' as const, contribution: plugin } },
    content: link,
  }] } : {}) });
  const receiptAt = (state: DeploymentStateV1, platform: DeploymentStateV1, revision: number) => createDeploymentReceiptDetailV1({
    deployment: { ...base.deployment, environmentId: header.id, state, revision },
    content: target === 'ownServer' ? base.content : DeploymentPlatformContentV1Schema.parse({
      sourceIntent: base.content.sourceIntent, sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [],
      platform: { ...link, targetLinkRevision: 1, observation: { v: 1, state: platform, observedAtMs: revision, providerDeploymentId: 'provider-deployment' } },
      ...(state === 'failed' ? { failure: { phase: 'observe', code: 'deployment_failed' } } : {}),
    }),
  });
  let revision = 1;
  // Before anybody checks, the last thing recorded is that the platform was building.
  let receipt = receiptAt('outcome_unknown', 'running', revision);
  const controller = createDeploymentReadControllerV1({ scope, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: environment }),
    listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
    readReceipt: async () => ({ ok: true, value: receipt }),
  } });
  homes.answer(serverId, `GET /v1/deployments/environments/${header.id}`, { body: {
    ok: true, environment: header, targetLinks: environment.targetLinks.map(item => item.targetLink),
  } });
  await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'deployer', active: false, activeAt: 1,
    metadata: { ...createMachineMetadataFixture(), displayName: 'Build box' } })]);
  const pending = [...answers];
  let hold: Promise<void> | null = null;
  await answerExternalActionAccountForHome(homes, serverId, { machineId: header.controllerMachineId!, actionId: 'deployments.receipts.observe', tokenEpoch: 0,
    failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
    async execute(input) {
      expect(input).toEqual({ serverId: homeId, environmentId: header.id, deploymentId: receipt.deployment.id });
      const answer = pending.shift();
      if (!answer) throw new Error('The platform was read more often than the person pressed');
      await hold;
      if ('refused' in answer) return { ok: false, error: answer.refused, errorCode: answer.refused, details: answer.details, effectAttempted: false };
      receipt = receiptAt(answer.receipt, answer.platform, revision += 1);
      return { ok: true, environmentId: header.id, revision: header.revision, deploymentId: receipt.deployment.id,
        deploymentRevision: revision, state: answer.receipt };
    } });
  const actions = createDeploymentActions({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }, header.projectSourceId);
  const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={header.id}
    deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
    accountId={ACCOUNT} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={actions.deploy}
    observeReceipt={actions.observeReceipt} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {}, openRecovery() {} }} onOpenReceipt={() => {}} />);
  const settled = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  await settled(() => expect(screen.findByTestId(NOTICE)).not.toBeNull());
  return { screen, settled, controller,
    checks: () => homes.requestsFor(OBSERVE).length,
    deploys: () => homes.requestsFor('/v1/actions/deployments.deploy').length,
    holdAnswers: () => { let release = () => {}; hold = new Promise(resolve => { release = resolve; }); return () => { hold = null; release(); }; } };
}

it('asks the platform once per press and shows each answer on the same receipt until the deploy has ended', async () => {
  const page = await openUnknownReceipt('platform', [
    { receipt: 'outcome_unknown', platform: 'running' }, { receipt: 'outcome_unknown', platform: 'outcome_unknown' },
    { refused: 'outcome_unknown' }, { receipt: 'succeeded', platform: 'succeeded' },
  ]);
  const { screen, settled } = page;
  try {
    // Opening reads the recorded receipt only, and never presents its old observation as a fresh answer.
    expect(page.checks()).toBe(0);
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.receipt.checkStillRunning'));
    const release = page.holdAnswers();
    await screen.pressByTestIdAsync(CHECK);
    await settled(() => expect(screen.findByTestId(CHECK)?.props.accessibilityState.busy).toBe(true));
    release();
    await settled(() => expect(screen.getTextContent()).toContain(t('projects.deployments.receipt.checkStillRunning')));
    for (const checks of [2, 3]) {
      await settled(() => expect(screen.findByTestId(CHECK)?.props.accessibilityState.busy).toBe(false));
      await screen.pressByTestIdAsync(CHECK);
      await settled(() => expect(page.checks()).toBe(checks));
      await settled(() => expect(screen.getTextContent()).toContain(t('projects.deployments.receipt.checkStillUnknown')));
    }
    await settled(() => expect(screen.findByTestId(CHECK)?.props.accessibilityState.busy).toBe(false));
    await screen.pressByTestIdAsync(CHECK);
    await settled(() => {
      expect(screen.findByTestId('project-deployments.receipt.outcome.succeeded')).not.toBeNull();
      expect(screen.findByTestId(NOTICE)).toBeNull();
    });
    expect(page.checks()).toBe(4);
    expect(page.deploys()).toBe(0);
  } finally { page.controller.retire(); }
});

it('shows the failure the platform reported', async () => {
  const page = await openUnknownReceipt('platform', [{ receipt: 'failed', platform: 'failed' }]);
  try {
    await page.screen.pressByTestIdAsync(CHECK);
    await page.settled(() => {
      expect(page.screen.findByTestId('project-deployments.receipt.outcome.failed')).not.toBeNull();
      expect(page.screen.findByTestId(NOTICE)).toBeNull();
    });
    expect(page.checks()).toBe(1);
    expect(page.deploys()).toBe(0);
  } finally { page.controller.retire(); }
});

it('says which computer is off, keeps the unknown outcome and lets the person check again', async () => {
  const page = await openUnknownReceipt('platform', [
    { refused: 'target_unavailable', details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine', machineId: 'deployer' } },
    { receipt: 'succeeded', platform: 'succeeded' },
  ]);
  const { screen, settled } = page;
  try {
    await screen.pressByTestIdAsync(CHECK);
    await settled(() => expect(screen.getTextContent()).toContain(t('projects.deployments.services.backupUnchecked')));
    expect(screen.getTextContent()).toContain('Build box');
    // The computer has to come back; the deployment's targets can't change that.
    expect(screen.findAll(node => String(node.props.testID ?? '').startsWith('project-deployments.outcome.refused.')
      && String(node.props.testID).endsWith('.action'))).toHaveLength(0);
    expect(screen.findByTestId(NOTICE)).not.toBeNull();
    await screen.pressByTestIdAsync(CHECK);
    await settled(() => expect(screen.findByTestId('project-deployments.receipt.outcome.succeeded')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.services.backupUnchecked'));
    expect(page.checks()).toBe(2);
  } finally { page.controller.retire(); }
});

it('keeps Check status on the unknown receipt when the Home refuses the read with a conflict', async () => {
  const page = await openUnknownReceipt('platform', [{ refused: 'deployment_conflict' }]);
  const { screen, settled } = page;
  const refusal = 'project-deployments.outcome.refused.other';
  try {
    await screen.pressByTestIdAsync(CHECK);
    await settled(() => expect(screen.findByTestId(refusal)).not.toBeNull());
    expect(screen.findByTestId(`${refusal}.action`)).toBeNull();
    expect(screen.findByTestId(CHECK)).not.toBeNull();
    await screen.pressByTestIdAsync(`${refusal}.details`);
    expect(screen.getTextContent()).toContain('deployment_conflict');
    expect(page.checks()).toBe(1);
    expect(page.deploys()).toBe(0);
  } finally { page.controller.retire(); }
});

it('keeps Open Services for the person\'s own server', async () => {
  const page = await openUnknownReceipt('ownServer', []);
  try {
    expect(page.screen.getTextContent()).toContain(t('projects.deployments.openMachineServices'));
    expect(page.screen.getTextContent()).not.toContain(t('projects.deployments.receipt.checkStatus'));
  } finally { page.controller.retire(); }
});
