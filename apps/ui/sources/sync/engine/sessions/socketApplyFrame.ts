import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { isRuntimeActive } from '@/utils/runtime/isRuntimeActive';

/**
 * One 60 Hz frame. It is also the default transcript coalescing window, so the default window
 * means "apply at the next frame".
 */
const FRAME_INTERVAL_MS = 16;

/**
 * Bounded frame-count cap before a deferred background flush advances under continuous input
 * (4 frames at 60 Hz ~= 64 ms), preventing starvation while keeping keystroke frames clear.
 */
const DEFAULT_MAX_BACKGROUND_DEFERRAL_FRAMES = 4;

type FrameTask = () => void;

export type SocketApplyFrameTaskPriority = 'active' | 'background';

export type SocketApplyFrameScheduleOptions = Readonly<{
    /**
     * 'active' tasks stay responsive even when user input is pending (for example, the
     * currently viewed session). 'background' tasks yield to the next animation frame while
     * user input is pending (bounded by frame-count discipline so they never starve).
     * May be a function when priority depends on current queue membership.
     */
    priority?: SocketApplyFrameTaskPriority | (() => SocketApplyFrameTaskPriority);
}>;

type ScheduledTask = {
    readonly task: FrameTask;
    readonly priority?: SocketApplyFrameTaskPriority | (() => SocketApplyFrameTaskPriority);
    cancelled: boolean;
    cancelWindow: (() => void) | null;
    deferredFrames: number;
};

export type SocketApplyFrameScheduler = Readonly<{
    /**
     * Runs `task` once at the first frame that starts after `windowMs`; a window of one frame or
     * less means the next frame. Returns a cancel function.
     */
    schedule: (
        task: FrameTask,
        windowMs: number,
        options?: SocketApplyFrameScheduleOptions,
    ) => () => void;
    /** Runs every scheduled task now, in scheduling order, for boundaries that cannot wait. */
    flushNow: () => void;
    /**
     * Marks one paint frame of user input activity so background flushes yield the immediate
     * paint frame even on runtimes without `navigator.scheduling.isInputPending`.
     */
    noteUserInputActivity?: () => void;
}>;

function readNavigatorIsInputPending(): boolean {
    const nav = (globalThis as {
        navigator?: {
            scheduling?: {
                isInputPending?: (options?: { includeContinuous?: boolean }) => boolean;
            };
        };
    }).navigator;
    const probe = nav?.scheduling?.isInputPending;
    if (typeof probe !== 'function') return false;
    try {
        return probe.call(nav!.scheduling) === true;
    } catch {
        return false;
    }
}

function resolveTaskPriority(entry: ScheduledTask): SocketApplyFrameTaskPriority {
    const raw = typeof entry.priority === 'function' ? entry.priority() : entry.priority;
    return raw === 'background' ? 'background' : 'active';
}

/**
 * Owns the cadence at which socket-ingested Session and transcript updates reach the store.
 *
 * Every socket apply coalescer schedules its flush here, so all updates that arrive within one
 * frame are published from one task: the store is written once per coalescer, and React renders
 * once for that frame instead of once per arrival. A host that is not painting (a hidden tab, or a
 * platform without a frame source) gets no frames, so its flushes run on a one-frame timer
 * instead and data still reaches non-visual consumers.
 *
 * When discrete user input is pending (or during an active typing frame), background non-active
 * session flushes yield to the next animation frame (bounded by frame-count discipline, pacing at
 * most one overdue background flush per frame) so active typing and the viewed session stay fluid.
 */
