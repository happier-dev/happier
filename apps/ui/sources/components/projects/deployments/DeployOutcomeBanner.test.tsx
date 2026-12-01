import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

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
});
