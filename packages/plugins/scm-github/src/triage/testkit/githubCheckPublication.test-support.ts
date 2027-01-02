import type { ConnectedAccountMaterialization } from '@happier-dev/plugin-sdk/connected-accounts';
import { expect } from 'vitest';

import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../__fixtures__/githubResponses.js';
import { OBSERVED_HEAD, PULL_REQUEST_PATH, REPOSITORY_PATH, json, pullRequestBody } from './githubMutation.test-support.js';
import { createStubGithubTransport, readRecordedJsonBody, type RecordedGithubRequest, type StubHttpResponse } from './githubTriage.test-support.js';

export function createGithubCheckPublicationFixture(options: Readonly<{
  headSha?: string;
  state?: 'open' | 'closed';
  fork?: true;
  statusesUnavailable?: true;
  nextCommentPageUnavailable?: true;
  /** What the selected connection answers when a picture is to be uploaded. */
  materializeUpload?: () => Promise<ConnectedAccountMaterialization>;
}> = {}) {
  let headSha = options.headSha ?? OBSERVED_HEAD;
  const statuses = new Map<string, Record<string, unknown>>();
  let lostResponse = false;
  let onPending: (() => void) | undefined;
  let holdPendingRequest: Promise<void> | undefined;
  let onTerminal: (() => void) | undefined;
  let holdTerminalResponse: Promise<void> | undefined;
  let terminalRefused = false;
  let pendingRefused = false;
  let losePendingConfirmation = false;
  let pendingConfirmationLost = false;
  const uploads: RecordedGithubRequest[] = [];
  let answerUpload: ((number: number) => StubHttpResponse | undefined) | undefined;
  let nextId = 1;
  let nextStatusId = 91;
  const comments = new Map<string, string>();
  const writes: Array<{ operation: string; id: string }> = [];
  const repository = { databaseId: GITHUB_REPOSITORY_RESPONSE.id, name: GITHUB_REPOSITORY_RESPONSE.name,
    owner: { login: GITHUB_REPOSITORY_RESPONSE.owner.login } };
  const pullRequestId = GITHUB_PULL_REQUEST_RESPONSE.node_id;
  const fork = { ...GITHUB_PULL_REQUEST_RESPONSE.head.repo, id: 9831, fork: true,
    owner: { login: 'contributor' }, full_name: 'contributor/fork', name: 'fork',
    clone_url: 'https://github.com/contributor/fork.git' };
  const stub = createStubGithubTransport({
    ...(options.materializeUpload ? { materializeOrigin: origin =>
      origin === 'https://uploads.github.com' ? options.materializeUpload!() : undefined } : {}),
    async respond(request) {
      const { origin, pathname, searchParams } = new URL(request.url);
      if (origin === 'https://uploads.github.com') {
        uploads.push(request);
        return answerUpload?.(uploads.length)
          ?? json({ url: `https://github.com/user-attachments/assets/picture-${uploads.length}` }, 201);
      }
      const pullRequest = pullRequestBody({ headSha, state: options.state });
      if (pathname === REPOSITORY_PATH) return json(GITHUB_REPOSITORY_RESPONSE);
      if (pathname === PULL_REQUEST_PATH) return json(options.fork
        ? { ...pullRequest, head: { ...GITHUB_PULL_REQUEST_RESPONSE.head, repo: fork } } : pullRequest);
      const sha = pathname.split('/').at(-2) ?? '';
      if (pathname === `${REPOSITORY_PATH}/commits/${sha}/statuses`) {
        const latest = statuses.get(sha);
        if (pendingConfirmationLost) {
          pendingConfirmationLost = false;
          return json({ message: 'Status response unavailable' }, 502);
        }
        return options.statusesUnavailable ? json({ message: 'No commit found' }, 404) : json(latest ? [latest] : []);
      }
      if (pathname.startsWith(`${REPOSITORY_PATH}/statuses/`)) {
        expect(request.method).toBe('POST');
        const body = readRecordedJsonBody(request);
        if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new TypeError('Expected a GitHub status object');
        const pending = 'state' in body && body.state === 'pending';
        if (!pending) {
          onTerminal?.();
          await holdTerminalResponse;
          if (terminalRefused) return json({ message: 'Status publication forbidden' }, 403);
        }
        if (pending) {
          await holdPendingRequest;
          if (pendingRefused) return json({ message: 'Status publication forbidden' }, 403);
          pendingConfirmationLost = losePendingConfirmation;
        }
        const latestStatus = { ...body, id: nextStatusId++ };
        statuses.set(pathname.split('/').at(-1)!, latestStatus);
        writes.push({ operation: 'status', id: String(latestStatus.id) });
        if (pending) onPending?.();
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
  return { stub, writes, uploads, comments,
    answerUploads: (answer: typeof answerUpload) => { answerUpload = answer; }, statuses, setHead: (sha: string) => { headSha = sha; },
    observePending: (onWrite: (() => void) | undefined) => { onPending = onWrite; },
    holdPending: (gate: Promise<void>) => { holdPendingRequest = gate; },
    observeTerminal: (onRequest: (() => void) | undefined) => { onTerminal = onRequest; },
    holdTerminal: (gate: Promise<void>) => { holdTerminalResponse = gate; },
    refuseTerminal: () => { terminalRefused = true; },
    refusePending: () => { pendingRefused = true; },
    losePendingConfirmation: () => { losePendingConfirmation = true; },
    loseResponse: () => { lostResponse = true; },
  };
}
