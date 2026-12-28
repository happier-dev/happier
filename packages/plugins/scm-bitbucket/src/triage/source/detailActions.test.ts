import { MAX_TRIAGE_TEXT_UTF8_BYTES_V1, projectTriagePrepareReviewWorkspaceInputV1, type TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import {
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  isExternalActionResultWithinResponseEnvelopeLimitV1,
  measureExternalActionResultResponseEnvelopeUtf8BytesV1,
  type ActionsService,
} from '@happier-dev/plugin-sdk/actions';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPullRequestComparisonPageReader,
  readPullRequestComparison,
} from '../../../../../../apps/cli/src/scm/comparisons/readPullRequestComparisonPage.js';

import currentUser from '../fixtures/currentUser.json' with { type: 'json' };
import pullRequestSelf from '../fixtures/pullRequestSelf.json' with { type: 'json' };

import { encodeBitbucketConfiguration } from '../instance.js';
import { normalizeBitbucketWebhookDelivery } from '../../events.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE } from './descriptor.js';
import {
  listBitbucketActivity,
  listBitbucketBuilds,
  listBitbucketComments,
  readBitbucketDiff,
  readBitbucketOverview,
} from './detailActions.js';
import {
  BitbucketActivityResultV1Schema,
  BitbucketBuildsResultV1Schema,
  BitbucketCommentsResultV1Schema,
  BitbucketDiffInputV1Schema,
  BitbucketDiffResultV1Schema,
  BitbucketOverviewResultV1Schema,
} from './detailContracts.js';
import { prepareBitbucketReviewWorkspace } from './prepareReviewWorkspace.js';
import {
  accountRef,
  createConnectedAccountsStub,
  createHttpStub,
  createInvocationContext,
  type StubReply,
} from './testSupport.js';

// Hosted capture has no checkout and must never consult the local Git process.
vi.mock('../../../../../../apps/cli/src/scm/checkpoints/gitCheckpointDiffOutput.js', () => ({
  readGitCheckpointDiffOutput: () => { throw new Error('Hosted capture attempted a local Git read'); },
}));

const WORKSPACE_UUID = '{4b2f0e6c-8a71-4f2e-9d51-6c3b70a19d44}';
const REPOSITORY_UUID = '{1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9}';
const COLLISION_SCOPE = `bitbucket:${REPOSITORY_UUID}`;
const ENTRY_ID = '42';
const PULL_REQUEST_URL = 'https://api.bitbucket.org/2.0/repositories'
  + `/${encodeURIComponent(WORKSPACE_UUID)}/repository/pullrequests/${ENTRY_ID}`;

/**
 * The exact pull-request body a given repository owns, addressed through the locator's slug.
 *
 * Every subresource route below is addressed by that MUTABLE slug, so the entity read is the only
 * thing that can say which immutable repository the panel is actually looking at.
 */
function provenPullRequest(repositoryUuid: string = REPOSITORY_UUID) {
  const body = structuredClone(pullRequestSelf);
  for (const side of [body.source, body.destination]) {
    side.repository.uuid = repositoryUuid;
    side.repository.name = 'repository';
    side.repository.full_name = 'example/repository';
  }
  return body;
}

function configurationToken(workspaceUuid: string): string {
  const encoded = encodeBitbucketConfiguration({ v: 1, workspaceUuid });
  if (!encoded.ok) throw new Error('fixture configuration must encode');
  return encoded.token;
}

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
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
    configuration: { v: 1, token: configurationToken(WORKSPACE_UUID) },
  } as TriageConfiguredSourceInstanceV1;
}

function planeInput(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    v: 1,
    instance: configuredInstance(),
    localRef: { kindId: 'pull-request', collisionScope: COLLISION_SCOPE, entryId: ENTRY_ID },
    lastKnownLocator: { v: 1, routingToken: 'example/repository' },
    ...overrides,
  };
}

function harness(route: (url: string) => StubReply | undefined) {
  // The case's own routes win; the selected repository answers the entity proof every plane owes
  // before it addresses a slug-scoped subresource.
  const { http, requests } = createHttpStub((url) => (
    route(url) ?? (url === PULL_REQUEST_URL ? { body: provenPullRequest() } : undefined)
  ));
  const { connectedAccounts } = createConnectedAccountsStub({
    accounts: [{ accountId: 'account-1' }],
  });
  return { context: createInvocationContext(connectedAccounts, http), requests };
}

/** A Bitbucket collection envelope, with or without a following page. */
function envelope(values: readonly unknown[], next?: string): StubReply {
  return { body: { pagelen: 25, page: 1, values, ...(next === undefined ? {} : { next }) } };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the mounted Bitbucket detail lifetime', () => {
  it('propagates caller cancellation through account materialization', async () => {
    const { connectedAccounts: baseAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    const connectedAccounts = {
      ...baseAccounts,
      async materializeListedAccount(
        _request: unknown,
        options?: Readonly<{ signal?: AbortSignal }>,
      ) {
        return await new Promise<never>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(options.signal?.reason);
          }, { once: true });
        });
      },
    } as typeof baseAccounts;
    const { http } = createHttpStub(() => undefined);
    const caller = new AbortController();
    const settling = readBitbucketOverview(
      planeInput(),
      createInvocationContext(connectedAccounts, http, caller.signal),
    );
    caller.abort(new DOMException('The mounted reader was closed.', 'AbortError'));

    const settled = BitbucketOverviewResultV1Schema.parse(await settling);
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') return;
    expect(settled.failure).toMatchObject({
      class: 'transient',
      code: 'invocation-cancelled',
    });
  });
});

