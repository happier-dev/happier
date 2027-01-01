// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { Button, defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageDetailSurfaceInputV1Schema, type TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import { TriageEvidenceDisclosureProvider, type TriageIssueCommentOfferV1 } from '@happier-dev/triage-sources/ui';
import { renderSurface as githubDetail } from '../../../../scm-github/src/ui/renderSurface.js';
import { renderSurface as linearDetail } from '../../../../linear/src/ui/renderSurface.js';
import { createGithubCommentAction, transitionGithubIssueAction } from '../../../../scm-github/src/triage/mutationOperations.js';
import { readGithubFeedback } from '../../../../scm-github/src/triage/detailOperations.js';
import { encodeGithubTriageConfiguration } from '../../../../scm-github/src/triage/configuration.js';
import { getGithubTriageEntry } from '../../../../scm-github/src/triage/operations.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1, GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../../../../scm-github/src/triage/contribution.js';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../scm-github/src/observations/githubProviderContracts.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT, readRecordedJsonBody } from '../../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import { GITHUB_FIXTURE_OWNER, GITHUB_FIXTURE_REPOSITORY, GITHUB_FIXTURE_REPOSITORY_ID, GITHUB_ISSUE_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../../scm-github/src/triage/__fixtures__/githubResponses.js';
import { LINEAR_ACTIONS } from '../../../../linear/src/contracts.js';
import { commentLinearIssue, transitionLinearIssue } from '../../../../linear/src/mutations.js';
import { getLinearEntry, projectLinearIssue, readLinearDetail } from '../../../../linear/src/source.js';
import { host as linearHost, instance as linearInstance, issue as linearIssue, localRef as linearRef, page as linearPage } from '../../../../linear/src/fixtures.test-support.js';
import { renderSurface as jiraDetail } from '../../../../jira/src/ui/renderSurface.js';
import { JIRA_ACTIONS } from '../../../../jira/src/contracts.js';
import { readJiraDetail } from '../../../../jira/src/source/detail.js';
import { getJiraEntry } from '../../../../jira/src/source/operations.js';
import { commentJiraIssue, transitionJiraIssue } from '../../../../jira/src/source/writes.js';
import { host as jiraHost, instance as jiraInstance, issue as jiraIssue, ref as jiraRef } from '../../../../jira/src/source/jiraHttp.test-support.js';
import { readTriageStoryIssueState } from './readComparison.js';
import { TriageIssueCompletionScope, useTriageIssueCompletion, type TriageStoryCloseV1 } from './issueCompletion.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const pages: PluginUiTestkit[] = [];
afterEach(async () => { for (const page of pages.splice(0)) await page.dispose(); });

const jsonValue = defineProtocolJsonValue();
const draft = 'The fix now handles the last cent.';
const edited = 'The fix now handles the last cent with the new rounding rule.';
const settlements = ['draft', 'posting', 'closing', 'checking', 'commentRefused', 'commentUnknown', 'waitingApproval',
  'closeIncomplete', 'leftOpen', 'leftUnknown', 'done'];

function StoryProbe() {
  const story = useTriageIssueCompletion();
  if (story === null) return null;
  return <>
    <Text value={story.outcome.kind} />
    <Text value={story.draft} />
    {story.outcome.kind === 'leftUnknown' && story.outcome.commentPosted
      ? <><Text value="The comment is there" /><Text value={story.sourceUrl} /></> : null}
    <Button title="Edit the draft" onPress={() => story.edit(edited)} />
    <Button title="Submit the story" onPress={() => { void story.submit(); }} />
    <Button title="Recover the story" onPress={() => { void story.tryAgain(); }} />
    <Button title="Leave the story" onPress={story.leave} />
    <Button title="Close after leaving" onPress={() => { void story.closeAfterAll(); }} />
  </>;
}

