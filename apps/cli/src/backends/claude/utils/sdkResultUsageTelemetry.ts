import type { Usage } from '@/api/usage'
import type { SDKResultMessage } from '@/backends/claude/sdk'
import { providers } from '@happier-dev/agents'

export type ClaudeSdkResultUsageTelemetry = Readonly<{
    modelId?: string
    usage: Usage
}>

export type ClaudeSdkContextReading = Readonly<{ usedTokens: number; modelId: string | null }>

export type BuildClaudeSdkResultUsageTelemetryOptions = Readonly<{
    contextReading?: ClaudeSdkContextReading | null
    contextModelId?: string | null
    contextChanged?: boolean
}>

function readNonNegativeInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.trunc(value)
        : undefined
}

function readPositiveInteger(value: unknown): number | undefined {
    const normalized = readNonNegativeInteger(value)
    return normalized !== undefined && normalized > 0 ? normalized : undefined
}

export function readClaudeSdkResultWindowForModel(
    modelUsage: SDKResultMessage['modelUsage'],
    exactModelId: string,
): number | undefined {
    return readPositiveInteger(modelUsage?.[exactModelId]?.contextWindow)
}

function selectResultModelId(
    modelUsage: SDKResultMessage['modelUsage'],
    contextModelId: string | null | undefined,
): string | undefined {
    if (contextModelId) {
        if (modelUsage?.[contextModelId]) return contextModelId
        // Assistants can report the base ID while Claude keys result usage by its [1m] variant.
        // This is a per-result match. The exact-ID metadata observation stays separate.
        const variantId = providers.claude.toClaude1mModelId(contextModelId)
        if (modelUsage?.[variantId]) return variantId
        return contextModelId
    }

    // Tool agents can also appear in modelUsage. A multi-model result alone cannot name the main model.
    const modelIds = Object.keys(modelUsage ?? {})
    return modelIds.length === 1 ? modelIds[0] : undefined
}

export function buildClaudeSdkResultUsageTelemetry(
    result: SDKResultMessage,
    options: BuildClaudeSdkResultUsageTelemetryOptions = {},
): ClaudeSdkResultUsageTelemetry | null {
    const modelId = selectResultModelId(result.modelUsage, options.contextModelId)
    const modelUsage = modelId ? result.modelUsage?.[modelId] : undefined
    const readingModelId = options.contextReading?.modelId
    const contextMatchesResult = !modelId || !readingModelId
        || providers.claude.stripClaude1mSuffix(modelId) === providers.claude.stripClaude1mSuffix(readingModelId)
    // Keep an unrelated result window from being paired with the previous model's occupancy.
    const contextWindowTokens = modelId && contextMatchesResult
        ? readClaudeSdkResultWindowForModel(result.modelUsage, modelId)
        : undefined
    const contextUsedTokens = contextMatchesResult ? readNonNegativeInteger(options.contextReading?.usedTokens) : undefined
    const contextOnly = (): ClaudeSdkResultUsageTelemetry | null => {
        if (!options.contextChanged || contextUsedTokens === undefined) return null
        return {
            ...(modelId ? { modelId } : {}),
            usage: {
                input_tokens: 0,
                output_tokens: 0,
                context_only: true,
                context_used_tokens: contextUsedTokens,
                ...(contextWindowTokens === undefined ? {} : { context_window_tokens: contextWindowTokens }),
            },
        }
    }
    if (result.subtype !== 'success' || !modelId) return contextOnly()

    const inputTokens = readNonNegativeInteger(result.usage?.input_tokens)
        ?? readNonNegativeInteger(modelUsage?.inputTokens)
    const outputTokens = readNonNegativeInteger(result.usage?.output_tokens)
        ?? readNonNegativeInteger(modelUsage?.outputTokens)
    if (inputTokens === undefined || outputTokens === undefined) return contextOnly()

    const cacheCreationInputTokens = readNonNegativeInteger(result.usage?.cache_creation_input_tokens)
        ?? readNonNegativeInteger(modelUsage?.cacheCreationInputTokens)
    const cacheReadInputTokens = readNonNegativeInteger(result.usage?.cache_read_input_tokens)
        ?? readNonNegativeInteger(modelUsage?.cacheReadInputTokens)
    return {
        modelId,
        usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            context_usage_scope: 'turn_aggregate',
            ...(cacheCreationInputTokens !== undefined ? { cache_creation_input_tokens: cacheCreationInputTokens } : {}),
            ...(cacheReadInputTokens !== undefined ? { cache_read_input_tokens: cacheReadInputTokens } : {}),
            ...(contextUsedTokens !== undefined ? { context_used_tokens: contextUsedTokens } : {}),
            ...(contextWindowTokens === undefined ? {} : { context_window_tokens: contextWindowTokens }),
        },
    }
}