/* -------------------------------------------------------------------- builds */

describe('Bitbucket builds plane', () => {
  const STATUS = Object.freeze({
    uuid: '{7c0d1e2f-3a4b-4c5d-8e9f-0a1b2c3d4e5f}',
    key: 'PIPELINE',
    name: 'Pipeline #12',
    state: 'FAILED',
    description: 'One step failed',
    url: 'https://bitbucket.org/example/repository/pipelines/results/12',
    created_on: '2026-08-01T00:00:00Z',
    updated_on: '2026-08-01T00:05:00Z',
  });

  it('publishes a rollup only when the page it read is the whole status collection', async () => {
    const complete = harness((url) => (
      url.includes('/pullrequests/42/statuses') ? envelope([STATUS]) : undefined
    ));
    const settled = BitbucketBuildsResultV1Schema.parse(
      await listBitbucketBuilds(planeInput(), complete.context),
    );
    if (settled.kind !== 'builds') throw new Error('the builds page must settle');
    expect(settled.failingCount).toBe(1);
    expect(settled.runningCount).toBe(0);
    expect(settled.passingCount).toBe(0);
  });

  it('omits every build count rather than zeroing one over a partial collection', async () => {
    const partial = harness((url) => (
      url.includes('/pullrequests/42/statuses')
        ? envelope(
          [{ ...STATUS, state: 'SUCCESSFUL' }],
          'https://api.bitbucket.org/2.0/repositories'
            + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
            + '/pullrequests/42/statuses?page=2&pagelen=100',
        )
        : undefined
    ));
    const settled = BitbucketBuildsResultV1Schema.parse(
      await listBitbucketBuilds(planeInput(), partial.context),
    );
    if (settled.kind !== 'builds') throw new Error('the builds page must settle');
    // The row is real and stays; the counts are not, because the unread page may
    // hold the failure. `0 failing` here is a number a reviewer would act on.
    expect(settled.rows).toHaveLength(1);
    expect(settled).not.toHaveProperty('failingCount');
    expect(settled).not.toHaveProperty('runningCount');
    expect(settled).not.toHaveProperty('passingCount');
    expect(settled.continuation).toBeTypeOf('string');
  });

  it('counts a stopped build in none of the three states', async () => {
    const stopped = harness((url) => (
      url.includes('/pullrequests/42/statuses')
        ? envelope([{ ...STATUS, state: 'STOPPED' }])
        : undefined
    ));
    const settled = BitbucketBuildsResultV1Schema.parse(
      await listBitbucketBuilds(planeInput(), stopped.context),
    );
    if (settled.kind !== 'builds') throw new Error('the builds page must settle');
    expect(settled.failingCount).toBe(0);
    expect(settled.runningCount).toBe(0);
    expect(settled.passingCount).toBe(0);
  });

  it('omits totals when a native status could not be projected', async () => {
    const seam = harness(url => url.includes('/pullrequests/42/statuses')
      ? envelope([{ ...STATUS, state: 'SUCCESSFUL' }, { state: 'FAILED' }])
      : undefined);
    const settled = BitbucketBuildsResultV1Schema.parse(await listBitbucketBuilds(planeInput(), seam.context));
    if (settled.kind !== 'builds') throw new Error('the valid status row remains available');
    expect(settled.rows).toHaveLength(1);
    expect(settled.omittedRowCount).toBe(1);
    expect(settled).not.toHaveProperty('failingCount');
    expect(settled).not.toHaveProperty('runningCount');
    expect(settled).not.toHaveProperty('passingCount');
  });
});

/* ------------------------------------------------------------------ comments */