function MountedStory({ children, close, readIssue, openingDraft }: Readonly<{
  children: React.ReactNode;
  openingDraft: string;
  close: TriageStoryCloseV1['close'];
  readIssue: React.ComponentProps<typeof TriageIssueCompletionScope>['readIssue'];
}>) {
  const [offer, setOffer] = React.useState<TriageIssueCommentOfferV1 | null>(null);
  return <TriageIssueCompletionScope suggested issue="#47" sourceName="Tracker" draft={openingDraft} comment={offer} sourceUrl="https://github.com/acme/payments/issues/47"
    transition={{ label: 'Close #47', disabled: false, close }} readIssue={readIssue}>
    <StoryProbe />
    <TriageEvidenceDisclosureProvider disclosure={{ available: false, disclose: async () => ({ kind: 'inert' }), offerIssueComment: setOffer }}>
      {children}
    </TriageEvidenceDisclosureProvider>
  </TriageIssueCompletionScope>;
}

async function mountStory(input: TriageDetailSurfaceInputV1, render: typeof githubDetail,
  execute: (action: string, input: unknown) => Promise<unknown>,
  close: TriageStoryCloseV1['close'], readIssue: React.ComponentProps<typeof TriageIssueCompletionScope>['readIssue'], openingDraft = draft) {
  let page!: PluginUiTestkit;
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'issue-story', mountNonce: 'issue-story' },
      authorPlugin: { id: input.observation.entryRef.source.pluginId, version: '0.0.0' },
      launchInput: jsonValue.parse(input),
      surface: defineUiSurface(context => <MountedStory close={close} readIssue={readIssue} openingDraft={openingDraft}>
        {render(context)}
      </MountedStory>),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      surfaceContext: createSurfaceContextFixture(),
      handlers: { async executeAction({ action, input }) {
        const result = await execute(typeof action === 'string' ? action : action.localId, input);
        return result === undefined ? undefined : jsonValue.parse(result);
      } },
    });
  });
  pages.push(page);
  return {
    dispose: async () => {
      await act(() => page.dispose());
      pages.splice(pages.indexOf(page), 1);
    },
    text: async (value: string) => {
      try {
        return await vi.waitFor(() => page.getByText(value));
      } catch (error) {
        const observed = (await Promise.all(settlements.map(state => page.queryByText(state).then(target => target ? state : null))))
          .find(state => state !== null);
        throw new Error(`The story did not show "${value}". Latest settlement: "${observed}".`, { cause: error });
      }
    },
    press: async (name: string) => {
      const button = await page.getByRole('button', { name });
      await act(async () => { await page.press(button); });
    },
  };
}

