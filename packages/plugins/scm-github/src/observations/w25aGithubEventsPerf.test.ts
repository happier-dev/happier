import { describe, expect, it, vi } from 'vitest';
import type { ConversationResolvedEndpointV1 } from '@happier-dev/channels-protocol/v1';

import { pollGithubIssueCommentsForChannels } from './githubIssueCommentPollRuntime.js';
import { collectGithubPullRequestUpdates } from './githubPullRequestUpdates.js';
import { createGithubWebhookActionHandlerV1 } from '../webhookAction.js';
import {
  createGithubPullRequestUpdatesFixture,
  githubPullRequestUpdatesActor,
  githubPullRequestUpdatesLater,
} from './testkit/githubPullRequestUpdates.test-support.js';

function prEndpoint(number: number): Extract<ConversationResolvedEndpointV1, { kind: 'githubPullRequest' }> {
  return {
    kind: 'githubPullRequest',
    audience: 'shared',
    id: `github:repository:77:issue:${1000 + number}:number:${number}`,
    parentId: '77',
    label: `PR #${number}`,
    pullRequest: { repository: 'acme/widgets', number },
  };
}

describe('W25-A GitHub Events, PR Updates, Deployment Monitor & Webhook cost contracts', () => {
  it('pre-buckets inline comments once instead of O(P * R) URL parsing across P watched PRs and R inline comments', async () => {
    const f = createGithubPullRequestUpdatesFixture();
    const prCount = 12;
    const inlineCount = 60;
    const endpoints = Array.from({ length: prCount }, (_, i) => prEndpoint(i + 1));

    const inlineRows = Array.from({ length: inlineCount }, (_, i) => ({
      id: 1_000 + i,
      body: `Inline comment ${i}`,
      path: 'src/app.ts',
      line: 10 + i,
      diff_hunk: '@@ -1,1 +1,1 @@',
      pull_request_url: `https://api.github.com/repos/acme/widgets/pulls/${(i % prCount) + 1}`,
      html_url: `https://github.com/acme/widgets/pull/${(i % prCount) + 1}#discussion_r${1_000 + i}`,
      created_at: githubPullRequestUpdatesLater,
      updated_at: githubPullRequestUpdatesLater,
      user: githubPullRequestUpdatesActor,
    }));

    const baseRequest = f.input.client.request;
    let activePollFetches = 0;
    let peakPollFetches = 0;

    const multiPrClient = {
      ...f.input.client,
      request: async (request: Parameters<typeof baseRequest>[0]) => {
        const url = new URL(request.url);
        activePollFetches += 1;
        peakPollFetches = Math.max(peakPollFetches, activePollFetches);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          const prMatch = /^\/repositories\/77\/pulls\/(\d+)$/u.exec(url.pathname);
          if (prMatch) {
            const num = Number(prMatch[1]);
            return {
              status: 200,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({
                number: num,
                state: 'open',
                draft: false,
                mergeable: true,
                mergeable_state: 'clean',
                updated_at: githubPullRequestUpdatesLater,
                head: { sha: f.state.sha, ref: `branch-${num}`, repo: { full_name: 'acme/widgets' } },
                base: { repo: { id: 77, full_name: 'acme/widgets' } },
              })),
            };
          }
          if (url.pathname === '/repos/acme/widgets/pulls/comments') {
            return {
              status: 200,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify(inlineRows)),
            };
          }
          if (/^\/repos\/acme\/widgets\/pulls\/\d+\/reviews$/u.test(url.pathname)) {
            return { status: 200, headers: {}, body: new TextEncoder().encode('[]') };
          }
          return await baseRequest(request);
        } finally {
          activePollFetches -= 1;
        }
      },
    };

    const OriginalURL = globalThis.URL;
    let inlineUrlParseCount = 0;
    const UrlSpy = class extends OriginalURL {
      constructor(input: string | URL, base?: string | URL) {
        if (typeof input === 'string' && /^https:\/\/api\.github\.com\/repos\/acme\/widgets\/pulls\/\d+$/u.test(input)) {
          inlineUrlParseCount += 1;
        }
        super(input, base);
      }
    };
    globalThis.URL = UrlSpy as unknown as typeof URL;
    try {
      const result = await pollGithubIssueCommentsForChannels({
        ...f.input,
        commentDemand: false,
        pullRequestEndpoints: endpoints,
        feedbackEndpoints: endpoints,
        ciEndpoints: [],
        client: multiPrClient,
      });
      expect(result.kind).toBe('checkpointOnly');
      // Before: P * R = 12 * 60 = 720 URL parses.
      // After: pre-bucketed once -> 60 URL parses (12x cut).
      expect(inlineUrlParseCount).toBeLessThanOrEqual(inlineCount);
      // Before: inlineRows fetched serially before PR fetches.
      // After: overlapped concurrently.
      expect(peakPollFetches).toBeGreaterThanOrEqual(2);
    } finally {
      globalThis.URL = OriginalURL;
    }
  });

  it('overlaps PR reviews and push-evidence REST fetches in collectGithubPullRequestUpdates', async () => {
    const f = createGithubPullRequestUpdatesFixture();
    let activeFetches = 0;
    let peakFetches = 0;

    const baseRequest = f.input.client.request;
    const overlapClient = {
      ...f.input.client,
      request: async (request: Parameters<typeof baseRequest>[0]) => {
        activeFetches += 1;
        peakFetches = Math.max(peakFetches, activeFetches);
        try {
          await new Promise((resolve) => setTimeout(resolve, 20));
          const url = new URL(request.url);
          if (url.pathname.endsWith('/reviews') || url.pathname.endsWith('/events')) {
            return { status: 200, headers: {}, body: new TextEncoder().encode('[]') };
          }
          return await baseRequest(request);
        } finally {
          activeFetches -= 1;
        }
      },
    };

    const nextSha = 'b'.repeat(40);
    const updated = await collectGithubPullRequestUpdates({
      client: overlapClient,
      config: f.input.config,
      endpoint: prEndpoint(12),
      pr: {
        number: 12,
        state: 'open',
        draft: false,
        mergeable: true,
        mergeable_state: 'clean',
        updated_at: githubPullRequestUpdatesLater,
        head: { sha: nextSha, ref: 'feature', repo: { id: 77, full_name: 'acme/widgets' } },
        base: { repo: { id: 77, full_name: 'acme/widgets' } },
      },
      number: 12,
      state: 'open',
      previous: {
        head: { sha: f.state.sha, ref: 'feature' },
        state: 'open',
        conflict: false,
        inlineAt: '2026-08-10T12:00:00.000Z',
        inlineRevisions: {},
        reviews: {},
        checks: {},
        commentsBaseline: { updatedAtIso: '2026-08-10T12:00:00.000Z', commentIdAtUpdatedAt: '1' },
      },
      baseline: false,
      feedback: true,
      prebucketedInlineRows: [],
      repositoryInlineAt: '2026-08-10T12:00:00.000Z',
      signal: new AbortController().signal,
    });
    expect(updated.head?.sha).toBe(nextSha);
    // Before: reviews readPages completed serially before pushEvidence started (peakFetches === 1).
    // After: reviews + pushEvidence overlapped via Promise.all (peakFetches >= 2).
    expect(peakFetches).toBeGreaterThanOrEqual(2);
  });

  it('deduplicates identical catalogReconciliation status reports across multi-event GitHub webhooks', async () => {
    const lifecycleRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
    const openedRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-opened-v1' };
    const statusReports: unknown[] = [];

    const makeDef = (automationId: string, eventRef: { pluginId: string; localId: string }) => ({
      automationId,
      triggerId: `trigger-${automationId}`,
      triggerRevision: 1,
      eventRef,
      sourceInstanceId: 'github:repository:77',
      sourceSelectorId: '00000000-0000-4000-8000-000000000001',
      sourceContractVersion: 1,
      sourceConfig: { v: 1, repository: { owner: 'acme', name: 'widgets', repositoryId: '77', nameWithOwner: 'acme/widgets' } },
      observationTransport: {
        kind: 'durablePush' as const,
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        endpointMaterializationRef: {
          pluginId: 'happier.scm.forge.github',
          machineId: 'machine-1',
          materializationId: 'mat-1',
        },
        observationStartsAt: 1,
      },
      filter: null,
      maximumObservationAgeMs: null,
    });

    const execute = vi.fn(async (actionId: string, value: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        return {
          kind: 'page',
          revision: '7',
          nextCursor: null,
          definitions: [
            makeDef('auto-1', openedRef),
            makeDef('auto-2', lifecycleRef),
          ],
        };
      }
      if (actionId === 'automation.event.admit') {
        return { results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }] };
      }
      if (actionId === 'automation.event.source.status.report') {
        statusReports.push(value);
        return {};
      }
      throw new Error(`unexpected Action ${actionId}`);
    });

    const body = Buffer.from(JSON.stringify({
      action: 'opened',
      repository: { id: 77, full_name: 'acme/widgets' },
      pull_request: {
        id: 455,
        number: 33,
        title: 'Preview',
        created_at: '2026-08-10T12:04:05Z',
        labels: [],
        assignees: [],
        user: { id: 99, login: 'octocat', type: 'User' },
        head: { sha: 'a'.repeat(40), ref: 'preview', repo: { id: 77, full_name: 'acme/widgets' } },
        base: { ref: 'main', repo: { id: 77, full_name: 'acme/widgets' } },
      },
    }));

    const result = await createGithubWebhookActionHandlerV1()({
      v: 1,
      endpoint: {
        webhookContribution: { pluginId: 'happier.scm.forge.github', localId: 'github-events' },
        sourceInstanceId: 'github-source-1',
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
      },
      delivery: {
        deliveryId: 'delivery-1',
        attempt: 1,
        replay: 0,
        receivedAtMs: 100,
        providerDeliveryId: 'github-delivery-1',
      },
      request: {
        contentType: 'application/json',
        headers: [{ name: 'x-github-event', value: 'pull_request' }],
        rawBodyBytes: body.byteLength,
        rawBodyBase64: body.toString('base64'),
      },
      verified: { verifier: 'github_hmac_sha256_v1', eventType: 'pull_request' },
    }, {
      surface: 'plugin',
      signal: new AbortController().signal,
      caller: {
        kind: 'host',
        domain: 'ingress',
        originSurface: 'webhook',
        contribution: {
          id: 'github-events',
          qualifiedId: 'happier.scm.forge.github/github-events',
        },
      },
      services: { actions: { execute } },
    } as never);

    expect(result).toEqual({ kind: 'settled', disposition: 'accepted' });
    const catalogReports = statusReports.filter(
      (r) => typeof r === 'object' && r !== null && (r as { kind?: string }).kind === 'catalogReconciliation',
    );
    // Before: 2 identical catalogReconciliation reports (1 per normalized event).
    // After: 1 deduplicated catalogReconciliation report for the delivery.
    expect(catalogReports).toHaveLength(1);
  });
});
