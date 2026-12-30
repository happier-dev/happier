import type { SessionWorkStateItem, SessionWorkStateSnapshot } from './sessionWorkStateTypes';

export function isSessionPlanItem(item: SessionWorkStateItem): boolean {
    return item.kind === 'task' || item.kind === 'todo';
}

/** Tasks and todos form the Session’s plan; its Goal is a separate work-state item. */
export function selectSessionPlanItems(snapshot: SessionWorkStateSnapshot) {
    return snapshot.items.filter(isSessionPlanItem);
}
