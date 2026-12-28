import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ReviewCommentClaimPublicationDispatchResponseV1, ReviewCommentPublicationPlanV1, ReviewCommentPublicationResultV1 } from '@happier-dev/plugin-sdk/reviews';
import type { TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it } from 'vitest';

import { encodeAzureSourceConfiguration } from './configuration.js';
import {
  AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
  AZURE_DEVOPS_TRIAGE_PURPOSE,
} from './descriptor.js';
import { buildAzureCollisionScope } from './identity.js';
import { AzureReviewPublicationResultV1Schema } from './mutations/contracts.js';
import { normalizeAzureDevOpsBaseUrl } from './origin.js';
import {
  createAzureDevOpsPullRequestThreadComment,
  replyAzureDevOpsPullRequestThread,
  submitAzureDevOpsPullRequestReview,
} from './reviewPublication.js';

const BASE_URL = 'https://dev.azure.com/acme';
const PROJECT_ID = '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d';
const REPOSITORY_ID = 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
const PULL_REQUEST_ID = 17;
const REPOSITORY_NAME = 'payments';
const ROUTING_TOKEN = `acme/Payments/${REPOSITORY_NAME}`;
const VIEWER_ID = 'd6245f20-2af8-44f4-9451-8107cb2767db';
const BASE_COMMIT = '1b0847af63d5c1e299f2c1a7d4b6e08f3a5c9d2e';
const HEAD_COMMIT = '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29';
const ADVANCED_BASE = 'ffeeddccbbaa0099887766554433221100ffeedd';
const ADVANCED_HEAD = '0011223344556677889900aabbccddeeff001122';
const PLAN_ID = 'P'.repeat(43);
const VERDICT_CORRELATION = 'V'.repeat(43);

function accountRef(accountId: string): QualifiedConnectedAccountRef {
  return {
    service: {
      pluginId: 'happier.scm.forge.azure-devops',
      localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID,
    },
    accountId,
  };
}

function configuredOrigin() {
  const parsed = normalizeAzureDevOpsBaseUrl(BASE_URL);
  if (!parsed.ok) throw new Error('fixture base must normalize');
  return parsed.origin;
}

function configuredInstance(accountId = 'account-1'): TriageConfiguredSourceInstanceV1 {
  return {
    v: 1,
    instance: {
      source: {
        pluginId: 'happier.scm.forge.azure-devops',
        localId: 'azure-devops-forge',
      },
      sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
    },
    binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account: accountRef(accountId) },
    localInstanceKey: BASE_URL,
    configuration: encodeAzureSourceConfiguration(configuredOrigin()),
  };
}

function localRef() {
  const collisionScope = buildAzureCollisionScope({
    origin: configuredOrigin(),
    repositoryId: REPOSITORY_ID,
  });
  if (collisionScope === null) throw new Error('fixture repository scope must encode');
  return { kindId: 'pull-request', collisionScope, entryId: String(PULL_REQUEST_ID) };
}

function pullRequest(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    pullRequestId: PULL_REQUEST_ID,
    repository: {
      id: REPOSITORY_ID,
      name: REPOSITORY_NAME,
      project: { id: PROJECT_ID, name: 'Payments' },
      url: `${BASE_URL}/_apis/git/repositories/${REPOSITORY_ID}`,
    },
    title: 'Publish an exact review',
    status: 'active',
    supportsIterations: true,
    isDraft: false,
    createdBy: { id: VIEWER_ID, displayName: 'Alex Rivera', uniqueName: 'alex@example.test' },
    creationDate: '2026-08-01T00:00:00Z',
    sourceRefName: 'refs/heads/feature',
    targetRefName: 'refs/heads/main',
    mergeStatus: 'succeeded',
    lastMergeSourceCommit: { commitId: HEAD_COMMIT },
    lastMergeTargetCommit: { commitId: BASE_COMMIT },
    reviewers: [],
    ...overrides,
  };
}

function entry(id: string) {
  return {
    happierCommentId: id,
    expectedServerRevision: 1,
    anchor: { kind: 'file' as const, filePath: 'src/index.ts' },
    snapshot: {
      kind: 'text' as const,
      selectedLines: ['return ready;'],
      beforeContext: [],
      afterContext: [],
      selectedLinesHash: `selected-${id}`,
      contextWindowHash: `context-${id}`,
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
    body: `Body ${id}`,
  };
}

function summaryEntry(id: string, anchor: 'folder' | 'project' | 'run' | 'finding' = 'project') {
  const base = entry(id);
  return {
    ...base,
    anchor: anchor === 'folder'
      ? { kind: 'folder' as const, folderPath: 'src' }
      : anchor === 'project'
      ? { kind: 'project' as const, projectId: 'Payments' }
      : anchor === 'run'
        ? { kind: 'run' as const, runId: 'run-1' }
        : { kind: 'finding' as const, runId: 'run-1', findingId: 'finding-1' },
  };
}

function plan(overrides: Partial<ReviewCommentPublicationPlanV1> = {}): ReviewCommentPublicationPlanV1 {
  return {
    target: {
      providerId: 'azure-devops',
      configuredAccountId: 'account-1',
      entryRef: {
        sourceId: 'happier.scm.forge.azure-devops/azure-devops-forge',
        ...localRef(),
      },
      subtarget: null,
    },
    baseRevision: BASE_COMMIT,
    headRevision: HEAD_COMMIT,
    entries: [entry('comment-1')],
    verdict: null,
    ...overrides,
  };
}

function request(publicationPlan: ReviewCommentPublicationPlanV1, overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    v: 1,
    instance: configuredInstance(),
    localRef: localRef(),
    routingToken: ROUTING_TOKEN,
    publicationPlan,
    ...overrides,
  };
}

function marker(correlation: string): string {
  return `<!-- happier-review-comment:v1:${correlation} -->`;
}

function verdictMarker(correlation = VERDICT_CORRELATION): string {
  return `<!-- happier-review-verdict:v1:${correlation} -->`;
}

function thread(id: number, comments: readonly Readonly<{ id: number; content: string; isDeleted?: boolean }>[]) {
  return { id, comments };
}

type Reply = Readonly<{ status?: number; headers?: Readonly<Record<string, string>>; body: unknown }>;
type Captured = Readonly<{ url: string; method: string; body: unknown }>;

