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

it('in a sheet whose title names the stop, the line gives the reason and what is saved, not the stop again (R6-LIVE N2)', async () => {
  const { t } = await import('@/text');
  const failure = { errorCode: 'deployment_docker_daemon_unavailable', error: 'deployment_docker_daemon_unavailable' };
  const screen = await renderScreen(<DeploymentPartialProgress testID="first-deploy" environmentTitle="Production" framedInModal
    progress={{ kind: 'partial', phase: 'deploy', environmentId: 'saved-app', savedSecrets: [], errorCode: failure.errorCode }} failure={failure} />);
  const text = screen.getTextContent();
  expect(text).toContain(readDeploymentRefusalRecoveryV1(failure.errorCode)!.remedy);
  expect(text).toContain(t('projects.deployments.deployEnvironmentSaved', { name: 'Production' }));
  expect(text).not.toContain(t('projects.deployments.deployFailedTitle'));
});

it('renders the f-e12 partial platform sheet with title, lead, strip, danger log, three facts, and footer actions (Fix 9)', async () => {
  const onClose = vi.fn();
  const onOpenEnvironment = vi.fn();
  const screen = await renderScreen(
    <DeploymentPartialProgress
      testID="partial-sheet"
      appName="storefront"
      environmentTitle="Production"
      platformTitle="Vercel"
      progress={{ kind: 'partial', phase: 'deploy', environmentId: 'env-1', savedSecrets: [], errorCode: 'build_failed' }}
      failure={{ errorCode: 'build_failed', error: 'build_failed' }}
      steps={[
        { id: 'push', label: 'Push', state: 'succeeded', durationMs: 4_000 },
        { id: 'build', label: 'Build on Vercel', state: 'failed', durationMs: 62_000 },
        { id: 'promote', label: 'Promote', state: 'pending' },
        { id: 'route', label: 'Route', state: 'pending' },
      ]}
      logLines={[
        'Running build command',
        'error TS2345: Type mismatch in src/app.tsx',
      ]}
      onClose={onClose}
      onOpenEnvironment={onOpenEnvironment}
    />,
  );
  const text = screen.getTextContent();
  expect(text).toContain('Couldn’t deploy storefront');
  expect(text).toContain('Vercel created the project, but its first build failed. storefront is saved.');
  expect(screen.findByTestId('partial-sheet.steps')).not.toBeNull();
  expect(screen.findByTestId('partial-sheet.log')).not.toBeNull();
  expect(screen.findByTestId('partial-sheet.log.error.2')).not.toBeNull();
  expect(text).toContain('Created on Vercel');
  expect(text).toContain('Saved in Happier');
  expect(text).toContain('Stays until');
  expect(text).toContain('Fix the build, then Deploy again on the environment');
  await screen.pressByTestIdAsync('partial-sheet.close');
  expect(onClose).toHaveBeenCalledTimes(1);
  await screen.pressByTestIdAsync('partial-sheet.openEnvironment');
  expect(onOpenEnvironment).toHaveBeenCalledTimes(1);
});

it('omits duplicate inner header and footer when framedInModal is true and tints timestamped error lines', async () => {
  const screen = await renderScreen(
    <DeploymentPartialProgress
      testID="partial-framed"
      framedInModal
      appName="storefront"
      environmentTitle="Production"
      platformTitle="Vercel"
      progress={{ kind: 'partial', phase: 'deploy', environmentId: 'env-1', savedSecrets: [], errorCode: 'build_failed' }}
      failure={{ errorCode: 'build_failed', error: 'build_failed' }}
      steps={[
        { id: 'push', label: 'Push', state: 'succeeded', durationMs: 4_000 },
        { id: 'build', label: 'Build on Vercel', state: 'failed', durationMs: 41_000 },
      ]}
      logLines={[
        '10:09:30 Type error: Property "sku" does not exist on type "CartItem".',
        '10:09:30   at app/cart/page.tsx:42:18',
        '10:09:31 Error: Command "next build" exited with 1',
      ]}
      logLineStart={31}
      onClose={vi.fn()}
      onOpenEnvironment={vi.fn()}
    />,
  );
  expect(screen.findByTestId('partial-framed.title')).toBeNull();
  expect(screen.findByTestId('partial-framed.footer')).toBeNull();
  expect(screen.findByTestId('partial-framed.log.error.1')).not.toBeNull();
  expect(screen.findByTestId('partial-framed.log.error.2')).not.toBeNull();
  expect(screen.findByTestId('partial-framed.log.error.3')).not.toBeNull();
  expect(screen.getTextContent()).toContain('31');
  expect(screen.getTextContent()).toContain('33');
});
