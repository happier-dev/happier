import {
    isAsyncSubAgentLaunchToolResult,
    isGenericSubAgentToolName,
    isNativeHelperStopUnconfirmedResult,
} from '@happier-dev/protocol/tools/v2/subAgentFamilies';

import type { ToolCall } from '../../messages/index.js';
import { readToolCallStartedAtMs } from './toolCallActivityTimestamps.js';

/**
 * Why a Session's own subagents can no longer be at work: they live inside its process.
 * `cancelled`: the Session ended. `unknown`: it is out of reach. Runs and helper Sessions have records of their own.
 */
export type SessionOwnWorkEnd = Readonly<{
    status: 'cancelled' | 'unknown';
    /** The previous process ended here, or an external Session was last observed here. */
    unlessObservedAfterMs?: number;
    /** While the computer is away, work from the new process is still out of reach. */
    statusAfterCutoff?: 'unknown';
}>;

/** The status open work of the Session's own process has now, or `null` when it keeps the one it reported. */
export function readEndedOwnWorkStatus(
    end: SessionOwnWorkEnd | null | undefined,
    observedAtMs: number | null | undefined,
    startedAtMs = observedAtMs,
): SessionOwnWorkEnd['status'] | null {
    if (!end) return null;
    // A later observation may come from an older process. Only a start after its end belongs to the new one.
    const evidenceAtMs = end.status === 'cancelled' ? startedAtMs ?? observedAtMs : observedAtMs;
    return end.unlessObservedAfterMs !== undefined && evidenceAtMs != null && evidenceAtMs > end.unlessObservedAfterMs
        ? end.statusAfterCutoff ?? null : end.status;
}

/** An asynchronous launch acknowledgement and an unconfirmed stop both leave the helper's outcome open. */
export function isOwnWorkToolCallOpen(tool: ToolCall): boolean {
    if (tool.name === 'SubAgentRun') return false;
    return tool.state === 'running' || (isGenericSubAgentToolName(tool.name)
        && ((tool.state === 'completed' && isAsyncSubAgentLaunchToolResult(tool.result))
            || isNativeHelperStopUnconfirmedResult(tool.result)));
}

/** Whether the call belongs to a Session process known to have ended. */
export function didToolCallStartInEndedOwnWork(tool: ToolCall, end: SessionOwnWorkEnd | null | undefined): boolean {
    if (end?.status !== 'cancelled') return false;
    const startedAtMs = readToolCallStartedAtMs({ tool, createdAt: tool.createdAt });
    return readEndedOwnWorkStatus(end, startedAtMs) === 'cancelled';
}
