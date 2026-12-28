import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import {
  createStubGitlabTransport,
  gitlabTestConfiguredInstance,
  GITLAB_TEST_COLLISION_SCOPE,
  type RecordedGitlabRequest,
  type StubGitlabResponse,
} from '../testkit/gitlabTriage.test-support.js';
import {
  publishGitlabIssueComment,
  publishGitlabMergeRequestReview,
  publishGitlabMergeRequestReviewComment,
  publishGitlabMergeRequestThreadReply,
} from './operations.js';

import { GitlabReviewPublicationResultV1Schema } from './contracts.js';

const ROUTING_TOKEN = 'group/project';
const ITEM_URL = `https://gitlab.com/api/v4/projects/${encodeURIComponent(ROUTING_TOKEN)}/merge_requests/7`;
const DRAFTS_URL = `${ITEM_URL}/draft_notes`;
const DRAFTS_LIST_URL = `${DRAFTS_URL}?per_page=100`;
const NOTES_LIST_URL = `${ITEM_URL}/notes?per_page=100`;
const DISCUSSIONS_URL = `${ITEM_URL}/discussions`;
const DISCUSSIONS_LIST_URL = `${DISCUSSIONS_URL}?per_page=100`;
const ISSUE_URL = `https://gitlab.com/api/v4/projects/${encodeURIComponent(ROUTING_TOKEN)}/issues/7`;
const ISSUE_NOTES_URL = `${ISSUE_URL}/notes`;
const ISSUE_NOTES_LIST_URL = `${ISSUE_NOTES_URL}?per_page=100`;
const OBSERVED_HEAD = 'a'.repeat(40);
const OBSERVED_BASE = 'b'.repeat(40);
const OBSERVED_START = 'c'.repeat(40);
const ENTRY_CORRELATION = 'E'.repeat(43);
const VERDICT_CORRELATION = 'V'.repeat(43);
const SUMMARY_ENTRY_CORRELATION = 'S'.repeat(43);
const PLAN_ID = 'P'.repeat(43);

const LOCAL_REF = Object.freeze({
  kindId: 'merge-request',
  entryId: '7',
  collisionScope: GITLAB_TEST_COLLISION_SCOPE,
});

function mergeRequestBody(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    iid: 7,
    project_id: 3,
    state: 'opened',
    draft: false,
    sha: OBSERVED_HEAD,
    updated_at: '2026-08-28T08:00:00.000Z',
    references: { full: 'group/project!7' },
    diff_refs: { base_sha: OBSERVED_BASE, head_sha: OBSERVED_HEAD, start_sha: OBSERVED_START },
    ...overrides,
  };
}

function issueBody(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    iid: 7,
    project_id: 3,
    state: 'opened',
    updated_at: '2026-08-28T08:00:00.000Z',
    references: { full: 'group/project#7' },
    ...overrides,
  };
}

function plan(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    target: {
      providerId: 'gitlab',
      configuredAccountId: 'account-under-test',
      entryRef: {
        sourceId: 'happier.scm.forge.gitlab/gitlab-forge',
        kindId: 'merge-request',
        collisionScope: GITLAB_TEST_COLLISION_SCOPE,
        entryId: '7',
      },
      subtarget: null,
    },
    baseRevision: OBSERVED_BASE,
    headRevision: OBSERVED_HEAD,
    entries: [{
      happierCommentId: 'comment-1',
      expectedServerRevision: 1,
      anchor: { kind: 'line', filePath: 'src/index.ts', line: 12, side: 'after' },
      snapshot: {
        kind: 'text',
        selectedLines: ['const answer = 42;'],
        beforeContext: [],
        afterContext: [],
        selectedLinesHash: 'selected',
        contextWindowHash: 'context',
        capturedAt: 1,
        fileLength: 20,
        source: 'committed',
        isUncommitted: false,
        isUntracked: false,
        truncated: false,
        hasBidiControls: false,
        likelyMinified: false,
        diffContext: {
          side: 'after',
          baseSha: OBSERVED_BASE,
          headSha: OBSERVED_HEAD,
          startSha: OBSERVED_START,
        },
        commitSha: OBSERVED_HEAD,
      },
      body: 'Please explain this constant.',
    }],
    verdict: { kind: 'approve', body: 'Ready.' },
    ...overrides,
  };
}

function actionInput(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    v: 1,
    instance: gitlabTestConfiguredInstance(),
    localRef: LOCAL_REF,
    routingToken: ROUTING_TOKEN,
    publicationPlan: plan(),
    ...overrides,
  };
}

function createTransport(
  respond: (request: RecordedGitlabRequest) => StubGitlabResponse | undefined,
  options: Readonly<{ claimError?: Error; settlementError?: Error }> = {},
) {
  let claimCount = 0;
  const settlements: unknown[] = [];
  const transport = createStubGitlabTransport({ respond });
  (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
    async execute(actionId: string, actionInput: unknown) {
      expect(actionId).toBe('reviews.comments.claimPublicationDispatch');
      claimCount += 1;
      if (typeof actionInput === 'object' && actionInput !== null && 'settlement' in actionInput) {
        settlements.push(actionInput.settlement);
      }
      if (options.settlementError !== undefined
        && typeof actionInput === 'object'
        && actionInput !== null
        && 'settlement' in actionInput
        && actionInput.settlement !== undefined) {
        throw options.settlementError;
      }
      if (options.claimError !== undefined) throw options.claimError;
      const hasVerdict = typeof actionInput === 'object'
        && actionInput !== null
        && 'verdict' in actionInput
        && actionInput.verdict !== null;
      return {
        disposition: 'dispatch',
        dispatchToken: 'dispatch-token-1',
        publicationPlanId: PLAN_ID,
        entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION }],
        verdict: hasVerdict ? { publicationCorrelationId: VERDICT_CORRELATION } : null,
        instructions: { entries: ['dispatch'], verdict: hasVerdict ? 'dispatch' : null },
        priorResult: null,
      };
    },
  };
  return { ...transport, claimCount: () => claimCount, settlements };
}

function bodyOf(request: RecordedGitlabRequest | undefined): Record<string, unknown> {
  return JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
}

function discussion(id: number, body: string, individualNote = false) {
  return {
    id: `thread-${id}`,
    individual_note: individualNote,
    notes: [{ id, body, type: individualNote ? null : 'DiscussionNote' }],
  };
}

