import { readClaudeAssistantModelId } from '@happier-dev/protocol';

/**
 * Reads real effective-model evidence from a main-chain Claude assistant row.
 * The SDK adapter can fill in the requested model for transcript presentation.
 * That fallback, synthetic errors, and sidechain models are not main-agent evidence.
 */
export function readClaudeMainChainAssistantModelId(value: unknown): string | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (row.hasRequestedModelFallback === true || row.isSidechain === true
        || (typeof row.parent_tool_use_id === 'string' && row.parent_tool_use_id.trim())) return null;
    return readClaudeAssistantModelId(row);
}