describe('Bitbucket comments plane', () => {
  it('reports an omitted resolution field as unknown, never as unresolved', async () => {
    const seam = harness((url) => (
      url.includes('/pullrequests/42/comments')
        ? envelope([
          // A deployment that does not carry comment resolution omits the key.
          { id: 1, content: { raw: 'silent' }, created_on: '2026-08-01T00:00:00Z' },
          // One that does, and the thread is open.
          { id: 2, content: { raw: 'open' }, resolution: null },
          // One that does, and the thread is resolved.
          { id: 3, content: { raw: 'closed' }, resolution: { user: { display_name: 'A' } } },
        ])
        : undefined
    ));
    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), seam.context),
    );
    if (settled.kind !== 'comments') throw new Error('the comments page must settle');
    expect(settled.rows.map((row) => row.resolution)).toEqual([
      'unknown',
      'unresolved',
      'resolved',
    ]);
  });

  it('keeps a reply attached to the comment it answers', async () => {
    const seam = harness((url) => (
      url.includes('/pullrequests/42/comments')
        ? envelope([
          { id: 1, content: { raw: 'root' } },
          { id: 2, content: { raw: 'reply' }, parent: { id: 1 } },
        ])
        : undefined
    ));
    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), seam.context),
    );
    if (settled.kind !== 'comments') throw new Error('the comments page must settle');
    expect(settled.rows[0]).not.toHaveProperty('parentId');
    expect(settled.rows[1]?.parentId).toBe('1');
  });

  it('requests the declared 30-record window and follows only the opaque next link', async () => {
    const nextUrl = 'https://api.bitbucket.org/2.0/repositories'
      + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
      + '/pullrequests/42/comments?page=2&pagelen=30';
    const seam = harness((url) => (
      url.includes('/pullrequests/42/comments')
        ? (url === nextUrl
          ? envelope([{ id: 9, content: { raw: 'second page' } }])
          : envelope([{ id: 1, content: { raw: 'first page' } }], nextUrl))
        : undefined
    ));

    const first = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), seam.context),
    );
    if (first.kind !== 'comments') throw new Error('the comments page must settle');
    expect(seam.requests.find((request) => request.url.includes('/comments'))?.url)
      .toContain('pagelen=30');
    expect(first.continuation).toBeTypeOf('string');

    const second = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput({ continuation: first.continuation }), seam.context),
    );
    if (second.kind !== 'comments') throw new Error('the second comments page must settle');
    expect(second.rows.map((row) => row.body)).toEqual(['second page']);
    // The opaque link is followed byte-for-byte, never rebuilt.
    expect(seam.requests.map((request) => request.url)).toContain(nextUrl);
    expect(second.continuation).toBeUndefined();
  });

  it('does not mint a continuation when the provider next contradicts the declared geometry', async () => {
    const nextUrl = 'https://api.bitbucket.org/2.0/repositories'
      + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
      + '/pullrequests/42/comments?page=2&pagelen=10';
    const seam = harness((url) => (
      url.includes('/pullrequests/42/comments')
        ? envelope([{ id: 1, content: { raw: 'first page' } }], nextUrl)
        : undefined
    ));

    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), seam.context),
    );
    if (settled.kind !== 'comments') throw new Error('the comments page must settle');
    expect(settled.continuation).toBeUndefined();
    expect(settled.incomplete).toBe('continuationUnavailable');
  });

  it('drops a next link outside the Cloud API base instead of following it', async () => {
    const seam = harness((url) => (
      url.includes('/pullrequests/42/comments')
        ? envelope(
          [{ id: 1, content: { raw: 'only page' } }],
          'https://api.bitbucket.org.evil.invalid/2.0/repositories/x/y/pullrequests/42/comments?page=2',
        )
        : undefined
    ));
    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), seam.context),
    );
    // The walker rejects the untrusted link before the page can be published, so
    // the panel is told the read failed rather than shown a finished collection.
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('untrusted-next-link');
    expect(seam.requests.every((request) => request.url.startsWith('https://api.bitbucket.org/')))
      .toBe(true);
  });
});