describe('gitlab/merge-request/submit-review', () => {
  describe('a finding found again in a later round', () => {
    const marker = (id: string) => `<!-- happier-review-comment:v1:${id.repeat(43)} -->`;
    const answered = { ...plan().entries[0]!, happierCommentId: 'comment-2', replyToCommentId: 'comment-0', body: 'Found again in round 2.' };
    const publish = async (before: readonly unknown[], discussionsStatus = 200) => {
      const notes: string[] = [];
      const published: unknown[] = [...before];
      const transport = createTransport((request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
        if (request.url === DISCUSSIONS_LIST_URL) return { status: discussionsStatus, body: published };
        if (request.url === NOTES_LIST_URL) return { status: 200, body: notes.map((body, index) => ({ id: 91 + index, body })) };
        if (request.method === 'POST' && request.url === DRAFTS_URL) {
          notes.push(String(bodyOf(request).note));
          return { status: 201, body: { id: 80 + notes.length } };
        }
        if (request.method === 'PUT') {
          const index = Number(request.url.split('/').at(-2)) - 81;
          published.push(discussion(91 + index, notes[index]!));
          return { status: 204 };
        }
        return undefined;
      });
      Object.assign(transport.context.services, { actions: { async execute() {
        return { disposition: 'dispatch', dispatchToken: 'dispatch-token-1', publicationPlanId: PLAN_ID,
          entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: 'B'.repeat(43) },
            { happierCommentId: 'comment-2', publicationCorrelationId: 'C'.repeat(43), replyToCorrelationId: 'R'.repeat(43) }],
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: ['dispatch', 'dispatch'], verdict: 'dispatch' }, priorResult: null };
      } } });
      const result = await publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({
        entries: [plan().entries[0]!, answered], verdict: { kind: 'comment', body: 'Round 2.' } }) }), transport.context);
      return { result, drafts: transport.requests.filter(request => request.method === 'POST').map(bodyOf) };
    };

    it('is answered in the thread it already has, and a new finding gets its own', async () => {
      const { result, drafts } = await publish([discussion(70, `Published in round 1.\n\n${marker('R')}`)]);
      expect(drafts).toEqual([
        expect.objectContaining({ position: expect.objectContaining({ new_line: 12 }) }),
        { note: `Found again in round 2.\n\n${marker('C')}`, in_reply_to_discussion_id: 'thread-70' },
        { note: expect.not.stringContaining('Found again') },
      ]);
      expect(result).toMatchObject({ kind: 'settled', publication: { entries: [
        { outcome: { kind: 'published', externalRef: '91' } }, { outcome: { kind: 'published', externalRef: '92' } }] } });
    });

    it.each([
      ['has no comment there', []],
      ['was only named in a summary, which is no thread', [discussion(70, `Summary\n\n${marker('R')}`, true)]],
    ])('goes where a new comment goes when its finding %s', async (_label, before) => {
      const { drafts } = await publish(before);
      expect(drafts).toHaveLength(3);
      expect(drafts[1]).toMatchObject({ position: { new_line: 12 } });
      expect(drafts[1]).not.toHaveProperty('in_reply_to_discussion_id');
    });

    it('sends nothing while the threads cannot be read', async () => {
      const { result, drafts } = await publish([], 500);
      expect(drafts).toEqual([]);
      expect(result).toMatchObject({ kind: 'rejected', reason: 'admission_failed' });
    });
  });

  it('overlaps draft creation and confirms ten inline publishes with one three-page crawl', async () => {
    const entries = Array.from({ length: 10 }, (_, index) => ({
      ...plan().entries[0]!, happierCommentId: `comment-${index + 1}`,
    }));
    const correlations = entries.map((entry, index) => ({
      happierCommentId: entry.happierCommentId, publicationCorrelationId: String(index).repeat(43),
    }));
    const drafts = new Map<number, string>();
    const published: Array<{ id: number; body: string }> = [];
    const transport = createTransport((request) => {
      if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        const id = drafts.size + 81;
        drafts.set(id, String(bodyOf(request).note));
        return { status: 201, body: { id } };
      }
      if (request.method === 'PUT') {
        const id = Number(request.url.split('/').at(-2));
        published.push({ id: id + 100, body: drafts.get(id)! });
        return { status: 204 };
      }
      if (request.url.startsWith(DISCUSSIONS_LIST_URL)) {
        const page = Number(new URL(request.url).searchParams.get('page') ?? '1');
        return { status: 200,
          body: published.slice((page - 1) * 4, page * 4).map((note) => discussion(note.id, note.body)),
          headers: page < 3 ? { link: `<${DISCUSSIONS_LIST_URL}&page=${page + 1}>; rel="next"` } : {},
        };
      }
      return undefined;
    });
    Object.assign(transport.context.services, { actions: { async execute() {
      return { disposition: 'dispatch', dispatchToken: 'dispatch-token-1', publicationPlanId: PLAN_ID,
        entries: correlations, verdict: null,
        instructions: { entries: entries.map(() => 'dispatch'), verdict: null }, priorResult: null };
    } } });
    // Hold each genuine host HTTP call for one microtask so serial and overlapping
    // requests have different observable in-flight counts without a timing gate.
    const http = transport.context.services.http;
    const requestHttp = http.request.bind(http);
    const actions = transport.context.services.actions;
    const executeAction = actions.execute.bind(actions);
    let activeCreates = 0;
    let peakCreates = 0;
    let activePublishes = 0;
    let peakPublishes = 0;
    let activeFinalize = 0;
    let peakFinalize = 0;
    let putCount = 0;
    Object.assign(actions, { async execute(...args: Parameters<typeof executeAction>) {
      const settling = typeof args[1] === 'object' && args[1] !== null && 'settlement' in args[1];
      if (settling) peakFinalize = Math.max(peakFinalize, ++activeFinalize);
      try {
        if (settling) await Promise.resolve();
        return await executeAction(...args);
      } finally {
        if (settling) activeFinalize -= 1;
      }
    } });
    Object.assign(http, { async request(...args: Parameters<typeof requestHttp>) {
      const creating = args[0].method === 'POST' && args[0].url === DRAFTS_URL;
      const publishing = args[0].method === 'PUT' && args[0].url.startsWith(`${DRAFTS_URL}/`);
      const finalObserve = args[0].method === 'GET' && args[0].url === ITEM_URL && putCount === 10;
      if (creating) peakCreates = Math.max(peakCreates, ++activeCreates);
      if (publishing) {
        putCount += 1;
        peakPublishes = Math.max(peakPublishes, ++activePublishes);
      }
      if (finalObserve) peakFinalize = Math.max(peakFinalize, ++activeFinalize);
      try {
        await Promise.resolve();
        return await requestHttp(...args);
      } finally {
        if (creating) activeCreates -= 1;
        if (publishing) activePublishes -= 1;
        if (finalObserve) activeFinalize -= 1;
      }
    } });

    const result = await publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({ entries, verdict: null }) }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: {
      entries: entries.map((_entry, index) => ({ outcome: { kind: 'published', externalRef: String(index + 181) } })),
    } });
    expect(transport.requests.filter((request) => request.url.startsWith(DISCUSSIONS_LIST_URL))).toHaveLength(3);
    expect(transport.requests).toHaveLength(26);
    expect(peakCreates).toBe(2);
    expect(peakPublishes).toBe(2);
    expect(peakFinalize).toBe(2);
    expect(transport.requests.findIndex((request) => request.url.startsWith(DISCUSSIONS_LIST_URL)))
      .toBeGreaterThan(transport.requests.findLastIndex((request) => request.method === 'PUT'));
  });

  it('settles a successful in-flight draft after its peer fails without dispatching the next pair', async () => {
    const entries = Array.from({ length: 3 }, (_, index) => ({
      ...plan().entries[0]!, happierCommentId: `comment-${index + 1}`,
    }));
    let creates = 0;
    const transport = createTransport((request) => {
      if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.url === DRAFTS_LIST_URL || request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        creates += 1;
        return creates === 1 ? { status: 422, body: { message: 'invalid position' } } : { status: 201, body: { id: 82 } };
      }
      return undefined;
    });
    Object.assign(transport.context.services, { actions: { async execute() {
      return { disposition: 'dispatch', dispatchToken: 'dispatch-token-1', publicationPlanId: PLAN_ID,
        entries: entries.map((entry, index) => ({ happierCommentId: entry.happierCommentId, publicationCorrelationId: String(index).repeat(43) })),
        verdict: null, instructions: { entries: entries.map(() => 'dispatch'), verdict: null }, priorResult: null };
    } } });

    const result = await publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({ entries, verdict: null }) }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [
      { outcome: { kind: 'failed' } }, { outcome: { kind: 'uncertain' } }, { outcome: { kind: 'skippedPriorFailure' } },
    ] } });
    expect(creates).toBe(2);
    expect(transport.requests.some((request) => request.method === 'PUT')).toBe(false);
  });
  it.each(['claim', 'settlement'] as const)('retains typed %s failure identity beside publication truth', async (phase) => {
    const error = new PluginError({ code: 'review_claim_denied', retryable: false, details: { requestId: 'request-gitlab-publication' } });
    const transport = phase === 'settlement' ? settlementFailureTransport(error) : createTransport((request) => {
      if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      return undefined;
    }, { claimError: error });
    const publication = publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({ verdict: null }) }), transport.context);
    if (phase === 'claim') {
      await expect(publication).rejects.toMatchObject({ code: error.code, details: { requestId: 'request-gitlab-publication' } });
      return;
    }
    const result = await publication;
    expect(result).toMatchObject({ kind: 'settled', failure: { code: error.code, requestId: 'request-gitlab-publication' } });
    if (phase === 'settlement') expect(result).toMatchObject({ publication: { entries: [{ outcome: { kind: 'published', externalRef: '91' } }] } });
    expect(transport.requests.at(-1)).toMatchObject({ method: 'GET', url: ITEM_URL });
  });

  it.each([
    { verdict: 'approve', losePublishAnswer: false, verdictResult: 'published' },
    { verdict: 'approve', losePublishAnswer: true, verdictResult: 'published' },
    { verdict: 'requestChanges', losePublishAnswer: false, verdictResult: 'published' },
    { verdict: 'requestChanges', losePublishAnswer: false, verdictResult: 'failed', errors: ['Cannot request changes'] },
    { verdict: 'requestChanges', losePublishAnswer: false, verdictResult: 'failed', errors: ['Cannot request changes', 'The review is locked'] },
    { verdict: 'requestChanges', losePublishAnswer: false, verdictResult: 'failed', errors: ['Cannot request changes\n' + 'é'.repeat(2000)] },
    { verdict: 'requestChanges', losePublishAnswer: false, verdictResult: 'uncertain' },
  ] as const)('confirms inline DiscussionNotes and submits $verdict last ($verdictResult, lost publish answer: $losePublishAnswer)', async ({ verdict, losePublishAnswer, verdictResult, ...scenario }) => {
    let draftCreates = 0;
    const pending = new Map<number, Record<string, unknown>>();
    const published: Array<{ id: number; body: string; type: 'DiscussionNote' | null }> = [];
    const transport = createTransport((request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      // GitLab Discussions API, "Understand note types in the API":
      // DiscussionNotes are excluded from Notes, but Discussions includes both.
      if (request.method === 'GET' && request.url === NOTES_LIST_URL) {
        return { status: 200, body: published.filter((note) => note.type === null) };
      }
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
        return { status: 200, body: published.map((note) => ({
          id: `thread-${note.id}`, individual_note: note.type === null, notes: [note],
        })) };
      }
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        draftCreates += 1;
        const id = 80 + draftCreates;
        pending.set(id, bodyOf(request));
        return { status: 201, body: { id } };
      }
      if (request.method === 'PUT' && request.url.startsWith(`${DRAFTS_URL}/`)) {
        const id = Number(request.url.split('/').at(-2));
        const draft = pending.get(id)!;
        pending.delete(id);
        published.push({ id: id + 10, body: String(draft.note), type: draft.position ? 'DiscussionNote' : null });
        if (losePublishAnswer && draft.position) throw new Error('simulated publish response loss');
        return { status: 204, bodyText: '' };
      }
      if (request.method === 'POST' && request.url === `${ITEM_URL}/approve`) return { status: 201, body: { approved: true } };
      if (request.method === 'POST' && request.url === 'https://gitlab.com/api/graphql') {
        expect(bodyOf(request)).toMatchObject({ variables: { projectPath: ROUTING_TOKEN, iid: '7' } });
        expect(bodyOf(request).query).toEqual(expect.stringContaining('mergeRequestRequestChanges'));
        if (verdictResult === 'failed') return { status: 200, body: { data: { mergeRequestRequestChanges: { errors: 'errors' in scenario ? scenario.errors : [], mergeRequest: null } } } };
        if (verdictResult === 'uncertain') return { status: 200, body: { data: { mergeRequestRequestChanges: { errors: [], mergeRequest: null } } } };
        return { status: 200, body: { data: { mergeRequestRequestChanges: { errors: [], mergeRequest: { id: 'gid://gitlab/MergeRequest/7' } } } } };
      }
      return undefined;
    });

    const result = await publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({ verdict: { kind: verdict, body: 'Ready.' } }) }), transport.context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        publicationPlanId: PLAN_ID,
        entries: [{ outcome: { kind: 'published', externalRef: '91' } }],
        verdict: { outcome: { kind: verdictResult, externalRef: '92' } },
      },
    });
    if (verdictResult === 'failed') {
      // The Publish controls read the Action answer through this same schema.
      expect(GitlabReviewPublicationResultV1Schema.parse(result)).toMatchObject({
        kind: 'settled',
        failure: { code: 'gitlab-request-changes-rejected', detail: expect.stringContaining('Cannot request changes') },
        publication: { verdict: { outcome: { kind: 'failed', code: 'gitlab-request-changes-rejected',
          externalRef: '92', message: expect.stringContaining('Cannot request changes') } } },
      });
    }
    expect(transport.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET ${ITEM_URL}`,
      `GET ${DRAFTS_LIST_URL}`,
      `POST ${DRAFTS_URL}`,
      `PUT ${DRAFTS_URL}/81/publish`,
      `GET ${DISCUSSIONS_LIST_URL}`,
      `POST ${DRAFTS_URL}`,
      `PUT ${DRAFTS_URL}/82/publish`,
      `GET ${NOTES_LIST_URL}`,
      verdict === 'approve' ? `POST ${ITEM_URL}/approve` : 'POST https://gitlab.com/api/graphql',
      `GET ${ITEM_URL}`,
    ]);
    expect(transport.claimCount()).toBe(2);
    expect(published).toHaveLength(2);
    expect(bodyOf(transport.requests[2])).toMatchObject({
      note: `Please explain this constant.\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`,
      position: {
        base_sha: OBSERVED_BASE,
        head_sha: OBSERVED_HEAD,
        start_sha: OBSERVED_START,
        position_type: 'text',
        old_path: 'src/index.ts',
        new_path: 'src/index.ts',
        new_line: 12,
      },
    });
    expect(transport.requests.some((request) => request.url.includes('bulk_publish'))).toBe(false);
  });

  it('reports every preexisting draft before claim', async () => {
    const drafts = createTransport((request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) {
        return { status: 200, body: [{ id: 31, note: 'Human draft' }, { id: 32, note: 'Older Happier draft\n\n<!-- happier-review-comment:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA -->' }] };
      }
      return undefined;
    });
    const first = await publishGitlabMergeRequestReview(actionInput(), drafts.context);
    expect(first).toMatchObject({
      kind: 'rejected', reason: 'preexisting_drafts', preexistingDraftCount: 2,
      preexistingDraftIds: ['31', '32'],
    });
    expect(drafts.claimCount()).toBe(0);
    expect(drafts.requests.some((request) => request.method !== 'GET')).toBe(false);
  });

  it('reconciles an inline entry and ordinary summary across discussion pages without any provider write', async () => {
    const nextUrl = `${DISCUSSIONS_LIST_URL}&page=2`;
    const summaryBody = `Ready.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`;
    const transport = createStubGitlabTransport({ respond(request) {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && request.url === NOTES_LIST_URL) {
        return { status: 200, body: [{ id: 92, body: summaryBody }] };
      }
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
        return { status: 200, body: [discussion(90, 'Unrelated discussion')], headers: { Link: `<${nextUrl}>; rel="next"` } };
      }
      if (request.method === 'GET' && request.url === nextUrl) {
        return { status: 200, body: [
          discussion(91, `Entry\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`),
          discussion(92, summaryBody, true),
        ] };
      }
      return undefined;
    } });
    Object.assign(transport.context.services, { actions: { async execute() {
      return {
        disposition: 'reconcile', dispatchToken: null, publicationPlanId: PLAN_ID,
        entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION }],
        verdict: { publicationCorrelationId: VERDICT_CORRELATION },
        instructions: { entries: ['reconcile'], verdict: 'reconcile' }, priorResult: null,
      };
    } } });
    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ verdict: { kind: 'comment', body: 'Ready.' } }),
    }), transport.context);
    expect(result).toMatchObject({ kind: 'settled', publication: {
      entries: [{ outcome: { kind: 'published', externalRef: '91' } }],
      verdict: { outcome: { kind: 'published', externalRef: '92' } },
    } });
    expect(transport.requests.some((request) => request.method !== 'GET')).toBe(false);
    expect(transport.requests.some((request) => request.url === nextUrl)).toBe(true);
  });

  it('folds a diff-less entry into the explicit verdict summary without losing cardinality', async () => {
    let inlinePublished = false;
    let summaryPublished = false;
    let draftCreates = 0;
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && request.url === NOTES_LIST_URL) {
        return { status: 200, body: summaryPublished ? [{
            id: 92,
            body: `Repository-level finding\n\n<!-- happier-review-comment:v1:${SUMMARY_ENTRY_CORRELATION} -->\n\nReady.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
          }] : [] };
      }
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
        return { status: 200, body: inlinePublished ? [discussion(91, `Inline\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`)] : [] };
      }
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        draftCreates += 1;
        return { status: 201, body: { id: draftCreates === 1 ? 81 : 82 } };
      }
      if (request.method === 'PUT' && request.url.startsWith(`${DRAFTS_URL}/`)) {
        if (request.url === `${DRAFTS_URL}/81/publish`) inlinePublished = true;
        else summaryPublished = true;
        return { status: 204, bodyText: '' };
      }
      if (request.method === 'POST' && request.url === `${ITEM_URL}/approve`) return { status: 201, body: {} };
      return undefined;
    } });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'dispatch', publicationPlanId: PLAN_ID,
          dispatchToken: 'dispatch-token-1',
          entries: [
            { happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION },
            { happierCommentId: 'comment-2', publicationCorrelationId: SUMMARY_ENTRY_CORRELATION },
          ],
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: ['dispatch', 'dispatch'], verdict: 'dispatch' },
          priorResult: null,
        };
      },
    };
    const diffLess = {
      ...plan().entries[0],
      happierCommentId: 'comment-2',
      anchor: { kind: 'finding', runId: 'run-1', findingId: 'finding-1' },
      body: 'Repository-level finding',
    };
    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: [plan().entries[0], diffLess] }),
    }), transport.context);
    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [
          { outcome: { kind: 'published', externalRef: '91' } },
          { outcome: { kind: 'published', externalRef: '92' } },
        ],
        verdict: { outcome: { kind: 'published', externalRef: '92' } },
      },
    });
    const summaryWrite = transport.requests.filter((request) => request.method === 'POST' && request.url === DRAFTS_URL)[1];
    expect(bodyOf(summaryWrite).note).toContain(`<!-- happier-review-comment:v1:${SUMMARY_ENTRY_CORRELATION} -->`);
    expect(bodyOf(summaryWrite).note).toContain(`<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`);
  });

  it('rejects a diff-less entry with no explicit verdict before claim or provider write', async () => {
    const transport = createTransport((request) => request.method === 'GET' && request.url === ITEM_URL
      ? { status: 200, body: mergeRequestBody() }
      : undefined);
    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({
        entries: [{
          ...plan().entries[0],
          anchor: { kind: 'finding', runId: 'run-1', findingId: 'finding-1' },
        }],
        verdict: null,
      }),
    }), transport.context);
    expect(result).toMatchObject({ kind: 'rejected', reason: 'unsupported_anchor' });
    expect(transport.claimCount()).toBe(0);
    expect(transport.requests).toHaveLength(0);
  });

  it('paginates every preexisting draft before refusing publication', async () => {
    const secondPage = `${DRAFTS_URL}?page=2&per_page=100`;
    const transport = createTransport((request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) {
        return {
          status: 200,
          headers: { Link: `<${secondPage}>; rel="next"` },
          body: [{ id: 31, note: 'First page' }],
        };
      }
      if (request.method === 'GET' && request.url === secondPage) {
        return { status: 200, body: [{ id: 32, note: 'Second page' }] };
      }
      return undefined;
    });
    const result = await publishGitlabMergeRequestReview(actionInput(), transport.context);
    expect(result).toMatchObject({
      kind: 'rejected', reason: 'preexisting_drafts', preexistingDraftCount: 2,
      preexistingDraftIds: ['31', '32'],
    });
    expect(transport.claimCount()).toBe(0);
  });

  it('reconciles an undecodable successful create by exact marker without retrying the POST', async () => {
    let draftReads = 0;
    let publishedFirst = false;
    let publishedSecond = false;
    let createCount = 0;
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) {
        draftReads += 1;
        return { status: 200, body: draftReads === 1 ? [] : [{
          id: 81, note: `Created\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`,
        }] };
      }
      if (request.method === 'GET' && request.url === NOTES_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
        return { status: 200, body: [
          ...(publishedFirst ? [discussion(91, `Published\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`)] : []),
          ...(publishedSecond ? [discussion(92, `Second\n\n<!-- happier-review-comment:v1:${SUMMARY_ENTRY_CORRELATION} -->`)] : []),
        ] };
      }
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        createCount += 1;
        return createCount === 1 ? { status: 201 } : { status: 201, body: { id: 82 } };
      }
      if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/81/publish`) {
        publishedFirst = true;
        throw new Error('simulated publish response loss');
      }
      if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/82/publish`) {
        publishedSecond = true;
        return { status: 200, body: {} };
      }
      return undefined;
    } });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'dispatch', publicationPlanId: PLAN_ID,
          dispatchToken: 'dispatch-token-1',
          entries: [
            { happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION },
            { happierCommentId: 'comment-2', publicationCorrelationId: SUMMARY_ENTRY_CORRELATION },
          ],
          verdict: null,
          instructions: { entries: ['dispatch', 'dispatch'], verdict: null },
          priorResult: null,
        };
      },
    };
    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({
        entries: [
          plan().entries[0],
          { ...plan().entries[0], happierCommentId: 'comment-2', body: 'Second' },
        ],
        verdict: null,
      }),
    }), transport.context);
    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [
      { outcome: { kind: 'published', externalRef: '91' } },
      { outcome: { kind: 'published', externalRef: '92' } },
    ] } });
    expect(transport.requests.filter((request) => request.method === 'POST' && request.url === DRAFTS_URL)).toHaveLength(2);
    expect(transport.requests.filter((request) => request.method === 'PUT' && request.url === `${DRAFTS_URL}/81/publish`)).toHaveLength(1);
  });

  it('stops with uncertain and skips the verdict when a lost publish answer has no marker', async () => {
    const transport = createTransport((request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'POST' && request.url === DRAFTS_URL) return { status: 201, body: { id: 81 } };
      if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/81/publish`) {
        throw new Error('simulated publish response loss');
      }
      return undefined;
    });
    const result = await publishGitlabMergeRequestReview(actionInput(), transport.context);
    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [{ outcome: { kind: 'uncertain' } }],
        verdict: { outcome: { kind: 'skippedPriorFailure' } },
      },
    });
    expect(transport.requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
    expect(transport.requests.some((request) => request.url.endsWith('/approve'))).toBe(false);
  });

  it.each([
    ['unsupported anchor', {
      ...plan().entries[0],
      anchor: { kind: 'hunk', filePath: 'src/index.ts', hunkId: 'h1' },
    }],
    ['stale diff snapshot', {
      ...plan().entries[0],
      snapshot: {
        ...plan().entries[0]!.snapshot,
        diffContext: { ...plan().entries[0]!.snapshot.diffContext, baseSha: 'd'.repeat(40) },
      },
    }],
  ])('retains a confirmed publication with an %s without another provider write', async (_label, entry) => {
    const priorResult = {
      publicationPlanId: PLAN_ID,
      entries: [{
        happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION,
        outcome: { kind: 'published', externalRef: '91' },
      }],
      verdict: { kind: 'notRequested' },
    };
    const settlements: unknown[] = [];
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && [DRAFTS_LIST_URL, DISCUSSIONS_LIST_URL].includes(request.url)) {
        return { status: 200, body: [] };
      }
      return undefined;
    } });
    // The host Actions service owns the persisted publication claim outside this plugin process.
    Object.assign(transport.context.services, { actions: { async execute(_actionId: string, input: unknown) {
      if (typeof input === 'object' && input !== null && 'settlement' in input) settlements.push(input.settlement);
      return {
        disposition: 'reconcile', dispatchToken: null, publicationPlanId: PLAN_ID,
        entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION }],
        verdict: null, instructions: { entries: ['confirmed'], verdict: null }, priorResult,
      };
    } } });

    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: [entry], verdict: null }),
    }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: priorResult });
    expect(settlements).toContainEqual({ dispatchToken: null, result: priorResult });
    expect(transport.requests.filter((request) => request.method !== 'GET')).toHaveLength(0);
  });

  it.each([
    [false, { kind: 'uncertain' }],
    [true, { kind: 'published', externalRef: '91' }],
  ])('reconciles a reused entry while dispatching only the new verdict (marker found: %s)', async (markerFound, entryOutcome) => {
    let summaryPublished = false;
    const settlements: unknown[] = [];
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: markerFound
        ? [discussion(91, `Existing\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`)] : [] };
      if (request.method === 'POST' && request.url === DRAFTS_URL) return { status: 201, body: { id: 82 } };
      if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/82/publish`) {
        summaryPublished = true;
        return { status: 204, bodyText: '' };
      }
      if (request.method === 'GET' && request.url === NOTES_LIST_URL) return { status: 200, body: summaryPublished
        ? [{ id: 92, body: `Ready.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->` }] : [] };
      return undefined;
    } });
    Object.assign(transport.context.services, { actions: { async execute(_actionId: string, input: unknown) {
      if (typeof input === 'object' && input !== null && 'settlement' in input) settlements.push(input.settlement);
      // The store lends a prior Review's published entry to a new verdict with this mixed instruction shape.
      return { disposition: 'dispatch', dispatchToken: 'dispatch-token-1', publicationPlanId: PLAN_ID,
        entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION }],
        verdict: { publicationCorrelationId: VERDICT_CORRELATION },
        instructions: { entries: ['reconcile'], verdict: 'dispatch' }, priorResult: null };
    } } });

    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ verdict: { kind: 'comment', body: 'Ready.' } }),
    }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: {
      entries: [{ outcome: entryOutcome }], verdict: { outcome: { kind: 'published', externalRef: '92' } },
    } });
    expect(settlements).toContainEqual(expect.objectContaining({ result: expect.objectContaining({
      entries: [expect.objectContaining({ outcome: entryOutcome })],
    }) }));
    const writes = transport.requests.filter((request) => request.method === 'POST');
    expect(writes.map((request) => bodyOf(request))).toEqual([{
      note: `Ready.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
    }]);
  });

  it.each(['review', 'single', 'missing', 'verdict'] as const)('uses the reviewed diff version after a push (%s)', async mode => {
    const movedHead = 'f'.repeat(40);
    const version = { id: 23, base_commit_sha: OBSERVED_BASE, start_commit_sha: OBSERVED_START, head_commit_sha: OBSERVED_HEAD };
    let note = '';
    const transport = createTransport((request) => {
      if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody({
        sha: movedHead, diff_refs: { base_sha: OBSERVED_BASE, head_sha: movedHead, start_sha: 'd'.repeat(40) },
      }) };
      if (request.url.startsWith(`${ITEM_URL}/versions?`)) return { status: 200, body: mode === 'missing' ? [] : [version] };
      if (request.url === DRAFTS_LIST_URL || request.url === NOTES_LIST_URL) return { status: 200, body: [] };
      if (request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: note ? [discussion(91, note)] : [] };
      if (request.method === 'POST' && request.url === DISCUSSIONS_URL) {
        note = String(bodyOf(request).body);
        return { status: 201, body: discussion(91, note) };
      }
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        note = String(bodyOf(request).note);
        return { status: 201, body: { id: 81 } };
      }
      if (request.method === 'PUT') return { status: 204 };
      return undefined;
    });
    const input = actionInput({ publicationPlan: mode === 'verdict' ? plan() : plan({ verdict: null }) });
    const result = await (mode === 'single' ? publishGitlabMergeRequestReviewComment : publishGitlabMergeRequestReview)(input, transport.context);
    const posts = transport.requests.filter(request => request.method === 'POST');
    if (mode === 'missing' || mode === 'verdict') {
      expect(result).toMatchObject({ kind: 'rejected', reason: 'head_advanced' });
      expect(transport.claimCount()).toBe(0);
      expect(posts).toEqual([]);
    } else {
      expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published' } }] } });
      expect(posts).toHaveLength(1);
      expect(bodyOf(posts[0])).toMatchObject({ position: { base_sha: OBSERVED_BASE, head_sha: OBSERVED_HEAD,
        start_sha: OBSERVED_START, new_line: 12 } });
    }
  });

  it('rejects a moved base before claiming', async () => {
    const transport = createTransport((request) => request.method === 'GET' && request.url === ITEM_URL
      ? { status: 200, body: mergeRequestBody({ diff_refs: { base_sha: 'd'.repeat(40), head_sha: OBSERVED_HEAD, start_sha: OBSERVED_START } }) }
      : undefined);

    const moved = await publishGitlabMergeRequestReview(actionInput(), transport.context);
    expect(moved).toMatchObject({ kind: 'rejected', reason: 'base_advanced' });
    expect(transport.claimCount()).toBe(0);
    expect(transport.requests).toHaveLength(1);
  });

  it('publishes a deleted line inline when the capture has the current base and head only', async () => {
    let note = '';
    const transport = createTransport((request) => {
      if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.url === DRAFTS_LIST_URL || request.url === NOTES_LIST_URL) return { status: 200, body: [] };
      if (request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: note ? [discussion(91, note)] : [] };
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        note = String(bodyOf(request).note);
        return { status: 201, body: { id: 81 } };
      }
      if (request.method === 'PUT') return { status: 204 };
      return undefined;
    });
    const entry = plan().entries[0]!;
    const result = await publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({ verdict: null, entries: [{
      ...entry, anchor: { ...entry.anchor, side: 'before' },
      snapshot: { ...entry.snapshot, diffContext: { side: 'before', baseSha: OBSERVED_BASE, headSha: OBSERVED_HEAD } },
    }] }) }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published', externalRef: '91' } }] } });
    expect(bodyOf(transport.requests.find(request => request.method === 'POST' && request.url === DRAFTS_URL)))
      .toMatchObject({ position: { old_line: 12, base_sha: OBSERVED_BASE, head_sha: OBSERVED_HEAD, start_sha: OBSERVED_START } });
    expect(transport.requests.some(request => request.url.startsWith(`${ITEM_URL}/versions`))).toBe(false);
  });

  it.each([
    ['in the summary', { kind: 'comment', body: 'Ready.' }],
    ['as a comment on the whole merge request without a verdict', null],
  ] as const)('publishes a comment GitLab cannot place %s, naming its line', async (_label, verdict) => {
    let note = '';
    const transport = createTransport((request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && (request.url === DISCUSSIONS_LIST_URL || request.url === NOTES_LIST_URL)) {
        return { status: 200, body: request.url === NOTES_LIST_URL ? [{ id: 91, body: note }] : [discussion(91, note, true)] };
      }
      if (request.method === 'POST' && request.url === DRAFTS_URL) {
        note = String(bodyOf(request).note);
        return { status: 201, body: { id: 81 } };
      }
      if (request.method === 'PUT') return { status: 204, bodyText: '' };
      return undefined;
    });
    const original = plan().entries[0]!;
    const result = await publishGitlabMergeRequestReview(actionInput({ publicationPlan: plan({ verdict, entries: [{
      ...original, anchor: { ...original.anchor, side: 'before' },
      snapshot: { ...original.snapshot, diffContext: { ...original.snapshot.diffContext, side: 'before', startSha: 'd'.repeat(40) } },
    }] }) }), transport.context);
    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published', externalRef: '91' } }] } });
    expect(note).toContain('`src/index.ts:12` (before the change)');
    expect(note).toContain('Please explain this constant.');
    const drafts = transport.requests.filter((request) => request.method === 'POST' && request.url === DRAFTS_URL);
    expect(drafts).toHaveLength(1);
    expect(bodyOf(drafts[0])).not.toHaveProperty('position');
  });

  it('stops at the first failed draft creation and reports the exact skipped suffix without a verdict write', async () => {
    const twoEntries = [
      plan().entries[0],
      { ...plan().entries[0], happierCommentId: 'comment-2', body: 'Second.' },
    ];
    let createCount = 0;
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
        if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
        if (request.method === 'POST' && request.url === DRAFTS_URL) {
          createCount += 1;
          return createCount === 1 ? { status: 201, body: { id: 81 } } : { status: 422, body: { message: 'invalid position' } };
        }
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        return undefined;
      },
    });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'dispatch', publicationPlanId: PLAN_ID,
          dispatchToken: 'dispatch-token-1',
          entries: [
            { happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION },
            { happierCommentId: 'comment-2', publicationCorrelationId: 'F'.repeat(43) },
          ],
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: ['dispatch', 'dispatch'], verdict: 'dispatch' },
          priorResult: null,
        };
      },
    };

    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: twoEntries }),
    }), transport.context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [
          { outcome: { kind: 'uncertain' } },
          { outcome: { kind: 'failed' } },
        ],
        verdict: { outcome: { kind: 'skippedPriorFailure' } },
      },
    });
    expect(transport.requests.some((request) => request.method === 'PUT')).toBe(false);
    expect(transport.requests.some((request) => request.url.endsWith('/approve'))).toBe(false);
  });

  it('reconciles an existing exact draft marker and never creates it twice', async () => {
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) {
          return { status: 200, body: [{ id: 81, note: `Earlier text\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->` }] };
        }
        if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
        return undefined;
      },
    });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'reconcile', publicationPlanId: PLAN_ID,
          dispatchToken: null,
          entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION }],
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: ['reconcile'], verdict: 'reconcile' },
          priorResult: null,
        };
      },
    };

    const result = await publishGitlabMergeRequestReview(actionInput({
      acknowledgedPreexistingDraftIds: ['81'],
    }), transport.context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: {
        entries: [{ outcome: { kind: 'failed', code: 'gitlab-publication-draft-pending' } }],
      },
    });
    expect(transport.requests.filter((request) => request.method === 'POST' && request.url === DRAFTS_URL)).toHaveLength(0);
    expect(transport.requests.filter((request) => request.method === 'PUT')).toHaveLength(0);
  });

  function settlementFailureTransport(settlementError: Error) {
    let published = false;
    return createTransport((request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
        return { status: 200, body: !published ? [] : [discussion(91,
          `Published\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`,
        )] };
      }
      if (request.method === 'POST' && request.url === DRAFTS_URL) return { status: 201, body: { id: 81 } };
      if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/81/publish`) {
        published = true;
        return { status: 200, body: {} };
      }
      return undefined;
    }, { settlementError });
  }

  it('keeps the confirmed external outcome and still observes when settlement fails', async () => {
    const transport = settlementFailureTransport(new Error('canonical settlement unavailable'));

    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ verdict: null }),
    }), transport.context);

    // The comment IS published on GitLab. Losing Happier's record of it may not
    // discard the proven reference, and the mandatory post-mutation observation
    // still runs.
    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '91' } }] },
      failure: { code: 'gitlab-publication-settlement-unavailable' },
    });
    expect(result).toMatchObject({ observed: { headSha: OBSERVED_HEAD } });
    expect(transport.requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
    expect(transport.requests.at(-1)).toMatchObject({ method: 'GET', url: ITEM_URL });
  });

  it('preserves cancellation raised by the canonical settlement', async () => {
    const cancellation = Object.assign(new Error('the caller went away'), { name: 'AbortError' });
    const transport = settlementFailureTransport(cancellation);

    await expect(publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ verdict: null }),
    }), transport.context)).rejects.toBe(cancellation);
  });

  it('retries only the denied approval and never republishes its verdict summary', async () => {
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
        if (request.method === 'GET' && request.url === NOTES_LIST_URL) {
          return { status: 200, body: [{
            id: 92, body: `Ready.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
          }] };
        }
        if (request.method === 'POST' && request.url === `${ITEM_URL}/approve`) {
          return { status: 201, body: { approved: true } };
        }
        return undefined;
      },
    });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'dispatch', publicationPlanId: PLAN_ID, entries: [],
          dispatchToken: 'dispatch-token-2',
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: [], verdict: 'dispatch' },
          // The first attempt published this summary and was then denied the
          // approval outright. The claim owner permits exactly that one effect
          // to be dispatched again.
          priorResult: {
            publicationPlanId: PLAN_ID,
            entries: [],
            verdict: {
              publicationCorrelationId: VERDICT_CORRELATION,
              outcome: { kind: 'failed', code: 'forbidden', externalRef: '92' },
            },
          },
        };
      },
    };

    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: [], verdict: { kind: 'approve', body: 'Ready.' } }),
    }), transport.context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: 'published', externalRef: '92' } } },
    });
    expect(transport.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET ${ITEM_URL}`,
      `GET ${DRAFTS_LIST_URL}`,
      `GET ${NOTES_LIST_URL}`,
      `POST ${ITEM_URL}/approve`,
      `GET ${ITEM_URL}`,
    ]);
  });

  it.each(['pending', 'pending then missing', 'duplicate published', 'duplicate pending', 'unmarked'] as const)(
    'reconciles a lost summary publish response with %s evidence', async (evidence) => {
      let draft: { id: number; note: string } | undefined;
      let published: { id: number; body: string }[] = [];
      let loseResponse = true;
      const transport = createStubGitlabTransport({ respond: (request) => {
        if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.url === NOTES_LIST_URL) return { status: 200, body: published };
        if (request.url === DRAFTS_LIST_URL) {
          const drafts = draft === undefined ? [] : evidence === 'duplicate pending'
            ? [draft, { ...draft, id: 83 }]
            : [evidence === 'unmarked' ? { ...draft, note: 'An unrelated draft.' } : draft];
          return { status: 200, body: drafts };
        }
        if (request.method === 'POST' && request.url === DRAFTS_URL) {
          draft = { id: 82, note: String(bodyOf(request).note) };
          return { status: 201, body: { id: draft.id } };
        }
        if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/82/publish`) {
          if (loseResponse) {
            loseResponse = false;
            throw new Error('simulated publish response loss before effect');
          }
          if (draft === undefined) throw new Error('no pending draft to publish');
          published.push({ id: 92, body: draft.note });
          draft = undefined;
          return { status: 204 };
        }
        return undefined;
      } });
      let disposition: 'dispatch' | 'reconcile' = 'dispatch';
      let priorResult: unknown = null;
      Object.assign(transport.context.services, { actions: { async execute() {
        return {
          disposition, dispatchToken: disposition === 'dispatch' ? 'dispatch-token-1' : null,
          publicationPlanId: PLAN_ID, entries: [], verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: [], verdict: disposition }, priorResult,
        };
      } } });
      const input = actionInput({ publicationPlan: plan({ entries: [], verdict: { kind: 'comment', body: 'Ready.' } }) });
      const first = await publishGitlabMergeRequestReview(input, transport.context);
      expect(first).toMatchObject({ kind: 'settled', publication: { verdict: { outcome: { kind: 'uncertain' } } } });
      if (first.kind !== 'settled' || draft === undefined) throw new Error('Expected a pending summary');
      disposition = 'reconcile';
      priorResult = first.publication;
      if (evidence === 'duplicate published') {
        published = [{ id: 92, body: draft.note }, { id: 93, body: draft.note }];
      }
      const reopened = await publishGitlabMergeRequestReview(input, transport.context);
      expect(reopened).toMatchObject({ kind: 'rejected', reason: 'preexisting_drafts' });
      if (reopened.kind !== 'rejected') throw new Error('Expected acknowledgement request');
      const retry = { ...input, acknowledgedPreexistingDraftIds: reopened.preexistingDraftIds };
      const writes = () => transport.requests.filter(request => request.method !== 'GET').map(request => request.url);
      const reconciled = await publishGitlabMergeRequestReview(retry, transport.context);
      const hadPending = evidence === 'pending' || evidence === 'pending then missing';
      expect(reconciled).toMatchObject({ kind: 'settled', publication: { verdict: { outcome: hadPending
        ? { kind: 'failed', code: 'gitlab-publication-draft-pending' } : { kind: 'uncertain' } } } });
      expect(writes()).toEqual([DRAFTS_URL, `${DRAFTS_URL}/82/publish`]);
      if (!hadPending || reconciled.kind !== 'settled') return;

      // The next explicit publish is admitted by Home after it records the failed settlement.
      disposition = 'dispatch';
      priorResult = reconciled.publication;
      if (evidence === 'pending then missing') {
        draft = undefined;
        await expect(publishGitlabMergeRequestReview(retry, transport.context)).resolves.toMatchObject({
          kind: 'settled', publication: { verdict: { outcome: { kind: 'uncertain' } } },
        });
        expect(writes()).toEqual([DRAFTS_URL, `${DRAFTS_URL}/82/publish`]);
        return;
      }

      await expect(publishGitlabMergeRequestReview(retry, transport.context)).resolves.toMatchObject({
        kind: 'settled', publication: { verdict: { outcome: { kind: 'published', externalRef: '92' } } },
      });
      expect(writes()).toEqual([DRAFTS_URL, `${DRAFTS_URL}/82/publish`, `${DRAFTS_URL}/82/publish`]);
      expect(published).toHaveLength(1);
    },
  );

  it('publishes the verdict summary draft it already created instead of creating a second', async () => {
    let notesReads = 0;
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) {
          return { status: 200, body: [{
            id: 82, note: `Ready.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
          }] };
        }
        if (request.method === 'GET' && request.url === NOTES_LIST_URL) {
          notesReads += 1;
          return { status: 200, body: notesReads === 1 ? [] : [{
            id: 92, body: `Ready.\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
          }] };
        }
        if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/82/publish`) return { status: 200, body: {} };
        if (request.method === 'POST' && request.url === `${ITEM_URL}/approve`) {
          return { status: 201, body: { approved: true } };
        }
        return undefined;
      },
    });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'dispatch', publicationPlanId: PLAN_ID, entries: [],
          dispatchToken: 'dispatch-token-3',
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: [], verdict: 'dispatch' },
          priorResult: {
            publicationPlanId: PLAN_ID,
            entries: [],
            verdict: {
              publicationCorrelationId: VERDICT_CORRELATION,
              outcome: { kind: 'failed', code: 'gitlab-verdict-draft-publish-failed' },
            },
          },
        };
      },
    };

    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: [], verdict: { kind: 'approve', body: 'Ready.' } }),
      acknowledgedPreexistingDraftIds: ['82'],
    }), transport.context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: 'published', externalRef: '92' } } },
    });
    expect(transport.requests.filter((request) => (
      request.method === 'POST' && request.url === DRAFTS_URL
    ))).toHaveLength(0);
    expect(transport.requests.filter((request) => request.method === 'PUT'))
      .toHaveLength(1);
  });

  it.each([
    ['comment', 'published'],
    ['approve', 'uncertain'],
  ] as const)('reconciles a published %s summary without repeating a markerless verdict', async (kind, expected) => {
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
        if (request.method === 'GET' && request.url === NOTES_LIST_URL) return { status: 200, body: [{
          id: 92, body: `Summary\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
        }] };
        return undefined;
      },
    });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'reconcile', publicationPlanId: PLAN_ID, entries: [],
          dispatchToken: null,
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: [], verdict: 'reconcile' },
          priorResult: null,
        };
      },
    };
    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: [], verdict: { kind, body: 'Summary' } }),
    }), transport.context);
    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: expected, externalRef: '92' } } },
    });
    expect(transport.requests.some((request) => request.method !== 'GET')).toBe(false);
  });

  it.each([
    { boundary: 'raw transport loss', error: new Error('simulated approval response loss'), outcome: 'uncertain' },
    { boundary: 'host reported answer loss', error: new PluginError({ code: 'outcome_unknown' }), outcome: 'uncertain' },
    { boundary: 'credential refusal before dispatch', error: new PluginError({ code: 'credential_unavailable' }), outcome: 'failed' },
  ] as const)('keeps a confirmed summary ref without repeating approve after $boundary', async ({ error, outcome }) => {
    let published = false;
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DRAFTS_LIST_URL) return { status: 200, body: [] };
        if (request.method === 'GET' && request.url === NOTES_LIST_URL) {
          return { status: 200, body: !published ? [] : [{
            id: 92, body: `Summary\n\n<!-- happier-review-verdict:v1:${VERDICT_CORRELATION} -->`,
          }] };
        }
        if (request.method === 'POST' && request.url === DRAFTS_URL) return { status: 201, body: { id: 82 } };
        if (request.method === 'PUT' && request.url === `${DRAFTS_URL}/82/publish`) {
          published = true;
          return { status: 200, body: {} };
        }
        if (request.method === 'POST' && request.url === `${ITEM_URL}/approve`) {
          throw error;
        }
        return undefined;
      },
    });
    (transport.context.services as unknown as { actions: { execute: Function } }).actions = {
      async execute() {
        return {
          disposition: 'dispatch', publicationPlanId: PLAN_ID, entries: [],
          dispatchToken: 'dispatch-token-1',
          verdict: { publicationCorrelationId: VERDICT_CORRELATION },
          instructions: { entries: [], verdict: 'dispatch' },
          priorResult: null,
        };
      },
    };
    const result = await publishGitlabMergeRequestReview(actionInput({
      publicationPlan: plan({ entries: [], verdict: { kind: 'approve', body: 'Summary' } }),
    }), transport.context);
    expect(result).toMatchObject({
      kind: 'settled',
      publication: { verdict: { outcome: { kind: outcome, externalRef: '92' } } },
    });
    expect(transport.requests.filter((request) => request.url.endsWith('/approve'))).toHaveLength(1);
  });
});

function installSingleClaim(
  transport: ReturnType<typeof createStubGitlabTransport>,
  options: Readonly<{
    disposition?: 'dispatch' | 'reconcile'; commentId?: string;
    instruction?: 'dispatch' | 'reconcile' | 'confirmed' | 'held'; priorResult?: unknown;
  }> = {},
) {
  const settlements: unknown[] = [];
  Object.assign(transport.context.services, { actions: {
    async execute(_actionId: string, input: unknown) {
      if (typeof input === 'object' && input !== null && 'settlement' in input) settlements.push(input.settlement);
      const disposition = options.disposition ?? 'dispatch';
      return {
        disposition,
        dispatchToken: disposition === 'dispatch' ? 'dispatch-token-1' : null,
        publicationPlanId: PLAN_ID,
        entries: [{
          happierCommentId: options.commentId ?? 'comment-1',
          publicationCorrelationId: ENTRY_CORRELATION,
        }],
        verdict: null,
        instructions: { entries: [options.instruction ?? disposition], verdict: null },
        priorResult: options.priorResult ?? null,
      };
    },
  } });
  return settlements;
}

describe('GitLab single-comment publication Actions', () => {
  it.each([
    { title: 'publishes a deleted line when an exact capture omits the start SHA', side: 'before', line: 12, evidence: 'exact', published: true },
    { title: 'publishes a current added line with the current MR position', side: 'after', line: 12, evidence: 'matching', published: true },
    { title: 'publishes a first new-file line when the version proves it', side: 'after', line: 1, evidence: 'firstHeadLine', published: true },
    { title: 'refuses a first new-file line when the patch starts at zero', side: 'after', line: 1, evidence: 'zeroHeadStart', published: false },
    { title: 'refuses a line present only in an intervening mutable MR diff', side: 'after', line: 13, evidence: 'matching', published: false },
    { title: 'rejects a version response for different commits', side: 'after', line: 12, evidence: 'wrongHead', published: false },
    { title: 'says GitLab refused the read when the matching MR diff version cannot be read', side: 'after', line: 12, evidence: 'refused', published: false },
    { title: 'refuses an older base line without reading a diff version', side: 'before', line: 11, evidence: 'matching', published: false },
  ] as const)('$title', async ({ side, line, evidence, published }) => {
    const capturedBase = 'd'.repeat(40);
    const capturedStart = 'e'.repeat(40);
    const versionUrl = `${ITEM_URL}/versions/23`;
    const currentVersion = {
      id: 23,
      base_commit_sha: OBSERVED_BASE,
      start_commit_sha: OBSERVED_START,
      head_commit_sha: OBSERVED_HEAD,
      state: 'collected',
    };
    const exactFile = {
      old_path: 'src/index.ts',
      new_path: 'src/index.ts',
      new_file: evidence === 'firstHeadLine' || evidence === 'zeroHeadStart',
      renamed_file: false,
      deleted_file: false,
      collapsed: false,
      too_large: false,
      diff: evidence === 'firstHeadLine' || evidence === 'zeroHeadStart'
        ? `@@ -0,0 +${evidence === 'firstHeadLine' ? 1 : 0},2 @@\n+const base = 40;\n+const answer = 42;\n`
        : '@@ -11 +11,2 @@\n const base = 40;\n+const answer = 42;\n',
    };
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url.startsWith(`${ITEM_URL}/diffs?`)) {
        return { status: 200, body: [{
          ...exactFile,
          diff: '@@ -11 +11,3 @@\n const base = 40;\n+const answer = 42;\n+const intervening = true;\n',
        }] };
      }
      if (request.method === 'GET' && (request.url === `${ITEM_URL}/versions`
        || request.url.startsWith(`${ITEM_URL}/versions?`))) {
        return { status: 200, body: [currentVersion] };
      }
      if (request.method === 'GET' && (request.url === versionUrl || request.url.startsWith(`${versionUrl}?`))) {
        if (evidence === 'refused') return { status: 403, body: { message: 'Forbidden' } };
        return { status: 200, body: {
          ...currentVersion,
          head_commit_sha: evidence === 'wrongHead' ? 'f'.repeat(40) : OBSERVED_HEAD,
          diffs: [exactFile],
        } };
      }
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
      if (request.method === 'POST' && request.url === DISCUSSIONS_URL) {
        return { status: 201, body: discussion(101, String(bodyOf(request).body)) };
      }
      return undefined;
    } });
    installSingleClaim(transport);
    const capture = plan().entries[0]!;
    const result = await publishGitlabMergeRequestReviewComment(actionInput({
      publicationPlan: plan({
        verdict: null,
        entries: [{
          ...capture,
          anchor: { ...capture.anchor, line, side },
          snapshot: {
            ...capture.snapshot,
            diffContext: evidence === 'exact'
              ? { baseSha: OBSERVED_BASE, headSha: OBSERVED_HEAD, side }
              : { ...capture.snapshot.diffContext, baseSha: capturedBase, startSha: capturedStart, side },
          },
        }],
      }),
    }), transport.context);

    const writes = transport.requests.filter((request) => request.method !== 'GET');
    if (published) {
      expect(result.kind === 'rejected' ? result.reason : result.kind, 'The verified line must be admitted')
        .toBe('settled');
      expect(result).toMatchObject({
        kind: 'settled',
        publication: { entries: [{ outcome: { kind: 'published', externalRef: '101' } }] },
      });
      expect(writes).toHaveLength(1);
      expect(bodyOf(writes[0]).position).toEqual({
        base_sha: OBSERVED_BASE,
        start_sha: OBSERVED_START,
        head_sha: OBSERVED_HEAD,
        position_type: 'text',
        old_path: 'src/index.ts',
        new_path: 'src/index.ts',
        [side === 'before' ? 'old_line' : 'new_line']: line,
      });
    } else {
      expect(result).toMatchObject(evidence === 'refused'
        ? { kind: 'rejected', reason: 'admission_failed', failure: { class: 'permission' } }
        : { kind: 'rejected', reason: 'unsupported_anchor' });
      expect(writes).toHaveLength(0);
    }
    const versionReads = transport.requests
      .filter((request) => request.method === 'GET' && request.url.startsWith(`${ITEM_URL}/versions`))
      .map((request) => new URL(request.url).pathname);
    expect(versionReads).toEqual(side === 'before' ? [] : [
      new URL(`${ITEM_URL}/versions`).pathname,
      new URL(versionUrl).pathname,
    ]);
    expect(transport.requests.some((request) => request.url.startsWith(`${ITEM_URL}/diffs?`))).toBe(false);
  });

  it.each([200, 201, 'lost'] as const)('uses the created discussion note ID or reconciles a lost answer (%s)', async (answer) => {
    let markedBody = '';
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.url === DISCUSSIONS_LIST_URL) return { status: 200,
        body: markedBody === '' ? [] : [discussion(101, markedBody)] };
      if (request.method === 'POST' && request.url === DISCUSSIONS_URL) {
        markedBody = String(bodyOf(request).body);
        if (answer === 'lost') throw new Error('connection reset after creation');
        return { status: answer, body: discussion(101, markedBody) };
      }
      return undefined;
    } });
    installSingleClaim(transport);

    const result = await publishGitlabMergeRequestReviewComment(actionInput({ publicationPlan: plan({ verdict: null }) }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published', externalRef: '101' } }] } });
    expect(transport.requests.filter((request) => request.url === DISCUSSIONS_LIST_URL)).toHaveLength(answer === 'lost' ? 2 : 1);
    expect(transport.requests.filter((request) => request.method === 'POST')).toHaveLength(1);
    installSingleClaim(transport, { disposition: 'reconcile' });
    const reconciled = await publishGitlabMergeRequestReviewComment(actionInput({ publicationPlan: plan({ verdict: null }) }), transport.context);
    expect(reconciled).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published', externalRef: '101' } }] } });
    expect(transport.requests.filter((request) => request.method === 'POST')).toHaveLength(1);
  });

  it.each([
    ['unsupported anchor', { ...plan().entries[0], anchor: { kind: 'hunk', filePath: 'src/index.ts', hunkId: 'h1' } }],
    ['stale diff snapshot', { ...plan().entries[0], snapshot: {
      ...plan().entries[0]!.snapshot,
      diffContext: { ...plan().entries[0]!.snapshot.diffContext, baseSha: 'd'.repeat(40) },
    } }],
  ])('rejoins a confirmed standalone comment with %s without a provider write', async (_label, entry) => {
    const priorResult = { publicationPlanId: PLAN_ID,
      entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION,
        outcome: { kind: 'published', externalRef: '101' } }], verdict: { kind: 'notRequested' } };
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
      return undefined;
    } });
    const settlements = installSingleClaim(transport, { disposition: 'reconcile', instruction: 'confirmed', priorResult });

    const result = await publishGitlabMergeRequestReviewComment(actionInput({
      publicationPlan: plan({ entries: [entry], verdict: null }),
    }), transport.context);

    expect(result).toMatchObject({ kind: 'settled', publication: priorResult });
    expect(settlements).toContainEqual({ dispatchToken: null, result: priorResult });
    expect(transport.requests.filter((request) => request.method !== 'GET')).toHaveLength(0);
  });

  it('settles an unsupported fresh standalone comment as failed without a provider write', async () => {
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [] };
      return undefined;
    } });
    const settlements = installSingleClaim(transport);
    const result = await publishGitlabMergeRequestReviewComment(actionInput({ publicationPlan: plan({
      entries: [{ ...plan().entries[0], anchor: { kind: 'hunk', filePath: 'src/index.ts', hunkId: 'h1' } }], verdict: null,
    }) }), transport.context);

    expect(result).toMatchObject({ kind: 'rejected', reason: 'unsupported_anchor' });
    expect(settlements).toContainEqual({ dispatchToken: 'dispatch-token-1', result: {
      publicationPlanId: PLAN_ID,
      entries: [{ happierCommentId: 'comment-1', publicationCorrelationId: ENTRY_CORRELATION,
        outcome: { kind: 'failed', code: 'unsupported_anchor' } }], verdict: { kind: 'notRequested' },
    } });
    expect(transport.requests.filter((request) => request.method !== 'GET')).toHaveLength(0);
  });

  it('refuses review-comment and thread-reply publication on a closed merge request before claim', async () => {
    for (const run of [
      (transport: ReturnType<typeof createTransport>) => publishGitlabMergeRequestReviewComment({
        v: 1,
        instance: gitlabTestConfiguredInstance(),
        localRef: LOCAL_REF,
        routingToken: ROUTING_TOKEN,
        publicationPlan: plan({ verdict: null }),
      }, transport.context),
      (transport: ReturnType<typeof createTransport>) => publishGitlabMergeRequestThreadReply({
        v: 1,
        instance: gitlabTestConfiguredInstance(),
        localRef: LOCAL_REF,
        routingToken: ROUTING_TOKEN,
        discussionId: 'discussion-1',
        publicationPlan: plan({
          target: { ...plan().target, subtarget: { kindId: 'review-thread', targetId: 'discussion-1' } },
          baseRevision: null,
          headRevision: null,
          verdict: null,
        }),
      }, transport.context),
    ]) {
      const transport = createTransport((request) => request.method === 'GET' && request.url === ITEM_URL
        ? { status: 200, body: mergeRequestBody({ state: 'closed' }) }
        : undefined);
      const result = await run(transport);
      expect(result).toMatchObject({ kind: 'rejected', reason: 'state_changed' });
      expect(transport.claimCount()).toBe(0);
      expect(transport.requests).toHaveLength(1);
    }
  });

  it('publishes an exact revisioned range discussion with both GitLab paths', async () => {
    let reads = 0;
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
          reads += 1;
          return { status: 200, body: reads === 1 ? [] : [{
            id: 'discussion-new',
            notes: [{ id: 101, body: `Published\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->` }],
          }] };
        }
        if (request.method === 'POST' && request.url === DISCUSSIONS_URL) return { status: 201, body: { id: 'discussion-new' } };
        return undefined;
      },
    });
    installSingleClaim(transport);
    const entry = {
      ...plan().entries[0],
      anchor: { kind: 'range', filePath: 'src/index.ts', startLine: 12, endLine: 14, side: 'after' },
    };
    const result = await publishGitlabMergeRequestReviewComment({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: LOCAL_REF,
      routingToken: ROUTING_TOKEN,
      publicationPlan: plan({ entries: [entry], verdict: null }),
    }, transport.context);
    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published', externalRef: '101' } }] } });
    const write = transport.requests.find((request) => request.method === 'POST');
    expect(bodyOf(write)).toMatchObject({ position: {
      old_path: 'src/index.ts', new_path: 'src/index.ts',
      base_sha: OBSERVED_BASE, head_sha: OBSERVED_HEAD, start_sha: OBSERVED_START,
      line_range: {
        start: { type: 'new', new_line: 12, line_code: 'c5fb850250c7443c48a6c12b5cf6916773da31f1_0_12' },
        end: { type: 'new', new_line: 14, line_code: 'c5fb850250c7443c48a6c12b5cf6916773da31f1_0_14' },
      },
    } });
  });

  it('keeps duplicate exact discussion markers uncertain and emits no provider write', async () => {
    const transport = createStubGitlabTransport({ respond: (request) => {
      if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
      if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) return { status: 200, body: [{
        id: 'discussion-a',
        notes: [
          { id: 101, body: `First\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->` },
          { id: 102, body: `Second\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->` },
        ],
      }] };
      return undefined;
    } });
    installSingleClaim(transport);

    const result = await publishGitlabMergeRequestReviewComment({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: LOCAL_REF,
      routingToken: ROUTING_TOKEN,
      publicationPlan: plan({ verdict: null }),
    }, transport.context);

    expect(result).toMatchObject({
      kind: 'settled',
      publication: { entries: [{ outcome: { kind: 'uncertain' } }] },
    });
    expect(transport.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('binds one reply to its exact review-thread subtarget', async () => {
    let reads = 0;
    const markedReply = `Reply\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->`;
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ITEM_URL) return { status: 200, body: mergeRequestBody() };
        if (request.method === 'GET' && request.url === DISCUSSIONS_LIST_URL) {
          reads += 1;
          return { status: 200, body: [{
            id: 'other-discussion',
            notes: [{ id: 101, body: markedReply }],
          }, {
            id: 'discussion-1',
            notes: reads === 1
              ? [{ id: 9, body: 'Existing' }]
              : [{ id: 9, body: 'Existing' }, { id: 102, body: markedReply }],
          }] };
        }
        if (request.method === 'POST' && request.url === `${DISCUSSIONS_URL}/discussion-1/notes`) return { status: 201, body: {} };
        return undefined;
      },
    });
    installSingleClaim(transport);
    const publicationPlan = plan({
      target: { ...plan().target, subtarget: { kindId: 'review-thread', targetId: 'discussion-1' } },
      baseRevision: null,
      headRevision: null,
      verdict: null,
    });
    const result = await publishGitlabMergeRequestThreadReply({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: LOCAL_REF,
      routingToken: ROUTING_TOKEN,
      discussionId: 'discussion-1',
      publicationPlan,
    }, transport.context);
    expect(result).toMatchObject({ kind: 'settled', publication: { entries: [{ outcome: { kind: 'published', externalRef: '102' } }] } });
    expect(reads).toBe(2);
    expect(transport.requests.filter(request => request.method === 'POST')).toHaveLength(1);
  });

  it('publishes and parses an issue comment through the issue observation boundary', async () => {
    let reads = 0;
    const transport = createStubGitlabTransport({
      respond: (request) => {
        if (request.method === 'GET' && request.url === ISSUE_URL) return { status: 200, body: issueBody() };
        if (request.method === 'GET' && request.url === ISSUE_NOTES_LIST_URL) {
          reads += 1;
          return { status: 200, body: reads === 1 ? [] : [{ id: 103, body: `Issue\n\n<!-- happier-review-comment:v1:${ENTRY_CORRELATION} -->` }] };
        }
        if (request.method === 'POST' && request.url === ISSUE_NOTES_URL) return { status: 201, body: { id: 103 } };
        return undefined;
      },
    });
    installSingleClaim(transport);
    const issueRef = { ...LOCAL_REF, kindId: 'issue' };
    const publicationPlan = plan({
      target: {
        ...plan().target,
        entryRef: { ...plan().target.entryRef, kindId: 'issue' },
      },
      baseRevision: null,
      headRevision: null,
      verdict: null,
    });
    const result = await publishGitlabIssueComment({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: issueRef,
      routingToken: ROUTING_TOKEN,
      publicationPlan,
    }, transport.context);
    expect(result).toMatchObject({
      kind: 'settled',
      observed: { iid: '7', state: 'opened' },
      publication: { entries: [{ outcome: { kind: 'published', externalRef: '103' } }] },
    });
    expect(reads).toBe(1);
  });
});
