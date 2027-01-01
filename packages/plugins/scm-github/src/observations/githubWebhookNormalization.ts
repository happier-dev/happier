import {
  normalizeGithubAutomationEvent,
  GithubPullRequestLifecycleV1Schema,
  GithubPullRequestLifecycleActionV1Schema,
  type GithubPullRequestLifecycleV1,
  type GithubAutomationEventFactsV1,
  type GithubAutomationEventPayloadV1,
  type GithubAutomationEventRefV1,
} from '../githubAutomationEvents.js';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import { readGithubRepositoryRouteFromApiUrl } from '../triage/mapping/entry.js';
import { readGithubEventAssigneeLogin, readGithubEventLabelName, readGithubWorkItemEventMetadata } from './githubWorkItemEventMetadata.js';
import { githubIssueCommentOccurrenceId } from './githubIssueCommentIngress.js';

/** Only an attributable GitHub User is authoritative for Channels input. */
export type GithubActorV1 = GithubPullRequestLifecycleV1['author'];

export type GithubIssueCommentWebhookObservationV1 = Readonly<{
  occurrenceKey: string;
  repositoryId: string;
  repositoryNameWithOwner: string;
  installationId: string | null;
  endpointKind: 'issue' | 'pullRequest';
  audience: 'shared';
  issueNumber: number;
  issueId: string;
  issueTitle?: string;
  commentId: string;
  body: string;
  addressingEvidence: 'none';
  createdAtMs: number;
  updatedAtMs: number;
  action: 'created' | 'edited';
  isUnsupportedEdit: boolean;
  /** The person who wrote the comment changed it. Nobody else's change counts as something that person said. */
  isAuthorEdit: boolean;
  /** Somebody other than the author changed the comment, so its text isn't what the author said. */
  isForeignEdit: boolean;
  actor: GithubActorV1;
}>;

export type GithubAutomationWebhookObservationV1 = Readonly<{
  eventRef: GithubAutomationEventRefV1;
  sourceInstanceId: string;
  occurrenceId: string;
  occurredAtMs: number;
  payload: GithubAutomationEventPayloadV1;
}>;

export type GithubNormalizedWebhookDeliveryV1 = Readonly<{
  providerDeliveryId: string;
  eventType: string;
  comment: GithubIssueCommentWebhookObservationV1 | null;
  automationEvent: GithubAutomationWebhookObservationV1 | null;
  /** All semantic projections of the delivery, including the retained legacy refs. */
  automationEvents: readonly GithubAutomationWebhookObservationV1[];
  deploymentRun?: GithubDeploymentWebhookRunV1;
}>;

/** A signed delivery is a wake, never authority that a review resolved. */
export type GithubDeploymentWebhookRunV1 = Readonly<{
  repositoryId: string;
  repositoryNameWithOwner: string;
  runId: string;
}>;

export type GithubWebhookJsonParser = (rawBody: Uint8Array) => unknown;

export class GithubWebhookPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GithubWebhookPayloadError';
  }
}

type JsonObject = Readonly<Record<string, unknown>>;

function defaultParseJson(rawBody: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(rawBody)) as unknown;
}

function readObject(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GithubWebhookPayloadError(`GitHub webhook payload field '${field}' must be an object`);
  }
  return value as JsonObject;
}

function readString(object: JsonObject, field: string, allowEmpty = false): string {
  const value = object[field];
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
    throw new GithubWebhookPayloadError(`GitHub webhook payload field '${field}' must be a string`);
  }
  return value;
}

function readPositiveInteger(object: JsonObject, field: string): number {
  const value = object[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new GithubWebhookPayloadError(`GitHub webhook payload field '${field}' must be a positive safe integer`);
  }
  return value;
}

function readTimestamp(object: JsonObject, field: string): number {
  const timestamp = Date.parse(readString(object, field));
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new GithubWebhookPayloadError(`GitHub webhook payload field '${field}' must be an ISO timestamp`);
  }
  return timestamp;
}

