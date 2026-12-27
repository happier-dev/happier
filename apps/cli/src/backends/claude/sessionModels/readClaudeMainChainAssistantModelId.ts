import { readClaudeAssistantModelId } from '@happier-dev/protocol';

/**
 * Reads real effective-model evidence from a main-chain Claude assistant row.
 * Provider error rows use synthetic envelopes, and sidechains may run another model.
 */
export function readClaudeMainChainAssistantModelId(value: unknown): string | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (row.isSidechain === true || (typeof row.parent_tool_use_id === 'string' && row.parent_tool_use_id.trim())) return null;
    return readClaudeAssistantModelId(row);
}
