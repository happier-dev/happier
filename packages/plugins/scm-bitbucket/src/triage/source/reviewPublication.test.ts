import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { formatReviewCommentPublicationMarkerV1 } from '@happier-dev/plugin-sdk/reviews';
import type { ReviewCommentClaimPublicationDispatchResponseV1, ReviewCommentPublicationPlanV1, ReviewCommentPublicationResultV1 } from '@happier-dev/plugin-sdk/reviews';
import type { TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import { describe, expect, it } from 'vitest';

import { encodeBitbucketConfiguration } from '../instance.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE } from './descriptor.js';
import { getBitbucketSourceEntry } from './get.js';
import {
  BITBUCKET_TRIAGE_MUTATION_ACTION_IDS,
  createBitbucketPullRequestReviewCommentAction,
  publishBitbucketPullRequestReviewAction,
  replyToBitbucketPullRequestReviewCommentAction,
} from './mutationActions.js';
import {
  accountRef,
  createConnectedAccountsStub,
  createHttpStub,
  createInvocationContext,
  createRuntime,
} from './testSupport.js';

const WORKSPACE_UUID = '{4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44}';
const REPOSITORY_UUID = '{1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9}';
const VIEWER_UUID = '{9f8e7d6c-5b4a-4938-8271-6059f8e7d6c5}';
const BASE = '1111111111111111111111111111111111111111';
const HEAD = '2222222222222222222222222222222222222222';
const PULL_REQUEST_URL = 'https://api.bitbucket.org/2.0/repositories'
  + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
  + '/pullrequests/42';

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
  const encoded = encodeBitbucketConfiguration({ v: 1, workspaceUuid: WORKSPACE_UUID });
  if (!encoded.ok) throw new Error('fixture configuration must encode');
  return {
    v: 1,
    instance: {
      source: { pluginId: 'happier.scm.forge.bitbucket', localId: 'bitbucket-forge' },
      sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
    },
    binding: {
      purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE,
      account: accountRef('account-1'),
    },
    localInstanceKey: WORKSPACE_UUID,
    configuration: { v: 1, token: encoded.token },
  } as TriageConfiguredSourceInstanceV1;
}

const LOCAL_REF = Object.freeze({
  kindId: 'pull-request',
  collisionScope: `bitbucket:${REPOSITORY_UUID}`,
  entryId: '42',
});
const LAST_KNOWN_LOCATOR = Object.freeze({ v: 1 as const, routingToken: 'example/repository' });

function pullRequest(participantState: 'approved' | 'changes_requested' | null = null) {
  return {
    type: 'pullrequest',
    id: 42,
    title: 'Review the publication path',
    state: 'OPEN',
    destination: {
      commit: { hash: BASE },
      repository: { uuid: REPOSITORY_UUID, full_name: 'example/repository' },
    },
    source: {
      branch: { name: 'feature' },
      commit: { hash: HEAD },
      repository: { uuid: REPOSITORY_UUID, full_name: 'example/repository' },
    },
    author: { uuid: VIEWER_UUID, nickname: 'viewer' },
    participants: participantState === null ? [] : [{
      type: 'participant',
      user: { uuid: VIEWER_UUID, nickname: 'viewer' },
      role: 'PARTICIPANT',
      approved: participantState === 'approved',
      state: participantState,
    }],
    created_on: '2026-08-01T00:00:00Z',
    updated_on: '2026-08-02T00:00:00Z',
  };
}

function entry(id: string, line: number) {
  return {
    happierCommentId: id,
    expectedServerRevision: 1,
    anchor: { kind: 'line' as const, filePath: 'src/index.ts', line, side: 'after' as const },
    snapshot: {
      kind: 'text' as const,
      selectedLines: ['const value = true;'],
      beforeContext: [],
      afterContext: [],
      selectedLinesHash: 'selected',
      contextWindowHash: 'context',
      capturedAt: 1,
      fileLength: 20,
      source: 'diffSide' as const,
      commitSha: HEAD,
      isUncommitted: false,
      isUntracked: false,
      truncated: false,
      hasBidiControls: false,
      likelyMinified: false,
      diffContext: { side: 'after' as const, baseSha: BASE, headSha: HEAD },
    },
    body: `Comment ${id}`,
  };
}

function summaryEntry(id: string) {
  return {
    ...entry(id, 1),
    anchor: { kind: 'workspace' as const, workspaceId: 'workspace-review' },
  };
}

function plan(input: Readonly<{
  entries?: ReviewCommentPublicationPlanV1['entries'];
  verdict?: ReviewCommentPublicationPlanV1['verdict'];
}> = {}): ReviewCommentPublicationPlanV1 {
  return {
    target: {
      providerId: 'bitbucket',
      configuredAccountId: 'account-1',
      entryRef: {
        sourceId: 'happier.scm.forge.bitbucket/bitbucket-forge',
        kindId: LOCAL_REF.kindId,
        collisionScope: LOCAL_REF.collisionScope,
        entryId: LOCAL_REF.entryId,
      },
      subtarget: null,
    },
    baseRevision: BASE,
    headRevision: HEAD,
    entries: input.entries ?? [entry('comment-1', 12), entry('comment-2', 18)],
    verdict: input.verdict === undefined
      ? { kind: 'requestChanges', body: 'Please address these findings.' }
      : input.verdict,
  };
}