it.each(['normal', 'approval rejected', 'approval canceled', 'comment refused', 'close refused', 'close uncertain then leave', 'lost after posting', 'lost before reopening', 'lost with tracker clock behind', 'lost before posting', 'both applied', 'lookup unavailable', 'leave open'] as const)(
  'settles GitHub issue completion at the HTTP boundary for %s', async scenario => {
    const source = { pluginId: GITHUB_TEST_ACCOUNT.service.pluginId, localId: 'github-forge' };
    const repository = `${GITHUB_FIXTURE_OWNER}/${GITHUB_FIXTURE_REPOSITORY}`;
    const locator = { v: 1 as const, routingToken: repository };
    const localRef = { kindId: 'issue', collisionScope: `github:${GITHUB_FIXTURE_REPOSITORY_ID}`, entryId: '7' };
    const parsedOpening = TriageDetailSurfaceInputV1Schema.safeParse({
      v: 1, panel: 'overview', linkedSessions: [],
      instance: { v: 1, instance: { source, sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70' },
        binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT }, localInstanceKey: 'github.com',
        configuration: { v: 1, token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'repository', repositoryKey: repository } }) } },
      observation: { entryRef: { source, ...localRef }, observedAtMs: Date.now(), locator,
        viewer: { accountName: 'me', involvement: [] }, snapshot: { v: 1, title: 'Rounding error', scopeLabel: repository, state: { presentation: 'active' }, facts: [] } },
    });
    if (!parsedOpening.success) throw new Error(JSON.stringify(parsedOpening.error.issues));
    const opening = parsedOpening.data;
    let closed = false;
    let lookupFailed = false;
    let approvalRequests = 0;
    let answerApproval!: () => void;
    const approval = new Promise<void>(resolve => { answerApproval = resolve; });
    let commentAttempts = 0;
    let closeAttempts = 0;
    const writes: string[] = [];
    const comments: Array<{ id: string; body: string; createdAt: string; author: { login: string }; viewerDidAuthor: boolean }> = [];
    const transport = createStubGithubTransport({ respond(request) {
      const path = new URL(request.url).pathname;
      if (path === '/graphql' && request.method === 'POST') {
        const { query, variables } = readRecordedJsonBody(request) as { query: string; variables: { body?: string; commentCursor?: string } };
        if (query.includes('addComment(')) {
          writes.push('comment');
          commentAttempts++;
          if (scenario === 'comment refused') return { status: 403, body: { message: 'Comments denied' } };
          const createdAt = new Date(Date.now() - (scenario === 'lost with tracker clock behind' ? 5 * 60_000 : 0)).toISOString();
          const comment = { id: 'IC_1', body: variables.body!, createdAt, author: { login: 'me' }, viewerDidAuthor: true };
          if (!(scenario === 'lost before posting' && commentAttempts === 1)) comments.push(comment);
          if (scenario === 'both applied') closed = true;
          if (scenario === 'lookup unavailable') lookupFailed = true;
          if (commentAttempts === 1 && (scenario.startsWith('lost') || scenario === 'both applied' || lookupFailed)) return { status: 503, body: { message: 'Internal Server Error' } };
          return { status: 200, body: { data: { addComment: { commentEdge: { node: comment } } } } };
        }
        const identity = { __typename: 'Issue', id: 'I_7', number: 7 };
        if (query.includes('comments(') && lookupFailed) return { status: 503, body: { message: 'Internal Server Error' } };
        const split = scenario === 'lost with tracker clock behind' && comments.length > 0;
        const recentPage = split && variables.commentCursor !== 'earlier';
        const rows = recentPage ? [{ ...comments[0], id: 'IC_2', author: { login: 'someone-else' }, viewerDidAuthor: false }] : comments;
        return { status: 200, body: { data: { repository: {
          databaseId: Number(GITHUB_FIXTURE_REPOSITORY_ID), owner: { login: GITHUB_FIXTURE_OWNER }, name: GITHUB_FIXTURE_REPOSITORY,
          issueOrPullRequest: identity, issue: { ...identity, comments: { totalCount: comments.length + Number(split), nodes: rows,
            pageInfo: { hasPreviousPage: recentPage, startCursor: recentPage ? 'earlier' : null } } },
        } } } };
      }
      if (path === '/user') return { status: 200, body: { login: 'me' } };
      if (path === `/repos/${repository}`) return { status: 200, body: GITHUB_REPOSITORY_RESPONSE };
      if (!path.endsWith('/issues/7')) return undefined;
      if (request.method === 'PATCH') {
        writes.push('close');
        closeAttempts++;
        if (scenario === 'close uncertain then leave') return { status: 503, body: { message: 'Internal Server Error' } };
        if (scenario === 'close refused' && closeAttempts === 1) return { status: 403, body: { message: 'Closing denied' } };
        closed = true;
      }
      return { status: 200, body: { ...GITHUB_ISSUE_RESPONSE, url: `https://api.github.com/repos/${repository}/issues/7`,
        html_url: `https://github.com/${repository}/issues/7`, repository_url: `https://api.github.com/repos/${repository}`, state: closed ? 'closed' : 'open', state_reason: closed ? 'completed' : null } };
    } });
    const close = () => transitionGithubIssueAction({ v: 1, instance: opening.instance, localRef, lastKnownLocator: locator,
      transitionId: 'completed' }, transport.context);
    const recovery: {
      issue?: 'open' | 'closed' | 'unknown';
      comments?: Awaited<ReturnType<typeof readGithubFeedback>>;
      comment?: Awaited<ReturnType<typeof createGithubCommentAction>>;
    } = {};
    const openStory = () => mountStory(opening, githubDetail, async (id, input) => {
      if (id === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.commentCreate) {
        if (scenario === 'approval rejected' || scenario === 'approval canceled') {
          approvalRequests++;
          await approval;
          throw new PluginError({ code: scenario === 'approval rejected' ? 'approval_rejected' : 'approval_canceled', effectAttempted: false });
        }
        recovery.comment = await createGithubCommentAction(input, transport.context);
        return recovery.comment;
      }
      if (id === GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readFeedback) {
        recovery.comments = await readGithubFeedback(input, transport.context);
        return recovery.comments;
      }
      return undefined;
    }, close, async signal => {
      recovery.issue = await readTriageStoryIssueState({
        entryRef: opening.observation.entryRef, lastKnownLocator: locator, signal,
        read: { operation: { action: { pluginId: source.pluginId, localId: GITHUB_TRIAGE_ACTION_IDS_V1.get } }, instance: opening.instance },
        host: { executeAction: async (_action, input) => getGithubTriageEntry(input, transport.context) },
      });
      return recovery.issue;
    }, scenario === 'lost before reopening' ? edited : draft);
    let story = await openStory();

    await story.text(scenario === 'lost before reopening' ? edited : draft);
    expect(writes).toEqual([]);
    if (scenario === 'leave open') {
      await story.press('Leave the story');
      await story.text('leftOpen');
      expect(writes).toEqual([]);
      await story.press('Close after leaving');
      await story.text('done');
      expect(writes).toEqual(['close']);
      return;
    }
    await story.press('Edit the draft');
    await story.press('Submit the story');
    if (scenario === 'approval rejected' || scenario === 'approval canceled') {
      await story.text('posting');
      await story.press('Submit the story');
      expect(approvalRequests).toBe(1);
      expect(writes).toEqual([]);
      await act(async () => answerApproval());
      await story.text('draft');
      await story.text(edited);
      expect(writes).toEqual([]);
      return;
    }
    if (scenario === 'comment refused') {
      await story.text('commentRefused');
      await story.text(edited);
      expect(writes).toEqual(['comment']);
      expect(closed).toBe(false);
      return;
    }
    if (scenario === 'close uncertain then leave') {
      await story.text('closeIncomplete');
      await story.press('Leave the story');
      await story.text('leftUnknown');
      await story.text('The comment is there');
      await story.text('https://github.com/acme/payments/issues/47');
      expect(writes).toEqual(['comment', 'close']);
      return;
    }
    if (scenario === 'close refused') {
      await story.text('closeIncomplete');
      expect(writes).toEqual(['comment', 'close']);
      await story.press('Recover the story');
    }
    if (scenario.startsWith('lost') || scenario === 'both applied' || lookupFailed) {
      await story.text('commentUnknown');
      expect(recovery.comment).toMatchObject({ kind: 'uncertain' });
      expect(writes).toEqual(['comment']);
      if (scenario === 'lost before reopening') {
        await story.dispose();
        story = await openStory();
        await story.text(edited);
        await story.press('Submit the story');
      } else {
        await story.press('Recover the story');
      }
      if (lookupFailed) {
        await story.text('commentUnknown');
        expect(writes).toEqual(['comment']);
        lookupFailed = false;
        await story.press('Recover the story');
      }
      await vi.waitFor(() => expect(recovery.issue).toBe(scenario === 'both applied' ? 'closed' : 'open'));
      await vi.waitFor(() => expect(recovery.comments?.kind, JSON.stringify(recovery.comments)).toBe('comments'));
    }
    await story.text('done');
    expect(comments.map(comment => comment.body)).toEqual([edited]);
    expect(writes).toEqual(scenario === 'close refused' ? ['comment', 'close', 'close']
      : scenario === 'lost before posting' ? ['comment', 'comment', 'close']
        : scenario === 'both applied' ? ['comment'] : ['comment', 'close']);
    expect(closed).toBe(true);
  },
);

