import * as React from 'react';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';

import { useWorkflowEditorRun } from '../useWorkflowEditorRun';
import {
  useWorkflowInputProducerReads,
  useWorkflowInputProducerVersions,
  workflowInputProducerVersion,
  type ReadWorkflowInputProducer,
} from '../useWorkflowTestRunPresentation';
import type { WorkflowTestStepResultPlan, WorkflowTestStepResultRead } from './workflowStepOccurrence';

type RunRead = Readonly<{ nextIndex: number }> | Readonly<{ output: JsonValue | undefined }>;
type RecordedRead = RunRead & WorkflowTestStepResultRead & Readonly<{ inspectedVersion: string | undefined }>;
type Search = Readonly<{ key: string; selectedRunId: string | null; reads: ReadonlyMap<string, RecordedRead> }>;
const NO_READS: Search['reads'] = new Map();

type Plan = (read: (path: WorkflowInvocationPathV1) => JsonValue | undefined) => WorkflowTestStepResultPlan;

/**
 * The last known results from this Workflow's own Runs: the inspected Run first,
 * then what the shown Test used, then the other recent Runs, newest first.
 */
export function useWorkflowTestStepResults(input: Readonly<{
  enabled: boolean;
  needed?: readonly WorkflowTestStepResultRead[];
  selection?: Readonly<{ key: string; plan: Plan; pins: readonly WorkflowPinnedOutput[] }>;
  runIds: readonly string[];
  retained: readonly WorkflowPinnedOutput[] | undefined;
  lifetime: ServerAccountScopeLifetime | null;
}>): Readonly<{
  results: readonly WorkflowPinnedOutput[];
  missing: readonly string[];
  searching: boolean;
  unavailable: Readonly<{ failure: unknown; retry: () => void }> | null;
}> {
  const { needed, runIds, retained, selection, lifetime } = input;
  const searchKey = JSON.stringify([needed, selection?.key, runIds]);
  const [state, setState] = React.useState<Search>({ key: searchKey, selectedRunId: null, reads: NO_READS });
  const search: Search = state.key === searchKey ? state : { key: searchKey, selectedRunId: null, reads: NO_READS };
  const inspectedVersions = useWorkflowInputProducerVersions(
    input.enabled ? runIds[0] ?? null : null, lifetime, search.reads,
  );
  const pins = React.useMemo(() => new Map(selection?.pins.map(pin => [JSON.stringify(pin.occurrencePath), pin])), [selection?.pins]);
  const retainedByPath = React.useMemo(() =>
    new Map(retained?.map(result => [JSON.stringify(result.occurrencePath), result])), [retained]);
  const current = React.useCallback((path: WorkflowInvocationPathV1): RunRead => {
    const key = JSON.stringify(path);
    const recorded = search.reads.get(key);
    // A fallback only answers for as long as the inspected occurrence agrees with the original read.
    const read = recorded?.inspectedVersion === inspectedVersions.get(key) ? recorded : undefined;
    const pin = pins.get(key);
    if (pin) return { output: pin.output };
    if (read && 'output' in read) return read;
    const nextIndex = read?.nextIndex ?? 0;
    const previous = retainedByPath.get(key);
    if (previous && (nextIndex > 0 || runIds.length === 0)) return { output: previous.output };
    return { nextIndex };
  }, [inspectedVersions, pins, retainedByPath, runIds.length, search.reads]);
  const plan = React.useMemo(() => selection?.plan(path => {
    const result = current(path);
    return 'output' in result ? result.output : undefined;
  }) ?? { reads: needed ?? [], unresolvedSelectors: [] }, [current, needed, selection]);
  const unresolved = React.useMemo(() => plan.reads.flatMap(read => {
    const result = current(read.occurrencePath);
    return 'nextIndex' in result ? [{ ...read, nextIndex: result.nextIndex }] : [];
  }), [current, plan]);
  // Once an index producer is found, the newly selected item's exact path starts at the newest Run.
  const nextIndex = unresolved.reduce((earliest, read) => Math.min(earliest, read.nextIndex), runIds.length);
  const runId = input.enabled ? runIds[nextIndex] ?? null : null;
  const run = useWorkflowEditorRun(runId, lifetime);
  const runReads = React.useMemo(() => unresolved.filter(read => read.nextIndex === nextIndex), [nextIndex, unresolved]);
  const visitProducerPaths = React.useCallback((read: ReadWorkflowInputProducer) => {
    for (const { occurrencePath, requireCompletedLoop } of runReads) read(occurrencePath, requireCompletedLoop);
  }, [runReads]);
  const { progress, factsByPath, opening } = useWorkflowInputProducerReads({ enabled: runId !== null, runId,
    definition: run.detail?.definition ?? null, history: run.history, lifetime, visitProducerPaths });
  const { pending, failure, retry } = run.history;
  const answered = search.selectedRunId === runId && !pending;
  const unavailable = runId !== null && answered && failure !== null ? { failure, retry } : null;
  const settled = answered && failure === null && run.detail !== undefined && !opening;
  React.useEffect(() => {
    if (runId === null) return;
    if (search.selectedRunId !== runId) {
      setState({ ...search, selectedRunId: runId });
    } else if (settled) {
      const reads = new Map(search.reads);
      for (const { occurrencePath, requireCompletedLoop } of runReads) {
        const key = JSON.stringify(occurrencePath);
        const fact = factsByPath.get(key);
        const inspectedVersion = nextIndex === 0 ? workflowInputProducerVersion(fact) : search.reads.get(key)?.inspectedVersion;
        const output = fact?.lifecycle === 'completed' ? progress.get(key)?.result : undefined;
        // A failed occurrence settles this producer without replacing it with an older success.
        const result = fact?.lifecycle === 'failed' || output !== undefined ? { output } : { nextIndex: nextIndex + 1 };
        reads.set(key, { ...result, occurrencePath, ...(requireCompletedLoop ? { requireCompletedLoop } : {}), inspectedVersion });
      }
      setState({ ...search, reads });
    }
  }, [factsByPath, nextIndex, progress, runId, runReads, search, settled]);
  const missing = new Set(plan.unresolvedSelectors);
  const results = plan.reads.flatMap(({ occurrencePath, optional }) => {
    const key = JSON.stringify(occurrencePath);
    if (pins.has(key)) return [];
    const result = current(occurrencePath);
    if ('output' in result && result.output !== undefined) return [{ occurrencePath, output: result.output }];
    // Retained values may describe the shown Test while the inspected Run is still being opened.
    if (!optional) missing.add(occurrencePath.blockId);
    const previous = retainedByPath.get(key);
    return previous && 'nextIndex' in result ? [previous] : [];
  });
  return { results, missing: [...missing], searching: runId !== null && unavailable === null, unavailable };
}
