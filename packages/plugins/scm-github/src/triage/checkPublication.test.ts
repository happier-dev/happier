import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { expect, it } from 'vitest';

import { activate, activateAccount } from '../activate.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from './__fixtures__/githubResponses.js';
import { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1 } from './contribution.js';
import {
  ADVANCED_HEAD, CONFIGURED_ACCOUNT, OBSERVED_HEAD, PULL_REQUEST_PATH, REPOSITORY_PATH, json, pullRequestBody, stateInput,
} from './testkit/githubMutation.test-support.js';
import { createStubGithubTransport, readRecordedJsonBody } from './testkit/githubTriage.test-support.js';

const { status: STATUS_ACTION, comment: COMMENT_ACTION } = GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1;
const target = { ...stateInput(), expectedHeadSha: OBSERVED_HEAD };
const status = { ...target, context: 'happier/suite/test', state: 'error',
  description: 'Not set up', targetUrl: 'https://reports.example.test/run' };
const publication = { ...target, mark: 'suite-test', body: 'Suite result' };

function provider(options: Readonly<{
  headSha?: string;
  state?: 'open' | 'closed';
  fork?: true;
  statusesUnavailable?: true;
  nextCommentPageUnavailable?: true;
}> = {}) {
  let latestStatus: Record<string, unknown> | null = null;
  let lostResponse = false;
  let nextId = 1;
  const comments = new Map<string, string>();
  const writes: Array<{ operation: string; id: string }> = [];
  const repository = { databaseId: GITHUB_REPOSITORY_RESPONSE.id, name: GITHUB_REPOSITORY_RESPONSE.name,
    owner: { login: GITHUB_REPOSITORY_RESPONSE.owner.login } };
  const pullRequestId = GITHUB_PULL_REQUEST_RESPONSE.node_id;
  const pullRequest = pullRequestBody({ headSha: options.headSha, state: options.state });
  const fork = { ...GITHUB_PULL_REQUEST_RESPONSE.head.repo, id: 9831, fork: true,
    owner: { login: 'contributor' }, full_name: 'contributor/fork', name: 'fork',
    clone_url: 'https://github.com/contributor/fork.git' };
  const stub = createStubGithubTransport({
    respond(request) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === PULL_REQUEST_PATH) return json(options.fork
        ? { ...pullRequest, head: { ...GITHUB_PULL_REQUEST_RESPONSE.head, repo: fork } } : pullRequest);
      if (pathname === `${REPOSITORY_PATH}/commits/${OBSERVED_HEAD}/statuses`) {
        return options.statusesUnavailable ? json({ message: 'No commit found' }, 404) : json(latestStatus ? [latestStatus] : []);
      }
      if (pathname === `${REPOSITORY_PATH}/statuses/${OBSERVED_HEAD}`) {
        expect(request.method).toBe('POST');
        const body = readRecordedJsonBody(request);
        if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new TypeError('Expected a GitHub status object');
        latestStatus = { ...body, id: 91 };
        writes.push({ operation: 'status', id: '91' });
        return json(latestStatus, 201);
      }
      if (pathname === `${REPOSITORY_PATH}/issues/1284/comments`) {
        const page = json([...comments].map(([id, body]) => ({ id: Number(id.slice(8)), node_id: id, body })));
        if (!options.nextCommentPageUnavailable || comments.size === 0) return page;
        if (searchParams.get('page') === '2') return json({ message: 'Page unavailable' }, 502);
        return { ...page, headers: { ...page.headers, link: `<${request.url}&page=2>; rel="next"` } };
      }
      if (pathname !== '/graphql') return undefined;
      const { query, variables } = readRecordedJsonBody(request) as { query: string; variables: Record<string, string> };
      if (query.includes('query GithubEditableComment')) {
        const id = variables.id!;
        return json({ data: { node: comments.has(id) ? {
          __typename: 'IssueComment', id, body: comments.get(id), viewerDidAuthor: id !== 'comment-99',
          pullRequest: { number: 1284 }, repository,
        } : null } });
      }
      if (query.includes('mutation GithubAddComment')) {
        expect(variables.subjectId).toBe(pullRequestId);
        const id = `comment-${nextId++}`;
        comments.set(id, variables.body!);
        writes.push({ operation: 'create', id });
        if (lostResponse) return json({ message: 'Response unavailable' }, 502);
        return json({ data: { addComment: { commentEdge: { node: { id, body: variables.body } } } } });
      }
      if (query.includes('mutation GithubEditIssueComment')) {
        const id = variables.id!;
        expect(comments.has(id)).toBe(true);
        comments.set(id, variables.body!);
        writes.push({ operation: 'edit', id });
        if (lostResponse) return json({ message: 'Response unavailable' }, 502);
        return json({ data: { updateIssueComment: { issueComment: { id, body: variables.body } } } });
      }
      return undefined;
    },
  });
  return { stub, writes, comments, loseResponse: () => { lostResponse = true; } };
}