it.each([
  'ordinary', 'older own comment and rewritten answer', 'integration comment', 'unreadable history',
] as const)('recovers a Linear comment without a duplicate with %s', async scenario => {
  const rewritten = scenario === 'older own comment and rewritten answer';
  const integration = scenario === 'integration comment';
  let historyUnavailable = scenario === 'unreadable history';
  const hasOlderOwnComment = rewritten || historyUnavailable;
  const done = { id: 'state-2', name: 'Done', type: 'completed' };
  let issue = linearIssue;
  let comment: { id: string; body: unknown; createdAt: string; user: { id: string; name: string } } | undefined;
  const writes: string[] = [];
  let showRewrittenBody = rewritten;
  const linear = linearHost(({ operationName, variables, query }) => {
    if (operationName === 'LinearViewer') return { viewer: { id: 'viewer-1' } };
    if (operationName === 'LinearComment') {
      writes.push('comment');
      if (integration && writes.length === 1) throw new Error('answer lost before posting');
      comment = { id: 'comment-1', body: (variables.input as { body: unknown }).body,
        createdAt: '2026-10-19T13:00:00.000Z', user: { id: 'viewer-1', name: 'Mara' } };
      throw new Error('answer lost');
    }
    if (operationName === 'LinearUpdate') {
      writes.push('done');
      issue = { ...issue, state: done };
      return { issueUpdate: { success: true, issue: { id: issue.id } } };
    }
    if (operationName === 'LinearDetail' && query.includes('comments(')) {
      if (historyUnavailable) throw new Error('comment history unavailable');
      const earlier = [
        { id: 'comment-other', body: draft, createdAt: '2026-10-18T13:00:00.000Z', user: { id: 'viewer-other', name: 'Dee' } },
        ...(hasOlderOwnComment ? [{ id: 'comment-own', body: 'I will look at this.', createdAt: '2026-10-17T13:00:00.000Z',
          user: { id: 'viewer-1', name: 'Mara' } }] : []),
        ...(integration ? [{ id: 'comment-bot', body: draft, createdAt: '2026-10-16T13:00:00.000Z', user: null }] : []),
      ];
      return { issue: { ...issue, comments: linearPage(comment === undefined ? earlier
        : [...earlier, { ...comment, body: showRewrittenBody ? 'The fix now handles the last cent!' : comment.body }]) },
        viewer: { id: 'viewer-1' } };
    }
    if (operationName === 'LinearDetail') {
      return { issue: { ...issue, description: 'Rounding error.', team: { ...issue.team, states: linearPage([done]) } } };
    }
    return { issue };
  });
  const result = projectLinearIssue(issue, 'viewer-1');
  const input = TriageDetailSurfaceInputV1Schema.parse({ v: 1, panel: 'overview', instance: linearInstance, linkedSessions: [],
    observation: { entryRef: { source: linearInstance.instance.source, ...linearRef }, observedAtMs: Date.now(),
      locator: result.locator, snapshot: result.snapshot, viewer: result.viewer } });
  const read = { v: 1, instance: linearInstance, localRef: linearRef };
  const story = await mountStory(input, linearDetail, async (id, actionInput) => {
    if (id === LINEAR_ACTIONS.comment) return commentLinearIssue(actionInput, linear.context);
    if (id === LINEAR_ACTIONS.detail) return readLinearDetail(actionInput, linear.context);
    return undefined;
  }, () => transitionLinearIssue({ ...read, transitionId: done.id }, linear.context), async () => {
    const observed = await getLinearEntry(read, linear.context);
    return observed.kind !== 'present' ? 'unknown' : observed.snapshot.state.presentation === 'resolved' ? 'closed' : 'open';
  });
  await story.text(draft);
  await story.press('Submit the story');
  await story.text('commentUnknown');
  if (historyUnavailable) {
    expect(writes).toEqual([]);
    historyUnavailable = false;
    await story.press('Recover the story');
    await story.text('commentUnknown');
  }
  expect(writes).toEqual(['comment']);
  await story.press('Recover the story');
  if (integration) {
    await story.text('commentUnknown');
    expect(writes).toEqual(['comment', 'comment']);
    await story.press('Recover the story');
  }
  if (rewritten) {
    await story.text('commentUnknown');
    expect(writes).toEqual(['comment']);
    showRewrittenBody = false;
    await story.press('Recover the story');
  }
  await story.text('done');
  expect(writes).toEqual(integration ? ['comment', 'comment', 'done'] : ['comment', 'done']);
  expect(comment?.body).toBe(draft);
  expect(issue.state.id).toBe(done.id);
});

