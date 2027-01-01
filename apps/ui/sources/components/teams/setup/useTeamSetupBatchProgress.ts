import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { OpenProjectRefusalV1Schema, type OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { TeamSetupBatchResultV1 } from '@happier-dev/protocol/teams';

import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { resolveActionOperationStatus } from '@/components/inbox/actionOperations/actionOperationPresentation';

import type { TeamSetupBatch } from './useTeamSetupPlan';
import { useTeamSetupRepositoryProgress, type TeamSetupRepositoryProgress } from './useTeamSetupRepositoryProgress';

export type TeamSetupRepositoryPhase = 'queued' | 'opening' | 'prepared' | 'ready' | 'approval' | 'failed' | 'stopped' | 'unavailable';

export type TeamSetupBatchRepositoryProgress = Readonly<{
    team: TeamSetupBatch['selection']['team'];
    target: TeamSetupBatch['selection']['target'];
    source: TeamSetupBatch['selection']['repositories'][number]['source'];
    requestId: string;
    queued: boolean;
    dispatched: boolean;
    running: boolean;
    settlement: TeamSetupBatch['settlement'];
    progress: TeamSetupRepositoryProgress;
    ready: boolean;
    openedProject: Extract<OpenProjectResultV1, { kind: 'opened' }> | null;
    readyProject: Extract<OpenProjectResultV1, { kind: 'opened' }> | null;
    openRefusal: Extract<OpenProjectResultV1, { kind: 'refused' }> | null;
    phase: TeamSetupRepositoryPhase;
}>;

function readPhase(batch: TeamSetupBatch, dispatched: boolean,
    progress: TeamSetupRepositoryProgress, ownerResult: TeamSetupBatchResultV1['repositories'][number]['result'] | null,
    result: OpenProjectResultV1 | null, ready: boolean): TeamSetupRepositoryPhase {
    if (!dispatched) {
        if (batch.running) return 'queued';
        const machine = batch.settlement?.machine;
        if (machine && !machine.ok || batch.settlement?.machineSettlement) return 'failed';
        if (machine?.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(machine.result).success) return 'approval';
        return 'stopped';
    }
    if (ready) return 'ready';
    const operation = progress.setupOperation ?? progress.openOperation;
    if (operation) {
        const status = resolveActionOperationStatus(operation.snapshot, operation.observation);
        if (status.label.kind === 'host') {
            switch (status.label.value) {
                case 'failed': return 'failed';
                case 'cancelled': return 'stopped';
                case 'needs_review': return 'approval';
                case 'unavailable': case 'reconnecting': case 'outcome_uncertain': return 'unavailable';
            }
        }
    }
    if (ownerResult && !ownerResult.ok) return 'failed';
    if (ownerResult?.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(ownerResult.result).success) return 'approval';
    if (result?.kind === 'refused') return 'failed';
    if (result?.kind === 'outcomeUnknown') return 'unavailable';
    if (result?.kind === 'ambiguous') return 'stopped';
    if (!progress.setupOperation && result?.kind === 'opened') {
        if (result.setup === 'approvalRequired') return 'approval';
        if (result.setup === 'failed') return 'failed';
        if (result.setup === 'prepared') return 'prepared';
    }
    return operation || batch.running ? 'opening' : 'unavailable';
}

/** Mount beside the retained controller. Initial or recovered completion never replays the live ready moment. */
export function useTeamSetupBatchProgress(
    batch: TeamSetupBatch | null,
    sourceId: string,
    onReady?: (repository: TeamSetupBatchRepositoryProgress) => void,
    options?: Readonly<{ observeOpen?: boolean }>,
): TeamSetupBatchRepositoryProgress | null {
    const row = batch?.selection.repositories.find(repository => repository.source.id === sourceId);
    const dispatched = !!(batch && row && batch.dispatched.has(row.repositoryId));
    const ownerResult = batch?.settlement?.repositories.find(repository => repository.id === row?.repositoryId)?.result ?? null;
    const returnedOpenResult = ownerResult?.ok && ownerResult.result.kind !== 'approval_request_created' ? ownerResult.result : null;
    const returnedOpen = returnedOpenResult?.kind === 'opened' ? returnedOpenResult : null;
    const progress = useTeamSetupRepositoryProgress({
        serverId: batch?.selection.target.serverId ?? null,
        accountId: batch?.selection.lifetime.scope.accountId ?? null,
        machineId: dispatched ? batch?.selection.target.machineId ?? null : null,
        sourceId: row?.source.id ?? null,
        requestId: row?.requestId,
    }, options?.observeOpen === false ? null : batch?.selection.lifetime ?? null, returnedOpen);
    const openResult = progress.result ?? returnedOpenResult;
    const opened = openResult?.kind === 'opened' ? openResult : null;
    const openSucceeded = progress.openOperation?.snapshot.state === 'succeeded' || (!progress.openOperation && !!returnedOpen);
    const readyProject = openSucceeded && opened
        && (opened.setup === 'notRequired' || progress.setupOperation?.snapshot.state === 'succeeded') ? opened : null;
    const ready = readyProject !== null;
    const observation = (progress.setupOperation ?? progress.openOperation)?.observation;
    const value = React.useMemo<TeamSetupBatchRepositoryProgress | null>(() => {
        if (!batch || !row) return null;
        const refusal = !openResult && ownerResult?.ok === false
            ? OpenProjectRefusalV1Schema.safeParse(ownerResult.details).data
            : null;
        return {
            team: batch.selection.team, target: batch.selection.target, source: row.source, requestId: row.requestId,
            queued: batch.running && !dispatched, dispatched, running: batch.running, settlement: batch.settlement,
            progress, ready, openedProject: opened, readyProject,
            openRefusal: openResult?.kind === 'refused' ? openResult : refusal ?? null,
            phase: readPhase(batch, dispatched, progress, ownerResult, openResult, ready),
        };
    }, [batch?.selection, batch?.running, batch?.settlement, row, dispatched, progress, ownerResult, openResult, ready, opened, readyProject]);
    const active = (progress.setupOperation ?? progress.openOperation)?.snapshot;
    const previous = React.useRef<Readonly<{ requestId: string; ready: boolean; sawActive: boolean; dispatched: boolean }> | null | undefined>(undefined);
    React.useEffect(() => {
        const before = previous.current;
        const sameRequest = before?.requestId === value?.requestId;
        const locallyDispatched = before !== undefined && dispatched && (!sameRequest || !before?.dispatched);
        const connected = observation !== 'reconnecting' && observation !== 'unavailable';
        const sawActive = connected && (locallyDispatched || !!(sameRequest && before?.sawActive)
            || !!(observation === 'available' && active && !isActionOperationTerminal(active.state)));
        previous.current = value ? { requestId: value.requestId, ready, sawActive: !ready && sawActive, dispatched } : null;
        if (value && ready && sawActive && (!sameRequest || !before?.ready)
            && (observation === 'available' || !active && returnedOpen)) onReady?.(value);
    }, [value, ready, observation, active, dispatched, returnedOpen, onReady]);
    return value;
}
