import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import {
  ScmReviewWorkspaceMaterializePreparedResponseSchema,
  type ScmReviewWorkspaceMaterializePreparedRequest,
  type ScmReviewWorkspaceMaterializePreparedResponse,
} from '@happier-dev/protocol/scm/reviewWorkspace';
import { TriagePrepareReviewWorkspaceInputV1Schema, TriageVerifyReviewWorkspaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { runWithScmAccountScope } from '@/scm/accountScope';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import pullRequestSelf from '../../../../../packages/plugins/scm-bitbucket/src/triage/fixtures/pullRequestSelf.json';
import { encodeBitbucketConfiguration } from '../../../../../packages/plugins/scm-bitbucket/src/triage/instance.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-bitbucket/src/triage/source/descriptor.js';
import { prepareBitbucketReviewWorkspace, verifyBitbucketReviewWorkspace } from '../../../../../packages/plugins/scm-bitbucket/src/triage/source/prepareReviewWorkspace.js';
import { accountRef, createConnectedAccountsStub, createHttpStub, createRuntime } from '../../../../../packages/plugins/scm-bitbucket/src/triage/source/testSupport.js';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { executeScmActionOperation } from './executeScmActionOperation';

const runGit = promisify(execFile);

function preparationInput(rootPath: string, baseSha: string, headSha: string, nativeRevision: string) {
  const workspaceUuid = '{4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44}';
  const encoded = encodeBitbucketConfiguration({ v: 1, workspaceUuid });
  if (!encoded.ok) throw new Error('Bitbucket fixture configuration could not be encoded');
  const source = { pluginId: 'happier.scm.forge.bitbucket', localId: 'bitbucket-forge' };
  return TriagePrepareReviewWorkspaceInputV1Schema.parse({
    v: 1,
    instance: {
      v: 1,
      instance: { source, sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' },
      binding: { purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE, account: accountRef('account-1') },
      localInstanceKey: workspaceUuid,
      configuration: { v: 1, token: encoded.token },
      locator: { v: 1, displayLabel: 'Example Workspace' },
    },
    entryRef: { source, kindId: 'pull-request', collisionScope: `bitbucket:${pullRequestSelf.destination.repository.uuid}`, entryId: '42' },
    lastKnownLocator: { v: 1, routingToken: 'example-workspace/deploy-tools' },
    observed: { baseSha, headSha, nativeRevision, observedAtMs: 1_760_000_000_000 },
    workspace: { serverId: 'server-1', machineId: 'machine-1', rootPath },
  });
}

function workspaceRuntime(
  pullRequest: unknown,
  execute: (actionId: string, input: ScmReviewWorkspaceMaterializePreparedRequest) => Promise<ScmReviewWorkspaceMaterializePreparedResponse>,
  headSha: string,
) {
  const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const { http, requests } = createHttpStub(url => {
    if (url.includes('/pullrequests/42')) return { body: pullRequest };
    if (url.includes('/commit/')) return { body: { hash: headSha } };
    throw new Error(`Unexpected Bitbucket request: ${url}`);
  });
  return { runtime: { ...createRuntime(connectedAccounts, http), actions: { execute } as unknown as ActionsService }, requests };
}

describe('Bitbucket review workspaces', () => {
  const registration = createGitScmBackendRuntimeRegistration();
  const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
    definition: { id: 'git', kind: 'git' },
    qualifiedId: 'happier.scm.backend.git/git',
    executableDefinition: registration.runtime!,
    registration,
    hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
  })]);

  it.each(['prepare', 'verify', 'expand', 'mismatch'] as const)(
    'matches a fork revision to a full Git checkout (%s)', async operation => runWithScmAccountScope('bitbucket-review-workspace', async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'bitbucket-review-')));
      const branch = 'fix/poller-deadline';
      const remote = join(root, 'fork.git');
      const cloneUrl = 'https://bitbucket.org/contributor/fork-tools.git';
      const git = async (args: string[], cwd = root) => (await runGit('git', args, { cwd })).stdout.trim();
      try {
        await git(['init', '-b', 'main']);
        await git(['config', 'user.name', 'Happier Test']);
        await git(['config', 'user.email', 'test@example.com']);
        await git(['config', 'protocol.https.allow', 'never']);
        await git(['config', `url.${pathToFileURL(remote).href}.insteadOf`, cloneUrl]);
        await git(['remote', 'add', 'fork', cloneUrl]);
        await git(['commit', '--allow-empty', '-m', 'base']);
        const baseSha = await git(['rev-parse', 'HEAD']);
        const tree = await git(['rev-parse', 'HEAD^{tree}']);
        const headSha = await git(['commit-tree', tree, '-p', baseSha, '-m', 'fork revision']);
        await git(['init', '--bare', remote]);
        await git(['push', remote, `${headSha}:refs/heads/${branch}`]);

        const prefix = headSha.slice(0, 12);
        const pullRequest = {
          ...pullRequestSelf,
          destination: { ...pullRequestSelf.destination, commit: { hash: baseSha.slice(0, 12) } },
          source: { ...pullRequestSelf.source, branch: { name: branch }, commit: { hash: prefix },
            repository: { ...pullRequestSelf.source.repository, uuid: '{8f3f4e1d-b55d-4bd1-af79-8b8a0c8dfd7c}',
              name: 'fork-tools', full_name: 'contributor/fork-tools',
              links: { clone: [{ name: 'https', href: cloneUrl }] } } },
        };
        const execute = vi.fn(async (_id: string, request: ScmReviewWorkspaceMaterializePreparedRequest) =>
          ScmReviewWorkspaceMaterializePreparedResponseSchema.parse(await executeScmActionOperation({
            actionId: 'scm.reviewWorkspace.materializePrepared', input: request, workingDirectory: root, registry,
          })));
        const expands = operation === 'expand' || operation === 'mismatch';
        const seam = workspaceRuntime(pullRequest, execute, headSha);
        const nativeRevision = operation === 'mismatch' ? prefix + (headSha[12] === '0' ? '1' : '0') : prefix;
        const input = preparationInput(root, baseSha, expands ? prefix : headSha, expands ? nativeRevision : headSha);

        if (operation === 'verify') {
          const checkout = join(root, 'selected');
          await git(['worktree', 'add', '-b', branch, checkout, headSha]);
          const request = TriageVerifyReviewWorkspaceInputV1Schema.parse({ ...input,
            prepared: { kind: 'acceptedCheckout', repositoryPath: checkout } });
          await expect(verifyBitbucketReviewWorkspace(request, seam.runtime)).resolves.toMatchObject({
            kind: 'verified', pullRequest: { number: 42 },
          });
          expect(await git(['branch', '--show-current'], checkout)).toBe(branch);
          expect(await git(['rev-parse', 'HEAD'], checkout)).toBe(headSha);
        } else {
          const result = await prepareBitbucketReviewWorkspace(input, seam.runtime);
          if (operation === 'mismatch') {
            expect(result).toEqual({ kind: 'refused', reason: 'observedHeadMoved' });
            expect(execute).not.toHaveBeenCalled();
          } else {
            expect(result).toMatchObject({ kind: 'prepared', branch, created: true,
              currentness: { kind: 'currentAtObservedHead' } });
            if (result.kind !== 'prepared') throw new Error('Expected a prepared Git worktree');
            expect(await git(['rev-parse', 'HEAD'], result.repositoryPath)).toBe(headSha);
            expect(await git(['rev-parse', '--abbrev-ref', '@{upstream}'], result.repositoryPath)).toBe(`fork/${branch}`);
          }
        }
        expect(seam.requests.filter(request => request.url.includes('/commit/')).map(request => new URL(request.url).pathname))
          .toEqual(expands ? [`/2.0/repositories/contributor/fork-tools/commit/${prefix}`] : []);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }),
  );

});
