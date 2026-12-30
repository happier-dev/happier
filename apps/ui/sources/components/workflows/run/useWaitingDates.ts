import * as React from 'react';

import { useAutomationsSupport } from '@/hooks/server/useAutomationsSupport';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';

import { readWaitingOccurrence, type WaitingOccurrence } from './waitingOccurrence';

export type WaitingDate = Readonly<{ row: WorkflowRunRow; waiting: WaitingOccurrence }>;

/** The person's own dates that wait for a computer that is off, oldest first; one chat's own when `sessionId` is given. */
export function useWaitingDates(input: Readonly<{ demanded: boolean; sessionId?: string }>) {
    const { sessionId } = input;
    const enabled = useAutomationsSupport().enabled;
    // The server lists newest first; waiting sections need older dates too.
    const read = useWorkflowRunWindow('queued-automation', { enabled, demanded: input.demanded, readMode: 'complete' });
    const rows = React.useMemo(() => sessionId === undefined ? read.rows
        : read.rows.filter(row => row.summary?.automationScopeSessionId === sessionId), [read.rows, sessionId]);
    const machineIds = React.useMemo(() => [...new Set(rows.flatMap(row => row.summary?.machineId ? [row.summary.machineId] : []))], [rows]);
    const machines = useMachinePresenceSummaries(read.serverId, machineIds, read.accountLifetime);
    const dates = React.useMemo(() => {
        const nowMs = Date.now();
        return rows.flatMap((row): WaitingDate[] => {
            const machine = row.summary?.machineId ? machines[machineIds.indexOf(row.summary.machineId)] : undefined;
            const waiting = row.summary && machine ? readWaitingOccurrence(row.summary, machine, nowMs) : null;
            return waiting ? [{ row, waiting }] : [];
        }).sort((left, right) => left.waiting.sinceMs - right.waiting.sinceMs);
    }, [rows, machineIds, machines]);
    return { dates, serverId: read.serverId, accountLifetime: read.accountLifetime };
}
