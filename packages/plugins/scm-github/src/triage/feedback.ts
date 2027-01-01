import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { parseUnifiedDiffHunks, type ScmSuggestionV1 } from '@happier-dev/plugin-sdk/scm';
import { projectGithubSuggestions } from './suggestions.js';
import { GITHUB_FEEDBACK_THREAD_PAGE_SIZE_V1, GITHUB_FEEDBACK_REVIEW_PAGE_SIZE_V1, GITHUB_FEEDBACK_REQUEST_PAGE_SIZE_V1 } from './feedbackPageSizes.js';
export { GITHUB_FEEDBACK_THREAD_PAGE_SIZE_V1, GITHUB_FEEDBACK_REVIEW_PAGE_SIZE_V1, GITHUB_FEEDBACK_REQUEST_PAGE_SIZE_V1 } from './feedbackPageSizes.js';

import type { GithubApiClientV1 } from '../observations/githubApiClient.js';

import type { GithubRepositoryRouteV1 } from './locator.js';
import { GITHUB_ROUTE_BODY_MISMATCH_FAILURE } from './errors.js';
import { canDeleteGithubComment } from './mutations/comments.js';
import { sendGithubGraphqlRequest } from './mutations/graphql.js';
import {
  projectGithubDetailIdentifierV1,
  projectGithubDetailLabelV1,
  projectGithubDetailPathV1,
  projectGithubDetailWebUrlV1,
} from './detail/projection.js';

/**
 * The one GitHub Feedback fetcher.
 *
 * GitHub publishes issue comments, pull-request issue comments, review threads,
 * reviews, and outstanding review requests as independent GraphQL connections.
 * Each call below advances exactly one of those connections (or one thread's
 * nested replies) and returns only that connection's cursor. It deliberately
 * owns no merged cursor or retained feed: the mounted panel owns its independent
 * windows, and reopening starts from GitHub's newest rows again.
 */

/** PR conversation mounts the newest 24 comments; issue history uses its own wider 40-row window. */
export const GITHUB_PULL_REQUEST_FEEDBACK_COMMENT_PAGE_SIZE_V1 = 24;
export const GITHUB_ISSUE_FEEDBACK_COMMENT_PAGE_SIZE_V1 = 40;
export const GITHUB_FEEDBACK_REPLY_PAGE_SIZE_V1 = 3;

export type GithubFeedbackConnectionV1 =
  | 'all'
  | 'comments'
  | 'threads'
  | 'reviews'
  | 'requests'
  | 'threadReplies';

type GithubFeedbackBaseInputV1 = Readonly<{
  route: GithubRepositoryRouteV1;
  repositoryId: string;
  number: string;
  cursor: string | null;
}>;

export type GithubFeedbackConnectionInputV1 = GithubFeedbackBaseInputV1 & (
  | Readonly<{ kindId: 'issue'; connection: 'comments' }>
  | (Readonly<{ kindId: 'pull-request' }> & (
    | Readonly<{ connection: Exclude<GithubFeedbackConnectionV1, 'threadReplies'> }>
    | Readonly<{ connection: 'threadReplies'; threadId: string }>
  ))
);

export type GithubFeedbackCommentV1 = Readonly<{
  id: string;
  author: string | null;
  body: string;
  createdAtMs: number | null;
  url: string | null;
  truncated?: true;
  /** GitHub's own `viewerCanUpdate`: the viewer may edit this body. */
  editable?: true;
  deletable?: true;
  suggestions?: readonly ScmSuggestionV1[];
  /** GitHub says a bot wrote it. */
  bot?: true;
  byViewer?: boolean;
}>;

/** One line of the code a thread hangs on, numbered as its own side counts. */
export type GithubFeedbackThreadLineV1 = Readonly<{ kind: 'context' | 'removed' | 'added'; number: number; text: string }>;

export type GithubFeedbackThreadV1 = Readonly<{
  id: string;
  isResolved: boolean;
  path: string | null;
  line: number | null;
  /** The end of the diff the thread was written on, as GitHub shows it above the conversation. */
  lines?: readonly GithubFeedbackThreadLineV1[];
  firstReply: GithubFeedbackCommentV1 | null;
  replyCount: number;
  replies: readonly GithubFeedbackCommentV1[];
  previousRepliesCursor: string | null;
  truncated?: true;
}>;

