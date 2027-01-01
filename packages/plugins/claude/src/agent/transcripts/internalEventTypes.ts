export const INTERNAL_CLAUDE_EVENT_TYPES = new Set<string>([
    'file-history-snapshot',
    'change',
    'queue-operation',
    'rate_limit_event',
    'attachment',
    'last-prompt',
    'mode',
    'pr-link',
    'tool_progress',
    // Claude Agent SDK 0.3.206+: per-command queue/execution state, not conversation output.
    'command_lifecycle',
]);

/**
 * Claude-native JSONL record types the pinned CLI durably writes beside the
 * conversation and that carry no recipient-facing transcript row. Advancing
 * past one of these is complete, not lossy. A record on no list needs no line
 * here when it has neither a body nor a place in the conversation: the
 * projection logs its type and shows nothing. Any other unmapped record is an
 * unsupported record whose loss must be reported instead of hidden.
 *
 * Basis: record types observed across the local `~/.claude/projects` corpus
 * (`system`, `result`, `attachment`, `queue-operation`, `last-prompt`,
 * `control_request`, `control_response`, `event`, `permission-mode`, `mode`,
 * `progress`, `file-history-snapshot`, `agent-setting`, `ai-title`,
 * `bridge-session`) plus `summary`, which the raw JSONL schema already
 * ratifies. `agent-setting`, `ai-title`, and `bridge-session` are session
 * bookkeeping envelopes — an agent setting, the generated session title, and
 * bridge sequence state — that carry no message body, so a page that advances
 * past one is complete rather than lossy. Add a type here only when it carries a
 * body, `parentUuid` or `content` and still isn't conversation (such as
 * `api-request-blob`), or when its log line is too frequent to be useful.
 * Only actual source loss, such as replacement or an unread boundary, is a
 * discontinuity; an unknown record must never be skipped without its log line.
 */
export const CLAUDE_NON_TRANSCRIPT_RECORD_TYPES = new Set<string>([
    ...INTERNAL_CLAUDE_EVENT_TYPES,
    'agent-setting',
    'ai-title',
    'custom-title',
    // Claude Code 2.1.358 repeats the title of a renamed or branched conversation under this name.
    'agent-name',
    'bridge-session',
    // Observed native 2026-10-15: persisted cost counters and ATIS latch state,
    // neither of which contains a recipient-facing conversation message.
    'cost-state',
    'atis-latch',
    // Native tool-name accounting carries no conversation content.
    'tools-used',
    // Claude Code 2.1.353 names the account a conversation was opened with.
    'session-owner',
    // Claude Code 2.1.358 lists the conversations one was started from, and the tools
    // and responses whose data went into it: ids only, no message.
    'derived-from',
    'data-flow-records',
    // Claude Code 2.1.353 marks when a tool call began running. The call itself is the
    // assistant's `tool_use` with the same id, which is already in the conversation.
    'call-started',
    // Claude Code 2.1.358 records a decline alongside the separate user tool_result.
    'declined-call',
    // What changed in a `file-history-snapshot`: a file's backup, no conversation.
    'file-history-delta',
    // Claude 2.1.302 API input bookkeeping, observed in c11's native JSONL.
    // Blobs may repeat prior prompts; none of these records is new conversation.
    'api-request-shape',
    'api-request-blob',
    'api-request',
    'api-request-route',
    'control_request',
    'control_response',
    'event',
    'permission-mode',
    'progress',
    'result',
    'summary',
    'system',
]);

/** Transcript-only exclusions; raw lifecycle observers still receive these events. */
export function isClaudeInternalEventType(type: unknown): boolean {
    return typeof type === 'string' && INTERNAL_CLAUDE_EVENT_TYPES.has(type);
}