it('recovers a Jira comment with trailing whitespace trimmed and closes once', async () => {
  const done = { id: '5', name: 'Done', statusCategory: { id: 3, key: 'done', name: 'Done' } };
  let issue = jiraIssue;
  let stored = false;
  const writes: string[] = [];
  const jira = jiraHost((url, body) => {
    if (url.pathname.endsWith('/myself')) return { body: { accountId: 'person-1' } };
    if (url.pathname.endsWith('/comment')) {
      if (body !== undefined) {
        writes.push('comment');
        stored = true;
        throw new Error('answer lost');
      }
      const comments = stored ? [{ id: '12000', author: { accountId: 'person-1' }, body: {
        type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: draft }] }],
      } }] : [];
      return { body: { startAt: 0, total: comments.length, comments } };
    }
    if (url.pathname.endsWith('/transitions')) {
      if (body !== undefined) {
        writes.push('close');
        issue = { ...issue, fields: { ...issue.fields, status: done } };
        return { body: {} };
      }
      return { body: { transitions: [{ id: '31', name: 'Done', to: done, fields: {} }] } };
    }
    return { body: issue };
  });
  const read = { v: 1, instance: jiraInstance, localRef: jiraRef };
  const entryRef = { source: jiraInstance.instance.source, ...jiraRef };
  const opening = await getJiraEntry(read, jira.context);
  if (opening.kind !== 'present') throw new Error('Jira issue unavailable in fixture');
  const input = TriageDetailSurfaceInputV1Schema.parse({ v: 1, panel: 'overview', linkedSessions: [], instance: jiraInstance,
    observation: { entryRef, observedAtMs: Date.now(), locator: opening.locator, snapshot: opening.snapshot, viewer: opening.viewer } });
  const story = await mountStory(input, jiraDetail, async (id, actionInput) => {
    if (id === JIRA_ACTIONS.comment) return commentJiraIssue(actionInput, jira.context);
    if (id === JIRA_ACTIONS.detail) return readJiraDetail(actionInput, jira.context);
    return undefined;
  }, () => transitionJiraIssue({ ...read, transitionId: '31' }, jira.context), signal => readTriageStoryIssueState({
    entryRef, lastKnownLocator: opening.locator, signal,
    read: { operation: { action: { pluginId: entryRef.source.pluginId, localId: JIRA_ACTIONS.get } }, instance: jiraInstance },
    host: { executeAction: async (_action, actionInput) => getJiraEntry(actionInput, jira.context) },
  }), `${draft}  `);
  await story.text(draft);
  await story.press('Submit the story');
  await story.text('commentUnknown');
  expect(writes).toEqual(['comment']);
  await story.press('Recover the story');
  await story.text('done');
  expect(writes).toEqual(['comment', 'close']);
  expect(issue.fields.status).toEqual(done);
});