async function usingActions(fixture: ReturnType<typeof provider>,
  exercise: (invoke: (id: string, input: unknown) => Promise<unknown>) => Promise<void>) {
  const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
    services: fixture.stub.context.services });
  try {
    await exercise((id, input) => testkit.invokeAction(id, defineProtocolJsonValue().parse(input)));
  } finally {
    await testkit.dispose();
  }
}

it('publishes the error status using the selected connection and skips an identical status', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    expect(await invoke(STATUS_ACTION, status)).toMatchObject({ kind: 'applied', publication: { providerStatusId: '91' } });
    expect(await invoke(STATUS_ACTION, status)).toMatchObject({ kind: 'applied', publication: { providerStatusId: '91' } });
  });
  expect(fixture.writes).toEqual([{ operation: 'status', id: '91' }]);
  const written = fixture.stub.requests.find(request => request.method === 'POST');
  expect(readRecordedJsonBody(written!)).toEqual({ context: status.context, state: 'error',
    description: status.description, target_url: status.targetUrl });
  expect(fixture.stub.materializations.map(value => value.account)).toEqual([CONFIGURED_ACCOUNT, CONFIGURED_ACCOUNT]);
});

it.each([
  [{ headSha: ADVANCED_HEAD }, 'head_advanced'],
  [{ state: 'closed' }, 'state_changed'],
] as const)('refuses both publications with zero writes when statuses are unreadable and the PR yields %j (%s)', async (pullRequest, reason) => {
  const fixture = provider({ ...pullRequest, statusesUnavailable: true });
  await usingActions(fixture, async invoke => {
    const comment = await invoke(COMMENT_ACTION, publication);
    const check = await invoke(STATUS_ACTION, status);
    expect(fixture.writes).toEqual([]);
    expect([check, comment]).toEqual([{ kind: 'refused', reason }, { kind: 'refused', reason }]);
  });
});

it('publishes the status and comment for an admitted fork head', async () => {
  const fixture = provider({ fork: true });
  await usingActions(fixture, async invoke => {
    expect(await invoke(STATUS_ACTION, status)).toMatchObject({ kind: 'applied', publication: { providerStatusId: '91' } });
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
  });
  expect(fixture.writes).toEqual([{ operation: 'status', id: '91' }, { operation: 'create', id: 'comment-1' }]);
});

it('recovers the first verified own comment without reading the next page', async () => {
  const fixture = provider({ nextCommentPageUnavailable: true });
  await usingActions(fixture, async invoke => {
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
    const markedBody = fixture.comments.get('comment-1')!;
    fixture.comments.delete('comment-1');
    fixture.comments.set('comment-99', markedBody);
    fixture.comments.set('comment-1', markedBody);
    expect(await invoke(COMMENT_ACTION, publication)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: 'comment-1' });
  });
  expect(fixture.writes).toEqual([{ operation: 'create', id: 'comment-1' }]);
});

it('creates, edits, skips an identical body and replaces a deleted publication', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
    const change = { ...publication, commentId: 'comment-1', body: 'Updated suite result' };
    expect(await invoke(COMMENT_ACTION, change)).toEqual({ kind: 'applied', effect: 'changed', commentId: 'comment-1' });
    expect(await invoke(COMMENT_ACTION, change)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: 'comment-1' });
    fixture.comments.delete('comment-1');
    expect(await invoke(COMMENT_ACTION, change)).toEqual({ kind: 'applied', effect: 'changed', commentId: 'comment-2' });
  });
  expect(fixture.writes).toEqual([
    { operation: 'create', id: 'comment-1' }, { operation: 'edit', id: 'comment-1' }, { operation: 'create', id: 'comment-2' },
  ]);
});

it.each(['first', 'edit', 'replace'] as const)('reports an uncertain %s and recovers on repeat without another write', async operation => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    let input: typeof publication & { commentId?: string } = publication;
    let id = 'comment-1';
    if (operation !== 'first') {
      await invoke(COMMENT_ACTION, publication);
      input = { ...publication, commentId: id, body: 'Updated suite result' };
      if (operation === 'replace') {
        fixture.comments.delete(id);
        id = 'comment-2';
      }
    }
    fixture.loseResponse();
    expect(await invoke(COMMENT_ACTION, input)).toMatchObject({ kind: 'uncertain' });
    const count = fixture.writes.length;
    expect(await invoke(COMMENT_ACTION, input)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: id });
    expect(fixture.writes).toHaveLength(count);
  });
});
