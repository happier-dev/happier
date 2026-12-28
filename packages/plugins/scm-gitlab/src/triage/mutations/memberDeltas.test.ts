import { describe, expect, it } from 'vitest';

import {
  createStubGitlabTransport,
  gitlabTestConfiguredInstance,
  GITLAB_TEST_COLLISION_SCOPE,
  type RecordedGitlabRequest,
  type StubGitlabResponse,
} from '../testkit/gitlabTriage.test-support.js';
import {
  assignGitlabIssue,
  changeGitlabIssueLabels,
  changeGitlabMergeRequestReviewers,
  resolveGitlabMergeRequestDiscussion,
} from './operations.js';

const GRAPHQL_URL = 'https://gitlab.com/api/graphql';
const ROUTING_TOKEN = 'group/project';
const MR_URL = `https://gitlab.com/api/v4/projects/${encodeURIComponent(ROUTING_TOKEN)}/merge_requests/7`;
const ISSUE_URL = `https://gitlab.com/api/v4/projects/${encodeURIComponent(ROUTING_TOKEN)}/issues/42`;
const DISCUSSION_URL = `${MR_URL}/discussions/thread-1`;
const HEAD = 'a'.repeat(40);
const ISSUE_REVISION = '2026-08-12T09:00:00.000Z';

const MR_REF = Object.freeze({
  kindId: 'merge-request', entryId: '7', collisionScope: GITLAB_TEST_COLLISION_SCOPE,
});
const ISSUE_REF = Object.freeze({
  kindId: 'issue', entryId: '42', collisionScope: GITLAB_TEST_COLLISION_SCOPE,
});

function mrBody(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    iid: 7,
    project_id: 3,
    state: 'opened',
    draft: false,
    updated_at: ISSUE_REVISION,
    references: { full: 'group/project!7' },
    sha: HEAD,
    reviewers: [{ username: 'alice' }, { username: 'carol' }],
    ...overrides,
  };
}

function issueBody(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    iid: 42,
    project_id: 3,
    state: 'opened',
    updated_at: ISSUE_REVISION,
    references: { full: 'group/project#42' },
    assignees: [{ username: 'alice' }, { username: 'carol' }],
    labels: ['bug', 'backend'],
    ...overrides,
  };
}

function transport(script: Readonly<Record<string, readonly StubGitlabResponse[]>>) {
  const cursor = new Map<string, number>();
  return createStubGitlabTransport({
    respond: (request: RecordedGitlabRequest) => {
      const key = `${request.method} ${request.url}`;
      const answers = script[key];
      if (answers === undefined) return undefined;
      const index = cursor.get(key) ?? 0;
      cursor.set(key, index + 1);
      return answers[Math.min(index, answers.length - 1)];
    },
  });
}

function requestBody(request: RecordedGitlabRequest | undefined): Record<string, unknown> {
  return JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
}

