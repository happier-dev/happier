// @vitest-environment jsdom
import React, { act } from 'react';
import { defineUiSurface, type CommentWalkProps } from '@happier-dev/plugin-ui';
import { TriageActivityAgentProvider, TriageCommentFixProvider, type TriagePullRequestCommentFixV1 } from '@happier-dev/triage-sources/ui';
import type { PluginUiActionControlEventV1, RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit, PluginUiTestkitExecuteActionInput } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { completeReviewComment } from '../../../../../plugin-ui/src/testing/reviewPublicationPreview.testSupport.js';
import { formatTriageTimestampV1, TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GITHUB_CONNECTED_ACCOUNT_PURPOSE,
  GITHUB_PLUGIN_ID,
} from '../../observations/githubProviderContracts.js';
import {
  GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1,
  GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1,
} from '../../triage/contribution.js';

import type { GithubFeedbackResultV1 } from '../../triage/detail/contracts.js';
import { encodeGithubTriageConfiguration } from '../../triage/configuration.js';
import { readGithubFeedback } from '../../triage/detailOperations.js';
import { createStubGithubTransport } from '../../triage/testkit/githubTriage.test-support.js';
import { renderSurface } from '../renderSurface.js';
import { sendGithubGraphqlRequest } from '../../triage/mutations/graphql.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let declineSuggestion = false;
let refuseSuggestion = false;

const SOURCE_CONTRIBUTION = Object.freeze({
  pluginId: GITHUB_PLUGIN_ID,
  localId: 'github-forge',
});

const OBSERVED_AT_MS = 1_760_000_700_000;
/** The locale `createSurfaceContextFixture` mounts this surface under. */
const SURFACE_LOCALE = 'en-GB';
const HEAD_REVISION = '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29';

function launchInput(
  kindId: 'pull-request' | 'issue',
  facts: readonly JsonValue[] = [],
  linkedSessions: readonly JsonValue[] = [],
): JsonValue {
  const token = encodeGithubTriageConfiguration({
    v: 1, scope: { kind: 'repository', repositoryKey: 'octo-org/example-app' },
  });
  if (token === null) throw new Error('Expected a valid fixture configuration');
  return {
    v: 1,
    instance: {
      v: 1,
      instance: {
        source: SOURCE_CONTRIBUTION,
        sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70',
      },
      binding: {
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
        account: {
          service: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-account' },
          accountId: 'account-1',
        },
      },
      localInstanceKey: 'github.com',
      configuration: { v: 1, token },
    },
    observation: {
      entryRef: {
        source: SOURCE_CONTRIBUTION,
        kindId,
        collisionScope: 'github:1296269',
        entryId: '1284',
      },
      observedAtMs: OBSERVED_AT_MS,
      locator: {
        v: 1,
        webUrl: 'https://github.com/octo-org/example-app/pull/1284',
        displayPath: 'octo-org/example-app#1284',
        routingToken: 'octo-org/example-app',
      },
      snapshot: {
        v: 1,
        title: 'Consolidate the duplicated normalizer',
        scopeLabel: 'octo-org/example-app',
        state: { presentation: 'active', nativeLabel: 'Open' },
        facts,
      },
      viewer: { involvement: ['reviewRequested'] },
    },
    linkedSessions,
  } as JsonValue;
}

/** The five independent reads the Feedback plane composes. */
const answers: {
  comments: JsonValue;
  threads: JsonValue;
  reviews: JsonValue;
  requests: JsonValue;
  checks: JsonValue;
} = {
  comments: { kind: 'comments', rows: [] },
  threads: { kind: 'threads', rows: [] },
  reviews: { kind: 'reviews', rows: [] },
  requests: { kind: 'requests', rows: [] },
  checks: {
    kind: 'checks',
    headRevision: HEAD_REVISION,
    state: 'none',
    rows: [],
    omittedRowCount: 0,
    projectionTruncated: false,
  },
};

const dispatched: string[] = [];
const mutationInputs: unknown[] = [];
const mounted: PluginUiTestkit[] = [];
const pageRefreshes = new WeakMap<PluginUiTestkit, () => void>();
const githubControls = new WeakMap<PluginUiTestkit, ReturnType<typeof createPluginUiActionControlTestHost>>();
const suggestionControls = new WeakMap<PluginUiTestkit, ReturnType<typeof createPluginUiActionControlTestHost>>();
const publishControls = new WeakMap<PluginUiTestkit, () => {
  publish(event: PluginUiActionControlEventV1): void;
  presentation: { title: string; disabled?: boolean };
} | undefined>();
/** What the App's walk is given, and what the page's Fix gets from it. Only an App that offers the walk draws it. */
let offersWalk = false;
let walk: CommentWalkProps | null = null;
const fixes: TriagePullRequestCommentFixV1[] = [];
const commentFix = {
  recipient: { label: 'Claude', agentId: 'claude' }, activate: () => {},
  send: async (fix: TriagePullRequestCommentFixV1) => { fixes.push(fix); return { status: 'done' as const }; },
};
const deviceDrafts = new Map<string, JsonValue>();
let reviewRefusal = false;
let subscriptionFailure: JsonValue | null = null;
let nextChecksGate: Promise<JsonValue> | null = null;

function withFeedbackPageEvidence(value: JsonValue): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  if ('kind' in value && value.kind === 'unavailable') return value;
  return {
    ...value,
    omittedRowCount: 'omittedRowCount' in value ? value.omittedRowCount : 0,
    projectionTruncated: 'projectionTruncated' in value ? value.projectionTruncated : false,
  } as JsonValue;
}

