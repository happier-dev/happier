// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import {
  createReviewCommentLinkedIssueIdV1,
  type ReviewCommentV1,
} from '@happier-dev/plugin-sdk/reviews';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { completeReviewComment, createReviewPublicationPreviewFixture } from '../../../../../plugin-ui/src/testing/reviewPublicationPreview.testSupport.js';
import { defineUiSurface, Tabs, Text } from '@happier-dev/plugin-ui';
import {
  TriageDetailPanelNavigationProvider,
  TriageEvidenceDisclosureProvider,
  TriagePostMutationCompletionProvider,
  triageSourcePanelIntentKeyV1,
  type TriageDetailPanelNavigationV1,
  type TriageSourcePanelActionsV1,
  type TriageSourcePanelCommandV1,
  type TriageSourcePanelHandlerV1,
} from '@happier-dev/triage-sources/ui';
import type { TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GITLAB_PLUGIN_ID,
  GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  GITLAB_TRIAGE_DETAIL_ACTION_IDS,
  GITLAB_TRIAGE_MUTATION_ACTION_IDS,
} from '../../triage/contribution.js';
import { renderSurface } from '../renderSurface.js';
import {
  GitlabIssueCommentPublicationControl,
  GitlabMergeRequestPublicationControls,
  GitlabThreadReplyPublicationControl,
  type GitlabReviewProposalReadV1,
  type GitlabStringReviewProposalV1,
} from './reviewPublicationControls.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = '1'.repeat(40);
const HEAD = '2'.repeat(40);
const INPUT = {
  v: 1,
  instance: {
    v: 1,
    instance: {
      source: { pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-forge' },
      sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70',
    },
    binding: {
      purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      account: {
        service: { pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-account' },
        accountId: 'account-1',
      },
    },
    localInstanceKey: 'gitlab-com',
    configuration: { v: 1, token: 'configuration-token' },
  },
  observation: {
    entryRef: {
      source: { pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab-forge' },
      kindId: 'merge-request',
      collisionScope: 'gitlab.com:group/project',
      entryId: '42',
    },
    observedAtMs: 1,
    locator: {
      v: 1,
      webUrl: 'https://gitlab.com/group/project/-/merge_requests/42',
      displayPath: 'group/project !42',
      routingToken: 'group/project',
    },
    snapshot: {
      v: 1,
      title: 'Keep publication exact',
      scopeLabel: 'group/project',
      state: { presentation: 'active', nativeLabel: 'opened' },
      facts: [],
      reviewRevision: { baseSha: BASE, headSha: HEAD, nativeRevision: HEAD },
    },
    viewer: { involvement: ['reviewRequested'] },
    nativeRevision: HEAD,
  },
  linkedSessions: [{ sessionId: 'review-session', displayTitle: 'Review this merge request' }],
} as unknown as TriageDetailSurfaceInputV1;

const PROPOSAL = {
  id: 'review-comment-1',
  state: 'proposed',
  body: 'Keep this normalization at the canonical owner.',
  serverRevision: 3,
  anchor: { kind: 'line', filePath: 'src/index.ts', line: 12, side: 'after' },
  snapshot: {
    kind: 'text',
    selectedLines: ['return canonical;'],
    beforeContext: [],
    afterContext: [],
    selectedLinesHash: 'selected-hash',
    contextWindowHash: 'context-hash',
    capturedAt: 1,
    fileLength: 20,
    source: 'committed',
    commitSha: HEAD,
    isUncommitted: false,
    isUntracked: false,
    truncated: false,
    hasBidiControls: false,
    likelyMinified: false,
    diffContext: { side: 'after', baseSha: BASE, headSha: HEAD, startSha: BASE },
  },
  linkedRefs: [{ kind: 'pullRequest', url: INPUT.observation.locator.webUrl }],
} as unknown as ReviewCommentV1 & GitlabStringReviewProposalV1;

const PROPOSALS: GitlabReviewProposalReadV1 = {
  status: 'ready',
  proposals: [PROPOSAL],
};

/** The host's `review.publication.preview` answer: the real Protocol owner over this admitted Review and its proposals. */
function publicationPreviewFor(review: Readonly<{ reviewId: string; roundOrdinal: number }>, proposals: readonly object[], options: Readonly<{
  reviewedHead?: string;
  withWalkthrough?: boolean;
}> = {}) {
  return createReviewPublicationPreviewFixture({
    reviewId: review.reviewId,
    qualityAggregation: 'median',
    comments: proposals.map(proposal => completeReviewComment({ ...proposal, reviewId: review.reviewId } as { id: string })),
    rounds: [{
      ordinal: review.roundOrdinal,
      reviewedHead: options.reviewedHead ?? HEAD,
      reviewerQuality: [{ displayName: 'Claude', score: 2 }, { displayName: 'Codex', score: 5 }],
      ...(options.withWalkthrough ? { walkthrough: [{ id: 'retry', title: 'Retry ownership',
        explanationMarkdown: 'The new scheduler owns retries. Keep this extra detail in Happier.' }] } : {}),
    }],
  });
}

const SETTLED = {
  kind: 'settled',
  publication: {
    publicationPlanId: 'P'.repeat(43),
    entries: [{
      happierCommentId: PROPOSAL.id,
      publicationCorrelationId: 'C'.repeat(43),
      outcome: { kind: 'published', externalRef: 'draft-1' },
    }],
    verdict: { kind: 'notRequested' },
  },
  preexistingDraftCount: 0,
} satisfies JsonValue;

const mounted: PluginUiTestkit[] = [];
type MountedFixture = PluginUiTestkit & { controls: ReturnType<typeof createPluginUiActionControlTestHost> };
const recorded: Array<{ action: unknown; input: unknown }> = [];
let nextResult: JsonValue = SETTLED;
let nextError: PluginError | null = null;
let completed = 0;
/** The Review's own comments in the shared finding window. */
let findingComments: readonly object[] = [];

type MountedControl = 'merge-request' | 'thread-reply' | 'issue-comment';

/** The proposals reader's continuation: each Read more publishes the next page appended to the ready list. */
function PagedProposalControls(props: Readonly<{ input: TriageDetailSurfaceInputV1; pages: readonly (readonly GitlabStringReviewProposalV1[])[] }>) {
  const [loaded, setLoaded] = React.useState(1);
  const read = React.useMemo<GitlabReviewProposalReadV1>(() => ({
    status: 'ready',
    proposals: props.pages.slice(0, loaded).flat(),
    ...(loaded < props.pages.length ? { loadMore: () => setLoaded((count) => count + 1) } : {}),
  }), [loaded, props.pages]);
  return <GitlabMergeRequestPublicationControls input={props.input} proposals={read} open onOpenChange={() => {}} />;
}

async function mountControl(kind: MountedControl, options?: Readonly<{
  input: TriageDetailSurfaceInputV1;
  proposals: GitlabReviewProposalReadV1;
  withWalkthrough?: boolean;
  reviewedHead?: string;
  /** The host's `review.publication.preview` Action refuses or cannot be reached. */
  previewError?: PluginError;
  pages?: readonly (readonly GitlabStringReviewProposalV1[])[];
  panelActions?: TriageSourcePanelActionsV1;
}>): Promise<MountedFixture> {
  const { reviewRevision: _reviewRevision, ...issueSnapshot } = INPUT.observation.snapshot;
  const issueInput = kind === 'issue-comment'
    ? ({
      ...INPUT,
      observation: {
        ...INPUT.observation,
        entryRef: { ...INPUT.observation.entryRef, kindId: 'issue' },
        snapshot: issueSnapshot,
      },
    } as TriageDetailSurfaceInputV1)
    : INPUT;
  const review = options?.input.admittedReview;
  const preview = review ? publicationPreviewFor(review, (options?.proposals ?? PROPOSALS).proposals, options) : undefined;
  const controls = createPluginUiActionControlTestHost(async ({ action, input }) => {
    recorded.push({ action, input });
    if (nextError !== null) return { ok: false, errorCode: nextError.diagnostics?.some(diagnostic => diagnostic.code === 'plugin_action_current_intent_rejected') ? 'approval_rejected' : nextError.code, error: nextError.message,
      ...(nextError.details === undefined ? {} : { details: nextError.details }),
      ...(nextError.data.failureCause === undefined ? {} : { failureCause: nextError.data.failureCause }) };
    return { ok: true, result: nextResult };
  });
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-196', mountNonce: 'fixture-mount-196' },
      authorPlugin: { id: GITLAB_PLUGIN_ID, version: '0.0.0' },
      surface: defineUiSurface(() => (
        <TriageEvidenceDisclosureProvider disclosure={{ available: false, disclose: async () => ({ kind: 'inert' }),
          ...(options?.panelActions ? { panelActions: options.panelActions } : {}) }}>
        <TriagePostMutationCompletionProvider onComplete={async () => { completed += 1; }}>
          {kind === 'merge-request'
            // The Publish sheet lives in the merge request's Reviews panel; its draft commands bind while that panel is active.
            ? <Tabs value="reviews" onValueChange={() => {}} ariaLabel="Merge request">
              <Tabs.Item value="reviews" title="Reviews">
                {options?.pages
                  ? <PagedProposalControls input={options.input} pages={options.pages} />
                  : <GitlabMergeRequestPublicationControls input={options?.input ?? INPUT} proposals={options?.proposals ?? PROPOSALS}
                    open onOpenChange={() => {}} />}
              </Tabs.Item>
            </Tabs>
            : kind === 'thread-reply'
              ? <GitlabThreadReplyPublicationControl input={INPUT} discussionId="discussion-7" proposals={options?.proposals ?? PROPOSALS} />
              : <GitlabIssueCommentPublicationControl input={issueInput} proposals={options?.proposals ?? PROPOSALS} />}
        </TriagePostMutationCompletionProvider>
        </TriageEvidenceDisclosureProvider>
      )),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        actionControl: controls.handler,
        presentActionFailure({ failure }) {
          const technicalDetails = [
            { key: 'code', label: 'Code', value: failure.errorCode },
            ...(failure.requestId ? [{ key: 'requestId', label: 'Request ID', value: failure.requestId }] : []),
            ...(failure.failureCause?.errorCode ? [{ key: 'causeCode', label: 'Cause', value: failure.failureCause.errorCode }] : []),
            ...(failure.details && typeof failure.details === 'object' && 'reasonCode' in failure.details
              ? [{ key: 'reasonCode', label: 'Reason code', value: String(failure.details.reasonCode) }] : []),
          ];
          return { reason: failure.message ?? failure.error ?? failure.errorCode, nextStep: null, technicalDetails };
        },
        ...(review ? {
          readResource: async () => ({
            contentType: 'application/json',
            digest: `sha256:${'1'.repeat(64)}`,
            bytes: new TextEncoder().encode(JSON.stringify({
              roundRevision: { roundOrdinal: review.roundOrdinal, reviewedHead: options?.reviewedHead ?? HEAD },
            })),
          }),
        } : {}),
        executeAction: async ({ action, input }) => {
          if (action === 'review.publication.preview' && options?.previewError) throw options.previewError;
          if (action === 'review.publication.preview' && preview) return await preview.preview(input);
          if (typeof action !== 'string' && Object.values(GITLAB_TRIAGE_MUTATION_ACTION_IDS).some(localId => localId === action.localId)) {
            throw new Error('A press write must execute through the host Action control.');
          }
          recorded.push({ action, input });
          if (nextError !== null) throw nextError;
          return nextResult;
        },
      },
    });
  });
  mounted.push(fixture);
  return { ...fixture, controls };
}