describe('GitLab provider-native member deltas', () => {
  it.each(['preflight', 'write'] as const)('keeps a %s 403 distinct from an unattempted label write', async (phase) => {
    const denied = { status: 403, headers: { 'X-Request-Id': 'gitlab-denied-1' }, body: { message: 'Only project maintainers may add labels' } };
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [phase === 'preflight' ? denied : { status: 200, body: issueBody() }],
      [`PUT ${ISSUE_URL}`]: [denied],
    });
    const result = await changeGitlabIssueLabels({
      v: 1, instance: gitlabTestConfiguredInstance(), localRef: ISSUE_REF, routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION, operation: 'add', labelNames: ['release'],
    }, stub.context);
    expect(result).toMatchObject(phase === 'preflight'
      ? { kind: 'unavailable', failure: { class: 'permission', code: 'forbidden' } }
      : { kind: 'refused', dispatched: true, reason: 'mutationRejected',
        failure: { class: 'permission', code: 'forbidden', detail: expect.stringContaining('gitlab-denied-1') } });
    expect(stub.requests.filter(request => request.method === 'PUT')).toHaveLength(phase === 'write' ? 1 : 0);
    expect('failure' in result && result.failure.detail).toContain('Only project maintainers may add labels');
  });

  it('adds reviewers through GraphQL APPEND and preserves an unrelated reviewer', async () => {
    const stub = transport({
      [`GET ${MR_URL}`]: [
        { status: 200, body: mrBody({ references: { full: 'Group/Project!7' } }) },
        { status: 200, body: mrBody({ reviewers: [
          { username: 'alice' }, { username: 'bob' }, { username: 'carol' },
        ] }) },
      ],
      [`POST ${GRAPHQL_URL}`]: [{ status: 200, body: { data: { mergeRequestSetReviewers: { errors: [] } } } }],
    });

    const result = await changeGitlabMergeRequestReviewers({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: MR_REF,
      routingToken: ROUTING_TOKEN,
      observedHeadSha: HEAD,
      operation: 'add',
      reviewerUsernames: ['bob'],
    }, stub.context);

    const body = requestBody(stub.requests.find((request) => request.method === 'POST'));
    expect(body).toMatchObject({ variables: {
      projectPath: 'group/project', iid: '7', operationMode: 'APPEND', reviewerUsernames: ['bob'],
    } });
    expect(JSON.stringify(body)).not.toContain('REPLACE');
    expect(result).toMatchObject({ kind: 'reviewersChanged', item: { reviewerUsernames: ['alice', 'bob', 'carol'] } });
  });

  it('removes reviewers through GraphQL REMOVE', async () => {
    const stub = transport({
      [`GET ${MR_URL}`]: [
        { status: 200, body: mrBody() },
        { status: 200, body: mrBody({ reviewers: [{ username: 'carol' }] }) },
      ],
      [`POST ${GRAPHQL_URL}`]: [{ status: 200, body: { data: { mergeRequestSetReviewers: { errors: [] } } } }],
    });

    await changeGitlabMergeRequestReviewers({
      v: 1, instance: gitlabTestConfiguredInstance(), localRef: MR_REF, routingToken: ROUTING_TOKEN,
      observedHeadSha: HEAD, operation: 'remove', reviewerUsernames: ['alice'],
    }, stub.context);

    expect(requestBody(stub.requests.find((request) => request.method === 'POST')))
      .toMatchObject({ variables: { operationMode: 'REMOVE', reviewerUsernames: ['alice'] } });
  });

  it('removes issue assignees through GraphQL REMOVE without REST assignee_ids', async () => {
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [
        { status: 200, body: issueBody({ references: { full: 'Group/Project#42' } }) },
        { status: 200, body: issueBody({ assignees: [{ username: 'carol' }] }) },
      ],
      [`POST ${GRAPHQL_URL}`]: [{ status: 200, body: { data: { issueSetAssignees: { errors: [] } } } }],
    });

    const result = await assignGitlabIssue({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: ISSUE_REF,
      routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION,
      operation: 'remove',
      assigneeUsernames: ['alice'],
    }, stub.context);

    const body = requestBody(stub.requests.find((request) => request.method === 'POST'));
    expect(body).toMatchObject({ variables: {
      projectPath: 'group/project', iid: '42', operationMode: 'REMOVE', assigneeUsernames: ['alice'],
    } });
    expect(JSON.stringify(body)).not.toContain('assignee_ids');
    expect(result).toMatchObject({ kind: 'assigneesChanged', item: { assigneeUsernames: ['carol'] } });
  });

  it('adds issue assignees through GraphQL APPEND', async () => {
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [
        { status: 200, body: issueBody() },
        { status: 200, body: issueBody({ assignees: [
          { username: 'alice' }, { username: 'bob' }, { username: 'carol' },
        ] }) },
      ],
      [`POST ${GRAPHQL_URL}`]: [{ status: 200, body: { data: { issueSetAssignees: { errors: [] } } } }],
    });

    await assignGitlabIssue({
      v: 1, instance: gitlabTestConfiguredInstance(), localRef: ISSUE_REF, routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION, operation: 'add', assigneeUsernames: ['bob'],
    }, stub.context);

    expect(requestBody(stub.requests.find((request) => request.method === 'POST')))
      .toMatchObject({ variables: { operationMode: 'APPEND', assigneeUsernames: ['bob'] } });
  });

  it('refuses a comma inside one GitLab issue label before issuing the write', async () => {
    const labels = ['bug', 'backend', 'release', 'urgent'];
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [{ status: 200, body: issueBody() }, { status: 200, body: issueBody({ labels }) }],
      [`PUT ${ISSUE_URL}`]: [{ status: 200, body: issueBody({ labels }) }],
    });

    const result = await changeGitlabIssueLabels({
      v: 1, instance: gitlabTestConfiguredInstance(), localRef: ISSUE_REF, routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION, operation: 'add', labelNames: ['release,urgent'],
    }, stub.context);

    expect.soft(stub.requests.filter(request => request.method === 'PUT')).toHaveLength(0);
    expect(result.kind).toBe('unavailable');
  });

  it('adds issue labels with add_labels only and proves unrelated labels survived', async () => {
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [
        { status: 200, body: issueBody() },
        { status: 200, body: issueBody({ labels: ['bug', 'backend', 'release', 'urgent'] }) },
      ],
      [`PUT ${ISSUE_URL}`]: [{ status: 200, body: issueBody({ labels: ['bug', 'backend', 'release', 'urgent'] }) }],
    });

    const result = await changeGitlabIssueLabels({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: ISSUE_REF,
      routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION,
      operation: 'add',
      labelNames: ['release', 'urgent'],
    }, stub.context);

    expect(requestBody(stub.requests.find((request) => request.method === 'PUT')))
      .toEqual({ add_labels: 'release,urgent' });
    expect(result).toMatchObject({ kind: 'labelsChanged', item: { labelNames: ['bug', 'backend', 'release', 'urgent'] } });
  });

  it('removes issue labels with remove_labels only', async () => {
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [
        { status: 200, body: issueBody() },
        { status: 200, body: issueBody({ labels: ['backend'] }) },
      ],
      [`PUT ${ISSUE_URL}`]: [{ status: 200, body: issueBody({ labels: ['backend'] }) }],
    });

    await changeGitlabIssueLabels({
      v: 1, instance: gitlabTestConfiguredInstance(), localRef: ISSUE_REF, routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION, operation: 'remove', labelNames: ['bug'],
    }, stub.context);

    expect(requestBody(stub.requests.find((request) => request.method === 'PUT')))
      .toEqual({ remove_labels: 'bug' });
  });

  it('does not claim success when GitLab drops an unrelated member', async () => {
    const stub = transport({
      [`GET ${ISSUE_URL}`]: [
        { status: 200, body: issueBody() },
        { status: 200, body: issueBody({ assignees: [{ username: 'bob' }] }) },
      ],
      [`POST ${GRAPHQL_URL}`]: [{ status: 200, body: { data: { issueSetAssignees: { errors: [] } } } }],
    });

    const result = await assignGitlabIssue({
      v: 1, instance: gitlabTestConfiguredInstance(), localRef: ISSUE_REF, routingToken: ROUTING_TOKEN,
      observedRevision: ISSUE_REVISION, operation: 'add', assigneeUsernames: ['bob'],
    }, stub.context);

    expect(result).toMatchObject({ kind: 'unconfirmed' });
  });
});

