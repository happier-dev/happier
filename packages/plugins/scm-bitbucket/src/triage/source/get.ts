import type {
  TriageGetInputV1,
  TriageGetResultV1,
} from '@happier-dev/triage-protocol/v1';

import type { BitbucketSourceRuntime } from './authorization.js';
import { readBitbucketBuildsPage } from '../detail/reads.js';
import { readBitbucketCommitOid } from '../identity.js';
import { admitBitbucketEntryInvocation } from './invocationAdmission.js';
import { observeBitbucketEntry } from './observeEntry.js';
import { buildBitbucketBuildFact } from './observations.js';
import { buildBitbucketComparisonSource } from './prepareReviewWorkspace.js';

/**
 * Bitbucket Cloud V1 never concludes absence.
 *
 * Under one credential the API cannot distinguish a pull request that was removed from one this
 * caller cannot see, so repository readability is not a deletion proof. Every non-success — a `404`
 * included — is `unresolved`, and a declined or superseded pull request is `present` with its state.
 */
export async function getBitbucketSourceEntry(
  runtime: BitbucketSourceRuntime,
  input: TriageGetInputV1,
): Promise<TriageGetResultV1> {
  // Admission has ONE owner. This function used to carry a complete inline copy
  // of the sequence — kind, purpose, configuration, instance key, collision
  // scope, authorization — and the copy had never grown the entry-id gate, so a
  // ref the detail and mutation paths refused was accepted here and reached the
  // provider as a malformed route. `invocationAdmission.ts` says exactly this in
  // its own docstring: two copies would be two answers, and the copy that
  // drifted would be the one guarding a write.
  const admitted = await admitBitbucketEntryInvocation({
    instance: input.instance,
    localRef: input.localRef,
    lastKnownLocator: input.lastKnownLocator,
  }, runtime);
  if (!admitted.ok) {
    return { kind: 'unresolved', localRef: input.localRef, failure: admitted.failure };
  }

  // The viewer read, the pull-request read, the projection and the returned-ref check all belong to
  // the one entry-observation owner, which the mutations reach for their currentness and confirming
  // reads. Only an exact detail get also reads builds, overlapped here with observation.
  const [observation, builds] = await Promise.all([
    observeBitbucketEntry({
      client: admitted.client,
      route: admitted.route,
      localRef: input.localRef,
      ...(runtime.signal === undefined ? {} : { signal: runtime.signal }),
    }),
    readBitbucketBuildsPage({ route: admitted.route, position: { kind: 'first' } }, {
      client: admitted.client,
      ...(runtime.signal === undefined ? {} : { signal: runtime.signal }),
    }),
  ]);
  if (observation.kind !== 'present') return observation;

  const fact = buildBitbucketBuildFact(builds.ok ? builds.value.rollup : null);
  const baseOid = readBitbucketCommitOid(observation.snapshot.reviewRevision?.baseSha);
  const headOid = readBitbucketCommitOid(observation.snapshot.reviewRevision?.headSha);
  const present = baseOid === null || headOid === null ? observation : { ...observation,
    comparisonSource: buildBitbucketComparisonSource({ instance: input.instance, localRef: input.localRef,
      lastKnownLocator: input.lastKnownLocator, repositoryKey: admitted.route.repositoryKey, revision: { baseOid, headOid } }) };
  return fact === null ? present : {
    ...present,
    snapshot: { ...observation.snapshot, facts: [...observation.snapshot.facts, fact] },
  };
}
