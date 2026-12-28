import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
  fitActionResultPageV1,
  fitActionResultSequenceV1,
} from '@happier-dev/triage-sources/projection/actionResultSequence';
import {
  createBoundedInvocation,
} from '@happier-dev/triage-sources/runtime';
import type {
  TriageConfiguredSourceInstanceV1,
  TriageSourceEntryLocalRefV1,
  TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import { AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../azureDevopsContracts.js';
import { resolveAzureConfiguredOrigin } from './configuration.js';
import {
  AzureCommitsInputV1Schema,
  AzureIterationChangesInputV1Schema,
  AzureIterationsInputV1Schema,
  AzurePoliciesInputV1Schema,
  AzureThreadsInputV1Schema,
  type AzureCommitsResultV1,
  type AzureIterationChangesResultV1,
  type AzureIterationsResultV1,
  type AzurePoliciesResultV1,
  type AzureThreadsResultV1,
} from './detail/contracts.js';
import { readAzureComparison } from './detail/comparison.js';
import {
  AZURE_CHANGES_PAGE_SIZE_V1,
  readAzureCommitsPage,
  readAzureIterationChangesPage,
  readAzureIterations,
  readAzurePoliciesSurface,
  readAzureThreads,
  type AzureDetailReadDependenciesV1,
} from './detail/reads.js';
import { createAzureSourceFailure, projectAzureSourceFailure } from './failureProjection.js';
import { toAzureTransport } from './invocation.js';
import { parseAzureEntryLocalRef } from './localRef.js';
import { projectAzurePullRequestLocator } from './observation.js';
import {
  authorizeClient,
  readAzurePullRequestLocatorRoute,
  rereadAzurePullRequest,
  type AzurePullRequestScope,
} from './operations.js';
import type { AzureDevOpsApiClient, AzurePullRequestRow } from './types.js';

/**
 * The five bound source-native Azure DevOps detail operations.
 *
 * Each is the whole vertical for one Action invocation: it validates the
 * published input, resolves the configured origin through the SAME rule `scan`
 * and `get` use, proves the local ref against that base, reauthorizes that exact
 * account inside one request closure, and shapes the result into the published
 * contract. It owns no registry, no cache, and no second route authority, and it
 * writes no configured state.
 *
 * `readIterations` is deliberately its own operation rather than a step inside
 * `Files` and `Activity`. The detail root invokes it once and hands the same
 * projection to both tabs, so the two can never disagree about which iteration
 * is current — which is exactly what two independent iteration readers would
 * eventually do.
 */

export { AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS } from './detail/contracts.js';

/**
 * How long one mounted detail read may take before this source stops waiting.
 *
 * The resource it protects is a panel a person is looking at. Azure accepts a
 * request and then, on a stalled connection, neither answers nor fails, so
 * without a bound of our own the tab shows its loading state until the mount is
 * torn down — an outcome the reader cannot retry, cannot report, and cannot
 * distinguish from a very slow provider. `CONTRACT.md` §5.2 puts that bound on
 * the source: Triage owns deadlines only for the `listInstances`, `scan` and
 * `get` invocations it starts, and it neither supplies nor decides this one.
 *
 * It bounds the whole invocation rather than each request, because that is what
 * the reader experiences: `readPolicies` makes several calls behind one panel,
 * and three separately-bounded calls would let the panel wait three times as
 * long as the number here.
 */
function invalidInput(): TriageSourceFailureV1 {
  return createAzureSourceFailure({
    class: 'unsupportedContract',
    code: 'azure-devops/detail-input-invalid',
    detail: 'This Azure DevOps detail input is not the published V1 shape.',
  });
}

function undecodableConfiguration(): TriageSourceFailureV1 {
  return createAzureSourceFailure({
    class: 'unsupportedContract',
    code: 'azure-devops/configuration-undecodable',
    detail: 'This Azure DevOps configured-instance token was not produced by this source.',
  });
}

function entryOutsideInstance(): TriageSourceFailureV1 {
  return createAzureSourceFailure({
    class: 'unsupportedContract',
    code: 'azure-devops/entry-outside-configured-instance',
    detail: 'This entry reference was not derived from this configured Azure DevOps base.',
  });
}

function malformedPullRequest(): TriageSourceFailureV1 {
  return createAzureSourceFailure({
    class: 'unsupportedContract',
    code: 'azure-devops/malformed-pull-request',
    detail: 'Azure DevOps returned a pull request this source could not route or map.',
  });
}

function iterationsUnavailable(supportsIterations: boolean | null): TriageSourceFailureV1 {
  return createAzureSourceFailure({
    class: 'unsupportedContract',
    code: supportsIterations === false
      ? 'azure-devops/iterations-unsupported'
      : 'azure-devops/iteration-support-unknown',
    detail: supportsIterations === false
      ? 'This Azure DevOps pull request explicitly does not support iteration reads.'
      : 'Azure DevOps did not declare whether this pull request supports iteration reads.',
  });
}

function unavailable(failure: TriageSourceFailureV1): Readonly<{
  kind: 'unavailable';
  failure: TriageSourceFailureV1;
}> {
  return Object.freeze({ kind: 'unavailable' as const, failure });
}

type AuthorizedInvocation =
  | Readonly<{
    ok: true;
    address: Readonly<{ project: string; repositoryId: string; pullRequestId: number }>;
    client: AzureDevOpsApiClient;
    dependencies: AzureDetailReadDependenciesV1;
    origin: NonNullable<ReturnType<typeof resolveAzureConfiguredOrigin>>;
    localRef: TriageSourceEntryLocalRefV1;
    route: NonNullable<ReturnType<typeof readAzurePullRequestLocatorRoute>>;
    signal: AbortSignal;
    dispose(): void;
  }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>;

type PullRequestProof =
  | Readonly<{ ok: true; row: AzurePullRequestRow; scope: AzurePullRequestScope }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>;

type AdmittedInvocation =
  | Readonly<{
    ok: true;
    address: Readonly<{ project: string; repositoryId: string; pullRequestId: number }>;
    client: AzureDevOpsApiClient;
    dependencies: AzureDetailReadDependenciesV1;
    row: AzurePullRequestRow;
    scope: AzurePullRequestScope;
    dispose(): void;
  }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>;

/**
 * Authorizes one detail invocation against the exact configured base and parses its locator route.
 *
 * Subresource reads whose route is fully determined by the parsed `address` overlap
 * `proveAzureDetailPullRequest` with the read-only subresource GET and discard the subresource
 * response if the pull-request proof fails.
 */
async function authorizeAzureDetailInvocation(
  request: Readonly<{
    instance: TriageConfiguredSourceInstanceV1;
    localRef: TriageSourceEntryLocalRefV1;
    routingToken: string;
  }>,
  context: PluginAccountActionContext,
): Promise<AuthorizedInvocation> {
  const origin = resolveAzureConfiguredOrigin(request.instance.configuration);
  if (origin === null) return { ok: false, failure: undecodableConfiguration() };

  const address = parseAzureEntryLocalRef(request.localRef, origin);
  if (address === null) return { ok: false, failure: entryOutsideInstance() };
  const route = readAzurePullRequestLocatorRoute({
    origin,
    locator: { v: 1, routingToken: request.routingToken },
    pullRequestId: address.pullRequestId,
  });
  if (route === null) return { ok: false, failure: entryOutsideInstance() };

  // The same authorization owner `scan` and `get` use. Detail does not read viewer identity, but it
  // does perform the exact locator-authorized pull-request read below: that read is the currentness
  // and identity gate for every subresource request.
  // One bound for the whole invocation, installed before the first provider
  // boundary so account materialization is inside it too: a connection that
  // hangs while the credential is being materialized strands the panel exactly
  // as a hanging read does.
  const bounded = createBoundedInvocation({
    callerSignal: context.signal,
  });

  const authorized = await authorizeClient({
    services: {
      connectedAccounts: context.services.connectedAccounts,
      transport: toAzureTransport(context.services.http, bounded.signal),
      now: () => Date.now(),
    },
    instance: request.instance,
    origin,
    signal: bounded.signal,
  });
  if (!authorized.ok) {
    bounded.dispose();
    return { ok: false, failure: authorized.failure };
  }

  return {
    ok: true,
    dispose: bounded.dispose,
    address: {
      project: route.project,
      repositoryId: route.repositoryId,
      pullRequestId: route.pullRequestId,
    },
    client: authorized.client,
    dependencies: Object.freeze({ client: authorized.client, signal: bounded.signal }),
    origin,
    localRef: request.localRef,
    route,
    signal: bounded.signal,
  };
}

async function proveAzureDetailPullRequest(
  authorized: Extract<AuthorizedInvocation, { ok: true }>,
): Promise<PullRequestProof> {
  const exact = await rereadAzurePullRequest({
    client: authorized.client,
    origin: authorized.origin,
    localRef: authorized.localRef,
    route: authorized.route,
    signal: authorized.signal,
  });
  if (exact.kind !== 'resolved') {
    return {
      ok: false,
      failure: exact.kind === 'unavailable' ? exact.failure : malformedPullRequest(),
    };
  }
  return { ok: true, row: exact.row, scope: exact.scope };
}

/**
 * Admits one detail invocation against the exact configured base.
 *
 * The locator is decoded by the same owner `get` uses, then one exact pull-request read proves its
 * returned repository GUID/number against the public ref before any subresource is addressed.
 * A ref minted against a different deployment or a stale/unusable locator therefore cannot route
 * through this instance. The account is rematerialized on every invocation and grants no standing
 * authority.
 */
async function admitAzureDetailInvocation(
  request: Readonly<{
    instance: TriageConfiguredSourceInstanceV1;
    localRef: TriageSourceEntryLocalRefV1;
    routingToken: string;
  }>,
  context: PluginAccountActionContext,
): Promise<AdmittedInvocation> {
  const authorized = await authorizeAzureDetailInvocation(request, context);
  if (!authorized.ok) return authorized;
  const proof = await proveAzureDetailPullRequest(authorized);
  if (!proof.ok) {
    authorized.dispose();
    return proof;
  }
  return {
    ok: true,
    dispose: authorized.dispose,
    address: authorized.address,
    client: authorized.client,
    dependencies: authorized.dependencies,
    row: proof.row,
    scope: proof.scope,
  };
}

/* ---------------------------------------------------------------- iterations */

/**
 * The one shared iteration read of a mounted detail body.
 *
 * `Activity` and `Files` consume its projection; neither reads the list again.
 * A `currentIterationId` is published only when Azure returned a real 1-based
 * iteration, so nothing downstream can path-address iteration `0`.
 */
export async function readAzureDevOpsIterations(
  input: unknown,
  context: PluginAccountActionContext,
): Promise<AzureIterationsResultV1> {
  const parsed = AzureIterationsInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(invalidInput());

  const authorized = await authorizeAzureDetailInvocation({
    instance: parsed.data.instance,
    localRef: parsed.data.localRef,
    routingToken: parsed.data.routingToken,
  }, context);
  if (!authorized.ok) return unavailable(authorized.failure);
  try {
  const [proof, read] = await Promise.all([
    proveAzureDetailPullRequest(authorized),
    readAzureIterations(authorized.address, authorized.dependencies),
  ]);
  if (!proof.ok) return unavailable(proof.failure);
  if (proof.row.supportsIterations !== true) {
    return unavailable(iterationsUnavailable(proof.row.supportsIterations));
  }
  if (!read.ok) return unavailable(projectAzureSourceFailure(read.failure));

  const { currentIterationId } = read.value;
  return fitActionResultSequenceV1(read.value.rows, (rows, omittedByEnvelope) => Object.freeze({
    kind: 'iterations' as const,
    rows,
    ...(currentIterationId === null ? {} : { currentIterationId }),
    omittedRowCount: read.value.omittedRowCount + omittedByEnvelope,
    projectionTruncated: read.value.projectionTruncated || omittedByEnvelope > 0,
  })).result;
  } finally { authorized.dispose(); }
}

/* ------------------------------------------------------------------- commits */

/** One page of the pull request's commits, positioned only by Azure's own token. */
export async function listAzureDevOpsCommits(
  input: unknown,
  context: PluginAccountActionContext,
): Promise<AzureCommitsResultV1> {
  const parsed = AzureCommitsInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(invalidInput());

  const authorized = await authorizeAzureDetailInvocation({
    instance: parsed.data.instance,
    localRef: parsed.data.localRef,
    routingToken: parsed.data.routingToken,
  }, context);
  if (!authorized.ok) return unavailable(authorized.failure);
  try {
  const [proof, read] = await Promise.all([
    proveAzureDetailPullRequest(authorized),
    readAzureCommitsPage({
      ...authorized.address,
      continuationToken: parsed.data.continuationToken ?? null,
    }, authorized.dependencies),
  ]);
  if (!proof.ok) return unavailable(proof.failure);
  if (!read.ok) return unavailable(projectAzureSourceFailure(read.failure));

  const continuationToken = read.value.continuationToken ?? undefined;
  return fitActionResultPageV1(
    read.value.rows,
    continuationToken,
    (
      rows: typeof read.value.rows,
      omittedByEnvelope: number,
      fittedContinuationToken: string | undefined,
      continuationOmitted: boolean,
    ) => Object.freeze({
      kind: 'commits' as const,
      rows,
      ...(fittedContinuationToken === undefined
        ? {}
        : { continuationToken: fittedContinuationToken }),
      ...(continuationOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
      omittedRowCount: read.value.omittedRowCount + omittedByEnvelope,
      projectionTruncated: read.value.projectionTruncated || omittedByEnvelope > 0,
    }),
  ).result;
  } finally { authorized.dispose(); }
}

/* --------------------------------------------------------- iteration changes */

/**
 * One page of one iteration's changed files.
 *
 * The window advances only through the `nextSkip`/`nextTop` Azure issued for the
 * previous page. A caller that supplies neither starts at the beginning; a
 * caller that computed its own offset is not expressible, because this operation
 * never adds to the one it was given.
 */
export async function listAzureDevOpsIterationChanges(
  input: unknown,
  context: PluginAccountActionContext,
): Promise<AzureIterationChangesResultV1> {
  const parsed = AzureIterationChangesInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(invalidInput());

  const authorized = await authorizeAzureDetailInvocation({
    instance: parsed.data.instance,
    localRef: parsed.data.localRef,
    routingToken: parsed.data.routingToken,
  }, context);
  if (!authorized.ok) return unavailable(authorized.failure);
  try {
  if ('comparison' in parsed.data) {
    const { comparison } = parsed.data;
    const proof = await proveAzureDetailPullRequest(authorized);
    if (!proof.ok) return unavailable(proof.failure);
    // The proof read refuses a pull request whose own repository key is not this routing token.
    const repository = parsed.data.routingToken;
    if (comparison === 'head') {
      const headOid = proof.row.lastMergeSourceCommitId;
      return headOid === null ? unavailable(malformedPullRequest()) : { kind: 'pullRequestHead', headOid,
        locator: { providerId: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID, repository, number: proof.row.pullRequestId } };
    }
    const revision = comparison === true
      ? { baseOid: proof.row.lastMergeTargetCommitId, headOid: proof.row.lastMergeSourceCommitId }
      : comparison;
    if (!revision.baseOid || !revision.headOid) return unavailable(malformedPullRequest());
    return await readAzureComparison({
      address: authorized.address, repository, row: proof.row,
      revision: { baseOid: revision.baseOid, headOid: revision.headOid },
      url: projectAzurePullRequestLocator(repository, proof.scope.repository.webUrl, String(proof.row.pullRequestId)).webUrl,
    }, authorized.dependencies);
  }
  const { iterationId } = parsed.data;
  const [proof, read] = await Promise.all([
    proveAzureDetailPullRequest(authorized),
    readAzureIterationChangesPage({
      ...authorized.address,
      iterationId,
      skip: 'skip' in parsed.data ? parsed.data.skip : 0,
      top: 'top' in parsed.data ? parsed.data.top : AZURE_CHANGES_PAGE_SIZE_V1,
    }, authorized.dependencies),
  ]);
  if (!proof.ok) return unavailable(proof.failure);
  if (!read.ok) return unavailable(projectAzureSourceFailure(read.failure));

  const { next } = read.value;
  return fitActionResultSequenceV1(read.value.rows, (rows, omittedByEnvelope) => Object.freeze({
    kind: 'iterationChanges' as const,
    iterationId,
    rows,
    // Present together or absent together: half a position is an offset the
    // caller would have to complete by guessing.
    ...(next === null ? {} : { nextSkip: next.nextSkip, nextTop: next.nextTop }),
    omittedRowCount: read.value.omittedRowCount + omittedByEnvelope,
    projectionTruncated: read.value.projectionTruncated || omittedByEnvelope > 0,
  })).result;
  } finally { authorized.dispose(); }
}

/* ------------------------------------------------------------------ policies */

/**
 * The pull request's statuses and policy evaluations.
 *
 * The pull request itself is read first because policy evaluations are
 * PROJECT-scoped: their route needs the project this pull request lives in, and
 * that fact exists only in the pull-request body. Guessing it from the
 * configured base would address another project's policies.
 */
export async function readAzureDevOpsPolicies(
  input: unknown,
  context: PluginAccountActionContext,
): Promise<AzurePoliciesResultV1> {
  const parsed = AzurePoliciesInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(invalidInput());

  const admitted = await admitAzureDetailInvocation({
    instance: parsed.data.instance,
    localRef: parsed.data.localRef,
    routingToken: parsed.data.routingToken,
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);
  try {

  const read = await readAzurePoliciesSurface({
    ...admitted.address,
    projectId: admitted.scope.projectId,
  }, admitted.dependencies);
  if (!read.ok) return unavailable(projectAzureSourceFailure(read.failure));

  const candidates = Object.freeze([
    ...read.value.statuses.map((value) => Object.freeze({ kind: 'status' as const, value })),
    ...read.value.evaluations.map((value) => Object.freeze({ kind: 'evaluation' as const, value })),
  ]);
  return fitActionResultSequenceV1(candidates, (included) => {
    const statuses = included
      .filter((candidate) => candidate.kind === 'status')
      .map((candidate) => candidate.value);
    const evaluations = included
      .filter((candidate) => candidate.kind === 'evaluation')
      .map((candidate) => candidate.value);
    const omittedByEnvelope = candidates.length - included.length;
    return Object.freeze({
      kind: 'policies' as const,
      statuses,
      evaluations,
      evaluationsPartial: read.value.evaluationsPartial,
      omittedRowCount: read.value.omittedRowCount + omittedByEnvelope,
      projectionTruncated: read.value.projectionTruncated || omittedByEnvelope > 0,
    });
  }).result;
  } finally { admitted.dispose(); }
}

/* ------------------------------------------------------------------- threads */

/**
 * Every review thread on the pull request, in one read.
 *
 * The documented endpoint returns them all and publishes no cursor, so this
 * result carries none. The reader's 18-thread and 2-reply windows are local
 * over this one response.
 */
export async function readAzureDevOpsThreads(
  input: unknown,
  context: PluginAccountActionContext,
): Promise<AzureThreadsResultV1> {
  const parsed = AzureThreadsInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(invalidInput());

  const { iteration, baseIteration } = parsed.data;
  // A lens is a comparison: one half alone is not a narrower query, it is a
  // broken one, so a partial lens is refused before any provider request.
  if ((iteration === undefined) !== (baseIteration === undefined)) {
    return unavailable(invalidInput());
  }

  const authorized = await authorizeAzureDetailInvocation({
    instance: parsed.data.instance,
    localRef: parsed.data.localRef,
    routingToken: parsed.data.routingToken,
  }, context);
  if (!authorized.ok) return unavailable(authorized.failure);
  try {
  const [proof, read] = await Promise.all([
    proveAzureDetailPullRequest(authorized),
    readAzureThreads({
      ...authorized.address,
      iterationLens: iteration === undefined || baseIteration === undefined
        ? null
        : { iteration, baseIteration },
    }, authorized.dependencies),
  ]);
  if (!proof.ok) return unavailable(proof.failure);
  if (!read.ok) return unavailable(projectAzureSourceFailure(read.failure));

  return fitActionResultSequenceV1(read.value.rows, (rows, omittedByEnvelope) => Object.freeze({
    kind: 'threads' as const,
    rows,
    omittedRowCount: read.value.omittedRowCount + omittedByEnvelope,
    projectionTruncated: read.value.projectionTruncated || omittedByEnvelope > 0,
  })).result;
  } finally { authorized.dispose(); }
}
