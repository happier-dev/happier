import * as React from 'react';

import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type StorageExactBatch<Value, Failure> =
  | Readonly<{ kind: 'answered'; answers?: ReadonlyMap<string, Value> }>
  | Readonly<{ kind: 'failed'; failure: Failure }>;

type Demand = Readonly<{
  scope: ServerAccountScope;
  controller: AbortController;
  asked: Set<string>;
}>;

type FailedRead<Failure> = Readonly<{ keys: readonly string[]; failure: Failure }>;

type SettledReads<Value, Failure> = Readonly<{
  demand: Demand;
  answers: ReadonlyMap<string, Value | null>;
  failedReads: readonly FailedRead<Failure>[];
}>;

const NO_ANSWERS: ReadonlyMap<string, never> = new Map<string, never>();
const NO_FAILED_READS: readonly never[] = [];
const NO_FAILED: ReadonlySet<string> = new Set();

/** Keep exact reads for the mounted scope. An answer settles every key, including any the Home omitted. */
export function useStorageExactDemand<Value, Failure>(
  scope: ServerAccountScope | null,
  keys: readonly string[],
  readBatch: (scope: ServerAccountScope, keys: readonly string[], signal: AbortSignal) => Promise<StorageExactBatch<Value, Failure>>,
) {
  const presentation = useLayoutPresentationSignal();
  const active = React.useRef<Demand | null>(null);
  const [settled, setSettled] = React.useState<SettledReads<Value, Failure> | null>(null);
  const [retried] = React.useState(() => new WeakSet<FailedRead<Failure>>());

  React.useEffect(() => {
    setSettled(null);
    if (!scope) return;
    const demand = { scope, controller: new AbortController(), asked: new Set<string>() };
    active.current = demand;
    return () => {
      active.current = null;
      demand.asked.clear();
      demand.controller.abort();
    };
  }, [scope]);

  const read = React.useCallback((demand: Demand, batch: readonly string[]) => {
    const { signal } = demand.controller;
    void readBatch(demand.scope, batch, signal).then(result => {
      if (signal.aborted) return;
      setSettled(previous => {
        const base = previous?.demand === demand ? previous : null;
        const failedReads = base?.failedReads ?? NO_FAILED_READS;
        if (result.kind === 'failed') {
          return { demand, answers: base?.answers ?? NO_ANSWERS, failedReads: [...failedReads, { keys: batch, failure: result.failure }] };
        }
        const answers = new Map(base?.answers);
        for (const key of batch) answers.set(key, result.answers?.get(key) ?? null);
        return { demand, answers, failedReads };
      });
    });
  }, [readBatch]);

  React.useEffect(() => {
    const demand = active.current;
    if (!demand || keys.every(key => demand.asked.has(key))) return;
    return followSignal(presentation, presented => {
      if (!presented) return;
      const batch: string[] = [];
      for (const key of keys) {
        if (demand.asked.has(key)) continue;
        demand.asked.add(key);
        batch.push(key);
      }
      if (batch.length > 0) read(demand, batch);
    });
  }, [keys, presentation, read, scope]);

  const current = settled?.demand.scope === scope ? settled : null;
  const demand = current?.demand;
  const answers = current?.answers ?? NO_ANSWERS;
  const failedReads = current?.failedReads ?? NO_FAILED_READS;
  const visible = React.useMemo(() => {
    if (failedReads.length === 0) return null;
    const demanded = new Set(keys);
    const reads = new Map<FailedRead<Failure>, readonly string[]>();
    const failed = new Set<string>();
    for (const entry of failedReads) {
      const currentKeys = entry.keys.filter(key => demanded.has(key));
      if (currentKeys.length === 0) continue;
      reads.set(entry, currentKeys);
      for (const key of currentKeys) failed.add(key);
    }
    return reads.size > 0 ? { reads, failed, failure: reads.keys().next().value?.failure ?? null } : null;
  }, [failedReads, keys]);
  const retry = React.useCallback(() => {
    if (!demand || active.current !== demand || !visible) return;
    const again = new Map<FailedRead<Failure>, readonly string[]>();
    for (const [entry, currentKeys] of visible.reads) {
      if (retried.has(entry)) continue;
      retried.add(entry);
      again.set(entry, currentKeys);
    }
    if (again.size === 0) return;
    setSettled(previous => previous?.demand === demand ? {
      ...previous,
      failedReads: previous.failedReads.flatMap(entry => {
        if (!again.has(entry)) return [entry];
        const remaining = entry.keys.filter(key => !visible.failed.has(key));
        return remaining.length > 0 ? [{ ...entry, keys: remaining }] : [];
      }),
    } : previous);
    for (const batch of again.values()) read(demand, batch);
  }, [demand, read, retried, visible]);

  return { answers, failed: visible?.failed ?? NO_FAILED, failure: visible?.failure ?? null, retry: visible ? retry : null };
}
