import type { SessionWorkStateSnapshot } from './sessionWorkStateTypes';

/** Tasks and todos form the Session’s plan; its Goal is a separate work-state item. */
export function selectSessionPlanItems(snapshot: SessionWorkStateSnapshot) {
    return snapshot.items.filter(item => item.kind === 'task' || item.kind === 'todo');
}
