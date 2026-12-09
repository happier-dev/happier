import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ReviewCommentPublicationPlanV1 } from '@happier-dev/plugin-sdk/reviews';
import type { TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it, vi } from 'vitest';

import { encodeAzureSourceConfiguration } from './configuration.js';
import { AZURE_DEVOPS_CONNECTED_ACCOUNT_ID, AZURE_DEVOPS_TRIAGE_PURPOSE } from './descriptor.js';
import { buildAzureCollisionScope } from './identity.js';
import { normalizeAzureDevOpsBaseUrl } from './origin.js';
import { submitAzureDevOpsPullRequestReview } from './reviewPublication.js';

const BASE_URL = 'https://dev.azure.com/acme';
const PROJECT_ID = '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d';
const REPOSITORY_ID = 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
const PULL_REQUEST_ID = 77;
const ROUTING_TOKEN = 'acme/Payments/payments';
const VIEWER_ID = 'd6245f20-2af8-44f4-9451-8107cb2767db';
const BASE_COMMIT = '1b0847af63d5c1e299f2c1a7d4b6e08f3a5c9d2e';
const HEAD_COMMIT = '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29';
const PLAN_ID = 'P'.repeat(43);

function correlationFor(index: number): string {
  return `corr_${String(index).padStart(4, '0')}_${'x'.repeat(33)}`;
}

function accountRef(): QualifiedConnectedAccountRef {
  return {
    service: { pluginId: 'happier.scm.forge.azure-devops', localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID },
    accountId: 'account-1',
  };
}

function configuredOrigin() {
  const parsed = normalizeAzureDevOpsBaseUrl(BASE_URL);
  if (!parsed.ok) throw new Error('invalid base');
  return parsed.origin;
}

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
  return {
    v: 1,
    instance: {
      source: { pluginId: 'happier.scm.forge.azure-devops', localId: 'azure-devops-forge' },
      sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
    },
    binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account: accountRef() },
    localInstanceKey: BASE_URL,
    configuration: encodeAzureSourceConfiguration(configuredOrigin()),
  };
}

function localRef() {
  const collisionScope = buildAzureCollisionScope({ origin: configuredOrigin(), repositoryId: REPOSITORY_ID });
  if (collisionScope === null) throw new Error('invalid scope');
  return { kindId: 'pull-request', collisionScope, entryId: String(PULL_REQUEST_ID) };
}

