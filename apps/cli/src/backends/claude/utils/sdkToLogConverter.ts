/**
 * Converter from SDK message types to log format (RawJSONLines)
 * Transforms Claude SDK messages into the format expected by session logs
 */

import { randomUUID } from 'node:crypto'
import { execSync } from 'node:child_process'
import type {
    SDKMessage,
    SDKUserMessage,
    SDKAssistantMessage,
    SDKSystemMessage,
    SDKResultMessage
} from '@/backends/claude/sdk'
import type { RawJSONLines } from '@/backends/claude/types'
import type { PermissionMode } from '@/api/types'
import { normalizeClaudeToolUseNamesInSdkMessage } from './normalizeClaudeToolUseNames'
import { providers } from '@happier-dev/agents'
import { buildClaudeSdkResultUsageTelemetry, type ClaudeSdkContextReading } from './sdkResultUsageTelemetry'
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers'
import { createClaudeTaskNotificationToolResultProjector, isClaudeTaskLifecycleResultEnvelope, readClaudeTaskLifecycleEnvelope } from '../taskNotifications/claudeTaskLifecycleEnvelope'
import { projectClaudePeerMessage } from '../attachments/claudePeerMessageProjection'
import { embedClaudeToolResultMetadata } from './claudeToolResultMetadata'
import { isClaudeInternalUserTextMessage } from './readClaudeUserMessageText'
import { isLivePrimaryClaudeProviderMessage } from './sessionHookAttribution'
import { isReplaySdkMessage } from '../remote/runtimeActivityEvidence'
import { readClaudeMainChainAssistantModelId } from '../sessionModels/readClaudeMainChainAssistantModelId'
import { readClaudeSdkCompactBoundaryMetadata } from '../contextCompactionEvents'

/**
 * Context for converting SDK messages to log format
 */
export interface ConversionContext {
    sessionId: string
    cwd: string
    version?: string
    gitBranch?: string
    parentUuid?: string | null
}

/**
 * Get current git branch for the working directory
 */
