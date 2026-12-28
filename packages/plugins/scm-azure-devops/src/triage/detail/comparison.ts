import { fitActionResultSequenceV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import type { TriageConfiguredSourceInstanceV1, TriageSourceEntryLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { AZURE_DEVOPS_PLUGIN_ID, AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../azureDevopsContracts.js';
import { readCommitId } from '../decode.js';
import { createAzureSourceFailure, projectAzureSourceFailure } from '../failureProjection.js';
import { readAzureIterationObservation } from '../iterationRead.js';
import type { AzurePullRequestRow } from '../types.js';
import { AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS, type AzureIterationChangesResultV1 } from './contracts.js';
import type { AzureProjectedChangedFileRowV1 } from './projection.js';
import { AZURE_CHANGES_PAGE_SIZE_V1, readAzureIterationChangesPage, type AzureDetailReadDependenciesV1 } from './reads.js';

const FULL_COMMIT = /^[a-f0-9]{40}$/;

type Revision = Readonly<{ baseOid: string; headOid: string }>;

/** The comparison a Review of this pull request captures, or null while Azure DevOps names no exact commits. */
export function buildAzureComparisonSource(input: Readonly<{
  instance: TriageConfiguredSourceInstanceV1;
  localRef: TriageSourceEntryLocalRefV1;
  repository: string;
  routingToken: string;
  row: AzurePullRequestRow;
  revision?: Revision;
}>) {
  const { row, localRef: { kindId, collisionScope, entryId } } = input;
  const baseOid = input.revision?.baseOid ?? row.lastMergeTargetCommitId;
  const headOid = input.revision?.headOid ?? row.lastMergeSourceCommitId;
  if (!baseOid || !headOid || !FULL_COMMIT.test(baseOid) || !FULL_COMMIT.test(headOid)) return null;
  return { kind: 'pullRequest' as const, locator: {
    providerId: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID, repository: input.repository, number: row.pullRequestId,
    baseOid, headOid,
    sourceAction: {
      action: { pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges },
      input: { v: 1, instance: input.instance, localRef: { kindId, collisionScope, entryId },
        routingToken: input.routingToken, comparison: { baseOid, headOid } },
    },
  } };
}

function comparisonStatus(changeType: string): string {
  const changes = changeType.split(',').map((change) => change.trim());
  if (changes.includes('delete')) return 'deleted';
  if (changes.includes('add')) return 'added';
  if (changes.includes('rename')) return 'renamed';
  return changes.includes('edit') ? 'modified' : changeType;
}

/** Prefer the recorded source and target pair. A moving target may have no iteration of its own. */
export async function readAzureComparisonIteration(
  address: Parameters<typeof readAzureIterationObservation>[0],
  revision: Revision,
  dependencies: AzureDetailReadDependenciesV1,
) {
  const iterations = await readAzureIterationObservation(address, dependencies);
  if (!iterations.ok) return { kind: 'unavailable' as const, failure: projectAzureSourceFailure(iterations.failure) };
  const headOid = revision.headOid.toLowerCase();
  const baseOid = revision.baseOid.toLowerCase();
  let latestHead: (typeof iterations.value.rows)[number] | undefined;
  let latestPair: typeof latestHead;
  for (const candidate of iterations.value.rows) {
    if (readCommitId(candidate.raw.sourceRefCommit)?.toLowerCase() !== headOid) continue;
    if (!latestHead || candidate.id > latestHead.id) latestHead = candidate;
    if (readCommitId(candidate.raw.targetRefCommit)?.toLowerCase() === baseOid
      && (!latestPair || candidate.id > latestPair.id)) {
      latestPair = candidate;
    }
  }
  const iteration = latestPair ?? latestHead;
  const beforeOid = iteration && readCommitId(iteration.raw.commonRefCommit)?.toLowerCase();
  if (!iteration || !beforeOid || !FULL_COMMIT.test(beforeOid)) return { kind: 'missing' as const };
  return { kind: 'recorded' as const, id: iteration.id, beforeOid };
}

/**
 * Every file between two exact commits, from the iteration Azure DevOps recorded for that head.
 * Azure DevOps publishes no patch text; the checkout that holds both commits supplies it.
 */
export async function readAzureComparison(input: Readonly<{
  address: Readonly<{ project: string; repositoryId: string; pullRequestId: number }>;
  repository: string;
  row: AzurePullRequestRow;
  revision: Revision;
  /** The entry's own link: a Review's findings are matched to the pull request by it. */
  url: string | undefined;
}>, dependencies: AzureDetailReadDependenciesV1): Promise<AzureIterationChangesResultV1> {
  const { address, revision, row } = input;
  const iteration = await readAzureComparisonIteration(address, revision, dependencies);
  if (iteration.kind === 'unavailable') return iteration;
  if (iteration.kind === 'missing') {
    return { kind: 'unavailable', failure: createAzureSourceFailure({
      class: 'unsupportedContract', code: 'azure-devops/comparison-iteration-unavailable',
      detail: 'Azure DevOps has no iteration for the reviewed commit.',
    }) };
  }

  const files: AzureProjectedChangedFileRowV1[] = [];
  let omitted = 0;
  let position = { nextSkip: 0, nextTop: AZURE_CHANGES_PAGE_SIZE_V1 };
  for (;;) {
    const page = await readAzureIterationChangesPage(
      { ...address, iterationId: iteration.id, skip: position.nextSkip, top: position.nextTop }, dependencies,
    );
    if (!page.ok) return { kind: 'unavailable', failure: projectAzureSourceFailure(page.failure) };
    files.push(...page.value.rows.filter((file) => !file.isFolder));
    omitted += page.value.omittedRowCount;
    // A position that does not move forward would read the same files forever.
    if (page.value.next === null || page.value.next.nextSkip <= position.nextSkip) break;
    position = page.value.next;
  }

  const rows = files.map((file) => ({
    path: file.path, status: comparisonStatus(file.changeType), diffAvailable: false,
    evidence: { state: 'unavailable' as const, reason: 'provider_patch_missing' },
    ...(file.truncated ? { truncated: true as const } : {}),
  }));
  return fitActionResultSequenceV1(rows, (included, omittedByEnvelope) => {
    const missing = omitted + omittedByEnvelope;
    return {
      kind: 'changedFiles' as const, rows: [...included], omittedRowCount: missing, projectionTruncated: missing > 0,
      comparison: {
        locator: { providerId: AZURE_DEVOPS_SCM_HOSTING_PROVIDER_LOCAL_ID, repository: input.repository, number: row.pullRequestId },
        ...(input.url ? { url: input.url } : {}), ...(row.title ? { title: row.title } : {}),
        beforeOid: iteration.beforeOid, ...revision, totalFileCount: files.length + omitted, enumeratedFileCount: included.length,
        freshness: 'current' as const, inventory: missing > 0 ? 'incomplete' as const : 'complete' as const,
        content: rows.length > 0 ? 'incomplete' as const : 'complete' as const, reasons: [],
      },
    };
  }).result;
}
