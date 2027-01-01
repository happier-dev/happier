/**
 * GitLab's provider-side admission for one selected merge-request workspace.
 *
 * This source owns exact configured-account reauthorization, rereading the
 * selected merge request, and deriving its editable source tip. Two provider
 * reads are needed for that last fact and not one: a merge request names its
 * source project by id, and only the Projects API publishes that project's path
 * and clone URL. The generic SCM Action owns every local filesystem and Git
 * decision after those facts hold.
 */

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type {
  TriagePrepareReviewWorkspaceInputV1,
  TriagePrepareReviewWorkspaceResultV1,
  TriageSourceFailureV1,
  TriageVerifyReviewWorkspaceInputV1,
  TriageVerifyReviewWorkspaceResultV1,
} from '@happier-dev/triage-protocol/v1';
import { admitForgeRequestUrl, executeTriageReviewWorkspaceActionV1, projectTriageSourceInvocationFailureV1 } from '@happier-dev/triage-sources/runtime';

import { GITLAB_SCM_HOSTING_PROVIDER_ID } from '../adapter.js';
import { admitGitlabItemInvocation } from './admission.js';
import { buildGitlabComparisonSource } from './detail/comparison.js';
import { findPinnedGitlabDiffVersion } from './detail/diffVersions.js';
import type { GitlabDetailReadDependenciesV1 } from './detail/reads.js';
import { buildGitlabItemUrl, buildGitlabProjectUrl } from './detail/routes.js';
import { requestGitlabJson } from './http/gitlabClient.js';
import { buildGitlabEntryIdentity } from './identity.js';
import { readGitlabMergeRequestReviewRevision } from './mapping/mergeRequestHead.js';
import type { GitlabConfiguredOrigin } from './origin.js';
import { projectGitlabSourceFailure } from './sourceFailure.js';

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function readGitlabSourceCloneUrl(
  sourceProject: Readonly<Record<string, unknown>>,
  origin: GitlabConfiguredOrigin,
): string | null {
  const cloneUrl = readNonEmptyString(sourceProject.http_url_to_repo);
  if (cloneUrl === null) return null;
  return admitForgeRequestUrl(cloneUrl, origin.normalized);
}

type GitlabPreparedSourceTip = Readonly<{
  repository: Readonly<{
    kind: 'gitlab';
    deployment: string;
    repository: string;
  }>;
  cloneUrl: string;
  branch: string;
  sourceHeadSha: string;
  fetchRef: string;
}>;

/**
 * The project id a merge request publishes for its source branch.
 *
 * `GET …/merge_requests/{iid}` answers with `source_project_id`; it never embeds
 * the project itself. Reading a nested object here would refuse every real merge
 * request while a fabricated fixture passed.
 */
