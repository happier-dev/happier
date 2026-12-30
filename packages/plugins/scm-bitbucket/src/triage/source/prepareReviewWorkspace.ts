/**
 * Bitbucket's provider-side admission for one selected pull-request review
 * workspace. This source owns configured-account authorization, the exact
 * provider reread, and source-tip facts; the generic SCM Action owns all local
 * repository, remote, Git, and currentness decisions.
 */

import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { executeTriageReviewWorkspaceActionV1, projectTriageSourceInvocationFailureV1 } from '@happier-dev/triage-sources/runtime';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type {
  TriageGetInputV1,
  TriagePrepareReviewWorkspaceInputV1,
  TriagePrepareReviewWorkspaceResultV1,
  TriageSourceFailureV1,
  TriageVerifyReviewWorkspaceInputV1,
  TriageVerifyReviewWorkspaceResultV1,
} from '@happier-dev/triage-protocol/v1';

import { BITBUCKET_PLUGIN_ID, BITBUCKET_SCM_HOSTING_PROVIDER_ID, BITBUCKET_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../bitbucketContracts.js';
import type { BitbucketTriageApiClient } from '../apiClient.js';
import { readExactBitbucketCommit } from '../commitRevision.js';
import type { BitbucketPullRequestEntry } from '../entries.js';
import { createBitbucketFailure } from '../failures.js';
import { BITBUCKET_TRIAGE_DEPLOYMENT_BASE_URL_V1, isSameBitbucketCommit, readBitbucketCommitOid, readBitbucketCommitPrefix,
  readBitbucketRepositoryKey } from '../identity.js';
import { readBitbucketMergeBase } from '../detail/reads.js';
import { BITBUCKET_TRIAGE_DETAIL_ACTION_IDS } from './detailContracts.js';
import { getBitbucketPullRequest } from '../pullRequests.js';
import type { BitbucketSourceRuntime } from './authorization.js';
import { toTriageSourceFailure } from './failures.js';
import { admitBitbucketEntryInvocation, type BitbucketAuthorizedEntry } from './invocationAdmission.js';

export type BitbucketReviewWorkspaceRuntime = BitbucketSourceRuntime & Readonly<{
  actions: ActionsService;
}>;

type BitbucketPreparedSourceTip = Readonly<{
  repository: Readonly<{
    kind: 'bitbucket';
    deployment: string;
    repository: string;
  }>;
  cloneUrl: string;
  branch: string;
  sourceHeadSha: string;
  fetchRef: string;
}>;

type BitbucketPreparedReview = Readonly<{
  sourceTip: BitbucketPreparedSourceTip;
  pullRequest: Readonly<{ number: number }>;
}>;

/** The exact comparison a Review captures, served by the detail diff read. */
export function buildBitbucketComparisonSource(input: Readonly<{
  instance: TriageGetInputV1['instance'];
  localRef: TriageGetInputV1['localRef'];
  lastKnownLocator: TriageGetInputV1['lastKnownLocator'];
  repositoryKey: string;
  revision: Readonly<{ baseOid: string; headOid: string }>;
}>) {
  const { kindId, collisionScope, entryId } = input.localRef;
  return {
    kind: 'pullRequest' as const,
    locator: { providerId: BITBUCKET_SCM_HOSTING_PROVIDER_LOCAL_ID, repository: input.repositoryKey,
      number: Number(entryId), ...input.revision, sourceAction: {
        action: { pluginId: BITBUCKET_PLUGIN_ID, localId: BITBUCKET_TRIAGE_DETAIL_ACTION_IDS.readDiff },
        input: { v: 1, instance: input.instance, ...(input.lastKnownLocator ? { lastKnownLocator: input.lastKnownLocator } : {}),
          localRef: { kindId, collisionScope, entryId }, comparison: input.revision },
      } },
  };
}

function projectAdmissionFailure(
  failure: TriageSourceFailureV1,
): TriagePrepareReviewWorkspaceResultV1 {
  if (failure.code === 'kind-not-declared') return { kind: 'unsupported' };
  if (failure.class === 'unsupportedContract') {
    return { kind: 'refused', reason: 'instanceMoved', failure };
  }
  return { kind: 'unavailable', reason: 'account', failure };
}

function projectVerificationAdmissionFailure(
  failure: TriageSourceFailureV1,
): TriageVerifyReviewWorkspaceResultV1 {
  if (failure.code === 'kind-not-declared') {
    return { kind: 'refused', reason: 'pullRequestMoved', failure };
  }
  if (failure.class === 'unsupportedContract') {
    return { kind: 'refused', reason: 'instanceMoved', failure };
  }
  return { kind: 'unavailable', reason: 'account', failure };
}

function pullRequestRouteMoved(failure: Readonly<{ code: string }>): boolean {
  return failure.code === 'route-not-found' || failure.code === 'route-body-mismatch';
}

function throwIfRuntimeAborted(runtime: BitbucketSourceRuntime): void {
  runtime.signal?.throwIfAborted();
}

/**
 * Uses provider source fields exclusively. A destination repository, merge
 * ref, or derived clone URL cannot substitute for a missing editable source.
 */
function readBitbucketPreparedReview(
  entry: BitbucketPullRequestEntry,
  pinnedHead?: string,
): BitbucketPreparedReview | null {
  const source = entry.source;
  const repository = source?.repository?.repositoryKey;
  const cloneUrl = source?.cloneUrl;
  const branch = source?.branchName;
  const sourceHeadSha = source?.commitHash;
  if (
    repository === null || repository === undefined
    || cloneUrl === undefined
    || branch === null || branch === undefined
    || sourceHeadSha === null || sourceHeadSha === undefined
  ) {
    return null;
  }

  const number = Number(entry.entryId);
  return {
    sourceTip: {
      repository: {
        kind: 'bitbucket',
        deployment: BITBUCKET_TRIAGE_DEPLOYMENT_BASE_URL_V1,
        repository,
      },
      cloneUrl,
      branch: pinnedHead === undefined ? branch : `review/pr-${number}/${pinnedHead}`,
      sourceHeadSha: pinnedHead ?? sourceHeadSha,
      // Bitbucket's source branch is the editable fetch authority. A PR/merge
      // ref is a review projection and must never reach the generic Git owner.
      fetchRef: pinnedHead ?? `refs/heads/${branch}`,
    },
    // `entryId` reaches this reader only through Bitbucket's native positive
    // safe-integer decoder; this remains an opaque SCM reference for Triage.
    pullRequest: { number },
  };
}

async function readHistoricalCommitMembership(input: Readonly<{
  client: BitbucketTriageApiClient;
  workspace: string;
  repository: string;
  pinned: string;
  current: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ kind: 'member' | 'moved' }> | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>> {
  if (input.pinned === input.current) return { kind: 'member' };
  const evidence = await readBitbucketMergeBase({ workspaceUuid: input.workspace, repositorySlug: input.repository },
    input.pinned, input.current, { client: input.client, ...(input.signal ? { signal: input.signal } : {}) });
  if (!evidence.ok) return evidence.notFound ? { kind: 'moved' }
    : { kind: 'unavailable', failure: toTriageSourceFailure(evidence.failure) };
  return { kind: evidence.value === input.pinned ? 'member' : 'moved' };
}

type BitbucketAuthorizedReview = (
  | Readonly<{ kind: 'authorized'; entry: BitbucketPullRequestEntry;
      prepared: BitbucketPreparedReview | null;
      pinned?: Readonly<{ baseOid: string; headOid: string }> }>
  | Readonly<{ kind: 'refused'; reason: 'pullRequestMoved' | 'observedHeadMoved'; failure?: TriageSourceFailureV1 }>
  | Readonly<{ kind: 'unavailable'; reason: 'account'; failure: TriageSourceFailureV1 }>
);

export async function readAuthorizedBitbucketReview(
  admitted: BitbucketAuthorizedEntry,
  observed: Pick<TriagePrepareReviewWorkspaceInputV1['observed'], 'baseSha' | 'headSha' | 'nativeRevision' | 'pinnedOccurrence'>,
  signal: AbortSignal | undefined,
): Promise<BitbucketAuthorizedReview> {
  const { client, route } = admitted;
  const reread = await getBitbucketPullRequest({
    client, workspaceUuid: route.workspaceUuid, repositorySlug: route.repositorySlug,
    expectedRepositoryUuid: route.expectedRepositoryUuid, entryId: route.entryId,
    ...(signal === undefined ? {} : { signal }),
  });
  signal?.throwIfAborted();
  if (reread.kind === 'unresolved') {
    const failure = toTriageSourceFailure(reread.failure);
    return pullRequestRouteMoved(reread.failure)
      ? { kind: 'refused', reason: 'pullRequestMoved', failure }
      : { kind: 'unavailable', reason: 'account', failure };
  }
  const { entry } = reread;
  const destinationRevision = entry.destination?.commitHash;
  const sourceRevision = entry.source?.commitHash;
  if (!destinationRevision || !sourceRevision) return { kind: 'refused', reason: 'pullRequestMoved' };
  if (observed.pinnedOccurrence !== true) {
    const prepared = readBitbucketPreparedReview(entry);
    if (prepared === null) return { kind: 'refused', reason: 'pullRequestMoved' };
    if (!isSameBitbucketCommit(destinationRevision, observed.baseSha)
      || !isSameBitbucketCommit(sourceRevision, observed.headSha)
      || !isSameBitbucketCommit(sourceRevision, observed.nativeRevision)) {
      return { kind: 'refused', reason: 'observedHeadMoved' };
    }
    const sourceHeadSha = readBitbucketCommitOid(sourceRevision)
      ?? readBitbucketCommitOid(observed.headSha)
      ?? readBitbucketCommitOid(observed.nativeRevision)
      ?? await readExactBitbucketCommit(client, prepared.sourceTip.repository.repository, sourceRevision, signal);
    if (!sourceHeadSha || !isSameBitbucketCommit(sourceHeadSha, observed.headSha)
      || !isSameBitbucketCommit(sourceHeadSha, observed.nativeRevision)) {
      return { kind: 'refused', reason: 'observedHeadMoved' };
    }
    return { kind: 'authorized', entry, prepared: { ...prepared, sourceTip: { ...prepared.sourceTip, sourceHeadSha } } };
  }
  const baseOid = readBitbucketCommitOid(observed.baseSha);
  const headOid = readBitbucketCommitOid(observed.headSha);
  const currentBase = readBitbucketCommitPrefix(destinationRevision);
  const currentHead = readBitbucketCommitPrefix(sourceRevision);
  const repository = entry.source?.repository?.repositoryKey;
  const source = repository ? readBitbucketRepositoryKey(repository) : null;
  if (!baseOid || !headOid || observed.nativeRevision !== headOid || !currentBase || !currentHead || !source) {
    return { kind: 'refused', reason: 'observedHeadMoved' };
  }
  // The destination and editable source can be different repositories. Each proof
  // comes from the authorized PR repository that supplied that side of the comparison.
  const membership = await Promise.all([
    readHistoricalCommitMembership({ client, workspace: route.workspaceUuid, repository: route.repositorySlug,
      pinned: baseOid, current: currentBase, ...(signal === undefined ? {} : { signal }) }),
    readHistoricalCommitMembership({ client, workspace: source.workspaceSlug, repository: source.repositorySlug,
      pinned: headOid, current: currentHead, ...(signal === undefined ? {} : { signal }) }),
  ]);
  const unavailable = membership.find(result => result.kind === 'unavailable');
  if (unavailable?.kind === 'unavailable') return { ...unavailable, reason: 'account' };
  if (membership.some(result => result.kind === 'moved')) return { kind: 'refused', reason: 'observedHeadMoved' };
  return { kind: 'authorized', entry, pinned: { baseOid, headOid },
    prepared: readBitbucketPreparedReview(entry, headOid) };
}

/**
 * Reauthorizes and rereads exactly the selected Bitbucket PR before one generic
 * local materialization. No source-local filesystem/Git fallback exists.
 */
export async function prepareBitbucketReviewWorkspace(
  input: TriagePrepareReviewWorkspaceInputV1,
  runtime: BitbucketReviewWorkspaceRuntime,
): Promise<TriagePrepareReviewWorkspaceResultV1> {
  if (input.workspace === undefined) return { kind: 'workspaceRequired' };

  const admitted = await admitBitbucketEntryInvocation({
    instance: input.instance,
    localRef: {
      kindId: input.entryRef.kindId,
      collisionScope: input.entryRef.collisionScope,
      entryId: input.entryRef.entryId,
    },
    lastKnownLocator: input.lastKnownLocator,
  }, runtime);
  if (!admitted.ok) return projectAdmissionFailure(admitted.failure);

  const review = await readAuthorizedBitbucketReview(admitted, input.observed, runtime.signal);
  if (review.kind !== 'authorized') return review;
  const { prepared, pinned } = review;
  if (prepared === null) return { kind: 'refused', reason: 'pullRequestMoved' };
  const comparison = pinned === undefined ? undefined : buildBitbucketComparisonSource({
    instance: input.instance, localRef: input.entryRef, lastKnownLocator: input.lastKnownLocator,
    repositoryKey: admitted.route.repositoryKey, revision: pinned,
  });

  const materialized = await executeTriageReviewWorkspaceActionV1({
    actions: runtime.actions,
    signal: runtime.signal,
    request: {
      cwd: input.workspace.rootPath,
      displayName: prepared.sourceTip.branch,
      sourceTip: prepared.sourceTip,
      connectedAccount: { providerId: BITBUCKET_SCM_HOSTING_PROVIDER_ID, account: admitted.account },
    },
  });
  if (materialized === null || !('success' in materialized)) return { kind: 'unavailable', reason: 'scmResolver' };
  if (!materialized.success) {
    const failure = projectTriageSourceInvocationFailureV1(materialized, 'COMMAND_FAILED');
    if (
      'errorCode' in materialized
      && (materialized.errorCode === 'NOT_REPOSITORY'
        || materialized.errorCode === 'INVALID_PATH'
        || materialized.errorCode === 'REMOTE_NOT_FOUND')
    ) {
      return { kind: 'workspaceMismatch', failure };
    }
    return { kind: 'unavailable', reason: 'scmResolver', failure };
  }
  if (!('targetPath' in materialized)) {
    return { kind: 'unavailable', reason: 'scmResolver' };
  }

  return {
    kind: 'prepared',
    repositoryPath: materialized.targetPath,
    branch: materialized.branchName,
    created: materialized.created,
    currentness: materialized.currentness,
    pullRequest: prepared.pullRequest,
    ...(comparison === undefined ? {} : { comparisonSource: comparison }),
  };
}

/**
 * Repeats the source-owned authorization and exact provider read immediately
 * before Review starts, then asks the incumbent SCM owner to verify the
 * already-prepared path. The verification arm of the existing materialization
 * Action is read-only: this source never re-fetches, moves, or repairs the
 * checkout while deciding whether the earlier preparation is still current.
 */
export async function verifyBitbucketReviewWorkspace(
  input: TriageVerifyReviewWorkspaceInputV1,
  runtime: BitbucketReviewWorkspaceRuntime,
): Promise<TriageVerifyReviewWorkspaceResultV1> {
  throwIfRuntimeAborted(runtime);
  const admitted = await admitBitbucketEntryInvocation({
    instance: input.instance,
    localRef: {
      kindId: input.entryRef.kindId,
      collisionScope: input.entryRef.collisionScope,
      entryId: input.entryRef.entryId,
    },
    lastKnownLocator: input.lastKnownLocator,
  }, runtime);
  throwIfRuntimeAborted(runtime);
  if (!admitted.ok) return projectVerificationAdmissionFailure(admitted.failure);

  const review = await readAuthorizedBitbucketReview(admitted, input.observed, runtime.signal);
  if (review.kind !== 'authorized') return review;
  const current = review.prepared;
  if (current === null) return { kind: 'refused', reason: 'pullRequestMoved' };
  if (!('kind' in input.prepared) && !pluginJsonValuesEqual(input.prepared.pullRequest, current.pullRequest)) {
    return { kind: 'refused', reason: 'pullRequestMoved' };
  }

  const verified = await executeTriageReviewWorkspaceActionV1({
    actions: runtime.actions,
    signal: runtime.signal,
    request: {
      cwd: input.workspace.rootPath,
      displayName: current.sourceTip.branch,
      sourceTip: current.sourceTip,
      verification: { targetPath: input.prepared.repositoryPath },
    },
  });
  if (verified === null || !('success' in verified)) return { kind: 'unavailable', reason: 'scmResolver' };
  if (!verified.success) {
    const failure = projectTriageSourceInvocationFailureV1(verified, 'COMMAND_FAILED');
    if (
      'errorCode' in verified
      && (verified.errorCode === 'NOT_REPOSITORY'
        || verified.errorCode === 'INVALID_PATH'
        || verified.errorCode === 'REMOTE_NOT_FOUND')
    ) {
      return { kind: 'workspaceMismatch', failure };
    }
    return { kind: 'unavailable', reason: 'scmResolver', failure };
  }
  if (!('verification' in verified)) {
    return { kind: 'unavailable', reason: 'scmResolver' };
  }
  if (verified.verification.targetPath !== input.prepared.repositoryPath) {
    return { kind: 'workspaceMismatch' };
  }
  if (verified.verification.sourceHeadSha.toLowerCase()
    !== current.sourceTip.sourceHeadSha.toLowerCase()) {
    return { kind: 'refused', reason: 'observedHeadMoved' };
  }

  return { kind: 'verified', pullRequest: current.pullRequest };
}