async function mountFeedback(
  input: JsonValue,
  platform: 'web' | 'ios' = 'web',
  feedbackContext?: Parameters<typeof readGithubFeedback>[1],
  readThreadReplies?: (cursor: string) => JsonValue,
  commentReply: 'applied' | 'uncertain' = 'applied',
): Promise<PluginUiTestkit> {
  let fixture!: PluginUiTestkit;
  let refreshPage = () => {};
  function MountedPage({ context }: { context: RenderContext }): React.ReactElement {
    const [generation, setGeneration] = React.useState(0);
    refreshPage = () => setGeneration((value) => value + 1);
    const body = renderSurface(context);
    if (body !== null && !React.isValidElement(body)) throw new Error('Expected a native GitHub surface');
    return <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration: generation }}>
      <TriageCommentFixProvider value={commentFix}>{body}</TriageCommentFixProvider>
    </TriageActivityAgentProvider>;
  }
  const executeBoundary = async ({ action, input: actionInput }: Pick<PluginUiTestkitExecuteActionInput, 'action' | 'input'>): Promise<JsonValue> => {
          if (action === 'scm.suggestion.apply') {
            mutationInputs.push({ localId: action, input: actionInput });
            return { success: false, files: [
              { path: 'src/pump.ts', status: 'applied' },
              { path: 'src/tail.ts', status: 'refused', errorCode: 'suggestion_outdated', error: 'changed' },
            ] };
          }
          if (action === 'reviews.comments.list') {
            dispatched.push(action);
            return {
              items: [completeReviewComment({
                id: 'review-comment-1',
                reviewId: 'review-publication',
                body: 'Please keep the returned error.',
                serverRevision: 3,
                anchor: { kind: 'file', filePath: 'src/pump.ts' },
                snapshot: {
                  kind: 'text',
                  selectedLines: ['return error;'],
                  beforeContext: [],
                  afterContext: [],
                  selectedLinesHash: 'selected-hash',
                  contextWindowHash: 'context-hash',
                  capturedAt: OBSERVED_AT_MS,
                  fileLength: 80,
                  source: 'committed',
                  commitSha: HEAD_REVISION,
                  isUncommitted: false,
                  isUntracked: false,
                  truncated: false,
                  hasBidiControls: false,
                  likelyMinified: false,
                },
                linkedRefs: [{
                  kind: 'pullRequest',
                  url: 'https://github.com/octo-org/example-app/pull/1284',
                }],
              })],
              cursor: null,
            } as JsonValue;
          }
          const localId = (action as { localId: string }).localId;
          if (localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readCapabilities) {
            return {
              kind: 'capabilities',
              operations: Object.fromEntries(Object.keys(GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1)
                .map((key) => [key, { kind: 'available' }])),
              mergeMethods: {
                merge: { kind: 'available' },
                squash: { kind: 'available' },
                rebase: { kind: 'available' },
              },
            } as JsonValue;
          }
          if (localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readFeedback) {
            const { connection, cursor } = actionInput as {
              connection: keyof typeof answers | 'all' | 'threadReplies'; cursor?: string;
            };
            dispatched.push(`${localId}:${connection}`);
            if (feedbackContext !== undefined) {
              return projectNativeJsonValueForTransport(await readGithubFeedback(actionInput, feedbackContext));
            }
            if (connection === 'all') {
              const slice = (value: JsonValue) => {
                const shaped = withFeedbackPageEvidence(value) as Record<string, JsonValue>;
                if (shaped.kind === 'unavailable') return shaped;
                const { kind: _kind, ...rest } = shaped;
                return rest;
              };
              return {
                kind: 'all',
                comments: slice(answers.comments),
                threads: slice(answers.threads),
                reviews: slice(answers.reviews),
                requests: slice(answers.requests),
              } as JsonValue;
            }
            if (connection === 'threadReplies') {
              if (readThreadReplies === undefined || cursor === undefined) throw new Error('Unexpected thread reply request');
              return withFeedbackPageEvidence(readThreadReplies(cursor));
            }
            return withFeedbackPageEvidence(answers[connection]);
          }
          dispatched.push(localId);
          if (localId === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview) {
            // The Overview read states the detail's checks from its own rollup.
            const gate = nextChecksGate;
            nextChecksGate = null;
            const answer = (gate === null ? answers.checks : await gate) as Record<string, JsonValue>;
            if (answer.kind !== 'checks') return answer as JsonValue;
            const { kind: _kind, ...checks } = answer;
            return { kind: 'overview', kindId: 'pull-request', observedAtMs: 1_760_000_800_000,
              headRevision: checks.headRevision, branchUpdateEligibility: 'not-behind', checks,
              ...(subscriptionFailure === null ? {} : { viewerSubscription: 'SUBSCRIBED' }) } as JsonValue;
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadResolution) {
            mutationInputs.push(actionInput);
            return { kind: 'applied', effect: 'changed' };
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentDelete) {
            mutationInputs.push({ localId, input: actionInput });
            return { kind: 'applied', effect: 'alreadySatisfied' };
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentEdit) {
            mutationInputs.push(actionInput);
            const edit = actionInput as { target: { id: string }; body: string };
            return { kind: 'applied', effect: 'changed', comment: { id: edit.target.id, body: edit.body } };
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.entryUnsubscribe && subscriptionFailure !== null) {
            return subscriptionFailure;
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewCreate) {
            mutationInputs.push({ localId, input: actionInput });
            const request = actionInput as { body?: string };
            answers.reviews = { kind: 'reviews', rows: [{ id: 'PRR_created', author: 'me',
              body: request.body ?? '', state: 'PENDING', editable: true }] };
            return { kind: 'applied', effect: 'changed', review: { id: 'PRR_created', state: 'PENDING', body: request.body ?? '' } };
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.reviewDismiss
            || localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewSubmit
            || localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewDelete) {
            mutationInputs.push({ localId, input: actionInput });
            if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewDelete) answers.reviews = { kind: 'reviews', rows: [] };
            const review = actionInput as { reviewId: string };
            return { kind: 'applied', effect: 'changed', review: { id: review.reviewId, state: 'DISMISSED' } };
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate) {
            mutationInputs.push({ localId, input: actionInput });
            return commentReply === 'uncertain' ? { kind: 'uncertain' } : { kind: 'applied', effect: 'changed',
              comment: { id: 'PRRC_mine', body: (actionInput as { body: string }).body, author: 'me' } };
          }
          if (localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestThreadReply) {
            mutationInputs.push(actionInput);
            return {
              kind: 'settled',
              publication: {
                publicationPlanId: 'P'.repeat(43),
                entries: [{
                  happierCommentId: 'review-comment-1',
                  publicationCorrelationId: 'C'.repeat(43),
                  outcome: { kind: 'uncertain' },
                }],
                verdict: { kind: 'notRequested' },
              },
            };
          }
          throw new Error(`unexpected action ${localId}`);
  };
  const githubHost = createPluginUiActionControlTestHost(async request => {
    if (reviewRefusal && typeof request.action !== 'string'
      && request.action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewCreate) {
      return { ok: false, errorCode: 'contributed_action_unavailable', error: 'contributed_action_unavailable' };
    }
    return { ok: true, result: await executeBoundary(request) };
  });
  const githubSlots = new Set<string>();
  const suggestionHost = createPluginUiActionControlTestHost(async ({ action, input }) => {
    if (declineSuggestion) { declineSuggestion = false; return { ok: false, errorCode: 'approval_rejected', error: 'Declined' }; }
    if (refuseSuggestion) {
      refuseSuggestion = false;
      return {
        ok: false, errorCode: 'session_not_found', error: 'The linked Session is unavailable.',
        requestId: 'suggestion-apply-request',
        failureCause: { phase: 'scm.suggestion.apply', errorClass: 'Error', errorCode: 'session_not_found', httpStatus: null },
      };
    }
    mutationInputs.push({ localId: action, input });
    return { ok: true, result: { success: false, files: [
      { path: 'src/pump.ts', status: 'applied' },
      { path: 'src/tail.ts', status: 'refused', errorCode: 'suggestion_outdated', error: 'changed' },
    ] } };
  });
  const suggestionSlots = new Set<string>();
  let boundPublish: { publish(event: PluginUiActionControlEventV1): void; presentation: { title: string; disabled?: boolean } } | undefined;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-201', mountNonce: 'fixture-mount-201' },
      authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
      surface: defineUiSurface((context) => <MountedPage context={context} />),
      surfaceContext: createSurfaceContextFixture({ platform }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(offersWalk ? { commentWalk: (props) => { walk = props; return null; } } : undefined),
      launchInput: input,
      handlers: {
        actionControl: async (hostInput) => {
          const { request, publish } = hostInput;
          if (request.kind === 'bind' && request.action === 'scm.suggestion.apply') suggestionSlots.add(request.subscriptionId);
          if (suggestionSlots.has(request.subscriptionId)) return suggestionHost.handler(hostInput);
          if (request.kind === 'bind' && typeof request.action !== 'string'
            && request.action.localId !== GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate) githubSlots.add(request.subscriptionId);
          if (githubSlots.has(request.subscriptionId)) return githubHost.handler(hostInput);
          if (request.kind === 'bind') {
            expect(request.action).toEqual({ pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate });
            boundPublish = { publish, presentation: request.presentation };
            return;
          }
          if (request.kind === 'update') {
            if (boundPublish) boundPublish.presentation = request.presentation;
            return;
          }
          if (request.preparation === null) return;
          const actionInput = request.preparation.input;
          mutationInputs.push(actionInput);
          publish({ kind: 'settled', requestId: request.requestId, execution: { ok: true, result: commentReply === 'uncertain'
            ? { kind: 'uncertain' } : {
            kind: 'applied', effect: 'changed', comment: {
              id: 'IC_posted', body: (actionInput as { body: string }).body, author: 'me', createdAtMs: OBSERVED_AT_MS,
              deletable: true,
            },
          } } });
        },
        executeAction: executeBoundary,
        presentActionFailure({ failure }) {
          if (failure.errorCode === 'session_not_found') {
            return {
              reason: failure.message ?? failure.error ?? failure.errorCode,
              nextStep: null,
              technicalDetails: [
                ...(failure.requestId ? [{ key: 'requestId', label: 'Request ID', value: failure.requestId }] : []),
                ...(failure.failureCause ? [{ key: 'causePhase', label: 'Cause phase', value: failure.failureCause.phase }] : []),
              ],
            };
          }
          expect(failure.errorCode).toBe('contributed_action_unavailable');
          return { reason: 'This action is unavailable. Check the plugin and machine connection.', nextStep: null, technicalDetails: [] };
        },
        deviceState(request) {
          // The web device adapter rejects backslashes in its namespaced key.
          if (JSON.stringify([request.key]).includes('\\')) {
            return { status: 'unavailable', reason: 'storage_unavailable' };
          }
          if (request.operation === 'write') deviceDrafts.set(request.key, request.value);
          if (request.operation === 'remove') deviceDrafts.delete(request.key);
          return { status: 'ready', value: deviceDrafts.get(request.key) ?? null };
        },
      },
    }) as PluginUiTestkit;
  });
  pageRefreshes.set(fixture, () => refreshPage());
  // Binding happens when Activity opens, after this mount returns.
  suggestionControls.set(fixture, suggestionHost);
  githubControls.set(fixture, githubHost);
  publishControls.set(fixture, () => boundPublish);
  mounted.push(fixture);
  return fixture;
}

