import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

import { decodeGithubJsonResponse, type GithubApiResponseV1 } from '../../observations/githubApiClient.js';
import { classifyGithubRefusedWrite, classifyGithubTransportFailure } from '../../observations/githubResponseFailure.js';
import { isGithubSuccessStatus } from '../errors.js';
import type { GithubGetDependenciesV1 } from '../get.js';
import { readGithubRepositoryIdFromCollisionScope } from '../identity.js';
import type { GithubRepositoryRouteV1 } from '../locator.js';
import { toTriageFailure } from '../mapping/protocol.js';
import { readGithubIssueCommentPublicationRecords } from '../reviews.js';
import type { GithubTriageEntryLocalRefV1 } from '../types.js';

import type {
  GithubCheckCommentInputV1,
  GithubCheckCommentResultV1,
  GithubCommentCreateResultV1,
  GithubCommentDeleteResultV1,
  GithubCommentDeleteTargetKindV1,
  GithubCommentEditResultV1,
  GithubCommentEditTargetKindV1,
} from './contracts.js';
import { sendGithubGraphqlRequest } from './graphql.js';
import { decodeGithubNodeEntry, githubNodeEntryMatches } from './nodeEntry.js';
import { admitGithubPublicationHead, type GithubPublicationTarget } from './publicationHead.js';

/**
 * A person's own conversation writes: posting a new comment and editing an
 * existing comment body. Each is one identity read, then GitHub's own mutation.
 *
 * Editing one existing comment body: one identity read, then GitHub's own update.
 *
 * The read proves the global node id is the named kind and hangs on the admitted
 * entry; it decides nothing about permission, which stays GitHub's. The update's
 * payload is the comment as GitHub now holds it, so no confirming read follows.
 * A response lost after dispatch is `uncertain` and never re-sent: the edit may
 * already be on GitHub.
 */

const COMMENT_ABSENT_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unknown',
  code: 'github_comment_absent',
});

const PICTURE_ADDRESS_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_picture_address_invalid',
});

const COMMENT_NOT_ON_ENTRY_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_comment_not_on_entry',
});

const KINDS: Readonly<
  Record<
    GithubCommentEditTargetKindV1,
    Readonly<{
      typename: string;
      mutation: string;
      payloadField: string;
    }>
  >
> = Object.freeze({
  'issue-comment': {
    typename: 'IssueComment',
    mutation: `mutation GithubEditIssueComment($id: ID!, $body: String!) {
  updateIssueComment(input: { id: $id, body: $body }) { issueComment { id body } }
}`,
    payloadField: 'updateIssueComment',
  },
  'review-comment': {
    typename: 'PullRequestReviewComment',
    mutation: `mutation GithubEditReviewComment($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) {
    pullRequestReviewComment { id body }
  }
}`,
    payloadField: 'updatePullRequestReviewComment',
  },
  review: {
    typename: 'PullRequestReview',
    mutation: `mutation GithubEditReview($id: ID!, $body: String!) {
  updatePullRequestReview(input: { pullRequestReviewId: $id, body: $body }) {
    pullRequestReview { id body }
  }
}`,
    payloadField: 'updatePullRequestReview',
  },
});

const COMMENT_ENTRY_QUERY = `query GithubEditableComment($id: ID!, $includeBody: Boolean! = false) {
  node(id: $id) {
    __typename
    ... on IssueComment { id body @include(if: $includeBody) viewerDidAuthor viewerCanDelete issue { number } pullRequest { number } repository { databaseId name owner { login } } }
    ... on PullRequestReviewComment { id viewerDidAuthor viewerCanDelete pullRequest { number } repository { databaseId name owner { login } } }
    ... on PullRequestReview { id pullRequest { number } repository { databaseId name owner { login } } }
  }
}`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failed(failure: TriageSourceFailureV1): Readonly<{ kind: 'failed'; failure: TriageSourceFailureV1 }> {
  return Object.freeze({ kind: 'failed' as const, failure });
}

type CommentAddress<Kind extends GithubCommentEditTargetKindV1 = GithubCommentEditTargetKindV1> = Readonly<{
  localRef: GithubTriageEntryLocalRefV1;
  route: GithubRepositoryRouteV1;
  target: Readonly<{ kind: Kind; id: string }>;
}>;