export function createSocketApplyFrameScheduler(deps: Readonly<{
    requestFrame: () => ((callback: () => void) => void) | null;
    isPainting: () => boolean;
    isInputPending?: () => boolean;
    maxBackgroundDeferralFrames?: number;
}>): SocketApplyFrameScheduler {
    const scheduled: ScheduledTask[] = [];
    let frameRequested = false;
    let inputYieldFramesRemaining = 0;
    const isInputPending = deps.isInputPending ?? readNavigatorIsInputPending;
    const maxBackgroundDeferralFrames = Math.max(
        0,
        Math.trunc(deps.maxBackgroundDeferralFrames ?? DEFAULT_MAX_BACKGROUND_DEFERRAL_FRAMES),
    );

    function runDueTasks(includeWindowed: boolean, allowYield: boolean): void {
        const due: ScheduledTask[] = [];
        for (let i = 0; i < scheduled.length;) {
            const entry = scheduled[i]!;
            if (entry.cancelWindow !== null && !includeWindowed) {
                i += 1;
                continue;
            }
            if (entry.cancelWindow !== null) {
                entry.cancelWindow();
                entry.cancelWindow = null;
            }
            scheduled.splice(i, 1);
            due.push(entry);
        }

        const shouldYieldBackground = allowYield && deps.isPainting();
        let typingYieldActive = false;
        if (shouldYieldBackground && inputYieldFramesRemaining > 0) {
            typingYieldActive = true;
            inputYieldFramesRemaining -= 1;
        }
        let inputPendingNow = shouldYieldBackground && (typingYieldActive || isInputPending());
        let overdueBackgroundRan = 0;
        const deferred: ScheduledTask[] = [];
        let firstError: unknown = null;

        for (let i = 0; i < due.length; i += 1) {
            const entry = due[i]!;
            if (entry.cancelled) continue;
            if (shouldYieldBackground && resolveTaskPriority(entry) === 'background') {
                if (!inputPendingNow && isInputPending()) {
                    inputPendingNow = true;
                }
                if (inputPendingNow) {
                    entry.deferredFrames += 1;
                    if (entry.deferredFrames <= maxBackgroundDeferralFrames || overdueBackgroundRan >= 1) {
                        deferred.push(entry);
                        continue;
                    }
                    overdueBackgroundRan += 1;
                }
            }
            entry.cancelled = true;
            try {
                entry.task();
            } catch (error) {
                // Run every other due task before surfacing the failure: a dropped flush loses data.
                firstError ??= error;
            }
        }

        if (deferred.length > 0) {
            let requeued = false;
            for (let i = deferred.length - 1; i >= 0; i -= 1) {
                const entry = deferred[i]!;
                if (entry.cancelled) continue;
                scheduled.unshift(entry);
                requeued = true;
            }
            if (requeued) {
                requestFrame();
            }
        }

        if (firstError !== null) throw firstError;
    }

    function onFrame(): void {
        frameRequested = false;
        runDueTasks(false, true);
    }

    function requestFrame(): void {
        if (frameRequested) return;
        frameRequested = true;
        const frame = deps.isPainting() ? deps.requestFrame() : null;
        if (frame) {
            frame(onFrame);
        } else {
            setTimeout(onFrame, FRAME_INTERVAL_MS);
        }
    }

    function schedule(
        task: FrameTask,
        windowMs: number,
        options?: SocketApplyFrameScheduleOptions,
    ): () => void {
        const entry: ScheduledTask = {
            task,
            priority: options?.priority,
            cancelled: false,
            cancelWindow: null,
            deferredFrames: 0,
        };
        scheduled.push(entry);
        const holdMs = Math.trunc(windowMs) - FRAME_INTERVAL_MS;
        if (holdMs > 0) {
            entry.cancelWindow = armDeadlineTimer(Date.now() + holdMs, () => {
                entry.cancelWindow = null;
                requestFrame();
            });
        } else {
            requestFrame();
        }
        return () => {
            entry.cancelled = true;
            if (entry.cancelWindow !== null) {
                entry.cancelWindow();
                entry.cancelWindow = null;
            }
            const index = scheduled.indexOf(entry);
            if (index >= 0) scheduled.splice(index, 1);
        };
    }

    return {
        schedule,
        flushNow: () => {
            try {
                runDueTasks(true, false);
            } finally {
                // Nothing is left for the outstanding frame: let the next schedule request its own.
                if (scheduled.length === 0) frameRequested = false;
            }
        },
        noteUserInputActivity: () => {
            inputYieldFramesRemaining = 1;
        },
    };
}

function readRequestAnimationFrame(): ((callback: () => void) => void) | null {
    const raf = (globalThis as { requestAnimationFrame?: (callback: () => void) => unknown }).requestAnimationFrame;
    return typeof raf === 'function' ? (callback) => { raf.call(globalThis, callback); } : null;
}

export const socketApplyFrame = createSocketApplyFrameScheduler({
    requestFrame: readRequestAnimationFrame,
    // Web: the document is shown; native: the app is in the foreground.
    isPainting: isRuntimeActive,
});

export function noteSocketApplyUserInputActivity(): void {
    socketApplyFrame.noteUserInputActivity?.();
}