async function refreshPage(detail: PluginUiTestkit): Promise<void> {
  await act(async () => { pageRefreshes.get(detail)!(); });
}

/** The inline remark editor's real field, apart from the Actions panel's own text areas. */
function editorField(): HTMLTextAreaElement | undefined {
  return [...document.querySelectorAll('textarea')]
    .find((area) => ['Comment', 'Review summary'].includes(area.getAttribute('aria-label') ?? '')
      // The shared comment box at the end of Activity is not the inline editor.
      && area.getAttribute('placeholder') !== 'Reply on GitHub…');
}

async function openFeedback(detail: PluginUiTestkit): Promise<void> {
  await act(async () => {
    await detail.press(await detail.getByRole('tab', { name: 'Feedback' }));
  });
}

function resetAnswers(): void {
  answers.comments = { kind: 'comments', rows: [] };
  answers.threads = { kind: 'threads', rows: [] };
  answers.reviews = { kind: 'reviews', rows: [] };
  answers.requests = { kind: 'requests', rows: [] };
  answers.checks = {
    kind: 'checks',
    headRevision: HEAD_REVISION,
    state: 'none',
    rows: [],
    omittedRowCount: 0,
    projectionTruncated: false,
  };
}

afterEach(async () => {
  refuseSuggestion = false;
  dispatched.splice(0);
  mutationInputs.splice(0);
  nextChecksGate = null;
  resetAnswers();
  reviewRefusal = false;
  subscriptionFailure = null;
  deviceDrafts.clear();
  walk = null;
  offersWalk = false;
  fixes.splice(0);
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

/**
 * The mounted `Feedback` plane.
 *
 * The projection behind it is proved in `feedback.test.ts`; what only a mount
 * can prove is that a reviewer is actually OFFERED it, that it reads the
 * authoritative reviews and checks rather than the Timeline panel, and that a
 * failed read leaves the other answers usable.
 */
describe('the mounted GitHub Feedback plane', () => {
  /** Two open conversations and a resolved one, as one read brings them. */
  function answerOpenThreads(): void {
    offersWalk = true;
    const said = (id: string, author: string, body: string) => ({ id, author, body, url: `https://github.com/octo-org/example-app/pull/1284#${id}` });
    const thread = (id: string, isResolved: boolean, path: string, line: number, ...replies: ReturnType<typeof said>[]) => ({
      id, isResolved, path, line, firstReply: replies[0], replyCount: replies.length, replies });
    answers.threads = { kind: 'threads', rows: [
      thread('PRRT_1', false, 'src/pump.ts', 42, said('PRRC_1', 'maya', 'Report bytes per file.'), said('PRRC_2', 'leeroy', 'Agreed.')),
      thread('PRRT_2', false, 'src/tail.ts', 7, said('PRRC_3', 'ben', 'Rename this?')),
      thread('PRRT_3', true, 'src/done.ts', 1, said('PRRC_4', 'ben', 'Old.')),
    ] } as JsonValue;
  }

  it('hands the open conversations to the walk, and what is to be fixed to the page in one piece without writing to GitHub', async () => {
    answerOpenThreads();
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    expect(walk?.comments).toMatchObject([
      { id: 'PRRT_1', author: 'maya', body: 'Report bytes per file.', path: 'src/pump.ts', line: 42, answers: [{ author: 'leeroy', body: 'Agreed.' }] },
      { id: 'PRRT_2', author: 'ben', body: 'Rename this?' },
    ]);
    expect(walk).toMatchObject({ sourceName: 'GitHub', subject: '#1284', recipient: { label: 'Claude' } });
    // The other one was left as it is, which the walk keeps to itself.
    await act(async () => { await expect(walk!.onFix!(['PRRT_1'], 'Please fix this comment.')).resolves.toEqual({ status: 'done' }); });
    expect(fixes).toEqual([{
      repository: 'github:1296269', repositoryLabel: 'octo-org/example-app', pullRequestNumber: 1284, head: HEAD_REVISION, words: 'Please fix this comment.',
      comments: [{ id: 'PRRT_1', author: 'maya', text: 'Report bytes per file.\n\nleeroy:\nAgreed.', path: 'src/pump.ts', line: 42,
        link: 'https://github.com/octo-org/example-app/pull/1284#PRRC_1' }],
    }]);
    expect(mutationInputs).toEqual([]);
  });

  it.each([['applied', 'done'], ['uncertain', 'uncertain']] as const)('writes a pressed reply into its conversation once: %s', async (commentReply, status) => {
    answerOpenThreads();
    const detail = await mountFeedback(launchInput('pull-request'), 'web', undefined, undefined, commentReply);
    await openFeedback(detail);

    await act(async () => { await expect(walk!.onReply('PRRT_2', 'Done in the next commit.')).resolves.toMatchObject({ status }); });
    expect(mutationInputs).toEqual([{ localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate,
      input: expect.objectContaining({ threadId: 'PRRT_2', body: 'Done in the next commit.' }) }]);
    expect(fixes).toEqual([]);
  });

  it('offers a pull request Feedback, and does not also offer it Comments', async () => {
    const detail = await mountFeedback(launchInput('pull-request'));

    await expect(detail.getByRole('tab', { name: 'Feedback' }))
      .resolves.toMatchObject({ role: 'tab' });
    await expect(detail.queryByRole('tab', { name: 'Comments' })).resolves.toBeUndefined();
  });

  it.each([
    [[], 'Show earlier comments'],
    [[{ id: 'github/comments', importance: 'supplementary', value: { kind: 'number', value: 4, format: 'compact' } }],
      'Show 3 earlier comments'],
  ] satisfies [JsonValue[], string][])('offers issue Comments with a truthful continuation (%j)', async (facts, title) => {
    answers.comments = {
      kind: 'comments',
      rows: [{ id: 'IC_4', author: 'hubber', body: 'Latest comment.', createdAtMs: OBSERVED_AT_MS - 20_000 }],
      previousCursor: 'issue-comments-before',
    };
    const detail = await mountFeedback(launchInput('issue', facts));

    await expect(detail.getByRole('tab', { name: 'Comments' }))
      .resolves.toMatchObject({ role: 'tab' });
    await expect(detail.queryByRole('tab', { name: 'Feedback' })).resolves.toBeUndefined();

    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: 'Comments' }));
    });
    expect(dispatched).toEqual([
      `${GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readFeedback}:comments`,
    ]);
    await expect(detail.getByRole('button', { name: title }))
      .resolves.toMatchObject({ role: 'button' });
  });

  it('keeps a complete issue conversation quiet: no read counts and no pull-request-only Feedback pointer', async () => {
    answers.comments = {
      kind: 'comments',
      rows: [{ id: 'IC_1', author: 'hubber', body: 'Is this ready?', createdAtMs: OBSERVED_AT_MS - 20_000 }],
    };
    const detail = await mountFeedback(launchInput('issue'));
    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: 'Comments' }));
    });
    await expect(detail.getByText('Is this ready?')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('comment(s) read');
    expect(document.body.textContent).not.toContain('Line-anchored review conversations');
  });

  it.each([
    { target: { kind: 'issue-comment', id: 'mine' }, kindId: 'issue' },
    { target: { kind: 'issue-comment', id: 'mine' }, kindId: 'pull-request' },
    { target: { kind: 'review-comment', id: 'mine' }, kindId: 'pull-request' },
  ] as const)('removes only the selected own GitHub $target.kind from $kindId', async ({ target, kindId }) => {
    const launch = launchInput(kindId);
    const binding = TriageDetailSurfaceInputV1Schema.parse(launch).instance.binding;
    if (!binding) throw new Error('Expected a bound fixture account');
    const pageInfo = { hasPreviousPage: false };
    const nodes = [
      { id: 'mine', body: 'My comment to remove', author: { login: 'me' }, viewerCanDelete: true, viewerDidAuthor: true },
      { id: 'theirs', body: 'Another person’s comment', author: { login: 'someone' }, viewerCanDelete: true, viewerDidAuthor: false },
    ];
    const stub = createStubGithubTransport({
      binding,
      respond: request => new URL(request.url).pathname === '/graphql' ? {
        status: 200, body: { data: { repository: {
          databaseId: 1296269,
          issue: { comments: { nodes, pageInfo } },
          pullRequest: {
            comments: { nodes: target.kind === 'issue-comment' ? nodes : [], pageInfo },
            reviewThreads: { nodes: target.kind === 'review-comment' ? [{
              id: 'thread', isResolved: false, path: 'src/pump.ts', line: 42,
              firstComment: { nodes: nodes.slice(0, 1), totalCount: nodes.length },
              comments: { nodes, pageInfo },
            }] : [], pageInfo },
            reviews: { nodes: [], pageInfo },
            reviewDecision: null,
            reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
          },
        } } },
      } : undefined,
    });
    const detail = await mountFeedback(launch, 'web', stub.context);
    if (kindId === 'issue') {
      await act(async () => { await detail.press(await detail.getByRole('tab', { name: 'Comments' })); });
    } else {
      await openFeedback(detail);
    }
    const controls = githubControls.get(detail)!;
    expect(document.body.textContent).toContain('My comment to remove');
    expect(controls.getSnapshot().filter(control => control.presentation.title === 'Delete comment')).toHaveLength(1);
    await act(async () => { await controls.press('Delete comment'); });
    expect(mutationInputs).toEqual([{ localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentDelete, input: {
      v: 1, instance: expect.any(Object), localRef: { kindId, collisionScope: 'github:1296269', entryId: '1284' },
      routingToken: 'octo-org/example-app', target,
    } }]);
    expect(document.body.textContent).not.toContain('My comment to remove');
    expect(document.body.textContent).toContain('Another person’s comment');
  });

  it.each([
    { target: { kind: 'issue-comment', id: 'IC_mine' }, kindId: 'issue', button: 'Edit me · Commented' },
    { target: { kind: 'review', id: 'PRR_mine' }, kindId: 'pull-request', button: 'Edit me · Commented' },
    { target: { kind: 'review-comment', id: 'PRRC_mine' }, kindId: 'pull-request', button: 'Edit me' },
  ] as const)('preserves untouched Markdown when editing a GitHub $target.kind', async ({ target, kindId, button }) => {
    const body = '    return value;\n\n```text\nfirst\n\n\nlast\n```\n\nThe tail is droped.';
    const editedBody = body.replace('droped', 'dropped');
    const editable = { author: { login: 'me' }, viewerCanUpdate: true, body };
    const previousPage = { hasPreviousPage: false };
    const reply = { ...editable, id: 'PRRC_mine' };
    const launch = launchInput(kindId);
    const parsed = TriageDetailSurfaceInputV1Schema.parse(launch);
    const binding = parsed.instance.binding;
    if (!binding) throw new Error('Expected a bound fixture account');
    const stub = createStubGithubTransport({
      binding,
      respond: (request) => new URL(request.url).pathname === '/graphql' ? {
        status: 200,
        body: { data: { repository: {
          databaseId: 1296269,
          issue: { comments: { nodes: [
            { ...editable, id: 'IC_mine', createdAt: new Date(OBSERVED_AT_MS - 20_000).toISOString() },
            { id: 'IC_theirs', author: { login: 'hubber' }, body: 'Agreed.', createdAt: new Date(OBSERVED_AT_MS - 10_000).toISOString() },
          ], pageInfo: previousPage } },
          pullRequest: {
            comments: { nodes: [], pageInfo: previousPage },
            reviewThreads: { nodes: [{
              id: 'PRRT_1', isResolved: false, path: 'src/pump.ts', line: 42,
              firstComment: { nodes: [reply], totalCount: 1 },
              comments: { nodes: [reply], pageInfo: previousPage },
            }], pageInfo: previousPage },
            reviews: { nodes: [{ ...editable, id: 'PRR_mine', state: 'COMMENTED',
              submittedAt: new Date(OBSERVED_AT_MS - 5_000).toISOString() }], pageInfo: previousPage },
            reviewDecision: null,
            reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
          },
        } } },
      } : undefined,
    });
    const detail = await mountFeedback(launch, 'web', stub.context);
    if (kindId === 'issue') {
      await act(async () => { await detail.press(await detail.getByRole('tab', { name: 'Comments' })); });
      const names = (await detail.getAllByRole('button')).map((control) => control.name);
      expect(names.filter((name) => name?.startsWith('Edit ') === true)).toEqual([button]);
    } else {
      await openFeedback(detail);
    }

    await act(async () => { await detail.press(await detail.getByRole('button', { name: button })); });
    const textarea = editorField();
    if (!textarea) throw new Error('Expected the inline comment editor');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(textarea, textarea.value.replace('droped', 'dropped'));
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await githubControls.get(detail)!.press('Save'); });

    expect(mutationInputs).toEqual([{
      v: 1,
      instance: expect.any(Object),
      localRef: { kindId, collisionScope: 'github:1296269', entryId: '1284' },
      routingToken: 'octo-org/example-app',
      target,
      body: editedBody,
    }]);
    expect(editorField()).toBeUndefined();
    if (kindId === 'issue') {
      expect(document.body.textContent).toContain('The tail is dropped.');
      expect(dispatched.filter((action) => action.endsWith(':comments'))).toHaveLength(1);
    }
  });

  it.each([['issue', 'Comments', 'comments'], ['pull-request', 'Feedback', 'all']] as const)(
    'releases the %s comment after a successful page refresh following a lost reply', async (kind, tab, connection) => {
      const detail = await mountFeedback(launchInput(kind), 'web', undefined, undefined, 'uncertain');
      await act(async () => { await detail.press(await detail.getByRole('tab', { name: tab })); });
      const field = [...document.querySelectorAll('textarea')]
        .find(area => area.placeholder === 'Reply on GitHub…')!;
      const control = () => publishControls.get(detail)!()!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Keep this draft.');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(control().presentation.disabled).not.toBe(true);
      await act(async () => { control().publish({ kind: 'prepare', requestId: 'publish-comment' }); });
      expect(control().presentation.disabled).toBe(true);
      const conversationReads = () => dispatched.filter(action => action.endsWith(':' + connection));
      const initialReads = conversationReads().length;

      answers.comments = { kind: 'unavailable', failure: { class: 'transient', code: 'github_timeout' } };
      await refreshPage(detail);
      expect(conversationReads()).toHaveLength(initialReads + 1);
      expect(control().presentation.disabled).toBe(true);

      answers.comments = { kind: 'comments', rows: [] };
      await refreshPage(detail);
      expect(conversationReads()).toHaveLength(initialReads + 2);
      expect(field.value).toBe('Keep this draft.');
      expect(mutationInputs).toHaveLength(1);
      expect(control().presentation.disabled).not.toBe(true);
    },
  );

  it('posts a new comment from the box at the end of Activity and shows it without re-reading', async () => {
    answers.comments = {
      kind: 'comments',
      rows: [{ id: 'IC_1', author: 'hubber', body: 'Is this ready?', createdAtMs: OBSERVED_AT_MS - 20_000 }],
    };
    const detail = await mountFeedback(launchInput('issue'));
    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: 'Comments' }));
    });
    const field = () => [...document.querySelectorAll('textarea')]
      .find((area) => area.getAttribute('placeholder') === 'Reply on GitHub…');
    const box = field();
    if (!box) throw new Error('Expected the comment box');
    expect(publishControls.get(detail)!()?.presentation).toMatchObject({ disabled: true });
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(box, 'Yes, merging after CI.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(publishControls.get(detail)!()?.presentation.disabled).not.toBe(true);
    await act(async () => {
      publishControls.get(detail)!()!.publish({ kind: 'prepare', requestId: 'publish-comment' });
    });

    expect(mutationInputs).toEqual([{
      v: 1,
      instance: expect.any(Object),
      localRef: { kindId: 'issue', collisionScope: 'github:1296269', entryId: '1284' },
      routingToken: 'octo-org/example-app',
      body: 'Yes, merging after CI.',
    }]);
    await expect(detail.getByText('Yes, merging after CI.')).resolves.toMatchObject({ content: 'Yes, merging after CI.' });
    expect(field()?.value).toBe('');
    await expect(detail.getByRole('button', { name: 'Edit me · Commented' })).resolves.toMatchObject({ role: 'button' });
    const controls = githubControls.get(detail)!;
    const deletion = controls.presentation('Delete comment');
    expect(deletion).toBeDefined();
    expect(deletion?.disabled).not.toBe(true);
    expect(dispatched.filter((action) => action.endsWith(':comments'))).toHaveLength(1);
  });

  it('dismisses a submitted review with the reason the reader wrote, and only a submitted one', async () => {
    answers.reviews = {
      kind: 'reviews',
      rows: [
        { id: 'PRR_ok', author: 'octocat', body: '', state: 'APPROVED', submittedAtMs: OBSERVED_AT_MS - 5_000 },
        { id: 'PRR_note', author: 'hubot', body: 'A note.', state: 'COMMENTED', submittedAtMs: OBSERVED_AT_MS - 4_000 },
      ],
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);
    // GitHub dismisses approvals and change requests; a plain comment review has nothing to dismiss.
    expect(await detail.queryByRole('button', { name: 'Dismiss hubot · Commented' })).toBeUndefined();

    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Dismiss octocat · Approved' })); });
    const field = [...document.querySelectorAll('textarea')].find((area) => area.getAttribute('aria-label') === 'Reason for dismissing')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(field, 'Approved before the rebase.');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await githubControls.get(detail)!.press('Dismiss review'); });

    expect(mutationInputs).toEqual([{ localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.reviewDismiss,
      input: expect.objectContaining({ reviewId: 'PRR_ok', message: 'Approved before the rebase.' }) }]);
  });

  it('starts a GitHub-owned pending review at the observed head and replaces creation with its lifecycle', async () => {
    const launch = TriageDetailSurfaceInputV1Schema.parse(launchInput('pull-request'));
    const input = { ...launch, observation: { ...launch.observation, snapshot: { ...launch.observation.snapshot,
      reviewRevision: { baseSha: 'a'.repeat(40), headSha: HEAD_REVISION, nativeRevision: HEAD_REVISION } } } };
    const openDraft = async () => {
      const detail = await mountFeedback(input as unknown as JsonValue);
      await openFeedback(detail);
      await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Start a review' })); });
      return detail;
    };
    let detail = await openDraft();
    const summaryField = () => [...document.querySelectorAll('textarea')]
      .find((area) => area.getAttribute('aria-label') === 'Summary (optional)')!;
    const field = summaryField();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(field, 'The lifecycle needs one correction.');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await detail.dispose(); });
    mounted.splice(mounted.indexOf(detail), 1);
    detail = await openDraft();
    expect(summaryField().value).toBe('The lifecycle needs one correction.');
    await act(async () => { await githubControls.get(detail)!.press('Start review'); });
    expect(deviceDrafts.size).toBe(0);
    expect(mutationInputs).toEqual([{ localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewCreate,
      input: expect.objectContaining({ headRevision: HEAD_REVISION, body: 'The lifecycle needs one correction.' }) }]);
    // The containing Triage page publishes its ordinary post-mutation refresh signal.
    await refreshPage(detail);
    expect(await detail.queryByRole('button', { name: 'Start a review' })).toBeUndefined();
    expect(githubControls.get(detail)!.presentation('Delete draft review')).toMatchObject({ disabled: false });
    expect(await detail.getByRole('button', { name: 'Submit me · Not submitted yet' })).toMatchObject({ role: 'button' });
    // On a phone the sentence keeps its line: the worded buttons stand under it, never beside it.
    let shared: Element = [...document.querySelectorAll('[aria-label]')]
      .find((element) => element.getAttribute('aria-label') === 'Submit me · Not submitted yet')!;
    while (!shared.textContent!.includes('Not submitted yet')) shared = shared.parentElement!;
    expect(getComputedStyle(shared).flexDirection).toBe('column');
  });

  it('describes an unavailable Start review Action in words', async () => {
    reviewRefusal = true;
    const launch = TriageDetailSurfaceInputV1Schema.parse(launchInput('pull-request'));
    const input = { ...launch, observation: { ...launch.observation, snapshot: { ...launch.observation.snapshot,
      reviewRevision: { baseSha: 'a'.repeat(40), headSha: HEAD_REVISION, nativeRevision: HEAD_REVISION } } } };
    const detail = await mountFeedback(input as unknown as JsonValue);
    await openFeedback(detail);
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Start a review' })); });
    await act(async () => { await githubControls.get(detail)!.press('Start review'); });
    expect(document.body.textContent).toContain('Check the plugin and machine connection.');
    expect(document.body.textContent).not.toContain('contributed_action_unavailable');
  });

  it('keeps the retry instruction from a GraphQL rate limit carried in an HTTP 200', async () => {
    const payload = { data: null, errors: [{ type: 'RATE_LIMITED' }] };
    const result = await sendGithubGraphqlRequest({ query: 'mutation Subscription { __typename }', variables: {} }, {
      now: () => OBSERVED_AT_MS,
      client: { request: async () => ({ status: 200, headers: { 'retry-after': '120' },
        body: new TextEncoder().encode(JSON.stringify(payload)) }) },
    });
    expect(result).toMatchObject({ ok: false, mayHaveChanged: false,
      failure: { class: 'rateLimit', retryNotBeforeMs: OBSERVED_AT_MS + 120_000 } });
  });

  it.each(['failed', 'uncertain'] as const)('explains a rate-limited unsubscribe (%s) and keeps the last observed subscription', async (kind) => {
    const retryNotBeforeMs = OBSERVED_AT_MS + 120_000;
    subscriptionFailure = { kind, failure: { class: 'rateLimit', code: 'github_rate_limited', retryNotBeforeMs } };
    const detail = await mountFeedback(launchInput('pull-request'));
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Re-read this overview from GitHub' })); });
    const toggle = await detail.getByRole('switch', { name: 'Subscribed' });
    expect(toggle.state?.checked).toBe(true);
    await act(async () => { await detail.press(toggle); });
    expect((await detail.getByRole('switch', { name: 'Subscribed' })).state?.checked).toBe(true);
    expect(document.body.textContent).toContain('GitHub is limiting requests');
    expect(document.body.textContent).toContain(formatTriageTimestampV1(SURFACE_LOCALE, retryNotBeforeMs, 'absolute', retryNotBeforeMs));
    if (kind === 'uncertain') {
      expect(document.body.textContent).toContain('Outcome unknown');
      expect(document.body.textContent).toContain('This change may not have gone through. Open this entry again to check.');
      expect(document.body.textContent).not.toContain('The request was accepted');
    } else {
      expect(document.body.textContent).toContain('Not carried out');
      expect(document.body.textContent).not.toContain('This change may not have gone through');
    }
  });

  it.each<Partial<Pick<Extract<GithubFeedbackResultV1, { kind: 'reviews' }>,
    'previousCursor' | 'incomplete' | 'omittedRowCount'>>>([
    { previousCursor: 'earlier-reviews' },
    { incomplete: 'continuationUnavailable' },
    { omittedRowCount: 1 },
  ])('withholds review creation when review history does not establish draft absence: %j', async (coverage) => {
    answers.reviews = { kind: 'reviews', rows: [], ...coverage };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);
    expect(await detail.queryByRole('button', { name: 'Start a review' })).toBeUndefined();
  });

  it('takes a deleted draft review off the page at once and offers a new one', async () => {
    answers.reviews = { kind: 'reviews', rows: [{ id: 'PRR_draft', author: 'me', body: 'Two notes.', state: 'PENDING' }] };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);
    await expect(detail.getByText('Two notes.')).resolves.toBeDefined();

    // GitHub's own time of the pull request doesn't move for a draft, so no later reading beat would notice.
    await act(async () => { await githubControls.get(detail)!.press('Delete draft review'); });

    await vi.waitFor(async () => {
      expect(await detail.queryByText('Two notes.')).toBeUndefined();
      expect(await detail.getByRole('button', { name: 'Start a review' })).toBeDefined();
    });
  });

  it('submits or deletes the viewer\'s pending review by its own id', async () => {
    answers.reviews = {
      kind: 'reviews',
      rows: [{ id: 'PRR_draft', author: 'me', body: 'Two notes.', state: 'PENDING' }],
    };
    // Submitting names the head the reader saw, so the observation carries one.
    const launch = launchInput('pull-request') as { observation: { snapshot: Record<string, JsonValue> } };
    launch.observation.snapshot.reviewRevision = { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), nativeRevision: 'b'.repeat(40) };
    const detail = await mountFeedback(launch as unknown as JsonValue);
    await openFeedback(detail);

    expect(await detail.queryByRole('button', { name: 'Start a review' })).toBeUndefined();

    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Submit me · Not submitted yet' })); });
    await act(async () => { await detail.press(await detail.getByRole('radio', { name: 'Approve' })); });
    // The Actions panel also owns a disabled control with this title; press the enabled lifecycle form.
    const submit = githubControls.get(detail)!.getSnapshot()
      .find(control => control.presentation.title === 'Submit review' && !control.presentation.disabled);
    expect(submit).toBeDefined();
    await act(async () => { await githubControls.get(detail)!.pressById(submit!.id); });
    await act(async () => { await githubControls.get(detail)!.press('Delete draft review'); });

    expect(mutationInputs).toEqual([
      { localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewSubmit,
        input: expect.objectContaining({ reviewId: 'PRR_draft', verdict: 'approve', headRevision: 'b'.repeat(40) }) },
      { localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pendingReviewDelete, input: expect.objectContaining({ reviewId: 'PRR_draft' }) },
    ]);
  });

  it('applies a conversation\'s suggestions in the linked Session and reports each file honestly', async () => {
    const suggestion = { path: 'src/pump.ts', commitOid: 'c'.repeat(40), startLine: 42, endLine: 42,
      originalLines: ['  drop(tail);'], replacement: '  keep(tail);', outdated: false };
    const outdated = { ...suggestion, path: 'src/tail.ts', outdated: true };
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_s', isResolved: false, path: 'src/pump.ts', line: 42,
        firstReply: { id: 'PRRC_s', author: 'octocat', body: 'Keep it.', suggestions: [suggestion, outdated] },
        replyCount: 1,
        replies: [{ id: 'PRRC_s', author: 'octocat', body: 'Keep it.', suggestions: [suggestion, outdated] }],
      }],
    };
    const detail = await mountFeedback(launchInput('pull-request', [],
      [{ sessionId: 'session-fix-1', displayTitle: 'Fix the pump' }]));
    await openFeedback(detail);
    declineSuggestion = true;
    await act(async () => { await suggestionControls.get(detail)!.press('Apply 2 suggestions in Fix the pump'); });
    expect(await detail.queryByText("Check the Session's changes to see what was applied.")).toBeUndefined();
    expect(suggestionControls.get(detail)!.presentation('Apply 2 suggestions in Fix the pump')?.disabled).not.toBe(true);
    await act(async () => { await suggestionControls.get(detail)!.press('Apply 2 suggestions in Fix the pump'); });

    expect(mutationInputs).toEqual([{ localId: 'scm.suggestion.apply',
      input: { sessionId: 'session-fix-1', suggestions: [suggestion, outdated] } }]);
    await expect(detail.getByText('Applied 1 of 2 files. src/tail.ts: the file changed since this suggestion.'))
      .resolves.toMatchObject({ content: expect.any(String) });

    refuseSuggestion = true;
    await act(async () => { await suggestionControls.get(detail)!.press('Apply 2 suggestions in Fix the pump'); });
    await expect(detail.getByText('The linked Session is unavailable.')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('suggestion-apply-request');
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Details' })); });
    expect(document.body.textContent).toContain('Request ID: suggestion-apply-request');
    expect(document.body.textContent).toContain('scm.suggestion.apply');
  });

  it('offers overlapping suggestions separately and keeps compatible changes together', async () => {
    const first = { path: 'src/pump.ts', commitOid: 'c'.repeat(40), startLine: 42, endLine: 42,
      originalLines: ['drop(tail);'], replacement: 'keep(tail);', outdated: false };
    const alternative = { ...first, replacement: 'save(tail);' };
    const later = { ...first, startLine: 45, endLine: 45 };
    const other = { ...first, path: 'src/tail.ts' };
    const reply = { id: 'PRRC_s', author: 'octocat', body: 'Keep it.', suggestions: [first, alternative, later, other] };
    answers.threads = { kind: 'threads', rows: [{
      id: 'PRRT_s', isResolved: false, path: first.path, line: 42, firstReply: reply, replyCount: 1, replies: [reply],
    }] };
    const detail = await mountFeedback(launchInput('pull-request', [],
      [{ sessionId: 'session-fix-1', displayTitle: 'Fix the pump' }]));
    await openFeedback(detail);

    const host = suggestionControls.get(detail)!;
    for (const title of [
      'Apply 1 suggestions in Fix the pump · keep(tail);',
      'Apply 1 suggestions in Fix the pump · save(tail);',
      'Apply 2 suggestions in Fix the pump',
    ]) {
      expect(host.presentation(title)).toBeDefined();
      await act(async () => { await host.press(title); });
    }
    expect(mutationInputs).toEqual([[first], [alternative], [later, other]]
      .map(suggestions => ({ localId: 'scm.suggestion.apply', input: { sessionId: 'session-fix-1', suggestions } })));
  });

  it('renders envelope omissions and an unavailable continuation as partial evidence', async () => {
    answers.comments = {
      kind: 'comments',
      rows: [],
      omittedRowCount: 2,
      projectionTruncated: true,
      incomplete: 'continuationUnavailable',
    };
    const detail = await mountFeedback(launchInput('issue'));
    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: 'Comments' }));
    });

    await expect(detail.getByText(
      'Entries that couldn’t be shown: 2.',
    )).resolves.toMatchObject({ content: expect.any(String) });
    await expect(detail.getByText(
      'GitHub offered another page in a form this build will not follow, so this list stops here.',
    )).resolves.toMatchObject({ content: expect.any(String) });
  });

  it('shows current review, request, check and conversation facts from independent reads, not the Timeline', async () => {
    answers.comments = {
      kind: 'comments',
      rows: [{
        id: 'github-issue-comment:11',
        author: 'hubber',
        body: 'This normalizer is duplicated.',
        createdAtMs: OBSERVED_AT_MS - 20_000,
      }],
    };
    answers.reviews = {
      kind: 'reviews',
      reviewDecision: 'changes-requested',
      rows: [{
        id: 'PRR_1',
        author: 'octocat',
        body: 'Needs a smaller owner.',
        state: 'CHANGES_REQUESTED',
        submittedAtMs: OBSERVED_AT_MS - 10_000,
      }],
    };
    answers.requests = {
      kind: 'requests',
      rows: [{ kind: 'team', subject: 'Client Platform' }],
    };
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_1',
        isResolved: false,
        path: 'src/pump.ts',
        line: 42,
        firstReply: { id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' },
        replyCount: 1,
        replies: [{ id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' }],
      }],
    };
    answers.checks = {
      kind: 'checks',
      headRevision: HEAD_REVISION,
      state: 'resolved',
      rowState: { kind: 'failing', failingCount: 1 },
      rows: [],
      failingCount: 1,
      runningCount: 0,
      passingCount: 0,
      omittedRowCount: 0,
      projectionTruncated: false,
    };

    const detail = await mountFeedback(launchInput('pull-request', [{
      id: 'github/review-decision',
      importance: 'primary',
      value: { kind: 'status', value: 'Approved', tone: 'success' },
    }, {
      id: 'github/checks',
      importance: 'primary',
      value: { kind: 'status', value: 'All passing', tone: 'success' },
    }]));
    await openFeedback(detail);

    await expect(detail.getByText('Review: Changes requested'))
      .resolves.toEqual({ content: 'Review: Changes requested' });
    await expect(detail.getByText('Reviewed')).resolves.toEqual({ content: 'Reviewed' });
    // Who reviewed scrolls with the stream as its first entry, never as chrome pinned above it.
    expect([...document.querySelectorAll('[role="list"]')]
      .some((stream) => stream.textContent?.includes('Reviewed') && stream.textContent.includes('The tail is dropped.'))).toBe(true);
    await expect(detail.getByText('Needs a smaller owner.'))
      .resolves.toEqual({ content: 'Needs a smaller owner.' });
    // The reviewer row carries GitHub's own review state AND the instant that
    // review was submitted at. `submitted_at` is the only instant a review has —
    // it has no `created_at` — so a row that showed the state alone would drop
    // the one fact that says whether the sign-off predates the head on screen.
    const submittedAt = formatTriageTimestampV1(
      SURFACE_LOCALE,
      OBSERVED_AT_MS - 10_000,
      'relative',
      Date.now(),
    );
    await expect(detail.getByText(`Changes requested \u00b7 ${submittedAt}`))
      .resolves.toEqual({ content: `Changes requested \u00b7 ${submittedAt}` });
    // Who is still awaited is said once, by the Overview's facts and the rail's own request event: no block above the rail.
    await expect(detail.queryByText('Review requested from')).resolves.toBeUndefined();
    await expect(detail.getByText('src/pump.ts:42'))
      .resolves.toEqual({ content: 'src/pump.ts:42' });
    await expect(detail.getByText('The tail is dropped.'))
      .resolves.toEqual({ content: 'The tail is dropped.' });
    await expect(detail.getByText('1 failing')).resolves.toEqual({ content: '1 failing' });
    await expect(detail.getByText('hubber')).resolves.toEqual({ content: 'hubber' });

    expect([...dispatched].sort()).toEqual([
      GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview,
      `${GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readFeedback}:all`,
    ].sort());
  });

  it('resolves the exact conversation from its row without asking for an internal thread id', async () => {
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_1',
        isResolved: false,
        path: 'src/pump.ts',
        line: 42,
        firstReply: { id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' },
        replyCount: 1,
        replies: [{ id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' }],
      }],
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    await act(async () => {
      await githubControls.get(detail)!.press('Resolve conversation at src/pump.ts:42');
    });

    expect(mutationInputs).toEqual([{
      v: 1,
      instance: expect.any(Object),
      localRef: {
        kindId: 'pull-request',
        collisionScope: 'github:1296269',
        entryId: '1284',
      },
      routingToken: 'octo-org/example-app',
      threadId: 'PRRT_1',
      resolved: true,
    }]);
    await expect(detail.queryByRole('textbox', { label: 'Review thread ID' }))
      .resolves.toBeUndefined();
  });

  it('offers no reply control in a conversation without a proposed reply', async () => {
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_1', isResolved: false, path: 'src/pump.ts', line: 42,
        firstReply: { id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' }, replyCount: 1,
        replies: [{ id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' }],
      }],
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);
    await expect.poll(() => detail.queryByText('The tail is dropped.')).toBeDefined();
    expect(githubControls.get(detail)!.presentation('Post selected reply')).toBeUndefined();
    await expect(detail.queryByText('No proposed review comment is linked to this entry yet.')).resolves.toBeUndefined();
  });

  it('publishes one canonical proposal into the exact conversation from its row', async () => {
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_1',
        isResolved: false,
        path: 'src/pump.ts',
        line: 42,
        firstReply: { id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' },
        replyCount: 1,
        replies: [{ id: 'PRRC_1', author: 'line-reviewer', body: 'The tail is dropped.' }],
      }],
    };
    const detail = await mountFeedback(launchInput('pull-request', [], [{
      sessionId: 'session-review-1',
      displayTitle: 'Review this pull request',
    }]));
    await openFeedback(detail);
    await vi.waitFor(async () => {
      expect(await detail.queryByRole('radio', {
        name: 'Please keep the returned error.',
      })).toBeDefined();
    }, { timeout: 5_000 });

    await expect(detail.findByRole('radio', { name: 'Please keep the returned error.' }))
      .resolves.toMatchObject({ state: { checked: true } });
    await act(async () => {
      await githubControls.get(detail)!.press('Post selected reply');
    });

    expect(mutationInputs.at(-1)).toMatchObject({
      threadId: 'PRRT_1',
      publicationPlan: {
        target: {
          providerId: 'github',
          configuredAccountId: 'account-1',
          subtarget: { kindId: 'review-thread', targetId: 'PRRT_1' },
          entryRef: {
            sourceId: `${GITHUB_PLUGIN_ID}/github-forge`,
            kindId: 'pull-request',
            collisionScope: 'github:1296269',
            entryId: '1284',
          },
        },
        baseRevision: null,
        headRevision: null,
        entries: [{
          happierCommentId: 'review-comment-1',
          expectedServerRevision: 3,
          body: 'Please keep the returned error.',
        }],
        verdict: null,
      },
    });
    expect(dispatched.filter((action) => action === 'reviews.comments.list')).toHaveLength(1);
  });

  it('reopens the exact resolved conversation from the same row control', async () => {
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_2',
        isResolved: true,
        firstReply: { id: 'PRRC_2', author: 'reviewer', body: 'Resolved too early.' },
        replyCount: 1,
        replies: [{ id: 'PRRC_2', author: 'reviewer', body: 'Resolved too early.' }],
      }],
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    expect(githubControls.get(detail)!.presentation('Reopen conversation at Review conversation'))
      .toMatchObject({ disabled: false });
    await act(async () => { await githubControls.get(detail)!.press('Reopen conversation at Review conversation'); });

    expect(mutationInputs).toEqual([expect.objectContaining({
      threadId: 'PRRT_2',
      resolved: false,
    })]);
  });

  it('keeps answered comments and checks when the reviews read cannot be made', async () => {
    answers.comments = {
      kind: 'comments',
      rows: [{
        id: 'github-issue-comment:11',
        author: 'hubber',
        body: 'This normalizer is duplicated.',
        createdAtMs: OBSERVED_AT_MS - 20_000,
      }],
    };
    answers.reviews = {
      kind: 'unavailable',
      failure: { class: 'permission', code: 'github_forbidden' },
    };
    answers.checks = {
      kind: 'checks',
      headRevision: HEAD_REVISION,
      state: 'resolved',
      rowState: { kind: 'failing', failingCount: 1 },
      rows: [],
      failingCount: 1,
      runningCount: 0,
      passingCount: 0,
      omittedRowCount: 0,
      projectionTruncated: false,
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    await expect(detail.getByText('hubber')).resolves.toEqual({ content: 'hubber' });
    await expect(detail.getByText('1 failing')).resolves.toEqual({ content: '1 failing' });
    await expect(detail.getByText('Part of this feedback could not be read'))
      .resolves.toEqual({ content: 'Part of this feedback could not be read' });
  });

  it('keeps review people when the checks read cannot be made', async () => {
    answers.reviews = {
      kind: 'reviews',
      reviewDecision: 'approved',
      rows: [{ id: 'PRR_1', author: 'octocat', body: '', state: 'APPROVED' }],
    };
    answers.checks = {
      kind: 'unavailable',
      failure: { class: 'permission', code: 'github_forbidden' },
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    await expect(detail.getByText('Review: Approved'))
      .resolves.toEqual({ content: 'Review: Approved' });
    await expect(detail.getByText('Part of this feedback could not be read'))
      .resolves.toEqual({ content: 'Part of this feedback could not be read' });
  });

  it('says nothing about approval when the current reviews read reports no decision', async () => {
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    // An unanswered decision stays quiet; it must not invent either verdict.
    await expect(detail.queryByText('Review: Approved')).resolves.toBeUndefined();
    await expect(detail.queryByText('Review: Changes requested')).resolves.toBeUndefined();
    await expect(detail.queryByText('Approved')).resolves.toBeUndefined();
    await expect(detail.queryByText('Reviewed')).resolves.toBeUndefined();
    await expect(detail.queryByText('Review requested from')).resolves.toBeUndefined();
  });

  it('retains the last-known-good review decision when an explicit re-read fails', async () => {
    answers.reviews = {
      kind: 'reviews',
      reviewDecision: 'approved',
      rows: [{ id: 'PRR_1', author: 'octocat', body: '', state: 'APPROVED' }],
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);
    await expect(detail.getByText('Review: Approved'))
      .resolves.toEqual({ content: 'Review: Approved' });

    answers.reviews = {
      kind: 'unavailable',
      failure: { class: 'permission', code: 'github_forbidden' },
    };
    await refreshPage(detail);

    await expect(detail.getByText('Review: Approved'))
      .resolves.toEqual({ content: 'Review: Approved' });
    await expect(detail.getByText('Part of this feedback could not be read'))
      .resolves.toEqual({ content: 'Part of this feedback could not be read' });
  });

  it('retains the last-known-good checks when an explicit re-read fails', async () => {
    answers.checks = {
      kind: 'checks',
      headRevision: HEAD_REVISION,
      state: 'resolved',
      rowState: { kind: 'failing', failingCount: 1 },
      rows: [],
      failingCount: 1,
      runningCount: 0,
      passingCount: 0,
      omittedRowCount: 0,
      projectionTruncated: false,
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);
    await expect(detail.getByText('1 failing')).resolves.toEqual({ content: '1 failing' });

    answers.checks = {
      kind: 'unavailable',
      failure: { class: 'permission', code: 'github_forbidden' },
    };
    await refreshPage(detail);

    await expect(detail.getByText('1 failing')).resolves.toEqual({ content: '1 failing' });
    await expect(detail.getByText('Part of this feedback could not be read'))
      .resolves.toEqual({ content: 'Part of this feedback could not be read' });
  });

  it('discloses a known-incomplete check suite instead of reporting nothing wrong', async () => {
    // The read SUCCEEDED — this is not a failed connection — but GitHub did not
    // list the whole suite, so the unread part may be exactly where a failure
    // is. A silent empty plane here reads as "CI is clean".
    answers.checks = {
      kind: 'checks',
      headRevision: HEAD_REVISION,
      state: 'knownIncomplete',
      rows: [],
      omittedRowCount: 0,
      projectionTruncated: false,
    };
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    await expect(detail.getByText('This check suite is larger than GitHub will list'))
      .resolves.toEqual({ content: 'This check suite is larger than GitHub will list' });
    await expect(detail.queryByText(
      'No comment has been left on this pull request, and GitHub reports nothing wrong with it.',
    )).resolves.toBeUndefined();
    // An incomplete read is not a failed one, and the two must not collapse into
    // one banner that sends the reader looking for a connection error.
    await expect(detail.queryByText('Part of this feedback could not be read'))
      .resolves.toBeUndefined();
  });

  it('still reports nothing wrong when the checks read is complete and empty', async () => {
    const detail = await mountFeedback(launchInput('pull-request'));
    await openFeedback(detail);

    await expect(detail.getByText(
      'No comment has been left on this pull request, and GitHub reports nothing wrong with it.',
    )).resolves.toMatchObject({ content: expect.any(String) });
    await expect(detail.queryByText('This check suite is larger than GitHub will list'))
      .resolves.toBeUndefined();
  });

  it('keeps earlier replies when the preview cursor stays put and rereads them when it moves', async () => {
    const threadId = 'PRRT_thread';
    const [a, b, c, d, e] = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((name, index) => ({
      id: `PRRC_${name}`, author: 'octocat', body: `Reply ${name}.`, createdAtMs: OBSERVED_AT_MS + index,
    }));
    const preview = (replies: JsonValue[], previousRepliesCursor: string) => ({
      kind: 'threads', rows: [{ id: threadId, isResolved: false, path: 'src/pump.ts', line: 42,
        firstReply: a!, replies, replyCount: 5, previousRepliesCursor }],
    });
    answers.threads = preview([b!, c!, d!], 'before-bravo');
    const cursors: string[] = [];
    const detail = await mountFeedback(launchInput('pull-request'), 'web', undefined, cursor => {
      cursors.push(cursor);
      return { kind: 'threadReplies', threadId, rows: cursor === 'before-bravo' ? [a!] : [a!, b!] };
    });
    await openFeedback(detail);
    await expect(detail.getByText(a!.body)).resolves.toBeDefined();
    expect(cursors).toEqual(['before-bravo']);

    await refreshPage(detail);
    await expect(detail.getByText(a!.body)).resolves.toBeDefined();
    expect(cursors).toEqual(['before-bravo']);

    answers.threads = preview([c!, d!, e!], 'before-charlie');
    await refreshPage(detail);
    for (const reply of [a!, b!, c!, d!, e!]) {
      await expect(detail.getByText(reply.body)).resolves.toBeDefined();
      expect(document.body.textContent?.split(reply.body)).toHaveLength(2);
    }
    expect(cursors).toEqual(['before-bravo', 'before-charlie']);
  });

  it('collapses a mobile review thread to its first reply and exact reply count', async () => {
    answers.threads = {
      kind: 'threads',
      rows: [{
        id: 'PRRT_mobile',
        isResolved: false,
        path: 'src/mobile.ts',
        line: 8,
        firstReply: {
          id: 'PRRC_first',
          author: 'first-reviewer',
          body: 'This is the first reply.',
          createdAtMs: OBSERVED_AT_MS - 40_000,
        },
        replyCount: 4,
        replies: [{
          id: 'PRRC_latest',
          author: 'latest-reviewer',
          body: 'This is the latest reply.',
          createdAtMs: OBSERVED_AT_MS - 10_000,
        }],
        previousRepliesCursor: 'older-mobile-replies',
      }],
    };
    const detail = await mountFeedback(launchInput('pull-request'), 'ios');
    await openFeedback(detail);

    await expect(detail.getByText('This is the first reply.'))
      .resolves.toEqual({ content: 'This is the first reply.' });
    await expect(detail.getByText('4 replies')).resolves.toEqual({ content: '4 replies' });
    await expect(detail.queryByText('This is the latest reply.')).resolves.toBeUndefined();
    await expect(detail.queryByRole('button', { name: 'Load earlier replies' }))
      .resolves.toBeUndefined();
  });

  it('re-reads each feedback connection and checks through their existing reader owners', async () => {
    const detail = await mountFeedback(launchInput('pull-request'));
    expect(dispatched).toEqual([]);
    await openFeedback(detail);
    expect(dispatched).toHaveLength(2);
    await refreshPage(detail);

    expect([...dispatched].sort()).toEqual([
      GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview,
      GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview,
      `${GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readFeedback}:all`,
      `${GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readFeedback}:all`,
    ].sort());
  });

  it.each([
    ['Checks', 'Re-read the checks from GitHub'],
    ['Feedback', 'Re-read this feedback from GitHub'],
  ] as const)('re-reads %s through the page refresh only, once per press while its warm read is pending', async (
    tabName,
    refreshName,
  ) => {
    const detail = await mountFeedback(launchInput('pull-request'));
    await act(async () => {
      await detail.press(await detail.getByRole('tab', { name: tabName }));
    });

    let settleChecks!: (value: JsonValue) => void;
    nextChecksGate = new Promise<JsonValue>((resolve) => {
      settleChecks = resolve;
    });
    await refreshPage(detail);

    // The page's one refresh reaches the panel; the panel draws no second refresh of its own.
    await expect(detail.queryByRole('button', { name: refreshName })).resolves.toBeUndefined();
    await refreshPage(detail);
    expect(dispatched.filter(
      (action) => action === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview,
    )).toHaveLength(2);

    await act(async () => {
      settleChecks(answers.checks);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await refreshPage(detail);
    expect(dispatched.filter((action) => action === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readOverview)).toHaveLength(3);
  });
});