async function mountRenderedDetail(
  input: TriageDetailSurfaceInputV1,
  renderReviewRoundChanges?: (input: Readonly<{ reviewId: string; roundOrdinal: number }>) => React.ReactElement,
  publication?: TriageDetailPanelNavigationV1['publication'],
): Promise<MountedFixture> {
  const preview = input.admittedReview ? publicationPreviewFor(input.admittedReview, [PROPOSAL]) : undefined;
  const controls = createPluginUiActionControlTestHost(async ({ action, input }) => {
    recorded.push({ action, input });
    if (nextError !== null) return { ok: false, errorCode: nextError.diagnostics?.some(diagnostic => diagnostic.code === 'plugin_action_current_intent_rejected') ? 'approval_rejected' : nextError.code, error: nextError.message,
      ...(nextError.details === undefined ? {} : { details: nextError.details }),
      ...(nextError.data.failureCause === undefined ? {} : { failureCause: nextError.data.failureCause }) };
    return { ok: true, result: nextResult };
  });
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-197', mountNonce: 'fixture-mount-197' },
      authorPlugin: { id: GITLAB_PLUGIN_ID, version: '0.0.0' },
      surface: (context) => {
        const body = renderSurface(context);
        const content = renderReviewRoundChanges && React.isValidElement(body)
          ? React.cloneElement(body as React.ReactElement<{ presentationHost?: unknown }>, {
            presentationHost: { renderReviewRoundChanges, renderIcon: () => null },
          })
          : body as React.ReactNode;
        return <TriagePostMutationCompletionProvider onComplete={async () => { completed += 1; }}>
          {publication === undefined ? content : <TriageDetailPanelNavigationProvider
            navigation={{ panels: ['overview', 'actions'], select: () => {}, publication }}>{content}</TriageDetailPanelNavigationProvider>}
        </TriagePostMutationCompletionProvider>;
      },
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: input as unknown as JsonValue,
      handlers: {
        actionControl: controls.handler,
        readResource: async ({ resource }) => {
          if (typeof resource === 'string' || !('hostRead' in resource)) throw new Error('Expected the admitted Review Resource');
          if (resource.hostRead === 'reviews.comments.list') {
            recorded.push({ action: resource.hostRead, input: resource.input });
          }
          const value = resource.hostRead === 'review.get' ? {
            review: { reviewId: 'embedded-review', state: 'completed', counts: { total: 1, needsDecision: 1 } },
            human: { needsYou: { needsYou: true } },
            ...(findingComments.length === 0 ? {} : { roundRevision: { roundOrdinal: 1, reviewedHead: HEAD } }),
          } : {
            status: 'loaded', cursor: null, pending: {}, comments: findingComments, unavailableFindings: [],
            rows: [{ rowId: PROPOSAL.id,
              finding: { id: 'engine-finding', title: 'Use the shared persisted finding', severity: 'high',
                category: 'correctness', summary: 'This finding also opens in Reviews.' },
              // A finding's revised body (bodyVersion 2 of a finding comment) is what the opened finding shows.
              comment: { ...PROPOSAL, finding: { id: 'engine-finding', title: 'Use the shared persisted finding', severity: 'high',
                category: 'correctness', summary: 'This finding also opens in Reviews.' }, bodyVersion: 2,
                body: 'Persisted current body after a decision.', reviewId: 'embedded-review', state: 'open', reviewTriageStatus: 'reject',
                author: { kind: 'plugin', pluginId: 'review-engine' }, transitions: [], edits: [] } }],
          };
          return { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(value)), digest: `sha256:${'1'.repeat(64)}` };
        },
        watchResource: async () => ({ digest: `sha256:${'1'.repeat(64)}` }),
        executeAction: async ({ action, input: dispatched }) => {
          if (action === 'review.publication.preview' && preview) return await preview.preview(dispatched);
          if (typeof action !== 'string' && Object.values(GITLAB_TRIAGE_MUTATION_ACTION_IDS).some(localId => localId === action.localId)) {
            throw new Error('A press write must execute through the host Action control.');
          }
          recorded.push({ action, input: dispatched });
          if (nextError !== null) throw nextError;
          if (action === 'reviews.comments.list') {
            const proposal = input.observation.entryRef.kindId === 'issue'
              ? {
                ...PROPOSAL,
                linkedRefs: [{
                  kind: 'issue',
                  id: createReviewCommentLinkedIssueIdV1(input.observation.entryRef),
                  url: input.observation.locator.webUrl,
                }],
              }
              : {
                ...PROPOSAL,
                linkedRefs: [{ kind: 'pullRequest', url: input.observation.locator.webUrl }],
              };
            // The Account lists canonical rows: complete, and in the proposed state the app requests.
            return { items: [completeReviewComment({ ...proposal, reviewId: 'review-publication' })], cursor: null } as unknown as JsonValue;
          }
          const localId = (action as Readonly<{ localId?: string }>).localId;
          if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.readApprovals) {
            return {
              kind: 'approvals',
              approvedBy: [],
              omittedApproverCount: 0,
              rules: { kind: 'editionUnsupported' },
              projectionTruncated: false,
            } as JsonValue;
          }
          if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listDiscussions) {
            return {
              kind: 'discussions',
              rows: [{
                id: 'discussion-7',
                individualNote: false,
                resolved: false,
                notes: [{ id: 'note-1', body: 'Please keep this in one owner.', system: false }],
                omittedNoteCount: 0,
              }],
              omittedRowCount: 0,
              projectionTruncated: false,
            } as JsonValue;
          }
          if (localId === GITLAB_TRIAGE_DETAIL_ACTION_IDS.listNotes) {
            return {
              kind: 'notes',
              rows: [],
              omittedRowCount: 0,
              projectionTruncated: false,
            } as JsonValue;
          }
          return nextResult;
        },
      },
    });
  });
  mounted.push(fixture);
  return { ...fixture, controls };
}