function readActor(value: unknown, field: string): GithubActorV1 {
  const actor = readObject(value, field);
  const id = String(readPositiveInteger(actor, 'id'));
  const login = readString(actor, 'login');
  const actorType = actor.type;
  return Object.freeze({
    id,
    login,
    // GitHub documents `ghost` as an unresolved placeholder and warns that a
    // webhook sender is not causal authority. Unknown account types must stay
    // non-authoritative so no consumer can recover a false human claim later.
    kind: actorType === 'User' && login.toLowerCase() !== 'ghost'
      ? 'human'
      : actorType === 'Bot'
        ? 'bot'
        : 'unsupported',
  });
}

function readRepository(
  value: unknown,
  nameField: 'full_name' | 'name' = 'full_name',
): Readonly<{ id: string; nameWithOwner: string }> {
  const repository = readObject(value, 'repository');
  return Object.freeze({
    id: String(readPositiveInteger(repository, 'id')),
    nameWithOwner: readString(repository, nameField),
  });
}

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeIssueComment(payload: JsonObject): GithubIssueCommentWebhookObservationV1 | null {
  const action = payload.action;
  if (action !== 'created' && action !== 'edited') return null;
  const repository = readRepository(payload.repository);
  const issue = readObject(payload.issue, 'issue');
  const comment = readObject(payload.comment, 'comment');
  const commentId = String(readPositiveInteger(comment, 'id'));
  const createdAtMs = readTimestamp(comment, 'created_at');
  const updatedAtMs = readTimestamp(comment, 'updated_at');
  const actor = readActor(comment.user, 'comment.user');
  const editedByAuthor = isObject(payload.sender) && String(payload.sender.id) === actor.id;
  return Object.freeze({
    occurrenceKey: githubIssueCommentOccurrenceId(repository.id, commentId),
    repositoryId: repository.id,
    repositoryNameWithOwner: repository.nameWithOwner,
    installationId: isObject(payload.installation) ? String(readPositiveInteger(payload.installation, 'id')) : null,
    endpointKind: isObject(issue.pull_request) ? 'pullRequest' : 'issue',
    audience: 'shared',
    issueNumber: readPositiveInteger(issue, 'number'),
    issueId: String(readPositiveInteger(issue, 'id')),
    ...(typeof issue.title === 'string' && issue.title.trim() ? { issueTitle: issue.title.trim() } : {}),
    commentId,
    body: readString(comment, 'body', true),
    // The signed payload authenticates delivery, not rendered @name text as
    // addressing evidence; GitHub exposes no structured comment reply/mention.
    addressingEvidence: 'none',
    createdAtMs,
    updatedAtMs,
    action,
    isUnsupportedEdit: action === 'edited' || createdAtMs !== updatedAtMs,
    // Bots rewrite one status comment again and again: each of their comments counts once.
    isAuthorEdit: action === 'edited' && actor.kind === 'human' && editedByAuthor,
    isForeignEdit: action === 'edited' && !editedByAuthor,
    actor,
  });
}

function eventRepository(repository: Readonly<{ id: string; nameWithOwner: string }>) {
  return Object.freeze({
    repositoryId: repository.id,
    nameWithOwner: repository.nameWithOwner,
  });
}

function readPullRequestAuthorAssociation(value: unknown): GithubPullRequestLifecycleV1['authorAssociation'] {
  switch (value) {
    case 'OWNER':
    case 'MEMBER':
    case 'COLLABORATOR': return 'internal';
    case 'CONTRIBUTOR':
    case 'FIRST_TIMER':
    case 'FIRST_TIME_CONTRIBUTOR':
    case 'NONE': return 'external';
    default: return 'unknown';
  }
}