async function readCommentOnEntry(input: CommentAddress, dependencies: GithubGetDependenciesV1, includeBody?: true) {
  const kind = KINDS[input.target.kind];
  const read = await sendGithubGraphqlRequest(
    { query: COMMENT_ENTRY_QUERY, variables: { id: input.target.id, ...(includeBody && { includeBody }) } },
    dependencies,
  );
  if (!read.ok) return read.failure.code === 'github_not_found'
    ? { kind: 'absent' as const, failure: read.failure }
    : failed(read.failure);
  const node = read.data.node;
  if (node === null) return { kind: 'absent' as const };
  if (!isRecord(node) || node.__typename !== kind.typename || node.id !== input.target.id)
    return failed(COMMENT_ABSENT_FAILURE);
  // A PR discussion comment is an IssueComment too. GitHub exposes its pullRequest
  // separately from the issue that backs the conversation.
  const parent = input.localRef.kindId === 'pull-request' ? node.pullRequest
    : node.pullRequest === null ? node.issue : null;
  const entry = decodeGithubNodeEntry(parent, node.repository);
  if (
    entry === null ||
    !githubNodeEntryMatches(entry, input.localRef, input.route, { allowRepositoryRename: true })
  ) {
    return failed(COMMENT_NOT_ON_ENTRY_FAILURE);
  }
  return { kind: 'found' as const, node };
}