afterEach(async () => {
  recorded.splice(0);
  nextResult = SETTLED;
  nextError = null;
  completed = 0;
  findingComments = [];
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

function actionRef(localId: string) {
  return { pluginId: GITLAB_PLUGIN_ID, localId };
}

describe('mounted GitLab Review publication controls', () => {
  it('shares the admitted Review comment Resource across Overview summary, Activity, and Publish', async () => {
    const input = { ...INPUT, admittedReview: { reviewId: 'embedded-review', roundOrdinal: 1 } };
    await mountRenderedDetail({ ...input, panel: 'overview' });
    const reads = () => recorded.filter(({ action }) => action === 'reviews.comments.list');
    // Overview summary reads the shared host Resource once (9c4b59b7d30); no legacy Action scan runs.
    expect(reads()).toHaveLength(1);
    const afterOverview = reads().length;
    const detail = await mountRenderedDetail({ ...input, panel: 'actions' });
    // The changes panel's row and the open Publish step share one host Resource read on mount and on opening Publish.
    expect(reads().slice(afterOverview)).toHaveLength(1);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));
    expect(reads().slice(afterOverview)).toHaveLength(1);
    expect(reads()[afterOverview]?.input).toEqual(expect.objectContaining({ reviewId: 'embedded-review' }));
    expect(reads()[afterOverview]?.input).not.toHaveProperty('sessionId');
  });

  it('says on the Review card what is not posted yet, and in the sheet which account posts', async () => {
    const input = { ...INPUT, admittedReview: { reviewId: 'embedded-review', roundOrdinal: 1 },
      observation: { ...INPUT.observation, viewer: { ...INPUT.observation.viewer, accountName: '@leeroy' } } };
    const linkedRefs = [{ kind: 'pullRequest', url: INPUT.observation.locator.webUrl }];
    findingComments = [PROPOSAL, { ...PROPOSAL, id: 'review-comment-2' },
      { ...PROPOSAL, id: 'review-comment-3', published: true }].map(comment => ({ ...comment, linkedRefs }));
    const card = { open: false, onOpenChange: () => {} };
    const page = await mountRenderedDetail({ ...input, panel: 'overview' }, undefined, card);
    await vi.waitFor(() => page.getByText('2 not posted'));
    expect(recorded.filter(({ action }) => action === 'reviews.comments.list')).toHaveLength(1);

    // Everything is posted: the card counts nothing any more, on a new opening too.
    findingComments = findingComments.map(comment => ({ ...comment, published: true }));
    const reopened = await mountRenderedDetail({ ...input, panel: 'overview' }, undefined, card);
    await reopened.findByRole('button', { name: 'Publish to GitLab…' });
    expect(await reopened.queryByText('3 not posted') ?? await reopened.queryByText('2 not posted')).toBeUndefined();

    const changes = await mountRenderedDetail({ ...input, panel: 'actions' });
    await act(async () => changes.press(await changes.getByRole('button', { name: 'Publish review' })));
    await vi.waitFor(() => changes.getByText('Posts on GitLab as @leeroy. Nothing is posted until you press Publish.'));
  });

  it.each([
    ['unsupported', 'human', 'GitLab did not report this author’s account type, and only merge requests by people are reviewed under the repository’s review rules.'],
    ['bot', 'human', 'The author is a bot, and only merge requests by people are reviewed under the repository’s review rules.'],
    ['human', 'bot', 'The author is a person, and only merge requests by bots are reviewed under the repository’s review rules.'],
  ] as const)('says why Triage skipped this merge request’s Review, through the shared skip summary (author %s)', async (authorKind, reviewed, reason) => {
    const rules = { authorKinds: [reviewed], ignorePaths: ['docs/**'], baseRevision: BASE,
      provenance: { authorKinds: 'baseCommit', ignorePaths: 'projectAutomation' } } as const;
    const detail = await mountRenderedDetail({ ...INPUT, panel: 'overview',
      reviewSkip: { headSha: HEAD, reason: 'authorKind', rules, occurrence: { authorKind } } } as TriageDetailSurfaceInputV1);
    await expect(detail.getByText('Review skipped')).resolves.toBeDefined();
    await expect(detail.getByText(reason)).resolves.toBeDefined();
  });

  it.each(['overview', 'activity'] as const)('opens the admitted persisted finding through the production merge request summary and shared body (%s)', async panel => {
    const detail = await mountRenderedDetail({ ...INPUT, panel,
      admittedReview: { reviewId: 'embedded-review', roundOrdinal: 1 } });
    await vi.waitFor(() => detail.getByText('Use the shared persisted finding'));
    await detail.press(await detail.getByRole('button', { name: 'Use the shared persisted finding' }));
    await expect(detail.getByText('Persisted current body after a decision.')).resolves.toBeDefined();
    await expect(detail.getByText('Leave it')).resolves.toBeDefined();
  });
  it.each([
    ['issue-comment', 'Publish comment', 'Publish a proposed comment'],
    ['thread-reply', 'Publish reply', 'Publish a proposed reply'],
  ] as const)('draws no %s control without a proposal, and says when an issue’s proposals could not be read', async (kind, publish, title) => {
    for (const status of ['ready', 'loading'] as const) {
      const none = await mountControl(kind, { input: INPUT, proposals: { status, proposals: [] } });
      expect(none.controls.presentation(publish)).toBeUndefined();
      await expect(none.queryByText(title)).resolves.toBeUndefined();
    }
    const failed = await mountControl(kind, { input: INPUT, proposals: { status: 'failed', proposals: [] } as GitlabReviewProposalReadV1 });
    expect(failed.controls.presentation(publish)).toBeUndefined();
    const said = await failed.queryByText('Proposed review comments are unavailable');
    // A conversation leaves it to the one notice above them all.
    expect(said !== undefined).toBe(kind === 'issue-comment');
  });
  it('reaches all four controls through the real GitLab MR/issue surface compositions', async () => {
    const mergeRequest = await mountRenderedDetail(INPUT);
    // Publishing is its own step: the merge request's changes offer it as one row, and the sheet opens from there.
    expect(await mergeRequest.queryByRole('checkbox', { name: PROPOSAL.body })).toBeUndefined();
    await act(async () => mergeRequest.press(await mergeRequest.findByRole('button', { name: 'Publish review' })));
    await expect(mergeRequest.findByRole('checkbox', { name: PROPOSAL.body })).resolves.toMatchObject({
      state: { checked: true },
    });
    expect(mergeRequest.controls.presentation('Publish 1 comment')).toBeDefined();
    await act(async () => mergeRequest.press(await mergeRequest.getByRole('tab', { name: 'Reviews' })));
    await expect.poll(() => mergeRequest.controls.presentation('Publish reply')).toBeDefined();

    const { reviewRevision: _reviewRevision, ...issueSnapshot } = INPUT.observation.snapshot;
    const issueInput = {
      ...INPUT,
      observation: {
        ...INPUT.observation,
        entryRef: { ...INPUT.observation.entryRef, kindId: 'issue' },
        snapshot: issueSnapshot,
        locator: {
          ...INPUT.observation.locator,
          webUrl: 'https://gitlab.com/group/project/-/issues/42',
        },
      },
    } as TriageDetailSurfaceInputV1;
    const issue = await mountRenderedDetail(issueInput);
    await act(async () => issue.press(await issue.getByRole('tab', { name: 'Comments' })));
    await expect(issue.findByRole('radio', { name: PROPOSAL.body })).resolves.toBeDefined();
    await expect(Promise.resolve(issue.controls.presentation('Publish comment'))).resolves.toBeDefined();
  });

  it('mounts and dispatches one submit-review action, with no standalone comment twin', async () => {
    const detail = await mountControl('merge-request');
    await expect(Promise.resolve(detail.controls.presentation('Publish 1 comment'))).resolves.toBeDefined();
    expect(detail.controls.presentation('Publish selected comment')).toBeUndefined();
    await expect(detail.getByRole('checkbox', { name: PROPOSAL.body })).resolves.toMatchObject({
      state: { checked: true },
    });

    await act(async () => detail.controls.press('Publish 1 comment'));
    expect(recorded.at(-1)).toMatchObject({
      action: actionRef(GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestSubmitReview),
      input: {
        publicationPlan: {
          target: { providerId: 'gitlab', subtarget: null },
          baseRevision: BASE,
          headRevision: HEAD,
          entries: [{ happierCommentId: PROPOSAL.id }],
          verdict: null,
        },
      },
    });
    expect(completed).toBe(1);
  });

  it('publishes a verdict on its findings without a summary, and asks for one when nothing else says why', async () => {
    const detail = await mountControl('merge-request');
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Request changes' })));
    await expect.poll(() => detail.controls.presentation('Publish 1 comment')?.disabled).toBe(false);
    await expect(detail.queryByText('Write a summary to publish.')).resolves.toBeUndefined();
  });

  it('offers a summary only with an answer that posts it, and keeps what was typed', async () => {
    const detail = await mountControl('merge-request');
    const box = () => document.body.querySelector('textarea');
    expect(box()).toBeNull();
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Comment' })));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box()!, 'Two problems to fix.');
      box()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'No verdict' })));
    expect(box()).toBeNull();
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Comment' })));
    expect(box()?.value).toBe('Two problems to fix.');
  });

  it('says why GitLab could not be asked when nothing was published', async () => {
    nextResult = { kind: 'rejected', reason: 'admission_failed', failure: { class: 'transient', code: 'gitlab-unavailable' } };
    const detail = await mountControl('merge-request');
    await act(async () => detail.controls.press('Publish 1 comment'));
    await expect(detail.getByText('The provider could not be reached. Try again.')).resolves.toBeDefined();
  });

  it('refuses a verdict from a moved Review and leaves comments-only enabled', async () => {
    const detail = await mountControl('merge-request', {
      input: { ...INPUT, admittedReview: { reviewId: 'selected-review', roundOrdinal: 1 } },
      reviewedHead: `${HEAD.slice(0, -1)}${HEAD.endsWith('f') ? 'e' : 'f'}`,
      proposals: PROPOSALS,
    });
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Request changes' })));
    const box = document.body.querySelector('textarea');
    if (!box) throw new Error('Expected the verdict summary editor');
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(box, 'Review findings for the previous commit.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(detail.getByText('The pull request has new commits. Review the current commit before publishing this verdict.'))
      .resolves.toBeDefined();
    expect(detail.controls.presentation('Publish 1 comment')).toMatchObject({ disabled: true });
    await expect(detail.controls.press('Publish 1 comment')).rejects.toThrow('Disabled host-rendered Action control');
    expect(recorded).toHaveLength(0);

    await act(async () => detail.press(await detail.getByRole('radio', { name: 'No verdict' })));
    expect(detail.controls.presentation('Publish 1 comment')).toMatchObject({ disabled: false });
    expect(recorded).toHaveLength(0);
  });

  it('keeps a verdict unavailable, with its reason, while the preview cannot be read, and posts no summary without its findings', async () => {
    const detail = await mountControl('merge-request', {
      input: { ...INPUT, admittedReview: { reviewId: 'selected-review', roundOrdinal: 1 } },
      previewError: new PluginError({ code: 'review_record_unavailable', message: 'The Review could not be read.' }),
      proposals: PROPOSALS,
    });
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Comment' })));
    const box = document.body.querySelector('textarea');
    if (!box) throw new Error('Expected the verdict summary editor');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Findings are not loaded.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(detail.getByText('Publishing waits until the review’s commit can be verified.')).resolves.toBeDefined();
    expect(detail.controls.presentation('Publish 1 comment')).toMatchObject({ disabled: true });
    await expect(detail.controls.press('Publish 1 comment')).rejects.toThrow('Disabled host-rendered Action control');
    expect(recorded).toHaveLength(0);

    await act(async () => detail.press(await detail.getByRole('radio', { name: 'No verdict' })));
    expect(detail.controls.presentation('Publish 1 comment')).toMatchObject({ disabled: false });
  });

  it.each([false, true])('previews the verdict as Markdown with a native Walkthrough fold (walkthrough=%s)', async withWalkthrough => {
    const detail = await mountControl('merge-request', {
      input: { ...INPUT, admittedReview: { reviewId: 'selected-review', roundOrdinal: 1 } },
      withWalkthrough,
      proposals: { status: 'ready', proposals: [{
        ...PROPOSAL,
        finding: { id: 'model-finding', severity: 'high', category: 'correctness',
          title: 'Keep retry state consistent', summary: 'Current retry policy discards the saved attempt.' },
      }] },
    });
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Request changes' })));
    const box = document.body.querySelector('textarea');
    if (!box) throw new Error('Expected the verdict summary editor');
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    const authored = 'Check the retry behavior before merging.';
    await act(async () => {
      setValue.call(box, authored);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const readPreview = () => document.body.querySelector('[data-testid="gitlab-review-publication-preview"]')?.textContent;
    await vi.waitFor(() => expect(readPreview()).toContain('Quality: 3/5 (median of 2). Reviewer scores: Claude 2, Codex 5.'));
    const walkthroughLabel = 'Walkthrough · 1 stop';
    if (withWalkthrough) {
      const fold = await detail.getByRole('button', { name: walkthroughLabel });
      expect(readPreview()).not.toContain('The new scheduler owns retries.');
      await act(async () => detail.press(fold));
      expect(readPreview()).toContain('The new scheduler owns retries.');
      expect(readPreview()).not.toContain('Keep this extra detail in Happier.');
      const include = await detail.getByRole('switch', { name: 'Include the walkthrough' });
      await act(async () => detail.press(include));
      expect(readPreview()).not.toContain(walkthroughLabel);
      await act(async () => detail.press(await detail.getByRole('switch', { name: 'Include the walkthrough' })));
      expect(readPreview()).toContain(walkthroughLabel);
    }
    const preview = readPreview();
    expect(preview).toContain(authored);
    // Happier's preview names the short head; the posted body below keeps the whole revision.
    expect(preview).toContain(`Head: ${HEAD.slice(0, 7)}`);
    expect(preview).not.toContain(HEAD);
    expect(preview).toContain('Reviewed with Happier');
    expect(preview).not.toMatch(/Open in Happier|Fix in Happier/);
    expect(preview).not.toContain('<details>');

    await act(async () => detail.controls.press('Publish 1 comment'));
    const submittedBody = [
      '**Request changes · 1 finding**',
      `Head: ${HEAD}`,
      authored,
      '**Should fix**\n- Keep retry state consistent',
      'Quality: 3/5 (median of 2). Reviewer scores: Claude 2, Codex 5.',
      ...(withWalkthrough ? [`<details>\n<summary>${walkthroughLabel}</summary>\n\n- **Retry ownership.** The new scheduler owns retries.\n\n</details>`] : []),
      'Reviewed with Happier',
    ].join('\n\n');
    expect(recorded.at(-1)).toMatchObject({
      action: actionRef(GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestSubmitReview),
      input: { publicationPlan: { verdict: { kind: 'requestChanges', body: submittedBody } } },
    });
  });

  describe('the shared Publish sheet drives the one publication plan', () => {
    const finding = (id: string, severity: 'blocker' | 'nit', title: string, line: number) => ({
      ...PROPOSAL,
      id,
      threadId: id,
      body: `${title}.`,
      anchor: { kind: 'line', filePath: 'src/retry/policy.ts', line, side: 'after' },
      finding: { id: `finding-${id}`, severity, category: 'correctness', title, summary: `${title}.` },
    }) as typeof PROPOSAL;
    const THREE: GitlabReviewProposalReadV1 = { status: 'ready', proposals: [
      PROPOSAL,
      finding('review-comment-2', 'blocker', 'Timer survives a manual reconnect', 57),
      finding('review-comment-3', 'nit', 'README example uses the old option name', 88),
    ] };
    const entryIds = () => (recorded.at(-1)?.input as { publicationPlan: { entries: Array<{ happierCommentId: string }> } })
      .publicationPlan.entries.map(entry => entry.happierCommentId);

    it('posts only the checked findings and counts them on Publish', async () => {
      const detail = await mountControl('merge-request', { input: INPUT, proposals: THREE });
      // Nits start unchecked and stay listed as not posted.
      await expect(detail.getByRole('checkbox', { name: 'README example uses the old option name' }))
        .resolves.toMatchObject({ state: { checked: false } });
      await expect(detail.getByText('Nit · policy.ts:88 · not posted')).resolves.toBeDefined();
      await expect(detail.getByText('2 of 3 · ignored ones are never posted')).resolves.toBeDefined();
      expect(detail.controls.presentation('Publish 2 comments')?.disabled).toBe(false);

      await act(async () => detail.press(await detail.getByRole('checkbox', { name: 'Timer survives a manual reconnect' })));
      expect(detail.controls.presentation('Publish 2 comments')).toBeUndefined();
      await act(async () => detail.controls.press('Publish 1 comment'));
      expect(recorded.at(-1)?.action).toMatchObject(actionRef(GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestSubmitReview));
      expect(entryIds()).toEqual([PROPOSAL.id]);
    });

    it('leaves the walkthrough out of the preview and the posted summary when it is switched off', async () => {
      const detail = await mountControl('merge-request', {
        input: { ...INPUT, admittedReview: { reviewId: 'selected-review', roundOrdinal: 1 } },
        withWalkthrough: true,
        proposals: THREE,
      });
      await act(async () => detail.press(await detail.getByRole('radio', { name: 'Comment' })));
      const box = document.body.querySelector('textarea');
      if (!box) throw new Error('Expected the summary editor');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Two findings to fix.');
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const readPreview = () => document.body.querySelector('[data-testid="gitlab-review-publication-preview"]')?.textContent ?? '';
      await vi.waitFor(() => expect(readPreview()).toContain('Walkthrough · 1 stop'));
      expect(readPreview()).toContain('2 inline comments');
      await expect(detail.getByText('Folded under the summary · 1 stop, its title and first sentence')).resolves.toBeDefined();

      await act(async () => detail.press(await detail.getByRole('switch', { name: 'Include the walkthrough' })));
      expect(readPreview()).not.toContain('Walkthrough');
      await act(async () => detail.controls.press('Publish 2 comments'));
      const verdict = (recorded.at(-1)?.input as { publicationPlan: { verdict: { body: string } } }).publicationPlan.verdict;
      expect(verdict.body).toContain('Two findings to fix.');
      expect(verdict.body).not.toContain('Walkthrough');
      expect(entryIds()).toEqual([PROPOSAL.id, 'review-comment-2']);
    });

    it('cannot publish once every finding is unchecked', async () => {
      const detail = await mountControl('merge-request', { input: INPUT, proposals: THREE });
      for (const name of [PROPOSAL.body, 'Timer survives a manual reconnect']) {
        await act(async () => detail.press(await detail.getByRole('checkbox', { name })));
      }
      await expect(detail.getByText('0 of 3 · ignored ones are never posted')).resolves.toBeDefined();
      expect(detail.controls.presentation('Publish review')?.disabled).toBe(true);
      expect(recorded).toHaveLength(0);
    });

    it('offers an accepted finding unchecked, and publishes a verdict without it', async () => {
      const accepted = { ...finding('review-comment-5', 'blocker', 'Reconnect loses the lease', 12), state: 'open' } as typeof PROPOSAL;
      const detail = await mountControl('merge-request', { input: INPUT, proposals: { status: 'ready', proposals: [accepted] } });
      await expect(detail.getByRole('checkbox', { name: 'Reconnect loses the lease' })).resolves.toMatchObject({ state: { checked: false } });
      await act(async () => detail.press(await detail.getByRole('radio', { name: 'Approve' })));
      await expect.poll(() => detail.controls.presentation('Publish review')?.disabled).toBe(false);
      await act(async () => detail.press(await detail.getByRole('checkbox', { name: 'Reconnect loses the lease' })));
      await act(async () => detail.controls.press('Publish 1 comment'));
      expect(entryIds()).toEqual(['review-comment-5']);
    });

    it('says before publishing which comment has no line on this change, and where it goes', async () => {
      const earlier = finding('review-comment-6', 'blocker', 'Lease is dropped on resume', 21);
      const detail = await mountControl('merge-request', { input: INPUT, proposals: { status: 'ready', proposals: [
        THREE.proposals[1]!,
        { ...earlier, snapshot: { ...earlier.snapshot, diffContext: { side: 'after', baseSha: BASE, headSha: 'd'.repeat(40) } } } as typeof PROPOSAL,
      ] } });
      await expect(detail.getByText('No line on this change, posted as a comment on the whole pull request: Lease is dropped on resume')).resolves.toBeDefined();
      await act(async () => detail.press(await detail.getByRole('radio', { name: 'Approve' })));
      await expect(detail.getByText('No line on this change, posted in the review summary: Lease is dropped on resume')).resolves.toBeDefined();
      // Its row doesn't call it an inline comment; the line above says where it goes.
      await expect(detail.queryByText('Blocker · policy.ts:21 · inline comment')).resolves.toBeUndefined();
      await expect(detail.getByText('Blocker · policy.ts:21')).resolves.toBeDefined();
      await expect(detail.getByText('1 inline comment')).resolves.toBeDefined();
      await act(async () => detail.press(await detail.getByRole('checkbox', { name: 'Lease is dropped on resume' })));
      await expect(detail.queryByText('No line on this change, posted in the review summary: Lease is dropped on resume')).resolves.toBeUndefined();
    });

    it('keeps every finding unchecked when the next page of proposals loads', async () => {
      const detail = await mountControl('merge-request', { input: INPUT, proposals: THREE, pages: [
        THREE.proposals,
        [finding('review-comment-4', 'blocker', 'A delayed reconnect drops the active timer', 9)],
      ] });
      for (const name of [PROPOSAL.body, 'Timer survives a manual reconnect']) {
        await act(async () => detail.press(await detail.getByRole('checkbox', { name })));
      }
      await expect(detail.getByText('0 of 3 · ignored ones are never posted')).resolves.toBeDefined();
      // Reading more proposals republishes the ready list with the next page appended.
      await act(async () => detail.press(await detail.getByRole('button', { name: 'Read more' })));
      await expect(detail.getByText('0 of 4 · ignored ones are never posted')).resolves.toBeDefined();
      for (const name of [PROPOSAL.body, 'Timer survives a manual reconnect', 'A delayed reconnect drops the active timer']) {
        await expect(detail.getByRole('checkbox', { name })).resolves.toMatchObject({ state: { checked: false } });
      }
      expect(detail.controls.presentation('Publish review')?.disabled).toBe(true);
      expect(recorded).toHaveLength(0);
    });
  });

  it('lets the mounted commands edit the open draft the person sees, and the checklist change the same draft', async () => {
    // The Triage detail host's panel registry, as the mounted Action reaches it: bindings by intent, commands listed.
    const bound = new Map<string, { invoke: TriageSourcePanelHandlerV1; commands: readonly TriageSourcePanelCommandV1[] }>();
    const panelActions: TriageSourcePanelActionsV1 = {
      bind(key, invoke, commands) { bound.set(key, { invoke, commands }); return () => { bound.delete(key); }; },
      execute: async (operation, signal) => await bound.get(triageSourcePanelIntentKeyV1(operation))?.invoke(operation, signal ?? new AbortController().signal)
        ?? { status: 'unavailable' },
    };
    const commands = () => [...bound.values()].flatMap((binding) => binding.commands);
    const THREE_WITH_WALKTHROUGH: GitlabReviewProposalReadV1 = { status: 'ready', proposals: [
      { ...PROPOSAL, finding: { id: 'finding-1', severity: 'blocker', category: 'correctness', title: 'Timer survives a manual reconnect', summary: 'x.' } } as typeof PROPOSAL,
      { ...PROPOSAL, id: 'review-comment-nit', threadId: 'review-comment-nit',
        finding: { id: 'finding-nit', severity: 'nit', category: 'style', title: 'README example uses the old option name', summary: 'y.' } } as typeof PROPOSAL,
    ] };
    const detail = await mountControl('merge-request', {
      input: { ...INPUT, admittedReview: { reviewId: 'selected-review', roundOrdinal: 1 } },
      withWalkthrough: true,
      proposals: THREE_WITH_WALKTHROUGH,
      panelActions,
    });
    const finding = (proposalId: string) => commands().find((row) =>
      row.operation.kind === 'setPublicationFindingIncluded' && row.operation.proposalId === proposalId);
    expect(finding(PROPOSAL.id)?.operation).toMatchObject({ included: false });
    expect(finding('review-comment-nit')?.operation).toMatchObject({ included: true });
    // The command leaves the blocker out of the draft the person sees, and the Publish count follows.
    await act(async () => { expect(await panelActions.execute(finding(PROPOSAL.id)!.operation)).toEqual({ status: 'applied' }); });
    await expect(detail.getByRole('checkbox', { name: 'Timer survives a manual reconnect' })).resolves.toMatchObject({ state: { checked: false } });
    expect(finding(PROPOSAL.id)?.operation).toMatchObject({ included: true });
    // The person's press changes the same draft the commands read.
    await act(async () => detail.press(await detail.getByRole('checkbox', { name: 'README example uses the old option name' })));
    expect(finding('review-comment-nit')?.operation).toMatchObject({ included: false });
    expect(detail.controls.presentation('Publish 1 comment')).toBeDefined();
    // The walkthrough switch has its command too, once a verdict carries a summary to fold it under.
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Comment' })));
    const walkthrough = () => commands().find((row) => row.operation.kind === 'setPublicationWalkthroughIncluded');
    await vi.waitFor(() => expect(walkthrough()?.operation).toMatchObject({ included: false }));
    await act(async () => { expect(await panelActions.execute(walkthrough()!.operation)).toEqual({ status: 'applied' }); });
    await expect(detail.getByRole('switch', { name: 'Include the walkthrough' })).resolves.toMatchObject({ state: { checked: false } });
  });

  it('reports a declined host confirmation as canceled with no provider completion', async () => {
    nextError = new PluginError({
      code: 'plugin_action_current_intent_rejected',
      message: 'The current confirmation intent was declined.',
    });
    const detail = await mountControl('merge-request');
    await act(async () => detail.controls.press('Publish 1 comment'));
    await expect(detail.getByText('Publication canceled')).resolves.toBeDefined();
    await expect(detail.getByText('Nothing was sent to GitLab.')).resolves.toBeDefined();
    expect(completed).toBe(0);
  });

  it('discloses the typed Action refusal after publishing a review', async () => {
    nextError = new PluginError({
      code: 'review_comment_permission_denied',
      message: 'The linked review does not allow publication.',
      details: { requestId: 'gitlab-review-request', reasonCode: 'publication_claim' },
      failureCause: { phase: 'gitlab.provider_check', errorClass: 'Error', errorCode: 'gitlab_forbidden', httpStatus: 403 },
    });
    const detail = await mountControl('merge-request');
    await act(async () => detail.controls.press('Publish 1 comment'));
    await expect(detail.getByText('The linked review does not allow publication.')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('gitlab-review-request');
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Details' })); });
    expect(document.body.textContent).toContain('review_comment_permission_denied');
    expect(document.body.textContent).toContain('Request ID: gitlab-review-request');
    expect(document.body.textContent).toContain('Cause: gitlab_forbidden');
    expect(document.body.textContent).toContain('Reason code: publication_claim');
  });

  it('requests the canonical exact get after an error that may have followed dispatch', async () => {
    nextError = new PluginError({
      code: 'gitlab-publication-dispatch-failed',
      message: 'The handler did not return a publication result.',
    });
    const detail = await mountControl('merge-request');
    await act(async () => detail.controls.press('Publish 1 comment'));
    await expect(detail.getByText('The handler did not return a publication result.')).resolves.toBeDefined();
    expect(completed).toBe(1);
  });

  it.each([
    { verdict: 'approve', choice: 'Approve', report: 'Approved.' },
    { verdict: 'requestChanges', choice: 'Request changes', report: 'Changes requested.' },
  ])('reports a confirmed $verdict after the explicit second press about existing drafts', async ({ verdict, choice, report }) => {
    nextResult = {
      kind: 'rejected',
      reason: 'preexisting_drafts',
      preexistingDraftCount: 2,
      preexistingDraftIds: ['draft-9', 'draft-10'],
    } as JsonValue;
    const detail = await mountControl('merge-request');
    await act(async () => detail.press(await detail.getByRole('radio', { name: choice })));
    await act(async () => detail.controls.press('Publish 1 comment'));

    expect(recorded).toHaveLength(1);
    await expect(detail.getByText(
      'Happier left 2 existing draft(s) pending and published nothing. Continue only if you want to publish this Happier review without those drafts.',
    )).resolves.toBeDefined();

    nextResult = {
      ...SETTLED,
      publication: {
        ...SETTLED.publication,
        verdict: { publicationCorrelationId: 'V'.repeat(43), outcome: { kind: 'published', externalRef: '92' } },
      },
    };
    await act(async () => detail.controls.press('Continue without publishing existing drafts'));
    expect(recorded).toHaveLength(2);
    expect(recorded.at(-1)).toMatchObject({
      input: { acknowledgedPreexistingDraftIds: ['draft-9', 'draft-10'], publicationPlan: { verdict: { kind: verdict } } },
    });
    expect(document.body.textContent).toContain(report);
  });

  it('binds a reply to the exact review-thread subtarget before dispatch', async () => {
    const detail = await mountControl('thread-reply');
    await act(async () => detail.press(await detail.getByRole('radio', { name: PROPOSAL.body })));
    await act(async () => detail.controls.press('Publish reply'));
    expect(recorded).toEqual([{
      action: actionRef(GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestThreadReply),
      input: expect.objectContaining({
        discussionId: 'discussion-7',
        publicationPlan: expect.objectContaining({
          target: expect.objectContaining({
            subtarget: { kindId: 'review-thread', targetId: 'discussion-7' },
          }),
          baseRevision: null,
          headRevision: null,
        }),
      }),
    }]);
  });

  it('mounts issue/comment as an unversioned top-level publication', async () => {
    const detail = await mountControl('issue-comment');
    await act(async () => detail.press(await detail.getByRole('radio', { name: PROPOSAL.body })));
    await act(async () => detail.controls.press('Publish comment'));
    expect(recorded).toEqual([{
      action: actionRef(GITLAB_TRIAGE_MUTATION_ACTION_IDS.issueComment),
      input: expect.objectContaining({
        publicationPlan: expect.objectContaining({
          target: expect.objectContaining({ subtarget: null, entryRef: expect.objectContaining({ kindId: 'issue' }) }),
          baseRevision: null,
          headRevision: null,
        }),
      }),
    }]);
  });

  it.each([
    ['merge-request', 'Publish 1 comment'],
    ['thread-reply', 'Publish reply'],
    ['issue-comment', 'Publish comment'],
  ] as const)('reads the entry again and holds the %s control after an unreadable answer', async (kind, title) => {
    nextResult = { kind: 'unexpected-publication-result' } as JsonValue;
    const detail = await mountControl(kind);
    if (kind !== 'merge-request') await act(async () => detail.press(await detail.getByRole('radio', { name: PROPOSAL.body })));
    await act(async () => detail.controls.press(title));
    expect(completed).toBe(1);
    expect(detail.controls.presentation(title)?.disabled).toBe(true);
    await expect(detail.getByText('The publication result is unreadable')).resolves.toBeDefined();
  });
});
