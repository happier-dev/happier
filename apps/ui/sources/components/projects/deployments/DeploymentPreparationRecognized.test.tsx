import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(
    {},
  ),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

afterEach(() => standardCleanup());

const { DeploymentPreparationRecognized } =
  await import('./DeploymentPreparationRecognized');
const { t } = await import('@/text');

const SECTION = 'project-deployments.prepare.recognized';
const rowIds = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen
    .findAll(
      (node) =>
        typeof node.props?.testID === 'string' &&
        node.props.testID.startsWith(`${SECTION}.`),
    )
    .map((node) => node.props.testID as string);

describe('What Happier recognized (Prepare)', () => {
  it('names the detected stack by its product names, without label-colon pairs', async () => {
    // The CLI detector's own shape: package names and the engines range, not display names.
    const screen = await renderScreen(
      <DeploymentPreparationRecognized
        read={{
          status: 'ready',
          facts: {
            applications: [
              {
                file: 'package.json',
                framework: 'next',
                runtime: { name: 'node', version: '22' },
                build: null,
                start: null,
                port: 3000,
              },
            ],
            rootFiles: { dockerfile: 'present', compose: 'absent' },
            environmentExample: 'unknown',
            healthPath: '/healthz',
            partial: false,
          },
        }}
      />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('Next.js · Node.js 22');
    expect(text).not.toContain(
      `${t('projects.deployments.preparation.framework')}:`,
    );
    expect(text).not.toContain(
      `${t('projects.deployments.preparation.runtime')}:`,
    );
    expect(text).toContain(
      t('projects.deployments.preparation.listensOn', { port: 3000 }),
    );
  });

  it('names the computer, not the Home, when the checkout\'s computer does not answer', async () => {
    const screen = await renderScreen(
      <DeploymentPreparationRecognized read={{ status: 'failed', code: 'target_unavailable' }} />,
    );
    const text = screen.getTextContent();
    expect(text).toContain(t('errors.machineNotAnswering'));
    expect(text).not.toContain(t('projects.deployments.unavailableTitle'));
  });

  it('collapses a read that recognized nothing it could read into its one explaining line', async () => {
    const screen = await renderScreen(
      <DeploymentPreparationRecognized
        read={{
          status: 'ready',
          facts: {
            applications: [
              {
                file: 'package.json',
                framework: null,
                runtime: null,
                build: null,
                start: null,
                port: null,
              },
            ],
            rootFiles: { dockerfile: 'unknown', compose: 'unknown' },
            environmentExample: 'unknown',
            healthPath: undefined,
            partial: true,
          },
        }}
      />,
    );
    expect(rowIds(screen).filter((id) => !id.includes('.unread'))).toEqual([]);
    const text = screen.getTextContent();
    expect(
      text.split(t('projects.deployments.preparation.recognizedPartial')),
    ).toHaveLength(2);
    expect(text).not.toContain(t('common.unknown'));
  });
});