export async function editGithubComment(
  input: CommentAddress & Readonly<{ body: string }>,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubCommentEditResultV1> {
  const read = await readCommentOnEntry(input, dependencies);
  if (read.kind === 'failed') return read;
  if (read.kind === 'absent') return failed(read.failure ?? COMMENT_ABSENT_FAILURE);
  return updateGithubComment(input.target, input.body, dependencies);
}

async function updateGithubComment(
  target: CommentAddress['target'],
  body: string,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubCommentEditResultV1> {
  const kind = KINDS[target.kind];
  const written = await sendGithubGraphqlRequest(
    {
      query: kind.mutation,
      variables: { id: target.id, body },
    },
    dependencies,
  );
  if (!written.ok) {
    return written.mayHaveChanged
      ? Object.freeze({ kind: 'uncertain' as const, failure: written.failure })
      : failed(written.failure);
  }
  const payload = written.data[kind.payloadField];
  const comment = isRecord(payload)
    ? Object.values(payload).find(isRecord)
    : undefined;
  if (comment === undefined || comment.id !== target.id || typeof comment.body !== 'string') {
    return Object.freeze({ kind: 'uncertain' as const });
  }
  return Object.freeze({
    kind: 'applied' as const,
    effect: 'changed' as const,
    comment: Object.freeze({ id: comment.id, body: comment.body }),
  });
}

/** Shared projection of the native viewer's ownership and delete permission. */
export function canDeleteGithubComment(node: Readonly<Record<string, unknown>>): boolean {
  return node.viewerDidAuthor === true && node.viewerCanDelete === true;
}

export async function deleteGithubComment(
  input: CommentAddress<GithubCommentDeleteTargetKindV1>,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubCommentDeleteResultV1> {
  const read = await readCommentOnEntry(input, dependencies);
  if (read.kind === 'failed') return read;
  if (read.kind === 'absent') return { kind: 'applied', effect: 'alreadySatisfied' };
  if (!canDeleteGithubComment(read.node)) return failed({ class: 'permission', code: 'github_forbidden' });

  const mutation = input.target.kind === 'issue-comment' ? 'deleteIssueComment' : 'deletePullRequestReviewComment';
  const written = await sendGithubGraphqlRequest({
    query: `mutation GithubDeleteComment($id: ID!) { ${mutation}(input: { id: $id }) { clientMutationId } }`,
    variables: { id: input.target.id },
  }, dependencies);
  if (!written.ok) {
    if (written.failure.code === 'github_not_found') return { kind: 'applied', effect: 'alreadySatisfied' };
    return written.mayHaveChanged
      ? { kind: 'uncertain', failure: written.failure }
      : failed(written.failure);
  }
  return isRecord(written.data[mutation]) ? { kind: 'applied', effect: 'changed' } : { kind: 'uncertain' };
}

const SUBJECT_ABSENT_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_comment_subject_not_on_entry',
});

const COMMENT_SUBJECT_QUERY = `query GithubCommentSubject($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    databaseId name owner { login }
    issueOrPullRequest(number: $number) {
      __typename ... on Issue { id number } ... on PullRequest { id number }
    }
  }
}`;

const ADD_COMMENT_MUTATION = `mutation GithubAddComment($subjectId: ID!, $body: String!) {
  addComment(input: { subjectId: $subjectId, body: $body }) {
    commentEdge { node { id body createdAt url author { login } viewerDidAuthor viewerCanDelete } }
  }
}`;

/**
 * Posts one conversation comment on the admitted entry.
 *
 * The read pins the path's repository to the admitted numeric id and the number
 * to the admitted kind, because a renamed or reused repository path would
 * otherwise post into someone else's conversation. No marker is written and no
 * reconciliation read follows: a lost response is `uncertain` and the person
 * reopens the conversation rather than posting twice.
 */
export async function createGithubComment(
  input: Readonly<{
    localRef: GithubTriageEntryLocalRefV1;
    route: GithubRepositoryRouteV1;
    body: string;
  }>,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubCommentCreateResultV1> {
  const read = await sendGithubGraphqlRequest({
    query: COMMENT_SUBJECT_QUERY,
    variables: { owner: input.route.owner, name: input.route.name, number: Number(input.localRef.entryId) },
  }, dependencies);
  if (!read.ok) return failed(read.failure);
  const repository = read.data.repository;
  const subject = isRecord(repository) ? repository.issueOrPullRequest : null;
  const expectedType = input.localRef.kindId === 'issue' ? 'Issue' : 'PullRequest';
  const entry = decodeGithubNodeEntry(subject, repository);
  if (
    !isRecord(subject) || subject.__typename !== expectedType || typeof subject.id !== 'string'
    || entry === null || !githubNodeEntryMatches(entry, input.localRef, input.route)
  ) {
    return failed(SUBJECT_ABSENT_FAILURE);
  }

  return addGithubComment(subject.id, input.body, dependencies);
}

async function addGithubComment(subjectId: string, body: string,
  dependencies: GithubGetDependenciesV1): Promise<GithubCommentCreateResultV1> {
  const written = await sendGithubGraphqlRequest(
    { query: ADD_COMMENT_MUTATION, variables: { subjectId, body } },
    dependencies,
  );
  if (!written.ok) {
    return written.mayHaveChanged
      ? Object.freeze({ kind: 'uncertain' as const, failure: written.failure })
      : failed(written.failure);
  }
  const added = written.data.addComment;
  const edge = isRecord(added) ? added.commentEdge : null;
  const node = isRecord(edge) ? edge.node : null;
  if (!isRecord(node) || typeof node.id !== 'string' || typeof node.body !== 'string') {
    return Object.freeze({ kind: 'uncertain' as const });
  }
  const createdAtMs = typeof node.createdAt === 'string' ? Date.parse(node.createdAt) : Number.NaN;
  const author = isRecord(node.author) && typeof node.author.login === 'string' && node.author.login !== ''
    ? node.author.login
    : null;
  return Object.freeze({
    kind: 'applied' as const,
    effect: 'changed' as const,
    comment: Object.freeze({
      id: node.id,
      body: node.body,
      ...(author === null ? {} : { author }),
      ...(Number.isFinite(createdAtMs) ? { createdAtMs } : {}),
      ...(typeof node.url === 'string' && node.url !== '' ? { url: node.url } : {}),
      ...(canDeleteGithubComment(node) ? { deletable: true as const } : {}),
    }),
  });
}

type CheckCommentInput = GithubPublicationTarget & Pick<GithubCheckCommentInputV1, 'body' | 'mark' | 'commentId' | 'mode' | 'pictures'>;
type CheckPictureUpload = (picture: Readonly<{ repositoryId: string; name: string; contentType: string; bytes: Uint8Array }>) =>
  Promise<GithubApiResponseV1>;

async function readCheckComment(input: CheckCommentInput, marker: string, dependencies: GithubGetDependenciesV1) {
  const read = (id: string) => readCommentOnEntry({ ...input, target: { kind: 'issue-comment', id } }, dependencies, true);
  if (input.commentId !== undefined) {
    const known = await read(input.commentId);
    if (known.kind === 'failed') return known;
    if (known.kind === 'found') {
      if (known.node.viewerDidAuthor !== true) return failed({ class: 'permission', code: 'github_forbidden' });
      if (typeof known.node.body !== 'string' || !known.node.body.endsWith(marker)) {
        return failed({ class: 'unsupportedContract', code: 'github_comment_publication_mark_mismatch' });
      }
      return { kind: 'found' as const, id: input.commentId, body: known.node.body };
    }
  }

  // A previous create may have reached GitHub without returning its new id.
  const listed = await readGithubIssueCommentPublicationRecords({
    route: input.route, number: input.localRef.entryId,
    repositoryId: readGithubRepositoryIdFromCollisionScope(input.localRef.collisionScope),
    find: async (comment) => {
      if (!comment.body.endsWith(marker)) return undefined;
      if (comment.nodeId === null) return failed(COMMENT_ABSENT_FAILURE);
      const candidate = await read(comment.nodeId);
      if (candidate.kind === 'failed') return candidate;
      if (candidate.kind !== 'found' || candidate.node.viewerDidAuthor !== true
        || typeof candidate.node.body !== 'string' || !candidate.node.body.endsWith(marker)) return undefined;
      return { kind: 'found' as const, id: comment.nodeId, body: candidate.node.body };
    },
  }, dependencies);
  if (listed.failure !== null) return failed(toTriageFailure(listed.failure));
  return listed.match ?? { kind: 'absent' as const };
}

/** Starts the pictures of a check comment, including comments published before the picture set was recorded. */
const CHECK_PICTURES = '\n\n<!-- happier-check-pictures -->';

/** Pictures decorate the comment: at the first refusal it stands with those GitHub already took. */
async function uploadCheckPictures(pictures: NonNullable<CheckCommentInput['pictures']>, repositoryId: string,
  upload: CheckPictureUpload, dependencies: GithubGetDependenciesV1) {
  const shown: string[] = [];
  let failure: TriageSourceFailureV1 | undefined;
  for (const [index, { title, jpegBase64 }] of pictures.entries()) {
    dependencies.signal.throwIfAborted();
    try {
      const response = await upload({ repositoryId, name: `test-${index + 1}.jpg`, contentType: 'image/jpeg',
        bytes: Buffer.from(jpegBase64, 'base64') });
      if (!isGithubSuccessStatus(response.status)) {
        failure = toTriageFailure(classifyGithubRefusedWrite(response, dependencies.now()));
        break;
      }
      const answer = decodeGithubJsonResponse(response);
      const address = isRecord(answer) && typeof answer.url === 'string' ? new URL(answer.url) : undefined;
      if (address?.protocol !== 'https:') {
        failure = PICTURE_ADDRESS_FAILURE;
        break;
      }
      shown.push(`${title}\n\n![${title}](<${address.href}>)`);
    } catch (error) {
      failure = toTriageFailure(classifyGithubTransportFailure(error));
      break;
    }
  }
  return { failure, markdown: shown.length > 0 ? `\n${shown.join('\n\n')}` : '' };
}

export async function publishGithubCheckComment(input: CheckCommentInput,
  dependencies: GithubGetDependenciesV1, upload: CheckPictureUpload): Promise<GithubCheckCommentResultV1> {
  // Hex keeps arbitrary caller marks inside the HTML comment delimiter.
  const marker = `<!-- happier-check:${Buffer.from(input.mark, 'utf8').toString('hex')} -->`;
  const text = `\n\n${marker}`;
  const existing = await readCheckComment(input, marker, dependencies);
  let head = await admitGithubPublicationHead(input, dependencies);
  if (head.kind !== 'admitted') return head;
  if (existing.kind === 'failed') return existing;
  if (existing.kind === 'absent' && input.mode === 'update_only') return { kind: 'absent' };

  const pictureSet = input.pictures?.length
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(
      JSON.stringify(input.pictures.map(({ title, jpegBase64 }) => [title, jpegBase64]))))), byte => byte.toString(16).padStart(2, '0')).join('')
    : undefined;
  const pictureHeader = pictureSet === undefined ? undefined
    : `${CHECK_PICTURES}\n<!-- happier-check-picture-set:${pictureSet} -->`;
  if (existing.kind === 'found') {
    const sameTextWithoutPictures = pictureHeader === undefined && existing.body === input.body + text;
    const sameTextWithPictures = input.pictures === undefined
      ? existing.body.startsWith(input.body + CHECK_PICTURES + '\n')
      : pictureHeader !== undefined && existing.body.startsWith(input.body + pictureHeader + '\n');
    if (sameTextWithoutPictures || sameTextWithPictures) {
      return { kind: 'applied', effect: 'alreadySatisfied', commentId: existing.id };
    }
  }

  const repositoryId = readGithubRepositoryIdFromCollisionScope(input.localRef.collisionScope);
  const pictures = repositoryId !== null && input.pictures?.length
    ? await uploadCheckPictures(input.pictures, repositoryId, upload, dependencies) : undefined;
  if (pictures) {
    // The head can move while GitHub takes the pictures.
    head = await admitGithubPublicationHead(input, dependencies);
    if (head.kind !== 'admitted') return head;
  }
  // Keep the requested set even after a partial upload so an exact repeat can reuse the comment.
  const body = pictures ? `${input.body}${pictureHeader}${pictures.markdown}${text}` : input.body + text;
  dependencies.signal.throwIfAborted();
  const targetId = head.facts.nodeId;
  const result = existing.kind === 'found'
    ? await updateGithubComment({ kind: 'issue-comment', id: existing.id }, body, dependencies)
    : targetId === null ? failed(SUBJECT_ABSENT_FAILURE) : await addGithubComment(targetId, body, dependencies);
  if (result.kind !== 'applied') return result;
  return { kind: 'applied', effect: result.effect, commentId: result.comment.id,
    ...(pictures?.failure ? { pictureFailure: pictures.failure } : {}) };
}