function harness(input: Readonly<{
  pullRequests?: readonly unknown[];
  threadReads?: readonly unknown[];
  claimDisposition?: 'dispatch' | 'reconcile';
  priorResult?: ReviewCommentPublicationResultV1;
  entryInstructions?: Readonly<ReviewCommentClaimPublicationDispatchResponseV1['instructions']['entries']>;
  settlementError?: Error;
  claimError?: Error;
  respond?: (request: Captured) => Reply | undefined;
}>) {
  const requests: Captured[] = [];
  const claimedPlans: unknown[] = [];
  let pullRequestRead = 0;
  let threadRead = 0;
  const pullRequests = input.pullRequests ?? [pullRequest()];
  const threadReads = input.threadReads ?? [{ value: [] }];
  const services = {
    connectedAccounts: {
      async listAccounts() {
        return {
          status: 'complete' as const,
          accounts: [{
            account: accountRef('account-1'),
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
          service: accountRef('account-1').service,
          account: accountRef('account-1'),
          target: { kind: 'account' as const, displayName: 'Acme' },
        };
      },
      async materializeListedAccount() {
        return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic <pat>' } };
      },
    },
    actions: {
      async execute(actionId: string, actionInput: unknown) {
        expect(actionId).toBe('reviews.comments.claimPublicationDispatch');
        claimedPlans.push(actionInput);
        if (input.settlementError !== undefined
          && typeof actionInput === 'object'
          && actionInput !== null
          && 'settlement' in actionInput
          && actionInput.settlement !== undefined) {
          throw input.settlementError;
        }
        if (input.claimError !== undefined) throw input.claimError;
        const candidate = actionInput as ReviewCommentPublicationPlanV1;
        const disposition = input.claimDisposition ?? 'dispatch';
        return {
          disposition,
          dispatchToken: disposition === 'dispatch' ? 'dispatch-token-1' : null,
          publicationPlanId: PLAN_ID,
          entries: candidate.entries.map((candidateEntry, index) => ({
            happierCommentId: candidateEntry.happierCommentId,
            publicationCorrelationId: String.fromCharCode(65 + index).repeat(43),
            ...(candidateEntry.replyToCommentId === undefined ? {} : { replyToCorrelationId: 'R'.repeat(43) }),
          })),
          verdict: candidate.verdict === null
            ? null
            : { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: {
            entries: input.entryInstructions ?? candidate.entries.map((_entry, index) => input.priorResult?.entries[index]?.outcome.kind === 'published' ? 'confirmed' : disposition),
            verdict: candidate.verdict === null ? null : disposition,
          },
          priorResult: input.priorResult ?? null,
        };
      },
    },
    http: {
      async request(rawRequest: Readonly<{ url: string; method?: string; body?: unknown }>) {
        const method = rawRequest.method ?? 'GET';
        const body = rawRequest.body instanceof Uint8Array
          ? JSON.parse(new TextDecoder().decode(rawRequest.body)) as unknown
          : undefined;
        const captured = { url: rawRequest.url, method, body };
        requests.push(captured);
        const path = new URL(rawRequest.url).pathname.toLowerCase();
        let reply = input.respond?.(captured);
        if (reply === undefined && path.endsWith('/_apis/connectiondata')) {
          reply = { body: { authenticatedUser: { id: VIEWER_ID, providerDisplayName: 'Alex' } } };
        } else if (reply === undefined && method === 'GET' && path.endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}`)) {
          reply = { body: pullRequests[Math.min(pullRequestRead, pullRequests.length - 1)] };
          pullRequestRead += 1;
        } else if (reply === undefined && method === 'GET' && path.endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}/threads`)) {
          reply = { body: threadReads[Math.min(threadRead, threadReads.length - 1)] };
          threadRead += 1;
        } else if (reply === undefined && method === 'GET' && path.endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}/iterations`)) {
          reply = { body: { value: [{ id: 3 }] } };
        } else if (reply === undefined && method === 'GET' && path.includes(`/pullrequests/${String(PULL_REQUEST_ID)}/iterations/3/changes`)) {
          reply = {
            body: {
              changeEntries: [{ changeTrackingId: 42, item: { path: 'src/index.ts' } }],
            },
          };
        } else if (reply === undefined && method === 'POST' && path.endsWith('/comments')) {
          reply = { status: 201, body: { id: 902 } };
        } else if (reply === undefined && method === 'POST' && path.endsWith('/threads')) {
          reply = { status: 201, body: { id: 900, comments: [{ id: 901 }] } };
        } else if (reply === undefined && method === 'PUT' && path.includes('/reviewers/')) {
          reply = { body: { id: VIEWER_ID, vote: 10 } };
        }
        const settled = reply ?? { status: 404, body: { message: `Unhandled ${method} ${path}` } };
        return {
          status: settled.status ?? 200,
          finalUrl: rawRequest.url,
          headers: { 'content-type': 'application/json', ...settled.headers },
          body: new TextEncoder().encode(JSON.stringify(settled.body)),
        };
      },
    },
  };
  const context = {
    plugin: { id: 'happier.scm.forge.azure-devops', version: '0.0.0' },
    contribution: { id: 'azure-devops-forge', qualifiedId: 'x/contributions/azure-devops-forge' },
    surface: 'background',
    caller: { kind: 'plugin', pluginId: 'happier.triage' },
    signal: new AbortController().signal,
    services: services as unknown as PluginInvocationContext['services'],
  } as unknown as PluginInvocationContext;
  return { context, requests, claimedPlans };
}

const providerWrites = (requests: readonly Captured[]) =>
  requests.filter((candidate) => candidate.method === 'POST' || candidate.method === 'PUT');

const threadWrites = (requests: readonly Captured[]) =>
  requests.filter((candidate) => candidate.method === 'POST'
    && new URL(candidate.url).pathname.toLowerCase().includes('/threads'));

describe('Azure DevOps Reviews publication', () => {
  describe('a finding found again in a later round', () => {
    const again = { ...entry('comment-2'), replyToCommentId: 'comment-0' };
    const roundPlan = plan({ entries: [entry('comment-1'), again], verdict: { kind: 'comment', body: 'Round 2.' } });
    const earlier = thread(70, [{ id: 7, content: `Round 1.\n\n${marker('R'.repeat(43))}` }]);
    const isReply = (candidate: Captured) => candidate.method === 'POST' && candidate.url.toLowerCase().includes('/threads/70/comments');

    it('is answered in the thread it already has, and a new finding gets its own', async () => {
      const { context, requests } = harness({ threadReads: [{ value: [earlier] }] });
      const result = await submitAzureDevOpsPullRequestReview(request(roundPlan), context);

      const writes = threadWrites(requests);
      expect(writes.map(isReply)).toEqual([false, true, false]);
      expect(writes[1]!.body).toEqual({ content: `Body comment-2\n\n${marker('B'.repeat(43))}`, parentCommentId: 7, commentType: 1 });
      expect(JSON.stringify(writes[2]!.body)).not.toContain('comment-2');
      expect(result).toMatchObject({ kind: 'settled', publication: { entries: [
        { outcome: { kind: 'published', externalRef: '900:901' } }, { outcome: { kind: 'published', externalRef: '70:902' } }] } });
    });

    it('goes where a new comment goes when its finding has no thread', async () => {
      const { context, requests } = harness({});
      await submitAzureDevOpsPullRequestReview(request(roundPlan), context);
      expect(threadWrites(requests).some(isReply)).toBe(false);
      expect(threadWrites(requests)).toHaveLength(3);
    });

    it('reads a lost answer again instead of sending it twice', async () => {
      const { context, requests } = harness({ threadReads: [{ value: [earlier] }],
        respond: candidate => isReply(candidate) ? { status: 503, body: {} } : undefined });
      const result = await submitAzureDevOpsPullRequestReview(request(roundPlan), context);
      expect(requests.filter(isReply)).toHaveLength(1);
      expect(result).toMatchObject({ publication: { entries: [{ outcome: { kind: 'published' } }, { outcome: { kind: 'uncertain' } }] } });
    });
  });

  it.each([
    { landed: false, summary: false },
    { landed: true, summary: false },
    { landed: false, summary: true },
  ])('honors a mixed reconcile entry and dispatch verdict with marker=$landed summary=$summary', async ({ landed, summary: summaryEntryKind }) => {
    const original = summaryEntryKind ? summaryEntry('comment-1') : entry('comment-1');
    const publicationPlan = plan({
      entries: [{ ...original, snapshot: { ...original.snapshot, commitSha: ADVANCED_HEAD } }],
      verdict: { kind: 'comment', body: 'Review summary' },
    });
    const existing = landed ? [thread(70, [{ id: 71, content: marker('A'.repeat(43)) }])] : [];
    const summary = thread(900, [{ id: 901, content: verdictMarker() }]);
    const { context, requests, claimedPlans } = harness({
      entryInstructions: ['reconcile'],
      threadReads: [{ value: existing }, { value: existing }, { value: [...existing, summary] }],
    });
    const expected = {
      entries: [{ outcome: landed ? { kind: 'published', externalRef: '70:71' } : { kind: 'uncertain' } }],
      verdict: { outcome: { kind: 'published', externalRef: '900:901' } },
    };
    await expect(submitAzureDevOpsPullRequestReview(request(publicationPlan), context)).resolves.toMatchObject({ kind: 'settled', publication: expected });
    expect(claimedPlans.at(-1)).toMatchObject({ settlement: { result: expected } });
    expect(providerWrites(requests)).toHaveLength(1);
    expect(threadWrites(requests)[0]?.body).toMatchObject({ comments: [{ content: `Review summary\n\n${verdictMarker()}` }] });
  });

  it.each(['dispatch', 'reconcile'] as const)('preserves a confirmed %s receipt when its snapshot no longer projects', async (claimDisposition) => {
    const staleEntry = (id: string) => {
      const original = entry(id);
      return { ...original, snapshot: { ...original.snapshot, commitSha: ADVANCED_HEAD } };
    };
    const entries = [staleEntry('comment-1'), ...(claimDisposition === 'dispatch' ? [staleEntry('comment-2')] : [])];
    const publicationPlan = plan({ entries });
    const priorResult: ReviewCommentPublicationResultV1 = {
      publicationPlanId: PLAN_ID,
      entries: entries.map((candidate, index) => ({
        happierCommentId: candidate.happierCommentId,
        publicationCorrelationId: String.fromCharCode(65 + index).repeat(43),
        outcome: index === 0 ? { kind: 'published', externalRef: '70:71' } : { kind: 'skippedPriorFailure' },
      })),
      verdict: { kind: 'notRequested' },
    };
    const expected = {
      ...priorResult,
      entries: priorResult.entries.map((candidate, index) => index === 0 ? candidate : {
        ...candidate, outcome: { kind: 'published', externalRef: '900:901' },
      }),
    };
    const { context, requests, claimedPlans } = harness({ claimDisposition, priorResult });
    await expect(submitAzureDevOpsPullRequestReview(request(publicationPlan), context)).resolves.toMatchObject({ kind: 'settled', publication: expected });
    expect(claimedPlans.at(-1)).toMatchObject({ settlement: { result: expected } });
    expect(providerWrites(requests)).toHaveLength(claimDisposition === 'dispatch' ? 1 : 0);
  });

  it.each([
    { kind: 'inline', verdict: false }, { kind: 'inline', verdict: true }, { kind: 'summary', verdict: true },
  ] as const)('publishes a $kind comment without a place on this comparison (verdict: $verdict)', async ({ kind, verdict }) => {
    const original = kind === 'inline' ? entry('comment-1') : summaryEntry('comment-1');
    const publicationPlan = plan({
      entries: [{ ...original, snapshot: { ...original.snapshot,
        diffContext: { ...original.snapshot.diffContext, headSha: ADVANCED_HEAD } } }],
      verdict: verdict ? { kind: 'comment', body: 'Summary' } : null,
    });
    const { context, requests, claimedPlans } = harness({});
    const published = { entries: [{ outcome: { kind: 'published', externalRef: '900:901' } }] };
    await expect(submitAzureDevOpsPullRequestReview(request(publicationPlan), context)).resolves.toMatchObject({
      kind: 'settled', publication: published,
    });
    expect(claimedPlans.at(-1)).toMatchObject({ settlement: { result: published } });
    expect(threadWrites(requests)).toHaveLength(1);
    const posted = threadWrites(requests)[0]?.body;
    expect(posted).not.toHaveProperty('threadContext');
    const words = kind === 'inline' ? `**\`src/index.ts\` (at ${ADVANCED_HEAD.slice(0, 7)})**\n\nBody comment-1` : 'Body comment-1';
    expect(posted).toMatchObject({ comments: [{ content: [words, marker('A'.repeat(43)),
      ...(verdict ? ['Summary', verdictMarker()] : [])].join('\n\n') }] });
  });

  it.each(['claim', 'settlement'] as const)('retains typed %s failure identity beside publication truth', async (phase) => {
    const error = new PluginError({ code: 'review_claim_denied', retryable: false, details: { requestId: 'request-azure-publication' } });
    const landed = { value: [thread(70, [{ id: 71, content: marker('A'.repeat(43)) }])] };
    const { context, requests } = harness({ threadReads: [landed], ...(phase === 'claim' ? { claimError: error } : { settlementError: error }) });
    const publication = submitAzureDevOpsPullRequestReview(request(plan()), context);
    if (phase === 'claim') {
      await expect(publication).rejects.toMatchObject({ code: error.code, details: { requestId: 'request-azure-publication' } });
      return;
    }
    const result = AzureReviewPublicationResultV1Schema.parse(await publication);
    expect(result).toMatchObject({ kind: 'settled', failure: { code: error.code, requestId: 'request-azure-publication' } });
    if (phase === 'settlement') expect(result).toMatchObject({ publication: { entries: [{ outcome: { kind: 'published', externalRef: '70:71' } }] } });
    expect(threadWrites(requests)).toHaveLength(0);
  });

  it.each([
    ['provider', { providerId: 'github' }],
    ['account', { configuredAccountId: 'account-2' }],
    ['source', { entryRef: { ...plan().target.entryRef, sourceId: 'wrong/source' } }],
    ['kind', { entryRef: { ...plan().target.entryRef, kindId: 'issue' } }],
    ['scope', { entryRef: { ...plan().target.entryRef, collisionScope: 'azure-devops:wrong' } }],
    ['entry', { entryRef: { ...plan().target.entryRef, entryId: '99' } }],
    ['subtarget', { subtarget: { kindId: 'review-thread', targetId: '7' } }],
  ])('rejects a mismatched %s target before admission, claim, or write', async (_label, targetOverride) => {
    const publicationPlan = plan({ target: { ...plan().target, ...targetOverride } as ReviewCommentPublicationPlanV1['target'] });
    const { context, requests, claimedPlans } = harness({});

    const result = await submitAzureDevOpsPullRequestReview(request(publicationPlan), context);

    expect(result).toMatchObject({ kind: 'rejected', reason: 'invalid-input' });
    expect(claimedPlans).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['base', { lastMergeTargetCommit: { commitId: ADVANCED_BASE } }, 'base-advanced'],
    ['head', { lastMergeSourceCommit: { commitId: ADVANCED_HEAD } }, 'head-advanced'],
  ])('rejects a moved %s before the canonical claim and any provider write', async (_label, moved, reason) => {
    const { context, requests, claimedPlans } = harness({ pullRequests: [pullRequest(moved)] });

    const result = await submitAzureDevOpsPullRequestReview(request(plan()), context);

    expect(result).toMatchObject({ kind: 'rejected', reason });
    expect(claimedPlans).toHaveLength(0);
    expect(providerWrites(requests)).toHaveLength(0);
  });

  it('treats a malformed raw thread row as incomplete reconciliation and never risks a duplicate', async () => {
    const { context, requests } = harness({
      claimDisposition: 'reconcile',
      threadReads: [
        { value: [{ id: 'not-an-integer', comments: [{ id: 4, content: 'possibly the marker' }] }] },
      ],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
    });
    expect(threadWrites(requests)).toHaveLength(0);
  });

  it('keeps confirmed effects and still rereads when the canonical settlement fails', async () => {
    const { context, requests } = harness({
      threadReads: [{ value: [] }],
      settlementError: new Error('canonical settlement unavailable'),
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    // The comment is on the pull request and Azure's 201 response proved it. Losing that result
    // because Happier's own settlement call failed would report a published comment as nothing
    // at all, and would skip the mandatory post-mutation observation entirely.
    expect(result).toMatchObject({
      kind: 'settled',
      settlement: 'unrecorded',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '900:901' } }] },
      failure: { code: 'azure-devops/publication-settlement-unconfirmed' },
    });
    expect(threadWrites(requests)).toHaveLength(1);
    // §3.9.3: the authoritative reread runs after every outcome that may have changed provider
    // state, and an internal settlement failure is not an exception.
    expect(new URL(requests.at(-1)!.url).pathname.toLowerCase())
      .toMatch(/\/pullrequests\/17$/u);
  });

  it.each(['entry', 'summary'] as const)('retries an unsent %s when its initial thread read fails', async (route) => {
    const isSummary = route === 'summary';
    const publicationPlan = plan(isSummary ? {
      entries: [summaryEntry('summary')],
      verdict: { kind: 'comment', body: 'Overall summary' },
    } : {});
    let reads = 0;
    const { context, requests, claimedPlans } = harness({
      respond: ({ method, url }) => {
        if (method === 'GET' && new URL(url).pathname.endsWith('/threads') && reads++ === 0) {
          return { status: 503, body: { message: 'Thread inventory unavailable' } };
        }
        return undefined;
      },
    });

    const publicationRequest = request(publicationPlan);
    const failure = { kind: 'failed', code: 'azure-devops/server-error' };
    const expected = {
      entries: [{ outcome: failure }],
      verdict: isSummary ? { outcome: failure } : { kind: 'notRequested' },
    };
    await expect(submitAzureDevOpsPullRequestReview(publicationRequest, context)).resolves.toMatchObject({
      kind: 'settled', publication: expected, failure: { code: failure.code },
    });
    expect(claimedPlans.at(-1)).toMatchObject({ settlement: { result: expected } });
    expect(providerWrites(requests)).toHaveLength(0);

    await expect(submitAzureDevOpsPullRequestReview(publicationRequest, context)).resolves.toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '900:901' } }] },
    });
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('reports an accepted but undecodable entry write as uncertain, never as failed', async () => {
    const { context, requests } = harness({
      // Azure accepted the thread and answered `201`; only the ids this build needs are absent,
      // so whether the comment exists is UNKNOWN rather than decided.
      respond: ({ method, url }) => method === 'POST'
        && new URL(url).pathname.toLowerCase().endsWith('/threads')
        ? { status: 201, body: { id: 8, comments: [] } }
        : undefined,
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
    });
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('treats duplicate exact entry and verdict markers as uncertain and emits no duplicate write', async () => {
    for (const kind of ['entry', 'verdict'] as const) {
      const exactMarker = kind === 'entry' ? marker('A'.repeat(43)) : verdictMarker();
      const duplicates = { value: [
        thread(70, [{ id: 71, content: exactMarker }]),
        thread(72, [{ id: 73, content: exactMarker }]),
      ] };
      const publicationPlan = kind === 'entry'
        ? plan()
        : plan({ entries: [], verdict: { kind: 'comment', body: 'Summary' } });
      const { context, requests } = harness({
        threadReads: [duplicates],
      });

      const result = AzureReviewPublicationResultV1Schema.parse(
        await submitAzureDevOpsPullRequestReview(request(publicationPlan), context),
      );

      expect(result).toMatchObject(kind === 'entry'
        ? { kind: 'settled', publication: { entries: [{ outcome: { kind: 'uncertain' } }] } }
        : { kind: 'settled', publication: { verdict: { outcome: { kind: 'uncertain' } } } });
      expect(providerWrites(requests)).toHaveLength(0);
    }
  });

  it('keeps a failed entry write uncertain when only the post-dispatch inventory has duplicate markers', async () => {
    const exactMarker = marker('A'.repeat(43));
    const duplicates = { value: [
      thread(70, [{ id: 71, content: exactMarker }]),
      thread(72, [{ id: 73, content: exactMarker }]),
    ] };
    const { context, requests } = harness({
      threadReads: [{ value: [] }, duplicates],
      respond: ({ method, url }) => method === 'POST'
        && new URL(url).pathname.toLowerCase().endsWith('/threads')
        ? { status: 422, body: { message: 'The anchor was rejected.' } }
        : undefined,
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
    });
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('keeps an ambiguous verdict summary uncertain when only its post-dispatch inventory has duplicate markers', async () => {
    const exactMarker = verdictMarker();
    const duplicates = { value: [
      thread(80, [{ id: 81, content: exactMarker }]),
      thread(82, [{ id: 83, content: exactMarker }]),
    ] };
    const { context, requests } = harness({
      threadReads: [{ value: [] }, { value: [] }, duplicates],
      respond: ({ method, url }) => method === 'POST'
        && new URL(url).pathname.toLowerCase().endsWith('/threads')
        ? { status: 503, body: { message: 'answer lost after summary dispatch' } }
        : undefined,
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [],
        verdict: { kind: 'comment', body: 'Summary' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: 'uncertain' } } },
    });
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('ignores deleted unrelated threads and comments when reconciling an exact marker', async () => {
    const exactMarker = marker('A'.repeat(43));
    const deletedOnly = { value: [
      { isDeleted: true, id: 'malformed-deleted-thread', comments: 'not-a-list' },
      {
        id: 60,
        comments: [{ isDeleted: true, id: 'malformed-deleted-comment', content: exactMarker }],
      },
    ] };
    const { context, requests } = harness({
      threadReads: [deletedOnly],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '900:901' } }] },
    });
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('publishes an ordered prefix, stops at the first failed comment, and skips the suffix and verdict', async () => {
    const entries = [entry('comment-1'), entry('comment-2'), entry('comment-3')];
    const firstMarker = marker('A'.repeat(43));
    const firstLanded = { value: [thread(100, [{ id: 101, content: firstMarker }])] };
    let post = 0;
    const { context, requests } = harness({
      threadReads: [
        { value: [] },
        { value: [] },
        firstLanded,
        firstLanded,
        firstLanded,
      ],
      respond: ({ method, url }) => {
        const path = new URL(url).pathname.toLowerCase();
        if (method !== 'POST' || !path.endsWith('/threads')) return undefined;
        post += 1;
        return post === 1
          ? { status: 201, body: thread(100, [{ id: 101, content: firstMarker }]) }
          : { status: 422, body: { message: 'The second anchor is no longer valid.' } };
      },
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries,
        verdict: { kind: 'comment', body: 'Review summary' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [
          { happierCommentId: 'comment-1', outcome: { kind: 'published' } },
          { happierCommentId: 'comment-2', outcome: { kind: 'failed' } },
          { happierCommentId: 'comment-3', outcome: { kind: 'skippedPriorFailure' } },
        ],
        verdict: { outcome: { kind: 'skippedPriorFailure' } },
      },
    });
    expect(threadWrites(requests)).toHaveLength(2);
    expect(threadWrites(requests)[0]?.body).toMatchObject({
      threadContext: { filePath: 'src/index.ts' },
      pullRequestThreadContext: {
        changeTrackingId: 42,
        iterationContext: { firstComparingIteration: 3, secondComparingIteration: 3 },
      },
    });
  });

  it.each(['retained', 'missing', 'verdict'] as const)('uses the reviewed iteration after a push (%s)', async mode => {
    const movedHead = 'e'.repeat(40);
    const priorIteration = { id: 3, sourceRefCommit: { commitId: HEAD_COMMIT },
      targetRefCommit: { commitId: BASE_COMMIT }, commonRefCommit: { commitId: BASE_COMMIT } };
    const { context, requests, claimedPlans } = harness({
      pullRequests: [pullRequest({ lastMergeSourceCommit: { commitId: movedHead } })],
      threadReads: [{ value: [] }, { value: [] }, { value: [thread(70, [{ id: 71, content: marker('A'.repeat(43)) }])] }],
      respond: ({ method, url }) => method === 'GET' && new URL(url).pathname.endsWith('/iterations')
        ? { body: { value: [
          { ...priorIteration, id: 4, sourceRefCommit: { commitId: movedHead } },
          ...(mode === 'missing' ? [] : [priorIteration]),
        ] } } : undefined,
    });
    const result = await submitAzureDevOpsPullRequestReview(request(plan({
      verdict: mode === 'verdict' ? { kind: 'approve', body: 'Ready.' } : null,
    })), context);
    if (mode === 'retained') {
      expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published' } }] } });
      expect(threadWrites(requests)).toHaveLength(1);
      expect(threadWrites(requests)[0]?.body).toMatchObject({ pullRequestThreadContext: {
        changeTrackingId: 42, iterationContext: { firstComparingIteration: 3, secondComparingIteration: 3 },
      } });
    } else {
      expect(result).toMatchObject({ kind: 'rejected', reason: 'head-advanced' });
      expect(claimedPlans).toEqual([]);
      expect(threadWrites(requests)).toEqual([]);
    }
  });

  it('anchors a before-side comment to the common base after the first iteration', async () => {
    const original = entry('comment-1');
    const landed = { value: [thread(70, [{ id: 71, content: marker('A'.repeat(43)) }])] };
    const { context, requests } = harness({ threadReads: [{ value: [] }, { value: [] }, landed] });
    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [{
          ...original,
          anchor: { kind: 'line', filePath: 'src/index.ts', line: 7, side: 'before' },
          snapshot: {
            ...original.snapshot,
            fileLength: 20,
            diffContext: { side: 'before', baseSha: BASE_COMMIT, headSha: HEAD_COMMIT },
          },
        }],
      })), context),
    );

    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published' } }] } });
    const changes = requests.find((candidate) => new URL(candidate.url).pathname.endsWith('/iterations/3/changes'));
    expect(new URL(changes!.url).searchParams.get('$compareTo')).toBe('0');
    // REST 7.1: equal iteration ids select the common-base left file, not iteration one's file.
    expect(threadWrites(requests)[0]?.body).toMatchObject({
      threadContext: {
        leftFileStart: { line: 7, offset: 1 },
        leftFileEnd: { line: 7, offset: 1 },
      },
      pullRequestThreadContext: {
        changeTrackingId: 42,
        iterationContext: { firstComparingIteration: 3, secondComparingIteration: 3 },
      },
    });
  });

  const retryNotBeforeMs = Math.ceil((Date.now() + 30_000) / 1000) * 1000;
  it.each([
    ['throttled', { reason: 'admission-failed', failure: {
      class: 'rateLimit', code: 'azure-devops/rate-limited', retryNotBeforeMs,
    } }],
    ['transport', { reason: 'admission-failed', failure: {
      code: 'plugin_http_origin_denied', requestId: 'request-final-read',
    } }],
    ['inactive', { reason: 'state-changed', observation: { kind: 'present' } }],
    ['advanced', { reason: 'head-advanced', observation: { kind: 'present' } }],
  ])('reports a %s final review read before claiming or writing', async (scenario, expected) => {
    let reads = 0;
    const { context, requests, claimedPlans } = harness({
      respond: ({ method, url }) => {
        if (method !== 'GET' || !new URL(url).pathname.endsWith(`/pullrequests/${PULL_REQUEST_ID}`)) return undefined;
        if (++reads !== 2) return undefined;
        if (scenario === 'throttled') return {
          status: 429, headers: { 'retry-after': new Date(retryNotBeforeMs).toUTCString() }, body: { message: 'Throttled' },
        };
        if (scenario === 'transport') throw new PluginError({
          code: 'plugin_http_origin_denied', details: { requestId: 'request-final-read' },
        });
        return { body: scenario === 'inactive'
          ? pullRequest({ status: 'abandoned' })
          : pullRequest({ lastMergeSourceCommit: { commitId: ADVANCED_HEAD } }) };
      },
    });

    const result = AzureReviewPublicationResultV1Schema.parse(await submitAzureDevOpsPullRequestReview(
      request(plan({ entries: [entry('comment-1'), entry('comment-2')], verdict: { kind: 'comment', body: 'Summary' } })), context,
    ));

    expect(reads).toBe(2);
    expect(claimedPlans).toHaveLength(0);
    expect(providerWrites(requests)).toHaveLength(0);
    expect(result).toMatchObject({ kind: 'rejected', ...expected });
  });

  it.each([false, true])('uses inline reads only for inline entries (inline work: %s)', async (mixed) => {
    const finding = { ...entry('summary-finding'), placement: 'summary' as const };
    const { context, requests } = harness({
      respond: ({ method, url }) => method === 'GET' && new URL(url).pathname.endsWith('/iterations')
        ? { status: 503, body: { message: 'Iteration unavailable' } }
        : undefined,
    });
    const result = await submitAzureDevOpsPullRequestReview(request(plan({
      entries: mixed ? [finding, entry('inline-comment')] : [finding],
      verdict: { kind: 'comment', body: 'Overall summary' },
    })), context);

    expect(result).toMatchObject(mixed ? {
      kind: 'settled',
      publication: {
        entries: [
          { outcome: { kind: 'skippedPriorFailure' } },
          { outcome: { kind: 'failed', code: 'azure-devops/server-error' } },
        ],
        verdict: { outcome: { kind: 'skippedPriorFailure' } },
      },
    } : {
      kind: 'settled',
      publication: {
        entries: [{ outcome: { kind: 'published', externalRef: '900:901' } }],
        verdict: { outcome: { kind: 'published', externalRef: '900:901' } },
      },
    });
    expect(requests.filter(({ url }) => new URL(url).pathname.endsWith('/iterations'))).toHaveLength(mixed ? 1 : 0);
    if (mixed) expect(threadWrites(requests)).toHaveLength(0);
    else expect(threadWrites(requests)).toMatchObject([{
      body: { comments: [{ content: expect.stringContaining(finding.body) }] },
    }]);
  });

  it('folds diff-less entries into one verdict summary in plan order while publishing inline entries first', async () => {
    const entries = [
      summaryEntry('project-summary', 'project'),
      entry('inline-comment'),
      summaryEntry('run-summary', 'run'),
      summaryEntry('finding-summary', 'finding'),
    ];
    const summaryContent = [
      entries[0]!.body, marker('A'.repeat(43)),
      entries[2]!.body, marker('C'.repeat(43)),
      entries[3]!.body, marker('D'.repeat(43)),
      'Overall summary', verdictMarker(),
    ].join('\n\n');
    let post = 0;
    const { context, requests } = harness({
      threadReads: [{ value: [] }],
      respond: ({ method, url }) => {
        if (method !== 'POST' || !new URL(url).pathname.toLowerCase().endsWith('/threads')) return undefined;
        post += 1;
        return post === 1
          ? { status: 201, body: { id: 100, comments: [{ id: 101 }] } }
          : { status: 201, body: { id: 110, comments: [{ id: 111 }] } };
      },
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries,
        verdict: { kind: 'comment', body: 'Overall summary' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [
          { happierCommentId: 'project-summary', outcome: { kind: 'published', externalRef: '110:111' } },
          { happierCommentId: 'inline-comment', outcome: { kind: 'published', externalRef: '100:101' } },
          { happierCommentId: 'run-summary', outcome: { kind: 'published', externalRef: '110:111' } },
          { happierCommentId: 'finding-summary', outcome: { kind: 'published', externalRef: '110:111' } },
        ],
        verdict: { outcome: { kind: 'published', externalRef: '110:111' } },
      },
    });
    expect(threadWrites(requests)).toHaveLength(2);
    expect(threadWrites(requests)[1]?.body).toMatchObject({
      comments: [{ content: summaryContent }],
    });
  });

  it('rejects a diff-less entry without a verdict before claim or provider write', async () => {
    const { context, requests, claimedPlans } = harness({});

    const result = await submitAzureDevOpsPullRequestReview(request(plan({
      entries: [summaryEntry('summary-only')],
      verdict: null,
    })), context);

    expect(result).toMatchObject({ kind: 'rejected', reason: 'unsupported-anchor' });
    expect(claimedPlans).toHaveLength(0);
    expect(providerWrites(requests)).toHaveLength(0);
  });

  it('folds the generic folder anchor into the one marker-bearing verdict summary', async () => {
    const exactSummary = [
      'Body folder-summary', marker('A'.repeat(43)),
      'Overall summary', verdictMarker(),
    ].join('\n\n');
    const { context, requests } = harness({
      threadReads: [{ value: [] }],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [summaryEntry('folder-summary', 'folder')],
        verdict: { kind: 'comment', body: 'Overall summary' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [{ outcome: { kind: 'published', externalRef: '900:901' } }],
        verdict: { outcome: { kind: 'published', externalRef: '900:901' } },
      },
    });
    expect(threadWrites(requests)).toHaveLength(1);
    expect(threadWrites(requests)[0]?.body).toMatchObject({ comments: [{ content: exactSummary }] });
  });

  it.each([
    { side: 'after', line: 12, diffStatus: 200, outcome: { kind: 'published', externalRef: '900:901' } },
    { side: 'after', line: 13, diffStatus: 200, outcome: { kind: 'failed', code: 'anchor_unresolvable' } },
    { side: 'after', line: 12, diffStatus: 404, outcome: { kind: 'failed', code: 'azure-devops/not-found-or-forbidden' } },
    { side: 'before', line: 11, diffStatus: 200, outcome: { kind: 'failed', code: 'anchor_unresolvable' } },
  ] as const)('settles a $side anchor at $line from Azure iteration evidence (diff status $diffStatus)', async ({ side, line, diffStatus, outcome }) => {
    const original = entry('comment-1');
    const iterationCommonCommit = '5555555555555555555555555555555555555555';
    const changedPath = '/src/index.ts';
    const originalPath = '/src/previous.ts';
    const isFileDiffRead = (candidate: Captured) => {
      const url = new URL(candidate.url);
      return candidate.method === 'POST'
        && url.pathname.toLowerCase().endsWith(`/payments/_apis/git/repositories/${REPOSITORY_NAME}/filediffs`)
        && url.searchParams.get('api-version') === '7.2-preview.1';
    };
    const { context, requests } = harness({
      respond: candidate => {
        const path = new URL(candidate.url).pathname.toLowerCase();
        if (candidate.method === 'GET' && path.endsWith('/iterations')) return {
          body: { value: [{
            id: 3,
            commonRefCommit: { commitId: iterationCommonCommit },
            sourceRefCommit: { commitId: HEAD_COMMIT },
            targetRefCommit: { commitId: BASE_COMMIT },
          }, {
            id: 2,
            commonRefCommit: { commitId: BASE_COMMIT },
            sourceRefCommit: { commitId: ADVANCED_BASE },
          }] },
        };
        if (candidate.method === 'GET' && path.endsWith('/iterations/3/changes')) return {
          body: { changeEntries: [{
            changeTrackingId: 42, changeType: 'rename, edit', originalPath, item: { path: changedPath },
          }] },
        };
        if (isFileDiffRead(candidate)) return diffStatus === 200
          ? { body: { count: 1, value: [{
            path: changedPath,
            originalPath,
            lineDiffBlocks: [{
              changeType: 'add',
              originalLineNumberStart: 12,
              originalLinesCount: 0,
              modifiedLineNumberStart: 12,
              modifiedLinesCount: 1,
            }],
          }] } }
          : { status: diffStatus, body: { message: 'File diffs resource was not found' } };
        return undefined;
      },
    });
    const publicationPlan = plan({
      entries: [{
        ...original,
        anchor: { kind: 'line', filePath: original.anchor.filePath, line, side },
        snapshot: {
          ...original.snapshot,
          diffContext: { ...original.snapshot.diffContext, baseSha: ADVANCED_BASE, side },
        },
      }],
    });

    const result = await createAzureDevOpsPullRequestThreadComment(request(publicationPlan), context);
    const settled = result.kind === 'settled' ? result.publication.entries[0]?.outcome : undefined;
    expect(settled?.kind === 'failed' ? settled.code : settled?.kind, 'The iteration diff decides the anchor outcome')
      .toBe(outcome.kind === 'failed' ? outcome.code : outcome.kind);
    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome }] } });
    expect(requests.filter(({ method, url }) => method === 'GET' && new URL(url).pathname.endsWith('/iterations')))
      .toHaveLength(1);
    const writes = providerWrites(requests).filter(candidate => !isFileDiffRead(candidate));
    if (outcome.kind === 'published') {
      expect(requests.filter(isFileDiffRead)).toEqual([expect.objectContaining({
        body: {
          baseVersionCommit: iterationCommonCommit,
          targetVersionCommit: HEAD_COMMIT,
          fileDiffParams: [{ path: changedPath, originalPath }],
        },
      })]);
      expect(writes).toEqual([expect.objectContaining({
        body: expect.objectContaining({
          threadContext: { filePath: changedPath, rightFileStart: { line: 12, offset: 1 }, rightFileEnd: { line: 12, offset: 1 } },
          pullRequestThreadContext: { changeTrackingId: 42, iterationContext: { firstComparingIteration: 3, secondComparingIteration: 3 } },
        }),
      })]);
    } else {
      expect(writes).toEqual([]);
      expect(requests.filter(isFileDiffRead)).toHaveLength(side === 'after' ? 1 : 0);
      if (diffStatus === 404) {
        expect(result).toMatchObject({ failure: { class: 'unknown', code: 'azure-devops/not-found-or-forbidden' } });
      }
    }
  });

  it('refuses inline publication if the current iteration list has an omitted row', async () => {
    const { context, requests } = harness({
      respond: ({ method, url }) => method === 'GET' && new URL(url).pathname.endsWith('/iterations')
        ? { body: { value: [{ id: 3 }, { id: 0 }] } }
        : undefined,
    });

    const result = await createAzureDevOpsPullRequestThreadComment(request(plan()), context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'failed', code: 'azure-devops/malformed-response' } }] },
    });
    expect(requests.filter(({ url }) => new URL(url).pathname.includes('/iterations/'))).toEqual([]);
    expect(providerWrites(requests)).toEqual([]);
  });

  it('uses Azure Server legacy inline context without probing unsupported iteration resources', async () => {
    const exactMarker = marker('A'.repeat(43));
    const landed = { value: [thread(100, [{ id: 101, content: exactMarker }])] };
    const { context, requests } = harness({
      pullRequests: [pullRequest({ supportsIterations: false })],
      threadReads: [{ value: [] }, { value: [] }, landed],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published' } }] },
    });
    expect(requests.some(({ url }) => new URL(url).pathname.toLowerCase().includes('/iterations'))).toBe(false);
    expect(threadWrites(requests)[0]?.body).toMatchObject({
      threadContext: { filePath: 'src/index.ts' },
    });
    expect(threadWrites(requests)[0]?.body).not.toHaveProperty('pullRequestThreadContext');
  });

  it('publishes without a position when iteration support is unknown, never with the legacy context', async () => {
    const { context, requests, claimedPlans } = harness({
      pullRequests: [pullRequest({ supportsIterations: undefined })],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan()), context),
    );

    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published' } }] } });
    expect(claimedPlans.at(-1)).toMatchObject({ settlement: { result: { entries: [{ outcome: { kind: 'published' } }] } } });
    expect(threadWrites(requests)).toHaveLength(1);
    expect(threadWrites(requests)[0]?.body).not.toHaveProperty('threadContext');
    expect(requests.some(({ url }) => new URL(url).pathname.toLowerCase().includes('/iterations')))
      .toBe(false);
  });

  it('does not reject diff-less publication merely because iteration support is unknown', async () => {
    const exactSummary = [
      'Body summary-only', marker('A'.repeat(43)),
      'Overall summary', verdictMarker(),
    ].join('\n\n');
    const { context, requests } = harness({
      pullRequests: [pullRequest({ supportsIterations: undefined })],
      threadReads: [
        { value: [] },
        { value: [] },
        { value: [thread(110, [{ id: 111, content: exactSummary }])] },
      ],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [summaryEntry('summary-only')],
        verdict: { kind: 'comment', body: 'Overall summary' },
      })), context),
    );

    expect(result).toMatchObject({ kind: 'settled' });
    expect(threadWrites(requests)).toHaveLength(1);
    expect(requests.some(({ url }) => new URL(url).pathname.toLowerCase().includes('/iterations')))
      .toBe(false);
  });

  it('binds an unversioned reply to its exact thread target and parent before claiming and posting', async () => {
    const replyPlan = plan({
      target: {
        ...plan().target,
        subtarget: { kindId: 'review-thread', targetId: '7' },
      },
      baseRevision: null,
      headRevision: null,
      entries: [entry('reply-1')],
      verdict: null,
    });
    const landed = { value: [thread(7, [
      { id: 11, content: 'Parent' },
      { id: 12, content: marker('A'.repeat(43)) },
    ])] };
    const { context, requests } = harness({
      threadReads: [
        { value: [thread(7, [{ id: 11, content: 'Parent' }])] },
        { value: [thread(7, [{ id: 11, content: 'Parent' }])] },
        landed,
      ],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await replyAzureDevOpsPullRequestThread({
        ...request(replyPlan),
        threadId: 7,
        parentCommentId: 11,
      }, context),
    );

    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published' } }] } });
    const write = threadWrites(requests)[0];
    expect(new URL(write?.url ?? '').pathname.toLowerCase()).toMatch(/\/threads\/7\/comments$/u);
    expect(write?.body).toMatchObject({ parentCommentId: 11, commentType: 1 });
  });

  it.each(['workspace', 'finding'] as const)(
    'publishes one unversioned %s-anchored reply without folding it into a verdict summary',
    async (anchorKind) => {
      const replyEntry = anchorKind === 'workspace'
        ? { ...entry('reply-1'), anchor: { kind: 'workspace' as const, workspaceId: 'workspace-1' } }
        : summaryEntry('reply-1', 'finding');
      const replyPlan = plan({
        target: {
          ...plan().target,
          subtarget: { kindId: 'review-thread', targetId: '7' },
        },
        baseRevision: null,
        headRevision: null,
        entries: [replyEntry],
        verdict: null,
      });
      const { context, requests } = harness({
        threadReads: [
          { value: [thread(7, [{ id: 11, content: 'Parent' }])] },
        ],
      });

      const result = AzureReviewPublicationResultV1Schema.parse(
        await replyAzureDevOpsPullRequestThread({
          ...request(replyPlan),
          threadId: 7,
          parentCommentId: 11,
        }, context),
      );

      expect(result).toMatchObject({
        kind: 'settled',
        publication: {
          entries: [{ outcome: { kind: 'published', externalRef: '7:902' } }],
          verdict: { kind: 'notRequested' },
        },
      });
      expect(threadWrites(requests)).toHaveLength(1);
    },
  );

  it('does not let the same marker in another thread suppress the exact target-thread reply', async () => {
    const exactMarker = marker('A'.repeat(43));
    const replyPlan = plan({
      target: {
        ...plan().target,
        subtarget: { kindId: 'review-thread', targetId: '7' },
      },
      baseRevision: null,
      headRevision: null,
      entries: [summaryEntry('reply-1', 'finding')],
      verdict: null,
    });
    const before = { value: [
      thread(7, [{ id: 11, content: 'Parent' }]),
      thread(8, [{ id: 81, content: exactMarker }]),
    ] };
    const { context, requests } = harness({ threadReads: [before] });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await replyAzureDevOpsPullRequestThread({
        ...request(replyPlan),
        threadId: 7,
        parentCommentId: 11,
      }, context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '7:902' } }] },
    });
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('rejects a reply whose target does not name the exact thread with zero claim and zero write', async () => {
    const replyPlan = plan({
      target: {
        ...plan().target,
        subtarget: { kindId: 'review-thread', targetId: '8' },
      },
      baseRevision: null,
      headRevision: null,
      entries: [entry('reply-1')],
      verdict: null,
    });
    const { context, requests, claimedPlans } = harness({});

    const result = await replyAzureDevOpsPullRequestThread({
      ...request(replyPlan),
      threadId: 7,
      parentCommentId: 11,
    }, context);

    expect(result).toMatchObject({ kind: 'rejected', reason: 'invalid-input' });
    expect(claimedPlans).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it('rejects a reply parent deleted after loading before the canonical claim and any write', async () => {
    const replyPlan = plan({
      target: {
        ...plan().target,
        subtarget: { kindId: 'review-thread', targetId: '7' },
      },
      baseRevision: null,
      headRevision: null,
      entries: [entry('reply-1')],
      verdict: null,
    });
    const { context, requests, claimedPlans } = harness({
      threadReads: [{ value: [thread(7, [
        { id: 11, content: 'The only current parent' },
        { id: 12, content: 'The parent selected at load', isDeleted: true },
      ])] }],
    });

    const result = await replyAzureDevOpsPullRequestThread({
      ...request(replyPlan),
      threadId: 7,
      parentCommentId: 12,
    }, context);

    expect(result).toMatchObject({ kind: 'rejected', reason: 'thread-not-found' });
    expect(claimedPlans).toHaveLength(0);
    expect(providerWrites(requests)).toHaveLength(0);
  });

  it('publishes and reconciles a marker-bearing comment verdict without ever changing the viewer vote', async () => {
    for (const disposition of ['dispatch', 'reconcile'] as const) {
      const exactMarker = verdictMarker();
      const landed = { value: [thread(80, [{ id: 81, content: `Summary\n\n${exactMarker}` }])] };
      const { context, requests } = harness({
        claimDisposition: disposition,
        threadReads: disposition === 'dispatch'
          ? [{ value: [] }]
          : [landed],
      });

      const result = AzureReviewPublicationResultV1Schema.parse(
        await submitAzureDevOpsPullRequestReview(request(plan({
          entries: [],
          verdict: { kind: 'comment', body: 'Summary' },
        })), context),
      );

      expect(result).toMatchObject({
        kind: 'settled',
        publication: { verdict: { outcome: { kind: 'published', externalRef: disposition === 'dispatch' ? '900:901' : '80:81' } } },
      });
      expect(requests.filter((candidate) => candidate.method === 'PUT')).toHaveLength(0);
      expect(threadWrites(requests)).toHaveLength(disposition === 'dispatch' ? 1 : 0);
    }
  });

  it.each([
    ['approve', 10],
    ['requestChanges', -10],
  ] as const)(
    'publishes the marker-bearing summary before the markerless %s vote and settles synchronous acceptance',
    async (kind, vote) => {
      const exactMarker = verdictMarker();
      const { context, requests, claimedPlans } = harness({
        threadReads: [{ value: [] }],
      });

      const result = AzureReviewPublicationResultV1Schema.parse(
        await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [],
          verdict: { kind, body: 'Summary' },
        })), context),
      );

      expect(result).toMatchObject({
        kind: 'settled',
        publication: { verdict: { outcome: { kind: 'published', externalRef: '900:901' } } },
      });
      expect(claimedPlans).toHaveLength(2);
      expect(providerWrites(requests).map(({ method }) => method)).toEqual(['POST', 'PUT']);
      expect(providerWrites(requests)[0]?.body).toMatchObject({
        comments: [{ content: `Summary\n\n${exactMarker}` }],
      });
      expect(providerWrites(requests)[1]?.body).toEqual({ id: VIEWER_ID, vote });
    },
  );

  it('keeps an answer-lost vote uncertain even when the final authoritative read shows that vote', async () => {
    const { context, requests } = harness({
      pullRequests: [
        pullRequest(),
        pullRequest({ reviewers: [{ id: VIEWER_ID, vote: 10 }] }),
      ],
      threadReads: [{ value: [] }],
      respond: ({ method, url }) => method === 'PUT'
        && new URL(url).pathname.toLowerCase().includes('/reviewers/')
        ? { status: 503, body: { message: 'answer lost after vote dispatch' } }
        : undefined,
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [],
        verdict: { kind: 'approve', body: 'Summary' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: 'uncertain', externalRef: '900:901' } } },
      observation: { kind: 'present' },
    });
    expect(providerWrites(requests).map(({ method }) => method)).toEqual(['POST', 'PUT']);
  });

  it('keeps a replayed markerless vote uncertain while reconciling its summary marker', async () => {
    const exactMarker = verdictMarker();
    const landed = { value: [thread(90, [{ id: 91, content: `Summary\n\n${exactMarker}` }])] };
    const { context, requests } = harness({
      claimDisposition: 'reconcile',
      pullRequests: [pullRequest({ reviewers: [{ id: VIEWER_ID, vote: 10 }] })],
      threadReads: [landed],
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [],
        verdict: { kind: 'approve', body: 'Summary' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: 'uncertain', externalRef: '90:91' } } },
    });
    expect(providerWrites(requests)).toHaveLength(0);
  });

  it('preserves the confirmed summary ref on a failed vote without enumerable undefined fields', async () => {
    const { context } = harness({
      threadReads: [{ value: [] }],
      respond: ({ method, url }) => method === 'PUT'
        && new URL(url).pathname.toLowerCase().includes('/reviewers/')
        ? { status: 422, body: {} }
        : undefined,
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries: [],
        verdict: { kind: 'requestChanges', body: 'Summary' },
      })), context),
    );

    if (result.kind !== 'settled' || !('outcome' in result.publication.verdict)) {
      throw new Error('failed vote must settle its canonical verdict result');
    }
    expect(result.publication.verdict.outcome).toMatchObject({
      kind: 'failed', externalRef: '900:901',
    });
    expect(Object.values(result.publication.verdict.outcome)).not.toContain(undefined);
  });

  it('performs the authoritative target reread after a write that may have taken effect', async () => {
    const { context, requests } = harness({
      pullRequests: [pullRequest(), pullRequest()],
      threadReads: [{ value: [] }, { value: [] }, { value: [] }],
      respond: ({ method, url }) => method === 'POST'
        && new URL(url).pathname.toLowerCase().endsWith('/threads')
        ? { status: 503, body: { message: 'answer lost after dispatch' } }
        : undefined,
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await createAzureDevOpsPullRequestThreadComment(request(plan()), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
      observation: { kind: 'present' },
    });
    const targetReads = requests.filter(({ method, url }) => method === 'GET'
      && new URL(url).pathname.toLowerCase().endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}`));
    // Currentness is also rechecked before each ordered outward effect. The deciding assertion is
    // that the last exact target read occurs after the ambiguous POST, not the incidental number
    // of earlier safety reads.
    expect(targetReads.length).toBeGreaterThan(0);
    expect(requests.lastIndexOf(targetReads[targetReads.length - 1]!)).toBeGreaterThan(
      requests.findIndex(({ method, url }) => method === 'POST'
        && new URL(url).pathname.toLowerCase().endsWith('/threads')),
    );
    expect(threadWrites(requests)).toHaveLength(1);
  });

  it('publishes 10 inline comments + approve verdict with one thread read, single admission, and overlapped settlement/observation', async () => {
    const entries = Array.from({ length: 10 }, (_, index) => entry(`comment-${index + 1}`));
    let nextThreadId = 500;
    let voteSent = false;
    const { context, requests } = harness({
      respond: ({ method, url }) => {
        const path = new URL(url).pathname.toLowerCase();
        if (method === 'POST' && path.endsWith('/threads')) {
          nextThreadId += 1;
          return { status: 201, body: { id: nextThreadId, comments: [{ id: 1 }] } };
        }
        if (method === 'PUT' && path.includes('/reviewers/')) {
          voteSent = true;
          return { body: { id: VIEWER_ID, vote: 10 } };
        }
        return undefined;
      },
    });
    const actions = context.services.actions;
    const executeAction = actions.execute.bind(actions);
    const http = context.services.http;
    const requestHttp = http.request.bind(http);
    let activeFinalize = 0;
    let peakFinalize = 0;
    Object.assign(actions, {
      async execute(...args: Parameters<typeof executeAction>) {
        const settling = typeof args[1] === 'object' && args[1] !== null && 'settlement' in args[1];
        if (settling) peakFinalize = Math.max(peakFinalize, ++activeFinalize);
        try {
          if (settling) await Promise.resolve();
          return await executeAction(...args);
        } finally {
          if (settling) activeFinalize -= 1;
        }
      },
    });
    Object.assign(http, {
      async request(...args: Parameters<typeof requestHttp>) {
        const path = new URL(args[0].url).pathname.toLowerCase();
        const finalObserve = (args[0].method ?? 'GET') === 'GET'
          && path.endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}`)
          && voteSent;
        if (finalObserve) peakFinalize = Math.max(peakFinalize, ++activeFinalize);
        try {
          if (finalObserve) await Promise.resolve();
          return await requestHttp(...args);
        } finally {
          if (finalObserve) activeFinalize -= 1;
        }
      },
    });

    const result = AzureReviewPublicationResultV1Schema.parse(
      await submitAzureDevOpsPullRequestReview(request(plan({
        entries,
        verdict: { kind: 'approve', body: 'Approved.' },
      })), context),
    );

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: entries.map((_entry, index) => ({ outcome: { kind: 'published', externalRef: `${501 + index}:1` } })),
        verdict: { outcome: { kind: 'published', externalRef: '511:1' } },
      },
    });
    const threadGets = requests.filter(({ method, url }) => method === 'GET'
      && new URL(url).pathname.toLowerCase().endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}/threads`));
    const prGets = requests.filter(({ method, url }) => method === 'GET'
      && new URL(url).pathname.toLowerCase().endsWith(`/pullrequests/${String(PULL_REQUEST_ID)}`));
    const nonConnectionRequests = requests.filter(({ url }) => !new URL(url).pathname.toLowerCase().endsWith('/_apis/connectiondata'));
    expect(threadGets).toHaveLength(1);
    expect(prGets).toHaveLength(3);
    expect(nonConnectionRequests).toHaveLength(18);
    expect(peakFinalize).toBe(2);
  });
});