/** Events omit webhook repository names and PR users; their source supplies those facts. */
export function normalizeGithubPullRequestLifecycle(
  value: unknown,
  action: unknown,
  repositoryEventContext?: Readonly<{
    repository: Readonly<{ repositoryId: string; nameWithOwner: string }>;
    actor: unknown;
  }>,
): GithubPullRequestLifecycleV1 | null {
  const lifecycleAction = action === 'ready_for_review' || action === 'converted_to_draft' ? 'synchronize' : action;
  const parsedAction = GithubPullRequestLifecycleActionV1Schema.safeParse(lifecycleAction);
  if (!parsedAction.success) return null;
  const pullRequest = readObject(value, 'pull_request');
  const head = readObject(pullRequest.head, 'pull_request.head');
  const base = readObject(pullRequest.base, 'pull_request.base');
  const identity = (value: unknown) => {
    const repository = readObject(value, 'repository');
    let nameWithOwner: string;
    if (repositoryEventContext !== undefined && repository.full_name === undefined) {
      const id = String(readPositiveInteger(repository, 'id'));
      if (id === repositoryEventContext.repository.repositoryId) {
        nameWithOwner = repositoryEventContext.repository.nameWithOwner;
      } else {
        const route = readGithubRepositoryRouteFromApiUrl(repository.url);
        if (route === null) throw new GithubWebhookPayloadError('GitHub repository Event lacks its repository API URL');
        nameWithOwner = `${route.owner}/${route.name}`;
      }
    } else {
      nameWithOwner = readRepository(repository).nameWithOwner;
    }
    return normalizeScmHostingRepositoryIdentity({
      kind: 'github', deployment: 'https://github.com', repository: nameWithOwner,
    });
  };
  const merged = pullRequest.merged === true && (parsedAction.data === 'closed' || parsedAction.data === 'merged');
  return GithubPullRequestLifecycleV1Schema.parse({
    id: String(readPositiveInteger(pullRequest, 'id')),
    number: readPositiveInteger(pullRequest, 'number'),
    action: merged ? 'merged' : parsedAction.data,
    ...(merged && typeof pullRequest.merge_commit_sha === 'string' ? { mergeCommitSha: pullRequest.merge_commit_sha } : {}),
    headSha: readString(head, 'sha'),
    headRef: readString(head, 'ref'),
    baseRef: readString(base, 'ref'),
    ...(base.sha === undefined ? {} : { baseSha: readString(base, 'sha') }),
    ...(typeof pullRequest.draft === 'boolean' ? { draft: pullRequest.draft } : {}),
    ...(typeof pullRequest.title === 'string' && pullRequest.title.trim() ? { title: pullRequest.title } : {}),
    ...readGithubWorkItemEventMetadata(pullRequest),
    baseRepository: identity(base.repo),
    baseRepositoryId: String(readPositiveInteger(readObject(base.repo, 'base.repo'), 'id')),
    headRepository: head.repo === null ? null : identity(head.repo),
    author: readActor(pullRequest.user === undefined && repositoryEventContext !== undefined
      ? repositoryEventContext.actor : pullRequest.user, 'pull_request.user'),
    authorAssociation: readPullRequestAuthorAssociation(pullRequest.author_association),
  });
}

const PULL_REQUEST_HEAD_OCCURRENCE_PREFIX = 'github:pull-request-head:';

/** Both transports identify a change by the PR and the two commits it moved between. */
export function githubPullRequestHeadOccurrenceId(
  repositoryId: string,
  pullRequest: Pick<GithubPullRequestLifecycleV1, 'id' | 'headSha'>,
  previousHeadSha: string,
): string {
  return PULL_REQUEST_HEAD_OCCURRENCE_PREFIX + computeCanonicalDomainSeparatedDigest('happier.github.pull-request-head.v1', [
    repositoryId, pullRequest.id, previousHeadSha.toLowerCase(), pullRequest.headSha.toLowerCase(),
  ]);
}

export function isGithubPullRequestHeadOccurrenceId(occurrenceId: string): boolean {
  return occurrenceId.startsWith(PULL_REQUEST_HEAD_OCCURRENCE_PREFIX);
}

function createAutomationWebhookObservation(params: Readonly<{
  repository: Readonly<{ id: string; nameWithOwner: string }>;
  providerDeliveryId: string;
  occurrenceId?: string;
  occurredAtMs: number;
  facts: GithubAutomationEventFactsV1;
}>): GithubAutomationWebhookObservationV1 {
  const normalized = normalizeGithubAutomationEvent(params.facts);
  return Object.freeze({
    eventRef: normalized.eventRef,
    sourceInstanceId: `github:repository:${params.repository.id}`,
    occurrenceId: params.occurrenceId ?? `github:repository:${params.repository.id}:delivery:${params.providerDeliveryId}`,
    occurredAtMs: params.occurredAtMs,
    payload: normalized.payload,
  });
}

