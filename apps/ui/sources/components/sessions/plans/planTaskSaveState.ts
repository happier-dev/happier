import type { PieceGroupInput, PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

/** One of the person's own Tasks about the issue a plan's Task is about. */
import type { ClaimedTask } from '@/components/work/status/useClaimedTaskGroups';

export type PlanTaskChoice = Readonly<{
    task: Readonly<{ ownerAccountId: string; taskId: string }>;
    title: string;
    /** What tells it from the others; missing where it couldn't be read. */
    facts?: Readonly<{ state: NonNullable<PieceGroupInput['state']>; updatedAt: number; createdAt: number; sessionId?: string; claim?: Pick<ClaimedTask, 'sessionId' | 'readiness'> }>;
}>;

/** One phase of the job as it would stand. A job without phases has one without a title. */
export type PlanVersionPhase = Readonly<{
    key: string;
    title: string;
    tasks: readonly Readonly<{ id: string; title: string; state: PiecePictureMark['state']; claim?: Pick<ClaimedTask, 'sessionId' | 'readiness'> }>[];
}>;

/** What using the new version would do to the saved job, in titles this person can read. */
export type PlanVersionChange = Readonly<{
    added: readonly Readonly<{ id: string; title: string; phase?: string }>[];
    addedPhases: readonly string[];
    /** Nobody had begun these. */
    gone: readonly Readonly<{ id: string; title: string }>[];
    /** Work already begun that the change keeps. */
    goesOn: readonly Readonly<{ id: string; title: string }>[];
    /** Saved Tasks that get another order or phase. */
    rearranged: number;
    /** The job's own name, and its phases with the new version laid over them. */
    job?: string;
    picture: readonly PlanVersionPhase[];
    /** Somebody changed the job while this person was reading; what stands here is read again. */
    readAgain?: Readonly<{
        /** Work that would have fallen away and began meanwhile, so it goes on. */
        began: readonly string[];
        /** How many Tasks would have fallen away before. */
        goneBefore: number;
    }>;
    /** Why the Home refused this change. The job is as it was, and the same press tries again. */
    refused?: string;
    /** This Task has a discussion, so it stays in the job. */
    keeps?: readonly Readonly<{ id: string; title: string }>[];
}>;

/** Where saving a plan's Tasks stands. The Task owner's answers decide it; the card only shows it. */
export type PlanTaskSaveState =
    | Readonly<{ kind: 'unsaved' }>
    | Readonly<{ kind: 'saving' }>
    /** Several of the person's Tasks are about the issue of the plan's Task `title`, and one of them comes into the job. */
    | Readonly<{ kind: 'choosing'; title: string }>
    /** The reply was lost, so it may have been saved. */
    | Readonly<{ kind: 'unsure' }>
    | Readonly<{ kind: 'checking' }>
    /** A check found nothing saved. */
    | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'refused'; reason: string }>
    /** `count` is what still exists; a Task deleted since then isn't in it. */
    | Readonly<{ kind: 'saved'; count: number; fromEarlierPlan?: boolean }>
    /** The saved job came from an earlier version of this plan. */
    | Readonly<{ kind: 'changed'; look?: 'reading' | 'failed'; change?: PlanVersionChange }>
    | Readonly<{ kind: 'deleted' }>;

/** Only these let the person, or Start, save the plan. */
export const canSavePlanTasks = (state: PlanTaskSaveState) =>
    state.kind === 'unsaved' || state.kind === 'absent' || state.kind === 'refused';

/** An older or deleted job can be copied to a new one. */
export const canCopyPlanTasks = (state: PlanTaskSaveState) => state.kind === 'changed' || state.kind === 'deleted';

/** The Tasks part first needs an answer from the person, so Start waits. */
export const planTasksHoldStart = (state: PlanTaskSaveState) =>
    state.kind === 'choosing' || state.kind === 'unsure' || state.kind === 'checking' || state.kind === 'changed' || state.kind === 'deleted';
