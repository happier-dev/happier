import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { createGithubWebhookActionHandlerV1 } from '../webhookAction.js';
import { GITHUB_DEPLOYMENT_ACTIONS_V1 } from '../actions/deploymentReviews.js';
import { publishGithubDeploymentReviewNoticesV1 } from '../actions/deploymentNotices.js';
import { readGithubDeploymentReviewCandidateV1 } from './githubDeploymentMonitor.js';
import { readGithubJobLog } from '../actions/evidence.js';
import { readSelectedGithubJob } from '../actions/reads.js';
import { createStubGithubTransport, createTestGithubApiClient } from '../triage/testkit/githubTriage.test-support.js';
import { createGithubPullRequestUpdatesFixture } from './testkit/githubPullRequestUpdates.test-support.js';
import type { GithubAutomationRepositoryEventSourceConfigV1 } from './githubProviderContracts.js';

const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;

describe('D11 & D16 scm-github performance contracts', () => {
  it('D11: filters single-event webhook automation.event.sources.list by eventRef, sourceContractVersion, and sourceInstanceId', async () => {
    const listInputs: unknown[] = [];
    const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
      if (actionId === 'automation.event.sources.list') {
        listInputs.push(actionInput);
        return { kind: 'page', revision: '7', definitions: [], nextCursor: null };
      }
      throw new Error(`unexpected Action ${actionId}`);
    });
    const rawBody = new TextEncoder().encode(JSON.stringify({
      ref: 'refs/heads/main',
      before: 'a',
      after: 'b',
      head_commit: { timestamp: '2026-08-10T12:01:02Z' },
      repository: { id: 77, full_name: 'acme/widgets' },
      sender: { id: 99, login: 'octocat', type: 'User' },
    }));
    const result = await createGithubWebhookActionHandlerV1()({
      v: 1,
      endpoint: {
        webhookContribution: { pluginId: 'happier.scm.forge.github', localId: 'github-events' },
        sourceInstanceId: 'github-source-1',
      },
      delivery: {
        deliveryId: 'delivery-1',
        attempt: 1,
        replay: 0,
        receivedAtMs: 1,
        providerDeliveryId: 'github-delivery-1',
      },
      request: {
        contentType: 'application/json',
        headers: [{ name: 'x-github-event', value: 'push' }],
        rawBodyBytes: rawBody.byteLength,
        rawBodyBase64: Buffer.from(rawBody).toString('base64'),
      },
      verified: { verifier: 'github_hmac_sha256_v1', eventType: 'push' },
    }, {
      surface: 'plugin',
      signal: new AbortController().signal,
      caller: {
        kind: 'host',
        domain: 'ingress',
        originSurface: 'webhook',
        contribution: { id: 'github-events', qualifiedId: 'happier.scm.forge.github/github-events' },
      },
      services: { actions: { execute } },
    } as never);

    expect(result).toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(listInputs).toEqual([{
      transport: { kind: 'durablePush' },
      source: {
        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' },
        sourceContractVersion: 1,
        sourceInstanceId: 'github:repository:77',
      },
    }]);
  });

  it('D16a: overlaps pre-flight run and pending_deployments GETs in deploymentReviews and skips run GET when attempt is omitted', async () => {
    let getInFlight = 0;
    let peakGetInFlight = 0;
    const pending = [{ environment: { id: 42, name: 'production' }, current_user_can_approve: true, wait_timer: 0, wait_timer_started_at: null, reviewers: [] }];
    const run = { id: 81, run_attempt: 2, status: 'waiting', repository: { full_name: 'acme/widgets' } };

    const transportWithAttempt = createStubGithubTransport({
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer synthetic' } },
      respond: async request => {
        if (request.method === 'POST') return { status: 200, body: [] };
        getInFlight += 1;
        peakGetInFlight = Math.max(peakGetInFlight, getInFlight);
        try {
          await new Promise(resolve => setTimeout(resolve, 25));
          return { status: 200, body: request.url.endsWith('/pending_deployments') ? pending : run };
        } finally {
          getInFlight -= 1;
        }
      },
    });
    const withAttempt = await GITHUB_DEPLOYMENT_ACTIONS_V1['github/actions/deployment-approve'].run(
      { repository, runId: '81', attempt: '2', environmentIds: ['42'], comment: 'ok' },
      transportWithAttempt.context,
    );
    expect(withAttempt).toMatchObject({ kind: 'accepted' });
    // Before D16a: sequential GETs (peak 1). After D16a: parallel GETs (peak 2).
    expect(peakGetInFlight).toBe(2);

    const transportNoAttempt = createStubGithubTransport({
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer synthetic' } },
      respond: request => {
        if (request.method === 'POST') return { status: 200, body: [] };
        return { status: 200, body: request.url.endsWith('/pending_deployments') ? pending : run };
      },
    });
    const noAttempt = await GITHUB_DEPLOYMENT_ACTIONS_V1['github/actions/deployment-approve'].run(
      { repository, runId: '81', environmentIds: ['42'], comment: 'ok' },
      transportNoAttempt.context,
    );
    expect(noAttempt).toMatchObject({ kind: 'accepted' });
    // Before D16a: 3 requests (GET run + GET pending + POST). After D16a: 2 requests (GET pending + POST).
    expect(transportNoAttempt.requests).toHaveLength(2);
    expect(transportNoAttempt.requests.some(r => /\/actions\/runs\/81$/u.test(r.url))).toBe(false);
  });

  it('D16b: checks isCurrent once per batch and dispatches deployment review notices concurrently', async () => {
    const pageManifest = {
      contributes: {
        ui: {
          views: [{ id: 'deployment-review', container: 'appPage' as const, target: { kind: 'app' as const }, title: 'Deployment review', renderer: 'github-forge-native' }],
          renderers: [{ id: 'github-forge-native', kind: 'reactNative' as const, artifact: 'github-forge-native' }],
        },
      },
    } satisfies Pick<PluginManifest, 'contributes'>;
    let isCurrentCalls = 0;
    let sendInFlight = 0;
    let peakSendInFlight = 0;
    const send = vi.fn(async () => {
      sendInFlight += 1;
      peakSendInFlight = Math.max(peakSendInFlight, sendInFlight);
      try {
        await new Promise(resolve => setTimeout(resolve, 25));
        return { deliveries: [], replayed: false };
      } finally {
        sendInFlight -= 1;
      }
    });
    const current = [1, 2, 3, 4].map(env => ({
      repositoryId: '77',
      runId: '81',
      attempt: '2',
      environmentId: String(env),
      environmentName: `env-${env}`,
      eligible: true,
    }));
    const result = await publishGithubDeploymentReviewNoticesV1({
      current,
      previous: [],
      manifest: pageManifest,
      observationId: 'checkpoint:1',
      isCurrent: async () => { isCurrentCalls += 1; return true; },
    }, { signal: new AbortController().signal, services: { notifications: { send } } } as unknown as PluginInvocationContext);

    expect(result).toEqual({ kind: 'published' });
    // Before D16b: 4 isCurrent() calls + 4 sequential sends (peak 1).
    // After D16b: 1 isCurrent() call + concurrent sends (peak >= 2).
    expect(isCurrentCalls).toBe(1);
    expect(send).toHaveBeenCalledTimes(4);
    expect(peakSendInFlight).toBeGreaterThanOrEqual(2);
  });

  it('D16c: carries census run_attempt to skip redundant GET /actions/runs/{id} calls', async () => {
    const source: GithubAutomationRepositoryEventSourceConfigV1 = {
      v: 1,
      credentialRef: null,
      repository: { v: 1, repositoryId: '77', owner: 'octo-org', name: 'example-app', nameWithOwner: 'octo-org/example-app' },
      deploymentReview: { monitoringMachineId: 'machine-1' },
    };
    const transport = createStubGithubTransport({
      binding: null,
      nativeMaterialization: { kind: 'httpHeaders', headers: { Authorization: 'Bearer synthetic' } },
      respond: request => {
        if (request.url.includes('status=waiting')) {
          return {
            status: 200,
            headers: { etag: '"census-1"' },
            body: {
              total_count: 3,
              workflow_runs: [
                { id: 81, run_attempt: 2 },
                { id: 82, run_attempt: 1 },
                { id: 83, run_attempt: 3 },
              ],
            },
          };
        }
        const pendingMatch = /\/actions\/runs\/(\d+)\/pending_deployments$/u.exec(request.url);
        if (pendingMatch) {
          const runId = pendingMatch[1]!;
          return { status: 200, body: [{ environment: { id: Number(runId) * 10, name: `env-${runId}` }, current_user_can_approve: true }] };
        }
        return { status: 200, body: { id: 81, run_attempt: 2, repository: { id: 77 } } };
      },
    });
    const candidate = await readGithubDeploymentReviewCandidateV1({ source, previousCursors: [null] }, transport.context);
    expect(candidate.kind).toBe('census');
    expect(candidate.runs.get('81')).toMatchObject({ kind: 'value', pending: [{ attempt: '2' }] });
    expect(candidate.runs.get('83')).toMatchObject({ kind: 'value', pending: [{ attempt: '3' }] });
    // Before D16c: 3 GET /actions/runs/{id} + 3 GET /pending_deployments + 1 census = 7 requests.
    // After D16c: 0 GET /actions/runs/{id} + 3 GET /pending_deployments + 1 census = 4 requests.
    const runDetailGets = transport.requests.filter(r => /\/actions\/runs\/\d+$/u.test(r.url));
    expect(runDetailGets).toHaveLength(0);
    expect(transport.requests).toHaveLength(4);
  });

  it('D16d: sends If-None-Match on PR reviews poll and handles 304 Not Modified without reparsing', async () => {
    const f = createGithubPullRequestUpdatesFixture();
    const reviewHeaders: Array<Record<string, string> | undefined> = [];
    let review304Count = 0;
    const baseRequest = f.input.client.request;
    f.input.client = {
      ...f.input.client,
      request: async request => {
        const parsed = new URL(request.url);
        if (parsed.pathname.endsWith('/pulls/1/reviews')) {
          reviewHeaders.push(request.headers);
          if (request.headers?.['If-None-Match'] === '"reviews-etag-1"') {
            review304Count += 1;
            return { status: 304, headers: { etag: '"reviews-etag-1"' }, body: new Uint8Array() };
          }
          const resp = await baseRequest(request);
          return { ...resp, headers: { ...resp.headers, etag: '"reviews-etag-1"' } };
        }
        return baseRequest(request);
      },
    };
    await f.poll();
    await f.poll();
    expect(reviewHeaders).toHaveLength(2);
    expect(reviewHeaders[0]?.['If-None-Match']).toBeUndefined();
    expect(reviewHeaders[1]?.['If-None-Match']).toBe('"reviews-etag-1"');
    expect(review304Count).toBe(1);
  });

  it('D16e: overlaps run and job GETs in readSelectedGithubJob and rejects invalid log cursor before downloading logs', async () => {
    const sha = 'a'.repeat(40);
    let inFlight = 0;
    let peakInFlight = 0;
    let logDownloads = 0;
    const transport = createStubGithubTransport({
      respond: async request => {
        if (request.url.endsWith('/logs')) {
          logDownloads += 1;
          return { status: 200, rawBody: new TextEncoder().encode('line-1\n') };
        }
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await new Promise(resolve => setTimeout(resolve, 25));
          if (request.url.endsWith('/actions/runs/81/attempts/2')) {
            return { status: 200, body: { id: 81, run_attempt: 2, head_sha: sha, repository: { full_name: repository.repository } } };
          }
          if (request.url.endsWith('/actions/jobs/91')) {
            return { status: 200, body: { id: 91, run_id: 81, run_attempt: 2, head_sha: sha, name: 'build', status: 'completed', conclusion: 'failure', steps: [] } };
          }
          return undefined;
        } finally {
          inFlight -= 1;
        }
      },
    });
    const client = await createTestGithubApiClient(transport);
    await readSelectedGithubJob(client, { repository, runId: '81', attempt: '2', jobId: '91' });
    // Before D16e: sequential GET run then GET job (peak 1). After D16e: parallel (peak 2).
    expect(peakInFlight).toBe(2);

    const invalid = await readGithubJobLog(client, {
      repository,
      runId: '81',
      attempt: '2',
      jobId: '91',
      selection: { kind: 'all' },
      cursor: 'invalid-cursor-token',
    });
    expect(invalid).toMatchObject({ kind: 'unavailable', failure: { code: 'github_log_continuation_invalid' } });
    // Before D16e: downloaded full job log even when cursor was invalid (logDownloads === 1).
    // After D16e: 0 log downloads on invalid cursor.
    expect(logDownloads).toBe(0);
  });
});
