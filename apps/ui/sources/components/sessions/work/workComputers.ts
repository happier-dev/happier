import { groupWorkForBoard } from './workBoardEntries';
import type { WorkItem, WorkProjection } from './workProjection';

export type WorkComputers = Readonly<{
    /** Every agent at work, also one whose computer isn't known. */
    working: number;
    /** The computers with agents at work, the busiest first. */
    computers: readonly Readonly<{ machineId: string; working: number }>[];
}>;

/** An agent inside a Session works where that Session does. */
function readMachineId(item: WorkItem, leadMachineId: string | null): string | null {
    if (item.kind === 'session') return item.machineId ?? null;
    return item.kind === 'agent' || item.kind === 'background_run' ? leadMachineId : null;
}

/** How many agents of a job work on each computer. */
export function readWorkComputers(projection: WorkProjection, leadMachineId: string | null): WorkComputers {
    const byMachine = new Map<string, number>();
    let working = 0;
    for (const { group, item } of groupWorkForBoard(projection, 'agents')) {
        if (group !== 'working' || item === undefined) continue;
        working += 1;
        const machineId = readMachineId(item, leadMachineId);
        if (machineId) byMachine.set(machineId, (byMachine.get(machineId) ?? 0) + 1);
    }
    return { working, computers: [...byMachine].map(([machineId, count]) => ({ machineId, working: count })).sort((left, right) => right.working - left.working) };
}
