import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { projectDeploymentCheckoutDestinationOccupiedV1, readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { Modal } from '@/modal';
import { readProjectOpenRouteDraft } from '../activation/projectOpenRoute.mjs';
import { DeploymentPartialProgress } from './DeploymentPartialProgress';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

afterEach(() => {
  vi.restoreAllMocks();
  standardCleanup();
});

it('opens the existing clone review for the exact checkout refused during the first deploy', async () => {
  const project = {
    serverId: 'home', machineId: 'build-machine', ref: 'trunk',
    source: { kind: 'source', id: 'app-source', revision: 3, selector: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/app', cloneUrl: 'https://github.com/owner/app.git' }, protocol: 'https',
    } },
    materialization: { kind: 'clone', destinationParentPath: '/home/me/src', destinationDirectoryName: 'app' },
  } satisfies OpenProjectInputV1;
  const refusal = { kind: 'refused', code: 'destination_exists', effectAttempted: false } as const;
  const details = projectDeploymentCheckoutDestinationOccupiedV1(project, refusal);
  expect(readDeploymentRefusalRecoveryV1(refusal.code, details)?.nextAction.openProject).toEqual(project);
  const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'project-open');
  const screen = await renderScreen(<DeploymentPartialProgress testID="first-deploy"
    progress={{ kind: 'partial', phase: 'deploy', environmentId: 'saved-app', savedSecrets: [], errorCode: refusal.code }}
    failure={{ errorCode: refusal.code, error: refusal.code, effectAttempted: false, details }} />);
  await screen.pressByTestIdAsync('first-deploy.failed.action');
  expect(show).toHaveBeenCalledTimes(1);
  const routeParams = show.mock.calls[0]?.[0].props?.routeParams;
  expect(routeParams).toBeDefined();
  expect(readProjectOpenRouteDraft(routeParams)).toMatchObject({
    ...project, materialization: { kind: 'clone', destinationParentPath: '', destinationDirectoryName: '' },
  });
});

it('says a deploy the person canceled quietly, by the Environment\'s name, never as a failure or a raw id', async () => {
  const { t } = await import('@/text');
  const screen = await renderScreen(<DeploymentPartialProgress testID="first-deploy" environmentTitle="Production"
    progress={{ kind: 'partial', phase: 'deploy', environmentId: 'cmx45i4bd008e2pm23rsj49r1', savedSecrets: [], errorCode: 'approval_canceled' }}
    failure={{ errorCode: 'approval_canceled', error: 'approval_canceled' }} />);
  expect(screen.findByTestId('first-deploy.failed')).toBeNull();
  expect(screen.findByTestId('first-deploy.canceled')).not.toBeNull();
  const text = screen.getTextContent();
  expect(text).not.toContain('cmx45i4bd008e2pm23rsj49r1');
  expect(text).not.toContain(t('projects.deployments.deployFailedTitle'));
  expect(text).not.toContain(t('projects.deployments.partialProgressBody'));
  expect(text).toContain('Production');
});

it('names what a refused deploy already made by its name, not its id', async () => {
  const screen = await renderScreen(<DeploymentPartialProgress testID="first-deploy" environmentTitle="Production"
    progress={{ kind: 'partial', phase: 'deploy', environmentId: 'cmx45i4bd008e2pm23rsj49r1', savedSecrets: [], errorCode: 'image_pull_failed' }}
    failure={{ errorCode: 'image_pull_failed', error: 'image_pull_failed' }} />);
  expect(screen.findByTestId('first-deploy.failed')).not.toBeNull();
  expect(screen.getTextContent()).not.toContain('cmx45i4bd008e2pm23rsj49r1');
  expect(screen.getTextContent()).toContain('Production');
});
