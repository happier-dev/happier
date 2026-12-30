import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import type { BulkWorkSelection } from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { readSelectedWorkStopTarget, type SelectedWorkStopLead, type SelectedWorkStopTarget } from './selectedWorkStop';
import type { WorkItem } from './workProjection';
import type { WorkPiece } from './workPieces';

type WorkRunMessageTarget = ActionSessionAddressV1 & Readonly<{ runId: string }>;

export type WorkChangeAddress = Readonly<{
    leadSessionId: string;
    expectedAccountId: string;
    target: ActionSessionAddressV1 & Readonly<{ runId?: string }>;
}>;

/** Project the workers reached by the chosen rows. Several pieces at the same worker produce one effect. */
export function projectSelectedWorkChanges(input: Readonly<{
    lead: SelectedWorkStopLead;
    workers: readonly WorkItem[];
    pieces: readonly Pick<WorkPiece, 'key' | 'workerKeys'>[];
    selection: ReadonlySet<string>;
}>): Readonly<{
    sessionTargets: readonly ActionSessionAddressV1[];
    runMessageTargets: readonly WorkRunMessageTarget[];
    stopTargets: readonly SelectedWorkStopTarget[];
    selectedWorkerKeys: readonly string[];
    workSelection: BulkWorkSelection;
}> {
    const pieces = new Map(input.pieces.map(piece => [piece.key, piece.workerKeys]));
    const choices = [...input.selection].map(key => pieces.get(key) ?? [key]);
    const workerKeys = new Set(choices.flat());
    const sessionTargets: ActionSessionAddressV1[] = [];
    const runMessageTargets: WorkRunMessageTarget[] = [];
    const stopTargets: SelectedWorkStopTarget[] = [];
    const changeByWorker = new Map<string, WorkChangeAddress['target']>();
    const stoppable = new Set<string>();
    const selectedWorkerKeys = new Set<string>();
    for (const item of input.workers) {
        if (!workerKeys.has(item.key) || selectedWorkerKeys.has(item.key)) continue;
        selectedWorkerKeys.add(item.key);
        const stop = readSelectedWorkStopTarget(item, input.lead);
        if (stop) {
            stopTargets.push(stop);
            stoppable.add(item.key);
        }
        const change = item.changeAddress;
        if (!change || change.leadSessionId !== input.lead.sessionId
            || change.expectedAccountId !== input.lead.expectedAccountId || change.target.serverId !== input.lead.serverId) continue;
        const { runId, serverId, sessionId } = change.target;
        changeByWorker.set(item.key, change.target);
        if (runId === undefined) sessionTargets.push({ serverId, sessionId });
        else runMessageTargets.push({ serverId, sessionId, runId });
    }
    return { sessionTargets, runMessageTargets, stopTargets, selectedWorkerKeys: [...selectedWorkerKeys], workSelection: {
        targetsByRow: choices.map(keys => keys.flatMap(key => changeByWorker.get(key) ?? [])),
        stopApplies: choices.filter(keys => keys.some(key => stoppable.has(key))).length,
    } };
}
