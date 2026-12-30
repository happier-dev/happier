import { BITBUCKET_EVENT_LOCAL_ID } from '../../bitbucketContracts.js';
import type {
  TriageGetResultV1,
  TriageSourceEntryLocalRefV1,
} from '@happier-dev/triage-protocol/v1';
import { projectTriageDisplayTextV1 } from '@happier-dev/triage-protocol/v1';

import type { BitbucketTriageApiClient } from '../apiClient.js';
import { withExactBitbucketCommits } from '../commitRevision.js';
import type { BitbucketPullRequestNativeState } from '../entries.js';
import { createBitbucketFailure, type BitbucketTriageFailure } from '../failures.js';
import { getBitbucketPullRequest } from '../pullRequests.js';
import { getBitbucketViewer } from '../viewer.js';
import { toTriageSourceFailure } from './failures.js';
import type { BitbucketEntryRouteV1 } from './invocationAdmission.js';
import { readViewerReviewVerdict, toBitbucketPresentObservation } from './observations.js';

/**
 * The one authoritative observation of a single Bitbucket entry, given an authorized client.
 *
 * `get` publishes it as a Triage role; a mutation reaches it twice — once as the fresh pre-write
 * currentness proof and once as the confirming read that says what actually happened. All three
 * must agree about what "this pull request, as this viewer sees it" means, so there is one
 * projector rather than one per caller.
 *
 * The viewer is read first for the same reason `get` reads it first: without the credential's
 * provider identity the present arm could only claim an empty involvement set, and *not involved*
 * is a different statement from *unknown*.
 *
 * Bitbucket Cloud V1 never concludes absence, so the only two arms this produces are `present` and
 * `unresolved`.
 */
export type BitbucketEntryObservationV1 = Readonly<{
  observation: Exclude<TriageGetResultV1, { kind: 'present_content_withheld' }>;
  /**
   * The two provider facts a currentness gate compares, carried out of the SAME read that produced
   * the observation.
   *
   * The published observation deliberately does not expose the native state and source-branch
   * commit as separate fields, and reading them again would be a second race — so the one read
   * hands back both. They are `null` exactly when the observation is `unresolved`.
   */
  state: BitbucketPullRequestNativeState | null;
  headCommit: string | null;
  viewerReviewVerdict: 'approved' | 'changes_requested' | null;
  /** Native Markdown for detail, independent of the list observation's single-line projection. */
  description: string | null;
}>;

export async function observeBitbucketEntryWithFacts(
  input: Readonly<{
    client: BitbucketTriageApiClient;
    route: BitbucketEntryRouteV1;
    localRef: TriageSourceEntryLocalRefV1;
    signal?: AbortSignal;
  }>,
): Promise<BitbucketEntryObservationV1> {
  const unresolved = (failure: BitbucketTriageFailure): BitbucketEntryObservationV1 => ({
    observation: {
      kind: 'unresolved',
      localRef: input.localRef,
      failure: toTriageSourceFailure(failure),
    },
    state: null,
    headCommit: null,
    viewerReviewVerdict: null,
    description: null,
  });

  const [viewer, outcome] = await Promise.all([
    getBitbucketViewer({
      client: input.client,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }),
    getBitbucketPullRequest({
      client: input.client,
      workspaceUuid: input.route.workspaceUuid,
      repositorySlug: input.route.repositorySlug,
      expectedRepositoryUuid: input.route.expectedRepositoryUuid,
      entryId: input.route.entryId,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }),
  ]);
  if (!viewer.ok) return unresolved(viewer.failure);
  if (outcome.kind === 'unresolved') return unresolved(outcome.failure);

  const entry = await withExactBitbucketCommits(input.client, outcome.entry, input.signal);
  const observed = toBitbucketPresentObservation(entry, {
    viewerAccountUuid: viewer.viewer.accountUuid,
  });
  const accountName = viewer.viewer.displayName ?? viewer.viewer.nickname;
  const observation = accountName === null ? observed
    : { ...observed, viewer: { ...observed.viewer, accountName: projectTriageDisplayTextV1(accountName).value } };
  // The authoritative result addresses exactly the requested ref; a different ref is invalid rather
  // than a redirect the caller should follow.
  if (
    observation.localRef.kindId !== input.localRef.kindId
    || observation.localRef.collisionScope !== input.localRef.collisionScope
    || observation.localRef.entryId !== input.localRef.entryId
  ) {
    return unresolved(createBitbucketFailure('unknown', 'route-body-mismatch'));
  }

  return {
    observation: observation.repository === undefined ? observation : {
      ...observation, snapshot: { ...observation.snapshot, pullRequestAutomation: {
        number: Number(entry.entryId),
        eventLocalId: BITBUCKET_EVENT_LOCAL_ID,
        repositoryInput: { repository: observation.repository.repository },
      } },
    },
    state: entry.state.native,
    headCommit: entry.source?.commitHash ?? null,
    viewerReviewVerdict: readViewerReviewVerdict(entry, viewer.viewer.accountUuid),
    description: entry.summary,
  };
}

/** The same read, for the caller that needs only the published observation. */
export async function observeBitbucketEntry(
  input: Readonly<{
    client: BitbucketTriageApiClient;
    route: BitbucketEntryRouteV1;
    localRef: TriageSourceEntryLocalRefV1;
    signal?: AbortSignal;
  }>,
): Promise<TriageGetResultV1> {
  return (await observeBitbucketEntryWithFacts(input)).observation;
}