function normalizeAutomationEvent(
  payload: JsonObject,
  eventType: string,
  providerDeliveryId: string,
  receivedAtMs: number,
): GithubAutomationWebhookObservationV1 | null {
  if (eventType !== 'push' && eventType !== 'issues' && eventType !== 'pull_request') return null;
  const repository = readRepository(payload.repository);
  const repositoryPayload = eventRepository(repository);
  if (eventType === 'push') {
    // Unlike issue and pull-request resources, a push webhook has no provider
    // event timestamp. `head_commit.timestamp` is commit authorship time and
    // may be arbitrarily older than the push (or null for ref deletion), so it
    // must not drive Event freshness. The authenticated host receipt is the
    // only transport-owned occurrence clock available for this delivery.
    const occurredAtMs = receivedAtMs;
    const facts = Object.freeze({
      kind: 'push',
      repository: repositoryPayload,
      ref: readString(payload, 'ref'),
      before: readString(payload, 'before'),
      after: readString(payload, 'after'),
    }) satisfies GithubAutomationEventFactsV1;
    return createAutomationWebhookObservation({
      repository,
      providerDeliveryId,
      occurredAtMs,
      facts,
    });
  }
  if (eventType === 'issues') {
    if (payload.action !== 'opened' && payload.action !== 'labeled' && payload.action !== 'assigned') return null;
    const rawIssue = readObject(payload.issue, 'issue');
    const issue = Object.freeze({
      id: String(readPositiveInteger(rawIssue, 'id')),
      number: readPositiveInteger(rawIssue, 'number'),
      title: readString(rawIssue, 'title', true),
      ...readGithubWorkItemEventMetadata(rawIssue),
    });
    const occurredAtMs = readTimestamp(rawIssue, payload.action === 'opened' ? 'created_at' : 'updated_at');
    let facts: GithubAutomationEventFactsV1;
    if (payload.action === 'assigned') {
      const assigneeLogin = readGithubEventAssigneeLogin(payload.assignee);
      if (assigneeLogin === undefined) return null;
      facts = { kind: 'issueAssigned', repository: repositoryPayload, issue, assigneeLogin };
    } else facts = payload.action === 'opened'
      ? { kind: 'issueOpened', repository: repositoryPayload, issue }
      : { kind: 'issueLabeled', repository: repositoryPayload, issue, label: readGithubEventLabelName(payload.label) };
    return createAutomationWebhookObservation({
      repository,
      providerDeliveryId,
      occurredAtMs,
      facts,
    });
  }
  if (payload.action !== 'opened' && payload.action !== 'closed') return null;
  const pullRequest = readObject(payload.pull_request, 'pull_request');
  if (payload.action === 'closed' && pullRequest.merged !== true) return null;
  const occurredAtMs = payload.action === 'opened'
    ? readTimestamp(pullRequest, 'created_at')
    : readTimestamp(pullRequest, 'merged_at');
  const opened = payload.action === 'opened' ? normalizeGithubPullRequestLifecycle(pullRequest, payload.action) : null;
  const facts: GithubAutomationEventFactsV1 = opened
    ? Object.freeze({ kind: 'pullRequestOpened', repository: repositoryPayload, pullRequest: opened })
    : Object.freeze({
        kind: 'pullRequestMerged',
        repository: repositoryPayload,
        pullRequest: Object.freeze({
          id: String(readPositiveInteger(pullRequest, 'id')),
          number: readPositiveInteger(pullRequest, 'number'),
          ...readGithubWorkItemEventMetadata(pullRequest),
          mergeCommitSha: readString(pullRequest, 'merge_commit_sha'),
        }),
      });
  return createAutomationWebhookObservation({
    repository,
    providerDeliveryId,
    occurredAtMs,
    facts,
  });
}

/** GitHub authenticates only the body. Project only shapes this contribution consumes. */
function readSignedEventType(payload: JsonObject): string {
  if (typeof payload.ref === 'string' && typeof payload.before === 'string' && typeof payload.after === 'string') return 'push';
  if ('issue' in payload && 'comment' in payload) return 'issue_comment';
  if ('pull_request' in payload && !('review' in payload || 'comment' in payload || 'thread' in payload)) return 'pull_request';
  if ('issue' in payload) return 'issues';
  if ('workflow_run' in payload) {
    if (payload.action === 'approved' || payload.action === 'rejected' || 'since' in payload) return 'deployment_review';
    return 'workflow_run';
  }
  return 'unhandled';
}

