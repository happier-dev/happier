import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import {
  createGithubOpenPreviewPullRequestReader,
  readGithubPreviewHeadUpdates,
} from './githubPreviewHeadUpdates.js';
import type { GithubApiClientV1 } from './githubApiClient.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve();
  }
}

const REPOSITORY = Object.freeze({
  repositoryId: 'repo-1',
  nameWithOwner: 'octo-org/example-app',
  provider: 'github' as const,
});

function openPullRequestBody(number: number, id: string, headSha: string) {
  return {
    id: Number(id),
    node_id: `PR_${id}`,
    number,
    state: 'open',
    title: `PR #${number}`,
    draft: false,
    html_url: `https://github.com/octo-org/example-app/pull/${number}`,
    updated_at: '2026-08-10T10:00:00Z',
    user: { id: 1, login: 'octocat' },
    head: {
      ref: `feature-${number}`,
      sha: headSha,
      repo: { id: 4210, full_name: 'octo-org/example-app', html_url: 'https://github.com/octo-org/example-app' },
    },
    base: {
      ref: 'main',
      sha: '0'.repeat(40),
      repo: { id: 4210, full_name: 'octo-org/example-app', html_url: 'https://github.com/octo-org/example-app' },
    },
  };
}

describe('readGithubPreviewHeadUpdates concurrency contracts', () => {
  it('overlaps templates and eligible page items while preserving deterministic ordering', async () => {
    const template1ListGate = createDeferred();
    const receipt1Gate = createDeferred();
    const startedLists: string[] = [];
    const startedReceipts: string[] = [];

    const execute = async (actionId: string, input: Record<string, unknown>) => {
      if (actionId === 'deployments.environments.list') {
        const key = `${String(input.serverId)}:${String(input.previewTemplateEnvironmentId)}`;
        startedLists.push(key);
        if (input.previewTemplateEnvironmentId === 'tpl-1') {
          await template1ListGate.promise;
          return {
            ok: true,
            coverage: 'complete',
            items: [
              {
                id: 'env-1a',
                purpose: 'preview',
                serverId: 'srv-1',
                previewTemplateEnvironmentId: 'tpl-1',
                runtimeTargetLinkId: 'link-1a',
                previewPullRequestId: '101',
              },
              {
                id: 'env-1b',
                purpose: 'preview',
                serverId: 'srv-1',
                previewTemplateEnvironmentId: 'tpl-1',
                runtimeTargetLinkId: 'link-1b',
                previewPullRequestId: '102',
              },
            ],
            servingDeployments: [
              { id: 'dep-1a', environmentId: 'env-1a', state: 'succeeded', operation: 'deploy', targetLinkId: 'link-1a', contentArtifactId: 'art-1a' },
              { id: 'dep-1b', environmentId: 'env-1b', state: 'succeeded', operation: 'deploy', targetLinkId: 'link-1b', contentArtifactId: 'art-1b' },
            ],
            nextCursor: null,
          };
        }
        return {
          ok: true,
          coverage: 'complete',
          items: [
            {
              id: 'env-2a',
              purpose: 'preview',
              serverId: 'srv-2',
              previewTemplateEnvironmentId: 'tpl-2',
              runtimeTargetLinkId: 'link-2a',
              previewPullRequestId: '201',
            },
          ],
          servingDeployments: [
            { id: 'dep-2a', environmentId: 'env-2a', state: 'succeeded', operation: 'deploy', targetLinkId: 'link-2a', contentArtifactId: 'art-2a' },
          ],
          nextCursor: null,
        };
      }
      if (actionId === 'deployments.receipts.get') {
        const envId = String(input.environmentId);
        startedReceipts.push(envId);
        if (envId === 'env-1a') {
          await receipt1Gate.promise;
          return {
            ok: true,
            previewHead: {
              templateEnvironmentId: 'tpl-1',
              pullRequestId: '101',
              pullRequestNumber: 11,
              deployedSha: 'a'.repeat(40),
              repository: { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' },
            },
          };
        }
        if (envId === 'env-1b') {
          return {
            ok: true,
            previewHead: {
              templateEnvironmentId: 'tpl-1',
              pullRequestId: '102',
              pullRequestNumber: 12,
              deployedSha: 'a'.repeat(40),
              repository: { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' },
            },
          };
        }
        return {
          ok: true,
          previewHead: {
            templateEnvironmentId: 'tpl-2',
            pullRequestId: '201',
            pullRequestNumber: 21,
            deployedSha: 'a'.repeat(40),
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' },
          },
        };
      }
      throw new Error(`unexpected action: ${actionId}`);
    };

    const client: GithubApiClientV1 = {
      async request({ url }) {
        const prNumber = Number(url.split('/pulls/')[1]);
        const id = prNumber === 11 ? '101' : prNumber === 12 ? '102' : '201';
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify(openPullRequestBody(prNumber, id, 'b'.repeat(40)))),
        };
      },
    } as unknown as GithubApiClientV1;

    const context = {
      signal: new AbortController().signal,
      services: { actions: { execute } },
    } as unknown as PluginInvocationContext;

    const pending = readGithubPreviewHeadUpdates({
      context,
      readOpenPullRequest: createGithubOpenPreviewPullRequestReader(client, REPOSITORY as never),
      repository: REPOSITORY as never,
      templates: [
        { serverId: 'srv-1', environmentId: 'tpl-1' },
        { serverId: 'srv-2', environmentId: 'tpl-2' },
      ],
    });

    await flushMicrotasks();
    // Both templates must start listing environments concurrently while tpl-1 is blocked.
    expect(startedLists).toEqual(['srv-1:tpl-1', 'srv-2:tpl-2']);

    template1ListGate.resolve();
    await flushMicrotasks();
    // Both eligible items in tpl-1's page must dispatch receipts.get concurrently while env-1a is blocked.
    expect(startedReceipts).toContain('env-1a');
    expect(startedReceipts).toContain('env-1b');

    receipt1Gate.resolve();
    const updates = await pending;
    expect([...updates.keys()]).toEqual([
      JSON.stringify(['srv-1', 'tpl-1']),
      JSON.stringify(['srv-2', 'tpl-2']),
    ]);
    expect(updates.get(JSON.stringify(['srv-1', 'tpl-1']))?.map((u) => u.pullRequest.number)).toEqual([11, 12]);
    expect(updates.get(JSON.stringify(['srv-2', 'tpl-2']))?.map((u) => u.pullRequest.number)).toEqual([21]);
  });
});
