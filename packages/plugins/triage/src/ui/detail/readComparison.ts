import type { PluginUiHostApi, PluginUiTargetedContributionOperationV1 } from '@happier-dev/plugin-sdk/ui';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { TriageGetResultV1Schema, triageTaskStatusCategoryV1, type TriageDetailSurfaceInputV1, type TriageEntryRefV1, type TriageEntryLocatorV1 } from '@happier-dev/triage-protocol/v1';

import { triageExactReadContentWithheldError } from '../../sourceResourceFailure.js';

type SourceRead = Readonly<{
  host: Pick<PluginUiHostApi, 'executeAction'>;
  read?: Readonly<{ operation: Pick<PluginUiTargetedContributionOperationV1, 'action'>; instance: TriageDetailSurfaceInputV1['instance'] }>;
  entryRef: TriageEntryRefV1;
  lastKnownLocator?: TriageEntryLocatorV1;
  signal?: AbortSignal;
}>;

async function readTriageExactSource(input: SourceRead, summaryOnly = false) {
  if (!input.read || input.signal?.aborted) return undefined;
  const { entryRef: entry, read } = input;
  const localRef = { kindId: entry.kindId, collisionScope: entry.collisionScope, entryId: entry.entryId };
  const result = TriageGetResultV1Schema.safeParse(await input.host.executeAction(read.operation.action, {
    v: 1, instance: read.instance, localRef,
    ...(summaryOnly ? { summaryOnly } : {}),
    ...(input.lastKnownLocator === undefined ? {} : { lastKnownLocator: input.lastKnownLocator }),
  }, input.signal ? { signal: input.signal } : undefined));
  if (input.signal?.aborted || !result.success || !pluginJsonValuesEqual(result.data.localRef, localRef)) return undefined;
  if (result.data.kind === 'present_content_withheld') throw triageExactReadContentWithheldError(result.data.reason);
  if (result.data.kind === 'unresolved') throw result.data.failure;
  return result.data.kind === 'present' ? result.data : undefined;
}

/** Read transient comparison evidence only through the selected source's admitted get operation. */
export async function readTriageComparisonSource(input: SourceRead) {
  return (await readTriageExactSource(input))?.comparisonSource;
}

export async function readTriageStoryIssueState(input: SourceRead): Promise<'open' | 'closed' | 'unknown'> {
  const state = (await readTriageExactSource(input, true))?.snapshot.state;
  if (state === undefined) return 'unknown';
  const category = triageTaskStatusCategoryV1(state);
  if (category === 'completed' || category === 'canceled') return 'closed';
  return state.presentation === 'active' ? 'open' : 'unknown';
}