describe('Bitbucket detail continuation admission', () => {
  it('reads an unsigned versioned position through the admitted comments route', async () => {
    const nextUrl = `${PULL_REQUEST_URL}/comments?page=2&pagelen=30`;
    const seam = harness((url) => url === nextUrl
      ? envelope([{ id: 2, content: { raw: 'continued page' } }])
      : undefined);
    // SIMPLIFY-CHALLENGE-1106 #7: the invocation owns credentials; paging is plain data.
    const settled = BitbucketCommentsResultV1Schema.parse(await listBitbucketComments(
      planeInput({ continuation: JSON.stringify({ v: 1, nextUrl }) }), seam.context,
    ));
    expect(settled.kind).toBe('comments');
    if (settled.kind !== 'comments') throw new Error('expected the continued comments page');
    expect(settled.rows.map((comment) => comment.body)).toEqual(['continued page']);
    expect(seam.requests.map(({ url }) => url)).toEqual([PULL_REQUEST_URL, nextUrl]);
  });

  it.each([
    { v: 1, nextUrl: `${PULL_REQUEST_URL.replace('/42', '/99')}/comments?page=7&pagelen=30` },
    { v: 1, nextUrl: `${PULL_REQUEST_URL}/comments?page=7&pagelen=10` },
    { v: 2, nextUrl: `${PULL_REQUEST_URL}/comments?page=7&pagelen=30` },
  ])('refuses an unsupported route, page geometry, or version: %j', async (payload) => {
    const seam = harness(() => undefined);
    const forged = JSON.stringify(payload);
    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput({ continuation: forged }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('detail-continuation-unreadable');
    expect(seam.requests).toHaveLength(0);
  });

  it('refuses a supplied continuation naming a host outside the Cloud API base', async () => {
    const seam = harness(() => undefined);
    // A continuation is caller-supplied input on the way IN: without this gate a
    // hostile or corrupted token aims the materialized credential at that host.
    const forged = JSON.stringify({
      v: 1,
      nextUrl: 'https://api.bitbucket.org.evil.invalid/2.0/repositories/x/y/pullrequests/42/comments',
    });
    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput({ continuation: forged }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('detail-continuation-unreadable');
    expect(seam.requests).toHaveLength(0);
  });

  it('refuses a malformed continuation', async () => {
    const seam = harness(() => undefined);
    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput({ continuation: 'not-a-token' }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    expect(seam.requests).toHaveLength(0);
  });

  it('refuses replay of a minted comments continuation through another detail plane', async () => {
    const nextUrl = 'https://api.bitbucket.org/2.0/repositories'
      + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
      + '/pullrequests/42/comments?page=2&pagelen=30';
    const issuer = harness((url) => (
      url.includes('/pullrequests/42/comments')
        ? envelope([{ id: 1, content: { raw: 'first page' } }], nextUrl)
        : undefined
    ));
    const first = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), issuer.context),
    );
    if (first.kind !== 'comments' || first.continuation === undefined) {
      throw new Error('the comments continuation must be minted');
    }

    const replay = harness(() => undefined);
    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput({ continuation: first.continuation }), replay.context),
    );
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('detail-continuation-unreadable');
    expect(replay.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ activity */

describe('Bitbucket activity plane', () => {
  it('reads approvals, updates and comments from the one endpoint that carries them', async () => {
    const seam = harness((url) => (
      url.includes('/pullrequests/42/activity')
        ? envelope([
          { approval: { date: '2026-08-01T00:00:00Z', user: { display_name: 'Ada' } } },
          { update: { date: '2026-08-01T00:01:00Z', author: { display_name: 'Grace' } } },
          {
            comment: {
              id: 7,
              created_on: '2026-08-01T00:02:00Z',
              user: { display_name: 'Ada' },
              content: { raw: 'Looks good' },
            },
          },
        ])
        : undefined
    ));
    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), seam.context),
    );
    if (settled.kind !== 'activity') throw new Error('the activity page must settle');
    expect(settled.rows.map((row) => row.kind)).toEqual(['approval', 'update', 'comment']);
    expect(settled.rows[0]?.actor).toBe('Ada');
    expect(settled.rows[2]?.summary).toBe('Looks good');
    // The entity proof, then exactly one activity request: Bitbucket has no separate approval or
    // update route, and inventing one would be a call the provider does not answer.
    expect(seam.requests[0]?.url).toBe(PULL_REQUEST_URL);
    expect(seam.requests.filter((request) => request.url.includes('/activity'))).toHaveLength(1);
    expect(seam.requests).toHaveLength(2);
  });

  it('keeps an activity arm it does not model instead of dropping the row', async () => {
    const seam = harness((url) => (
      url.includes('/pullrequests/42/activity')
        ? envelope([{ some_future_event: { date: '2026-08-01T00:00:00Z' } }])
        : undefined
    ));
    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), seam.context),
    );
    if (settled.kind !== 'activity') throw new Error('the activity page must settle');
    const row = settled.rows[0];
    expect(row?.kind).toBe('unsupported');
    // Bitbucket's own word survives, so the stream is not quietly incomplete.
    expect(row?.rawKind).toBe('some_future_event');
    expect(settled.omittedRowCount).toBe(0);
  });

  it('preserves provider labels and comment text beyond the retired local field caps', async () => {
    const actor = 'A'.repeat(1_024);
    const summary = 'provider comment '.repeat(768);
    const seam = harness((url) => (
      url.includes('/pullrequests/42/activity')
        ? envelope([{ comment: {
          id: 7,
          created_on: '2026-08-01T00:02:00Z',
          user: { display_name: actor },
          content: { raw: summary },
        } }])
        : undefined
    ));

    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), seam.context),
    );
    if (settled.kind !== 'activity') throw new Error('the activity page must settle');
    expect(settled.rows[0]).toMatchObject({ actor, summary: summary.trim() });
    expect(settled.rows[0]).not.toHaveProperty('truncated');
    expect(seam.requests.find((request) => request.url.includes('/activity'))?.url)
      .toContain('pagelen=100');
  });

  it('fits a large activity page through the canonical Action envelope with exact omissions', async () => {
    const rowBodyLength = Math.floor(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 2);
    const values = Array.from({ length: 2 }, (_unused, index) => ({
      comment: {
        id: index + 1,
        created_on: '2026-08-01T00:02:00Z',
        user: { display_name: `Actor ${index}` },
        content: {
          raw: `${index}: ${'x'.repeat(rowBodyLength)}`,
        },
      },
    }));
    const seam = harness((url) => (
      url.includes('/pullrequests/42/activity') ? envelope(values) : undefined
    ));

    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), seam.context),
    );
    if (settled.kind !== 'activity') throw new Error('the activity page must settle');
    expect(settled.rows.length).toBeGreaterThan(0);
    expect(settled.rows.length).toBeLessThan(values.length);
    expect(settled.rows.length + settled.omittedRowCount).toBe(values.length);
    expect(settled.projectionTruncated).toBe(true);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
  });

  it('keeps rows and reports an opaque next page too large for the Action envelope', async () => {
    const nextUrl = 'https://api.bitbucket.org/2.0/repositories'
      + `/${encodeURIComponent(WORKSPACE_UUID)}/repository/pullrequests/42/activity`
      + `?pagelen=100&cursor=${'c'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES)}`;
    const seam = harness((url) => (
      url.includes('/pullrequests/42/activity')
        ? envelope([{ approval: { date: '2026-08-01T00:00:00Z' } }], nextUrl)
        : undefined
    ));

    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), seam.context),
    );
    if (settled.kind !== 'activity') throw new Error('the activity page must settle');
    expect(settled.rows).toHaveLength(1);
    expect(settled.continuation).toBeUndefined();
    expect(settled.incomplete).toBe('continuationUnavailable');
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
  });

  it('keeps an ordinary opaque next page without reporting the walk incomplete', async () => {
    const nextUrl = 'https://api.bitbucket.org/2.0/repositories'
      + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
      + '/pullrequests/42/activity?page=2&pagelen=100';
    const seam = harness((url) => (
      url.includes('/pullrequests/42/activity')
        ? envelope([{ approval: { date: '2026-08-01T00:00:00Z' } }], nextUrl)
        : undefined
    ));

    const settled = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), seam.context),
    );
    if (settled.kind !== 'activity') throw new Error('the activity page must settle');
    expect(settled.rows).toHaveLength(1);
    expect(settled.continuation).toBeTypeOf('string');
    expect(settled.incomplete).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ admission */

