export const LEGACY_SUBAGENT_TOOL_NAME_ALIASES = ['Task', 'Agent'] as const;

export function namespaceSidechainCallId(params: { sidechainId: string; toolCallId: string }): string {
  // Avoid collisions with main-thread tool ids: namespace under the parent tool-call id.
  return `sc:${params.sidechainId}:${params.toolCallId}`;
}


export type LegacySubAgentToolNameAlias = (typeof LEGACY_SUBAGENT_TOOL_NAME_ALIASES)[number];

export const GENERIC_SUBAGENT_TOOL_NAME_ALIASES = ['SubAgent', ...LEGACY_SUBAGENT_TOOL_NAME_ALIASES] as const;

export type GenericSubAgentToolNameAlias = (typeof GENERIC_SUBAGENT_TOOL_NAME_ALIASES)[number];

export function isGenericSubAgentToolName(toolName: string): toolName is GenericSubAgentToolNameAlias {
    return GENERIC_SUBAGENT_TOOL_NAME_ALIASES.includes(toolName as GenericSubAgentToolNameAlias);
}

export function canonicalizeGenericSubAgentToolName(toolName: string): 'SubAgent' | null {
    return isGenericSubAgentToolName(toolName) ? 'SubAgent' : null;
}

export function isSubAgentTranscriptToolName(toolName: string): boolean {
    return toolName === 'SubAgentRun' || isGenericSubAgentToolName(toolName);
}

/**
 * The statuses with which the generic sub-agent tool acknowledges that an agent was *launched*.
 *
 * These are not outcomes. The tool is asynchronous: its result returns within milliseconds carrying
 * `{ isAsync: true, status: 'async_launched', agentId, outputFile }`, the agent then runs for as
 * long as its work takes, and the real outcome arrives separately — routed back by the same
 * tool-use id — as a task notification.
 */
const ASYNC_SUBAGENT_LAUNCH_ACKNOWLEDGEMENT_STATUSES: ReadonlySet<string> = new Set([
    'async_launched',
    'remote_launched',
]);

export function readSubAgentToolResultRecord(value: unknown): Record<string, unknown> | null {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        const first = trimmed[0];
        if (first !== '{' && first !== '[') return null;
        try {
            return readSubAgentToolResultRecord(JSON.parse(trimmed) as unknown);
        } catch {
            return null;
        }
    }
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

/** Structured identity shared by the roster and content-free Usage projection. */
export function readSubAgentToolRunId(tool: Readonly<{ input?: unknown; result?: unknown }>): string | null {
    const input = readSubAgentToolResultRecord(tool.input);
    const result = readSubAgentToolResultRecord(tool.result);
    return (typeof input?.runId === 'string' ? input.runId.trim() : '')
        || (typeof result?.runId === 'string' ? result.runId.trim() : '') || null;
}

export function readSubAgentToolSidechainId(tool: Readonly<{ id?: unknown; input?: unknown; result?: unknown }>, toolName: string): string | null {
    const readId = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
    if (isSubAgentTranscriptToolName(toolName)) {
        const input = readSubAgentToolResultRecord(tool.input);
        if (readSubAgentToolResultRecord(input?._acp)?.nativeChildContainer === true) return null;
        const result = readSubAgentToolResultRecord(tool.result);
        const id = readId(result?.sidechainId) ?? readId(input?.sidechainId) ?? readId(input?.callId);
        if (id) return id;
    }
    return typeof tool.id === 'string' ? tool.id.trim() || null : null;
}

/** Read the status carried by a native sub-agent result or its transcript wrapper. */
export function readSubAgentToolResultStatus(value: unknown): string | null {
    const record = readSubAgentToolResultRecord(value);
    if (!record) return null;
    const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : null;
    if (status) return status;
    return readSubAgentToolResultStatus(record.tool_use_result)
        ?? readSubAgentToolResultStatus(record.toolUseResult);
}

/** The person stopped waiting for a helper that has no confirmed terminal result. */
export const NATIVE_HELPER_STOP_UNCONFIRMED_CODE = 'native_helper_stop_unconfirmed';

export function isNativeHelperStopUnconfirmedResult(value: unknown): boolean {
    const result = readSubAgentToolResultRecord(value);
    return result?.status === 'unknown' && result.code === NATIVE_HELPER_STOP_UNCONFIRMED_CODE;
}

const STOPPED_SUB_AGENT_STATUSES: ReadonlySet<string> = new Set([
    'stopped', 'interrupted', 'aborted', 'cancelled', 'canceled', 'killed',
]);

/** Was this agent stopped? A transport may still report the stop as a tool error. */
export function isStoppedSubAgentToolResult(value: unknown): boolean {
    const status = readSubAgentToolResultStatus(value);
    return status !== null && STOPPED_SUB_AGENT_STATUSES.has(status);
}

/**
 * Does this tool result merely acknowledge that an agent was launched?
 *
 * The ONE reader for that question, because the agent runtime and the transcript UI must agree on
 * it or the roster tells two stories: workflow correlation must not terminalize an agent at launch,
 * and the transcript derivation must not draw a live agent as finished. Both see the same fact
 * through different envelopes, so the unwrapping lives here too — the transcript normalizer
 * JSON-encodes the raw `toolUseResult` into a string, while the live log converter nests the same
 * object under `tool_use_result`.
 *
 * Tolerant by construction: this shape is undocumented agent-runtime internals, so anything
 * unrecognised answers `false` (the pre-existing reading) rather than throwing or reclassifying a
 * real result.
 */
export function isAsyncSubAgentLaunchToolResult(value: unknown): boolean {
    const record = readSubAgentToolResultRecord(value);
    if (!record) return false;

    const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : null;
    if (status !== null && ASYNC_SUBAGENT_LAUNCH_ACKNOWLEDGEMENT_STATUSES.has(status)) return true;

    return isAsyncSubAgentLaunchToolResult(record.tool_use_result)
        || isAsyncSubAgentLaunchToolResult(record.toolUseResult);
}
