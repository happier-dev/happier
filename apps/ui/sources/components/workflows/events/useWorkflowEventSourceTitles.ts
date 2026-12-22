import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowActivityFact } from '@/sync/domains/workflows/workflowActivityTypes';
import { useActiveServerAccountScopeLifetime, useWorkflowRunRows } from '@/sync/store/hooks';
import { useWorkflowRunSourceTitles } from '../presentation/useWorkflowRunSourceTitles';
import { readWorkflowEventWorkflowRunId } from './workflowEventFacts';

const EMPTY_IDS: readonly string[] = Object.freeze([]);

/** Use the History page's public Run references, with the held Run rows for live Events and older causes. */
export function useWorkflowEventSourceTitles(
  runIds: readonly string[],
  retained: readonly WorkflowRunSummaryV1[] | undefined,
  scope: ServerAccountScope | null,
  active: boolean,
): ReadonlyMap<string, string | null> {
  const lifetime = useActiveServerAccountScopeLifetime();
  const accountLifetime = areServerAccountScopesEqual(scope, lifetime?.scope) ? lifetime ?? null : null;
  const demanded = active && accountLifetime !== null && runIds.length > 0;
  const summaries = React.useMemo(() => {
    const ids = new Set(demanded ? runIds : EMPTY_IDS);
    return (retained ?? []).filter(summary => ids.has(summary.id)).map(summary => ({ id: summary.id, summary }));
  }, [demanded, retained, runIds]);
  const missingIds = React.useMemo(() => {
    if (!demanded) return EMPTY_IDS;
    const present = new Set(summaries.map(row => row.id));
    return runIds.filter(id => !present.has(id));
  }, [demanded, runIds, summaries]);
  const held = useWorkflowRunRows(missingIds, scope);
  const rows = React.useMemo(() => [...summaries, ...held], [summaries, held]);
  const readTitle = useWorkflowRunSourceTitles(rows, demanded, accountLifetime);
  return React.useMemo(() => new Map(rows.map(row => [row.id, readTitle(row)])), [rows, readTitle]);
}

export function useSelectedWorkflowEventSourceTitle(
  fact: WorkflowActivityFact | undefined,
  retained: readonly WorkflowRunSummaryV1[] | undefined,
  scope: ServerAccountScope | null,
  active: boolean,
): string | null {
  const runId = readWorkflowEventWorkflowRunId(fact);
  const ids = React.useMemo(() => runId === null ? EMPTY_IDS : [runId], [runId]);
  const titles = useWorkflowEventSourceTitles(ids, retained, scope, active);
  return runId === null ? null : titles.get(runId) ?? null;
}
