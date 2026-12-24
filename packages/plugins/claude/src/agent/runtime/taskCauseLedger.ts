import { normalizeClaudeActivityStatusSignal } from '../activityStatus.js';
import type { ClaudeProviderEvent } from './providerEvents.js';

type EventOf<Kind extends ClaudeProviderEvent['kind']> = Extract<ClaudeProviderEvent, { kind: Kind }>;

export type ClaudeTaskCauseEvent =
    | Pick<EventOf<'provider-continuation-registered'>, 'kind' | 'continuationId' | 'parentTurnId' | 'parentToolCallId'>
    | Pick<EventOf<'provider-continuation-released'>, 'kind' | 'continuationId'>
    | Pick<EventOf<'provider-tool-contexts-released'>, 'kind' | 'parentTurnId' | 'toolCallIds'>;

export type ClaudeTurnCause = Readonly<{ continuationId: string; causedByTurnId: string }>;

const NOTIFIED_TASK = /<task-id>([^<]+)<\/task-id>((?:(?!<task-id>)[\s\S])*)/gu;
const TASK_STATUS = /<status>([^<]+)<\/status>/u;

/** Claude also notifies about a command that still runs, for example one that asks for input. That notice has no status. */
export function readNotifiedClaudeTasks(notification: string | null): readonly Readonly<{ taskId: string; ended: boolean }>[] {
    return Array.from((notification ?? '').matchAll(NOTIFIED_TASK), match => ({
        taskId: match[1]!,
        ended: ['complete', 'failed', 'cancelled'].includes(normalizeClaudeActivityStatusSignal(TASK_STATUS.exec(match[2]!)?.[1]?.trim())),
    }));
}

/**
 * Remembers which turn started each background task of one Claude process, so that a turn Claude opens by itself names
 * it. The host keeps that turn's person; this owner only carries the correlation. `null` is a turn the host can't name
 * a person for.
 */
export function createClaudeTaskCauseLedger(publish: (event: ClaudeTaskCauseEvent) => void) {
    const running = new Map<string, string | null>();
    const unanswered = new Map<string, string | null>();

    const release = (taskId: string, turnId: string | null | undefined): void => {
        if (turnId) publish({ kind: 'provider-continuation-released', continuationId: taskId });
    };

    return {
        start(taskId: string, turnId: string | null, toolCallId: string): void {
            running.set(taskId, turnId);
            if (turnId) publish({ kind: 'provider-continuation-registered', continuationId: taskId, parentTurnId: turnId, parentToolCallId: toolCallId });
        },
        knows: (taskId: string): boolean => running.has(taskId),
        isOf: (taskId: string, turnId: string): boolean => running.get(taskId) === turnId,
        /** The task has ended and Claude hasn't said anything about it yet. */
        end(taskId: string): void {
            unanswered.set(taskId, running.get(taskId) ?? null);
            running.delete(taskId);
        },
        /** Claude speaks about a task that still runs. Its name is kept for its end, so this answer has none. */
        mention(taskId: string): void {
            unanswered.set(taskId, null);
        },
        /** Claude opens no turn of its own for this task any more. */
        settle(taskId: string): void {
            release(taskId, running.get(taskId) ?? unanswered.get(taskId));
            running.delete(taskId);
            unanswered.delete(taskId);
        },
        hasUnanswered: (): boolean => unanswered.size > 0,
        /** What Claude answers next belongs, at least in part, to another turn than this one. */
        answersOtherThan: (ownTurnId: string): boolean => [...unanswered.values()].some(turnId => turnId !== ownTurnId),
        /**
         * The turn behind the run Claude opens now. Claude answers everything that ended by then in one run, so tasks of
         * different turns leave it without a name, and the host gives a turn without a name no person's rights.
         */
        takeCause(): ClaudeTurnCause | null {
            const [first, ...others] = [...unanswered];
            unanswered.clear();
            if (!first) return null;
            const [continuationId, causedByTurnId] = first;
            const named = causedByTurnId !== null && others.every(([, turnId]) => turnId === causedByTurnId);
            for (const [taskId, turnId] of named ? others : [first, ...others]) release(taskId, turnId);
            return named ? { continuationId, causedByTurnId } : null;
        },
        /** Claude's answer is over, or no turn of its own came of it. */
        dropUnanswered(): void {
            for (const [taskId, turnId] of unanswered) release(taskId, turnId);
            unanswered.clear();
        },
        dispose(): void {
            for (const [taskId, turnId] of [...running, ...unanswered]) release(taskId, turnId);
            running.clear();
            unanswered.clear();
        },
    };
}
