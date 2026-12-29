import * as React from 'react';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';

import { useWorkflowEditorRun } from '../useWorkflowEditorRun';
import { useWorkflowInputProducerReads } from '../useWorkflowTestRunPresentation';

const NO_RESULTS: readonly WorkflowPinnedOutput[] = Object.freeze([]);
type Search = Readonly<{ key: string; index: number; readRunId: string | null; found: readonly WorkflowPinnedOutput[] }>;

/**
 * The last known results of the earlier steps a Test step needs, from this Workflow's own Runs: the inspected Run first,
 * then what the shown test already used, then the other recent Runs, newest first. One Run is read at a time, and only
 * until every needed result is known.
 */
export function useWorkflowTestStepResults(input: Readonly<{
  enabled: boolean;
  needed: readonly WorkflowInvocationPathV1[];
  runIds: readonly string[];
  retained: readonly WorkflowPinnedOutput[] | undefined;
  lifetime: ServerAccountScopeLifetime | null;
}>): Readonly<{ results: readonly WorkflowPinnedOutput[]; searching: boolean }> {
  const { needed, runIds, retained, lifetime } = input;
  const searchKey = JSON.stringify([needed, runIds]);
  const [state, setState] = React.useState<Search>({ key: searchKey, index: 0, readRunId: null, found: NO_RESULTS });
  const search: Search = state.key === searchKey ? state : { key: searchKey, index: 0, readRunId: null, found: NO_RESULTS };
  const results = React.useMemo(() => {
    const known = [...search.found, ...retained ?? NO_RESULTS];
    return needed.flatMap(path => known.find(result => sameStrictJsonValue(result.occurrencePath, path)) ?? []);
  }, [needed, retained, search.found]);
  // The inspected Run is read even when the shown test already knows every result: its own results are newer.
  const settledResults = search.index === 0 ? search.found : results;
  const runId = input.enabled && settledResults.length < needed.length ? runIds[search.index] ?? null : null;
  const run = useWorkflowEditorRun(runId, lifetime);
  const visitProducerPaths = React.useCallback((read: (path: WorkflowInvocationPathV1) => unknown) => {
    for (const path of needed) read(path);
  }, [needed]);
  const { progress, completed, opening } = useWorkflowInputProducerReads({ enabled: runId !== null, runId,
    definition: run.detail?.definition ?? null, history: run.history, lifetime, visitProducerPaths });
  const { pending, failure } = run.history;
  const settled = search.readRunId === runId && !pending && (failure !== null || (run.detail !== undefined && !opening));
  React.useEffect(() => {
    if (runId === null) return;
    // A Run's read starts with this commit: only what it answers later decides that a result is absent.
    if (search.readRunId !== runId) setState({ ...search, readRunId: runId });
    if (!settled) return;
    const known = new Set(settledResults.map(result => JSON.stringify(result.occurrencePath)));
    const found = needed.flatMap(path => {
      const key = JSON.stringify(path);
      const output = completed.has(key) && !known.has(key) ? progress.get(key)?.result : undefined;
      return output === undefined ? [] : [{ occurrencePath: path, output }];
    });
    setState({ ...search, index: search.index + 1, readRunId: null, found: [...search.found, ...found] });
  }, [completed, needed, progress, runId, search, settled, settledResults]);
  return { results, searching: runId !== null };
}