function readGitlabSourceProjectId(row: Readonly<Record<string, unknown>>): number | null {
  const value = row.source_project_id;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

type GitlabPreparedSourceTipRead =
  | Readonly<{ kind: 'ok'; sourceTip: GitlabPreparedSourceTip }>
  /** GitLab named no reachable source project for this merge request. */
  | Readonly<{ kind: 'refused'; failure?: TriageSourceFailureV1 }>
  /** The configured account could not read the project GitLab named. */
  | Readonly<{ kind: 'unavailable'; failure?: TriageSourceFailureV1 }>;

/**
 * Reads the editable source tip through the project the merge request names.
 *
 * `sources/SCM.md` §3.10.3b makes the source project — never the target — the
 * checkout authority, so the identity of the response is compared against the id
 * the merge request published before its path and clone URL are trusted.
 */
async function readGitlabPreparedSourceTip(
  row: Readonly<Record<string, unknown>>,
  origin: GitlabConfiguredOrigin,
  sourceHeadSha: string,
  dependencies: GitlabDetailReadDependenciesV1,
): Promise<GitlabPreparedSourceTipRead> {
  const sourceProjectId = readGitlabSourceProjectId(row);
  const branch = readNonEmptyString(row.source_branch);
  if (sourceProjectId === null || branch === null) return { kind: 'refused' };

  const read = await requestGitlabJson({
    invocation: dependencies.invocation,
    url: buildGitlabProjectUrl({ origin, projectId: sourceProjectId }),
    fetcher: dependencies.fetcher,
    signal: dependencies.signal,
    nowMs: dependencies.nowMs,
  });
  if (read.kind === 'failed') {
    // A deleted or unreachable source repository is a refusal, not a fallback to
    // the target project: §3.10.3b forbids that substitution outright.
    return read.failure.code === 'not-found'
      ? { kind: 'refused', failure: read.failure }
      : { kind: 'unavailable', failure: read.failure };
  }

  const sourceProject = readRecord(read.response.body);
  if (sourceProject === null || sourceProject.id !== sourceProjectId) return { kind: 'refused' };
  const repository = readNonEmptyString(sourceProject.path_with_namespace);
  const cloneUrl = readGitlabSourceCloneUrl(sourceProject, origin);
  if (repository === null || cloneUrl === null) return { kind: 'refused' };

  return Object.freeze({
    kind: 'ok' as const,
    sourceTip: Object.freeze({
      repository: Object.freeze({
        kind: 'gitlab' as const,
        deployment: origin.normalized,
        repository,
      }),
      cloneUrl,
      branch,
      sourceHeadSha,
      // A source branch is the only editable fetch authority. GitLab's
      // merge-request ref is a review ref and is never substituted here.
      fetchRef: `refs/heads/${branch}`,
    }),
  });
}

/**
 * This source mints the routing token from its canonical provider path reader.
 * It is carried by Triage unchanged, so preparation checks that the fresh row
 * still names that exact route without turning the locator into a second
 * identity or a replacement endpoint router.
 */
function readObservedRoutingToken(input: Readonly<{
  lastKnownLocator: TriagePrepareReviewWorkspaceInputV1['lastKnownLocator'];
}>): string | null {
  const routingToken = input.lastKnownLocator.routingToken;
  return typeof routingToken === 'string'
    && routingToken !== ''
    && routingToken === routingToken.trim()
    ? routingToken
    : null;
}

type GitlabReviewWorkspaceRequest = Readonly<{
  instance: TriageVerifyReviewWorkspaceInputV1['instance'];
  entryRef: TriageVerifyReviewWorkspaceInputV1['entryRef'];
  lastKnownLocator: TriageVerifyReviewWorkspaceInputV1['lastKnownLocator'];
  observed: TriageVerifyReviewWorkspaceInputV1['observed'];
}>;

type GitlabAuthorizedReviewWorkspace =
  | Readonly<{
    kind: 'authorized';
    sourceTip: GitlabPreparedSourceTip;
    targetRepository?: GitlabPreparedSourceTip['repository'];
    /** Set for a Review of the version its event named, which may no longer be the newest. */
    comparisonSource?: ReturnType<typeof buildGitlabComparisonSource>;
    pullRequest: Readonly<{ number: number; title?: string }>;
    botAuthorId?: string;
  }>
  | Readonly<{ kind: 'unsupported' }>
  | Readonly<{ kind: 'unavailable'; reason: 'account'; failure?: TriageSourceFailureV1 }>
  | Readonly<{
    kind: 'refused';
    reason: 'instanceMoved' | 'pullRequestMoved' | 'observedHeadMoved';
    failure?: TriageSourceFailureV1;
  }>;

function projectAdmissionFailure(
  failure: TriageSourceFailureV1,
): Exclude<GitlabAuthorizedReviewWorkspace, Readonly<{ kind: 'authorized' }>> {
  if (failure.code === 'gitlab-kind-unsupported') return { kind: 'unsupported' };
  if (failure.class === 'unsupportedContract') {
    return { kind: 'refused', reason: 'instanceMoved', failure };
  }
  return { kind: 'unavailable', reason: 'account', failure };
}

/** One provider authority path shared by initial preparation and final verification. */
async function authorizeGitlabReviewWorkspace(
  input: GitlabReviewWorkspaceRequest,
  context: PluginInvocationContext,
): Promise<GitlabAuthorizedReviewWorkspace> {
  context.signal.throwIfAborted();
  const admitted = await admitGitlabItemInvocation({
    instance: input.instance,
    localRef: input.entryRef,
    routingToken: input.lastKnownLocator.routingToken,
    admissibleKinds: ['merge-request'],
  }, context);
  context.signal.throwIfAborted();
  if (!admitted.ok) return projectAdmissionFailure(admitted.failure);

  const reread = await requestGitlabJson({
    invocation: admitted.dependencies.invocation,
    url: buildGitlabItemUrl(admitted.route),
    fetcher: admitted.dependencies.fetcher,
    signal: admitted.dependencies.signal,
    nowMs: admitted.dependencies.nowMs,
  });
  context.signal.throwIfAborted();
  if (reread.kind === 'failed') {
    return reread.failure.code === 'not-found'
      ? { kind: 'refused', reason: 'pullRequestMoved', failure: reread.failure }
      : { kind: 'unavailable', reason: 'account', failure: reread.failure };
  }

  const row = readRecord(reread.response.body);
  if (row === null) return { kind: 'refused', reason: 'pullRequestMoved' };
  const routingToken = readObservedRoutingToken(input);
  const identity = buildGitlabEntryIdentity({
    kindId: 'merge-request',
    origin: admitted.route.origin,
    row,
  });
  if (routingToken === null
    || identity.kind !== 'built'
    || identity.identity.collisionScope !== input.entryRef.collisionScope
    || identity.identity.entryId !== input.entryRef.entryId
    || identity.locator.routingToken !== routingToken) {
    return { kind: 'refused', reason: 'pullRequestMoved' };
  }

  const pullRequestNumber = Number(identity.identity.entryId);
  if (!Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1) {
    return { kind: 'refused', reason: 'pullRequestMoved' };
  }

  const revision = readGitlabMergeRequestReviewRevision(row);
  if (revision === null) return { kind: 'refused', reason: 'pullRequestMoved' };
  // The revision comparison precedes the source-project read: a merge request
  // that already moved is refused without spending a second provider request.
  const pinned = input.observed.pinnedOccurrence === true
    ? { baseOid: input.observed.baseSha, headOid: input.observed.headSha } : null;
  if (pinned !== null) {
    const match = await findPinnedGitlabDiffVersion(admitted.route, pinned, admitted.dependencies);
    context.signal.throwIfAborted();
    if (!match.ok) return { kind: 'unavailable', reason: 'account', failure: projectGitlabSourceFailure(match.failure) };
    if (match.value === null) {
      return { kind: 'refused', reason: 'observedHeadMoved' };
    }
  } else if (revision.baseSha !== input.observed.baseSha
    || revision.headSha !== input.observed.headSha
    || revision.nativeRevision !== input.observed.nativeRevision) {
    return { kind: 'refused', reason: 'observedHeadMoved' };
  }

  const sourceTip = await readGitlabPreparedSourceTip(
    row,
    admitted.route.origin,
    revision.headSha,
    admitted.dependencies,
  );
  context.signal.throwIfAborted();
  if (sourceTip.kind === 'unavailable') return { kind: 'unavailable', reason: 'account', ...(sourceTip.failure === undefined ? {} : { failure: sourceTip.failure }) };
  if (sourceTip.kind !== 'ok') return { kind: 'refused', reason: 'pullRequestMoved', ...(sourceTip.failure === undefined ? {} : { failure: sourceTip.failure }) };

  const author = readRecord(row.author);
  const authorId = author?.id;
  return Object.freeze({
    kind: 'authorized' as const,
    ...(author?.bot === true && typeof authorId === 'number' && Number.isSafeInteger(authorId) && authorId > 0
      ? { botAuthorId: String(authorId) } : {}),
    ...(row.source_project_id !== row.project_id
      ? { targetRepository: { ...sourceTip.sourceTip.repository, repository: identity.locator.repositoryKey } }
      : {}),
    // The source branch has moved past a pinned version; concurrent Reviews of one merge request keep apart.
    sourceTip: pinned === null ? sourceTip.sourceTip : { ...sourceTip.sourceTip, sourceHeadSha: pinned.headOid,
      fetchRef: pinned.headOid, branch: `review/pr-${pullRequestNumber}/${pinned.headOid}` },
    ...(pinned === null ? {} : { comparisonSource: buildGitlabComparisonSource({ instance: input.instance, localRef: input.entryRef,
      origin: admitted.route.origin, repositoryKey: admitted.route.repositoryKey, routingToken, number: pullRequestNumber,
      revision: pinned, pinned: true }) }),
    pullRequest: Object.freeze({ number: pullRequestNumber,
      ...(typeof row.title === 'string' ? { title: row.title } : {}) }),
  });
}

/**
 * Rereads the selected merge request before it sends exactly one generic local
 * materialization Action. The provider response remains the authority for the
 * source project, branch and head. The selected target identifies the Review repository;
 * checkout still fetches the source branch by its verified ref.
 */
export async function prepareGitlabReviewWorkspace(
  input: TriagePrepareReviewWorkspaceInputV1,
  context: PluginInvocationContext,
): Promise<TriagePrepareReviewWorkspaceResultV1> {
  if (input.workspace === undefined) return { kind: 'workspaceRequired' };
  const authorized = await authorizeGitlabReviewWorkspace(input, context);
  if (authorized.kind !== 'authorized') return authorized;
  const { sourceTip, pullRequest } = authorized;

  const materialized = await executeTriageReviewWorkspaceActionV1({
    actions: context.services.actions,
    request: {
      cwd: input.workspace.rootPath,
      displayName: sourceTip.branch,
      sourceTip,
      ...(authorized.targetRepository ? { targetRepository: authorized.targetRepository } : {}),
      ...('account' in input.instance.binding ? { connectedAccount: {
        providerId: GITLAB_SCM_HOSTING_PROVIDER_ID,
        account: input.instance.binding.account,
      } } : {}),
    },
    signal: context.signal,
  });
  if (materialized === null) {
    return { kind: 'unavailable', reason: 'scmResolver' };
  }
  if (!materialized.success) {
    const failure = projectTriageSourceInvocationFailureV1(materialized, 'COMMAND_FAILED');
    switch (materialized.errorCode) {
      case 'NOT_REPOSITORY':
      case 'INVALID_PATH':
      case 'REMOTE_NOT_FOUND':
        return { kind: 'workspaceMismatch', failure };
      default:
        return { kind: 'unavailable', reason: 'scmResolver', failure };
    }
  }
  if ('verification' in materialized) {
    return { kind: 'unavailable', reason: 'scmResolver' };
  }

  return {
    kind: 'prepared',
    repositoryPath: materialized.targetPath,
    branch: materialized.branchName,
    created: materialized.created,
    currentness: materialized.currentness,
    pullRequest,
    ...(authorized.comparisonSource === undefined ? {} : { comparisonSource: authorized.comparisonSource }),
    ...(authorized.botAuthorId === undefined ? {}
      : { reviewAuthor: { id: authorized.botAuthorId, kind: 'bot' } }),
  };
}

/**
 * Reauthorizes and rereads the selected merge request, then asks the canonical
 * SCM owner to compare the prepared or accepted checkout's current local HEAD with
 * the same provider-authoritative source tip. No provider or Git command is
 * reconstructed in Triage or in this source boundary.
 */
export async function verifyGitlabReviewWorkspace(
  input: TriageVerifyReviewWorkspaceInputV1,
  context: PluginInvocationContext,
): Promise<TriageVerifyReviewWorkspaceResultV1> {
  const authorized = await authorizeGitlabReviewWorkspace(input, context);
  if (authorized.kind === 'unsupported') {
    return { kind: 'refused', reason: 'pullRequestMoved' };
  }
  if (authorized.kind !== 'authorized') return authorized;
  if (
    !('kind' in input.prepared)
    // Display metadata can change without moving the selected merge request.
    && readRecord(input.prepared.pullRequest)?.number !== authorized.pullRequest.number
  ) {
    return { kind: 'refused', reason: 'pullRequestMoved' };
  }

  const verified = await executeTriageReviewWorkspaceActionV1({
    actions: context.services.actions,
    request: {
      cwd: input.workspace.rootPath,
      displayName: authorized.sourceTip.branch,
      sourceTip: authorized.sourceTip,
      verification: { targetPath: input.prepared.repositoryPath },
    },
    signal: context.signal,
  });
  if (verified === null) {
    return { kind: 'unavailable', reason: 'scmResolver' };
  }
  if (!verified.success) {
    const failure = projectTriageSourceInvocationFailureV1(verified, 'COMMAND_FAILED');
    switch (verified.errorCode) {
      case 'NOT_REPOSITORY':
      case 'INVALID_PATH':
      case 'REMOTE_NOT_FOUND':
        return { kind: 'workspaceMismatch', failure };
      default:
        return { kind: 'unavailable', reason: 'scmResolver', failure };
    }
  }
  if (!('verification' in verified)) {
    return { kind: 'unavailable', reason: 'scmResolver' };
  }
  const verification = readRecord(verified.verification);
  if (verification === null
    || verification.targetPath !== input.prepared.repositoryPath) {
    return { kind: 'workspaceMismatch' };
  }
  if (typeof verification.sourceHeadSha !== 'string'
    || verification.sourceHeadSha.toLowerCase() !== authorized.sourceTip.sourceHeadSha.toLowerCase()) {
    return { kind: 'refused', reason: 'observedHeadMoved' };
  }
  return { kind: 'verified', pullRequest: authorized.pullRequest };
}
