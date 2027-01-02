import { isClaudePrimaryNativeActivity } from '../../nativeActivity.js';
import { createClaudeTaskCauseLedger, readNotifiedClaudeTasks, type ClaudeTaskCauseEvent } from '../../taskCauseLedger.js';
import type { SDKMessage } from '../../../sdk/types.js';
import { extractToolResultBlocksFromSdkMessage, extractToolUseBlocksFromSdkMessage } from './streamEvents.js';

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
    return readNotifiedClaudeTasks(JSON.stringify(message.message ?? '')).find(task => task.ended)?.taskId ?? null;
}

/** Follows the background tasks of one Claude process on its message stream. */
export function createClaudeBackgroundTaskCauses(publish: (event: ClaudeTaskCauseEvent) => void) {
    /** Open tool calls of the main Agent. `null` is a turn the host can't name a person for. */
    const toolCalls = new Map<string, string | null>();
    const releasableToolCalls = new Map<string, string[]>();
    /** Tasks whose tool call hasn't returned yet. One that ends first was no background task. */
    const starting = new Map<string, string>();
    const ledger = createClaudeTaskCauseLedger(publish);

    return {
        /** Call it after this message's tool events reached the host: they are what the host correlates. */
        observe(message: SDKMessage, turnId: string | null, turnHasPerson: boolean): void {
            const answered = readTaskAnsweredInRunningTurn(message);
            if (answered) {
                ledger.settle(answered);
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
                    if (!ledger.knows(taskId)) return;
                    // Claude says nothing about a task somebody stopped.
                    if (message.status === 'stopped') ledger.settle(taskId);
                    else ledger.end(taskId);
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
                    ledger.start(taskId, cause, toolUseId);
                }
                if (cause) releasableToolCalls.set(cause, [...releasableToolCalls.get(cause) ?? [], toolUseId]);
            }
        },
        hasUnanswered: ledger.hasUnanswered,
        answersOtherThan: ledger.answersOtherThan,
        takeCause: ledger.takeCause,
        dropUnanswered: ledger.dropUnanswered,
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
            ledger.dispose();
        },
    };
}

export type ClaudeBackgroundTaskCauses = ReturnType<typeof createClaudeBackgroundTaskCauses>;