export type GithubFeedbackReviewV1 = Readonly<{
  id: string;
  author: string | null;
  body: string;
  state: string;
  submittedAtMs: number | null;
  commitRevision?: string;
  url: string | null;
  truncated?: true;
  editable?: true;
}>;

export type GithubFeedbackRequestV1 =
  | Readonly<{ kind: 'user'; subject: string; truncated?: true }>
  | Readonly<{ kind: 'team'; subject: string; truncated?: true }>;

export type GithubFeedbackConnectionResultV1 =
  | Readonly<{
    kind: 'all';
    comments: Readonly<{
      rows: readonly GithubFeedbackCommentV1[];
      previousCursor: string | null;
    }>;
    threads: Readonly<{
      rows: readonly GithubFeedbackThreadV1[];
      previousCursor: string | null;
    }>;
    reviews: Readonly<{
      rows: readonly GithubFeedbackReviewV1[];
      previousCursor: string | null;
      reviewDecision: 'approved' | 'changes-requested' | 'review-required' | null;
    }>;
    requests: Readonly<{
      rows: readonly GithubFeedbackRequestV1[];
      nextCursor: string | null;
    }>;
  }>
  | Readonly<{
    kind: 'comments';
    rows: readonly GithubFeedbackCommentV1[];
    previousCursor: string | null;
  }>
  | Readonly<{
    kind: 'threads';
    rows: readonly GithubFeedbackThreadV1[];
    previousCursor: string | null;
  }>
  | Readonly<{
    kind: 'reviews';
    rows: readonly GithubFeedbackReviewV1[];
    previousCursor: string | null;
    reviewDecision: 'approved' | 'changes-requested' | 'review-required' | null;
  }>
  | Readonly<{
    kind: 'requests';
    rows: readonly GithubFeedbackRequestV1[];
    nextCursor: string | null;
  }>
  | Readonly<{
    kind: 'threadReplies';
    threadId: string;
    rows: readonly GithubFeedbackCommentV1[];
    previousCursor: string | null;
  }>
  | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>;

export type GithubFeedbackDependenciesV1 = Readonly<{
  client: GithubApiClientV1;
  now: () => number;
  signal: AbortSignal;
}>;

const INVALID_REQUEST: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_feedback_request_invalid',
});

const INVALID_RESPONSE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_feedback_response_invalid',
});

const COMMENTS_QUERY = `query GithubFeedbackComments(
  $owner: String!, $name: String!, $number: Int!, $commentCount: Int!, $commentCursor: String
) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      comments(last: $commentCount, before: $commentCursor) {
        nodes { id author { login } body createdAt url viewerCanUpdate viewerDidAuthor viewerCanDelete }
        pageInfo { hasPreviousPage startCursor }
      }
    }
  }
}`;

const ISSUE_COMMENTS_QUERY = `query GithubFeedbackComments(
  $owner: String!, $name: String!, $number: Int!, $commentCount: Int!, $commentCursor: String
) {
  repository(owner: $owner, name: $name) {
    databaseId
    issue(number: $number) {
      comments(last: $commentCount, before: $commentCursor) {
        nodes { id author { login } body createdAt url viewerCanUpdate viewerDidAuthor viewerCanDelete }
        pageInfo { hasPreviousPage startCursor }
      }
    }
  }
}`;

const REVIEW_COMMENT_FIELDS = `id author { login __typename } body createdAt url viewerCanUpdate viewerDidAuthor viewerCanDelete
  path diffHunk line originalLine originalStartLine commit { oid } originalCommit { oid } outdated`;

const THREADS_QUERY = `query GithubFeedbackThreads(
  $owner: String!, $name: String!, $number: Int!, $threadCount: Int!,
  $threadCursor: String, $replyCount: Int!
) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      reviewThreads(last: $threadCount, before: $threadCursor) {
        nodes {
          id isResolved path line diffSide
          firstComment: comments(first: 1) {
            totalCount
            nodes { ${REVIEW_COMMENT_FIELDS} }
          }
          comments(last: $replyCount) {
            nodes { ${REVIEW_COMMENT_FIELDS} }
            pageInfo { hasPreviousPage startCursor }
          }
        }
        pageInfo { hasPreviousPage startCursor }
      }
    }
  }
}`;

