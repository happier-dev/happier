import type { Usage } from '../api/types';

/**
 * Estimated cost at standard Claude API rates per million tokens.
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
export const PRICING = {
    'claude-5.5-opus': {
        input: 4.0,
        output: 20.0,
        cache_write: 5.0,
        cache_read: 0.20
    },
    // Opus 4.5–4.8 and Opus 5 share these rates.
    'claude-4.5-opus': {
        input: 5.0,
        output: 25.0,
        cache_write: 6.25,
        cache_read: 0.50
    },
    'claude-4.1-opus': {
        input: 15.0,
        output: 75.0,
        cache_write: 18.75,
        cache_read: 1.50
    },
    'claude-4-opus': {
        input: 15.0,
        output: 75.0,
        cache_write: 18.75,
        cache_read: 1.50
    },
    'claude-4.5-sonnet': {
        input: 3.0,
        output: 15.0,
        cache_write: 3.75,
        cache_read: 0.30
    },
    'claude-4-sonnet': {
        input: 3.0,
        output: 15.0,
        cache_write: 3.75,
        cache_read: 0.30
    },
    'claude-4.5-haiku': {
        input: 1.0,
        output: 5.0,
        cache_write: 1.25,
        cache_read: 0.10
    },

    // --- Legacy / Claude 3 ---
    'claude-3-opus-20240229': {
        input: 15.0,
        output: 75.0,
        cache_write: 18.75,
        cache_read: 1.5
    },
    'claude-3-sonnet-20240229': {
        input: 3.0,
        output: 15.0,
        cache_write: 3.75,
        cache_read: 0.3
    },
    'claude-3-5-sonnet-20240620': {
        input: 3.0,
        output: 15.0,
        cache_write: 3.75,
        cache_read: 0.3
    },
    // New Sonnet 3.5 updated model
    'claude-3-5-sonnet-20241022': {
        input: 3.0,
        output: 15.0,
        cache_write: 3.75,
        cache_read: 0.3
    },
    'claude-3-haiku-20240307': {
        input: 0.25,
        output: 1.25,
        cache_write: 0.3125,
        cache_read: 0.025
    },
    'claude-3-5-haiku-20241022': {
        input: 0.8,
        output: 4.0,
        cache_write: 1.0,  // Approx based on 1.25x rule usually or custom
        cache_read: 0.08
    }
} as const;

export type ModelId = keyof typeof PRICING;

// Default to Sonnet 3.5 if unknown
const DEFAULT_MODEL = 'claude-3-5-sonnet-20241022';

// API model ids write the version with a dash ("claude-haiku-4-5-20251001"),
// aliases with a dot ("claude-4.5-haiku"); match either form.
function hasVersion(modelId: string, version: string): boolean {
    const [major, minor] = version.split('.');
    return new RegExp(`(^|\\D)${major}[.-]${minor}(?!\\d)`).test(modelId);
}

/**
 * Calculate cost for usage
 * @param usage - Usage stats
 * @param modelId - Model ID (optional, defaults to Sonnet 3.5)
 */
export function calculateCost(usage: Usage, modelId?: string): { total: number, input: number, output: number } {
    let pricing = PRICING[modelId as ModelId];

    // Fallback if model not found
    if (!pricing) {
        // Try fuzzy matching for common aliases
        if (modelId?.includes('opus')) {
            const baseModelId = modelId.replace(/-(?:\d{8}|latest)$/, '');
            if (hasVersion(modelId, '5.5') || hasVersion(modelId, '5.6')) pricing = PRICING['claude-5.5-opus'];
            else if (['4.5', '4.6', '4.7', '4.8'].some((version) => hasVersion(modelId, version))
                || baseModelId === 'claude-opus-5' || baseModelId === 'claude-5-opus') pricing = PRICING['claude-4.5-opus'];
            else if (hasVersion(modelId, '4.1')) pricing = PRICING['claude-4.1-opus'];
            else if (modelId.includes('4')) pricing = PRICING['claude-4-opus'];
            else pricing = PRICING['claude-3-opus-20240229'];
        }
        else if (modelId?.includes('sonnet')) {
            if (hasVersion(modelId, '4.5')) pricing = PRICING['claude-4.5-sonnet'];
            else if (modelId.includes('4')) pricing = PRICING['claude-4-sonnet'];
            else pricing = PRICING['claude-3-5-sonnet-20241022'];
        }
        else if (modelId?.includes('haiku')) {
            if (hasVersion(modelId, '4.5')) pricing = PRICING['claude-4.5-haiku'];
            else if (hasVersion(modelId, '3.5')) pricing = PRICING['claude-3-5-haiku-20241022'];
            else pricing = PRICING['claude-3-haiku-20240307'];
        }
        else pricing = PRICING[DEFAULT_MODEL];
    }

    const inputCost = (usage.input_tokens / 1_000_000) * pricing.input;
    const outputCost = (usage.output_tokens / 1_000_000) * pricing.output;

    const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
    const cacheCreation = usage.cache_creation;
    const reportedLongWrites = typeof cacheCreation === 'object' && cacheCreation !== null
        && 'ephemeral_1h_input_tokens' in cacheCreation ? cacheCreation.ephemeral_1h_input_tokens : undefined;
    const longWrites = typeof reportedLongWrites === 'number' && Number.isSafeInteger(reportedLongWrites)
        && reportedLongWrites > 0 && reportedLongWrites <= cacheWriteTokens ? reportedLongWrites : 0;
    const cacheWriteCost = ((cacheWriteTokens - longWrites) * pricing.cache_write + longWrites * pricing.input * 2) / 1_000_000;
    const cacheReadCost = ((usage.cache_read_input_tokens || 0) / 1_000_000) * pricing.cache_read;

    const totalInputCost = inputCost + cacheWriteCost + cacheReadCost;

    return {
        total: totalInputCost + outputCost,
        input: totalInputCost,
        output: outputCost
    };
}