describe('Bitbucket detail admission', () => {
  it('refuses an entry keyed against another repository scope before any provider call', async () => {
    const seam = harness(() => undefined);
    const settled = BitbucketCommentsResultV1Schema.parse(await listBitbucketComments(planeInput({
      localRef: { kindId: 'pull-request', collisionScope: 'bitbucket:not-a-uuid', entryId: '42' },
    }), seam.context));
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('collision-scope-invalid');
    expect(seam.requests).toHaveLength(0);
  });

  it('refuses a kind this source never declared before any provider call', async () => {
    const seam = harness(() => undefined);
    const settled = BitbucketActivityResultV1Schema.parse(await listBitbucketActivity(planeInput({
      localRef: { kindId: 'issue', collisionScope: COLLISION_SCOPE, entryId: '42' },
    }), seam.context));
    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('kind-not-declared');
    expect(seam.requests).toHaveLength(0);
  });
});

/* -------------------------------------------------------------- entity proof */

describe('Bitbucket detail entity proof', () => {
  const REPLACEMENT_REPOSITORY_UUID = '{9f8e7d6c-5b4a-4938-8271-6059f8e7d6c5}';

  it('refuses a subresource read once the locator slug answers for another repository', async () => {
    // Repository A moved; repository B took its slug. The comments route is addressed by that
    // slug and its body says nothing about which repository owns it.
    const seam = harness((url) => {
      if (url === PULL_REQUEST_URL) {
        return { body: provenPullRequest(REPLACEMENT_REPOSITORY_UUID) };
      }
      if (url.includes('/pullrequests/42/comments')) {
        return envelope([{ id: 1, content: { raw: 'Comment from replacement repository B' } }]);
      }
      return undefined;
    });

    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput(), seam.context),
    );

    expect(settled.kind).toBe('unavailable');
    if (settled.kind !== 'unavailable') throw new Error('unreachable');
    expect(settled.failure.code).toBe('route-body-mismatch');
    // The entity proof runs alongside the read-only subresource GET and discards the
    // successor repository's comments before returning to the caller.
    expect(seam.requests.map((request) => request.url)).toContain(PULL_REQUEST_URL);
  });

  it('proves the entity again before a continued page, not only before the first', async () => {
    const nextUrl = 'https://api.bitbucket.org/2.0/repositories'
      + `/${encodeURIComponent(WORKSPACE_UUID)}/repository`
      + '/pullrequests/42/activity?page=2&pagelen=100';
    const issuer = harness((url) => (
      url.includes('/pullrequests/42/activity')
        ? envelope([{ approval: { date: '2026-08-01T00:00:00Z' } }], nextUrl)
        : undefined
    ));
    const first = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput(), issuer.context),
    );
    if (first.kind !== 'activity' || first.continuation === undefined) {
      throw new Error('the activity continuation must be minted');
    }

    // The continuation is bound to the route, and the route is exactly what changed hands.
    const replaced = harness((url) => {
      if (url === PULL_REQUEST_URL) {
        return { body: provenPullRequest(REPLACEMENT_REPOSITORY_UUID) };
      }
      return url === nextUrl ? envelope([{ approval: { date: '2026-08-02T00:00:00Z' } }]) : undefined;
    });
    const second = BitbucketActivityResultV1Schema.parse(
      await listBitbucketActivity(planeInput({ continuation: first.continuation }), replaced.context),
    );

    expect(second.kind).toBe('unavailable');
    if (second.kind !== 'unavailable') throw new Error('unreachable');
    expect(second.failure.code).toBe('route-body-mismatch');
    expect(replaced.requests.map((request) => request.url)).toContain(PULL_REQUEST_URL);
  });

  it('spends no provider request proving an entity for a malformed continuation', async () => {
    const seam = harness(() => undefined);
    const settled = BitbucketCommentsResultV1Schema.parse(
      await listBitbucketComments(planeInput({ continuation: 'not-a-token' }), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    expect(seam.requests).toHaveLength(0);
  });
});