function getGitBranch(cwd: string): string | undefined {
    try {
        const branch = execSync('git rev-parse --abbrev-ref HEAD', {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
        }).trim()
        return branch || undefined
    } catch {
        return undefined
    }
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readNonNegativeInteger(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null
}

const INPUT_USAGE_FIELDS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const
type InputUsage = Partial<Record<(typeof INPUT_USAGE_FIELDS)[number], number>>

function readInputUsage(value: unknown): InputUsage {
    const usage = asRecord(value)
    const counts: InputUsage = {}
    for (const field of INPUT_USAGE_FIELDS) {
        const count = readNonNegativeInteger(usage?.[field])
        if (count !== null) counts[field] = count
    }
    return counts
}

function countContextInputTokens(usage: InputUsage): number {
    return INPUT_USAGE_FIELDS.reduce((total, field) => total + (usage[field] ?? 0), 0)
}

/**
 * SDK to Log converter class
 * Maintains state for parent-child relationships between messages
 */
export class SDKToLogConverter {
    private lastMainUuid: string | null = null
    private latestContext: ClaudeSdkContextReading | null = null
    private lastPublishedContext: ClaudeSdkContextReading | null = null
    private assistantContextCandidate: ClaudeSdkContextReading | null = null
    private turnMainModelId: string | null = null
    private pendingStream: { usage: InputUsage; modelId: string | null } | null = null
    private sawStreamStart = false
    private context: ConversionContext
    private responses?: Map<string, { approved: boolean, mode?: PermissionMode, reason?: string }>
    private sidechainLastUUID = new Map<string, string>();
    private taskNotificationProjector = createClaudeTaskNotificationToolResultProjector();

    constructor(
        context: Omit<ConversionContext, 'parentUuid'>,
        responses?: Map<string, { approved: boolean, mode?: PermissionMode, reason?: string }>
    ) {
        this.context = {
            ...context,
            gitBranch: context.gitBranch ?? getGitBranch(context.cwd),
            version: context.version ?? process.env.npm_package_version ?? '0.0.0',
            parentUuid: null
        }
        this.responses = responses
    }

    /**
     * Update session ID (for when session changes during resume)
     */
    updateSessionId(sessionId: string): void {
        this.context.sessionId = sessionId
    }

    /**
     * Reset parent chain (useful when starting new conversation)
     */
    resetParentChain(): void {
        this.lastMainUuid = null
        this.latestContext = null
        this.lastPublishedContext = null
        this.clearTurnContextEvidence()
        this.context.parentUuid = null
        this.sidechainLastUUID.clear()
        this.taskNotificationProjector.clear()
    }

    private clearTurnContextEvidence(): void {
        this.pendingStream = null
        this.sawStreamStart = false
        this.assistantContextCandidate = null
        this.turnMainModelId = null
    }

    readTurnMainModelId(): string | null {
        return this.turnMainModelId
    }

    observeMainStreamEvent(value: unknown): void {
        const event = asRecord(value)
        switch (event?.type) {
            case 'message_start': {
                const message = asRecord(event.message)
                this.sawStreamStart = true
                const modelId = readNonBlankOpaqueIdentifier(message?.model)
                if (modelId && modelId !== '<synthetic>') this.turnMainModelId = modelId
                this.pendingStream = {
                    usage: readInputUsage(message?.usage),
                    modelId,
                }
                break
            }
            case 'message_delta':
                if (this.pendingStream) Object.assign(this.pendingStream.usage, readInputUsage(event.usage))
                break
            case 'message_stop':
                if (this.pendingStream) {
                    const usedTokens = countContextInputTokens(this.pendingStream.usage)
                    if (usedTokens > 0) this.latestContext = { usedTokens, modelId: this.pendingStream.modelId }
                }
                this.pendingStream = null
                break
        }
    }

    /**
     * Convert SDK message to log format
     */
    convert(sdkMessage: SDKMessage): RawJSONLines | null {
        const fact = readClaudeTaskLifecycleEnvelope(sdkMessage);
        const rawType = (sdkMessage as any)?.type;
        if (providers.claude.isClaudeInternalEventType(rawType) && rawType !== 'attachment'
            && !isClaudeTaskLifecycleResultEnvelope(fact)) {
            return null;
        }

        const sdkUuid = readNonBlankOpaqueIdentifier((sdkMessage as any)?.uuid);
        const uuid = sdkUuid ?? randomUUID()
        const timestamp = new Date().toISOString()
        let parentUuid = this.lastMainUuid;
        let isSidechain = false;
        let sidechainId: string | undefined;
        if (sdkMessage.parent_tool_use_id) {
            isSidechain = true;
            sidechainId = (sdkMessage as any).parent_tool_use_id;
            parentUuid = this.sidechainLastUUID.get((sdkMessage as any).parent_tool_use_id) ?? null;
        }
        const baseFields = {
            parentUuid: parentUuid,
            isSidechain: isSidechain,
            ...(sidechainId ? { sidechainId } : {}),
            userType: 'external' as const,
            cwd: this.context.cwd,
            sessionId: this.context.sessionId,
            version: this.context.version,
            gitBranch: this.context.gitBranch,
            uuid,
            timestamp
        }

        const nativeRow = { ...sdkMessage, ...baseFields };
        const peerMessage = projectClaudePeerMessage(nativeRow);
        // A linked subagent hand-back becomes its launching tool's result.
        const taskResult = this.taskNotificationProjector.project(peerMessage ?? nativeRow, sidechainId ? { sidechainId } : undefined);
        const internalUserText = !peerMessage && !taskResult && isClaudeInternalUserTextMessage(sdkMessage);
        if (sidechainId && !internalUserText) this.sidechainLastUUID.set(sidechainId, uuid);
        if (peerMessage && !isSidechain) this.lastMainUuid = uuid;
        if (taskResult) return taskResult.message;
        if (peerMessage) return peerMessage;
        if (internalUserText || providers.claude.isClaudeInternalEventType(rawType)) return null;

        let logMessage: RawJSONLines | null = null
        let shouldUpdateLastMainUuid = true

        switch (sdkMessage.type) {
            case 'user': {
                const userMsg = sdkMessage as SDKUserMessage
                const toolUseResult = (sdkMessage as any)?.tool_use_result as unknown;
                logMessage = {
                    ...baseFields,
                    type: 'user',
                    message: userMsg.message,
                    ...(userMsg.origin ? { origin: userMsg.origin } : {}),
                }

                if (toolUseResult !== undefined && Array.isArray(userMsg.message.content)) {
                    const nextContent = embedClaudeToolResultMetadata(userMsg.message.content, toolUseResult);
                    (logMessage as any).message = { ...userMsg.message, content: nextContent };
                }

                // Check if this is a tool result and add mode if available
                if (Array.isArray(userMsg.message.content)) {
                    for (const content of userMsg.message.content) {
                        if (content.type === 'tool_result' && content.tool_use_id && this.responses?.has(content.tool_use_id)) {
                            const response = this.responses.get(content.tool_use_id)
                            if (response?.mode) {
                                (logMessage as any).mode = response.mode
                            }
                        }
                    }
                } else if (typeof userMsg.message.content === 'string') {
                    // Simple string content, no tool result
                }
                break
            }

            case 'assistant': {
                const assistantMsg = normalizeClaudeToolUseNamesInSdkMessage(sdkMessage) as SDKAssistantMessage
                const payload = asRecord(assistantMsg.message)
                if (assistantMsg.isSynthetic !== true && payload?.model !== '<synthetic>'
                    && isLivePrimaryClaudeProviderMessage(assistantMsg, (id) => id === this.context.sessionId)) {
                    const modelId = readClaudeMainChainAssistantModelId(assistantMsg)
                    if (modelId) this.turnMainModelId = modelId
                    if (!this.sawStreamStart) {
                        const usedTokens = countContextInputTokens(readInputUsage(payload?.usage))
                        if (usedTokens > 0) this.assistantContextCandidate = { usedTokens, modelId }
                    }
                }
                logMessage = {
                    ...baseFields,
                    type: 'assistant',
                    message: assistantMsg.message,
                    // Assistant messages often have additional fields
                    requestId: (assistantMsg as any).requestId
                }
                // if (assistantMsg.message.content && Array.isArray(assistantMsg.message.content)) {
                //     for (const content of assistantMsg.message.content) {
                //         if (content.type === 'tool_use' && content.id) {
                //             this.sidechainLastUUID.set(content.id, uuid);
                //         }
                //     }
                // }
                break
            }

            case 'system': {
                const systemMsg = sdkMessage as SDKSystemMessage

                // System messages with subtype 'init' might update session ID
                if (systemMsg.subtype === 'init' && systemMsg.session_id) {
                    this.updateSessionId(systemMsg.session_id)
                }
                // A live compact boundary may announce the new native session ID.
                if (systemMsg.subtype === 'compact_boundary'
                    && isLivePrimaryClaudeProviderMessage(systemMsg, (id) => id === this.context.sessionId)) {
                    const { tokenCountAfter } = readClaudeSdkCompactBoundaryMetadata(systemMsg.compact_metadata)
                    this.latestContext = tokenCountAfter === undefined
                        ? null
                        : { usedTokens: tokenCountAfter, modelId: this.latestContext?.modelId ?? null }
                    this.clearTurnContextEvidence()
                }

                // System messages are typically not sent to logs
                // but we can convert them if needed
                logMessage = {
                    ...baseFields,
                    type: 'system',
                    subtype: systemMsg.subtype,
                    model: systemMsg.model,
                    tools: systemMsg.tools,
                    // Include all other fields
                    ...(systemMsg as any)
                }
                break
            }

            case 'result': {
                if (isSidechain || isReplaySdkMessage(sdkMessage)) break
                const result = sdkMessage as SDKResultMessage
                if (result.subtype === 'success' && !result.is_error && !this.sawStreamStart && this.assistantContextCandidate) {
                    this.latestContext = this.assistantContextCandidate
                }
                const modelId = this.turnMainModelId
                if (modelId && this.latestContext?.modelId && modelId !== this.latestContext.modelId) {
                    this.latestContext = null
                }
                this.clearTurnContextEvidence()
                const resultUsageTelemetry = buildClaudeSdkResultUsageTelemetry(result, {
                    contextReading: this.latestContext,
                    contextModelId: modelId,
                    contextChanged: this.latestContext !== this.lastPublishedContext,
                })
                if (resultUsageTelemetry) {
                    if (resultUsageTelemetry.usage.context_used_tokens !== undefined) {
                        this.lastPublishedContext = this.latestContext
                    }
                    logMessage = {
                        ...baseFields,
                        type: 'assistant',
                        message: {
                            role: 'assistant',
                            model: resultUsageTelemetry.modelId,
                            content: [],
                            usage: resultUsageTelemetry.usage,
                        },
                    }
                    shouldUpdateLastMainUuid = false
                }
                break
            }

            // Handle tool use results (often comes as user messages)
            case 'tool_result': {
                const toolMsg = sdkMessage as any
                const baseLogMessage: any = {
                    ...baseFields,
                    type: 'user',
                    message: {
                        role: 'user',
                        content: [{
                            type: 'tool_result',
                            tool_use_id: toolMsg.tool_use_id,
                            content: toolMsg.content
                        }]
                    },
                    toolUseResult: toolMsg.content
                }

                // Add mode if available from responses
                if (toolMsg.tool_use_id && this.responses?.has(toolMsg.tool_use_id)) {
                    const response = this.responses.get(toolMsg.tool_use_id)
                    if (response?.mode) {
                        baseLogMessage.mode = response.mode
                    }
                }

                logMessage = baseLogMessage
                break
            }

            default:
                // Unknown message type - pass through with all fields
                logMessage = {
                    ...baseFields,
                    ...sdkMessage,
                    type: (sdkMessage as any).type // Override type last to ensure it's set
                } as any
        }

        // Update last UUID for parent tracking
        if (logMessage && shouldUpdateLastMainUuid && logMessage.type !== 'summary' && !isSidechain) {
            this.lastMainUuid = uuid
        }

        return logMessage
    }

    /**
     * Convert multiple SDK messages to log format
     */
    convertMany(sdkMessages: SDKMessage[]): RawJSONLines[] {
        return sdkMessages
            .map(msg => this.convert(msg))
            .filter((msg): msg is RawJSONLines => msg !== null)
    }

    /**
     * Convert a simple string content to a sidechain user message
     * Used for Task tool sub-agent prompts
     */
    convertSidechainUserMessage(toolUseId: string, content: string): RawJSONLines {
        const uuid = randomUUID()
        const timestamp = new Date().toISOString()
        this.sidechainLastUUID.set(toolUseId, uuid);
        return {
            parentUuid: null,
            isSidechain: true,
            sidechainId: toolUseId,
            userType: 'external' as const,
            cwd: this.context.cwd,
            sessionId: this.context.sessionId,
            version: this.context.version,
            gitBranch: this.context.gitBranch,
            type: 'user',
            message: {
                role: 'user',
                content: content
            },
            uuid,
            timestamp
        }
    }

    /**
     * Generate an interrupted tool result message
     * Used when a tool call is interrupted by the user
     * @param toolUseId - The ID of the tool that was interrupted
     * @param parentToolUseId - Optional parent tool ID if this is a sidechain tool
     */
    generateInterruptedToolResult(toolUseId: string, parentToolUseId?: string | null): RawJSONLines {
        const uuid = randomUUID()
        const timestamp = new Date().toISOString()
        const errorMessage = "[Request interrupted by user for tool use]"
        
        // Determine if this is a sidechain and get parent UUID
        let isSidechain = false
        let parentUuid: string | null = this.lastMainUuid
        
        if (parentToolUseId) {
            isSidechain = true
            // Look up the parent tool's UUID
            parentUuid = this.sidechainLastUUID.get(parentToolUseId) ?? null
            // Track this tool in the sidechain map
            this.sidechainLastUUID.set(parentToolUseId, uuid)
        }
        
        const logMessage: RawJSONLines = {
            type: 'user',
            isSidechain: isSidechain,
            uuid,
            message: {
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        content: errorMessage,
                        is_error: true,
                        tool_use_id: toolUseId
                    }
                ]
            },
            parentUuid: parentUuid,
            userType: 'external' as const,
            cwd: this.context.cwd,
            sessionId: this.context.sessionId,
            version: this.context.version,
            gitBranch: this.context.gitBranch,
            timestamp,
            toolUseResult: `Error: ${errorMessage}`
        } as any
        
        // Update last UUID for tracking
        if (!isSidechain) {
            this.lastMainUuid = uuid
        }
        
        return logMessage
    }
}

/**
 * Convenience function for one-off conversions
 */
export function convertSDKToLog(
    sdkMessage: SDKMessage,
    context: Omit<ConversionContext, 'parentUuid'>,
    responses?: Map<string, { approved: boolean, mode?: PermissionMode, reason?: string }>
): RawJSONLines | null {
    const converter = new SDKToLogConverter(context, responses)
    return converter.convert(sdkMessage)
}
