/**
 * Type definitions for Claude Code SDK integration
 * Provides type-safe interfaces for all SDK communication
 */

import type { ClaudeNativePermissionFacts } from '../utils/claudeRemovalSafetyCheck'
import type { Readable } from 'node:stream'

/**
 * SDK message types
 */
export interface SDKMessage {
    type: string
    [key: string]: unknown
}

export interface SDKUserMessage extends SDKMessage {
    type: 'user'
    parent_tool_use_id?: string | null
    message: {
        role: 'user'
        content: string | Array<{
            type: string
            text?: string
            tool_use_id?: string
            content?: unknown
            [key: string]: unknown
        }>
    }
}

export interface SDKAssistantMessage extends SDKMessage {
    type: 'assistant'
    parent_tool_use_id?: string | null
    message: {
        role: 'assistant'
        content: Array<{
            type: string
            text?: string
            id?: string
            name?: string
            input?: unknown
            [key: string]: unknown
        }>
    }
}

export interface SDKSystemMessage extends SDKMessage {
    type: 'system'
    subtype: string
    session_id?: string
    model?: string
    cwd?: string
    tools?: string[]
    slash_commands?: string[]
}

export interface SDKResultMessage extends SDKMessage {
    type: 'result'
    subtype: 'success' | 'error_max_turns' | 'error_during_execution'
    result?: string
    num_turns: number
    usage?: {
        input_tokens: number
        output_tokens: number
        cache_read_input_tokens?: number
        cache_creation_input_tokens?: number
    }
    modelUsage?: Record<string, {
        inputTokens?: number
        outputTokens?: number
        cacheReadInputTokens?: number
        cacheCreationInputTokens?: number
        webSearchRequests?: number
        costUSD?: number
        contextWindow?: number
        maxOutputTokens?: number
    }>
    total_cost_usd: number
    duration_ms: number
    duration_api_ms: number
    is_error: boolean
    session_id: string
}

export interface SDKControlResponse extends SDKMessage {
    type: 'control_response'
    response: {
        request_id: string
        subtype: 'success' | 'error'
        error?: string
    }
}

export interface SDKLog extends SDKMessage {
    type: 'log'
    log: {
        level: 'debug' | 'info' | 'warn' | 'error'
        message: string
    }
}

/**
 * Control request types
 */
export interface ControlRequest {
    subtype: string
}

export interface InterruptRequest extends ControlRequest {
    subtype: 'interrupt'
}

export interface CanUseToolRequest extends ControlRequest {
    subtype: 'can_use_tool'
    tool_name: string
    input: unknown
    /** Canonical provider key for this tool call; preserve it unchanged for permission ownership. */
    tool_use_id?: string
    agent_id?: string
    agentId?: string
    permission_suggestions?: unknown
    blocked_path?: string
    decision_reason?: string
    requires_user_interaction?: boolean
    suppress_always_allow_rule?: boolean
    decision_reason_type?: string
    decision_reason_hook_event?: string
    /** False when a safety check that needs manual approval is part of the decision. */
    classifier_approvable?: boolean
    /** An ask rule that also matched a request decided by another check. */
    matched_ask_rule?: unknown
    /** A PreToolUse hook also asked about a request decided by another check. */
    hook_asked?: boolean
}

export interface CanUseToolControlRequest {
    type: 'control_request'
    request_id: string
    request: CanUseToolRequest
}

export interface CanUseToolControlResponse {
    type: 'control_response'
    response: {
        subtype: 'success' | 'error'
        request_id: string
        response?: PermissionResult
        error?: string
    }
}

export interface ControlCancelRequest {
    type: 'control_cancel_request'
    request_id: string
}

export interface SDKControlRequest {
    request_id: string
    type: 'control_request'
    request: ControlRequest
}

/**
 * Permission result type for tool calls
 */
export type PermissionResult = {
    behavior: 'allow'
    updatedInput: Record<string, unknown>
    /**
     * Optional permission updates to apply inside the provider runtime.
     * This matches the Claude Agent SDK `updatedPermissions` schema.
     */
    updatedPermissions?: unknown
} | {
    behavior: 'deny'
    message: string
    /**
     * When true, interrupts the current execution after denying the tool call.
     * This matches the Claude Agent SDK permission result schema.
     */
    interrupt?: boolean
}

/**
 * Callback function for tool permission checks
 */
export interface CanCallToolCallback {
    (
        toolName: string,
        input: unknown,
        options: {
            signal: AbortSignal
            toolUseId?: string | null
            agentId?: string | null
            suggestions?: unknown
            blockedPath?: string
            decisionReason?: string
        } & ClaudeNativePermissionFacts,
    ): Promise<PermissionResult>
}

/**
 * Query options
 */
export interface QueryOptions {
    abort?: AbortSignal
    /** Environment variables to merge into the spawned Claude Code process. */
    env?: NodeJS.ProcessEnv
    /** Environment variable names to remove from the inherited process environment before applying `env`. */
    unsetEnv?: readonly string[]
    /**
     * Raw CLI args to forward to the Claude Code subprocess.
     * Use this for flags that Happier does not model explicitly (for example: `--mcp-config`).
     *
     * Note: callers are responsible for avoiding duplicates with other modeled options.
     */
    extraArgs?: string[]
    appendSystemPrompt?: string
    customSystemPrompt?: string
    cwd?: string
    executable?: string
    executableArgs?: string[]
    maxTurns?: number
    pathToClaudeCodeExecutable?: string
    permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'
    /** Emit even the default mode explicitly so ambient Claude settings cannot change this launch. */
    forcePermissionMode?: boolean
    continue?: boolean
    resume?: string
    model?: string
    fallbackModel?: string
    strictMcpConfig?: boolean
    /** Include Claude hook lifecycle records in the stream-json output. */
    includeHookEvents?: boolean
    canCallTool?: CanCallToolCallback
    /** Path to a settings JSON file to pass to Claude via --settings */
    settingsPath?: string
    /** Private file for launch settings that hold a key, when there is no `settingsPath`. */
    settingsOverlayPath?: string
    /**
     * Callback for stderr output from the Claude Code process.
     * Useful for debugging and structured logging (stderr is always drained).
     */
    stderr?: (data: string) => void
}

/**
 * Query prompt types
 */
export type QueryPrompt = string | AsyncIterable<SDKMessage>

/**
 * Control response handlers
 */
export type ControlResponseHandler = (response: SDKControlResponse['response']) => void

/**
 * Error types
 */
export class AbortError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'AbortError'
    }
}

export class ClaudeNativeProviderExitUnverifiedError extends Error {
    readonly code = 'claude_native_provider_exit_unverified'

    constructor() {
        super('Claude launcher exited without verified native provider termination')
        this.name = 'ClaudeNativeProviderExitUnverifiedError'
    }
}

export function hasUnverifiedProviderTermination(error: unknown): boolean {
    if (error instanceof ClaudeNativeProviderExitUnverifiedError) return true;
    if (error && typeof error === 'object' && 'code' in error
        && error.code === 'process_tree_termination_incomplete') return true;
    return error instanceof AggregateError
        && error.errors.some(hasUnverifiedProviderTermination);
}
