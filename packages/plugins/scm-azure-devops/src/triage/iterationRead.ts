import { readAzureCollectionRows, readCommitId, readPositiveInt, readRecord } from './decode.js';
import { createAzureDevOpsFailure } from './failures.js';
import type { AzureDevOpsApiClient, AzureDevOpsFailure } from './types.js';

export type AzureIterationRow = Readonly<{
  id: number;
  raw: Readonly<Record<string, unknown>>;
}>;

/** Find the native iteration for a recorded target and source commit pair. */
export function selectAzureComparisonIteration(
  rows: readonly AzureIterationRow[],
  revision: Readonly<{ baseOid: string; headOid: string }>,
  allowHeadOnly = false,
): AzureIterationRow | undefined {
  const headOid = revision.headOid.toLowerCase();
  const baseOid = revision.baseOid.toLowerCase();
  let latestHead: AzureIterationRow | undefined;
  let latestPair: AzureIterationRow | undefined;
  for (const candidate of rows) {
    if (readCommitId(candidate.raw.sourceRefCommit)?.toLowerCase() !== headOid) continue;
    if (!latestHead || candidate.id > latestHead.id) latestHead = candidate;
    if (readCommitId(candidate.raw.targetRefCommit)?.toLowerCase() === baseOid
      && (!latestPair || candidate.id > latestPair.id)) {
      latestPair = candidate;
    }
  }
  return latestPair ?? (allowHeadOnly ? latestHead : undefined);
}

type AzureIterationObservation = Readonly<{
  rows: readonly AzureIterationRow[];
  current: Readonly<{
    id: number;
    comparison: Readonly<{ base: string | null; head: string | null }>;
  }> | null;
  omittedRowCount: number;
}>;

/** Azure uses a positive iteration id for each source update. Zero is the comparison baseline. */
export async function readAzureIterationObservation(
  address: Readonly<{ project: string; repositoryId: string; pullRequestId: number }>,
  { client, signal }: Readonly<{ client: AzureDevOpsApiClient; signal: AbortSignal }>,
): Promise<Readonly<{ ok: true; value: AzureIterationObservation }> | Readonly<{ ok: false; failure: AzureDevOpsFailure }>> {
  const response = await client.request({ route: { resource: 'iterations', ...address }, signal });
  if (!response.ok) return response;
  const candidates = readAzureCollectionRows(response.body);
  if (candidates === null) {
    return { ok: false, failure: createAzureDevOpsFailure({
      failureClass: 'malformedResponse', detail: 'Azure DevOps returned an unusable iteration collection.',
    }) };
  }

  const rows: AzureIterationRow[] = [];
  let highest: AzureIterationRow | null = null;
  for (const candidate of candidates) {
    const raw = readRecord(candidate);
    if (raw === null) continue;
    const id = readPositiveInt(raw.id);
    if (id === null) continue;
    const iteration = { id, raw };
    rows.push(iteration);
    if (highest === null || id > highest.id) highest = iteration;
  }

  return { ok: true, value: {
    rows,
    omittedRowCount: candidates.length - rows.length,
    current: highest === null ? null : {
      id: highest.id,
      comparison: { base: readCommitId(highest.raw.commonRefCommit), head: readCommitId(highest.raw.sourceRefCommit) },
    },
  } };
}
