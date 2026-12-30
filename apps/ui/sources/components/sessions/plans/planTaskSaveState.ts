/** Where saving a plan's Tasks stands. The Task owner's answers decide it; the card only shows it. */
export type PlanTaskSaveState =
    | Readonly<{ kind: 'unsaved' }>
    | Readonly<{ kind: 'saving' }>
    /** The reply was lost, so it may have been saved. */
    | Readonly<{ kind: 'unsure' }>
    | Readonly<{ kind: 'checking' }>
    /** A check found nothing saved. */
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'refused'; reason: string }>
    /** `count` is what still exists; a Task deleted since then isn't in it. */
    | Readonly<{ kind: 'saved'; count: number; fromEarlierPlan?: boolean }>
    /** The saved job came from an earlier version of this plan. */
    | Readonly<{ kind: 'changed' }>
    | Readonly<{ kind: 'deleted' }>;

/** Only these let the person, or Start, save the plan. */
export const canSavePlanTasks = (state: PlanTaskSaveState) =>
    state.kind === 'unsaved' || state.kind === 'absent' || state.kind === 'refused';

/** The Tasks part first needs an answer from the person, so Start waits. */
export const planTasksHoldStart = (state: PlanTaskSaveState) =>
    state.kind === 'unsure' || state.kind === 'checking' || state.kind === 'changed' || state.kind === 'deleted';
