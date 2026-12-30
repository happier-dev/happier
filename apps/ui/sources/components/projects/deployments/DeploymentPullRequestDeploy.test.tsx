import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeploymentReadControllerV1, type DeploymentReadTransportV1 } from '@happier-dev/deployments';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

const router = vi.hoisted(() => ({ push: vi.fn() }));
// The Machine's SCM read is the RPC transport boundary; its typed failure is what the section answers.
const scm = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router }).module;
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>()),
  machineRpcWithServerScope: scm.get,
}));

afterEach(() => {
  standardCleanup();
  router.push.mockReset();
  scm.get.mockReset();
});

const { DeploymentPullRequestDeploy } =
  await import('./DeploymentPullRequestDeploy');
const { GITHUB_CONNECTED_SERVICE_ROUTE } =
  await import('@/sync/domains/connectedServices/githubConnectedServiceRoute');

type PullRequestDeployProps = React.ComponentProps<typeof DeploymentPullRequestDeploy>;

function render(kind: 'github' | 'gitlab', hostedPreview?: PullRequestDeployProps['hostedPreview'], overrides?: Partial<PullRequestDeployProps>) {
  return renderScreen(
    <DeploymentPullRequestDeploy
      workspaceRef={
        {
          id: 'ws-1',
          serverId: 'home-a',
          machineId: 'machine-1',
          rootPath: '/srv/app',
          repositoryIdentity: {
            kind,
            deployment: `https://${kind}.com`,
            repository: 'acme/app',
          },
        } as never
      }
      projectSourceId="source-1"
      sourceRevision={1}
      compose={undefined}
      serverId="home-a"
      accountId="account-1"
      disabled={false}
      checkoutLedByVersion={false}
      onDeploy={async () => {}}
      hostedPreview={hostedPreview}
      {...overrides}
    />,
  );
}

it('deploys the read pull-request head with the saved Railpack build', async () => {
  const headSha = 'b'.repeat(40);
  scm.get.mockResolvedValue({ success: true, pullRequest: {
    provider: { kind: 'github', id: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    title: 'Update web', number: 87, state: 'open', url: 'https://github.com/acme/app/pull/87', headSha,
  } });
  const railpack = { root: 'apps/web', port: 4321 };
  const onDeploy = vi.fn(async () => {});
  const screen = await render('github', undefined, { railpack, onDeploy });
  await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '87'); });
  await screen.pressByTestIdAsync('project-deployments.pr.load');
  await screen.pressByTestIdAsync('project-deployments.pr.deploy');
  expect(onDeploy).toHaveBeenCalledExactlyOnceWith({
    kind: 'repository', projectSourceId: 'source-1', sourceRevision: 1, sha: headSha, pullRequestHead: { number: 87 },
    railpack, compose: { path: '.happier/railpack.compose.json', profiles: [], services: ['web'], primaryService: 'web' },
  });
});

describe('Deploy a pull request head without a GitHub connection (COR4B ui-61)', () => {
  it('says that connecting GitHub is the fix and opens it, instead of a retry that cannot succeed', async () => {
    scm.get.mockResolvedValue({
      success: false,
      errorCode: 'REMOTE_AUTH_REQUIRED',
      error: 'GitHub pull request authentication is required',
    });
    const screen = await render('github');
    await act(async () => {
      screen.changeTextByTestId('project-deployments.pr.number', '109');
    });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    expect(scm.get).toHaveBeenCalledWith(expect.objectContaining({
      method: RPC_METHODS.SCM_PULL_REQUEST_GET,
      machineId: 'machine-1',
      serverId: 'home-a',
      accountId: 'account-1',
      payload: expect.objectContaining({ cwd: '/srv/app', prReference: { number: 109 } }),
    }));
    expect(
      screen.findByTestId('project-deployments.pr.connect'),
    ).not.toBeNull();
    await screen.pressByTestIdAsync('project-deployments.pr.connect.action');
    expect(router.push).toHaveBeenCalledWith(GITHUB_CONNECTED_SERVICE_ROUTE);
  });

  it('offers no GitHub connection for another forge', async () => {
    scm.get.mockResolvedValue({
      success: false,
      errorCode: 'REMOTE_AUTH_REQUIRED',
      error: 'GitLab authentication is required',
    });
    const screen = await render('gitlab');
    await act(async () => {
      screen.changeTextByTestId('project-deployments.pr.number', '109');
    });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    expect(screen.findByTestId('project-deployments.pr.connect')).toBeNull();
    expect(
      screen.findByTestId('project-deployments.pr.unavailable'),
    ).not.toBeNull();
  });
});

it.each(['matched', 'needs_git_access'] as const)('opens the exact SCM head preview and carries %s from the linked target', async kind => {
  const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/app' };
  const headSha = 'a'.repeat(40);
  scm.get.mockResolvedValue({ success: true, pullRequest: {
    provider: { kind: 'github', id: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, title: 'Current pull request', number: 109, providerNativeId: '9134',
    state: 'open', url: 'https://github.com/acme/app/pull/109', baseBranch: 'main', headBranch: 'feature/current', headSha,
  } });
  const result = kind === 'matched' ? { v: 1 as const, kind: 'batch' as const, results: [{ key: '9134',
    result: { v: 1 as const, kind: 'matched' as const, providerDeploymentId: 'review', url: 'https://preview.example.test' } }] }
    : { v: 1 as const, kind };
  const listEnvironments = vi.fn<DeploymentReadTransportV1['listEnvironments']>().mockResolvedValue({
    ok: true, value: { items: [], nextCursor: null,
      nativePreviews: [{ environmentId: 'env-1', targetLinkId: 'vercel-1', result }] },
  });
  const controller = createDeploymentReadControllerV1({
    scope: { serverId: 'home-a', accountId: 'account-1', projectSourceId: 'source-1' },
    transport: { listEnvironments: listEnvironments as DeploymentReadTransportV1['listEnvironments'] } as DeploymentReadTransportV1,
  });
  const onCheckGitAccess = vi.fn();
  try {
    const screen = await render('github', { environmentId: 'env-1', targetLinkId: 'vercel-1', repository,
      controller, demand: { mounted: true, visible: true, focused: true }, platformName: 'Vercel', onCheckGitAccess });
    await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '109'); });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    await vi.waitFor(() => {
      expect(screen.findByTestId(kind === 'matched' ? 'project-deployments.pr.hosted' : 'project-deployments.pr.hosted.gitAccess')).not.toBeNull();
    });
    expect(screen.findByTestId('project-deployments.pr.head')).not.toBeNull();
    expect(listEnvironments).toHaveBeenCalledTimes(1);
    expect(listEnvironments.mock.calls[0]?.[1]).toMatchObject({
      previewRepository: repository, previewPullRequestIds: ['9134'], findPreview: { environmentId: 'env-1',
        pullRequests: [{ key: '9134', pullRequestNumber: 109, headBranch: 'feature/current', headSha }] },
    });
    if (kind === 'needs_git_access') {
      await screen.pressByTestIdAsync('project-deployments.pr.hosted.gitAccess.check');
      expect(onCheckGitAccess).toHaveBeenCalledOnce();
    }
  } finally { controller.retire(); }
});