const REVIEWS_QUERY = `query GithubFeedbackReviews(
  $owner: String!, $name: String!, $number: Int!, $reviewCount: Int!, $reviewCursor: String
) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      reviewDecision
      reviews(last: $reviewCount, before: $reviewCursor) {
        nodes { id author { login } body state commit { oid } submittedAt url viewerCanUpdate }
        pageInfo { hasPreviousPage startCursor }
      }
    }
  }
}`;

const REQUESTS_QUERY = `query GithubFeedbackRequests(
  $owner: String!, $name: String!, $number: Int!, $requestCount: Int!, $requestCursor: String
) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      reviewRequests(first: $requestCount, after: $requestCursor) {
        nodes {
          requestedReviewer {
            __typename
            ... on User { login }
            ... on Team { name slug }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const ALL_FEEDBACK_QUERY = `query GithubFeedbackAll(
  $owner: String!, $name: String!, $number: Int!,
  $commentCount: Int!, $threadCount: Int!, $replyCount: Int!,
  $reviewCount: Int!, $requestCount: Int!
) {
  repository(owner: $owner, name: $name) {
    databaseId
    pullRequest(number: $number) {
      reviewDecision
      comments(last: $commentCount) {
        nodes { id author { login } body createdAt url viewerCanUpdate viewerDidAuthor viewerCanDelete }
        pageInfo { hasPreviousPage startCursor }
      }
      reviewThreads(last: $threadCount) {
        nodes {
          id isResolved path line diffSide
          firstComment: comments(first: 1) {
            totalCount
            nodes { ${REVIEW_COMMENT_FIELDS} }
          }
          comments(last: $replyCount) {
            nodes { ${REVIEW_COMMENT_FIELDS} }
            pageInfo { hasPreviousPage startCursor }
          }
        }
        pageInfo { hasPreviousPage startCursor }
      }
      reviews(last: $reviewCount) {
        nodes { id author { login } body state commit { oid } submittedAt url viewerCanUpdate }
        pageInfo { hasPreviousPage startCursor }
      }
      reviewRequests(first: $requestCount) {
        nodes {
          requestedReviewer {
            __typename
            ... on User { login }
            ... on Team { name slug }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const THREAD_REPLIES_QUERY = `query GithubFeedbackThreadReplies(
  $threadId: ID!, $replyCount: Int!, $replyCursor: String
) {
  node(id: $threadId) {
    ... on PullRequestReviewThread {
      id diffSide
      pullRequest { number repository { databaseId } }
      comments(last: $replyCount, before: $replyCursor) {
        nodes { ${REVIEW_COMMENT_FIELDS} }
        pageInfo { hasPreviousPage startCursor }
      }
    }
  }
}`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function epochMs(value: unknown): number | null {
  const text = trimmed(value);
  if (text === null) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function nullableCursor(pageInfo: unknown, direction: 'previous' | 'next'): string | null | undefined {
  if (!isRecord(pageInfo)) return undefined;
  const hasMore = direction === 'previous' ? pageInfo.hasPreviousPage : pageInfo.hasNextPage;
  if (typeof hasMore !== 'boolean') return undefined;
  if (!hasMore) return null;
  const cursor = trimmed(direction === 'previous' ? pageInfo.startCursor : pageInfo.endCursor);
  return cursor ?? undefined;
}

function decodeComment(raw: unknown, diffSide?: unknown, includeViewer = false): GithubFeedbackCommentV1 | null {
  if (!isRecord(raw)) return null;
  const id = projectGithubDetailIdentifierV1(raw.id);
  if (id === null || typeof raw.body !== 'string') return null;
  const author = isRecord(raw.author) ? projectGithubDetailLabelV1(raw.author.login) : null;
  const truncated = id.truncated || (author?.truncated ?? false);
  const suggestions = projectGithubSuggestions(raw, diffSide);
  return Object.freeze({
    id: id.value,
    author: author?.value ?? null,
    ...(includeViewer && typeof raw.viewerDidAuthor === 'boolean' ? { byViewer: raw.viewerDidAuthor } : {}),
    body: raw.body,
    createdAtMs: epochMs(raw.createdAt),
    url: projectGithubDetailWebUrlV1(raw.url),
    ...(truncated ? { truncated: true as const } : {}),
    ...(raw.viewerCanUpdate === true ? { editable: true as const } : {}),
    ...(canDeleteGithubComment(raw) ? { deletable: true as const } : {}),
    ...(suggestions.length ? { suggestions } : {}),
    ...(isRecord(raw.author) && raw.author.__typename === 'Bot' ? { bot: true as const } : {}),
  });
}

/** GitHub ends a comment's `diffHunk` at the commented line; its own page shows this many of them. */
const THREAD_LINE_COUNT = 4;

function decodeThreadLines(firstComment: unknown): readonly GithubFeedbackThreadLineV1[] {
  const raw = isRecord(firstComment) && Array.isArray(firstComment.nodes) ? firstComment.nodes[0] : null;
  if (!isRecord(raw) || typeof raw.diffHunk !== 'string') return [];
  return parseUnifiedDiffHunks(raw.diffHunk).flatMap((hunk) => {
    let before = hunk.oldStart;
    let after = hunk.newStart;
    return hunk.lines.map((line) => {
      const removed = line.kind === 'remove';
      const number = removed ? before : after;
      if (line.kind !== 'add') before += 1;
      if (!removed) after += 1;
      return Object.freeze({ kind: removed ? 'removed' as const : line.kind === 'add' ? 'added' as const : 'context' as const,
        number, text: line.text.replace(/\r$/, '') });
    });
  }).slice(-THREAD_LINE_COUNT);
}

function chronological<T extends Readonly<{ createdAtMs: number | null; id: string }>>(
  rows: readonly T[],
): readonly T[] {
  return Object.freeze([...rows].sort((left, right) => {
    if (left.createdAtMs === null || right.createdAtMs === null) {
      if (left.createdAtMs !== right.createdAtMs) return left.createdAtMs === null ? 1 : -1;
    } else if (left.createdAtMs !== right.createdAtMs) {
      return left.createdAtMs - right.createdAtMs;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  }));
}

function commentsFrom(connection: unknown, diffSide?: unknown, includeViewer = false): readonly GithubFeedbackCommentV1[] | null {
  if (!isRecord(connection) || !Array.isArray(connection.nodes)) return null;
  const rows: GithubFeedbackCommentV1[] = [];
  for (const raw of connection.nodes) {
    const decoded = decodeComment(raw, diffSide, includeViewer);
    if (decoded === null && includeViewer) return null;
    if (decoded !== null) rows.push(decoded);
  }
  return chronological(rows);
}

/** Both body-free status and Feedback consume these same provider-native facts. */
export function readGithubThreadResolutionV1(raw: unknown): Readonly<{ id: string; isResolved: boolean; truncated?: true }> | null {
  if (!isRecord(raw) || typeof raw.isResolved !== 'boolean') return null;
  const id = projectGithubDetailIdentifierV1(raw.id);
  return id === null ? null : { id: id.value, isResolved: raw.isResolved, ...(id.truncated ? { truncated: true } : {}) };
}

function decodeThreads(connection: unknown): readonly GithubFeedbackThreadV1[] | null {
  if (!isRecord(connection) || !Array.isArray(connection.nodes)) return null;
  const rows: GithubFeedbackThreadV1[] = [];
  for (const raw of connection.nodes) {
    if (!isRecord(raw)) continue;
    const resolution = readGithubThreadResolutionV1(raw);
    if (resolution === null) continue;
    const replies = commentsFrom(raw.comments, raw.diffSide);
    const firstReplies = isRecord(raw.firstComment) ? commentsFrom(raw.firstComment, raw.diffSide) : null;
    const replyCount = isRecord(raw.firstComment) ? raw.firstComment.totalCount : null;
    const repliesCursor = isRecord(raw.comments)
      ? nullableCursor(raw.comments.pageInfo, 'previous')
      : undefined;
    if (
      replies === null
      || firstReplies === null
      || repliesCursor === undefined
      || typeof replyCount !== 'number'
      || !Number.isSafeInteger(replyCount)
      || replyCount < 0
      || firstReplies.length !== Math.min(replyCount, 1)
    ) continue;
    const line = typeof raw.line === 'number' && Number.isSafeInteger(raw.line) ? raw.line : null;
    const path = projectGithubDetailPathV1(raw.path);
    const truncated = resolution.truncated === true || (path?.truncated ?? false)
      || firstReplies.some((reply) => reply.truncated === true)
      || replies.some((reply) => reply.truncated === true);
    const lines = decodeThreadLines(raw.firstComment);
    rows.push(Object.freeze({
      id: resolution.id,
      isResolved: resolution.isResolved,
      path: path?.value ?? null,
      line,
      ...(lines.length === 0 ? {} : { lines }),
      firstReply: firstReplies[0] ?? null,
      replyCount,
      replies,
      previousRepliesCursor: repliesCursor,
      ...(truncated ? { truncated: true as const } : {}),
    }));
  }
  return Object.freeze(rows);
}

function decodeReviews(connection: unknown): readonly GithubFeedbackReviewV1[] | null {
  if (!isRecord(connection) || !Array.isArray(connection.nodes)) return null;
  const rows: GithubFeedbackReviewV1[] = [];
  for (const raw of connection.nodes) {
    if (!isRecord(raw)) continue;
    const id = projectGithubDetailIdentifierV1(raw.id);
    const state = projectGithubDetailLabelV1(raw.state);
    if (id === null || state === null || typeof raw.body !== 'string') continue;
    const author = isRecord(raw.author) ? projectGithubDetailLabelV1(raw.author.login) : null;
    const truncated = id.truncated || state.truncated || (author?.truncated ?? false);
    rows.push(Object.freeze({
      id: id.value,
      author: author?.value ?? null,
      body: raw.body,
      state: state.value,
      submittedAtMs: epochMs(raw.submittedAt),
      ...(isRecord(raw.commit) && typeof raw.commit.oid === 'string' && raw.commit.oid !== '' ? { commitRevision: raw.commit.oid } : {}),
      url: projectGithubDetailWebUrlV1(raw.url),
      ...(truncated ? { truncated: true as const } : {}),
      ...(raw.viewerCanUpdate === true ? { editable: true as const } : {}),
    }));
  }
  return Object.freeze([...rows].sort((left, right) => {
    const leftAt = left.submittedAtMs;
    const rightAt = right.submittedAtMs;
    if (leftAt !== null && rightAt !== null && leftAt !== rightAt) return leftAt - rightAt;
    if (leftAt === null && rightAt !== null) return 1;
    if (leftAt !== null && rightAt === null) return -1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  }));
}

export function decodeGithubReviewDecision(
  value: unknown,
): 'approved' | 'changes-requested' | 'review-required' | null | undefined {
  if (value === null) return null;
  switch (value) {
    case 'APPROVED': return 'approved';
    case 'CHANGES_REQUESTED': return 'changes-requested';
    case 'REVIEW_REQUIRED': return 'review-required';
    default: return undefined;
  }
}

function decodeRequests(connection: unknown): readonly GithubFeedbackRequestV1[] | null {
  if (!isRecord(connection) || !Array.isArray(connection.nodes)) return null;
  const rows: GithubFeedbackRequestV1[] = [];
  for (const raw of connection.nodes) {
    if (!isRecord(raw) || !isRecord(raw.requestedReviewer)) continue;
    const reviewer = raw.requestedReviewer;
    if (reviewer.__typename === 'User') {
      const login = projectGithubDetailLabelV1(reviewer.login);
      if (login !== null) rows.push(Object.freeze({
        kind: 'user', subject: login.value, ...(login.truncated ? { truncated: true as const } : {}),
      }));
      continue;
    }
    if (reviewer.__typename === 'Team') {
      const subject = projectGithubDetailLabelV1(reviewer.name)
        ?? projectGithubDetailLabelV1(reviewer.slug);
      if (subject !== null) rows.push(Object.freeze({
        kind: 'team', subject: subject.value, ...(subject.truncated ? { truncated: true as const } : {}),
      }));
    }
  }
  return Object.freeze(rows);
}

export async function readGithubFeedbackConnection(
  input: GithubFeedbackConnectionInputV1,
  dependencies: GithubFeedbackDependenciesV1,
): Promise<GithubFeedbackConnectionResultV1> {
  function unavailable(failure: TriageSourceFailureV1): GithubFeedbackConnectionResultV1 {
    return Object.freeze({
      kind: 'unavailable' as const,
      failure: failure.requestId !== undefined || dependencies.client.requestId === undefined ? failure
        : Object.freeze({ ...failure, requestId: dependencies.client.requestId }),
    });
  }
  const number = Number(input.number);
  if (
    dependencies.signal.aborted
    || !Number.isSafeInteger(number)
    || number < 1
    || !/^[1-9][0-9]*$/u.test(input.repositoryId)
    || (input.connection === 'threadReplies' && !input.threadId.trim())
  ) {
    return unavailable(INVALID_REQUEST);
  }

  const sharedVariables = {
    owner: input.route.owner,
    name: input.route.name,
    number,
  };
  const threadId = input.connection === 'threadReplies' ? input.threadId : null;
  const request = input.connection === 'all'
    ? {
      query: ALL_FEEDBACK_QUERY,
      variables: {
        ...sharedVariables,
        commentCount: GITHUB_PULL_REQUEST_FEEDBACK_COMMENT_PAGE_SIZE_V1,
        threadCount: GITHUB_FEEDBACK_THREAD_PAGE_SIZE_V1,
        replyCount: GITHUB_FEEDBACK_REPLY_PAGE_SIZE_V1,
        reviewCount: GITHUB_FEEDBACK_REVIEW_PAGE_SIZE_V1,
        requestCount: GITHUB_FEEDBACK_REQUEST_PAGE_SIZE_V1,
      },
    }
    : input.connection === 'comments'
    ? {
      query: input.kindId === 'pull-request' ? COMMENTS_QUERY : ISSUE_COMMENTS_QUERY,
      variables: {
        ...sharedVariables,
        commentCount: input.kindId === 'pull-request'
          ? GITHUB_PULL_REQUEST_FEEDBACK_COMMENT_PAGE_SIZE_V1
          : GITHUB_ISSUE_FEEDBACK_COMMENT_PAGE_SIZE_V1,
        commentCursor: input.cursor,
      },
    }
    : input.connection === 'threads'
      ? {
        query: THREADS_QUERY,
        variables: {
          ...sharedVariables,
          threadCount: GITHUB_FEEDBACK_THREAD_PAGE_SIZE_V1,
          threadCursor: input.cursor,
          replyCount: GITHUB_FEEDBACK_REPLY_PAGE_SIZE_V1,
        },
      }
      : input.connection === 'reviews'
        ? {
          query: REVIEWS_QUERY,
          variables: { ...sharedVariables, reviewCount: GITHUB_FEEDBACK_REVIEW_PAGE_SIZE_V1, reviewCursor: input.cursor },
        }
        : input.connection === 'requests'
          ? {
            query: REQUESTS_QUERY,
            variables: { ...sharedVariables, requestCount: GITHUB_FEEDBACK_REQUEST_PAGE_SIZE_V1, requestCursor: input.cursor },
          }
          : {
            query: THREAD_REPLIES_QUERY,
            variables: {
              threadId,
              replyCount: GITHUB_FEEDBACK_REPLY_PAGE_SIZE_V1,
              replyCursor: input.cursor,
            },
          };

  const answered = await sendGithubGraphqlRequest(request, dependencies);
  if (!answered.ok) return unavailable(answered.failure);

  if (input.connection === 'threadReplies' && threadId !== null) {
    const thread = answered.data.node;
    const owningPullRequest = isRecord(thread) ? thread.pullRequest : null;
    const owningRepository = isRecord(owningPullRequest) ? owningPullRequest.repository : null;
    if (isRecord(owningRepository) && String(owningRepository.databaseId) !== input.repositoryId) {
      return unavailable(GITHUB_ROUTE_BODY_MISMATCH_FAILURE);
    }
    if (
      !isRecord(thread)
      || thread.id !== threadId
      || !isRecord(owningPullRequest)
      || owningPullRequest.number !== number
      || !isRecord(owningRepository)
    ) {
      return unavailable(INVALID_RESPONSE);
    }
    const rows = commentsFrom(thread.comments, thread.diffSide);
    const previousCursor = isRecord(thread.comments)
      ? nullableCursor(thread.comments.pageInfo, 'previous')
      : undefined;
    return rows === null || previousCursor === undefined
      ? unavailable(INVALID_RESPONSE)
      : Object.freeze({
        kind: 'threadReplies' as const,
        threadId,
        rows,
        previousCursor,
      });
  }

  const repository = answered.data.repository;
  if (!isRecord(repository)) return unavailable(INVALID_RESPONSE);
  if (String(repository.databaseId) !== input.repositoryId) return unavailable(GITHUB_ROUTE_BODY_MISMATCH_FAILURE);
  const subject = input.kindId === 'pull-request' ? repository.pullRequest : repository.issue;
  if (!isRecord(subject)) return unavailable(INVALID_RESPONSE);

  if (input.connection === 'all') {
    const commentConnection = subject.comments;
    const commentRows = commentsFrom(commentConnection);
    const commentCursor = isRecord(commentConnection)
      ? nullableCursor(commentConnection.pageInfo, 'previous')
      : undefined;
    const threadConnection = subject.reviewThreads;
    const threadRows = decodeThreads(threadConnection);
    const threadCursor = isRecord(threadConnection)
      ? nullableCursor(threadConnection.pageInfo, 'previous')
      : undefined;
    const reviewConnection = subject.reviews;
    const reviewRows = decodeReviews(reviewConnection);
    const reviewCursor = isRecord(reviewConnection)
      ? nullableCursor(reviewConnection.pageInfo, 'previous')
      : undefined;
    const reviewDecision = decodeGithubReviewDecision(subject.reviewDecision);
    const requestConnection = subject.reviewRequests;
    const requestRows = decodeRequests(requestConnection);
    const requestCursor = isRecord(requestConnection)
      ? nullableCursor(requestConnection.pageInfo, 'next')
      : undefined;
    if (
      commentRows === null || commentCursor === undefined
      || threadRows === null || threadCursor === undefined
      || reviewRows === null || reviewCursor === undefined || reviewDecision === undefined
      || requestRows === null || requestCursor === undefined
    ) {
      return unavailable(INVALID_RESPONSE);
    }
    return Object.freeze({
      kind: 'all' as const,
      comments: Object.freeze({ rows: commentRows, previousCursor: commentCursor }),
      threads: Object.freeze({ rows: threadRows, previousCursor: threadCursor }),
      reviews: Object.freeze({ rows: reviewRows, previousCursor: reviewCursor, reviewDecision }),
      requests: Object.freeze({ rows: requestRows, nextCursor: requestCursor }),
    });
  }
  if (input.connection === 'comments') {
    const connection = subject.comments;
    const rows = commentsFrom(connection, undefined, input.kindId === 'issue');
    const previousCursor = isRecord(connection)
      ? nullableCursor(connection.pageInfo, 'previous')
      : undefined;
    return rows === null || previousCursor === undefined
      ? unavailable(INVALID_RESPONSE)
      : Object.freeze({ kind: 'comments' as const, rows, previousCursor });
  }
  if (input.connection === 'threads') {
    const connection = subject.reviewThreads;
    const rows = decodeThreads(connection);
    const previousCursor = isRecord(connection)
      ? nullableCursor(connection.pageInfo, 'previous')
      : undefined;
    return rows === null || previousCursor === undefined
      ? unavailable(INVALID_RESPONSE)
      : Object.freeze({ kind: 'threads' as const, rows, previousCursor });
  }
  if (input.connection === 'reviews') {
    const connection = subject.reviews;
    const rows = decodeReviews(connection);
    const previousCursor = isRecord(connection)
      ? nullableCursor(connection.pageInfo, 'previous')
      : undefined;
    const reviewDecision = decodeGithubReviewDecision(subject.reviewDecision);
    return rows === null || previousCursor === undefined || reviewDecision === undefined
      ? unavailable(INVALID_RESPONSE)
      : Object.freeze({ kind: 'reviews' as const, rows, previousCursor, reviewDecision });
  }
  if (input.connection === 'requests') {
    const connection = subject.reviewRequests;
    const rows = decodeRequests(connection);
    const nextCursor = isRecord(connection)
      ? nullableCursor(connection.pageInfo, 'next')
      : undefined;
    return rows === null || nextCursor === undefined
      ? unavailable(INVALID_RESPONSE)
      : Object.freeze({ kind: 'requests' as const, rows, nextCursor });
  }

  return unavailable(INVALID_RESPONSE);
}