describe('Azure DevOps review publication indexing cost contract (W30-E)', () => {
  it('avoids O(E*F) changed-file scans and O(E*C) marker scans when publishing 40 entries on a large PR', async () => {
    const entryCount = 40;
    const fileCount = 250;
    const existingCommentCount = 250;

    const changedEntries = Array.from({ length: fileCount }, (_, i) => ({
      changeTrackingId: i + 1,
      item: { path: `/src/module-${i}/file.ts` },
    }));

    // 250 existing comments across threads; first 10 already carry markers for entries 0..9.
    const existingThreads = Array.from({ length: existingCommentCount }, (_, i) => ({
      id: i + 1,
      comments: [{
        id: 1,
        content: i < 10
          ? `Already published ${i}\n\n<!-- happier-review-comment:v1:${correlationFor(i)} -->`
          : `Unrelated discussion comment #${i}`,
      }],
    }));

    const entries = Array.from({ length: entryCount }, (_, i) => ({
      happierCommentId: `comment-${i}`,
      expectedServerRevision: 1,
      anchor: { kind: 'file' as const, filePath: `src/module-${i}/file.ts` },
      snapshot: {
        kind: 'text' as const,
        selectedLines: ['export const ok = true;'],
        beforeContext: [],
        afterContext: [],
        selectedLinesHash: `sel-${i}`,
        contextWindowHash: `ctx-${i}`,
        capturedAt: 1,
        fileLength: 1,
        source: 'committed' as const,
        commitSha: HEAD_COMMIT,
        isUncommitted: false,
        isUntracked: false,
        truncated: false,
        hasBidiControls: false,
        likelyMinified: false,
        diffContext: { side: 'after' as const, baseSha: BASE_COMMIT, headSha: HEAD_COMMIT },
      },
      body: `Review comment #${i}`,
    }));

    const publicationPlan: ReviewCommentPublicationPlanV1 = {
      target: {
        providerId: 'azure-devops',
        configuredAccountId: 'account-1',
        entryRef: { sourceId: 'happier.scm.forge.azure-devops/azure-devops-forge', ...localRef() },
        subtarget: null,
      },
      baseRevision: BASE_COMMIT,
      headRevision: HEAD_COMMIT,
      entries,
      verdict: null,
    };

    let createdThreads = 0;
    const context = {
      signal: new AbortController().signal,
      services: {
        connectedAccounts: {
          async listAccounts() {
            return {
              status: 'complete' as const,
              accounts: [{
                account: accountRef(),
                displayName: 'Acme',
                state: 'connected' as const,
                connectedAccountOrigins: ['https://dev.azure.com'],
                connectedAccountBases: [BASE_URL],
              }],
            };
          },
          async getBinding(purpose: string) {
            return {
              purpose,
              service: accountRef().service,
              account: accountRef(),
              target: { kind: 'account' as const, displayName: 'Acme' },
            };
          },
          async materializeListedAccount() {
            return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic <pat>' } };
          },
        },
        actions: {
          async execute(_actionId: string, actionInput: unknown) {
            const candidate = actionInput as ReviewCommentPublicationPlanV1;
            return {
              disposition: 'dispatch' as const,
              dispatchToken: 'token-1',
              publicationPlanId: PLAN_ID,
              entries: candidate.entries.map((e, i) => ({
                happierCommentId: e.happierCommentId,
                publicationCorrelationId: correlationFor(i),
              })),
              verdict: null,
              instructions: {
                entries: candidate.entries.map(() => 'dispatch' as const),
                verdict: null,
              },
              priorResult: null,
            };
          },
        },
        http: {
          async request(rawRequest: Readonly<{ url: string; method?: string }>) {
            const method = rawRequest.method ?? 'GET';
            const path = new URL(rawRequest.url).pathname.toLowerCase();
            let body: unknown;
            let status = 200;
            if (path.endsWith('/_apis/connectiondata')) {
              body = { authenticatedUser: { id: VIEWER_ID, providerDisplayName: 'Alex' } };
            } else if (method === 'GET' && path.endsWith(`/pullrequests/${PULL_REQUEST_ID}`)) {
              body = {
                pullRequestId: PULL_REQUEST_ID,
                repository: {
                  id: REPOSITORY_ID,
                  name: 'payments',
                  project: { id: PROJECT_ID, name: 'Payments' },
                  url: `${BASE_URL}/_apis/git/repositories/${REPOSITORY_ID}`,
                },
                title: 'Large PR',
                status: 'active',
                supportsIterations: true,
                isDraft: false,
                createdBy: { id: VIEWER_ID, displayName: 'Alex', uniqueName: 'alex@example.test' },
                creationDate: '2026-08-01T00:00:00Z',
                sourceRefName: 'refs/heads/feature',
                targetRefName: 'refs/heads/main',
                mergeStatus: 'succeeded',
                lastMergeSourceCommit: { commitId: HEAD_COMMIT },
                lastMergeTargetCommit: { commitId: BASE_COMMIT },
                reviewers: [],
              };
            } else if (method === 'GET' && path.endsWith('/iterations')) {
              body = { value: [{ id: 1 }] };
            } else if (method === 'GET' && path.includes('/iterations/1/changes')) {
              body = { changeEntries: changedEntries };
            } else if (method === 'GET' && path.endsWith('/threads')) {
              body = { value: existingThreads };
            } else if (method === 'POST' && path.endsWith('/threads')) {
              createdThreads += 1;
              status = 201;
              body = { id: 1000 + createdThreads, comments: [{ id: 1 }] };
            } else {
              status = 404;
              body = { message: `Unhandled ${method} ${path}` };
            }
            return {
              status,
              headers: { 'content-type': 'application/json' },
              body: new TextEncoder().encode(JSON.stringify(body)),
            };
          },
        },
      },
    } as unknown as PluginInvocationContext;

    let largeArrayFilters = 0;
    const origFilter = Array.prototype.filter;
    const filterSpy = vi.spyOn(Array.prototype, 'filter').mockImplementation(function (this: unknown[], ...args: Parameters<typeof origFilter>) {
      if (this.length >= 100) largeArrayFilters += 1;
      return origFilter.apply(this, args);
    });

    try {
      const result = await submitAzureDevOpsPullRequestReview({
        v: 1,
        instance: configuredInstance(),
        localRef: localRef(),
        routingToken: ROUTING_TOKEN,
        publicationPlan,
      }, context as never);

      expect(result.kind).toBe('settled');
      if (result.kind !== 'settled') return;
      expect(result.publication.entries).toHaveLength(entryCount);
      // First 10 reconciled from existing threads without POST; remaining 30 posted.
      expect(createdThreads).toBe(30);
      expect(result.publication.entries[0]?.outcome).toEqual({ kind: 'published', externalRef: '1:1' });
      expect(result.publication.entries[9]?.outcome).toEqual({ kind: 'published', externalRef: '10:1' });
      expect(result.publication.entries[10]?.outcome).toEqual({ kind: 'published', externalRef: '1001:1' });

      // Cost contract: zero O(E*F) / O(E*C) large-array .filter() scans (old baseline: >= 100 calls).
      expect(largeArrayFilters).toBeLessThanOrEqual(2);
    } finally {
      filterSpy.mockRestore();
    }
  });
});