function request(publicationPlan: ReviewCommentPublicationPlanV1) {
  return {
    v: 1,
    instance: configuredInstance(),
    localRef: LOCAL_REF,
    lastKnownLocator: LAST_KNOWN_LOCATOR,
    publicationPlan,
  };
}

function withClaim(
  context: PluginInvocationContext,
  publicationPlan: ReviewCommentPublicationPlanV1,
  disposition: 'dispatch' | 'reconcile' = 'dispatch',
  settlementError?: Error,
  priorResult?: ReviewCommentPublicationResultV1,
  settlements?: unknown[],
  entryInstructions?: ReviewCommentClaimPublicationDispatchResponseV1['instructions']['entries'],
): PluginInvocationContext {
  return {
    ...context,
    services: {
      ...context.services,
      actions: {
        execute: async (actionId: string, actionInput: unknown) => {
          expect(actionId).toBe('reviews.comments.claimPublicationDispatch');
          if (typeof actionInput === 'object' && actionInput !== null && 'settlement' in actionInput) settlements?.push(actionInput.settlement);
          if (settlementError !== undefined
            && typeof actionInput === 'object'
            && actionInput !== null
            && 'settlement' in actionInput
            && actionInput.settlement !== undefined) {
            throw settlementError;
          }
          return {
            disposition,
            dispatchToken: disposition === 'dispatch' ? 'dispatch-token-1' : null,
            publicationPlanId: 'P'.repeat(43),
            entries: publicationPlan.entries.map((candidate, index) => ({
              happierCommentId: candidate.happierCommentId,
              publicationCorrelationId: String.fromCharCode(65 + index).repeat(43),
              ...(candidate.replyToCommentId === undefined ? {} : { replyToCorrelationId: 'R'.repeat(43) }),
            })),
            verdict: publicationPlan.verdict === null
              ? null
              : { publicationCorrelationId: 'V'.repeat(43) },
            instructions: {
              entries: entryInstructions ?? publicationPlan.entries.map(() => priorResult === undefined ? disposition : 'confirmed'),
              verdict: publicationPlan.verdict === null ? null : disposition,
            },
            priorResult: priorResult ?? null,
          };
        },
      },
    },
  } as PluginInvocationContext;
}