/**
 * GitLab publishes thread resolution on `notes[]`, never on the discussion
 * object. These fixtures are the documented response shape; a top-level
 * `resolved` flag is one GitLab does not serve.
 */
function discussionBody(
  notes: readonly Readonly<Record<string, unknown>>[],
): Readonly<Record<string, unknown>> {
  return { id: 'thread-1', individual_note: false, notes };
}

function reviewNote(
  id: number,
  overrides: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    id,
    type: 'DiscussionNote',
    body: 'Please adjust',
    resolvable: true,
    resolved: false,
    ...overrides,
  };
}

describe('gitlab/merge-request/discussion-resolution', () => {
  it('uses the exact discussion PUT and proves the desired state with a fresh discussion read', async () => {
    const stub = transport({
      [`GET ${MR_URL}`]: [{ status: 200, body: mrBody() }],
      [`GET ${DISCUSSION_URL}`]: [
        { status: 200, body: discussionBody([reviewNote(100), reviewNote(101)]) },
        {
          status: 200,
          body: discussionBody([
            reviewNote(100, { resolved: true }),
            reviewNote(101, { resolved: true }),
          ]),
        },
      ],
      [`PUT ${DISCUSSION_URL}`]: [{
        status: 200,
        body: discussionBody([reviewNote(100, { resolved: true })]),
      }],
    });

    const result = await resolveGitlabMergeRequestDiscussion({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: MR_REF,
      routingToken: ROUTING_TOKEN,
      observedHeadSha: HEAD,
      discussionId: 'thread-1',
      resolved: true,
    }, stub.context);

    expect(requestBody(stub.requests.find((request) => request.method === 'PUT')))
      .toEqual({ resolved: true });
    expect(result).toMatchObject({
      kind: 'discussionStateChanged', discussion: { id: 'thread-1', resolved: true },
    });
  });

  it('reopens a thread whose resolvable notes GitLab reports as resolved', async () => {
    const stub = transport({
      [`GET ${MR_URL}`]: [{ status: 200, body: mrBody() }],
      [`GET ${DISCUSSION_URL}`]: [
        { status: 200, body: discussionBody([reviewNote(100, { resolved: true })]) },
        { status: 200, body: discussionBody([reviewNote(100)]) },
      ],
      [`PUT ${DISCUSSION_URL}`]: [{ status: 200, body: discussionBody([reviewNote(100)]) }],
    });

    const result = await resolveGitlabMergeRequestDiscussion({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: MR_REF,
      routingToken: ROUTING_TOKEN,
      observedHeadSha: HEAD,
      discussionId: 'thread-1',
      resolved: false,
    }, stub.context);

    expect(requestBody(stub.requests.find((request) => request.method === 'PUT')))
      .toEqual({ resolved: false });
    expect(result).toMatchObject({
      kind: 'discussionStateChanged', discussion: { id: 'thread-1', resolved: false },
    });
  });

  it('treats a thread as open while any resolvable note is unresolved', async () => {
    const stub = transport({
      [`GET ${MR_URL}`]: [{ status: 200, body: mrBody() }],
      [`GET ${DISCUSSION_URL}`]: [
        {
          status: 200,
          body: discussionBody([
            reviewNote(100, { resolved: true }),
            reviewNote(101),
            { id: 102, body: 'changed the description', system: true, resolvable: false },
          ]),
        },
        {
          status: 200,
          body: discussionBody([
            reviewNote(100, { resolved: true }),
            reviewNote(101, { resolved: true }),
            { id: 102, body: 'changed the description', system: true, resolvable: false },
          ]),
        },
      ],
      [`PUT ${DISCUSSION_URL}`]: [{ status: 200, body: discussionBody([reviewNote(100)]) }],
    });

    const result = await resolveGitlabMergeRequestDiscussion({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: MR_REF,
      routingToken: ROUTING_TOKEN,
      observedHeadSha: HEAD,
      discussionId: 'thread-1',
      resolved: true,
    }, stub.context);

    expect(stub.requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
    expect(result).toMatchObject({
      kind: 'discussionStateChanged', discussion: { id: 'thread-1', resolved: true },
    });
  });

  it('never writes to a thread GitLab reports as unresolvable', async () => {
    const stub = transport({
      [`GET ${MR_URL}`]: [{ status: 200, body: mrBody() }],
      [`GET ${DISCUSSION_URL}`]: [{
        status: 200,
        body: {
          id: 'thread-1',
          individual_note: true,
          notes: [{ id: 100, body: 'A plain comment', resolvable: false }],
        },
      }],
    });

    const result = await resolveGitlabMergeRequestDiscussion({
      v: 1,
      instance: gitlabTestConfiguredInstance(),
      localRef: MR_REF,
      routingToken: ROUTING_TOKEN,
      observedHeadSha: HEAD,
      discussionId: 'thread-1',
      resolved: true,
    }, stub.context);

    expect(stub.requests.filter((request) => request.method === 'PUT')).toHaveLength(0);
    expect(result).toMatchObject({
      kind: 'unavailable', failure: { code: 'gitlab-discussion-unavailable' },
    });
  });
});