/**
 * This is the single raw-body parser used by the provider webhook Action. The
 * generic webhook owner has already authenticated, bounded, and durably
 * committed the bytes; this function deliberately does not verify signatures,
 * resolve an endpoint, or create another delivery record.
 *
 * `consumesIssueComments` declares whether the calling route consumes the
 * normalized issue-comment projection. The default (`true`) keeps the strict
 * deep parse; a route with no issue-comment consumer passes `false` so the
 * dormant parser is bypassed entirely — an otherwise-unconsumable comment
 * body can never dead-letter a delivery that would settle as ignored.
 */
export function normalizeGithubWebhookDelivery(input: Readonly<{
  rawBody: Uint8Array;
  /** Ingress metadata only. The event type is projected from the signed body. */
  eventType?: string;
  providerDeliveryId: string;
  receivedAtMs: number;
  consumesIssueComments?: boolean;
  parseJson?: GithubWebhookJsonParser;
}>): GithubNormalizedWebhookDeliveryV1 {
  if (!input.providerDeliveryId) {
    throw new GithubWebhookPayloadError('GitHub webhook delivery is missing verified event identity');
  }
  let parsed: unknown;
  try {
    parsed = (input.parseJson ?? defaultParseJson)(input.rawBody);
  } catch (error) {
    throw new GithubWebhookPayloadError(
      error instanceof Error ? `GitHub webhook JSON was invalid: ${error.message}` : 'GitHub webhook JSON was invalid',
    );
  }
  const payload = readObject(parsed, 'payload');
  const eventType = readSignedEventType(payload);
  const automationEvent = normalizeAutomationEvent(payload, eventType, input.providerDeliveryId, input.receivedAtMs);
  const automationEvents = automationEvent === null ? [] : [automationEvent];
  if (eventType === 'pull_request') {
    const pullRequest = normalizeGithubPullRequestLifecycle(payload.pull_request, payload.action);
    if (pullRequest !== null) {
      const rawPullRequest = readObject(payload.pull_request, 'pull_request');
      const repository = readRepository(payload.repository);
      const timestampField = pullRequest.action === 'opened' ? 'created_at'
        : pullRequest.action === 'merged' ? 'merged_at'
          : pullRequest.action === 'closed' ? 'closed_at' : 'updated_at';
      const occurredAtMs = readTimestamp(rawPullRequest, timestampField);
      automationEvents.push(createAutomationWebhookObservation({ repository, providerDeliveryId: input.providerDeliveryId,
        ...(payload.action === 'synchronize' && typeof payload.before === 'string'
          && /^[a-f0-9]{40}$/i.test(payload.before)
          ? { occurrenceId: githubPullRequestHeadOccurrenceId(repository.id, pullRequest, payload.before) } : {}),
        occurredAtMs,
        facts: { kind: 'pullRequestLifecycle', repository: eventRepository(repository), pullRequest },
      }));
    }
  }
  let deploymentRun: GithubDeploymentWebhookRunV1 | undefined;
  if ((eventType === 'deployment_review' && ['requested', 'approved', 'rejected'].includes(String(payload.action)))
    || (eventType === 'workflow_run' && ['requested', 'in_progress', 'completed'].includes(String(payload.action)))) {
    // GitHub's deployment_review contract explicitly permits a null run.
    if (payload.workflow_run !== null) {
      const repository = readRepository(payload.repository);
      const run = readObject(payload.workflow_run, 'workflow_run');
      deploymentRun = Object.freeze({ repositoryId: repository.id, repositoryNameWithOwner: repository.nameWithOwner,
        runId: String(readPositiveInteger(run, 'id')) });
    }
  }
  return Object.freeze({
    providerDeliveryId: input.providerDeliveryId,
    eventType,
    ...(deploymentRun === undefined ? {} : { deploymentRun }),
    comment: eventType === 'issue_comment' && input.consumesIssueComments !== false
      ? normalizeIssueComment(payload)
      : null,
    automationEvent,
    automationEvents: Object.freeze(automationEvents),
  });
}