describe('Bitbucket authoritative Overview and Diff planes', () => {
  it.each([
    { description: `## Fresh description\n\n${'x'.repeat(MAX_TRIAGE_TEXT_UTF8_BYTES_V1 + 1)}\n\n**Final detail**`, truncated: false },
    { description: `## Large description\n${'"\\\n🚀'.repeat(Math.ceil(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 10))}`, truncated: true },
    { description: '', truncated: false },
  ])('keeps native Overview markdown independently of list-summary bounds ($truncated)', async ({ description, truncated }) => {
    const fresh = provenPullRequest();
    fresh.summary.raw = description;
    const seam = harness((url) => {
      if (url.endsWith('/2.0/user')) return { body: currentUser };
      if (url === PULL_REQUEST_URL) return { body: fresh };
      return undefined;
    });
    const settled = BitbucketOverviewResultV1Schema.parse(await readBitbucketOverview(planeInput(), seam.context));
    expect(settled).toMatchObject({ kind: 'overview', descriptionTruncated: truncated });
    if (settled.kind !== 'overview' || settled.observation.kind !== 'present') throw new Error('expected overview');
    expect(settled.description).toBe(truncated ? description.slice(0, settled.description?.length) : description || null);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
    if (description.length > 0) {
      expect(settled.description!.length).toBeGreaterThan(settled.observation.snapshot.summary!.length);
      expect(settled.observation.snapshot.projectionTruncated).toBe(true);
    }
  });

  it('re-reads Overview from Bitbucket instead of replaying only the launch observation', async () => {
    const fresh = structuredClone(pullRequestSelf);
    fresh.title = 'Fresh provider title';
    fresh.destination.repository.name = 'repository';
    fresh.destination.repository.full_name = 'example/repository';
    const seam = harness((url) => {
      if (url.endsWith('/2.0/user')) return { body: currentUser };
      if (url.includes('/pullrequests/42')) return { body: fresh };
      return undefined;
    });
    const settled = BitbucketOverviewResultV1Schema.parse(
      await readBitbucketOverview(planeInput(), seam.context),
    );
    expect(settled.kind).toBe('overview');
    if (settled.kind !== 'overview' || settled.observation.kind !== 'present') {
      throw new Error('the fresh overview must be present');
    }
    expect(settled.observation.snapshot.title).toBe('Fresh provider title');
    expect(settled.observation.snapshot.summary).toBe(pullRequestSelf.summary.raw);
    expect(seam.requests.map((request) => request.url)).toEqual([
      'https://api.bitbucket.org/2.0/user',
      `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(WORKSPACE_UUID)}`
        + '/repository/pullrequests/42',
      // Bitbucket abbreviates both commits; each is expanded once, in the repository that holds it.
      'https://api.bitbucket.org/2.0/repositories/example-workspace/deploy-tools/commit/3f6c1a8e9b24',
      'https://api.bitbucket.org/2.0/repositories/example/repository/commit/c07d5b21f4ae',
    ]);
  });

  it('reports a failed authoritative Overview read as unavailable, never as refreshed', async () => {
    const seam = harness((url) => (
      url.endsWith('/2.0/user') ? { status: 401, body: { type: 'error' } } : undefined
    ));
    const settled = BitbucketOverviewResultV1Schema.parse(
      await readBitbucketOverview(planeInput(), seam.context),
    );
    expect(settled.kind).toBe('unavailable');
    expect(seam.requests).toHaveLength(2);
  });

  it('returns the admitted endpoints and their own patch after the pull request advances', async () => {
    const baseOid = 'b'.repeat(40);
    const headOid = 'a'.repeat(40);
    const beforeOid = 'c'.repeat(40);
    const destination = 'd'.repeat(40);
    const tip = 'e'.repeat(40);
    const admittedPullRequest = provenPullRequest();
    admittedPullRequest.destination.commit.hash = baseOid;
    admittedPullRequest.source.commit.hash = headOid;
    Object.assign(admittedPullRequest.source.repository, { links: {
      clone: [{ name: 'https', href: 'https://bitbucket.org/example/repository.git' }],
    } });
    const observation = normalizeBitbucketWebhookDelivery({ eventType: 'pullrequest:push',
      providerDeliveryId: 'original-branch-update', receivedAtMs: 1000, rawBody: new TextEncoder().encode(JSON.stringify({
        repository: admittedPullRequest.destination.repository,
        pullrequest: admittedPullRequest,
      })),
    });
    const target = observation?.payload.reviewTarget;
    const source = target?.comparisonSource;
    expect(source).toMatchObject({ kind: 'pullRequest', locator: { baseOid, headOid } });
    if (!target || source?.kind !== 'pullRequest' || !source.locator.baseOid || !source.locator.headOid || !target.occurrenceNativeRevision) {
      throw new Error('Bitbucket did not produce the admitted comparison');
    }

    const pullRequest = provenPullRequest();
    pullRequest.destination.commit.hash = destination;
    pullRequest.source.commit.hash = tip;
    const topic = `${headOid}..${baseOid}`;
    const currentTopic = `${tip}..${destination}`;
    let prepared = false;
    const { context, requests } = harness(url => {
      if (url === PULL_REQUEST_URL) return { body: prepared ? pullRequest : admittedPullRequest };
      if (url.includes(`/merge-base/${baseOid}..${destination}`)) return { body: { hash: baseOid } };
      if (url.includes(`/merge-base/${headOid}..${tip}`)) return { body: { hash: headOid } };
      if (url.includes(`/merge-base/${topic}`)) return { body: { hash: beforeOid } };
      if (url.includes(`/merge-base/${currentTopic}`)) return { body: { hash: destination } };
      if (url.includes(`/diffstat/${currentTopic}`)) {
        return envelope([{ new: { path: 'current.ts' }, status: 'added', lines_added: 1, lines_removed: 0 }]);
      }
      if (url.includes(`/diff/${currentTopic}`)) {
        return { bodyBytes: 'diff --git a/current.ts b/current.ts\n--- /dev/null\n+++ b/current.ts\n@@ -0,0 +1 @@\n+current\n' };
      }
      if (url.includes(`/diffstat/${topic}`)) {
        return envelope([
          { new: { path: 'foo bar.ts' }, old: { path: 'foo bar.ts' }, status: 'modified', lines_added: 1, lines_removed: 1 },
          { new: { path: 'foo  bar.ts' }, old: { path: 'foo  bar.ts' }, status: 'modified', lines_added: 1, lines_removed: 1 },
          { new: { path: 'new  name.ts' }, old: { path: 'old  name.ts' }, status: 'renamed', lines_added: 1, lines_removed: 1 },
          { new: { path: 'x'.repeat(MAX_TRIAGE_TEXT_UTF8_BYTES_V1 + 1) }, status: 'added', lines_added: 1, lines_removed: 0 },
        ]);
      }
      if (url.includes(`/diff/${topic}`)) {
        return { bodyBytes: [
          'diff --git "a/foo bar.ts" "b/foo bar.ts"\n--- "a/foo bar.ts"\n+++ "b/foo bar.ts"\n@@ -1 +1 @@\n-before\n+single',
          'diff --git "a/foo  bar.ts" "b/foo  bar.ts"\n--- "a/foo  bar.ts"\n+++ "b/foo  bar.ts"\n@@ -1 +1 @@\n-before\n+double',
          'diff --git "a/old  name.ts" "b/new  name.ts"\nrename from old  name.ts\nrename to new  name.ts\n--- "a/old  name.ts"\n+++ "b/new  name.ts"\n@@ -1 +1 @@\n-before\n+renamed',
        ].join('\n') + '\n' };
      }
      return undefined;
    });
    const workspace = await prepareBitbucketReviewWorkspace(projectTriagePrepareReviewWorkspaceInputV1({
      instance: configuredInstance(), entryRef: target.entryRef, lastKnownLocator: target.lastKnownLocator,
      observed: { baseSha: source.locator.baseOid, headSha: source.locator.headOid,
        nativeRevision: target.occurrenceNativeRevision, observedAtMs: 1000, pinnedOccurrence: true },
      workspace: { serverId: 'server-1', machineId: 'machine-1', rootPath: '/selected/repository' },
    }), {
      connectedAccounts: context.services.connectedAccounts, http: context.services.http, signal: context.signal,
      now: () => 1000, actions: {
        execute: async () => ({ success: true, targetPath: '/selected/repository/historical',
          branchName: `review/pr-42/${headOid}`, created: true, currentness: { kind: 'currentAtObservedHead' } }),
      } as unknown as ActionsService,
    });
    const comparison = workspace.kind === 'prepared' ? workspace.comparisonSource : null;
    expect(comparison).toMatchObject({ kind: 'pullRequest' });
    if (comparison?.kind !== 'pullRequest' || !comparison.locator.sourceAction) throw new Error('Prepare did not bind Diff');
    prepared = true;
    const result = BitbucketDiffResultV1Schema.parse(await readBitbucketDiff(comparison.locator.sourceAction.input, context));
    expect.soft(result).toMatchObject({
      kind: 'changedFiles',
      rows: [
        { path: 'foo bar.ts', diffAvailable: true, evidence: { patch: expect.stringContaining('+single') } },
        { path: 'foo  bar.ts', diffAvailable: true, evidence: { patch: expect.stringContaining('+double') } },
        { path: 'new  name.ts', previousPath: 'old  name.ts', diffAvailable: true, evidence: { patch: expect.stringContaining('+renamed') } },
      ],
      omittedRowCount: 1,
      comparison: { baseOid, headOid, beforeOid, inventory: 'incomplete', freshness: 'current' },
    });
    const captured = await readPullRequestComparison({
      source: comparison,
      readPage: createPullRequestComparisonPageReader((_action, input) => readBitbucketDiff(input, context)),
    });
    expect.soft(captured).toMatchObject({
      state: 'incomplete',
      reasons: expect.arrayContaining(['Pull-request source omitted comparison rows']),
      files: [
        { path: 'foo bar.ts', unifiedDiff: expect.stringContaining('+single') },
        { path: 'foo  bar.ts', unifiedDiff: expect.stringContaining('+double') },
        { path: 'new  name.ts', previousPath: 'old  name.ts', unifiedDiff: expect.stringContaining('+renamed') },
      ],
    });
    const liveInput = BitbucketDiffInputV1Schema.parse(comparison.locator.sourceAction.input);
    expect(await readBitbucketDiff({ ...liveInput, comparison: true }, context)).toMatchObject({
      kind: 'changedFiles',
      rows: [{ path: 'current.ts', diffAvailable: true, evidence: { patch: expect.stringContaining('+current') } }],
      comparison: { baseOid: destination, headOid: tip, beforeOid: destination, inventory: 'complete' },
    });
    expect(requests.some(request => request.url.includes(`/diff/${topic}?topic=true`))).toBe(true);
    expect(requests.filter(request => request.url.includes('/pullrequests/42/diff'))).toHaveLength(0);
  });

  it('follows the provider raw-diff redirect, keeps diffstat, and truncates the result by Action bytes', async () => {
    const oversized = `diff --git a/a.ts b/a.ts\n${'"\\\n'.repeat(4_000_000)}🚀`;
    const seam = harness((url) => {
      if (url.endsWith('/pullrequests/42/diff')) {
        return { bodyBytes: oversized };
      }
      if (url.includes('/pullrequests/42/diffstat')) {
        return envelope([{
          status: 'modified',
          lines_added: 2,
          lines_removed: 1,
          old: { path: 'src/a.ts' },
          new: { path: 'src/a.ts' },
        }]);
      }
      return undefined;
    });

    const settled = BitbucketDiffResultV1Schema.parse(
      await readBitbucketDiff(planeInput(), seam.context),
    );
    expect(settled.kind).toBe('diff');
    if (settled.kind !== 'diff') throw new Error('the diff must settle');
    expect(settled.files.map((file) => file.path)).toEqual(['src/a.ts']);
    expect(settled.raw).toMatchObject({ kind: 'available', truncated: true });
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
    if (settled.raw?.kind !== 'available') throw new Error('the raw prefix must be available');
    const nextCodePoint = Array.from(oversized.slice(settled.raw.text.length))[0];
    expect(nextCodePoint).toBeDefined();
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1({
      ...settled,
      raw: { ...settled.raw, text: `${settled.raw.text}${nextCodePoint}` },
    })).toBe(false);
    expect(seam.requests.find((request) => request.url.endsWith('/pullrequests/42/diff'))?.redirect)
      .toBe('follow');
  });

  it('fits file rows together with Bitbucket 555 raw-result framing', async () => {
    const resultWithoutRaw = (statusLength: number) => ({
      kind: 'diff' as const,
      files: [{
        path: 'src/a.ts',
        status: 'x'.repeat(statusLength),
        linesAdded: 0,
        linesRemoved: 0,
      }],
      omittedRowCount: 0,
      projectionTruncated: false,
    });
    const emptyStatusBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(
      resultWithoutRaw(0),
    );
    const statusLength = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - emptyStatusBytes;
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(resultWithoutRaw(statusLength)))
      .toBe(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(resultWithoutRaw(statusLength + 1)))
      .toBe(false);

    const seam = harness((url) => {
      if (url.endsWith('/pullrequests/42/diff')) return { status: 555, body: { type: 'error' } };
      if (url.includes('/pullrequests/42/diffstat')) {
        return envelope([{
          status: 'x'.repeat(statusLength),
          lines_added: 0,
          lines_removed: 0,
          old: { path: 'src/a.ts' },
          new: { path: 'src/a.ts' },
        }]);
      }
      return undefined;
    });
    const settled = BitbucketDiffResultV1Schema.parse(
      await readBitbucketDiff(planeInput(), seam.context),
    );
    expect(settled).toMatchObject({ kind: 'diff', raw: { kind: 'tooLarge' } });
    if (settled.kind !== 'diff') throw new Error('the diff must settle');
    expect(settled.files.length + settled.omittedRowCount).toBe(1);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(settled)).toBe(true);
  });

});

