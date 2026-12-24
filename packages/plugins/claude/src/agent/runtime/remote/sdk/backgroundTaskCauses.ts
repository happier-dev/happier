import { isClaudePrimaryNativeActivity } from '../../nativeActivity.js';
import type { SDKMessage } from '../../../sdk/types.js';
import { extractToolResultBlocksFromSdkMessage, extractToolUseBlocksFromSdkMessage } from './streamEvents.js';

type CauseEvent =
    | Readonly<{ kind: 'provider-continuation-registered'; continuationId: string; parentTurnId: string; parentToolCallId: string }>
    | Readonly<{ kind: 'provider-continuation-released'; continuationId: string }>
    | Readonly<{ kind: 'provider-tool-contexts-released'; parentTurnId: string; toolCallIds: string[] }>;

const NOTIFIED_TASK_ID = /<task-id>([^<]+)<\/task-id>/u;

const readId = (value: unknown): string | null => typeof value === 'string' && value.length > 0 ? value : null;

/** Claude opens every run with a model message, or with a result when the model never answered. */
export function startsClaudeRun(message: SDKMessage): boolean {
    if (!isClaudePrimaryNativeActivity(message)) return false;
    if (message.type !== 'stream_event') return message.type === 'assistant' || message.type === 'result';
    const event = message.event;
    return !!event && typeof event === 'object' && Reflect.get(event, 'type') === 'message_start';
}

/** Claude hands a notification to a running turn as this user row. Otherwise it opens a run of its own for it. */
function readTaskAnsweredInRunningTurn(message: SDKMessage): string | null {
    const origin = message.origin;
    if (message.type !== 'user' || !origin || typeof origin !== 'object'
        || Reflect.get(origin, 'kind') !== 'task-notification') return null;
    return NOTIFIED_TASK_ID.exec(JSON.stringify(message.message ?? ''))?.[1] ?? null;
}

/**
 * Follows the background tasks of one Claude process, so that a run Claude opens by itself names the turn that
 * started its task. The host keeps that turn's person; this owner only carries the correlation.
 */
export function createClaudeBackgroundTaskCauses(publish: (event: CauseEvent) => void) {
    /** Open tool calls of the main Agent. `null` is a turn the host can't name a person for. */
    const toolCalls = new Map<string, string | null>();
    const releasableToolCalls = new Map<string, string[]>();
    /** Tasks whose tool call hasn't returned yet. One that ends first was no background task. */
    const starting = new Map<string, string>();
    const running = new Map<string, string | null>();
    const unanswered = new Map<string, string | null>();

    const release = (taskId: string, turnId: string | null | undefined): void => {
        if (turnId) publish({ kind: 'provider-continuation-released', continuationId: taskId });
    };

    return {
        /** Call it after this message's tool events reached the host: they are what the host correlates. */
        observe(message: SDKMessage, turnId: string | null, turnHasPerson: boolean): void {
            const answered = readTaskAnsweredInRunningTurn(message);
            if (answered) {
                release(answered, unanswered.get(answered));
                unanswered.delete(answered);
                return;
            }
            if (!isClaudePrimaryNativeActivity(message)) return;
            if (message.type === 'system') {
                const taskId = readId(message.task_id);
                const toolCallId = readId(message.tool_use_id);
                if (!taskId) return;
                if (message.subtype === 'task_started') {
                    if (toolCallId && toolCalls.has(toolCallId)) starting.set(taskId, toolCallId);
                } else if (message.subtype === 'task_notification') {
                    starting.delete(taskId);
                    const cause = running.get(taskId);
                    if (cause === undefined) return;
                    running.delete(taskId);
                    // Claude says nothing about a task somebody stopped.
                    if (message.status === 'stopped') release(taskId, cause);
                    else unanswered.set(taskId, cause);
                }
                return;
            }
            if (turnId) for (const call of extractToolUseBlocksFromSdkMessage(message)) toolCalls.set(call.id, turnHasPerson ? turnId : null);
            for (const { toolUseId } of extractToolResultBlocksFromSdkMessage(message)) {
                const cause = toolCalls.get(toolUseId);
                if (cause === undefined) continue;
                toolCalls.delete(toolUseId);
                for (const [taskId, toolCallId] of starting) {
                    if (toolCallId !== toolUseId) continue;
                    starting.delete(taskId);
                    running.set(taskId, cause);
                    if (cause) publish({ kind: 'provider-continuation-registered', continuationId: taskId, parentTurnId: cause, parentToolCallId: toolUseId });
                }
                if (cause) releasableToolCalls.set(cause, [...releasableToolCalls.get(cause) ?? [], toolUseId]);
            }
        },
        /** A task has ended and Claude hasn't said anything about it yet. */
        hasUnanswered: (): boolean => unanswered.size > 0,
        /** What Claude answers next belongs, at least in part, to another turn than this one. */
        answersOtherThan: (ownTurnId: string): boolean => [...unanswered.values()].some(turnId => turnId !== ownTurnId),
        /**
         * The turn behind the run Claude opens now. Claude answers everything that ended by then in one run, so tasks of
         * different turns leave it without a name, and the host gives a turn without a name no person's rights.
         */
        takeCause(): Readonly<{ continuationId: string; causedByTurnId: string }> | null {
            const [first, ...others] = [...unanswered];
            unanswered.clear();
            if (!first) return null;
            const [continuationId, causedByTurnId] = first;
            const named = causedByTurnId !== null && others.every(([, turnId]) => turnId === causedByTurnId);
            for (const [taskId, turnId] of named ? others : [first, ...others]) release(taskId, turnId);
            return named ? { continuationId, causedByTurnId } : null;
        },
        /** The turn is over: its calls can't start background work any more. */
        endTurn(): void {
            for (const [toolCallId, turnId] of toolCalls) {
                if (turnId) releasableToolCalls.set(turnId, [...releasableToolCalls.get(turnId) ?? [], toolCallId]);
            }
            toolCalls.clear();
            starting.clear();
            for (const [parentTurnId, toolCallIds] of releasableToolCalls) publish({ kind: 'provider-tool-contexts-released', parentTurnId, toolCallIds });
            releasableToolCalls.clear();
        },
        dispose(): void {
            this.endTurn();
            for (const [taskId, turnId] of [...running, ...unanswered]) release(taskId, turnId);
            running.clear();
            unanswered.clear();
        },
    };
}

export type ClaudeBackgroundTaskCauses = ReturnType<typeof createClaudeBackgroundTaskCauses>;
