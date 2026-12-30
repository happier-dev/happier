import type {
  ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import type {
  ScmPullRequestSummary,
} from '@happier-dev/plugin-sdk/scm';
import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { createScmCapabilities, SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import type { HostingProviderRuntimeServices as ScmHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { describe, expect, it, vi } from 'vitest';

import { createGitPullRequestOpenOrReuseOperation } from '../../../scm-git/src/operations/pullRequestOpenOrReuseOperation.js';
import { createAzureDevopsOperationsAdapter } from './azureDevopsAdapter.js';
import { createAzureDevopsCommandRuntime } from '../../testkit/azureDevopsRuntime.js';
import { mapAzurePullRequest } from './mapping.js';

const provider: ScmHostingProviderRef = {
  id: 'happier.scm.forge.azure-devops/azure-devops',
  kind: 'azure-devops',
  displayName: 'Azure DevOps',
  baseUrl: 'https://dev.azure.com/happier-dev',
  nameWithOwner: 'happier-dev/platform/happier',
  urlSafety: {
    allowedSchemes: ['https:'],
    allowedBaseUrls: ['https://dev.azure.com/happier-dev'],
    allowedOrigins: ['https://dev.azure.com'],
  },
};

function createRuntimeServices(stdoutByCommand: Readonly<Record<string, unknown>>): ScmHostingProviderRuntimeServices {
  return createAzureDevopsCommandRuntime((args) => stdoutByCommand[args.join(' ')]);
}

function createAzurePullRequest(overrides?: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    pullRequestId: 42,
    title: 'Add Azure support',
    status: 'active',
    creationDate: '2026-10-01T12:00:00Z',
    isDraft: false,
    sourceRefName: 'refs/heads/feature/azure',
    targetRefName: 'refs/heads/main',
    url: 'https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/42',
    _links: {
      web: {
        href: 'https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/42',
      },
    },
    createdBy: {
      uniqueName: 'dev@example.com',
      displayName: 'Dev User',
      url: 'https://dev.azure.com/happier-dev/_apis/Identities/dev-user',
    },
    repository: {
      name: 'happier',
      webUrl: 'https://dev.azure.com/happier-dev/platform/_git/happier',
      project: {
        name: 'platform',
      },
    },
    lastMergeSourceCommit: {
      commitId: 'source-sha',
    },
    lastMergeTargetCommit: {
      commitId: 'target-sha',
    },
    ...overrides,
  };
}

function getOpenOrReusePullRequest(adapter: ReturnType<typeof createAzureDevopsOperationsAdapter>) {
  const openOrReusePullRequest = (adapter as Partial<Readonly<{
    openOrReusePullRequest(input: Parameters<typeof adapter.createPullRequest>[0]): Promise<Readonly<{
      pullRequest: ScmPullRequestSummary;
      reused: boolean;
    }>>;
  }>>).openOrReusePullRequest;
  expect(openOrReusePullRequest).toBeTypeOf('function');
  return openOrReusePullRequest;
}

describe('Azure DevOps operations adapter', () => {
  it('projects the completed merge commit and never treats an active test merge or source head as published', () => {
    const lastMergeCommit = { commitId: 'a'.repeat(40) };
    expect(mapAzurePullRequest(provider, createAzurePullRequest({ status: 'completed', lastMergeCommit })))
      .toMatchObject({ headSha: 'source-sha', mergeCommitSha: 'a'.repeat(40) });
    expect(mapAzurePullRequest(provider, createAzurePullRequest({ status: 'completed' }))).not.toHaveProperty('mergeCommitSha');
    expect(mapAzurePullRequest(provider, createAzurePullRequest({ status: 'active', lastMergeCommit }))).not.toHaveProperty('mergeCommitSha');
  });
  it.each([
    { status: 'active', state: 'draft' },
    { status: 'completed', state: 'merged' },
    { status: 'abandoned', state: 'closed' },
  ] as const)('retains native $status outcome separately from its draft flag', ({ status, state }) => {
    const mapped = mapAzurePullRequest(provider, createAzurePullRequest({
      status,
      isDraft: true,
      closedDate: '2026-10-02T12:00:00Z',
    }));
    expect(mapped).toMatchObject({ number: 42, state, isDraft: true });
    if (state === 'merged') expect(mapped).toHaveProperty('mergedAtMs', Date.parse('2026-10-02T12:00:00Z'));
    else expect(mapped).not.toHaveProperty('mergedAtMs');
  });
  it('uses native completed close time for merge time while abandoned and invalid times remain distinct', () => {
    const nativeClose = '2026-10-02T12:00:00Z';
    const merged = mapAzurePullRequest(provider, createAzurePullRequest({ status: 'completed', closedDate: nativeClose }));
    expect(merged).toMatchObject({ state: 'merged', closedAtMs: Date.parse(nativeClose), mergedAtMs: Date.parse(nativeClose) });
    const abandoned = mapAzurePullRequest(provider, createAzurePullRequest({ status: 'abandoned', closedDate: nativeClose }));
    expect(abandoned).toMatchObject({ state: 'closed', closedAtMs: Date.parse(nativeClose) });
    expect(abandoned).not.toHaveProperty('mergedAtMs');
    const invalid = mapAzurePullRequest(provider, createAzurePullRequest({ status: 'completed', creationDate: 'invalid', closedDate: 'invalid' }));
    expect(invalid).toMatchObject({ number: 42, state: 'merged' });
    expect(invalid).not.toHaveProperty('createdAtMs');
    expect(invalid).not.toHaveProperty('closedAtMs');
    expect(invalid).not.toHaveProperty('mergedAtMs');
  });
  it.each([
    { state: 'open', nativeStatus: 'active' },
    { state: 'closed', nativeStatus: 'abandoned' },
    { state: 'merged', nativeStatus: 'completed' },
  ] as const)('lists $state Azure pull requests and skips malformed rows', async ({ state, nativeStatus }) => {
    const runtimeServices = createRuntimeServices({
      [`repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status ${nativeStatus} --output json`]: [
        createAzurePullRequest({ status: nativeStatus }),
        { pullRequestId: 99, title: '', sourceRefName: 'refs/heads/bad' },
      ],
    });
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.listPullRequests({
      provider,
      base: 'main',
      head: 'feature/azure',
      state,
      runtimeServices,
    })).resolves.toEqual([
      expect.objectContaining({
        number: 42,
        title: 'Add Azure support',
        baseBranch: 'main',
        headBranch: 'feature/azure',
        headRepositoryNameWithOwner: 'happier-dev/platform/happier',
        state,
        createdAtMs: Date.parse('2026-10-01T12:00:00Z'),
      }),
    ]);
  });

  it('skips Azure pull request rows with incomplete fork source repository metadata', async () => {
    const runtimeServices = createRuntimeServices({
      'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --status active --output json': [
        createAzurePullRequest({
          forkSource: {
            repository: {
              name: 'forked-happier',
            },
          },
        }),
        createAzurePullRequest({ pullRequestId: 43 }),
      ],
    });
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.listPullRequests({
      provider,
      head: 'feature/azure',
      state: 'open',
      runtimeServices,
    })).resolves.toEqual([
      expect.objectContaining({
        number: 43,
        headRepositoryNameWithOwner: 'happier-dev/platform/happier',
        isCrossRepository: false,
      }),
    ]);
  });

  it('maps complete Azure source repository metadata as cross-repository head context', async () => {
    const runtimeServices = createRuntimeServices({
      'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --status active --output json': [
        createAzurePullRequest({
          sourceRepository: {
            name: 'forked-happier',
            project: {
              name: 'external-platform',
            },
          },
        }),
      ],
    });
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.listPullRequests({
      provider,
      head: 'feature/azure',
      state: 'open',
      runtimeServices,
    })).resolves.toEqual([
      expect.objectContaining({
        number: 42,
        headRepositoryNameWithOwner: 'happier-dev/external-platform/forked-happier',
        isCrossRepository: true,
      }),
    ]);
  });

  it('creates a pull request with Azure route coordinates and maps the response', async () => {
    const runtimeServices = createRuntimeServices({
      'repos pr create --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --title Add Azure support --description Body --draft false --output json': createAzurePullRequest(),
    });
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.createPullRequest({
      provider,
      base: 'main',
      head: 'feature/azure',
      title: 'Add Azure support',
      body: 'Body',
      draft: false,
      runtimeServices,
    })).resolves.toMatchObject({
      number: 42,
      baseBranch: 'main',
      headBranch: 'feature/azure',
      headRepositoryNameWithOwner: 'happier-dev/platform/happier',
    });
  });

  it('opens a draft from the Git operation using the Azure adapter', async () => {
    const context = { cwd: '/repo', projectKey: 'machine:/repo',
      detection: { isRepo: true, rootPath: '/repo', mode: '.git' } } as const;
    const adapter = createAzureDevopsOperationsAdapter();
    const operation = createGitPullRequestOpenOrReuseOperation({
      registry: { getPullRequests: () => adapter, buildCompareUrl: () => ({ kind: 'resolved',
        url: `${provider.baseUrl}/platform/_git/happier/branchCompare` }) },
      readSnapshot: async () => ({
        projectKey: context.projectKey, fetchedAt: 0,
        repo: { ...context.detection, backendId: 'git', worktrees: [], remotes: [] },
        capabilities: createScmCapabilities(),
        hostingProvider: { ...provider, remoteName: 'origin' },
        branch: { head: 'feature/azure', upstream: 'origin/feature/azure', ahead: 0, behind: 0, detached: false },
        hasConflicts: false, entries: [], totals: { includedFiles: 0, pendingFiles: 0,
          untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
      }),
      runtimeServices: createRuntimeServices({
        'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status active --output json': [],
        'repos pr create --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --title Add Azure support --description Body --draft true --output json': createAzurePullRequest({ isDraft: true }),
      }),
    });
    await expect(runWithBackendRuntimeServices({ async runCommand(command) {
      expect(command.command).toBe('git');
      return { success: true, exitCode: 0, stderr: '', stdout: command.args[0] === 'rev-parse' ? 'a'.repeat(40) : '' };
    } }, () => operation.openOrReuse({ context, request: { cwd: '/repo', base: 'main',
      title: 'Add Azure support', body: 'Body', draft: true } }))).resolves.toMatchObject({
      success: true, reused: false, pullRequest: { number: 42, state: 'draft' },
    });
  });

  it('rejects unsupported Azure provider coordinates before invoking az', async () => {
    const executeCommand = vi.fn();
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.listPullRequests({
      provider: {
        ...provider,
        baseUrl: 'https://dev.azure.com/happier-dev/extra',
      },
      head: 'feature/azure',
      runtimeServices: {
        executeCommand,
      },
    })).rejects.toMatchObject({
      errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it('reports a host that wired no command runner as a failed command, not an unsupported feature', async () => {
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.listPullRequests({
      provider,
      head: 'feature/azure',
      runtimeServices: {},
    })).rejects.toMatchObject({
      errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    });
  });

  it('reports Azure CLI install remediation when az cannot be resolved on this machine', async () => {
    const adapter = createAzureDevopsOperationsAdapter();
    const executeCommand = vi.fn(async () => {
      throw Object.assign(new Error('System tool is unavailable'), { code: 'plugin_system_tool_unavailable' });
    });

    await expect(adapter.describePublishTargets({
      provider,
      defaultRepositoryName: 'next-repo',
      runtimeServices: { executeCommand },
    })).resolves.toMatchObject({
      auth: {
        state: 'unsupported',
        profileKind: 'provider_cli',
        remediation: {
          kind: 'install_required',
          url: expect.stringContaining('learn.microsoft.com'),
        },
      },
      targets: [
        expect.objectContaining({
          auth: expect.objectContaining({
            state: 'unsupported',
          }),
        }),
      ],
    });
  });

  it('does not offer an az login instruction when the sign-in probe never completed', async () => {
    const adapter = createAzureDevopsOperationsAdapter();
    const executeCommand = vi.fn(async () => ({
      ok: false,
      stdout: '',
      stderr: '',
      exitCode: null,
    }));

    await expect(adapter.describePublishTargets({
      provider,
      defaultRepositoryName: 'next-repo',
      runtimeServices: { executeCommand },
    })).rejects.toMatchObject({
      errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    });
  });

  it('does not offer a publish target when the host wired no command runner', async () => {
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.describePublishTargets({
      provider,
      defaultRepositoryName: 'next-repo',
      runtimeServices: {},
    })).rejects.toMatchObject({
      errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    });
  });

  it('does not read a cut-short az command as a missing repository', async () => {
    const adapter = createAzureDevopsOperationsAdapter();
    const executeCommand = vi.fn(async () => ({
      ok: false,
      stdout: '',
      stderr: 'ERROR: The repository was not found',
      exitCode: null,
    }));

    await expect(adapter.getRepository({
      provider,
      owner: 'happier-dev/platform',
      repositoryName: 'next-repo',
      runtimeServices: { executeCommand },
    })).rejects.toMatchObject({
      errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    });
  });

  it('still reads a completed az command that reported a missing repository as absent', async () => {
    const adapter = createAzureDevopsOperationsAdapter();
    const executeCommand = vi.fn(async () => ({
      ok: false,
      stdout: '',
      stderr: 'ERROR: The repository was not found',
      exitCode: 1,
    }));

    await expect(adapter.getRepository({
      provider,
      owner: 'happier-dev/platform',
      repositoryName: 'next-repo',
      runtimeServices: { executeCommand },
    })).resolves.toBeNull();
  });

  it('describes Azure repository publish targets and creates repositories inside the provider project', async () => {
    const runtimeServices = createRuntimeServices({
      'devops project list --organization https://dev.azure.com/happier-dev --state-filter wellFormed --output json': {
        continuationToken: null,
        value: [{ id: '11111111-1111-4111-8111-111111111111', name: 'platform', state: 'wellFormed', visibility: 'private' }],
      },
      'devops project show --organization https://dev.azure.com/happier-dev --project platform --output json': {
        name: 'platform', visibility: 'private',
      },
      'repos create --organization https://dev.azure.com/happier-dev --project platform --name next-repo --output json': {
        name: 'next-repo',
        project: { name: 'platform', visibility: 'private' },
        webUrl: 'https://dev.azure.com/happier-dev/platform/_git/next-repo',
        remoteUrl: 'https://happier-dev@dev.azure.com/happier-dev/platform/_git/next-repo',
        sshUrl: 'git@ssh.dev.azure.com:v3/happier-dev/platform/next-repo',
        defaultBranch: 'refs/heads/main',
      },
    });
    const adapter = createAzureDevopsOperationsAdapter();

    await expect(adapter.describePublishTargets({
      provider,
      defaultRepositoryName: 'next-repo',
      runtimeServices,
    })).resolves.toMatchObject({
      auth: {
        state: 'authenticated',
        profileKind: 'provider_cli',
      },
      targets: [
        expect.objectContaining({
          owner: 'happier-dev/platform',
          ownerKind: 'org',
          supportedRemoteUrlKinds: ['https', 'ssh'],
        }),
      ],
    });

    await expect(adapter.createRepository({
      provider,
      owner: 'happier-dev/platform',
      ownerKind: 'org',
      repositoryName: 'next-repo',
      visibility: 'private',
      runtimeServices,
    })).resolves.toMatchObject({
      nameWithOwner: 'happier-dev/platform/next-repo',
      webUrl: 'https://dev.azure.com/happier-dev/platform/_git/next-repo',
      cloneUrl: 'https://happier-dev@dev.azure.com/happier-dev/platform/_git/next-repo',
      sshUrl: 'git@ssh.dev.azure.com:v3/happier-dev/platform/next-repo',
      defaultBranch: 'main',
    });
  });

  it('requires fetched duplicate hints to preserve Azure branch-head coordinates', async () => {
    const duplicate = createAzurePullRequest({
      pullRequestId: 7,
      sourceRefName: 'refs/heads/other-branch',
      _links: {
        web: {
          href: 'https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/7',
        },
      },
    });
    const runtimeServices = createRuntimeServices({
      'repos pr show --organization https://dev.azure.com/happier-dev --project platform --repository happier --id 7 --output json': duplicate,
    });
    const adapter = createAzureDevopsOperationsAdapter();

    const fetched = await adapter.getPullRequest({
      provider,
      reference: {
        url: 'https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/7',
      },
      runtimeServices,
    }) as ScmPullRequestSummary;

    expect(fetched.headBranch).toBe('other-branch');
    expect(fetched.headRepositoryNameWithOwner).toBe('happier-dev/platform/happier');
  });

  it.each([false, true])('reuses duplicate pull requests only after Azure branch-head context validation (draft=%s)', async (isDraft) => {
    const wrongHint = createAzurePullRequest({
      pullRequestId: 7,
      sourceRefName: 'refs/heads/other-branch',
    });
    const validExisting = createAzurePullRequest({ pullRequestId: 42, isDraft });
    const runtimeServices = createRuntimeServices({
      'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status active --output json': [],
      'repos pr create --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --title Add Azure support --description Body --draft false --output json': new Error('TF401179: An active pull request already exists: https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/7'),
      'repos pr show --organization https://dev.azure.com/happier-dev --project platform --repository happier --id 7 --output json': wrongHint,
      'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status active --output json#2': [validExisting],
    });
    const executeCommand = runtimeServices.executeCommand as ReturnType<typeof vi.fn>;
    executeCommand.mockImplementation(async ({ args }) => {
      const key = args.join(' ');
      const callCount = executeCommand.mock.calls.filter(([call]) => call.args.join(' ') === key).length;
      const value = (key.endsWith('--status active --output json') && callCount > 1)
        ? [validExisting]
        : ({
          'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status active --output json': [],
          'repos pr create --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --title Add Azure support --description Body --draft false --output json': new Error('TF401179: An active pull request already exists: https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/7'),
          'repos pr show --organization https://dev.azure.com/happier-dev --project platform --repository happier --id 7 --output json': wrongHint,
        } as Readonly<Record<string, unknown>>)[key];
      if (value instanceof Error) {
        return { ok: false, stdout: '', stderr: value.message, exitCode: 1 };
      }
      return { ok: true, stdout: JSON.stringify(value ?? {}), stderr: '', exitCode: 0 };
    });
    const adapter = createAzureDevopsOperationsAdapter();
    const openOrReusePullRequest = getOpenOrReusePullRequest(adapter);
    await expect(openOrReusePullRequest?.({
      provider,
      base: 'main',
      head: 'feature/azure',
      title: 'Add Azure support',
      body: 'Body',
      draft: false,
      runtimeServices,
    })).resolves.toMatchObject({
      reused: true,
      pullRequest: expect.objectContaining({
        number: 42,
        headBranch: 'feature/azure',
      }),
    });
  });

  it('reuses exact duplicate hints without a second Azure list lookup', async () => {
    const hintedExisting = createAzurePullRequest({ pullRequestId: 7 });
    const duplicate = new Error(
      'TF401179: An active pull request already exists: https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/7',
    );
    const listKey = 'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status active --output json';
    const runtimeServices = createRuntimeServices({
      [listKey]: [],
      'repos pr create --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --title Add Azure support --description Body --draft false --output json': duplicate,
      'repos pr show --organization https://dev.azure.com/happier-dev --project platform --repository happier --id 7 --output json': hintedExisting,
    });
    const adapter = createAzureDevopsOperationsAdapter();
    const openOrReusePullRequest = getOpenOrReusePullRequest(adapter);

    await expect(openOrReusePullRequest?.({
      provider,
      base: 'main',
      head: 'feature/azure',
      title: 'Add Azure support',
      body: 'Body',
      draft: false,
      runtimeServices,
    })).resolves.toMatchObject({
      reused: true,
      pullRequest: expect.objectContaining({
        number: 7,
        headBranch: 'feature/azure',
        headRepositoryNameWithOwner: 'happier-dev/platform/happier',
      }),
    });
    const executeCommand = runtimeServices.executeCommand as ReturnType<typeof vi.fn>;
    expect(executeCommand.mock.calls.filter(([call]) => call.args.join(' ') === listKey)).toHaveLength(1);
  });

  it('does not reuse duplicate hints with incomplete cross-repository metadata', async () => {
    const incompleteHint = createAzurePullRequest({
      pullRequestId: 7,
      sourceRepository: {
        name: 'forked-happier',
      },
    });
    const validExisting = createAzurePullRequest({ pullRequestId: 42 });
    const listKey = 'repos pr list --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --status active --output json';
    const createKey = 'repos pr create --organization https://dev.azure.com/happier-dev --project platform --repository happier --source-branch feature/azure --target-branch main --title Add Azure support --description Body --draft false --output json';
    const showKey = 'repos pr show --organization https://dev.azure.com/happier-dev --project platform --repository happier --id 7 --output json';
    const runtimeServices = createRuntimeServices({});
    const executeCommand = runtimeServices.executeCommand as ReturnType<typeof vi.fn>;
    executeCommand.mockImplementation(async ({ args }) => {
      const key = args.join(' ');
      const callCount = executeCommand.mock.calls.filter(([call]) => call.args.join(' ') === key).length;
      const value = key === listKey && callCount > 1
        ? [validExisting]
        : ({
          [listKey]: [],
          [createKey]: new Error('TF401179: An active pull request already exists: https://dev.azure.com/happier-dev/platform/_git/happier/pullrequest/7'),
          [showKey]: incompleteHint,
        } as Readonly<Record<string, unknown>>)[key];
      if (value instanceof Error) {
        return { ok: false, stdout: '', stderr: value.message, exitCode: 1 };
      }
      return { ok: true, stdout: JSON.stringify(value ?? {}), stderr: '', exitCode: 0 };
    });
    const adapter = createAzureDevopsOperationsAdapter();
    const openOrReusePullRequest = getOpenOrReusePullRequest(adapter);

    await expect(openOrReusePullRequest?.({
      provider,
      base: 'main',
      head: 'feature/azure',
      title: 'Add Azure support',
      body: 'Body',
      draft: false,
      runtimeServices,
    })).resolves.toMatchObject({
      reused: true,
      pullRequest: expect.objectContaining({
        number: 42,
        headRepositoryNameWithOwner: 'happier-dev/platform/happier',
      }),
    });
    expect(executeCommand.mock.calls.filter(([call]) => call.args.join(' ') === listKey)).toHaveLength(2);
  });
});