describe('Bitbucket detail entity-proof + subresource overlap', () => {
  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }
  }

  function createDeferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  function createDeferredHarness(
    route: (url: string) => Promise<StubReply> | StubReply | undefined,
  ) {
    const startedUrls: string[] = [];
    const http = {
      async request(input: { url: string }) {
        startedUrls.push(input.url);
        const reply = (await route(input.url)) ?? { status: 404, body: { error: { message: 'not routed' } } };
        return {
          status: reply.status ?? 200,
          finalUrl: reply.finalUrl ?? input.url,
          headers: reply.headers ?? {},
          body: reply.bodyBytes instanceof Uint8Array
            ? reply.bodyBytes
            : new TextEncoder().encode(
              typeof reply.bodyBytes === 'string'
                ? reply.bodyBytes
                : reply.body === undefined ? '' : JSON.stringify(reply.body),
            ),
        };
      },
    } as unknown as Parameters<typeof createInvocationContext>[1];
    const { connectedAccounts } = createConnectedAccountsStub({
      accounts: [{ accountId: 'account-1' }],
    });
    return { context: createInvocationContext(connectedAccounts, http), startedUrls };
  }

  it.each([
    {
      name: 'readBitbucketDiff',
      invoke: (ctx: ReturnType<typeof createInvocationContext>) => readBitbucketDiff(planeInput(), ctx),
      expectedSubresourceFragments: ['/pullrequests/42/diffstat', '/pullrequests/42/diff'],
      route: (url: string): StubReply | undefined => {
        if (url.endsWith('/pullrequests/42/diff')) return { bodyBytes: 'diff --git a/a.ts b/a.ts\n' };
        if (url.includes('/pullrequests/42/diffstat')) {
          return envelope([{ status: 'modified', lines_added: 1, lines_removed: 0, old: { path: 'a.ts' }, new: { path: 'a.ts' } }]);
        }
        return undefined;
      },
      expectedKind: 'diff',
    },
    {
      name: 'listBitbucketActivity',
      invoke: (ctx: ReturnType<typeof createInvocationContext>) => listBitbucketActivity(planeInput(), ctx),
      expectedSubresourceFragments: ['/pullrequests/42/activity'],
      route: (url: string): StubReply | undefined => (
        url.includes('/pullrequests/42/activity') ? envelope([{ approval: { date: '2026-08-01T00:00:00Z' } }]) : undefined
      ),
      expectedKind: 'activity',
    },
    {
      name: 'listBitbucketBuilds',
      invoke: (ctx: ReturnType<typeof createInvocationContext>) => listBitbucketBuilds(planeInput(), ctx),
      expectedSubresourceFragments: ['/pullrequests/42/statuses'],
      route: (url: string): StubReply | undefined => (
        url.includes('/pullrequests/42/statuses') ? envelope([]) : undefined
      ),
      expectedKind: 'builds',
    },
    {
      name: 'listBitbucketComments',
      invoke: (ctx: ReturnType<typeof createInvocationContext>) => listBitbucketComments(planeInput(), ctx),
      expectedSubresourceFragments: ['/pullrequests/42/comments'],
      route: (url: string): StubReply | undefined => (
        url.includes('/pullrequests/42/comments') ? envelope([]) : undefined
      ),
      expectedKind: 'comments',
    },
  ])('$name overlaps entity proof with read-only subresource GETs', async ({
    invoke,
    expectedSubresourceFragments,
    route,
    expectedKind,
  }) => {
    const proofGate = createDeferred<StubReply>();
    const seam = createDeferredHarness((url) => {
      if (url === PULL_REQUEST_URL) return proofGate.promise;
      return route(url);
    });

    const pending = invoke(seam.context);
    await flushMicrotasks();

    // Proof is still pending, yet the subresource GET(s) must already have been dispatched.
    expect(seam.startedUrls).toContain(PULL_REQUEST_URL);
    for (const fragment of expectedSubresourceFragments) {
      expect(seam.startedUrls.some((url) => url.includes(fragment))).toBe(true);
    }

    proofGate.resolve({ body: provenPullRequest() });
    const settled = await pending;
    expect(settled.kind).toBe(expectedKind);
  });
});
