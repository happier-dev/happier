import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { readDeploymentRefusal } from './deploymentActionOutcome';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { DeployOutcomeBanner } = await import('./DeploymentEnvironmentDetail');

afterEach(standardCleanup);

describe('DeployOutcomeBanner', () => {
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
