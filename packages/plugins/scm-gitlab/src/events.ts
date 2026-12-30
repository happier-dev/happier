import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, ScmHostingPullRequestLifecycleV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import { TriageEntryRefV1Schema, TriagePullRequestReviewTargetV1Schema } from '@happier-dev/triage-protocol/v1';
import { GITLAB_PLUGIN_ID, GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID } from './triage/contribution.js';
import { normalizeGitlabConfiguredBaseUrl } from './triage/origin.js';
import { buildGitlabComparisonRepositoryKey, buildGitlabEntryIdentity, buildGitlabProjectCollisionScope } from './triage/identity.js';

import { GITLAB_EVENT_LOCAL_IDS } from './eventActionIds.js';

export const GITLAB_WEBHOOK_CONTRIBUTION_ID = 'gitlab-events';
export { GITLAB_EVENT_LOCAL_IDS } from './eventActionIds.js';
const Identifier = defineProtocolString({ minLength: 1, pattern: '^[1-9][0-9]*$' });
const Sha = defineProtocolString({ pattern: '^[a-fA-F0-9]{40}$' });
export const GitlabEventRepositorySchema = defineProtocolObject({ repositoryId: Identifier,
  nameWithOwner: defineProtocolString({ minLength: 3 }), baseUrl: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export const GitlabEventSourceConfigSchema = defineProtocolObject({ v: defineProtocolLiteral(1),
  credentialRef: QualifiedConnectedAccountRefSchema, repository: GitlabEventRepositorySchema,
}, { policy: 'closed' });
export const GitlabEventSetupInputSchema = defineProtocolObject({ credentialRef: QualifiedConnectedAccountRefSchema,
  baseUrl: defineProtocolString({ minLength: 1 }), repository: defineProtocolString({ minLength: 3 }),
}, { policy: 'closed' });
export const GitlabWebhookVersionReadInputSchema = defineProtocolObject({
  credentialRef: QualifiedConnectedAccountRefSchema,
  repository: GitlabEventRepositorySchema,
  number: defineProtocolNumber({ integer: true, minimum: 1 }),
  headSha: Sha,
}, { policy: 'closed' });
export const GitlabWebhookVersionReadResultSchema = defineProtocolObject({
  baseOid: Sha.nullable(),
}, { policy: 'closed' });
const GitlabPushPayloadSchema = defineProtocolObject({ repository: GitlabEventRepositorySchema,
  ref: defineProtocolString({ minLength: 1 }), before: Sha, after: Sha,
}, { policy: 'closed' });
const GitlabMergePayloadSchema = defineProtocolObject({ repository: GitlabEventRepositorySchema,
  pullRequest: defineProtocolObject({ id: Identifier, number: defineProtocolNumber({ integer: true, minimum: 1 }),
    mergeCommitSha: Sha, authorAssociation: defineProtocolLiteral('unknown') }, { policy: 'closed' }),
  reviewTarget: defineProtocolObject({ entryRef: TriageEntryRefV1Schema }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });
const GitlabPullRequestLifecyclePayloadSchema = defineProtocolObject({ repository: GitlabEventRepositorySchema,
  pullRequest: ScmHostingPullRequestLifecycleV1ProtocolSchema, reviewTarget: TriagePullRequestReviewTargetV1Schema,
}, { policy: 'closed' });
export const GITLAB_EVENT_CATALOG = [
  { localId: GITLAB_EVENT_LOCAL_IDS.push, title: { key: 'plugins.scmGitlab.text.gitlabRepositoryPushed', fallback: 'GitLab repository pushed' },
    description: { key: 'plugins.scmGitlab.text.aBranchReceivedAPush', fallback: 'A branch received a push.' }, payloadSchema: GitlabPushPayloadSchema.jsonSchema },
  { localId: GITLAB_EVENT_LOCAL_IDS.merge, title: { key: 'plugins.scmGitlab.text.gitlabMergeRequestMerged', fallback: 'GitLab merge request merged' },
    description: { key: 'plugins.scmGitlab.text.aMergeRequestWasMerged', fallback: 'A merge request was merged.' }, payloadSchema: GitlabMergePayloadSchema.jsonSchema },
  { localId: GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle, title: { key: 'plugins.scmGitlab.text.gitlabMergeRequestChanged', fallback: 'GitLab merge request changed' },
    description: { key: 'plugins.scmGitlab.text.aMergeRequestWasOpenedReopenedOr', fallback: 'A merge request was opened, reopened, or received code changes.' }, payloadSchema: GitlabPullRequestLifecyclePayloadSchema.jsonSchema,
    strangersCanWrite: true },
] as const;

function record(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('gitlab_payload_invalid');
  return value as Readonly<Record<string, unknown>>;
}
function positiveId(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new TypeError('gitlab_payload_invalid');
  return String(value);
}

/** Seals both commits of the version an event was sent for, so its Review can start after a newer push. */
export function withGitlabEventVersion(
  payload: ReturnType<typeof GitlabPullRequestLifecyclePayloadSchema.parse>,
  version: Readonly<{ baseOid: string; headOid: string }>,
) {
  const { comparisonSource } = payload.reviewTarget;
  if (comparisonSource.kind !== 'pullRequest') return payload;
  return GitlabPullRequestLifecyclePayloadSchema.parse({ ...payload, reviewTarget: { ...payload.reviewTarget,
    occurrenceNativeRevision: version.headOid,
    comparisonSource: { ...comparisonSource, locator: { ...comparisonSource.locator, baseOid: version.baseOid, headOid: version.headOid } } } });
}

/** Provider codec only. Authentication and durable delivery belong to host ingress. */
export function normalizeGitlabWebhookDelivery(input: Readonly<{ eventType?: string; providerDeliveryId: string;
  receivedAtMs: number; rawBody: Uint8Array; baseUrl: string }>) {
  if (input.eventType !== 'Push Hook' && input.eventType !== 'Merge Request Hook') return null;
  const body = record(JSON.parse(new TextDecoder().decode(input.rawBody)) as unknown);
  const project = record(body.project);
  const origin = normalizeGitlabConfiguredBaseUrl(input.baseUrl);
  if (!origin) throw new TypeError('gitlab_payload_invalid');
  const repository = GitlabEventRepositorySchema.parse({ repositoryId: positiveId(project.id),
    nameWithOwner: project.path_with_namespace, baseUrl: origin.normalized });
  const sourceInstanceId = buildGitlabProjectCollisionScope(origin, repository.repositoryId);
  if (input.eventType === 'Push Hook') {
    return { eventRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_EVENT_LOCAL_IDS.push }, sourceInstanceId,
      occurrenceId: input.providerDeliveryId, occurredAtMs: input.receivedAtMs,
      payload: GitlabPushPayloadSchema.parse({ repository, ref: body.ref, before: body.before, after: body.after }) };
  }
  const mr = record(body.object_attributes);
  const action = mr.state !== 'opened' ? null : mr.action === 'open' ? 'opened'
    : mr.action === 'reopen' ? 'reopened' : mr.action === 'update' && mr.oldrev != null ? 'synchronize' : null;
  const readIdentity = () => {
    const identity = buildGitlabEntryIdentity({ kindId: 'merge-request', origin,
      row: { project_id: mr.target_project_id, iid: mr.iid, references: { full: `${repository.nameWithOwner}!${positiveId(mr.iid)}` } } });
    if (identity.kind !== 'built') throw new TypeError('gitlab_payload_invalid');
    return { ...identity, entryRef: { source: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID }, ...identity.identity } };
  };
  if (action !== null) {
    // GitLab emits oldrev only for code updates; ordinary metadata updates are not new review work.
    if (action === 'synchronize') Sha.parse(mr.oldrev);
    if (positiveId(mr.target_project_id) !== repository.repositoryId) throw new TypeError('gitlab_payload_invalid');
    const identity = readIdentity();
    const baseRepository = normalizeScmHostingRepositoryIdentity({ kind: 'gitlab', deployment: origin.normalized,
      repository: repository.nameWithOwner });
    const headRepository = mr.source_project_id == null ? null : normalizeScmHostingRepositoryIdentity({ kind: 'gitlab',
      deployment: origin.normalized, repository: record(mr.source).path_with_namespace });
    const headSha = Sha.parse(record(mr.last_commit).id);
    return { eventRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle }, sourceInstanceId,
      occurrenceId: input.providerDeliveryId, occurredAtMs: input.receivedAtMs,
      payload: GitlabPullRequestLifecyclePayloadSchema.parse({ repository,
        pullRequest: { id: positiveId(mr.id), number: Number(positiveId(mr.iid)), action, headSha,
          headRef: mr.source_branch, baseRef: mr.target_branch, baseRepository, headRepository,
          ...(typeof mr.draft === 'boolean' ? { draft: mr.draft } : {}),
          // The webhook user is the actor, not necessarily the MR author. No author login or membership is supplied.
          author: { id: positiveId(mr.author_id), login: null, kind: 'unsupported' }, authorAssociation: 'unknown' },
        reviewTarget: { entryRef: identity.entryRef,
          lastKnownLocator: { v: 1, routingToken: identity.locator.routingToken },
          comparisonSource: { kind: 'pullRequest', locator: { providerId: 'gitlab',
            repository: buildGitlabComparisonRepositoryKey(origin, identity.locator.repositoryKey), number: Number(positiveId(mr.iid)), headOid: headSha } } } }) };
  }
  if (mr.action !== 'merge' || mr.state !== 'merged') return null;
  if (positiveId(mr.target_project_id) !== repository.repositoryId) throw new TypeError('gitlab_payload_invalid');
  // Fast-forward projects make no merge commit: the squash, or else the request's own last commit, is what landed.
  const mergeCommitSha = mr.merge_commit_sha ?? mr.squash_commit_sha ?? record(mr.last_commit).id;
  return { eventRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_EVENT_LOCAL_IDS.merge }, sourceInstanceId,
    occurrenceId: input.providerDeliveryId, occurredAtMs: input.receivedAtMs,
    payload: GitlabMergePayloadSchema.parse({ repository,
      pullRequest: { id: positiveId(mr.id), number: Number(positiveId(mr.iid)), mergeCommitSha,
        authorAssociation: 'unknown' }, reviewTarget: { entryRef: readIdentity().entryRef } }) };
}