describe('Bitbucket canonical review publication', () => {
  describe('a finding found again in a later round', () => {
    const marker = (id: string) => formatReviewCommentPublicationMarkerV1('entry', id.repeat(43));
    const publish = async (comments: readonly unknown[], commentsStatus = 200) => {
      const publicationPlan = plan({ entries: [entry('comment-1', 12), { ...entry('comment-2', 18), replyToCommentId: 'comment-0' }],
        verdict: { kind: 'comment', body: 'Round 2.' } });
      const posted: Record<string, unknown>[] = [];
      const { http } = createHttpStub((url, init) => {
        if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
        if (url === PULL_REQUEST_URL) return { body: pullRequest() };
        if (!url.startsWith(`${PULL_REQUEST_URL}/comments`)) return undefined;
        if (init?.method !== 'POST') return { status: commentsStatus, body: { values: comments } };
        posted.push(init.body as Record<string, unknown>);
        return { status: 201, body: { id: 500 + posted.length } };
      });
      const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
      const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);
      return { result: await publishBitbucketPullRequestReviewAction(request(publicationPlan), context), posted };
    };

    it('is answered under the comment it already has, and a new finding gets its own', async () => {
      const { result, posted } = await publish([{ id: 70, content: { raw: `Round 1.\n\n${marker('R')}` } }]);
      expect(posted).toHaveLength(3);
      expect(posted[0]).toMatchObject({ inline: { to: 12 } });
      expect(posted[1]).toEqual({ content: { raw: `Comment comment-2\n\n${marker('B')}` }, parent: { id: '70' } });
      expect(posted[2]).toEqual({ content: { raw: expect.not.stringContaining('comment-2') } });
      expect(result).toMatchObject({ kind: 'settled', publication: { entries: [
        { outcome: { kind: 'published', externalRef: '501' } }, { outcome: { kind: 'published', externalRef: '502' } }] } });
    });

    it('goes where a new comment goes when its finding has no comment there', async () => {
      const { posted } = await publish([]);
      expect(posted[1]).toMatchObject({ inline: { to: 18 } });
      expect(posted[1]).not.toHaveProperty('parent');
    });

    it('sends nothing while the comments cannot be read', async () => {
      const { posted } = await publish([], 500);
      expect(posted).toEqual([]);
    });
  });
  it('publishes at the revision the entry read reports when Bitbucket abbreviates its commits', async () => {
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, info) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) {
        const raw = pullRequest();
        return { body: {
          ...raw,
          destination: { ...raw.destination, commit: { hash: BASE.slice(0, 12) } },
          source: { ...raw.source, commit: { hash: HEAD.slice(0, 12) },
            repository: { uuid: '{8f3f4e1d-b55d-4bd1-af79-8b8a0c8dfd7c}', full_name: 'contributor/fork' } },
        } };
      }
      if (url.endsWith(`/repository/commit/${BASE.slice(0, 12)}`)) return { body: { hash: BASE } };
      if (url.endsWith(`/contributor/fork/commit/${HEAD.slice(0, 12)}`)) return { body: { hash: HEAD } };
      if (url.startsWith(commentsUrl) && info?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && info?.method === 'POST') return { status: 201, body: { id: 702 } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const observed = await getBitbucketSourceEntry(
      createRuntime(connectedAccounts, http),
      { v: 1, instance: configuredInstance(), localRef: LOCAL_REF, lastKnownLocator: LAST_KNOWN_LOCATOR },
    );
    if (observed.kind !== 'present') throw new Error('the pull request must be readable');
    const revision = observed.snapshot.reviewRevision;
    const publicationPlan = {
      ...plan({ entries: [entry('comment-1', 12)], verdict: null }),
      baseRevision: revision?.baseSha ?? null,
      headRevision: revision?.headSha ?? null,
    };
    await expect(publishBitbucketPullRequestReviewAction(
      request(publicationPlan), withClaim(createInvocationContext(connectedAccounts, http), publicationPlan),
    )).resolves.toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '702' } }] },
    });
    expect(requests.filter((candidate) => candidate.method === 'POST')).toHaveLength(1);
  });

  it.each([
    { landed: false, summary: false, count: 2 },
    { landed: true, summary: false, count: 1 },
    { landed: false, summary: true, count: 1 },
  ])('preserves mixed reconcile entries beside a fresh verdict with marker=$landed summary=$summary count=$count', async ({ landed, summary, count }) => {
    const publicationPlan = plan({
      entries: Array.from({ length: count }, (_, index) => {
        const original = summary ? summaryEntry(`comment-${index + 1}`) : entry(`comment-${index + 1}`, 12);
        return { ...original, snapshot: { ...original.snapshot, commitSha: BASE } };
      }),
      verdict: { kind: 'comment', body: 'Review summary' },
    });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, info) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && info?.method === 'GET') return {
        body: { values: landed ? [{ id: 701, content: { raw: `<!-- happier-review-comment:v1:${'A'.repeat(43)} -->` } }] : [] },
      };
      if (url === commentsUrl && info?.method === 'POST') return { status: 201, body: { id: 702 } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const settlements: unknown[] = [];
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan, 'dispatch', undefined, undefined, settlements, Array.from({ length: count }, () => 'reconcile'));
    const expected = {
      entries: Array.from({ length: count }, () => ({ outcome: landed ? { kind: 'published', externalRef: '701' } : { kind: 'uncertain' } })),
      verdict: { outcome: { kind: 'published', externalRef: '702' } },
    };
    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context)).resolves.toMatchObject({ kind: 'settled', publication: expected });
    expect(settlements).toHaveLength(1);
    expect(settlements[0]).toMatchObject({ result: expected });
    const writes = requests.filter((candidate) => candidate.method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toMatchObject({ content: { raw: `Review summary\n\n<!-- happier-review-verdict:v1:${'V'.repeat(43)} -->` } });
    expect(requests.filter((candidate) => candidate.method === 'GET' && candidate.url.startsWith(commentsUrl))).toHaveLength(1);
  });

  it.each(['claim', 'settlement'] as const)('retains typed %s failure identity beside publication truth', async (phase) => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const error = new PluginError({ code: 'review_claim_denied', retryable: false, details: { requestId: 'request-bitbucket-publication' } });
    const { http, requests } = createHttpStub((url) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(PULL_REQUEST_URL + '/comments')) return { body: { values: [{ id: 881, content: { raw: '<!-- happier-review-comment:v1:' + 'A'.repeat(43) + ' -->' } }] } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const base = createInvocationContext(connectedAccounts, http);
    const context = phase === 'settlement' ? withClaim(base, publicationPlan, 'dispatch', error)
      : { ...base, services: { ...base.services, actions: { execute: async () => { throw error; } } } } as PluginInvocationContext;
    const publication = publishBitbucketPullRequestReviewAction(request(publicationPlan), context);
    if (phase === 'claim') {
      await expect(publication).rejects.toMatchObject({ code: error.code, details: { requestId: 'request-bitbucket-publication' } });
      return;
    }
    const result = await publication;
    expect(result).toMatchObject({ kind: 'settled', failure: { code: error.code, requestId: 'request-bitbucket-publication' } });
    if (phase === 'settlement') expect(result).toMatchObject({ settlement: 'unrecorded', publication: { entries: [{ outcome: { kind: 'published', externalRef: '881' } }] } });
    expect(requests.filter((candidate) => candidate.method !== 'GET')).toHaveLength(0);
  });

  it.each([
    ['in the summary', { kind: 'comment' as const, body: 'Two notes.' }, 2],
    ['on its own without a verdict', null, 2],
  ])('publishes a comment on several lines %s, naming them, beside the one on its line', async (_label, verdict, count) => {
    const several = { ...entry('comment-1', 12), anchor: { kind: 'range' as const, filePath: 'src/index.ts', startLine: 12, endLine: 14, side: 'after' as const } };
    const publicationPlan = plan({ entries: [several, entry('comment-2', 18)], verdict });
    const posted: { content: { raw: string }; inline?: unknown }[] = [];
    const { http } = createHttpStub((url, init) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (init?.method === 'POST') {
        posted.push(init.body as (typeof posted)[number]);
        return { status: 201, body: { id: 500 + posted.length, content: posted.at(-1)!.content } };
      }
      return { body: { values: [] } };
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);
    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context)).resolves.toMatchObject({
      kind: 'settled', publication: { entries: [{ outcome: { kind: 'published' } }, { outcome: { kind: 'published' } }] },
    });
    expect(posted).toHaveLength(count);
    const whole = posted.filter((comment) => comment.inline === undefined);
    expect(whole).toHaveLength(1);
    expect(whole[0]!.content.raw).toContain('**`src/index.ts:12-14`**\n\nComment comment-1');
  });

  it('never presents a failed canonical settlement as a recorded one', async () => {
    const invalid = entry('comment-1', 12);
    const publicationPlan = plan({
      entries: [{ ...invalid, anchor: { kind: 'file' as const, filePath: 'src/index.ts' } }],
      verdict: null,
    });
    const { http } = createHttpStub((url) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const base = createInvocationContext(connectedAccounts, http);
    const context = withClaim(
      base,
      publicationPlan,
      'dispatch',
      new Error('canonical settlement unavailable'),
    );

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        settlement: 'unrecorded',
      });
  });

  it('keeps a confirmed published reference and still re-observes when settlement fails', async () => {
    // The forge already has the comment. Losing that reference — and skipping the final exact read
    // that says what the pull request now looks like — is not a safer answer than reporting the
    // provider truth beside an explicitly unrecorded settlement.
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    let pullRequestReads = 0;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) {
        pullRequestReads += 1;
        return { body: pullRequest() };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') return { status: 201, body: { id: 881 } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(
      createInvocationContext(connectedAccounts, http),
      publicationPlan,
      'dispatch',
      new Error('canonical settlement unavailable'),
    );

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        settlement: 'unrecorded',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '881' } }] },
      });
    // Exactly one outward write, and the mandatory post-mutation observation still ran.
    expect(requests.filter((candidate) => candidate.method === 'POST')).toHaveLength(1);
    expect(pullRequestReads).toBe(2);
  });

  it('reconciles a comment whose success response could not be decoded instead of failing it', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const marker = `<!-- happier-review-comment:v1:${'A'.repeat(43)} -->`;
    let commentWrites = 0;
    let commentReads = 0;
    const { http } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        commentWrites += 1;
        // `201 Created`, with a body this build cannot parse. The comment exists.
        return { status: 201, bodyBytes: '{broken' };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        commentReads += 1;
        return {
          body: {
            values: commentReads === 1
              ? []
              : [{ id: 993, content: { raw: `landed\n\n${marker}` } }],
          },
        };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '993' } }] },
      });
    expect(commentWrites).toBe(1);
  });

  it('publishes comments in order, stops at the first failure, and marks the suffix skipped', async () => {
    const publicationPlan = plan();
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        const raw = (requestInfo.body as { content?: { raw?: string } })?.content?.raw ?? '';
        return raw.includes('A'.repeat(43))
          ? { status: 201, body: { id: 101 } }
          : { status: 403, body: { error: { message: 'forbidden' } } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    const result = await publishBitbucketPullRequestReviewAction(request(publicationPlan), context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [
          { happierCommentId: 'comment-1', outcome: { kind: 'published' } },
          { happierCommentId: 'comment-2', outcome: { kind: 'failed' } },
        ],
        verdict: { outcome: { kind: 'skippedPriorFailure' } },
      },
    });
    const writes = requests.filter((candidate) => candidate.method !== 'GET');
    expect(writes.map((candidate) => candidate.url)).toEqual([commentsUrl, commentsUrl]);
  });

  it('submits changes requested last and confirms the viewer participant state', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)] });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const verdictUrl = `${PULL_REQUEST_URL}/request-changes`;
    let pullRequestReads = 0;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) {
        pullRequestReads += 1;
        return { body: pullRequest(pullRequestReads > 1 ? 'changes_requested' : null) };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') return { status: 201, body: { id: 101 } };
      if (url === verdictUrl) {
        return { status: 200, body: pullRequest('changes_requested').participants[0] };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    const result = await publishBitbucketPullRequestReviewAction(request(publicationPlan), context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [{ outcome: { kind: 'published' } }],
        verdict: { outcome: { kind: 'published' } },
      },
    });
    expect(requests.filter((candidate) => candidate.method !== 'GET').map((candidate) => candidate.url))
      .toEqual([commentsUrl, commentsUrl, verdictUrl]);
  });

  it('reconciles an ambiguous comment response by exact marker without writing again', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    let commentWrites = 0;
    let commentReads = 0;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        commentWrites += 1;
        return { status: 502, body: { error: { message: 'answer lost' } } };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        commentReads += 1;
        return {
          body: {
            values: commentReads === 1
              ? []
              : [{ id: 991, content: { raw: `landed\n\n<!-- happier-review-comment:v1:${'A'.repeat(43)} -->` } }],
          },
        };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '991' } }] },
      });
    expect(commentWrites).toBe(1);
    expect(requests.filter((candidate) => candidate.url === commentsUrl && candidate.method === 'POST'))
      .toHaveLength(1);
  });

  it('finds an existing publication marker on a later comment page before writing', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const pageTwoUrl = `${commentsUrl}?page=2&pagelen=100`;
    const marker = `<!-- happier-review-comment:v1:${'A'.repeat(43)} -->`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url === pageTwoUrl && requestInfo?.method === 'GET') {
        return { body: { values: [{ id: 991, content: { raw: `landed\n\n${marker}` } }] } };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        return { body: { values: [], next: pageTwoUrl } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '991' } }] },
      });
    expect(requests.filter((candidate) => candidate.url.startsWith(commentsUrl)))
      .toHaveLength(2);
    expect(requests.some((candidate) => candidate.method === 'POST')).toBe(false);
  });

  it('keeps duplicate exact markers uncertain and emits no provider write', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const exactMarker = `<!-- happier-review-comment:v1:${'A'.repeat(43)} -->`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        return { body: { values: [
          { id: 991, content: { raw: `first\n\n${exactMarker}` } },
          { id: 992, content: { raw: `second\n\n${exactMarker}` } },
        ] } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
      });
    expect(requests.some((candidate) => candidate.method === 'POST')).toBe(false);
  });

  it('publishes even when the comment collection carries a row this build cannot render', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        // A deleted tombstone: Bitbucket enumerates the row, and it carries no
        // readable content. It cannot bear a marker, so it must not poison the
        // reconciliation walk — a pull request with one deleted comment is an
        // ordinary pull request, not an unreadable one.
        return { body: { values: [{ id: 777, deleted: true }] } };
      }
      if (url === commentsUrl && requestInfo?.method === 'POST') return { status: 201, body: { id: 771 } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '771' } }] },
      });
    expect(requests.filter((candidate) => candidate.method === 'POST')).toHaveLength(1);
  });

  it('fails closed when a non-deleted comment has unreadable content that could hide a marker', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        return { body: { values: [{ id: 778, deleted: false, content: { raw: 42 } }] } };
      }
      if (url === commentsUrl && requestInfo?.method === 'POST') return { status: 201, body: { id: 772 } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
      });
    expect(requests.some((candidate) => candidate.method === 'POST')).toBe(false);
  });

  it('keeps an answer-lost markerless verdict uncertain even when participant state now matches', async () => {
    const publicationPlan = plan({ entries: [], verdict: { kind: 'approve', body: 'Approved.' } });
    const verdictUrl = `${PULL_REQUEST_URL}/approve`;
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    let reads = 0;
    let verdictWrites = 0;
    const { http } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) {
        reads += 1;
        return { body: pullRequest(reads > 2 ? 'approved' : null) };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') return { status: 201, body: { id: 501 } };
      if (url === verdictUrl && requestInfo?.method === 'POST') {
        verdictWrites += 1;
        return { status: 502, body: { error: { message: 'answer lost' } } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { verdict: { outcome: { kind: 'uncertain' } } },
      });
    expect(verdictWrites).toBe(1);
  });

  it('publishes a comment verdict as the real marker-bearing summary with no participant write', async () => {
    const publicationPlan = plan({ entries: [], verdict: { kind: 'comment', body: 'General feedback.' } });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        expect((requestInfo.body as { content: { raw: string } }).content.raw)
          .toContain('General feedback.');
        return { status: 201, body: { id: 502 } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { verdict: { outcome: { kind: 'published', externalRef: '502' } } },
      });
    expect(requests.filter((candidate) => candidate.method === 'POST').map((candidate) => candidate.url))
      .toEqual([commentsUrl]);
  });

  it('reconciles an answer-lost summary by its exact verdict marker without reposting it', async () => {
    const publicationPlan = plan({ entries: [], verdict: { kind: 'comment', body: 'General feedback.' } });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    let reads = 0;
    let writes = 0;
    const { http } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        reads += 1;
        return {
          body: {
            values: reads > 1
              ? [{
                id: 503,
                content: {
                  raw: `General feedback.\n\n<!-- happier-review-verdict:v1:${'V'.repeat(43)} -->`,
                },
              }]
              : [],
          },
        };
      }
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        writes += 1;
        return { status: 502, body: { error: { message: 'answer lost' } } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { verdict: { outcome: { kind: 'published', externalRef: '503' } } },
      });
    expect(writes).toBe(1);
  });

  it('keeps a failed pre-summary reconciliation uncertain and issues no provider write', async () => {
    const publicationPlan = plan({ entries: [], verdict: { kind: 'approve', body: 'Approved.' } });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        return { status: 403, body: { error: { message: 'forbidden' } } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { verdict: { outcome: { kind: 'uncertain' } } },
      });
    expect(requests.filter((candidate) => candidate.method !== 'GET')).toHaveLength(0);
  });

  it('folds no-file entries and their markers into the explicit verdict summary', async () => {
    const publicationPlan = plan({
      entries: [summaryEntry('summary-entry')],
      verdict: { kind: 'comment', body: 'Overall summary.' },
    });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        const body = (requestInfo.body as { content: { raw: string } }).content.raw;
        expect(body).toContain(`<!-- happier-review-comment:v1:${'A'.repeat(43)} -->`);
        expect(body).toContain(`<!-- happier-review-verdict:v1:${'V'.repeat(43)} -->`);
        return { status: 201, body: { id: 504 } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: {
          entries: [{ outcome: { kind: 'published', externalRef: '504' } }],
          verdict: { outcome: { kind: 'published', externalRef: '504' } },
        },
      });
  });

  it('rejects a no-file entry without an explicit verdict before claim or write', async () => {
    const publicationPlan = plan({ entries: [summaryEntry('summary-entry')], verdict: null });
    let claims = 0;
    const { http, requests } = createHttpStub((url) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const base = createInvocationContext(connectedAccounts, http);
    const context = {
      ...base,
      services: {
        ...base.services,
        actions: { execute: async () => { claims += 1; throw new Error('must not claim'); } },
      },
    } as PluginInvocationContext;

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({ kind: 'rejected', reason: 'unsupported_anchor' });
    expect(claims).toBe(0);
    expect(requests.filter((candidate) => candidate.method !== 'GET')).toHaveLength(0);
  });

  it('reconciles all folded entry and verdict markers to the same summary comment', async () => {
    const publicationPlan = plan({
      entries: [summaryEntry('summary-entry')],
      verdict: { kind: 'comment', body: 'Overall summary.' },
    });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const body = [
      `Comment summary-entry\n\n<!-- happier-review-comment:v1:${'A'.repeat(43)} -->`,
      `Overall summary.\n\n<!-- happier-review-verdict:v1:${'V'.repeat(43)} -->`,
    ].join('\n\n');
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        return { body: { values: [{ id: 505, content: { raw: body } }] } };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(
      createInvocationContext(connectedAccounts, http),
      publicationPlan,
      'reconcile',
    );

    await expect(publishBitbucketPullRequestReviewAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: {
          entries: [{ outcome: { kind: 'published', externalRef: '505' } }],
          verdict: { outcome: { kind: 'published', externalRef: '505' } },
        },
      });
    expect(requests.filter((candidate) => candidate.method !== 'GET')).toHaveLength(0);
  });

  it('declares the candidate publication Action id', () => {
    expect(BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.submitReview).toBe('pull-request-submit-review');
    expect(BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.createReviewComment)
      .toBe('pull-request-review-comment-create');
    expect(BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.replyToReviewComment)
      .toBe('pull-request-thread-reply');
  });

  it('registers all three canonical Reviews publication Actions in the source manifest', () => {
    const ids = new Set(PLUGIN_MANIFEST.contributes.actions.map((action) => action.id));
    for (const id of [
      BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.submitReview,
      BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.createReviewComment,
      BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.replyToReviewComment,
    ]) expect(ids.has(id)).toBe(true);
  });

  it.each(['fresh', 'confirmed', 'reconcile'] as const)('settles a %s standalone comment whose snapshot cannot project', async (state) => {
    const original = entry('comment-1', 12);
    const publicationPlan = plan({ entries: [{ ...original, snapshot: { ...original.snapshot, commitSha: BASE } }], verdict: null });
    const { http, requests } = createHttpStub((url, info) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(`${PULL_REQUEST_URL}/comments`) && info?.method === 'GET') return { body: { values: [] } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const priorResult: ReviewCommentPublicationResultV1 = {
      publicationPlanId: 'P'.repeat(43),
      entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: 'A'.repeat(43), outcome: { kind: 'published', externalRef: '701' } }],
      verdict: { kind: 'notRequested' },
    };
    const settlements: unknown[] = [];
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan, state === 'fresh' ? 'dispatch' : 'reconcile', undefined, state === 'confirmed' ? priorResult : undefined, settlements);
    const outcome = state === 'confirmed' ? priorResult.entries[0]!.outcome
      : state === 'reconcile' ? { kind: 'uncertain' } : { kind: 'failed', code: 'anchor_unresolvable' };
    await expect(createBitbucketPullRequestReviewCommentAction(request(publicationPlan), context)).resolves.toMatchObject({ kind: 'settled', publication: { entries: [{ outcome }] } });
    expect(settlements).toEqual([expect.objectContaining({ result: expect.objectContaining({ entries: [expect.objectContaining({ outcome })] }) })]);
    expect(requests.filter((candidate) => candidate.method !== 'GET')).toHaveLength(0);
  });

  it('publishes one pinned standalone comment through the canonical claim', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') return { body: { values: [] } };
      if (url === commentsUrl && requestInfo?.method === 'POST') return { status: 201, body: { id: 701 } };
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(createBitbucketPullRequestReviewCommentAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '701' } }] },
      });
    expect(requests.filter((candidate) => candidate.method === 'POST')).toHaveLength(1);
  });

  it.each([
    { mode: 'standalone', side: 'after', line: 12, capturedHead: HEAD, status: 200, code: null, reads: 1 },
    { mode: 'batch', side: 'after', line: 12, capturedHead: HEAD, status: 200, code: null, reads: 1 },
    { mode: 'standalone', side: 'after', line: 13, capturedHead: HEAD, status: 200, code: 'anchor_unresolvable', reads: 1 },
    { mode: 'standalone', side: 'before', line: 11, capturedHead: HEAD, status: 200, code: 'anchor_unresolvable', reads: 0 },
    { mode: 'standalone', side: 'after', line: 12, capturedHead: '4'.repeat(40), status: 200, code: 'anchor_unresolvable', reads: 0 },
    { mode: 'standalone', side: 'after', line: 12, capturedHead: HEAD, status: 403, code: 'insufficient-scope', reads: 1 },
    { mode: 'batch', side: 'after', line: 12, capturedHead: HEAD, status: 404, code: 'route-not-found', reads: 1 },
    { mode: 'standalone', side: 'after', line: 1, capturedHead: HEAD, status: 200, code: 'anchor_unresolvable', reads: 1, hunk: '@@ -1,1 +0,2 @@' },
  ] as const)(
    'settles a $mode $side anchor at $line from the exact repository diff ($status, $code, captured head $capturedHead)',
    async scenario => {
      const { mode, side, line, capturedHead, status, code, reads } = scenario;
      const first = entry('comment-1', line);
      const captured = {
        ...first,
        anchor: { ...first.anchor, side },
        snapshot: {
          ...first.snapshot,
          diffContext: { ...first.snapshot.diffContext, baseSha: '3'.repeat(40), headSha: capturedHead, side },
        },
      };
      const publicationPlan = plan({
        entries: mode === 'batch'
          ? [captured, { ...captured, happierCommentId: 'comment-2', anchor: { ...captured.anchor, line: 11 } }]
          : [captured],
        verdict: null,
      });
      const commentsUrl = `${PULL_REQUEST_URL}/comments`;
      const repositoryUrl = PULL_REQUEST_URL.split('/pullrequests/')[0];
      const diffUrl = `${repositoryUrl}/diff/${HEAD}..${BASE}?topic=true`;
      let nextCommentId = 701;
      const { http, requests } = createHttpStub((url, info) => {
        if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
        if (url === PULL_REQUEST_URL) return { body: pullRequest() };
        if (url === diffUrl) return {
          status,
          bodyBytes: [
            'diff --git a/src/index.ts b/src/index.ts',
            '--- a/src/index.ts',
            '+++ b/src/index.ts',
            'hunk' in scenario ? scenario.hunk : '@@ -11,1 +11,2 @@',
            ' const ready = true;',
            '+const value = true;',
            '',
          ].join('\n'),
        };
        if (url.startsWith(commentsUrl) && info?.method === 'GET') return { body: { values: [] } };
        if (url === commentsUrl && info?.method === 'POST') return { status: 201, body: { id: nextCommentId++ } };
        return undefined;
      });
      const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
      const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);
      const publish = mode === 'batch' ? publishBitbucketPullRequestReviewAction : createBitbucketPullRequestReviewCommentAction;

      const expected = code === null
        ? publicationPlan.entries.map((_, index) => ({ kind: 'published', externalRef: String(701 + index) }))
        : [{ kind: 'failed', code }, ...(mode === 'batch' ? [{ kind: 'skippedPriorFailure' }] : [])];
      const result = await publish(request(publicationPlan), context);
      expect(result).toMatchObject({ kind: 'settled', publication: { entries: expected.map(outcome => ({ outcome })) } });
      if (status !== 200) expect(result).toMatchObject({ failure: { code } });
      expect(requests.filter(candidate => new URL(candidate.url).pathname.includes('/diff')))
        .toEqual(reads === 0 ? [] : [expect.objectContaining({ url: diffUrl, method: 'GET', redirect: 'error' })]);
      const writes = requests.filter(candidate => candidate.method === 'POST');
      expect(writes).toEqual(code === null
        ? publicationPlan.entries.map(candidate => expect.objectContaining({
          url: commentsUrl,
          body: expect.objectContaining({ inline: { path: 'src/index.ts', to: candidate.anchor.kind === 'line' ? candidate.anchor.line : 0 } }),
        }))
        : []);
    },
  );

  it('preserves the exact account admission failure for standalone publication', async () => {
    const publicationPlan = plan({ entries: [entry('comment-1', 12)], verdict: null });
    const { http } = createHttpStub(() => undefined);
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1', materializationError: new Error('reauth required') }],
    });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(createBitbucketPullRequestReviewCommentAction(request(publicationPlan), context))
      .resolves.toMatchObject({
        kind: 'rejected',
        reason: 'admission_failed',
        failure: { class: 'authentication', code: 'account-materialization-failed' },
      });
  });

  it('preflights and publishes one unversioned reply beneath its exact parent', async () => {
    const publicationPlan: ReviewCommentPublicationPlanV1 = {
      ...plan({ entries: [entry('reply-1', 12)], verdict: null }),
      target: {
        ...plan().target,
        subtarget: { kindId: 'review-comment', targetId: '55' },
      },
      baseRevision: null,
      headRevision: null,
    };
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const marker = formatReviewCommentPublicationMarkerV1('entry', 'A'.repeat(43));
    let replyPosted = false;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest() };
      if (url === `${commentsUrl}/55`) return { body: { id: 55, content: { raw: 'parent' } } };
      if (url.startsWith(`${commentsUrl}?`) && requestInfo?.method === 'GET') {
        return { body: { values: [
          { id: 700, parent: { id: 56 }, content: { raw: marker } },
          ...(replyPosted ? [{ id: 702, parent: { id: 55 }, content: { raw: marker } }] : []),
        ] } };
      }
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        expect(requestInfo.body).toMatchObject({ parent: { id: '55' } });
        replyPosted = true;
        return { status: 201, body: {} };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    await expect(replyToBitbucketPullRequestReviewCommentAction({
      ...request(publicationPlan),
      parentCommentId: '55',
    }, context)).resolves.toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '702' } }] },
    });
    expect(requests.filter((candidate) => candidate.method === 'POST')).toHaveLength(1);
  });

  it('walks PR comments once across 10 inline comments + approve verdict and eliminates the duplicate final PR observe', async () => {
    const entries = Array.from({ length: 10 }, (_, index) => entry(`comment-${index + 1}`, 10 + index));
    const publicationPlan = plan({
      entries,
      verdict: { kind: 'approve', body: 'Looks good.' },
    });
    const commentsUrl = `${PULL_REQUEST_URL}/comments`;
    const pageTwoUrl = `${commentsUrl}?page=2&pagelen=100`;
    const approveUrl = `${PULL_REQUEST_URL}/approve`;
    let approved = false;
    let nextCommentId = 300;
    const { http, requests } = createHttpStub((url, requestInfo) => {
      if (url.endsWith('/2.0/user')) return { body: { uuid: VIEWER_UUID } };
      if (url === PULL_REQUEST_URL) return { body: pullRequest(approved ? 'approved' : null) };
      if (url === pageTwoUrl && requestInfo?.method === 'GET') {
        return { body: { values: [{ id: 20, content: { raw: 'Existing page 2 comment' } }] } };
      }
      if (url.startsWith(commentsUrl) && requestInfo?.method === 'GET') {
        return { body: { values: [{ id: 10, content: { raw: 'Existing page 1 comment' } }], next: pageTwoUrl } };
      }
      if (url === commentsUrl && requestInfo?.method === 'POST') {
        nextCommentId += 1;
        return { status: 201, body: { id: nextCommentId } };
      }
      if (url === approveUrl && requestInfo?.method === 'POST') {
        approved = true;
        return { status: 200, body: pullRequest('approved').participants[0] };
      }
      return undefined;
    });
    const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
    const context = withClaim(createInvocationContext(connectedAccounts, http), publicationPlan);

    const result = await publishBitbucketPullRequestReviewAction(request(publicationPlan), context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: entries.map((_entry, index) => ({ outcome: { kind: 'published', externalRef: String(301 + index) } })),
        verdict: { outcome: { kind: 'published', externalRef: '311' } },
      },
      observation: { kind: 'present' },
    });
    const commentGets = requests.filter((candidate) => candidate.method === 'GET' && candidate.url.startsWith(commentsUrl));
    const prGets = requests.filter((candidate) => candidate.method === 'GET' && candidate.url === PULL_REQUEST_URL);
    const nonUserRequests = requests.filter((candidate) => !candidate.url.endsWith('/2.0/user'));
    expect(commentGets).toHaveLength(2);
    expect(prGets).toHaveLength(3);
    expect(nonUserRequests).toHaveLength(17);
  });
});
