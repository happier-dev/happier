import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createDeploymentPrivateRepositoryRefusalV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { readDeploymentActionResult, readDeploymentRefusal, runDeploymentAction } from './deploymentActionOutcome';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeployOutcomeBanner } = await import('./DeploymentEnvironmentDetail');

afterEach(standardCleanup);

describe('DeployOutcomeBanner', () => {
  it('explains that the controller is unshared when a chosen deployer without computer access presses Deploy', async () => {
    onTestFinished(() => homes.reset());
    const accountId = 'chosen-deployer';
    const serverIdentityId = 'srv_deploy_refusal';
    const serverId = await homes.addHome({ name: 'Deployment Home', serverUrl: 'https://deploy-refusal.test',
      serverIdentityId, accountId, currentAccount: true, active: false, accountEncryptionMode: 'plain' });
    await homes.setActionPolicy(serverId, [DEPLOYMENT_DEPLOY_ACTION_ID_V1], 'ui', 'allowed');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const { createDeploymentActions } = await import('./deploymentActions');
    const environment = createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId,
      owner: { kind: 'team', teamId: 'team-a' }, deployerMode: 'chosen', deployerPrincipals: [{ kind: 'account', accountId }],
      capabilities: { role: 'deployer', read: true, deploy: true, editData: false, manage: false,
        manageBindings: false, manageTargets: false, delete: false } });
    const machineReadPath = '/v1/machines/read-batch';
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, {
      body: { ok: true, environment, targetLinks: [] },
    });
    homes.answer(serverId, `POST ${machineReadPath}`, { select: async input => ({
      body: await createMachineReadBatchResponseFixture(input, () => null).json(),
    }) });

    const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
    const outcome = await runDeploymentAction(() => actions.deploy({ environmentId: environment.id,
      targetLinkId: 'target-link' }), DEPLOYMENT_DEPLOY_ACTION_ID_V1);
    expect(outcome).toMatchObject({ kind: 'refused', code: 'access_denied' });
    expect(homes.requestsFor(machineReadPath)).toHaveLength(1);
    const screen = await renderScreen(<DeployOutcomeBanner machine="another-server" controllerMachine={null}
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
    expect(screen.getTextContent()).toContain(t('projects.deployments.overviewStatus.computerNotShared', { machine: null }));
  });

  it('tells a Team member once who can deploy a private repository the computer cannot read for them', async () => {
    const outcome = readDeploymentActionResult(createDeploymentPrivateRepositoryRefusalV1());
    const screen = await renderScreen(<DeployOutcomeBanner machine="prod-box"
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
    expect(screen.getTextContent().split(t('deploymentRecovery.remedy.repository_private_needs_owner'))).toHaveLength(2);
  });

  it('tells a Team member whom to ask when only the key’s owner can deploy, without a button that cannot help them', async () => {
    const outcome = readDeploymentActionResult({ ok: false, error: 'broker_credential_owner_required', effectAttempted: false });
    const openRecovery = vi.fn();
    const screen = await renderScreen(<DeployOutcomeBanner machine={null}
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery }} />);
    const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
    expect(screen.getTextContent().split(t('deploymentRecovery.remedy.broker_credential_owner_required'))).toHaveLength(2);
    expect(screen.findByType(AttentionBanner).props.action).toBeUndefined();
  });

  it('uses the shared unreachable Home message when Deploy is refused before touching the Environment', async () => {
    const refusal = { ok: false, error: 'server_unreachable' } as const;
    const outcome = readDeploymentActionResult(refusal);
    const screen = await renderScreen(<DeployOutcomeBanner machine="prod-box"
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
    expect(screen.getTextContent()).toContain(t('projects.deployments.deployFailedTitle'));
    expect(screen.getTextContent()).toContain(t('settingsPlugins.targetSelection.unreachableThisHome'));
  });

  it.each([
    { what: 'the computer refuses', phase: 'rpc.admission.machine', controllerMachine: 'fathom-1', says: 'named' },
    { what: 'the computer refuses and has no name here', phase: 'rpc.admission.machine', controllerMachine: null, says: 'unnamed' },
    { what: 'something else refuses', phase: 'deployment.effect.admission', controllerMachine: 'fathom-1', says: 'accessChanged' },
  ] as const)('says that a computer isn’t shared with the deployer only when the computer refused: $what', async ({ phase, controllerMachine, says }) => {
    // What the Home answers a deployer who has no access to the computer.
    const outcome = readDeploymentActionResult({ ok: false, error: 'access_denied', effectAttempted: false,
      failureCause: { phase, errorClass: 'Error', errorCode: 'access_denied', httpStatus: 403 } });
    const screen = await renderScreen(<DeployOutcomeBanner machine="another-server" controllerMachine={controllerMachine}
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
    const text = screen.getTextContent();
    const sentences = {
      named: t('projects.deployments.overviewStatus.computerNotShared', { machine: 'fathom-1' }),
      unnamed: t('projects.deployments.overviewStatus.computerNotShared', { machine: null }),
      accessChanged: t('approvals.accessChanged'),
    };
    expect(Object.entries(sentences).filter(([, sentence]) => text.includes(sentence)).map(([key]) => key)).toEqual([says]);
  });

  it.each(['deploy', 'rollback', 'promote'] as const)('says that the person may no longer deploy here when a %s is refused for that', async copy => {
    const outcome = readDeploymentActionResult({ ok: false, error: 'credential_scope_denied', effectAttempted: false });
    const screen = await renderScreen(<DeployOutcomeBanner machine={null} copy={copy}
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
    const text = screen.getTextContent();
    expect(text).toContain('Ask its owner for deployment access.');
    expect(text).toContain('View permissions');
    expect(text).not.toContain('connected account');
  });

  it('keeps naming the connected account when a domain change is refused with the same code', async () => {
    const outcome = readDeploymentActionResult({ ok: false, error: 'credential_scope_denied', effectAttempted: false });
    const screen = await renderScreen(<DeployOutcomeBanner machine={null} copy="domain"
      controller={{ outcome, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
    expect(screen.getTextContent()).toContain('Choose an account with the required access.');
  });

  it('says that a rollback started, not a deploy', async () => {
    const started = { outcome: { kind: 'started' as const }, pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() };
    const rollback = await renderScreen(<DeployOutcomeBanner machine={null} copy="rollback" controller={started as never} />);
    expect(rollback.getTextContent()).toContain('Rollback started');
    expect(rollback.getTextContent()).not.toContain('Deploy started');
    await rollback.unmount();
    const deploy = await renderScreen(<DeployOutcomeBanner machine={null} controller={started as never} />);
    expect(deploy.getTextContent()).toContain(t('projects.deployments.deployStartedTitle'));
  });

  it('limits deploy build-image unavailable copy to deploy refusals and preserves rollback and promote copy', async () => {
    const bareUnsupported = {
      outcome: { kind: 'refused' as const, reason: 'unsupported' as const, code: 'image_build_unsupported' },
      pending: false,
      openReview: null,
      async retry() {},
      openRecovery: vi.fn(),
    };

    for (const copy of ['rollback', 'promote'] as const) {
      const screen = await renderScreen(
        <DeployOutcomeBanner machine="prod-box" copy={copy} controller={bareUnsupported} />,
      );
      const text = screen.getTextContent();
      expect(text).not.toContain(t('projects.deployments.deployUnavailableTitle'));
      expect(text).not.toContain('can’t build them yet');
      expect(text).toContain(
        copy === 'rollback'
          ? t('projects.deployments.rollbackFailedTitle')
          : t('projects.deployments.promotion.refused'),
      );
      await screen.unmount();
    }

    for (const copy of ['deploy', undefined] as const) {
      const screen = await renderScreen(
        <DeployOutcomeBanner machine="prod-box" copy={copy} controller={bareUnsupported} />,
      );
      const text = screen.getTextContent();
      expect(text).toContain(t('projects.deployments.deployUnavailableTitle'));
      expect(text).toContain('can’t build them yet');
      await screen.unmount();
    }
  });

  it('says that the backup failed and which service was not running, never that a setting or a deployment did', async () => {
    const refused = (code: string, details: object) => ({ outcome: { ...readDeploymentRefusal(code),
      failure: { ok: false as const, errorCode: code, error: code, details } },
    pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() });
    for (const [copy, action] of [['backupRun', 'databaseHistoryBackup'], ['backupVerify', 'databaseHistoryVerify'], ['backupPrune', 'databaseHistoryPrune']] as const) {
      for (const [code, details] of [['backup_source_not_running', { step: 'source', code: 'backup_source_not_running', missingServices: ['database-2'] }],
        ['backup_failed', { step: 'backupStdin', code: 'backup_failed', failureCause: { phase: 'deployment.backup.native', errorCode: 'native_failed' } }]] as const) {
        const screen = await renderScreen(<DeployOutcomeBanner machine="prod-box" copy={copy} controller={refused(code, details)} />);
        const text = screen.getTextContent();
        expect(text).toContain(t('projects.deployments.databaseHistoryFailed', { action: t(`projects.deployments.${action}`) }));
        expect(text).not.toContain(t('projects.deployments.settingChangeFailedTitle'));
        expect(text).not.toContain(t('projects.deployments.refusedBeforeLogs'));
        if (code === 'backup_source_not_running') expect(text).toContain('database-2');
        await screen.unmount();
      }
    }
  });

  it('names the operation that keeps a backup, a check or a removal waiting', async () => {
    for (const copy of ['backupRun', 'backupVerify', 'backupPrune'] as const) {
      const failure = { ok: false as const, errorCode: 'effect_in_progress', error: 'effect_in_progress',
        details: { step: 'native', code: 'effect_in_progress', blockingOperationKind: 'deployments.backups.restore' } };
      const screen = await renderScreen(<DeployOutcomeBanner machine="prod-box" copy={copy} controller={{
        outcome: { ...readDeploymentRefusal('effect_in_progress'), failure },
        pending: false, openReview: null, async retry() {}, openRecovery: vi.fn() }} />);
      expect(screen.getTextContent()).toMatch(/restore.* is running\. Try again when it finishes\./i);
      await screen.unmount();
    }
  });
});
