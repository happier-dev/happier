import * as React from 'react';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';

import { useWorkflowEditorRun } from '../useWorkflowEditorRun';
import { useWorkflowInputProducerReads, type ReadWorkflowInputProducer } from '../useWorkflowTestRunPresentation';
import type { WorkflowTestStepResultRead } from './workflowStepOccurrence';

type ProducerResult = Readonly<{ occurrencePath: WorkflowInvocationPathV1; output: WorkflowPinnedOutput['output'] | undefined }>;
const NO_RESULTS: readonly ProducerResult[] = Object.freeze([]);
type Search = Readonly<{ key: string; index: number; readRunId: string | null; found: readonly ProducerResult[] }>;

/**
 * The last known results of the earlier steps a Test step needs, from this Workflow's own Runs: the inspected Run first,
 * then what the shown test already used, then the other recent Runs, newest first. One Run is read at a time, and only
 * until every needed result is known.
 */
export function useWorkflowTestStepResults(input: Readonly<{
  enabled: boolean;
  needed: readonly WorkflowTestStepResultRead[];
  runIds: readonly string[];
  retained: readonly WorkflowPinnedOutput[] | undefined;
  lifetime: ServerAccountScopeLifetime | null;
}>): Readonly<{
  results: readonly WorkflowPinnedOutput[];
  searching: boolean;
  unavailable: Readonly<{ failure: unknown; retry: () => void }> | null;
}> {
  const { needed, runIds, retained, lifetime } = input;
  const searchKey = JSON.stringify([needed, runIds]);
  const [state, setState] = React.useState<Search>({ key: searchKey, index: 0, readRunId: null, found: NO_RESULTS });
  const search: Search = state.key === searchKey ? state : { key: searchKey, index: 0, readRunId: null, found: NO_RESULTS };
  const knownResults = React.useMemo(() => {
    const known = [...search.found, ...retained ?? NO_RESULTS];
    return needed.flatMap(({ occurrencePath }) => known.find(result => sameStrictJsonValue(result.occurrencePath, occurrencePath)) ?? []);
  }, [needed, retained, search.found]);
  // The inspected Run is read even when the shown test already knows every result: its own results are newer.
  const settledResults = search.index === 0 ? search.found : knownResults;
  const results = React.useMemo(() => knownResults.flatMap(({ occurrencePath, output }) =>
    output === undefined ? [] : [{ occurrencePath, output }]), [knownResults]);
  const unresolved = React.useMemo(() => {
    const settledPaths = new Set(settledResults.map(result => JSON.stringify(result.occurrencePath)));
    return needed.filter(({ occurrencePath }) => !settledPaths.has(JSON.stringify(occurrencePath)));
  }, [needed, settledResults]);
  const runId = input.enabled && unresolved.length > 0 ? runIds[search.index] ?? null : null;
  const run = useWorkflowEditorRun(runId, lifetime);
  const visitProducerPaths = React.useCallback((read: ReadWorkflowInputProducer) => {
    for (const { occurrencePath, requireCompletedLoop } of unresolved) read(occurrencePath, requireCompletedLoop);
  }, [unresolved]);
  const { progress, lifecycleByPath, opening } = useWorkflowInputProducerReads({ enabled: runId !== null, runId,
    definition: run.detail?.definition ?? null, history: run.history, lifetime, visitProducerPaths });
  const { pending, failure, retry } = run.history;
  const answered = search.readRunId === runId && !pending;
  const unavailable = runId !== null && answered && failure !== null ? { failure, retry } : null;
  const settled = answered && failure === null && run.detail !== undefined && !opening;
  React.useEffect(() => {
    if (runId === null) return;
    // A Run's read starts with this commit: only what it answers later decides that a result is absent.
    if (search.readRunId !== runId) setState({ ...search, readRunId: runId });
    if (!settled) return;
    const found = unresolved.flatMap(({ occurrencePath }) => {
      const key = JSON.stringify(occurrencePath);
      const lifecycle = lifecycleByPath.get(key);
      const output = lifecycle === 'completed' ? progress.get(key)?.result : undefined;
      // A failed occurrence settles this producer without replacing it with an older success.
      return lifecycle === 'failed' || output !== undefined ? [{ occurrencePath, output }] : [];
    });
    setState({ ...search, index: search.index + 1, readRunId: null, found: [...search.found, ...found] });
  }, [lifecycleByPath, progress, runId, search, settled, unresolved]);
  return { results, searching: runId !== null && unavailable === null, unavailable };
}
